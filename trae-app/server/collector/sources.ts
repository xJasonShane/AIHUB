/** 信息源发现：RSS/Atom、Sitemap、新闻/更新日志页面、GitHub、Hugging Face。 */

import type { SourcesFile } from '../../shared/types.js';
import { isArtifactName, isModelRepo, looksLikeModelTitle } from './filters.js';
import { FetchError, HttpClient } from './http.js';
import type { CollectorSettings } from './settings.js';
import type { DiscoveryOutcome, DiscoveredItem, Source } from './types.js';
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
  /(招聘|hiring|careers?|jobs?|webinar|直播|回放|课程|报名|定价|价格|pricing|discount|coupon|促销|优惠|免费试用|free trial|政策|合规|赞助|sponsor|合作|伙伴|活动|会议|峰会|summit|conference|meetup|hackathon|竞赛|比赛|award|recap|回顾|年报|财报|讲座|大会日程|newsletter|podcast|播客|roadshow|training|certification|培训|认证|问卷|抽奖|招生)/i;

const NON_MODEL_TITLE =
  /(for (chile|japan|europe|india|korea|australia|canada|mexico|brazil|uk|us|education|government|nonprofits?|startups?|students|teachers|law|legal|healthcare|finance|banking|enterprise|business|developers|teams)|partnership|partner with|customer stor|case study|initiative|accelerator|grant program|funding|alliance|function calling|tool (retrieval|use|calling)|context caching|\bsdk\b|\blibrary\b|\bplugin\b|\bintegration\b|客户案例|合作伙伴|战略合作|联合发布|计划启动|公益|教育计划)/i;

/** 明显不是「模型发布」的标题：教程、案例、商业动作、文档 / 安全公告等 */
const NON_RELEASE_TITLE =
  /(\bhow to\b|\bhow i\b|\bhow we\b|\btutorial\b|\bstep[- ]by[- ]step\b|\bgetting started\b|\bquickstart\b|\bbest practices?\b|\bguide to\b|\bwalkthrough\b|\bcase study\b|\bcustomer stor|\btestimonial\b|\bsuccess story\b|\bpartnership\b|\bpartner with\b|\bacquir(?:e|es|ed|ing)\b|\bacquisition\b|\bfunding\b|\bvaluation\b|\bipo\b|\blayoff\b|\bappoints?\b|\bterms of service\b|\bprivacy policy\b|\bsecurity advisory\b|\bcve-\d|教程|使用指南|实操|入门|怎么用|如何用|手把手|最佳实践|案例|客户故事|合作伙伴|战略合作|联合发布|计划启动|公益|教育计划|融资|估值|收购|并购|上市|招聘|加入我们|活动|直播|报名|课程|优惠|促销|价格调整|计费|公告解读|论文解读)/i;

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

const COMMON_KEYS = new Set([
  'id', 'vendor', 'name', 'url', 'type', 'intervalHours', 'enabled', 'allowedHosts', 'notes',
  'tier', 'allowUrlPrefixes', 'denyUrlPrefixes', 'ingestNoiseFilter', 'publishedAfter', 'backfill',
]);
const SOURCE_TYPE_KEYS: Record<string, Set<string>> = {
  rss: new Set([...COMMON_KEYS, 'allowCategories', 'denyCategories']),
  sitemap: new Set([...COMMON_KEYS, 'pathPatterns']),
  news: new Set([...COMMON_KEYS, 'pathPatterns']),
  changelog: new Set([...COMMON_KEYS, 'pathPatterns']),
  api: new Set([...COMMON_KEYS, 'pathPatterns']),
  github: new Set([...COMMON_KEYS, 'repos', 'org']),
  huggingface: new Set([...COMMON_KEYS, 'org']),
};
const NOISE_FILTER_KEYS = new Set(['dropMarkersTitleOnly', 'dropMarkers', 'keepIfMatches']);
const BACKFILL_KEYS = new Set(['limit', 'months']);
const PUBLISHED_AFTER_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string' && item.trim().length > 0);
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

/** 校验单个信源配置；返回错误列表（空数组表示有效）。 */
export function validateSourceRaw(raw: Record<string, unknown>): string[] {
  const errors: string[] = [];
  const sourceType = typeof raw.type === 'string' ? raw.type : '';
  const allowed = SOURCE_TYPE_KEYS[sourceType];
  if (!allowed) {
    return [`未知来源类型: ${sourceType || '空'}`];
  }
  const unknown = Object.keys(raw).filter((key) => !allowed.has(key)).sort();
  if (unknown.length > 0) {
    errors.push(`不支持的配置项: ${unknown.join(', ')}`);
  }
  for (const key of ['allowUrlPrefixes', 'denyUrlPrefixes', 'allowCategories', 'denyCategories', 'allowedHosts', 'pathPatterns']) {
    if (key in raw && !isStringList(raw[key])) {
      errors.push(`${key} 必须是字符串数组`);
    }
  }
  if ('enabled' in raw && typeof raw.enabled !== 'boolean') {
    errors.push('enabled 必须是布尔值');
  }
  if ('intervalHours' in raw && (typeof raw.intervalHours !== 'number' || raw.intervalHours <= 0)) {
    errors.push('intervalHours 必须是正数');
  }
  if ('tier' in raw && (typeof raw.tier !== 'string' || raw.tier.trim().length === 0)) {
    errors.push('tier 必须是非空字符串');
  }
  const noise = raw.ingestNoiseFilter;
  if (noise !== undefined) {
    if (!noise || typeof noise !== 'object' || Array.isArray(noise)) {
      errors.push('ingestNoiseFilter 必须是对象');
    } else {
      const record = noise as Record<string, unknown>;
      const bad = Object.keys(record).filter((key) => !NOISE_FILTER_KEYS.has(key)).sort();
      if (bad.length > 0) {
        errors.push(`ingestNoiseFilter 不支持的配置项: ${bad.join(', ')}`);
      }
      for (const key of NOISE_FILTER_KEYS) {
        if (key in record && !isStringList(record[key])) {
          errors.push(`ingestNoiseFilter.${key} 必须是字符串数组`);
        }
      }
    }
  }
  const publishedAfter = raw.publishedAfter;
  if (publishedAfter !== undefined) {
    if (typeof publishedAfter !== 'string' || !PUBLISHED_AFTER_RE.test(publishedAfter) || Number.isNaN(Date.parse(publishedAfter))) {
      errors.push('publishedAfter 必须是完整的 UTC 时间（例如 2026-10-01T00:00:00Z）');
    }
  }
  const backfill = raw.backfill;
  if (backfill !== undefined) {
    if (!backfill || typeof backfill !== 'object' || Array.isArray(backfill)) {
      errors.push('backfill 必须是对象');
    } else {
      const record = backfill as Record<string, unknown>;
      const bad = Object.keys(record).filter((key) => !BACKFILL_KEYS.has(key)).sort();
      if (bad.length > 0) {
        errors.push(`backfill 不支持的配置项: ${bad.join(', ')}`);
      }
      for (const key of BACKFILL_KEYS) {
        if (key in record && !isPositiveInt(record[key])) {
          errors.push(`backfill.${key} 必须是正整数`);
        }
      }
    }
  }
  return errors;
}

export function loadSources(file: SourcesFile): Source[] {
  const defaults = file.defaults ?? {};
  return (file.sources ?? []).map((raw) => {
    const record = raw as unknown as Record<string, unknown>;
    const noiseRaw = raw.ingestNoiseFilter;
    const noise: Source['ingestNoiseFilter'] = {};
    if (noiseRaw && typeof noiseRaw === 'object') {
      if (isStringList(noiseRaw.dropMarkersTitleOnly)) noise.dropMarkersTitleOnly = noiseRaw.dropMarkersTitleOnly;
      if (isStringList(noiseRaw.dropMarkers)) noise.dropMarkers = noiseRaw.dropMarkers;
      if (isStringList(noiseRaw.keepIfMatches)) noise.keepIfMatches = noiseRaw.keepIfMatches;
    }
    const backfill = raw.backfill;
    return {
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
      tier: raw.tier ?? 'T1',
      allowUrlPrefixes: raw.allowUrlPrefixes ?? [],
      denyUrlPrefixes: raw.denyUrlPrefixes ?? [],
      allowCategories: raw.allowCategories ?? [],
      denyCategories: raw.denyCategories ?? [],
      ingestNoiseFilter: noise,
      publishedAfter: raw.publishedAfter ?? null,
      backfillLimit: backfill && isPositiveInt(backfill.limit) ? backfill.limit : null,
      backfillMonths: backfill && isPositiveInt(backfill.months) ? backfill.months : null,
      configErrors: validateSourceRaw(record),
    };
  });
}

// ---------- 列表级准入过滤 ----------

/** deny 优先；allow 非空时只放行指定前缀。 */
export function matchesPrefixes(url: string, allow: string[], deny: string[]): boolean {
  if (deny.some((prefix) => url.startsWith(prefix))) {
    return false;
  }
  if (allow.length > 0 && !allow.some((prefix) => url.startsWith(prefix))) {
    return false;
  }
  return true;
}

/** 返回 'category' / 'noise' / null：信源级分类与噪声词过滤（大小写不敏感）。 */
export function noiseFilterReason(
  source: Source,
  title: string,
  excerpt = '',
  categories: string[] = [],
): 'category' | 'noise' | null {
  const cats = categories.map((item) => item.toLowerCase());
  if (source.denyCategories.some((item) => cats.includes(item.toLowerCase()))) {
    return 'category';
  }
  if (source.allowCategories.length > 0 && !source.allowCategories.some((item) => cats.includes(item.toLowerCase()))) {
    return 'category';
  }
  const noise = source.ingestNoiseFilter;
  const has = (text: string, words: string[] | undefined): boolean =>
    (words ?? []).some((word) => text.includes(word.toLowerCase()));
  const titleText = (title || '').toLowerCase();
  const haystack = `${titleText}\n${(excerpt || '').toLowerCase()}`;
  if (has(haystack, noise.keepIfMatches)) {
    return null;
  }
  if (has(titleText, noise.dropMarkersTitleOnly) || has(haystack, noise.dropMarkers)) {
    return 'noise';
  }
  return null;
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

export function parseFeed(
  text: string,
): Array<{ url: string; title: string; date: string; summary: string; categories: string[] }> {
  const items: Array<{ url: string; title: string; date: string; summary: string; categories: string[] }> = [];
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
    const categories: string[] = [];
    const categoryPattern = /<category\b([^>]*)>([\s\S]*?)<\/category>|<category\b([^>]*)\/?>/gi;
    let categoryMatch = categoryPattern.exec(block);
    while (categoryMatch) {
      const attrText = categoryMatch[1] ?? categoryMatch[3] ?? '';
      const termMatch = attrText.match(/\bterm=["']([^"']+)["']/i);
      const rawCategory = (categoryMatch[2] || termMatch?.[1]) ?? '';
      const category = cleanText(decodeEntities(rawCategory).replace(/^<!\[CDATA\[|\]\]>$/g, ''), 80);
      if (category && !categories.includes(category) && categories.length < 10) {
        categories.push(category);
      }
      categoryMatch = categoryPattern.exec(block);
    }
    items.push({
      url,
      title: tagText(block, ['title']),
      date,
      summary: cleanText(stripTags(summary), 800),
      categories,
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
  if (BLACKLIST.test(text) || NON_MODEL_TITLE.test(title) || NON_RELEASE_TITLE.test(title)) {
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
    path = new URL(url).pathname.toLowerCase().replace(/\/+$/, '') || '/';
  } catch {
    return false;
  }
  return patterns.some((pattern) => {
    const base = pattern.toLowerCase().replace(/\/+$/, '');
    return base.length > 0 && (path === base || path.startsWith(`${base}/`));
  });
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
    categories: entry.categories,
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
  name?: string;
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

function githubOrgReposFromHtml(text: string, org: string): Array<{ name: string; description: string | null }> {
  const repos: Array<{ name: string; description: string | null }> = [];
  const pattern =
    /"type":"Public","name":"((?:[^"\\]|\\.)*)","owner":"([^"]*)","isFork":(true|false),"description":(null|"(?:[^"\\]|\\.)*")/g;
  let match = pattern.exec(text ?? '');
  while (match) {
    try {
      const name = JSON.parse(`"${match[1]}"`) as string;
      const isFork = match[3] === 'true';
      const description = match[4] === 'null' ? null : (JSON.parse(match[4]) as string);
      if (!isFork && name && match[2].toLowerCase() === org.toLowerCase() && name !== '.github' && !name.endsWith('.github.io')) {
        repos.push({ name, description });
      }
    } catch {
      // 忽略无法解析的内嵌条目
    }
    match = pattern.exec(text ?? '');
  }
  return repos;
}

async function githubOrgRepos(
  client: HttpClient,
  source: Source,
  headers?: Record<string, string>,
): Promise<Array<{ name: string; fullName: string; htmlUrl: string; description: string | null; createdAt: string | null }>> {
  const org = source.org ?? '';
  if (!org) {
    return [];
  }
  try {
    const repos = await client.getJson<GithubRepo[]>(
      `https://api.github.com/orgs/${org}/repos?sort=created&direction=desc&per_page=100`,
      headers,
    );
    if (Array.isArray(repos)) {
      return repos.map((repo) => ({
        name: repo.name ?? '',
        fullName: repo.full_name ?? `${org}/${repo.name ?? ''}`,
        htmlUrl: repo.html_url ?? '',
        description: repo.description ?? null,
        createdAt: repo.created_at ?? null,
      }));
    }
  } catch (error) {
    // GitHub API 在共享出口 IP 上容易 403/429 限流：退回组织仓库页 HTML
    const message = error instanceof Error ? error.message : String(error);
    if (!(error instanceof FetchError) || !(message.includes('403') || message.includes('429'))) {
      throw error;
    }
  }

  const entries: Array<{ name: string; fullName: string; htmlUrl: string; description: string | null; createdAt: string | null }> = [];
  const seen = new Set<string>();
  for (let page = 1; page <= 3; page += 1) {
    let response;
    try {
      response = await client.get(`https://github.com/orgs/${org}/repositories?type=all&page=${page}`, 'text/html,*/*');
    } catch {
      break;
    }
    const repos = githubOrgReposFromHtml(response.text, org);
    if (repos.length === 0) {
      break;
    }
    let added = 0;
    for (const repo of repos) {
      if (!repo.name || seen.has(repo.name)) {
        continue;
      }
      seen.add(repo.name);
      added += 1;
      entries.push({
        name: repo.name,
        fullName: `${org}/${repo.name}`,
        htmlUrl: `https://github.com/${org}/${repo.name}`,
        description: repo.description,
        createdAt: null,
      });
    }
    if (added === 0 || repos.length < 25) {
      break;
    }
  }
  return entries;
}

async function discoverGithub(
  client: HttpClient,
  source: Source,
  settings: CollectorSettings,
): Promise<DiscoveredItem[]> {
  const items: DiscoveredItem[] = [];
  const headers = settings.githubToken
    ? { Authorization: `Bearer ${settings.githubToken}` }
    : undefined;

  if (source.repos.length === 0 && source.org) {
    for (const repo of await githubOrgRepos(client, source, headers)) {
      if (!repo.htmlUrl) {
        continue;
      }
      items.push({
        sourceId: source.id,
        vendor: source.vendor,
        url: repo.htmlUrl,
        title: `${repo.fullName}: ${repo.description ?? ''}`.trim(),
        publishedAt: parseDate(repo.createdAt),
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
  opts: { firstImport?: boolean } = {},
): Promise<DiscoveryOutcome> {
  const handler = HANDLERS[source.type];
  if (!handler) {
    throw new FetchError(`未知来源类型: ${source.type}`);
  }
  const rawItems = await handler(client, source, settings);
  const outcome: DiscoveryOutcome = { items: [], raw: rawItems.length, filtered: {} };
  const encounter = (reason: string): void => {
    outcome.filtered[reason] = (outcome.filtered[reason] ?? 0) + 1;
  };
  // 首次导入配置了 backfill.months 时，用更长的回看窗口回填历史模型仓库
  const cutoff = opts.firstImport && source.backfillMonths
    ? cutoffIso(source.backfillMonths * 30)
    : cutoffIso(settings.lookbackDays);
  const maxItems = opts.firstImport && source.backfillLimit
    ? source.backfillLimit
    : settings.maxItemsPerSource * 2;
  const seen = new Set<string>();
  for (const item of rawItems) {
    const key = normalizeUrl(item.url);
    if (!key || seen.has(key)) {
      encounter('duplicate_url');
      continue;
    }
    seen.add(key);
    // 列表级准入：前缀 → 分类/噪声词 → 固定起点 → 回看窗口
    if (!matchesPrefixes(item.url, source.allowUrlPrefixes, source.denyUrlPrefixes)) {
      encounter('prefix');
      continue;
    }
    const noiseReason = noiseFilterReason(source, item.title, item.summary ?? '', item.categories ?? []);
    if (noiseReason) {
      encounter(noiseReason);
      continue;
    }
    if (source.publishedAfter && (!item.publishedAt || item.publishedAt <= source.publishedAfter.slice(0, 10))) {
      encounter('published_after');
      continue;
    }
    if (item.publishedAt && item.publishedAt < cutoff) {
      encounter('lookback');
      continue;
    }
    if (item.origin === 'github-repo') {
      let repoName = '';
      try {
        repoName = new URL(item.url).pathname.replace(/^\/+|\/+$/g, '').split('/').pop() ?? '';
      } catch {
        repoName = '';
      }
      if (!isModelRepo(repoName, item.summary ?? '')) {
        encounter('non_model');
        continue;
      }
    } else if (
      item.title &&
      item.origin !== 'huggingface' &&
      !isReleaseCandidate(item.title, item.summary, hints)
    ) {
      encounter('release_keyword');
      continue;
    }
    outcome.items.push(item);
    if (outcome.items.length >= maxItems) {
      break;
    }
  }
  return outcome;
}
