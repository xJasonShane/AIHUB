import type { Request, Response } from 'express';
import { defineApp } from '@byted-trae/trae-app-kit';
import { z } from 'zod';
import {
  buildState,
  compareModels,
  getCollectorStatus,
  getLeaderboard,
  getModelDetail,
  getOverview,
  getSiteData,
  getTimeline,
  getVendorDetail,
  listModels,
  listVendors,
  MODEL_CATEGORIES,
  normalizeLeaderboardCategory,
  normalizeModelCategory,
  resolveVendorSlug,
  searchModels,
  suggestModels,
  suggestVendors,
} from './analytics.js';
import { ensureFreshCollection, isCollecting, currentRunId, runCollection } from './collector/pipeline.js';
import {
  collectorStatusMessage,
  compareModelsMessage,
  type CollectorStatusResult,
  type CompareModelsResult,
  type ModelDetailResult,
  type ModelListResult,
  modelDetailMessage,
  modelListMessage,
  type OverviewResult,
  overviewMessage,
  type RefreshResult,
  refreshResultMessage,
  type SearchModelsResult,
  type TimelineResult,
  type VendorDetailResult,
  type VendorListResult,
  searchModelsMessage,
  timelineMessage,
  vendorDetailMessage,
  vendorListMessage,
  type LeaderboardResult,
  leaderboardMessage,
} from './messages.js';
import {
  collectorStatusSchema,
  compareModelsResultSchema,
  initial,
  leaderboardResultSchema,
  modelDetailSchema,
  modelListSchema,
  openViewResultSchema,
  overviewSchema,
  refreshResultSchema,
  searchModelsResultSchema,
  siteDataSchema,
  startRefreshResultSchema,
  stateSchema,
  timelineResultSchema,
  vendorDetailSchema,
  vendorListSchema,
} from '../shared/schema.js';

const toolInput = z.object({});
const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const syncWriteAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};

/** 进程内自巡检的唤醒间隔：每次只比对数据水位，未过期不做任何采集。 */
const SELF_CHECK_INTERVAL_MS = 5 * 60_000;

let lastRefreshAt = 0;
/** 自巡检引擎在本实例里的启动与最近唤醒时间，用于确认引擎在线（按实例计）。 */
let selfCheckStartedAt = 0;
let selfCheckAt = 0;

function asResult(value: unknown): Record<string, unknown> {
  return value as Record<string, unknown>;
}

function withMessage<T>(formatter: (data: T) => string): (result: Record<string, unknown>) => string {
  return (result) => formatter(result as unknown as T);
}

function selfCheckSnapshot(): Record<string, unknown> {
  return {
    intervalSeconds: Math.round(SELF_CHECK_INTERVAL_MS / 1000),
    startedAt: selfCheckStartedAt ? new Date(selfCheckStartedAt).toISOString() : null,
    lastCheckAt: selfCheckAt ? new Date(selfCheckAt).toISOString() : null,
    nextCheckAt: selfCheckAt ? new Date(selfCheckAt + SELF_CHECK_INTERVAL_MS).toISOString() : null,
  };
}

function queryValue(request: Request, key: string): string | undefined {
  const value = request.query[key];
  if (typeof value === 'string' && value.trim()) {
    return value.trim();
  }
  return undefined;
}

function queryNumber(request: Request, key: string): number | undefined {
  const value = Number.parseInt(queryValue(request, key) ?? '', 10);
  return Number.isFinite(value) ? value : undefined;
}

async function handleJson(response: Response, loader: () => Promise<unknown>): Promise<void> {
  try {
    const data = await loader();
    if (data === null || data === undefined) {
      response.status(404).json({ error: 'not_found' });
      return;
    }
    response.json(data);
  } catch (error) {
    response.status(500).json({ error: error instanceof Error ? error.message : 'internal_error' });
  }
}

async function vendorNotFoundMessage(input: string): Promise<string> {
  const suggestions = await suggestVendors(input);
  const hint = suggestions.length > 0
    ? `你可能想找：${suggestions.map((item) => `${item.name}（${item.slug}）`).join('、')}。`
    : '请先调用 list_vendors 查看可用厂商 slug。';
  return `未找到厂商「${input}」。${hint}`;
}

async function modelNotFoundMessage(input: string): Promise<string> {
  const suggestions = await suggestModels(input);
  const hint = suggestions.length > 0
    ? `你可能想找：${suggestions.map((item) => `${item.name}（${item.slug}）`).join('、')}。`
    : '请先调用 search_models 搜索模型 slug。';
  return `未找到模型「${input}」。${hint}`;
}

const LEADERBOARD_CATEGORY_IDS = [
  'overall',
  'coding',
  'reasoning',
  'math',
  'arena',
  'agentic',
  'multimodal',
  'image',
  'video',
];

const VIEW_ALIASES: Record<string, string> = {
  home: 'home',
  首页: 'home',
  overview: 'home',
  vendors: 'vendors',
  厂商: 'vendors',
  厂商列表: 'vendors',
  vendor: 'vendor',
  厂商详情: 'vendor',
  model: 'model',
  模型: 'model',
  模型详情: 'model',
  timeline: 'timeline',
  时间线: 'timeline',
  模型时间线: 'timeline',
  leaderboard: 'leaderboard',
  排行榜: 'leaderboard',
  榜单: 'leaderboard',
  模型排行榜: 'leaderboard',
};

function normalizeView(input: string): string | undefined {
  return VIEW_ALIASES[input.trim().toLowerCase()];
}

function leaderboardCategoryNotFoundMessage(input: string): string {
  return `未找到榜单分类「${input}」。可用分类 id：${LEADERBOARD_CATEGORY_IDS.join('、')}，也可直接使用中文名称（综合、编程、推理、数学、对话偏好、智能体编程、多模态理解、图像生成、视频生成）。`;
}

export default defineApp({
  name: 'aihub',
  version: '0.1.0',
  state: stateSchema,
  initial,
  config: {
    trae: {
      login: { enabled: false },
      browserAuthPaths: [],
    },
  },
  // 服务端内部自巡检：实例存活时每 5 分钟按数据水位自检一次，不需要外部定时器或访问流量；
  // 实例被回收后由启动补采与请求兜底接手，水位与实例锁都在数据库里，重启不会重复采集。
  setup(runtime) {
    selfCheckStartedAt = Date.now();
    const check = (): void => {
      selfCheckAt = Date.now();
      void ensureFreshCollection();
    };
    runtime.onReady(check);
    const timer = setInterval(check, SELF_CHECK_INTERVAL_MS);
    timer.unref();
    runtime.onClose(() => {
      clearInterval(timer);
    });
  },
  ui: {
    title: 'AIHUB 模型情报台',
    meta: {
      ui: {
        csp: {
          // 界面内联在主文档中，仅样式与厂商 logo 通过应用自身源站的静态资源地址加载。
          resourceDomains: ['https://aihub.traesite.cn'],
        },
      },
    },
  },
  message: (state) => `AIHUB 已收录 ${state.vendors} 家厂商、${state.models} 个模型、${state.events} 条时间线记录。`,

  tools: {
    get_overview: {
      description: '获取 AIHUB 整体概览：厂商/模型/时间线统计、最近 8 条发布、综合榜前五与各厂商概况；适合回答「整体情况 / 最近有什么发布 / 收录了多少厂商和模型」。',
      input: toolInput,
      annotations: readOnlyAnnotations,
      output: overviewSchema,
      message: withMessage<OverviewResult>(overviewMessage),
      async run() {
        return asResult(await getOverview());
      },
    },
    list_vendors: {
      description: '列出全部 AI 厂商（slug、名称、地区、模型数量、最近发布日期、综合榜最佳成绩）；不确定厂商 slug 时先调用它，或直接用中文名/别称调用 get_vendor。',
      input: toolInput,
      annotations: readOnlyAnnotations,
      output: vendorListSchema,
      message: withMessage<VendorListResult>(vendorListMessage),
      async run() {
        return asResult(await listVendors());
      },
    },
    get_vendor: {
      description: '查询某厂商的完整档案：厂商资料、旗下模型列表、时间线记录与榜单成绩。slug 参数同时支持厂商 slug、英文名或中文名/别称（如 openai、OpenAI、阿里、通义千问、Kimi）。',
      input: z.object({
        slug: z.string().min(1).describe('厂商 slug 或名称，例如 openai、anthropic、deepseek、阿里、通义千问；不确定时先调用 list_vendors'),
      }),
      annotations: readOnlyAnnotations,
      output: vendorDetailSchema,
      message: withMessage<VendorDetailResult>(vendorDetailMessage),
      async run(input) {
        const detail = await getVendorDetail(String(input.slug));
        if (!detail) {
          throw new Error(await vendorNotFoundMessage(String(input.slug)));
        }
        return asResult(detail);
      },
    },
    list_models: {
      description: '按条件筛选模型列表，按发布日期倒序返回 total 与 models；vendor 支持厂商 slug 或中文名，category 支持中文类别或英文别名（text/code/image/video 等）。',
      input: z.object({
        vendor: z.string().optional().describe('厂商 slug 或名称（可选），例如 openai、阿里、通义千问'),
        category: z.string().optional().describe('模型类别（可选）：文本、推理、编程、图像、视频、语音、音频、多模态（也接受 text/coding/image 等英文别名）'),
        query: z.string().optional().describe('关键词（可选），匹配模型名称、厂商名称、系列、简介与要点'),
        limit: z.number().int().min(1).max(400).optional().describe('返回数量上限，默认 60，最大 400'),
      }),
      annotations: readOnlyAnnotations,
      output: modelListSchema,
      message: withMessage<ModelListResult>(modelListMessage),
      async run(input) {
        const vendorInput = input.vendor ? String(input.vendor) : undefined;
        if (vendorInput) {
          const resolvedVendor = await resolveVendorSlug(vendorInput);
          if (!resolvedVendor) {
            throw new Error(await vendorNotFoundMessage(vendorInput));
          }
        }
        const categoryInput = input.category ? String(input.category) : undefined;
        if (categoryInput && !normalizeModelCategory(categoryInput)) {
          throw new Error(`不支持的模型类别「${categoryInput}」。可选类别：${MODEL_CATEGORIES.join('、')}。`);
        }
        return asResult(
          await listModels({
            vendor: vendorInput,
            category: categoryInput,
            query: input.query ? String(input.query) : undefined,
            limit: typeof input.limit === 'number' ? input.limit : undefined,
          }),
        );
      },
    },
    get_model: {
      description: '查询某个模型的详情：基础信息、关键参数、所属厂商、相关时间线与各榜单得分/排名。slug 参数同时支持模型 slug 或完整模型名称（如 GPT-6.2 Astra）。',
      input: z.object({
        slug: z.string().min(1).describe('模型 slug 或名称，例如 gpt-6-2-astra、GPT-6.2 Astra；不确定时先调用 search_models'),
      }),
      annotations: readOnlyAnnotations,
      output: modelDetailSchema,
      message: withMessage<ModelDetailResult>(modelDetailMessage),
      async run(input) {
        const detail = await getModelDetail(String(input.slug));
        if (!detail) {
          throw new Error(await modelNotFoundMessage(String(input.slug)));
        }
        return asResult(detail);
      },
    },
    compare_models: {
      description: '一次对比 2–8 个模型的基础信息、关键参数与各榜单得分/排名；slugs 支持模型 slug 或完整模型名称，未找到的条目会放入 missing。',
      input: z.object({
        slugs: z
          .array(z.string().min(1).describe('模型 slug 或完整模型名称'))
          .min(2)
          .max(8)
          .describe('要对比的 2–8 个模型（slug 或名称），不确定时先用 search_models 获取'),
      }),
      annotations: readOnlyAnnotations,
      output: compareModelsResultSchema,
      message: withMessage<CompareModelsResult>(compareModelsMessage),
      async run(input) {
        return asResult(await compareModels((input.slugs as string[]).map((slug) => String(slug))));
      },
    },
    get_timeline: {
      description: '查询模型发布时间线，可按厂商（slug 或名称）或四位年份过滤，按日期倒序返回 total 与 events。',
      input: z.object({
        vendor: z.string().optional().describe('厂商 slug 或名称（可选），例如 openai、阿里'),
        year: z.string().optional().describe('四位年份（可选），例如 2026'),
        limit: z.number().int().min(1).max(500).optional().describe('返回数量上限，默认 200，最大 500'),
      }),
      annotations: readOnlyAnnotations,
      output: timelineResultSchema,
      message: withMessage<TimelineResult>(timelineMessage),
      async run(input) {
        const vendorInput = input.vendor ? String(input.vendor) : undefined;
        if (vendorInput) {
          const resolvedVendor = await resolveVendorSlug(vendorInput);
          if (!resolvedVendor) {
            throw new Error(await vendorNotFoundMessage(vendorInput));
          }
        }
        return asResult(
          await getTimeline({
            vendor: vendorInput,
            year: input.year ? String(input.year) : undefined,
            limit: typeof input.limit === 'number' ? input.limit : undefined,
          }),
        );
      },
    },
    get_leaderboard: {
      description: '获取评测榜单，可指定分类 id 或中文名（如 overall、coding、综合、编程）；省略时返回全部分类，含排名、分数、指标、来源与快照日期。',
      input: z.object({
        category: z
          .string()
          .optional()
          .describe('榜单分类（可选）：overall/综合、coding/编程、reasoning/推理、math/数学、arena/对话偏好、agentic/智能体编程、multimodal/多模态理解、image/图像生成、video/视频生成'),
      }),
      annotations: readOnlyAnnotations,
      output: leaderboardResultSchema,
      message: withMessage<LeaderboardResult>(leaderboardMessage),
      async run(input) {
        const categoryInput = input.category ? String(input.category) : undefined;
        if (categoryInput && !normalizeLeaderboardCategory(categoryInput)) {
          throw new Error(leaderboardCategoryNotFoundMessage(categoryInput));
        }
        return asResult(await getLeaderboard(categoryInput));
      },
    },
    search_models: {
      description: '按关键词搜索模型，匹配名称、厂商名称、系列、简介与要点；返回匹配的 slug、名称、厂商、发布日期、简介与官方来源，用于确认模型 slug。',
      input: z.object({
        query: z.string().min(1).describe('搜索关键词，例如 GPT、Claude、Qwen、通义'),
        limit: z.number().int().min(1).max(50).optional().describe('返回数量上限，默认 12，最大 50'),
      }),
      annotations: readOnlyAnnotations,
      output: searchModelsResultSchema,
      message: withMessage<SearchModelsResult>(searchModelsMessage),
      async run(input) {
        return asResult(
          await searchModels(String(input.query), typeof input.limit === 'number' ? input.limit : 12),
        );
      },
    },
    collector_status: {
      description: '查看自动采集状态：是否正在运行、最近一次运行统计、各信息源最近成功时间与失败次数、待重试数量及自巡检时间。',
      input: toolInput,
      annotations: readOnlyAnnotations,
      output: collectorStatusSchema,
      message: withMessage<CollectorStatusResult>(collectorStatusMessage),
      async run() {
        return asResult({ ...(await getCollectorStatus()), selfCheck: selfCheckSnapshot() });
      },
    },
    open_view: {
      description: '在 TRAE 应用界面中打开指定页面，适合 Agent 给出结论后用户想直接查看页面（首页、厂商目录、某厂商详情、某模型详情、模型时间线、排行榜指定分类）。',
      input: z.object({
        view: z.string().min(1).describe('要打开的页面：home/首页、vendors/厂商、vendor/厂商详情、model/模型详情、timeline/时间线、leaderboard/排行榜'),
        slug: z.string().optional().describe('厂商或模型 slug/名称；view 为 vendor 或 model 时必填'),
        category: z.string().optional().describe('排行榜分类 id 或中文名（可选），例如 coding、综合；view 为 leaderboard 时使用'),
      }),
      ui: true,
      annotations: readOnlyAnnotations,
      output: openViewResultSchema,
      async run(input) {
        const view = normalizeView(String(input.view));
        if (!view) {
          throw new Error('不支持的页面视图。可用值：home（首页）、vendors（厂商）、vendor（厂商详情）、model（模型详情）、timeline（时间线）、leaderboard（排行榜）。');
        }
        const slugInput = input.slug ? String(input.slug) : '';
        if (view === 'vendor') {
          if (!slugInput) {
            throw new Error('打开厂商详情需要提供 slug（厂商 slug 或名称）。');
          }
          const detail = await getVendorDetail(slugInput);
          if (!detail) {
            throw new Error(await vendorNotFoundMessage(slugInput));
          }
          const slug = detail.vendor.slug;
          return asResult({
            view,
            slug,
            title: detail.vendor.name,
            href: `?page=vendor&slug=${encodeURIComponent(slug)}`,
            message: `已打开厂商「${detail.vendor.name}」页面。`,
          });
        }
        if (view === 'model') {
          if (!slugInput) {
            throw new Error('打开模型详情需要提供 slug（模型 slug 或名称）。');
          }
          const detail = await getModelDetail(slugInput);
          if (!detail) {
            throw new Error(await modelNotFoundMessage(slugInput));
          }
          const slug = detail.model.slug;
          return asResult({
            view,
            slug,
            title: detail.model.name,
            href: `?page=model&slug=${encodeURIComponent(slug)}`,
            message: `已打开模型「${detail.model.name}」页面。`,
          });
        }
        if (view === 'leaderboard') {
          let category = '';
          if (input.category) {
            const normalized = normalizeLeaderboardCategory(String(input.category));
            if (!normalized) {
              throw new Error(leaderboardCategoryNotFoundMessage(String(input.category)));
            }
            category = normalized;
          }
          const board = await getLeaderboard(category || undefined);
          const active = category ? board.categories[0] : undefined;
          if (category && !active) {
            throw new Error(leaderboardCategoryNotFoundMessage(category));
          }
          const title = active ? `${active.name}榜` : '模型排行榜';
          return asResult({
            view,
            category: category || undefined,
            title,
            href: category ? `?page=leaderboard&category=${encodeURIComponent(category)}` : '?page=leaderboard',
            message: category ? `已打开排行榜「${active?.name ?? category}」分类页面。` : '已打开模型排行榜页面。',
          });
        }
        if (view === 'vendors') {
          return asResult({
            view,
            title: '厂商目录',
            href: '?page=vendors',
            message: '已打开厂商目录页面。',
          });
        }
        if (view === 'timeline') {
          return asResult({
            view,
            title: '模型时间线',
            href: '?page=timeline',
            message: '已打开模型时间线页面。',
          });
        }
        return asResult({
          view: 'home',
          title: 'AIHUB 模型情报台',
          href: '?page=home',
          message: '已打开 AIHUB 首页。',
        });
      },
    },
    get_site_data: {
      description: '读取应用界面渲染所需的完整数据集：厂商、模型、时间线与榜单。',
      input: toolInput,
      visibility: ['app'],
      annotations: readOnlyAnnotations,
      output: siteDataSchema,
      async run() {
        return asResult(await getSiteData());
      },
    },
    refresh_data: {
      description: '同步从官方信息源采集并更新数据（可指定厂商 slug/名称，或 dryRun 只演练不写入）；耗时可能较长，仅在用户明确要求更新数据时调用，返回写入统计、失败列表与榜单刷新结果。',
      input: z.object({
        vendor: z.string().optional().describe('只采集该厂商（slug 或名称，可选），例如 openai、阿里'),
        dryRun: z.boolean().optional().describe('true 时只演练不写入，默认 false'),
      }),
      annotations: syncWriteAnnotations,
      output: refreshResultSchema,
      message: withMessage<RefreshResult>(refreshResultMessage),
      async run(input) {
        if (isCollecting()) {
          throw new Error(`已有采集任务正在运行（runId: ${currentRunId() ?? '未知'}），请先通过 collector_status 查看进度，完成后再试。`);
        }
        let vendorFilter: string | null = null;
        if (input.vendor) {
          const vendorInput = String(input.vendor);
          vendorFilter = await resolveVendorSlug(vendorInput);
          if (!vendorFilter) {
            throw new Error(await vendorNotFoundMessage(vendorInput));
          }
        }
        const outcome = await runCollection({
          vendorFilter,
          dryRun: Boolean(input.dryRun),
          runTimeoutSeconds: 240,
        });
        return asResult({
          runId: outcome.runId,
          startedAt: outcome.startedAt,
          finishedAt: outcome.finishedAt,
          persisted: outcome.persisted,
          dryRun: outcome.dryRun,
          aiEnabled: outcome.aiEnabled,
          totals: outcome.totals,
          notes: outcome.notes,
          failures: outcome.failures,
          leaderboard: outcome.leaderboard,
          message: outcome.persisted
            ? outcome.changes > 0
              ? `已写入 ${outcome.changes} 条变更`
              : '已更新排行榜快照'
            : outcome.persistenceNote,
        });
      },
    },
    start_refresh: {
      description: '在后台启动一次数据采集，立即返回；进度与结果通过采集状态查看。',
      input: z.object({
        vendor: z.string().optional().describe('只采集该厂商（slug 或名称，可选）'),
        dryRun: z.boolean().optional().describe('true 时只演练不写入，默认 false'),
      }),
      visibility: ['app'],
      annotations: syncWriteAnnotations,
      output: startRefreshResultSchema,
      async run(input) {
        if (isCollecting()) {
          return asResult({ started: false, running: true, runId: currentRunId() });
        }
        const vendorFilter = input.vendor ? await resolveVendorSlug(String(input.vendor)) : null;
        runCollection({
          vendorFilter,
          dryRun: Boolean(input.dryRun),
          runTimeoutSeconds: 900,
        }).catch(() => undefined);
        return asResult({ started: true, running: true });
      },
    },
  },

  routes(app) {
    // 没有外部定时器时的兜底：任意请求进来时检查数据是否过期，过期就后台补采（不阻塞响应）。
    app.use((_request, _response, next) => {
      void ensureFreshCollection();
      next();
    });

    app.get('/api/overview', (_request, response) => handleJson(response, () => getOverview()));
    app.get('/api/vendors', (_request, response) => handleJson(response, () => listVendors()));
    app.get('/api/vendor', (request, response) =>
      handleJson(response, async () => {
        const slug = queryValue(request, 'slug');
        return slug ? getVendorDetail(slug) : null;
      }),
    );
    app.get('/api/models', (request, response) =>
      handleJson(response, () =>
        listModels({
          vendor: queryValue(request, 'vendor'),
          category: queryValue(request, 'category'),
          query: queryValue(request, 'q'),
          limit: queryNumber(request, 'limit'),
        }),
      ),
    );
    app.get('/api/model', (request, response) =>
      handleJson(response, async () => {
        const slug = queryValue(request, 'slug');
        return slug ? getModelDetail(slug) : null;
      }),
    );
    app.get('/api/timeline', (request, response) =>
      handleJson(response, () =>
        getTimeline({
          vendor: queryValue(request, 'vendor'),
          year: queryValue(request, 'year'),
          limit: queryNumber(request, 'limit'),
        }),
      ),
    );
    app.get('/api/leaderboard', (request, response) =>
      handleJson(response, () => getLeaderboard(queryValue(request, 'category'))),
    );
    app.get('/api/search', (request, response) =>
      handleJson(response, async () => {
        const query = queryValue(request, 'q') ?? '';
        return searchModels(query, queryNumber(request, 'limit') ?? 12);
      }),
    );
    app.get('/api/collector/status', (_request, response) =>
      handleJson(response, async () => ({
        ...(await getCollectorStatus()),
        selfCheck: selfCheckSnapshot(),
      })),
    );
    app.get('/api/state', (_request, response) => handleJson(response, () => buildState()));
    app.get('/api/site-data', (_request, response) => handleJson(response, () => getSiteData()));

    app.post('/api/collector/refresh', async (request, response) => {
      if (isCollecting()) {
        response.status(202).json({ started: false, running: true, runId: currentRunId() });
        return;
      }
      if (Date.now() - lastRefreshAt < 60_000) {
        response.status(429).json({ error: 'rate_limited' });
        return;
      }
      lastRefreshAt = Date.now();
      const body = (request.body ?? {}) as { vendor?: unknown; dryRun?: unknown };
      const vendor = typeof body.vendor === 'string' ? body.vendor : null;
      const dryRun = body.dryRun === true;
      runCollection({ vendorFilter: vendor, dryRun, runTimeoutSeconds: 900 }).catch(() => undefined);
      response.status(202).json({ started: true, running: true });
    });
  },
});
