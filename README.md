# SKYNET EXPRESS INDIA PVT. LTD. — 3D Flight & MAWB Tracking Analytics Dashboard

A live dashboard for the **MAWB Tracking** Google Sheet (`Flight Data` tab, gid 1591422968).
Data refreshes in near real-time: every 30 seconds while the dashboard is open, and immediately when you switch back to its tab.
Frontend: HTML/CSS/Vanilla JS + Chart.js, Three.js, SheetJS, jsPDF, Lucide.
Backend: Google Apps Script (reads the sheet, handles login and status updates). The browser never holds Google keys.

```
skynet-mawb-dashboard/
├── index.html        layout: sidebar, header, filters, 10 pages
├── style.css         dark navy / glassmorphism / 3D theme, responsive
├── config.js         public settings (Apps Script URL, refresh time, column aliases)
├── sheets-api.js     data layer: fetch, header mapping, date parsing, cache, change detection
├── charts.js         Chart.js theme + in-place chart updates
├── three-scene.js    3D particle background + Live Tracking globe
├── script.js         app logic: KPIs, search, tracking, tables, analytics, reports, alerts
├── backend/Code.gs   Google Apps Script backend (API + users + audit log)
└── README.md
```

---

## 1. Connect the Google Sheet

### Option A — View only (works right now, no setup)
The sheet is shared as **Anyone with the link → Viewer**, so you can simply open `index.html`. With `APPS_SCRIPT_URL` empty, the dashboard reads the sheet live in **public read-only** mode: all KPIs, charts, search, reports and auto-refresh work.
Login, the status dropdown and the audit log need Option B.
Note: in this mode anyone who has the sheet link can read the shipment data.

### Option B — Full mode with login + status updates (one-time, about 10 minutes)
The dashboard talks to your own Apps Script Web App, which can also write the Status column.
(This also works if you later make the sheet private again.)

1. Open the sheet → **Extensions → Apps Script**.
2. Delete the sample code, paste all of `backend/Code.gs`, and click **Save**.
3. Pick the function **`setup`** in the toolbar and click **Run**. Google asks for permission: choose your account (`dataanalyst.skynet@gmail.com`), click **Advanced → Go to project → Allow**.
   This creates two new tabs. Your shipment data is not changed.
   - `Dashboard_Users`: login accounts (row 2 = `dataanalyst.skynet@gmail.com`, role Admin)
   - `Status_Audit_Log`: every status change made from the dashboard
4. In `Dashboard_Users`, type a password (at least 6 characters) in column **F** for each user. Then run **`hashPasswords`**, or use the sheet menu **SKYNET Dashboard → 2. Hash typed passwords**.
   The password is stored only as a salted SHA-256 hash, and column F is cleared.
5. **Deploy → New deployment → ⚙ → Web app**
   - Execute as: **Me**
   - Who has access: **Anyone** (the script still checks the login itself)
   - Click **Deploy** and copy the URL that ends in `/exec`.
6. Paste the URL in **one** of these places:
   - `config.js` → `APPS_SCRIPT_URL: 'https://script.google.com/macros/s/…/exec'` (for everyone), **or**
   - Dashboard → **Settings → Apps Script Web App URL → Save & Connect** (this browser only).
7. Sign in with the username/email and password from step 4.

> **Updating the backend later:** after you edit `Code.gs`, go to **Deploy → Manage deployments → ✏ → Version: New version → Deploy**. The URL stays the same.

### Users & roles (sheet `Dashboard_Users`)
| Role | Can do |
|---|---|
| **Admin** | Everything, including status updates and the audit log |
| **Manager** | Dashboards, reports, status updates |
| **Viewer** | Read-only |

To add a user, add a row, choose the Role, set Active = YES, type a password in column F and run `hashPasswords`.
To block a user, set Active = NO.

Optional: set `PUBLIC_READ: true` in `Code.gs` to let anyone with the dashboard link **view** without a login. Status updates always need Admin or Manager.

---

## 2. Run / deploy the dashboard

It is a static site, so no build step is needed.

- **GitHub Pages:** push the folder to a repo → Settings → Pages → Deploy from branch → `/root`.
- **Netlify / Vercel:** drag and drop the folder.
- **Local test:** `npx serve .` or `python -m http.server 8080` inside the folder, then open `http://localhost:8080`.
  (Opening `index.html` by double-click also works in most browsers.)

An internet connection is needed for the CDN libraries and Google.

---

## 3. How the data is handled

| Topic | Behaviour |
|---|---|
| Live sync | Loads on open, **auto-refreshes every 5 minutes** (can be turned off in Settings), plus the **Refresh Data** button. |
| Status indicator | Connected · Syncing · Offline · Sync Failed (sidebar). The Last Synced time is shown in the header. |
| Cache | The last good dataset is kept in the browser. If Google is unreachable, the cached copy is shown with a clear warning banner. |
| No fake data | Nothing is invented. If the sheet can't be reached and there's no cache, a "connect" panel with these steps is shown. |
| Columns | Detected from the header row by name, so column order can change. Settings → Column Mapping shows the result. |
| Dates | The sheet has `03-08-2026`, `05/08/2026`, `04-08-2026 \| 23:23` and real date cells; all of these are read as **day-month-year**. They are displayed as **DD-MMM-YY** (e.g. `04-Aug-26`). Dates are built from their parts, so there is no timezone shift. |
| Status text | The Status column is free text (e.g. "ARRIVED", "Delivered on 12 Nov", "OFFLOADED", "Booked - 1 dec 2026"). The **original text is never changed**. For counting, each text is put in a bucket: Booked · Manifest · Departed · Transit · Arrived · Delivered · Off Load · Flight Change · Flight Cancel · Pending · Blank. Blank or unclear text is **never counted as Delivered**. Status Analysis → "How status text is bucketed" lists every text and its bucket. |
| Duplicates | Fully identical rows are counted once. A MAWB that appears on several different rows is flagged in Alerts and in Tracking. |
| Change detection | Each refresh compares with the previous data and reports **new / updated / removed** rows (toast + Alerts → Sync Change Log). |
| Data quality | Alerts → Data Quality lists blank MAWBs ("—"), invalid numbers, unreadable dates, broken flight numbers like `6.00E+03`, and Off Load/Pending statuses. |

### Status update (dropdown in tables and on the Tracking page)
- Only shown to **Admin/Manager** users when connected through Apps Script.
- Asks for confirmation → updates the screen immediately → writes **only the Status cell** of that row.
- The server checks that the row still holds the same **MAWB No.** If rows were inserted or deleted, it finds the MAWB again.
- **Conflict check:** if someone else changed that status in the meantime, the update is refused with a "Refresh now" button, so nothing is silently overwritten.
- Uses a script lock against simultaneous writes.
- Each change is written to `Status_Audit_Log` (time, user, role, row, MAWB, old → new). You can see it in Settings → Status Audit Log and in the MAWB's Tracking history.

### Delayed shipments (Alerts)
- **Estimated:** the Flight Arrival Date is in the past, but the status is not Arrived or Delivered.
- **Confirmed:** the status or remarks mention offload / delay / cancel / hold etc. (the word list is `CONFIRMED_DELAY_KEYWORDS` in `config.js`).

---

## 4. Pages
Overview (9 KPI cards, Shipment Activity, Status donut, Quick Actions, Recent Shipments, 3D live globe, Executive BI) · MAWB Tracking (instant search with suggestions, timeline BOOKED → ACCEPTED → DEPARTED → ARRIVED → DELIVERED) · All Shipments (search, sort, pagination 10/25/50/100, status dropdown, Excel export) · Sector Analysis (summary table and charts A–H) · Flight Analysis (charts 1–6) · Trend Analysis (Daily/Weekly/Monthly/Yearly, Today … This Year quick ranges, MoM growth, yearly sector table) · Status Analysis · Reports (8 reports × Excel/CSV/PDF, all respecting filters) · Alerts · Settings.

The global filters (From/To Date, Sector, Flight, Status, MAWB) apply to every KPI, chart, table and report.
Clicking a KPI, chart bar, sector or flight drills down to its shipments. `Ctrl+K` focuses the MAWB search.

---

## 5. Testing checklist
1. **Settings → Test Connection** should show "✅ Backend reachable".
2. Sign in → the sidebar shows **Connected** and the record count should match the sheet (FLIGHT REPORT currently has ≈848 rows).
3. Pick one MAWB in the sheet. Search part of its number, then check that Date, Sector, Flight, Bags, Weight and dates match on the Tracking page.
4. Change a value in the sheet → click **Refresh Data** → you should see the "1 updated" toast.
5. Change a status from the dashboard → check that only that Status cell changed in the sheet and that a row appeared in `Status_Audit_Log`.
6. Conflict test: open the dashboard in two browsers, change the same MAWB's status in both → the second one should get the "Conflict" message.
7. Sign in as a Viewer → there should be no dropdown, only read-only status pills.
8. Turn off Wi-Fi → Refresh → the cached data banner should appear and the status should show Offline/Sync Failed.
9. Reports → export each format with a filter applied → the file contents should follow the filter.

## 6. Configuration (`config.js`)
`APPS_SCRIPT_URL`, `AUTO_REFRESH_SECONDS` (real-time polling, default 30 s), `DATE_ORDER` (`DMY`), `STATUS_COLORS`, `ORIGIN_AIRPORT` (`DEL`, used to draw globe routes for sectors like "MEL SAVER"), `CONFIRMED_DELAY_KEYWORDS`, `COLUMN_ALIASES`.

---
## v2 — New sheet format + Themes (02-Dec-2026)
- **Sheet:** `1rWzSKMDgVVw5oTzHWPXJI4Kz6vioGanmeN8BsFfCuyo`, tab gid `1591422968` (config.js + backend/Code.gs).
- **Columns:** Full Date · Sector · Flight · MAWB No. · Final Bags · Final Weight · Departure Date · Departure Time · Arrival Date · Arrival Time · Status · Remarks.
- Departure/Arrival **time** is merged with the date (shown as `29-Nov-26 00:36`). Avg Transit (Hrs) KPI = Arrival − Departure (local clock times).
- If **Status is blank**, the status is read from **Remarks** (BOOKED / Manifested / Offloaded …). Stage "Accepted" is renamed **Manifested**.
- Sector typos auto-fixed (DBX→DXB, CBM→CMB); "SAVER / NOON / TOLL" kept as service.
- New data check: **Arrival before Departure**.
- Status dropdown (coloured dots) writes: DEPARTED, ARRIVED, DELIVERED, PENDING, OFF LOAD, MANIFEST, TRANSIT, FLIGHT CHANGE, FLIGHT CANCEL.
- **Themes** (palette button in top bar): Baby Pink, Peacock Blue, Black & Orange, SKYNET Red (default), Purple Aurora, Classic Navy — `themes.css` + `themes.js`.
- Old files backed up in `_backup_before_v2/`.
- **Apps Script users:** paste the new `backend/Code.gs` into the script editor and Deploy → Manage deployments → Edit → New version.

---
## v3 — Mobile login, roles, My Profile, User Management (07-Dec-2026)
- **Login page** opens first: 10-digit **mobile number + password**. Nothing is loaded before login.
- **Default password** for every new user (and after a reset): **`skynet@123`**. Users see a reminder to change it.
- Users are saved in the Google Sheet tab **`Dashboard_Users`** (User ID · Mobile · Name · Email · Role · Active · Password Hash · Photo · Created · Last Login · Updated). The tab is created automatically on the first login (old empty tab is replaced).
- **First Admin: Rinki** — login `7503699636` / `skynet@123` (set in `backend/Code.gs` → `DEFAULT_ADMIN_MOBILE`). Rinki can change her mobile, email, photo and password in **My Profile**.
- **Roles**
  | Role | Can do |
  |---|---|
  | **Admin** | Everything: add / edit / delete shipment rows, status dropdown, User Management (add / edit / block / delete users, reset password), Settings, Audit Log, Entry Form |
  | **Viewer** | View only: dashboards, search, tracking, reports/exports |
- **My Profile** (top-right menu): change name, mobile (login ID), email, photo, password.
- Passwords are stored only as salted SHA-256 hashes. 5 wrong attempts lock that mobile for 15 min (menu **SKYNET Dashboard → Reset login lock**).
- A user can also be added straight in the sheet: type Mobile, Name, Role, Active = YES and leave Password Hash blank → password is `skynet@123`.

### Updating the backend (required once)
1. Sheet → **Extensions → Apps Script** → open `Code.gs` → replace everything with the new `backend/Code.gs` → **Save**. (Keep `FormEntry.gs` as it is.)
2. **Deploy → Manage deployments → ✏ Edit → Version: New version → Deploy.** The /exec URL stays the same.
3. Open the dashboard → sign in as Rinki (`7503699636` / `skynet@123`) → change the password.
