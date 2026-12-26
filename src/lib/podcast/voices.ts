// Podcast voices and per-device settings (podcast.md 2.5 and 4.5). Pure, so they can be unit tested.
import { groupVoices, pickVoice, RATES, type VoiceLike } from "../speech/sentences";
import { SAME_VOICE_PITCH, type Speaker } from "./script";

export const PODCAST_PREFS_KEY = "studynest.podcast";
export const positionKey = (episodeId: string) => `studynest:podcast:${episodeId}`;

export type PodcastPrefs = {
  samVoiceURI: string | null;
  joVoiceURI: string | null;
  rate: number;
  /** Screen Wake Lock while playing (default on). */
  keepAwake: boolean;
  /** One-time notes dismissed on this device. */
  seenOneVoice: boolean;
  seenLockNote: boolean;
};
export const DEFAULT_PODCAST_PREFS: PodcastPrefs = { samVoiceURI: null, joVoiceURI: null, rate: 1, keepAwake: true, seenOneVoice: false, seenLockNote: false };

export function parsePodcastPrefs(raw: string | null): PodcastPrefs {
  try {
    const v = JSON.parse(raw ?? "null") as Partial<PodcastPrefs> | null;
    if (!v || typeof v !== "object" || Array.isArray(v)) return DEFAULT_PODCAST_PREFS;
    const uri = (x: unknown) => (typeof x === "string" && x ? x.slice(0, 500) : null);
    return {
      samVoiceURI: uri(v.samVoiceURI),
      joVoiceURI: uri(v.joVoiceURI),
      rate: RATES.includes(v.rate as (typeof RATES)[number]) ? (v.rate as number) : 1,
      keepAwake: v.keepAwake !== false,
      seenOneVoice: v.seenOneVoice === true,
      seenLockNote: v.seenLockNote === true,
    };
  } catch {
    return DEFAULT_PODCAST_PREFS;
  }
}

export type Position = { line: number; finished: boolean };

/** Where the student got to on this device ("Carry on", "Listened"); line is clamped to the episode. */
export function parsePosition(raw: string | null, totalLines: number): Position | null {
  try {
    const v = JSON.parse(raw ?? "null") as Partial<Position> | null;
    if (!v || typeof v !== "object") return null;
    const line = Number.isInteger(v.line) ? Math.min(Math.max(1, v.line as number), Math.max(1, totalLines)) : 1;
    return { line, finished: v.finished === true };
  } catch {
    return null;
  }
}

/** The shelf's "Carry on · line 12 of 46" applies past line 2 and before the end. */
export const carriesOn = (p: Position | null): p is Position => !!p && !p.finished && p.line > 2;

const region = (lang: string) => lang.toLowerCase().replace("_", "-").split("-")[1] ?? "";

export type VoicePick<V> = { sam: V | null; jo: V | null; pitch: Record<Speaker, number>; oneVoice: boolean };

/**
 * Sam and Jo's voices on this device (podcast.md 4.5). Sam: the saved voice, else the first
 * on-device voice for the page language (`pickVoice`). Jo: the saved voice, else the next
 * different on-device voice for the page language, preferring another region so the two sound
 * different. Online voices only when the student picked one. With no second voice (or the same
 * one picked twice) Jo shares Sam's voice a little higher: Sam pitch 0.9, Jo 1.2.
 */
export function pickPodcastVoices<V extends VoiceLike>(voices: V[], lang: string, samSaved: string | null, joSaved: string | null): VoicePick<V> {
  const sam = pickVoice(voices, samSaved, lang);
  let jo: V | null = joSaved ? voices.find((v) => v.voiceURI === joSaved) ?? null : null;
  if (!jo) {
    const { onDevice, matches } = groupVoices(voices, lang);
    const others = onDevice.filter((v) => matches(v) && v.voiceURI !== sam?.voiceURI);
    jo = others.find((v) => sam && region(v.lang) !== region(sam.lang)) ?? others[0] ?? null;
  }
  const oneVoice = !!sam && (!jo || jo.voiceURI === sam.voiceURI);
  return { sam, jo: jo ?? sam, pitch: oneVoice ? { ...SAME_VOICE_PITCH } : { sam: 1, jo: 1 }, oneVoice };
}
