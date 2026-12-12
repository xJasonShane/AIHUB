/** 字段校验：只有通过来源与字段校验的候选才能写入正式数据。 */

import { CATEGORIES, RELEASE_TYPES, type Candidate } from './types.js';
import { hostAllowed, normalizeName, parseDate } from './utils.js';

const MIN_DATE = '2015-01-01';

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

export function validateCandidate(
  candidate: Candidate,
  options: { vendorSlugs: Set<string>; allowedHosts: string[]; pageText: string },
): ValidationResult {
  const errors: string[] = [];
  if (!options.vendorSlugs.has(candidate.vendor)) {
    errors.push(`未知厂商: ${candidate.vendor}`);
  }
  if (!candidate.url.startsWith('https://')) {
    errors.push('来源 URL 必须是 https');
  } else if (options.allowedHosts.length > 0 && !hostAllowed(candidate.url, options.allowedHosts)) {
    errors.push('来源 URL 不在官方域名白名单内');
  }
  if (!candidate.officialTitle.trim()) {
    errors.push('缺少官方公告标题');
  }
  if (!candidate.modelName) {
    errors.push('缺少模型名称');
  } else {
    if (candidate.modelName.length > 80) {
      errors.push('模型名称过长');
    }
    if (!normalizeName(options.pageText).includes(normalizeName(candidate.modelName))) {
      errors.push('模型名称未出现在官方公告正文中');
    }
  }
  const date = candidate.releaseDate;
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    errors.push('发布日期格式错误');
  } else {
    const parsed = parseDate(date);
    if (!parsed) {
      errors.push('发布日期无效');
    } else {
      const today = new Date();
      today.setUTCDate(today.getUTCDate() + 1);
      if (parsed > today.toISOString().slice(0, 10)) {
        errors.push('发布日期晚于当前日期');
      }
      if (parsed < MIN_DATE) {
        errors.push('发布日期过早');
      }
    }
  }
  if (candidate.category && !CATEGORIES.includes(candidate.category)) {
    errors.push(`模型类别不在允许范围: ${candidate.category}`);
  }
  if (candidate.releaseType && !RELEASE_TYPES.includes(candidate.releaseType)) {
    errors.push(`发布类型不在允许范围: ${candidate.releaseType}`);
  }
  if (!candidate.summary || candidate.summary.length < 10) {
    errors.push('简介过短或缺失');
  } else if (candidate.summary.length > 400) {
    errors.push('简介过长');
  }
  if (candidate.highlights.length > 5) {
    errors.push('要点数量过多');
  }
  for (const item of candidate.highlights) {
    if (item.length > 120) {
      errors.push('存在过长的要点');
    }
  }
  for (const [key, value] of Object.entries(candidate.specs)) {
    if (key.length > 40 || value.length > 200) {
      errors.push('存在过长的参数项');
    }
  }
  if (Object.keys(candidate.specs).length > 0 && !candidate.specsSource) {
    errors.push('缺少参数来源');
  }
  if (
    candidate.specsSource &&
    options.allowedHosts.length > 0 &&
    !hostAllowed(candidate.specsSource, options.allowedHosts)
  ) {
    errors.push('参数来源不在官方域名白名单内');
  }
  return { ok: errors.length === 0, errors };
}
