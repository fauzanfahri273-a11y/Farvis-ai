// POST /api/pro/generate — jalankan AI (Gemini / Kie GPT-6.2 Sol) pakai kunci server.
// Env vars: GEMINI_API_KEY, KIE_API_KEY, PRO_CODES (format sama seperti verify.js).
// Request (dari frontend):
//   {code, plan, engine, kind, model, instructions, userText, isRevise, image}
//   - plan 'pro' wajib kode valid & belum kedaluwarsa (dicek ulang di tiap panggilan,
//     jadi kode yang kedaluwarsa di tengah masa Premium langsung berhenti bisa dipakai);
//     plan 'free' diterima dengan code '' (kuota gratis ditegakkan sisi browser).
//   - engine 'gemini' -> Gemini API (model dari field model);
//     engine 'kie' -> Kie.ai GPT-6.2 Sol (model gpt-6-2-sol).
// Response: 200 {ok:true, text:"..."}.
//   kind 'generate': text = SATU file HTML lengkap. kind 'chat': text = jawaban teks biasa.
// Error provider: 502/500 {ok:false, error:"..."}.
// Kunci TIDAK PERNAH dikembalikan ke browser.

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

async function readBody(req, limit) {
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
      if (data.length > limit) { try { req.destroy(); } catch (e) {} resolve({}); }
    });
    req.on('end', () => {
      try { resolve(JSON.parse(data || '{}')); } catch (e) { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

async function callGemini(apiKey, model, instructions, userText, image) {
  const allowed = ['gemini-3.5-flash-lite', 'gemini-3.8-flash'];
  const m = allowed.includes(model) ? model : 'gemini-3.5-flash-lite';
  const parts = [{ text: instructions + '\n\n' + userText }];
  if (image && image.data) {
    parts.push({ inlineData: { mimeType: image.mimeType || 'image/png', data: image.data } });
  }
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + m +
    ':generateContent?key=' + encodeURIComponent(apiKey);
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ contents: [{ parts }] }),
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) {
    const msg = (data && data.error && data.error.message) || ('Gemini membalas error (' + r.status + ')');
    const err = new Error(msg);
    err.status = r.status;
    throw err;
  }
  const text = (data && data.candidates || [])
    .flatMap((c) => (c.content && c.content.parts) || [])
    .map((p) => p.text || '')
    .join('');
  if (!text) throw new Error('Gemini tidak mengembalikan jawaban.');
  return text;
}

async function callKie(apiKey, instructions, userText, image) {
  const prompt = instructions + '\n\n' + userText;
  let input = prompt;
  if (image && image.data) {
    input = [{
      role: 'user',
      content: [
        { type: 'input_text', text: prompt },
        { type: 'input_image', image_url: 'data:' + (image.mimeType || 'image/png') + ';base64,' + image.data },
      ],
    }];
  }
  const r = await fetch('https://api.kie.ai/codex/v1/responses', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + apiKey,
    },
    body: JSON.stringify({ model: 'gpt-6-2-sol', input, reasoning: { effort: 'low' }, stream: false }),
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) {
    const raw = data && (data.error || data.message);
    const msg = (typeof raw === 'string' ? raw : raw ? JSON.stringify(raw) : null) ||
      ('Kie.ai membalas error (' + r.status + ')');
    const err = new Error(msg);
    err.status = r.status;
    throw err;
  }
  if (data && typeof data.output_text === 'string' && data.output_text) return data.output_text;
  if (data && Array.isArray(data.output)) {
    const text = data.output
      .flatMap((o) => o.content || [])
      .map((c) => c.text || '')
      .join('');
    if (text) return text;
  }
  if (data && typeof data.text === 'string' && data.text) return data.text;
  throw new Error('Kie.ai tidak mengembalikan jawaban.');
}

module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'Method tidak diizinkan' });
    return;
  }
  const body = await readBody(req, 10 * 1024 * 1024);
  const plan = String(body.plan || 'free');
  if (plan === 'pro') {
    const result = checkCode(body.code);
    if (!result.valid) {
      res.status(401).json({
        ok: false,
        error: result.reason === 'expired' ? 'Kode akses sudah kedaluwarsa' : 'Kode akses tidak valid',
      });
      return;
    }
  }
  const engine = String(body.engine || '');
  const instructions = String(body.instructions || '');
  const userText = String(body.userText || '');
  if (!instructions && !userText) {
    res.status(400).json({ ok: false, error: 'Perintah kosong.' });
    return;
  }
  try {
    let text;
    if (engine === 'kie') {
      const key = process.env.KIE_API_KEY;
      if (!key) {
        res.status(500).json({ ok: false, error: 'Kunci API server belum diisi, hubungi developer.' });
        return;
      }
      text = await callKie(key, instructions, userText, body.image || null);
    } else if (engine === 'gemini') {
      const key = process.env.GEMINI_API_KEY;
      if (!key) {
        res.status(500).json({ ok: false, error: 'Kunci API server belum diisi, hubungi developer.' });
        return;
      }
      text = await callGemini(key, body.model, instructions, userText, body.image || null);
    } else {
      res.status(400).json({ ok: false, error: 'Engine tidak dikenal.' });
      return;
    }
    res.status(200).json({ ok: true, text });
  } catch (e) {
    const status = e && e.status;
    let msg = (e && e.message) || 'AI server gagal.';
    if (status === 401 || status === 403) msg = 'Kunci API server bermasalah, hubungi developer.';
    else if (status === 429) msg = 'Kuota API server habis, coba lagi nanti.';
    else if (status === 503) msg = 'Server AI sedang sibuk, coba lagi sebentar lagi.';
    res.status(502).json({ ok: false, error: msg });
  }
};
