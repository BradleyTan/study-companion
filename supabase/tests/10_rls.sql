-- RLS tests: student B must never read or change student A's data.
-- Fails loudly (ON_ERROR_STOP) on the first broken expectation.
grant select, insert, update, delete on all tables in schema public to authenticated;
grant select on all tables in schema public to anon;  -- prove RLS (not grants) blocks anon too
grant all on all tables in schema public to service_role; -- Supabase grants this by default

insert into auth.users (id, email) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a@uni.test'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'b@uni.test');

create function pg_temp.check(cond boolean, msg text) returns void language plpgsql as $$
begin if not cond then raise exception 'RLS TEST FAILED: %', msg; end if; end $$;

-- profile trigger created rows
select pg_temp.check((select count(*) from public.profiles) = 2, 'profiles created by trigger');

-- ===== as student A: create data
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
insert into public.subjects (id, name, colour, emoji) values ('5a000000-0000-0000-0000-000000000001', 'Biology', 'sky', '🧬');
insert into public.notes (id, subject_id, title, content_text) values ('5a000000-0000-0000-0000-0000000000a1', '5a000000-0000-0000-0000-000000000001', 'Cells', 'Mitochondria make ATP');
select pg_temp.check((select count(*) from public.subjects) = 1, 'A sees own subject');

-- Students can't create or alter sources/chunks/files themselves: only the server can.
do $$ begin
  insert into public.sources (subject_id, file_name, kind, size_bytes, storage_path)
    values ('5a000000-0000-0000-0000-000000000001', 'x.pdf', 'pdf', 1, 'aaaaaaaa-0000-0000-0000-000000000001/x.pdf');
  raise exception 'RLS TEST FAILED: student inserted a source';
exception when insufficient_privilege then null; end $$;
do $$ begin
  insert into public.chunks (subject_id, note_id, ordinal, text, content_hash) values ('5a000000-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000a1', 0, 'x', 'h');
  raise exception 'RLS TEST FAILED: student inserted a chunk';
exception when insufficient_privilege then null; end $$;
do $$ begin
  insert into storage.objects (bucket_id, name) values ('sources', 'aaaaaaaa-0000-0000-0000-000000000001/direct.pdf');
  raise exception 'RLS TEST FAILED: student uploaded directly to storage';
exception when insufficient_privilege then null; end $$;
do $$ begin
  insert into public.upload_log (user_id, bytes) values ('aaaaaaaa-0000-0000-0000-000000000001', 1);
  raise exception 'RLS TEST FAILED: student wrote upload_log';
exception when insufficient_privilege then null; end $$;

-- server (secret key, bypasses RLS) creates A's file rows
reset role;
insert into public.sources (id, user_id, subject_id, file_name, kind, size_bytes, storage_path)
  values ('5a000000-0000-0000-0000-0000000000b1', 'aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'week1.pdf', 'pdf', 1000, 'aaaaaaaa-0000-0000-0000-000000000001/x/week1.pdf');
insert into public.chunks (user_id, subject_id, note_id, ordinal, text, content_hash) values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000a1', 0, 'Mitochondria make ATP', 'h');
insert into storage.objects (bucket_id, name) values ('sources', 'aaaaaaaa-0000-0000-0000-000000000001/x/week1.pdf');
set role authenticated;

-- A can't tamper with processing fields
update public.sources set extract_status = 'ready', size_bytes = 1;
select pg_temp.check((select size_bytes from public.sources) = 1000, 'student cannot rewrite size_bytes');
-- A cannot write a quota row (server only)
do $$ begin
  insert into public.ai_usage (kind, count) values ('chat', 0);
  raise exception 'RLS TEST FAILED: student wrote ai_usage';
exception when insufficient_privilege then null; end $$;

-- Even the server can't record a source stored outside the owner's folder
reset role;
do $$ begin
  insert into public.sources (user_id, subject_id, file_name, kind, size_bytes, storage_path)
    values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'evil.pdf', 'pdf', 10, 'bbbbbbbb-0000-0000-0000-000000000002/evil.pdf');
  raise exception 'RLS TEST FAILED: source path outside own folder accepted';
exception when check_violation then null; end $$;
set role authenticated;

-- ===== as student B: everything of A's is invisible and untouchable
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
select pg_temp.check((select count(*) from public.subjects) = 0, 'B cannot see A subjects');
select pg_temp.check((select count(*) from public.notes) = 0, 'B cannot see A notes');
select pg_temp.check((select count(*) from public.sources) = 0, 'B cannot see A sources');
select pg_temp.check((select count(*) from public.chunks) = 0, 'B cannot see A chunks');
select pg_temp.check((select count(*) from public.profiles) = 1, 'B sees only own profile');
select pg_temp.check((select count(*) from storage.objects) = 0, 'B cannot see A files');

update public.notes set title = 'hacked' where id = '5a000000-0000-0000-0000-0000000000a1';
delete from public.subjects where id = '5a000000-0000-0000-0000-000000000001';
delete from storage.objects where name like 'aaaaaaaa%';

-- B cannot claim A's rows by inserting with A's user_id
do $$ begin
  insert into public.subjects (user_id, name, colour, emoji) values ('aaaaaaaa-0000-0000-0000-000000000001', 'x', 'sky', 'x');
  raise exception 'RLS TEST FAILED: B inserted a row owned by A';
exception when insufficient_privilege then null; end $$;

-- B cannot attach a note to A's subject (composite FK)
do $$ begin
  insert into public.notes (subject_id, title) values ('5a000000-0000-0000-0000-000000000001', 'sneaky');
  raise exception 'RLS TEST FAILED: B attached a note to A subject';
exception when foreign_key_violation then null; end $$;


-- ===== Step 2: flashcards, reviews, mindmaps, AI quota
-- server adds a passage for A's note
reset role;
insert into public.chunks (id, user_id, subject_id, note_id, ordinal, text, content_hash)
  values ('5a000000-0000-0000-0000-0000000000c1', 'aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000a1', 1, 'ATP is the energy currency of the cell', 'h2');
-- Flashcards, reviews and mindmaps are written only by the server (secret key, pinned to the
-- student's id), so the card cap, validation and scheduling can't be skipped.
set role service_role;
insert into public.flashcards (id, user_id, subject_id, note_id, chunk_id, front, back, source_quote, origin)
  values ('5a000000-0000-0000-0000-0000000000f1', 'aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000a1', '5a000000-0000-0000-0000-0000000000c1', 'What is ATP?', 'The energy currency of the cell', 'ATP is the energy currency', 'ai');
insert into public.card_reviews (user_id, flashcard_id, subject_id, rating, prev_state, srs_state, due_at, stability, difficulty)
  values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000f1', '5a000000-0000-0000-0000-000000000001', 3, 0, 1, now() + interval '10 minutes', 2.3, 5.1);
insert into public.mindmaps (user_id, subject_id, graph_json, input_hash) values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', '{"version":1,"nodes":[]}', 'h');
update public.flashcards set back = 'Energy currency', edited = true where id = '5a000000-0000-0000-0000-0000000000f1' and user_id = 'aaaaaaaa-0000-0000-0000-000000000001';
do $$ begin
  insert into public.flashcards (user_id, subject_id, front, back) values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', '', 'x');
  raise exception 'RLS TEST FAILED: empty card front accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.mindmaps (user_id, subject_id, graph_json, input_hash) values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', '{}', 'again');
  raise exception 'RLS TEST FAILED: second mindmap for one subject accepted';
exception when unique_violation then null; end $$;
-- Even the server can't attach A's card to B's subject or point B's card at A's passage (composite FKs).
do $$ begin
  insert into public.flashcards (user_id, subject_id, chunk_id, front, back) values ('bbbbbbbb-0000-0000-0000-000000000002', '5a000000-0000-0000-0000-000000000001', null, 'q', 'a');
  raise exception 'RLS TEST FAILED: server put a B card in A subject';
exception when foreign_key_violation then null; end $$;
reset role;
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select pg_temp.check((select count(*) from public.flashcards) = 1, 'A sees own flashcard');
select pg_temp.check((select edited from public.flashcards where id = '5a000000-0000-0000-0000-0000000000f1'), 'A reads server edit');
select pg_temp.check((select count(*) from public.card_reviews) = 1, 'A sees own review');
select pg_temp.check((select count(*) from public.mindmaps) = 1, 'A sees own mindmap');
-- A can't write them directly (the test granted every table privilege, so this is RLS alone).
do $$ begin
  insert into public.flashcards (subject_id, front, back) values ('5a000000-0000-0000-0000-000000000001', 'q', 'a');
  raise exception 'RLS TEST FAILED: student inserted a flashcard directly';
exception when insufficient_privilege then null; end $$;
do $$ begin
  insert into public.card_reviews (flashcard_id, subject_id, rating, prev_state, srs_state, due_at, stability, difficulty)
    values ('5a000000-0000-0000-0000-0000000000f1', '5a000000-0000-0000-0000-000000000001', 4, 2, 2, now() + interval '100 years', 1e9, 1);
  raise exception 'RLS TEST FAILED: student inserted a review directly';
exception when insufficient_privilege then null; end $$;
do $$ begin
  insert into public.mindmaps (subject_id, graph_json, input_hash) values ('5a000000-0000-0000-0000-000000000001', '{}', 'x');
  raise exception 'RLS TEST FAILED: student inserted a mindmap directly';
exception when insufficient_privilege then null; end $$;
update public.flashcards set front = 'self-edit', srs_state = 2, due_at = now() + interval '100 years';
update public.card_reviews set rating = 1;
update public.mindmaps set graph_json = '{"bad":true}';
delete from public.card_reviews;
delete from public.flashcards;
delete from public.mindmaps;
select pg_temp.check((select front from public.flashcards) = 'What is ATP?', 'student cannot update own flashcard directly');
select pg_temp.check((select rating from public.card_reviews) = 3, 'student cannot update own review directly');
select pg_temp.check((select graph_json from public.mindmaps) = '{"version":1,"nodes":[]}'::jsonb, 'student cannot update own mindmap directly');
select pg_temp.check((select count(*) from public.flashcards) + (select count(*) from public.card_reviews) + (select count(*) from public.mindmaps) = 3, 'student cannot delete Step 2 rows directly');
-- Quotas and the app-wide budget are server-only.
do $$ begin
  insert into public.ai_usage (kind, count) values ('flashcards', 0);
  raise exception 'RLS TEST FAILED: student wrote ai_usage';
exception when insufficient_privilege then null; end $$;
do $$ begin
  update public.ai_usage set count = 0;
  insert into public.ai_cache (kind, input_hash, model, output_json) values ('flashcards', 'x', 'm', '{}');
  raise exception 'RLS TEST FAILED: student wrote ai_cache';
exception when insufficient_privilege then null; end $$;
-- (the test grants table privileges to everyone above, so this proves RLS alone blocks it)
do $$ begin
  insert into public.ai_app_usage (day, model) values (current_date, 'm');
  raise exception 'RLS TEST FAILED: student wrote ai_app_usage';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform public.ai_usage_reserve('aaaaaaaa-0000-0000-0000-000000000001', current_date, 'flashcards', 1000, 1000);
  raise exception 'RLS TEST FAILED: student called ai_usage_reserve';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform public.ai_usage_settle('aaaaaaaa-0000-0000-0000-000000000001', current_date, 'flashcards', false, 0, 0);
  raise exception 'RLS TEST FAILED: student called ai_usage_settle';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform public.ai_app_reserve(current_date, 'm', 1000, 1000);
  raise exception 'RLS TEST FAILED: student called ai_app_reserve';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform public.ai_app_add_tokens(current_date, 'm', -1000000);
  raise exception 'RLS TEST FAILED: student called ai_app_add_tokens';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform public.enforce_row_caps();
  raise exception 'RLS TEST FAILED: student called enforce_row_caps';
exception when insufficient_privilege or feature_not_supported then null; end $$;

-- B: none of A's Step 2 rows are visible or changeable
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
select pg_temp.check((select count(*) from public.flashcards) = 0, 'B cannot see A flashcards');
select pg_temp.check((select count(*) from public.card_reviews) = 0, 'B cannot see A reviews');
select pg_temp.check((select count(*) from public.mindmaps) = 0, 'B cannot see A mindmaps');
update public.flashcards set front = 'hacked';
update public.mindmaps set graph_json = '{"hacked":true}';
delete from public.card_reviews;
delete from public.flashcards;
insert into public.subjects (id, name, colour, emoji) values ('5b000000-0000-0000-0000-000000000001', 'B subject', 'mint', '🧪');
do $$ begin
  insert into public.flashcards (subject_id, front, back) values ('5a000000-0000-0000-0000-000000000001', 'q', 'a');
  raise exception 'RLS TEST FAILED: B added a card to A subject';
exception when insufficient_privilege then null; end $$;
do $$ begin
  insert into public.flashcards (subject_id, chunk_id, front, back) values ('5b000000-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000c1', 'q', 'a');
  raise exception 'RLS TEST FAILED: B linked a card to A passage';
exception when insufficient_privilege then null; end $$;
do $$ begin
  insert into public.flashcards (subject_id, note_id, front, back) values ('5b000000-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000a1', 'q', 'a');
  raise exception 'RLS TEST FAILED: B linked a card to A note';
exception when insufficient_privilege then null; end $$;
do $$ begin
  insert into public.card_reviews (flashcard_id, subject_id, rating, prev_state, srs_state, due_at, stability, difficulty)
    values ('5a000000-0000-0000-0000-0000000000f1', '5b000000-0000-0000-0000-000000000001', 1, 0, 1, now(), 1, 1);
  raise exception 'RLS TEST FAILED: B reviewed A card';
exception when insufficient_privilege then null; end $$;
do $$ begin
  insert into public.mindmaps (subject_id, graph_json, input_hash) values ('5a000000-0000-0000-0000-000000000001', '{}', 'x');
  raise exception 'RLS TEST FAILED: B made a mindmap in A subject';
exception when insufficient_privilege then null; end $$;
do $$ begin
  insert into public.flashcards (user_id, subject_id, front, back) values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'q', 'a');
  raise exception 'RLS TEST FAILED: B inserted a card owned by A';
exception when insufficient_privilege then null; end $$;
delete from public.subjects where id = '5b000000-0000-0000-0000-000000000001';

-- server: quota reservations are atomic and capped; failed generations give the go back
reset role;
set role service_role;
select pg_temp.check(public.ai_usage_reserve('aaaaaaaa-0000-0000-0000-000000000001', '2026-10-14', 'flashcards', 2, 10) = 1, 'first reservation');
select pg_temp.check(public.ai_usage_reserve('aaaaaaaa-0000-0000-0000-000000000001', '2026-10-14', 'flashcards', 2, 10) = 2, 'second reservation');
select pg_temp.check(public.ai_usage_reserve('aaaaaaaa-0000-0000-0000-000000000001', '2026-10-14', 'flashcards', 2, 10) is null, 'third reservation refused at limit');
select public.ai_usage_settle('aaaaaaaa-0000-0000-0000-000000000001', '2026-10-14', 'flashcards', false, 100, 0);
select pg_temp.check((select count from public.ai_usage where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and kind = 'flashcards') = 1, 'failed generation refunded');
select pg_temp.check((select input_tokens from public.ai_usage where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and kind = 'flashcards') = 100, 'tokens tracked');
select pg_temp.check(public.ai_usage_reserve('bbbbbbbb-0000-0000-0000-000000000002', '2026-10-14', 'flashcards', 2, 10) = 1, 'quota is per student');
select pg_temp.check(public.ai_usage_reserve('aaaaaaaa-0000-0000-0000-000000000001', '2026-10-14', 'mindmap', 0, 10) is null, 'zero limit refuses');
-- failed tries give the go back but still count as tries
select pg_temp.check(public.ai_usage_reserve('aaaaaaaa-0000-0000-0000-000000000001', '2026-10-14', 'chat', 5, 2) = 1, 'try 1');
select public.ai_usage_settle('aaaaaaaa-0000-0000-0000-000000000001', '2026-10-14', 'chat', false, 0, 0);
select pg_temp.check(public.ai_usage_reserve('aaaaaaaa-0000-0000-0000-000000000001', '2026-10-14', 'chat', 5, 2) = 1, 'try 2 (first was refunded)');
select public.ai_usage_settle('aaaaaaaa-0000-0000-0000-000000000001', '2026-10-14', 'chat', false, 0, 0);
select pg_temp.check(public.ai_usage_reserve('aaaaaaaa-0000-0000-0000-000000000001', '2026-10-14', 'chat', 5, 2) is null, 'tries capped even though no go was used');
select pg_temp.check(public.ai_app_reserve('2026-10-14', 'm', 2, 1000), 'app budget 1');
select pg_temp.check(public.ai_app_reserve('2026-10-14', 'm', 2, 1000), 'app budget 2');
select pg_temp.check(not public.ai_app_reserve('2026-10-14', 'm', 2, 1000), 'app budget request cap');
select public.ai_app_add_tokens('2026-10-14', 'n', 5);
select pg_temp.check(public.ai_app_reserve('2026-10-14', 'n', 10, 1000), 'app budget other model');
select public.ai_app_add_tokens('2026-10-14', 'n', 1000);
select pg_temp.check(not public.ai_app_reserve('2026-10-14', 'n', 10, 1000), 'app budget token cap');
reset role;
set role authenticated;
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
select pg_temp.check((select count(*) from public.ai_usage) = 1, 'B sees only own usage');


-- ===== row caps hold in the database, not only in server actions
set role authenticated;
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
insert into public.subjects (name, colour, emoji) select 'S' || g, 'sky', '📘' from generate_series(1, 50) g;
do $$ begin
  insert into public.subjects (name, colour, emoji) values ('One too many', 'sky', '📘');
  raise exception 'RLS TEST FAILED: 51st subject accepted';
exception when check_violation then null; end $$;
insert into public.notes (subject_id, title) select (select id from public.subjects where name = 'S1'), 'n' || g from generate_series(1, 500) g;
do $$ begin
  insert into public.notes (subject_id, title) values ((select id from public.subjects where name = 'S1'), 'One too many');
  raise exception 'RLS TEST FAILED: 501st note accepted';
exception when check_violation then null; end $$;
insert into public.notes (subject_id, title) values ((select id from public.subjects where name = 'S2'), 'other subject is fine');
do $$ begin
  insert into public.notes (subject_id, content_json) values ((select id from public.subjects where name = 'S2'), jsonb_build_object('t', repeat('x', 2000001)));
  raise exception 'RLS TEST FAILED: oversized note JSON accepted';
exception when check_violation then null; end $$;
delete from public.subjects;
reset role;

-- ===== S2-9: per-page character counts (counts only, own files only)
reset role;
insert into public.chunks (user_id, subject_id, source_id, ordinal, page, text, content_hash) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000b1', 0, 1, 'abcd', 'p1'),
  ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000b1', 1, 1, 'ef', 'p1b'),
  ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000b1', 2, 3, 'ghi', 'p3'),
  ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000b1', 3, null, 'loose', 'pl');
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select pg_temp.check((select count(*) from public.source_page_chars('5a000000-0000-0000-0000-000000000001')) = 3, 'A gets one row per page of own file');
select pg_temp.check((select chars from public.source_page_chars('5a000000-0000-0000-0000-000000000001') where page = 1) = 6, 'A page 1 counts summed');
select pg_temp.check((select chars from public.source_page_chars('5a000000-0000-0000-0000-000000000001') where page is null) = 5, 'A loose passages counted');
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
select pg_temp.check((select count(*) from public.source_page_chars('5a000000-0000-0000-0000-000000000001')) = 0, 'B gets no counts for A files');
reset role;
set role anon;
do $$ begin
  perform public.source_page_chars('5a000000-0000-0000-0000-000000000001');
  raise exception 'RLS TEST FAILED: anon called source_page_chars';
exception when insufficient_privilege then null; end $$;
set role authenticated;

-- ===== Step 3: quizzes, questions, attempts, answers, weak topics (server-written, read-only to students)
reset role;
set role service_role;
insert into public.quizzes (id, user_id, subject_id, title, kind, requested, input_hash)
  values ('5a000000-0000-0000-0000-0000000000d1', 'aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'Cells · Mixed', 'mixed', 5, 'qh');
insert into public.questions (id, user_id, quiz_id, subject_id, ordinal, type, prompt, options_json, correct_index, answer, explanation, topic, note_id, chunk_id, source_quote)
  values ('5a000000-0000-0000-0000-0000000000e1', 'aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000d1', '5a000000-0000-0000-0000-000000000001', 0, 'mcq',
    'What is ATP?', '["Energy currency","A protein","A sugar","A lipid"]', 0, 'Energy currency', 'ATP is the energy currency of the cell', 'ATP', '5a000000-0000-0000-0000-0000000000a1', '5a000000-0000-0000-0000-0000000000c1', 'ATP is the energy currency');
insert into public.questions (id, user_id, quiz_id, subject_id, ordinal, type, prompt, answer, accepted_json, explanation, topic)
  values ('5a000000-0000-0000-0000-0000000000e2', 'aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000d1', '5a000000-0000-0000-0000-000000000001', 1, 'fill',
    '____ is the energy currency of the cell.', 'ATP', '["adenosine triphosphate"]', 'From the note.', 'ATP');
insert into public.quiz_attempts (id, user_id, quiz_id, subject_id, order_json)
  values ('5a000000-0000-0000-0000-0000000000a7', 'aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000d1', '5a000000-0000-0000-0000-000000000001', '[{"q":"5a000000-0000-0000-0000-0000000000e1","o":[2,0,3,1]}]');
insert into public.answers (user_id, attempt_id, question_id, subject_id, client_key, given, choice, correct)
  values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000a7', '5a000000-0000-0000-0000-0000000000e1', '5a000000-0000-0000-0000-000000000001', '0a000000-0000-4000-8000-000000000001', 'A protein', 1, false);
insert into public.weak_topics (user_id, subject_id, topic, miss_count, last_missed_at, chunk_ids, recent)
  values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'ATP', 1, now(), '{5a000000-0000-0000-0000-0000000000c1}', '{false}');
-- one answer per question per attempt, and a client key answers once
do $$ begin
  insert into public.answers (user_id, attempt_id, question_id, subject_id, client_key, correct)
    values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000a7', '5a000000-0000-0000-0000-0000000000e1', '5a000000-0000-0000-0000-000000000001', '0a000000-0000-4000-8000-000000000002', true);
  raise exception 'RLS TEST FAILED: second answer to one question in an attempt';
exception when unique_violation then null; end $$;
do $$ begin
  insert into public.answers (user_id, attempt_id, question_id, subject_id, client_key, correct)
    values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000a7', '5a000000-0000-0000-0000-0000000000e2', '5a000000-0000-0000-0000-000000000001', '0a000000-0000-4000-8000-000000000001', true);
  raise exception 'RLS TEST FAILED: client key reused';
exception when unique_violation then null; end $$;
-- topics are one row per subject, case-insensitively
do $$ begin
  insert into public.weak_topics (user_id, subject_id, topic) values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', '  atp ');
  raise exception 'RLS TEST FAILED: duplicate weak topic accepted';
exception when unique_violation then null; end $$;
-- shape checks: multiple choice needs 4 options and a right one; fill-ins have none
do $$ begin
  insert into public.questions (user_id, quiz_id, subject_id, ordinal, type, prompt, options_json, correct_index, answer, topic)
    values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000d1', '5a000000-0000-0000-0000-000000000001', 2, 'mcq', 'q', '["a","b","c"]', 0, 'a', 't');
  raise exception 'RLS TEST FAILED: 3-option question accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.questions (user_id, quiz_id, subject_id, ordinal, type, prompt, answer, topic)
    values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000d1', '5a000000-0000-0000-0000-000000000001', 2, 'mcq', 'q', 'a', 't');
  raise exception 'RLS TEST FAILED: multiple choice without options accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.weak_topics (user_id, subject_id, topic, chunk_ids) values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'many',
    array(select gen_random_uuid() from generate_series(1, 11)));
  raise exception 'RLS TEST FAILED: 11 remembered passages accepted';
exception when check_violation then null; end $$;
-- even the server can't link a B quiz, question or answer to A's rows (composite FKs)
do $$ begin
  insert into public.quizzes (user_id, subject_id, title, kind, requested, input_hash) values ('bbbbbbbb-0000-0000-0000-000000000002', '5a000000-0000-0000-0000-000000000001', 't', 'mcq', 5, 'h');
  raise exception 'RLS TEST FAILED: server put a B quiz in A subject';
exception when foreign_key_violation then null; end $$;
do $$ begin
  insert into public.answers (user_id, attempt_id, question_id, subject_id, client_key, correct)
    values ('bbbbbbbb-0000-0000-0000-000000000002', '5a000000-0000-0000-0000-0000000000a7', '5a000000-0000-0000-0000-0000000000e2', '5a000000-0000-0000-0000-000000000001', gen_random_uuid(), true);
  raise exception 'RLS TEST FAILED: server put a B answer on A attempt';
exception when foreign_key_violation then null; end $$;
-- caps: at most 20 questions in a quiz
insert into public.questions (user_id, quiz_id, subject_id, ordinal, type, prompt, answer, topic)
  select 'aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000d1', '5a000000-0000-0000-0000-000000000001', g, 'fill', 'q ____', 'a', 't' from generate_series(2, 19) g;
do $$ begin
  insert into public.questions (user_id, quiz_id, subject_id, ordinal, type, prompt, answer, topic)
    values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000d1', '5a000000-0000-0000-0000-000000000001', 0, 'fill', 'q', 'a', 't');
  raise exception 'RLS TEST FAILED: 21st question accepted';
exception when check_violation then null; end $$;
delete from public.questions where quiz_id = '5a000000-0000-0000-0000-0000000000d1' and ordinal >= 2;
-- caps: at most 50 attempts per quiz
insert into public.quiz_attempts (user_id, quiz_id, subject_id, order_json)
  select 'aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000d1', '5a000000-0000-0000-0000-000000000001', '[]' from generate_series(2, 50);
do $$ begin
  insert into public.quiz_attempts (user_id, quiz_id, subject_id, order_json) values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000d1', '5a000000-0000-0000-0000-000000000001', '[]');
  raise exception 'RLS TEST FAILED: 51st attempt accepted';
exception when check_violation then null; end $$;
delete from public.quiz_attempts where order_json = '[]'::jsonb;
reset role;

-- A reads own rows, but can't write any of them
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select pg_temp.check((select count(*) from public.quizzes) = 1, 'A sees own quiz');
select pg_temp.check((select count(*) from public.questions) = 2, 'A sees own questions');
select pg_temp.check((select count(*) from public.quiz_attempts) = 1, 'A sees own attempt');
select pg_temp.check((select count(*) from public.answers) = 1, 'A sees own answer');
select pg_temp.check((select count(*) from public.weak_topics) = 1, 'A sees own weak topic');
-- S3-2: A's cached quiz reply (with its answers) is invisible to A, even with every table
-- privilege granted (RLS alone: the cache has no student policy).
reset role;
insert into public.ai_cache (user_id, kind, input_hash, model, output_json)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'quiz', 'qh', 'openai/gpt-oss-120b', '{"questions":[{"answer":"Energy currency"}]}');
set role authenticated;
select pg_temp.check((select count(*) from public.ai_cache) = 0, 'A cannot read own cached quiz answers');
do $$ begin
  insert into public.quizzes (subject_id, title, kind, requested, input_hash) values ('5a000000-0000-0000-0000-000000000001', 't', 'mcq', 5, 'h');
  raise exception 'RLS TEST FAILED: student inserted a quiz directly';
exception when insufficient_privilege then null; end $$;
do $$ begin
  insert into public.answers (attempt_id, question_id, subject_id, client_key, correct)
    values ('5a000000-0000-0000-0000-0000000000a7', '5a000000-0000-0000-0000-0000000000e2', '5a000000-0000-0000-0000-000000000001', gen_random_uuid(), true);
  raise exception 'RLS TEST FAILED: student inserted an answer directly';
exception when insufficient_privilege then null; end $$;
do $$ begin
  insert into public.weak_topics (subject_id, topic) values ('5a000000-0000-0000-0000-000000000001', 'x');
  raise exception 'RLS TEST FAILED: student inserted a weak topic directly';
exception when insufficient_privilege then null; end $$;
update public.answers set correct = true;
update public.quiz_attempts set score = 5, total = 5, finished_at = now();
update public.weak_topics set cleared_at = now(), miss_count = 0;
update public.questions set answer = 'x';
delete from public.weak_topics;
delete from public.answers;
delete from public.quizzes;
select pg_temp.check((select not correct from public.answers), 'student cannot mark own answer right');
select pg_temp.check((select finished_at is null from public.quiz_attempts), 'student cannot finish an attempt directly');
select pg_temp.check((select cleared_at is null and miss_count = 1 from public.weak_topics), 'student cannot clear a weak topic directly');
select pg_temp.check((select count(*) from public.quizzes) + (select count(*) from public.answers) + (select count(*) from public.weak_topics) = 3, 'student cannot delete Step 3 rows directly');

-- B sees and changes none of it
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
select pg_temp.check((select count(*) from public.quizzes) + (select count(*) from public.questions) + (select count(*) from public.quiz_attempts)
  + (select count(*) from public.answers) + (select count(*) from public.weak_topics) = 0, 'B cannot see A quiz rows');
update public.weak_topics set miss_count = 99;
delete from public.quizzes;
reset role;
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select pg_temp.check((select miss_count from public.weak_topics) = 1, 'A weak topic unchanged by B');
select pg_temp.check((select count(*) from public.quizzes) = 1, 'A quiz not deleted by B');

-- ===== Step 3 part 2: chat messages (server-written, read-only to students) and retrieval
reset role;
insert into public.subjects (id, user_id, name, colour, emoji) values ('5b000000-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000002', 'B subject', 'sky', '🧬');
-- a question and its answer go in together (the answer points at the question)
insert into public.chat_messages (id, user_id, subject_id, role, kind, content, client_key, reply_to, citations_json, created_at) values
  ('5a000000-0000-0000-0000-0000000000d7', 'aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'user', 'question', 'What makes ATP?', '0c000000-0000-4000-8000-000000000001', null, '[]', now()),
  ('5a000000-0000-0000-0000-0000000000d8', 'aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'assistant', 'answer', 'Mitochondria make ATP. [1]', null, '5a000000-0000-0000-0000-0000000000d7',
    '[{"n":1,"chunkId":"5a000000-0000-0000-0000-0000000000c1","noteId":"5a000000-0000-0000-0000-0000000000a1","sourceId":null,"page":null,"label":"Cells (note)","quote":"Mitochondria make ATP"}]', now() + interval '1 millisecond');
-- shape checks
do $$ begin
  insert into public.chat_messages (user_id, subject_id, role, kind, content) values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'user', 'question', repeat('x', 501));
  raise exception 'RLS TEST FAILED: 501-character question accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.chat_messages (user_id, subject_id, role, kind, content) values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'assistant', 'answer', 'x');
  raise exception 'RLS TEST FAILED: answer without its question accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.chat_messages (user_id, subject_id, role, kind, content, reply_to) values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'user', 'answer', 'x', '5a000000-0000-0000-0000-0000000000d7');
  raise exception 'RLS TEST FAILED: student message with an answer kind accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.chat_messages (user_id, subject_id, role, kind, content, reply_to, citations_json) values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'assistant', 'answer', 'x', '5a000000-0000-0000-0000-0000000000d7',
    (select jsonb_agg(jsonb_build_object('n', g)) from generate_series(1, 13) g));
  raise exception 'RLS TEST FAILED: 13 citations accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.chat_messages (user_id, subject_id, role, kind, content, client_key) values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'user', 'question', 'again', '0c000000-0000-4000-8000-000000000001');
  raise exception 'RLS TEST FAILED: client key reused';
exception when unique_violation then null; end $$;
-- even the server can't put B's message in A's subject or under A's question (composite FKs)
do $$ begin
  insert into public.chat_messages (user_id, subject_id, role, kind, content) values ('bbbbbbbb-0000-0000-0000-000000000002', '5a000000-0000-0000-0000-000000000001', 'user', 'question', 'x');
  raise exception 'RLS TEST FAILED: server put a B message in A subject';
exception when foreign_key_violation then null; end $$;
do $$ begin
  insert into public.chat_messages (user_id, subject_id, role, kind, content, reply_to) values ('bbbbbbbb-0000-0000-0000-000000000002', '5b000000-0000-0000-0000-000000000001', 'assistant', 'answer', 'x', '5a000000-0000-0000-0000-0000000000d7');
  raise exception 'RLS TEST FAILED: server put a B answer under A question';
exception when foreign_key_violation then null; end $$;
-- cap: at most 1000 messages per subject
insert into public.chat_messages (user_id, subject_id, role, kind, content)
  select 'aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'user', 'question', 'filler' from generate_series(3, 1000);
do $$ begin
  insert into public.chat_messages (user_id, subject_id, role, kind, content) values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'user', 'question', 'one too many');
  raise exception 'RLS TEST FAILED: 1001st chat message accepted';
exception when check_violation then null; end $$;
delete from public.chat_messages where content = 'filler';
-- an embedding on A's passage (gte-small vectors are 384 numbers)
update public.chunks set embedding = array_fill(0.05::real, array[384])::extensions.vector where id = '5a000000-0000-0000-0000-0000000000c1';
reset role;

-- A reads own chat but can't write it
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select pg_temp.check((select count(*) from public.chat_messages) = 2, 'A sees own chat');
do $$ begin
  insert into public.chat_messages (subject_id, role, kind, content) values ('5a000000-0000-0000-0000-000000000001', 'user', 'question', 'direct');
  raise exception 'RLS TEST FAILED: student inserted a chat message directly';
exception when insufficient_privilege then null; end $$;
update public.chat_messages set content = 'forged', feedback = 'wrong';
delete from public.chat_messages;
select pg_temp.check((select count(*) from public.chat_messages where content = 'Mitochondria make ATP. [1]' and feedback is null) = 1, 'student cannot rewrite an answer');
select pg_temp.check((select count(*) from public.chat_messages) = 2, 'student cannot delete chat directly');
-- retrieval: A finds own passages by embedding and by keywords
select pg_temp.check((select count(*) from public.match_chunks('5a000000-0000-0000-0000-000000000001', array_fill(0.05::real, array[384])::extensions.vector, 6)) = 1, 'A matches own embedded passage');
select pg_temp.check((select similarity > 0.99 from public.match_chunks('5a000000-0000-0000-0000-000000000001', array_fill(0.05::real, array[384])::extensions.vector, 6)), 'cosine similarity of the same vector is 1');
select pg_temp.check((select count(*) from public.match_chunks('5a000000-0000-0000-0000-000000000001', array_fill(0.05::real, array[384])::extensions.vector, 1000)) <= 20, 'match_chunks caps the row count');
select pg_temp.check((select count(*) from public.search_chunks('5a000000-0000-0000-0000-000000000001', 'What do mitochondria make?', 30, false)) >= 1, 'A finds own passage by keywords');
select pg_temp.check((select count(*) from public.search_chunks('5a000000-0000-0000-0000-000000000001', 'What is the energy currency?', 30, false) where id = '5a000000-0000-0000-0000-0000000000c1') = 1, 'keyword search sees the embedded passage');
select pg_temp.check((select count(*) from public.search_chunks('5a000000-0000-0000-0000-000000000001', 'What is the energy currency?', 30, true) where id = '5a000000-0000-0000-0000-0000000000c1') = 0, 'unembedded-only search skips it');
select pg_temp.check((select count(*) from public.search_chunks('5a000000-0000-0000-0000-000000000001', 'the of and', 30, false)) = 0, 'a query of stop words finds nothing');
select pg_temp.check((select count(*) from public.search_chunks('5a000000-0000-0000-0000-000000000001', $q$') | ('x' & !'y$q$, 30, false)) >= 0, 'query syntax in the question is plain text');

-- B sees, finds and changes none of it
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
select pg_temp.check((select count(*) from public.chat_messages) = 0, 'B cannot see A chat');
select pg_temp.check((select count(*) from public.match_chunks('5a000000-0000-0000-0000-000000000001', array_fill(0.05::real, array[384])::extensions.vector, 6)) = 0, 'B cannot match A passages');
select pg_temp.check((select count(*) from public.search_chunks('5a000000-0000-0000-0000-000000000001', 'mitochondria ATP', 30, false)) = 0, 'B cannot search A passages');
update public.chat_messages set feedback = 'wrong';
delete from public.chat_messages;
reset role;
set role anon;
do $$ begin
  perform public.match_chunks('5a000000-0000-0000-0000-000000000001', array_fill(0.05::real, array[384])::extensions.vector, 6);
  raise exception 'RLS TEST FAILED: anon called match_chunks';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform public.search_chunks('5a000000-0000-0000-0000-000000000001', 'atp', 30, false);
  raise exception 'RLS TEST FAILED: anon called search_chunks';
exception when insufficient_privilege then null; end $$;
reset role;
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select pg_temp.check((select count(*) from public.chat_messages where feedback is null) = 2, 'A chat unchanged by B');

-- ===== Step 4 part 1: study sessions (server-written, read-only to students) and timer settings
-- Timer settings sit on the profile, which students update themselves, inside the stepper ranges.
update public.profiles set timer_focus_min = 30, timer_short_min = 7, timer_long_min = 20, timer_long_every = 3, timer_auto_start = true, focus_quiet = false;
select pg_temp.check((select timer_focus_min = 30 and timer_short_min = 7 and timer_long_every = 3 and timer_auto_start and not focus_quiet from public.profiles), 'A saves timer settings');
do $$ begin
  update public.profiles set timer_focus_min = 7;
  raise exception 'RLS TEST FAILED: a 7-minute focus default accepted (step 5)';
exception when check_violation then null; end $$;
do $$ begin
  update public.profiles set timer_focus_min = 125;
  raise exception 'RLS TEST FAILED: a 125-minute focus default accepted';
exception when check_violation then null; end $$;
do $$ begin
  update public.profiles set timer_short_min = 0;
  raise exception 'RLS TEST FAILED: a 0-minute short break accepted';
exception when check_violation then null; end $$;
do $$ begin
  update public.profiles set timer_long_every = 9;
  raise exception 'RLS TEST FAILED: a long break every 9 rounds accepted';
exception when check_violation then null; end $$;
-- B can't change A's timer settings
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
update public.profiles set timer_focus_min = 120 where user_id = 'aaaaaaaa-0000-0000-0000-000000000001';
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select pg_temp.check((select timer_focus_min from public.profiles) = 30, 'B cannot change A timer settings');

reset role;
insert into public.study_sessions (id, user_id, subject_id, kind, planned_sec, focused_sec, completed, started_at, ended_at, client_key) values
  ('5a000000-0000-0000-0000-000000000051', 'aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'focus', 1500, 1500, true, '2026-10-19 09:00+00', '2026-10-19 09:25+00', '0d000000-0000-4000-8000-000000000001'),
  ('5a000000-0000-0000-0000-000000000052', 'aaaaaaaa-0000-0000-0000-000000000001', null, 'short_break', 300, 300, true, '2026-10-19 09:25+00', '2026-10-19 09:30+00', '0d000000-0000-4000-8000-000000000002');
-- shape checks
do $$ begin
  insert into public.study_sessions (user_id, kind, planned_sec, focused_sec, completed, started_at, ended_at, client_key)
    values ('aaaaaaaa-0000-0000-0000-000000000001', 'focus', 1500, 59, false, '2026-10-19 10:00+00', '2026-10-19 10:01+00', gen_random_uuid());
  raise exception 'RLS TEST FAILED: a round under a minute was saved';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.study_sessions (user_id, kind, planned_sec, focused_sec, completed, started_at, ended_at, client_key)
    values ('aaaaaaaa-0000-0000-0000-000000000001', 'focus', 1500, 1500, true, '2026-10-19 10:00+00', '2026-10-19 10:10+00', gen_random_uuid());
  raise exception 'RLS TEST FAILED: more focused time than wall-clock time accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.study_sessions (user_id, kind, planned_sec, focused_sec, completed, started_at, ended_at, client_key)
    values ('aaaaaaaa-0000-0000-0000-000000000001', 'focus', 10860, 10860, true, '2026-10-19 10:00+00', '2026-10-19 14:00+00', gen_random_uuid());
  raise exception 'RLS TEST FAILED: a round over 180 minutes accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.study_sessions (user_id, kind, planned_sec, focused_sec, completed, started_at, ended_at, client_key)
    values ('aaaaaaaa-0000-0000-0000-000000000001', 'nap', 1500, 1500, true, '2026-10-19 10:00+00', '2026-10-19 10:30+00', gen_random_uuid());
  raise exception 'RLS TEST FAILED: unknown kind accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.study_sessions (user_id, kind, planned_sec, focused_sec, completed, started_at, ended_at, client_key)
    values ('aaaaaaaa-0000-0000-0000-000000000001', 'focus', 1500, 1500, true, '2026-10-19 11:00+00', '2026-10-19 11:30+00', '0d000000-0000-4000-8000-000000000001');
  raise exception 'RLS TEST FAILED: client key reused';
exception when unique_violation then null; end $$;
-- even the server can't log B's round under A's subject (composite FK)
do $$ begin
  insert into public.study_sessions (user_id, subject_id, kind, planned_sec, focused_sec, completed, started_at, ended_at, client_key)
    values ('bbbbbbbb-0000-0000-0000-000000000002', '5a000000-0000-0000-0000-000000000001', 'focus', 1500, 1500, true, '2026-10-19 10:00+00', '2026-10-19 10:30+00', gen_random_uuid());
  raise exception 'RLS TEST FAILED: server put a B round in an A subject';
exception when foreign_key_violation then null; end $$;
-- cap: at most 10,000 sessions per student
insert into public.study_sessions (user_id, kind, planned_sec, focused_sec, completed, started_at, ended_at, client_key)
  select 'aaaaaaaa-0000-0000-0000-000000000001', 'focus', 1500, 1500, true, '2026-01-01 00:00+00'::timestamptz + g * interval '1 hour', '2026-01-01 00:30+00'::timestamptz + g * interval '1 hour', gen_random_uuid()
  from generate_series(3, 10000) g;
do $$ begin
  insert into public.study_sessions (user_id, kind, planned_sec, focused_sec, completed, started_at, ended_at, client_key)
    values ('aaaaaaaa-0000-0000-0000-000000000001', 'focus', 1500, 1500, true, '2026-10-20 10:00+00', '2026-10-20 10:30+00', gen_random_uuid());
  raise exception 'RLS TEST FAILED: 10,001st study session accepted';
exception when check_violation then null; end $$;
delete from public.study_sessions where id not in ('5a000000-0000-0000-0000-000000000051', '5a000000-0000-0000-0000-000000000052');

-- A reads own sessions but can't write them
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select pg_temp.check((select count(*) from public.study_sessions) = 2, 'A sees own study sessions');
do $$ begin
  insert into public.study_sessions (kind, planned_sec, focused_sec, completed, started_at, ended_at, client_key)
    values ('focus', 1500, 1500, true, '2026-10-19 12:00+00', '2026-10-19 12:25+00', gen_random_uuid());
  raise exception 'RLS TEST FAILED: student inserted a study session directly';
exception when insufficient_privilege then null; end $$;
update public.study_sessions set focused_sec = 9000, planned_sec = 9000;
delete from public.study_sessions;
select pg_temp.check((select sum(focused_sec) from public.study_sessions) = 1800, 'student cannot rewrite or delete study sessions');
-- B sees and changes none of it
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
select pg_temp.check((select count(*) from public.study_sessions) = 0, 'B cannot see A study sessions');
update public.study_sessions set focused_sec = 60;
delete from public.study_sessions;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select pg_temp.check((select sum(focused_sec) from public.study_sessions) = 1800, 'A study sessions unchanged by B');

-- ===== Step 4 part 2: timetable slots (server-written, read-only to students) and the calendar link
reset role;
insert into public.subjects (id, user_id, name, colour, emoji) values ('5a000000-0000-0000-0000-0000000000b9', 'bbbbbbbb-0000-0000-0000-000000000002', 'B History', 'mint', '📜');
-- server (secret key, pinned to A) writes A's slots
insert into public.timetable_slots (id, user_id, subject_id, kind, title, location, tz, start_date, start_min, end_min, recurrence, repeat_until, skip_dates) values
  ('5a000000-0000-0000-0000-000000000071', 'aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'class', 'BIOL1001 Lecture', 'Room 2.14', 'Europe/London', '2026-10-19', 600, 660, 'weekly', '2026-12-14', array['2026-11-02']::date[]),
  ('5a000000-0000-0000-0000-000000000072', 'aaaaaaaa-0000-0000-0000-000000000001', null, 'other', null, null, 'Europe/London', '2026-10-20', 1380, 1440, 'none', null, '{}');
insert into public.timetable_slots (user_id, kind, tz, start_date, start_min, end_min, recurrence, source, import_uid, import_batch) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'class', 'Europe/London', '2026-10-21', 540, 600, 'weekly', 'import', 'k1', gen_random_uuid());
-- shape rules hold even for the server
do $$ begin
  insert into public.timetable_slots (user_id, kind, tz, start_date, start_min, end_min, recurrence) values ('aaaaaaaa-0000-0000-0000-000000000001', 'class', 'UTC', '2026-10-19', 600, 600, 'none');
  raise exception 'RLS TEST FAILED: slot ending at its start accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.timetable_slots (user_id, kind, tz, start_date, start_min, end_min, recurrence) values ('aaaaaaaa-0000-0000-0000-000000000001', 'class', 'UTC', '2026-10-19', 0, 721, 'none');
  raise exception 'RLS TEST FAILED: slot over 12 hours accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.timetable_slots (user_id, kind, tz, start_date, start_min, end_min, recurrence, skip_dates) values ('aaaaaaaa-0000-0000-0000-000000000001', 'class', 'UTC', '2026-10-19', 600, 660, 'none', array['2026-10-26']::date[]);
  raise exception 'RLS TEST FAILED: one-off slot with skipped weeks accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.timetable_slots (user_id, kind, tz, start_date, start_min, end_min, recurrence, source) values ('aaaaaaaa-0000-0000-0000-000000000001', 'class', 'UTC', '2026-10-19', 600, 660, 'none', 'import');
  raise exception 'RLS TEST FAILED: imported slot without import key accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.timetable_slots (user_id, kind, tz, start_date, start_min, end_min, recurrence, skip_dates)
    values ('aaaaaaaa-0000-0000-0000-000000000001', 'class', 'UTC', '2026-10-19', 600, 660, 'weekly', (select array_agg(date '2026-10-19' + 7 * g) from generate_series(1, 61) g));
  raise exception 'RLS TEST FAILED: 61 skipped weeks accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.timetable_slots (user_id, kind, tz, start_date, start_min, end_min, recurrence) values ('aaaaaaaa-0000-0000-0000-000000000001', 'class', E'Europe/London\r\nX-INJECTED:1', '2026-10-19', 600, 660, 'none');
  raise exception 'RLS TEST FAILED: zone name with a line break accepted (it goes into the feed''s TZID)';
exception when check_violation then null; end $$;
-- the server can't put A's slot in B's subject (composite FK)
do $$ begin
  insert into public.timetable_slots (user_id, subject_id, kind, tz, start_date, start_min, end_min, recurrence) values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000b9', 'class', 'UTC', '2026-10-19', 600, 660, 'none');
  raise exception 'RLS TEST FAILED: A slot in B subject accepted';
exception when foreign_key_violation then null; end $$;
-- the 300-slot cap holds in the database (live slots; Undo can't bring one back over it)
insert into public.timetable_slots (user_id, kind, tz, start_date, start_min, end_min, recurrence)
  select 'bbbbbbbb-0000-0000-0000-000000000002', 'study', 'UTC', date '2026-10-19' + g, 600, 660, 'none' from generate_series(1, 300) g;
do $$ begin
  insert into public.timetable_slots (user_id, kind, tz, start_date, start_min, end_min, recurrence) values ('bbbbbbbb-0000-0000-0000-000000000002', 'study', 'UTC', '2026-10-19', 600, 660, 'none');
  raise exception 'RLS TEST FAILED: 301st slot accepted';
exception when check_violation then null; end $$;
update public.timetable_slots set deleted_at = now() where id = (select id from public.timetable_slots where user_id = 'bbbbbbbb-0000-0000-0000-000000000002' limit 1);
insert into public.timetable_slots (user_id, kind, tz, start_date, start_min, end_min, recurrence) values ('bbbbbbbb-0000-0000-0000-000000000002', 'study', 'UTC', '2026-10-19', 600, 660, 'none');
do $$ begin
  update public.timetable_slots set deleted_at = null where user_id = 'bbbbbbbb-0000-0000-0000-000000000002' and deleted_at is not null;
  raise exception 'RLS TEST FAILED: Undo brought back a slot over the cap';
exception when check_violation then null; end $$;
-- with 300 live and 300 soft-deleted rows (a replace import's Undo window), an upsert that only
-- updates an existing slot is not refused by the 600-row backstop; a real new row still is
delete from public.timetable_slots where user_id = 'bbbbbbbb-0000-0000-0000-000000000002';
insert into public.timetable_slots (user_id, kind, tz, start_date, start_min, end_min, recurrence, deleted_at)
  select 'bbbbbbbb-0000-0000-0000-000000000002', 'study', 'UTC', date '2026-10-19' + g, 600, 660, 'none', case when g > 300 then now() end from generate_series(1, 600) g;
insert into public.timetable_slots (id, user_id, kind, tz, start_date, start_min, end_min, recurrence)
  select id, user_id, kind, tz, start_date, 700, 760, recurrence from public.timetable_slots
  where user_id = 'bbbbbbbb-0000-0000-0000-000000000002' and deleted_at is null limit 5
  on conflict (id) do update set start_min = excluded.start_min, end_min = excluded.end_min;
select pg_temp.check((select count(*) from public.timetable_slots where user_id = 'bbbbbbbb-0000-0000-0000-000000000002' and start_min = 700) = 5, 'upsert updates are not counted as new rows by the backstop');
update public.timetable_slots set deleted_at = now() where id = (select id from public.timetable_slots where user_id = 'bbbbbbbb-0000-0000-0000-000000000002' and deleted_at is null limit 1);
do $$ begin
  insert into public.timetable_slots (user_id, kind, tz, start_date, start_min, end_min, recurrence) values ('bbbbbbbb-0000-0000-0000-000000000002', 'study', 'UTC', '2026-10-19', 600, 660, 'none');
  raise exception 'RLS TEST FAILED: 601st row accepted';
exception when check_violation then null; end $$;
delete from public.timetable_slots where user_id = 'bbbbbbbb-0000-0000-0000-000000000002';
-- the calendar link: the token must match its hash
insert into public.calendar_links (user_id, token, token_hash) values
  ('aaaaaaaa-0000-0000-0000-000000000001', repeat('a', 43), encode(sha256(convert_to(repeat('a', 43), 'UTF8')), 'hex'));
do $$ begin
  insert into public.calendar_links (user_id, token, token_hash) values ('bbbbbbbb-0000-0000-0000-000000000002', repeat('b', 43), repeat('0', 64));
  raise exception 'RLS TEST FAILED: calendar token with a wrong hash accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.calendar_links (user_id, token, token_hash) values ('bbbbbbbb-0000-0000-0000-000000000002', 'short', encode(sha256(convert_to('short', 'UTF8')), 'hex'));
  raise exception 'RLS TEST FAILED: short calendar token accepted';
exception when check_violation then null; end $$;

-- A reads own slots but can't write them; nobody can read the link (the test granted every privilege, so this is RLS alone)
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select pg_temp.check((select count(*) from public.timetable_slots) = 3, 'A sees own slots');
do $$ begin
  insert into public.timetable_slots (kind, tz, start_date, start_min, end_min, recurrence) values ('class', 'UTC', '2026-10-19', 600, 660, 'none');
  raise exception 'RLS TEST FAILED: student inserted a slot directly';
exception when insufficient_privilege then null; end $$;
update public.timetable_slots set start_min = 0, end_min = 1440;
delete from public.timetable_slots;
select pg_temp.check((select count(*) from public.timetable_slots where start_min = 600 and end_min = 660) = 1, 'student cannot rewrite or delete slots');
select pg_temp.check((select count(*) from public.calendar_links) = 0, 'A cannot read own calendar link');
do $$ begin
  insert into public.calendar_links (user_id, token, token_hash) values ('aaaaaaaa-0000-0000-0000-000000000001', repeat('c', 43), encode(sha256(convert_to(repeat('c', 43), 'UTF8')), 'hex'));
  raise exception 'RLS TEST FAILED: student wrote a calendar link';
exception when insufficient_privilege then null; end $$;
-- B sees and changes none of it
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
select pg_temp.check((select count(*) from public.timetable_slots) = 0, 'B cannot see A slots');
select pg_temp.check((select count(*) from public.calendar_links) = 0, 'B cannot see A calendar link');
update public.timetable_slots set title = 'pwned';
delete from public.timetable_slots;
update public.calendar_links set token = repeat('z', 43);
delete from public.calendar_links;
do $$ begin
  insert into public.timetable_slots (user_id, kind, tz, start_date, start_min, end_min, recurrence) values ('aaaaaaaa-0000-0000-0000-000000000001', 'class', 'UTC', '2026-10-19', 600, 660, 'none');
  raise exception 'RLS TEST FAILED: B inserted a slot owned by A';
exception when insufficient_privilege then null; end $$;
reset role;
select pg_temp.check((select count(*) from public.timetable_slots where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and title is distinct from 'pwned') = 3, 'A slots unchanged by B');
select pg_temp.check((select token from public.calendar_links where user_id = 'aaaaaaaa-0000-0000-0000-000000000001') = repeat('a', 43), 'A calendar link unchanged by B');
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';

-- ===== Phase 2: reading scans (source_pages, photo sets, the scan quota, exam date range)
reset role;
-- The server records a photo set and a scanned PDF's pages for A.
insert into public.sources (id, user_id, subject_id, file_name, kind, size_bytes, storage_path, extract_status, page_count)
  values ('5a000000-0000-0000-0000-0000000000b2', 'aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'Week 3 notes', 'photos', 0,
          'aaaaaaaa-0000-0000-0000-000000000001/5a000000-0000-0000-0000-0000000000b2/photos', 'no_text', 2);
insert into public.source_pages (user_id, source_id, page, status, text, image_path, image_bytes) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000b2', 1, 'read', 'Osmosis moves water',
   'aaaaaaaa-0000-0000-0000-000000000001/5a000000-0000-0000-0000-0000000000b2/page-1-0123456789ab.jpg', 1000),
  ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000b2', 2, 'waiting', '', null, 0);
insert into public.ai_usage (user_id, day, kind, count) values ('aaaaaaaa-0000-0000-0000-000000000001', current_date, 'scan', 1);
-- Even the server can't point a page at a picture outside the owner's folder for that source,
-- give a waiting page text, store more than 8,000 characters, or a page outside 1..500.
do $$ begin
  insert into public.source_pages (user_id, source_id, page, image_path) values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000b2', 3,
    'bbbbbbbb-0000-0000-0000-000000000002/5a000000-0000-0000-0000-0000000000b2/page-3-0123456789ab.jpg');
  raise exception 'RLS TEST FAILED: page picture outside own folder accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.source_pages (user_id, source_id, page, image_path) values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000b2', 3,
    'aaaaaaaa-0000-0000-0000-000000000001/5a000000-0000-0000-0000-0000000000b1/page-3-0123456789ab.jpg');
  raise exception 'RLS TEST FAILED: page picture in another source folder accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.source_pages (user_id, source_id, page, status, text) values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000b2', 3, 'waiting', 'sneaky');
  raise exception 'RLS TEST FAILED: waiting page with text accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.source_pages (user_id, source_id, page, status, text) values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000b2', 3, 'read', repeat('x', 8001));
  raise exception 'RLS TEST FAILED: page text over 8,000 characters accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.source_pages (user_id, source_id, page) values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000b2', 501);
  raise exception 'RLS TEST FAILED: page 501 accepted';
exception when check_violation then null; end $$;
-- A page can't hang off another student's source (composite FK).
do $$ begin
  insert into public.source_pages (user_id, source_id, page) values ('bbbbbbbb-0000-0000-0000-000000000002', '5a000000-0000-0000-0000-0000000000b2', 3);
  raise exception 'RLS TEST FAILED: B page attached to A source';
exception when foreign_key_violation then null; end $$;
do $$ begin
  insert into public.sources (user_id, subject_id, file_name, kind, size_bytes, storage_path)
    values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'x.png', 'png', 1, 'aaaaaaaa-0000-0000-0000-000000000001/x.png');
  raise exception 'RLS TEST FAILED: unknown source kind accepted';
exception when check_violation then null; end $$;
-- Exam dates stay in a sane range (security follow-up P2-2).
do $$ begin
  update public.subjects set exam_date = '1900-01-01' where id = '5a000000-0000-0000-0000-000000000001';
  raise exception 'RLS TEST FAILED: exam date 1900 accepted';
exception when check_violation then null; end $$;
do $$ begin
  update public.subjects set exam_date = '2200-01-01' where id = '5a000000-0000-0000-0000-000000000001';
  raise exception 'RLS TEST FAILED: exam date 2200 accepted';
exception when check_violation then null; end $$;
update public.subjects set exam_date = '2027-01-20' where id = '5a000000-0000-0000-0000-000000000001';
update public.subjects set exam_date = null where id = '5a000000-0000-0000-0000-000000000001';

set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select pg_temp.check((select count(*) from public.source_pages) = 2, 'A sees own pages');
-- A can't write page rows or the lock directly (the server does it, after its checks).
do $$ begin
  insert into public.source_pages (source_id, page) values ('5a000000-0000-0000-0000-0000000000b2', 3);
  raise exception 'RLS TEST FAILED: student inserted a page';
exception when insufficient_privilege then null; end $$;
update public.source_pages set text = 'forged', status = 'read' where page = 2;
update public.sources set scan_run_id = gen_random_uuid(), scan_run_at = now() where id = '5a000000-0000-0000-0000-0000000000b2';
do $$ begin
  insert into public.ai_usage (kind, count) values ('scan', 0);
  raise exception 'RLS TEST FAILED: student wrote the scan quota';
exception when insufficient_privilege then null; end $$;
reset role;
select pg_temp.check((select text from public.source_pages where page = 2 and source_id = '5a000000-0000-0000-0000-0000000000b2') = '', 'student cannot forge page text');
select pg_temp.check((select scan_run_id is null from public.sources where id = '5a000000-0000-0000-0000-0000000000b2'), 'student cannot set the reading lock');

-- B sees and changes none of it
set role authenticated;
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
select pg_temp.check((select count(*) from public.source_pages) = 0, 'B cannot see A pages');
update public.source_pages set text = 'pwned';
delete from public.source_pages;
reset role;
select pg_temp.check((select count(*) from public.source_pages where text = 'pwned') = 0 and (select count(*) from public.source_pages) = 2, 'A pages unchanged by B');
-- Deleting the source deletes its pages.
insert into public.sources (id, user_id, subject_id, file_name, kind, size_bytes, storage_path)
  values ('5a000000-0000-0000-0000-0000000000b3', 'aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'tmp', 'photos', 0,
          'aaaaaaaa-0000-0000-0000-000000000001/5a000000-0000-0000-0000-0000000000b3/photos');
insert into public.source_pages (user_id, source_id, page) values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-0000000000b3', 1);
delete from public.sources where id = '5a000000-0000-0000-0000-0000000000b3';
select pg_temp.check((select count(*) from public.source_pages where source_id = '5a000000-0000-0000-0000-0000000000b3') = 0, 'source delete removes its pages');
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';

-- ===== Phase 2: podcast episodes (server-written, read-only to students)
reset role;
insert into public.podcast_episodes (id, user_id, subject_id, title, length, lines_json, line_count, word_count, sources_json, input_hash)
  values ('5a000000-0000-0000-0000-0000000000d1', 'aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'Talking through cells', 'standard',
          '[{"n":1,"speaker":"sam","kind":"frame","text":"Hi, I''m Sam.","cites":[]}]', 1, 4,
          '[{"kind":"note","id":"5a000000-0000-0000-0000-0000000000a1","title":"Cells","unit":"page","range":null,"scan":false}]', 'h');
insert into public.ai_usage (user_id, day, kind, count) values ('aaaaaaaa-0000-0000-0000-000000000001', current_date, 'podcast', 1);
-- Even the server can't attach an episode to another student's subject, store an unknown length,
-- more than 100 lines, a line count that doesn't match, more than 5 sources or an 81-character title.
do $$ begin
  insert into public.podcast_episodes (user_id, subject_id, title, length, lines_json, line_count, word_count, input_hash)
    values ('bbbbbbbb-0000-0000-0000-000000000002', '5a000000-0000-0000-0000-000000000001', 't', 'quick', '[{}]', 1, 1, 'h');
  raise exception 'RLS TEST FAILED: B episode attached to A subject';
exception when foreign_key_violation then null; end $$;
do $$ begin
  insert into public.podcast_episodes (user_id, subject_id, title, length, lines_json, line_count, word_count, input_hash)
    values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 't', 'long', '[{}]', 1, 1, 'h');
  raise exception 'RLS TEST FAILED: unknown podcast length accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.podcast_episodes (user_id, subject_id, title, length, lines_json, line_count, word_count, input_hash)
    values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 't', 'quick', (select jsonb_agg('{}'::jsonb) from generate_series(1, 101)), 100, 1, 'h');
  raise exception 'RLS TEST FAILED: 101 podcast lines accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.podcast_episodes (user_id, subject_id, title, length, lines_json, line_count, word_count, input_hash)
    values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 't', 'quick', '[{}, {}]', 1, 1, 'h');
  raise exception 'RLS TEST FAILED: podcast line count mismatch accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.podcast_episodes (user_id, subject_id, title, length, lines_json, line_count, word_count, sources_json, input_hash)
    values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 't', 'quick', '[{}]', 1, 1, '[{},{},{},{},{},{}]', 'h');
  raise exception 'RLS TEST FAILED: 6 podcast sources accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.podcast_episodes (user_id, subject_id, title, length, lines_json, line_count, word_count, input_hash)
    values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', repeat('x', 81), 'quick', '[{}]', 1, 1, 'h');
  raise exception 'RLS TEST FAILED: 81-character podcast title accepted';
exception when check_violation then null; end $$;
-- 50 episodes per subject, deleted ones included.
insert into public.podcast_episodes (user_id, subject_id, title, length, lines_json, line_count, word_count, input_hash, deleted_at)
  select 'aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'x', 'quick', '[{}]', 1, 1, 'cap', now() from generate_series(1, 49);
do $$ begin
  insert into public.podcast_episodes (user_id, subject_id, title, length, lines_json, line_count, word_count, input_hash)
    values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 't', 'quick', '[{}]', 1, 1, 'h');
  raise exception 'RLS TEST FAILED: 51st podcast episode accepted';
exception when check_violation then null; end $$;
delete from public.podcast_episodes where input_hash = 'cap';

set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select pg_temp.check((select count(*) from public.podcast_episodes) = 1, 'A sees own episode');
select pg_temp.check((select count from public.ai_usage where kind = 'podcast') = 1, 'A sees own podcast quota');
-- A can't write episodes or the quota directly (the server does it, after its checks).
do $$ begin
  insert into public.podcast_episodes (subject_id, title, length, lines_json, line_count, word_count, input_hash)
    values ('5a000000-0000-0000-0000-000000000001', 't', 'quick', '[{}]', 1, 1, 'h');
  raise exception 'RLS TEST FAILED: student inserted an episode';
exception when insufficient_privilege then null; end $$;
-- No update or delete policy: these change nothing (renames and deletes go through the server).
update public.podcast_episodes set title = 'forged';
delete from public.podcast_episodes;
do $$ begin
  insert into public.ai_usage (kind, count) values ('podcast', 0);
  raise exception 'RLS TEST FAILED: student wrote the podcast quota';
exception when insufficient_privilege then null; end $$;
reset role;
select pg_temp.check((select title from public.podcast_episodes where id = '5a000000-0000-0000-0000-0000000000d1') = 'Talking through cells', 'student cannot rename or delete an episode directly');

-- B sees and changes none of it (10_rls grants every privilege, so RLS alone must stop B).
set role authenticated;
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
select pg_temp.check((select count(*) from public.podcast_episodes) = 0, 'B cannot see A episodes');
select pg_temp.check((select count(*) from public.ai_usage where kind = 'podcast') = 0, 'B cannot see A podcast quota');
update public.podcast_episodes set title = 'pwned';
delete from public.podcast_episodes;
do $$ begin
  insert into public.podcast_episodes (user_id, subject_id, title, length, lines_json, line_count, word_count, input_hash)
    values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'sneaky', 'quick', '[{}]', 1, 1, 'h');
  raise exception 'RLS TEST FAILED: B inserted an episode for A';
exception when insufficient_privilege then null; end $$;
reset role;
select pg_temp.check((select count(*) from public.podcast_episodes where title = 'pwned') = 0 and (select count(*) from public.podcast_episodes) = 1, 'A episodes unchanged by B');
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';

reset role;
-- Long recordings (recording-notes.md 6): jobs are server-written, read-only to students, one per student.
insert into public.recording_jobs (id, user_id, subject_id, name, day, part_count, part_secs, total_sec, total_bytes)
  values ('5a000000-0000-0000-0000-0000000000e1', 'aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'Lecture 5', current_date, 3, '[600, 600, 300]', 1500, 3000000);
do $$ begin
  insert into public.recording_jobs (user_id, subject_id, name, day, part_count, part_secs, total_sec, total_bytes)
    values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'Second', current_date, 1, '[60]', 60, 1000);
  raise exception 'RLS TEST FAILED: a second recording job for the same student accepted';
exception when unique_violation then null; end $$;
do $$ begin
  update public.recording_jobs set total_sec = 7201 where id = '5a000000-0000-0000-0000-0000000000e1';
  raise exception 'RLS TEST FAILED: a recording over 2 hours accepted';
exception when check_violation then null; end $$;
do $$ begin
  update public.recording_jobs set part_count = 4 where id = '5a000000-0000-0000-0000-0000000000e1';
  raise exception 'RLS TEST FAILED: part count not matching part_secs accepted';
exception when check_violation then null; end $$;
do $$ begin
  update public.recording_jobs set parts_done = 4 where id = '5a000000-0000-0000-0000-0000000000e1';
  raise exception 'RLS TEST FAILED: more parts done than parts accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.recording_jobs (user_id, subject_id, name, day, part_count, part_secs, total_sec, total_bytes)
    values ('bbbbbbbb-0000-0000-0000-000000000002', '5a000000-0000-0000-0000-000000000001', 'Not my subject', current_date, 1, '[60]', 60, 1000);
  raise exception 'RLS TEST FAILED: a recording job on another student''s subject accepted';
exception when foreign_key_violation then null; end $$;
do $$ begin
  update public.recording_jobs set source = 'url' where id = '5a000000-0000-0000-0000-0000000000e1';
  raise exception 'RLS TEST FAILED: a job source other than recorded/file accepted';
exception when check_violation then null; end $$;
do $$ begin
  update public.recording_jobs set total_bytes = 402653185 where id = '5a000000-0000-0000-0000-0000000000e1';
  raise exception 'RLS TEST FAILED: a job over 384 MB accepted';
exception when check_violation then null; end $$;
do $$ begin
  update public.recording_jobs set spent_sec = -1 where id = '5a000000-0000-0000-0000-0000000000e1';
  raise exception 'RLS TEST FAILED: negative spent listening time accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into public.upload_log (user_id, bytes, kind) values ('aaaaaaaa-0000-0000-0000-000000000001', 0, 'other');
  raise exception 'RLS TEST FAILED: an upload_log kind other than source/recording accepted';
exception when check_violation then null; end $$;
select pg_temp.check((select column_default from information_schema.columns where table_schema = 'public' and table_name = 'upload_log' and column_name = 'kind') like '%source%', 'upload_log rows are source uploads unless marked');
-- Listening time: taken atomically up to the day's cap, given back, never below 0.
select pg_temp.check(public.ai_audio_reserve('aaaaaaaa-0000-0000-0000-000000000001', current_date - 2, 7000, 7200), 'listening time reserved');
select pg_temp.check(not public.ai_audio_reserve('aaaaaaaa-0000-0000-0000-000000000001', current_date - 2, 300, 7200), 'listening time past the cap refused');
select public.ai_audio_refund('aaaaaaaa-0000-0000-0000-000000000001', current_date - 2, 9000);
select pg_temp.check((select audio_seconds from public.ai_usage where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and kind = 'audio' and day = current_date - 2) = 0, 'listening time refund stops at 0');
delete from public.ai_usage where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and kind = 'audio' and day = current_date - 2;
-- Security review (long recordings): a student can't wind back their own listening time, and B can't
-- see or touch A's (RLS: ai_usage has only a read policy).
select pg_temp.check(public.ai_audio_reserve('aaaaaaaa-0000-0000-0000-000000000001', current_date - 3, 3600, 7200), 'listening time reserved for the RLS check');
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
update public.ai_usage set audio_seconds = 0 where kind = 'audio' and day = current_date - 3;
delete from public.ai_usage where kind = 'audio' and day = current_date - 3;
select pg_temp.check((select audio_seconds from public.ai_usage where kind = 'audio' and day = current_date - 3) = 3600, 'A sees own listening time');
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
select pg_temp.check((select count(*) from public.ai_usage where kind = 'audio' and day = current_date - 3) = 0, 'B cannot see A listening time');
update public.ai_usage set audio_seconds = 0 where kind = 'audio';
reset role;
select pg_temp.check((select audio_seconds from public.ai_usage where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and kind = 'audio' and day = current_date - 3) = 3600, 'students cannot change listening time');
delete from public.ai_usage where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and kind = 'audio' and day = current_date - 3;
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select pg_temp.check((select count(*) from public.recording_jobs) = 1, 'A sees own recording job');
do $$ begin
  insert into public.recording_jobs (subject_id, name, day, part_count, part_secs, total_sec, total_bytes)
    values ('5a000000-0000-0000-0000-000000000001', 'Forged', current_date, 1, '[60]', 60, 1000);
  raise exception 'RLS TEST FAILED: student created a recording job';
exception when insufficient_privilege then null; end $$;
-- No update or delete policy: these change nothing (Stop and Continue go through the server).
update public.recording_jobs set parts_done = 3, driver = 'forged';
delete from public.recording_jobs;
do $$ begin
  perform public.ai_audio_reserve('aaaaaaaa-0000-0000-0000-000000000001', current_date, 1, 7200);
  raise exception 'RLS TEST FAILED: student called ai_audio_reserve';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform public.ai_audio_refund('aaaaaaaa-0000-0000-0000-000000000001', current_date, 1);
  raise exception 'RLS TEST FAILED: student called ai_audio_refund';
exception when insufficient_privilege then null; end $$;
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
select pg_temp.check((select count(*) from public.recording_jobs) = 0, 'B cannot see A recording jobs');
update public.recording_jobs set status = 'summary';
delete from public.recording_jobs;
do $$ begin
  insert into public.recording_jobs (user_id, subject_id, name, day, part_count, part_secs, total_sec, total_bytes)
    values ('aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 'sneaky', current_date, 1, '[60]', 60, 1000);
  raise exception 'RLS TEST FAILED: B inserted a recording job for A';
exception when insufficient_privilege then null; end $$;
set role anon;
select pg_temp.check((select count(*) from public.recording_jobs) = 0, 'anon cannot see recording jobs');
reset role;
select pg_temp.check((select count(*) from public.recording_jobs) = 1 and (select parts_done = 0 and driver is null and status = 'uploading' from public.recording_jobs where id = '5a000000-0000-0000-0000-0000000000e1'), 'A recording job unchanged by students');
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';

-- ===== anon sees nothing
reset request.jwt.claim.sub;
set role anon;
select pg_temp.check((select count(*) from public.subjects) = 0, 'anon cannot see subjects');

-- ===== back to A: data untouched
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select pg_temp.check((select title from public.notes) = 'Cells', 'A note unchanged by B');
select pg_temp.check((select count(*) from public.subjects) = 1, 'A subject not deleted by B');
select pg_temp.check((select count(*) from storage.objects) = 1, 'A file not deleted by B');
select pg_temp.check((select front from public.flashcards where id = '5a000000-0000-0000-0000-0000000000f1') = 'What is ATP?', 'A card unchanged by B');
select pg_temp.check((select count(*) from public.card_reviews) = 1, 'A review not deleted by B');
select pg_temp.check((select graph_json from public.mindmaps) = '{"version":1,"nodes":[]}'::jsonb, 'A mindmap unchanged by B');

-- deleting the note keeps the card and its quote, clearing the links
delete from public.notes where id = '5a000000-0000-0000-0000-0000000000a1';
select pg_temp.check((select note_id is null and chunk_id is null and source_quote is not null from public.flashcards where id = '5a000000-0000-0000-0000-0000000000f1'), 'card survives note delete');
select pg_temp.check((select note_id is null and chunk_id is null and source_quote is not null from public.questions where id = '5a000000-0000-0000-0000-0000000000e1'), 'question survives note delete');
select pg_temp.check((select citations_json->0->>'quote' = 'Mitochondria make ATP' from public.chat_messages where role = 'assistant'), 'chat answer keeps its quote after the note is deleted');

-- deleting a subject cascades to notes, sources, chunks
delete from public.subjects where id = '5a000000-0000-0000-0000-000000000001';
select pg_temp.check((select count(*) from public.notes) + (select count(*) from public.sources) + (select count(*) from public.chunks)
  + (select count(*) from public.flashcards) + (select count(*) from public.card_reviews) + (select count(*) from public.mindmaps)
  + (select count(*) from public.quizzes) + (select count(*) from public.questions) + (select count(*) from public.quiz_attempts)
  + (select count(*) from public.answers) + (select count(*) from public.weak_topics) + (select count(*) from public.chat_messages)
  + (select count(*) from public.source_pages) + (select count(*) from public.podcast_episodes) + (select count(*) from public.recording_jobs) = 0, 'subject delete cascades');
-- slots stay after their subject is deleted, as "No subject"
select pg_temp.check((select count(*) from public.timetable_slots where subject_id is null) = 3, 'slots survive subject delete as No subject');
-- study time stays after its subject is deleted, as "No subject"
select pg_temp.check((select count(*) from public.study_sessions where subject_id is null) = 2, 'study sessions survive subject delete as No subject');

reset role;
-- Notes from a recording: its own quota row (kind 'audio'), written by the server only.
insert into public.ai_usage (user_id, day, kind, count) values ('aaaaaaaa-0000-0000-0000-000000000001', current_date, 'audio', 1);
do $$ begin
  insert into public.ai_usage (user_id, day, kind, count) values ('aaaaaaaa-0000-0000-0000-000000000001', current_date - 1, 'video', 1);
  raise exception 'RLS TEST FAILED: unknown quota kind accepted';
exception when check_violation then null; end $$;
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select pg_temp.check((select count from public.ai_usage where kind = 'audio') = 1, 'A sees own recording quota');
do $$ begin
  insert into public.ai_usage (kind, count) values ('audio', 0);
  raise exception 'RLS TEST FAILED: student wrote the recording quota';
exception when insufficient_privilege then null; end $$;
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
select pg_temp.check((select count(*) from public.ai_usage where kind = 'audio') = 0, 'B cannot see A recording quota');
reset role;
-- deleting a user removes their profile
delete from auth.users where id = 'aaaaaaaa-0000-0000-0000-000000000001';
select pg_temp.check((select count(*) from public.profiles where user_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 0, 'account delete cascades');
select pg_temp.check((select count(*) from public.study_sessions where user_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 0, 'account delete removes study sessions');

select pg_temp.check((select count(*) from public.timetable_slots where user_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 0, 'account delete removes slots');
select pg_temp.check((select count(*) from public.calendar_links where user_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 0, 'account delete removes the calendar link');
select pg_temp.check((select count(*) from public.recording_jobs where user_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 0, 'account delete removes recording jobs');

select 'ALL RLS TESTS PASSED' as result;
