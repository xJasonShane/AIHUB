import { useMemo, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import type { WorkshopCategory, WorkshopItem } from '../types';

interface Props {
  categories: WorkshopCategory[];
  items: WorkshopItem[];
}

const ALL_TAB = { id: 'all', name: '全部' };

export default function WorkshopDirectory({ categories, items }: Props) {
  const [activeId, setActiveId] = useState(ALL_TAB.id);

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of items) {
      map.set(item.category, (map.get(item.category) ?? 0) + 1);
    }
    return map;
  }, [items]);

  const visible = useMemo(
    () => (activeId === ALL_TAB.id ? items : items.filter((item) => item.category === activeId)),
    [activeId, items],
  );

  const tabs = [ALL_TAB, ...categories];

  return (
    <div>
      <div className="nb-box flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="AI 工坊分类">
          {tabs.map((tab) => {
            const isActive = tab.id === activeId;
            const count = tab.id === ALL_TAB.id ? items.length : (counts.get(tab.id) ?? 0);
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => setActiveId(tab.id)}
                className={`nb-btn px-3 py-1.5 ${isActive ? 'nb-btn-brand' : ''}`}
              >
                {tab.name}
                <span className="font-mono text-[10px] opacity-60">{count}</span>
              </button>
            );
          })}
        </div>
        <span className="font-mono text-[11px] text-ink-faint" aria-live="polite">
          显示 {visible.length} / {items.length} 个站点
        </span>
      </div>

      {visible.length > 0 ? (
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
          {visible.map((item) => (
            <a
              key={item.id}
              href={item.url}
              target="_blank"
              rel="noreferrer"
              className="nb-card nb-lift group flex h-full min-h-[124px] flex-col gap-3 p-3.5"
            >
              <div className="flex items-start gap-2.5">
                <span
                  aria-hidden="true"
                  className="flex h-10 w-10 shrink-0 items-center justify-center border-[1.5px] border-line bg-white p-1.5"
                >
                  {item.logo ? (
                    <img
                      src={item.logo}
                      alt=""
                      className="h-full w-full object-contain"
                      loading="lazy"
                      decoding="async"
                    />
                  ) : (
                    <span className="font-display text-sm font-black text-[#171717]">
                      {item.name.slice(0, 1).toUpperCase()}
                    </span>
                  )}
                </span>
                <span className="min-w-0 flex-1 pt-0.5">
                  <span className="block truncate text-sm font-bold leading-tight">{item.name}</span>
                  {item.summary && (
                    <span className="mt-1 block truncate text-[11px] text-ink-muted">
                      {item.summary}
                    </span>
                  )}
                </span>
                <ExternalLink className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-faint group-hover:text-ink" />
              </div>

              {item.tags && item.tags.length > 0 && (
                <div className="mt-auto flex flex-wrap gap-1.5">
                  {item.tags.map((tag, index) => (
                    <span
                      key={tag}
                      className={`nb-tag text-[10px] ${index === 0 ? 'nb-tag-soft' : ''}`}
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              )}
            </a>
          ))}
        </div>
      ) : (
        <div className="nb-panel mt-4 p-8 text-center">
          <p className="text-sm font-bold">暂无收录内容</p>
          <p className="mx-auto mt-2 max-w-xl text-xs leading-relaxed text-ink-muted">
            分类筛选、卡片结构与本页框架已就绪，导航条目还在整理中；后续补充分类与站点后会自动展示在这里。
          </p>
        </div>
      )}
    </div>
  );
}
