import type { ReleaseType, TimelineEvent } from '../shared/types.js';

/** TRAE App 自身源站：端内沙箱文档不能使用相对路径，静态资源统一走该源站的绝对地址。 */
export const APP_ASSET_ORIGIN = 'https://aihub.traesite.cn';

const VENDOR_LOGOS: Record<string, string> = {
  openai: 'openai.svg',
  anthropic: 'anthropic.svg',
  google: 'google.svg',
  deepseek: 'deepseek.svg',
  alibaba: 'alibaba.svg',
  meta: 'meta.svg',
  xai: 'xai.svg',
  moonshot: 'moonshot.svg',
  minimax: 'minimax.svg',
  mistral: 'mistral.svg',
  zai: 'zai.svg',
  amazon: 'amazon.svg',
  baidu: 'baidu.svg',
  tencent: 'tencent.svg',
  xiaomi: 'xiaomi.svg',
  stepfun: 'stepfun.svg',
  'thinking-machines': 'thinking-machines.png',
  microsoft: 'microsoft.svg',
  nvidia: 'nvidia.svg',
  cohere: 'cohere.svg',
  bytedance: 'bytedance.svg',
  huawei: 'huawei.svg',
  '01-ai': '01-ai.svg',
  baichuan: 'baichuan.svg',
  'black-forest-labs': 'black-forest-labs.svg',
  'stability-ai': 'stability-ai.svg',
  runway: 'runway.svg',
};

export function vendorLogoUrl(slug: string): string | null {
  const file = VENDOR_LOGOS[slug];
  return file ? `${APP_ASSET_ORIGIN}/assets/logos/${file}` : null;
}

/** 把数据中的 /logos/xxx 路径转换为应用源站绝对地址。 */
export function logoAssetUrl(path: string | undefined): string | null {
  if (!path) return null;
  if (path.startsWith('/logos/')) {
    return `${APP_ASSET_ORIGIN}/assets/logos/${path.slice('/logos/'.length)}`;
  }
  if (path.startsWith('http://') || path.startsWith('https://')) {
    return path;
  }
  return null;
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatDate(date: string): string {
  const [year, month, day] = String(date ?? '').split('-');
  if (!year || !month || !day) return escapeHtml(date);
  return `${year} 年 ${Number(month)} 月 ${Number(day)} 日`;
}

export function vendorInitial(name: string): string {
  return name.trim().charAt(0).toUpperCase();
}

export function formatScore(score: number | null, unit: string): string {
  if (score === null) return '暂无可靠数据';
  return unit === '%' ? `${score}%` : `${score}`;
}

export type EventType = 'release' | 'preview' | 'update' | 'open-weights' | 'api';

export const EVENT_TYPE_META: Record<EventType, { label: string; className: string }> = {
  release: { label: '正式发布', className: 'nb-tag nb-tag-solid' },
  preview: { label: '预览版', className: 'nb-tag nb-tag-dashed' },
  update: { label: '重大更新', className: 'nb-tag nb-tag-soft' },
  'open-weights': { label: '开放权重', className: 'nb-tag' },
  api: { label: 'API 上线', className: 'nb-tag nb-tag-soft' },
};

const RELEASE_TYPE_KEYS: Record<ReleaseType, EventType> = {
  正式发布: 'release',
  预览版: 'preview',
  重大更新: 'update',
  开放权重: 'open-weights',
  'API 上线': 'api',
};

export function getEventType(event: TimelineEvent): EventType {
  if (event.type) return RELEASE_TYPE_KEYS[event.type] ?? 'release';
  const text = `${event.name} ${event.originalTitle ?? ''} ${event.summary}`;
  if (/预览|实验版|实验/.test(text)) return 'preview';
  if (/升级|更新|正式版|正式可用|GA/.test(text)) return 'update';
  return 'release';
}
