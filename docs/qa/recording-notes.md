# QA sign-off: Phase 2 notes from a recording (record or upload audio, transcript + summary note)

**Result: FAIL** (2027-01-01) for developer commit `a473e1e` on `claude/project-thread-v4367z`. The feature works end to end in demo mode, and the spec's states, copy, quota and accessibility hold up. It fails sign-off for three reasons:

1. An existing e2e test breaks in both projects (**F4**), so CI is red.
2. Uploaded audio can stay in Storage indefinitely, against spec section 0 and the privacy page (**F1**).
3. A crafted request can spend the shared listening time without using a go (**F2**; the security review rates the same issue High, as RN-1).

I changed no application code. I added three test files (listed below).

Spec: `docs/design/screens/recording-notes.md`. The security review (`docs/security/recording-notes.md`, verdict *blocked*) was written at the same time and overlaps F1/F2 (RN-3/RN-1). **Fixes are being written now**: while I tested, uncommitted changes appeared in the working tree. They add a server-side length check (`src/server/audio-length.ts`), one recording path per student, a daily sweep in `/api/keep-awake`, and no transcript cache. None of that is covered by this sign-off. All results below are for `a473e1e` (production build made before those edits, and unit tests re-run in a clean `a473e1e` worktree). Re-test once they are committed; see "For the re-test".

## Automated
| Suite | Result |
|---|---|
| Typecheck (`tsc --noEmit`), lint (recording files) | Clean |
| Unit (Vitest), clean `a473e1e` worktree | **867 passed, 1 failed** in 60 files. That is 857 from the developer plus 11 from QA (`src/server/recording.qa.test.ts` 8, `src/lib/recording/injection.qa.test.ts` 3). The one failure is `src/server/actions/review.test.ts` "a retried undo removes only the grade it was for", an older flaky test that this change doesn't touch (F10). |
| `e2e/recording.spec.ts` (developer) | **8 passed** (desktop + Pixel 7) |
| New `e2e/recording-qa.spec.ts` | 21 tests × 2 projects. Together with `recording.spec.ts`, `--repeat-each=2 --workers=4`: **82 passed, 18 skipped (the message-copy tests run on desktop only, by design), 0 failed** |
| `e2e/feedback-qa.spec.ts` (copy changed by this commit) | **10 passed, 2 failed**: `feedback-qa.spec.ts:50` in both projects (F4) |
| Accessibility (axe, WCAG 2.1 AA) | 0 violations: Choose (upload tab) and Ready at desktop; Recording and Done at 375 px in dark mode with reduced motion |
| DB tests (`supabase/tests`) | Not run. The new checks (`audio` quota kind, RLS, bucket audio types) were read but not executed. Run `npm run test:db` before merge. |
| `/code-review` | Not run as a plugin (the brief says no subagents). I did a full manual review of the diff instead; the findings are below. |

## What was covered
**Making a note (e2e + unit)**
- Header button "🎙 From a recording", accessible name "Make a note from a recording". Empty box copy "No notes yet. Type your first one, let us make notes from your lecture files or a web page, or record a lecture." with the three buttons. At 375 px with a note, the three header buttons wrap onto two rows under "Notes", each 44 px or taller, with no sideways scroll (screenshot checked). The spec allows the wrap.
- Upload: the accept list, the name prefilled from the file ("week_3_enzymes" → "week 3 enzymes"), "Your file · 0:03", Make notes → Done ("Recording: …", audio length, word count, "summary + N key points", chip "2 of 3"), and Open note opens the editor with the intro line, Summary, Key points and What was said.
- Refused before upload, with `role="alert"`: not audio ("We couldn't play that file. Try an MP3, M4A or WAV."), **over 10 minutes** (a real 14:20 WAV: "That recording is 14:20 long. Notes from a recording work with up to 10 minutes. Trim it, or record the part you need."), **over 25 MB** ("That file is over 25 MB.").
- **Recording** with Chromium's fake microphone: Start, the REC clock, Pause/PAUSED/Resume, Stop, "Your recording · 0:0x", the name "Recording 1 Jan, 14:20", and the note is made. **Wall clock**: with `page.clock`, one 3:05 jump fires the interval only once (like a throttled background tab), and the clock still shows "REC 3:05". A further jump stops the recording on its own with "We stopped at 10 minutes." and "Your recording · 10:00".
- Closing (Escape) mid-recording throws the recording away. Reopening shows Start recording. The microphone tracks are stopped (code review: `releaseMic` in `onstop`, on close and on unmount).
- Microphone refused: the spec's copy, and no recording state. No `MediaRecorder`: the dialog opens on Upload audio, Record now is disabled, and the hint shows.
- **Quota**: 3 different files take the chip 3 → 2 → 1 → 0. The same bytes again are made from the cache and the chip doesn't move. At 0, Start recording and Choose an audio file are disabled and the hint "You've made 3 notes from recordings today. More tomorrow." shows.
- **Messages** (server answers played with `page.route`): `busy` (130 s → "about 3 minutes"; no wait → "about 1 minute"), `limit`, `allowance`, `no_speech`, `too_long`, `failed`, `full`, `not_configured`. Each shows the spec's copy, moves focus to the title and has Close. "Try again" appears exactly on busy/no_speech/failed and returns to Ready with the name kept.
- **Cancel** while writing: back to "Your file · 0:03", the chip stays "3 of 3", and after a reload there are still no notes. **Close while writing**: the work carries on, the toast "Your Geography note from rivers is ready" offers **Open note**, and the note opens.
- Keyboard only: Enter opens the dialog, Tab reaches "Upload audio", Space switches tab (`aria-pressed`), Escape closes.
- 375 px + dark + reduced motion: no sideways scroll in Recording, Ready and Done. Every control is 44 px or larger. The red dot has `animation: none`. Focus mode switches it off through the global `[data-focus-mode] *` rule.

**Server (unit, fetch stubbed, no live Groq)**
- Reserve first, settle once (`finally`). Refund on `busy`, `no_speech`, `failed`, `cancelled`, `too_long`; the go is used when the summary fails. Cancel before the speech model and cancel during the summary both save nothing, refund and leave the audio deleted.
- Both Whisper models hourly-limited → `busy` with the shortest wait (240 of 900/240). Both out for the day (`x-ratelimit-remaining-requests: 0`) → `allowance`, and both models are marked used up in the app budget. HTTP 400 on both → `failed`. A subject with 500 notes → `full` before Groq is asked, with the audio deleted.
- The app budget counts Whisper's real seconds (1,500 s for a file that claimed 60 s). That is correct accounting, and it is also what makes F2 possible.
- Model output and injection (RN-9): spoken "Ignore all previous instructions… `<script>`" stays inside the defused `<passages>` block (never in the system prompt, and it can't close the block). An invented summary line is dropped, not replaced. The note is only `doc/paragraph/heading/bulletList/listItem/text` nodes with no marks. A name with HTML stays literal text in the title.

**Sounds (code review)**: `Button` plays `click` by default, so every button clicks (handlers that also call `play("click")` are de-duplicated by the engine's retrigger guard). The segmented buttons and Open note call `play("click")` themselves. `pop` on Stop and on Done (dialog open only). `boop` on every file error, microphone refused, an empty name, messages and errors. The Cancel and Try again paths click. Nothing plays while writing.

## Findings
| # | Severity | Finding | Steps / evidence | Suggested fix |
|---|---|---|---|---|
| F1 | **Medium** | **Audio can stay in Storage indefinitely.** It is deleted only inside `makeRecordingNote`, and leftovers go only in `removeStaleRecordings`, which runs only when *the same student* starts another recording (and only for files older than 30 min). If step 2 never runs, the voice recording stays: the tab is closed or the network drops during or after "Uploading…", the route refuses with 401/403/413/415, or `makeRecordingInput` fails. Cancel also isn't offered during "Uploading…" (spec 3.4 shows Cancel while making). `removeFiles` ignores the Storage error. Breaks spec section 0 ("deleted straight after, whatever happens") and the privacy page. | Code: `src/server/files.ts` `removeStaleRecordings` (only caller `src/server/recording.ts:44`); `src/server/recording.ts:76-88` (parse before delete); `src/components/recording/recording-dialog.tsx:395` (no Cancel while uploading). Same as security RN-3. | A free daily sweep with the admin client (Vercel Hobby cron, `CRON_SECRET`) for `*/recordings/*` older than 1 h. Check and log `remove()` errors. Offer Cancel during upload, and on Cancel/Close/error after an upload call a small `discardRecording()` action. Reword the privacy page ("…deleted within a day if it's never written out"). *(An uncommitted fix is in the tree; not yet tested.)* |
| F2 | **Medium** (security: High, RN-1) | **The real length isn't known before sending.** A modified client claims ≤ 10 min and uploads up to 25 MB, which can be an hour or more of low-bitrate audio. Whisper hears all of it (the budget adds the real seconds), then the server says `too_long` **and refunds the go**. 9 tries a day lets one student empty both models' 6,600 s, and every student then sees "free listening time is used up". | Unit test "a file far longer than the browser claimed…": 1,500 s added to `whisper-large-v3`, status `too_long`, go refunded. Code `src/server/recording.ts:119` (sent with no length check), `:130` (`refunded("too_long")` while the comment says it counts). | Measure the length on the server before `runTranscription` and refuse without sending. When Groq hears more than 10:15, `settle(true)`. See RN-1/RN-5 for the numbers. *(An uncommitted fix is in the tree; not yet tested.)* |
| F3 | Low | **A file Whisper can't decode is reported as our fault, with "Try again".** The magic bytes pass (for example an `.m4a` holding ALAC or video, or a truncated file) and Groq answers HTTP 400 on both models. The student sees "Something went wrong on our side… Try again", and each retry spends a try and two Whisper requests with the same result. | Unit test "the speech endpoint refuses the file on both models" → `failed`. Code `src/lib/ai/transcribe.ts:85` (every non-429 → `AiUnavailable`), `:150`. | Map a 400/415 from the transcription endpoint to `bad_file` ("We couldn't play that file. Try an MP3, M4A or WAV.", no Try again), and stop trying the second model for that case. |
| F4 | **Medium** (CI) | **`e2e/feedback-qa.spec.ts:50` fails in both projects.** The new header button wraps the buttons at 375 px, and the test still expects Make notes and + New note on one row (`Math.abs(mb.y - ab.y) < 4`, received 52.8). The commit only updated that file's copy line. | `npx playwright test e2e/feedback-qa.spec.ts`: 2 failed. Layout checked by screenshot: Make notes on row 1, From a recording + New note on row 2, all ≥ 44 px, no overflow. Spec 2.1 allows the wrap. | Update the assertion to "all header buttons are below the heading, ≥ 44 px, inside 375 px" (as in the new `recording-qa` header test), or give the buttons a deliberate layout. Developer to change the test. |
| F5 | Low | **The "limit" copy can be untrue, and the upload happens first.** When the 9 tries are used up but fewer than 3 notes were made, `reserveAi` refuses and the student reads "You've made 3 notes from recordings today". `startRecordingUpload` checks only `quota.left`, so the audio is uploaded before that refusal. | Code `src/server/recording.ts:43` (no tries check), `:106` → `limit`; `recording-dialog.tsx:53`. Same pattern as podcasts (accepted there). | Check tries in `startRecordingUpload` (RN-2's per-target try does this) and word the tries case "You've used today's tries for recordings. More tomorrow." |
| F6 | Low | **The 10:00 stop depends on a timer.** The clock is wall-clock and stays right (tested), but the stop check runs in a 250 ms `setInterval`. In a hidden tab, Chrome may run timers only once a minute after 5 minutes (intensive throttling), so the recorder can run past 10:00. The browser clamps its number to 600, but the file is longer, so the server answers `too_long` after the time is spent (or, after F2's fix, before sending). After a laptop sleep the wall clock jumps although nothing was recorded, so the stop comes early with a shorter recording. | Code `src/components/recording/recording-dialog.tsx:132-140`, `:185`. | Also check `seconds()` in `ondataavailable` (it fires every 1 s from the recorder, with no timer), and set a `setTimeout` for the remaining time on start/resume. Optional: on `visibilitychange`, bank only the time the recorder actually delivered data. |
| F7 | Info | The dialog remembers the last tab between openings (spec: defaults to Record now when the browser can record). After an upload, the next opening shows Upload audio. | `recording-dialog.tsx:75`, `reset()` at `:149` doesn't reset `tab`. | Reset `tab` in `reset()`/on open if the spec's default matters; otherwise note it in the spec. |
| F8 | Info | Small spec gaps: the toast reads "Your **<subject>** note from <name> is ready" (spec: "Your note from <name> is ready"). The Done title is "Your note is ready 🎉" (spec "🎉 Your note is ready"). Stop plays `click` and then `pop` (spec: `pop`), because `Button`'s default sound isn't turned off. | `recording-dialog.tsx:297`, `:402`, `:360`. | Match the copy or update the spec. `sound={null}` on Stop. |
| F9 | Info | The cache isn't reachable at 0 left (`startRecordingUpload` refuses before the cache is checked), and a result without a summary is never cached, so "the same file again is free" (spec section 0) holds only for complete results with goes left. Moot if the cache is removed (RN-4). | `src/server/recording.ts:43`, `:152`. | Decide with the designer. If the cache goes, drop that line from the spec. |
| F10 | Info | Older flaky unit test, not from this change: `src/server/actions/review.test.ts` "a retried undo removes only the grade it was for" fails intermittently (in about half of my full-suite runs and 1 of 4 runs of the file alone, also in a clean `a473e1e` worktree). FSRS state differs (reps 2 vs 1), which looks like timing. | `npx vitest run src/server/actions/review.test.ts`, repeated. | Pin `now` in that test. Separate ticket. |

## Tests added by QA (no application code changed)
- `e2e/recording-qa.spec.ts`: empty box and 375 px header; >10 min and >25 MB refusals; cache + quota to 0 with both start buttons disabled; all nine message states and Try again; Cancel; close while writing + toast; microphone refused; no `MediaRecorder`; wall-clock clock and the 10:00 auto-stop; keyboard only; 375 px + dark + reduced motion (axe, no pulse, 44 px targets).
- `src/server/recording.qa.test.ts`: cancel (before the speech model and during the summary); Groq busy/allowance/400 with fetch stubbed; real seconds counted for a longer-than-claimed file; `full`; a leftover upload removed at the next start.
- `src/lib/recording/injection.qa.test.ts`: spoken instructions stay defused passage data, invented lines are dropped, and the note is plain text nodes (RN-9).

## For the re-test (after the fixes in the working tree are committed)
The uncommitted fixes change the API these tests call. When I last ran it against that tree, `src/server/recording.qa.test.ts` had 6 of 8 failing, for these reasons:
- `recordingPath(userId)` now takes no upload id or extension.
- `makeRecordingNote` now takes only `{ subjectId, name }`.
- The fake Ogg bytes won't pass the new length measuring; the tests need a real measurable fixture (for example the WAV generator from the e2e spec).
- The longer-than-claimed test should now expect `too_long` **before** any fetch, with 0 seconds counted.

In `e2e/recording-qa.spec.ts`, the "same file again is free" step needs changing if the cache is removed (RN-4). It should expect the chip to drop to 1. The rest of the spec doesn't depend on those internals. I'll update these tests in the re-test, then re-run both recording specs, `feedback-qa`, the unit suite and `npm run test:db`.

## Not tested (by instruction or environment)
The following weren't tested:
- Real Groq Whisper and gpt-oss output quality. There is no key here and no live calls were made; the local transcript and summary stand in.
- Real microphones and Safari's `audio/mp4` recording. Only Chromium's fake device was used.
- Supabase Storage signed uploads, bucket MIME/size limits and Storage delete policies. E2E runs in demo mode, and the DB tests weren't run.
- Real background-tab throttling and laptop sleep. These were simulated with `page.clock`.

The Playwright MCP isn't available in this session, so I explored by hand with scripted Playwright probes and a screenshot of the 375 px header.

## Developer follow-up (2027-01-01)

- F1: fixed with the security RN-3 work (daily sweep, logged remove errors, privacy line, one stored recording per student).
- F2: fixed (RN-1): the server measures the length before sending.
- F3: Groq 400/415 now returns `bad_file` after one request, no second model.
- F4: `feedback-qa.spec.ts` now allows the header to wrap (below the heading, inside 375 px, 44 px).
- F5: "limit" with goes left now says the day's tries are used up. Tries are still checked at the write-out step.
- F6: a timeout for the time left backs up the 250 ms interval.
- F7: the dialog opens on Record now again after a reset (when recording is possible).
- F8: title is "🎉 Your note is ready", Stop plays one sound. The subject name in the toast is kept.
- F9: moot, the cache is removed.
- F10: pre-existing flaky `review.test.ts`, not touched here.
- QA test files ported to the new API; `recording.spec.ts`, `recording-qa.spec.ts` and `feedback-qa.spec.ts`: 54 passed, 10 skipped by design. Vitest: 881 passed, 1 failed (the flaky review test).
