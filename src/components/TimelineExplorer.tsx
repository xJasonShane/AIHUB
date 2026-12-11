import { useMemo, useState } from 'react';
import { ArrowDownWideNarrow, ArrowUpNarrowWide, ExternalLink } from 'lucide-react';
import { EVENT_TYPE_META, getEventType } from '../lib/theme';
import type { TimelineEvent, Vendor } from '../types';

interface Props {
  events: TimelineEvent[];
  vendors: Vendor[];
}

function formatDate(date: string): string {
  const [year, month, day] = date.split('-');
  return `${year} 年 ${Number(month)} 月 ${Number(day)} 日`;
}

export default function TimelineExplorer({ events, vendors }: Props) {
  const [vendorFilter, setVendorFilter] = useState('all');
  const [order, setOrder] = useState<'desc' | 'asc'>('desc');

  const vendorMap = useMemo(
    () => new Map(vendors.map((vendor) => [vendor.slug, vendor])),
    [vendors],
  );

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const event of events) {
      map.set(event.vendor, (map.get(event.vendor) ?? 0) + 1);
    }
    return map;
  }, [events]);

  const filtered = useMemo(() => {
    return events
      .filter((event) => vendorFilter === 'all' || event.vendor === vendorFilter)
      .sort((a, b) =>
        order === 'desc' ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date),
      );
  }, [events, vendorFilter, order]);

  const groups = useMemo(() => {
    const result: { year: string; items: TimelineEvent[] }[] = [];
    for (const event of filtered) {
      const year = event.date.slice(0, 4);
      const last = result[result.length - 1];
      if (last && last.year === year) {
        last.items.push(event);
      } else {
        result.push({ year, items: [event] });
      }
    }
    return result;
  }, [filtered]);

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-wrap gap-2" role="group" aria-label="按厂商筛选">
          <button
            type="button"
            onClick={() => setVendorFilter('all')}
            aria-pressed={vendorFilter === 'all'}
            className={`nb-btn px-3 py-1.5 ${
              vendorFilter === 'all' ? 'nb-yellow' : 'bg-surface text-ink'
            }`}
          >
            全部厂商
            <span className="font-mono text-xs">{events.length}</span>
          </button>
          {vendors.map((vendor) => (
            <button
              key={vendor.slug}
              type="button"
              onClick={() => setVendorFilter(vendor.slug)}
              aria-pressed={vendorFilter === vendor.slug}
              className={`nb-btn px-3 py-1.5 ${
                vendorFilter === vendor.slug ? 'nb-yellow' : 'bg-surface text-ink'
              }`}
            >
              {vendor.name}
              <span className="font-mono text-xs">{counts.get(vendor.slug) ?? 0}</span>
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setOrder(order === 'desc' ? 'asc' : 'desc')}
          className="nb-btn nb-blue"
        >
          {order === 'desc' ? (
            <ArrowDownWideNarrow className="h-4 w-4" />
          ) : (
            <ArrowUpNarrowWide className="h-4 w-4" />
          )}
          {order === 'desc' ? '最新优先' : '最早优先'}
        </button>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <span className="text-xs font-black uppercase tracking-widest text-ink-muted">
          图例
        </span>
        <span className="nb-tag nb-mint">正式发布</span>
        <span className="nb-tag nb-blue">预览版</span>
        <span className="nb-tag nb-coral">重大更新</span>
        <span className="ml-auto text-xs font-bold text-ink-muted">
          共 {filtered.length} 条发布记录
          {vendorFilter !== 'all' ? ` · ${vendorMap.get(vendorFilter)?.name ?? ''}` : ''}
        </span>
      </div>

      {groups.length === 0 ? (
        <p className="nb-card mt-8 p-8 text-center text-sm font-bold text-ink-muted">
          该筛选条件下暂无发布记录。
        </p>
      ) : (
        <div className="mt-8 space-y-12">
          {groups.map((group) => (
            <section key={group.year}>
              <h2 className="nb-invert inline-block border-2 border-line px-4 py-1 font-display text-2xl font-black shadow-[var(--shadow-sm)]">
                {group.year}
              </h2>
              <ol className="mt-6 space-y-6 border-l-4 border-line pl-6 sm:pl-8">
                {group.items.map((event) => {
                  const vendor = vendorMap.get(event.vendor);
                  const type = EVENT_TYPE_META[getEventType(event)];
                  return (
                    <li key={event.id} className="relative">
                      <span
                        className="absolute -left-[2.125rem] top-5 h-4 w-4 border-2 border-line bg-nb-yellow sm:-left-[2.625rem]"
                        aria-hidden="true"
                      />
                      <article className="nb-card p-4 sm:p-5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="nb-tag bg-surface font-mono text-ink">
                            {formatDate(event.date)}
                          </span>
                          <span className={`nb-tag ${type.className}`}>{type.label}</span>
                          {vendor && (
                            <a
                              href={`/vendors/${vendor.slug}.html`}
                              className="nb-tag bg-surface text-ink transition hover:bg-nb-yellow hover:text-nb-on"
                            >
                              {vendor.name}
                            </a>
                          )}
                        </div>
                        <h3 className="mt-3 text-lg leading-snug sm:text-xl">
                          {event.modelSlug ? (
                            <a
                              href={`/models/${event.modelSlug}.html`}
                              className="transition hover:bg-nb-yellow hover:text-nb-on"
                            >
                              {event.name}
                            </a>
                          ) : (
                            event.name
                          )}
                        </h3>
                        <p className="mt-2 text-sm leading-relaxed text-ink-muted">
                          {event.summary}
                        </p>
                        <div className="mt-4 flex flex-wrap items-center gap-3 text-xs">
                          <a
                            href={event.sourceUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="nb-link inline-flex items-center gap-1"
                          >
                            {event.sourceName}
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                          {event.modelSlug && (
                            <a
                              href={`/models/${event.modelSlug}.html`}
                              className="nb-btn bg-surface px-3 py-1.5 text-ink"
                            >
                              模型详情
                            </a>
                          )}
                        </div>
                      </article>
                    </li>
                  );
                })}
              </ol>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
