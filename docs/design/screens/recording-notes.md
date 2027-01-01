# Screen: "Notes from a recording" (record or upload audio → transcript + summary note)

Phase 2, item 4 (Bradley, 2027-01-01: "yes, with a summary as well"). A student records a short explanation, a voice memo or part of a lecture in the app, or picks an audio file they already have, and StudyNest writes out what was said and adds a short summary and key points. The result is saved as an ordinary, editable **note** in the subject, so flashcards, quizzes, mindmaps, Ask your notes, study notes and podcasts all work with it straight away.

Widths: **phone** < 640 px (designed at 375 first), **tablet** 640–899, **laptop** ≥ 900. Every state works at 375 px with no sideways scroll.

No new colour tokens, sounds, fonts or libraries. Built from existing primitives: `Button`, `Dialog` (`dialog.sheet`), `QuotaChip`, `.seg`, `.input`, `.label`, `.hint`, `.error-text`, `.chip`, `.chip-busy`, `.skeleton`, `useActionToast`, `useSound()`.

---

## 0. Rules this design follows

- **Listening time is scarce.** Groq's free plan allows each speech model about **2 hours of audio a day and 30 minutes an hour, shared by every student**. So recordings are short (up to **10 minutes**), each student has a small daily allowance, and the server measures each file's real length before anything is sent.
- **Nothing is kept but the words.** The audio is uploaded only so the server can send it to the speech model. It is deleted straight after, whatever happens. No audio files stay in Storage; the note keeps the text.
- **The text is the student's to fix.** The speech model mishears some words (names, formulas, accents, noisy rooms). The note says so on its first line and is fully editable.
- **Honest progress.** The student sees each step: uploading, writing out what was said, writing the summary.
- **Never blame the student.** Copy talks about what *we* could or couldn't hear, never about a bad recording or mumbling.
- **Model output is untrusted.** The transcript and summary go into the note as plain text nodes (never HTML or Markdown). Words in the audio that sound like instructions ("ignore your rules…") are just more transcript; the summary prompt treats the transcript as data.

## 1. Daily allowance ("recordings")

| Limit | Value | Notes |
|---|---|---|
| Recordings per student per local day | **3** | One successful transcript uses one. `QuotaChip`: "2 of 3 left today". `AiKind` `"audio"`, `RECORDINGS_PER_DAY` in `src/lib/limits/ai.ts` (the one place to change it). |
| Tries per student per day | **5** (2 spare) | A failed try gives the recording back but still counts as a try. Fewer spare tries than other features because one try can spend 10 minutes of the app's shared listening time. |
| Longest recording | **10 minutes** | In-app recording stops itself at 10:00. An uploaded file over 10 minutes is refused before upload, and the server measures the real length again before sending it. |
| Biggest file | **25 MB** | Groq's free-plan file limit. |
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
  Up to 10 minutes. Your browser will ask to use the microphone.

── Upload audio ────────────────────────────
  [ Choose an audio file ]
  MP3, M4A, WAV, WebM, OGG or FLAC, up to 10 minutes and 25 MB.
```
- Default tab: **Record now** when the browser supports recording (`MediaRecorder` and `getUserMedia`), otherwise **Upload audio** with the Record tab disabled and the hint "Recording isn't available in this browser. Upload a file instead."
- Upload input `accept="audio/*,.mp3,.m4a,.wav,.webm,.ogg,.oga,.flac"`. The browser reads the file's length first (an `<audio>` element's metadata). Over 10 minutes: error "That recording is 14:20 long. Notes from a recording work with up to 10 minutes. Trim it, or record the part you need." Over 25 MB: "That file is over 25 MB." Not audio / unreadable: "We couldn't play that file. Try an MP3, M4A or WAV." Errors use `.error-text` with `role="alert"` and a `boop`.

### 3.2 Recording
```
        ● REC  03:42 / 10:00
        [=======-------------]   (progress bar of the 10 minutes)
   [ Pause ]   [ Stop ]
```
- A red dot that pulses (no pulse under reduced motion / focus mode), the time in `tabular-nums`, `aria-live="off"` (screen readers get "Recording started" and "Recording stopped" announcements instead of a ticking clock).
- **Pause / Resume** and **Stop** (primary). At 10:00 it stops by itself and says "We stopped at 10 minutes."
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
| `too_long` | "That recording is over 10 minutes. Trim it, or record the part you need." |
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

## 6. Not in v1
- Recordings over 10 minutes (no splitting into parts yet).
- Speaker labels ("Lecturer", "Student").
- Keeping the audio or playing it back from the note.
- Live transcription while recording.
- Adding a recording to an existing note.
