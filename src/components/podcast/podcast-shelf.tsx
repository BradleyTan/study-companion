"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import type { Quota } from "@/lib/limits/ai";
import { RENAME_MAX, aboutMinutes, madeWhen, shelfSummary, sourceRangeText, sourcesSpoken } from "@/lib/podcast/script";
import { carriesOn, parsePosition, positionKey, type Position } from "@/lib/podcast/voices";
import { deletePodcast, renamePodcast, restorePodcast } from "@/server/actions/podcast";
import type { SubjectLite } from "@/server/cards";
import type { ShelfEpisode, SourceView } from "@/server/podcast";
import { NoSources } from "../no-sources";
import { NO_VOICES } from "../read-aloud/read-aloud-button";
import { speech, speechSupported, useVoices } from "../read-aloud/speech";
import { useSound } from "../sound-provider";
import { SubjectChip } from "../subject-chip";
import { useActionToast } from "../ui/action-toast";
import { Button } from "../ui/button";
import { QuotaChip } from "../ui/quota-chip";
import { RowMenu } from "../ui/row-menu";
import { subjectStyle } from "../ui/subject-style";
import { MakePodcastDialog, type PodcastPreset } from "./make-podcast-dialog";

const PAGE = 20;
const NO_SPEECH_SHELF = "This browser can't speak, so Sam and Jo can't talk here. Try Chrome, Edge or Safari. You can still read the transcripts.";

/** Saved positions on this device ("Carry on", "Listened", "New"). */
function readPosition(e: Pick<ShelfEpisode, "id" | "lineCount">): Position | null {
  try { return parsePosition(localStorage.getItem(positionKey(e.id)), e.lineCount); } catch { return null; }
}

/** "From Lecture 3.pdf, pages 1–12 and Cell structure" (3+: "and 2 more"), with scan and deleted marks. */
export function SourcesLine({ sources, linked = false }: { sources: SourceView[]; linked?: boolean }) {
  const { play } = useSound();
  const one = (s: SourceView) => (
    <span key={`${s.kind}:${s.id}`}>
      {linked && s.href ? (
        <Link href={s.href} className="inline-flex min-h-11 min-w-11 items-center justify-center font-bold underline underline-offset-2 [overflow-wrap:anywhere]" onClick={() => play("click")}>{s.title}</Link>
      ) : <strong className="[overflow-wrap:anywhere]">{s.title}</strong>}
      {sourceRangeText(s)}{s.scan ? " · read from scan" : ""}
      {s.deleted && <> <span className="chip">Source deleted</span></>}
    </span>
  );
  if (!sources.length) return null;
  if (sources.length >= 3 && !linked) {
    return (
      <p className="text-sm text-ink-soft">
        <span aria-hidden="true">From {one(sources[0])} and {sources.length - 1} more</span>
        <span className="sr-only">From {sourcesSpoken(sources)}</span>
      </p>
    );
  }
  return (
    <p className="text-sm text-ink-soft">
      From {sources.map((s, i) => <span key={`${s.kind}:${s.id}`}>{i > 0 && (i === sources.length - 1 ? " and " : ", ")}{one(s)}</span>)}
    </p>
  );
}

/** The podcast shelf (podcast.md 3): make, listen, carry on, rename, make again, delete with Undo. */
export function PodcastShelf({ subject, episodes, quota: initialQuota, hasSources, openMake }: {
  subject: SubjectLite;
  episodes: ShelfEpisode[];
  quota: Quota;
  hasSources: boolean;
  openMake?: boolean;
}) {
  const [quota, setQuota] = useState(initialQuota);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [shown, setShown] = useState(PAGE);
  const [make, setMake] = useState<{ preset: PodcastPreset | null; n: number } | null>(openMake ? { preset: null, n: 0 } : null);
  const [makeOpen, setMakeOpen] = useState(!!openMake);
  const [glowId, setGlowId] = useState<string | null>(null);
  const [positions, setPositions] = useState<Record<string, Position | null> | null>(null);
  const [canSpeak, setCanSpeak] = useState(true);
  const { voices, loading } = useVoices();
  const { play } = useSound();
  const toast = useActionToast();
  const router = useRouter();
  const makeRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLOListElement>(null);

  useEffect(() => { if (!glowId) return; const t = setTimeout(() => setGlowId(null), 1500); return () => clearTimeout(t); }, [glowId]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPositions(Object.fromEntries(episodes.map((e) => [e.id, readPosition(e)])));
    setCanSpeak(speechSupported());
  }, [episodes]);

  const list = episodes.filter((e) => !hidden.has(e.id));

  function openMaker(preset: PodcastPreset | null) {
    play("click");
    setMake((m) => ({ preset, n: (m?.n ?? 0) + 1 }));
    setMakeOpen(true);
  }

  async function remove(e: ShelfEpisode) {
    const r = await deletePodcast(e.id);
    if (!r.ok) { play("boop"); toast.show("Couldn't delete. Try again."); return; }
    speech.stopIf(`podcast:${e.id}`);
    const at = list.findIndex((x) => x.id === e.id);
    const next = list[at + 1] ?? null;
    setHidden((s) => new Set(s).add(e.id));
    requestAnimationFrame(() => {
      const target = next ? document.getElementById(`listen-${next.id}`) : makeRef.current;
      target?.focus();
    });
    toast.show("Episode deleted", {
      label: "Undo",
      onClick: async () => {
        const u = await restorePodcast(e.id);
        if (u.ok) setHidden((s) => { const n = new Set(s); n.delete(e.id); return n; });
        else { play("boop"); toast.show(u.error); }
      },
    });
  }

  function again(e: ShelfEpisode) {
    const live = e.sources.filter((s) => !s.deleted);
    openMaker({
      sources: live.map((s) => (s.kind === "note" ? { type: "note" as const, id: s.id } : s.range ? { type: "file" as const, id: s.id, fromPage: s.range.from, toPage: s.range.to } : { type: "file" as const, id: s.id })),
      length: e.length, again: true, gone: e.sources.filter((s) => s.deleted).map((s) => s.title),
    });
  }

  const makeButton = (
    <div className="flex flex-col items-start gap-2 sm:flex-row sm:flex-wrap sm:items-center">
      <Button ref={makeRef} variant="primary" sound={null} className="w-full sm:w-auto" onClick={() => openMaker(null)} aria-describedby="podcast-quota">Make a podcast</Button>
      <QuotaChip quota={quota} id="podcast-quota" />
    </div>
  );
  const noVoices = canSpeak && !loading && voices.length === 0;

  return (
    <div className="flex flex-col gap-6" style={subjectStyle(subject.colour)}>
      <div className="mx-auto flex w-full max-w-[880px] flex-col gap-4">
        <header className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <Link href={`/subjects/${subject.id}`} className="inline-flex min-h-11 items-center font-bold underline-offset-4 hover:underline [overflow-wrap:anywhere]" onClick={() => play("click")}>← {subject.name}</Link>
            <SubjectChip name={subject.name} emoji={subject.emoji} colour={subject.colour} />
          </div>
          <h1 className="font-display text-3xl sm:text-4xl">Podcasts</h1>
          {list.length > 0 && <p className="text-ink-soft" data-testid="podcast-summary">{shelfSummary(list)}</p>}
        </header>
        {(!canSpeak || noVoices) && (
          <p className="sticker-flat p-3" role="note" data-testid="podcast-no-speech">{canSpeak ? NO_VOICES : NO_SPEECH_SHELF}</p>
        )}
        {list.length > 0 && (
          <>
            {makeButton}
            <p className="hint">Sam and Jo talk with your device&apos;s own voices, so listening is free. Voices sound different on each device.</p>
          </>
        )}
      </div>

      {list.length === 0 && !hasSources ? (
        <NoSources subjectId={subject.id} title="No episodes yet" then="let Sam and Jo talk you through it" testId="podcast-no-sources" />
      ) : list.length === 0 ? (
        <div className="sticker relative mx-auto mt-4 flex max-w-lg flex-col items-center gap-3 p-8 text-center" data-testid="podcast-empty">
          <span className="tape" aria-hidden="true" />
          <div className="flex gap-3" aria-hidden="true"><span className="host-sticker host-sam host-small">🦉</span><span className="host-sticker host-jo host-small">🐿️</span></div>
          <p className="font-display text-3xl">No episodes yet</p>
          <p className="text-ink-soft">Turn your notes into a short chat between Sam and Jo. Listen on the bus, at the gym or with your eyes closed.</p>
          {makeButton}
        </div>
      ) : (
        <ol ref={listRef} className="mx-auto flex w-full max-w-[880px] flex-col gap-6" aria-label="Episodes">
          {list.slice(0, shown).map((e) => (
            <li key={e.id}>
              <EpisodeSticker
                subjectId={subject.id} episode={e} position={positions ? positions[e.id] ?? null : undefined} glow={glowId === e.id}
                onDelete={() => void remove(e)} onAgain={() => again(e)}
                onRenamed={(t) => { toast.show("Renamed"); void t; router.refresh(); }} onRenameFailed={() => toast.show("Couldn't save. Try again.")}
              />
            </li>
          ))}
        </ol>
      )}
      {list.length > shown && (
        <div className="flex justify-center">
          <Button onClick={() => {
            const first = list[shown];
            setShown(shown + PAGE);
            requestAnimationFrame(() => first && document.getElementById(`listen-${first.id}`)?.focus());
          }}>Show 20 more</Button>
        </div>
      )}

      {make && (
        <MakePodcastDialog
          key={make.n} subjectId={subject.id} subjectName={subject.name} open={makeOpen} onClose={() => setMakeOpen(false)} preset={make.preset}
          onMade={(id, q) => { setQuota(q); setGlowId(id); }}
        />
      )}
      {toast.node}
    </div>
  );
}

function EpisodeSticker({ subjectId, episode, position, glow, onDelete, onAgain, onRenamed, onRenameFailed }: {
  subjectId: string;
  episode: ShelfEpisode;
  /** undefined until this device's saved positions are read (after mount). */
  position: Position | null | undefined;
  glow: boolean;
  onDelete: () => void;
  onAgain: () => void;
  onRenamed: (title: string) => void;
  onRenameFailed: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(episode.title);
  const [draft, setDraft] = useState(episode.title);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { play } = useSound();
  const uid = useId();
  const menuWrap = useRef<HTMLDivElement>(null);
  const headingId = `podcast-${episode.id}`;
  const href = `/subjects/${subjectId}/podcasts/${episode.id}`;
  const carry = carriesOn(position ?? null) ? position! : null;

  const focusMenu = () => requestAnimationFrame(() => menuWrap.current?.querySelector("button")?.focus());

  async function save() {
    const t = draft.trim();
    if (!t) { setErr("Give it a name."); play("boop"); return; }
    setSaving(true);
    const r = await renamePodcast({ id: episode.id, title: t }).catch(() => null);
    setSaving(false);
    if (!r || !r.ok) { play("boop"); onRenameFailed(); return; }
    play("pop");
    setTitle(r.title);
    setRenaming(false);
    onRenamed(r.title);
    focusMenu();
  }

  return (
    <article aria-labelledby={headingId} className={`sticker relative flex flex-col gap-3 p-4 sm:p-5 ${glow ? "glow" : ""}`} data-testid="podcast-sticker">
      <span className="washi" aria-hidden="true" />
      <div className="flex flex-col gap-1">
        {renaming ? (
          <form className="flex flex-col gap-2" noValidate onSubmit={(e) => { e.preventDefault(); void save(); }}>
            <label htmlFor={`${uid}-name`} className="sr-only">Episode name</label>
            <input
              id={`${uid}-name`} className="input" value={draft} maxLength={RENAME_MAX} autoFocus aria-invalid={!!err}
              aria-describedby={[err ? `${uid}-err` : "", draft.length >= 64 ? `${uid}-count` : ""].filter(Boolean).join(" ") || undefined}
              onChange={(e) => { setDraft(e.target.value); setErr(null); }}
              onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); play("click"); setRenaming(false); focusMenu(); } }}
            />
            {draft.length >= 64 && <span id={`${uid}-count`} className="hint">{draft.length} of {RENAME_MAX}</span>}
            {err && <p id={`${uid}-err`} className="error-text w-fit" role="alert">{err}</p>}
            <div className="flex gap-2">
              <Button type="submit" size="sm" variant="primary" sound={null} disabled={saving}>Save</Button>
              <Button size="sm" variant="ghost" onClick={() => { setRenaming(false); focusMenu(); }}>Cancel</Button>
            </div>
            <h2 id={headingId} className="sr-only">{title}</h2>
          </form>
        ) : (
          <h2 id={headingId} className="text-lg font-bold [overflow-wrap:anywhere]">{title}</h2>
        )}
        <p className="text-sm text-ink-soft">{aboutMinutes(episode.wordCount)} · {madeWhen(episode.createdAt)}</p>
        <SourcesLine sources={episode.sources} />
      </div>
      {position !== undefined && (position === null || position.finished) && (
        <div className="flex flex-wrap gap-2">
          {position === null ? <span className="chip">New</span> : <span className="chip chip-good">Listened</span>}
        </div>
      )}
      {confirming ? (
        <div role="group" aria-label="Delete this episode?" className="flex flex-wrap items-center gap-2">
          <span className="font-bold">Delete this episode? Your notes stay as they are.</span>
          <Button size="sm" variant="danger" sound="tear" onClick={onDelete}>Delete</Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Keep</Button>
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <Link
            id={`listen-${episode.id}`} href={href} className="btn btn-primary btn-sm flex-1 sm:flex-none"
            aria-label={carry ? `Carry on ${title}, line ${carry.line} of ${episode.lineCount}` : `Listen to ${title}`} onClick={() => play("click")}
          >
            {carry ? `Carry on · line ${carry.line} of ${episode.lineCount}` : "Listen"}
          </Link>
          <div ref={menuWrap}>
            <RowMenu label={`More for ${title}`} items={[
              { label: "Rename", onSelect: () => { setDraft(title); setErr(null); setRenaming(true); } },
              { label: "Make again", onSelect: onAgain },
              { label: "Delete", onSelect: () => setConfirming(true), danger: true },
            ]} />
          </div>
        </div>
      )}
    </article>
  );
}
