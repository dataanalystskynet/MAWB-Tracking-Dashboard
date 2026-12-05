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
  APPS_SCRIPT_URL: '',

  /* Read-only mode WITHOUT Apps Script: works because the sheet is shared
     "Anyone with the link – Viewer". Used automatically when APPS_SCRIPT_URL
     is empty. Status updates / login / audit still need the Apps Script URL. */
  ALLOW_PUBLIC_CSV_FALLBACK: true,
  // Columns read in public mode. The sheet has ~120 empty columns after J; limiting
  // the range keeps the download small. Widen it if you add columns beyond Z.
  PUBLIC_READ_RANGE: 'A:L',   // new format: Full Date … Remarks (12 columns)

  AUTO_REFRESH_MINUTES: 5,
  DATE_ORDER: 'DMY',          // how to read ambiguous text dates like 03/04/2026 (India = DMY)
  // Values written to the sheet's Status column (sheet uses UPPER CASE, e.g. ARRIVED)
  STATUSES: ['BOOKED', 'MANIFESTED', 'DEPARTED', 'ARRIVED', 'DELIVERED', 'OFFLOADED'],
  STATUS_COLORS: {
    Booked: '#64748b',
    Manifested: '#3b82f6',
    Departed: '#f59e0b',
    Arrived: '#a855f7',
    Delivered: '#22c55e',
    Exception: '#ef4444',
    Pending: '#eab308',
    Blank: '#475569'
  },
  // Status buckets (free-text status in the sheet is kept as-is; buckets are for counting)
  STATUS_BUCKETS: ['Booked', 'Manifested', 'Departed', 'Arrived', 'Delivered', 'Exception', 'Pending', 'Blank'],
  ORIGIN_AIRPORT: 'DEL',      // used to draw the route on the 3D globe when Sector has only the destination
  // Remarks containing any of these words mark a delay as "Confirmed" (operational)
  CONFIRMED_DELAY_KEYWORDS: ['delay', 'delayed', 'offload', 'offloaded', 'cancel', 'missed', 'held', 'hold', 'short shipped', 'reschedul'],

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
