"""0.21: التفسير داخل اللوحة — نص مشفّر في التطبيق، ومفتاحه من الخادم للأدوار الثلاثة، ويُعرض تحت المقطع وفي الحلقة.
الاختبار ببيانات تجريبية ومفتاح تجريبي: نص الكتاب ومفتاحه الحقيقي لا يدخلان المستودع."""
import asyncio, pathlib, os, json, threading, http.server, socketserver, functools, subprocess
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


TEST_KEY = 'ab' * 32
# 48 سورة تجريبية: آيات بعدد آيات المصحف، وجملة ربط قبل الآية 10 في الطارق
MK = """import { cleanSurahs, encryptTafsir } from '%s/tools/build_tafsir.mjs';
const counts = [30,52,52,44,28,28,20,56,40,31,50,40,46,42,29,19,36,25,22,17,19,26,30,20,15,21,11,8,8,19,5,8,8,11,11,8,3,9,5,4,7,3,6,3,5,4,5,6];
const data = counts.map((n, i) => ({ name: 'س' + (67 + i), maqsad: 'مقصد ' + (67 + i), juz: i < 11 ? 29 : 30, pages: [i],
  verses: [].concat(...Array.from({ length: n }, (_, k) => (67 + i === 86 && k + 1 === 10 ? [{ n: null, t: 'ربط قبل العاشرة', intro: true }] : []).concat([{ n: k + 1, t: `{كلمة${k + 1}} معنى الآية ${k + 1} من ${67 + i}` }]))),
  fawaid: [{ page: i, items: ['فائدة أولى ' + (67 + i), 'فائدة ثانية'] }] }));
process.stdout.write(JSON.stringify((await encryptTafsir(cleanSurahs(data), '%s')).blob));
""" % (ROOT, TEST_KEY)

MOCK = """([role, key]) => { window.setNow = iso => { Store.settings.timeOffset = Date.parse(iso) - Date.now(); };
  Sync.schedule = () => {}; Sync.switchTo('https://mock.invalid', 'pubkey'); Sync.st().needReconcile = false; Sync.st().reconciledAt = Date.now();
  Store.settings.sbRole = role; Store.settings.sbSession = { sid: Sync.sid(), access_token: 't' }; Store.saveSettings();
  Sync.refresh = async () => true; Sync.serverRole = async () => Store.settings.sbRole;
  window.__keyCalls = 0; window.__key = key;
  window.fetch = async (u, o) => { u = String(u);
    const J = (st, b) => ({ ok: st < 300, status: st, json: async () => b, headers: { get: () => '0-0/0' } });
    if (u.includes('/rest/v1/tafsir_key')) { window.__keyCalls++; return J(200, window.__key ? [{ key: window.__key }] : []); }
    return J(200, []); }; }"""


async def main():
    blob = subprocess.run(['node', '--input-type=module', '-e', MK], capture_output=True, text=True, check=True).stdout
    httpd = socketserver.TCPServer(('127.0.0.1', 0), functools.partial(Q, directory=str(ROOT / 'dist')))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    port = httpd.server_address[1]
    errors = []
    async with async_playwright() as p:
        b = await p.chromium.launch(**BROWSER_OPTS)

        async def fresh(role, key=TEST_KEY):
            ctx = await b.new_context(viewport={'width': 360, 'height': 740}, locale='ar', timezone_id='Africa/Cairo')
            pg = await ctx.new_page()
            pg.on('pageerror', lambda e: errors.append(str(e)))
            await pg.goto(f'http://127.0.0.1:{port}/index.html'); await pg.wait_for_function('Store.raw && Store.idbOk')
            await pg.evaluate(f"window.TAFSIR_BLOB = {blob}")
            await pg.evaluate(f"({MOCK})({json.dumps([role, key])})")
            await pg.evaluate(f"App.setRole({json.dumps(role)})")
            await pg.evaluate("setNow('2026-12-05T02:00:00Z')")
            return pg

        # ---- قبل أول مزامنة: لا مفتاح
        pg = await fresh('aya')
        r = await pg.evaluate("({ has: Tafsir.has(), box: MemorizeBox('c3', { steps: [] }, { id: 'x' }).textContent })")
        ok('قبل أول مزامنة: «التفسير يظهر هنا بعد أول مزامنة» تحت مقطع الأصغر', r['has'] is False and '📖 التفسير يظهر هنا بعد أول مزامنة بالخادم.' in r['box'], r)

        # ---- المزامنة تجلب المفتاح مرة واحدة
        r = await pg.evaluate("(async () => { await Sync.run(); const a = window.__keyCalls; await Sync.run(); return { a, b: window.__keyCalls, has: Tafsir.has(), inBackup: JSON.stringify(Backup.build()).includes(window.__key) }; })()")
        ok('المزامنة تجلب المفتاح مرة واحدة وتحفظه على الجهاز', r['a'] == 1 and r['b'] == 1 and r['has'] is True, r)
        ok('المفتاح لا يدخل ملف النسخة الاحتياطية', r['inBackup'] is False, r)

        # ---- تحت المقطع: الطارق 1–9
        await pg.evaluate("(() => { const m = MemorizeBox('c3', { steps: [] }, { id: 'x' }); m.id = 'mb'; document.body.append(m); })()")
        r = await pg.evaluate("[...document.querySelectorAll('#mb details.tf-d > summary')].map(x => x.textContent)")
        ok('تحت مقطع الأصغر الأول قسم «📖 تفسير الطارق 1–9» مطويّ', r == ['📖 تفسير الطارق 1–9'], r)
        await pg.evaluate("document.querySelector('#mb details.tf-d').open = true")
        await pg.wait_for_function("document.querySelector('#mb .tf-body')")
        r = await pg.evaluate("(() => { const b = document.querySelector('#mb .tf-body'); return { n: [...b.querySelectorAll('.tf-n')].map(x => x.textContent), marks: b.querySelectorAll('mark.tf-w').length, maq: !!b.querySelector('.tf-maq'), maqT: b.querySelector('.tf-maq') && b.querySelector('.tf-maq').textContent, fw: b.querySelector('.tf-fw summary').textContent, first: b.querySelector('.tf-v').textContent }; })()")
        ok('يُفتح في مكانه: الآيات 1–9 بأرقامها، والكلمات المشروحة بالأحمر، ومقصد السورة لأن المقطع أولها', r['n'] == [str(i) for i in range(1, 10)] and r['marks'] == 9 and r['maqT'] == 'مقصد السورة: مقصد 86' and r['first'] == '1كلمة1 معنى الآية 1 من 86', r)
        ok('وفوائد السورة مطويّة تحتها', r['fw'] == 'فوائد السورة (2)', r['fw'])

        # ---- مقطع على سورتين، وجملة الربط
        r = await pg.evaluate("(async () => { const s = TafsirSection(ayatOfLines(591, 7, 12)); document.body.append(s); s.querySelectorAll('details').forEach(d => d.open = true); await new Promise(r => setTimeout(r, 300)); return { sum: [...s.querySelectorAll('summary')].filter(x => x.parentElement.classList.contains('tf-d')).map(x => x.textContent), first: [...s.querySelectorAll('.tf-d')][0].querySelector('.tf-body').children[0].className, intro: [...s.querySelectorAll('.tf-d')][0].querySelector('.tf-intro') && [...s.querySelectorAll('.tf-d')][0].querySelector('.tf-intro').textContent, maqIn10: !![...s.querySelectorAll('.tf-d')][0].querySelector('.tf-maq'), n2: [...[...s.querySelectorAll('.tf-d')][1].querySelectorAll('.tf-n')].map(x => x.textContent) }; })()")
        ok('مقطع 591 الأسطر 7–12: قسمان، الطارق 10–17 والأعلى 1–2', r['sum'] == ['📖 تفسير الطارق 10–17', '📖 تفسير الأعلى 1–2'] and r['n2'] == ['1', '2'], r)
        ok('جملة الربط التي تسبق الآية 10 تظهر قبلها، ولا مقصد في وسط السورة', r['intro'] == 'ربط قبل العاشرة' and r['first'] == 'tf-intro' and r['maqIn10'] is False, r)
        r = await pg.evaluate("TafsirSection(ayatOfLines(562, 3, 10)).querySelector('summary').textContent")
        ok('الكبيران: «📖 تفسير الملك 1–7»', r == '📖 تفسير الملك 1–7', r)
        r = await pg.evaluate("TafsirSection([{ s: 66, a: 1, b: 5 }])")
        ok('سورة قبل الملك: لا قسم', r is None, r)

        # ---- شاشة التفسير
        await pg.evaluate("go('tafsir')")
        r = await pg.evaluate("({ n: document.querySelectorAll('.tf-grid button').length, h: [...document.querySelectorAll('main h3')].map(x => x.textContent) })")
        ok('شاشة التفسير: 48 سورة في جزءين', r == {'n': 48, 'h': ['جزء تبارك', 'جزء عمّ']}, r)
        await pg.evaluate("[...document.querySelectorAll('.tf-grid button')].find(x => x.textContent === 'الطارق').click()")
        await pg.wait_for_function("document.querySelector('main .tf-body')")
        r = await pg.evaluate("({ h: document.querySelector('main h2').textContent, n: document.querySelectorAll('main .tf-n').length, maq: !!document.querySelector('main .tf-maq'), fwOpen: document.querySelector('main .tf-fw').open, nav: [...document.querySelectorAll('main .btns button')].map(x => x.textContent) })")
        ok('السورة كاملة: 17 آية بمقصدها وفوائدها مفتوحة، والتنقل إلى ما قبلها وما بعدها', r == {'h': 'تفسير سورة الطارق', 'n': 17, 'maq': True, 'fwOpen': True, 'nav': ['→ البروج', 'الأعلى ←']}, r)

        # ---- الحلقة يوم الخميس: ما حفظه الأصغر هذا الأسبوع
        r = await pg.evaluate("(() => { Store.add({ type: 'new_page', child: 'c3', page: 591, linesFrom: 3, linesTo: 6 }); setNow('2026-12-06T02:00:00Z'); Store.add({ type: 'new_page', child: 'c3', page: 591, linesFrom: 7, linesTo: 12 }); setNow('2026-12-10T15:00:00Z'); go('now'); const c = document.querySelector('#halaqa-card'); return c ? { h: c.querySelector('h2').textContent, s: [...c.querySelectorAll('.tf-d > summary')].map(x => x.textContent) } : null; })()")
        ok('الخميس: «الحلقة العائلية: تفسير» بما حفظه الأصغر من السبت (الطارق 1–17، الأعلى 1–2)', r == {'h': 'الحلقة العائلية: تفسير', 's': ['📖 تفسير الطارق 1–17', '📖 تفسير الأعلى 1–2']}, r)
        r = await pg.evaluate("(() => { setNow('2026-12-12T15:00:00Z'); go('now'); const c = document.querySelector('#halaqa-card'); const entry = !!document.querySelector('.tf-entry'); setNow('2026-12-17T15:00:00Z'); go('now'); const t = document.querySelector('#halaqa-card').textContent; return { sat: !!c, entry, next: t }; })()")
        ok('في غير الخميس زر «📖 التفسير» فقط، والخميس التالي بلا حفظ جديد يقول ذلك', r['sat'] is False and r['entry'] is True and 'لم يُسجَّل' in r['next'], r)

        # ---- مفتاح لا يطابق النص المشفّر
        pg2 = await fresh('asst', key='cd' * 32)
        r = await pg2.evaluate("(async () => { await Sync.run(); return { has: Tafsir.has(), calls: window.__keyCalls }; })()")
        ok('مفتاح لا يطابق نسخة النص: لا يُحفظ، ويُعاد طلبه في المزامنة التالية', r == {'has': False, 'calls': 1}, r)
        await pg2.evaluate("window.__key = " + json.dumps(TEST_KEY))
        r = await pg2.evaluate("(async () => { await Sync.run(); const m = await Tafsir.load(); return { has: Tafsir.has(), n: m.size }; })()")
        ok('المساعدة تأخذ المفتاح الصحيح ويُفتح التفسير كله (48 سورة)', r == {'has': True, 'n': 48}, r)
        pg3 = await fresh('parent')
        r = await pg3.evaluate("(async () => { await Sync.run(); go('dash'); return { has: Tafsir.has(), entry: !!document.querySelector('.tf-entry, #halaqa-card') }; })()")
        ok('ولي الأمر يأخذ المفتاح، وفي لوحته مدخل التفسير', r == {'has': True, 'entry': True}, r)

        await b.close()
    httpd.shutdown()
    assert not errors, errors
    print(f'AUDIT 0.21 OK ({len(results)} حالة)')

asyncio.run(main())
