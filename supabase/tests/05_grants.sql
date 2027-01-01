-- Privilege checks that must run on the migrations' own grants, before 10_rls.sql grants
-- every table privilege to prove that RLS alone blocks cross-student access.
create function pg_temp.check(cond boolean, msg text) returns void language plpgsql as $$
begin if not cond then raise exception 'GRANT TEST FAILED: %', msg; end if; end $$;

-- Step 3: a question's answer, accepted answers and explanation are hidden from students.
select pg_temp.check(has_column_privilege('authenticated', 'public.questions', 'prompt', 'select'), 'students can read a question prompt');
select pg_temp.check(has_column_privilege('authenticated', 'public.questions', 'options_json', 'select'), 'students can read options');
select pg_temp.check(not has_column_privilege('authenticated', 'public.questions', 'answer', 'select'), 'students cannot read answers');
select pg_temp.check(not has_column_privilege('authenticated', 'public.questions', 'correct_index', 'select'), 'students cannot read the right option');
select pg_temp.check(not has_column_privilege('authenticated', 'public.questions', 'accepted_json', 'select'), 'students cannot read accepted answers');
select pg_temp.check(not has_column_privilege('authenticated', 'public.questions', 'explanation', 'select'), 'students cannot read explanations');
-- Step 3 tables are read-only to students and invisible to anon.
select pg_temp.check(not has_table_privilege('authenticated', 'public.' || t, 'insert') and not has_table_privilege('authenticated', 'public.' || t, 'update')
  and not has_table_privilege('authenticated', 'public.' || t, 'delete'), 'students cannot write ' || t)
  from unnest(array['quizzes', 'questions', 'quiz_attempts', 'answers', 'weak_topics']) t;
select pg_temp.check(not has_table_privilege('anon', 'public.' || t, 'select'), 'anon cannot read ' || t)
  from unnest(array['quizzes', 'questions', 'quiz_attempts', 'answers', 'weak_topics']) t;
-- Step 3 part 2: chat messages are read-only to students; retrieval functions are for signed-in students only.
select pg_temp.check(not has_table_privilege('authenticated', 'public.chat_messages', 'insert') and not has_table_privilege('authenticated', 'public.chat_messages', 'update')
  and not has_table_privilege('authenticated', 'public.chat_messages', 'delete'), 'students cannot write chat_messages');
select pg_temp.check(not has_table_privilege('anon', 'public.chat_messages', 'select'), 'anon cannot read chat_messages');
select pg_temp.check(has_function_privilege('authenticated', 'public.match_chunks(uuid, extensions.vector, integer)', 'execute'), 'students can call match_chunks');
select pg_temp.check(not has_function_privilege('anon', 'public.match_chunks(uuid, extensions.vector, integer)', 'execute'), 'anon cannot call match_chunks');
select pg_temp.check(has_function_privilege('authenticated', 'public.search_chunks(uuid, text, integer, boolean)', 'execute'), 'students can call search_chunks');
select pg_temp.check(not has_function_privilege('anon', 'public.search_chunks(uuid, text, integer, boolean)', 'execute'), 'anon cannot call search_chunks');
select pg_temp.check((select prosecdef = false from pg_proc where proname = 'match_chunks') and (select prosecdef = false from pg_proc where proname = 'search_chunks'), 'retrieval functions are SECURITY INVOKER');
select pg_temp.check(not has_function_privilege('authenticated', 'public.enforce_chat_cap()', 'execute'), 'students cannot call the chat cap trigger function');

-- Step 3 security review: the source quote (usually holds the answer) and the AI cache (a cached
-- quiz holds every answer) are server-only (S3-2, S3-3).
select pg_temp.check(not has_column_privilege('authenticated', 'public.questions', 'source_quote', 'select'), 'students cannot read source quotes');
select pg_temp.check(not has_table_privilege('authenticated', 'public.ai_cache', 'select') and not has_table_privilege('authenticated', 'public.ai_cache', 'insert')
  and not has_table_privilege('authenticated', 'public.ai_cache', 'update') and not has_table_privilege('authenticated', 'public.ai_cache', 'delete'), 'students cannot touch ai_cache');
select pg_temp.check(not exists (select from pg_policy where polrelid = 'public.ai_cache'::regclass), 'ai_cache has no student policy');
-- Step 4: study sessions are read-only to students (the server logs them, pinned to the student).
select pg_temp.check(has_table_privilege('authenticated', 'public.study_sessions', 'select'), 'students can read study_sessions');
select pg_temp.check(not has_table_privilege('authenticated', 'public.study_sessions', 'insert') and not has_table_privilege('authenticated', 'public.study_sessions', 'update')
  and not has_table_privilege('authenticated', 'public.study_sessions', 'delete') and not has_table_privilege('authenticated', 'public.study_sessions', 'truncate'), 'students cannot write study_sessions');
select pg_temp.check(not has_table_privilege('anon', 'public.study_sessions', 'select'), 'anon cannot read study_sessions');
select pg_temp.check(exists (select from pg_policy where polrelid = 'public.study_sessions'::regclass and polcmd = 'r')
  and not exists (select from pg_policy where polrelid = 'public.study_sessions'::regclass and polcmd <> 'r'), 'study_sessions has only a read policy');
select pg_temp.check(not has_function_privilege('authenticated', 'public.enforce_study_session_cap()', 'execute'), 'students cannot call the study session cap trigger function');
-- Timer settings are profile columns students may update (like sound and theme).
select pg_temp.check(has_column_privilege('authenticated', 'public.profiles', 'timer_focus_min', 'update') and has_column_privilege('authenticated', 'public.profiles', 'focus_quiet', 'update'), 'students can save timer settings');
-- Step 4 part 2: timetable slots are read-only to students; the calendar link is server-only
-- (no grants, no policy), so its token can never reach the browser through the data API.
select pg_temp.check(has_table_privilege('authenticated', 'public.timetable_slots', 'select'), 'students can read timetable_slots');
select pg_temp.check(not has_table_privilege('authenticated', 'public.timetable_slots', 'insert') and not has_table_privilege('authenticated', 'public.timetable_slots', 'update')
  and not has_table_privilege('authenticated', 'public.timetable_slots', 'delete') and not has_table_privilege('authenticated', 'public.timetable_slots', 'truncate'), 'students cannot write timetable_slots');
select pg_temp.check(exists (select from pg_policy where polrelid = 'public.timetable_slots'::regclass and polcmd = 'r')
  and not exists (select from pg_policy where polrelid = 'public.timetable_slots'::regclass and polcmd <> 'r'), 'timetable_slots has only a read policy');
select pg_temp.check(not has_table_privilege('authenticated', 'public.calendar_links', 'select') and not has_table_privilege('authenticated', 'public.calendar_links', 'insert')
  and not has_table_privilege('authenticated', 'public.calendar_links', 'update') and not has_table_privilege('authenticated', 'public.calendar_links', 'delete'), 'students cannot touch calendar_links');
select pg_temp.check(not has_column_privilege('authenticated', 'public.calendar_links', 'token', 'select'), 'students cannot read the calendar token');
select pg_temp.check(not exists (select from pg_policy where polrelid = 'public.calendar_links'::regclass), 'calendar_links has no student policy');
select pg_temp.check(not has_function_privilege('authenticated', 'public.enforce_timetable_slot_cap()', 'execute'), 'students cannot call the timetable slot cap trigger function');
select pg_temp.check(has_column_privilege('authenticated', 'public.profiles', 'week_start', 'update'), 'students can save the week start');
-- Phase 2 scan reading: page rows are read-only to students (the server writes them with the
-- secret key pinned to the student); the run lock and quota stay server-written too.
select pg_temp.check(has_table_privilege('authenticated', 'public.source_pages', 'select'), 'students can read source_pages');
select pg_temp.check(not has_table_privilege('authenticated', 'public.source_pages', 'insert') and not has_table_privilege('authenticated', 'public.source_pages', 'update')
  and not has_table_privilege('authenticated', 'public.source_pages', 'delete') and not has_table_privilege('authenticated', 'public.source_pages', 'truncate'), 'students cannot write source_pages');
select pg_temp.check(not has_table_privilege('anon', 'public.source_pages', 'select'), 'anon cannot read source_pages');
select pg_temp.check(exists (select from pg_policy where polrelid = 'public.source_pages'::regclass and polcmd = 'r')
  and not exists (select from pg_policy where polrelid = 'public.source_pages'::regclass and polcmd <> 'r'), 'source_pages has only a read policy');
select pg_temp.check(not exists (select from pg_policy where polrelid = 'public.sources'::regclass and polcmd in ('w', '*', 'a')), 'sources has no student insert or update policy (the reading lock is server-written)');
select pg_temp.check((select 'image/jpeg' = any(allowed_mime_types) and not ('image/svg+xml' = any(allowed_mime_types)) from storage.buckets where id = 'sources'), 'the sources bucket takes JPEG page pictures but never SVG');
select pg_temp.check((select 'audio/webm' = any(allowed_mime_types) and 'audio/mp4' = any(allowed_mime_types) and not ('text/html' = any(allowed_mime_types)) and not ('video/mp4' = any(allowed_mime_types)) from storage.buckets where id = 'sources'), 'the sources bucket takes recordings (audio) but never HTML or video');
-- Security review SR-1: the real stored bytes are for the server only (it reads every student's folder).
select pg_temp.check(has_function_privilege('service_role', 'public.storage_bytes_used(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.storage_bytes_used(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.storage_bytes_used(uuid)', 'execute'), 'only the server can call storage_bytes_used');
insert into storage.objects (bucket_id, name, metadata) values
  ('sources', 'aaaaaaaa-0000-0000-0000-000000000001/s1/page-1-aaaaaaaaaaaa.jpg', '{"size": 1000}'),
  ('sources', 'aaaaaaaa-0000-0000-0000-000000000001/s2/lecture.pdf', '{"size": 2500}'),
  ('sources', 'aaaaaaaa-0000-0000-0000-000000000001/s2/pending', null),
  ('sources', 'aaaaaaaa-0000-0000-0000-0000000000010/x.pdf', '{"size": 7}'),
  ('sources', 'aaaaaaaa-0000-0000-0000-000000000001.pdf', '{"size": 9}'),
  ('sources', 'bbbbbbbb-0000-0000-0000-000000000002/s3/page-1-bbbbbbbbbbbb.jpg', '{"size": 4000}'),
  ('other', 'aaaaaaaa-0000-0000-0000-000000000001/elsewhere.jpg', '{"size": 50000}');
select pg_temp.check(public.storage_bytes_used('aaaaaaaa-0000-0000-0000-000000000001') = 3500, 'storage_bytes_used counts only that student''s folder in the sources bucket');
select pg_temp.check(public.storage_bytes_used('cccccccc-0000-0000-0000-000000000003') = 0, 'storage_bytes_used is 0 for an empty folder');
delete from storage.objects;
-- Phase 2 podcasts: episodes are read-only to students (the server writes them with the secret
-- key pinned to the student); only a read policy exists; the cap trigger function is server-only.
select pg_temp.check(has_table_privilege('authenticated', 'public.podcast_episodes', 'select'), 'students can read podcast_episodes');
select pg_temp.check(not has_table_privilege('authenticated', 'public.podcast_episodes', 'insert') and not has_table_privilege('authenticated', 'public.podcast_episodes', 'update')
  and not has_table_privilege('authenticated', 'public.podcast_episodes', 'delete') and not has_table_privilege('authenticated', 'public.podcast_episodes', 'truncate'), 'students cannot write podcast_episodes');
select pg_temp.check(not has_table_privilege('anon', 'public.podcast_episodes', 'select'), 'anon cannot read podcast_episodes');
select pg_temp.check(exists (select from pg_policy where polrelid = 'public.podcast_episodes'::regclass and polcmd = 'r')
  and not exists (select from pg_policy where polrelid = 'public.podcast_episodes'::regclass and polcmd <> 'r'), 'podcast_episodes has only a read policy');
-- Long recordings: jobs are read-only to students (the server writes them with the secret key).
select pg_temp.check(has_table_privilege('authenticated', 'public.recording_jobs', 'select'), 'students can read recording_jobs');
select pg_temp.check(not has_table_privilege('authenticated', 'public.recording_jobs', 'insert') and not has_table_privilege('authenticated', 'public.recording_jobs', 'update')
  and not has_table_privilege('authenticated', 'public.recording_jobs', 'delete') and not has_table_privilege('authenticated', 'public.recording_jobs', 'truncate'), 'students cannot write recording_jobs');
select pg_temp.check(not has_table_privilege('anon', 'public.recording_jobs', 'select'), 'anon cannot read recording_jobs');
select pg_temp.check(exists (select from pg_policy where polrelid = 'public.recording_jobs'::regclass and polcmd = 'r')
  and not exists (select from pg_policy where polrelid = 'public.recording_jobs'::regclass and polcmd <> 'r'), 'recording_jobs has only a read policy');
select pg_temp.check(not has_function_privilege('authenticated', 'public.ai_audio_reserve(uuid, date, integer, integer)', 'execute')
  and not has_function_privilege('authenticated', 'public.ai_audio_refund(uuid, date, integer)', 'execute'), 'students cannot call the listening-time functions');
-- Security review (long recordings): the listening-time functions run as their caller (service role
-- only), with an empty search_path, and anon can't call them either.
select pg_temp.check((select bool_and(not prosecdef and proconfig @> array['search_path=""']) from pg_proc where proname in ('ai_audio_reserve', 'ai_audio_refund')), 'listening-time functions are SECURITY INVOKER with an empty search_path');
select pg_temp.check(not has_function_privilege('anon', 'public.ai_audio_reserve(uuid, date, integer, integer)', 'execute')
  and not has_function_privilege('anon', 'public.ai_audio_refund(uuid, date, integer)', 'execute')
  and has_function_privilege('service_role', 'public.ai_audio_reserve(uuid, date, integer, integer)', 'execute'), 'only the service role calls the listening-time functions');
select pg_temp.check(not has_function_privilege('authenticated', 'public.enforce_podcast_cap()', 'execute'), 'students cannot call the podcast cap trigger function');
-- Every table in public has RLS on, and anon can't read or call anything there (the stub grants
-- like Supabase does by default, so this catches a table or function a migration forgot).
select pg_temp.check(c.relrowsecurity, 'RLS is on for ' || c.relname)
  from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r', 'p');
select pg_temp.check(not has_table_privilege('anon', c.oid, 'select') and not has_table_privilege('anon', c.oid, 'insert'), 'anon has no access to ' || c.relname)
  from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r', 'p');
select pg_temp.check(not has_function_privilege('anon', p.oid, 'execute'), 'anon cannot call ' || p.proname)
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public';
-- Only the three read-only helpers are callable by students; the rest are for the server or triggers.
select pg_temp.check(not has_function_privilege('authenticated', p.oid, 'execute') or p.proname in ('match_chunks', 'search_chunks', 'source_page_chars'), 'students cannot call ' || p.proname)
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public';
select pg_temp.check(p.proconfig is not null and 'search_path=""' = any(p.proconfig), p.proname || ' pins search_path')
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public';

set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
do $$ begin
  perform answer from public.questions;
  raise exception 'GRANT TEST FAILED: student selected question answers';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform source_quote from public.questions;
  raise exception 'GRANT TEST FAILED: student selected question source quotes';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform output_json from public.ai_cache;
  raise exception 'GRANT TEST FAILED: student read the AI cache';
exception when insufficient_privilege then null; end $$;
-- What the quiz screen may read is still readable.
select count(*) from (select id, quiz_id, ordinal, type, prompt, options_json, topic, removed_at from public.questions) q;
reset role;
reset request.jwt.claim.sub;
select 'GRANT TESTS PASSED' as result;
