import { useMemo, useState } from 'react';
import { ExternalLink, Info, Search } from 'lucide-react';
import type { LeaderboardCategory, RankedEntry } from '../types';

type CategoryView = Omit<LeaderboardCategory, 'entries'> & {
  entries: RankedEntry[];
};

interface Props {
  categories: CategoryView[];
}

function formatScore(entry: RankedEntry, unit: string): string {
  if (entry.score === null) return '暂无可靠数据';
  return unit === '%' ? `${entry.score}%` : `${entry.score}`;
}

function barWidth(entry: RankedEntry, unit: string, maxScore: number): number {
  if (entry.score === null) return 0;
  if (unit === '%') return Math.min(100, entry.score);
  if (maxScore <= 0) return 0;
  return Math.min(100, (entry.score / maxScore) * 100);
}

export default function Leaderboard({ categories }: Props) {
  const [activeId, setActiveId] = useState(categories[0]?.id ?? '');
  const [query, setQuery] = useState('');

  const active = useMemo(
    () => categories.find((category) => category.id === activeId) ?? categories[0],
    [categories, activeId],
  );

  const entries = useMemo(() => {
    if (!active) return [];
    const keyword = query.trim().toLowerCase();
    if (!keyword) return active.entries;
    return active.entries.filter(
      (entry) =>
        entry.model.toLowerCase().includes(keyword) ||
        entry.vendor.toLowerCase().includes(keyword),
    );
  }, [active, query]);

  const maxScore = useMemo(() => {
    if (!active) return 0;
    return active.entries.reduce((max, entry) => Math.max(max, entry.score ?? 0), 0);
  }, [active]);

  if (!active) return null;

  const searching = query.trim().length > 0;
  const podium = searching
    ? []
    : entries.filter((entry) => entry.rank !== null && entry.rank <= 3);
  const rows = searching
    ? entries
    : entries.filter((entry) => entry.rank === null || entry.rank > 3);

  return (
    <div>
      <div className="nb-box flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="排行榜分类">
          {categories.map((category) => {
            const isActive = category.id === active.id;
            return (
              <button
                key={category.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => setActiveId(category.id)}
                className={`nb-btn px-3 py-1.5 ${isActive ? 'nb-btn-brand' : ''}`}
              >
                {category.name}
                {!category.available && <span className="text-xs">（暂无数据）</span>}
              </button>
            );
          })}
        </div>

        {active.available && (
          <label className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索模型或厂商"
              className="nb-input w-full py-2 pl-9 pr-3 text-sm font-bold placeholder:font-normal placeholder:text-ink-muted"
            />
          </label>
        )}
      </div>

      <section className="nb-card mt-6 overflow-hidden">
        <header className="border-b-[1.5px] border-line p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="eyebrow">评测分类</p>
              <h2 className="mt-2 text-2xl leading-tight sm:text-3xl">{`${active.name}榜`}</h2>
              <p className="mt-2 font-mono text-xs text-ink-muted">
                指标：{active.metric}
                {active.unit && ` · 单位：${active.unit}`}
              </p>
            </div>

            <dl className="flex flex-wrap gap-x-6 gap-y-2 text-xs">
              <div>
                <dt className="text-ink-faint">数据来源</dt>
                <dd className="mt-0.5 font-bold">
                  {active.available && active.sourceUrl ? (
                    <a
                      href={active.sourceUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="nb-link inline-flex items-center gap-1"
                    >
                      {active.sourceName}
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  ) : (
                    '—'
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-ink-faint">数据快照</dt>
                <dd className="mt-0.5 font-mono font-bold">
                  {active.available ? active.snapshotDate : '—'}
                </dd>
              </div>
              <div>
                <dt className="text-ink-faint">条目</dt>
                <dd className="mt-0.5 font-mono font-bold">{entries.length}</dd>
              </div>
            </dl>
          </div>

          <p className="nb-panel mt-4 flex items-start gap-2 p-3 text-xs leading-relaxed text-ink-muted">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-ink" />
            <span>
              {active.note}
              {active.available && `（数据快照：${active.snapshotDate}）`}
            </span>
          </p>
        </header>

        {active.available ? (
          entries.length === 0 ? (
            <p className="p-10 text-center text-sm font-bold text-ink-muted">
              没有匹配的模型或厂商。
            </p>
          ) : (
            <>
              {podium.length > 0 && (
                <div className="grid border-b-[1.5px] border-line md:grid-cols-3">
                  {podium.map((entry, index) => (
                    <article
                      key={`${entry.model}-${entry.variant ?? ''}`}
                      className={`p-5 ${
                        index > 0
                          ? 'border-t-[1.5px] border-line md:border-l-[1.5px] md:border-t-0'
                          : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <span
                          className={`inline-flex items-center border-[1.5px] border-line px-2 py-0.5 font-mono text-lg font-black ${
                            entry.rank === 1 ? 'bg-brand text-on-brand' : 'bg-surface text-ink'
                          }`}
                        >
                          #{entry.rank}
                        </span>
                        <span className="font-mono text-2xl font-black tabular-nums">
                          {formatScore(entry, active.unit)}
                        </span>
                      </div>
                      <h3 className="mt-3 text-base font-bold leading-snug">
                        {entry.modelSlug ? (
                          <a
                            href={`/models/${entry.modelSlug}.html`}
                            className="transition hover:bg-brand hover:text-on-brand"
                          >
                            {entry.model}
                          </a>
                        ) : (
                          entry.model
                        )}
                      </h3>
                      <p className="mt-1 text-xs text-ink-muted">
                        {entry.vendor}
                        {entry.variant && ` · ${entry.variant}`}
                      </p>
                      <div className="nb-bar mt-4">
                        <div
                          className={`nb-bar-fill ${entry.rank === 1 ? 'bg-brand' : 'bg-ink'}`}
                          style={{ width: `${barWidth(entry, active.unit, maxScore)}%` }}
                        />
                      </div>
                    </article>
                  ))}
                </div>
              )}

              {rows.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-sm sm:min-w-[34rem]">
                    <thead>
                      <tr className="nb-invert text-left text-xs">
                        <th className="w-14 px-3 py-3 font-bold sm:w-20 sm:px-4">排名</th>
                        <th className="px-3 py-3 font-bold sm:px-4">模型</th>
                        <th className="hidden w-40 px-4 py-3 font-bold sm:table-cell">厂商</th>
                        <th className="w-28 px-3 py-3 text-right font-bold sm:w-56 sm:px-4">评分</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((entry, index) => (
                        <tr
                          key={`${entry.model}-${entry.variant ?? ''}-${index}`}
                          className={`border-b border-line-soft last:border-b-0 hover:bg-surface-muted ${
                            index % 2 === 1 ? 'bg-surface-muted/50' : ''
                          }`}
                        >
                          <td className="px-3 py-3 font-mono font-bold text-ink-muted sm:px-4">
                            {entry.rank === null ? '—' : `#${entry.rank}`}
                          </td>
                          <td className="px-3 py-3 sm:px-4">
                            <div className="flex flex-wrap items-center gap-2">
                              {entry.modelSlug ? (
                                <a
                                  href={`/models/${entry.modelSlug}.html`}
                                  className="font-bold transition hover:bg-brand hover:text-on-brand"
                                >
                                  {entry.model}
                                </a>
                              ) : (
                                <span className="font-bold">{entry.model}</span>
                              )}
                              {entry.variant && (
                                <span className="nb-tag nb-tag-soft font-mono">
                                  {entry.variant}
                                </span>
                              )}
                              {entry.openWeights && <span className="nb-tag">开放权重</span>}
                            </div>
                            <p className="mt-1 text-xs text-ink-muted sm:hidden">{entry.vendor}</p>
                            {entry.note && (
                              <p className="mt-1 text-xs text-ink-muted">{entry.note}</p>
                            )}
                          </td>
                          <td className="hidden px-4 py-3 text-ink-muted sm:table-cell">
                            {entry.vendor}
                          </td>
                          <td className="px-3 py-3 sm:px-4">
                            {entry.score === null ? (
                              <div className="flex justify-end">
                                <span className="nb-tag nb-tag-soft">暂无可靠数据</span>
                              </div>
                            ) : (
                              <div className="flex items-center justify-end gap-3">
                                <div className="nb-bar hidden w-24 sm:block">
                                  <div
                                    className="nb-bar-fill bg-ink"
                                    style={{
                                      width: `${barWidth(entry, active.unit, maxScore)}%`,
                                    }}
                                  />
                                </div>
                                <span className="whitespace-nowrap font-mono text-base font-black tabular-nums">
                                  {formatScore(entry, active.unit)}
                                  {entry.ci && (
                                    <span className="ml-1.5 text-xs font-bold text-ink-muted">
                                      {entry.ci}
                                    </span>
                                  )}
                                </span>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )
        ) : (
          <div className="p-10 text-center">
            <p className="font-display text-2xl font-black">暂无可靠数据</p>
            <p className="mt-3 text-sm text-ink-muted">
              该分类暂无可靠评分数据，AIHUB 不收录任何未经核实的分数。
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
