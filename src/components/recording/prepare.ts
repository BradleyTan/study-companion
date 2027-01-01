"use client";
// Long recordings (recording-notes.md 6.4): cutting an uploaded file into parts in the browser. MP3
// and WAV are cut by their bytes (read with Blob.slice, a window at a time, so a long file is never
// loaded whole; works on phones). M4A, WebM, OGG and FLAC are decoded by the browser at 16 kHz
// (computer only) and written out as WAV parts, one part at a time. The cutting itself is pure
// (src/lib/recording/split.ts).
import { JOB_MAX_BYTES } from "@/lib/limits/ai";
import type { AudioExt } from "@/lib/recording/audio";
import { encodeWav16, mixToInt16, parseWavHeader, pcmPartSamples, PcmToMono, planMp3Parts, planWavParts, splitWay, TARGET_RATE, wavHeader, wavPartsBytes, type ByteReader } from "@/lib/recording/split";

export type PreparedPart = { blob: Blob; sec: number };
export type Prepared = { ok: true; parts: PreparedPart[]; ext: AudioExt } | { ok: false; reason: "bad_file" | "prepare_failed" | "cancelled" };

const READ_CHUNK = 1 << 20;
const reader = (file: Blob): ByteReader => async (start, end) => new Uint8Array(await file.slice(start, end).arrayBuffer());
const yieldNow = () => new Promise<void>((r) => setTimeout(r, 0));

/** Cuts `file` into parts of up to 10 minutes and under 24 MB. `progress` gets 0–1. */
export async function prepareParts(file: File, ext: AudioExt, progress: (f: number) => void, signal?: AbortSignal): Promise<Prepared> {
  try {
    const way = splitWay(ext);
    if (way === "mp3") {
      const plan = await planMp3Parts(reader(file), file.size);
      if (!plan) return { ok: false, reason: "bad_file" };
      progress(1);
      return { ok: true, ext: "mp3", parts: plan.parts.map((p) => ({ blob: file.slice(p.start, p.end, "audio/mpeg"), sec: p.sec })) };
    }
    if (way === "wav") {
      const head = await reader(file)(0, Math.min(file.size, 65536));
      const info = parseWavHeader(head, file.size);
      if (!info) return decodeParts(file, progress, signal);
      const plan = planWavParts(info);
      // Small enough to park in Storage as it is: fresh headers on slices of the original.
      if (wavPartsBytes(plan) <= JOB_MAX_BYTES) {
        progress(1);
        return { ok: true, ext: "wav", parts: plan.map((p) => ({ blob: new Blob([wavHeader(info, p.end - p.start) as BlobPart, file.slice(p.start, p.end)], { type: "audio/wav" }), sec: p.sec })) };
      }
      // Too big (hours of CD-quality audio): turned into 16 kHz mono on the way, a chunk at a time.
      const conv = new PcmToMono(info);
      const perPart = pcmPartSamples(conv.outRate);
      const parts: PreparedPart[] = [];
      let buf = new Int16Array(perPart);
      let fill = 0;
      const emit = () => {
        if (!fill) return;
        parts.push({ blob: new Blob([encodeWav16(buf.subarray(0, fill), conv.outRate) as BlobPart], { type: "audio/wav" }), sec: fill / conv.outRate });
        buf = new Int16Array(perPart);
        fill = 0;
      };
      const add = (s: Int16Array) => {
        let at = 0;
        while (at < s.length) {
          const n = Math.min(s.length - at, perPart - fill);
          buf.set(s.subarray(at, at + n), fill);
          fill += n;
          at += n;
          if (fill === perPart) emit();
        }
      };
      const end = info.dataOffset + info.dataBytes;
      for (let at = info.dataOffset; at < end; at += READ_CHUNK) {
        if (signal?.aborted) return { ok: false, reason: "cancelled" };
        add(conv.push(await reader(file)(at, Math.min(end, at + READ_CHUNK))));
        progress((at - info.dataOffset) / info.dataBytes);
      }
      add(conv.flush());
      emit();
      progress(1);
      return parts.length ? { ok: true, ext: "wav", parts } : { ok: false, reason: "bad_file" };
    }
    return decodeParts(file, progress, signal);
  } catch {
    return { ok: false, reason: "prepare_failed" };
  }
}

/**
 * Decodes the file with the browser's own decoder straight to 16 kHz (an OfflineAudioContext at
 * that rate resamples while decoding), then writes one WAV part at a time. Needs the file and its
 * decoded samples in memory, which is why long files of these types are for computers only.
 */
async function decodeParts(file: File, progress: (f: number) => void, signal?: AbortSignal): Promise<Prepared> {
  let audio: AudioBuffer;
  try {
    const Ctx = window.OfflineAudioContext;
    if (!Ctx) return { ok: false, reason: "prepare_failed" };
    const ctx = new Ctx(1, 1, TARGET_RATE);
    let data: ArrayBuffer | null = await file.arrayBuffer();
    progress(0.2);
    const pending = ctx.decodeAudioData(data);
    data = null; // handed over: let it go as soon as the decoder is done with it
    audio = await pending;
  } catch (e) {
    // Out of memory shows up as a RangeError or a failed decode of a file the browser can play.
    return { ok: false, reason: e instanceof DOMException && e.name === "EncodingError" ? "bad_file" : "prepare_failed" };
  }
  progress(0.5);
  const channels: Float32Array[] = [];
  for (let c = 0; c < audio.numberOfChannels; c++) channels.push(audio.getChannelData(c));
  const rate = audio.sampleRate;
  const perPart = pcmPartSamples(rate);
  const parts: PreparedPart[] = [];
  for (let from = 0; from < audio.length; from += perPart) {
    if (signal?.aborted) return { ok: false, reason: "cancelled" };
    const to = Math.min(audio.length, from + perPart);
    parts.push({ blob: new Blob([encodeWav16(mixToInt16(channels, from, to), rate) as BlobPart], { type: "audio/wav" }), sec: (to - from) / rate });
    progress(0.5 + (0.5 * to) / audio.length);
    await yieldNow();
  }
  return parts.length ? { ok: true, ext: "wav", parts } : { ok: false, reason: "bad_file" };
}

/** A touch-only device (6.4 "Phone"): `(any-pointer: fine)` doesn't match. */
export function isPhone(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && !window.matchMedia("(any-pointer: fine)").matches;
}
