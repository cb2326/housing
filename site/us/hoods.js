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
const COOL = ['#eff6ff', '#bfdbfe', '#60a5fa', '#2563eb', '#1e3a8a'], WARM = ['#fff7ed', '#fed7aa', '#fb923c', '#ea580c', '#9a3412'];
const files = {}; // ST -> {recs, shapes}
let layer = null, box = null, county = null, drawn = null, mode = false;

async function loadState(st) {
  if (files[st]) return files[st];
  const [recs, shapes] = await Promise.all([fetch(`/data/tract/${st}.json`).then(r => r.json()), fetch(`/data/tract/shapes/${st}.json`).then(r => r.json())]);
  // members: the numbers from Premium storage (the public file keeps only which county each tract is in)
  if (PREM.on) { try { const v = await premiumGet(`tract/${st}.json`); for (const [t, x] of Object.entries(v)) if (recs[t]) recs[t].v = x; } catch (e) {} }
  return (files[st] = { recs, shapes });
}
const hasNumbers = f => Object.values(f.recs).some(r => r.v && Object.keys(r.v).length);

function removeDrawing() {
  if (layer) { map.removeLayer(layer); layer = null; }
  if (box) { box.remove(); box = null; }
  county = null; drawn = null;
}
function breaks(vals) {
  const s = vals.slice().sort((a, b) => a - b), q = p => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return [q(0.2), q(0.4), q(0.6), q(0.8)];
}
function draw() {
  const f = county && files[abbrOf(county.slice(0, 2))]; if (!f) return;
  const k = ui.metric, m = M[k] || { l: k, f: 'num' };
  drawn = k;
  const tracts = Object.entries(f.recs).filter(([, r]) => r.k === county);
  const vals = HAS.has(k) ? tracts.map(([, r]) => r.v && r.v[k]).filter(x => x != null && isFinite(x)) : [];
  // repeated cut-offs (e.g. many tracts at 0) merge, so the groups and legend never repeat
  const br = [...new Set(vals.length ? breaks(vals) : [])], full = m.warm ? WARM : COOL;
  const pal = br.map((_, i) => full[Math.round(i * 4 / Math.max(1, br.length))]).concat(full[4]);
  const color = x => x == null ? '#e5e7eb' : pal[br.filter(b => x > b).length];
  if (layer) map.removeLayer(layer);
  layer = L.geoJSON(tracts.filter(([t]) => f.shapes[t]).map(([t, r]) => ({ type: 'Feature', id: t, properties: { v: r.v && r.v[k] }, geometry: decodeShape(f.shapes[t]) })), {
    style: ft => ({ color: '#ffffff', weight: 0.8, fillColor: color(ft.properties.v), fillOpacity: 0.82 }),
    onEachFeature: (ft, l) => l.bindTooltip(`<b>Tract ${esc(ft.id.slice(5, 9).replace(/^0+/, '') + (ft.id.slice(9) !== '00' ? '.' + ft.id.slice(9) : ''))}</b><br>${esc(m.l)}: <b>${fmt(ft.properties.v, m.f)}</b>`, { sticky: true }),
  }).addTo(map);
  if (!box) makeBox();
  const c = D.county[county];
  box.querySelector('.hd-t').textContent = m.l;
  box.querySelector('.hd-leg').innerHTML = vals.length
    ? [...br.map(b => `≤ ${fmt(b, m.f, 1)}`), `> ${fmt(br[br.length - 1], m.f, 1)}`].map((t, i) => `<span><i style="background:${pal[i]}"></i>${t}</span>`).join('') + `<span><i style="background:#e5e7eb"></i>no data</span>`
    : '<span>No neighborhood numbers for this data point here.</span>';
  box.querySelector('.hd-n').textContent = `${tracts.length} neighborhoods in ${c ? `${c.n}, ${c.s}` : 'this county'} · up to five equal groups`;
}
function makeBox() {
  box = document.createElement('div');
  box.className = 'hood-box';
  box.innerHTML = `<div class="hd-top"><b>🏘 Neighborhoods ★</b><button type="button" class="hd-x" aria-label="Leave neighborhoods">✕</button></div>
    <div class="hd-t"></div><div class="hd-leg"></div><div class="hd-n note"></div>
    <div class="note">Pick a data point on the left, or click another county. Census survey (5-year average), FEMA and EPA; neighborhood survey numbers are less precise than county ones.</div>`;
  document.querySelector('.stage').appendChild(box);
  box.querySelector('.hd-x').onclick = () => leave();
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
  window.restyle = function () { const r = rs.apply(this, arguments); if (mode && county && drawn !== ui.metric) draw(); return r; };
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
