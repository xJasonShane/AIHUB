/** 从官方公告页面提取结构化候选：规则提取始终可用，AI 提取为可选增强。 */

import { aiEnabled, type CollectorSettings } from './settings.js';
import { CONNECTOR_TOKENS, isNonModelName, modelNameFromTitle } from './filters.js';
import { acceptableChineseTitle, buildChineseTitle, cleanSummary } from './naming.js';
import { CATEGORIES, RELEASE_TYPES, type Candidate, type PageInfo } from './types.js';
import { cleanText, normalizeName, parseDate, todayIso } from './utils.js';

const STOP_TOKENS = new Set([
  'and', 'with', 'is', 'are', 'was', 'were', 'now', 'available', 'for', 'the', 'our', 'new',
  'in', 'on', 'to', 'of', 'at', 'from', 'by', 'model', 'models', 'family', 'series', 'release',
  'releases', 'launch', 'launches', 'launched', 'announcing', 'introducing', 'open', 'weights',
  'api', 'preview', 'early', 'access', 'general', 'availability', 'its', 'their', 'today', 'we', 'us',
]);

const VERB_DESC_NAME =
  /(?:正式发布|正式推出|发布|推出|上线|开源|开放|亮相|宣布|登场)\s*(?:了)?[^A-Za-z]{0,24}?([A-Za-z][A-Za-z0-9.\-+]*(?:\s+[A-Za-z0-9][A-Za-z0-9.\-+]*){0,5})/;
const NAME_BEFORE =
  /([A-Za-z][A-Za-z0-9.\-+]*(?:[- ][A-Za-z0-9][A-Za-z0-9.\-+]*){0,5})\s*(?:模型|系列|大模型|模型家族)?\s*(?:正式)?(?:发布|推出|上线|开源|开放|亮相|登场)/;
const EN_VERB_NAME =
  /(?:introducing|announcing|launching|meet|releasing|unveiling|presenting)\s+(?:the\s+|our\s+|new\s+)?([A-Z][A-Za-z0-9.\-+]*(?:\s+[A-Za-z0-9][A-Za-z0-9.\-+]*){0,5})/i;

const CATEGORY_RULES: Array<[string, RegExp]> = [
  ['语音', /(transcribe|speech recognition|\basr\b|语音识别|语音转写|转录)/i],
  ['音频', /(audio|音频|music|音乐|\btts\b|语音合成|voice generation|语音生成)/i],
  ['视频', /(video|视频|world model|世界模型|gen-\d|aleph|\bgwm\b|seedance)/i],
  ['图像', /(image|图像|文生图|diffusion|flux|seedream|imagen|stable diffusion)/i],
  ['编程', /(code|coder|编程|coding|\bswe\b)/i],
  ['推理', /(reasoning|推理|thinking)/i],
  ['多模态', /(multimodal|多模态|vision|视觉|omni|realtime|\bvl\b)/i],
];

const DATE_IN_TEXT =
  /(20\d{2})[-/年.](\d{1,2})[-/月.](\d{1,2})日?|((?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},\s*20\d{2})/i;

const URL_DATE = /\/(20\d{2})[/-](0?[1-9]|1[0-2])[/-](0?[1-9]|[12]\d|3[01])(?:[/-]|$)/;

const MARKUP_DATE =
  /"(?:datePublished|dateCreated|createdAt|publishedAt|publishDate|publishTime|pubDate|发布时间)"\s*:\s*"([^"]{4,40})"/i;

const AI_SYSTEM_PROMPT = `你是 AIHUB 的数据提取与中文编辑助手。只根据提供的官方公告内容提取结构化信息，并且只输出 JSON。

规则：
1. 只能使用公告中明确出现的信息，禁止根据常识、记忆或推测补充。
2. 无法确认的字段必须为 null 或空数组/空对象。
3. releaseDate 必须是公告中出现的日期，格式 YYYY-MM-DD；无法确认则为 null。
4. 如果该公告不是「模型发布」或「模型重大更新」（例如只是功能更新、定价、活动、文档修订），isModelRelease 为 false。
5. titleZh 必须是自洽的中文标题：包含事件主体（模型/产品/公司）以及动作或结果，脱离来源名也能独立理解；保留必要的模型名、产品名、版本号和关键数字原文（如 GPT-6.3 Astra、Qwen4-Max、405B 不改写为 4050 亿）；不写「重磅」「颠覆」「首次」「重新定义」等营销词；原文是介绍、演示或分析（How / Guide / Analysis）时不得改写成「发布 / 推出 / 上线」；原文只提到此前已发布的内容时，不得写成今日发布；不得添加原文没有的公司、模型或能力。
6. summary 使用中文，首句即答案（谁做了什么、结果或变化是什么），控制在 30-120 字、最多 3 句；保留原文出现的数字、版本号、可用性与价格；AI 领域术语按通行译法，模型名、版本号、技术缩写和人名保留英文；不得用「本文介绍了」「据报道」开头；不得补写原文之外的事实或推断；不得强化原文语气。
7. highlights 最多 3 条、每条不超过 60 字，中文。
8. specs 只填写公告明确写出的参数，键和值都是字符串。

输出 JSON：
{
  "isModelRelease": true,
  "modelName": "模型名称或 null",
  "series": "模型系列或 null",
  "releaseDate": "YYYY-MM-DD 或 null",
  "releaseType": "正式发布|预览版|重大更新|开放权重|API 上线 或 null",
  "category": "文本|推理|编程|图像|视频|语音|音频|多模态 或 null",
  "titleZh": "中文展示标题或 null",
  "summary": "中文摘要或 null",
  "highlights": ["中文要点"],
  "specs": {"参数名": "参数值"},
  "officialTitle": "公告标题或 null"
}`;

export class AIExtractionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AIExtractionError';
  }
}

function decode(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function metaTags(html: string): Array<Record<string, string>> {
  const tags: Array<Record<string, string>> = [];
  const pattern = /<meta\b[^>]*>/gi;
  let match = pattern.exec(html);
  while (match) {
    const attributes: Record<string, string> = {};
    const attrPattern = /([a-zA-Z:_-]+)\s*=\s*["']([^"']*)["']/g;
    let attr = attrPattern.exec(match[0]);
    while (attr) {
      attributes[attr[1].toLowerCase()] = decode(attr[2]);
      attr = attrPattern.exec(match[0]);
    }
    tags.push(attributes);
    match = pattern.exec(html);
  }
  return tags;
}

export function findDateInText(text: string, limit = 1200): string | null {
  const match = text.slice(0, limit).match(DATE_IN_TEXT);
  if (!match) {
    return null;
  }
  if (match[1]) {
    return parseDate(`${match[1]}-${match[2]}-${match[3]}`);
  }
  return parseDate(match[4]);
}

export function dateFromUrl(url: string): string | null {
  const text = url || '';
  const match = text.match(URL_DATE);
  if (match) {
    return parseDate(`${match[1]}-${match[2]}-${match[3]}`);
  }
  // DeepSeek 中文新闻页使用 newsYYMMDD（如 /zh-cn/news/news261214/）
  const short = text.match(/\/news\/(?:news)?(\d{2})(\d{2})(\d{2})(?:\/|$)/);
  if (short) {
    const year = Number(short[1]);
    const month = Number(short[2]);
    const day = Number(short[3]);
    if (year >= 20 && year <= 39 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return parseDate(`${2000 + year}-${month.toString().padStart(2, '0')}-${day.toString().padStart(2, '0')}`);
    }
  }
  return null;
}

export function dateFromMarkup(html: string): string | null {
  const pattern = new RegExp(MARKUP_DATE.source, 'gi');
  let match = pattern.exec(html || '');
  while (match) {
    const parsed = parseDate(match[1]);
    if (parsed) {
      return parsed;
    }
    match = pattern.exec(html || '');
  }
  return null;
}

export function parsePage(url: string, html: string): PageInfo {
  const withoutScripts = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ');
  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  let title = titleMatch ? cleanText(decode(titleMatch[1]), 200) : '';
  let description = '';
  let published = '';
  for (const tag of metaTags(html)) {
    const name = (tag.name ?? tag.property ?? '').toLowerCase();
    const itemprop = (tag.itemprop ?? '').toLowerCase();
    const content = tag.content ?? '';
    if (!description && (name === 'description' || name === 'og:description')) {
      description = content;
    } else if (!title && (name === 'og:title' || name === 'twitter:title')) {
      title = content;
    } else if (
      !published &&
      (['article:published_time', 'og:published_time', 'publishdate', 'publish_date', 'date'].includes(name)
        || ['datepublished', 'datecreated'].includes(itemprop))
    ) {
      published = content;
    }
  }
  if (!published) {
    const timeMatch = html.match(/<time\b[^>]*datetime=["']([^"']+)["']/i);
    if (timeMatch) {
      published = timeMatch[1];
    }
  }
  const text = cleanText(decode(withoutScripts.replace(/<[^>]+>/g, ' ')), 12000);
  const publishedAt =
    parseDate(published) ??
    dateFromMarkup(html) ??
    dateFromUrl(url) ??
    findDateInText(text) ??
    findDateInText(text, 6000);
  return {
    url,
    title,
    description: cleanText(decode(description), 500),
    publishedAt,
    text,
  };
}

function normalizeDashes(value: string): string {
  // 官方标题常用不换行连字符（U+2011）等排版符号，统一成 ASCII 连字符后再匹配名称
  return (value ?? '').replace(/[\u2010-\u2015\u2212]/g, '-');
}

function cleanName(raw: string): string {
  const tokens = normalizeDashes(raw).trim().split(/\s+/).filter(Boolean);
  while (tokens.length > 0 && STOP_TOKENS.has(tokens[tokens.length - 1].toLowerCase().replace(/[.,:;]/g, ''))) {
    tokens.pop();
  }
  while (tokens.length > 0 && STOP_TOKENS.has(tokens[0].toLowerCase().replace(/[.,:;]/g, ''))) {
    tokens.shift();
  }
  return tokens.join(' ').replace(/^[\s.,;:-]+|[\s.,;:-]+$/g, '');
}

const CJK_TEXT = /[\u4e00-\u9fff]/;
const CJK_TITLE_LEAD = /^([A-Za-z][A-Za-z0-9.\-+ ]{1,50}?)(?=\s*[\u4e00-\u9fff，,：:|｜])/;

/** 中文标题通常以「模型名 + 中文动作」开头（如 DeepSeek-R1 发布）。 */
function chineseTitleLead(title: string): string | null {
  if (!CJK_TEXT.test(title)) {
    return null;
  }
  const match = CJK_TITLE_LEAD.exec(title.trim());
  if (!match) {
    return null;
  }
  const lead = (match[1] ?? '').trim();
  if (!lead || lead.length > 50 || !/\d/.test(lead)) {
    return null;
  }
  if (lead.split(/\s+/).length > 6 || isNonModelName(lead)) {
    return null;
  }
  return lead;
}

/** 从标题中提取模型名，并要求该名称确实出现在公告正文中。 */
export function extractName(
  title: string,
  pageText: string,
  hints: Set<string>,
  vendorName: string,
): string | null {
  const normalizedTitle = normalizeDashes(title);
  const haystack = normalizeName(pageText);
  const vendorKey = normalizeName(vendorName);

  // 「DeepSeek-V4.1-Flash-1214: More Autonomy, Less Effort」这类标题没有发布动词，
  // 模型名就是分隔符前的开头片段。
  const lead = modelNameFromTitle(normalizedTitle);
  if (lead && haystack.includes(normalizeName(lead))) {
    return lead;
  }

  // 中文官方标题：优先取开头的主体，避免把正文/副标题里提到的其他模型当成模型名
  const cnLead = chineseTitleLead(normalizedTitle);
  if (cnLead && haystack.includes(normalizeName(cnLead)) && !isNonModelName(cnLead)) {
    return cnLead;
  }

  for (const pattern of [EN_VERB_NAME, VERB_DESC_NAME, NAME_BEFORE]) {
    const global = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
    let match = global.exec(normalizedTitle);
    while (match) {
      const name = cleanName(match[1]);
      if (name.length >= 3) {
        const tokens = name.toLowerCase().split(/\s+/).map((token) => token.replace(/[.,:;]/g, ''));
        if (!tokens.some((token) => CONNECTOR_TOKENS.has(token)) && !isNonModelName(name)) {
          const key = normalizeName(name);
          const remainder = vendorKey && key.includes(vendorKey) ? key.replace(vendorKey, '') : key;
          const hasVersion = /\d/.test(remainder);
          const hasHint = [...hints].some((hint) => hint.length >= 3 && remainder.includes(hint));
          if (key && key !== vendorKey && (hasVersion || hasHint) && haystack.includes(key)) {
            return name;
          }
        }
      }
      match = global.exec(normalizedTitle);
    }
  }
  return null;
}

export function inferCategory(title: string): string | null {
  const lowered = title.toLowerCase();
  for (const [category, pattern] of CATEGORY_RULES) {
    if (pattern.test(lowered)) {
      return category;
    }
  }
  return null;
}

export function inferReleaseType(title: string, description = ''): string {
  const text = `${title} ${description}`.toLowerCase();
  if (/(preview|early access|\bbeta\b|预览|内测|公测|private preview|limited access|研究预览)/.test(text)) {
    return '预览版';
  }
  if (/(open[- ]?weights?|开源|开放权重|apache 2\.0|mit license|open[- ]source)/.test(text)) {
    return '开放权重';
  }
  if (/(api 上线|api available|now available in the api|api 正式|上线 api)/.test(text)) {
    return 'API 上线';
  }
  return '正式发布';
}

export function ruleSummary(
  vendorName: string,
  title: string,
  date: string,
  modelName: string | null,
  origin = '',
  displayTitle = '',
): string {
  if (origin === 'huggingface') {
    return `${vendorName} 于 ${date} 在官方 Hugging Face 组织发布 ${modelName ?? (displayTitle || title)}。`;
  }
  if (origin === 'github-repo') {
    return `${vendorName} 于 ${date} 在官方 GitHub 组织发布 ${modelName ?? (displayTitle || title)}。`;
  }
  if (modelName) {
    return `${vendorName} 于 ${date} 发布 ${modelName}。`;
  }
  return `${vendorName} 于 ${date} 发布 ${displayTitle || title}。`;
}

export interface BuildCandidateInput {
  vendor: string;
  vendorName: string;
  sourceId: string;
  sourceName: string;
  url: string;
  title: string;
  date: string | null;
  dateSource: string;
  page: PageInfo;
  hints: Set<string>;
  explicitName?: string | null;
  origin?: string;
}

export function buildCandidate(input: BuildCandidateInput): Candidate | null {
  const { date } = input;
  if (!date) {
    return null;
  }
  const modelName = input.explicitName ?? extractName(input.title, input.page.text, input.hints, input.vendorName);
  if (!modelName) {
    return null;
  }
  const origin = input.origin ?? '';
  const releaseType = inferReleaseType(input.title, input.page.description);
  const displayTitle = buildChineseTitle({
    vendor: input.vendor,
    originalTitle: input.title,
    modelName,
    releaseType,
    openWeights: releaseType === '开放权重' || origin === 'github-repo' || origin === 'huggingface',
    origin,
    vendorName: input.vendorName,
  });
  return {
    vendor: input.vendor,
    sourceId: input.sourceId,
    url: input.url,
    officialTitle: cleanText(input.title, 160),
    displayTitle,
    origin,
    sourceName: input.sourceName,
    modelName,
    series: null,
    releaseDate: date,
    releaseType,
    category: inferCategory(input.title),
    summary: ruleSummary(input.vendorName, cleanText(input.title, 120), date, modelName, origin, displayTitle),
    highlights: [],
    specs: {},
    specsSource: null,
    dateSource: input.dateSource,
    extractedBy: 'rules',
  };
}

export function parseAiJson(content: string): Record<string, unknown> {
  let text = (content || '').trim();
  if (text.startsWith('```')) {
    text = text.replace(/^```(?:json)?/, '').trim().replace(/```$/, '').trim();
  }
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new AIExtractionError('AI 返回内容不含 JSON 对象');
  }
  try {
    const data = JSON.parse(text.slice(start, end + 1));
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new AIExtractionError('AI 返回 JSON 不是对象');
    }
    return data as Record<string, unknown>;
  } catch (error) {
    if (error instanceof AIExtractionError) {
      throw error;
    }
    throw new AIExtractionError(`AI 返回 JSON 解析失败: ${(error as Error).message}`);
  }
}

export async function aiExtract(
  settings: CollectorSettings,
  input: { title: string; url: string; knownDate: string | null; pageText: string; vendorName: string },
): Promise<Record<string, unknown>> {
  if (!aiEnabled(settings)) {
    throw new AIExtractionError('未配置 AI API');
  }
  const userContent = [
    `厂商：${input.vendorName}`,
    `公告标题：${input.title}`,
    `公告 URL：${input.url}`,
    `来源标注的发布日期：${input.knownDate ?? '未知'}`,
    '',
    '公告正文（截断）：',
    input.pageText.slice(0, 6000),
  ].join('\n');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), settings.aiTimeout * 1000);
  try {
    const response = await fetch(`${settings.aiApiBase}/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.aiApiKey}`,
        'User-Agent': settings.userAgent,
      },
      body: JSON.stringify({
        model: settings.aiModel,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: AI_SYSTEM_PROMPT },
          { role: 'user', content: userContent },
        ],
      }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new AIExtractionError(`AI 调用失败: HTTP ${response.status}`);
    }
    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content;
    if (!content) {
      throw new AIExtractionError('AI 返回内容为空');
    }
    return parseAiJson(content);
  } catch (error) {
    if (error instanceof AIExtractionError) {
      throw error;
    }
    throw new AIExtractionError(`AI 调用失败: ${(error as Error).message}`);
  } finally {
    clearTimeout(timer);
  }
}

/** 把 AI 结果合并进候选；返回 null 表示不是模型发布。 */
export function applyAi(
  candidate: Candidate,
  ai: Record<string, unknown>,
  page: PageInfo,
): { candidate: Candidate | null; warnings: string[] } {
  const warnings: string[] = [];
  if (ai.isModelRelease === false) {
    return { candidate: null, warnings };
  }
  const result: Candidate = { ...candidate, highlights: [...candidate.highlights], specs: { ...candidate.specs } };

  if (typeof ai.modelName === 'string' && ai.modelName.trim()) {
    const cleaned = cleanName(ai.modelName);
    if (cleaned && normalizeName(page.text).includes(normalizeName(cleaned))) {
      result.modelName = cleaned;
    } else {
      warnings.push('AI 返回的模型名未出现在公告正文中，已忽略');
    }
  }
  if (typeof ai.series === 'string' && ai.series.trim()) {
    result.series = cleanText(ai.series, 40);
  }
  if (typeof ai.category === 'string' && CATEGORIES.includes(ai.category)) {
    result.category = ai.category;
  }
  if (typeof ai.releaseType === 'string' && RELEASE_TYPES.includes(ai.releaseType)) {
    result.releaseType = ai.releaseType;
  }
  if (typeof ai.releaseDate === 'string' && ai.releaseDate && ai.releaseDate !== result.releaseDate) {
    warnings.push(`AI 提取日期 ${ai.releaseDate} 与来源日期 ${result.releaseDate} 不一致，保留来源日期`);
  }
  if (typeof ai.titleZh === 'string' && ai.titleZh.trim()) {
    if (
      acceptableChineseTitle(ai.titleZh, {
        modelName: result.modelName,
        vendor: result.vendor,
        sourceText: `${page.title} ${page.description} ${page.text}`,
      })
    ) {
      result.displayTitle = cleanText(ai.titleZh, 120);
    } else {
      warnings.push('AI 返回的中文标题未通过自洽校验，已回退到规则生成标题');
    }
  }
  if (typeof ai.summary === 'string' && ai.summary.trim().length >= 10) {
    result.summary = cleanSummary(cleanText(ai.summary, 400));
  }
  if (Array.isArray(ai.highlights)) {
    const cleaned = ai.highlights
      .map((item) => cleanText(String(item), 120))
      .filter((item) => item.length > 0)
      .slice(0, 3);
    result.highlights = cleaned;
  }
  if (ai.specs && typeof ai.specs === 'object' && !Array.isArray(ai.specs)) {
    const specs: Record<string, string> = {};
    for (const [key, value] of Object.entries(ai.specs as Record<string, unknown>)) {
      const cleanedKey = cleanText(String(key), 40);
      const cleanedValue = cleanText(String(value), 200);
      if (cleanedKey && cleanedValue) {
        specs[cleanedKey] = cleanedValue;
      }
    }
    result.specs = specs;
    if (Object.keys(specs).length > 0) {
      result.specsSource = result.url;
    }
  }
  result.extractedBy = 'ai';
  return { candidate: result, warnings };
}

export function isFutureDate(date: string): boolean {
  const tomorrow = new Date(`${todayIso()}T00:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  return new Date(`${date}T00:00:00Z`).getTime() > tomorrow.getTime();
}
