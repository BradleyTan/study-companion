import { describe, expect, it } from "vitest";
import { appendPart, creditMs, asLongDoc, etaText, listeningLeftText, longDocText, longIntro, recordHint, recordLimitSec, spanText, spokenSpan, startLongDoc, statusLineText, stoppedAtText, stripText, timeMark, transcriptOf, waitText, withIntro, withSummary } from "./long";

describe("time in words", () => {
  it("spans", () => {
    expect(spanText(40 * 60)).toBe("40 minutes");
    expect(spanText(61)).toBe("1 minute");
    expect(spanText(7200)).toBe("2 hours");
    expect(spanText(3600)).toBe("1 hour");
    expect(spanText(80 * 60 + 59)).toBe("1 h 20 min");
  });
  it("listening left (6.9)", () => {
    expect(listeningLeftText(80 * 60)).toBe("1 h 20 min of listening left today.");
    expect(listeningLeftText(0)).toBe("You've used today's 2 hours of listening. More tomorrow.");
  });
  it("time to go, rounded up to 5 minutes, never seconds (6.5)", () => {
    expect(etaText(299)).toBe("Almost done.");
    expect(etaText(300)).toBe("About 5 min to go");
    expect(etaText(46 * 60)).toBe("About 50 min to go");
    expect(etaText(66 * 60)).toBe("About 1 h 10 min to go");
    expect(etaText(58 * 60)).toBe("About 1 h to go");
  });
  it("waiting", () => {
    expect(waitText(200)).toBe("Waiting for free listening time, carrying on in about 4 min");
    expect(waitText(null)).toBe("Waiting for free listening time, carrying on in about 1 min");
  });
  it("spoken lengths", () => {
    expect(spokenSpan(72 * 60 + 40)).toBe("1 hour 12 minutes");
    expect(spokenSpan(222)).toBe("3 minutes 42 seconds");
  });
});

describe("recording limits and hints (6.2)", () => {
  const base = { maxSec: 7200, shortSec: 600 };
  it("the limit is 2 hours, today's listening left, or 10 minutes while a long one runs", () => {
    expect(recordLimitSec({ ...base, leftSec: 7200, longRunning: false })).toBe(7200);
    expect(recordLimitSec({ ...base, leftSec: 2400, longRunning: false })).toBe(2400);
    expect(recordLimitSec({ ...base, leftSec: 7200, longRunning: true })).toBe(600);
  });
  it("hints", () => {
    expect(recordHint({ elapsedSec: 60, limitSec: 7200, longRunning: false, maxSec: 7200 })).toEqual({ text: "Up to 2 hours", danger: false });
    expect(recordHint({ elapsedSec: 3852, limitSec: 7200, longRunning: false, maxSec: 7200 }).text).toBe("Up to 2 hours · 55 min left");
    expect(recordHint({ elapsedSec: 6900, limitSec: 7200, longRunning: false, maxSec: 7200 })).toEqual({ text: "5 minutes left", danger: true });
    expect(recordHint({ elapsedSec: 60, limitSec: 2400, longRunning: false, maxSec: 7200 }).text).toBe("Up to 40 minutes today");
    expect(recordHint({ elapsedSec: 60, limitSec: 600, longRunning: true, maxSec: 7200 }).text).toBe("Up to 10 minutes. Your long recording is still being written out.");
  });
  it("stop messages", () => {
    expect(stoppedAtText(7200, "max")).toBe("We stopped at 2 hours.");
    expect(stoppedAtText(2400, "today")).toBe("We stopped at 40 minutes, the rest of today's listening time.");
    expect(stoppedAtText(600, "short")).toBe("We stopped at 10 minutes.");
  });
});

describe("the note while it fills in (6.6)", () => {
  const total = 72 * 60 + 40;
  it("first lines for every state", () => {
    expect(longIntro("Lecture 5", total, { kind: "writing", done: 3, total: 8 })).toBe("🎙 Written out from your recording \"Lecture 5\" (1:12:40). We may have misheard some words, so check names, numbers and formulas. Still writing: 3 of 8 parts.");
    expect(longIntro("L", total, { kind: "done", summarised: false })).toMatch(/formulas\. We couldn't write the summary this time\.$/);
    expect(longIntro("L", total, { kind: "stopped", writtenSec: 1800 })).toMatch(/We stopped after 30:00 of 1:12:40, so there's no summary\.$/);
    expect(longIntro("L", total, { kind: "stale", done: 3, total: 8 })).toMatch(/We stopped writing this out after a day away, and deleted the rest of the recording\. 3 of 8 parts were written out\.$/);
  });
  it("time marks", () => {
    expect(timeMark(600, "text")).toBe("⏱ 10:00");
    expect(timeMark(3600, "text")).toBe("⏱ 1:00:00");
    expect(timeMark(3000, "empty")).toBe("⏱ 50:00 (no words here)");
    expect(timeMark(1800, "failed")).toBe("⏱ 30:00 (we couldn't write out this part)");
    expect(timeMark(4200, "past")).toBe("⏱ 1:10:00 (this part was past the recording's length)");
  });
  it("appends parts with time marks, then puts the summary above What was said", () => {
    const start = startLongDoc("Lecture 5", 1500, 3);
    const { title } = start;
    let { doc } = start;
    expect(title).toBe("Recording: Lecture 5");
    doc = appendPart(doc, { index: 0, startSec: 0, outcome: { kind: "text", paragraphs: ["Part one words."] } });
    doc = appendPart(doc, { index: 1, startSec: 600, outcome: { kind: "empty" } });
    doc = appendPart(doc, { index: 2, startSec: 1200, outcome: { kind: "text", paragraphs: ["Part three.", "More."] } });
    doc = withIntro(doc, longIntro("Lecture 5", 1500, { kind: "done", summarised: true }));
    doc = withSummary(doc, { overview: ["It was about enzymes."], points: ["Enzymes are proteins."] });
    const text = longDocText(doc);
    expect(text.split("\n\n")).toEqual([
      longIntro("Lecture 5", 1500, { kind: "done", summarised: true }),
      "Summary", "It was about enzymes.", "Key points", "Enzymes are proteins.",
      "What was said", "Part one words.", "⏱ 10:00 (no words here)", "⏱ 20:00", "Part three.", "More.",
    ]);
    expect(transcriptOf(doc)).toBe("Part one words. Part three. More.");
    // Round trip through storage.
    expect(longDocText(asLongDoc(JSON.parse(JSON.stringify(doc))))).toBe(text);
    // A first part with no words still gets its mark.
    expect(longDocText(appendPart(startLongDoc("x", 60, 2).doc, { index: 0, startSec: 0, outcome: { kind: "failed" } }))).toContain("⏱ 0:00 (we couldn't write out this part)");
  });
});

describe("job strip and status line words", () => {
  const facts = { partsDone: 3, partCount: 8, leftSec: 3000, waitSec: 200, waitReason: "busy" as const, staleInSec: 18 * 3600 - 10 };
  it("matches the 6.7 table", () => {
    expect(stripText("here", facts)).toEqual({ chip: "Writing out", line: "3 of 8 parts · about 50 min to go" });
    expect(stripText("waiting", facts)).toEqual({ chip: "Waiting", line: "3 of 8 parts · carrying on in about 4 min" });
    expect(stripText("elsewhere", facts).line).toBe("3 of 8 parts · on another tab");
    expect(stripText("paused", facts)).toEqual({ chip: "Paused", line: "3 of 8 parts · carry on within 18 h or it stops" });
    expect(stripText("summary", facts)).toEqual({ chip: "Summary", line: "All 8 parts written out" });
    expect(stripText("here", { ...facts, leftSec: 100 }).line).toBe("3 of 8 parts · almost done");
  });
  it("matches the 6.6 status line", () => {
    expect(statusLineText("here", facts)).toBe("Writing out: 3 of 8 parts · about 50 min to go");
    expect(statusLineText("waiting", facts)).toBe("Waiting for free listening time, carrying on in about 4 min");
    expect(statusLineText("paused", facts)).toBe("Paused: open this page to carry on. It stops if left for a day.");
    expect(statusLineText("summary", facts)).toBe("Writing the summary…");
  });
});

describe("recorded time, not wall-clock time (QA LR-1)", () => {
  it("counts gaps up to 75 s in full (a busy or throttled tab)", () => {
    expect(creditMs(250, 0)).toBe(250);
    expect(creditMs(60_000, 0)).toBe(60_000);
  });
  it("counts only the audio that arrived across a sleep", () => {
    expect(creditMs(25 * 60_000, 2000)).toBe(2000);
    expect(creditMs(25 * 60_000, 0)).toBe(0);
    expect(creditMs(-5, 100)).toBe(0);
  });
  it("words for a file that has to be chosen again", () => {
    const facts = { partsDone: 3, partCount: 8, leftSec: 3000, waitSec: null, waitReason: null, staleInSec: 3600, fileName: "lecture-5.mp3" };
    expect(stripText("needs_file", facts)).toEqual({ chip: "Paused", line: "3 of 8 parts · choose lecture-5.mp3 again to carry on" });
    expect(statusLineText("needs_file", facts)).toBe("Paused: choose “lecture-5.mp3” again to carry on. It stops if left for a day.");
  });
});
