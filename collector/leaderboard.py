"""模型排行榜刷新：抓取公开榜单并解析为排行榜条目；源数据缺失或更旧时保留现有快照。

与 trae-app/server/collector/leaderboard.ts 保持同一套数据源、匹配与降级规则。
"""

from __future__ import annotations

import csv
import html as html_lib
import io
import json
import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable

from .http_client import HttpClient

# 榜单条目使用的厂商显示名（与历史种子数据、前端厂商筛选保持一致）
VENDOR_LEADERBOARD_NAMES = {
    "openai": "OpenAI",
    "anthropic": "Anthropic",
    "google": "Google",
    "deepseek": "DeepSeek",
    "alibaba": "阿里巴巴",
    "meta": "Meta",
    "xai": "xAI",
    "moonshot": "Moonshot AI",
    "minimax": "MiniMax",
    "mistral": "Mistral",
    "zai": "Z.ai",
    "amazon": "Amazon",
    "baidu": "百度",
    "tencent": "腾讯",
    "xiaomi": "小米",
    "stepfun": "StepFun",
    "thinking-machines": "Thinking Machines",
    "microsoft": "Microsoft",
    "nvidia": "NVIDIA",
    "cohere": "Cohere",
    "bytedance": "字节跳动",
    "huawei": "华为",
    "01-ai": "01.AI",
    "baichuan": "百川智能",
    "black-forest-labs": "Black Forest Labs",
    "stability-ai": "Stability AI",
    "runway": "Runway",
}

LIVEBENCH_FALLBACK_RELEASES = ["20261216", "20261106", "20261025", "20261014"]


def _decode_entities(text: str) -> str:
    return html_lib.unescape(text)


def _strip_tags(text: str) -> str:
    cleaned = _decode_entities(re.sub(r"<[^>]*>", " ", text))
    return re.sub(r"\s+", " ", cleaned).strip()


def normalize_model_key(value: str) -> str:
    return re.sub(r"[^a-z0-9\u4e00-\u9fff]", "", (value or "").lower())


class ModelResolver:
    """把各榜单里的模型名 / slug 归一到本站已知模型。"""

    def __init__(self, models: list[dict]) -> None:
        self.exact: dict[str, dict] = {}
        self.keys: list[tuple[str, dict]] = []
        for model in models:
            for raw in (model.get("name", ""), model.get("slug", "")):
                key = normalize_model_key(raw)
                if not key:
                    continue
                self.exact.setdefault(key, model)
                self.keys.append((key, model))

    def vendor_name(self, model: dict) -> str:
        vendor = model.get("vendor", "")
        return VENDOR_LEADERBOARD_NAMES.get(vendor, vendor)

    def resolve(self, raw_name: str | None = None, slug: str | None = None) -> dict | None:
        candidates: list[str] = []
        if slug:
            candidates.append(slug)
        if raw_name:
            candidates.append(raw_name)
            candidates.append(re.sub(r"\s*\([^)]*\)\s*$", "", raw_name).strip())
        for candidate in candidates:
            key = normalize_model_key(candidate)
            if not key:
                continue
            direct = self.exact.get(key)
            if direct is not None:
                return direct
            if len(key) > 4 and key.endswith("0"):
                trimmed = self.exact.get(key[:-1])
                if trimmed is not None:
                    return trimmed
        for candidate in candidates:
            base = re.sub(r"\s*\([^)]*\)\s*$", "", candidate).strip()
            key = normalize_model_key(base)
            if len(key) < 5:
                continue
            matches: dict[str, dict] = {}
            for model_key, model in self.keys:
                if model_key == key:
                    matches[model.get("slug", "")] = model
                elif len(model_key) >= 5 and (
                    model_key.endswith(key) or key.endswith(model_key)
                ):
                    matches[model.get("slug", "")] = model
            if len(matches) == 1:
                return next(iter(matches.values()))
        return None


@dataclass
class ParsedCategory:
    entries: list[dict]
    snapshot_date: str
    message: str | None = None


@dataclass
class LeaderboardOutcome:
    rankings: dict
    benchmarks: dict
    changed: bool
    updated_at: str
    categories: list[dict] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)

    def summary(self) -> dict:
        return {
            "changed": self.changed,
            "updatedAt": self.updated_at,
            "categories": self.categories,
        }


def _dedupe_entries(entries: list[dict]) -> list[dict]:
    best: dict[tuple[str, str], dict] = {}
    for entry in entries:
        if entry.get("score") is None:
            continue
        key = (
            entry.get("modelSlug") or entry.get("model", ""),
            (entry.get("variant") or "").lower(),
        )
        existing = best.get(key)
        if existing is None or float(entry["score"]) > float(existing["score"]):
            best[key] = entry
    return sorted(best.values(), key=lambda item: -float(item.get("score") or 0))


def parse_livebench_table(
    text: str,
    resolver: ModelResolver,
    columns: list[str],
) -> list[dict]:
    reader = csv.DictReader(io.StringIO(text.replace("\ufeff", "")))
    rows = list(reader)
    entries: list[dict] = []
    for column in columns:
        for row in rows:
            raw_model = (row.get("model") or "").strip()
            try:
                score = float(row.get(column) or "")
            except ValueError:
                continue
            if not raw_model or score <= 0:
                continue
            model = resolver.resolve(raw_model, raw_model)
            if model is None:
                continue
            item = {
                "model": model["name"],
                "vendor": resolver.vendor_name(model),
                "score": round(score, 1),
                "modelSlug": model["slug"],
            }
            if model.get("openWeights"):
                item["openWeights"] = True
            entries.append(item)
    return _dedupe_entries(entries)


def _release_id_to_date(release_id: str) -> str:
    return f"{release_id[:4]}-{release_id[4:6]}-{release_id[6:8]}"


def fetch_livebench_release(client: HttpClient) -> tuple[str, str]:
    discovered: list[str] = []
    try:
        page = client.get("https://livebench.ai/", "text/html,*/*")
        script = re.search(r'src="\./(static/js/main\.[^"]+\.js)"', page.text)
        if script:
            js_url = f"https://livebench.ai/{script.group(1)}"
            js = client.get(js_url, "*/*")
            match = re.search(r'\["(20\d{6})"(?:,"(20\d{6})")+\]', js.text)
            if match:
                discovered.extend(re.findall(r'"(20\d{6})"', match.group(0)))
    except Exception:  # noqa: BLE001 - 发布列表发现失败时使用已知版本号回退
        pass
    ids = sorted(set(discovered + LIVEBENCH_FALLBACK_RELEASES), reverse=True)
    for release_id in ids:
        try:
            response = client.get(
                f"https://livebench.ai/data/{release_id}/table.csv", "text/csv,*/*"
            )
            if "model," in response.text:
                return release_id, response.text
        except Exception:  # noqa: BLE001 - 尝试下一个版本
            continue
    raise RuntimeError("LiveBench 未找到可用的发布数据")


def parse_matharena_html(html: str, resolver: ModelResolver, today: str) -> ParsedCategory:
    rows = re.findall(r'<tr[^>]*class="[^"]*model-row[^"]*"[\s\S]*?</tr>', html, re.I)
    entries: list[dict] = []
    latest_date = ""
    for row in rows:
        link = re.search(r'class="model-link"[^>]*>([\s\S]*?)</a>', row, re.I)
        attr_name = re.search(r'data-model-name="([^"]*)"', row, re.I)
        raw_name = _strip_tags(link.group(1) if link else (attr_name.group(1) if attr_name else ""))
        score_match = re.search(r'metric-bar-value[^>]*>\s*([\d.]+)\s*%', row, re.I)
        if not raw_name or not score_match:
            continue
        try:
            score = float(score_match.group(1))
        except ValueError:
            continue
        variant_match = re.match(r"^(.*?)\s*\(([^()]+)\)\s*$", raw_name)
        base = (variant_match.group(1) if variant_match else raw_name).strip()
        variant = variant_match.group(2).strip().lower() if variant_match else None
        model = resolver.resolve(base)
        if model is None:
            continue
        ci_match = re.search(r'class="small-ci"[^>]*>([\s\S]*?)</span>', row, re.I)
        ci = _strip_tags(ci_match.group(1)) if ci_match else ""
        text = _strip_tags(row)
        dates = re.findall(r"\b20\d{2}-\d{2}-\d{2}\b", text)
        date = dates[-1] if dates else ""
        if date and date > latest_date:
            latest_date = date
        open_yes = bool(re.search(r'data-open="yes"', row, re.I))
        item = {
            "model": model["name"],
            "vendor": resolver.vendor_name(model),
            "score": round(score, 1),
            "modelSlug": model["slug"],
        }
        if variant:
            item["variant"] = variant
        if ci:
            item["ci"] = ci
        if open_yes or model.get("openWeights"):
            item["openWeights"] = True
        entries.append(item)
    return ParsedCategory(_dedupe_entries(entries), latest_date or today)


def _decode_next_flight(html: str) -> str:
    chunks: list[str] = []
    for match in re.finditer(
        r'self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)', html, re.S
    ):
        try:
            chunks.append(json.loads(match.group(1)))
        except (ValueError, TypeError):
            continue
    return "".join(chunks)


def _extract_json_array(text: str, start: int) -> str | None:
    depth = 0
    in_string = False
    escaped = False
    for index in range(start, len(text)):
        ch = text[index]
        if in_string:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_string = False
        elif ch == '"':
            in_string = True
        elif ch == "[":
            depth += 1
        elif ch == "]":
            depth -= 1
            if depth == 0:
                return text[start : index + 1]
    return None


def parse_artificial_analysis_html(
    html: str, resolver: ModelResolver, today: str
) -> ParsedCategory:
    decoded = _decode_next_flight(html)
    marker = decoded.find('"initialModels":')
    if marker < 0:
        raise ValueError("未在页面中找到 initialModels 数据")
    start = decoded.find("[", marker)
    if start < 0:
        raise ValueError("未找到 initialModels 数组")
    raw_array = _extract_json_array(decoded, start)
    if not raw_array:
        raise ValueError("initialModels 数组不完整")
    items = json.loads(raw_array)
    entries: list[dict] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        if item.get("deprecated") or item.get("intelligenceIndex") is None:
            continue
        try:
            score = float(item["intelligenceIndex"])
        except (TypeError, ValueError):
            continue
        if score <= 0:
            continue
        name = str(item.get("name") or "").strip()
        slug = str((item.get("release") or {}).get("slug") or "")
        base = re.sub(r"\s*\([^)]*\)\s*$", "", name).strip()
        model = resolver.resolve(base, slug)
        if model is None:
            continue
        raw_variant = str(item.get("suffix") or "").split(",")[0].strip()
        variant = raw_variant or None
        entry = {
            "model": model["name"],
            "vendor": resolver.vendor_name(model),
            "score": round(score, 1),
            "modelSlug": model["slug"],
        }
        if variant:
            entry["variant"] = variant
        if item.get("isOpenWeights") or model.get("openWeights"):
            entry["openWeights"] = True
        entries.append(entry)
    return ParsedCategory(_dedupe_entries(entries), today)


def parse_swebench_html(html: str, resolver: ModelResolver, today: str) -> ParsedCategory:
    match = re.search(
        r'<script[^>]*id="leaderboard-data"[^>]*>([\s\S]*?)</script>', html, re.I
    )
    if not match:
        raise ValueError("未找到 SWE-bench 排行榜数据")
    datasets = json.loads(match.group(1))
    verified = next(
        (item for item in datasets if isinstance(item, dict) and item.get("name") == "Verified"),
        None,
    )
    if not verified or not isinstance(verified.get("results"), list):
        raise ValueError("未找到 SWE-bench Verified 榜单")
    entries: list[dict] = []
    latest_date = ""
    for row in verified["results"]:
        raw_name = str(row.get("model_display") or row.get("name") or "").strip()
        if not raw_name:
            continue
        try:
            score = float(row.get("resolved"))
        except (TypeError, ValueError):
            continue
        if score <= 0:
            continue
        base = re.sub(r"\s*\([^)]*\)\s*$", "", raw_name).strip()
        model = resolver.resolve(base)
        if model is None:
            continue
        row_date = str(row.get("date") or "")
        if row_date and row_date > latest_date:
            latest_date = row_date
        variant_match = re.match(r"^.*?\(([^()]+)\)\s*$", raw_name)
        entry = {
            "model": model["name"],
            "vendor": resolver.vendor_name(model),
            "score": round(score, 1),
            "modelSlug": model["slug"],
        }
        if variant_match:
            entry["variant"] = variant_match.group(1).strip()
        entries.append(entry)
    return ParsedCategory(_dedupe_entries(entries), latest_date or today)


def parse_mmmu_json(payload: Any, resolver: ModelResolver, today: str) -> ParsedCategory:
    data = payload.get("leaderboardData") if isinstance(payload, dict) else None
    if not isinstance(data, list):
        raise ValueError("MMMU 数据结构无效")
    entries: list[dict] = []
    latest_date = ""
    for item in data:
        if not isinstance(item, dict):
            continue
        info = item.get("info") or {}
        if info.get("type") in ("human_expert", "random_frequent"):
            continue
        raw_name = str(info.get("name") or "").strip()
        if not raw_name:
            continue
        pro = item.get("pro") or {}
        validation = item.get("validation") or {}
        raw_score = pro.get("overall")
        if raw_score is None:
            raw_score = validation.get("overall")
        if raw_score is None:
            continue
        try:
            score = float(raw_score)
        except (TypeError, ValueError):
            continue
        if score <= 0:
            continue
        tools = bool(re.search(r"\s+w/\s*tools?\s*$", raw_name, re.I))
        cleaned = re.sub(r"\s+w/\s*o\s*tools?\s*$", "", raw_name, flags=re.I)
        cleaned = re.sub(r"\s+w/\s*tools?\s*$", "", cleaned, flags=re.I)
        cleaned = re.sub(r"\s+w/\s*thinking\s*$", "", cleaned, flags=re.I).strip()
        variant_match = re.match(r"^(.*?)\s*\(([^()]+)\)\s*$", cleaned)
        base = (variant_match.group(1) if variant_match else cleaned).strip()
        model = resolver.resolve(base)
        if model is None:
            continue
        entry = {
            "model": model["name"],
            "vendor": resolver.vendor_name(model),
            "score": round(score, 1),
            "modelSlug": model["slug"],
        }
        if variant_match:
            entry["variant"] = variant_match.group(2).strip()
        if tools:
            entry["note"] = "工具辅助结果"
        date = str(info.get("date") or "")
        if date and date > latest_date:
            latest_date = date
        entries.append(entry)
    return ParsedCategory(_dedupe_entries(entries), latest_date or today)


Adapter = Callable[[dict], ParsedCategory]


def _adapter_overall(ctx: dict) -> ParsedCategory:
    # Artificial Analysis 的站点会拒绝非浏览器形态的 UA，这里保留可识别的采集器声明
    response = ctx["client"].get(
        "https://artificialanalysis.ai/leaderboards/models",
        "text/html,*/*",
        extra_headers={"User-Agent": "Mozilla/5.0 (compatible; AIHUB-Collector/1.0)"},
    )
    return parse_artificial_analysis_html(response.text, ctx["resolver"], ctx["today"])


def _adapter_livebench(ctx: dict, column: str) -> ParsedCategory:
    release_id, table = ctx["livebench"]()
    entries = parse_livebench_table(table, ctx["resolver"], [column])
    return ParsedCategory(entries, _release_id_to_date(release_id))


def _adapter_coding(ctx: dict) -> ParsedCategory:
    return _adapter_livebench(ctx, "coding")


def _adapter_reasoning(ctx: dict) -> ParsedCategory:
    return _adapter_livebench(ctx, "reasoning")


def _adapter_math(ctx: dict) -> ParsedCategory:
    response = ctx["client"].get("https://matharena.ai/models", "text/html,*/*")
    return parse_matharena_html(response.text, ctx["resolver"], ctx["today"])


def _adapter_agentic(ctx: dict) -> ParsedCategory:
    response = ctx["client"].get("https://www.swebench.com/", "text/html,*/*")
    return parse_swebench_html(response.text, ctx["resolver"], ctx["today"])


def _adapter_multimodal(ctx: dict) -> ParsedCategory:
    response = ctx["client"].get(
        "https://mmmu-benchmark.github.io/leaderboard_data.json", "application/json"
    )
    return parse_mmmu_json(json.loads(response.text), ctx["resolver"], ctx["today"])


CATEGORY_ADAPTERS: dict[str, Adapter] = {
    "overall": _adapter_overall,
    "coding": _adapter_coding,
    "reasoning": _adapter_reasoning,
    "math": _adapter_math,
    "agentic": _adapter_agentic,
    "multimodal": _adapter_multimodal,
}


def refresh_leaderboard(
    rankings: dict,
    benchmarks: dict,
    models: list[dict],
    client: HttpClient,
    *,
    today: str | None = None,
    log: Callable[[str], None] = print,
) -> LeaderboardOutcome:
    rankings = rankings or {"updatedAt": "", "note": "", "categories": []}
    benchmarks = benchmarks or {}
    today = today or datetime.now(timezone.utc).strftime("%Y-%m-%d")
    resolver = ModelResolver(models)
    livebench_cache: dict[str, tuple[str, str]] = {}

    def livebench() -> tuple[str, str]:
        if "value" not in livebench_cache:
            livebench_cache["value"] = fetch_livebench_release(client)
        return livebench_cache["value"]

    ctx = {
        "client": client,
        "resolver": resolver,
        "today": today,
        "livebench": livebench,
    }
    next_categories = [dict(category) for category in rankings.get("categories", [])]
    next_benchmarks = dict(benchmarks)
    categories: list[dict] = []
    changed = False

    for category in rankings.get("categories", []):
        category_id = category.get("id", "")
        existing_entries = list(benchmarks.get(category_id) or [])
        adapter = CATEGORY_ADAPTERS.get(category_id)
        if adapter is None:
            categories.append(
                {
                    "id": category_id,
                    "status": "unsupported",
                    "snapshotDate": category.get("snapshotDate", ""),
                    "entries": len(existing_entries),
                    "message": "暂无公开可解析的数据接口，保留现有快照",
                }
            )
            continue
        try:
            parsed = adapter(ctx)
            if not parsed.entries:
                raise ValueError("未解析到可匹配已知模型的评分")
            current_snapshot = category.get("snapshotDate", "")
            if parsed.snapshot_date < current_snapshot:
                categories.append(
                    {
                        "id": category_id,
                        "status": "stale",
                        "snapshotDate": current_snapshot,
                        "entries": len(existing_entries),
                        "message": (
                            f"官方源最新日期 {parsed.snapshot_date} 早于当前快照 "
                            f"{current_snapshot}，保留现有数据"
                        ),
                    }
                )
                continue
            entries_changed = json.dumps(
                existing_entries, ensure_ascii=False, sort_keys=True
            ) != json.dumps(parsed.entries, ensure_ascii=False, sort_keys=True)
            date_changed = parsed.snapshot_date != current_snapshot
            next_benchmarks[category_id] = parsed.entries
            for index, item in enumerate(next_categories):
                if item.get("id") == category_id:
                    next_categories[index] = {
                        **item,
                        "snapshotDate": parsed.snapshot_date,
                    }
                    break
            if entries_changed or date_changed:
                changed = True
            categories.append(
                {
                    "id": category_id,
                    "status": "updated" if (entries_changed or date_changed) else "unchanged",
                    "snapshotDate": parsed.snapshot_date,
                    "entries": len(parsed.entries),
                    "message": parsed.message,
                }
            )
            log(
                f"[leaderboard] {category_id} 刷新完成：{len(parsed.entries)} 条，"
                f"快照 {parsed.snapshot_date}"
            )
        except Exception as exc:  # noqa: BLE001 - 单个榜单失败不影响其他榜单和采集主流程
            message = str(exc)
            categories.append(
                {
                    "id": category_id,
                    "status": "failed",
                    "snapshotDate": category.get("snapshotDate", ""),
                    "entries": len(existing_entries),
                    "message": message,
                }
            )
            log(f"[leaderboard] {category_id} 刷新失败，保留现有快照：{message}")

    updated_at = rankings.get("updatedAt", "")
    if changed:
        for category in next_categories:
            snapshot = category.get("snapshotDate", "")
            if snapshot > updated_at:
                updated_at = snapshot
    next_rankings = {
        **rankings,
        "updatedAt": updated_at,
        "categories": next_categories,
    }
    warnings = [
        f"{item['id']}: {item.get('message') or item['status']}"
        for item in categories
        if item["status"] in ("failed", "stale", "unsupported")
    ]
    return LeaderboardOutcome(
        rankings=next_rankings,
        benchmarks=next_benchmarks,
        changed=changed,
        updated_at=updated_at,
        categories=categories,
        warnings=warnings,
    )
