/** 模型排行榜刷新：抓取公开榜单并解析为排行榜条目；源数据缺失或更旧时保留现有快照。 */

import type { LeaderboardEntry, LeaderboardFile, Model } from '../../shared/types.js';
import type { HttpClient } from './http.js';

/** 榜单条目使用的厂商显示名（与历史种子数据、前端厂商筛选保持一致） */
export const VENDOR_LEADERBOARD_NAMES: Record<string, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Google',
  deepseek: 'DeepSeek',
  alibaba: '阿里巴巴',
  meta: 'Meta',
  xai: 'xAI',
  moonshot: 'Moonshot AI',
  minimax: 'MiniMax',
  mistral: 'Mistral',
  zai: 'Z.ai',
  amazon: 'Amazon',
  baidu: '百度',
  tencent: '腾讯',
  xiaomi: '小米',
  stepfun: 'StepFun',
  'thinking-machines': 'Thinking Machines',
  microsoft: 'Microsoft',
  nvidia: 'NVIDIA',
  cohere: 'Cohere',
  bytedance: '字节跳动',
  huawei: '华为',
  '01-ai': '01.AI',
  baichuan: '百川智能',
  'black-forest-labs': 'Black Forest Labs',
  'stability-ai': 'Stability AI',
  runway: 'Runway',
};

export interface LeaderboardCategoryRefresh {
  id: string;
  status: 'updated' | 'unchanged' | 'stale' | 'failed' | 'unsupported';
  snapshotDate: string;
  entries: number;
  message?: string;
}

export interface LeaderboardRefreshResult {
  rankings: LeaderboardFile;
  benchmarks: Record<string, LeaderboardEntry[]>;
  changed: boolean;
  updatedAt: string;
  categories: LeaderboardCategoryRefresh[];
  warnings: string[];
}

export interface RefreshLeaderboardOptions {
  rankings: LeaderboardFile;
  benchmarks: Record<string, LeaderboardEntry[]>;
  models: Model[];
  client: HttpClient;
  today?: string;
  log?: (message: string) => void;
}

interface ParsedCategory {
  entries: LeaderboardEntry[];
  snapshotDate: string;
  message?: string;
}

interface RefreshContext {
  client: HttpClient;
  resolver: ModelResolver;
  today: string;
  livebench: () => Promise<{ releaseId: string; table: string }>;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeModelKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]/g, '');
}

export class ModelResolver {
  private readonly exact = new Map<string, Model>();

  private readonly keys: Array<{ key: string; model: Model }> = [];

  constructor(models: Model[]) {
    for (const model of models) {
      for (const raw of [model.name, model.slug]) {
        const key = normalizeModelKey(raw ?? '');
        if (!key) {
          continue;
        }
        if (!this.exact.has(key)) {
          this.exact.set(key, model);
        }
        this.keys.push({ key, model });
      }
    }
  }

  vendorName(model: Model): string {
    return VENDOR_LEADERBOARD_NAMES[model.vendor] ?? model.vendor;
  }

  resolve(rawName?: string | null, rawSlug?: string | null): Model | null {
    const candidates: string[] = [];
    if (rawSlug) {
      candidates.push(rawSlug);
    }
    if (rawName) {
      candidates.push(rawName);
      candidates.push(rawName.replace(/\s*\([^)]*\)\s*$/, '').trim());
    }
    for (const candidate of candidates) {
      const key = normalizeModelKey(candidate);
      if (!key) {
        continue;
      }
      const direct = this.exact.get(key);
      if (direct) {
        return direct;
      }
      if (key.length > 4 && key.endsWith('0')) {
        const trimmed = this.exact.get(key.slice(0, -1));
        if (trimmed) {
          return trimmed;
        }
      }
    }
    for (const candidate of candidates) {
      const base = candidate.replace(/\s*\([^)]*\)\s*$/, '').trim();
      const key = normalizeModelKey(base);
      if (key.length < 5) {
        continue;
      }
      const matches = new Map<string, Model>();
      for (const item of this.keys) {
        if (item.key === key) {
          matches.set(item.model.slug, item.model);
        } else if (
          item.key.length >= 5
          && (item.key.endsWith(key) || key.endsWith(item.key))
        ) {
          matches.set(item.model.slug, item.model);
        }
      }
      if (matches.size === 1) {
        return [...matches.values()][0];
      }
    }
    return null;
  }
}

function dedupeEntries(entries: LeaderboardEntry[]): LeaderboardEntry[] {
  const best = new Map<string, LeaderboardEntry>();
  for (const entry of entries) {
    if (entry.score === null) {
      continue;
    }
    const key = `${entry.modelSlug ?? entry.model}::${(entry.variant ?? '').toLowerCase()}`;
    const existing = best.get(key);
    if (!existing || (entry.score ?? 0) > (existing.score ?? 0)) {
      best.set(key, entry);
    }
  }
  return [...best.values()].sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
}

export function parseCsv(text: string): { headers: string[]; rows: Array<Record<string, string>> } {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) {
    return { headers: [], rows: [] };
  }
  const parseLine = (line: string): string[] => {
    const cells: string[] = [];
    let current = '';
    let quoted = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else if (ch === '"') {
          quoted = false;
        } else {
          current += ch;
        }
      } else if (ch === '"') {
        quoted = true;
      } else if (ch === ',') {
        cells.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    cells.push(current.trim());
    return cells;
  };
  const headers = parseLine(lines[0]);
  const rows = lines.slice(1).map((line) => {
    const cells = parseLine(line);
    const row: Record<string, string> = {};
    headers.forEach((header, index) => {
      row[header] = cells[index] ?? '';
    });
    return row;
  });
  return { headers, rows };
}

export function parseLiveBenchTable(
  text: string,
  resolver: ModelResolver,
  columns: string[],
): LeaderboardEntry[] {
  const { rows } = parseCsv(text);
  const entries: LeaderboardEntry[] = [];
  for (const column of columns) {
    for (const row of rows) {
      const rawModel = row.model ?? '';
      const score = Number.parseFloat(row[column] ?? '');
      if (!rawModel || !Number.isFinite(score) || score <= 0) {
        continue;
      }
      const model = resolver.resolve(rawModel, rawModel);
      if (!model) {
        continue;
      }
      entries.push({
        model: model.name,
        vendor: resolver.vendorName(model),
        score: Math.round(score * 10) / 10,
        modelSlug: model.slug,
        ...(model.openWeights ? { openWeights: true } : {}),
      });
    }
  }
  return dedupeEntries(entries);
}

const LIVEBENCH_FALLBACK_RELEASES = ['20261216', '20261106', '20261025', '20261014'];

function releaseIdToDate(releaseId: string): string {
  return `${releaseId.slice(0, 4)}-${releaseId.slice(4, 6)}-${releaseId.slice(6, 8)}`;
}

async function fetchLiveBenchRelease(
  client: HttpClient,
): Promise<{ releaseId: string; table: string }> {
  const discovered: string[] = [];
  try {
    const page = await client.get('https://livebench.ai/', 'text/html,*/*');
    const script = page.text.match(/src="\.\/(static\/js\/main\.[^"]+\.js)"/);
    if (script) {
      const jsUrl = new URL(script[1], 'https://livebench.ai/').toString();
      const js = await client.get(jsUrl, '*/*');
      const match = js.text.match(/\["(20\d{6})"(?:,"(20\d{6})")+\]/);
      if (match) {
        for (const item of match[0].matchAll(/"(20\d{6})"/g)) {
          discovered.push(item[1]);
        }
      }
    }
  } catch {
    // 无法从脚本中读取发布列表时使用已知版本号回退
  }
  const ids = [...new Set([...discovered, ...LIVEBENCH_FALLBACK_RELEASES])].sort().reverse();
  for (const id of ids) {
    try {
      const response = await client.get(`https://livebench.ai/data/${id}/table.csv`, 'text/csv,*/*');
      if (response.text.includes('model,')) {
        return { releaseId: id, table: response.text };
      }
    } catch {
      // 尝试下一个版本
    }
  }
  throw new Error('LiveBench 未找到可用的发布数据');
}

export function parseMathArenaHtml(
  html: string,
  resolver: ModelResolver,
  today: string,
): ParsedCategory {
  const rows = html.match(/<tr[^>]*class="[^"]*model-row[^"]*"[\s\S]*?<\/tr>/gi) ?? [];
  const entries: LeaderboardEntry[] = [];
  let latestDate = '';
  for (const row of rows) {
    const link = row.match(/class="model-link"[^>]*>([\s\S]*?)<\/a>/i);
    const attrName = row.match(/data-model-name="([^"]*)"/i);
    const rawName = stripTags(link?.[1] ?? attrName?.[1] ?? '');
    const scoreMatch = row.match(/metric-bar-value[^>]*>\s*([\d.]+)\s*%/i);
    if (!rawName || !scoreMatch) {
      continue;
    }
    const score = Number.parseFloat(scoreMatch[1]);
    if (!Number.isFinite(score)) {
      continue;
    }
    const variantMatch = rawName.match(/^(.*?)\s*\(([^()]+)\)\s*$/);
    const base = (variantMatch ? variantMatch[1] : rawName).trim();
    const variant = variantMatch ? variantMatch[2].trim().toLowerCase() : undefined;
    const model = resolver.resolve(base);
    if (!model) {
      continue;
    }
    const ciMatch = row.match(/class="small-ci"[^>]*>([\s\S]*?)<\/span>/i);
    const ci = ciMatch ? stripTags(ciMatch[1]) : '';
    const text = stripTags(row);
    const dates = text.match(/\b20\d{2}-\d{2}-\d{2}\b/g) ?? [];
    const date = dates.length > 0 ? dates[dates.length - 1] : '';
    if (date && date > latestDate) {
      latestDate = date;
    }
    const openYes = /data-open="yes"/i.test(row);
    entries.push({
      model: model.name,
      vendor: resolver.vendorName(model),
      ...(variant ? { variant } : {}),
      score,
      ...(ci ? { ci } : {}),
      ...(openYes || model.openWeights ? { openWeights: true } : {}),
      modelSlug: model.slug,
    });
  }
  return { entries: dedupeEntries(entries), snapshotDate: latestDate || today };
}

interface AaModelItem {
  name?: string;
  suffix?: string | null;
  deprecated?: boolean;
  isOpenWeights?: boolean;
  intelligenceIndex?: number | null;
  release?: { slug?: string; name?: string };
  modelCreatorName?: string;
}

function decodeNextFlight(html: string): string {
  const chunks: string[] = [];
  const re = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/gs;
  for (const match of html.matchAll(re)) {
    try {
      chunks.push(JSON.parse(match[1]) as string);
    } catch {
      // 忽略无法解码的分片
    }
  }
  return chunks.join('');
}

function extractJsonArray(text: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
    } else if (ch === '"') {
      inString = true;
    } else if (ch === '[') {
      depth += 1;
    } else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        return text.slice(start, i + 1);
      }
    }
  }
  return null;
}

export function parseArtificialAnalysisHtml(
  html: string,
  resolver: ModelResolver,
  today: string,
): ParsedCategory {
  const decoded = decodeNextFlight(html);
  const marker = decoded.indexOf('"initialModels":');
  if (marker < 0) {
    throw new Error('未在页面中找到 initialModels 数据');
  }
  const start = decoded.indexOf('[', marker);
  if (start < 0) {
    throw new Error('未找到 initialModels 数组');
  }
  const rawArray = extractJsonArray(decoded, start);
  if (!rawArray) {
    throw new Error('initialModels 数组不完整');
  }
  const items = JSON.parse(rawArray) as AaModelItem[];
  const entries: LeaderboardEntry[] = [];
  for (const item of items) {
    if (!item || item.deprecated || item.intelligenceIndex === null || item.intelligenceIndex === undefined) {
      continue;
    }
    const score = Number(item.intelligenceIndex);
    if (!Number.isFinite(score) || score <= 0) {
      continue;
    }
    const name = (item.name ?? '').trim();
    const slug = item.release?.slug ?? '';
    const base = name.replace(/\s*\([^)]*\)\s*$/, '').trim();
    const model = resolver.resolve(base, slug);
    if (!model) {
      continue;
    }
    const rawVariant = (item.suffix ?? '').split(',')[0]?.trim();
    const variant = rawVariant || undefined;
    entries.push({
      model: model.name,
      vendor: resolver.vendorName(model),
      ...(variant ? { variant } : {}),
      score: Math.round(score * 10) / 10,
      modelSlug: model.slug,
      ...(item.isOpenWeights || model.openWeights ? { openWeights: true } : {}),
    });
  }
  return { entries: dedupeEntries(entries), snapshotDate: today };
}

interface SweResultRow {
  model_display?: string;
  name?: string;
  resolved?: number | string | null;
  date?: string;
}

interface SweDataset {
  name?: string;
  results?: SweResultRow[];
}

export function parseSweBenchHtml(
  html: string,
  resolver: ModelResolver,
  today: string,
): ParsedCategory {
  const match = html.match(/<script[^>]*id="leaderboard-data"[^>]*>([\s\S]*?)<\/script>/i);
  if (!match) {
    throw new Error('未找到 SWE-bench 排行榜数据');
  }
  const datasets = JSON.parse(match[1]) as SweDataset[];
  const verified = datasets.find((item) => item?.name === 'Verified');
  if (!verified || !Array.isArray(verified.results)) {
    throw new Error('未找到 SWE-bench Verified 榜单');
  }
  const entries: LeaderboardEntry[] = [];
  let latestDate = '';
  for (const row of verified.results) {
    const rawName = row.model_display ?? row.name ?? '';
    if (!rawName) {
      continue;
    }
    const score = Number(row.resolved);
    if (!Number.isFinite(score) || score <= 0) {
      continue;
    }
    const base = rawName.replace(/\s*\([^)]*\)\s*$/, '').trim();
    const model = resolver.resolve(base);
    if (!model) {
      continue;
    }
    if (row.date && row.date > latestDate) {
      latestDate = row.date;
    }
    const variantMatch = rawName.match(/\(([^()]+)\)\s*$/);
    entries.push({
      model: model.name,
      vendor: resolver.vendorName(model),
      score: Math.round(score * 10) / 10,
      modelSlug: model.slug,
      ...(variantMatch ? { variant: variantMatch[1].trim() } : {}),
    });
  }
  return { entries: dedupeEntries(entries), snapshotDate: latestDate || today };
}

interface MmmuItem {
  info?: { name?: string; date?: string; type?: string };
  pro?: { overall?: string | number | null };
  validation?: { overall?: string | number | null };
}

export function parseMmmuJson(
  payload: unknown,
  resolver: ModelResolver,
  today: string,
): ParsedCategory {
  const data = (payload as { leaderboardData?: MmmuItem[] } | null)?.leaderboardData;
  if (!Array.isArray(data)) {
    throw new Error('MMMU 数据结构无效');
  }
  const entries: LeaderboardEntry[] = [];
  let latestDate = '';
  for (const item of data) {
    const type = item.info?.type ?? '';
    if (type === 'human_expert' || type === 'random_frequent') {
      continue;
    }
    const rawName = (item.info?.name ?? '').trim();
    if (!rawName) {
      continue;
    }
    const rawScore = item.pro?.overall ?? item.validation?.overall ?? null;
    if (rawScore === null) {
      continue;
    }
    const score = Number(rawScore);
    if (!Number.isFinite(score) || score <= 0) {
      continue;
    }
    const tools = /\s+w\/\s*tools?\s*$/i.test(rawName);
    const cleaned = rawName
      .replace(/\s+w\/\s*o\s*tools?\s*$/i, '')
      .replace(/\s+w\/\s*tools?\s*$/i, '')
      .replace(/\s+w\/\s*thinking\s*$/i, '')
      .trim();
    const variantMatch = cleaned.match(/^(.*?)\s*\(([^()]+)\)\s*$/);
    const base = (variantMatch ? variantMatch[1] : cleaned).trim();
    const model = resolver.resolve(base);
    if (!model) {
      continue;
    }
    const variant = variantMatch ? variantMatch[2].trim() : undefined;
    if (item.info?.date && item.info.date > latestDate) {
      latestDate = item.info.date;
    }
    entries.push({
      model: model.name,
      vendor: resolver.vendorName(model),
      ...(variant ? { variant } : {}),
      score: Math.round(score * 10) / 10,
      modelSlug: model.slug,
      ...(tools ? { note: '工具辅助结果' } : {}),
    });
  }
  return { entries: dedupeEntries(entries), snapshotDate: latestDate || today };
}

type CategoryAdapter = (context: RefreshContext) => Promise<ParsedCategory>;

const CATEGORY_ADAPTERS: Record<string, CategoryAdapter> = {
  overall: async ({ client, resolver, today }) => {
    // Artificial Analysis 的站点会拒绝非浏览器形态的 UA，这里保留可识别的采集器声明
    const response = await client.get(
      'https://artificialanalysis.ai/leaderboards/models',
      'text/html,*/*',
      { 'User-Agent': 'Mozilla/5.0 (compatible; AIHUB-Collector/1.0)' },
    );
    return parseArtificialAnalysisHtml(response.text, resolver, today);
  },
  coding: async (context) => {
    const { releaseId, table } = await context.livebench();
    return {
      entries: parseLiveBenchTable(table, context.resolver, ['coding']),
      snapshotDate: releaseIdToDate(releaseId),
    };
  },
  reasoning: async (context) => {
    const { releaseId, table } = await context.livebench();
    return {
      entries: parseLiveBenchTable(table, context.resolver, ['reasoning']),
      snapshotDate: releaseIdToDate(releaseId),
    };
  },
  math: async ({ client, resolver, today }) => {
    const response = await client.get('https://matharena.ai/models', 'text/html,*/*');
    return parseMathArenaHtml(response.text, resolver, today);
  },
  agentic: async ({ client, resolver, today }) => {
    const response = await client.get('https://www.swebench.com/', 'text/html,*/*');
    return parseSweBenchHtml(response.text, resolver, today);
  },
  multimodal: async ({ client, resolver, today }) => {
    const response = await client.get(
      'https://mmmu-benchmark.github.io/leaderboard_data.json',
      'application/json',
    );
    const payload = JSON.parse(response.text) as unknown;
    return parseMmmuJson(payload, resolver, today);
  },
};

export async function refreshLeaderboard(
  options: RefreshLeaderboardOptions,
): Promise<LeaderboardRefreshResult> {
  const { rankings, benchmarks, models, client } = options;
  const today = options.today ?? new Date().toISOString().slice(0, 10);
  const resolver = new ModelResolver(models);
  let livebenchTask: Promise<{ releaseId: string; table: string }> | null = null;
  const context: RefreshContext = {
    client,
    resolver,
    today,
    livebench: () => {
      if (!livebenchTask) {
        livebenchTask = fetchLiveBenchRelease(client);
      }
      return livebenchTask;
    },
  };

  const nextCategories = rankings.categories.map((category) => ({ ...category }));
  const nextBenchmarks: Record<string, LeaderboardEntry[]> = { ...benchmarks };
  const categories: LeaderboardCategoryRefresh[] = [];
  let changed = false;

  for (const category of rankings.categories) {
    const existingEntries = benchmarks[category.id] ?? [];
    const adapter = CATEGORY_ADAPTERS[category.id];
    if (!adapter) {
      categories.push({
        id: category.id,
        status: 'unsupported',
        snapshotDate: category.snapshotDate,
        entries: existingEntries.length,
        message: '暂无公开可解析的数据接口，保留现有快照',
      });
      continue;
    }
    try {
      const parsed = await adapter(context);
      if (parsed.entries.length === 0) {
        throw new Error('未解析到可匹配已知模型的评分');
      }
      if (parsed.snapshotDate < category.snapshotDate) {
        categories.push({
          id: category.id,
          status: 'stale',
          snapshotDate: category.snapshotDate,
          entries: existingEntries.length,
          message: `官方源最新日期 ${parsed.snapshotDate} 早于当前快照 ${category.snapshotDate}，保留现有数据`,
        });
        continue;
      }
      const entriesChanged = JSON.stringify(existingEntries) !== JSON.stringify(parsed.entries);
      const dateChanged = parsed.snapshotDate !== category.snapshotDate;
      nextBenchmarks[category.id] = parsed.entries;
      const index = nextCategories.findIndex((item) => item.id === category.id);
      if (index >= 0) {
        nextCategories[index] = { ...nextCategories[index], snapshotDate: parsed.snapshotDate };
      }
      if (entriesChanged || dateChanged) {
        changed = true;
      }
      categories.push({
        id: category.id,
        status: entriesChanged || dateChanged ? 'updated' : 'unchanged',
        snapshotDate: parsed.snapshotDate,
        entries: parsed.entries.length,
        message: parsed.message,
      });
      options.log?.(
        `[leaderboard] ${category.id} 刷新完成：${parsed.entries.length} 条，快照 ${parsed.snapshotDate}`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      categories.push({
        id: category.id,
        status: 'failed',
        snapshotDate: category.snapshotDate,
        entries: existingEntries.length,
        message,
      });
      options.log?.(`[leaderboard] ${category.id} 刷新失败，保留现有快照：${message}`);
    }
  }

  const updatedAt = changed
    ? nextCategories.reduce(
        (latest, category) => (category.snapshotDate > latest ? category.snapshotDate : latest),
        rankings.updatedAt,
      )
    : rankings.updatedAt;
  const nextRankings: LeaderboardFile = {
    ...rankings,
    updatedAt,
    categories: nextCategories,
  };
  const warnings = categories
    .filter((item) => item.status === 'failed' || item.status === 'stale' || item.status === 'unsupported')
    .map((item) => `${item.id}: ${item.message ?? item.status}`);
  return {
    rankings: nextRankings,
    benchmarks: nextBenchmarks,
    changed,
    updatedAt,
    categories,
    warnings,
  };
}
