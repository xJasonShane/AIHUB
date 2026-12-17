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
  /** 面向读者展示的中文标题（保留模型名/版本号原文） */
  name: string;
  /** 官方原始标题（英文来源保留，用于溯源与去重） */
  originalTitle?: string;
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

export interface LeaderboardFile {
  updatedAt: string;
  note: string;
  categories: Array<Omit<LeaderboardCategory, 'entries'>>;
}

export interface RankedEntry extends LeaderboardEntry {
  rank: number | null;
}

export interface SourceConfig {
  id: string;
  vendor: string;
  name: string;
  url: string;
  type: string;
  intervalHours?: number;
  enabled?: boolean;
  allowedHosts?: string[];
  pathPatterns?: string[];
  repos?: string[];
  org?: string;
  notes?: string;
  tier?: string;
  allowUrlPrefixes?: string[];
  denyUrlPrefixes?: string[];
  allowCategories?: string[];
  denyCategories?: string[];
  ingestNoiseFilter?: {
    dropMarkersTitleOnly?: string[];
    dropMarkers?: string[];
    keepIfMatches?: string[];
  };
  publishedAfter?: string;
  backfill?: { limit?: number; months?: number };
}

export interface SourcesFile {
  defaults?: { intervalHours?: number };
  sources: SourceConfig[];
}
