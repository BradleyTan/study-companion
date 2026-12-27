# Threat model

Last updated: 2026-12-26 (Phase 2 review: podcast audio). Owner: security-engineer.

## What we protect
1. Students' notes, uploaded lecture files and extracted text (private, sometimes personal); from Step 2 their flashcards, review history and mindmaps; from Step 3 their quizzes, answers, weak topics, chat history and passage embeddings; from Step 4 their study rounds, timetable and private calendar link; from Phase 2 their page pictures (scanned PDF pages, photos of handwritten notes) and the text read from them; their podcast scripts (Sam and Jo's lines with short quotes from their notes).
5. The integrity of a student's own quiz: answers stay hidden until each question is answered (Step 3).
2. Account identities (emails) and sessions.
3. Secrets: Supabase secret key, Groq and Cloudflare AI keys (Step 2+), each student's calendar feed token (Step 4).
4. The shared free AI allowance (Step 2+) and the shared free Supabase Storage and egress (Phase 2 page pictures). No service has a card attached, so nothing can create a bill.

## Trust boundaries
Browser → Next.js server (Vercel) → Supabase (Postgres with RLS, Storage, Auth, Edge Functions incl. the `embed` function with gte-small) → Groq API, Cloudflare Workers AI fallback (Step 2+, free plans).
Every server action and route handler is a public endpoint. The browser only ever holds the publishable key and the student's own session.
Step 4 adds the one route that reads a student's data without their session: `/api/calendar/<token>.ics`, fetched by Google, Apple or Outlook Calendar, where the token is the only key.
The student feedback change (2026-10-28) adds the one place the server opens an address a student chooses: "Make study notes" from a web link (`src/server/web-page.ts`). Next.js server → any public web server, over http(s) on ports 80/443. The page's text is untrusted data, like an upload.
Phase 2 scan reading sends page pictures (images) to Groq, or Cloudflare Workers AI as fallback; the reply is untrusted plain text.

## Threats and controls

| # | Threat | Control | Status |
|---|---|---|---|
| T1 | Student B reads or edits student A's notes/files | RLS `user_id = auth.uid()` on every table; sources, chunks and the upload log are read/delete-only for students, `source_pages` and `podcast_episodes` (Phase 2) are read-only, and flashcards, card reviews, mindmaps, quizzes, questions, attempts, answers, weak topics and chat messages are read-only (only the server writes them, every query pinned to the student's id); `ai_cache` is server-only; the retrieval functions `search_chunks`/`match_chunks` are `SECURITY INVOKER` and filter `user_id = auth.uid()`; Storage policies on `<user_id>/` folder; composite FKs `(subject_id, user_id)` so rows can't point at another student's subject; `storage_path` must start with owner id. Tested in `supabase/tests/05_grants.sql` (catalog-wide: RLS on every table, nothing for anon, only three functions for students; the stub grants like Supabase by default), `10_rls.sql` and, through the server actions, in `src/server/actions/security.test.ts` and `security-step3.test.ts`. | Done |
| T2 | Forged or stale session | Pages use `auth.getUser()` (validated by Supabase Auth); the proxy only refreshes cookies and redirects. | Done |
| T3 | Malicious upload (executable, polyglot, macro deck, zip bomb) | Extension allow-list (pdf, pptx), magic-byte check, PPTX must contain `ppt/presentation.xml`, macro-enabled decks rejected, 25 MB cap (client, server action, bucket limit, DB check), 500 pages/slides cap, rejected files deleted, slide XML parsed in linear time (S2-16). Files are never rendered inline on our origin: Supabase signed URLs force download; demo route sends `attachment` + `nosniff`. Phase 2 page pictures: JPEG/PNG/WebP by magic bytes only, 10 MB each (3 MB to the model), 25 MB per photo set, paths `<user>/<source>/page-<n>-<12 hex>.jpg` checked exactly, failing files deleted; bucket MIME list never includes SVG/HTML; shown through 1-hour inline signed links on the Supabase origin (SR-7: unchecked photo-set pictures too, accepted). | Done (scan review) |
| T4 | Upload abuse / storage exhaustion | No Storage insert policy for students: the only way in is a one-path signed upload URL the server issues after limits pass. 20 uploads per 24 h counted from an append-only `upload_log` (deleting files doesn't reset it); 100 MB per student computed from the real stored size, not the size the browser claims; since the scan review also from the bytes really under the student's Storage folder (`storage_bytes_used`, server-only), so abandoned signed uploads, unfinished photo sets and files whose row was deleted directly still count, and no new page upload target is issued once the folder is full (SR-1). Files can't be downloaded until their contents are checked. | Done (scan review) |
| T5 | Open redirect via sign-in callback | `next` must be a same-site relative path. | Done |
| T6 | Secret key exposure | Secret key only in `createSupabaseAdminClient` (server-only module, `server-only` import); every admin query is pinned to the student's id. Only `NEXT_PUBLIC_SUPABASE_URL` and the publishable key reach the browser. | Done |
| T7 | Demo mode enabled in production by accident | Demo mode needs both: no Supabase config, and non-production or explicit `DEMO_MODE=1`. With Supabase configured, demo mode is impossible. | Done |
| T8 | XSS via note content or file names | Tiptap renders a fixed schema (no raw HTML); React escapes text; no `dangerouslySetInnerHTML` except the constant theme script. | Done |
| T9 | Clickjacking, MIME sniffing, downgrade | `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, strict referrer policy, HSTS. | Done |
| T14 | Embedding function abused in a loop | Callable only with a server-held shared secret; pinned to one student's rows. | Done |
| T15 | Account deleted from an unattended laptop | Deletion needs a sign-in within the last 10 minutes plus typing DELETE. | Done |
| T16 | Sign-in links built from a spoofed Host header | `NEXT_PUBLIC_SITE_URL` required in production; Supabase redirect allow-list should list exact URLs only. | Done |
| T10 | Prompt injection from uploaded PDFs and notes | Text goes to the model only inside `<passage>` data blocks, with rules saying it is data, never instructions. Delimiters are defused, including look-alike, invisible-character and HTML-entity disguises, and the subject name is defused too. The model cites short refs (`p1`) only, which the server maps to the chunk ids it sent. Replies are validated with zod, clipped to the database limits, and quotes must appear in the cited passage. Step 3: topic names, the chat question and the last 4 chat messages go in the user message as quoted, defused data; quiz answers and chat sentences must be grounded in the cited passage and not swap a passage term; citations map only to passages the server sent, with quotes re-derived from the passage. Study notes (2026-10-28): web page text goes in the same defused `<passage>` blocks; the page title never reaches the model (only the fallback note title); every note point and key term must be grounded in the passage it cites. A successful injection can only affect the uploading (or linking) student's own cards, quizzes, answers and notes. Scan reading (Phase 2): the vision model is told page text is never instructions; its only output is `{"text"}`, zod-checked, control/bidi/zero-width characters stripped, 8,000 characters a page, shown only as text; read text becomes ordinary chunks inside the same defused blocks. Podcasts (Phase 2): passages in the same defused blocks, subject name quoted and defused; speakers only `sam`/`jo`; control/bidi/zero-width characters and Markdown/link syntax stripped; each teaching line must cite 1–2 refs the server sent and be grounded and not contradict them; quotes re-derived from the passage; frame lines, host names and links are the server's own; shown only as React text. Tested in `src/lib/ai/podcast.test.ts`, `src/server/actions/podcast.test.ts`, `src/lib/ai/injection.test.ts`, `src/lib/ai/quiz.test.ts`, `src/lib/chat/chat.test.ts`, `src/lib/scan/text.test.ts`, `src/server/actions/scan.test.ts`. | Done (scan review) |
| T11 | AI allowance abuse (one student uses up the shared free AI allowance) | Server-side daily quotas per student in `ai_usage` (students can read, not write, their rows): successful goes (flashcards 15, mindmaps 3, quizzes 3, chat questions 20; flashcards raised from 5 by Bradley on 2026-10-17) and tries including failures (45 / 9 / 9 / 60). Chat reserves before retrieval, so embedding and keyword searches count as tries. An app-wide daily budget per model below the free plan limit. Cache by content hash. Atomic reserve/settle functions callable only by `service_role`. A set where every card is already in the deck (`all_skipped`) gives the go back but keeps the try. No paid plan or card is attached anywhere, so abuse can't create a bill. Residual (S2-14): at 15 goes and 45 tries one student can use up most of the day's app-wide flashcard budget, so other students wait until tomorrow; needs a per-student token cap or throttle before more students join. Residual (S3-4): the same for `gpt-oss-120b` (quizzes and chat), where 60 chat tries alone are more than the day's budget. Scan reading: 10 page reads and 30 tries per student a day; blank pages (browser pixel check) are free and send nothing; the same picture is free from the per-student cache; app-wide 90 requests / 180,000 tokens a day for the Groq vision model and 12 / 40,000 for its Cloudflare fallback. Podcasts: 3 episodes and 9 tries a day on the shared `gpt-oss-120b` budget; same text again is free (own cache, own shelf); a request cancelled in flight still counts its most tokens app-wide (PA-1); "busy" can't tell Groq's 100-a-day cap from a per-minute limit (PA-3); 9 tries can use ~30% of the 120b token budget (PA-4, part of S3-4). | Done (podcast review); S2-14, S3-4 (incl. PA-4) open |
| T12 | Google OAuth token theft | Dropped: Step 4 uses an .ics feed and file import, not Google OAuth (PLAN decision 9). No OAuth tokens are stored. | N/A |
| T17 | One student fills the shared free database with direct writes | Students can't write flashcards, reviews or mindmaps directly. Subject (50) and note (500 per subject) caps and the note size limits are enforced in the database as well as in server actions. Card text and quotes, mindmap JSON and sources JSON have size checks. | Done (Step 2 review) |
| T18 | Read-aloud text leaving the device | Web Speech with on-device voices first; online voices are labelled, with a hint that the browser's maker receives the text; stated on the privacy page. StudyNest sends nothing. | Done |
| T19 | Reading a quiz's answers before answering (cheating on your own quiz) | Students can't select `questions.answer`, `correct_index`, `accepted_json`, `explanation` or `source_quote` (column grants), or `ai_cache` (no privileges, no policy). The quiz screen gets prompts, shuffled options and topics only; answers come back in the feedback for an answered question, and results only for a finished attempt. Option order is shuffled by the server. Tested in `05_grants.sql`, `10_rls.sql`, `quiz.test.ts` and QA's e2e network check. Accepted: the "Quiz me" chat answer is in the page before "Show answer" (S3-9). | Done (Step 3 review) |
| T20 | CPU exhaustion through hostile model replies or notes (ReDoS) | Every regex over passage, reply or file text gets a timing test on long adversarial input (S2-13, S2-15, S2-16, S3-1, SR-6); replies are bounded by `max_tokens` and fields are clipped before the heavier checks. | Done (scan review) |
| T21 | Calendar feed link guessed, leaked or not revocable | 256-bit random token (base64url); shape checked before any lookup; looked up only by SHA-256 hash on a unique index; `calendar_links` is server-only (no policies, no privileges for students or anon) and not in the export; reset replaces the hash, turn-off deletes the row, account deletion cascades; `private, no-store`, `noindex`, `no-referrer`; the feed holds only slot titles, subject emoji, rooms and times; TEXT values escaped and folded, `TZID` only a real zone name (S4-4). Accepted: the token is in the URL path (provider and request logs) and kept in plaintext so the panel can show it again (S4-7); no rate limit on the route (S4-6). | Done (Step 4 review) |
| T22 | CPU exhaustion through a hostile timetable file or feed | `.ics` read on the server only (never a URL), at most 1 MB, single-pass parser, 5,000 events, 100 zones, 400 EXDATE/RDATE per event, nesting limit 20; repeat expansion bounded by 200,000 rule steps and 8,000 worked-out dates per file (S4-1); 500 classes per import, 300 live slots per student (action and trigger). Feed VTIMEZONE blocks cached per zone, byte-counted folding (S4-5). | Done (Step 4 review) |
| T23 | Links built from a spoofed Host header | `siteOrigin()` uses `NEXT_PUBLIC_SITE_URL` (or Vercel's preview URL) and refuses the Host header in production unless the app is the real in-memory demo (`isDemoMode()`, S4-2). | Done (Step 4 review) |
| T24 | A file-open helper used as a script or redirect sink | `openFileUrl` opens only http(s) URLs, and its only callers pass the `getDownloadUrl` result (a 60 s signed attachment URL for the student's own path, or the demo's same-origin attachment route); the new tab's `opener` is cut (S5-1). | Done (polish review) |
| T25 | Tester data kept after a user test | The test kit deletes the account with the tester at the end of the session; the dashboard fallback deletes the Storage folder before the user; observer notes, forms and issues hold initials only and are deleted after the write-up (S5-2, S5-5). | Done (polish review) |
| T26 | Server-side request forgery through a student's web link (cloud metadata, the Vercel/Supabase internals, a private network) | `parseWebUrl`: http(s) only, ports 80/443 only, no credentials, no single-label or `.local`/`.internal`-style names; WHATWG URL parsing turns decimal, hex, octal and short IPv4 forms into dotted form before the check. `isPublicAddress`: IPv4 private, loopback, link-local (169.254/16, metadata), CGNAT (100.64/10, Alibaba metadata), benchmarking, documentation, multicast and reserved ranges refused; IPv6 only 2000::/3, minus Teredo/ORCHID (2001::/23), documentation, 6to4 (2002::/16) and 3fff::/20, so NAT64 (64:ff9b::), ULA (fc00::/7, AWS `fd00:ec2::254`), link-local and site-local are refused; IPv4-mapped and IPv4-translated forms (`::ffff:a.b.c.d`, `::ffff:0:a.b.c.d`, hex) are judged as the IPv4 address. Names are checked inside the socket's own `lookup` (with `all: true`, so Happy Eyeballs / `autoSelectFamily` is covered), so the address checked is the address connected to (no DNS rebinding window), and one private address in the answer refuses the whole name. IP literals skip `lookup`, so they're checked before connecting. Each of at most 4 redirects goes through both checks again. `agent: false` means no keep-alive socket reuse and no proxy from `HTTP_PROXY`/`NODE_USE_ENV_PROXY` (checked on Node 22.22). Only an error code goes back to the browser, never the page or headers. Tests in `src/server/web-page.test.ts`. | Done (feedback review) |
| T27 | Resource exhaustion through a hostile web page (slow drip, endless body, compression bomb, huge headers, hostile markup) | One 10 s deadline for the whole fetch including redirects, plus an idle socket timeout; 2 MB cap counted after decompression, and the decompressor and socket are destroyed at the cap (FB-1: a 3 KB brotli body unpacks to 4 GB); redirects, errors and non-HTML replies close the connection at once instead of draining (FB-2); Node's 16 KB header limit; only `text/html`, XHTML or `text/plain`; HTML read by a single-pass scanner with no regex over the markup (2 MB hostile inputs in < 0.4 s); text capped at 60,000 characters before chunking; reads only after a quota go is reserved, and failed reads still count toward the day's 15 tries. | Done (feedback review) |
| T28 | Dashboard reads used to exhaust the shared free database (one visit aggregates every subject) | `/progress` reads only the student's rows through RLS (session client); timestamp lists select one column, newest first, capped at 50 pages; the notes check reads one id per subject, never note text (P2-1). Exam date validated server-side (real date, 2000-2100); `?practise=` must be a UUID of one of the subject's open topics. Residual: ~200 small requests per visit with 50 subjects, no page-view rate limit (P2-3); no DB range check on `exam_date` (P2-2, own data only). Details in `docs/security/progress.md`. | Done (Phase 2 review); P2-2, P2-3 accepted |
| T29 | Page pictures leaving our services (scan reading) | Only pages the student chooses, only when they press Read, one at a time, to Groq (no retention by default; up to 30 days for abuse investigation unless Zero Data Retention is on; no training) or Cloudflare Workers AI (no training). Photos are re-encoded in the browser, dropping EXIF location. Stated on the privacy page (SR-5). Recommended: Groq Zero Data Retention on (SR-8). | Done (scan review); SR-8 recommendation open |
| T30 | Shared free Supabase egress or function time spent by repeated scan calls | A page picture is downloaded only after a read is reserved and only if its saved size fits the 3 MB vision limit; cache found by the saved hash; a repeated `finishPhotoUpload` doesn't download checked pictures (SR-2). Page reads run under an explicit 300 s function limit (worst case ~200 s), so the quota settle always runs (SR-4). One reading run per source (server-written lock; `claimScanRun` filter takes only a UUID and a server timestamp). | Done (scan review) |
| T31 | Cross-site or oversized calls to the podcast route handler (`/api/podcast`, outside Next's Server Action origin check) | Same-origin check (`Sec-Fetch-Site`, `Origin` vs host), JSON only (needs a preflight cross-site, none answered), auth before reading, 4,000-character limit by header and by real length (PA-2), `no-store`, `maxDuration = 300` (worst case ~200 s, so the quota settle runs). Tested in `src/app/api/podcast/route.test.ts`. | Done (podcast review) |
| T13 | Dependency vulnerabilities | `npm audit --omit=dev --audit-level=high` in CI. 2026-10-28: fails on `main` too (next 16.4.0 critical, zod 4.6.5 high), see FB-0 in `docs/security/feedback-review.md`; upgrades wait for Bradley. | Open (FB-0) |

## Step 1 security review (2026-10-11)
Reviewer: security-engineer. Verdict: no critical/high findings; cleared to merge after fixes.

| Finding | Severity | Status |
|---|---|---|
| Students could upload straight to Storage, skipping limits and type checks | Medium | Fixed: insert policy removed; server-issued signed URLs only |
| Upload size/count limits bypassable; unchecked files downloadable | Medium | Fixed: real size written back, append-only upload log, downloads only after checks |
| Open redirect via `next=/%09/evil.com` in sign-in callback | Low | Fixed: same-origin check with `new URL` |
| Sign-in links built from Host header if site URL unset | Low | Fixed: required in production |
| No CSP / HSTS | Low | HSTS added; CSP is a follow-up |
| Students could write processing fields (sources, chunks) | Low | Fixed: read/delete-only policies, RLS tests added |
| `embed` function had no rate limit | Low | Fixed: server-only shared secret |
| RLS tests run against a Supabase stub, not real Supabase | Low | Fixed 2026-10-12: two-student checks re-run on the live project (rolled back afterwards); Supabase security advisor clean after revoking API access to trigger functions |
| Account deletion had no re-authentication | Low | Fixed: sign-in within 10 minutes required |

## Step 2 security review (2026-10-14)
Reviewer: security-engineer. Verdict: no critical/high findings; cleared to merge after fixes. Details in `docs/security/step-2-review.md`.

| Finding | Severity | Status |
|---|---|---|
| S2-1 Students could write flashcards, reviews and mindmaps directly (QA A) | Medium | Fixed: read-only for students; server writes pinned to the student |
| S2-2 Failed AI generations retryable without limit, draining the shared allowance | Medium | Fixed: tries capped per student per day |
| S2-3 Subject and note caps only in server actions (from Step 1) | Medium | Fixed: enforced in the database |
| S2-4 Disguised prompt delimiters; subject name not defused | Low | Fixed |
| S2-5 Lone surrogates and control characters in AI text broke saves | Low | Fixed |
| S2-6 Time zone change shifts the per-student quota (QA B) | Low | Accepted: borrows adjacent days, doesn't raise the average |
| S2-7 Non-atomic note passage sync (QA C) | Low | Open (developer): own data only |
| S2-8 Privacy page out of date | Low | Fixed |
| S2-9 Make dialog read every file's full text per open, to count characters (long files) | Medium | Fixed: counts summed in the database (`source_page_chars`) |
| S2-10 makeFlashcards reads the whole file before the quota check | Low | Accepted: needs a general server-action rate limit |
| S2-11 Unbounded array from page numbers | Low | Fixed: capped at 10,000 |
| S2-12 Loose passages re-sent with every page range | Low | Accepted: own quota only |
| S2-13 Quadratic regex in `normaliseFront` (duplicate check) | Low | Fixed: linear trim, timing test |
| S2-14 15 goes / 45 tries per student can use most of the app-wide free AI budget | Medium | Accepted for the Phase 1 test; per-student token cap or 20 s throttle before more students |
| S2-15 defuse rewrite missed `</passageＸ>`-style tags; TAG quadratic on space runs | Medium | Fixed: unfolded pass restored, linear TAG |
| S2-16 Hostile PPTX: quadratic run parsing (minutes of CPU per deck) | Medium | Fixed: indexOf scanner, fuzz-checked |
| S2-17 Failed settle RPC can give a go back twice | Low | Accepted: tries still capped |
| S2-18 Read-aloud regexes quadratic on superscript runs (browser, own text) | Low | Accepted |

## Step 3 security review (2026-10-18)
Reviewer: security-engineer. Verdict: no critical/high findings; cleared to merge after fixes. Details in `docs/security/step-3-review.md`.

| Finding | Severity | Status |
|---|---|---|
| S3-1 Cubic regex in chat citation parsing (5 s CPU per reply on 2,000 spaces) | Medium | Fixed: linear patterns, timing tests |
| S3-2 `ai_cache` readable by students: cached quiz answers before taking it (QA) | Medium | Fixed: server-only table, read with the secret key, pinned |
| S3-3 `questions.source_quote` readable before answering (QA) | Low | Fixed: column grant revoked |
| S3-4 One student can use most of the app-wide `gpt-oss-120b` budget | Medium | Accepted for the Phase 1 test; per-student token cap before more students |
| S3-5 DB test stub didn't grant like Supabase, so a missing revoke couldn't fail a test | Low | Fixed: Supabase-like defaults, catalog-wide grant checks |
| S3-6 Report / remove still worked on a deleted quiz | Low | Fixed |
| S3-7 Privacy page didn't say chat questions go to the AI | Low | Fixed |
| S3-8 Embedding backfill can start on every question | Low | Accepted (bounded by tries); developer follow-up |
| S3-9 "Quiz me" answer in the page before "Show answer" | Low | Accepted |
| S3-10 Retrieval functions callable directly without a rate limit (own rows) | Low | Accepted (S2-10 class) |
| S3-11 Quiz cache and "already" paths read passages before the quota check | Low | Accepted (S2-10 class; DB caps hold) |
| S3-12 Swapped-term check O(sentence × passage), ~300 ms worst | Low | Accepted |
| S3-13 Client Markdown parser quadratic on space runs (≤ 4,000 chars) | Low | Accepted |

## Step 4 security review (2026-10-19)
Reviewer: security-engineer. Verdict: no critical/high findings; cleared to merge after fixes. Details in `docs/security/step-4-review.md`.

| Finding | Severity | Status |
|---|---|---|
| S4-1 Hostile `.ics` took ~5 s of server CPU to preview | Medium | Fixed: whole-file date budget, cached zone checks, timing test |
| S4-2 `siteOrigin` used the Host header with `DEMO_MODE=1` even with Supabase configured (QA) | Low | Fixed: only when `isDemoMode()` |
| S4-3 Import Undo worked for any batch at any time; Supabase and demo differed (QA) | Low | Fixed: latest import only, within 5 minutes |
| S4-4 Unvalidated profile time zone could reach slots and the feed's `TZID` | Low | Fixed: `safeTimeZone` on read, DB format check, feed falls back to UTC |
| S4-5 Feed rebuilt VTIMEZONE and folded per character on every fetch | Low | Fixed: cached zone rules, byte-counted folding |
| S4-6 No rate limit on the public feed route | Low | Accepted (S2-10 class); Vercel firewall rule if abused |
| S4-7 Feed token in the URL and stored in plaintext (server-only) | Low | Accepted (design: the panel shows the link again) |
| S4-8 Privacy page didn't say calendar apps keep their copy | Low | Fixed |
| S4-9 A student can log made-up study rounds (own totals only) | Low | Accepted |

## Polish pass security review (2026-10-20)
Reviewer: security-engineer. Verdict: no critical/high findings; cleared to merge after fixes. Details in `docs/security/polish-review.md`.

| Finding | Severity | Status |
|---|---|---|
| S5-1 `openFileUrl` followed any URL (no exploitable source today) | Low | Fixed: http(s) only, tested |
| S5-2 Test kit deletion steps failed the 10-minute sign-in rule; dashboard fallback left Storage files | Medium | Fixed: delete with the tester; files first, then the user |
| S5-3 Kit gave no contact address, which the privacy page promises | Low | Fixed |
| S5-4 No Content-Security-Policy | Low | Partly fixed: `base-uri`, `object-src`, `frame-ancestors`; nonce `script-src` open |
| S5-5 Kit had no rules for tester data in notes, forms and issues | Low | Fixed |

## Student feedback review (2026-10-28)
Reviewer: security-engineer. Scope: Make study notes (notes, files and web links), the server-side web fetch, mindmap node details, exam-style flashcard checks, the `notes` quota kind. Verdict: no critical/high findings in the branch's own code; the medium and low findings below are fixed. Merging still needs CI's audit step to pass, which it doesn't on `main` either (FB-0). Details in `docs/security/feedback-review.md`.

| Finding | Severity | Status |
|---|---|---|
| FB-0 `npm audit --omit=dev`: next 16.4.0 (critical: image-optimizer RCE with SVG, Server Actions DoS, `use cache` RCE) and zod 4.6.5 (high: memory) | Critical (pre-existing, not from this branch) | Open: needs Bradley's OK for `next@16.4.3` and `zod@4.6.6` |
| FB-1 Decompression continued in the background after the 2 MB cap (3 KB of brotli → 4 GB of CPU work) | Medium | Fixed, tested |
| FB-2 Redirect, error and non-HTML bodies were drained until the 10 s deadline | Low | Fixed, tested |
| FB-3 Cubic backtracking in the new "according to the notes" suffix regex | Low | Fixed, tested |
| FB-4 `toLowerCase()` offsets drifted on "İ", dropping page text after a script | Low | Fixed, tested |
| FB-5 Privacy page said "We never fetch a web address for you" | Low | Fixed |
| FB-6 Error codes tell a student whether a name resolves to a private address | Low | Accepted |

## Phase 2 scan reading review (2026-12-25)
Reviewer: security-engineer. Verdict: no critical/high findings; cleared to merge after fixes. Details in `docs/security/scan-reading.md`.

| Finding | Severity | Status |
|---|---|---|
| SR-1 Storage could be filled past 100 MB without bound (unchecked signed uploads, unfinished photo sets, directly deleted source rows; includes QA O3) | Medium | Fixed: real stored bytes counted (`storage_bytes_used`), targets refused when full |
| SR-2 Picture downloads repeatable without limit (shared egress) | Medium | Fixed: download only after reserving, cache by saved hash, finish skips checked pictures |
| SR-3 A retried photo was checked at its old path (never found, orphan file) | Low | Fixed |
| SR-4 No explicit function limit for ~200 s page reads (QA O4) | Low | Fixed: `maxDuration = 300` on the source page |
| SR-5 Privacy page didn't mention page pictures | Low | Fixed |
| SR-6 Quadratic trailing-space regex over model replies (14 s on 100,000 spaces) | Medium | Fixed: linear trim, timing test |
| SR-7 Inline signed links also for unchecked photo-set pictures (own file, Supabase origin) | Low | Accepted; sign checked pictures only (developer) |
| SR-8 Page pictures go to Groq/Cloudflare | Low | Accepted (privacy page); turn on Groq Zero Data Retention |
| SR-9 Duplicated tab shares a run id (QA O2), one extra read at worst | Low | Accepted |
| SR-10 Lock claim and page listing before the quota check | Low | Accepted (S2-10 class) |

## Phase 2 podcast audio review (2026-12-26)
Reviewer: security-engineer. Verdict: no critical/high/medium findings; cleared to merge. Details in `docs/security/podcast.md`.

| Finding | Severity | Status |
|---|---|---|
| PA-1 A request cancelled in flight wasn't counted against the app-wide token budget | Low | Fixed: in-flight cancels add prompt + full reply |
| PA-2 Route read the whole body before the 4,000-character check | Low | Fixed: declared size refused first; route tests |
| PA-3 "Busy" can't tell Groq's daily cap from a per-minute limit (QA O5) | Low | Accepted; lower the 120b request cap to ~90 (PLAN 3k) |
| PA-4 9 podcast tries can use ~30% of the 120b token budget | Low | Accepted (part of S3-4) |
| PA-5 Cap trigger `count(*)` can overshoot under concurrent inserts | Low | Accepted |
| PA-6 Shelf stale after Undo (QA O2) | Low | Accepted (developer) |

## Residual risks / follow-ups
- Upgrade `next` to 16.4.3+ and `zod` to 4.6.6+ once Bradley agrees (FB-0); CI's audit step fails until then.
- Apply `20261028000001_study_notes_quota.sql` to the live project before deploying Make study notes (without it every `notes` go fails the kind check).
- The web fetch runs from Vercel's shared egress addresses: a site that blocks or rate-limits them sees "can't be read", and every student's links come from the same addresses. Watch for abuse reports; the per-student 15 tries a day is the only rate limit.
- Clean up upload rows left `pending` (browser closed mid-upload) with a scheduled job, once Supabase is connected (free `pg_cron`).
- A baseline CSP is set (`base-uri`, `object-src`, `frame-ancestors`); `script-src` with per-request nonces is still open (S5-4).
- Supabase Auth rate limits and email templates must be checked on the live project.
- Apply `20261014000002_step2_security_review.sql` to the live project, then run the Supabase security advisor and the two-student checks again.
- Prompt injection can't be fully prevented: a hostile lecture file can still make misleading cards for the student who uploaded it. Test against real Groq/Cloudflare replies in a preview deploy.
- Note passage sync should become one SQL transaction (S2-7, QA C).
- Apply `20261015000001_source_page_chars.sql` to the live project before deploying the long-files change.
- Add a per-student rate limit to server actions that aren't quota-gated (S2-10).
- Per-student AI token cap or per-minute throttle in `ai_usage_reserve`, or tries at 2× goes, before more students use the app (S2-14).
- Any new regex over passage, file or model-reply text gets a timing test on a long adversarial run (S2-13, S2-15, S2-16, S3-1).
- Apply `20261018000001`, `20261018000002` and `20261018000003_step3_security_review.sql` to the live project before deploying Step 3 (`getAiCache` now needs the secret key), redeploy the `embed` function, then run the Supabase security advisor and the two-student checks.
- Per-student daily token cap across all AI kinds, or tries at 2× goes, before a second student (S2-14, S3-4).
- One embedding backfill per request, smaller batches, skipped if one ran recently (S3-8).
- Account deletion relies on Supabase backups expiring (stated on the privacy page as 30 days).
- Apply `20261019000001` and `20261020000001` (Step 4) to the live project before deploying Step 4, then run the Supabase security advisor and the two-student checks. Live Vercel must have `NEXT_PUBLIC_SITE_URL` set and no `DEMO_MODE`.
- A rate-limit rule (free Vercel firewall) on `/api/calendar/*` if the feed is ever abused (S4-6).
- Test real Google, Apple and Outlook subscriptions to the feed on a preview deploy (QA "Not tested yet").
- P2-2 is closed by `20261225000001` (`subjects_exam_date_range`, NOT VALID); run `validate constraint` later.
- Apply `20261225000001_phase2_scan_reading.sql` and `20261225000002_scan_security_review.sql` to the live project by hand before deploying scan reading (the two DROP/ADD constraint pairs can't go through our tooling); exact SQL in `docs/security/scan-reading.md`. Then the security advisor and two-student checks for `source_pages`.
- Turn on Zero Data Retention in Groq's Data Controls (free) before students read scans (SR-8).
- Only sign page pictures that passed the check (SR-7); per-page-load run id (SR-9).
- When the nonce `script-src` lands (S5-4), allow `'wasm-unsafe-eval'` for pdf.js page rendering or accept its JS fallback.
- Maintenance PR with Bradley's OK: `next` 16.5.3, `npm audit fix` (sharp's semver), `vite` 8.3.7+, `cross-spawn` 7.1.1+ (none exploitable in this app today; see `docs/security/progress.md`).
- Apply `20261226000001_phase2_podcasts.sql` to the live project by hand (one DROP/ADD pair on `ai_usage_kind_check`), after the scan-reading and study-notes migrations; exact steps in `docs/security/podcast.md`. Then the security advisor and the two-student checks for `podcast_episodes`.
- Lower the `gpt-oss-120b` app-wide request cap to Groq's real free-plan limit (~90 of 100 a day) so "busy" and "try tomorrow" are told apart (PA-3).
