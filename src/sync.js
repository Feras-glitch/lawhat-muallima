/* ===== التزامن الاختياري مع خادم Supabase ===== */
/* هوية الخادم = رابط المشروع مطبَّعاً. لكل خادم حالته المستقلة في settings.servers:
   قبول صريح (accepted)، مؤشر السحب، المرفوضات، وتقرير آخر مطابقة.
   وفي كل سجل: e.sv = الخوادم التي ثبت وجوده عليها، e.rj = الخوادم التي رفضته رفضاً دائماً.
   الجلسة مربوطة بالخادم الذي أصدرها (sbSession.sid) فلا تنتقل إلى غيره. */
function serverId(url) { return String(url || '').trim().replace(/\/+$/, '').toLowerCase(); }
const hasIn = (arr, v) => Array.isArray(arr) && arr.includes(v);
const PUSH_CHUNK = 500;
const PAGE = 1000;

const Sync = {
  timer: null, busy: false, lastError: null, lastOk: null, incomplete: false, lastIds: null, RECHECK_MS: 60000, RECONCILE_EVERY_MS: 6 * 3600e3,
  cfg() {
    const s = Store.settings;
    if (!s.sbUrl || !s.sbKey || s.localMode) return null;
    const id = serverId(s.sbUrl);
    if (!(s.servers && s.servers[id] && s.servers[id].accepted)) return null;
    /* gen = جيل بيانات الجهاز: الحذف يرفعه، فتُبطل كل جولة بدأت قبله (LM0121-R2-02) */
    return { url: s.sbUrl.trim().replace(/\/+$/, ''), key: s.sbKey.trim(), id, gen: Store.gen };
  },
  sid() { const c = this.cfg(); return c ? c.id : null; },
  st(id) { id = id || this.sid(); if (!id) return null; return (Store.settings.servers || {})[id] || null; },
  session() { const s = Store.settings.sbSession; return s && s.sid && s.sid === this.sid() ? s : null; },
  role() { return this.session() && ROLES[Store.settings.sbRole] ? Store.settings.sbRole : null; },
  token() { const s = this.session(); return s && s.access_token; },
  headers(json) {
    const c = this.cfg(); const h = { apikey: c.key, Authorization: 'Bearer ' + (this.token() || c.key) };
    if (json) h['Content-Type'] = 'application/json';
    return h;
  },
  async login(email, password) {
    const c = this.cfg(); if (!c) throw new Error('لم يُضبط الخادم');
    const r = await fetch(`${c.url}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: c.key, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error_description || j.msg || 'فشل الدخول');
    Store.settings.sbSession = { sid: c.id, access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Date.now() + (j.expires_in || 3600) * 1000, email: j.user && j.user.email };
    let role = null;
    try {
      const pr = await fetch(`${c.url}/rest/v1/profiles?select=role&user_id=eq.${j.user.id}`, { headers: { apikey: c.key, Authorization: 'Bearer ' + j.access_token } });
      const rows = await pr.json(); role = rows && rows[0] && rows[0].role;
    } catch (e) {}
    Store.settings.sbRole = ROLES[role] ? role : null;
    this.revokedMsg = null;
    if (!Store.settings.sbRole) Store.settings.sbSession = null; /* حساب بلا دور لا تُحفظ جلسته على الجهاز */
    Store.saveSettings();
    return Store.settings.sbRole;
  },
  async refresh() {
    const c = this.cfg(); const s = this.session(); if (!c || !s || !s.refresh_token) return false;
    if (Date.now() < s.expires_at - 60000) return true;
    const r = await fetch(`${c.url}/auth/v1/token?grant_type=refresh_token`, { method: 'POST', headers: { apikey: c.key, 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: s.refresh_token }) });
    if (!r.ok) { Store.settings.sbSession = null; Store.saveSettings(); return false; }
    const j = await r.json();
    Store.settings.sbSession = { sid: c.id, access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Date.now() + (j.expires_in || 3600) * 1000, email: s.email };
    Store.saveSettings(); return true;
  },
  logout() { Store.settings.sbSession = null; Store.settings.sbRole = null; Store.saveSettings(); },
  /* دور الحساب على الخادم الآن (سياسة read_own_profile تعيد صف الحساب وحده): null = لا دور، undefined = تعذّر التحقق.
     يُفحص كل جولة: حساب سُحب دوره يقرأ صفراً (read_family) ويُرفض رفعه، فلو استمرت الجولة لظن الجهاز أن الخادم فقد سجلاته
     ولَعَلَّم سجلاته مرفوضة. لذلك يخرج من الحساب ولا يُغيّر شيئاً من سجلاته */
  async serverRole(c) {
    try { const r = await fetch(`${c.url}/rest/v1/profiles?select=role`, { headers: this.headers() }); if (!r.ok) return undefined; const rows = await r.json(); const role = Array.isArray(rows) && rows[0] ? rows[0].role : null; return ROLES[role] ? role : null; } catch (e) { return undefined; }
  },
  revokedMsg: null,
  revoke(role) {
    Store.settings.sbSession = null; Store.settings.sbRole = null; Store.saveSettings();
    this.revokedMsg = role ? `تغيّر دور هذا الحساب على الخادم إلى «${ROLES[role].name}»؛ أعيدي الدخول` : 'لم يعد لهذا الحساب دور على الخادم (سُحب أو حُذف)؛ خرج الجهاز من الحساب، وسجلاته باقية كما هي ولم يُعلَّم منها شيء مرفوضاً';
    this.lastError = this.revokedMsg;
  },

  /* ===== تغيير الخادم ===== */
  isKnown(url) { const all = Store.settings.servers || {}; const x = all[serverId(url)]; return !!(x && x.accepted); },
  /* الانتقال إلى خادم مقبول (أو قبوله الآن بعد اختيار صريح): لا تنتقل الجلسة ولا المؤشر، وتُجرى مطابقة كاملة عند أول تزامن */
  switchTo(url, key) {
    const s = Store.settings; const id = serverId(url);
    s.servers = s.servers || {};
    if (!s.servers[id]) s.servers[id] = { cursor: null, rejected: [], since: Date.now() };
    Object.assign(s.servers[id], { accepted: true, needReconcile: true });
    s.sbUrl = url.trim(); s.sbKey = key.trim(); s.localMode = false;
    s.sbSession = null; s.sbRole = null;
    this.lastError = null; this.lastOk = null; this.incomplete = false; this.lastIds = null; this.revokedMsg = null;
    Store.saveSettings();
  },
  /* عدد سجلات هذا الجهاز بحسب حالتها على خادم: سجلات الدور الحالي المنتظرة، وسجلات أدوار أخرى ليست عليه */
  counts(id) {
    id = id || this.sid(); const me = this.role(); const r = { ownPending: 0, waitingTarget: 0, others: {}, othersTotal: 0, rejected: 0, conflicts: 0, kept: 0 };
    if (!id) return r;
    let byId = null;
    /* علامة التعارض مع تعارض مفتوح = ينتظر الحسم؛ وبلا مفتوح = اختلاف أُبقي عمداً (نسخة الجهاز) — كلاهما ليس «مطابقاً» */
    const open = new Set(Store.openConflicts('server:' + id).map(x => x.id));
    for (const e of Store.raw) {
      if (hasIn(e.sv, id)) continue;
      if (hasIn(e.cf, id)) { if (open.has(e.id)) r.conflicts++; else r.kept++; continue; }
      if (hasIn(e.rj, id)) { r.rejected++; continue; }
      if (me && e.by === me) {
        r.ownPending++;
        if (e.type === 'undo') { byId = byId || new Map(Store.raw.map(x => [x.id, x])); const t = byId.get(e.target); if (!t || !hasIn(t.sv, id)) r.waitingTarget++; }
      } else { const k = e.by || '?'; r.others[k] = (r.others[k] || 0) + 1; r.othersTotal++; }
    }
    return r;
  },

  /* ===== تصنيف الأخطاء ===== */
  /* ترتيب المؤشرات: الوقت ثم المعرّف (نصوص الخادم بصيغة واحدة فتُقارن نصاً عند تساوي الميلي ثانية) */
  cmpCursor(a, b) { if (a.t === b.t) return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; const d = Date.parse(a.t) - Date.parse(b.t); return d || (a.t < b.t ? -1 : 1); },
  isPermanent(status) { return [400, 403, 409, 422].includes(status); },
  transientMsg(status) { return status === 401 ? 'انتهت الجلسة، أعيدي الدخول' : status === 429 ? 'الخادم مشغول (حدّ الطلبات)؛ سيُعاد الرفع تلقائياً' : status >= 500 ? `عطل مؤقت في الخادم (${status})؛ سيُعاد الرفع تلقائياً` : `تعذّر الرفع مؤقتاً (${status})؛ سيُعاد تلقائياً`; },
  schedule() { if (!this.cfg()) return; clearTimeout(this.timer); this.timer = setTimeout(() => this.run(), 1500); },
  /* أي تغيير للخادم أثناء الجولة يوقفها: لا يُكتب مؤشر أو علامة لخادم على خادم آخر */
  guard(c) {
    if (this.sid() !== c.id) throw new Error('تغيّر الخادم أثناء المزامنة؛ أُوقفت الجولة');
    if (c.gen !== undefined && Store.gen !== c.gen) throw new Error('حُذفت سجلات الجهاز أثناء المزامنة؛ أُهملت الجولة ولم يُستورد منها شيء');
  },

  async run() {
    const c = this.cfg();
    if (!c || this.busy || !navigator.onLine) return;
    this.busy = true;
    try {
      if (!(await this.refresh())) { this.lastError = this.revokedMsg || 'انتهت الجلسة، أعيدي الدخول'; return; }
      const sr = await this.serverRole(c); this.guard(c);
      if (sr !== undefined && sr !== Store.settings.sbRole) { this.revoke(sr); return; }
      const st = this.st(c.id);
      /* مطابقة بالمعرّفات كل 6 ساعات مهما كان العدد: فقدُ سجلٍ مع زيادة غيره يُبقي العدد كما هو ولا يكشفه فحص العدد */
      const full = !!st.needReconcile || Date.now() - (st.reconciledAt || 0) > this.RECONCILE_EVERY_MS;
      if (full) await this.reconcile(c);
      await this.push(c);
      let n = await this.pull(c);
      /* ما سُحب (أو عُلّم «على الخادم») قد يكون هدفاً لتراجع منتظر: يُرفع في الجولة نفسها. بلا منتظر = لا طلب */
      await this.push(c);
      /* اختصار رخيص كل جولة (لا يكشف كل نقص؛ المطابقة الدورية أعلاه تكشف الباقي): خادم يحمل أقل مما ثبت رفعه إليه */
      if (!full && !this.incomplete && await this.countMismatch(c)) { await this.reconcile(c); await this.push(c); n += await this.pull(c); }
      /* تقرير «لم تكتمل» يُعاد فحصه تلقائياً متى خلا الجهاز مما ينتظر، فيتحول إلى «اكتملت» دون تدخل */
      const rp = st.report; const otherThanKept = rp && (rp.ownPending || rp.othersTotal || rp.rejected || rp.conflicts || rp.serverOnly || rp.incomplete);
      if (!this.incomplete && rp && !rp.complete && otherThanKept && Date.now() - (st.reconciledAt || 0) > this.RECHECK_MS) {
        const k = this.counts(c.id);
        if (!k.ownPending && !k.othersTotal && !st.rejected.length && !Store.openConflicts('server:' + c.id).length) { await this.reconcile(c); n += await this.pull(c); }
      }
      if (this.lastIds && this.lastIds.sid === c.id) this.writeReport(c);
      await this.pushPassages(c);
      await this.pullRecordings(c);
      await this.pullTafsirKey(c);
      await this.pullTuhfa(c);
      await this.pullBasair(c);
      this.guard(c);
      const rejN = st.rejected.length;
      this.lastOk = Date.now();
      this.lastError = this.incomplete ? 'المزامنة لم تكتمل بعد (دفعة كبيرة)؛ تُستكمل تلقائياً' : rejN ? `${rejN} سجل مرفوض بانتظار المعالجة (الإعدادات ← المرفوضات)` : null;
      Store.saveSettings();
      const playing = [...document.querySelectorAll('audio')].some(a => !a.paused);
      if (n || (this.recChanged && ['now', 'dash', 'children', 'tafsir', 'basair'].includes(App.view) && !playing)) UI.rerender();
      this.recChanged = false;
    } catch (err) { this.lastError = err.message; }
    finally { this.busy = false; UI.renderStatus(); }
  },

  /* ===== مقطع اليوم لأجهزة الأطفال (0.17) =====
     المعلمتان فقط ترفعانه، وما لم يتغيّر لا يُرسل. فشله لا يوقف المزامنة ولا يُعدّ خطأ: خادم قديم بلا الجدول يُتجاهل */
  async pushPassages(c) {
    try {
      const role = this.role(); if (role !== 'aya' && role !== 'asst') return 0;
      const st = this.st(c.id); if (!st) return 0;
      const day = todayKey(), sent = st.passages || {}, rows = [], keys = {};
      for (const child of CHILD_ORDER) {
        const p = dailyPassage(child); if (!p) continue;
        const k = `${day}|${p.page}|${p.from}|${p.to}`;
        if (sent[child] === k) continue;
        keys[child] = k; rows.push({ child, day, page: p.page, line_from: p.from, line_to: p.to, by: role, updated_at: new Date().toISOString() });
      }
      if (!rows.length) return 0;
      const r = await fetch(`${c.url}/rest/v1/daily_passage?on_conflict=child,day`, { method: 'POST', headers: Object.assign(this.headers(true), { Prefer: 'resolution=merge-duplicates,return=minimal' }), body: JSON.stringify(rows) });
      if (!r.ok) { this.passageError = r.status; return 0; }
      if (this.sid() !== c.id) return 0;
      st.passages = Object.assign({}, sent, keys); this.passageError = null;
      return rows.length;
    } catch (e) { this.passageError = 'net'; return 0; }
  },
  /* رمز جهاز الطفل: يصدره حساب ولي الأمر، ويُعرض مرة واحدة. الرابط يجمع عنوان الخادم ومفتاحه العام والرمز ليُلصق في تطبيق الطفل */
  async deviceCode(child, revoke) {
    const c = this.cfg(); if (!c || this.role() !== 'parent') throw new Error('يلزم دخول حساب ولي الأمر على الخادم');
    if (!(await this.refresh())) throw new Error('انتهت الجلسة، أعد الدخول');
    const r = await fetch(`${c.url}/rest/v1/rpc/${revoke ? 'revoke_device_code' : 'create_device_code'}`, { method: 'POST', headers: this.headers(true), body: JSON.stringify({ p_child: child }) });
    if (!r.ok) throw new Error(r.status === 404 ? 'الخادم لم يُحدَّث بعد: نفّذ SQL الإعداد الجديد' : 'تعذّر الطلب (' + r.status + ')');
    if (revoke) return null;
    const code = await r.json();
    if (typeof code !== 'string' || !/^[A-Z2-9]{16}$/.test(code)) throw new Error('رد غير متوقع من الخادم');
    const pretty = code.match(/.{4}/g).join('-');
    const link = 'rq1.' + btoa(JSON.stringify({ u: c.url, k: c.key, c: code })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return { code: pretty, link };
  },

  /* ===== تسجيلات الأطفال من رفيق القرآن (0.19) =====
     القائمة بلا صوت تُقرأ بعد كل مزامنة؛ الصوت يُنزَّل عند «استمعي» قطعةً قطعة؛ الحكم لآية والمساعدة، والخادم يحذف الصوت بعده */
  recordings: [], recError: null, recAt: 0, recChanged: false,
  async pullRecordings(c) {
    try {
      if (!['aya', 'asst', 'parent'].includes(this.role())) return;
      const r = await fetch(`${c.url}/rest/v1/recordings?select=id,child,surah,from_ayah,to_ayah,kind,day,mime,bytes,chunks,status,recitation,note,judged_by,judged_at,created_at&order=created_at.desc&limit=60`, { headers: this.headers() });
      if (!r.ok) { this.recError = r.status; return; }
      let rows = await r.json();
      /* 0.24: «أشرح بصوتي» في الأسبوعين الأخيرين يُقرأ وحده، فلا يخرج من القائمة بكثرة التسجيلات الأخرى */
      const since = new Date(Date.now() - 15 * 864e5).toISOString();
      const rx = await fetch(`${c.url}/rest/v1/recordings?select=id,child,surah,from_ayah,to_ayah,kind,day,mime,bytes,chunks,status,recitation,note,judged_by,judged_at,created_at&kind=eq.explain&created_at=gte.${since}&order=created_at.desc&limit=200`, { headers: this.headers() });
      if (rx.ok && Array.isArray(rows)) { const more = await rx.json(); if (Array.isArray(more)) rows = rows.concat(more.filter(m => !rows.some(x => x.id === m.id))); }
      if (this.sid() !== c.id || !Array.isArray(rows)) return;
      const sig = x => x.map(y => y.id + y.status).join();
      const before = sig(this.recordings);
      this.recordings = rows.filter(x => x && /^[0-9a-f-]{36}$/.test(String(x.id)) && /^c[1-3]$/.test(String(x.child)) && Number.isInteger(x.surah) && Number.isInteger(x.chunks));
      this.recAt = Date.now(); this.recError = null;
      this.recChanged = sig(this.recordings) !== before;
    } catch (e) { this.recError = 'net'; }
  },
  async recordingAudio(rec) {
    const c = this.cfg(); if (!c) throw new Error('لم يُضبط الخادم');
    if (!(await this.refresh())) throw new Error('انتهت الجلسة، أعيدي الدخول');
    const parts = [];
    for (let i = 0; i < rec.chunks; i++) {
      const r = await fetch(`${c.url}/rest/v1/recording_chunks?recording_id=eq.${rec.id}&idx=eq.${i}&select=data`, { headers: this.headers() });
      if (!r.ok) throw new Error('تعذّر تنزيل التسجيل (' + r.status + ')');
      const j = await r.json(); const hex = j && j[0] && j[0].data;
      if (typeof hex !== 'string' || !/^\\x([0-9a-f]{2})+$/.test(hex)) throw new Error('الصوت لم يعد على الخادم');
      const u = new Uint8Array((hex.length - 2) / 2);
      for (let k = 0; k < u.length; k++) u[k] = parseInt(hex.substr(2 + k * 2, 2), 16);
      parts.push(u);
    }
    return new Blob(parts, { type: /^audio\/[a-z0-9.+-]+/.test(String(rec.mime)) ? String(rec.mime).split(';')[0] : 'audio/webm' });
  },
  /* ===== النسخة الأسبوعية (0.20): ولي الأمر يسجّل بصمة المفتاح ويرى آخر قراءة ===== */
  async rpcParent(fn, body) {
    const c = this.cfg(); if (!c || this.role() !== 'parent') throw new Error('هذا لحساب ولي الأمر على الخادم');
    if (!(await this.refresh())) throw new Error('انتهت الجلسة، أعد الدخول');
    const r = await fetch(`${c.url}/rest/v1/rpc/${fn}`, { method: 'POST', headers: this.headers(true), body: JSON.stringify(body || {}) });
    if (!r.ok) throw new Error(r.status === 404 ? 'الخادم لم يُحدَّث بعد: نفّذ SQL الإعداد الجديد' : 'تعذّر الطلب (' + r.status + ')');
    return r.status === 204 ? null : r.json();
  },
  async setBackupKey(key) { await this.rpcParent('set_backup_key', { p_hash: await ServerBackup.tokenHash(key) }); },
  async backupStatus() { const rows = await this.rpcParent('backup_status'); return Array.isArray(rows) && rows[0] ? rows[0] : null; },
  /* 0.22: سطر تقدّم رفاق التحفة لكل طفل (يرسله جهاز الطفل برمز جهازه). يُحفظ على الجهاز ليظهر بلا إنترنت */
  async pullTuhfa(c) {
    try {
      if (!['aya', 'asst', 'parent'].includes(this.role())) return;
      const r = await fetch(`${c.url}/rest/v1/tuhfa_progress?select=child,done,total,last_section,stars,day,updated_at`, { headers: this.headers() });
      if (!r.ok) return;
      const rows = await r.json();
      if (this.sid() !== c.id || !Array.isArray(rows)) return;
      const m = {};
      for (const x of rows) if (x && /^c[1-3]$/.test(String(x.child)) && Number.isInteger(x.done) && Number.isInteger(x.total)) m[x.child] = { done: x.done, total: x.total, last: typeof x.last_section === 'string' ? x.last_section.slice(0, 80) : '', stars: Number.isInteger(x.stars) ? x.stars : 0, day: /^\d{4}-\d{2}-\d{2}$/.test(String(x.day)) ? x.day : null };
      if (JSON.stringify(m) !== JSON.stringify(Store.settings.tuhfa || {})) { Store.settings.tuhfa = m; Store.saveSettings(); if (['dash', 'children'].includes(App.view)) this.recChanged = true; }
    } catch (e) { /* بلا شبكة: يبقى آخر ما وصل */ }
  },
  /* 0.21: مفتاح التفسير، مرة واحدة لكل جهاز (يتجدد إن تغيّر نص التفسير المشفّر في إصدار لاحق) */
  async pullTafsirKey(c) {
    try {
      if (!['aya', 'asst', 'parent'].includes(this.role()) || typeof TAFSIR_BLOB === 'undefined' || Tafsir.has()) return;
      const r = await fetch(`${c.url}/rest/v1/tafsir_key?select=key&id=eq.1`, { headers: this.headers() });
      if (!r.ok) return;
      const rows = await r.json();
      if (this.sid() === c.id && Array.isArray(rows) && rows[0] && await Tafsir.accept(rows[0].key) && ['now', 'dash', 'tafsir'].includes(App.view)) this.recChanged = true;
    } catch (e) { /* بلا شبكة: يُعاد في المزامنة التالية */ }
  },
  /* ===== 0.23: بصائر =====
     الاعتماد سورةً سورة، وشرح آية المسجَّل لكل مقطع، وسجل ما ينجزه كل طفل في رفيق القرآن. يُقرأ بعد كل مزامنة، والصوت عند الاستماع */
  basair: { reviews: [], audio: [], log: [], at: 0, error: null },
  async pullBasair(c) {
    try {
      if (!['aya', 'asst', 'parent'].includes(this.role())) return;
      const since = dayKey(new Date(Date.now() - 60 * 864e5));
      const get = async q => { const r = await fetch(`${c.url}/rest/v1/${q}`, { headers: this.headers() }); if (!r.ok) throw new Error(String(r.status)); return r.json(); };
      const [reviews, audio, log] = await Promise.all([
        get('basair_review?select=surah,content_hash,status,by,note,at'),
        get('basair_audio?select=id,surah,from_ayah,to_ayah,mime,bytes,chunks,by,created_at&complete=is.true&order=surah,from_ayah'),
        get(`basair_log?select=id,child,day,surah,from_ayah,to_ayah,track,kind,correct,total,created_at&day=gte.${since}&order=day.desc,created_at.desc&limit=500`)]);
      if (this.sid() !== c.id || ![reviews, audio, log].every(Array.isArray)) return;
      const sig = x => JSON.stringify([x.reviews, x.audio.map(a => a.id), x.log.map(l => l.id)]);
      const before = sig(this.basair);
      this.basair = { reviews: reviews.filter(r => Number.isInteger(r.surah)), audio: audio.filter(a => /^[0-9a-f-]{36}$/.test(String(a.id))), log: log.filter(l => /^c[1-3]$/.test(String(l.child))), at: Date.now(), error: null };
      if (sig(this.basair) !== before) this.recChanged = true;
    } catch (e) { this.basair.error = e.message === '404' ? 'الخادم لم يُحدَّث بعد: نفّذ SQL الإعداد الجديد' : 'تعذّرت قراءة بصائر'; }
  },
  async rpcAs(roles, fn, body) {
    const c = this.cfg(); if (!c || !roles.includes(this.role())) throw new Error('هذا ليس لهذا الحساب');
    if (!(await this.refresh())) throw new Error('انتهت الجلسة، أعيدي الدخول');
    const r = await fetch(`${c.url}/rest/v1/rpc/${fn}`, { method: 'POST', headers: this.headers(true), body: JSON.stringify(body || {}) });
    if (!r.ok) { let m = ''; try { m = (await r.json()).message || ''; } catch (e) {} throw new Error(r.status === 404 ? 'الخادم لم يُحدَّث بعد: نفّذ SQL الإعداد الجديد' : m === 'storage limit' ? 'امتلأت مساحة الشروح على الخادم (250 ميغابايت)' : 'تعذّر الطلب (' + r.status + ')'); }
    return r.status === 204 ? null : r.json();
  },
  async basairReview(surah, hash, status, note) {
    await this.rpcAs(['aya', 'parent'], 'basair_review_set', { p_surah: surah, p_hash: hash, p_status: status, p_note: note || null });
    const i = this.basair.reviews.findIndex(r => r.surah === surah), row = { surah, content_hash: hash, status, by: this.role(), note: note || null, at: new Date().toISOString() };
    if (i >= 0) this.basair.reviews[i] = row; else this.basair.reviews.push(row);
  },
  /* شرح آية لمقطع: قطع 512 كيلوبايت، كلها ممتلئة إلا الأخيرة، 24 على الأكثر */
  async basairRecord(seg, blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer()), P = 524288, chunks = Math.ceil(bytes.length / P);
    if (!bytes.length || chunks > 24) throw new Error('التسجيل أطول من المسموح (12 ميغابايت)');
    const mime = String(blob.type || 'audio/webm').split(';')[0];
    const id = await this.rpcAs(['aya'], 'basair_audio_begin', { p_surah: seg.s, p_from: seg.a, p_to: seg.b, p_mime: mime, p_bytes: bytes.length, p_chunks: chunks });
    for (let i = 0; i < chunks; i++) {
      const part = bytes.subarray(i * P, Math.min(bytes.length, (i + 1) * P)); let bin = '';
      for (let k = 0; k < part.length; k += 8192) bin += String.fromCharCode.apply(null, part.subarray(k, k + 8192));
      await this.rpcAs(['aya'], 'basair_audio_chunk', { p_id: id, p_idx: i, p_data: btoa(bin) });
    }
    await this.pullBasair(this.cfg());
    return id;
  },
  async basairAudioDelete(id) { await this.rpcAs(['aya'], 'basair_audio_delete', { p_id: id }); this.basair.audio = this.basair.audio.filter(a => a.id !== id); },
  async basairAudioBlob(a) {
    const c = this.cfg(); if (!c) throw new Error('لم يُضبط الخادم');
    if (!(await this.refresh())) throw new Error('انتهت الجلسة، أعيدي الدخول');
    const parts = [];
    for (let i = 0; i < a.chunks; i++) {
      const r = await fetch(`${c.url}/rest/v1/basair_audio_chunks?audio_id=eq.${a.id}&idx=eq.${i}&select=data`, { headers: this.headers() });
      if (!r.ok) throw new Error('تعذّر تنزيل الشرح (' + r.status + ')');
      const j = await r.json(); const hex = j && j[0] && j[0].data;
      if (typeof hex !== 'string' || !/^\\x([0-9a-f]{2})+$/.test(hex)) throw new Error('الشرح لم يعد على الخادم');
      const u = new Uint8Array((hex.length - 2) / 2);
      for (let k = 0; k < u.length; k++) u[k] = parseInt(hex.substr(2 + k * 2, 2), 16);
      parts.push(u);
    }
    return new Blob(parts, { type: /^audio\/[a-z0-9.+-]+$/.test(String(a.mime)) ? a.mime : 'audio/webm' });
  },
  async approveRecording(rec, send) {
    const c = this.cfg(); if (!c || this.role() !== 'parent') throw new Error('الموافقة لحساب ولي الأمر');
    if (!(await this.refresh())) throw new Error('انتهت الجلسة، أعد الدخول');
    const r = await fetch(`${c.url}/rest/v1/rpc/approve_recording`, { method: 'POST', headers: this.headers(true), body: JSON.stringify({ p_id: rec.id, p_send: !!send }) });
    if (!r.ok) throw new Error(r.status === 404 ? 'الخادم لم يُحدَّث بعد: نفّذ SQL الإعداد الجديد' : 'تعذّر الحفظ (' + r.status + ')');
    rec.status = send ? 'pending' : 'declined';
  },
  async judgeRecording(rec, verdict, recitation, note) {
    const c = this.cfg(); if (!c || !['aya', 'asst'].includes(this.role())) throw new Error('الحكم لآية والمساعدة');
    if (!(await this.refresh())) throw new Error('انتهت الجلسة، أعيدي الدخول');
    const r = await fetch(`${c.url}/rest/v1/rpc/judge_recording`, { method: 'POST', headers: this.headers(true), body: JSON.stringify({ p_id: rec.id, p_verdict: verdict, p_recitation: recitation || null, p_note: note || null }) });
    if (!r.ok) throw new Error(r.status === 404 ? 'الخادم لم يُحدَّث بعد: نفّذ SQL الإعداد الجديد' : 'تعذّر حفظ الحكم (' + r.status + ')');
    Object.assign(rec, { status: verdict, recitation: recitation || null, note: note || null, judged_by: this.role(), judged_at: new Date().toISOString() });
  },

  /* ===== الرفع: سجلات الدور الحالي التي ليست على هذا الخادم؛ العادية أولاً ثم التراجعات، بدفعات ===== */
  toRow(e) { return { id: e.id, ts: e.ts, day: e.day, by: e.by, child: e.child || null, type: e.type, dev: e.dev || null, payload: Store.clean(e) }; },
  async push(c) {
    const me = this.role(); if (!me) return;
    /* الخادم يعيد معرّفات ما أُدرج فعلاً؛ ما لم يُدرج كان موجوداً، فيُقارن محتواه قبل أي علامة «على الخادم» (LM0121-R2-04) */
    const post = rows => fetch(`${c.url}/rest/v1/events?on_conflict=id&select=id`, { method: 'POST', headers: Object.assign(this.headers(true), { Prefer: 'resolution=ignore-duplicates,return=representation' }), body: JSON.stringify(rows) });
    const settle = async (r, list) => {
      let ins = null; try { const j = await r.json(); if (Array.isArray(j)) ins = new Set(j.map(x => x && x.id)); } catch (x) {}
      const existed = ins ? list.filter(e => !ins.has(e.id)) : list;
      for (const e of list) if (ins && ins.has(e.id)) Store.markOn(e, c.id);
      if (existed.length) await this.verifyExisting(c, existed);
      this.guard(c); Store.saveEvents(list);
    };
    const all = Store.raw.filter(e => e.by === me && !hasIn(e.sv, c.id) && !hasIn(e.rj, c.id) && !hasIn(e.cf, c.id));
    const byId = new Map(Store.raw.map(e => [e.id, e]));
    let roleChecked = false;
    /* التراجع يُرفع بعد أن يثبت هدفه على هذا الخادم (سياسة الخادم تشترطه)؛ هدف لم يصل بعد (سجل دور آخر لم يرفعه صاحبه) = ينتظر ولا يُعدّ مرفوضاً */
    const undoReady = () => all.filter(e => e.type === 'undo' && !hasIn(e.sv, c.id) && (t => t && hasIn(t.sv, c.id))(byId.get(e.target)));
    for (const getPhase of [() => all.filter(e => e.type !== 'undo'), undoReady]) {
      const phase = getPhase();
      for (let i = 0; i < phase.length; i += PUSH_CHUNK) {
        const chunk = phase.slice(i, i + PUSH_CHUNK);
        const r = await post(chunk.map(e => this.toRow(e)));
        this.guard(c);
        if (r.ok) { await settle(r, chunk); continue; }
        if (!this.isPermanent(r.status)) throw new Error(this.transientMsg(r.status));
        /* رفض دائم: يُعزل السجل المرفوض وحده مع سببه ولا تتوقف البقية.
           خطأ مؤقت أثناء الفحص الفردي يُبقي السجل منتظراً ويوقف الجولة. */
        for (const e of chunk) {
          const r1 = await post([this.toRow(e)]);
          this.guard(c);
          if (r1.ok) { await settle(r1, [e]); continue; }
          if (!this.isPermanent(r1.status)) throw new Error(this.transientMsg(r1.status));
          /* 403 قد يعني أن الدور سُحب أثناء الجولة: لا يُعلَّم شيء مرفوضاً قبل التأكد أن الدور ما زال قائماً */
          if (r1.status === 403 && !roleChecked) {
            const sr = await this.serverRole(c); this.guard(c);
            if (sr === undefined) throw new Error('تعذّر التحقق من دور الحساب بعد رفض الخادم؛ سيُعاد الرفع تلقائياً');
            if (sr !== me) { this.revoke(sr); throw new Error(this.revokedMsg); }
            roleChecked = true;
          }
          let why = 'رفض الخادم (' + r1.status + ')'; try { const j = await r1.json(); if (j && j.message) why += ': ' + j.message; } catch (x) {}
          e.rj = (e.rj || []).filter(x => x !== c.id).concat(c.id);
          const st = this.st(c.id);
          if (!st.rejected.some(x => x.id === e.id)) st.rejected.push({ id: e.id, type: e.type, by: e.by, child: e.child || null, day: e.day, reason: 'لم يقبل الخادم الرفع — ' + why, at: Date.now(), payload: Store.clean(e), direction: 'push' });
          Store.saveEvents([e]); Store.saveSettings();
        }
      }
    }
  },

  /* نسخة الخادم من سجلات بعينها تُقارن بالمحلية: المطابق يُعلَّم «على الخادم»، والمختلف تعارض معلن لا يُرفع ولا يُعلَّم */
  fromRow(r) { return Object.assign(Store.clean(r.payload || {}), { id: r.id, by: r.by, type: r.type, child: r.child || undefined }); },
  async verifyExisting(c, list) {
    for (let i = 0; i < list.length; i += 100) {
      const part = list.slice(i, i + 100);
      const inList = part.map(e => '"' + String(e.id).replace(/["\\]/g, m => '\\' + m) + '"').join(',');
      const r = await fetch(`${c.url}/rest/v1/events?select=id,by,type,child,payload&id=in.(${encodeURIComponent(inList)})`, { headers: this.headers() });
      this.guard(c);
      if (!r.ok) throw new Error(this.isPermanent(r.status) ? 'رفض الخادم التحقق: ' + r.status : this.transientMsg(r.status));
      const rows = await r.json(); this.guard(c);
      const srv = new Map(rows.map(x => [x.id, this.fromRow(x)]));
      for (const e of part) {
        const o = srv.get(e.id); if (!o) continue; /* لم يُدرج ولم يوجد: يبقى منتظراً */
        if (Store.fp(o) === Store.fp(e)) Store.markOn(e, c.id);
        else { Store.noteConflict(e, o, 'server:' + c.id); if (!hasIn(e.cf, c.id)) e.cf = (e.cf || []).concat(c.id); }
      }
    }
  },

  /* ===== السحب بمؤشر (inserted_at, id) خاص بهذا الخادم ===== */
  async pull(c) {
    const st = this.st(c.id);
    let n = 0;
    const EPOCH = '1970-01-01T00:00:00Z';
    let cur = st.cursor;
    if (!cur || typeof cur.t !== 'string') cur = { t: EPOCH, id: '' };
    /* نافذة تداخل 5 ثوانٍ مرة واحدة في بداية الجولة (صف التُزم متأخراً لا يضيع؛ المكرر يُزال بالمعرّف)، ثم مؤشر متقدم حصراً */
    let q = cur.t === EPOCH ? { t: cur.t, id: cur.id } : { t: new Date(Math.max(0, Date.parse(cur.t) - 5000)).toISOString(), id: '' };
    let best = cur, complete = false;
    for (let round = 0; round < 50; round++) {
      const t = encodeURIComponent(q.t), id = encodeURIComponent(q.id);
      const r2 = await fetch(`${c.url}/rest/v1/events?select=id,by,type,child,payload,inserted_at&or=(inserted_at.gt.${t},and(inserted_at.eq.${t},id.gt.${id}))&order=inserted_at.asc,id.asc&limit=${PAGE}`, { headers: this.headers() });
      this.guard(c);
      if (!r2.ok) throw new Error((this.isPermanent(r2.status) ? 'رفض الخادم السحب: ' + r2.status : this.transientMsg(r2.status)));
      const rows = await r2.json();
      this.guard(c); /* ردّ وصل بعد حذف السجلات أو تغيير الخادم لا يُستورد */
      if (!rows.length) { complete = true; break; }
      /* أعمدة الخادم (المحمية بالسياسات) تغلب ما في payload؛ والحقول المحلية في payload قديم تُهمل */
      const incoming = rows.map(r => this.fromRow(r));
      const bad = incoming.filter(e => !Store.validEvent(e, incoming) || !Store.roleAllows(e.by, e));
      if (bad.length) { /* كل المرفوضات تُحفظ مع سببها بلا حد؛ القائمة السابقة تُستعاد عند فشل الحفظ */
        const prev = st.rejected; const next = prev.slice();
        for (const e of bad) if (!next.some(x => x.id === e.id)) next.push({ id: e.id, type: e.type, by: e.by, child: e.child || null, day: e.day, reason: Store.rejectReason(e, incoming), at: Date.now(), payload: e });
        st.rejected = next;
        try { Store.saveSettings(); } catch (err) { st.rejected = prev; this.lastError = 'تعذّر حفظ السجلات المرفوضة (امتلأت الذاكرة)؛ لن يتقدم المؤشر'; UI.renderStatus(); throw new Error(this.lastError); }
      }
      n += Store.importEvents(incoming.filter(e => !bad.includes(e)), { server: c.id });
      /* المؤشر لا يتقدم إلا بعد ثبوت السجلات على القرص */
      if (!(await Store.durable())) throw new Error('تعذّر حفظ السجلات المسحوبة على الجهاز؛ لن يتقدم المؤشر وستُعاد المحاولة');
      this.guard(c);
      const last = rows[rows.length - 1]; q = { t: last.inserted_at, id: last.id };
      if (this.cmpCursor(q, best) > 0) { best = q; st.cursor = best; Store.saveSettings(); }
      if (rows.length < PAGE) { complete = true; break; }
    }
    this.incomplete = !complete;
    if (!complete) setTimeout(() => this.run(), 2000);
    return n;
  },

  /* ===== المطابقة الكاملة: كل معرّفات الخادم مقابل سجلات الجهاز ===== */
  async fetchIds(c) {
    const ids = new Set(); let after = null;
    for (let i = 0; i < 2000; i++) {
      const r = await fetch(`${c.url}/rest/v1/events?select=id&order=id.asc&limit=${PAGE}${after !== null ? '&id=gt.' + encodeURIComponent(after) : ''}`, { headers: this.headers() });
      this.guard(c);
      if (!r.ok) throw new Error(this.isPermanent(r.status) ? 'رفض الخادم المطابقة: ' + r.status : this.transientMsg(r.status));
      const rows = await r.json();
      for (const x of rows) ids.add(x.id);
      if (rows.length < PAGE) return ids;
      after = rows[rows.length - 1].id;
    }
    throw new Error('تعذّرت المطابقة: الخادم أكبر من المتوقع');
  },
  async reconcile(c) {
    const ids = await this.fetchIds(c);
    this.guard(c);
    const st = this.st(c.id); const changed = [];
    let unverified = false;
    for (const e of Store.raw) {
      const on = ids.has(e.id), had = hasIn(e.sv, c.id);
      /* موجود على الخادم ولم يُتحقق من محتواه هنا (مستورد، أو بعد استعادة): يُقارن عند السحب من البداية */
      if (on && !had && !hasIn(e.cf, c.id)) unverified = true;
      else if (!on && had) { e.sv = e.sv.filter(x => x !== c.id); changed.push(e); }
      if (!on && hasIn(e.cf, c.id)) { e.cf = e.cf.filter(x => x !== c.id); changed.push(e); }
    }
    /* ما على الخادم وليس هنا، أو هنا ولم يُتحقق منه: سحب من البداية (المكرر يُقارن محتواه ثم يُعلَّم أو يُعلن تعارضاً) */
    const local = new Set(Store.raw.map(e => e.id)); const rej = new Set(st.rejected.map(x => x.id));
    if (unverified) st.cursor = null;
    else for (const id of ids) if (!local.has(id) && !rej.has(id)) { st.cursor = null; break; }
    if (changed.length) Store.saveEvents(changed);
    st.needReconcile = false; st.reconciledAt = Date.now();
    this.lastIds = { sid: c.id, ids };
    Store.saveSettings();
  },
  async countMismatch(c) {
    try {
      const r = await fetch(`${c.url}/rest/v1/events?select=id&limit=1`, { headers: Object.assign(this.headers(), { Prefer: 'count=exact' }) });
      if (!r.ok) return false;
      const m = /\/(\d+)\s*$/.exec(r.headers.get('content-range') || ''); if (!m) return false;
      const server = Number(m[1]);
      const known = Store.raw.reduce((k, e) => k + (hasIn(e.sv, c.id) ? 1 : 0), 0);
      const st = this.st(c.id); st.serverCount = server;
      /* أقل مما ثبت رفعه = فُقد شيء من الخادم. (الزيادة طبيعية: أجهزة أخرى ترفع، والسحب يأتي بها) */
      return server < known;
    } catch (e) { return false; }
  },
  /* تقرير بعد مطابقة كاملة: لا يُعلن الاكتمال إلا إن لم يبقَ شيء، وإلا يُذكر ما بقي وسببه */
  writeReport(c) {
    const st = this.st(c.id); const k = this.counts(c.id);
    const local = new Set(Store.raw.map(e => e.id)); const rej = new Set(st.rejected.map(x => x.id));
    let serverOnly = 0; for (const id of this.lastIds.ids) if (!local.has(id) && !rej.has(id)) serverOnly++;
    const conflicts = Store.openConflicts('server:' + c.id).length;
    const rep = { at: Date.now(), ownPending: k.ownPending, waitingTarget: k.waitingTarget, others: k.others, othersTotal: k.othersTotal, rejected: st.rejected.length, conflicts, kept: k.kept, serverOnly, incomplete: this.incomplete };
    /* اختلاف أُبقي عمداً ليس تطابقاً: يُذكر استثناءً صريحاً ولا تُعلن المطابقة كاملة (LM0131-R3-03) */
    rep.complete = !rep.ownPending && !rep.othersTotal && !rep.rejected && !rep.conflicts && !rep.kept && !rep.serverOnly && !rep.incomplete;
    st.report = rep; this.lastIds = null;
  },
  started: false,
  start() { if (this.cfg() && !this.started) { this.started = true; this.run(); setInterval(() => this.run(), 30000); window.addEventListener('online', () => this.run()); } },
};

const SETUP_SQL = `-- يُنفَّذ مرة واحدة في SQL Editor داخل مشروع Supabase
create table if not exists public.events (
  id text primary key,
  ts bigint not null,
  day text not null,
  by text,
  child text,
  type text not null,
  dev text,
  payload jsonb not null,
  inserted_at timestamptz default now()
);
create index if not exists events_ts on public.events (ts);
create index if not exists events_inserted on public.events (inserted_at);
alter table public.events enable row level security;
-- الأدوار: جدول لا يكتبه إلا المالك من لوحة Supabase (لا من التطبيق)
create table if not exists public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('aya','asst','parent'))
);
alter table public.profiles enable row level security;
-- ترحيل من 0.3: حذف السياسات القديمة (الإدراج المفتوح) قبل إعادة الإنشاء
drop policy if exists "insert_auth" on public.events;
drop policy if exists "read_all_auth" on public.events;
drop policy if exists "read_family" on public.events;
drop policy if exists "insert_own_role" on public.events;
drop policy if exists "read_own_profile" on public.profiles;
create policy "read_own_profile" on public.profiles for select to authenticated using (user_id = auth.uid());
create or replace function public.my_role() returns text language sql stable security definer set search_path = '' as
  $$ select role from public.profiles where user_id = auth.uid() $$;
-- القراءة لحساب له دور عائلي في profiles فقط (حساب بلا دور أو سُحب دوره لا يقرأ شيئاً)؛ لا تعديل ولا حذف لأحد
-- (استدعاء الدالة لا استعلام فرعي: سياسة الإدراج تستعلم events نفسها، والاستعلام الفرعي هنا يجعل PostgreSQL يرفضها بخطأ تكرار)
create policy "read_family" on public.events for select to authenticated using (public.my_role() is not null);
-- الإدراج: باسم دور الحساب فقط، والحقول الخارجية تطابق الداخلية، ونوع الحدث مسموح للدور
create policy "insert_own_role" on public.events for insert to authenticated with check (
  by = public.my_role()
  and payload->>'id' = id and payload->>'by' = by and payload->>'type' = type
  and coalesce(payload->>'child','') = coalesce(child,'')
  and (
    public.my_role() = 'aya'
    or (public.my_role() = 'asst' and type in ('outcome','error','note','session_done','fluency_time','card','yellow_pass','handoff','handoff_update','undo','session_start','session_cancel','fluency_page','tilawa','mut_target') and coalesce(payload->>'step','') <> 'exam' and coalesce(payload->>'parent','') <> 'true')
    or (public.my_role() = 'parent' and (type in ('parent_exam','note','undo','names') or (type = 'outcome' and payload->>'parent' = 'true')))
  )
  -- التراجع: عن سجل صاحبه الحساب نفسه فقط، وآية عن سجلات المساعدة أيضاً؛ الهدف يجب أن يكون موجوداً على الخادم
  and (type <> 'undo' or exists (
    select 1 from public.events t where t.id = events.payload->>'target' and t.type <> 'undo'
      and (t.by = public.my_role() or (public.my_role() = 'aya' and t.by = 'asst'))))
);
-- ===== 0.17: مقطع اليوم لأجهزة الأطفال، ورموز الأجهزة =====
-- مقطع اليوم: تكتبه المعلمتان، يقرؤه أصحاب الأدوار، ولا يُحذف. جهاز الطفل يقرؤه بالدالة أدناه فقط
create table if not exists public.daily_passage (
  child text not null check (child in ('c1','c2','c3')),
  day date not null,
  page int not null check (page between 1 and 604),
  line_from int not null check (line_from between 1 and 15),
  line_to int not null check (line_to between 1 and 15),
  by text not null check (by in ('aya','asst')),
  updated_at timestamptz not null default now(),
  primary key (child, day),
  check (line_to >= line_from)
);
alter table public.daily_passage enable row level security;
drop policy if exists passage_read_family on public.daily_passage;
drop policy if exists passage_insert_teacher on public.daily_passage;
drop policy if exists passage_update_teacher on public.daily_passage;
create policy passage_read_family on public.daily_passage for select to authenticated
  using ((select public.my_role()) in ('aya','asst','parent'));
create policy passage_insert_teacher on public.daily_passage for insert to authenticated
  with check ((select public.my_role()) in ('aya','asst') and by = (select public.my_role()));
create policy passage_update_teacher on public.daily_passage for update to authenticated
  using ((select public.my_role()) in ('aya','asst'))
  with check ((select public.my_role()) in ('aya','asst') and by = (select public.my_role()));
-- رموز الأجهزة: تُخزَّن بصمة الرمز لا الرمز. لا سياسات: لا يصل إليها أحد إلا عبر الدوال
create table if not exists public.device_codes (
  code_hash text primary key,
  child text not null check (child in ('c1','c2','c3')),
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
alter table public.device_codes enable row level security;
create unique index if not exists device_codes_one_active on public.device_codes (child) where revoked_at is null;
-- ولي الأمر يصدر رمزاً لطفل، والسابق يُلغى. الرمز يُعاد مرة واحدة ولا يُسترجع بعدها
create or replace function public.create_device_code(p_child text) returns text
language plpgsql security definer set search_path = '' as $fn$
declare
  alphabet constant text := 'ABCDEFGHJKMNPQRSTVWXYZ23456789AB';
  raw bytea; pick int[] := array[0,1,2,3,4,5,9,10,11,12,13,14,15,16,17,18];
  code text := ''; i int;
begin
  if (select public.my_role()) is distinct from 'parent' then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_child not in ('c1','c2','c3') then raise exception 'bad child' using errcode = '22023'; end if;
  raw := uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid());
  foreach i in array pick loop
    code := code || substr(alphabet, (get_byte(raw, i) % 32) + 1, 1);
  end loop;
  update public.device_codes set revoked_at = now() where child = p_child and revoked_at is null;
  insert into public.device_codes (code_hash, child) values (encode(sha256(convert_to(code, 'UTF8')), 'hex'), p_child);
  return code;
end $fn$;
create or replace function public.revoke_device_code(p_child text) returns void
language plpgsql security definer set search_path = '' as $fn$
begin
  if (select public.my_role()) is distinct from 'parent' then raise exception 'not allowed' using errcode = '42501'; end if;
  update public.device_codes set revoked_at = now() where child = p_child and revoked_at is null;
end $fn$;
-- جهاز الطفل: يعطي الرمز فيأخذ مقاطع طفله وحده لآخر 7 أيام. لا يرى السجلات ولا يكتب شيئاً
create or replace function public.passage_for_device(p_code text)
returns table (child text, day date, page int, line_from int, line_to int)
language sql stable security definer set search_path = '' as $fn$
  select p.child, p.day, p.page, p.line_from, p.line_to
  from public.device_codes d
  join public.daily_passage p on p.child = d.child
  where d.code_hash = encode(sha256(convert_to(upper(replace(coalesce(p_code,''), '-', '')), 'UTF8')), 'hex')
    and d.revoked_at is null
    and p.day >= current_date - 7
  order by p.day desc
  limit 8
$fn$;
revoke all on function public.create_device_code(text) from public, anon;
revoke all on function public.revoke_device_code(text) from public, anon;
grant execute on function public.create_device_code(text) to authenticated;
grant execute on function public.revoke_device_code(text) to authenticated;
revoke all on function public.passage_for_device(text) from public;
grant execute on function public.passage_for_device(text) to anon, authenticated;
-- ===== 0.19: تسجيلات الأطفال عبر الخادم =====
-- الطفل يرسل تسجيلاً بزر من رفيق القرآن؛ يوافق عليه ولي الأمر؛ تحكم عليه آية أو المساعدة؛ يعود الحكم إلى جهازه. الصوت يُحذف عند الحكم أو بعد 14 يوماً بلا حكم.
-- رمز الجهاز يرفع تسجيلات طفله فقط ويقرأ أحكامها، ولا يرى غيرها
create table if not exists public.recordings (
  id uuid primary key default gen_random_uuid(),
  child text not null check (child in ('c1','c2','c3')),
  client_id text not null check (client_id ~ '^[A-Za-z0-9_-]{8,100}$'),
  surah int not null check (surah between 1 and 114),
  from_ayah int not null check (from_ayah between 1 and 286),
  to_ayah int not null check (to_ayah between 1 and 286 and to_ayah >= from_ayah),
  kind text not null check (kind in ('memorization','revision','reading')),
  day date not null,
  mime text not null check (mime ~ '^audio/[a-z0-9.+-]{1,40}(;[ a-z0-9=.,_+-]{0,60})?$'),
  bytes int not null check (bytes between 1 and 12582912),
  chunks int not null check (chunks between 1 and 24),
  status text not null default 'uploading',
  recitation text check (recitation in ('correct','mistakes','unchecked')),
  note text check (length(note) <= 300),
  judged_by text check (judged_by in ('aya','asst')),
  judged_at timestamptz,
  created_at timestamptz not null default now(),
  unique (child, client_id),
  check ((status = 'by-heart') = (recitation is not null))
);
alter table public.recordings drop constraint if exists recordings_status_check;
alter table public.recordings add constraint recordings_status_check
  check (status in ('uploading','awaiting','declined','pending','by-heart','little-help','again','expired'));
create table if not exists public.recording_chunks (
  recording_id uuid not null references public.recordings(id) on delete cascade,
  idx int not null check (idx between 0 and 23),
  data bytea not null check (octet_length(data) between 1 and 524288),
  primary key (recording_id, idx)
);
alter table public.recordings enable row level security;
alter table public.recording_chunks enable row level security;
drop policy if exists recordings_read_family on public.recordings;
drop policy if exists recording_chunks_read_family on public.recording_chunks;
-- المعلمتان لا تريان تسجيلاً قبل موافقة ولي الأمر؛ ولي الأمر يسمع ما ينتظره وما أرسله
create policy recordings_read_family on public.recordings for select to authenticated
  using (((select public.my_role()) in ('aya','asst') and status not in ('uploading','awaiting','declined'))
      or ((select public.my_role()) = 'parent' and status <> 'uploading'));
create policy recording_chunks_read_family on public.recording_chunks for select to authenticated
  using (exists (select 1 from public.recordings r where r.id = recording_id and (
           ((select public.my_role()) in ('aya','asst') and r.status = 'pending')
        or ((select public.my_role()) = 'parent' and r.status in ('awaiting','pending')))));
create or replace function public.device_child(p_code text) returns text
language sql stable security definer set search_path = '' as $fn$
  select d.child from public.device_codes d
  where d.code_hash = encode(sha256(convert_to(upper(replace(coalesce(p_code,''), '-', '')), 'UTF8')), 'hex') and d.revoked_at is null
$fn$;
revoke all on function public.device_child(text) from public, anon, authenticated;
create or replace function public.recordings_cleanup() returns void
language sql security definer set search_path = '' as $fn$
  delete from public.recordings where status = 'uploading' and created_at < now() - interval '1 day';
  delete from public.recording_chunks c using public.recordings r
    where c.recording_id = r.id and r.status in ('awaiting','pending') and r.created_at < now() - interval '14 days';
  update public.recordings set status = 'expired' where status in ('awaiting','pending') and created_at < now() - interval '14 days';
  delete from public.recordings where created_at < now() - interval '60 days';
$fn$;
revoke all on function public.recordings_cleanup() from public, anon, authenticated;
create or replace function public.recording_begin(p_code text, p_client_id text, p_surah int, p_from int, p_to int, p_kind text, p_day date,
                                       p_mime text, p_bytes int, p_chunks int)
returns table (id uuid, status text, have int[])
language plpgsql security definer set search_path = '' as $fn$
declare c text; r public.recordings%rowtype;
begin
  c := public.device_child(p_code);
  if c is null then raise exception 'bad code' using errcode = '28000'; end if;
  perform public.recordings_cleanup();
  select * into r from public.recordings x where x.child = c and x.client_id = p_client_id;
  if not found then
    if (select count(*) from public.recordings x where x.child = c and x.created_at > now() - interval '1 day') >= 10 then
      raise exception 'daily limit' using errcode = '53400'; end if;
    if (select count(*) from public.recordings x where x.child = c and x.status in ('uploading','pending')) >= 30 then
      raise exception 'pending limit' using errcode = '53400'; end if;
    if p_bytes is null or p_chunks is null or p_chunks <> ceil(p_bytes / 524288.0)::int then
      raise exception 'bad size' using errcode = '22023'; end if;
    -- الخطة المجانية 500 ميغابايت: الصوت المنتظر كله لا يتجاوز 150 ميغابايت، فلا تمتلئ قاعدة اللوحة
    if (select coalesce(sum(x.bytes), 0) from public.recordings x where x.status in ('uploading','awaiting','pending')) + p_bytes > 157286400 then
      raise exception 'storage limit' using errcode = '53400'; end if;
    insert into public.recordings (child, client_id, surah, from_ayah, to_ayah, kind, day, mime, bytes, chunks)
      values (c, p_client_id, p_surah, p_from, p_to, p_kind, p_day, p_mime, p_bytes, p_chunks) returning * into r;
  end if;
  return query select r.id, r.status, coalesce((select array_agg(k.idx order by k.idx) from public.recording_chunks k where k.recording_id = r.id), '{}');
end $fn$;
create or replace function public.recording_chunk(p_code text, p_id uuid, p_idx int, p_data text) returns text
language plpgsql security definer set search_path = '' as $fn$
declare c text; r public.recordings%rowtype; b bytea; n int; total bigint;
begin
  c := public.device_child(p_code);
  if c is null then raise exception 'bad code' using errcode = '28000'; end if;
  select * into r from public.recordings x where x.id = p_id and x.child = c for update;
  if not found then raise exception 'no recording' using errcode = '22023'; end if;
  if r.status <> 'uploading' then return r.status; end if;
  if p_idx < 0 or p_idx >= r.chunks then raise exception 'bad index' using errcode = '22023'; end if;
  b := decode(p_data, 'base64');
  if octet_length(b) = 0 or octet_length(b) > 524288 or (p_idx < r.chunks - 1 and octet_length(b) <> 524288) then
    raise exception 'bad chunk' using errcode = '22023'; end if;
  insert into public.recording_chunks (recording_id, idx, data) values (r.id, p_idx, b) on conflict do nothing;
  select count(*), coalesce(sum(octet_length(k.data)), 0) into n, total from public.recording_chunks k where k.recording_id = r.id;
  if n = r.chunks then
    if total <> r.bytes then
      delete from public.recording_chunks where recording_id = r.id;
      raise exception 'size mismatch' using errcode = '22023';
    end if;
    update public.recordings set status = 'awaiting' where id = r.id;
    return 'awaiting';
  end if;
  return 'uploading';
end $fn$;
create or replace function public.judge_recording(p_id uuid, p_verdict text, p_recitation text, p_note text) returns void
language plpgsql security definer set search_path = '' as $fn$
declare me text;
begin
  me := (select public.my_role());
  if me is null or me not in ('aya','asst') then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_verdict not in ('by-heart','little-help','again') then raise exception 'bad verdict' using errcode = '22023'; end if;
  if (p_verdict = 'by-heart') <> (p_recitation is not null) or (p_recitation is not null and p_recitation not in ('correct','mistakes','unchecked')) then
    raise exception 'bad recitation' using errcode = '22023'; end if;
  update public.recordings set status = p_verdict, recitation = p_recitation, note = nullif(left(coalesce(p_note, ''), 300), ''),
    judged_by = me, judged_at = now()
    where id = p_id and status in ('pending','by-heart','little-help','again');
  if not found then raise exception 'not judgeable' using errcode = '22023'; end if;
  delete from public.recording_chunks where recording_id = p_id;
  perform public.recordings_cleanup();
end $fn$;
create or replace function public.recording_verdicts(p_code text)
returns table (client_id text, status text, recitation text, note text, judged_by text, judged_at timestamptz)
language sql stable security definer set search_path = '' as $fn$
  select r.client_id, r.status, r.recitation, r.note, r.judged_by, r.judged_at
  from public.recordings r
  where r.child = public.device_child(p_code) and r.status not in ('uploading')
  order by r.created_at desc limit 100
$fn$;
-- ولي الأمر يرسل التسجيل إلى المعلمتين، أو يرفضه فيبقى سطراً بلا صوت (لا يُعاد رفعه)
create or replace function public.approve_recording(p_id uuid, p_send boolean) returns void
language plpgsql security definer set search_path = '' as $fn$
begin
  if (select public.my_role()) is distinct from 'parent' then raise exception 'not allowed' using errcode = '42501'; end if;
  update public.recordings set status = case when p_send then 'pending' else 'declined' end where id = p_id and status = 'awaiting';
  if not found then raise exception 'not awaiting' using errcode = '22023'; end if;
  if not p_send then delete from public.recording_chunks where recording_id = p_id; end if;
end $fn$;
revoke all on function public.approve_recording(uuid, boolean) from public, anon;
grant execute on function public.approve_recording(uuid, boolean) to authenticated;
revoke all on function public.recording_begin(text,text,int,int,int,text,date,text,int,int) from public;
revoke all on function public.recording_chunk(text,uuid,int,text) from public;
revoke all on function public.recording_verdicts(text) from public;
revoke all on function public.judge_recording(uuid,text,text,text) from public, anon;
grant execute on function public.recording_begin(text,text,int,int,int,text,date,text,int,int) to anon, authenticated;
grant execute on function public.recording_chunk(text,uuid,int,text) to anon, authenticated;
grant execute on function public.recording_verdicts(text) to anon, authenticated;
grant execute on function public.judge_recording(uuid,text,text,text) to authenticated;
-- ===== 0.20: النسخة الأسبوعية المشفّرة من الخادم =====
-- المفتاح يُنشأ في لوحة ولي الأمر ويوضع سرّاً في GitHub (LAWHAT_BACKUP_KEY). الخادم يحفظ بصمة رمز مشتق منه فقط
create table if not exists public.backup_keys (
  id int primary key default 1 check (id = 1),
  token_hash text not null check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  last_read_at timestamptz
);
alter table public.backup_keys enable row level security;
create or replace function public.set_backup_key(p_hash text) returns void
language plpgsql security definer set search_path = '' as $fn$
begin
  if (select public.my_role()) is distinct from 'parent' then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_hash is null or p_hash !~ '^[0-9a-f]{64}$' then raise exception 'bad hash' using errcode = '22023'; end if;
  insert into public.backup_keys (id, token_hash) values (1, p_hash)
    on conflict (id) do update set token_hash = excluded.token_hash, created_at = now(), last_read_at = null;
end $fn$;
create or replace function public.backup_status() returns table (created_at timestamptz, last_read_at timestamptz)
language plpgsql stable security definer set search_path = '' as $fn$
begin
  if (select public.my_role()) is distinct from 'parent' then raise exception 'not allowed' using errcode = '42501'; end if;
  return query select k.created_at, k.last_read_at from public.backup_keys k where k.id = 1;
end $fn$;
-- يقرؤها سير العمل الأسبوعي صفحةً صفحة بالرمز المشتق من المفتاح. سجل أسماء الأطفال لا يخرج في النسخة
create or replace function public.backup_events(p_token text, p_after_ts bigint, p_after_id text, p_limit int)
returns table (id text, ts bigint, day text, by text, child text, type text, dev text, payload jsonb)
language plpgsql security definer set search_path = '' as $fn$
begin
  if p_token is null or not exists (select 1 from public.backup_keys k where k.id = 1
       and k.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')) then
    raise exception 'bad token' using errcode = '28000';
  end if;
  if p_after_ts is null then update public.backup_keys set last_read_at = now() where backup_keys.id = 1; end if;
  return query select e.id, e.ts, e.day, e.by, e.child, e.type, e.dev, e.payload from public.events e
    where e.type <> 'names' and (p_after_ts is null or (e.ts, e.id) > (p_after_ts, p_after_id))
    order by e.ts, e.id limit least(greatest(coalesce(p_limit, 500), 1), 1000);
end $fn$;
revoke all on function public.set_backup_key(text) from public, anon;
revoke all on function public.backup_status() from public, anon;
revoke all on function public.backup_events(text, bigint, text, int) from public;
grant execute on function public.set_backup_key(text) to authenticated;
grant execute on function public.backup_status() to authenticated;
grant execute on function public.backup_events(text, bigint, text, int) to anon, authenticated;
-- ===== 0.21: التفسير داخل اللوحة =====
-- نص التفسير في التطبيق مشفّراً (src/tafsir-data.js). مفتاحه هنا: تقرؤه آية والمساعدة وولي الأمر، ومن 0.23 أجهزة الأطفال برمز الجهاز عبر basair_state.
-- المفتاح يضعه المطوّر بالقيمة التي شُفّر بها النص؛ عند الانتقال إلى خادم جديد يُنسخ سطره من الخادم القديم
create table if not exists public.tafsir_key (
  id int primary key default 1 check (id = 1),
  key text not null check (key ~ '^[0-9a-f]{64}$')
);
alter table public.tafsir_key enable row level security;
drop policy if exists tafsir_key_read_family on public.tafsir_key;
create policy tafsir_key_read_family on public.tafsir_key for select to authenticated
  using ((select public.my_role()) in ('aya','asst','parent'));
revoke all on public.tafsir_key from anon;
grant select on public.tafsir_key to authenticated;
-- ===== 0.22: سطر تقدّم رفاق التحفة =====
-- جهاز الطفل يرسله برمز جهازه نفسه: سطر واحد لكل طفل، بلا اسم ولا تسجيلات ولا إجابات
create table if not exists public.tuhfa_progress (
  child text primary key check (child in ('c1','c2','c3')),
  done int not null check (done between 0 and 100),
  total int not null check (total between 1 and 100 and done <= total),
  last_section text check (length(last_section) <= 80),
  stars int not null default 0 check (stars between 0 and 1000),
  day date,
  updated_at timestamptz not null default now()
);
alter table public.tuhfa_progress enable row level security;
drop policy if exists tuhfa_progress_read_family on public.tuhfa_progress;
create policy tuhfa_progress_read_family on public.tuhfa_progress for select to authenticated
  using ((select public.my_role()) in ('aya','asst','parent'));
revoke all on public.tuhfa_progress from anon;
grant select on public.tuhfa_progress to authenticated;
create or replace function public.tuhfa_progress_put(p_code text, p_done int, p_total int, p_last text, p_stars int, p_day date)
returns void language plpgsql security definer set search_path = '' as $fn$
declare c text;
begin
  c := public.device_child(p_code);
  if c is null then raise exception 'bad code' using errcode = '28000'; end if;
  if p_day is not null and (p_day > current_date + 1 or p_day < current_date - 30) then p_day := current_date; end if;
  insert into public.tuhfa_progress (child, done, total, last_section, stars, day, updated_at)
    values (c, p_done, p_total, nullif(left(coalesce(p_last, ''), 80), ''), coalesce(p_stars, 0), coalesce(p_day, current_date), now())
    on conflict (child) do update set done = excluded.done, total = excluded.total, last_section = excluded.last_section,
      stars = excluded.stars, day = excluded.day, updated_at = now();
end $fn$;
revoke all on function public.tuhfa_progress_put(text, int, int, text, int, date) from public;
grant execute on function public.tuhfa_progress_put(text, int, int, text, int, date) to anon, authenticated;
-- ===== 0.23: بصائر (قرارات 29 نوفمبر 2026) =====
-- الاعتماد سورةً سورة (آية أو ولي الأمر، أيهما سبق)، وشرح آية المسجَّل لكل مقطع، وسجل إنجاز كل طفل، و«أشرح بصوتي»
create table if not exists public.basair_review (
  surah int primary key check (surah between 1 and 114),
  content_hash text not null check (content_hash ~ '^[0-9a-f]{16,64}$'),
  status text not null check (status in ('approved','flagged')),
  by text not null check (by in ('aya','asst','parent')),
  note text check (length(note) <= 1000),
  at timestamptz not null default now()
);
alter table public.basair_review enable row level security;
drop policy if exists basair_review_read on public.basair_review;
create policy basair_review_read on public.basair_review for select to authenticated using ((select public.my_role()) in ('aya','asst','parent'));
revoke all on public.basair_review from anon; grant select on public.basair_review to authenticated;
create or replace function public.basair_review_set(p_surah int, p_hash text, p_status text, p_note text) returns void
language plpgsql security definer set search_path = '' as $fn$
declare me text := (select public.my_role());
begin
  if me is null or me not in ('aya','parent') then raise exception 'not allowed' using errcode = '42501'; end if;
  insert into public.basair_review (surah, content_hash, status, by, note, at) values (p_surah, p_hash, p_status, me, nullif(left(coalesce(p_note,''),1000),''), now())
    on conflict (surah) do update set content_hash = excluded.content_hash, status = excluded.status, by = excluded.by, note = excluded.note, at = now();
end $fn$;
-- شرح آية المسجَّل لمقطع: يبقى (ليس صوت طفل)، سقفه الكلي 250 ميغابايت، والجديد للمقطع نفسه يحل محل القديم
create table if not exists public.basair_audio (
  id uuid primary key default gen_random_uuid(),
  surah int not null check (surah between 1 and 114),
  from_ayah int not null check (from_ayah between 1 and 286),
  to_ayah int not null check (to_ayah between from_ayah and 286),
  mime text not null check (mime ~ '^audio/[a-z0-9.+-]{1,40}$'),
  bytes int not null check (bytes between 1 and 12582912),
  chunks int not null check (chunks between 1 and 24),
  complete boolean not null default false,
  by text not null check (by in ('aya','asst','parent')),
  created_at timestamptz not null default now()
);
create table if not exists public.basair_audio_chunks (
  audio_id uuid not null references public.basair_audio(id) on delete cascade,
  idx int not null check (idx between 0 and 23),
  data bytea not null check (octet_length(data) between 1 and 524288),
  primary key (audio_id, idx)
);
alter table public.basair_audio enable row level security;
alter table public.basair_audio_chunks enable row level security;
drop policy if exists basair_audio_read on public.basair_audio;
drop policy if exists basair_audio_chunks_read on public.basair_audio_chunks;
create policy basair_audio_read on public.basair_audio for select to authenticated using ((select public.my_role()) in ('aya','asst','parent'));
create policy basair_audio_chunks_read on public.basair_audio_chunks for select to authenticated using ((select public.my_role()) in ('aya','asst','parent'));
revoke all on public.basair_audio, public.basair_audio_chunks from anon;
grant select on public.basair_audio, public.basair_audio_chunks to authenticated;
create or replace function public.basair_audio_begin(p_surah int, p_from int, p_to int, p_mime text, p_bytes int, p_chunks int) returns uuid
language plpgsql security definer set search_path = '' as $fn$
declare me text := (select public.my_role()); i uuid;
begin
  if me is distinct from 'aya' then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_bytes is null or p_chunks is null or p_chunks <> ceil(p_bytes / 524288.0)::int then raise exception 'bad size' using errcode = '22023'; end if;
  delete from public.basair_audio where complete = false and created_at < now() - interval '1 day';
  if (select coalesce(sum(bytes),0) from public.basair_audio) + p_bytes > 262144000 then raise exception 'storage limit' using errcode = '53400'; end if;
  insert into public.basair_audio (surah, from_ayah, to_ayah, mime, bytes, chunks, by) values (p_surah, p_from, p_to, p_mime, p_bytes, p_chunks, me) returning id into i;
  return i;
end $fn$;
create or replace function public.basair_audio_chunk(p_id uuid, p_idx int, p_data text) returns boolean
language plpgsql security definer set search_path = '' as $fn$
declare me text := (select public.my_role()); r public.basair_audio%rowtype; b bytea; n int; total bigint;
begin
  if me is distinct from 'aya' then raise exception 'not allowed' using errcode = '42501'; end if;
  select * into r from public.basair_audio where id = p_id for update;
  if not found or r.complete then raise exception 'no upload' using errcode = '22023'; end if;
  if p_idx < 0 or p_idx >= r.chunks then raise exception 'bad index' using errcode = '22023'; end if;
  b := decode(p_data, 'base64');
  if octet_length(b) = 0 or octet_length(b) > 524288 or (p_idx < r.chunks - 1 and octet_length(b) <> 524288) then raise exception 'bad chunk' using errcode = '22023'; end if;
  insert into public.basair_audio_chunks (audio_id, idx, data) values (r.id, p_idx, b) on conflict do nothing;
  select count(*), coalesce(sum(octet_length(k.data)),0) into n, total from public.basair_audio_chunks k where k.audio_id = r.id;
  if n = r.chunks then
    if total <> r.bytes then delete from public.basair_audio_chunks where audio_id = r.id; raise exception 'size mismatch' using errcode = '22023'; end if;
    update public.basair_audio set complete = true where id = r.id;
    delete from public.basair_audio where id <> r.id and surah = r.surah and from_ayah = r.from_ayah and to_ayah = r.to_ayah and complete;
    return true;
  end if;
  return false;
end $fn$;
create or replace function public.basair_audio_delete(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $fn$
begin
  if (select public.my_role()) is distinct from 'aya' then raise exception 'not allowed' using errcode = '42501'; end if;
  delete from public.basair_audio where id = p_id;
end $fn$;
-- سجل إنجاز بصائر: سطر لكل مقطع أو مراجعة يرسله جهاز الطفل برمزه، ويبقى 180 يوماً
create table if not exists public.basair_log (
  id text primary key check (id ~ '^[A-Za-z0-9_-]{8,100}$'),
  child text not null check (child in ('c1','c2','c3')),
  day date not null,
  surah int not null check (surah between 1 and 114),
  from_ayah int not null check (from_ayah between 1 and 286),
  to_ayah int not null check (to_ayah between from_ayah and 286),
  track text not null check (track in ('explorer','contemplator')),
  kind text not null check (kind in ('passed','listened','failed','review-passed','review-failed')),
  correct int not null default 0 check (correct between 0 and 20),
  total int not null default 0 check (total between 0 and 20 and correct <= total),
  created_at timestamptz not null default now()
);
alter table public.basair_log enable row level security;
drop policy if exists basair_log_read on public.basair_log;
create policy basair_log_read on public.basair_log for select to authenticated using ((select public.my_role()) in ('aya','asst','parent'));
revoke all on public.basair_log from anon; grant select on public.basair_log to authenticated;
create or replace function public.basair_log_put(p_code text, p_rows jsonb) returns int
language plpgsql security definer set search_path = '' as $fn$
declare c text; r jsonb; n int := 0;
begin
  c := public.device_child(p_code);
  if c is null then raise exception 'bad code' using errcode = '28000'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 50 then raise exception 'bad rows' using errcode = '22023'; end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    insert into public.basair_log (id, child, day, surah, from_ayah, to_ayah, track, kind, correct, total)
      values (r->>'id', c, (r->>'day')::date, (r->>'surah')::int, (r->>'from')::int, (r->>'to')::int, r->>'track', r->>'kind', coalesce((r->>'correct')::int,0), coalesce((r->>'total')::int,0))
      on conflict (id) do nothing;
    n := n + 1;
  end loop;
  delete from public.basair_log where created_at < now() - interval '180 days';
  return n;
end $fn$;
-- ما يقرؤه جهاز الطفل برمزه: معرّف طفله، ومفتاح النص، والاعتمادات، وقائمة الشروح المسجّلة
create or replace function public.basair_state(p_code text) returns jsonb
language plpgsql stable security definer set search_path = '' as $fn$
declare c text;
begin
  c := public.device_child(p_code);
  if c is null then raise exception 'bad code' using errcode = '28000'; end if;
  return jsonb_build_object(
    'child', c,
    'key', (select k.key from public.tafsir_key k where k.id = 1),
    'reviews', coalesce((select jsonb_agg(jsonb_build_object('surah', r.surah, 'hash', r.content_hash, 'status', r.status)) from public.basair_review r), '[]'::jsonb),
    'audio', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'surah', a.surah, 'from', a.from_ayah, 'to', a.to_ayah, 'mime', a.mime, 'bytes', a.bytes, 'chunks', a.chunks, 'at', a.created_at) order by a.surah, a.from_ayah) from public.basair_audio a where a.complete), '[]'::jsonb));
end $fn$;
create or replace function public.basair_audio_get(p_code text, p_id uuid, p_idx int) returns text
language plpgsql stable security definer set search_path = '' as $fn$
declare d bytea;
begin
  if public.device_child(p_code) is null then raise exception 'bad code' using errcode = '28000'; end if;
  select k.data into d from public.basair_audio_chunks k join public.basair_audio a on a.id = k.audio_id where k.audio_id = p_id and k.idx = p_idx and a.complete;
  if d is null then raise exception 'no audio' using errcode = '22023'; end if;
  return encode(d, 'base64');
end $fn$;
-- «أشرح بصوتي»: تسجيل من نوع explain يمر بموافقة ولي الأمر، ثم تسمعه آية فتعلّمه «سُمِع» فيُحذف صوته
alter table public.recordings drop constraint if exists recordings_kind_check;
alter table public.recordings add constraint recordings_kind_check check (kind in ('memorization','revision','reading','explain'));
alter table public.recordings drop constraint if exists recordings_status_check;
alter table public.recordings add constraint recordings_status_check
  check (status in ('uploading','awaiting','declined','pending','by-heart','little-help','again','expired','heard'));
create or replace function public.judge_recording(p_id uuid, p_verdict text, p_recitation text, p_note text) returns void
language plpgsql security definer set search_path = '' as $fn$
declare me text; k text;
begin
  me := (select public.my_role());
  if me is null or me not in ('aya','asst') then raise exception 'not allowed' using errcode = '42501'; end if;
  select kind into k from public.recordings where id = p_id;
  if k = 'explain' then
    if p_verdict <> 'heard' or p_recitation is not null then raise exception 'bad verdict' using errcode = '22023'; end if;
  else
    if p_verdict not in ('by-heart','little-help','again') then raise exception 'bad verdict' using errcode = '22023'; end if;
    if (p_verdict = 'by-heart') <> (p_recitation is not null) or (p_recitation is not null and p_recitation not in ('correct','mistakes','unchecked')) then
      raise exception 'bad recitation' using errcode = '22023'; end if;
  end if;
  update public.recordings set status = p_verdict, recitation = p_recitation, note = nullif(left(coalesce(p_note, ''), 300), ''),
    judged_by = me, judged_at = now()
    where id = p_id and status in ('pending','by-heart','little-help','again','heard');
  if not found then raise exception 'not judgeable' using errcode = '22023'; end if;
  delete from public.recording_chunks where recording_id = p_id;
  perform public.recordings_cleanup();
end $fn$;
revoke all on function public.basair_review_set(int,text,text,text) from public, anon;
revoke all on function public.basair_audio_begin(int,int,int,text,int,int) from public, anon;
revoke all on function public.basair_audio_chunk(uuid,int,text) from public, anon;
revoke all on function public.basair_audio_delete(uuid) from public, anon;
revoke all on function public.basair_log_put(text,jsonb) from public;
revoke all on function public.basair_state(text) from public;
revoke all on function public.basair_audio_get(text,uuid,int) from public;
revoke all on function public.judge_recording(uuid,text,text,text) from public, anon;
grant execute on function public.basair_review_set(int,text,text,text), public.basair_audio_begin(int,int,int,text,int,int), public.basair_audio_chunk(uuid,int,text), public.basair_audio_delete(uuid), public.judge_recording(uuid,text,text,text) to authenticated;
grant execute on function public.basair_log_put(text,jsonb), public.basair_state(text), public.basair_audio_get(text,uuid,int) to anon, authenticated;
-- ===== 0.24: إصلاحات المراجعة المستقلة لبصائر (29 نوفمبر 2026) =====
-- مفتاح سجل بصائر لكل طفل: الكبيران يبدآن من المقطع نفسه، فمعرّف السطر يتكرر بينهما
do $$ begin
  if exists (select 1 from pg_constraint where conname = 'basair_log_pkey' and conrelid = 'public.basair_log'::regclass and array_length(conkey, 1) = 1) then
    alter table public.basair_log drop constraint basair_log_pkey;
    alter table public.basair_log add primary key (child, id);
  end if;
end $$;
-- السجل: يوم معقول، وآيات داخل السورة (الملك إلى الناس)، وسقف يومي وكلي لكل طفل
create or replace function public.basair_log_put(p_code text, p_rows jsonb) returns int
language plpgsql security definer set search_path = '' as $fn$
declare c text; r jsonb; n int := 0; d date; s int; a int; b int;
  counts int[] := array[30,52,52,44,28,28,20,56,40,31,50,40,46,42,29,19,36,25,22,17,19,26,30,20,15,21,11,8,8,19,5,8,8,11,11,8,3,9,5,4,7,3,6,3,5,4,5,6];
begin
  c := public.device_child(p_code);
  if c is null then raise exception 'bad code' using errcode = '28000'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 50 then raise exception 'bad rows' using errcode = '22023'; end if;
  if (select count(*) from public.basair_log x where x.child = c and x.created_at > now() - interval '1 day') + jsonb_array_length(p_rows) > 200 then
    raise exception 'daily limit' using errcode = '53400'; end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    d := (r->>'day')::date; s := (r->>'surah')::int; a := (r->>'from')::int; b := (r->>'to')::int;
    if d is null or d < current_date - 14 or d > current_date + 1 then raise exception 'bad day' using errcode = '22023'; end if;
    if s is null or s < 67 or s > 114 or a is null or b is null or a < 1 or b < a or b > counts[s - 66] then raise exception 'bad ayah' using errcode = '22023'; end if;
    insert into public.basair_log (id, child, day, surah, from_ayah, to_ayah, track, kind, correct, total)
      values (r->>'id', c, d, s, a, b, r->>'track', r->>'kind', coalesce((r->>'correct')::int,0), coalesce((r->>'total')::int,0))
      on conflict (child, id) do nothing;
    n := n + 1;
  end loop;
  delete from public.basair_log where created_at < now() - interval '180 days';
  return n;
end $fn$;
revoke all on function public.basair_log_put(text,jsonb) from public;
grant execute on function public.basair_log_put(text,jsonb) to anon, authenticated;
-- التسجيلات: ما ينتظر ولي الأمر يُعدّ في حد الثلاثين، و«أشرح بصوتي» لا يتجاوز 2 ميغابايت، ولكل طفل 60 ميغابايت من الـ150
create or replace function public.recording_begin(p_code text, p_client_id text, p_surah int, p_from int, p_to int, p_kind text, p_day date,
                                       p_mime text, p_bytes int, p_chunks int)
returns table (id uuid, status text, have int[])
language plpgsql security definer set search_path = '' as $fn$
declare c text; r public.recordings%rowtype;
begin
  c := public.device_child(p_code);
  if c is null then raise exception 'bad code' using errcode = '28000'; end if;
  perform public.recordings_cleanup();
  select * into r from public.recordings x where x.child = c and x.client_id = p_client_id;
  if not found then
    if (select count(*) from public.recordings x where x.child = c and x.created_at > now() - interval '1 day') >= 10 then
      raise exception 'daily limit' using errcode = '53400'; end if;
    if (select count(*) from public.recordings x where x.child = c and x.status in ('uploading','awaiting','pending')) >= 30 then
      raise exception 'pending limit' using errcode = '53400'; end if;
    if p_bytes is null or p_chunks is null or p_chunks <> ceil(p_bytes / 524288.0)::int then
      raise exception 'bad size' using errcode = '22023'; end if;
    if p_kind = 'explain' and p_bytes > 2097152 then raise exception 'bad size' using errcode = '22023'; end if;
    if (select coalesce(sum(x.bytes), 0) from public.recordings x where x.status in ('uploading','awaiting','pending')) + p_bytes > 157286400 then
      raise exception 'storage limit' using errcode = '53400'; end if;
    if (select coalesce(sum(x.bytes), 0) from public.recordings x where x.child = c and x.status in ('uploading','awaiting','pending')) + p_bytes > 62914560 then
      raise exception 'storage limit' using errcode = '53400'; end if;
    insert into public.recordings (child, client_id, surah, from_ayah, to_ayah, kind, day, mime, bytes, chunks)
      values (c, p_client_id, p_surah, p_from, p_to, p_kind, p_day, p_mime, p_bytes, p_chunks) returning * into r;
  end if;
  return query select r.id, r.status, coalesce((select array_agg(k.idx order by k.idx) from public.recording_chunks k where k.recording_id = r.id), '{}');
end $fn$;
revoke all on function public.recording_begin(text,text,int,int,int,text,date,text,int,int) from public;
grant execute on function public.recording_begin(text,text,int,int,int,text,date,text,int,int) to anon, authenticated;
-- الصلاحيات: صلاحيات Supabase الافتراضية تمنح الزائر والحسابات حذف الجداول وتفريغها. تُسحب، وجداول بصائر للقراءة وحدها
do $$ declare t text; begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' loop
    execute format('revoke truncate, trigger, references on public.%I from anon, authenticated', t);
  end loop;
end $$;
revoke all on public.basair_review, public.basair_audio, public.basair_audio_chunks, public.basair_log from anon, authenticated;
grant select on public.basair_review, public.basair_audio, public.basair_audio_chunks, public.basair_log to authenticated;
alter default privileges in schema public revoke truncate, trigger, references on tables from anon, authenticated;
-- ثم: Authentication > Users > أنشئ ثلاثة مستخدمين بالبريد وكلمة السر،
-- ثم في Table Editor > profiles أضف صفاً لكل مستخدم: user_id (من صفحة المستخدم) و role: aya / asst / parent`;
