import { describe, expect, it } from "vitest";
import { audioExtFromMime, audioExtFromName, clockText, defaultRecordingName, nameFromFile, sniffAudio, spokenLength } from "./audio";
import { recordingDocument, recordingIntro, recordingNoteTitle } from "./doc";
import { cleanText, hasSpeech, speechSegments, toParagraphs, transcriptText, wordCount } from "./transcript";

const bytes = (...parts: (string | number[])[]) => {
  const out: number[] = [];
  for (const p of parts) out.push(...(typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p));
  while (out.length < 16) out.push(0);
  return new Uint8Array(out);
};

describe("sniffAudio", () => {
  it("recognises each accepted format by its first bytes", () => {
    expect(sniffAudio(bytes("ID3", [4, 0]))).toBe("mp3");
    expect(sniffAudio(bytes([0xff, 0xfb, 0x90, 0x64]))).toBe("mp3");
    expect(sniffAudio(bytes([0, 0, 0, 0x20], "ftypM4A "))).toBe("m4a");
    expect(sniffAudio(bytes("RIFF", [0, 0, 0, 0], "WAVE"))).toBe("wav");
    expect(sniffAudio(bytes([0x1a, 0x45, 0xdf, 0xa3]))).toBe("webm");
    expect(sniffAudio(bytes("OggS"))).toBe("ogg");
    expect(sniffAudio(bytes("fLaC"))).toBe("flac");
  });
  it("refuses anything else, whatever it's called", () => {
    expect(sniffAudio(bytes("%PDF-1.7"))).toBeNull();
    expect(sniffAudio(bytes("<html><script>"))).toBeNull();
    expect(sniffAudio(bytes("RIFF", [0, 0, 0, 0], "AVI "))).toBeNull();
    expect(sniffAudio(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBeNull(); // JPEG
    expect(sniffAudio(new Uint8Array(4))).toBeNull();
    expect(sniffAudio(bytes([0, 0, 0, 0x18], "ftypheic"))).toBeNull(); // iPhone photo
    expect(sniffAudio(bytes([0xff, 0xff, 0xff, 0xff]))).toBeNull(); // sync bits but no valid frame
  });
});

describe("file names and types", () => {
  it("maps names and recorder types to the accepted extensions", () => {
    expect(audioExtFromName("Lecture 3.MP3")).toBe("mp3");
    expect(audioExtFromName("memo.opus")).toBe("ogg");
    expect(audioExtFromName("clip.mp4")).toBeNull();
    expect(audioExtFromName("notes.pdf")).toBeNull();
    expect(audioExtFromMime("audio/webm;codecs=opus")).toBe("webm");
    expect(audioExtFromMime("audio/mp4")).toBe("m4a");
    expect(audioExtFromMime("audio/x-wav")).toBe("wav");
    expect(audioExtFromMime("text/html")).toBeNull();
  });
  it("writes lengths and names", () => {
    expect(clockText(272)).toBe("4:32");
    expect(clockText(600)).toBe("10:00");
    expect(clockText(3725)).toBe("1:02:05");
    expect(spokenLength(222)).toBe("3 minutes 42 seconds");
    expect(spokenLength(60)).toBe("1 minute");
    expect(spokenLength(1)).toBe("1 second");
    expect(defaultRecordingName(new Date(2027, 0, 1, 13, 56))).toBe("Recording 1 Jan, 13:56");
    expect(nameFromFile("week_3_enzymes.m4a")).toBe("week 3 enzymes");
    expect(nameFromFile(".mp3")).toBe("Recording");
  });
});

describe("transcript", () => {
  it("drops silence Whisper made up and repeated loops", () => {
    const segs = [
      { start: 0, end: 4, text: " Enzymes are biological catalysts.", noSpeechProb: 0.01, avgLogprob: -0.2 },
      { start: 4, end: 8, text: " Thanks for watching!", noSpeechProb: 0.5, avgLogprob: -0.9 },
      { start: 8, end: 12, text: " They lower the activation energy.", noSpeechProb: 0.02, avgLogprob: -0.1 },
      { start: 12, end: 16, text: " They lower the activation energy.", noSpeechProb: 0.02, avgLogprob: -0.1 },
      { start: 16, end: 20, text: " hmm", noSpeechProb: 0.9, avgLogprob: -1.2 },
    ];
    expect(speechSegments(segs)).toHaveLength(3);
    expect(transcriptText({ text: "", durationSec: 20, segments: segs })).toBe("Enzymes are biological catalysts. They lower the activation energy.");
  });
  it("keeps a real 'thank you' the model is sure of, and plain text without segments", () => {
    expect(speechSegments([{ start: 0, end: 1, text: "Thank you.", noSpeechProb: 0.01, avgLogprob: -0.1 }])).toHaveLength(1);
    expect(transcriptText({ text: "  Hello \n there\u200b ", durationSec: 2, segments: [] })).toBe("Hello there");
  });
  it("cleans control and direction characters", () => {
    expect(cleanText("a\u202Eb\u0007c")).toBe("abc");
  });
  it("says whether there's speech", () => {
    expect(hasSpeech("you")).toBe(false);
    expect(hasSpeech("Enzymes are proteins that speed up reactions")).toBe(true);
  });
  it("splits into paragraphs at sentence ends, and run-ons at spaces", () => {
    const s = "This is one sentence about cells. ".repeat(40).trim();
    const ps = toParagraphs(s, 200);
    expect(ps.length).toBeGreaterThan(5);
    for (const p of ps) { expect(p.length).toBeLessThanOrEqual(220); expect(p.endsWith(".")).toBe(true); }
    const runOn = "word ".repeat(400).trim();
    expect(toParagraphs(runOn, 200).every((p) => p.length <= 200)).toBe(true);
    expect(toParagraphs(runOn, 200).join(" ")).toBe(runOn);
    expect(toParagraphs("")).toEqual([]);
    expect(wordCount("a b  c")).toBe(3);
  });
});

describe("recordingDocument", () => {
  it("builds a note with summary, key points and the transcript as plain text nodes", () => {
    const doc = recordingDocument({ name: "Enzymes", durationSec: 272, summary: { overview: ["Enzymes speed up reactions."], points: ["They lower activation energy."] }, paragraphs: ["Okay so enzymes.", "<b>not html</b>"] });
    expect(doc.title).toBe("Recording: Enzymes");
    const types = doc.contentJson.content.map((b) => b.type);
    expect(types).toEqual(["paragraph", "heading", "paragraph", "heading", "bulletList", "heading", "paragraph", "paragraph"]);
    expect(doc.contentText.split("\n\n")).toEqual([recordingIntro("Enzymes", 272, true), "Summary", "Enzymes speed up reactions.", "Key points", "They lower activation energy.", "What was said", "Okay so enzymes.", "<b>not html</b>"]);
    expect(JSON.stringify(doc.contentJson)).not.toContain("marks");
    expect(doc.contentText).toContain("(4:32)");
  });
  it("leaves the summary out and says so when there isn't one", () => {
    const doc = recordingDocument({ name: "x", durationSec: 5, summary: null, paragraphs: ["Hello."] });
    expect(doc.contentText).toContain("We couldn't write the summary this time.");
    expect(doc.contentText).not.toContain("Summary\n");
    expect(recordingNoteTitle("y".repeat(300))).toHaveLength(200);
  });
});
