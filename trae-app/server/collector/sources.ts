/** 信息源发现：RSS/Atom、Sitemap、新闻/更新日志页面、GitHub、Hugging Face。 */

import type { SourcesFile } from '../../shared/types.js';
import { isArtifactName, looksLikeModelTitle } from './filters.js';
import { FetchError, HttpClient } from './http.js';
import type { CollectorSettings } from './settings.js';
import type { DiscoveredItem, Source } from './types.js';
import {
  cleanText,
  cutoffIso,
  hostAllowed,
  normalizeUrl,
  parseDate,
} from './utils.js';

/** 非生成式 pipeline 任务：向量、重排、分类、时序等，不属于大模型发布 */
const NON_GENERATIVE_TAGS = new Set([
  'feature-extraction',
  'image-feature-extraction',
  'sentence-similarity',
  'reranking',
  'text-classification',
  'token-classification',
  'zero-shot-classification',
  'image-classification',
  'video-classification',
  'object-detection',
  'image-segmentation',
  'depth-estimation',
  'keypoint-detection',
  'mask-generation',
  'time-series-forecasting',
  'tabular-classification',
  'tabular-regression',
  'graph-ml',
  'reinforcement-learning',
  'audio-classification',
  'voice-activity-detection',
  'robotics',
]);

const RELEASE_KEYWORDS =
  /(发布|推出|上线|开源|开放权重|开放|正式|亮相|登场|announce|introduc|launch|releas|unveil|debut|open[- ]?weights?|now available|general availability|\bGA\b)/i;

const BLACKLIST =
  /(招聘|hiring|webinar|直播|回放|课程|报名|定价|价格|discount|政策|合规|赞助|合作|伙伴|活动|竞赛|比赛|award|recap|回顾|年报|财报|讲座|峰会|大会日程|newsletter)/i;

const NON_MODEL_TITLE =
  /(for (chile|japan|europe|india|korea|australia|canada|mexico|brazil|uk|us|education|government|nonprofits?|startups?|students|teachers|law|legal|healthcare|finance|banking|enterprise|business|developers|teams)|partnership|partner with|customer stor|case study|initiative|accelerator|grant program|funding|alliance|function calling|tool (retrieval|use|calling)|context caching|\bsdk\b|\blibrary\b|\bplugin\b|\bintegration\b|客户案例|合作伙伴|战略合作|联合发布|计划启动|公益|教育计划)/i;

const MODEL_PAGE_INDICATORS =
  /(模型|权重|参数|上下文|推理|训练|model|weights|parameters|context window|llm|language model|multimodal|checkpoint|token)/i;

export const DEFAULT_PATH_PATTERNS = [
  '/blog/',
  '/news/',
  '/news-updates/',
  '/changelog/',
  '/release-notes/',
  '/research/',
  '/updates/',
  '/index/',
  '/article/',
  '/post/',
];

export function loadSources(file: SourcesFile): Source[] {
  const defaults = file.defaults ?? {};
  return (file.sources ?? []).map((raw) => ({
    id: raw.id,
    vendor: raw.vendor,
    name: raw.name || raw.id,
    url: raw.url,
    type: raw.type,
    intervalHours: Number(raw.intervalHours ?? defaults.intervalHours ?? 6),
    enabled: raw.enabled !== false,
    allowedHosts: raw.allowedHosts ?? [],
    pathPatterns: raw.pathPatterns ?? DEFAULT_PATH_PATTERNS,
    repos: raw.repos ?? [],
    org: raw.org ?? null,
    notes: raw.notes ?? '',
  }));
}

function decodeEntities(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

export function stripTags(html: string): string {
  return cleanText(html.replace(/<[^>]+>/g, ' '));
}

function tagText(block: string, names: string[]): string {
  for (const name of names) {
    const match = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
    if (match) {
      return cleanText(decodeEntities(match[1]).replace(/^<!\[CDATA\[|\]\]>$/g, ''));
    }
  }
  return '';
}

export function parseFeed(text: string): Array<{ url: string; title: string; date: string; summary: string }> {
  const items: Array<{ url: string; title: string; date: string; summary: string }> = [];
  const blocks = text.match(/<(item|entry)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi) ?? [];
  for (const block of blocks) {
    const linkMatch =
      block.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*>/i) ??
      block.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i);
    const url = linkMatch ? decodeEntities(linkMatch[1]).trim() : '';
    if (!url) {
      continue;
    }
    const date = tagText(block, ['pubDate', 'published', 'updated', 'dc:date', 'date']);
    const summary = tagText(block, ['description', 'summary', 'content:encoded', 'content']);
    items.push({
      url,
      title: tagText(block, ['title']),
      date,
      summary: cleanText(stripTags(summary), 800),
    });
  }
  return items;
}

export function parseSitemap(text: string): Array<{ url: string; lastmod: string }> {
  const entries: Array<{ url: string; lastmod: string }> = [];
  const blocks = text.match(/<url(?:\s[^>]*)?>[\s\S]*?<\/url>/gi) ?? [];
  for (const block of blocks) {
    const loc = tagText(block, ['loc']);
    if (loc) {
      entries.push({ url: loc, lastmod: tagText(block, ['lastmod']) });
    }
  }
  return entries;
}

export function extractLinks(html: string, baseUrl: string): string[] {
  const links: string[] = [];
  const pattern = /<a\b[^>]*href=["']([^"']+)["']/gi;
  let match = pattern.exec(html);
  while (match) {
    try {
      const url = new URL(match[1], baseUrl);
      url.hash = '';
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        links.push(url.toString());
      }
    } catch {
      // 忽略无法解析的链接
    }
    match = pattern.exec(html);
  }
  return links;
}

export function isReleaseCandidate(title: string, summary: string | null, hints: Set<string>): boolean {
  const text = `${title} ${summary ?? ''}`;
  if (!title.trim()) {
    return false;
  }
  if (BLACKLIST.test(text) || NON_MODEL_TITLE.test(title)) {
    return false;
  }
  // 标题本身以「模型名: 副标题」形式给出时（例如「DeepSeek-V4.1-Flash-1214: More
  // Autonomy, Less Effort」），即使没有发布动词也按发布公告处理。
  if (looksLikeModelTitle(title)) {
    return true;
  }
  if (!RELEASE_KEYWORDS.test(text)) {
    return false;
  }
  if (/\d/.test(title)) {
    return true;
  }
  const lowered = title.toLowerCase();
  return [...hints].some((hint) => hint.length >= 3 && lowered.includes(hint));
}

export function hasModelIndicator(text: string): boolean {
  return MODEL_PAGE_INDICATORS.test(text || '');
}

function pathMatches(url: string, patterns: string[]): boolean {
  if (patterns.length === 0) {
    return true;
  }
  let path = '';
  try {
    path = new URL(url).pathname.toLowerCase();
  } catch {
    return false;
  }
  return patterns.some((pattern) => path.includes(pattern.toLowerCase()));
}

async function discoverFeed(
  client: HttpClient,
  source: Source,
  _settings: CollectorSettings,
): Promise<DiscoveredItem[]> {
  const response = await client.get(source.url, 'application/rss+xml, application/xml, text/xml, */*');
  return parseFeed(response.text).map((entry) => ({
    sourceId: source.id,
    vendor: source.vendor,
    url: entry.url,
    title: entry.title,
    publishedAt: parseDate(entry.date),
    summary: entry.summary || null,
    origin: 'rss',
  }));
}

async function discoverSitemap(
  client: HttpClient,
  source: Source,
  settings: CollectorSettings,
): Promise<DiscoveredItem[]> {
  const response = await client.get(source.url, 'application/xml, text/xml, */*');
  const cutoff = cutoffIso(settings.lookbackDays);
  const entries = parseSitemap(response.text)
    .filter((entry) => (parseDate(entry.lastmod) ?? '') >= cutoff)
    .filter((entry) => pathMatches(entry.url, source.pathPatterns))
    .sort((a, b) => (b.lastmod || '').localeCompare(a.lastmod || ''));
  return entries.map((entry) => ({
    sourceId: source.id,
    vendor: source.vendor,
    url: entry.url,
    title: '',
    publishedAt: parseDate(entry.lastmod),
    summary: null,
    origin: 'sitemap',
  }));
}

async function discoverHtml(
  client: HttpClient,
  source: Source,
  settings: CollectorSettings,
): Promise<DiscoveredItem[]> {
  const response = await client.get(source.url, 'text/html,*/*');
  const seen = new Set<string>();
  const links: string[] = [];
  for (const url of extractLinks(response.text, response.url)) {
    if (!hostAllowed(url, source.allowedHosts)) {
      continue;
    }
    if (!pathMatches(url, source.pathPatterns)) {
      continue;
    }
    const key = normalizeUrl(url);
    if (!key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    links.push(url);
    if (links.length >= settings.maxItemsPerSource * 3) {
      break;
    }
  }
  return links.map((url) => ({
    sourceId: source.id,
    vendor: source.vendor,
    url,
    title: '',
    publishedAt: null,
    summary: null,
    origin: source.type,
  }));
}

interface GithubRepo {
  created_at?: string;
  html_url?: string;
  full_name?: string;
  description?: string | null;
}

interface GithubRelease {
  html_url?: string;
  name?: string | null;
  tag_name?: string;
  published_at?: string;
  body?: string | null;
}

async function discoverGithub(
  client: HttpClient,
  source: Source,
  settings: CollectorSettings,
): Promise<DiscoveredItem[]> {
  const items: DiscoveredItem[] = [];
  const cutoff = cutoffIso(settings.lookbackDays);
  const headers = settings.githubToken
    ? { Authorization: `Bearer ${settings.githubToken}` }
    : undefined;

  if (source.repos.length === 0 && source.org) {
    const repos = await client.getJson<GithubRepo[]>(
      `https://api.github.com/orgs/${source.org}/repos?sort=created&direction=desc&per_page=10`,
      headers,
    );
    for (const repo of Array.isArray(repos) ? repos : []) {
      const created = parseDate(repo.created_at);
      if (!created || created < cutoff || !repo.html_url) {
        continue;
      }
      items.push({
        sourceId: source.id,
        vendor: source.vendor,
        url: repo.html_url,
        title: `${repo.full_name ?? ''}: ${repo.description ?? ''}`.trim(),
        publishedAt: created,
        summary: cleanText(repo.description ?? '', 300) || null,
        origin: 'github-repo',
      });
    }
  }

  for (const repo of source.repos) {
    const releases = await client.getJson<GithubRelease[]>(
      `https://api.github.com/repos/${repo}/releases?per_page=10`,
      headers,
    );
    for (const release of Array.isArray(releases) ? releases : []) {
      if (!release.html_url) {
        continue;
      }
      items.push({
        sourceId: source.id,
        vendor: source.vendor,
        url: release.html_url,
        title: release.name || release.tag_name || '',
        publishedAt: parseDate(release.published_at),
        summary: cleanText(release.body ?? '', 500) || null,
        origin: 'github-release',
      });
    }
  }
  return items.filter((item) => item.url);
}

interface HuggingFaceModel {
  id?: string;
  modelId?: string;
  createdAt?: string;
  pipeline_tag?: string;
}

async function discoverHuggingface(
  client: HttpClient,
  source: Source,
  _settings: CollectorSettings,
): Promise<DiscoveredItem[]> {
  let org = source.org;
  if (!org) {
    try {
      org = new URL(source.url).pathname.replace(/^\/+|\/+$/g, '').split('/')[0];
    } catch {
      org = '';
    }
  }
  const data = await client.getJson<HuggingFaceModel[]>(
    `https://huggingface.co/api/models?author=${encodeURIComponent(org ?? '')}&sort=createdAt&direction=-1&limit=30`,
  );
  const items: DiscoveredItem[] = [];
  for (const model of Array.isArray(data) ? data : []) {
    const modelId = model.id ?? model.modelId;
    if (!modelId) {
      continue;
    }
    // 向量、重排、分类、时序等非生成式任务不算大模型
    if (NON_GENERATIVE_TAGS.has((model.pipeline_tag ?? '').toLowerCase())) {
      continue;
    }
    const name = modelId.split('/').pop() ?? modelId;
    if (isArtifactName(name)) {
      continue;
    }
    items.push({
      sourceId: source.id,
      vendor: source.vendor,
      url: `https://huggingface.co/${modelId}`,
      title: name,
      publishedAt: parseDate(model.createdAt),
      summary: null,
      origin: 'huggingface',
    });
  }
  return items;
}

async function discoverApi(
  client: HttpClient,
  source: Source,
  settings: CollectorSettings,
): Promise<DiscoveredItem[]> {
  let data: unknown;
  try {
    data = await client.getJson<unknown>(source.url);
  } catch (error) {
    if (error instanceof FetchError) {
      return discoverHtml(client, source, settings);
    }
    throw error;
  }
  if (!Array.isArray(data)) {
    return [];
  }
  const items: DiscoveredItem[] = [];
  for (const entry of data) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const url = String(record.url ?? record.link ?? record.html_url ?? '');
    const title = String(record.title ?? record.name ?? '');
    if (!url || !title) {
      continue;
    }
    items.push({
      sourceId: source.id,
      vendor: source.vendor,
      url,
      title,
      publishedAt: parseDate(
        record.date ?? record.published_at ?? record.created_at ?? record.publishedAt,
      ),
      summary: cleanText(String(record.summary ?? record.description ?? ''), 300) || null,
      origin: 'api',
    });
  }
  return items;
}

const HANDLERS: Record<
  string,
  (client: HttpClient, source: Source, settings: CollectorSettings) => Promise<DiscoveredItem[]>
> = {
  rss: discoverFeed,
  sitemap: discoverSitemap,
  news: discoverHtml,
  changelog: discoverHtml,
  github: discoverGithub,
  huggingface: discoverHuggingface,
  api: discoverApi,
};

export async function discover(
  client: HttpClient,
  source: Source,
  settings: CollectorSettings,
  hints: Set<string>,
): Promise<DiscoveredItem[]> {
  const handler = HANDLERS[source.type];
  if (!handler) {
    throw new FetchError(`未知来源类型: ${source.type}`);
  }
  const rawItems = await handler(client, source, settings);
  const cutoff = cutoffIso(settings.lookbackDays);
  const items: DiscoveredItem[] = [];
  const seen = new Set<string>();
  for (const item of rawItems) {
    if (item.publishedAt && item.publishedAt < cutoff) {
      continue;
    }
    const key = normalizeUrl(item.url);
    if (!key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    if (
      item.title &&
      item.origin !== 'huggingface' &&
      item.origin !== 'github-repo' &&
      !isReleaseCandidate(item.title, item.summary, hints)
    ) {
      continue;
    }
    items.push(item);
    if (items.length >= settings.maxItemsPerSource * 2) {
      break;
    }
  }
  return items;
}
