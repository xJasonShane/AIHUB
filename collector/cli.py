"""命令行入口：run / serve / status / rollback / validate-data。"""

from __future__ import annotations

import argparse
import re
import sys

from .config import (
    BENCHMARKS_FILE,
    MODELS_FILE,
    RANKINGS_FILE,
    SOURCES_FILE,
    TIMELINE_FILE,
    VENDORS_FILE,
    Settings,
)
from .extract import CATEGORIES, RELEASE_TYPES
from .pipeline import load_pending, load_state
from .runtime import execute_run, serve
from .sources import load_sources
from .store import DataStore, read_json

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _settings_from_args(args: argparse.Namespace) -> Settings:
    settings = Settings.from_env()
    settings.dry_run = bool(getattr(args, "dry_run", False))
    if getattr(args, "no_ai", False):
        settings.use_ai = False
    if getattr(args, "max_items", None):
        settings.max_items_per_source = args.max_items
    if getattr(args, "source_timeout", None):
        settings.source_timeout = args.source_timeout
    if getattr(args, "run_timeout", None):
        settings.run_timeout = args.run_timeout
    if getattr(args, "lookback_days", None):
        settings.lookback_days = args.lookback_days
    return settings


def _cmd_run(args: argparse.Namespace) -> int:
    settings = _settings_from_args(args)
    outcome = execute_run(
        settings,
        vendor_filter=args.vendor,
        dry_run=settings.dry_run,
        report_path=args.report,
        summary_path=args.summary,
    )
    if outcome.skipped:
        return 0

    report = outcome.report
    if report is None:
        return 1
    print(report.to_markdown())

    if args.fail_on_stale and report.stale_sources:
        print(f"存在 {len(report.stale_sources)} 个长期失效的信息源", file=sys.stderr)
        return 1
    if args.strict and any(item.status != "ok" for item in report.sources):
        print("存在采集失败的信息源", file=sys.stderr)
        return 1
    if outcome.deploy_status == "failed":
        print("部署命令执行失败", file=sys.stderr)
        return 1
    return 0


def _cmd_serve(args: argparse.Namespace) -> int:
    settings = _settings_from_args(args)
    return serve(
        settings,
        interval_hours=args.interval_hours,
        jitter_minutes=args.jitter_minutes,
        run_now=not args.no_run_now,
        max_runs=args.max_runs,
        run_options={"vendor_filter": args.vendor, "dry_run": settings.dry_run},
    )


def _cmd_status(args: argparse.Namespace) -> int:
    state = load_state()
    pending = load_pending()
    sources = load_sources(SOURCES_FILE)
    entries = state.get("sources", {})
    print(f"{'信息源':34s} {'厂商':16s} {'启用':4s} {'最近成功':22s} {'连续失败':8s} 健康")
    for source in sources:
        entry = entries.get(source.id, {})
        issues = entry.get("issues") or []
        health = entry.get("health") or "ok"
        if source.config_errors:
            health = "配置无效: " + "; ".join(source.config_errors)
        print(
            f"{source.id:34s} {source.vendor:16s} "
            f"{'是' if source.enabled else '否':4s} "
            f"{str(entry.get('lastSuccessAt') or '从未'):22s} "
            f"{str(entry.get('consecutiveFailures', 0)):8s} "
            f"{health}{('（' + ', '.join(issues) + '）') if issues else ''}"
        )
    print(f"\n待重试记录：{len(pending)} 条")
    for record in pending[:20]:
        print(f"  - {record['vendor']} {record['url']}（第 {record.get('attempts', 0)} 次，{record.get('reason', '')}）")
    return 0


def _cmd_rollback(args: argparse.Namespace) -> int:
    if args.list:
        for run_id in DataStore.list_changelogs():
            print(run_id)
        return 0
    if not args.run:
        print("需要 --run RUN_ID 或 --list", file=sys.stderr)
        return 2
    applied = DataStore().rollback(args.run)
    print(f"已回滚 {len(applied)} 条变更：")
    for line in applied:
        print(f"  - {line}")
    return 0


def _cmd_validate(args: argparse.Namespace) -> int:
    problems: list[str] = []
    vendors = read_json(VENDORS_FILE)
    models = read_json(MODELS_FILE)
    timeline = read_json(TIMELINE_FILE)
    rankings = read_json(RANKINGS_FILE)
    benchmarks = read_json(BENCHMARKS_FILE)

    vendor_slugs = {vendor["slug"] for vendor in vendors}
    model_slugs = {model["slug"] for model in models}

    if len(vendor_slugs) != len(vendors):
        problems.append("vendors.json 存在重复 slug")
    if len(model_slugs) != len(models):
        problems.append("models.json 存在重复 slug")
    if len({event["id"] for event in timeline}) != len(timeline):
        problems.append("timeline.json 存在重复 id")

    for model in models:
        if model["vendor"] not in vendor_slugs:
            problems.append(f"模型 {model['slug']} 引用了未知厂商 {model['vendor']}")
        if not DATE_RE.match(model.get("releaseDate", "")):
            problems.append(f"模型 {model['slug']} 发布日期格式错误")
        if model.get("category") and model["category"] not in CATEGORIES:
            problems.append(f"模型 {model['slug']} 类别非法: {model['category']}")
        if model.get("releaseType") and model["releaseType"] not in RELEASE_TYPES:
            problems.append(f"模型 {model['slug']} 发布类型非法: {model['releaseType']}")
        if not str(model.get("officialUrl", "")).startswith("http"):
            problems.append(f"模型 {model['slug']} 缺少官方来源 URL")

    for event in timeline:
        if event["vendor"] not in vendor_slugs:
            problems.append(f"时间线 {event['id']} 引用了未知厂商 {event['vendor']}")
        if not DATE_RE.match(event.get("date", "")):
            problems.append(f"时间线 {event['id']} 日期格式错误")
        if event.get("modelSlug") and event["modelSlug"] not in model_slugs:
            problems.append(f"时间线 {event['id']} 引用了未知模型 {event['modelSlug']}")
        if event.get("type") and event["type"] not in RELEASE_TYPES:
            problems.append(f"时间线 {event['id']} 类型非法: {event['type']}")
        if not str(event.get("sourceUrl", "")).startswith("http"):
            problems.append(f"时间线 {event['id']} 缺少官方来源 URL")

    for category in rankings.get("categories", []):
        entries = benchmarks.get(category["id"])
        if entries is None:
            problems.append(f"benchmarks.json 缺少分类 {category['id']} 的评分数据")

    print(
        f"厂商 {len(vendors)} · 模型 {len(models)} · 时间线 {len(timeline)} · "
        f"榜单分类 {len(rankings.get('categories', []))}"
    )
    if problems:
        print("发现问题：")
        for problem in problems:
            print(f"  - {problem}")
        return 1
    print("数据校验通过")
    return 0


def _add_common_run_options(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--vendor", help="只采集指定厂商 slug")
    parser.add_argument("--dry-run", action="store_true", help="只规划变更，不写入 JSON")
    parser.add_argument("--no-ai", action="store_true", help="禁用 AI 提取，仅使用规则")
    parser.add_argument("--max-items", type=int, help="每个信息源最多处理的条目数")
    parser.add_argument("--source-timeout", type=int, help="单个信息源的时间预算（秒）")
    parser.add_argument("--run-timeout", type=int, help="整次运行的时间预算（秒）")
    parser.add_argument("--lookback-days", type=int, help="只处理该天数内发布的条目")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="collector", description="AIHUB 自动采集程序")
    sub = parser.add_subparsers(dest="command", required=True)

    run_parser = sub.add_parser("run", help="执行一次采集并更新 JSON")
    _add_common_run_options(run_parser)
    run_parser.add_argument("--report", help="把 JSON 报告写入文件")
    run_parser.add_argument("--summary", help="把 Markdown 报告写入文件")
    run_parser.add_argument("--strict", action="store_true", help="任一信息源失败时返回非零退出码")
    run_parser.add_argument("--fail-on-stale", action="store_true", help="存在长期失效信息源时返回非零退出码")
    run_parser.set_defaults(func=_cmd_run)

    serve_parser = sub.add_parser("serve", help="常驻调度：按间隔循环采集，并在数据变化后执行部署命令")
    _add_common_run_options(serve_parser)
    serve_parser.add_argument(
        "--interval-hours",
        type=float,
        help="采集间隔（小时），默认读 AIHUB_SERVE_INTERVAL_HOURS 或 6",
    )
    serve_parser.add_argument(
        "--jitter-minutes",
        type=int,
        help="间隔抖动（分钟），默认读 AIHUB_SERVE_JITTER_MINUTES 或 15",
    )
    serve_parser.add_argument("--no-run-now", action="store_true", help="启动时不立即采集，等待下一个周期")
    serve_parser.add_argument("--max-runs", type=int, default=0, help="最多执行次数（0 表示不限制，主要用于测试）")
    serve_parser.set_defaults(func=_cmd_serve)

    status_parser = sub.add_parser("status", help="查看各信息源最近成功采集时间")
    status_parser.set_defaults(func=_cmd_status)

    rollback_parser = sub.add_parser("rollback", help="按变更记录回滚数据")
    rollback_parser.add_argument("--run", help="要回滚的运行 ID")
    rollback_parser.add_argument("--list", action="store_true", help="列出可回滚的运行")
    rollback_parser.set_defaults(func=_cmd_rollback)

    validate_parser = sub.add_parser("validate-data", help="校验 JSON 数据完整性")
    validate_parser.set_defaults(func=_cmd_validate)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
