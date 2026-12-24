"use client";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { chartSummary, dayLabel, detailLine } from "@/lib/progress/copy";
import { NONE, OTHER, type WeekStats } from "@/lib/progress/week";
import { SUBJECT_COLOURS } from "@/lib/subjects";
import { formatDuration } from "@/lib/timer/tally";
import { dayOf, durationLabel, longDate, weekdayName, ymd } from "@/lib/timetable/dates";
import type { ProgressSubject, Section } from "@/server/progress";
import { useSound } from "../sound-provider";
import { useTimer } from "../timer/timer-provider";
import { Button } from "../ui/button";
import { usePhone } from "../ui/use-media";
import { subjectStyle } from "../ui/subject-style";
import { SectionError } from "./section-error";

const GAP = 8;
const TOP = 22; // room for the top grid label
const LABELS = 30; // day label row
const MAX_ROWS = 6;

/** Rounded-top bar outline (8 px corners, smaller on short or thin bars). */
function barPath(x: number, y: number, w: number, h: number) {
  const r = Math.max(0, Math.min(8, w / 2, h));
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

function useWidth<T extends HTMLElement>(fallback: number) {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(200, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

function Legend() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm" aria-hidden="true">
      <span className="inline-flex items-center gap-1.5"><span className="inline-block h-3.5 w-3.5 rounded-sm border-2 border-ink bg-highlight" />This week</span>
      <span className="inline-flex items-center gap-1.5"><span className="inline-block h-3.5 w-3.5 rounded-sm border-[1.5px] border-dashed border-ink-soft" />Last week</span>
    </div>
  );
}

/** Study time this week vs last week (progress.md §5.3): hand-built SVG, tokens only. */
export function StudyChart({ chart, subjects }: { chart: Section<WeekStats>; subjects: ProgressSubject[] }) {
  return (
    <section aria-labelledby="chart-h" className="sticker flex min-w-0 flex-col gap-3 p-4">
      {chart.ok ? <ChartBody w={chart.data} subjects={subjects} /> : (
        <>
          <h2 id="chart-h" className="text-xl font-bold">Study time</h2>
          <SectionError />
        </>
      )}
    </section>
  );
}

function ChartBody({ w, subjects }: { w: WeekStats; subjects: ProgressSubject[] }) {
  const byId = new Map(subjects.map((s) => [s.id, s]));
  const todayIndex = Math.max(0, w.days.findIndex((d) => d.isToday));
  const [selected, setSelected] = useState(todayIndex);
  const [showTable, setShowTable] = useState(false);
  const [allRows, setAllRows] = useState(false);
  const [plotRef, width] = useWidth<HTMLDivElement>(600);
  const radios = useRef<(HTMLButtonElement | null)[]>([]);
  const phone = usePhone();
  const { play } = useSound();
  const { openPanel } = useTimer();
  const tableId = useId();
  const rowsId = useId();

  // A refreshed page can move "today" (past midnight); follow it.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSelected(todayIndex);
  }, [todayIndex]);

  const H = phone ? 140 : 160;
  const colW = width / 7;
  const barW = Math.max(8, Math.min((width - 6 * GAP) / 7 - 16, 48));
  const y = (sec: number) => (sec / 60 / w.scaleMin) * H;
  const base = TOP + H;
  const name = (id: string | null) => (id ? byId.get(id)?.name ?? "Other" : "No subject");
  const single = w.subjects.length === 1 && w.noSubjectThisSec === 0 ? byId.get(w.subjects[0].subjectId) : undefined;
  const ahead = w.thisSoFarSec > w.lastSamePointSec;

  function pick(i: number, focus = false) {
    const next = Math.max(0, Math.min(6, i));
    if (next !== selected) play("click");
    setSelected(next);
    if (focus) radios.current[next]?.focus();
  }
  function onKey(e: React.KeyboardEvent) {
    const map: Record<string, number> = { ArrowRight: selected + 1, ArrowDown: selected + 1, ArrowLeft: selected - 1, ArrowUp: selected - 1, Home: 0, End: 6 };
    if (!(e.key in map)) return;
    e.preventDefault();
    pick(map[e.key], true);
  }

  const day = w.days[selected];
  const detail = detailLine({ ...day, bySubject: day.bySubject.map((b) => ({ name: name(b.subjectId), sec: b.sec })) });
  const fill = (key: string) => (key === OTHER ? "url(#hatch)" : key === NONE ? "var(--card)" : SUBJECT_COLOURS[byId.get(key)?.colour ?? "sky"]);
  const rows = allRows ? w.subjects : w.subjects.slice(0, MAX_ROWS);
  const topThis = Math.max(1, ...w.subjects.map((s) => s.thisSec));

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="chart-h" className="text-xl font-bold">Study time</h2>
        {w.any && <Legend />}
      </div>
      {w.any && (
        <p>
          This week so far <strong>{formatDuration(w.thisSoFarSec)}</strong>{single ? ` of ${single.name}` : ""} · same point last week {formatDuration(w.lastSamePointSec)}{ahead ? " · nice!" : ""}
        </p>
      )}

      <div ref={plotRef} className="relative w-full" style={{ height: TOP + H + LABELS }}>
        {/* Selected day's column background (behind the drawing). */}
        {w.any && (
          <div className="pointer-events-none absolute inset-0 grid grid-cols-7" aria-hidden="true">
            {w.days.map((d, i) => (
              <div key={d.key} className="day-col-bg rounded-md" style={{ background: "color-mix(in srgb, var(--highlight) 30%, transparent)", opacity: i === selected ? 1 : 0 }} />
            ))}
          </div>
        )}
        <svg
          className="absolute inset-0 overflow-visible" width="100%" height="100%" viewBox={`0 0 ${width} ${TOP + H + LABELS}`} preserveAspectRatio="none"
          role="img" aria-label={w.any ? chartSummary(w.thisSoFarSec, w.lastSamePointSec, w.days) : "Study time this week by day. No focus rounds yet."}
        >
          <defs>
            <pattern id="hatch" patternUnits="userSpaceOnUse" width="6" height="6" patternTransform="rotate(45)">
              <rect width="6" height="6" style={{ fill: "var(--card)" }} />
              <line x1="0" y1="0" x2="0" y2="6" style={{ stroke: "var(--ink)", strokeWidth: 1 }} />
            </pattern>
          </defs>
          {w.any ? (
            <>
              {[w.scaleMin / 2, w.scaleMin].map((m) => (
                <g key={m}>
                  <line x1="0" x2={width} y1={base - (m / w.scaleMin) * H} y2={base - (m / w.scaleMin) * H} style={{ stroke: "var(--rule)", strokeWidth: 1 }} />
                  <text x="2" y={base - (m / w.scaleMin) * H - 4} style={{ fill: "var(--ink-soft)", fontSize: 14, paintOrder: "stroke", stroke: "var(--card)", strokeWidth: 4, strokeLinejoin: "round" }}>{durationLabel(m)}</text>
                </g>
              ))}
              {w.days.map((d, i) => {
                const cx = colW * i + colW / 2;
                const x = cx - barW / 2;
                const lastH = y(d.lastSec);
                const thisH = d.thisSec > 0 ? Math.max(3, y(d.thisSec)) : 0;
                let acc = 0;
                const clip = `bar-clip-${i}`;
                return (
                  <g key={d.key}>
                    {d.lastSec > 0 && (
                      <rect x={x - 4} y={base - lastH} width={barW + 8} height={lastH} rx="4" style={{ fill: "none", stroke: "var(--ink-soft)", strokeWidth: 1.5, strokeDasharray: "4 3" }} />
                    )}
                    {thisH > 0 && !d.future && (
                      <g className="bar-grow" style={{ animationDelay: `${i * 30}ms` }}>
                        <clipPath id={clip}><path d={barPath(x, base - thisH, barW, thisH)} /></clipPath>
                        <g clipPath={`url(#${clip})`}>
                          {d.segments.map((s, k) => {
                            const h = (s.sec / d.thisSec) * thisH;
                            const top = base - acc - h;
                            acc += h;
                            return (
                              <g key={s.key}>
                                <rect x={x} y={top} width={barW} height={h + 0.5} style={{ fill: fill(s.key) }} />
                                {k > 0 && <line x1={x} x2={x + barW} y1={top + h} y2={top + h} style={{ stroke: "var(--ink)", strokeWidth: 1.5 }} />}
                                {s.key === NONE && <line x1={x + 2} x2={x + barW - 2} y1={top + 1.5} y2={top + 1.5} style={{ stroke: "var(--ink)", strokeWidth: 2, strokeDasharray: "1 3", strokeLinecap: "round" }} />}
                              </g>
                            );
                          })}
                        </g>
                        <path d={barPath(x, base - thisH, barW, thisH)} style={{ fill: "none", stroke: "var(--ink)", strokeWidth: 2.5, strokeLinejoin: "round" }} />
                      </g>
                    )}
                  </g>
                );
              })}
            </>
          ) : (
            w.days.map((d, i) => (
              <rect key={d.key} x={colW * i + 4} y={TOP} width={colW - 8} height={H} rx="6" style={{ fill: "none", stroke: "var(--ink-soft)", strokeWidth: 1.5, strokeDasharray: "4 3" }} />
            ))
          )}
          <line x1="0" x2={width} y1={base} y2={base} style={{ stroke: "var(--ink)", strokeWidth: 2 }} />
          {w.days.map((d, i) => {
            const cx = colW * i + colW / 2;
            const n = dayOf(d.key);
            const label = phone ? weekdayName(n).slice(0, 1) : `${weekdayName(n).slice(0, 3)} ${ymd(n).d}`;
            return (
              <g key={d.key}>
                {d.isToday && <rect x={cx - (phone ? 8 : 26)} y={base + 21} width={phone ? 16 : 52} height="5" rx="2" style={{ fill: "var(--highlight)" }} />}
                <text x={cx} y={base + 19} textAnchor="middle" style={{ fill: d.future ? "var(--ink-soft)" : "var(--ink)", fontSize: 14, fontWeight: d.isToday ? 700 : 400 }}>{label}</text>
              </g>
            );
          })}
        </svg>

        {w.any ? (
          <div role="radiogroup" aria-label="Pick a day" className="absolute inset-0 grid grid-cols-7" onKeyDown={onKey}>
            {w.days.map((d, i) => (
              <button
                key={d.key} ref={(el) => { radios.current[i] = el; }} type="button" role="radio" aria-checked={i === selected} tabIndex={i === selected ? 0 : -1}
                aria-label={longDate(dayOf(d.key))} className="h-full w-full rounded-md focus-visible:outline-3 focus-visible:outline-offset-0 focus-visible:outline-[var(--focus)]"
                onClick={() => pick(i)} data-testid={`day-${d.key}`}
              />
            ))}
          </div>
        ) : (
          <div className="absolute inset-x-2 flex flex-col items-center justify-center gap-3 text-center" style={{ top: TOP, height: H }}>
            <p className="max-w-sm rounded-md bg-card px-2 font-bold">No focus rounds yet. Start one from any subject page or the timer.</p>
            <Button size="sm" variant="primary" onClick={openPanel}>Start focus</Button>
          </div>
        )}
      </div>

      {w.any && (
        <>
          <p aria-live="polite" data-testid="chart-detail">
            {detail.before}{detail.strong && <strong>{detail.strong}</strong>}{detail.after}
          </p>

          {w.subjects.length > 1 && (
            <div className="flex flex-col gap-2">
              <h3 className="text-sm font-bold">This week by subject</h3>
              <ul id={rowsId} className="flex flex-col gap-2" role="list">
                {rows.map((r) => {
                  const s = byId.get(r.subjectId);
                  if (!s) return null;
                  return (
                    <li key={r.subjectId} className="flex items-center gap-3" style={subjectStyle(s.colour)} aria-label={`${s.name}: ${formatDuration(r.thisSec)} this week, last week ${formatDuration(r.lastSec)}`}>
                      <span className="flex w-28 min-w-0 items-center gap-1.5 sm:w-40" aria-hidden="true">
                        <span>{s.emoji}</span>
                        <span className="truncate">{s.name}</span>
                      </span>
                      <span className="min-w-0 flex-1" aria-hidden="true">
                        {r.thisSec > 0 && <span className="hbar block" style={{ width: `max(4px, calc(${(r.thisSec / topThis) * 100}% - 4px))` }} />}
                      </span>
                      <span className="flex-none text-right" aria-hidden="true">
                        <span className="block font-bold tabular-nums">{formatDuration(r.thisSec)}</span>
                        <span className="block text-sm text-ink-soft">last week {formatDuration(r.lastSec)}</span>
                      </span>
                    </li>
                  );
                })}
              </ul>
              {w.subjects.length > MAX_ROWS && (
                <button type="button" className="min-h-11 w-fit font-bold underline underline-offset-2" aria-expanded={allRows} aria-controls={rowsId} onClick={() => { play("click"); setAllRows(!allRows); }}>
                  {allRows ? "Show fewer" : `Show all (${w.subjects.length})`}
                </button>
              )}
            </div>
          )}

          <div className="flex flex-col gap-2">
            <button type="button" className="btn btn-ghost btn-sm min-h-11 w-fit px-0 underline underline-offset-2" aria-expanded={showTable} aria-controls={tableId} onClick={() => { play("click"); setShowTable(!showTable); }}>
              See the numbers
            </button>
            {showTable && (
              <div id={tableId} className="overflow-x-auto">
                <table className="data-table">
                  <caption>Study time by day</caption>
                  <thead>
                    <tr>
                      <th scope="col">Day</th>
                      <th scope="col">This week</th>
                      <th scope="col">Last week</th>
                      {w.top.map((id) => <th key={id} scope="col" className="hidden sm:table-cell">{name(id)}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {w.days.map((d) => (
                      <tr key={d.key}>
                        <th scope="row">{dayLabel(d.key)}</th>
                        <td>{d.future ? "—" : formatDuration(d.thisSec)}</td>
                        <td>{formatDuration(d.lastSec)}</td>
                        {w.top.map((id) => <td key={id} className="hidden sm:table-cell">{d.future ? "—" : formatDuration(d.segments.find((s) => s.key === id)?.sec ?? 0)}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </>
  );
}
