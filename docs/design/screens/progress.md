# Screen: Progress (`/progress`) + exam countdown + study suggestions

Phase 2. A page that shows the student how their studying is going and what would help most today. It should feel like the back pages of the notebook where you stick your gold stars, not a performance report: totals and trends are framed as "look what you did", never as targets missed. A broken streak, a lower quiz score or a quiet week is never scolded, and no number is shown in red.

Two features live here:
1. **Progress dashboard**: study time, streak, cards, quiz scores, weak topics.
2. **Exam countdown with study suggestions**: an optional exam date per subject, a countdown chip on subject stickers and the subject page, and a "Next exams" block at the top of the dashboard with suggestions made by fixed rules (no AI, zero cost).

Widths: **phone** < 640 px (designed at 375), **tablet** 640–899, **laptop** ≥ 900.

No new colour tokens, no new sounds, no chart library. Charts are hand-built SVG/CSS using `--subject` fills, `--ink` outlines, `--rule` grid lines and `--ink-soft` labels, in both themes.

---

## 1. Navigation

- **Laptop/tablet header:** logo · "Subjects" · **"Progress"** · "Timetable" · [timer chip] · "Settings" · "Sign out". Same link style as the others: `aria-current="page"` and the `--highlight` underline sticker on the current page.
- **Phone header:** unchanged buttons (logo · timer chip · Timetable icon button · Menu "⋯"). The Menu lists **Subjects, Progress, Settings, Sign out**, in that order.
- Tab order follows the visual order. Nothing else in the header changes.

---

## 2. Data the screen needs

Everything comes from tables that already exist. All "today", "this week" and day boundaries use **`profiles.timezone`** and **`profiles.week_start`**, with the existing helpers (`localDayKey`, `localDayBounds`, `localWeekStart` in `src/lib/srs/due.ts`; `todayIn`, `weekStartOf` in `src/lib/timetable/dates.ts`).

| Data | From | Notes |
|---|---|---|
| Subjects (not archived) | `listSubjects()` | `id`, `name`, `colour`, `emoji`, **`examDate`** (new field) |
| Focus time | `listStudySessions({ endedSince: start of last week })` | only `kind = "focus"`; `focusedSec`; day = local day of `endedAt`; `subjectId = null` counts as "No subject" |
| Streak days | study sessions, card reviews, finished quiz attempts, last 400 days | needs only timestamps (see "Repo additions") |
| Cards due today | `listFlashcards()` + `dueBySubject()` | the review.md "Due today" rule, the same number as the Subjects banner |
| Reviewed this week / last week | `countReviewsSince(weekStart)`, `countReviewsSince(lastWeekStart)` | last week = second minus first |
| Quiz scores | `listAttempts({ subjectId })` per subject | only `finishedAt != null` and `total > 0`; newest 8 per subject |
| Weak topics | `listWeakTopics(subjectId)` per subject | open = `clearedAt == null`; order as in weak-topics.md |
| Study blocks this week | `listSlots()` + `occurrences()` | `kind = "study"`, for the suggestions rule |
| Has something to study from | notes with `chars > 0` or a file with `extractStatus = "ready"` | the same `hasSources` check the quiz shelf uses |

### Repo additions (the developer decides the final names)
- `Subject.examDate: string | null` (`YYYY-MM-DD`), returned by `listSubjects()` / `getSubject()`. `createSubject` and `updateSubject` accept `examDate`. The column `subjects.exam_date date null` already exists, so no migration is needed for it.
- A way to read **review instants since a time**, timestamps only (e.g. `listReviewTimes(sinceIso): Promise<string[]>`), for the streak.
- Optional: `listAttempts({ finishedSince })` across subjects, so the page doesn't make one call per subject. One call per subject is fine for v1 (students have few subjects).
- Everything is read in one server render. There is no polling. Data refreshes on navigation.

### Where the pure logic goes (unit-tested)
- `src/lib/progress/exam.ts`: `daysUntil(examDate, todayKey)` and `countdownLabel(days)`.
- `src/lib/progress/streak.ts`: `streak(activityDayKeys, todayKey)` → `{ current, best, activeToday, weekDots }`.
- `src/lib/progress/week.ts`: per-day and per-subject focus totals for this week and last week, plus the y-axis scale.
- `src/lib/progress/quiz-trend.ts`: last 8 scores and the trend word.
- `src/lib/progress/suggest.ts`: `suggest(input)` → ordered suggestions (section 6).
- Every function takes "today" as a day key, never reads the clock, and never calls the repo.

---

## 3. Exam date: setting and clearing it

### In the subject create / edit dialog (subjects.md)
After the emoji grid, add one field:
- Label **"Exam date (optional)"**, a native `<input type="date">` (`.input`, full width on phone, 220 px otherwise). Hint under it (`.hint`): "We'll count down and suggest what to study. Pick your main exam."
- When a date is set, a plain small button **"Remove date"** sits beside the input (44 px target). It clears the field, plays `click`, and moves focus back to the input. The cleared value is saved when the student presses Save.
- **Validation (zod, server and client):** empty → `null`; otherwise `^\d{4}-\d{2}-\d{2}$` and a real calendar date between `2000-01-01` and `2100-12-31`. Error text: "That doesn't look like a date. Try again or leave it empty."
- **A past date is allowed** (a student might be filling in a finished exam). It isn't an error. A neutral hint replaces the normal hint: "That date has passed, so it'll show as done."
- **Live preview sticker** at the top of the dialog shows the countdown chip as it will look, or no chip when there's no date.
- Saving works the way it does today: create plays `pop`, edit shows the "Saved" toast. Adding a date doesn't add a second sound.

### Shortcut from the subject page
- With **no exam date**, the subject header shows a small chip button **"+ Exam date"** under the title on every width (`.chip`, `--card` fill, ink outline, 44 px tall). It opens the edit dialog with focus already in the date field. Accessible name: "Add an exam date for Biology".
- With a date set, the countdown chip takes its place (below). Clicking the chip opens the same dialog with focus in the date field (`click`).

---

## 4. Countdown chip

### Copy and rule (match exactly)
`days = examDate − today`, in whole calendar days. Compare the two `YYYY-MM-DD` strings as dates (UTC date arithmetic on the strings, never on instants), with today taken from `localDayKey(profiles.timezone)`.

| `days` | Chip text | Fill | Where it shows |
|---|---|---|---|
| ≥ 8 | "12 days to go" | `--card` | subject stickers, subject header, Next exams |
| 2–7 | "5 days to go" | `--highlight` | same |
| 1 | "Tomorrow" | `--highlight` | same |
| 0 | "Today — good luck!" | `--highlight` | same |
| −1 to −14 | "Exam done ✓" | `--card`, dashed outline | **subject header only** |
| ≤ −15 or no date | no chip | — | — |

- A calendar icon (inline SVG, `aria-hidden`) sits before the text. No emoji, so it never competes with the subject emoji.
- Text is always `--ink` on `--card`, or `--on-colour` on `--highlight` (≥ 7:1 in both themes). Dates are never shown in danger colours, and nothing pulses or shakes as the exam gets closer.
- Tablet and laptop add the date after the countdown in the **subject header and Next exams** only: "12 days to go · Fri 15 Jan" (`shortDate`). Phone shows the countdown only.
- **Accessible name** always includes the full date: "Exam in 12 days, Friday 15 January", "Exam tomorrow, Friday 15 January", "Exam today. Good luck!", "Exam done, Friday 15 January".

### On the subject stickers (Subjects page)
On the sticker's chip line, after "3 notes · 2 files" and the "12 due" chip. The line wraps on phone, and the chips never truncate. Past and no-date subjects show nothing.

### On the subject page header
Right of the title on tablet/laptop, under the title on phone (where the "+ Exam date" chip button would be). The chip is a button that opens the edit dialog (see 3).

---

## 5. Dashboard layout (`/progress`)

Same page container as the Subjects page. Graph-paper background. All sections are `.sticker` cards (no rotation, because they hold data), except the Next exams cards, which may use the subject-sticker tilt (−1° / 1°, none under reduced motion or focus mode).

**Page header:** title **"Your progress"** (Permanent Marker, 28 px; 20 px phone). Sub-line in `--ink-soft`: "How your studying is going. Every bit counts."

Order, top to bottom:

1. **Next exams** block (5.1), or **Ideas for today** when no exam is upcoming.
2. **Stat row** (5.2): Streak · Studied this week · Due today · Reviewed this week.
3. **Study time** chart (5.3).
4. **Quiz scores** (5.4) and **Weak topics to practise** (5.5).

| Width | Layout |
|---|---|
| Phone (375) | One column, 16 px gaps. Stat row is a 2 × 2 grid. Next exams cards stack. |
| Tablet (640–899) | One column. Stat row is a single row of 4. Next exams cards in 2 columns. |
| Laptop (≥ 900) | Next exams cards in up to 3 columns. Stat row of 4. Study time full width. Quiz scores and Weak topics side by side (1fr 1fr). |

There is no per-subject filter in v1. The per-subject breakdowns inside each section do that job. (If added later: a `Select` "Show: All subjects / 🧬 Biology / …" under the title.)

### 5.1 Next exams (top block)

Shown when at least one subject has `0 ≤ days ≤ 60`. Heading **"Next exams"** (bold 20 px).

- One card per upcoming exam, soonest first (ties by subject name). At most **3 cards**. More than 3 → a plain link "+2 more exams" that expands the rest in place (`aria-expanded`). Exams more than 60 days away are not shown here; they keep their chip on the Subjects page.
- **Exam card:** `.sticker` with a `.washi` strip in `--subject`. Contents:
  - Line 1: subject emoji (`role="img"`, labelled with the subject name) + name (bold 18 px), and the countdown chip on the right (wraps under the name on phone).
  - **Suggestions list** (`<ol>`, max 3 per card, see section 6). Each suggestion is one row and **the whole row is a link** (min 48 px tall): a small icon (cards / target / tick-sheet / calendar / pencil, `aria-hidden`), the suggestion text (16 px, bold first words as in the copy table), an optional sub-line in `--ink-soft` 14 px, and a "→" on the right. Rows have a 1.5 px `--rule` divider and get a `--highlight` 25 % background on hover/focus. Same tab, `click` sound.
  - No suggestions for this subject (nothing fires): line "You're on track. Nothing urgent for Biology today." in `--ink-soft`.
  - **Exam today** card: the line "Good luck today! You've got this." plus at most the single exam-day suggestion (rule E0).
- **Ideas for today** (no exam between 0 and 60 days): the same block with heading **"Ideas for today"**, a single card without a countdown, and up to 3 suggestions from the no-exam rule set (6.4). Under it, a slim line (`--ink-soft`) with a link: "Got exams coming up? **Add an exam date** and we'll count down with you." The link goes to `/subjects`. It is dismissible ("Not now" ghost button, hidden for 30 days, `localStorage` `studynest:exam-nudge`). The line isn't shown when the student has no subjects.
- No subjects, or nothing fires in the no-exam set either: the block is hidden.

### 5.2 Stat row (four small stickers)

Each sticker: label 14 px `--ink-soft`, value bold 28 px (`tabular-nums`), sub-line 14 px. Min height 112 px. The whole sticker is not a link unless stated.

1. **Streak**
   - Value: "5 days" (1: "1 day"). A small star sticker icon sits before it.
   - Sub-line: active today → "Studied today ✓". Not yet today, but the streak is alive from yesterday → "Study today to make it 6". 0 → value "0 days" is **not** shown; the value reads "Start today" (20 px) with the sub-line "One focus round, card review or quiz counts."
   - **Week dots** under it: 7 small 14 px circles for this week (`week_start` order). Active days are filled `--highlight` with a ✓, past inactive days are an empty ink outline, today has a thicker 2.5 px outline, and future days are dashed. Text alternative: "This week: Monday studied, Tuesday studied, Wednesday not yet, …". Never red, never a ✗.
   - "Best: 12 days" (14 px `--ink-soft`), only when `best > current`.
   - **Milestones** at 3, 7, 14, 30, 50 and 100 days: a tape badge on the sticker, "7 days! ⭐". On the first view that day it pops (350 ms spring); otherwise it's static (`localStorage` `studynest:streak-seen` = day key). It is static under reduced motion and in focus mode. **No sound**, because arriving on the page already played the nav `click` (one sound per action).
2. **Studied this week**: value `formatDuration(thisWeekSoFar)` ("4 h 20 min"). Sub-line: "Same point last week: 3 h 5 min". None either week: value "0 min", sub-line "A short round is a great start."
3. **Due today**: value "12 cards". Sub-line link **"Start review"** → `/review` (whole sticker is the link; `click`). 0 with cards → value "All done ✓", sub-line "Nothing due today". No cards at all → value "No cards yet", sub-line "Make some from your notes".
4. **Reviewed this week**: value "86 cards". Sub-line "Last week: 120". Neutral wording whichever is bigger: no arrows, no "down".

### 5.3 Study time chart

Sticker heading **"Study time"**, legend on the right (wraps under on phone): a solid swatch "This week" and a dashed swatch "Last week".

**Totals line** (16 px): "This week so far **4 h 20 min** · same point last week 3 h 5 min". "Same point" means the same weekdays up to and including today's weekday, so it compares like with like. When this week is ahead: append " · nice!" (no arrow). When it's behind: nothing extra.

**Day bars** (SVG, full sticker width, `viewBox` scaled; plot height 160 px laptop/tablet, 140 px phone):
- 7 columns in `week_start` order. Column gap 8 px. Bar width = column width − 16 px, capped at 48 px.
- **This week:** a stacked bar per day, one segment per subject. Segment fill `--subject` of that subject, 2.5 px `--ink` outline around the whole bar, and a 1.5 px `--ink` line between segments. Segment order (bottom → top) is the same as the per-subject list below (most time first). Top-left corners use the 8 px radius only on the top segment.
- **Subjects beyond the top 5** this week are merged into one "Other" segment: `--card` fill with 45° ink hatching (1 px lines, 6 px apart). **"No subject"** time is a `--card` segment with a dotted ink top edge.
- **Last week:** for each day, a dashed outline rectangle (1.5 px `--ink-soft`, dash 4 / 3, no fill) behind the bar, 8 px wider than the bar and centred, with a height equal to last week's total that day.
- **Future days** of this week: no bar, only last week's dashed outline and the day label in `--ink-soft`.
- **Bar minimum:** a day with 1–5 minutes draws at least 3 px so it's visible. A 0-minute day draws nothing.
- **Y scale:** `max = max(all 14 day totals in minutes, 60)`. Round up to the next 30 min when ≤ 120, otherwise to the next 60. Two grid lines (1 px `--rule`) at `max / 2` and `max`, labelled at the left in 14 px `--ink-soft` with `durationLabel` style ("30 min", "1 h", "1 h 30 min"). Baseline 2 px `--ink`.
- **Day labels** under the bars: phone "M T W T F S S" (14 px, the accessible names say the full day); tablet/laptop "Mon 14". Today's label is bold with the `--highlight` underline sticker.
- **Select a day:** the 7 columns are buttons in **one roving-tabindex group** (`role="radiogroup"` labelled "Pick a day", each column `role="radio"`; one tab stop; ←/→ move between days, Home/End jump to the ends). Pointer: tap or click a column. The selected column gets a 3 px `--focus`-coloured outline when focused and a `--highlight` 30 % column background when selected. Today is selected by default. `click` on change.
- **Detail line** under the chart (`aria-live="polite"`): "Tuesday 15 Dec: **1 h 10 min**, Biology 40 min, Chemistry 30 min. Last Tuesday: 50 min." Empty day: "Tuesday 15 Dec: no focus rounds. Last Tuesday: 50 min." Future day: "Thursday 17 Dec is still ahead. Last Thursday: 1 h."

**Per-subject list** (under the chart, heading "This week by subject" 14 px bold): one row per subject with focus time this week **or** last week, most time this week first (ties by name).
- Row: emoji + name (truncates with ellipsis, full name in the accessible name), a horizontal bar (height 14 px, `--subject` fill, 2 px ink outline, width relative to the top subject this week, min 4 px when > 0), time on the right in bold `tabular-nums`, and "last week 1 h 10 min" in 14 px `--ink-soft` under the time.
- At most 6 rows; more → "Show all (9)" plain button.
- **Single subject:** the list is hidden. The totals line names it instead: "This week so far **2 h** of Biology · same point last week 1 h 30 min".

**Text alternative:** the SVG has `role="img"` and an `aria-label` summary: "Study time this week by day. Total 4 h 20 min, last week at this point 3 h 5 min. Most on Tuesday, 1 h 10 min." Under the chart, a plain disclosure button **"See the numbers"** (`aria-expanded`) shows a real `<table>`. Columns: Day | This week | Last week, plus one column per top-5 subject (phone: Day | This week | Last week only; the subject split is in the list above). The table is visible when opened, not screen-reader-only.

**Empty (no focus rounds either week):** the plot shows 7 dashed empty columns and a centred line: "No focus rounds yet. Start one from any subject page or the timer." with a primary small button **"Start focus"** that opens the timer panel (timer.md, `click`). The legend, list and table are hidden.

### 5.4 Quiz scores

Sticker heading **"Quiz scores"**, sub-line in `--ink-soft`: "Your last few quizzes per subject."

- One row per subject with at least one finished attempt, sorted by most recent finished attempt (newest first). At most 6 rows, then "Show all (8)".
- **Row** (min 64 px): emoji + subject name (bold, truncates), then a **mini bar chart** of the newest 8 finished attempts, oldest → newest left to right:
  - Each bar: width 14 px (phone 12 px), gap 4 px, height = `score / total` of a 48 px plot, `--subject` fill, 2 px ink outline. A 0 % attempt draws a 3 px ink stub so it isn't mistaken for "no attempt". Grid line at 50 % (1 px `--rule`) and baseline 2 px `--ink`.
  - The newest bar has a small ink triangle above it.
- **Right of the chart** (under it on phone): "Last: **8/10**" and the trend word in 14 px `--ink-soft`:
  - At least 4 attempts and the average % of the newest 3 ≥ the average of the 3 before them + 10 points → **"Trending up"** (with a `--highlight` chip fill).
  - Within ±10 points → **"Steady"**.
  - Lower by more than 10 → **no trend word.** It shows "Best recently: 9/10" instead (the best of the 8). Nothing that reads as decline.
  - Fewer than 4 attempts → no trend word.
- **Whole row is a link** to `/subjects/[id]/quizzes` (`click`). Accessible name: "Biology quizzes. Last 8 scores, oldest first: 60, 70, 70, 80, 70, 90, 80, 80 percent. Last 8 out of 10. Trending up."
- **Text alternative:** each mini chart is `aria-hidden` (the row's accessible name carries the data). "See the numbers" disclosure under the list shows a `<table>`: Subject | Quizzes 1–8 (scores as "8/10") | Last | Trend.
- **Empty:** "No quizzes finished yet. Take one from any subject and your scores show up here." with the ghost link "Go to subjects" → `/subjects`.

### 5.5 Weak topics to practise

Sticker heading **"Weak topics to practise"**, count chip "7 open" beside it.

- The **top 5 open weak topics across all subjects**, ordered by the weak-topics.md rule (most recent miss first, ties by higher `missCount`).
- **Row** (min 56 px, `.topic-note` style: `--card`, 6 px left band in `--subject`, no rotation): topic name (bold), then "🧬 Biology · missed 3 times" in 14 px `--ink-soft`, and a plain small button **"Practise"** on the right (44 px).
  - "Practise" → `/subjects/[id]/weak-topics?practise=<weakTopicId>`. **New behaviour on that page:** when `practise` names one of the subject's open topics and the quiz quota allows it, the page opens Make a quiz preset to that topic only (the same as the topic's own "Practise" button). Otherwise it just loads and scrolls to that topic. This mirrors `?make=1` on the quizzes page.
  - Accessible name: "Practise Krebs cycle, Biology".
- More than 5 open → a link under the list: "See all weak topics". With one subject it goes to that subject's weak-topics page. With several, it expands per-subject links: "🧬 Biology · 4", "⚗️ Chemistry · 3".
- **Empty, never quizzed:** "Nothing tricky yet. Anything you miss in a quiz shows up here to practise."
- **Empty, all cleared:** "All clear! You've got every topic you missed." (Static star sticker. No confetti or sound here; weak-topics.md owns the All-clear celebration.)

---

## 6. Study suggestions: rules (deterministic, no AI)

`suggest(input)` is a pure function. Same input → same output, in the same order. Thresholds are named constants in `src/lib/progress/suggest.ts` so tests can import them.

### 6.1 Input per subject
| Field | Meaning |
|---|---|
| `days` | `daysUntil(examDate, today)`, or `null` with no date |
| `due` | due today for the subject (review.md rule, `dueBySubject`) |
| `cardCount` | flashcards not deleted |
| `weak` | open weak topics, in weak-topics.md order: `{ id, topic, missCount }[]` |
| `daysSinceQuiz` | whole local days since the newest finished attempt; `null` if never |
| `hasSources` | the subject has a note with text or a ready file |
| `weekFocusMin` | focus minutes this week so far (`week_start`) |
| `studyBlocksLeft` | `study` slots of this subject from now to the end of this week (occurrences, `skip_dates` respected) |

### 6.2 Constants
```
EXAM_WINDOW_DAYS     = 60   // suggestions start this many days before an exam
MAX_PER_SUBJECT      = 3
MAX_TOTAL            = 5
MAX_TOTAL_NO_EXAM    = 3
QUIZ_GAP_NEAR        = 3    // days, when days <= 14
QUIZ_GAP_FAR         = 7    // days, otherwise (and in no-exam mode)
FIRST_QUIZ_WITHIN    = 30   // suggest a first quiz only this close to the exam
PLAN_WITHIN          = 30   // suggest planning only this close to the exam
PLAN_MIN_FOCUS       = 60   // minutes; at or above this, no planning nudge
SECONDS_PER_CARD     = 20   // same estimate as the Review tile
```

### 6.3 Exam mode (at least one subject with `0 ≤ days ≤ EXAM_WINDOW_DAYS`)
Candidates: those subjects only, sorted by `days` ascending, then name (case-insensitive), then id.

**Exam day (`days = 0`):** only rule **E0** may fire for that subject; skip R1–R5.
- **E0** `cardCount > 0` → "**Quick warm-up:** review 10 cards". Sub-line "Keep it light today". Link `/subjects/[id]/review`. (With `due < 10` it still says 10; the review queue simply ends sooner. Keep the copy fixed.)

**Otherwise, check rules in this order** and keep the first `MAX_PER_SUBJECT` that fire:

| # | Fires when | Text | Sub-line | Link |
|---|---|---|---|---|
| R1 | `due ≥ 1` | "**Review {due} due cards**" (1: "Review 1 due card") | "About {ceil(due × 20 / 60)} min" | `/subjects/[id]/review` |
| R2 | `weak.length ≥ 1` | "**Practise weak topic:** {weak[0].topic}" | `weak.length ≥ 2`: "+{n−1} more weak topics" (1: "+1 more weak topic"), else none | `/subjects/[id]/weak-topics?practise={weak[0].id}` |
| R3a | `hasSources` and `daysSinceQuiz = null` and `days ≤ FIRST_QUIZ_WITHIN` | "**Take your first quiz**" | "See what you already know" | `/subjects/[id]/quizzes?make=1` |
| R3b | `hasSources` and `daysSinceQuiz ≥ gap`, where `gap = QUIZ_GAP_NEAR` if `days ≤ 14` else `QUIZ_GAP_FAR` | "**Take a quiz** — last one was {d} days ago" (1: "yesterday") | none | `/subjects/[id]/quizzes?make=1` |
| R4 | `days ≤ PLAN_WITHIN` and `studyBlocksLeft = 0` and `weekFocusMin < PLAN_MIN_FOCUS` | "**Plan study blocks:** no study booked this week" | "Pencil in a few in your timetable" | `/timetable?add=1&subject={id}&kind=study` |
| R5a | `cardCount = 0` and `hasSources` | "**Make flashcards** from your notes" | none | `/subjects/[id]/flashcards` |
| R5b | `!hasSources` | "**Add your notes** for {subject name}" | "Then we can make cards and quizzes" | `/subjects/[id]` |

R3a and R3b never both fire, and neither do R5a and R5b.

**Picking across subjects (round-robin):** pass 1 takes each candidate's 1st suggestion in candidate order, pass 2 each one's 2nd, pass 3 each one's 3rd. Stop as soon as `MAX_TOTAL` (5) are picked. On screen, suggestions are grouped under their subject's exam card, in rule order within the card.

### 6.4 No-exam mode ("Ideas for today", no subject in the window)
- Candidates: every subject, sorted by `due` descending, then `weak.length` descending, then name, then id.
- Rules: **R1, R2, R3b** (gap = `QUIZ_GAP_FAR`), **R5a**, in that order. R3a, R4, R5b and E0 are not used.
- Round-robin as above with `MAX_PER_SUBJECT = 1`, up to `MAX_TOTAL_NO_EXAM` (3). This gives one idea from each of the top 3 subjects.

### 6.5 Output shape
`{ subjectId, rule: "E0" | "R1" | "R2" | "R3a" | "R3b" | "R4" | "R5a" | "R5b", text, subText | null, href }[]` in display order. Copy is built in `suggest.ts` (or a sibling `copy.ts`), never in the component, so the tests can pin it.

### 6.6 Unit tests the developer must include (at least)
- `days = 0` → only E0, and nothing when `cardCount = 0`.
- R1 singular/plural and the minutes estimate (14 due → "About 5 min").
- R3 boundaries: `days = 14`, `daysSinceQuiz = 3` fires; `days = 15`, `daysSinceQuiz = 6` does not; `= 7` fires.
- R3a only when `days ≤ 30`.
- R4 doesn't fire with one study block left, or with `weekFocusMin = 60`.
- Max 3 per subject; max 5 total; round-robin order with 3 exam subjects.
- No-exam mode: max 1 per subject, max 3 total, R4 never appears.
- A past exam (`days < 0`) and `days = 61` are not candidates in exam mode.
- Determinism: tie order by name then id.

Suggestions are **not stored and can't be ticked off**. They disappear on the next load once the condition stops firing (e.g. after the student reviews the due cards).

---

## 7. Streak rule (match exactly)

- An **active day** is a local day (`profiles.timezone`) with at least one of:
  - a saved focus session (`kind = "focus"`; saved rounds are already ≥ 60 s), dated by `endedAt`,
  - a card review, dated by `reviewedAt`,
  - a finished quiz attempt, dated by `finishedAt`.
- `current`: if today is active, count consecutive active days back from today. Else, if yesterday is active, count back from yesterday (the streak is still alive until midnight, with `activeToday = false`). Else `0`.
- `best`: the longest run in the last 400 days (`current` included).
- Changing the time zone recomputes from stored instants. Nothing is stored for streaks.
- Breaks are never mentioned. No "You lost your streak", no "0", no broken-chain graphic.

---

## 8. States

| State | What shows |
|---|---|
| **Loading** | Page title and sub-line render at once. Skeletons (`.skeleton`): one exam card, four stat stickers, one 160 px chart block, two list blocks with 3 rows each. Exact sizes, so nothing jumps. No loading loops under reduced motion or focus mode (static grey). |
| **Brand new (no subjects)** | Only one `EmptyState`. Marker line "Your progress lives here", sub-line "Make a subject and study a little. Your streak, study time and quiz scores will show up here.", primary "Go to subjects" → `/subjects`. |
| **Subjects but no activity yet** | Every section renders with its own empty copy (above): Streak "Start today", Studied "0 min", the chart's empty state with "Start focus", quiz and weak-topic empty lines. Next exams / Ideas still shows when rules fire (e.g. R5b "Add your notes"). |
| **Single subject** | Per-subject list hidden (totals line names the subject). Quiz scores has one row. "See all weak topics" links straight to that subject. |
| **Many subjects (9+)** | Colours repeat (only 8), so subjects are always also named in text (list, table, accessible names). Chart top 5 + "Other" hatched. Lists capped with "Show all (n)". Next exams max 3 + "+n more exams". |
| **No exam set / all past** | "Ideas for today" block + "Add an exam date" nudge (5.1). Countdown chips absent, "+ Exam date" chip button on subject headers. |
| **Exam today** | Card line "Good luck today! You've got this." + E0. Chip "Today — good luck!". |
| **Section failed** | Each section loads its own data. A failing one shows inside its sticker: "We couldn't load this part." + plain small "Try again" (`router.refresh()`, `click`). Other sections still show. |
| **Whole page failed** | Sticker: "We couldn't load your progress." + "Try again". `boop` only when the student pressed Try again and it failed again (never on page load). |
| **Exam date save failed** | Dialog stays open, inline error under the field "Couldn't save that. Try again." and `boop`. |
| **Offline** | The existing offline banner. The page shows whatever was rendered. Timer rounds still queued locally are not in the chart until saved (no special message). |

---

## 9. Micro-interactions and motion

- **Bars grow** on first render: height 0 → value, 350 ms `cubic-bezier(.3,1.8,.5,1)`, staggered 30 ms per day / attempt. Last week's outlines appear without motion.
- **Stat values** don't count up. They render final, which is calmer and easier for screen readers.
- **Suggestion rows and stat links:** the existing press (shadow 4 px → 1 px, 3 px shift, 120 ms) and hover lift (200 ms) via `.lift`.
- **Exam cards:** sticker tilt and hover lift like subject stickers.
- **Milestone badge:** one 350 ms pop on the first view of the day.
- **Day select:** column background fades in 120 ms.
- **Disclosures** ("See the numbers", "Show all", "+n more exams"): open instantly, with no height animation.
- **Reduced motion** (`prefers-reduced-motion: reduce`) **and focus mode**: no bar growth (final heights at once), no tilt, no lift, no pop, no stagger. Selection, values and text still change.

## 10. Sounds (via `useSound()`, existing sounds only)

| Action | Sound |
|---|---|
| Any link or button on the page (suggestion row, stat link, Start review, Practise, quiz row, Show all, See the numbers, day select, Try again, Not now) | `click` |
| "Start focus" in the chart's empty state | `click` (the timer's own start rules follow) |
| Exam date: "Remove date", countdown chip / "+ Exam date" button | `click` |
| Subject saved with a date | Unchanged: create `pop`, edit as today (no extra sound) |
| Save failed / Try again failed again | `boop` |
| Page load, milestones, empty states | **nothing** (one sound per action; nothing autoplays) |

- In focus mode only `chime` plays (existing rule), so every sound above is silent while a focus round runs or is paused.
- Speech wins (read-aloud) as everywhere.
- With sound off, every action still has its visible change.

---

## 11. Copy (exact strings)

| Where | Copy |
|---|---|
| Nav | "Progress" |
| Title / sub-line | "Your progress" / "How your studying is going. Every bit counts." |
| Next exams heading | "Next exams" · "+{n} more exams" |
| On track | "You're on track. Nothing urgent for {subject} today." |
| Exam day | "Good luck today! You've got this." |
| No-exam heading | "Ideas for today" |
| Exam nudge | "Got exams coming up? Add an exam date and we'll count down with you." · "Not now" |
| Countdown | "{n} days to go" · "Tomorrow" · "Today — good luck!" · "Exam done ✓" |
| Edit dialog | "Exam date (optional)" · "We'll count down and suggest what to study. Pick your main exam." · "Remove date" · past: "That date has passed, so it'll show as done." · invalid: "That doesn't look like a date. Try again or leave it empty." |
| Subject header | "+ Exam date" |
| Streak | "{n} days" / "1 day" · "Studied today ✓" · "Study today to make it {n+1}" · "Start today" · "One focus round, card review or quiz counts." · "Best: {n} days" · "{n} days! ⭐" |
| Studied | "Same point last week: {t}" · "A short round is a great start." |
| Due | "{n} cards" · "Start review" · "All done ✓" · "Nothing due today" · "No cards yet" · "Make some from your notes" |
| Reviewed | "{n} cards" · "Last week: {n}" |
| Chart | "Study time" · "This week" · "Last week" · "This week so far {t} · same point last week {t}" (+ " · nice!") · "This week by subject" · "See the numbers" · empty: "No focus rounds yet. Start one from any subject page or the timer." · "Start focus" |
| Quiz scores | "Quiz scores" · "Your last few quizzes per subject." · "Last: {s}/{t}" · "Trending up" · "Steady" · "Best recently: {s}/{t}" · empty: "No quizzes finished yet. Take one from any subject and your scores show up here." · "Go to subjects" |
| Weak topics | "Weak topics to practise" · "{n} open" · "{subject} · missed {n} times" (1: "missed once") · "Practise" · "See all weak topics" · "Nothing tricky yet. Anything you miss in a quiz shows up here to practise." · "All clear! You've got every topic you missed." |
| Errors | "We couldn't load this part." · "We couldn't load your progress." · "Try again" · "Couldn't save that. Try again." |
| Brand new | "Your progress lives here" · "Make a subject and study a little. Your streak, study time and quiz scores will show up here." · "Go to subjects" |

Words to avoid anywhere on this page: "lost", "broke", "failed" (except load errors), "behind", "only", "down", "worse", "missed your goal".

---

## 12. Accessibility (WCAG 2.1 AA, both themes)

- **Landmarks:** `<main>` with `<h1>` "Your progress". Each section is a `<section>` with its own `<h2>`. Exam cards are `<article>`s labelled by the subject name.
- **Charts never rely on colour:** every bar has a 2–2.5 px `--ink` outline (pastel fills like sun `#ffe45c` on white are only ~1.3:1, so the **outline is what meets the 3:1 non-text rule**; it must not be dropped). Segments are always named in the list, detail line, table and accessible names. "Other" is hatched and "No subject" dotted, so they differ by pattern too. Last week is dashed, this week solid.
- **Text alternatives:** study chart `role="img"` + summary label + visible "See the numbers" `<table>` (with `<caption>`, `<th scope>`). Quiz mini charts `aria-hidden`, with the data in the row's accessible name + table. Streak week dots are one `role="img"` group with the full sentence.
- **Keyboard:** everything is reachable by Tab in visual order. Day picker: one tab stop, arrows/Home/End. Disclosures use `aria-expanded`/`aria-controls`. Opening the exam date dialog from the chip moves focus to the date input; closing returns focus to the chip.
- **Focus ring:** the global 3 px `--focus` outline with 3 px offset on every link, button, day column and suggestion row.
- **Live regions:** only the chart's detail line (polite). Nothing else announces itself on load.
- **Contrast:** body text `--ink` on `--card`/`--paper` (≥ 12:1 light, ≥ 11:1 dark). `--ink-soft` secondary text (AA in both themes per the design system). Chips and bar labels on `--highlight` / `--subject` use `--on-colour` (≥ 7:1). Grid lines `--rule` are decorative (values are in labels and the table). Dashed last-week outlines are `--ink-soft` on `--card`: ~8:1 light, ~9:1 dark.
- **Targets:** ≥ 44 px for every control. Suggestion rows 48 px. Each day column's hit area is the full column (gap included) and the full plot height plus the label row. At 375 px the sticker's inner width is about 311 px, so each column is about 44 px wide and over 160 px tall. Never shrink the hit area to the bar itself.
- **Zoom / reflow:** at 320 px CSS width (400 % zoom) everything stacks to one column. The chart keeps 7 columns (labels stay single letters) and the table stays available.
- **Emoji** used as content get `role="img"` + `aria-label` (the subject name).

## 13. Dark mode

Only tokens are used, so the "chalkboard notebook" theme works without extra rules. Check these in dark:
- Pastel bars and chips keep `--on-colour` (`#1b1b2f`) text and `--ink` (cream) outlines, which stand out on `--card #222238`.
- The hatching and the dotted "No subject" edge use `--ink`, not a fixed colour.
- Skeletons use the existing `.skeleton` token colours.
