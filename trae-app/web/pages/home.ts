import { sectionHeaderHtml, vendorLogoHtml } from '../components.js';
import {
  getCategory,
  getLatestReleases,
  getModelsByVendor,
  getSite,
  getTopEntries,
  getVendor,
  getVendorLeaderboardBest,
  getVendorLeaderboardEntries,
} from '../data.js';
import { EVENT_TYPE_META, escapeHtml, formatDate, getEventType } from '../format.js';
import { svgIcon } from '../icons.js';

const DATA_SOURCES = [
  { label: '综合', value: 'Artificial Analysis' },
  { label: '编程 / 推理', value: 'LiveBench 2.0' },
  { label: '数学', value: 'MathArena' },
  { label: '对话偏好', value: 'LMArena' },
  { label: '智能体编程', value: 'SWE-bench Verified' },
  { label: '多模态', value: 'MMMU-Pro' },
  { label: '图像 / 视频', value: 'Artificial Analysis' },
];

export function renderHome(): string {
  const site = getSite();
  const { vendors, models, timeline, categories, updatedAt } = site;
  const latest = getLatestReleases(8);
  const overall = getCategory('overall');
  const top5 = getTopEntries('overall', 5);
  const podium = top5.filter((entry) => entry.rank !== null && entry.rank <= 3);
  const runners = top5.filter((entry) => entry.rank !== null && entry.rank > 3);
  const top5Max = top5.reduce((max, entry) => Math.max(max, entry.score ?? 0), 0);

  const stats = [
    { label: '收录厂商', value: vendors.length, key: false },
    { label: '模型详情', value: models.length, key: true },
    { label: '时间线记录', value: timeline.length, key: true },
    {
      label: '榜单条目',
      value: categories.reduce((sum, category) => sum + category.entries.length, 0),
      key: false,
    },
  ];

  const vendorOverview = vendors.map((vendor) => ({
    vendor,
    modelCount: getModelsByVendor(vendor.slug).length,
    entryCount: getVendorLeaderboardEntries(vendor.slug).length,
    best: getVendorLeaderboardBest(vendor.slug),
  }));

  const hero =
    '<section class="nb-card overflow-hidden"><div class="grid lg:grid-cols-[1.5fr_1fr]"><div class="p-6 sm:p-10">' +
    '<div class="flex flex-wrap items-center gap-2"><span class="nb-tag nb-tag-solid">AIHUB</span>' +
    `<span class="nb-tag font-mono">数据快照 ${escapeHtml(updatedAt)}</span></div>` +
    '<h1 class="mt-6 text-4xl leading-[1.06] sm:text-6xl">一处看清<br /><span class="mt-2 inline-block border-[1.5px] border-line bg-brand px-2 text-on-brand">主流 AI 模型</span></h1>' +
    `<p class="mt-6 max-w-xl text-sm leading-relaxed text-ink-muted sm:text-base">AIHUB 是一个面向中文用户的 AI 模型信息平台：整理 ${vendors.length} 家厂商的模型发布历史，并汇总公开榜单的评分。每一条记录都标注官方或榜单来源，暂无可靠数据时明确留空，不做估算。</p>` +
    '<div class="mt-8 flex flex-wrap gap-3"><a href="?page=timeline" data-link class="nb-btn nb-btn-primary">浏览模型时间线' +
    svgIcon('arrow-right', 'h-4 w-4') +
    '</a><a href="?page=leaderboard" data-link class="nb-btn nb-btn-brand">查看模型排行榜</a></div></div>' +
    '<aside class="nb-grid-bg flex flex-col gap-4 border-t-[1.5px] border-line p-6 sm:p-8 lg:border-l-[1.5px] lg:border-t-0">' +
    `<div class="flex items-center justify-between gap-3"><p class="eyebrow">数据来源</p><span class="nb-tag font-mono">${escapeHtml(updatedAt)}</span></div>` +
    '<ul class="space-y-2">' +
    DATA_SOURCES.map(
      (source) =>
        `<li class="nb-box flex items-center justify-between gap-3 px-3 py-2 text-sm font-bold"><span>${escapeHtml(source.label)}</span><span class="font-mono text-xs font-normal text-ink-muted">${escapeHtml(source.value)}</span></li>`,
    ).join('') +
    '</ul>' +
    '<p class="nb-panel mt-auto flex items-start gap-2 p-3 text-xs leading-relaxed text-ink-muted">' +
    svgIcon('info', 'mt-0.5 h-4 w-4 shrink-0 text-ink') +
    '分数与发布日期均来自官方公告或公开榜单快照；榜单会持续更新，站内数据以标注的快照日期为准。</p>' +
    '</aside></div>' +
    '<dl class="grid grid-cols-2 gap-[1.5px] border-t-[1.5px] border-line bg-line sm:grid-cols-4">' +
    stats
      .map(
        (stat, index) =>
          '<div class="bg-surface p-4 sm:p-6"><dt class="flex items-center gap-2 text-xs font-bold text-ink-muted">' +
          `<span class="font-mono text-ink-faint">0${index + 1}</span>${escapeHtml(stat.label)}</dt><dd class="mt-3">` +
          `<span class="inline-block font-display text-4xl font-black leading-none sm:text-5xl ${stat.key ? 'bg-brand px-1.5 text-on-brand' : ''}">${escapeHtml(stat.value)}</span>` +
          '</dd></div>',
      )
      .join('') +
    '</dl></section>';

  const latestSection =
    '<section class="mt-14">' +
    sectionHeaderHtml({
      eyebrow: '最新动态',
      title: '最新模型发布',
      description: '按发布时间倒序，来源为各厂商官方公告；点击模型名称可查看详情。',
      href: '?page=timeline',
      linkLabel: '全部记录',
    }) +
    '<ol class="nb-box mt-6">' +
    latest
      .map((event, index) => {
        const vendor = getVendor(event.vendor);
        const type = EVENT_TYPE_META[getEventType(event)];
        const modelLink = event.modelSlug
          ? `<a href="?page=model&slug=${encodeURIComponent(event.modelSlug)}" data-link class="transition hover:bg-brand hover:text-on-brand">${escapeHtml(event.name)}</a>`
          : escapeHtml(event.name);
        return (
          `<li class="grid gap-3 p-4 sm:grid-cols-[9rem_minmax(0,1fr)_auto] sm:items-center sm:gap-4 sm:px-5 ${index > 0 ? 'border-t-[1.5px] border-line' : ''}">` +
          `<time datetime="${escapeHtml(event.date)}" class="font-mono text-xs font-bold text-ink-muted">${formatDate(event.date)}</time>` +
          '<div class="min-w-0">' +
          `<h3 class="text-base font-bold leading-snug">${modelLink}</h3>` +
          '<div class="mt-1.5 flex flex-wrap items-center gap-2 text-xs">' +
          (index === 0 ? '<span class="nb-tag nb-tag-brand">最新</span>' : '') +
          `<span class="${type.className}">${type.label}</span>` +
          (vendor
            ? `<a href="?page=vendor&slug=${encodeURIComponent(vendor.slug)}" data-link class="text-ink-muted transition hover:text-ink hover:underline">${escapeHtml(vendor.name)}</a>`
            : '') +
          '</div></div>' +
          `<a href="${escapeHtml(event.sourceUrl)}" target="_blank" rel="noreferrer" class="nb-link inline-flex items-center gap-1 text-xs sm:justify-self-end">${escapeHtml(event.sourceName)}${svgIcon('external-link', 'h-3.5 w-3.5')}</a>` +
          '</li>'
        );
      })
      .join('') +
    '</ol></section>';

  const vendorsSection =
    '<section class="mt-14">' +
    sectionHeaderHtml({
      eyebrow: '厂商',
      title: `收录的 ${vendors.length} 家厂商`,
      description: '地区、成立时间、旗下模型与综合榜最佳成绩。',
      href: '?page=vendors',
      linkLabel: '全部厂商',
    }) +
    '<div class="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">' +
    vendorOverview
      .map(({ vendor, modelCount, entryCount, best }) => {
        const rankLabel =
          best && best.rank !== null
            ? `<span class="${best.rank <= 3 ? 'bg-brand px-1 text-on-brand' : ''}">#${best.rank}</span>`
            : '—';
        return (
          `<a href="?page=vendor&slug=${encodeURIComponent(vendor.slug)}" data-link class="nb-box nb-lift group flex h-full flex-col p-4">` +
          '<div class="flex items-start gap-3">' +
          vendorLogoHtml(vendor.slug, vendor.name, 'md') +
          '<div class="min-w-0 flex-1">' +
          `<h3 class="text-base font-bold leading-snug transition group-hover:bg-brand group-hover:text-on-brand">${escapeHtml(vendor.name)}</h3>` +
          `<p class="mt-1 font-mono text-xs text-ink-muted">${escapeHtml(vendor.region)} · ${escapeHtml(vendor.founded)} 年成立</p>` +
          '</div></div>' +
          `<p class="mt-3 line-clamp-2 text-xs leading-relaxed text-ink-muted">${escapeHtml(vendor.summary)}</p>` +
          '<dl class="mt-auto grid grid-cols-3 border-[1.5px] border-line">' +
          `<div class="p-2"><dt class="text-[11px] text-ink-faint">模型</dt><dd class="mt-0.5 font-mono text-sm font-bold">${modelCount}</dd></div>` +
          `<div class="border-l-[1.5px] border-line p-2"><dt class="text-[11px] text-ink-faint">榜单</dt><dd class="mt-0.5 font-mono text-sm font-bold">${entryCount}</dd></div>` +
          `<div class="border-l-[1.5px] border-line p-2"><dt class="text-[11px] text-ink-faint">综合</dt><dd class="mt-0.5 font-mono text-sm font-bold">${rankLabel}</dd></div>` +
          '</dl></a>'
        );
      })
      .join('') +
    '</div></section>';

  const topSection =
    '<section class="mt-14">' +
    sectionHeaderHtml({
      eyebrow: '综合榜',
      title: '排行榜 Top 5',
      description: overall ? overall.metric : '综合榜',
      href: '?page=leaderboard',
      linkLabel: '完整榜单',
    }) +
    '<div class="nb-card mt-6 overflow-hidden"><div class="grid md:grid-cols-3">' +
    podium
      .map((entry, index) => {
        const width = top5Max > 0 ? Math.min(100, ((entry.score ?? 0) / top5Max) * 100) : 0;
        const name = entry.modelSlug
          ? `<a href="?page=model&slug=${encodeURIComponent(entry.modelSlug)}" data-link class="transition hover:bg-brand hover:text-on-brand">${escapeHtml(entry.model)}</a>`
          : escapeHtml(entry.model);
        return (
          `<article class="p-5 ${index > 0 ? 'border-t-[1.5px] border-line md:border-l-[1.5px] md:border-t-0' : ''}">` +
          '<div class="flex items-center justify-between gap-3">' +
          `<span class="inline-flex items-center border-[1.5px] border-line px-2 py-0.5 font-mono text-lg font-black ${entry.rank === 1 ? 'bg-brand text-on-brand' : 'bg-surface text-ink'}">#${escapeHtml(entry.rank)}</span>` +
          `<span class="font-mono text-2xl font-black tabular-nums">${escapeHtml(entry.score)}</span></div>` +
          `<h3 class="mt-3 text-base font-bold leading-snug">${name}</h3>` +
          `<p class="mt-1 text-xs text-ink-muted">${escapeHtml(entry.vendor)}${entry.variant ? ` · ${escapeHtml(entry.variant)}` : ''}</p>` +
          `<div class="nb-bar mt-4"><div class="nb-bar-fill ${entry.rank === 1 ? 'bg-brand' : 'bg-ink'}" style="width: ${width}%"></div></div>` +
          '</article>'
        );
      })
      .join('') +
    '</div>' +
    (runners.length > 0
      ? '<ol class="border-t-[1.5px] border-line">' +
        runners
          .map((entry, index) => {
            const width = top5Max > 0 ? Math.min(100, ((entry.score ?? 0) / top5Max) * 100) : 0;
            const name = entry.modelSlug
              ? `<a href="?page=model&slug=${encodeURIComponent(entry.modelSlug)}" data-link class="transition hover:bg-brand hover:text-on-brand">${escapeHtml(entry.model)}</a>`
              : escapeHtml(entry.model);
            return (
              `<li class="grid grid-cols-[3rem_minmax(0,1fr)_auto] items-center gap-3 px-5 py-3.5 ${index > 0 ? 'border-t border-line-soft' : ''}">` +
              `<span class="font-mono text-sm font-bold text-ink-muted">#${escapeHtml(entry.rank)}</span>` +
              `<div class="min-w-0"><h3 class="text-sm font-bold leading-snug">${name}</h3>` +
              `<p class="mt-0.5 text-xs text-ink-muted">${escapeHtml(entry.vendor)}${entry.variant ? ` · ${escapeHtml(entry.variant)}` : ''}</p></div>` +
              `<div class="flex items-center gap-3"><div class="nb-bar hidden w-28 sm:block"><div class="nb-bar-fill bg-ink" style="width: ${width}%"></div></div>` +
              `<span class="font-mono text-base font-black tabular-nums">${escapeHtml(entry.score)}</span></div></li>`
            );
          })
          .join('') +
        '</ol>'
      : '') +
    '</div>' +
    (overall
      ? '<p class="nb-panel mt-4 flex items-start gap-2 p-3 text-xs leading-relaxed text-ink-muted">' +
        svgIcon('info', 'mt-0.5 h-4 w-4 shrink-0 text-ink') +
        `<span>数据来源：<a href="${escapeHtml(overall.sourceUrl)}" target="_blank" rel="noreferrer" class="nb-link">${escapeHtml(overall.sourceName)}</a>，快照日期 ${escapeHtml(overall.snapshotDate)}。同一模型不同推理档位分别计入。</span></p>`
      : '') +
    '</section>';

  return hero + latestSection + vendorsSection + topSection;
}
