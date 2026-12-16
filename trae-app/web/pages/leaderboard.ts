import { pageHeaderHtml } from '../components.js';
import { getRankedEntries, getSite } from '../data.js';
import { escapeHtml, formatScore } from '../format.js';
import { svgIcon } from '../icons.js';
import type { UiState } from '../state.js';
import type { RankedEntry } from '../../shared/types.js';

function barWidth(entry: RankedEntry, unit: string, maxScore: number): number {
  if (entry.score === null) return 0;
  if (unit === '%') return Math.min(100, entry.score);
  if (maxScore <= 0) return 0;
  return Math.min(100, (entry.score / maxScore) * 100);
}

function modelLink(slug: string | undefined, name: string, className: string): string {
  return slug
    ? `<a href="?page=model&slug=${encodeURIComponent(slug)}" data-link class="${className}">${escapeHtml(name)}</a>`
    : `<span class="${className}">${escapeHtml(name)}</span>`;
}

export function renderLeaderboard(state: UiState): string {
  const site = getSite();
  const categories = site.categories.map((category) => ({
    ...category,
    entries: getRankedEntries(category),
  }));

  if (categories.length === 0) {
    return (
      pageHeaderHtml({
        eyebrow: '排行榜',
        title: '模型排行榜',
        description: '汇总公开榜单的评分，支持分类切换与搜索。',
      }) + '<p class="nb-panel p-6 text-sm text-ink-muted">暂无榜单数据。</p>'
    );
  }

  const active =
    categories.find((category) => category.id === state.leaderboardCategory) ?? categories[0];
  const query = state.leaderboardQuery;
  const keyword = query.trim().toLowerCase();
  const entries = keyword
    ? active.entries.filter(
        (entry) =>
          entry.model.toLowerCase().includes(keyword) ||
          entry.vendor.toLowerCase().includes(keyword),
      )
    : active.entries;
  const maxScore = active.entries.reduce((max, entry) => Math.max(max, entry.score ?? 0), 0);
  const searching = keyword.length > 0;
  const podium = searching ? [] : entries.filter((entry) => entry.rank !== null && entry.rank <= 3);
  const rows = searching ? entries : entries.filter((entry) => entry.rank === null || entry.rank > 3);

  const tabs = categories
    .map((category) => {
      const isActive = category.id === active.id;
      return (
        `<button type="button" role="tab" aria-selected="${isActive}" data-action="lb-tab" data-id="${escapeHtml(category.id)}" class="nb-btn px-3 py-1.5 ${isActive ? 'nb-btn-brand' : ''}">` +
        `${escapeHtml(category.name)}${!category.available ? '<span class="text-xs">（暂无数据）</span>' : ''}</button>`
      );
    })
    .join('');

  const searchBox = active.available
    ? '<label class="relative w-full sm:w-64">' +
      svgIcon('search', 'pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted') +
      `<input type="search" data-input="lb-search" value="${escapeHtml(query)}" placeholder="搜索模型或厂商" class="nb-input w-full py-2 pl-9 pr-3 text-sm font-bold placeholder:font-normal placeholder:text-ink-muted" /></label>`
    : '';

  const toolbar =
    '<div class="nb-box flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5">' +
    `<div class="flex flex-wrap gap-2" role="tablist" aria-label="排行榜分类">${tabs}</div>${searchBox}</div>`;

  const header =
    '<header class="border-b-[1.5px] border-line p-5 sm:p-6"><div class="flex flex-wrap items-start justify-between gap-4"><div>' +
    '<p class="eyebrow">评测分类</p>' +
    `<h2 class="mt-2 text-2xl leading-tight sm:text-3xl">${escapeHtml(active.name)}榜</h2>` +
    `<p class="mt-2 font-mono text-xs text-ink-muted">指标：${escapeHtml(active.metric)}${active.unit ? ` · 单位：${escapeHtml(active.unit)}` : ''}</p>` +
    '</div>' +
    '<dl class="flex flex-wrap gap-x-6 gap-y-2 text-xs">' +
    '<div><dt class="text-ink-faint">数据来源</dt><dd class="mt-0.5 font-bold">' +
    (active.available && active.sourceUrl
      ? `<a href="${escapeHtml(active.sourceUrl)}" target="_blank" rel="noreferrer" class="nb-link inline-flex items-center gap-1">${escapeHtml(active.sourceName)}${svgIcon('external-link', 'h-3.5 w-3.5')}</a>`
      : '—') +
    '</dd></div>' +
    `<div><dt class="text-ink-faint">数据快照</dt><dd class="mt-0.5 font-mono font-bold">${active.available ? escapeHtml(active.snapshotDate) : '—'}</dd></div>` +
    `<div><dt class="text-ink-faint">条目</dt><dd class="mt-0.5 font-mono font-bold">${entries.length}</dd></div>` +
    '</dl></div>' +
    '<p class="nb-panel mt-4 flex items-start gap-2 p-3 text-xs leading-relaxed text-ink-muted">' +
    svgIcon('info', 'mt-0.5 h-4 w-4 shrink-0 text-ink') +
    `<span>${escapeHtml(active.note)}${active.available ? `（数据快照：${escapeHtml(active.snapshotDate)}）` : ''}</span></p></header>`;

  let body = '';
  if (active.available) {
    if (entries.length === 0) {
      body = '<p class="p-10 text-center text-sm font-bold text-ink-muted">没有匹配的模型或厂商。</p>';
    } else {
      const podiumHtml =
        podium.length > 0
          ? '<div class="grid border-b-[1.5px] border-line md:grid-cols-3">' +
            podium
              .map((entry, index) => {
                const width = barWidth(entry, active.unit, maxScore);
                return (
                  `<article class="p-5 ${index > 0 ? 'border-t-[1.5px] border-line md:border-l-[1.5px] md:border-t-0' : ''}">` +
                  '<div class="flex items-center justify-between gap-3">' +
                  `<span class="inline-flex items-center border-[1.5px] border-line px-2 py-0.5 font-mono text-lg font-black ${entry.rank === 1 ? 'bg-brand text-on-brand' : 'bg-surface text-ink'}">#${escapeHtml(entry.rank)}</span>` +
                  `<span class="font-mono text-2xl font-black tabular-nums">${escapeHtml(formatScore(entry.score, active.unit))}</span></div>` +
                  `<h3 class="mt-3 text-base font-bold leading-snug">${modelLink(entry.modelSlug, entry.model, 'transition hover:bg-brand hover:text-on-brand')}</h3>` +
                  `<p class="mt-1 text-xs text-ink-muted">${escapeHtml(entry.vendor)}${entry.variant ? ` · ${escapeHtml(entry.variant)}` : ''}</p>` +
                  `<div class="nb-bar mt-4"><div class="nb-bar-fill ${entry.rank === 1 ? 'bg-brand' : 'bg-ink'}" style="width: ${width}%"></div></div></article>`
                );
              })
              .join('') +
            '</div>'
          : '';
      const rowsHtml =
        rows.length > 0
          ? '<div class="overflow-x-auto"><table class="w-full border-collapse text-sm sm:min-w-[34rem]"><thead><tr class="nb-invert text-left text-xs">' +
            '<th class="w-14 px-3 py-3 font-bold sm:w-20 sm:px-4">排名</th>' +
            '<th class="px-3 py-3 font-bold sm:px-4">模型</th>' +
            '<th class="hidden w-40 px-4 py-3 font-bold sm:table-cell">厂商</th>' +
            '<th class="w-28 px-3 py-3 text-right font-bold sm:w-56 sm:px-4">评分</th></tr></thead><tbody>' +
            rows
              .map((entry, index) => {
                const width = barWidth(entry, active.unit, maxScore);
                const scoreCell =
                  entry.score === null
                    ? '<div class="flex justify-end"><span class="nb-tag nb-tag-soft">暂无可靠数据</span></div>'
                    : '<div class="flex items-center justify-end gap-3">' +
                      `<div class="nb-bar hidden w-24 sm:block"><div class="nb-bar-fill bg-ink" style="width: ${width}%"></div></div>` +
                      `<span class="whitespace-nowrap font-mono text-base font-black tabular-nums">${escapeHtml(formatScore(entry.score, active.unit))}` +
                      (entry.ci ? `<span class="ml-1.5 text-xs font-bold text-ink-muted">${escapeHtml(entry.ci)}</span>` : '') +
                      '</span></div>';
                return (
                  `<tr class="border-b border-line-soft last:border-b-0 hover:bg-surface-muted ${index % 2 === 1 ? 'bg-surface-muted/50' : ''}">` +
                  `<td class="px-3 py-3 font-mono font-bold text-ink-muted sm:px-4">${entry.rank === null ? '—' : `#${entry.rank}`}</td>` +
                  '<td class="px-3 py-3 sm:px-4"><div class="flex flex-wrap items-center gap-2">' +
                  modelLink(entry.modelSlug, entry.model, 'font-bold transition hover:bg-brand hover:text-on-brand') +
                  (entry.variant ? `<span class="nb-tag nb-tag-soft font-mono">${escapeHtml(entry.variant)}</span>` : '') +
                  (entry.openWeights ? '<span class="nb-tag">开放权重</span>' : '') +
                  '</div>' +
                  `<p class="mt-1 text-xs text-ink-muted sm:hidden">${escapeHtml(entry.vendor)}</p>` +
                  (entry.note ? `<p class="mt-1 text-xs text-ink-muted">${escapeHtml(entry.note)}</p>` : '') +
                  '</td>' +
                  `<td class="hidden px-4 py-3 text-ink-muted sm:table-cell">${escapeHtml(entry.vendor)}</td>` +
                  `<td class="px-3 py-3 sm:px-4">${scoreCell}</td></tr>`
                );
              })
              .join('') +
            '</tbody></table></div>'
          : '';
      body = podiumHtml + rowsHtml;
    }
  } else {
    body =
      '<div class="p-10 text-center"><p class="font-display text-2xl font-black">暂无可靠数据</p>' +
      '<p class="mt-3 text-sm text-ink-muted">该分类暂无可靠评分数据，AIHUB 不收录任何未经核实的分数。</p></div>';
  }

  return (
    pageHeaderHtml({
      eyebrow: '排行榜',
      title: '模型排行榜',
      description:
        '汇总公开榜单的评分，支持分类切换与搜索。不同来源、不同推理档位的分数不可直接比较；暂无可靠数据时明确标注，不做估算。',
    }) +
    toolbar +
    `<section class="nb-card mt-6 overflow-hidden">${header}${body}</section>` +
    `<p class="nb-panel mt-6 p-4 text-xs leading-relaxed text-ink-muted">说明：${escapeHtml(site.note)}（数据更新日期：${escapeHtml(site.updatedAt)}）</p>`
  );
}
