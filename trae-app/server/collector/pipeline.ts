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
import { isModelRepo, isNonModelName } from './filters.js';
import {
  appendRun,
  buildRunRecord,
  computeHealth,
  type CollectorRunRecord,
} from './health.js';
import { aiEnabled, loadSettings, type CollectorSettings } from './settings.js';
import { buildChineseTitle } from './naming.js';
import { refreshLeaderboard, type LeaderboardRefreshResult } from './leaderboard.js';
import {
  discover,
  hasModelIndicator,
  isReleaseCandidate,
  loadSources,
  noiseFilterReason,
} from './sources.js';
import type { Candidate, Change, DiscoveredItem, Source } from './types.js';
import { validateCandidate } from './validate.js';
import type {
  CollectorState,
  CollectorStateEntry,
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
  /** 原始发现条目数（列表过滤前） */
  discovered: number;
  /** 通过列表级准入、进入抓取流程的条目数 */
  admitted: number;
  fetched: number;
  candidates: number;
  added: number;
  updated: number;
  duplicates: number;
  rejected: number;
  pending: number;
  /** 首次导入时原文已超过 48h 的历史条目 */
  archived: number;
  /** 缺少可信发布日期的条目 */
  undated: number;
  /** 各过滤阶段拦截计数 */
  filtered: Record<string, number>;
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
  leaderboard?: {
    changed: boolean;
    updatedAt: string;
    categories: LeaderboardRefreshResult['categories'];
  };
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

function ensureStateEntry(state: CollectorState, source: Source): CollectorStateEntry {
  const entry = state.sources[source.id] ?? {
    vendor: source.vendor,
    lastCheckedAt: null,
    lastSuccessAt: null,
    lastError: null,
    consecutiveFailures: 0,
  };
  state.sources[source.id] = entry;
  return entry;
}

function updateState(state: CollectorState, result: SourceResult): void {
  const entry = state.sources[result.sourceId] ?? {
    vendor: result.vendor,
    lastCheckedAt: null,
    lastSuccessAt: null,
    lastError: null,
    consecutiveFailures: 0,
  };
  entry.vendor = result.vendor;
  entry.lastCheckedAt = result.finishedAt;
  if (result.status === 'ok') {
    entry.lastSuccessAt = result.finishedAt;
    entry.lastError = null;
    entry.consecutiveFailures = 0;
  } else if (result.status === 'error') {
    entry.lastError = result.errors.slice(0, 3).join('; ').slice(0, 500);
    entry.consecutiveFailures += 1;
  }
  const record: CollectorRunRecord = buildRunRecord({
    status: result.status,
    discovered: result.discovered,
    admitted: result.admitted,
    fetched: result.fetched,
    candidates: result.candidates,
    rejected: result.rejected,
    undated: result.undated,
    errors: result.errors,
    finishedAt: result.finishedAt,
  });
  entry.runs = appendRun(entry.runs, record);
  const health = computeHealth({ consecutiveFailures: entry.consecutiveFailures, runs: entry.runs });
  entry.health = health.status;
  entry.issues = health.issues;
  entry.lastFiltered = { ...result.filtered };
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

function problemSources(state: CollectorState, sources: Source[]): Array<Record<string, unknown>> {
  const problems: Array<Record<string, unknown>> = [];
  for (const source of sources) {
    if (!source.enabled) {
      continue;
    }
    const entry = state.sources[source.id];
    if (!entry || !entry.lastCheckedAt) {
      continue;
    }
    const health = computeHealth({ consecutiveFailures: entry.consecutiveFailures, runs: entry.runs });
    if (health.issues.length === 0) {
      continue;
    }
    problems.push({
      sourceId: source.id,
      vendor: source.vendor,
      issues: health.issues,
      runs7d: health.runs7d,
      failures7d: health.failures7d,
      unusable7d: health.unusable7d,
      undated7d: health.undated7d,
      lastError: entry.lastError,
    });
  }
  return problems;
}

/** 后续轮次的旧文边界：首次导入前 48 小时对应日期（YYYY-MM-DD）。 */
function floorDateOf(initializedAt: string | null | undefined): string | null {
  if (!initializedAt) {
    return null;
  }
  const moment = new Date(initializedAt);
  if (Number.isNaN(moment.getTime())) {
    return null;
  }
  moment.setUTCDate(moment.getUTCDate() - 2);
  return moment.toISOString().slice(0, 10);
}

/** 首次导入时原文已发布超过 48 小时的条目按历史归档（照常入库，仅计数）。 */
function isArchivedItem(item: DiscoveredItem, firstImport: boolean): boolean {
  if (!firstImport || !item.publishedAt) {
    return false;
  }
  const cutoff = new Date();
  cutoff.setUTCDate(cutoff.getUTCDate() - 2);
  return item.publishedAt < cutoff.toISOString().slice(0, 10);
}

function rejectStage(result: SourceResult, stage: string, undated = false): void {
  result.rejected += 1;
  result.filtered[stage] = (result.filtered[stage] ?? 0) + 1;
  if (undated) {
    result.undated += 1;
  }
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
  firstImport: boolean;
  floorDate: string | null;
}

async function processItem(context: ProcessContext, source: Source, item: DiscoveredItem): Promise<void> {
  const { client, settings, deduper, pending, result, changes, log } = context;
  const vendorName = context.vendorNames.get(source.vendor) ?? source.vendor;
  const key = `${source.vendor}::${normalizeUrl(item.url)}`;

  if (!pending.has(key) && deduper.hasEventForUrl(source.vendor, item.url)) {
    result.duplicates += 1;
    return;
  }

  // 旧文规则：首次导入之后只处理首次导入前 48 小时以来发布的条目（待重试记录不拦截）
  if (
    !pending.has(key)
    && !context.firstImport
    && context.floorDate
    && item.publishedAt
    && item.publishedAt < context.floorDate
  ) {
    rejectStage(result, 'before_first_import');
    return;
  }
  if (isArchivedItem(item, context.firstImport)) {
    result.archived += 1;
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
    rejectStage(result, 'non_model');
    return;
  }
  if (item.origin === 'github-repo') {
    if (explicitName && !isModelRepo(explicitName, item.summary ?? '')) {
      rejectStage(result, 'non_model');
      return;
    }
  } else if (explicitName && !/\d/.test(explicitName) && ![...context.hints].some((hint) => hint.length >= 3 && explicitName!.toLowerCase().includes(hint))) {
    rejectStage(result, 'non_model');
    return;
  }

  let page;
  if (item.origin === 'github-repo' && item.publishedAt) {
    // GitHub API 已返回仓库名称、描述与创建日期：直接使用官方元数据，避免逐仓库抓页与限流
    page = {
      url: item.url,
      title: item.title || explicitName || '',
      description: item.summary || '',
      publishedAt: item.publishedAt,
      text: `${item.title} ${item.summary ?? ''}`.trim(),
    };
    result.fetched += 1;
  } else {
    const response = await client.get(item.url, 'text/html,*/*');
    page = parsePage(response.url, response.text);
    result.fetched += 1;
  }

  let title = item.title || page.title;
  const date = item.publishedAt ?? page.publishedAt;
  const dateSource = item.publishedAt ? 'source' : 'page';
  if (!title) {
    rejectStage(result, 'missing_title');
    result.errors.push(`${item.url}: 页面缺少标题`);
    return;
  }
  // 页面标题 / 描述确定后再做一次信源级噪声词过滤（HTML 列表与 Sitemap 在列表阶段拿不到标题）
  if (noiseFilterReason(source, title, page.description || item.summary || '') === 'noise') {
    rejectStage(result, 'noise');
    return;
  }
  if (item.origin === 'huggingface') {
    if (HF_BLACKLIST.test(item.title)) {
      rejectStage(result, 'non_model');
      return;
    }
  } else if (item.origin === 'github-repo') {
    // 官方 GitHub 模型仓库本身即发布产物，已在发现阶段按模型仓库规则筛选
  } else if (!isReleaseCandidate(title, page.description || item.summary, context.hints)) {
    rejectStage(result, 'release_keyword');
    return;
  }
  if (!date) {
    rejectStage(result, 'missing_date', true);
    result.errors.push(`${item.url}: 无法确认官方发布日期`);
    return;
  }
  // 官方 RSS / API 条目自带标题与摘要，前端渲染页面（正文抓不到）时可作为补充证据
  const evidenceText = [page.text, title, page.description || '', item.summary || ''].filter(Boolean).join(' ');
  if (!aiEnabled(settings) && item.origin !== 'github-repo' && !hasModelIndicator(evidenceText)) {
    rejectStage(result, 'no_model_indicator');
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
    const releaseType = inferReleaseType(title, page.description);
    const displayTitle = buildChineseTitle({
      vendor: source.vendor,
      originalTitle: title,
      modelName: null,
      releaseType,
      openWeights: item.origin === 'github-repo' || item.origin === 'huggingface',
      origin: item.origin,
      vendorName,
    });
    candidate = {
      vendor: source.vendor,
      sourceId: source.id,
      url: item.url,
      officialTitle: title.slice(0, 160),
      displayTitle,
      origin: item.origin,
      sourceName: source.name,
      modelName: null,
      series: null,
      releaseDate: date,
      releaseType,
      category: inferCategory(title),
      summary: ruleSummary(vendorName, title.slice(0, 120), date, null, item.origin, displayTitle),
      highlights: [],
      specs: {},
      specsSource: null,
      dateSource,
      extractedBy: 'rules',
    };
  }
  if (!candidate) {
    rejectStage(result, 'no_model_name');
    // 记录被规则过滤掉的发布类公告标题，便于排查漏抓
    log(`[reject] ${item.url} 未能从标题识别模型名：${title}`);
    return;
  }
  // 解码头、量化 / 部署副本、产品或功能名称都不是独立模型，直接拒绝
  if (candidate.modelName && isNonModelName(candidate.modelName)) {
    rejectStage(result, 'non_model');
    return;
  }
  if (item.origin === 'huggingface' || item.origin === 'github-repo') {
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
        rejectStage(result, 'ai_rejected');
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
    rejectStage(result, 'no_model_name');
    result.errors.push(`${item.url}: 未能确认模型名称`);
    return;
  }
  if (isNonModelName(candidate.modelName)) {
    rejectStage(result, 'non_model');
    return;
  }

  const validation = validateCandidateInternal(candidate, context, evidenceText);
  if (!validation.ok) {
    rejectStage(result, 'validation');
    result.errors.push(`${item.url}: ${validation.errors.join('; ')}`);
    return;
  }

  result.candidates += 1;
  const existingModelSlug = candidate.modelName
    ? deduper.findModelSlug(candidate.vendor, candidate.modelName)
    : null;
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
  // 既有模型已有一条时间线发布记录时，新的多来源（GitHub / 官网博客 / 新闻）回灌不再生成重复事件
  if (existingModelSlug && modelSlug && deduper.hasEventForModel(modelSlug)) {
    pending.delete(key);
    return;
  }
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
    admitted: 0,
    fetched: 0,
    candidates: 0,
    added: 0,
    updated: 0,
    duplicates: 0,
    rejected: 0,
    pending: 0,
    archived: 0,
    undated: 0,
    filtered: {},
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
    if (source.configErrors.length > 0) {
      result.status = 'error';
      result.errors.push(`信息源配置无效: ${source.configErrors.join('; ')}`);
      result.finishedAt = nowIso();
      updateState(state, result);
      results.push(result);
      resultsBySource.set(source.id, result);
      persistState();
      log(`[${source.id}] 配置无效：${source.configErrors.join('; ')}`);
      return;
    }
    const entry = ensureStateEntry(state, source);
    const firstImport = !entry.initializedAt;
    const floorDate = firstImport ? null : floorDateOf(entry.initializedAt);
    const sourceDeadline = Date.now() + settings.sourceTimeout * 1000;
    log(`[${source.id}] 开始采集 ${source.url}`);
    try {
      const outcome = await discover(client, source, settings, hints, { firstImport });
      result.discovered = outcome.raw;
      result.admitted = outcome.items.length;
      result.filtered = { ...outcome.filtered };
      if (firstImport) {
        entry.initializedAt = result.startedAt;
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
        firstImport,
        floorDate,
      };
      for (const item of outcome.items) {
        if (Date.now() > sourceDeadline || Date.now() > runDeadline) {
          result.warnings.push(`超出时间预算，剩余 ${outcome.items.length} 条未处理`);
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
      `[${source.id}] 状态=${result.status} 发现=${result.discovered} 准入=${result.admitted} ` +
        `候选=${result.candidates} 新增=${result.added} 更新=${result.updated} ` +
        `去重=${result.duplicates} 拒绝=${result.rejected} 归档=${result.archived} ` +
        `待重试=${result.pending} 错误=${result.errors.length}` +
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
      firstImport: false,
      floorDate: null,
    };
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

  let leaderboardOutcome: LeaderboardRefreshResult | null = null;
  try {
    leaderboardOutcome = await refreshLeaderboard({
      rankings: bundle.rankings,
      benchmarks: bundle.benchmarks,
      models,
      client,
      today: new Date().toISOString().slice(0, 10),
      log,
    });
  } catch (error) {
    log(`[leaderboard] 刷新失败，保留现有快照：${error instanceof Error ? error.message : String(error)}`);
  }

  const finishedAt = nowIso();
  const totals = {
    sources: results.length,
    failedSources: results.filter((item) => item.status === 'error').length,
    skippedSources: results.filter((item) => item.status === 'skipped').length,
    discovered: results.reduce((sum, item) => sum + item.discovered, 0),
    admitted: results.reduce((sum, item) => sum + item.admitted, 0),
    candidates: results.reduce((sum, item) => sum + item.candidates, 0),
    added: results.reduce((sum, item) => sum + item.added, 0),
    updated: results.reduce((sum, item) => sum + item.updated, 0),
    duplicates: results.reduce((sum, item) => sum + item.duplicates, 0),
    rejected: results.reduce((sum, item) => sum + item.rejected, 0),
    archived: results.reduce((sum, item) => sum + item.archived, 0),
    undated: results.reduce((sum, item) => sum + item.undated, 0),
    pending: results.reduce((sum, item) => sum + item.pending, 0),
    changes: changes.length,
    leaderboardUpdated: leaderboardOutcome
      ? leaderboardOutcome.categories.filter((item) => item.status === 'updated').length
      : 0,
  };

  const leaderboardChanged = Boolean(leaderboardOutcome?.changed);
  const hasWritableChanges = changes.length > 0 || leaderboardChanged;
  let persisted = false;
  let persistenceNote = '';
  if (hasWritableChanges && !settings.dryRun) {
    try {
      await saveDatasets({
        ...(changes.length > 0 ? { models, timeline } : {}),
        ...(leaderboardChanged && leaderboardOutcome
          ? {
              rankings: leaderboardOutcome.rankings,
              benchmarks: leaderboardOutcome.benchmarks,
            }
          : {}),
      });
      persisted = true;
    } catch (error) {
      persistenceNote = error instanceof Error ? error.message : '写入失败';
    }
  } else if (hasWritableChanges && settings.dryRun) {
    persistenceNote = 'dry-run 未写入';
  } else {
    persistenceNote = '没有需要写入的变更';
  }

  const stale = staleSources(state, allSources, settings.staleHours);
  const problems = problemSources(state, allSources);
  const leaderboardSummary = leaderboardOutcome
    ? {
        changed: leaderboardOutcome.changed,
        updatedAt: leaderboardOutcome.updatedAt,
        categories: leaderboardOutcome.categories,
      }
    : undefined;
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
    problemSources: problems,
    leaderboard: leaderboardSummary,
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
    leaderboard: leaderboardSummary,
  };
}
