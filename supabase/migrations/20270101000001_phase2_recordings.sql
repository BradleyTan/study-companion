-- Phase 2, item 4: notes from a recording (docs/design/screens/recording-notes.md).
-- No new table: a recording becomes an ordinary note (notes + chunks, existing RLS). Two changes:
--
-- 1. Recordings have their own daily quota row (ai_usage.kind 'audio'). Postgres can't widen a
--    CHECK in place, so it is DROP CONSTRAINT + ADD CONSTRAINT on the same column, touching no data
--    (same pattern as 20261226000001_phase2_podcasts.sql). If the live project's tooling refuses
--    DROP statements, run that pair by hand in the SQL editor.
alter table public.ai_usage drop constraint if exists ai_usage_kind_check;
alter table public.ai_usage add constraint ai_usage_kind_check
  check (kind in ('flashcards', 'quiz', 'mindmap', 'chat', 'notes', 'scan', 'podcast', 'audio'));

-- 2. The audio waits in the existing private bucket only until the server has sent it to the
--    speech model: <user>/recordings/<uploadId>.<ext>, uploaded through a one-time signed URL the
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
