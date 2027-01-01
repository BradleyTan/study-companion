"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from "react";
import { FILE_PARTS_WAITING, PART_MAX_SEC, RECORDING_LONG_MAX_SEC, RECORDING_MAX_BYTES, RECORDING_MAX_SEC, type Quota } from "@/lib/limits/ai";
import { AUDIO_ACCEPT, AUDIO_MIME, audioExtFromMime, audioExtFromName, clockText, defaultRecordingName, nameFromFile, type AudioExt } from "@/lib/recording/audio";
import { creditMs, etaText, listeningLeftText, partsText, recordHint, recordLimitSec, spanText, spokenSpan, stoppedAtText, waitText } from "@/lib/recording/long";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import {
  cancelRecordingJob, finishRecordingUpload, recordingState, startRecordingJob, startRecordingUpload, uploadDemoRecording,
} from "@/server/actions/recording";
import type { RecordingResult } from "@/server/recording";
import type { RecordingJobView } from "@/server/recording-job";
import { useSound } from "../sound-provider";
import { useActionToast } from "../ui/action-toast";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { ProgressBar } from "../ui/progress-bar";
import { QuotaChip } from "../ui/quota-chip";
import { jobMode, useRecordingJob, type DoneInfo } from "./job-provider";
import { isPhone, prepareParts, sourceFromBlobs, type PartSource } from "./prepare";
import { uploadPart } from "./upload-part";

// "Notes from a recording" (docs/design/screens/recording-notes.md): record in the browser or pick
// an audio file, then the server writes out what was said and adds a summary, saved as a new note.
// Up to 10 minutes and 25 MB goes in one step (sections 3 to 5); longer, up to 2 hours, goes in
// parts cut in the browser (section 6), written out by the app shell's driver (job-provider.tsx).

type Supa = { url: string; key: string } | null;
/** One part of a recording made here (a whole MediaRecorder file). */
type RecordedPart = { blob: Blob; sec: number };
/** One file (the one-step flow) or parts (a long recording made in the app, or a long file still to cut). */
type Clip =
  | { kind: "single"; blob: Blob; ext: AudioExt; durationSec: number; url: string; recorded: boolean }
  | { kind: "parts"; parts: RecordedPart[]; ext: AudioExt; durationSec: number; recorded: true }
  | { kind: "file"; file: File; ext: AudioExt; durationSec: number; recorded: false };
type Made = Extract<RecordingResult, { status: "made" }>;
type Extra =
  | { status: "job_running"; job: RecordingJobView }
  | { status: "audio_limit"; leftSec: number; durationSec: number | null }
  | { status: "prepare_failed" };
type Msg = Exclude<RecordingResult, { status: "made" } | { status: "audio_limit" }> | Extra;
type Phase =
  | { kind: "choose" }
  | { kind: "recording"; paused: boolean }
  | { kind: "ready"; clip: Clip }
  | { kind: "making"; step: "upload" | "listen" | "summary" }
  | { kind: "preparing"; pct: number }
  | { kind: "uploading"; index: number; count: number }
  | { kind: "upload_failed"; index: number }
  | { kind: "writing"; jobId: string }
  | { kind: "made"; result: Made }
  | { kind: "made_long"; result: DoneInfo }
  | { kind: "message"; result: Msg; clip: Clip | null }
  /** With the clip, "Try again" goes back to it: an error never throws a recording away (QA LR-1). */
  | { kind: "error"; text: string; clip?: Clip };

/** MediaRecorder types to try, best first (Safari only records audio/mp4). */
const RECORDER_TYPES = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus", "audio/webm"];
/** Voice is fine at 32 kbps: 10 minutes is about 2.4 MB, 2 hours about 29 MB. */
const RECORD_BITRATE = 32_000;

/** The recorder hands over a chunk each second. */
const RECORDER_SLICE_MS = 1000;

const canRecord = () => typeof window !== "undefined" && typeof MediaRecorder !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
const isLong = (durationSec: number, size: number) => durationSec > RECORDING_MAX_SEC + 0.99 || size > RECORDING_MAX_BYTES;
const TYPE_NAME: Record<AudioExt, string> = { mp3: "MP3", m4a: "M4A", wav: "WAV", webm: "WebM", ogg: "OGG", flac: "FLAC" };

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

const tooLongToday = (durationSec: number, leftSec: number) =>
  `That recording is ${clockText(durationSec)} long, and you have ${spanText(leftSec)} of listening left today. Try it tomorrow, or record the part you need.`;
const jobRunningText = (job: Pick<RecordingJobView, "name" | "partsDone" | "partCount">) =>
  `You're already writing out a long recording (${job.name}, ${job.partsDone} of ${job.partCount}). Wait for it to finish or stop it, then try this one.`;

export function messageFor(r: Msg): { emoji: string; text: string; retry: boolean } {
  switch (r.status) {
    case "limit": return { emoji: "🌙", text: r.quota.left === 0 ? `You've made ${r.quota.limit} notes from recordings today. More tomorrow.` : "You've had all of today's tries at notes from recordings. More tomorrow.", retry: false };
    case "allowance": return { emoji: "🌙", text: "StudyNest's free listening time is used up for today. Try again tomorrow.", retry: false };
    case "busy": {
      const min = Math.max(1, Math.ceil((r.retryAfterSec ?? 60) / 60));
      return { emoji: "⏳", text: `Lots of people are using this right now. Try again in about ${min} ${min === 1 ? "minute" : "minutes"}.`, retry: true };
    }
    case "no_speech": return { emoji: "🔇", text: "We couldn't hear any words in that recording. Check the right microphone is picked, or try a file with speech in it. This one didn't use up a go.", retry: true };
    case "too_long": return { emoji: "✂️", text: "That recording is over 2 hours. Trim it, or record the part you need.", retry: false };
    case "bad_file": return { emoji: "🎧", text: "We couldn't play that file. Try an MP3, M4A or WAV.", retry: false };
    case "missing": return { emoji: "📡", text: "The recording didn't arrive. Check your connection and try again.", retry: true };
    case "not_configured": return { emoji: "🔌", text: "AI isn't set up yet on this copy of StudyNest.", retry: false };
    case "full": return { emoji: "📚", text: "A subject can hold up to 500 notes.", retry: false };
    case "cancelled": return { emoji: "👋", text: "Stopped. Nothing was saved, and it didn't use up a go.", retry: true };
    case "audio_limit": return {
      emoji: "🌙",
      text: r.leftSec < 60 ? "You've used today's 2 hours of listening. More tomorrow." : r.durationSec ? tooLongToday(r.durationSec, r.leftSec) : `You have ${spanText(r.leftSec)} of listening left today. Try it tomorrow, or record the part you need.`,
      retry: false,
    };
    case "job_running": return { emoji: "🎙", text: jobRunningText(r.job), retry: false };
    case "prepare_failed": return { emoji: "💾", text: "Your computer ran out of room to prepare this file. Try saving it as MP3, or cut it into shorter files.", retry: false };
    default: return { emoji: "🌀", text: "Something went wrong on our side. Try again in a minute. This one didn't use up a go.", retry: true };
  }
}

/** A progress bar screen readers can read (6.13): "3 of 8 parts", "35% prepared". */
function Progress({ value, max, text, label }: { value: number; max: number; text: string; label: string }) {
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} aria-valuetext={text}>
      <ProgressBar value={max ? value / max : 0} />
    </div>
  );
}

export function RecordingDialog({ subjectId, subjectName, supabase, open, onClose }: { subjectId: string; subjectName: string; supabase: Supa; open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "choose" });
  const [tab, setTab] = useState<"record" | "upload">("record");
  const [recordable, setRecordable] = useState(true);
  const [quota, setQuota] = useState<Quota | null>(null);
  const [leftSec, setLeftSec] = useState<number | null>(null);
  const [runningJob, setRunningJob] = useState<RecordingJobView | null>(null);
  const [name, setName] = useState("");
  const [nameErr, setNameErr] = useState<string | null>(null);
  const [fileErr, setFileErr] = useState<string | null>(null);
  const [phoneRefused, setPhoneRefused] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [announce, setAnnounce] = useState("");
  const [live, setLive] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<null | "discard" | "upload">(null);
  const openRef = useRef(open);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const chunks = useRef<Blob[]>([]);
  const parts = useRef<RecordedPart[]>([]);
  const partStart = useRef(0);
  const recType = useRef<string | undefined>(undefined);
  const stopWhy = useRef<null | "final" | "discard" | "rotate">(null);
  const limit = useRef({ sec: RECORDING_LONG_MAX_SEC, why: "max" as "max" | "today" | "short" });
  const warned = useRef(false);
  const wake = useRef<{ release: () => Promise<void> } | null>(null);
  // Recorded time, not wall-clock time (QA LR-1): a sleep or a frozen page adds only the audio that arrived.
  const clock = useRef({ sec: 0, lastTick: 0, dataMs: 0, running: false });
  const abort = useRef<AbortController | null>(null);
  const longRun = useRef<{ jobId: string; source: PartSource; file: boolean; uploadCount: number; cancelled: boolean } | null>(null);
  const { play } = useSound();
  const toast = useActionToast();
  const router = useRouter();
  const uid = useId();
  const jobs = useRecordingJob();
  const setDialogOpen = jobs?.setDialogOpen;

  useEffect(() => { openRef.current = open; setDialogOpen?.(open); }, [open, setDialogOpen]);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  const loadLimits = useCallback(() => {
    void recordingState().then((s) => { setQuota(s.quota); setLeftSec(s.audioLeftSec); setRunningJob(s.job); }).catch(() => {});
  }, []);

  useEffect(() => {
    if (!open) return;
    const ok = canRecord();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRecordable(ok);
    setTab((t) => (ok ? t : "upload"));
    loadLimits();
  }, [open, loadLimits]);

  useEffect(() => { if (phase.kind === "made" || phase.kind === "made_long" || phase.kind === "message") titleRef.current?.focus(); }, [phase.kind]);

  // A long recording this dialog started, finished while it's still open: the done step (6.5).
  const doneInfo = jobs?.done;
  useEffect(() => {
    if (phase.kind !== "writing" || !doneInfo || longRun.current?.jobId !== phase.jobId) return;
    setPhase({ kind: "made_long", result: doneInfo });
    setQuota(doneInfo.quota);
  }, [phase, doneInfo]);

  // Leaving the page while preparing or uploading: the browser's own "Leave site?" (6.5).
  useEffect(() => {
    if (phase.kind !== "preparing" && phase.kind !== "uploading") return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [phase.kind]);

  const releaseMic = useCallback(() => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    void wake.current?.release().catch(() => {});
    wake.current = null;
  }, []);

  /** Adds the time since the last tick to the recorded time and returns it (seconds). */
  const seconds = useCallback(() => {
    const c = clock.current;
    if (c.running) {
      const now = Date.now();
      c.sec += creditMs(now - c.lastTick, c.dataMs) / 1000;
      c.lastTick = now;
      c.dataMs = 0;
    }
    return c.sec;
  }, []);

  const stopRecording = useCallback((why: "final" | "discard" = "final") => {
    stopWhy.current = why;
    const r = recorder.current;
    if (r && r.state !== "inactive") r.stop();
    else releaseMic();
  }, [releaseMic]);

  /** Starts a recorder on the open microphone stream: one per part, so every part is a whole file. */
  const startRecorder = useCallback(() => {
    const s = stream.current;
    if (!s) return;
    const type = recType.current;
    const r = new MediaRecorder(s, type ? { mimeType: type, audioBitsPerSecond: RECORD_BITRATE } : { audioBitsPerSecond: RECORD_BITRATE });
    chunks.current = [];
    r.ondataavailable = (e) => {
      if (e.data.size) chunks.current.push(e.data);
      // One chunk a second while recording: proof of recorded time across a long gap between ticks.
      clock.current.dataMs += RECORDER_SLICE_MS;
    };
    r.onstop = () => {
      const now = Math.min(limit.current.sec, seconds());
      const ext = audioExtFromMime(r.mimeType || type || "audio/webm") ?? "webm";
      const blob = new Blob(chunks.current, { type: AUDIO_MIME[ext] });
      chunks.current = [];
      const why = stopWhy.current;
      if (why !== "discard" && blob.size) parts.current.push({ blob, sec: Math.max(0.1, now - partStart.current) });
      partStart.current = now;
      if (why === "rotate") {
        // A new part starts silently (6.2): no sound, no flash, no text change.
        stopWhy.current = null;
        if (stream.current) startRecorder();
        return;
      }
      releaseMic();
      recorder.current = null;
      const total = Math.min(limit.current.sec, seconds());
      clock.current = { sec: 0, lastTick: 0, dataMs: 0, running: false };
      const got = parts.current;
      parts.current = [];
      if (why === "discard") { stopWhy.current = null; setPhase({ kind: "choose" }); return; }
      // Stopped by the browser, not by us: the screen locked or the page was hidden (6.2).
      if (why === null) setNote(`Recording stopped when your screen locked. We kept the first ${clockText(total)}.`);
      stopWhy.current = null;
      if (total < 1 || !got.length) { setPhase({ kind: "choose" }); setFileErr("That was too short to hear anything. Try again."); return; }
      play("pop");
      setAnnounce(`Recording stopped, ${spokenSpan(total)}.`);
      setName(defaultRecordingName(new Date()));
      const e = audioExtFromMime(got[0].blob.type) ?? ext;
      if (got.length === 1 && total <= RECORDING_MAX_SEC + 0.99) {
        setPhase({ kind: "ready", clip: { kind: "single", blob: got[0].blob, ext: e, durationSec: total, url: URL.createObjectURL(got[0].blob), recorded: true } });
      } else {
        setPhase({ kind: "ready", clip: { kind: "parts", parts: got, ext: e, durationSec: total, recorded: true } });
      }
    };
    r.onerror = () => { if (r.state !== "inactive") r.stop(); };
    recorder.current = r;
    r.start(RECORDER_SLICE_MS);
  }, [seconds, releaseMic, play]);

  // The clock, a new part every 10 minutes of recorded time, the 5-minute warning and the stop at the limit.
  useEffect(() => {
    if (phase.kind !== "recording" || phase.paused) return;
    const tick = () => {
      const s = seconds();
      setElapsed(s);
      const lim = limit.current;
      if (s >= lim.sec) { setNote(stoppedAtText(lim.sec, lim.why)); stopRecording(); return; }
      if (!warned.current && lim.sec > 600 && lim.sec - s <= 300) { warned.current = true; setAnnounce("5 minutes of recording left."); }
      if (s - partStart.current >= PART_MAX_SEC && recorder.current?.state === "recording" && stopWhy.current === null) {
        stopWhy.current = "rotate";
        recorder.current.stop();
      }
    };
    const t = setInterval(tick, 250);
    // A background tab may slow the interval down: a timeout for the time left stops it on time too (QA F6).
    const stop = setTimeout(tick, Math.max(0, (limit.current.sec - seconds()) * 1000));
    return () => { clearInterval(t); clearTimeout(stop); };
  }, [phase, seconds, stopRecording]);

  // Leaving the page mid-recording frees the microphone.
  useEffect(() => () => {
    const r = recorder.current;
    if (r && r.state !== "inactive") { stopWhy.current = "discard"; r.stop(); }
    releaseMic();
  }, [releaseMic]);

  function reset() {
    if (canRecord()) setTab("record");
    setPhase((p) => { if (p.kind === "ready" && p.clip.kind === "single") URL.revokeObjectURL(p.clip.url); return { kind: "choose" }; });
    setFileErr(null);
    setPhoneRefused(false);
    setNameErr(null);
    setNote(null);
    setElapsed(0);
    longRun.current = null;
    loadLimits();
  }

  const listenLeft = leftSec ?? RECORDING_LONG_MAX_SEC;
  const recLimit = recordLimitSec({ leftSec: listenLeft, longRunning: !!runningJob, maxSec: RECORDING_LONG_MAX_SEC, shortSec: RECORDING_MAX_SEC });
  const outOfListening = leftSec !== null && leftSec < 1;

  async function startRecording() {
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
    recType.current = RECORDER_TYPES.find((t) => MediaRecorder.isTypeSupported?.(t));
    limit.current = runningJob ? { sec: RECORDING_MAX_SEC, why: "short" } : recLimit < RECORDING_LONG_MAX_SEC ? { sec: recLimit, why: "today" } : { sec: RECORDING_LONG_MAX_SEC, why: "max" };
    warned.current = false;
    parts.current = [];
    partStart.current = 0;
    stopWhy.current = null;
    clock.current = { sec: 0, lastTick: Date.now(), dataMs: 0, running: true };
    try {
      startRecorder();
    } catch {
      releaseMic();
      play("boop");
      setFileErr("Recording isn't available in this browser. Upload a file instead.");
      return;
    }
    // Keep the screen on while recording, where the browser lets us (6.2).
    const wl = (navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } }).wakeLock;
    if (wl) void wl.request("screen").then((l) => { wake.current = l; }).catch(() => {});
    // The microphone taken away (the screen locked on some phones): keep what was recorded.
    s.getAudioTracks().forEach((t) => t.addEventListener("ended", () => { if (recorder.current?.state !== "inactive") recorder.current?.stop(); }));
    setElapsed(0);
    setAnnounce("Recording started.");
    setPhase({ kind: "recording", paused: false });
  }

  function togglePause() {
    const r = recorder.current;
    if (!r) return;
    if (r.state === "recording") {
      r.pause();
      seconds();
      clock.current.running = false;
      setAnnounce("Paused.");
      setPhase({ kind: "recording", paused: true });
    } else if (r.state === "paused") {
      r.resume();
      clock.current = { ...clock.current, lastTick: Date.now(), dataMs: 0, running: true };
      setAnnounce("Recording again.");
      setPhase({ kind: "recording", paused: false });
    }
  }

  async function pickFile(file: File | undefined) {
    if (!file) return;
    setFileErr(null);
    setPhoneRefused(false);
    const fail = (text: string) => { play("boop"); setFileErr(text); if (fileRef.current) fileRef.current.value = ""; };
    const ext = audioExtFromName(file.name) ?? audioExtFromMime(file.type);
    if (!ext) return fail("We couldn't play that file. Try an MP3, M4A or WAV.");
    const url = URL.createObjectURL(file);
    const durationSec = await readDuration(url);
    if (durationSec === null) { URL.revokeObjectURL(url); return fail("We couldn't play that file. Try an MP3, M4A or WAV."); }
    if (!isLong(durationSec, file.size)) {
      play("click");
      setName(nameFromFile(file.name));
      setPhase({ kind: "ready", clip: { kind: "single", blob: file, ext, durationSec, url, recorded: false } });
      return;
    }
    URL.revokeObjectURL(url);
    if (durationSec > RECORDING_LONG_MAX_SEC + 0.99) {
      return fail(`That recording is ${clockText(durationSec)} long. Notes from a recording work with up to 2 hours. Trim it, or record the part you need.`);
    }
    if (ext !== "mp3" && ext !== "wav" && isPhone()) {
      setPhoneRefused(true);
      return fail(`This ${TYPE_NAME[ext]} file is ${clockText(durationSec)} long. On a phone, long recordings need to be MP3 or WAV. Save it as MP3 first, or record the lecture in StudyNest instead. It also works on a computer.`);
    }
    if (runningJob) return fail(jobRunningText(runningJob));
    if (leftSec !== null && durationSec > leftSec + 0.99) return fail(tooLongToday(durationSec, leftSec));
    play("click");
    setName(nameFromFile(file.name));
    setPhase({ kind: "ready", clip: { kind: "file", file, ext, durationSec, recorded: false } });
  }

  function make(clip: Clip) {
    const n = name.trim();
    if (!n) { setNameErr("Give the recording a name."); play("boop"); return; }
    setNameErr(null);
    if (clip.kind === "single") void makeShort(clip, n);
    else void makeLong(clip, n);
  }

  async function makeShort(clip: Extract<Clip, { kind: "single" }>, n: string) {
    setPhase({ kind: "making", step: "upload" });
    const fail = (text: string) => { play("boop"); setPhase({ kind: "error", text, clip }); };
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
    const msg: Msg = r.status === "audio_limit" ? { status: "audio_limit", leftSec: r.leftSec, durationSec: clip.durationSec } : r;
    setPhase({ kind: "message", result: msg, clip });
  }

  async function makeLong(clip: Exclude<Clip, { kind: "single" }>, n: string) {
    const message = (result: Msg) => { play("boop"); setPhase({ kind: "message", result, clip }); };
    // Never raw validation text, and never a way on that throws the recording away (QA LR-1).
    const fail = () => { play("boop"); setPhase({ kind: "error", text: "That didn't go through. Check your connection and try again. Your recording is still here.", clip }); };
    let source: PartSource | null = clip.kind === "parts" ? sourceFromBlobs(clip.parts, clip.ext) : null;
    const ctrl = new AbortController();
    abort.current = ctrl;
    if (!source && clip.kind === "file") {
      setPhase({ kind: "preparing", pct: 0 });
      setLive("Preparing your recording");
      let last = 0;
      const res = await prepareParts(clip.file, clip.ext, (f) => {
        const pct = Math.floor(f * 100);
        if (pct !== last) { last = pct; setPhase((p) => (p.kind === "preparing" ? { kind: "preparing", pct } : p)); }
      }, ctrl.signal);
      if (!res.ok) {
        if (res.reason === "cancelled") { setPhase({ kind: "ready", clip }); return; }
        return message(res.reason === "bad_file" ? { status: "bad_file", quota: quota! } : { status: "prepare_failed" });
      }
      source = res.source;
    }
    if (!source?.secs.length) return message({ status: "bad_file", quota: quota! });
    if (ctrl.signal.aborted) { setPhase({ kind: "ready", clip }); return; }
    const file = clip.kind === "file";
    const started = await startRecordingJob({
      subjectId, name: n, ext: source.ext, source: file ? "file" : "recorded",
      ...(file ? { fileName: clip.file.name.slice(0, 255), fileSize: clip.file.size } : {}),
      parts: source.secs.map((sec, i) => ({ sec, size: source.sizes[i] })),
    }).catch(() => null);
    if (!started || !started.ok) return fail();
    const r = started.result;
    setQuota(r.quota);
    if (r.status === "job_running") { setRunningJob(r.job); return message({ status: "job_running", job: r.job }); }
    if (r.status === "audio_limit") { setLeftSec(r.leftSec); return message({ status: "audio_limit", leftSec: r.leftSec, durationSec: clip.durationSec }); }
    if (r.status !== "started") return message({ status: r.status, quota: r.quota });
    // A recording made here uploads every part now; a file only its first two, the rest go up just in time (LR-11).
    const count = source.secs.length;
    longRun.current = { jobId: r.job.id, source, file, uploadCount: file ? Math.min(count, FILE_PARTS_WAITING) : count, cancelled: false };
    await uploadFrom(0);
  }

  /** Uploads the parts from `from` on (Try again carries on where it stopped, 6.5), then writing out starts. */
  async function uploadFrom(from: number) {
    const run = longRun.current;
    if (!run) return;
    const count = run.source.secs.length;
    for (let i = from; i < run.uploadCount; i++) {
      setPhase({ kind: "uploading", index: i, count });
      setLive(`Uploading part ${i + 1} of ${count}`);
      let blob: Blob | null = null;
      try { blob = await run.source.get(i); } catch { blob = null; }
      const ok = !!blob && (await uploadPart(supabase, run.jobId, i, blob, run.source.ext, () => run.cancelled));
      if (run.cancelled) return;
      if (!ok) { play("boop"); setPhase({ kind: "upload_failed", index: i }); return; }
    }
    const fin = await finishRecordingUpload({ jobId: run.jobId }).catch(() => null);
    if (run.cancelled) return;
    if (!fin || !fin.ok) { play("boop"); setPhase({ kind: "upload_failed", index: Math.max(0, run.uploadCount - 1) }); return; }
    abort.current = null;
    jobs?.drive(fin.job, run.file ? run.source : undefined);
    setRunningJob(fin.job);
    setPhase({ kind: "writing", jobId: run.jobId });
    router.refresh();
  }

  /** Cancel / Stop while preparing or uploading: nothing saved, parts deleted, the go given back. */
  async function cancelLong() {
    // The confirm closes first, so nothing invisible keeps the page inert while the cancel goes (QA LR-9).
    setConfirm(null);
    abort.current?.abort();
    const run = longRun.current;
    longRun.current = null;
    if (run) { run.cancelled = true; await cancelRecordingJob({ jobId: run.jobId }).catch(() => null); }
    reset();
  }

  const close = () => {
    if (phase.kind === "recording") {
      // A long recording isn't thrown away without asking (6.2).
      if (seconds() > RECORDING_MAX_SEC) { setConfirm("discard"); return; }
      stopRecording("discard");
    }
    if (phase.kind === "preparing" || phase.kind === "uploading") { setConfirm("upload"); return; }
    // Closing on an upload that failed gives its go back straight away, so it can't block the next one (QA LR-7).
    if ((phase.kind === "upload_failed" || phase.kind === "error") && longRun.current) { onClose(); void cancelLong(); return; }
    onClose();
    if (phase.kind !== "making" && phase.kind !== "writing") reset();
    if (phase.kind === "writing") { setPhase({ kind: "choose" }); longRun.current = null; }
  };

  const chip = quota && <QuotaChip quota={quota} />;
  const noGoes = quota?.left === 0;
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
          <button type="button" aria-pressed={tab === "record"} disabled={!recordable} onClick={() => { play("click"); setTab("record"); setFileErr(null); setPhoneRefused(false); }}>Record now</button>
          <button type="button" aria-pressed={tab === "upload"} onClick={() => { play("click"); setTab("upload"); setFileErr(null); }}>Upload audio</button>
        </div>
        {leftSec !== null && <p className="hint" data-testid="listening-left">{listeningLeftText(leftSec)}</p>}
        {tab === "record" ? (
          <div className="flex flex-col items-center gap-2 py-2 text-center">
            <Button variant="primary" onClick={() => void startRecording()} disabled={noGoes || outOfListening} data-testid="start-recording">
              <span aria-hidden="true">● </span>Start recording
            </Button>
            <p className="hint">{runningJob ? "Up to 10 minutes. Your long recording is still being written out." : "Up to 2 hours. Your browser will ask to use the microphone."}</p>
          </div>
        ) : (
          <div className="flex flex-col items-start gap-2">
            <input ref={fileRef} id={`${uid}-file`} type="file" accept={AUDIO_ACCEPT} className="sr-only" data-testid="audio-input"
              onChange={(e) => void pickFile(e.target.files?.[0])} />
            <Button variant="primary" onClick={() => fileRef.current?.click()} disabled={noGoes || outOfListening}>Choose an audio file</Button>
            <p className="hint">MP3, M4A, WAV, WebM, OGG or FLAC, up to 2 hours.</p>
            <p className="hint">On a phone, files over 10 minutes need to be MP3 or WAV.</p>
            {!recordable && <p className="hint">Recording isn&apos;t available in this browser. Upload a file instead.</p>}
          </div>
        )}
        {fileErr && <p role="alert" className="error-text">{fileErr}</p>}
        {phoneRefused && (
          <div className="flex flex-wrap gap-2">
            {recordable && <Button onClick={() => { setTab("record"); setFileErr(null); setPhoneRefused(false); }}>Record now</Button>}
            <Button onClick={() => { setFileErr(null); setPhoneRefused(false); fileRef.current?.click(); }}>Choose another file</Button>
          </div>
        )}
        {noGoes && <p className="hint">You&apos;ve made {quota.limit} notes from recordings today. More tomorrow.</p>}
        <div className="flex justify-end"><Button variant="ghost" onClick={close}>Close</Button></div>
      </div>
    );
  } else if (phase.kind === "recording") {
    const lim = limit.current.sec;
    const s = Math.min(lim, elapsed);
    const hint = recordHint({ elapsedSec: s, limitSec: lim, longRunning: limit.current.why === "short", maxSec: RECORDING_LONG_MAX_SEC });
    // Fixed sizes everywhere (the clock's width, the hint's height): nothing moves as the clock ticks.
    body = (
      <div className="flex flex-col items-center gap-3 py-2 text-center" data-testid="recording">
        <p className="rec-clock flex h-8 items-center justify-center gap-2 whitespace-nowrap text-xl font-bold tabular-nums" aria-hidden="true">
          <span className={`inline-block h-3 w-3 shrink-0 rounded-full bg-[var(--danger)] ${phase.paused ? "" : "rec-pulse"}`} />
          <span className="inline-block w-[15ch] text-left">{phase.paused ? "PAUSED" : "REC"} {clockText(s)}</span>
        </p>
        <p className={`hint flex min-h-[3em] items-start justify-center ${hint.danger ? "text-[var(--danger)]" : ""}`} data-testid="record-hint">{hint.text}</p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button onClick={togglePause} className="min-w-[7.5rem]">{phase.paused ? "Resume" : "Pause"}</Button>
          <Button variant="primary" sound="pop" onClick={() => stopRecording()} data-testid="stop-recording" className="min-w-[7.5rem]">Stop</Button>
        </div>
      </div>
    );
  } else if (phase.kind === "ready") {
    const clip = phase.clip;
    const long = clip.kind !== "single";
    const tooLong = long && leftSec !== null && clip.durationSec > leftSec + 0.99;
    const blocked = noGoes || (long && (!!runningJob || tooLong));
    const why = noGoes ? null : long && runningJob ? jobRunningText(runningJob) : tooLong ? tooLongToday(clip.durationSec, leftSec ?? 0) : null;
    const heading = clip.kind === "parts" ? `${clockText(clip.durationSec)} recorded · ${clip.parts.length} parts`
      : clip.kind === "file" ? `${clip.file.name} · ${clockText(clip.durationSec)}`
      : `${clip.recorded ? "Your recording" : "Your file"} · ${clockText(clip.durationSec)}`;
    body = (
      <form className="flex flex-col gap-4" noValidate onSubmit={(e) => { e.preventDefault(); make(clip); }}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 break-words font-bold">{heading}</p>
          {chip}
        </div>
        {note && <p className="hint">{note}</p>}
        {clip.kind === "single" && <audio controls src={clip.url} className="w-full" preload="metadata" aria-label="Listen back to the recording" />}
        <div className="flex flex-col gap-1">
          <label htmlFor={`${uid}-name`} className="label">Name</label>
          <input id={`${uid}-name`} className="input" value={name} maxLength={80} aria-invalid={!!nameErr} aria-describedby={nameErr ? `${uid}-name-err` : undefined}
            onChange={(e) => setName(e.target.value)} />
          {nameErr && <p id={`${uid}-name-err`} role="alert" className="error-text">{nameErr}</p>}
          <p className="hint">The note will be called &ldquo;Recording: {name.trim() || "…"}&rdquo;.</p>
        </div>
        {long && <p className="hint">Long recordings take about as long as the recording itself to write out, because StudyNest uses free listening time. Your note is saved straight away and fills in as we go.</p>}
        <div className="flex flex-wrap justify-between gap-2">
          <Button variant="ghost" onClick={reset}>{clip.recorded ? "Record again" : "Choose another file"}</Button>
          <Button variant="primary" type="submit" disabled={blocked} data-testid="make-recording-note" aria-describedby={why ? `${uid}-why` : undefined}>Make notes</Button>
        </div>
        {why && <p id={`${uid}-why`} className="hint">{why}</p>}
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
          {phase.step !== "upload" && <Button variant="ghost" onClick={() => abort.current?.abort()}>Cancel</Button>}
          <Button variant="ghost" onClick={close}>Close</Button>
        </div>
      </div>
    );
  } else if (phase.kind === "preparing" || phase.kind === "uploading") {
    const line = phase.kind === "preparing" ? `Preparing your recording… ${phase.pct}%` : `Uploading part ${phase.index + 1} of ${phase.count}`;
    body = (
      <div className="flex flex-col gap-3" aria-busy="true" data-testid="long-making">
        <p className="chip chip-busy w-fit">{line}</p>
        {phase.kind === "preparing"
          ? <Progress value={phase.pct} max={100} text={`${phase.pct}% prepared`} label="Preparing" />
          : <Progress value={phase.index} max={phase.count} text={partsText(phase.index, phase.count).replace("parts", "parts uploaded")} label="Uploading" />}
        <p className="hint">Keep this tab open until it&apos;s uploaded.</p>
        <div className="flex justify-end"><Button variant="ghost" onClick={() => setConfirm("upload")}>Cancel</Button></div>
      </div>
    );
  } else if (phase.kind === "upload_failed") {
    body = (
      <div className="flex flex-col gap-3">
        <p role="alert" className="error-text">We couldn&apos;t upload part {phase.index + 1}. Check your connection and try again.</p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={() => void cancelLong()}>Cancel</Button>
          <Button variant="primary" onClick={() => void uploadFrom(phase.index)}>Try again</Button>
        </div>
      </div>
    );
  } else if (phase.kind === "writing") {
    body = <WritingStep jobId={phase.jobId} onKeepWorking={() => { onClose(); setPhase({ kind: "choose" }); longRun.current = null; }} />;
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
  } else if (phase.kind === "made_long") {
    const r = phase.result;
    title = "🎉 Your note is ready";
    body = (
      <div className="flex flex-col gap-3" data-testid="recording-made">
        <p><strong>Recording: {r.title}</strong></p>
        <p>{clockText(r.durationSec)} of audio · {r.words.toLocaleString("en-GB")} {r.words === 1 ? "word" : "words"}{r.summary ? ` · summary + ${r.points} key ${r.points === 1 ? "point" : "points"}` : ""}</p>
        {!r.summary && <p className="hint">We saved what was said, but couldn&apos;t write the summary this time.</p>}
        <p className="hint">We may have misheard some words, so give it a quick read.</p>
        {chip}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={close}>Close</Button>
          <Link href={`/subjects/${r.subjectId}/notes/${r.noteId}`} className="btn btn-primary" onClick={() => { play("click"); onClose(); reset(); }}>Open note</Link>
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
          {phase.result.status === "prepare_failed" && <Button variant="primary" onClick={() => { reset(); setTab("upload"); }}>Choose another file</Button>}
          {m.retry && clip && <Button variant="primary" onClick={() => setPhase({ kind: "ready", clip })}>Try again</Button>}
        </div>
      </div>
    );
  } else if (phase.kind === "error") {
    body = (
      <>
        <p role="alert" className="error-text">{phase.text}</p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={close}>Close</Button>
          {phase.clip
            ? <Button variant="primary" onClick={() => { const clip = phase.clip!; longRun.current = null; setPhase({ kind: "ready", clip }); }}>Try again</Button>
            : <Button onClick={reset}>Start again</Button>}
        </div>
      </>
    );
  }

  const recSec = Math.round(elapsed / 60);
  return (
    <>
      <dialog ref={ref} className="sheet" aria-labelledby={`${uid}-title`} onClose={() => { if (open) close(); }} onCancel={(e) => { e.preventDefault(); close(); }}>
        <div className="flex max-h-[85dvh] flex-col gap-4 overflow-y-auto p-5 sm:p-6">
          <h2 id={`${uid}-title`} ref={titleRef} tabIndex={-1} className="font-display text-2xl outline-none">{title}</h2>
          {body}
          <p className="sr-only" aria-live="assertive">{announce}</p>
          <p className="sr-only" aria-live="polite">{phase.kind === "writing" ? jobs?.announce ?? "" : live}</p>
        </div>
        <Dialog open={confirm === "discard"} onClose={() => setConfirm(null)} title={`Throw away this ${recSec}-minute recording?`}>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="primary" onClick={() => setConfirm(null)}>Keep recording</Button>
            <Button variant="danger" sound="tear" onClick={() => { setConfirm(null); stopRecording("discard"); onClose(); reset(); }}>Throw away</Button>
          </div>
        </Dialog>
        <Dialog open={confirm === "upload"} onClose={() => setConfirm(null)} title="Stop uploading?">
          <p>Your recording isn&apos;t saved yet.</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="primary" onClick={() => setConfirm(null)}>Keep uploading</Button>
            <Button variant="danger" sound="tear" onClick={() => { void cancelLong(); onClose(); }}>Stop</Button>
          </div>
        </Dialog>
      </dialog>
      {toast.node}
    </>
  );
}

/** Writing out (6.5 step 3), live from the app shell's driver. */
function WritingStep({ jobId, onKeepWorking }: { jobId: string; onKeepWorking: () => void }) {
  const jobs = useRecordingJob();
  const { play } = useSound();
  const job = jobs?.job && jobs.job.id === jobId ? jobs.job : null;
  if (!job) {
    return (
      <div className="flex flex-col gap-3" aria-busy="true">
        <div className="skeleton h-4" /><div className="skeleton h-4 w-2/3" />
      </div>
    );
  }
  const mode = jobMode(job, !!jobs?.driving, jobs?.driverId ?? "");
  const line = mode === "summary" ? "Writing the summary…"
    : job.waitReason === "allowance" && job.waitSec ? "StudyNest's free listening time is used up for today. We'll carry on tomorrow when you open StudyNest. What's written so far is in your note."
    : mode === "waiting" ? waitText(job.waitSec)
    : `Writing out: ${partsText(job.partsDone, job.partCount)}`;
  const value = mode === "summary" ? job.partCount : job.partsDone;
  return (
    <div className="flex flex-col gap-3" data-testid="writing-out">
      <p className="chip chip-busy w-fit max-w-full whitespace-normal" data-testid="writing-line">{line}</p>
      <Progress value={value} max={job.partCount} text={`${value} of ${job.partCount} parts`} label="Writing out" />
      {mode !== "summary" && (
        <p className="hint">Long recordings take about as long as the recording itself, because StudyNest uses free listening time. {etaText(job.leftSec)}</p>
      )}
      <p className="hint">Your note is saved and fills in as we go.</p>
      <div className="flex flex-col gap-2 sm:flex-row-reverse sm:justify-between">
        <Button variant="primary" onClick={onKeepWorking}>Keep working</Button>
        {job.noteId && <Link href={`/subjects/${job.subjectId}/notes/${job.noteId}`} className="btn" onClick={() => { play("click"); onKeepWorking(); }}>Open note</Link>}
      </div>
    </div>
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
  if (!host) return null;
  return (
    <Button onClick={host} aria-label="Make a note from a recording" data-testid="from-recording">
      <span aria-hidden="true">🎙 </span>From a recording
    </Button>
  );
}
