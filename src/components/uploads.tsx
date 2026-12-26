"use client";
import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { quotaFrom, type Quota } from "@/lib/limits/ai";
import { SCAN_LOCK_STALE_MS } from "@/lib/scan/limits";
import { isScanSource, rowState, type ScanSummary } from "@/lib/scan/run";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { formatBytes } from "@/lib/time";
import { openFileUrl } from "@/lib/open-file";
import { MAX_UPLOAD_BYTES } from "@/lib/validation";
import { deleteSource, getDownloadUrl, processUpload, startUpload, uploadDemoFile } from "@/server/actions/sources";
import type { Source } from "@/server/repo/types";
import { MakeFlashcardsDialog } from "./flashcards/make-dialog";
import { MakePodcastDialog } from "./podcast/make-podcast-dialog";
import { MakeQuizDialog } from "./quiz/make-quiz-dialog";
import { IMAGE_ACCEPT, isImageFile, PhotoTray } from "./scan/photo-tray";
import { useSound } from "./sound-provider";
import { Button } from "./ui/button";
import { RowMenu } from "./ui/row-menu";

type Pending = { key: string; name: string; phase: "uploading" | "reading"; error?: string };

const ACCEPT = ".pdf,.pptx,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation";

export function Uploads({ subjectId, subjectName, sources, supabase, scans = {}, scanQuota }: {
  subjectId: string;
  subjectName: string;
  sources: Source[];
  supabase: { url: string; key: string } | null;
  /** Page counts of scanned PDFs and photo sets, by source id (scan-reading.md 2.2). */
  scans?: Record<string, ScanSummary>;
  /** Page reads left today, for the photo tray. */
  scanQuota?: Quota;
}) {
  const [pending, setPending] = useState<Pending[]>([]);
  const [drag, setDrag] = useState(false);
  const [tray, setTray] = useState<File[] | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const photoRef = useRef<HTMLInputElement>(null);
  const { play } = useSound();
  const router = useRouter();

  const update = (key: string, patch: Partial<Pending> | null) =>
    setPending((list) => (patch === null ? list.filter((p) => p.key !== key) : list.map((p) => (p.key === key ? { ...p, ...patch } : p))));

  async function uploadOne(file: File) {
    const key = crypto.randomUUID();
    setPending((list) => [...list, { key, name: file.name, phase: "uploading" }]);
    const fail = (error: string) => { update(key, { error }); play("boop"); };

    const ext = file.name.toLowerCase().split(".").pop();
    if (ext !== "pdf" && ext !== "pptx") return fail("Only PDF and PPTX files can be uploaded.");
    if (file.size > MAX_UPLOAD_BYTES) return fail("That file is over 25 MB.");

    const started = await startUpload({ subjectId, fileName: file.name, size: file.size });
    if (!started.ok) return fail(started.error);
    if (started.mode === "supabase") {
      if (!supabase) return fail("Uploads aren't set up yet.");
      const sb = createSupabaseBrowserClient(supabase.url, supabase.key);
      const { error } = await sb.storage.from("sources").uploadToSignedUrl(started.path, started.token, file, { contentType: file.type || undefined });
      if (error) return fail("That upload didn't go through. Check your connection and try again.");
    } else {
      const form = new FormData();
      form.set("sourceId", started.sourceId);
      form.set("file", file);
      const res = await uploadDemoFile(form);
      if (!res.ok) return fail(res.error);
    }
    update(key, { phase: "reading" });
    router.refresh();
    const processed = await processUpload(started.sourceId);
    if (!processed.ok) return fail(processed.error);
    play(processed.status === "ready" ? "pop" : "boop");
    update(key, null);
    router.refresh();
  }

  function onFiles(files: FileList | null) {
    if (!files) return;
    // Photos go to the "New notes from photos" tray; PDFs and PowerPoints upload as before.
    const list = [...files];
    const images = list.filter(isImageFile);
    list.filter((f) => !isImageFile(f)).slice(0, 10).forEach((f) => void uploadOne(f));
    if (images.length) setTray(images);
  }

  return (
    <div className="flex flex-col gap-4">
      <div
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); onFiles(e.dataTransfer.files); }}
        className={`flex flex-col items-center gap-2 rounded-lg border-[2.5px] border-dashed border-ink p-6 text-center ${drag ? "bg-highlight text-[var(--on-colour)]" : "bg-card/70"}`}
      >
        <p className="font-bold">Drop a PDF, PowerPoint or photos of your notes here</p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button size="sm" onClick={() => inputRef.current?.click()}>Choose a file</Button>
          <Button size="sm" aria-label="Add photos of handwritten notes" onClick={() => photoRef.current?.click()}><span aria-hidden="true">📷</span> Add photos</Button>
        </div>
        <p className="hint">PDF or PPTX up to 25 MB. Photos: JPG, PNG or WebP, up to 20.</p>
        <input
          ref={inputRef} id="file-input" type="file" accept={ACCEPT} multiple className="sr-only" aria-label="Upload lecture files"
          onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }}
        />
        {/* No `capture`: phones offer both "Take photo" and the library (scan-reading.md 2.1). */}
        <input
          ref={photoRef} id="photo-input" type="file" accept={IMAGE_ACCEPT} multiple className="sr-only" tabIndex={-1} aria-label="Upload photos of handwritten notes"
          onChange={(e) => { const f = [...(e.target.files ?? [])]; if (f.length) setTray(f); e.target.value = ""; }}
        />
      </div>
      {tray && (
        <PhotoTray subjectId={subjectId} files={tray} onClose={() => setTray(null)} supabase={supabase} quota={scanQuota ?? quotaFrom("scan", 0, true)} />
      )}

      <ul className="flex flex-col gap-3" role="list" aria-live="polite">
        {pending.map((p) => (
          <li key={p.key} className={`sticker-flat flex flex-wrap items-center gap-2 p-3 ${p.error ? "shake" : ""}`}>
            <span className="min-w-0 flex-1 truncate font-bold">{p.name}</span>
            {p.error ? (
              <>
                <span role="alert" className="error-text">{p.error}</span>
                <Button size="sm" variant="ghost" onClick={() => update(p.key, null)}>Dismiss</Button>
              </>
            ) : (
              <span className="chip chip-busy">{p.phase === "uploading" ? "Uploading…" : "Reading text…"}</span>
            )}
          </li>
        ))}
        {sources.map((s) => (isScanSource(s)
          ? <ScanRow key={s.id} source={s} subjectName={subjectName} summary={scans[s.id] ?? { pageCount: s.pageCount ?? 0, read: 0, waiting: s.pageCount ?? 0 }} />
          : <SourceRow key={s.id} source={s} subjectName={subjectName} />))}
      </ul>
      {sources.length === 0 && pending.length === 0 && <p className="hint">No lecture files yet. Upload slides or PDFs from your lecturer.</p>}
    </div>
  );
}

function statusChip(s: Source) {
  const unit = s.kind === "pdf" ? "page" : "slide";
  switch (s.extractStatus) {
    case "ready": return <span className="chip chip-ready">Ready · {s.pageCount} {unit}{s.pageCount === 1 ? "" : "s"}</span>;
    case "no_text": return <span className="chip chip-bad">No text found</span>;
    case "failed": return <span className="chip chip-bad">{s.extractError ?? "Couldn't read"}</span>;
    default: return <span className="chip chip-busy">Reading text…</span>;
  }
}

function SourceRow({ source, subjectName }: { source: Source; subjectName: string }) {
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const [everMade, setEverMade] = useState(false);
  const [pending, start] = useTransition();
  const { play } = useSound();
  const router = useRouter();
  const ready = source.extractStatus === "ready";
  // "Open": the original in a new tab, like the source page's "Open the original file" (subject.md).
  const openFile = () => start(async () => {
    const res = await getDownloadUrl(source.id);
    if (res.ok) openFileUrl(res.url);
    else { setError(res.error); play("boop"); }
  });
  const make = () => { setEverMade(true); setMaking(true); };
  const [quizzing, setQuizzing] = useState(false);
  const [everQuizzed, setEverQuizzed] = useState(false);
  const makeQuiz = () => { setEverQuizzed(true); setQuizzing(true); };
  const [podcasting, setPodcasting] = useState(false);
  const [everPodcast, setEverPodcast] = useState(false);
  const makePodcast = () => { setEverPodcast(true); setPodcasting(true); };
  return (
    <li className="sticker-flat flex flex-wrap items-center gap-2 p-3" data-testid="source-row">
      {/* Line 1: type, name, size. Line 2: status, then the actions (polish.md P1-8). */}
      <span className="chip">{source.kind.toUpperCase()}</span>
      <span className="min-w-0 flex-1 truncate font-bold" title={source.fileName}>{source.fileName}</span>
      <span className="hint">{formatBytes(source.sizeBytes)}</span>
      {confirm ? (
        <div className="flex basis-full flex-wrap items-center justify-end gap-2">
          <span className="mr-auto">{statusChip(source)}</span>
          <span className="hint">Flashcards and quizzes made from it stay, with their quotes.</span>
          <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>Keep</Button>
          <Button
            size="sm" variant="danger" sound="tear" disabled={pending}
            onClick={() => start(async () => { await deleteSource(source.id); router.refresh(); })}
          >
            Delete file
          </Button>
        </div>
      ) : (
        <div className="flex basis-full flex-wrap items-center gap-2">
          {statusChip(source)}
          <div className="ml-auto hidden gap-1 sm:flex">
            <Button size="sm" onClick={openFile} aria-label={`Open ${source.fileName}`}>Open</Button>
            {ready && <Button size="sm" onClick={make} aria-label={`Make flashcards from ${source.fileName}`}>Make flashcards</Button>}
          </div>
          {/* Tablet and laptop: "Make a quiz" and "Delete" sit in "⋯" so the row doesn't overflow (subject.md). */}
          <RowMenu
            className="hidden sm:block"
            label={`More for ${source.fileName}`}
            items={[
              ...(ready ? [{ label: "Make a quiz", onSelect: makeQuiz }, { label: "Make a podcast", onSelect: makePodcast }] : []),
              { label: "Delete", onSelect: () => setConfirm(true), danger: true },
            ]}
          />
          <RowMenu
            className="ml-auto sm:hidden"
            label={`More for ${source.fileName}`}
            items={[
              { label: "Open", onSelect: openFile },
              ...(ready ? [{ label: "Make flashcards", onSelect: make }, { label: "Make a quiz", onSelect: makeQuiz }, { label: "Make a podcast", onSelect: makePodcast }] : []),
              { label: "Delete", onSelect: () => setConfirm(true), danger: true },
            ]}
          />
        </div>
      )}
      {error && <p role="alert" className="error-text basis-full">{error}</p>}
      {everMade && (
        <MakeFlashcardsDialog subjectId={source.subjectId} subjectName={subjectName} open={making} onClose={() => setMaking(false)} preset={{ type: "file", id: source.id }} />
      )}
      {everQuizzed && (
        <MakeQuizDialog subjectId={source.subjectId} subjectName={subjectName} open={quizzing} onClose={() => setQuizzing(false)} preset={{ type: "file", id: source.id }} />
      )}
      {everPodcast && (
        <MakePodcastDialog subjectId={source.subjectId} subjectName={subjectName} open={podcasting} onClose={() => setPodcasting(false)} preset={{ sources: [{ type: "file", id: source.id }] }} />
      )}
    </li>
  );
}

/**
 * A scanned PDF or photo set (scan-reading.md 2.2): its reading state, the row's next step, and
 * everything else in "⋯". Every action goes to the scan page.
 */
function ScanRow({ source, subjectName, summary }: { source: Source; subjectName: string; summary: ScanSummary }) {
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const [everMade, setEverMade] = useState(false);
  const [quizzing, setQuizzing] = useState(false);
  const [everQuizzed, setEverQuizzed] = useState(false);
  const [pending, start] = useTransition();
  const { play } = useSound();
  const router = useRouter();
  const href = `/subjects/${source.subjectId}/sources/${source.id}`;
  const photos = source.kind === "photos";
  const state = rowState(summary);
  // A run is going when its lock is fresh (the open scan page refreshes it with every page).
  const [now] = useState(() => Date.now());
  const reading = !!source.scanRunId && !!source.scanRunAt && now - Date.parse(source.scanRunAt) < SCAN_LOCK_STALE_MS && summary.waiting > 0;
  const ready = summary.read > 0;
  const pages = `${summary.pageCount} page${summary.pageCount === 1 ? "" : "s"}`;
  const openFile = () => start(async () => {
    const res = await getDownloadUrl(source.id);
    if (res.ok) openFileUrl(res.url);
    else { setError(res.error); play("boop"); }
  });
  const make = () => { setEverMade(true); setMaking(true); };
  const makeQuiz = () => { setEverQuizzed(true); setQuizzing(true); };
  const [podcasting, setPodcasting] = useState(false);
  const [everPodcast, setEverPodcast] = useState(false);
  const makePodcast = () => { setEverPodcast(true); setPodcasting(true); };
  const go = (hash = "") => router.push(`${href}${hash}`);
  const open = photos ? [] : [{ label: "Open the original file", onSelect: openFile }];
  const del = { label: "Delete", onSelect: () => setConfirm(true), danger: true };

  let chips: React.ReactNode;
  let action: React.ReactNode;
  let menu: { label: string; onSelect: () => void; danger?: boolean }[];
  const link = (label: string, primary = false, hash = "") => (
    <Link href={`${href}${hash}`} className={`btn btn-sm ${primary ? "btn-primary" : ""}`} onClick={() => play("click")} aria-label={`${label}: ${source.fileName}`}>{label}</Link>
  );
  if (reading) {
    chips = <span className="chip chip-busy">Reading page {Math.min(summary.pageCount, summary.read + 1)} of {summary.pageCount}…</span>;
    action = link("See progress");
    menu = [...open, del];
  } else if (state === "not_started") {
    chips = <span className="chip">{photos ? "Photos" : "Scanned"} · {pages}</span>;
    action = link("Read the pages", true, "#read");
    menu = [...open, del];
  } else if (state === "partial") {
    chips = <><span className="chip chip-ready">{summary.read} of {summary.pageCount} pages read</span><span className="chip">Read from scan</span></>;
    action = link("Read the rest", true, "#read");
    menu = [{ label: "Check pages", onSelect: () => go() }, ...(ready ? [{ label: "Make flashcards", onSelect: make }, { label: "Make a quiz", onSelect: makeQuiz }, { label: "Make a podcast", onSelect: makePodcast }] : []), ...open, del];
  } else if (state === "done") {
    chips = <><span className="chip chip-ready">Ready · {pages}</span><span className="chip">Read from scan</span></>;
    action = (
      <>
        {link("Check pages")}
        {ready && <Button size="sm" className="hidden sm:inline-flex" onClick={make} aria-label={`Make flashcards from ${source.fileName}`}>Make flashcards</Button>}
      </>
    );
    menu = [...(ready ? [{ label: "Make flashcards", onSelect: make }] : []), ...(ready ? [{ label: "Make a quiz", onSelect: makeQuiz }, { label: "Make a podcast", onSelect: makePodcast }] : []), ...open, del];
  } else {
    chips = <span className="chip chip-bad">No words found yet</span>;
    action = link("See pages");
    menu = [...open, del];
  }

  return (
    <li className="sticker-flat flex flex-wrap items-center gap-2 p-3" data-testid="source-row">
      <span className="chip">{photos ? "PHOTOS" : "PDF"}</span>
      <span className="min-w-0 flex-1 truncate font-bold" title={source.fileName}>{source.fileName}</span>
      <span className="hint">{formatBytes(source.sizeBytes)}</span>
      {state === "not_started" && !reading && !photos && <span className="hint basis-full">No typed text in this file. We can read the pages for you.</span>}
      {confirm ? (
        <div className="flex basis-full flex-wrap items-center justify-end gap-2">
          <span className="hint">Flashcards and quizzes made from it stay, with their quotes. Its page pictures are deleted too.</span>
          <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>Keep</Button>
          <Button size="sm" variant="danger" sound="tear" disabled={pending} onClick={() => start(async () => { await deleteSource(source.id); router.refresh(); })}>
            Delete file
          </Button>
        </div>
      ) : (
        <div className="flex basis-full flex-wrap items-center gap-2">
          {chips}
          <div className="ml-auto flex flex-wrap items-center gap-1">
            {action}
            <RowMenu label={`More for ${source.fileName}`} items={menu} />
          </div>
        </div>
      )}
      {error && <p role="alert" className="error-text basis-full">{error}</p>}
      {everMade && (
        <MakeFlashcardsDialog subjectId={source.subjectId} subjectName={subjectName} open={making} onClose={() => setMaking(false)} preset={{ type: "file", id: source.id }} />
      )}
      {everQuizzed && (
        <MakeQuizDialog subjectId={source.subjectId} subjectName={subjectName} open={quizzing} onClose={() => setQuizzing(false)} preset={{ type: "file", id: source.id }} />
      )}
      {everPodcast && (
        <MakePodcastDialog subjectId={source.subjectId} subjectName={subjectName} open={podcasting} onClose={() => setPodcasting(false)} preset={{ sources: [{ type: "file", id: source.id }] }} />
      )}
    </li>
  );
}
