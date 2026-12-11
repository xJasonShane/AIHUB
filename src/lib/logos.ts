/**
 * 厂商 logo 资源：图形来自 LobeHub Icons（MIT）与各厂商官方站点图标，
 * 统一存放在 public/logos/，缺失时由 VendorLogo 回退为首字母。
 */
const VENDOR_LOGOS: Record<string, string> = {
  openai: '/logos/openai.svg',
  anthropic: '/logos/anthropic.svg',
  google: '/logos/google.svg',
  deepseek: '/logos/deepseek.svg',
  alibaba: '/logos/alibaba.svg',
  meta: '/logos/meta.svg',
  xai: '/logos/xai.svg',
  moonshot: '/logos/moonshot.svg',
  minimax: '/logos/minimax.svg',
  mistral: '/logos/mistral.svg',
  zai: '/logos/zai.svg',
  amazon: '/logos/amazon.svg',
  baidu: '/logos/baidu.svg',
  tencent: '/logos/tencent.svg',
  xiaomi: '/logos/xiaomi.svg',
  stepfun: '/logos/stepfun.svg',
  'thinking-machines': '/logos/thinking-machines.png',
  microsoft: '/logos/microsoft.svg',
  nvidia: '/logos/nvidia.svg',
  cohere: '/logos/cohere.svg',
  bytedance: '/logos/bytedance.svg',
  huawei: '/logos/huawei.svg',
  '01-ai': '/logos/01-ai.svg',
  baichuan: '/logos/baichuan.svg',
  'black-forest-labs': '/logos/black-forest-labs.svg',
  'stability-ai': '/logos/stability-ai.svg',
  runway: '/logos/runway.svg',
};

export function getVendorLogo(slug: string): string | null {
  return VENDOR_LOGOS[slug] ?? null;
}
