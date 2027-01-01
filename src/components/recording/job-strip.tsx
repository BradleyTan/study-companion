"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { AUDIO_ACCEPT, audioExtFromMime, audioExtFromName, clockText } from "@/lib/recording/audio";
import { asLongDoc, partsText, statusLineText, stripText } from "@/lib/recording/long";
import type { Block } from "@/lib/recording/doc";
import type { RecordingJobView } from "@/server/recording-job";
import type { Note, NoteSummary } from "@/server/repo/types";
import { NoteRow } from "../note-row";
import { useSound } from "../sound-provider";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { ProgressBar } from "../ui/progress-bar";
import { jobMode, useRecordingJob } from "./job-provider";
import { isPhone, prepareParts, sameRecording } from "./prepare";

// A long recording while it's written out: the job strip on the Notes list (6.7), and the note's
// status line and read-only view (6.6). The job itself lives in RecordingJobProvider (app shell).

/**
 * The live job when it is still this one; null once this tab has seen it end (done, stopped, gone).
 * A job the app shell hadn't heard of yet (started in another tab) is handed to it (QA LR-10).
 */
function useLiveJob(initial: RecordingJobView) {
  const ctx = useRecordingJob();
  const adopt = ctx?.adopt;
  useEffect(() => { adopt?.(initial); }, [adopt, initial]);
  const job = !ctx ? initial : ctx.job?.id === initial.id ? ctx.job : ctx.isEnded(initial.id) ? null : initial;
  return { ctx, job };
}

/**
 * Continue for an uploaded file whose parts aren't in this tab any more (a reload, another device):
 * the same file is chosen again, checked (name, size, and that it cuts into the same parts) and
 * writing out carries on from the next part (QA LR-11).
 */
function ChooseFileAgain({ job, size }: { job: RecordingJobView; size?: "sm" }) {
  const ctx = useRecordingJob();
  const { play } = useSound();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const errId = useId();
  const name = job.fileName ?? "the file";
  async function picked(file: File | undefined) {
    if (input.current) input.current.value = "";
    if (!file) return;
    setErr(null);
    const wrong = `That isn't the same file. Choose “${name}” (${clockText(job.totalSec)}) to carry on.`;
    const fail = (text: string) => { play("boop"); setErr(text); setBusy(false); };
    if (!sameRecording(job, file)) return fail(wrong);
    const ext = audioExtFromName(file.name) ?? audioExtFromMime(file.type);
    if (!ext) return fail(wrong);
    if (ext !== "mp3" && ext !== "wav" && isPhone()) return fail(`On a phone, long recordings need to be MP3 or WAV. Carry on from a computer, or stop and keep what's written.`);
    setBusy(true);
    const res = await prepareParts(file, ext, () => {});
    if (!res.ok) return fail(res.reason === "prepare_failed" ? "Your computer ran out of room to prepare this file. Try again on a computer with more free memory." : wrong);
    if (!sameRecording(job, file, res.source)) return fail(wrong);
    setBusy(false);
    ctx?.drive(job, res.source);
  }
  return (
    <>
      <input ref={input} type="file" accept={AUDIO_ACCEPT} className="sr-only" tabIndex={-1} aria-hidden="true" data-testid="choose-file-again-input" onChange={(e) => void picked(e.target.files?.[0])} />
      <Button variant="primary" size={size} disabled={busy} aria-label={`Choose ${name} again to carry on writing out ${job.name}`} aria-describedby={err ? errId : undefined} data-testid="choose-file-again"
        onClick={() => input.current?.click()}>
        {busy ? "Preparing…" : "Choose file"}
      </Button>
      {err && <p id={errId} role="alert" className="error-text basis-full">{err}</p>}
    </>
  );
}

/** "Stop writing out <name>?" (6.7): focus starts on Keep going, the safe choice. */
function StopConfirm({ job, open, onClose, onStopped }: { job: RecordingJobView; open: boolean; onClose: () => void; onStopped?: () => void }) {
  const ctx = useRecordingJob();
  const { play } = useSound();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  const n = job.partsDone;
  return (
    <Dialog open={open} onClose={onClose} title={`Stop writing out ${job.name}?`}>
      <p>We&apos;ll keep the {n} {n === 1 ? "part" : "parts"} already written out and delete the rest of the recording. You can&apos;t undo this.</p>
      {err && <p role="alert" className="error-text">That didn&apos;t work. Try again.</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="primary" onClick={onClose}>Keep going</Button>
        <Button variant="danger" sound="tear" disabled={busy} data-testid="confirm-stop-job" onClick={async () => {
          setBusy(true);
          setErr(false);
          const ok = (await ctx?.stop(job.id)) ?? false;
          setBusy(false);
          if (!ok) { play("boop"); setErr(true); return; }
          onClose();
          onStopped?.();
        }}>Stop</Button>
      </div>
    </Dialog>
  );
}

/** The job's note on the subject's Notes list, first in the list while it runs (6.7). */
export function JobStrip({ note, subjectId, subjectName, initialJob }: { note: NoteSummary; subjectId: string; subjectName: string; initialJob: RecordingJobView }) {
  const { ctx, job } = useLiveJob(initialJob);
  const [confirm, setConfirm] = useState(false);
  const { play } = useSound();
  const titleId = useId();
  const title = note.title || `Recording: ${initialJob.name}`;
  // Ended: an ordinary note card again.
  if (ctx && !job && !ctx.error) return <NoteRow note={note} subjectId={subjectId} subjectName={subjectName} />;
  const shown = job ?? initialJob;
  const mode = jobMode(shown, !!ctx?.driving, ctx?.driverId ?? "", ctx?.needsFile(shown) ?? false);
  const { chip, line } = stripText(mode, shown);
  const value = mode === "summary" ? shown.partCount : shown.partsDone;
  return (
    <li className="sticker flex flex-col gap-2 p-4" data-testid="job-strip" aria-labelledby={titleId}>
      <div className="flex min-w-0 items-center gap-2">
        <span id={titleId} className="min-w-0 flex-1 truncate text-lg font-bold" title={title}>
          <span aria-hidden="true">🎙 </span>{title}
        </span>
        {!ctx?.error && <span className={`chip shrink-0 ${mode === "paused" || mode === "needs_file" ? "" : "chip-busy"}`} data-testid="job-chip">{chip}</span>}
      </div>
      {ctx?.error ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="hint" role="alert">Couldn&apos;t check how it&apos;s going.</p>
          <Button size="sm" onClick={() => void ctx.refresh()}>Try again</Button>
        </div>
      ) : !ctx ? (
        <div aria-busy="true"><div className="skeleton h-3" /><div className="skeleton mt-2 h-4 w-2/3" /></div>
      ) : (
        <>
          <div role="progressbar" aria-label={`Writing out ${shown.name}`} aria-valuemin={0} aria-valuemax={shown.partCount} aria-valuenow={value} aria-valuetext={partsText(value, shown.partCount)}>
            <ProgressBar value={value / shown.partCount} />
          </div>
          <p className="hint" data-testid="job-line">{line}</p>
          {ctx.driving && ctx.uploadTrouble && <p className="hint" role="status">We couldn&apos;t upload the next part. Trying again…</p>}
        </>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {mode === "needs_file" ? (
          <ChooseFileAgain job={shown} />
        ) : mode === "paused" ? (
          <Button variant="primary" aria-label={`Continue writing out ${shown.name}`} data-testid="continue-job" onClick={() => ctx?.drive(shown)}>Continue</Button>
        ) : (
          <Link href={`/subjects/${subjectId}/notes/${note.id}`} className="btn" onClick={() => play("click")}>Open note</Link>
        )}
        {mode !== "summary" && (
          <Button variant="ghost" aria-label={`Stop writing out ${shown.name}`} data-testid="stop-job" onClick={() => setConfirm(true)}>Stop</Button>
        )}
      </div>
      <p className="sr-only" aria-live="polite">{ctx?.driving && !ctx.dialogOpen ? ctx.announce : ""}</p>
      <StopConfirm job={shown} open={confirm} onClose={() => setConfirm(false)} />
    </li>
  );
}

function blockText(b: Block | { type: string; content?: unknown }): string {
  const content = (b as { content?: unknown }).content;
  if (!Array.isArray(content)) return "";
  return content.map((c: { type?: string; text?: string; content?: unknown }) => (c.type === "text" ? c.text ?? "" : blockText(c as Block))).join("");
}

/** The note while it's being written out: a status line, then the note read-only (6.6). */
export function RecordingNoteView({ note, subjectId, subjectName, initialJob }: { note: Note; subjectId: string; subjectName: string; initialJob: RecordingJobView }) {
  const { ctx, job } = useLiveJob(initialJob);
  const router = useRouter();
  const { play } = useSound();
  const [confirm, setConfirm] = useState(false);
  const hintId = useId();
  const blocks = asLongDoc(note.contentJson).content;
  // Paragraphs already on screen don't fade again; only the ones a new part adds (6.6).
  const [seen, setSeen] = useState({ len: blocks.length, firstNew: blocks.length });
  if (seen.len !== blocks.length) setSeen({ len: blocks.length, firstNew: Math.min(seen.len, blocks.length) });
  const firstNew = seen.firstNew;

  // A part written out, or the job ended (done or stopped): fetch the note again.
  const partsDone = job?.partsDone;
  const status = job?.status;
  const ended = !!ctx && !job;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    router.refresh();
  }, [partsDone, status, ended, router]);
  // Another tab is writing it: check now and then so the words still come in.
  useEffect(() => {
    if (!job || ctx?.driving) return;
    const t = setInterval(() => router.refresh(), 20_000);
    return () => clearInterval(t);
  }, [job, ctx?.driving, router]);

  const shown = job ?? initialJob;
  const mode = jobMode(shown, !!ctx?.driving, ctx?.driverId ?? "", ctx?.needsFile(shown) ?? false);
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-3" data-testid="recording-note">
      <Link href={`/subjects/${subjectId}`} className="hint w-fit underline" onClick={() => play("click")}>← {subjectName}</Link>
      <div className="chip-busy sticker-flat flex flex-wrap items-start gap-2 p-3" data-testid="status-line">
        <p className="min-w-0 flex-1"><span aria-hidden="true">🎙 </span>{ended ? "Finishing…" : statusLineText(mode, shown)}</p>
        {!ended && (
          <div className="ml-auto flex shrink-0 gap-2">
            {mode === "paused" && <Button size="sm" variant="primary" aria-label={`Continue writing out ${shown.name}`} onClick={() => ctx?.drive(shown)}>Continue</Button>}
            {mode === "needs_file" && <ChooseFileAgain job={shown} size="sm" />}
            {mode !== "summary" && <Button size="sm" aria-label={`Stop writing out ${shown.name}`} data-testid="stop-job" onClick={() => setConfirm(true)}>Stop</Button>}
          </div>
        )}
        <p className="sr-only" aria-live="polite">{ctx?.driving ? ctx.announce : ""}</p>
      </div>
      <p id={hintId} className="hint">You can edit this note once it&apos;s finished.</p>
      <h1 className="px-1 text-3xl font-bold">{note.title || "Untitled note"}</h1>
      <div className="paper-sheet px-4 py-3 sm:px-8 sm:py-5">
        <div className="tiptap" role="textbox" aria-multiline="true" aria-readonly="true" aria-label={note.title || "Note"} aria-describedby={hintId} tabIndex={0}>
          {blocks.map((b, i) => {
            const cls = i >= firstNew ? "para-in" : undefined;
            if (b.type === "heading") return <h2 key={i} className={cls}>{blockText(b)}</h2>;
            if (b.type === "bulletList") return <ul key={i} className={cls}>{b.content.map((li, j) => <li key={j}><p>{blockText(li)}</p></li>)}</ul>;
            return <p key={i} className={cls}>{blockText(b)}</p>;
          })}
        </div>
      </div>
      <StopConfirm job={shown} open={confirm} onClose={() => setConfirm(false)} />
    </div>
  );
}
