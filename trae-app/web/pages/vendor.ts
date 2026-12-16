import {
  modelCardHtml,
  sectionHeaderHtml,
  timelineBandHtml,
  vendorLogoHtml,
} from '../components.js';
import {
  getModelsByVendor,
  getTimelineByVendor,
  getVendor,
  getVendorLeaderboardBest,
  getVendorLeaderboardModels,
  sortTimeline,
} from '../data.js';
import { EVENT_TYPE_META, escapeHtml, formatDate, getEventType } from '../format.js';
import { svgIcon } from '../icons.js';

export function renderVendor(slug: string): string {
  const vendor = getVendor(slug);
  if (!vendor) {
    return (
      '<div class="nb-panel p-8 text-center"><p class="text-sm font-bold">未找到该厂商</p>' +
      '<a href="?page=vendors" data-link class="nb-btn mt-4">返回厂商列表</a></div>'
    );
  }

  const vendorModels = getModelsByVendor(vendor.slug);
  const vendorTimeline = getTimelineByVendor(vendor.slug);
  const leaderboardModels = getVendorLeaderboardModels(vendor.slug);
  const best = getVendorLeaderboardBest(vendor.slug);

  const meta = [
    { label: '地区', value: vendor.region, mono: false },
    { label: '成立时间', value: vendor.founded, mono: true },
    { label: '旗下模型', value: String(vendorModels.length), mono: true },
    { label: '发布记录', value: String(vendorTimeline.length), mono: true },
    { label: '榜单模型', value: String(leaderboardModels.length), mono: true },
  ];

  const breadcrumb =
    '<nav class="mb-6 flex flex-wrap items-center gap-2 font-mono text-xs text-ink-faint" aria-label="面包屑">' +
    '<a href="?page=home" data-link class="nb-link">首页</a><span>/</span>' +
    '<a href="?page=vendors" data-link class="nb-link">厂商</a><span>/</span>' +
    `<span class="text-ink">${escapeHtml(vendor.name)}</span></nav>`;

  const header =
    '<header class="nb-card p-6 sm:p-8"><div class="flex flex-wrap items-start gap-5">' +
    vendorLogoHtml(vendor.slug, vendor.name, 'lg') +
    '<div class="min-w-0 flex-1"><p class="eyebrow">厂商档案</p>' +
    `<h1 class="mt-2 text-3xl leading-tight sm:text-5xl">${escapeHtml(vendor.name)}</h1>` +
    '<dl class="mt-5 flex flex-wrap gap-x-8 gap-y-3">' +
    meta
      .map(
        (item) =>
          `<div><dt class="text-xs text-ink-faint">${escapeHtml(item.label)}</dt><dd class="mt-0.5 text-sm font-bold ${item.mono ? 'font-mono' : ''}">${escapeHtml(item.value)}</dd></div>`,
      )
      .join('') +
    '</dl></div></div>' +
    `<p class="mt-6 max-w-3xl text-sm leading-relaxed text-ink-muted sm:text-base">${escapeHtml(vendor.summary)}</p>` +
    '<ul class="mt-6 grid gap-4 sm:grid-cols-3">' +
    vendor.highlights
      .map(
        (item, index) =>
          `<li class="nb-panel p-4"><span class="font-mono text-xs text-ink-faint">0${index + 1}</span><p class="mt-2 text-sm leading-relaxed text-ink-muted">${escapeHtml(item)}</p></li>`,
      )
      .join('') +
    '</ul>' +
    '<div class="mt-6 flex flex-wrap gap-3">' +
    `<a href="${escapeHtml(vendor.website)}" target="_blank" rel="noreferrer" class="nb-btn nb-btn-primary">官方网站${svgIcon('external-link', 'h-3.5 w-3.5')}</a>` +
    `<a href="${escapeHtml(vendor.modelsPage)}" target="_blank" rel="noreferrer" class="nb-btn">官方模型目录${svgIcon('external-link', 'h-3.5 w-3.5')}</a>` +
    `<a href="${escapeHtml(vendor.sourceUrl)}" target="_blank" rel="noreferrer" class="nb-btn">简介来源：${escapeHtml(vendor.sourceName)}${svgIcon('external-link', 'h-3.5 w-3.5')}</a>` +
    '</div></header>';

  const timelineSection =
    '<section class="mt-12">' +
    timelineBandHtml({
      events: sortTimeline(vendorTimeline, 'asc'),
      eyebrow: '时间线',
      title: '大事记',
      meta: `${vendor.founded} 年至今 · 共 ${vendorTimeline.length} 条`,
      ariaLabel: `${vendor.name} 大事记时间线`,
      emptyText: '暂无已整理的发布记录。采集到官方公告或文档后会在此展示。',
    }) +
    '</section>';

  const modelsSection =
    '<section class="mt-12">' +
    sectionHeaderHtml({
      eyebrow: '模型',
      title: '旗下模型',
      description: `共 ${vendorModels.length} 个模型，按发布时间倒序。`,
    }) +
    (vendorModels.length > 0
      ? `<div class="mt-6 grid gap-4 sm:grid-cols-2">${vendorModels.map((model) => modelCardHtml(model)).join('')}</div>`
      : '<p class="nb-panel mt-6 p-6 text-sm leading-relaxed text-ink-muted">暂无独立模型详情页。该厂商在公开榜单中收录的模型与评分见下方「榜单收录」。</p>') +
    '</section>';

  const leaderboardSection =
    leaderboardModels.length > 0
      ? '<section class="mt-14">' +
        sectionHeaderHtml({
          eyebrow: '榜单',
          title: '榜单收录',
          description: '来自公开榜单快照，按综合得分排序。',
          href: '?page=leaderboard',
          linkLabel: '完整榜单',
        }) +
        '<ol class="nb-box mt-6">' +
        leaderboardModels
          .map(
            (model, index) =>
              `<li class="grid gap-2 p-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:px-5 ${index > 0 ? 'border-t-[1.5px] border-line' : ''}">` +
              `<div class="min-w-0"><h3 class="text-base font-bold leading-snug">${escapeHtml(model.model)}</h3>` +
              '<div class="mt-1.5 flex flex-wrap gap-2">' +
              (model.openWeights ? '<span class="nb-tag">开放权重</span>' : '') +
              model.scores
                .map(
                  (score) =>
                    `<span class="nb-tag nb-tag-soft font-mono">${escapeHtml(score.category)} ${escapeHtml(score.score)}</span>`,
                )
                .join('') +
              '</div></div>' +
              (model.overall !== null
                ? `<span class="font-mono text-lg font-black tabular-nums sm:justify-self-end ${index === 0 ? 'bg-brand px-1.5 text-on-brand' : ''}">综合 ${escapeHtml(model.overall)}</span>`
                : '') +
              '</li>',
          )
          .join('') +
        '</ol>' +
        (best
          ? `<p class="nb-panel mt-4 p-3 text-xs leading-relaxed text-ink-muted">综合榜最佳：${escapeHtml(best.model)}，${escapeHtml(best.score)} 分${best.rank !== null ? `（第 ${best.rank} 名）` : ''}。分数来自公开榜单快照，未做估算。</p>`
          : '') +
        '</section>'
      : '';

  const recordsSection =
    '<section class="mt-14">' +
    sectionHeaderHtml({
      eyebrow: '时间线',
      title: '发布记录',
      description: `共 ${vendorTimeline.length} 条，来源为官方公告或文档。`,
      href: '?page=timeline',
      linkLabel: '在时间线中查看',
    }) +
    (vendorTimeline.length > 0
      ? '<ol class="nb-box mt-6">' +
        vendorTimeline
          .map((event, index) => {
            const type = EVENT_TYPE_META[getEventType(event)];
            const name = event.modelSlug
              ? `<a href="?page=model&slug=${encodeURIComponent(event.modelSlug)}" data-link class="transition hover:bg-brand hover:text-on-brand">${escapeHtml(event.name)}</a>`
              : escapeHtml(event.name);
            return (
              `<li class="grid gap-3 p-4 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-4 sm:px-5 ${index > 0 ? 'border-t-[1.5px] border-line' : ''}">` +
              `<time datetime="${escapeHtml(event.date)}" class="font-mono text-xs font-bold text-ink-muted">${formatDate(event.date)}</time>` +
              `<div class="min-w-0"><h3 class="text-base font-bold leading-snug">${name}</h3>` +
              '<div class="mt-1.5 flex flex-wrap items-center gap-2 text-xs">' +
              `<span class="${type.className}">${type.label}</span>` +
              `<a href="${escapeHtml(event.sourceUrl)}" target="_blank" rel="noreferrer" class="nb-link inline-flex items-center gap-1">${escapeHtml(event.sourceName)}${svgIcon('external-link', 'h-3.5 w-3.5')}</a>` +
              '</div>' +
              `<p class="mt-2 text-sm leading-relaxed text-ink-muted">${escapeHtml(event.summary)}</p></div></li>`
            );
          })
          .join('') +
        '</ol>'
      : '<p class="nb-panel mt-6 p-6 text-sm leading-relaxed text-ink-muted">暂无已整理的发布记录。新增记录会标注官方公告或文档来源。</p>') +
    '</section>';

  return breadcrumb + header + timelineSection + modelsSection + leaderboardSection + recordsSection;
}
