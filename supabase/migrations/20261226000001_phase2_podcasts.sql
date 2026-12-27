-- Phase 2, item 3: podcast audio (docs/design/screens/podcast.md).
-- Same rules as Steps 3 and 4 and scan reading: user_id on every row, RLS on, students can only
-- READ their episodes; every write goes through the server (secret key, pinned to the student's
-- id). Only the script is stored: no audio files, no Storage objects (episodes play with the
-- device's own voices).
--
-- Additive except for one CHECK constraint that has to be widened (ai_usage.kind). Postgres can't
-- widen a CHECK in place, so it is DROP CONSTRAINT + ADD CONSTRAINT on the same column, touching
-- no data (the same pattern as 20261225000001_phase2_scan_reading.sql). If the live project's
-- tooling refuses DROP statements, run that pair by hand in the SQL editor.

-- 1. Podcast episodes have their own daily quota row ----------------------------------------
-- (replaces a CHECK constraint: see the note above)
alter table public.ai_usage drop constraint if exists ai_usage_kind_check;
alter table public.ai_usage add constraint ai_usage_kind_check
  check (kind in ('flashcards', 'quiz', 'mindmap', 'chat', 'notes', 'scan', 'podcast'));

-- 2. podcast_episodes ------------------------------------------------------------------------
-- The script is a JSON array of lines ({n, speaker, kind, text, cites}), at most 100 lines (four
-- of them the server's fixed intro/outro) of at most 400 characters each, checked by the server;
-- the database caps the whole array's size as a backstop. Citations hold the student's own chunk
-- ids and a short quote; they are not foreign keys, so deleting a note or file keeps the episode
-- (the screen shows "Source deleted" with the saved quote).
create table public.podcast_episodes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  subject_id uuid not null,
  title text not null check (char_length(title) between 1 and 80),          -- from the AI (≤ 60), renamed up to 80
  length text not null check (length in ('quick', 'standard')),
  lines_json jsonb not null check (jsonb_typeof(lines_json) = 'array' and jsonb_array_length(lines_json) between 1 and 100 and octet_length(lines_json::text) <= 200000),
  line_count smallint not null check (line_count between 1 and 100),
  word_count integer not null check (word_count between 0 and 20000),
  -- What it was made from: up to 5 notes/files, names copied at making time.
  sources_json jsonb not null default '[]' check (jsonb_typeof(sources_json) = 'array' and jsonb_array_length(sources_json) <= 5 and octet_length(sources_json::text) <= 8000),
  sampled boolean not null default false,
  input_hash text not null check (char_length(input_hash) <= 128),          -- cache key of the generation
  deleted_at timestamptz,                                                    -- soft delete (Undo)
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (subject_id, user_id) references public.subjects (id, user_id) on delete cascade,
  unique (id, user_id),
  check (line_count = jsonb_array_length(lines_json))
);
create index podcast_episodes_subject_idx on public.podcast_episodes (subject_id, created_at desc) where deleted_at is null;
create index podcast_episodes_hash_idx on public.podcast_episodes (user_id, subject_id, input_hash) where deleted_at is null;
create index podcast_episodes_user_idx on public.podcast_episodes (user_id);

create trigger podcast_episodes_updated before update on public.podcast_episodes for each row execute function public.set_updated_at();

-- 3. Row cap in the database too (the server checks first; this is the backstop) -------------
-- 50 episodes per subject, soft-deleted ones included (the server purges those after 10 minutes).
create or replace function public.enforce_podcast_cap() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (select count(*) from public.podcast_episodes where subject_id = new.subject_id and user_id = new.user_id) >= 50 then
    raise exception 'podcast limit reached' using errcode = 'check_violation';
  end if;
  return new;
end $$;
revoke execute on function public.enforce_podcast_cap() from public, anon, authenticated;
create trigger podcast_episodes_cap before insert on public.podcast_episodes for each row execute function public.enforce_podcast_cap();

-- 4. Row Level Security: read-only to students ------------------------------------------------
alter table public.podcast_episodes enable row level security;
create policy "read own podcast episodes" on public.podcast_episodes for select to authenticated
  using (user_id = (select auth.uid()));
revoke insert, update, delete, truncate on public.podcast_episodes from authenticated;
revoke all on public.podcast_episodes from anon;
