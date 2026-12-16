// POST /api/pro/verify — cek kode akses Pro FARVIS AI.
// Env var PRO_CODES: daftar kode + tanggal kedaluwarsa.
//   Format sederhana: "KODE1:2027-01-15,KODE2:2027-02-20"
//   atau JSON: [{"code":"KODE1","until":"2027-01-15"}]
//   Kode tanpa tanggal = tidak pernah kedaluwarsa.
//   Masa Premium: 1 / 2 / 3 bulan tergantung harga (harga diurus lewat WA).
//   Plan: JSON {"code":"K","until":"2027-01-15","plan":2} atau sederhana "K:2027-01-15:2".
//   Farvis Pro hanya plan 2/3 (Bos 16 Des 2026); kode lama tanpa plan = plan 1.
// Balasan sukses: 200 {ok:true, until:"YYYY-MM-DD"|null}.
// Kode salah: 401 {ok:false, error:"Kode akses tidak valid"}.
// Kode kedaluwarsa: 401 {ok:false, error:"Kode akses sudah kedaluwarsa"}.
// JANGAN kembalikan 404/405/501 untuk kode salah — frontend memakai status itu
// sebagai tanda "Server Pro belum aktif".

const crypto = require('crypto');
function safeEqual(a, b) {
  const ba = Buffer.from(String(a)), bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}
// Anti tebak kode Pro: batasi percobaan per IP (best-effort).
const _rl = new Map();
function rateLimited(req) {
  const ip = String((req.headers && (req.headers['x-forwarded-for'] || req.headers['x-real-ip'])) || 'unknown').split(',')[0].trim() || 'unknown';
  const now = Date.now();
  let e = _rl.get(ip);
  if (!e || now - e.start > 60000) { e = { start: now, n: 0 }; _rl.set(ip, e); }
  e.n += 1;
  if (_rl.size > 5000) _rl.clear();
  return e.n > 30;
}
function parseCodes(raw) {
  const list = [];
  if (!raw) return list;
  const s = String(raw).trim();
  if (!s) return list;
  if (s.startsWith('[')) {
    try {
      const arr = JSON.parse(s);
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (!item || typeof item !== 'object') continue;
          const code = String(item.code || '').trim();
          if (!code) continue;
          list.push({ code, until: item.until ? String(item.until).trim() : null, plan: [1,2,3].includes(Number(item.plan)) ? Number(item.plan) : 1 });
        }
      }
    } catch (e) { /* format salah -> daftar kosong */ }
    return list;
  }
  for (const part of s.split(',')) {
    const p = part.trim();
    if (!p) continue;
    const i = p.indexOf(':');
    if (i === -1) list.push({ code: p, until: null, plan: 1 });
    else {
      const rest = p.slice(i + 1).trim();
      const j = rest.lastIndexOf(':');
      const plan = j > 0 && [1,2,3].includes(Number(rest.slice(j + 1))) ? Number(rest.slice(j + 1)) : 1;
      list.push({ code: p.slice(0, i).trim(), until: (j > 0 && plan !== 1 || (j > 0 && rest.slice(j + 1) === '1') ? rest.slice(0, j) : rest) || null, plan });
    }
  }
  return list;
}

function checkCode(code) {
  const c = String(code || '').trim();
  if (!c) return { valid: false, reason: 'invalid' };
  const entry = parseCodes(process.env.PRO_CODES).find((e) => safeEqual(e.code, c));
  if (!entry) return { valid: false, reason: 'invalid' };
  if (entry.until) {
    const until = entry.until.includes('T')
      ? new Date(entry.until)
      : new Date(entry.until + 'T23:59:59+07:00');
    if (!isNaN(until.getTime()) && Date.now() > until.getTime()) {
      return { valid: false, reason: 'expired', until: entry.until };
    }
  }
  return { valid: true, until: entry.until || null, plan: entry.plan || 1, farvisPro: (entry.plan || 1) >= 2 };
}

async function readBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object') return req.body;
    if (typeof req.body === 'string') {
      try { return JSON.parse(req.body); } catch (e) { return {}; }
    }
  }
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 10000) { try { req.destroy(); } catch (e) {} resolve({}); }
    });
    req.on('end', () => {
      try { resolve(JSON.parse(data || '{}')); } catch (e) { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  if (rateLimited(req)) {
    res.status(429).json({ ok: false, error: 'Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.' });
    return;
  }
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'Method tidak diizinkan' });
    return;
  }
  const body = await readBody(req);
  const result = checkCode(body.code);
  if (!result.valid) {
    res.status(401).json({
      ok: false,
      error: result.reason === 'expired' ? 'Kode akses sudah kedaluwarsa' : 'Kode akses tidak valid',
    });
    return;
  }
  res.status(200).json({ ok: true, until: result.until, plan: result.plan, farvisPro: result.farvisPro });
};
