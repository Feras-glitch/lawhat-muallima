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
