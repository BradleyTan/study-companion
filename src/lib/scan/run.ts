// Reading runs and their words (scan-reading.md sections 2 to 4): which pages a run reads, the
// "Choose pages" range rules, the progress line and tally, and every stopped message. Pure, so the
// screen and the tests share one set of rules. All copy here is the spec's exact wording.

export type PageStatus = "waiting" | "read" | "blank" | "no_words";
export type PageLite = { page: number; status: PageStatus; edited?: boolean };
export type PageRange = { from: number; to: number };

/** How one page of a run ended. "missed" = a service problem on that page; it is back in the waiting pool. */
export type PageOutcome = "read" | "blank" | "no_words" | "missed";

/** Why a run stopped before its last page (or "nothing" when it read no words at all). */
export type StopReason = "paused" | "limit" | "allowance" | "busy" | "offline" | "nothing" | "pdf" | "not_configured" | "tries";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Consecutive page numbers as runs: [4,5,6,9] → [[4,6],[9,9]]. */
function runsOf(nums: number[]): [number, number][] {
  const sorted = [...new Set(nums)].sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (const n of sorted) {
    const last = out.at(-1);
    if (last && n === last[1] + 1) last[1] = n;
    else out.push([n, n]);
  }
  return out;
}

/**
 * "Page 4", "Pages 4–8", "Pages 10 and 11", "Pages 1–3 and 7", "Pages 1, 3 and 5". A run of
 * three or more pages is a range; shorter runs are listed.
 */
export function pagesPhrase(nums: number[]): string {
  const parts = runsOf(nums).flatMap(([a, b]) => (b - a >= 2 ? [`${a}–${b}`] : a === b ? [String(a)] : [String(a), String(b)]));
  if (!parts.length) return "";
  const single = parts.length === 1 && !parts[0].includes("–");
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return `${single ? "Page" : "Pages"} ${list}`;
}
const isPlural = (nums: number[]) => new Set(nums).size !== 1;

export const waitingOf = (pages: PageLite[]) => pages.filter((p) => p.status === "waiting").map((p) => p.page);
export const readOf = (pages: PageLite[]) => pages.filter((p) => p.status === "read").map((p) => p.page);
const inRange = (n: number, r: PageRange) => n >= r.from && n <= r.to;

/** The pages a run reads: the waiting pages of the range, in order (pages already read are never re-read). */
export function planRun(pages: PageLite[], range: PageRange): number[] {
  return waitingOf(pages).filter((n) => inRange(n, range)).sort((a, b) => a - b);
}

/**
 * Default range: from the first waiting page as far as the reads left allow (pages already read
 * in between are free). Null when nothing waits or no reads are left.
 */
export function defaultRange(pages: PageLite[], readsLeft: number): PageRange | null {
  const waiting = waitingOf(pages).sort((a, b) => a - b);
  if (!waiting.length || readsLeft <= 0) return null;
  return { from: waiting[0], to: waiting[Math.min(readsLeft, waiting.length) - 1] };
}

export type QuickPick = { key: "next" | "all"; label: string; range: PageRange };

/** "Next N pages" and "All 12 pages" (only when every waiting page fits); identical ones collapse; one left = no row. */
export function quickPicks(pages: PageLite[], readsLeft: number, pageCount: number): QuickPick[] {
  const next = defaultRange(pages, readsLeft);
  if (!next) return [];
  const n = Math.min(readsLeft, waitingOf(pages).length);
  const picks: QuickPick[] = [{ key: "next", label: n === 1 ? "Next page" : `Next ${n} pages`, range: next }];
  if (waitingOf(pages).length <= readsLeft) {
    // The same range as "Next N": keep only the clearer "All".
    if (next.from === 1 && next.to === pageCount) picks.shift();
    picks.push({ key: "all", label: `All ${plural(pageCount, "page")}`, range: { from: 1, to: pageCount } });
  }
  return picks.length > 1 ? picks : [];
}

/** "Uses 8 of your 14 reads left today." + which pages in the range are already done. */
export function rangeHint(pages: PageLite[], range: PageRange, readsLeft: number): string {
  const waiting = planRun(pages, range);
  if (!waiting.length) return "These pages are already read. Pick pages that are waiting, or fix the text below.";
  const done = pages.filter((p) => p.status !== "waiting" && inRange(p.page, range)).map((p) => p.page);
  let hint = `Uses ${waiting.length} of your ${readsLeft} reads left today.`;
  if (done.length) hint += ` ${pagesPhrase(done)} ${isPlural(done) ? "are" : "is"} already read, so ${isPlural(done) ? "they're" : "it's"} free.`;
  return hint;
}

export type RangeCheck = { ok: true; range: PageRange; pages: number[] } | { ok: false; field: "from" | "to"; error: string };

/** "Choose pages" on submit (scan-reading.md 4.3): numbers in range, in order, and no more waiting pages than reads left. */
export function checkRange(fromText: string, toText: string, pages: PageLite[], pageCount: number, readsLeft: number): RangeCheck {
  const between = `Pick a page between 1 and ${pageCount}.`;
  const num = (s: string) => (/^\s*\d+\s*$/.test(s) ? Number(s) : NaN);
  const from = num(fromText);
  const to = num(toText);
  if (!(from >= 1 && from <= pageCount)) return { ok: false, field: "from", error: between };
  if (!(to >= 1 && to <= pageCount)) return { ok: false, field: "to", error: between };
  if (to < from) return { ok: false, field: "to", error: "The last page comes before the first." };
  const range = { from, to };
  const run = planRun(pages, range);
  if (!run.length) return { ok: false, field: "from", error: "These pages are already read. Pick pages that are waiting, or fix the text below." };
  if (run.length > readsLeft) return { ok: false, field: "to", error: `You have ${readsLeft} reads left today. Pick up to ${readsLeft} waiting pages.` };
  return { ok: true, range, pages: run };
}

/** The primary button: "Read page 4", "Read pages 4–11", "Read all 12 pages"; and its spoken name. */
export function readButton(range: PageRange, pageCount: number): { label: string; name: string } {
  if (range.from === range.to) return { label: `Read page ${range.from}`, name: `Read page ${range.from}` };
  if (range.from === 1 && range.to === pageCount) return { label: `Read all ${pageCount} pages`, name: `Read all ${pageCount} pages` };
  return { label: `Read pages ${range.from}–${range.to}`, name: `Read pages ${range.from} to ${range.to}` };
}

/** "Reading page 6 of 11", or "Reading page 9 · 6 of 11" when the page number isn't the count. */
export function readingLine(page: number, index: number, total: number): string {
  return page === index ? `Reading page ${page} of ${total}` : `Reading page ${page} · ${index} of ${total}`;
}

export type Tally = { read: number; blank: number; noWords: number; missed: number };
export function tallyOf(outcomes: PageOutcome[]): Tally {
  return {
    read: outcomes.filter((o) => o === "read").length,
    blank: outcomes.filter((o) => o === "blank").length,
    noWords: outcomes.filter((o) => o === "no_words").length,
    missed: outcomes.filter((o) => o === "missed").length,
  };
}

/** "4 read · 1 blank · 1 not read": parts with 0 are left out, except "read". */
export function tallyText(t: Tally): string {
  const notRead = t.noWords + t.missed;
  return [`${t.read} read`, t.blank ? `${t.blank} blank` : "", notRead ? `${notRead} not read` : ""].filter(Boolean).join(" · ");
}

/** All done (4.6): "8 pages read · 1 blank · 1 we couldn't read". */
export function doneLine(t: Tally): string {
  return [`${plural(t.read, "page")} read`, t.blank ? `${t.blank} blank` : "", t.noWords ? `${t.noWords} we couldn't read` : ""].filter(Boolean).join(" · ");
}

export type StopCopy = { emoji: string; title: string; body: string };

/**
 * A stopped message (scan-reading.md 4.5). `read` = pages read in this run, `waiting` = pages of
 * the run still waiting, `missed` = the page the service failed on, `tried` = the run's pages.
 */
export function stopCopy(reason: StopReason, ctx: { read: number[]; waiting: number[]; missed?: number | null; tried?: number[] }): StopCopy {
  const saved = ctx.read.length ? `${pagesPhrase(ctx.read)} ${isPlural(ctx.read) ? "are" : "is"} read and saved.` : "";
  const savedShort = ctx.read.length ? `${pagesPhrase(ctx.read)} ${isPlural(ctx.read) ? "are" : "is"} saved.` : "";
  const join = (...parts: string[]) => parts.filter(Boolean).join(" ");
  switch (reason) {
    case "paused":
      return { emoji: "⏸️", title: "Paused", body: join(saved, ctx.waiting.length ? `${plural(ctx.waiting.length, "page")} ${ctx.waiting.length === 1 ? "is" : "are"} still waiting.` : "") };
    case "limit": {
      const ready = ctx.read.length ? `${pagesPhrase(ctx.read)} ${isPlural(ctx.read) ? "are" : "is"} read and ready to use.` : "";
      const later = ctx.waiting.length ? `${pagesPhrase(ctx.waiting)} ${isPlural(ctx.waiting) ? "are" : "is"} saved and can be read tomorrow.` : "";
      return { emoji: "🌙", title: "That's today's page reads", body: join(ready, later) };
    }
    case "allowance":
      return { emoji: "🌙", title: "Reading is resting for today", body: join("Today's free reading allowance for the whole app is used up.", savedShort, "Try the rest tomorrow.") };
    case "busy":
      return { emoji: "🌀", title: "The page reader is busy", body: join(savedShort, "Try again in a few minutes.", ctx.missed ? `Page ${ctx.missed} didn't use a read.` : "") };
    case "offline":
      return { emoji: "📶", title: "We lost the connection", body: join(savedShort, "Check your connection, then carry on.") };
    case "nothing": {
      const tried = ctx.tried?.length ? pagesPhrase(ctx.tried).replace(/^Pages?/, (w) => w.toLowerCase()) : "these pages";
      return {
        emoji: "🔍", title: "We couldn't make out any words",
        body: `We tried ${tried} but couldn't find words we could read. Pictures that are sideways, very dark or blurry are hard for us. Try turning them, or type the text yourself. ${(ctx.tried?.length ?? 2) === 1 ? "This didn't use a read." : "These didn't use any reads."}`,
      };
    }
    case "pdf":
      return { emoji: "📄", title: "We couldn't open these pages", body: "This file wouldn't open for reading. Try uploading it again." };
    case "not_configured":
      return { emoji: "🔌", title: "Reading isn't set up yet", body: "Reading scans isn't set up yet, so these pages can't be read right now." };
    case "tries":
      return { emoji: "🌙", title: "Let's pause for today", body: "We've tried a lot of pages today. Reading works again tomorrow. Pages already read are ready to use." };
  }
}

/** After each page of a run: what happens next. */
export type RunStep = { next: number } | { stop: StopReason } | { done: true };

/**
 * The next page of a run, or why it ends. `queue` = the run's pages in order, `outcomes` = how
 * each finished page ended (by page), `pauseAsked` = the student pressed Pause.
 */
export function nextStep(queue: number[], outcomes: Map<number, PageOutcome>, pauseAsked: boolean): RunStep {
  const left = queue.filter((p) => !outcomes.has(p));
  if (!left.length) {
    const all = queue.map((p) => outcomes.get(p)!);
    // A run that found words nowhere (and wasn't just blank pages) is "We couldn't make out any words".
    return all.length && all.every((o) => o === "no_words") ? { stop: "nothing" } : { done: true };
  }
  return pauseAsked ? { stop: "paused" } : { next: left[0] };
}

/**
 * "Try again" / "Carry on reading": the run's pages not finished yet, in order. A page that
 * failed ("missed") is tried again; read, blank and no-words pages are never sent twice.
 */
export function resumeQueue(queue: number[], outcomes: Map<number, PageOutcome>): number[] {
  return queue.filter((p) => !outcomes.has(p) || outcomes.get(p) === "missed");
}

// ---- rows, header, picker -----------------------------------------------------------------

export type ScanSummary = { pageCount: number; read: number; waiting: number };

export function summaryOf(pages: PageLite[]): ScanSummary {
  return { pageCount: pages.length, read: readOf(pages).length, waiting: waitingOf(pages).length };
}

/** Header sub-line: "Scanned PDF · 12 pages · 8 read" or "Photos · 6 pages · all read". */
export function scanSubline(kind: "pdf" | "photos", s: ScanSummary): string {
  const readPart = s.waiting === 0 && s.pageCount > 0 ? "all read" : `${s.read} read`;
  return `${kind === "photos" ? "Photos" : "Scanned PDF"} · ${plural(s.pageCount, "page")} · ${readPart}`;
}

export type RowState = "not_started" | "partial" | "done" | "nothing";

/**
 * The file row on the subject page (scan-reading.md 2.2). "nothing": every page was tried and
 * none has words. Reading (a run going) is decided by the caller from the run lock.
 */
export function rowState(s: ScanSummary): RowState {
  if (s.read === 0 && s.waiting === s.pageCount) return "not_started";
  if (s.read === 0 && s.waiting === 0) return "nothing";
  if (s.waiting > 0) return s.read > 0 ? "partial" : "not_started";
  return "done";
}

/** Source pickers (Make flashcards, quiz, study notes, mindmap): the row's sub-line, or why it's disabled. */
export function pickerLine(s: { pageCount: number; read: number }): { sub: string; disabled: string | null } {
  if (s.read === 0) return { sub: `${plural(s.pageCount, "page")} · read from scan`, disabled: "Pages not read yet" };
  if (s.read < s.pageCount) return { sub: `${s.read} of ${s.pageCount} pages read · read from scan`, disabled: null };
  return { sub: `${plural(s.pageCount, "page")} · read from scan`, disabled: null };
}

// ---- tray ----------------------------------------------------------------------------------

/** "Read 6 pages", "Read 4 now, 2 later" or "Upload now, read tomorrow", with the hint under it. */
export function trayPrimary(photos: number, readsLeft: number): { label: string; hint: string | null; reads: number } {
  if (readsLeft <= 0) return { label: "Upload now, read tomorrow", hint: "You've used today's page reads. Your photos are saved and ready to read tomorrow.", reads: 0 };
  if (readsLeft < photos) {
    return {
      label: `Read ${readsLeft} now, ${photos - readsLeft} later`,
      hint: `You have ${plural(readsLeft, "read")} left today. The other pages are saved and can be read tomorrow.`,
      reads: readsLeft,
    };
  }
  return { label: photos === 1 ? "Read 1 page" : `Read ${photos} pages`, hint: null, reads: photos };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Handwritten notes, 25 Dec" (local date, short month). */
export function defaultPhotoName(d: Date): string {
  return `Handwritten notes, ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** Moves item `i` one place earlier (-1) or later (+1); out-of-range moves change nothing. */
export function moveItem<T>(list: T[], i: number, dir: -1 | 1): T[] {
  const j = i + dir;
  if (i < 0 || i >= list.length || j < 0 || j >= list.length) return list;
  const out = [...list];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

/** Whether a source uses the scan screen: a photo set, or a PDF with no typed text (read or not yet). */
export function isScanSource(s: { kind: string; origin?: string; extractStatus: string }): boolean {
  return s.kind === "photos" || (s.kind === "pdf" && (s.origin === "ocr" || s.extractStatus === "no_text"));
}

/**
 * A lecture file's row in the source pickers (Make flashcards, Make a quiz, Make study notes):
 * its sub-line and, when it can't be picked, why. Scanned sources use pickerLine (scan-reading.md 6).
 */
export function fileRowLine(f: { pageCount: number | null; kind: string; status: string; scan: { pageCount: number; read: number } | null }): { sub: string; disabled: string | null } {
  if (f.scan) return pickerLine(f.scan);
  const sub = `${f.pageCount ?? 0} ${f.kind === "pptx" ? "slides" : "pages"}`;
  if (f.status === "ready") return { sub, disabled: null };
  return { sub, disabled: f.status === "pending" || f.status === "reading" ? "Still reading text…" : "No text found" };
}
