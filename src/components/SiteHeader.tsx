import { useEffect, useState } from 'react';
import {
  Building2,
  History,
  Home,
  Menu,
  Moon,
  Sun,
  Trophy,
  Wrench,
  X,
} from 'lucide-react';

interface Props {
  pathname: string;
  updatedAt: string;
}

const NAV_ITEMS = [
  { href: '/', label: '首页', icon: Home },
  { href: '/vendors.html', label: '厂商', icon: Building2 },
  { href: '/timeline.html', label: '模型时间线', icon: History },
  { href: '/leaderboard.html', label: '模型排行榜', icon: Trophy },
  { href: '/workshop.html', label: 'AI 工坊', icon: Wrench },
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

function navClass(active: boolean): string {
  return `flex items-center gap-2 border-[1.5px] px-3 py-1.5 text-sm font-bold transition ${
    active
      ? 'border-line bg-brand text-on-brand'
      : 'border-transparent hover:border-line hover:bg-surface-muted'
  }`;
}

export default function SiteHeader({ pathname, updatedAt }: Props) {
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
    <header className="sticky top-0 z-40 border-b-[1.5px] border-line bg-surface">
      <div className="mx-auto flex w-full max-w-[1400px] items-center gap-3 px-4 py-3 sm:px-8">
        <a href="/" className="flex items-center gap-2.5">
          <svg
            viewBox="0 0 24 24"
            aria-hidden="true"
            className="h-8 w-8 shrink-0 border-[1.5px] border-line"
          >
            <rect width="24" height="24" fill="var(--brand)" />
            <rect x="4" y="14" width="4" height="6" fill="#171717" />
            <rect x="10" y="10" width="4" height="10" fill="#171717" />
            <rect x="16" y="5" width="4" height="15" fill="#171717" />
          </svg>
          <span className="font-display text-xl font-black tracking-tight">AIHUB</span>
        </a>

        <nav className="ml-4 hidden items-center gap-1 lg:flex" aria-label="主导航">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <a
                key={item.href}
                href={item.href}
                aria-current={isActive(pathname, item.href) ? 'page' : undefined}
                className={navClass(isActive(pathname, item.href))}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {item.label}
              </a>
            );
          })}
        </nav>

        <div className="ml-auto flex items-center gap-2">
          <span className="hidden border-[1.5px] border-line-soft bg-surface-muted px-2 py-1 font-mono text-xs text-ink-muted xl:inline-block">
            数据快照 {updatedAt}
          </span>
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={dark ? '切换到浅色主题' : '切换到深色主题'}
            className="nb-btn px-2 py-1.5"
          >
            {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={() => setOpen(!open)}
            aria-label={open ? '收起导航' : '展开导航'}
            aria-expanded={open}
            className="nb-btn px-2 py-1.5 lg:hidden"
          >
            {open ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {open && (
        <nav
          className="border-t-[1.5px] border-line bg-surface px-4 py-3 sm:px-8 lg:hidden"
          aria-label="移动端导航"
        >
          <ul className="grid gap-2 sm:grid-cols-2">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <li key={item.href}>
                  <a
                    href={item.href}
                    aria-current={isActive(pathname, item.href) ? 'page' : undefined}
                    className={navClass(isActive(pathname, item.href))}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    {item.label}
                  </a>
                </li>
              );
            })}
          </ul>
          <p className="mt-3 font-mono text-xs text-ink-faint">数据快照 {updatedAt}</p>
        </nav>
      )}
    </header>
  );
}
