"""展示标题：把英文官方标题转换为自洽的中文标题（参考 AIHOT 的标题自洽与防幻觉规则）。

规则提取路径始终可用：保留模型名、产品名、版本号原文，只补中文动作和主体，不编造信息；
AI 提取路径产出的 titleZh 会经过同一套中文标题校验，不通过则回退到规则结果。
"""

from __future__ import annotations

import html
import re

CJK_RE = re.compile(r"[\u4e00-\u9fff]")
CJK_END_RE = re.compile(r"[\u4e00-\u9fff]$")
TITLE_LEAD_RE = re.compile(
    r"^(introducing|announcing|launching|releasing|unveiling|presenting|meet|now available:?|available now:?)\s+"
    r"(the\s+|our\s+|new\s+)?",
    re.I,
)
TITLE_SEPARATOR_RE = re.compile(r"\s+[|—–·-]\s+")
VENDOR_LAUNCH_RE = re.compile(
    r"^\s*(?P<vendor>.+?)\s+(?:launches|launch|introduces|introduce|releases|release|unveils|unveil)\s+",
    re.I,
)
PREVIEW_RE = re.compile(r"\b(preview|beta|experimental)\b|预览|内测|公测|实验版", re.I)
OPEN_WEIGHTS_RE = re.compile(r"\bopen[- ]?weights?\b|\bopen[- ]?source\b", re.I)
UPDATE_RE = re.compile(r"\b(update|updates|upgraded?|refresh|major release)\b", re.I)
BANNED_TITLE_WORDS = re.compile(
    r"(重磅|颠覆|革命性|划时代|炸裂|必读|不容错过|重新定义|史上最|最强|首个|唯一|创纪录)"
)

# 展示标题中使用的厂商短名（英文品牌保持原文，中文厂商用通行中文名）
VENDOR_DISPLAY = {
    "openai": "OpenAI",
    "anthropic": "Anthropic",
    "google": "Google",
    "deepseek": "DeepSeek",
    "alibaba": "阿里",
    "meta": "Meta",
    "xai": "xAI",
    "moonshot": "月之暗面",
    "minimax": "MiniMax",
    "mistral": "Mistral AI",
    "zai": "智谱",
    "amazon": "AWS",
    "baidu": "百度",
    "tencent": "腾讯混元",
    "xiaomi": "小米",
    "stepfun": "阶跃星辰",
    "thinking-machines": "Thinking Machines",
    "microsoft": "微软",
    "nvidia": "NVIDIA",
    "cohere": "Cohere",
    "bytedance": "字节跳动",
    "huawei": "华为",
    "01-ai": "零一万物",
    "baichuan": "百川智能",
    "black-forest-labs": "Black Forest Labs",
    "stability-ai": "Stability AI",
    "runway": "Runway",
}

# 用于身份守卫与标题清理的厂商别名（英文/常见简称）
VENDOR_ALIASES = {
    "openai": ("OpenAI",),
    "anthropic": ("Anthropic",),
    "google": ("Google", "Google DeepMind"),
    "deepseek": ("DeepSeek",),
    "alibaba": ("Alibaba", "Qwen"),
    "meta": ("Meta", "Meta AI"),
    "xai": ("xAI",),
    "moonshot": ("Moonshot", "Moonshot AI"),
    "minimax": ("MiniMax",),
    "mistral": ("Mistral", "Mistral AI"),
    "zai": ("Z.ai", "Zhipu", "智谱"),
    "amazon": ("AWS", "Amazon"),
    "baidu": ("Baidu", "ERNIE"),
    "tencent": ("Tencent", "Hunyuan", "腾讯"),
    "xiaomi": ("Xiaomi",),
    "stepfun": ("StepFun", "Stepfun"),
    "thinking-machines": ("Thinking Machines",),
    "microsoft": ("Microsoft",),
    "nvidia": ("NVIDIA",),
    "cohere": ("Cohere",),
    "bytedance": ("ByteDance",),
    "huawei": ("Huawei",),
    "01-ai": ("01.AI", "Yi"),
    "baichuan": ("Baichuan",),
    "black-forest-labs": ("Black Forest Labs", "BFL"),
    "stability-ai": ("Stability AI",),
    "runway": ("Runway",),
}


def has_cjk(text: str | None) -> bool:
    return bool(text and CJK_RE.search(text))


def normalize_text(text: str | None) -> str:
    value = html.unescape(text or "")
    value = (
        value.replace("\u2011", "-")
        .replace("\u2010", "-")
        .replace("\u2013", "–")
        .replace("\u2014", "—")
        .replace("\u00a0", " ")
    )
    return re.sub(r"\s+", " ", value).strip()


def vendor_display(vendor: str, vendor_name: str | None = None) -> str:
    if vendor in VENDOR_DISPLAY:
        return VENDOR_DISPLAY[vendor]
    fallback = normalize_text(vendor_name)
    if fallback:
        return re.sub(r"（[^）]*）|\([^)]*\)", "", fallback).strip() or fallback
    return vendor


def _strip_vendor_launch_prefix(subject: str, vendor: str) -> str:
    aliases = list(VENDOR_ALIASES.get(vendor, ()))
    display = VENDOR_DISPLAY.get(vendor)
    if display and display not in aliases:
        aliases.append(display)
    if not aliases:
        return subject
    pattern = re.compile(
        r"^\s*(?:" + "|".join(re.escape(alias) for alias in aliases) + r")\s+(?:launches|launch|introduces|introduce|releases|release|unveils|unveil)\s+(?:the\s+|new\s+)?",
        re.I,
    )
    return pattern.sub("", subject, count=1).strip()


def subject_from_title(original_title: str, vendor: str, model_name: str | None = None) -> str:
    """从原标题中抽取模型/产品主体（去掉导语、站点后缀与副标题）。"""
    text = normalize_text(original_title)
    if not text:
        return model_name or ""
    segments = [segment.strip() for segment in TITLE_SEPARATOR_RE.split(text) if segment.strip()]
    chosen = ""
    for index, segment in enumerate(segments):
        if TITLE_LEAD_RE.match(segment):
            chosen = TITLE_LEAD_RE.sub("", segment).strip()
            break
        if index == 0:
            chosen = segment
    if not chosen:
        chosen = segments[0] if segments else text
    if not chosen:
        chosen = text

    if ":" in chosen:
        head, _tail = chosen.split(":", 1)
        if len(head.strip()) >= 2:
            chosen = head.strip()

    # "Stability AI launches SDXL 0.9" 这类：去掉厂商 + 发布动词
    launch = VENDOR_LAUNCH_RE.match(chosen)
    if launch and launch.group("vendor").strip():
        chosen = chosen[launch.end():].strip()

    # 避免 "OpenAI 发布 OpenAI o3 / o4-mini" 重复厂商名
    if vendor == "openai":
        chosen = re.sub(r"^OpenAI\s+", "", chosen, flags=re.I).strip()
    chosen = TITLE_LEAD_RE.sub("", chosen).strip()
    chosen = _strip_vendor_launch_prefix(chosen, vendor)

    if not chosen or len(chosen) > 70:
        return model_name or chosen
    if model_name and len(chosen) > 60:
        return model_name
    if model_name and re.fullmatch(
        re.escape(model_name) + r"\s*(model|models|模型|系列)?", chosen, re.I
    ):
        return model_name
    return chosen


def _clean_chinese_title(title: str) -> str:
    """中文官方标题去掉站点后缀（" | DeepSeek API Docs"、" - MiniMax Research"）。"""
    value = re.sub(r"\s*[|｜]\s*[^|｜]+$", "", title).strip()
    value = re.sub(r"\s+[-—–]\s+[A-Za-z][A-Za-z .&/]*$", "", value).strip()
    return value or title


def build_chinese_title(
    *,
    vendor: str,
    original_title: str,
    model_name: str | None = None,
    release_type: str | None = None,
    open_weights: bool = False,
    origin: str = "",
    vendor_name: str | None = None,
) -> str:
    """把英文官方标题转成中文展示标题；原题已是中文则保留原文。"""
    original = normalize_text(original_title)
    if not original:
        return original
    if has_cjk(original):
        return _clean_chinese_title(original)

    subject = subject_from_title(original, vendor, model_name)
    if not subject:
        subject = model_name or original

    combined = f"{original} {release_type or ''}"
    if (
        open_weights
        or release_type == "开放权重"
        or origin in ("github-repo", "huggingface")
        or OPEN_WEIGHTS_RE.search(combined)
    ):
        verb = "开源"
    elif release_type == "重大更新" or UPDATE_RE.search(combined):
        verb = "更新"
    else:
        verb = "发布"

    display = vendor_display(vendor, vendor_name)
    if CJK_END_RE.search(display):
        title = f"{display}{verb} {subject}"
    else:
        title = f"{display} {verb} {subject}"

    if (release_type == "预览版" or PREVIEW_RE.search(original)) and (
        "预览" not in title and "preview" not in title.lower()
    ):
        title += " 预览版"
    return title


def acceptable_chinese_title(
    title: str | None,
    *,
    model_name: str | None = None,
    vendor: str | None = None,
    source_text: str = "",
) -> bool:
    """校验 AI 产出的中文标题：必须自洽含主体、不得出现来源中没有的公司、排除营销词。"""
    value = normalize_text(title)
    if len(value) < 4 or len(value) > 120:
        return False
    cjk_count = len(CJK_RE.findall(value))
    if cjk_count < 2:
        return False
    if BANNED_TITLE_WORDS.search(value):
        return False
    normalized_title = _normalize_for_match(value)
    if model_name:
        normalized_model = _normalize_for_match(model_name)
        if len(normalized_model) >= 2 and normalized_model not in normalized_title:
            return False
    if vendor:
        haystack = _normalize_for_match(f"{source_text} {model_name or ''}")
        for other_vendor, aliases in VENDOR_ALIASES.items():
            if other_vendor == vendor:
                continue
            for alias in aliases:
                if len(alias) < 2:
                    continue
                if alias.lower() in value.lower() and alias.lower() not in haystack:
                    return False
    return True


def _normalize_for_match(text: str) -> str:
    return re.sub(r"[\s\-_/·]+", "", normalize_text(text)).lower()


def clean_summary(summary: str | None) -> str:
    """去掉摘要里以英文原题作引用的尾巴（"官方公告标题为《...》。"）。"""
    value = normalize_text(summary)
    if not value:
        return value
    pattern = re.compile(r"，?官方公告标题为《([^》]*)》。?")
    match = pattern.search(value)
    if match and not has_cjk(match.group(1)):
        return pattern.sub("。", value, count=1).strip()
    return value
