import { useMemo, useState } from 'react';
import { ExternalLink, Info, Search } from 'lucide-react';
import type { LeaderboardCategory, RankedEntry } from '../types';

type CategoryView = Omit<LeaderboardCategory, 'entries'> & {
  entries: RankedEntry[];
};

interface Props {
  categories: CategoryView[];
}

const PODIUM_STYLES = ['nb-yellow', 'nb-blue', 'nb-coral'];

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
              className={`nb-btn ${isActive ? 'nb-yellow' : 'bg-surface text-ink'}`}
            >
              {category.name}
              {!category.available && <span className="text-xs">（暂无数据）</span>}
            </button>
          );
        })}
      </div>

      <section className="nb-card mt-6 p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-2xl leading-tight sm:text-3xl">{`${active.name}榜`}</h2>
            <p className="mt-3 border-2 border-line bg-surface-muted px-3 py-2 text-sm font-bold">
              指标：{active.metric}
            </p>
          </div>
          {active.available && active.sourceUrl && (
            <a
              href={active.sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="nb-link inline-flex items-center gap-1 text-xs"
            >
              数据来源：{active.sourceName}
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>

        <p className="mt-4 flex items-start gap-2 border-2 border-line bg-nb-yellow p-3 text-xs leading-relaxed text-nb-on">
          <Info className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            {active.note}
            {active.available && `（数据快照：${active.snapshotDate}）`}
          </span>
        </p>

        {active.available ? (
          <>
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
              <label className="relative w-full sm:max-w-xs">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
                <input
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="搜索模型或厂商"
                  className="nb-input w-full py-2 pl-9 pr-3 text-sm font-bold placeholder:font-normal placeholder:text-ink-muted"
                />
              </label>
              <span className="nb-tag bg-surface text-ink">共 {entries.length} 个条目</span>
            </div>

            {entries.length === 0 ? (
              <p className="mt-6 border-2 border-dashed border-line p-10 text-center text-sm font-bold text-ink-muted">
                没有匹配的模型或厂商。
              </p>
            ) : (
              <>
                {podium.length > 0 && (
                  <div className="mt-6 grid gap-4 md:grid-cols-3">
                    {podium.map((entry) => (
                      <article
                        key={`${entry.model}-${entry.variant ?? ''}`}
                        className={`border-2 border-line p-5 shadow-[var(--shadow)] ${
                          PODIUM_STYLES[(entry.rank ?? 1) - 1] ?? 'nb-yellow'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <span className="font-display text-5xl font-black leading-none">
                            #{entry.rank}
                          </span>
                          <span className="nb-tag bg-surface font-mono text-ink">
                            {formatScore(entry, active.unit)}
                          </span>
                        </div>
                        <h3 className="mt-4 text-lg leading-snug">
                          {entry.modelSlug ? (
                            <a
                              href={`/models/${entry.modelSlug}.html`}
                              className="transition hover:bg-surface"
                            >
                              {entry.model}
                            </a>
                          ) : (
                            entry.model
                          )}
                        </h3>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <span className="nb-tag bg-surface text-ink">{entry.vendor}</span>
                          {entry.variant && (
                            <span className="nb-tag bg-surface text-ink">{entry.variant}</span>
                          )}
                        </div>
                        <div className="nb-bar mt-4 bg-surface">
                          <div
                            className="nb-bar-fill bg-ink"
                            style={{ width: `${barWidth(entry, active.unit, maxScore)}%` }}
                          />
                        </div>
                      </article>
                    ))}
                  </div>
                )}

                {rows.length > 0 && (
                  <div className="mt-6 overflow-x-auto">
                    <table className="w-full min-w-[36rem] border-collapse text-sm">
                      <thead>
                        <tr className="nb-invert border-b-2 border-line text-left text-xs">
                          <th className="w-20 px-3 py-2.5 font-black">排名</th>
                          <th className="px-3 py-2.5 font-black">模型</th>
                          <th className="px-3 py-2.5 font-black">厂商</th>
                          <th className="w-48 px-3 py-2.5 text-right font-black">评分</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((entry, index) => (
                          <tr
                            key={`${entry.model}-${entry.variant ?? ''}-${index}`}
                            className="border-b-2 border-line last:border-b-0"
                          >
                            <td className="px-3 py-3">
                              {entry.rank === null ? (
                                <span className="font-mono text-ink-muted">—</span>
                              ) : (
                                <span className="inline-flex h-7 w-7 items-center justify-center border-2 border-line bg-surface font-mono text-xs font-black">
                                  {entry.rank}
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-3">
                              <div className="flex flex-wrap items-center gap-2">
                                {entry.modelSlug ? (
                                  <a
                                    href={`/models/${entry.modelSlug}.html`}
                                    className="font-bold transition hover:bg-nb-yellow hover:text-nb-on"
                                  >
                                    {entry.model}
                                  </a>
                                ) : (
                                  <span className="font-bold">{entry.model}</span>
                                )}
                                {entry.variant && (
                                  <span className="nb-tag bg-surface text-ink">{entry.variant}</span>
                                )}
                                {entry.openWeights && (
                                  <span className="nb-tag nb-mint">开放权重</span>
                                )}
                              </div>
                              {entry.note && (
                                <p className="mt-1 text-xs text-ink-muted">{entry.note}</p>
                              )}
                            </td>
                            <td className="px-3 py-3 font-bold text-ink-muted">{entry.vendor}</td>
                            <td className="px-3 py-3">
                              {entry.score === null ? (
                                <div className="flex justify-end">
                                  <span className="nb-tag bg-surface text-ink">暂无可靠数据</span>
                                </div>
                              ) : (
                                <div className="flex flex-col items-end gap-1.5">
                                  <span className="font-mono text-base font-black">
                                    {formatScore(entry, active.unit)}
                                    {entry.ci && (
                                      <span className="ml-1.5 text-xs font-bold text-ink-muted">
                                        {entry.ci}
                                      </span>
                                    )}
                                  </span>
                                  <div className="nb-bar w-32 bg-surface">
                                    <div
                                      className="nb-bar-fill bg-nb-yellow"
                                      style={{
                                        width: `${barWidth(entry, active.unit, maxScore)}%`,
                                      }}
                                    />
                                  </div>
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
            )}
          </>
        ) : (
          <div className="mt-6 border-2 border-dashed border-line bg-surface p-10 text-center">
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
