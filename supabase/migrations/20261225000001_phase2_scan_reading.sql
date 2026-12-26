-- Phase 2, item 2: reading scans and handwritten notes (docs/design/screens/scan-reading.md).
-- Same rules as Steps 3 and 4: user_id on every row, RLS on, students can only READ their page
-- rows; every write goes through a server action using the secret key pinned to the student's id.
--
-- Additive except for two CHECK constraints that have to be widened (sources.kind and
-- ai_usage.kind). Postgres can't widen a CHECK in place, so those two are DROP CONSTRAINT + ADD
-- CONSTRAINT on the same column, touching no data (the same pattern as
-- 20261028000001_study_notes_quota.sql). If the live project's tooling refuses DROP statements,
-- run those two pairs by hand in the SQL editor.

-- 1. A set of photos of handwritten notes is a source of kind 'photos' ------------------------
-- (replaces a CHECK constraint: see the note above)
alter table public.sources drop constraint if exists sources_kind_check;
alter table public.sources add constraint sources_kind_check check (kind in ('pdf', 'pptx', 'photos'));

-- One reading run per source at a time (scan-reading.md 4.4): the page asking for the next page
-- holds this lock and refreshes it with every page; a lock older than two minutes is free again.
-- sources stays server-written (students only read and delete), so a student can't forge it.
alter table public.sources
  add column scan_run_id uuid,
  add column scan_run_at timestamptz;

-- 2. Page reads have their own daily quota row ----------------------------------------------
-- (replaces a CHECK constraint: see the note above)
alter table public.ai_usage drop constraint if exists ai_usage_kind_check;
alter table public.ai_usage add constraint ai_usage_kind_check
  check (kind in ('flashcards', 'quiz', 'mindmap', 'chat', 'notes', 'scan'));

-- 3. source_pages: one row per page of a scanned PDF or photo set ----------------------------
-- The recognised text (plain text, at most 8,000 characters a page), whether the student fixed
-- it, and the page picture in Storage. Read pages also become ordinary chunks with page = N, so
-- flashcards, quizzes, chat, mindmaps and study notes use them like any lecture file.
create table public.source_pages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  source_id uuid not null,
  page integer not null check (page between 1 and 500),
  status text not null default 'waiting' check (status in ('waiting', 'read', 'blank', 'no_words')),
  text text not null default '' check (char_length(text) <= 8000),
  edited boolean not null default false,
  -- The page picture lives in the private "sources" bucket under the owner's folder for this source.
  image_path text check (image_path is null or (char_length(image_path) <= 300 and image_path like user_id::text || '/' || source_id::text || '/%')),
  image_bytes integer not null default 0 check (image_bytes between 0 and 10485760),
  image_hash text check (image_hash is null or image_hash ~ '^[0-9a-f]{64}$'),
  rotation smallint not null default 0 check (rotation in (0, 90, 180, 270)),
  read_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (source_id, user_id) references public.sources (id, user_id) on delete cascade,
  unique (source_id, page),
  unique (id, user_id),
  -- Only a read page has text.
  check (status = 'read' or text = '')
);
create index source_pages_user_idx on public.source_pages (user_id);

create trigger source_pages_updated before update on public.source_pages for each row execute function public.set_updated_at();

alter table public.source_pages enable row level security;
create policy "read own source pages" on public.source_pages for select to authenticated
  using (user_id = (select auth.uid()));
revoke insert, update, delete, truncate on public.source_pages from authenticated;
revoke all on public.source_pages from anon;

-- 4. Page pictures go in the existing private bucket ------------------------------------------
-- Photos are re-saved as JPEG in the browser (which drops location metadata); PNG and WebP are
-- accepted too. The server checks every picture's magic bytes and size before using it.
update storage.buckets
   set allowed_mime_types = array[
     'application/pdf',
     'application/vnd.openxmlformats-officedocument.presentationml.presentation',
     'image/jpeg', 'image/png', 'image/webp'
   ]
 where id = 'sources';

-- 5. Security follow-up P2-2 (progress dashboard review): exam dates within the range the
-- server's zod check allows. NOT VALID: existing rows aren't re-checked (the server never wrote
-- one outside it), every new insert or update is.
alter table public.subjects add constraint subjects_exam_date_range
  check (exam_date is null or exam_date between date '2000-01-01' and date '2100-12-31') not valid;
