"""模型相关性筛选：识别非模型产物与非模型公告，避免污染模型清单。

三类噪声：
1. 同源产物：推测解码头（EAGLE / DFlash / DSpark 等）、量化或精度副本、部署框架变体；
2. 非生成式模型：向量、重排、分类、语言识别、时序预测，以及基准 / 数据集仓库；
3. 非模型公告：产品、功能、钱包、账号等发布，标题里没有真正的模型名。
"""

from __future__ import annotations

import re

# 推测解码 / 草稿模型：通常是与基础模型配套的解码头或训练产物，不是独立模型
SPECULATIVE = re.compile(
    r"(^|[-_ .])(eagle\d*|dflash|dspark|medusa|draft|mtp)([-_ .]|$|\d)", re.I
)

# 量化 / 精度 / 部署变体：与原始权重同名的副本
VARIANT = re.compile(
    r"(^|[-_ .])(gguf|awq|gptq|int4|int8|fp8|fp16|bf16|fp4|nvfp4|w4a16|w8a16|mlx|onnx|"
    r"quant\w*|vllm|trt|tensorrt|npu|openvino)([-_ .]|$)",
    re.I,
)

# 非生成式模型：向量、重排、分类、语言识别、时序预测
NON_GENERATIVE = re.compile(
    r"(^|[-_ .])(embed|embedding|rerank|reranker|classifier|lidstral|timestral|cls)([-_ .]|$|\d)",
    re.I,
)

# 基准 / 评测 / 数据集仓库
BENCHMARK = re.compile(r"(bench|leaderboard|\beval\b|dataset)", re.I)

# 模型名以这些「产品 / 功能」词结尾时，说明抓到的是产品公告而不是模型
PRODUCT_TAIL = {
    "agent",
    "agents",
    "app",
    "apps",
    "wallet",
    "studio",
    "platform",
    "subscription",
    "plan",
    "site",
    "web",
    "mobile",
    "feature",
    "update",
    "updates",
    "changelog",
}

# 名称里出现这些「句子词」时，说明抓到的是标题片段而不是模型名
SENTENCE_TOKENS = {
    "is",
    "are",
    "was",
    "were",
    "now",
    "available",
    "here",
    "today",
    "new",
    "the",
    "our",
    "its",
    "can",
    "will",
    "has",
    "have",
    "when",
    "where",
    "how",
}

# 大会 / 活动名称（例如「Ignite 2026」「Google I/O 2026」）不是模型
EVENT_NAME = re.compile(
    r"(^|\s)(ignite|build|wwdc|google i/o|gdc|computex|\bces\b|devday|developer day|keynote)\s*\d{4}$",
    re.I,
)

# 模型名中不应出现的连接词（出现即说明是描述性短语）
CONNECTOR_TOKENS = {
    "for",
    "with",
    "in",
    "the",
    "on",
    "to",
    "of",
    "at",
    "and",
    "from",
    "by",
    "into",
    "via",
    "api",
    "sdk",
    "app",
    "platform",
    "service",
    "cloud",
    "studio",
}

TITLE_SEPARATOR = re.compile(r"^\s*(.+?)\s*(?:[|:：]|–|—)\s*\S")
MODEL_TOKEN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9.\-+_/]*$")


def is_artifact_name(name: str | None) -> bool:
    """是否为「不是独立模型」的产物：解码头、量化 / 部署副本、基准 / 数据集仓库。"""
    text = (name or "").strip()
    if not text:
        return False
    return bool(
        SPECULATIVE.search(text)
        or VARIANT.search(text)
        or NON_GENERATIVE.search(text)
        or BENCHMARK.search(text)
    )


def is_product_name(name: str | None) -> bool:
    """是否为产品 / 功能名称（例如「Gemini agent」「ChatGPT Wallet」「Ignite 2026」）。"""
    tokens = [token for token in re.split(r"[\s]+", (name or "").strip()) if token]
    if not tokens:
        return False
    tail = tokens[-1].lower().strip(".,:;!?）)")
    if tail in PRODUCT_TAIL:
        return True
    if EVENT_NAME.search((name or "").strip()):
        return True
    # 「Runway Praxis-1 Is Now Available」这类标题片段不是模型名
    return len(tokens) >= 2 and any(
        token.lower().strip(".,:;") in SENTENCE_TOKENS for token in tokens
    )


def is_non_model_name(name: str | None) -> bool:
    return is_artifact_name(name) or is_product_name(name)


def _clean_lead(text: str) -> str:
    return text.strip(" .,;:-_·|")


def model_name_from_title(title: str) -> str | None:
    """把「模型名: 副标题」这类标题的开头识别成模型名。

    仅在开头片段本身像模型标识时才返回：包含版本号、由字母数字与常见分隔符组成、
    不含连接词，且不是产品名或非模型产物。
    """
    match = TITLE_SEPARATOR.match(title or "")
    lead = _clean_lead(match.group(1)) if match else ""
    if not lead or len(lead) > 60:
        return None
    if not lead[0].isalpha():
        return None
    tokens = [token for token in re.split(r"\s+", lead) if token]
    if not tokens or len(tokens) > 5:
        return None
    if any(not MODEL_TOKEN.match(token) for token in tokens):
        return None
    key = lead.lower()
    if any(token.lower().strip(".,:;") in CONNECTOR_TOKENS for token in tokens):
        return None
    # 必须是「带版本号」的标识，或至少像「名称-版本」这样的连写
    if not re.search(r"\d", lead):
        return None
    if is_non_model_name(lead):
        return None
    if key.startswith(("how ", "why ", "what ", "meet ", "introducing ")):
        return None
    return lead


def looks_like_model_title(title: str) -> bool:
    return bool(model_name_from_title(title))


# ---------- GitHub 官方组织仓库：识别模型仓库 ----------

# 明显不是模型发布的仓库名：工具、SDK、基准、示例、基础设施
NON_MODEL_REPO_NAME = re.compile(
    r"(^|[-_ ./])("
    r"bench|benchmark|evals?|evaluation|evalkit|leaderboard|cookbook|examples?|tutorial|guide|docs?|"
    r"documentation|website|pages|blog|github\.io|sdk|cli|api|client|mcp|server|plugin|plugins|extension|"
    r"extensions|skills?|prompts?|harness|kernel|kernels|gemm|mla|kda|flashmla|deepep|deepgemm|triton|"
    r"infer|inference|serving|engine|framework|library|lib|tokenizer|verifier|demo|demos|console|ui|web|"
    r"app|apps|agent|agents|agent-rs|prototype|recipe|cuda|cpp|desktop|workspace|marketplace|search|"
    r"homebrew|repro|paper|papers|survey|deploy|deployment|runner|tools?|toolkit|utils?|config|checkpoint|"
    r"training|posttrain|pretrain|finetune|researcher|vendor|provider|integration|integrations|awesome|"
    r"code|build|tui|action|miniapps?"
    r")(?:[-_ ./]|$)",
    re.I,
)

# 描述明确说明不是模型发布的仓库
NON_MODEL_REPO_DESC = re.compile(
    r"(a benchmark|benchmark(ing)?\b|evaluation (suite|harness|repo|code)|evaluation repository|\bevaluation\b|"
    r"command[- ]line|\bcli\b|\bsdk\b|mcp server|agent harness|coding agent|plugin|"
    r"inference (engine|library|framework|repo)|serving engine|training framework|"
    r"documentation|cookbook|technical report|code for paper|official implementation of (?:the )?paper|"
    r"github page|website|curated list|reference (pytorch )?recipes|"
    r"official python toolkit|monorepo|\bpoc\b|benchmark tool)",
    re.I,
)

# 模型描述里常见的正向信号
MODEL_REPO_DESC = re.compile(
    r"\b(model|models|llm|llms|language model|language models|foundation model|foundation models|"
    r"vision-language|vision language|multimodal|multi-modal|moe|mixture-of-experts|omni|reasoning|"
    r"coder|coding|audio|speech|asr|tts|voice|music|image|video|world model|ocr|prover|embodied|"
    r"robotics|diffusion|weights|open-weight|open weight|open-source|agentic intelligence|"
    r"text-to-image|text-to-video|generation model|large language|vlm|mllm|vla|autonomous driving|"
    r"intelligence)\b",
    re.I,
)

# 厂商 / 模型家族前缀（允许紧跟版本号，如 Qwen4、Seed1.5-VL、Step3）
MODEL_FAMILY_PREFIX = re.compile(
    r"^(kimi|qwen|qwq|deepseek|glm|chatglm|cogview|cogvlm|cogagent|hunyuan|hy|minimax|step|stepfun|"
    r"nextstep|seed|mimo|baichuan|yi|nemotron|phi|mai|grok|flux|gpt|claude|gemini|llama|mistral|"
    r"mixtral|stable|sdxl|runway|inkling|bagel|ernie|pangu|openpangu|internlm|doubao)(?=[-_ .\d]|$)",
    re.I,
)

# 名称中的模型形态词（允许出现在名称中任意边界位置，如 HunyuanOCR、Stable-DiffCoder）
MODEL_REPO_SUFFIX = re.compile(
    r"(^|[-_ .])(vl|vlm|omni|audio|image|video|ocr|tts|asr|guard|coder|math|prover|chat|vision|"
    r"speech|music|embodied|linear|dev|reasoner|thinking|preview|flash|pro|max|turbo|mini|lite|large|"
    r"base|instruct|oss|vla|motion|world|edit|realtime|3d|v)(?=[-_ .]|$)",
    re.I,
)


def is_model_repo(name: str | None, description: str | None = None) -> bool:
    """判断官方 GitHub 组织里的仓库是否为模型发布仓库（而不是工具、基准或基础设施）。"""
    text = (name or "").strip()
    if not text:
        return False
    if is_non_model_name(text) or NON_MODEL_REPO_NAME.search(text):
        return False
    desc = (description or "").strip()
    if desc and NON_MODEL_REPO_DESC.search(desc):
        return False
    family = MODEL_FAMILY_PREFIX.match(text)
    has_digit = bool(re.search(r"\d", text))
    has_suffix = bool(MODEL_REPO_SUFFIX.search(text))
    desc_positive = bool(desc and MODEL_REPO_DESC.search(desc))
    if family:
        if has_digit or has_suffix:
            return True
        if desc_positive and text.lower() == family.group(1).lower():
            return True
        # 允许如 HunyuanOCR / Stable-DiffCoder 这类后缀连写
        if desc_positive and re.search(
            r"(ocr|vl|vlm|omni|audio|image|video|tts|asr|guard|coder|prover|thinking|linear|embodied|"
            r"vision|speech|music|motion|world|oss|safeguard)",
            text.lower(),
        ):
            return True
        return False
    return bool(has_digit and (has_suffix or desc_positive))
