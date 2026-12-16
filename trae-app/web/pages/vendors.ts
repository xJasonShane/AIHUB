import { pageHeaderHtml, vendorCardHtml } from '../components.js';
import {
  getModelsByVendor,
  getSite,
  getVendorLeaderboardBest,
  getVendorLeaderboardEntries,
} from '../data.js';
import { escapeHtml } from '../format.js';
import type { UiState } from '../state.js';

const REGION_SLUGS: Record<string, string> = {
  美国: 'us',
  中国: 'cn',
  法国: 'fr',
  德国: 'de',
  英国: 'gb',
  加拿大: 'ca',
};

const REGION_LABELS: Array<[string, string]> = [
  ['all', '全部'],
  ['us', '美国'],
  ['cn', '中国'],
  ['fr', '法国'],
  ['de', '德国'],
  ['gb', '英国'],
  ['ca', '加拿大'],
];

const FILTER_BUTTON_CLASS =
  'inline-flex items-center border-[1.5px] border-line bg-surface px-2.5 py-1 text-xs transition hover:bg-surface-muted aria-pressed:bg-brand aria-pressed:text-on-brand';

export function renderVendors(state: UiState): string {
  const { vendors } = getSite();
  const regionCounts = new Map<string, number>();
  for (const vendor of vendors) {
    const slug = REGION_SLUGS[vendor.region] ?? 'other';
    regionCounts.set(slug, (regionCounts.get(slug) ?? 0) + 1);
  }

  const hasOpenWeights = (slug: string): boolean =>
    getModelsByVendor(slug).some((model) => model.openWeights);
  const openWeightCount = vendors.filter((vendor) => hasOpenWeights(vendor.slug)).length;

  const regionButtons = REGION_LABELS.filter(
    ([slug]) => slug === 'all' || (regionCounts.get(slug) ?? 0) > 0,
  )
    .map(([slug, label]) => {
      const count = slug === 'all' ? vendors.length : (regionCounts.get(slug) ?? 0);
      return (
        `<button type="button" data-action="vendor-region" data-region="${slug}" aria-pressed="${slug === state.vendorRegion ? 'true' : 'false'}" class="${FILTER_BUTTON_CLASS}">` +
        `${escapeHtml(label)}<span class="ml-1 font-mono text-[10px] opacity-60">${count}</span></button>`
      );
    })
    .join('');

  const visible = vendors.filter((vendor) => {
    const matchRegion = state.vendorRegion === 'all' || (REGION_SLUGS[vendor.region] ?? 'other') === state.vendorRegion;
    const matchOpen = !state.vendorOpenOnly || hasOpenWeights(vendor.slug);
    return matchRegion && matchOpen;
  });

  const cards = visible
    .map((vendor) => {
      const modelCount = getModelsByVendor(vendor.slug).length;
      return `<div class="h-full">${vendorCardHtml(
        vendor,
        modelCount,
        getVendorLeaderboardEntries(vendor.slug).length,
        getVendorLeaderboardBest(vendor.slug),
      )}</div>`;
    })
    .join('');

  const empty =
    visible.length === 0
      ? '<div class="nb-panel mt-4 p-6 text-center text-sm text-ink-muted">没有符合筛选条件的厂商，试试其他条件。</div>'
      : '';

  return (
    pageHeaderHtml({
      eyebrow: '厂商',
      title: '主流 AI 厂商',
      description: `共收录 ${vendors.length} 家厂商：含厂商简介、地区与成立时间、旗下模型、官方来源与综合榜成绩。支持按国家/地区与是否提供开放权重模型筛选。`,
    }) +
    '<div class="nb-box mt-6 p-3.5"><div class="flex flex-wrap items-center gap-2">' +
    '<span class="eyebrow mr-1">国家 / 地区</span>' +
    regionButtons +
    '<span aria-hidden="true" class="mx-1 hidden h-5 w-px bg-line-soft sm:inline-block"></span>' +
    `<button type="button" data-action="vendor-open" aria-pressed="${state.vendorOpenOnly ? 'true' : 'false'}" class="${FILTER_BUTTON_CLASS}">开放权重厂商<span class="ml-1 font-mono text-[10px] opacity-60">${openWeightCount}</span></button>` +
    `<span class="ml-auto font-mono text-[11px] text-ink-faint" aria-live="polite">显示 ${visible.length} / ${vendors.length} 家</span>` +
    '</div></div>' +
    (cards
      ? `<div class="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">${cards}</div>`
      : empty)
  );
}
