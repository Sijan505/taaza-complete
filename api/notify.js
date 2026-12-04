/* POST /api/notify  { orderId, exclude? }
 *
 * Sends a push notification about a new order to every staff/manager
 * phone that turned on alerts in the staff app (/staff).
 *
 * The message is built from the order as stored in Supabase, never
 * from the request body, so callers cannot push arbitrary text. Only
 * orders placed in the last 10 minutes are announced, so an old order
 * id cannot be replayed to spam phones.
 *
 * Env vars (Vercel → Project → Settings → Environment Variables):
 *   VAPID_PRIVATE_KEY   required (matches TAAZA_VAPID_PUBLIC_KEY in js/staff-config.js)
 */
const webpush = require('web-push');

const SUPABASE_URL = 'https://xjgarkitgwdyxzwewqyy.supabase.co';
const SUPABASE_KEY = 'sb_publishable_25K-OxMYUIA1rJ3eispsgQ_X61rTd9S'; // public anon key, same as js/supabase-config.js
const VAPID_PUBLIC = 'BAjrEUgE62Dtb-pS7Ep_QRN8mustV13WysA-6gVFWmS2RY6QxXacREbTfJuMA212GDSemPUPk75rmzmPlRTSxV4';
const MAX_AGE_MS = 10 * 60 * 1000;

function sb(path, init) {
  return fetch(SUPABASE_URL + '/rest/v1/' + path, Object.assign({}, init, {
    headers: Object.assign({ apikey: SUPABASE_KEY, 'Content-Type': 'application/json' }, (init && init.headers) || {})
  }));
}

async function loadOrder(id) {
  /* The phone's write and this request race each other; give the row a
     few seconds to land. */
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await sb('taaza_qr_orders?select=data&id=eq.' + encodeURIComponent(id));
    if (r.ok) {
      const rows = await r.json();
      if (rows.length) return rows[0].data;
    }
    await new Promise(function (ok) { setTimeout(ok, 1200); });
  }
  return null;
}

function buildMessage(o) {
  const isRoom = o.type === 'room' || (o.roomNum && !o.tableNum);
  const where = isRoom ? 'Room ' + o.roomNum : 'Table ' + o.tableNum;
  const who = o.source === 'staff' && o.placedBy ? o.placedBy
            : o.source === 'admin' ? 'Admin'
            : 'Guest QR';
  const items = (o.items || []).map(function (i) { return i.qty + '× ' + i.name; }).join(', ');
  return {
    title: '🔔 ' + where + ' — new order',
    body: (items || 'New order') + '\nRs. ' + (o.total || 0) + ' · by ' + who + (o.note ? '\n📝 ' + o.note : ''),
    tag: 'taaza-order-' + o.id,
    url: '/staff#live'
  };
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') { res.status(405).json({ error: 'POST only' }); return; }
  if (!process.env.VAPID_PRIVATE_KEY) { res.status(500).json({ error: 'VAPID_PRIVATE_KEY not set' }); return; }

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const orderId = String(body.orderId || '');
  const exclude = String(body.exclude || '');
  if (!/^QR-[RT]\d+-\d+$/.test(orderId)) { res.status(400).json({ error: 'bad orderId' }); return; }

  const order = await loadOrder(orderId);
  if (!order) { res.status(404).json({ error: 'order not found' }); return; }
  const age = Date.now() - new Date(order.orderedAt || 0).getTime();
  if (!(age >= -60000 && age < MAX_AGE_MS)) { res.status(200).json({ sent: 0, skipped: 'old order' }); return; }

  const subsRes = await sb('taaza_meta?select=key,data&key=like.push:*');
  const subs = subsRes.ok ? await subsRes.json() : [];

  webpush.setVapidDetails('https://www.taazaresort.com', VAPID_PUBLIC, process.env.VAPID_PRIVATE_KEY);
  const payload = JSON.stringify(buildMessage(order));

  let sent = 0;
  await Promise.all(subs.map(async function (row) {
    const s = row.data || {};
    if (!s.endpoint || s.endpoint === exclude) return;
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, payload, { TTL: 600, urgency: 'high' });
      sent++;
    } catch (err) {
      /* Phone uninstalled the app or revoked permission: forget it. */
      if (err && (err.statusCode === 404 || err.statusCode === 410)) {
        await sb('taaza_meta?key=eq.' + encodeURIComponent(row.key), { method: 'DELETE' }).catch(function () {});
      }
    }
  }));

  res.status(200).json({ sent: sent });
};
