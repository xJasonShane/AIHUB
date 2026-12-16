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
  listWorkshop,
  searchModels,
} from './analytics.js';
import { ensureFreshCollection, isCollecting, currentRunId, runCollection } from './collector/pipeline.js';
import { initial, stateSchema } from '../shared/schema.js';

const toolInput = z.object({});

/** 进程内自巡检的唤醒间隔：每次只比对数据水位，未过期不做任何采集。 */
const SELF_CHECK_INTERVAL_MS = 5 * 60_000;

let lastRefreshAt = 0;
/** 自巡检引擎在本实例里的启动与最近唤醒时间，用于确认引擎在线（按实例计）。 */
let selfCheckStartedAt = 0;
let selfCheckAt = 0;

function asResult(value: unknown): Record<string, unknown> {
  return value as Record<string, unknown>;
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
      description: '获取 AIHUB 概览：厂商/模型/时间线统计、最新发布、综合榜前五。',
      input: toolInput,
      annotations: { readOnlyHint: true, destructiveHint: false },
      output: z.object({}).passthrough(),
      async run() {
        return asResult(await getOverview());
      },
    },
    list_vendors: {
      description: '列出全部 AI 厂商及其模型数量、最近发布日期与综合榜最佳成绩。',
      input: toolInput,
      annotations: { readOnlyHint: true, destructiveHint: false },
      output: z.object({}).passthrough(),
      async run() {
        return asResult(await listVendors());
      },
    },
    get_vendor: {
      description: '按厂商 slug 查询厂商详情，包括模型列表、时间线记录与榜单成绩。',
      input: z.object({ slug: z.string().min(1) }),
      annotations: { readOnlyHint: true, destructiveHint: false },
      output: z.object({}).passthrough(),
      async run(input) {
        const detail = await getVendorDetail(String(input.slug));
        if (!detail) {
          throw new Error(`未找到厂商: ${String(input.slug)}`);
        }
        return asResult(detail);
      },
    },
    list_models: {
      description: '查询模型列表，可按厂商、类别和关键词过滤，按发布日期倒序。',
      input: z.object({
        vendor: z.string().optional(),
        category: z.string().optional(),
        query: z.string().optional(),
        limit: z.number().int().min(1).max(400).optional(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false },
      output: z.object({}).passthrough(),
      async run(input) {
        return asResult(
          await listModels({
            vendor: input.vendor ? String(input.vendor) : undefined,
            category: input.category ? String(input.category) : undefined,
            query: input.query ? String(input.query) : undefined,
            limit: typeof input.limit === 'number' ? input.limit : undefined,
          }),
        );
      },
    },
    get_model: {
      description: '按模型 slug 查询模型详情、发布时间线、所属厂商与各榜单得分。',
      input: z.object({ slug: z.string().min(1) }),
      annotations: { readOnlyHint: true, destructiveHint: false },
      output: z.object({}).passthrough(),
      async run(input) {
        const detail = await getModelDetail(String(input.slug));
        if (!detail) {
          throw new Error(`未找到模型: ${String(input.slug)}`);
        }
        return asResult(detail);
      },
    },
    compare_models: {
      description: '对比多个模型的基础信息、关键参数与各榜单得分/排名，最多 8 个模型。',
      input: z.object({ slugs: z.array(z.string().min(1)).min(2).max(8) }),
      annotations: { readOnlyHint: true, destructiveHint: false },
      output: z.object({}).passthrough(),
      async run(input) {
        return asResult(await compareModels((input.slugs as string[]).map((slug) => String(slug))));
      },
    },
    get_timeline: {
      description: '查询模型发布时间线，可按厂商 slug 或年份过滤。',
      input: z.object({
        vendor: z.string().optional(),
        year: z.string().optional(),
        limit: z.number().int().min(1).max(500).optional(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false },
      output: z.object({}).passthrough(),
      async run(input) {
        return asResult(
          await getTimeline({
            vendor: input.vendor ? String(input.vendor) : undefined,
            year: input.year ? String(input.year) : undefined,
            limit: typeof input.limit === 'number' ? input.limit : undefined,
          }),
        );
      },
    },
    get_leaderboard: {
      description: '获取评测榜单，可指定分类 id（如 overall、coding），返回排名、分数与来源。',
      input: z.object({ category: z.string().optional() }),
      annotations: { readOnlyHint: true, destructiveHint: false },
      output: z.object({}).passthrough(),
      async run(input) {
        return asResult(await getLeaderboard(input.category ? String(input.category) : undefined));
      },
    },
    list_workshop: {
      description: '查询 AI 工坊的站点导航目录，可按分类 id 或关键词过滤，返回分类与站点链接。',
      input: z.object({ category: z.string().optional(), query: z.string().optional() }),
      annotations: { readOnlyHint: true, destructiveHint: false },
      output: z.object({}).passthrough(),
      async run(input) {
        return asResult(
          listWorkshop({
            category: input.category ? String(input.category) : undefined,
            query: input.query ? String(input.query) : undefined,
          }),
        );
      },
    },
    search_models: {
      description: '按关键词搜索模型，返回匹配模型的 slug、厂商、发布日期与官方来源。',
      input: z.object({ query: z.string().min(1), limit: z.number().int().min(1).max(50).optional() }),
      annotations: { readOnlyHint: true, destructiveHint: false },
      output: z.object({}).passthrough(),
      async run(input) {
        return asResult(
          await searchModels(String(input.query), typeof input.limit === 'number' ? input.limit : 12),
        );
      },
    },
    collector_status: {
      description: '查看自动采集状态：最近一次运行统计、各信息源最近成功时间、待重试数量与自巡检引擎状态。',
      input: toolInput,
      annotations: { readOnlyHint: true, destructiveHint: false },
      output: z.object({}).passthrough(),
      async run() {
        return asResult({ ...(await getCollectorStatus()), selfCheck: selfCheckSnapshot() });
      },
    },
    get_site_data: {
      description: '读取应用界面渲染所需的完整数据集：厂商、模型、时间线与榜单。',
      input: toolInput,
      visibility: ['app'],
      annotations: { readOnlyHint: true, destructiveHint: false },
      output: z.object({}).passthrough(),
      async run() {
        return asResult(await getSiteData());
      },
    },
    refresh_data: {
      description: '立刻从官方信息源采集并更新数据（可指定厂商 slug，或 dryRun 只演练不写入）。',
      input: z.object({
        vendor: z.string().optional(),
        dryRun: z.boolean().optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false },
      output: z.object({}).passthrough(),
      async run(input) {
        const outcome = await runCollection({
          vendorFilter: input.vendor ? String(input.vendor) : null,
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
          message: outcome.persisted
            ? `已写入 ${outcome.changes} 条变更`
            : outcome.persistenceNote,
        });
      },
    },
    start_refresh: {
      description: '在后台启动一次数据采集，立即返回；进度与结果通过采集状态查看。',
      input: z.object({
        vendor: z.string().optional(),
        dryRun: z.boolean().optional(),
      }),
      visibility: ['app'],
      annotations: { readOnlyHint: false, destructiveHint: false },
      output: z.object({}).passthrough(),
      async run(input) {
        if (isCollecting()) {
          return asResult({ started: false, running: true, runId: currentRunId() });
        }
        runCollection({
          vendorFilter: input.vendor ? String(input.vendor) : null,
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
