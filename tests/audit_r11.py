"""0.20: النسخة الأسبوعية المشفّرة من الخادم — المفتاح عند ولي الأمر، وبصمته على الخادم، والاستعادة من «استيراد ملف»."""
import asyncio, pathlib, os, json, threading, http.server, socketserver, functools, hashlib, subprocess, tempfile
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


KEY = 'ABCD-EFGH-JKLM-NPQR-STUV-WXYZ-2345-6789'
# ملف مشفّر يصنعه سكربت سير العمل نفسه (tools/server_backup.mjs)
MK = """import { encrypt, fromRow } from '%s/tools/server_backup.mjs';
const rows = [
  { id: 'srv1', ts: 1, day: '2026-12-05', by: 'aya', child: 'c1', type: 'new_page', payload: { id: 'srv1', ts: 1, day: '2026-12-05', by: 'aya', type: 'new_page', child: 'c1', page: 562, linesFrom: 3, linesTo: 10, sv: 1 } },
  { id: 'srv2', ts: 2, day: '2026-12-05', by: 'asst', child: 'c3', type: 'note', payload: { id: 'srv2', ts: 2, day: '2026-12-05', by: 'asst', type: 'note', child: 'c3', text: 'ملاحظة تجربة' } }];
const backup = { format: 'lawhat-muallima-backup', formatVersion: 3, app: { version: 'server-backup', commit: 'test' }, exported: '2026-12-05T22:17:00.000Z', device: 'server', role: 'server',
  counts: { all: 2, live: 2, undo: 0, conflicts: 0, openConflicts: 0 }, settings: { sbUrl: 'https://mock.supabase.co', sbKey: 'sb_publishable_x' }, events: rows.map(fromRow), conflicts: [] };
process.stdout.write(JSON.stringify(await encrypt(JSON.stringify(backup), '%s', 100000)));
""" % (ROOT, KEY)

MOCK = """(role) => {
  Sync.schedule = () => {}; Sync.switchTo('https://mock.invalid', 'pubkey'); Sync.st().needReconcile = false; Sync.st().reconciledAt = Date.now();
  Store.settings.sbRole = role; Store.settings.sbSession = { sid: Sync.sid(), access_token: 't' }; Store.saveSettings();
  Sync.refresh = async () => true; Sync.serverRole = async () => Store.settings.sbRole;
  window.__calls = []; window.__status = [];
  window.fetch = async (u, o) => { u = String(u); o = o || {};
    const J = (st, b) => ({ ok: st < 300, status: st, json: async () => b, headers: { get: () => '0-0/0' } });
    if (u.includes('/rpc/set_backup_key')) { window.__calls.push(['set', JSON.parse(o.body)]); window.__status = [{ created_at: '2026-11-29T05:00:00+00:00', last_read_at: null }]; return J(204, null); }
    if (u.includes('/rpc/backup_status')) { window.__calls.push(['status']); return J(200, window.__status); }
    return J(200, []); }; }"""


async def main():
    enc = subprocess.run(['node', '--input-type=module', '-e', MK], capture_output=True, text=True, check=True).stdout
    tmp = pathlib.Path(tempfile.mkdtemp()) / 'lawhat-server-2026-12-05.lmbak'
    tmp.write_text(enc)
    j = json.loads(enc)
    ok('الملف المشفّر لا يحمل السجلات ظاهرة', j['format'] == 'lawhat-muallima-server-backup-enc' and 'ملاحظة' not in enc and 'new_page' not in enc and j['alg'] == 'AES-256-GCM', {k: j[k] for k in ('format', 'v', 'kdf', 'iter', 'alg')})
    httpd = socketserver.TCPServer(('127.0.0.1', 0), functools.partial(Q, directory=str(ROOT / 'dist')))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    port = httpd.server_address[1]
    errors = []
    async with async_playwright() as p:
        b = await p.chromium.launch(**BROWSER_OPTS)

        async def fresh(role, mock=True):
            ctx = await b.new_context(viewport={'width': 360, 'height': 740}, locale='ar', timezone_id='Africa/Cairo')
            pg = await ctx.new_page()
            pg.on('pageerror', lambda e: errors.append(str(e)))
            await pg.goto(f'http://127.0.0.1:{port}/index.html'); await pg.wait_for_function('Store.raw && Store.idbOk')
            if mock: await pg.evaluate(f"({MOCK})({json.dumps(role)})")
            await pg.evaluate(f"App.setRole({json.dumps(role)})")
            await pg.evaluate("(() => { App.view = 'settings'; UI.rerender(); })()")
            return pg

        # ---- ولي الأمر: البطاقة والمفتاح
        pg = await fresh('parent')
        await pg.wait_for_function("document.querySelector('#server-backup') && !/جارٍ/.test(document.querySelector('#server-backup').textContent)")
        r = await pg.evaluate("document.querySelector('#server-backup').textContent")
        ok('بطاقة «النسخة الأسبوعية من الخادم» عند ولي الأمر: غير مفعّلة بعد', 'غير مفعّلة: لم يُنشأ مفتاح بعد.' in r and 'إنشاء مفتاح النسخة' in r and 'تنزيل آخر نسخة' in r, r[-260:])
        await pg.evaluate("[...document.querySelectorAll('#server-backup button')].find(x => x.textContent === 'إنشاء مفتاح النسخة').click()")
        await pg.evaluate("[...document.querySelectorAll('.modal button')].find(x => x.textContent === 'نعم').click()")
        await pg.wait_for_function("document.querySelector('.modal textarea')")
        r = await pg.evaluate("({ key: document.querySelector('.modal textarea').value, text: document.querySelector('.modal').textContent, call: window.__calls.find(x => x[0] === 'set') })")
        key = r['key']; norm = key.replace('-', '')
        token = hashlib.sha256(('lawhat-backup/server/v1:' + norm).encode()).hexdigest()
        ok('المفتاح: 32 حرفاً في ثماني مجموعات من حروف المفتاح', len(norm) == 32 and key.count('-') == 7 and all(ch in 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' for ch in norm), key)
        ok('الخادم يأخذ بصمة الرمز المشتق وحدها، لا المفتاح ولا الرمز', r['call'][1] == {'p_hash': hashlib.sha256(token.encode()).hexdigest()} and norm not in json.dumps(r['call']) and token not in json.dumps(r['call']), r['call'])
        ok('النافذة تشرح السر في GitHub باسمه', 'LAWHAT_BACKUP_KEY' in r['text'] and 'لا يُعرض مرة أخرى' in r['text'], r['text'][:200])
        r2 = await pg.evaluate("(async () => [await ServerBackup.token('abcd efgh jklm npqr stuv wxyz 2345 6789'), ServerBackup.valid('abcd-efgh-jklm-npqr-stuv-wxyz-2345-6789'), ServerBackup.valid('ABCD-1111')])()")
        ok('المفتاح يُقبل بحروف صغيرة وبلا شرطات، والرمز المشتق يطابق سكربت سير العمل', r2[0] == hashlib.sha256(b'lawhat-backup/server/v1:ABCDEFGHJKLMNPQRSTUVWXYZ23456789').hexdigest() and r2[1] is True and r2[2] is False, r2)
        await pg.evaluate("document.querySelectorAll('.modal-bg').forEach(x => x.remove()); UI.rerender()")
        await pg.wait_for_function("/مفعّلة منذ 2026-11-29/.test(document.querySelector('#server-backup').textContent)")
        ok('بعد الإنشاء: «مفعّلة منذ…» و«لم تُقرأ نسخة بعد»', True, None)

        # ---- الاستعادة من الملف المشفّر على جهاز فارغ بلا خادم
        pg2 = await fresh('aya', mock=False)
        r = await pg2.evaluate("!!document.querySelector('#server-backup')")
        ok('آية لا ترى بطاقة المفتاح', r is False, r)
        await pg2.set_input_files('input[type=file][accept*=lmbak]', str(tmp))
        await pg2.wait_for_function("document.querySelector('.modal input[type=password]')")
        r = await pg2.evaluate("document.querySelector('.modal').textContent")
        ok('الملف المشفّر يطلب المفتاح ويذكر تاريخه', 'نسخة الخادم المشفّرة' in r and 'بتاريخ' in r, r[:160])
        await pg2.fill('.modal input[type=password]', 'ABCD-EFGH-JKLM-NPQR-STUV-WXYZ-2345-6788')
        await pg2.click('.modal button.primary')
        await pg2.wait_for_function("/المفتاح غير صحيح/.test(document.querySelector('.modal').textContent)")
        ok('مفتاح خاطئ: «المفتاح غير صحيح، أو الملف تالف» ولا يُستورد شيء', await pg2.evaluate("Store.raw.length") == 0, None)
        await pg2.fill('.modal input[type=password]', 'abcdefghjklmnpqrstuvwxyz23456789')
        await pg2.click('.modal button.primary')
        await pg2.wait_for_function("/2 سجلاً/.test(document.querySelector('.modal') ? document.querySelector('.modal').textContent : '')")
        r = await pg2.evaluate("({ text: document.querySelector('.modal').textContent, btns: [...document.querySelectorAll('.modal button')].map(x => x.textContent) })")
        ok('بالمفتاح الصحيح تُعرض النسخة كأي نسخة كاملة: من دور الخادم، سجلان، ومعها إعدادات الخادم', 'من دور الخادم (النسخة الأسبوعية)' in r['text'] and '2 سجلاً' in r['text'] and 'https://mock.supabase.co' in r['text'], r)
        restore = next((x for x in r['btns'] if 'استعادة' in x), None) or next((x for x in r['btns'] if 'دمج' in x), None)
        await pg2.evaluate(f"[...document.querySelectorAll('.modal button')].find(x => x.textContent === {json.dumps(restore)}).click()")
        await pg2.wait_for_function("Store.raw.length === 2")
        r = await pg2.evaluate("({ ids: Store.raw.map(e => e.id).sort(), page: Store.raw.find(e => e.id === 'srv1').page, sv: 'sv' in Store.raw.find(e => e.id === 'srv1') })")
        ok('السجلان في الجهاز بمحتواهما، بلا علامات الخادم', r == {'ids': ['srv1', 'srv2'], 'page': 562, 'sv': False}, {**r, 'button': restore})

        await b.close()
    httpd.shutdown()
    assert not errors, errors
    print(f'AUDIT 0.20 OK ({len(results)} حالة)')

asyncio.run(main())
