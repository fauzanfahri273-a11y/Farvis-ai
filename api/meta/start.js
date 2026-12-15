// POST /api/meta/start {service, mode} — mulai OAuth Meta resmi.
// Balasan: {ok, configured, authUrl} atau {ok:false, configured:false,
// missing:[env...]} bila secret server belum diisi Bos di Vercel.
const L = require('./_lib');

module.exports = async (req, res) => {
  L.cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  const body = req.method === 'POST' ? await L.readBody(req) : (req.query || {});
  const service = String(body.service || 'facebook');
  const mode = body.mode === 'write' ? 'write' : 'read';
  if (!L.SERVICES[service]) return res.status(400).json({ ok: false, error: 'Layanan Meta tidak dikenal.' });
  if (!L.configured(service)) {
    return res.status(200).json({ ok: false, configured: false, missing: L.missingEnv(service),
      error: 'Konektor Meta menunggu pengaturan server. Bos perlu mengisi env var di Vercel dulu.' });
  }
  const state = L.signState(service, mode);
  const scopes = L.SERVICES[service][mode].join(',');
  let authUrl;
  if (service === 'threads') {
    const p = new URLSearchParams({ client_id: L.threadsId(), redirect_uri: L.REDIRECT_URI,
      scope: scopes, response_type: 'code', state });
    authUrl = 'https://threads.net/oauth/authorize?' + p.toString();
  } else {
    const p = new URLSearchParams({ client_id: L.appId(), redirect_uri: L.REDIRECT_URI,
      scope: scopes, response_type: 'code', state });
    authUrl = 'https://www.facebook.com/v21.0/dialog/oauth?' + p.toString();
  }
  return res.status(200).json({ ok: true, configured: true, authUrl, redirectUri: L.REDIRECT_URI });
};
