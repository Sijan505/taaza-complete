// ============================================================
// Copy every Taaza table from one Supabase project to another, then
// check that both hold exactly the same rows.
//
//   node tools/migrate-db.mjs copy   [--since ISO] [--prune]   old -> new (upsert;
//        --prune also deletes rows gone from old: only before switching)
//   node tools/migrate-db.mjs verify                 compare old vs new
//
// Env: OLD_URL OLD_KEY NEW_URL NEW_KEY (project URL + anon/publishable
// key). OLD_* default to js/supabase-config.js's current values.
// Reads from OLD only; never writes or deletes there.
//
// Before a first copy into a fresh project, turn the tables' triggers
// off in its SQL Editor so rows land exactly as they are (the room-order
// trigger would otherwise add links, the booking guard could refuse old
// stays):  alter table <t> disable trigger user;  ... enable afterwards.
// ============================================================
import { readFileSync } from 'node:fs';

const TABLES = ['taaza_sync', 'taaza_meta', 'taaza_reservations', 'taaza_orders',
  'taaza_qr_orders', 'taaza_daily_sales', 'taaza_tables'];
const KV = new Set(['taaza_sync', 'taaza_meta']);
const pk = t => (KV.has(t) ? 'key' : 'id');
const PAGE = 1000;
const CHUNK = 500;

function currentConfig() {
  const src = readFileSync(new URL('../js/supabase-config.js', import.meta.url), 'utf8');
  return { url: src.match(/url:\s*"([^"]+)"/)[1], key: src.match(/anonKey:\s*"([^"]+)"/)[1] };
}
const cur = currentConfig();
const OLD = { url: process.env.OLD_URL || cur.url, key: process.env.OLD_KEY || cur.key };
const NEW = { url: process.env.NEW_URL, key: process.env.NEW_KEY };

async function api(db, path, init = {}) {
  const res = await fetch(db.url.replace(/\/$/, '') + '/rest/v1/' + path, {
    ...init,
    headers: { apikey: db.key, Authorization: 'Bearer ' + db.key, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${init.method || 'GET'} ${path.split('?')[0]} -> ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

async function readAll(db, t, since) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    let q = `${t}?select=*&order=${pk(t)}.asc&offset=${from}&limit=${PAGE}`;
    if (since) q += `&updated_at=gte.${encodeURIComponent(since)}`;
    const page = await api(db, q);
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

// Same JSON regardless of key order.
function canon(v) {
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  return JSON.stringify(v);
}

async function copy(since, prune) {
  if (!NEW.url || !NEW.key) throw new Error('Set NEW_URL and NEW_KEY.');
  if (NEW.url.replace(/\/$/, '') === OLD.url.replace(/\/$/, '')) throw new Error('NEW_URL is the old database.');
  const startedAt = new Date().toISOString();
  for (const t of TABLES) {
    const rows = (await readAll(OLD, t, since)).map(r => ({ [pk(t)]: r[pk(t)], data: r.data, updated_at: r.updated_at }));
    let ok = 0;
    const failed = [];
    for (let i = 0; i < rows.length; i += CHUNK) {
      const chunk = rows.slice(i, i + CHUNK);
      const post = body => api(NEW, `${t}?on_conflict=${pk(t)}`, {
        method: 'POST', body: JSON.stringify(body),
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      });
      try { await post(chunk); ok += chunk.length; }
      catch {
        for (const r of chunk) {
          try { await post([r]); ok++; } catch (e) { failed.push(`${r[pk(t)]}: ${e.message}`); }
        }
      }
    }
    console.log(`${t.padEnd(20)} ${String(ok).padStart(6)} copied${failed.length ? `, ${failed.length} FAILED` : ''}`);
    failed.slice(0, 10).forEach(f => console.log('   ! ' + f));
    if (prune) {
      // Rows deleted in OLD since the last copy (e.g. a table cleared after
      // payment). Only safe BEFORE the site switches to NEW.
      const oldIds = new Set((await readAll(OLD, t)).map(r => r[pk(t)]));
      const gone = (await readAll(NEW, t)).map(r => r[pk(t)]).filter(id => !oldIds.has(id));
      for (const id of gone) {
        await api(NEW, `${t}?${pk(t)}=eq.${encodeURIComponent(id)}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
      }
      if (gone.length) console.log(`   removed ${gone.length} deleted in old: ${gone.slice(0, 10).join(', ')}`);
    }
  }
  console.log(`\nCopy started at ${startedAt} (use as --since for a catch-up copy).`);
}

async function verify() {
  if (!NEW.url || !NEW.key) throw new Error('Set NEW_URL and NEW_KEY.');
  let allSame = true;
  for (const t of TABLES) {
    const [a, b] = await Promise.all([readAll(OLD, t), readAll(NEW, t)]);
    const mb = new Map(b.map(r => [r[pk(t)], canon(r.data)]));
    const ma = new Map(a.map(r => [r[pk(t)], canon(r.data)]));
    const missing = a.filter(r => !mb.has(r[pk(t)])).map(r => r[pk(t)]);
    const extra = b.filter(r => !ma.has(r[pk(t)])).map(r => r[pk(t)]);
    const differ = a.filter(r => mb.has(r[pk(t)]) && mb.get(r[pk(t)]) !== ma.get(r[pk(t)])).map(r => r[pk(t)]);
    const same = !missing.length && !extra.length && !differ.length;
    if (!same) allSame = false;
    console.log(`${t.padEnd(20)} old ${String(a.length).padStart(6)}  new ${String(b.length).padStart(6)}  ` +
      (same ? 'IDENTICAL' : `missing ${missing.length}, extra ${extra.length}, different ${differ.length}`));
    if (!same) {
      if (missing.length) console.log('   missing: ' + missing.slice(0, 10).join(', '));
      if (extra.length) console.log('   extra:   ' + extra.slice(0, 10).join(', '));
      if (differ.length) console.log('   differ:  ' + differ.slice(0, 10).join(', '));
    }
    if (t === 'taaza_sync') {
      // Name each whole-array key so ledger, stock, staff... are checked one by one.
      for (const r of a) {
        const n = Array.isArray(r.data) ? r.data.length : Object.keys(r.data || {}).length;
        console.log(`   ${r.key.padEnd(28)} ${String(n).padStart(5)} items  ${mb.get(r.key) === canon(r.data) ? 'same' : 'DIFFERENT'}`);
      }
    }
  }
  console.log(allSame ? '\nALL TABLES IDENTICAL' : '\nDIFFERENCES FOUND');
  process.exitCode = allSame ? 0 : 2;
}

const [cmd, ...rest] = process.argv.slice(2);
const sinceIdx = rest.indexOf('--since');
const since = sinceIdx >= 0 ? rest[sinceIdx + 1] : null;
if (cmd === 'copy') await copy(since, rest.includes('--prune'));
else if (cmd === 'verify') await verify();
else if (cmd === 'read') {  // dry run: read the old database only
  for (const t of TABLES) console.log(t.padEnd(20), (await readAll(OLD, t)).length);
} else console.log('usage: node tools/migrate-db.mjs copy [--since ISO] | verify | read');
