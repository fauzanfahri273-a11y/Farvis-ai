// POST /api/pro/verify — cek kode akses Pro FARVIS AI.
// Env var PRO_CODES: daftar kode + tanggal kedaluwarsa.
//   Format sederhana: "KODE1:2027-01-15,KODE2:2027-02-20"
//   atau JSON: [{"code":"KODE1","until":"2027-01-15"}]
//   Kode tanpa tanggal = tidak pernah kedaluwarsa.
//   Masa Premium: 1 / 2 / 3 bulan tergantung harga (harga diurus lewat WA).
// Balasan sukses: 200 {ok:true, until:"YYYY-MM-DD"|null}.
// Kode salah: 401 {ok:false, error:"Kode akses tidak valid"}.
// Kode kedaluwarsa: 401 {ok:false, error:"Kode akses sudah kedaluwarsa"}.
// JANGAN kembalikan 404/405/501 untuk kode salah — frontend memakai status itu
// sebagai tanda "Server Pro belum aktif".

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
          list.push({ code, until: item.until ? String(item.until).trim() : null });
        }
      }
    } catch (e) { /* format salah -> daftar kosong */ }
    return list;
  }
  for (const part of s.split(',')) {
    const p = part.trim();
    if (!p) continue;
    const i = p.indexOf(':');
    if (i === -1) list.push({ code: p, until: null });
    else list.push({ code: p.slice(0, i).trim(), until: p.slice(i + 1).trim() || null });
  }
  return list;
}

function checkCode(code) {
  const c = String(code || '').trim();
  if (!c) return { valid: false, reason: 'invalid' };
  const entry = parseCodes(process.env.PRO_CODES).find((e) => e.code === c);
  if (!entry) return { valid: false, reason: 'invalid' };
  if (entry.until) {
    const until = entry.until.includes('T')
      ? new Date(entry.until)
      : new Date(entry.until + 'T23:59:59+07:00');
    if (!isNaN(until.getTime()) && Date.now() > until.getTime()) {
      return { valid: false, reason: 'expired', until: entry.until };
    }
  }
  return { valid: true, until: entry.until || null };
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
  res.status(200).json({ ok: true, until: result.until });
};
