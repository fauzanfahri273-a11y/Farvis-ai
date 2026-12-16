// POST /api/pro/dev-usage — khusus developer: sisa kredit/token
// dan pemakaian Yupi live per model, diambil server dari gateway
// Yupi (/v1/credits, /v1/usage, /v1/key). Key TIDAK pernah
// dikembalikan; field berbau key/token/secret dibuang dari respons.
const YUPI = [
  { id: 'deepseek', label: 'DeepSeek', env: 'YUPI_DEEPSEEK_API_KEY' },
  { id: 'qwen', label: 'Qwen', env: 'YUPI_QWEN_API_KEY' },
  { id: 'gpt', label: 'GPT-6.2 Sol', env: 'YUPI_GPT_API_KEY' },
  { id: 'claude', label: 'Claude', env: 'YUPI_CLAUDE_API_KEY' },
];
async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch (e) { return {}; } }
  return new Promise((resolve) => {
    let d = '';
    req.on('data', (c) => { d += c; if (d.length > 20000) { try { req.destroy(); } catch (e) {} resolve({}); } });
    req.on('end', () => { try { resolve(JSON.parse(d || '{}')); } catch (e) { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}
function sanitize(v, depth) {
  if (depth > 4 || v === null || v === undefined) return v === undefined ? null : v;
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    // Buang string yang mirip key/token panjang.
    if (/yupi_ai_|rk_live_|sk-[A-Za-z0-9]/.test(v) || v.length > 120) return undefined;
    return v;
  }
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => sanitize(x, depth + 1)).filter((x) => x !== undefined);
  if (typeof v === 'object') {
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      if (/key|token|secret|password|authorization/i.test(k) && !/tokens?_(used|total|remaining)|used_tokens|total_tokens|remaining_tokens/i.test(k)) continue;
      const sv = sanitize(val, depth + 1);
      if (sv !== undefined) out[k] = sv;
    }
    return out;
  }
  return undefined;
}
async function yupiGet(key, path) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    const r = await fetch('https://gateway.yupi.ai.id' + path, {
      headers: { Authorization: 'Bearer ' + key }, signal: ctrl.signal,
    });
    clearTimeout(t);
    const d = await r.json().catch(() => null);
    return { status: r.status, data: sanitize(d, 0) };
  } catch (e) { return { status: 0, data: null }; }
}

// Normalisasi saldo akun Yupi (satu akun, empat key model) untuk
// kartu hijau di halaman developer. Ambil dari key pertama yang
// terpasang supaya saldo akun tidak terhitung empat kali.
function findField(obj, names, type) {
  if (!obj || typeof obj !== 'object') return null;
  for (const [k, v] of Object.entries(obj)) {
    if (names.includes(k.toLowerCase()) && typeof v === type && (type !== 'number' || isFinite(v))) return v;
  }
  for (const v of Object.values(obj)) {
    const r = findField(v, names, type);
    if (r !== null) return r;
  }
  return null;
}
function accountSummary(models) {
  const m = models.find((x) => x.configured);
  if (!m) return null;
  const sources = [m.credits && m.credits.data, m.keyInfo && m.keyInfo.data, m.usage && m.usage.data];
  const num = (names) => { for (const src of sources) { const v = findField(src, names, 'number'); if (v !== null) return v; } return null; };
  const str = (names) => { for (const src of sources) { const v = findField(src, names, 'string'); if (v) return v; } return null; };
  const remaining = num(['balance','remaining','remaining_credits','credits_remaining','available','available_credits','sisa','sisa_kredit','credits']);
  let used = num(['total_used','used_credits','credits_used','used','total_terpakai','terpakai']);
  let purchased = num(['total_purchased','purchased','total_bought','total_dibeli','dibeli','total_credits','credits_total','total_topup','total_top_up']);
  if (purchased === null && remaining !== null && used !== null) purchased = remaining + used;
  if (used === null && remaining !== null && purchased !== null) used = Math.max(0, purchased - remaining);
  const percent = (remaining !== null && purchased) ? Math.max(0, Math.min(100, remaining / purchased * 100)) : null;
  const expiresAt = str(['expires_at','expiry','expiry_date','valid_until','end_date','berakhir','activation_expires_at','subscription_expires_at','plan_expires_at']);
  const plan = str(['plan','tier','package','paket','activation_plan','subscription_plan']);
  return { remaining, used, purchased, percent, expiresAt, plan };
}

module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.status(405).json({ ok: false, error: 'Method tidak diizinkan' }); return; }
  const body = await readBody(req);
  let devOk = false;
  try {
    const tr = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(String(body.devToken || '')));
    const info = await tr.json().catch(() => null);
    devOk = !!(tr.ok && info &&
      info.aud === '884120806452-qbns0r8r49d1450iqvveuj3g68v67t9c.apps.googleusercontent.com' &&
      (info.iss === 'accounts.google.com' || info.iss === 'https://accounts.google.com') &&
      String(info.email || '').toLowerCase() === 'fauzanfahri273@gmail.com' &&
      (info.email_verified === true || info.email_verified === 'true') &&
      Number(info.exp || 0) * 1000 > Date.now());
  } catch (e) { devOk = false; }
  if (!devOk) { res.status(403).json({ ok: false, error: 'Khusus developer.' }); return; }
  const models = await Promise.all(YUPI.map(async (m) => {
    const key = process.env[m.env];
    if (!key) return { id: m.id, label: m.label, configured: false };
    const [credits, usage, keyInfo] = await Promise.all([
      yupiGet(key, '/v1/credits'), yupiGet(key, '/v1/usage'), yupiGet(key, '/v1/key'),
    ]);
    return { id: m.id, label: m.label, configured: true, credits, usage, keyInfo };
  }));
  res.status(200).json({ ok: true, at: new Date().toISOString(), account: accountSummary(models), models });
};
