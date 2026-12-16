import { sectionHeaderHtml } from '../components.js';
import {
  getModel,
  getModelScores,
  getSite,
  getTimelineByModel,
  getVendor,
} from '../data.js';
import { EVENT_TYPE_META, escapeHtml, formatDate, getEventType } from '../format.js';
import { svgIcon } from '../icons.js';

export function renderModel(slug: string): string {
  const model = getModel(slug);
  if (!model) {
    return (
      '<div class="nb-panel p-8 text-center"><p class="text-sm font-bold">未找到该模型</p>' +
      '<a href="?page=home" data-link class="nb-btn mt-4">返回首页</a></div>'
    );
  }

  const vendor = getVendor(model.vendor);
  const events = getTimelineByModel(model.slug);
  const scores = getModelScores(model.slug).map(({ category, entry }) => {
    const maxScore = category.entries.reduce((max, item) => Math.max(max, item.score ?? 0), 0);
    const width =
      entry.score === null
        ? 0
        : category.unit === '%'
          ? Math.min(100, entry.score)
          : maxScore > 0
            ? Math.min(100, (entry.score / maxScore) * 100)
            : 0;
    return { category, entry, width };
  });
  const specs = model.specs ? Object.entries(model.specs) : [];
  const relatedModels = getSite()
    .models.filter((item) => item.vendor === model.vendor && item.slug !== model.slug)
    .sort((a, b) => b.releaseDate.localeCompare(a.releaseDate))
    .slice(0, 8);

  const meta = [
    { label: '所属厂商', value: vendor ? vendor.name : model.vendor, mono: false },
    { label: '发布日期', value: model.releaseDate, mono: true },
    { label: '模型类别', value: model.category ?? '—', mono: false },
    { label: '模型系列', value: model.series ?? '—', mono: false },
    { label: '发布类型', value: model.releaseType ?? '—', mono: false },
    { label: '开放权重', value: model.openWeights ? '是' : '—', mono: false },
    { label: '记录来源', value: model.sourceName, mono: false },
    { label: '榜单收录', value: `${scores.length} 个分类`, mono: true },
  ];

  const breadcrumb =
    '<nav class="mb-6 flex flex-wrap items-center gap-2 font-mono text-xs text-ink-faint" aria-label="面包屑">' +
    '<a href="?page=home" data-link class="nb-link">首页</a><span>/</span>' +
    '<a href="?page=vendors" data-link class="nb-link">厂商</a>' +
    (vendor
      ? `<span>/</span><a href="?page=vendor&slug=${encodeURIComponent(vendor.slug)}" data-link class="nb-link">${escapeHtml(vendor.name)}</a>`
      : '') +
    `<span>/</span><span class="text-ink">${escapeHtml(model.name)}</span></nav>`;

  const header =
    '<header class="nb-card p-6 sm:p-8"><p class="eyebrow">模型档案</p>' +
    `<h1 class="mt-3 text-3xl leading-tight sm:text-5xl">${escapeHtml(model.name)}</h1>` +
    '<div class="mt-4 flex flex-wrap items-center gap-2">' +
    (vendor
      ? `<a href="?page=vendor&slug=${encodeURIComponent(vendor.slug)}" data-link class="nb-tag nb-tag-solid">${escapeHtml(vendor.name)}</a>`
      : '') +
    `<span class="nb-tag font-mono">${formatDate(model.releaseDate)} 发布</span></div>` +
    '<dl class="mt-6 grid gap-[1.5px] border-[1.5px] border-line bg-line sm:grid-cols-4">' +
    meta
      .map(
        (item) =>
          `<div class="bg-surface p-3"><dt class="text-xs text-ink-faint">${escapeHtml(item.label)}</dt><dd class="mt-1 text-sm font-bold break-words ${item.mono ? 'font-mono' : ''}">${escapeHtml(item.value)}</dd></div>`,
      )
      .join('') +
    '</dl>' +
    '<div class="mt-6 flex flex-wrap items-center gap-3">' +
    `<a href="${escapeHtml(model.officialUrl)}" target="_blank" rel="noreferrer" class="nb-btn nb-btn-primary">官方公告${svgIcon('external-link', 'h-3.5 w-3.5')}</a>` +
    (vendor
      ? `<a href="?page=vendor&slug=${encodeURIComponent(vendor.slug)}" data-link class="nb-btn">${escapeHtml(vendor.name)} 厂商页${svgIcon('arrow-right', 'h-3.5 w-3.5')}</a>`
      : '') +
    '</div></header>';

  const intro =
    '<section class="mt-12">' +
    sectionHeaderHtml({ eyebrow: '介绍', title: '模型介绍' }) +
    `<p class="nb-panel mt-4 max-w-3xl p-5 text-sm leading-relaxed text-ink-muted sm:text-base">${escapeHtml(model.summary)}</p>` +
    '</section>';

  const highlights =
    '<section class="mt-12">' +
    sectionHeaderHtml({ eyebrow: '特点', title: '核心特点' }) +
    '<ul class="mt-4 grid gap-4 sm:grid-cols-3">' +
    model.highlights
      .map(
        (item, index) =>
          `<li class="nb-box p-4"><span class="font-mono text-xs text-ink-faint">0${index + 1}</span><p class="mt-2 text-sm leading-relaxed text-ink-muted">${escapeHtml(item)}</p></li>`,
      )
      .join('') +
    '</ul></section>';

  const specsSection =
    specs.length > 0
      ? '<section class="mt-12">' +
        sectionHeaderHtml({ eyebrow: '规格', title: '公开参数' }) +
        '<div class="nb-box mt-4 overflow-hidden"><dl class="text-sm">' +
        specs
          .map(
            ([label, value], index) =>
              `<div class="flex flex-col sm:flex-row ${index > 0 ? 'border-t border-line-soft' : ''}">` +
              `<dt class="bg-surface-muted px-4 py-3 font-bold sm:w-44 sm:shrink-0">${escapeHtml(label)}</dt>` +
              `<dd class="px-4 py-3 font-mono break-words">${escapeHtml(value)}</dd></div>`,
          )
          .join('') +
        '</dl></div>' +
        (model.specsSource
          ? '<p class="nb-panel mt-4 flex items-start gap-2 p-3 text-xs leading-relaxed text-ink-muted">' +
            svgIcon('info', 'mt-0.5 h-4 w-4 shrink-0 text-ink') +
            `<span class="break-all">规格来源：<a href="${escapeHtml(model.specsSource)}" target="_blank" rel="noreferrer" class="nb-link">${escapeHtml(model.specsSource)}</a></span></p>`
          : '') +
        '</section>'
      : '';

  const scoresSection =
    scores.length > 0
      ? '<section class="mt-12">' +
        sectionHeaderHtml({
          eyebrow: '评测',
          title: '评测数据',
          description: '来自公开榜单的快照评分，不同来源之间不可直接比较。',
        }) +
        '<div class="nb-box mt-4 overflow-x-auto"><table class="w-full border-collapse text-sm sm:min-w-[34rem]">' +
        '<thead><tr class="nb-invert text-left text-xs"><th class="px-3 py-3 font-bold sm:px-4">分类</th>' +
        '<th class="hidden px-4 py-3 font-bold sm:table-cell">指标</th>' +
        '<th class="px-3 py-3 font-bold sm:px-4">排名</th>' +
        '<th class="w-28 px-3 py-3 text-right font-bold sm:w-48 sm:px-4">评分</th></tr></thead><tbody>' +
        scores
          .map(({ category, entry, width }, index) => {
            const scoreCell =
              entry.score === null
                ? '<div class="flex justify-end"><span class="nb-tag nb-tag-soft">暂无可靠数据</span></div>'
                : '<div class="flex items-center justify-end gap-3">' +
                  `<div class="nb-bar hidden w-24 sm:block"><div class="nb-bar-fill bg-ink" style="width: ${width}%"></div></div>` +
                  `<span class="whitespace-nowrap font-mono text-base font-black tabular-nums">${category.unit === '%' ? `${escapeHtml(entry.score)}%` : escapeHtml(entry.score)}` +
                  (entry.ci ? `<span class="ml-1.5 text-xs font-bold text-ink-muted">${escapeHtml(entry.ci)}</span>` : '') +
                  '</span></div>';
            return (
              `<tr class="hover:bg-surface-muted ${index > 0 ? 'border-t border-line-soft' : ''}">` +
              `<td class="px-3 py-3 font-bold sm:px-4">${escapeHtml(category.name)}` +
              `<a href="${escapeHtml(category.sourceUrl)}" target="_blank" rel="noreferrer" class="nb-link mt-1 inline-flex items-center gap-1 text-xs font-normal sm:hidden">${escapeHtml(category.metric)}${svgIcon('external-link', 'h-3.5 w-3.5')}</a></td>` +
              `<td class="hidden px-4 py-3 text-ink-muted sm:table-cell"><a href="${escapeHtml(category.sourceUrl)}" target="_blank" rel="noreferrer" class="nb-link inline-flex items-center gap-1">${escapeHtml(category.metric)}${svgIcon('external-link', 'h-3.5 w-3.5')}</a></td>` +
              `<td class="px-3 py-3 sm:px-4"><div class="flex flex-wrap items-center gap-2"><span class="font-mono font-bold">${entry.rank === null ? '—' : `#${entry.rank}`}</span>` +
              (entry.variant ? `<span class="nb-tag nb-tag-soft font-mono">${escapeHtml(entry.variant)}</span>` : '') +
              '</div></td>' +
              `<td class="px-3 py-3 sm:px-4">${scoreCell}</td></tr>`
            );
          })
          .join('') +
        '</tbody></table></div></section>'
      : '';

  const eventsSection =
    events.length > 0
      ? '<section class="mt-12">' +
        sectionHeaderHtml({ eyebrow: '时间线', title: '相关发布记录' }) +
        '<ol class="nb-box mt-4">' +
        events
          .map((event, index) => {
            const type = EVENT_TYPE_META[getEventType(event)];
            return (
              `<li class="grid gap-3 p-4 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-4 sm:px-5 ${index > 0 ? 'border-t-[1.5px] border-line' : ''}">` +
              `<time datetime="${escapeHtml(event.date)}" class="font-mono text-xs font-bold text-ink-muted">${formatDate(event.date)}</time>` +
              `<div class="min-w-0"><h3 class="text-base font-bold leading-snug">${escapeHtml(event.name)}</h3>` +
              '<div class="mt-1.5 flex flex-wrap items-center gap-2 text-xs">' +
              `<span class="${type.className}">${type.label}</span>` +
              `<a href="${escapeHtml(event.sourceUrl)}" target="_blank" rel="noreferrer" class="nb-link inline-flex items-center gap-1">${escapeHtml(event.sourceName)}${svgIcon('external-link', 'h-3.5 w-3.5')}</a>` +
              '</div>' +
              `<p class="mt-2 text-sm leading-relaxed text-ink-muted">${escapeHtml(event.summary)}</p></div></li>`
            );
          })
          .join('') +
        '</ol></section>'
      : '';

  const relatedSection =
    relatedModels.length > 0
      ? '<section class="mt-12">' +
        sectionHeaderHtml({
          eyebrow: '相关模型',
          title: `${vendor ? vendor.name : '同厂商'}的其他模型`,
          description: '按发布时间倒序。',
        }) +
        '<ul class="nb-box mt-4">' +
        relatedModels
          .map(
            (item, index) =>
              `<li class="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5 ${index > 0 ? 'border-t border-line-soft' : ''}">` +
              `<a href="?page=model&slug=${encodeURIComponent(item.slug)}" data-link class="text-sm font-bold transition hover:bg-brand hover:text-on-brand">${escapeHtml(item.name)}</a>` +
              `<span class="font-mono text-xs text-ink-muted">${escapeHtml(item.releaseDate)}</span></li>`,
          )
          .join('') +
        '</ul></section>'
      : '';

  return (
    breadcrumb +
    header +
    intro +
    highlights +
    specsSection +
    scoresSection +
    eventsSection +
    relatedSection
  );
}
