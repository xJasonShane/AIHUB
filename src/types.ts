export type ModelCategory =
  | '文本'
  | '推理'
  | '编程'
  | '图像'
  | '视频'
  | '语音'
  | '音频'
  | '多模态';

export type ReleaseType = '正式发布' | '预览版' | '重大更新' | '开放权重' | 'API 上线';

export interface Vendor {
  slug: string;
  name: string;
  region: string;
  founded: string;
  website: string;
  modelsPage: string;
  summary: string;
  highlights: string[];
  sourceName: string;
  sourceUrl: string;
}

export interface Model {
  slug: string;
  name: string;
  vendor: string;
  releaseDate: string;
  summary: string;
  highlights: string[];
  specs?: Record<string, string>;
  specsSource?: string;
  officialUrl: string;
  sourceName: string;
  series?: string;
  category?: ModelCategory;
  releaseType?: ReleaseType;
  openWeights?: boolean;
}

export interface TimelineEvent {
  id: string;
  name: string;
  vendor: string;
  date: string;
  summary: string;
  sourceName: string;
  sourceUrl: string;
  modelSlug?: string;
  type?: ReleaseType;
}

export interface LeaderboardEntry {
  model: string;
  vendor: string;
  variant?: string;
  score: number | null;
  ci?: string;
  openWeights?: boolean;
  modelSlug?: string;
  note?: string;
}

export interface LeaderboardCategory {
  id: string;
  name: string;
  metric: string;
  unit: string;
  available: boolean;
  sourceName: string;
  sourceUrl: string;
  snapshotDate: string;
  note: string;
  entries: LeaderboardEntry[];
}

export interface Leaderboard {
  updatedAt: string;
  note: string;
  categories: LeaderboardCategory[];
}

export interface RankedEntry extends LeaderboardEntry {
  rank: number | null;
}

export interface WorkshopCategory {
  id: string;
  name: string;
  summary?: string;
}

export interface WorkshopItem {
  id: string;
  name: string;
  url: string;
  category: string;
  summary?: string;
  tags?: string[];
  logo?: string;
}

export interface Workshop {
  updatedAt: string;
  note: string;
  categories: WorkshopCategory[];
  items: WorkshopItem[];
}
