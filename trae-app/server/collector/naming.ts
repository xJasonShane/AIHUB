/** 展示标题：把英文官方标题转换为自洽的中文标题（参考 AIHOT 的标题自洽与防幻觉规则）。 */

const CJK_RE = /[\u4e00-\u9fff]/;
const CJK_END_RE = /[\u4e00-\u9fff]$/;
const TITLE_LEAD_RE =
  /^(introducing|announcing|launching|releasing|unveiling|presenting|meet|now available:?|available now:?)\s+(the\s+|our\s+|new\s+)?/i;
const TITLE_SEPARATOR_RE = /\s+[|—–·-]\s+/;
const VENDOR_LAUNCH_RE =
  /^\s*(.+?)\s+(?:launches|launch|introduces|introduce|releases|release|unveils|unveil)\s+/i;
const PREVIEW_RE = /\b(preview|beta|experimental)\b|预览|内测|公测|实验版/i;
const OPEN_WEIGHTS_RE = /\bopen[- ]?weights?\b|\bopen[- ]?source\b/i;
const UPDATE_RE = /\b(update|updates|upgraded?|refresh|major release)\b/i;
const BANNED_TITLE_WORDS = /(重磅|颠覆|革命性|划时代|炸裂|必读|不容错过|重新定义|史上最|最强|首个|唯一|创纪录)/;

/** 展示标题中使用的厂商短名（英文品牌保持原文，中文厂商用通行中文名） */
export const VENDOR_DISPLAY: Record<string, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Google',
  deepseek: 'DeepSeek',
  alibaba: '阿里',
  meta: 'Meta',
  xai: 'xAI',
  moonshot: '月之暗面',
  minimax: 'MiniMax',
  mistral: 'Mistral AI',
  zai: '智谱',
  amazon: 'AWS',
  baidu: '百度',
  tencent: '腾讯混元',
  xiaomi: '小米',
  stepfun: '阶跃星辰',
  'thinking-machines': 'Thinking Machines',
  microsoft: '微软',
  nvidia: 'NVIDIA',
  cohere: 'Cohere',
  bytedance: '字节跳动',
  huawei: '华为',
  '01-ai': '零一万物',
  baichuan: '百川智能',
  'black-forest-labs': 'Black Forest Labs',
  'stability-ai': 'Stability AI',
  runway: 'Runway',
};

/** 用于身份守卫与标题清理的厂商别名 */
export const VENDOR_ALIASES: Record<string, string[]> = {
  openai: ['OpenAI'],
  anthropic: ['Anthropic'],
  google: ['Google', 'Google DeepMind'],
  deepseek: ['DeepSeek'],
  alibaba: ['Alibaba', 'Qwen'],
  meta: ['Meta', 'Meta AI'],
  xai: ['xAI'],
  moonshot: ['Moonshot', 'Moonshot AI'],
  minimax: ['MiniMax'],
  mistral: ['Mistral', 'Mistral AI'],
  zai: ['Z.ai', 'Zhipu', '智谱'],
  amazon: ['AWS', 'Amazon'],
  baidu: ['Baidu', 'ERNIE'],
  tencent: ['Tencent', 'Hunyuan', '腾讯'],
  xiaomi: ['Xiaomi'],
  stepfun: ['StepFun', 'Stepfun'],
  'thinking-machines': ['Thinking Machines'],
  microsoft: ['Microsoft'],
  nvidia: ['NVIDIA'],
  cohere: ['Cohere'],
  bytedance: ['ByteDance'],
  huawei: ['Huawei'],
  '01-ai': ['01.AI', 'Yi'],
  baichuan: ['Baichuan'],
  'black-forest-labs': ['Black Forest Labs', 'BFL'],
  'stability-ai': ['Stability AI'],
  runway: ['Runway'],
};

function decodeEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&mdash;/g, '—')
    .replace(/&ndash;/g, '–')
    .replace(/&amp;/g, '&');
}

export function hasCjk(text: string | null | undefined): boolean {
  return Boolean(text && CJK_RE.test(text));
}

export function normalizeText(text: string | null | undefined): string {
  let value = decodeEntities(text ?? '');
  value = value
    .replace(/\u2011/g, '-')
    .replace(/\u2010/g, '-')
    .replace(/\u2013/g, '–')
    .replace(/\u2014/g, '—')
    .replace(/\u00a0/g, ' ');
  return value.replace(/\s+/g, ' ').trim();
}

export function vendorDisplay(vendor: string, vendorName?: string | null): string {
  if (VENDOR_DISPLAY[vendor]) {
    return VENDOR_DISPLAY[vendor];
  }
  const fallback = normalizeText(vendorName);
  if (fallback) {
    return fallback.replace(/（[^）]*）|\([^)]*\)/g, '').trim() || fallback;
  }
  return vendor;
}

function stripVendorLaunchPrefix(subject: string, vendor: string): string {
  const aliases = [...(VENDOR_ALIASES[vendor] ?? [])];
  const display = VENDOR_DISPLAY[vendor];
  if (display && !aliases.includes(display)) {
    aliases.push(display);
  }
  if (aliases.length === 0) {
    return subject;
  }
  const pattern = new RegExp(
    `^\\s*(?:${aliases.map((alias) => alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\s+(?:launches|launch|introduces|introduce|releases|release|unveils|unveil)\\s+(?:the\\s+|new\\s+)?`,
    'i',
  );
  return subject.replace(pattern, '').trim();
}

export function subjectFromTitle(originalTitle: string, vendor: string, modelName?: string | null): string {
  const text = normalizeText(originalTitle);
  if (!text) {
    return modelName ?? '';
  }
  const segments = text
    .split(TITLE_SEPARATOR_RE)
    .map((segment) => segment.trim())
    .filter(Boolean);
  let chosen = '';
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    if (TITLE_LEAD_RE.test(segment)) {
      chosen = segment.replace(TITLE_LEAD_RE, '').trim();
      break;
    }
    if (index === 0) {
      chosen = segment;
    }
  }
  if (!chosen) {
    chosen = segments[0] ?? text;
  }

  const colonIndex = chosen.indexOf(':');
  if (colonIndex > 1) {
    chosen = chosen.slice(0, colonIndex).trim();
  }

  const launch = VENDOR_LAUNCH_RE.exec(chosen);
  if (launch?.[1]?.trim()) {
    chosen = chosen.slice(launch[0].length).trim();
  }
  if (vendor === 'openai') {
    chosen = chosen.replace(/^OpenAI\s+/i, '').trim();
  }
  chosen = chosen.replace(TITLE_LEAD_RE, '').trim();
  chosen = stripVendorLaunchPrefix(chosen, vendor);

  if (!chosen || chosen.length > 70) {
    return modelName || chosen;
  }
  if (modelName && chosen.length > 60) {
    return modelName;
  }
  if (
    modelName
    && new RegExp(`^${modelName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*(model|models|模型|系列)?$`, 'i').test(chosen)
  ) {
    return modelName;
  }
  return chosen;
}

export interface ChineseTitleInput {
  vendor: string;
  originalTitle: string;
  modelName?: string | null;
  releaseType?: string | null;
  openWeights?: boolean;
  origin?: string;
  vendorName?: string | null;
}

function cleanChineseTitle(title: string): string {
  let value = title.replace(/\s*[|｜]\s*[^|｜]+$/, '').trim();
  value = value.replace(/\s+[-—–]\s+[A-Za-z][A-Za-z .&/]*$/, '').trim();
  return value || title;
}

/** 把英文官方标题转成中文展示标题；原题已是中文则保留原文。 */
export function buildChineseTitle(input: ChineseTitleInput): string {
  const original = normalizeText(input.originalTitle);
  if (!original) {
    return original;
  }
  if (hasCjk(original)) {
    return cleanChineseTitle(original);
  }

  const subject = subjectFromTitle(original, input.vendor, input.modelName) || input.modelName || original;
  const combined = `${original} ${input.releaseType ?? ''}`;
  let verb = '发布';
  if (
    input.openWeights
    || input.releaseType === '开放权重'
    || input.origin === 'github-repo'
    || input.origin === 'huggingface'
    || OPEN_WEIGHTS_RE.test(combined)
  ) {
    verb = '开源';
  } else if (input.releaseType === '重大更新' || UPDATE_RE.test(combined)) {
    verb = '更新';
  }

  const display = vendorDisplay(input.vendor, input.vendorName);
  let title = CJK_END_RE.test(display) ? `${display}${verb} ${subject}` : `${display} ${verb} ${subject}`;
  if (
    (input.releaseType === '预览版' || PREVIEW_RE.test(original))
    && !title.includes('预览')
    && !title.toLowerCase().includes('preview')
  ) {
    title += ' 预览版';
  }
  return title;
}

function normalizeForMatch(text: string): string {
  return normalizeText(text).replace(/[\s\-_/·]+/g, '').toLowerCase();
}

/** 校验 AI 产出的中文标题：必须自洽含主体、不得出现来源中没有的公司、排除营销词。 */
export function acceptableChineseTitle(
  title: string | null | undefined,
  options: { modelName?: string | null; vendor?: string | null; sourceText?: string } = {},
): boolean {
  const value = normalizeText(title);
  if (value.length < 4 || value.length > 120) {
    return false;
  }
  const cjkCount = (value.match(/[\u4e00-\u9fff]/g) ?? []).length;
  if (cjkCount < 2) {
    return false;
  }
  if (BANNED_TITLE_WORDS.test(value)) {
    return false;
  }
  if (options.modelName) {
    const normalizedModel = normalizeForMatch(options.modelName);
    if (normalizedModel.length >= 2 && !normalizeForMatch(value).includes(normalizedModel)) {
      return false;
    }
  }
  if (options.vendor) {
    const haystack = normalizeForMatch(`${options.sourceText ?? ''} ${options.modelName ?? ''}`);
    for (const [otherVendor, aliases] of Object.entries(VENDOR_ALIASES)) {
      if (otherVendor === options.vendor) {
        continue;
      }
      for (const alias of aliases) {
        if (alias.length < 2) {
          continue;
        }
        if (value.toLowerCase().includes(alias.toLowerCase()) && !haystack.includes(alias.toLowerCase())) {
          return false;
        }
      }
    }
  }
  return true;
}

/** 去掉摘要里以英文原题作引用的尾巴（"官方公告标题为《...》。"）。 */
export function cleanSummary(summary: string | null | undefined): string {
  const value = normalizeText(summary);
  if (!value) {
    return value;
  }
  const pattern = /，?官方公告标题为《([^》]*)》。?/;
  const match = pattern.exec(value);
  if (match && !hasCjk(match[1])) {
    return value.replace(pattern, '。').trim();
  }
  return value;
}
