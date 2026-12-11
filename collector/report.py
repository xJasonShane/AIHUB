"""运行报告：采集时间、发现数量、更新数量、失败原因与失效信息源。"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field


@dataclass
class SourceResult:
    source_id: str
    vendor: str
    name: str
    status: str = "ok"  # ok | error
    discovered: int = 0
    fetched: int = 0
    candidates: int = 0
    added: int = 0
    updated: int = 0
    duplicates: int = 0
    rejected: int = 0
    pending: int = 0
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    started_at: str = ""
    finished_at: str = ""


@dataclass
class RunReport:
    run_id: str
    started_at: str
    finished_at: str
    vendor_filter: str | None
    dry_run: bool
    ai_enabled: bool
    sources: list[SourceResult] = field(default_factory=list)
    changes: list[dict] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    stale_sources: list[dict] = field(default_factory=list)
    pending_count: int = 0

    def totals(self) -> dict:
        return {
            "sources": len(self.sources),
            "failedSources": sum(1 for item in self.sources if item.status == "error"),
            "skippedSources": sum(1 for item in self.sources if item.status == "skipped"),
            "discovered": sum(item.discovered for item in self.sources),
            "candidates": sum(item.candidates for item in self.sources),
            "added": sum(item.added for item in self.sources),
            "updated": sum(item.updated for item in self.sources),
            "duplicates": sum(item.duplicates for item in self.sources),
            "rejected": sum(item.rejected for item in self.sources),
            "pending": sum(item.pending for item in self.sources),
            "changes": len(self.changes),
        }

    def to_dict(self) -> dict:
        return {
            "runId": self.run_id,
            "startedAt": self.started_at,
            "finishedAt": self.finished_at,
            "vendorFilter": self.vendor_filter,
            "dryRun": self.dry_run,
            "aiEnabled": self.ai_enabled,
            "totals": self.totals(),
            "sources": [asdict(item) for item in self.sources],
            "changes": self.changes,
            "notes": self.notes,
            "staleSources": self.stale_sources,
            "pendingCount": self.pending_count,
        }

    def to_markdown(self) -> str:
        totals = self.totals()
        lines = [
            f"### AIHUB 自动采集报告 `{self.run_id}`",
            "",
            f"- 采集时间：{self.started_at} → {self.finished_at}",
            f"- 厂商筛选：{self.vendor_filter or '全部'}",
            f"- AI 提取：{'已启用' if self.ai_enabled else '未启用（仅规则提取）'}",
            f"- 写入模式：{'dry-run（未写入）' if self.dry_run else '正式写入'}",
            "",
            "| 信息源 | 厂商 | 状态 | 发现 | 候选 | 新增 | 更新 | 去重 | 拒绝 | 待重试 |",
            "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
        ]
        for item in self.sources:
            lines.append(
                f"| {item.name} | {item.vendor} | {item.status} | {item.discovered} | "
                f"{item.candidates} | {item.added} | {item.updated} | {item.duplicates} | "
                f"{item.rejected} | {item.pending} |"
            )
        lines.extend(
            [
                "",
                f"**合计**：信息源 {totals['sources']} 个（失败 {totals['failedSources']} 个，"
                f"跳过 {totals['skippedSources']} 个），"
                f"发现 {totals['discovered']} 条，候选 {totals['candidates']} 条，"
                f"新增 {totals['added']}，更新 {totals['updated']}，"
                f"去重跳过 {totals['duplicates']}，校验拒绝 {totals['rejected']}，"
                f"待重试 {totals['pending']}，变更记录 {totals['changes']} 条。",
            ]
        )

        failures = [item for item in self.sources if item.errors]
        if failures:
            lines.extend(["", "**失败原因**（前 20 条）：", ""])
            for item in failures[:20]:
                for error in item.errors[:3]:
                    lines.append(f"- `{item.source_id}`：{error}")

        if self.stale_sources:
            lines.extend(["", "**长期未成功采集的信息源**：", ""])
            for stale in self.stale_sources:
                lines.append(
                    f"- `{stale['sourceId']}`（{stale['vendor']}）：最近成功 {stale['lastSuccessAt'] or '从未'}，"
                    f"连续失败 {stale['consecutiveFailures']} 次"
                )

        if self.notes:
            lines.extend(["", "**去重与关联说明**：", ""])
            for note in self.notes[:20]:
                lines.append(f"- {note}")

        return "\n".join(lines) + "\n"
