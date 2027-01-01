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

---

# QA sign-off: long recordings, up to 2 hours in parts (recording-notes.md section 6)

**Result: FAIL** (2027-01-01) for developer commit `064e86d` on `claude/project-thread-v4367z`.

Tested against spec `docs/design/screens/recording-notes.md` section 6 (and the changed lines in 0 to 3), and against the plan `long-recordings-plan.md`. I changed no application code and committed nothing.

In demo mode the feature works end to end. The browser splits the file correctly, and these all behave to spec: uploading, writing out part by part, time marks, summary steps, Stop, the 24 h stale stop, busy and "used up" waits, the read-only note, the job strip, the header pill, the quotas and the accessibility wiring. The 10-minute one-step flow still passes all its tests.

It fails sign-off for four reasons:

1. **LR-1 (High).** If a laptop sleeps during an in-app recording, the whole recording is lost. The part length is measured in wall-clock time, so a sleep makes a part "longer than 10 minutes". The server's validation then refuses Make notes and shows a raw Zod message.
2. **LR-2 (Medium).** At 375 px the header overflows sideways while the recording pill shows (a Definition of done item).
3. **LR-3 / LR-4 (Medium).** Deleting the job row is check-then-act, not atomic. Two drivers (a duplicated tab) or two parallel page loads can give back a go or listening time twice, or send one part to Groq twice.
4. **LR-10 (Medium).** A tab that was already open never picks up a job started elsewhere. It shows the job's note as an ordinary card, with no Continue or Stop, until a full reload.

## Automated
| Suite | Result |
|---|---|
| `tsc --noEmit` | Clean |
| `eslint .` | Clean |
| Vitest (full) | **964 passed, 3 expected-fail, 0 failed** (70 files). The known flaky `review.test.ts` undo test passed this run, and failed once in the baseline run before my tests were added. The 3 expected-fail tests (`it.fails`) document LR-3, LR-4 and LR-6: they pass while the bug exists and will flag when it's fixed. |
| e2e: `recording.spec.ts`, `recording-qa.spec.ts`, `recording-long.spec.ts`, new `recording-long-qa.spec.ts`, `feedback-qa.spec.ts` (desktop and Pixel 7) | **82 passed, 10 skipped, 0 failed**, plus the LR-10 test added after that run (2 passed, both projects). The skips are the fake-microphone and desktop-only message tests, by design. The `test.fail` tests in `recording-long-qa.spec.ts` (LR-1, LR-2, LR-10) are confirmed to fail for the stated reason: the raw error text "Too big: expected number to be <=675", the menu button's right edge at 385.8 px, and 0 job strips. |

New QA test files:
- `src/lib/recording/split.qa.test.ts`, 16 tests. MP3 with ID3v2, a Xing frame, junk mid-stream and ID3v1: parts are contiguous, start on a real frame, and are ≤ 600 s and < 24 MB. A 2-hour 320 kbps MP3, read in slices, stays ≤ 16 parts. Six 2-hour WAV formats run through the same decision as `prepare.ts`, and each stays ≤ 16 parts, < 24 MB and ≤ 600 s. Each part's header states its own data size. An odd-sized chunk is skipped with its pad byte. `PcmToMono` gives the same output whatever the chunk sizes. LR-6 and LR-8 are documented here.
- `src/lib/recording/long.qa.test.ts`, 5 tests: clock format past an hour, the 1:55:00 boundary, the time hint, time marks, and the "used up for today" strip and status line.
- `src/server/recording-job.qa.test.ts`, 14 tests (demo repo, Groq only as a stubbed `fetch`):
  - Quotas: 3 a day across long and short recordings. Cancel gives the go back; Stop and Done keep it. After a 2-hour job a short recording is refused with `audio_limit`. Unheard time is refunded minus the slack, and a failed part isn't charged.
  - The note: h:mm:ss marks past an hour, and the summary goes above "What was said". A part measured over 675 s is refused as past the length.
  - Waits and stale stop: a busy wait lasts at least 30 s and keeps the part. An "allowance" wait with a tab open keeps the job alive; with every tab closed it stops after 24 h, refunds and keeps the go. The stale check uses `touchedAt`.
  - Drivers: a second tab waits, and takes over once the first has been quiet for 90 s. LR-3, LR-4 and LR-7 are documented here.
- `e2e/recording-long-qa.spec.ts`, 10 tests:
  - Header pill: accessible name, link, toast when done.
  - Tab closed mid-job: the new tab shows "on another tab", then Paused with Continue ("Continue writing out Mitosis"), axe clean, and finishes after Continue.
  - A second tab: progress only, no Continue, no pill.
  - Stop confirm by keyboard: focus starts on Keep going; Escape closes it and focus returns to Stop.
  - Cancel while uploading: the confirm focuses Keep uploading; the go and listening time come back.
  - 375 px, dark mode, reduced motion: Keep working sits on top, both buttons ≥ 44 px, the bar has no transition, the strip and status line fit, and axe is clean in the dialog, strip and note view.
  - Closing after 11 minutes of recording asks "Throw away this 11-minute recording?" with focus on Keep recording.
  - LR-1, LR-2 and LR-10 as `test.fail`.

## What was tested, and results
| Area | Result |
|---|---|
| MP3 cuts | Pass. Cuts fall on validated frames; the ID3v2 tag and Xing frame are skipped; junk is resynced; parts are contiguous, ≤ 600 s and < 24 MB. See LR-6 for a trailing sliver. |
| WAV cuts and headers | Pass. Cuts fall on sample frames, and each part's 44-byte header matches its data. Large WAVs are turned into 16 kHz mono and stay ≤ 16 parts. See LR-8 (metadata over 64 KB). |
| "X of N parts" shows the real N | Pass. Uploads show N of N; the recorded clip says "2:00:00 recorded · 12 parts" (existing QA test). |
| Resume after reload | Pass (developer test). |
| Resume after tab close: Paused, then Continue | Pass. The closed tab counts as "on another tab" for up to 90 s before Continue appears (by design, `RECORDING_DRIVER_STALE_MS`). |
| One-tab driver | Pass for different tabs. Fail for a duplicated tab (LR-3). |
| Stop: strip, note, confirm focus, Escape, `tear` | Pass. See LR-5 for a narrow race. |
| 24 h stale stop, cron sweep, "allowance" wait keeps alive | Pass. |
| Busy wait (Retry-After, at least 30 s, part kept, no re-ask before the wait ends) | Pass. |
| Quotas: 3 a day, 2 h a day, refunds on Cancel and Stop, go kept on Stop | Pass, except the double refund race (LR-4). |
| Read-only note while writing (`aria-readonly`, `aria-describedby` hint, server refuses `saveNote`) | Pass. |
| Summary steps (~20-minute windows, then a final summary above "What was said") | Pass. See LR-12 (a window is lost on reload). |
| 375 px | Dialog, strip and note content pass. Header fails (LR-2). |
| Accessibility: progressbars with `aria-valuetext`, polite live regions per place, full names on Continue and Stop, confirms start on the safe choice, axe clean | Pass. |
| Sounds (code review): `click` on buttons, `tear` on Stop, `boop` on refusals, `pop` when done in the driving tab only, nothing for parts or waits | Pass. |
| Reduced motion: no pulse, no `.para-in` fade, bar transition 0 s | Pass. |
| 10-minute flow | Pass. `recording.spec.ts` and `recording-qa.spec.ts` are all green. |

## Bugs found
| ID | Severity | Where | What, and how to reproduce |
|---|---|---|---|
| LR-1 | **High** | `src/components/recording/recording-dialog.tsx:204`, `:227`; `src/lib/validation.ts:313`; `recording-dialog.tsx:480` | **A sleep mid-recording loses the recording.** The clock and each part's `sec` are wall-clock time. If the laptop sleeps (or the page is frozen) for more than about 75 s while recording, no audio is captured, but on waking the current part is stamped with the whole gap, for example 25 minutes. `startRecordingJob` refuses parts over 675 s, the dialog shows the raw Zod text "Too big: expected number to be <=675", and the only way on is "Start again", which throws the recording away. The clock and the daily limit also count the sleep. **Repro:** `e2e/recording-long-qa.spec.ts`, "finding LR-1": fake microphone, `page.clock` jumps 25 minutes at once, Stop, Make notes. **Fix idea:** notice a jump between ticks (a gap of more than a few seconds means time that wasn't recorded) and bank only the time actually recorded. Or cap a part's claimed `sec` at 600 + slack and let the server measure. Never show Zod text. |
| LR-2 | Medium | `src/components/recording/job-provider.tsx:227` and the app header | **The header overflows at 375 px while the pill shows.** The pill ("0 of 3", 60 px) pushes the ⋯ menu to x = 385.8, so every page scrolls sideways by about 11 px. The spec (6.5, 6.12) says the pill must not push things. **Repro:** "finding LR-2". |
| LR-3 | Medium | `job-provider.tsx:46` (`tabId` is kept in sessionStorage), `src/server/recording-job.ts:314`, `:437-443` | **A duplicated tab drives twice.** "Duplicate tab" and `window.open` copy sessionStorage, so both tabs have the same driver id and the same job id, and the server's claim accepts both. Both requests can send one part to Groq (confirmed: two transcription calls for one part). At the end, `finish()` can run twice, because `getRecordingJob` followed by `deleteRecordingJob` isn't atomic: the go is settled twice, unheard time is refunded twice, and two gpt-oss-120b summaries are made. **Repro:** `recording-job.qa.test.ts`, "finding LR-3" (`it.fails`). **Fix idea:** make `deleteRecordingJob` conditional and return whether it deleted (`delete … returning id`), and settle or refund only when it did. Give each page its own id on load, not one kept in sessionStorage. |
| LR-4 | Medium | `src/server/recording-job.ts:97-98`, `:103-108`, `:116-121`; called in parallel by `src/app/(app)/layout.tsx:31` and `src/app/(app)/subjects/[id]/page.tsx:56` | **A stale upload is cancelled twice.** The layout and the page both call `loadRecordingJob` for one navigation. A stale upload is then cancelled twice, and `settleAi(false)` runs twice. Confirmed: the student's go count falls from 2 to 0, so they get a free extra recording. A day-stale running job would also be ended twice (a double refund and two note writes). **Repro:** "finding LR-4" (`it.fails`). **Fix:** the same atomic delete as LR-3, or keep clean-up out of page reads. |
| LR-10 | Medium | `src/components/recording/job-provider.tsx:56` | **An already-open tab doesn't see a new job.** `useState(initialJob)` is seeded once; the app layout stays mounted, and later `initialJob` props (from `router.refresh` or navigation) are ignored. The poll runs only when a job is already known. A tab opened before the job started shows the job's note as an ordinary card, with no strip, Continue or Stop, until a full reload. The note page shows "Finishing…" and stays read-only. **Repro:** "finding LR-10" (`test.fail`). |
| LR-11 | Medium (risk) | `src/lib/limits/ai.ts:46` (`JOB_MAX_BYTES` = 300 MB), `src/server/recording-job.ts:337-372` | **Storage and egress on the free plan.** One job may park up to 300 MB: a 2-hour 320 kbps MP3 is 288 MB, and a 2-hour WAV becomes 230 MB of 16 kHz mono. The parts stay in Storage through busy and "used up for today" waits, which can last overnight. Each job is also downloaded once by the server. As I understand Supabase's free plan (1 GB of storage, about 5 GB of egress a month; please check the current limits), four such uploads at once would fill Storage and break every student's file uploads, and around 15 to 20 of them would use a month's egress. In-app recordings (about 29 MB for 2 hours) are fine. **Suggest:** a much lower per-job cap (for example about 120 MB), or turning high-bitrate or long WAV files into smaller files on computers. Also track Storage use in the daily sweep. For Bradley (free-plan risk). |
| LR-12 | Low-Medium | `src/server/recording-job.ts:400-403` | **A window summary is lost on reload.** `summariseWindow(...).catch(() => [])` also swallows `AiCancelled`, and the next line still clears `windowText`. A reload or closed tab during a ~20-minute window summary loses that window for good. The final summary then leaves those minutes out, and there is no fallback to the transcript because `summaries` isn't empty. **Fix:** keep `windowText` on failure or cancel. |
| LR-5 | Low | `src/server/recording-job.ts:393-396` vs `endJob` `:116-128` | **Stop racing a part can leave a wrong first line.** If Stop lands between `writePart`'s guarded update and its `saveDoc`, `saveDoc` writes back the "Still writing: n of N" intro after `endJob` wrote "We stopped after…". The note is editable but its first line is wrong. **Fix:** save the note only while the job row still exists. |
| LR-6 | Low | `src/lib/recording/split.ts:329-335`; the in-app recorder too | **A trailing sliver part.** Summing frame lengths in floating point goes a hair over 600 s one frame early, so exactly 2 hours of MP3 makes 12 × 599.976 s plus a 13th part of 0.288 s. Any recording just over a multiple of 10 minutes makes a sliver (the in-app recorder too). Groq bills each request as at least 10 s, and Whisper tends to invent words ("Thank you.") on near-silence. **Fix:** fold a last part under a few seconds into the one before (`PART_SLACK_SEC` allows it), and compare with a small epsilon. **Test:** `split.qa.test.ts` (`it.fails`). |
| LR-7 | Low | `src/components/recording/recording-dialog.tsx:542-552` (Escape on the upload-error step), `recording-job.ts:43` | **An abandoned upload blocks new long recordings.** Closing the dialog on the "We couldn't upload part N" step (or the finish error) doesn't cancel the job. For up to 10 minutes, the next long recording is refused with "You're already writing out a long recording (<name>, 0 of N)", which is misleading, and the dialog's own state shows no job. **Test:** `recording-job.qa.test.ts`. **Fix:** cancel the job when the dialog closes in those states. |
| LR-8 | Low | `src/components/recording/prepare.ts:29` | **Big WAV metadata forces a full decode.** Only the first 64 KB is read for the WAV header, so a WAV with a large `bext`, `LIST` or cover chunk before `data` falls back to a full-memory decode, even on a phone, where the phone rule doesn't apply to WAV. **Fix:** walk the chunks with further reads. **Test:** `split.qa.test.ts`. |
| LR-9 | Low | `src/components/recording/recording-dialog.tsx:761` | **An invisible confirm keeps the page inert.** Stop in "Stop uploading?" closes the outer dialog straight away, but the confirm stays open in the top layer (invisible and modal, so the page is inert) until `cancelRecordingJob` returns. In demo mode that means until the current part's upload action finishes, because server actions run one at a time. A click on "From a recording" in that window does nothing (seen in 2 of 3 runs on mobile). **Fix:** `setConfirm(null)` synchronously before the await. |
| LR-13 | Low | `src/server/recording-job.ts:344-345` | **A read error loses a part.** A missing or unreadable part (`readFile` gives null on any Storage error) is marked "(we couldn't write out this part)" at once, without the 3 tries a Groq failure gets. A brief Storage hiccup loses 10 minutes of the lecture. |
| LR-14 | Low | `src/server/recording-job.ts:43`, `:207` | **A slow upload can be cancelled mid-part.** `touchedAt` moves only when an upload target is requested. A 24 MB part on a connection under about 0.3 Mbit/s takes more than 10 minutes, and any page load in that time cancels the job mid-upload. |
| LR-15 | Low (privacy copy) | `src/app/privacy/page.tsx:60`, `recording-job.ts:320` | **Privacy page says "never longer than a day".** Parts are deleted after a day *untouched*. A job waiting for tomorrow's listening time with a tab open is touched by every poll, so its parts can stay longer. Either reword the page or add a maximum age from `createdAt`. For the security engineer. |
| LR-16 | Low | `job-provider.tsx:156` | **Other tabs show "Paused" while a tab is still driving.** During a "used up for today" wait the driving tab asks only every 10 minutes, so its claim (90 s) lapses. Other tabs and devices then show "Paused … carry on within N h" with Continue while a tab is still driving. If they press Continue they take over (harmless), but the state shown is wrong. |

## Developer risks checked
- **Parts kept in Storage during waits.** Confirmed by design, and tested: the part is kept on busy and "used up" waits and deleted after it's written or after 3 failures. The cost is LR-11 (Storage), plus LR-15 (privacy copy).
- **`PART_SLACK_SEC = 75`.** Enough for a throttled background tab: Chrome runs timers at most once a minute, so a part ends by about 660 s, and the existing clock test passes. Not enough for sleep or a frozen page (LR-1). The server also refuses any part measured over 675 s as "past the length", which would hit a frozen-tab part even if validation let it through.
- **Storage use per job.** Up to 300 MB (`JOB_MAX_BYTES`); see LR-11. Orphaned parts (for example after a subject is deleted, when the job row cascades away) are removed by the daily sweep once they're old, so nothing leaks for good.

## Not covered
- Real Supabase Storage, RLS on `recording_jobs`, and the cron in production (demo mode only; RLS is in `supabase/tests/10_rls.sql`, for the security engineer).
- Real Groq busy and "used up" answers end to end in a browser. Server logic is tested with a stubbed `fetch`; e2e can't stub the server's `fetch` in a production build.
- MediaRecorder rotation gaps (a few ms of audio at each 10-minute boundary) and screen lock on real phones.
- The Playwright MCP wasn't available; hand exploration used scripted Playwright probes, a DOM overflow report and a 375 px screenshot of the header.

## For the re-test
Fix LR-1, LR-2, LR-3/LR-4 and LR-10. Then remove `test.fail` / `it.fails` from the matching tests, and re-run the Vitest and e2e suites above.

---

# QA re-test: long recordings (LR-1 to LR-16, and the security fixes)

**Result: PASS** (2027-01-01) for `c97a66c` (QA fixes) plus `a25921d` (security fixes) on `claude/project-thread-v4367z`. I changed no application code and committed nothing. The security engineer was editing some files in parallel (`src/server/files.ts`, `src/app/api/keep-awake/route.ts`, `supabase/tests/05_grants.sql`, not yet committed). My last runs used the working tree as it was then.

All four blocking findings (LR-1, LR-2, LR-3/LR-4, LR-10) are fixed and tested, and so are the lower ones. Two new Low findings are left for follow-up (RT-1, RT-2). Neither blocks sign-off.

## Automated
| Suite | Result |
|---|---|
| `tsc --noEmit` | Clean |
| `eslint .` | Clean |
| Vitest (full) | **999 passed, 0 failed** (73 files). No `it.fails` left. |
| e2e: `recording.spec.ts`, `recording-qa.spec.ts`, `recording-long.spec.ts`, `recording-long-qa.spec.ts`, new `recording-long-retest-qa.spec.ts`, `feedback-qa.spec.ts` (desktop and Pixel 7, fresh production build on port 3100, demo mode) | **98 passed, 16 skipped, 0 failed**. The skips are fake-microphone, desktop-only and phone-context tests, by design. No `test.fail` left. |

New QA test files:
- `e2e/recording-long-retest-qa.spec.ts`, 9 tests. Reload and the previous id, wrong files refused, resume from the right part, another computer, phone + M4A, phone + WAV, the header pill at 375 and 412 px, a slow connection, and laptop sleep.
- `src/server/recording-job.retest.qa.test.ts`, 7 tests. No double refunds across tabs, the part lock, reload mid-part, a lock that runs out, and a duplicated tab.
- `src/server/recording-job.targets.qa.test.ts`, 1 test. The 25th upload target in 24 hours is refused with "Try again tomorrow"; a target from yesterday doesn't count.

## Findings re-tested
| ID | Result | How |
|---|---|---|
| LR-1 sleep while recording | **Fixed** | e2e: 11 minutes recorded, then a 25-minute `page.clock` jump, then 1 more minute. The clock reads 12:xx, not 37:xx, and the clip says "12:xx recorded · 2 parts". Make notes writes it out and finishes, with no validation text. The old 25-minute jump test passes too. The server caps each part's claimed length at 675 s and measures the part itself (unit test). |
| LR-2 header at 375 px | **Fixed** | The pill is compact under 640 px: "n/3", or "⏳" while waiting. It is at least 44 × 44, the Menu button stays inside the screen, and there's no sideways scroll at 375 or 412 px, in both states, in both projects. The accessible name is unchanged, and axe is clean. |
| LR-3 duplicated tab / LR-4 two page loads | **Fixed** | Unit tests. Stop from two tabs, the daily clean-up and two page loads, all at once on a day-stale job, refund once and write one note line. Stop racing the final summary: one of them wins, the go is kept and nothing extra is refunded. Cancel racing a page load and Stop on a stale upload: one go back. Two tabs finishing together: one "done", settled once. A duplicated tab: the part goes to Groq once. |
| LR-5 Stop racing a part | Fixed (narrower) | The note is saved only if the job row still exists. A tiny window remains between that check and the save. |
| LR-6 sliver parts | Fixed | QA `it.fails` flipped, passes. |
| LR-7 abandoned upload blocks | Fixed | Replaced after 2 quiet minutes; closing on an upload error cancels it (developer test). |
| LR-8 big WAV metadata | Fixed | Chunks are walked with small reads (QA test flipped). |
| LR-9 invisible confirm | Fixed | The confirm closes before the cancel request. The cancel e2e passes. |
| LR-10 open tab misses a new job | **Fixed** | QA e2e flipped, passes in both projects. |
| LR-11 Storage | Fixed | A file keeps at most 2 parts in Storage. One upload target at a time, only after the part before it is seen in Storage at a size the job may hold. Recordings made here are capped at 64 MB. e2e "slow connection": 3 s per upload, never two at once, in the order 0, 1, 2. |
| LR-12 window summary lost | Fixed | Developer test. |
| LR-13 read error loses a part | Fixed | 3 tries for a recording made here; a file's part is asked for again. |
| LR-14 slow upload cancelled | Fixed | 30 minutes, and every confirmed part touches the job. |
| LR-15 privacy copy | Fixed | Parts over a day old are swept; the privacy wording is updated (for the security engineer). |
| LR-16 "Paused" while a tab still drives | Fixed | During an "allowance" wait the driver stays fresh for 11 minutes. |

## The developer's "for QA first" list
| Check | Result |
|---|---|
| Tab closed (reload) mid-job with an uploaded file, then the file chosen again | **Pass.** After a reload the page claims the job at once with the previous page's id (the same test fails when that id is removed, so it really exercises the fix). Refused with "That isn't the same file. Choose “lecture.wav” (25:00) to carry on.": same name but another size; same name and same size but another length (16 kHz, 12:30); same bytes but another name. The right file carries on from part 3. The finished note has "⏱ 10:00" and "⏱ 20:00" exactly once each, so no part was written twice. |
| Another computer | Pass. Continue writes out the 2 parts waiting in Storage, asks for the file, then finishes. |
| Phone + M4A | Pass. A job made from an M4A on a computer can't be picked up on a phone: "On a phone, long recordings need to be MP3 or WAV. Carry on from a computer, or stop and keep what's written." Stop still works, with no sideways scroll. A WAV job is picked up on a phone and finishes; the button is at least 44 px. |
| Laptop sleep while recording (`page.clock`) | Pass (see LR-1). |
| Header pill at 375 px (and 412 px) while waiting | Pass (see LR-2). Waiting was simulated by rewriting the part answer to "busy, 5 minutes". |
| Reload mid-part: the lock and the previous driver id | Pass. Unit test: with the old page's request still at Groq, the reloaded page (new id, previous = old id) is told "progress" and Groq is not called again. When the old request ends, the new page writes the next part, and the old id gets `other_tab`. A lock left by a request that died runs out and the part is then written. |
| No double refunds across tabs | Pass (see LR-3/LR-4). |
| Slow connection: one part at a time | Pass (see LR-11). |
| "Try again tomorrow" after 24 targets | **Server pass, screen fail (RT-1).** |
| 10-minute flow (regression) | Pass. `recording.spec.ts` and `recording-qa.spec.ts` are all green. |

## New findings
| ID | Severity | Where | What, and how to reproduce |
|---|---|---|---|
| RT-1 | Low | `src/components/recording/upload-part.ts:13-18` (`uploadOnce` returns only true or false), `recording-dialog.tsx` upload-failed step, `job-provider.tsx` `topUp` loop | **The "Try again tomorrow" message never reaches the student.** After 24 targets in 24 hours, `recordingPartUpload` returns `{ ok: false, error: "You've uploaded a lot of recording parts today. Try again tomorrow." }` (tested in `recording-job.targets.qa.test.ts`). The client drops the text. The dialog says "We couldn't upload part N. Check your connection and try again." with Try again. For a file job, the strip says "We couldn't upload the next part. Trying again…" and the driver keeps retrying (backing off to once a minute) until the job goes stale. Each retry logs another target. Normal use stays well under 24 (at most 16 parts, plus retries), so it's rare. **Fix idea:** have `uploadPart` return the server's error, show it, and stop retrying on that one. Demo mode skips the limit, so this can't be shown in e2e. |
| RT-2 | Low | `job-provider.tsx` (the previous id is kept in sessionStorage, which a duplicated tab copies) | **A duplicated tab takes the job from a tab that is still driving.** No double send or double refund happens: the part lock and the conditional delete hold, and a duplicated-tab probe finished with each part written once. But for an uploaded file, if the duplicate takes over before the next part is uploaded, it asks for the file again. Meanwhile the original tab, which has the file, shows "on another tab" for up to 90 s before its Continue works. It's confusing, but recoverable. |

Observation (by design, security LR-S1): a part that's with Groq when Stop is pressed now counts as used listening time.

## Not covered
- Real Supabase Storage (0-byte placeholders, `list` sizes, signed targets), the 24-target limit end to end, and RLS: demo mode only. RLS and grants are with the security engineer.
- Real Groq busy or "used up" answers in a browser (simulated by rewriting the answer), and real laptop sleep, MediaRecorder rotation gaps and phone screen lock.
- The Playwright MCP wasn't available; I explored by hand with scripted Playwright probes (a duplicated tab through `window.open`, and the previous-id check with the id removed).
