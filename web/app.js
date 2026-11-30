/* Zill — shade-aware walking routes for Dubai.
 *
 * Engine (all in the browser):
 *  1. Shadow engine: for the sun position at a given minute, rasterise the shadows of every
 *     building and tree onto a ~1.4 m grid (canvas, Web-Mercator aligned).
 *  2. Sample that grid along every footpath segment -> fraction of each segment in sun.
 *  3. Dijkstra twice: fastest, and shade-weighted ("shadiest").
 *  4. Heat model (gradient-boosted trees trained in Python on Landsat surface temperature)
 *     predicts ground temperature per segment.
 * Rendering: MapLibre GL (3D extruded buildings + trees with sun-synced light, or flat
 * OpenStreetMap / satellite basemaps). */
'use strict';
const R = 6378137, DEG = Math.PI / 180, WALK_MS = 1.25, CELL = 1.5;
// who's walking: how hard to avoid sun, and how many minutes of unbroken sun is "too long" (guidance, not medical advice)
const PROFILES = {
  me: { label: 'you', pen: 3, maxSun: 10 }, elderly: { label: 'an older walker', pen: 7, maxSun: 4 }, kids: { label: 'young children', pen: 6, maxSun: 5 },
  health: { label: 'someone with a health condition', pen: 8, maxSun: 3 }, worker: { label: 'an outdoor worker', pen: 4, maxSun: 8 },
};
const COOL_KINDS = ['Mall', 'Supermarket', 'Convenience store', 'Restaurant', 'Fast food', 'Mosque', 'Bank', 'Hotel', 'Petrol station'];
const S = { base: '3d', from: null, to: null, sel: 'zill', pick: null, planted: [], preview: null, who: 'me', via: null, cool: null, truth: null,
  weather: null, model: null, fitted: false, ready: false, alt: 0 };
const $ = (id) => document.getElementById(id);
const merc = (lon, lat) => [R * lon * DEG, R * Math.log(Math.tan(Math.PI / 4 + lat * DEG / 2))];
const fmtDur = (s) => s < 50 ? `${Math.max(0, Math.round(s / 5) * 5)} sec` : `${Math.round(s / 60)} min`;
const ampm = (m) => { const h = Math.floor(m / 60), mm = String(m % 60).padStart(2, '0'); return `${((h + 11) % 12) + 1}:${mm} ${h < 12 ? 'AM' : 'PM'}`; };
const fc = (features) => ({ type: 'FeatureCollection', features });
const toast = (msg, ms = 3400) => { const t = $('toast'); t.innerHTML = msg; t.classList.remove('hidden'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.add('hidden'), ms); };
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode: keep in memory only */ } },
};
// Dubai communities: Academic City is live, the rest are on the roadmap
const AREAS = ['Academic City', 'Al Barari', 'Al Barsha', 'Al Furjan', 'Al Garhoud', 'Al Jaddaf', 'Al Karama', 'Al Khawaneej', 'Al Mankhool',
  'Al Mizhar', 'Al Muhaisnah', 'Al Nahda', 'Al Qusais', 'Al Quoz', 'Al Rashidiya', 'Al Safa', 'Al Satwa', 'Al Sufouh', 'Al Twar', 'Al Warqa',
  'Al Wasl', 'Arabian Ranches', 'Arjan', 'Barsha Heights', 'Bluewaters', 'Bur Dubai', 'Business Bay', 'City Walk', 'DAMAC Hills',
  'Deira', 'DIFC', 'Discovery Gardens', 'Downtown Dubai', 'Dubai Creek Harbour', 'Dubai Design District', 'Dubai Festival City',
  'Dubai Harbour', 'Dubai Healthcare City', 'Dubai Hills Estate', 'Dubai Internet City', 'Dubai Investments Park', 'Dubai Knowledge Park',
  'Dubai Marina', 'Dubai Media City', 'Dubai Production City', 'Dubai Silicon Oasis', 'Dubai South', 'Dubai Sports City', 'Dubailand',
  'Emirates Hills', 'Expo City Dubai', 'Hatta', 'International City', 'Jebel Ali', 'JBR', 'JLT', 'JVC', 'JVT', 'Jumeirah', 'Jumeirah Golf Estates',
  'Meydan', 'Mirdif', 'Motor City', 'Mudon', 'Nad Al Sheba', 'Oud Metha', 'Palm Jumeirah', 'Port Rashid', 'Ras Al Khor', 'Remraam',
  'Sheikh Zayed Road', 'The Greens', 'The Lakes', 'The Meadows', 'The Springs', 'The Views', 'Town Square', 'Umm Suqeim', 'Za\'abeel'];
const CATS = {
  uni: { title: '🎓 Universities', f: p => p.uni },
  bus: { title: '🚌 Bus stops', f: p => p.icon === '🚌' },
  food: { title: '🍽️ Food', f: p => p.icon === '🍔' || p.icon === '🍽️' },
  shop: { title: '🛒 Shops & services', f: p => ['🛒', '🏪', '🛍️', '⛽', '🏦'].includes(p.icon) },
  home: { title: '🏢 Residences & hotels', f: p => ['Building', 'Residence', 'Student housing', 'Hotel'].includes(p.kind) },
};

let D, P, map, mctx, view, vctx, pins = {}, poiMarkers = [], tapPopup = null;

async function init() {
  const get = async (u) => { try { const r = await fetch(u); return r.ok ? await r.json() : null; } catch { return null; } };
  D = await get('data/area.json');
  [S.model, D.efeat, P, S.lst, S.summer] = await Promise.all([get('data/model.json'), get('data/edge_features.json'), get('data/places.json'), get('data/landsat_lst_20250719.json'), get('data/summer_day.json')]);
  S.who = store.get('zill.who', 'me'); if (!PROFILES[S.who]) S.who = 'me';
  setupGrid(); setupGraph();
  P = (P || []).map(p => ({ ...p, node: nearestNode(p.c[0], p.c[1]) }));
  P.filter(p => p.name === 'Bus stop').forEach(p => { const near = nearestPlace(p.c, x => x.uni); if (near) p.kind = `Bus stop · near ${near.name}`; });
  S.wishes = store.get('zill.wishes', []);   // saved wishes are pins only: an imaginary tree must not change real routes
  const now = new Date();
  $('date').value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const nowMin = now.getHours() * 60 + now.getMinutes();
  $('time').value = nowMin >= 400 && nowMin <= 1100 ? nowMin - (nowMin % 5) : 960;
  setupUI(); renderHome();
  await setupMap();
  addPoiMarkers(); drawWishPins();
  update();
  loadWeather().then(update);
}

/* ================= shadow engine ================= */
function setupGrid() {
  const [lo0, la0, lo1, la1] = D.bbox;
  [D.mx0, D.my0] = merc(lo0, la0); [D.mx1, D.my1] = merc(lo1, la1);
  D.W = Math.ceil((D.mx1 - D.mx0) / CELL); D.H = Math.ceil((D.my1 - D.my0) / CELL);
  D.k = 1 / Math.cos(((la0 + la1) / 2) * DEG);              // mercator metres per ground metre
  D.px = (lon, lat) => { const [x, y] = merc(lon, lat); return [(x - D.mx0) / CELL, (D.my1 - y) / CELL]; };
  D.bpx = D.buildings.map(b => ({ h: b.h, p: b.c.map(c => D.px(c[0], c[1])) }));
  D.tpx = D.trees.map(t => { const [x, y] = D.px(t[0], t[1]); return [x, y, t[2]]; });
  const mask = document.createElement('canvas'); mask.width = D.W; mask.height = D.H;
  mctx = mask.getContext('2d', { willReadFrequently: true });
  view = document.createElement('canvas'); view.width = D.W; view.height = D.H; vctx = view.getContext('2d');
}

function drawShadows(ctx, alt, az, color) {
  ctx.clearRect(0, 0, D.W, D.H); ctx.fillStyle = color; ctx.strokeStyle = color;
  if (alt <= 0.02) { ctx.fillRect(0, 0, D.W, D.H); return; }
  const L = (1 / Math.tan(alt)) * D.k / CELL;                 // shadow px per metre of height
  const sx = Math.sin(az) * L, sy = -Math.cos(az) * L;        // SunCalc azimuth: 0 = south, +west
  for (const b of D.bpx) {
    const vx = sx * b.h, vy = sy * b.h, p = b.p;
    ctx.beginPath(); p.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)); ctx.fill();
    ctx.beginPath(); p.forEach(([x, y], i) => i ? ctx.lineTo(x + vx, y + vy) : ctx.moveTo(x + vx, y + vy)); ctx.fill();
    for (let i = 0; i < p.length - 1; i++) {
      const [x1, y1] = p[i], [x2, y2] = p[i + 1];
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.lineTo(x2 + vx, y2 + vy); ctx.lineTo(x1 + vx, y1 + vy); ctx.fill();
    }
  }
  // tree canopies (from ~35% to 100% of tree height) swept along the shadow direction
  ctx.lineCap = 'round'; ctx.lineWidth = (D.tree_cell_m * D.k) / CELL * 1.15;
  ctx.beginPath();
  for (const [x, y, h] of D.tpx) { ctx.moveTo(x + sx * h * 0.35, y + sy * h * 0.35); ctx.lineTo(x + sx * h, y + sy * h + 0.01); }
  ctx.stroke();
  for (const t of S.planted) {
    if (t.off) continue;
    ctx.lineWidth = t.r * 2; ctx.beginPath(); ctx.moveTo(t.x + sx * t.h * 0.35, t.y + sy * t.h * 0.35); ctx.lineTo(t.x + sx * t.h, t.y + sy * t.h + 0.01); ctx.stroke();
  }
}

function sunPos(minutes) {
  const [y, m, d] = $('date').value.split('-').map(Number);
  return SunCalc.getPosition(new Date(Date.UTC(y, m - 1, d, 0, 0) + (minutes - 240) * 60000), 25.13, 55.418); // Dubai = UTC+4
}

function computeSun(minutes, ctx = mctx) {
  const p = sunPos(minutes);
  drawShadows(ctx, p.altitude, p.azimuth, '#000');
  const a = ctx.getImageData(0, 0, D.W, D.H).data;
  for (let e = 0; e < D.edges.length; e++) {
    let sun = 0, n = 0;
    for (let i = D.off[e]; i < D.off[e + 1]; i++) { const k = D.samp[i]; if (k < 0) continue; n++; if (a[k * 4 + 3] < 128) sun++; }
    D.sun[e] = n ? sun / n : 1;
  }
  return p;
}

/* ================= walking graph + routing ================= */
function setupGraph() {
  D.npx = D.nodes.map(c => D.px(c[0], c[1]));
  D.adj = D.nodes.map(() => []);
  const kx = 111320 * Math.cos(25.13 * DEG), ky = 110540, samp = [], off = [0];
  D.elen = new Float32Array(D.edges.length);
  D.edges.forEach(([a, b], i) => {
    const A = D.nodes[a], B = D.nodes[b];
    D.elen[i] = Math.hypot((A[0] - B[0]) * kx, (A[1] - B[1]) * ky);
    D.adj[a].push([b, i]); D.adj[b].push([a, i]);
    const [x1, y1] = D.npx[a], [x2, y2] = D.npx[b], ns = Math.max(2, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 1.5));
    for (let s = 0; s <= ns; s++) {
      const x = Math.round(x1 + (x2 - x1) * s / ns), y = Math.round(y1 + (y2 - y1) * s / ns);
      samp.push(x >= 0 && y >= 0 && x < D.W && y < D.H ? y * D.W + x : -1);
    }
    off.push(samp.length);
  });
  D.samp = Int32Array.from(samp); D.off = Int32Array.from(off); D.sun = new Float32Array(D.edges.length);
}

function dijkstra(src, dst, cost) {
  const n = D.nodes.length, dist = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1), pe = new Int32Array(n).fill(-1);
  const h = [[0, src]]; dist[src] = 0;
  const push = (it) => { h.push(it); let i = h.length - 1; while (i) { const p = (i - 1) >> 1; if (h[p][0] <= h[i][0]) break; [h[p], h[i]] = [h[i], h[p]]; i = p; } };
  const pop = () => { const top = h[0], last = h.pop(); if (h.length) { h[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < h.length && h[l][0] < h[m][0]) m = l; if (r < h.length && h[r][0] < h[m][0]) m = r; if (m === i) break; [h[m], h[i]] = [h[i], h[m]]; i = m; } } return top; };
  while (h.length) {
    const [d, u] = pop(); if (d > dist[u]) continue; if (u === dst) break;
    for (const [v, e] of D.adj[u]) { const nd = d + cost(e); if (nd < dist[v]) { dist[v] = nd; prev[v] = u; pe[v] = e; push([nd, v]); } }
  }
  if (dist[dst] === Infinity) return null;
  const nodes = [], edges = [];
  for (let u = dst; u !== -1; u = prev[u]) { nodes.push(u); if (pe[u] >= 0) edges.push(pe[u]); }
  nodes.reverse(); edges.reverse();
  let len = 0, sunM = 0; for (const e of edges) { len += D.elen[e]; sunM += D.elen[e] * D.sun[e]; }
  return { nodes, edges, len, sunM, time: len / WALK_MS };
}

function routes() {
  if (S.from == null || S.to == null || S.from.node === S.to.node) return null;
  const pen = PROFILES[S.who].pen, cost = e => D.elen[e] * (1 + (pen - 1) * D.sun[e]);
  const fast = dijkstra(S.from.node, S.to.node, e => D.elen[e]);
  let zill = null;
  if (S.via) { const a = dijkstra(S.from.node, S.via.node, cost), b = dijkstra(S.via.node, S.to.node, cost); if (a && b) zill = joinRoutes(a, b); }
  if (!zill) zill = dijkstra(S.from.node, S.to.node, cost);
  return fast && zill ? { fast, zill } : null;
}
function joinRoutes(a, b) {
  return { nodes: a.nodes.concat(b.nodes.slice(1)), edges: a.edges.concat(b.edges), len: a.len + b.len, sunM: a.sunM + b.sunM, time: (a.len + b.len) / WALK_MS, viaAt: a.edges.length };
}
// longest stretch of unbroken direct sun, in metres (a cool stop at viaAt resets it)
function longestSun(r) {
  let best = 0, cur = 0;
  r.edges.forEach((e, i) => { if (i === r.viaAt) cur = 0; if (D.sun[e] > 0.5) { cur += D.elen[e]; best = Math.max(best, cur); } else cur = 0; });
  return best;
}

/* ================= heat model ================= */
function gbm(m, x) {
  let y = m.init;
  for (const t of m.trees) { let i = 0; while (t.f[i] >= 0) i = x[t.f[i]] <= t.t[i] ? t.l[i] : t.r[i]; y += m.lr * t.v[i]; }
  return y;
}
function routeGroundTemp(r, alt) {
  const w = S.weather?.now; if (!S.model || !w || !D.efeat) return null;
  if (alt <= 0.02) return w.temp;
  const ratio = Math.min(1.4, Math.max(0, w.rad ?? 0) / S.model.ref_radiation), altDeg = alt / DEG;
  let acc = 0;
  for (const e of r.edges) {
    const x = S.model.features.map(k => k === 'shade_frac' ? 1 - D.sun[e] : k === 'sun_alt_deg' ? altDeg : D.efeat[k][e]);
    acc += D.elen[e] * (w.temp + gbm(S.model.gbm, x) * ratio);
  }
  return acc / r.len;
}

/* ================= helpers ================= */
function nearestNode(lon, lat) {
  const [x, y] = D.px(lon, lat); let best = -1, bd = Infinity;
  D.npx.forEach(([nx, ny], i) => { const d = (nx - x) ** 2 + (ny - y) ** 2; if (d < bd) { bd = d; best = i; } });
  return best;
}
function nearestPlace(c, filter = () => true) {
  let best = null, bd = Infinity;
  for (const p of P) { if (!filter(p)) continue; const d = (p.c[0] - c[0]) ** 2 + (p.c[1] - c[1]) ** 2; if (d < bd) { bd = d; best = p; } }
  return best;
}
const metresApart = (a, b) => Math.hypot((a[0] - b[0]) * 111320 * Math.cos(25.13 * DEG), (a[1] - b[1]) * 110540);
function pointLabel(c) {
  const p = nearestPlace(c, x => x.name !== 'Bus stop');
  return p && metresApart(p.c, c) < 250 ? `Near ${p.name}` : 'Dropped pin';
}
const ptOf = (p) => ({ node: p.node, name: p.name, c: p.c, icon: p.icon });
const inArea = ([lon, lat]) => lon > D.bbox[0] && lon < D.bbox[2] && lat > D.bbox[1] && lat < D.bbox[3];

/* ================= map ================= */
const octagon = (lon, lat, rM) => {
  const dx = rM / (111320 * Math.cos(lat * DEG)), dy = rM / 110540, ring = [];
  for (let i = 0; i <= 8; i++) { const a = (i % 8) * Math.PI / 4; ring.push([lon + dx * Math.cos(a), lat + dy * Math.sin(a)]); }
  return ring;
};
const treesFC = () => fc([
  ...D.trees.map(([lon, lat, h]) => ({ type: 'Feature', properties: { h, b: h * 0.35, col: '#5b9a5d' }, geometry: { type: 'Polygon', coordinates: [octagon(lon, lat, 1.7)] } })),
  ...S.planted.map(t => ({ type: 'Feature', properties: { h: t.h, b: t.h * 0.3, col: t.saved ? '#2fb344' : '#7ed957' }, geometry: { type: 'Polygon', coordinates: [octagon(t.lon, t.lat, 3)] } })),
]);

function setupMap() {
  const [lo0, la0, lo1, la1] = D.bbox, bits = P.find(p => /^BITS Pilani/.test(p.name));
  const raster = (tiles, attribution) => ({ type: 'raster', tiles, tileSize: 256, maxzoom: 19, attribution });
  map = new maplibregl.Map({
    container: 'map', antialias: true, attributionControl: false, maxPitch: 72,
    style: { version: 8, sources: {
      osm: raster(['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], '© OpenStreetMap contributors'),
      sat: raster(['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], 'Imagery © Esri, Maxar, Earthstar Geographics'),
      satlbl: raster(['https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}'], 'Labels © Esri'),
    }, layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': '#ece3d2' } },
      { id: 'osm', type: 'raster', source: 'osm', layout: { visibility: 'none' } },
      { id: 'sat', type: 'raster', source: 'sat', layout: { visibility: 'none' } },
      { id: 'satlbl', type: 'raster', source: 'satlbl', layout: { visibility: 'none' }, paint: { 'raster-opacity': 0.8 } },
    ] },
    center: bits ? bits.c : [55.418, 25.13], zoom: 16.4, pitch: 58, bearing: -30,
    maxBounds: [[lo0 - 0.012, la0 - 0.01], [lo1 + 0.012, la1 + 0.01]],
  });
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
  map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: '© OpenStreetMap contributors · Trees © Meta &amp; WRI' }), 'bottom-right');
  return new Promise(res => map.on('load', () => {
    const poly = (c, props = {}) => ({ type: 'Feature', properties: props, geometry: { type: 'Polygon', coordinates: [c] } });
    const line = (c, props = {}) => ({ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: c } });
    map.addSource('campus', { type: 'geojson', data: fc(D.campuses.map(c => poly(c.c))) });
    map.addLayer({ id: 'campus', type: 'fill', source: 'campus', paint: { 'fill-color': '#e4e6cf', 'fill-outline-color': '#d6d3b8' } });
    map.addSource('roads', { type: 'geojson', data: fc(D.roads.map(r => line(r.c, { w: r.w }))) });
    const width = (k) => ['interpolate', ['exponential', 2], ['zoom'], 14, ['*', ['get', 'w'], 0.5 * k], 19, ['*', ['get', 'w'], 9 * k]];
    map.addLayer({ id: 'road-case', type: 'line', source: 'roads', filter: ['>', ['get', 'w'], 0], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#d5c8b0', 'line-width': width(1.25) } });
    map.addLayer({ id: 'road', type: 'line', source: 'roads', filter: ['>', ['get', 'w'], 0], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#faf6ef', 'line-width': width(1) } });
    map.addLayer({ id: 'foot', type: 'line', source: 'roads', filter: ['==', ['get', 'w'], 0], layout: { 'line-cap': 'round' }, paint: { 'line-color': '#fffdf8', 'line-width': ['interpolate', ['linear'], ['zoom'], 14, 0.6, 19, 4], 'line-dasharray': [2, 1.2] } });
    map.addSource('shadows', { type: 'canvas', canvas: view, coordinates: [[lo0, la1], [lo1, la1], [lo1, la0], [lo0, la0]], animate: false });
    map.addLayer({ id: 'shadows', type: 'raster', source: 'shadows', paint: { 'raster-opacity': 0.55, 'raster-fade-duration': 0 } });
    map.addSource('heat', { type: 'geojson', data: fc([]) });
    const heatCol = ['interpolate', ['linear'], ['get', 'x'], 0, '#2b6fd6', 0.25, '#31c4b4', 0.5, '#ffd34d', 0.75, '#ff7a2a', 1, '#d61f3a'];
    map.addLayer({ id: 'heat-glow', type: 'line', source: 'heat', layout: { visibility: 'none', 'line-cap': 'round' }, paint: { 'line-color': heatCol, 'line-width': ['interpolate', ['linear'], ['zoom'], 14, 6, 19, 22], 'line-blur': 8, 'line-opacity': 0.55 } });
    map.addLayer({ id: 'heat', type: 'line', source: 'heat', layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': heatCol, 'line-width': ['interpolate', ['linear'], ['zoom'], 14, 1.6, 19, 6] } });
    map.addSource('routes', { type: 'geojson', data: fc([]) });
    map.addLayer({ id: 'alt', type: 'line', source: 'routes', filter: ['==', ['get', 's'], 0], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#8a7c70', 'line-width': 5, 'line-opacity': 0.75, 'line-dasharray': [1.2, 1.4] } });
    map.addLayer({ id: 'sel-case', type: 'line', source: 'routes', filter: ['==', ['get', 's'], 1], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 11 } });
    map.addLayer({ id: 'sel', type: 'line', source: 'routes', filter: ['==', ['get', 's'], 1], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['case', ['==', ['get', 'sun'], 1], '#f08a3c', '#0f8f8a'], 'line-width': 6.5 } });
    map.addLayer({ id: 'via-link', type: 'line', source: 'routes', filter: ['==', ['get', 's'], 2], layout: { 'line-cap': 'round' }, paint: { 'line-color': '#5ec8ff', 'line-width': 4, 'line-dasharray': [0.6, 1.6] } });
    map.addSource('bld', { type: 'geojson', data: fc(D.buildings.map(b => poly(b.c, { h: b.h }))) });
    map.addLayer({ id: 'bld', type: 'fill-extrusion', source: 'bld', paint: {
      'fill-extrusion-color': ['interpolate', ['linear'], ['get', 'h'], 4, '#fffaf2', 25, '#f6eee2'], 'fill-extrusion-height': ['get', 'h'], 'fill-extrusion-opacity': 1, 'fill-extrusion-vertical-gradient': true } });
    map.addSource('trees', { type: 'geojson', data: treesFC() });
    map.addLayer({ id: 'trees', type: 'fill-extrusion', source: 'trees', paint: {
      'fill-extrusion-color': ['get', 'col'], 'fill-extrusion-height': ['get', 'h'], 'fill-extrusion-base': ['get', 'b'], 'fill-extrusion-opacity': 0.96 } });
    map.on('click', onMapClick);
    if (window.innerWidth > 820) map.easeTo({ center: map.getCenter(), offset: [200, 30], duration: 0 });
    map.once('idle', () => { if (S.from == null && S.to == null) map.easeTo({ bearing: 10, offset: window.innerWidth > 900 ? [200, 30] : [0, 0], duration: 14000, easing: t => t }); });
    ['mousedown', 'touchstart', 'wheel'].forEach(ev => map.on(ev, () => map.stop()));
    S.ready = true; res();
  }));
}

function setBase(b) {
  S.base = b;
  document.querySelectorAll('#baseSwitch button').forEach(x => x.classList.toggle('on', x.dataset.base === b));
  const vis = (id, on) => map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  vis('osm', b === 'map'); vis('sat', b === 'sat'); vis('satlbl', b === 'sat');
  ['campus', 'road-case', 'road', 'foot'].forEach(id => vis(id, b === '3d'));
  vis('bld', b !== 'sat'); vis('heat', b === 'heat'); vis('heat-glow', b === 'heat');
  map.setPaintProperty('shadows', 'raster-opacity', b === 'sat' ? 0.45 : b === 'heat' ? 0.22 : 0.55);
  map.setPaintProperty('bld', 'fill-extrusion-color', b === 'heat' ? '#2b3445' : ['interpolate', ['linear'], ['get', 'h'], 4, '#fffaf2', 25, '#f6eee2']);
  map.setPaintProperty('trees', 'fill-extrusion-color', b === 'heat' ? '#2f7a55' : ['get', 'col']);
  document.body.classList.toggle('dark-map', b === 'sat' || b === 'heat');
  $('heatLegend').classList.toggle('hidden', b !== 'heat');
  map.easeTo(b === '3d' || b === 'heat' ? { pitch: b === 'heat' ? 50 : 58, duration: 900 } : { pitch: 0, bearing: 0, duration: 900 });
  update();
}

function addPoiMarkers() {
  poiMarkers.forEach(m => m.remove());
  poiMarkers = P.map(p => {
    const el = document.createElement('div'); el.className = `poi${p.uni ? ' uni' : ''}`;
    el.innerHTML = `<span class="pi">${p.icon}</span><span class="pl">${p.name === 'Bus stop' ? '' : p.name}</span>`;
    el.title = p.name;
    el.onclick = (ev) => { ev.stopPropagation(); showPlace(p); };
    return new maplibregl.Marker({ element: el, anchor: 'left', offset: [-12, 0] }).setLngLat(p.c).addTo(map);
  });
}

/* ================= map interactions ================= */
function onMapClick(e) {
  const { lng, lat } = e.lngLat;
  tapPopup?.remove();
  if (S.pick) { setEnd(S.pick, { node: nearestNode(lng, lat), name: pointLabel([lng, lat]), c: [lng, lat], icon: '📍' }); S.pick = null; setHint(); return; }
  const pt = { node: nearestNode(lng, lat), name: pointLabel([lng, lat]), c: [lng, lat], icon: '📍' };
  const div = document.createElement('div'); div.className = 'tap-menu';
  div.innerHTML = `<button data-a="from">🟢 Directions from here</button><button data-a="to">🔴 Directions to here</button><button data-a="tree">🌳 What if a tree grew here?</button>`;
  div.querySelector('[data-a=from]').onclick = () => { tapPopup.remove(); setEnd('from', pt); };
  div.querySelector('[data-a=to]').onclick = () => { tapPopup.remove(); setEnd('to', pt); };
  div.querySelector('[data-a=tree]').onclick = () => { tapPopup.remove(); previewTree(lng, lat); };
  tapPopup = new maplibregl.Popup({ closeButton: false, offset: 6, maxWidth: '260px' }).setLngLat([lng, lat]).setDOMContent(div).addTo(map);
}

function setPin(which, pt) {
  pins[which]?.remove(); pins[which] = null;
  if (!pt) return;
  const el = document.createElement('div'); el.className = `pin ${which === 'from' ? 'a' : 'b'}`;
  pins[which] = new maplibregl.Marker({ element: el, anchor: which === 'from' ? 'center' : 'bottom', offset: which === 'from' ? [0, 0] : [0, -6] }).setLngLat(D.nodes[pt.node]).addTo(map);
}
function setEnd(which, pt) {
  if (S.via) setVia(null);
  S[which] = pt; setPin(which, pt);
  $(which === 'from' ? 'fromIn' : 'toIn').value = pt ? pt.name : '';
  S.fitted = false; S.sel = 'zill';
  showPanel('dir'); update(); leaveTip();
  if (S.from && S.to) addHistory({ type: 'route', from: S.from, to: S.to });
  else if (pt) setTimeout(() => $(which === 'from' ? 'toIn' : 'fromIn').focus(), 50);
}

/* ================= panels ================= */
function showPanel(name) {
  ['home', 'catPanel', 'placeCard', 'treeCard', 'dirPanel'].forEach(id => $(id).classList.add('hidden'));
  $({ home: 'home', cat: 'catPanel', place: 'placeCard', tree: 'treeCard', dir: 'dirPanel' }[name]).classList.remove('hidden');
  $('suggest').classList.add('hidden');
  document.querySelectorAll('.cats button').forEach(b => b.classList.toggle('on', name === 'cat' && b.dataset.cat === S.cat));
  if (name === 'home') renderHome();
}
const backPanel = () => showPanel(S.from || S.to ? 'dir' : 'home');
function closeDir() {
  if (S.via) setVia(null);
  S.from = S.to = null; setPin('from', null); setPin('to', null); $('fromIn').value = ''; $('toIn').value = '';
  map.getSource('routes')?.setData(fc([])); showPanel('home'); setHint();
}

/* ---------- history (like Google Maps "Recent") ---------- */
function addHistory(item) {
  const key = item.type === 'route' ? `r:${item.from.name}>${item.to.name}` : `p:${item.name}`;
  const slim = item.type === 'route'
    ? { type: 'route', key, from: { name: item.from.name, c: item.from.c, icon: item.from.icon }, to: { name: item.to.name, c: item.to.c, icon: item.to.icon }, t: +$('time').value, who: S.who, via: S.via ? S.via.name : null }
    : { type: 'place', key, name: item.name };
  const h = store.get('zill.history', []).filter(x => x.key !== key);
  h.unshift(slim); store.set('zill.history', h.slice(0, 8));
}
function renderHome() {
  const h = store.get('zill.history', []);
  $('recentWrap').classList.toggle('hidden', !h.length); $('recentEmpty').classList.toggle('hidden', !!h.length);
  $('recentList').innerHTML = h.map((x, i) => x.type === 'route'
    ? `<button class="row-item" data-i="${i}"><span class="ic">↱</span><span><b>${x.from.name} → ${x.to.name}</b><small>Walking directions${x.who && x.who !== 'me' ? ` · ${WHO_LABEL[x.who]}` : ''}${x.via ? ` · ❄️ via ${x.via}` : ''}</small></span><span class="r">${ampm(x.t)}</span></button>`
    : `<button class="row-item" data-i="${i}"><span class="ic">🕘</span><span><b>${x.name}</b><small>${P.find(p => p.name === x.name)?.kind || ''}</small></span><span class="r"></span></button>`).join('');
  $('recentList').querySelectorAll('.row-item').forEach(b => b.onclick = () => {
    const x = h[+b.dataset.i];
    if (x.type === 'place') { const p = P.find(q => q.name === x.name); if (p) showPlace(p); return; }
    const mk = (q) => ({ ...q, node: nearestNode(q.c[0], q.c[1]) });
    setWho(x.who || 'me');
    $('time').value = x.t; S.from = mk(x.from); setPin('from', S.from); $('fromIn').value = S.from.name; setEnd('to', mk(x.to));
    if (x.via) { const v = P.find(q => q.name === x.via); if (v) setVia(v); }
  });
  const wishes = S.wishes;
  $('treesWrap').classList.toggle('hidden', !wishes.length);
  $('treesCount').textContent = wishes.length ? `${wishes.length} wish${wishes.length > 1 ? 'es' : ''}` : '';
  $('treesList').innerHTML = wishes.map((t, i) => `<div class="row-item" data-i="${i}"><span class="ic" style="background:rgba(111,224,138,.16)">💚</span><span><b>${t.label}</b><small>${t.hours != null ? `Would add ${t.hours.toFixed(1)} h of shade a day` : 'Shade wish'}</small></span><button class="rm" data-rm="${i}" title="Remove wish">✕</button></div>`).join('');
  $('treesList').querySelectorAll('.row-item').forEach(b => b.onclick = (ev) => {
    const i = +b.dataset.i;
    if (ev.target.dataset.rm != null) { removeWish(i); return; }
    map.flyTo({ center: [wishes[i].lon, wishes[i].lat], zoom: 18.2, duration: 1200 });
  });
}

const WHO_LABEL = { me: '🙂 Me', elderly: '🧓 Elderly', kids: '👶 With kids', health: '💗 Health condition', worker: '👷 Outdoor worker' };
function setWho(w) {
  S.who = PROFILES[w] ? w : 'me'; store.set('zill.who', S.who);
  document.querySelectorAll('#who button').forEach(x => x.classList.toggle('on', x.dataset.who === S.who));
}

/* ---------- categories ---------- */
function showCategory(cat) {
  S.cat = cat; const c = CATS[cat], list = P.filter(c.f).sort((a, b) => a.name.localeCompare(b.name));
  $('catTitle').textContent = c.title;
  $('catList').innerHTML = list.map((p, i) => `<button class="row-item" data-i="${i}"><span class="ic">${p.icon}</span><span><b>${p.name}</b><small>${p.kind}</small></span><span class="r">›</span></button>`).join('') ||
    '<div class="empty">Nothing mapped here yet.</div>';
  $('catList').querySelectorAll('.row-item').forEach(b => b.onclick = () => showPlace(list[+b.dataset.i]));
  showPanel('cat');
  if (list.length) {
    const bb = list.reduce((a, p) => [[Math.min(a[0][0], p.c[0]), Math.min(a[0][1], p.c[1])], [Math.max(a[1][0], p.c[0]), Math.max(a[1][1], p.c[1])]], [[180, 90], [-180, -90]]);
    map.fitBounds(bb, { padding: { left: window.innerWidth > 820 ? 440 : 40, right: 80, top: 90, bottom: 130 }, maxZoom: 17.5, duration: 1200 });
  }
}

/* ---------- place card ---------- */
let placeShown = null;
function showPlace(p) {
  placeShown = p; tapPopup?.remove();
  $('pcIcon').textContent = p.icon; $('pcName').textContent = p.name; $('pcKind').textContent = p.kind;
  showPanel('place'); placeSun(); addHistory({ type: 'place', name: p.name });
  // nearest bus stop by walking distance: the first / last stretch of a bus trip
  const bus = $('pcBus'); bus.classList.add('hidden');
  if (p.icon !== '🚌') {
    let best = null;
    for (const s of P.filter(x => x.icon === '🚌')) { const r = dijkstra(p.node, s.node, e => D.elen[e]); if (r && (!best || r.len < best.r.len)) best = { s, r }; }
    if (best && best.r.len < 1500) {
      bus.innerHTML = `<span>🚌</span><span><b>Nearest bus stop</b> · ${best.s.name === 'Bus stop' ? best.s.kind.replace('Bus stop · ', '') : best.s.name}<br><small class="muted">${Math.max(1, Math.round(best.r.time / 60))} min walk · show the shadiest way</small></span>`;
      bus.onclick = () => { S.to = null; setEnd('from', ptOf(p)); setEnd('to', ptOf(best.s)); };
      bus.classList.remove('hidden');
    }
  }
  map.flyTo({ center: p.c, zoom: Math.max(map.getZoom(), 17.2), offset: window.innerWidth > 820 ? [200, 0] : [0, 0], duration: 1000 });
}
function placeSun() {
  if (!placeShown || $('placeCard').classList.contains('hidden')) return;
  const es = D.adj[placeShown.node].map(([, e]) => e), sun = es.length ? es.reduce((s, e) => s + D.sun[e], 0) / es.length : 1, el = $('pcSun');
  if (S.alt <= 0.02) { el.className = 'pc-sun shade'; el.textContent = '🌙 After sunset: everything is in shade'; }
  else if (sun > 0.5) { el.className = 'pc-sun sun'; el.textContent = `☀️ The path outside is in direct sun at ${ampm(+$('time').value)}`; }
  else { el.className = 'pc-sun shade'; el.textContent = `☂ The path outside is shaded at ${ampm(+$('time').value)}`; }
}

/* ---------- shade wishes: pins on the map, removable, never part of the simulation ---------- */
let wishPins = [];
function drawWishPins() {
  wishPins.forEach(m => m.remove());
  wishPins = (S.wishes || []).map((w, i) => {
    const el = document.createElement('div'); el.className = 'wish-pin'; el.textContent = '💚'; el.title = `Shade wish: ${w.label}`;
    el.onclick = (ev) => { ev.stopPropagation(); tapPopup?.remove();
      const d = document.createElement('div'); d.className = 'tap-menu';
      d.innerHTML = `<div class="pop-title">💚 Shade wish</div><div class="pop-sub">${w.label}${w.hours != null ? ` · would add ${w.hours.toFixed(1)} h of shade a day` : ''}</div><button>🗑 Remove this wish</button>`;
      d.querySelector('button').onclick = () => { tapPopup.remove(); removeWish(i); };
      tapPopup = new maplibregl.Popup({ closeButton: false, offset: 12, maxWidth: '260px' }).setLngLat([w.lon, w.lat]).setDOMContent(d).addTo(map);
    };
    return new maplibregl.Marker({ element: el }).setLngLat([w.lon, w.lat]).addTo(map);
  });
}
function removeWish(i) {
  S.wishes.splice(i, 1); store.set('zill.wishes', S.wishes); drawWishPins(); renderHome();
  toast('Shade wish removed.');
}

/* ---------- "what if a tree grew here?" ---------- */
function makeTree(lon, lat, saved = false, label = null, hours = null) {
  const [x, y] = D.px(lon, lat);
  return { lon, lat, x, y, h: 7, r: (6 * D.k) / CELL / 2, saved, label: label || pointLabel([lon, lat]).replace('Dropped pin', 'Tree on an open path'), hours };
}
function previewTree(lng, lat) {
  if (S.preview) S.planted = S.planted.filter(t => t !== S.preview);
  // a tree's shade falls away from the sun, so put it on the sunny side of the tapped spot (against the 12:30 shadow)
  const p = sunPos(750), L = 4.5 / Math.tan(Math.max(0.2, p.altitude));
  const lon = lng - Math.sin(p.azimuth) * L / (111320 * Math.cos(25.13 * DEG)), la = lat - Math.cos(p.azimuth) * L / 110540;
  const t = makeTree(lon, la); S.planted.push(t); S.preview = t;
  map.getSource('trees').setData(treesFC()); update();
  $('treeWhere').textContent = t.label; $('treeCalc').classList.remove('hidden'); $('treeStats').classList.add('hidden');
  $('treeSave').disabled = false; $('treeSave').textContent = '💚 Save as a shade wish';
  showPanel('tree');
  map.flyTo({ center: [lon, la], zoom: Math.max(map.getZoom(), 18), offset: window.innerWidth > 820 ? [200, 0] : [0, 0], duration: 900 });
  setTimeout(() => treeImpact(t), 60);
}
function treeImpact(t) {
  // compare every hour from 7 AM to 6 PM with and without this tree, on the paths within 30 m
  const near = []; for (let e = 0; e < D.edges.length; e++) { const [a, b] = D.edges[e], m = [(D.nodes[a][0] + D.nodes[b][0]) / 2, (D.nodes[a][1] + D.nodes[b][1]) / 2]; if (metresApart(m, [t.lon, t.lat]) < 30) near.push(e); }
  const scratch = document.createElement('canvas'); scratch.width = D.W; scratch.height = D.H;
  const sctx = scratch.getContext('2d', { willReadFrequently: true }), saved = Float32Array.from(D.sun);
  const gain = new Map(near.map(e => [e, 0])), active = [];
  for (let m = 420; m <= 1080; m += 30) {
    t.off = true; const p = computeSun(m, sctx); if (p.altitude <= 0.02) { t.off = false; continue; }
    const without = near.map(e => D.sun[e]); t.off = false; computeSun(m, sctx);
    let best = 0;
    near.forEach((e, i) => { const g = Math.max(0, without[i] - D.sun[e]); gain.set(e, gain.get(e) + g * 0.5); best = Math.max(best, g); });
    if (best > 0.15) active.push(m);
  }
  D.sun.set(saved);
  const hours = Math.max(0, ...gain.values());
  t.hours = hours;
  $('treeCalc').classList.toggle('hidden', hours >= 0.3);
  $('treeCalc').textContent = hours < 0.3 ? 'This spot is already shaded, or too far from a footpath to help. Try tapping right on a sunny path.' : '';
  if (hours >= 0.3) {
    $('tHours').textContent = `+${hours.toFixed(1)} h`;
    const short = (m) => ampm(m).replace(':00', '');
    $('tMetres').textContent = active.length ? `${short(active[0])}–${short(active[active.length - 1] + 30)}` : '–';
    $('tCool').textContent = S.model ? `−${S.model.shade_effect_c.toFixed(1)}°C` : '–';
    $('treeStats').classList.remove('hidden');
  }
}

/* ---------- search ---------- */
function searchPlaces(q) {
  q = q.trim().toLowerCase();
  const list = P.filter(p => !q || p.name.toLowerCase().includes(q) || p.kind.toLowerCase().includes(q));
  list.sort((a, b) => (b.uni - a.uni) || (a.name === 'Bus stop') - (b.name === 'Bus stop') || a.name.localeCompare(b.name));
  return list.slice(0, 8);
}
function renderSuggest(box, q, onPick, extras) {
  const items = searchPlaces(q);
  const ex = extras ? [{ k: 'loc', ic: '🎯', b: 'Your location', s: 'Use this device\'s location' }, { k: 'map', ic: '📍', b: 'Choose on map', s: 'Tap a spot on the map' }] : [];
  box.innerHTML = ex.map(x => `<div class="sg" data-k="${x.k}"><span class="ic">${x.ic}</span><div><b>${x.b}</b><span class="k">${x.s}</span></div></div>`).join('') +
    items.map((p, i) => `<div class="sg" data-i="${i}"><span class="ic">${p.icon}</span><div><b>${p.name}</b><span class="k">${p.kind}</span></div></div>`).join('') +
    (!items.length ? '<div class="sg"><span class="ic">🤷</span><div><b>No match in Academic City</b><span class="k">Try a university, building or café</span></div></div>' : '');
  box.querySelectorAll('.sg[data-i], .sg[data-k]').forEach(el => el.onmousedown = (ev) => { ev.preventDefault(); onPick(el.dataset.k || items[+el.dataset.i]); });
  box.classList.remove('hidden');
}
function useMyLocation(which) {
  const fallback = (why) => {
    const bits = P.find(p => p.name === 'BITS Pilani Dubai');
    toast(`${why} Using <b>BITS Pilani Dubai</b> as your location for this demo.`, 4200);
    setEnd(which, { ...ptOf(bits), name: 'Your location (BITS Pilani)', icon: '🎯' });
  };
  if (!navigator.geolocation) return fallback('Location isn\'t available here.');
  navigator.geolocation.getCurrentPosition(pos => {
    const c = [pos.coords.longitude, pos.coords.latitude];
    if (!inArea(c)) return fallback('You\'re outside Academic City.');
    setEnd(which, { node: nearestNode(c[0], c[1]), name: 'Your location', c, icon: '🎯' });
  }, () => fallback('Location permission was denied.'), { timeout: 6000, maximumAge: 60000 });
}

/* ================= render ================= */
let raf = false;
function update() { if (raf) return; raf = true; requestAnimationFrame(() => { raf = false; render(); }); }

function render() {
  if (!S.ready) return;
  const minutes = +$('time').value; $('clock').textContent = ampm(minutes);
  const p = computeSun(minutes), alt = p.altitude, altDeg = alt / DEG;
  S.alt = alt;
  if (alt > 0.02) drawShadows(vctx, alt, p.azimuth, '#3d4fa3'); else vctx.clearRect(0, 0, D.W, D.H);
  const src = map.getSource('shadows');
  if (src?.texture) { src.texture.update(view, { premultiply: true }); map.triggerRepaint(); }
  else if (src) { src.play(); setTimeout(() => src.pause(), 200); }
  const azN = ((p.azimuth / DEG) + 180 + 360) % 360;
  map.setLight({ anchor: 'map', position: [1.15, azN, Math.min(88, Math.max(8, 90 - altDeg))], color: altDeg < 12 ? '#ffe2c2' : '#ffffff', intensity: alt > 0 ? 0.32 : 0.12 });
  map.setPaintProperty('bg', 'background-color', S.base === 'heat' ? '#121a24' : altDeg <= 0 ? '#3a3f4c' : altDeg < 8 ? '#e7cfae' : '#ece3d2');

  map.setPaintProperty('campus', 'fill-color', altDeg <= 0 ? '#454b57' : '#e4e6cf');
  $('sunInfo').textContent = altDeg <= 0 ? '🌙 Sun has set' : altDeg < 15 ? '🌅 Low sun · very long shadows' : altDeg < 40 ? (minutes < 720 ? '☀️ Morning sun · long shadows' : '☀️ Afternoon sun · long shadows') : '☀️ High sun · short shadows';
  showWeather(minutes); drawDial(minutes, alt); renderNow(alt);
  if (S.base === 'heat') renderHeat(alt);            // after the weather for this hour is known
  renderWalk(alt); placeSun(); setHint();
}

function routeFC(r) {
  const feats = [];
  for (const [name, route] of [['fast', r.fast], ['zill', r.zill]]) {
    const s = name === S.sel ? 1 : 0; let cur = null;
    route.edges.forEach((e, i) => {
      const sun = s && D.sun[e] > 0.5 ? 1 : 0, a = route.nodes[i], b = route.nodes[i + 1];
      if (!cur || cur.properties.sun !== sun) { cur = { type: 'Feature', properties: { s, sun }, geometry: { type: 'LineString', coordinates: [D.nodes[a]] } }; feats.push(cur); }
      cur.geometry.coordinates.push(D.nodes[b]);
    });
  }
  if (S.via && S.sel === 'zill') feats.push({ type: 'Feature', properties: { s: 2 }, geometry: { type: 'LineString', coordinates: [D.nodes[S.via.node], S.via.c] } });
  return fc(feats);
}

// a route drawn as a strip of sun and shade stretches, in walking order
function ribbon(route) {
  const segs = []; let cur = null;
  route.edges.forEach((e, i) => {
    if (i === route.viaAt) { segs.push({ k: 'c', len: Math.max(60, route.len * 0.07) }); cur = null; }
    const k = D.sun[e] > 0.5 ? 's' : 'h'; if (cur && cur.k === k) cur.len += D.elen[e]; else segs.push(cur = { k, len: D.elen[e] });
  });
  return segs.map(g => `<i class="${g.k}" style="flex:${g.len.toFixed(1)}"></i>`).join('');
}

function setHint() {
  const h = $('mapHint'), t = S.pick ? `📍 Tap the map to set your ${S.pick === 'from' ? 'starting point' : 'destination'}` : '';
  h.textContent = t; h.classList.toggle('hidden', !t);
}

function renderWalk(alt) {
  const r = routes();
  map.getSource('routes')?.setData(r ? routeFC(r) : fc([]));
  $('routes').classList.toggle('hidden', !r); $('dirHint').classList.toggle('hidden', !!r);
  if (!r) return;
  const z = r.zill, f = r.fast, same = Math.abs(z.len - f.len) < 3;
  const fill = (pre, route) => {
    const sh = 1 - route.sunM / route.len, t = routeGroundTemp(route, alt);
    $(pre + 'Time').textContent = `${Math.max(1, Math.round(route.time / 60))} min`;
    $(pre + 'Rib').innerHTML = ribbon(route);
    $(pre + 'Meta').innerHTML = (route.viaAt != null ? `<b style="color:#8fd3ff">❄️ + ${COOL_REST_MIN}-min cool-off</b> · ` : '') + `<b>${Math.round(sh * 100)}% shade</b> · ${fmtDur(route.sunM / WALK_MS)} in direct sun · ${Math.round(route.len)} m` + (t != null && alt > 0.02 ? ` · ground ${t.toFixed(0)}°C` : '');
  };
  fill('z', z); fill('f', f);
  document.querySelector('.route[data-r=fast]').classList.toggle('hidden', same);
  document.querySelectorAll('.route').forEach(b => b.classList.toggle('sel', b.dataset.r === S.sel || same));
  const saved = (f.sunM - z.sunM) / WALK_MS, extra = z.time - f.time, cloud = S.weather?.now?.cloud ?? 0, zSh = 1 - z.sunM / z.len, v = $('verdict');
  v.classList.remove('warn');
  if (alt <= 0.02) v.textContent = '🌙 The sun has set, so every route is shaded.';
  else if (same || saved < 15) { if (zSh > 0.5) v.textContent = '👍 The fastest way is already the shadiest.'; else { v.classList.add('warn'); v.innerHTML = S.cool || S.via ? '☀️ There\'s no shadier way here, so Zill plans a <b>cool-off stop</b> instead ↓' : '☀️ There\'s no shadier way here. Carry water, or tap a sunny stretch → <b>"What if a tree grew here?"</b>'; } }
  else v.innerHTML = `The shadiest route keeps you out of the sun for <b>${fmtDur(saved)} more</b>, and takes ${extra < 15 ? '<b>about the same time</b>' : `<b>${fmtDur(extra)} longer</b>`}.`;
  if (alt > 0.02 && cloud > 85) v.innerHTML += `<br><span class="small" style="opacity:.8">☁️ Forecast: ${cloud}% cloud at this hour, so the sun may be softer than usual.</span>`;
  renderSafety(r, alt); renderCool();
  if (!S.fitted) {
    S.fitted = true;
    const xs = z.nodes.concat(f.nodes).map(n => D.nodes[n]);
    const b = xs.reduce((a, [x, y]) => [[Math.min(a[0][0], x), Math.min(a[0][1], y)], [Math.max(a[1][0], x), Math.max(a[1][1], y)]], [[180, 90], [-180, -90]]);
    map.fitBounds(b, { padding: { left: window.innerWidth > 820 ? 440 : 40, right: 80, top: 90, bottom: 130 }, pitch: S.base === '3d' ? 50 : 0, bearing: map.getBearing(), duration: 1400, maxZoom: 18 });
  }
}

/* ---------- heat vision: the AI model applied to every footpath ---------- */
function renderHeat(alt) {
  const w = S.weather?.now, air = w?.temp ?? 31, ratio = S.model && w ? Math.min(1.4, Math.max(0, w.rad ?? 0) / S.model.ref_radiation) : (alt > 0.02 ? 0.9 : 0);
  const altDeg = Math.max(0, alt / DEG), temps = new Float32Array(D.edges.length);
  for (let e = 0; e < D.edges.length; e++) {
    let t = air;
    if (S.model && D.efeat && alt > 0.02) {
      const x = S.model.features.map(k => k === 'shade_frac' ? 1 - D.sun[e] : k === 'sun_alt_deg' ? altDeg : D.efeat[k][e]);
      t = air + gbm(S.model.gbm, x) * ratio;
    }
    temps[e] = t;
  }
  // colour by the real spread right now (5th to 95th percentile), so hot and cool paths stand apart
  const sorted = Float32Array.from(temps).sort(), lo = sorted[Math.floor(sorted.length * 0.05)];
  const hi = Math.max(lo + 2, sorted[Math.floor(sorted.length * 0.95)]), feats = [];
  for (let e = 0; e < D.edges.length; e++) {
    const [a, b] = D.edges[e];
    feats.push({ type: 'Feature', properties: { x: Math.max(0, Math.min(1, (temps[e] - lo) / (hi - lo))) }, geometry: { type: 'LineString', coordinates: [D.nodes[a], D.nodes[b]] } });
  }
  map.getSource('heat')?.setData(fc(feats));
  if (S.truth && S.lst) {
    const t = truthStats(temps);
    $('truthInfo').innerHTML = `<span class="r">r = ${t.r.toFixed(2)}</span>The coloured squares are what <b>Landsat 8 actually measured</b> on 19 July 2025 at 10:46 AM (${S.lst.lo}–${S.lst.hi}°C). The glowing paths are <b>Zill's AI prediction</b> for that moment (${lo.toFixed(0)}–${hi.toFixed(0)}°C). Hot and cool areas line up: <b>r = ${t.r.toFixed(2)}</b> across ${t.n.toLocaleString()} path segments.`;
  }
  $('hlMin').textContent = `${lo.toFixed(1)}°C`; $('hlMid').textContent = `${((lo + hi) / 2).toFixed(1)}°C`; $('hlMax').textContent = `${hi.toFixed(1)}°C`;
}

/* ---------- heat safety for who's walking ---------- */
function renderSafety(r, alt) {
  const el = $('safety'), prof = PROFILES[S.who], route = S.sel === 'fast' ? r.fast : r.zill, w = S.weather?.now;
  const feels = w?.feels ?? w?.temp ?? 30, longest = longestSun(route) / WALK_MS / 60, total = route.sunM / WALK_MS / 60;
  const stress = alt <= 0.02 ? 0 : longest * Math.max(0.3, (feels - 24) / 10);
  const level = stress > prof.maxSun * 1.6 ? 'high' : stress > prof.maxSun * 0.8 ? 'mod' : 'low';
  const fm = (m) => m < 1 ? `${Math.round(m * 60)} sec` : `${m.toFixed(m < 10 ? 1 : 0)} min`;
  const later = S.bestM ? ` Leave at <b>${ampm(S.bestM)}</b>` : '';
  el.className = `safety ${level}`;
  el.innerHTML = level === 'low'
    ? `🟢 <b>Low heat risk for ${prof.label}.</b> Longest stretch in direct sun: ${fm(longest)}.`
    : level === 'mod'
      ? `🟠 <b>Take care: ${fm(longest)} of unbroken sun</b> at ${feels.toFixed(0)}°C feels-like. Carry water.${S.cool && !S.via ? ' A cool stop below breaks it up.' : ''}`
      : `🔴 <b>High heat risk for ${prof.label}:</b> ${fm(longest)} of unbroken sun at ${feels.toFixed(0)}°C feels-like.${later || ''}${S.cool && !S.via ? (later ? ', or' : '') + ' take the cool stop below.' : '.'}`;
  el.innerHTML += `<small>${fm(total)} of sun in total · guidance only, not medical advice</small>`;
  el.classList.remove('hidden');
}

/* ---------- cool stops: air-conditioned places that break up a long sunny walk ---------- */
function findCoolStop() {
  S.cool = null;
  if (!S.from || !S.to || S.via) return;
  const p = computeSun(+$('time').value); if (p.altitude <= 0.02) return;   // shade at the chosen time, not the last frame drawn
  const r = routes(); if (!r) return;
  const z = r.zill, before = longestSun(z) / WALK_MS / 60, prof = PROFILES[S.who];
  if (before < Math.min(2.5, prof.maxSun * 0.5)) return;
  const pen = prof.pen, cost = e => D.elen[e] * (1 + (pen - 1) * D.sun[e]);
  let best = null;
  for (const c of P.filter(p => COOL_KINDS.includes(p.kind))) {
    const a = dijkstra(S.from.node, c.node, cost), b = a && dijkstra(c.node, S.to.node, cost); if (!b) continue;
    const j = joinRoutes(a, b), detour = j.len - z.len; if (detour > 320) continue;
    const after = longestSun(j) / WALK_MS / 60, gain = before - after - detour / WALK_MS / 60 * 0.5;
    const split = a.len / j.len;                                  // the stop should sit somewhere in the middle of the walk
    if (split > 0.2 && split < 0.8 && after <= before * 0.75 && (!best || gain > best.gain)) best = { c, detour, before, after, gain };
  }
  S.cool = best;
}
function renderCool() {
  const el = $('cool');
  if (S.via) {
    const z = routes().zill, m1 = Math.max(1, Math.round(z.edges.slice(0, z.viaAt).reduce((t, e) => t + D.elen[e], 0) / WALK_MS / 60)), m2 = Math.max(1, Math.round(z.time / 60) - m1);
    el.innerHTML = `<div class="plan"><span>🚶 Walk ${m1} min</span><span class="arrow">→</span><span class="chill">❄️ Cool off ${COOL_REST_MIN} min<br><small>${S.via.name}</small></span><span class="arrow">→</span><span>🚶 Walk ${m2} min</span></div>` +
      `<div class="muted small">Your longest stretch in the sun is now <b style="color:#fff">${(longestSun(z) / WALK_MS / 60).toFixed(0)} min</b> instead of ${S.coolBefore ? S.coolBefore.toFixed(0) : '–'}.</div><div class="row"><button class="ghost" id="coolOff">Remove stop</button></div>`;
    el.classList.remove('hidden'); $('coolOff').onclick = () => setVia(null); return;
  }
  const c = S.cool; if (!c) { el.classList.add('hidden'); return; }
  el.innerHTML = `<div>❄️ <b>Take a break at ${c.c.name}</b><br><span class="muted small">An air-conditioned ${c.c.kind.toLowerCase()} right on your way. ${c.before.toFixed(0)} minutes straight in the sun is the risky part, so stop halfway for ~${COOL_REST_MIN} min to cool down. The longest sunny stretch drops to <b style="color:#fff">${c.after.toFixed(0)} min</b>${c.detour < 15 ? ', with no detour' : ''}.</span></div><div class="row"><button id="coolGo">❄️ Add this stop</button></div>`;
  el.classList.remove('hidden'); $('coolGo').onclick = () => setVia(c.c);
}
let viaPin = null;
const COOL_REST_MIN = 5;   // suggested minutes indoors to cool down
function setVia(p) {
  if (p) { S.via = null; const r0 = routes(); S.coolBefore = r0 ? longestSun(r0.zill) / WALK_MS / 60 : null; }
  S.via = p ? { node: p.node, name: p.name, c: p.c, kind: p.kind } : null; viaPin?.remove(); viaPin = null;
  if (p) {
    const el = document.createElement('div'); el.className = 'via-tag';
    el.innerHTML = `<span class="via-ic">❄️</span><span class="via-tx"><b>Cool stop</b>${p.name}</span>`;
    viaPin = new maplibregl.Marker({ element: el, anchor: 'left', offset: [-16, 0] }).setLngLat(p.c).addTo(map);
  }
  S.fitted = false; update(); if (!p) leaveTip();
  if (p && S.from && S.to) addHistory({ type: 'route', from: S.from, to: S.to });
}

/* ---------- satellite truth: what Landsat measured vs what the AI predicts ---------- */
function lstAt(lon, lat) {
  const g = S.lst; if (!g) return null;
  const c = Math.floor((lon - g.bbox[0]) / (g.bbox[2] - g.bbox[0]) * g.w), r = Math.floor((g.bbox[3] - lat) / (g.bbox[3] - g.bbox[1]) * g.h);
  if (c < 0 || r < 0 || c >= g.w || r >= g.h) return null; const v = g.grid[r][c]; return v > -50 ? v : null;
}
function toggleTruth() {
  if (!S.lst || !map) return;
  const on = !S.truth;
  if (on) {
    S.truth = { date: $('date').value, time: $('time').value };
    $('date').value = S.lst.date; $('time').value = 645;              // same moment as the satellite pass (10:46 AM)
    if (!map.getSource('lst')) {
      const [lo0, la0, lo1, la1] = S.lst.bbox;
      map.addSource('lst', { type: 'image', url: 'data/landsat_lst_20250719.png', coordinates: [[lo0, la1], [lo1, la1], [lo1, la0], [lo0, la0]] });
      map.addLayer({ id: 'lst', type: 'raster', source: 'lst', paint: { 'raster-opacity': 0.75, 'raster-fade-duration': 0, 'raster-resampling': 'nearest' } }, 'heat-glow');
    }
    map.setLayoutProperty('lst', 'visibility', 'visible');
    map.easeTo({ pitch: 0, bearing: 0, zoom: 15.3, center: [55.418, 25.13], offset: window.innerWidth > 900 ? [200, 0] : [0, 0], duration: 1200 });
  } else {
    $('date').value = S.truth.date; $('time').value = S.truth.time; S.truth = null;
    if (map.getLayer('lst')) map.setLayoutProperty('lst', 'visibility', 'none');
    map.easeTo({ pitch: 50, duration: 900 });
  }
  $('truthBtn').classList.toggle('on', on);
  $('truthBtn').textContent = on ? '✕ Back to live prediction' : '🛰 Compare with what the satellite measured';
  $('truthInfo').classList.toggle('hidden', !on);
  drawDial.key = null; update();
}
function truthStats(temps) {
  const xs = [], ys = [];
  for (let e = 0; e < D.edges.length; e++) {
    const [a, b] = D.edges[e], v = lstAt((D.nodes[a][0] + D.nodes[b][0]) / 2, (D.nodes[a][1] + D.nodes[b][1]) / 2);
    if (v != null) { xs.push(temps[e]); ys.push(v); }
  }
  const n = xs.length, mx = xs.reduce((s, v) => s + v, 0) / n, my = ys.reduce((s, v) => s + v, 0) / n;
  let sxy = 0, sxx = 0, syy = 0; for (let i = 0; i < n; i++) { const dx = xs[i] - mx, dy = ys[i] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; }
  return { r: sxy / Math.sqrt(sxx * syy), n, my };
}

/* ---------- best time to leave (next 3 h) ---------- */
function leaveTip() {
  const el = $('leaveTip'); el.classList.add('hidden');
  if (!S.from || !S.to) return;
  const t0 = +$('time').value, scratch = document.createElement('canvas'); scratch.width = D.W; scratch.height = D.H;
  const sctx = scratch.getContext('2d', { willReadFrequently: true }), saved = Float32Array.from(D.sun); let now = null, best = null;
  for (let m = t0; m <= Math.min(1140, t0 + 180); m += 15) {
    const p = computeSun(m, sctx), r = routes(); if (!r) break;
    const sun = p.altitude <= 0.02 ? 0 : r.zill.sunM / WALK_MS;
    if (now == null) now = sun;
    if (!best || sun < best.sun - 5) best = { m, sun };
  }
  D.sun.set(saved);
  findCoolStop();
  S.bestM = null;
  if (!best || best.m === t0 || now - best.sun < 30) { update(); return; }
  S.bestM = best.m; update();
  el.innerHTML = `🕓 <b>Leave at ${ampm(best.m)}</b> and spend ${fmtDur(now - best.sun)} less in the sun. Tap to try it`;
  el.onclick = () => { $('time').value = best.m; update(); leaveTip(); };
  el.classList.remove('hidden');
}

/* ================= sun dial ================= */
const ARC = { x0: 20, x1: 380, y0: 84, cy: -38 };
function dayTimes() {
  const [y, m, d] = $('date').value.split('-').map(Number), t = SunCalc.getTimes(new Date(Date.UTC(y, m - 1, d, 8)), 25.13, 55.418);
  const toMin = (dt) => ((dt.getUTCHours() + 4) % 24) * 60 + dt.getUTCMinutes();
  return { rise: toMin(t.sunrise), set: toMin(t.sunset) };
}
function arcPoint(u) { // quadratic bezier from sunrise (u=0) to sunset (u=1)
  const { x0, x1, y0, cy } = ARC, xm = (x0 + x1) / 2;
  if (u < 0 || u > 1) { const x = u < 0 ? x0 + u * 60 : x1 + (u - 1) * 60; return [Math.max(4, Math.min(396, x)), y0 + 10]; }
  return [(1 - u) ** 2 * x0 + 2 * (1 - u) * u * xm + u * u * x1, (1 - u) ** 2 * y0 + 2 * (1 - u) * u * cy + u * u * y0];
}
function drawDial(minutes, alt) {
  const { rise, set } = dayTimes(), u = (minutes - rise) / (set - rise), [x, y] = arcPoint(u), altDeg = alt / DEG;
  $('sunG').setAttribute('transform', `translate(${x.toFixed(1)},${y.toFixed(1)})`);
  $('sunG').style.opacity = altDeg <= 0 ? 0.35 : 1;
  const sky = altDeg <= 0 ? ['#1d2745', '#3b4a73'] : altDeg < 10 ? ['#f59a6b', '#ffe0b0'] : altDeg < 25 ? ['#8cc7e6', '#ffe6c4'] : ['#6dbbe6', '#e6f4fb'];
  $('skyTop').setAttribute('stop-color', sky[0]); $('skyBot').setAttribute('stop-color', sky[1]);
  if (drawDial.key !== $('date').value) {
    drawDial.key = $('date').value;
    const fmt = (m) => ampm(m).replace(' ', '');
    $('arcTicks').innerHTML = `<text x="${ARC.x0 + 30}" y="99">🌅 ${fmt(rise)}</text><text x="200" y="99">12PM</text><text x="${ARC.x1 - 30}" y="99">${fmt(set)} 🌇</text>`;
  }
  const bd = $('bestDot');
  if (S.bestM != null && S.from && S.to) { const [bx, by] = arcPoint((S.bestM - rise) / (set - rise)); bd.setAttribute('cx', bx); bd.setAttribute('cy', by); bd.setAttribute('visibility', 'visible'); }
  else bd.setAttribute('visibility', 'hidden');
}
function setupDial() {
  const svg = $('arc');
  const toMinutes = (ev) => {
    const r = svg.getBoundingClientRect(), x = (ev.clientX - r.left) / r.width * 400, { rise, set } = dayTimes();
    const m = rise + (x - ARC.x0) / (ARC.x1 - ARC.x0) * (set - rise);
    return Math.max(360, Math.min(1140, Math.round(m / 5) * 5));
  };
  let drag = false;
  const move = (ev) => { if (!drag) return; $('time').value = toMinutes(ev); update(); };
  svg.addEventListener('pointerdown', (ev) => { drag = true; svg.setPointerCapture(ev.pointerId); move(ev); });
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerup', () => { drag = false; leaveTip(); });
}

/* ---------- "right now" card ---------- */
function renderNow(alt) {
  let tot = 0, sh = 0; for (let e = 0; e < D.edges.length; e++) { tot += D.elen[e]; sh += D.elen[e] * (1 - D.sun[e]); }
  const pct = alt <= 0.02 ? 100 : Math.round(100 * sh / tot), altDeg = alt / DEG, m = +$('time').value;
  $('nowShade').textContent = `${pct}%`; $('nowFill').style.width = `${pct}%`;
  $('nowIcon').textContent = alt <= 0.02 ? '🌙' : '☀️';
  $('nowTitle').textContent = `At ${ampm(m)} in Academic City`;
  $('nowTip').textContent = alt <= 0.02 ? 'The sun has set, so everywhere is shaded.' : altDeg > 35 ? 'High sun: shade is scarce. Plan your route before you go.' :
    m < 720 ? 'Long morning shadows: a good time to walk.' : 'Long afternoon shadows: shady routes open up.';
}

function demoRoute() {
  setWho('me');
  const A = P.find(p => p.name === 'Amity University Dubai'), B = P.find(p => p.name === 'Szabist University Dubai'); if (!A || !B) return;
  $('intro').classList.add('gone'); $('time').value = 990;
  S.from = ptOf(A); setPin('from', S.from); $('fromIn').value = A.name; setEnd('to', ptOf(B));
}

function demoRoute2() {   // a walk home with no shade at all: heat safety + cool stop
  const A = P.find(p => p.name === 'Szabist University Dubai'), B = P.find(p => p.name === 'AYAT Oasis'); if (!A || !B) return;
  $('intro').classList.add('gone'); $('time').value = 930;
  setWho('elderly');
  S.from = ptOf(A); setPin('from', S.from); $('fromIn').value = A.name; setEnd('to', ptOf(B));
}

/* ================= Walk it: follow the route in 3D ================= */
let walkAnim = null;
function walkIt() {
  const r = routes(); if (!r) return;
  const route = S.sel === 'fast' ? r.fast : r.zill, pts = route.nodes.map(n => D.nodes[n]);
  const kx = 111320 * Math.cos(25.13 * DEG), ky = 110540, cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot((pts[i][0] - pts[i - 1][0]) * kx, (pts[i][1] - pts[i - 1][1]) * ky));
  const total = cum[cum.length - 1], dur = Math.min(22000, Math.max(9000, total * 12));    // ~1 km in 12 s
  const el = document.createElement('div'); el.className = 'walker'; el.textContent = '🚶';
  const mk = new maplibregl.Marker({ element: el }).setLngLat(pts[0]).addTo(map);
  document.body.classList.add('walking'); $('walkHud').classList.remove('hidden'); tapPopup?.remove();
  let sunM = 0, lastD = 0, heading = map.getBearing(), seg = 0, t0 = performance.now(), pauseAt = null;
  const viaD = route.viaAt != null ? cum[route.viaAt] : null, PAUSE = 2600;
  const mmss = (sec) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60) % 60).padStart(2, '0')}`;
  const step = (now) => {
    let k = Math.min(1, (now - t0) / dur);
    if (viaD != null && pauseAt == null && k * total >= viaD) pauseAt = now;            // reached the cool stop
    if (pauseAt != null && pauseAt > 0 && now - pauseAt < PAUSE) {
      const st = $('hudState'); st.textContent = `❄️ Cooling off at ${S.via?.name || 'the stop'}`; st.className = 'hud-state cool';
      el.classList.add('shade'); walkAnim.raf = requestAnimationFrame(step); return;
    }
    if (pauseAt > 0) { t0 += now - pauseAt; pauseAt = -1; k = Math.min(1, (now - t0) / dur); }
    const d = k * total;
    while (seg < pts.length - 2 && cum[seg + 1] < d) seg++;
    const f = (d - cum[seg]) / Math.max(0.01, cum[seg + 1] - cum[seg]), a = pts[seg], b = pts[seg + 1];
    const pos = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], e = route.edges[seg], inSun = D.sun[e] > 0.5 && S.alt > 0.02;
    if (inSun) sunM += d - lastD; lastD = d;
    const want = Math.atan2((b[0] - a[0]) * kx, (b[1] - a[1]) * ky) / DEG;
    const diff = ((want - heading + 540) % 360) - 180; heading += diff * 0.06;
    mk.setLngLat(pos); el.classList.toggle('shade', !inSun);
    map.jumpTo({ center: pos, bearing: heading, pitch: 64, zoom: 18.6 });
    const st = $('hudState'); st.textContent = inSun ? '☀️ In the sun' : '☂ In the shade'; st.className = `hud-state ${inSun ? 'sun' : 'shade'}`;
    $('hudTime').textContent = `🚶 ${mmss(d / WALK_MS)} of ${mmss(total / WALK_MS)}`; $('hudSun').textContent = `☀️ ${mmss(sunM / WALK_MS)} in sun`;
    $('hudProg').style.width = `${(k * 100).toFixed(1)}%`;
    if (k < 1) walkAnim.raf = requestAnimationFrame(step);
    else { endWalk(); toast(`🏁 Arrived. <b>${mmss(sunM / WALK_MS)}</b> in direct sun on a ${mmss(total / WALK_MS)} walk.`, 4500); }
  };
  walkAnim = { raf: requestAnimationFrame(step), mk };
}
function endWalk() {
  if (!walkAnim) return;
  cancelAnimationFrame(walkAnim.raf); walkAnim.mk.remove(); walkAnim = null;
  document.body.classList.remove('walking'); $('walkHud').classList.add('hidden');
  S.fitted = false; update();
}

/* ================= weather ================= */
async function loadWeather() {
  try {
    const u = 'https://api.open-meteo.com/v1/forecast?latitude=25.13&longitude=55.418&hourly=temperature_2m,apparent_temperature,cloud_cover,shortwave_radiation&timezone=Asia%2FDubai&past_days=1&forecast_days=3';
    const j = await (await fetch(u)).json(); S.weather = { hourly: j.hourly };
  } catch { S.weather = null; $('weather').innerHTML = '<span class="muted">Weather offline</span>'; }
}
function showWeather(minutes) {
  if (!S.weather?.hourly) return;
  const key = `${$('date').value}T${String(Math.floor(minutes / 60)).padStart(2, '0')}:00`;
  let h = S.weather.hourly, i = h.time.indexOf(key);
  if (i < 0 && S.summer?.hourly) { h = S.summer.hourly; i = h.time.indexOf(key); }
  if (i < 0) { S.weather.now = null; $('weather').innerHTML = '<span class="muted">No forecast<br>for this date</span>'; return; }
  const n = S.weather.now = { temp: h.temperature_2m[i], feels: h.apparent_temperature[i], cloud: h.cloud_cover[i], rad: h.shortwave_radiation[i] };
  const icon = S.alt <= 0.02 ? '🌙' : n.cloud > 85 ? '☁️' : n.cloud > 40 ? '⛅' : '☀️';
  $('weather').innerHTML = `${icon} <b>${n.temp.toFixed(0)}°C</b><br><span class="muted">feels ${n.feels.toFixed(0)}°</span>`;
}

/* ================= UI ================= */
function setupUI() {
  // areas
  const drawAreas = (q = '') => {
    const list = AREAS.filter(a => a.toLowerCase().includes(q.toLowerCase()));
    $('areaList').innerHTML = `<div class="count">${AREAS.length} Dubai areas · 1 live, more coming</div>` +
      list.map(a => `<button data-a="${a}" class="${a === 'Academic City' ? 'on' : ''}">${a}${a === 'Academic City' ? '<span class="live">LIVE</span>' : '<span class="soon">Coming soon</span>'}</button>`).join('');
    $('areaList').querySelectorAll('button').forEach(b => b.onclick = () => {
      $('areaMenu').classList.add('hidden');
      if (b.dataset.a !== 'Academic City') toast(`Zill covers <b>Academic City</b> today. <b>${b.dataset.a}</b> is on the roadmap.`);
    });
  };
  drawAreas();
  $('areaBtn').onclick = () => { $('areaMenu').classList.toggle('hidden'); $('areaSearch').value = ''; drawAreas(); if (!$('areaMenu').classList.contains('hidden')) $('areaSearch').focus(); };
  $('areaSearch').oninput = () => drawAreas($('areaSearch').value);
  // history
  $('clearRecent').onclick = () => { store.set('zill.history', []); renderHome(); };
  // categories
  document.querySelectorAll('.cats button').forEach(b => b.onclick = () => showCategory(b.dataset.cat));
  $('closeCat').onclick = backPanel;
  // search
  const s = $('search');
  s.oninput = s.onfocus = () => renderSuggest($('suggest'), s.value, (p) => { s.value = ''; s.blur(); showPlace(p); }, false);
  s.onblur = () => setTimeout(() => $('suggest').classList.add('hidden'), 150);
  $('dirBtn').onclick = () => { showPanel('dir'); $(S.from ? 'toIn' : 'fromIn').focus(); };
  // directions inputs
  for (const [id, which] of [['fromIn', 'from'], ['toIn', 'to']]) {
    const inp = $(id);
    inp.oninput = inp.onfocus = () => renderSuggest($('odSuggest'), inp.value === S[which]?.name ? '' : inp.value, (p) => {
      $('odSuggest').classList.add('hidden'); inp.blur();
      if (p === 'map') { S.pick = which; setHint(); return; }
      if (p === 'loc') { useMyLocation(which); return; }
      setEnd(which, ptOf(p));
    }, true);
    inp.onblur = () => setTimeout(() => { $('odSuggest').classList.add('hidden'); if (S[which]) inp.value = S[which].name; }, 150);
  }
  $('swap').onclick = () => { const a = S.from, b = S.to; S.from = b; S.to = a; setPin('from', b); setPin('to', a); $('fromIn').value = b?.name || ''; $('toIn').value = a?.name || ''; S.fitted = false; update(); leaveTip(); };
  $('closeDir').onclick = closeDir;
  document.querySelectorAll('.route').forEach(b => b.onclick = () => { S.sel = b.dataset.r; update(); });
  // place card
  $('closePlace').onclick = backPanel;
  $('pcDir').onclick = () => setEnd('to', ptOf(placeShown));
  $('pcFrom').onclick = () => setEnd('from', ptOf(placeShown));
  // tree card
  const dropPreview = () => { if (S.preview) { S.planted = S.planted.filter(t => t !== S.preview); S.preview = null; map.getSource('trees').setData(treesFC()); update(); } };
  $('closeTree').onclick = () => { dropPreview(); backPanel(); };
  $('treeRemove').onclick = () => { dropPreview(); backPanel(); };
  $('treeSave').onclick = () => {
    const t = S.preview; if (!t) return;
    S.wishes.push({ lon: t.lon, lat: t.lat, label: t.label, hours: t.hours }); store.set('zill.wishes', S.wishes);
    dropPreview(); drawWishPins();                       // the imaginary tree leaves the simulation; a pin stays
    $('treeSave').textContent = '✓ Saved'; $('treeSave').disabled = true;
    toast('💚 Saved to <b>My shade wishes</b>. It\'s a wish, not a real tree, so your routes don\'t change.');
    setTimeout(() => showPanel('home'), 900);
  };
  // timeline
  $('time').oninput = update; $('time').onchange = leaveTip;
  $('date').onchange = () => { update(); leaveTip(); };
  let timer = null;
  $('play').onclick = () => {
    if (timer) { clearInterval(timer); timer = null; $('play').textContent = '▶'; $('play').classList.remove('on'); leaveTip(); return; }
    $('play').textContent = '❚❚'; $('play').classList.add('on'); endWalk();
    timer = setInterval(() => { let v = +$('time').value + 5; if (v > 1140) v = 360; $('time').value = v; update(); }, 170);
  };
  document.querySelectorAll('#baseSwitch button').forEach(b => b.onclick = () => setBase(b.dataset.base));
  setupDial();
  document.querySelectorAll('#who button').forEach(b => { b.classList.toggle('on', b.dataset.who === S.who); b.onclick = () => {
    setWho(b.dataset.who);
    if (S.via) setVia(null); S.fitted = true; update(); leaveTip();
    if (S.from && S.to) addHistory({ type: 'route', from: S.from, to: S.to });
  }; });
  $('truthBtn').onclick = toggleTruth;
  $('walkIt').onclick = walkIt; $('hudStop').onclick = endWalk;
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') { endWalk(); return; }
    if (/input|textarea|select/i.test(document.activeElement?.tagName || '') || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    // presenter shortcuts (not shown in the UI): 1 = demo route, W = walk it, H = heat, M = 3D, T = demo tree
    const k = ev.key.toLowerCase();
    if (k === '1') demoRoute();
    else if (k === '2') demoRoute2();
    else if (k === 'w') walkIt();
    else if (k === 'h') setBase(S.base === 'heat' ? '3d' : 'heat');
    else if (k === 'm') setBase('3d');
    else if (k === 't') previewTree(55.41428, 25.12327);
    else if (k === 's') { if (S.base !== 'heat') setBase('heat'); toggleTruth(); }
  });
  $('enter').onclick = () => {
    $('intro').classList.add('gone');
    if (map) map.easeTo({ zoom: 16.6, pitch: 60, bearing: -12, offset: window.innerWidth > 900 ? [200, 40] : [0, 0], duration: 2200 });
  };
}

init();
