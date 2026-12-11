import vendorsData from '../data/vendors.json';
import modelsData from '../data/models.json';
import timelineData from '../data/timeline.json';
import leaderboardData from '../data/leaderboard.json';
import type {
  Leaderboard,
  LeaderboardCategory,
  Model,
  RankedEntry,
  TimelineEvent,
  Vendor,
} from '../types';

export const vendors = vendorsData as Vendor[];
export const models = modelsData as Model[];
export const timeline = timelineData as TimelineEvent[];
export const leaderboard = leaderboardData as Leaderboard;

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

export function formatDate(date: string): string {
  const [year, month, day] = date.split('-');
  return `${year} 年 ${Number(month)} 月 ${Number(day)} 日`;
}

export function formatScore(score: number | null, unit: string): string {
  if (score === null) return '暂无可靠数据';
  return unit === '%' ? `${score}%` : `${score}`;
}
