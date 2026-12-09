// ---------- Neighborhoods (census tracts), ★ Premium ----------
// "Hood ★" in the map's level buttons works like the other levels: the Data list on the left shows only the data
// points neighborhoods have, and picking one colors the chosen county's census tracts. Outlines are public
// (data/tract/shapes/ST.json); the numbers are government data, so they come from Premium storage (tract/ST.json).
// Uses the map page's helpers (map, L, D, M, ui, PREM, premiumGet, decodeShape, showUpsell, fmt, esc, openPlace,
// abbrOf, setLevel, renderGroups, restyle, closeDrawer, isLocked).
(() => {
'use strict';
const $ = id => document.getElementById(id);
// the data points neighborhoods have (each is also in the map's data point table M)
const KEYS = ['income', 'value_census', 'rent_census', 'homeown', 'rent_burden', 'owner_burden', 'vacancy', 'mortgaged', 'college',
  'unemployment', 'remote', 'commute', 'year_built', 'pop', 'risk', 'flood_risk', 'fire_risk', 'hurricane_risk', 'tornado_risk', 'heat_risk',
  'quake_risk', 'walk'].filter(k => M[k]);
const HAS = new Set(KEYS);
const files = {}; // ST -> {recs, shapes}
let layer = null, card = null, county = null, drawn = null, mode = false, picked = null, hs = null; // hs: this county's colour scale

async function loadState(st) {
  if (files[st]) return files[st];
  const [recs, shapes] = await Promise.all([fetch(`/data/tract/${st}.json`).then(r => r.json()), fetch(`/data/tract/shapes/${st}.json`).then(r => r.json())]);
  // members: the numbers from Premium storage (the public file keeps only which county each tract is in)
  if (PREM.on) { try { const v = await premiumGet(`tract/${st}.json`); for (const [t, x] of Object.entries(v)) if (recs[t]) recs[t].v = x; } catch (e) {} }
  return (files[st] = { recs, shapes });
}
const hasNumbers = f => Object.values(f.recs).some(r => r.v && Object.keys(r.v).length);
const tractName = t => 'Tract ' + t.slice(5, 9).replace(/^0+/, '') + (t.slice(9) !== '00' ? '.' + t.slice(9) : '');
const countyName = () => { const c = D.county[county]; return c ? `${c.n}, ${c.s}` : 'this county'; };
const srcText = k => {
  const y = (D.meta || {}).years || {}, s = (M[k] || {}).src;
  return s === 'fema' ? `FEMA National Risk Index${y.hazards ? ', ' + y.hazards : ''}` : s === 'epa' ? 'EPA Smart Location Database, 2021'
    : `Census American Community Survey${y.acs ? `, ${y.acs - 4}–${y.acs}` : ''}`;
};

function removeDrawing() {
  if (layer) { map.removeLayer(layer); layer = null; }
  clearLabels();
  closeCard();
  county = null; drawn = null; hs = null;
}
// The same colours, steps and outlines as the ZIP code map (zoomed in: lighter fill, darker borders), with the
// colours spread over this county's neighborhoods. The neighborhood picked for the card gets a dark outline.
function tractStyle(ft) {
  const v = ft.properties.v;
  let c = null;
  if (hs && hs.breaks.length && v != null && isFinite(v)) { let i = 0; while (i < hs.breaks.length && v >= hs.breaks[i]) i++; c = hs.colors[i]; }
  // (stronger than the ZIP map, so neighborhoods stand out: solid colours at every zoom, crisp white borders)
  const z = map.getZoom();
  const s = { fillColor: c || '#e5e7eb', fillOpacity: c ? (z >= 14 ? 0.62 : 0.82) : 0.35, color: '#ffffff',
    weight: z >= 13 ? 1.6 : z >= 11 ? 1.1 : 0.7, opacity: 0.95 };
  return ft.id === picked ? { ...s, color: '#111827', weight: 3.2, opacity: 1 } : s;
}
// The other counties fade while a county's neighborhoods are shown, so the neighborhoods stand out.
function fadeCounties() {
  if (!mode || !county) return;
  eachShape('county', l => l.setStyle({ fillOpacity: 0.12, opacity: 0.25 }));
}
function draw() {
  const f = county && files[abbrOf(county.slice(0, 2))]; if (!f) return;
  const k = ui.metric, m = M[k] || { l: k, f: 'num' };
  drawn = k;
  const tracts = Object.entries(f.recs).filter(([, r]) => r.k === county);
  const vals = HAS.has(k) ? tracts.map(([, r]) => r.v && r.v[k]).filter(x => x != null && isFinite(x)) : [];
  hs = { breaks: vals.length ? breaksFrom(vals, m.d) : [], colors: m.d ? DIV : m.warm ? WARM : SEQ, k, total: tracts.length };
  if (layer) map.removeLayer(layer);
  layer = L.geoJSON(tracts.filter(([t]) => f.shapes[t]).map(([t, r]) => ({ type: 'Feature', id: t, properties: { v: r.v && r.v[k] }, geometry: decodeShape(f.shapes[t]) })), {
    style: tractStyle,
    onEachFeature: (ft, l) => {
      l.bindTooltip(`<b>${esc(tractName(ft.id))}</b><br>${esc(m.l)}: <b>${fmt(ft.properties.v, m.f)}</b><br><small>Click for all its numbers</small>`, { sticky: true });
      l.on('click', e => { L.DomEvent.stopPropagation(e); openCard(ft.id); });
    },
  }).addTo(map);
  if (typeof selLayer !== 'undefined' && selLayer) selLayer.bringToFront();
  fadeCounties();
  updateLabels(); // (hides the county labels and prints the neighborhoods' values)
  legend();
  if (picked) renderCard();
}
// Values printed on the map, like the ZIP code map: on every neighborhood big enough on screen to hold one (the
// county names and values are hidden meanwhile). Redrawn after each move or zoom (the page's updateLabels).
let hoodLabels = null;
function drawLabels() {
  if (!hoodLabels) hoodLabels = L.layerGroup().addTo(map);
  hoodLabels.clearLayers();
  if (!layer || !hs) return;
  const k = hs.k, size = map.getSize(), view = map.getBounds(), cand = [];
  layer.eachLayer(l => {
    const v = l.feature.properties.v;
    if (v == null || !isFinite(v)) return;
    const b = l._bb || (l._bb = l.getBounds());
    if (!view.intersects(b)) return;
    const ne = map.latLngToContainerPoint(b.getNorthEast()), sw = map.latLngToContainerPoint(b.getSouthWest());
    const w = ne.x - sw.x, h = sw.y - ne.y;
    if (w < 40 || h < 18) return;
    const a = anchorOf(l); if (!a) return;
    const pt = map.latLngToContainerPoint(a);
    if (pt.x < 20 || pt.y < 60 || pt.x > size.x - 20 || pt.y > size.y - 10) return;
    cand.push({ v, w, h, pt, a });
  });
  cand.sort((x, y) => y.w * y.h - x.w * x.h);
  const placed = [];
  for (const c of cand) {
    if (placed.length >= 400) break;
    const val = labelValue(k, c.v), tw = val.length * 6.8 + 6, th = 16;
    if (tw > c.w * 1.1) continue;
    const box = [c.pt.x - tw / 2, c.pt.y - th / 2, c.pt.x + tw / 2, c.pt.y + th / 2];
    if (placed.some(q => box[0] < q[2] && box[2] > q[0] && box[1] < q[3] && box[3] > q[1])) continue;
    placed.push(box);
    L.marker(c.a, { pane: 'labels', interactive: false, keyboard: false, icon: L.divIcon({ className: 'plabel', iconSize: [0, 0], html: `<div class="in"><span>${esc(val)}</span></div>` }) }).addTo(hoodLabels);
  }
}
const clearLabels = () => { if (hoodLabels) hoodLabels.clearLayers(); };

// The map's usual legend box (bottom right), filled with the neighborhoods' scale.
function legend() {
  const el = $('legend'); if (!el || !hs) return;
  const m = M[hs.k] || { l: hs.k }, f = m.f === 'pct2' ? 'pct' : m.f, b = hs.breaks;
  const ticks = b.length ? [b[0], m.d ? 0 : b[Math.floor(b.length / 2)], b[b.length - 1]] : null;
  const range = i => i === 0 ? `Under ${fmt(b[0], f, true)}` : i === b.length ? `${fmt(b[i - 1], f, true)} or more` : `${fmt(b[i - 1], f, true)} to ${fmt(b[i], f, true)}`;
  el.innerHTML = `<h3>${esc(m.l)}</h3><div class="asof">${esc(srcText(hs.k))} · ${hs.total} neighborhoods in ${esc(countyName())}</div>
    ${ticks ? `<div class="bar">${hs.colors.map(c => `<i style="background:${c}"></i>`).join('')}</div>
    <div class="ticks"><span>&lt; ${fmt(ticks[0], f, true)}</span><span>${fmt(ticks[1], f, true)}</span><span>&gt; ${fmt(ticks[2], f, true)}</span></div>
    <details class="lg-ranges"><summary>What each color means</summary><ul>${hs.colors.map((c, i) => `<li><i style="background:${c}"></i>${range(i)}</li>`).join('')}</ul></details>`
    : '<div class="note" style="margin:6px 0 0">No neighborhood numbers for this data point here.</div>'}
    <div class="na"><i></i>No data</div>
    <div class="note hd-note">🏘 Neighborhoods ★: colors compare this county's neighborhoods. Click one for all its numbers. Neighborhood survey numbers are less precise than county ones. <button type="button" class="hd-leave">Leave neighborhoods</button></div>`;
  el.querySelector('.hd-leave').onclick = () => leave();
}

// ----- the card for one neighborhood (opens on click) -----
const CARD_GROUPS = [
  ['Homes and rent', ['value_census', 'rent_census', 'homeown', 'mortgaged', 'owner_burden', 'rent_burden', 'vacancy', 'year_built']],
  ['People and work', ['income', 'pop', 'college', 'unemployment', 'remote', 'commute']],
  ['Risk and walkability', ['risk', 'flood_risk', 'fire_risk', 'hurricane_risk', 'tornado_risk', 'heat_risk', 'quake_risk', 'walk']],
];
function openCard(t) { picked = t; if (layer) layer.setStyle(tractStyle); renderCard(); }
function closeCard() {
  picked = null;
  if (card) { card.remove(); card = null; }
  if (layer) layer.setStyle(tractStyle);
}
function renderCard() {
  const f = county && files[abbrOf(county.slice(0, 2))], r = f && f.recs[picked];
  if (!r) { closeCard(); return; }
  if (!card) {
    card = document.createElement('aside');
    card.className = 'hood-card'; card.setAttribute('aria-label', 'Neighborhood numbers');
    document.querySelector('.stage').appendChild(card);
    card.addEventListener('click', e => {
      if (e.target.closest('.hc-x')) { closeCard(); return; }
      const row = e.target.closest('[data-k]');
      if (row) setMetric(row.dataset.k);
    });
  }
  const v = r.v || {}, cv = (D.county[county] || {}).v || {};
  const cell = (x, k) => x != null && isFinite(x) ? esc(fmt(x, M[k].f)) : '—';
  card.innerHTML = `<header><div><h3>${esc(tractName(picked))}</h3><span>Neighborhood in ${esc(countyName())} · ★ Premium</span></div><button type="button" class="hc-x" aria-label="Close">✕</button></header>
    <div class="hc-body"><table><thead><tr><th></th><th>Here</th><th>County</th></tr></thead>${CARD_GROUPS.map(([g, ks]) => {
      const rows = ks.filter(k => M[k] && v[k] != null);
      return rows.length ? `<tbody><tr class="hc-g"><th colspan="3">${esc(g)}</th></tr>${rows.map(k => `<tr data-k="${k}" class="${ui.metric === k ? 'on' : ''}" title="Color the map by ${esc(M[k].l)}"><td>${esc(M[k].l)}</td><td><b>${cell(v[k], k)}</b></td><td>${M[k].src === 'fema' ? '' : cell(cv[k], k)}</td></tr>`).join('')}</tbody>` : '';
    }).join('')}</table>
    <p class="note">${esc(srcText('income'))}; FEMA and EPA. FEMA ranks neighborhoods among all US neighborhoods (0–100), so their risk scores don't compare with the county's. Click a row to color the map by it.</p></div>`;
}
async function show(fips) {
  const st = abbrOf(fips.slice(0, 2)); if (!st) return;
  try {
    const f = await loadState(st);
    if (!hasNumbers(f)) { showUpsell(); return; } // visitors: outlines only, so the Premium box
    removeDrawing(); county = fips; draw();
    if (layer) map.fitBounds(layer.getBounds(), { padding: [20, 20] });
  } catch (e) {
    alert('Sorry, the neighborhoods for this county could not be loaded.');
  }
}

// ----- "Hood ★": a level on top of the County map -----
const lv = document.createElement('button');
lv.type = 'button'; lv.id = 'lvHood'; lv.innerHTML = 'Hood<span class="hd-star"> ★</span>';
lv.title = 'Neighborhoods (census tracts) inside a county: income, home value, rent, risk and more (Premium)';
const levels = $('levels');
const hint = document.createElement('div');
hint.className = 'zip-hint'; hint.innerHTML = '<b>Pick a county to see its neighborhoods</b><span>Click any county on the map, or search a county above.</span>';
function enter(fips) {
  if (ui.level !== 'county') setLevel('county');
  mode = true;
  lv.classList.add('on'); document.body.classList.add('hood-mode');
  levels.querySelectorAll('[data-level]').forEach(b => b.classList.remove('on'));
  // the chosen data point: kept if neighborhoods have it, else household income (or the first one not locked)
  if (!HAS.has(ui.metric)) ui.metric = KEYS.find(k => !isLocked(k)) || 'income';
  renderGroups(); restyle();
  if (fips) { hint.classList.remove('show'); closeDrawer(); show(fips); } else hint.classList.add('show');
}
function leave(toLevel) {
  if (!mode) return;
  mode = false;
  removeDrawing(); hint.classList.remove('show');
  lv.classList.remove('on'); document.body.classList.remove('hood-mode');
  setLevel(toLevel || ui.level); // back to the County map (fits the data point to it and redraws the list)
}
if (levels) {
  levels.appendChild(lv);
  $('zipHint').after(hint);
  lv.addEventListener('click', () => {
    if (mode) { leave(); return; }
    enter(openPlace && openPlace.level === 'county' ? openPlace.id : null);
  });
  // another level button: leave Hood first (capture, so this runs before the page's own level switch)
  levels.addEventListener('click', e => { const b = e.target.closest('[data-level]'); if (mode && b) { e.stopPropagation(); leave(b.dataset.level); } }, true);
  // in Hood mode, opening a county draws its neighborhoods (its report stays closed, so the map has the room)
  const od = window.openDetail;
  window.openDetail = function (level, id) {
    const r = od.apply(this, arguments);
    if (mode && level === 'county') { hint.classList.remove('show'); closeDrawer(); if (county !== id) show(id); }
    return r;
  };
  // a new data point picked in the list: recolor the neighborhoods
  const rs = window.restyle;
  // (the page's restyle redraws the county colours and legend, so the fade and the neighborhood legend come back after it)
  window.restyle = function () {
    const r = rs.apply(this, arguments);
    if (mode && county) { if (drawn !== ui.metric) draw(); else { fadeCounties(); legend(); if (picked) renderCard(); } }
    return r;
  };
  map.on('zoomend', () => { if (layer) layer.setStyle(tractStyle); });
  // labels: neighborhoods' values instead of the counties' while a county's neighborhoods are shown
  const ul = window.updateLabels;
  window.updateLabels = function () {
    if (mode && county && layer) { if (typeof labelLayer !== 'undefined' && labelLayer) labelLayer.clearLayers(); drawLabels(); return; }
    clearLabels();
    return ul.apply(this, arguments);
  };
}
// the "🏘 Neighborhoods" button on county and ZIP code reports: Hood mode for that county
const rb = $('dHood');
if (rb) rb.addEventListener('click', () => {
  if (!openPlace) return;
  const fips = openPlace.level === 'county' ? openPlace.id : openPlace.level === 'zip' && D.zip[openPlace.id] ? D.zip[openPlace.id].k : null;
  if (fips) enter(fips);
});
window.OHA_HOODS = { on: () => mode, has: k => HAS.has(k), enter, leave };
})();
