// Long recordings (recording-notes.md 6.1, 6.4): cutting a recording into parts in the browser, so
// the whole file is never uploaded. A part is up to 10 minutes and under 24 MB. Pure: no DOM, no
// network. The browser reads files through a `ByteReader` (Blob.slice), so a long file is never
// loaded whole; tests read from memory.
//
// - WAV: the PCM data is cut at sample-frame boundaries and each part gets a fresh 44-byte header.
//   A WAV too big to park in Storage whole is turned into 16 kHz mono 16-bit on the way (PcmToMono).
// - MP3: cut at validated MPEG frame boundaries (a frame header followed by another one), without
//   decoding. The Xing/Info/VBRI frame is left out, because it states the whole file's length.
// - Anything else is decoded by the browser (computer only) and handed here as PCM (encodeWav16).
import { JOB_MAX_PARTS, PART_MAX_BYTES, PART_MAX_SEC } from "../limits/ai";

export type ByteReader = (start: number, end: number) => Promise<Uint8Array>;
/** A part as a byte range of the original file, with its start time and length in the recording. */
export type BytePart = { start: number; end: number; startSec: number; sec: number };
export type PartLimits = { maxSec: number; maxBytes: number };
export const PART_LIMITS: PartLimits = { maxSec: PART_MAX_SEC, maxBytes: PART_MAX_BYTES };
/**
 * A last part shorter than this is a "sliver" (QA LR-6): Groq bills every request as at least 10 s
 * and Whisper tends to invent words on a few seconds of near-silence. The last two parts are then
 * shared out evenly instead.
 */
export const SLIVER_SEC = 30;
/** Floating-point room when adding up frame lengths (0.024 s frames must make exactly 600 s). */
const EPS = 1e-6;
const tidy = (sec: number) => Math.round(sec * 1e6) / 1e6;
/** Sliver size for these limits (tests use tiny parts). */
const sliverFor = (limits: PartLimits) => Math.min(SLIVER_SEC, limits.maxSec / 10);

/** Rate the decoded and converted parts are written at: what Whisper works at, and 10 minutes is 19.2 MB. */
export const TARGET_RATE = 16_000;
export const WAV_HEADER_BYTES = 44;

// ---- WAV ------------------------------------------------------------------------------------

export type WavInfo = {
  /** 1 = integer PCM, 3 = float. */
  format: 1 | 3;
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  /** Bytes per sample frame (all channels). */
  blockAlign: number;
  dataOffset: number;
  dataBytes: number;
};

const u16 = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8);
const u32 = (b: Uint8Array, at: number) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16)) + b[at + 3] * 0x1000000;
const ascii = (b: Uint8Array, at: number, len: number) => String.fromCharCode(...b.subarray(at, at + len));

/**
 * The format and data range of a WAV file, from its first bytes (64 KB is plenty); null when it
 * isn't PCM or float WAV this can cut. A data size of 0 or past the end (a recording that was
 * never finalised) means "to the end of the file".
 */
export function parseWavHeader(head: Uint8Array, fileSize: number): WavInfo | null {
  if (head.byteLength < 12 || ascii(head, 0, 4) !== "RIFF" || ascii(head, 8, 4) !== "WAVE") return null;
  let at = 12;
  let fmt: Omit<WavInfo, "dataOffset" | "dataBytes"> | null = null;
  while (at + 8 <= head.byteLength) {
    const id = ascii(head, at, 4);
    const size = u32(head, at + 4);
    const body = at + 8;
    if (id === "fmt ") {
      if (body + 16 > head.byteLength) return null;
      let format = u16(head, body);
      const channels = u16(head, body + 2);
      const sampleRate = u32(head, body + 4);
      const blockAlign = u16(head, body + 12);
      const bitsPerSample = u16(head, body + 14);
      // WAVE_FORMAT_EXTENSIBLE: the real format is the first two bytes of the sub-format GUID.
      if (format === 0xfffe && size >= 40 && body + 26 <= head.byteLength) format = u16(head, body + 24);
      const intOk = format === 1 && [8, 16, 24, 32].includes(bitsPerSample);
      const floatOk = format === 3 && bitsPerSample === 32;
      if (!(intOk || floatOk) || channels < 1 || channels > 8 || sampleRate < 1000 || sampleRate > 384_000) return null;
      if (blockAlign !== channels * (bitsPerSample / 8)) return null;
      fmt = { format: format as 1 | 3, channels, sampleRate, bitsPerSample, blockAlign };
    } else if (id === "data") {
      if (!fmt) return null;
      const room = Math.max(0, fileSize - body);
      const dataBytes = size === 0 || size > room ? room : size;
      return { ...fmt, dataOffset: body, dataBytes: dataBytes - (dataBytes % fmt.blockAlign) };
    }
    at = body + size + (size % 2);
  }
  return null;
}

export const wavSeconds = (info: Pick<WavInfo, "dataBytes" | "blockAlign" | "sampleRate">) => info.dataBytes / info.blockAlign / info.sampleRate;

/** A plain 44-byte WAV header for `dataBytes` of PCM (or float) data. */
export function wavHeader(f: { format: 1 | 3; channels: number; sampleRate: number; bitsPerSample: number }, dataBytes: number): Uint8Array {
  const b = new Uint8Array(WAV_HEADER_BYTES);
  const v = new DataView(b.buffer);
  const put = (at: number, s: string) => { for (let i = 0; i < s.length; i++) b[at + i] = s.charCodeAt(i); };
  const block = f.channels * (f.bitsPerSample / 8);
  put(0, "RIFF"); v.setUint32(4, 36 + dataBytes, true); put(8, "WAVE");
  put(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, f.format, true); v.setUint16(22, f.channels, true);
  v.setUint32(24, f.sampleRate, true); v.setUint32(28, f.sampleRate * block, true); v.setUint16(32, block, true); v.setUint16(34, f.bitsPerSample, true);
  put(36, "data"); v.setUint32(40, dataBytes, true);
  return b;
}

/** Cuts a WAV's data into parts at sample-frame boundaries (each part then gets its own header). */
export function planWavParts(info: WavInfo, limits: PartLimits = PART_LIMITS): BytePart[] {
  const totalFrames = Math.floor(info.dataBytes / info.blockAlign);
  const perPart = Math.max(1, Math.min(Math.floor(limits.maxSec * info.sampleRate), Math.floor((limits.maxBytes - WAV_HEADER_BYTES - 1) / info.blockAlign)));
  const cuts: number[] = [];
  for (let f = 0; f < totalFrames; f += perPart) cuts.push(f);
  cuts.push(totalFrames);
  // No sliver at the end: the last two parts share the frames evenly (both stay within the limits).
  const n = cuts.length - 1;
  if (n >= 2 && (cuts[n] - cuts[n - 1]) / info.sampleRate < sliverFor(limits)) cuts[n - 1] = cuts[n - 2] + Math.ceil((cuts[n] - cuts[n - 2]) / 2);
  const parts: BytePart[] = [];
  for (let i = 0; i < n; i++) {
    const f = cuts[i];
    const m = cuts[i + 1] - f;
    parts.push({ start: info.dataOffset + f * info.blockAlign, end: info.dataOffset + (f + m) * info.blockAlign, startSec: f / info.sampleRate, sec: m / info.sampleRate });
  }
  return parts;
}

/**
 * How prepare.ts makes a WAV's parts: slices of the file with fresh headers (nothing decoded) when
 * that fits in 16 parts, otherwise turned into 16 kHz mono one part at a time as it's uploaded.
 */
export function wavWay(info: WavInfo): "slices" | "convert" {
  return planWavParts(info).length <= JOB_MAX_PARTS ? "slices" : "convert";
}

/** The input frames part `index` of a converted WAV covers, and its length (10 minutes at 16 kHz per part). */
export function convertedWavParts(info: Pick<WavInfo, "dataBytes" | "blockAlign" | "sampleRate">): { fromFrame: number; toFrame: number; sec: number }[] {
  const frames = Math.floor(info.dataBytes / info.blockAlign);
  const outRate = Math.min(TARGET_RATE, info.sampleRate);
  const perOut = pcmPartSamples(outRate);
  const perIn = Math.floor(perOut * (info.sampleRate / outRate));
  const cuts: number[] = [];
  for (let f = 0; f < frames; f += perIn) cuts.push(f);
  cuts.push(frames);
  const n = cuts.length - 1;
  if (n >= 2 && (cuts[n] - cuts[n - 1]) / info.sampleRate < SLIVER_SEC) cuts[n - 1] = cuts[n - 2] + Math.ceil((cuts[n] - cuts[n - 2]) / 2);
  const out: { fromFrame: number; toFrame: number; sec: number }[] = [];
  for (let i = 0; i < n; i++) out.push({ fromFrame: cuts[i], toFrame: cuts[i + 1], sec: (cuts[i + 1] - cuts[i]) / info.sampleRate });
  return out;
}

/** The WAV bytes a part would park in Storage, all parts together (to decide whether to convert first). */
export function wavPartsBytes(parts: BytePart[]): number {
  return parts.reduce((sum, p) => sum + WAV_HEADER_BYTES + (p.end - p.start), 0);
}

/**
 * Turns interleaved PCM of any supported WAV format into mono 16-bit at `outRate` (or the input's
 * own rate when that is lower), chunk by chunk, keeping only a few samples between chunks. The
 * resampling is a box filter (the average of the input samples each output sample covers), which is
 * plenty for speech and cheap enough for a phone.
 */
export class PcmToMono {
  readonly outRate: number;
  private readonly step: number;
  private rest = new Uint8Array(0);
  /** Mono input samples not yet used, starting at input index `base`. */
  private buf = new Float32Array(0);
  private base = 0;
  /** Input position (in samples) of the next output sample's window start. */
  private t = 0;

  constructor(private readonly f: Pick<WavInfo, "format" | "channels" | "bitsPerSample" | "blockAlign" | "sampleRate">, outRate = TARGET_RATE) {
    this.outRate = Math.min(outRate, f.sampleRate);
    this.step = f.sampleRate / this.outRate;
  }

  private sample(b: Uint8Array, v: DataView, at: number): number {
    switch (this.f.bitsPerSample) {
      case 8: return (b[at] - 128) / 128;
      case 16: return v.getInt16(at, true) / 32768;
      case 24: { const x = b[at] | (b[at + 1] << 8) | (b[at + 2] << 16); return ((x & 0x800000) ? x - 0x1000000 : x) / 8388608; }
      default: return this.f.format === 3 ? v.getFloat32(at, true) : v.getInt32(at, true) / 2147483648;
    }
  }

  private mono(bytes: Uint8Array): Float32Array {
    const all = this.rest.byteLength ? concat(this.rest, bytes) : bytes;
    const frames = Math.floor(all.byteLength / this.f.blockAlign);
    this.rest = all.slice(frames * this.f.blockAlign);
    const v = new DataView(all.buffer, all.byteOffset, all.byteLength);
    const width = this.f.bitsPerSample / 8;
    const out = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
      let s = 0;
      const at = i * this.f.blockAlign;
      for (let c = 0; c < this.f.channels; c++) s += this.sample(all, v, at + c * width);
      out[i] = s / this.f.channels;
    }
    return out;
  }

  /** Feeds the next bytes of the data chunk; returns the output samples they complete. */
  push(bytes: Uint8Array): Int16Array {
    const m = this.mono(bytes);
    const joined = new Float32Array(this.buf.length + m.length);
    joined.set(this.buf);
    joined.set(m, this.buf.length);
    this.buf = joined;
    return this.drain(false);
  }

  /** The last output samples, once the data has all been pushed. */
  flush(): Int16Array {
    return this.drain(true);
  }

  private drain(final: boolean): Int16Array {
    const end = this.base + this.buf.length;
    const out: number[] = [];
    while (true) {
      const from = this.t;
      const to = from + this.step;
      if (to > end && !(final && from < end)) break;
      const a = Math.max(Math.floor(from), this.base);
      const z = Math.min(Math.max(a + 1, Math.floor(to)), end);
      let s = 0;
      for (let i = a; i < z; i++) s += this.buf[i - this.base];
      const x = s / Math.max(1, z - a);
      out.push(Math.max(-32768, Math.min(32767, Math.round(x * 32767))));
      this.t = to;
    }
    // Keep only the samples the next output still needs.
    const keep = Math.max(this.base, Math.floor(this.t));
    this.buf = this.buf.slice(keep - this.base);
    this.base = keep;
    return Int16Array.from(out);
  }
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a);
  out.set(b, a.byteLength);
  return out;
}

/** A mono 16-bit WAV file from samples (the decoded and converted parts). */
export function encodeWav16(samples: Int16Array, sampleRate: number): Uint8Array {
  const out = new Uint8Array(WAV_HEADER_BYTES + samples.length * 2);
  out.set(wavHeader({ format: 1, channels: 1, sampleRate, bitsPerSample: 16 }, samples.length * 2));
  const v = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) v.setInt16(WAV_HEADER_BYTES + i * 2, samples[i], true);
  return out;
}

/** Mixes decoded channels (Web Audio's float samples) down to mono 16-bit for samples [from, to). */
export function mixToInt16(channels: Float32Array[], from: number, to: number): Int16Array {
  const out = new Int16Array(Math.max(0, to - from));
  const n = channels.length || 1;
  for (let i = 0; i < out.length; i++) {
    let s = 0;
    for (const ch of channels) s += ch[from + i] ?? 0;
    out[i] = Math.max(-32768, Math.min(32767, Math.round((s / n) * 32767)));
  }
  return out;
}

/** Samples per part of mono 16-bit audio at `rate`: 10 minutes, or fewer to stay under the byte limit. */
export function pcmPartSamples(rate: number, limits: PartLimits = PART_LIMITS): number {
  return Math.max(1, Math.min(Math.floor(limits.maxSec * rate), Math.floor((limits.maxBytes - WAV_HEADER_BYTES) / 2)));
}

// ---- MP3 --------------------------------------------------------------------------------------

const BITRATES: Record<string, number[]> = {
  "1-1": [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  "1-2": [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  "1-3": [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  "2-1": [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  "2-2": [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const RATES: Record<number, number[]> = { 1: [44100, 48000, 32000], 2: [22050, 24000, 16000], 25: [11025, 12000, 8000] };

export type Mp3Frame = { length: number; samples: number; sampleRate: number; /** 1, 2 or 25 (MPEG 2.5). */ version: number; layer: number };

/** The MPEG audio frame whose header starts at `at`, or null when there isn't a valid header there. */
export function mp3FrameAt(b: Uint8Array, at: number): Mp3Frame | null {
  if (at < 0 || at + 4 > b.byteLength || b[at] !== 0xff || (b[at + 1] & 0xe0) !== 0xe0) return null;
  const vBits = (b[at + 1] >> 3) & 3;
  const lBits = (b[at + 1] >> 1) & 3;
  const brIndex = b[at + 2] >> 4;
  const srIndex = (b[at + 2] >> 2) & 3;
  if (vBits === 1 || lBits === 0 || brIndex === 0 || brIndex === 15 || srIndex === 3) return null;
  const version = vBits === 3 ? 1 : vBits === 2 ? 2 : 25;
  const layer = 4 - lBits;
  const pad = (b[at + 2] >> 1) & 1;
  const kbps = BITRATES[version === 1 ? `1-${layer}` : layer === 1 ? "2-1" : "2-2"][brIndex];
  const sampleRate = RATES[version][srIndex];
  let length: number;
  let samples: number;
  if (layer === 1) { length = (Math.floor((12 * kbps * 1000) / sampleRate) + pad) * 4; samples = 384; }
  else if (layer === 3 && version !== 1) { length = Math.floor((72 * kbps * 1000) / sampleRate) + pad; samples = 576; }
  else { length = Math.floor((144 * kbps * 1000) / sampleRate) + pad; samples = 1152; }
  return length >= 24 ? { length, samples, sampleRate, version, layer } : null;
}

/** An ID3v2 tag's full length at the start of a file (0 when there isn't one). */
export function id3Length(b: Uint8Array): number {
  if (b.byteLength < 10 || ascii(b, 0, 3) !== "ID3") return 0;
  const size = ((b[6] & 0x7f) << 21) | ((b[7] & 0x7f) << 14) | ((b[8] & 0x7f) << 7) | (b[9] & 0x7f);
  return 10 + size + ((b[5] & 0x10) ? 10 : 0);
}

/** Whether the frame at `at` is a Xing/Info/VBRI header frame (no audio; it states the whole file's length). */
export function isVbrHeaderFrame(b: Uint8Array, at: number, frame: Mp3Frame): boolean {
  const end = Math.min(b.byteLength, at + Math.min(frame.length, 64));
  const text = ascii(b, at + 4, Math.max(0, end - at - 4));
  return text.includes("Xing") || text.includes("Info") || text.includes("VBRI");
}

const WINDOW = 1 << 20;
const RESYNC_MAX = 256 * 1024;

/**
 * Plans MP3 parts by walking its frames. A frame counts only when the next one follows it (or it
 * ends the file), so a stray 0xFF in the audio never starts a part. Parts always start on a frame.
 * Null when no MPEG audio is found.
 */
export async function planMp3Parts(read: ByteReader, size: number, limits: PartLimits = PART_LIMITS): Promise<{ parts: BytePart[]; totalSec: number } | null> {
  let bufStart = 0;
  let buf: Uint8Array = new Uint8Array(0);
  const ensure = async (from: number, need: number) => {
    if (from >= bufStart && from + need <= bufStart + buf.byteLength) return;
    bufStart = from;
    buf = await read(from, Math.min(size, from + Math.max(need, WINDOW)));
  };
  const frameAt = async (pos: number): Promise<Mp3Frame | null> => {
    await ensure(pos, 4);
    const f = mp3FrameAt(buf, pos - bufStart);
    if (!f) return null;
    if (size - (pos + f.length) < 4) return f; // the last frame (or a cut-short one) ends the file
    await ensure(pos, f.length + 4);
    const next = mp3FrameAt(buf, pos + f.length - bufStart);
    return next && next.version === f.version && next.layer === f.layer && next.sampleRate === f.sampleRate ? f : null;
  };

  await ensure(0, 10);
  let pos = id3Length(buf);
  const parts: BytePart[] = [];
  let partStart = -1;
  let partSec = 0;
  let total = 0;
  let first = true;
  // Frame starts and lengths of the part being built and the one before, to share out a sliver.
  let cur: { pos: number; sec: number }[] = [];
  let prev: { pos: number; sec: number }[] = [];
  while (pos < size) {
    let f = await frameAt(pos);
    if (!f) {
      // Lost the frames (junk, a tag, a damaged bit): look ahead for the next real frame.
      let found = -1;
      for (let p = pos + 1; p < Math.min(size, pos + RESYNC_MAX); p++) {
        await ensure(p, 4);
        if (buf[p - bufStart] !== 0xff) continue;
        if (await frameAt(p)) { found = p; break; }
      }
      if (found < 0) break;
      pos = found;
      f = (await frameAt(pos))!;
    }
    if (first) {
      first = false;
      await ensure(pos, Math.min(f.length, 64));
      if (isVbrHeaderFrame(buf, pos - bufStart, f)) { pos += f.length; continue; }
    }
    const sec = f.samples / f.sampleRate;
    if (partStart < 0) partStart = pos;
    else if (partSec + sec > limits.maxSec + EPS || pos + f.length - partStart > limits.maxBytes) {
      parts.push({ start: partStart, end: pos, startSec: tidy(total - partSec), sec: tidy(partSec) });
      partStart = pos;
      partSec = 0;
      prev = cur;
      cur = [];
    }
    cur.push({ pos, sec });
    partSec += sec;
    total += sec;
    pos += f.length;
  }
  if (partStart < 0) return null;
  const end = Math.min(size, pos);
  parts.push({ start: partStart, end, startSec: tidy(total - partSec), sec: tidy(partSec) });
  // A sliver at the end (QA LR-6): the last two parts share their frames evenly by time, if the
  // second half still fits in a part's bytes (the first half is part of a part that already fitted).
  if (parts.length >= 2 && partSec < sliverFor(limits) && prev.length) {
    const frames = [...prev, ...cur];
    const both = parts[parts.length - 2].sec + partSec;
    let acc = 0;
    let k = 0;
    while (k < frames.length - 1 && acc + frames[k].sec <= both / 2 + EPS) acc += frames[k++].sec;
    const cut = frames[k].pos;
    if (k > 0 && end - cut <= limits.maxBytes) {
      const a = parts[parts.length - 2];
      parts.splice(parts.length - 2, 2, { start: a.start, end: cut, startSec: a.startSec, sec: tidy(acc) }, { start: cut, end, startSec: tidy(a.startSec + acc), sec: tidy(both - acc) });
    }
  }
  return { parts, totalSec: tidy(total) };
}

// ---- Which way a file goes -----------------------------------------------------------------------

/** How the browser cuts a file of this type: by bytes (MP3, WAV) or by decoding it first. */
export function splitWay(ext: string): "mp3" | "wav" | "decode" {
  return ext === "mp3" ? "mp3" : ext === "wav" ? "wav" : "decode";
}

/** Start times of parts of these lengths (0:00, 10:00, 20:00…). */
export function partStarts(secs: number[]): number[] {
  const out: number[] = [];
  let t = 0;
  for (const s of secs) { out.push(t); t += s; }
  return out;
}
