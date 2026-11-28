"""0.17: مقطع اليوم لأجهزة الأطفال — الحساب من السجلات، الرفع عند المزامنة، وبطاقة رموز الأجهزة عند ولي الأمر."""
import asyncio, pathlib, os, json, threading, http.server, socketserver, functools, base64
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


# خادم وهمي: يسجّل ما يُرسل إلى daily_passage وإلى دوال الرموز، ويجيب الباقي بقوائم فارغة
MOCK = """(role) => { window.setNow = iso => { Store.settings.timeOffset = Date.parse(iso) - Date.now(); };
  Sync.schedule = () => {}; Sync.switchTo('https://mock.invalid', 'pubkey'); Sync.st().needReconcile = false; Sync.st().reconciledAt = Date.now();
  Store.settings.sbRole = role; Store.settings.sbSession = { sid: Sync.sid(), access_token: 't' }; Store.saveSettings();
  Sync.refresh = async () => true; Sync.serverRole = async () => Store.settings.sbRole;
  window.__pass = []; window.__rpc = []; window.__passStatus = 201;
  window.fetch = async (u, o) => { u = String(u);
    if (u.includes('/daily_passage')) { window.__pass.push({ url: u, prefer: o.headers.Prefer, rows: JSON.parse(o.body) }); return { ok: window.__passStatus < 300, status: window.__passStatus, json: async () => [], headers: { get: () => null } }; }
    if (u.includes('/rpc/create_device_code')) { window.__rpc.push(['create', JSON.parse(o.body)]); return { ok: true, status: 200, json: async () => 'ABCDEFGHJKMNPQRS' }; }
    if (u.includes('/rpc/revoke_device_code')) { window.__rpc.push(['revoke', JSON.parse(o.body)]); return { ok: true, status: 204, json: async () => null }; }
    return { ok: true, status: 200, json: async () => [], headers: { get: () => '0-0/0' } }; }; }"""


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
            return pg

        # ---- الحساب من السجلات (السبت 5 ديسمبر 2026، من الصفر)
        pg = await fresh('aya')
        await pg.evaluate("setNow('2026-12-05T02:00:00Z')")
        r = await pg.evaluate("({ c1: dailyPassage('c1'), c2: dailyPassage('c2'), c3: dailyPassage('c3') })")
        ok('من الصفر: الكبيران نصف صفحة 562 في أيام المعايرة (8 أسطر آيات: 3–10)، والأصغر 591 أول 4 أسطر آيات (3–6)', r == {'c1': {'page': 562, 'from': 3, 'to': 10}, 'c2': {'page': 562, 'from': 3, 'to': 10}, 'c3': {'page': 591, 'from': 3, 'to': 6}}, r)

        # ---- أسطر الآيات وحدها (0.17.1)
        r = await pg.evaluate("({ a591: ayahLines(591), mid: nextAyahSpan(591, 6, 4), txt: pagesText({ id: 'c3' }, 591, [7, 12]), full: pagesText({ id: 'c3' }, 591, [3, 6]), last584: lastAyahLine(584), first585: firstAyahLine(585), p1: ayahLines(1), n: Object.keys(HEADER_LINES).length })")
        ok('ص 591: أسطر الآيات 3–9 و12–15، و4 أسطر بعد السطر 6 = 7–12 تتخطى اسم الأعلى وبسملتها', r['a591'] == [3, 4, 5, 6, 7, 8, 9, 12, 13, 14, 15] and r['mid'] == [7, 12], r)
        ok('العرض يذكر عدد أسطر الآيات حين يضم المدى اسم سورة', r['txt'].startswith('ص 591 · الأسطر 7–12 (4 أسطر آيات)') and r['full'] == 'ص 591 · الأسطر 3–6 = الطارق 1–9', r)
        ok('صفحة تنتهي باسم السورة التالية (584) وصفحة تبدأ بالبسملة (585)، وص 1 ثمانية أسطر', r['last584'] == 14 and r['first585'] == 2 and r['p1'] == [2, 3, 4, 5, 6, 7, 8] and r['n'] == 116, r)

        # ---- السورة والآيات لكل مقطع، وروابط التفسير (0.18)
        r = await pg.evaluate("({ a: ayatText(591, 3, 6), b: ayatText(591, 7, 12), c: ayatText(562, 3, 10), d: ayatText(100, 1, 5), pt: pagesText({ id: 'c3' }, 591, [7, 12]), pk: pagesText({ id: 'c1' }, 562, [3, 10]), pf: pagesText({ id: 'c1' }, 562, [3, 15]), t: tafsirLinks(591, 7, 12).map(x => x.url.split('#')[1]), t28: tafsirLinks(545, 1, 15).length })")
        ok('الآيات بقاعدة رفيق القرآن: 591 3–6 الطارق 1–9، و7–12 الطارق 10–17 والأعلى 1–2، و562 نصف الصفحة الملك 1–7؛ صفحة خارج الجدول بلا آيات', r['a'] == 'الطارق 1–9' and r['b'] == 'الطارق 10–17، الأعلى 1–2' and r['c'] == 'الملك 1–7' and r['d'] == '', r)
        ok('العرض: الأسطر ثم الآيات للأصغر، والآيات لنصف صفحة الكبير، والصفحة الكاملة كما كانت', r['pt'] == 'ص 591 · الأسطر 7–12 (4 أسطر آيات) = الطارق 10–17، الأعلى 1–2' and r['pk'] == 'ص 562 · الملك 1–7' and r['pf'] == 'ص 562 · الملك', r)
        ok('روابط التفسير لكل سورة في المقطع، ولا رابط لما ليس في صفحة التفسير (الجزء 28)', r['t'] == ['s86-10-17', 's87-1-2'] and r['t28'] == 0, r)

        # ---- الرفع عند المزامنة
        r = await pg.evaluate("(async () => { await Sync.run(); return { pass: window.__pass, err: Sync.lastError }; })()")
        rows = r['pass'][0]['rows'] if r['pass'] else []
        ok('المزامنة ترفع مقاطع الأطفال الثلاثة في طلب واحد بلا خطأ', len(r['pass']) == 1 and r['err'] is None and [(x['child'], x['day'], x['page'], x['line_from'], x['line_to'], x['by']) for x in rows] == [('c1', '2026-12-05', 562, 3, 10, 'aya'), ('c2', '2026-12-05', 562, 3, 10, 'aya'), ('c3', '2026-12-05', 591, 3, 6, 'aya')], r)
        ok('الطلب دمج على (الطفل، اليوم)', 'on_conflict=child,day' in r['pass'][0]['url'] and 'merge-duplicates' in r['pass'][0]['prefer'], r['pass'][0]['url'])
        r = await pg.evaluate("(async () => { window.__pass = []; await Sync.run(); return window.__pass.length; })()")
        ok('ما لم يتغيّر لا يُرسل ثانية', r == 0, r)

        # ---- تغيير مقدار الأصغر يغيّر مقطعه وحده
        r = await pg.evaluate("(async () => { Store.add({ type: 'decision', kind: 'daily', child: 'c3', lines: 6 }); window.__pass = []; await Sync.run(); return window.__pass.map(x => x.rows); })()")
        ok('قرار المقدار اليومي يُرسل مقطع الأصغر الجديد وحده', r == [[{**r[0][0]}]] and r[0][0]['child'] == 'c3' and r[0][0]['line_from'] == 3 and r[0][0]['line_to'] == 8, r)

        # ---- بعد تسجيل الحفظ: مقطع اليوم هو ما سُجّل لا مقطع الغد
        r = await pg.evaluate("(async () => { Store.add({ type: 'new_page', child: 'c3', page: 591, linesFrom: 3, linesTo: 8 }); Store.add({ type: 'new_page', child: 'c1', page: 562, linesFrom: 3, linesTo: 15 }); window.__pass = []; await Sync.run(); return { c3: dailyPassage('c3'), c1: dailyPassage('c1'), next3: deriveChild('c3').nextLines, sent: window.__pass.length }; })()")
        ok('بعد التسجيل يبقى مقطع اليوم كما حُفظ، ويُرسل ما تغيّر وحده (الكبير حفظ الصفحة كاملة بدل نصفها)', r['c3'] == {'page': 591, 'from': 3, 'to': 8} and r['c1'] == {'page': 562, 'from': 3, 'to': 15} and r['next3'] == [9, 15] and r['sent'] == 1, r)

        # ---- اليوم التالي: مقطع جديد
        r = await pg.evaluate("(async () => { setNow('2026-12-06T02:00:00Z'); window.__pass = []; await Sync.run(); return window.__pass[0].rows.map(x => [x.child, x.day, x.page, x.line_from, x.line_to]); })()")
        ok('الأحد: الكبير الأول نصف 563، الثاني ما زال نصف 562، والأصغر يكمل 591 (ما بقي 5 أسطر آيات: 9 ثم 12–15)', r == [['c1', '2026-12-06', 563, 1, 8], ['c2', '2026-12-06', 562, 3, 10], ['c3', '2026-12-06', 591, 9, 15]], r)
        r = await pg.evaluate("(() => { const L = []; for (let i = 1; i <= 10; i++) L.push({ id: 'cal' + i, ts: i, dev: 't', by: 'aya', type: 'new_page', child: 'c1', page: 469 + i, linesFrom: 1, linesTo: 15, day: '2026-11-' + String(i).padStart(2, '0') }); Store.importEvents(L); return { c1full: dailyPassage('c1'), c2half: dailyPassage('c2') }; })()")
        ok('بعد 10 أيام حفظ يصير مقطع الكبير صفحة كاملة', r['c1full'] == {'page': 563, 'from': 1, 'to': 15} and r['c2half'] == {'page': 562, 'from': 3, 'to': 10}, r)

        # ---- الخميس والجمعة بلا مقطع
        r = await pg.evaluate("(async () => { setNow('2026-12-10T02:00:00Z'); const thu = dailyPassage('c1'); setNow('2026-12-11T02:00:00Z'); const fri = dailyPassage('c3'); window.__pass = []; await Sync.run(); return { thu, fri, sent: window.__pass.length }; })()")
        ok('الخميس والجمعة: لا مقطع ولا رفع', r == {'thu': None, 'fri': None, 'sent': 0}, r)

        # ---- فشل الرفع لا يوقف المزامنة ولا يُعلَّم مرسلاً
        r = await pg.evaluate("(async () => { setNow('2026-12-12T02:00:00Z'); window.__passStatus = 404; window.__pass = []; await Sync.run(); const a = { n: window.__pass.length, err: Sync.lastError, ok: !!Sync.lastOk }; window.__passStatus = 201; window.__pass = []; await Sync.run(); return { a, retry: window.__pass.length }; })()")
        ok('خادم بلا الجدول: المزامنة تنجح بلا خطأ، والرفع يُعاد حين يتاح', r['a']['n'] == 1 and r['a']['err'] is None and r['a']['ok'] and r['retry'] == 1, r)

        # ---- المساعدة ترفع باسمها، وولي الأمر لا يرفع
        pg2 = await fresh('asst')
        r = await pg2.evaluate("(async () => { setNow('2026-12-05T02:00:00Z'); await Sync.run(); return window.__pass[0].rows.map(x => x.by); })()")
        ok('المساعدة ترفع باسم دورها', r == ['asst', 'asst', 'asst'], r)
        pg3 = await fresh('parent')
        r = await pg3.evaluate("(async () => { setNow('2026-12-05T02:00:00Z'); await Sync.run(); return window.__pass.length; })()")
        ok('ولي الأمر لا يرفع مقاطع', r == 0, r)

        # ---- بطاقة أجهزة الأطفال عند ولي الأمر
        await pg3.evaluate("(() => { App.view = 'settings'; UI.rerender(); })()")
        r = await pg3.evaluate("(() => { const c = document.querySelector('#device-codes'); return c ? [...c.querySelectorAll('button')].map(x => x.textContent) : null; })()")
        ok('بطاقة «أجهزة الأطفال»: إصدار وإلغاء لكل طفل', r == ['إصدار رمز', 'إلغاء الرمز'] * 3, r)
        await pg3.evaluate("document.querySelectorAll('#device-codes button')[4].click()")
        await pg3.evaluate("[...document.querySelectorAll('.modal button')].find(x => x.textContent === 'نعم').click()")
        await pg3.wait_for_function("document.querySelector('.modal textarea')")
        r = await pg3.evaluate("({ link: document.querySelector('.modal textarea').value, text: document.querySelector('.modal').textContent, rpc: window.__rpc })")
        raw = r['link'][4:]; raw += '=' * (-len(raw) % 4)
        payload = json.loads(base64.urlsafe_b64decode(raw))
        ok('إصدار رمز الأصغر: الطلب للطفل c3، والرابط يحمل العنوان والمفتاح العام والرمز', r['rpc'] == [['create', {'p_child': 'c3'}]] and r['link'].startswith('rq1.') and payload == {'u': 'https://mock.invalid', 'k': 'pubkey', 'c': 'ABCDEFGHJKMNPQRS'} and 'ABCD-EFGH-JKMN-PQRS' in r['text'], {'payload': payload, 'rpc': r['rpc']})
        ok('الرابط لا يحمل جلسة ولي الأمر', 't' not in payload.values() and 'access_token' not in r['link'], None)
        await pg3.evaluate("(() => { document.querySelectorAll('.modal-bg').forEach(x => x.remove()); document.querySelectorAll('#device-codes button')[5].click(); [...document.querySelectorAll('.modal button')].find(x => x.textContent === 'نعم').click(); })()")
        await pg3.wait_for_function("window.__rpc.length === 2")
        r = await pg3.evaluate("window.__rpc[1]")
        ok('إلغاء رمز الأصغر يطلب الإلغاء للطفل نفسه', r == ['revoke', {'p_child': 'c3'}], r)

        # ---- آية لا ترى البطاقة
        await pg.evaluate("(() => { App.view = 'settings'; UI.rerender(); })()")
        r = await pg.evaluate("!!document.querySelector('#device-codes')")
        ok('آية لا ترى بطاقة الرموز', r is False, r)

        await b.close()
    httpd.shutdown()
    assert not errors, errors
    print(f'AUDIT 0.17 OK ({len(results)} حالة)')

asyncio.run(main())
