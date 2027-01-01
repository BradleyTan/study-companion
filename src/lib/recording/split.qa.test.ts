import { describe, expect, it } from "vitest";
import { JOB_MAX_PARTS, PART_MAX_BYTES, PART_MAX_SEC, RECORDING_LONG_MAX_SEC } from "../limits/ai";
import { encodeWav16, mp3FrameAt, parseWavHeader, partStarts, PcmToMono, planMp3Parts, planWavParts, wavHeader, wavWay, convertedWavParts, type ByteReader, type WavInfo } from "./split";

// QA (docs/qa/recording-notes.md, "Long recordings"): splitting correctness beyond the developer's
// tests. MP3 parts must start on a real frame, be contiguous, ≤ 10 min and < 24 MB; WAV parts get a
// header that matches their data; the real number of parts for a 2-hour file stays ≤ JOB_MAX_PARTS.

const reader = (b: Uint8Array): ByteReader => async (s, e) => b.slice(s, e);

/** MPEG-1 Layer III frame header bytes (no CRC, no padding). */
function mp3Header(kbpsIndex: number, srIndex: number): Uint8Array {
  return new Uint8Array([0xff, 0xfb, (kbpsIndex << 4) | (srIndex << 2), 0xc4]);
}

/**
 * A synthetic MP3: optional ID3v2 tag, a Xing frame, `frames` audio frames of MPEG-1 Layer III at
 * 32 kHz / 32 kbps (144 bytes, 36 ms each), optional junk in the middle and an ID3v1 tag at the end.
 */
function mp3File(o: { frames: number; id3?: number; junkAfter?: number; id3v1?: boolean; xing?: boolean }): Uint8Array {
  const FRAME = 144;
  const chunks: number[] = [];
  if (o.id3) {
    const size = o.id3 - 10;
    chunks.push(0x49, 0x44, 0x33, 4, 0, 0, (size >> 21) & 0x7f, (size >> 14) & 0x7f, (size >> 7) & 0x7f, size & 0x7f, ...new Array(size).fill(0));
  }
  const frame = (fill: number) => { const f = new Array(FRAME).fill(fill); f.splice(0, 4, ...mp3Header(1, 2)); return f; };
  if (o.xing) { const x = frame(0); "Xing".split("").forEach((c, i) => { x[36 + i] = c.charCodeAt(0); }); chunks.push(...x); }
  for (let i = 0; i < o.frames; i++) {
    chunks.push(...frame(0x55));
    if (o.junkAfter !== undefined && i === o.junkAfter) chunks.push(...new Array(333).fill(0x11), 0xff, 0x00, 0xff);
  }
  if (o.id3v1) chunks.push(0x54, 0x41, 0x47, ...new Array(125).fill(0x20));
  return new Uint8Array(chunks);
}

describe("MP3 splitting (QA)", () => {
  it("25 minutes with ID3v2, a Xing frame, junk mid-stream and ID3v1: 3 contiguous frame-aligned parts of ≤ 10 minutes", async () => {
    const frames = Math.ceil(1500 / 0.036); // 41,667 frames = 25:00.0
    const f = mp3File({ frames, id3: 2048, xing: true, junkAfter: 20_000, id3v1: true });
    const plan = (await planMp3Parts(reader(f), f.byteLength))!;
    expect(plan.parts.length).toBe(3);
    // The Xing frame (it states the whole file's length) is left out: the first part starts on the first audio frame.
    expect(plan.parts[0].start).toBe(2048 + 144);
    for (const [i, p] of plan.parts.entries()) {
      expect(p.sec).toBeLessThanOrEqual(PART_MAX_SEC);
      expect(p.end - p.start).toBeLessThan(PART_MAX_BYTES);
      // Every part starts on a real frame header.
      expect(mp3FrameAt(f, p.start)).not.toBeNull();
      if (i > 0) expect(p.start).toBe(plan.parts[i - 1].end);
    }
    const starts = partStarts(plan.parts.map((p) => p.sec));
    plan.parts.forEach((p, i) => expect(p.startSec).toBeCloseTo(starts[i], 6));
    // The last audio frame is followed by ID3v1 ("TAG"), so it isn't confirmed by a next frame and is dropped (36 ms).
    expect(plan.totalSec).toBeGreaterThan(1500 - 0.1);
    expect(plan.totalSec).toBeLessThanOrEqual(1500.1);
  });

  it("the byte limit cuts parts before 10 minutes when the bitrate is high (custom limit)", async () => {
    const f = mp3File({ frames: 5000 });
    const plan = (await planMp3Parts(reader(f), f.byteLength, { maxSec: PART_MAX_SEC, maxBytes: 100_000 }))!;
    for (const p of plan.parts) expect(p.end - p.start).toBeLessThanOrEqual(100_000);
    expect(plan.parts.length).toBe(Math.ceil((5000 * 144) / Math.floor(100_000 / 144) / 144));
  });

  it("a 2-hour 320 kbps MP3 (288 MB) makes ≤ 16 parts, each < 24 MB and ≤ 10 minutes, within JOB_MAX_PARTS and JOB_MAX_BYTES", async () => {
    // MPEG-1 Layer III, 48 kHz, 320 kbps: 960-byte frames of 24 ms, synthesised on the fly (never held whole).
    const FRAME = 960;
    const frames = (RECORDING_LONG_MAX_SEC / 0.024);
    const size = frames * FRAME;
    const head = mp3Header(14, 1);
    const read: ByteReader = async (s, e) => {
      const out = new Uint8Array(e - s);
      for (let at = Math.ceil(s / FRAME) * FRAME; at < e; at += FRAME) for (let k = 0; k < 4 && at + k < e; k++) out[at + k - s] = head[k];
      return out;
    };
    const plan = (await planMp3Parts(read, size))!;
    // An uploaded file never parks whole in Storage (parts go up just in time, LR-11), so its size has no cap of its own.
    expect(plan.parts.length).toBeGreaterThanOrEqual(12);
    expect(plan.parts.length).toBeLessThanOrEqual(JOB_MAX_PARTS);
    for (const p of plan.parts) {
      expect(p.end - p.start).toBeLessThan(PART_MAX_BYTES);
      expect(p.sec).toBeLessThanOrEqual(PART_MAX_SEC);
    }
    expect(plan.totalSec).toBeCloseTo(RECORDING_LONG_MAX_SEC, 3);
  });

  // Finding LR-6: summing 0.024 s frames in floating point runs a hair past 600 s one frame early,
  // so exactly 2 hours makes 12 parts of 599.976 s and a 13th of 0.288 s. Any recording just over a
  // multiple of 10 minutes gets such a sliver (Groq bills it as 10 s; Whisper tends to invent words
  // on near-silence). Expected: a trailing sliver is folded into the part before (within PART_SLACK_SEC).
  it("finding LR-6: exactly 2 hours of MP3 makes exactly 12 parts, with no sliver at the end", async () => {
    const FRAME = 960;
    const size = (RECORDING_LONG_MAX_SEC / 0.024) * FRAME;
    const head = mp3Header(14, 1);
    const read: ByteReader = async (s, e) => {
      const out = new Uint8Array(e - s);
      for (let at = Math.ceil(s / FRAME) * FRAME; at < e; at += FRAME) for (let k = 0; k < 4 && at + k < e; k++) out[at + k - s] = head[k];
      return out;
    };
    const plan = (await planMp3Parts(read, size))!;
    expect(plan.parts.length).toBe(12);
    expect(Math.min(...plan.parts.map((p) => p.sec))).toBeGreaterThan(5);
  });

  it("returns null for a file with no MPEG audio in it", async () => {
    const junk = new Uint8Array(50_000).fill(0x42);
    expect(await planMp3Parts(reader(junk), junk.byteLength)).toBeNull();
  });
});

/** The parts prepare.ts would make for a WAV of this format and length (same decision as prepareParts). */
function wavPlanFor(info: WavInfo): { count: number; maxBytes: number; maxSec: number; converted: boolean } {
  const plan = planWavParts(info);
  if (wavWay(info) === "slices") {
    return { count: plan.length, maxBytes: Math.max(...plan.map((p) => p.end - p.start + 44)), maxSec: Math.max(...plan.map((p) => p.sec)), converted: false };
  }
  const outRate = Math.min(16_000, info.sampleRate);
  const conv = convertedWavParts(info);
  const maxSec = Math.max(...conv.map((p) => p.sec));
  return { count: conv.length, maxBytes: 44 + Math.ceil(maxSec * outRate) * 2, maxSec, converted: true };
}

describe("WAV splitting (QA)", () => {
  const twoHours = (rate: number, channels: number, bits: number, format: 1 | 3 = 1): WavInfo => {
    const blockAlign = channels * (bits / 8);
    return { format, channels, sampleRate: rate, bitsPerSample: bits, blockAlign, dataOffset: 44, dataBytes: rate * blockAlign * RECORDING_LONG_MAX_SEC };
  };

  it.each([
    ["8 kHz mono 8-bit", twoHours(8000, 1, 8)],
    ["16 kHz mono 16-bit (230 MB, cut as slices)", twoHours(16000, 1, 16)],
    ["22.05 kHz mono 16-bit (317 MB, cut as slices)", twoHours(22050, 1, 16)],
    ["44.1 kHz stereo 16-bit (1.27 GB, converted)", twoHours(44100, 2, 16)],
    ["48 kHz stereo 32-bit float (2.7 GB, converted)", twoHours(48000, 2, 32, 3)],
    ["96 kHz mono 24-bit (converted)", twoHours(96000, 1, 24)],
  ])("a 2-hour %s WAV stays within 16 parts, each < 24 MB and ≤ 10 minutes", (_label, info) => {
    const r = wavPlanFor(info);
    expect(r.count).toBeLessThanOrEqual(JOB_MAX_PARTS);
    expect(r.maxBytes).toBeLessThan(PART_MAX_BYTES);
    expect(r.maxSec).toBeLessThanOrEqual(PART_MAX_SEC);
  });

  it("each part's fresh header states exactly its own data length", () => {
    const info: WavInfo = { format: 1, channels: 2, sampleRate: 44100, bitsPerSample: 16, blockAlign: 4, dataOffset: 44, dataBytes: 44100 * 4 * 900 };
    for (const p of planWavParts(info)) {
      const h = wavHeader(info, p.end - p.start);
      const v = new DataView(h.buffer);
      expect(v.getUint32(40, true)).toBe(p.end - p.start);
      expect(v.getUint32(4, true)).toBe(36 + p.end - p.start);
      expect(v.getUint32(28, true)).toBe(44100 * 4); // byte rate
      expect(v.getUint16(32, true)).toBe(4); // block align
      expect((p.end - p.start) % 4).toBe(0);
    }
  });

  it("an odd-sized chunk before the data is skipped with its pad byte", () => {
    const h = wavHeader({ format: 1, channels: 1, sampleRate: 8000, bitsPerSample: 16 }, 200);
    const odd = new Uint8Array([0x4c, 0x49, 0x53, 0x54, 3, 0, 0, 0, 1, 2, 3, 0]); // 3-byte LIST + pad
    const f = new Uint8Array([...h.subarray(0, 36), ...odd, ...h.subarray(36), ...new Uint8Array(200)]);
    expect(parseWavHeader(f, f.byteLength)).toMatchObject({ dataOffset: 56, dataBytes: 200 });
  });

  it("finding LR-8: metadata over 64 KB before the data chunk is not found in the first 64 KB (falls back to decoding)", () => {
    // prepare.ts reads only the first 64 KB; a WAV with a big bext/LIST/cover chunk first can't be cut by bytes.
    const h = wavHeader({ format: 1, channels: 1, sampleRate: 8000, bitsPerSample: 16 }, 200);
    const bigSize = 70_000;
    const big = new Uint8Array(8 + bigSize);
    big.set([0x4c, 0x49, 0x53, 0x54]);
    new DataView(big.buffer).setUint32(4, bigSize, true);
    const f = new Uint8Array([...h.subarray(0, 36), ...big, ...h.subarray(36), ...new Uint8Array(200)]);
    expect(parseWavHeader(f, f.byteLength)).not.toBeNull();
    expect(parseWavHeader(f.subarray(0, 65536), f.byteLength)).toBeNull();
  });
});

describe("PcmToMono (QA)", () => {
  /** 48 kHz stereo 16-bit PCM bytes of `n` frames, left = right = a ramp. */
  function stereo48(n: number): Uint8Array {
    const b = new Uint8Array(n * 4);
    const v = new DataView(b.buffer);
    for (let i = 0; i < n; i++) { const x = Math.round(Math.sin(i / 20) * 10_000); v.setInt16(i * 4, x, true); v.setInt16(i * 4 + 2, x, true); }
    return b;
  }
  const fmt = { format: 1 as const, channels: 2, bitsPerSample: 16, blockAlign: 4, sampleRate: 48_000 };

  it("gives the same samples whatever the chunk sizes (odd splits mid-frame included)", () => {
    const data = stereo48(48_000);
    const whole = new PcmToMono(fmt);
    const a = [...whole.push(data), ...whole.flush()];
    const chunked = new PcmToMono(fmt);
    const b: number[] = [];
    for (let at = 0, k = 0; at < data.length; k++) { const n = [1, 7, 4097, 333, 65_536][k % 5]; b.push(...chunked.push(data.subarray(at, at + n))); at += n; }
    b.push(...chunked.flush());
    expect(b.length).toBe(a.length);
    expect(b).toEqual(a);
    // 1 second at 48 kHz becomes 1 second at 16 kHz.
    expect(a.length).toBe(16_000);
  });

  it("a converted part's WAV says 16 kHz mono 16-bit and its length matches the samples", () => {
    const w = encodeWav16(new Int16Array(16_000), 16_000);
    const info = parseWavHeader(w, w.byteLength)!;
    expect(info).toMatchObject({ sampleRate: 16_000, channels: 1, bitsPerSample: 16, dataBytes: 32_000 });
  });
});
