import { pageHeaderHtml, timelineBandHtml } from '../components.js';
import { getSite } from '../data.js';
import { EVENT_TYPE_META, escapeHtml, formatDate, getEventType } from '../format.js';
import { svgIcon } from '../icons.js';
import type { UiState } from '../state.js';
import type { TimelineEvent } from '../../shared/types.js';

export function renderTimeline(state: UiState): string {
  const { timeline, vendors } = getSite();
  const activeVendors = vendors.filter((vendor) =>
    timeline.some((event) => event.vendor === vendor.slug),
  );
  const vendorMap = new Map(vendors.map((vendor) => [vendor.slug, vendor]));

  const vendorFilter =
    state.timelineVendor !== 'all' && activeVendors.some((vendor) => vendor.slug === state.timelineVendor)
      ? state.timelineVendor
      : 'all';

  const counts = new Map<string, number>();
  for (const event of timeline) {
    counts.set(event.vendor, (counts.get(event.vendor) ?? 0) + 1);
  }

  const filtered = timeline
    .filter((event) => vendorFilter === 'all' || event.vendor === vendorFilter)
    .sort((a, b) =>
      state.timelineOrder === 'desc' ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date),
    );
  const bandEvents = timeline
    .filter((event) => vendorFilter === 'all' || event.vendor === vendorFilter)
    .sort((a, b) => a.date.localeCompare(b.date));

  const scopeName =
    vendorFilter === 'all' ? '全部厂商' : vendorMap.get(vendorFilter)?.name ?? vendorFilter;
  const scopeFounded =
    vendorFilter === 'all'
      ? bandEvents[0]?.date.slice(0, 4)
      : vendorMap.get(vendorFilter)?.founded;
  const bandMeta = scopeFounded
    ? `${scopeName} · ${scopeFounded} 年至今 · 共 ${bandEvents.length} 条`
    : `${scopeName} · 共 0 条`;

  const groups: Array<{ year: string; items: TimelineEvent[] }> = [];
  for (const event of filtered) {
    const year = event.date.slice(0, 4);
    const last = groups[groups.length - 1];
    if (last && last.year === year) {
      last.items.push(event);
    } else {
      groups.push({ year, items: [event] });
    }
  }

  const band =
    '<section class="mb-8">' +
    timelineBandHtml({
      events: bandEvents,
      eyebrow: '时间线',
      title: '大事记',
      meta: bandMeta,
      ariaLabel: `${scopeName} 大事记时间线`,
      emptyText:
        vendorFilter === 'all' ? '暂无已整理的发布记录。' : `${scopeName}暂无已整理的发布记录。`,
    }) +
    '</section>';

  const filters =
    '<div class="nb-box p-4 sm:p-5"><div class="flex flex-wrap items-start justify-between gap-3">' +
    '<div class="flex flex-wrap gap-2" role="group" aria-label="按厂商筛选">' +
    `<button type="button" data-action="timeline-vendor" data-vendor="all" aria-pressed="${vendorFilter === 'all'}" class="nb-btn px-3 py-1.5 ${vendorFilter === 'all' ? 'nb-btn-brand' : ''}">全部厂商<span class="font-mono text-xs">${timeline.length}</span></button>` +
    activeVendors
      .map(
        (vendor) =>
          `<button type="button" data-action="timeline-vendor" data-vendor="${escapeHtml(vendor.slug)}" aria-pressed="${vendorFilter === vendor.slug}" class="nb-btn px-3 py-1.5 ${vendorFilter === vendor.slug ? 'nb-btn-brand' : ''}">${escapeHtml(vendor.name)}<span class="font-mono text-xs">${counts.get(vendor.slug) ?? 0}</span></button>`,
      )
      .join('') +
    '</div>' +
    `<button type="button" data-action="timeline-order" class="nb-btn">${svgIcon(state.timelineOrder === 'desc' ? 'sort-desc' : 'sort-asc', 'h-4 w-4')}${state.timelineOrder === 'desc' ? '最新优先' : '最早优先'}</button>` +
    '</div>' +
    '<div class="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line-soft pt-3 text-xs">' +
    '<span class="font-mono text-ink-faint">图例</span>' +
    Object.values(EVENT_TYPE_META)
      .map((meta) => `<span class="${meta.className}">${meta.label}</span>`)
      .join('') +
    `<span class="ml-auto font-mono text-ink-muted">共 ${filtered.length} 条记录${vendorFilter !== 'all' ? ` · ${escapeHtml(vendorMap.get(vendorFilter)?.name ?? '')}` : ''}</span>` +
    '</div></div>';

  const list =
    groups.length === 0
      ? '<p class="nb-box mt-8 p-8 text-center text-sm font-bold text-ink-muted">该筛选条件下暂无发布记录。</p>'
      : '<nav class="mt-6 flex flex-wrap items-center gap-2" aria-label="年份跳转">' +
        '<span class="font-mono text-xs text-ink-faint">年份</span>' +
        groups
          .map(
            (group) =>
              `<a href="#year-${escapeHtml(group.year)}" class="nb-tag font-mono transition hover:bg-brand hover:text-on-brand">${escapeHtml(group.year)}<span class="text-ink-faint">${group.items.length}</span></a>`,
          )
          .join('') +
        '</nav>' +
        '<div class="mt-8 space-y-10">' +
        groups
          .map((group) => {
            const items = group.items
              .map((event) => {
                const vendor = vendorMap.get(event.vendor);
                const type = getEventType(event);
                const dotClass = type === 'release' ? 'bg-brand' : 'bg-surface';
                const name = event.modelSlug
                  ? `<a href="?page=model&slug=${encodeURIComponent(event.modelSlug)}" data-link class="transition hover:bg-brand hover:text-on-brand">${escapeHtml(event.name)}</a>`
                  : escapeHtml(event.name);
                return (
                  '<li class="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-3 sm:grid-cols-[10rem_1.5rem_minmax(0,1fr)] sm:gap-x-0">' +
                  `<div class="col-start-2 pt-4 sm:col-start-1 sm:pr-4 sm:text-right"><time datetime="${escapeHtml(event.date)}" class="whitespace-nowrap font-mono text-xs font-bold text-ink-muted">${formatDate(event.date)}</time></div>` +
                  '<div class="relative col-start-1 row-span-2 row-start-1 sm:col-start-2 sm:row-span-1">' +
                  '<span class="absolute inset-y-0 left-1/2 w-[1.5px] -translate-x-1/2 bg-line" aria-hidden="true"></span>' +
                  `<span class="absolute left-1/2 top-5 h-3 w-3 -translate-x-1/2 border-[1.5px] border-line ${dotClass}" aria-hidden="true"></span>` +
                  '</div>' +
                  '<article class="col-start-2 row-start-2 py-4 sm:col-start-3 sm:row-start-1 sm:px-5 sm:py-4">' +
                  '<div class="nb-box p-4 transition-shadow hover:shadow-[var(--shadow-sm)] sm:p-5">' +
                  '<div class="flex flex-wrap items-center gap-2">' +
                  `<span class="${EVENT_TYPE_META[type].className}">${EVENT_TYPE_META[type].label}</span>` +
                  (vendor
                    ? `<a href="?page=vendor&slug=${encodeURIComponent(vendor.slug)}" data-link class="nb-tag transition hover:bg-brand hover:text-on-brand">${escapeHtml(vendor.name)}</a>`
                    : '') +
                  '</div>' +
                  `<h3 class="mt-3 text-lg font-bold leading-snug">${name}</h3>` +
                  `<p class="mt-2 max-w-3xl text-sm leading-relaxed text-ink-muted">${escapeHtml(event.summary)}</p>` +
                  '<div class="mt-4 flex flex-wrap items-center gap-3 border-t border-line-soft pt-3 text-xs">' +
                  `<a href="${escapeHtml(event.sourceUrl)}" target="_blank" rel="noreferrer" class="nb-link inline-flex items-center gap-1">${escapeHtml(event.sourceName)}${svgIcon('external-link', 'h-3.5 w-3.5')}</a>` +
                  (event.modelSlug
                    ? `<a href="?page=model&slug=${encodeURIComponent(event.modelSlug)}" data-link class="nb-btn px-3 py-1">模型详情</a>`
                    : '') +
                  '</div></div></article></li>'
                );
              })
              .join('');
            return (
              `<section id="year-${escapeHtml(group.year)}" class="scroll-mt-24">` +
              '<div class="flex items-baseline gap-3 border-b-[1.5px] border-line pb-2">' +
              `<h2 class="font-display text-3xl font-black sm:text-4xl">${escapeHtml(group.year)}</h2>` +
              `<span class="font-mono text-xs text-ink-muted">${group.items.length} 条记录</span></div>` +
              `<ol>${items}</ol></section>`
            );
          })
          .join('') +
        '</div>';

  return (
    pageHeaderHtml({
      eyebrow: '时间线',
      title: '模型时间线',
      description:
        '按发布时间整理各厂商的模型发布记录，优先收录 OpenAI 的完整发布历史。每条记录包含模型名称、发布日期、简介与官方来源；点击模型名称可查看详情。',
    }) +
    band +
    filters +
    list
  );
}
