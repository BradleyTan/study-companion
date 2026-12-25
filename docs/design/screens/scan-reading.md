# Screen: Reading scans and handwritten notes ("Read the pages")

Phase 2, item 2. Students have scanned lecture PDFs (no typed text inside) and handwritten notes on paper. StudyNest reads the pages with a free vision AI model, shows the recognised text beside each page picture so the student can fix misread words, and from then on the source works like any other: flashcards, quizzes, Ask your notes, mindmaps, study notes and passage links.

This spec covers:
1. The changed **Lecture files** box on the subject page (scanned PDF rows, the new "Add photos" entry, photo rows).
2. The **"New notes from photos" tray** (pick, order, turn, name, then upload and read).
3. The **scan page** at `/subjects/[id]/sources/[sourceId]` for scanned sources: choose pages, reading progress, every stopped state, and checking and fixing the text page by page.
4. How "read from scan" shows up everywhere else.

It replaces the "No text" line in subject.md "Upload states" ("No text found (scanned?)" + "Handwritten and scanned files will be supported later.").

Widths: **phone** < 640 px (designed at 375 first), **tablet** 640–899, **laptop** ≥ 900. Everything works at 375 px with no sideways scroll.

No new colour tokens, no new sounds, no new fonts. Built only from existing primitives and classes: `Button`, `IconButton`, `Dialog` (`dialog.sheet`), `RowMenu`, `QuotaChip`, `ProgressBar`, `Toast`, `.chip` / `.chip-busy` / `.chip-ready` / `.chip-bad` / `.chip-limit`, `.sticker`, `.sticker-flat`, `.seg`, `.input`, `.hint`, `.label`, `.error-text`, `.mark`, `.skeleton`, `.pop-in`, `.shake`.

---

## 0. The rules this design follows

- **Reading is scarce.** One page = one request to a model whose free plan is about 100 requests a day **for the whole app**. So reading only happens when the student asks, they pick which pages, every page read is counted against a daily allowance, and nothing is ever re-read silently.
- **Honest progress.** The student always sees which page is being read, how many are done, and what happened to each one. A stop halfway keeps every page already read.
- **The text is the student's to fix.** The AI will misread some words (handwriting especially). The page picture always sits beside the text, and fixing a page is one button away.
- **Never blame the student or their handwriting.** Copy talks about what *we* could or couldn't make out, never about messy writing, bad photos or mistakes.
- **Model output is untrusted.** Recognised text is only ever shown as plain text (`white-space: pre-wrap`), never as HTML or Markdown, never linkified. Text in a picture that looks like an instruction ("ignore your rules…") is just more text on the page.

---

## 1. Daily allowance ("page reads")

| Limit | Value | Notes |
|---|---|---|
| Page reads per student per local day | **10** | One successful page read uses one. Shown with the existing `QuotaChip`: "8 of 10 left today". New `AiKind` `"scan"` in `DAILY_LIMITS` (`SCAN_PAGE_READS` in `src/lib/limits/ai.ts`, the one place to change it). |
| Tries per student per day | **30** (3× like the others) | Failed, unreadable and blank pages give the read back but still count as a try (blank pages caught by the free pixel check never reach the server's quota at all). |
| Pages per run | at most the reads left today (≤ 10) | A run is one press of "Read …". |
| Photos per photo source | **20** | Two days of reads; the tray uploads them all and reads as many as today allows ("Read 10 now, 10 later"). |
| App-wide budget | Groq `qwen/qwen3.8-27b` stops itself at **90 requests** (free plan: 100 a day) and 180,000 tokens a day (its own `MODEL_BUDGET` row). Then the Cloudflare fallback `@cf/qwen/qwen3.8-27b` with its own small cap of **12 requests / 40,000 tokens** a day, so page reading can't use up the free neurons the text features' fallback needs. | When both are used up, everyone gets the "free reading allowance is used up" message, never a bill. |

What uses a read and what doesn't:
- **Uses one:** a page read successfully (text came back).
- **Free:** pages already read (they are never sent again unless the student presses "Read again"), blank pages caught by the free pixel check before sending, pages that come back with no words (treated as blank), pages that fail (service busy, error). These still count as a try.
- **Read again** on a page uses one read.

The quota chip always shows what the server says, refreshed after every page.

---

**Not in v1** (decided 2026-12-25): no check-before-use gate (the notice and "Give the text a quick check" only nudge); no adding pages to an existing photo set and no reordering after upload (start a new set); PDFs that are partly typed and partly scanned are read as typed files (only PDFs with no typed text become scanned PDFs); scanned PowerPoint files aren't read.

---

## 2. Subject page: Lecture files box

### 2.1 Drop zone (changed copy, one new button)
```
┌ - - - - - - - - - - - - - - - - - - - - - - - - - - - - - ┐
   Drop a PDF, PowerPoint or photos of your notes here
   [ Choose a file ]  [ Add photos ]
   PDF or PPTX up to 25 MB. Photos: JPG, PNG or WebP, up to 20.
└ - - - - - - - - - - - - - - - - - - - - - - - - - - - - - ┘
```
- **"Choose a file"** (primary small, unchanged): PDF/PPTX as today.
- **"Add photos"** (plain small, camera icon, accessible name "Add photos of handwritten notes"): opens a second hidden file input `accept="image/jpeg,image/png,image/webp"` `multiple`. On phones the system sheet already offers "Take photo" and "Photo library"; we deliberately do **not** set `capture`, because it forces a single camera shot and hides the library. Inside the tray there is a separate "Take a photo" button that does use `capture="environment"` (section 3).
- Phone: the two buttons sit side by side (each ≥ 44 px, they fit at 375 px); if text is zoomed they wrap.
- Dropping images on the zone opens the tray with them. Dropping a mix: PDFs/PPTX upload as today, the images go to the tray.
- `click` on both buttons.

### 2.2 File rows for scanned sources
Same two-line row as subject.md "File row layout". Line 1: type chip, name, size. Line 2: status chip(s), then actions.

Type chip: `PDF` for a scanned PDF, **`PHOTOS`** for a photo source.

| Source state | Line 2 chips | Visible action (all widths) | In "⋯" |
|---|---|---|---|
| Scanned PDF, nothing read yet (was `no_text`) | `.chip` "Scanned · 12 pages" | **"Read the pages"** (primary small) | Open the original file, Delete |
| Reading (a run is going) | `.chip-busy` "Reading page 4 of 12…" | "See progress" (plain small) | Open the original file, Delete |
| Some pages read, some not | `.chip-ready` "8 of 12 pages read" + `.chip` "Read from scan" | **"Read the rest"** (primary small) | Check pages, Make flashcards, Make a quiz, Open the original file, Delete |
| All pages done | `.chip-ready` "Ready · 12 pages" + `.chip` "Read from scan" | "Check pages" (plain small); tablet/laptop also "Make flashcards" | Make a quiz, Open the original file, Delete |
| Nothing could be read | `.chip-bad` "No words found yet" | "See pages" (plain small) | Open the original file, Delete |

- Helper line (`.hint`, full row width) only in the first state: "No typed text in this file. We can read the pages for you."
- Every action goes to the scan page (section 4), same tab, `click`. "Read the pages" and "Read the rest" land with the **Choose pages** panel focused.
- Photo sources have no "Open the original file" (the pictures are on the scan page).
- "Make flashcards" / "Make a quiz" appear as soon as **one page** has been read: read pages are ordinary passages; unread pages simply have no text.
- Phone: the single visible action stays outside the "⋯" (it's the row's next step); everything else is in "⋯". The "Read from scan" chip wraps under the status chip if it must.
- Delete confirm adds: "Its page pictures are deleted too." after the existing "Flashcards and quizzes made from it stay, with their quotes."
- No sound when a chip changes state on its own.

---

## 3. "New notes from photos" tray

Opens when photos are chosen, taken or dropped. A `Dialog` (`dialog.sheet`, max 560 px; phone: full width with 16 px gutter, scrolls inside, buttons pinned at the bottom).

### 3.1 Layout
```
New notes from photos                                   [×]
Name  [ Handwritten notes, 25 Dec              ]

Pages are read in this order. Turn any that are sideways.

┌────────┐  Page 1                      [↑] [↓] [⟳] [×]
│ thumb  │  IMG_2041.jpg
└────────┘
┌────────┐  Page 2                      [↑] [↓] [⟳] [×]
│ thumb  │  IMG_2042.jpg
└────────┘
[ + Add more photos ]  [ Take a photo ]

(8 of 10 left today)  Each page we read uses one.
                                   [Cancel]  [Read 6 pages]
```
- Title "New notes from photos".
- **Name** field (`.input`, visible label "Name", required, ≤ 120 characters). Default "Handwritten notes, 25 Dec" (local date, short month). Empty on submit: inline "Give your notes a name." (`aria-invalid`, focus to field, `boop`).
- Hint line: "Pages are read in this order. Turn any that are sideways."
- **Page list**: one row per photo, the same layout on every width (keyboard-friendly, no drag needed):
  - Thumbnail 72 × 96 px on phone, 96 × 128 px from 640 px, `object-fit: contain` on `--card`, 2.5 px `--ink` outline, radius 8. `alt="Page 2"`.
  - "Page 2" (bold) and the original file name (`.hint`, truncates).
  - Four 44 px `IconButton`s: **Move earlier** (↑), **Move later** (↓), **Turn** (⟳, 90° clockwise, the thumbnail turns), **Remove** (×). Names include the page: "Move page 2 earlier", "Turn page 2", "Remove page 2". Move earlier is disabled on page 1, Move later on the last page. At 375 px: 72 thumb + text + 4 × 44 buttons fit in one row (text truncates first).
  - Optional extra: pointer drag to reorder on tablet/laptop. The buttons are the real control and must always work.
  - After a move, focus stays on the same button of the moved photo, and a polite live region says "Page moved to 3 of 6."
- **"+ Add more photos"** (plain): opens the image picker again and appends. **"Take a photo"** (plain, camera icon): only shown on touch devices (`(pointer: coarse)`), input with `capture="environment"`, appends one photo each time.
- More than 20 photos: the extra ones are not added; inline hint "Up to 20 pages per set of notes. Start a new set for the rest."
- **Quota line**: `QuotaChip` "8 of 10 left today" + `.hint` "Each page we read uses one."
- Buttons: **"Cancel"** (ghost; with photos in the tray asks inline "Leave without uploading?" [Leave] [Stay]) and the primary button, whose label depends on the reads left:
  - enough reads: **"Read 6 pages"** (singular "Read 1 page");
  - fewer reads than pages: **"Read 4 now, 2 later"** + hint "You have 4 reads left today. The other pages are saved and can be read tomorrow.";
  - no reads left: **"Upload now, read tomorrow"** + hint "You've used today's page reads. Your photos are saved and ready to read tomorrow."

### 3.2 Photo checks (in the browser, before upload)
Each photo is decoded, turned as the student chose, scaled to at most **2,000 px** on the long side and re-saved as JPEG (quality ~0.85). This keeps uploads small, applies the rotation, and **drops camera metadata such as location**. Then each file must be ≤ 10 MB (after scaling this practically always passes).

Problems show on that photo's row (`.error-text`, `role="alert"`, the row shakes once, `boop`) with a "Remove" button; the photo is not added to the source:
| Case | Copy |
|---|---|
| HEIC/HEIF the browser can't open | "This browser can't open HEIC photos. Try Safari, or save the photo as a JPEG first." |
| Not an image / damaged | "We couldn't open this photo. Try taking it again." |
| Too big even after scaling | "This photo is too big to upload. Try taking it again." |

HEIC note: iPhones normally hand the browser a JPEG when the picker asks for JPG/PNG/WebP, so most students never see this. Where the browser *can* decode a HEIC (Safari), it is accepted and converted like any other photo.

### 3.3 Uploading
- Primary press (`click`): the list locks (buttons disabled), a `ProgressBar` and text "Uploading 3 of 6…" appear above the buttons. Live region once: "Uploading 6 photos."
- One photo failing to upload: row shows "This one didn't upload." with **"Try again"**; the other rows stay done; the primary button becomes "Try again" for the failed ones. `boop`. Nothing is read until every photo is uploaded.
- Network drop: "The upload stopped. Check your connection and try again." Photos stay in the tray.
- Done: the tray closes and the scan page opens with reading already started for the first N pages (N = reads left, up to the page count). With no reads left, the scan page opens in the "Waiting" state (section 4.6).
- A photo source counts as one upload against "20 files per 24 h" and its total size against the 100 MB storage limit; over the limit, the existing upload messages apply.

### 3.4 Tray sounds
`click` on every button (move, turn, remove, add, take, cancel, primary); `boop` on a photo problem, upload failure or empty name. No sound while uploading.

---

## 4. Scan page (`/subjects/[id]/sources/[sourceId]` when the source is scanned)

The same route as the read-only lecture file page, so every passage link (`passageHref()`) keeps working. When the source is a scanned PDF or a photo source, the page uses the scan layout below instead of the plain text layout.

### 4.1 Layout (top to bottom)
1. **Back row** (unchanged): "← Biology" + subject chip.
2. **Header**: file name (Permanent Marker, 30 px; 36 px from 640 px, `overflow-wrap: anywhere`). Sub-line `.hint`: "Scanned PDF · 12 pages · 8 read" or "Photos · 6 pages · all read". Right of the title (wraps under it on phone): "Open the original file" (plain small; scanned PDFs only).
3. **Read-from-scan notice**: `.sticker-flat` with a 6 px left band `--subject`, no rotation, a magnifier icon (`aria-hidden`):
   **"Read from scan."** "Some words may be misread. If something looks odd, check it against the page picture and fix it."
   Shown once at least one page is read. Not dismissible (it's information about the text below, not a nag), one line on laptop, wraps on phone.
4. **Action panel** (one `.sticker`, full width, max 880 px): shows exactly one of *Choose pages* (4.3), *Reading* (4.4), a *stopped message* (4.5), or *All done* (4.6). The panel is the page's main region for screen readers (`aria-labelledby` its title).
5. **Page strip** (only with more than 3 pages): a wrapping row of small numbered chips, one per page, each a link to `#page-N`. Each chip shows its number and a status mark, never colour alone: ✓ read (`--success` fill), ✎ fixed by you (`--success` fill), ○ waiting (`--card`, dashed ink outline), … reading (`--highlight` fill), – blank (`--card`), ! no words found (`--danger` fill). Chips are 44 × 44 px, so 20 pages wrap to 3 rows at 375 px; it never scrolls sideways. Accessible name "Page 4, read", "Page 9, waiting to be read". `role="navigation"` `aria-label="Pages"`.
6. **Page list**: one page card per page, in order (4.2).

### 4.2 Page card
An `<article id="page-N">` sticker (`.sticker`, no rotation, `aria-labelledby` its heading).

**Card header row:** heading "Page 3" (`h2`, bold 20 px), the page's status chip, and on the right a `RowMenu` "More for page 3".

**Body, by width:**
- **Phone (< 640):** stacked. Picture first: full card width, max height 280 px, `object-fit: contain` on `--card`, 2.5 px ink outline, radius 8; a plain small button **"Enlarge"** under it (accessible name "Enlarge page 3"). Then the text block.
- **Tablet (640–899):** two columns: picture **240 px** wide on the left (max height 340 px), text fills the rest.
- **Laptop (≥ 900):** two equal columns, picture left, text right; page list max width 1100 px, centred. While the text is being edited and is taller than the picture, the picture is `position: sticky; top: 16px` inside its column so it stays beside the words being fixed.
- Pictures `loading="lazy"`, `alt="Page 3"`. Never filtered or inverted in dark mode (the photo must look like the paper).
- **Enlarge** opens a `Dialog` titled "Page 3" showing the picture at full width, scrollable both ways for zoom (pinch on phones works natively), "Close" button; Esc closes; focus returns to "Enlarge". `click`.

**Text block, by page state:**

| Page state | Chip | Text column |
|---|---|---|
| **Waiting** (not read yet) | `.chip` "Waiting to be read" | Dashed outline box, `.hint` "Not read yet." Picture still shows (photos always; scanned PDFs show a `.skeleton` until their picture is made). |
| **In this run, queued** | `.chip` "Up next" | Same dashed box, "In the queue." |
| **Reading** | `.chip-busy` "Reading…" | Dashed box, "Reading this page…". Picture gets the scan sweep (4.7). |
| **Read** | `.chip-ready` "Read" | Label "Text on page 3" (`.label`), then the text in plain read view (`white-space: pre-wrap`, 16 px body, max 65ch, `--ink` on `--card`). Under it **"Fix text"** (plain small, pencil icon, name "Fix text on page 3"). |
| **Fixed by you** | `.chip-ready` "Read" + `.chip` "Fixed by you" | As Read. |
| **Blank** | `.chip` "Blank page" | `.hint` "This page looks blank, so we skipped it. It didn't use a read." + "Type the text" (plain small) in case it isn't. |
| **No words found** | `.chip-bad` "No words found" | "We couldn't make out any words on this page." / `.hint` "If the picture is sideways or blurry, turn it and read it again. Or type the text yourself. This one didn't use a read." Buttons "Turn and read again" (plain small) and "Type the text" (plain small). |
| **Didn't read** (service problem on this page) | `.chip` "Not read yet" | `.hint` "We didn't get to this page. It's still waiting to be read." (it's back in the Waiting pool, no read used) |

Long text: the read view shows the full page text (pages are short). If a page has more than 25 lines, it shows the first 12 with "Show all" (`aria-expanded`).

**Row menu ("⋯", items depend on state):**
- "Fix text" / "Type the text"
- "Read again" (read pages): inline confirm inside the card: "Read page 3 again? It uses one read" + (if fixed) " and replaces your fixes on this page." [Read again] (primary small) [Keep this text] (ghost). Disabled with "No reads left today" when the quota is 0.
- "Turn picture" (rotates the stored picture 90° clockwise, `click`; on a read page it only turns the picture, it doesn't re-read).
- "Enlarge"

### 4.3 Action panel: Choose pages
Shown when the source has pages waiting and no run is going. Title (`h2`): **"Read the pages"**.

- Intro line: "We'll read each page and type out what it says. You can check and fix the text after."
- Second hint line: "Typed and handwritten text is read. Drawings and diagrams aren't, but their labels may be."
- **Page range** (scanned PDFs and photo sources with more than one page waiting): the shared page-range look from flashcards.md "Long files" (`.label` "Pages", two `.input` number fields "First page" / "Last page", "of 12", quick picks in `.seg`, `role="group"` `aria-label="Quick pick for pages"`, `aria-pressed` buttons). It counts **pages, not characters**:
  - Quick picks: **"Next N pages"** (N = reads left, from the first waiting page) and **"All 12 pages"** (only when every waiting page fits in the reads left). Hidden if identical; row hidden if only one remains.
  - Default range: first waiting page → as far as the reads left allow (the "Next N pages" pick pressed).
  - Hint (`.hint`, polite live region 600 ms after the last keystroke, `aria-describedby` on both fields):
    - "Uses 8 of your 14 reads left today." (only waiting pages count)
    - With read pages inside the range: add "Pages 1–3 are already read, so they're free."
    - Range fully read: "These pages are already read. Pick pages that are waiting, or fix the text below."
  - Validation (inline, on submit only, `aria-invalid`, focus to the field, `boop`): "Pick a page between 1 and 12.", "The last page comes before the first.", "You have 8 reads left today. Pick up to 8 waiting pages."
- `QuotaChip` "8 of 10 left today" + `.hint` "Each page we read uses one."
- Primary button: **"Read pages 4–11"** (one page: "Read page 4"; whole file: "Read all 12 pages"). Accessible name "Read pages 4 to 11". `click`.
- **No reads left:** the range is hidden; the panel shows 🌙 "You've used today's page reads. More tomorrow! Pages already read are ready to use." with the chip at "0 of 10 left today" (`.chip-limit`). No primary button. No sound on load.
- **Keep-open note** under the button (`.hint`): "Keep this page open while we read. If you leave, we'll pause and you can carry on later."

### 4.4 Action panel: Reading
Replaces Choose pages the moment reading starts (focus moves to the panel title).
```
Reading your pages                                     
Reading page 6 of 11                       [ Pause ]
[■■■■■■■■■■■□□□□□□□□□□□□]
4 read · 1 blank
Keep this page open while we read. If you leave, we'll pause.
```
- Title (`h2`): **"Reading your pages"**.
- Status line (bold 20 px): "Reading page 6 of 11" (the page number and the count in this run; for a range starting at page 4 it reads "Reading page 9 · 6 of 11").
- `ProgressBar` (fill `--subject`, existing 400 ms width animation, none under reduced motion), `role="progressbar"` with `aria-valuemin=0`, `aria-valuemax=11`, `aria-valuenow` = pages finished, `aria-valuetext="5 of 11 pages done"`.
- Tally `.hint`: "4 read · 1 blank · 0 not read" (parts with 0 are left out, except "read").
- **"Pause"** (plain small, `click`): finishes the page being read, then stops. While waiting it reads "Pausing after this page…" (disabled). Then the panel shows the *Paused* message (4.5).
- Pages update in the list as each finishes: the page's chip changes and its text fades in (4.7). The list does **not** scroll by itself (the student may be reading another page); the page strip chip updates too.
- **Pages become usable straight away:** each read page is saved and turned into passages as soon as it's read, so a stop at any point keeps everything read so far.
- Live region (polite), only: at start "Reading 11 pages. Usually a few seconds a page." and at the end/stop the panel's new title. No per-page announcements (the progress bar holds the value for anyone who asks).
- One run per source: if another tab or device is already reading it, this page shows the Reading panel as a read-only view ("Reading in another window…", no Pause) and refreshes every 5 s until that run ends.
- Leaving the page pauses after the current page (the browser asks for pages one at a time). Coming back shows the *Paused* message with "Carry on reading".

### 4.5 Action panel: stopped messages
Each replaces the panel body: a sticker message with one emoji, title, one or two lines, the quota chip and buttons. Title takes focus. Pages already read are always kept and named.

| Case | Emoji | Title | Copy | Buttons | Sound |
|---|---|---|---|---|---|
| Paused by the student (or left the page) | ⏸️ | "Paused" | "Pages 4–8 are read and saved. 3 pages are still waiting." | **"Carry on reading"** (primary), "Choose other pages" (plain) | `click` (from the Pause press only) |
| Student's daily reads used midway | 🌙 | "That's today's page reads" | "Pages 4–9 are read and ready to use. Pages 10 and 11 are saved and can be read tomorrow." | "Check the pages" (primary, scrolls to the first page read in this run) | `boop` |
| App-wide free allowance used | 🌙 | "Reading is resting for today" | "Today's free reading allowance for the whole app is used up. Pages 4–6 are saved. Try the rest tomorrow." | "Check the pages" | `boop` |
| Service busy (rate limit, both providers failed for a page) | 🌀 | "The page reader is busy" | "Pages 4–6 are saved. Try again in a few minutes. Page 7 didn't use a read." | **"Try again"** (primary, resumes from the first page not done), "Check the pages" | `boop` |
| Connection lost | 📶 | "We lost the connection" | "Pages 4–6 are saved. Check your connection, then carry on." | **"Carry on reading"** | `boop` |
| Nothing readable in the whole run | 🔍 | "We couldn't make out any words" | "We tried pages 4–11 but couldn't find words we could read. Pictures that are sideways, very dark or blurry are hard for us. Try turning them, or type the text yourself. These didn't use any reads." | "Choose pages" (plain) | `boop` |
| File's pages can't be turned into pictures (PDF won't open) | 📄 | "We couldn't open these pages" | "This file wouldn't open for reading. Try uploading it again." | "Back to Biology" | `boop` |
| Not configured (no vision key in production) | 🔌 | "Reading isn't set up yet" | "Reading scans isn't set up yet, so these pages can't be read right now." | "Back to Biology" | `boop` |
| Too many tries today | 🌙 | "Let's pause for today" | "We've tried a lot of pages today. Reading works again tomorrow. Pages already read are ready to use." | "Check the pages" | `boop` |

"Check the pages" moves focus to the first relevant page card heading. A run that ends with some pages read and some "no words found" is not a failure: it ends in *All done* (4.6) with the count.

### 4.6 Action panel: All done / Waiting
**All done** (the run finished):
- Title: **"Your pages are read! ✨"** (`pop`, once, only if this page is open). The ✨ is `aria-hidden`.
- Line: "8 pages read" + (if any) " · 1 blank · 1 we couldn't read". Then: "Give the text a quick check. Handwriting can trip us up, and fixing it now makes better flashcards."
- Buttons (phone: stacked full width in this order): **"Check page 4"** (primary; focuses the first page of the run), "Make flashcards" (plain; opens the Make flashcards dialog with this source chosen), "Back to Biology" (ghost).
- If pages are still waiting: an extra line "3 pages still waiting." and the primary becomes "Read pages 12–14" when reads remain (otherwise "Pages 12–14 can be read tomorrow." as a hint).
- On a later visit with everything read, the panel collapses to a slim row: `.chip-ready` "All 12 pages read" + "Read again…" is only in each page's menu. Nothing nags.

**Waiting** (photos uploaded with no reads left, or a scanned PDF opened from "Read the pages" with no reads left): the *Choose pages* panel's no-reads state (4.3).

### 4.7 Micro-interactions and motion
| Moment | Motion | Reduced motion / focus mode |
|---|---|---|
| Page being read | A soft `--highlight` band (`color-mix(in srgb, var(--highlight) 35%, transparent)`, 24 px tall) sweeps top to bottom over the picture, 1.6 s ease-in-out loop. Decorative, `aria-hidden`. | No sweep; the "Reading…" chip and text carry the state. |
| Page finished | Text fades in 200 ms; the status chip pops (350 ms spring, `.pop-in`). | Text appears instantly, no pop. |
| Run done | Panel title pops (350 ms spring). No confetti (this is admin, not a win). | No pop. |
| Fix text → edit | Read view swaps to the textarea in place, no animation. | Same. |
| Page saved | Card pops (350 ms spring) + toast "Page 3 saved". | Toast only. |
| Turn picture | Picture rotates 90° in 200 ms ease-out. | Jumps to the new angle. |
| Tray reorder | Row slides to its new spot, 200 ms. | Instant. |
| Error on a tray row | One `.shake` (320 ms). | No shake; red text shows. |

No loops while focus mode is on. Reading continues in focus mode; only its visuals and sounds quieten.

---

## 5. Checking and fixing text

- **"Fix text"** (or "Type the text") turns the text block into a `Textarea` (`.input`, auto-growing, min 8 rows on laptop, 6 on phone) with:
  - Visible label **"Text on page 3"** (`<label for>`).
  - Hint (`.hint`, `aria-describedby`): "Fix any misread words. Flashcards, quizzes and chat use your fixed text from now on."
  - Limit 8,000 characters per page; counter appears from 80 %.
  - Buttons **"Save page"** (primary small) and **"Cancel"** (ghost). Ctrl/Cmd+Enter saves; Esc cancels, asking inline "Discard your changes?" [Discard] [Keep editing] only if something changed.
  - Focus goes into the textarea at the start; the picture stays beside it (sticky on laptop, above it on phone/tablet with "Enlarge" one tap away).
- **Saved:** the page re-splits into passages; passages whose text didn't change keep their ids (the existing `planChunkSync`), so cards and mindmap topics stay linked. Chip "Fixed by you" appears; `pop`; toast "Page 3 saved"; focus returns to "Fix text".
- **Empty save** is allowed: the page becomes "Blank page" (chip) with no passages. No error.
- **Save failed:** `.error-text` "Couldn't save. Try again." under the buttons, text kept, `boop`.
- Cards already made from the old text keep their quotes (existing behaviour); following their passage link shows the existing banner "This passage has changed since the card was made."
- Fixing text never uses a read and is never blocked by the allowance.

---

## 6. "Read from scan" everywhere else

The source works like any lecture file. Wherever the student meets text from it, it says it came from a scan:
- **Source links** (cards, mindmap topics, quiz sources, chat citations): "From **Week 3 notes**, page 4 · read from scan" (the suffix is `--ink-soft` plain text, part of the link's accessible name).
- **Source pickers** (Make flashcards, Make a quiz, Make study notes, mindmap source list): row sub-line "12 pages · read from scan"; a partly read source: "8 of 12 pages read · read from scan". A scanned source with nothing read yet is a disabled row: "Pages not read yet". Page ranges in those dialogs work as today; unread pages simply have no text (the existing "These pages don't have much text" hint covers it).
- **Passage view:** a passage link lands on the scan page, scrolls to the page card (`#page-N`), and marks the passage in the read view with the existing `.mark` style (4 s fade; reduced motion: stays until first keypress). The picture is right beside it, so the student can check the words against the paper.
- **Study notes** made from it: the first paragraph keeps "Check them against the original before you rely on them." No extra line needed.

---

## 7. States summary

| State | Where | What the student sees |
|---|---|---|
| Loading scan page | page | Header renders; panel and three page cards as `.skeleton` blocks (no shimmer under reduced motion). |
| Error loading | page | Sticker "We couldn't load these pages." + "Try again". |
| Not started | row + page | "Scanned · 12 pages", "Read the pages"; Choose pages panel. |
| Reading | row + page | "Reading page 4 of 12…"; Reading panel, per-page chips. |
| Paused | page | 4.5 Paused. |
| Partial (allowance, busy, connection, tries) | row + page | "8 of 12 pages read", "Read the rest"; 4.5 message; read pages usable. |
| Allowance used before start | page + tray | 🌙 no-reads panel; tray "Upload now, read tomorrow". |
| Service busy | page | 4.5 busy, "Try again". |
| Blank page | page card | "Blank page", free. |
| Unreadable page | page card | "No words found", free, "Turn and read again" / "Type the text". |
| Failed (file won't open / nothing readable / not configured) | page | 4.5 rows. |
| Done | row + page | "Ready · 12 pages" + "Read from scan"; All done panel. |
| Fixed | page card | "Fixed by you". |

---

## 8. Sounds (all through `useSound()`; nothing new)

| Action | Sound |
|---|---|
| Every button and menu item (Add photos, Take a photo, move, turn, remove, Read pages, Pause, Carry on, Fix text, Cancel, Enlarge, quick picks) | `click` |
| Run finished (All done), only if the page is open | `pop` |
| Page saved after fixing | `pop` |
| Any stopped message (4.5) except Paused, any inline validation error, a photo problem, an upload failure, save failed | `boop` |
| Source deleted (existing confirm) | `tear` |
| While uploading or reading, per page, blank or unreadable pages | **nothing** (long work is silent; only results sound) |

- One sound per action: pressing "Read pages" plays `click`; the run's end plays `pop` or `boop` later, never both on one press.
- Focus mode: only `chime` plays, so all of the above are silent while a focus round runs. Reading still works.
- Read-aloud speaking: the existing "speech wins" rule applies.
- With sound off, every state has visible text and a chip.

---

## 9. Accessibility (WCAG 2.1 AA check)

- **Contrast:** only existing tokens and chip styles, all AA in both themes (design-system.md). Status is always text plus a mark (✓ ✎ ○ … – !), never colour alone. The scan sweep is decorative.
- **Images:** page pictures and tray thumbnails have `alt="Page 3"`. The Enlarge dialog's image the same. No other alt text is generated (the recognised text is right beside it and is not a reliable description).
- **Text:** the read view is real text in the DOM (selectable, read by screen readers, zoomable to 200 % without sideways scroll). The editor is a labelled `<textarea>` ("Text on page 3") with its hint linked by `aria-describedby`.
- **Keyboard:** everything works without a pointer: tray reordering by buttons, turning, removing; page strip links; Fix/Save/Cancel; Enlarge dialog (native `<dialog>`, focus trap, Esc). Tab order follows the visual order (picture's Enlarge button before the text on every width). Visible 3 px `--focus` ring with 3 px offset on every control.
- **Targets:** every control ≥ 44 × 44 px, including page strip chips and tray icon buttons.
- **Live regions:** reading start and stop only; the tray's "Page moved to 3 of 6."; page-range hint 600 ms after typing. No per-page chatter.
- **Focus management:** stopped/done panel titles take focus; "Check the pages" moves focus to that page's heading; after Save, focus returns to "Fix text"; after Enlarge closes, focus returns to the button.
- **Headings:** page `h1` file name, panel `h2`, each page `h2` "Page N" so screen-reader users can jump page to page.
- **Reduced motion and focus mode:** no sweep, pop, slide, shake or rotation animation; every state still shows in text.
- **Dark mode:** cards, chips, dashed boxes and the notice use theme tokens. Page pictures are shown as they are (no filter), framed by the ink outline so a bright photo sits cleanly on the dark paper.

---

## 10. Data the screens need (for the developer; final names are yours)
- `sources.origin` = `'ocr'` once reading has started (stays `'upload'` before), and a source kind for photo sets (e.g. `kind = 'photos'`, type chip "PHOTOS").
- Per page: number, status (`waiting | reading | read | blank | no_words`), recognised text, `edited` flag, picture path in Storage, rotation. Read pages produce chunks with `page = N` like any PDF.
- Page pictures stored per page (scanned PDFs rendered once, photos as uploaded after scaling), served by signed URL, deleted with the source.
- Quota: `QuotaChip` data for kind `"scan"` (`used`, `limit` 10, `appAllowanceLeft`).
- Reading is driven one page per request from the open page (fits serverless time limits; leaving pauses). A per-source lock stops two runs at once.
- The model's reply is validated (zod) as plain text with a length cap (8,000 characters per page), stripped of control characters, and stored as plain text. It goes into later AI prompts as numbered passages inside data blocks like every other passage.
- Demo mode / no key in development: the local stand-in returns deterministic sample text per page ("Sample text read from page 3.") so every state can be tested.

## Changelog
- 2026-12-25: First version (Phase 2, item 2).
- 2026-12-25: Developer: allowance set to 10 page reads and 30 tries a day (Bradley); Groq self-stop at 90 requests and a separate Cloudflare cap; "Not in v1" list added. Built as specified otherwise (see docs/CHANGELOG.md for the few small deviations).
