export interface CollectorSettings {
  userAgent: string;
  timeout: number;
  maxRetries: number;
  hostDelay: number;
  maxItemsPerSource: number;
  sourceTimeout: number;
  runTimeout: number;
  lookbackDays: number;
  staleHours: number;
  autoRefreshHours: number;
  maxResponseBytes: number;
  respectRobots: boolean;
  aiApiBase: string;
  aiApiKey: string;
  aiModel: string;
  aiTimeout: number;
  githubToken: string;
  useAi: boolean;
  dryRun: boolean;
}

function envInt(name: string, fallback: number): number {
  const value = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(value) ? value : fallback;
}

function envFloat(name: string, fallback: number): number {
  const value = Number.parseFloat(process.env[name] ?? '');
  return Number.isFinite(value) ? value : fallback;
}

export function loadSettings(overrides: Partial<CollectorSettings> = {}): CollectorSettings {
  const settings: CollectorSettings = {
    userAgent: process.env.AIHUB_USER_AGENT || 'AIHUB-Collector/1.0 (official-source-only)',
    timeout: envInt('AIHUB_TIMEOUT', 12),
    maxRetries: envInt('AIHUB_MAX_RETRIES', 2),
    hostDelay: envFloat('AIHUB_HOST_DELAY', 0.6),
    maxItemsPerSource: envInt('AIHUB_MAX_ITEMS', 5),
    sourceTimeout: envInt('AIHUB_SOURCE_TIMEOUT', 120),
    runTimeout: envInt('AIHUB_RUN_TIMEOUT', 600),
    lookbackDays: envInt('AIHUB_LOOKBACK_DAYS', 180),
    staleHours: envInt('AIHUB_STALE_HOURS', 72),
    autoRefreshHours: envInt('AIHUB_AUTO_REFRESH_HOURS', 20),
    maxResponseBytes: envInt('AIHUB_MAX_RESPONSE_BYTES', 4_000_000),
    respectRobots: process.env.AIHUB_RESPECT_ROBOTS !== '0',
    aiApiBase: (process.env.AI_API_BASE || '').replace(/\/+$/, ''),
    aiApiKey: process.env.AI_API_KEY || '',
    aiModel: process.env.AI_MODEL || '',
    aiTimeout: envInt('AI_TIMEOUT', 60),
    githubToken: process.env.AIHUB_GITHUB_KEY || process.env.GITHUB_TOKEN || '',
    useAi: process.env.AIHUB_USE_AI !== '0',
    dryRun: false,
    ...overrides,
  };
  return settings;
}

export function aiEnabled(settings: CollectorSettings): boolean {
  return Boolean(settings.useAi && settings.aiApiKey && settings.aiModel && settings.aiApiBase);
}
