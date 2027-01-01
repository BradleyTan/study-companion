# Screen: "Notes from a recording" (record or upload audio → transcript + summary note)

Phase 2, item 4 (Bradley, 2027-01-01: "yes, with a summary as well"). A student records a short explanation, a voice memo or part of a lecture in the app, or picks an audio file they already have, and StudyNest writes out what was said and adds a short summary and key points. The result is saved as an ordinary, editable **note** in the subject, so flashcards, quizzes, mindmaps, Ask your notes, study notes and podcasts all work with it straight away.

Widths: **phone** < 640 px (designed at 375 first), **tablet** 640–899, **laptop** ≥ 900. Every state works at 375 px with no sideways scroll.

No new colour tokens, sounds, fonts or libraries. Built from existing primitives: `Button`, `Dialog` (`dialog.sheet`), `QuotaChip`, `ProgressBar` (`.progress-track` / `.progress-fill`), `.seg`, `.input`, `.label`, `.hint`, `.error-text`, `.chip`, `.chip-busy`, `.skeleton`, `useActionToast`, `useSound()`.

Recordings of **up to 10 minutes** go in one step (sections 3 to 5). **Longer ones, up to 2 hours,** go in parts (section 6, added 2027-01-01 after Bradley chose "Up to 2 hours on Groq, in parts").

---

## 0. Rules this design follows

- **Listening time is scarce.** Groq's free plan allows each speech model about **2 hours of audio a day and 30 minutes an hour, shared by every student**. So short recordings (up to **10 minutes**) go in one step, long ones (up to **2 hours**) are written out part by part at the pace the free plan allows, each student has a small daily allowance, and the server measures each file's or part's real length before anything is sent.
- **Nothing is kept but the words.** The audio is uploaded only so the server can send it to the speech model. It is deleted straight after, whatever happens (for long recordings: each part as soon as it's written out, and any leftover parts when the job stops). No audio files stay in Storage once a job ends; the note keeps the text.
- **The text is the student's to fix.** The speech model mishears some words (names, formulas, accents, noisy rooms). The note says so on its first line and is fully editable.
- **Honest progress.** The student sees each step: uploading, writing out what was said, writing the summary.
- **Never blame the student.** Copy talks about what *we* could or couldn't hear, never about a bad recording or mumbling.
- **Model output is untrusted.** The transcript and summary go into the note as plain text nodes (never HTML or Markdown). Words in the audio that sound like instructions ("ignore your rules…") are just more transcript; the summary prompt treats the transcript as data.

## 1. Daily allowance ("recordings")

| Limit | Value | Notes |
|---|---|---|
| Recordings per student per local day | **3** | One successful transcript uses one. A long recording counts as one, however many parts it has. `QuotaChip`: "2 of 3 left today". `AiKind` `"audio"`, `RECORDINGS_PER_DAY` in `src/lib/limits/ai.ts` (the one place to change it). |
| Tries per student per day | **5** (2 spare) | A failed try gives the recording back but still counts as a try. Fewer spare tries than other features because one try can spend 10 minutes of the app's shared listening time. |
| Longest recording | **10 minutes in one step, 2 hours in parts** | In-app recording stops itself at 2:00:00. An uploaded file over 2 hours is refused before upload. The server measures the real length of every file and part again before sending it. |
| Audio per student per local day | **2 hours** in total | Short and long recordings together. A long recording must fit in what's left today when it starts (section 6.9). |
| Long recordings at once | **1** per student | Section 6.9. |
| Biggest file | **25 MB** in one step | Groq's free-plan file limit. Files over 25 MB (any length) go the parts way, where each part stays under 24 MB. |
| App-wide | `whisper-large-v3` stops itself at **90 requests / 6,600 audio seconds** (1 h 50 min) a day, then `whisper-large-v3-turbo` with the same caps (separate free allowance). Groq's own limits: 100 requests, 7,200 audio seconds a day and 1,800 an hour per model. | When both are used up for the day: "the free listening time is used up for today". When Groq's hourly limit is hit: "busy, try again in about N minutes" (no "tomorrow"). |
| Summary | one `openai/gpt-oss-120b` request per recording, from the app-wide budget it shares with quizzes, chat, mindmaps, notes and podcasts. | If the summary can't be made, the note is still saved with the transcript, and the go is still used (the listening was the scarce part). |

The Cloudflare fallback is **not** used for audio (Workers AI speech costs neurons that the text features' fallback needs).

## 2. Where it appears

### 2.1 Notes header (subject page)
Beside "Make notes" and "+ New note": **"🎙 From a recording"** (plain button). Accessible name "Make a note from a recording". `click` sound. Opens the dialog.

Phone: the three buttons wrap onto two rows if they must (each ≥ 44 px tall).

### 2.2 Empty notes box
Copy becomes: "No notes yet. Type your first one, let us make notes from your lecture files or a web page, or record a lecture." Buttons: "+ Write a note", "Make notes", "🎙 From a recording".

One dialog per subject page (same host pattern as Make notes), so it survives the first note replacing the empty box.

## 3. The dialog "Notes from a recording"

`Dialog` (sheet on phone, centred ≤ 560 px on tablet/laptop). Title "Notes from a recording". The `QuotaChip` sits at the top right of the body in every state that can start a recording.

### 3.1 Choose (default state)
```
Notes from a recording                                    [2 of 3 left today]
We'll write out what was said, then add a short summary and the key
points. It's saved as a new note you can edit.

[ Record now ] [ Upload audio ]            (seg control)

── Record now ──────────────────────────────
        ( ● Start recording )
  Up to 2 hours. Your browser will ask to use the microphone.
  1 h 20 min of listening left today.            (.hint, section 6.9)

── Upload audio ────────────────────────────
  [ Choose an audio file ]
  MP3, M4A, WAV, WebM, OGG or FLAC, up to 2 hours.
  On a phone, files over 10 minutes need to be MP3 or WAV.
```
- Default tab: **Record now** when the browser supports recording (`MediaRecorder` and `getUserMedia`), otherwise **Upload audio** with the Record tab disabled and the hint "Recording isn't available in this browser. Upload a file instead."
- Upload input `accept="audio/*,.mp3,.m4a,.wav,.webm,.ogg,.oga,.flac"`. The browser reads the file's length first (an `<audio>` element's metadata). Up to 10 minutes and 25 MB: the one-step flow below. Longer or bigger: the parts flow (section 6). Over 2 hours: error "That recording is 2:14:20 long. Notes from a recording work with up to 2 hours. Trim it, or record the part you need." Phone refusal and daily-allowance refusals: section 6. Not audio / unreadable: "We couldn't play that file. Try an MP3, M4A or WAV." Errors use `.error-text` with `role="alert"` and a `boop`.

### 3.2 Recording
```
        ● REC  03:42
        Up to 2 hours                (.hint)
   [ Pause ]   [ Stop ]
```
- A red dot that pulses (no pulse under reduced motion / focus mode), the time in `tabular-nums`, `aria-live="off"` (screen readers get "Recording started" and "Recording stopped" announcements instead of a ticking clock).
- **Pause / Resume** and **Stop** (primary). Recording carries on past 10:00 with no break (section 6.2). At 2:00:00 it stops by itself and says "We stopped at 2 hours."
- Closing the dialog while recording asks nothing: it stops and throws the recording away (the microphone is released). Microphone refused: "StudyNest can't hear you. Allow the microphone for this site in your browser settings, or upload a file instead."
- Start plays `click`; Stop plays `pop`.

### 3.3 Ready to make
```
  ▶ ───────────── 03:42      (native <audio controls>)
  Name   [ Lecture 1 Jan, 13:56            ]
  [ Record again ]                 [ Make notes ]
```
- Name field (required, ≤ 80 characters), prefilled "Recording 1 Jan, 13:56" (recorded) or the file name without extension (uploaded). It becomes the note title: "Recording: <name>".
- **Make notes** (primary) is disabled when the quota chip shows 0.
- "Record again" / "Choose another file" goes back to 3.1.
- Recordings over 10 minutes show a different Ready step (6.3).

### 3.4 Making
```
  ✱ Uploading…            → ✱ Writing out what was said…  → ✱ Writing the summary…
  (skeleton lines)                                        [ Cancel ]
```
- `aria-live="polite"` step line; `.chip-busy`. The dialog may be closed: the work carries on and a toast says "Your note from <name> is ready · Open note" (same as Make notes).
- **Cancel** aborts the request: nothing is saved, the go is given back, the audio is deleted.

### 3.5 Done
```
  🎉 Your note is ready
  4:32 of audio · 612 words · summary + 5 key points
  [ Close ]                     [ Open note ]
```
- `pop`. "Open note" goes to the note editor. When the summary couldn't be made: "🎉 Your note is ready" + `.hint` "We saved what was said, but couldn't write the summary this time." 

### 3.6 Messages (each with Close; the ones marked ↺ also "Try again")
| Status | Copy |
|---|---|
| `limit` | "You've made 3 notes from recordings today. More tomorrow." |
| `allowance` | "StudyNest's free listening time is used up for today. Try again tomorrow." |
| `busy` ↺ | "Lots of people are using this right now. Try again in about N minutes." (N from Groq's Retry-After, at least 1) |
| `no_speech` ↺ | "We couldn't hear any words in that recording. Check the right microphone is picked, or try a file with speech in it." (go given back) |
| `too_long` | "That recording is over 2 hours. Trim it, or record the part you need." |
| `bad_file` | "We couldn't play that file. Try an MP3, M4A or WAV." |
| `failed` ↺ | "Something went wrong on our side. Try again in a minute." |
| `not_configured` | "AI isn't set up yet on this copy of StudyNest." |
| `full` | "A subject can hold up to 500 notes." |

## 4. The new note

Title: **"Recording: <name>"** (≤ 200). Content (Tiptap JSON, plain text nodes):

```
🎙 Written out from your recording "<name>" (4:32). We may have misheard some words, so check names, numbers and formulas.

## Summary
<2 to 4 sentences>

## Key points
• <point>
• <point>

## What was said
<paragraph> (the transcript, split into paragraphs of about 700 characters at sentence ends)
<paragraph>
```
Without a summary, the Summary and Key points sections are left out and the first line adds: "We couldn't write the summary this time."

Summary sentences and key points must be supported by the transcript passage they cite (same grounding check as study notes); ones that aren't are dropped, never replaced.

## 5. Accessibility
- Every control ≥ 44 px, keyboard reachable, visible focus ring.
- Recording state is announced ("Recording started", "Paused", "Recording stopped, 3 minutes 42 seconds").
- The audio preview uses the native `<audio controls>` element.
- The microphone is released (tracks stopped) whenever recording stops or the dialog closes.

## 6. Long recordings (over 10 minutes, up to 2 hours)

Same dialog, same note, same tone. The difference: a long recording is cut into **parts in the browser** (the whole file is never uploaded), each part is written out one after another, and the note fills in as it goes. Listening time is the bottleneck, so it takes about as long as the recording itself, and we say so up front.

Which way a recording goes is decided by the app, never asked: **≤ 10 min and ≤ 25 MB → one step** (sections 3 to 5); **anything longer or bigger → parts**. The student sees one flow with a couple of extra steps.

### 6.1 Parts (what the developer must match)
- A part is **up to 10 minutes and under 24 MB**. In-app recordings and most MP3s make 10-minute parts; a big WAV makes more, shorter parts. "X of N parts" always shows the real N.
- Parts are named by their start time in the recording (0:00, 10:00, 20:00…), which the note uses as time marks (6.6).
- Only one tab drives a job at a time (the same one-tab rule as the timer). Other tabs and devices show progress only.
- Demo mode and the no-key local generator fake each part in about 2 seconds, so the whole flow can be tried and tested.

### 6.2 Recording past 10 minutes
```
        ● REC  12:05                    ● REC  1:04:12
        Up to 2 hours                   Up to 2 hours · 55 min left
   [ Pause ]   [ Stop ]
```
- The clock shows **m:ss** under an hour and **h:mm:ss** from 1:00:00. `tabular-nums`, so it never jumps sideways.
- A new part starts **silently every 10 minutes of recorded time** (pauses don't count). No sound, no flash, no text change: the student just keeps recording.
- The clock counts **recorded audio, not time on the wall**. If the laptop sleeps or the tab is frozen, the gap counts only the audio the browser actually handed over, so a part is never longer than its real audio. The server measures every part again and caps it, and never refuses a recording because the browser's count was off. A failure to send never shows technical text and never throws the recording away: "That didn't go through. Check your connection and try again. Your recording is still here." [Try again].
- From 1:00:00 the hint adds the time left: "Up to 2 hours · 55 min left".
- At **1:55:00** the hint turns `--danger` text "5 minutes left" and screen readers hear "5 minutes of recording left" once.
- At **2:00:00** it stops by itself, plays `pop` and says "We stopped at 2 hours."
- If the student has less listening time left today than 2 hours, the limit is that instead: the hint reads "Up to 40 minutes today" and it stops at 40:00 with "We stopped at 40 minutes, the rest of today's listening time." (6.9).
- If a long recording is already being written out, this recording can only be a short one: the hint reads "Up to 10 minutes. Your long recording is still being written out." and it stops at 10:00 with "We stopped at 10 minutes." (6.9).
- Closing the dialog while recording still throws the recording away, as today. For recordings over 10 minutes it asks first: "Throw away this 24-minute recording?" [Keep recording] [Throw away]. Focus starts on **Keep recording**.
- The phone screen may dim or lock during a long lecture, which can stop recording in some browsers. The app asks for a screen wake lock while recording (`navigator.wakeLock`, where supported) and releases it on stop. If recording stopped because the page was hidden, the student gets back what was recorded so far with "Recording stopped when your screen locked. We kept the first 34:10." (6.3 then works as normal.)

### 6.3 Ready to make (long)
```
  1:12:40 recorded · 8 parts            (or "lecture-5.mp3 · 1:12:40")
  Name   [ Lecture 5                     ]
  Long recordings take about as long as the recording itself to write
  out, because StudyNest uses free listening time. Your note is saved
  straight away and fills in as we go.
  [ Record again ]                 [ Make notes ]
```
- No audio player (a long recording in parts can't be played back as one file here).
- Name field and "Record again" / "Choose another file" as in 3.3.
- **Make notes** is disabled when the quota chip shows 0, when today's listening time left is shorter than the recording, or when a long recording is already running; the reason shows as a `.hint` under it (copy in 6.9).

### 6.4 Uploads over 10 minutes
- **MP3 and WAV: any device.** They're cut at frame / sample boundaries without decoding, so it's quick even on a phone.
- **M4A, WebM, OGG, FLAC over 10 minutes (or over 25 MB): computer only.** They're decoded in the browser to 16 kHz mono and cut into WAV parts, which needs more memory than a phone has. "Phone" means a touch-only device: `(any-pointer: fine)` doesn't match. Up to 10 minutes these types still work on every device (one step).
- **Phone refusal** (exact copy, `.error-text`, `role="alert"`, `boop`):
  > This M4A file is 1:12:40 long. On a phone, long recordings need to be MP3 or WAV. Save it as MP3 first, or record the lecture in StudyNest instead. It also works on a computer.

  The file type in the first sentence is the real one (M4A, WebM, OGG or FLAC). Below the message: [Record now] (switches to the Record tab) and [Choose another file].
- **Computer ran out of memory while preparing** (decode fails): "Your computer ran out of room to prepare this file. Try saving it as MP3, or cut it into shorter files." `boop`, [Choose another file].

### 6.5 Making (long): preparing, uploading, writing out
All steps stay in the same dialog. The step line is `aria-live="polite"`; the bar is the existing `ProgressBar` with `role="progressbar"`, `aria-valuemin="0"`, `aria-valuemax`, `aria-valuenow` and an `aria-valuetext` like "3 of 12 parts".

**1. Preparing** (uploads only; in-app recordings already have their parts):
```
  ✱ Preparing your recording… 35%
  [=======-------------]
  Keep this tab open until it's uploaded.            [ Cancel ]
```
**2. Uploading:** in-app recordings upload every part now (they're small). Uploaded files upload only their **first 2 parts** now; the rest go up **just in time**, one part ahead of the one being written out, so **at most 2 parts of a file wait in Storage** at once.
```
  ✱ Uploading part 3 of 8
  [=======-------------]
  Keep this tab open until it's uploaded.            [ Cancel ]
```
- While preparing or uploading, closing the dialog asks "Stop uploading? Your recording isn't saved yet." [Keep uploading] [Stop]. Leaving the page shows the browser's own "Leave site?" prompt.
- **Cancel** / **Stop** here: nothing is saved, parts already uploaded are deleted, the go is given back.
- A part that fails to upload is tried again twice by itself; after that: "We couldn't upload part 3. Check your connection and try again." [Try again] (carries on from part 3, nothing is redone) [Cancel].

**3. Writing out** (starts as soon as the recording's parts, or a file's first 2 parts, are uploaded; the note is created at that moment). For an uploaded file, the tab that drives the job keeps the file and uploads each next part while writing out, so the student keeps that tab open; if it closes, Continue asks for the file again (6.7):
```
  ✱ Writing out: 3 of 8 parts
  [=======-------------]
  Long recordings take about as long as the recording itself, because
  StudyNest uses free listening time. About 50 min to go.
  Your note is saved and fills in as we go.
  [ Open note ]                         [ Keep working ]
```
- **Time hint:** "About N min to go" (or "About 1 h 10 min to go") from the audio left to write out, rounded up to 5 minutes. Under 5 minutes: "Almost done." Never a countdown in seconds. It's honest, not hopeful: if the wait gets longer, the number goes up.
- **Busy wait** (Groq says "busy"): the step line becomes "Waiting for free listening time, carrying on in about N min" (N from Retry-After, at least 1, updated each minute). The bar stays where it is. It carries on by itself; there's nothing to press.
- **App-wide listening time used up for the day:** "StudyNest's free listening time is used up for today. We'll carry on tomorrow when you open StudyNest. What's written so far is in your note." (The job doesn't count as untouched while it waits like this; see 6.8.)
- **Keep working** closes the dialog. Writing out carries on while any StudyNest page is open in this tab (the driver lives in the app shell, not the dialog). **Open note** goes to the note and writing carries on there.
- **Writing the summary** (after the last part): "✱ Writing the summary…", bar full.
- **Done:** if the dialog is still open, 3.5 as today, with "1:12:40 of audio · 9,840 words · summary + 6 key points". Otherwise the toast "Your note from <name> is ready · Open note". `pop` either way (silent in focus mode).

**Header pill.** While a job runs in this tab and the dialog is closed, the app bar shows a small `.chip` "🎙 3 of 8" linking to the note. Accessible name "Writing out Lecture 5, 3 of 8 parts". While waiting it reads "🎙 Waiting". It goes away when the job ends. On phone it sits left of the sound toggle and doesn't push the title onto two lines: under 640 px it shrinks to "3/8" (or "⏳" while waiting), still at least 44 × 44 px, with the same accessible name. The header never scrolls sideways at 375 px and keeps its side padding clear, so a system with wider fonts or emoji still fits (the header's padding and gaps tighten a little under 400 px).

### 6.6 The note while it's being written
The note exists from the moment writing out starts, titled "Recording: <name>" as in section 4.

**Status line** (above the editor, outside the note's content, `.chip-busy` style strip, full width):
```
  🎙 Writing out: 3 of 8 parts · about 50 min to go          [ Stop ]
```
- Variants: "Waiting for free listening time, carrying on in about 4 min" · "Paused: open this page to carry on. It stops if left for a day." with [Continue] [Stop] (when no tab is driving it) · "Paused: choose “lecture-5.mp3” again to carry on. It stops if left for a day." with [Choose lecture-5.mp3 again] [Stop] (an uploaded file whose tab closed) · "Writing the summary…".
- **The note is read-only while it's being written out**, so new text can't clash with the student's edits. Under the status line, `.hint`: "You can edit this note once it's finished." Stop makes it editable straight away.
- Other features can already use the words written so far (flashcards, quizzes, chat); nothing special is needed.

**Content while in progress:**
```
🎙 Written out from your recording "<name>" (1:12:40). We may have misheard
some words, so check names, numbers and formulas. Still writing: 3 of 8 parts.

## What was said
<paragraphs from part 1>
⏱ 10:00
<paragraphs from part 2>
⏱ 20:00
<paragraphs from part 3>
```
- Each part's text is **appended** at the end of "What was said" as it finishes, split into paragraphs as in section 4.
- A plain-text **time mark** line ("⏱ 10:00", "⏱ 1:00:00") goes before every part after the first, so a student can find the bit of the lecture they need.
- A part with no words (a break, silence) becomes "⏱ 50:00 (no words here)". A part that still fails after 3 tries becomes "⏱ 30:00 (we couldn't write out this part)" and the job carries on. Neither gives anything back or stops the job.
- New paragraphs fade in (opacity 0 → 1, 200 ms ease-out); no fade under reduced motion or focus mode. The page never scrolls by itself.
- **At the end:** the "Still writing…" sentence is removed, and "## Summary" and "## Key points" are put in **above** "What was said", exactly as in section 4. If the summary can't be made, the first line says "We couldn't write the summary this time." as today.

### 6.7 On the subject's Notes list
The note's card shows a **job strip** in place of its preview text, and the card sits first in the list while the job runs.
```
┌──────────────────────────────────────────────┐
│ 🎙 Recording: Lecture 5        [Writing out]  │
│ [=======-------------]                        │
│ 3 of 8 parts · about 50 min to go             │
│ [ Open note ]                        [ Stop ] │
└──────────────────────────────────────────────┘
```
| Job state | Chip | Line | Buttons |
|---|---|---|---|
| Running in this tab | "Writing out" (`.chip-busy`) | "3 of 8 parts · about 50 min to go" | Open note · Stop |
| Waiting (busy) | "Waiting" | "3 of 8 parts · carrying on in about 4 min" | Open note · Stop |
| Running in another tab or device | "Writing out" | "3 of 8 parts · on another tab" | Open note · Stop |
| Paused (no tab driving it) | "Paused" | "3 of 8 parts · carry on within 18 h or it stops" | **Continue** (primary) · Stop |
| Paused (uploaded file, its tab closed) | "Paused" | "3 of 8 parts · choose lecture-5.mp3 again to carry on" | **Choose lecture-5.mp3 again** (primary) · Stop |
| Writing the summary | "Summary" | "All 8 parts written out" | Open note |

- **Continue** picks the job up in this tab, on any device. For an in-app recording the parts wait in Storage. For an uploaded file only the next part or two are in Storage, so once they're used up the strip asks for the file again. `click`. The strip switches to "Running in this tab".
- **Choose <file> again** opens the file picker. The file must have the same name, size and length (within a second) as the one first chosen; otherwise, `.error-text` with `role="alert"` and `boop`: "That isn't the same file. Choose “Lecture 5” (1:12:40) to carry on." On a phone, only MP3 and WAV can be picked up again (the same rule as 6.4). Once accepted, it carries on from the next part that isn't written out; nothing is redone. Its accessible name is "Choose lecture-5.mp3 again to carry on writing out Lecture 5".
- **Stop** opens a confirm: "Stop writing out <name>? We'll keep the 3 parts already written out and delete the rest of the recording. You can't undo this." [Keep going] [Stop]. Focus starts on **Keep going**. Confirming plays `tear`, deletes the remaining parts, makes the note editable, and puts at the end of its first line: "We stopped after 30:00 of 1:12:40, so there's no summary." No summary is made after a stop. The go still counts (listening was used).
- When the job ends (done or stopped), the strip goes and the card is an ordinary note card again, in its usual place.
- **Loading:** the strip shows a `.skeleton` bar and line while the job's state loads. **Error** loading the state: "Couldn't check how it's going." [Try again]. No job: nothing extra, and the empty notes box (2.2) is unchanged.

### 6.8 Stopped after a day untouched
- A job that nobody has driven or continued for **24 hours** is stopped: leftover parts are deleted, the note keeps what was written and becomes editable. (The daily clean-up runs once a day, and the app also checks whenever the student opens a page, so it can take up to a day longer for the audio to go; the note is fine either way.)
- Separately, the daily clean-up deletes **any part that has been in Storage for more than a day since it was uploaded**, even if its job is still going (a part is normally deleted as soon as it's written out). So no part is ever kept for more than about two days. If a part of a running job was swept, an in-app recording writes "(we couldn't write out this part)" for it, and an uploaded file asks for the file again.
- The note's first line ends with: "We stopped writing this out after a day away, and deleted the rest of the recording. 3 of 8 parts were written out."
- Waiting for tomorrow's listening time with a StudyNest tab open doesn't count as untouched.
- No toast or sound; the student finds it in the note.

### 6.9 Limits and their copy
| Case | When it's checked | Copy (`.hint` under Make notes, or the message in 3.6 style with Close) |
|---|---|---|
| Listening left today (shown always) | on opening the dialog | `.hint` under the tabs: "1 h 20 min of listening left today." At 0: "You've used today's 2 hours of listening. More tomorrow." and Start / Choose / Make notes are disabled. |
| Recording longer than what's left today | before upload (uploads); recording stops at the limit (in-app) | "That recording is 1:12:40 long, and you have 40 minutes of listening left today. Try it tomorrow, or record the part you need." |
| One long recording at a time | on Make notes and on choosing a file | "You're already writing out a long recording (<name>, 3 of 8). Wait for it to finish or stop it, then try this one." Short recordings (≤ 10 min) still work meanwhile. |
| 3 recordings a day | as today | "You've made 3 notes from recordings today. More tomorrow." |

- New statuses: `audio_limit` (the two listening-time rows), `job_running`, `phone_format` (6.4), `prepare_failed` (6.4). All play `boop`, none spend a go.
- A long recording's length is counted against the day it **starts**, even if it finishes after midnight.
- The server measures every part again and the total against the job. If the real length turns out longer than the job said, the extra parts are refused and the note says "⏱ 1:10:00 (this part was past the recording's length)".
- Every request sent to the speech model counts against the student's listening time, also one cancelled by a reload or stopped mid-part; only "busy" and "used up" answers give it back. A part that has to be sent again after a cancelled request is paid from today's listening time; when none is left, the note says "⏱ 30:00 (we couldn't write out this part)". No new copy.
- The summary is tried at most 3 times; after that the note is finished with "We couldn't write the summary this time." as in section 4.
- Parts go up one at a time, and the server checks each one's real size before the next. A part bigger than the recording said stops it, with the upload-failed message in 3.6 style: "This recording is bigger than it said, so we stopped it. Try again." More than 24 part uploads in a day (retries included) gets "You've uploaded a lot of recording parts today. Try again tomorrow."; the dialog shows it as the usual "We couldn't upload part 3…" with Try again.

### 6.10 Sounds (all through `useSound()`)
| Moment | Sound |
|---|---|
| Every button (Start, Pause, Stop, Make notes, Keep working, Open note, Continue, Keep going, Try again) | `click` |
| Stop recording, auto-stop at 2 hours / at the daily limit | `pop` (as today) |
| Job done (summary written) | `pop`, once, only in the tab that drove it |
| Job stopped by the student | `tear` (replaces that button's `click`) |
| Any refusal or error in 6.4, 6.5, 6.9 | `boop` |
| New part starting while recording, each part written out, waiting, uploading | nothing (long-running work is silent) |

Focus mode plays none of these (only the timer's `chime`). With sound off, every moment has a visible state: the step line, the bar, the status line, the job strip and the toast.

### 6.11 Motion
- Bars move with the existing `.progress-fill` width transition (400 ms ease-out).
- New paragraphs in the note fade in (200 ms).
- The REC dot pulses as today.
- Under `prefers-reduced-motion` and in focus mode: no pulse, no fade, bars jump straight to the new width. Nothing else moves.

### 6.12 Phone layout (375 px)
- Dialog is a bottom sheet as today. The clock ("1:04:12") is at the same size as "03:42" and fits with room to spare.
- Buttons in the writing-out step stack full width: **Keep working** on top (primary), **Open note** under it. Each ≥ 44 px.
- Job strip: title and chip on one line (title truncates with an ellipsis, full title in the accessible name), bar full width, the line can wrap to two lines, buttons on one row. No sideways scroll.
- The note's status line wraps to two lines if needed; [Stop] / [Continue] stay on the right of the first line.
- Tablet and laptop: dialog centred ≤ 560 px, buttons side by side as in 3.4; status line on one line.

### 6.13 Accessibility
- **One polite live region** per place (dialog, note status line, job strip) announces **part changes and state changes only**: "Part 3 of 8 written out", "Waiting for free listening time, about 4 minutes", "Writing the summary", "Your note is ready". The minute-by-minute time hint updates the text but isn't re-announced.
- The recording clock stays `aria-live="off"`; part boundaries while recording are never announced. Announced: "Recording started", "Paused", "5 minutes of recording left", "Recording stopped, 1 hour 12 minutes".
- Each progress bar: `role="progressbar"` with `aria-valuetext` "3 of 8 parts" (or "35% prepared").
- Confirm dialogs (throw away, stop uploading, stop writing out) trap focus, start on the safe choice, close with Esc (= the safe choice) and return focus to the button that opened them.
- The read-only note says so to screen readers: the editor has `aria-readonly="true"` and the hint is linked with `aria-describedby`.
- Header pill, Continue and Stop all have full names ("Continue writing out Lecture 5", "Stop writing out Lecture 5").

## 7. Not in v1
- Recordings over 2 hours.
- More than one long recording at a time.
- Writing out with every StudyNest tab closed (a page must be open to drive it; the daily cron only cleans up).
- Editing the note while a long recording is being written out.
- Long M4A, WebM, OGG or FLAC files on phones.
- A summary after the student stops a long recording, or restarting a stopped one.
- Speaker labels ("Lecturer", "Student").
- Keeping the audio or playing it back from the note.
- Live transcription while recording.
- Adding a recording to an existing note.
