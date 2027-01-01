import "server-only";
import { parseBuffer } from "music-metadata";
import { AUDIO_MIME, type AudioExt } from "@/lib/recording/audio";

// Notes from a recording, security review RN-1: the audio's real length, measured on the server
// from the file itself before anything is sent to the speech model. The browser's length is only
// a hint (a 25 MB low-bitrate file can hold hours). `music-metadata` (MIT, pure JS, no service)
// reads the headers, and for formats without a stored length (MediaRecorder WebM) scans the file.

/** Seconds of audio, or null when the length can't be read (the file is then refused). */
export async function measureAudio(bytes: Uint8Array, ext: AudioExt): Promise<number | null> {
  try {
    const meta = await parseBuffer(bytes, { mimeType: AUDIO_MIME[ext], size: bytes.byteLength }, { duration: true, skipCovers: true });
    if (!meta.format.numberOfChannels && !meta.format.sampleRate && !meta.format.codec) return null; // not really audio
    const d = meta.format.duration;
    return typeof d === "number" && Number.isFinite(d) && d > 0 ? d : null;
  } catch {
    return null;
  }
}
