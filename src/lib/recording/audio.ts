// Notes from a recording (docs/design/screens/recording-notes.md): which audio files are accepted,
// checked by their first bytes (never the name or the browser's claimed type). Pure, shared by the
// browser (early checks) and the server (the check that counts).

/** The formats Groq's speech endpoint takes that StudyNest accepts. */
export const AUDIO_EXTS = ["mp3", "m4a", "wav", "webm", "ogg", "flac"] as const;
export type AudioExt = (typeof AUDIO_EXTS)[number];

/** The content type each stored file is uploaded and sent with. */
export const AUDIO_MIME: Record<AudioExt, string> = {
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  webm: "audio/webm",
  ogg: "audio/ogg",
  flac: "audio/flac",
};

/** The file picker's accept list (recording-notes.md 3.1). */
export const AUDIO_ACCEPT = "audio/*,.mp3,.m4a,.wav,.webm,.ogg,.oga,.opus,.flac";

/** The extension a file name suggests, or null for anything else. `.oga`/`.opus` are Ogg; `.mp4`/`.aac` are not accepted. */
export function audioExtFromName(name: string): AudioExt | null {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (ext === "oga" || ext === "opus") return "ogg";
  return (AUDIO_EXTS as readonly string[]).includes(ext) ? (ext as AudioExt) : null;
}

/** The extension for a MediaRecorder type ("audio/webm;codecs=opus", "audio/mp4" on Safari). */
export function audioExtFromMime(mime: string): AudioExt | null {
  const base = mime.toLowerCase().split(";")[0].trim();
  if (base === "audio/webm" || base === "video/webm") return "webm";
  if (base === "audio/mp4" || base === "audio/x-m4a" || base === "audio/m4a" || base === "video/mp4") return "m4a";
  if (base === "audio/ogg") return "ogg";
  if (base === "audio/mpeg" || base === "audio/mp3") return "mp3";
  if (base === "audio/wav" || base === "audio/x-wav" || base === "audio/wave") return "wav";
  if (base === "audio/flac" || base === "audio/x-flac") return "flac";
  return null;
}

const ascii = (b: Uint8Array, at: number, len: number) => String.fromCharCode(...b.subarray(at, at + len));

const PICTURE_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1", "avif", "avis"]);

/** An MPEG audio frame header at `at`: sync, a valid version, layer, bitrate and sample rate. */
function isMpegFrame(b: Uint8Array, at: number): boolean {
  if (b.byteLength < at + 4 || b[at] !== 0xff || (b[at + 1] & 0xe0) !== 0xe0) return false;
  const version = (b[at + 1] >> 3) & 3;
  const layer = (b[at + 1] >> 1) & 3;
  const bitrate = b[at + 2] >> 4;
  const rate = (b[at + 2] >> 2) & 3;
  return version !== 1 && layer !== 0 && bitrate !== 0 && bitrate !== 15 && rate !== 3;
}

/**
 * What the file really is, from its first bytes; null when it isn't one of the accepted formats.
 * MP3: an ID3 tag or an MPEG audio frame sync. M4A: an ISO media `ftyp` box. WAV: RIFF/WAVE.
 * WebM: the EBML header. Ogg: `OggS`. FLAC: `fLaC`.
 */
export function sniffAudio(bytes: Uint8Array): AudioExt | null {
  if (bytes.byteLength < 12) return null;
  if (ascii(bytes, 0, 3) === "ID3") return "mp3";
  if (isMpegFrame(bytes, 0)) return "mp3";
  // ISO media: audio brands only (not HEIC/AVIF pictures; MP4 video brands are shared with audio,
  // and the server's length check and Groq only read the audio track).
  if (ascii(bytes, 4, 4) === "ftyp") return PICTURE_BRANDS.has(ascii(bytes, 8, 4)) ? null : "m4a";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WAVE") return "wav";
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return "webm";
  if (ascii(bytes, 0, 4) === "OggS") return "ogg";
  if (ascii(bytes, 0, 4) === "fLaC") return "flac";
  return null;
}

/** "4:32" / "10:00" / "1:02:05". */
export function clockText(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
}

/** "3 minutes 42 seconds" for screen readers. */
export function spokenLength(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  const part = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  if (!m) return part(r, "second");
  return r ? `${part(m, "minute")} ${part(r, "second")}` : part(m, "minute");
}

/** The name a recording made in the app starts with: "Recording 1 Jan, 13:56". */
export function defaultRecordingName(now: Date, locale?: string): string {
  const day = now.toLocaleDateString(locale ?? "en-GB", { day: "numeric", month: "short" });
  const time = now.toLocaleTimeString(locale ?? "en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
  return `Recording ${day}, ${time}`;
}

/** An uploaded file's name without its extension, as the note name. */
export function nameFromFile(fileName: string): string {
  const base = fileName.replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").trim();
  return (base || "Recording").slice(0, 80);
}
