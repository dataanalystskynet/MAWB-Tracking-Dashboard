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
 *    {action:"login",  mobile, password}            -> 10-digit mobile, default pw skynet@123
 *    {action:"me" | "updateProfile" | "changePassword", token, …}   (any user, own profile)
 *    {action:"listUsers" | "saveUser" | "deleteUser" | "resetUserPassword", token, …}  (Admin)
 *    {action:"addRow" | "updateRow" | "deleteRow", token, …}         (Admin, shipment rows)
 *    {action:"logout", token}
 *    {action:"data",   token}                       -> all shipment rows
 *    {action:"history",token, mawb}                 -> audit log for one MAWB
 *    {action:"updateStatus", token, row, mawb, oldStatus, newStatus}
 *    {action:"audit",  token, limit}                -> latest audit entries (Admin)
 * ==========================================================================
 */

var CONFIG = {
  SPREADSHEET_ID: '1rWzSKMDgVVw5oTzHWPXJI4Kz6vioGanmeN8BsFfCuyo',
  SHEET_GID: 1591422968,            // the shipment tab (gid=1591422968)
  USERS_SHEET: 'Dashboard_Users',   // created by setup()
  AUDIT_SHEET: 'Status_Audit_Log',  // created by setup()
  PUBLIC_READ: false,               // true = anyone with the dashboard URL can VIEW without login
  SESSION_HOURS: 6,                 // max 6 (Apps Script cache limit)
  DEFAULT_PASSWORD: 'skynet@123',   // every new user / reset user logs in with this
  DEFAULT_ADMIN_NAME: 'Rinki',      // first Admin, created automatically
  DEFAULT_ADMIN_MOBILE: '7503699636', // first Admin's login mobile — Rinki can change it in My Profile
  ALLOWED_STATUSES: ['ACCEPTED', 'DEPARTED', 'ARRIVED', 'DELIVERED', 'PENDING', 'OFF LOAD', 'MANIFEST', 'TRANSIT', 'FLIGHT CHANGE', 'FLIGHT CANCEL'],
  MAX_LOGIN_FAILS: 5
};

/* ------------------------------------------------------------------ */
/*  HTTP entry points                                                  */
/* ------------------------------------------------------------------ */
function doGet(e) {
  // GET kept only for a health check in the browser address bar.
  var p = (e && e.parameter) || {};
  // MAWB-Tracking entry form (FormEntry.gs) uses GET for its read actions
  if (/^(bootstrap|check|latest|stats|history)$/i.test(String(p.action || '')) && typeof feDoGet === 'function') return feDoGet(e);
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
  // MAWB-Tracking entry form (FormEntry.gs): new MAWB submit + duplicate check
  if ((req.action === 'submit' || req.action === 'check') && typeof feDoPost === 'function') return feDoPost(e);
  try {
    switch (req.action) {
      case 'ping':         return json_({ ok: true, time: new Date().toISOString(), publicRead: CONFIG.PUBLIC_READ });
      case 'login':        return json_(login_(req));
      case 'logout':       return json_(logout_(req));
      case 'data':         return json_(getData_(req));
      case 'history':      return json_(getHistory_(req));
      case 'updateStatus': return json_(updateStatus_(req));
      case 'audit':        return json_(getAudit_(req));
      case 'me':           return json_(me_(req));
      case 'updateProfile':return json_(updateProfile_(req));
      case 'changePassword': return json_(changePassword_(req));
      case 'listUsers':    return json_(listUsers_(req));
      case 'saveUser':     return json_(saveUser_(req));
      case 'deleteUser':   return json_(deleteUser_(req));
      case 'resetUserPassword': return json_(resetUserPassword_(req));
      case 'addRow':       return json_(addRow_(req));
      case 'updateRow':    return json_(updateRow_(req));
      case 'deleteRow':    return json_(deleteRow_(req));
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
/*  Auth — login with 10-digit mobile + password                       */
/*  Users live in the "Dashboard_Users" tab. A blank Password Hash     */
/*  means the user still has the default password (skynet@123).        */
/* ------------------------------------------------------------------ */
var U = { ID: 0, MOBILE: 1, NAME: 2, EMAIL: 3, ROLE: 4, ACTIVE: 5, HASH: 6, PHOTO: 7, CREATED: 8, LAST_LOGIN: 9, UPDATED: 10 };
var USER_HEADERS = ['User ID', 'Mobile No (10 digit)', 'Name', 'Email', 'Role (Admin/Viewer)', 'Active (YES/NO)',
                    'Password Hash (auto — blank = default skynet@123)', 'Photo (auto)', 'Created On', 'Last Login', 'Updated On'];

function hash_(salt, password) {
  var raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + '|' + password, Utilities.Charset.UTF_8);
  return raw.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}
function makeHash_(pw) {
  var salt = Utilities.getUuid().replace(/-/g, '').slice(0, 16);
  return salt + ':' + hash_(salt, pw);
}
function checkPassword_(u, pw) {
  pw = String(pw || '');
  if (!u.hash) return pw === CONFIG.DEFAULT_PASSWORD;            // never changed → default password
  var parts = u.hash.split(':');
  return parts.length === 2 && hash_(parts[0], pw) === parts[1];
}
function cleanMobile_(m) {
  var d = String(m || '').replace(/\D/g, '');
  if (d.length === 12 && d.indexOf('91') === 0) d = d.slice(2);  // +91XXXXXXXXXX
  if (d.length === 11 && d.charAt(0) === '0') d = d.slice(1);
  return d;
}
function validMobile_(m) { return /^[6-9]\d{9}$/.test(m); }
function validEmail_(e) { return !e || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e); }
function now_() { return Utilities.formatDate(new Date(), ss_().getSpreadsheetTimeZone(), 'dd-MMM-yyyy HH:mm'); }

/** Returns the users sheet, creating / upgrading it automatically (no manual setup needed). */
function usersSheet_() {
  var ss = ss_();
  var sh = ss.getSheetByName(CONFIG.USERS_SHEET);
  if (sh) {
    var first = String(sh.getRange(1, 1).getValue()).trim();
    if (first === USER_HEADERS[0]) return sh;
    // Old format (Username / Display Name …) → keep it as a backup and start a new tab
    if (sh.getLastRow() <= 1) { ss.deleteSheet(sh); }
    else sh.setName(CONFIG.USERS_SHEET + '_OLD_' + Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyyyMMdd_HHmm'));
  }
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    sh = ss.getSheetByName(CONFIG.USERS_SHEET);
    if (sh) return sh;
    sh = ss.insertSheet(CONFIG.USERS_SHEET);
    sh.getRange(1, 1, 1, USER_HEADERS.length).setValues([USER_HEADERS]).setFontWeight('bold').setBackground('#c8102e').setFontColor('#ffffff');
    sh.setFrozenRows(1);
    sh.getRange('A2:B1000').setNumberFormat('@');          // keep mobile numbers as text (no 7.5E+09)
    sh.getRange('E2:E1000').setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['Admin', 'Viewer'], true).build());
    sh.getRange('F2:F1000').setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['YES', 'NO'], true).build());
    sh.setColumnWidths(1, USER_HEADERS.length, 150);
    sh.setColumnWidth(8, 90);
    var t = now_();
    sh.appendRow(['U0001', CONFIG.DEFAULT_ADMIN_MOBILE, CONFIG.DEFAULT_ADMIN_NAME, '', 'Admin', 'YES', '', '', t, '', t]);
    return sh;
  } finally { lock.releaseLock(); }
}

function rowToUser_(v, r) {
  return { row: r + 1, id: String(v[U.ID]).trim(), mobile: cleanMobile_(v[U.MOBILE]), name: String(v[U.NAME] || '').trim(),
           email: String(v[U.EMAIL] || '').trim(), role: normalizeRole_(v[U.ROLE]), active: String(v[U.ACTIVE]).trim().toUpperCase() !== 'NO',
           hash: String(v[U.HASH] || '').trim(), photo: String(v[U.PHOTO] || ''), created: String(v[U.CREATED] || ''),
           lastLogin: String(v[U.LAST_LOGIN] || '') };
}
function allUsers_() {
  var sh = usersSheet_();
  var n = sh.getLastRow();
  if (n < 2) return [];
  var values = sh.getRange(1, 1, n, USER_HEADERS.length).getDisplayValues();
  var out = [];
  for (var r = 1; r < values.length; r++) {
    if (!String(values[r][U.MOBILE]).trim() && !String(values[r][U.ID]).trim()) continue;
    var u = rowToUser_(values[r], r);
    if (!u.id) {                                   // row typed directly in the sheet without an ID
      u.id = 'U' + Utilities.getUuid().slice(0, 6).toUpperCase();
      sh.getRange(u.row, U.ID + 1).setValue(u.id);
    }
    out.push(u);
  }
  return out;
}
function findByMobile_(users, mobile) { for (var i = 0; i < users.length; i++) if (users[i].mobile === mobile) return users[i]; return null; }
function findById_(users, id) { for (var i = 0; i < users.length; i++) if (users[i].id === id) return users[i]; return null; }
function publicUser_(u, withPhoto) {
  var o = { id: u.id, mobile: u.mobile, name: u.name || u.mobile, email: u.email, role: u.role, defaultPassword: !u.hash };
  if (withPhoto) o.photo = u.photo;
  return o;
}

function login_(req) {
  var mobile = cleanMobile_(req.mobile || req.username);
  if (!/^\d{10}$/.test(mobile)) return { ok: false, error: 'Please enter a valid 10-digit mobile number.' };
  var cache = CacheService.getScriptCache();
  var key = 'fail_' + mobile;
  var fails = Number(cache.get(key) || 0);
  if (fails >= CONFIG.MAX_LOGIN_FAILS) return { ok: false, error: 'Too many wrong attempts. Try again after 15 minutes or ask Admin (' + CONFIG.DEFAULT_ADMIN_NAME + ').' };

  var u = findByMobile_(allUsers_(), mobile);
  if (!u || !checkPassword_(u, req.password)) {
    cache.put(key, String(fails + 1), 900);
    return { ok: false, error: 'Wrong mobile number or password.' };
  }
  if (!u.active) return { ok: false, error: 'Your account is blocked. Please contact Admin (' + CONFIG.DEFAULT_ADMIN_NAME + ').' };
  cache.remove(key);
  var token = Utilities.getUuid() + Utilities.getUuid().slice(0, 8);
  cache.put('tok_' + token, JSON.stringify({ id: u.id }), CONFIG.SESSION_HOURS * 3600);
  usersSheet_().getRange(u.row, U.LAST_LOGIN + 1).setValue(now_());
  return { ok: true, token: token, user: publicUser_(u, true), expiresInHours: CONFIG.SESSION_HOURS };
}

function logout_(req) {
  if (req.token) CacheService.getScriptCache().remove('tok_' + req.token);
  return { ok: true };
}

function normalizeRole_(r) { return String(r || '').trim().toLowerCase() === 'admin' ? 'Admin' : 'Viewer'; }

/** Current signed-in user, re-read from the sheet (so a blocked / deleted user loses access at once). */
function session_(req, allowPublic) {
  if (req.token) {
    var s = CacheService.getScriptCache().get('tok_' + req.token);
    if (s) {
      var u = findById_(allUsers_(), JSON.parse(s).id);
      if (u && u.active) return { id: u.id, username: u.mobile, mobile: u.mobile, name: u.name || u.mobile, email: u.email, role: u.role, _u: u };
      CacheService.getScriptCache().remove('tok_' + req.token);
    }
  }
  if (allowPublic && CONFIG.PUBLIC_READ) return { username: 'public', name: 'Guest', role: 'Viewer' };
  throw new Error('AUTH_REQUIRED');
}
function requireAdmin_(req) {
  var user = session_(req, false);
  if (user.role !== 'Admin') throw new Error('Only Admin can do this. You have view-only access.');
  return user;
}
function lastActiveAdmin_(users, u) {
  return u.role === 'Admin' && u.active && users.filter(function (x) { return x.role === 'Admin' && x.active; }).length <= 1;
}

/* ---------------------------- My profile ---------------------------- */
function me_(req) {
  var s = session_(req, false);
  return { ok: true, user: publicUser_(s._u, true) };
}

/** Any user can change their own name, mobile, email and photo. */
function updateProfile_(req) {
  var s = session_(req, false);
  var lock = LockService.getScriptLock(); lock.waitLock(15000);
  try {
    var users = allUsers_();
    var u = findById_(users, s.id);
    var sh = usersSheet_();
    if (req.mobile != null) {
      var m = cleanMobile_(req.mobile);
      if (!validMobile_(m)) return { ok: false, error: 'Mobile number must be 10 digits (starting with 6–9).' };
      var other = findByMobile_(users, m);
      if (other && other.id !== u.id) return { ok: false, error: 'This mobile number is already used by another user.' };
      sh.getRange(u.row, U.MOBILE + 1).setValue(m);
      u.mobile = m;
    }
    if (req.name != null) {
      var name = String(req.name).trim();
      if (!name) return { ok: false, error: 'Name cannot be empty.' };
      sh.getRange(u.row, U.NAME + 1).setValue(name.slice(0, 60)); u.name = name.slice(0, 60);
    }
    if (req.email != null) {
      var email = String(req.email).trim();
      if (!validEmail_(email)) return { ok: false, error: 'Please enter a valid email address.' };
      sh.getRange(u.row, U.EMAIL + 1).setValue(email); u.email = email;
    }
    if (req.photo != null) {
      var p = String(req.photo);
      if (p && !/^data:image\/(jpeg|png|webp);base64,/.test(p)) return { ok: false, error: 'Photo must be an image.' };
      if (p.length > 45000) return { ok: false, error: 'Photo is too large. Please choose a smaller image.' };
      sh.getRange(u.row, U.PHOTO + 1).setValue(p); u.photo = p;
    }
    sh.getRange(u.row, U.UPDATED + 1).setValue(now_());
    return { ok: true, user: publicUser_(u, true) };
  } finally { lock.releaseLock(); }
}

function changePassword_(req) {
  var s = session_(req, false);
  var u = s._u;
  if (!checkPassword_(u, req.currentPassword)) return { ok: false, error: 'Current password is wrong.' };
  var pw = String(req.newPassword || '');
  if (pw.length < 6) return { ok: false, error: 'New password must be at least 6 characters.' };
  if (pw === String(req.currentPassword)) return { ok: false, error: 'New password must be different from the current one.' };
  var sh = usersSheet_();
  sh.getRange(u.row, U.HASH + 1).setValue(makeHash_(pw));
  sh.getRange(u.row, U.UPDATED + 1).setValue(now_());
  return { ok: true };
}

/* ------------------------- User management (Admin) ------------------------- */
function listUsers_(req) {
  requireAdmin_(req);
  return { ok: true, users: allUsers_().map(function (u) {
    var o = publicUser_(u, true); o.active = u.active; o.created = u.created; o.lastLogin = u.lastLogin; return o;
  }) };
}

/** Add (no id) or edit (id) a user. New users get the default password skynet@123. */
function saveUser_(req) {
  var admin = requireAdmin_(req);
  var lock = LockService.getScriptLock(); lock.waitLock(15000);
  try {
    var users = allUsers_();
    var sh = usersSheet_();
    var m = cleanMobile_(req.mobile);
    if (!validMobile_(m)) return { ok: false, error: 'Mobile number must be 10 digits (starting with 6–9).' };
    var name = String(req.name || '').trim();
    if (!name) return { ok: false, error: 'Name is required.' };
    var email = String(req.email || '').trim();
    if (!validEmail_(email)) return { ok: false, error: 'Please enter a valid email address.' };
    var role = normalizeRole_(req.role);
    var active = req.active === false || String(req.active).toUpperCase() === 'NO' ? 'NO' : 'YES';
    var dup = findByMobile_(users, m);
    var t = now_();
    if (!req.id) {
      if (dup) return { ok: false, error: 'A user with mobile ' + m + ' already exists (' + dup.name + ').' };
      var max = 0;
      users.forEach(function (u) { var n = Number(String(u.id).replace(/\D/g, '')); if (n > max) max = n; });
      var id = 'U' + ('000' + (max + 1)).slice(-4);
      sh.appendRow([id, m, name, email, role, active, '', '', t, '', t]);
      sh.getRange(sh.getLastRow(), 1, 1, 2).setNumberFormat('@');
      sh.getRange(sh.getLastRow(), 2).setValue(m);
      return { ok: true, added: true, id: id, defaultPassword: CONFIG.DEFAULT_PASSWORD };
    }
    var u = findById_(users, req.id);
    if (!u) return { ok: false, error: 'User not found. Refresh the list.' };
    if (dup && dup.id !== u.id) return { ok: false, error: 'Mobile ' + m + ' is already used by ' + dup.name + '.' };
    if (lastActiveAdmin_(users, u) && (role !== 'Admin' || active === 'NO')) return { ok: false, error: 'At least one active Admin is required.' };
    if (u.id === admin.id && active === 'NO') return { ok: false, error: 'You cannot block your own account.' };
    sh.getRange(u.row, U.MOBILE + 1, 1, 5).setValues([[m, name, email, role, active]]);
    sh.getRange(u.row, U.UPDATED + 1).setValue(t);
    return { ok: true, updated: true, id: u.id };
  } finally { lock.releaseLock(); }
}

function deleteUser_(req) {
  var admin = requireAdmin_(req);
  var lock = LockService.getScriptLock(); lock.waitLock(15000);
  try {
    var users = allUsers_();
    var u = findById_(users, req.id);
    if (!u) return { ok: false, error: 'User not found. Refresh the list.' };
    if (u.id === admin.id) return { ok: false, error: 'You cannot delete your own account.' };
    if (lastActiveAdmin_(users, u)) return { ok: false, error: 'At least one active Admin is required.' };
    usersSheet_().deleteRow(u.row);
    return { ok: true, deleted: u.id };
  } finally { lock.releaseLock(); }
}

/** Admin: set a user's password back to the default (skynet@123). */
function resetUserPassword_(req) {
  requireAdmin_(req);
  var u = findById_(allUsers_(), req.id);
  if (!u) return { ok: false, error: 'User not found.' };
  var sh = usersSheet_();
  sh.getRange(u.row, U.HASH + 1).setValue('');
  sh.getRange(u.row, U.UPDATED + 1).setValue(now_());
  CacheService.getScriptCache().remove('fail_' + u.mobile);
  return { ok: true, defaultPassword: CONFIG.DEFAULT_PASSWORD };
}

/* ------------------------------------------------------------------ */
/*  Data                                                               */
/* ------------------------------------------------------------------ */
function getData_(req) {
  var s = session_(req, true);
  var user = { username: s.username, name: s.name, role: s.role };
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
/*  Status update (only the Status cell is written)                   */
/* ------------------------------------------------------------------ */
function updateStatus_(req) {
  var user = session_(req, false);
  if (user.role !== 'Admin') return { ok: false, error: 'Only Admin can update status. You have view-only access.' };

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
  requireAdmin_(req);
  var tz = ss_().getSpreadsheetTimeZone();
  var values = auditSheet_().getDataRange().getValues();
  var limit = Math.min(Number(req.limit) || 200, 1000);
  var out = [];
  for (var r = values.length - 1; r >= 1 && out.length < limit; r--) {
    out.push({ at: values[r][0] instanceof Date ? Utilities.formatDate(values[r][0], tz, "yyyy-MM-dd'T'HH:mm:ss") : String(values[r][0]),
               by: values[r][2], role: values[r][3], row: values[r][4], mawb: values[r][5], from: values[r][6], to: values[r][7], result: String(values[r][8] || '') });
  }
  return { ok: true, audit: out };
}

/* ------------------------------------------------------------------ */
/*  Shipment rows — add / edit / delete (Admin only)                    */
/*  values = { "<header text>": value, … } matched to the sheet header */
/*  by name (case / spaces / dots ignored).                             */
/* ------------------------------------------------------------------ */
function locateRow_(values, info, rowNum, mawb) {
  var idx = Number(rowNum) - 1;
  if (idx > info.headerRowIndex && idx < values.length && sameMawb_(values[idx][info.mawbCol], mawb)) return idx;
  if (!String(mawb || '').replace(/[\s\-—]/g, '')) return -2;           // row without MAWB that moved
  var matches = [];
  for (var r = info.headerRowIndex + 1; r < values.length; r++) if (sameMawb_(values[r][info.mawbCol], mawb)) matches.push(r);
  return matches.length === 1 ? matches[0] : (matches.length ? -3 : -1);
}
function locateError_(code, mawb) {
  if (code === -3) return 'MAWB appears in multiple rows and the sheet changed. Refresh and retry.';
  if (code === -2) return 'This row has moved in the sheet. Refresh data and retry.';
  return 'MAWB ' + mawb + ' not found. It may have been deleted. Refresh data.';
}
function buildRow_(headers, existing, valuesByHeader) {
  var byNorm = {};
  Object.keys(valuesByHeader || {}).forEach(function (k) { byNorm[norm_(k)] = valuesByHeader[k]; });
  return headers.map(function (h, c) {
    var k = norm_(h);
    if (!(k in byNorm)) return existing ? existing[c] : '';
    var v = byNorm[k];
    v = v == null ? '' : String(v).trim();
    if (/bags|weight/.test(k) && v !== '' && !isNaN(Number(v))) return Number(v);
    return v;
  });
}
function rowMawb_(headers, valuesByHeader) {
  var out = '';
  Object.keys(valuesByHeader || {}).forEach(function (k) { if (norm_(k).indexOf('mawb') === 0) out = String(valuesByHeader[k] || '').trim(); });
  return out;
}

function addRow_(req) {
  var user = requireAdmin_(req);
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, error: 'Server busy, please retry.' };
  try {
    var sh = dataSheet_();
    var values = sh.getDataRange().getValues();
    var info = headerInfo_(values);
    var mawb = rowMawb_(info.headers, req.values);
    if (!mawb) return { ok: false, error: 'MAWB No. is required.' };
    if (!req.allowDuplicate) {
      for (var r = info.headerRowIndex + 1; r < values.length; r++) {
        if (sameMawb_(values[r][info.mawbCol], mawb)) return { ok: false, duplicate: true, error: 'MAWB ' + mawb + ' already exists in row ' + (r + 1) + '.' };
      }
    }
    // first empty row after the last row that has a MAWB / date
    var last = values.length;
    while (last > info.headerRowIndex + 1 && values[last - 1].every(function (v) { return v === '' || v === null; })) last--;
    var rowNum = last + 1;
    var rowArr = buildRow_(info.headers, null, req.values);
    sh.getRange(rowNum, 1, 1, rowArr.length).setValues([rowArr]);
    SpreadsheetApp.flush();
    audit_([new Date(), user.username, user.name, user.role, rowNum, mawb, '', rowArr[info.statusCol] || '', 'ROW ADDED']);
    return { ok: true, row: rowNum };
  } finally { lock.releaseLock(); }
}

function updateRow_(req) {
  var user = requireAdmin_(req);
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, error: 'Server busy, please retry.' };
  try {
    var sh = dataSheet_();
    var values = sh.getDataRange().getValues();
    var info = headerInfo_(values);
    var idx = locateRow_(values, info, req.row, req.mawb);
    if (idx < 0) return { ok: false, conflict: true, error: locateError_(idx, req.mawb) };
    var oldStatus = info.statusCol >= 0 ? String(values[idx][info.statusCol] || '') : '';
    var rowArr = buildRow_(info.headers, values[idx], req.values);
    // only the columns that exist in the header row are written
    sh.getRange(idx + 1, 1, 1, rowArr.length).setValues([rowArr]);
    SpreadsheetApp.flush();
    audit_([new Date(), user.username, user.name, user.role, idx + 1, rowMawb_(info.headers, req.values) || req.mawb, oldStatus, info.statusCol >= 0 ? rowArr[info.statusCol] : '', 'ROW EDITED']);
    return { ok: true, row: idx + 1 };
  } finally { lock.releaseLock(); }
}

function deleteRow_(req) {
  var user = requireAdmin_(req);
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, error: 'Server busy, please retry.' };
  try {
    var sh = dataSheet_();
    var values = sh.getDataRange().getValues();
    var info = headerInfo_(values);
    var idx = locateRow_(values, info, req.row, req.mawb);
    if (idx < 0) return { ok: false, conflict: true, error: locateError_(idx, req.mawb) };
    var oldStatus = info.statusCol >= 0 ? String(values[idx][info.statusCol] || '') : '';
    var copy = values[idx].map(function (v) { return v instanceof Date ? Utilities.formatDate(v, ss_().getSpreadsheetTimeZone(), 'dd-MMM-yyyy HH:mm') : v; });
    sh.deleteRow(idx + 1);
    SpreadsheetApp.flush();
    audit_([new Date(), user.username, user.name, user.role, idx + 1, req.mawb, oldStatus, '', 'ROW DELETED: ' + copy.join(' | ')]);
    return { ok: true, deletedRow: idx + 1 };
  } finally { lock.releaseLock(); }
}

/* ------------------------------------------------------------------ */
/*  One-time helpers (run from the editor / sheet menu)                */
/* ------------------------------------------------------------------ */

/** Optional: creates the Users tab (Admin = Rinki) and the Audit tab. Runs automatically on first login too. */
function setup() {
  usersSheet_();
  auditSheet_();
  headerInfo_(dataSheet_().getDataRange().getValues()); // validates the shipment sheet
  Logger.log('Setup done. Admin login: ' + CONFIG.DEFAULT_ADMIN_MOBILE + ' / ' + CONFIG.DEFAULT_PASSWORD + ' (' + CONFIG.DEFAULT_ADMIN_NAME + ')');
  try { SpreadsheetApp.getActive().toast('Users tab ready. Admin: ' + CONFIG.DEFAULT_ADMIN_NAME, 'SKYNET Dashboard'); } catch (e) {}
}

/** Clears the "Too many wrong attempts" lock for every user (run from the editor or menu). */
function resetLoginLock() {
  var keys = allUsers_().map(function (u) { return 'fail_' + u.mobile; });
  if (keys.length) CacheService.getScriptCache().removeAll(keys);
  Logger.log('Login lock cleared for ' + keys.length + ' user(s).');
  try { SpreadsheetApp.getActive().toast('Login lock cleared', 'SKYNET Dashboard'); } catch (e) {}
}

/** Adds a menu when the script is bound to the spreadsheet (Extensions → Apps Script). */
function onOpen() {
  try {
    SpreadsheetApp.getUi().createMenu('SKYNET Dashboard')
      .addItem('1. Setup users tab', 'setup')
      .addItem('2. Reset login lock', 'resetLoginLock')
      .addToUi();
  } catch (e) {}
}
