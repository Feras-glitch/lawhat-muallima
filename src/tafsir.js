/* ===== التفسير داخل اللوحة (0.21، قرار 29 نوفمبر) =====
   نص «تفسير العشر الأخير» لجزءي تبارك وعمّ في التطبيق مشفّراً (TAFSIR_BLOB في tafsir-data.js).
   المفتاح على خادم العائلة في public.tafsir_key، لا يقرؤه إلا آية والمساعدة وولي الأمر. تجلبه المزامنة مرة،
   ويُحفظ على هذا الجهاز وحده (لا يدخل النسخ الاحتياطية)، فيُفتح التفسير بعدها بلا إنترنت. */
const Tafsir = {
  data: null, busy: null, error: null,
  has() { return typeof TAFSIR_BLOB !== 'undefined' && !!Store.settings.tafsirKey && Store.settings.tafsirKeyId === TAFSIR_BLOB.keyId; },
  async keyId(hex) {
    const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('tafsir-key-id:' + hex));
    return [...new Uint8Array(d)].map(x => x.toString(16).padStart(2, '0')).join('').slice(0, 16);
  },
  /* يقبل المفتاح من الخادم إن طابق نسخة النص المشفّرة في هذا الإصدار */
  async accept(hex) {
    if (!/^[0-9a-f]{64}$/.test(String(hex)) || typeof TAFSIR_BLOB === 'undefined') return false;
    if ((await this.keyId(hex)) !== TAFSIR_BLOB.keyId) return false;
    if (Store.settings.tafsirKey !== hex || Store.settings.tafsirKeyId !== TAFSIR_BLOB.keyId) { Store.settings.tafsirKey = hex; Store.settings.tafsirKeyId = TAFSIR_BLOB.keyId; Store.saveSettings(); this.data = null; }
    return true;
  },
  async load() {
    if (this.data) return this.data;
    if (!this.has()) throw new Error('التفسير يُفتح بعد أول مزامنة بحساب آية أو المساعدة أو ولي الأمر');
    if (!this.busy) this.busy = (async () => {
      const b64 = s => Uint8Array.from(atob(s), ch => ch.charCodeAt(0));
      const hex = Store.settings.tafsirKey;
      const key = await crypto.subtle.importKey('raw', Uint8Array.from(hex.match(/../g), h => parseInt(h, 16)), 'AES-GCM', false, ['decrypt']);
      const zipped = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(TAFSIR_BLOB.iv) }, key, b64(TAFSIR_BLOB.data));
      const text = await new Response(new Blob([zipped]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
      const j = JSON.parse(text);
      this.data = new Map(j.surahs.map(s => [s.s, s]));
      this.pictures = j.pictures || {}; /* 0.23: كتالوج صور بصائر */
      return this.data;
    })();
    try { return await this.busy; } catch (e) { this.busy = null; this.error = e.message; throw new Error('تعذّر فتح التفسير على هذا الجهاز'); }
  },
};
const TAFSIR_FROM = 67; /* الملك */
const TafsirOpen = new Set(); /* 0.24: أقسام التفسير المفتوحة تبقى مفتوحة بعد إعادة رسم الشاشة */
/* نص الكتاب: ما بين {} كلمة شرحها الكتاب، تُعرض بالأحمر */
function tafsirText(t) {
  const out = el('span'); const parts = String(t).split(/(\{[^}]*\})/);
  for (const p of parts) if (p) out.append(p[0] === '{' ? el('mark', { class: 'tf-w' }, p.slice(1, -1)) : p);
  return out;
}
/* آيات a..b من السورة، ومعها جملة الربط التي تسبق أولها إن وُجدت */
function tafsirVerses(sur, a, b) {
  const out = []; let pending = null;
  for (const v of sur.verses) {
    if (v.n == null) { pending = v; continue; }
    if (v.n >= a && v.n <= b) { if (pending) out.push(pending); out.push(v); }
    pending = null;
  }
  return out;
}
function tafsirBody(sur, a, b, full) {
  const box = el('div', { class: 'tf-body' });
  if (full || a === 1) box.append(el('div', { class: 'tf-maq' }, el('b', null, 'مقصد السورة: '), sur.maqsad));
  for (const v of tafsirVerses(sur, a, b))
    box.append(v.n == null ? el('p', { class: 'tf-intro' }, tafsirText(v.t)) : el('p', { class: 'tf-v' }, el('span', { class: 'tf-n' }, String(v.n)), tafsirText(v.t)));
  const fw = [].concat(...sur.fawaid.map(f => f.items));
  if (fw.length) box.append(el('details', { class: 'tf-fw', open: full ? true : null }, el('summary', null, `فوائد السورة (${fw.length})`), el('ul', null, fw.map(x => el('li', null, x)))));
  box.append(el('p', { class: 'small muted' }, 'من «تفسير العشر الأخير». ما بالأحمر كلمات الآية التي شرحها الكتاب.'));
  return box;
}
/* قسم يُفتح ويُغلق في مكانه، لكل سورة في المقطع: [{s, a, b}] */
function TafsirSection(segs, opts = {}) {
  const list = (segs || []).filter(x => x && x.s >= TAFSIR_FROM);
  if (!list.length) return null;
  const wrap = el('div', { class: 'tf' });
  if (!Tafsir.has()) {
    wrap.append(el('div', { class: 'small muted' }, '📖 التفسير يظهر هنا بعد أول مزامنة بالخادم.'));
    return wrap;
  }
  for (const g of list) {
    const name = `${SURAH_NAMES[g.s - 1]} ${g.a === g.b ? g.a : g.a + '–' + g.b}`;
    const key = `${g.s}:${g.a}-${g.b}`;
    const det = el('details', { class: 'tf-d', open: opts.open || TafsirOpen.has(key) ? true : null, 'data-seg': key }, el('summary', null, `📖 تفسير ${name}`));
    const fill = async () => {
      if (det.dataset.filled) return; det.dataset.filled = '1';
      const holder = el('div', { class: 'small muted' }, 'يُفتح…'); det.append(holder);
      try { const m = await Tafsir.load(); const sur = m.get(g.s); holder.replaceWith(sur ? tafsirBody(sur, g.a, g.b) : el('p', { class: 'small' }, 'السورة ليست في التفسير.')); if (opts.explain && sur && typeof BasairExplainBox === 'function') { const bx = BasairExplainBox(g); if (bx) det.append(bx); } }
      catch (e) { holder.textContent = e.message; det.dataset.filled = ''; }
    };
    det.addEventListener('toggle', () => { if (det.open) { TafsirOpen.add(key); fill(); } else TafsirOpen.delete(key); });
    if (opts.open || TafsirOpen.has(key)) fill();
    wrap.append(det);
  }
  return wrap;
}
/* ما حفظه الطفل منذ السبت: [{s, a, b}] مدموجة لكل سورة بترتيب المصحف */
function memorizedSince(child, fromDay) {
  const segs = [];
  for (const e of Store.events) if (e.type === 'new_page' && e.child === child && e.day >= fromDay) for (const g of (ayatOfLines(e.page, e.linesFrom || 1, e.linesTo || 15) || [])) segs.push(g);
  const by = new Map();
  for (const g of segs) { const o = by.get(g.s); if (o) { o.a = Math.min(o.a, g.a); o.b = Math.max(o.b, g.b); } else by.set(g.s, { ...g }); }
  return [...by.values()].sort((x, y) => x.s - y.s);
}
function weekStart(d) { const x = new Date(d); x.setDate(x.getDate() - ((x.getDay() + 1) % 7)); return dayKey(x); } /* السبت */
/* بطاقة الحلقة العائلية يوم الخميس: تفسير ما حفظه الأصغر هذا الأسبوع (قرار 29 نوفمبر: الحلقة على مسار الأصغر) */
function HalaqaCard(d) {
  if (!['aya', 'asst', 'parent'].includes(App.role.id)) return null;
  const now = d || App.now();
  const segs = memorizedSince('c3', weekStart(now));
  const thursday = now.getDay() === 4;
  const bx = typeof BasairEntry === 'function' ? BasairEntry() : null;
  if (!thursday) return el('div', { class: 'card tf-entry' }, el('div', { class: 'btns' }, el('button', { class: 'ghost', onclick: () => go('tafsir') }, '📖 التفسير: جزء تبارك وجزء عمّ'), bx));
  return el('div', { class: 'card', id: 'halaqa-card' }, el('h2', null, 'الحلقة العائلية: تفسير'),
    el('p', { class: 'small muted' }, `على مسار ${childName('c3')}: ما حفظه هذا الأسبوع.`),
    segs.length ? TafsirSection(segs) : el('p', { class: 'small' }, `لم يُسجَّل لـ${childName('c3')} حفظ جديد هذا الأسبوع. اختاري سورة من «التفسير».`),
    el('div', { class: 'btns' }, el('button', { class: 'ghost small', onclick: () => go('tafsir') }, '📖 كل السور'), bx));
}
/* 0.22: سطر رفاق التحفة: «التحفة: 5 من 16 أقسام · آخرها الإخفاء · ⭐ 12 · أمس» */
function tuhfaLine(c) {
  const t = (Store.settings.tuhfa || {})[c]; if (!t) return null;
  let when = '';
  if (t.day) { const n = Math.round((Date.parse(todayKey() + 'T12:00:00') - Date.parse(t.day + 'T12:00:00')) / 864e5); when = n <= 0 ? 'اليوم' : n === 1 ? 'أمس' : n < 7 ? `قبل ${n} أيام` : t.day.slice(5).split('-').reverse().join('/'); }
  return `التحفة: ${t.done} من ${t.total} قسماً${t.last ? ` · آخرها ${t.last}` : ''}${t.stars ? ` · ⭐ ${t.stars}` : ''}${when ? ` · ${when}` : ''}`;
}
function go(view, sub) { App.view = view; App.sub = sub || {}; UI.rerender(); window.scrollTo(0, 0); }
/* شاشة التفسير: اختيار سورة، ثم السورة كلها */
Views.tafsir = function () {
  const wrap = el('div');
  const s = App.sub && App.sub.s;
  if (!Tafsir.has()) { wrap.append(el('div', { class: 'card' }, el('h2', null, 'التفسير'), el('p', null, 'يُفتح بعد أول مزامنة بحساب آية أو المساعدة أو ولي الأمر، ثم يعمل بلا إنترنت.'))); return wrap; }
  if (!s) {
    const grid = (from, to) => el('div', { class: 'tf-grid' }, Array.from({ length: to - from + 1 }, (_, i) => from + i).map(n => el('button', { class: 'ghost small', onclick: () => go('tafsir', { s: n }) }, SURAH_NAMES[n - 1])));
    wrap.append(el('div', { class: 'card' }, el('h2', null, 'التفسير'), el('p', { class: 'small muted' }, 'من «تفسير العشر الأخير»: معنى كل آية، ومقصد السورة، وفوائدها.'),
      el('h3', null, 'جزء تبارك'), grid(67, 77), el('h3', null, 'جزء عمّ'), grid(78, 114)));
    return wrap;
  }
  const card = el('div', { class: 'card' }, el('div', { class: 'row between' }, el('h2', { style: 'margin:0' }, `تفسير سورة ${SURAH_NAMES[s - 1]}`), el('button', { class: 'ghost small', onclick: () => go('tafsir') }, 'كل السور')), el('div', { class: 'small muted' }, 'يُفتح…'));
  wrap.append(card);
  Tafsir.load().then(m => { const sur = m.get(s); card.lastChild.replaceWith(sur ? tafsirBody(sur, 1, 999, true) : el('p', null, 'السورة ليست في التفسير.')); })
    .catch(e => { card.lastChild.textContent = e.message; });
  const nav = el('div', { class: 'btns' }, s > TAFSIR_FROM ? el('button', { class: 'ghost', onclick: () => go('tafsir', { s: s - 1 }) }, `→ ${SURAH_NAMES[s - 2]}`) : null, s < 114 ? el('button', { class: 'ghost', onclick: () => go('tafsir', { s: s + 1 }) }, `${SURAH_NAMES[s]} ←`) : null);
  wrap.append(nav);
  return wrap;
};
