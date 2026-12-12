/** 采集流程内部类型：与原有 Python 采集器的数据结构保持一致。 */

export interface Source {
  id: string;
  vendor: string;
  name: string;
  url: string;
  type: string;
  intervalHours: number;
  enabled: boolean;
  allowedHosts: string[];
  pathPatterns: string[];
  repos: string[];
  org: string | null;
  notes: string;
}

export interface DiscoveredItem {
  sourceId: string;
  vendor: string;
  url: string;
  title: string;
  publishedAt: string | null;
  summary: string | null;
  origin: string;
}

export interface PageInfo {
  url: string;
  title: string;
  description: string;
  publishedAt: string | null;
  text: string;
}

export interface Candidate {
  vendor: string;
  sourceId: string;
  url: string;
  officialTitle: string;
  sourceName: string;
  modelName: string | null;
  series: string | null;
  releaseDate: string | null;
  releaseType: string | null;
  category: string | null;
  summary: string;
  highlights: string[];
  specs: Record<string, string>;
  specsSource: string | null;
  dateSource: string;
  extractedBy: string;
}

export interface Change {
  dataset: 'models' | 'timeline';
  action: 'added' | 'updated';
  key: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown>;
}

export const CATEGORIES = ['文本', '推理', '编程', '图像', '视频', '语音', '音频', '多模态'];
export const RELEASE_TYPES = ['正式发布', '预览版', '重大更新', '开放权重', 'API 上线'];
