/* ==========================================================================
   charts.js — Chart.js theme + helpers
   Charts are created once and then updated in place (no destroy/re-create),
   and only for the page that is visible (lazy rendering).
   ========================================================================== */
(function () {
  'use strict';
  const registry = {};
  const PALETTE = ['#3b82f6', '#22d3ee', '#a855f7', '#22c55e', '#f59e0b', '#ec4899', '#14b8a6', '#6366f1', '#ef4444', '#84cc16', '#f97316', '#0ea5e9'];
  const STATUS_COLORS = (window.APP_CONFIG && window.APP_CONFIG.STATUS_COLORS) || {};

  function hexA(hex, a) {
    const h = hex.replace('#', '');
    const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  }

  function applyTheme() {
    if (!window.Chart) return;
    const C = window.Chart;
    // colours follow the active theme (CSS variables set by themes.css)
    const cs = getComputedStyle(document.documentElement);
    const v = (n, d) => (cs.getPropertyValue(n) || '').trim() || d;
    const themed = document.documentElement.hasAttribute('data-theme');
    C.defaults.color = themed ? v('--muted', '#8b98b8') : '#8b98b8';
    C.defaults.font.family = "'Inter', system-ui, sans-serif";
    C.defaults.font.size = 11.5;
    C.defaults.borderColor = themed ? v('--line', 'rgba(120,150,220,0.10)') : 'rgba(120,150,220,0.10)';
    C.defaults.plugins.legend.labels.usePointStyle = true;
    C.defaults.plugins.legend.labels.boxWidth = 8;
    C.defaults.plugins.legend.labels.padding = 14;
    C.defaults.plugins.tooltip.backgroundColor = themed ? v('--surface', 'rgba(10,18,42,0.95)') : 'rgba(10,18,42,0.95)';
    C.defaults.plugins.tooltip.borderColor = themed ? v('--line-2', 'rgba(56,189,248,0.35)') : 'rgba(56,189,248,0.35)';
    C.defaults.plugins.tooltip.borderWidth = 1;
    C.defaults.plugins.tooltip.padding = 10;
    C.defaults.plugins.tooltip.titleColor = themed ? v('--text', '#e7ecf8') : '#e7ecf8';
    C.defaults.plugins.tooltip.bodyColor = themed ? v('--muted2', '#cbd5f0') : '#cbd5f0';
    C.defaults.plugins.tooltip.cornerRadius = 10;
    C.defaults.maintainAspectRatio = false;
    C.defaults.animation.duration = 1200;
    C.defaults.animation.easing = 'easeOutQuart';
    if (!C.__skyShadow) {
      // soft 3D drop-shadow under bars and donut slices
      C.register({
        id: 'skyShadow',
        beforeDatasetDraw(ch) { const t = ch.config.type; if (t !== 'bar' && t !== 'doughnut' && t !== 'pie') return; const c = ch.ctx; c.save(); c.shadowColor = 'rgba(0,0,0,0.38)'; c.shadowBlur = 12; c.shadowOffsetX = t === 'bar' ? 3 : 0; c.shadowOffsetY = 6; },
        afterDatasetDraw(ch) { const t = ch.config.type; if (t === 'bar' || t === 'doughnut' || t === 'pie') ch.ctx.restore(); }
      });
      C.__skyShadow = true;
    }
    C.defaults.elements.bar.borderRadius = 6;
    C.defaults.elements.line.tension = 0.35;
    C.defaults.elements.point.radius = 0;
    C.defaults.elements.point.hoverRadius = 5;
    Object.values(registry).forEach((ch) => { try { if (ch && ch.options) { ch.options.color = C.defaults.color; ['x', 'y', 'r'].forEach((k) => { const sc = ch.options.scales && ch.options.scales[k]; if (sc) { sc.ticks = Object.assign(sc.ticks || {}, { color: C.defaults.color }); sc.grid = Object.assign(sc.grid || {}, { color: C.defaults.borderColor }); if (sc.angleLines) sc.angleLines.color = C.defaults.borderColor; if (sc.pointLabels) sc.pointLabels.color = C.defaults.color; } }); if (ch.options.plugins && ch.options.plugins.legend && ch.options.plugins.legend.labels) ch.options.plugins.legend.labels.color = C.defaults.color; /* set only the colour: copying the labels object breaks doughnut legends */ ch.update('none'); } } catch (e) {} });
  }

  const fmtNum = (v) => (typeof v === 'number' ? v.toLocaleString('en-IN', { maximumFractionDigits: 1 }) : v);

  function baseOptions(extra) {
    return Object.assign({
      responsive: true,
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ' ' + (c.dataset.label ? c.dataset.label + ': ' : '') + fmtNum(c.parsed.y ?? c.parsed) } } },
      scales: {
        x: { grid: { display: false }, ticks: { maxRotation: 45, autoSkip: true, maxTicksLimit: 16 } },
        y: { beginAtZero: true, ticks: { callback: (v) => fmtNum(v) } }
      }
    }, extra || {});
  }

  /** Create or update a chart in place. */
  function set(id, type, data, options) {
    if (!window.Chart) return null;
    const el = document.getElementById(id);
    if (!el) return null;
    let ch = registry[id];
    options = options || {};
    hoverStyle(type, data);
    // smooth (not instant) grow / pop when the pointer moves over a bar or slice
    options.transitions = Object.assign({ active: { animation: { duration: 450, easing: 'easeOutBack' } } }, options.transitions || {});
    if (ANIM[type]) options.animation = Object.assign({}, ANIM[type], options.animation && options.animation.onComplete ? { onComplete: options.animation.onComplete } : {});
    if (ch && ch.config.type !== type) { ch.destroy(); ch = null; }
    if (!ch) {
      registry[id] = new window.Chart(el.getContext('2d'), { type, data, options });
      hookChart(registry[id]);
      return registry[id];
    }
    if (type === 'doughnut' || type === 'pie') options.rotation = ch.options.rotation || 0;
    ch.data.labels = data.labels;
    // keep dataset objects when count matches -> smooth animated transition
    if (ch.data.datasets.length === data.datasets.length) {
      data.datasets.forEach((d, i) => Object.assign(ch.data.datasets[i], d));
    } else ch.data.datasets = data.datasets;
    ch.options = options;
    ch.update();
    return ch;
  }

  function gradient(ctxId, color) {
    const el = document.getElementById(ctxId);
    if (!el) return color;
    const ctx = el.getContext('2d');
    const h = el.parentElement ? el.parentElement.clientHeight || 300 : 300;
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, hexA(color, 0.95));
    g.addColorStop(1, hexA(color, 0.25));
    return g;
  }
  function areaFill(ctxId, color) {
    const el = document.getElementById(ctxId);
    if (!el) return hexA(color, 0.2);
    const ctx = el.getContext('2d');
    const h = el.parentElement ? el.parentElement.clientHeight || 300 : 300;
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, hexA(color, 0.45));
    g.addColorStop(1, hexA(color, 0));
    return g;
  }

  /* bars rise from the bottom one after another (Chart.js starts bars at the base line) */
  /* SLOW-MOTION entrance animations, applied to EVERY chart of that type (see set()) */
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const riseAnim = { duration: 2600, easing: 'easeOutCubic',            // bars grow slowly from the bottom
    delay: (c) => (c.type === 'data' && c.mode === 'default' ? Math.min(c.dataIndex * 90, 1400) + c.datasetIndex * 220 : 0) };
  const lineAnim = { duration: 2400, easing: 'easeOutCubic',            // lines rise from the bottom
    delay: (c) => (c.type === 'data' && c.mode === 'default' ? Math.min(c.dataIndex * 25, 900) : 0) };
  const donutAnim = { animateRotate: true, animateScale: true, duration: 3000, easing: 'easeInOutCubic' }; // slow spin-in
  const ANIM = { bar: riseAnim, line: lineAnim, doughnut: donutAnim, pie: donutAnim, radar: { duration: 2400, easing: 'easeOutCubic' } };

  /* Donuts keep turning slowly after they appear (pauses on hover so clicks/tooltips stay easy). */
  const SPIN_DEG_PER_SEC = 9;                       // one full turn ≈ 40 s
  let spinLast = 0;
  function spinLoop(t) {
    requestAnimationFrame(spinLoop);
    if (reduceMotion || document.hidden || t - spinLast < 50) return;   // ~20 fps is enough for a slow turn
    const dt = spinLast ? (t - spinLast) / 1000 : 0; spinLast = t;
    Object.values(registry).forEach((ch) => {
      try {
        const ty = ch && ch.config.type;
        if (ty !== 'doughnut' && ty !== 'pie') return;
        if (!ch.canvas.offsetParent || ch.$hover || Date.now() < (ch.$spinAfter || 0)) return;
        ch.options.rotation = ((ch.options.rotation || 0) + SPIN_DEG_PER_SEC * dt) % 360;
        ch.update('none');
      } catch (e) {}
    });
  }
  requestAnimationFrame(spinLoop);
  /* Mouse-hover animation for EVERY chart:
     - pointer enters a chart → bars rise again from the bottom / donut spins in again (slow motion)
       (at most once every 5 s per chart so it doesn't keep restarting)
     - the bar / slice / point under the pointer pops out and glows (see hover styles in set()) */
  const HOVER_REPLAY_GAP = 5000;
  function hookChart(ch) {
    if (!ch || ch.$hooked) return;
    ch.$hooked = true;
    const ty = ch.config.type;
    const isDonut = ty === 'doughnut' || ty === 'pie';
    ch.canvas.addEventListener('mouseenter', () => {
      ch.$hover = true;
      if (reduceMotion) return;
      const now = Date.now();
      if (now - (ch.$lastHoverPlay || 0) < HOVER_REPLAY_GAP || now < (ch.$spinAfter || 0)) return;
      ch.$lastHoverPlay = now;
      try {
        if (isDonut) ch.$spinAfter = now + donutAnim.duration;
        ch.reset(); ch.update();
      } catch (e) {}
    });
    ch.canvas.addEventListener('mouseleave', () => { ch.$hover = false; });
    if (isDonut) ch.$spinAfter = Date.now() + donutAnim.duration;
  }
  const hookDonut = hookChart;

  /* hover styling: lighter colour + glowing white edge on the hovered element */
  function lighten(c) {
    if (typeof c !== 'string' || c[0] !== '#') return c;
    const h = c.replace('#', ''); const n = parseInt(h.length === 3 ? h.split('').map((x) => x + x).join('') : h, 16);
    const f = (v) => Math.min(255, Math.round(v + (255 - v) * 0.28));
    return 'rgb(' + f((n >> 16) & 255) + ',' + f((n >> 8) & 255) + ',' + f(n & 255) + ')';
  }
  function hoverStyle(type, data) {
    (data.datasets || []).forEach((d) => {
      if (type === 'bar') {
        const solid = d.borderColor || d.backgroundColor;
        if (d.hoverBackgroundColor == null) d.hoverBackgroundColor = Array.isArray(solid) ? solid.map(lighten) : lighten(typeof solid === 'string' ? solid : '#60a5fa');
        if (d.hoverBorderColor == null) d.hoverBorderColor = 'rgba(255,255,255,0.85)';
        if (d.hoverBorderWidth == null) d.hoverBorderWidth = 2;
      } else if (type === 'doughnut' || type === 'pie') {
        if (Array.isArray(d.backgroundColor) && d.hoverBackgroundColor == null) d.hoverBackgroundColor = d.backgroundColor.map(lighten);
        d.hoverOffset = 22; d.hoverBorderColor = 'rgba(255,255,255,0.9)'; d.hoverBorderWidth = 3;
      } else if (type === 'line') {
        if (d.pointHoverRadius == null) d.pointHoverRadius = 7;
        if (d.pointHoverBorderWidth == null) d.pointHoverBorderWidth = 3;
        if (d.pointHoverBorderColor == null) d.pointHoverBorderColor = '#fff';
      }
    });
  }

  /** Replay the entrance animation (bars grow up, donuts spin in) for charts inside `root`. */
  function replay(root) {
    const scope = typeof root === 'string' ? document.querySelector(root) : (root || document);
    Object.values(registry).forEach((ch) => {
      try {
        if (!ch || !ch.canvas || !ch.canvas.offsetParent) return;          // only visible charts
        if (scope && scope !== document && !scope.contains(ch.canvas)) return;
        const t = ch.config.type; if (t !== 'bar' && t !== 'doughnut' && t !== 'pie' && t !== 'line') return;
        if (t === 'doughnut' || t === 'pie') { ch.$spinAfter = Date.now() + donutAnim.duration; }
        ch.reset(); ch.update();
      } catch (e) {}
    });
  }

  // ---------- builders ----------
  function bar(id, labels, values, opts) {
    opts = opts || {};
    const color = opts.color || '#3b82f6';
    return set(id, 'bar', {
      labels,
      datasets: [{ label: opts.label || '', data: values, backgroundColor: opts.colors || gradient(id, color), borderColor: opts.colors || color, borderWidth: 0, maxBarThickness: 38 }]
    }, baseOptions(Object.assign({
      animation: riseAnim,
      indexAxis: opts.horizontal ? 'y' : 'x',
      onClick: opts.onClick ? (e, els) => { if (els.length) opts.onClick(labels[els[0].index]); } : undefined,
      scales: opts.horizontal
        ? { x: { beginAtZero: true, ticks: { callback: (v) => fmtNum(v) } }, y: { grid: { display: false } } }
        : baseOptions().scales
    }, opts.extra || {})));
  }

  function line(id, labels, series, opts) {
    opts = opts || {};
    const datasets = series.map((s, i) => {
      const c = s.color || PALETTE[i % PALETTE.length];
      return { label: s.label, data: s.data, borderColor: c, backgroundColor: opts.area ? areaFill(id, c) : hexA(c, 0.2), fill: !!opts.area, borderWidth: 2.4, pointRadius: s.data.length < 40 ? 3 : 0, pointBackgroundColor: c, type: s.type || undefined, yAxisID: s.yAxisID || 'y', order: s.order };
    });
    const o = baseOptions(opts.extra || {});
    o.plugins.legend.display = series.length > 1;
    if (opts.dualAxis) o.scales.y1 = { position: 'right', beginAtZero: true, grid: { drawOnChartArea: false }, ticks: { callback: (v) => fmtNum(v) } };
    return set(id, 'line', { labels, datasets }, o);
  }

  function stacked(id, labels, series, opts) {
    opts = opts || {};
    const datasets = series.map((s, i) => ({ label: s.label, data: s.data, backgroundColor: s.color || PALETTE[i % PALETTE.length], borderWidth: 0, maxBarThickness: 40, borderRadius: 3 }));
    const o = baseOptions({ animation: riseAnim });
    o.plugins.legend.display = true;
    o.indexAxis = opts.horizontal ? 'y' : 'x';
    o.scales = { x: { stacked: true, grid: { display: false }, ticks: { autoSkip: true, maxRotation: 45 } }, y: { stacked: true, beginAtZero: true, ticks: { callback: (v) => fmtNum(v) } } };
    if (opts.horizontal) o.scales = { x: { stacked: true, beginAtZero: true }, y: { stacked: true, grid: { display: false } } };
    if (opts.onClick) o.onClick = (e, els) => { if (els.length) opts.onClick(labels[els[0].index]); };
    return set(id, 'bar', { labels, datasets }, o);
  }

  function grouped(id, labels, series) {
    const datasets = series.map((s, i) => ({ label: s.label, data: s.data, backgroundColor: s.color || PALETTE[i % PALETTE.length], borderWidth: 0, maxBarThickness: 22 }));
    const o = baseOptions({ animation: riseAnim }); o.plugins.legend.display = true;
    return set(id, 'bar', { labels, datasets }, o);
  }

  function doughnut(id, labels, values, colors, opts) {
    opts = opts || {};
    const total = values.reduce((a, b) => a + b, 0);
    return set(id, 'doughnut', {
      labels,
      datasets: [{ data: values, backgroundColor: colors, borderColor: 'rgba(7,13,31,0.9)', borderWidth: 3, hoverOffset: 14, borderRadius: 6, spacing: 2 }]
    }, {
      responsive: true, maintainAspectRatio: false, cutout: opts.cutout || '70%', animation: donutAnim,
      onClick: opts.onClick ? (e, els) => { if (els.length) opts.onClick(labels[els[0].index]); } : undefined,
      plugins: {
        legend: { display: !!opts.legend, position: 'right' },
        tooltip: { callbacks: { label: (c) => ' ' + c.label + ': ' + fmtNum(c.parsed) + ' (' + (total ? (c.parsed / total * 100).toFixed(1) : 0) + '%)' } }
      }
    });
  }

  function radar(id, labels, series) {
    const datasets = series.map((s, i) => {
      const c = PALETTE[i % PALETTE.length];
      return { label: s.label, data: s.data, borderColor: c, backgroundColor: hexA(c, 0.15), borderWidth: 2, pointRadius: 2 };
    });
    return set(id, 'radar', { labels, datasets }, {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: true, position: 'bottom' }, tooltip: { callbacks: { label: (c) => ' ' + c.dataset.label + ': ' + c.parsed.r.toFixed(0) + '%' } } },
      scales: { r: { beginAtZero: true, max: 100, angleLines: { color: 'rgba(120,150,220,0.15)' }, grid: { color: 'rgba(120,150,220,0.15)' }, pointLabels: { color: '#aebbd9', font: { size: 11 } }, ticks: { display: false } } }
    });
  }

  window.ChartKit = { applyTheme, replay, set, bar, line, stacked, grouped, doughnut, radar, PALETTE, STATUS_COLORS, hexA, registry, fmtNum };
})();
