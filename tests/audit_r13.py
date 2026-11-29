"""0.22: سطر رفاق التحفة في اللوحة — يصل من جهاز الطفل عبر الخادم، ويظهر في خلاصة الطفل وبطاقات ولي الأمر."""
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


MOCK = """(role) => { window.setNow = iso => { Store.settings.timeOffset = Date.parse(iso) - Date.now(); };
  Sync.schedule = () => {}; Sync.switchTo('https://mock.invalid', 'pubkey'); Sync.st().needReconcile = false; Sync.st().reconciledAt = Date.now();
  Store.settings.sbRole = role; Store.settings.sbSession = { sid: Sync.sid(), access_token: 't' }; Store.saveSettings();
  Sync.refresh = async () => true; Sync.serverRole = async () => Store.settings.sbRole;
  window.__rows = [{ child: 'c1', done: 5, total: 16, last_section: 'الإخفاء', stars: 12, day: '2026-12-04', updated_at: '2026-12-04T10:00:00Z' },
                   { child: 'c3', done: 1, total: 16, last_section: 'مقدمة المتن', stars: 0, day: '2026-12-05', updated_at: '2026-12-05T08:00:00Z' },
                   { child: 'c9', done: 1, total: 16 }, { child: 'c2', done: 'x', total: 16 }];
  window.__calls = 0; window.__down = false;
  window.fetch = async (u, o) => { u = String(u);
    const J = (st, b) => ({ ok: st < 300, status: st, json: async () => b, headers: { get: () => '0-0/0' } });
    if (u.includes('/rest/v1/tuhfa_progress')) { window.__calls++; if (window.__down) throw new TypeError('Failed to fetch'); return J(200, window.__rows); }
    return J(200, []); }; }"""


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
            await pg.evaluate("setNow('2026-12-05T12:00:00Z')")
            return pg

        pg = await fresh('parent')
        r = await pg.evaluate("(async () => { await Sync.run(); return { t: Store.settings.tuhfa, calls: window.__calls }; })()")
        ok('المزامنة تقرأ الأسطر وتحفظ الصالح منها فقط (لا طفل c9، ولا سطر عدده نص)', r['calls'] == 1 and sorted(r['t'].keys()) == ['c1', 'c3'] and r['t']['c1'] == {'done': 5, 'total': 16, 'last': 'الإخفاء', 'stars': 12, 'day': '2026-12-04'}, r)
        r = await pg.evaluate("(() => { App.view = 'dash'; UI.rerender(); return [...document.querySelectorAll('.tuhfa-mini')].map(x => x.textContent); })()")
        ok('لوحة ولي الأمر: سطر تحت بطاقة كل طفل له تقدّم', r == ['📘 التحفة: 5 من 16 قسماً · آخرها الإخفاء · ⭐ 12 · أمس', '📘 التحفة: 1 من 16 قسماً · آخرها مقدمة المتن · اليوم'], r)
        r = await pg.evaluate("(() => { App.view = 'children'; App.sub = { child: 'c1', ctab: 'summary' }; UI.rerender(); const a = document.querySelector('#tuhfa-line'); App.sub = { child: 'c2', ctab: 'summary' }; UI.rerender(); return [a && a.textContent, !!document.querySelector('#tuhfa-line')]; })()")
        ok('خلاصة الطفل: السطر لمن له تقدّم، ولا شيء لمن لم يُربط', r == ['📘 التحفة: 5 من 16 قسماً · آخرها الإخفاء · ⭐ 12 · أمس', False], r)
        r = await pg.evaluate("(async () => { window.__down = true; await Sync.run(); App.view = 'dash'; UI.rerender(); return document.querySelectorAll('.tuhfa-mini').length; })()")
        ok('بلا إنترنت يبقى آخر ما وصل', r == 2, r)
        r = await pg.evaluate("(async () => { window.__down = false; setNow('2026-12-10T12:00:00Z'); window.__rows[0].done = 6; window.__rows[0].day = '2026-12-10'; await Sync.run(); App.view = 'dash'; UI.rerender(); return document.querySelector('.tuhfa-mini').textContent; })()")
        ok('سطر جديد يحل محل القديم', r == '📘 التحفة: 6 من 16 قسماً · آخرها الإخفاء · ⭐ 12 · اليوم', r)
        pg2 = await fresh('asst')
        r = await pg2.evaluate("(async () => { await Sync.run(); App.view = 'children'; App.sub = { child: 'c3', ctab: 'summary' }; UI.rerender(); return document.querySelector('#tuhfa-line') && document.querySelector('#tuhfa-line').textContent; })()")
        ok('المساعدة ترى السطر في خلاصة الطفل', r == '📘 التحفة: 1 من 16 قسماً · آخرها مقدمة المتن · اليوم', r)

        await b.close()
    httpd.shutdown()
    assert not errors, errors
    print(f'AUDIT 0.22 OK ({len(results)} حالة)')

asyncio.run(main())
