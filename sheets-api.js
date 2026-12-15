/* ==========================================================================
   sheets-api.js — data access layer
   - Apps Script backend (secure; read + write)
   - Optional public gviz fallback (read-only, only if the sheet is shared)
   - Local Excel/CSV file mode (clearly labelled, not live)
   - Header auto-mapping, date normalisation, caching, change detection
   ========================================================================== */
(function () {
  'use strict';
  const CFG = window.APP_CONFIG;
  const LS = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
    del(k) { try { localStorage.removeItem(k); } catch (e) {} }
  };
  const SS = {
    get(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { sessionStorage.setItem(k, v); } catch (e) {} },
    del(k) { try { sessionStorage.removeItem(k); } catch (e) {} }
  };
  const CACHE_KEY = 'skynet_mawb_cache_v2';
  const URL_KEY = 'skynet_mawb_api_url';
  const TOKEN_KEY = 'skynet_mawb_token';
  const USER_KEY = 'skynet_mawb_user';

  /* ------------------------------------------------------------------ */
  /*  Date utilities — calendar dates are built in LOCAL time from parts */
  /*  so there is never a timezone shift.                                */
  /* ------------------------------------------------------------------ */
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MON_IDX = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };

  function mk(y, m, d, hh, mm) {
    if (y < 100) y += 2000;
    if (hh > 23 || mm > 59) { hh = 0; mm = 0; } // bad time like "27:37" → keep the date
    const dt = new Date(y, m, d, hh || 0, mm || 0, 0, 0);
    if (dt.getFullYear() !== y || dt.getMonth() !== m || dt.getDate() !== d) return null; // invalid like 31-Feb
    return dt;
  }

  function parseDate(v) {
    if (v == null || v === '') return null;
    if (v instanceof Date) return isNaN(v) ? null : new Date(v.getFullYear(), v.getMonth(), v.getDate(), v.getHours(), v.getMinutes());
    if (typeof v === 'number') {
      // Excel / Google Sheets serial date (days since 1899-12-30)
      if (v > 20000 && v < 80000) {
        const whole = Math.floor(v);
        const base = new Date(1899, 11, 30);
        const dt = new Date(base.getFullYear(), base.getMonth(), base.getDate() + whole);
        const mins = Math.round((v - whole) * 1440);
        dt.setHours(Math.floor(mins / 60), mins % 60);
        return dt;
      }
      return null;
    }
    let s = String(v).trim().replace(/`/g, '');
    if (!s || /^[-—–]+$/.test(s)) return null;
    // "04-08-2026 | 23:23"  /  "04-08-2026 |23:23"  /  "04-08-2026 | 9:05 AM"
    s = s.replace(/\s*\|\s*/, ' ').replace(/\s+/g, ' ');
    let ampm = s.match(/(\d{1,2}):(\d{2})\s*([AaPp])[Mm]?\b/);
    if (ampm) {
      let h = +ampm[1] % 12; if (/p/i.test(ampm[3])) h += 12;
      s = s.replace(ampm[0], String(h).padStart(2, '0') + ':' + ampm[2]);
    }
    let m;
    // gviz: Date(2026,11,1) or Date(2026,11,1,10,30,0)
    if ((m = s.match(/^Date\((\d{4}),(\d{1,2}),(\d{1,2})(?:,(\d{1,2}),(\d{1,2}))?/))) return mk(+m[1], +m[2], +m[3], +(m[4] || 0), +(m[5] || 0));
    // ISO yyyy-mm-dd[THH:mm]
    if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s](\d{1,2}):(\d{2}))?/))) return mk(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0));
    // dd-MMM-yy / dd MMM yyyy / dd-MMM-yyyy
    if ((m = s.match(/^(\d{1,2})[-\s/.]([A-Za-z]{3,9})[-\s/.,]*(\d{2,4})(?:\s+(\d{1,2}):(\d{2}))?/))) {
      const mi = MON_IDX[m[2].toLowerCase().slice(0, 4)] ?? MON_IDX[m[2].toLowerCase().slice(0, 3)];
      if (mi != null) return mk(+m[3], mi, +m[1], +(m[4] || 0), +(m[5] || 0));
    }
    // MMM dd, yyyy
    if ((m = s.match(/^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{2,4})/))) {
      const mi = MON_IDX[m[1].toLowerCase().slice(0, 3)];
      if (mi != null) return mk(+m[3], mi, +m[2]);
    }
    // dd/mm/yyyy or mm/dd/yyyy
    if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?:\s+(\d{1,2}):(\d{2}))?/))) {
      let a = +m[1], b = +m[2];
      let d, mo;
      if (a > 12) { d = a; mo = b; } else if (b > 12) { d = b; mo = a; } else if (CFG.DATE_ORDER === 'MDY') { mo = a; d = b; } else { d = a; mo = b; }
      return mk(+m[3], mo - 1, d, +(m[4] || 0), +(m[5] || 0));
    }
    // pure number string (serial)
    if (/^\d{5}(\.\d+)?$/.test(s)) return parseDate(Number(s));
    return null;
  }

  /** Time-of-day from a sheet cell: "23:23", "9:15 PM", [23,23,0], Date(1899,11,30,23,23,0), 0.97 (fraction), Date obj. */
  function parseTime(v) {
    if (v == null || v === '') return null;
    if (Array.isArray(v)) return v.length >= 2 && v[0] < 24 && v[1] < 60 ? { h: +v[0], m: +v[1] } : null;
    if (v instanceof Date) return isNaN(v) ? null : { h: v.getHours(), m: v.getMinutes() };
    if (typeof v === 'number') { if (v >= 0 && v < 1) { const t = Math.round(v * 1440); return { h: Math.floor(t / 60) % 24, m: t % 60 }; } return null; }
    const s = String(v).trim();
    let m = s.match(/Date\(\d{4},\d{1,2},\d{1,2},(\d{1,2}),(\d{1,2})/);
    if (m) return { h: +m[1], m: +m[2] };
    m = s.match(/(\d{1,2})[:.](\d{2})(?::\d{2})?\s*([AaPp][Mm])?/);
    if (!m) return null;
    let h = +m[1]; const mi = +m[2];
    if (m[3]) { h = h % 12; if (/p/i.test(m[3])) h += 12; }
    return h < 24 && mi < 60 ? { h, m: mi } : null;
  }
  function fmtTime(t) { return t ? String(t.h).padStart(2, '0') + ':' + String(t.m).padStart(2, '0') : ''; }
  /** Date + separate time column → one Date (time only applied when the time cell is filled). */
  function withTime(d, t) { if (!d) return null; if (!t) return d; return new Date(d.getFullYear(), d.getMonth(), d.getDate(), t.h, t.m); }

  /** Sector cleanup: trim / upper-case / single spaces + known typos (DBX→DXB, CBM→CMB). */
  const SECTOR_FIX = { DBX: 'DXB', CBM: 'CMB' };
  function normSector(v) {
    let s = String(v == null ? '' : v).toUpperCase().replace(/\s+/g, ' ').trim();
    if (!s) return '';
    s = s.replace(/^([A-Z]{3})\b/, (x) => SECTOR_FIX[x] || x);
    return s;
  }
  function sectorCode(s) { const m = String(s || '').match(/^([A-Z]{3})\b/); return m ? m[1] : (s || '—'); }
  function sectorService(s) { const m = String(s || '').match(/^[A-Z]{3}\s+(.+)$/); return m ? m[1] : 'STANDARD'; }

  function fmtDate(d) {
    if (!d) return '';
    return String(d.getDate()).padStart(2, '0') + '-' + MON[d.getMonth()] + '-' + String(d.getFullYear()).slice(-2);
  }
  function fmtDateTime(d) {
    if (!d) return '';
    return fmtDate(d) + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }
  function dayKey(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function startOfDay(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }

  /* ------------------------------------------------------------------ */
  /*  Header mapping & record normalisation                              */
  /* ------------------------------------------------------------------ */
  const norm = (h) => String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  function mapHeaders(headers) {
    const map = {};
    const used = new Set();
    // exact alias match first, then "starts with" match
    for (const pass of ['exact', 'prefix']) {
      for (const [key, aliases] of Object.entries(CFG.COLUMN_ALIASES)) {
        if (map[key] != null) continue;
        for (let i = 0; i < headers.length; i++) {
          if (used.has(i)) continue;
          const n = norm(headers[i]);
          if (!n) continue;
          const hit = pass === 'exact' ? aliases.includes(n) : aliases.some((a) => n.startsWith(a));
          if (hit) { map[key] = i; used.add(i); break; }
        }
      }
    }
    return map;
  }

  function toNumber(v) {
    if (v == null || v === '') return { n: 0, ok: true, blank: true };
    if (typeof v === 'number') return { n: v, ok: isFinite(v) };
    const s = String(v).replace(/,/g, '').replace(/kgs?|kg\.?/i, '').trim();
    if (s === '' || s === '-') return { n: 0, ok: true, blank: true };
    const n = Number(s);
    return isFinite(n) ? { n, ok: true } : { n: 0, ok: false };
  }

  /**
   * Free-text status → canonical bucket. The original text is ALWAYS kept
   * (statusRaw) and shown in tables; the bucket is only used for counting.
   *   Booked → Manifest → Departed → Transit → Arrived → Delivered  (+ Off Load, Flight Change, Flight Cancel, Pending, Blank)
   */
  function normStatus(raw) {
    const s = String(raw || '').trim().toLowerCase();
    if (!s || /^[-—–]+$/.test(s)) return 'Blank';
    if (/cancel|cxl|cncl/.test(s)) return 'Flight Cancel';
    if (/(flight|flt|fl) ?-?chang|chang\w* ?(the )?(flight|flt)|re-?routed?/.test(s)) return 'Flight Change';
    if (/off ?-?load|wrong|worng|changed|short ?ship|return/.test(s)) return 'Off Load';
    if (/deliver|dlvd|\bpod\b/.test(s)) return 'Delivered';
    if (/expected|\beta\b/.test(s)) return 'Pending';
    if (/a+rr?i+v|landed|all bags/.test(s)) return 'Arrived';
    if (/transit|transhipment|tranship/.test(s)) return 'Transit';
    if (/depart|airborne|\bdep\b/.test(s)) return 'Departed';
    if (/manifest/.test(s)) return 'Manifest';
    if (/accept|received|rcvd/.test(s)) return 'Accepted';
    if (/book/.test(s)) return 'Booked';
    if (/pending|track|confirm|awaited|hold/.test(s)) return 'Pending';
    return 'Pending';
  }

  /** Pull an actual event date out of status text, e.g. "Delivered on 12 Nov 2026". */
  function statusEventDate(raw, ref) {
    const s = String(raw || '');
    let m = s.match(/(\d{1,2})(?:st|nd|rd|th)?[\s-]*([A-Za-z]{3,9})[\s,-]*(\d{4}|\d{2})?/);
    if (m) {
      const mi = MON_IDX[m[2].toLowerCase().slice(0, 3)];
      if (mi != null) {
        let y = m[3] ? +m[3] : (ref ? ref.getFullYear() : new Date().getFullYear());
        return mk(y, mi, +m[1]);
      }
    }
    m = s.match(/(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
    if (m) return parseDate(m[0]);
    return null;
  }

  const STAGE_RE = /off ?-?load|cancel|cxl|(flight|flt) ?-?chang|deliver|arriv|transit|tranship|depart|airborne|manifest|book|pending|hold|delay/i;

  function flightKey(f) { return String(f || '').toUpperCase().replace(/[\s\-.]/g, ''); }

  function simpleHash(str) {
    let h = 5381;
    for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
    return (h >>> 0).toString(16);
  }

  /** rows: [{row, ver, cells:[...]}] */
  function buildDataset(headers, rows, meta) {
    const map = mapHeaders(headers);
    const OPTIONAL = ['depTime', 'arrTime'];
    const missing = Object.keys(CFG.COLUMN_ALIASES).filter((k) => map[k] == null && !OPTIONAL.includes(k));
    const issues = [];
    const records = [];
    const seenExact = new Map();
    const mawbCount = new Map();
    let exactDupes = 0;

    rows.forEach((r) => {
      const c = r.cells;
      const get = (k) => (map[k] != null ? c[map[k]] : '');
      const sig = JSON.stringify(c);
      if (seenExact.has(sig)) { exactDupes++; return; } // identical duplicate row -> ignore
      seenExact.set(sig, r.row);

      const mawbRaw = get('mawb');
      let mawb = String(mawbRaw == null ? '' : mawbRaw).trim();
      if (/^[-—–]+$/.test(mawb)) mawb = '';
      const bags = toNumber(get('bags'));
      const weight = toNumber(get('weight'));
      const date = parseDate(get('date'));
      const depT = map.depTime != null ? parseTime(get('depTime')) : null;
      const arrT = map.arrTime != null ? parseTime(get('arrTime')) : null;
      // keep time columns readable in exports ("23:23" instead of [23,23,0])
      if (map.depTime != null && depT) c[map.depTime] = fmtTime(depT);
      if (map.arrTime != null && arrT) c[map.arrTime] = fmtTime(arrT);
      const dep = withTime(parseDate(get('departure')), depT);
      const arr = withTime(parseDate(get('arrival')), arrT);
      const statusRaw = String(get('status') == null ? '' : get('status')).trim();
      const remarksRaw = String(get('remarks') == null ? '' : get('remarks')).trim();
      // New sheet format: Status is often blank and the progress is written in Remarks
      // ("BOOKED - 29 NOV", "Manifested - 1 DEC", "Offloaded"). Use Remarks when Status is blank.
      // Entry Form writes a generic Status ("Accepted") and the real stage in Remarks
      // ("Booked - 6 dec", "Offloaded", "Manifested - 1 DEC") → use Remarks for the bucket.
      const genericStatus = /^(accepted?|received|rcvd|n\/?a|na|-+|—)$/i.test(statusRaw);
      const remarksStage = remarksRaw && STAGE_RE.test(remarksRaw);
      const useRemarks = !statusRaw || (genericStatus && remarksStage);
      const statusText = useRemarks ? (remarksRaw || statusRaw) : statusRaw;
      const sectorN = normSector(get('sector'));
      const rec = {
        _row: r.row,
        _ver: r.ver || simpleHash(sig),
        _id: (mawb || 'ROW') + '#' + r.row,
        _cells: c,
        mawb,
        mawbKey: mawb.replace(/[\s-]/g, '').toLowerCase(),
        date, dateRaw: get('date'),
        sector: sectorN || '—',
        sectorCode: sectorCode(sectorN), service: sectorService(sectorN),
        flight: String(get('flight') || '').trim() || '—',
        flightKey: (/^\d(\.\d+)?E\+\d+$/i.test(String(get('flight')).trim()) ? '' : flightKey(get('flight'))) || '—',
        bags: bags.n, bagsOk: bags.ok,
        weight: weight.n, weightOk: weight.ok,
        departure: dep, departureRaw: get('departure'), depHasTime: !!(dep && depT),
        arrival: arr, arrivalRaw: get('arrival'), arrHasTime: !!(arr && arrT),
        statusRaw, statusText, statusFromRemarks: useRemarks && !!remarksRaw, status: normStatus(statusText),
        remarks: remarksRaw
      };
      rec.transitHrs = (rec.depHasTime && rec.arrHasTime && arr > dep) ? (arr - dep) / 36e5 : null;
      rec.statusDate = statusEventDate(statusText, date || dep);
      const isBlankCell = (v) => v === '' || v == null || /^[-—–]+$/.test(String(v).trim());
      if (!mawb) issues.push({ type: 'Missing MAWB', row: r.row, detail: 'MAWB No. is blank or "—"' });
      if (!bags.ok) issues.push({ type: 'Invalid Bags', row: r.row, mawb, detail: 'Final Bags = "' + get('bags') + '"' });
      if (!weight.ok) issues.push({ type: 'Invalid Weight', row: r.row, mawb, detail: 'Final Weight = "' + get('weight') + '"' });
      if (!isBlankCell(get('date')) && !date) issues.push({ type: 'Invalid Date', row: r.row, mawb, detail: 'Date = "' + get('date') + '"' });
      if (!isBlankCell(get('departure')) && !dep) issues.push({ type: 'Invalid Departure Date', row: r.row, mawb, detail: 'Departure = "' + get('departure') + '"' });
      if (!isBlankCell(get('arrival')) && !arr) issues.push({ type: 'Invalid Arrival Date', row: r.row, mawb, detail: 'Arrival = "' + get('arrival') + '"' });
      if (/^\d(\.\d+)?E\+\d+$/i.test(rec.flight)) issues.push({ type: 'Invalid Flight', row: r.row, mawb, detail: 'Flight = "' + rec.flight + '" (number formatting error)' });
      if (rec.status === 'Blank') issues.push({ type: 'Blank Status', row: r.row, mawb, detail: 'Status and Remarks are empty' });
      if (rec.status === 'Off Load') issues.push({ type: 'Off Load Status', row: r.row, mawb, detail: (statusRaw ? 'Status' : 'Remarks') + ' = "' + statusText + '"' });
      if (rec.status === 'Flight Cancel') issues.push({ type: 'Flight Cancelled', row: r.row, mawb, detail: (statusRaw ? 'Status' : 'Remarks') + ' = "' + statusText + '"' });
      if (rec.status === 'Flight Change') issues.push({ type: 'Flight Changed', row: r.row, mawb, detail: (statusRaw ? 'Status' : 'Remarks') + ' = "' + statusText + '"' });
      if (rec.status === 'Pending') issues.push({ type: 'Pending / Untracked', row: r.row, mawb, detail: (statusRaw ? 'Status' : 'Remarks') + ' = "' + statusText + '"' });
      if (dep && arr && arr < dep) issues.push({ type: 'Arrival before Departure', row: r.row, mawb, detail: 'Departure ' + fmtDateTime(dep) + ' → Arrival ' + fmtDateTime(arr) + ' (check Arrival Date)' });
      if (mawb) mawbCount.set(rec.mawbKey, (mawbCount.get(rec.mawbKey) || 0) + 1);
      records.push(rec);
    });

    const duplicates = [];
    mawbCount.forEach((n, k) => {
      if (n > 1) duplicates.push({ mawbKey: k, count: n, rows: records.filter((r) => r.mawbKey === k).map((r) => r._row) });
    });
    records.forEach((r) => { r.isDuplicate = r.mawbKey && mawbCount.get(r.mawbKey) > 1; });

    return { headers, map, missing, records, issues, duplicates, exactDupes, meta: meta || {} };
  }

  /* ------------------------------------------------------------------ */
  /*  Change detection vs. previous dataset                              */
  /* ------------------------------------------------------------------ */
  function diff(prevRecords, nextRecords) {
    if (!prevRecords) return null;
    const key = (r) => r.mawbKey || 'row' + r._row;
    const prev = new Map(prevRecords.map((r) => [key(r) + '|' + r._row, r]));
    const prevByKey = new Map(); prevRecords.forEach((r) => prevByKey.set(key(r), r));
    const nextByKey = new Map(); nextRecords.forEach((r) => nextByKey.set(key(r), r));
    const added = [], updated = [], removed = [];
    nextByKey.forEach((r, k) => {
      const p = prevByKey.get(k);
      if (!p) added.push(r);
      else if (p._ver !== r._ver) updated.push({ before: p, after: r });
    });
    prevByKey.forEach((r, k) => { if (!nextByKey.has(k)) removed.push(r); });
    void prev;
    return { added, updated, removed };
  }

  /* ------------------------------------------------------------------ */
  /*  Transport: Apps Script                                             */
  /* ------------------------------------------------------------------ */
  function apiUrl() { return (LS.get(URL_KEY, '') || CFG.APPS_SCRIPT_URL || '').trim(); }
  function setApiUrl(u) { if (u) LS.set(URL_KEY, u.trim()); else LS.del(URL_KEY); }

  async function call(action, payload, timeoutMs) {
    const url = apiUrl();
    if (!url) throw Object.assign(new Error('Apps Script URL not configured'), { code: 'NO_URL' });
    const body = Object.assign({ action, token: token() || undefined }, payload || {});
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs || 45000);
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // simple request -> no CORS preflight
        body: JSON.stringify(body),
        redirect: 'follow',
        signal: ctrl.signal
      });
    } catch (e) {
      throw Object.assign(new Error(e.name === 'AbortError' ? 'Request timed out' : 'Network error — check internet / Apps Script URL'), { code: 'NETWORK' });
    } finally { clearTimeout(t); }
    let data;
    const text = await res.text();
    try { data = JSON.parse(text); } catch (e) {
      throw Object.assign(new Error('Backend did not return JSON. Check that the Web App is deployed with access "Anyone".'), { code: 'BAD_RESPONSE' });
    }
    if (!data.ok && data.error === 'AUTH_REQUIRED') throw Object.assign(new Error('Login required'), { code: 'AUTH_REQUIRED' });
    return data;
  }

  /* ------------------------------------------------------------------ */
  /*  Transport: public CSV export (read-only). Returns every cell exactly */
  /*  as shown in the sheet — unlike gviz, which blanks cells whose type   */
  /*  differs from the column's majority type (e.g. text dates "01-Dec-26" */
  /*  typed by the Entry Form next to real date cells).                    */
  /* ------------------------------------------------------------------ */
  function parseCSV(text) {
    const out = []; let row = [], f = '', q = false, i = 0;
    const n = text.length;
    while (i < n) {
      const ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i += 2; continue; } q = false; i++; continue; }
        f += ch; i++; continue;
      }
      if (ch === '"') { q = true; i++; continue; }
      if (ch === ',') { row.push(f); f = ''; i++; continue; }
      if (ch === '\r') { i++; continue; }
      if (ch === '\n') { row.push(f); out.push(row); row = []; f = ''; i++; continue; }
      f += ch; i++;
    }
    if (f !== '' || row.length) { row.push(f); out.push(row); }
    return out;
  }
  async function publicCsv() {
    const url = 'https://docs.google.com/spreadsheets/d/' + CFG.SPREADSHEET_ID + '/export?format=csv&gid=' + CFG.SHEET_GID + '&_=' + Date.now();
    let text = null;
    // first load: use the request index.html already started (saves ~1 s)
    const pre = window.__sheetPrefetch;
    if (pre && CFG.SPREADSHEET_ID === '1rWzSKMDgVVw5oTzHWPXJI4Kz6vioGanmeN8BsFfCuyo' && String(CFG.SHEET_GID) === '1591422968') {
      window.__sheetPrefetch = null;
      if (Date.now() - pre.at < 15000) text = await pre.p;
    }
    if (text == null) {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 20000);
      let res;
      try { res = await fetch(url, { cache: 'no-store', signal: ctrl.signal }); }
      finally { clearTimeout(t); }
      if (!res.ok) throw Object.assign(new Error('CSV export HTTP ' + res.status), { code: 'PRIVATE' });
      text = await res.text();
    }
    if (/^\s*<(!doctype|html)/i.test(text)) throw Object.assign(new Error('Sheet is private (sign-in page returned).'), { code: 'PRIVATE' });
    const aoa = parseCSV(text);
    const hi = aoa.findIndex((r) => r.some((c) => /mawb/i.test(c)));
    if (hi < 0) throw Object.assign(new Error('No "MAWB No." header in the sheet.'), { code: 'GVIZ' });
    // trim trailing empty columns (the sheet has many blank columns)
    let width = 0; aoa.forEach((r) => { for (let c = r.length - 1; c >= width; c--) if (r[c] !== '') { width = c + 1; break; } });
    const headers = aoa[hi].slice(0, width).map((h) => String(h).trim());
    const rows = [];
    for (let r = hi + 1; r < aoa.length; r++) {
      const cells = aoa[r].slice(0, width);
      while (cells.length < width) cells.push('');
      if (cells.some((v) => String(v).trim() !== '')) rows.push({ row: r + 1, cells });
    }
    return { headers, rows, source: 'public' };
  }
  async function publicRead() {
    try { return await publicCsv(); }
    catch (e) { console.warn('[csv export] falling back to gviz:', e.message); return gviz(); }
  }

  /* ------------------------------------------------------------------ */
  /*  Transport: public gviz (JSONP, no CORS issues). Read-only.         */
  /* ------------------------------------------------------------------ */
  function gviz() {
    return new Promise((resolve, reject) => {
      const cb = '__skynet_gviz_' + Date.now();
      const s = document.createElement('script');
      const timer = setTimeout(() => { cleanup(); reject(Object.assign(new Error('Sheet is not publicly readable (sign-in required).'), { code: 'PRIVATE' })); }, 15000);
      function cleanup() { clearTimeout(timer); try { delete window[cb]; } catch (e) { window[cb] = undefined; } s.remove(); }
      window[cb] = (resp) => {
        cleanup();
        if (!resp || resp.status === 'error') return reject(Object.assign(new Error('Google Sheets returned an error: ' + (resp && resp.errors && resp.errors[0] && resp.errors[0].detailed_message || 'unknown')), { code: 'GVIZ' }));
        const cols = resp.table.cols.map((c) => c.label || '');
        let rows = resp.table.rows.map((r, i) => ({ row: i + 2, cells: (r.c || []).map((c) => (c == null ? '' : (Array.isArray(c.v) ? (c.f || c.v) : (typeof c.v === 'string' && c.v.startsWith('Date(') ? c.v : (c.v == null ? (c.f || '') : c.v))))) }));
        let headers = cols;
        if (!cols.some((h) => /mawb/i.test(h)) && rows.length) { headers = rows[0].cells.map(String); rows = rows.slice(1); }
        rows = rows.filter((r) => r.cells.some((v) => v !== '' && v != null));
        resolve({ headers, rows, source: 'public' });
      };
      let done = false;
      const origCb = window[cb];
      window[cb] = (resp) => { done = true; origCb(resp); };
      s.onerror = () => { cleanup(); reject(Object.assign(new Error('Sheet is not publicly readable.'), { code: 'PRIVATE' })); };
      // a private sheet returns a sign-in page instead of the callback
      s.onload = () => setTimeout(() => { if (!done) { cleanup(); reject(Object.assign(new Error('Sheet is private — connect the Apps Script backend.'), { code: 'PRIVATE' })); } }, 300);
      s.src = 'https://docs.google.com/spreadsheets/d/' + CFG.SPREADSHEET_ID + '/gviz/tq?gid=' + CFG.SHEET_GID + '&headers=1' + (CFG.PUBLIC_READ_RANGE ? '&range=' + encodeURIComponent(CFG.PUBLIC_READ_RANGE) : '') + '&tqx=responseHandler:' + cb + ';out:json';
      document.head.appendChild(s);
    });
  }

  /* ------------------------------------------------------------------ */
  /*  Public API                                                         */
  /* ------------------------------------------------------------------ */
  async function fetchLive() {
    // Fast path (~1 s): read the shared sheet straight from Google's CSV export.
    // Apps Script (~5 s per read) is then only used for login, status updates,
    // history and audit — or for reading if the sheet is ever made private.
    if (CFG.FAST_PUBLIC_READ !== false && CFG.ALLOW_PUBLIC_CSV_FALLBACK) {
      try {
        const g = await publicCsv();
        if (apiUrl()) {
          const signedIn = !!currentUser();
          g.needLogin = !signedIn;
          if (signedIn) g.source = 'apps-script';
        }
        return g;
      } catch (e) { console.warn('[fast read] ', e.message, '→ using backend'); }
    }
    if (apiUrl()) {
      let d;
      try { d = await call('data'); }
      catch (e) {
        // Not signed in yet: keep the dashboard LIVE by reading the sheet directly
        // (read-only). Signing in switches to the Apps Script backend (status updates).
        if (e.code === 'AUTH_REQUIRED' && CFG.ALLOW_PUBLIC_CSV_FALLBACK) {
          const g = await publicRead();
          g.needLogin = true;
          return g;
        }
        throw e;
      }
      if (!d.ok) throw Object.assign(new Error(d.error || 'Backend error'), { code: 'BACKEND' });
      if (d.user) LS.set(USER_KEY, d.user);
      return { headers: d.headers, rows: d.rows, source: 'apps-script', sheetName: d.sheetName, timezone: d.timezone, user: d.user };
    }
    if (CFG.ALLOW_PUBLIC_CSV_FALLBACK) return publicRead();
    throw Object.assign(new Error('Apps Script URL not configured'), { code: 'NO_URL' });
  }

  function saveCache(raw) {
    LS.set(CACHE_KEY, { headers: raw.headers, rows: raw.rows, source: raw.source, sheetName: raw.sheetName, syncedAt: new Date().toISOString() });
  }
  function loadCache() { return LS.get(CACHE_KEY, null); }
  function clearCache() { LS.del(CACHE_KEY); }

  /** Load a CDN library only when it is first needed (keeps first page load fast). */
  const LIBS = {
    xlsx: ['https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js'],
    pdf: ['https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js', 'https://cdn.jsdelivr.net/npm/jspdf-autotable@3.8.2/dist/jspdf.plugin.autotable.min.js']
  };
  const libPromises = {};
  function loadScript(src) {
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src)); document.head.appendChild(s); });
  }
  function loadLib(name) {
    if (name === 'xlsx' && window.XLSX) return Promise.resolve();
    if (name === 'pdf' && window.jspdf && window.jspdf.jsPDF && window.jspdf.jsPDF.API.autoTable) return Promise.resolve();
    if (!libPromises[name]) libPromises[name] = LIBS[name].reduce((p, src) => p.then(() => loadScript(src)), Promise.resolve()).catch((e) => { delete libPromises[name]; throw e; });
    return libPromises[name];
  }

  /** Local Excel/CSV file (SheetJS). Serial dates are kept as numbers -> no TZ shift. */
  async function readFile(file) {
    await loadLib('xlsx');
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array', cellDates: false });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
    let hi = aoa.findIndex((r) => r.some((c) => /mawb/i.test(String(c))));
    if (hi < 0) throw new Error('No "MAWB No." header found in the first sheet.');
    const headers = aoa[hi].map((h) => String(h).trim());
    const rows = aoa.slice(hi + 1).map((cells, i) => ({ row: hi + i + 2, cells })).filter((r) => r.cells.some((v) => v !== '' && v != null));
    return { headers, rows, source: 'file', fileName: file.name };
  }

  // auth — 10-digit mobile + password. "Remember me" keeps the session in this browser
  // (server session still expires after a few hours); otherwise it ends when the tab closes.
  function token() { return SS.get(TOKEN_KEY) || LS.get(TOKEN_KEY, '') || ''; }
  async function login(mobile, password, remember) {
    const d = await call('login', { mobile, password });
    if (!d.ok) throw new Error(d.error || 'Login failed');
    SS.del(TOKEN_KEY); LS.del(TOKEN_KEY);
    if (remember) LS.set(TOKEN_KEY, d.token); else SS.set(TOKEN_KEY, d.token);
    LS.set(USER_KEY, d.user);
    return d.user;
  }
  async function logout() {
    try { await call('logout'); } catch (e) {}
    SS.del(TOKEN_KEY); LS.del(TOKEN_KEY); LS.del(USER_KEY);
  }
  function currentUser() { return token() ? LS.get(USER_KEY, null) : null; }
  function setUser(u) { if (u) LS.set(USER_KEY, u); }
  /** Checks the saved session with the server and returns the fresh profile. */
  async function me() {
    const d = await call('me', {}, 30000);
    if (!d.ok) throw Object.assign(new Error(d.error || 'Session check failed'), { code: d.error === 'AUTH_REQUIRED' ? 'AUTH_REQUIRED' : 'BACKEND' });
    LS.set(USER_KEY, d.user);
    return d.user;
  }

  async function updateStatus(rec, newStatus) {
    return call('updateStatus', { row: rec._row, mawb: rec.mawb, oldStatus: rec.statusRaw, newStatus });
  }
  async function history(mawb) { return call('history', { mawb }); }
  async function audit(limit) { return call('audit', { limit }); }
  async function ping() { return call('ping', {}, 20000); }

  window.SheetsAPI = {
    fetchLive, buildDataset, diff, saveCache, loadCache, clearCache, readFile,
    login, logout, currentUser, setUser, me, updateStatus, history, audit, ping,
    apiUrl, setApiUrl, call, loadLib, parseCSV
  };
  window.DateUtil = { parseDate, parseTime, fmtTime, fmtDate, fmtDateTime, dayKey, startOfDay, MON, normStatus, statusEventDate, normSector };
})();
