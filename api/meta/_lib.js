// Konektor Meta resmi Farvis Agent — pustaka bersama.
// Secret HANYA dari env var server Vercel, tidak pernah ke APK/browser:
//   META_APP_ID            (default App ID FARVIS bila kosong)
//   META_APP_SECRET        (wajib untuk Facebook/Instagram/Messenger)
//   META_THREADS_APP_ID    (App ID khusus Threads dari use case Threads)
//   META_THREADS_APP_SECRET(wajib untuk Threads)
//   META_TOKEN_ENCRYPTION_KEY (opsional; kunci enkripsi sesi, acak panjang)
//   UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN (opsional; simpan
//     sesi token di server per pengguna. Tanpa ini sesi terenkripsi
//     disimpan di HP pengguna, server tidak menyimpan token.)
// Redirect URI yang didaftarkan di Meta:
//   https://farvis-ai.vercel.app/api/meta/callback
const crypto = require('crypto');

const GRAPH = 'https://graph.facebook.com/v21.0';
const REDIRECT_URI = process.env.META_REDIRECT_URI || 'https://farvis-ai.vercel.app/api/meta/callback';
const DEFAULT_APP_ID = '1182527464472745';

const SERVICES = {
  facebook: { label: 'Facebook', read: ['public_profile', 'pages_show_list', 'pages_read_engagement'],
    write: ['public_profile', 'pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'pages_manage_engagement'] },
  instagram: { label: 'Instagram', read: ['public_profile', 'pages_show_list', 'instagram_basic', 'instagram_manage_insights'],
    write: ['public_profile', 'pages_show_list', 'instagram_basic', 'instagram_manage_insights'] },
  messenger: { label: 'Messenger', read: ['public_profile', 'pages_show_list', 'pages_messaging'],
    write: ['public_profile', 'pages_show_list', 'pages_messaging'] },
  'instagram-messages': { label: 'Pesan Instagram', read: ['public_profile', 'pages_show_list', 'instagram_basic', 'instagram_manage_messages', 'pages_messaging'],
    write: ['public_profile', 'pages_show_list', 'instagram_basic', 'instagram_manage_messages', 'pages_messaging'] },
  threads: { label: 'Threads', read: ['threads_basic', 'threads_read_replies', 'threads_manage_insights'],
    write: ['threads_basic', 'threads_read_replies', 'threads_manage_insights', 'threads_content_publish', 'threads_manage_replies'] },
};

function appId() { return process.env.META_APP_ID || DEFAULT_APP_ID; }
function appSecret() { return process.env.META_APP_SECRET || ''; }
function threadsId() { return process.env.META_THREADS_APP_ID || ''; }
function threadsSecret() { return process.env.META_THREADS_APP_SECRET || ''; }

function configured(service) {
  if (service === 'threads') return !!(threadsId() && threadsSecret());
  return !!appSecret();
}
function missingEnv(service) {
  const m = [];
  if (service === 'threads') {
    if (!threadsId()) m.push('META_THREADS_APP_ID');
    if (!threadsSecret()) m.push('META_THREADS_APP_SECRET');
  } else if (!appSecret()) m.push('META_APP_SECRET');
  return m;
}

function keyMaterial() {
  return process.env.META_TOKEN_ENCRYPTION_KEY || appSecret() || threadsSecret() || '';
}
function encKey() {
  const m = keyMaterial();
  if (!m) throw new Error('meta_not_configured');
  return crypto.createHash('sha256').update(m).digest();
}
function b64u(buf) { return Buffer.from(buf).toString('base64url'); }
function unb64u(s) { return Buffer.from(String(s), 'base64url'); }

function encryptJson(obj) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
  return b64u(Buffer.concat([iv, cipher.getAuthTag(), data]));
}
function decryptJson(s) {
  const buf = unb64u(s);
  const iv = buf.subarray(0, 12), tag = buf.subarray(12, 28), data = buf.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', encKey(), iv);
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8'));
}

// state bertanda tangan HMAC, kedaluwarsa 15 menit (anti-CSRF).
function signState(service, mode) {
  const payload = b64u(JSON.stringify({ service, mode, nonce: crypto.randomBytes(8).toString('hex'), exp: Date.now() + 15 * 60 * 1000 }));
  const sig = crypto.createHmac('sha256', encKey()).update(payload).digest('base64url');
  return payload + '.' + sig;
}
function verifyState(state) {
  const [payload, sig] = String(state || '').split('.');
  if (!payload || !sig) return null;
  const expect = crypto.createHmac('sha256', encKey()).update(payload).digest('base64url');
  if (sig.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  try {
    const obj = JSON.parse(unb64u(payload).toString('utf8'));
    if (!obj.exp || Date.now() > obj.exp || !SERVICES[obj.service]) return null;
    return obj;
  } catch (e) { return null; }
}

// Penyimpanan sesi opsional di Upstash Redis (REST) — token per pengguna
// tersimpan di server, APK hanya memegang id sesi acak.
function redisCfg() {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
  return url && token ? { url: url.replace(/\/$/, ''), token } : null;
}
async function redisCmd(cmd) {
  const cfg = redisCfg(); if (!cfg) return null;
  const r = await fetch(cfg.url, { method: 'POST', headers: { Authorization: 'Bearer ' + cfg.token, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('redis_' + r.status);
  return d.result;
}
async function saveSession(sessionObj) {
  if (redisCfg()) {
    const id = 'meta_' + crypto.randomBytes(24).toString('base64url');
    await redisCmd(['SET', 'farvis:' + id, encryptJson(sessionObj), 'EX', String(60 * 24 * 3600)]);
    return id;
  }
  return encryptJson(sessionObj);
}
async function loadSession(session) {
  const s = String(session || '');
  if (!s) return null;
  if (s.startsWith('meta_') && redisCfg()) {
    const raw = await redisCmd(['GET', 'farvis:' + s]);
    if (!raw) return null;
    return decryptJson(raw);
  }
  return decryptJson(s);
}
async function deleteSession(session) {
  const s = String(session || '');
  if (s.startsWith('meta_') && redisCfg()) await redisCmd(['DEL', 'farvis:' + s]).catch(() => {});
}

async function graph(path, token, opts) {
  const o = opts || {};
  const url = path.startsWith('http') ? path : GRAPH + path;
  const headers = Object.assign({ Authorization: 'Bearer ' + token }, o.headers || {});
  let body = o.body;
  if (body && typeof body === 'object' && !(body instanceof URLSearchParams)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const r = await fetch(url, { method: o.method || 'GET', headers, body });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.error) {
    const e = new Error((d.error && d.error.message) || ('graph_' + r.status));
    e.code = d.error && d.error.code;
    throw e;
  }
  return d;
}

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}
async function readBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object') return req.body;
    try { return JSON.parse(req.body); } catch (e) { return {}; }
  }
  const chunks = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > 100000) return {}; chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch (e) { return {}; }
}

module.exports = { GRAPH, REDIRECT_URI, SERVICES, appId, appSecret, threadsId, threadsSecret,
  configured, missingEnv, signState, verifyState, saveSession, loadSession, deleteSession,
  graph, cors, readBody, encryptJson, decryptJson };
