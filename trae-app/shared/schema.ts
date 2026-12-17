import { z } from 'zod';

/** 页面共享状态：只保存数据集概要，详细数据由业务工具/接口按需读取。 */
export const stateSchema = z.object({
  updatedAt: z.string().max(64),
  vendors: z.number().int().nonnegative(),
  models: z.number().int().nonnegative(),
  events: z.number().int().nonnegative(),
  lastRunAt: z.string().max(64),
  persistence: z.boolean(),
});

export type AppState = z.infer<typeof stateSchema>;

export const initial: AppState = {
  updatedAt: '',
  vendors: 0,
  models: 0,
  events: 0,
  lastRunAt: '',
  persistence: false,
};

export const modelScoreSchema = z.object({
  categoryId: z.string(),
  category: z.string(),
  unit: z.string(),
  score: z.number().nullable(),
  rank: z.number().nullable(),
});

export const vendorSchema = z.object({
  slug: z.string(),
  name: z.string(),
  region: z.string(),
  founded: z.string(),
  website: z.string(),
  modelsPage: z.string(),
  summary: z.string(),
  highlights: z.array(z.string()),
  sourceName: z.string(),
  sourceUrl: z.string(),
});

export const modelSchema = z.object({
  slug: z.string(),
  name: z.string(),
  vendor: z.string(),
  releaseDate: z.string(),
  summary: z.string(),
  highlights: z.array(z.string()),
  specs: z.record(z.string(), z.string()).optional(),
  specsSource: z.string().optional(),
  officialUrl: z.string(),
  sourceName: z.string(),
  series: z.string().optional(),
  category: z.string().optional(),
  releaseType: z.string().optional(),
  openWeights: z.boolean().optional(),
});

export const timelineEventSchema = z.object({
  id: z.string(),
  name: z.string(),
  originalTitle: z.string().optional(),
  vendor: z.string(),
  date: z.string(),
  summary: z.string(),
  sourceName: z.string(),
  sourceUrl: z.string(),
  modelSlug: z.string().optional(),
  type: z.string().optional(),
});

export const leaderboardEntrySchema = z.object({
  model: z.string(),
  vendor: z.string(),
  variant: z.string().optional(),
  score: z.number().nullable(),
  ci: z.string().optional(),
  openWeights: z.boolean().optional(),
  modelSlug: z.string().optional(),
  note: z.string().optional(),
});

export const leaderboardCategorySchema = z.object({
  id: z.string(),
  name: z.string(),
  metric: z.string(),
  unit: z.string(),
  available: z.boolean(),
  sourceName: z.string(),
  sourceUrl: z.string(),
  snapshotDate: z.string(),
  note: z.string(),
  entries: z.array(leaderboardEntrySchema),
});

export const overviewSchema = z.object({
  updatedAt: z.string(),
  lastRunAt: z.string(),
  persistence: z.boolean(),
  stats: z.object({
    vendors: z.number(),
    models: z.number(),
    events: z.number(),
    leaderboardEntries: z.number(),
  }),
  latest: z.array(timelineEventSchema),
  vendors: z.array(vendorSchema.extend({
    modelCount: z.number(),
    latestDate: z.string(),
    bestScore: z.number().nullable(),
    bestModel: z.string().nullable(),
  })),
  top: z.array(z.object({
    rank: z.number().nullable(),
    model: z.string(),
    vendor: z.string(),
    score: z.number().nullable(),
    modelSlug: z.string().optional(),
  })),
});

export const vendorListSchema = z.object({
  vendors: z.array(vendorSchema.extend({
    modelCount: z.number(),
    latestDate: z.string(),
    bestScore: z.number().nullable(),
    bestModel: z.string().nullable(),
  })),
});

export const vendorDetailSchema = z.object({
  vendor: vendorSchema,
  models: z.array(modelSchema),
  events: z.array(timelineEventSchema),
  leaderboard: z.array(z.object({
    model: z.string(),
    overall: z.number().nullable(),
    scores: z.array(z.object({ category: z.string(), score: z.number() })),
    openWeights: z.boolean(),
  })),
});

export const modelListSchema = z.object({
  total: z.number(),
  models: z.array(modelSchema.extend({
    vendorName: z.string().optional(),
  })),
});

export const modelDetailSchema = z.object({
  model: modelSchema,
  vendor: vendorSchema.optional(),
  events: z.array(timelineEventSchema),
  scores: z.array(modelScoreSchema),
});

export const timelineResultSchema = z.object({
  total: z.number(),
  events: z.array(timelineEventSchema.extend({
    vendorName: z.string().optional(),
    modelName: z.string().optional(),
  })),
});

export const leaderboardResultSchema = z.object({
  updatedAt: z.string(),
  note: z.string(),
  categories: z.array(z.object({
    id: z.string(),
    name: z.string(),
    metric: z.string(),
    unit: z.string(),
    available: z.boolean(),
    sourceName: z.string(),
    sourceUrl: z.string(),
    snapshotDate: z.string(),
    note: z.string(),
    entries: z.array(leaderboardEntrySchema.extend({
      rank: z.number().nullable(),
    })),
  })),
});

export const selfCheckSchema = z.object({
  intervalSeconds: z.number(),
  startedAt: z.string().nullable(),
  lastCheckAt: z.string().nullable(),
  nextCheckAt: z.string().nullable(),
});

export const collectorStatusSchema = z.object({
  persistence: z.boolean(),
  running: z.boolean(),
  updatedAt: z.string(),
  selfCheck: selfCheckSchema.optional(),
  lastRun: z.object({
    runId: z.string(),
    startedAt: z.string(),
    finishedAt: z.string(),
    dryRun: z.boolean(),
    aiEnabled: z.boolean(),
    totals: z.record(z.string(), z.number()),
    status: z.string(),
    vendorFilter: z.string().nullable(),
    leaderboard: z.object({
      changed: z.boolean(),
      updatedAt: z.string(),
      categories: z.array(z.object({
        id: z.string(),
        status: z.string(),
        snapshotDate: z.string(),
        entries: z.number(),
        message: z.string().optional(),
      })),
    }).optional(),
  }).nullable(),
  sources: z.array(z.object({
    id: z.string(),
    vendor: z.string(),
    name: z.string(),
    enabled: z.boolean(),
    lastSuccessAt: z.string().nullable(),
    lastCheckedAt: z.string().nullable(),
    consecutiveFailures: z.number(),
    lastError: z.string().nullable(),
    health: z.string().optional(),
    issues: z.array(z.string()).optional(),
  })),
  pending: z.number(),
  stale: z.array(z.object({
    sourceId: z.string(),
    vendor: z.string(),
    lastSuccessAt: z.string().nullable(),
    consecutiveFailures: z.number(),
  })),
});

export const refreshResultSchema = z.object({
  runId: z.string(),
  startedAt: z.string(),
  finishedAt: z.string(),
  persisted: z.boolean(),
  dryRun: z.boolean(),
  aiEnabled: z.boolean(),
  totals: z.record(z.string(), z.number()),
  notes: z.array(z.string()),
  failures: z.array(z.string()),
  leaderboard: z.object({
    changed: z.boolean(),
    updatedAt: z.string(),
    categories: z.array(z.object({
      id: z.string(),
      status: z.string(),
      snapshotDate: z.string(),
      entries: z.number(),
      message: z.string().optional(),
    })),
  }).optional(),
  message: z.string(),
});

export const searchModelsResultSchema = z.object({
  total: z.number(),
  models: z.array(z.object({
    slug: z.string(),
    name: z.string(),
    vendor: z.string(),
    vendorName: z.string(),
    releaseDate: z.string(),
    summary: z.string(),
    officialUrl: z.string(),
  })),
});

export const compareModelsResultSchema = z.object({
  updatedAt: z.string(),
  models: z.array(z.object({
    slug: z.string(),
    name: z.string(),
    vendor: z.string(),
    vendorName: z.string(),
    releaseDate: z.string(),
    category: z.string().nullable(),
    releaseType: z.string().nullable(),
    openWeights: z.boolean(),
    summary: z.string(),
    specs: z.record(z.string(), z.string()),
    officialUrl: z.string(),
    sourceName: z.string(),
    scores: z.array(modelScoreSchema),
  })),
  missing: z.array(z.string()),
});

export const workshopResultSchema = z.object({
  updatedAt: z.string(),
  note: z.string(),
  categories: z.array(z.object({
    id: z.string(),
    name: z.string(),
    summary: z.string().optional(),
    itemCount: z.number(),
  })),
  total: z.number(),
  items: z.array(z.object({
    id: z.string(),
    name: z.string(),
    url: z.string(),
    category: z.string(),
    categoryName: z.string(),
    summary: z.string().optional(),
    tags: z.array(z.string()).optional(),
    logo: z.string().optional(),
  })),
});

export const siteDataSchema = z.object({
  updatedAt: z.string(),
  note: z.string(),
  vendors: z.array(vendorSchema),
  models: z.array(modelSchema),
  timeline: z.array(timelineEventSchema),
  categories: z.array(leaderboardCategorySchema),
});

export const startRefreshResultSchema = z.object({
  started: z.boolean(),
  running: z.boolean(),
  runId: z.string().optional(),
});
