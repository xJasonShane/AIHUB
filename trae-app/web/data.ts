import type {
  LeaderboardCategory,
  LeaderboardEntry,
  Model,
  RankedEntry,
  TimelineEvent,
  Vendor,
} from '../shared/types.js';

export interface SiteDataPayload {
  updatedAt?: string;
  note?: string;
  vendors?: Vendor[];
  models?: Model[];
  timeline?: TimelineEvent[];
  categories?: LeaderboardCategory[];
}

export interface SiteData {
  updatedAt: string;
  note: string;
  vendors: Vendor[];
  models: Model[];
  timeline: TimelineEvent[];
  categories: LeaderboardCategory[];
}

const EMPTY: SiteData = {
  updatedAt: '',
  note: '',
  vendors: [],
  models: [],
  timeline: [],
  categories: [],
};

let site: SiteData = EMPTY;

export function setSiteData(payload: SiteDataPayload): SiteData {
  site = {
    updatedAt: typeof payload.updatedAt === 'string' ? payload.updatedAt : '',
    note: typeof payload.note === 'string' ? payload.note : '',
    vendors: Array.isArray(payload.vendors) ? payload.vendors : [],
    models: Array.isArray(payload.models) ? payload.models : [],
    timeline: Array.isArray(payload.timeline) ? payload.timeline : [],
    categories: Array.isArray(payload.categories) ? payload.categories : [],
  };
  return site;
}

export function getSite(): SiteData {
  return site;
}

export function getVendor(slug: string): Vendor | undefined {
  return site.vendors.find((vendor) => vendor.slug === slug);
}

export function getModel(slug: string): Model | undefined {
  return site.models.find((model) => model.slug === slug);
}

export function getModelsByVendor(vendorSlug: string): Model[] {
  return site.models
    .filter((model) => model.vendor === vendorSlug)
    .sort((a, b) => b.releaseDate.localeCompare(a.releaseDate));
}

export function getTimelineByVendor(vendorSlug: string): TimelineEvent[] {
  return site.timeline
    .filter((event) => event.vendor === vendorSlug)
    .sort((a, b) => b.date.localeCompare(a.date));
}

export function getTimelineByModel(modelSlug: string): TimelineEvent[] {
  return site.timeline
    .filter((event) => event.modelSlug === modelSlug)
    .sort((a, b) => b.date.localeCompare(a.date));
}

export function sortTimeline(events: TimelineEvent[], order: 'desc' | 'asc'): TimelineEvent[] {
  return [...events].sort((a, b) =>
    order === 'desc' ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date),
  );
}

export function getLatestReleases(limit: number): TimelineEvent[] {
  return sortTimeline(site.timeline, 'desc').slice(0, limit);
}

export function getCategory(id: string): LeaderboardCategory | undefined {
  return site.categories.find((category) => category.id === id);
}

/** 按分数降序排列；无可靠数据的条目不参与排名，排在末尾。 */
export function getRankedEntries(category: LeaderboardCategory): RankedEntry[] {
  const scored = category.entries
    .filter((entry) => entry.score !== null)
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
    .map((entry, index) => ({ ...entry, rank: index + 1 }));
  const unscored = category.entries
    .filter((entry) => entry.score === null)
    .map((entry) => ({ ...entry, rank: null }));
  return [...scored, ...unscored];
}

export function getTopEntries(categoryId: string, limit: number): RankedEntry[] {
  const category = getCategory(categoryId);
  if (!category) return [];
  return getRankedEntries(category).slice(0, limit);
}

export function getModelScores(modelSlug: string) {
  return site.categories
    .filter((category) => category.available)
    .map((category) => {
      const entry = getRankedEntries(category).find((item) => item.modelSlug === modelSlug);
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
  return site.categories
    .filter((category) => category.available)
    .flatMap((category) =>
      category.entries
        .filter((entry: LeaderboardEntry) => names.includes(entry.vendor))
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
