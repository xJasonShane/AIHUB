import type { ReleaseType, TimelineEvent } from '../types';

export function vendorInitial(name: string): string {
  return name.trim().charAt(0).toUpperCase();
}

export type EventType = 'release' | 'preview' | 'update' | 'open-weights' | 'api';

/**
 * 事件类型统一走灰度标签体系：正式发布为黑底、预览版为虚线框、重大更新为浅灰底，
 * 开放权重与 API 上线为描边标签。黄色只留给时间线上的关键节点标记，不分配给标签。
 */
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

/**
 * 优先使用数据中显式标注的类型；未标注时依据名称与简介推导（不改动 JSON 数据结构）：
 * 含“预览 / 实验”视为预览版，含“升级 / 更新 / 正式版 / 正式可用 / GA”视为重大更新。
 */
export function getEventType(event: TimelineEvent): EventType {
  if (event.type) return RELEASE_TYPE_KEYS[event.type] ?? 'release';
  const text = `${event.name} ${event.summary}`;
  if (/预览|实验版|实验/.test(text)) return 'preview';
  if (/升级|更新|正式版|正式可用|GA/.test(text)) return 'update';
  return 'release';
}
