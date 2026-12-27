"use client";
import Link from "next/link";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  PODCAST_HOSTS, aboutMinutes, firstSegmentOf, lineSegments, madeWhen, progressText, readyText, stallMs, wordsFrom, type Speaker,
} from "@/lib/podcast/script";
import { DEFAULT_PODCAST_PREFS, PODCAST_PREFS_KEY, carriesOn, parsePodcastPrefs, parsePosition, pickPodcastVoices, positionKey, type PodcastPrefs, type Position } from "@/lib/podcast/voices";
import { RATES, groupVoices } from "@/lib/speech/sentences";
import type { CitationView } from "@/server/chat";
import type { CiteView, PlayerView } from "@/server/podcast";
import { CitationPreview } from "../chat/citation-preview";
import { MakeFlashcardsDialog } from "../flashcards/make-dialog";
import { NO_SPEECH, NO_VOICES } from "../read-aloud/read-aloud-button";
import { speech, speechSupported, useSpeechState, useVoices, type Segment, type SpeechMessages } from "../read-aloud/speech";
import { useSound } from "../sound-provider";
import { SubjectChip } from "../subject-chip";
import { Button } from "../ui/button";
import { ProgressBar } from "../ui/progress-bar";
import { ResponsiveSheet } from "../ui/responsive-sheet";
import { subjectStyle } from "../ui/subject-style";
import { useMedia } from "../ui/use-media";
import type { SubjectLite } from "@/server/cards";
import { SourcesLine } from "./podcast-shelf";
import { PodcastHosts } from "./podcast-hosts";

const STALLED = "Paused while the screen was off. Press Play to carry on.";
const STOPPED_BY_OTHER = "Stopped because something else started reading.";
const ONE_VOICE = "Your device has one voice, so Jo uses it a little higher. You can pick an online voice for Jo in Voices.";
const LOCK_NOTE = "Keep StudyNest open while you listen. Some phones stop device voices when the screen locks or you switch apps.";
const NO_SPEECH_NOTICE = "This browser can't speak, so Sam and Jo can't talk here. You can still read the transcript.";
/** A passage id that never exists: the preview then shows the saved quote ("Source deleted"). */
const GONE_CHUNK = "00000000-0000-4000-8000-000000000000";
const TRY_LINES: Record<Speaker, string> = { sam: "Hi, I'm Sam. I'll explain things.", jo: "And I'm Jo. I'll ask the questions." };

function readPrefs(): PodcastPrefs {
  try { return parsePodcastPrefs(localStorage.getItem(PODCAST_PREFS_KEY)); } catch { return DEFAULT_PODCAST_PREFS; }
}
function writePrefs(p: PodcastPrefs) {
  try { localStorage.setItem(PODCAST_PREFS_KEY, JSON.stringify(p)); } catch {}
}
function savePosition(id: string, p: Position) {
  try { localStorage.setItem(positionKey(id), JSON.stringify(p)); } catch {}
}
const inField = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) || !!t.closest("dialog[open]"));

/**
 * The podcast player (docs/design/screens/podcast.md 4): Sam and Jo's stickers, the controls,
 * progress and the transcript, spoken with the device's own voices through the shared read-aloud
 * controller (one utterance per sentence, owner `podcast:<id>`).
 */
export function PodcastPlayer({ subject, episode, autoplay = false }: { subject: SubjectLite; episode: PlayerView; autoplay?: boolean }) {
  const owner = `podcast:${episode.id}`;
  const lines = episode.lines;
  const total = lines.length;
  const s = useSpeechState();
  const { voices, loading, supported } = useVoices();
  const { play } = useSound();
  const laptop = useMedia("(min-width: 900px)");
  const reduced = useMedia("(prefers-reduced-motion: reduce)");
  const uid = useId();
  const [prefs, setPrefs] = useState<PodcastPrefs>(DEFAULT_PODCAST_PREFS);
  const [at, setAt] = useState(1);
  const [saved, setSaved] = useState<Position | null>(null);
  const [status, setStatus] = useState<string>("");
  const [voicesOpen, setVoicesOpen] = useState(false);
  const [cite, setCite] = useState<{ view: CitationView; anchor: HTMLElement } | null>(null);
  const [follow, setFollow] = useState(true);
  const [awayDir, setAwayDir] = useState<"up" | "down">("down");
  const [noSpeechShown, setNoSpeechShown] = useState(false);
  const [finishedHere, setFinishedHere] = useState(false);
  const [lang, setLang] = useState("en");
  const [cards, setCards] = useState<boolean | null>(null);
  const playRef = useRef<HTMLButtonElement>(null);
  const voicesBtnRef = useRef<HTMLButtonElement>(null);
  const finishedRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<Map<number, HTMLLIElement>>(new Map());
  const lastUserScroll = useRef(0);
  const wasMine = useRef(false);
  const autoDone = useRef(false);
  const wakeLock = useRef<{ release: () => Promise<void> } | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLElement>(null);
  const barH = useRef(128);

  const mine = s.owner === owner;
  const playing = mine && s.status === "playing";
  const paused = mine && s.status === "paused";
  const finished = (mine && s.status === "finished") || finishedHere;

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPrefs(readPrefs());
    setLang(document.documentElement.lang || "en");
    let p: Position | null = null;
    try { p = parsePosition(localStorage.getItem(positionKey(episode.id)), total); } catch {}
    setSaved(p);
    if (carriesOn(p)) setAt(p.line);
  }, [episode.id, total]);

  const pick = useMemo(() => pickPodcastVoices(voices, lang, prefs.samVoiceURI, prefs.joVoiceURI), [voices, lang, prefs.samVoiceURI, prefs.joVoiceURI]);
  const segments: Segment[] = useMemo(() => lineSegments(lines, lang).map((seg) => {
    const v = seg.speaker === "sam" ? pick.sam : pick.jo;
    return { ...seg, rate: prefs.rate, pitch: pick.pitch[seg.speaker], ...(v ? { voiceURI: v.voiceURI } : {}) };
  }), [lines, lang, pick, prefs.rate]);
  // Speed and voice changes apply from the next sentence.
  useEffect(() => { speech.update(owner, segments); }, [owner, segments]);

  const current = mine && (playing || paused) ? Number(speech.segments()[s.index]?.part ?? at) : at;
  const currentLine = lines[current - 1];
  const speaker = currentLine?.speaker ?? null;

  const messages = useCallback((): SpeechMessages => ({
    start: `Playing ${episode.title}`,
    skip: "Couldn't say that line. Skipping…",
    fail: (seg) => `${PODCAST_HOSTS[lines[Number(seg.part) - 1]?.speaker ?? "sam"].name}'s voice stopped working. Try another voice.`,
  }), [episode.title, lines]);

  const startAt = useCallback((n: number) => {
    if (!speechSupported()) return;
    setFinishedHere(false);
    setFollow(true);
    speech.start(owner, segments, firstSegmentOf(segments, n), messages());
  }, [owner, segments, messages]);

  // Line changes: remember the position (and Media Session state).
  useEffect(() => {
    if (!mine || !(playing || paused)) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setAt(current);
    const p = { line: current, finished: false };
    savePosition(episode.id, p);
    setSaved(p);
  }, [mine, playing, paused, current, episode.id]);

  // Status texts (polite, never per line) and the finished state.
  useEffect(() => {
    if (mine) {
      wasMine.current = s.status === "playing" || s.status === "paused";
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (s.message) setStatus(s.message);
      if (s.status === "finished") {
        const p = { line: 1, finished: true };
        savePosition(episode.id, p);
        setSaved(p);
        setAt(1);
        setFinishedHere(true);
        play("pop");
      }
    } else if (wasMine.current && s.owner && s.owner !== owner && s.owner !== "podcast-try") {
      wasMine.current = false;
      setStatus(STOPPED_BY_OTHER);
    }
  }, [mine, s.status, s.message, s.owner, owner, episode.id, play]);

  // Finished card takes focus only if focus was on Play.
  useEffect(() => {
    if (finished && document.activeElement === playRef.current) finishedRef.current?.focus();
  }, [finished]);

  // Stalled: a sentence that hasn't ended in time while nothing is speaking (screen locked).
  useEffect(() => {
    if (!playing) return;
    const seg = speech.segments()[s.index];
    if (!seg) return;
    const t = setTimeout(() => {
      if (speech.get().owner === owner && speech.get().status === "playing" && speech.get().index === s.index && !window.speechSynthesis.speaking) {
        speech.pause();
        speech.note(STALLED);
      }
    }, stallMs(seg.text, prefs.rate) + (seg.gapBefore ?? 0));
    return () => clearTimeout(t);
  }, [playing, s.index, owner, prefs.rate]);

  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === "visible" && speech.get().owner === owner && speech.get().status === "playing" && !window.speechSynthesis.speaking) {
        setTimeout(() => {
          if (speech.get().owner === owner && speech.get().status === "playing" && !window.speechSynthesis.speaking) { speech.pause(); speech.note(STALLED); }
        }, 1000);
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [owner]);

  // Leaving the page pauses (stops) and keeps the line.
  useEffect(() => () => { speech.stopIf(owner); }, [owner]);

  // Keep the screen on while playing (where supported).
  useEffect(() => {
    const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } };
    const release = () => { void wakeLock.current?.release().catch(() => {}); wakeLock.current = null; };
    if (!playing || !prefs.keepAwake || !nav.wakeLock) { release(); return; }
    const req = () => { if (document.visibilityState === "visible" && !wakeLock.current) nav.wakeLock!.request("screen").then((l) => { wakeLock.current = l; }).catch(() => {}); };
    req();
    const onVis = () => { if (document.visibilityState === "visible") req(); else release(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { document.removeEventListener("visibilitychange", onVis); release(); };
  }, [playing, prefs.keepAwake]);

  const toggle = useCallback(() => {
    if (!supported || (!loading && voices.length === 0)) { setNoSpeechShown(true); return; }
    if (playing) { speech.pause(); return; }
    startAt(finished ? 1 : at);
  }, [supported, loading, voices.length, playing, finished, at, startAt]);

  const moveTo = useCallback((n: number) => {
    if (n > total) { if (playing) speech.start(owner, segments, segments.length, messages()); else { setFinishedHere(true); setAt(1); } return; }
    const line = Math.max(1, n);
    setFinishedHere(false);
    if (playing) startAt(line);
    else {
      if (paused) speech.stop();
      setAt(line);
      const p = { line, finished: false };
      savePosition(episode.id, p);
      setSaved(p);
    }
  }, [total, playing, paused, owner, segments, messages, startAt, episode.id]);

  // Media Session (lock screen controls where the browser shows them for speech).
  useEffect(() => {
    if (!("mediaSession" in navigator) || !mine) return;
    const ms = navigator.mediaSession;
    try {
      ms.metadata = new MediaMetadata({ title: episode.title, artist: "Sam and Jo · StudyNest", album: subject.name, artwork: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }] });
      ms.playbackState = playing ? "playing" : "paused";
      ms.setActionHandler("play", () => toggle());
      ms.setActionHandler("pause", () => speech.pause());
      ms.setActionHandler("previoustrack", () => moveTo(current - 1));
      ms.setActionHandler("nexttrack", () => moveTo(current + 1));
      ms.setActionHandler("stop", () => speech.pause());
    } catch {}
  }, [mine, playing, episode.title, subject.name, toggle, moveTo, current]);
  useEffect(() => () => {
    if (!("mediaSession" in navigator)) return;
    try {
      navigator.mediaSession.metadata = null;
      for (const a of ["play", "pause", "previoustrack", "nexttrack", "stop"] as MediaSessionAction[]) navigator.mediaSession.setActionHandler(a, null);
    } catch {}
  }, []);

  // K play/pause, J back, L next, Alt+Shift+R play/pause.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && e.shiftKey && (e.key === "R" || e.key === "r" || e.code === "KeyR")) { e.preventDefault(); play("click", { duringSpeech: true }); toggle(); return; }
      if (e.ctrlKey || e.metaKey || e.altKey || inField(e.target)) return;
      const k = e.key.toLowerCase();
      if (k === "k") { e.preventDefault(); play("click", { duringSpeech: true }); toggle(); }
      else if (k === "j") { e.preventDefault(); play("click", { duringSpeech: true }); moveTo(current - 1); }
      else if (k === "l") { e.preventDefault(); play("click", { duringSpeech: true }); moveTo(current + 1); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle, moveTo, current, play]);

  // "Listen now" from the dialog: start at line 1 once voices are ready (Play stays focused if refused).
  useEffect(() => {
    if (!autoplay || autoDone.current || loading) return;
    autoDone.current = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (supported && voices.length) { setAt(1); startAt(1); }
    playRef.current?.focus();
    const url = new URL(window.location.href);
    url.searchParams.delete("play");
    window.history.replaceState(window.history.state, "", url);
  }, [autoplay, loading, supported, voices.length, startAt]);

  // The bottom bar grows with its notes (lock screen, one voice, voice failed): the page keeps
  // that much room at the bottom so the last line and the finished card are never covered.
  useEffect(() => {
    const bar = barRef.current;
    const page = pageRef.current;
    if (!bar || !page || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const fixed = getComputedStyle(bar).position === "fixed";
      barH.current = fixed ? Math.ceil(bar.getBoundingClientRect().height) : 0;
      if (fixed) page.style.setProperty("--podcast-bar-h", `${barH.current}px`);
      else page.style.removeProperty("--podcast-bar-h");
    });
    ro.observe(bar);
    return () => ro.disconnect();
  }, []);

  // Auto-scroll: follow the current line unless the student scrolled in the last 5 s.
  useEffect(() => {
    const mark = () => { lastUserScroll.current = Date.now(); };
    // Space on a button or link presses it (Play, a transcript line): that's not scrolling.
    const presses = (e: KeyboardEvent) => e.key === " " && e.target instanceof HTMLElement && !!e.target.closest("button, a[href], summary, [role=button], input, select, textarea");
    const onKey = (e: KeyboardEvent) => { if (["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "].includes(e.key) && !inField(e.target) && !presses(e)) mark(); };
    window.addEventListener("wheel", mark, { passive: true });
    window.addEventListener("touchmove", mark, { passive: true });
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("wheel", mark); window.removeEventListener("touchmove", mark); window.removeEventListener("keydown", onKey); };
  }, []);
  useEffect(() => {
    if (!playing) return;
    const row = rowRefs.current.get(current);
    if (!row) return;
    if (follow && Date.now() - lastUserScroll.current > 5000) {
      row.scrollIntoView({ block: "center", behavior: reduced || document.documentElement.hasAttribute("data-focus-mode") ? "auto" : "smooth" });
    } else {
      setFollow(false);
      const r = row.getBoundingClientRect();
      setAwayDir(r.top < 0 ? "up" : "down");
    }
  }, [current, playing, follow, reduced]);
  // Scrolled back to the current line by hand: follow again.
  useEffect(() => {
    if (follow) return;
    const onScroll = () => {
      const row = rowRefs.current.get(current);
      if (!row) return;
      const r = row.getBoundingClientRect();
      if (r.top >= 0 && r.bottom <= window.innerHeight - barH.current) setFollow(true);
      else setAwayDir(r.top < 0 ? "up" : "down");
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [follow, current]);

  const unavailable = !supported || (!loading && voices.length === 0);
  const words = episode.wordCount;
  const started = mine && (playing || paused);
  const carry = !started && !finished && carriesOn(saved) ? saved : null;
  const progressLine = finished ? `You listened to all ${total} lines.`
    : started || (at > 1 && !carry) ? progressText(current, total, wordsFrom(lines, current - 1), prefs.rate)
    : readyText(total, words);
  const playLabel = playing ? "Pause" : finished ? "Play again" : carry ? `Carry on from line ${carry.line}` : "Play";
  const failed = mine && s.status === "stopped" && /voice stopped working/.test(s.message ?? "");
  const announce = !supported ? NO_SPEECH : !loading && voices.length === 0 ? NO_VOICES : loading && !started ? "Getting voices ready…" : status;
  const showOneVoice = pick.oneVoice && !prefs.seenOneVoice && !unavailable;
  // The one-voice note is announced once (podcast.md 4.5), read from storage so a dismissed note stays quiet.
  const oneVoiceSaid = useRef(false);
  useEffect(() => {
    if (!showOneVoice || oneVoiceSaid.current || readPrefs().seenOneVoice) return;
    oneVoiceSaid.current = true;
    setStatus((cur) => cur || ONE_VOICE);
  }, [showOneVoice]);
  const showLockNote = !laptop && !prefs.seenLockNote && !unavailable;

  const dismiss = (key: "seenOneVoice" | "seenLockNote") => {
    play("click", { duringSpeech: true });
    const next = { ...prefs, [key]: true };
    setPrefs(next);
    writePrefs(next);
  };

  function openCite(c: CiteView, n: number, el: HTMLElement) {
    play("click", { duringSpeech: true });
    setCite({
      anchor: el,
      view: {
        n, chunkId: c.chunkId ?? GONE_CHUNK, kind: c.deleted ? "deleted" : c.noteId ? "note" : "file",
        title: c.title, page: c.page, unit: c.unit, label: c.label, href: c.href, quote: c.quote, scan: c.scan,
      },
    });
  }

  const click = () => play("click", { duringSpeech: true });

  const controls = (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-center gap-2 min-[900px]:justify-start">
        <Button variant="ghost" sound={null} className="icon-btn min-h-11" aria-label="Back one line" onClick={() => { click(); moveTo(current - 1); }}>⏮</Button>
        <Button
          ref={playRef} variant="primary" sound={null} className="min-h-14 min-w-14" aria-pressed={playing}
          aria-disabled={unavailable || (loading && !started) || undefined} aria-label={laptop ? undefined : playLabel}
          onClick={() => { click(); if (loading && !started && supported) return; toggle(); }}
          data-testid="podcast-play"
        >
          <span aria-hidden="true">{playing ? "❚❚" : "▶"}</span>
          {laptop && <span className="ml-1">{playLabel}</span>}
        </Button>
        <Button variant="ghost" sound={null} className="icon-btn min-h-11" aria-label="Next line" onClick={() => { click(); moveTo(current + 1); }}>⏭</Button>
        <label className="sr-only" htmlFor={`${uid}-rate`}>Speed</label>
        <select
          id={`${uid}-rate`} className="input min-h-11 w-[76px] py-1" value={prefs.rate}
          onChange={(e) => { click(); const next = { ...prefs, rate: Number(e.target.value) }; setPrefs(next); writePrefs(next); }}
        >
          {RATES.map((r) => <option key={r} value={r}>{r}×</option>)}
        </select>
        <Button ref={voicesBtnRef} sound={null} className="min-h-11" aria-label={laptop ? undefined : "Voices"} onClick={() => { click(); setVoicesOpen(true); }}>
          <span aria-hidden="true">🗣️</span><span className="ml-1 hidden sm:inline">Voices</span>
        </Button>
      </div>
      <div className="flex flex-col gap-1">
        <p className="text-sm font-bold" data-testid="podcast-progress">
          <span aria-hidden="true">{progressLine}</span>
          <span className="sr-only">{progressLine}</span>
        </p>
        <ProgressBar value={finished ? 1 : started || at > 1 ? (current - 1) / total : 0} />
        <p className="sr-only" role="status" aria-live="polite" data-testid="podcast-status">{announce}</p>
        {(status === STALLED || status === STOPPED_BY_OTHER || (loading && !started)) && (
          <p className="text-sm" aria-hidden="true">{loading && !started ? "Getting voices ready…" : status}</p>
        )}
        {carry && (
          <button type="button" className="min-h-11 w-fit text-sm font-bold underline underline-offset-2" onClick={() => { click(); setSaved(null); setAt(1); savePosition(episode.id, { line: 1, finished: false }); }}>
            Start from the beginning
          </button>
        )}
        {laptop && <p className="hint">Keys: K play or pause · J back · L next</p>}
      </div>
      {noSpeechShown && unavailable && <p className="sticker-flat p-2 text-sm" role="alert">{supported ? NO_VOICES : NO_SPEECH}</p>}
      {failed && (
        <div className="sticker-flat flex flex-wrap items-center gap-2 p-2" role="alert" data-testid="podcast-voice-failed">
          <span className="text-sm font-bold">{s.message}</span>
          <Button size="sm" sound={null} onClick={() => { click(); setVoicesOpen(true); }}>Voices</Button>
        </div>
      )}
      {showOneVoice && (
        <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="podcast-one-voice">
          <span>{ONE_VOICE}</span>
          <Button size="sm" variant="ghost" sound={null} onClick={() => dismiss("seenOneVoice")}>Got it</Button>
        </div>
      )}
      {showLockNote && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>{LOCK_NOTE}</span>
          <Button size="sm" variant="ghost" sound={null} onClick={() => dismiss("seenLockNote")}>Got it</Button>
        </div>
      )}
    </div>
  );

  const finishedCard = finished && (
    <div ref={finishedRef} tabIndex={-1} className="sticker relative flex flex-col gap-3 p-5 outline-none" data-testid="podcast-finished">
      <span className="tape" aria-hidden="true" />
      <p className="font-display text-2xl">That&apos;s the episode! 🎉</p>
      <p>You listened to all {total} lines.</p>
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <Button variant="primary" sound={null} onClick={() => { click(); setAt(1); startAt(1); }}>Play again</Button>
        <Link href={`/subjects/${subject.id}/podcasts`} className="btn" onClick={click}>Back to Podcasts</Link>
        {episode.sources.length === 1 && !episode.sources[0].deleted && (
          <Button sound={null} onClick={() => { click(); setCards(true); }}>Make flashcards from it</Button>
        )}
      </div>
    </div>
  );

  return (
    <div ref={pageRef} className="podcast-page flex flex-col gap-6" style={subjectStyle(subject.colour)}>
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <Link href={`/subjects/${subject.id}/podcasts`} aria-label={`Back to ${subject.name} podcasts`} className="inline-flex min-h-11 items-center font-bold underline-offset-4 hover:underline" onClick={click}>← Podcasts</Link>
          <SubjectChip name={subject.name} emoji={subject.emoji} colour={subject.colour} />
        </div>
        <h1 className="font-display text-[22px] [overflow-wrap:anywhere] sm:text-[28px]">{episode.title}</h1>
        <p className="text-ink-soft">{aboutMinutes(words)} · {total} lines · {madeWhen(episode.createdAt)}</p>
        <SourcesLine sources={episode.sources} linked />
      </header>

      {unavailable && !loading && <p className="sticker-flat p-3" role="note">{supported ? NO_VOICES : NO_SPEECH_NOTICE}</p>}

      <div className="grid gap-6 min-[900px]:grid-cols-[320px_minmax(0,1fr)] min-[900px]:items-start">
        <aside className="podcast-side flex flex-col gap-4 min-[900px]:sticker min-[900px]:relative min-[900px]:p-4">
          {laptop && <span className="tape" aria-hidden="true" />}
          <PodcastHosts speaker={started ? speaker : null} state={playing ? "talking" : paused ? "paused" : null} small={!laptop} />
          <section ref={barRef} role="region" aria-label="Podcast player" className="podcast-bar">
            {controls}
          </section>
          {laptop && finishedCard}
        </aside>

        <section aria-labelledby={`${uid}-tr`} className="flex min-w-0 max-w-[65ch] flex-col gap-3">
          <h2 id={`${uid}-tr`} className="text-xl font-bold">Transcript</h2>
          <ol aria-label={`Transcript, ${total} lines`} className="transcript" data-testid="transcript">
            {lines.map((l) => {
              const now = (started || paused) && l.n === current;
              const h = PODCAST_HOSTS[l.speaker];
              return (
                <li key={l.n} ref={(el) => { if (el) rowRefs.current.set(l.n, el); else rowRefs.current.delete(l.n); }} className="transcript-row" aria-current={now ? "true" : undefined} data-line={l.n}>
                  <span className={`host-avatar host-${l.speaker}`} aria-hidden="true">{h.emoji}</span>
                  <div className="min-w-0 flex-1">
                    <button
                      type="button" className="line-jump" aria-label={`Line ${l.n}, ${h.name}: ${l.text}`}
                      onClick={() => { click(); setAt(l.n); startAt(l.n); }}
                    >
                      <span className="font-bold">{h.name}</span>
                      {now && <span className="chip now-chip" aria-hidden="true">Now</span>}
                      <span className="block">{now ? <mark>{l.text}</mark> : l.text}</span>
                    </button>
                    {l.cites.length > 0 && (
                      <p className="flex flex-wrap items-center gap-x-1 pl-1">
                        {l.cites.map((c, i) => (
                          <span key={i} className="inline-flex flex-wrap items-center gap-1">
                            {i > 0 && <span aria-hidden="true" className="text-sm text-ink-soft">·</span>}
                            <button type="button" className="cite-btn" aria-label={`Source for line ${l.n}: ${c.label}`} onClick={(e) => openCite(c, l.n, e.currentTarget)}>
                              <span>From <strong>{c.noteId ? c.title : c.title}</strong>{c.noteId ? " (note)" : c.page ? `, ${c.unit} ${c.page}` : ""}{c.scan ? " · read from scan" : ""}</span>
                            </button>
                            {c.deleted && <span className="chip">Source deleted</span>}
                          </span>
                        ))}
                      </p>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
          {!laptop && finishedCard}
          {!follow && playing && (
            <Button size="sm" sound={null} className="back-now" onClick={() => {
              click();
              setFollow(true);
              lastUserScroll.current = 0;
              rowRefs.current.get(current)?.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
            }}>
              Back to now {awayDir === "up" ? "↑" : "↓"}
            </Button>
          )}
        </section>
      </div>

      <VoicesSheet
        open={voicesOpen} prefs={prefs} voices={voices} lang={lang} pick={pick}
        onTry={(who) => {
          click();
          if (playing) speech.pause();
          const v = who === "sam" ? pick.sam : pick.jo;
          speech.start("podcast-try", [{ text: TRY_LINES[who], start: 0, end: TRY_LINES[who].length, rate: prefs.rate, pitch: pick.pitch[who], ...(v ? { voiceURI: v.voiceURI } : {}) }], 0, { start: "", skip: "", fail: () => "" });
        }}
        onChange={(next) => { click(); setPrefs(next); }}
        onClose={() => { click(); writePrefs(prefs); setVoicesOpen(false); requestAnimationFrame(() => voicesBtnRef.current?.focus()); }}
      />
      {cards !== null && episode.sources[0] && (
        <MakeFlashcardsDialog
          subjectId={subject.id} subjectName={subject.name} open={cards} onClose={() => setCards(false)}
          preset={{ type: episode.sources[0].kind, id: episode.sources[0].id }}
        />
      )}
      <CitationPreview citation={cite?.view ?? null} anchor={cite?.anchor ?? null} onClose={() => setCite(null)} />
    </div>
  );
}

function VoicesSheet({ open, prefs, voices, lang, pick, onTry, onChange, onClose }: {
  open: boolean;
  prefs: PodcastPrefs;
  voices: SpeechSynthesisVoice[];
  lang: string;
  pick: ReturnType<typeof pickPodcastVoices<SpeechSynthesisVoice>>;
  onTry: (who: Speaker) => void;
  onChange: (p: PodcastPrefs) => void;
  onClose: () => void;
}) {
  const uid = useId();
  const { onDevice, online, matches } = groupVoices(voices, lang);
  const hasWakeLock = typeof navigator !== "undefined" && "wakeLock" in navigator;
  const label = (v: SpeechSynthesisVoice) => `${v.name} (${v.lang})${v.localService ? "" : " (online)"}`;
  const options = (
    <>
      {onDevice.length > 0 && (
        <optgroup label="On this device">
          {onDevice.filter(matches).map((v) => <option key={v.voiceURI} value={v.voiceURI}>{label(v)}</option>)}
          {onDevice.filter((v) => !matches(v)).map((v) => <option key={v.voiceURI} value={v.voiceURI}>{label(v)} · other language</option>)}
        </optgroup>
      )}
      {online.length > 0 && (
        <optgroup label="Online">
          {online.map((v) => <option key={v.voiceURI} value={v.voiceURI}>{label(v)}{matches(v) ? "" : " · other language"}</option>)}
        </optgroup>
      )}
    </>
  );
  const row = (who: Speaker) => {
    const h = PODCAST_HOSTS[who];
    const value = (who === "sam" ? pick.sam : pick.jo)?.voiceURI ?? "";
    return (
      <div className="flex flex-col gap-1">
        <label htmlFor={`${uid}-${who}`} className="font-bold">{h.name}&apos;s voice ({h.role})</label>
        <div className="flex gap-2">
          <select
            id={`${uid}-${who}`} className="input min-h-11 min-w-0 flex-1 py-1" value={value} disabled={voices.length === 0}
            aria-describedby={[online.length ? `${uid}-online` : "", who === "jo" && pick.oneVoice ? `${uid}-one` : ""].filter(Boolean).join(" ") || undefined}
            onChange={(e) => onChange({ ...prefs, [who === "sam" ? "samVoiceURI" : "joVoiceURI"]: e.target.value })}
          >
            {options}
          </select>
          <Button sound={null} className="min-h-11" aria-label={`Try ${h.name}'s voice`} disabled={voices.length === 0} onClick={() => onTry(who)}>Try</Button>
        </div>
        {who === "jo" && pick.oneVoice && <p id={`${uid}-one`} className="hint">{ONE_VOICE}</p>}
      </div>
    );
  };
  return (
    <ResponsiveSheet open={open} onClose={onClose} title="Voices" testId="podcast-voices">
      {row("sam")}
      {row("jo")}
      {online.length > 0 && <p id={`${uid}-online`} className="hint">Online voices send the text to your browser&apos;s maker to be spoken.</p>}
      <label className="flex flex-col gap-1 font-bold" htmlFor={`${uid}-speed`}>
        Speed
        <select id={`${uid}-speed`} className="input min-h-11 w-28 py-1" value={prefs.rate} onChange={(e) => onChange({ ...prefs, rate: Number(e.target.value) })}>
          {RATES.map((r) => <option key={r} value={r}>{r}×</option>)}
        </select>
      </label>
      {hasWakeLock && (
        <div className="flex flex-col gap-1">
          <label className="flex min-h-11 cursor-pointer items-center gap-3 font-bold">
            <input type="checkbox" className="h-5 w-5 accent-[var(--ink)]" checked={prefs.keepAwake} aria-describedby={`${uid}-wake`} onChange={(e) => onChange({ ...prefs, keepAwake: e.target.checked })} />
            Keep the screen on while playing
          </label>
          <p id={`${uid}-wake`} className="hint">Some phones stop device voices when the screen locks.</p>
        </div>
      )}
      <div className="flex justify-end">
        <Button variant="primary" sound={null} onClick={onClose}>Done</Button>
      </div>
    </ResponsiveSheet>
  );
}
