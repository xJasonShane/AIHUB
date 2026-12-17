"""信息源健康：按最近 7 天运行记录识别持续失败、反复不可用与缺日期问题。

瞬时错误（网络、超时、HTTP 状态码、robots）不算「不可用」；抓到页面却读不出条目的错误计入。
"""

from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone

RUN_WINDOW_DAYS = 7
MAX_RUN_HISTORY = 60
# 连续的失败达到该次数即视为 failing（与 AIHOT 的 5 次口径一致）
FAILING_CONSECUTIVE = 5

TRANSIENT_ERROR = re.compile(
    r"(fetch failed|URLError|timed out|timeout|aborted|network|DNS|ENOTFOUND|ECONN|connection|"
    r"socket|RemoteDisconnected|HTTP \d{3}|robots\.txt|ssl|proxy)",
    re.I,
)


def is_transient_error(error: str | None) -> bool:
    return bool(TRANSIENT_ERROR.search(error or ""))


def build_run_record(result) -> dict:
    """把一次源运行结果整理成健康记录（result 为 report.SourceResult）。"""
    error_text = "; ".join(result.errors[:3]) if result.status != "ok" else None
    transient = bool(result.status != "ok" and is_transient_error(error_text))
    unusable = bool(result.status == "error" and not transient)
    return {
        "at": result.finished_at,
        "status": result.status,
        "discovered": result.discovered,
        "admitted": result.admitted,
        "fetched": result.fetched,
        "candidates": result.candidates,
        "rejected": result.rejected,
        "undated": result.undated,
        "transient": transient,
        "unusable": unusable,
        "error": (error_text or "")[:200] or None,
    }


def append_run(entry: dict, record: dict) -> None:
    runs = entry.get("runs")
    if not isinstance(runs, list):
        runs = []
    runs.append(record)
    entry["runs"] = runs[-MAX_RUN_HISTORY:]


def _parse_time(value) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed


def compute_health(entry: dict, now: datetime | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    cutoff = now - timedelta(days=RUN_WINDOW_DAYS)
    runs: list[dict] = []
    for record in entry.get("runs") or []:
        if not isinstance(record, dict):
            continue
        at = _parse_time(record.get("at"))
        if at is not None and at >= cutoff:
            runs.append(record)
    total = len(runs)
    failures = sum(1 for record in runs if record.get("status") == "error")
    unusable = sum(1 for record in runs if record.get("unusable"))
    undated = sum(int(record.get("undated") or 0) for record in runs)
    consecutive = int(entry.get("consecutiveFailures") or 0)
    issues: list[str] = []
    if consecutive >= FAILING_CONSECUTIVE:
        issues.append("failing")
    if "failing" not in issues and unusable >= 5 and total > 0 and unusable / total >= 0.1:
        issues.append("unstable")
    if undated > 0:
        issues.append("undated")
    status = (
        "failing"
        if "failing" in issues
        else "unstable"
        if "unstable" in issues
        else "undated"
        if "undated" in issues
        else "ok"
    )
    return {
        "status": status,
        "issues": issues,
        "runs7d": total,
        "failures7d": failures,
        "unusable7d": unusable,
        "undated7d": undated,
    }


def problem_sources(state: dict, sources) -> list[dict]:
    """列出启用的信源中存在健康问题的项，供运行报告与状态查询展示。"""
    problems: list[dict] = []
    entries = state.get("sources", {}) if isinstance(state, dict) else {}
    for source in sources:
        if not source.enabled:
            continue
        entry = entries.get(source.id)
        if not isinstance(entry, dict) or not entry.get("lastCheckedAt"):
            continue
        health = compute_health(entry)
        if not health["issues"]:
            continue
        problems.append(
            {
                "sourceId": source.id,
                "vendor": source.vendor,
                "issues": health["issues"],
                "runs7d": health["runs7d"],
                "failures7d": health["failures7d"],
                "unusable7d": health["unusable7d"],
                "undated7d": health["undated7d"],
                "lastError": entry.get("lastError"),
            }
        )
    return problems
