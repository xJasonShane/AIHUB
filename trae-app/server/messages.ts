/** 面向 Agent 的工具文本摘要：把结构化结果压成简洁可读的文本，完整数据仍在 structuredContent。 */

import type { z } from 'zod';
import type {
  collectorStatusSchema,
  compareModelsResultSchema,
  leaderboardResultSchema,
  modelDetailSchema,
  modelListSchema,
  overviewSchema,
  refreshResultSchema,
  searchModelsResultSchema,
  timelineResultSchema,
  vendorDetailSchema,
  vendorListSchema,
} from '../shared/schema.js';

export type OverviewResult = z.infer<typeof overviewSchema>;
export type VendorListResult = z.infer<typeof vendorListSchema>;
export type VendorDetailResult = z.infer<typeof vendorDetailSchema>;
export type ModelListResult = z.infer<typeof modelListSchema>;
export type ModelDetailResult = z.infer<typeof modelDetailSchema>;
export type CompareModelsResult = z.infer<typeof compareModelsResultSchema>;
export type TimelineResult = z.infer<typeof timelineResultSchema>;
export type LeaderboardResult = z.infer<typeof leaderboardResultSchema>;
export type CollectorStatusResult = z.infer<typeof collectorStatusSchema>;
export type RefreshResult = z.infer<typeof refreshResultSchema>;
export type SearchModelsResult = z.infer<typeof searchModelsResultSchema>;

const MAX_TIMELINE_LINES = 60;
const MAX_LEADERBOARD_ALL_LINES = 10;

function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function scoreText(score: number | null, unit?: string): string {
  if (score === null) {
    return '暂无评分';
  }
  if (!unit) {
    return String(score);
  }
  return unit.startsWith('%') ? `${score}%` : `${score} ${unit}`;
}

function rankText(rank: number | null): string {
  return rank === null ? '未排名' : `第 ${rank} 名`;
}

export function overviewMessage(data: OverviewResult): string {
  const lines: string[] = [];
  lines.push(`AIHUB 数据快照：${data.updatedAt || '未知'}；最近采集：${data.lastRunAt || '暂无记录'}；持久化：${data.persistence ? '已连接' : '未连接（当前为构建快照）'}`);
  lines.push(
    `统计：厂商 ${data.stats.vendors} 家 · 模型 ${data.stats.models} 个 · 时间线 ${data.stats.events} 条 · 榜单条目 ${data.stats.leaderboardEntries} 条`,
  );
  lines.push('综合榜前 5：');
  if (data.top.length === 0) {
    lines.push('- 暂无榜单数据');
  } else {
    data.top.forEach((entry, index) => {
      lines.push(
        `${entry.rank ?? index + 1}. ${entry.model}（${entry.vendor}） ${scoreText(entry.score)}${entry.modelSlug ? ` [slug: ${entry.modelSlug}]` : ''}`,
      );
    });
  }
  lines.push(`最近发布（${data.latest.length} 条）：`);
  if (data.latest.length === 0) {
    lines.push('- 暂无发布记录');
  } else {
    data.latest.forEach((event) => {
      lines.push(`- ${event.date} | ${event.name} | ${event.vendor} | ${event.sourceName}`);
    });
  }
  lines.push(`厂商概览（${data.vendors.length} 家）：`);
  data.vendors.forEach((vendor) => {
    const best = vendor.bestScore === null
      ? '无榜单成绩'
      : `综合最佳 ${scoreText(vendor.bestScore)}${vendor.bestModel ? `（${vendor.bestModel}）` : ''}`;
    lines.push(
      `- ${vendor.slug} | ${vendor.name} | 模型 ${vendor.modelCount} | 最近发布 ${vendor.latestDate || '—'} | ${best}`,
    );
  });
  return lines.join('\n');
}

export function vendorListMessage(data: VendorListResult): string {
  const lines = [`共 ${data.vendors.length} 家厂商：`];
  data.vendors.forEach((vendor) => {
    const best = vendor.bestScore === null
      ? '无榜单成绩'
      : `综合最佳 ${scoreText(vendor.bestScore)}${vendor.bestModel ? `（${vendor.bestModel}）` : ''}`;
    lines.push(
      `- ${vendor.slug} | ${vendor.name} | ${vendor.region} | 模型 ${vendor.modelCount} | 最近发布 ${vendor.latestDate || '—'} | ${best} | 来源 ${vendor.sourceName}`,
    );
  });
  return lines.join('\n');
}

export function vendorDetailMessage(data: VendorDetailResult): string {
  const vendor = data.vendor;
  const lines: string[] = [];
  lines.push(`${vendor.name}（slug: ${vendor.slug}）`);
  lines.push(`地区：${vendor.region || '—'}；成立：${vendor.founded || '—'}；官网：${vendor.website || '—'}`);
  lines.push(`简介：${vendor.summary}`);
  if (vendor.highlights.length > 0) {
    lines.push(`要点：${vendor.highlights.join('；')}`);
  }
  lines.push(`来源：${vendor.sourceName} ${vendor.sourceUrl}`);
  lines.push(`模型（${data.models.length} 个，按发布日期倒序）：`);
  data.models.forEach((model) => {
    const tags = [
      model.category ?? '—',
      model.releaseType ?? '—',
      model.openWeights ? '开放权重' : '闭源',
    ].join(' / ');
    lines.push(
      `- ${model.releaseDate || '—'} | ${model.name}（slug: ${model.slug}）| ${tags} | ${clip(model.summary, 60)} | ${model.officialUrl}`,
    );
  });
  lines.push(`时间线记录（共 ${data.events.length} 条，显示前 ${Math.min(data.events.length, 8)} 条）：`);
  data.events.slice(0, 8).forEach((event) => {
    lines.push(`- ${event.date} | ${event.name} | ${event.type ?? '—'} | ${event.sourceName} ${event.sourceUrl}`);
  });
  lines.push(`榜单成绩（${data.leaderboard.length} 个模型）：`);
  if (data.leaderboard.length === 0) {
    lines.push('- 暂无榜单记录');
  } else {
    data.leaderboard.forEach((entry) => {
      const scores = entry.scores.map((score) => `${score.category} ${score.score}`).join('；');
      lines.push(
        `- ${entry.model} | 综合 ${entry.overall === null ? '暂无评分' : entry.overall}${scores ? ` | ${scores}` : ''}${entry.openWeights ? ' | 开放权重' : ''}`,
      );
    });
  }
  return lines.join('\n');
}

export function modelListMessage(data: ModelListResult): string {
  const lines = [`共匹配 ${data.total} 个模型，返回前 ${data.models.length} 个（按发布日期倒序）：`];
  data.models.forEach((model) => {
    const tags = [
      model.vendorName ?? model.vendor,
      model.category ?? '—',
      model.releaseType ?? '—',
      model.openWeights ? '开放权重' : '闭源',
    ].join(' / ');
    lines.push(
      `- ${model.releaseDate || '—'} | ${model.name}（slug: ${model.slug}）| ${tags} | ${clip(model.summary, 60)} | ${model.officialUrl}`,
    );
  });
  if (data.total > data.models.length) {
    lines.push(`提示：还有 ${data.total - data.models.length} 个模型未返回，可增大 limit 或收窄 vendor/category/query 条件。`);
  }
  return lines.join('\n');
}

export function modelDetailMessage(data: ModelDetailResult): string {
  const model = data.model;
  const lines: string[] = [];
  lines.push(`${model.name}（slug: ${model.slug}）`);
  lines.push(
    `厂商：${data.vendor ? `${data.vendor.name}（${model.vendor}）` : model.vendor}；发布日期：${model.releaseDate || '—'}；类别：${model.category ?? '—'}；系列：${model.series ?? '—'}；发布类型：${model.releaseType ?? '—'}；开放权重：${model.openWeights ? '是' : '否'}`,
  );
  lines.push(`简介：${model.summary}`);
  if (model.highlights.length > 0) {
    lines.push(`要点：${model.highlights.join('；')}`);
  }
  const specs = Object.entries(model.specs ?? {});
  if (specs.length > 0) {
    lines.push(`关键参数：${specs.map(([key, value]) => `${key}：${value}`).join('；')}`);
  }
  lines.push(`官方来源：${model.sourceName} ${model.officialUrl}`);
  if (data.scores.length === 0) {
    lines.push('榜单成绩：暂无评分');
  } else {
    lines.push('榜单成绩：');
    data.scores.forEach((score) => {
      lines.push(
        `- ${score.category}（${score.categoryId}）：${scoreText(score.score, score.unit)}，${rankText(score.rank)}`,
      );
    });
  }
  lines.push(`相关时间线（${data.events.length} 条）：`);
  data.events.slice(0, 10).forEach((event) => {
    lines.push(`- ${event.date} | ${event.name} | ${event.type ?? '—'} | ${event.sourceName} ${event.sourceUrl}`);
  });
  return lines.join('\n');
}

export function compareModelsMessage(data: CompareModelsResult): string {
  const lines = [`模型对比（数据快照：${data.updatedAt || '未知'}）：`];
  data.models.forEach((model) => {
    lines.push(`## ${model.name}（slug: ${model.slug}）`);
    lines.push(
      `厂商：${model.vendorName}；发布日期：${model.releaseDate || '—'}；类别：${model.category ?? '—'}；发布类型：${model.releaseType ?? '—'}；开放权重：${model.openWeights ? '是' : '否'}`,
    );
    lines.push(`简介：${model.summary}`);
    const specs = Object.entries(model.specs);
    if (specs.length > 0) {
      lines.push(`参数：${specs.map(([key, value]) => `${key}: ${value}`).join('；')}`);
    }
    if (model.scores.length === 0) {
      lines.push('榜单：暂无评分');
    } else {
      lines.push(
        `榜单：${model.scores
          .map((score) => `${score.category} ${scoreText(score.score, score.unit)}（${rankText(score.rank)}）`)
          .join('；')}`,
      );
    }
    lines.push(`来源：${model.sourceName} ${model.officialUrl}`);
  });
  if (data.missing.length > 0) {
    lines.push(`未找到：${data.missing.join('、')}（可用 search_models 确认 slug 后重试）`);
  }
  return lines.join('\n');
}

export function timelineMessage(data: TimelineResult): string {
  const shown = data.events.slice(0, MAX_TIMELINE_LINES);
  const lines = [`共 ${data.total} 条发布记录，返回 ${data.events.length} 条（按日期倒序，显示前 ${shown.length} 条）：`];
  shown.forEach((event) => {
    const model = event.modelName ?? event.modelSlug ?? '—';
    lines.push(
      `- ${event.date} | ${event.name} | ${event.vendorName ?? event.vendor} | ${event.type ?? '—'} | 模型 ${model} | ${event.sourceName} ${event.sourceUrl}`,
    );
  });
  if (data.total > shown.length) {
    lines.push(`提示：另有 ${data.total - shown.length} 条未显示，可用 vendor / year 收窄或调小 limit。`);
  }
  return lines.join('\n');
}

export function leaderboardMessage(data: LeaderboardResult): string {
  const lines: string[] = [`榜单数据快照：${data.updatedAt || '未知'}；${data.note}`];
  if (data.categories.length === 0) {
    lines.push('未找到对应榜单分类，可用分类 id：overall、coding、reasoning、math、arena、agentic、multimodal、image、video。');
    return lines.join('\n');
  }
  const single = data.categories.length === 1;
  data.categories.forEach((category) => {
    lines.push(`## ${category.name}（${category.id}）`);
    if (!category.available) {
      lines.push(`暂无数据${category.note ? `：${category.note}` : ''}`);
      return;
    }
    lines.push(
      `指标：${category.metric}${category.unit ? `；单位：${category.unit}` : ''}；快照：${category.snapshotDate || '—'}；来源：${category.sourceName} ${category.sourceUrl}`,
    );
    const entries = single ? category.entries : category.entries.slice(0, MAX_LEADERBOARD_ALL_LINES);
    entries.forEach((entry, index) => {
      const extras = [
        entry.ci ? `CI ${entry.ci}` : '',
        entry.openWeights ? '开放权重' : '',
        entry.modelSlug ? `slug: ${entry.modelSlug}` : '',
        entry.note ? `备注：${entry.note}` : '',
      ].filter(Boolean);
      lines.push(
        `- ${entry.rank ?? index + 1}. ${entry.model}（${entry.vendor}）${scoreText(entry.score, category.unit)}${extras.length > 0 ? ` | ${extras.join(' | ')}` : ''}`,
      );
    });
    if (!single && category.entries.length > entries.length) {
      lines.push(`（共 ${category.entries.length} 条，显示前 ${entries.length} 条；指定 category=${category.id} 可查看完整榜单）`);
    }
  });
  return lines.join('\n');
}

export function searchModelsMessage(data: SearchModelsResult): string {
  const lines = [`找到 ${data.total} 个匹配模型，返回 ${data.models.length} 个：`];
  data.models.forEach((model) => {
    lines.push(
      `- ${model.name}（slug: ${model.slug}）| ${model.vendorName} | ${model.releaseDate || '—'} | ${clip(model.summary, 60)} | ${model.officialUrl}`,
    );
  });
  if (data.total > data.models.length) {
    lines.push(`提示：可增大 limit 查看其余 ${data.total - data.models.length} 个结果。`);
  }
  return lines.join('\n');
}

export function collectorStatusMessage(data: CollectorStatusResult): string {
  const lines: string[] = [];
  lines.push(
    `采集状态：${data.running ? '正在运行' : '空闲'}；数据快照：${data.updatedAt || '未知'}；持久化：${data.persistence ? '已连接' : '未连接'}；待重试：${data.pending} 条`,
  );
  if (data.selfCheck) {
    lines.push(
      `自巡检：间隔 ${data.selfCheck.intervalSeconds} 秒；最近检查 ${data.selfCheck.lastCheckAt ?? '—'}；下次检查 ${data.selfCheck.nextCheckAt ?? '—'}`,
    );
  }
  if (data.lastRun) {
    const totals = Object.entries(data.lastRun.totals)
      .map(([key, value]) => `${key}=${value}`)
      .join('，');
    lines.push(
      `最近一次运行：${data.lastRun.runId} | 状态 ${data.lastRun.status} | 开始 ${data.lastRun.startedAt} | 结束 ${data.lastRun.finishedAt} | dryRun=${data.lastRun.dryRun} | 厂商过滤 ${data.lastRun.vendorFilter ?? '全部'} | 统计 ${totals || '—'}`,
    );
  } else {
    lines.push('最近一次运行：暂无记录');
  }
  const failed = data.sources.filter((source) => source.enabled && source.consecutiveFailures > 0);
  lines.push(`信息源：共 ${data.sources.length} 个，启用 ${data.sources.filter((source) => source.enabled).length} 个，连续失败 ${failed.length} 个`);
  failed.forEach((source) => {
    lines.push(
      `- ${source.id}（${source.vendor}）连续失败 ${source.consecutiveFailures} 次；最近成功 ${source.lastSuccessAt ?? '—'}；最近检查 ${source.lastCheckedAt ?? '—'}；错误：${clip(source.lastError ?? '未知', 120)}`,
    );
  });
  if (data.stale.length > 0) {
    lines.push(`异常信息源：${data.stale.map((item) => `${item.sourceId}（失败 ${item.consecutiveFailures} 次）`).join('、')}`);
  }
  return lines.join('\n');
}

export function refreshResultMessage(data: RefreshResult): string {
  const lines: string[] = [];
  lines.push(`采集运行 ${data.runId}：${data.startedAt} → ${data.finishedAt}`);
  lines.push(`持久化：${data.persisted ? '是' : '否'}；dryRun：${data.dryRun ? '是' : '否'}；AI 辅助：${data.aiEnabled ? '开启' : '关闭'}`);
  const totals = Object.entries(data.totals)
    .map(([key, value]) => `${key}=${value}`)
    .join('，');
  lines.push(`统计：${totals || '—'}`);
  if (data.leaderboard) {
    lines.push(
      `榜单刷新：${data.leaderboard.changed ? '有变化' : '无变化'}；更新于 ${data.leaderboard.updatedAt}`,
    );
  }
  if (data.notes.length > 0) {
    lines.push(`说明：${data.notes.join('；')}`);
  }
  if (data.failures.length > 0) {
    lines.push(`失败项（${data.failures.length}）：${data.failures.slice(0, 10).join('；')}`);
  }
  lines.push(`结果：${data.message}`);
  return lines.join('\n');
}
