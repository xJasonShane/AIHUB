import { pageHeaderHtml } from '../components.js';
import { escapeHtml, logoAssetUrl } from '../format.js';
import { svgIcon } from '../icons.js';
import type { UiState } from '../state.js';
import { workshop } from '../../shared/workshop.js';

const ALL_TAB = { id: 'all', name: '全部' };

export function renderWorkshop(state: UiState): string {
  const { categories, items, note, updatedAt } = workshop;
  const activeId = categories.some((category) => category.id === state.workshopCategory)
    ? state.workshopCategory
    : ALL_TAB.id;

  const counts = new Map<string, number>();
  for (const item of items) {
    counts.set(item.category, (counts.get(item.category) ?? 0) + 1);
  }
  const visible = activeId === ALL_TAB.id ? items : items.filter((item) => item.category === activeId);
  const tabs = [ALL_TAB, ...categories]
    .map((tab) => {
      const isActive = tab.id === activeId;
      const count = tab.id === ALL_TAB.id ? items.length : (counts.get(tab.id) ?? 0);
      return (
        `<button type="button" role="tab" aria-selected="${isActive}" data-action="workshop-tab" data-id="${escapeHtml(tab.id)}" class="nb-btn px-3 py-1.5 ${isActive ? 'nb-btn-brand' : ''}">` +
        `${escapeHtml(tab.name)}<span class="font-mono text-[10px] opacity-60">${count}</span></button>`
      );
    })
    .join('');

  const toolbar =
    '<div class="nb-box flex flex-wrap items-center justify-between gap-3 p-4">' +
    `<div class="flex flex-wrap gap-2" role="tablist" aria-label="AI 工坊分类">${tabs}</div>` +
    `<span class="font-mono text-[11px] text-ink-faint" aria-live="polite">显示 ${visible.length} / ${items.length} 个站点</span>` +
    '</div>';

  const grid =
    visible.length > 0
      ? '<div class="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">' +
        visible
          .map((item) => {
            const logo = logoAssetUrl(item.logo);
            const logoHtml = logo
              ? `<img src="${escapeHtml(logo)}" alt="" class="h-full w-full object-contain" loading="lazy" decoding="async" />`
              : `<span class="font-display text-sm font-black text-[#171717]">${escapeHtml(item.name.slice(0, 1).toUpperCase())}</span>`;
            const tags =
              item.tags && item.tags.length > 0
                ? '<div class="mt-auto flex flex-wrap gap-1.5">' +
                  item.tags
                    .map(
                      (tag, index) =>
                        `<span class="nb-tag text-[10px] ${index === 0 ? 'nb-tag-soft' : ''}">${escapeHtml(tag)}</span>`,
                    )
                    .join('') +
                  '</div>'
                : '';
            return (
              `<a href="${escapeHtml(item.url)}" target="_blank" rel="noreferrer" class="nb-card nb-lift group flex h-full min-h-[124px] flex-col gap-3 p-3.5">` +
              '<div class="flex items-start gap-2.5">' +
              `<span aria-hidden="true" class="flex h-10 w-10 shrink-0 items-center justify-center border-[1.5px] border-line bg-white p-1.5">${logoHtml}</span>` +
              '<span class="min-w-0 flex-1 pt-0.5">' +
              `<span class="block truncate text-sm font-bold leading-tight">${escapeHtml(item.name)}</span>` +
              (item.summary
                ? `<span class="mt-1 block truncate text-[11px] text-ink-muted">${escapeHtml(item.summary)}</span>`
                : '') +
              '</span>' +
              svgIcon('external-link', 'mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-faint group-hover:text-ink') +
              '</div>' +
              tags +
              '</a>'
            );
          })
          .join('') +
        '</div>'
      : '<div class="nb-panel mt-4 p-8 text-center"><p class="text-sm font-bold">暂无收录内容</p>' +
        '<p class="mx-auto mt-2 max-w-xl text-xs leading-relaxed text-ink-muted">分类筛选、卡片结构与本页框架已就绪，导航条目还在整理中；后续补充分类与站点后会自动展示在这里。</p></div>';

  return (
    pageHeaderHtml({
      eyebrow: '工坊',
      title: 'AI 工坊',
      description: `分类收录的 AI 工具与站点导航，共 ${categories.length} 个分类、${items.length} 个站点。本页先搭好分类筛选与卡片框架，条目数据后续补充。`,
    }) +
    toolbar +
    grid +
    `<p class="nb-panel mt-6 p-4 text-xs leading-relaxed text-ink-muted">说明：${escapeHtml(note)}（数据更新日期：${escapeHtml(updatedAt)}）</p>`
  );
}
