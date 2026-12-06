/* ==========================================================================
   themes.js — theme switcher (Soft Light, Midnight Emerald, Black & Orange, SKYNET Red, Purple Aurora + Classic Navy)
   Saves the choice in this browser, recolours charts + 3D scene,
   and plays a 3D flip when switching.
   ========================================================================== */
(function () {
  'use strict';
  const KEY = 'skynet_mawb_theme_v2';   // v2: everyone starts on Classic Navy once, then their own choice is kept
  const THEMES = [
    { id: 'light',       name: 'Soft Light',       g: ['#eef2f7', '#c7d2fe', '#4f46e5'], bg: ['#eef2f7', '#e6ecf5'], three: ['#6366f1', '#3b82f6', '#06b6d4', '#a5b4fc'] },
    { id: 'midnight',    name: 'Midnight Emerald', g: ['#030405', '#10b981', '#22d3ee'], bg: ['#030405', '#07110e'], three: ['#10b981', '#22d3ee', '#34d399', '#2dd4bf'] },
    { id: 'blackorange', name: 'Black & Orange', g: ['#ff3d00', '#ff7a00', '#ffb347'], bg: ['#050505', '#2e1200'], three: ['#ff7a00', '#ff3d00', '#ffb347', '#ffd29d'] },
    { id: 'skynet',      name: 'SKYNET Red',     g: ['#c8102e', '#e32b2b', '#ff6b5a'], bg: ['#15171b', '#34151a'], three: ['#e32b2b', '#ff6b5a', '#9ca3af', '#d1d5db'] },
    { id: 'aurora',      name: 'Purple Aurora',  g: ['#7c3aed', '#c026d3', '#06b6d4'], bg: ['#0e0225', '#2a0b55'], three: ['#8b5cf6', '#ec4899', '#06b6d4', '#c084fc'] },
    { id: 'classic',     name: 'Classic Navy',   g: ['#2563eb', '#3b82f6', '#06b6d4'], bg: ['#070d1f', '#142a66'], three: ['#38bdf8', '#6366f1', '#22d3ee', '#a855f7'] }
  ];
  const OLD = { pink: 'light', peacock: 'midnight' };   // old saved choices → new themes
  const byId = (id) => THEMES.find((t) => t.id === (OLD[id] || id)) || THEMES[5];

  function current() { try { return localStorage.getItem(KEY) || 'classic'; } catch (e) { return 'classic'; } }   // default: Classic Navy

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
