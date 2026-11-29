"""0.19: تسجيلات الأطفال عبر الخادم — ولي الأمر يوافق، وآية أو المساعدة تحكم، والصوت يُنزَّل قطعةً قطعة."""
import asyncio, pathlib, os, json, threading, http.server, socketserver, functools
from playwright.async_api import async_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent
BROWSER_OPTS = {'executable_path': '/usr/bin/google-chrome', 'args': ['--no-sandbox']} if os.path.exists('/usr/bin/google-chrome') and not os.environ.get('CI') else {'args': ['--no-sandbox']}


class Q(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass


socketserver.TCPServer.allow_reuse_address = True
results = []


def ok(name, cond, data=None):
    results.append(name)
    assert cond, f'FAIL {name}: {json.dumps(data, ensure_ascii=False, default=str)[:1500]}'
    print('PASS', name, json.dumps(data, ensure_ascii=False, default=str)[:170] if data is not None else '')


# خادم وهمي يحاكي سياسات الخادم: المعلمتان لا تريان ما ينتظر ولي الأمر أو ما رفضه
MOCK = """(role) => { window.setNow = iso => { Store.settings.timeOffset = Date.parse(iso) - Date.now(); };
  Sync.schedule = () => {}; Sync.switchTo('https://mock.invalid', 'pubkey'); Sync.st().needReconcile = false; Sync.st().reconciledAt = Date.now();
  Store.settings.sbRole = role; Store.settings.sbSession = { sid: Sync.sid(), access_token: 't' }; Store.saveSettings();
  Sync.refresh = async () => true; Sync.serverRole = async () => Store.settings.sbRole;
  const id = n => '00000000-0000-4000-8000-00000000000' + n;
  const now = new Date().toISOString();
  window.__recs = [
    { id: id(1), child: 'c3', surah: 86, from_ayah: 1, to_ayah: 9, kind: 'memorization', day: '2026-12-05', mime: 'audio/webm;codecs=opus', bytes: 524290, chunks: 2, status: 'pending', recitation: null, note: null, judged_by: null, judged_at: null, created_at: now },
    { id: id(2), child: 'c1', surah: 67, from_ayah: 1, to_ayah: 7, kind: 'memorization', day: '2026-12-05', mime: 'audio/webm', bytes: 3, chunks: 1, status: 'awaiting', recitation: null, note: null, judged_by: null, judged_at: null, created_at: now },
    { id: id(3), child: 'c2', surah: 67, from_ayah: 1, to_ayah: 7, kind: 'memorization', day: '2026-12-05', mime: 'audio/webm', bytes: 3, chunks: 1, status: 'awaiting', recitation: null, note: null, judged_by: null, judged_at: null, created_at: now },
    { id: id(4), child: 'c2', surah: 67, from_ayah: 8, to_ayah: 12, kind: 'revision', day: '2026-12-04', mime: 'audio/webm', bytes: 3, chunks: 1, status: 'by-heart', recitation: 'mistakes', note: 'انتبه للمدود', judged_by: 'asst', judged_at: now, created_at: now },
    { id: id(5), child: 'c1', surah: 67, from_ayah: 8, to_ayah: 12, kind: 'revision', day: '2026-12-04', mime: 'audio/webm', bytes: 3, chunks: 1, status: 'declined', recitation: null, note: null, judged_by: null, judged_at: null, created_at: now }];
  window.__calls = []; window.__fail = 0;
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => body, headers: { get: () => '0-0/0' } });
  window.fetch = async (u, o) => { u = String(u); o = o || {};
    if (u.includes('/rest/v1/recordings?')) { window.__calls.push(['list', u]); const r = Store.settings.sbRole;
      return reply(200, window.__recs.filter(x => x.status !== 'uploading' && (r === 'parent' || !['awaiting', 'declined'].includes(x.status))).map(x => ({ ...x }))); }
    if (u.includes('/rest/v1/recording_chunks?')) { window.__calls.push(['chunk', u]); const m = /idx=eq\\.(\\d+)/.exec(u); const i = +m[1];
      return reply(200, [{ data: '\\\\x' + (i === 0 ? '61'.repeat(4) : '62') }]); }
    if (u.includes('/rpc/judge_recording') || u.includes('/rpc/approve_recording')) { window.__calls.push([u.split('/rpc/')[1], JSON.parse(o.body)]); return reply(window.__fail || 204, null); }
    return reply(200, []); }; }"""


async def main():
    httpd = socketserver.TCPServer(('127.0.0.1', 0), functools.partial(Q, directory=str(ROOT / 'dist')))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    port = httpd.server_address[1]
    errors = []
    async with async_playwright() as p:
        b = await p.chromium.launch(**BROWSER_OPTS)

        async def fresh(role):
            ctx = await b.new_context(viewport={'width': 360, 'height': 740}, locale='ar', timezone_id='Africa/Cairo')
            pg = await ctx.new_page()
            pg.on('pageerror', lambda e: errors.append(str(e)))
            await pg.goto(f'http://127.0.0.1:{port}/index.html'); await pg.wait_for_function('Store.raw && Store.idbOk')
            await pg.evaluate(f"({MOCK})({json.dumps(role)})")
            await pg.evaluate(f"App.setRole({json.dumps(role)})")
            await pg.evaluate("(async () => { await Sync.run(); UI.rerender(); })()")
            return pg

        card = "(() => { const c = document.querySelector('#recordings-card'); return c ? { h: c.querySelector('h2').textContent, btns: [...c.querySelectorAll('button')].map(x => x.textContent), text: c.textContent, view: App.view } : null; })()"

        # ---- آية: ما وافق عليه ولي الأمر وحده
        pg = await fresh('aya')
        r = await pg.evaluate(card)
        ok('آية: البطاقة في «الآن» بتسجيل واحد ينتظر الحكم (لا ترى ما ينتظر ولي الأمر ولا ما رفضه)', r and r['view'] == 'now' and r['h'] == 'تسجيلات الأطفال (1 تنتظر الحكم)' and 'الطارق 1–9' in r['text'] and 'الملك 1–7' not in r['text'], r)
        ok('أزرار الحكم الأربعة واستمعي وتحديث، ولا أزرار موافقة', r['btns'] == ['تحديث', 'استمعي', 'صحيحة من حفظه', 'من حفظه مع أخطاء', 'بمساعدة قليلة', 'تُعاد'], r['btns'])
        ok('آخر ما حدث: حكم المساعدة مع ملاحظتها', 'الملك 8–12 · من حفظه مع أخطاء · المساعدة · «انتبه للمدود»' in r['text'], r['text'][-160:])
        r = await pg.evaluate("window.__calls.filter(x => x[0] === 'list').map(x => x[1])")
        ok('المزامنة تقرأ القائمة بلا صوت (والشروح في طلب ثانٍ منذ 0.24)', len(r) == 2 and all('select=id,child,surah' in x and 'data' not in x for x in r) and 'kind=eq.explain' in r[1], r)

        # ---- الاستماع: قطعتان تُجمعان
        await pg.evaluate("[...document.querySelectorAll('#recordings-card button')].find(x => x.textContent === 'استمعي').click()")
        await pg.wait_for_function("document.querySelector('#recordings-card audio')")
        r = await pg.evaluate("(async () => { const a = document.querySelector('#recordings-card audio'); return { chunks: window.__calls.filter(x => x[0] === 'chunk').map(x => x[1].split('?')[1]), src: a.src.slice(0, 5) }; })()")
        ok('«استمعي» تنزّل القطعتين بالترتيب ثم يظهر المشغّل', r['chunks'] == ['recording_id=eq.00000000-0000-4000-8000-000000000001&idx=eq.0&select=data', 'recording_id=eq.00000000-0000-4000-8000-000000000001&idx=eq.1&select=data'] and r['src'] == 'blob:', r)
        r = await pg.evaluate("(async () => { const bl = await Sync.recordingAudio(Sync.recordings[0]); return { size: bl.size, type: bl.type, text: await bl.text() }; })()")
        ok('الصوت المجمّع: 5 بايتات بالترتيب ونوعه من غير معاملات الترميز', r == {'size': 5, 'type': 'audio/webm', 'text': 'aaaab'}, r)
        r = await pg.evaluate("(async () => { const a1 = document.querySelector('#recordings-card audio'); UI.rerender(); return a1 === document.querySelector('#recordings-card audio'); })()")
        ok('إعادة رسم الشاشة تحفظ المشغّل نفسه (لا يضيع موضع الاستماع)', r is True, r)

        # ---- الحكم مع ملاحظة
        await pg.evaluate("(() => { const i = document.querySelector('#recordings-card input'); i.value = 'أحسنت، أعد الآية 7'; [...document.querySelectorAll('#recordings-card button')].find(x => x.textContent === 'من حفظه مع أخطاء').click(); })()")
        await pg.wait_for_function("window.__calls.some(x => x[0] === 'judge_recording')")
        await pg.wait_for_timeout(100)
        r = await pg.evaluate("({ call: window.__calls.find(x => x[0] === 'judge_recording')[1], card: (" + card + ") })")
        ok('الحكم يُرسل المعرّف والحكم والتلاوة والملاحظة', r['call'] == {'p_id': '00000000-0000-4000-8000-000000000001', 'p_verdict': 'by-heart', 'p_recitation': 'mistakes', 'p_note': 'أحسنت، أعد الآية 7'}, r['call'])
        ok('بعد الحكم: لا شيء ينتظر، والحكم في «آخر ما حدث» باسم آية', r['card']['h'] == 'تسجيلات الأطفال (0 تنتظر الحكم)' and 'الطارق 1–9 · من حفظه مع أخطاء · آية · «أحسنت، أعد الآية 7»' in r['card']['text'] and 'استمعي' not in r['card']['btns'], r['card'])
        r = await pg.evaluate("(async () => { window.__recs[0].status = 'again'; window.__recs[0].judged_by = 'aya'; window.__recs[0].judged_at = new Date().toISOString(); window.__recs[0].recitation = null; window.__recs.unshift({ ...window.__recs[1], id: '00000000-0000-4000-8000-000000000006', status: 'pending', child: 'c3', surah: 86, from_ayah: 10, to_ayah: 17 }); await Sync.run(); return (" + card + ").h; })()")
        ok('تسجيل جديد وافق عليه ولي الأمر يظهر بالمزامنة التالية دون لمس الشاشة', r == 'تسجيلات الأطفال (1 تنتظر الحكم)', r)

        # ---- خادم لم يُحدَّث
        r = await pg.evaluate("(async () => { window.__fail = 404; try { await Sync.judgeRecording(Sync.recordings[0], 'again', null, ''); return 'no error'; } catch (e) { return e.message; } finally { window.__fail = 0; } })()")
        ok('خادم بلا الدوال الجديدة: رسالة تطلب تنفيذ SQL الإعداد', r == 'الخادم لم يُحدَّث بعد: نفّذ SQL الإعداد الجديد', r)
        r = await pg.evaluate("(async () => { const f = window.fetch; window.fetch = async () => ({ ok: true, status: 200, json: async () => [] }); try { await Sync.recordingAudio(Sync.recordings[0]); return 'no error'; } catch (e) { return e.message; } finally { window.fetch = f; } })()")
        ok('صوت حُذف من الخادم: رسالة واضحة', r == 'الصوت لم يعد على الخادم', r)
        r = await pg.evaluate("(async () => { try { await Sync.approveRecording(Sync.recordings[0], true); return 'no error'; } catch (e) { return e.message; } })()")
        ok('آية لا توافق نيابة عن ولي الأمر', r == 'الموافقة لحساب ولي الأمر', r)

        # ---- المساعدة تحكم أيضاً
        pg2 = await fresh('asst')
        r = await pg2.evaluate(card)
        ok('المساعدة ترى البطاقة نفسها وأزرار الحكم', r and r['h'] == 'تسجيلات الأطفال (1 تنتظر الحكم)' and 'تُعاد' in r['btns'], r)

        # ---- ولي الأمر: الموافقة
        pg3 = await fresh('parent')
        r = await pg3.evaluate(card)
        ok('ولي الأمر: البطاقة في لوحته الرئيسية بتسجيلين ينتظران موافقته', r and r['view'] == 'dash' and r['h'] == 'تسجيلات تنتظر موافقتك (2)', r)
        ok('أزراره: أرسل الكل، واستمع وأرسله واحذفه لكل تسجيل، بلا أزرار حكم', r['btns'] == ['تحديث', 'أرسل الكل (2)', 'استمع', 'أرسله للمعلمة', 'احذفه', 'استمع', 'أرسله للمعلمة', 'احذفه'], r['btns'])
        ok('عنده أيضاً ما رفضه وما حُكم عليه', 'الملك 8–12 · لم يُرسل' in r['text'] and 'من حفظه مع أخطاء' in r['text'], r['text'][-200:])
        await pg3.evaluate("document.querySelectorAll('#recordings-card button')[4].click()")
        await pg3.wait_for_function("document.querySelector('.modal')")
        r = await pg3.evaluate("document.querySelector('.modal').textContent")
        ok('الحذف يسأل أولاً ويوضّح أن التسجيل يبقى على جهاز الطفل', 'لا يصل إلى المعلمة، ويبقى على جهاز الطفل' in r, r)
        await pg3.evaluate("[...document.querySelectorAll('.modal button')].find(x => x.textContent === 'نعم').click()")
        await pg3.wait_for_function("window.__calls.some(x => x[0] === 'approve_recording')")
        await pg3.wait_for_timeout(100)
        r = await pg3.evaluate("({ calls: window.__calls.filter(x => x[0] === 'approve_recording').map(x => x[1]), card: (" + card + ") })")
        ok('الحذف يرسل الرفض للتسجيل نفسه، ويبقى واحد ينتظر', r['calls'] == [{'p_id': '00000000-0000-4000-8000-000000000002', 'p_send': False}] and r['card']['h'] == 'تسجيلات تنتظر موافقتك (1)' and 'أرسل الكل (2)' not in r['card']['btns'], r)
        await pg3.evaluate("[...document.querySelectorAll('#recordings-card button')].find(x => x.textContent === 'أرسله للمعلمة').click()")
        await pg3.wait_for_function("window.__calls.filter(x => x[0] === 'approve_recording').length === 2")
        await pg3.wait_for_timeout(100)
        r = await pg3.evaluate("({ call: window.__calls.filter(x => x[0] === 'approve_recording')[1][1], card: (" + card + ") })")
        ok('«أرسله للمعلمة» يرسل الموافقة، فيختفي من الانتظار ويظهر «عند المعلمة»', r['call'] == {'p_id': '00000000-0000-4000-8000-000000000003', 'p_send': True} and r['card']['h'] == 'تسجيلات تنتظر موافقتك (0)' and 'عند المعلمة' in r['card']['text'], r)
        r = await pg3.evaluate("(async () => { try { await Sync.judgeRecording(Sync.recordings[0], 'again', null, ''); return 'no error'; } catch (e) { return e.message; } })()")
        ok('ولي الأمر لا يحكم', r == 'الحكم لآية والمساعدة', r)
        r = await pg3.evaluate("(async () => { window.__recs.forEach(x => { if (x.status === 'awaiting') x.status = 'pending'; }); window.__recs.push({ ...window.__recs[1], id: '00000000-0000-4000-8000-000000000007', status: 'awaiting' }, { ...window.__recs[1], id: '00000000-0000-4000-8000-000000000008', status: 'awaiting', child: 'c3' }); await Sync.run(); document.querySelector('#recordings-card') && [...document.querySelectorAll('#recordings-card button')].find(x => x.textContent.startsWith('أرسل الكل')).click(); await new Promise(r => setTimeout(r, 150)); return window.__calls.filter(x => x[0] === 'approve_recording').slice(2).map(x => x[1]); })()")
        ok('«أرسل الكل» يوافق على كل ما ينتظر', r == [{'p_id': '00000000-0000-4000-8000-000000000007', 'p_send': True}, {'p_id': '00000000-0000-4000-8000-000000000008', 'p_send': True}], r)

        # ---- بلا خادم: لا بطاقة
        pg4 = await b.new_page(); pg4.on('pageerror', lambda e: errors.append(str(e)))
        await pg4.goto(f'http://127.0.0.1:{port}/index.html'); await pg4.wait_for_function('Store.raw && Store.idbOk')
        await pg4.evaluate("App.setRole('aya')")
        r = await pg4.evaluate("!!document.querySelector('#recordings-card')")
        ok('بلا خادم مضبوط لا تظهر البطاقة', r is False, r)

        await b.close()
    httpd.shutdown()
    assert not errors, errors
    print(f'AUDIT 0.19 OK ({len(results)} حالة)')

asyncio.run(main())
