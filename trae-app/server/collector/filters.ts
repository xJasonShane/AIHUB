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

// ---------- GitHub 官方组织仓库：识别模型仓库 ----------

// 明显不是模型发布的仓库名：工具、SDK、基准、示例、基础设施
const NON_MODEL_REPO_NAME =
  /(^|[-_ ./])(bench|benchmark|evals?|evaluation|evalkit|leaderboard|cookbook|examples?|tutorial|guide|docs?|documentation|website|pages|blog|github\.io|sdk|cli|api|client|mcp|server|plugin|plugins|extension|extensions|skills?|prompts?|harness|kernel|kernels|gemm|mla|kda|flashmla|deepep|deepgemm|triton|infer|inference|serving|engine|framework|library|lib|tokenizer|verifier|demo|demos|console|ui|web|app|apps|agent|agents|agent-rs|prototype|recipe|cuda|cpp|desktop|workspace|marketplace|search|homebrew|repro|paper|papers|survey|deploy|deployment|runner|tools?|toolkit|utils?|config|checkpoint|training|posttrain|pretrain|finetune|researcher|vendor|provider|integration|integrations|awesome|code|build|tui|action|miniapps?)(?:[-_ ./]|$)/i;

// 描述明确说明不是模型发布的仓库
const NON_MODEL_REPO_DESC =
  /(a benchmark|benchmark(ing)?\b|evaluation (suite|harness|repo|code)|evaluation repository|\bevaluation\b|command[- ]line|\bcli\b|\bsdk\b|mcp server|agent harness|coding agent|plugin|inference (engine|library|framework|repo)|serving engine|training framework|documentation|cookbook|technical report|code for paper|official implementation of (?:the )?paper|github page|website|curated list|reference (pytorch )?recipes|official python toolkit|monorepo|\bpoc\b|benchmark tool)/i;

// 模型描述里常见的正向信号
const MODEL_REPO_DESC =
  /\b(model|models|llm|llms|language model|language models|foundation model|foundation models|vision-language|vision language|multimodal|multi-modal|moe|mixture-of-experts|omni|reasoning|coder|coding|audio|speech|asr|tts|voice|music|image|video|world model|ocr|prover|embodied|robotics|diffusion|weights|open-weight|open weight|open-source|agentic intelligence|text-to-image|text-to-video|generation model|large language|vlm|mllm|vla|autonomous driving|intelligence)\b/i;

// 厂商 / 模型家族前缀（允许紧跟版本号，如 Qwen4、Seed1.5-VL、Step3）
const MODEL_FAMILY_PREFIX =
  /^(kimi|qwen|qwq|deepseek|glm|chatglm|cogview|cogvlm|cogagent|hunyuan|hy|minimax|step|stepfun|nextstep|seed|mimo|baichuan|yi|nemotron|phi|mai|grok|flux|gpt|claude|gemini|llama|mistral|mixtral|stable|sdxl|runway|inkling|bagel|ernie|pangu|openpangu|internlm|doubao)(?=[-_ .\d]|$)/i;

// 名称中的模型形态词（允许出现在名称中任意边界位置，如 HunyuanOCR、Stable-DiffCoder）
const MODEL_REPO_SUFFIX =
  /(^|[-_ .])(vl|vlm|omni|audio|image|video|ocr|tts|asr|guard|coder|math|prover|chat|vision|speech|music|embodied|linear|dev|reasoner|thinking|preview|flash|pro|max|turbo|mini|lite|large|base|instruct|oss|vla|motion|world|edit|realtime|3d|v)(?=[-_ .]|$)/i;

/** 判断官方 GitHub 组织里的仓库是否为模型发布仓库（而不是工具、基准或基础设施）。 */
export function isModelRepo(name: string | null | undefined, description?: string | null): boolean {
  const text = (name ?? '').trim();
  if (!text) {
    return false;
  }
  if (isNonModelName(text) || NON_MODEL_REPO_NAME.test(text)) {
    return false;
  }
  const desc = (description ?? '').trim();
  if (desc && NON_MODEL_REPO_DESC.test(desc)) {
    return false;
  }
  const family = MODEL_FAMILY_PREFIX.exec(text);
  const hasDigit = /\d/.test(text);
  const hasSuffix = MODEL_REPO_SUFFIX.test(text);
  const descPositive = Boolean(desc && MODEL_REPO_DESC.test(desc));
  if (family) {
    if (hasDigit || hasSuffix) {
      return true;
    }
    if (descPositive && text.toLowerCase() === family[1].toLowerCase()) {
      return true;
    }
    // 允许如 HunyuanOCR / Stable-DiffCoder 这类后缀连写
    if (
      descPositive
      && /(ocr|vl|vlm|omni|audio|image|video|tts|asr|guard|coder|prover|thinking|linear|embodied|vision|speech|music|motion|world|oss|safeguard)/i.test(text)
    ) {
      return true;
    }
    return false;
  }
  return hasDigit && (hasSuffix || descPositive);
}
