"""通用工具：URL 规范化、日期解析、名称归一化。"""

from __future__ import annotations

import datetime as dt
import email.utils
import hashlib
import re
import unicodedata
import urllib.parse

TRACKING_PARAMS = {
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_term",
    "utm_content",
    "ref",
    "source",
    "spm",
    "from",
    "fbclid",
    "gclid",
}


def normalize_url(url: str) -> str:
    """去 www、去追踪参数、去 fragment、统一小写，用于去重比对。"""
    if not url:
        return ""
    parts = urllib.parse.urlsplit(url.strip())
    scheme = (parts.scheme or "https").lower()
    netloc = parts.netloc.lower()
    if netloc.startswith("www."):
        netloc = netloc[4:]
    path = re.sub(r"/+$", "", parts.path) or "/"
    query = [
        (key, value)
        for key, value in urllib.parse.parse_qsl(parts.query, keep_blank_values=False)
        if key.lower() not in TRACKING_PARAMS
    ]
    query.sort()
    return urllib.parse.urlunsplit((scheme, netloc, path, urllib.parse.urlencode(query), ""))


def parse_date(value) -> str | None:
    """把常见日期格式解析为 YYYY-MM-DD；无法解析时返回 None。"""
    if value is None or value == "":
        return None
    if isinstance(value, (int, float)):
        return dt.datetime.fromtimestamp(float(value), dt.timezone.utc).date().isoformat()

    text = str(value).strip()
    if not text:
        return None

    try:
        return dt.datetime.fromisoformat(text.replace("Z", "+00:00")).date().isoformat()
    except ValueError:
        pass

    try:
        parsed = email.utils.parsedate_to_datetime(text)
        if parsed:
            return parsed.date().isoformat()
    except (TypeError, ValueError):
        pass

    match = re.search(r"(\d{4})[-/年.](\d{1,2})[-/月.](\d{1,2})", text)
    if match:
        try:
            return dt.date(int(match.group(1)), int(match.group(2)), int(match.group(3))).isoformat()
        except ValueError:
            return None
    return None


def today_iso() -> str:
    return dt.date.today().isoformat()


def cutoff_iso(days: int) -> str:
    return (dt.date.today() - dt.timedelta(days=days)).isoformat()


def clean_text(text: str | None, limit: int | None = None) -> str:
    value = re.sub(r"\s+", " ", text or "").strip()
    if limit and len(value) > limit:
        value = value[: limit - 1].rstrip() + "…"
    return value


def normalize_name(value: str | None) -> str:
    """名称比对用：忽略大小写、空白与常见分隔符。"""
    text = unicodedata.normalize("NFKC", value or "").lower()
    return re.sub(r"[\s\-_·・:：]+", "", text)


def slugify(value: str) -> str:
    text = unicodedata.normalize("NFKD", value or "").lower()
    text = re.sub(r"[^a-z0-9]+", "-", text).strip("-")
    if not text:
        text = "item-" + hashlib.sha1((value or "").encode("utf-8")).hexdigest()[:8]
    return text[:60]


def host_of(url: str) -> str:
    return urllib.parse.urlsplit(url).netloc.lower()


def host_allowed(url: str, allowed_hosts: list[str]) -> bool:
    host = host_of(url)
    if not host:
        return False
    for allowed in allowed_hosts:
        allowed = allowed.lower().strip()
        if not allowed:
            continue
        if host == allowed or host.endswith("." + allowed):
            return True
    return False
