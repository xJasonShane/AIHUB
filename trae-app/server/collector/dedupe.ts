/** 自动去重与变更规划：优先按官方公告 URL，其次按厂商 + 模型名 + 版本 + 日期。 */

import type { Model, TimelineEvent } from '../../shared/types.js';
import type { Candidate, Change } from './types.js';
import { normalizeName, normalizeUrl, slugify } from './utils.js';

export interface ModelRecord extends Model {
  [key: string]: unknown;
}

export interface EventRecord extends TimelineEvent {
  [key: string]: unknown;
}

const MODELS_DATASET = 'src/data/models.json';
const TIMELINE_DATASET = 'src/data/timeline.json';

/** 去掉含数字的版本片段，得到模型基础名。 */
export function baseName(name: string): string {
  const tokens = (name || '').split(/\s+/).filter((token) => !/\d/.test(token));
  return normalizeName(tokens.join(' '));
}

export function deriveSeries(name: string): string | null {
  const tokens = (name || '').trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    return null;
  }
  const leading: string[] = [];
  for (const token of tokens) {
    if (/\d/.test(token)) {
      break;
    }
    leading.push(token);
  }
  if (leading.length > 0) {
    return leading.slice(0, 3).join(' ').replace(/^[\s.,;:-]+|[\s.,;:-]+$/g, '') || null;
  }
  const prefix = tokens[0].match(/^[A-Za-z]+/);
  if (prefix && prefix[0].length >= 2) {
    return prefix[0];
  }
  return null;
}

function isBlank(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    value === '' ||
    (Array.isArray(value) && value.length === 0) ||
    (typeof value === 'object' && !Array.isArray(value) && Object.keys(value as object).length === 0)
  );
}

export class Deduplicator {
  notes: string[] = [];

  private modelByUrl = new Map<string, ModelRecord[]>();

  private modelByKey = new Map<string, ModelRecord>();

  private modelByBase = new Map<string, ModelRecord[]>();

  private eventByUrl = new Map<string, EventRecord[]>();

  private eventByKey = new Map<string, EventRecord>();

  private eventByModelDate = new Map<string, EventRecord>();

  private slugs = new Set<string>();

  private eventIds = new Set<string>();

  constructor(private models: ModelRecord[], private timeline: EventRecord[]) {
    for (const model of models) {
      this.slugs.add(model.slug);
    }
    for (const event of timeline) {
      this.eventIds.add(event.id);
    }
    this.rebuildModelIndex();
    this.rebuildEventIndex();
  }

  private rebuildModelIndex(): void {
    this.modelByUrl.clear();
    this.modelByKey.clear();
    this.modelByBase.clear();
    this.models.forEach((model) => this.indexModel(model));
  }

  private indexModel(model: ModelRecord): void {
    const urlKey = normalizeUrl(String(model.officialUrl ?? ''));
    if (urlKey) {
      const bucket = this.modelByUrl.get(urlKey) ?? [];
      bucket.push(model);
      this.modelByUrl.set(urlKey, bucket);
    }
    this.modelByKey.set(`${model.vendor}::${normalizeName(model.name)}`, model);
    const base = baseName(model.name);
    if (base) {
      const key = `${model.vendor}::${base}`;
      const bucket = this.modelByBase.get(key) ?? [];
      bucket.push(model);
      this.modelByBase.set(key, bucket);
    }
  }

  private rebuildEventIndex(): void {
    this.eventByUrl.clear();
    this.eventByKey.clear();
    this.eventByModelDate.clear();
    this.timeline.forEach((event) => this.indexEvent(event));
  }

  private indexEvent(event: EventRecord): void {
    const urlKey = normalizeUrl(String(event.sourceUrl ?? ''));
    if (urlKey) {
      const key = `${event.vendor}::${urlKey}`;
      const bucket = this.eventByUrl.get(key) ?? [];
      bucket.push(event);
      this.eventByUrl.set(key, bucket);
    }
    const titleForDedupe = typeof event.originalTitle === 'string' && event.originalTitle.trim()
      ? event.originalTitle
      : event.name;
    this.eventByKey.set(
      `${event.vendor}::${normalizeName(titleForDedupe)}::${event.date ?? ''}`,
      event,
    );
    if (event.modelSlug) {
      this.eventByModelDate.set(
        `${event.vendor}::${event.modelSlug}::${event.date ?? ''}`,
        event,
      );
    }
  }

  private uniqueSlug(name: string): string {
    const base = slugify(name);
    let slug = base;
    let counter = 2;
    while (this.slugs.has(slug)) {
      slug = `${base}-${counter}`;
      counter += 1;
    }
    this.slugs.add(slug);
    return slug;
  }

  private uniqueEventId(name: string, vendor: string): string {
    const base = `${vendor}-${slugify(name)}`.slice(0, 80);
    let eventId = base;
    let counter = 2;
    while (this.eventIds.has(eventId)) {
      eventId = `${base}-${counter}`;
      counter += 1;
    }
    this.eventIds.add(eventId);
    return eventId;
  }

  planModel(candidate: Candidate): Change | null {
    const urlKey = normalizeUrl(candidate.url);
    const nameKey = normalizeName(candidate.modelName ?? '');
    let existing = (this.modelByUrl.get(urlKey) ?? []).find(
      (model) => model.vendor === candidate.vendor,
    );
    if (!existing) {
      existing = this.modelByKey.get(`${candidate.vendor}::${nameKey}`);
    }

    if (!existing) {
      const base = baseName(candidate.modelName ?? '');
      const sameBase = this.modelByBase.get(`${candidate.vendor}::${base}`) ?? [];
      if (sameBase.length > 0) {
        this.notes.push(
          `${candidate.vendor}/${candidate.modelName} 识别为 ${sameBase[0].name} 的新版本，按系列关联`,
        );
      }
      const series =
        candidate.series ??
        (sameBase[0]?.series as string | undefined) ??
        deriveSeries(candidate.modelName ?? '');
      const record = this.buildModelRecord(candidate, series ?? null);
      this.models.push(record);
      this.indexModel(record);
      return {
        dataset: 'models',
        action: 'added',
        key: String(record.slug),
        before: null,
        after: { ...record },
      };
    }

    const before = { ...existing } as Record<string, unknown>;
    const updated = this.mergeModel(existing, candidate);
    if (!updated) {
      return null;
    }
    for (const key of Object.keys(existing)) {
      delete (existing as Record<string, unknown>)[key];
    }
    Object.assign(existing, updated);
    return {
      dataset: 'models',
      action: 'updated',
      key: String(existing.slug),
      before,
      after: { ...existing } as Record<string, unknown>,
    };
  }

  private buildModelRecord(candidate: Candidate, series: string | null): ModelRecord {
    const record: ModelRecord = {
      slug: this.uniqueSlug(candidate.modelName ?? candidate.officialTitle),
      name: candidate.modelName ?? '',
      vendor: candidate.vendor,
      releaseDate: candidate.releaseDate ?? '',
      summary: candidate.summary,
      highlights: [...candidate.highlights],
      officialUrl: candidate.url,
      sourceName: candidate.sourceName,
    };
    if (series) {
      record.series = series;
    }
    if (candidate.category) {
      record.category = candidate.category as ModelRecord['category'];
    }
    if (candidate.releaseType) {
      record.releaseType = candidate.releaseType as ModelRecord['releaseType'];
    }
    if (candidate.releaseType === '开放权重') {
      record.openWeights = true;
    }
    if (Object.keys(candidate.specs).length > 0) {
      record.specs = { ...candidate.specs };
      record.specsSource = candidate.specsSource ?? undefined;
    }
    return record;
  }

  private mergeModel(existing: ModelRecord, candidate: Candidate): ModelRecord | null {
    const merged: ModelRecord = { ...existing };
    let changed = false;
    const fill = (field: string, value: unknown): void => {
      if (isBlank(value)) {
        return;
      }
      const current = merged[field];
      if (isBlank(current)) {
        merged[field] = value;
        changed = true;
      } else if (JSON.stringify(current) !== JSON.stringify(value)) {
        this.notes.push(`${existing.slug}.${field} 与新采集内容不一致，保留既有值`);
      }
    };
    fill('series', candidate.series);
    fill('category', candidate.category);
    fill('releaseType', candidate.releaseType);
    fill('summary', candidate.summary);
    if (candidate.highlights.length > 0 && isBlank(merged.highlights)) {
      merged.highlights = [...candidate.highlights];
      changed = true;
    }
    if (Object.keys(candidate.specs).length > 0) {
      const currentSpecs = (merged.specs as Record<string, string> | undefined) ?? {};
      const nextSpecs: Record<string, string> = { ...currentSpecs };
      let specsChanged = false;
      for (const [key, value] of Object.entries(candidate.specs)) {
        if (!(key in nextSpecs)) {
          nextSpecs[key] = value;
          specsChanged = true;
        }
      }
      if (specsChanged) {
        merged.specs = nextSpecs;
        if (!merged.specsSource) {
          merged.specsSource = candidate.specsSource ?? undefined;
        }
        changed = true;
      }
    }
    if (candidate.releaseType === '开放权重' && !merged.openWeights) {
      merged.openWeights = true;
      changed = true;
    }
    if (merged.releaseDate !== candidate.releaseDate) {
      this.notes.push(
        `${existing.slug} 已有发布日期 ${String(merged.releaseDate)}，忽略新采集的 ${candidate.releaseDate ?? ''}`,
      );
    }
    return changed ? merged : null;
  }

  planEvent(candidate: Candidate, modelSlug: string | null): Change | null {
    const urlKey = normalizeUrl(candidate.url);
    if ((this.eventByUrl.get(`${candidate.vendor}::${urlKey}`) ?? []).length > 0) {
      return null;
    }
    const key = `${candidate.vendor}::${normalizeName(candidate.officialTitle)}::${candidate.releaseDate ?? ''}`;
    if (this.eventByKey.has(key)) {
      return null;
    }
    // 同一厂商、同一模型、同一天只保留一条时间线事件，避免中英文来源各记一次
    if (
      modelSlug
      && this.eventByModelDate.has(`${candidate.vendor}::${modelSlug}::${candidate.releaseDate ?? ''}`)
    ) {
      return null;
    }
    const displayTitle = candidate.displayTitle || candidate.officialTitle;
    const event: EventRecord = {
      id: this.uniqueEventId(candidate.officialTitle, candidate.vendor),
      name: displayTitle,
      vendor: candidate.vendor,
      date: candidate.releaseDate ?? '',
      summary: candidate.summary,
      sourceName: candidate.sourceName,
      sourceUrl: candidate.url,
    };
    if (displayTitle !== candidate.officialTitle && candidate.officialTitle) {
      event.originalTitle = candidate.officialTitle;
    }
    if (candidate.releaseType) {
      event.type = candidate.releaseType as EventRecord['type'];
    }
    if (modelSlug) {
      event.modelSlug = modelSlug;
    }
    this.timeline.push(event);
    this.indexEvent(event);
    return {
      dataset: 'timeline',
      action: 'added',
      key: event.id,
      before: null,
      after: { ...event },
    };
  }

  hasEventForUrl(vendor: string, url: string): boolean {
    return (this.eventByUrl.get(`${vendor}::${normalizeUrl(url)}`) ?? []).length > 0;
  }

  hasEventForModel(modelSlug: string): boolean {
    return this.timeline.some((event) => event.modelSlug === modelSlug);
  }

  findModelSlug(vendor: string, name: string): string | null {
    const model = this.modelByKey.get(`${vendor}::${normalizeName(name)}`);
    return model ? String(model.slug) : null;
  }

  snapshotNotes(): string[] {
    return [...this.notes];
  }

  static datasetNames(): { models: string; timeline: string } {
    return { models: MODELS_DATASET, timeline: TIMELINE_DATASET };
  }
}
