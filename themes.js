/* ==========================================================================
   themes.js — theme switcher (5 gradient themes + Classic Navy)
   Saves the choice in this browser, recolours charts + 3D scene,
   and plays a 3D flip when switching.
   ========================================================================== */
(function () {
  'use strict';
  const KEY = 'skynet_mawb_theme';
  const THEMES = [
    { id: 'pink',        name: 'Baby Pink',      g: ['#ec4899', '#f472b6', '#c084fc'], bg: ['#ffe4f0', '#f5d0fe'], three: ['#ec4899', '#f472b6', '#c084fc', '#fb7185'] },
    { id: 'peacock',     name: 'Peacock Blue',   g: ['#0077b6', '#00b4d8', '#00c9a7'], bg: ['#011c27', '#045b63'], three: ['#00b4d8', '#00c9a7', '#48cae4', '#3a86ff'] },
    { id: 'blackorange', name: 'Black & Orange', g: ['#ff3d00', '#ff7a00', '#ffb347'], bg: ['#050505', '#2e1200'], three: ['#ff7a00', '#ff3d00', '#ffb347', '#ffd29d'] },
    { id: 'skynet',      name: 'SKYNET Red',     g: ['#c8102e', '#e32b2b', '#ff6b5a'], bg: ['#15171b', '#34151a'], three: ['#e32b2b', '#ff6b5a', '#9ca3af', '#d1d5db'] },
    { id: 'aurora',      name: 'Purple Aurora',  g: ['#7c3aed', '#c026d3', '#06b6d4'], bg: ['#0e0225', '#2a0b55'], three: ['#8b5cf6', '#ec4899', '#06b6d4', '#c084fc'] },
    { id: 'classic',     name: 'Classic Navy',   g: ['#2563eb', '#3b82f6', '#06b6d4'], bg: ['#070d1f', '#142a66'], three: ['#38bdf8', '#6366f1', '#22d3ee', '#a855f7'] }
  ];
  const byId = (id) => THEMES.find((t) => t.id === id) || THEMES[1];

  function current() { try { return localStorage.getItem(KEY) || 'skynet'; } catch (e) { return 'skynet'; } }

  function apply(id, animate) {
    const t = byId(id);
    const root = document.documentElement;
    if (t.id === 'classic') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', t.id);
    try { localStorage.setItem(KEY, t.id); } catch (e) {}
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t.bg[0]);
    // charts + 3D scene follow the theme
    try { window.ChartKit && window.ChartKit.applyTheme(); } catch (e) {}
    try { window.Scene3D && window.Scene3D.setTheme && window.Scene3D.setTheme(t.three); } catch (e) {}
    document.querySelectorAll('.theme-sw').forEach((b) => b.classList.toggle('on', b.dataset.t === t.id));
    if (animate) {
      const main = document.querySelector('.main');
      if (main) { main.classList.remove('theme-flip'); void main.offsetWidth; main.classList.add('theme-flip'); setTimeout(() => main.classList.remove('theme-flip'), 850); }
      setTimeout(() => { try { window.ChartKit && window.ChartKit.replay(document.querySelector('.page.active')); } catch (e) {} }, 300);
    }
  }

  function buildPicker() {
    const actions = document.querySelector('.top-actions');
    if (!actions || document.getElementById('themeBtn')) return;
    const wrap = document.createElement('div');
    wrap.className = 'theme-pick';
    wrap.innerHTML = '<button class="icon-btn" id="themeBtn" aria-label="Change theme" title="Change theme"><i data-lucide="palette"></i></button>' +
      '<div class="theme-pop" id="themePop" hidden><h4><i data-lucide="sparkles"></i> Choose Theme</h4><div class="theme-grid">' +
      THEMES.map((t) => '<button class="theme-sw" data-t="' + t.id + '" title="' + t.name + '"><div class="ball" style="background-image:linear-gradient(135deg,' + t.g.join(',') + ')"></div><small>' + t.name + '</small></button>').join('') +
      '</div></div>';
    actions.insertBefore(wrap, actions.querySelector('#bellBtn') || actions.firstChild);
    const pop = wrap.querySelector('#themePop');
    wrap.querySelector('#themeBtn').addEventListener('click', (e) => { e.stopPropagation(); pop.hidden = !pop.hidden; });
    pop.addEventListener('click', (e) => {
      const b = e.target.closest('.theme-sw'); if (!b) return;
      e.stopPropagation(); apply(b.dataset.t, true);
    });
    document.addEventListener('click', (e) => { if (!wrap.contains(e.target)) pop.hidden = true; });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') pop.hidden = true; });
    if (window.lucide) window.lucide.createIcons();
    document.querySelectorAll('.theme-sw').forEach((b) => b.classList.toggle('on', b.dataset.t === current()));
  }

  function addOrbs() {
    if (document.querySelector('.orbs')) return;
    const o = document.createElement('div');
    o.className = 'orbs'; o.setAttribute('aria-hidden', 'true');
    o.innerHTML = '<i></i><i></i><i></i>';
    const bg = document.getElementById('bg3d');
    if (bg && bg.nextSibling) bg.parentNode.insertBefore(o, bg.nextSibling); else document.body.prepend(o);
  }

  function addKpiShine() {
    // KPI cards are created by script.js; add the light-sweep element once they exist
    const box = document.getElementById('kpis');
    if (!box) return;
    const go = () => box.querySelectorAll('.kpi').forEach((k) => { if (!k.querySelector('.shine')) { const s = document.createElement('span'); s.className = 'shine'; k.appendChild(s); } });
    go(); new MutationObserver(go).observe(box, { childList: true });
  }

  // apply as early as possible (before first paint) to avoid a colour flash
  apply(current(), false);

  function init() {
    addOrbs(); buildPicker(); addKpiShine();
    apply(current(), false); // again, now that ChartKit / Scene3D exist
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  window.addEventListener('load', () => apply(current(), false));

  window.ThemeKit = { THEMES, apply, current };
})();
