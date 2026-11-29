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
export async function encryptTafsir(surahs, hexKey) {
  if (!/^[0-9a-f]{64}$/.test(hexKey)) throw new Error('المفتاح ليس 64 خانة ست عشرية');
  const plain = Buffer.from(JSON.stringify({ v: 1, source: 'تفسير العشر الأخير', surahs }), 'utf8');
  const key = await crypto.subtle.importKey('raw', Buffer.from(hexKey, 'hex'), 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, gzipSync(plain, { level: 9 })));
  const keyId = createHash('sha256').update('tafsir-key-id:' + hexKey).digest('hex').slice(0, 16);
  return { blob: { v: 1, keyId, iv: Buffer.from(iv).toString('base64'), data: Buffer.from(enc).toString('base64') }, plainBytes: plain.length, encBytes: enc.length };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [src, keyFile] = process.argv.slice(2);
  if (!src || !keyFile) { console.error('node tools/build_tafsir.mjs <data.json> <key.txt>'); process.exit(2); }
  const surahs = cleanSurahs(JSON.parse(readFileSync(src, 'utf8')));
  const r = await encryptTafsir(surahs, readFileSync(keyFile, 'utf8').trim());
  /* var لا const: اختبار المتصفح يضع نسخة تجريبية بمفتاح تجريبي (المفتاح الحقيقي لا يدخل المستودع) */
  writeFileSync('src/tafsir-data.js', `/* التفسير مشفّراً (0.21). يبنيه tools/build_tafsir.mjs من خارج المستودع. المفتاح في public.tafsir_key على خادم العائلة */\nvar TAFSIR_BLOB = ${JSON.stringify(r.blob)};\n`);
  console.log(`src/tafsir-data.js: ${surahs.length} سورة، ${surahs.reduce((n, s) => n + s.verses.length, 0)} مقطعاً، ${Math.round(r.encBytes / 1024)} كيلوبايت مشفّرة (من ${Math.round(r.plainBytes / 1024)})`);
}
