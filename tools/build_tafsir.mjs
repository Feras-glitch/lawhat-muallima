// 0.21: يحوّل بيانات التفسير (خارج المستودع) إلى src/tafsir-data.js مشفّراً. نص الكتاب لا يدخل المستودع مقروءاً.
// الاستعمال: node tools/build_tafsir.mjs <data.json> <key.txt>
//   data.json: مصفوفة السور 67–114 كما في صفحة التفسير ({name, maqsad, verses:[{n,t,intro,occ}], fawaid:[{page,items}], pages, juz}).
//   key.txt: 64 خانة ست عشرية، وهي نفسها في جدول public.tafsir_key على الخادم (يقرؤها آية والمساعدة وولي الأمر فقط).
// الناتج: gzip ثم AES-256-GCM. اللوحة تجلب المفتاح بعد الدخول، وتحفظه على الجهاز، وتفك النص عند الحاجة فيعمل بلا إنترنت.
import { webcrypto as crypto, createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { readFileSync, writeFileSync } from 'node:fs';

export function cleanSurahs(data) {
  if (!Array.isArray(data) || data.length !== 48) throw new Error('المتوقع 48 سورة (الملك إلى الناس)');
  return data.map((s, i) => {
    if (typeof s.name !== 'string' || !Array.isArray(s.verses) || !Array.isArray(s.fawaid)) throw new Error('سورة غير صالحة: ' + i);
    return { s: 67 + i, name: s.name, maqsad: s.maqsad || '', juz: s.juz, pages: s.pages || [],
      verses: s.verses.map(v => ({ n: v.n == null ? null : v.n, t: String(v.t), ...(v.intro ? { intro: true } : {}), ...(v.occ ? { occ: true } : {}) })),
      fawaid: s.fawaid.map(f => ({ page: f.page, items: f.items.map(String) })) };
  });
}
export async function encryptTafsir(surahs, hexKey, pictures) {
  if (!/^[0-9a-f]{64}$/.test(hexKey)) throw new Error('المفتاح ليس 64 خانة ست عشرية');
  const plain = Buffer.from(JSON.stringify({ v: 1, source: 'تفسير العشر الأخير', surahs, ...(pictures ? { pictures } : {}) }), 'utf8');
  const key = await crypto.subtle.importKey('raw', Buffer.from(hexKey, 'hex'), 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, gzipSync(plain, { level: 9 })));
  const keyId = createHash('sha256').update('tafsir-key-id:' + hexKey).digest('hex').slice(0, 16);
  return { blob: { v: 1, keyId, iv: Buffer.from(iv).toString('base64'), data: Buffer.from(enc).toString('base64') }, plainBytes: plain.length, encBytes: enc.length };
}

/* 0.23 (بصائر): محتوى الأنشطة الخاص (ربط المعاني بالكلمات، والصور، وأسئلة الحلقة، وعمل الأسبوع) يُدمج في النص المشفّر نفسه.
   لكل سورة بصمة من محتواها ومن نص تفسيرها: إن تغيّر أحدهما احتاجت السورة اعتماداً جديداً */
export function mergeBasair(surahs, content, mushafWords) {
  const words = new Map();
  for (const w of mushafWords) words.set(`${w[1]}:${w[2]}:${w[3]}`, w[4]);
  const canon = v => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.keys(x).sort().reduce((o, key) => ((o[key] = x[key]), o), {}) : x));
  for (const s of surahs) {
    const c = content.surahs[String(s.s)];
    if (!c) continue;
    const marks = {};
    for (const v of s.verses) if (v.n) marks[v.n] = (v.t.match(/\{([^}]*)\}/g) || []).map(m => m.slice(1, -1));
    const glosses = [];
    for (const [a, spans] of Object.entries(c.glosses)) spans.forEach((sp, i) => { if (sp) glosses.push({ a: +a, w: sp, m: marks[a][i], text: sp.map(p => words.get(`${s.s}:${a}:${p}`)).join(' ') }); });
    const body = { glosses, visual: c.visual || {}, pictures: c.pictures || {}, halaqa: c.halaqa || [], amal: c.amal || [] };
    const hash = createHash('sha256').update(canon({ body, verses: s.verses })).digest('hex').slice(0, 16);
    s.basair = { ...body, hash };
  }
  return { surahs, pictures: content.pictures || {} };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = k => { const i = args.indexOf(k); return i >= 0 ? args.splice(i, 2)[1] : null; };
  const basairPath = opt('--basair'), mushafPath = opt('--mushaf'), rafiqOut = opt('--rafiq-out');
  const [src, keyFile] = args;
  if (!src || !keyFile) { console.error('node tools/build_tafsir.mjs <data.json> <key.txt> [--basair content.json --mushaf mushaf.json --rafiq-out path/basair-data.js]'); process.exit(2); }
  let surahs = cleanSurahs(JSON.parse(readFileSync(src, 'utf8'))), pictures = {};
  if (basairPath) ({ surahs, pictures } = mergeBasair(surahs, JSON.parse(readFileSync(basairPath, 'utf8')), JSON.parse(readFileSync(mushafPath, 'utf8')).words));
  const hexKey = readFileSync(keyFile, 'utf8').trim();
  const r = await encryptTafsir(surahs, hexKey, pictures);
  /* var لا const: اختبار المتصفح يضع نسخة تجريبية بمفتاح تجريبي (المفتاح الحقيقي لا يدخل المستودع) */
  writeFileSync('src/tafsir-data.js', `/* التفسير مشفّراً (0.21، ومعه محتوى بصائر من 0.23). يبنيه tools/build_tafsir.mjs من خارج المستودع. المفتاح في public.tafsir_key على خادم العائلة */\nvar TAFSIR_BLOB = ${JSON.stringify(r.blob)};\n`);
  if (rafiqOut) writeFileSync(rafiqOut, `/* بصائر (البناء 34): التفسير ومحتوى الأنشطة مشفّراً. يبنيه tools/build_tafsir.mjs في مستودع لوحة المعلمة من خارج المستودعين.\n   المفتاح يصل جهاز الطفل من الخادم برمز جهازه (basair_state). */\nvar RQ_BASAIR_BLOB = ${JSON.stringify(r.blob)};\n`);
  console.log(`tafsir-data.js: ${surahs.length} سورة، منها ${surahs.filter(s => s.basair).length} بمحتوى بصائر، ${Math.round(r.encBytes / 1024)} كيلوبايت مشفّرة (من ${Math.round(r.plainBytes / 1024)})${rafiqOut ? '، ونسخة لرفيق القرآن' : ''}`);
}
