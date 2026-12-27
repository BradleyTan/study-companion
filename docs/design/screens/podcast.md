# Screen: Podcasts (`/subjects/[id]/podcasts`), the player (`/subjects/[id]/podcasts/[episodeId]`) and "Make a podcast"

Phase 2, item 3. The student picks some notes and lecture files and the app writes a short two-host conversation that teaches them. The episode plays **in the app with the device's own voices** (Web Speech API): free, unlimited, no audio files, nothing stored but the script. It should feel like two friends from your course talking you through the lecture on the bus, not a robot reading slides.

- **Sam** explains. **Jo** asks the questions a student would ask ("Wait, why does that matter?").
- Every teaching line comes from the student's own passages and links to it, like cards, quizzes and chat.
- One server AI request per episode (Groq `openai/gpt-oss-120b`), then free to play as often as they like.

Widths: **phone** < 640 px (designed at 375), **tablet** 640–899, **laptop** ≥ 900. Every state works at 375 px with no sideways scroll.

No new colour tokens, no new sounds, no new libraries. Built on existing primitives: `Button`, `QuotaChip`, `PageRangeFields`, `ProgressBar`, `ResponsiveSheet`, `RowMenu`, `Dialog` / `dialog.sheet`, `useActionToast`, `CitationPreview` (chat), the read-aloud `speech` controller and `useVoices()`.

---

## 1. Where it appears

### 1.1 Subject page: a fifth study tool tile
Tools row (subject.md) gains **Podcasts**, after Ask your notes.
- Tile: `🎧` + "Podcasts". Sub-line: "3 episodes" (1: "1 episode"); none yet: "Listen to your notes"; subject with no notes and no files: the shared `ADD_FIRST` "Add a note first". Counts that fail to load: no sub-line.
- Accessible name: "Podcasts, 3 episodes" / "Podcasts, listen to your notes" / "Podcasts, add a note first". `click` on activation. Links to `/subjects/[id]/podcasts`.
- **Layout change** (five tiles; the Review tile stays its own full-width row above):
  - **Phone:** 2-column grid as now (Flashcards | Mindmap / Quizzes | Ask your notes), then **Podcasts spans both columns** as a short row tile (min 64 px tall, emoji + label on the left, sub-line on the right, wraps under the label if it must).
  - **Tablet (640–899):** a 6-column grid: Flashcards, Mindmap, Quizzes each span 2 (row 1); Ask your notes and Podcasts each span 3 (row 2).
  - **Laptop (≥ 900):** one row of five equal columns. Labels may wrap to two lines ("Ask your / notes"), never truncate.
  - Alternating -1°/1° tilt continues across the five (none under reduced motion / focus mode).

### 1.2 Note and file rows
The "⋯" menu on note rows and on Ready file rows (subject page) gains **"Make a podcast"** after "Make a quiz". It opens the Make a podcast dialog (on the subject page itself, like Make notes) with that source ticked. Scanned sources with no page read yet don't show it (same rule as the other makers).

### 1.3 Routes
- `/subjects/[id]/podcasts`: the shelf (episode list + "Make a podcast").
- `/subjects/[id]/podcasts/[episodeId]`: the player and transcript.
- `loading.tsx` and `error.tsx` for both, matching the quizzes routes.

---

## 2. Data the screens need

The final names are the developer's; this is what the screens read.

### 2.1 Episode (suggested table `podcast_episodes`, RLS read-only to students, written by server actions with the secret key pinned to the student, like `quizzes`)
| Field | Notes |
|---|---|
| `id`, `user_id`, `subject_id` | composite `(subject_id, user_id)` foreign key, cascade on subject delete |
| `title` | from the AI, ≤ 60 characters, plain text; renamed by the student up to 80 |
| `length` | `quick` / `standard` (what was asked for) |
| `lines_json` | the script, see 2.2 |
| `word_count` | for the length estimate |
| `sources_json` | `[{ kind: "note" | "file", id, title, unit: "page" | "slide", range: {from, to} | null, scan: boolean }]`, titles copied at making time so a deleted source still shows its name |
| `sampled` | true when the chosen text was more than one request reads |
| `input_hash` | cache key (2.4) |
| `created_at`, `updated_at`, `deleted_at` | soft delete for Undo; purge rows deleted over 10 minutes ago on the next write (timetable pattern) |

Caps: **50 episodes per subject** (database trigger + action check), `lines_json` ≤ 100 lines, each line ≤ 400 characters.

### 2.2 A line
```ts
type PodcastLine = {
  n: number;                         // 1-based, in order
  speaker: "sam" | "jo";
  kind: "frame" | "teach" | "ask";   // frame = the server's fixed intro/outro
  text: string;                      // shown and highlighted as written
  cites: Array<{
    chunkId: string | null;          // null once the source is deleted
    noteId: string | null; sourceId: string | null;
    title: string; page: number | null; unit: "page" | "slide"; scan: boolean;
    quote: string;                   // ≤ 200 chars, really in the passage, kept for "Source deleted"
  }>;                                // 0 for frame lines and plain questions, 1–2 otherwise
};
```
Host names and emoji are **constants in the app** (`PODCAST_HOSTS`), never chosen by the AI: `sam` = "Sam", 🦉; `jo` = "Jo", 🐿️. The model only ever writes `"sam"` or `"jo"`.

### 2.3 Shelf and dialog
- Subject `name`, `colour`, `emoji` (sets `--subject`).
- Episodes, newest first, 20 per page: `id`, `title`, `length`, `word_count`, `sources_json`, `created_at`.
- Quota for a new kind **`podcast`**: `{ used, limit: 3, left, appAllowanceLeft }` (section 7).
- Pickable sources: exactly the Make notes / Make a quiz shape (`loadNotesOptions` style): notes (title, chars, updated_at) and files (name, kind, status, `pageCount`, `pageChars`, `looseChars`, `fitsOneSet` against `PODCAST_MAX_CHARS`), with the scan sub-lines from scan-reading.md 6.

### 2.4 Server rules the developer must match
- **Input:** up to **5 sources** in one episode. Passages gathered with the shared source selection (`src/server/source-select.ts`); one request reads at most **`PODCAST_MAX_CHARS` = 10,000** characters (same as study notes: about 2,500 tokens of passages, so passages + rules + a reply of up to 3,500 tokens stay under gpt-oss-120b's 8,000 tokens a minute). A long file uses the shared page-range fields (max 50 pages, `fitPageRange`). When the ticked text is more than that, it is **sampled evenly** across all ticked sources (the mindmap / quiz "Everything" spread) and `sampled = true`. Unread scanned pages have no passages, so they are simply not included.
- **Prompt:** passages as numbered refs (`p1`, `p2`, …) in the usual delimited data blocks; the subject name and length go in as defused JSON data. The model returns `{ title, lines: [{ speaker, text, passages: ["p3"] }] }`, JSON mode, validated with zod. It is asked for: a natural back-and-forth in teaching order; Sam explains in plain, spoken sentences (no lists, headings, markdown or emoji; numbers and units as written); Jo asks short questions a confused student would ask, and sometimes sums up ("So it's like…?") which Sam confirms or corrects; one idea per line; no made-up examples, analogies, history or facts beyond the passages; no talk about the lecture itself (slide numbers, the lecturer). Quick ≈ 450 words, Standard ≈ 900 words.
- **Normaliser** (`normalisePodcastWithStats`, same approach as cards, quizzes and chat):
  - Speaker must be `sam` or `jo`; text trimmed, control / zero-width / bidi characters stripped, ≤ 400 characters, markdown markers removed.
  - A `teach` line (every Sam line, and any Jo line that isn't a question) must cite 1–2 refs that were sent, and pass `isGrounded` + `contradictsPassage` against them. Otherwise it is dropped.
  - A Jo line that ends in "?" and is ≤ 160 characters is an `ask` line and may have no ref. An `ask` line whose next kept line isn't a Sam `teach` line is dropped (no unanswered questions).
  - Near-duplicate lines dropped; two lines in a row by the same speaker are merged only if together ≤ 400 characters, otherwise kept.
  - Refs mapped to the student's own chunk ids (never trust ids from the model); the quote is the cited sentence, which must appear in the passage.
  - Fewer than **6 kept `teach` lines** = "nothing to talk about" (section 6.2), the go is given back.
  - Over the length: cut at the last Sam `teach` line before 1.3 × the target words.
  - Title: plain text ≤ 60 characters, no quotes or emoji; empty or unusable → "{first source title} podcast".
- **Frame lines** (added by the server, `kind: "frame"`, no sources):
  1. Sam: "Hi, I'm Sam."
  2. Jo: "And I'm Jo. Today we're talking through {title}, from your {subject} notes."
  3. (end) Sam: "That's the episode. Tap any line to hear it again."
  4. (end) Jo: "Nice work listening. See you next time!"
- **Cache:** `inputHash("podcast", passage hashes, length, PROMPT_VERSION)`. A cached script costs no go. Section 6.2 "Already made" covers what the student sees.
- **Quota:** reserve first (`repo.reserveAi(day, "podcast", 3, 9)`), settle as used on save, refund on any failure, cancel or "nothing to talk about". Everything through `runAiTask()` with the Cloudflare fallback, like every other generation.

### 2.5 Kept in the browser only (per device, `localStorage`, every read in try/catch)
- `studynest.podcast` = `{ samVoiceURI, joVoiceURI, rate, keepAwake }` (voices differ per device, like read-aloud). Separate from `studynest.readAloud` so changing a podcast voice never changes the note reader.
- `studynest:podcast:<episodeId>` = `{ line, finished }` for "Carry on" and "Listened". Not shared across devices (accepted, same as card ranges).

---

## 3. Shelf (`/subjects/[id]/podcasts`)

**Header** (flashcards / quizzes pattern): "← Biology", subject chip, title "Podcasts" (Permanent Marker), summary line in `--ink-soft`: "3 episodes · about 17 min of listening" (no episodes: no summary line).

**Action row** (phone: stacked, full width): "Make a podcast" primary (yellow) + `QuotaChip` "2 of 3 left today" beside it (phone: under it, left-aligned). At 0 the chip turns `--danger` "0 of 3 left today"; the button stays enabled and the dialog opens on the limit message.

**How it sounds** hint, under the action row, `.hint`: "Sam and Jo talk with your device's own voices, so listening is free. Voices sound different on each device."

**Episode list:** one sticker per episode (radius 8, 4 px offset shadow, 10 px subject-colour tape top-left rotated -3°, `aria-hidden`). Single column, max 880 px, centred. Each sticker is an `<article aria-labelledby>` its title.
- Line 1: title (bold 18 px, wraps, `overflow-wrap: anywhere`).
- Line 2 (`--ink-soft` 14 px): "About 6 min · made Tuesday" (`timeAgo` style: "made today", "made yesterday", weekday within 7 days, then "made 12 Dec").
- Line 3 (`--ink-soft` 14 px): sources: "From **Lecture 3.pdf**, pages 1–12 and **Cell structure**"; 3+ sources: "From **Lecture 3.pdf** and 2 more" (full list in the accessible name). A scanned source adds " · read from scan" after its name. A deleted source keeps its name and adds the chip "Source deleted".
- Chips: "New" (never played on this device), "Listened" (finished once), or nothing. With a saved position (not finished, line > 2): the primary button reads **"Carry on · line 12 of 46"** instead of "Listen".
- Actions: "Listen" (primary small, link to the player) and "⋯" (44 px, `RowMenu` named "More for {title}"): **"Rename"**, **"Make again"**, **"Delete"** (danger).
  - **Rename:** the title turns into an `.input` (label "Episode name", sr-only; ≤ 80 characters, counter from 64), buttons "Save" (primary small) and "Cancel". Enter saves, Esc cancels. Empty: inline "Give it a name." (`aria-invalid`, `boop`). Saved: toast "Renamed", `pop`. Failed: "Couldn't save. Try again." (text kept, `boop`). Focus returns to the "⋯" button.
  - **Make again:** opens the Make a podcast dialog with the same sources, ranges and length pre-filled (section 5.1, "Change sources" link shown). Sources since deleted are left out, with the hint "Lecture 2.pdf has been deleted, so it's left out."
  - **Delete:** inline confirm inside the sticker: "Delete this episode? Your notes stay as they are." with "Delete" (danger) and "Keep". Confirm: sticker collapses (200 ms; none under reduced motion), `tear`, toast "Episode deleted" with **Undo** (6 s). Focus moves to the next episode's "Listen", or "Make a podcast" if it was the last. Deleting an episode that is playing stops it.
- After 20: "Show 20 more" (focus to the first new episode).
- New episode arriving (from the dialog's "Later"): it appears at the top with the "New" chip and a 1.5 s `--highlight` glow (none under reduced motion).

**Phone (375 px):** stickers full width minus 16 px gutters; "Listen" and "⋯" share one row at the bottom of the sticker (Listen grows, ⋯ is 44 × 44).

---

## 4. Player (`/subjects/[id]/podcasts/[episodeId]`)

### 4.1 Layout
**Header:** "← Podcasts" back link (accessible name "Back to Biology podcasts"), subject chip, episode title (Permanent Marker 28 px; 22 px on phone), meta line `--ink-soft`: "About 6 min · 46 lines · made Tuesday". Sources line under it like the shelf (line 3), each source a link built with `passageHref()` without a chunk (opens the note or the file's text page).

**Host strip** (`PodcastHosts`): two host stickers side by side, each 64 px square (56 px on phone), radius 8, ink outline 2.5 px, emoji 32 px (`role="img"`, label "Sam" / "Jo"), name under it (bold 16 px) and role (`--ink-soft` 14 px): "explains" / "asks".
- Sam's sticker fill `--subject`, Jo's `--card`; emoji and text on them use `--on-colour` / `--ink` as the token rules say.
- **Talking:** the current speaker's sticker gets a 3 px outline, lifts (`translate(-2px,-2px)`, shadow 6 px) and a small `--highlight` chip under the name: "talking". A three-bar "sound wave" beside the chip bounces (900 ms loop). Turn change: 350 ms spring pop (1 → 1.06 → 1). The quiet host has no chip. Reduced motion / focus mode: no lift, pop or bars; the "talking" chip still moves to the speaker. Paused: chip reads "paused" on the current speaker. Not colour alone: the chip text carries it.

**Controls** (`PodcastControls`, one component used in the side card and the bottom bar):
`[⏮ Back a line] [▶ Play / ❚❚ Pause] [⏭ Next line] · [Speed 1× ▾] · [Voices]`
- Play/Pause: primary yellow, 56 × 56, icon + visible label on laptop ("Play" / "Pause"), icon only elsewhere with the label as its name; `aria-pressed` true while playing. After "finished" it reads "Play again".
- Back / Next: 44 × 44 icon buttons, names "Back one line" / "Next line". Back on line 1 replays line 1; Next on the last line finishes.
- Speed: native `<select>` labelled "Speed", options 0.75×, 1× (default), 1.25×, 1.5×, 1.75×, 2× (`RATES`). Applies from the next sentence.
- Voices: plain button (icon + "Voices" from 640 px; icon only with name "Voices" on phone) → voices sheet (4.5).
- **Progress** under the controls: text "Line 12 of 46 · about 4 min left" (time left = words still to say ÷ (160 × speed) words a minute, rounded up, "under a minute left" below 1) and a `ProgressBar` (value = (line − 1) / lines, `aria-hidden`; the text is the value). The bar is not a scrubber: Web Speech can't seek inside a line, so jumping is by line (Back / Next / tapping the transcript).
- Laptop only, under the progress: `.hint` "Keys: K play or pause · J back · L next".

**Breakpoints:**
- **Laptop (≥ 900):** two columns. Left, 320 px, `position: sticky; top: 16px`: a player sticker (`--card`, tape) holding the host strip, controls, progress, the lock-screen note (4.6). Right: the transcript, max 65ch.
- **Tablet (640–899):** one column: header, host strip, transcript. Controls and the progress text sit in a **sticky bottom bar** (`PodcastBar`, `--card`, 2.5 px ink top border, max 560 px centred, padding-bottom `env(safe-area-inset-bottom)`).
- **Phone (375):** as tablet. Bottom bar is two rows, 112 px + safe area: row 1 `[⏮] [▶ 56 px] [⏭]` centred, Speed select (72 px) and Voices icon (44 px) on the right; row 2 the progress text (14 px) over a full-width 6 px bar. The page gets bottom padding equal to the bar so the last transcript line is never covered.

### 4.2 Transcript
A calm reading surface: one `--card` sheet (ink outline, no rotation), rows separated by 12 px, no per-row stickers.
- Semantic: `<h2>` "Transcript" (visible, 20 px), then `<ol aria-label="Transcript, 46 lines">`. One `<li>` per line.
- Each row: host avatar (32 px, the host emoji on its fill, `aria-hidden`), then a **jump button** holding the name (bold) and the line text (16 px, 1.55, `--ink`). The button is full-row width, text left-aligned, min 44 px tall, no button chrome (hover: `--grid` background; focus: the 3 px `--focus` ring). Accessible name: "Line 12, Sam: {text}". `click`, then playback starts from that line (or moves the paused position there without playing if paused; see 4.3).
- **Sources** under a cited line's text, outside the jump button (no nested buttons), 14 px `--ink-soft`: "From **Lecture 3.pdf**, page 12" / "From **Cell structure** (note)", plus " · read from scan" for scans (scan-reading.md 6). Two cites: both, separated by " · ". Each is a **button** that opens the existing `CitationPreview` (popover ≥ 640 px, bottom sheet on phone) with the passage, the quote `<mark>`ed and "Open in note" / "Open in file" (link via `passageHref()`). Playback continues while the preview is open. Accessible name: "Source for line 12: Lecture 3.pdf, page 12". Source deleted: chip "Source deleted"; the preview shows the saved quote only.
- Frame lines and plain questions have no source line.
- **Current line:** the row gets `aria-current="true"`, a 6 px `--highlight` left band, and its text wrapped in the read-aloud mark style (`--mark` background, `--on-colour` text, 2 px radius), the same in both themes. A small "Now" chip (`--highlight`, `aria-hidden`; the `aria-current` carries it) sits after the name. Only the current line is marked (sentence-level marking inside a line is not needed).
- **Auto-scroll:** when the current line changes, scroll it to the centre of the visible area above the bottom bar (`block: "center"`), smooth, instant under reduced motion / focus mode. If the student scrolled the transcript themselves in the last 5 s, don't scroll; show a floating chip "Back to now ↓" (or "↑") above the bottom bar (laptop: bottom-right of the transcript). Tapping it scrolls back and resumes following (`click`). Focus is never moved by auto-scroll.

### 4.3 Playback behaviour
- **Shared controller:** uses the app's one `speech` controller with owner `podcast:<episodeId>`, so only one thing speaks at a time. Starting a podcast stops any read-aloud; starting read-aloud elsewhere stops the podcast (status "Stopped because something else started reading.").
- **Segments:** each line is split into sentences (`splitSentences`) and spoken one utterance per sentence, each segment carrying its line number (`part`), so pause/resume and Android behave like read-aloud. Spoken text goes through `speakable()` (science notation); the transcript shows the text as written.
- **Controller extension needed:** a `Segment` gets optional `voiceURI` and `pitch`, read at speak time (falling back to the read-aloud prefs when absent, so existing readers are unchanged). A 350 ms gap (`gapBefore`) between speakers, none within a line.
- **Play** starts from the saved line (2.5) if there is one, else line 1. **Pause** cancels and remembers the line; Play resumes from the **start of that line** (not the sentence: a line is short and restarting it reads more naturally).
- **Tap a line:** while playing, jumps and keeps playing; while paused or idle, moves the position there and starts playing (a tap is a clear "play from here").
- **Leaving the page** (route change, closing the tab) pauses and saves the line. Background play across app pages is not in v1 (section 11).
- **Speed / voice changes** apply from the next sentence.
- **Position saved** on every line change and on pause, to `studynest:podcast:<id>`.
- **Finished:** after the last line, the mark clears, `finished: true` saved, and the finished card shows (4.4 Finished). `pop` once (speech has ended, so it doesn't talk over a voice; silent in focus mode).

### 4.4 Player states
| State | What the student sees |
|---|---|
| **Loading** | Header text, host strip and controls as `.skeleton` blocks; 6 transcript row skeletons (no shimmer under reduced motion). |
| **Loading voices** | Controls shown; Play disabled with status "Getting voices ready…" for up to 1.5 s (`useVoices`). |
| **Ready** | Play enabled. Progress "46 lines · about 6 min". Saved position: "Carry on from line 12" as the Play button's visible label on laptop and name everywhere, plus a text button "Start from the beginning" under the progress (`click`). |
| **Playing** | Host strip "talking", current line marked, progress counting. |
| **Paused** | Play shows "Play"; "paused" chip on the current speaker; mark stays on the line. |
| **Finished** | End of the transcript (and in the laptop player card instead of the progress): sticker "That's the episode! 🎉" (Permanent Marker 24 px), line "You listened to all 46 lines.", buttons **"Play again"** (primary, from line 1) and **"Back to Podcasts"** (plain). When the episode has exactly one source, also "Make flashcards from it" (plain; opens Make flashcards with that source chosen, flashcards.md). The card takes focus only if focus was on the Play button (keyboard users aren't yanked otherwise). Confetti: none (calm). |
| **One line failed** (`onerror` other than interrupted/canceled) | Status "Couldn't say that line. Skipping…", continue with the next sentence. |
| **Voice failed** (3 errors in a row) | Stops. Message under the controls (`.error-text` style sticker, no red fill): "Sam's voice stopped working. Try another voice." (Jo's if it was Jo's line) with a "Voices" button. `boop` once. |
| **Stalled / screen locked** | If a sentence hasn't ended within (its words ÷ 1.5 words a second ÷ speed) + 5 s and `speechSynthesis.speaking` is false, or the page comes back from hidden and speech died: pause on that line with the status "Paused while the screen was off. Press Play to carry on." No sound. |
| **Stopped by another reader** | Status "Stopped because something else started reading." Position kept. |
| **No speech in this browser** (`!speechSupported()`) | Controls shown; Play is `aria-disabled` and opens the read-aloud popover with `NO_SPEECH`: "Read aloud isn't available in this browser. Try Chrome, Edge or Safari." A notice above the transcript: "This browser can't speak, so Sam and Jo can't talk here. You can still read the transcript." The transcript and sources work. |
| **No voices installed** | Same, with `NO_VOICES`. |
| **Only one voice on the device** | See 4.5 fallback; a one-time note under the controls. |
| **Error loading** | Sticker "We couldn't load this episode." + "Try again". |
| **Not found** (deleted, wrong subject, another student's) | Standard not-found: "We couldn't find that episode. It may have been deleted." + "Back to Podcasts". |

**Status line:** the progress text area doubles as the status (one element, `role="status"`, polite). It announces **only**: "Playing {title}" on start, "Paused", "Finished", the error and stall messages, "Stopped because…", and the one-voice note. **Never every line** (the voice is already talking; screen-reader users find the current line by `aria-current`). The "Line 12 of 46 · about 4 min left" text updates visually but sits in an `aria-hidden` span, with a visually hidden non-live copy for reading on demand.

### 4.5 Voices sheet (`ResponsiveSheet`, title "Voices")
```
Sam's voice (explains)   [ Daniel (English UK)        ▾ ]  [Try]
Jo's voice (asks)        [ Samantha (English US)      ▾ ]  [Try]
Speed                    [ 1× ▾ ]
[✓] Keep the screen on while playing          (only where supported)
                                                [Done]
```
- The two voice selects reuse the read-aloud picker exactly: groups "On this device" and "Online", page-language voices first, then "Other languages"; online voices labelled "(online)" with the hint "Online voices send the text to your browser's maker to be spoken."
- **Default pick** (first visit, or a saved voice missing on this device, silently): Sam = `pickVoice()` (the first on-device voice for the page language). Jo = the next **different** on-device voice for the page language, preferring another region (en-GB vs en-US vs en-AU) so the two sound different; if none, any other on-device voice in the page language. Online voices are used only if the student picks one (same rule as read-aloud). No guessing of voice gender.
- **One voice only** (no second on-device voice in the page language): Jo uses the same voice with a different pitch: Sam `pitch 0.9`, Jo `pitch 1.2` (also when the student picks the same voice for both). Note in the sheet under Jo's select and, once per device, under the player controls (dismiss "Got it", `click`): "Your device has one voice, so Jo uses it a little higher. You can pick an online voice for Jo in Voices." Status announces it once.
- **Try:** pauses the episode if it's playing (position kept), then speaks "Hi, I'm Sam. I'll explain things." / "And I'm Jo. I'll ask the questions." with that voice and pitch through the same controller (owner `podcast-try`). Name "Try Sam's voice". `click`.
- **Keep the screen on while playing:** Screen Wake Lock (`navigator.wakeLock.request("screen")`) while playing, released on pause, finish, leaving the page and when the page is hidden; re-requested when it comes back and is still playing. Default **on**. Hidden where the API is missing. Hint under it: "Some phones stop device voices when the screen locks."
- Done / Esc / close: saves to `studynest.podcast`, focus returns to the Voices button. Changes take effect from the next sentence. `click` on Done and on every select change.

### 4.6 Lock screen and background (be honest)
- **Media Session** (where `navigator.mediaSession` exists): while this episode owns speech, set `metadata` = `{ title: episode title, artist: "Sam and Jo · StudyNest", album: subject name, artwork: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }] }`, `playbackState` playing/paused, and handlers `play`, `pause`, `previoustrack` (back a line), `nexttrack` (next line), `stop` (pause). Cleared when the player unmounts. Many browsers only show these controls for real audio elements, so they may not appear; nothing depends on them.
- **Note under the controls**, phone and tablet only, once per device until dismissed ("Got it"): "Keep StudyNest open while you listen. Some phones stop device voices when the screen locks or you switch apps." (Laptop: not shown.)

### 4.7 Keyboard
- All controls are native buttons/selects. Tab order: header links, host strip, player controls, transcript rows (jump button, then its source buttons), finished card. On phone/tablet the bottom bar sits right after the host strip **in the DOM** (so it's reachable without tabbing through 46 lines) and is pinned to the bottom with CSS.
- Shortcuts when focus is not in a text field, select or dialog: **K** play/pause, **J** back a line, **L** next line; **Alt+Shift+R** also plays/pauses (the read-aloud shortcut). Space and arrows are not taken over.
- The controls live in `role="region"` named "Podcast player"; the transcript in its own labelled list.

---

## 5. "Make a podcast" dialog

`dialog.sheet`, max 560 px (the Make a quiz frame); phone full width with 16 px gutter, scrolls inside, buttons sticky at the bottom. Opened from the shelf, from note/file row menus (source pre-ticked) and from "Make again".

### 5.1 Step 1: Choose
Title "Make a podcast". Hint: "Sam and Jo talk through your notes so you can listen and learn. Sam explains, Jo asks the questions you might ask. Every line comes from what you pick."

1. **Sources** (`<fieldset>`, legend "What should they talk about?"): a **checkbox** list grouped "Notes" and "Lecture files", same rows as Make notes (icon, title, "updated 2 days ago" / "42 pages", scan sub-lines "12 pages · read from scan", "8 of 12 pages read · read from scan"). Disabled rows with reasons: "Still reading text…", "No text found", "Pages not read yet". Up to **5** ticked; ticking a sixth is refused with the inline hint "Pick up to 5." (`boop`, the box stays unticked). Opened from a row or Make again: those rows ticked, the list collapsed to "From **Lecture 3.pdf** and **Cell structure**. Change sources" (link, `click`).
2. **Page range:** each ticked long file (`fitsOneSet = false`) shows the shared `PageRangeFields` under its row (fields, quick picks "Best fit / 20 pages / 50 pages (or All N pages)", validation copy and live-region timing exactly as flashcards.md "Long files"), budget `PODCAST_MAX_CHARS`. Files that fit get the "Choose pages" link. Hint wording: "Covers every passage on pages 1–6." / "Sam and Jo will skim pages 1–20, a quick tour of the lot." No "remembering where you got to" (each episode stands alone).
3. **Coverage line** for the whole selection (`.hint`, polite live region, 600 ms after the last change): fits: "Sam and Jo can cover all of this."; more than one request reads: "That's a lot, so Sam and Jo will cover it evenly, a quick tour. For more detail, pick fewer pages."; very little text (under `MIN_SOURCE_CHARS` in total): "There isn't much text here yet. Tick another source or add a paragraph." (button stays enabled; the server's message still applies).
4. **Length** (`.seg`, `role="radiogroup"`, legend "How long?"): **"Quick · about 3 min"** | **"Standard · about 6 min"** (default Standard). Hint: "Short notes may make a shorter episode."
5. Footer: `QuotaChip` "2 of 3 left today" + hint "Each episode uses one go. Listening again is free." Buttons "Cancel" (ghost) and **"Make podcast"** (primary, full width on phone; disabled until at least one source is ticked).

Validation on submit only (never while typing): page-range errors as flashcards.md; focus to the first invalid field; `boop`.

### 5.2 Step 2: Writing
- **Animation** (`PodcastWriting`): the two host stickers side by side, a speech bubble above each; three dots fill in Sam's bubble, then Jo's, alternating (1.6 s loop), with a 2° tilt toward the speaker. Reduced motion / focus mode: static stickers, both bubbles showing "…".
- **Rotating line** (every 3 s, decorative, `aria-hidden`): "Reading your notes…" (one file range: "Reading pages 7–12…"; sampled: "Skimming your notes…") → "Planning the episode…" → "Sam and Jo are writing their lines…" → "Checking every line against your notes…" → "Nearly there…".
- **Live region, once:** "Writing your podcast. This takes about 30 seconds."
- Under the animation: "You can close this. We'll tell you when it's ready." Closing keeps the request running; on completion a toast "Your Biology podcast is ready" with "Listen" (link to the player). The shelf refreshes.
- **Cancel** (ghost button under the line): aborts the request (the generation runs in a route handler or action that passes the abort signal to `runAiTask`; on abort before the reply, nothing is saved and the go is refunded). The dialog goes back to Step 1 with every choice kept and the hint: "Stopped. If Sam and Jo had already finished, the episode is on your shelf." (`click`, no other sound.)
- No sound while writing. Focus stays on the dialog's close button.

### 5.3 Step 3: Ready
- Title (takes focus): "Your podcast is ready! 🎧" (`pop`, only if the dialog is still open).
- The episode title in bold; line "About 6 min · 46 lines · Sam and Jo"; line "Every line comes from your notes. Tap a source under any line to check it."
- When `sampled`: "It was a lot to cover, so Sam and Jo kept to the main points across all of it. For more detail, make one from a few pages at a time."
- When the episode is under half the target length: "Your notes had enough for about 3 minutes."
- Quota chip updated. Buttons **"Listen now"** (primary: goes to the player and starts at line 1; if the browser refuses to speak without a fresh tap, the player opens Ready with Play focused) and **"Later"** (ghost: closes; the shelf shows the new episode with "New" and the glow).

---

## 6. Messages

### 6.1 Format
Same as the other makers: the dialog body is replaced by a sticker with one illustration emoji, ink text, the quota chip, and the buttons named. Never a red wall of text. The message title takes focus. `boop` unless the table says none.

### 6.2 Table
| Case | Emoji | Copy | Buttons | Sound |
|---|---|---|---|---|
| Daily limit (0 of 3, or the 9 tries used) | 🌙 | "You've made all 3 podcasts for today. More tomorrow! Your episodes are ready to play any time." | "Close" | `boop` |
| App allowance used | 🌙 | "Today's free AI allowance is used up. Try again tomorrow. Your episodes are safe." | "Close" | `boop` |
| AI busy (Groq rate limited and the fallback failed too) | 🌀 | "Sam and Jo are a bit busy right now. Try again in a minute. This one didn't use up a go." | "Try again", "Close" | `boop` |
| Failed / unusable reply / network | 🌀 | "The script got muddled. Try again. This one didn't use up a go." | "Try again" | `boop` |
| Nothing to talk about (too little text, or under 6 grounded teaching lines) | ✏️ | "There isn't quite enough here for an episode. Add a paragraph or two, or tick another source. This one didn't use up a go." | "Back" | `boop` |
| Already made from this exact text, and that episode is still on the shelf (cache hit) | 🎧 | "You already have an episode from this exact text: **{title}**." Free, no go used. | "Open it" (primary), "Make a fresh take" (plain; skips the cache and uses a go; its accessible name ends "uses 1 go"), "Back" | none |
| Same text, but that episode was deleted (cache hit) | | Treated as a normal success: the cached script is saved as a new episode for free; Ready step adds "Made from your earlier script, so it didn't use a go." | | `pop` |
| Shelf full (50 in this subject) | 📚 | "This subject has 50 episodes, the most it can hold. Delete an old one to make room." | "Close" | `boop` |
| Not configured (production with no AI key) | 🔌 | "AI isn't set up yet, so podcasts can't be made right now." | "Close" | `boop` |

"Back" and "Try again" return to Step 1 with all choices kept ("Try again" submits again at once).

When the limit is already 0 before opening, the dialog opens straight onto the limit message (button stays enabled so the reason is discoverable).

---

## 7. Daily allowance

- **Per student: 3 episodes a day, 9 tries** (failures included, 3× the goes like every other maker), new quota kind `podcast` in `DAILY_LIMITS` / `DAILY_ATTEMPTS`, reset at local midnight (`profiles.timezone`). Needs `ai_usage.kind` widened in a migration (drop and re-add the CHECK, as the scan migration did).
- **Why 3:** one episode is the heaviest request in the app: about 2,500 tokens of passages + ~700 of rules + up to 3,500 reply tokens (gpt-oss reasoning included) ≈ **5,000–6,500 tokens**. gpt-oss-120b's app-wide self-stop (`MODEL_BUDGET`, 180,000 tokens a day) is shared with quizzes, chat, mindmaps and study notes, so ~30 episodes would empty it for everyone. 3 per student keeps one keen student from using more than about a tenth of the day. Tokens, not requests, are the binding limit for this model.
- Only successful, non-cached episodes count; the chip shows what the server says, refreshed after each attempt ("2 of 3 left today"; `quotaLabel`).
- Playing, replaying, renaming, deleting and changing voices never use a go and work when the allowance is used up.

---

## 8. Sounds (all through `useSound()`; nothing new)

| Action | Sound |
|---|---|
| Play, Pause, Back a line, Next line, Speed change, Voices, Try, Done, a transcript line tap, a source button, "Back to now", "Start from the beginning", "Got it" | `click`, played with `{ duringSpeech: true }` like the read-aloud bar (the press is the student's own action) |
| Shelf: Make a podcast, Listen, menu items, Keep, Show 20 more; dialog checkboxes, quick picks, length, Cancel | `click` |
| Episode made (Ready step, dialog open) | `pop` |
| Episode finished playing | `pop` (after the last line has been spoken) |
| Renamed | `pop` |
| Episode deleted | `tear` |
| Any message in 6.2 marked `boop`, inline validation errors, voice failed (once), rename/save failed | `boop` |
| While writing, per line, turn changes, stalls | **nothing** |

- One sound per action: e.g. tapping "Play again" plays `click`, never `click` + `pop`.
- **Speech wins:** while Sam or Jo is talking, every other UI sound is skipped except player-control clicks and `chime`.
- **Focus mode:** only `chime` plays; the podcast itself keeps playing (the student asked for it, like read-aloud). The chime may play over a voice (existing exception).
- Sound effects off: everything still works; the podcast is speech, not a UI sound, so it plays with effects off. The Settings volume slider doesn't apply to speech (system volume does).

---

## 9. Motion

- Host "talking" lift + pop (350 ms `cubic-bezier(.3,1.8,.5,1)`), sound-wave bars (900 ms loop), writing bubbles (1.6 s loop), shelf delete collapse (200 ms), new-episode glow (1.5 s), smooth auto-scroll.
- **Reduced motion and focus mode:** none of these; auto-scroll is instant; the "talking" / "paused" chip, the mark and text still change. No confetti anywhere in this feature.

---

## 10. Accessibility (WCAG 2.1 AA check)

- **Contrast:** existing tokens only. Current line = `--mark` + `--on-colour` (≥ 12:1 both themes); host fills `--subject` / `--card` with on-colour / ink text; chips as in design-system.md. Status is always text ("talking", "paused", "Now", "Line 12 of 46"), never colour alone.
- **Screen readers:** transcript is an ordered list with `aria-current` on the playing line; jump buttons named "Line 12, Sam: …"; source buttons named with the line number; host emoji `role="img"` with names; the sound-wave bars and tape `aria-hidden`. The status region is polite and quiet (4.4 "Status line"): no per-line announcements. The feature never moves focus while playing.
- **Keyboard:** everything reachable and operable (4.7); dialogs and sheets are native `<dialog>` with focus trap and Esc, focus returning to the opener. Visible 3 px `--focus` ring with 3 px offset on every control, including the borderless jump buttons.
- **Targets:** ≥ 44 × 44 px everywhere (Play 56); source links get 44 px tall hit areas via padding.
- **Zoom / reflow:** at 200 % zoom and at 320 px width the bottom bar wraps (speed and voices move to row 2) and nothing scrolls sideways.
- **Captions by design:** the transcript is the full text of the audio, so deaf and hard-of-hearing students get everything; sources work without audio.
- **Headings:** `h1` episode title (player) / "Podcasts" (shelf); `h2` "Transcript"; dialog step titles.
- **Dark mode:** chalkboard tokens; host stickers, mark, bar and sheet all use theme tokens; the bottom bar's top border is `--ink` so it reads on dark paper.

---

## 11. Not in v1 (out of scope, may come later)
- **Download as MP3** or any recorded audio: Web Speech can't be recorded reliably in browsers, and stored audio would cost storage. Playing in the app only.
- Background play while moving to other app pages (a global mini player), and guaranteed playback with the screen locked.
- Choosing or renaming the hosts, more than two hosts, other languages.
- Editing the script by hand, sharing episodes, a play count synced across devices.

---

## 12. Demo mode (no `GROQ_API_KEY`)

A deterministic local generator `fakePodcast(passages, length, subjectName)` in `src/lib/ai/fake.ts` returns the same JSON shape, so it goes through the same normaliser:
- `title`: `"Talking through " + label(first sentence of the first passage)` (the existing `label()`: first 6 words, trailing punctuation removed, ≤ 60 characters).
- Lines: for each passage in order, for each of its sentences that are 25–300 characters long (up to 4 per passage), until there are **6** teaching lines (Quick) or **12** (Standard):
  1. `{ speaker: "jo", text: "What should we know about " + label(sentence) + "?", passages: [] }`
  2. `{ speaker: "sam", text: sentence (verbatim), passages: [p.ref] }`
- The server adds the four frame lines as in production.

So for a demo note whose first sentence is "Mitochondria are the powerhouse of the cell." e2e can assert: title "Talking through Mitochondria are the powerhouse of the", line 1 "Hi, I'm Sam.", line 2 starts "And I'm Jo. Today we're talking through", line 3 is Jo "What should we know about Mitochondria are the powerhouse of the?", line 4 is Sam with exactly that sentence and a source "From **{note title}** (note)", last line "Nice work listening. See you next time!". A note with fewer than 6 qualifying sentences produces fewer than 6 teaching lines, which gives the "nothing to talk about" message (useful for that e2e case). Speech in e2e: Playwright's Chromium has `speechSynthesis` but may have no voices; tests stub `window.speechSynthesis` (as the read-aloud tests do) to drive playing, paused, finished and voice-failed states.

---

## 13. States summary

| State | Where | What the student sees |
|---|---|---|
| No sources yet | shelf | Shared "nothing to work from" state: marker "No episodes yet", "Add a note or a lecture file first, then Sam and Jo can talk you through it.", "+ Write a note" (primary), "Upload a file". "Make a podcast" hidden. |
| No episodes yet | shelf | Sticker with tape and the two host stickers: marker line "No episodes yet", sub-line "Turn your notes into a short chat between Sam and Jo. Listen on the bus, at the gym or with your eyes closed.", "Make a podcast" (primary) + quota chip. |
| Loading | shelf | Header, then three sticker skeletons. |
| Error loading | shelf | Sticker "We couldn't load your podcasts." + "Try again". |
| Speech unsupported / no voices | shelf | Notice above the list: "This browser can't speak, so Sam and Jo can't talk here. Try Chrome, Edge or Safari. You can still read the transcripts." (no voices: the `NO_VOICES` text). Making stays allowed. |
| Picking | dialog | 5.1 |
| Writing | dialog | 5.2, Cancel available |
| Ready | dialog | 5.3 |
| Errors | dialog | 6.2 |
| Ready / playing / paused / finished | player | 4.4 |
| Voice failed, stalled, one voice, stopped by another reader | player | 4.4 / 4.5 |
| Focus mode | everywhere | Podcast plays; UI sounds silent except `chime`; no decorative motion. |
| Phone 375 px | everywhere | Bottom bar player, stacked shelf actions, full-width dialog; no sideways scroll. |
| Dark mode | everywhere | Theme tokens only. |

---

## Changelog
- 2026-12-26: First version (Phase 2, item 3).
