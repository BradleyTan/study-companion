-- Phase 2, item 4: notes from a recording (docs/design/screens/recording-notes.md).
-- A recording becomes an ordinary note (notes + chunks, existing RLS). Changes below: the quota kind,
-- the bucket's audio types, and (sections 3 and 4) long recordings in parts and the daily listening time.
--
-- 1. Recordings have their own daily quota row (ai_usage.kind 'audio'). Postgres can't widen a
--    CHECK in place, so it is DROP CONSTRAINT + ADD CONSTRAINT on the same column, touching no data
--    (same pattern as 20261226000001_phase2_podcasts.sql). If the live project's tooling refuses
--    DROP statements, run that pair by hand in the SQL editor.
alter table public.ai_usage drop constraint if exists ai_usage_kind_check;
alter table public.ai_usage add constraint ai_usage_kind_check
  check (kind in ('flashcards', 'quiz', 'mindmap', 'chat', 'notes', 'scan', 'podcast', 'audio'));

-- 2. The audio waits in the existing private bucket only until the server has sent it to the
--    speech model: <user>/recordings/current (long recordings: <user>/recordings/<job id>/part-NN), uploaded through a one-time signed URL the
--    server makes after the quota check (students still have no insert policy), deleted by the
--    server straight after reading it. The server checks the magic bytes and size itself; this
--    list is the bucket's own backstop. Size limit stays 25 MB (Groq's free-plan file limit too).
update storage.buckets
   set allowed_mime_types = array[
     'application/pdf',
     'application/vnd.openxmlformats-officedocument.presentationml.presentation',
     'image/jpeg', 'image/png', 'image/webp',
     'audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/webm', 'audio/ogg', 'audio/flac'
   ]
 where id = 'sources';

-- 3. Long recordings, up to 2 hours (recording-notes.md section 6, Bradley 2027-01-01: "Up to 2
--    hours on Groq, in parts"). The browser cuts a long recording into parts of up to 10 minutes
--    and under 24 MB; each part waits at <user>/recordings/<job id>/part-NN (one-time signed upload
--    made by the server after the checks) only until it's written out, then the server deletes it.
--    A job row exists only while the recording is being written out: it is deleted when the job is
--    done or stopped (the note keeps the words). Same rules as every table: user_id, RLS on,
--    read-only to students, every write through the server (secret key, pinned to the student).
create table public.recording_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  subject_id uuid not null,
  -- The note that fills in (made when the last part is uploaded). Not a foreign key: if the student
  -- deletes the note, the next part stops the job and deletes what's left of the recording.
  note_id uuid,
  name text not null check (char_length(name) between 1 and 80),
  -- The student's local day the recording started: its go and its listening time count on that day.
  day date not null,
  part_count smallint not null check (part_count between 1 and 16),
  -- Each part's length in seconds as the browser cut it (a hint; the server measures every part).
  part_secs jsonb not null check (jsonb_typeof(part_secs) = 'array' and octet_length(part_secs::text) <= 2000),
  total_sec integer not null check (total_sec between 1 and 7200),
  -- 'recorded' (made in StudyNest: every part is uploaded before writing out starts; small Opus/AAC)
  -- or 'file' (an uploaded file: parts are uploaded just in time, at most 2 waiting in Storage).
  source text not null default 'recorded' check (source in ('recorded', 'file')),
  -- An uploaded file's name and size, so Continue on another visit can check it's the same file.
  file_name text check (char_length(file_name) <= 255),
  file_size bigint check (file_size between 1 and 4294967296),
  -- All the parts together (16 parts of under 24 MB at most); a recorded job's parts are all in
  -- Storage at once, so those are capped lower by the server (JOB_MAX_BYTES).
  total_bytes bigint not null check (total_bytes between 1 and 402653184),
  parts_uploaded smallint not null default 0 check (parts_uploaded between 0 and part_count),
  parts_done smallint not null default 0 check (parts_done between 0 and part_count),
  part_tries smallint not null default 0 check (part_tries between 0 and 10),
  -- Seconds of audio measured by the server and written out so far.
  heard_sec integer not null default 0 check (heard_sec between 0 and 8000),
  -- Seconds of audio sent to the speech model, every request counted, also ones cancelled or stopped
  -- mid-way (security review LR-S1). What's given back at the end is total_sec - spent_sec. Past
  -- total_sec + slack, each further request is paid from the day's listening time first.
  spent_sec integer not null default 0 check (spent_sec between 0 and 40000),
  status text not null default 'uploading' check (status in ('uploading', 'running', 'summary')),
  -- The tab writing it out (a random id) and when it last asked for a part: one tab at a time.
  driver text check (char_length(driver) <= 64),
  driven_at timestamptz,
  -- A request is writing out the current part until then (so a part is never sent to Groq twice).
  part_lock_until timestamptz,
  -- Groq said busy (or the free listening time is used up for today): the next try waits until then.
  wait_until timestamptz,
  wait_reason text check (wait_reason in ('busy', 'allowance')),
  -- The text of the ~20 minutes not yet summed up, and the short summaries so far (gpt-oss-20b).
  -- Both go with the row; the note keeps the words.
  window_text text not null default '' check (char_length(window_text) <= 40000),
  summaries jsonb not null default '[]' check (jsonb_typeof(summaries) = 'array' and octet_length(summaries::text) <= 40000),
  touched_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (subject_id, user_id) references public.subjects (id, user_id) on delete cascade,
  check (jsonb_array_length(part_secs) = part_count)
);
-- One long recording at a time per student (6.9).
create unique index recording_jobs_one_per_user on public.recording_jobs (user_id);
-- The daily clean-up finds jobs nobody has touched for a day.
create index recording_jobs_touched_idx on public.recording_jobs (touched_at);

create trigger recording_jobs_updated before update on public.recording_jobs for each row execute function public.set_updated_at();

alter table public.recording_jobs enable row level security;
create policy "read own recording jobs" on public.recording_jobs for select to authenticated
  using (user_id = (select auth.uid()));
revoke insert, update, delete, truncate on public.recording_jobs from authenticated;
revoke all on public.recording_jobs from anon;

-- 4. Listening time per student per local day (6.9: 2 hours, short and long recordings together),
--    on the 'audio' quota row. Additive column; read-only to students like the rest of the row.
alter table public.ai_usage add column if not exists audio_seconds integer not null default 0 check (audio_seconds >= 0);

-- Takes p_seconds of the day's listening time if they fit under p_max (atomic, so two requests
-- can't both squeeze in). True when taken. Server only.
create or replace function public.ai_audio_reserve(p_user_id uuid, p_day date, p_seconds integer, p_max integer)
returns boolean language plpgsql set search_path = '' as $$
declare ok boolean;
begin
  if p_seconds < 0 or p_seconds > p_max then return false; end if;
  insert into public.ai_usage as u (user_id, day, kind, count, audio_seconds)
  values (p_user_id, p_day, 'audio', 0, p_seconds)
  on conflict (user_id, day, kind) do update set audio_seconds = u.audio_seconds + p_seconds
    where u.audio_seconds + p_seconds <= p_max
  returning true into ok;
  return coalesce(ok, false);
end $$;

-- Gives listening time back (a failed try, or the unheard rest of a stopped recording). Server only.
create or replace function public.ai_audio_refund(p_user_id uuid, p_day date, p_seconds integer)
returns void language plpgsql set search_path = '' as $$
begin
  update public.ai_usage set audio_seconds = greatest(audio_seconds - greatest(p_seconds, 0), 0)
   where user_id = p_user_id and day = p_day and kind = 'audio';
end $$;

revoke execute on function public.ai_audio_reserve(uuid, date, integer, integer) from public, anon, authenticated;
revoke execute on function public.ai_audio_refund(uuid, date, integer) from public, anon, authenticated;
grant execute on function public.ai_audio_reserve(uuid, date, integer, integer) to service_role;
grant execute on function public.ai_audio_refund(uuid, date, integer) to service_role;

-- 5. Upload targets for long-recording parts are logged (security review LR-S3), so Cancel and start
--    again can't collect more than a day's worth of signed targets (each lasts 2 hours and can't be
--    taken back). Same append-only, server-written table as source uploads; the source-upload limit
--    counts only kind 'source'. Additive column, existing rows are 'source'.
alter table public.upload_log add column if not exists kind text not null default 'source' check (kind in ('source', 'recording'));
