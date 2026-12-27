import { describe, expect, it } from "vitest";
import {
  aboutMinutes, citeLabel, cleanTitle, firstSegmentOf, frameLines, lineSegments, madeWhen, minutesOf, progressText, readyText, shelfSummary, sourceRangeText,
  sourcesSpoken, stallMs, tileLine, timeLeftText, totalWords, withFrames, wordCount, wordsFrom,
} from "./script";
import { carriesOn, parsePodcastPrefs, parsePosition, pickPodcastVoices, positionKey, DEFAULT_PODCAST_PREFS } from "./voices";

describe("frame lines", () => {
  it("adds the fixed intro and outro around the body and numbers every line from 1", () => {
    const body = [{ speaker: "jo" as const, kind: "ask" as const, text: "What is osmosis?", cites: [] }];
    const lines = withFrames(body, "Cell transport", "Biology");
    expect(lines.map((l) => l.n)).toEqual([1, 2, 3, 4, 5]);
    expect(lines[0]).toMatchObject({ speaker: "sam", kind: "frame", text: "Hi, I'm Sam." });
    expect(lines[1].text).toBe("And I'm Jo. Today we're talking through Cell transport, from your Biology notes.");
    expect(lines[3]).toMatchObject({ speaker: "sam", text: "That's the episode. Tap any line to hear it again." });
    expect(lines[4]).toMatchObject({ speaker: "jo", text: "Nice work listening. See you next time!" });
    expect(frameLines("x", "y").start.every((l) => l.cites.length === 0)).toBe(true);
  });
});

describe("length and time", () => {
  it("counts words (contractions as one) and estimates minutes at 160 words a minute", () => {
    expect(wordCount("I'm Sam, and H₂O is water.")).toBe(6);
    expect(minutesOf(960)).toBe(6);
    expect(minutesOf(10)).toBe(1);
    expect(minutesOf(960, 2)).toBe(3);
    expect(aboutMinutes(480)).toBe("About 3 min");
  });

  it("says the time left rounded up, or under a minute", () => {
    expect(timeLeftText(500)).toBe("about 4 min left");
    expect(timeLeftText(100)).toBe("under a minute left");
    expect(timeLeftText(500, 2)).toBe("about 2 min left");
    expect(progressText(12, 46, 600)).toBe("Line 12 of 46 · about 4 min left");
    expect(readyText(46, 960)).toBe("46 lines · about 6 min");
    expect(readyText(1, 10)).toBe("1 line · about 1 min");
  });

  it("counts the words still to say from a line", () => {
    const lines = [{ text: "one two" }, { text: "three four five" }, { text: "six" }];
    expect(totalWords(lines)).toBe(6);
    expect(wordsFrom(lines, 1)).toBe(4);
    expect(wordsFrom(lines, 5)).toBe(0);
  });

  it("summarises the shelf and the subject tile", () => {
    expect(shelfSummary([{ wordCount: 960 }, { wordCount: 960 }, { wordCount: 800 }])).toBe("3 episodes · about 17 min of listening");
    expect(shelfSummary([{ wordCount: 160 }])).toBe("1 episode · about 1 min of listening");
    expect(tileLine(0)).toBe("Listen to your notes");
    expect(tileLine(1)).toBe("1 episode");
    expect(tileLine(3)).toBe("3 episodes");
  });

  it("gives a sentence its words ÷ 1.5 ÷ speed + 5 s before it counts as stalled", () => {
    expect(stallMs("one two three")).toBe(7000);
    expect(stallMs("one two three", 2)).toBe(6000);
  });
});

describe("made when", () => {
  const now = new Date(2026, 11, 26, 15, 0).getTime(); // Saturday 26 Dec, local time
  it("says today, yesterday, a weekday within a week, then the date", () => {
    expect(madeWhen(new Date(2026, 11, 26, 8, 0).toISOString(), now)).toBe("made today");
    expect(madeWhen(new Date(2026, 11, 25, 23, 0).toISOString(), now)).toBe("made yesterday");
    expect(madeWhen(new Date(2026, 11, 22, 10, 0).toISOString(), now)).toBe("made Tuesday");
    expect(madeWhen(new Date(2026, 11, 12, 10, 0).toISOString(), now)).toBe("made 12 Dec");
  });
});

describe("sources and citations", () => {
  it("labels citations like chat and the rest of the app", () => {
    expect(citeLabel({ noteId: "n", title: "Cell structure", page: null, unit: "page" })).toBe("Cell structure (note)");
    expect(citeLabel({ noteId: null, title: "Lecture 3.pdf", page: 12, unit: "page" })).toBe("Lecture 3.pdf, page 12");
    expect(citeLabel({ noteId: null, title: "Week 2.pptx", page: 4, unit: "slide" })).toBe("Week 2.pptx, slide 4");
    expect(citeLabel({ noteId: null, title: "Lecture 3.pdf", page: null, unit: "page" })).toBe("Lecture 3.pdf");
  });

  it("names sources with their ranges for the accessible name", () => {
    const a = { title: "Lecture 3.pdf", unit: "page" as const, range: { from: 1, to: 12 } };
    const b = { title: "Cell structure", unit: "page" as const, range: null };
    const c = { title: "Slides.pptx", unit: "slide" as const, range: { from: 4, to: 4 } };
    expect(sourceRangeText(a)).toBe(", pages 1–12");
    expect(sourceRangeText(c)).toBe(", slide 4");
    expect(sourcesSpoken([a, b])).toBe("Lecture 3.pdf, pages 1–12 and Cell structure");
    expect(sourcesSpoken([a, b, c])).toBe("Lecture 3.pdf, pages 1–12, Cell structure and Slides.pptx, slide 4");
    expect(sourcesSpoken([b])).toBe("Cell structure");
  });
});

describe("title", () => {
  it("keeps a plain title of at most 60 characters with no quotes, emoji or control characters", () => {
    expect(cleanTitle('"Cell respiration" 🎧', "x")).toBe("Cell respiration");
    expect(cleanTitle("Osmosis\u202e and diffusion.", "x")).toBe("Osmosis and diffusion");
    const long = cleanTitle("The very long and winding story of how cells make energy from glucose and oxygen", "x");
    expect(long.length).toBeLessThanOrEqual(60);
    expect(long.endsWith(" ")).toBe(false);
  });
  it("falls back to the first source's name when the title is empty or unusable", () => {
    expect(cleanTitle("", "Lecture 3.pdf podcast")).toBe("Lecture 3.pdf podcast");
    expect(cleanTitle("🎧🎧", "Cells podcast")).toBe("Cells podcast");
    expect(cleanTitle(null, "Cells podcast")).toBe("Cells podcast");
    expect(cleanTitle({ evil: true }, "Cells podcast")).toBe("Cells podcast");
  });
});

describe("segments", () => {
  const lines = [
    { n: 1, speaker: "sam" as const, text: "Hi, I'm Sam." },
    { n: 2, speaker: "jo" as const, text: "And I'm Jo. Today we talk cells." },
    { n: 3, speaker: "jo" as const, text: "What is a cell?" },
    { n: 4, speaker: "sam" as const, text: "A cell is the unit of life. It has a membrane." },
  ];
  it("splits lines into sentences tagged with their line number, with a gap only when the speaker changes", () => {
    const segs = lineSegments(lines);
    expect(segs.map((s) => [s.part, s.speaker, s.text, s.gapBefore ?? 0])).toEqual([
      ["1", "sam", "Hi, I'm Sam.", 0],
      ["2", "jo", "And I'm Jo.", 350],
      ["2", "jo", "Today we talk cells.", 0],
      ["3", "jo", "What is a cell?", 0],
      ["4", "sam", "A cell is the unit of life.", 350],
      ["4", "sam", "It has a membrane.", 0],
    ]);
    // Offsets point into the line's own text (for marking).
    expect(lines[1].text.slice(segs[2].start, segs[2].end)).toBe("Today we talk cells.");
    expect(firstSegmentOf(segs, 4)).toBe(4);
    expect(firstSegmentOf(segs, 99)).toBe(0);
  });
});

describe("voices", () => {
  const v = (name: string, lang: string, localService = true) => ({ name, lang, voiceURI: name, localService });
  it("gives Sam the first on-device voice and Jo another on-device voice from a different region", () => {
    const voices = [v("Daniel", "en-GB"), v("Arthur", "en-GB"), v("Samantha", "en-US"), v("Google UK", "en-GB", false), v("Thomas", "fr-FR")];
    const p = pickPodcastVoices(voices, "en", null, null);
    expect(p.sam?.name).toBe("Arthur");
    expect(p.jo?.name).toBe("Samantha");
    expect(p.oneVoice).toBe(false);
    expect(p.pitch).toEqual({ sam: 1, jo: 1 });
  });
  it("takes another same-region voice when there's no other region, and never an online one by default", () => {
    const p = pickPodcastVoices([v("Daniel", "en-GB"), v("Arthur", "en-GB"), v("Online", "en-US", false)], "en", null, null);
    expect([p.sam?.name, p.jo?.name]).toEqual(["Arthur", "Daniel"]);
  });
  it("uses saved voices when they're on this device, and falls back silently when they aren't", () => {
    const voices = [v("Daniel", "en-GB"), v("Samantha", "en-US"), v("Google UK", "en-GB", false)];
    expect(pickPodcastVoices(voices, "en", "Samantha", "Google UK")).toMatchObject({ sam: { name: "Samantha" }, jo: { name: "Google UK" }, oneVoice: false });
    expect(pickPodcastVoices(voices, "en", "Gone", "Gone too")).toMatchObject({ sam: { name: "Daniel" }, jo: { name: "Samantha" } });
  });
  it("with one voice (or the same one picked twice), Jo shares it a little higher", () => {
    const one = pickPodcastVoices([v("Daniel", "en-GB"), v("Online", "en-US", false)], "en", null, null);
    expect(one).toMatchObject({ sam: { name: "Daniel" }, jo: { name: "Daniel" }, oneVoice: true, pitch: { sam: 0.9, jo: 1.2 } });
    const same = pickPodcastVoices([v("Daniel", "en-GB"), v("Samantha", "en-US")], "en", "Daniel", "Daniel");
    expect(same.oneVoice).toBe(true);
    expect(pickPodcastVoices([], "en", null, null)).toMatchObject({ sam: null, jo: null, oneVoice: false });
  });
});

describe("prefs and position", () => {
  it("reads podcast prefs defensively, separate from read-aloud's", () => {
    expect(parsePodcastPrefs(null)).toEqual(DEFAULT_PODCAST_PREFS);
    expect(parsePodcastPrefs("not json")).toEqual(DEFAULT_PODCAST_PREFS);
    expect(parsePodcastPrefs("[1]")).toEqual(DEFAULT_PODCAST_PREFS);
    expect(parsePodcastPrefs(JSON.stringify({ samVoiceURI: "a", joVoiceURI: 5, rate: 3, keepAwake: false, seenOneVoice: true })))
      .toEqual({ samVoiceURI: "a", joVoiceURI: null, rate: 1, keepAwake: false, seenOneVoice: true, seenLockNote: false });
    expect(parsePodcastPrefs(JSON.stringify({ rate: 1.5 })).rate).toBe(1.5);
    expect(parsePodcastPrefs(JSON.stringify({ samVoiceURI: "x".repeat(900) })).samVoiceURI).toHaveLength(500);
  });
  it("reads the saved line, clamped to the episode, and when to offer Carry on", () => {
    expect(positionKey("e1")).toBe("studynest:podcast:e1");
    expect(parsePosition(JSON.stringify({ line: 12, finished: false }), 46)).toEqual({ line: 12, finished: false });
    expect(parsePosition(JSON.stringify({ line: 99 }), 46)).toEqual({ line: 46, finished: false });
    expect(parsePosition(JSON.stringify({ line: -3 }), 46)).toEqual({ line: 1, finished: false });
    expect(parsePosition("oops", 46)).toBeNull();
    expect(carriesOn({ line: 12, finished: false })).toBe(true);
    expect(carriesOn({ line: 2, finished: false })).toBe(false);
    expect(carriesOn({ line: 30, finished: true })).toBe(false);
    expect(carriesOn(null)).toBe(false);
  });
});

describe("page range wording for podcasts", async () => {
  const { rangeHint } = await import("@/lib/page-range");
  it("says Sam and Jo skim a wide range rather than 'will be spread'", () => {
    const pages = Array.from({ length: 30 }, () => 2000);
    expect(rangeHint(pages, 0, { from: 1, to: 20 }, "page", 10_000, "Sam and Jo").text).toBe("Sam and Jo will skim pages 1–20, a quick tour of the lot.");
    expect(rangeHint(null, 0, { from: 1, to: 20 }, "page", 10_000, "Sam and Jo").text).toBe("Sam and Jo will skim the pages you pick.");
    expect(rangeHint(pages, 0, { from: 1, to: 3 }, "page", 10_000, "Sam and Jo").text).toBe("Covers every passage on pages 1–3.");
    expect(rangeHint(pages, 0, { from: 1, to: 20 }, "page", 10_000, "Cards").text).toBe("Cards will be spread across pages 1–20, a quick tour of the lot.");
  });
});
