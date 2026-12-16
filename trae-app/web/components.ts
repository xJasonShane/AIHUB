import type { Model, TimelineEvent, Vendor } from '../shared/types.js';
import {
  EVENT_TYPE_META,
  escapeHtml,
  formatDate,
  getEventType,
  vendorInitial,
  vendorLogoUrl,
} from './format.js';
import { svgIcon } from './icons.js';
import { getVendor } from './data.js';

const SIZE_STYLES = {
  sm: { box: 'h-9 w-9 p-1.5', fallback: 'text-base' },
  md: { box: 'h-11 w-11 p-2', fallback: 'text-lg' },
  lg: { box: 'h-20 w-20 p-3', fallback: 'text-4xl' },
} as const;

export function vendorLogoHtml(
  slug: string,
  name: string,
  size: keyof typeof SIZE_STYLES = 'md',
): string {
  const logo = vendorLogoUrl(slug);
  const styles = SIZE_STYLES[size];
  const inner = logo
    ? `<img src="${escapeHtml(logo)}" alt="" class="h-full w-full object-contain" loading="lazy" decoding="async" />`
    : `<span class="font-display font-black ${styles.fallback}">${escapeHtml(vendorInitial(name))}</span>`;
  return (
    `<span class="flex shrink-0 items-center justify-center border-[1.5px] border-line bg-white ${styles.box}" aria-hidden="true">` +
    `${inner}</span>`
  );
}

export function pageHeaderHtml(options: {
  title: string;
  description?: string;
  eyebrow?: string;
}): string {
  return (
    '<header class="mb-8 border-b-[1.5px] border-line pb-6">' +
    (options.eyebrow ? `<p class="eyebrow">${escapeHtml(options.eyebrow)}</p>` : '') +
    `<h1 class="mt-3 text-3xl leading-tight sm:text-5xl">${escapeHtml(options.title)}</h1>` +
    (options.description
      ? `<p class="mt-4 max-w-3xl text-sm leading-relaxed text-ink-muted sm:text-base">${escapeHtml(options.description)}</p>`
      : '') +
    '</header>'
  );
}

export function sectionHeaderHtml(options: {
  eyebrow: string;
  title: string;
  description?: string;
  href?: string;
  linkLabel?: string;
}): string {
  const link =
    options.href && options.linkLabel
      ? `<a href="${escapeHtml(options.href)}" data-link class="nb-btn">${escapeHtml(options.linkLabel)}${svgIcon('arrow-right', 'h-3.5 w-3.5')}</a>`
      : '';
  return (
    '<div class="flex flex-wrap items-end justify-between gap-4"><div>' +
    `<p class="eyebrow">${escapeHtml(options.eyebrow)}</p>` +
    `<h2 class="mt-2 text-2xl leading-tight sm:text-3xl">${escapeHtml(options.title)}</h2>` +
    (options.description
      ? `<p class="mt-2 max-w-2xl text-sm leading-relaxed text-ink-muted">${escapeHtml(options.description)}</p>`
      : '') +
    `</div>${link}</div>`
  );
}

export function modelCardHtml(model: Model): string {
  const vendor = getVendor(model.vendor);
  return (
    '<article class="nb-box nb-lift flex h-full flex-col p-5">' +
    '<div class="flex items-start justify-between gap-3">' +
    `<h3 class="text-lg leading-snug"><a href="?page=model&slug=${encodeURIComponent(model.slug)}" data-link class="transition hover:bg-brand hover:text-on-brand">${escapeHtml(model.name)}</a></h3>` +
    '<div class="flex shrink-0 flex-wrap items-center justify-end gap-1.5">' +
    (model.category ? `<span class="nb-tag nb-tag-soft">${escapeHtml(model.category)}</span>` : '') +
    (vendor
      ? `<a href="?page=vendor&slug=${encodeURIComponent(vendor.slug)}" data-link class="nb-tag">${escapeHtml(vendor.name)}</a>`
      : '') +
    '</div></div>' +
    `<p class="mt-2 font-mono text-xs text-ink-muted">${formatDate(model.releaseDate)} 发布</p>` +
    `<p class="mt-3 flex-1 text-sm leading-relaxed text-ink-muted">${escapeHtml(model.summary)}</p>` +
    '<div class="mt-5 flex flex-wrap items-center gap-3 border-t border-line-soft pt-4 text-xs">' +
    `<a href="?page=model&slug=${encodeURIComponent(model.slug)}" data-link class="nb-btn nb-btn-primary px-3 py-1.5">查看详情${svgIcon('arrow-right', 'h-3.5 w-3.5')}</a>` +
    `<a href="${escapeHtml(model.officialUrl)}" target="_blank" rel="noreferrer" class="nb-link inline-flex items-center gap-1">官方来源${svgIcon('external-link', 'h-3.5 w-3.5')}</a>` +
    '</div></article>'
  );
}

export function vendorCardHtml(
  vendor: Vendor,
  modelCount: number,
  leaderboardCount: number,
  best: { model: string; score: number; rank: number | null } | null,
): string {
  const bestRank =
    best && best.rank !== null
      ? `<span class="${best.rank <= 3 ? 'bg-brand px-1 text-on-brand' : ''}">#${best.rank}</span>`
      : '—';
  const bestLine = best
    ? `<p class="mt-2 line-clamp-2 text-[11px] leading-relaxed text-ink-muted">综合榜最佳：${escapeHtml(best.model)}<span class="font-mono"> ${escapeHtml(best.score)} 分</span></p>`
    : '';
  return (
    '<article class="nb-box nb-lift flex h-full flex-col p-3.5">' +
    '<div class="flex items-start gap-2.5">' +
    vendorLogoHtml(vendor.slug, vendor.name, 'sm') +
    '<div class="min-w-0">' +
    `<h3 class="text-[15px] leading-snug"><a href="?page=vendor&slug=${encodeURIComponent(vendor.slug)}" data-link class="transition hover:bg-brand hover:text-on-brand">${escapeHtml(vendor.name)}</a></h3>` +
    `<p class="mt-0.5 font-mono text-[11px] leading-snug text-ink-muted">${escapeHtml(vendor.region)} · ${escapeHtml(vendor.founded)}</p>` +
    '</div></div>' +
    `<p class="mt-3 line-clamp-3 flex-1 text-xs leading-relaxed text-ink-muted">${escapeHtml(vendor.summary)}</p>` +
    '<dl class="mt-3 grid grid-cols-3 border-[1.5px] border-line">' +
    '<div class="p-1.5"><dt class="text-[10px] text-ink-faint">模型</dt><dd class="mt-0.5 font-mono text-sm font-bold">' +
    escapeHtml(modelCount) +
    '</dd></div><div class="border-l-[1.5px] border-line p-1.5"><dt class="text-[10px] text-ink-faint">榜单条目</dt><dd class="mt-0.5 font-mono text-sm font-bold">' +
    escapeHtml(leaderboardCount) +
    '</dd></div><div class="border-l-[1.5px] border-line p-1.5"><dt class="text-[10px] text-ink-faint">综合榜</dt><dd class="mt-0.5 font-mono text-sm font-bold">' +
    bestRank +
    '</dd></div></dl>' +
    bestLine +
    '<div class="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-3">' +
    `<a href="?page=vendor&slug=${encodeURIComponent(vendor.slug)}" data-link class="nb-btn nb-btn-primary px-2.5 py-1 text-xs">查看 ${escapeHtml(modelCount)} 个模型${svgIcon('arrow-right', 'h-3.5 w-3.5')}</a>` +
    `<a href="${escapeHtml(vendor.website)}" target="_blank" rel="noreferrer" class="nb-link inline-flex items-center gap-1 text-[11px]">官网${svgIcon('external-link', 'h-3.5 w-3.5')}</a>` +
    '</div></article>'
  );
}

function shortDate(date: string): string {
  return String(date ?? '').replace(/-/g, '.');
}

function eventCardHtml(event: TimelineEvent, compact: boolean): string {
  const meta = EVENT_TYPE_META[getEventType(event)];
  const internal = Boolean(event.modelSlug);
  const href = internal ? `?page=model&slug=${encodeURIComponent(event.modelSlug ?? '')}` : event.sourceUrl;
  const linkAttrs = internal ? ' data-link' : ' target="_blank" rel="noreferrer"';
  return (
    '<div class="nb-panel w-52 p-3 transition hover:border-line">' +
    '<div class="flex items-center justify-between gap-2">' +
    `<time datetime="${escapeHtml(event.date)}" class="font-mono text-[10px] text-ink-faint">${escapeHtml(shortDate(event.date))}</time>` +
    `<span class="${meta.className}">${meta.label}</span>` +
    '</div>' +
    `<h3 class="mt-1.5 line-clamp-2 text-[13px] font-bold leading-snug"><a href="${escapeHtml(href)}"${linkAttrs} class="transition hover:bg-brand hover:text-on-brand">${escapeHtml(event.name)}</a></h3>` +
    (compact
      ? ''
      : `<p class="mt-1.5 line-clamp-2 text-[11px] leading-relaxed text-ink-muted">${escapeHtml(event.summary)}</p>` +
        `<a href="${escapeHtml(event.sourceUrl)}" target="_blank" rel="noreferrer" class="nb-link mt-2 inline-flex items-center gap-1 text-[10px] text-ink-muted">${escapeHtml(event.sourceName)}${svgIcon('external-link', 'h-3 w-3')}</a>`) +
    '</div>'
  );
}

export interface TimelineBandOptions {
  events: TimelineEvent[];
  eyebrow: string;
  title: string;
  meta: string;
  ariaLabel: string;
  emptyText: string;
}

export function timelineBandHtml(options: TimelineBandOptions): string {
  const { events } = options;
  const controls =
    events.length > 0
      ? '<div class="flex items-center gap-2">' +
        `<button type="button" data-action="band-prev" aria-label="查看更早的记录" class="flex h-8 w-8 items-center justify-center border-[1.5px] border-line bg-surface transition hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-40" disabled>${svgIcon('chevron-left', 'h-4 w-4')}</button>` +
        `<button type="button" data-action="band-next" aria-label="查看更晚的记录" class="flex h-8 w-8 items-center justify-center border-[1.5px] border-line bg-surface transition hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-40">${svgIcon('chevron-right', 'h-4 w-4')}</button>` +
        '</div>'
      : '';
  const body =
    events.length === 0
      ? `<p class="nb-panel mt-5 p-5 text-sm leading-relaxed text-ink-muted">${escapeHtml(options.emptyText)}</p>`
      : '<div class="nb-box mt-5 overflow-hidden"><div data-band-scroller tabindex="0" role="region" ' +
        `aria-label="${escapeHtml(options.ariaLabel)}" class="relative overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">` +
        '<div class="relative flex min-w-max px-5 py-6">' +
        '<div aria-hidden="true" class="absolute left-5 right-5 top-1/2 border-t-[1.5px] border-line-soft"></div>' +
        events
          .map((event, index) => {
            const above = index % 2 === 0;
            const type = getEventType(event);
            const dotClass = type === 'release' ? 'bg-brand' : 'bg-surface';
            return (
              `<div class="relative z-10 flex h-[21.5rem] w-56 shrink-0 flex-col items-center">` +
              `<div class="flex w-full flex-1 items-end justify-center pb-4">${above ? eventCardHtml(event, true) : ''}</div>` +
              `<span aria-hidden="true" class="h-2.5 w-2.5 shrink-0 border-[1.5px] border-line ${dotClass}"></span>` +
              `<div class="flex w-full flex-1 items-start justify-center pt-4">${above ? '' : eventCardHtml(event, false)}</div>` +
              '</div>'
            );
          })
          .join('') +
        '<div class="relative z-10 flex w-16 shrink-0 items-center justify-center">' +
        '<span class="border-[1.5px] border-line bg-surface px-2 py-0.5 font-mono text-[11px] font-bold">至今</span>' +
        '</div></div></div></div>';
  return (
    '<div><div class="flex flex-wrap items-end justify-between gap-4"><div>' +
    `<p class="eyebrow">${escapeHtml(options.eyebrow)}</p>` +
    '<div class="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">' +
    `<h2 class="text-2xl leading-tight sm:text-3xl">${escapeHtml(options.title)}</h2>` +
    `<span class="font-mono text-xs text-ink-faint">${escapeHtml(options.meta)}</span>` +
    `</div></div>${controls}</div>${body}</div>`
  );
}
