// النسخة الأسبوعية من الخادم (0.20). يشغّلها سير العمل server-backup.yml، ويمكن تشغيلها محلياً للاختبار.
// المدخلات (متغيرات البيئة): SB_URL وSB_KEY (المفتاح العام، ليس سراً)، وLAWHAT_BACKUP_KEY (السر، اختياري).
// بلا السر: نبضة فقط تمنع توقف الخادم المجاني. بالسر: تقرأ السجلات صفحةً صفحة، وتكتب out/lawhat-server-<اليوم>.lmbak مشفّراً.
// الصيغة يقرؤها «استيراد ملف» في اللوحة (ServerBackup.decrypt في src/backup.js): AES-256-GCM بمفتاح من PBKDF2-SHA256.
import { webcrypto as crypto } from 'node:crypto';
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';

const URL_ = (process.env.SB_URL || '').replace(/\/+$/, '');
const KEY = process.env.SB_KEY || '';
const SECRET = process.env.LAWHAT_BACKUP_KEY || '';
const OUT = process.env.OUT_DIR || 'out';
const ITER = 600000;
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const summary = line => { console.log(line); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + '\n'); };
const norm = k => String(k || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const hex = async text => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).toString('hex');

async function rpc(fn, body) {
  const r = await fetch(`${URL_}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { apikey: KEY, Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const text = await r.text();
  if (!r.ok) { let m = text; try { m = JSON.parse(text).message || text; } catch {} throw Object.assign(new Error(`${fn}: HTTP ${r.status} ${m}`), { status: r.status, msg: m }); }
  return text ? JSON.parse(text) : null;
}

export async function encrypt(plainText, key, iter = ITER) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(norm(key)), 'PBKDF2', false, ['deriveKey']);
  const k = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, new TextEncoder().encode(plainText));
  const b64 = u => Buffer.from(u).toString('base64');
  return { format: 'lawhat-muallima-server-backup-enc', v: 1, created: new Date().toISOString(), kdf: 'PBKDF2-SHA256', iter, alg: 'AES-256-GCM', salt: b64(salt), iv: b64(iv), data: b64(new Uint8Array(data)) };
}

// سطر الخادم ← سجل اللوحة، كما في Sync.fromRow
export const fromRow = r => {
  const o = Object.assign({}, r.payload || {});
  for (const k of ['sv', 'rj', 'cf', 'la', 'synced', 'pushRejected']) delete o[k];
  return Object.assign(o, { id: r.id, by: r.by, type: r.type, child: r.child || undefined });
};

async function main() {
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(URL_) || !KEY) throw new Error('SB_URL أو SB_KEY غير مضبوط');
  if (!SECRET) {
    // نبضة: طلب حقيقي إلى الخادم برمز جهاز غير موجود. يعيد قائمة فارغة
    await rpc('passage_for_device', { p_code: 'AAAAAAAAAAAAAAAA' });
    summary('نبضة الخادم نجحت. النسخة الأسبوعية غير مفعّلة: لا يوجد سر LAWHAT_BACKUP_KEY في المستودع.');
    return;
  }
  const k = norm(SECRET);
  if (k.length !== 32 || [...k].some(ch => !ALPHA.includes(ch))) throw new Error('LAWHAT_BACKUP_KEY ليس مفتاحاً أنشأته اللوحة (32 حرفاً من حروف المفتاح)');
  const token = await hex('lawhat-backup/server/v1:' + k);
  const events = [];
  let after = null;
  for (let page = 0; page < 1000; page++) {
    let rows;
    try { rows = await rpc('backup_events', { p_token: token, p_after_ts: after ? after.ts : null, p_after_id: after ? after.id : null, p_limit: 1000 }); }
    catch (e) { if (/bad token/.test(e.msg || '')) throw new Error('المفتاح في GitHub لا يطابق المفتاح المسجّل من اللوحة. أنشئ مفتاحاً جديداً في اللوحة وضعه في السر نفسه.'); throw e; }
    if (!Array.isArray(rows) || !rows.length) break;
    for (const r of rows) events.push(fromRow(r));
    after = rows[rows.length - 1];
    if (rows.length < 1000) break;
  }
  const day = new Date().toISOString().slice(0, 10);
  const backup = {
    format: 'lawhat-muallima-backup', formatVersion: 3, app: { version: 'server-backup', commit: (process.env.GITHUB_SHA || 'local').slice(0, 7) },
    exported: new Date().toISOString(), device: 'server', role: 'server',
    counts: { all: events.length, live: events.length, undo: events.filter(e => e.type === 'undo').length, conflicts: 0, openConflicts: 0 },
    settings: { sbUrl: URL_, sbKey: KEY }, events, conflicts: [],
  };
  const env = await encrypt(JSON.stringify(backup), k);
  mkdirSync(OUT, { recursive: true });
  const text = JSON.stringify(env);
  writeFileSync(`${OUT}/lawhat-server-${day}.lmbak`, text);
  writeFileSync(`${OUT}/lawhat-server-latest.lmbak`, text);
  summary(`نسخة ${day}: ${events.length} سجل، ${Math.round(text.length / 1024)} كيلوبايت مشفّرة.`);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.error(e.message); summary('فشلت: ' + e.message); process.exit(1); });
