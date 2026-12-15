/* ==========================================================================
   SKYNET MAWB Dashboard — configuration
   Only PUBLIC values belong here. No API keys, OAuth secrets or service
   account files — the Apps Script backend holds all Google access.
   ========================================================================== */
window.APP_CONFIG = {
  COMPANY: 'SKYNET EXPRESS INDIA PVT. LTD.',
  APP_NAME: 'Flight & MAWB Tracking',

  // Google Sheet being tracked (shown in Settings, used for "Open Sheet" link)
  SPREADSHEET_ID: '1rWzSKMDgVVw5oTzHWPXJI4Kz6vioGanmeN8BsFfCuyo',
  SHEET_GID: 1591422968,

  /* Paste your Apps Script Web App URL here after deployment
     (Deploy → New deployment → Web app → copy URL ending in /exec).
     It can also be set at runtime from Settings (saved in this browser). */
  APPS_SCRIPT_URL: 'https://script.google.com/macros/s/AKfycbyedJ8DzCw-vlcDr5kHBzwtpJi-IW0SbLFCJu-qSKPtOURseKo-WFxigBlcmH0JZ4ut8w/exec',

  /* Read-only mode WITHOUT Apps Script: works because the sheet is shared
     "Anyone with the link – Viewer". Used automatically when APPS_SCRIPT_URL
     is empty. Status updates / login / audit still need the Apps Script URL. */
  ALLOW_PUBLIC_CSV_FALLBACK: true,
  /* Read data from the sheet's CSV export (~1 s) even when signed in; Apps Script is used
     for login / status updates. Set false to always read through Apps Script. */
  FAST_PUBLIC_READ: true,
  // Columns read in public mode. The sheet has ~120 empty columns after J; limiting
  // the range keeps the download small. Widen it if you add columns beyond Z.
  PUBLIC_READ_RANGE: 'A:L',   // new format: Full Date … Remarks (12 columns)

  /* Real-time sync: the dashboard re-reads the Google Sheet every N seconds
     (only while the tab is visible) and also immediately when you come back
     to the tab or the internet reconnects. The CSV read takes ~1 s, and the page
     re-draws only when the data actually changed. 5 s minimum. */
  AUTO_REFRESH_SECONDS: 5,
  DATE_ORDER: 'DMY',          // how to read ambiguous text dates like 03/04/2026 (India = DMY)
  // Values written to the sheet's Status column (sheet uses UPPER CASE, e.g. ARRIVED).
  // Order = order shown in the status dropdown.
  // Same list as the MAWB-Tracking entry form (Accepted added so both apps match)
  STATUSES: ['ACCEPTED', 'ARRIVED', 'DELIVERED', 'DEPARTED', 'FLIGHT CANCEL', 'FLIGHT CHANGE', 'MANIFEST', 'OFF LOAD', 'PENDING', 'TRANSIT'],   // A → Z
  // Dropdown labels (same order as STATUSES) → bucket used for colour / counting
  STATUS_OPTIONS: [   // A → Z, same order as the MAWB-Tracking entry form
    { value: 'ACCEPTED', label: 'Accepted', bucket: 'Accepted' },
    { value: 'ARRIVED',  label: 'Arrived',  bucket: 'Arrived' },
    { value: 'DELIVERED', label: 'Delivered', bucket: 'Delivered' },
    { value: 'DEPARTED', label: 'Departed', bucket: 'Departed' },
    { value: 'FLIGHT CANCEL', label: 'Flight Cancel', bucket: 'Flight Cancel' },
    { value: 'FLIGHT CHANGE', label: 'Flight Change', bucket: 'Flight Change' },
    { value: 'MANIFEST', label: 'Manifest', bucket: 'Manifest' },
    { value: 'OFF LOAD', label: 'Off Load', bucket: 'Off Load' },
    { value: 'PENDING',  label: 'Pending',  bucket: 'Pending' },
    { value: 'TRANSIT',  label: 'Transit',  bucket: 'Transit' }
  ],
  STATUS_COLORS: {
    Booked: '#64748b',
    Accepted: '#2563eb',
    Manifest: '#0891b2',
    Departed: '#f97316',
    Transit: '#4f46e5',
    Arrived: '#9333ea',
    Delivered: '#16a34a',
    'Off Load': '#dc2626',
    'Flight Change': '#db2777',
    'Flight Cancel': '#7f1d1d',
    Pending: '#ca8a04',
    Blank: '#475569'
  },
  // Status buckets (free-text status in the sheet is kept as-is; buckets are for counting)
  STATUS_BUCKETS: ['Booked', 'Accepted', 'Manifest', 'Departed', 'Transit', 'Arrived', 'Delivered', 'Off Load', 'Flight Change', 'Flight Cancel', 'Pending', 'Blank'],
  ORIGIN_AIRPORT: 'DEL',      // used to draw the route on the 3D globe when Sector has only the destination
  // Remarks containing any of these words mark a delay as "Confirmed" (operational)
  CONFIRMED_DELAY_KEYWORDS: ['delay', 'delayed', 'offload', 'offloaded', 'cancel', 'missed', 'held', 'hold', 'short shipped', 'reschedul', 'flight change', 'flight changed'],

  // Header aliases → internal keys. Matching ignores case, spaces and dots.
  COLUMN_ALIASES: {
    date:      ['fulldate', 'date', 'bookingdate', 'awbdate'],
    sector:    ['sector', 'route', 'destination'],
    flight:    ['flight', 'flightno', 'flightnumber'],
    mawb:      ['mawbno', 'mawb', 'mawbnumber', 'masterawb'],
    bags:      ['finalbags', 'bags', 'noofbags', 'totalbags'],
    weight:    ['finalweight', 'weight', 'grossweight', 'finalweightkg', 'weightkg'],
    departure: ['flightdeparturedate', 'departuredate', 'depdate', 'etd', 'std'],
    depTime:   ['departuretime', 'deptime', 'etdtime', 'stdtime'],
    arrival:   ['flightarrivaldate', 'arrivaldate', 'arrdate', 'eta', 'sta'],
    arrTime:   ['arrivaltime', 'arrtime', 'etatime', 'statime'],
    status:    ['status', 'currentstatus', 'shipmentstatus'],
    remarks:   ['remarks', 'remark', 'comments', 'notes']
  }
};
