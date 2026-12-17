/** 信息源健康：按最近 7 天运行记录识别持续失败、反复不可用与缺日期问题。 */

export const RUN_WINDOW_DAYS = 7;
export const MAX_RUN_HISTORY = 60;
/** 连续失败达到该次数即视为 failing（与 AIHOT 的 5 次口径一致） */
export const FAILING_CONSECUTIVE = 5;

const TRANSIENT_ERROR =
  /(fetch failed|URLError|timed out|timeout|aborted|network|DNS|ENOTFOUND|ECONN|connection|socket|RemoteDisconnected|HTTP \d{3}|robots\.txt|ssl|proxy)/i;

export interface CollectorRunRecord {
  at: string;
  status: string;
  discovered: number;
  admitted: number;
  fetched: number;
  candidates: number;
  rejected: number;
  undated: number;
  transient: boolean;
  unusable: boolean;
  error: string | null;
}

export interface SourceHealthSummary {
  status: 'ok' | 'failing' | 'unstable' | 'undated';
  issues: string[];
  runs7d: number;
  failures7d: number;
  unusable7d: number;
  undated7d: number;
}

export interface HealthRunInput {
  status: string;
  discovered: number;
  admitted: number;
  fetched: number;
  candidates: number;
  rejected: number;
  undated: number;
  errors: string[];
  finishedAt: string;
}

export function isTransientError(error: string | null | undefined): boolean {
  return TRANSIENT_ERROR.test(error ?? '');
}

export function buildRunRecord(result: HealthRunInput): CollectorRunRecord {
  const errorText = result.status !== 'ok' ? result.errors.slice(0, 3).join('; ') : '';
  const transient = result.status !== 'ok' && isTransientError(errorText);
  const unusable = result.status === 'error' && !transient;
  return {
    at: result.finishedAt,
    status: result.status,
    discovered: result.discovered,
    admitted: result.admitted,
    fetched: result.fetched,
    candidates: result.candidates,
    rejected: result.rejected,
    undated: result.undated,
    transient,
    unusable,
    error: errorText ? errorText.slice(0, 200) : null,
  };
}

export function appendRun(runs: unknown, record: CollectorRunRecord): CollectorRunRecord[] {
  const list = Array.isArray(runs) ? (runs as CollectorRunRecord[]) : [];
  return [...list, record].slice(-MAX_RUN_HISTORY);
}

export function computeHealth(
  entry: { consecutiveFailures?: number; runs?: CollectorRunRecord[] },
  now = Date.now(),
): SourceHealthSummary {
  const cutoff = now - RUN_WINDOW_DAYS * 86400_000;
  const runs = (entry.runs ?? []).filter((record) => {
    if (!record || typeof record.at !== 'string') {
      return false;
    }
    const at = Date.parse(record.at);
    return Number.isFinite(at) && at >= cutoff;
  });
  const total = runs.length;
  const failures = runs.filter((record) => record.status === 'error').length;
  const unusable = runs.filter((record) => record.unusable).length;
  const undated = runs.reduce((sum, record) => sum + Number(record.undated || 0), 0);
  const consecutive = Number(entry.consecutiveFailures ?? 0);
  const issues: string[] = [];
  if (consecutive >= FAILING_CONSECUTIVE) {
    issues.push('failing');
  }
  if (!issues.includes('failing') && unusable >= 5 && total > 0 && unusable / total >= 0.1) {
    issues.push('unstable');
  }
  if (undated > 0) {
    issues.push('undated');
  }
  const status = issues.includes('failing')
    ? 'failing'
    : issues.includes('unstable')
      ? 'unstable'
      : issues.includes('undated')
        ? 'undated'
        : 'ok';
  return { status, issues, runs7d: total, failures7d: failures, unusable7d: unusable, undated7d: undated };
}
