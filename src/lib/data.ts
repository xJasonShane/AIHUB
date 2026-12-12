import vendorsData from '../data/vendors.json';
import modelsData from '../data/models.json';
import timelineData from '../data/timeline.json';
import rankingsData from '../data/rankings.json';
import benchmarksData from '../data/benchmarks.json';
import type {
  Leaderboard,
  LeaderboardCategory,
  LeaderboardEntry,
  Model,
  RankedEntry,
  TimelineEvent,
  Vendor,
} from '../types';

export const vendors: Vendor[] = [...vendorsData];
export const models: Model[] = [...modelsData];
export const timeline: TimelineEvent[] = [...timelineData];

type RankingsFile = Omit<Leaderboard, 'categories'> & {
  categories: Omit<LeaderboardCategory, 'entries'>[];
};

const rankings = rankingsData as RankingsFile;
const benchmarks = benchmarksData as Record<string, LeaderboardEntry[]>;

/** 榜单定义（rankings.json）与评分数据（benchmarks.json）合并为前端使用的结构。 */
export const leaderboard: Leaderboard = {
  updatedAt: rankings.updatedAt,
  note: rankings.note,
  categories: rankings.categories.map((category) => ({
    ...category,
    entries: benchmarks[category.id] ?? [],
  })),
};

interface SiteDataPayload {
  updatedAt?: string;
  note?: string;
  vendors?: Vendor[];
  models?: Model[];
  timeline?: TimelineEvent[];
  categories?: LeaderboardCategory[];
}

const DATA_REFRESH_MS = 15_000;
const DATA_API_FALLBACK = 'https://aihub-app.traesite.cn';
let lastDataRefreshAt = 0;

function replaceArray<T>(target: T[], next: T[]): void {
  target.splice(0, target.length, ...next);
}

/**
 * SSR 部署时从 TRAE App 读取最新采集数据并原地更新，页面、组件与函数签名保持不变。
 * 静态构建模式下不会执行，继续使用 src/data 的构建期快照。
 */
export async function refreshSiteData(force = false): Promise<void> {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
  if (env.AIHUB_RUNTIME_DATA !== '1') {
    return;
  }
  if (!force && Date.now() - lastDataRefreshAt < DATA_REFRESH_MS) {
    return;
  }
  const base = (env.AIHUB_DATA_API || DATA_API_FALLBACK).replace(/\/+$/, '');
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const response = await fetch(`${base}/api/site-data`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) {
        continue;
      }
      const data = (await response.json()) as SiteDataPayload;
      if (Array.isArray(data.vendors)) {
        replaceArray(vendors, data.vendors);
      }
      if (Array.isArray(data.models)) {
        replaceArray(models, data.models);
      }
      if (Array.isArray(data.timeline)) {
        replaceArray(timeline, data.timeline);
      }
      if (Array.isArray(data.categories)) {
        replaceArray(leaderboard.categories, data.categories);
      }
      if (typeof data.updatedAt === 'string') {
        leaderboard.updatedAt = data.updatedAt;
      }
      if (typeof data.note === 'string') {
        leaderboard.note = data.note;
      }
      lastDataRefreshAt = Date.now();
      return;
    } catch {
      // 单次失败后短暂等待再试，仍失败则保留上一份数据继续渲染
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
  }
}

export function getVendor(slug: string): Vendor | undefined {
  return vendors.find((vendor) => vendor.slug === slug);
}

export function getModel(slug: string): Model | undefined {
  return models.find((model) => model.slug === slug);
}

export function getModelsByVendor(vendorSlug: string): Model[] {
  return models
    .filter((model) => model.vendor === vendorSlug)
    .sort((a, b) => b.releaseDate.localeCompare(a.releaseDate));
}

export function getTimelineByVendor(vendorSlug: string): TimelineEvent[] {
  return timeline
    .filter((event) => event.vendor === vendorSlug)
    .sort((a, b) => b.date.localeCompare(a.date));
}

export function getTimelineByModel(modelSlug: string): TimelineEvent[] {
  return timeline
    .filter((event) => event.modelSlug === modelSlug)
    .sort((a, b) => b.date.localeCompare(a.date));
}

export function sortTimeline(
  events: TimelineEvent[],
  order: 'desc' | 'asc',
): TimelineEvent[] {
  return [...events].sort((a, b) =>
    order === 'desc' ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date),
  );
}

export function getLatestReleases(limit: number): TimelineEvent[] {
  return sortTimeline(timeline, 'desc').slice(0, limit);
}

export function getCategory(id: string): LeaderboardCategory | undefined {
  return leaderboard.categories.find((category) => category.id === id);
}

/** 按分数降序排列；无可靠数据的条目不参与排名，排在末尾。 */
export function getRankedEntries(category: LeaderboardCategory): RankedEntry[] {
  const scored = category.entries
    .filter((entry) => entry.score !== null)
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const unscored = category.entries.filter((entry) => entry.score === null);

  const ranked: RankedEntry[] = scored.map((entry, index) => ({
    ...entry,
    rank: index + 1,
  }));

  return [...ranked, ...unscored.map((entry) => ({ ...entry, rank: null }))];
}

export function getTopEntries(categoryId: string, limit: number): RankedEntry[] {
  const category = getCategory(categoryId);
  if (!category) return [];
  return getRankedEntries(category).slice(0, limit);
}

export function getModelScores(modelSlug: string) {
  return leaderboard.categories
    .filter((category) => category.available)
    .map((category) => {
      const entry = getRankedEntries(category).find(
        (item) => item.modelSlug === modelSlug,
      );
      return entry ? { category, entry } : null;
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);
}

/** 榜单中的厂商名称与本地厂商 slug 的对应关系。 */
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

export interface VendorLeaderboardModel {
  model: string;
  openWeights: boolean;
  overall: number | null;
  scores: { category: string; score: number }[];
}

/** 某厂商在各榜单分类中的原始条目。 */
export function getVendorLeaderboardEntries(vendorSlug: string) {
  const names = VENDOR_LEADERBOARD_NAMES[vendorSlug] ?? [];
  return leaderboard.categories
    .filter((category) => category.available)
    .flatMap((category) =>
      category.entries
        .filter((entry) => names.includes(entry.vendor))
        .map((entry) => ({ category, entry })),
    );
}

/** 汇总某厂商在榜单中的模型与各分类得分，按综合分排序。 */
export function getVendorLeaderboardModels(vendorSlug: string): VendorLeaderboardModel[] {
  const map = new Map<string, VendorLeaderboardModel>();

  for (const { category, entry } of getVendorLeaderboardEntries(vendorSlug)) {
    if (entry.score === null) continue;
    const item = map.get(entry.model) ?? {
      model: entry.model,
      openWeights: false,
      overall: null,
      scores: [],
    };
    if (!item.scores.some((score) => score.category === category.name)) {
      item.scores.push({ category: category.name, score: entry.score });
    }
    if (category.id === 'overall') item.overall = entry.score;
    if (entry.openWeights) item.openWeights = true;
    map.set(entry.model, item);
  }

  return [...map.values()].sort(
    (a, b) =>
      (b.overall ?? -1) - (a.overall ?? -1) ||
      Math.max(...b.scores.map((score) => score.score)) -
        Math.max(...a.scores.map((score) => score.score)),
  );
}

/** 某厂商在综合榜中的最佳条目。 */
export function getVendorLeaderboardBest(
  vendorSlug: string,
): { model: string; score: number; rank: number | null } | null {
  const overall = getCategory('overall');
  if (!overall) return null;
  const names = VENDOR_LEADERBOARD_NAMES[vendorSlug] ?? [];
  const best = getRankedEntries(overall).find(
    (entry) => names.includes(entry.vendor) && entry.score !== null,
  );
  return best ? { model: best.model, score: best.score as number, rank: best.rank } : null;
}

export function formatDate(date: string): string {
  const [year, month, day] = date.split('-');
  return `${year} 年 ${Number(month)} 月 ${Number(day)} 日`;
}

export function formatScore(score: number | null, unit: string): string {
  if (score === null) return '暂无可靠数据';
  return unit === '%' ? `${score}%` : `${score}`;
}
