export interface WorkshopCategory {
  id: string;
  name: string;
  summary?: string;
}

export interface WorkshopItem {
  id: string;
  name: string;
  url: string;
  category: string;
  summary?: string;
  tags?: string[];
  logo?: string;
}

export interface Workshop {
  updatedAt: string;
  note: string;
  categories: WorkshopCategory[];
  items: WorkshopItem[];
}

/** AI 工坊静态导航目录（与站点 src/data/workshop.json 保持一致）。 */
export const workshop: Workshop = {
  updatedAt: '2026-12-14',
  note: 'AI 模型厂商分类已收录 15 个站点：优先指向官方在线对话入口，没有对话页面时使用官网或开源仓库；后续分类与站点继续在此追加。',
  categories: [{ id: 'model-vendors', name: 'AI 模型厂商', summary: '官方在线对话优先，其次官网与开放平台' }],
  items: [
    {
      id: 'chatgpt',
      name: 'ChatGPT',
      url: 'https://chatgpt.com',
      category: 'model-vendors',
      tags: ['OpenAI', '在线对话'],
      logo: '/logos/openai.svg',
    },
    {
      id: 'claude',
      name: 'Claude',
      url: 'https://claude.ai',
      category: 'model-vendors',
      tags: ['Anthropic', '在线对话'],
      logo: '/logos/anthropic.svg',
    },
    {
      id: 'gemini',
      name: 'Gemini',
      url: 'https://gemini.google.com',
      category: 'model-vendors',
      tags: ['Google', '在线对话'],
      logo: '/logos/google.svg',
    },
    {
      id: 'meta-ai',
      name: 'Meta AI',
      url: 'https://www.meta.ai',
      category: 'model-vendors',
      tags: ['Meta', '在线对话'],
      logo: '/logos/meta.svg',
    },
    {
      id: 'grok',
      name: 'Grok',
      url: 'https://grok.com',
      category: 'model-vendors',
      tags: ['xAI', '在线对话'],
      logo: '/logos/xai.svg',
    },
    {
      id: 'copilot',
      name: 'Microsoft Copilot',
      url: 'https://copilot.microsoft.com',
      category: 'model-vendors',
      tags: ['Microsoft', '在线对话'],
      logo: '/logos/microsoft.svg',
    },
    {
      id: 'deepseek',
      name: 'DeepSeek',
      url: 'https://chat.deepseek.com',
      category: 'model-vendors',
      tags: ['DeepSeek', '在线对话'],
      logo: '/logos/deepseek.svg',
    },
    {
      id: 'qwen-chat',
      name: 'Qwen Chat',
      url: 'https://chat.qwen.ai',
      category: 'model-vendors',
      tags: ['Qwen', '在线对话'],
      logo: '/logos/alibaba.svg',
    },
    {
      id: 'doubao',
      name: '豆包',
      url: 'https://www.doubao.com',
      category: 'model-vendors',
      tags: ['字节 Seed', '在线对话'],
      logo: '/logos/bytedance.svg',
    },
    {
      id: 'zai-chat',
      name: 'Z.ai',
      url: 'https://chat.z.ai',
      category: 'model-vendors',
      tags: ['GLM', '在线对话'],
      logo: '/logos/zai.svg',
    },
    {
      id: 'kimi',
      name: 'Kimi',
      url: 'https://www.kimi.com',
      category: 'model-vendors',
      tags: ['月之暗面', '在线对话'],
      logo: '/logos/moonshot.svg',
    },
    {
      id: 'hailuo',
      name: '海螺 AI',
      url: 'https://hailuoai.com',
      category: 'model-vendors',
      tags: ['MiniMax', '在线对话'],
      logo: '/logos/minimax.svg',
    },
    {
      id: 'yuanbao',
      name: '腾讯元宝',
      url: 'https://yuanbao.tencent.com',
      category: 'model-vendors',
      tags: ['Hunyuan', '在线对话'],
      logo: '/logos/tencent.svg',
    },
    {
      id: 'mimo',
      name: 'Xiaomi MiMo',
      url: 'https://github.com/XiaomiMiMo',
      category: 'model-vendors',
      tags: ['MiMo', '官方仓库'],
      logo: '/logos/xiaomi.svg',
    },
    {
      id: 'stepfun',
      name: '阶跃星辰',
      url: 'https://www.stepfun.com',
      category: 'model-vendors',
      tags: ['Step', '官网'],
      logo: '/logos/stepfun.svg',
    },
  ],
};
