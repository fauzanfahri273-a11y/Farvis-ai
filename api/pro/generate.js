// POST /api/pro/generate — jalankan AI (Gemini / Kie GPT-6.2 Sol) pakai kunci server.
// Env vars: GEMINI_API_KEY, KIE_API_KEY, GROQ_API_KEY, PRO_CODES (format sama seperti verify.js).
// YupiAI (Bos 16 Des 2026): DeepSeek V4.1 Flash 1214, Qwen3.7 Flash,
// Claude Sonnet 5.5, GPT-6.2 Sol — satu key per model di env
// YUPI_DEEPSEEK_API_KEY / YUPI_QWEN_API_KEY / YUPI_CLAUDE_API_KEY /
// YUPI_GPT_API_KEY, gateway OpenAI-compatible. Engine berbayar:
// wajib Pro/developer. GPT memakai key Yupi dulu bila ada.
// Groq (Bos 16 Des 2026): CADANGAN TERSEMBUNYI di belakang Farvis AI.
// Bukan mode yang terlihat pengguna. Hanya dipakai bila bantuan
// Gemini Flash Lite kena kuota habis/429 (atau worker otak Farvis
// meminta engine 'groq' dengan fallback:true saat Gemini cooldown),
// Teks memakai model Groq teks; gambar memakai model vision Groq
// qwen/qwen3.8-27b dengan key yang sama (rantai Bos 16 Des 2026:
// AI analisis gambar -> Farvis memeriksa/menentukan -> Groq teks
// membantu bila perlu). Mode Gemini pilihan
// pengguna (3.8 Flash) TIDAK dialihkan ke Groq.
// Request (dari frontend):
//   {code, plan, engine, kind, model, instructions, userText, isRevise, image}
//   - plan 'pro' wajib kode valid & belum kedaluwarsa (dicek ulang di tiap panggilan,
//     jadi kode yang kedaluwarsa di tengah masa Premium langsung berhenti bisa dipakai);
//     plan 'free' diterima dengan code '' (kuota gratis ditegakkan sisi browser).
//   - engine 'gemini' -> Gemini API (model dari field model);
//     engine 'kie' -> GPT-6.2 Sol GPT-6.2 Sol (model gpt-6-2-sol).
// Response: 200 {ok:true, text:"..."}.
//   kind 'generate': text = SATU file HTML lengkap. kind 'chat': text = jawaban teks biasa.
// Error provider: 502/500 {ok:false, error:"..."}.
// Kunci TIDAK PERNAH dikembalikan ke browser.

// Audit keamanan 16 Des 2026: perbandingan kode Pro constant-time,
// rate limit per IP (best-effort per instance serverless), dan engine
// berbayar (GPT-6.2 Sol) wajib Pro/developer walau plan dikirim 'free'
// — sebelumnya siapa pun bisa memanggil API langsung dan menguras
// kredit/kuota tanpa membuka APK.
const crypto = require('crypto');
function safeEqual(a, b) {
  const ba = Buffer.from(String(a)), bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}
const _rl = new Map();
function clientIp(req) {
  return String((req.headers && (req.headers['x-forwarded-for'] || req.headers['x-real-ip'])) || 'unknown')
    .split(',')[0].trim() || 'unknown';
}
function rateLimited(req, bucket, maxPerMin) {
  const ip = clientIp(req);
  const key = bucket + ':' + ip;
  const now = Date.now();
  let e = _rl.get(key);
  if (!e || now - e.start > 60000) { e = { start: now, n: 0 }; _rl.set(key, e); }
  e.n += 1;
  if (_rl.size > 5000) _rl.clear();
  return e.n > maxPerMin;
}

// Batas chat tes website (Bos 16 Des 2026): pengunjung website hanya
// boleh mengirim WEB_DAILY_LIMIT pesan gratis per hari (per IP, hari
// Asia/Jakarta) supaya kuota Gemini gratis tidak habis oleh chat tes.
// Hanya permintaan dari origin website yang dibatasi; APK tidak kena.
// Penghitung persisten di otak Farvis (Cloudflare Durable Object),
// cadangan lokal per instance bila otak tidak terjangkau.
const WEB_ORIGINS = ['https://fauzanfahri273-a11y.github.io', 'https://farvis-agent.pages.dev'];
const WEB_DAILY_LIMIT = 3;
const _webDay = new Map();
function webDayKey(req) {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
  return 'farvis:webchat:' + day + ':' + clientIp(req);
}
async function webChatCall(pathName, req) {
  const ipHash = crypto.createHash('sha256').update(clientIp(req)).digest('hex');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 2500);
  try {
    const r = await fetch('https://farvis-ai.cacing-io-fahri.workers.dev' + pathName, {
      method: 'POST', signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json',
        ...(process.env.FARVIS_INTERNAL_SECRET
          ? { 'x-farvis-internal': process.env.FARVIS_INTERNAL_SECRET } : {}) },
      body: JSON.stringify({ ipHash, limit: WEB_DAILY_LIMIT }),
    });
    const d = await r.json().catch(() => null);
    return r.ok && d && d.ok ? d : null;
  } catch (e) { return null; } finally { clearTimeout(timer); }
}
// Klaim satu jatah chat tes. Penghitung persisten di otak Farvis
// (Cloudflare); bila tidak terjangkau, penghitung lokal per instance
// jadi cadangan supaya batas tetap jalan sebisanya.
async function webChatClaim(req) {
  const d = await webChatCall('/web-chat/claim', req);
  if (d) return { allowed: d.allowed !== false, used: d.used || 0, remaining: d.remaining || 0 };
  const key = webDayKey(req);
  const used = _webDay.get(key) || 0;
  if (used >= WEB_DAILY_LIMIT) return { allowed: false, used, remaining: 0 };
  _webDay.set(key, used + 1);
  if (_webDay.size > 5000) _webDay.clear();
  return { allowed: true, used: used + 1, remaining: WEB_DAILY_LIMIT - used - 1 };
}
async function webChatRelease(req) {
  const key = webDayKey(req);
  _webDay.set(key, Math.max(0, (_webDay.get(key) || 0) - 1));
  await webChatCall('/web-chat/release', req).catch(() => null);
}
function webChatInfo(used) {
  return { limit: WEB_DAILY_LIMIT, used, remaining: Math.max(0, WEB_DAILY_LIMIT - used) };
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

async function callGeminiOnce(apiKey, model, instructions, userText, image) {
  const allowed = ['gemini-3.5-flash-lite', 'gemini-3.8-flash'];
  const m = allowed.includes(model) ? model : 'gemini-3.5-flash-lite';
  const parts = [{ text: instructions + '\n\n' + userText }];
  if (image && image.data) {
    parts.push({ inlineData: { mimeType: image.mimeType || 'image/png', data: image.data } });
  }
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + m +
    ':generateContent?key=' + encodeURIComponent(apiKey);
  // Gemini 3.8 Flash kadang menggantung >90 detik / membalas 503
  // saat ramai (terbukti live 16 Des 2026 sore, sesudah reset kuota).
  // Tanpa batas waktu, pengguna menunggu tanpa jawaban. Batasi 25
  // detik per percobaan supaya bisa dicoba ulang / dialihkan.
  const ctrl = new AbortController();
  const timeoutMs = m === 'gemini-3.8-flash' ? (image ? 20000 : 10000) : 25000;
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let r;
  try {
    r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts }] }),
      signal: ctrl.signal,
    });
  } catch (e) {
    const err = new Error('Gemini tidak membalas (timeout).');
    err.status = 503;
    err.transient = true;
    throw err;
  } finally {
    clearTimeout(timer);
  }
  const data = await r.json().catch(() => null);
  if (!r.ok) {
    const msg = (data && data.error && data.error.message) || ('Gemini membalas error (' + r.status + ')');
    const err = new Error(msg);
    err.status = r.status;
    err.transient = [500, 502, 503, 504].includes(r.status);
    throw err;
  }
  const text = (data && data.candidates || [])
    .flatMap((c) => (c.content && c.content.parts) || [])
    .map((p) => p.text || '')
    .join('');
  if (!text) {
    const err = new Error('Gemini tidak mengembalikan jawaban.');
    err.status = 503;
    err.transient = true;
    throw err;
  }
  return text;
}

/* Panggil Gemini dengan coba-ulang untuk gangguan sesaat (503 /
   timeout), bukan untuk kuota habis (429 tidak dicoba ulang supaya
   tidak membakar kuota). */
async function callGemini(apiKey, model, instructions, userText, image) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    const started = Date.now();
    try {
      return await callGeminiOnce(apiKey, model, instructions, userText, image);
    } catch (e) {
      lastErr = e;
      // Timeout (menggantung 15 detik) jangan dicoba ulang: langsung
      // alihkan supaya pengguna tidak menunggu semenit. Coba ulang
      // hanya gangguan yang membalas cepat (mis. 503 sesaat).
      if (!e.transient || attempt === 1 || Date.now() - started > 8000) throw e;
      await new Promise((res) => setTimeout(res, 1200));
    }
  }
  throw lastErr;
}

/* Ekstrak teks jawaban dari respons Kie — tahan terhadap beberapa bentuk:
   output_text, output[].content[].text (string atau array), amplop Kie
   {code,msg,data}, choices (gaya Chat Completions), dan {response:{...}}. */
function extractKieText(data) {
  if (!data) return '';
  if (data.data && typeof data.data === 'object') {
    const inner = extractKieText(data.data);
    if (inner) return inner;
  }
  if (typeof data.output_text === 'string' && data.output_text.trim()) return data.output_text;
  if (typeof data.text === 'string' && data.text.trim()) return data.text;
  if (Array.isArray(data.output)) {
    let out = '';
    data.output.forEach((o) => {
      if (!o) return;
      if (typeof o.content === 'string') { out += o.content; return; }
      if (Array.isArray(o.content)) {
        o.content.forEach((c) => { if (c && typeof c.text === 'string') out += c.text; });
      } else if (typeof o.text === 'string') out += o.text;
    });
    if (out.trim()) return out;
  }
  if (Array.isArray(data.choices)) {
    const ch = data.choices[0];
    if (ch && ch.message && typeof ch.message.content === 'string' && ch.message.content.trim()) return ch.message.content;
    if (ch && typeof ch.text === 'string' && ch.text.trim()) return ch.text;
    if (ch && ch.delta && typeof ch.delta.content === 'string' && ch.delta.content.trim()) return ch.delta.content;
  }
  if (data.response && typeof data.response === 'object') {
    const inner = extractKieText(data.response);
    if (inner) return inner;
  }
  return '';
}

async function callKie(apiKey, instructions, userText, image) {
  /* Bentuk permintaan disamakan PERSIS dengan jalur langsung di browser yang
     sudah terbukti jalan: tanpa header Accept (Kie menolaknya dengan 406),
     instructions sebagai field terpisah, input sebagai array pesan. */
  const content = [{ type: 'input_text', text: userText }];
  if (image && image.data) {
    content.push({ type: 'input_image', image_url: 'data:' + (image.mimeType || 'image/png') + ';base64,' + image.data });
  }
  const r = await fetch('https://api.kie.ai/codex/v1/responses', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + apiKey,
    },
    body: JSON.stringify({
      model: 'gpt-6-2-sol',
      instructions,
      input: [{ role: 'user', content }],
      reasoning: { effort: 'low' },
      stream: true,
    }),
  });
  const contentType = (r.headers && r.headers.get && r.headers.get('content-type')) || '';
  if (!r.ok) {
    const data = await r.json().catch(() => null);
    const raw = data && (data.error || data.message || data.msg);
    const msg = (typeof raw === 'string' ? raw : raw ? JSON.stringify(raw) : null) ||
      ('GPT-6.2 Sol membalas error (' + r.status + ')');
    const err = new Error(msg);
    err.status = r.status;
    throw err;
  }
  if (contentType.indexOf('text/event-stream') !== -1 && r.body && r.body.getReader) {
    const reader = r.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let fullText = '';
    let finalResponse = null;
    let streamError = null;
    const handleData = (payload) => {
      if (!payload || payload === '[DONE]') return;
      let ev = null;
      try { ev = JSON.parse(payload); } catch (e) { return; }
      if (!ev) return;
      if (ev.type === 'response.output_text.delta' && typeof ev.delta === 'string') fullText += ev.delta;
      else if (ev.type === 'response.output_text.done' && typeof ev.text === 'string' && !fullText) fullText = ev.text;
      else if (ev.type === 'response.completed' && ev.response) finalResponse = ev.response;
      else if (ev.type === 'response.failed') {
        const fe = ev.response && ev.response.error;
        streamError = new Error('GPT-6.2 Sol gagal menyelesaikan permintaan' + (fe && fe.message ? ': ' + String(fe.message).slice(0, 180) : '.'));
      } else if (ev.type === 'error') {
        streamError = new Error('GPT-6.2 Sol membalas error saat streaming' + (ev.message ? ': ' + String(ev.message).slice(0, 180) : '.'));
      } else if (Array.isArray(ev.choices)) {
        const ch = ev.choices[0] && ev.choices[0].delta && ev.choices[0].delta.content;
        if (typeof ch === 'string' && ch) fullText += ch;
      }
    };
    const handleBlock = (block) => {
      block.split('\n').forEach((line) => {
        const ln = line.trim();
        if (ln.indexOf('data:') === 0) handleData(ln.slice(5).trim());
      });
    };
    for (;;) {
      const res = await reader.read();
      if (res.done) { buffer += decoder.decode(); break; }
      buffer += decoder.decode(res.value, { stream: true }).replace(/\r\n/g, '\n');
      let idx = buffer.indexOf('\n\n');
      while (idx !== -1) {
        handleBlock(buffer.slice(0, idx));
        buffer = buffer.slice(idx + 2);
        idx = buffer.indexOf('\n\n');
      }
    }
    if (buffer.trim()) handleBlock(buffer);
    if (streamError) throw streamError;
    if (fullText) return fullText;
    if (finalResponse) {
      const t = extractKieText(finalResponse);
      if (t) return t;
    }
    throw new Error('GPT-6.2 Sol tidak mengembalikan jawaban.');
  }
  /* Bukan SSE (JSON biasa): ekstrak dengan parser yang sama. */
  const data = await r.json().catch(() => null);
  const t = extractKieText(data);
  if (t) return t;
  const code = data && typeof data.code !== 'undefined' ? data.code : null;
  const msg = data && (data.msg || data.message);
  if (code !== null && code !== 200) {
    throw new Error(typeof msg === 'string' && msg ? msg : ('GPT-6.2 Sol membalas error (' + code + ')'));
  }
  if (data && data.status && data.status !== 'completed') {
    throw new Error('GPT-6.2 Sol belum selesai menjawab (status: ' + String(data.status) + ') — coba lagi sebentar lagi.');
  }
  throw new Error('GPT-6.2 Sol tidak mengembalikan jawaban.');
}

// Penghitung pemakaian server (v8.20, khusus terlihat developer):
// tiap permintaan yang benar-benar dikirim ke Gemini dicatat ke
// server otak Farvis, dipisah Flash Lite dan 3.8 Flash, reset
// mengikuti hari kuota Google (tengah malam Pacific, ~15.00 WIB).
// v8.21 (Bos): kalau Google membalas kuota habis/429 untuk model itu,
// model ditandai penuh (500/500 atau 20/20) sampai reset, supaya
// penghitung tidak menampilkan angka kecil yang menyesatkan padahal
// di Google sudah full. Batas 500/20 tetap perkiraan.
async function recordUsage(payload) {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1500);
    await fetch('https://farvis-ai.cacing-io-fahri.workers.dev/gemini-usage/record', {
      method: 'POST', signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json',
        ...(process.env.FARVIS_INTERNAL_SECRET
          ? { 'x-farvis-internal': process.env.FARVIS_INTERNAL_SECRET } : {}) },
      body: JSON.stringify(payload),
    }).catch(() => null);
    clearTimeout(timer);
  } catch (e) { /* penghitung gagal tidak boleh menggagalkan jawaban */ }
}
const recordGeminiUsage = (model, exhausted) =>
  recordUsage(exhausted ? { model, exhausted: true } : { model });
// Penghitung Groq khusus developer (Bos): pemakaian hari ini dari
// batas sekitar 100 permintaan/hari model utama gratis; 429 dari
// Groq menandai penuh sampai reset. Pengguna biasa tidak lihat angka.
// 429 Groq dibedakan: batas per-menit (TPM/RPM, sementara) TIDAK
// boleh ditandai kuota harian penuh; hanya batas per-hari (RPD/TPD)
// yang menandai penuh sampai reset. 429 tak dikenal = sementara.
function groqRateKind(msg) {
  const m = String(msg || '');
  if (/per day|requests per day|tokens per day|\bRPD\b|\bTPD\b|daily/i.test(m)) return 'daily';
  return 'minute';
}
function groqRetryAfterSec(msg, headers) {
  const h = headers && headers.get ? Number(headers.get('retry-after')) : NaN;
  if (Number.isFinite(h) && h > 0) return Math.min(3600, Math.ceil(h));
  const m = String(msg || '').match(/try again in\s+(?:(\d+)m)?\s*([\d.]+)s/i);
  if (m) return Math.min(3600, Math.max(1, Math.ceil((Number(m[1]||0)*60) + Number(m[2]||0))));
  return 60;
}
const recordGroqUsage = (state) =>
  recordUsage({ provider: 'groq', ...(state || {}) });
const recordGroqVisionUsage = (state) =>
  recordUsage({ provider: 'groq-vision', ...(state || {}) });

const GROQ_MODEL = 'openai/gpt-oss-120b';
const GROQ_VISION_MODEL = 'qwen/qwen3.8-27b';
async function callGroq(apiKey, instructions, userText, image) {
  const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + apiKey,
    },
    body: JSON.stringify({
      model: image && image.data ? GROQ_VISION_MODEL : GROQ_MODEL,
      messages: [
        // Vision Groq: batas token/menit gratis kecil dan tiap
        // gambar dihitung 2.048 token, jadi instruksi dipadatkan
        // agar satu panggilan tidak langsung kena 429.
        { role: 'system', content: image && image.data
          ? instructions.slice(0, 3500) + '\nBaca gambar sangat teliti termasuk tanda minus kecil, pangkat, akar, dan semua pilihan. Jawab pertama, lalu langkah singkat. Jangan sebut nama model/sumber.'
          : instructions },
        { role: 'user', content: image && image.data ? [
          { type: 'text', text: userText },
          { type: 'image_url', image_url: { url: 'data:' + (image.mimeType || 'image/png') + ';base64,' + image.data } },
        ] : userText },
      ],
      temperature: image && image.data ? 0.7 : 0.2,
      reasoning_effort: 'low',
      max_completion_tokens: 3000,
    }),
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) {
    const raw = data && data.error && (data.error.message || data.error);
    const msg = (typeof raw === 'string' ? raw : null) ||
      ('Groq membalas error (' + r.status + ')');
    const err = new Error(msg);
    err.status = r.status;
    if (r.status === 429) {
      err.rateKind = groqRateKind(msg);
      err.retryAfterSec = groqRetryAfterSec(msg, r.headers);
    }
    throw err;
  }
  const ch = data && Array.isArray(data.choices) ? data.choices[0] : null;
  const text = ch && ch.message && typeof ch.message.content === 'string'
    ? ch.message.content.trim() : '';
  if (!text) throw new Error('Groq tidak mengembalikan jawaban.');
  return text;
}
// Satu percobaan Groq + pencatatan penghitung developer.
// Mengembalikan teks, atau melempar error berstatus (429 = penuh).
async function tryGroq(instructions, userText, image) {
  const record = image && image.data ? recordGroqVisionUsage : recordGroqUsage;
  const key = process.env.GROQ_API_KEY;
  if (!key) {
    const err = new Error('Kunci API server belum diisi, hubungi developer.');
    err.status = 500;
    throw err;
  }
  let recorded = false;
  try {
    return await callGroq(key, instructions, userText, image);
  } catch (e) {
    if (e && (e.status === 429 || /rate limit|quota|too many requests/i.test(String(e.message || '')))) {
      recorded = true;
      const kind = e.rateKind || groqRateKind(e.message);
      if (kind === 'daily') await record({ exhausted: true, rateKind: 'daily' });
      else await record({ temporary: true, rateKind: 'minute', retryAfterSec: e.retryAfterSec || groqRetryAfterSec(e.message) });
      e.rateKind = kind;
    }
    throw e;
  } finally {
    if (!recorded) await record({});
  }
}


const YUPI_MODELS = {
  'yupi-deepseek': { env: 'YUPI_DEEPSEEK_API_KEY', model: 'deepseek/deepseek-v4.1-flash-1214', label: 'DeepSeek' },
  'yupi-qwen': { env: 'YUPI_QWEN_API_KEY', model: 'qwen/qwen3.7-flash', label: 'Qwen' },
  'yupi-claude': { env: 'YUPI_CLAUDE_API_KEY', model: 'anthropic/claude-sonnet-5.5', label: 'Claude' },
  'yupi-gpt': { env: 'YUPI_GPT_API_KEY', model: 'openai/gpt-6.2-sol', label: 'GPT-6.2 Sol' },
};
async function callYupiOnce(apiKey, model, label, instructions, userText, image, maxTokens, timeoutMs) {
  // Batas waktu per percobaan (Qwen panel Bos 17 Des 2026): tanpa
  // batas, gateway yang lambat/menggantung membuat panel melewati
  // batas tunggunya dan menampilkan "Server Farvis belum menjawab"
  // padahal server masih menunggu. Abort supaya bisa coba ulang
  // dalam anggaran waktu total, bukan menggantung tanpa akhir.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 22000);
  let r;
  try {
    r = await fetch('https://gateway.yupi.ai.id/v1/chat/completions', {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + apiKey },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: instructions },
          { role: 'user', content: image && image.data ? [
            { type: 'text', text: userText },
            { type: 'image_url', image_url: { url: 'data:' + (image.mimeType || 'image/png') + ';base64,' + image.data } },
          ] : userText },
        ],
        temperature: 0.2,
        // Panel mengirim maxTokens lebih kecil (jawaban panel ringkas)
        // supaya model tidak menulis 3000 token sampai timeout.
        max_tokens: Math.max(256, Math.min(3000, Number(maxTokens) || 3000)),
      }),
    });
  } catch (e) {
    if (e && (e.name === 'AbortError' || /abort/i.test(String(e.message || '')))) {
      const err = new Error(label + ' tidak membalas (timeout).');
      err.status = 504;
      err.transient = true;
      throw err;
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
  const data = await r.json().catch(() => null);
  if (!r.ok) {
    const raw = data && data.error && (data.error.message || data.error);
    const err = new Error((typeof raw === 'string' ? raw : null) || (label + ' membalas error (' + r.status + ')'));
    err.status = r.status;
    throw err;
  }
  const ch = data && Array.isArray(data.choices) ? data.choices[0] : null;
  let text = ch && ch.message ? ch.message.content : '';
  if (Array.isArray(text)) text = text.map((c) => (c && c.text) || '').join('');
  text = String(text || '').trim();
  if (!text) throw new Error(label + ' tidak mengembalikan jawaban.');
  return text;
}
// Gateway kadang membalas 429/5xx sesaat (Qwen Bos 16 Des 2026:
// "Kuota server habis" lalu "Server AI sedang sibuk" padahal kredit
// masih banyak). Coba ulang dengan jeda sebelum menyerah, tapi dalam
// anggaran total +-45 detik: 4 percobaan tanpa batas waktu membuat
// panel timeout duluan (Qwen panel 17 Des 2026) dan Bos mengira
// server tidak menjawab, padahal percobaan masih berjalan.
async function callYupi(apiKey, model, label, instructions, userText, image, maxTokens) {
  let lastErr;
  const deadline = Date.now() + 45000;
  for (let attempt = 0; attempt < 3; attempt++) {
    const remaining = deadline - Date.now();
    if (remaining < 4000) break;
    try {
      return await callYupiOnce(apiKey, model, label, instructions, userText, image,
        maxTokens, Math.min(22000, remaining));
    } catch (e) {
      lastErr = e;
      const st = e && e.status;
      const transient = (e && e.transient) || st === 429 || st === 500 || st === 502 || st === 503 || st === 504 ||
        /tidak mengembalikan jawaban/i.test(String((e && e.message) || ''));
      if (!transient || attempt === 2) throw e;
      await new Promise((resolve) => setTimeout(resolve, 700 * (attempt + 1)));
    }
  }
  throw lastErr || new Error(label + ' tidak membalas (timeout).');
}
async function tryYupi(engine, instructions, userText, image, maxTokens) {
  const cfg = YUPI_MODELS[engine];
  const key = process.env[cfg.env];
  if (!key) {
    const err = new Error('Kunci API server belum diisi, hubungi developer.');
    err.status = 500;
    throw err;
  }
  return callYupi(key, cfg.model, cfg.label, instructions, userText, image, maxTokens);
}

module.exports = async (req, res) => {
  // CORS: chat versi tes di website (GitHub Pages) memanggil server ini
  // dari browser; tanpa header ini browser memblokir respons (16 Des 2026).
  const origin = String((req.headers && req.headers.origin) || '');
  if (WEB_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Vary', 'Origin');
  }
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'Method tidak diizinkan' });
    return;
  }
  if (rateLimited(req, 'generate', 180)) {
    res.status(429).json({ ok: false, error: 'Sedang ramai, tunggu sebentar lalu coba lagi.', rateKind: 'minute', retryAfterSec: 60 });
    return;
  }
  const body = await readBody(req, 10 * 1024 * 1024);
  const engine = String(body.engine || '');
  const plan = String(body.plan || 'free');
  // Engine berbayar wajib Pro/developer, apa pun plan yang dikirim
  // klien. Plan 'free' + engine 'kie' dari pemanggil langsung ditolak.
  if (plan === 'pro' || engine === 'kie' || YUPI_MODELS[engine]) {
    const result = checkCode(body.code);
    // Akun developer Farvis Agent: idToken Google diverifikasi ke Google,
    // email harus email developer dan audience harus web client FARVIS AI.
    let devOk = false;
    if (!result.valid && body.devToken) {
      try {
        const tr = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(String(body.devToken)));
        const info = await tr.json().catch(() => null);
        devOk = !!(tr.ok && info &&
          info.aud === '884120806452-qbns0r8r49d1450iqvveuj3g68v67t9c.apps.googleusercontent.com' &&
          (info.iss === 'accounts.google.com' || info.iss === 'https://accounts.google.com') &&
          String(info.email || '').toLowerCase() === 'fauzanfahri273@gmail.com' &&
          (info.email_verified === true || info.email_verified === 'true') &&
          Number(info.exp || 0) * 1000 > Date.now());
      } catch (e) { devOk = false; }
    }
    if (!result.valid && !devOk) {
      res.status(401).json({
        ok: false,
        error: result.reason === 'expired' ? 'Kode akses sudah kedaluwarsa' : 'Kode akses tidak valid',
      });
      return;
    }
  }
  // Semua AI adalah Farvis (Bos 16 Des 2026): saat ditanya identitas,
  // jawab sebagai Farvis, bukan nama model aslinya.
  const identity = 'IDENTITAS: Kamu adalah Farvis, asisten AI Farvis Agent. '
    + 'Kalau ditanya siapa kamu, nama kamu, atau model apa yang dipakai, jawab bahwa kamu Farvis. '
    + 'Jangan pernah mengaku sebagai model atau perusahaan lain (misalnya Gemini, GPT, Claude, DeepSeek, Qwen, Groq, Google, OpenAI, Anthropic). '
    + 'You are Farvis, the Farvis Agent assistant. If asked who you are or what model you are, answer that you are Farvis; never claim to be another model or company.\n';
  const instructions = identity + String(body.instructions || '').slice(0, 40000);
  const userText = String(body.userText || '').slice(0, 40000);
  if (body.image && (!/^image\/(png|jpeg|jpg|webp|gif)$/.test(String(body.image.mimeType || '')) ||
      typeof body.image.data !== 'string' || body.image.data.length > 8000000)) {
    res.status(400).json({ ok: false, error: 'Gambar tidak valid.' });
    return;
  }
  if (!instructions && !userText) {
    res.status(400).json({ ok: false, error: 'Perintah kosong.' });
    return;
  }
  // Chat tes website (gratis, dari origin website) dibatasi per hari;
  // APK dan model Pro tidak kena batas ini.
  const isWebFreeChat = WEB_ORIGINS.includes(origin) && engine === 'gemini' && plan !== 'pro';
  let webClaim = null;
  if (isWebFreeChat) {
    webClaim = await webChatClaim(req);
    if (!webClaim.allowed) {
      res.status(429).json({
        ok: false,
        error: 'Batas chat gratis di website sudah habis. Unduh aplikasi Farvis Agent untuk melanjutkan.',
        webChat: webChatInfo(webClaim.used),
      });
      return;
    }
  }
  try {
    let text;
    let fallback = null;
    if (engine === 'groq') {
      // Cadangan tersembunyi: hanya worker otak Farvis yang boleh
      // memanggilnya (fallback:true), bukan mode pengguna. Gambar
      // diarahkan ke model vision Groq, teks ke model teks Groq.
      if (body.fallback !== true) {
        res.status(400).json({ ok: false, error: 'Engine tidak dikenal.' });
        return;
      }
      text = await tryGroq(instructions, userText, body.image || null);
      fallback = body.image && body.image.data ? 'groq-vision' : 'groq';
    } else if (YUPI_MODELS[engine]) {
      text = await tryYupi(engine, instructions, userText, body.image || null, body.maxTokens);
    } else if (engine === 'kie') {
      // GPT-6.2 Sol: key Yupi Bos dulu (kredit jalur lama habis);
      // jalur lama hanya cadangan bila key Yupi belum ada/gagal.
      if (process.env.YUPI_GPT_API_KEY) {
        try {
          text = await tryYupi('yupi-gpt', instructions, userText, body.image || null, body.maxTokens);
        } catch (e) {
          if (!process.env.KIE_API_KEY) throw e;
          text = await callKie(process.env.KIE_API_KEY, instructions, userText, body.image || null);
        }
      } else {
        const key = process.env.KIE_API_KEY;
        if (!key) {
          res.status(500).json({ ok: false, error: 'Kunci API server belum diisi, hubungi developer.' });
          return;
        }
        text = await callKie(key, instructions, userText, body.image || null);
      }
    } else if (engine === 'gemini') {
      const key = process.env.GEMINI_API_KEY;
      if (!key) {
        res.status(500).json({ ok: false, error: 'Kunci API server belum diisi, hubungi developer.' });
        return;
      }
      const geminiModel = ['gemini-3.5-flash-lite', 'gemini-3.8-flash'].includes(body.model)
        ? body.model : 'gemini-3.5-flash-lite';
      let quotaExhausted = false;
      try {
        text = await callGemini(key, geminiModel, instructions, userText, body.image || null);
      } catch (e) {
        const isQuota = e && (e.status === 429 || /quota|resource_exhausted|too many requests/i.test(String(e.message || '')));
        if (isQuota) quotaExhausted = true;
        if (isQuota) await recordGeminiUsage(geminiModel, true);
        // Mode Gemini pilihan pengguna = 3.8 Flash. Model itu kadang
        // 503/menggantung saat ramai walau kuota sudah reset
        // (terbukti 16 Des 2026 sore). Supaya Gemini tetap bisa
        // dipakai, alihkan ke Gemini Flash Lite (keluarga Gemini
        // yang sama, kuota terpisah) dan tandai fallback-nya jujur.
        if (geminiModel === 'gemini-3.8-flash' && (isQuota || e.transient)) {
          text = await callGemini(key, 'gemini-3.5-flash-lite', instructions, userText, body.image || null);
          fallback = 'gemini-flash-lite';
          await recordGeminiUsage('gemini-3.5-flash-lite');
        } else if (isQuota && geminiModel === 'gemini-3.5-flash-lite' && process.env.GROQ_API_KEY) {
          // Rantai Bos: OCR lokal Farvis + AI analisis gambar
          // (Gemini Flash Lite, atau vision Groq bila Gemini habis)
          // -> Farvis memeriksa/menentukan -> Groq teks membantu
          // bila perlu. Setelah reset, Flash Lite lagi karena
          // Gemini dicoba duluan.
          text = await tryGroq(instructions, userText, body.image || null);
          fallback = body.image && body.image.data ? 'groq-vision' : 'groq';
        } else {
          throw e;
        }
      } finally {
        if (!quotaExhausted && !fallback) await recordGeminiUsage(geminiModel);
      }
    } else {
      res.status(400).json({ ok: false, error: 'Engine tidak dikenal.' });
      return;
    }
    const out = fallback ? { ok: true, text, fallback } : { ok: true, text };
    if (isWebFreeChat && webClaim) out.webChat = webChatInfo(webClaim.used);
    res.status(200).json(out);
  } catch (e) {
    // Jawaban gagal: jatah chat tes pengunjung dikembalikan.
    if (isWebFreeChat && webClaim && webClaim.allowed) await webChatRelease(req);
    const status = e && e.status;
    let msg = (e && e.message) || 'AI server gagal.';
    /* Privasi: nama penyedia 'Kie' tidak boleh bocor ke pengguna — sebut
       modelnya saja (GPT-6.2 Sol). Bersihkan dari pesan apa pun, termasuk
       pesan asli dari penyedia. */
    msg = String(msg).replace(/Kie\.ai/gi, 'GPT-6.2 Sol').replace(/\bKie\b/g, 'GPT-6.2 Sol');
    // Groq cadangan tersembunyi: namanya tidak boleh bocor ke pengguna.
    msg = msg.replace(/\bGroq\b/gi, 'Farvis AI');
    msg = msg.replace(/YupiAI|\bYupi\b/gi, 'Farvis');
    if (status === 401 || status === 403) msg = 'Kunci API server bermasalah, hubungi developer.';
    else if (status === 429 && e.rateKind === 'minute') msg = 'Sedang ramai, tunggu sebentar lalu coba lagi.';
    else if (status === 429 && YUPI_MODELS[engine]) msg = 'Server AI sedang sibuk. Coba lagi sebentar lagi ya.';
    else if (status === 429) msg = 'Kuota server habis. Coba lagi nanti ya.';
    else if (status === 503 || status === 502 || status === 504) msg = 'Server AI sedang sibuk, coba lagi sebentar lagi.';
    else if (/insufficient|balance isn.t enough|top up/i.test(msg)) msg = 'Kuota server habis. Coba lagi nanti ya.';
    res.status(502).json({ ok: false, error: msg, rateKind: e.rateKind || undefined, retryAfterSec: e.retryAfterSec || undefined });
  }
};
// Model berbayar + gambar bisa butuh >10 detik; anggaran percobaan
// di atas +-45 detik, jadi fungsi server diberi ruang 60 detik.
module.exports.config = { maxDuration: 60 };
