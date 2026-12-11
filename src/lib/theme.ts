import type { TimelineEvent } from '../types';

/** 厂商色块：用于厂商入口与厂商页的识别色。 */
const VENDOR_ACCENTS: Record<string, string> = {
  openai: 'nb-mint',
  anthropic: 'nb-coral',
  google: 'nb-blue',
  deepseek: 'nb-yellow',
  alibaba: 'nb-blue',
  meta: 'nb-blue',
  xai: 'nb-mint',
  moonshot: 'nb-coral',
  minimax: 'nb-yellow',
  mistral: 'nb-mint',
  zai: 'nb-blue',
  amazon: 'nb-coral',
  baidu: 'nb-yellow',
  tencent: 'nb-mint',
  xiaomi: 'nb-coral',
  stepfun: 'nb-blue',
  'thinking-machines': 'nb-yellow',
};

export function vendorAccent(slug: string): string {
  return VENDOR_ACCENTS[slug] ?? 'nb-yellow';
}

export function vendorInitial(name: string): string {
  return name.trim().charAt(0).toUpperCase();
}

export type EventType = 'release' | 'preview' | 'update';

export const EVENT_TYPE_META: Record<
  EventType,
  { label: string; className: string }
> = {
  release: { label: '正式发布', className: 'nb-mint' },
  preview: { label: '预览版', className: 'nb-blue' },
  update: { label: '重大更新', className: 'nb-coral' },
};

/**
 * 依据名称与简介推导事件类型（不改动 JSON 数据结构）：
 * 含“预览 / 实验”视为预览版，含“升级 / 更新 / 正式版 / 正式可用 / GA”视为重大更新。
 */
export function getEventType(event: TimelineEvent): EventType {
  const text = `${event.name} ${event.summary}`;
  if (/预览|实验版|实验/.test(text)) return 'preview';
  if (/升级|更新|正式版|正式可用|GA/.test(text)) return 'update';
  return 'release';
}
