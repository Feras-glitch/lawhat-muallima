"""0.23: بصائر في اللوحة — الاعتماد سورةً سورة ببصمة المحتوى، والحلقة من سجل الأطفال، و«سُمِع» لشرح الطفل، وشرح آية المسجَّل لكل مقطع.
الاختبار ببيانات تجريبية ومفتاح تجريبي: نص الكتاب ومحتوى بصائر الحقيقيان لا يدخلان المستودع."""
import asyncio, pathlib, os, json, threading, http.server, socketserver, functools, subprocess
from playwright.async_api import async_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent
FAKE_MIC = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']
BROWSER_OPTS = {'executable_path': '/usr/bin/google-chrome', 'args': ['--no-sandbox'] + FAKE_MIC} if os.path.exists('/usr/bin/google-chrome') and not os.environ.get('CI') else {'args': ['--no-sandbox'] + FAKE_MIC}


class Q(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass


socketserver.TCPServer.allow_reuse_address = True
results = []


def ok(name, cond, data=None):
    results.append(name)
    assert cond, f'FAIL {name}: {json.dumps(data, ensure_ascii=False, default=str)[:1500]}'
    print('PASS', name, json.dumps(data, ensure_ascii=False, default=str)[:170] if data is not None else '')


TEST_KEY = 'ab' * 32
MK = """import { cleanSurahs, encryptTafsir } from '%s/tools/build_tafsir.mjs';
const counts = [30,52,52,44,28,28,20,56,40,31,50,40,46,42,29,19,36,25,22,17,19,26,30,20,15,21,11,8,8,19,5,8,8,11,11,8,3,9,5,4,7,3,6,3,5,4,5,6];
const data = counts.map((n, i) => ({ name: 'س' + (67 + i), maqsad: 'مقصد', juz: i < 11 ? 29 : 30, pages: [i],
  verses: Array.from({ length: n }, (_, k) => ({ n: k + 1, t: `{كلمة${k + 1}} معنى الآية ${k + 1} من ${67 + i}` })), fawaid: [] }));
const surahs = cleanSurahs(data);
const add = (n, halaqa, amal, hash) => { const s = surahs.find(x => x.s === n);
  s.basair = { glosses: s.verses.map(v => ({ a: v.n, w: [1], m: 'كلمة' + v.n, text: 'لفظ' + v.n })), visual: { 1: 'free' }, pictures: { 1: 'night-star' }, picFiles: n === 86 ? { 'night-star': 'abcdef0123456789' } : { 'night-star': null }, halaqa, amal, hash }; };
add(67, [{ to: 'family', ayat: [1, 2], q: 'سؤال عائلي من الملك', a: 'جواب عائلي', limits: 'حد' }, { to: 'contemplator', ayat: [1, 3], q: 'سؤال المتدبر من الملك', a: 'جواب المتدبر', limits: '' }, { to: 'explorer', ayat: [20, 22], q: 'سؤال لا يظهر', a: 'x', limits: '' }],
  [{ ayat: [1, 2], faida: 'فائدة', t: 'عمل الملك' }], '1111111111111111');
add(86, [{ to: 'explorer', ayat: [4, 4], q: 'سؤال المستكشف من الطارق', a: 'جواب المستكشف', limits: 'لا نصف الملك' }, { to: 'family', ayat: [1, 3], q: 'سؤال عائلي من الطارق', a: 'جواب', limits: '' }], [], '2222222222222222');
process.stdout.write(JSON.stringify((await encryptTafsir(surahs, '%s', { 'night-star': { desc: 'سماء ليلية فيها نجم', policy: 'free' } })).blob));
""" % (ROOT, TEST_KEY)

MOCK = """([role, key]) => { window.setNow = iso => { Store.settings.timeOffset = Date.parse(iso) - Date.now(); };
  Sync.schedule = () => {}; Sync.switchTo('https://mock.invalid', 'pubkey'); Sync.st().needReconcile = false; Sync.st().reconciledAt = Date.now();
  Store.settings.sbRole = role; Store.settings.sbSession = { sid: Sync.sid(), access_token: 't' }; Store.saveSettings();
  Sync.refresh = async () => true; Sync.serverRole = async () => Store.settings.sbRole;
  window.__rpc = []; window.__reviews = []; window.__audio = [];
  window.__log = [{ id: 'bx-a', child: 'c1', day: '2026-12-05', surah: 67, from_ayah: 1, to_ayah: 3, track: 'contemplator', kind: 'failed', correct: 2, total: 5, created_at: '2026-12-05T10:00:00Z' },
    { id: 'bx-b', child: 'c1', day: '2026-12-06', surah: 67, from_ayah: 1, to_ayah: 3, track: 'contemplator', kind: 'passed', correct: 4, total: 5, created_at: '2026-12-06T10:00:00Z' },
    { id: 'bx-c', child: 'c1', day: '2026-12-08', surah: 67, from_ayah: 1, to_ayah: 3, track: 'contemplator', kind: 'review-passed', correct: 1, total: 1, created_at: '2026-12-08T10:00:00Z' },
    { id: 'bx-d', child: 'c3', day: '2026-12-07', surah: 86, from_ayah: 1, to_ayah: 4, track: 'explorer', kind: 'listened', correct: 0, total: 0, created_at: '2026-12-07T10:00:00Z' },
    { id: 'bx-f', child: 'c2', day: '2026-12-04', surah: 67, from_ayah: 4, to_ayah: 6, track: 'contemplator', kind: 'passed', correct: 5, total: 5, created_at: '2026-12-04T10:00:00Z' },
    { id: 'bx-e', child: 'c2', day: '2026-11-20', surah: 67, from_ayah: 1, to_ayah: 3, track: 'contemplator', kind: 'passed', correct: 5, total: 5, created_at: '2026-11-20T10:00:00Z' }];
  window.__recs = [{ id: '00000000-0000-4000-8000-000000000001', child: 'c3', surah: 86, from_ayah: 1, to_ayah: 4, kind: 'explain', day: '2026-12-07', mime: 'audio/webm', bytes: 10, chunks: 1, status: 'pending', created_at: '2026-12-07T10:00:00Z' }];
  window.fetch = async (u, o) => { u = String(u);
    const J = (st, b) => ({ ok: st < 300, status: st, json: async () => b, headers: { get: () => '0-0/0' } });
    if (u.includes('/rest/v1/tafsir_key')) return J(200, [{ key }]);
    if (u.includes('/rest/v1/basair_review')) return J(200, window.__reviews);
    if (u.includes('/rest/v1/basair_audio?')) return J(200, window.__audio);
    if (u.includes('/rest/v1/basair_log')) return J(200, window.__log);
    if (u.includes('/rest/v1/recordings?')) return J(200, window.__recs);
    const m = u.match(/\\/rest\\/v1\\/rpc\\/([a-z_]+)$/);
    if (m) { const b = JSON.parse(o.body || '{}'); window.__rpc.push({ fn: m[1], b });
      if (m[1] === 'basair_audio_begin') return J(200, '00000000-0000-4000-8000-0000000000aa');
      if (m[1] === 'basair_audio_chunk') { const n = window.__rpc.filter(x => x.fn === 'basair_audio_chunk').length; if (n === window.__rpc.find(x => x.fn === 'basair_audio_begin').b.p_chunks) window.__audio = [{ id: '00000000-0000-4000-8000-0000000000aa', surah: 86, from_ayah: 1, to_ayah: 9, mime: 'audio/webm', bytes: 1, chunks: 1, by: 'aya', created_at: '2026-12-05T12:00:00Z' }]; return J(200, true); }
      return { ok: true, status: 204, json: async () => null }; }
    return J(200, []); }; }"""


async def main():
    blob = subprocess.run(['node', '--input-type=module', '-e', MK], capture_output=True, text=True, check=True).stdout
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
            await pg.evaluate(f"window.TAFSIR_BLOB = {blob}")
            await pg.evaluate(f"({MOCK})({json.dumps([role, TEST_KEY])})")
            await pg.evaluate(f"App.setRole({json.dumps(role)})")
            await pg.evaluate("setNow('2026-12-10T15:00:00Z')")  # خميس
            await pg.evaluate("(async () => { await Sync.run(); })()")
            return pg

        async def shown(pg, sub):
            await pg.evaluate(f"go('basair', {json.dumps(sub)})")
            await pg.wait_for_function("!document.querySelector('#app') || !/يُفتح…/.test(document.body.innerText)")
            await pg.wait_for_timeout(150)
            return await pg.evaluate("document.querySelector('main, #app, body').innerText")

        pg = await fresh('aya')
        r = await pg.evaluate("({ has: Tafsir.has(), log: Sync.basair.log.length, rev: Sync.basair.reviews.length })")
        ok('المزامنة تقرأ سجل بصائر والاعتماد', r == {'has': True, 'log': 6, 'rev': 0}, r)
        t = await shown(pg, {'tab': 'review'})
        ok('قائمة الاعتماد: السورتان بمحتواهما، ولم تُعتمدا', 'سورة س67' in t and 'سورة س86' in t and t.count('لم تُعتمد بعد') == 2, t[:300])
        t = await shown(pg, {'tab': 'review', 's': 86})
        ok('صفحة السورة: معنى الآية والكلمة ومعناها والصورة وأسئلة الحلقة بإجاباتها وحدودها', all(x in t for x in ['معنى الآية 4 من 86', 'لفظ4 ← كلمة4', 'سماء ليلية فيها نجم', 'سؤال المستكشف من الطارق', 'جواب المستكشف', 'لا نصف الملك']), t[:400])
        await pg.click("text=عليها ملاحظة")
        r = await pg.evaluate("window.__rpc.filter(x => x.fn === 'basair_review_set').length")
        ok('الملاحظة بلا نص لا تُرسل', r == 0, r)
        await pg.click("text=اعتمدي السورة")
        await pg.wait_for_function("window.__rpc.some(x => x.fn === 'basair_review_set')")
        r = await pg.evaluate("window.__rpc.find(x => x.fn === 'basair_review_set').b")
        ok('الاعتماد يُرسل ببصمة المحتوى', r == {'p_surah': 86, 'p_hash': '2222222222222222', 'p_status': 'approved', 'p_note': None}, r)
        t = await shown(pg, {'tab': 'review'})
        ok('بعد الاعتماد: «معتمدة: آية»', 'معتمدة: آية' in t and t.count('لم تُعتمد بعد') == 1, t[:300])
        await pg.evaluate("Sync.basair.reviews = [{ surah: 67, content_hash: '9999999999999999', status: 'approved', by: 'parent', note: null, at: '2026-12-01T10:00:00Z' }]")
        t = await shown(pg, {'tab': 'review'})
        ok('بصمة قديمة: «تغيّر المحتوى بعد اعتماد ولي الأمر»', 'تغيّر المحتوى بعد اعتماد ولي الأمر' in t, t[:300])

        # ---- الحلقة يوم الخميس
        t = await shown(pg, {})
        ok('يوم الخميس تُفتح الحلقة أولاً', 'أسئلة الحلقة' in t, t[:200])
        ok('ملخص كل طفل من سجل الأسبوع: الأحدث للمقطع، والمراجعات', 'الملك 1–3: اجتاز (4 من 5 من أول مرة)' in t and 'المراجعات: 1 ناجحة من 1' in t and 'الطارق 1–4: سمعه' in t, t[:900])
        ok('لا يظهر ما قبل أسبوع الحلقة', 'لم يجتز' not in t, None)
        ok('عمل الجمعة يدخل حلقة الخميس التالي', 'الملك 4–6: اجتاز (5 من 5 من أول مرة)' in t, t[:900])
        qs = await pg.evaluate("[...document.querySelectorAll('details.bx-q > summary')].map(x => x.textContent)")
        ok('الأسئلة: العائلي من مقاطع الثلاثة، وكل مسار من مقاطع أطفاله', sorted(qs) == sorted(['سؤال عائلي · الملك 1–2: سؤال عائلي من الملك', 'سؤال المتدبّر · الملك 1–3: سؤال المتدبر من الملك', 'سؤال المستكشف · الطارق 4: سؤال المستكشف من الطارق', 'سؤال عائلي · الطارق 1–3: سؤال عائلي من الطارق']), qs)
        ok('عمل الأسبوع', 'الملك 1–2: عمل الملك' in t, None)
        ok('شرح الأصغر ينتظر السماع', 'ينتظر السماع' in t, None)
        await pg.click("button:text-is('سُمِع')")
        await pg.wait_for_function("window.__rpc.some(x => x.fn === 'judge_recording')")
        r = await pg.evaluate("window.__rpc.find(x => x.fn === 'judge_recording').b")
        ok('«سُمِع» يُرسل حكم السماع وحده', r == {'p_id': '00000000-0000-4000-8000-000000000001', 'p_verdict': 'heard', 'p_recitation': None, 'p_note': None}, r)
        r = await pg.evaluate("(() => { window.__recs[0].status = 'pending'; Sync.recordings = window.__recs.map(x => ({ ...x })); go('now'); const c = document.querySelector('#recordings-card'); return c ? { t: c.innerText, b: [...c.querySelectorAll('.btns button')].map(x => x.textContent) } : null; })()")
        ok('بطاقة التسجيلات: الشرح موسوم، وزره «سُمِع» وحده', r and '🎙 شرح بصوته (بصائر)' in r['t'] and r['b'] == ['سُمِع'], r)

        # ---- شرح آية المسجَّل لمقطع
        r = await pg.evaluate("""(async () => {
          const box = BasairExplainBox({ s: 86, a: 1, b: 9 }); document.body.append(box);
          const t1 = box.innerText;
          BasairRec.seg = { s: 86, a: 1, b: 9 }; BasairRec.blob = new Blob([new Uint8Array(600000)], { type: 'audio/webm' });
          const box2 = BasairExplainBox({ s: 86, a: 1, b: 9 }); document.body.append(box2);
          [...box2.querySelectorAll('button')].find(x => x.textContent === 'احفظي على الخادم').click();
          for (let i = 0; i < 50 && !Sync.basair.audio.length; i++) await new Promise(r => setTimeout(r, 50));
          const calls = window.__rpc.filter(x => x.fn.startsWith('basair_audio'));
          return { t1, begin: calls[0] && calls[0].b, chunks: calls.filter(x => x.fn === 'basair_audio_chunk').map(x => [x.b.p_idx, atob(x.b.p_data).length]), after: BasairExplainBox({ s: 86, a: 1, b: 9 }).innerText };
        })()""")
        ok('قبل التسجيل: «لم يُسجَّل بعد» وزر التسجيل لآية', 'لم يُسجَّل بعد' in r['t1'] and 'سجّلي الشرح' in r['t1'], r['t1'])
        ok('الرفع: قطعتان، الأولى 512 كيلوبايت كاملة', r['begin'] == {'p_surah': 86, 'p_from': 1, 'p_to': 9, 'p_mime': 'audio/webm', 'p_bytes': 600000, 'p_chunks': 2} and r['chunks'] == [[0, 524288], [1, 75712]], r)
        ok('بعد الحفظ: مسجَّل، ويُعرض «سجّلي من جديد» و«احذفي التسجيل»', 'مسجَّل' in r['after'] and 'سجّلي من جديد' in r['after'] and 'احذفي التسجيل' in r['after'], r['after'])
        r = await pg.evaluate("BasairExplainBox({ s: 86, a: 3, b: 5 }).innerText")
        ok('مقطع داخل مسجَّل أوسع: يُذكر أن الطفل يسمع أقرب تسجيل', 'أقرب تسجيل' in r, r)

        # ---- الصورة في صفحة الاعتماد (المراجعة 7)
        await pg.evaluate("window.BASAIR_THUMBS = { 'night-star': 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' }")
        await shown(pg, {'tab': 'review', 's': 86})
        r = await pg.evaluate("(() => { const img = document.querySelector('.bx-pic img'); return img ? img.getAttribute('alt') : null; })()")
        ok('صفحة الاعتماد تعرض الصورة نفسها', r == 'سماء ليلية فيها نجم', r)
        await shown(pg, {'tab': 'review', 's': 67})
        r = await pg.evaluate("document.querySelector('.bx-pic').textContent")
        ok('صورة لم تُضف بعد: «لا صورة بعد»', 'لا صورة بعد' in r, r)

        # ---- التسجيل داخل قسم التفسير الحقيقي (المراجعة 6)
        r = await pg.evaluate("""(async () => {
          window.__streams = []; const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
          navigator.mediaDevices.getUserMedia = async c => { const s = await real(c); window.__streams.push(s); return s; };
          go('basair', { tab: 'review' });
          const wrap = TafsirSection([{ s: 86, a: 1, b: 9 }, { s: 86, a: 10, b: 17 }], { explain: true }); document.body.append(wrap);
          const dets = wrap.querySelectorAll('details'); dets[0].open = true; dets[1].open = true;
          for (let i = 0; i < 50 && document.querySelectorAll('.bx-ex').length < 2; i++) await new Promise(r => setTimeout(r, 50));
          const recBtn = [...document.querySelectorAll('.bx-ex[data-ex="86:1-9"] button')].find(b => b.textContent.includes('سجّلي'));
          recBtn.click();
          for (let i = 0; i < 40 && !BasairRec.rec; i++) await new Promise(r => setTimeout(r, 50));
          await new Promise(r => setTimeout(r, 600));
          const stop = [...document.querySelectorAll('.bx-ex[data-ex="86:1-9"] button')].find(b => b.textContent.includes('أوقفي'));
          const other = [...document.querySelectorAll('.bx-ex[data-ex="86:10-17"] button')].find(b => b.textContent.includes('سجّلي'));
          const res = { open: dets[0].open, stop: !!stop, otherDisabled: !!other && other.disabled };
          stop.click();
          for (let i = 0; i < 40 && BasairRec.rec; i++) await new Promise(r => setTimeout(r, 50));
          res.draft = !!BasairRec.blob; res.live = window.__streams.flatMap(s => s.getTracks()).filter(t => t.readyState === 'live').length;
          return res;
        })()""")
        ok('التسجيل لا يطوي القسم، وزر الإيقاف ظاهر، ولا تسجيل ثانٍ معه', r['open'] and r['stop'] and r['otherDisabled'], r)
        ok('بعد الإيقاف: المسودة جاهزة ولا ميكروفون مفتوح', r['draft'] and r['live'] == 0, r)

        # ---- المساعدة وولي الأمر
        pg2 = await fresh('asst')
        t = await shown(pg2, {'tab': 'review', 's': 86})
        ok('المساعدة ترى المحتوى بلا أزرار الاعتماد', 'سؤال المستكشف من الطارق' in t and 'اعتمدي السورة' not in t and 'عليها ملاحظة' not in t, t[-200:])
        r = await pg2.evaluate("BasairExplainBox({ s: 86, a: 1, b: 9 }).innerText")
        ok('المساعدة لا تسجّل الشرح', 'سجّلي' not in r, r)
        pg3 = await fresh('parent')
        t = await shown(pg3, {'tab': 'review', 's': 67})
        ok('ولي الأمر يعتمد بصيغة المذكر', 'اعتمد السورة' in t, t[-200:])
        await pg3.fill('textarea', 'السؤال الثاني يحتاج تبسيطاً')
        await pg3.click("text=عليها ملاحظة")
        await pg3.wait_for_function("window.__rpc.some(x => x.fn === 'basair_review_set')")
        r = await pg3.evaluate("window.__rpc.find(x => x.fn === 'basair_review_set').b")
        ok('الملاحظة تُحفظ بنصها، وتبقى السورة مغلقة', r == {'p_surah': 67, 'p_hash': '1111111111111111', 'p_status': 'flagged', 'p_note': 'السؤال الثاني يحتاج تبسيطاً'}, r)
        r = await pg3.evaluate("(() => { setNow('2026-12-12T15:00:00Z'); go('dash'); return [...document.querySelectorAll('.tf-entry button')].map(x => x.textContent); })()")
        ok('في غير الخميس: زر بصائر بجوار التفسير', any(x.startswith('✦ بصائر') for x in r) and any('التفسير' in x for x in r), r)

        await b.close()
    httpd.shutdown()
    assert not errors, errors
    print(f'AUDIT 0.23 OK ({len(results)} حالة)')

asyncio.run(main())
