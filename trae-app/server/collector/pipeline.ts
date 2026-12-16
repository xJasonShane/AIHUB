/** 采集主流程：发现 → 获取 → 提取 → 校验 → 去重 → 写入数据集 → 记录运行。 */

import { randomUUID } from 'node:crypto';
import type { Model, Vendor } from '../../shared/types.js';
import { HttpClient, FetchError } from './http.js';
import {
  AIExtractionError,
  applyAi,
  buildCandidate,
  inferCategory,
  inferReleaseType,
  parsePage,
  ruleSummary,
  aiExtract,
} from './extract.js';
import { Deduplicator, type EventRecord, type ModelRecord } from './dedupe.js';
import { isNonModelName } from './filters.js';
import { aiEnabled, loadSettings, type CollectorSettings } from './settings.js';
import {
  discover,
  hasModelIndicator,
  isReleaseCandidate,
  loadSources,
} from './sources.js';
import type { Candidate, Change, DiscoveredItem, Source } from './types.js';
import { validateCandidate } from './validate.js';
import type {
  CollectorState,
  PendingRecord,
  StoredReport,
} from '../repository.js';
import {
  readBundle,
  readCollectorState,
  readLastReport,
  readPending,
  recordRun,
  claimCollectorLock,
  releaseCollectorLock,
  saveCollectorState,
  saveDatasets,
  saveLastReport,
  savePending,
} from '../repository.js';
import { normalizeName, normalizeUrl } from './utils.js';

const HF_BLACKLIST =
  /(gguf|awq|gptq|int4|int8|fp8|onnx|mlx|lora|adapter|finetune|fine-tune|merged|quant|checkpoint|dataset|eval)/i;

const GENERIC_HINTS = new Set([
  'pro', 'max', 'turbo', 'flash', 'lite', 'mini', 'plus', 'ultra', 'model', 'models', 'open',
  'chat', 'instruct', 'base', 'preview', 'thinking', 'vision', 'code', 'coder',
]);

const MAX_PENDING_ATTEMPTS = 5;

export interface SourceResult {
  sourceId: string;
  vendor: string;
  name: string;
  status: 'ok' | 'error' | 'skipped';
  discovered: number;
  fetched: number;
  candidates: number;
  added: number;
  updated: number;
  duplicates: number;
  rejected: number;
  pending: number;
  errors: string[];
  warnings: string[];
  startedAt: string;
  finishedAt: string;
}

export interface CollectionOutcome {
  runId: string;
  startedAt: string;
  finishedAt: string;
  dryRun: boolean;
  aiEnabled: boolean;
  totals: Record<string, number>;
  notes: string[];
  failures: string[];
  persisted: boolean;
  changes: number;
  persistenceNote: string;
}

export interface RunOptions {
  vendorFilter?: string | null;
  dryRun?: boolean;
  runTimeoutSeconds?: number;
  log?: (message: string) => void;
}

let running: Promise<CollectionOutcome> | null = null;
let runningRunId = '';

export function isCollecting(): boolean {
  return running !== null;
}

export function currentRunId(): string {
  return runningRunId;
}

function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function buildHints(models: Model[], vendors: Vendor[]): Set<string> {
  const vendorKeys = new Set<string>();
  vendors.forEach((vendor) => {
    vendorKeys.add(normalizeName(vendor.slug));
    vendorKeys.add(normalizeName(vendor.name));
  });
  const hints = new Set<string>();
  for (const model of models) {
    for (const token of (model.name || '').split(/[\s/-]+/)) {
      const cleaned = token.trim().toLowerCase();
      if (cleaned.length >= 4 && !/^\d+$/.test(cleaned) && !GENERIC_HINTS.has(cleaned)) {
        hints.add(cleaned);
      }
    }
    const series = (model.series || '').trim().toLowerCase();
    if (series.length >= 4 && !GENERIC_HINTS.has(series)) {
      hints.add(series);
    }
  }
  return new Set([...hints].filter((hint) => !vendorKeys.has(normalizeName(hint))));
}

function updateState(state: CollectorState, result: SourceResult): void {
  const entry = state.sources[result.sourceId] ?? {
    vendor: result.vendor,
    lastCheckedAt: null,
    lastSuccessAt: null,
    lastError: null,
    consecutiveFailures: 0,
  };
  entry.lastCheckedAt = result.finishedAt;
  if (result.status === 'ok') {
    entry.lastSuccessAt = result.finishedAt;
    entry.lastError = null;
    entry.consecutiveFailures = 0;
  } else if (result.status === 'error') {
    entry.lastError = result.errors.slice(0, 3).join('; ').slice(0, 500);
    entry.consecutiveFailures += 1;
  }
  state.sources[result.sourceId] = entry;
}

function staleSources(state: CollectorState, sources: Source[], staleHours: number): Array<Record<string, unknown>> {
  const cutoff = new Date(Date.now() - staleHours * 3600_000).toISOString();
  const stale: Array<Record<string, unknown>> = [];
  for (const source of sources) {
    if (!source.enabled) {
      continue;
    }
    const entry = state.sources[source.id];
    if (!entry || !entry.lastCheckedAt) {
      continue;
    }
    if (!entry.lastSuccessAt || entry.lastSuccessAt < cutoff) {
      stale.push({
        sourceId: source.id,
        vendor: source.vendor,
        lastSuccessAt: entry.lastSuccessAt,
        consecutiveFailures: entry.consecutiveFailures,
        lastError: entry.lastError,
      });
    }
  }
  return stale;
}

interface ProcessContext {
  client: HttpClient;
  settings: CollectorSettings;
  vendorNames: Map<string, string>;
  vendorSlugs: Set<string>;
  deduper: Deduplicator;
  hints: Set<string>;
  pending: Map<string, PendingRecord>;
  result: SourceResult;
  changes: Change[];
  log: (message: string) => void;
  allowedHosts: string[];
}

async function processItem(context: ProcessContext, source: Source, item: DiscoveredItem): Promise<void> {
  const { client, settings, deduper, pending, result, changes, log } = context;
  const vendorName = context.vendorNames.get(source.vendor) ?? source.vendor;
  const key = `${source.vendor}::${normalizeUrl(item.url)}`;

  if (!pending.has(key) && deduper.hasEventForUrl(source.vendor, item.url)) {
    result.duplicates += 1;
    return;
  }

  let explicitName: string | null = null;
  if (item.origin === 'huggingface') {
    explicitName = item.title.trim();
  } else if (item.origin === 'github-repo') {
    try {
      explicitName = new URL(item.url).pathname.replace(/^\/+|\/+$/g, '').split('/').pop() ?? null;
    } catch {
      explicitName = null;
    }
  }
  if (explicitName && isNonModelName(explicitName)) {
    result.rejected += 1;
    return;
  }
  if (explicitName && !/\d/.test(explicitName) && ![...context.hints].some((hint) => hint.length >= 3 && explicitName!.toLowerCase().includes(hint))) {
    result.rejected += 1;
    return;
  }

  const response = await client.get(item.url, 'text/html,*/*');
  const page = parsePage(response.url, response.text);
  result.fetched += 1;

  let title = item.title || page.title;
  const date = item.publishedAt ?? page.publishedAt;
  const dateSource = item.publishedAt ? 'source' : 'page';
  if (!title) {
    result.rejected += 1;
    result.errors.push(`${item.url}: 页面缺少标题`);
    return;
  }
  if (item.origin === 'huggingface') {
    if (HF_BLACKLIST.test(item.title)) {
      result.rejected += 1;
      return;
    }
  } else if (!isReleaseCandidate(title, page.description || item.summary, context.hints)) {
    result.rejected += 1;
    return;
  }
  if (!date) {
    result.rejected += 1;
    result.errors.push(`${item.url}: 无法确认官方发布日期`);
    return;
  }
  if (!aiEnabled(settings) && !hasModelIndicator(page.text)) {
    result.rejected += 1;
    return;
  }

  if (explicitName) {
    title = explicitName;
  }

  let candidate = buildCandidate({
    vendor: source.vendor,
    vendorName,
    sourceId: source.id,
    sourceName: source.name,
    url: item.url,
    title,
    date,
    dateSource,
    page,
    hints: context.hints,
    explicitName,
    origin: item.origin,
  });
  if (!candidate && aiEnabled(settings)) {
    candidate = {
      vendor: source.vendor,
      sourceId: source.id,
      url: item.url,
      officialTitle: title.slice(0, 160),
      sourceName: source.name,
      modelName: null,
      series: null,
      releaseDate: date,
      releaseType: inferReleaseType(title, page.description),
      category: inferCategory(title),
      summary: ruleSummary(vendorName, title.slice(0, 120), date, null, item.origin),
      highlights: [],
      specs: {},
      specsSource: null,
      dateSource,
      extractedBy: 'rules',
    };
  }
  if (!candidate) {
    result.rejected += 1;
    // 记录被规则过滤掉的发布类公告标题，便于排查漏抓
    log(`[reject] ${item.url} 未能从标题识别模型名：${title}`);
    return;
  }
  // 解码头、量化 / 部署副本、产品或功能名称都不是独立模型，直接拒绝
  if (candidate.modelName && isNonModelName(candidate.modelName)) {
    result.rejected += 1;
    return;
  }
  if (item.origin === 'huggingface') {
    candidate.releaseType = '开放权重';
  }

  if (aiEnabled(settings)) {
    try {
      const aiData = await aiExtract(settings, {
        title,
        url: item.url,
        knownDate: date,
        pageText: page.text,
        vendorName,
      });
      const applied = applyAi(candidate, aiData, page);
      result.warnings.push(...applied.warnings);
      if (!applied.candidate) {
        result.rejected += 1;
        pending.delete(key);
        return;
      }
      candidate = applied.candidate;
    } catch (error) {
      if (!(error instanceof AIExtractionError)) {
        throw error;
      }
      const record: PendingRecord = pending.get(key) ?? {
        sourceId: source.id,
        vendor: source.vendor,
        url: item.url,
        title,
        publishedAt: date,
        summary: item.summary,
        origin: item.origin,
        attempts: 0,
        firstSeenAt: nowIso(),
        lastSeenAt: nowIso(),
        reason: '',
      };
      record.attempts += 1;
      record.lastSeenAt = nowIso();
      record.reason = error.message.slice(0, 300);
      if (record.attempts >= MAX_PENDING_ATTEMPTS) {
        pending.delete(key);
        result.errors.push(`${item.url}: AI 解析连续失败，已放弃（${error.message}）`);
      } else {
        pending.set(key, record);
        result.pending += 1;
        log(`[pending] ${item.url}: ${error.message}`);
      }
      return;
    }
  }

  if (!candidate.modelName) {
    result.rejected += 1;
    result.errors.push(`${item.url}: 未能确认模型名称`);
    return;
  }
  if (isNonModelName(candidate.modelName)) {
    result.rejected += 1;
    return;
  }

  const validation = validateCandidateInternal(candidate, context, page.text);
  if (!validation.ok) {
    result.rejected += 1;
    result.errors.push(`${item.url}: ${validation.errors.join('; ')}`);
    return;
  }

  result.candidates += 1;
  const modelChange = deduper.planModel(candidate);
  if (modelChange) {
    changes.push(modelChange);
    if (modelChange.action === 'added') {
      result.added += 1;
    } else {
      result.updated += 1;
    }
  }
  const modelSlug = candidate.modelName
    ? deduper.findModelSlug(candidate.vendor, candidate.modelName)
    : null;
  const eventChange = deduper.planEvent(candidate, modelSlug);
  if (eventChange) {
    changes.push(eventChange);
    result.added += 1;
  }
  pending.delete(key);
}

function validateCandidateInternal(candidate: Candidate, context: ProcessContext, pageText: string) {
  return validateCandidate(candidate, {
    vendorSlugs: context.vendorSlugs,
    allowedHosts: context.allowedHosts,
    pageText,
  });
}

function emptyResult(source: Source): SourceResult {
  return {
    sourceId: source.id,
    vendor: source.vendor,
    name: source.name,
    status: 'ok',
    discovered: 0,
    fetched: 0,
    candidates: 0,
    added: 0,
    updated: 0,
    duplicates: 0,
    rejected: 0,
    pending: 0,
    errors: [],
    warnings: [],
    startedAt: nowIso(),
    finishedAt: nowIso(),
  };
}

export async function runCollection(options: RunOptions = {}): Promise<CollectionOutcome> {
  if (running) {
    throw new Error('已有采集任务在运行中');
  }
  runningRunId = `${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z-${randomUUID().slice(0, 6)}`;
  running = execute(options, runningRunId).finally(() => {
    running = null;
    runningRunId = '';
  });
  return running;
}

/** 采集失败（部分源失败）后缩短重试窗口；6h 既能让坏源当天恢复，又不会频繁打扰官方站点。 */
const AUTO_REFRESH_RETRY_HOURS = 6;
/** 同一实例内的最小检查间隔，避免每个请求都读一次库。 */
const AUTO_REFRESH_COOLDOWN_MS = 5 * 60_000;
/** 锁的过期时间：实例崩溃后最多这么久会被其他实例接手。 */
const AUTO_REFRESH_LOCK_TTL_MS = 30 * 60_000;

let nextFreshnessCheckAt = 0;

export interface AutoRefreshOptions {
  runTimeoutSeconds?: number;
  log?: (message: string) => void;
}

/**
 * 请求驱动的补齐采集：距上次采集结束超过阈值时在后台补跑一次。
 * 用于没有外部定时器的部署，保证有流量时数据每天自动更新；
 * 多实例并发触发由数据库锁去重，抢不到锁的实例直接返回。
 */
export async function ensureFreshCollection(options: AutoRefreshOptions = {}): Promise<boolean> {
  if (isCollecting()) {
    return false;
  }
  const now = Date.now();
  if (now < nextFreshnessCheckAt) {
    return false;
  }
  nextFreshnessCheckAt = now + AUTO_REFRESH_COOLDOWN_MS;

  const settings = loadSettings();
  const lastReport = await readLastReport().catch(() => null);
  if (lastReport?.finishedAt) {
    const last = Date.parse(lastReport.finishedAt);
    const failed = Number(lastReport.totals?.failedSources ?? 0) > 0;
    const windowHours = failed
      ? Math.min(settings.autoRefreshHours, AUTO_REFRESH_RETRY_HOURS)
      : settings.autoRefreshHours;
    if (Number.isFinite(last) && now - last < windowHours * 3600_000) {
      return false;
    }
  }

  const claimed = await claimCollectorLock(randomUUID(), AUTO_REFRESH_LOCK_TTL_MS).catch(
    () => false,
  );
  if (!claimed) {
    return false;
  }

  const log = options.log ?? ((message: string) => console.log(`[aihub] ${message}`));
  log(`距上次采集已超过 ${settings.autoRefreshHours} 小时，触发自动补采`);
  runCollection({ runTimeoutSeconds: options.runTimeoutSeconds ?? 900, log: options.log })
    .catch((error: unknown) => {
      log(`自动补采失败: ${error instanceof Error ? error.message : String(error)}`);
    })
    .finally(() => {
      void releaseCollectorLock();
    });
  return true;
}

async function execute(options: RunOptions, runId: string): Promise<CollectionOutcome> {
  const log = options.log ?? ((message: string) => console.log(`[aihub] ${message}`));
  const settings = loadSettings({
    dryRun: Boolean(options.dryRun),
    runTimeout: options.runTimeoutSeconds ?? loadSettings().runTimeout,
  });
  const startedAt = nowIso();
  const bundle = await readBundle(true);
  const models = bundle.models as ModelRecord[];
  const timeline = bundle.timeline as EventRecord[];
  const vendorNames = new Map(bundle.vendors.map((vendor) => [vendor.slug, vendor.name]));
  const vendorSlugs = new Set(bundle.vendors.map((vendor) => vendor.slug));
  const allSources = loadSources(bundle.sources);
  const sources = allSources.filter(
    (source) => source.enabled && (!options.vendorFilter || source.vendor === options.vendorFilter),
  );
  const sourcesById = new Map(allSources.map((source) => [source.id, source]));
  const client = new HttpClient(settings);
  const hints = buildHints(bundle.models, bundle.vendors);
  const deduper = new Deduplicator(models, timeline);
  const state = await readCollectorState();
  const pendingRecords = await readPending();
  const pending = new Map<string, PendingRecord>(
    pendingRecords.map((record) => [`${record.vendor}::${normalizeUrl(record.url)}`, record]),
  );
  const retryQueue = [...pending.entries()];
  const changes: Change[] = [];
  const results: SourceResult[] = [];
  const resultsBySource = new Map<string, SourceResult>();
  const runDeadline = Date.now() + settings.runTimeout * 1000;

  // 状态按信息源增量落库：运行中也能看到进度，容器重启不会丢掉已完成部分。
  let stateSaveChain: Promise<void> = Promise.resolve();
  const persistState = (): void => {
    const snapshot = structuredClone(state);
    stateSaveChain = stateSaveChain
      .then(() => saveCollectorState(snapshot))
      .catch(() => undefined);
  };

  const runSource = async (source: Source): Promise<void> => {
    const result = emptyResult(source);
    if (Date.now() > runDeadline) {
      result.status = 'skipped';
      result.errors.push(`超出本次运行总时间预算（${settings.runTimeout}s），已跳过`);
      result.finishedAt = nowIso();
      results.push(result);
      resultsBySource.set(source.id, result);
      return;
    }
    const sourceDeadline = Date.now() + settings.sourceTimeout * 1000;
    log(`[${source.id}] 开始采集 ${source.url}`);
    try {
      const items = await discover(client, source, settings, hints);
      result.discovered = items.length;
      const context: ProcessContext = {
        client,
        settings,
        vendorNames,
        vendorSlugs,
        deduper,
        hints,
        pending,
        result,
        changes,
        log,
        allowedHosts: source.allowedHosts,
      };
      for (const item of items) {
        if (Date.now() > sourceDeadline || Date.now() > runDeadline) {
          result.warnings.push(`超出时间预算，剩余 ${items.length} 条未处理`);
          break;
        }
        try {
          await processItem(context, source, item);
        } catch (error) {
          result.errors.push(`${item.url}: ${(error as Error).name}: ${(error as Error).message}`);
        }
      }
    } catch (error) {
      result.status = 'error';
      result.errors.push(`${(error as Error).name}: ${(error as Error).message}`);
    }
    result.finishedAt = nowIso();
    updateState(state, result);
    results.push(result);
    resultsBySource.set(source.id, result);
    persistState();
    log(
      `[${source.id}] 状态=${result.status} 发现=${result.discovered} 候选=${result.candidates} ` +
        `新增=${result.added} 更新=${result.updated} 去重=${result.duplicates} ` +
        `拒绝=${result.rejected} 待重试=${result.pending} 错误=${result.errors.length}` +
        (result.errors.length > 0 ? ` 首个错误：${result.errors[0].slice(0, 200)}` : ''),
    );
  };

  // 信息源分散在不同官方站点，小并发可以在保持单站限速的同时压缩总时长。
  const queue = [...sources];
  const workers = Array.from(
    { length: Math.min(3, queue.length) },
    async (): Promise<void> => {
      for (;;) {
        const source = queue.shift();
        if (!source || Date.now() > runDeadline) {
          return;
        }
        await runSource(source);
      }
    },
  );
  await Promise.all(workers);

  for (const [key, record] of retryQueue) {
    if (!pending.has(key)) {
      continue;
    }
    if (options.vendorFilter && record.vendor !== options.vendorFilter) {
      continue;
    }
    const source = sourcesById.get(record.sourceId);
    if (!source || !source.enabled) {
      continue;
    }
    let result = resultsBySource.get(source.id);
    if (!result) {
      result = emptyResult(source);
      results.push(result);
      resultsBySource.set(source.id, result);
    }
    const context: ProcessContext = {
      client,
      settings,
      vendorNames,
      vendorSlugs,
      deduper,
      hints,
      pending,
      result,
      changes,
      log,
      allowedHosts: source.allowedHosts,
    } as ProcessContext;
    try {
      await processItem(context, source, {
        sourceId: source.id,
        vendor: source.vendor,
        url: record.url,
        title: record.title,
        publishedAt: record.publishedAt,
        summary: record.summary,
        origin: record.origin,
      });
    } catch (error) {
      result.errors.push(`${record.url}: ${(error as Error).name}: ${(error as Error).message}`);
    }
  }

  const finishedAt = nowIso();
  const totals = {
    sources: results.length,
    failedSources: results.filter((item) => item.status === 'error').length,
    skippedSources: results.filter((item) => item.status === 'skipped').length,
    discovered: results.reduce((sum, item) => sum + item.discovered, 0),
    candidates: results.reduce((sum, item) => sum + item.candidates, 0),
    added: results.reduce((sum, item) => sum + item.added, 0),
    updated: results.reduce((sum, item) => sum + item.updated, 0),
    duplicates: results.reduce((sum, item) => sum + item.duplicates, 0),
    rejected: results.reduce((sum, item) => sum + item.rejected, 0),
    pending: results.reduce((sum, item) => sum + item.pending, 0),
    changes: changes.length,
  };

  let persisted = false;
  let persistenceNote = '';
  if (changes.length > 0 && !settings.dryRun) {
    try {
      await saveDatasets({ models, timeline });
      persisted = true;
    } catch (error) {
      persistenceNote = error instanceof Error ? error.message : '写入失败';
    }
  } else if (changes.length > 0 && settings.dryRun) {
    persistenceNote = 'dry-run 未写入';
  } else {
    persistenceNote = '没有需要写入的变更';
  }

  const stale = staleSources(state, allSources, settings.staleHours);
  const report: StoredReport = {
    runId,
    startedAt,
    finishedAt,
    vendorFilter: options.vendorFilter ?? null,
    dryRun: settings.dryRun,
    aiEnabled: aiEnabled(settings),
    totals,
    status: totals.failedSources > 0 ? 'partial' : 'ok',
    sources: results.map((item) => ({ ...item })),
    notes: deduper.snapshotNotes(),
    staleSources: stale,
    pendingCount: pending.size,
  };

  await stateSaveChain;
  await saveCollectorState(state).catch(() => undefined);
  await savePending([...pending.values()]).catch(() => undefined);
  await saveLastReport(report).catch(() => undefined);
  await recordRun(report).catch(() => undefined);

  return {
    runId,
    startedAt,
    finishedAt,
    dryRun: settings.dryRun,
    aiEnabled: aiEnabled(settings),
    totals,
    notes: deduper.snapshotNotes(),
    failures: results
      .filter((item) => item.errors.length > 0)
      .slice(0, 12)
      .flatMap((item) => item.errors.slice(0, 2).map((error) => `${item.sourceId}: ${error}`)),
    persisted,
    changes: changes.length,
    persistenceNote,
  };
}
