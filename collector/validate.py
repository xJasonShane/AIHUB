"""字段校验：只有通过来源与字段校验的候选才能写入正式 JSON。"""

from __future__ import annotations

import datetime as dt
import re
from dataclasses import dataclass, field

from .extract import CATEGORIES, RELEASE_TYPES, Candidate
from .utils import host_allowed, normalize_name

MIN_DATE = dt.date(2015, 1, 1)
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


@dataclass
class ValidationResult:
    ok: bool
    errors: list[str] = field(default_factory=list)


def validate_candidate(
    candidate: Candidate,
    *,
    vendor_slugs: set[str],
    allowed_hosts: list[str],
    page_text: str,
) -> ValidationResult:
    errors: list[str] = []

    if candidate.vendor not in vendor_slugs:
        errors.append(f"未知厂商: {candidate.vendor}")

    if not candidate.url.startswith("https://"):
        errors.append("来源 URL 必须是 https")
    elif allowed_hosts and not host_allowed(candidate.url, allowed_hosts):
        errors.append("来源 URL 不在官方域名白名单内")

    if not candidate.official_title.strip():
        errors.append("缺少官方公告标题")

    if not candidate.model_name:
        errors.append("缺少模型名称")
    else:
        if len(candidate.model_name) > 80:
            errors.append("模型名称过长")
        if normalize_name(candidate.model_name) not in normalize_name(page_text):
            errors.append("模型名称未出现在官方公告正文中")

    date = candidate.release_date
    if not date or not DATE_RE.match(date):
        errors.append("发布日期格式错误")
    else:
        try:
            parsed = dt.date.fromisoformat(date)
        except ValueError:
            errors.append("发布日期无效")
        else:
            if parsed > dt.date.today() + dt.timedelta(days=1):
                errors.append("发布日期晚于当前日期")
            if parsed < MIN_DATE:
                errors.append("发布日期过早")

    if candidate.category and candidate.category not in CATEGORIES:
        errors.append(f"模型类别不在允许范围: {candidate.category}")
    if candidate.release_type and candidate.release_type not in RELEASE_TYPES:
        errors.append(f"发布类型不在允许范围: {candidate.release_type}")

    if not candidate.summary or len(candidate.summary) < 10:
        errors.append("简介过短或缺失")
    elif len(candidate.summary) > 400:
        errors.append("简介过长")

    if len(candidate.highlights) > 5:
        errors.append("要点数量过多")
    for item in candidate.highlights:
        if len(item) > 120:
            errors.append("存在过长的要点")

    for key, value in candidate.specs.items():
        if len(key) > 40 or len(value) > 200:
            errors.append("存在过长的参数项")

    if candidate.specs and not candidate.specs_source:
        errors.append("缺少参数来源")
    if (
        candidate.specs_source
        and allowed_hosts
        and not host_allowed(candidate.specs_source, allowed_hosts)
    ):
        errors.append("参数来源不在官方域名白名单内")

    return ValidationResult(not errors, errors)
