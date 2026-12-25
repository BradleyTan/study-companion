"use client";
import { useEffect, useId, useRef, useState } from "react";
import { PAGE_TEXT_MAX } from "@/lib/scan/limits";
import { savePageText } from "@/server/actions/scan";
import type { ScanPageView } from "@/server/scan";
import { useSound } from "../sound-provider";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { RowMenu, type MenuItem } from "../ui/row-menu";

/** Where a page stands in the run on screen (only while a run is going or just stopped). */
export type RunMark = "queued" | "reading" | "missed" | null;

const LONG_LINES = 25;
const SHORT_LINES = 12;

/** "✓ read", "✎ fixed by you", … for the page strip and chips (status is never colour alone). */
export function pageStateOf(p: ScanPageView, run: RunMark): "read" | "fixed" | "waiting" | "reading" | "blank" | "no_words" {
  if (run === "reading") return "reading";
  if (p.status === "read") return p.edited ? "fixed" : "read";
  if (p.status === "blank") return "blank";
  if (p.status === "no_words") return "no_words";
  return "waiting";
}

/**
 * One page of a scanned source (scan-reading.md 4.2): its picture, its state, its text, and
 * fixing it (section 5). Model text is only ever plain text (`white-space: pre-wrap`).
 */
export function PageCard({ sourceId, page, run, mark, picture, readsLeft, busy, onSaved, onReadAgain, onTurn, onTurnAndRead, registerHeading, toast }: {
  sourceId: string;
  page: ScanPageView;
  run: RunMark;
  /** The cited passage on this page (passage links). */
  mark: { start: number; end: number } | null;
  /** The picture to show: the stored one, a drawn PDF page, or null while it's made. */
  picture: string | null;
  readsLeft: number;
  /** A run is going: reading and turning wait for it. */
  busy: boolean;
  onSaved: (p: ScanPageView) => void;
  onReadAgain: (page: number) => Promise<void>;
  onTurn: (page: number) => Promise<void>;
  onTurnAndRead: (page: number) => Promise<void>;
  registerHeading: (page: number, el: HTMLHeadingElement | null) => void;
  toast: (msg: string) => void;
}) {
  const n = page.page;
  const uid = useId();
  const { play } = useSound();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(page.text);
  const [discard, setDiscard] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [popped, setPopped] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [confirmAgain, setConfirmAgain] = useState(false);
  const [enlarge, setEnlarge] = useState(false);
  const [working, setWorking] = useState(false);
  const fixRef = useRef<HTMLButtonElement>(null);
  const enlargeRef = useRef<HTMLButtonElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const markRef = useRef<HTMLElement>(null);
  const [faded, setFaded] = useState(false);
  // After an async save the read view (and its "Fix text" button) may commit after the next
  // frame, so focus moves once it is on screen rather than in a requestAnimationFrame.
  const focusFixNext = useRef(false);
  const state = pageStateOf(page, run);

  useEffect(() => {
    if (editing || !focusFixNext.current) return;
    focusFixNext.current = false;
    fixRef.current?.focus();
  }, [editing, page]);

  useEffect(() => {
    const el = markRef.current;
    if (!el) return;
    el.scrollIntoView({ block: "center" });
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const onKey = () => setFaded(true);
    window.addEventListener("keydown", onKey, { once: true });
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Auto-growing textarea.
  useEffect(() => {
    const a = areaRef.current;
    if (!a) return;
    a.style.height = "auto";
    a.style.height = `${a.scrollHeight + 4}px`;
  }, [draft, editing]);

  const startEdit = () => {
    setDraft(page.text);
    setSaveError(null);
    setDiscard(false);
    setEditing(true);
    // Caret at the end, so fixing starts where the text stops (Chrome puts it at the start).
    requestAnimationFrame(() => { const a = areaRef.current; if (!a) return; a.focus(); a.setSelectionRange(a.value.length, a.value.length); });
  };
  const cancelEdit = () => {
    if (draft !== page.text && !discard) { setDiscard(true); return; }
    setEditing(false);
    setDiscard(false);
    requestAnimationFrame(() => fixRef.current?.focus());
  };
  async function save() {
    setSaving(true);
    setSaveError(null);
    const res = await savePageText({ sourceId, page: n, text: draft }).catch(() => null);
    setSaving(false);
    if (!res || !res.ok) {
      setSaveError(res && !res.ok ? res.error : "Couldn't save. Try again.");
      play("boop");
      return;
    }
    play("pop");
    focusFixNext.current = true;
    setPopped(true);
    setEditing(false);
    onSaved(res.page);
    toast(`Page ${n} saved`);
  }

  const act = async (fn: (page: number) => Promise<void>) => {
    setWorking(true);
    try { await fn(n); } finally { setWorking(false); }
  };

  const lines = page.text.split("\n");
  const long = lines.length > LONG_LINES;
  const shown = long && !showAll ? lines.slice(0, SHORT_LINES).join("\n") : page.text;
  const canType = !busy && !working;
  const items: MenuItem[] = [
    { label: page.status === "read" ? "Fix text" : "Type the text", onSelect: startEdit },
    ...(page.status === "read" ? [{ label: "Read again", onSelect: () => setConfirmAgain(true) }] : []),
    ...(!busy && !working ? [{ label: "Turn picture", onSelect: () => void act(onTurn) }] : []),
    ...(picture ? [{ label: "Enlarge", onSelect: () => setEnlarge(true) }] : []),
  ];

  const chip = {
    reading: <span className="chip chip-busy">Reading…</span>,
    read: <span className={`chip chip-ready ${popped || run === null ? "" : "pop-in"}`}>Read</span>,
    fixed: <><span className="chip chip-ready">Read</span><span className={`chip ${popped ? "pop-in" : ""}`}>Fixed by you</span></>,
    blank: <span className="chip">Blank page</span>,
    no_words: <span className="chip chip-bad">No words found</span>,
    waiting: <span className="chip">{run === "queued" ? "Up next" : run === "missed" ? "Not read yet" : "Waiting to be read"}</span>,
  }[state];

  return (
    <article
      id={`page-${n}`} aria-labelledby={`${uid}-h`} data-testid="page-card"
      className={`sticker flex scroll-mt-4 flex-col gap-3 p-4 ${popped ? "pop-in" : ""}`}
      onAnimationEnd={() => setPopped(false)}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 ref={(el) => registerHeading(n, el)} id={`${uid}-h`} tabIndex={-1} className="text-xl font-bold">Page {n}</h2>
        {chip}
        <RowMenu className="ml-auto" label={`More for page ${n}`} items={items} />
      </div>
      <div className="grid gap-4 sm:grid-cols-[240px_1fr] lg:grid-cols-2">
        <div className={`flex flex-col gap-2 ${editing ? "lg:sticky lg:top-4 lg:self-start" : ""}`}>
          <div className="scan-pic h-[280px] sm:h-[340px] lg:h-auto lg:max-h-[520px] lg:min-h-[340px]">
            {picture ? (
              // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed link to the student's own picture
              <img src={picture} alt={`Page ${n}`} loading="lazy" />
            ) : (
              <div className="skeleton h-full w-full" aria-hidden="true" />
            )}
            {run === "reading" && <span className="scan-sweep" aria-hidden="true" />}
          </div>
          {picture && (
            <Button ref={enlargeRef} size="sm" className="w-fit sm:hidden" aria-label={`Enlarge page ${n}`} onClick={() => setEnlarge(true)}>Enlarge</Button>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          {editing ? (
            <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
              <label htmlFor={`${uid}-t`} className="label">Text on page {n}</label>
              <textarea
                ref={areaRef} id={`${uid}-t`} className="input min-h-[9rem] lg:min-h-[12rem]" rows={6} value={draft} maxLength={PAGE_TEXT_MAX}
                aria-describedby={`${uid}-hint`}
                onChange={(e) => { setDraft(e.target.value); setDiscard(false); }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void save(); }
                  if (e.key === "Escape") { e.preventDefault(); cancelEdit(); }
                }}
              />
              <p id={`${uid}-hint`} className="hint">Fix any misread words. Flashcards, quizzes and chat use your fixed text from now on.</p>
              {draft.length >= PAGE_TEXT_MAX * 0.8 && <p className="hint" aria-live="polite">{draft.length.toLocaleString("en")} / {PAGE_TEXT_MAX.toLocaleString("en")}</p>}
              {discard ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold">Discard your changes?</span>
                  <Button size="sm" onClick={() => { setEditing(false); setDiscard(false); requestAnimationFrame(() => fixRef.current?.focus()); }}>Discard</Button>
                  <Button size="sm" variant="ghost" onClick={() => { setDiscard(false); areaRef.current?.focus(); }}>Keep editing</Button>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" size="sm" variant="primary" sound={null} disabled={saving}>Save page</Button>
                  <Button size="sm" variant="ghost" onClick={cancelEdit}>Cancel</Button>
                </div>
              )}
              {saveError && <p role="alert" className="error-text w-fit">{saveError}</p>}
            </form>
          ) : state === "read" || state === "fixed" ? (
            <>
              <p className="label">Text on page {n}</p>
              <p className={`scan-text ${run === null ? "" : "fade-in"}`} data-testid="page-text">
                {mark && !long ? (
                  <>
                    {page.text.slice(0, mark.start)}
                    <mark ref={markRef} data-testid="passage-mark" className={faded ? "" : "mark mark-fade"} style={faded ? { background: "transparent", color: "inherit" } : undefined}>
                      {page.text.slice(mark.start, mark.end)}
                    </mark>
                    {page.text.slice(mark.end)}
                  </>
                ) : shown}
              </p>
              {long && (
                <button type="button" className="min-h-11 w-fit font-bold underline underline-offset-2" aria-expanded={showAll} onClick={() => { play("click"); setShowAll(!showAll); }}>
                  {showAll ? "Show less" : "Show all"}
                </button>
              )}
              <Button ref={fixRef} size="sm" className="w-fit" aria-label={`Fix text on page ${n}`} onClick={startEdit}><span aria-hidden="true">✎</span> Fix text</Button>
            </>
          ) : state === "blank" ? (
            <>
              <p className="hint">This page looks blank, so we skipped it. It didn&apos;t use a read.</p>
              <Button ref={fixRef} size="sm" className="w-fit" onClick={startEdit}>Type the text</Button>
            </>
          ) : state === "no_words" ? (
            <>
              <p>We couldn&apos;t make out any words on this page.</p>
              <p className="hint">If the picture is sideways or blurry, turn it and read it again. Or type the text yourself. This one didn&apos;t use a read.</p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" disabled={!canType || readsLeft <= 0} onClick={() => void act(onTurnAndRead)}>Turn and read again</Button>
                <Button ref={fixRef} size="sm" onClick={startEdit}>Type the text</Button>
              </div>
            </>
          ) : run === "missed" ? (
            <p className="hint scan-dashed">We didn&apos;t get to this page. It&apos;s still waiting to be read.</p>
          ) : (
            <p className="hint scan-dashed">{run === "reading" ? "Reading this page…" : run === "queued" ? "In the queue." : "Not read yet."}</p>
          )}
          {confirmAgain && (
            <div className="sticker-flat flex flex-col gap-2 p-3" role="group" aria-label={`Read page ${n} again`}>
              <p className="font-bold">Read page {n} again? It uses one read{page.edited ? " and replaces your fixes on this page." : "."}</p>
              {readsLeft <= 0 && <p className="hint">No reads left today</p>}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="primary" disabled={readsLeft <= 0 || busy || working} onClick={() => { setConfirmAgain(false); void act(onReadAgain); }}>Read again</Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmAgain(false)}>Keep this text</Button>
              </div>
            </div>
          )}
        </div>
      </div>
      {picture && (
        <Dialog open={enlarge} onClose={() => { setEnlarge(false); requestAnimationFrame(() => enlargeRef.current?.focus()); }} title={`Page ${n}`}>
          <div className="max-h-[70vh] overflow-auto">
            {/* eslint-disable-next-line @next/next/no-img-element -- the student's own page picture */}
            <img src={picture} alt={`Page ${n}`} className="w-full max-w-none" />
          </div>
          <div className="flex justify-end">
            <Button onClick={() => setEnlarge(false)}>Close</Button>
          </div>
        </Dialog>
      )}
    </article>
  );
}
