// Long recordings (recording-notes.md section 6): the words the screens use for time, and the note
// as it fills in part by part. Pure: shared by the browser and the server.
import { clockText } from "./audio";
import { bullets, heading, introBase, para, recordingNoteTitle, type Block, type RecordingSummary } from "./doc";

// ---- Time in words -------------------------------------------------------------------------------

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** "40 minutes", "2 hours", "1 h 20 min" (whole minutes, rounded down). */
export function spanText(sec: number): string {
  const m = Math.max(0, Math.floor(sec / 60));
  if (m < 60) return plural(m, "minute");
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h} h ${r} min` : plural(h, "hour");
}

/** The hint under the tabs (6.9): "1 h 20 min of listening left today." */
export function listeningLeftText(leftSec: number): string {
  return leftSec < 60 ? "You've used today's 2 hours of listening. More tomorrow." : `${spanText(leftSec)} of listening left today.`;
}

/** "About 50 min to go", "About 1 h 10 min to go", "Almost done." (6.5): rounded up to 5 minutes, never seconds. */
export function etaText(secLeft: number): string {
  if (secLeft < 300) return "Almost done.";
  const m = Math.ceil(secLeft / 300) * 5;
  if (m < 60) return `About ${m} min to go`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `About ${h} h ${r} min to go` : `About ${h} h to go`;
}

/** Whole minutes to wait, at least 1. */
export const waitMinutes = (sec: number | null | undefined) => Math.max(1, Math.ceil((sec ?? 60) / 60));

/** "Waiting for free listening time, carrying on in about 4 min" (6.5). */
export const waitText = (sec: number | null | undefined) => `Waiting for free listening time, carrying on in about ${waitMinutes(sec)} min`;

/** "3 of 8 parts". */
export const partsText = (done: number, total: number) => `${done} of ${total} parts`;

/** What a recording in the app may last: 2 hours, less what's left today, 10 minutes while a long one runs (6.2). */
export function recordLimitSec(o: { leftSec: number; longRunning: boolean; maxSec: number; shortSec: number }): number {
  const cap = o.longRunning ? o.shortSec : o.maxSec;
  return Math.max(0, Math.min(cap, Math.floor(o.leftSec)));
}

/** The hint under the recording clock (6.2). */
export function recordHint(o: { elapsedSec: number; limitSec: number; longRunning: boolean; maxSec: number }): { text: string; danger: boolean } {
  if (o.longRunning) return { text: "Up to 10 minutes. Your long recording is still being written out.", danger: false };
  const left = o.limitSec - o.elapsedSec;
  if (o.limitSec < o.maxSec) {
    if (left <= 300 && o.limitSec > 300) return { text: `${plural(Math.max(1, Math.ceil(left / 60)), "minute")} left`, danger: true };
    return { text: `Up to ${spanText(o.limitSec)} today`, danger: false };
  }
  if (left <= 300) return { text: "5 minutes left", danger: true };
  if (o.elapsedSec >= 3600) return { text: `Up to 2 hours · ${Math.floor(left / 60)} min left`, danger: false };
  return { text: "Up to 2 hours", danger: false };
}

/** "We stopped at 2 hours." / "We stopped at 40 minutes, the rest of today's listening time." / "We stopped at 10 minutes." */
export function stoppedAtText(limitSec: number, why: "max" | "today" | "short"): string {
  if (why === "today") return `We stopped at ${spanText(limitSec)}, the rest of today's listening time.`;
  return `We stopped at ${spanText(limitSec)}.`;
}

/** "Recording stopped, 1 hour 12 minutes" for screen readers (hours and minutes past an hour). */
export function spokenSpan(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (!h) return m ? (r ? `${plural(m, "minute")} ${plural(r, "second")}` : plural(m, "minute")) : plural(r, "second");
  return m ? `${plural(h, "hour")} ${plural(m, "minute")}` : plural(h, "hour");
}

// ---- The note while it fills in (6.6) ------------------------------------------------------------

export type LongNoteState =
  | { kind: "writing"; done: number; total: number }
  | { kind: "done"; summarised: boolean }
  | { kind: "stopped"; writtenSec: number }
  | { kind: "stale"; done: number; total: number };

/** The note's first line for each state of a long recording. */
export function longIntro(name: string, totalSec: number, state: LongNoteState): string {
  const base = introBase(name, totalSec);
  switch (state.kind) {
    case "writing": return `${base} Still writing: ${partsText(state.done, state.total)}.`;
    case "done": return state.summarised ? base : `${base} We couldn't write the summary this time.`;
    case "stopped": return `${base} We stopped after ${clockText(state.writtenSec)} of ${clockText(totalSec)}, so there's no summary.`;
    case "stale": return `${base} We stopped writing this out after a day away, and deleted the rest of the recording. ${state.done} of ${state.total} parts were written out.`;
  }
}

export type PartOutcome = { kind: "text"; paragraphs: string[] } | { kind: "empty" | "failed" | "past" };

/** The time mark before a part ("⏱ 10:00"), with what happened when there are no words. */
export function timeMark(startSec: number, kind: PartOutcome["kind"]): string {
  const mark = `⏱ ${clockText(startSec)}`;
  if (kind === "empty") return `${mark} (no words here)`;
  if (kind === "failed") return `${mark} (we couldn't write out this part)`;
  if (kind === "past") return `${mark} (this part was past the recording's length)`;
  return mark;
}

export type LongDoc = { type: "doc"; content: Block[] };
const WHAT_WAS_SAID = "What was said";

/** The note as it starts: the first line and the "What was said" heading. */
export function startLongDoc(name: string, totalSec: number, partCount: number): { title: string; doc: LongDoc } {
  return {
    title: recordingNoteTitle(name),
    doc: { type: "doc", content: [para(longIntro(name, totalSec, { kind: "writing", done: 0, total: partCount })), heading(WHAT_WAS_SAID)] },
  };
}

/** Reads a stored note body as a long-recording doc (only the block types the server writes). */
export function asLongDoc(json: unknown): LongDoc {
  const content = (json as { content?: unknown })?.content;
  return { type: "doc", content: Array.isArray(content) ? (content as Block[]) : [] };
}

/**
 * Adds one part at the end: a time mark before every part after the first (and before any part
 * without words), then its paragraphs.
 */
export function appendPart(doc: LongDoc, part: { index: number; startSec: number; outcome: PartOutcome }): LongDoc {
  const blocks: Block[] = [];
  if (part.index > 0 || part.outcome.kind !== "text") blocks.push(para(timeMark(part.startSec, part.outcome.kind)));
  if (part.outcome.kind === "text") blocks.push(...part.outcome.paragraphs.map(para));
  return { type: "doc", content: [...doc.content, ...blocks] };
}

/** Replaces the first line. */
export function withIntro(doc: LongDoc, intro: string): LongDoc {
  return { type: "doc", content: [para(intro), ...doc.content.slice(1)] };
}

/** Puts Summary and Key points above "What was said" (section 4). */
export function withSummary(doc: LongDoc, summary: RecordingSummary): LongDoc {
  const at = doc.content.findIndex((b) => b.type === "heading" && blockText(b) === WHAT_WAS_SAID);
  const add: Block[] = [heading("Summary"), ...summary.overview.map(para)];
  if (summary.points.length) add.push(heading("Key points"), bullets(summary.points));
  const i = at < 0 ? doc.content.length : at;
  return { type: "doc", content: [...doc.content.slice(0, i), ...add, ...doc.content.slice(i)] };
}

function blockText(b: Block): string {
  if (b.type === "bulletList") return b.content.map((li) => li.content.map((p) => p.content.map((t) => t.text).join("")).join("\n\n")).join("\n\n");
  return (b.content ?? []).map((t) => t.text).join("");
}

/** The note's plain text, as the editor would save it (blocks joined by a blank line). */
export function longDocText(doc: LongDoc): string {
  return doc.content.map(blockText).join("\n\n");
}

/** The transcript part of the note (everything under "What was said"), for the summary fallback. */
export function transcriptOf(doc: LongDoc): string {
  const at = doc.content.findIndex((b) => b.type === "heading" && blockText(b) === WHAT_WAS_SAID);
  return doc.content.slice(at + 1).filter((b) => b.type === "paragraph" && !blockText(b).startsWith("⏱ ")).map(blockText).join(" ");
}

/** How a long recording is going, as the job strip and the note's status line show it (6.6, 6.7). */
export type JobMode = "summary" | "waiting" | "here" | "elsewhere" | "paused" | "needs_file";
export type JobFacts = { partsDone: number; partCount: number; leftSec: number; waitSec: number | null; waitReason: "busy" | "allowance" | null; staleInSec: number; fileName?: string | null };

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1).replace(/\.$/, "");

/** The job strip's chip and line (6.7 table). */
export function stripText(mode: JobMode, j: JobFacts): { chip: string; line: string } {
  const parts = partsText(j.partsDone, j.partCount);
  switch (mode) {
    case "summary": return { chip: "Summary", line: `All ${j.partCount} parts written out` };
    case "waiting": return { chip: "Waiting", line: j.waitReason === "allowance" ? `${parts} · carrying on tomorrow` : `${parts} · carrying on in about ${waitMinutes(j.waitSec)} min` };
    case "elsewhere": return { chip: "Writing out", line: `${parts} · on another tab` };
    case "paused": return { chip: "Paused", line: `${parts} · carry on within ${Math.max(1, Math.ceil(j.staleInSec / 3600))} h or it stops` };
    case "needs_file": return { chip: "Paused", line: `${parts} · choose ${j.fileName ?? "the file"} again to carry on` };
    default: return { chip: "Writing out", line: `${parts} · ${lowerFirst(etaText(j.leftSec))}` };
  }
}

/** The note's status line (6.6). */
export function statusLineText(mode: JobMode, j: JobFacts): string {
  const parts = partsText(j.partsDone, j.partCount);
  switch (mode) {
    case "summary": return "Writing the summary…";
    case "waiting": return j.waitReason === "allowance" ? "StudyNest's free listening time is used up for today. We'll carry on tomorrow when you open StudyNest." : waitText(j.waitSec);
    case "elsewhere": return `Writing out: ${parts} · on another tab`;
    case "paused": return "Paused: open this page to carry on. It stops if left for a day.";
    case "needs_file": return `Paused: choose “${j.fileName ?? "the file"}” again to carry on. It stops if left for a day.`;
    default: return `Writing out: ${parts} · ${lowerFirst(etaText(j.leftSec))}`;
  }
}

/** Tick gaps longer than this mean the computer slept or the page was frozen (a background tab's timers run at least once a minute). */
export const SLEEP_GAP_MS = 75_000;

/**
 * Recorded time to add for the gap between two clock ticks (QA LR-1). Up to SLEEP_GAP_MS it's all
 * recorded (a busy or throttled tab). A longer gap means the laptop slept or the page was frozen and
 * nothing was recorded, so only the audio that actually arrived counts: `dataMs` is the recorder's
 * chunks received meanwhile (one per second of recording).
 */
export function creditMs(gapMs: number, dataMs: number): number {
  if (gapMs <= 0) return 0;
  return gapMs <= SLEEP_GAP_MS ? gapMs : Math.min(gapMs, Math.max(0, dataMs));
}
