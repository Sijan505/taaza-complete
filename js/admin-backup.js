// ============================================================
// Admin → System → Backup & Storage
//  - Usage meter: how full the Supabase database is (needs the
//    taaza_db_usage() function from supabase-usage.sql).
//  - Download backup: every row of every taaza_* table, as one JSON file.
//  - Restore backup: writes a backup file into this database or into a
//    new Supabase project (URL + anon key), to move off a full one.
// ============================================================
(function () {
  'use strict';

  // Restore order matters: reservations go in before QR orders, so the
  // room-order trigger can link each order to its stay.
  var TABLES = [
    'taaza_sync', 'taaza_meta', 'taaza_reservations', 'taaza_orders',
    'taaza_qr_orders', 'taaza_daily_sales', 'taaza_tables'
  ];
  var KV = { taaza_sync: true, taaza_meta: true };
  var PAGE = 1000;
  var CHUNK = 200;
  var LIMIT_KEY = 'taaza_db_limit_mb';
  var LAST_BACKUP_KEY = 'taaza_last_backup_at';
  var DEFAULT_LIMIT_MB = 500; // Supabase free plan
  var WARN_PCT = 80;
  var FULL_PCT = 95;

  function $(id) { return document.getElementById(id); }
  function pk(t) { return KV[t] ? 'key' : 'id'; }

  function client() {
    return window._taazaDB && window._taazaDB.client;
  }

  function limitMb() {
    var v = parseFloat(localStorage.getItem(LIMIT_KEY));
    return v > 0 ? v : DEFAULT_LIMIT_MB;
  }

  function fmtBytes(b) {
    if (b >= 1024 * 1024 * 1024) return (b / 1024 / 1024 / 1024).toFixed(2) + ' GB';
    if (b >= 1024 * 1024) return (b / 1024 / 1024).toFixed(1) + ' MB';
    if (b >= 1024) return Math.round(b / 1024) + ' KB';
    return b + ' B';
  }

  function fmtPct(p) {
    return (p < 10 ? p.toFixed(1) : Math.round(p)) + '%';
  }

  function escHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function setBadge(show) {
    var b = $('adminNotifBackup');
    if (b) b.style.display = show ? '' : 'none';
  }

  function lastBackupText() {
    var t = localStorage.getItem(LAST_BACKUP_KEY);
    return t ? 'Last backup from this device: ' + new Date(t).toLocaleString() : 'No backup downloaded from this device yet.';
  }

  // ---------- usage meter ----------
  var _lastUsage = null;

  function renderUsage(u) {
    var limitBytes = limitMb() * 1024 * 1024;
    var used = Number(u.db_bytes) || 0;
    var pct = Math.min(100, used / limitBytes * 100);
    var left = Math.max(0, 100 - pct);

    var fill = $('bkMeterFill');
    if (fill) {
      fill.style.width = pct.toFixed(1) + '%';
      fill.className = 'bk-meter-fill' + (pct >= FULL_PCT ? ' full' : pct >= WARN_PCT ? ' warn' : '');
    }
    if ($('bkUsedPct')) $('bkUsedPct').textContent = fmtPct(pct);
    if ($('bkLeftPct')) $('bkLeftPct').textContent = fmtPct(left);
    if ($('bkUsageSub')) {
      $('bkUsageSub').textContent = fmtBytes(used) + ' of ' + fmtBytes(limitBytes) +
        ' used · ' + fmtBytes(Math.max(0, limitBytes - used)) + ' free · checked ' +
        new Date(u.checked_at || Date.now()).toLocaleTimeString();
    }

    var alertEl = $('bkAlert');
    if (alertEl) {
      if (pct >= FULL_PCT) {
        alertEl.style.display = '';
        alertEl.style.background = 'var(--danger-bg)';
        alertEl.style.color = 'var(--danger)';
        alertEl.textContent = 'The database is almost full. Download a backup now and move to a new database (steps below). When it is full, new orders and bills can stop saving.';
      } else if (pct >= WARN_PCT) {
        alertEl.style.display = '';
        alertEl.style.background = '#fffbeb';
        alertEl.style.color = '#b45309';
        alertEl.textContent = 'The database is over ' + WARN_PCT + '% full. Download a backup and plan the move to a new database soon.';
      } else {
        alertEl.style.display = 'none';
      }
    }
    setBadge(pct >= WARN_PCT);

    var tbl = $('bkTables');
    if (tbl) {
      var rows = (u.tables || []).map(function (t) {
        return '<div class="bk-tbl-row"><span>' + escHtml(t.name) + '</span><span style="color:#64748b">' +
          Number(t.rows).toLocaleString() + ' rows · ' + fmtBytes(Number(t.bytes) || 0) + '</span></div>';
      });
      tbl.innerHTML = rows.join('') +
        '<div style="color:#94a3b8;margin-top:6px">The rest of the total is Postgres system data and indexes.</div>';
    }
  }

  function refreshUsage() {
    var lim = $('bkLimitMb');
    if (lim && !lim.value) lim.value = limitMb();
    if ($('bkDownloadStatus') && !$('bkDownloadStatus').dataset.busy && !$('bkDownloadStatus').querySelector('button')) $('bkDownloadStatus').textContent = lastBackupText();

    var db = client();
    if (!db) {
      if ($('bkUsageSub')) $('bkUsageSub').textContent = 'Connecting to the database…';
      return Promise.resolve(null);
    }
    return db.rpc('taaza_db_usage').then(function (res) {
      if (res.error) {
        var missing = /taaza_db_usage|function|schema cache|PGRST202/i.test(res.error.message || '') || res.error.code === 'PGRST202';
        if ($('bkUsageSub')) {
          $('bkUsageSub').textContent = missing
            ? 'Usage meter not set up yet: run supabase-usage.sql once in the Supabase SQL Editor.'
            : 'Could not read usage: ' + res.error.message;
        }
        return null;
      }
      _lastUsage = res.data;
      renderUsage(res.data);
      return res.data;
    }, function (e) {
      if ($('bkUsageSub')) $('bkUsageSub').textContent = 'Could not read usage (offline?).';
      return null;
    });
  }

  function setLimit(v) {
    var n = parseFloat(v);
    if (!(n > 0)) return;
    localStorage.setItem(LIMIT_KEY, String(n));
    if (_lastUsage) renderUsage(_lastUsage);
  }

  // ---------- backup ----------
  function fetchTable(db, table) {
    var all = [];
    function page(from) {
      return db.from(table).select('*').order(pk(table), { ascending: true })
        .range(from, from + PAGE - 1).then(function (res) {
          if (res.error) throw new Error(table + ': ' + res.error.message);
          var rows = res.data || [];
          all = all.concat(rows);
          return rows.length < PAGE ? all : page(from + PAGE);
        });
    }
    return page(0);
  }

  function saveFile(blob, name, createdAt, st) {
    function done(how) {
      localStorage.setItem(LAST_BACKUP_KEY, createdAt);
      var note = document.createElement('div');
      note.style.marginTop = '8px';
      note.style.color = 'var(--success)';
      note.style.fontWeight = '600';
      note.textContent = how + ' ' + name + ' — keep it somewhere private (it has guest details).';
      st.appendChild(note);
    }
    var file = null;
    try { file = new File([blob], name, { type: 'application/json' }); } catch (e) {}
    var touch = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    if (touch && file && navigator.canShare && navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file], title: 'Taaza backup' }).then(function () {
        done('Shared');
      }, function (e) {
        if (e && e.name === 'AbortError') return;   // closed the share sheet
        linkDownload();
      });
      return;
    }
    linkDownload();
    function linkDownload() {
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 60000);
      done('Saved to Downloads as');
    }
  }

  function download() {
    var db = client();
    var btn = $('bkDownloadBtn');
    var st = $('bkDownloadStatus');
    if (!db) { alert('Not connected to the database yet. Try again in a moment.'); return; }
    btn.disabled = true;
    st.dataset.busy = '1';

    var out = {
      app: 'taaza-backup',
      version: 1,
      created_at: new Date().toISOString(),
      source: (window.TAAZA_SUPABASE_CONFIG || {}).url || '',
      tables: {}
    };
    var counts = [];
    var chain = Promise.resolve();
    TABLES.forEach(function (t) {
      chain = chain.then(function () {
        st.textContent = 'Reading ' + t + '…';
        return fetchTable(db, t).then(function (rows) {
          out.tables[t] = rows;
          counts.push(t.replace('taaza_', '') + ' ' + rows.length);
        });
      });
    });

    chain.then(function () {
      var blob = new Blob([JSON.stringify(out)], { type: 'application/json' });
      var stamp = out.created_at.slice(0, 16).replace(/[:T]/g, '-');
      var name = 'taaza-backup-' + stamp + '.json';
      // Reading takes a few seconds, so the tap that started it has
      // expired: phones and installed apps then silently block an
      // automatic download. Offer a fresh button to tap instead.
      st.innerHTML = '';
      var msg = document.createElement('div');
      msg.textContent = 'Backup ready (' + fmtBytes(blob.size) + '): ' + counts.join(', ') + ' rows. Tap below to save it.';
      var save = document.createElement('button');
      save.className = 'bk-btn bk-btn-primary';
      save.style.marginTop = '10px';
      save.textContent = '💾 Save backup file';
      save.onclick = function () { saveFile(blob, name, out.created_at, st); };
      st.appendChild(msg);
      st.appendChild(save);
      if (typeof window.auditLog === 'function') window.auditLog('CREATE', 'settings', 'Downloaded database backup');
    }).catch(function (e) {
      st.textContent = 'Backup failed: ' + (e && e.message || e) + '. Nothing was saved; try again.';
    }).then(function () {
      btn.disabled = false;
      delete st.dataset.busy;
    });
  }

  // ---------- restore ----------
  function readFile(file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(r.result); };
      r.onerror = function () { reject(new Error('Could not read the file.')); };
      r.readAsText(file);
    });
  }

  function cleanRow(table, row) {
    var key = pk(table);
    var out = { data: row.data, updated_at: row.updated_at || new Date().toISOString() };
    out[key] = row[key];
    return out;
  }

  function upsertRows(db, table, rows, report) {
    var key = pk(table);
    var i = 0;
    var ok = 0;
    var failed = [];
    function rowByRow(chunk) {
      return chunk.reduce(function (p, r) {
        return p.then(function () {
          return db.from(table).upsert(r, { onConflict: key }).then(function (res) {
            if (res.error) failed.push(r[key] + ': ' + res.error.message);
            else ok++;
          });
        });
      }, Promise.resolve());
    }
    function next() {
      if (i >= rows.length) return Promise.resolve({ ok: ok, failed: failed });
      var chunk = rows.slice(i, i + CHUNK);
      i += CHUNK;
      report(table + ': ' + Math.min(i, rows.length) + ' / ' + rows.length);
      return db.from(table).upsert(chunk, { onConflict: key }).then(function (res) {
        if (!res.error) { ok += chunk.length; return; }
        // One bad row (e.g. a room clash refused by the booking guard)
        // fails the whole chunk: retry one at a time to save the rest.
        return rowByRow(chunk);
      }).then(next);
    }
    return next();
  }

  function restore() {
    var fileEl = $('bkFile');
    var st = $('bkRestoreStatus');
    var btn = $('bkRestoreBtn');
    var url = ($('bkTargetUrl').value || '').trim();
    var keyVal = ($('bkTargetKey').value || '').trim();

    if (!fileEl.files || !fileEl.files[0]) { alert('Choose a backup file first.'); return; }
    if (url && !keyVal) { alert('Paste the anon / publishable key of the new project too.'); return; }

    var db;
    if (url) {
      if (!/^https:\/\/\S+$/.test(url)) {
        alert('The project URL should look like https://xxxx.supabase.co'); return;
      }
      try { db = window.supabase.createClient(url.replace(/\/$/, ''), keyVal); }
      catch (e) { alert('Could not connect: ' + e.message); return; }
    } else {
      db = client();
      if (!db) { alert('Not connected to the database yet. Try again in a moment.'); return; }
    }

    btn.disabled = true;
    st.textContent = 'Reading the backup file…';

    readFile(fileEl.files[0]).then(function (text) {
      var bk;
      try { bk = JSON.parse(text); } catch (e) { throw new Error('This is not a valid backup file.'); }
      if (!bk || bk.app !== 'taaza-backup' || !bk.tables) throw new Error('This is not a Taaza backup file.');

      var total = 0;
      TABLES.forEach(function (t) { total += (bk.tables[t] || []).length; });
      var where = url ? 'the NEW database at ' + url : 'the CURRENT database';
      var msg = 'Restore ' + total.toLocaleString() + ' rows from the backup of ' +
        new Date(bk.created_at).toLocaleString() + ' into ' + where + '?\n\n' +
        'Rows with the same id are replaced by the backup copy. Rows not in the backup are left as they are.';
      if (!confirm(msg)) { st.textContent = 'Restore cancelled.'; return; }

      var lines = [];
      var chain = Promise.resolve();
      TABLES.forEach(function (t) {
        var rows = (bk.tables[t] || []).filter(function (r) { return r && r[pk(t)] != null && r.data != null; })
          .map(function (r) { return cleanRow(t, r); });
        chain = chain.then(function () {
          if (!rows.length) { lines.push(t + ': nothing to restore'); return; }
          return upsertRows(db, t, rows, function (s) { st.textContent = lines.concat(s).join('\n'); })
            .then(function (r) {
              var line = t + ': ' + r.ok + ' restored';
              if (r.failed.length) line += ', ' + r.failed.length + ' failed (' + r.failed.slice(0, 3).join('; ') + (r.failed.length > 3 ? '; …' : '') + ')';
              lines.push(line);
              st.textContent = lines.join('\n');
            });
        });
      });
      return chain.then(function () {
        lines.push(url
          ? '\nDone. Now put this URL and key into js/supabase-config.js and deploy, so every device uses the new database.'
          : '\nDone.');
        st.textContent = lines.join('\n');
        if (typeof window.auditLog === 'function') window.auditLog('UPDATE', 'settings', 'Restored database backup into ' + (url || 'current database'));
      });
    }).catch(function (e) {
      st.textContent = 'Restore stopped: ' + (e && e.message || e);
    }).then(function () {
      btn.disabled = false;
    });
  }

  window.taazaBackup = { refreshUsage: refreshUsage, download: download, restore: restore, setLimit: setLimit };

  // Quiet check once the admin is connected: light the sidebar badge when
  // the database passes WARN_PCT, so it's noticed without opening the tab.
  var tries = 0;
  (function waitForClient() {
    if (client()) { refreshUsage(); return; }
    if (++tries < 60) setTimeout(waitForClient, 2000);
  }());
}());
