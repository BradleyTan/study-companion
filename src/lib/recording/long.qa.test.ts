import { describe, expect, it } from "vitest";
import { clockText } from "./audio";
import { etaText, recordHint, statusLineText, stripText, timeMark } from "./long";

// QA edge cases for the long-recording words (recording-notes.md 6.2, 6.5 to 6.7).
describe("long recording words (QA)", () => {
  const max = { limitSec: 7200, longRunning: false, maxSec: 7200 };
  it("the clock is m:ss under an hour and h:mm:ss from 1:00:00", () => {
    expect(clockText(59 * 60 + 59)).toBe("59:59");
    expect(clockText(3600)).toBe("1:00:00");
    expect(clockText(7200)).toBe("2:00:00");
  });
  it("the danger hint starts exactly at 1:55:00, not a second before", () => {
    expect(recordHint({ ...max, elapsedSec: 6899 })).toEqual({ text: "Up to 2 hours · 5 min left", danger: false });
    expect(recordHint({ ...max, elapsedSec: 6900 })).toEqual({ text: "5 minutes left", danger: true });
    expect(recordHint({ ...max, elapsedSec: 3599 }).text).toBe("Up to 2 hours");
    expect(recordHint({ ...max, elapsedSec: 3600 }).text).toBe("Up to 2 hours · 60 min left");
  });
  it("the time hint only ever goes up when the audio left goes up, and never shows seconds", () => {
    let last = "";
    for (let s = 0; s <= 7200; s += 37) {
      const t = etaText(s);
      expect(t).not.toMatch(/sec/);
      if (s >= 300) expect(t).toMatch(/^About (\d+ min|\d+ h|\d+ h \d+ min) to go$/);
      last = t;
    }
    expect(last).toBe("About 2 h to go");
  });
  it("time marks past an hour and for every outcome", () => {
    expect(timeMark(3600, "text")).toBe("⏱ 1:00:00");
    expect(timeMark(4200, "empty")).toBe("⏱ 1:10:00 (no words here)");
    expect(timeMark(1800, "failed")).toBe("⏱ 30:00 (we couldn't write out this part)");
    expect(timeMark(4200, "past")).toBe("⏱ 1:10:00 (this part was past the recording's length)");
  });
  it("job strip and status line for the 'used up for today' wait", () => {
    const j = { partsDone: 3, partCount: 8, leftSec: 3000, waitSec: 40_000, waitReason: "allowance" as const, staleInSec: 80_000 };
    expect(stripText("waiting", j)).toEqual({ chip: "Waiting", line: "3 of 8 parts · carrying on tomorrow" });
    expect(statusLineText("waiting", j)).toBe("StudyNest's free listening time is used up for today. We'll carry on tomorrow when you open StudyNest.");
    expect(stripText("paused", { ...j, staleInSec: 0 }).line).toBe("3 of 8 parts · carry on within 1 h or it stops");
    expect(stripText("paused", { ...j, staleInSec: 18 * 3600 }).line).toBe("3 of 8 parts · carry on within 18 h or it stops");
  });
});
