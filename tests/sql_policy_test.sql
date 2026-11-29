-- اختبار سياسات الخادم: كل حالة إما «يُقبل» أو «يُرفض». أي خروج عن المتوقع يوقف التشغيل بخطأ.
\set ON_ERROR_STOP 1
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.events to authenticated;
grant select, insert, update, delete on public.profiles to authenticated;
insert into auth.users values ('00000000-0000-0000-0000-0000000000a1'), ('00000000-0000-0000-0000-0000000000a2'), ('00000000-0000-0000-0000-0000000000a3'), ('00000000-0000-0000-0000-0000000000a4');
insert into public.profiles values ('00000000-0000-0000-0000-0000000000a1', 'aya'), ('00000000-0000-0000-0000-0000000000a2', 'asst'), ('00000000-0000-0000-0000-0000000000a3', 'parent');

create or replace function public.t_ok(label text, q text) returns void language plpgsql as $$
begin
  execute q; raise notice 'PASS (قُبل): %', label;
exception when insufficient_privilege or check_violation then raise exception 'FAIL: كان يجب قبول «%» لكنه رُفض: %', label, sqlerrm;
end $$;
create or replace function public.t_deny(label text, q text) returns void language plpgsql as $$
begin
  begin execute q; exception when insufficient_privilege or check_violation then raise notice 'PASS (رُفض): %', label; return; end;
  raise exception 'FAIL: كان يجب رفض «%» لكنه قُبل', label;
end $$;
create or replace function public.t_zero(label text, q text) returns void language plpgsql as $$
declare n int;
begin
  begin execute q; get diagnostics n = row_count; exception when insufficient_privilege then raise notice 'PASS (رُفض): %', label; return; end;
  if n <> 0 then raise exception 'FAIL: «%» أثّر في % صف', label, n; end if;
  raise notice 'PASS (0 صفوف): %', label;
end $$;
grant execute on function public.t_ok(text, text), public.t_deny(text, text), public.t_zero(text, text) to authenticated;

-- مولّد صف حدث متسق (payload يطابق الأعمدة)
create or replace function public.ev(id text, by text, type text, child text, extra jsonb default '{}') returns text language sql immutable as $$
  select format('insert into public.events(id, ts, day, by, child, type, payload) values (%L, 1, %L, %L, %L, %L, %L::jsonb)',
    id, '2026-11-05', by, child, type,
    (jsonb_build_object('id', id, 'by', by, 'type', type, 'ts', 1, 'day', '2026-11-05') || case when child is null then '{}'::jsonb else jsonb_build_object('child', child) end || extra)::text)
$$;
grant execute on function public.ev(text, text, text, text, jsonb) to authenticated;

-- ===== آية =====
set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a1'; set role authenticated;
select t_ok('آية: ملاحظة', ev('aya-note', 'aya', 'note', 'c1', '{"text":"x"}'));
select t_ok('آية: تلوين', ev('aya-color', 'aya', 'color', 'c1', '{"page":570,"color":"green"}'));
select t_ok('آية: قرار', ev('aya-dec', 'aya', 'decision', 'c1', '{"kind":"pause"}'));
select t_deny('آية: باسم المساعدة', ev('aya-as-asst', 'asst', 'note', 'c1', '{"text":"x"}'));
reset role;

-- ===== المساعدة =====
set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a2'; set role authenticated;
select t_ok('المساعدة: ملاحظة', ev('asst-note', 'asst', 'note', 'c1', '{"text":"x"}'));
select t_ok('المساعدة: نتيجة بعيد', ev('asst-out', 'asst', 'outcome', 'c1', '{"page":570,"step":"far","result":"clean"}'));
select t_ok('المساعدة: بطاقة تسليم', ev('asst-ho', 'asst', 'handoff', 'c1', '{"key":"k","to":"aya","items":[]}'));
select t_deny('المساعدة: باسم آية', ev('asst-as-aya', 'aya', 'note', 'c1', '{"text":"x"}'));
select t_deny('المساعدة: تلوين', ev('asst-color', 'asst', 'color', 'c1', '{"page":570,"color":"green"}'));
select t_deny('المساعدة: حفظ جديد', ev('asst-new', 'asst', 'new_page', 'c1', '{"page":542,"linesFrom":1,"linesTo":15}'));
select t_deny('المساعدة: قرار', ev('asst-dec', 'asst', 'decision', 'c1', '{"kind":"pause"}'));
select t_deny('المساعدة: فحص خميس', ev('asst-exam', 'asst', 'outcome', 'c1', '{"page":570,"step":"exam","result":"clean"}'));
select t_deny('المساعدة: فحص ولي أمر', ev('asst-pexam', 'asst', 'outcome', 'c1', '{"page":570,"step":"far","result":"clean","parent":true}'));
select t_deny('المساعدة: payload يخالف العمود', format('insert into public.events(id, ts, day, by, child, type, payload) values (%L, 1, %L, %L, %L, %L, %L::jsonb)', 'asst-mismatch', '2026-11-05', 'asst', 'c1', 'note', '{"id":"asst-mismatch","by":"aya","type":"note","child":"c1"}'));
select t_deny('المساعدة: child مخالف', format('insert into public.events(id, ts, day, by, child, type, payload) values (%L, 1, %L, %L, %L, %L, %L::jsonb)', 'asst-mischild', '2026-11-05', 'asst', 'c1', 'note', '{"id":"asst-mischild","by":"asst","type":"note","child":"c2"}'));
-- التراجع (LM0101-01): سجل «مسموم» target=معرّفه لا يفتح باب التراجع عن سجل آية
select t_ok('المساعدة: تراجع عن سجلها', ev('asst-undo-own', 'asst', 'undo', 'c1', '{"target":"asst-note"}'));
select t_ok('المساعدة: ملاحظة بحقل target إضافي', ev('poison', 'asst', 'note', 'c1', '{"text":"x","target":"poison"}'));
select t_deny('المساعدة: تراجع عن سجل آية', ev('asst-undo-aya', 'asst', 'undo', 'c1', '{"target":"aya-color"}'));
select t_deny('المساعدة: تراجع عن هدف غير موجود', ev('asst-undo-none', 'asst', 'undo', 'c1', '{"target":"no-such-id"}'));
select t_deny('المساعدة: تراجع عن تراجع', ev('asst-undo-undo', 'asst', 'undo', 'c1', '{"target":"asst-undo-own"}'));
select t_zero('المساعدة: حذف السجلات', 'delete from public.events');
select t_zero('المساعدة: تعديل by', $q$update public.events set by = 'aya' where by = 'asst'$q$);
select t_deny('المساعدة: إضافة دور لنفسها', $q$insert into public.profiles values ('00000000-0000-0000-0000-0000000000a4', 'aya')$q$);
select t_zero('المساعدة: ترقية دورها', $q$update public.profiles set role = 'aya'$q$);
reset role;

-- ===== آية تتراجع عن سجل المساعدة =====
set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a1'; set role authenticated;
select t_ok('آية: تراجع عن سجل المساعدة', ev('aya-undo-asst', 'aya', 'undo', 'c1', '{"target":"asst-out"}'));
reset role;

-- ===== ولي الأمر =====
set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a3'; set role authenticated;
select t_ok('ولي الأمر: فحص شهري', ev('par-exam', 'parent', 'outcome', 'c1', '{"page":570,"step":"exam","result":"clean","parent":true}'));
select t_ok('ولي الأمر: ملاحظة', ev('par-note', 'parent', 'note', 'c1', '{"text":"x"}'));
select t_deny('ولي الأمر: قرار', ev('par-dec', 'parent', 'decision', 'c1', '{"kind":"pause"}'));
select t_deny('ولي الأمر: نتيجة معلمة', ev('par-out', 'parent', 'outcome', 'c1', '{"page":570,"step":"far","result":"clean"}'));
select t_deny('ولي الأمر: تراجع عن سجل آية', ev('par-undo-aya', 'parent', 'undo', 'c1', '{"target":"aya-note"}'));
reset role;

-- ===== حساب بلا دور =====
set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a4'; set role authenticated;
select t_deny('حساب بلا دور: ملاحظة', ev('nop-note', 'aya', 'note', 'c1', '{"text":"x"}'));
reset role;

-- ===== القراءة (LM0121-R2-01): الأدوار الثلاثة تقرأ؛ حساب بلا دور لا يقرأ؛ سحب الدور يمنع القراءة بالجلسة نفسها =====
create or replace function public.t_reads(label text, want int) returns void language plpgsql as $$
declare n int; begin select count(*) into n from public.events;
  if n <> want then raise exception 'FAIL: %: قرأ % صفاً بدل %', label, n, want; end if;
  raise notice 'PASS (قراءة % صفاً): %', n, label; end $$;
grant execute on function public.t_reads(text, int) to authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a1'; set role authenticated; select t_reads('آية تقرأ كل السجلات', 11); reset role;
set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a2'; set role authenticated; select t_reads('المساعدة تقرأ كل السجلات', 11); reset role;
set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a3'; set role authenticated; select t_reads('ولي الأمر يقرأ كل السجلات', 11); reset role;
set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a4'; set role authenticated; select t_reads('حساب مصادَق بلا دور لا يقرأ شيئاً', 0); reset role;
delete from public.profiles where user_id = '00000000-0000-0000-0000-0000000000a3';
set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a3'; set role authenticated; select t_reads('سُحب دور ولي الأمر: لا قراءة بالجلسة نفسها', 0); reset role;
insert into public.profiles values ('00000000-0000-0000-0000-0000000000a3', 'parent');
set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a3'; set role authenticated; select t_reads('أُعيد الدور: تعود القراءة', 11); reset role;

-- ===== السجل النهائي كما يتوقعه الاختبار =====
do $$ declare n int; begin
  select count(*) into n from public.events; 
  if n <> 11 then raise exception 'FAIL: عدد الصفوف % بدل 11', n; end if;
  if exists (select 1 from public.events where id = 'asst-undo-aya') then raise exception 'FAIL: تراجع المساعدة عن آية موجود'; end if;
  raise notice 'PASS: عدد الصفوف النهائي 11 (كل المقبول فقط) ولا تعديل ولا حذف';
end $$;

-- ===== 0.17: مقطع اليوم ورموز الأجهزة =====
grant usage on schema public to anon;
grant select, insert, update, delete on public.daily_passage to authenticated;
grant select, insert, update, delete on public.device_codes to authenticated, anon;
do $$
declare code text; n int; c text;
begin
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true); set local role authenticated;
  perform public.t_ok('آية تكتب مقطع اليوم', $q$insert into public.daily_passage(child,day,page,line_from,line_to,by) values ('c3',current_date,591,1,4,'aya')$q$);
  perform public.t_ok('آية تعدّل مقطع اليوم', $q$update public.daily_passage set line_to = 6 where child = 'c3'$q$);
  perform public.t_deny('آية لا تكتب باسم المساعدة', $q$insert into public.daily_passage(child,day,page,line_from,line_to,by) values ('c1',current_date,562,1,15,'asst')$q$);
  perform public.t_deny('آية لا تصدر رمز جهاز', $q$select public.create_device_code('c3')$q$);
  select count(*) into n from public.device_codes; if n <> 0 then raise exception 'FAIL: آية ترى جدول الرموز'; end if;
  reset role;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a3', true); set local role authenticated;
  perform public.t_deny('ولي الأمر لا يكتب مقطعاً', $q$insert into public.daily_passage(child,day,page,line_from,line_to,by) values ('c2',current_date,562,1,15,'aya')$q$);
  perform public.t_zero('ولي الأمر لا يعدّل مقطعاً', $q$update public.daily_passage set line_to = 15$q$);
  perform public.t_zero('لا حذف للمقاطع', $q$delete from public.daily_passage$q$);
  code := public.create_device_code('c3');
  if code !~ '^[A-HJKMNP-TV-Z2-9]{16}$' then raise exception 'FAIL: صيغة الرمز %', code; end if;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true); set local role anon;
  select count(*), min(t.child) into n, c from public.passage_for_device(substr(code,1,4) || '-' || lower(substr(code,5))) t;
  if n <> 1 or c <> 'c3' then raise exception 'FAIL: جهاز الطفل لم يقرأ مقطعه (%)', n; end if;
  select count(*) into n from public.passage_for_device('AAAAAAAAAAAAAAAA'); if n <> 0 then raise exception 'FAIL: رمز خاطئ قرأ'; end if;
  select count(*) into n from public.passage_for_device(null); if n <> 0 then raise exception 'FAIL: رمز فارغ قرأ'; end if;
  select count(*) into n from public.device_codes; if n <> 0 then raise exception 'FAIL: الجهاز يرى جدول الرموز'; end if;
  perform public.t_deny('جهاز الطفل لا يصدر رمزاً', $q$select public.create_device_code('c1')$q$);
  reset role;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a3', true); set local role authenticated;
  perform public.create_device_code('c3');
  reset role; set local role anon;
  select count(*) into n from public.passage_for_device(code); if n <> 0 then raise exception 'FAIL: الرمز القديم ما زال يعمل بعد إصدار جديد'; end if;
  reset role;
  raise notice 'PASS: مقطع اليوم ورموز الأجهزة (13 فحصاً)';
end $$;

-- ===== 0.19: تسجيلات الأطفال (الطفل يرسل، ولي الأمر يوافق، آية أو المساعدة تحكم) =====
grant select, insert, update, delete on public.recordings, public.recording_chunks to authenticated, anon;
do $$
declare code text; code1 text; rid uuid; rid2 uuid; st text; n int; small text := encode(decode(repeat('ab', 100), 'hex'), 'base64'); big text := encode(decode(repeat('cd', 524288), 'hex'), 'base64');
begin
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a3', true); set local role authenticated;
  code := public.create_device_code('c3'); code1 := public.create_device_code('c1');
  reset role;
  perform set_config('request.jwt.claim.sub', '', true); set local role anon;
  select x.id, x.status into rid, st from public.recording_begin(code, 'sub_test_0001', 86, 1, 9, 'memorization', current_date, 'audio/webm', 524388, 2) x;
  if st <> 'uploading' then raise exception 'FAIL: بداية الرفع %', st; end if;
  select x.id into rid2 from public.recording_begin(code, 'sub_test_0001', 86, 1, 9, 'memorization', current_date, 'audio/webm', 524388, 2) x;
  if rid2 <> rid then raise exception 'FAIL: إعادة البدء أنشأت تسجيلاً ثانياً'; end if;
  begin perform public.recording_chunk(code, rid, 0, small); raise exception 'FAIL: قُبلت قطعة وسطى ناقصة'; exception when sqlstate '22023' then null; end;
  st := public.recording_chunk(code, rid, 1, small); if st <> 'uploading' then raise exception 'FAIL: اكتمل قبل أوانه'; end if;
  st := public.recording_chunk(code, rid, 0, big); if st <> 'awaiting' then raise exception 'FAIL: بعد اكتمال الرفع %', st; end if;
  begin perform public.recording_chunk(code1, rid, 0, small); raise exception 'FAIL: رمز طفل آخر وصل إلى التسجيل'; exception when sqlstate '22023' then null; end;
  select count(*) into n from public.recording_verdicts(code1); if n <> 0 then raise exception 'FAIL: رمز طفل آخر قرأ الأحكام'; end if;
  begin perform * from public.recording_begin('AAAAAAAAAAAAAAAA', 'sub_test_0002', 86, 1, 9, 'memorization', current_date, 'audio/webm', 1, 1); raise exception 'FAIL: رمز خاطئ رفع'; exception when sqlstate '28000' then null; end;
  begin perform * from public.recording_begin(code, 'sub_test_0003', 86, 1, 9, 'memorization', current_date, 'audio/webm', 600000, 1); raise exception 'FAIL: قُبل حجم لا يطابق عدد القطع'; exception when sqlstate '22023' then null; end;
  select count(*) into n from public.recordings; if n <> 0 then raise exception 'FAIL: الجهاز يقرأ جدول التسجيلات'; end if;
  perform public.t_deny('الجهاز لا يحكم', format('select public.judge_recording(%L, %L, null, null)', rid, 'again'));
  perform public.t_deny('الجهاز لا يوافق', format('select public.approve_recording(%L, true)', rid));
  reset role;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true); set local role authenticated;
  select count(*) into n from public.recordings; if n <> 0 then raise exception 'FAIL: آية رأت تسجيلاً قبل موافقة ولي الأمر'; end if;
  select count(*) into n from public.recording_chunks; if n <> 0 then raise exception 'FAIL: آية سمعت تسجيلاً قبل موافقة ولي الأمر'; end if;
  perform public.t_deny('آية لا توافق', format('select public.approve_recording(%L, true)', rid));
  perform public.t_zero('آية لا تعدّل التسجيلات مباشرة', $q$update public.recordings set status = 'pending'$q$);
  reset role;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a3', true); set local role authenticated;
  select count(*) into n from public.recording_chunks where recording_id = rid; if n <> 2 then raise exception 'FAIL: ولي الأمر لا يسمع ما ينتظره'; end if;
  perform public.t_deny('ولي الأمر لا يحكم', format('select public.judge_recording(%L, %L, null, null)', rid, 'again'));
  perform public.approve_recording(rid, true);
  reset role;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', true); set local role authenticated;
  select count(*) into n from public.recording_chunks where recording_id = rid; if n <> 2 then raise exception 'FAIL: المساعدة لا تسمع ما وافق عليه ولي الأمر'; end if;
  begin perform public.judge_recording(rid, 'by-heart', null, null); raise exception 'FAIL: «من حفظه» بلا تقدير التلاوة'; exception when sqlstate '22023' then null; end;
  perform public.judge_recording(rid, 'by-heart', 'correct', 'ممتاز');
  select count(*) into n from public.recording_chunks; if n <> 0 then raise exception 'FAIL: الصوت باقٍ بعد الحكم'; end if;
  reset role;
  set local role anon;
  select x.status || '/' || x.recitation || '/' || x.judged_by into st from public.recording_verdicts(code) x;
  if st <> 'by-heart/correct/asst' then raise exception 'FAIL: الحكم عند الجهاز %', st; end if;
  reset role;
  -- سقف الصوت المنتظر 150 ميغابايت للخادم كله
  reset role;
  insert into public.recordings (child, client_id, surah, from_ayah, to_ayah, kind, day, mime, bytes, chunks, status)
    select 'c2', 'sub_fill_' || lpad(g::text, 4, '0'), 67, 1, 5, 'memorization', current_date, 'audio/webm', 12582912, 24, 'pending' from generate_series(1, 12) g;
  set local role anon;
  begin perform * from public.recording_begin(code, 'sub_test_cap1', 86, 1, 9, 'memorization', current_date, 'audio/webm', 6291457, 13); raise exception 'FAIL: تجاوز سقف الصوت المنتظر'; exception when sqlstate '53400' then null; end;
  perform * from public.recording_begin(code, 'sub_test_cap2', 86, 1, 9, 'memorization', current_date, 'audio/webm', 6291456, 12);
  reset role;
  raise notice 'PASS: تسجيلات الأطفال (22 فحصاً)';
end $$;

-- ===== 0.20: النسخة الأسبوعية (ولي الأمر يسجّل البصمة، والقراءة بالرمز وحده، وبلا سجل الأسماء) =====
grant select, insert, update, delete on public.backup_keys to authenticated, anon;
do $$
declare tok text := 'test-backup-token'; n int; st timestamptz;
begin
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true); set local role authenticated;
  perform public.t_deny('آية لا تسجّل مفتاح النسخة', format('select public.set_backup_key(%L)', encode(sha256(convert_to(tok, 'UTF8')), 'hex')));
  perform public.t_deny('آية لا ترى حالة النسخة', 'select * from public.backup_status()');
  reset role;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a3', true); set local role authenticated;
  perform public.set_backup_key(encode(sha256(convert_to(tok, 'UTF8')), 'hex'));
  select count(*) into n from public.backup_keys; if n <> 0 then raise exception 'FAIL: ولي الأمر يقرأ جدول المفاتيح مباشرة'; end if;
  reset role;
  insert into public.events(id, ts, day, by, child, type, payload) values ('bk-names', 99, '2026-12-05', 'parent', null, 'names', '{"names":{"c1":"x"}}');
  perform set_config('request.jwt.claim.sub', '', true); set local role anon;
  begin perform * from public.backup_events('wrong', null, null, 10); raise exception 'FAIL: رمز خاطئ قرأ النسخة'; exception when sqlstate '28000' then null; end;
  begin perform * from public.backup_events(encode(sha256(convert_to(tok, 'UTF8')), 'hex'), null, null, 10); raise exception 'FAIL: البصمة نفسها قرأت النسخة'; exception when sqlstate '28000' then null; end;
  select count(*) into n from public.backup_events(tok, null, null, 1000) x where x.type = 'names'; if n <> 0 then raise exception 'FAIL: سجل الأسماء في النسخة'; end if;
  select count(*) into n from public.backup_events(tok, null, null, 1000); if n = 0 then raise exception 'FAIL: النسخة فارغة'; end if;
  select count(*) into n from public.backup_keys; if n <> 0 then raise exception 'FAIL: الزائر يقرأ جدول المفاتيح'; end if;
  reset role;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a3', true); set local role authenticated;
  select s.last_read_at into st from public.backup_status() s; if st is null then raise exception 'FAIL: لم تُسجَّل آخر قراءة'; end if;
  reset role;
  raise notice 'PASS: النسخة الأسبوعية (9 فحوص)';
end $$;

-- ===== 0.21: مفتاح التفسير للأدوار الثلاثة وحدها =====
insert into public.tafsir_key (id, key) values (1, repeat('ab', 32)) on conflict (id) do nothing;
do $$
declare n int;
begin
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true); set local role authenticated;
  select count(*) into n from public.tafsir_key; if n <> 1 then raise exception 'FAIL: آية لا تقرأ مفتاح التفسير'; end if;
  perform public.t_zero('آية لا تغيّر المفتاح', $q$update public.tafsir_key set key = repeat('cd', 32)$q$);
  reset role;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', true); set local role authenticated;
  select count(*) into n from public.tafsir_key; if n <> 1 then raise exception 'FAIL: المساعدة لا تقرأ مفتاح التفسير'; end if;
  reset role;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a3', true); set local role authenticated;
  select count(*) into n from public.tafsir_key; if n <> 1 then raise exception 'FAIL: ولي الأمر لا يقرأ مفتاح التفسير'; end if;
  reset role;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a4', true); set local role authenticated;
  select count(*) into n from public.tafsir_key; if n <> 0 then raise exception 'FAIL: حساب بلا دور قرأ المفتاح'; end if;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true); set local role anon;
  perform public.t_deny('الزائر وجهاز الطفل لا يقرآن المفتاح', 'select count(*) from public.tafsir_key');
  reset role;
  raise notice 'PASS: مفتاح التفسير (6 فحوص)';
end $$;

-- ===== 0.22: سطر رفاق التحفة برمز الجهاز =====
do $$
declare code text; n int; r record;
begin
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a3', true); set local role authenticated;
  code := public.create_device_code('c1');
  reset role;
  perform set_config('request.jwt.claim.sub', '', true); set local role anon;
  perform public.tuhfa_progress_put(code, 5, 16, 'الإخفاء', 12, current_date);
  perform public.tuhfa_progress_put(code, 6, 16, 'النون والميم المشددتان', 15, current_date - 100);
  perform public.t_deny('الجهاز لا يقرأ الأسطر', 'select count(*) from public.tuhfa_progress');
  begin perform public.tuhfa_progress_put('AAAAAAAAAAAAAAAA', 1, 16, 'x', 1, current_date); raise exception 'FAIL: رمز خاطئ كتب سطراً'; exception when sqlstate '28000' then null; end;
  begin perform public.tuhfa_progress_put(code, 17, 16, 'x', 1, current_date); raise exception 'FAIL: منجز أكثر من المجموع'; exception when check_violation then null; end;
  reset role;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', true); set local role authenticated;
  select * into r from public.tuhfa_progress where child = 'c1';
  if r.done <> 6 or r.last_section <> 'النون والميم المشددتان' or r.day <> current_date then raise exception 'FAIL: السطر عند المساعدة %', row_to_json(r); end if;
  select count(*) into n from public.tuhfa_progress; if n <> 1 then raise exception 'FAIL: أكثر من سطر لطفل واحد'; end if;
  perform public.t_zero('المساعدة لا تعدّل السطر', $q$update public.tuhfa_progress set done = 0$q$);
  reset role;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a4', true); set local role authenticated;
  select count(*) into n from public.tuhfa_progress; if n <> 0 then raise exception 'FAIL: حساب بلا دور قرأ السطر'; end if;
  reset role;
  raise notice 'PASS: سطر رفاق التحفة (8 فحوص)';
end $$;

-- ===== 0.23: بصائر =====
-- صفوف ملء السقف من كتلة التسجيلات تُزال أولاً، فلا يمنع السقفُ تسجيلَ الشرح هنا
delete from public.recordings where client_id like 'sub_fill_%';
do $$
declare code text; code3 text; n int; aid uuid; rid uuid; st jsonb; small text := encode(decode(repeat('ab', 100), 'hex'), 'base64'); done boolean;
begin
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a3', true); set local role authenticated;
  code := public.create_device_code('c2'); code3 := public.create_device_code('c3');
  perform public.basair_review_set(86, 'abcdef0123456789', 'approved', null);
  begin perform public.basair_audio_begin(86, 1, 9, 'audio/webm', 100, 1); raise exception 'FAIL: ولي الأمر سجّل شرحاً'; exception when insufficient_privilege then null; end;
  reset role;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', true); set local role authenticated;
  begin perform public.basair_review_set(86, 'abcdef0123456789', 'flagged', 'x'); raise exception 'FAIL: المساعدة اعتمدت'; exception when insufficient_privilege then null; end;
  perform public.t_zero('المساعدة لا تغيّر الاعتماد مباشرة', $q$update public.basair_review set status = 'flagged'$q$);
  reset role;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true); set local role authenticated;
  aid := public.basair_audio_begin(86, 1, 9, 'audio/webm', 100, 1);
  done := public.basair_audio_chunk(aid, 0, small); if not done then raise exception 'FAIL: الشرح لم يكتمل'; end if;
  aid := public.basair_audio_begin(86, 1, 9, 'audio/webm', 100, 1); perform public.basair_audio_chunk(aid, 0, small);
  select count(*) into n from public.basair_audio where surah = 86 and from_ayah = 1 and to_ayah = 9; if n <> 1 then raise exception 'FAIL: الشرح الجديد لم يحل محل القديم (%)', n; end if;
  begin perform public.basair_audio_begin(86, 1, 9, 'audio/webm', 600000, 1); raise exception 'FAIL: حجم لا يطابق القطع'; exception when sqlstate '22023' then null; end;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true); set local role anon;
  st := public.basair_state(code);
  if st->>'child' <> 'c2' or st->>'key' is null or jsonb_array_length(st->'reviews') <> 1 or jsonb_array_length(st->'audio') <> 1 then raise exception 'FAIL: حالة الجهاز %', st; end if;
  if length(public.basair_audio_get(code, aid, 0)) = 0 then raise exception 'FAIL: الجهاز لم يقرأ الشرح'; end if;
  perform public.basair_log_put(code, replace('[{"id":"bx-86-1-9-20261205-passed-1","day":"2026-12-05","surah":86,"from":1,"to":9,"track":"contemplator","kind":"passed","correct":4,"total":5}]', '2026-12-05', current_date::text)::jsonb);
  perform public.basair_log_put(code, replace('[{"id":"bx-86-1-9-20261205-passed-1","day":"2026-12-05","surah":86,"from":1,"to":9,"track":"contemplator","kind":"passed","correct":4,"total":5}]', '2026-12-05', current_date::text)::jsonb);
  begin perform public.basair_log_put(code, replace('[{"id":"bx-bad-000001","day":"2026-12-05","surah":86,"from":1,"to":9,"track":"explorer","kind":"passed","correct":6,"total":5}]', '2026-12-05', current_date::text)::jsonb); raise exception 'FAIL: صحيح أكثر من المجموع'; exception when check_violation then null; end;
  begin perform public.basair_state('AAAAAAAAAAAAAAAA'); raise exception 'FAIL: رمز خاطئ قرأ الحالة'; exception when sqlstate '28000' then null; end;
  perform public.t_deny('الجهاز لا يقرأ السجل', 'select count(*) from public.basair_log');
  perform public.t_deny('الجهاز لا يقرأ قطع الشرح مباشرة', 'select count(*) from public.basair_audio_chunks');
  select x.id into rid from public.recording_begin(code3, 'bx-ex-86-1-9-0001', 86, 1, 9, 'explain', current_date, 'audio/webm', 100, 1) x;
  perform public.recording_chunk(code3, rid, 0, small);
  reset role;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a3', true); set local role authenticated;
  perform public.approve_recording(rid, true);
  reset role;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true); set local role authenticated;
  select count(*) into n from public.basair_log where child = 'c2'; if n <> 1 then raise exception 'FAIL: السطر المكرر دخل مرتين (%)', n; end if;
  begin perform public.judge_recording(rid, 'again', null, null); raise exception 'FAIL: حكم حفظ على شرح'; exception when sqlstate '22023' then null; end;
  perform public.judge_recording(rid, 'heard', null, 'أحسنت');
  select count(*) into n from public.recording_chunks where recording_id = rid; if n <> 0 then raise exception 'FAIL: صوت الشرح بقي بعد السماع'; end if;
  reset role;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a4', true); set local role authenticated;
  select count(*) into n from public.basair_log; if n <> 0 then raise exception 'FAIL: حساب بلا دور قرأ السجل'; end if;
  select count(*) into n from public.basair_review; if n <> 0 then raise exception 'FAIL: حساب بلا دور قرأ الاعتماد'; end if;
  reset role;
  raise notice 'PASS: بصائر (17 فحصاً)';
end $$;

-- ===== 0.24: إصلاحات المراجعة المستقلة =====
delete from public.recordings where child = 'c1';
do $$
declare c1 text; c2 text; n int; small text := encode(decode(repeat('ab', 100), 'hex'), 'base64'); big int := 2097153;
  row text := '[{"id":"bx-67-1-5-20261205-passed-1","day":"%s","surah":67,"from":1,"to":5,"track":"contemplator","kind":"passed","correct":4,"total":5}]';
begin
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a3', true); set local role authenticated;
  c1 := public.create_device_code('c1'); c2 := public.create_device_code('c2');
  reset role;
  perform set_config('request.jwt.claim.sub', '', true); set local role anon;
  perform public.basair_log_put(c1, format(row, current_date)::jsonb);
  perform public.basair_log_put(c2, format(row, current_date)::jsonb);
  begin perform public.basair_log_put(c1, format(row, '9999-12-31')::jsonb); raise exception 'FAIL: يوم في المستقبل البعيد'; exception when sqlstate '22023' then null; end;
  begin perform public.basair_log_put(c1, format(row, current_date - 30)::jsonb); raise exception 'FAIL: يوم قديم'; exception when sqlstate '22023' then null; end;
  begin perform public.basair_log_put(c1, replace('[{"id":"bx-bad-ayah-0001","day":"2026-12-05","surah":114,"from":1,"to":200,"track":"explorer","kind":"listened"}]', '2026-12-05', current_date::text)::jsonb); raise exception 'FAIL: آية خارج السورة'; exception when sqlstate '22023' then null; end;
  begin perform public.basair_log_put(c1, replace('[{"id":"bx-bad-surah-001","day":"2026-12-05","surah":2,"from":1,"to":5,"track":"explorer","kind":"listened"}]', '2026-12-05', current_date::text)::jsonb); raise exception 'FAIL: سورة خارج بصائر'; exception when sqlstate '22023' then null; end;
  begin
    for n in 1..5 loop
      perform public.basair_log_put(c1, (select jsonb_agg(jsonb_build_object('id', 'bx-flood-' || n || '-' || g, 'day', current_date, 'surah', 67, 'from', 1, 'to', 5, 'track', 'contemplator', 'kind', 'failed', 'correct', 0, 'total', 5)) from generate_series(1, 50) g));
    end loop;
    raise exception 'FAIL: لا سقف يومي للسجل';
  exception when sqlstate '53400' then null; end;
  begin perform public.recording_begin(c1, 'bx-ex-big-000001', 67, 1, 5, 'explain', current_date, 'audio/webm', big, 5); raise exception 'FAIL: شرح فوق 2 ميغابايت'; exception when sqlstate '22023' then null; end;
  begin
    for n in 1..6 loop perform public.recording_begin(c1, 'sub_cap_c1_' || n, 67, 1, 5, 'memorization', current_date, 'audio/webm', 12582912, 24); end loop;
    raise exception 'FAIL: طفل واحد تجاوز 60 ميغابايت';
  exception when sqlstate '53400' then null; end;
  reset role;
  select count(*) into n from public.basair_log where id = 'bx-67-1-5-20261205-passed-1'; if n <> 2 then raise exception 'FAIL: سطر الكبيرين المتطابق لم يدخل لكليهما (%)', n; end if;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true); set local role authenticated;
  begin execute 'truncate public.basair_log'; raise exception 'FAIL: آية فرّغت السجل'; exception when insufficient_privilege then null; end;
  begin execute 'truncate public.events'; raise exception 'FAIL: حساب فرّغ السجلات'; exception when insufficient_privilege then null; end;
  begin execute 'delete from public.basair_review'; raise exception 'FAIL: حذف مباشر من الاعتماد'; exception when insufficient_privilege then null; end;
  reset role;
  set local role anon;
  begin execute 'truncate public.profiles'; raise exception 'FAIL: الزائر فرّغ الأدوار'; exception when insufficient_privilege then null; end;
  reset role;
  delete from public.recordings where client_id like 'sub_cap_%';
  raise notice 'PASS: إصلاحات المراجعة (12 فحصاً)';
end $$;
