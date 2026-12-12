import { createHash } from 'node:crypto';

const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'ref',
  'source',
  'spm',
  'from',
  'fbclid',
  'gclid',
]);

/** 去 www、去追踪参数、去 fragment，统一用于去重比对。 */
export function normalizeUrl(url: string): string {
  if (!url) {
    return '';
  }
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return '';
  }
  let netloc = parsed.host.toLowerCase();
  if (netloc.startsWith('www.')) {
    netloc = netloc.slice(4);
  }
  const path = parsed.pathname.replace(/\/+$/, '') || '/';
  const query = [...parsed.searchParams.entries()]
    .filter(([key]) => !TRACKING_PARAMS.has(key.toLowerCase()))
    .sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
  const search = new URLSearchParams(query).toString();
  const scheme = (parsed.protocol || 'https:').replace(':', '').toLowerCase();
  return `${scheme}://${netloc}${path}${search ? `?${search}` : ''}`;
}

const MONTHS: Record<string, string> = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  aug: '08',
  sep: '09',
  oct: '10',
  nov: '11',
  dec: '12',
};

function pad(value: string): string {
  return value.padStart(2, '0');
}

/** 把常见日期格式解析为 YYYY-MM-DD。 */
export function parseDate(value: unknown): string | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  if (typeof value === 'number') {
    const date = new Date(value * 1000);
    return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
  }
  const text = String(value).trim();
  if (!text) {
    return null;
  }
  const iso = text.replace('Z', '+00:00');
  if (/^\d{4}-\d{2}-\d{2}/.test(iso)) {
    const date = new Date(iso);
    if (!Number.isNaN(date.getTime())) {
      return date.toISOString().slice(0, 10);
    }
  }
  const numeric = text.match(/(\d{4})[-/年.](\d{1,2})[-/月.](\d{1,2})/);
  if (numeric) {
    const month = Number(numeric[2]);
    const day = Number(numeric[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${numeric[1]}-${pad(String(month))}-${pad(String(day))}`;
    }
  }
  const english = text.match(/([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})/);
  if (english) {
    const month = MONTHS[english[1].slice(0, 3).toLowerCase()];
    if (month) {
      return `${english[3]}-${month}-${pad(english[2])}`;
    }
  }
  const rfc = text.match(/(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})/);
  if (rfc) {
    const month = MONTHS[rfc[2].toLowerCase()];
    if (month) {
      return `${rfc[3]}-${month}-${pad(rfc[1])}`;
    }
  }
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
}

export function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function cutoffIso(days: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

export function cleanText(text: string | null | undefined, limit?: number): string {
  const value = (text ?? '').replace(/\s+/g, ' ').trim();
  if (limit && value.length > limit) {
    return `${value.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
  }
  return value;
}

/** 名称比对用：忽略大小写、空白与常见分隔符（含各类排版连字符）。 */
export function normalizeName(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\-_\u2010-\u2015\u2212·・:：]+/g, '');
}

export function slugify(value: string): string {
  const text = (value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!text) {
    return `item-${createHash('sha1').update(value ?? '').digest('hex').slice(0, 8)}`;
  }
  return text.slice(0, 60);
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return '';
  }
}

export function hostAllowed(url: string, allowedHosts: string[]): boolean {
  const host = hostOf(url);
  if (!host) {
    return false;
  }
  return allowedHosts.some((allowed) => {
    const value = allowed.toLowerCase().trim();
    if (!value) {
      return false;
    }
    return host === value || host.endsWith(`.${value}`);
  });
}
