"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { FILE_PARTS_WAITING } from "@/lib/limits/ai";
import { partsText, type JobMode } from "@/lib/recording/long";
import { recordingState, stopRecordingJob } from "@/server/actions/recording";
import type { PartResult, RecordingJobView } from "@/server/recording-job";
import { useSound } from "../sound-provider";
import { useActionToast } from "../ui/action-toast";
import type { PartSource } from "./prepare";
import { uploadPart, type SupabasePublic } from "./upload-part";

// Long recordings (recording-notes.md 6.5): the driver lives in the app shell, not the dialog, so
// writing out carries on while any StudyNest page is open in this tab. It asks /api/recording/part
// for one part at a time, waits out Groq's busy answers, and hands the live state to the dialog, the
// header pill, the job strip and the note's status line.
//
// An uploaded file's parts go up just in time from this tab (at most 2 waiting in Storage, QA LR-11):
// the driver keeps the prepared file and uploads the next part before asking for one. After a reload
// (or on another device) the file is gone from memory, so Continue asks for the same file again.
//
// Each page load has its own random id (QA LR-3: a duplicated tab copies sessionStorage, so a kept
// id would let two tabs drive at once). sessionStorage keeps only the job this tab was writing out
// and the id it used, so a reload can carry on where it was.

export type DoneInfo = Extract<PartResult, { status: "done" }>;
type Ctx = {
  /** The student's long recording as last seen (null when there isn't one). */
  job: RecordingJobView | null;
  /** This tab is writing it out. */
  driving: boolean;
  driverId: string;
  /** When the state couldn't be checked (6.7 error). */
  error: boolean;
  /** The last job this tab finished. */
  done: DoneInfo | null;
  /** Polite announcements for part and state changes (6.13). */
  announce: string;
  refresh: () => Promise<void>;
  /** Starts (or, with Continue, picks up) writing out in this tab; an uploaded file's parts come with `source`. */
  drive: (job: RecordingJobView, source?: PartSource) => void;
  stop: (jobId: string) => Promise<boolean>;
  /** A page rendered with a job this tab hadn't seen yet (started in another tab, QA LR-10). */
  adopt: (job: RecordingJobView) => void;
  /** An uploaded file's job can't carry on here without the file being chosen again. */
  needsFile: (job: RecordingJobView) => boolean;
  /** Whether this tab has seen the job end (so a page rendered with it shows an ordinary note). */
  isEnded: (jobId: string) => boolean;
  /** Upload trouble while topping up a file's parts (shown on the strip and status line). */
  uploadTrouble: boolean;
  setDialogOpen: (open: boolean) => void;
  dialogOpen: boolean;
};

const JobContext = createContext<Ctx | null>(null);
const STORE_KEY = "studynest-recording-driver";
const POLL_MS = 15_000;

function session(): Storage | null {
  try { return typeof window === "undefined" ? null : window.sessionStorage; } catch { return null; }
}

export function RecordingJobProvider({ initialJob, supabase = null, children }: { initialJob: RecordingJobView | null; supabase?: SupabasePublic; children: React.ReactNode }) {
  const [job, setJob] = useState<RecordingJobView | null>(initialJob);
  const [drivingId, setDrivingId] = useState<string | null>(null);
  const [driverId, setDriverId] = useState("");
  const [error, setError] = useState(false);
  const [done, setDone] = useState<DoneInfo | null>(null);
  const [announce, setAnnounce] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [fileNeeded, setFileNeeded] = useState<string | null>(null);
  const [uploadTrouble, setUploadTrouble] = useState(false);
  const dialogOpenRef = useRef(false);
  const previousId = useRef<string | undefined>(undefined);
  const sources = useRef(new Map<string, PartSource>());
  /** Jobs this tab saw end: a page rendered just before doesn't bring them back. */
  const ended = useRef(new Set<string>());
  const jobRef = useRef(job);
  const { play } = useSound();
  const toast = useActionToast();
  const router = useRouter();
  const supabaseRef = useRef(supabase);

  useEffect(() => { dialogOpenRef.current = dialogOpen; }, [dialogOpen]);
  useEffect(() => { jobRef.current = job; }, [job]);
  useEffect(() => { supabaseRef.current = supabase; }, [supabase]);

  // This page load's id, and a reload carrying on with the job it was writing out.
  useEffect(() => {
    const s = session();
    previousId.current = s?.getItem(`${STORE_KEY}-tab`) ?? undefined;
    const id = crypto.randomUUID();
    s?.setItem(`${STORE_KEY}-tab`, id);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDriverId(id);
    const saved = s?.getItem(STORE_KEY);
    if (saved && initialJob && saved === initialJob.id) setDrivingId(initialJob.id);
    else if (saved) s?.removeItem(STORE_KEY);
    // Only on the first load: later props are synced below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const endJob = useCallback((id: string) => {
    ended.current.add(id);
    sources.current.delete(id);
  }, []);

  const adopt = useCallback((j: RecordingJobView) => {
    if (ended.current.has(j.id)) return;
    setJob((cur) => (cur?.id === j.id ? cur : j));
  }, []);

  // The layout re-rendered (router.refresh) with a job this tab hadn't seen (QA LR-10).
  useEffect(() => {
    if (initialJob) adopt(initialJob);
  }, [initialJob, adopt]);

  const refresh = useCallback(async () => {
    try {
      const s = await recordingState();
      if (s.job && ended.current.has(s.job.id)) return;
      // The job this tab knew has ended elsewhere: pages rendered with it shouldn't bring it back.
      const known = jobRef.current;
      if (known && known.id !== s.job?.id) ended.current.add(known.id);
      setJob(s.job);
      setError(false);
    } catch {
      setError(true);
    }
  }, []);

  // Other tabs and devices: progress only, checked now and then while a job exists (6.1), and when
  // the tab comes back into view (a job may have started elsewhere meanwhile).
  useEffect(() => {
    if (drivingId || !job) return;
    const t = setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, POLL_MS);
    return () => clearInterval(t);
  }, [drivingId, job, refresh]);
  useEffect(() => {
    if (drivingId) return;
    const onShow = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("focus", onShow);
    return () => { document.removeEventListener("visibilitychange", onShow); window.removeEventListener("focus", onShow); };
  }, [drivingId, refresh]);

  const drive = useCallback((j: RecordingJobView, source?: PartSource) => {
    if (source) sources.current.set(j.id, source);
    ended.current.delete(j.id);
    setFileNeeded(null);
    setUploadTrouble(false);
    setJob(j);
    setDone(null);
    session()?.setItem(STORE_KEY, j.id);
    setDrivingId(j.id);
  }, []);

  const release = useCallback(() => {
    session()?.removeItem(STORE_KEY);
    setDrivingId(null);
  }, []);

  // Stable handles for the driver loop: it must not restart (and cut off a part mid-request) on every render.
  const showToast = toast.show;
  const playRef = useRef(play);
  useEffect(() => { playRef.current = play; }, [play]);

  // The driver: one part at a time while this tab holds the job.
  useEffect(() => {
    if (!drivingId || !driverId) return;
    const ctrl = new AbortController();
    let lastDone = -1;
    let cur: RecordingJobView | null = jobRef.current?.id === drivingId ? jobRef.current : null;
    const wait = (ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms); ctrl.signal.addEventListener("abort", () => { clearTimeout(t); r(); }, { once: true }); });
    /** An uploaded file's next parts, just in time: at most 2 waiting in Storage. False when an upload failed. */
    const topUp = async (): Promise<boolean> => {
      const src = sources.current.get(drivingId);
      if (!src || !cur || cur.source !== "file" || cur.status === "summary") return true;
      while (!ctrl.signal.aborted && cur.partsUploaded < Math.min(cur.partCount, cur.partsDone + FILE_PARTS_WAITING)) {
        const i: number = cur.partsUploaded;
        let blob: Blob;
        try { blob = await src.get(i); } catch { return false; }
        if (!(await uploadPart(supabaseRef.current, drivingId, i, blob, src.ext, () => ctrl.signal.aborted))) return false;
        cur = { ...cur, partsUploaded: i + 1 };
        setJob(cur);
      }
      return true;
    };
    void (async () => {
      let failures = 0;
      while (!ctrl.signal.aborted) {
        if (!(await topUp())) {
          if (ctrl.signal.aborted) return;
          setUploadTrouble(true);
          failures++;
          await wait(Math.min(60_000, 5_000 * failures));
          continue;
        }
        setUploadTrouble(false);
        let res: { ok: true; result: PartResult } | { ok: false; error: string } | null = null;
        try {
          const r = await fetch("/api/recording/part", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ jobId: drivingId, driver: driverId, ...(previousId.current ? { previous: previousId.current } : {}) }),
            signal: ctrl.signal,
          });
          res = await r.json().catch(() => null);
        } catch {
          if (ctrl.signal.aborted) return;
        }
        if (ctrl.signal.aborted) return;
        if (!res || !res.ok) {
          // A dropped connection or a server hiccup: try again shortly, a bit slower each time.
          failures++;
          await wait(Math.min(60_000, 5_000 * failures));
          continue;
        }
        failures = 0;
        const r = res.result;
        if (r.status === "progress" || r.status === "waiting") {
          cur = r.job;
          setJob(r.job);
          if (r.status === "progress" && r.job.partsDone !== lastDone) {
            if (lastDone >= 0 && r.job.partsDone > lastDone) {
              setAnnounce(r.job.status === "summary" ? "Writing the summary" : `Part ${r.job.partsDone} of ${r.job.partCount} written out`);
            }
            lastDone = r.job.partsDone;
          }
          if (r.status === "waiting") {
            const min = Math.max(1, Math.ceil((r.job.waitSec ?? 60) / 60));
            setAnnounce(r.job.waitReason === "allowance" ? "StudyNest's free listening time is used up for today" : `Waiting for free listening time, about ${min} ${min === 1 ? "minute" : "minutes"}`);
            // Checked again at least every minute (the hint counts down); tomorrow's wait every 10 minutes
            // (the server still counts this tab as driving for 11, QA LR-16).
            await wait(Math.min((r.job.waitSec ?? 60) * 1000, r.job.waitReason === "allowance" ? 600_000 : 60_000));
          }
          continue;
        }
        if (r.status === "need_part") {
          cur = r.job;
          setJob(r.job);
          if (sources.current.has(drivingId)) continue; // topUp uploads it
          // The file isn't in this tab any more (a reload, another device): ask for it again.
          setFileNeeded(drivingId);
          release();
          return;
        }
        if (r.status === "other_tab") { setJob(r.job); release(); return; }
        if (r.status === "done") {
          endJob(drivingId);
          release();
          setJob(null);
          setDone(r);
          setAnnounce("Your note is ready");
          playRef.current("pop");
          if (!dialogOpenRef.current) showToast(`Your note from ${r.title} is ready`, { label: "Open note", href: `/subjects/${r.subjectId}/notes/${r.noteId}` });
          router.refresh();
          return;
        }
        // Stopped, gone, or AI not set up: nothing more to do here.
        endJob(drivingId);
        release();
        setJob(null);
        router.refresh();
        return;
      }
    })();
    return () => ctrl.abort();
  }, [drivingId, driverId, release, showToast, router, endJob]);

  const stop = useCallback(async (jobId: string) => {
    const res = await stopRecordingJob({ jobId }).catch(() => null);
    if (!res?.ok) return false;
    endJob(jobId);
    if (drivingId === jobId) release();
    setJob(null);
    router.refresh();
    return true;
  }, [drivingId, release, router, endJob]);

  const needsFile = useCallback((j: RecordingJobView) => {
    if (j.source !== "file" || sources.current.has(j.id) || j.partsUploaded >= j.partCount) return false;
    return fileNeeded === j.id || j.partsUploaded <= j.partsDone;
  }, [fileNeeded]);

  const isEnded = useCallback((id: string) => ended.current.has(id), []);

  const value = useMemo<Ctx>(() => ({
    job, driving: !!drivingId && job?.id === drivingId, driverId, error, done, announce, refresh, drive, stop, adopt, needsFile, isEnded, uploadTrouble, setDialogOpen, dialogOpen,
  }), [job, drivingId, driverId, error, done, announce, refresh, drive, stop, adopt, needsFile, isEnded, uploadTrouble, dialogOpen]);

  return (
    <JobContext.Provider value={value}>
      {children}
      {toast.node}
    </JobContext.Provider>
  );
}

export function useRecordingJob(): Ctx | null {
  return useContext(JobContext);
}

/** How a job stands from this tab's point of view (6.7 table). */
export function jobMode(job: RecordingJobView, driving: boolean, driverId: string, needsFile = false): JobMode {
  if (job.status === "summary" && (driving || job.driver)) return "summary";
  if (driving && job.waitSec) return "waiting";
  if (driving) return "here";
  if (job.driver && job.driver !== driverId) return job.waitSec ? "waiting" : "elsewhere";
  return needsFile ? "needs_file" : "paused";
}

/**
 * Header pill (6.5): while a job runs in this tab and the dialog is closed, a small chip with the
 * parts done, linking to the note. On a phone (under 640 px) it shrinks to "3/8" (or an hourglass
 * while waiting) so it never pushes the header past the screen edge (QA LR-2), with room to spare
 * for wider fonts and emoji on other systems.
 */
export function RecordingPill() {
  const ctx = useRecordingJob();
  const { play } = useSound();
  if (!ctx || !ctx.job || !ctx.driving || ctx.dialogOpen || !ctx.job.noteId) return null;
  const j = ctx.job;
  const waiting = !!j.waitSec;
  const label = waiting ? `Writing out ${j.name}, waiting for free listening time` : `Writing out ${j.name}, ${partsText(j.partsDone, j.partCount)}`;
  return (
    <Link href={`/subjects/${j.subjectId}/notes/${j.noteId}`} className="chip chip-busy min-h-11 min-w-11 justify-center shrink-0 whitespace-nowrap px-2 sm:px-3" aria-label={label} data-testid="recording-pill" onClick={() => play("click")}>
      <span aria-hidden="true" className="hidden sm:inline">🎙 </span>
      <span aria-hidden="true" className="hidden sm:inline">{waiting ? "Waiting" : `${j.partsDone} of ${j.partCount}`}</span>
      <span aria-hidden="true" className="sm:hidden">{waiting ? "⏳" : `${j.partsDone}/${j.partCount}`}</span>
    </Link>
  );
}
