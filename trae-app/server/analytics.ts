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
import { workshop } from '../shared/workshop.js';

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
  const vendor = bundle.vendors.find((item) => item.slug === slug);
  if (!vendor) {
    return null;
  }
  return {
    vendor,
    models: bundle.models
      .filter((model) => model.vendor === slug)
      .sort((a, b) => b.releaseDate.localeCompare(a.releaseDate)),
    events: bundle.timeline
      .filter((event) => event.vendor === slug)
      .sort((a, b) => b.date.localeCompare(a.date)),
    leaderboard: vendorLeaderboardModels(bundle, slug),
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
  let models = bundle.models;
  if (options.vendor) {
    models = models.filter((model) => model.vendor === options.vendor);
  }
  if (options.category) {
    models = models.filter((model) => model.category === options.category);
  }
  if (query) {
    models = models.filter((model) =>
      `${model.name} ${model.vendor} ${model.series ?? ''} ${model.summary}`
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
  const model = bundle.models.find((item) => item.slug === slug);
  if (!model) {
    return null;
  }
  const categories = categoriesOf(bundle);
  const scores = categories
    .filter((category) => category.available)
    .map((category) => {
      const entry = rankedEntries(category).find((item) => item.modelSlug === slug);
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
      .filter((event) => event.modelSlug === slug || event.name === model.name)
      .sort((a, b) => b.date.localeCompare(a.date)),
    scores,
  };
}

export async function getTimeline(options: { vendor?: string; year?: string; limit?: number }) {
  const bundle = await readBundle();
  const vendorNames = new Map(bundle.vendors.map((vendor) => [vendor.slug, vendor.name]));
  const modelNames = new Map(bundle.models.map((model) => [model.slug, model.name]));
  let events = bundle.timeline;
  if (options.vendor) {
    events = events.filter((event) => event.vendor === options.vendor);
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
  const categories = categoriesOf(bundle)
    .filter((category) => !categoryId || category.id === categoryId)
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
  for (const slug of requested) {
    const model = bundle.models.find((item) => item.slug === slug);
    if (!model) {
      missing.push(slug);
      continue;
    }
    const scores = categories
      .map((category) => {
        const entry = rankedEntries(category).find((item) => item.modelSlug === slug);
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

export function listWorkshop(options: { category?: string; query?: string }) {
  const category = (options.category ?? '').trim();
  const query = (options.query ?? '').trim().toLowerCase();
  const categoryNames = new Map(workshop.categories.map((item) => [item.id, item.name]));
  const items = workshop.items.filter((item) => {
    if (category && item.category !== category) {
      return false;
    }
    if (!query) {
      return true;
    }
    return `${item.name} ${item.url} ${item.summary ?? ''} ${(item.tags ?? []).join(' ')} ${categoryNames.get(item.category) ?? item.category}`
      .toLowerCase()
      .includes(query);
  });
  return {
    updatedAt: workshop.updatedAt,
    note: workshop.note,
    categories: workshop.categories.map((item) => ({
      ...item,
      itemCount: workshop.items.filter((entry) => entry.category === item.id).length,
    })),
    total: items.length,
    items: items.map((item) => ({
      ...item,
      categoryName: categoryNames.get(item.category) ?? item.category,
    })),
  };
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
