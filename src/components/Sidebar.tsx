import { useEffect, useState } from 'react';
import {
  Building2,
  History,
  Home,
  Menu,
  Moon,
  Sun,
  Trophy,
  X,
} from 'lucide-react';
import type { Vendor } from '../types';

interface Props {
  pathname: string;
  vendors: Vendor[];
  updatedAt: string;
}

const NAV_ITEMS = [
  { href: '/', label: '首页', icon: Home },
  { href: '/vendors.html', label: '厂商', icon: Building2 },
  { href: '/timeline.html', label: '模型时间线', icon: History },
  { href: '/leaderboard.html', label: '模型排行榜', icon: Trophy },
];

function normalizePath(path: string): string {
  return path.replace(/\.html$/, '').replace(/\/index$/, '/');
}

function isActive(pathname: string, href: string): boolean {
  const current = normalizePath(pathname);
  const target = normalizePath(href);
  if (target === '/') return current === '/';
  return current === target || current.startsWith(`${target}/`);
}

export default function Sidebar({ pathname, vendors, updatedAt }: Props) {
  const [open, setOpen] = useState(false);
  const [dark, setDark] = useState(false);

  useEffect(() => {
    setDark(document.documentElement.classList.contains('dark'));
  }, []);

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  function toggleTheme() {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle('dark', next);
    localStorage.setItem('aihub-theme', next ? 'dark' : 'light');
  }

  return (
    <>
      <header className="sticky top-0 z-30 flex items-center gap-3 border-b-2 border-line bg-surface px-4 py-3 lg:hidden">
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="打开导航"
          className="nb-btn bg-surface px-2 py-1.5"
        >
          <Menu className="h-5 w-5" />
        </button>
        <a href="/" className="flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center border-2 border-line bg-nb-yellow text-xs font-black text-nb-on">
            AI
          </span>
          <span className="font-display text-lg font-black tracking-tight">AIHUB</span>
        </a>
        <button
          type="button"
          onClick={toggleTheme}
          aria-label="切换主题"
          className="nb-btn ml-auto px-2 py-1.5"
        >
          {dark ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
        </button>
      </header>

      {open && (
        <div
          className="fixed inset-0 z-40 bg-black/50 lg:hidden"
          onClick={() => setOpen(false)}
          aria-hidden="true"
        />
      )}

      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-68 flex-col border-r-2 border-line bg-surface transition-transform lg:sticky lg:top-0 lg:z-auto lg:h-screen lg:translate-x-0 ${
          open ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex items-center gap-3 border-b-2 border-line px-5 py-4">
          <a href="/" className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center border-2 border-line bg-nb-yellow text-sm font-black text-nb-on shadow-[var(--shadow-sm)]">
              AI
            </span>
            <span className="font-display text-xl font-black tracking-tight">AIHUB</span>
          </a>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="关闭导航"
            className="nb-btn ml-auto px-2 py-1.5 lg:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex-1 space-y-7 overflow-y-auto px-4 py-6">
          <div>
            <p className="px-1 pb-3 text-xs font-black uppercase tracking-widest text-ink-muted">
              导航
            </p>
            <ul className="space-y-2">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = isActive(pathname, item.href);
                return (
                  <li key={item.href}>
                    <a
                      href={item.href}
                      aria-current={active ? 'page' : undefined}
                      className={`flex items-center gap-2.5 border-2 border-line px-3 py-2 text-sm font-bold transition ${
                        active
                          ? 'nb-yellow shadow-[var(--shadow-sm)]'
                          : 'bg-surface hover:bg-surface-muted'
                      }`}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      {item.label}
                    </a>
                  </li>
                );
              })}
            </ul>
          </div>

          <div>
            <p className="px-1 pb-3 text-xs font-black uppercase tracking-widest text-ink-muted">
              主流厂商
            </p>
            <ul className="space-y-2">
              {vendors.map((vendor) => {
                const href = `/vendors/${vendor.slug}.html`;
                const active = normalizePath(pathname) === normalizePath(href);
                return (
                  <li key={vendor.slug}>
                    <a
                      href={href}
                      aria-current={active ? 'page' : undefined}
                      className={`flex items-center gap-2.5 border-2 border-line px-3 py-1.5 text-sm font-bold transition ${
                        active
                          ? 'nb-yellow shadow-[var(--shadow-sm)]'
                          : 'bg-surface hover:bg-surface-muted'
                      }`}
                    >
                      <span className="h-2 w-2 shrink-0 bg-ink" aria-hidden="true" />
                      {vendor.name}
                    </a>
                  </li>
                );
              })}
            </ul>
          </div>
        </nav>

        <div className="space-y-3 border-t-2 border-line px-4 py-4">
          <button
            type="button"
            onClick={toggleTheme}
            className="nb-btn w-full justify-start bg-surface text-ink"
          >
            {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            {dark ? '切换到浅色主题' : '切换到深色主题'}
          </button>
          <p className="nb-box p-3 text-xs leading-relaxed text-ink-muted">
            数据快照：{updatedAt}
            <br />
            全部条目均标注官方或榜单来源
          </p>
        </div>
      </aside>
    </>
  );
}
