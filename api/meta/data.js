// POST /api/meta/data {session, service, action, text, pageId, recipientId}
// action: read | post_page | send_messenger | post_threads | disconnect
// Token hanya dipakai di server; APK menerima ringkasan data saja.
const L = require('./_lib');

function firstPage(s) { return (s.pages || [])[0] || null; }
function pageById(s, id) { return (s.pages || []).find((p) => p.id === id) || firstPage(s); }

async function readLines(s, service) {
  const lines = ['Terhubung sebagai ' + s.name + '.'];
  if (service === 'threads') {
    const me = await L.graph('https://graph.threads.net/v1.0/me?fields=id,username,name,threads_profile_picture_url', s.userToken);
    lines.push('Threads ' + (me.username ? '@' + me.username : me.name || ''));
    try {
      const d = await L.graph('https://graph.threads.net/v1.0/me/threads?fields=id,text,timestamp,permalink&limit=8', s.userToken);
      (d.data || []).forEach((t) => lines.push((t.text || '(tanpa teks)').slice(0, 200)));
      if (!d.data || !d.data.length) lines.push('Belum ada postingan Threads.');
    } catch (e) { lines.push('Postingan Threads belum bisa dibaca: ' + e.message); }
    return lines;
  }
  const pages = s.pages || [];
  if (!pages.length) {
    lines.push('Belum ada Facebook Page yang diizinkan. Saat menghubungkan, pilih Page kamu di dialog Meta.');
    return lines;
  }
  for (const pg of pages.slice(0, 5)) {
    if (service === 'facebook') {
      lines.push('Page: ' + pg.name);
      try {
        const d = await L.graph('/' + pg.id + '/feed?fields=message,created_time,permalink_url&limit=5', pg.token);
        (d.data || []).forEach((post) => lines.push((post.message || '(postingan tanpa teks)').slice(0, 200)));
        if (!d.data || !d.data.length) lines.push('Belum ada postingan di Page ini.');
      } catch (e) { lines.push('Feed Page belum bisa dibaca: ' + e.message); }
    } else if (service === 'instagram' || service === 'instagram-messages') {
      if (!pg.ig) { lines.push('Page ' + pg.name + ': belum ada Instagram Professional yang tertaut.'); continue; }
      lines.push('Instagram @' + (pg.ig.username || pg.ig.name) + ' (lewat Page ' + pg.name + ')');
      if (service === 'instagram') {
        try {
          const d = await L.graph('/' + pg.ig.id + '/media?fields=caption,media_type,timestamp,permalink&limit=8', pg.token);
          (d.data || []).forEach((m) => lines.push(((m.caption || m.media_type || 'Media') + '').slice(0, 200)));
          if (!d.data || !d.data.length) lines.push('Belum ada media Instagram.');
        } catch (e) { lines.push('Media Instagram belum bisa dibaca: ' + e.message); }
      } else {
        try {
          const d = await L.graph('/' + pg.id + '/conversations?platform=instagram&fields=participants,updated_time,snippet&limit=8', pg.token);
          (d.data || []).forEach((c) => lines.push((c.snippet || 'Percakapan Instagram').slice(0, 200)));
          if (!d.data || !d.data.length) lines.push('Belum ada percakapan Instagram.');
        } catch (e) { lines.push('Pesan Instagram belum bisa dibaca: ' + e.message); }
      }
    } else if (service === 'messenger') {
      lines.push('Messenger Page: ' + pg.name);
      try {
        const d = await L.graph('/' + pg.id + '/conversations?platform=messenger&fields=participants,updated_time,snippet&limit=8', pg.token);
        (d.data || []).forEach((c) => {
          const who = ((c.participants && c.participants.data) || []).map((x) => x.name).filter(Boolean).join(', ');
          lines.push((who ? who + ': ' : '') + (c.snippet || 'Percakapan').slice(0, 200));
        });
        if (!d.data || !d.data.length) lines.push('Belum ada percakapan Messenger.');
      } catch (e) { lines.push('Percakapan Messenger belum bisa dibaca: ' + e.message); }
    }
  }
  return lines;
}

module.exports = async (req, res) => {
  L.cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST saja.' });
  const body = await L.readBody(req);
  const service = String(body.service || '');
  const action = String(body.action || 'read');
  let s;
  try { s = await L.loadSession(body.session); } catch (e) { s = null; }
  if (!s) return res.status(401).json({ ok: false, error: 'Sesi Meta tidak valid. Hubungkan lagi ya.' });
  try {
    if (action === 'disconnect') {
      if (s.service !== 'threads') {
        await L.graph('/me/permissions', s.userToken, { method: 'DELETE' }).catch(() => {});
      }
      await L.deleteSession(body.session);
      return res.status(200).json({ ok: true });
    }
    if (action === 'read') {
      return res.status(200).json({ ok: true, name: s.name, lines: await readLines(s, service || s.service),
        pages: (s.pages || []).map((p) => ({ id: p.id, name: p.name, ig: p.ig ? p.ig.username : null })) });
    }
    if (s.mode !== 'write') return res.status(403).json({ ok: false, error: 'Mode Baca saja aktif. Hubungkan ulang dengan Baca dan tulis untuk mengubah data.' });
    const text = String(body.text || '').trim();
    if (!text) return res.status(400).json({ ok: false, error: 'Teks kosong.' });
    if (action === 'post_page') {
      const pg = pageById(s, body.pageId);
      if (!pg) return res.status(400).json({ ok: false, error: 'Belum ada Facebook Page yang diizinkan.' });
      const d = await L.graph('/' + pg.id + '/feed', pg.token, { method: 'POST', body: { message: text } });
      return res.status(200).json({ ok: true, id: d.id, lines: ['Postingan terkirim ke Page ' + pg.name + '.'] });
    }
    if (action === 'send_messenger') {
      const pg = pageById(s, body.pageId);
      if (!pg) return res.status(400).json({ ok: false, error: 'Belum ada Facebook Page yang diizinkan.' });
      if (!body.recipientId) return res.status(400).json({ ok: false, error: 'Penerima Messenger belum dipilih.' });
      const d = await L.graph('/me/messages', pg.token, { method: 'POST',
        body: { recipient: { id: String(body.recipientId) }, messaging_type: 'RESPONSE', message: { text } } });
      return res.status(200).json({ ok: true, id: d.message_id, lines: ['Pesan Messenger terkirim dari Page ' + pg.name + '.'] });
    }
    if (action === 'post_threads') {
      const c = await L.graph('https://graph.threads.net/v1.0/me/threads', s.userToken,
        { method: 'POST', body: new URLSearchParams({ media_type: 'TEXT', text }) });
      await new Promise((r) => setTimeout(r, 1500));
      const d = await L.graph('https://graph.threads.net/v1.0/me/threads_publish', s.userToken,
        { method: 'POST', body: new URLSearchParams({ creation_id: c.id }) });
      return res.status(200).json({ ok: true, id: d.id, lines: ['Postingan Threads terkirim.'] });
    }
    return res.status(400).json({ ok: false, error: 'Aksi tidak dikenal.' });
  } catch (e) {
    return res.status(502).json({ ok: false, error: 'Meta: ' + String(e.message || e).slice(0, 300) });
  }
};
