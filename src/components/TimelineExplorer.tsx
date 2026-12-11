import { useMemo, useState } from 'react';
import { ArrowDownWideNarrow, ArrowUpNarrowWide, ExternalLink } from 'lucide-react';
import { EVENT_TYPE_META, getEventType } from '../lib/theme';
import TimelineBand from './TimelineBand';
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

  const bandEvents = useMemo(() => {
    return events
      .filter((event) => vendorFilter === 'all' || event.vendor === vendorFilter)
      .sort((a, b) => a.date.localeCompare(b.date));
  }, [events, vendorFilter]);

  const scopeName =
    vendorFilter === 'all' ? '全部厂商' : vendorMap.get(vendorFilter)?.name ?? vendorFilter;
  const scopeFounded =
    vendorFilter === 'all'
      ? bandEvents[0]?.date.slice(0, 4)
      : vendorMap.get(vendorFilter)?.founded;
  const bandMeta = scopeFounded
    ? `${scopeName} · ${scopeFounded} 年至今 · 共 ${bandEvents.length} 条`
    : `${scopeName} · 共 0 条`;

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
      <section className="mb-8">
        <TimelineBand
          events={bandEvents}
          eyebrow="时间线"
          title="大事记"
          meta={bandMeta}
          ariaLabel={`${scopeName} 大事记时间线`}
          emptyText={
            vendorFilter === 'all'
              ? '暂无已整理的发布记录。'
              : `${scopeName}暂无已整理的发布记录。`
          }
        />
      </section>

      <div className="nb-box p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-wrap gap-2" role="group" aria-label="按厂商筛选">
            <button
              type="button"
              onClick={() => setVendorFilter('all')}
              aria-pressed={vendorFilter === 'all'}
              className={`nb-btn px-3 py-1.5 ${vendorFilter === 'all' ? 'nb-btn-brand' : ''}`}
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
                  vendorFilter === vendor.slug ? 'nb-btn-brand' : ''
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
            className="nb-btn"
          >
            {order === 'desc' ? (
              <ArrowDownWideNarrow className="h-4 w-4" />
            ) : (
              <ArrowUpNarrowWide className="h-4 w-4" />
            )}
            {order === 'desc' ? '最新优先' : '最早优先'}
          </button>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line-soft pt-3 text-xs">
          <span className="font-mono text-ink-faint">图例</span>
          {Object.values(EVENT_TYPE_META).map((meta) => (
            <span key={meta.label} className={meta.className}>
              {meta.label}
            </span>
          ))}
          <span className="ml-auto font-mono text-ink-muted">
            共 {filtered.length} 条记录
            {vendorFilter !== 'all' ? ` · ${vendorMap.get(vendorFilter)?.name ?? ''}` : ''}
          </span>
        </div>
      </div>

      {groups.length === 0 ? (
        <p className="nb-box mt-8 p-8 text-center text-sm font-bold text-ink-muted">
          该筛选条件下暂无发布记录。
        </p>
      ) : (
        <>
          <nav className="mt-6 flex flex-wrap items-center gap-2" aria-label="年份跳转">
            <span className="font-mono text-xs text-ink-faint">年份</span>
            {groups.map((group) => (
              <a
                key={group.year}
                href={`#year-${group.year}`}
                className="nb-tag font-mono transition hover:bg-brand hover:text-on-brand"
              >
                {group.year}
                <span className="text-ink-faint">{group.items.length}</span>
              </a>
            ))}
          </nav>

          <div className="mt-8 space-y-10">
            {groups.map((group) => (
              <section key={group.year} id={`year-${group.year}`} className="scroll-mt-24">
                <div className="flex items-baseline gap-3 border-b-[1.5px] border-line pb-2">
                  <h2 className="font-display text-3xl font-black sm:text-4xl">{group.year}</h2>
                  <span className="font-mono text-xs text-ink-muted">
                    {group.items.length} 条记录
                  </span>
                </div>

                <ol>
                  {group.items.map((event) => {
                    const vendor = vendorMap.get(event.vendor);
                    const type = getEventType(event);
                    return (
                      <li
                        key={event.id}
                        className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-3 sm:grid-cols-[10rem_1.5rem_minmax(0,1fr)] sm:gap-x-0"
                      >
                        <div className="col-start-2 pt-4 sm:col-start-1 sm:pr-4 sm:text-right">
                          <time
                            dateTime={event.date}
                            className="whitespace-nowrap font-mono text-xs font-bold text-ink-muted"
                          >
                            {formatDate(event.date)}
                          </time>
                        </div>

                        <div className="relative col-start-1 row-span-2 row-start-1 sm:col-start-2 sm:row-span-1">
                          <span
                            className="absolute inset-y-0 left-1/2 w-[1.5px] -translate-x-1/2 bg-line"
                            aria-hidden="true"
                          />
                          <span
                            className={`absolute left-1/2 top-5 h-3 w-3 -translate-x-1/2 border-[1.5px] border-line ${
                              type === 'release' ? 'bg-brand' : 'bg-surface'
                            }`}
                            aria-hidden="true"
                          />
                        </div>

                        <article className="col-start-2 row-start-2 py-4 sm:col-start-3 sm:row-start-1 sm:px-5 sm:py-4">
                          <div className="nb-box p-4 transition-shadow hover:shadow-[var(--shadow-sm)] sm:p-5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className={EVENT_TYPE_META[type].className}>
                                {EVENT_TYPE_META[type].label}
                              </span>
                              {vendor && (
                                <a
                                  href={`/vendors/${vendor.slug}.html`}
                                  className="nb-tag transition hover:bg-brand hover:text-on-brand"
                                >
                                  {vendor.name}
                                </a>
                              )}
                            </div>
                            <h3 className="mt-3 text-lg font-bold leading-snug">
                              {event.modelSlug ? (
                                <a
                                  href={`/models/${event.modelSlug}.html`}
                                  className="transition hover:bg-brand hover:text-on-brand"
                                >
                                  {event.name}
                                </a>
                              ) : (
                                event.name
                              )}
                            </h3>
                            <p className="mt-2 max-w-3xl text-sm leading-relaxed text-ink-muted">
                              {event.summary}
                            </p>
                            <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-line-soft pt-3 text-xs">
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
                                  className="nb-btn px-3 py-1"
                                >
                                  模型详情
                                </a>
                              )}
                            </div>
                          </div>
                        </article>
                      </li>
                    );
                  })}
                </ol>
              </section>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
