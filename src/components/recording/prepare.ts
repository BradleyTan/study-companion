"use client";
// Long recordings (recording-notes.md 6.4): cutting an uploaded file into parts in the browser. MP3
// and WAV are cut by their bytes (read with Blob.slice, a window at a time, so a long file is never
// loaded whole; works on phones). A WAV that would make more than 16 parts is turned into 16 kHz
// mono, one part at a time as it's uploaded. M4A, WebM, OGG and FLAC are decoded by the browser at
// 16 kHz (computer only) and written out as WAV parts, one part at a time. The cutting itself is pure
// (src/lib/recording/split.ts).
//
// A file's parts are made only when they're uploaded (QA LR-11: at most 2 wait in Storage), so a
// prepared file is a PartSource: the parts' lengths up front, and each part's bytes on demand.
import type { AudioExt } from "@/lib/recording/audio";
import {
  convertedWavParts, encodeWav16, mixToInt16, parseWavHeader, pcmPartSamples, PcmToMono, planMp3Parts, planWavParts, splitWay, TARGET_RATE, wavHeader, wavWay,
  type ByteReader, type WavInfo,
} from "@/lib/recording/split";

/** A recording's parts: their lengths now, their bytes when each is uploaded. */
export type PartSource = { ext: AudioExt; secs: number[]; sizes: number[]; get: (index: number) => Promise<Blob> };
export type Prepared = { ok: true; source: PartSource } | { ok: false; reason: "bad_file" | "prepare_failed" | "cancelled" };

const READ_CHUNK = 1 << 20;
/** How far into a WAV to look for its data chunk, a piece at a time (big metadata chunks come first in some files, QA LR-8). */
const WAV_HEAD_MAX = 16 << 20;
const reader = (file: Blob): ByteReader => async (start, end) => new Uint8Array(await file.slice(start, end).arrayBuffer());
const yieldNow = () => new Promise<void>((r) => setTimeout(r, 0));

/** Parts already in memory (a recording made in StudyNest). */
export function sourceFromBlobs(parts: { blob: Blob; sec: number }[], ext: AudioExt): PartSource {
  return { ext, secs: parts.map((p) => p.sec), sizes: parts.map((p) => p.blob.size), get: async (i) => parts[i].blob };
}

/**
 * Finds a WAV's format and data chunk, walking the chunks with small reads, so a big `LIST`, `bext`
 * or cover-art chunk before the data doesn't force a full decode (QA LR-8).
 */
async function readWavInfo(file: Blob): Promise<WavInfo | null> {
  const read = reader(file);
  const head = await read(0, Math.min(file.size, 65536));
  const quick = parseWavHeader(head, file.size);
  if (quick) return quick;
  if (head.byteLength < 12) return null;
  // Rebuild a small header from the chunks that matter: RIFF/WAVE, fmt, then data.
  let at = 12;
  let fmt: Uint8Array | null = null;
  while (at + 8 <= Math.min(file.size, WAV_HEAD_MAX)) {
    const h = await read(at, at + 8);
    const id = String.fromCharCode(...h.subarray(0, 4));
    const size = (h[4] | (h[5] << 8) | (h[6] << 16)) + h[7] * 0x1000000;
    if (id === "fmt ") fmt = await read(at, at + 8 + Math.min(size, 64));
    else if (id === "data") {
      if (!fmt) return null;
      const riff = head.subarray(0, 12);
      const fake = new Uint8Array(riff.byteLength + fmt.byteLength + 8);
      fake.set(riff, 0);
      fake.set(fmt, riff.byteLength);
      fake.set(h, riff.byteLength + fmt.byteLength);
      const info = parseWavHeader(fake, file.size - (at - (riff.byteLength + fmt.byteLength)));
      return info ? { ...info, dataOffset: at + 8 } : null;
    }
    at += 8 + size + (size % 2);
  }
  return null;
}

/** Cuts `file` into parts of up to 10 minutes and under 24 MB. `progress` gets 0–1. */
export async function prepareParts(file: File, ext: AudioExt, progress: (f: number) => void, signal?: AbortSignal): Promise<Prepared> {
  try {
    const way = splitWay(ext);
    if (way === "mp3") {
      const plan = await planMp3Parts(reader(file), file.size);
      if (!plan) return { ok: false, reason: "bad_file" };
      progress(1);
      return { ok: true, source: { ext: "mp3", secs: plan.parts.map((p) => p.sec), sizes: plan.parts.map((p) => p.end - p.start), get: async (i) => file.slice(plan.parts[i].start, plan.parts[i].end, "audio/mpeg") } };
    }
    if (way === "wav") {
      const info = await readWavInfo(file);
      if (!info) return decodeParts(file, progress, signal);
      if (wavWay(info) === "slices") {
        // Fresh headers on slices of the original: nothing decoded.
        const plan = planWavParts(info);
        progress(1);
        return {
          ok: true,
          source: {
            ext: "wav", secs: plan.map((p) => p.sec), sizes: plan.map((p) => p.end - p.start + 44),
            get: async (i) => new Blob([wavHeader(info, plan[i].end - plan[i].start) as BlobPart, file.slice(plan[i].start, plan[i].end)], { type: "audio/wav" }),
          },
        };
      }
      // Hours of CD-quality audio: each part is turned into 16 kHz mono when it's uploaded.
      const conv = convertedWavParts(info);
      const outRate = Math.min(TARGET_RATE, info.sampleRate);
      progress(1);
      return {
        ok: true,
        source: {
          ext: "wav", secs: conv.map((p) => p.sec), sizes: conv.map((p) => 44 + Math.ceil(p.sec * outRate) * 2),
          get: (i) => convertWavPart(file, info, conv[i].fromFrame, conv[i].toFrame, signal),
        },
      };
    }
    return decodeParts(file, progress, signal);
  } catch {
    return { ok: false, reason: "prepare_failed" };
  }
}

/** One part of a big WAV as 16 kHz mono, read a megabyte at a time. */
async function convertWavPart(file: Blob, info: WavInfo, fromFrame: number, toFrame: number, signal?: AbortSignal): Promise<Blob> {
  const conv = new PcmToMono(info);
  const out: Int16Array[] = [];
  const start = info.dataOffset + fromFrame * info.blockAlign;
  const end = info.dataOffset + toFrame * info.blockAlign;
  const step = READ_CHUNK - (READ_CHUNK % info.blockAlign);
  for (let at = start; at < end; at += step) {
    if (signal?.aborted) throw new Error("cancelled");
    out.push(conv.push(await reader(file)(at, Math.min(end, at + step))));
    await yieldNow();
  }
  out.push(conv.flush());
  const n = out.reduce((s, a) => s + a.length, 0);
  const all = new Int16Array(n);
  let o = 0;
  for (const a of out) { all.set(a, o); o += a.length; }
  return new Blob([encodeWav16(all, conv.outRate) as BlobPart], { type: "audio/wav" });
}

/**
 * Decodes the file with the browser's own decoder straight to 16 kHz (an OfflineAudioContext at
 * that rate resamples while decoding); each WAV part is written when it's uploaded. Needs the
 * decoded samples in memory, which is why long files of these types are for computers only.
 */
async function decodeParts(file: File, progress: (f: number) => void, signal?: AbortSignal): Promise<Prepared> {
  let audio: AudioBuffer;
  try {
    const Ctx = window.OfflineAudioContext;
    if (!Ctx) return { ok: false, reason: "prepare_failed" };
    const ctx = new Ctx(1, 1, TARGET_RATE);
    let data: ArrayBuffer | null = await file.arrayBuffer();
    progress(0.3);
    const pending = ctx.decodeAudioData(data);
    data = null; // handed over: let it go as soon as the decoder is done with it
    audio = await pending;
  } catch (e) {
    // Out of memory shows up as a RangeError or a failed decode of a file the browser can play.
    return { ok: false, reason: e instanceof DOMException && e.name === "EncodingError" ? "bad_file" : "prepare_failed" };
  }
  if (signal?.aborted) return { ok: false, reason: "cancelled" };
  const channels: Float32Array[] = [];
  for (let c = 0; c < audio.numberOfChannels; c++) channels.push(audio.getChannelData(c));
  const rate = audio.sampleRate;
  const perPart = pcmPartSamples(rate);
  const cuts: number[] = [];
  for (let from = 0; from < audio.length; from += perPart) cuts.push(from);
  cuts.push(audio.length);
  // No sliver at the end (QA LR-6): the last two parts share the samples.
  const n = cuts.length - 1;
  if (n >= 2 && (cuts[n] - cuts[n - 1]) / rate < 30) cuts[n - 1] = cuts[n - 2] + Math.ceil((cuts[n] - cuts[n - 2]) / 2);
  if (n < 1 || audio.length === 0) return { ok: false, reason: "bad_file" };
  progress(1);
  const secs: number[] = [];
  const sizes: number[] = [];
  for (let i = 0; i < n; i++) { secs.push((cuts[i + 1] - cuts[i]) / rate); sizes.push(44 + (cuts[i + 1] - cuts[i]) * 2); }
  return {
    ok: true,
    source: { ext: "wav", secs, sizes, get: async (i) => new Blob([encodeWav16(mixToInt16(channels, cuts[i], cuts[i + 1]), rate) as BlobPart], { type: "audio/wav" }) },
  };
}

/** Whether a file chosen again is the one the job was made from: same name, size, and the same parts. */
export function sameRecording(job: { fileName: string | null; fileSize: number | null; partSecs: number[] }, file: File, source?: PartSource): boolean {
  if (job.fileName !== file.name || job.fileSize !== file.size) return false;
  if (!source) return true;
  return source.secs.length === job.partSecs.length && source.secs.every((s, i) => Math.abs(s - job.partSecs[i]) <= 1);
}

/** A touch-only device (6.4 "Phone"): `(any-pointer: fine)` doesn't match. */
export function isPhone(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && !window.matchMedia("(any-pointer: fine)").matches;
}
