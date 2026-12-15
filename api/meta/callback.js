// GET /api/meta/callback?code&state — tukar code jadi token di server,
// lalu kembali ke APK lewat deep link farvisagent://meta-callback.
// Token mentah tidak pernah tampil di halaman ini.
const L = require('./_lib');

function page(res, title, msg, deepLink) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  const btn = deepLink ? `<p><a href="${deepLink}" style="display:inline-block;background:#1877f2;color:#fff;padding:14px 28px;border-radius:999px;text-decoration:none;font-weight:700">Kembali ke Farvis Agent</a></p>
  <script>setTimeout(function(){location.href=${JSON.stringify(deepLink)}},600)</script>` : '';
  res.status(200).send(`<!doctype html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} — Farvis Agent</title></head>
<body style="font-family:system-ui,sans-serif;text-align:center;padding:48px 24px;color:#1c1e21">
<h2>${title}</h2><p style="color:#555">${msg}</p>${btn}</body></html>`);
}
function deep(params) {
  return 'farvisagent://meta-callback?' + new URLSearchParams(params).toString();
}

async function facebookSession(code, service, mode) {
  const p = new URLSearchParams({ client_id: L.appId(), client_secret: L.appSecret(),
    redirect_uri: L.REDIRECT_URI, code });
  const short = await L.graph('/oauth/access_token?' + p.toString(), '');
  const p2 = new URLSearchParams({ grant_type: 'fb_exchange_token', client_id: L.appId(),
    client_secret: L.appSecret(), fb_exchange_token: short.access_token });
  const long = await L.graph('/oauth/access_token?' + p2.toString(), '').catch(() => short);
  const userToken = long.access_token;
  const me = await L.graph('/me?fields=id,name', userToken);
  let pages = [];
  try {
    const d = await L.graph('/me/accounts?fields=id,name,access_token,instagram_business_account{id,username,name}&limit=25', userToken);
    pages = (d.data || []).map((pg) => ({ id: pg.id, name: pg.name, token: pg.access_token,
      ig: pg.instagram_business_account ? { id: pg.instagram_business_account.id,
        username: pg.instagram_business_account.username || '', name: pg.instagram_business_account.name || '' } : null }));
  } catch (e) { /* izin Page belum diberikan */ }
  return { service, mode, userId: me.id, name: me.name || 'Meta', userToken, pages,
    expiresAt: long.expires_in ? Date.now() + long.expires_in * 1000 : null, at: Date.now() };
}

async function threadsSession(code, mode) {
  const form = new URLSearchParams({ client_id: L.threadsId(), client_secret: L.threadsSecret(),
    grant_type: 'authorization_code', redirect_uri: L.REDIRECT_URI, code });
  const r = await fetch('https://graph.threads.net/oauth/access_token', { method: 'POST', body: form });
  const short = await r.json().catch(() => ({}));
  if (!r.ok || !short.access_token) throw new Error('Token Threads ditolak Meta.');
  const p = new URLSearchParams({ grant_type: 'th_exchange_token', client_secret: L.threadsSecret(),
    access_token: short.access_token });
  const lr = await fetch('https://graph.threads.net/access_token?' + p.toString());
  const long = await lr.json().catch(() => ({}));
  const token = long.access_token || short.access_token;
  const me = await L.graph('https://graph.threads.net/v1.0/me?fields=id,username,name', token);
  return { service: 'threads', mode, userId: me.id, name: me.username ? '@' + me.username : (me.name || 'Threads'),
    userToken: token, pages: [], expiresAt: long.expires_in ? Date.now() + long.expires_in * 1000 : null, at: Date.now() };
}

module.exports = async (req, res) => {
  const q = req.query || {};
  if (q.error) {
    return page(res, 'Izin dibatalkan', 'Kamu membatalkan izin Meta. Farvis Agent belum terhubung.',
      deep({ error: 'cancel' }));
  }
  const st = L.verifyState(q.state);
  if (!st || !q.code) {
    return page(res, 'Tautan kedaluwarsa', 'Tautan izin Meta sudah kedaluwarsa. Buka Farvis Agent lalu ketuk Hubungkan lagi.',
      deep({ error: 'expired' }));
  }
  try {
    const sessionObj = st.service === 'threads'
      ? await threadsSession(String(q.code), st.mode)
      : await facebookSession(String(q.code), st.service, st.mode);
    const session = await L.saveSession(sessionObj);
    return page(res, 'Terhubung ✓',
      `${L.SERVICES[st.service].label} terhubung sebagai ${sessionObj.name}. Kembali ke Farvis Agent…`,
      deep({ session, service: st.service, name: sessionObj.name }));
  } catch (e) {
    return page(res, 'Belum bisa terhubung',
      'Meta menolak proses izin: ' + String(e.message || e).slice(0, 200),
      deep({ error: 'failed', service: st.service }));
  }
};
