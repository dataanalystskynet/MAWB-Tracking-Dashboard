/* ==========================================================================
   script.js — SKYNET Flight & MAWB Tracking Analytics (application logic)
   ========================================================================== */
(function () {
  'use strict';
  const CFG = window.APP_CONFIG;
  const API = window.SheetsAPI;
  const D = window.DateUtil;
  const CK = window.ChartKit;
  const SC = CFG.STATUS_COLORS;
  const BUCKETS = CFG.STATUS_BUCKETS;
  const FLOW = ['Booked', 'Accepted', 'Manifest', 'Departed', 'Transit', 'Arrived', 'Delivered'];

  /* ------------------------------------------------------------------ */
  /*  State                                                              */
  /* ------------------------------------------------------------------ */
  const S = {
    ds: null, records: [], filtered: [], filteredNoDate: [],
    filters: { from: null, to: null, sector: '', flight: '', status: '', mawb: '' },
    page: 'overview', dirty: new Set(), source: null, syncing: false, lastSynced: null,
    user: API.currentUser(), autoTimer: null, autoOn: true,
    table: { key: 'date', dir: -1, page: 1, size: 25, search: '' },
    sortState: {}, actMetric: 'mawb', trendGran: 'day', delayTab: 'all', reportSel: 'complete',
    liveId: null, trackId: null
  };
  const PAGES = ['overview', 'tracking', 'shipments', 'sector', 'flight', 'trend', 'status', 'reports', 'alerts', 'users', 'settings'];
  const ADMIN_PAGES = ['users', 'settings'];

  /* ------------------------------------------------------------------ */
  /*  Small helpers                                                      */
  /* ------------------------------------------------------------------ */
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nf = (v, d) => Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: d == null ? 0 : d, minimumFractionDigits: 0 });
  const pct = (a, b) => (b ? (a / b * 100) : 0);
  const fd = (d) => (d ? D.fmtDate(d) : '—');
  // date + time (new sheet has separate Departure Time / Arrival Time columns)
  const fdt = (d, hasTime) => (d ? (hasTime ? D.fmtDateTime(d) : D.fmtDate(d)) : '—');
  const fdep = (r) => (r.departure ? fdt(r.departure, r.depHasTime) : esc(r.departureRaw || '—'));
  const farr = (r) => (r.arrival ? fdt(r.arrival, r.arrHasTime) : esc(r.arrivalRaw || '—'));
  const fhrs = (h) => (h == null ? '—' : Math.floor(h) + 'h ' + String(Math.round((h % 1) * 60)).padStart(2, '0') + 'm');
  const icons = () => { if (window.lucide) window.lucide.createIcons(); };
  const sum = (arr, f) => arr.reduce((a, r) => a + (f(r) || 0), 0);
  const uniq = (arr) => Array.from(new Set(arr));
  const today = () => D.startOfDay(new Date());
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const isoInput = (d) => (d ? D.dayKey(d) : '');
  const isAdmin = () => !!(S.user && S.user.role === 'Admin');
  // Admin = full access (status, add / edit / delete rows, users). Viewer = view only.
  const canEdit = () => S.source === 'apps-script' && isAdmin();
  const sortByRecent = (a, b) => ((b.date ? b.date.getTime() : 0) - (a.date ? a.date.getTime() : 0)) || (b._row - a._row);
  const byId = (id) => S.records.find((r) => r._id === id);

  function groupBy(arr, keyFn) {
    const m = new Map();
    arr.forEach((r) => { const k = keyFn(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); });
    return m;
  }
  function agg(rows) {
    const mawbs = new Set(rows.filter((r) => r.mawbKey).map((r) => r.mawbKey));
    const st = {}; BUCKETS.forEach((b) => (st[b] = 0));
    rows.forEach((r) => { st[r.status] = (st[r.status] || 0) + 1; });
    const n = mawbs.size || rows.length;
    return {
      records: rows.length, mawb: mawbs.size, bags: sum(rows, (r) => r.bags), weight: sum(rows, (r) => r.weight),
      flights: new Set(rows.map((r) => r.flightKey).filter((f) => f && f !== '—')).size,
      sectors: new Set(rows.map((r) => r.sector).filter((s) => s && s !== '—')).size,
      status: st, avgW: n ? sum(rows, (r) => r.weight) / n : 0, avgB: n ? sum(rows, (r) => r.bags) / n : 0,
      transitN: rows.filter((r) => r.transitHrs != null).length,
      transit: (() => { const t = rows.filter((r) => r.transitHrs != null); return t.length ? sum(t, (r) => r.transitHrs) / t.length : 0; })()
    };
  }
  function statusPill(r) {
    const c = SC[r.status] || '#94a3b8';
    return '<span class="pill" style="color:' + c + ';border-color:' + CK.hexA(c, .45) + ';background:' + CK.hexA(c, .12) + '">' + esc(r.status) + '</span>';
  }
  function statusCell(r) {
    const raw = r.statusRaw;
    const showRaw = raw && raw.toLowerCase() !== r.status.toLowerCase();
    const fromRem = r.statusFromRemarks ? '<span class="raw-status" title="Status blank — taken from Remarks: ' + esc(r.remarks) + '">✎ ' + esc(r.remarks) + '</span>' : '';
    if (!canEdit()) return statusPill(r) + (showRaw ? '<span class="raw-status" title="' + esc(raw) + '">' + esc(raw) + '</span>' : '') + fromRem;
    const c = SC[r.status] || '#94a3b8';
    const exact = ST_OPTS.find((o) => o.value.toLowerCase() === String(raw || '').toLowerCase());
    const label = exact ? exact.label : (raw ? (raw.length > 26 ? raw.slice(0, 26) + '…' : raw) : '— blank —');
    return '<button type="button" class="st-sel" data-id="' + esc(r._id) + '" data-value="' + esc(exact ? exact.value : '') + '" title="' + esc(raw || 'Change status') + '" style="--c:' + c + '">' +
      '<span class="st-dot"></span><span class="st-lbl">' + esc(label) + '</span><span class="st-car"></span></button>' + fromRem;
  }

  /* ------------------------------------------------------------------ */
  /*  Status dropdown menu (coloured dot + label, like the design)       */
  /* ------------------------------------------------------------------ */
  const ST_OPTS = (CFG.STATUS_OPTIONS || CFG.STATUSES.map((v) => ({ value: v, label: v.charAt(0) + v.slice(1).toLowerCase(), bucket: D.normStatus(v) })))
    .map((o) => ({ ...o, color: o.color || SC[o.bucket] || '#94a3b8' }));
  const FILTER_STATUSES = [...new Set(ST_OPTS.map((o) => o.bucket))].sort((a, b) => a.localeCompare(b));   // A → Z   // same list & order as the menu
  let stMenu = null, stMenuAnchor = null;
  function closeStatusMenu() {
    if (!stMenu) return;
    stMenu.hidden = true;
    if (stMenuAnchor) stMenuAnchor.classList.remove('open');
    stMenuAnchor = null;
  }
  function openStatusMenu(anchor, items, current, onPick) {
    if (stMenuAnchor === anchor) { closeStatusMenu(); return; }
    if (!stMenu) {
      stMenu = document.createElement('div');
      stMenu.className = 'st-menu'; stMenu.setAttribute('role', 'listbox'); stMenu.hidden = true;
      document.body.appendChild(stMenu);
      stMenu.addEventListener('click', (e) => e.stopPropagation());
    }
    closeStatusMenu();
    stMenu.innerHTML = items.map((o, i) => '<button type="button" role="option" class="st-opt' + (o.value === current ? ' on' : '') + '" data-i="' + i + '">' +
      '<span class="st-dot" style="background:' + o.color + '"></span><span>' + esc(o.label) + '</span></button>').join('');
    $$('.st-opt', stMenu).forEach((b) => b.addEventListener('click', () => { const o = items[+b.dataset.i]; closeStatusMenu(); onPick(o.value); }));
    stMenu.hidden = false;
    stMenuAnchor = anchor; anchor.classList.add('open');
    const r = anchor.getBoundingClientRect();
    const w = Math.max(r.width, 200), h = stMenu.offsetHeight;
    let top = r.bottom + 6;
    if (top + h > window.innerHeight - 8 && r.top - h - 6 > 8) top = r.top - h - 6;
    stMenu.style.minWidth = w + 'px';
    stMenu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - stMenu.offsetWidth - 8)) + 'px';
    stMenu.style.top = top + 'px';
    const on = $('.st-opt.on', stMenu) || $('.st-opt', stMenu); if (on) on.focus({ preventScroll: true });
  }
  function filterStatusItems() {
    const sel = $('#fStatus');
    return Array.from(sel.options).map((o) => ({ value: o.value, label: o.textContent, color: o.value ? (SC[o.value] || '#94a3b8') : '#94a3b8' }));
  }
  function syncStatusFilterBtn() {
    const sel = $('#fStatus'), btn = $('#fStatusBtn');
    if (!sel || !btn) return;
    const v = sel.value, o = sel.options[sel.selectedIndex];
    btn.style.setProperty('--c', v ? (SC[v] || '#94a3b8') : '#94a3b8');
    btn.classList.toggle('all', !v);
    $('.st-lbl', btn).textContent = o ? o.textContent : 'All Status';
  }

  function toast(msg, type, action) {
    const t = document.createElement('div');
    t.className = 'toast ' + (type || '');
    t.innerHTML = '<div>' + msg + '</div>' + (action ? '<button>' + esc(action.label) + '</button>' : '');
    if (action) t.querySelector('button').onclick = () => { action.fn(); t.remove(); };
    $('#toasts').appendChild(t);
    setTimeout(() => t.remove(), action ? 9000 : 4500);
  }

  function animateValue(el, to, dec) {
    const from = Number(el.dataset.v || 0);
    el.dataset.v = to;
    if (from === to) { el.textContent = nf(to, dec); return; }
    // fallback: if animation frames are paused (background tab / busy GPU) still land on the real value
    setTimeout(() => { if (Number(el.dataset.v) === to) el.textContent = nf(to, dec); }, 1000);
    const t0 = performance.now(), dur = 900;
    const step = (t) => {
      const p = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - p, 3);
      el.textContent = nf(from + (to - from) * e, dec);
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function tilt(el, max) {
    if (el._tilt) return; el._tilt = true;
    max = max || 6;
    el.addEventListener('mousemove', (e) => {
      const b = el.getBoundingClientRect();
      const x = (e.clientX - b.left) / b.width - 0.5, y = (e.clientY - b.top) / b.height - 0.5;
      el.style.transform = 'perspective(900px) rotateX(' + (-y * max) + 'deg) rotateY(' + (x * max) + 'deg) translateY(-3px)';
    });
    el.addEventListener('mouseleave', () => { el.style.transform = ''; });
  }

  /* ------------------------------------------------------------------ */
  /*  Connection status                                                  */
  /* ------------------------------------------------------------------ */
  function setConn(state, text) {
    const dot = $('#connDot');
    dot.className = 'dot ' + ({ ok: 'ok', sync: 'sync', off: 'off', fail: 'fail' }[state] || '');
    $('#connText').textContent = text || ({ ok: S.autoOn && S.source !== 'file' ? 'Live · Auto-update' : 'Connected', sync: 'Syncing…', off: 'Offline', fail: 'Sync Failed' }[state]);
    const src = { 'apps-script': 'Google Sheets · Apps Script', public: 'Google Sheets · public read-only', file: 'Local file (not live)', cache: 'Cached data' }[S.source] || 'Google Sheets';
    $('#connSource').textContent = src;
    $('#refreshBtn').classList.toggle('spinning', state === 'sync');
  }
  function banner(msg, type) {
    const b = $('#banner');
    if (!msg) { b.hidden = true; return; }
    b.className = 'banner ' + (type || 'info'); b.innerHTML = msg; b.hidden = false; icons();
  }

  /* ------------------------------------------------------------------ */
  /*  Data loading                                                       */
  /* ------------------------------------------------------------------ */
  function applyRaw(raw, sourceLabel, syncedAt) {
    const prev = S.ds;
    const ds = API.buildDataset(raw.headers, raw.rows, { source: raw.source, sheetName: raw.sheetName });
    // skip full re-render when nothing changed
    const fp = (d) => d.records.map((r) => r._ver).join('|');
    const changed = !prev || fp(prev) !== fp(ds);
    const delta = prev && changed ? API.diff(prev.records, ds.records) : null;
    S.ds = ds; S.records = ds.records; S.source = sourceLabel || raw.source;
    S.lastSynced = syncedAt ? new Date(syncedAt) : new Date();
    $('#lastSynced').textContent = D.fmtDateTime(S.lastSynced);
    if (delta && (delta.added.length || delta.updated.length || delta.removed.length)) {
      const msg = delta.added.length + ' new · ' + delta.updated.length + ' updated · ' + delta.removed.length + ' removed';
      toast('<b>Sheet changes detected</b><br>' + msg, 'ok');
      logChange(msg, delta);
    }
    if (ds.missing.length) banner('<i data-lucide="alert-triangle"></i> Columns not found in sheet: <b>' + ds.missing.join(', ') + '</b>. Check Settings → Column Mapping.', 'warn');
    if (changed) { buildFilterOptions(); applyFilters(); } else { renderChrome(); }
    $('#connectPanel').hidden = true;
  }

  async function sync(manual) {
    if (S.syncing || !S.user) return;   // nothing is loaded before login
    S.syncing = true;
    // background refresh every few seconds: don't flash "Syncing…" each time
    if (manual || !S.lastSynced || S.source === 'cache') setConn('sync');
    try {
      const raw = await API.fetchLive();
      if (raw.user) { S.user = API.currentUser() || raw.user; renderUser(); }
      const prevVer = S.ds ? S.ds.records.map((r) => r._ver).join('|') : null;
      const snap = { ...raw, rows: raw.rows.map((r) => ({ ...r, cells: r.cells.slice() })) };   // untouched copy (applyRaw normalises cells in place)
      applyRaw(raw, raw.source);
      if (S.ds.records.map((r) => r._ver).join('|') !== prevVer || S.source === 'cache') API.saveCache(snap);   // write the offline copy only when data changed
      setConn('ok');
      if (raw.source === 'public' && S.publicNoted && $('#banner').innerHTML.indexOf('cached') >= 0) banner(null);
      liveTick();
      if (raw.needLogin && !S.loginNoted && (S.loginNoted = true)) banner('<i data-lucide="radio"></i> <b>Live data</b> is updating every ' + refreshSec() + ' s. <b>Sign in</b> (top-right) to change MAWB status from the dashboard.', 'info');
      else if (raw.source === 'public' && !raw.needLogin && !S.publicNoted && (S.publicNoted = true)) banner('<i data-lucide="info"></i> Reading the sheet in <b>public read-only</b> mode. Status updates need the Apps Script backend (Settings).', 'info');
      else if (raw.source !== 'public' && !(S.ds && S.ds.missing.length)) banner(null);
      if (manual) toast('Data refreshed from Google Sheets (' + S.records.length + ' records).', 'ok');
    } catch (e) {
      handleSyncError(e);
    } finally {
      S.syncing = false;
    }
  }

  function handleSyncError(e) {
    console.warn('[sync]', e);
    const cached = API.loadCache();
    if (e.code === 'AUTH_REQUIRED') {
      setConn('fail', 'Login required');
      sessionExpired();
    } else {
      setConn(navigator.onLine === false ? 'off' : 'fail');
    }
    if (S.records.length) {
      banner('<i data-lucide="cloud-off"></i> Could not refresh: ' + esc(e.message) + '. Showing data last synced <b>' + D.fmtDateTime(S.lastSynced) + '</b>.', 'warn');
    } else if (cached && cached.rows && cached.rows.length) {
      applyRaw(cached, 'cache', cached.syncedAt);
      S.source = 'cache';
      setConn(navigator.onLine === false ? 'off' : 'fail');
      banner('<i data-lucide="cloud-off"></i> Live sync failed (' + esc(e.message) + '). Showing <b>cached</b> data from ' + D.fmtDateTime(new Date(cached.syncedAt)) + '.', 'warn');
    } else if (e.code !== 'AUTH_REQUIRED') {
      showConnectPanel(e);
    }
  }

  function showConnectPanel(e) {
    $('#connectPanel').hidden = false;
    const noUrl = !API.apiUrl();
    $('#cpTitle').textContent = noUrl ? 'Connect the Google Sheet' : 'Google Sheet connection failed';
    $('#cpMsg').innerHTML = noUrl
      ? 'This sheet is <b>private</b>, so the dashboard reads it through your own Google Apps Script backend (no keys in the browser). Follow the 4 steps below once. No sample/fake data is shown until the real sheet loads.'
      : 'Error: <b>' + esc(e.message) + '</b>. Check the Web App URL and that it is deployed with access "Anyone".';
    $$('.page').forEach((p) => p.classList.toggle('active', p.id === 'page-' + S.page && S.page === 'settings'));
    icons();
  }

  async function loadFile(file) {
    try {
      const raw = await API.readFile(file);
      applyRaw(raw, 'file');
      setConn('off', 'Local file');
      banner('<i data-lucide="file-spreadsheet"></i> Showing <b>' + esc(file.name) + '</b> (local file — not live, status updates disabled). Connect Apps Script for live sync.', 'info');
      toast('Loaded ' + S.records.length + ' records from ' + esc(file.name), 'ok');
    } catch (e) { toast('Could not read file: ' + esc(e.message), 'err'); }
  }

  function logChange(msg, delta) {
    let log = [];
    try { log = JSON.parse(localStorage.getItem('skynet_mawb_changes') || '[]'); } catch (e) {}
    const sample = (arr, f) => arr.slice(0, 6).map(f).join(', ');
    log.unshift({ at: new Date().toISOString(), msg,
      detail: [delta.added.length ? 'New: ' + sample(delta.added, (r) => r.mawb || 'row ' + r._row) : '',
               delta.updated.length ? 'Updated: ' + sample(delta.updated, (u) => (u.after.mawb || 'row ' + u.after._row) + (u.before.statusRaw !== u.after.statusRaw ? ' (' + u.before.statusRaw + ' → ' + u.after.statusRaw + ')' : '')) : '',
               delta.removed.length ? 'Removed: ' + sample(delta.removed, (r) => r.mawb || 'row ' + r._row) : ''].filter(Boolean).join(' · ') });
    try { localStorage.setItem('skynet_mawb_changes', JSON.stringify(log.slice(0, 50))); } catch (e) {}
  }

  /* ------------------------------------------------------------------ */
  /*  Filters                                                            */
  /* ------------------------------------------------------------------ */
  function buildFilterOptions() {
    const sectors = Array.from(groupBy(S.records, (r) => r.sector).entries()).sort((a, b) => b[1].length - a[1].length);
    const flights = flightGroups(S.records).sort((a, b) => a.label.localeCompare(b.label));
    fillSelect('#fSector', [['', 'All Sectors']].concat(sectors.map(([s, rows]) => [s, s + ' (' + rows.length + ')'])), S.filters.sector);
    fillSelect('#fFlight', [['', 'All Flights']].concat(flights.map((f) => [f.key, f.label + ' (' + f.rows.length + ')'])), S.filters.flight);
    const stList = FILTER_STATUSES.concat(S.filters.status && !FILTER_STATUSES.includes(S.filters.status) && BUCKETS.includes(S.filters.status) ? [S.filters.status] : []);
    fillSelect('#fStatus', [['', 'All Status']].concat(stList.map((b) => [b, b])), S.filters.status);
    syncStatusFilterBtn();
    fillSelect('#flightPick', [['', 'All flights']].concat(flights.map((f) => [f.key, f.label])), $('#flightPick').value);
  }
  function fillSelect(sel, pairs, val) {
    const el = $(sel);
    el.innerHTML = pairs.map(([v, l]) => '<option value="' + esc(v) + '">' + esc(l) + '</option>').join('');
    el.value = pairs.some((p) => p[0] === val) ? val : '';
  }
  function flightGroups(rows) {
    const m = groupBy(rows.filter((r) => r.flightKey && r.flightKey !== '—'), (r) => r.flightKey);
    return Array.from(m.entries()).map(([key, rs]) => {
      const counts = {}; rs.forEach((r) => (counts[r.flight] = (counts[r.flight] || 0) + 1));
      const label = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
      return { key, label, rows: rs };
    });
  }

  function readFilterInputs() {
    S.filters.from = $('#fFrom').value ? D.parseDate($('#fFrom').value) : null;
    S.filters.to = $('#fTo').value ? D.parseDate($('#fTo').value) : null;
    S.filters.sector = $('#fSector').value;
    S.filters.flight = $('#fFlight').value;
    S.filters.status = $('#fStatus').value;
    S.filters.mawb = $('#fMawb').value.trim();
  }
  function writeFilterInputs() {
    $('#fFrom').value = isoInput(S.filters.from);
    $('#fTo').value = isoInput(S.filters.to);
    $('#fSector').value = S.filters.sector; $('#fFlight').value = S.filters.flight;
    if (S.filters.status && !Array.from($('#fStatus').options).some((o) => o.value === S.filters.status)) $('#fStatus').add(new Option(S.filters.status, S.filters.status));
    $('#fStatus').value = S.filters.status; $('#fMawb').value = S.filters.mawb;
    syncStatusFilterBtn();
  }
  function passNonDate(r) {
    const f = S.filters;
    if (f.sector && r.sector !== f.sector) return false;
    if (f.flight && r.flightKey !== f.flight) return false;
    if (f.status && r.status !== f.status) return false;
    if (f.mawb) { const q = f.mawb.replace(/[\s-]/g, '').toLowerCase(); if (!r.mawbKey.includes(q)) return false; }
    return true;
  }
  function passDate(r) {
    const f = S.filters;
    if (!f.from && !f.to) return true;
    if (!r.date) return false;
    if (f.from && r.date < f.from) return false;
    if (f.to && r.date > addDays(f.to, 1) - 1) return false;
    return true;
  }
  function applyFilters() {
    S.filteredNoDate = S.records.filter(passNonDate);
    S.filtered = S.filteredNoDate.filter(passDate);
    S.table.page = 1;
    renderChips();
    PAGES.forEach((p) => S.dirty.add(p));
    renderChrome();
    renderPage(S.page);
  }
  function setFilter(patch, goto) {
    Object.assign(S.filters, patch);
    writeFilterInputs();
    applyFilters();
    if (goto) showPage(goto);
  }
  function renderChips() {
    const f = S.filters, chips = [];
    if (f.from || f.to) chips.push(['date', 'Date: ' + (f.from ? fd(f.from) : '…') + ' → ' + (f.to ? fd(f.to) : '…')]);
    if (f.sector) chips.push(['sector', 'Sector: ' + f.sector]);
    if (f.flight) chips.push(['flight', 'Flight: ' + ($('#fFlight').selectedOptions[0] || {}).textContent]);
    if (f.status) chips.push(['status', 'Status: ' + f.status]);
    if (f.mawb) chips.push(['mawb', 'MAWB: ' + f.mawb]);
    $('#filterChips').innerHTML = chips.map(([k, l]) => '<span class="chip" data-k="' + k + '">' + esc(l) + ' ✕</span>').join('') +
      (chips.length ? '<span class="chip" style="background:none">' + nf(S.filtered.length) + ' of ' + nf(S.records.length) + ' records</span>' : '');
  }

  /* ------------------------------------------------------------------ */
  /*  Chrome (header bits shared by every page)                          */
  /* ------------------------------------------------------------------ */
  function renderChrome() {
    const delayed = delayedList(S.filtered);
    const n = delayed.length;
    $('#bellCount').hidden = !n; $('#bellCount').textContent = n > 99 ? '99+' : n;
    $('#navAlertBadge').hidden = !n; $('#navAlertBadge').textContent = n;
  }
  function initials(name) {
    return (name || '?').replace(/\(.*?\)/g, ' ').trim().split(/\s+/).filter((w) => /[A-Za-z0-9\u0900-\u097F]/.test(w)).map((w) => w.replace(/^[^A-Za-z0-9\u0900-\u097F]+/, '')[0]).slice(0, 2).join('').toUpperCase() || '?';   // "Rinki (Admin)" -> "R"
  }
  function avatarHtml(u) {
    if (!u) return '?';
    return u.photo ? '<img src="' + esc(u.photo) + '" alt="" />' : esc(initials(u.name));
  }
  function renderUser() {
    const u = S.user;
    $('#userName').textContent = u ? u.name : 'Guest';
    $('#userRole').textContent = u ? (u.role === 'Admin' ? 'Admin · Full access' : 'Viewer · View only') : 'Not signed in';
    $('#avatar').innerHTML = avatarHtml(u);
    $('#pmAvatar').innerHTML = avatarHtml(u);
    $('#pmName').textContent = u ? u.name : '—';
    $('#pmMobile').textContent = u ? '+91 ' + u.mobile + (u.email ? ' · ' + u.email : '') : '';
    document.body.classList.toggle('is-admin', isAdmin());
    // Open Google Sheet link: Admin only (Viewer ko na dikhe, na link mile)
    const sheetLink = $('#openSheetLink');
    if (isAdmin()) sheetLink.href = 'https://docs.google.com/spreadsheets/d/' + CFG.SPREADSHEET_ID + '/edit#gid=' + CFG.SHEET_GID;
    else sheetLink.removeAttribute('href');
    // Entry Form button: Admin only
    const entryBtn = $('#entryFormBtn');
    if (isAdmin()) { entryBtn.href = 'https://dataanalystskynet.github.io/MAWB-Tracking/'; entryBtn.hidden = false; }
    else { entryBtn.removeAttribute('href'); entryBtn.hidden = true; }
    document.body.classList.toggle('is-viewer', !!u && !isAdmin());
    if (ADMIN_PAGES.includes(S.page) && !isAdmin() && u) showPage('overview');
  }
  function greeting() {
    const h = new Date().getHours();
    const g = h < 12 ? 'Good Morning' : h < 17 ? 'Good Afternoon' : 'Good Evening';
    $('#greeting').textContent = g + (S.user && S.user.name ? ', ' + S.user.name.split(' ')[0] : '') + ' 👋';
  }

  /* ------------------------------------------------------------------ */
  /*  Routing                                                            */
  /* ------------------------------------------------------------------ */
  function showPage(p) {
    if (!PAGES.includes(p)) p = 'overview';
    if (ADMIN_PAGES.includes(p) && !isAdmin()) p = 'overview';   // Viewer: view-only pages
    S.page = p;
    $$('.nav-item').forEach((n) => n.classList.toggle('active', n.dataset.page === p));
    $$('.page').forEach((el) => el.classList.toggle('active', el.id === 'page-' + p));
    $('#filters').hidden = p === 'settings' || p === 'tracking' || p === 'users';
    $('#sidebar').classList.remove('open');
    if (location.hash !== '#' + p) history.replaceState(null, '', '#' + p);
    renderPage(p);
    // bars grow from bottom / donuts spin in every time a page is opened
    requestAnimationFrame(() => setTimeout(() => CK.replay('#page-' + p), 60));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function renderPage(p) {
    if (!S.dirty.has(p) && p !== 'settings' && p !== 'users') return;
    S.dirty.delete(p);
    const fn = { overview: renderOverview, tracking: renderTracking, shipments: renderShipments, sector: renderSector, flight: renderFlight,
                 trend: renderTrend, status: renderStatus, reports: renderReports, alerts: renderAlerts, users: renderUsers, settings: renderSettings }[p];
    try { fn && fn(); } catch (e) { console.error('render ' + p, e); }
    icons();
  }

  /* ------------------------------------------------------------------ */
  /*  OVERVIEW                                                           */
  /* ------------------------------------------------------------------ */
  const KPI_DEF = [
    { k: 'mawb', label: 'Total MAWB', icon: 'file-stack', c: '#3b82f6', c2: '#6366f1', go: 'shipments' },
    { k: 'bags', label: 'Total Final Bags', icon: 'luggage', c: '#06b6d4', c2: '#3b82f6', go: 'shipments' },
    { k: 'weight', label: 'Total Final Weight (KG)', icon: 'weight', c: '#a855f7', c2: '#ec4899', go: 'trend' },
    { k: 'flights', label: 'Total Flights', icon: 'plane', c: '#0ea5e9', c2: '#22d3ee', go: 'flight' },
    { k: 'sectors', label: 'Total Sectors', icon: 'map-pinned', c: '#14b8a6', c2: '#22c55e', go: 'sector' },
    { k: 'transit', label: 'Avg Transit (Hrs)', icon: 'timer', c: '#f43f5e', c2: '#f59e0b', go: 'flight', dec: 1 },
    { k: 'Booked', label: 'Booked', icon: 'notebook-pen', c: SC.Booked, c2: '#94a3b8', status: true },
    { k: 'Accepted', label: 'Accepted', icon: 'badge-check', c: SC.Accepted, c2: '#60a5fa', status: true },
    { k: 'Manifest', label: 'Manifest', icon: 'clipboard-check', c: SC.Manifest, c2: '#6366f1', status: true },
    { k: 'Departed', label: 'Departed', icon: 'plane-takeoff', c: SC.Departed, c2: '#f97316', status: true },
    { k: 'Transit', label: 'Transit', icon: 'plane', c: SC.Transit, c2: '#818cf8', status: true },
    { k: 'Arrived', label: 'Arrived', icon: 'plane-landing', c: SC.Arrived, c2: '#6366f1', status: true },
    { k: 'Delivered', label: 'Delivered', icon: 'package-check', c: SC.Delivered, c2: '#14b8a6', status: true },
    { k: 'Pending', label: 'Pending', icon: 'clock', c: SC.Pending, c2: '#f59e0b', status: true },
    { k: 'Off Load', label: 'Off Load', icon: 'octagon-alert', c: SC['Off Load'], c2: '#f97316', status: true },
    { k: 'Flight Change', label: 'Flight Change', icon: 'repeat', c: SC['Flight Change'], c2: '#f472b6', status: true },
    { k: 'Flight Cancel', label: 'Flight Cancel', icon: 'circle-x', c: SC['Flight Cancel'], c2: '#ef4444', status: true }
  ];

  function renderKpis() {
    const a = agg(S.filtered);
    const box = $('#kpis');
    if (!box.children.length) {
      box.innerHTML = KPI_DEF.map((d) =>
        '<div class="kpi" data-k="' + d.k + '" style="--c:' + d.c + ';--c2:' + d.c2 + ';--c-soft:' + CK.hexA(d.c, .25) + ';--c-line:' + CK.hexA(d.c, .5) + '">' +
        '<div class="k-top"><div class="k-ico"><i data-lucide="' + d.icon + '"></i></div><div><div class="k-lbl">' + d.label + '</div><div class="k-val" data-v="0">0</div></div></div>' +
        '<div class="k-sub"><span class="k-s1"></span><b class="k-s2"></b></div></div>').join('');
      $$('.kpi', box).forEach((el) => {
        tilt(el, 10);
        el.addEventListener('click', () => {
          const d = KPI_DEF.find((x) => x.k === el.dataset.k);
          if (d.status) setFilter({ status: S.filters.status === d.k ? '' : d.k });
          else showPage(d.go);
        });
      });
      icons();
    }
    const totalRec = S.filtered.length;
    KPI_DEF.forEach((d) => {
      const el = $('.kpi[data-k="' + d.k + '"]', box);
      const v = d.status ? a.status[d.k] : a[d.k];
      animateValue($('.k-val', el), v, d.dec || 0);
      el.classList.toggle('active-filter', d.status && S.filters.status === d.k);
      let s1 = '', s2 = '';
      if (d.status) { s1 = 'of ' + nf(totalRec) + ' records'; s2 = pct(v, totalRec).toFixed(1) + '%'; }
      else if (d.k === 'mawb') { s1 = nf(totalRec) + ' sheet rows'; s2 = S.ds && S.ds.duplicates.length ? S.ds.duplicates.length + ' dup.' : ''; }
      else if (d.k === 'bags') { s1 = 'Avg / MAWB'; s2 = nf(a.avgB, 1); }
      else if (d.k === 'weight') { s1 = 'Avg / MAWB'; s2 = nf(a.avgW, 1) + ' kg'; }
      else if (d.k === 'flights') { s1 = 'Unique flight nos.'; s2 = ''; }
      else if (d.k === 'sectors') { s1 = 'Unique sectors'; s2 = ''; }
      else if (d.k === 'transit') { s1 = 'Dep → Arr (local clock times)'; s2 = nf(a.transitN) + ' MAWB'; }
      $('.k-s1', el).textContent = s1; $('.k-s2', el).textContent = s2;
    });
  }

  function rangeFor(key, customFrom, customTo) {
    const t = today();
    const dow = (t.getDay() + 6) % 7; // Monday = 0
    switch (key) {
      case 'today': return [t, t];
      case 'thisWeek': return [addDays(t, -dow), addDays(t, 6 - dow)];
      case 'lastWeek': return [addDays(t, -dow - 7), addDays(t, -dow - 1)];
      case 'thisMonth': return [new Date(t.getFullYear(), t.getMonth(), 1), new Date(t.getFullYear(), t.getMonth() + 1, 0)];
      case 'lastMonth': return [new Date(t.getFullYear(), t.getMonth() - 1, 1), new Date(t.getFullYear(), t.getMonth(), 0)];
      case 'last7': return [addDays(t, -6), t];
      case 'last30': return [addDays(t, -29), t];
      case 'thisYear': return [new Date(t.getFullYear(), 0, 1), new Date(t.getFullYear(), 11, 31)];
      case 'custom': return [customFrom || addDays(t, -29), customTo || t];
      default: return [null, null];
    }
  }

  function dailySeries(rows, from, to) {
    const days = [];
    for (let d = new Date(from); d <= to; d = addDays(d, 1)) days.push(new Date(d));
    const m = groupBy(rows.filter((r) => r.date && r.date >= from && r.date < addDays(to, 1)), (r) => D.dayKey(r.date));
    return days.map((d) => {
      const rs = m.get(D.dayKey(d)) || [];
      return { d, mawb: new Set(rs.map((r) => r.mawbKey || r._id)).size, bags: sum(rs, (r) => r.bags), weight: sum(rs, (r) => r.weight) };
    });
  }

  function renderActivity() {
    const key = $('#activityRange').value;
    $('#activityCustom').hidden = key !== 'custom';
    const [from, to] = rangeFor(key, D.parseDate($('#actFrom').value), D.parseDate($('#actTo').value));
    const series = dailySeries(S.filteredNoDate, from, to);
    const m = S.actMetric;
    const meta = { mawb: ['MAWB', '#3b82f6'], bags: ['Final Bags', '#22d3ee'], weight: ['Final Weight (KG)', '#a855f7'] }[m];
    CK.bar('chActivity', series.map((s) => D.fmtDate(s.d)), series.map((s) => s[m]), { label: meta[0], color: meta[1] });
    const tot = (k) => series.reduce((a, s) => a + s[k], 0);
    const peak = series.reduce((a, s) => (s[m] > (a ? a[m] : -1) ? s : a), null);
    $('#activityStats').innerHTML =
      '<div><small>Range</small><b>' + fd(from) + ' → ' + fd(to) + '</b></div>' +
      '<div><small>MAWB</small><b>' + nf(tot('mawb')) + '</b></div>' +
      '<div><small>Bags</small><b>' + nf(tot('bags')) + '</b></div>' +
      '<div><small>Weight</small><b>' + nf(tot('weight')) + ' kg</b></div>' +
      '<div><small>Peak day (' + meta[0] + ')</small><b>' + (peak && peak[m] ? fd(peak.d) + ' · ' + nf(peak[m]) : '—') + '</b></div>';
  }

  function renderStatusDonut() {
    const a = agg(S.filtered);
    const labels = BUCKETS.filter((b) => a.status[b] > 0);
    const vals = labels.map((b) => a.status[b]);
    CK.doughnut('chStatusDonut', labels, vals, labels.map((b) => SC[b]), { onClick: (l) => setFilter({ status: l }) });
    animateValue($('#donutTotal'), S.filtered.length, 0);
    $('#statusLegend').innerHTML = labels.map((b, i) =>
      '<div class="li" data-s="' + b + '"><span class="sw" style="background:' + SC[b] + '"></span><span>' + b + '</span><span>' + nf(vals[i]) + ' (' + pct(vals[i], S.filtered.length).toFixed(1) + '%)</span></div>').join('') ||
      '<p class="muted">No records</p>';
    $$('#statusLegend .li').forEach((li) => li.addEventListener('click', () => setFilter({ status: li.dataset.s })));
  }

  function renderRecent() {
    const rows = S.filtered.slice().sort(sortByRecent).slice(0, 8);
    $('#recentTable').innerHTML = '<thead><tr><th>Date</th><th>MAWB No.</th><th>Sector</th><th>Flight</th><th class="num">Bags</th><th class="num">Weight</th><th>Status</th><th>Action</th></tr></thead><tbody>' +
      (rows.map((r) => '<tr class="' + (r.isDuplicate ? 'dup' : '') + '"><td>' + fd(r.date) + '</td><td class="mono clickable" data-track="' + esc(r._id) + '">' + esc(r.mawb || '—') + '</td><td>' + esc(r.sector) + '</td><td>' + esc(r.flight) + '</td><td class="num">' + nf(r.bags) + '</td><td class="num">' + nf(r.weight) + '</td><td>' + statusPill(r) + '</td><td><button class="view-btn" data-track="' + esc(r._id) + '">View</button></td></tr>').join('') ||
       '<tr><td colspan="8" class="empty">No shipments for the current filters</td></tr>') + '</tbody>';
  }

  function progressFor(r) {
    if (r.status === 'Arrived' || r.status === 'Delivered') return 1;
    if (r.status === 'Departed' || r.status === 'Transit') {
      if (r.departure && r.arrival && r.arrival > r.departure) {
        const p = (Date.now() - r.departure) / (r.arrival - r.departure);
        return Math.max(0.1, Math.min(0.92, p));
      }
      return 0.5;
    }
    if (r.status === 'Manifest' || r.status === 'Accepted') return 0.03;
    return 0;
  }

  function renderLive() {
    const list = S.filtered.slice().sort(sortByRecent).slice(0, 40);
    if (!list.length) { $('#liveInfo').innerHTML = '<p class="muted">No shipments to track for the current filters.</p>'; $('#globeLabel').textContent = ''; if (Scene3D.Globe.ready) Scene3D.Globe.showRoute('', 0); return; }
    if (!S.liveId || !list.some((r) => r._id === S.liveId)) S.liveId = list[0]._id;
    const r = byId(S.liveId) || list[0];
    let route = null;
    if (Scene3D.Globe.ready) route = Scene3D.Globe.showRoute(r.sector, progressFor(r));
    else route = Scene3D.resolveRoute(r.sector);
    $('#globeLabel').textContent = route ? route.from.code + ' ✈ ' + route.to.code + ' · ' + route.to.name : 'Route not mapped for sector "' + r.sector + '"';
    $('#liveInfo').innerHTML =
      '<div class="live-pick"><select id="livePick">' + list.map((x) => '<option value="' + esc(x._id) + '"' + (x._id === r._id ? ' selected' : '') + '>' + esc((x.mawb || 'Row ' + x._row) + ' · ' + x.sector + ' · ' + fd(x.date)) + '</option>').join('') + '</select><button class="btn btn-ghost" data-track="' + esc(r._id) + '"><i data-lucide="radar"></i></button></div>' +
      '<div class="li-box"><small>MAWB No.</small><b class="mono">' + esc(r.mawb || '—') + '</b></div>' +
      '<div class="li-box"><small>Status</small>' + statusPill(r) + '</div>' +
      '<div class="li-box"><small>Sector / Flight</small><b>' + esc(r.sector) + ' · ' + esc(r.flight) + '</b></div>' +
      '<div class="li-box"><small>Bags / Weight</small><b>' + nf(r.bags) + ' · ' + nf(r.weight) + ' kg</b></div>' +
      '<div class="li-box"><small>Departure</small><b>' + fdep(r) + '</b></div>' +
      '<div class="li-box"><small>Arrival</small><b>' + farr(r) + '</b></div>';
    $('#livePick').addEventListener('change', (e) => { S.liveId = e.target.value; renderLive(); icons(); });
  }

  function insightsData(rows) {
    const a = agg(rows);
    const secs = Array.from(groupBy(rows, (r) => r.sector).entries()).filter(([s]) => s !== '—').map(([s, rs]) => ({ s, ...agg(rs) }));
    const fls = flightGroups(rows).map((f) => ({ s: f.label, key: f.key, ...agg(f.rows) }));
    const months = Array.from(groupBy(rows.filter((r) => r.date), (r) => r.date.getFullYear() * 100 + r.date.getMonth()).entries()).map(([k, rs]) => ({ k, label: D.MON[k % 100] + '-' + String(Math.floor(k / 100)).slice(-2), ...agg(rs) }));
    const top = (arr, f) => arr.slice().sort((x, y) => f(y) - f(x))[0];
    const delPct = secs.filter((s) => s.records >= 5).map((s) => ({ s: s.s, p: pct(s.status.Delivered, s.records), n: s.records }));
    return { a, secs, fls, months, topMawbSec: top(secs, (s) => s.mawb), topWSec: top(secs, (s) => s.weight), topWFl: top(fls, (s) => s.weight), topMonth: top(months, (m) => m.mawb), topDel: top(delPct, (s) => s.p) };
  }

  function renderInsights() {
    const I = insightsData(S.filtered);
    const a = I.a;
    const card = (lbl, val, sub, c) => '<div class="insight" style="--ic:' + CK.hexA(c, .25) + '"><small>' + lbl + '</small><b>' + val + '</b><span>' + sub + '</span></div>';
    if (!S.filtered.length) { $('#insights').innerHTML = '<p class="muted">No records for the current filters.</p>'; $('#topSectors').innerHTML = ''; $('#topFlights').innerHTML = ''; return; }
    $('#insights').innerHTML = [
      I.topMawbSec ? card('Highest MAWB sector', esc(I.topMawbSec.s), nf(I.topMawbSec.mawb) + ' MAWB · ' + pct(I.topMawbSec.mawb, a.mawb).toFixed(1) + '% share', '#3b82f6') : '',
      I.topWSec ? card('Highest cargo weight sector', esc(I.topWSec.s), nf(I.topWSec.weight) + ' kg', '#a855f7') : '',
      I.topWFl ? card('Flight carrying highest weight', esc(I.topWFl.s), nf(I.topWFl.weight) + ' kg · ' + nf(I.topWFl.mawb) + ' MAWB', '#22d3ee') : '',
      I.topMonth ? card('Highest booking month', I.topMonth.label, nf(I.topMonth.mawb) + ' MAWB · ' + nf(I.topMonth.weight) + ' kg', '#f59e0b') : '',
      card('Average weight per MAWB', nf(a.avgW, 1) + ' kg', 'Avg bags/MAWB: ' + nf(a.avgB, 1), '#22c55e'),
      I.topDel && I.topDel.p > 0 ? card('Highest delivered % (≥5 records)', esc(I.topDel.s), I.topDel.p.toFixed(1) + '% delivered', '#22c55e') : card('Highest delivered %', '—', 'No sector has Delivered status yet', '#22c55e'),
      card('Shipment status now', nf(a.status.Arrived) + ' Arrived', nf(a.status.Accepted) + ' Accepted · ' + nf(a.status.Manifest) + ' Manifest · ' + nf(a.status.Departed) + ' Departed · ' + nf(a.status.Transit) + ' Transit · ' + nf(a.status.Delivered) + ' Delivered', '#a855f7'),
      card('Needs attention', nf(a.status['Off Load'] + a.status['Flight Change'] + a.status['Flight Cancel'] + a.status.Pending + a.status.Blank) + ' records', nf(a.status['Off Load']) + ' off load · ' + nf(a.status['Flight Change']) + ' flight change · ' + nf(a.status['Flight Cancel']) + ' flight cancel · ' + nf(a.status.Pending) + ' pending · ' + nf(a.status.Blank) + ' blank', '#ef4444')
    ].join('');
    const rank = (el, arr, valFn, lblFn, click) => {
      const max = arr.length ? valFn(arr[0]) : 1;
      $(el).innerHTML = arr.map((x, i) => '<div class="r" data-v="' + esc(click(x)) + '"><span class="n">' + (i + 1) + '</span><div><b>' + esc(x.s) + '</b><div class="bar"><i style="width:' + pct(valFn(x), max) + '%"></i></div></div><span class="v">' + lblFn(x) + '</span></div>').join('');
    };
    const ts = I.secs.slice().sort((x, y) => y.mawb - x.mawb).slice(0, 5);
    const tf = I.fls.slice().sort((x, y) => y.weight - x.weight).slice(0, 5);
    rank('#topSectors', ts, (x) => x.mawb, (x) => nf(x.mawb) + ' MAWB', (x) => x.s);
    rank('#topFlights', tf, (x) => x.weight, (x) => nf(x.weight) + ' kg', (x) => x.key);
    $$('#topSectors .r').forEach((r) => r.addEventListener('click', () => setFilter({ sector: r.dataset.v }, 'shipments')));
    $$('#topFlights .r').forEach((r) => r.addEventListener('click', () => setFilter({ flight: r.dataset.v }, 'shipments')));
  }

  function renderOverview() {
    renderKpis(); renderActivity(); renderStatusDonut(); renderRecent(); renderLive(); renderInsights();
  }

  /* ------------------------------------------------------------------ */
  /*  SEARCH (global + tracking page)                                    */
  /* ------------------------------------------------------------------ */
  function searchMawb(q, limit) {
    const k = q.replace(/[\s-]/g, '').toLowerCase();
    if (!k) return [];
    const exact = [], starts = [], contains = [];
    S.records.forEach((r) => {
      if (!r.mawbKey) return;
      if (r.mawbKey === k) exact.push(r); else if (r.mawbKey.startsWith(k)) starts.push(r); else if (r.mawbKey.includes(k)) contains.push(r);
    });
    return exact.concat(starts.sort(sortByRecent), contains.sort(sortByRecent)).slice(0, limit || 8);
  }
  function hl(mawb, q) {
    const k = q.replace(/[\s-]/g, '').toLowerCase();
    // highlight on the original string, ignoring dashes/spaces
    let out = '', ki = 0, open = false;
    const s = String(mawb);
    const start = s.replace(/[\s-]/g, '').toLowerCase().indexOf(k);
    let ci = 0;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (/[\s-]/.test(ch)) { out += esc(ch); continue; }
      if (ci === start && k) { out += '<mark>'; open = true; }
      out += esc(ch); ci++;
      if (open && ci === start + k.length) { out += '</mark>'; open = false; }
    }
    void ki;
    return out + (open ? '</mark>' : '');
  }
  function bindSearch(inputSel, boxSel, clearSel, onPick) {
    const inp = $(inputSel), box = $(boxSel), clr = $(clearSel);
    let hi = -1, items = [];
    const close = () => { box.hidden = true; hi = -1; };
    const draw = () => {
      const q = inp.value.trim();
      clr.hidden = !q;
      if (!q) return close();
      items = searchMawb(q, 8);
      box.innerHTML = items.length ? items.map((r, i) => '<button data-id="' + esc(r._id) + '" class="' + (i === hi ? 'hi' : '') + '"><i data-lucide="file-text"></i><span class="m">' + hl(r.mawb, q) + '</span><span class="meta">' + esc(r.sector) + ' · ' + esc(r.flight) + '<br>' + fd(r.date) + ' · ' + esc(r.status) + '</span></button>').join('')
        : '<div class="none">No MAWB matches "' + esc(q) + '"</div>';
      box.hidden = false; icons();
      $$('button', box).forEach((b) => b.addEventListener('mousedown', (e) => { e.preventDefault(); close(); onPick(b.dataset.id); }));
    };
    inp.addEventListener('input', () => { hi = -1; draw(); });
    inp.addEventListener('focus', draw);
    inp.addEventListener('blur', () => setTimeout(close, 150));
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { hi = Math.min(items.length - 1, hi + 1); draw(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { hi = Math.max(0, hi - 1); draw(); e.preventDefault(); }
      else if (e.key === 'Enter') { const r = items[hi >= 0 ? hi : 0]; if (r) { close(); onPick(r._id); } else if (inp.value.trim()) { close(); onPick(null, inp.value.trim()); } }
      else if (e.key === 'Escape') { close(); }
    });
    clr.addEventListener('click', () => { inp.value = ''; clr.hidden = true; close(); inp.focus(); if (inputSel === '#trackSearch') { S.trackId = null; renderTracking(); } });
  }
  function openTrack(id, q) {
    S.trackId = id || null;
    S.trackQuery = q || null;
    const r = id && byId(id);
    if (r) { $('#trackSearch').value = r.mawb; $('#trackSearchClear').hidden = false; }
    S.dirty.add('tracking');
    showPage('tracking');
  }

  /* ------------------------------------------------------------------ */
  /*  TRACKING PAGE                                                      */
  /* ------------------------------------------------------------------ */
  function renderTracking() {
    const out = $('#trackResult');
    if (!S.records.length) { out.innerHTML = ''; return; }
    if (!S.trackId) {
      if (S.trackQuery) { out.innerHTML = '<div class="card glass"><p class="muted">No MAWB found for "<b>' + esc(S.trackQuery) + '</b>". Check the number and try again.</p></div>'; return; }
      const recent = S.records.slice().sort(sortByRecent).slice(0, 12);
      out.innerHTML = '<div class="card glass"><div class="card-head"><h3><i data-lucide="history"></i> Latest MAWBs</h3></div><div class="table-wrap"><table class="tbl"><thead><tr><th>Date</th><th>MAWB No.</th><th>Sector</th><th>Flight</th><th>Status</th></tr></thead><tbody>' +
        recent.map((r) => '<tr><td>' + fd(r.date) + '</td><td class="mono clickable" data-track="' + esc(r._id) + '">' + esc(r.mawb || '—') + '</td><td>' + esc(r.sector) + '</td><td>' + esc(r.flight) + '</td><td>' + statusPill(r) + '</td></tr>').join('') + '</tbody></table></div></div>';
      return;
    }
    const r = byId(S.trackId);
    if (!r) { out.innerHTML = '<div class="card glass"><p class="muted">This record is no longer in the sheet (it may have been deleted). Refresh data.</p></div>'; return; }
    const siblings = r.mawbKey ? S.records.filter((x) => x.mawbKey === r.mawbKey) : [r];
    const idx = FLOW.indexOf(r.status);
    const stepDate = {
      Booked: r.date ? ['Date', r.date] : null,
      Accepted: r.status === 'Accepted' && r.statusDate ? ['Status text', r.statusDate] : null,
      Manifest: r.status === 'Manifest' && r.statusDate ? ['Status text', r.statusDate] : null,
      Transit: r.status === 'Transit' && r.statusDate ? ['Status text', r.statusDate] : null,
      Departed: r.departure ? ['Flight Departure Date', r.departure] : null,
      Arrived: r.arrival ? ['Flight Arrival Date', r.arrival] : null,
      Delivered: r.status === 'Delivered' && r.statusDate ? ['Status text', r.statusDate] : null
    };
    const stIcons = { Booked: 'notebook-pen', Accepted: 'badge-check', Manifest: 'clipboard-check', Departed: 'plane-takeoff', Transit: 'plane', Arrived: 'plane-landing', Delivered: 'package-check' };
    const curIdx = idx >= 0 ? idx : 0;
    const steps = FLOW.map((s, i) => {
      const done = idx >= 0 && i <= idx;
      const sd = stepDate[s];
      let dateTxt = '';
      if (sd) dateTxt = (done ? '' : 'Sched. ') + D.fmtDate(sd[1]) + (sd[1].getHours() || sd[1].getMinutes() ? ' ' + String(sd[1].getHours()).padStart(2, '0') + ':' + String(sd[1].getMinutes()).padStart(2, '0') : '');
      else dateTxt = done ? 'Date not recorded' : '';
      return '<div class="step ' + (done ? 'done ' : '') + (idx >= 0 && i === curIdx ? 'current' : '') + '"><div class="bub"><i data-lucide="' + stIcons[s] + '"></i></div><b>' + s.toUpperCase() + '</b><small title="' + (sd ? 'Source: ' + sd[0] : '') + '">' + dateTxt + '</small></div>';
    }).join('');
    const progW = idx > 0 ? 'calc((100% - 48px) * ' + (idx / (FLOW.length - 1)) + ')' : '0';
    const note = idx < 0
      ? '<div class="banner ' + (r.status === 'Off Load' || r.status === 'Flight Cancel' ? 'err' : 'warn') + '" style="margin-top:12px"><i data-lucide="alert-triangle"></i> Current status text "<b>' + esc(r.statusRaw || 'blank') + '</b>" is not a standard milestone (' + r.status + '). The timeline does not assume any progress.</div>'
      : '';
    out.innerHTML =
      (siblings.length > 1 ? '<div class="banner warn"><i data-lucide="copy"></i> This MAWB appears in ' + siblings.length + ' rows (' + siblings.map((x) => '<a class="clickable" data-track="' + esc(x._id) + '">row ' + x._row + '</a>').join(', ') + ').</div>' : '') +
      '<div class="card glass"><div class="mawb-title"><h2>' + esc(r.mawb || '—') + '</h2>' + statusPill(r) + '<span class="muted">Sheet row ' + r._row + '</span>' +
      (canEdit() ? '<span style="margin-left:auto">Update status: ' + statusCell(r) + '</span>' : '') + '</div>' +
      '<div class="timeline"><div class="prog" style="width:' + progW + '"></div>' + steps + '</div>' + note + '</div>' +
      '<div class="track-grid"><div class="card glass"><div class="card-head"><h3><i data-lucide="info"></i> Shipment Details</h3></div><div class="detail">' +
      [['MAWB Number', esc(r.mawb || '—')], ['Date', fd(r.date)], ['Sector', esc(r.sector)], ['Flight', esc(r.flight)], ['Final Bags', nf(r.bags)], ['Final Weight', nf(r.weight) + ' kg'],
       ['Departure (Date · Time)', fdep(r)], ['Arrival (Date · Time)', farr(r)], ['Transit Time', fhrs(r.transitHrs)], ['Service', esc(r.service || '—')],
       ['Current Status', esc(r.statusRaw || '—') + (r.statusFromRemarks ? ' <small class="muted">(blank — read from Remarks)</small>' : '')], ['Remarks', esc(r.remarks || '—')]].map(([k, v]) => '<div><small>' + k + '</small><b>' + v + '</b></div>').join('') +
      '</div></div><div class="card glass"><div class="card-head"><h3><i data-lucide="history"></i> Status Change History</h3></div><div class="hist" id="trackHist"><p class="muted">' + (S.source === 'apps-script' ? 'Loading…' : 'Available when connected through Apps Script.') + '</p></div></div></div>';
    if (S.source === 'apps-script' && r.mawb) {
      API.history(r.mawb).then((d) => {
        const box = $('#trackHist'); if (!box) return;
        const h = (d && d.history) || [];
        box.innerHTML = h.length ? h.slice().reverse().map((x) => '<div class="h"><b>' + esc(x.from || 'blank') + ' → ' + esc(x.to) + '</b><br><small>' + D.fmtDateTime(D.parseDate(x.at)) + ' · ' + esc(x.by) + ' (' + esc(x.role) + ')</small></div>').join('')
          : '<p class="muted">No status changes recorded from the dashboard yet.</p>';
      }).catch(() => { const box = $('#trackHist'); if (box) box.innerHTML = '<p class="muted">History unavailable.</p>'; });
    }
  }

  /* ------------------------------------------------------------------ */
  /*  ALL SHIPMENTS TABLE                                                */
  /* ------------------------------------------------------------------ */
  const SHIP_COLS = [
    ['date', 'Date'], ['mawb', 'MAWB No.'], ['sector', 'Sector'], ['flight', 'Flight'], ['bags', 'Final Bags', 'num'], ['weight', 'Final Weight', 'num'],
    ['departure', 'Departure (Date · Time)'], ['arrival', 'Arrival (Date · Time)'], ['statusRaw', 'Status'], ['remarks', 'Remarks'], ['_act', 'Action']
  ];
  function cmp(a, b, key) {
    const va = a[key], vb = b[key];
    if (va instanceof Date || vb instanceof Date) return (va ? va.getTime() : -Infinity) - (vb ? vb.getTime() : -Infinity);
    if (typeof va === 'number') return va - vb;
    return String(va || '').localeCompare(String(vb || ''), undefined, { numeric: true });
  }
  function shipRows() {
    const q = S.table.search.trim().toLowerCase();
    let rows = S.filtered;
    if (q) {
      const qk = q.replace(/[\s-]/g, '');
      rows = rows.filter((r) => r.mawbKey.includes(qk) || r.sector.toLowerCase().includes(q) || r.flight.toLowerCase().includes(q) ||
        r.statusRaw.toLowerCase().includes(q) || r.remarks.toLowerCase().includes(q) || fd(r.date).toLowerCase().includes(q));
    }
    const { key, dir } = S.table;
    return rows.slice().sort((a, b) => (cmp(a, b, key) * dir) || ((b._row - a._row)));
  }
  function renderShipments() {
    const rows = shipRows();
    const size = S.table.size, pages = Math.max(1, Math.ceil(rows.length / size));
    S.table.page = Math.min(S.table.page, pages);
    const slice = rows.slice((S.table.page - 1) * size, S.table.page * size);
    $('#shipCount').textContent = '· ' + nf(rows.length) + ' records';
    $('#shipTable').innerHTML = '<thead><tr>' + SHIP_COLS.map(([k, l, c]) => '<th data-k="' + k + '" class="' + (c || '') + '">' + l + (k === S.table.key ? '<span class="arr">' + (S.table.dir > 0 ? '▲' : '▼') + '</span>' : (k !== '_act' ? '<span class="arr">⇅</span>' : '')) + '</th>').join('') + '</tr></thead><tbody>' +
      (slice.map((r) => '<tr class="' + (r.isDuplicate ? 'dup' : '') + '" title="' + (r.isDuplicate ? 'Duplicate MAWB in sheet' : '') + '"><td>' + fd(r.date) + '</td><td class="mono clickable" data-track="' + esc(r._id) + '">' + esc(r.mawb || '—') + '</td><td>' + esc(r.sector) + '</td><td>' + esc(r.flight) + '</td><td class="num">' + nf(r.bags) + '</td><td class="num">' + nf(r.weight) + '</td><td>' + (fdep(r)) + '</td><td>' + (farr(r)) + '</td><td>' + statusCell(r) + '</td><td class="wrap">' + esc(r.remarks) + '</td><td class="act-cell"><button class="view-btn" data-track="' + esc(r._id) + '"><i data-lucide="eye"></i> View</button>' + (canEdit() ? '<button class="row-btn" data-edit="' + esc(r._id) + '" title="Edit row"><i data-lucide="pencil"></i></button><button class="row-btn del" data-del="' + esc(r._id) + '" title="Delete row"><i data-lucide="trash-2"></i></button>' : '') + '</td></tr>').join('') ||
       '<tr><td colspan="11" class="empty">No records match the filters / search</td></tr>') + '</tbody>';
    // pager
    const p = S.table.page;
    let btns = '';
    const win = [1, p - 1, p, p + 1, pages].filter((x, i, a) => x >= 1 && x <= pages && a.indexOf(x) === i).sort((a, b) => a - b);
    let lastN = 0;
    win.forEach((n) => { if (n - lastN > 1) btns += '<span>…</span>'; btns += '<button data-p="' + n + '" class="' + (n === p ? 'on' : '') + '">' + n + '</button>'; lastN = n; });
    $('#shipPager').innerHTML = '<span>Showing ' + (rows.length ? ((p - 1) * size + 1) : 0) + '–' + Math.min(p * size, rows.length) + ' of ' + nf(rows.length) + '</span><div class="pg"><button data-p="' + (p - 1) + '" ' + (p <= 1 ? 'disabled' : '') + '>‹</button>' + btns + '<button data-p="' + (p + 1) + '" ' + (p >= pages ? 'disabled' : '') + '>›</button></div>';
  }

  /* ------------------------------------------------------------------ */
  /*  STATUS UPDATE                                                      */
  /* ------------------------------------------------------------------ */
  async function changeStatus(sel) {
    const rec = byId(sel.dataset.id);
    const newStatus = sel.value;
    if (!rec || !newStatus) return;
    if (String(rec.statusRaw || '').toLowerCase() === newStatus.toLowerCase()) return;
    if (!canEdit()) { toast('You do not have permission to update status.', 'err'); return; }
    const before = { statusRaw: rec.statusRaw, statusText: rec.statusText, statusFromRemarks: rec.statusFromRemarks, status: rec.status, statusDate: rec.statusDate };
    if (!confirm('Change status of MAWB ' + rec.mawb + '\n\n"' + (rec.statusRaw || 'blank') + '"  →  "' + newStatus + '"\n\nThis writes only the Status cell in the Google Sheet.')) { S.dirty.add(S.page); renderPage(S.page); return; }
    // optimistic UI
    rec.statusRaw = newStatus; rec.statusText = newStatus; rec.statusFromRemarks = false; rec.status = D.normStatus(newStatus); rec.statusDate = null;
    PAGES.forEach((p) => S.dirty.add(p)); renderPage(S.page); renderChrome();
    $$('.st-sel[data-id="' + CSS.escape(rec._id) + '"]').forEach((s) => (s.disabled = true));
    try {
      const res = await API.call('updateStatus', { row: rec._row, mawb: rec.mawb, oldStatus: before.statusRaw, newStatus });
      if (!res.ok) throw Object.assign(new Error(res.error || 'Update failed'), { conflict: res.conflict });
      if (res.ver) rec._ver = res.ver;
      if (res.row && res.row !== rec._row) rec._row = res.row;
      toast('<b>Status updated</b><br>' + esc(rec.mawb) + ': ' + esc(before.statusRaw || 'blank') + ' → ' + esc(newStatus) + '<br><small>by ' + esc(res.updatedBy || S.user.name) + ' · ' + D.fmtDateTime(new Date()) + '</small>', 'ok');
      const cache = API.loadCache();
      if (cache) { const row = cache.rows.find((x) => x.row === rec._row); if (row && S.ds.map.status != null) { row.cells[S.ds.map.status] = newStatus; row.ver = rec._ver; API.saveCache(cache); } }
    } catch (e) {
      Object.assign(rec, before);
      PAGES.forEach((p) => S.dirty.add(p)); renderPage(S.page); renderChrome();
      if (e.code === 'AUTH_REQUIRED') sessionExpired();
      else if (e.conflict) toast('<b>Not saved — conflict</b><br>' + esc(e.message), 'warn', { label: 'Refresh now', fn: () => sync(true) });
      else toast('<b>Status not saved</b><br>' + esc(e.message), 'err');
    } finally {
      $$('.st-sel').forEach((s) => (s.disabled = false));
    }
  }

  /* ------------------------------------------------------------------ */
  /*  SECTOR ANALYSIS                                                    */
  /* ------------------------------------------------------------------ */
  function sectorStats(rows) {
    return Array.from(groupBy(rows, (r) => r.sector).entries()).map(([s, rs]) => ({ s, rows: rs, ...agg(rs) })).sort((a, b) => b.mawb - a.mawb || b.records - a.records);
  }
  function monthKeys(rows) {
    const ks = uniq(rows.filter((r) => r.date).map((r) => r.date.getFullYear() * 100 + r.date.getMonth())).sort((a, b) => a - b);
    return ks.map((k) => ({ k, label: D.MON[k % 100] + '-' + String(Math.floor(k / 100)).slice(-2) }));
  }
  function sortableTable(sel, cols, rows, opts) {
    const st = S.sortState[sel] || (S.sortState[sel] = { k: opts.defaultKey, dir: -1 });
    const sorted = rows.slice().sort((a, b) => cmp(a, b, st.k) * st.dir);
    $(sel).innerHTML = '<thead><tr>' + cols.map(([k, l, c]) => '<th data-k="' + k + '" class="' + (c || '') + '">' + l + (k === st.k ? '<span class="arr">' + (st.dir > 0 ? '▲' : '▼') + '</span>' : '') + '</th>').join('') + '</tr></thead><tbody>' +
      (sorted.map((r) => '<tr>' + cols.map(([k, , c, f]) => '<td class="' + (c || '') + '">' + (f ? f(r) : esc(r[k])) + '</td>').join('') + '</tr>').join('') || '<tr><td colspan="' + cols.length + '" class="empty">No data</td></tr>') + '</tbody>';
    $(sel).onclick = (e) => {
      const th = e.target.closest('th'); if (th) { if (st.k === th.dataset.k) st.dir *= -1; else { st.k = th.dataset.k; st.dir = -1; } sortableTable(sel, cols, rows, opts); return; }
      const t = e.target.closest('[data-go]'); if (t && opts.onRow) opts.onRow(t.dataset.go);
    };
  }

  function renderSector() {
    const secs = sectorStats(S.filtered);
    const flat = secs.map((x) => ({ ...x, accepted: x.status.Accepted + x.status.Manifest, departed: x.status.Departed + x.status.Transit, arrived: x.status.Arrived, delivered: x.status.Delivered, other: x.status['Off Load'] + x.status['Flight Change'] + x.status['Flight Cancel'] + x.status.Pending + x.status.Blank + x.status.Booked }));
    sortableTable('#sectorTable', [
      ['s', 'Sector', '', (r) => '<span class="clickable" data-go="' + esc(r.s) + '">' + esc(r.s) + '</span>'],
      ['mawb', 'Total MAWB', 'num', (r) => nf(r.mawb)], ['bags', 'Final Bags', 'num', (r) => nf(r.bags)], ['weight', 'Final Weight', 'num', (r) => nf(r.weight)],
      ['flights', 'Flights', 'num', (r) => nf(r.flights)], ['avgW', 'Avg Wt / MAWB', 'num', (r) => nf(r.avgW, 1)], ['avgB', 'Avg Bags / MAWB', 'num', (r) => nf(r.avgB, 1)],
      ['accepted', 'Accepted / Manifest', 'num', (r) => nf(r.accepted)], ['departed', 'Departed', 'num', (r) => nf(r.departed)], ['arrived', 'Arrived', 'num', (r) => nf(r.arrived)],
      ['delivered', 'Delivered', 'num', (r) => nf(r.delivered)], ['other', 'Other', 'num', (r) => nf(r.other)]
    ], flat, { defaultKey: 'mawb', onRow: (s) => setFilter({ sector: s }, 'shipments') });

    const go = (s) => setFilter({ sector: s }, 'shipments');
    const top = secs.slice(0, 20);
    CK.bar('chSecMawb', top.map((x) => x.s), top.map((x) => x.mawb), { label: 'MAWB', color: '#3b82f6', onClick: go });
    const byW = secs.slice().sort((a, b) => b.weight - a.weight).slice(0, 20);
    CK.bar('chSecWeight', byW.map((x) => x.s), byW.map((x) => x.weight), { label: 'Weight (KG)', color: '#a855f7', onClick: go });
    const byB = secs.slice().sort((a, b) => b.bags - a.bags).slice(0, 20);
    CK.bar('chSecBags', byB.map((x) => x.s), byB.map((x) => x.bags), { label: 'Bags', color: '#22d3ee', onClick: go });
    const d10 = secs.slice(0, 9), rest = secs.slice(9);
    const dl = d10.map((x) => x.s).concat(rest.length ? ['Others'] : []);
    CK.doughnut('chSecDonut', dl, d10.map((x) => x.mawb).concat(rest.length ? [sum(rest, (x) => x.mawb)] : []), dl.map((_, i) => CK.PALETTE[i % CK.PALETTE.length]), { legend: true, cutout: '58%', onClick: (l) => l !== 'Others' && go(l) });

    const mk = monthKeys(S.filtered);
    const top6 = secs.slice(0, 6);
    const series = (f) => top6.map((x) => { const g = groupBy(x.rows.filter((r) => r.date), (r) => r.date.getFullYear() * 100 + r.date.getMonth()); return { label: x.s, data: mk.map((m) => (g.get(m.k) ? f(agg(g.get(m.k))) : 0)) }; });
    CK.line('chSecWeightTrend', mk.map((m) => m.label), series((a) => a.weight));
    CK.line('chSecMawbTrend', mk.map((m) => m.label), series((a) => a.mawb));
    const maxOf = (f) => Math.max(1, ...top6.map(f));
    CK.radar('chSecRadar', ['MAWB', 'Weight', 'Bags', 'Flights', 'Avg Wt/MAWB', 'Arrived+Delivered %'],
      top6.map((x) => ({ label: x.s, data: [x.mawb / maxOf((y) => y.mawb) * 100, x.weight / maxOf((y) => y.weight) * 100, x.bags / maxOf((y) => y.bags) * 100, x.flights / maxOf((y) => y.flights) * 100, x.avgW / maxOf((y) => y.avgW) * 100, pct(x.status.Arrived + x.status.Delivered, x.records)] })));
    const top15 = secs.slice(0, 15);
    CK.stacked('chSecStatus', top15.map((x) => x.s), BUCKETS.filter((b) => top15.some((x) => x.status[b])).map((b) => ({ label: b, data: top15.map((x) => x.status[b]), color: SC[b] })), { onClick: go });
  }

  /* ------------------------------------------------------------------ */
  /*  FLIGHT ANALYSIS                                                    */
  /* ------------------------------------------------------------------ */
  function renderFlight() {
    const pick = $('#flightPick').value;
    const rows = pick ? S.filtered.filter((r) => r.flightKey === pick) : S.filtered;
    const fls = flightGroups(rows).map((f) => {
      const a = agg(f.rows);
      const secs = Array.from(groupBy(f.rows, (r) => r.sector).entries()).sort((x, y) => y[1].length - x[1].length).map((x) => x[0]);
      const deps = f.rows.map((r) => r.departure).filter(Boolean).sort((x, y) => x - y);
      const arrs = f.rows.map((r) => r.arrival).filter(Boolean).sort((x, y) => x - y);
      return { ...f, ...a, sector: secs.slice(0, 3).join(', ') + (secs.length > 3 ? ' +' + (secs.length - 3) : ''), firstDep: deps[0] || null, lastDep: deps[deps.length - 1] || null, lastArr: arrs[arrs.length - 1] || null };
    }).sort((a, b) => b.mawb - a.mawb);
    const pill = (b, n) => n ? '<span class="pill" style="color:' + SC[b] + ';border-color:' + CK.hexA(SC[b], .4) + ';padding:1px 7px;margin-right:3px">' + ({ 'Flight Change': 'F.Chg', 'Flight Cancel': 'F.Cxl' }[b] || b.slice(0, 3)) + ' ' + n + '</span>' : '';
    sortableTable('#flightTable', [
      ['label', 'Flight Number', '', (r) => '<span class="clickable" data-go="' + esc(r.key) + '">' + esc(r.label) + '</span>'], ['sector', 'Sector', '', (r) => esc(r.sector)],
      ['mawb', 'Total MAWB', 'num', (r) => nf(r.mawb)], ['bags', 'Total Bags', 'num', (r) => nf(r.bags)], ['weight', 'Total Weight', 'num', (r) => nf(r.weight)],
      ['lastDep', 'Departure (first → last)', '', (r) => r.firstDep ? fd(r.firstDep) + (r.lastDep - r.firstDep ? ' → ' + fd(r.lastDep) : '') : '—'], ['lastArr', 'Latest Arrival', '', (r) => fd(r.lastArr)],
      ['records', 'Status Distribution', '', (r) => BUCKETS.map((b) => pill(b, r.status[b])).join('')]
    ], fls, { defaultKey: 'mawb', onRow: (k) => setFilter({ flight: k }, 'shipments') });

    const n = Number($('#flightTopN').value);
    const go = (label) => { const f = fls.find((x) => x.label === label); if (f) setFilter({ flight: f.key }, 'shipments'); };
    const topM = fls.slice(0, n);
    CK.bar('chFlMawb', topM.map((x) => x.label), topM.map((x) => x.mawb), { label: 'MAWB', color: '#3b82f6', onClick: go });
    const topW = fls.slice().sort((a, b) => b.weight - a.weight).slice(0, n);
    CK.bar('chFlWeight', topW.map((x) => x.label), topW.map((x) => x.weight), { label: 'Weight (KG)', color: '#a855f7', horizontal: true, onClick: go });
    const topB = fls.slice().sort((a, b) => b.bags - a.bags).slice(0, n);
    CK.bar('chFlBags', topB.map((x) => x.label), topB.map((x) => x.bags), { label: 'Bags', color: '#22d3ee', onClick: go });
    CK.stacked('chFlStatus', topM.map((x) => x.label), BUCKETS.filter((b) => topM.some((x) => x.status[b])).map((b) => ({ label: b, data: topM.map((x) => x.status[b]), color: SC[b] })), { onClick: go });
    const trend = (field, id, color) => {
      const ds = rows.map((r) => r[field]).filter(Boolean);
      if (!ds.length) { CK.line(id, [], [{ label: 'MAWB', data: [] }]); return; }
      const min = D.startOfDay(new Date(Math.min(...ds))), max = D.startOfDay(new Date(Math.max(...ds)));
      const span = Math.round((max - min) / 864e5);
      const g = groupBy(rows.filter((r) => r[field]), (r) => D.dayKey(r[field]));
      const labels = [], vals = [], wts = [];
      if (span > 120) { // monthly when range is long
        const mg = groupBy(rows.filter((r) => r[field]), (r) => r[field].getFullYear() * 100 + r[field].getMonth());
        Array.from(mg.keys()).sort((a, b) => a - b).forEach((k) => { labels.push(D.MON[k % 100] + '-' + String(Math.floor(k / 100)).slice(-2)); vals.push(mg.get(k).length); wts.push(sum(mg.get(k), (r) => r.weight)); });
      } else {
        for (let d = min; d <= max; d = addDays(d, 1)) { const rs = g.get(D.dayKey(d)) || []; labels.push(D.fmtDate(d)); vals.push(rs.length); wts.push(sum(rs, (r) => r.weight)); }
      }
      CK.line(id, labels, [{ label: 'MAWB', data: vals, color }, { label: 'Weight (KG)', data: wts, color: '#a855f7', yAxisID: 'y1' }], { dualAxis: true, area: true });
    };
    trend('departure', 'chFlDep', '#f59e0b');
    trend('arrival', 'chFlArr', '#22c55e');
  }

  /* ------------------------------------------------------------------ */
  /*  TREND ANALYSIS                                                     */
  /* ------------------------------------------------------------------ */
  function periodKey(d, g) {
    if (g === 'day') return D.dayKey(d);
    if (g === 'week') { const mon = addDays(D.startOfDay(d), -((d.getDay() + 6) % 7)); return D.dayKey(mon); }
    if (g === 'month') return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
    return String(d.getFullYear());
  }
  function periodLabel(k, g) {
    if (g === 'day') return D.fmtDate(D.parseDate(k));
    if (g === 'week') return 'Wk ' + D.fmtDate(D.parseDate(k));
    if (g === 'month') { const [y, m] = k.split('-'); return D.MON[+m - 1] + '-' + y.slice(-2); }
    return k;
  }
  function periods(rows, g) {
    const dated = rows.filter((r) => r.date);
    if (!dated.length) return [];
    const m = groupBy(dated, (r) => periodKey(r.date, g));
    // continuous axis (fill gaps) for day/week/month
    const keys = Array.from(m.keys()).sort();
    let all = keys;
    if (g !== 'year' && keys.length) {
      all = [];
      const first = D.parseDate(g === 'month' ? keys[0] + '-01' : keys[0]);
      const last = D.parseDate(g === 'month' ? keys[keys.length - 1] + '-01' : keys[keys.length - 1]);
      for (let d = first; d <= last; d = g === 'day' ? addDays(d, 1) : g === 'week' ? addDays(d, 7) : new Date(d.getFullYear(), d.getMonth() + 1, 1)) all.push(periodKey(d, g));
    }
    return all.map((k) => ({ k, label: periodLabel(k, g), rows: m.get(k) || [], ...agg(m.get(k) || []) }));
  }
  function renderTrend() {
    const g = S.trendGran;
    const P = periods(S.filtered, g);
    const L = P.map((p) => p.label);
    const gname = { day: 'Daily', week: 'Weekly', month: 'Monthly', year: 'Yearly' }[g];
    $('#tTitle1').textContent = gname + ' MAWB Count';
    $('#tTitle2').textContent = gname + ' Final Bags';
    $('#tTitle3').textContent = gname + ' Final Weight (KG) — Area';
    $('#tTitle4').textContent = gname + ' Shipment Status — Stacked';
    $('#tTitle6').textContent = gname + ' Growth % vs previous period (MAWB)';
    CK.line('chTrMawb', L, [{ label: 'MAWB', data: P.map((p) => p.mawb), color: '#3b82f6' }]);
    CK.bar('chTrBags', L, P.map((p) => p.bags), { label: 'Bags', color: '#22d3ee' });
    CK.line('chTrWeight', L, [{ label: 'Weight (KG)', data: P.map((p) => p.weight), color: '#a855f7' }], { area: true });
    CK.stacked('chTrStatus', L, BUCKETS.filter((b) => P.some((p) => p.status[b])).map((b) => ({ label: b, data: P.map((p) => p.status[b]), color: SC[b] })));
    const growth = P.map((p, i) => (i && P[i - 1].mawb ? +(((p.mawb - P[i - 1].mawb) / P[i - 1].mawb) * 100).toFixed(1) : null));
    CK.set('chTrGrowth', 'bar', { labels: L, datasets: [{ label: 'Growth %', data: growth, backgroundColor: growth.map((v) => (v == null ? 'transparent' : v >= 0 ? 'rgba(34,197,94,.75)' : 'rgba(239,68,68,.75)')), maxBarThickness: 30 }] },
      { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ' ' + (c.parsed.y == null ? 'n/a' : c.parsed.y + '%') } } }, scales: { x: { grid: { display: false }, ticks: { autoSkip: true, maxTicksLimit: 16 } }, y: { ticks: { callback: (v) => v + '%' } } } });

    // monthly comparison per year
    const years = uniq(S.filtered.filter((r) => r.date).map((r) => r.date.getFullYear())).sort();
    CK.grouped('chTrMonthCmp', D.MON, years.map((y, i) => ({ label: String(y), color: CK.PALETTE[i % CK.PALETTE.length], data: D.MON.map((_, mi) => new Set(S.filtered.filter((r) => r.date && r.date.getFullYear() === y && r.date.getMonth() === mi).map((r) => r.mawbKey || r._id)).size) })));

    // KPIs
    const nonEmpty = P.filter((p) => p.records);
    const best = nonEmpty.slice().sort((a, b) => b.mawb - a.mawb)[0];
    const bestW = nonEmpty.slice().sort((a, b) => b.weight - a.weight)[0];
    const last = P[P.length - 1], prev = P[P.length - 2];
    const gr = last && prev && prev.mawb ? ((last.mawb - prev.mawb) / prev.mawb * 100) : null;
    $('#trendKpis').innerHTML =
      '<div class="tk"><small>Periods with shipments</small><b>' + nf(nonEmpty.length) + ' / ' + nf(P.length) + '</b></div>' +
      '<div class="tk"><small>Avg MAWB per ' + g + '</small><b>' + nf(P.length ? agg(S.filtered).mawb / P.length : 0, 1) + '</b></div>' +
      '<div class="tk"><small>Highest MAWB ' + g + '</small><b>' + (best ? best.label + ' · ' + nf(best.mawb) : '—') + '</b></div>' +
      '<div class="tk"><small>Highest weight ' + g + '</small><b>' + (bestW ? bestW.label + ' · ' + nf(bestW.weight) + ' kg' : '—') + '</b></div>' +
      '<div class="tk"><small>Latest vs previous ' + g + '</small><b class="' + (gr == null ? '' : gr >= 0 ? 'up' : 'down') + '">' + (gr == null ? '—' : (gr >= 0 ? '▲ ' : '▼ ') + Math.abs(gr).toFixed(1) + '%') + '</b></div>';

    // monthly table
    const MP = periods(S.filtered, 'month');
    const bestM = MP.slice().sort((a, b) => b.mawb - a.mawb)[0];
    const g2 = (a, b) => (b ? ((a - b) / b * 100) : null);
    const gcell = (v) => v == null ? '<td class="num muted">—</td>' : '<td class="num ' + (v >= 0 ? 'up' : 'down') + '">' + (v >= 0 ? '▲ ' : '▼ ') + Math.abs(v).toFixed(1) + '%</td>';
    $('#monthTable').innerHTML = '<thead><tr><th>Month</th><th class="num">MAWB</th><th class="num">Final Bags</th><th class="num">Final Weight</th><th class="num">Avg Wt / MAWB</th><th class="num">MoM MAWB</th><th class="num">MoM Weight</th></tr></thead><tbody>' +
      (MP.map((p, i) => '<tr><td>' + p.label + (bestM && p.k === bestM.k ? ' <span class="tag tag-green">Highest</span>' : '') + '</td><td class="num">' + nf(p.mawb) + '</td><td class="num">' + nf(p.bags) + '</td><td class="num">' + nf(p.weight) + '</td><td class="num">' + nf(p.avgW, 1) + '</td>' +
        gcell(i ? g2(p.mawb, MP[i - 1].mawb) : null) + gcell(i ? g2(p.weight, MP[i - 1].weight) : null) + '</tr>').reverse().join('') || '<tr><td colspan="7" class="empty">No dated records</td></tr>') + '</tbody>';

    // yearly sector table
    const secs = sectorStats(S.filtered).slice(0, 25);
    $('#yearSectorTable').innerHTML = '<thead><tr><th>Sector</th>' + years.map((y) => '<th class="num">' + y + ' MAWB</th><th class="num">' + y + ' Weight</th>').join('') + '</tr></thead><tbody>' +
      (secs.map((s) => '<tr><td>' + esc(s.s) + '</td>' + years.map((y) => { const a = agg(s.rows.filter((r) => r.date && r.date.getFullYear() === y)); return '<td class="num">' + nf(a.mawb) + '</td><td class="num">' + nf(a.weight) + '</td>'; }).join('') + '</tr>').join('') || '<tr><td class="empty">No data</td></tr>') + '</tbody>';
  }

  /* ------------------------------------------------------------------ */
  /*  STATUS ANALYSIS                                                    */
  /* ------------------------------------------------------------------ */
  function renderStatus() {
    const a = agg(S.filtered), tot = S.filtered.length;
    $('#statusCards').innerHTML = BUCKETS.map((b) => '<div class="sc" data-s="' + b + '" style="--c:' + SC[b] + '"><small>' + b + '</small><b>' + nf(a.status[b]) + '</b><span class="pct">' + pct(a.status[b], tot).toFixed(1) + '%</span></div>').join('');
    $$('#statusCards .sc').forEach((c) => c.addEventListener('click', () => setFilter({ status: c.dataset.s }, 'shipments')));
    const present = BUCKETS.filter((b) => a.status[b]);
    CK.doughnut('chStDonut', present, present.map((b) => a.status[b]), present.map((b) => SC[b]), { legend: true, cutout: '62%', onClick: (l) => setFilter({ status: l }) });
    const byS = groupBy(S.filtered, (r) => r.status);
    CK.bar('chStWeight', present, present.map((b) => sum(byS.get(b) || [], (r) => r.weight)), { label: 'Weight (KG)', colors: present.map((b) => SC[b]) });
    CK.bar('chStMawb', present, present.map((b) => new Set((byS.get(b) || []).map((r) => r.mawbKey || r._id)).size), { label: 'MAWB', colors: present.map((b) => SC[b]) });
    const mk = monthKeys(S.filtered);
    const mg = groupBy(S.filtered.filter((r) => r.date), (r) => r.date.getFullYear() * 100 + r.date.getMonth());
    CK.line('chStTrend', mk.map((m) => m.label), present.map((b) => ({ label: b, color: SC[b], data: mk.map((m) => (mg.get(m.k) || []).filter((r) => r.status === b).length) })));
    const secs = sectorStats(S.filtered).slice(0, 20);
    CK.stacked('chStSector', secs.map((x) => x.s), present.map((b) => ({ label: b, data: secs.map((x) => x.status[b]), color: SC[b] })), { onClick: (s) => setFilter({ sector: s }, 'shipments') });
    const raw = Array.from(groupBy(S.filtered, (r) => r.statusRaw.toLowerCase().replace(/\s+/g, ' ').trim()).entries()).map(([k, rs]) => ({ k, text: rs[0].statusRaw || '(blank)', bucket: rs[0].status, n: rs.length })).sort((x, y) => y.n - x.n);
    $('#statusMapTable').innerHTML = '<thead><tr><th>Status text in sheet</th><th>Counted as</th><th class="num">Records</th></tr></thead><tbody>' +
      raw.slice(0, 60).map((x) => '<tr><td class="wrap">' + esc(x.text) + '</td><td>' + statusPill({ status: x.bucket }) + '</td><td class="num">' + nf(x.n) + '</td></tr>').join('') +
      (raw.length > 60 ? '<tr><td colspan="3" class="muted">+ ' + (raw.length - 60) + ' more distinct texts</td></tr>' : '') + '</tbody>';
  }

  /* ------------------------------------------------------------------ */
  /*  ALERTS                                                             */
  /* ------------------------------------------------------------------ */
  function delayedList(rows) {
    const t = today();
    const kw = CFG.CONFIRMED_DELAY_KEYWORDS;
    const out = [];
    rows.forEach((r) => {
      if (r.status === 'Arrived' || r.status === 'Delivered') return;
      const text = (r.statusRaw + ' ' + r.remarks).toLowerCase();
      const confirmed = kw.some((k) => text.includes(k));
      const overdue = r.arrival && D.startOfDay(r.arrival) < t;
      if (confirmed || overdue) out.push({ r, type: confirmed ? 'Confirmed' : 'Estimated', days: r.arrival ? Math.round((t - D.startOfDay(r.arrival)) / 864e5) : null });
    });
    return out.sort((a, b) => (b.days || 0) - (a.days || 0));
  }
  function renderAlerts() {
    const all = delayedList(S.filtered);
    const list = S.delayTab === 'all' ? all : all.filter((x) => x.type.toLowerCase() === S.delayTab);
    $$('#delayTabs button').forEach((b) => { const n = b.dataset.d === 'all' ? all.length : all.filter((x) => x.type.toLowerCase() === b.dataset.d).length; b.textContent = b.dataset.d[0].toUpperCase() + b.dataset.d.slice(1) + ' (' + n + ')'; });
    $('#delayTable').innerHTML = '<thead><tr><th>Type</th><th>MAWB No.</th><th>Sector</th><th>Flight</th><th>Expected Arrival</th><th class="num">Days past</th><th>Current Status</th></tr></thead><tbody>' +
      (list.map((x) => '<tr><td>' + (x.type === 'Confirmed' ? '<span class="tag tag-red">Confirmed</span>' : '<span class="tag tag-amber">Estimated</span>') + '</td><td class="mono clickable" data-track="' + esc(x.r._id) + '">' + esc(x.r.mawb || '—') + '</td><td>' + esc(x.r.sector) + '</td><td>' + esc(x.r.flight) + '</td><td>' + farr(x.r) + '</td><td class="num">' + (x.days == null ? '—' : x.days) + '</td><td>' + statusPill(x.r) + '<span class="raw-status">' + esc(x.r.statusRaw) + '</span></td></tr>').join('') ||
       '<tr><td colspan="7" class="empty">No delayed shipments 🎉</td></tr>') + '</tbody>';
    const dups = (S.ds ? S.ds.duplicates : []).filter((d) => S.filtered.some((r) => r.mawbKey === d.mawbKey));
    $('#dupTable').innerHTML = '<thead><tr><th>MAWB No.</th><th class="num">Rows</th><th>Sheet rows</th></tr></thead><tbody>' +
      (dups.map((d) => { const r = S.records.find((x) => x.mawbKey === d.mawbKey); return '<tr><td class="mono clickable" data-track="' + esc(r._id) + '">' + esc(r.mawb) + '</td><td class="num">' + d.count + '</td><td>' + d.rows.join(', ') + '</td></tr>'; }).join('') || '<tr><td colspan="3" class="empty">No duplicate MAWB numbers</td></tr>') +
      '</tbody>' + (S.ds && S.ds.exactDupes ? '<caption class="muted small-note" style="caption-side:bottom;text-align:left;padding:8px">' + S.ds.exactDupes + ' fully identical row(s) were ignored to avoid double counting.</caption>' : '');
    const issues = S.ds ? S.ds.issues : [];
    const byType = Array.from(groupBy(issues, (i) => i.type).entries());
    $('#issueTable').innerHTML = '<thead><tr><th>Check</th><th class="num">Rows</th><th>Examples</th></tr></thead><tbody>' +
      (byType.map(([t, is]) => '<tr><td>' + esc(t) + '</td><td class="num">' + is.length + '</td><td class="wrap">' + is.slice(0, 4).map((i) => 'Row ' + i.row + (i.mawb ? ' (' + esc(i.mawb) + ')' : '') + ': ' + esc(i.detail)).join('<br>') + '</td></tr>').join('') || '<tr><td colspan="3" class="empty">All checks passed</td></tr>') + '</tbody>';
    let log = []; try { log = JSON.parse(localStorage.getItem('skynet_mawb_changes') || '[]'); } catch (e) {}
    $('#changeLog').innerHTML = log.length ? log.map((c) => '<div class="c"><b>' + esc(c.msg) + '</b> <small>· ' + D.fmtDateTime(new Date(c.at)) + '</small><br><small>' + esc(c.detail) + '</small></div>').join('') : '<p class="muted">No changes detected between syncs yet. Changes (new / updated / deleted rows) appear here after each refresh.</p>';
  }

  /* ------------------------------------------------------------------ */
  /*  REPORTS                                                            */
  /* ------------------------------------------------------------------ */
  const REPORTS = {
    daily: { t: 'Daily Shipment Report', i: 'calendar-days', d: 'Per day: MAWB, bags, weight and status counts', f: () => {
      const P = periods(S.filtered, 'day').filter((p) => p.records);
      return { cols: ['Date', 'MAWB', 'Final Bags', 'Final Weight (KG)', 'Accepted / Manifest', 'Departed / Transit', 'Arrived', 'Delivered', 'Other'], rows: P.reverse().map((p) => [p.label, p.mawb, p.bags, p.weight, p.status.Accepted + p.status.Manifest, p.status.Departed + p.status.Transit, p.status.Arrived, p.status.Delivered, p.status.Booked + p.status['Off Load'] + p.status['Flight Change'] + p.status['Flight Cancel'] + p.status.Pending + p.status.Blank]) };
    } },
    datewise: { t: 'Date-wise MAWB Report', i: 'list-ordered', d: 'Every MAWB ordered by booking date', f: () => ({
      cols: ['Date', 'MAWB No.', 'Sector', 'Flight', 'Final Bags', 'Final Weight', 'Status'],
      rows: S.filtered.slice().sort(sortByRecent).map((r) => [fd(r.date), r.mawb, r.sector, r.flight, r.bags, r.weight, r.statusRaw]) }) },
    sector: { t: 'Sector-wise Report', i: 'map-pinned', d: 'MAWB, bags, weight, averages & status by sector', f: () => ({
      cols: ['Sector', 'Total MAWB', 'Final Bags', 'Final Weight', 'Flights', 'Avg Wt/MAWB', 'Avg Bags/MAWB', 'Accepted / Manifest', 'Departed / Transit', 'Arrived', 'Delivered'],
      rows: sectorStats(S.filtered).map((s) => [s.s, s.mawb, s.bags, s.weight, s.flights, +s.avgW.toFixed(1), +s.avgB.toFixed(1), s.status.Accepted + s.status.Manifest, s.status.Departed + s.status.Transit, s.status.Arrived, s.status.Delivered]) }) },
    flight: { t: 'Flight-wise Report', i: 'plane', d: 'MAWB, bags and weight per flight number', f: () => ({
      cols: ['Flight', 'Sectors', 'Total MAWB', 'Final Bags', 'Final Weight', 'Arrived', 'Delivered'],
      rows: flightGroups(S.filtered).map((f) => { const a = agg(f.rows); return [f.label, uniq(f.rows.map((r) => r.sector)).join(', '), a.mawb, a.bags, a.weight, a.status.Arrived, a.status.Delivered]; }).sort((a, b) => b[2] - a[2]) }) },
    status: { t: 'Status-wise Report', i: 'pie-chart', d: 'Counts, % share, bags and weight by status', f: () => {
      const a = agg(S.filtered), g = groupBy(S.filtered, (r) => r.status);
      return { cols: ['Status', 'Records', '% Share', 'Final Bags', 'Final Weight'], rows: BUCKETS.map((b) => [b, a.status[b], +pct(a.status[b], S.filtered.length).toFixed(1), sum(g.get(b) || [], (r) => r.bags), sum(g.get(b) || [], (r) => r.weight)]) };
    } },
    monthly: { t: 'Monthly Trend Report', i: 'trending-up', d: 'Monthly MAWB, bags, weight with MoM growth', f: () => {
      const P = periods(S.filtered, 'month');
      return { cols: ['Month', 'MAWB', 'Final Bags', 'Final Weight', 'MoM MAWB %', 'MoM Weight %'], rows: P.map((p, i) => [p.label, p.mawb, p.bags, p.weight, i && P[i - 1].mawb ? +((p.mawb - P[i - 1].mawb) / P[i - 1].mawb * 100).toFixed(1) : '', i && P[i - 1].weight ? +((p.weight - P[i - 1].weight) / P[i - 1].weight * 100).toFixed(1) : '']) };
    } },
    weight: { t: 'Weight Analysis Report', i: 'weight', d: 'MAWBs by weight band, share of total weight', f: () => {
      const bands = [[0, 100], [100, 250], [250, 500], [500, 1000], [1000, 2000], [2000, Infinity]];
      const tw = sum(S.filtered, (r) => r.weight);
      return { cols: ['Weight band (KG)', 'Records', 'Final Bags', 'Total Weight', '% of Weight', 'Avg Wt / Bag'], rows: bands.map(([lo, hi]) => { const rs = S.filtered.filter((r) => r.weight >= lo && r.weight < hi); const b = sum(rs, (r) => r.bags), w = sum(rs, (r) => r.weight); return [(hi === Infinity ? lo + '+' : lo + '–' + hi), rs.length, b, w, +pct(w, tw).toFixed(1), b ? +(w / b).toFixed(1) : 0]; }) };
    } },
    complete: { t: 'Complete MAWB Report', i: 'database', d: 'All sheet columns (original values, dates as DD-MMM-YY)', f: () => {
      const H = S.ds.headers, map = S.ds.map;
      const dateIdx = new Set([map.date, map.departure, map.arrival].filter((x) => x != null));
      const keep = H.map((h, i) => i).filter((i) => String(H[i]).trim());
      return { cols: ['Sheet Row'].concat(keep.map((i) => H[i])), rows: S.filtered.slice().sort(sortByRecent).map((r) => [r._row].concat(keep.map((i) => { const v = r._cells[i]; if (dateIdx.has(i)) { const d = D.parseDate(v); return d ? D.fmtDate(d) + (/\d{1,2}:\d{2}/.test(String(v)) ? ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') : '') : v; } return v; }))) };
    } }
  };
  function renderReports() {
    $('#reportScope').textContent = 'Exports respect active filters · ' + nf(S.filtered.length) + ' records';
    $('#reportList').innerHTML = Object.entries(REPORTS).map(([k, r]) => '<div class="rep ' + (k === S.reportSel ? 'sel' : '') + '" data-r="' + k + '"><h4><i data-lucide="' + r.i + '"></i> ' + r.t + '</h4><p>' + r.d + '</p><div class="acts"><button data-x="xlsx"><i data-lucide="file-spreadsheet"></i> Excel</button><button data-x="csv"><i data-lucide="file-text"></i> CSV</button><button data-x="pdf"><i data-lucide="file-down"></i> PDF</button><button data-x="view"><i data-lucide="eye"></i> Preview</button></div></div>').join('');
    previewReport(S.reportSel);
  }
  function previewReport(k) {
    S.reportSel = k;
    $$('.rep').forEach((el) => el.classList.toggle('sel', el.dataset.r === k));
    const R = REPORTS[k], data = R.f();
    $('#reportPreviewTitle').innerHTML = '<i data-lucide="eye"></i> Preview — ' + R.t + ' <small class="muted">(' + nf(data.rows.length) + ' rows' + (data.rows.length > 200 ? ', first 200 shown' : '') + ')</small>';
    $('#reportPreview').innerHTML = '<thead><tr>' + data.cols.map((c) => '<th>' + esc(c) + '</th>').join('') + '</tr></thead><tbody>' + (data.rows.slice(0, 200).map((r) => '<tr>' + r.map((v) => '<td class="' + (typeof v === 'number' ? 'num' : '') + '">' + (typeof v === 'number' ? nf(v, 1) : esc(v)) + '</td>').join('') + '</tr>').join('') || '<tr><td class="empty">No rows</td></tr>') + '</tbody>';
    icons();
  }
  function fileStamp() { return D.fmtDate(new Date()); }
  async function exportReport(k, fmt) {
    const R = REPORTS[k], data = R.f();
    const name = 'SKYNET_' + R.t.replace(/[^A-Za-z0-9]+/g, '_') + '_' + fileStamp();
    const filterNote = (() => { const f = S.filters, p = []; if (f.from || f.to) p.push('Date ' + (f.from ? fd(f.from) : '…') + ' to ' + (f.to ? fd(f.to) : '…')); if (f.sector) p.push('Sector ' + f.sector); if (f.flight) p.push('Flight ' + f.flight); if (f.status) p.push('Status ' + f.status); if (f.mawb) p.push('MAWB ' + f.mawb); return p.length ? 'Filters: ' + p.join(', ') : 'Filters: none'; })();
    if (fmt === 'csv') {
      const q = (v) => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
      const csv = [data.cols].concat(data.rows).map((r) => r.map(q).join(',')).join('\r\n');
      download(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }), name + '.csv');
    } else if (fmt === 'xlsx') {
      try { await API.loadLib('xlsx'); } catch (e) { return toast('Excel library could not load (check internet).', 'err'); }
      const ws = XLSX.utils.aoa_to_sheet([[CFG.COMPANY + ' — ' + R.t], ['Generated ' + D.fmtDateTime(new Date()) + ' · ' + filterNote], []].concat([data.cols], data.rows));
      ws['!cols'] = data.cols.map((c) => ({ wch: Math.max(12, String(c).length + 2) }));
      const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, R.t.slice(0, 30));
      XLSX.writeFile(wb, name + '.xlsx');
    } else if (fmt === 'pdf') {
      try { await API.loadLib('pdf'); } catch (e) { return toast('PDF library could not load (check internet).', 'err'); }
      const doc = new window.jspdf.jsPDF({ orientation: data.cols.length > 7 ? 'landscape' : 'portrait', unit: 'pt', format: 'a4' });
      doc.setFillColor(11, 20, 48); doc.rect(0, 0, doc.internal.pageSize.getWidth(), 64, 'F');
      doc.setTextColor(255, 255, 255); doc.setFontSize(15); doc.text(CFG.COMPANY, 32, 28);
      doc.setFontSize(11); doc.text(R.t + '  ·  Generated ' + D.fmtDateTime(new Date()), 32, 48);
      doc.setTextColor(90, 100, 120); doc.setFontSize(9); doc.text(filterNote + '  ·  ' + data.rows.length + ' rows', 32, 80);
      doc.autoTable({ startY: 90, head: [data.cols], body: data.rows.map((r) => r.map((v) => (typeof v === 'number' ? nf(v, 1) : String(v == null ? '' : v)))), styles: { fontSize: 8, cellPadding: 4 }, headStyles: { fillColor: [37, 99, 235] }, alternateRowStyles: { fillColor: [241, 245, 252] }, margin: { left: 32, right: 32 } });
      doc.save(name + '.pdf');
    }
    toast(R.t + ' exported (' + fmt.toUpperCase() + ', ' + data.rows.length + ' rows).', 'ok');
  }
  function download(blob, name) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  async function exportShipTable() {
    try { await API.loadLib('xlsx'); } catch (e) { return toast('Excel library could not load (check internet).', 'err'); }
    const rows = shipRows();
    const aoa = [['Date', 'MAWB No.', 'Sector', 'Flight', 'Final Bags', 'Final Weight', 'Flight Departure Date', 'Flight Arrival Date', 'Status', 'Remarks']].concat(
      rows.map((r) => [fd(r.date), r.mawb, r.sector, r.flight, r.bags, r.weight, r.departure ? fdt(r.departure, r.depHasTime) : r.departureRaw, r.arrival ? fdt(r.arrival, r.arrHasTime) : r.arrivalRaw, r.statusRaw, r.remarks]));
    const ws = XLSX.utils.aoa_to_sheet(aoa); ws['!cols'] = aoa[0].map(() => ({ wch: 16 }));
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Shipments');
    XLSX.writeFile(wb, 'SKYNET_Shipments_' + fileStamp() + '.xlsx');
    toast('Exported ' + rows.length + ' shipments to Excel.', 'ok');
  }

  /* ------------------------------------------------------------------ */
  /*  SETTINGS                                                           */
  /* ------------------------------------------------------------------ */
  function renderSettings() {
    $('#apiUrlInput').value = API.apiUrl();
    $('#autoRefreshMin').textContent = refreshSec();
    $('#autoRefreshOn').checked = S.autoOn;
    $('#sourceInfo').innerHTML = S.source ? ({ 'apps-script': 'Live — Google Sheets · signed in (Apps Script for status updates)', public: 'Live — Google Sheets (read-only)', file: 'Local file (not live)', cache: 'Cached copy (offline)' }[S.source] + (S.ds && S.ds.meta.sheetName ? ' · sheet "' + esc(S.ds.meta.sheetName) + '"' : '') + ' · ' + nf(S.records.length) + ' records') : 'Not connected';
    const labels = { date: 'Full Date', sector: 'Sector', flight: 'Flight', mawb: 'MAWB No.', bags: 'Final Bags', weight: 'Final Weight', departure: 'Departure Date', depTime: 'Departure Time', arrival: 'Arrival Date', arrTime: 'Arrival Time', status: 'Status', remarks: 'Remarks' };
    $('#mapTable').innerHTML = '<thead><tr><th>Dashboard field</th><th>Sheet column</th></tr></thead><tbody>' + Object.keys(labels).map((k) => {
      const idx = S.ds ? S.ds.map[k] : null;
      return '<tr><td>' + labels[k] + '</td><td>' + (idx != null ? '<span class="tag tag-green">✓</span> ' + esc(S.ds.headers[idx]) + ' <span class="muted">(col ' + colLetter(idx) + ')</span>' : '<span class="tag tag-red">not found</span>') + '</td></tr>';
    }).join('') + '</tbody>';
    $('#auditCard').hidden = !canEdit();
  }
  function colLetter(i) { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }

  /* ---------- Real-time sync ---------- */
  function refreshSec() {
    const s = Number(CFG.AUTO_REFRESH_SECONDS) || (Number(CFG.AUTO_REFRESH_MINUTES) || 0.5) * 60;
    return Math.max(5, Math.round(s));
  }
  function liveTick() {
    const el = $('#liveAgo'); if (!el) return;
    const wrap = $('#liveBadge');
    const live = S.autoOn && S.source !== 'file' && S.source !== 'cache' && S.lastSynced;
    if (wrap) wrap.classList.toggle('paused', !live);
    if (!S.lastSynced) { el.textContent = 'connecting…'; return; }
    const sec = Math.max(0, Math.round((Date.now() - S.lastSynced.getTime()) / 1000));
    const ago = sec < 5 ? 'just now' : sec < 60 ? sec + 's ago' : sec < 3600 ? Math.floor(sec / 60) + 'm ago' : D.fmtDateTime(S.lastSynced);
    el.textContent = (live ? 'LIVE · ' : (S.autoOn ? '' : 'PAUSED · ')) + 'updated ' + ago;
  }
  function liveSync() { if (S.user && S.autoOn && !document.hidden && S.source !== 'file') sync(false); }
  function setAuto() {
    clearInterval(S.autoTimer);
    if (S.autoOn) S.autoTimer = setInterval(liveSync, refreshSec() * 1000);
    liveTick();
  }

  /* ------------------------------------------------------------------ */
  /*  Login page (mobile + password)                                     */
  /* ------------------------------------------------------------------ */
  function showAuth() {
    $('#authScreen').hidden = false;
    document.body.classList.add('locked');
    $('#authChecking').hidden = true;
    setTimeout(() => { const m = $('#authMobile'); if (m && !m.value) m.focus(); else if ($('#authPass')) $('#authPass').focus(); }, 60);
  }
  function hideAuth() {
    $('#authScreen').hidden = true;
    document.body.classList.remove('locked');
  }
  /** Saved session → open the dashboard at once and confirm it with the server in the background. */
  function authGate() {
    document.documentElement.classList.remove('has-session');
    const saved = API.currentUser();
    if (!saved || !API.apiUrl()) { S.user = null; renderUser(); showAuth(); return; }
    S.user = saved;
    enterApp();
    API.me().then((u) => { S.user = u; renderUser(); greeting(); })
      .catch((e) => { if (e.code === 'AUTH_REQUIRED') sessionExpired(); });
  }
  let expiredShown = false;
  function sessionExpired() {
    if (!S.user && !$('#authScreen').hidden) return;
    API.logout();
    S.user = null; renderUser(); closeModals();
    if (!expiredShown) { expiredShown = true; toast('Your session has expired — please sign in again.', 'warn'); setTimeout(() => (expiredShown = false), 5000); }
    showAuth();
  }
  function closeModals() { $$('.modal').forEach((m) => (m.hidden = true)); }
  function openModal(id) { closeModals(); $('#' + id).hidden = false; icons(); }
  const digits10 = (v) => String(v || '').replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '').slice(0, 10);
  async function apiOrThrow(action, payload) {
    const d = await API.call(action, payload);
    if (!d.ok) throw Object.assign(new Error(d.error || 'Request failed'), d);
    return d;
  }
  function handleApiErr(e, errEl) {
    if (e.code === 'AUTH_REQUIRED') { sessionExpired(); return; }
    if (errEl) errEl.textContent = e.message; else toast(esc(e.message), 'err');
  }

  /* ---------------------------- My profile ---------------------------- */
  let pfPhoto;   // undefined = unchanged, '' = removed, 'data:…' = new photo
  function openProfile(tab) {
    const u = S.user; if (!u) return;
    pfPhoto = undefined;
    $('#pfName').value = u.name || ''; $('#pfMobile').value = u.mobile || ''; $('#pfEmail').value = u.email || '';
    $('#pfRole').value = u.role === 'Admin' ? 'Admin — full access' : 'Viewer — view only';
    $('#pfAvatar').innerHTML = avatarHtml(u);
    $('#pfErr').textContent = ''; $('#pwErr').textContent = '';
    ['#pwCur', '#pwNew', '#pwNew2'].forEach((s) => ($(s).value = ''));
    $('#pwNote').innerHTML = u.defaultPassword ? '⚠️ You are using the default password <b>skynet@123</b>. Please set your own password.' : 'Choose a password with at least 6 characters.';
    pfTab(tab || 'info');
    openModal('profileModal');
  }
  function pfTab(t) {
    $$('.pf-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.pf === t));
    $$('.pf-pane').forEach((p) => (p.hidden = p.dataset.pane !== t));
  }
  /** Resize + crop the chosen photo to a small square JPEG (fits in one sheet cell). */
  function resizePhoto(file) {
    return new Promise((res, rej) => {
      if (!/^image\//.test(file.type)) return rej(new Error('Please choose an image file.'));
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        const N = 160, c = document.createElement('canvas'); c.width = c.height = N;
        const side = Math.min(img.width, img.height);
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, N, N);
        ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, N, N);
        URL.revokeObjectURL(url);
        let q = 0.85, out = c.toDataURL('image/jpeg', q);
        while (out.length > 40000 && q > 0.4) { q -= 0.1; out = c.toDataURL('image/jpeg', q); }
        res(out);
      };
      img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('Could not read this image.')); };
      img.src = url;
    });
  }

  /* -------------------------- User management -------------------------- */
  let usersCache = [];
  async function renderUsers(force) {
    if (!isAdmin()) return;
    const tbl = $('#userTable');
    if (!usersCache.length || force === true) {
      if (!usersCache.length) tbl.innerHTML = '<tbody><tr><td class="empty"><span class="spin"></span> Loading users…</td></tr></tbody>';
      try { usersCache = (await apiOrThrow('listUsers')).users || []; }
      catch (e) { handleApiErr(e); tbl.innerHTML = '<tbody><tr><td class="empty">Could not load users: ' + esc(e.message) + '</td></tr></tbody>'; return; }
    }
    drawUsers();
  }
  function drawUsers() {
    const q = ($('#userSearch').value || '').trim().toLowerCase();
    const list = usersCache.filter((u) => !q || [u.name, u.mobile, u.email, u.role].join(' ').toLowerCase().includes(q));
    $('#userCount').textContent = '· ' + usersCache.length + ' users · ' + usersCache.filter((u) => u.role === 'Admin').length + ' admin';
    $('#userTable').innerHTML = '<thead><tr><th>User</th><th>Mobile (Login)</th><th>Email</th><th>Role</th><th>Status</th><th>Password</th><th>Last Login</th><th>Actions</th></tr></thead><tbody>' +
      (list.map((u) => {
        const me = S.user && u.id === S.user.id;
        return '<tr><td><div class="u-cell"><div class="avatar sm">' + avatarHtml(u) + '</div><div><b>' + esc(u.name) + '</b>' + (me ? ' <span class="tag tag-green">You</span>' : '') + '<br><small class="muted">' + esc(u.id) + '</small></div></div></td>' +
          '<td class="mono">' + esc(u.mobile) + '</td><td>' + (esc(u.email) || '<span class="muted">—</span>') + '</td>' +
          '<td>' + (u.role === 'Admin' ? '<span class="tag tag-blue">Admin</span>' : '<span class="tag tag-gray">Viewer</span>') + '</td>' +
          '<td>' + (u.active ? '<span class="tag tag-green">Active</span>' : '<span class="tag tag-red">Blocked</span>') + '</td>' +
          '<td>' + (u.defaultPassword ? '<span class="tag tag-amber">Default</span>' : '<span class="tag tag-green">Changed</span>') + '</td>' +
          '<td>' + (esc(u.lastLogin) || '<span class="muted">Never</span>') + '</td>' +
          '<td class="act-cell"><button class="row-btn" data-uedit="' + esc(u.id) + '" title="Edit user"><i data-lucide="pencil"></i></button>' +
          '<button class="row-btn" data-ureset="' + esc(u.id) + '" title="Reset password to skynet@123"><i data-lucide="key-round"></i></button>' +
          (me ? '' : '<button class="row-btn del" data-udel="' + esc(u.id) + '" title="Delete user"><i data-lucide="trash-2"></i></button>') + '</td></tr>';
      }).join('') || '<tr><td colspan="8" class="empty">No users found</td></tr>') + '</tbody>';
    icons();
  }
  function openUserForm(u) {
    $('#userModalTitle').textContent = u ? 'Edit User' : 'Add User';
    $('#ufId').value = u ? u.id : ''; $('#ufName').value = u ? u.name : ''; $('#ufMobile').value = u ? u.mobile : '';
    $('#ufEmail').value = u ? u.email : ''; $('#ufRole').value = u ? u.role : 'Viewer'; $('#ufActive').value = u && !u.active ? 'NO' : 'YES';
    $('#ufNote').innerHTML = u ? 'To set this user\'s password back to <b>skynet@123</b>, use the 🔑 button in the list.' : 'The user will log in with this mobile number and the default password <b>skynet@123</b>.';
    $('#ufErr').textContent = '';
    openModal('userModal');
    setTimeout(() => $('#ufName').focus(), 50);
  }

  /* ---------------------- Shipment add / edit (Admin) ---------------------- */
  const DATE_KEYS = ['date', 'departure', 'arrival'], TIME_KEYS = ['depTime', 'arrTime'];
  let shipEditing = null;
  function toSheetDate(iso) { if (!iso) return ''; const [y, m, d] = iso.split('-').map(Number); return String(d).padStart(2, '0') + '-' + D.MON[m - 1] + '-' + y; }
  function toTimeInput(v) { const t = D.parseTime(v); return t ? String(t.h).padStart(2, '0') + ':' + String(t.m).padStart(2, '0') : ''; }
  function openShipForm(rec) {
    if (!canEdit()) return toast('Only Admin can add or edit shipments.', 'err');
    if (!S.ds || !S.ds.headers) return toast('Data is not loaded yet.', 'warn');
    shipEditing = rec || null;
    const keyOf = {}; Object.keys(S.ds.map).forEach((k) => { if (S.ds.map[k] != null) keyOf[S.ds.map[k]] = k; });
    $('#shipModalTitle').textContent = rec ? 'Edit Shipment · MAWB ' + (rec.mawb || '—') + ' (row ' + rec._row + ')' : 'Add New Shipment';
    $('#shipFields').innerHTML = S.ds.headers.map((h, i) => {
      if (!String(h).trim()) return '';
      const k = keyOf[i];
      const raw = rec ? rec._cells[i] : '';
      const id = 'sf_' + i;
      let input;
      if (DATE_KEYS.includes(k)) {
        const d = rec ? D.parseDate(raw) : (k === 'date' ? today() : null);
        input = '<input type="date" id="' + id + '" value="' + (d ? isoInput(d) : '') + '" />' + (rec && raw && !d ? '<small class="muted">Sheet value: ' + esc(raw) + '</small>' : '');
      } else if (TIME_KEYS.includes(k)) {
        input = '<input type="time" id="' + id + '" value="' + toTimeInput(raw) + '" />';
      } else if (k === 'bags' || k === 'weight') {
        input = '<input type="number" step="any" min="0" id="' + id + '" value="' + esc(raw) + '" />';
      } else if (k === 'status') {
        const cur = String(raw || '').trim();
        const opts = CFG.STATUS_OPTIONS.map((o) => o.value);
        input = '<select id="' + id + '"><option value="">— blank —</option>' + (cur && !opts.some((v) => v.toLowerCase() === cur.toLowerCase()) ? '<option selected>' + esc(cur) + '</option>' : '') +
          CFG.STATUS_OPTIONS.map((o) => '<option value="' + esc(o.value) + '"' + (o.value.toLowerCase() === cur.toLowerCase() ? ' selected' : '') + '>' + esc(o.label) + '</option>').join('') + '</select>';
      } else {
        input = '<input type="text" id="' + id + '" value="' + esc(raw) + '"' + (k === 'mawb' ? ' placeholder="e.g. 098-12345678" required' : '') + (k === 'sector' ? ' placeholder="e.g. SYD / DXB / LHR"' : '') + ' />';
      }
      return '<div class="sf' + (k === 'remarks' ? ' sf-wide' : '') + '"><label for="' + id + '">' + esc(h) + (k === 'mawb' ? ' *' : '') + '</label>' + input + '</div>';
    }).join('');
    $('#sfErr').textContent = '';
    openModal('shipModal');
  }
  function collectShipValues() {
    const keyOf = {}; Object.keys(S.ds.map).forEach((k) => { if (S.ds.map[k] != null) keyOf[S.ds.map[k]] = k; });
    const values = {};
    S.ds.headers.forEach((h, i) => {
      const el = $('#sf_' + i); if (!el) return;
      let v = el.value.trim();
      if (DATE_KEYS.includes(keyOf[i])) {
        if (!v && shipEditing && shipEditing._cells[i] && !D.parseDate(shipEditing._cells[i])) return;   // keep unreadable original text
        v = toSheetDate(v);
      }
      if (keyOf[i] === 'sector' || keyOf[i] === 'flight') v = v.toUpperCase();
      values[h] = v;
    });
    return values;
  }
  async function saveShipment(allowDuplicate) {
    const values = collectShipValues();
    const mawbH = S.ds.headers[S.ds.map.mawb];
    if (!values[mawbH]) { $('#sfErr').textContent = 'MAWB No. is required.'; return; }
    const btn = $('#shipForm button[type=submit]'); btn.disabled = true; $('#sfErr').textContent = '';
    try {
      const res = shipEditing
        ? await apiOrThrow('updateRow', { row: shipEditing._row, mawb: shipEditing.mawb, values })
        : await apiOrThrow('addRow', { values, allowDuplicate: !!allowDuplicate });
      closeModals();
      toast('<b>' + (shipEditing ? 'Shipment updated' : 'Shipment added') + '</b><br>MAWB ' + esc(values[mawbH]) + ' · row ' + res.row, 'ok');
      setTimeout(() => sync(true), 600);
    } catch (e) {
      if (e.duplicate && !allowDuplicate) {
        btn.disabled = false;
        if (confirm(e.message + '\n\nAdd it again anyway?')) return saveShipment(true);
        $('#sfErr').textContent = e.message; return;
      }
      handleApiErr(e, $('#sfErr'));
    } finally { btn.disabled = false; }
  }
  async function deleteShipment(rec) {
    if (!canEdit() || !rec) return;
    if (!confirm('Delete this shipment row from the Google Sheet?\n\nMAWB: ' + (rec.mawb || '—') + '\nSector: ' + rec.sector + ' · Flight: ' + rec.flight + '\nSheet row: ' + rec._row + '\n\nThis cannot be undone (a copy is kept in Status_Audit_Log).')) return;
    try {
      await apiOrThrow('deleteRow', { row: rec._row, mawb: rec.mawb });
      toast('<b>Shipment deleted</b><br>MAWB ' + esc(rec.mawb || '—'), 'ok');
      setTimeout(() => sync(true), 600);
    } catch (e) {
      if (e.conflict) toast('<b>Not deleted</b><br>' + esc(e.message), 'warn', { label: 'Refresh now', fn: () => sync(true) });
      else handleApiErr(e);
    }
  }

  /* ------------------------------ Bindings ------------------------------ */
  function bindAuthUI() {
    // login page
    $('#authMobile').addEventListener('input', (e) => { const d = digits10(e.target.value); if (e.target.value !== d) e.target.value = d; });
    $('#authEye').addEventListener('click', () => {
      const p = $('#authPass'); p.type = p.type === 'password' ? 'text' : 'password';
      $('#authEye').innerHTML = '<i data-lucide="' + (p.type === 'password' ? 'eye' : 'eye-off') + '"></i>'; icons();
    });
    $('#authForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = $('#authErr'); err.textContent = '';
      const mobile = digits10($('#authMobile').value), pw = $('#authPass').value;
      if (!/^\d{10}$/.test(mobile)) { err.textContent = 'Please enter your 10-digit mobile number.'; $('#authMobile').focus(); return; }
      if (!pw) { err.textContent = 'Please enter your password.'; $('#authPass').focus(); return; }
      if (!API.apiUrl()) { err.textContent = 'Backend URL is not set in config.js (APPS_SCRIPT_URL).'; return; }
      const btn = $('#authBtn'); btn.disabled = true; btn.querySelector('span').textContent = 'Signing in…';
      try {
        S.user = await API.login(mobile, pw, $('#authRemember').checked);
        $('#authPass').value = '';
        enterApp();
        toast('Welcome, <b>' + esc(S.user.name) + '</b> (' + (S.user.role === 'Admin' ? 'Admin · full access' : 'Viewer · view only') + ')', 'ok');
        if (S.user.defaultPassword) setTimeout(() => toast('You are using the default password <b>skynet@123</b>. Please change it.', 'warn', { label: 'Change now', fn: () => openProfile('pw') }), 800);
      } catch (ex) { err.textContent = ex.message; }
      finally { btn.disabled = false; btn.querySelector('span').textContent = 'Sign in'; }
    });

    // profile menu
    $('#logoutMenuBtn').addEventListener('click', async () => {
      $('#profileMenu').hidden = true;
      await API.logout(); API.clearCache();
      location.replace(location.pathname);   // fresh start on the login page
    });
    $('#myProfileBtn').addEventListener('click', () => { $('#profileMenu').hidden = true; openProfile('info'); });
    $('#myPasswordBtn').addEventListener('click', () => { $('#profileMenu').hidden = true; openProfile('pw'); });
    $$('[data-close]').forEach((b) => b.addEventListener('click', () => ($('#' + b.dataset.close).hidden = true)));
    $$('.modal').forEach((m) => m.addEventListener('mousedown', (e) => { if (e.target === m) m.hidden = true; }));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModals(); });

    // my profile
    $$('.pf-tabs button').forEach((b) => b.addEventListener('click', () => pfTab(b.dataset.pf)));
    $('#pfMobile').addEventListener('input', (e) => { const d = digits10(e.target.value); if (e.target.value !== d) e.target.value = d; });
    $('#pfPhotoInput').addEventListener('change', async (e) => {
      const f = e.target.files[0]; e.target.value = ''; if (!f) return;
      try { pfPhoto = await resizePhoto(f); $('#pfAvatar').innerHTML = '<img src="' + pfPhoto + '" alt="" />'; }
      catch (ex) { $('#pfErr').textContent = ex.message; }
    });
    $('#pfPhotoRemove').addEventListener('click', () => { pfPhoto = ''; $('#pfAvatar').textContent = initials($('#pfName').value || S.user.name); });
    $('#profileForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const u = S.user, err = $('#pfErr'); err.textContent = '';
      const payload = {};
      const name = $('#pfName').value.trim(), mobile = digits10($('#pfMobile').value), email = $('#pfEmail').value.trim();
      if (!name) { err.textContent = 'Name cannot be empty.'; return; }
      if (!/^[6-9]\d{9}$/.test(mobile)) { err.textContent = 'Mobile number must be 10 digits (starting with 6–9).'; return; }
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { err.textContent = 'Please enter a valid email address.'; return; }
      if (name !== u.name) payload.name = name;
      if (mobile !== u.mobile) payload.mobile = mobile;
      if (email !== (u.email || '')) payload.email = email;
      if (pfPhoto !== undefined) payload.photo = pfPhoto;
      if (!Object.keys(payload).length) { closeModals(); return; }
      if (payload.mobile && !confirm('Your login mobile number will change to ' + mobile + '.\nUse this new number next time you sign in.')) return;
      const btn = $('#profileForm button[type=submit]'); btn.disabled = true;
      try {
        const d = await apiOrThrow('updateProfile', payload);
        S.user = d.user; API.setUser(d.user); renderUser(); greeting();
        usersCache = [];
        closeModals(); toast('<b>Profile updated</b>', 'ok');
        if (S.page === 'users') renderUsers(true);
      } catch (ex) { handleApiErr(ex, err); } finally { btn.disabled = false; }
    });
    $('#passwordForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = $('#pwErr'); err.textContent = '';
      const cur = $('#pwCur').value, n1 = $('#pwNew').value, n2 = $('#pwNew2').value;
      if (n1.length < 6) { err.textContent = 'New password must be at least 6 characters.'; return; }
      if (n1 !== n2) { err.textContent = 'New passwords do not match.'; return; }
      const btn = $('#passwordForm button[type=submit]'); btn.disabled = true;
      try {
        await apiOrThrow('changePassword', { currentPassword: cur, newPassword: n1 });
        S.user.defaultPassword = false; API.setUser(S.user);
        closeModals(); toast('<b>Password changed</b><br>Use your new password next time you sign in.', 'ok');
      } catch (ex) { handleApiErr(ex, err); } finally { btn.disabled = false; }
    });

    // user management
    $('#addUserBtn').addEventListener('click', () => openUserForm(null));
    $('#reloadUsers').addEventListener('click', () => renderUsers(true));
    $('#userSearch').addEventListener('input', drawUsers);
    $('#ufMobile').addEventListener('input', (e) => { const d = digits10(e.target.value); if (e.target.value !== d) e.target.value = d; });
    $('#userTable').addEventListener('click', async (e) => {
      const ed = e.target.closest('[data-uedit]'), rs = e.target.closest('[data-ureset]'), dl = e.target.closest('[data-udel]');
      const id = (ed || rs || dl) && (ed || rs || dl).dataset[ed ? 'uedit' : rs ? 'ureset' : 'udel'];
      const u = usersCache.find((x) => x.id === id); if (!u) return;
      if (ed) return openUserForm(u);
      if (rs) {
        if (!confirm('Reset password of ' + u.name + ' (' + u.mobile + ') to the default "skynet@123"?')) return;
        try { await apiOrThrow('resetUserPassword', { id }); toast('Password of <b>' + esc(u.name) + '</b> reset to <b>skynet@123</b>.', 'ok'); renderUsers(true); } catch (ex) { handleApiErr(ex); }
      }
      if (dl) {
        if (!confirm('Delete user ' + u.name + ' (' + u.mobile + ')?\nThey will not be able to sign in any more.')) return;
        try { await apiOrThrow('deleteUser', { id }); toast('User <b>' + esc(u.name) + '</b> deleted.', 'ok'); renderUsers(true); } catch (ex) { handleApiErr(ex); }
      }
    });
    $('#userForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = $('#ufErr'); err.textContent = '';
      const payload = { id: $('#ufId').value, name: $('#ufName').value.trim(), mobile: digits10($('#ufMobile').value), email: $('#ufEmail').value.trim(), role: $('#ufRole').value, active: $('#ufActive').value };
      if (!payload.name) { err.textContent = 'Name is required.'; return; }
      if (!/^[6-9]\d{9}$/.test(payload.mobile)) { err.textContent = 'Mobile number must be 10 digits (starting with 6–9).'; return; }
      const btn = $('#userForm button[type=submit]'); btn.disabled = true;
      try {
        const d = await apiOrThrow('saveUser', payload);
        closeModals();
        toast(d.added ? '<b>User added</b><br>Login: ' + esc(payload.mobile) + ' / skynet@123' : '<b>User updated</b>', 'ok');
        if (S.user && payload.id === S.user.id) { try { S.user = await API.me(); renderUser(); } catch (x) {} }
        renderUsers(true);
      } catch (ex) { handleApiErr(ex, err); } finally { btn.disabled = false; }
    });

    // shipments add / edit / delete
    $('#addShipBtn').addEventListener('click', () => openShipForm(null));
    $('#shipForm').addEventListener('submit', (e) => { e.preventDefault(); saveShipment(false); });
    $('#shipTable').addEventListener('click', (e) => {
      const ed = e.target.closest('[data-edit]'); if (ed) { e.stopPropagation(); return openShipForm(byId(ed.dataset.edit)); }
      const dl = e.target.closest('[data-del]'); if (dl) { e.stopPropagation(); return deleteShipment(byId(dl.dataset.del)); }
    }, true);
  }

  /* ------------------------------------------------------------------ */
  /*  Events                                                             */
  /* ------------------------------------------------------------------ */
  function bind() {
    $$('.nav-item').forEach((n) => n.addEventListener('click', () => showPage(n.dataset.page)));
    document.addEventListener('click', (e) => {
      const sb = e.target.closest('button.st-sel[data-id]');
      if (sb) { if (!sb.disabled) openStatusMenu(sb, ST_OPTS, sb.dataset.value, (v) => changeStatus({ dataset: { id: sb.dataset.id }, value: v })); }
      else if (e.target.closest('#fStatusBtn')) openStatusMenu($('#fStatusBtn'), filterStatusItems(), $('#fStatus').value, (v) => { const sel = $('#fStatus'); sel.value = v; syncStatusFilterBtn(); sel.dispatchEvent(new Event('change')); });
      else closeStatusMenu();
      const g = e.target.closest('[data-goto]'); if (g) { showPage(g.dataset.goto); $('#profileMenu').hidden = true; }
      const t = e.target.closest('[data-track]'); if (t) openTrack(t.dataset.track);
      const chip = e.target.closest('.chip[data-k]');
      if (chip) { const k = chip.dataset.k; if (k === 'date') setFilter({ from: null, to: null }); else setFilter({ [k]: '' }); }
      if (!e.target.closest('#profileBtn')) $('#profileMenu').hidden = true;
    });
    document.addEventListener('change', (e) => {
      if (e.target.matches('.file-input') && e.target.files[0]) { loadFile(e.target.files[0]); e.target.value = ''; }
    });
    $('#menuBtn').addEventListener('click', () => $('#sidebar').classList.toggle('open'));
    $('#refreshBtn').addEventListener('click', () => sync(true));
    $('#cpRetry').addEventListener('click', () => sync(true));
    $('#bellBtn').addEventListener('click', () => showPage('alerts'));
    $('#profileBtn').addEventListener('click', (e) => { if (!e.target.closest('.profile-menu')) $('#profileMenu').hidden = !$('#profileMenu').hidden; });
    bindAuthUI();

    // filters
    ['#fFrom', '#fTo', '#fSector', '#fFlight', '#fStatus'].forEach((s) => $(s).addEventListener('change', () => { readFilterInputs(); applyFilters(); }));
    $('#fStatus').addEventListener('change', syncStatusFilterBtn);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeStatusMenu(); });
    window.addEventListener('resize', closeStatusMenu);
    document.addEventListener('scroll', (e) => { if (stMenu && !stMenu.contains(e.target)) closeStatusMenu(); }, true);
    let mt; $('#fMawb').addEventListener('input', () => { clearTimeout(mt); mt = setTimeout(() => { readFilterInputs(); applyFilters(); }, 250); });
    $('#resetFilters').addEventListener('click', () => { S.filters = { from: null, to: null, sector: '', flight: '', status: '', mawb: '' }; writeFilterInputs(); $$('#trendQuick button').forEach((b) => b.classList.toggle('on', b.dataset.q === 'all')); applyFilters(); });

    // overview
    $('#activityRange').addEventListener('change', () => { renderActivity(); });
    ['#actFrom', '#actTo'].forEach((s) => $(s).addEventListener('change', renderActivity));
    $$('#activityMetric button').forEach((b) => b.addEventListener('click', () => { S.actMetric = b.dataset.m; $$('#activityMetric button').forEach((x) => x.classList.toggle('on', x === b)); renderActivity(); }));
    $$('.quick button').forEach((b) => b.addEventListener('click', () => {
      const a = b.dataset.qa;
      if (a === 'search') { showPage('tracking'); setTimeout(() => $('#trackSearch').focus(), 100); }
      else if (a === 'shipments') showPage('shipments');
      else if (a === 'sector') showPage('sector');
      else if (a === 'flight') showPage('flight');
      else if (a === 'report') showPage('reports');
      else if (a === 'refresh') sync(true);
    }));

    // search
    bindSearch('#globalSearch', '#globalSuggest', '#globalSearchClear', (id, q) => { openTrack(id, q); $('#globalSearch').blur(); });
    bindSearch('#trackSearch', '#trackSuggest', '#trackSearchClear', (id, q) => openTrack(id, q));

    // table
    $('#shipTable').addEventListener('click', (e) => {
      const th = e.target.closest('th'); if (!th || th.dataset.k === '_act') return;
      const k = th.dataset.k === 'statusRaw' ? 'statusRaw' : th.dataset.k;
      if (S.table.key === k) S.table.dir *= -1; else { S.table.key = k; S.table.dir = k === 'date' ? -1 : 1; }
      renderShipments(); icons();
    });
    $('#shipPager').addEventListener('click', (e) => { const b = e.target.closest('button[data-p]'); if (b && !b.disabled) { S.table.page = +b.dataset.p; renderShipments(); icons(); } });
    let ts; $('#tblSearch').addEventListener('input', (e) => { clearTimeout(ts); ts = setTimeout(() => { S.table.search = e.target.value; S.table.page = 1; renderShipments(); icons(); }, 200); });
    $('#tblPageSize').addEventListener('change', (e) => { S.table.size = +e.target.value; S.table.page = 1; renderShipments(); icons(); });
    $('#tblExport').addEventListener('click', exportShipTable);

    // flight
    ['#flightPick', '#flightTopN'].forEach((s) => $(s).addEventListener('change', () => { S.dirty.add('flight'); renderPage('flight'); }));

    // trend
    $$('#trendQuick button').forEach((b) => b.addEventListener('click', () => {
      $$('#trendQuick button').forEach((x) => x.classList.toggle('on', x === b));
      const [f, t] = b.dataset.q === 'all' ? [null, null] : rangeFor(b.dataset.q);
      setFilter({ from: f, to: t });
    }));
    $$('#trendGran button').forEach((b) => b.addEventListener('click', () => { S.trendGran = b.dataset.g; $$('#trendGran button').forEach((x) => x.classList.toggle('on', x === b)); S.dirty.add('trend'); renderPage('trend'); }));

    // alerts
    $$('#delayTabs button').forEach((b) => b.addEventListener('click', () => { S.delayTab = b.dataset.d; $$('#delayTabs button').forEach((x) => x.classList.toggle('on', x === b)); S.dirty.add('alerts'); renderPage('alerts'); }));

    // reports
    $('#reportList').addEventListener('click', (e) => {
      const card = e.target.closest('.rep'); if (!card) return;
      const b = e.target.closest('button[data-x]');
      if (!b || b.dataset.x === 'view') return previewReport(card.dataset.r);
      if (!S.records.length) return toast('No data loaded yet.', 'warn');
      exportReport(card.dataset.r, b.dataset.x);
    });

    // settings
    $('#saveApiUrl').addEventListener('click', () => {
      const u = $('#apiUrlInput').value.trim();
      if (u && !/^https:\/\/script\.google(usercontent)?\.com\/.+\/exec/.test(u)) { $('#apiTestMsg').textContent = 'That does not look like an Apps Script Web App URL (must end with /exec).'; return; }
      API.setApiUrl(u); $('#apiTestMsg').textContent = u ? 'Saved. Connecting…' : 'URL cleared.';
      sync(true);
    });
    $('#testApi').addEventListener('click', async () => {
      const u = $('#apiUrlInput').value.trim();
      if (u) API.setApiUrl(u);
      $('#apiTestMsg').textContent = 'Testing…';
      try { const r = await API.ping(); $('#apiTestMsg').innerHTML = r.ok ? '✅ Backend reachable (' + esc(r.time) + '). Public read: ' + (r.publicRead ? 'ON' : 'OFF — sign-in required') : '❌ ' + esc(r.error); }
      catch (e) { $('#apiTestMsg').textContent = '❌ ' + e.message; }
    });
    $('#autoRefreshOn').addEventListener('change', (e) => { S.autoOn = e.target.checked; try { localStorage.setItem('skynet_mawb_auto', S.autoOn ? '1' : '0'); } catch (x) {} setAuto(); });
    $('#clearCache').addEventListener('click', () => { API.clearCache(); try { localStorage.removeItem('skynet_mawb_changes'); } catch (e) {} toast('Cache cleared.', 'ok'); });
    $('#loadAudit').addEventListener('click', async () => {
      try {
        const d = await API.audit(300);
        if (!d.ok) throw new Error(d.error);
        $('#auditTable').innerHTML = '<thead><tr><th>When</th><th>User</th><th>Role</th><th>Row</th><th>MAWB</th><th>Old Status</th><th>New Status</th><th>Action</th></tr></thead><tbody>' +
          (d.audit.map((a) => '<tr><td>' + D.fmtDateTime(D.parseDate(a.at)) + '</td><td>' + esc(a.by) + '</td><td>' + esc(a.role) + '</td><td>' + esc(a.row) + '</td><td class="mono">' + esc(a.mawb) + '</td><td>' + esc(a.from) + '</td><td>' + esc(a.to) + '</td><td class="wrap">' + esc(a.result === 'OK' ? 'Status changed' : String(a.result || '').split(':')[0]) + '</td></tr>').join('') || '<tr><td colspan="8" class="empty">No changes yet</td></tr>') + '</tbody>';
      } catch (e) { toast('Audit log: ' + esc(e.message), 'err'); }
    });

    window.addEventListener('hashchange', () => showPage(location.hash.slice(1)));
    window.addEventListener('online', () => sync(false));
    window.addEventListener('offline', () => setConn('off'));
    document.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'k') { e.preventDefault(); $('#globalSearch').focus(); } });
  }

  /* ------------------------------------------------------------------ */
  /*  Boot                                                               */
  /* ------------------------------------------------------------------ */
  function boot() {
    $('#yr').textContent = new Date().getFullYear();
    $$('.yr').forEach((e) => (e.textContent = new Date().getFullYear()));
    try { S.autoOn = localStorage.getItem('skynet_mawb_auto') !== '0'; } catch (e) {}
    CK.applyTheme();
    icons();
    bind();
    renderUser(); greeting(); setInterval(greeting, 600000);
    $$('.tilt').forEach((el) => tilt(el, 3));
    try { Scene3D.initBackground($('#bg3d')); } catch (e) { console.warn('3D background off', e); }
    try { Scene3D.Globe.init($('#globeCanvas')); } catch (e) { console.warn('Globe off', e); }
    authGate();
  }

  /** Starts the dashboard after a successful login (runs the data part only once). */
  function enterApp() {
    hideAuth(); renderUser(); greeting();
    PAGES.forEach((p) => S.dirty.add(p));
    if (S.started) { showPage(S.page); sync(true); return; }
    S.started = true;
    const start = location.hash.slice(1);
    // show cached data instantly (clearly labelled), then sync live
    const cached = API.loadCache();
    if (cached && cached.rows && cached.rows.length) {
      applyRaw(cached, 'cache', cached.syncedAt);
      banner('<i data-lucide="history"></i> Showing cached data from ' + D.fmtDateTime(new Date(cached.syncedAt)) + ' while syncing with Google Sheets…', 'info');
    }
    showPage(PAGES.includes(start) ? start : 'overview');
    sync(false);
    setAuto();
    setInterval(liveTick, 1000);
    // real-time: refresh as soon as the user returns to the tab or the network comes back
    let lastWake = 0;
    const wake = () => { if (document.hidden) return; const now = Date.now(); if (now - lastWake < 5000) return; lastWake = now; if (!S.lastSynced || now - S.lastSynced.getTime() > 5000) liveSync(); };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    window.addEventListener('online', () => { liveSync(); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();

  // expose for debugging / tests
  window.__SKYNET = { S, applyFilters, sync, delayedList, REPORTS };
})();
