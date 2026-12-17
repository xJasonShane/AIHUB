import { mountApp } from '@byted-trae/trae-app-kit/web';
import { stateSchema } from '../shared/schema.js';
import type { SiteDataPayload } from './data.js';
import { getModel, getSite, getVendor, setSiteData } from './data.js';
import { escapeHtml } from './format.js';
import { svgIcon } from './icons.js';
import { renderHome } from './pages/home.js';
import { renderLeaderboard } from './pages/leaderboard.js';
import { renderModel } from './pages/model.js';
import { renderTimeline } from './pages/timeline.js';
import { renderVendor } from './pages/vendor.js';
import { renderVendors } from './pages/vendors.js';
import { parseRoute, routeHref, type Route } from './router.js';
import { createUiState, type UiState } from './state.js';

const root = document.getElementById('app') ?? document.body;

try {
  const stored = localStorage.getItem('aihub-theme');
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  if (stored === 'dark' || (!stored && prefersDark)) {
    document.documentElement.classList.add('dark');
  }
} catch {
  // 存储不可用时保持浅色主题
}

interface OpenViewPayload {
  view?: string;
  slug?: string;
  category?: string;
}

let pendingRoute: Route | null = null;

function routeFromView(payload: OpenViewPayload): Route | null {
  switch (payload.view) {
    case 'home':
      return { name: 'home' };
    case 'vendors':
      return { name: 'vendors' };
    case 'vendor':
      return payload.slug ? { name: 'vendor', slug: payload.slug } : null;
    case 'model':
      return payload.slug ? { name: 'model', slug: payload.slug } : null;
    case 'timeline':
      return { name: 'timeline' };
    case 'leaderboard':
      return payload.category
        ? { name: 'leaderboard', category: payload.category }
        : { name: 'leaderboard' };
    default:
      return null;
  }
}

const app = mountApp({
  name: 'aihub',
  state: stateSchema,
  render() {
    // 界面由站点数据驱动，连接成功只用于触发初次读取。
  },
  onResult(result) {
    if (result.isError) {
      return;
    }
    const payload = (result.structuredContent ?? {}) as OpenViewPayload;
    const route = routeFromView(payload);
    if (!route) {
      return;
    }
    if (!state) {
      pendingRoute = route;
      return;
    }
    navigate(route, true);
  },
});

let state: UiState | null = null;
let bandObserver: ResizeObserver | undefined;

const NAV_ITEMS: Array<{ key: string; href: string; label: string; icon: string }> = [
  { key: 'home', href: '?page=home', label: '首页', icon: 'home' },
  { key: 'vendors', href: '?page=vendors', label: '厂商', icon: 'building' },
  { key: 'timeline', href: '?page=timeline', label: '模型时间线', icon: 'history' },
  { key: 'leaderboard', href: '?page=leaderboard', label: '模型排行榜', icon: 'trophy' },
];

const FOOTER_LINKS = [
  { href: '?page=timeline', index: '01', label: '模型时间线', desc: '按年份归档的模型发布记录' },
  { href: '?page=vendors', index: '02', label: '厂商目录', desc: '厂商资料、旗下模型与榜单成绩' },
  { href: '?page=leaderboard', index: '03', label: '模型排行榜', desc: '公开榜单评分、来源与快照日期' },
];

function navActive(route: Route, key: string): boolean {
  if (key === 'home') return route.name === 'home';
  if (key === 'vendors') return route.name === 'vendors' || route.name === 'vendor';
  return route.name === key;
}

function navClass(active: boolean): string {
  return `flex items-center gap-2 border-[1.5px] px-3 py-1.5 text-sm font-bold transition ${
    active
      ? 'border-line bg-brand text-on-brand'
      : 'border-transparent hover:border-line hover:bg-surface-muted'
  }`;
}

function buildHeader(ui: UiState): string {
  const navItems = NAV_ITEMS.map((item) => {
    const active = navActive(ui.route, item.key);
    return (
      `<a href="${item.href}" data-link aria-current="${active ? 'page' : 'none'}" class="${navClass(active)}">` +
      svgIcon(item.icon, 'h-4 w-4 shrink-0') +
      `${escapeHtml(item.label)}</a>`
    );
  }).join('');

  const mobileNav = ui.menuOpen
    ? '<nav class="border-t-[1.5px] border-line bg-surface px-4 py-3 sm:px-8 lg:hidden" aria-label="移动端导航">' +
      '<ul class="grid gap-2 sm:grid-cols-2">' +
      NAV_ITEMS.map((item) => {
        const active = navActive(ui.route, item.key);
        return (
          `<li><a href="${item.href}" data-link aria-current="${active ? 'page' : 'none'}" class="${navClass(active)}">` +
          svgIcon(item.icon, 'h-4 w-4 shrink-0') +
          `${escapeHtml(item.label)}</a></li>`
        );
      }).join('') +
      '</ul>' +
      `<p class="mt-3 font-mono text-xs text-ink-faint">数据快照 ${escapeHtml(getSite().updatedAt)}</p></nav>`
    : '';

  return (
    '<header class="sticky top-0 z-40 border-b-[1.5px] border-line bg-surface">' +
    '<div class="mx-auto flex w-full max-w-[1400px] items-center gap-3 px-4 py-3 sm:px-8">' +
    '<a href="?page=home" data-link class="flex items-center gap-2.5">' +
    '<svg viewBox="0 0 24 24" aria-hidden="true" class="h-8 w-8 shrink-0 border-[1.5px] border-line">' +
    '<rect width="24" height="24" fill="var(--brand)"></rect>' +
    '<rect x="4" y="14" width="4" height="6" fill="#171717"></rect>' +
    '<rect x="10" y="10" width="4" height="10" fill="#171717"></rect>' +
    '<rect x="16" y="5" width="4" height="15" fill="#171717"></rect></svg>' +
    '<span class="font-display text-xl font-black tracking-tight">AIHUB</span></a>' +
    `<nav class="ml-4 hidden items-center gap-1 lg:flex" aria-label="主导航">${navItems}</nav>` +
    '<div class="ml-auto flex items-center gap-2">' +
    `<span class="hidden border-[1.5px] border-line-soft bg-surface-muted px-2 py-1 font-mono text-xs text-ink-muted xl:inline-block">数据快照 ${escapeHtml(getSite().updatedAt)}</span>` +
    `<button type="button" data-action="toggle-theme" aria-label="${ui.dark ? '切换到浅色主题' : '切换到深色主题'}" class="nb-btn px-2 py-1.5">${svgIcon(ui.dark ? 'sun' : 'moon', 'h-4 w-4')}</button>` +
    `<button type="button" data-action="toggle-menu" aria-label="${ui.menuOpen ? '收起导航' : '展开导航'}" aria-expanded="${ui.menuOpen}" class="nb-btn px-2 py-1.5 lg:hidden">${svgIcon(ui.menuOpen ? 'x' : 'menu', 'h-4 w-4')}</button>` +
    '</div></div>' +
    mobileNav +
    '</header>'
  );
}

function buildFooter(): string {
  const links = FOOTER_LINKS.map(
    (link) =>
      `<a href="${link.href}" data-link class="nb-box nb-lift group flex flex-col gap-1.5 p-4">` +
      `<span class="font-mono text-xs text-ink-faint">${link.index}</span>` +
      `<span class="text-base font-bold">${escapeHtml(link.label)}</span>` +
      `<span class="text-xs leading-relaxed text-ink-muted">${escapeHtml(link.desc)}</span>` +
      '<span class="mt-2 inline-flex items-center gap-1 text-xs font-bold group-hover:underline">' +
      '进入' +
      svgIcon('arrow-right', 'h-3.5 w-3.5') +
      '</span></a>',
  ).join('');

  return (
    '<footer class="mt-16 border-t-[1.5px] border-line bg-surface">' +
    '<div class="mx-auto w-full max-w-[1400px] px-4 py-8 sm:px-8">' +
    `<div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">${links}</div>` +
    `<p class="mt-6 text-xs leading-relaxed text-ink-faint">AIHUB 第一阶段 MVP · 数据保存在本地 JSON 文件中，页面与数据分离，便于后续扩展。数据快照：${escapeHtml(getSite().updatedAt)}。</p>` +
    '</div></footer>'
  );
}

function renderPageHtml(ui: UiState): string {
  const route = ui.route;
  switch (route.name) {
    case 'home':
      return renderHome();
    case 'vendors':
      return renderVendors(ui);
    case 'vendor':
      return renderVendor(route.slug);
    case 'model':
      return renderModel(route.slug);
    case 'timeline':
      return renderTimeline(ui);
    case 'leaderboard':
      return renderLeaderboard(ui);
    default:
      return renderHome();
  }
}

function pageTitle(route: Route): string {
  switch (route.name) {
    case 'home':
      return 'AI 模型信息平台';
    case 'vendors':
      return '厂商';
    case 'vendor':
      return getVendor(route.slug)?.name ?? '厂商';
    case 'model':
      return getModel(route.slug)?.name ?? '模型';
    case 'timeline':
      return '模型时间线';
    case 'leaderboard':
      return '模型排行榜';
    default:
      return 'AI 模型信息平台';
  }
}

function updateBandButtons(): void {
  if (!root) return;
  const scroller = root.querySelector<HTMLElement>('[data-band-scroller]');
  if (!scroller) return;
  const prev = root.querySelector<HTMLButtonElement>('[data-action="band-prev"]');
  const next = root.querySelector<HTMLButtonElement>('[data-action="band-next"]');
  const canPrev = scroller.scrollLeft > 4;
  const canNext = scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 4;
  if (prev) prev.disabled = !canPrev;
  if (next) next.disabled = !canNext;
}

function bindBandScroller(): void {
  bandObserver?.disconnect();
  bandObserver = undefined;
  const scroller = root?.querySelector<HTMLElement>('[data-band-scroller]');
  if (!scroller) return;
  scroller.scrollLeft = scroller.scrollWidth;
  updateBandButtons();
  scroller.addEventListener('scroll', updateBandButtons, { passive: true });
  if (typeof ResizeObserver !== 'undefined') {
    bandObserver = new ResizeObserver(updateBandButtons);
    bandObserver.observe(scroller);
  }
}

function renderShell(options: { restoreSearchFocus?: boolean } = {}): void {
  if (!state || !root) return;
  document.title = `${pageTitle(state.route)} · AIHUB`;
  root.innerHTML =
    buildHeader(state) +
    `<main class="mx-auto w-full max-w-[1400px] flex-1 px-4 py-8 sm:px-8 sm:py-10">${renderPageHtml(state)}</main>` +
    buildFooter();
  bindBandScroller();
  if (options.restoreSearchFocus) {
    const input = root.querySelector<HTMLInputElement>('[data-input="lb-search"]');
    if (input) {
      input.focus();
      const end = input.value.length;
      const type = input.type;
      input.type = 'text';
      input.setSelectionRange(end, end);
      input.type = type;
    }
  }
}

function applyHistory(route: Route, push: boolean): void {
  try {
    const historyState = { route };
    if (app.mode === 'web') {
      if (push) {
        window.history.pushState(historyState, '', routeHref(route));
      } else {
        window.history.replaceState(historyState, '', routeHref(route));
      }
    } else if (push) {
      // 端内沙箱文档地址为 about:blank/data，只写历史状态不改 URL，避免触发文档导航。
      window.history.pushState(historyState, '');
    } else {
      window.history.replaceState(historyState, '');
    }
  } catch {
    // 某些宿主沙箱历史 API 受限时忽略，页面仍按内存路由渲染。
  }
}

function navigate(route: Route, push: boolean): void {
  if (!state) return;
  state.route = route;
  if (route.name === 'leaderboard') {
    state.leaderboardCategory = route.category ?? '';
  }
  state.menuOpen = false;
  applyHistory(route, push);
  renderShell();
  window.scrollTo({ top: 0 });
}

function showLoading(text: string): void {
  if (!root) return;
  root.innerHTML =
    `<div class="flex min-h-screen items-center justify-center p-8 text-sm text-ink-muted">${escapeHtml(text)}</div>`;
}

function showError(error: unknown): void {
  if (!root) return;
  const message = error instanceof Error ? error.message : String(error);
  root.innerHTML =
    '<div class="flex min-h-screen items-center justify-center p-8"><div class="nb-panel max-w-md p-6 text-center">' +
    '<p class="text-base font-bold">数据加载失败</p>' +
    `<p class="mt-2 text-xs leading-relaxed text-ink-muted">${escapeHtml(message)}</p>` +
    '<button type="button" data-action="retry" class="nb-btn nb-btn-primary mt-4">重新加载</button>' +
    '</div></div>';
}

async function load(): Promise<void> {
  showLoading('正在连接…');
  try {
    await app.ready;
    showLoading('正在加载数据…');
    const payload = await app.read<SiteDataPayload>({
      path: '/api/site-data',
      tool: 'get_site_data',
    });
    setSiteData(payload ?? {});
    const initialRoute = pendingRoute ?? parseRoute(window.location.search);
    pendingRoute = null;
    state = createUiState(
      initialRoute,
      document.documentElement.classList.contains('dark'),
    );
    applyHistory(state.route, false);
    renderShell();
  } catch (error) {
    showError(error);
  }
}

function onPopState(): void {
  if (!state) return;
  const stored = (window.history.state as { route?: Route } | null)?.route;
  state.route = stored?.name ? stored : parseRoute(window.location.search);
  if (state.route.name === 'leaderboard') {
    state.leaderboardCategory = state.route.category ?? '';
  }
  state.menuOpen = false;
  renderShell();
}

function onRootClick(event: MouseEvent): void {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const link = target.closest('a[data-link]');
  if (link) {
    event.preventDefault();
    const href = link.getAttribute('href') ?? '';
    const index = href.indexOf('?');
    navigate(parseRoute(index >= 0 ? href.slice(index) : ''), true);
    return;
  }
  const actionEl = target.closest<HTMLElement>('[data-action]');
  if (!actionEl || !state) return;
  handleAction(actionEl.dataset.action ?? '', actionEl);
}

function onRootInput(event: Event): void {
  const target = event.target;
  if (!state || !(target instanceof HTMLInputElement)) return;
  if (target.dataset.input === 'lb-search') {
    state.leaderboardQuery = target.value;
    renderShell({ restoreSearchFocus: true });
  }
}

function handleAction(action: string, el: HTMLElement): void {
  if (!state) return;
  switch (action) {
    case 'retry':
      void load();
      return;
    case 'toggle-theme': {
      state.dark = !state.dark;
      document.documentElement.classList.toggle('dark', state.dark);
      try {
        localStorage.setItem('aihub-theme', state.dark ? 'dark' : 'light');
      } catch {
        // 存储不可用时只影响偏好记忆
      }
      renderShell();
      return;
    }
    case 'toggle-menu':
      state.menuOpen = !state.menuOpen;
      renderShell();
      return;
    case 'vendor-region':
      state.vendorRegion = el.dataset.region ?? 'all';
      renderShell();
      return;
    case 'vendor-open':
      state.vendorOpenOnly = !state.vendorOpenOnly;
      renderShell();
      return;
    case 'timeline-vendor':
      state.timelineVendor = el.dataset.vendor ?? 'all';
      renderShell();
      return;
    case 'timeline-order':
      state.timelineOrder = state.timelineOrder === 'desc' ? 'asc' : 'desc';
      renderShell();
      return;
    case 'lb-tab': {
      const category = el.dataset.id ?? '';
      state.leaderboardCategory = category;
      state.route = category
        ? { name: 'leaderboard', category }
        : { name: 'leaderboard' };
      applyHistory(state.route, false);
      renderShell();
      return;
    }
    case 'band-prev':
    case 'band-next': {
      const scroller = root?.querySelector<HTMLElement>('[data-band-scroller]');
      if (!scroller) return;
      const max = scroller.scrollWidth - scroller.clientWidth;
      const direction = action === 'band-prev' ? -1 : 1;
      const target = Math.min(max, Math.max(0, scroller.scrollLeft + direction * 448));
      scroller.scrollTo({ left: target, behavior: 'smooth' });
      updateBandButtons();
      return;
    }
    default:
      return;
  }
}

root.addEventListener('click', onRootClick);
root.addEventListener('input', onRootInput);
window.addEventListener('popstate', onPopState);

void load();
