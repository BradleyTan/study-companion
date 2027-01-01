"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from "react";
import { RECORDING_MAX_BYTES, RECORDING_MAX_SEC, type Quota } from "@/lib/limits/ai";
import { AUDIO_ACCEPT, AUDIO_MIME, audioExtFromMime, audioExtFromName, clockText, defaultRecordingName, nameFromFile, spokenLength, type AudioExt } from "@/lib/recording/audio";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { recordingQuota, startRecordingUpload, uploadDemoRecording } from "@/server/actions/recording";
import type { RecordingResult } from "@/server/recording";
import { useSound } from "../sound-provider";
import { useActionToast } from "../ui/action-toast";
import { Button } from "../ui/button";
import { ProgressBar } from "../ui/progress-bar";
import { QuotaChip } from "../ui/quota-chip";

// "Notes from a recording" (docs/design/screens/recording-notes.md): record in the browser or pick
// an audio file, then the server writes out what was said and adds a summary, saved as a new note.

type Supa = { url: string; key: string } | null;
type Clip = { blob: Blob; ext: AudioExt; durationSec: number; url: string; recorded: boolean };
type Made = Extract<RecordingResult, { status: "made" }>;
type Phase =
  | { kind: "choose" }
  | { kind: "recording"; paused: boolean }
  | { kind: "ready"; clip: Clip }
  | { kind: "making"; step: "upload" | "listen" | "summary" }
  | { kind: "made"; result: Made }
  | { kind: "message"; result: Exclude<RecordingResult, { status: "made" }>; clip: Clip | null }
  | { kind: "error"; text: string };

/** MediaRecorder types to try, best first (Safari only records audio/mp4). */
const RECORDER_TYPES = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus", "audio/webm"];
/** Voice is fine at 32 kbps: 10 minutes is about 2.4 MB. */
const RECORD_BITRATE = 32_000;

const canRecord = () => typeof window !== "undefined" && typeof MediaRecorder !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

/** The length of an audio file as the browser reads it; null when it can't be played. */
function readDuration(url: string): Promise<number | null> {
  return new Promise((resolve) => {
    const a = new Audio();
    const done = (v: number | null) => { a.removeAttribute("src"); resolve(v); };
    const t = setTimeout(() => done(null), 10_000);
    a.preload = "metadata";
    a.onloadedmetadata = () => { clearTimeout(t); done(Number.isFinite(a.duration) && a.duration > 0 ? a.duration : null); };
    a.onerror = () => { clearTimeout(t); done(null); };
    a.src = url;
  });
}

export function messageFor(r: Exclude<RecordingResult, { status: "made" }>): { emoji: string; text: string; retry: boolean } {
  switch (r.status) {
    case "limit": return { emoji: "🌙", text: r.quota.left === 0 ? `You've made ${r.quota.limit} notes from recordings today. More tomorrow.` : "You've had all of today's tries at notes from recordings. More tomorrow.", retry: false };
    case "allowance": return { emoji: "🌙", text: "StudyNest's free listening time is used up for today. Try again tomorrow.", retry: false };
    case "busy": {
      const min = Math.max(1, Math.ceil((r.retryAfterSec ?? 60) / 60));
      return { emoji: "⏳", text: `Lots of people are using this right now. Try again in about ${min} ${min === 1 ? "minute" : "minutes"}.`, retry: true };
    }
    case "no_speech": return { emoji: "🔇", text: "We couldn't hear any words in that recording. Check the right microphone is picked, or try a file with speech in it. This one didn't use up a go.", retry: true };
    case "too_long": return { emoji: "✂️", text: "That recording is over 10 minutes. Trim it, or record the part you need.", retry: false };
    case "bad_file": return { emoji: "🎧", text: "We couldn't play that file. Try an MP3, M4A or WAV.", retry: false };
    case "missing": return { emoji: "📡", text: "The recording didn't arrive. Check your connection and try again.", retry: true };
    case "not_configured": return { emoji: "🔌", text: "AI isn't set up yet on this copy of StudyNest.", retry: false };
    case "full": return { emoji: "📚", text: "A subject can hold up to 500 notes.", retry: false };
    case "cancelled": return { emoji: "👋", text: "Stopped. Nothing was saved, and it didn't use up a go.", retry: true };
    default: return { emoji: "🌀", text: "Something went wrong on our side. Try again in a minute. This one didn't use up a go.", retry: true };
  }
}

export function RecordingDialog({ subjectId, subjectName, supabase, open, onClose }: { subjectId: string; subjectName: string; supabase: Supa; open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "choose" });
  const [tab, setTab] = useState<"record" | "upload">("record");
  const [recordable, setRecordable] = useState(true);
  const [quota, setQuota] = useState<Quota | null>(null);
  const [name, setName] = useState("");
  const [nameErr, setNameErr] = useState<string | null>(null);
  const [fileErr, setFileErr] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [announce, setAnnounce] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const openRef = useRef(open);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const chunks = useRef<Blob[]>([]);
  const clock = useRef({ started: 0, banked: 0 });
  const discard = useRef(false);
  const abort = useRef<AbortController | null>(null);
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

  useEffect(() => {
    if (!open) return;
    const ok = canRecord();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRecordable(ok);
    setTab((t) => (ok ? t : "upload"));
    let alive = true;
    void recordingQuota().then((q) => { if (alive) setQuota(q); }).catch(() => {});
    return () => { alive = false; };
  }, [open]);

  useEffect(() => { if (phase.kind === "made" || phase.kind === "message") titleRef.current?.focus(); }, [phase.kind]);

  const releaseMic = useCallback(() => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }, []);

  const seconds = useCallback(() => clock.current.banked + (clock.current.started ? (Date.now() - clock.current.started) / 1000 : 0), []);

  const stopRecording = useCallback((throwAway = false) => {
    discard.current = throwAway;
    const r = recorder.current;
    if (r && r.state !== "inactive") r.stop();
    else releaseMic();
  }, [releaseMic]);

  // The clock, and the 10-minute stop.
  useEffect(() => {
    if (phase.kind !== "recording" || phase.paused) return;
    const t = setInterval(() => {
      const s = seconds();
      setElapsed(s);
      if (s >= RECORDING_MAX_SEC) { setNote("We stopped at 10 minutes."); stopRecording(); }
    }, 250);
    // A background tab may slow the interval down: a timeout for the time left stops it on time too (QA F6).
    const stop = setTimeout(() => { setNote("We stopped at 10 minutes."); stopRecording(); }, Math.max(0, (RECORDING_MAX_SEC - seconds()) * 1000));
    return () => { clearInterval(t); clearTimeout(stop); };
  }, [phase, seconds, stopRecording]);

  // Leaving the page mid-recording frees the microphone.
  useEffect(() => () => {
    const r = recorder.current;
    if (r && r.state !== "inactive") { discard.current = true; r.stop(); }
    releaseMic();
  }, [releaseMic]);

  function reset() {
    if (canRecord()) setTab("record");
    setPhase((p) => { if (p.kind === "ready") URL.revokeObjectURL(p.clip.url); return { kind: "choose" }; });
    setFileErr(null);
    setNameErr(null);
    setNote(null);
    setElapsed(0);
  }

  async function startRecording() {
    play("click");
    setFileErr(null);
    setNote(null);
    let s: MediaStream;
    try {
      s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch {
      play("boop");
      setFileErr("StudyNest can't hear you. Allow the microphone for this site in your browser settings, or upload a file instead.");
      return;
    }
    stream.current = s;
    const type = RECORDER_TYPES.find((t) => MediaRecorder.isTypeSupported?.(t));
    let r: MediaRecorder;
    try {
      r = new MediaRecorder(s, type ? { mimeType: type, audioBitsPerSecond: RECORD_BITRATE } : { audioBitsPerSecond: RECORD_BITRATE });
    } catch {
      releaseMic();
      play("boop");
      setFileErr("Recording isn't available in this browser. Upload a file instead.");
      return;
    }
    chunks.current = [];
    discard.current = false;
    r.ondataavailable = (e) => { if (e.data.size) chunks.current.push(e.data); };
    r.onstop = () => {
      releaseMic();
      const durationSec = Math.min(RECORDING_MAX_SEC, seconds());
      clock.current = { started: 0, banked: 0 };
      recorder.current = null;
      if (discard.current) { setPhase({ kind: "choose" }); return; }
      const mime = r.mimeType || type || "audio/webm";
      const ext = audioExtFromMime(mime) ?? "webm";
      const blob = new Blob(chunks.current, { type: AUDIO_MIME[ext] });
      chunks.current = [];
      if (durationSec < 1 || blob.size === 0) { setPhase({ kind: "choose" }); setFileErr("That was too short to hear anything. Try again."); return; }
      play("pop");
      setAnnounce(`Recording stopped, ${spokenLength(durationSec)}.`);
      setName(defaultRecordingName(new Date()));
      setPhase({ kind: "ready", clip: { blob, ext, durationSec, url: URL.createObjectURL(blob), recorded: true } });
    };
    recorder.current = r;
    clock.current = { started: Date.now(), banked: 0 };
    setElapsed(0);
    r.start(1000);
    setAnnounce("Recording started.");
    setPhase({ kind: "recording", paused: false });
  }

  function togglePause() {
    const r = recorder.current;
    if (!r) return;
    play("click");
    if (r.state === "recording") {
      r.pause();
      clock.current = { started: 0, banked: seconds() };
      setAnnounce("Paused.");
      setPhase({ kind: "recording", paused: true });
    } else if (r.state === "paused") {
      r.resume();
      clock.current = { ...clock.current, started: Date.now() };
      setAnnounce("Recording again.");
      setPhase({ kind: "recording", paused: false });
    }
  }

  async function pickFile(file: File | undefined) {
    if (!file) return;
    setFileErr(null);
    const fail = (text: string) => { play("boop"); setFileErr(text); if (fileRef.current) fileRef.current.value = ""; };
    const ext = audioExtFromName(file.name) ?? audioExtFromMime(file.type);
    if (!ext) return fail("We couldn't play that file. Try an MP3, M4A or WAV.");
    if (file.size > RECORDING_MAX_BYTES) return fail("That file is over 25 MB.");
    const url = URL.createObjectURL(file);
    const durationSec = await readDuration(url);
    if (durationSec === null) { URL.revokeObjectURL(url); return fail("We couldn't play that file. Try an MP3, M4A or WAV."); }
    if (durationSec > RECORDING_MAX_SEC + 0.99) {
      URL.revokeObjectURL(url);
      return fail(`That recording is ${clockText(durationSec)} long. Notes from a recording work with up to 10 minutes. Trim it, or record the part you need.`);
    }
    play("click");
    setName(nameFromFile(file.name));
    setPhase({ kind: "ready", clip: { blob: file, ext, durationSec, url, recorded: false } });
  }

  async function make(clip: Clip) {
    const n = name.trim();
    if (!n) { setNameErr("Give the recording a name."); play("boop"); return; }
    setNameErr(null);
    play("click");
    setPhase({ kind: "making", step: "upload" });
    const fail = (text: string) => { play("boop"); setPhase({ kind: "error", text }); };
    const started = await startRecordingUpload({ subjectId, ext: clip.ext, size: clip.blob.size }).catch(() => null);
    if (!started) return fail("That upload didn't go through. Check your connection and try again.");
    if (!started.ok) return fail(started.error);
    setQuota(started.quota);
    const up = started.upload;
    if (up.mode === "supabase") {
      if (!supabase) return fail("Uploads aren't set up yet.");
      const sb = createSupabaseBrowserClient(supabase.url, supabase.key);
      const { error } = await sb.storage.from("sources").uploadToSignedUrl(up.path, up.token, clip.blob, { contentType: AUDIO_MIME[clip.ext] });
      if (error) return fail("That upload didn't go through. Check your connection and try again.");
    } else {
      const form = new FormData();
      form.set("file", clip.blob, `recording.${clip.ext}`);
      const res = await uploadDemoRecording(form).catch(() => null);
      if (!res || !res.ok) return fail(res && !res.ok ? res.error : "That upload didn't go through. Try again.");
    }
    setPhase({ kind: "making", step: "listen" });
    // The summary step label follows after a few seconds (the server does both in one request).
    const later = setTimeout(() => setPhase((p) => (p.kind === "making" ? { kind: "making", step: "summary" } : p)), 8000);
    const ctrl = new AbortController();
    abort.current = ctrl;
    let body: { ok: true; result: RecordingResult } | { ok: false; error: string } | null = null;
    try {
      const res = await fetch("/api/recording", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subjectId, name: n }),
        signal: ctrl.signal,
      });
      body = await res.json().catch(() => null);
    } catch {
      body = ctrl.signal.aborted ? { ok: true, result: { status: "cancelled", quota: started.quota } } : null;
    } finally {
      clearTimeout(later);
      abort.current = null;
    }
    if (!body) return fail("Something went wrong on our side. Try again in a minute.");
    if (!body.ok) return fail(body.error);
    const r = body.result;
    setQuota(r.quota);
    if (r.status === "made") {
      URL.revokeObjectURL(clip.url);
      setPhase({ kind: "made", result: r });
      if (openRef.current) play("pop");
      else toast.show(`Your ${subjectName} note from ${r.title} is ready`, { label: "Open note", href: `/subjects/${subjectId}/notes/${r.noteId}` });
      router.refresh();
      return;
    }
    // Cancelled: back to the clip, nothing lost. Anything else: the message, with the clip kept for "Try again".
    if (r.status === "cancelled") { setPhase({ kind: "ready", clip }); return; }
    play("boop");
    setPhase({ kind: "message", result: r, clip });
  }

  const close = () => {
    if (phase.kind === "recording") stopRecording(true);
    onClose();
    if (phase.kind !== "making") reset();
  };

  const chip = quota && <QuotaChip quota={quota} />;
  let title = "Notes from a recording";
  let body: React.ReactNode = null;

  if (phase.kind === "choose") {
    body = (
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <p className="hint max-w-md">We&apos;ll write out what was said, then add a short summary and the key points. It&apos;s saved as a new note you can edit.</p>
          {chip}
        </div>
        <div className="seg w-fit" role="group" aria-label="Recording from">
          <button type="button" aria-pressed={tab === "record"} disabled={!recordable} onClick={() => { play("click"); setTab("record"); setFileErr(null); }}>Record now</button>
          <button type="button" aria-pressed={tab === "upload"} onClick={() => { play("click"); setTab("upload"); setFileErr(null); }}>Upload audio</button>
        </div>
        {tab === "record" ? (
          <div className="flex flex-col items-center gap-2 py-2 text-center">
            <Button variant="primary" onClick={() => void startRecording()} disabled={quota?.left === 0} data-testid="start-recording">
              <span aria-hidden="true">● </span>Start recording
            </Button>
            <p className="hint">Up to 10 minutes. Your browser will ask to use the microphone.</p>
          </div>
        ) : (
          <div className="flex flex-col items-start gap-2">
            <input ref={fileRef} id={`${uid}-file`} type="file" accept={AUDIO_ACCEPT} className="sr-only" data-testid="audio-input"
              onChange={(e) => void pickFile(e.target.files?.[0])} />
            <Button variant="primary" onClick={() => fileRef.current?.click()} disabled={quota?.left === 0}>Choose an audio file</Button>
            <p className="hint">MP3, M4A, WAV, WebM, OGG or FLAC, up to 10 minutes and 25 MB.</p>
            {!recordable && <p className="hint">Recording isn&apos;t available in this browser. Upload a file instead.</p>}
          </div>
        )}
        {fileErr && <p role="alert" className="error-text">{fileErr}</p>}
        {quota?.left === 0 && <p className="hint">You&apos;ve made {quota.limit} notes from recordings today. More tomorrow.</p>}
        <div className="flex justify-end"><Button variant="ghost" onClick={close}>Close</Button></div>
      </div>
    );
  } else if (phase.kind === "recording") {
    const s = Math.min(RECORDING_MAX_SEC, elapsed);
    body = (
      <div className="flex flex-col items-center gap-4 py-2 text-center" data-testid="recording">
        <p className="flex items-center gap-2 text-xl font-bold tabular-nums" aria-hidden="true">
          <span className={`inline-block h-3 w-3 rounded-full bg-[var(--danger)] ${phase.paused ? "" : "rec-pulse"}`} />
          {phase.paused ? "PAUSED" : "REC"} {clockText(s)} / {clockText(RECORDING_MAX_SEC)}
        </p>
        <div className="w-full max-w-sm"><ProgressBar value={s / RECORDING_MAX_SEC} /></div>
        <div className="flex flex-wrap justify-center gap-2">
          <Button onClick={togglePause}>{phase.paused ? "Resume" : "Pause"}</Button>
          <Button variant="primary" sound={null} onClick={() => stopRecording()} data-testid="stop-recording">Stop</Button>
        </div>
      </div>
    );
  } else if (phase.kind === "ready") {
    const clip = phase.clip;
    body = (
      <form className="flex flex-col gap-4" noValidate onSubmit={(e) => { e.preventDefault(); void make(clip); }}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-bold">{clip.recorded ? "Your recording" : "Your file"} · {clockText(clip.durationSec)}</p>
          {chip}
        </div>
        {note && <p className="hint">{note}</p>}
        <audio controls src={clip.url} className="w-full" preload="metadata" aria-label="Listen back to the recording" />
        <div className="flex flex-col gap-1">
          <label htmlFor={`${uid}-name`} className="label">Name</label>
          <input id={`${uid}-name`} className="input" value={name} maxLength={80} aria-invalid={!!nameErr} aria-describedby={nameErr ? `${uid}-name-err` : undefined}
            onChange={(e) => setName(e.target.value)} />
          {nameErr && <p id={`${uid}-name-err`} role="alert" className="error-text">{nameErr}</p>}
          <p className="hint">The note will be called &ldquo;Recording: {name.trim() || "…"}&rdquo;.</p>
        </div>
        <div className="flex flex-wrap justify-between gap-2">
          <Button variant="ghost" onClick={() => { play("click"); reset(); }}>{clip.recorded ? "Record again" : "Choose another file"}</Button>
          <Button variant="primary" type="submit" disabled={quota?.left === 0} data-testid="make-recording-note">Make notes</Button>
        </div>
      </form>
    );
  } else if (phase.kind === "making") {
    const line = phase.step === "upload" ? "Uploading…" : phase.step === "listen" ? "Writing out what was said…" : "Writing the summary…";
    body = (
      <div className="flex flex-col gap-3" aria-busy="true">
        <p className="chip chip-busy w-fit" role="status" aria-live="polite">{line}</p>
        <div className="skeleton h-4" /><div className="skeleton h-4 w-5/6" /><div className="skeleton h-4 w-2/3" />
        <p className="hint">You can close this. We&apos;ll tell you when your note is ready.</p>
        <div className="flex flex-wrap justify-end gap-2">
          {phase.step !== "upload" && <Button variant="ghost" onClick={() => { play("click"); abort.current?.abort(); }}>Cancel</Button>}
          <Button variant="ghost" onClick={close}>Close</Button>
        </div>
      </div>
    );
  } else if (phase.kind === "made") {
    const r = phase.result;
    title = "🎉 Your note is ready";
    body = (
      <div className="flex flex-col gap-3" data-testid="recording-made">
        <p><strong>Recording: {r.title}</strong></p>
        <p>{clockText(r.durationSec)} of audio · {r.words} {r.words === 1 ? "word" : "words"}{r.summary ? ` · summary + ${r.points} key ${r.points === 1 ? "point" : "points"}` : ""}</p>
        {!r.summary && <p className="hint">We saved what was said, but couldn&apos;t write the summary this time.</p>}
        <p className="hint">We may have misheard some words, so give it a quick read.</p>
        {chip}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={close}>Close</Button>
          <Link href={`/subjects/${subjectId}/notes/${r.noteId}`} className="btn btn-primary" onClick={() => { play("click"); onClose(); reset(); }}>Open note</Link>
        </div>
      </div>
    );
  } else if (phase.kind === "message") {
    const m = messageFor(phase.result);
    const clip = phase.clip;
    body = (
      <div className="flex flex-col gap-4">
        <div className="sticker-flat flex items-start gap-3 p-4"><span className="text-3xl" aria-hidden="true">{m.emoji}</span><p>{m.text}</p></div>
        {phase.result.status !== "not_configured" && chip}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant={m.retry ? "ghost" : "plain"} onClick={close}>Close</Button>
          {m.retry && clip && <Button variant="primary" onClick={() => setPhase({ kind: "ready", clip })}>Try again</Button>}
        </div>
      </div>
    );
  } else if (phase.kind === "error") {
    body = (
      <>
        <p role="alert" className="error-text">{phase.text}</p>
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={close}>Close</Button><Button onClick={() => { play("click"); reset(); }}>Start again</Button></div>
      </>
    );
  }

  return (
    <>
      <dialog ref={ref} className="sheet" aria-labelledby={`${uid}-title`} onClose={() => { if (open) close(); }} onCancel={(e) => { e.preventDefault(); close(); }}>
        <div className="flex max-h-[85dvh] flex-col gap-4 overflow-y-auto p-5 sm:p-6">
          <h2 id={`${uid}-title`} ref={titleRef} tabIndex={-1} className="font-display text-2xl outline-none">{title}</h2>
          {body}
          <p className="sr-only" aria-live="assertive">{announce}</p>
        </div>
      </dialog>
      {toast.node}
    </>
  );
}

/** Opens the subject's one recording dialog (same host pattern as Make notes). */
const OpenRecordingDialog = createContext<(() => void) | null>(null);

export function RecordingHost({ subjectId, subjectName, supabase, children }: { subjectId: string; subjectName: string; supabase: Supa; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <OpenRecordingDialog.Provider value={() => setOpen(true)}>
      {children}
      <RecordingDialog subjectId={subjectId} subjectName={subjectName} supabase={supabase} open={open} onClose={() => setOpen(false)} />
    </OpenRecordingDialog.Provider>
  );
}

/** "🎙 From a recording" on the subject page; uses the host's dialog. */
export function RecordingButton() {
  const host = useContext(OpenRecordingDialog);
  const { play } = useSound();
  if (!host) return null;
  return (
    <Button onClick={() => { play("click"); host(); }} aria-label="Make a note from a recording" data-testid="from-recording">
      <span aria-hidden="true">🎙 </span>From a recording
    </Button>
  );
}
