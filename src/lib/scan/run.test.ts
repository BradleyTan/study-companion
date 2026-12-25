import { describe, expect, it } from "vitest";
import {
  checkRange, defaultPhotoName, defaultRange, doneLine, fileRowLine, isScanSource, moveItem, nextStep, pagesPhrase, pickerLine, planRun, quickPicks,
  rangeHint, readButton, readingLine, resumeQueue, rowState, scanSubline, stopCopy, summaryOf, tallyOf, tallyText, trayPrimary, type PageLite, type PageOutcome,
} from "./run";

/** Pages 1..n, with the listed ones already read. */
const pagesOf = (n: number, read: number[] = [], other: Partial<Record<number, PageLite["status"]>> = {}): PageLite[] =>
  Array.from({ length: n }, (_, i) => ({ page: i + 1, status: other[i + 1] ?? (read.includes(i + 1) ? "read" : "waiting") }));

describe("pagesPhrase", () => {
  it("names pages the way the spec writes them", () => {
    expect(pagesPhrase([4])).toBe("Page 4");
    expect(pagesPhrase([4, 5, 6, 7, 8])).toBe("Pages 4–8");
    expect(pagesPhrase([10, 11])).toBe("Pages 10 and 11");
    expect(pagesPhrase([1, 2, 3, 7])).toBe("Pages 1–3 and 7");
    expect(pagesPhrase([5, 1, 3])).toBe("Pages 1, 3 and 5");
    expect(pagesPhrase([])).toBe("");
  });
});

describe("choosing pages (4.3)", () => {
  it("reads only waiting pages of the range, never a read one again", () => {
    expect(planRun(pagesOf(6, [2, 3]), { from: 1, to: 5 })).toEqual([1, 4, 5]);
    expect(planRun(pagesOf(6, [1, 2, 3, 4, 5, 6]), { from: 1, to: 6 })).toEqual([]);
  });

  it("defaults to the first waiting page as far as the reads left allow", () => {
    expect(defaultRange(pagesOf(12, [1, 2, 3]), 14)).toEqual({ from: 4, to: 12 });
    expect(defaultRange(pagesOf(20, [1, 2]), 8)).toEqual({ from: 3, to: 10 });
    expect(defaultRange(pagesOf(5, [1, 2, 3, 4, 5]), 8)).toBeNull();
    expect(defaultRange(pagesOf(5), 0)).toBeNull();
  });

  it("offers 'Next N pages' and 'All N pages', collapsing identical ones", () => {
    expect(quickPicks(pagesOf(12, [1, 2, 3]), 14, 12).map((p) => p.label)).toEqual(["Next 9 pages", "All 12 pages"]);
    expect(quickPicks(pagesOf(20), 8, 20).map((p) => p.label)).toEqual([]); // only "Next 8": no row
    expect(quickPicks(pagesOf(6), 10, 6).map((p) => p.label)).toEqual([]); // Next 6 = All 6: one left, no row
  });

  it("explains what a range costs", () => {
    expect(rangeHint(pagesOf(12), { from: 4, to: 11 }, 14)).toBe("Uses 8 of your 14 reads left today.");
    expect(rangeHint(pagesOf(12, [1, 2, 3]), { from: 1, to: 11 }, 14)).toBe("Uses 8 of your 14 reads left today. Pages 1–3 are already read, so they're free.");
    expect(rangeHint(pagesOf(12, [2]), { from: 1, to: 3 }, 14)).toBe("Uses 2 of your 14 reads left today. Page 2 is already read, so it's free.");
    expect(rangeHint(pagesOf(12, [1, 2]), { from: 1, to: 2 }, 14)).toBe("These pages are already read. Pick pages that are waiting, or fix the text below.");
  });

  it("validates on submit with the spec's words", () => {
    const pages = pagesOf(12);
    expect(checkRange("0", "4", pages, 12, 14)).toEqual({ ok: false, field: "from", error: "Pick a page between 1 and 12." });
    expect(checkRange("2", "13", pages, 12, 14)).toEqual({ ok: false, field: "to", error: "Pick a page between 1 and 12." });
    expect(checkRange("a", "4", pages, 12, 14)).toMatchObject({ ok: false, field: "from" });
    expect(checkRange("6", "4", pages, 12, 14)).toEqual({ ok: false, field: "to", error: "The last page comes before the first." });
    expect(checkRange("1", "12", pages, 12, 8)).toEqual({ ok: false, field: "to", error: "You have 8 reads left today. Pick up to 8 waiting pages." });
    expect(checkRange("1", "2", pagesOf(12, [1, 2]), 12, 8)).toMatchObject({ ok: false, error: "These pages are already read. Pick pages that are waiting, or fix the text below." });
    expect(checkRange(" 4 ", "11", pages, 12, 14)).toEqual({ ok: true, range: { from: 4, to: 11 }, pages: [4, 5, 6, 7, 8, 9, 10, 11] });
  });

  it("labels the primary button and its spoken name", () => {
    expect(readButton({ from: 4, to: 4 }, 12)).toEqual({ label: "Read page 4", name: "Read page 4" });
    expect(readButton({ from: 1, to: 12 }, 12)).toEqual({ label: "Read all 12 pages", name: "Read all 12 pages" });
    expect(readButton({ from: 4, to: 11 }, 12)).toEqual({ label: "Read pages 4–11", name: "Read pages 4 to 11" });
  });
});

describe("a run (4.4–4.6)", () => {
  it("shows which page is being read", () => {
    expect(readingLine(6, 6, 11)).toBe("Reading page 6 of 11");
    expect(readingLine(9, 6, 11)).toBe("Reading page 9 · 6 of 11");
  });

  it("tallies outcomes, leaving out zero parts except 'read'", () => {
    const t = tallyOf(["read", "read", "read", "read", "blank", "no_words"]);
    expect(t).toEqual({ read: 4, blank: 1, noWords: 1, missed: 0 });
    expect(tallyText(t)).toBe("4 read · 1 blank · 1 not read");
    expect(tallyText(tallyOf([]))).toBe("0 read");
    expect(doneLine(tallyOf(["read", "read", "read", "read", "read", "read", "read", "read", "blank", "no_words"]))).toBe("8 pages read · 1 blank · 1 we couldn't read");
    expect(doneLine(tallyOf(["read"]))).toBe("1 page read");
  });

  it("goes page by page, pauses after the current page, and ends", () => {
    const o = new Map<number, PageOutcome>();
    expect(nextStep([4, 5, 6], o, false)).toEqual({ next: 4 });
    o.set(4, "read");
    expect(nextStep([4, 5, 6], o, true)).toEqual({ stop: "paused" });
    o.set(5, "blank").set(6, "no_words");
    expect(nextStep([4, 5, 6], o, false)).toEqual({ done: true });
  });

  it("a run that found words nowhere ends as 'nothing'; blank pages alone are just done", () => {
    expect(nextStep([1, 2], new Map([[1, "no_words"], [2, "no_words"]]), false)).toEqual({ stop: "nothing" });
    expect(nextStep([1], new Map([[1, "blank"]]), false)).toEqual({ done: true });
  });

  it("carries on with unfinished and failed pages only", () => {
    const o = new Map<number, PageOutcome>([[4, "read"], [5, "missed"], [6, "blank"]]);
    expect(resumeQueue([4, 5, 6, 7, 8], o)).toEqual([5, 7, 8]);
  });

  it("names the pages kept in every stopped message", () => {
    expect(stopCopy("paused", { read: [4, 5, 6, 7, 8], waiting: [9, 10, 11] })).toEqual({
      emoji: "⏸️", title: "Paused", body: "Pages 4–8 are read and saved. 3 pages are still waiting.",
    });
    expect(stopCopy("limit", { read: [4, 5, 6, 7, 8, 9], waiting: [10, 11] }).body).toBe(
      "Pages 4–9 are read and ready to use. Pages 10 and 11 are saved and can be read tomorrow.");
    expect(stopCopy("allowance", { read: [4, 5, 6], waiting: [] }).body).toBe(
      "Today's free reading allowance for the whole app is used up. Pages 4–6 are saved. Try the rest tomorrow.");
    expect(stopCopy("busy", { read: [4, 5, 6], waiting: [7], missed: 7 })).toEqual({
      emoji: "🌀", title: "The page reader is busy", body: "Pages 4–6 are saved. Try again in a few minutes. Page 7 didn't use a read.",
    });
    expect(stopCopy("offline", { read: [4, 5, 6], waiting: [] }).body).toBe("Pages 4–6 are saved. Check your connection, then carry on.");
    expect(stopCopy("nothing", { read: [], waiting: [], tried: [4, 5, 6, 7, 8, 9, 10, 11] }).body).toMatch(/^We tried pages 4–11 but couldn't find words we could read\..*These didn't use any reads\.$/);
    expect(stopCopy("pdf", { read: [], waiting: [] }).title).toBe("We couldn't open these pages");
    expect(stopCopy("not_configured", { read: [], waiting: [] }).title).toBe("Reading isn't set up yet");
    expect(stopCopy("tries", { read: [], waiting: [] }).title).toBe("Let's pause for today");
  });
});

describe("rows, header and pickers", () => {
  it("says what state the file row is in", () => {
    expect(rowState(summaryOf(pagesOf(12)))).toBe("not_started");
    expect(rowState(summaryOf(pagesOf(12, [1, 2, 3])))).toBe("partial");
    expect(rowState(summaryOf(pagesOf(3, [1, 2], { 3: "blank" })))).toBe("done");
    expect(rowState(summaryOf(pagesOf(2, [], { 1: "no_words", 2: "blank" })))).toBe("nothing");
    expect(rowState(summaryOf(pagesOf(3, [], { 1: "no_words" })))).toBe("not_started");
  });

  it("writes the header sub-line", () => {
    expect(scanSubline("pdf", summaryOf(pagesOf(12, [1, 2, 3, 4, 5, 6, 7, 8])))).toBe("Scanned PDF · 12 pages · 8 read");
    expect(scanSubline("photos", summaryOf(pagesOf(6, [1, 2, 3, 4, 5, 6])))).toBe("Photos · 6 pages · all read");
    expect(scanSubline("photos", summaryOf(pagesOf(1)))).toBe("Photos · 1 page · 0 read");
  });

  it("marks scanned sources in the pickers and keeps unread ones out", () => {
    expect(pickerLine({ pageCount: 12, read: 12 })).toEqual({ sub: "12 pages · read from scan", disabled: null });
    expect(pickerLine({ pageCount: 12, read: 8 })).toEqual({ sub: "8 of 12 pages read · read from scan", disabled: null });
    expect(pickerLine({ pageCount: 12, read: 0 }).disabled).toBe("Pages not read yet");
    expect(fileRowLine({ pageCount: 3, kind: "pptx", status: "ready", scan: null })).toEqual({ sub: "3 slides", disabled: null });
    expect(fileRowLine({ pageCount: 3, kind: "pdf", status: "reading", scan: null }).disabled).toBe("Still reading text…");
    expect(fileRowLine({ pageCount: 3, kind: "pdf", status: "no_text", scan: { pageCount: 3, read: 0 } }).disabled).toBe("Pages not read yet");
  });

  it("knows which sources use the scan screen", () => {
    expect(isScanSource({ kind: "photos", extractStatus: "no_text" })).toBe(true);
    expect(isScanSource({ kind: "pdf", extractStatus: "no_text" })).toBe(true);
    expect(isScanSource({ kind: "pdf", origin: "ocr", extractStatus: "ready" })).toBe(true);
    expect(isScanSource({ kind: "pdf", origin: "upload", extractStatus: "ready" })).toBe(false);
    expect(isScanSource({ kind: "pptx", extractStatus: "no_text" })).toBe(false);
  });
});

describe("the photo tray (3)", () => {
  it("labels the primary button by the reads left", () => {
    expect(trayPrimary(6, 14)).toEqual({ label: "Read 6 pages", hint: null, reads: 6 });
    expect(trayPrimary(1, 14).label).toBe("Read 1 page");
    expect(trayPrimary(6, 4)).toEqual({ label: "Read 4 now, 2 later", hint: "You have 4 reads left today. The other pages are saved and can be read tomorrow.", reads: 4 });
    expect(trayPrimary(6, 0)).toEqual({ label: "Upload now, read tomorrow", hint: "You've used today's page reads. Your photos are saved and ready to read tomorrow.", reads: 0 });
  });

  it("names a set by the local date", () => {
    expect(defaultPhotoName(new Date(2026, 11, 25, 10))).toBe("Handwritten notes, 25 Dec");
  });

  it("moves photos one place and ignores moves off the ends", () => {
    expect(moveItem(["a", "b", "c"], 1, -1)).toEqual(["b", "a", "c"]);
    expect(moveItem(["a", "b", "c"], 1, 1)).toEqual(["a", "c", "b"]);
    const list = ["a", "b"];
    expect(moveItem(list, 0, -1)).toBe(list);
    expect(moveItem(list, 1, 1)).toBe(list);
  });
});
