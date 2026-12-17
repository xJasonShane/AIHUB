"""采集主流程：发现 → 获取 → 提取 → 校验 → 去重 → 更新 JSON → 记录变更。

单个厂商或单个信息源失败不会影响其他厂商；AI 解析失败的记录进入待重试队列。
"""

from __future__ import annotations

import json
import re
import time
import urllib.parse
import uuid
from datetime import datetime, timedelta, timezone

from .config import (
    BENCHMARKS_FILE,
    PENDING_FILE,
    RANKINGS_FILE,
    REPORT_FILE,
    SOURCES_FILE,
    STATE_FILE,
    Settings,
)
from .dedupe import Change, Deduplicator
from .extract import (
    AIExtractionError,
    Candidate,
    PageInfo,
    ai_extract,
    apply_ai,
    build_candidate,
    infer_category,
    infer_release_type,
    parse_page,
    rule_summary,
)
from .filters import is_model_repo, is_non_model_name
from .naming import build_chinese_title
from .health import append_run, build_run_record, compute_health, problem_sources
from .http_client import HttpClient
from .leaderboard import refresh_leaderboard
from .report import RunReport, SourceResult
from .sources import (
    DiscoveryOutcome,
    DiscoveredItem,
    Source,
    discover,
    has_model_indicator,
    is_release_candidate,
    load_sources,
    noise_filter_reason,
)
from .store import DataStore, read_json, write_json
from .utils import normalize_name, normalize_url
from .validate import validate_candidate

HF_BLACKLIST = re.compile(
    r"(gguf|awq|gptq|int4|int8|fp8|onnx|mlx|lora|adapter|finetune|fine-tune|merged|"
    r"quant|checkpoint|dataset|eval)",
    re.I,
)
GENERIC_HINTS = {
    "pro",
    "max",
    "turbo",
    "flash",
    "lite",
    "mini",
    "plus",
    "ultra",
    "model",
    "models",
    "open",
    "chat",
    "instruct",
    "base",
    "preview",
    "thinking",
    "vision",
    "code",
    "coder",
}
MAX_PENDING_ATTEMPTS = 5


def now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def build_hints(models: list[dict], vendors: list[dict] | None = None) -> set[str]:
    """用既有模型名与系列名构建提示词，帮助识别不含版本号的模型名。"""
    vendor_keys = {normalize_name(vendor["slug"]) for vendor in vendors or []}
    vendor_keys |= {normalize_name(vendor["name"]) for vendor in vendors or []}
    hints: set[str] = set()
    for model in models:
        for token in re.split(r"[\s/\-]+", model.get("name", "")):
            token = token.strip().lower()
            if len(token) >= 4 and not token.isdigit() and token not in GENERIC_HINTS:
                hints.add(token)
        series = (model.get("series") or "").strip().lower()
        if len(series) >= 4 and series not in GENERIC_HINTS:
            hints.add(series)
    return {hint for hint in hints if normalize_name(hint) not in vendor_keys}


def load_state() -> dict:
    if STATE_FILE.exists():
        try:
            return json.loads(STATE_FILE.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            return {"sources": {}}
    return {"sources": {}}


def save_state(state: dict) -> None:
    write_json(STATE_FILE, state)


def load_pending() -> list[dict]:
    if PENDING_FILE.exists():
        try:
            data = json.loads(PENDING_FILE.read_text(encoding="utf-8"))
            return data if isinstance(data, list) else []
        except json.JSONDecodeError:
            return []
    return []


def save_pending(records: list[dict]) -> None:
    write_json(PENDING_FILE, records)


def _ensure_state_entry(state: dict, source: Source) -> dict:
    return state.setdefault("sources", {}).setdefault(
        source.id,
        {
            "vendor": source.vendor,
            "lastCheckedAt": None,
            "lastSuccessAt": None,
            "lastError": None,
            "consecutiveFailures": 0,
        },
    )


def _update_state(state: dict, result: SourceResult) -> None:
    entry = state.setdefault("sources", {}).setdefault(
        result.source_id,
        {
            "vendor": result.vendor,
            "lastCheckedAt": None,
            "lastSuccessAt": None,
            "lastError": None,
            "consecutiveFailures": 0,
        },
    )
    entry["vendor"] = result.vendor
    entry["lastCheckedAt"] = result.finished_at
    if result.status == "ok":
        entry["lastSuccessAt"] = result.finished_at
        entry["lastError"] = None
        entry["consecutiveFailures"] = 0
    else:
        entry["lastError"] = "; ".join(result.errors[:3])[:500]
        entry["consecutiveFailures"] = int(entry.get("consecutiveFailures", 0)) + 1
    append_run(entry, build_run_record(result))
    health = compute_health(entry)
    entry["health"] = health["status"]
    entry["issues"] = health["issues"]


def _reject(result: SourceResult, stage: str, *, undated: bool = False) -> None:
    result.rejected += 1
    result.filtered[stage] = result.filtered.get(stage, 0) + 1
    if undated:
        result.undated += 1


def _floor_date(initialized_at: str | None) -> str | None:
    """旧文规则：后续轮次只收首次导入前 48 小时之后发布的条目。"""
    if not initialized_at:
        return None
    try:
        moment = datetime.fromisoformat(initialized_at.replace("Z", "+00:00"))
    except ValueError:
        return None
    return (moment.date() - timedelta(days=2)).isoformat()


def _is_archived(item: DiscoveredItem, first_import: bool) -> bool:
    """首次导入时原文已发布超过 48 小时的条目按历史归档（照常入库，仅计数）。"""
    if not first_import or not item.published_at:
        return False
    cutoff = (datetime.now(timezone.utc).date() - timedelta(days=2)).isoformat()
    return item.published_at < cutoff


def _stale_sources(state: dict, sources: list[Source], stale_hours: int) -> list[dict]:
    cutoff = datetime.now(timezone.utc) - timedelta(hours=stale_hours)
    stale: list[dict] = []
    for source in sources:
        if not source.enabled:
            continue
        entry = state.get("sources", {}).get(source.id, {})
        if not entry.get("lastCheckedAt"):
            # 从未采集过，无法判断是否失效
            continue
        last = entry.get("lastSuccessAt")
        is_stale = True
        if last:
            try:
                parsed = datetime.fromisoformat(last.replace("Z", "+00:00"))
                is_stale = parsed < cutoff
            except ValueError:
                is_stale = True
        if is_stale:
            stale.append(
                {
                    "sourceId": source.id,
                    "vendor": source.vendor,
                    "lastSuccessAt": last,
                    "consecutiveFailures": int(entry.get("consecutiveFailures", 0)),
                    "lastError": entry.get("lastError"),
                }
            )
    return stale


def _process_item(
    *,
    client: HttpClient,
    settings: Settings,
    store: DataStore,
    deduper: Deduplicator,
    source: Source,
    item: DiscoveredItem,
    hints: set[str],
    pending: dict[tuple[str, str], dict],
    result: SourceResult,
    changes: list[Change],
    log,
    first_import: bool = False,
    floor_date: str | None = None,
) -> None:
    vendor_name = store.vendor_name(source.vendor)
    key = (source.vendor, normalize_url(item.url))

    # 1) 优先按官方公告 URL 去重：已收录的公告不再重复抓取
    if key not in pending and deduper.has_event_for_url(source.vendor, item.url):
        result.duplicates += 1
        return

    # 1.5) 旧文规则：首次导入之后只处理首次导入前 48 小时以来发布的条目（待重试记录不拦截）
    if (
        key not in pending
        and not first_import
        and floor_date
        and item.published_at
        and item.published_at < floor_date
    ):
        _reject(result, "before_first_import")
        return
    if _is_archived(item, first_import):
        result.archived += 1

    # 2) 仓库 / 模型卡名称预检：明显不是模型的仓库直接跳过，避免无谓抓取
    explicit_name: str | None = None
    if item.origin == "huggingface":
        explicit_name = item.title.strip()
    elif item.origin == "github-repo":
        explicit_name = urllib.parse.urlsplit(item.url).path.strip("/").split("/")[-1]
    if explicit_name and is_non_model_name(explicit_name):
        _reject(result, "non_model")
        return
    if item.origin == "github-repo":
        if explicit_name and not is_model_repo(explicit_name, item.summary or ""):
            _reject(result, "non_model")
            return
    elif explicit_name and not re.search(r"\d", explicit_name) and not any(
        hint in explicit_name.lower() for hint in hints if len(hint) >= 3
    ):
        _reject(result, "non_model")
        return

    # 3) 获取官方内容
    if item.origin == "github-repo" and item.published_at:
        # GitHub API 已返回仓库名称、描述与创建日期：直接使用官方元数据，避免逐仓库抓页与限流
        page = PageInfo(
            url=item.url,
            title=item.title or explicit_name or "",
            description=item.summary or "",
            published_at=item.published_at,
            text=f"{item.title} {item.summary or ''}".strip(),
        )
        result.fetched += 1
    else:
        response = client.get(item.url, accept="text/html,*/*")
        page = parse_page(response.url, response.text)
        result.fetched += 1

    title = item.title or page.title
    date = item.published_at or page.published_at
    date_source = "source" if item.published_at else "page"
    if not title:
        _reject(result, "missing_title")
        result.errors.append(f"{item.url}: 页面缺少标题")
        return

    # 页面标题 / 描述确定后再做一次信源级噪声词过滤（HTML 列表与 Sitemap 在列表阶段拿不到标题）
    if noise_filter_reason(source, title, page.description or item.summary or "") == "noise":
        _reject(result, "noise")
        return

    # 4) 规则过滤：普通功能更新不视为模型发布
    if item.origin == "huggingface":
        if HF_BLACKLIST.search(item.title):
            _reject(result, "non_model")
            return
    elif item.origin == "github-repo":
        # 官方 GitHub 模型仓库本身即发布产物，已在发现阶段按模型仓库规则筛选
        pass
    elif not is_release_candidate(title, page.description or item.summary, hints):
        _reject(result, "release_keyword")
        return

    if not date:
        _reject(result, "missing_date", undated=True)
        result.errors.append(f"{item.url}: 无法确认官方发布日期")
        return

    # 页面必须出现「模型」相关信号；启用 AI 时由 AI 判断是否为模型发布
    # 官方 RSS / API 条目自带标题与摘要，前端渲染页面（正文抓不到）时可作为补充证据
    evidence_text = " ".join(
        part for part in (page.text, title, page.description or "", item.summary or "") if part
    )
    if not settings.ai_enabled and item.origin != "github-repo" and not has_model_indicator(evidence_text):
        _reject(result, "no_model_indicator")
        return

    # 5) 提取候选
    if explicit_name:
        title = explicit_name

    candidate = build_candidate(
        vendor=source.vendor,
        vendor_name=vendor_name,
        source_id=source.id,
        source_name=source.name,
        url=item.url,
        title=title,
        date=date,
        date_source=date_source,
        page=page,
        hints=hints,
        explicit_name=explicit_name,
        origin=item.origin,
    )
    if candidate is None and settings.ai_enabled:
        release_type = infer_release_type(title, page.description)
        display_title = build_chinese_title(
            vendor=source.vendor,
            original_title=title,
            model_name=None,
            release_type=release_type,
            open_weights=item.origin in ("github-repo", "huggingface"),
            origin=item.origin,
            vendor_name=vendor_name,
        )
        candidate = Candidate(
            vendor=source.vendor,
            source_id=source.id,
            url=item.url,
            official_title=title[:160],
            source_name=source.name,
            release_date=date,
            release_type=release_type,
            category=infer_category(title),
            summary=rule_summary(vendor_name, title[:120], date, None, item.origin, display_title),
            date_source=date_source,
            display_title=display_title,
            origin=item.origin,
        )
    if candidate is None:
        # 规则无法确认模型名称：视为非模型发布，不计入错误
        _reject(result, "no_model_name")
        return

    # 解码头、量化 / 部署副本、产品或功能名称都不是独立模型，直接拒绝
    if candidate.model_name and is_non_model_name(candidate.model_name):
        _reject(result, "non_model")
        return

    if item.origin in ("huggingface", "github-repo"):
        # Hugging Face 模型仓库与官方 GitHub 模型仓库即开放权重发布
        candidate.release_type = "开放权重"

    # 6) AI 结构化提取（可选）
    if settings.ai_enabled:
        try:
            ai_data = ai_extract(
                settings,
                title=title,
                url=item.url,
                known_date=date,
                page_text=page.text,
                vendor_name=vendor_name,
            )
            merged, warnings = apply_ai(candidate, ai_data, page)
            result.warnings.extend(warnings)
            if merged is None:
                _reject(result, "ai_rejected")
                pending.pop(key, None)
                return
            candidate = merged
        except AIExtractionError as exc:
            record = pending.get(key) or {
                "sourceId": source.id,
                "vendor": source.vendor,
                "url": item.url,
                "title": title,
                "publishedAt": date,
                "summary": item.summary,
                "origin": item.origin,
                "attempts": 0,
                "firstSeenAt": now_iso(),
            }
            record["attempts"] = int(record.get("attempts", 0)) + 1
            record["lastSeenAt"] = now_iso()
            record["reason"] = str(exc)[:300]
            if record["attempts"] >= MAX_PENDING_ATTEMPTS:
                pending.pop(key, None)
                result.errors.append(f"{item.url}: AI 解析连续失败，已放弃（{exc}）")
            else:
                pending[key] = record
                result.pending += 1
                log(f"[pending] {item.url}: {exc}")
            return

    if not candidate.model_name:
        _reject(result, "no_model_name")
        result.errors.append(f"{item.url}: 未能确认模型名称")
        return
    if is_non_model_name(candidate.model_name):
        _reject(result, "non_model")
        return

    # 7) 字段与来源校验
    validation = validate_candidate(
        candidate,
        vendor_slugs=store.vendor_slugs(),
        allowed_hosts=source.allowed_hosts,
        page_text=evidence_text,
    )
    if not validation.ok:
        _reject(result, "validation")
        result.errors.append(f"{item.url}: " + "; ".join(validation.errors))
        return

    # 8) 去重并规划变更
    result.candidates += 1
    existing_model_slug = (
        deduper.find_model_slug(candidate.vendor, candidate.model_name)
        if candidate.model_name
        else None
    )
    model_change = deduper.plan_model(candidate)
    if model_change:
        changes.append(model_change)
        if model_change.action == "added":
            result.added += 1
        else:
            result.updated += 1

    model_slug = (
        deduper.find_model_slug(candidate.vendor, candidate.model_name)
        if candidate.model_name
        else None
    )
    # 既有模型已有一条时间线发布记录时，新的多来源（GitHub / 官网博客 / 新闻）回灌不再生成重复事件
    if existing_model_slug and model_slug and deduper.has_event_for_model(model_slug):
        pending.pop(key, None)
        return
    event_change = deduper.plan_event(candidate, model_slug)
    if event_change:
        changes.append(event_change)
        result.added += 1

    pending.pop(key, None)


def run(
    settings: Settings,
    vendor_filter: str | None = None,
    dry_run: bool = False,
    log=print,
) -> RunReport:
    started_at = now_iso()
    run_id = f"{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')}-{uuid.uuid4().hex[:6]}"

    store = DataStore()
    all_sources = load_sources(SOURCES_FILE)
    sources = [
        source
        for source in all_sources
        if source.enabled and (not vendor_filter or source.vendor == vendor_filter)
    ]
    sources_by_id = {source.id: source for source in all_sources}

    client = HttpClient(settings)
    hints = build_hints(store.models, store.vendors)
    deduper = Deduplicator(store.models, store.timeline)
    state = load_state()
    pending_records = load_pending()
    pending: dict[tuple[str, str], dict] = {
        (record["vendor"], normalize_url(record["url"])): record for record in pending_records
    }
    # 只重试本次运行开始前就存在的待处理记录，避免同一条记录在一次运行内被重复处理
    retry_queue = list(pending.items())

    changes: list[Change] = []
    results: list[SourceResult] = []
    results_by_source: dict[str, SourceResult] = {}
    run_deadline = time.monotonic() + settings.run_timeout

    for source in sources:
        result = SourceResult(
            source_id=source.id,
            vendor=source.vendor,
            name=source.name,
            started_at=now_iso(),
        )
        if time.monotonic() > run_deadline:
            result.status = "skipped"
            result.errors.append(f"超出本次运行总时间预算（{settings.run_timeout}s），已跳过")
            result.finished_at = now_iso()
            results.append(result)
            results_by_source[source.id] = result
            log(f"[{source.id}] 跳过：超出运行总时间预算")
            continue

        if source.config_errors:
            result.status = "error"
            result.errors.append("信息源配置无效: " + "; ".join(source.config_errors))
            result.finished_at = now_iso()
            _update_state(state, result)
            results.append(result)
            results_by_source[source.id] = result
            log(f"[{source.id}] 配置无效：{'; '.join(source.config_errors)}")
            continue

        entry = _ensure_state_entry(state, source)
        first_import = not entry.get("initializedAt")
        floor_date = None if first_import else _floor_date(entry.get("initializedAt"))

        source_deadline = time.monotonic() + settings.source_timeout
        try:
            outcome: DiscoveryOutcome = discover(
                client, source, settings, hints, first_import=first_import
            )
            result.discovered = outcome.raw
            result.admitted = len(outcome.items)
            result.filtered.update(outcome.filtered)
            if first_import:
                entry["initializedAt"] = result.started_at
            for item in outcome.items:
                if time.monotonic() > source_deadline or time.monotonic() > run_deadline:
                    result.warnings.append(
                        f"超出时间预算，剩余 {len(outcome.items)} 条未处理"
                    )
                    break
                try:
                    _process_item(
                        client=client,
                        settings=settings,
                        store=store,
                        deduper=deduper,
                        source=source,
                        item=item,
                        hints=hints,
                        pending=pending,
                        result=result,
                        changes=changes,
                        log=log,
                        first_import=first_import,
                        floor_date=floor_date,
                    )
                except Exception as exc:  # noqa: BLE001 - 单条失败不影响其他条目
                    result.errors.append(f"{item.url}: {type(exc).__name__}: {exc}")
        except Exception as exc:  # noqa: BLE001 - 单个信息源失败不影响其他厂商
            result.status = "error"
            result.errors.append(f"{type(exc).__name__}: {exc}")

        result.finished_at = now_iso()
        _update_state(state, result)
        results.append(result)
        results_by_source[source.id] = result
        log(
            f"[{source.id}] 状态={result.status} 发现={result.discovered} 准入={result.admitted} "
            f"候选={result.candidates} 新增={result.added} 更新={result.updated} "
            f"去重={result.duplicates} 拒绝={result.rejected} 归档={result.archived} "
            f"待重试={result.pending} 错误={len(result.errors)}"
        )

    # 待重试队列：AI 解析失败的记录在后续运行中重试
    for key, record in retry_queue:
        if key not in pending:
            continue
        if vendor_filter and record["vendor"] != vendor_filter:
            continue
        source = sources_by_id.get(record["sourceId"])
        if source is None or not source.enabled:
            continue
        result = results_by_source.get(source.id)
        if result is None:
            result = SourceResult(
                source_id=source.id,
                vendor=source.vendor,
                name=source.name,
                started_at=now_iso(),
            )
            results.append(result)
            results_by_source[source.id] = result
        item = DiscoveredItem(
            source_id=source.id,
            vendor=source.vendor,
            url=record["url"],
            title=record.get("title", ""),
            published_at=record.get("publishedAt"),
            summary=record.get("summary"),
            origin=record.get("origin", ""),
        )
        try:
            _process_item(
                client=client,
                settings=settings,
                store=store,
                deduper=deduper,
                source=source,
                item=item,
                hints=hints,
                pending=pending,
                result=result,
                changes=changes,
                log=log,
            )
        except Exception as exc:  # noqa: BLE001
            result.errors.append(f"{item.url}: {type(exc).__name__}: {exc}")

    leaderboard_outcome = None
    try:
        rankings = read_json(RANKINGS_FILE) if RANKINGS_FILE.exists() else {}
        benchmarks = read_json(BENCHMARKS_FILE) if BENCHMARKS_FILE.exists() else {}
        leaderboard_outcome = refresh_leaderboard(
            rankings,
            benchmarks,
            store.models,
            client,
            log=log,
        )
    except Exception as exc:  # noqa: BLE001 - 排行榜刷新失败不影响采集主流程
        log(f"[leaderboard] 刷新失败，保留现有快照：{type(exc).__name__}: {exc}")

    finished_at = now_iso()
    report = RunReport(
        run_id=run_id,
        started_at=started_at,
        finished_at=finished_at,
        vendor_filter=vendor_filter,
        dry_run=dry_run,
        ai_enabled=settings.ai_enabled,
        sources=results,
        changes=[
            {
                "file": change.file,
                "action": change.action,
                "key": change.key,
            }
            for change in changes
        ],
        notes=deduper.snapshot_notes(),
        stale_sources=_stale_sources(state, all_sources, settings.stale_hours),
        problem_sources=problem_sources(state, all_sources),
        leaderboard=leaderboard_outcome.summary() if leaderboard_outcome else None,
        leaderboard_changed=bool(leaderboard_outcome and leaderboard_outcome.changed),
        pending_count=len(pending),
    )

    if changes and not dry_run:
        store.apply(changes)
        store.write_changelog(run_id, started_at, finished_at, changes, report.totals())
        log(f"已写入 {len(changes)} 条变更，变更记录：collector/changelog/{run_id}.json")
    elif changes:
        log(f"dry-run：规划了 {len(changes)} 条变更，未写入")
    else:
        log("没有需要写入的变更")

    if leaderboard_outcome and leaderboard_outcome.changed and not dry_run:
        write_json(RANKINGS_FILE, leaderboard_outcome.rankings)
        write_json(BENCHMARKS_FILE, leaderboard_outcome.benchmarks)
        log("已写回排行榜快照 rankings.json / benchmarks.json")

    save_state(state)
    save_pending(list(pending.values()))
    write_json(REPORT_FILE, report.to_dict())
    return report
