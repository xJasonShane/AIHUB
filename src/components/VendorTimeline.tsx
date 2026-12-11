import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ExternalLink } from 'lucide-react';
import { EVENT_TYPE_META, getEventType } from '../lib/theme';
import type { TimelineEvent } from '../types';

interface Props {
  vendorName: string;
  founded: string;
  events: TimelineEvent[];
}

interface CardProps {
  event: TimelineEvent;
  compact: boolean;
}

function shortDate(date: string): string {
  return date.replace(/-/g, '.');
}

function EventCard({ event, compact }: CardProps) {
  const meta = EVENT_TYPE_META[getEventType(event)];
  const internal = Boolean(event.modelSlug);
  const href = internal ? `/models/${event.modelSlug}.html` : event.sourceUrl;

  return (
    <div className="nb-panel w-52 p-3 transition hover:border-line">
      <div className="flex items-center justify-between gap-2">
        <time dateTime={event.date} className="font-mono text-[10px] text-ink-faint">
          {shortDate(event.date)}
        </time>
        <span className={meta.className}>{meta.label}</span>
      </div>
      <h3 className="mt-1.5 line-clamp-2 text-[13px] font-bold leading-snug">
        <a
          href={href}
          {...(internal ? {} : { target: '_blank', rel: 'noreferrer' })}
          className="transition hover:bg-brand hover:text-on-brand"
        >
          {event.name}
        </a>
      </h3>
      {!compact && (
        <>
          <p className="mt-1.5 line-clamp-2 text-[11px] leading-relaxed text-ink-muted">
            {event.summary}
          </p>
          <a
            href={event.sourceUrl}
            target="_blank"
            rel="noreferrer"
            className="nb-link mt-2 inline-flex items-center gap-1 text-[10px] text-ink-muted"
          >
            {event.sourceName}
            <ExternalLink className="h-3 w-3" />
          </a>
        </>
      )}
    </div>
  );
}

export default function VendorTimeline({ vendorName, founded, events }: Props) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [canPrev, setCanPrev] = useState(false);
  const [canNext, setCanNext] = useState(false);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;

    const update = () => {
      setCanPrev(el.scrollLeft > 4);
      setCanNext(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
    };

    // 初始定位到最新一端（“至今”）
    el.scrollLeft = el.scrollWidth;
    update();

    el.addEventListener('scroll', update, { passive: true });
    if (typeof ResizeObserver === 'undefined') {
      return () => el.removeEventListener('scroll', update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => {
      el.removeEventListener('scroll', update);
      observer.disconnect();
    };
  }, []);

  const step = (direction: -1 | 1) => {
    const el = scrollerRef.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    const target = Math.min(max, Math.max(0, el.scrollLeft + direction * 448));
    el.scrollTo({ left: target, behavior: 'smooth' });
    setCanPrev(target > 4);
    setCanNext(target < max - 4);
  };

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">时间线</p>
          <div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2 className="text-2xl leading-tight sm:text-3xl">大事记</h2>
            <span className="font-mono text-xs text-ink-faint">
              {founded} 年至今 · 共 {events.length} 条
            </span>
          </div>
        </div>
        {events.length > 0 && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => step(-1)}
              disabled={!canPrev}
              aria-label="查看更早的记录"
              className="flex h-8 w-8 items-center justify-center border-[1.5px] border-line bg-surface transition hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => step(1)}
              disabled={!canNext}
              aria-label="查看更晚的记录"
              className="flex h-8 w-8 items-center justify-center border-[1.5px] border-line bg-surface transition hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>

      {events.length === 0 ? (
        <p className="nb-panel mt-5 p-5 text-sm leading-relaxed text-ink-muted">
          暂无已整理的发布记录。采集到官方公告或文档后会在此展示。
        </p>
      ) : (
        <div className="nb-box mt-5 overflow-hidden">
          <div
            ref={scrollerRef}
            tabIndex={0}
            role="region"
            aria-label={`${vendorName} 大事记时间线`}
            className="relative overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            <div className="relative flex min-w-max px-5 py-6">
              <div
                aria-hidden="true"
                className="absolute left-5 right-5 top-1/2 border-t-[1.5px] border-line-soft"
              />
              {events.map((event, index) => {
                const above = index % 2 === 0;
                const type = getEventType(event);
                return (
                  <div
                    key={event.id}
                    className="relative z-10 flex h-[21.5rem] w-56 shrink-0 flex-col items-center"
                  >
                    <div className="flex w-full flex-1 items-end justify-center pb-4">
                      {above && <EventCard event={event} compact />}
                    </div>
                    <span
                      aria-hidden="true"
                      className={`h-2.5 w-2.5 shrink-0 border-[1.5px] border-line ${
                        type === 'release' ? 'bg-brand' : 'bg-surface'
                      }`}
                    />
                    <div className="flex w-full flex-1 items-start justify-center pt-4">
                      {!above && <EventCard event={event} compact={false} />}
                    </div>
                  </div>
                );
              })}
              <div className="relative z-10 flex w-16 shrink-0 items-center justify-center">
                <span className="border-[1.5px] border-line bg-surface px-2 py-0.5 font-mono text-[11px] font-bold">
                  至今
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
