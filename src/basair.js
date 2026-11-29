/* ===== بصائر في اللوحة (0.23، قرارات 29 نوفمبر 2026) =====
   - الاعتماد: آية أو ولي الأمر، أيهما سبق، سورةً سورة. يُعرض كل ما سيراه الطفل: معنى كل آية، والكلمة ومعناها، والصور، وأسئلة الحلقة، وعمل الأسبوع.
     الاعتماد مربوط ببصمة المحتوى؛ إن تغيّر المحتوى في إصدار لاحق احتاجت السورة اعتماداً جديداً.
   - الشرح المسجَّل: تسجّله آية من قسم التفسير تحت مقطع اليوم، مرة لكل مقطع ويبقى؛ يسمعه الطفل في رفيق القرآن بعد التلاوة.
   - الحلقة: يوم الخميس تديرها آية عن بعد، وبالغ في البيت للخرز. ملخص كل طفل من سجل بصائر، وتسجيلات «أشرح بصوتي»، وأسئلة الأسبوع بإجاباتها. */
const BASAIR_TRACK = { c1: 'contemplator', c2: 'contemplator', c3: 'explorer' };
const BASAIR_TRACK_NAME = { contemplator: 'المتدبّر', explorer: 'المستكشف' };
const BASAIR_TO = { family: 'سؤال عائلي', explorer: 'سؤال المستكشف', contemplator: 'سؤال المتدبّر' };
const BASAIR_KIND = { passed: 'اجتاز', failed: 'لم يجتز بعد', listened: 'سمعه', 'review-passed': 'مراجعة ناجحة', 'review-failed': 'مراجعة لم تنجح' };
const basairRange = (s, a, b) => `${SURAH_NAMES[s - 1]} ${a === b ? a : a + '–' + b}`;
const basairDate = iso => { const d = new Date(iso); return isNaN(d) ? '' : `${d.getDate()}/${d.getMonth() + 1}`; };
const basairOverlap = (x, a, b) => x[0] <= b && x[1] >= a;
function halaqaWeekStart(d) { const x = new Date(d); x.setDate(x.getDate() - ((x.getDay() + 2) % 7)); return dayKey(x); } /* الجمعة */

function basairReviewOf(sur) {
  const r = (Sync.basair.reviews || []).find(x => x.surah === sur.s);
  if (!r) return { state: 'none', text: 'لم تُعتمد بعد' };
  const who = ROLES[r.by] ? ROLES[r.by].name : r.by;
  if (r.content_hash !== sur.basair.hash) return { state: 'stale', r, text: `تغيّر المحتوى بعد ${r.status === 'approved' ? 'اعتماد' : 'ملاحظة'} ${who}؛ يحتاج نظرة جديدة` };
  return r.status === 'approved' ? { state: 'ok', r, text: `معتمدة: ${who} · ${basairDate(r.at)}` } : { state: 'flag', r, text: `عليها ملاحظة من ${who} · ${basairDate(r.at)}` };
}
const basairPill = st => el('span', { class: 'pill ' + ({ ok: 'g', flag: 'y', stale: 'r', none: 'n' }[st.state]) }, st.text);

/* ===== شاشة بصائر: الحلقة والاعتماد ===== */
Views.basair = function () {
  const wrap = el('div');
  const tab = (App.sub && App.sub.tab) || (App.now().getDay() === 4 ? 'halaqa' : 'review');
  const head = el('div', { class: 'card' }, el('div', { class: 'row between' }, el('h2', { style: 'margin:0' }, '✦ بصائر'), el('button', { class: 'ghost small', onclick: e => { e.target.disabled = true; Sync.pullBasair(Sync.cfg()).finally(() => UI.rerender()); } }, 'تحديث')),
    el('p', { class: 'small muted' }, 'معاني ما يحفظه الأطفال في رفيق القرآن، من «تفسير العشر الأخير». لا تُفتح سورة للأطفال قبل اعتمادها.'),
    el('div', { class: 'btns' }, [['halaqa', 'الحلقة'], ['review', 'الاعتماد']].map(([k, n]) => el('button', { class: k === tab ? 'small' : 'ghost small', onclick: () => go('basair', { tab: k }) }, n))),
    Sync.basair.error ? el('p', { class: 'small', style: 'color:var(--bad)' }, Sync.basair.error) : null,
    !Sync.cfg() ? el('p', { class: 'small' }, 'يحتاج خادم العائلة: الإعدادات ← المزامنة.') : null);
  wrap.append(head);
  if (!Tafsir.has()) { wrap.append(el('div', { class: 'card' }, el('p', null, 'يُفتح بعد أول مزامنة بحساب آية أو المساعدة أو ولي الأمر.'))); return wrap; }
  const body = el('div', null, el('div', { class: 'card small muted' }, 'يُفتح…'));
  wrap.append(body);
  Tafsir.load().then(m => { body.replaceChildren(tab === 'halaqa' ? BasairHalaqa(m) : App.sub && App.sub.s ? BasairSurahReview(m.get(App.sub.s)) : BasairReviewList(m)); })
    .catch(e => { body.replaceChildren(el('div', { class: 'card' }, e.message)); });
  return wrap;
};

function BasairReviewList(m) {
  const list = [...m.values()].filter(s => s.basair);
  return el('div', { class: 'card' }, el('h2', null, 'اعتماد السور'),
    el('p', { class: 'small muted' }, ['aya', 'parent'].includes(App.role.id) ? 'افتحي السورة، واقرئي ما سيراه الأطفال، ثم اعتمديها أو اكتبي ملاحظة. يكفي اعتماد واحد من آية أو ولي الأمر.' : 'الاعتماد لآية أو ولي الأمر.'),
    list.length ? el('div', null, list.map(s => el('div', { class: 'row between', style: 'border-top:1px solid var(--line);padding:8px 0' }, el('button', { class: 'ghost', onclick: () => go('basair', { tab: 'review', s: s.s }) }, `سورة ${s.name}`), basairPill(basairReviewOf(s)))))
      : el('p', null, 'لا محتوى لبصائر في هذا الإصدار.'));
}

function BasairSurahReview(sur) {
  const card = el('div', { class: 'card bx-review' });
  if (!sur || !sur.basair) return card.append('لا محتوى لهذه السورة.'), card;
  const b = sur.basair, st = basairReviewOf(sur), pics = Tafsir.pictures || {};
  card.append(el('div', { class: 'row between' }, el('h2', { style: 'margin:0' }, `سورة ${sur.name}`), el('button', { class: 'ghost small', onclick: () => go('basair', { tab: 'review' }) }, 'كل السور')), basairPill(st));
  if (st.r && st.r.note) card.append(el('p', { class: 'small' }, el('b', null, 'الملاحظة: '), st.r.note));
  card.append(el('h3', null, 'الآيات: المعنى، والكلمة ومعناها، والصورة'));
  for (const v of sur.verses) {
    if (v.n == null) continue;
    const gl = b.glosses.filter(g => g.a === v.n), pic = b.pictures[v.n];
    card.append(el('div', { class: 'bx-v' }, el('p', { class: 'tf-v' }, el('span', { class: 'tf-n' }, String(v.n)), tafsirText(v.t)),
      gl.length ? el('ul', { class: 'small' }, gl.map(g => el('li', null, el('span', { class: 'q' }, g.text), ' ← ', g.m))) : null,
      pic ? el('div', { class: 'bx-pic small muted' }, typeof BASAIR_THUMBS !== 'undefined' && BASAIR_THUMBS[pic] && b.picFiles && b.picFiles[pic] ? el('img', { src: BASAIR_THUMBS[pic], alt: pics[pic] ? pics[pic].desc : pic, width: 120, height: 120 }) : el('span', null, '🖼 لا صورة بعد؛ يسمع المستكشف هذه الآية بلا سؤال صورة. '), pics[pic] ? pics[pic].desc : pic) : null));
  }
  card.append(el('h3', null, 'أسئلة الحلقة'));
  for (const h of b.halaqa) card.append(el('div', { class: 'bx-q' }, el('b', null, `${BASAIR_TO[h.to] || h.to} · ${basairRange(sur.s, h.ayat[0], h.ayat[1])}: `), h.q,
    el('p', { class: 'small' }, el('b', null, 'الإجابة المرجعية: '), h.a), h.limits ? el('p', { class: 'small muted' }, el('b', null, 'الحدود: '), h.limits) : null));
  if (b.amal.length) card.append(el('h3', null, 'عمل الأسبوع'), el('ul', null, b.amal.map(x => el('li', null, `${basairRange(sur.s, x.ayat[0], x.ayat[1])}: ${x.t}`, x.faida ? el('div', { class: 'small muted' }, 'الفائدة: ' + x.faida) : null))));
  if (['aya', 'parent'].includes(App.role.id) && Sync.cfg() && Sync.role() === App.role.id) {
    const note = el('textarea', { rows: 2, maxlength: 1000, placeholder: 'ملاحظة (تلزم مع «عليها ملاحظة»)', style: 'width:100%' });
    const act = (status, btn) => { if (status === 'flagged' && !note.value.trim()) { UI.toast('اكتبي الملاحظة أولاً'); return; } btn.disabled = true;
      Sync.basairReview(sur.s, b.hash, status, note.value.trim()).then(() => { UI.toast(status === 'approved' ? 'اعتُمدت السورة؛ تُفتح للأطفال في المزامنة التالية لأجهزتهم' : 'حُفظت الملاحظة؛ تبقى السورة مغلقة للأطفال'); UI.rerender(); })
        .catch(e => { UI.toast(e.message); btn.disabled = false; }); };
    const ok = el('button', { class: 'primary' }, App.role.id === 'parent' ? 'اعتمد السورة' : 'اعتمدي السورة'), flag = el('button', { class: 'ghost' }, 'عليها ملاحظة');
    ok.onclick = () => act('approved', ok); flag.onclick = () => act('flagged', flag);
    card.append(el('h3', null, 'القرار'), note, el('div', { class: 'btns' }, ok, flag));
  }
  return card;
}

/* ===== الحلقة: الأسبوع من السبت ===== */
function BasairHalaqa(m) {
  /* أسبوع الحلقة: من الجمعة التي تلي الحلقة السابقة إلى يوم الحلقة، فلا يسقط عمل الجمعة من الحساب */
  const from = halaqaWeekStart(App.now()), log = (Sync.basair.log || []).filter(l => l.day >= from), wrap = el('div');
  const units = {};
  for (const c of CHILD_ORDER) {
    const own = log.filter(l => l.child === c), seen = new Map();
    /* الاجتياز يبقى وإن تلته محاولة أضعف (كما على جهاز الطفل)؛ وإلا فالأحدث */
    for (const l of own.filter(x => !x.kind.startsWith('review')).sort((x, y) => (x.day + x.created_at < y.day + y.created_at ? -1 : 1))) {
      const k = `${l.surah}:${l.from_ayah}-${l.to_ayah}`, was = seen.get(k);
      if (!was || was.kind !== 'passed') seen.set(k, l);
    }
    units[c] = [...seen.values()];
    const rv = own.filter(l => l.kind.startsWith('review')), rvOk = rv.filter(l => l.kind === 'review-passed').length;
    const ex = (Sync.recordings || []).filter(r => r.kind === 'explain' && r.child === c && r.day >= from);
    const card = el('div', { class: 'card' }, el('div', { class: 'row between' }, el('h2', { style: 'margin:0' }, childName(c)), el('span', { class: 'pill n' }, BASAIR_TRACK_NAME[BASAIR_TRACK[c]])));
    card.append(units[c].length ? el('ul', null, units[c].map(l => el('li', null, `${basairRange(l.surah, l.from_ayah, l.to_ayah)}: ${BASAIR_KIND[l.kind]}${l.total ? ` (${l.correct} من ${l.total} من أول مرة)` : ''}`)))
      : el('p', { class: 'small muted' }, 'لم يصل من جهازه شيء من بصائر هذا الأسبوع.'));
    if (rv.length) card.append(el('p', { class: 'small' }, `المراجعات: ${rvOk} ناجحة من ${rv.length}`));
    if (ex.length) card.append(el('h3', null, '«أشرح بصوتي»'), ...ex.map(r => BasairExplainItem(r)));
    wrap.append(card);
  }
  /* الأسئلة: العائلي من مقاطع الثلاثة، والمسار من مقاطع أطفاله */
  const qs = el('div', { class: 'card' }, el('h2', null, 'أسئلة الحلقة'), el('p', { class: 'small muted' }, 'الإجابة المرجعية تحت كل سؤال؛ لا نزيد على ما في التفسير.'));
  const want = { family: CHILD_ORDER, explorer: ['c3'], contemplator: ['c1', 'c2'] };
  let any = 0; const amal = [];
  for (const sur of m.values()) {
    if (!sur.basair) continue;
    const touched = (kids, a, b) => kids.some(c => units[c].some(u => u.surah === sur.s && basairOverlap([a, b], u.from_ayah, u.to_ayah)));
    for (const h of sur.basair.halaqa) if (touched(want[h.to] || [], h.ayat[0], h.ayat[1])) {
      any++;
      qs.append(el('details', { class: 'bx-q' }, el('summary', null, el('b', null, `${BASAIR_TO[h.to]} · ${basairRange(sur.s, h.ayat[0], h.ayat[1])}: `), h.q),
        el('p', { class: 'small' }, el('b', null, 'الإجابة: '), h.a), h.limits ? el('p', { class: 'small muted' }, 'الحدود: ' + h.limits) : null));
    }
    for (const x of sur.basair.amal) if (touched(CHILD_ORDER, x.ayat[0], x.ayat[1])) amal.push(`${basairRange(sur.s, x.ayat[0], x.ayat[1])}: ${x.t}`);
  }
  if (!any) qs.append(el('p', { class: 'small' }, 'لا أسئلة بعد: تظهر حين تصل مقاطع الأطفال من بصائر هذا الأسبوع.'));
  wrap.append(qs);
  if (amal.length) wrap.append(el('div', { class: 'card' }, el('h2', null, 'عمل الأسبوع'), el('p', { class: 'small muted' }, 'يُسأل عنه كل طفل في الحلقة.'), el('ul', null, amal.map(t => el('li', null, t)))));
  return wrap;
}
const basairAudioEls = {};
function BasairExplainItem(r) {
  const box = el('div', { style: 'border-top:1px solid var(--line);padding:6px 0' }, el('div', { class: 'row between' }, el('span', null, basairRange(r.surah, r.from_ayah, r.to_ayah)),
    el('span', { class: 'small muted' }, r.status === 'awaiting' ? 'عند ولي الأمر' : r.status === 'heard' ? 'سُمِع' : r.status === 'declined' ? 'لم يُرسله ولي الأمر' : r.status === 'expired' ? 'انتهت مدته' : 'ينتظر السماع')));
  if (r.status === 'pending' && ['aya', 'asst'].includes(App.role.id)) {
    const play = basairAudioEls[r.id] || el('button', { class: 'ghost small' }, 'استمعي');
    if (!basairAudioEls[r.id]) play.onclick = async () => { play.disabled = true; play.textContent = 'يُنزَّل…'; try { basairAudioEls[r.id] = el('audio', { controls: true, src: URL.createObjectURL(await Sync.recordingAudio(r)), style: 'width:100%' }); UI.rerender(); } catch (e) { UI.toast(e.message); play.disabled = false; play.textContent = 'استمعي'; } };
    const heard = el('button', { class: 'small' }, 'سُمِع');
    heard.onclick = async () => { heard.disabled = true; try { await Sync.judgeRecording(r, 'heard', null, null); UI.rerender(); } catch (e) { UI.toast(e.message); heard.disabled = false; } };
    box.append(el('div', { class: 'btns' }, play, heard));
  }
  return box;
}

/* ===== الشرح المسجَّل تحت تفسير المقطع (آية وحدها تسجّل؛ الجميع يسمع) ===== */
const BasairRec = { rec: null, chunks: [], seg: null, blob: null, timer: 0, started: 0 };
function BasairExplainBox(seg) {
  const box = el('div', { class: 'bx-ex', 'data-ex': `${seg.s}:${seg.a}-${seg.b}` });
  if (!Sync.cfg() || !['aya', 'asst', 'parent'].includes(Sync.role())) return null;
  const have = (Sync.basair.audio || []).filter(a => a.surah === seg.s && a.from_ayah === seg.a && a.to_ayah === seg.b);
  const near = have.length ? [] : (Sync.basair.audio || []).filter(a => a.surah === seg.s && basairOverlap([a.from_ayah, a.to_ayah], seg.a, seg.b));
  box.append(el('b', null, '✦ شرح آية لهذا المقطع (بصائر)'));
  const listen = a => { const b = el('button', { class: 'ghost small' }, `▶ ${basairRange(a.surah, a.from_ayah, a.to_ayah)} · ${basairDate(a.created_at)}`);
    b.onclick = async () => { b.disabled = true; try { b.replaceWith(el('audio', { controls: true, autoplay: true, src: URL.createObjectURL(await Sync.basairAudioBlob(a)), style: 'width:100%' })); } catch (e) { UI.toast(e.message); b.disabled = false; } }; return b; };
  if (have.length) box.append(el('div', { class: 'small muted' }, 'مسجَّل، ويسمعه الطفل بعد التلاوة:'), ...have.map(listen));
  else if (near.length) box.append(el('div', { class: 'small muted' }, 'لا تسجيل لهذا المقطع بعينه؛ يسمع الطفل أقرب تسجيل:'), ...near.map(listen));
  else box.append(el('div', { class: 'small muted' }, 'لم يُسجَّل بعد.'));
  if (Sync.role() !== 'aya' || App.role.id !== 'aya') return box;
  const busy = BasairRec.rec && BasairRec.seg && BasairRec.seg.s === seg.s && BasairRec.seg.a === seg.a && BasairRec.seg.b === seg.b;
  const draft = !busy && BasairRec.blob && BasairRec.seg && BasairRec.seg.s === seg.s && BasairRec.seg.a === seg.a && BasairRec.seg.b === seg.b;
  const recBtn = el('button', { class: busy ? 'primary small' : 'small' }, busy ? '■ أوقفي التسجيل' : have.length ? '● سجّلي من جديد' : '● سجّلي الشرح');
  const other = BasairRec.rec && !busy;
  if (other) recBtn.disabled = true;
  recBtn.onclick = () => (busy ? basairStopRec() : basairStartRec(seg));
  const file = el('input', { type: 'file', accept: 'audio/*', style: 'display:none' });
  file.onchange = () => { const f = file.files && file.files[0]; if (!f) return; if (!/^audio\//.test(f.type)) { UI.toast('اختاري ملفاً صوتياً'); return; } BasairRec.seg = seg; BasairRec.blob = f; basairRefreshBoxes(); };
  box.append(el('div', { class: 'btns' }, recBtn, busy ? null : el('button', { class: 'ghost small', onclick: () => file.click() }, 'أو ملف صوتي'), file));
  if (draft) {
    const save = el('button', { class: 'primary small' }, have.length ? 'احفظي بدل القديم' : 'احفظي على الخادم');
    save.onclick = async () => { save.disabled = true; save.textContent = 'يُرفع…'; try { await Sync.basairRecord(seg, BasairRec.blob); BasairRec.blob = null; UI.toast('حُفظ الشرح؛ يصل أجهزة الأطفال في مزامنتها التالية'); UI.rerender(); } catch (e) { UI.toast(e.message); save.disabled = false; save.textContent = 'احفظي على الخادم'; } };
    box.append(el('audio', { controls: true, src: URL.createObjectURL(BasairRec.blob), style: 'width:100%' }), el('div', { class: 'btns' }, save, el('button', { class: 'ghost small', onclick: () => { BasairRec.blob = null; basairRefreshBoxes(); } }, 'تجاهليه')));
  }
  if (have.length) { const del = el('button', { class: 'ghost small' }, 'احذفي التسجيل'); del.onclick = () => UI.confirm('حذف شرح هذا المقطع؟ لن يسمعه الأطفال.', async () => { try { for (const a of have) await Sync.basairAudioDelete(a.id); UI.rerender(); } catch (e) { UI.toast(e.message); } }); box.append(del); }
  return box;
}
async function basairStartRec(seg) {
  if (BasairRec.rec) { UI.toast('تسجيل آخر يعمل؛ أوقفيه أولاً'); return; }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) { UI.toast('التسجيل لا يعمل في هذا المتصفح؛ اختاري ملفاً صوتياً'); return; }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const rec = new MediaRecorder(stream, { audioBitsPerSecond: 48000 });
    Object.assign(BasairRec, { rec, chunks: [], seg, blob: null, started: Date.now() });
    rec.ondataavailable = e => { if (e.data && e.data.size) BasairRec.chunks.push(e.data); };
    rec.onstop = () => { stream.getTracks().forEach(t => t.stop()); clearTimeout(BasairRec.timer); BasairRec.blob = new Blob(BasairRec.chunks, { type: rec.mimeType || 'audio/webm' }); BasairRec.rec = null; BasairRec.stream = null; basairRefreshBoxes(); };
    BasairRec.stream = stream;
    rec.start(1000);
    BasairRec.timer = setTimeout(basairStopRec, 10 * 60 * 1000); /* عشر دقائق على الأكثر */
    basairRefreshBoxes();
  } catch (e) { UI.toast('لم يُسمح بالميكروفون'); }
}
function basairStopRec() { if (BasairRec.rec && BasairRec.rec.state !== 'inactive') BasairRec.rec.stop(); else if (BasairRec.stream) { BasairRec.stream.getTracks().forEach(t => t.stop()); BasairRec.stream = null; BasairRec.rec = null; } }
/* يعيد رسم صناديق الشرح في مكانها، فلا ينطوي قسم التفسير ولا يختفي زر الإيقاف */
function basairRefreshBoxes() {
  for (const old of document.querySelectorAll('.bx-ex[data-ex]')) {
    const [s, r] = old.dataset.ex.split(':'), [a, b] = r.split('-').map(Number);
    const fresh = BasairExplainBox({ s: +s, a, b });
    if (fresh) old.replaceWith(fresh); else old.remove();
  }
}

/* مدخل بصائر في «الآن» ولوحة ولي الأمر */
function BasairEntry() {
  if (!['aya', 'asst', 'parent'].includes(App.role.id) || !Tafsir.has()) return null;
  const pending = (Sync.recordings || []).filter(r => r.kind === 'explain' && r.status === (App.role.id === 'parent' ? 'awaiting' : 'pending')).length;
  return el('button', { class: 'ghost', onclick: () => go('basair') }, `✦ بصائر${App.now().getDay() === 4 ? ': حلقة اليوم' : ''}${pending ? ` (${pending} شرح ينتظر)` : ''}`);
}
