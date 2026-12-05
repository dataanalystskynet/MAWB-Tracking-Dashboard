/* ==========================================================================
   three-scene.js — lightweight decorative 3D (Three.js)
   1) Background: slow particle field (low count, paused when tab hidden)
   2) Live Tracking globe: wireframe earth + route arc for selected MAWB
   Both degrade gracefully if Three.js / WebGL is unavailable.
   ========================================================================== */
(function () {
  'use strict';
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* Airport / place coordinates used to draw routes. Only places listed here are drawn;
     unknown sectors show "route not mapped" instead of a guessed location. */
  const PLACES = {
    DEL: [28.56, 77.10, 'Delhi'], BOM: [19.09, 72.87, 'Mumbai'], BLR: [13.20, 77.71, 'Bengaluru'], MAA: [12.99, 80.17, 'Chennai'],
    CCU: [22.65, 88.45, 'Kolkata'], HYD: [17.24, 78.43, 'Hyderabad'], AMD: [23.07, 72.63, 'Ahmedabad'], COK: [10.15, 76.40, 'Kochi'],
    LHR: [51.47, -0.45, 'London'], MAN: [53.35, -2.27, 'Manchester'], BHX: [52.45, -1.75, 'Birmingham'], FRA: [50.04, 8.56, 'Frankfurt'],
    CDG: [49.01, 2.55, 'Paris'], AMS: [52.31, 4.76, 'Amsterdam'], ZRH: [47.46, 8.55, 'Zurich'], MXP: [45.63, 8.72, 'Milan'],
    MAD: [40.47, -3.56, 'Madrid'], IST: [41.27, 28.75, 'Istanbul'], DXB: [25.25, 55.36, 'Dubai'], DBX: [25.25, 55.36, 'Dubai'],
    AUH: [24.43, 54.65, 'Abu Dhabi'], DOH: [25.27, 51.61, 'Doha'], RUH: [24.96, 46.70, 'Riyadh'], JED: [21.68, 39.16, 'Jeddah'],
    DMM: [26.47, 49.80, 'Dammam'], MCT: [23.59, 58.28, 'Muscat'], BAH: [26.27, 50.63, 'Bahrain'], KWI: [29.24, 47.97, 'Kuwait'],
    SIN: [1.36, 103.99, 'Singapore'], KUL: [2.75, 101.71, 'Kuala Lumpur'], BKK: [13.69, 100.75, 'Bangkok'], HKG: [22.31, 113.92, 'Hong Kong'],
    NRT: [35.77, 140.39, 'Tokyo'], ICN: [37.46, 126.44, 'Seoul'], PVG: [31.14, 121.81, 'Shanghai'], PEK: [40.08, 116.58, 'Beijing'],
    KTM: [27.70, 85.36, 'Kathmandu'], CMB: [7.18, 79.88, 'Colombo'], DAC: [23.84, 90.40, 'Dhaka'], MLE: [4.19, 73.53, 'Male'],
    SYD: [-33.94, 151.18, 'Sydney'], MEL: [-37.67, 144.84, 'Melbourne'], BNE: [-27.38, 153.12, 'Brisbane'], PER: [-31.94, 115.97, 'Perth'],
    ADL: [-34.95, 138.53, 'Adelaide'], AKL: [-37.01, 174.79, 'Auckland'], CHC: [-43.49, 172.53, 'Christchurch'],
    JFK: [40.64, -73.78, 'New York'], EWR: [40.69, -74.17, 'Newark'], ORD: [41.97, -87.91, 'Chicago'], LAX: [33.94, -118.41, 'Los Angeles'],
    SFO: [37.62, -122.38, 'San Francisco'], IAD: [38.95, -77.46, 'Washington'], YYZ: [43.68, -79.63, 'Toronto'], YVR: [49.19, -123.18, 'Vancouver'],
    YUL: [45.47, -73.74, 'Montreal'], YYC: [51.13, -114.01, 'Calgary'], JNB: [-26.14, 28.25, 'Johannesburg'], NBO: [-1.32, 36.93, 'Nairobi'],
    'SOUTH AFRICA': [-26.14, 28.25, 'Johannesburg'], UK: [51.47, -0.45, 'London'], USA: [40.64, -73.78, 'New York'], AUSTRALIA: [-33.94, 151.18, 'Sydney'],
    CANADA: [43.68, -79.63, 'Toronto'], 'NEW ZEALAND': [-37.01, 174.79, 'Auckland'], UAE: [25.25, 55.36, 'Dubai'], NEPAL: [27.70, 85.36, 'Kathmandu']
  };

  function resolvePlace(sector) {
    const s = String(sector || '').toUpperCase().trim();
    if (!s) return null;
    if (PLACES[s]) return { code: s, lat: PLACES[s][0], lon: PLACES[s][1], name: PLACES[s][2] };
    for (const name of Object.keys(PLACES)) if (name.length > 3 && s.startsWith(name)) return { code: name, lat: PLACES[name][0], lon: PLACES[name][1], name: PLACES[name][2] };
    const codes = s.match(/\b[A-Z]{3}\b/g) || [];
    for (const c of codes) if (PLACES[c]) return { code: c, lat: PLACES[c][0], lon: PLACES[c][1], name: PLACES[c][2] };
    return null;
  }

  /** "DEL-LHR" → both; "LHR" / "MEL SAVER" → origin from config. */
  function resolveRoute(sector) {
    const s = String(sector || '').toUpperCase();
    const pair = s.match(/\b([A-Z]{3})\s*[-–>/]+\s*([A-Z]{3})\b/);
    if (pair && PLACES[pair[1]] && PLACES[pair[2]]) return { from: resolvePlace(pair[1]), to: resolvePlace(pair[2]) };
    const to = resolvePlace(s);
    if (!to) return null;
    const from = resolvePlace((window.APP_CONFIG && window.APP_CONFIG.ORIGIN_AIRPORT) || 'DEL');
    return { from, to };
  }

  function hasWebGL() {
    try { const c = document.createElement('canvas'); return !!(window.WebGLRenderingContext && (c.getContext('webgl') || c.getContext('experimental-webgl'))); } catch (e) { return false; }
  }
  const ok = () => !!window.THREE && hasWebGL();

  /* ------------------------------------------------------------------ */
  /*  Background particles                                               */
  /* ------------------------------------------------------------------ */
  /* theme colours for the background scene (set by themes.js) */
  let BG = null, pendingTheme = null;
  function hexRgb(h) { const n = parseInt(String(h).replace('#', ''), 16); return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; }
  function setTheme(colors) {
    if (!colors || !colors.length) return;
    if (!BG) { pendingTheme = colors; return; }
    const pal = colors.map(hexRgb);
    const col = BG.geo.getAttribute('color');
    for (let i = 0; i < col.count; i++) { const p = pal[i % pal.length]; col.setXYZ(i, p[0], p[1], p[2]); }
    col.needsUpdate = true;
    BG.ringMat.color.setRGB(pal[0][0], pal[0][1], pal[0][2]);
    BG.shapes.forEach((m, i) => { const p = pal[(i + 1) % pal.length]; m.material.color.setRGB(p[0], p[1], p[2]); });
  }

  function initBackground(canvas) {
    if (!ok() || !canvas) return;
    const THREE = window.THREE;
    const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false, powerPreference: 'low-power' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 1, 1, 2000);
    camera.position.z = 600;

    const N = window.innerWidth < 800 ? 260 : 520;
    const pos = new Float32Array(N * 3);
    const col = new Float32Array(N * 3);
    const palette = [[0.22, 0.74, 0.97], [0.39, 0.4, 0.95], [0.13, 0.83, 0.93], [0.66, 0.33, 0.97]];
    for (let i = 0; i < N; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 1800;
      pos[i * 3 + 1] = (Math.random() - 0.5) * 1100;
      pos[i * 3 + 2] = (Math.random() - 0.5) * 900;
      const p = palette[i % palette.length];
      col[i * 3] = p[0]; col[i * 3 + 1] = p[1]; col[i * 3 + 2] = p[2];
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const mat = new THREE.PointsMaterial({ size: 2.4, vertexColors: true, transparent: true, opacity: 0.7, depthWrite: false });
    const pts = new THREE.Points(geo, mat);
    scene.add(pts);

    // a few slow "flight path" rings
    const ringMat = new THREE.LineBasicMaterial({ color: 0x3b82f6, transparent: true, opacity: 0.12 });
    for (let k = 0; k < 3; k++) {
      const curve = new THREE.EllipseCurve(0, 0, 420 + k * 120, 160 + k * 50, 0, Math.PI * 2);
      const g = new THREE.BufferGeometry().setFromPoints(curve.getPoints(120));
      const line = new THREE.Line(g, ringMat);
      line.rotation.x = 1.15 + k * 0.08; line.rotation.z = k * 0.6;
      scene.add(line);
    }

    // floating 3D wireframe shapes (colour follows the theme)
    const shapes = [];
    const geos = [new THREE.IcosahedronGeometry(70, 1), new THREE.TorusKnotGeometry(46, 13, 90, 10), new THREE.OctahedronGeometry(60, 0), new THREE.TorusGeometry(55, 16, 12, 40)];
    const spots = [[-560, 240, -200], [560, -210, -260], [430, 290, -420], [-470, -260, -320]];
    geos.forEach((g, i) => {
      const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0x38bdf8, wireframe: true, transparent: true, opacity: 0.22 }));
      m.position.set(spots[i][0], spots[i][1], spots[i][2]);
      m.userData = { base: spots[i][1], sp: 0.4 + i * 0.15, ph: i * 1.7 };
      scene.add(m); shapes.push(m);
    });
    BG = { geo, ringMat, shapes };
    if (pendingTheme) { setTheme(pendingTheme); pendingTheme = null; }

    let mx = 0, my = 0;
    window.addEventListener('mousemove', (e) => { mx = (e.clientX / window.innerWidth - 0.5); my = (e.clientY / window.innerHeight - 0.5); }, { passive: true });
    function resize() {
      const w = window.innerWidth, h = window.innerHeight;
      renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
    }
    resize(); window.addEventListener('resize', resize);
    let last = 0;
    function loop(t) {
      requestAnimationFrame(loop);
      if (document.hidden || t - last < 33) return; // ~30fps cap
      last = t;
      if (!reduce) {
        pts.rotation.y += 0.0006; pts.rotation.x += 0.0002;
        const s = t / 1000;
        shapes.forEach((m) => { m.rotation.x += 0.003 * m.userData.sp; m.rotation.y += 0.005 * m.userData.sp; m.position.y = m.userData.base + Math.sin(s * m.userData.sp + m.userData.ph) * 28; });
      }
      camera.position.x += (mx * 60 - camera.position.x) * 0.03;
      camera.position.y += (-my * 40 - camera.position.y) * 0.03;
      camera.lookAt(0, 0, 0);
      renderer.render(scene, camera);
    }
    requestAnimationFrame(loop);
  }

  /* ------------------------------------------------------------------ */
  /*  Globe                                                              */
  /* ------------------------------------------------------------------ */
  const Globe = { ready: false };
  function ll2v(lat, lon, r) {
    const THREE = window.THREE;
    const phi = (90 - lat) * Math.PI / 180, th = (lon + 180) * Math.PI / 180;
    return new THREE.Vector3(-r * Math.sin(phi) * Math.cos(th), r * Math.cos(phi), r * Math.sin(phi) * Math.sin(th));
  }

  Globe.init = function (canvas) {
    if (!ok() || !canvas) return false;
    const THREE = window.THREE;
    const box = canvas.parentElement;
    const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
    camera.position.set(0, 0.6, 3.6);
    const group = new THREE.Group();
    scene.add(group);

    // core sphere
    group.add(new THREE.Mesh(new THREE.SphereGeometry(1, 48, 48), new THREE.MeshBasicMaterial({ color: 0x0c1d45, transparent: true, opacity: 0.92 })));
    // wireframe lat/long
    group.add(new THREE.LineSegments(new THREE.WireframeGeometry(new THREE.SphereGeometry(1.002, 24, 16)), new THREE.LineBasicMaterial({ color: 0x2b5db8, transparent: true, opacity: 0.28 })));
    // atmosphere glow
    const glow = new THREE.Mesh(new THREE.SphereGeometry(1.12, 48, 48), new THREE.ShaderMaterial({
      transparent: true, side: THREE.BackSide, depthWrite: false,
      vertexShader: 'varying vec3 vN; void main(){ vN = normalize(normalMatrix*normal); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0);} ',
      fragmentShader: 'varying vec3 vN; void main(){ float i = pow(0.75 - dot(vN, vec3(0,0,1.0)), 3.0); gl_FragColor = vec4(0.22,0.74,0.97,1.0)*i; }'
    }));
    scene.add(glow);

    // known hubs as dots
    const dotGeo = new THREE.SphereGeometry(0.012, 8, 8);
    const dotMat = new THREE.MeshBasicMaterial({ color: 0x7dd3fc });
    const seen = new Set();
    Object.values(PLACES).forEach((p) => {
      const k = p[0] + ',' + p[1]; if (seen.has(k)) return; seen.add(k);
      const m = new THREE.Mesh(dotGeo, dotMat); m.position.copy(ll2v(p[0], p[1], 1.005)); group.add(m);
    });

    const routeGroup = new THREE.Group();
    group.add(routeGroup);
    let plane = null, curve = null, target = 0, prog = 0, spinTo = null;

    function resize() {
      const w = box.clientWidth || 300, h = box.clientHeight || 250;
      renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
    }
    resize();
    new ResizeObserver(resize).observe(box);

    // drag to rotate
    let drag = false, px = 0, py = 0;
    canvas.addEventListener('pointerdown', (e) => { drag = true; px = e.clientX; py = e.clientY; spinTo = null; });
    window.addEventListener('pointerup', () => { drag = false; });
    window.addEventListener('pointermove', (e) => {
      if (!drag) return;
      group.rotation.y += (e.clientX - px) * 0.008; group.rotation.x = Math.max(-1, Math.min(1, group.rotation.x + (e.clientY - py) * 0.005));
      px = e.clientX; py = e.clientY;
    });

    let visible = true;
    new IntersectionObserver((en) => { visible = en[0].isIntersecting; }).observe(box);

    function loop() {
      requestAnimationFrame(loop);
      if (!visible || document.hidden) return;
      if (spinTo != null) {
        group.rotation.y += (spinTo.y - group.rotation.y) * 0.05;
        group.rotation.x += (spinTo.x - group.rotation.x) * 0.05;
      } else if (!drag && !reduce) group.rotation.y += 0.0025;
      if (curve && plane) {
        prog += (target - prog) * 0.03;
        const p = curve.getPoint(Math.max(0.001, Math.min(0.999, prog)));
        plane.position.copy(p);
        plane.scale.setScalar(1 + 0.25 * Math.sin(performance.now() / 300));
      }
      renderer.render(scene, camera);
    }
    loop();

    Globe.showRoute = function (sector, progress) {
      while (routeGroup.children.length) routeGroup.remove(routeGroup.children[0]);
      curve = null; plane = null;
      const r = resolveRoute(sector);
      if (!r) { spinTo = null; return null; }
      const a = ll2v(r.from.lat, r.from.lon, 1.01), b = ll2v(r.to.lat, r.to.lon, 1.01);
      const dist = a.distanceTo(b);
      const mid = a.clone().add(b).multiplyScalar(0.5).normalize().multiplyScalar(1.01 + dist * 0.45);
      curve = new THREE.QuadraticBezierCurve3(a, mid, b);
      const pts = curve.getPoints(80);
      routeGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineDashedMaterial({ color: 0xffffff, dashSize: 0.03, gapSize: 0.02, transparent: true, opacity: 0.85 })).computeLineDistances());
      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 80, 0.006, 6, false), new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.5 }));
      routeGroup.add(tube);
      const mk = (v, c) => { const m = new THREE.Mesh(new THREE.SphereGeometry(0.035, 16, 16), new THREE.MeshBasicMaterial({ color: c })); m.position.copy(v); routeGroup.add(m); };
      mk(a, 0x22c55e); mk(b, 0xef4444);
      plane = new THREE.Mesh(new THREE.SphereGeometry(0.03, 12, 12), new THREE.MeshBasicMaterial({ color: 0xfacc15 }));
      routeGroup.add(plane);
      prog = 0; target = Math.max(0, Math.min(1, progress));
      // rotate globe so the route midpoint faces the camera
      const midLL = { lat: (r.from.lat + r.to.lat) / 2, lon: (r.from.lon + r.to.lon) / 2 };
      spinTo = { y: -((midLL.lon + 90) * Math.PI / 180), x: midLL.lat * Math.PI / 180 * 0.6 };
      return r;
    };
    Globe.ready = true;
    return true;
  };

  window.Scene3D = { initBackground, setTheme, Globe, resolveRoute, resolvePlace, available: ok };
})();
