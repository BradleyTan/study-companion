"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { MIN_SOURCE_CHARS, PODCAST_MAX_CHARS, PODCAST_MAX_SOURCES, type Quota } from "@/lib/limits/ai";
import { defaultRange, modeOf, pagesSpoken, pagesText, rangeChars, rangeError, type PageRange, type PageUnit, type RefitMode } from "@/lib/page-range";
import { LENGTH_LABEL, PODCAST_LENGTHS, aboutMinutes, minutesOf, type PodcastLength } from "@/lib/podcast/script";
import { fileRowLine } from "@/lib/scan/run";
import { timeAgo } from "@/lib/time";
import { MAX_PODCAST_PAGES } from "@/lib/validation";
import { loadPodcastOptions, podcastQuota, type PodcastOptions } from "@/server/actions/podcast";
import type { MakePodcastResult } from "@/server/podcast-make";
import { useSound } from "../sound-provider";
import { useActionToast } from "../ui/action-toast";
import { Button } from "../ui/button";
import { PageRangeFields, type RangeFieldError, type RangeFields } from "../ui/page-range-fields";
import { QuotaChip } from "../ui/quota-chip";
import { PodcastWriting } from "./podcast-hosts";

/** A source as picked: a note, or a file with an optional page range. */
export type PodcastPick = { type: "note"; id: string } | { type: "file"; id: string; fromPage?: number; toPage?: number };
/** What the dialog opens with: a row's source, or "Make again" (sources, length, and names left out because deleted). */
export type PodcastPreset = { sources: PodcastPick[]; length?: PodcastLength; again?: boolean; gone?: string[] };

type FileOption = PodcastOptions["files"][number];
type Made = Extract<MakePodcastResult, { status: "made" }>;
type Message = Exclude<MakePodcastResult, { status: "made" }>;
type Range = { fields: RangeFields; mode: RefitMode; err: RangeFieldError; choose: boolean };

type Phase =
  | { kind: "loading" }
  | { kind: "choose" }
  | { kind: "writing"; range: PageRange | null; unit: PageUnit; sampled: boolean }
  | { kind: "ready"; result: Made }
  | { kind: "message"; result: Message }
  | { kind: "error"; text: string };

const LINES = ["Planning the episode…", "Sam and Jo are writing their lines…", "Checking every line against your notes…", "Nearly there…"];
const STOPPED = "Stopped. If Sam and Jo had already finished, the episode is on your shelf.";

const filePages = (f: FileOption) => Math.max(1, f.pageCount ?? 0, f.pageChars?.length ?? 0);
const unitOf = (f: FileOption | undefined): PageUnit => (f?.kind === "pptx" ? "slide" : "page");
const isLong = (f: FileOption | undefined): f is FileOption => !!f && f.status === "ready" && !f.fitsOneSet;
const canChoose = (f: FileOption | undefined): f is FileOption => !!f && f.status === "ready" && f.fitsOneSet && filePages(f) >= 2;
const usable = (f: FileOption) => f.status === "ready" && !fileRowLine(f).disabled;
const fileChars = (f: FileOption) => (f.pageChars ?? []).reduce((a, b) => a + b, 0) + f.looseChars;

/** "From Lecture 3.pdf and Cell structure" / "From Lecture 3.pdf and 2 more" (bold names). */
function FromNames({ names }: { names: string[] }) {
  if (names.length === 0) return null;
  if (names.length >= 3) return <>From <strong>{names[0]}</strong> and {names.length - 1} more</>;
  return <>From <strong>{names[0]}</strong>{names[1] ? <> and <strong>{names[1]}</strong></> : null}</>;
}

/**
 * "Make a podcast" (docs/design/screens/podcast.md 5 and 6): tick up to 5 notes and files (page
 * ranges for long files), pick a length, then Sam and Jo write the episode. Cancel aborts the
 * request (the go is given back); closing keeps it running and a toast says when it's ready.
 */
export function MakePodcastDialog({ subjectId, subjectName, open, onClose, preset, onMade }: {
  subjectId: string;
  subjectName: string;
  open: boolean;
  onClose: () => void;
  preset?: PodcastPreset | null;
  onMade?: (episodeId: string, quota: Quota) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [opts, setOpts] = useState<PodcastOptions | null>(null);
  const [ticked, setTicked] = useState<{ type: "note" | "file"; id: string }[]>([]);
  const [ranges, setRanges] = useState<Record<string, Range>>({});
  const [length, setLength] = useState<PodcastLength>("standard");
  const [showList, setShowList] = useState(true);
  const [tooMany, setTooMany] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [coverage, setCoverage] = useState("");
  const [line, setLine] = useState(0);
  const openRef = useRef(open);
  const { play } = useSound();
  const toast = useActionToast();
  const router = useRouter();
  const uid = useId();

  useEffect(() => { openRef.current = open; }, [open]);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  function rangeFor(file: FileOption, picked?: { fromPage?: number; toPage?: number }): Range {
    const pc = filePages(file);
    const r = picked?.fromPage && picked.toPage ? { from: picked.fromPage, to: Math.min(picked.toPage, pc) }
      : isLong(file) ? defaultRange(file.pageChars, file.looseChars, pc, 1, PODCAST_MAX_CHARS) : { from: 1, to: pc };
    return { fields: { from: String(r.from), to: String(r.to) }, mode: modeOf(file.pageChars, file.looseChars, r, PODCAST_MAX_CHARS), err: null, choose: !isLong(file) && !!picked?.fromPage };
  }

  const presetKey = preset ? JSON.stringify(preset) : "";
  useEffect(() => {
    if (!open) return;
    let alive = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPhase((p) => (p.kind === "writing" ? p : { kind: "loading" }));
    void loadPodcastOptions(subjectId).then((res) => {
      if (!alive) return;
      if (!res.ok) { setPhase({ kind: "error", text: res.error }); return; }
      setOpts(res);
      setPhase((p) => {
        if (p.kind === "writing") return p;
        const pre: PodcastPreset | null = presetKey ? JSON.parse(presetKey) : null;
        const files = new Map(res.files.map((f) => [f.id, f]));
        const notes = new Map(res.notes.map((n) => [n.id, n]));
        const picks = (pre?.sources ?? []).filter((s) => (s.type === "note" ? (notes.get(s.id)?.chars ?? 0) > 0 : !!files.get(s.id) && usable(files.get(s.id)!))).slice(0, PODCAST_MAX_SOURCES);
        setTicked(picks.map((s) => ({ type: s.type, id: s.id })));
        setRanges(Object.fromEntries(picks.flatMap((s) => (s.type === "file" ? [[s.id, rangeFor(files.get(s.id)!, s)]] : []))));
        setLength(pre?.length ?? "standard");
        setShowList(picks.length === 0);
        setTooMany(false);
        setStopped(false);
        if (res.quota.left === 0) { play("boop"); return { kind: "message", result: { status: "limit", quota: res.quota } }; }
        return { kind: "choose" };
      });
    });
    return () => { alive = false; };
  }, [open, subjectId, presetKey, play]);

  useEffect(() => {
    if (phase.kind !== "writing") return;
    const t = setInterval(() => setLine((l) => l + 1), 3000);
    return () => clearInterval(t);
  }, [phase.kind]);
  useEffect(() => {
    if (phase.kind === "ready" || phase.kind === "message") titleRef.current?.focus();
  }, [phase.kind]);

  const files = new Map((opts?.files ?? []).map((f) => [f.id, f]));
  const notes = new Map((opts?.notes ?? []).map((n) => [n.id, n]));
  const isTicked = (type: "note" | "file", id: string) => ticked.some((t) => t.type === type && t.id === id);
  const rangeFile = (id: string) => { const f = files.get(id); const r = ranges[id]; return f && r && (isLong(f) || (r.choose && canChoose(f))) ? f : undefined; };

  // Whole-selection coverage, spoken 600 ms after the last change (podcast.md 5.1 item 3).
  let total = 0;
  for (const t of ticked) {
    if (t.type === "note") { total += notes.get(t.id)?.chars ?? 0; continue; }
    const f = files.get(t.id);
    if (!f) continue;
    const r = ranges[t.id];
    const rf = rangeFile(t.id);
    const range = rf && r ? { from: Number(r.fields.from), to: Number(r.fields.to) } : null;
    total += range && f.pageChars && Number.isFinite(range.from) && Number.isFinite(range.to) ? rangeChars(f.pageChars, f.looseChars, range) : fileChars(f);
  }
  const coverageText = ticked.length === 0 ? "" : total < MIN_SOURCE_CHARS ? "There isn't much text here yet. Tick another source or add a paragraph."
    : total > PODCAST_MAX_CHARS ? "That's a lot, so Sam and Jo will cover it evenly, a quick tour. For more detail, pick fewer pages."
    : "Sam and Jo can cover all of this.";
  useEffect(() => {
    const t = setTimeout(() => setCoverage(coverageText), 600);
    return () => clearTimeout(t);
  }, [coverageText]);

  function toggle(type: "note" | "file", id: string, on: boolean) {
    setStopped(false);
    if (on && ticked.length >= PODCAST_MAX_SOURCES) { setTooMany(true); play("boop"); return; }
    play("click");
    setTooMany(false);
    if (on) {
      setTicked((t) => [...t, { type, id }]);
      const f = files.get(id);
      if (type === "file" && f) setRanges((r) => ({ ...r, [id]: rangeFor(f) }));
    } else {
      setTicked((t) => t.filter((x) => !(x.type === type && x.id === id)));
    }
  }

  const setRange = (id: string, patch: Partial<Range>) => setRanges((r) => ({ ...r, [id]: { ...r[id], ...patch } }));

  function picks(): PodcastPick[] {
    return ticked.map((t) => {
      if (t.type === "note") return { type: "note", id: t.id };
      const rf = rangeFile(t.id);
      const r = ranges[t.id];
      return rf && r ? { type: "file", id: t.id, fromPage: Number(r.fields.from), toPage: Number(r.fields.to) } : { type: "file", id: t.id };
    });
  }

  async function generate(fresh = false) {
    if (!opts) return;
    const sources = picks();
    const only = sources.length === 1 && sources[0].type === "file" && sources[0].fromPage ? sources[0] : null;
    const onlyFile = only ? files.get(only.id) : undefined;
    const range = only && only.type === "file" && only.fromPage && only.toPage ? { from: only.fromPage, to: only.toPage } : null;
    setStopped(false);
    setPhase({ kind: "writing", range, unit: unitOf(onlyFile), sampled: total > PODCAST_MAX_CHARS });
    setLine(0);
    requestAnimationFrame(() => cancelRef.current?.focus());
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    let res: { ok: true; result: MakePodcastResult } | { ok: false; error: string } | null = null;
    try {
      const r = await fetch("/api/podcast", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: ctrl.signal,
        body: JSON.stringify({ subjectId, sources, length, ...(fresh ? { fresh: true } : {}) }),
      });
      res = await r.json();
    } catch {
      if (ctrl.signal.aborted) return; // Cancel already put the dialog back on Step 1.
      res = null;
    } finally {
      if (abortRef.current === ctrl) abortRef.current = null;
    }
    if (ctrl.signal.aborted) return;
    if (!res || !res.ok) {
      play("boop");
      setPhase(res && !res.ok ? { kind: "error", text: res.error } : { kind: "message", result: { status: "failed", quota: opts.quota } });
      return;
    }
    const r = res.result;
    setOpts((o) => (o ? { ...o, quota: r.quota } : o));
    if (r.status === "cancelled") { setPhase({ kind: "choose" }); setStopped(true); return; }
    if (r.status === "made") {
      onMade?.(r.episodeId, r.quota);
      setPhase({ kind: "ready", result: r });
      if (openRef.current) play("pop");
      else toast.show(`Your ${subjectName} podcast is ready`, { label: "Listen", href: `/subjects/${subjectId}/podcasts/${r.episodeId}` });
      router.refresh();
      return;
    }
    if (r.status !== "already") play("boop");
    setPhase({ kind: "message", result: r });
  }

  function cancel() {
    play("click");
    abortRef.current?.abort();
    abortRef.current = null;
    setPhase({ kind: "choose" });
    setStopped(true);
    // If Sam and Jo had already finished, the episode is saved and the go used: show both.
    router.refresh();
    void podcastQuota().then((q) => setOpts((o) => (o ? { ...o, quota: q } : o))).catch(() => {});
  }

  function submit() {
    for (const t of ticked) {
      const f = rangeFile(t.id);
      if (t.type !== "file" || !f) continue;
      const r = ranges[t.id];
      const err = rangeError(r.fields.from, r.fields.to, filePages(f), unitOf(f), MAX_PODCAST_PAGES);
      if (err) {
        setRange(t.id, { err });
        play("boop");
        document.getElementById(`${uid}-${t.id}-${err.field}`)?.focus();
        return;
      }
    }
    void generate();
  }

  const close = () => {
    onClose();
    if (phase.kind !== "writing") setPhase({ kind: "loading" });
  };
  const back = () => { setShowList(true); setPhase({ kind: "choose" }); };

  const checkRow = (type: "note" | "file", id: string, icon: string, title: string, meta: string, disabled: string | null) => {
    const on = isTicked(type, id);
    const f = type === "file" ? files.get(id) : undefined;
    const rf = on && type === "file" ? rangeFile(id) : undefined;
    const r = ranges[id];
    return (
      <li key={`${type}:${id}`} className="flex flex-col gap-2">
        <label className={`flex min-h-11 items-center gap-3 rounded-md border-2 border-transparent p-2 ${disabled ? "opacity-60" : "cursor-pointer hover:border-ink"}`}>
          <input
            type="checkbox" className="h-5 w-5 accent-[var(--ink)]" disabled={!!disabled} checked={on}
            aria-describedby={tooMany ? `${uid}-too-many` : undefined}
            onChange={(e) => toggle(type, id, e.target.checked)}
          />
          <span aria-hidden="true">{icon}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-bold">{title}</span>
            <span className="hint">{disabled ?? meta}</span>
          </span>
        </label>
        {on && f && canChoose(f) && r && (
          <button
            type="button" className="ml-10 min-h-11 w-fit font-bold underline underline-offset-2" aria-expanded={r.choose}
            onClick={() => {
              play("click");
              const pc = filePages(f);
              setRange(id, r.choose ? { choose: false, err: null } : { choose: true, err: null, fields: { from: "1", to: String(pc) }, mode: modeOf(f.pageChars, f.looseChars, { from: 1, to: pc }, PODCAST_MAX_CHARS) });
            }}
          >
            {r.choose ? "Use the whole file" : `Choose ${unitOf(f)}s`}
          </button>
        )}
        {rf && r && <FileRange uid={`${uid}-${id}`} file={rf} range={r} onChange={(patch) => setRange(id, patch)} />}
      </li>
    );
  };

  let body: React.ReactNode;
  let title = "Make a podcast";
  if (phase.kind === "loading") {
    body = <div className="flex flex-col gap-2" aria-busy="true"><div className="skeleton h-10" /><div className="skeleton h-10" /><div className="skeleton h-10" /></div>;
  } else if (phase.kind === "error") {
    body = (<><p role="alert" className="error-text">{phase.text}</p><div className="flex justify-end"><Button onClick={close}>Close</Button></div></>);
  } else if (phase.kind === "choose" && opts) {
    const usableNotes = opts.notes.filter((n) => n.chars > 0);
    const usableFiles = opts.files.filter(usable);
    const names = ticked.map((t) => (t.type === "note" ? notes.get(t.id)?.title : files.get(t.id)?.name) ?? "");
    body = (
      <form className="flex flex-col gap-4" noValidate onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <p className="hint">Sam and Jo talk through your notes so you can listen and learn. Sam explains, Jo asks the questions you might ask. Every line comes from what you pick.</p>
        {preset?.gone?.map((g) => <p key={g} className="hint">{g} has been deleted, so it&apos;s left out.</p>)}
        {showList ? (
          <fieldset className="flex flex-col gap-3">
            <legend className="label mb-1">What should they talk about?</legend>
            {usableNotes.length + usableFiles.length === 0 && <p className="hint">Add a note or a lecture file first.</p>}
            {opts.notes.length > 0 && (
              <div>
                <h3 className="font-bold">Notes</h3>
                <ul className="flex flex-col">{opts.notes.map((n) => checkRow("note", n.id, "📝", n.title, `updated ${timeAgo(n.updatedAt)}`, n.chars > 0 ? null : "Empty note"))}</ul>
              </div>
            )}
            {opts.files.length > 0 && (
              <div>
                <h3 className="font-bold">Lecture files</h3>
                <ul className="flex flex-col">
                  {opts.files.map((f) => { const l = fileRowLine(f); return checkRow("file", f.id, f.kind === "photos" ? "📷" : "📄", f.name, l.sub, l.disabled); })}
                </ul>
              </div>
            )}
            {tooMany && <p id={`${uid}-too-many`} role="alert" className="error-text w-fit">Pick up to 5.</p>}
          </fieldset>
        ) : (
          <div className="flex flex-col gap-2">
            <p>
              <FromNames names={names} />.{" "}
              <button type="button" className="min-h-11 font-bold underline underline-offset-2" onClick={() => { play("click"); setShowList(true); }}>Change sources</button>
            </p>
            <ul className="flex flex-col">
              {ticked.filter((t) => t.type === "file" && (rangeFile(t.id) || canChoose(files.get(t.id)))).map((t) => {
                const f = files.get(t.id)!;
                return checkRow("file", f.id, f.kind === "photos" ? "📷" : "📄", f.name, fileRowLine(f).sub, null);
              })}
            </ul>
          </div>
        )}
        {coverageText && <p className="hint" aria-hidden="true" data-testid="podcast-coverage">{coverageText}</p>}
        <p className="sr-only" aria-live="polite">{coverage}</p>
        <fieldset className="flex flex-col gap-1" aria-describedby={`${uid}-len-hint`}>
          <legend className="label">How long?</legend>
          <div className="seg flex w-full sm:w-fit" role="radiogroup" aria-label="How long?">
            {PODCAST_LENGTHS.map((v) => (
              <label key={v} className="flex-1 px-2 text-center sm:flex-none sm:whitespace-nowrap">
                <input type="radio" className="sr-only" name={`${uid}-len`} checked={length === v} onChange={() => { play("click"); setLength(v); }} />
                {LENGTH_LABEL[v]}
              </label>
            ))}
          </div>
          <p id={`${uid}-len-hint`} className="hint">Short notes may make a shorter episode.</p>
        </fieldset>
        <div className="flex flex-wrap items-center gap-2">
          <QuotaChip quota={opts.quota} />
          <span className="hint">Each episode uses one go. Listening again is free.</span>
        </div>
        {stopped && <p className="hint" role="status">{STOPPED}</p>}
        <div className="sticky bottom-0 -mx-1 flex flex-col-reverse gap-2 bg-[var(--card)] px-1 pt-2 sm:flex-row sm:justify-end">
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button type="submit" variant="primary" className="w-full sm:w-auto" disabled={ticked.length === 0}>Make podcast</Button>
        </div>
      </form>
    );
  } else if (phase.kind === "writing") {
    const first = phase.range ? `Reading ${pagesText(phase.range, phase.unit)}…` : phase.sampled ? "Skimming your notes…" : "Reading your notes…";
    const lines = [first, ...LINES];
    body = (
      <div className="flex flex-col items-center gap-4 py-4 text-center">
        <PodcastWriting />
        <p aria-hidden="true" className="font-bold" data-testid="podcast-writing-line">{lines[line % lines.length]}</p>
        <p className="sr-only" role="status">
          {phase.range ? `Writing your podcast from ${pagesSpoken(phase.range, phase.unit)}. This takes about 30 seconds.` : "Writing your podcast. This takes about 30 seconds."}
        </p>
        <p className="hint">You can close this. We&apos;ll tell you when it&apos;s ready.</p>
        <Button ref={cancelRef} variant="ghost" sound={null} onClick={cancel}>Cancel</Button>
      </div>
    );
  } else if (phase.kind === "ready") {
    const r = phase.result;
    title = "Your podcast is ready! 🎧";
    body = (
      <div className="flex flex-col gap-3">
        <p className="font-bold [overflow-wrap:anywhere]">{r.title}</p>
        <p>{aboutMinutes(r.words)} · {r.lines} lines · Sam and Jo</p>
        <p className="hint">Every line comes from your notes. Tap a source under any line to check it.</p>
        {r.sampled && <p className="hint">It was a lot to cover, so Sam and Jo kept to the main points across all of it. For more detail, make one from a few pages at a time.</p>}
        {r.underHalf && <p className="hint">Your notes had enough for about {minutesOf(r.words)} {minutesOf(r.words) === 1 ? "minute" : "minutes"}.</p>}
        {r.cached && <p className="hint">Made from your earlier script, so it didn&apos;t use a go.</p>}
        <div><QuotaChip quota={r.quota} /></div>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="ghost" onClick={close}>Later</Button>
          <Link href={`/subjects/${subjectId}/podcasts/${r.episodeId}?play=1`} className="btn btn-primary" onClick={() => { play("click"); onClose(); setPhase({ kind: "loading" }); }}>Listen now</Link>
        </div>
      </div>
    );
  } else if (phase.kind === "message") {
    const r = phase.result;
    const msg: Record<Message["status"], { emoji: string; text: React.ReactNode }> = {
      limit: { emoji: "🌙", text: `You've made all ${r.quota.limit} podcasts for today. More tomorrow! Your episodes are ready to play any time.` },
      allowance: { emoji: "🌙", text: "Today's free AI allowance is used up. Try again tomorrow. Your episodes are safe." },
      busy: { emoji: "🌀", text: "Sam and Jo are a bit busy right now. Try again in a minute. This one didn't use up a go." },
      failed: { emoji: "🌀", text: "The script got muddled. Try again. This one didn't use up a go." },
      too_short: { emoji: "✏️", text: "There isn't quite enough here for an episode. Add a paragraph or two, or tick another source. This one didn't use up a go." },
      already: { emoji: "🎧", text: <>You already have an episode from this exact text: <strong>{r.status === "already" ? r.title : ""}</strong>.</> },
      full: { emoji: "📚", text: "This subject has 50 episodes, the most it can hold. Delete an old one to make room." },
      not_configured: { emoji: "🔌", text: "AI isn't set up yet, so podcasts can't be made right now." },
      cancelled: { emoji: "🎧", text: STOPPED },
    };
    const m = msg[r.status];
    body = (
      <div className="flex flex-col gap-4" data-testid="podcast-message">
        <div className="sticker-flat flex items-start gap-3 p-4">
          <span className="text-3xl" aria-hidden="true">{m.emoji}</span>
          <p>{m.text}</p>
        </div>
        {r.status !== "already" && r.status !== "not_configured" && <div><QuotaChip quota={r.quota} /></div>}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
          {r.status === "too_short" && <Button variant="primary" onClick={back}>Back</Button>}
          {(r.status === "failed" || r.status === "busy") && <Button variant="primary" onClick={() => void generate()}>Try again</Button>}
          {r.status === "already" && (
            <>
              <Button variant="ghost" onClick={back}>Back</Button>
              <Button onClick={() => void generate(true)} aria-label="Make a fresh take, uses 1 go">Make a fresh take</Button>
              <Link href={`/subjects/${subjectId}/podcasts/${r.episodeId}`} className="btn btn-primary" onClick={() => { play("click"); onClose(); setPhase({ kind: "loading" }); }}>Open it</Link>
            </>
          )}
          {(r.status === "limit" || r.status === "allowance" || r.status === "busy" || r.status === "full" || r.status === "not_configured" || r.status === "cancelled") && <Button onClick={close}>Close</Button>}
        </div>
      </div>
    );
  }

  return (
    <>
      <dialog ref={ref} className="sheet" aria-labelledby={`${uid}-title`} onClose={() => { if (open) close(); }} onCancel={(e) => { e.preventDefault(); close(); }} data-testid="make-podcast">
        <div className="flex max-h-[85dvh] flex-col gap-4 overflow-y-auto p-5 sm:p-6">
          <h2 id={`${uid}-title`} ref={titleRef} tabIndex={-1} className="font-display text-2xl outline-none">{title}</h2>
          {body}
        </div>
      </dialog>
      {toast.node}
    </>
  );
}

/** One long file's page range (the shared fields, podcast wording). */
function FileRange({ uid, file, range, onChange }: { uid: string; file: FileOption; range: Range; onChange: (patch: Partial<Range>) => void }) {
  const fromRef = useRef<HTMLInputElement>(null);
  const toRef = useRef<HTMLInputElement>(null);
  return (
    <div className="ml-10">
      <PageRangeFields
        uid={uid} file={file} pageCount={filePages(file)} unit={unitOf(file)} budget={PODCAST_MAX_CHARS} noun="Sam and Jo"
        fields={range.fields} setFields={(f) => onChange({ fields: typeof f === "function" ? f(range.fields) : f })}
        mode={range.mode} setMode={(m) => onChange({ mode: m })} error={range.err} setError={(e) => onChange({ err: e })} fromRef={fromRef} toRef={toRef}
      />
    </div>
  );
}
