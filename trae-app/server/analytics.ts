/** 只读数据服务：把数据集整理成页面与 Agent 工具共用的结果结构。 */

import type {
  LeaderboardCategory,
  LeaderboardEntry,
  Model,
  RankedEntry,
  TimelineEvent,
  Vendor,
} from '../shared/types.js';
import {
  readCollectorState,
  readBundle,
  readLastReport,
  readPending,
  type DatasetBundle,
} from './repository.js';
import { isCollecting } from './collector/pipeline.js';

const VENDOR_LEADERBOARD_NAMES: Record<string, string[]> = {
  openai: ['OpenAI'],
  anthropic: ['Anthropic'],
  google: ['Google'],
  deepseek: ['DeepSeek'],
  alibaba: ['阿里巴巴'],
  meta: ['Meta'],
  xai: ['xAI'],
  moonshot: ['Moonshot AI'],
  minimax: ['MiniMax'],
  mistral: ['Mistral'],
  zai: ['Z.ai'],
  amazon: ['Amazon'],
  baidu: ['百度'],
  tencent: ['腾讯'],
  xiaomi: ['小米'],
  stepfun: ['StepFun'],
  'thinking-machines': ['Thinking Machines'],
  bytedance: ['字节跳动'],
  microsoft: ['Microsoft'],
  nvidia: ['NVIDIA'],
  cohere: ['Cohere'],
  huawei: ['华为'],
  '01-ai': ['01.AI', 'Yi'],
  baichuan: ['百川智能'],
  'black-forest-labs': ['Black Forest Labs'],
  'stability-ai': ['Stability AI'],
  runway: ['Runway'],
};

/** 厂商 slug、中英文名称与常见别称，供 Agent 用自然名称查询时归一化。 */
const VENDOR_ALIASES: Record<string, string[]> = {
  openai: ['openai', 'gpt', 'chatgpt', '开放人工智能'],
  anthropic: ['anthropic', 'claude', '克劳德'],
  google: ['google', 'deepmind', 'gemini', '谷歌', '双子座'],
  deepseek: ['deepseek', '深度求索'],
  alibaba: ['alibaba', '阿里', '阿里巴巴', 'qwen', '通义', '通义千问', '千问'],
  meta: ['meta', 'facebook', 'llama'],
  xai: ['xai', 'x.ai', 'grok'],
  moonshot: ['moonshot', 'kimi', '月之暗面'],
  minimax: ['minimax', '海螺'],
  mistral: ['mistral', '米斯特拉尔'],
  zai: ['zai', 'z.ai', '智谱', 'glm', 'zhipu'],
  amazon: ['amazon', 'aws', 'nova', '亚马逊'],
  baidu: ['baidu', '百度', 'ernie', '文心', '文心一言'],
  tencent: ['tencent', '腾讯', 'hunyuan', '混元'],
  xiaomi: ['xiaomi', '小米', 'mimo'],
  stepfun: ['stepfun', '阶跃', '阶跃星辰'],
  'thinking-machines': ['thinking machines', 'thinking-machines'],
  microsoft: ['microsoft', '微软', 'phi'],
  nvidia: ['nvidia', '英伟达', 'nemotron'],
  cohere: ['cohere', 'command'],
  bytedance: ['bytedance', '字节', '字节跳动', 'doubao', '豆包', 'seed'],
  huawei: ['huawei', '华为', 'pangu', '盘古'],
  '01-ai': ['01.ai', '01-ai', '零一万物', 'yi'],
  baichuan: ['baichuan', '百川', '百川智能'],
  'black-forest-labs': ['black forest labs', 'bfl', 'flux'],
  'stability-ai': ['stability', 'stability ai', 'stability-ai', 'sdxl'],
  runway: ['runway', 'runwayml'],
};

export const MODEL_CATEGORIES = ['文本', '推理', '编程', '图像', '视频', '语音', '音频', '多模态'] as const;

const MODEL_CATEGORY_ALIASES: Record<string, string> = {
  text: '文本',
  llm: '文本',
  大语言模型: '文本',
  reasoning: '推理',
  code: '编程',
  coding: '编程',
  programming: '编程',
  image: '图像',
  vision: '图像',
  video: '视频',
  speech: '语音',
  voice: '语音',
  audio: '音频',
  multimodal: '多模态',
  omni: '多模态',
};

const LEADERBOARD_CATEGORY_ALIASES: Record<string, string> = {
  overall: 'overall',
  综合: 'overall',
  综合榜: 'overall',
  intelligence: 'overall',
  coding: 'coding',
  编程: 'coding',
  代码: 'coding',
  code: 'coding',
  reasoning: 'reasoning',
  推理: 'reasoning',
  math: 'math',
  数学: 'math',
  mathematics: 'math',
  arena: 'arena',
  对话偏好: 'arena',
  对话: 'arena',
  lmarena: 'arena',
  elo: 'arena',
  agentic: 'agentic',
  智能体编程: 'agentic',
  智能体: 'agentic',
  'swe-bench': 'agentic',
  swebench: 'agentic',
  multimodal: 'multimodal',
  多模态理解: 'multimodal',
  多模态: 'multimodal',
  mmmu: 'multimodal',
  image: 'image',
  图像生成: 'image',
  图像: 'image',
  video: 'video',
  视频生成: 'video',
  视频: 'video',
};

function normalizeKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function compactKey(value: string): string {
  return normalizeKey(value).replace(/[\s_-]+/g, '');
}

/** 把厂商 slug / 名称 / 中文别称解析为库内厂商；无法匹配时返回 undefined。 */
function findVendor(bundle: DatasetBundle, input: string): Vendor | undefined {
  const key = normalizeKey(input);
  if (!key) {
    return undefined;
  }
  const bySlug = bundle.vendors.find((vendor) => vendor.slug === key);
  if (bySlug) {
    return bySlug;
  }
  const byExactName = bundle.vendors.find((vendor) => normalizeKey(vendor.name) === key);
  if (byExactName) {
    return byExactName;
  }
  for (const [slug, aliases] of Object.entries(VENDOR_ALIASES)) {
    if (!aliases.includes(key)) {
      continue;
    }
    const vendor = bundle.vendors.find((item) => item.slug === slug);
    if (vendor) {
      return vendor;
    }
  }
  if (key.length >= 2) {
    const byNameContains = bundle.vendors.find((vendor) => {
      const name = normalizeKey(vendor.name);
      return name.includes(key) || key.includes(name);
    });
    if (byNameContains) {
      return byNameContains;
    }
    for (const [slug, aliases] of Object.entries(VENDOR_ALIASES)) {
      if (!aliases.some((alias) => alias.length >= 2 && (alias.includes(key) || key.includes(alias)))) {
        continue;
      }
      const vendor = bundle.vendors.find((item) => item.slug === slug);
      if (vendor) {
        return vendor;
      }
    }
  }
  return undefined;
}

/** 把模型 slug / 名称（忽略大小写与空格差异）解析为库内模型。 */
function findModel(bundle: DatasetBundle, input: string): Model | undefined {
  const key = normalizeKey(input);
  if (!key) {
    return undefined;
  }
  const bySlug = bundle.models.find((model) => model.slug === key);
  if (bySlug) {
    return bySlug;
  }
  const byName = bundle.models.find((model) => normalizeKey(model.name) === key);
  if (byName) {
    return byName;
  }
  const compact = compactKey(input);
  if (!compact) {
    return undefined;
  }
  return bundle.models.find(
    (model) => compactKey(model.slug) === compact || compactKey(model.name) === compact,
  );
}

export function normalizeModelCategory(value: string): string | undefined {
  const key = normalizeKey(value);
  if ((MODEL_CATEGORIES as readonly string[]).includes(key)) {
    return key;
  }
  return MODEL_CATEGORY_ALIASES[key];
}

export function normalizeLeaderboardCategory(value: string): string | undefined {
  return LEADERBOARD_CATEGORY_ALIASES[normalizeKey(value)];
}

/** 把用户输入的厂商 slug 或名称解析为 slug；无法匹配返回 null。 */
export async function resolveVendorSlug(input: string): Promise<string | null> {
  const bundle = await readBundle();
  return findVendor(bundle, input)?.slug ?? null;
}

/** 把用户输入的模型 slug 或名称解析为 slug；无法匹配返回 null。 */
export async function resolveModelSlug(input: string): Promise<string | null> {
  const bundle = await readBundle();
  return findModel(bundle, input)?.slug ?? null;
}

/** 厂商未命中时给出候选，避免 Agent 反复猜测 slug。 */
export async function suggestVendors(query: string, limit = 5): Promise<Array<{ slug: string; name: string }>> {
  const bundle = await readBundle();
  const key = normalizeKey(query);
  const scored = bundle.vendors
    .map((vendor) => {
      const slug = normalizeKey(vendor.slug);
      const name = normalizeKey(vendor.name);
      let score = 0;
      if (key && (slug.includes(key) || name.includes(key))) {
        score = 2;
      } else if (key) {
        for (const char of key) {
          if (char.trim() && (slug.includes(char) || name.includes(char))) {
            score += 1;
          }
        }
      }
      return { vendor, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.vendor.slug.localeCompare(b.vendor.slug));
  return scored.slice(0, limit).map(({ vendor }) => ({ slug: vendor.slug, name: vendor.name }));
}

/** 模型未命中时给出候选（名称/厂商/简介模糊匹配）。 */
export async function suggestModels(
  query: string,
  limit = 5,
): Promise<Array<{ slug: string; name: string; vendor: string }>> {
  const result = await listModels({ query, limit });
  return result.models.map((model) => ({
    slug: model.slug,
    name: model.name,
    vendor: model.vendor,
  }));
}

export function categoriesOf(bundle: DatasetBundle): LeaderboardCategory[] {
  return bundle.rankings.categories.map((category) => ({
    ...category,
    entries: bundle.benchmarks[category.id] ?? [],
  }));
}

export function rankedEntries(category: LeaderboardCategory): RankedEntry[] {
  const scored = category.entries
    .filter((entry) => entry.score !== null)
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
    .map((entry, index) => ({ ...entry, rank: index + 1 }));
  const unscored = category.entries
    .filter((entry) => entry.score === null)
    .map((entry) => ({ ...entry, rank: null }));
  return [...scored, ...unscored];
}

function findCategory(bundle: DatasetBundle, id: string): LeaderboardCategory | undefined {
  return categoriesOf(bundle).find((category) => category.id === id);
}

function vendorModelStats(bundle: DatasetBundle, vendor: Vendor) {
  const models = bundle.models.filter((model) => model.vendor === vendor.slug);
  const latest = models.reduce(
    (value, model) => (model.releaseDate > value ? model.releaseDate : value),
    '',
  );
  const overall = findCategory(bundle, 'overall');
  const names = VENDOR_LEADERBOARD_NAMES[vendor.slug] ?? [];
  const best = overall
    ? rankedEntries(overall).find(
        (entry) => entry.score !== null && names.includes(entry.vendor),
      )
    : undefined;
  return {
    modelCount: models.length,
    latestDate: latest,
    bestScore: best?.score ?? null,
    bestModel: best?.model ?? null,
  };
}

function vendorLeaderboardModels(bundle: DatasetBundle, vendorSlug: string) {
  const names = VENDOR_LEADERBOARD_NAMES[vendorSlug] ?? [];
  const map = new Map<
    string,
    { model: string; overall: number | null; scores: Array<{ category: string; score: number }>; openWeights: boolean }
  >();
  for (const category of categoriesOf(bundle)) {
    if (!category.available) {
      continue;
    }
    for (const entry of category.entries) {
      if (!names.includes(entry.vendor) || entry.score === null) {
        continue;
      }
      const item = map.get(entry.model) ?? {
        model: entry.model,
        overall: null,
        scores: [],
        openWeights: false,
      };
      if (!item.scores.some((score) => score.category === category.name)) {
        item.scores.push({ category: category.name, score: entry.score });
      }
      if (category.id === 'overall') {
        item.overall = entry.score;
      }
      if (entry.openWeights) {
        item.openWeights = true;
      }
      map.set(entry.model, item);
    }
  }
  return [...map.values()].sort(
    (a, b) =>
      (b.overall ?? -1) - (a.overall ?? -1) ||
      Math.max(...b.scores.map((score) => score.score), 0) -
        Math.max(...a.scores.map((score) => score.score), 0),
  );
}

function sortTimeline(events: TimelineEvent[], order: 'desc' | 'asc'): TimelineEvent[] {
  return [...events].sort((a, b) =>
    order === 'desc' ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date),
  );
}

export async function buildState() {
  const [bundle, report] = await Promise.all([readBundle(), readLastReport()]);
  return {
    updatedAt: bundle.updatedAt,
    vendors: bundle.vendors.length,
    models: bundle.models.length,
    events: bundle.timeline.length,
    lastRunAt: report?.finishedAt ?? '',
    persistence: bundle.persistence,
  };
}

export async function getOverview() {
  const [bundle, report] = await Promise.all([readBundle(), readLastReport()]);
  const categories = categoriesOf(bundle);
  const overall = categories.find((category) => category.id === 'overall');
  const top = overall ? rankedEntries(overall).slice(0, 5) : [];
  return {
    updatedAt: bundle.updatedAt,
    lastRunAt: report?.finishedAt ?? '',
    persistence: bundle.persistence,
    stats: {
      vendors: bundle.vendors.length,
      models: bundle.models.length,
      events: bundle.timeline.length,
      leaderboardEntries: categories.reduce((sum, category) => sum + category.entries.length, 0),
    },
    latest: sortTimeline(bundle.timeline, 'desc').slice(0, 8),
    vendors: bundle.vendors.map((vendor) => ({
      ...vendor,
      ...vendorModelStats(bundle, vendor),
    })),
    top: top.map((entry) => ({
      rank: entry.rank,
      model: entry.model,
      vendor: entry.vendor,
      score: entry.score,
      modelSlug: entry.modelSlug,
    })),
  };
}

export async function listVendors() {
  const bundle = await readBundle();
  return {
    vendors: bundle.vendors.map((vendor) => ({
      ...vendor,
      ...vendorModelStats(bundle, vendor),
    })),
  };
}

export async function getVendorDetail(slug: string) {
  const bundle = await readBundle();
  const vendor = findVendor(bundle, slug);
  if (!vendor) {
    return null;
  }
  const vendorSlug = vendor.slug;
  return {
    vendor,
    models: bundle.models
      .filter((model) => model.vendor === vendorSlug)
      .sort((a, b) => b.releaseDate.localeCompare(a.releaseDate)),
    events: bundle.timeline
      .filter((event) => event.vendor === vendorSlug)
      .sort((a, b) => b.date.localeCompare(a.date)),
    leaderboard: vendorLeaderboardModels(bundle, vendorSlug),
  };
}

export async function listModels(options: {
  vendor?: string;
  category?: string;
  query?: string;
  limit?: number;
}) {
  const bundle = await readBundle();
  const vendorNames = new Map(bundle.vendors.map((vendor) => [vendor.slug, vendor.name]));
  const query = (options.query ?? '').trim().toLowerCase();
  const vendorSlug = options.vendor ? findVendor(bundle, options.vendor)?.slug ?? options.vendor : undefined;
  const category = options.category
    ? normalizeModelCategory(options.category) ?? options.category
    : undefined;
  let models = bundle.models;
  if (vendorSlug) {
    models = models.filter((model) => model.vendor === vendorSlug);
  }
  if (category) {
    models = models.filter((model) => model.category === category);
  }
  if (query) {
    models = models.filter((model) =>
      `${model.name} ${model.vendor} ${vendorNames.get(model.vendor) ?? ''} ${model.series ?? ''} ${model.summary} ${(model.highlights ?? []).join(' ')}`
        .toLowerCase()
        .includes(query),
    );
  }
  const sorted = [...models].sort((a, b) => b.releaseDate.localeCompare(a.releaseDate));
  const limit = Math.min(Math.max(options.limit ?? 60, 1), 400);
  return {
    total: sorted.length,
    models: sorted.slice(0, limit).map((model) => ({
      ...model,
      vendorName: vendorNames.get(model.vendor) ?? model.vendor,
    })),
  };
}

export async function getModelDetail(slug: string) {
  const bundle = await readBundle();
  const model = findModel(bundle, slug);
  if (!model) {
    return null;
  }
  const modelSlug = model.slug;
  const categories = categoriesOf(bundle);
  const scores = categories
    .filter((category) => category.available)
    .map((category) => {
      const entry = rankedEntries(category).find((item) => item.modelSlug === modelSlug);
      if (!entry) {
        return null;
      }
      return {
        categoryId: category.id,
        category: category.name,
        unit: category.unit,
        score: entry.score,
        rank: entry.rank,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);
  return {
    model,
    vendor: bundle.vendors.find((vendor) => vendor.slug === model.vendor),
    events: bundle.timeline
      .filter((event) => event.modelSlug === modelSlug || event.name === model.name)
      .sort((a, b) => b.date.localeCompare(a.date)),
    scores,
  };
}

export async function getTimeline(options: { vendor?: string; year?: string; limit?: number }) {
  const bundle = await readBundle();
  const vendorNames = new Map(bundle.vendors.map((vendor) => [vendor.slug, vendor.name]));
  const modelNames = new Map(bundle.models.map((model) => [model.slug, model.name]));
  const vendorSlug = options.vendor ? findVendor(bundle, options.vendor)?.slug ?? options.vendor : undefined;
  let events = bundle.timeline;
  if (vendorSlug) {
    events = events.filter((event) => event.vendor === vendorSlug);
  }
  if (options.year) {
    events = events.filter((event) => event.date.startsWith(options.year as string));
  }
  const sorted = sortTimeline(events, 'desc');
  const limit = Math.min(Math.max(options.limit ?? 200, 1), 500);
  return {
    total: sorted.length,
    events: sorted.slice(0, limit).map((event) => ({
      ...event,
      vendorName: vendorNames.get(event.vendor) ?? event.vendor,
      modelName: event.modelSlug ? modelNames.get(event.modelSlug) : undefined,
    })),
  };
}

export async function getLeaderboard(categoryId?: string) {
  const bundle = await readBundle();
  const resolvedId = categoryId ? normalizeLeaderboardCategory(categoryId) ?? categoryId : undefined;
  const categories = categoriesOf(bundle)
    .filter((category) => !resolvedId || category.id === resolvedId)
    .map((category) => ({
      id: category.id,
      name: category.name,
      metric: category.metric,
      unit: category.unit,
      available: category.available,
      sourceName: category.sourceName,
      sourceUrl: category.sourceUrl,
      snapshotDate: category.snapshotDate,
      note: category.note,
      entries: rankedEntries(category) as LeaderboardEntry[],
    }));
  return {
    updatedAt: bundle.rankings.updatedAt,
    note: bundle.rankings.note,
    categories,
  };
}

export async function searchModels(query: string, limit = 12) {
  const result = await listModels({ query, limit });
  return {
    total: result.total,
    models: result.models.map((model) => ({
      slug: model.slug,
      name: model.name,
      vendor: model.vendor,
      vendorName: model.vendorName,
      releaseDate: model.releaseDate,
      summary: model.summary,
      officialUrl: model.officialUrl,
    })),
  };
}

export async function compareModels(slugs: string[]) {
  const bundle = await readBundle();
  const vendorNames = new Map(bundle.vendors.map((vendor) => [vendor.slug, vendor.name]));
  const categories = categoriesOf(bundle).filter((category) => category.available);
  const requested = [...new Set(slugs.map((slug) => slug.trim()).filter(Boolean))];
  const models: Array<Record<string, unknown>> = [];
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const slug of requested) {
    const model = findModel(bundle, slug);
    if (!model) {
      missing.push(slug);
      continue;
    }
    if (seen.has(model.slug)) {
      continue;
    }
    seen.add(model.slug);
    const modelSlug = model.slug;
    const scores = categories
      .map((category) => {
        const entry = rankedEntries(category).find((item) => item.modelSlug === modelSlug);
        if (!entry) {
          return null;
        }
        return {
          categoryId: category.id,
          category: category.name,
          unit: category.unit,
          score: entry.score,
          rank: entry.rank,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
    models.push({
      slug: model.slug,
      name: model.name,
      vendor: model.vendor,
      vendorName: vendorNames.get(model.vendor) ?? model.vendor,
      releaseDate: model.releaseDate,
      category: model.category ?? null,
      releaseType: model.releaseType ?? null,
      openWeights: model.openWeights ?? false,
      summary: model.summary,
      specs: model.specs ?? {},
      officialUrl: model.officialUrl,
      sourceName: model.sourceName,
      scores,
    });
  }
  return { updatedAt: bundle.updatedAt, models, missing };
}

/** 供原站 SSR 读取的整站数据：字段与 src/data 保持一致。 */
export async function getSiteData() {
  const bundle = await readBundle();
  return {
    updatedAt: bundle.updatedAt,
    note: bundle.rankings.note,
    vendors: bundle.vendors,
    models: bundle.models,
    timeline: bundle.timeline,
    categories: categoriesOf(bundle),
  };
}

export async function getCollectorStatus() {  const [bundle, report, state, pending] = await Promise.all([
    readBundle(true),
    readLastReport(),
    readCollectorState(),
    readPending(),
  ]);
  const sources = (bundle.sources.sources ?? []).map((source) => {
    const entry = state.sources[source.id];
    return {
      id: source.id,
      vendor: source.vendor,
      name: source.name || source.id,
      enabled: source.enabled !== false,
      lastSuccessAt: entry?.lastSuccessAt ?? null,
      lastCheckedAt: entry?.lastCheckedAt ?? null,
      consecutiveFailures: entry?.consecutiveFailures ?? 0,
      lastError: entry?.lastError ?? null,
      health: entry?.health ?? 'ok',
      issues: entry?.issues ?? [],
    };
  });
  return {
    persistence: bundle.persistence,
    running: isCollecting(),
    updatedAt: bundle.updatedAt,
    lastRun: report
      ? {
          runId: report.runId,
          startedAt: report.startedAt,
          finishedAt: report.finishedAt,
          dryRun: report.dryRun,
          aiEnabled: report.aiEnabled,
          totals: report.totals,
          status: report.status,
          vendorFilter: report.vendorFilter,
          leaderboard: report.leaderboard,
        }
      : null,
    sources,
    pending: pending.length,
    stale: sources
      .filter((source) => source.enabled && source.lastCheckedAt && !source.lastSuccessAt)
      .map((source) => ({
        sourceId: source.id,
        vendor: source.vendor,
        lastSuccessAt: source.lastSuccessAt,
        consecutiveFailures: source.consecutiveFailures,
      })),
  };
}
