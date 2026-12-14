/** 数据集仓储：优先读 TRAE 托管数据库，未绑定或读取失败时退回构建期种子快照。 */

import type {
  LeaderboardEntry,
  LeaderboardFile,
  Model,
  SourcesFile,
  TimelineEvent,
  Vendor,
} from '../shared/types.js';
import { getDatabase, insertRows, queryRows, upsertRows } from './db.js';
import {
  benchmarksSeed,
  modelsSeed,
  rankingsSeed,
  sourcesSeed,
  timelineSeed,
  vendorsSeed,
} from './seed/data.js';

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

/** 种子内容指纹：任一快照数据变化都会触发一次合并回填。 */
function seedFingerprint(): string {
  return [
    vendorsSeed.length,
    modelsSeed.length,
    timelineSeed.length,
    rankingsSeed.categories.length,
    Object.keys(benchmarksSeed).length,
    sourcesSeed.sources.length,
  ].join('-');
}

/** 与库内数据做合并回填：库内已有记录优先（保留采集器增量），只补充种子中新增的条目。 */
async function backfillFromSeed(existing: Map<string, DatasetRow>): Promise<void> {
  const dbModels: Model[] = Array.isArray(existing.get('models')?.payload)
    ? (existing.get('models')!.payload as Model[])
    : [];
  const dbModelSlugs = new Set(dbModels.map((model) => model.slug));
  const mergedModels = [...dbModels, ...modelsSeed.filter((model) => !dbModelSlugs.has(model.slug))];

  const dbEvents: TimelineEvent[] = Array.isArray(existing.get('timeline')?.payload)
    ? (existing.get('timeline')!.payload as TimelineEvent[])
    : [];
  const dbEventIds = new Set(dbEvents.map((event) => event.id));
  const mergedTimeline = [
    ...dbEvents,
    ...timelineSeed.filter((event) => !dbEventIds.has(event.id)),
  ];

  const dbVendors: Vendor[] = Array.isArray(existing.get('vendors')?.payload)
    ? (existing.get('vendors')!.payload as Vendor[])
    : [];
  const dbVendorSlugs = new Set(dbVendors.map((vendor) => vendor.slug));
  const mergedVendors = [
    ...dbVendors,
    ...vendorsSeed.filter((vendor) => !dbVendorSlugs.has(vendor.slug)),
  ];

  await saveDatasets({
    models: mergedModels,
    timeline: mergedTimeline,
    vendors: mergedVendors,
  });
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
