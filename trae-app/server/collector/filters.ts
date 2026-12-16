/**
 * 模型相关性筛选：识别非模型产物与非模型公告，避免污染模型清单。
 *
 * 三类噪声：
 * 1. 同源产物：推测解码头（EAGLE / DFlash / DSpark 等）、量化或精度副本、部署框架变体；
 * 2. 非生成式模型：向量、重排、分类、语言识别、时序预测，以及基准 / 数据集仓库；
 * 3. 非模型公告：产品、功能、钱包、账号等发布，标题里没有真正的模型名。
 */

// 推测解码 / 草稿模型：通常是与基础模型配套的解码头或训练产物，不是独立模型
const SPECULATIVE = /(^|[-_ .])(eagle\d*|dflash|dspark|medusa|draft|mtp)([-_ .]|$|\d)/i;

// 量化 / 精度 / 部署变体：与原始权重同名的副本
const VARIANT =
  /(^|[-_ .])(gguf|awq|gptq|int4|int8|fp8|fp16|bf16|fp4|nvfp4|w4a16|w8a16|mlx|onnx|quant\w*|vllm|trt|tensorrt|npu|openvino)([-_ .]|$)/i;

// 非生成式模型：向量、重排、分类、语言识别、时序预测
const NON_GENERATIVE = /(^|[-_ .])(embed|embedding|rerank|reranker|classifier|lidstral|timestral|cls)([-_ .]|$|\d)/i;

// 基准 / 评测 / 数据集仓库
const BENCHMARK = /(bench|leaderboard|\beval\b|dataset)/i;

// 模型名以这些「产品 / 功能」词结尾时，说明抓到的是产品公告而不是模型
const PRODUCT_TAIL = new Set([
  'agent', 'agents', 'app', 'apps', 'wallet', 'studio', 'platform', 'subscription',
  'plan', 'site', 'web', 'mobile', 'feature', 'update', 'updates', 'changelog',
]);

// 名称里出现这些「句子词」时，说明抓到的是标题片段而不是模型名
const SENTENCE_TOKENS = new Set([
  'is', 'are', 'was', 'were', 'now', 'available', 'here', 'today', 'new', 'the', 'our', 'its',
  'can', 'will', 'has', 'have', 'when', 'where', 'how',
]);

// 大会 / 活动名称（例如「Ignite 2026」「Google I/O 2026」）不是模型
const EVENT_NAME = /(^|\s)(ignite|build|wwdc|google i\/o|gdc|computex|\bces\b|devday|developer day|keynote)\s*\d{4}$/i;

// 模型名中不应出现的连接词（出现即说明是描述性短语）
export const CONNECTOR_TOKENS = new Set([
  'for', 'with', 'in', 'the', 'on', 'to', 'of', 'at', 'and', 'from', 'by', 'into', 'via', 'api',
  'sdk', 'app', 'platform', 'service', 'cloud', 'studio',
]);

const TITLE_SEPARATOR = /^\s*(.+?)\s*(?:[|:：]|–|—)\s*\S/;
const MODEL_TOKEN = /^[A-Za-z0-9][A-Za-z0-9.\-+_/]*$/;

/** 是否为「不是独立模型」的产物：解码头、量化 / 部署副本、基准 / 数据集仓库。 */
export function isArtifactName(name: string | null | undefined): boolean {
  const text = (name ?? '').trim();
  if (!text) {
    return false;
  }
  return SPECULATIVE.test(text) || VARIANT.test(text) || NON_GENERATIVE.test(text) || BENCHMARK.test(text);
}

/** 是否为产品 / 功能名称（例如「Gemini agent」「ChatGPT Wallet」「Ignite 2026」）。 */
export function isProductName(name: string | null | undefined): boolean {
  const text = (name ?? '').trim();
  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    return false;
  }
  const tail = tokens[tokens.length - 1].toLowerCase().replace(/[.,:;!?)）]+$/g, '');
  if (PRODUCT_TAIL.has(tail) || EVENT_NAME.test(text)) {
    return true;
  }
  // 「Runway Praxis-1 Is Now Available」这类标题片段不是模型名
  return tokens.length >= 2 && tokens.some((token) =>
    SENTENCE_TOKENS.has(token.toLowerCase().replace(/[.,:;]/g, '')),
  );
}

export function isNonModelName(name: string | null | undefined): boolean {
  return isArtifactName(name) || isProductName(name);
}

/**
 * 把「模型名: 副标题」这类标题的开头识别成模型名。
 * 仅在开头片段本身像模型标识时才返回：包含版本号、由字母数字与常见分隔符组成、
 * 不含连接词，且不是产品名或非模型产物。
 */
export function modelNameFromTitle(title: string): string | null {
  const normalized = (title ?? '').replace(/[\u2010-\u2015\u2212]/g, '-');
  const match = normalized.match(TITLE_SEPARATOR);
  if (!match) {
    return null;
  }
  const lead = match[1].trim().replace(/^[\s.,;:_·|-]+|[\s.,;:_·|-]+$/g, '');
  if (!lead || lead.length > 60 || !/^[A-Za-z]/.test(lead)) {
    return null;
  }
  const tokens = lead.split(/\s+/).filter(Boolean);
  if (tokens.length === 0 || tokens.length > 5) {
    return null;
  }
  if (tokens.some((token) => !MODEL_TOKEN.test(token))) {
    return null;
  }
  if (tokens.some((token) => CONNECTOR_TOKENS.has(token.toLowerCase().replace(/[.,:;]/g, '')))) {
    return null;
  }
  if (!/\d/.test(lead)) {
    return null;
  }
  if (isNonModelName(lead)) {
    return null;
  }
  if (/^(how|why|what|meet|introducing)\s/i.test(lead)) {
    return null;
  }
  return lead;
}

export function looksLikeModelTitle(title: string): boolean {
  return modelNameFromTitle(title) !== null;
}
