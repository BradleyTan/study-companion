"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { partsText } from "@/lib/recording/long";
import { recordingState, stopRecordingJob } from "@/server/actions/recording";
import type { PartResult, RecordingJobView } from "@/server/recording-job";
import { useSound } from "../sound-provider";
import { useActionToast } from "../ui/action-toast";

// Long recordings (recording-notes.md 6.5): the driver lives in the app shell, not the dialog, so
// writing out carries on while any StudyNest page is open in this tab. It asks /api/recording/part
// for one part at a time, waits out Groq's busy answers, and hands the live state to the dialog, the
// header pill, the job strip and the note's status line. The job and this tab's random id are kept
// in sessionStorage, so a reload carries on where it was.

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
  /** Starts (or, with Continue, picks up) writing out in this tab. */
  drive: (job: RecordingJobView) => void;
  stop: (jobId: string) => Promise<boolean>;
  setDialogOpen: (open: boolean) => void;
  dialogOpen: boolean;
};

const JobContext = createContext<Ctx | null>(null);
const STORE_KEY = "studynest-recording-driver";
const POLL_MS = 15_000;

function session(): Storage | null {
  try { return typeof window === "undefined" ? null : window.sessionStorage; } catch { return null; }
}

function tabId(): string {
  const s = session();
  const saved = s?.getItem(`${STORE_KEY}-tab`);
  if (saved) return saved;
  const id = crypto.randomUUID();
  s?.setItem(`${STORE_KEY}-tab`, id);
  return id;
}

export function RecordingJobProvider({ initialJob, children }: { initialJob: RecordingJobView | null; children: React.ReactNode }) {
  const [job, setJob] = useState<RecordingJobView | null>(initialJob);
  const [drivingId, setDrivingId] = useState<string | null>(null);
  const [driverId, setDriverId] = useState("");
  const [error, setError] = useState(false);
  const [done, setDone] = useState<DoneInfo | null>(null);
  const [announce, setAnnounce] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const dialogOpenRef = useRef(false);
  const { play } = useSound();
  const toast = useActionToast();
  const router = useRouter();

  useEffect(() => { dialogOpenRef.current = dialogOpen; }, [dialogOpen]);

  // This tab's id, and a reload carrying on with the job it was writing out.
  useEffect(() => {
    const id = tabId();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDriverId(id);
    const saved = session()?.getItem(STORE_KEY);
    if (saved && initialJob && saved === initialJob.id) setDrivingId(initialJob.id);
    else if (saved) session()?.removeItem(STORE_KEY);
  }, [initialJob]);

  const refresh = useCallback(async () => {
    try {
      const s = await recordingState();
      setJob(s.job);
      setError(false);
    } catch {
      setError(true);
    }
  }, []);

  // Other tabs and devices: progress only, checked now and then while a job exists (6.1).
  useEffect(() => {
    if (drivingId || !job) return;
    const t = setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, POLL_MS);
    return () => clearInterval(t);
  }, [drivingId, job, refresh]);

  const drive = useCallback((j: RecordingJobView) => {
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
    const wait = (ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms); ctrl.signal.addEventListener("abort", () => { clearTimeout(t); r(); }, { once: true }); });
    void (async () => {
      let failures = 0;
      while (!ctrl.signal.aborted) {
        let res: { ok: true; result: PartResult } | { ok: false; error: string } | null = null;
        try {
          const r = await fetch("/api/recording/part", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ jobId: drivingId, driver: driverId }),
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
            // Checked again at least every minute (the hint counts down); tomorrow's wait every 10 minutes.
            await wait(Math.min((r.job.waitSec ?? 60) * 1000, r.job.waitReason === "allowance" ? 600_000 : 60_000));
          }
          continue;
        }
        if (r.status === "other_tab") { setJob(r.job); release(); return; }
        if (r.status === "done") {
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
        release();
        setJob(null);
        router.refresh();
        return;
      }
    })();
    return () => ctrl.abort();
  }, [drivingId, driverId, release, showToast, router]);

  const stop = useCallback(async (jobId: string) => {
    const res = await stopRecordingJob({ jobId }).catch(() => null);
    if (!res?.ok) return false;
    if (drivingId === jobId) release();
    setJob(null);
    router.refresh();
    return true;
  }, [drivingId, release, router]);

  const value = useMemo<Ctx>(() => ({
    job, driving: !!drivingId && job?.id === drivingId, driverId, error, done, announce, refresh, drive, stop, setDialogOpen, dialogOpen,
  }), [job, drivingId, driverId, error, done, announce, refresh, drive, stop, dialogOpen]);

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
export function jobMode(job: RecordingJobView, driving: boolean, driverId: string): "summary" | "waiting" | "here" | "elsewhere" | "paused" {
  if (job.status === "summary" && (driving || job.driver)) return "summary";
  if (driving && job.waitSec) return "waiting";
  if (driving) return "here";
  if (job.driver && job.driver !== driverId) return job.waitSec ? "waiting" : "elsewhere";
  return "paused";
}

/**
 * Header pill (6.5): while a job runs in this tab and the dialog is closed, a small chip with the
 * parts done, linking to the note.
 */
export function RecordingPill() {
  const ctx = useRecordingJob();
  const { play } = useSound();
  if (!ctx || !ctx.job || !ctx.driving || ctx.dialogOpen || !ctx.job.noteId) return null;
  const j = ctx.job;
  const waiting = !!j.waitSec;
  const label = waiting ? `Writing out ${j.name}, waiting for free listening time` : `Writing out ${j.name}, ${partsText(j.partsDone, j.partCount)}`;
  return (
    <Link href={`/subjects/${j.subjectId}/notes/${j.noteId}`} className="chip chip-busy min-h-11 shrink-0 whitespace-nowrap" aria-label={label} data-testid="recording-pill" onClick={() => play("click")}>
      <span aria-hidden="true" className="hidden min-[400px]:inline">🎙 </span>
      <span aria-hidden="true">{waiting ? "Waiting" : `${j.partsDone} of ${j.partCount}`}</span>
    </Link>
  );
}
