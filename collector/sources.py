"""信息源发现：RSS/Atom、Sitemap、新闻/更新日志页面、GitHub、Hugging Face。"""

from __future__ import annotations

import json
import re
import urllib.parse
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from datetime import datetime
from html.parser import HTMLParser
from pathlib import Path

from .config import Settings
from .filters import is_artifact_name, is_model_repo, looks_like_model_title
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
    r"(招聘|hiring|careers?|jobs?|webinar|直播|回放|课程|报名|定价|价格|pricing|discount|coupon|"
    r"促销|优惠|免费试用|free trial|政策|合规|赞助|sponsor|合作|伙伴|活动|会议|峰会|summit|conference|"
    r"meetup|hackathon|竞赛|比赛|award|recap|回顾|年报|财报|讲座|大会日程|newsletter|podcast|播客|"
    r"roadshow|training|certification|培训|认证|问卷|抽奖|招生)",
    re.I,
)

# 明显不是「模型发布」的标题：教程、案例、商业动作、文档/安全公告等
NON_RELEASE_TITLE = re.compile(
    r"(\bhow to\b|\bhow i\b|\bhow we\b|\btutorial\b|\bstep[- ]by[- ]step\b|\bgetting started\b|"
    r"\bquickstart\b|\bbest practices?\b|\bguide to\b|\bwalkthrough\b|\bcase study\b|"
    r"\bcustomer stor|\btestimonial\b|\bsuccess story\b|\bpartnership\b|\bpartner with\b|"
    r"\bacquir(?:e|es|ed|ing)\b|\bacquisition\b|\bfunding\b|\bvaluation\b|\bipo\b|\blayoff\b|"
    r"\bappoints?\b|\bterms of service\b|\bprivacy policy\b|\bsecurity advisory\b|\bcve-\d|"
    r"教程|使用指南|实操|入门|怎么用|如何用|手把手|最佳实践|案例|客户故事|合作伙伴|战略合作|联合发布|"
    r"计划启动|公益|教育计划|融资|估值|收购|并购|上市|招聘|加入我们|活动|直播|报名|课程|优惠|促销|"
    r"价格调整|计费|公告解读|论文解读)",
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
    tier: str = "T1"
    allow_url_prefixes: list[str] = field(default_factory=list)
    deny_url_prefixes: list[str] = field(default_factory=list)
    allow_categories: list[str] = field(default_factory=list)
    deny_categories: list[str] = field(default_factory=list)
    noise_filter: dict[str, list[str]] = field(default_factory=dict)
    published_after: str | None = None
    backfill_limit: int | None = None
    backfill_months: int | None = None
    config_errors: list[str] = field(default_factory=list)


@dataclass
class DiscoveredItem:
    source_id: str
    vendor: str
    url: str
    title: str = ""
    published_at: str | None = None
    summary: str | None = None
    origin: str = ""
    categories: list[str] = field(default_factory=list)


@dataclass
class DiscoveryOutcome:
    items: list[DiscoveredItem] = field(default_factory=list)
    raw: int = 0
    filtered: dict[str, int] = field(default_factory=dict)


# 每种信源支持的配置字段白名单：拼错或不适用于该类型的字段直接报错，不静默失效
_COMMON_KEYS = {
    "id",
    "vendor",
    "name",
    "url",
    "type",
    "intervalHours",
    "enabled",
    "allowedHosts",
    "notes",
    "tier",
    "allowUrlPrefixes",
    "denyUrlPrefixes",
    "ingestNoiseFilter",
    "publishedAfter",
    "backfill",
}
SOURCE_TYPE_KEYS: dict[str, set[str]] = {
    "rss": _COMMON_KEYS | {"allowCategories", "denyCategories"},
    "sitemap": _COMMON_KEYS | {"pathPatterns"},
    "news": _COMMON_KEYS | {"pathPatterns"},
    "changelog": _COMMON_KEYS | {"pathPatterns"},
    "api": _COMMON_KEYS | {"pathPatterns"},
    "github": _COMMON_KEYS | {"repos", "org"},
    "huggingface": _COMMON_KEYS | {"org"},
}
NOISE_FILTER_KEYS = {"dropMarkersTitleOnly", "dropMarkers", "keepIfMatches"}
BACKFILL_KEYS = {"limit", "months"}
PUBLISHED_AFTER_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$")


def _is_str_list(value) -> bool:
    return isinstance(value, list) and all(isinstance(item, str) and item.strip() for item in value)


def _is_positive_int(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 1


def validate_source_raw(raw: dict) -> list[str]:
    """校验单个信源配置，返回错误列表；空列表表示有效。"""
    errors: list[str] = []
    source_type = str(raw.get("type") or "")
    allowed = SOURCE_TYPE_KEYS.get(source_type)
    if allowed is None:
        return [f"未知来源类型: {source_type or '空'}"]
    unknown = sorted(set(raw.keys()) - allowed)
    if unknown:
        errors.append("不支持的配置项: " + ", ".join(unknown))

    for key in ("allowUrlPrefixes", "denyUrlPrefixes", "allowCategories", "denyCategories", "allowedHosts", "pathPatterns"):
        if key in raw and not _is_str_list(raw.get(key)):
            errors.append(f"{key} 必须是字符串数组")
    if "enabled" in raw and not isinstance(raw.get("enabled"), bool):
        errors.append("enabled 必须是布尔值")
    if "intervalHours" in raw and (not isinstance(raw.get("intervalHours"), (int, float)) or raw.get("intervalHours") <= 0):
        errors.append("intervalHours 必须是正数")
    if "tier" in raw and (not isinstance(raw.get("tier"), str) or not raw.get("tier").strip()):
        errors.append("tier 必须是非空字符串")

    noise = raw.get("ingestNoiseFilter")
    if noise is not None:
        if not isinstance(noise, dict):
            errors.append("ingestNoiseFilter 必须是对象")
        else:
            bad = sorted(set(noise.keys()) - NOISE_FILTER_KEYS)
            if bad:
                errors.append("ingestNoiseFilter 不支持的配置项: " + ", ".join(bad))
            for key, value in noise.items():
                if key in NOISE_FILTER_KEYS and not _is_str_list(value):
                    errors.append(f"ingestNoiseFilter.{key} 必须是字符串数组")

    published_after = raw.get("publishedAfter")
    if published_after is not None:
        if not isinstance(published_after, str) or not PUBLISHED_AFTER_RE.match(published_after):
            errors.append("publishedAfter 必须是完整的 UTC 时间（例如 2026-10-01T00:00:00Z）")
        else:
            try:
                datetime.fromisoformat(published_after.replace("Z", "+00:00"))
            except ValueError:
                errors.append("publishedAfter 不是合法时间")

    backfill = raw.get("backfill")
    if backfill is not None:
        if not isinstance(backfill, dict):
            errors.append("backfill 必须是对象")
        else:
            bad = sorted(set(backfill.keys()) - BACKFILL_KEYS)
            if bad:
                errors.append("backfill 不支持的配置项: " + ", ".join(bad))
            for key, value in backfill.items():
                if key in BACKFILL_KEYS and not _is_positive_int(value):
                    errors.append(f"backfill.{key} 必须是正整数")
    return errors


def load_sources(path: Path) -> list[Source]:
    data = json.loads(path.read_text(encoding="utf-8"))
    defaults = data.get("defaults", {})
    sources: list[Source] = []
    for raw in data.get("sources", []):
        errors = validate_source_raw(raw)
        noise = raw.get("ingestNoiseFilter") if isinstance(raw.get("ingestNoiseFilter"), dict) else {}
        noise_filter = {
            key: [str(item) for item in value]
            for key, value in noise.items()
            if key in NOISE_FILTER_KEYS and isinstance(value, list)
        }
        backfill = raw.get("backfill") if isinstance(raw.get("backfill"), dict) else {}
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
                tier=str(raw.get("tier") or "T1"),
                allow_url_prefixes=list(raw.get("allowUrlPrefixes", []) or []),
                deny_url_prefixes=list(raw.get("denyUrlPrefixes", []) or []),
                allow_categories=list(raw.get("allowCategories", []) or []),
                deny_categories=list(raw.get("denyCategories", []) or []),
                noise_filter=noise_filter,
                published_after=raw.get("publishedAfter"),
                backfill_limit=int(backfill["limit"]) if _is_positive_int(backfill.get("limit")) else None,
                backfill_months=int(backfill["months"]) if _is_positive_int(backfill.get("months")) else None,
                config_errors=errors,
            )
        )
    return sources


# ---------- 列表级准入过滤 ----------


def matches_prefixes(url: str, allow: list[str], deny: list[str]) -> bool:
    """deny 优先；allow 非空时只放行指定前缀。"""
    if any(url.startswith(prefix) for prefix in deny):
        return False
    if allow and not any(url.startswith(prefix) for prefix in allow):
        return False
    return True


def noise_filter_reason(
    source: Source,
    title: str,
    excerpt: str = "",
    categories: list[str] | None = None,
) -> str | None:
    """返回 'category' / 'noise' / None：信源级分类与噪声词过滤（大小写不敏感）。"""
    cats = [str(item).lower() for item in (categories or [])]
    if source.deny_categories and any(
        item.lower() in cats for item in source.deny_categories
    ):
        return "category"
    if source.allow_categories and not any(
        item.lower() in cats for item in source.allow_categories
    ):
        return "category"
    noise = source.noise_filter
    if not noise:
        return None

    def has(text: str, words: list[str] | None) -> bool:
        return any(word.lower() in text for word in (words or []))

    title_text = (title or "").lower()
    haystack = f"{title_text}\n{(excerpt or '').lower()}"
    if has(haystack, noise.get("keepIfMatches")):
        return None
    if has(title_text, noise.get("dropMarkersTitleOnly")) or has(haystack, noise.get("dropMarkers")):
        return "noise"
    return None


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
            elif name == "category":
                category = clean_text(child.text or child.get("term") or "", 80)
                if category:
                    categories = data.setdefault("categories", [])
                    if category not in categories and len(categories) < 10:
                        categories.append(category)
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
    if BLACKLIST.search(text) or NON_MODEL_TITLE.search(title) or NON_RELEASE_TITLE.search(title):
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
                categories=list(entry.get("categories", [])),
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
    """路径匹配：/blog/ 同时匹配 /blog 与 /blog/xxx（兼容查询参数形式的文章链接）。"""
    if not patterns:
        return True
    path = urllib.parse.urlsplit(url).path.lower().rstrip("/") or "/"
    for pattern in patterns:
        base = pattern.lower().rstrip("/")
        if not base:
            continue
        if path == base or path.startswith(base + "/"):
            return True
    return False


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


def _github_org_repos_from_html(text: str, org: str) -> list[dict]:
    """从 GitHub 组织仓库页内嵌 JSON 解析仓库列表（API 限流时的兜底）。"""
    repos: list[dict] = []
    pattern = re.compile(
        r'"type":"Public","name":"((?:[^"\\]|\\.)*)","owner":"([^"]*)","isFork":(true|false),'
        r'"description":(null|"(?:[^"\\]|\\.)*")'
    )
    for match in pattern.finditer(text or ""):
        try:
            name = json.loads(f'"{match.group(1)}"')
            owner = match.group(2)
            is_fork = match.group(3) == "true"
            desc_raw = match.group(4)
            description = None if desc_raw == "null" else json.loads(desc_raw)
        except (ValueError, json.JSONDecodeError):
            continue
        if is_fork or not name or owner.lower() != org.lower():
            continue
        if name in (".github",) or name.endswith(".github.io"):
            continue
        repos.append({"name": name, "description": description})
    return repos


def _github_org_repos(client: HttpClient, source: Source, settings: Settings, headers) -> list[dict]:
    org = source.org or ""
    if not org:
        return []
    try:
        data = client.get_json(
            f"https://api.github.com/orgs/{org}/repos?sort=created&direction=desc&per_page=100",
            extra_headers=headers,
        )
        if isinstance(data, list):
            return [
                {
                    "name": repo.get("name") or "",
                    "full_name": repo.get("full_name") or f"{org}/{repo.get('name') or ''}",
                    "html_url": repo.get("html_url") or "",
                    "description": repo.get("description"),
                    "created_at": repo.get("created_at"),
                }
                for repo in data
                if isinstance(repo, dict)
            ]
    except FetchError as exc:
        # GitHub API 在共享出口 IP 上容易 403/429 限流：退回组织仓库页 HTML
        message = str(exc)
        if not any(code in message for code in ("403", "429")):
            raise

    repos: list[dict] = []
    seen: set[str] = set()
    for page in range(1, 4):
        try:
            response = client.get(
                f"https://github.com/orgs/{org}/repositories?type=all&page={page}",
                accept="text/html,*/*",
            )
        except FetchError:
            if page == 1 and not repos:
                raise
            break
        entries = _github_org_repos_from_html(response.text, org)
        if not entries:
            break
        added = 0
        for entry in entries:
            name = entry["name"]
            if not name or name in seen:
                continue
            seen.add(name)
            added += 1
            repos.append(
                {
                    "name": name,
                    "full_name": f"{org}/{name}",
                    "html_url": f"https://github.com/{org}/{name}",
                    "description": entry.get("description"),
                    "created_at": None,
                }
            )
        if added == 0 or len(entries) < 25:
            break
    return repos


def _discover_github(client: HttpClient, source: Source, settings: Settings) -> list[DiscoveredItem]:
    items: list[DiscoveredItem] = []
    repos = list(source.repos)
    headers = {"Authorization": f"Bearer {settings.github_token}"} if settings.github_token else None

    if not repos and source.org:
        for repo in _github_org_repos(client, source, settings, headers):
            if not repo.get("html_url"):
                continue
            full_name = repo.get("full_name") or f"{source.org}/{repo.get('name', '')}"
            items.append(
                DiscoveredItem(
                    source_id=source.id,
                    vendor=source.vendor,
                    url=repo["html_url"],
                    title=f"{full_name}: {repo.get('description') or ''}".strip(),
                    published_at=parse_date(repo.get("created_at")),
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
    client: HttpClient,
    source: Source,
    settings: Settings,
    hints: set[str],
    *,
    first_import: bool = False,
) -> DiscoveryOutcome:
    handler = HANDLERS.get(source.type)
    if handler is None:
        raise FetchError(f"未知来源类型: {source.type}")

    raw_items = handler(client, source, settings)
    outcome = DiscoveryOutcome(raw=len(raw_items))
    # 首次导入配置了 backfill.months 时，用更长的回看窗口回填历史模型仓库
    if first_import and source.backfill_months:
        cutoff = cutoff_iso(source.backfill_months * 30)
    else:
        cutoff = cutoff_iso(settings.lookback_days)
    max_items = settings.max_items_per_source * 2
    if first_import and source.backfill_limit:
        max_items = source.backfill_limit

    def bump(reason: str) -> None:
        outcome.filtered[reason] = outcome.filtered.get(reason, 0) + 1

    seen: set[str] = set()
    for item in raw_items:
        key = normalize_url(item.url)
        if not key or key in seen:
            bump("duplicate_url")
            continue
        seen.add(key)
        # 列表级准入：前缀 → 分类/噪声词 → 固定起点 → 回看窗口
        if not matches_prefixes(item.url, source.allow_url_prefixes, source.deny_url_prefixes):
            bump("prefix")
            continue
        noise_reason = noise_filter_reason(source, item.title, item.summary or "", item.categories)
        if noise_reason:
            bump(noise_reason)
            continue
        if source.published_after and (
            not item.published_at or item.published_at <= source.published_after[:10]
        ):
            bump("published_after")
            continue
        if item.published_at and item.published_at < cutoff:
            bump("lookback")
            continue
        if item.origin == "github-repo":
            repo_name = urllib.parse.urlsplit(item.url).path.strip("/").split("/")[-1]
            if not is_model_repo(repo_name, item.summary or ""):
                bump("non_model")
                continue
        # 标题已知时（RSS/GitHub/HF）先用规则过滤，减少无谓抓取；
        # Hugging Face 模型与 GitHub 新仓库本身就是发布产物，不要求标题含「发布」字样。
        elif (
            item.title
            and item.origin != "huggingface"
            and not is_release_candidate(item.title, item.summary, hints)
        ):
            bump("release_keyword")
            continue
        outcome.items.append(item)
        if len(outcome.items) >= max_items:
            break
    return outcome
