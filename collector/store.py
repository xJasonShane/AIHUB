"""JSON 数据读写、变更记录与回滚。"""

from __future__ import annotations

import copy
import json
import os
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from .config import (
    CHANGELOG_DIR,
    MODELS_FILE,
    TIMELINE_FILE,
    VENDORS_FILE,
)
from .dedupe import Change


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path: Path, data) -> None:
    """原子写入，保持 2 空格缩进与中文原文。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    handle = tempfile.NamedTemporaryFile(
        "w", encoding="utf-8", dir=str(path.parent), delete=False, newline="\n"
    )
    try:
        handle.write(payload)
        handle.flush()
        os.fsync(handle.fileno())
    finally:
        handle.close()
    os.replace(handle.name, path)


class DataStore:
    def __init__(self) -> None:
        self.vendors: list[dict] = read_json(VENDORS_FILE)
        self.models: list[dict] = read_json(MODELS_FILE)
        self.timeline: list[dict] = read_json(TIMELINE_FILE)
        self._vendors_by_slug = {vendor["slug"]: vendor for vendor in self.vendors}

    def vendor_slugs(self) -> set[str]:
        return set(self._vendors_by_slug)

    def vendor_name(self, slug: str) -> str:
        vendor = self._vendors_by_slug.get(slug)
        return vendor["name"] if vendor else slug

    def has_changes(self, changes: list[Change]) -> bool:
        return bool(changes)

    def apply(self, changes: list[Change]) -> None:
        """把规划好的变更写入正式 JSON（仅 models.json 与 timeline.json）。"""
        if not changes:
            return
        if any(change.file.endswith("models.json") for change in changes):
            write_json(MODELS_FILE, self.models)
        if any(change.file.endswith("timeline.json") for change in changes):
            write_json(TIMELINE_FILE, self.timeline)

    # ---------- 变更记录与回滚 ----------
    def write_changelog(self, run_id: str, started_at: str, finished_at: str, changes: list[Change], stats: dict) -> Path:
        CHANGELOG_DIR.mkdir(parents=True, exist_ok=True)
        path = CHANGELOG_DIR / f"{run_id}.json"
        payload = {
            "runId": run_id,
            "startedAt": started_at,
            "finishedAt": finished_at,
            "stats": stats,
            "changes": [
                {
                    "file": change.file,
                    "action": change.action,
                    "key": change.key,
                    "before": change.before,
                    "after": change.after,
                }
                for change in changes
            ],
        }
        write_json(path, payload)
        return path

    @staticmethod
    def list_changelogs() -> list[str]:
        if not CHANGELOG_DIR.exists():
            return []
        return sorted(path.stem for path in CHANGELOG_DIR.glob("*.json"))

    @staticmethod
    def load_changelog(run_id: str) -> dict:
        path = CHANGELOG_DIR / f"{run_id}.json"
        if not path.exists():
            raise FileNotFoundError(f"未找到变更记录: {run_id}")
        return read_json(path)

    def rollback(self, run_id: str) -> list[str]:
        """按变更记录反向恢复数据文件，并写入一条回滚记录。"""
        data = self.load_changelog(run_id)
        applied: list[str] = []
        for change in reversed(data.get("changes", [])):
            is_models = change["file"].endswith("models.json")
            target = MODELS_FILE if is_models else TIMELINE_FILE
            key_field = "slug" if is_models else "id"
            items = read_json(target)
            if change["action"] == "added":
                items = [item for item in items if item.get(key_field) != change["key"]]
            else:
                items = [
                    copy.deepcopy(change["before"])
                    if item.get(key_field) == change["key"]
                    else item
                    for item in items
                ]
            write_json(target, items)
            applied.append(f"{change['file']} {change['action']} {change['key']}")

        CHANGELOG_DIR.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        write_json(
            CHANGELOG_DIR / f"rollback-{run_id}-{stamp}.json",
            {
                "rollbackOf": run_id,
                "rolledBackAt": stamp,
                "reverted": applied,
            },
        )
        return applied
