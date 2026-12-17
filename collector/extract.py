"""从官方公告页面提取结构化候选数据：规则提取始终可用，AI 提取为可选增强。"""

from __future__ import annotations

import json
import re
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from html.parser import HTMLParser

from .config import Settings
from .filters import CONNECTOR_TOKENS, is_non_model_name, model_name_from_title
from .naming import acceptable_chinese_title, build_chinese_title, clean_summary
from .utils import clean_text, normalize_name, parse_date

CATEGORIES = ("文本", "推理", "编程", "图像", "视频", "语音", "音频", "多模态")
RELEASE_TYPES = ("正式发布", "预览版", "重大更新", "开放权重", "API 上线")

STOP_TOKENS = {
    "and",
    "with",
    "is",
    "are",
    "was",
    "were",
    "now",
    "available",
    "for",
    "the",
    "our",
    "new",
    "in",
    "on",
    "to",
    "of",
    "at",
    "from",
    "by",
    "model",
    "models",
    "family",
    "series",
    "release",
    "releases",
    "launch",
    "launches",
    "launched",
    "announcing",
    "introducing",
    "open",
    "weights",
    "api",
    "preview",
    "early",
    "access",
    "general",
    "availability",
    "its",
    "their",
    "today",
    "we",
    "us",
}

# 模型名中不应出现的连接词 / 平台词见 filters.CONNECTOR_TOKENS（出现即说明抓到的是功能或平台名称）

VERB_DESC_NAME = re.compile(
    r"(?:正式发布|正式推出|发布|推出|上线|开源|开放|亮相|宣布|登场)"
    r"\s*(?:了)?[^A-Za-z]{0,24}?"
    r"([A-Za-z][A-Za-z0-9.\-+]*(?:\s+[A-Za-z0-9][A-Za-z0-9.\-+]*){0,5})"
)
NAME_BEFORE = re.compile(
    r"([A-Za-z][A-Za-z0-9.\-+]*(?:[- ][A-Za-z0-9][A-Za-z0-9.\-+]*){0,5})"
    r"\s*(?:模型|系列|大模型|模型家族)?\s*(?:正式)?(?:发布|推出|上线|开源|开放|亮相|登场)"
)
EN_VERB_NAME = re.compile(
    r"(?:introducing|announcing|launching|meet|releasing|unveiling|presenting)"
    r"\s+(?:the\s+|our\s+|new\s+)?"
    r"([A-Z][A-Za-z0-9.\-+]*(?:\s+[A-Za-z0-9][A-Za-z0-9.\-+]*){0,5})",
    re.I,
)

CATEGORY_RULES = [
    ("语音", r"(transcribe|speech recognition|\basr\b|语音识别|语音转写|转录)"),
    ("音频", r"(audio|音频|music|音乐|\btts\b|语音合成|voice generation|语音生成)"),
    ("视频", r"(video|视频|world model|世界模型|gen-\d|aleph|\bgwm\b|seedance)"),
    ("图像", r"(image|图像|文生图|diffusion|flux|seedream|imagen|stable diffusion)"),
    ("编程", r"(code|coder|编程|coding|\bswe\b)"),
    ("推理", r"(reasoning|推理|thinking)"),
    ("多模态", r"(multimodal|多模态|vision|视觉|omni|realtime|\bvl\b)"),
]

DATE_IN_TEXT = re.compile(
    r"(20\d{2})[-/年.](\d{1,2})[-/月.](\d{1,2})日?"
    r"|((?:January|February|March|April|May|June|July|August|September|October|November|December)"
    r"\s+\d{1,2},\s*20\d{2})",
    re.I,
)

URL_DATE = re.compile(r"/(20\d{2})[/\-](0?[1-9]|1[0-2])[/\-](0?[1-9]|[12]\d|3[01])(?:[/\-]|$)")

# 单页应用常把发布时间放在 JSON-LD / 内联数据里（含 GitHub 仓库页的 createdAt）
MARKUP_DATE = re.compile(
    r'"(?:datePublished|dateCreated|createdAt|publishedAt|publishDate|publishTime|pubDate|发布时间)"'
    r'\s*:\s*"([^"]{4,40})"',
    re.I,
)

AI_SYSTEM_PROMPT = """你是 AIHUB 的数据提取与中文编辑助手。只根据提供的官方公告内容提取结构化信息，并且只输出 JSON。

规则：
1. 只能使用公告中明确出现的信息，禁止根据常识、记忆或推测补充。
2. 无法确认的字段必须为 null 或空数组/空对象。
3. releaseDate 必须是公告中出现的日期，格式 YYYY-MM-DD；无法确认则为 null。
4. 如果该公告不是「模型发布」或「模型重大更新」（例如只是功能更新、定价、活动、文档修订），isModelRelease 为 false。
5. titleZh 必须是自洽的中文标题：包含事件主体（模型/产品/公司）以及动作或结果，脱离来源名也能独立理解；保留必要的模型名、产品名、版本号和关键数字原文（如 GPT-6.3 Astra、Qwen4-Max、405B 不改写为 4050 亿）；不写「重磅」「颠覆」「首次」「重新定义」等营销词；原文是介绍、演示或分析（How / Guide / Analysis）时不得改写成「发布 / 推出 / 上线」；原文只提到此前已发布的内容时，不得写成今日发布；不得添加原文没有的公司、模型或能力。
6. summary 使用中文，首句即答案（谁做了什么、结果或变化是什么），控制在 30-120 字、最多 3 句；保留原文出现的数字、版本号、可用性与价格；AI 领域术语按通行译法，模型名、版本号、技术缩写和人名保留英文；不得用「本文介绍了」「据报道」开头；不得补写原文之外的事实或推断；不得强化原文语气。
7. highlights 最多 3 条、每条不超过 60 字，中文。
8. specs 只填写公告明确写出的参数，键和值都是字符串。

输出 JSON：
{
  "isModelRelease": true,
  "modelName": "模型名称或 null",
  "series": "模型系列或 null",
  "releaseDate": "YYYY-MM-DD 或 null",
  "releaseType": "正式发布|预览版|重大更新|开放权重|API 上线 或 null",
  "category": "文本|推理|编程|图像|视频|语音|音频|多模态 或 null",
  "titleZh": "中文展示标题或 null",
  "summary": "中文摘要或 null",
  "highlights": ["中文要点"],
  "specs": {"参数名": "参数值"},
  "officialTitle": "公告标题或 null"
}"""


class AIExtractionError(Exception):
    """AI 提取失败（网络、返回格式、JSON 解析等），需要进入待重试队列。"""


@dataclass
class PageInfo:
    url: str
    title: str = ""
    description: str = ""
    published_at: str | None = None
    text: str = ""


@dataclass
class Candidate:
    vendor: str
    source_id: str
    url: str
    official_title: str
    source_name: str
    model_name: str | None = None
    series: str | None = None
    release_date: str | None = None
    release_type: str | None = None
    category: str | None = None
    summary: str = ""
    highlights: list[str] = field(default_factory=list)
    specs: dict[str, str] = field(default_factory=dict)
    specs_source: str | None = None
    date_source: str = ""
    extracted_by: str = "rules"
    display_title: str = ""
    origin: str = ""


class _PageParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.title = ""
        self.description = ""
        self.published = ""
        self._skip = 0
        self._in_title = False
        self._chunks: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attributes = {key: (value or "") for key, value in attrs}
        if tag in ("script", "style", "noscript"):
            self._skip += 1
        elif tag == "title":
            self._in_title = True
        elif tag == "meta":
            name = (attributes.get("name") or attributes.get("property") or "").lower()
            itemprop = attributes.get("itemprop", "").lower()
            content = attributes.get("content", "")
            if name in ("description", "og:description") and not self.description:
                self.description = content
            elif name in ("og:title", "twitter:title") and not self.title:
                self.title = content
            elif (
                name
                in (
                    "article:published_time",
                    "og:published_time",
                    "publishdate",
                    "publish_date",
                    "date",
                )
                or itemprop in ("datepublished", "datecreated")
            ) and not self.published:
                self.published = content
        elif tag == "time" and not self.published:
            self.published = attributes.get("datetime", "")

    def handle_endtag(self, tag: str) -> None:
        if tag in ("script", "style", "noscript") and self._skip:
            self._skip -= 1
        elif tag == "title":
            self._in_title = False

    def handle_data(self, data: str) -> None:
        if self._in_title and not self.title:
            self.title = data.strip()
        if not self._skip:
            self._chunks.append(data)


def find_date_in_text(text: str, limit: int = 1200) -> str | None:
    match = DATE_IN_TEXT.search(text[:limit])
    if not match:
        return None
    if match.group(1):
        return parse_date(f"{match.group(1)}-{match.group(2)}-{match.group(3)}")
    return parse_date(match.group(4))


SHORT_URL_DATE = re.compile(r"/news/(?:news)?(\d{2})(\d{2})(\d{2})(?:/|$)")


def date_from_url(url: str) -> str | None:
    """从新闻站点常见的 /2026/12/07/ 或 news261214 路径中提取发布日期。"""
    text = url or ""
    match = URL_DATE.search(text)
    if match:
        return parse_date(f"{match.group(1)}-{match.group(2)}-{match.group(3)}")
    short = SHORT_URL_DATE.search(text)
    if short:
        year, month, day = (int(part) for part in short.groups())
        if 20 <= year <= 39 and 1 <= month <= 12 and 1 <= day <= 31:
            return parse_date(f"{2000 + year}-{month:02d}-{day:02d}")
    return None


def date_from_markup(html: str) -> str | None:
    """从 JSON-LD 或内联数据中提取发布时间。"""
    for match in MARKUP_DATE.finditer(html or ""):
        parsed = parse_date(match.group(1))
        if parsed:
            return parsed
    return None


def parse_page(url: str, html: str) -> PageInfo:
    parser = _PageParser()
    try:
        parser.feed(html)
    except Exception:  # noqa: BLE001
        pass
    text = clean_text(" ".join(parser._chunks), 12000)
    published = (
        parse_date(parser.published)
        or date_from_markup(html)
        or date_from_url(url)
        or find_date_in_text(text)
        or find_date_in_text(text, 6000)
    )
    return PageInfo(
        url=url,
        title=clean_text(parser.title, 200),
        description=clean_text(parser.description, 500),
        published_at=published,
        text=text,
    )


def _clean_name(raw: str) -> str:
    tokens = [token for token in re.split(r"\s+", raw.strip()) if token]
    while tokens and tokens[-1].lower().strip(".,:;") in STOP_TOKENS:
        tokens.pop()
    while tokens and tokens[0].lower().strip(".,:;") in STOP_TOKENS:
        tokens.pop(0)
    return " ".join(tokens).strip(" .,;:-")


CJK_TEXT = re.compile(r"[\u4e00-\u9fff]")
CJK_TITLE_LEAD = re.compile(
    r"^([A-Za-z][A-Za-z0-9.\-+ ]{1,50}?)(?=\s*[\u4e00-\u9fff，,：:|｜])"
)


def _chinese_title_lead(title: str) -> str | None:
    """中文标题通常以「模型名 + 中文动作」开头（如 DeepSeek-R1 发布）。"""
    if not CJK_TEXT.search(title):
        return None
    match = CJK_TITLE_LEAD.match(title.strip())
    if not match:
        return None
    lead = match.group(1).strip()
    if not lead or len(lead) > 50 or not re.search(r"\d", lead):
        return None
    if len(lead.split()) > 6 or is_non_model_name(lead):
        return None
    return lead


def extract_name(title: str, page_text: str, hints: set[str], vendor_name: str) -> str | None:
    """从标题中提取模型名，并要求该名称确实出现在公告正文中。

    名称中若包含厂商名（例如「NVIDIA Nemotron 3.5」），厂商名之外的部分必须
    含有版本号或已知模型提示词，避免把「OpenAI for Chile」这类地区公告当成模型。
    """
    haystack = normalize_name(page_text)
    vendor_key = normalize_name(vendor_name)

    # 「DeepSeek-V4.1-Flash-1214: More Autonomy, Less Effort」这类标题没有发布动词，
    # 模型名就是分隔符前的开头片段。
    lead = model_name_from_title(title)
    if lead and normalize_name(lead) in haystack:
        return lead

    # 中文官方标题：优先取开头的主体，避免把正文/副标题里提到的其他模型当成模型名
    cn_lead = _chinese_title_lead(title)
    if cn_lead and normalize_name(cn_lead) in haystack and not is_non_model_name(cn_lead):
        return cn_lead

    for pattern in (EN_VERB_NAME, VERB_DESC_NAME, NAME_BEFORE):
        for match in pattern.finditer(title):
            name = _clean_name(match.group(1))
            if len(name) < 3:
                continue
            tokens = [token.lower().strip(".,:;") for token in re.split(r"\s+", name)]
            # 「X for Y」「X in the API」这类短语不是模型名
            if any(token in CONNECTOR_TOKENS for token in tokens):
                continue
            key = normalize_name(name)
            if not key or key == vendor_key:
                continue
            remainder = key.replace(vendor_key, "", 1) if vendor_key and vendor_key in key else key
            if not re.search(r"\d", remainder) and not any(
                hint in remainder for hint in hints if len(hint) >= 3
            ):
                continue
            if key not in haystack:
                continue
            if is_non_model_name(name):
                continue
            return name
    return None


def infer_category(title: str) -> str | None:
    lowered = title.lower()
    for category, pattern in CATEGORY_RULES:
        if re.search(pattern, lowered, re.I):
            return category
    return None


def infer_release_type(title: str, description: str = "") -> str:
    text = f"{title} {description}".lower()
    if re.search(
        r"(preview|early access|\bbeta\b|预览|内测|公测|private preview|limited access|研究预览)",
        text,
    ):
        return "预览版"
    if re.search(
        r"(open[- ]?weights?|开源|开放权重|apache 2\.0|mit license|open[- ]source)", text
    ):
        return "开放权重"
    if re.search(r"(api 上线|api available|now available in the api|api 正式|上线 api)", text):
        return "API 上线"
    return "正式发布"


def rule_summary(
    vendor_name: str,
    title: str,
    date: str,
    model_name: str | None,
    origin: str = "",
    display_title: str = "",
) -> str:
    if origin == "huggingface":
        return f"{vendor_name} 于 {date} 在官方 Hugging Face 组织发布 {model_name or display_title or title}。"
    if origin == "github-repo":
        return f"{vendor_name} 于 {date} 在官方 GitHub 组织发布 {model_name or display_title or title}。"
    if model_name:
        return f"{vendor_name} 于 {date} 发布 {model_name}。"
    return f"{vendor_name} 于 {date} 发布 {display_title or title}。"


def build_candidate(
    *,
    vendor: str,
    vendor_name: str,
    source_id: str,
    source_name: str,
    url: str,
    title: str,
    date: str | None,
    date_source: str,
    page: PageInfo,
    hints: set[str],
    explicit_name: str | None = None,
    origin: str = "",
) -> Candidate | None:
    if not date:
        return None
    model_name = explicit_name or extract_name(title, page.text, hints, vendor_name)
    if not model_name:
        return None
    release_type = infer_release_type(title, page.description)
    display_title = build_chinese_title(
        vendor=vendor,
        original_title=title,
        model_name=model_name,
        release_type=release_type,
        open_weights=release_type == "开放权重" or origin in ("github-repo", "huggingface"),
        origin=origin,
        vendor_name=vendor_name,
    )
    return Candidate(
        vendor=vendor,
        source_id=source_id,
        url=url,
        official_title=clean_text(title, 160),
        source_name=source_name,
        model_name=model_name,
        release_date=date,
        release_type=release_type,
        category=infer_category(title),
        summary=rule_summary(vendor_name, clean_text(title, 120), date, model_name, origin, display_title),
        date_source=date_source,
        extracted_by="rules",
        display_title=display_title,
        origin=origin,
    )


# ---------- AI 提取 ----------


def parse_ai_json(content: str) -> dict:
    text = (content or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?", "", text).strip()
        text = re.sub(r"```$", "", text).strip()
    start = text.find("{")
    end = text.rfind("}")
    if start == -1 or end == -1 or end <= start:
        raise AIExtractionError("AI 返回内容不含 JSON 对象")
    try:
        data = json.loads(text[start : end + 1])
    except json.JSONDecodeError as exc:
        raise AIExtractionError(f"AI 返回 JSON 解析失败: {exc}") from exc
    if not isinstance(data, dict):
        raise AIExtractionError("AI 返回 JSON 不是对象")
    return data


def ai_extract(
    settings: Settings,
    *,
    title: str,
    url: str,
    known_date: str | None,
    page_text: str,
    vendor_name: str,
) -> dict:
    if not settings.ai_enabled:
        raise AIExtractionError("未配置 AI API")

    user_content = (
        f"厂商：{vendor_name}\n"
        f"公告标题：{title}\n"
        f"公告 URL：{url}\n"
        f"来源标注的发布日期：{known_date or '未知'}\n\n"
        f"公告正文（截断）：\n{page_text[:6000]}"
    )
    payload = {
        "model": settings.ai_model,
        "temperature": 0,
        "response_format": {"type": "json_object"},
        "messages": [
            {"role": "system", "content": AI_SYSTEM_PROMPT},
            {"role": "user", "content": user_content},
        ],
    }
    request = urllib.request.Request(
        f"{settings.ai_api_base}/chat/completions",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {settings.ai_api_key}",
            "User-Agent": settings.user_agent,
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=settings.ai_timeout) as response:
            data = json.loads(response.read().decode("utf-8", "ignore"))
        content = data["choices"][0]["message"]["content"]
    except (urllib.error.URLError, KeyError, IndexError, json.JSONDecodeError) as exc:
        raise AIExtractionError(f"AI 调用失败: {exc}") from exc
    return parse_ai_json(content)


def apply_ai(candidate: Candidate, ai: dict, page: PageInfo) -> tuple[Candidate | None, list[str]]:
    """把 AI 结果合并进候选；返回 (候选或 None, 警告列表)。None 表示不是模型发布。"""
    warnings: list[str] = []
    if ai.get("isModelRelease") is False:
        return None, warnings

    name = ai.get("modelName")
    if isinstance(name, str) and name.strip():
        cleaned = _clean_name(name)
        if cleaned and normalize_name(cleaned) in normalize_name(page.text):
            candidate.model_name = cleaned
        else:
            warnings.append("AI 返回的模型名未出现在公告正文中，已忽略")

    series = ai.get("series")
    if isinstance(series, str) and series.strip():
        candidate.series = clean_text(series, 40)

    category = ai.get("category")
    if category in CATEGORIES:
        candidate.category = category

    release_type = ai.get("releaseType")
    if release_type in RELEASE_TYPES:
        candidate.release_type = release_type

    ai_date = ai.get("releaseDate")
    if isinstance(ai_date, str) and ai_date and ai_date != candidate.release_date:
        warnings.append(
            f"AI 提取日期 {ai_date} 与来源日期 {candidate.release_date} 不一致，保留来源日期"
        )

    title_zh = ai.get("titleZh")
    if isinstance(title_zh, str) and title_zh.strip():
        if acceptable_chinese_title(
            title_zh,
            model_name=candidate.model_name,
            vendor=candidate.vendor,
            source_text=f"{page.title} {page.description} {page.text}",
        ):
            candidate.display_title = clean_text(title_zh, 120)
        else:
            warnings.append("AI 返回的中文标题未通过自洽校验，已回退到规则生成标题")

    summary = ai.get("summary")
    if isinstance(summary, str) and len(summary.strip()) >= 10:
        candidate.summary = clean_summary(clean_text(summary, 400))

    highlights = ai.get("highlights")
    if isinstance(highlights, list):
        cleaned = [clean_text(str(item), 120) for item in highlights if str(item).strip()]
        candidate.highlights = [item for item in cleaned if item][:3]

    specs = ai.get("specs")
    if isinstance(specs, dict):
        candidate.specs = {
            clean_text(str(key), 40): clean_text(str(value), 200)
            for key, value in specs.items()
            if str(key).strip() and str(value).strip()
        }
        if candidate.specs:
            candidate.specs_source = candidate.url

    candidate.extracted_by = "ai"
    return candidate, warnings
