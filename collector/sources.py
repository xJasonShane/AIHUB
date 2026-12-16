"""信息源发现：RSS/Atom、Sitemap、新闻/更新日志页面、GitHub、Hugging Face。"""

from __future__ import annotations

import json
import re
import urllib.parse
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from html.parser import HTMLParser
from pathlib import Path

from .config import Settings
from .filters import is_artifact_name, looks_like_model_title
from .http_client import FetchError, HttpClient
from .utils import clean_text, cutoff_iso, host_allowed, normalize_url, parse_date

# 非生成式 pipeline 任务：向量、重排、分类、时序等，不属于大模型发布
NON_GENERATIVE_TAGS = {
    "feature-extraction",
    "image-feature-extraction",
    "sentence-similarity",
    "reranking",
    "text-classification",
    "token-classification",
    "zero-shot-classification",
    "image-classification",
    "video-classification",
    "object-detection",
    "image-segmentation",
    "depth-estimation",
    "keypoint-detection",
    "mask-generation",
    "time-series-forecasting",
    "tabular-classification",
    "tabular-regression",
    "graph-ml",
    "reinforcement-learning",
    "audio-classification",
    "voice-activity-detection",
    "robotics",
}

RELEASE_KEYWORDS = re.compile(
    r"(发布|推出|上线|开源|开放权重|开放|正式|亮相|登场|announce|introduc|launch|releas|unveil|"
    r"debut|open[- ]?weights?|now available|general availability|\bGA\b)",
    re.I,
)

BLACKLIST = re.compile(
    r"(招聘|hiring|webinar|直播|回放|课程|报名|定价|价格|discount|政策|合规|赞助|合作|伙伴|活动|"
    r"竞赛|比赛|award|recap|回顾|年报|财报|讲座|峰会|大会日程|newsletter)",
    re.I,
)

# 明显不是模型发布的公告：地区可用性、合作、客户案例、项目计划等
NON_MODEL_TITLE = re.compile(
    r"(for (chile|japan|europe|india|korea|australia|canada|mexico|brazil|uk|us|education|"
    r"government|nonprofits?|startups?|students|teachers|law|legal|healthcare|finance|banking|"
    r"enterprise|business|developers|teams)|partnership|partner with|customer stor|"
    r"case study|initiative|accelerator|grant program|funding|alliance|"
    r"function calling|tool (retrieval|use|calling)|context caching|\bsdk\b|\blibrary\b|"
    r"\bplugin\b|\bintegration\b|"
    r"客户案例|合作伙伴|战略合作|联合发布|计划启动|公益|教育计划)",
    re.I,
)

# 页面中至少要出现一个「模型」相关信号，避免把产品/地区公告当成模型发布
MODEL_PAGE_INDICATORS = re.compile(
    r"(模型|权重|参数|上下文|推理|训练|model|weights|parameters|context window|llm|"
    r"language model|multimodal|checkpoint|token)",
    re.I,
)

DEFAULT_PATH_PATTERNS = [
    "/blog/",
    "/news/",
    "/news-updates/",
    "/changelog/",
    "/release-notes/",
    "/research/",
    "/updates/",
    "/index/",
    "/article/",
    "/post/",
]


@dataclass
class Source:
    id: str
    vendor: str
    name: str
    url: str
    type: str
    interval_hours: int = 6
    enabled: bool = True
    allowed_hosts: list[str] = field(default_factory=list)
    path_patterns: list[str] = field(default_factory=lambda: list(DEFAULT_PATH_PATTERNS))
    repos: list[str] = field(default_factory=list)
    org: str | None = None
    notes: str = ""


@dataclass
class DiscoveredItem:
    source_id: str
    vendor: str
    url: str
    title: str = ""
    published_at: str | None = None
    summary: str | None = None
    origin: str = ""


def load_sources(path: Path) -> list[Source]:
    data = json.loads(path.read_text(encoding="utf-8"))
    defaults = data.get("defaults", {})
    sources: list[Source] = []
    for raw in data.get("sources", []):
        sources.append(
            Source(
                id=raw["id"],
                vendor=raw["vendor"],
                name=raw.get("name", raw["id"]),
                url=raw["url"],
                type=raw["type"],
                interval_hours=int(raw.get("intervalHours", defaults.get("intervalHours", 6))),
                enabled=bool(raw.get("enabled", True)),
                allowed_hosts=list(raw.get("allowedHosts", [])),
                path_patterns=list(raw.get("pathPatterns", DEFAULT_PATH_PATTERNS)),
                repos=list(raw.get("repos", [])),
                org=raw.get("org"),
                notes=raw.get("notes", ""),
            )
        )
    return sources


# ---------- 解析工具 ----------


def _local(tag: str) -> str:
    return tag.split("}")[-1].lower()


def parse_feed(text: str) -> list[dict]:
    try:
        root = ET.fromstring(text.strip())
    except ET.ParseError:
        return []

    items: list[dict] = []
    for element in root.iter():
        if _local(element.tag) not in ("item", "entry"):
            continue
        data: dict = {}
        for child in element:
            name = _local(child.tag)
            if name == "title":
                data["title"] = (child.text or "").strip()
            elif name == "link":
                href = child.get("href") or (child.text or "").strip()
                rel = (child.get("rel") or "alternate").lower()
                if href and rel == "alternate" and "url" not in data:
                    data["url"] = href
            elif name in ("pubdate", "published", "updated", "date") and "date" not in data:
                data["date"] = (child.text or child.get("datetime") or "").strip()
            elif name in ("description", "summary", "content") and "summary" not in data:
                data["summary"] = clean_text(child.text or "", 800)
        if data.get("url"):
            items.append(data)
    return items


def parse_sitemap(text: str) -> list[dict]:
    try:
        root = ET.fromstring(text.strip())
    except ET.ParseError:
        return []
    entries: list[dict] = []
    for element in root.iter():
        if _local(element.tag) != "url":
            continue
        loc = ""
        lastmod = ""
        for child in element:
            name = _local(child.tag)
            if name == "loc":
                loc = (child.text or "").strip()
            elif name == "lastmod":
                lastmod = (child.text or "").strip()
        if loc:
            entries.append({"url": loc, "lastmod": lastmod})
    return entries


class _AnchorParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.links: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag != "a":
            return
        for key, value in attrs:
            if key == "href" and value:
                self.links.append(value)
                break


def extract_links(html: str, base_url: str) -> list[str]:
    parser = _AnchorParser()
    try:
        parser.feed(html)
    except Exception:  # noqa: BLE001
        pass
    links: list[str] = []
    for href in parser.links:
        url = urllib.parse.urldefrag(urllib.parse.urljoin(base_url, href))[0]
        if url.startswith("http"):
            links.append(url)
    return links


def is_release_candidate(title: str, summary: str | None, hints: set[str]) -> bool:
    """规则过滤：必须是「发布类」标题，且包含版本号或已知模型名。

    标题本身以「模型名: 副标题」形式给出时（例如「DeepSeek-V4.1-Flash-1214: More
    Autonomy, Less Effort」），即使没有发布动词也按发布公告处理。
    """
    text = f"{title} {summary or ''}"
    if not title.strip():
        return False
    if BLACKLIST.search(text) or NON_MODEL_TITLE.search(title):
        return False
    if looks_like_model_title(title):
        return True
    if not RELEASE_KEYWORDS.search(text):
        return False
    if re.search(r"\d", title):
        return True
    lowered = title.lower()
    return any(hint in lowered for hint in hints if len(hint) >= 3)


def has_model_indicator(text: str) -> bool:
    return bool(MODEL_PAGE_INDICATORS.search(text or ""))


# ---------- 各类型发现 ----------


def _discover_feed(client: HttpClient, source: Source, settings: Settings) -> list[DiscoveredItem]:
    response = client.get(source.url, accept="application/rss+xml, application/xml, text/xml, */*")
    items = []
    for entry in parse_feed(response.text):
        items.append(
            DiscoveredItem(
                source_id=source.id,
                vendor=source.vendor,
                url=entry["url"],
                title=entry.get("title", ""),
                published_at=parse_date(entry.get("date")),
                summary=entry.get("summary"),
                origin="rss",
            )
        )
    return items


def _discover_sitemap(client: HttpClient, source: Source, settings: Settings) -> list[DiscoveredItem]:
    response = client.get(source.url, accept="application/xml, text/xml, */*")
    entries = parse_sitemap(response.text)
    cutoff = cutoff_iso(settings.lookback_days)
    entries = [
        entry
        for entry in entries
        if (parse_date(entry.get("lastmod")) or "") >= cutoff
        and _path_matches(entry["url"], source.path_patterns)
    ]
    entries.sort(key=lambda entry: entry.get("lastmod") or "", reverse=True)
    return [
        DiscoveredItem(
            source_id=source.id,
            vendor=source.vendor,
            url=entry["url"],
            title="",
            published_at=parse_date(entry.get("lastmod")),
            origin="sitemap",
        )
        for entry in entries
    ]


def _path_matches(url: str, patterns: list[str]) -> bool:
    if not patterns:
        return True
    path = urllib.parse.urlsplit(url).path.lower()
    return any(pattern.lower() in path for pattern in patterns)


def _discover_html(client: HttpClient, source: Source, settings: Settings) -> list[DiscoveredItem]:
    response = client.get(source.url, accept="text/html,*/*")
    links: list[str] = []
    seen: set[str] = set()
    for url in extract_links(response.text, response.url):
        if not host_allowed(url, source.allowed_hosts):
            continue
        if not _path_matches(url, source.path_patterns):
            continue
        key = normalize_url(url)
        if key in seen:
            continue
        seen.add(key)
        links.append(url)
        if len(links) >= settings.max_items_per_source * 3:
            break
    return [
        DiscoveredItem(
            source_id=source.id,
            vendor=source.vendor,
            url=url,
            title="",
            published_at=None,
            origin=source.type,
        )
        for url in links
    ]


def _discover_github(client: HttpClient, source: Source, settings: Settings) -> list[DiscoveredItem]:
    items: list[DiscoveredItem] = []
    cutoff = cutoff_iso(settings.lookback_days)
    repos = list(source.repos)
    headers = {"Authorization": f"Bearer {settings.github_token}"} if settings.github_token else None

    if not repos and source.org:
        data = client.get_json(
            f"https://api.github.com/orgs/{source.org}/repos?sort=created&direction=desc&per_page=10",
            extra_headers=headers,
        )
        for repo in data if isinstance(data, list) else []:
            created = parse_date(repo.get("created_at"))
            if not created or created < cutoff:
                continue
            items.append(
                DiscoveredItem(
                    source_id=source.id,
                    vendor=source.vendor,
                    url=repo.get("html_url", ""),
                    title=f"{repo.get('full_name', '')}: {repo.get('description') or ''}".strip(),
                    published_at=created,
                    summary=clean_text(repo.get("description"), 300),
                    origin="github-repo",
                )
            )

    for repo in repos:
        data = client.get_json(
            f"https://api.github.com/repos/{repo}/releases?per_page=10", extra_headers=headers
        )
        for release in data if isinstance(data, list) else []:
            items.append(
                DiscoveredItem(
                    source_id=source.id,
                    vendor=source.vendor,
                    url=release.get("html_url", ""),
                    title=release.get("name") or release.get("tag_name") or "",
                    published_at=parse_date(release.get("published_at")),
                    summary=clean_text(release.get("body"), 500),
                    origin="github-release",
                )
            )
    return [item for item in items if item.url]


def _discover_huggingface(
    client: HttpClient, source: Source, settings: Settings
) -> list[DiscoveredItem]:
    org = source.org or urllib.parse.urlsplit(source.url).path.strip("/").split("/")[0]
    data = client.get_json(
        f"https://huggingface.co/api/models?author={org}&sort=createdAt&direction=-1&limit=30"
    )
    items: list[DiscoveredItem] = []
    for model in data if isinstance(data, list) else []:
        model_id = model.get("id") or model.get("modelId")
        if not model_id:
            continue
        # 向量、重排、分类、时序等非生成式任务不算大模型
        if str(model.get("pipeline_tag") or "").lower() in NON_GENERATIVE_TAGS:
            continue
        name = model_id.split("/")[-1]
        if is_artifact_name(name):
            continue
        items.append(
            DiscoveredItem(
                source_id=source.id,
                vendor=source.vendor,
                url=f"https://huggingface.co/{model_id}",
                title=name,
                published_at=parse_date(model.get("createdAt")),
                origin="huggingface",
            )
        )
    return items


def _discover_api(client: HttpClient, source: Source, settings: Settings) -> list[DiscoveredItem]:
    try:
        data = client.get_json(source.url)
    except FetchError:
        # 文档类「API」来源通常是 HTML 页面，退回链接发现
        return _discover_html(client, source, settings)
    items: list[DiscoveredItem] = []
    if not isinstance(data, list):
        return items
    for entry in data:
        if not isinstance(entry, dict):
            continue
        url = entry.get("url") or entry.get("link") or entry.get("html_url")
        title = entry.get("title") or entry.get("name")
        if not url or not title:
            continue
        items.append(
            DiscoveredItem(
                source_id=source.id,
                vendor=source.vendor,
                url=url,
                title=str(title),
                published_at=parse_date(
                    entry.get("date")
                    or entry.get("published_at")
                    or entry.get("created_at")
                    or entry.get("publishedAt")
                ),
                summary=clean_text(entry.get("summary") or entry.get("description"), 300),
                origin="api",
            )
        )
    return items


HANDLERS = {
    "rss": _discover_feed,
    "sitemap": _discover_sitemap,
    "news": _discover_html,
    "changelog": _discover_html,
    "github": _discover_github,
    "huggingface": _discover_huggingface,
    "api": _discover_api,
}


def discover(
    client: HttpClient, source: Source, settings: Settings, hints: set[str]
) -> list[DiscoveredItem]:
    handler = HANDLERS.get(source.type)
    if handler is None:
        raise FetchError(f"未知来源类型: {source.type}")

    raw_items = handler(client, source, settings)
    cutoff = cutoff_iso(settings.lookback_days)

    items: list[DiscoveredItem] = []
    seen: set[str] = set()
    for item in raw_items:
        if item.published_at and item.published_at < cutoff:
            continue
        key = normalize_url(item.url)
        if not key or key in seen:
            continue
        seen.add(key)
        # 标题已知时（RSS/GitHub/HF）先用规则过滤，减少无谓抓取；
        # Hugging Face 模型与 GitHub 新仓库本身就是发布产物，不要求标题含「发布」字样。
        if (
            item.title
            and item.origin not in ("huggingface", "github-repo")
            and not is_release_candidate(item.title, item.summary, hints)
        ):
            continue
        items.append(item)
        if len(items) >= settings.max_items_per_source * 2:
            break
    return items
