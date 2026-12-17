"""自动去重与变更规划：优先按官方公告 URL，其次按厂商 + 模型名 + 版本 + 日期。"""

from __future__ import annotations

import copy
import re
from dataclasses import dataclass, field

from .extract import Candidate
from .utils import normalize_name, normalize_url, slugify

MODELS_FILE_NAME = "src/data/models.json"
TIMELINE_FILE_NAME = "src/data/timeline.json"


@dataclass
class Change:
    file: str
    action: str  # added | updated
    key: str
    before: dict | None
    after: dict


def base_name(name: str) -> str:
    """去掉含数字的版本片段，得到模型基础名，用于识别同一模型的新版本。"""
    tokens = [token for token in re.split(r"\s+", name or "") if not re.search(r"\d", token)]
    return normalize_name(" ".join(tokens))


def derive_series(name: str) -> str | None:
    """从模型名推导系列名：取开头不含版本号的词，否则取首个词的字母前缀。"""
    tokens = [token for token in re.split(r"\s+", (name or "").strip()) if token]
    if not tokens:
        return None
    leading: list[str] = []
    for token in tokens:
        if re.search(r"\d", token):
            break
        leading.append(token)
    if leading:
        return " ".join(leading[:3]).strip(" .,;:-") or None
    prefix = re.match(r"[A-Za-z]+", tokens[0])
    if prefix and len(prefix.group(0)) >= 2:
        return prefix.group(0)
    return None


class Deduplicator:
    def __init__(self, models: list[dict], timeline: list[dict]):
        self.models = models
        self.timeline = timeline
        self.notes: list[str] = []
        self._model_by_url: dict[str, list[dict]] = {}
        self._model_by_key: dict[tuple[str, str], dict] = {}
        self._model_by_base: dict[tuple[str, str], list[dict]] = {}
        self._event_by_url: dict[tuple[str, str], list[dict]] = {}
        self._event_by_key: dict[tuple[str, str, str], dict] = {}
        self._event_by_model_date: dict[tuple[str, str, str], dict] = {}
        self._slugs: set[str] = {model["slug"] for model in models}
        self._event_ids: set[str] = {event["id"] for event in timeline}
        self._rebuild_model_index()
        self._rebuild_event_index()

    # ---------- 索引 ----------
    def _rebuild_model_index(self) -> None:
        self._model_by_url.clear()
        self._model_by_key.clear()
        self._model_by_base.clear()
        for model in self.models:
            self._index_model(model)

    def _index_model(self, model: dict) -> None:
        url_key = normalize_url(model.get("officialUrl", ""))
        if url_key:
            self._model_by_url.setdefault(url_key, []).append(model)
        self._model_by_key[(model["vendor"], normalize_name(model["name"]))] = model
        base = base_name(model["name"])
        if base:
            self._model_by_base.setdefault((model["vendor"], base), []).append(model)

    def _rebuild_event_index(self) -> None:
        self._event_by_url.clear()
        self._event_by_key.clear()
        self._event_by_model_date.clear()
        for event in self.timeline:
            self._index_event(event)

    def _index_event(self, event: dict) -> None:
        url_key = normalize_url(event.get("sourceUrl", ""))
        if url_key:
            self._event_by_url.setdefault((event["vendor"], url_key), []).append(event)
        title_for_dedupe = event.get("originalTitle") or event["name"]
        self._event_by_key[
            (event["vendor"], normalize_name(title_for_dedupe), event.get("date", ""))
        ] = event
        if event.get("modelSlug"):
            self._event_by_model_date[
                (event["vendor"], event["modelSlug"], event.get("date", ""))
            ] = event

    # ---------- 唯一标识 ----------
    def _unique_slug(self, name: str) -> str:
        base = slugify(name)
        slug = base
        counter = 2
        while slug in self._slugs:
            slug = f"{base}-{counter}"
            counter += 1
        self._slugs.add(slug)
        return slug

    def _unique_event_id(self, name: str, vendor: str) -> str:
        base = f"{vendor}-{slugify(name)}"[:80]
        event_id = base
        counter = 2
        while event_id in self._event_ids:
            event_id = f"{base}-{counter}"
            counter += 1
        self._event_ids.add(event_id)
        return event_id

    # ---------- 模型 ----------
    def plan_model(self, candidate: Candidate) -> Change | None:
        url_key = normalize_url(candidate.url)
        name_key = normalize_name(candidate.model_name or "")

        existing = None
        for model in self._model_by_url.get(url_key, []):
            if model["vendor"] == candidate.vendor:
                existing = model
                break
        if existing is None:
            existing = self._model_by_key.get((candidate.vendor, name_key))

        if existing is None:
            base = base_name(candidate.model_name or "")
            same_base = self._model_by_base.get((candidate.vendor, base), [])
            if same_base:
                self.notes.append(
                    f"{candidate.vendor}/{candidate.model_name} 识别为 {same_base[0]['name']} 的新版本，按系列关联"
                )
            series = (
                candidate.series
                or (same_base[0].get("series") if same_base else None)
                or derive_series(candidate.model_name or "")
            )
            record = self._build_model_record(candidate, series)
            self.models.append(record)
            self._index_model(record)
            return Change(MODELS_FILE_NAME, "added", record["slug"], None, copy.deepcopy(record))

        before = copy.deepcopy(existing)
        updated = self._merge_model(existing, candidate)
        if updated is None:
            return None
        existing.clear()
        existing.update(updated)
        return Change(MODELS_FILE_NAME, "updated", existing["slug"], before, copy.deepcopy(existing))

    def _build_model_record(self, candidate: Candidate, series: str | None) -> dict:
        record: dict = {
            "slug": self._unique_slug(candidate.model_name or candidate.official_title),
            "name": candidate.model_name,
            "vendor": candidate.vendor,
        }
        if series:
            record["series"] = series
        if candidate.category:
            record["category"] = candidate.category
        record["releaseDate"] = candidate.release_date
        if candidate.release_type:
            record["releaseType"] = candidate.release_type
        if candidate.release_type == "开放权重":
            record["openWeights"] = True
        record["summary"] = candidate.summary
        record["highlights"] = list(candidate.highlights)
        if candidate.specs:
            record["specs"] = dict(candidate.specs)
            record["specsSource"] = candidate.specs_source
        record["officialUrl"] = candidate.url
        record["sourceName"] = candidate.source_name
        return record

    def _merge_model(self, existing: dict, candidate: Candidate) -> dict | None:
        """只补全空字段，不覆盖已有内容；完全无变化时返回 None。"""
        merged = dict(existing)
        changed = False

        def fill(field_name: str, value) -> None:
            nonlocal changed
            if value in (None, "", [], {}):
                return
            current = merged.get(field_name)
            if current in (None, "", [], {}):
                merged[field_name] = value
                changed = True
            elif current != value:
                self.notes.append(
                    f"{existing['slug']}.{field_name} 与新采集内容不一致，保留既有值"
                )

        fill("series", candidate.series)
        fill("category", candidate.category)
        fill("releaseType", candidate.release_type)
        fill("summary", candidate.summary)
        if candidate.highlights and not merged.get("highlights"):
            merged["highlights"] = list(candidate.highlights)
            changed = True
        if candidate.specs:
            current_specs = merged.get("specs") or {}
            new_specs = dict(current_specs)
            for key, value in candidate.specs.items():
                if key not in new_specs:
                    new_specs[key] = value
                    changed = True
            if changed and new_specs != current_specs:
                merged["specs"] = new_specs
                merged.setdefault("specsSource", candidate.specs_source)
        if candidate.release_type == "开放权重" and not merged.get("openWeights"):
            merged["openWeights"] = True
            changed = True

        if merged.get("releaseDate") != candidate.release_date:
            self.notes.append(
                f"{existing['slug']} 已有发布日期 {merged.get('releaseDate')}，忽略新采集的 {candidate.release_date}"
            )

        return merged if changed else None

    # ---------- 时间线 ----------
    def plan_event(self, candidate: Candidate, model_slug: str | None) -> Change | None:
        url_key = normalize_url(candidate.url)
        if self._event_by_url.get((candidate.vendor, url_key)):
            return None

        key = (
            candidate.vendor,
            normalize_name(candidate.official_title),
            candidate.release_date or "",
        )
        if key in self._event_by_key:
            return None
        # 同一厂商、同一模型、同一天只保留一条时间线事件，避免中英文来源各记一次
        if model_slug and (
            candidate.vendor,
            model_slug,
            candidate.release_date or "",
        ) in self._event_by_model_date:
            return None

        display_title = candidate.display_title or candidate.official_title
        event: dict = {
            "id": self._unique_event_id(candidate.official_title, candidate.vendor),
            "name": display_title,
            "vendor": candidate.vendor,
            "date": candidate.release_date,
        }
        if display_title != candidate.official_title and candidate.official_title:
            event["originalTitle"] = candidate.official_title
        if candidate.release_type:
            event["type"] = candidate.release_type
        event["summary"] = candidate.summary
        event["sourceName"] = candidate.source_name
        event["sourceUrl"] = candidate.url
        if model_slug:
            event["modelSlug"] = model_slug

        self.timeline.append(event)
        self._index_event(event)
        return Change(TIMELINE_FILE_NAME, "added", event["id"], None, copy.deepcopy(event))

    def has_event_for_url(self, vendor: str, url: str) -> bool:
        return bool(self._event_by_url.get((vendor, normalize_url(url))))

    def has_event_for_model(self, model_slug: str) -> bool:
        return any(event.get("modelSlug") == model_slug for event in self.timeline)

    def find_model_slug(self, vendor: str, name: str) -> str | None:
        model = self._model_by_key.get((vendor, normalize_name(name)))
        return model["slug"] if model else None

    def snapshot_notes(self) -> list[str]:
        return list(self.notes)
