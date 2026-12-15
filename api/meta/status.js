// GET /api/meta/status — cek kesiapan server (tanpa membocorkan secret).
const L = require('./_lib');
module.exports = (req, res) => {
  L.cors(res);
  const services = {};
  for (const s of Object.keys(L.SERVICES)) services[s] = L.configured(s);
  res.status(200).json({ ok: true, services, redirectUri: L.REDIRECT_URI,
    serverStore: !!(process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL) });
};
