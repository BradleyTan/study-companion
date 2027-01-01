import { describe, expect, it } from "vitest";
import { encodeWav16, id3Length, mixToInt16, mp3FrameAt, parseWavHeader, partStarts, pcmPartSamples, PcmToMono, planMp3Parts, planWavParts, splitWay, wavHeader, wavPartsBytes, wavSeconds, type ByteReader } from "./split";

/** A WAV file: header + `frames` frames of the given format (values are a ramp). */
function wavFile(o: { rate: number; channels: number; bits: 8 | 16 | 24 | 32; frames: number; format?: 1 | 3 }) {
  const block = o.channels * (o.bits / 8);
  const data = new Uint8Array(o.frames * block);
  const v = new DataView(data.buffer);
  for (let i = 0; i < o.frames * o.channels; i++) {
    const at = i * (o.bits / 8);
    if (o.bits === 16) v.setInt16(at, (i % 200) * 10, true);
    else if (o.bits === 8) data[at] = 128 + (i % 50);
    else if (o.format === 3) v.setFloat32(at, 0.25, true);
    else if (o.bits === 32) v.setInt32(at, 1 << 20, true);
    else { data[at] = 0; data[at + 1] = 0; data[at + 2] = 0x10; }
  }
  const head = wavHeader({ format: o.format ?? 1, channels: o.channels, sampleRate: o.rate, bitsPerSample: o.bits }, data.byteLength);
  const out = new Uint8Array(head.byteLength + data.byteLength);
  out.set(head);
  out.set(data, head.byteLength);
  return out;
}

const reader = (b: Uint8Array): ByteReader => async (s, e) => b.slice(s, e);

describe("WAV", () => {
  it("reads the header, including an extra chunk before the data", () => {
    const f = wavFile({ rate: 8000, channels: 2, bits: 16, frames: 800 });
    const info = parseWavHeader(f, f.byteLength)!;
    expect(info).toMatchObject({ format: 1, channels: 2, sampleRate: 8000, bitsPerSample: 16, blockAlign: 4, dataOffset: 44, dataBytes: 3200 });
    expect(wavSeconds(info)).toBeCloseTo(0.1);
    // A LIST chunk before data.
    const list = new Uint8Array([0x4c, 0x49, 0x53, 0x54, 4, 0, 0, 0, 1, 2, 3, 4]);
    const withList = new Uint8Array([...f.subarray(0, 36), ...list, ...f.subarray(36)]);
    expect(parseWavHeader(withList, withList.byteLength)).toMatchObject({ dataOffset: 56, dataBytes: 3200 });
  });

  it("treats a data size of 0 or past the end as 'to the end of the file' (whole frames only)", () => {
    const f = wavFile({ rate: 8000, channels: 1, bits: 16, frames: 100 });
    const v = new DataView(f.buffer);
    v.setUint32(40, 0, true);
    expect(parseWavHeader(f, f.byteLength)!.dataBytes).toBe(200);
    v.setUint32(40, 0xffffffff, true);
    expect(parseWavHeader(f, f.byteLength + 1)!.dataBytes).toBe(200);
  });

  it("refuses what it can't cut", () => {
    expect(parseWavHeader(new Uint8Array(20), 20)).toBeNull();
    const f = wavFile({ rate: 8000, channels: 1, bits: 16, frames: 10 });
    new DataView(f.buffer).setUint16(20, 2, true); // ADPCM
    expect(parseWavHeader(f, f.byteLength)).toBeNull();
  });

  it("cuts into parts of at most 10 minutes and under the byte limit, at frame boundaries", () => {
    // 25 minutes of 8 kHz mono 8-bit: three parts (10, 10, 5 minutes).
    const info = { format: 1 as const, channels: 1, sampleRate: 8000, bitsPerSample: 8, blockAlign: 1, dataOffset: 44, dataBytes: 8000 * 1500 };
    const parts = planWavParts(info);
    expect(parts.map((p) => p.sec)).toEqual([600, 600, 300]);
    expect(partStarts(parts.map((p) => p.sec))).toEqual([0, 600, 1200]);
    expect(parts[0]).toMatchObject({ start: 44, end: 44 + 4_800_000, startSec: 0 });
    expect(parts[2].end).toBe(44 + 12_000_000);
    // 44.1 kHz stereo 16-bit: 10 minutes is 105 MB, so parts are shorter.
    const big = { format: 1 as const, channels: 2, sampleRate: 44100, bitsPerSample: 16, blockAlign: 4, dataOffset: 44, dataBytes: 44100 * 4 * 1200 };
    const bigParts = planWavParts(big);
    expect(bigParts.length).toBeGreaterThan(2);
    for (const p of bigParts) {
      expect(p.end - p.start + 44).toBeLessThan(24 * 1024 * 1024);
      expect((p.end - p.start) % 4).toBe(0);
    }
    expect(bigParts.reduce((s, p) => s + p.sec, 0)).toBeCloseTo(1200);
    expect(wavPartsBytes(bigParts)).toBe(big.dataBytes + 44 * bigParts.length);
  });

  it("writes a header a WAV reader accepts", () => {
    const h = wavHeader({ format: 1, channels: 1, sampleRate: 16000, bitsPerSample: 16 }, 320);
    const info = parseWavHeader(new Uint8Array([...h, ...new Uint8Array(320)]), 364)!;
    expect(info).toMatchObject({ sampleRate: 16000, channels: 1, dataBytes: 320, dataOffset: 44 });
  });
});

describe("PcmToMono", () => {
  it("turns 48 kHz stereo into 16 kHz mono, a third of the samples, chunk by chunk", () => {
    const f = wavFile({ rate: 48000, channels: 2, bits: 16, frames: 48000 });
    const info = parseWavHeader(f, f.byteLength)!;
    const conv = new PcmToMono(info);
    expect(conv.outRate).toBe(16000);
    let n = 0;
    // Odd chunk sizes split frames across pushes.
    for (let at = info.dataOffset; at < f.byteLength; at += 7777) n += conv.push(f.subarray(at, Math.min(f.byteLength, at + 7777))).length;
    n += conv.flush().length;
    expect(n).toBeGreaterThanOrEqual(15999);
    expect(n).toBeLessThanOrEqual(16001);
  });

  it("averages the channels and reads 8, 24, 32-bit and float samples", () => {
    const s8 = new PcmToMono({ format: 1, channels: 1, bitsPerSample: 8, blockAlign: 1, sampleRate: 16000 });
    expect([...s8.push(new Uint8Array([128, 255, 0]))]).toEqual([0, 32511, -32767]);
    const st = new PcmToMono({ format: 1, channels: 2, bitsPerSample: 16, blockAlign: 4, sampleRate: 8000 });
    expect(st.outRate).toBe(8000); // never upsampled
    const b = new Uint8Array(4);
    new DataView(b.buffer).setInt16(0, 16384, true);
    new DataView(b.buffer).setInt16(2, -16384, true);
    expect([...st.push(b)]).toEqual([0]);
    const f32 = wavFile({ rate: 16000, channels: 1, bits: 32, frames: 4, format: 3 });
    expect([...new PcmToMono(parseWavHeader(f32, f32.byteLength)!).push(f32.subarray(44))]).toEqual([8192, 8192, 8192, 8192]);
    const i24 = wavFile({ rate: 16000, channels: 1, bits: 24, frames: 2 });
    expect([...new PcmToMono(parseWavHeader(i24, i24.byteLength)!).push(i24.subarray(44))]).toEqual([4096, 4096]);
  });

  it("makes mono 16-bit WAV parts from decoded samples", () => {
    const mono = mixToInt16([new Float32Array([0.5, -0.5]), new Float32Array([0.5, 0.5])], 0, 2);
    expect([...mono]).toEqual([16384, 0]);
    const w = encodeWav16(mono, 16000);
    expect(parseWavHeader(w, w.byteLength)).toMatchObject({ sampleRate: 16000, channels: 1, bitsPerSample: 16, dataBytes: 4 });
    expect(pcmPartSamples(16000)).toBe(9_600_000); // 10 minutes is 19.2 MB, under 24 MB
  });
});

// MPEG-1 Layer III, 128 kbps, 44.1 kHz, no padding: 417 bytes, 1152 samples (26.1 ms).
const FRAME = (() => { const f = new Uint8Array(417); f.set([0xff, 0xfb, 0x90, 0x00]); return f; })();
function mp3(frames: number, opts: { id3?: boolean; xing?: boolean; junkAt?: number } = {}) {
  const parts: Uint8Array[] = [];
  if (opts.id3) parts.push(new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 20]), new Uint8Array(20));
  if (opts.xing) { const x = FRAME.slice(); x.set([0x58, 0x69, 0x6e, 0x67], 36); parts.push(x); }
  for (let i = 0; i < frames; i++) {
    if (opts.junkAt === i) parts.push(new Uint8Array([0xff, 0xfb, 1, 2, 3, 0xff, 0x00, 9]));
    parts.push(FRAME);
  }
  const out = new Uint8Array(parts.reduce((s, p) => s + p.byteLength, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.byteLength; }
  return out;
}

describe("MP3", () => {
  it("reads frame headers", () => {
    expect(mp3FrameAt(FRAME, 0)).toEqual({ length: 417, samples: 1152, sampleRate: 44100, version: 1, layer: 3 });
    expect(mp3FrameAt(new Uint8Array([0xff, 0xfb, 0xf0, 0]), 0)).toBeNull(); // bad bitrate
    expect(mp3FrameAt(new Uint8Array([0xff, 0xf3, 0x40, 0]), 0)).toMatchObject({ version: 2, samples: 576, sampleRate: 22050 });
    expect(id3Length(new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 1, 0]))).toBe(138);
  });

  it("cuts at frame boundaries by time, skipping the ID3 tag and the Xing frame", async () => {
    const file = mp3(100, { id3: true, xing: true });
    const plan = (await planMp3Parts(reader(file), file.byteLength, { maxSec: 1, maxBytes: 1e9 }))!;
    const frameSec = 1152 / 44100;
    expect(plan.totalSec).toBeCloseTo(100 * frameSec);
    // 38 frames fit in a second.
    expect(plan.parts.map((p) => Math.round(p.sec / frameSec))).toEqual([38, 38, 24]);
    expect(plan.parts[0].start).toBe(30 + 417); // after the tag and the Xing frame
    for (const p of plan.parts) expect(mp3FrameAt(file, p.start)).not.toBeNull();
    expect(plan.parts[1].startSec).toBeCloseTo(38 * frameSec);
    expect(plan.parts.at(-1)!.end).toBe(file.byteLength);
  });

  it("cuts by bytes too, and finds its way past junk between frames", async () => {
    const file = mp3(50, { junkAt: 10 });
    const plan = (await planMp3Parts(reader(file), file.byteLength, { maxSec: 1000, maxBytes: 417 * 20 }))!;
    // The frame just before the junk isn't followed by a frame, so it isn't counted (its bytes stay in the part).
    expect(plan.totalSec).toBeCloseTo(49 * 1152 / 44100);
    for (const p of plan.parts) {
      expect(p.end - p.start).toBeLessThanOrEqual(417 * 20 + 8);
      expect(mp3FrameAt(file, p.start)).not.toBeNull();
    }
    expect(plan.parts.reduce((s, p) => s + p.sec, 0)).toBeCloseTo(plan.totalSec);
  });

  it("is null for something that isn't MP3", async () => {
    const junk = new Uint8Array(5000).fill(7);
    expect(await planMp3Parts(reader(junk), junk.byteLength)).toBeNull();
  });
});

describe("splitWay", () => {
  it("cuts MP3 and WAV by bytes and decodes the rest", () => {
    expect(splitWay("mp3")).toBe("mp3");
    expect(splitWay("wav")).toBe("wav");
    for (const e of ["m4a", "webm", "ogg", "flac"]) expect(splitWay(e)).toBe("decode");
  });
});
