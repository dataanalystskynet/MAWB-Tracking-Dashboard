/**
 * ==========================================================================
 *  SKYNET EXPRESS INDIA PVT. LTD.
 *  Flight & MAWB Tracking Dashboard — Google Apps Script backend
 * --------------------------------------------------------------------------
 *  Deploy as: Web app  |  Execute as: Me  |  Who has access: Anyone
 *  (The script itself enforces login + roles. Your Google credentials are
 *   never sent to the browser.)
 *
 *  Endpoints (all POST, body = JSON as text/plain to avoid CORS preflight):
 *    {action:"ping"}
 *    {action:"login",  username, password}
 *    {action:"logout", token}
 *    {action:"data",   token}                       -> all shipment rows
 *    {action:"history",token, mawb}                 -> audit log for one MAWB
 *    {action:"updateStatus", token, row, mawb, oldStatus, newStatus}
 *    {action:"audit",  token, limit}                -> latest audit entries (Admin)
 *    {action:"version"}                             -> tiny change stamp (live updates)
 * ==========================================================================
 */

var CONFIG = {
  SPREADSHEET_ID: '1rWzSKMDgVVw5oTzHWPXJI4Kz6vioGanmeN8BsFfCuyo',
  SHEET_GID: 1591422968,            // the shipment tab (gid=1591422968)
  USERS_SHEET: 'Dashboard_Users',   // created by setup()
  AUDIT_SHEET: 'Status_Audit_Log',  // created by setup()
  PUBLIC_READ: false,               // true = anyone with the dashboard URL can VIEW without login
  SESSION_HOURS: 6,
  ALLOWED_STATUSES: ['DEPARTED', 'ARRIVED', 'DELIVERED', 'PENDING', 'OFF LOAD', 'MANIFEST', 'TRANSIT'],
  MAX_LOGIN_FAILS: 5
};

/* ------------------------------------------------------------------ */
/*  HTTP entry points                                                  */
/* ------------------------------------------------------------------ */
function doGet(e) {
  // GET kept only for a health check in the browser address bar.
  var p = (e && e.parameter) || {};
  if (p.action === 'ping' || !p.action) return json_({ ok: true, service: 'SKYNET MAWB API', time: new Date().toISOString() });
  return json_({ ok: false, error: 'Use POST for API calls.' });
}

function doPost(e) {
  var req = {};
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'Invalid JSON body.' });
  }
  try {
    switch (req.action) {
      case 'ping':         return json_({ ok: true, time: new Date().toISOString(), publicRead: CONFIG.PUBLIC_READ });
      case 'login':        return json_(login_(req));
      case 'logout':       return json_(logout_(req));
      case 'data':         return json_(getData_(req));
      case 'history':      return json_(getHistory_(req));
      case 'updateStatus': return json_(updateStatus_(req));
      case 'audit':        return json_(getAudit_(req));
      case 'version':      return json_(getVersion_());
      default:             return json_({ ok: false, error: 'Unknown action: ' + req.action });
    }
  } catch (err) {
    console.error(err);
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ------------------------------------------------------------------ */
/*  Sheet helpers                                                      */
/* ------------------------------------------------------------------ */
function ss_() { return SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID); }

function dataSheet_() {
  var sheets = ss_().getSheets();
  for (var i = 0; i < sheets.length; i++) if (sheets[i].getSheetId() === CONFIG.SHEET_GID) return sheets[i];
  throw new Error('Sheet with gid ' + CONFIG.SHEET_GID + ' not found.');
}

function norm_(h) { return String(h || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }

/** Finds the header row (first row in the top 15 that contains a MAWB column). */
function headerInfo_(values) {
  for (var r = 0; r < Math.min(15, values.length); r++) {
    var row = values[r];
    var mawbCol = -1, statusCol = -1;
    for (var c = 0; c < row.length; c++) {
      var n = norm_(row[c]);
      if (mawbCol < 0 && n.indexOf('mawb') === 0) mawbCol = c;
      if (statusCol < 0 && n === 'status') statusCol = c;
    }
    if (mawbCol >= 0) {
      return { headerRowIndex: r, headers: row.map(function (h) { return String(h).trim(); }), mawbCol: mawbCol, statusCol: statusCol };
    }
  }
  throw new Error('Header row with "MAWB No." column not found in the first 15 rows.');
}

function cellOut_(v, tz) {
  if (v instanceof Date) {
    if (isNaN(v.getTime())) return '';
    // Send a pure calendar date in the SPREADSHEET's timezone -> no browser timezone shift.
    var hasTime = Utilities.formatDate(v, tz, 'HH:mm') !== '00:00';
    return Utilities.formatDate(v, tz, hasTime ? "yyyy-MM-dd'T'HH:mm" : 'yyyy-MM-dd');
  }
  return v;
}

function rowVersion_(arr) {
  var raw = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, JSON.stringify(arr), Utilities.Charset.UTF_8);
  return raw.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('').slice(0, 12);
}

/* ------------------------------------------------------------------ */
/*  Auth                                                               */
/* ------------------------------------------------------------------ */
function hash_(salt, password) {
  var raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + '|' + password, Utilities.Charset.UTF_8);
  return raw.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

function usersSheet_() {
  var sh = ss_().getSheetByName(CONFIG.USERS_SHEET);
  if (!sh) throw new Error('Users sheet missing. Run setup() once from the Apps Script editor.');
  return sh;
}

function findUser_(username) {
  var values = usersSheet_().getDataRange().getValues();
  for (var r = 1; r < values.length; r++) {
    if (String(values[r][0]).trim().toLowerCase() === String(username).trim().toLowerCase()) {
      return { row: r + 1, username: String(values[r][0]).trim(), name: String(values[r][1] || values[r][0]),
               role: String(values[r][2] || 'Viewer').trim(), hash: String(values[r][3] || ''),
               active: String(values[r][4]).toUpperCase() !== 'NO' };
    }
  }
  return null;
}

function login_(req) {
  var cache = CacheService.getScriptCache();
  var key = 'fail_' + String(req.username || '').toLowerCase();
  var fails = Number(cache.get(key) || 0);
  if (fails >= CONFIG.MAX_LOGIN_FAILS) return { ok: false, error: 'Too many failed attempts. Try again in 15 minutes.' };

  var u = findUser_(req.username || '');
  var good = false;
  if (u && u.active && u.hash.indexOf(':') > 0) {
    var parts = u.hash.split(':');
    good = hash_(parts[0], String(req.password || '')) === parts[1];
  }
  if (!good) {
    cache.put(key, String(fails + 1), 900);
    return { ok: false, error: 'Invalid username or password.' };
  }
  cache.remove(key);
  var token = Utilities.getUuid() + Utilities.getUuid().slice(0, 8);
  var session = { username: u.username, name: u.name, role: normalizeRole_(u.role) };
  cache.put('tok_' + token, JSON.stringify(session), CONFIG.SESSION_HOURS * 3600);
  return { ok: true, token: token, user: session, expiresInHours: CONFIG.SESSION_HOURS };
}

function logout_(req) {
  if (req.token) CacheService.getScriptCache().remove('tok_' + req.token);
  return { ok: true };
}

function normalizeRole_(r) {
  r = String(r || '').toLowerCase();
  if (r === 'admin') return 'Admin';
  if (r === 'manager') return 'Manager';
  return 'Viewer';
}

function session_(req, allowPublic) {
  if (req.token) {
    var s = CacheService.getScriptCache().get('tok_' + req.token);
    if (s) return JSON.parse(s);
  }
  if (allowPublic && CONFIG.PUBLIC_READ) return { username: 'public', name: 'Guest', role: 'Viewer' };
  throw new Error('AUTH_REQUIRED');
}

/* ------------------------------------------------------------------ */
/*  Data                                                               */
/* ------------------------------------------------------------------ */
function getData_(req) {
  var user = session_(req, true);
  var sh = dataSheet_();
  var tz = ss_().getSpreadsheetTimeZone();
  var range = sh.getDataRange();
  var values = range.getValues();
  var shown = range.getDisplayValues();   // used for time-only cells (Departure/Arrival Time)
  var info = headerInfo_(values);
  var rows = [];
  for (var r = info.headerRowIndex + 1; r < values.length; r++) {
    var raw = values[r];
    var empty = raw.every(function (v) { return v === '' || v === null; });
    if (empty) continue;
    var out = raw.map(function (v, c) {
      // Time-only cells come back as 30-Dec-1899 dates; send the text shown in the sheet ("23:23").
      if (v instanceof Date && v.getFullYear() < 1901) return String(shown[r][c] || '').trim();
      return cellOut_(v, tz);
    });
    rows.push({ row: r + 1, ver: rowVersion_(out), cells: out });
  }
  return {
    ok: true,
    user: user,
    sheetName: sh.getName(),
    timezone: tz,
    headers: info.headers,
    headerRow: info.headerRowIndex + 1,
    rows: rows,
    serverTime: new Date().toISOString()
  };
}

/* ------------------------------------------------------------------ */
/*  Live updates                                                       */
/*  Every edit / row change in the spreadsheet bumps LIVE_STAMP.       */
/*  The dashboard polls {action:"version"} every few seconds (tiny     */
/*  response) and re-loads the data only when the stamp changes.       */
/* ------------------------------------------------------------------ */
function getVersion_() {
  var stamp = PropertiesService.getScriptProperties().getProperty('LIVE_STAMP') || '0';
  var shape = '';
  try { var sh = dataSheet_(); shape = sh.getLastRow() + 'x' + sh.getLastColumn(); } catch (e) {}
  // shape also catches rows added by forms / other scripts that do not fire edit triggers
  return { ok: true, v: stamp + ':' + shape, serverTime: new Date().toISOString() };
}
function bumpLive_() {
  PropertiesService.getScriptProperties().setProperty('LIVE_STAMP', String(Date.now()));
}
/** Installable trigger handlers (created by installLiveTriggers). */
function liveOnEdit(e) { bumpLive_(); }
function liveOnChange(e) { bumpLive_(); }
/** Simple trigger as a backup (works without installing anything). */
function onEdit(e) { bumpLive_(); }

/**
 * Run ONCE (also run by setup()). Creates the edit + change triggers that
 * power live updates. Safe to run again — old copies are removed first.
 */
function installLiveTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var f = t.getHandlerFunction();
    if (f === 'liveOnEdit' || f === 'liveOnChange') ScriptApp.deleteTrigger(t);
  });
  var ss = ss_();
  ScriptApp.newTrigger('liveOnEdit').forSpreadsheet(ss).onEdit().create();
  ScriptApp.newTrigger('liveOnChange').forSpreadsheet(ss).onChange().create();
  bumpLive_();
  Logger.log('Live update triggers installed.');
  try { SpreadsheetApp.getActive().toast('Live updates enabled — dashboard will refresh within seconds of any change.', 'SKYNET Dashboard'); } catch (e) {}
}

/* ------------------------------------------------------------------ */
/*  Status update (only the Status cell is written)                   */
/* ------------------------------------------------------------------ */
function updateStatus_(req) {
  var user = session_(req, false);
  if (user.role !== 'Admin' && user.role !== 'Manager') return { ok: false, error: 'Your role (' + user.role + ') cannot update status.' };

  var newStatus = String(req.newStatus || '').trim();
  var allowed = CONFIG.ALLOWED_STATUSES.filter(function (s) { return s.toLowerCase() === newStatus.toLowerCase(); });
  if (!allowed.length) return { ok: false, error: 'Invalid status: ' + newStatus };
  newStatus = allowed[0];
  var mawb = String(req.mawb || '').trim();
  if (!mawb) return { ok: false, error: 'MAWB No. is required.' };

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, error: 'Server busy, please retry.' };
  try {
    var sh = dataSheet_();
    var values = sh.getDataRange().getValues();
    var info = headerInfo_(values);
    if (info.statusCol < 0) return { ok: false, error: 'Status column not found in sheet.' };

    // 1) Validate the row still holds this MAWB (rows may have been inserted/deleted).
    var rowNum = Number(req.row);
    var idx = rowNum - 1;
    if (!(idx > info.headerRowIndex && idx < values.length && sameMawb_(values[idx][info.mawbCol], mawb))) {
      var matches = [];
      for (var r = info.headerRowIndex + 1; r < values.length; r++) if (sameMawb_(values[r][info.mawbCol], mawb)) matches.push(r);
      if (matches.length !== 1) {
        return { ok: false, conflict: true, error: matches.length ? 'MAWB appears in multiple rows; sheet changed. Refresh and retry.' : 'MAWB ' + mawb + ' not found. It may have been deleted. Refresh data.' };
      }
      idx = matches[0];
      rowNum = idx + 1;
    }

    // 2) Conflict check: status must still be what the user saw.
    var current = String(values[idx][info.statusCol] || '').trim();
    var expected = String(req.oldStatus || '').trim();
    if (current.toLowerCase() !== expected.toLowerCase()) {
      return { ok: false, conflict: true, currentStatus: current,
               error: 'Conflict: status was changed to "' + (current || 'blank') + '" by someone else. Refresh data before updating.' };
    }
    if (current.toLowerCase() === newStatus.toLowerCase()) return { ok: true, unchanged: true, row: rowNum, status: newStatus };

    // 3) Write ONLY the status cell.
    sh.getRange(rowNum, info.statusCol + 1).setValue(newStatus);
    SpreadsheetApp.flush();
    bumpLive_();   // script edits do not fire triggers — tell other open dashboards

    var now = new Date();
    audit_([now, user.username, user.name, user.role, rowNum, mawb, current, newStatus, 'OK']);
    var tz = ss_().getSpreadsheetTimeZone();
    var rowVals = sh.getRange(rowNum, 1, 1, values[0].length).getValues()[0].map(function (v) { return cellOut_(v, tz); });
    return { ok: true, row: rowNum, status: newStatus, oldStatus: current, ver: rowVersion_(rowVals),
             updatedBy: user.name, updatedAt: Utilities.formatDate(now, tz, "yyyy-MM-dd'T'HH:mm:ss") };
  } finally {
    lock.releaseLock();
  }
}

function sameMawb_(a, b) { return String(a).replace(/[\s-]/g, '').toLowerCase() === String(b).replace(/[\s-]/g, '').toLowerCase(); }

function auditSheet_() {
  var ss = ss_();
  var sh = ss.getSheetByName(CONFIG.AUDIT_SHEET);
  if (!sh) {
    sh = ss.insertSheet(CONFIG.AUDIT_SHEET);
    sh.appendRow(['Timestamp', 'Username', 'Name', 'Role', 'Sheet Row', 'MAWB No.', 'Old Status', 'New Status', 'Result']);
    sh.setFrozenRows(1);
  }
  return sh;
}

function audit_(rowArr) { auditSheet_().appendRow(rowArr); }

function getHistory_(req) {
  session_(req, true);
  var tz = ss_().getSpreadsheetTimeZone();
  var values = auditSheet_().getDataRange().getValues();
  var out = [];
  for (var r = 1; r < values.length; r++) {
    if (sameMawb_(values[r][5], req.mawb || '')) {
      out.push({ at: values[r][0] instanceof Date ? Utilities.formatDate(values[r][0], tz, "yyyy-MM-dd'T'HH:mm:ss") : String(values[r][0]),
                 by: values[r][2], role: values[r][3], from: values[r][6], to: values[r][7] });
    }
  }
  return { ok: true, history: out };
}

function getAudit_(req) {
  var user = session_(req, false);
  if (user.role !== 'Admin' && user.role !== 'Manager') return { ok: false, error: 'Not allowed.' };
  var tz = ss_().getSpreadsheetTimeZone();
  var values = auditSheet_().getDataRange().getValues();
  var limit = Math.min(Number(req.limit) || 200, 1000);
  var out = [];
  for (var r = values.length - 1; r >= 1 && out.length < limit; r--) {
    out.push({ at: values[r][0] instanceof Date ? Utilities.formatDate(values[r][0], tz, "yyyy-MM-dd'T'HH:mm:ss") : String(values[r][0]),
               by: values[r][2], role: values[r][3], row: values[r][4], mawb: values[r][5], from: values[r][6], to: values[r][7] });
  }
  return { ok: true, audit: out };
}

/* ------------------------------------------------------------------ */
/*  One-time setup & user management (run from the editor / menu)     */
/* ------------------------------------------------------------------ */

/**
 * Run ONCE from the Apps Script editor.
 * Creates the Users sheet (with an "admin" user) and the Audit sheet.
 * Then type a password in column F ("Set New Password") and run hashPasswords().
 */
function setup() {
  var ss = ss_();
  var sh = ss.getSheetByName(CONFIG.USERS_SHEET);
  if (!sh) {
    sh = ss.insertSheet(CONFIG.USERS_SHEET);
    sh.appendRow(['Username', 'Display Name', 'Role (Admin/Manager/Viewer)', 'Password Hash (auto)', 'Active (YES/NO)', 'Set New Password  ← type here, then run hashPasswords()']);
    sh.appendRow(['dataanalyst.skynet@gmail.com', 'Data Analyst (Admin)', 'Admin', '', 'YES', '']);
    sh.setFrozenRows(1);
    sh.getRange('C2:C200').setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['Admin', 'Manager', 'Viewer'], true).build());
    sh.getRange('E2:E200').setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['YES', 'NO'], true).build());
    sh.setColumnWidths(1, 6, 170);
  }
  auditSheet_();
  headerInfo_(dataSheet_().getDataRange().getValues()); // validates the shipment sheet
  installLiveTriggers();
  Logger.log('Setup done. Now type a password in "' + CONFIG.USERS_SHEET + '"!F2 and run hashPasswords().');
}

/** Hashes every password typed in column F and clears the plain text. */
function hashPasswords() {
  var sh = usersSheet_();
  var values = sh.getDataRange().getValues();
  var n = 0;
  for (var r = 1; r < values.length; r++) {
    var pw = String(values[r][5] || '');
    if (pw) {
      if (pw.length < 6) { Logger.log('Row ' + (r + 1) + ': password too short (min 6), skipped.'); continue; }
      var salt = Utilities.getUuid().replace(/-/g, '').slice(0, 16);
      sh.getRange(r + 1, 4).setValue(salt + ':' + hash_(salt, pw));
      sh.getRange(r + 1, 6).setValue('');
      n++;
    }
  }
  Logger.log(n + ' password(s) hashed.');
  try { SpreadsheetApp.getActive().toast(n + ' password(s) hashed', 'SKYNET Dashboard'); } catch (e) {}
}

/** Adds a menu when the script is bound to the spreadsheet (Extensions → Apps Script). */
function onOpen() {
  try {
    SpreadsheetApp.getUi().createMenu('SKYNET Dashboard')
      .addItem('1. Setup (first time)', 'setup')
      .addItem('2. Hash typed passwords', 'hashPasswords')
      .addItem('3. Enable live updates', 'installLiveTriggers')
      .addToUi();
  } catch (e) {}
}
