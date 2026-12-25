# QA sign-off: Phase 2 progress dashboard (`/progress`) and exam countdown

**Result: PASS** (2026-12-24), branch `claude/project-thread-pcd4fv`, developer commits `dfb4fbb`..`e3a05bb` on top of `main` `9f95dd0`, plus the QA fixes below. There are no High or Critical bugs. I found 4 bugs (1 Medium, 3 Low) and fixed them all, with tests. The one Playwright failure the developer reported, `note-download-qa.spec.ts:169`, also fails on `main`, so it is not caused by this branch (see "Pre-existing").

Spec: `docs/design/screens/progress.md`. Security review still has to happen (Designer → Developer → QA → **Security**).

## Automated
| Suite | Result |
|---|---|
| Lint (`eslint`), typecheck (`next typegen && tsc --noEmit`) | Clean |
| Unit (Vitest) | **687 passed** in 44 files. That is 682 from the developer plus 5 new tests: 2 time-zone tests and the cap test in `src/server/progress.test.ts`, and 2 cases in the new `src/server/repo/supabase-times.test.ts`. One pre-existing flake turned up in a file this branch doesn't touch (see below). |
| E2E (Playwright 1.56, desktop Chrome + Pixel 7, demo build with `next start -p 3100`, local config pointing at `/opt/pw-browsers/chromium_headless_shell`, `--trace off`) | Final full run: **226 passed, 19 skipped (by design: desktop-only or phone-only), 1 failed** (`note-download-qa.spec.ts:169`, pre-existing). An earlier full run also had `note-download-qa.spec.ts:141` fail under load. It passed 3 of 3 on its own and in the final run. Both Phase 2 specs × 2 with `--workers=4`: 26 passed, 10 skipped. |
| New e2e `e2e/phase2-progress-qa.spec.ts` | 8 passed, 4 skipped on phone (keyboard and flow checks run on desktop only) |
| Accessibility (axe, WCAG 2.1 AA) | 0 violations on `/progress` with 9 subjects (light), and in dark mode with reduced motion at 375 px and on desktop with the numbers table open |

## Pre-existing (not this branch)
- **`note-download-qa.spec.ts:169` (desktop, `h2` empty after reload).** I built `main` `9f95dd0` in a separate git worktree, so the branch tree wasn't touched, and ran it with `next start -p 3101`. The test fails the same way there, 3 runs out of 3, with the same `is-empty` placeholder `h2`. **Not a blocker for this feature.** It still needs its own fix: either the note editor or the test is wrong on `main`.
- `src/server/actions/review.test.ts` › "a retried undo removes only the grade it was for" fails about 1 run in 10. The two reviews get the same millisecond, so `latestReviews` in the demo repo can return them in either order. The file hasn't changed since `4b6c013`. I left it as it is.
- `note-download-qa.spec.ts:141` failed once under full-suite load. It passes on its own.

## What was covered
**Day boundaries and time zones (unit, `src/server/progress.test.ts`)**
- Pacific/Auckland (UTC+13), at 12:00 UTC on Thu 24 Dec. Today is Fri 25 Dec. A round at 23:30 local on the 24th counts for yesterday, so the streak is 1 and still alive (not yet today). A round at 00:30 Mon 21 Dec local falls in this week, and one at 23:30 Sun 20 Dec local falls in last week. An exam on 2026-12-25 is **exam day**, even though UTC still says tomorrow.
- America/Los_Angeles with Sunday weeks, at 22:00 Wed 23 Dec local. Today is the 23rd, the week starts Sun 20 Dec, and an exam on the 24th is "Tomorrow".
- The subject page and Subjects page take "today" from `profiles.timezone`, through `todayKeyFor`.

**Countdown chip.** Exam day ("Today — good luck!" plus "Good luck today! You've got this."), tomorrow, 5 / 12 / 30 / 59 / 61 days, and 13 days past.
- e2e with 9 subjects: 61 days shows a chip on the sticker but no Next exams card.
- A past exam shows "Exam done ✓" on the subject header only, never on the sticker.
- Unit: −14 still shows the chip and −15 shows nothing. Tones flip at 8 / 7 days. Accessible names carry the full date.
- I checked the Chromium accessibility tree: the visible chip text inside `aria-hidden` + `display: contents` stays hidden. Only the full-date name is exposed.

**Exam date dialog (e2e).**
- Enter on "+ Exam date" opens the dialog with focus in the date field, and Esc returns focus to the chip.
- 1999-05-05 shows the inline error with `boop`.
- A past date shows the neutral hint and saves as "Exam done ✓".
- "Remove date" clears the field and puts focus back in it, and saving brings "+ Exam date" back.
- Live preview chip. Another student's subject gets "Subject not found." (developer's unit test).

**9+ subjects (e2e).**
- Next exams shows 3 cards soonest first, then "+3 more exams" (`aria-expanded`) for the other 3. Exams 61 days away, with no date, or in the past are not shown.
- Chart: top 5 subjects plus the hatched "Other" segment (2 subjects).
- "This week by subject": 6 rows, then "Show all (7)" and "Show fewer".
- At 1280 px the 3 exam cards sit in one row. On the phone they stack.

**Streak.** Milestones 3/7/14/30/50/100 (unit), "Studied today ✓", "Study today to make it n+1", and "Start today" at 0. The copy never mentions a break. The badge pops only on the first view of the day (`studynest:streak-seen`).

**Reduced motion, focus mode and dark mode (e2e).**
- With `prefers-reduced-motion`, exam cards have no tilt and `.bar-grow` has `animation-name: none`.
- During a running focus round (`html[data-focus-mode]`), exam cards lose their −1° tilt.
- Dark screenshots at 375 px and on desktop: ink outlines, hatching and dashed last-week outlines all show. No red anywhere.

**`?practise=` (e2e).**
- One quiz answered with "I don't know" puts weak topics on the dashboard, and the quiz row shows "Last: 0/5".
- With quota left, "Practise" opens Make a quiz preset to that topic.
- After 3 quizzes the quota is 0, and "Practise" only scrolls the topic into view, with no dialog.
- A made-up id just loads the page.

**Layout.**
- No sideways scroll on `/progress` with 9 subjects at 375 px (dark) and 412 px (Pixel 7), or on `/subjects`.
- The header fits at 640, 700, 768, 899 and 1024 px.
- The phone Menu reads Subjects, Progress, Settings, Sign out, with `aria-current` set on Progress.
- Every control is 44 px or larger on the phone (`smallTargets`).

**Sounds.**
- Code review of every control on the page: suggestion rows, stat link, Practise, quiz rows, Show all, See the numbers, day picker, Not now, "+n more exams", Try again, Start focus, Remove date, the chip and "+ Exam date". Each goes through `useSound()` (`play("click")` or `Button`).
- `boop` plays on a save failure and when Try again fails again.
- Nothing plays on page load, for milestones or for empty states. Focus mode mutes everything through the provider.

**Copy.** None of the banned words ("lost", "broke", "behind", "only", "down", "worse") appear in user-facing strings. "count down" is the spec's own copy.

**Access control.**
- Every read goes through the user-scoped `Repo` (RLS in Supabase, `userId` filter in demo).
- `updateSubject` now checks ownership.
- `?practise=` is zod-validated and only matched against the student's own open topics.
- No migration and no new table. `subjects.exam_date` was already under RLS.

**Regression.** The full suite (Steps 1–4, polish, feedback, note download) passes apart from the pre-existing failure above.

## Bugs found (all fixed)
| # | Severity | Bug | Steps to reproduce | Fix |
|---|---|---|---|---|
| 1 | Medium | **Streak reads dropped the newest rows.** `listReviewTimes` / `listFocusTimes` (Supabase) read oldest first and stop after 50 pages of 1000. A heavy reviewer (about 55 000 reviews in 400 days) would lose their latest reviews, today's included, and see "Start today" although they studied today. Found in the `/code-review` pass. | Supabase only: more than 50 000 reviews in the window, then open `/progress`. | `7d12678`: read newest first and return the list oldest first, so the cap drops the oldest rows. `src/server/repo/supabase-times.test.ts` uses a fake PostgREST builder. It fails without the fix. |
| 2 | Low | **Next exams never showed 3 columns on a laptop.** Tailwind v4 puts the arbitrary `min-[900px]:grid-cols-3` before `sm:grid-cols-2` in the CSS, so 2 columns won at every width from 640 px. | Three exams within 60 days, `/progress` at 1280 px: the cards sit 2 + 1. | `af75f85`: `min-[640px]:grid-cols-2 min-[900px]:grid-cols-3` (same unit, sorted by value). e2e checks the cards share one row on desktop. |
| 3 | Low | **"You're on track. Nothing urgent for X today."** showed on an exam card whose rules did fire but lost out to the 5-suggestion cap. | Six subjects with exams within 60 days and no notes, `/progress`, "+3 more exams": the 6th card says on track, though it has "Add your notes" waiting. | `1cb28bc`: `ExamCard.fired`. The on-track line shows only when no rule fires. Unit test in `src/server/progress.test.ts`. |
| 4 | Low | The R4 week-focus total and the streak's quiz filter compared timestamps as strings. Supabase returns `+00:00` and the server builds `Z`, so a round ending in the same second as the week start could be miscounted. | Hard to hit by hand. | `1cb28bc`: compare `Date.parse` values. |

## Spec deviations listed by the developer (judged)
All of these are acceptable:
- In "Ideas for today", each row names its subject, because one card mixes subjects. This is clearer and copy-only.
- The day picker is an HTML radiogroup laid over the SVG, because an SVG `role="img"` can't hold controls. Keyboard and semantics match §5.3 and §12, and the e2e covers it.
- Bars grow with a CSS animation, so the global reduced-motion and focus-mode rules turn it off (verified).
- Header links are narrower from 640 to 1023 px so the Progress link fits. Verified with no sideways scroll at 640 to 1024 px.
- Extra strings: "Show fewer", "Show fewer exams", and "rest day" for past inactive days in the week-dot sentence. All gentle and none on the banned list.

## Left open (not blocking)
- **Performance with real data:** for a heavy user, `/progress` makes up to 50 timestamp page requests one after another per list, plus 4 reads per subject. A later step could have the database return distinct active days (an RPC) and read attempts across subjects in one call (spec §2 allows both).
- `npm run test:db` was not run (no `DATABASE_URL` here). No migration changed, so the RLS tests are unaffected. The Supabase timestamp reads are covered only by the fake-builder unit test, not against a live database.
- `next build` printed a Next.js security advisory telling the reader to upgrade. I didn't upgrade, because the QA brief forbids dependency changes. Raise it with Bradley or the developer.
