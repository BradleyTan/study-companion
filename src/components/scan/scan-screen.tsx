"use client";
import Link from "next/link";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { Quota } from "@/lib/limits/ai";
import { openFileUrl } from "@/lib/open-file";
import { openPdf, pictureLooksBlank, renderPdfPage, turnedPicture, uploadPicture } from "@/lib/scan/browser";
import { nextRotation } from "@/lib/scan/image";
import { LOCKED_POLL_MS, SCAN_LOCK_STALE_MS } from "@/lib/scan/limits";
import {
  checkRange, defaultRange, doneLine, nextStep, pagesPhrase, quickPicks, rangeHint, readButton, readingLine, resumeQueue, scanSubline, stopCopy,
  summaryOf, tallyOf, tallyText, waitingOf, type PageOutcome, type PageRange, type StopReason,
} from "@/lib/scan/run";
import { endScanRun, pageUploadTarget, readScanPage, savePageImage, setPageRotation, type ReadPageResult } from "@/server/actions/scan";
import { getDownloadUrl } from "@/server/actions/sources";
import type { ScanPageView } from "@/server/scan";
import { MakeFlashcardsDialog } from "../flashcards/make-dialog";
import { useSound } from "../sound-provider";
import { Button } from "../ui/button";
import { useToast } from "../ui/live-toast";
import { ProgressBar } from "../ui/progress-bar";
import { QuotaChip } from "../ui/quota-chip";
import { PageCard, pageStateOf, type RunMark } from "./page-card";

type Outcomes = Map<number, PageOutcome>;
type Phase =
  | { kind: "choose" }
  | { kind: "reading"; queue: number[]; outcomes: Outcomes; current: number | null; pausing: boolean }
  | { kind: "stopped"; reason: StopReason; queue: number[]; outcomes: Outcomes; missed: number | null }
  | { kind: "done"; queue: number[]; outcomes: Outcomes }
  | { kind: "locked" };

const STRIP_MARK = { read: "✓", fixed: "✎", waiting: "○", reading: "…", blank: "–", no_words: "!" } as const;
const STRIP_WORD = { read: "read", fixed: "fixed by you", waiting: "waiting to be read", reading: "being read", blank: "blank", no_words: "no words found" } as const;
const runKey = (sourceId: string) => `scan-run:${sourceId}`;

type Stored = { runId: string; queue: number[] };
function loadRun(sourceId: string): Stored | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(runKey(sourceId)) ?? "null") as Stored | null;
    return v && typeof v.runId === "string" && Array.isArray(v.queue) ? v : null;
  } catch { return null; }
}
const saveRun = (sourceId: string, v: Stored) => { try { sessionStorage.setItem(runKey(sourceId), JSON.stringify(v)); } catch { /* private mode */ } };

/**
 * The scan page (scan-reading.md 4): choose pages, read them one at a time from this page (so
 * leaving pauses), every stopped state, and checking and fixing each page beside its picture.
 */
export function ScanScreen({ subject, source, initialPages, initialQuota, mark, missing, supabase, canOpen, autoStart }: {
  subject: { id: string; name: string };
  source: { id: string; fileName: string; kind: "pdf" | "photos"; scanRunId: string | null; scanRunAt: string | null };
  initialPages: ScanPageView[];
  initialQuota: Quota;
  mark: { page: number; start: number; end: number } | null;
  missing: { quote: string | null } | null;
  supabase: { url: string; key: string } | null;
  canOpen: boolean;
  autoStart: boolean;
}) {
  const { play } = useSound();
  const router = useRouter();
  const toast = useToast();
  const uid = useId();
  const [pages, setPages] = useState(initialPages);
  const [quota, setQuota] = useState(initialQuota);
  const [phase, setPhase] = useState<Phase>({ kind: "choose" });
  const [live, setLive] = useState("");
  const [openError, setOpenError] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const [everMade, setEverMade] = useState(false);
  const [previews, setPreviews] = useState<Map<number, string>>(new Map());
  const pagesRef = useRef(pages);
  const pauseRef = useRef(false);
  const runIdRef = useRef<string>("");
  const titleRef = useRef<HTMLHeadingElement>(null);
  const headings = useRef(new Map<number, HTMLHeadingElement | null>());
  const quotaLeft = quota.left;

  useEffect(() => { pagesRef.current = pages; }, [pages]);
  // Fresh server data (router.refresh) replaces the local copy while nothing is running.
  const [seen, setSeen] = useState({ pages: initialPages, quota: initialQuota });
  if (seen.pages !== initialPages || seen.quota !== initialQuota) {
    setSeen({ pages: initialPages, quota: initialQuota });
    if (seen.pages !== initialPages && phase.kind !== "reading") setPages(initialPages);
    if (seen.quota !== initialQuota) setQuota(initialQuota);
  }

  const summary = summaryOf(pages);
  const pageCount = pages.length;
  // The panel's title is a new element in each phase, and after an await the new phase can
  // commit after the next frame (or after a router.refresh render that still shows the old
  // phase): the focus moves when the commit that changed the phase is on screen.
  const wantTitleFocus = useRef(false);
  const focusTitle = () => { wantTitleFocus.current = true; requestAnimationFrame(() => titleRef.current?.focus()); };
  useEffect(() => {
    if (!wantTitleFocus.current) return;
    wantTitleFocus.current = false;
    titleRef.current?.focus();
  }, [phase]);
  const focusPage = (n: number | undefined) => { if (n) requestAnimationFrame(() => headings.current.get(n)?.focus()); };
  const registerHeading = useCallback((n: number, el: HTMLHeadingElement | null) => { headings.current.set(n, el); }, []);
  const updatePage = (view: ScanPageView) => setPages((list) => list.map((p) => (p.page === view.page ? view : p)));

  // ---- PDF previews (pages without a stored picture are drawn in the browser) ----------------
  const pdfUrl = useCallback(async () => {
    const res = await getDownloadUrl(source.id);
    return res.ok ? res.url : null;
  }, [source.id]);
  const needPreview = source.kind === "pdf" ? pages.filter((p) => !p.imageUrl).map((p) => `${p.page}:${p.rotation}`).join(",") : "";
  useEffect(() => {
    if (!needPreview) return;
    let stop = false;
    (async () => {
      try {
        const doc = await openPdf(source.id, pdfUrl);
        for (const item of needPreview.split(",")) {
          const [n, r] = item.split(":").map(Number);
          if (stop) return;
          const pic = await renderPdfPage(doc, n, (r as 0 | 90 | 180 | 270) ?? 0).catch(() => null);
          if (!pic || stop) continue;
          const url = URL.createObjectURL(pic.blob);
          setPreviews((m) => { const next = new Map(m); const old = next.get(n); if (old) URL.revokeObjectURL(old); next.set(n, url); return next; });
        }
      } catch { /* the cards keep their skeletons */ }
    })();
    return () => { stop = true; };
  }, [needPreview, source.id, pdfUrl]);

  // ---- the run lock and a run left behind --------------------------------------------------
  useEffect(() => {
    // One run id for the life of this page (kept in this tab's storage across reloads), so a
    // late refresh that still shows our own lock is never mistaken for another window's run.
    if (!runIdRef.current) runIdRef.current = loadRun(source.id)?.runId ?? crypto.randomUUID();
    const fresh = source.scanRunAt && Date.now() - Date.parse(source.scanRunAt) < SCAN_LOCK_STALE_MS;
    // The lock lives on the server and the run id in this tab's storage: both outside React.
    if (source.scanRunId && fresh && source.scanRunId !== runIdRef.current) { setPhase({ kind: "locked" }); return; }
    setPhase((ph) => (ph.kind === "locked" ? { kind: "choose" } : ph));
  }, [source.id, source.scanRunId, source.scanRunAt]);

  // Another window is reading: show it read-only and look again every 5 s.
  useEffect(() => {
    if (phase.kind !== "locked") return;
    const t = setInterval(() => router.refresh(), LOCKED_POLL_MS);
    return () => clearInterval(t);
  }, [phase.kind, router]);

  // Coming back to a run that was left (or reloaded) mid-way: the Paused message.
  const resumed = useRef(false);
  useEffect(() => {
    if (resumed.current) return;
    resumed.current = true;
    const stored = loadRun(source.id);
    const waiting = new Set(waitingOf(initialPages));
    const left = stored?.queue.filter((n) => waiting.has(n)) ?? [];
    if (stored && left.length && left.length < stored.queue.length) {
      const outcomes: Outcomes = new Map(stored.queue.filter((n) => !waiting.has(n)).map((n) => [n, "read" as PageOutcome]));
      // eslint-disable-next-line react-hooks/set-state-in-effect -- restored from this tab's storage
      setPhase({ kind: "stopped", reason: "paused", queue: stored.queue, outcomes, missed: null });
      return;
    }
    if (autoStart) {
      history.replaceState(null, "", window.location.pathname + window.location.hash);
      const range = defaultRange(initialPages, initialQuota.left);
      if (range) void run(waitingOf(initialPages).filter((n) => n >= range.from && n <= range.to));
      return;
    }
    if (window.location.hash === "#read") focusTitle();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Leaving the page pauses after the current page.
  useEffect(() => () => { pauseRef.current = true; }, []);

  // ---- one page ------------------------------------------------------------------------------
  async function pictureFor(n: number): Promise<"ok" | "blank" | { stop: StopReason }> {
    const p = pagesRef.current.find((x) => x.page === n)!;
    if (p.imageUrl) return (await pictureLooksBlank(p.imageUrl)) ? "blank" : "ok";
    let doc;
    try { doc = await openPdf(source.id, pdfUrl); } catch { return { stop: navigator.onLine ? "pdf" : "offline" }; }
    const pic = await renderPdfPage(doc, n, p.rotation).catch(() => null);
    if (!pic) return { stop: "pdf" };
    if (pic.blank) return "blank";
    const t = await pageUploadTarget({ sourceId: source.id, page: n });
    if (!t.ok) return { stop: "busy" };
    if (!(await uploadPicture(source.id, t.target, pic.blob, supabase))) return { stop: navigator.onLine ? "busy" : "offline" };
    const saved = await savePageImage({ sourceId: source.id, page: n, path: t.target.path, rotation: p.rotation });
    if (!saved.ok) return { stop: "busy" };
    updatePage(saved.page);
    pagesRef.current = pagesRef.current.map((x) => (x.page === n ? saved.page : x));
    return "ok";
  }

  /** Reads one page; the outcome, or why the run stops. */
  async function readOne(n: number, again = false): Promise<PageOutcome | { stop: StopReason; missed?: boolean }> {
    try {
      const pic = again ? "ok" : await pictureFor(n);
      // A page whose picture couldn't be saved is still waiting and used no read ("Page 7 didn't use a read.").
      if (typeof pic === "object") return pic.stop === "busy" ? { ...pic, missed: true } : pic;
      const res = await readScanPage({ sourceId: source.id, page: n, runId: runIdRef.current, again, blank: pic === "blank" });
      if (!res.ok) return { stop: "busy", missed: true };
      return applyResult(n, res.result);
    } catch {
      return { stop: navigator.onLine ? "busy" : "offline", missed: navigator.onLine };
    }
  }

  function applyResult(n: number, r: ReadPageResult): PageOutcome | { stop: StopReason; missed?: boolean } {
    setQuota(r.quota);
    switch (r.status) {
      case "read": case "blank": case "no_words":
        updatePage(r.page);
        return r.status;
      case "already":
        updatePage(r.page);
        return r.page.status === "waiting" ? "missed" : r.page.status === "read" ? "read" : r.page.status;
      case "missed": case "no_image":
        return { stop: "busy", missed: true };
      case "locked":
        setPhase({ kind: "locked" });
        return { stop: "paused" };
      default:
        return { stop: r.status };
    }
  }

  // ---- a run ---------------------------------------------------------------------------------
  async function run(queue: number[], carried: Outcomes = new Map()) {
    if (!queue.length) return;
    pauseRef.current = false;
    saveRun(source.id, { runId: runIdRef.current, queue });
    const outcomes: Outcomes = new Map(carried);
    for (const n of queue) if (outcomes.get(n) === "missed") outcomes.delete(n);
    setPhase({ kind: "reading", queue, outcomes: new Map(outcomes), current: null, pausing: false });
    setLive(`Reading ${queue.length} page${queue.length === 1 ? "" : "s"}. Usually a few seconds a page.`);
    focusTitle();
    let stop: { reason: StopReason; missed: number | null } | null = null;
    for (;;) {
      const step = nextStep(queue, outcomes, pauseRef.current);
      if ("done" in step) break;
      if ("stop" in step) { stop = { reason: step.stop, missed: null }; break; }
      const n = step.next;
      setPhase((ph) => (ph.kind === "reading" ? { ...ph, current: n } : ph));
      const out = await readOne(n);
      if (typeof out === "object") {
        if (out.missed) outcomes.set(n, "missed");
        stop = { reason: out.stop, missed: out.missed ? n : null };
        break;
      }
      outcomes.set(n, out);
      setPhase((ph) => (ph.kind === "reading" ? { ...ph, outcomes: new Map(outcomes), current: null } : ph));
    }
    await endScanRun({ sourceId: source.id, runId: runIdRef.current }).catch(() => null);
    router.refresh();
    if (stop) {
      if (stop.reason !== "paused") play("boop");
      setPhase((ph) => (ph.kind === "locked" ? ph : { kind: "stopped", reason: stop.reason, queue, outcomes: new Map(outcomes), missed: stop.missed }));
      if (stop.reason !== "paused") try { sessionStorage.removeItem(runKey(source.id)); } catch { /* ignore */ }
      setLive(stopCopy(stop.reason, { read: [], waiting: [] }).title);
    } else {
      try { sessionStorage.removeItem(runKey(source.id)); } catch { /* ignore */ }
      const all = queue.map((n) => outcomes.get(n));
      if (all.every((o) => o === "no_words")) {
        play("boop");
        setPhase({ kind: "stopped", reason: "nothing", queue, outcomes: new Map(outcomes), missed: null });
        setLive(stopCopy("nothing", { read: [], waiting: [] }).title);
      } else {
        play("pop");
        setPhase({ kind: "done", queue, outcomes: new Map(outcomes) });
        setLive("Your pages are read!");
      }
    }
    focusTitle();
  }

  // ---- single-page actions (page menu) ------------------------------------------------------
  async function turn(n: number) {
    const p = pagesRef.current.find((x) => x.page === n)!;
    const rotation = nextRotation(p.rotation);
    if (!p.imageUrl) {
      const res = await setPageRotation({ sourceId: source.id, page: n, rotation }).catch(() => null);
      if (res?.ok) updatePage(res.page); else { play("boop"); toast.show("Couldn't turn the picture. Try again."); }
      return;
    }
    const pic = await turnedPicture(p.imageUrl);
    const t = pic ? await pageUploadTarget({ sourceId: source.id, page: n }).catch(() => null) : null;
    const ok = pic && t?.ok && (await uploadPicture(source.id, t.target, pic.blob, supabase));
    const saved = ok && t?.ok ? await savePageImage({ sourceId: source.id, page: n, path: t.target.path, rotation }).catch(() => null) : null;
    if (saved?.ok) { updatePage(saved.page); pagesRef.current = pagesRef.current.map((x) => (x.page === n ? saved.page : x)); }
    else { play("boop"); toast.show("Couldn't turn the picture. Try again."); }
  }

  async function single(n: number, again: boolean) {
    const out = await readOne(n, again);
    await endScanRun({ sourceId: source.id, runId: runIdRef.current }).catch(() => null);
    if (typeof out === "object") {
      if (out.stop === "paused") return;
      play("boop");
      toast.show(stopCopy(out.stop, { read: [], waiting: [], missed: out.missed ? n : null }).title);
      return;
    }
    if (out === "read") toast.show(`Page ${n} read`);
    router.refresh();
  }
  const readAgain = (n: number) => single(n, true);
  const turnAndRead = async (n: number) => { await turn(n); await single(n, true); };

  // ---- view ----------------------------------------------------------------------------------
  const runMarks = useMemo(() => {
    const m = new Map<number, RunMark>();
    if (phase.kind === "reading") {
      for (const n of phase.queue) {
        const o = phase.outcomes.get(n);
        if (n === phase.current) m.set(n, "reading");
        else if (!o) m.set(n, "queued");
        else if (o === "missed") m.set(n, "missed");
      }
    } else if (phase.kind === "stopped" || phase.kind === "done") {
      for (const [n, o] of phase.outcomes) if (o === "missed") m.set(n, "missed");
    }
    return m;
  }, [phase]);
  const busy = phase.kind === "reading" || phase.kind === "locked";

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-3xl [overflow-wrap:anywhere] sm:text-4xl">{source.fileName}</h1>
          <p className="hint">{scanSubline(source.kind, summary)}</p>
        </div>
        {source.kind === "pdf" && (
          <Button size="sm" disabled={!canOpen} onClick={async () => {
            setOpenError(null);
            const res = await getDownloadUrl(source.id);
            if (res.ok) openFileUrl(res.url); else { setOpenError(res.error); play("boop"); }
          }}>Open the original file</Button>
        )}
      </div>
      {openError && <p role="alert" className="error-text w-fit">{openError}</p>}
      {missing && (
        <div role="status" className="sticker-flat flex flex-col gap-2 bg-highlight p-3 text-[var(--on-colour)]">
          <p className="font-bold">This passage has changed since the card was made.</p>
          {missing.quote && <blockquote className="border-l-4 border-ink pl-3 italic">{missing.quote}</blockquote>}
        </div>
      )}
      {summary.read > 0 && (
        <div className="sticker-flat flex items-start gap-3 border-l-[6px] p-3" style={{ borderLeftColor: "var(--subject)" }}>
          <span aria-hidden="true">🔍</span>
          <p><strong>Read from scan.</strong> Some words may be misread. If something looks odd, check it against the page picture and fix it.</p>
        </div>
      )}

      <section className="sticker flex w-full max-w-[880px] flex-col gap-3 p-4 sm:p-5" aria-labelledby={`${uid}-panel`} role="region">
        <Panel
          uid={uid} titleRef={titleRef} phase={phase} pages={pages} pageCount={pageCount} quota={quota} subject={subject}
          onRun={(q) => void run(q)}
          onPause={() => { pauseRef.current = true; setPhase((ph) => (ph.kind === "reading" ? { ...ph, pausing: true } : ph)); }}
          onResume={(q, o) => void run(q, o)}
          onChoose={() => { setPhase({ kind: "choose" }); focusTitle(); }}
          onCheck={focusPage}
          onMake={() => { setEverMade(true); setMaking(true); }}
        />
        <p className="sr-only" aria-live="polite">{live}</p>
      </section>

      {pageCount > 3 && (
        <nav aria-label="Pages">
          <ul className="flex flex-wrap gap-2">
            {pages.map((p) => {
              const st = pageStateOf(p, runMarks.get(p.page) ?? null);
              return (
                <li key={p.page}>
                  <a href={`#page-${p.page}`} className="page-chip" data-state={st} aria-label={`Page ${p.page}, ${STRIP_WORD[st]}`} onClick={() => play("click")}>
                    <span>{p.page}</span><span aria-hidden="true">{STRIP_MARK[st]}</span>
                  </a>
                </li>
              );
            })}
          </ul>
        </nav>
      )}

      <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-4">
        {pages.map((p) => (
          <PageCard
            key={p.page} sourceId={source.id} page={p} run={runMarks.get(p.page) ?? null}
            mark={mark && mark.page === p.page ? mark : null}
            picture={p.imageUrl ?? previews.get(p.page) ?? null}
            readsLeft={quotaLeft} busy={busy}
            onSaved={(v) => { updatePage(v); router.refresh(); }}
            onReadAgain={readAgain} onTurn={turn} onTurnAndRead={turnAndRead}
            registerHeading={registerHeading} toast={toast.show}
          />
        ))}
      </div>
      {everMade && (
        <MakeFlashcardsDialog subjectId={subject.id} subjectName={subject.name} open={making} onClose={() => setMaking(false)} preset={{ type: "file", id: source.id }} />
      )}
      {toast.node}
    </div>
  );
}

// ---- the action panel ----------------------------------------------------------------------------

function Panel({ uid, titleRef, phase, pages, pageCount, quota, subject, onRun, onPause, onResume, onChoose, onCheck, onMake }: {
  uid: string;
  titleRef: React.RefObject<HTMLHeadingElement | null>;
  phase: Phase;
  pages: ScanPageView[];
  pageCount: number;
  quota: Quota;
  subject: { id: string; name: string };
  onRun: (queue: number[]) => void;
  onPause: () => void;
  onResume: (queue: number[], outcomes: Outcomes) => void;
  onChoose: () => void;
  onCheck: (page: number | undefined) => void;
  onMake: () => void;
}) {
  const title = (text: string, pop = false) => (
    <h2 ref={titleRef} id={`${uid}-panel`} tabIndex={-1} className={`text-2xl font-bold ${pop ? "pop-in" : ""}`}>{text}</h2>
  );
  const { play } = useSound();
  const back = <Link href={`/subjects/${subject.id}`} className="btn btn-ghost min-h-11" onClick={() => play("click")}>Back to {subject.name}</Link>;
  const quotaRow = (
    <div className="flex flex-wrap items-center gap-2">
      <QuotaChip quota={quota} />
      <span className="hint">Each page we read uses one.</span>
    </div>
  );

  if (phase.kind === "locked") {
    return (
      <>
        {title("Reading your pages")}
        <p className="text-xl font-bold">Reading in another window…</p>
        <p className="hint">This page updates by itself when that reading ends.</p>
      </>
    );
  }

  if (phase.kind === "reading") {
    const finished = phase.queue.filter((n) => phase.outcomes.has(n) && phase.outcomes.get(n) !== "missed").length;
    const current = phase.current ?? phase.queue.find((n) => !phase.outcomes.has(n)) ?? phase.queue[phase.queue.length - 1];
    const index = phase.queue.indexOf(current) + 1;
    const total = phase.queue.length;
    return (
      <>
        {title("Reading your pages")}
        <div className="flex flex-wrap items-center gap-3">
          <p className="flex-1 text-xl font-bold">{readingLine(current, index, total)}</p>
          <Button size="sm" disabled={phase.pausing} onClick={onPause}>{phase.pausing ? "Pausing after this page…" : "Pause"}</Button>
        </div>
        <div role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={finished} aria-valuetext={`${finished} of ${total} pages done`}>
          <ProgressBar value={total ? finished / total : 0} />
        </div>
        <p className="hint">{tallyText(tallyOf([...phase.outcomes.values()]))}</p>
        <p className="hint">Keep this page open while we read. If you leave, we&apos;ll pause.</p>
      </>
    );
  }

  if (phase.kind === "stopped") {
    const read = phase.queue.filter((n) => phase.outcomes.get(n) === "read");
    const waitingNow = new Set(waitingOf(pages));
    const waiting = phase.queue.filter((n) => waitingNow.has(n));
    const copy = stopCopy(phase.reason, { read, waiting, missed: phase.missed, tried: phase.queue });
    const firstRead = read[0] ?? pages.find((p) => p.status === "read")?.page;
    const resume = resumeQueue(phase.queue, phase.outcomes).filter((n) => waitingNow.has(n));
    const check = <Button variant={phase.reason === "busy" ? "plain" : "primary"} onClick={() => onCheck(firstRead ?? pages[0]?.page)}>Check the pages</Button>;
    return (
      <>
        <p className="text-3xl" aria-hidden="true">{copy.emoji}</p>
        {title(copy.title)}
        <p>{copy.body}</p>
        <QuotaChip quota={quota} />
        <div className="flex flex-wrap gap-2">
          {phase.reason === "paused" && (
            <>
              <Button variant="primary" disabled={!resume.length || quota.left <= 0} onClick={() => onResume(resume, phase.outcomes)}>Carry on reading</Button>
              <Button onClick={onChoose}>Choose other pages</Button>
            </>
          )}
          {(phase.reason === "limit" || phase.reason === "allowance" || phase.reason === "tries") && check}
          {phase.reason === "busy" && (
            <>
              <Button variant="primary" disabled={!resume.length} onClick={() => onResume(resume, phase.outcomes)}>Try again</Button>
              {check}
            </>
          )}
          {phase.reason === "offline" && <Button variant="primary" disabled={!resume.length} onClick={() => onResume(resume, phase.outcomes)}>Carry on reading</Button>}
          {phase.reason === "nothing" && <Button onClick={onChoose}>Choose pages</Button>}
          {(phase.reason === "pdf" || phase.reason === "not_configured") && back}
        </div>
      </>
    );
  }

  const waiting = waitingOf(pages);
  if (phase.kind === "done") {
    const t = tallyOf(phase.queue.map((n) => phase.outcomes.get(n)).filter((o): o is PageOutcome => !!o));
    const first = phase.queue.find((n) => phase.outcomes.get(n) === "read") ?? phase.queue[0];
    const next = defaultRange(pages, quota.left);
    const nextQueue = next ? waiting.filter((n) => n >= next.from && n <= next.to) : [];
    return (
      <>
        <h2 ref={titleRef} id={`${uid}-panel`} tabIndex={-1} className="pop-in text-2xl font-bold">Your pages are read! <span aria-hidden="true">✨</span></h2>
        <p>{doneLine(t)}</p>
        <p>Give the text a quick check. Handwriting can trip us up, and fixing it now makes better flashcards.</p>
        {waiting.length > 0 && <p>{waiting.length} page{waiting.length === 1 ? "" : "s"} still waiting.</p>}
        {waiting.length > 0 && !next && <p className="hint">{pagesPhrase(waiting)} can be read tomorrow.</p>}
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          {next && nextQueue.length ? (
            <Button variant="primary" aria-label={readButton(next, pageCount).name} onClick={() => onRun(nextQueue)}>{readButton(next, pageCount).label}</Button>
          ) : (
            <Button variant="primary" onClick={() => onCheck(first)}>Check page {first}</Button>
          )}
          {next && nextQueue.length > 0 && <Button onClick={() => onCheck(first)}>Check page {first}</Button>}
          {t.read > 0 && <Button onClick={onMake}>Make flashcards</Button>}
          {back}
        </div>
      </>
    );
  }

  // Choose pages (4.3) / everything read (slim row).
  if (!waiting.length) {
    return (
      <>
        <h2 ref={titleRef} id={`${uid}-panel`} tabIndex={-1} className="sr-only">Read the pages</h2>
        <span className="chip chip-ready w-fit">All {pageCount} pages read</span>
      </>
    );
  }
  return <ChoosePages uid={uid} title={title} pages={pages} pageCount={pageCount} quota={quota} quotaRow={quotaRow} onRun={onRun} />;
}

function ChoosePages({ uid, title, pages, pageCount, quota, quotaRow, onRun }: {
  uid: string;
  title: (t: string) => React.ReactNode;
  pages: ScanPageView[];
  pageCount: number;
  quota: Quota;
  quotaRow: React.ReactNode;
  onRun: (queue: number[]) => void;
}) {
  const { play } = useSound();
  const waiting = waitingOf(pages);
  const initial = defaultRange(pages, quota.left);
  const [from, setFrom] = useState(String(initial?.from ?? waiting[0] ?? 1));
  const [to, setTo] = useState(String(initial?.to ?? waiting[0] ?? 1));
  const [error, setError] = useState<{ field: "from" | "to"; text: string } | null>(null);
  const [hint, setHint] = useState(() => (initial ? rangeHint(pages, initial, quota.left) : ""));
  const fromRef = useRef<HTMLInputElement>(null);
  const toRef = useRef<HTMLInputElement>(null);
  const picks = quickPicks(pages, quota.left, pageCount);
  const range: PageRange | null = /^\d+$/.test(from) && /^\d+$/.test(to) && Number(from) <= Number(to) ? { from: Number(from), to: Number(to) } : null;

  // The hint follows the fields 600 ms after the last keystroke.
  useEffect(() => {
    if (!range) return;
    const t = setTimeout(() => setHint(rangeHint(pages, range, quota.left)), 600);
    return () => clearTimeout(t);
  }, [from, to, pages, quota.left]); // eslint-disable-line react-hooks/exhaustive-deps

  if (quota.left <= 0) {
    return (
      <>
        {title("Read the pages")}
        <p className="text-3xl" aria-hidden="true">🌙</p>
        <p>You&apos;ve used today&apos;s page reads. More tomorrow! Pages already read are ready to use.</p>
        <QuotaChip quota={quota} />
      </>
    );
  }

  const one = waiting.length === 1;
  const btn = one ? readButton({ from: waiting[0], to: waiting[0] }, pageCount) : readButton(range ?? initial ?? { from: 1, to: pageCount }, pageCount);
  const submit = () => {
    if (one) { onRun(waiting); return; }
    const c = checkRange(from, to, pages, pageCount, quota.left);
    if (!c.ok) {
      setError({ field: c.field, text: c.error });
      play("boop");
      (c.field === "from" ? fromRef : toRef).current?.focus();
      return;
    }
    setError(null);
    onRun(c.pages);
  };
  return (
    <form className="flex flex-col gap-3" noValidate onSubmit={(e) => { e.preventDefault(); submit(); }}>
      {title("Read the pages")}
      <p>We&apos;ll read each page and type out what it says. You can check and fix the text after.</p>
      <p className="hint">Typed and handwritten text is read. Drawings and diagrams aren&apos;t, but their labels may be.</p>
      {!one && (
        <fieldset className="flex flex-col gap-2">
          <legend className="label">Pages</legend>
          <div className="flex flex-wrap items-end gap-2">
            <div className="field w-28">
              <label htmlFor={`${uid}-from`}>First page</label>
              <input ref={fromRef} id={`${uid}-from`} className="input" inputMode="numeric" type="number" min={1} max={pageCount} value={from}
                aria-invalid={error?.field === "from" || undefined} aria-describedby={`${uid}-hint${error?.field === "from" ? ` ${uid}-err` : ""}`}
                onChange={(e) => { setFrom(e.target.value); setError(null); }} />
            </div>
            <div className="field w-28">
              <label htmlFor={`${uid}-to`}>Last page</label>
              <input ref={toRef} id={`${uid}-to`} className="input" inputMode="numeric" type="number" min={1} max={pageCount} value={to}
                aria-invalid={error?.field === "to" || undefined} aria-describedby={`${uid}-hint${error?.field === "to" ? ` ${uid}-err` : ""}`}
                onChange={(e) => { setTo(e.target.value); setError(null); }} />
            </div>
            <span className="pb-3">of {pageCount}</span>
          </div>
          {picks.length > 0 && (
            <div className="seg w-fit" role="group" aria-label="Quick pick for pages">
              {picks.map((p) => {
                const on = range?.from === p.range.from && range?.to === p.range.to;
                return (
                  <button key={p.key} type="button" aria-pressed={on} onClick={() => { play("click"); setFrom(String(p.range.from)); setTo(String(p.range.to)); setError(null); }}>
                    {p.label}
                  </button>
                );
              })}
            </div>
          )}
          <p id={`${uid}-hint`} className="hint" aria-live="polite">{hint}</p>
          {error && <p id={`${uid}-err`} role="alert" className="error-text w-fit">{error.text}</p>}
        </fieldset>
      )}
      {quotaRow}
      <Button type="submit" variant="primary" className="w-fit" aria-label={btn.name}>{btn.label}</Button>
      <p className="hint">Keep this page open while we read. If you leave, we&apos;ll pause and you can carry on later.</p>
    </form>
  );
}
