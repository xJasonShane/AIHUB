/** 数据集仓储：优先读 TRAE 托管数据库，未绑定或读取失败时退回构建期种子快照。 */

import type {
  LeaderboardEntry,
  LeaderboardFile,
  Model,
  SourcesFile,
  TimelineEvent,
  Vendor,
} from '../shared/types.js';
import { getDatabase, insertRows, queryRows, updateRows, updateRowsReturning, upsertRows } from './db.js';
import { isNonModelName } from './collector/filters.js';
import type { CollectorRunRecord } from './collector/health.js';
import { buildChineseTitle, cleanSummary, hasCjk } from './collector/naming.js';
import {
  benchmarksSeed,
  modelsSeed,
  rankingsSeed,
  sourcesSeed,
  timelineSeed,
  vendorsSeed,
} from './seed/data.js';

/** 历史采集遗留的非模型 / 日期不准确的条目，按 slug 清理；qwen3-coder 清理后由种子数据以官方博客日期重新写入。 */
const LEGACY_NON_MODEL_SLUGS = new Set([
  'egohand-v2-ea',
  'nv-kermt-70m-v2-1',
  'codonfm-encodon-5b-v1',
  'codonfm-encodon-5b-cdwt-v1',
  'alpamayo2-edge-robotics',
  'asenavln-4b',
  'nvidia-nemotron-3-5-bolt-e2b-2gb',
  'sdp4bit',
  'qwen3-8',
  'qwen3-vl',
  'qwen3-coder',
]);

export type DatasetKey =
  | 'vendors'
  | 'models'
  | 'timeline'
  | 'rankings'
  | 'benchmarks'
  | 'seed_version'
  | 'collector_state'
  | 'collector_pending'
  | 'collector_report'
  | 'collector_lock';

export interface DatasetBundle {
  vendors: Vendor[];
  models: Model[];
  timeline: TimelineEvent[];
  rankings: LeaderboardFile;
  benchmarks: Record<string, LeaderboardEntry[]>;
  sources: SourcesFile;
  updatedAt: string;
  persistence: boolean;
  persistenceError: string;
}

export interface CollectorStateEntry {
  vendor: string;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  consecutiveFailures: number;
  /** 首次成功发现时间：后续轮次只收该时间前 48 小时之后发布的条目 */
  initializedAt?: string | null;
  /** 最近 60 次运行记录，用于识别最近 7 天的健康问题 */
  runs?: CollectorRunRecord[];
  health?: string;
  issues?: string[];
  lastFiltered?: Record<string, number>;
}

export interface CollectorState {
  sources: Record<string, CollectorStateEntry>;
}

export interface PendingRecord {
  sourceId: string;
  vendor: string;
  url: string;
  title: string;
  publishedAt: string | null;
  summary: string | null;
  origin: string;
  attempts: number;
  firstSeenAt: string;
  lastSeenAt: string;
  reason: string;
}

interface DatasetRow {
  key: string;
  payload: unknown;
  updated_at: string;
}

const SEED_KEYS: DatasetKey[] = [
  'vendors',
  'models',
  'timeline',
  'rankings',
  'benchmarks',
];

const CACHE_TTL_MS = 20000;

let cache: { bundle: DatasetBundle; at: number } | null = null;
let seeding: Promise<DatasetBundle> | null = null;

function buildSeedBundle(): DatasetBundle {
  return {
    vendors: structuredClone(vendorsSeed),
    models: structuredClone(modelsSeed),
    timeline: structuredClone(timelineSeed),
    rankings: structuredClone(rankingsSeed),
    benchmarks: structuredClone(benchmarksSeed),
    sources: structuredClone(sourcesSeed),
    updatedAt: new Date().toISOString(),
    persistence: false,
    persistenceError: '',
  };
}

function seedRows(): DatasetRow[] {
  const now = new Date().toISOString();
  const values: Record<string, unknown> = {
    vendors: vendorsSeed,
    models: modelsSeed,
    timeline: timelineSeed,
    rankings: rankingsSeed,
    benchmarks: benchmarksSeed,
  };
  return SEED_KEYS.map((key) => ({ key, payload: values[key], updated_at: now }));
}

async function loadRows(): Promise<DatasetRow[]> {
  return queryRows<DatasetRow>('/rest/v1/datasets?select=key,payload,updated_at');
}

function bundleFromRows(rows: DatasetRow[]): DatasetBundle {
  const map = new Map(rows.map((row) => [row.key, row.payload]));
  const updatedAt = rows.reduce(
    (latest, row) => (row.updated_at > latest ? row.updated_at : latest),
    '',
  );
  const seed = buildSeedBundle();
  return {
    vendors: (map.get('vendors') as Vendor[]) ?? seed.vendors,
    models: (map.get('models') as Model[]) ?? seed.models,
    timeline: (map.get('timeline') as TimelineEvent[]) ?? seed.timeline,
    rankings: (map.get('rankings') as LeaderboardFile) ?? seed.rankings,
    benchmarks: (map.get('benchmarks') as Record<string, LeaderboardEntry[]>) ?? seed.benchmarks,
    // 采集源属于代码内置配置：始终以构建时的 sources.json 为准，避免库里的旧快照覆盖新版源列表。
    sources: seed.sources,
    updatedAt: updatedAt || seed.updatedAt,
    persistence: true,
    persistenceError: '',
  };
}

/** 模型筛选 / 标题中文化规则版本：规则升级后需要重新清理库内历史数据，因此计入种子指纹。 */
const MODEL_FILTER_VERSION = 4;

function hashText(text: string): string {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

let leaderboardSignatureCache = '';

function leaderboardSignature(): string {
  if (!leaderboardSignatureCache) {
    leaderboardSignatureCache = hashText(
      JSON.stringify(rankingsSeed) + JSON.stringify(benchmarksSeed),
    );
  }
  return leaderboardSignatureCache;
}

/** 种子内容指纹：任一快照数据变化都会触发一次合并回填。 */
function seedFingerprint(): string {
  return [
    MODEL_FILTER_VERSION,
    vendorsSeed.length,
    modelsSeed.length,
    timelineSeed.length,
    rankingsSeed.categories.length,
    Object.keys(benchmarksSeed).length,
    leaderboardSignature(),
    sourcesSeed.sources.length,
  ].join('-');
}

/** 与库内数据做合并回填：库内已有记录优先（保留采集器增量），只补充种子中新增的条目。 */
async function backfillFromSeed(existing: Map<string, DatasetRow>): Promise<void> {
  const dbModels: Model[] = Array.isArray(existing.get('models')?.payload)
    ? (existing.get('models')!.payload as Model[])
    : [];
  // 历史采集曾把解码头、量化 / 部署副本、产品公告写进模型清单；回填时按当前规则清掉
  const removedSlugs = new Set(
    dbModels
      .filter((model) => isNonModelName(model.name) || LEGACY_NON_MODEL_SLUGS.has(model.slug))
      .map((model) => model.slug),
  );
  const retainedModels = dbModels.filter((model) => !removedSlugs.has(model.slug));
  const dbModelSlugs = new Set(retainedModels.map((model) => model.slug));
  const mergedModels: Model[] = [
    ...retainedModels,
    ...modelsSeed.filter((model) => !dbModelSlugs.has(model.slug)),
  ].map((model) => {
    const copy = { ...model };
    const summary = cleanSummary(copy.summary);
    if (summary !== copy.summary) {
      copy.summary = summary;
    }
    return copy;
  });
  const modelBySlug = new Map(mergedModels.map((model) => [model.slug, model]));
  const seedEventById = new Map(timelineSeed.map((event) => [event.id, event]));

  const dbEvents: TimelineEvent[] = Array.isArray(existing.get('timeline')?.payload)
    ? (existing.get('timeline')!.payload as TimelineEvent[])
    : [];
  const retainedEvents = dbEvents.filter(
    (event) => !(event.modelSlug && removedSlugs.has(event.modelSlug)),
  );
  const dbEventIds = new Set(retainedEvents.map((event) => event.id));
  const mergedTimeline: TimelineEvent[] = [
    ...retainedEvents,
    ...timelineSeed.filter((event) => !dbEventIds.has(event.id)),
  ].map((event) => {
    const copy = { ...event };
    const seedEvent = seedEventById.get(copy.id);
    // 历史库内时间线标题为英文：按同一套中文标题规则迁移，并保留官方原题用于溯源与去重
    if (!hasCjk(copy.name)) {
      const original = copy.originalTitle || copy.name;
      const model = copy.modelSlug ? modelBySlug.get(copy.modelSlug) : undefined;
      const sourceName = model?.sourceName ?? '';
      const origin = seedEvent && hasCjk(seedEvent.name)
        ? ''
        : sourceName.includes('GitHub')
          ? 'github-repo'
          : sourceName.includes('Hugging Face')
            ? 'huggingface'
            : '';
      const generated = seedEvent && hasCjk(seedEvent.name)
        ? seedEvent.name
        : buildChineseTitle({
            vendor: copy.vendor,
            originalTitle: original,
            modelName: model?.name ?? null,
            releaseType: copy.type ?? model?.releaseType ?? null,
            openWeights: Boolean(model?.openWeights) || copy.type === '开放权重',
            origin,
          });
      copy.originalTitle = original;
      copy.name = generated;
    } else if (!copy.originalTitle && seedEvent?.originalTitle) {
      copy.originalTitle = seedEvent.originalTitle;
    }
    const summary = cleanSummary(copy.summary);
    if (summary !== copy.summary) {
      copy.summary = summary;
    }
    return copy;
  });

  const dbVendors: Vendor[] = Array.isArray(existing.get('vendors')?.payload)
    ? (existing.get('vendors')!.payload as Vendor[])
    : [];
  const dbVendorSlugs = new Set(dbVendors.map((vendor) => vendor.slug));
  const mergedVendors = [
    ...dbVendors,
    ...vendorsSeed.filter((vendor) => !dbVendorSlugs.has(vendor.slug)),
  ];

  const dbRankings = existing.get('rankings')?.payload as LeaderboardFile | undefined;
  const dbBenchmarks = existing.get('benchmarks')?.payload as
    | Record<string, LeaderboardEntry[]>
    | undefined;
  const mergedLeaderboard = mergeLeaderboardFromSeed(dbRankings, dbBenchmarks);

  await saveDatasets({
    models: mergedModels,
    timeline: mergedTimeline,
    vendors: mergedVendors,
    rankings: mergedLeaderboard.rankings,
    benchmarks: mergedLeaderboard.benchmarks,
  });
}

/**
 * 排行榜回填：库内采集器刷新过的分类（snapshotDate 更新）优先，其余分类采用新种子，
 * 避免部署旧种子把线上更新的榜单数据覆盖回去。
 */
function mergeLeaderboardFromSeed(
  dbRankings: LeaderboardFile | undefined,
  dbBenchmarks: Record<string, LeaderboardEntry[]> | undefined,
): { rankings: LeaderboardFile; benchmarks: Record<string, LeaderboardEntry[]> } {
  const dbCategories = new Map((dbRankings?.categories ?? []).map((category) => [category.id, category]));
  const seedCategories = new Map(rankingsSeed.categories.map((category) => [category.id, category]));
  const orderedIds = [
    ...rankingsSeed.categories.map((category) => category.id),
    ...(dbRankings?.categories ?? [])
      .map((category) => category.id)
      .filter((id) => !seedCategories.has(id)),
  ];
  const categories: LeaderboardFile['categories'] = [];
  const benchmarks: Record<string, LeaderboardEntry[]> = {};
  for (const id of orderedIds) {
    const seedCategory = seedCategories.get(id);
    const dbCategory = dbCategories.get(id);
    if (!seedCategory && dbCategory) {
      categories.push(dbCategory);
      benchmarks[id] = dbBenchmarks?.[id] ?? [];
      continue;
    }
    if (!seedCategory) {
      continue;
    }
    if (!dbCategory) {
      categories.push({ ...seedCategory });
      benchmarks[id] = benchmarksSeed[id] ?? [];
      continue;
    }
    const useSeed = seedCategory.snapshotDate >= dbCategory.snapshotDate;
    categories.push(useSeed ? { ...seedCategory } : dbCategory);
    benchmarks[id] = useSeed ? (benchmarksSeed[id] ?? []) : (dbBenchmarks?.[id] ?? []);
  }
  const updatedAt = (dbRankings?.updatedAt ?? '') > rankingsSeed.updatedAt
    ? dbRankings?.updatedAt ?? rankingsSeed.updatedAt
    : rankingsSeed.updatedAt;
  return {
    rankings: {
      updatedAt,
      note: rankingsSeed.note,
      categories,
    },
    benchmarks,
  };
}

/** 首次读取时把构建期快照写入空库；种子更新后部署会自动合并回填一次，保证应用上线即有最新数据。 */
async function seedIfNeeded(rows: DatasetRow[]): Promise<DatasetBundle> {
  const map = new Map(rows.map((row) => [row.key, row] as const));
  const storedVersion = map.get('seed_version')?.payload;
  const missing = SEED_KEYS.filter((key) => !map.has(key));
  if (missing.length === 0 && storedVersion === seedFingerprint()) {
    return bundleFromRows(rows);
  }
  if (!seeding) {
    seeding = (async () => {
      if (missing.length > 0) {
        const pendingRows = seedRows().filter((row) => missing.includes(row.key as DatasetKey));
        await upsertRows('datasets', pendingRows as unknown as Record<string, unknown>[], 'key');
      }
      if (storedVersion !== seedFingerprint()) {
        await backfillFromSeed(map);
        await upsertRows(
          'datasets',
          [
            { key: 'seed_version', payload: seedFingerprint(), updated_at: new Date().toISOString() },
          ] as unknown as Record<string, unknown>[],
          'key',
        );
      }
      return bundleFromRows(await loadRows());
    })().finally(() => {
      seeding = null;
    });
  }
  return seeding;
}

export function invalidateBundle(): void {
  cache = null;
}

export async function readBundle(force = false): Promise<DatasetBundle> {
  if (!force && cache && Date.now() - cache.at < CACHE_TTL_MS) {
    return cache.bundle;
  }
  if (!getDatabase()) {
    const seed = buildSeedBundle();
    seed.persistenceError = '数据库尚未绑定，当前展示构建期快照';
    cache = { bundle: seed, at: Date.now() };
    return seed;
  }
  try {
    const rows = await loadRows();
    const bundle = await seedIfNeeded(rows);
    cache = { bundle, at: Date.now() };
    return bundle;
  } catch (error) {
    const seed = buildSeedBundle();
    seed.persistenceError = error instanceof Error ? error.message : '数据库读取失败';
    cache = { bundle: seed, at: Date.now() };
    return seed;
  }
}

export async function saveDatasets(
  values: Partial<Record<DatasetKey, unknown>>,
): Promise<void> {
  const now = new Date().toISOString();
  const rows = Object.entries(values).map(([key, payload]) => ({
    key,
    payload,
    updated_at: now,
  }));
  await upsertRows('datasets', rows, 'key');
  invalidateBundle();
}

/** 运行状态类数据单独写入，避免每次采集进度都让数据缓存失效。 */
export async function saveDatasetValue(key: DatasetKey, payload: unknown): Promise<void> {
  await upsertRows(
    'datasets',
    [{ key, payload, updated_at: new Date().toISOString() }],
    'key',
  );
}

export async function readDataset<T>(key: DatasetKey, fallback: T, force = false): Promise<T> {
  if (!getDatabase()) {
    return fallback;
  }
  try {
    const rows = await queryRows<DatasetRow>(
      `/rest/v1/datasets?select=payload&key=eq.${encodeURIComponent(key)}`,
    );
    if (rows.length === 0) {
      return fallback;
    }
    return rows[0].payload as T;
  } catch {
    return fallback;
  }
}

export async function readCollectorState(): Promise<CollectorState> {
  return readDataset<CollectorState>('collector_state', { sources: {} });
}

export async function saveCollectorState(state: CollectorState): Promise<void> {
  await saveDatasetValue('collector_state', state);
}

export async function readPending(): Promise<PendingRecord[]> {
  return readDataset<PendingRecord[]>('collector_pending', []);
}

export async function savePending(records: PendingRecord[]): Promise<void> {
  await saveDatasetValue('collector_pending', records);
}

export interface StoredReport {
  runId: string;
  startedAt: string;
  finishedAt: string;
  vendorFilter: string | null;
  dryRun: boolean;
  aiEnabled: boolean;
  totals: Record<string, number>;
  status: string;
  sources: Array<Record<string, unknown>>;
  notes: string[];
  staleSources: Array<Record<string, unknown>>;
  problemSources?: Array<Record<string, unknown>>;
  leaderboard?: {
    changed: boolean;
    updatedAt: string;
    categories: Array<{
      id: string;
      status: string;
      snapshotDate: string;
      entries: number;
      message?: string;
    }>;
  };
  pendingCount: number;
}

export async function readLastReport(): Promise<StoredReport | null> {
  return readDataset<StoredReport | null>('collector_report', null, true);
}

export async function saveLastReport(report: StoredReport): Promise<void> {
  await saveDatasetValue('collector_report', report);
}

export async function recordRun(report: StoredReport): Promise<void> {
  try {
    await insertRows('collector_runs', [
      {
        run_id: report.runId,
        started_at: report.startedAt,
        finished_at: report.finishedAt,
        status: report.status,
        dry_run: report.dryRun,
        ai_enabled: report.aiEnabled,
        vendor_filter: report.vendorFilter,
        totals: report.totals,
        notes: report.notes,
      },
    ]);
  } catch {
    // 运行明细入库失败不影响主流程，报告仍保存在 collector_report。
  }
}

export interface CollectorLock {
  runId: string;
  acquiredAt: string;
}

export async function readLock(): Promise<CollectorLock | null> {
  return readDataset<CollectorLock | null>('collector_lock', null, true);
}

export async function writeLock(lock: CollectorLock | null): Promise<void> {
  await saveDatasetValue('collector_lock', lock);
}

/** 释放态锁的 updated_at：让下一次抢占条件（updated_at < cutoff）立即成立。 */
const LOCK_RELEASED_AT = '1970-01-01T00:00:00.000Z';

/**
 * 跨实例抢占采集锁：条件更新过期锁行，抢不到返回 false。
 * 依赖 updated_at 做比较交换，多个实例同时触发时只有一个能拿到。
 */
export async function claimCollectorLock(runId: string, ttlMs: number): Promise<boolean> {
  if (!getDatabase()) {
    return false;
  }
  const now = new Date().toISOString();
  const cutoff = new Date(Date.now() - ttlMs).toISOString();
  const lock: CollectorLock = { runId, acquiredAt: now };
  const claimed = await updateRowsReturning(
    'datasets',
    `key=eq.collector_lock&updated_at=lt.${encodeURIComponent(cutoff)}`,
    { payload: lock, updated_at: now },
  );
  if (claimed.length > 0) {
    return true;
  }
  try {
    await insertRows('datasets', [{ key: 'collector_lock', payload: lock, updated_at: now }]);
    return true;
  } catch {
    // 锁行已存在且未过期，交由持锁实例执行。
    return false;
  }
}

export async function releaseCollectorLock(): Promise<void> {
  if (!getDatabase()) {
    return;
  }
  try {
    await updateRows('datasets', 'key=eq.collector_lock', {
      payload: null,
      updated_at: LOCK_RELEASED_AT,
    });
  } catch {
    // 释放失败只影响下一次抢占时机，由 TTL 兜底。
  }
}
