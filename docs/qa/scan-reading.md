# QA sign-off: Phase 2 scan reading (scanned PDFs and photos of handwritten notes)

**Result: PASS** (2026-12-25). Branch `claude/project-thread-pcd4fv`: developer commits `5f0ccbb`..`3fa5199` on top of `main` `822efac`, plus the QA commits below. No High or Critical bugs. I found 5 bugs (1 Medium, 4 Low) and fixed them all, with tests. 6 Low items are still open (listed below). None of them blocks merge. Every e2e failure in the full run also fails or flakes on `main` (see "Pre-existing").

Spec: `docs/design/screens/scan-reading.md`. The security review still has to happen (Designer → Developer → QA → **Security**). Open item O3 is for the security engineer.

## Automated
| Suite | Result |
|---|---|
| Lint (`eslint`), typecheck (`next typegen && tsc --noEmit`) | Clean |
| Unit (Vitest) | **756 passed** in 50 files. That is 754 from the developer plus 2 new tests in `src/server/actions/scan.test.ts`: "a per-minute rate limit is 'busy'…" and "page pictures count toward the 100 MB storage limit…" |
| DB (`supabase/tests`: grants + RLS) | **ALL RLS TESTS PASSED** on local Postgres 16. pgvector isn't installed here, so I ran a throwaway copy in which `extensions.vector` is swapped for `real[]` plus a dummy `<=>` operator. The repo files were not changed. `source_pages` is read-only to students and limited to their own rows. |
| New e2e `e2e/scan-reading-qa.spec.ts` | 7 tests × desktop + Pixel 7. Together with `e2e/scan-reading.spec.ts`: **40 of 40 passed** with `--repeat-each=2 --workers=4` |
| Full e2e (Playwright 1.56, demo build, `next start -p 3100`, local config pointing at `chromium_headless_shell-1243`, `--trace off`, 4 workers) | **244 passed, 19 skipped (by design), 3 failed.** All 3 failures are pre-existing (see below). |
| Accessibility (axe, WCAG 2.1 AA) | 0 violations on: the tray (light), the scan page after reading (light, desktop and 375 px), the no-reads panel, the Choose pages panel with a 12-page strip in dark mode with reduced motion at 375 px, and that same page mid-run and done |

## Pre-existing (not this branch)
I built `main` `822efac` in a separate git worktree, so the branch tree wasn't touched, served it on port 3101 and ran the suspect tests against both builds.
- `note-download-qa.spec.ts:169` (desktop): fails every time on both `main` and the branch. Known.
- `polish.spec.ts:121` (mobile): flaky on both (main 1 of 4 runs, branch 1 of 3).
- `note-download-qa.spec.ts:141`, `step4-timetable.spec.ts:114` and `:401`, `step2-pages-qa.spec.ts:161` (mobile): these only fail under parallel load, and they fail on `main` at the same rate or higher. With 6 repeats and 2 workers, main had 6 failures across them and the branch had 3. None of them touches scan reading. **None is caused by this branch.**

## What was covered
**Full flow at 375 px and on a Pixel 7 (e2e)**
- Photo tray: the default name; Move earlier/later with the live region "Page moved to 1 of 2." and focus kept on the button; Turn; Remove. Move earlier is disabled on page 1. The quota chip shows. An empty name gives "Give your notes a name.". No sideways scroll at 375 px.
- "Take a photo" appears only on a touch screen (Pixel 7: shown; desktop: none).
- HEIC that the browser can't decode shows "This browser can't open HEIC photos. Try Safari, or save the photo as a JPEG first." A damaged file shows "We couldn't open this photo. Try taking it again." Problem photos are not counted ("Read 1 page") and can be removed.
- Upload goes straight to the scan page with reading already started. Then "Your pages are read! ✨", the header line "Photos · 2 pages · all read", and the "Read from scan." notice. Fix text and Save give "Fixed by you" and "Page 1 saved". Make flashcards works.
- The deck link "Week 3 notes, page N · read from scan" opens `?card=…#page-N` with the passage marked. A chat citation shows "· read from scan" and opens `?quote=…#page-N` with the passage marked.

**Scanned PDF (e2e)**
- The row shows "Scanned · 3 pages" with the helper line, then "Read the pages" goes to Choose pages, showing "Uses 3 of your 10 reads left today.".
- A blank page is caught by the free pixel check: "Blank page" and "It didn't use a read.".
- 12 pages: the default range is 1–10. Asking for 1–12 gives "You have 10 reads left today. Pick up to 10 waiting pages." with focus on Last page. 10 pages read, then "Pages 11 and 12 can be read tomorrow.". The page strip has 44 px chips and accessible names such as "Page 11, waiting to be read".

**Partial runs and resume (new e2e, with server actions slowed down)**
- **Pause:** "Pausing after this page…" (disabled), then "Paused" (with focus) and "Pages … are read and saved. n pages are still waiting.". Carry on reading finishes the rest. 6 pages cost exactly 6 reads; no page was ever sent twice.
- **Leaving mid-run:** go back to the subject page, then return. The page shows "Paused" and Carry on reading completes the run. The total is 10 read, and the chip shows 0 of 10.
- **Connection lost** (`context.setOffline`): "We lost the connection", "… is saved. Check your connection, then carry on.". Back online, Carry on reading finishes and every read is counted once.
- **Service busy** (requests aborted while online): "The page reader is busy", "Try again in a few minutes. Page n didn't use a read.". Try again finishes.
- **Two tabs:** the second window shows "Reading in another window…" with no Pause button. When the run ends it comes back by itself (5 s poll) with "4 read" and the right quota.
- **Allowance used midway, tries limit, app allowance, not configured, no words, cache:** these are unit-tested (`scan.test.ts`). 10 reads then "limit". 30 failed tries then "tries". No-words and failed pages give the read back but still count as a try. Blank pages are neither a read nor a try. The same picture a second time costs nothing. "Read again" uses one read, and when it finds nothing it keeps the old text.

**Quota chip.** It always shows the server's number. 3 pages with 1 blank leaves 8. After a fix it is unchanged. Deleting a source doesn't give reads back. With 0 left, the panel shows "0 of 10 left today" (`.chip-limit`) and the tray offers "Upload now, read tomorrow".

**Deleting.** Delete source: the confirm adds "Its page pictures are deleted too." and the picture URL returns 404 afterwards (e2e). Delete subject: the picture URL returns 404 (e2e). Delete account calls `removeSourceFolder` for every source (code review). The developer's unit test covers source deletion in Storage paths.

**Storage cap.** A scanned PDF's page pictures add to `uploadStats.totalBytes`, and a photo set counts through its `size_bytes`. When storage is almost full, the next page picture is refused and its file deleted, and a new photo set is refused (new unit test). The Supabase `uploadStats` sums `source_pages.image_bytes` for non-photo sources (code review).

**Dark mode, reduced motion, focus mode.**
- Dark at 375 px with reduced motion: the scan sweep is hidden, the "Reading…" chip carries the state, pictures have `filter: none`, there's no sideways scroll and axe is clean.
- Focus mode hides `.scan-sweep` (CSS rule) and `useSound` mutes every sound.

**Sounds.** I reviewed every control: tray buttons, Add/Take photo, quick picks, Read, Pause, Carry on, Try again, Check the pages, Fix/Save/Cancel/Discard/Keep editing, Enlarge, Show all, page strip links, row links and the row menu. All go through `useSound()` (`Button`, `RowMenu` or `play("click")`). `pop` plays on done and on save. `boop` plays on every stop except Paused, on validation errors, photo problems and save failures. Nothing plays per page. One control played no sound, the panel's "Back to …" link. Fixed (bug 5).

**Copy.** Checked against the spec tables. No wording blames the student or their handwriting (I searched for "messy", "illegible", "bad photo", "your handwriting" and similar). The only handwriting line is the spec's own: "Handwriting can trip us up…".

**Accessibility.**
- Page pictures and tray thumbnails have `alt="Page N"`.
- The textarea is labelled "Text on page N" with its hint linked by `aria-describedby`.
- Keyboard only: Enter on "Fix text", Esc with no changes closes the editor, Esc with changes asks "Discard your changes?", "Keep editing" returns focus to the textarea, Ctrl+Enter saves, and focus goes back to "Fix text" (e2e).
- The panel title takes focus when reading starts, on Paused and on done.
- The progress bar has `aria-valuetext`.

**Model output and injection.** Unit-tested by the developer, and I checked the code. Replies are zod-checked, control and bidi characters are stripped, text is capped at 8,000 characters, and it renders only as text in a `white-space: pre-wrap` `<p>` (no `dangerouslySetInnerHTML`). Page text that looks like instructions stays page text.

**Code review.** `/code-review` at medium on `822efac..HEAD` found no issue in the scan-reading change. It flagged one issue in `src/components/subject-form.tsx`, which is not in this diff (it came with the progress feature; see O7). My own review turned up bugs 1, 4 and 5 and the open items.

**Regression.** The full suite (Steps 1–4, polish, feedback, note download, progress) passes apart from the pre-existing failures above.

## Bugs found and fixed
| # | Severity | Bug | Steps to reproduce | Fix |
|---|---|---|---|---|
| 1 | **Medium** | A per-minute rate limit was shown as "Reading is resting for today" ("Today's free reading allowance for the whole app is used up…"). Students were told to come back tomorrow when the right message is "The page reader is busy… try again in a few minutes". On the free plan (about 2 pages a minute) this is the most likely stop in a 10-page run. | Groq key set, no Cloudflare: Groq answers 429 with `retry-after: 45`. Call `readScanPage`: before the fix it returned `allowance`. | `0886caa`, `fef14e5`: `readScanPage` maps `allowance` to `missed` (busy, no read used) while `appAllowanceLeft` says the app's own budget still has room. Test: "a per-minute rate limit is 'busy'…" |
| 2 | Low | After a run stopped or finished, focus sometimes stayed on `<body>` instead of the new panel title (spec 4.5/9). The `router.refresh()` render committed with the old phase and used up the focus request. | Pause a run under load (4 parallel workers): `toBeFocused` on "Paused" failed in about 1 of 4 runs. A focus trace showed the effect focusing the old "Reading your pages" title. | `c592a9e`: the focus effect is keyed on `phase`. Covered by `scan-reading-qa.spec.ts` ("Paused" focused) |
| 3 | Low | After "Save page", focus didn't always return to "Fix text". The developer's own e2e was flaky on mobile because of this. | `scan-reading.spec.ts:17` mobile with `--repeat-each=10 --workers=4`: 1 failure, and `document.activeElement` was `<body>`. | `520bc2b`: focus moves in an effect after the read view commits, not in a `requestAnimationFrame` |
| 4 | Low | When a page's picture couldn't be saved (upload target or Storage failure), the busy message left out "Page N didn't use a read." and the page card didn't say "We didn't get to this page." | Abort server actions mid-run while online: the body read only "Page 5 is saved. Try again in a few minutes." | `c592a9e`: a busy stop from the picture step counts as missed. Covered by the e2e busy case |
| 5 | Low | The panel's "Back to {subject}" link (shown on the done, PDF-won't-open and not-set-up panels) played no click sound. | Code review | Commit "Play the click sound on the scan panel's 'Back to' link" |

## Open items (none blocks merge)
- **O1 (Low).** If the student leaves the tray after a failed upload, they keep a "0 B" photo set whose pictures never arrived. "Read the pages" then stops with "The page reader is busy" every time, and the set still counted as one of the 20 uploads a day. Reproduced: abort the picture upload, press Cancel, reload, then Read. Suggestion: delete the set on "Leave" once an upload has started (that is deleting data, so it's Bradley's call), or show a "Some pictures didn't upload. Upload them again or delete this set." state.
- **O2 (Low).** A duplicated browser tab copies `sessionStorage`, so both tabs share one run id and the lock doesn't separate them. The worst case is one page read twice, costing one extra read. Suggestion: store the run id per page load, or add a tab nonce.
- **O3 (Low, for security).** `startPhotoUpload` checks the 100 MB cap against sizes the browser declares. `finishPhotoUpload` checks the real total only against the 25 MB set limit. When that check fails, the stored pictures and the source remain, with `size_bytes` 0, so they aren't counted. A tampered client could store about 25 MB more than its declared sizes. Suggestion: re-check `MAX_TOTAL_BYTES` with the real bytes in `finishPhotoUpload`, and delete the pictures (or record their size) when it refuses.
- **O4 (Info).** One `readScanPage` call can take up to about 200 s in the worst case: a 20 s Groq wait, two 60 s Groq timeouts and a 60 s Cloudflare timeout. Check this against the Vercel free plan's function duration before going live.
- **O5 (Low, code review only, not reproduced).** On tablet and laptop, "Enlarge" from the page menu returns focus to the "Enlarge" button, which is hidden from 640 px, so focus is lost when the dialog closes.
- **O6 (Low).** After a reload, the restored Paused message counts blank pages of the run as "read and saved" (stored outcomes default to "read").
- **O7 (Medium, pre-existing on `main`, progress feature).** From `/code-review`: in `src/components/subject-form.tsx`, "Remove date" followed by Cancel isn't reset. The next Edit → Save then silently clears the exam date. This needs a separate fix, outside this feature.

## Not tested (by instruction or environment)
Real Groq or Cloudflare vision calls and their reading quality (handwriting, non-English) were not tested: there are no keys here and I was told not to touch live services. The local reader stands in. Also not tested: real Supabase Storage signed uploads, Safari decoding HEIC, and how a 200-page scanned PDF renders in a phone browser. The "no words found" page state is unit-tested only, because the demo reader always finds words. The Playwright MCP isn't available in this session, so I explored by hand with throwaway scripted Playwright probes (for example the abandoned-upload probe behind O1).
