"""فحص التطبيق على محاكي أندرويد عبر بروتوكول DevTools لـ WebView (بناء الاختبار وحده يفعّله).
يتحقق أن الواجهة تعمل داخل التطبيق: الأصل الثابت، قاعدة الجهاز، الجسر، بقاء البيانات بعد إعادة التحميل وبعد إيقاف التطبيق،
وبعد قتل العملية في الخلفية أثناء جلسة مفتوحة،
زر الرجوع، واختيار الملفات. يكتب النتائج في JSON ويفشل عند أي خطأ."""
import re
import json, subprocess, sys, time, urllib.request, asyncio
import websockets

PKG, ACT = sys.argv[1], sys.argv[2]
OUT = sys.argv[3]
results = {}


def sh(*a, check=True):
    return subprocess.run(['adb', *a], check=check, capture_output=True, text=True).stdout


RELAUNCHES = 0


def launch():
    sh('shell', 'am', 'start', '-W', '-n', f'{PKG}/{ACT}')


def connect_url():
    for attempt in range(60):
        # التطبيق ليس في المقدمة أو لا عملية له (لوحظ على محاكي CI بعد القتل أو الدوران): يُسجَّل السبب من السجل ويُعاد فتحه
        if attempt in (8, 24, 40) and not sh('shell', 'pidof', PKG, check=False).strip():
            why = [l for l in sh('logcat', '-d', '-t', '3000', check=False).splitlines() if re.search(r'FATAL|ANR in|has died|Force stopping|lowmemorykiller|Killing \d+:app\.lawhat', l)]
            print('RELAUNCH: لا عملية للتطبيق؛ من السجل:', why[-6:], flush=True)
            print('RELAUNCH exit-info:', ' | '.join(l.strip() for l in sh('shell', 'dumpsys', 'activity', 'exit-info', PKG, check=False).splitlines()[:40] if re.search(r'reason=|subreason=|description=|timestamp=|importance=|pss=', l))[:1500], flush=True)
            global RELAUNCHES; RELAUNCHES += 1
            launch(); time.sleep(3)
        socks = [l.split('@')[-1].strip() for l in sh('shell', 'cat', '/proc/net/unix').splitlines() if 'webview_devtools_remote' in l]
        # بعد قتل العملية قد يبقى أكثر من مقبس؛ يُجرَّب كل واحد (الأحدث أولاً) حتى يجيب WebView التطبيق
        pid = sh('shell', 'pidof', PKG, check=False).strip()
        socks = sorted(dict.fromkeys(socks), key=lambda x: (not (pid and x.endswith('_' + pid)), -socks.index(x)))
        for sock in socks:
            sh('forward', '--remove-all', check=False)
            sh('forward', 'tcp:9222', 'localabstract:' + sock)
            try:
                pages = json.load(urllib.request.urlopen('http://127.0.0.1:9222/json', timeout=5))
                pages = [p for p in pages if 'appassets.androidplatform.net' in p.get('url', '')]
                if pages:
                    return pages[0]['webSocketDebuggerUrl']
            except Exception:
                pass
        time.sleep(1)
    # تشخيص قبل الفشل: المقابس، العملية، النشاط في المقدمة، وآخر أخطاء السجل
    print('DIAG socks:', socks, 'pid:', sh('shell', 'pidof', PKG, check=False).strip(), flush=True)
    print('DIAG top:', [l.strip() for l in sh('shell', 'dumpsys', 'activity', 'activities', check=False).splitlines() if 'ResumedActivity' in l][:3], flush=True)
    print('DIAG logcat:', '\n'.join(sh('logcat', '-d', '-t', '400', check=False).splitlines()[-60:]), flush=True)
    raise SystemExit('لم يُعثر على WebView التطبيق')


class Page:
    def __init__(self, ws): self.ws, self.n = ws, 0

    async def ev(self, expr):
        self.n += 1
        await self.ws.send(json.dumps({'id': self.n, 'method': 'Runtime.evaluate', 'params': {'expression': expr, 'awaitPromise': True, 'returnByValue': True, 'userGesture': True}}))
        while True:
            m = json.loads(await self.ws.recv())
            if m.get('id') == self.n:
                r = m.get('result', {})
                if 'exceptionDetails' in r:
                    raise RuntimeError(json.dumps(r['exceptionDetails'], ensure_ascii=False)[:800])
                return r.get('result', {}).get('value')


async def session(fn):
    url = connect_url()
    async with websockets.connect(url, max_size=None) as ws:
        p = Page(ws)
        for _ in range(60):
            if await p.ev("typeof Store !== 'undefined' && !!Store.raw && typeof UI !== 'undefined'"):
                break
            await asyncio.sleep(0.5)
        return await fn(p)


def shot(name):
    time.sleep(1.2)
    subprocess.run(['adb', 'exec-out', 'screencap', '-p'], stdout=open(OUT + '-' + name + '.png', 'wb'))


def ok(name, cond, data):
    results[name] = {'ok': bool(cond), 'data': data}
    print(('PASS ' if cond else 'FAIL ') + name, json.dumps(data, ensure_ascii=False)[:300])


async def main():
    launch(); time.sleep(4)

    async def first(p):
        info = await p.ev("({ origin: location.origin, inApp: AppShell.inApp(), preview: AppShell.preview(), idb: Store.idbOk, ver: BUILD.version, app: AppShell.version(), sw: innerWidth, sh: innerHeight, dpr: devicePixelRatio, persist: Persist.text().slice(0, 40) })")
        ok('الواجهة داخل التطبيق: أصل https ثابت، قاعدة الجهاز، الجسر', info['origin'] == 'https://appassets.androidplatform.net' and info['inApp'] and info['idb'], info)
        await p.ev("(async () => { App.setRole('aya'); Store.add({ id: 'apk-probe', type: 'note', child: 'c1', text: 'فحص المحاكي' }); await Store.durable(); App.view = 'logs'; UI.rerender(); return true; })()")
        n = await p.ev("Store.raw.filter(e => e.id === 'apk-probe').length")
        ok('تسجيل ملاحظة وحفظها', n == 1, n)
        return info
    info = await session(first)

    async def reload(p):
        await p.ev("(setTimeout(() => location.reload(), 200), true)")
    await session(reload); time.sleep(3)

    async def after_reload(p):
        return await p.ev("Store.raw.filter(e => e.id === 'apk-probe').length")
    n = await session(after_reload)
    ok('بعد إعادة تحميل الصفحة: الملاحظة باقية', n == 1, n)

    sh('shell', 'am', 'force-stop', PKG); time.sleep(2); launch(); time.sleep(4)
    n = await session(after_reload)
    ok('بعد إيقاف التطبيق وتشغيله: الملاحظة باقية (قاعدة الجهاز دائمة)', n == 1, n)

    # قتل العملية في الخلفية أثناء جلسة مفتوحة (0.15): المعلمة تنتقل إلى تطبيق المكالمة، والنظام يغلق التطبيق لتوفير الذاكرة
    async def open_session(p):
        return await p.ev("""(async () => { App.setRole('asst'); const s = PLAN.find(x => x.kind === 'noon' && x.child === 'c1'); startSession(s);
            const a = Store.settings.active; a.steps.push('second'); saveActive();
            Store.add({ id: 'kill-probe', type: 'error', child: 'c1', page: 582, surah: 78, ayah: 1, etype: 'hesitate' }); await Store.durable();
            return { sid: a.sid, key: a.key, errSid: (Store.raw.find(e => e.id === 'kill-probe') || {}).sid }; })()""")
    sess = await session(open_session)
    # الشاشة تبقى مضاءة ما دامت الجلسة مفتوحة (0.16): علم KEEP_SCREEN_ON على نافذة التطبيق
    time.sleep(1)
    win = sh('shell', 'dumpsys', 'window', 'windows', check=False)
    ok('أثناء الجلسة: نافذة التطبيق تطلب إبقاء الشاشة مضاءة', 'KEEP_SCREEN_ON' in win, [l.strip()[:120] for l in win.splitlines() if 'KEEP_SCREEN_ON' in l][:2])
    sh('shell', 'input', 'keyevent', 'KEYCODE_HOME'); time.sleep(2)
    sh('shell', 'am', 'kill', PKG); time.sleep(2)
    alive = sh('shell', 'pidof', PKG, check=False).strip()
    if alive:  # بعض الصور لا تقتل بـ am kill؛ القتل بالإشارة يماثل إغلاق النظام للعملية
        sh('shell', 'run-as', PKG, 'kill', '-9', alive, check=False); time.sleep(1)
        if sh('shell', 'pidof', PKG, check=False).strip():
            sh('shell', 'am', 'force-stop', PKG); time.sleep(1)
    killed = not sh('shell', 'pidof', PKG, check=False).strip()
    launch(); time.sleep(4)

    async def after_kill(p):
        return await p.ev("""(() => { App.setRole('asst'); App.view = 'now'; UI.rerender(); const a = Store.settings.active;
            return { active: !!a, sid: a && a.sid, steps: a ? a.steps : null, err: Store.raw.filter(e => e.id === 'kill-probe').length,
              inSession: document.querySelector('main').innerText.includes(SESSION_KINDS.noon.name) }; })()""")
    r = await session(after_kill)
    ok('بعد قتل العملية أثناء الجلسة: الخطأ المسجل باقٍ والجلسة تعود من الخطوة نفسها', killed and r['err'] == 1 and r['active'] and r['sid'] == sess['sid'] and 'second' in (r['steps'] or []) and r['inSession'] and sess['errSid'] == sess['sid'], {'killed': killed, 'before': sess, 'after': r})
    shot('after-kill')

    async def end_session(p):
        return await p.ev("(() => { Store.settings.active = null; Store.saveSettings(); App.setRole('aya'); UI.rerender(); return true; })()")
    await session(end_session)
    # بداية نظيفة لبقية الفحوص (كما قبل اختبار القتل)
    sh('shell', 'am', 'force-stop', PKG); time.sleep(2); launch(); time.sleep(4)

    async def back_modal(p):
        await p.ev("(() => { App.setRole('aya'); App.view = 'logs'; UI.rerender(); UI.confirm('اختبار الرجوع', () => {}); return true; })()")
        return True
    await session(back_modal)

    async def after_back(p):
        return await p.ev("({ modal: !!document.querySelector('.modal'), view: App.view, focus: document.hasFocus() })")

    async def poll(pred, tries=10):
        r = None
        for _ in range(tries):
            r = await session(after_back)
            if pred(r):
                break
            time.sleep(0.5)
        return r
    # الواجهة في المقدمة ومستقرة قبل ضغط الرجوع (ضغطة واحدة لكل خطوة؛ لا إعادة)
    time.sleep(2)
    print('قبل الرجوع:', sh('shell', 'dumpsys', 'activity', 'activities', check=False).count('app.lawhat.muallima'), flush=True)
    sh('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    before = RELAUNCHES
    r = await poll(lambda r: not r['modal'])
    if RELAUNCHES > before:  # العملية اختفت على المحاكي فأعيد فتح التطبيق وضاعت الحالة: تُعاد الخطوة مرة واحدة ويُطبع سبب الخروج أعلاه
        print('WARN: أعيدت خطوة الرجوع بعد اختفاء العملية', flush=True)
        await session(back_modal); time.sleep(2)
        sh('shell', 'input', 'keyevent', 'KEYCODE_BACK')
        r = await poll(lambda r: not r['modal'])
    ok('زر الرجوع يغلق النافذة المفتوحة', r['modal'] is False and r['view'] == 'logs', r)
    time.sleep(1)
    sh('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    r = await poll(lambda r: r['view'] == 'now')
    ok('الرجوع التالي يعود إلى الشاشة الرئيسية لا يخرج', r['view'] == 'now', r)
    shot('now')

    async def chooser(p):
        await p.ev("(() => { App.setRole('parent'); App.view = 'settings'; UI.rerender(); const i = document.querySelector('input[type=file]'); i.click(); return true; })()")
        return True
    await session(chooser); time.sleep(3)
    acts = sh('shell', 'dumpsys', 'activity', 'activities', check=False)
    top = [l.strip() for l in acts.splitlines() if 'ResumedActivity' in l][:3]
    ok('اختيار ملف للاستيراد يفتح نافذة ملفات النظام', any(x in ' '.join(top).lower() for x in ('documentsui', 'resolveractivity', 'chooseractivity', 'intentresolver')), top)
    shot('chooser')
    sh('shell', 'input', 'keyevent', 'KEYCODE_BACK'); time.sleep(1.5)

    async def chooser_closed(p):
        # إن أغلق النظام عملية التطبيق ونافذة الملفات فوقه (يحدث على محاكي الهاتف) عاد التطبيق إلى شاشة الدخول بلا <main>:
        # السجلات سليمة والحساب يُدخل من جديد. الفحص يدخل الدور ثم يتحقق، ويذكر ذلك في النتيجة (relogin)
        return await p.ev("(() => { const loaded = typeof Store !== 'undefined' && Array.isArray(Store.raw) && typeof App !== 'undefined' && typeof UI !== 'undefined'; let relogin = false; if (loaded && !document.querySelector('main') && document.querySelector('.login')) { App.setRole('parent'); App.view = 'settings'; UI.rerender(); relogin = true; } return { ok: loaded && document.querySelector('main') !== null, errors: loaded ? UI.errors.length : -1, relogin, probe: loaded ? Store.raw.filter(e => e.id === 'apk-probe').length : -1 }; })()")
    before_chooser = RELAUNCHES
    r = await session(chooser_closed)
    for _ in range(30):  # إن اختفت العملية على المحاكي (موت خدمات Google) يُعاد فتح التطبيق؛ يُنتظر اكتمال تحميله
        if r['ok']:
            break
        # نافذة ملفات النظام قد تحتاج رجوعاً ثانياً (الأول يغلق درجها الجانبي) فتبقى فوق التطبيق
        acts = sh('shell', 'dumpsys', 'activity', 'activities', check=False)
        if any('ResumedActivity' in l and 'documentsui' in l.lower() for l in acts.splitlines()):
            sh('shell', 'input', 'keyevent', 'KEYCODE_BACK')
        time.sleep(1.5); r = await session(chooser_closed)
    if r.get('relogin') or RELAUNCHES > before_chooser:
        print('WARN: أغلق النظام عملية التطبيق أثناء نافذة الملفات؛ عاد إلى شاشة الدخول والسجلات باقية', flush=True)
    ok('إغلاق نافذة الملفات دون اختيار يعيد التطبيق سليماً', r['ok'] and r['errors'] == 0 and r.get('probe') == 1, r)

    async def settings(p):
        await p.ev("(() => { App.setRole('parent'); App.view = 'settings'; UI.rerender(); scrollTo(0, document.body.scrollHeight); return true; })()")
        return await p.ev("document.querySelector('main').innerText.includes('تطبيق أندرويد')")
    r = await session(settings)
    ok('الإعدادات تعرض بطاقة «تطبيق أندرويد»', r, r)
    shot('settings')

    # الدوران: الصفحة لا تُعاد (الحالة في الذاكرة باقية)
    async def mark(p):
        return await p.ev("(window.__mark = Math.random(), window.__mark)")
    m = await session(mark)

    async def get_mark(p):
        return await p.ev("({ m: window.__mark, w: innerWidth, h: innerHeight })")
    before = await session(get_mark)
    sh('shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0')
    sh('shell', 'settings', 'put', 'system', 'user_rotation', '1')
    for _ in range(20):
        time.sleep(0.5)
        r = await session(get_mark)
        if (r['w'] > r['h']) != (before['w'] > before['h']):
            break
    ok('الدوران لا يعيد تحميل الصفحة (والأبعاد تنقلب)', r['m'] == m and (r['w'] > r['h']) != (before['w'] > before['h']), {'before': before, 'after': r})

    async def land(p):
        await p.ev("(() => { App.setRole('aya'); App.view = 'now'; UI.rerender(); scrollTo(0, 0); return true; })()")
        return True
    await session(land)
    shot('rotated')
    sh('shell', 'settings', 'put', 'system', 'user_rotation', '0'); time.sleep(2)

    # السجلات بأزرار التراجع (آية ترى زراً على سجلها وسجل المساعدة)
    async def logs(p):
        await p.ev("""(async () => { App.role = ROLES.asst; Store.add({ type: 'outcome', child: 'c1', page: 582, step: 'far', result: 'clean' });
            App.setRole('aya'); App.view = 'logs'; UI.rerender(); await Store.durable(); scrollTo(0, 0); return true; })()""")
        return await p.ev("[...document.querySelectorAll('main tr button')].filter(b => b.textContent === 'تراجع').length")
    n = await session(logs)
    ok('«السجلات» داخل التطبيق: أزرار التراجع ظاهرة', n >= 2, n)
    shot('logs')

    # اعتماد التطبيق على مزوّد خطوط Google مصدره WebView نفسه (يطلب «Noto Color Emoji Compat» من خدمات Google)، لا CSS الصفحة: بقي مع خط النظام،
    # فالمفحوص هنا ما يهمّ: إن أوقف النظام خدمات Google فأُغلق التطبيق، يعود ببياناته سليماً. وتُطبع طلبات الخطوط للتشخيص.
    # LM0166-04: لقطة معرّفات ومحتويات كل السجلات والجلسة الجارية قبل القتل، ثم قراءة فقط بعده بلا أي كتابة، ومطابقة تامة.
    SNAP = """(async () => { await Store.durable(); const rows = Store.raw.map(e => JSON.stringify(Store.clean(e))).sort();
        const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rows.join('\\n'))))].map(x => x.toString(16).padStart(2, '0')).join('');
        const a = Store.settings.active; return { n: rows.length, ids: Store.raw.map(e => e.id).sort().join(','), hash: h, sid: a ? a.sid : null, cur: a ? a.cur : null, kind: a ? a.kind : null }; })()"""

    async def gms_before(p):
        await p.ev("""(async () => { App.setRole('asst'); startSession(PLAN.find(s => s.kind === 'noon' && s.child === 'c1')); Store.settings.active.cur = 1; saveActive();
            Store.add({ id: 'gms-probe', type: 'note', text: 'قبل إيقاف خدمات Google' }); UI.rerender(); await Store.durable(); return true; })()""")
        return await p.ev(SNAP)
    before_snap = await session(gms_before)
    pid0 = sh('shell', 'pidof', PKG, check=False).strip()
    prov = sh('shell', 'dumpsys', 'activity', 'providers', 'com.google.android.gms/.fonts.provider.FontsProvider', check=False)
    fl = [l.split(': ', 1)[-1][:200] for l in sh('logcat', '-d', '-t', '20000', check=False).splitlines() if re.search(r'FontLog|FontsProvider|FontsContract|fonts\.provider', l) and 'Killing' not in l]
    print('INFO fonts: client=%s | %s' % (PKG in prov, ' || '.join(dict.fromkeys(fl))[:1200]), flush=True)
    sh('shell', 'am', 'force-stop', 'com.google.android.gms', check=False); time.sleep(5)
    pid1 = sh('shell', 'pidof', PKG, check=False).strip()
    survived = bool(pid0) and pid0 == pid1
    # نتيجتان منفصلتان: «بقي حياً» معلومة تُسجَّل ولا تُشترط؛ «احتاج إعادة فتح» يعيد الاختبار فتحه بنفسه (كما تفعل المعلمة)، ثم المطابقة شرط
    print('INFO gms-kill: before=%s after=%s -> %s' % (pid0, pid1, 'بقي حياً' if survived else 'أُغلق واحتاج إعادة فتح'), flush=True)
    results['__gms_survived'] = {'ok': True, 'data': survived}
    if not survived:
        launch(); time.sleep(4)

    async def gms_after(p):
        return await p.ev(SNAP)
    after_snap = await session(gms_after)
    ok('بعد إيقاف خدمات Google قسراً (%s): كل السجلات بمعرّفاتها ومحتواها والجلسة وخطوتها مطابقة لما قبله، بلا أي كتابة بينهما' % ('بقي التطبيق حياً' if survived else 'بعد إعادة فتح التطبيق'),
       after_snap == before_snap and before_snap['n'] > 0 and 'gms-probe' in before_snap['ids'] and before_snap['sid'] and before_snap['cur'] == 1, {'before': {k: v for k, v in before_snap.items() if k != 'ids'}, 'after': {k: v for k, v in after_snap.items() if k != 'ids'}})

    json.dump({'info': info, 'results': results}, open(OUT + '.json', 'w'), ensure_ascii=False, indent=1)
    bad = [k for k, v in results.items() if not v['ok']]
    if bad:
        raise SystemExit('فشل: ' + '، '.join(bad))

asyncio.run(main())
