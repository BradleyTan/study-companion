# QA sign-off: Phase 2 podcast audio (Sam and Jo talk through your notes)

**Result: PASS** (2026-12-26). Branch `claude/project-thread-pcd4fv`: developer commits `7cfede3` (spec) and `66af8e5`..`d91b4d4` on top of `main`, plus the QA commits below. No High or Critical bugs. I found 5 bugs (2 Medium, 3 Low) and fixed them all, with tests. 7 Low/Info items are still open (listed below). None of them blocks merge.

Spec: `docs/design/screens/podcast.md`. The security review still has to happen (Designer → Developer → QA → **Security**). Open item O5 is for the security engineer.

## Automated
| Suite | Result |
|---|---|
| Lint (`eslint`), typecheck (`tsc --noEmit`) | Clean |
| Unit (Vitest) | **811 passed** in 53 files. That is 809 from the developer plus 2 new tests in `src/server/actions/podcast.test.ts`: "a per-minute rate limit is 'busy'…" and "is 'allowance' once the app's own daily budget…" |
| DB (`supabase/tests`: grants + RLS) | **ALL RLS TESTS PASSED** on a throwaway local Postgres 16 with pgvector (port 5544, deleted afterwards). `podcast_episodes` is read-only to students and limited to their own rows; B can't see, rename, delete or insert A's episodes; the 50-per-subject cap, line/source/title checks and the subject-delete cascade hold. |
| New e2e `e2e/podcast-qa.spec.ts` | 13 tests × desktop + Pixel 7 (2 are one-project only). Together with `e2e/podcast.spec.ts`: **96 passed, 6 skipped (by design), 0 failed** with `--repeat-each=3 --workers=4` |
| Regression e2e (Playwright 1.56, demo build, `next start -p 3100`, local config pointing at `chromium_headless_shell-1243`, `--trace off`, 4 workers) | Read-aloud and subject specs (`step1`, `step2`, `step2-qa`, `step2-science`, `feedback`, `note-download-qa`, `polish`): **98 passed, 8 skipped**. Everything else (`step2-pages*`, `step3*`, `step4*`, `phase2-progress*`, `scan-reading*`, `feedback-qa`): **147 passed, 11 skipped, 2 failed**. Both failures (`scan-reading.spec.ts:17`, `step4-timetable.spec.ts:114`, desktop) pass on their own (4 of 4 runs serially) and are the known parallel-load flakes from earlier sign-offs; neither touches podcasts. |
| Accessibility (axe, WCAG 2.1 AA) | 0 violations on: empty shelf, shelf with an episode, the dialog (Choose, Writing, Ready, Already made, Nothing to talk about), the player (ready, playing, finished, voices sheet), and the player and shelf at 375 px in dark mode with reduced motion |
| `/code-review` (medium, `origin/main...HEAD`) | No important findings |

## What was covered
**Making an episode (e2e + unit)**
- Subject tile: "🎧 Podcasts", accessible name "Podcasts, listen to your notes"; 375 px it spans both columns as a row tile (screenshot checked), tablet 3 + 2, laptop one row of five.
- Dialog copy, coverage line ("Sam and Jo can cover all of this." / "There isn't much text here yet…"), length radios (Standard default), quota chip, "Pick up to 5." refusal (unit and code review), page ranges with podcast wording (`rangeHint` "Sam and Jo will skim…").
- **Cancel while writing** (request held with `page.route`): back to Step 1 with the note and "Quick" still chosen, the hint "Stopped. If Sam and Jo had already finished, the episode is on your shelf.", Cancel focused while writing, chip still "3 of 3", and after a reload the shelf is still empty. Server side (unit): an abort before the reply throws `AiCancelled`, nothing is saved and the go is refunded; an abort before the AI call never reaches the provider.
- **Closing the dialog while writing**: the request carries on; the toast "Your Chemistry podcast is ready" with **Listen** appears, the shelf shows the episode with "New" and "2 of 3 left today", and Listen opens the player.
- **Already made vs fresh take**: the same note again gives "You already have an episode from this exact text: **…**." with no chip and no sound, focus on the title; Back keeps the choices; "Make a fresh take, uses 1 go" makes a second episode and the chip drops to "1 of 3". A deleted episode's script is saved again for free with "Made from your earlier script, so it didn't use a go." (unit).
- **Messages**: busy, muddled (network reset), nothing to talk about, daily limit (3 made, or 9 tries all refunded), app allowance, shelf full at 50, not configured. All give the go back where the spec says so (unit + e2e).
- Quota: reserve first, settle on save, refund on cancel, failure, too few lines and "full". The chip always shows the server's number.

**Player (e2e with a speech stub)**
- Play/Pause/K/J/L, tap a line to jump, the "talking"/"paused" chip, `aria-current` + `<mark>` on the current line only, 350 ms gap on speaker change, Jo in a second voice, speed applies from the next sentence, voices sheet, finished card ("That's the episode! 🎉", "You listened to all 28 lines.", status "Finished"), "Listened" and "Carry on · line 5 of 28" on the shelf.
- **One line fails**: status "Couldn't say that line. Skipping…" and it carries on. **Three failures in a row**: stops with "Jo's voice stopped working. Try another voice." (named after the speaker of the failed line) and a Voices button; Done returns focus to Voices; Play carries on from that line.
- **One voice on the device**: Sam pitch 0.9, Jo pitch 1.2 on the same voice; the note under the controls and in the sheet; announced once; "Got it" hides it for good (after reload too).
- **Auto-scroll and "Back to now"**: following by default; after a real wheel scroll the next line change shows "Back to now ↑" instead of scrolling, and tapping it brings the current line back into view and hides the chip. Focus is never moved.
- **`?play=1` (Listen now)**: starts at line 1 as soon as voices are ready ("Hi, I'm Sam." spoken, Sam talking) and the address loses `?play=1`.
- **No speech in this browser**: the notice above the transcript, Play `aria-disabled` and pressing it shows "Read aloud isn't available in this browser. Try Chrome, Edge or Safari."; transcript and source previews still work; the shelf notice reads the shelf wording.
- **Stopped by another reader / stall** (code review): the status texts and conditions match 4.4; the stall timer is words ÷ 1.5 ÷ speed + 5 s (+ the turn gap) and checks `speechSynthesis.speaking`.

**375 px, dark mode, reduced motion, focus mode, sounds**
- 375 px: no sideways scroll on the shelf, dialog and player; every control in the player is at least 44 × 44 (after bug 5); the bottom bar is `position: fixed` and never covers the end of the transcript or the finished card (after bug 1).
- Dark mode + reduced motion at 375 px: axe clean; the talking host has no lift (`transform: none`) and no sound-wave bars, the "talking" chip still carries the state. Focus mode switches off all animation through the global `[data-focus-mode] *` rule.
- Sounds (code review of every control): player controls, transcript taps, source buttons, Back to now, Start from the beginning and Got it all play `click` with `{ duringSpeech: true }`; `pop` on Ready (dialog open only), on Renamed and once on Finished; `tear` on Delete; `boop` on messages, validation, rename failure and voice failure (through the controller's `onFail`, once). Nothing plays while writing or per line. The "Already made" message is silent.

**Shelf**: rename (empty → "Give it a name.", Enter saves, toast "Renamed"), delete with inline confirm and Undo, "Make again" with a deleted source ("Cells has been deleted, so it's left out." and Make podcast disabled when nothing is left).

**Deleted sources and citation links**: a live citation's "Open in note" goes through `passageHref()` (`/notes/<id>?quote=…`); the header source links too. After the note is deleted the header and the line show "Source deleted", the header loses its link, and the preview shows the saved quote with no "Open in" link. **Subject delete** removes its episodes (the player URL shows the not-found page; the DB cascade is in the RLS tests).

**Read-aloud still works**: the shared controller change only adds optional `voiceURI`/`pitch`/`rate` per segment, per-reader messages and `update()`; the read-aloud e2e in `step2*`, `feedback` and `note-download-qa` all pass, and `speech.start` resets the messages to the read-aloud texts for every other reader.

**Model output and injection** (developer's unit tests, checked in code): replies zod-checked; speakers only `sam`/`jo`; control, zero-width and bidi characters stripped; markdown removed; each teaching line must cite 1–2 sent refs and pass `isGrounded` + `contradictsPassage`; refs mapped to the student's own chunk ids; titles cleaned; text renders only as React text. Notes that contain instructions stay passage data in delimited blocks.

## Bugs found and fixed
| # | Severity | Bug | Steps to reproduce | Fix |
|---|---|---|---|---|
| 1 | **Medium** | At 375 px the bottom bar grows with its notes (lock-screen note on first visit: 238 px; plus one-voice or voice-failed notes: more), but the page kept a fixed 128 px at the bottom, so the end of the transcript and the finished card sat under the bar and couldn't be scrolled into view. | Pixel 7 at 375 × 740, first visit to a player, scroll to the bottom: the transcript card's last edge and (after finishing) most of the finished card were hidden behind the bar. | `6273190`: the player measures the bar (`ResizeObserver`, `--podcast-bar-h`) for the page padding, the "Back to now" chip position and the "back in view" check. Test: "375 px: the bottom bar never covers the last line or the finished card…" |
| 2 | **Medium** | A per-minute rate limit was shown as "Today's free AI allowance is used up. Try again tomorrow." The spec has a separate "AI busy" message, and gpt-oss-120b's free plan allows about one episode a minute, so this is the most likely stop when two students make episodes close together. | Groq key set, no Cloudflare, Groq answers 429 with `retry-after: 45`: `makePodcast` returned `allowance`. | `7454bc1`: when every provider answers 429 but the app's own budget still has room, the result is `busy` ("Sam and Jo are a bit busy right now. Try again in a minute. This one didn't use up a go.", Try again / Close). Unit tests for both cases; e2e for the message. |
| 3 | Low | Pressing Space on Play (or on a transcript line) counted as the student scrolling, so keyboard users lost auto-scroll and got a "Back to now" chip right after starting. | Focus Play, press Space, let line 1 end: "Back to now ↓" appeared and the transcript stopped following. | `6273190`: Space on a button, link or field is a press, not a scroll. Test: "Space on Play isn't a scroll…" |
| 4 | Low | After Cancel, if Sam and Jo had in fact finished (the hint says so), the shelf and the quota chip didn't show it until a reload. | Code review: `cancel()` aborted the fetch and returned to Step 1 without refreshing. | `7454bc1`: Cancel refreshes the route and re-reads the quota. |
| 5 | Low | The header's source link ("Cells") was 33 px wide (spec: 44 × 44 everywhere); the one-voice note was never announced (spec 4.5 "Status announces it once"). | `smallTargets()` at 375 px; code review. | `6bc35f3` (`min-w-11`), `6273190` (one polite announcement, read from storage so a dismissed note stays quiet). Covered by the 375 px and one-voice tests. |

## Open items (none blocks merge)
- **O1 (Low).** Delete has no 200 ms collapse animation (spec 3); the sticker just disappears. The `tear` sound, toast and focus move are right.
- **O2 (Low).** Delete and Undo revalidate the subject page but not the shelf route. If the shelf refreshes in between (for example after a rename), Undo restores the episode on the server but it only reappears after a reload. Suggestion: `revalidatePath` the podcasts route in both actions, or `router.refresh()` after Undo.
- **O3 (Low).** Cancel after the server has already saved the episode: the go is used and the episode is kept (the hint says so). The refresh from bug 4 can race the save, so the shelf may still need a reload. Accepted by the spec's copy.
- **O4 (Info).** The "ready" toast lives in the dialog's component. Closing the dialog and then leaving the page while writing still saves the episode, but no toast appears anywhere. The spec doesn't promise more.
- **O5 (Low, for security/developer).** "Busy" relies on `appAllowanceLeft`. If Groq's own daily cap (now 100 requests a day per model on the free plan, see `MODEL_BUDGET` note and PLAN 3k) is hit before the app's 900-request cap, students see "busy, try in a minute" all day instead of "try tomorrow". Same trade-off as scan reading; lowering the shared caps fixes both.
- **O6 (Info).** Back/Next while paused stops the controller, so the host strip drops the "paused" chip until Play. The position, mark and progress are right.
- **O7 (Info).** `/api/podcast` sets `maxDuration = 300`; with a 20 s Groq wait, a 60 s Groq timeout and a 60 s Cloudflare timeout one make can take ~140 s. Check against the Vercel free plan's function limit before going live (same note as scan reading O4).

## Not tested (by instruction or environment)
Real device voices (how Sam and Jo actually sound, region picking on real voice lists), the Media Session lock-screen controls, Screen Wake Lock, iOS/Android behaviour with the screen locked, and a browser refusing to speak without a fresh tap on `?play=1`: headless Chromium has no real voices, so speech is a stub. Real Groq/Cloudflare script quality was not tested: there are no keys here and I was told not to touch live services; the local generator stands in. The Playwright MCP isn't available in this session, so I explored by hand with throwaway scripted Playwright probes and screenshots. The Next.js build stopped once on a security advisory and passed on retry; I didn't run `next upgrade` or change dependencies.
