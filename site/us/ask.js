// ---------- Ask the Atlas ----------
// Plain-English questions answered from the map's own data. No AI service: the question is read by the rules
// below, in the visitor's browser, and nothing is sent anywhere. Uses the map page's data and helpers
// (D, M, GROUPS, levelHas, fmtV, esc, placeName, pick, setLevel, setMetric, openDetail, ...).
(() => {
'use strict';
const $ = id => document.getElementById(id);

// ----- words -----
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[’‘]/g, "'").replace(/\bsaint\b/g, 'st').replace(/\bft\.?\s/g, 'fort ').replace(/[.']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const ALIAS = { nyc: 'new york city', 'new york city': 'new york', la: 'los angeles', sf: 'san francisco', 'bay area': 'san francisco',
  philly: 'philadelphia', vegas: 'las vegas', 'twin cities': 'minneapolis', dfw: 'dallas', 'washington dc': 'washington', nola: 'new orleans',
  atl: 'atlanta', chi: 'chicago', 'slc': 'salt lake city', 'kc': 'kansas city', 'okc': 'oklahoma city', 'st pete': 'tampa', socal: 'los angeles' };
const LEVEL_WORDS = { state: ['state', 'states'], metro: ['metro', 'metros', 'metro area', 'metro areas', 'metropolitan areas', 'cities', 'city', 'towns', 'markets'], county: ['county', 'counties', 'parishes'], zip: ['zip', 'zips', 'zip code', 'zip codes', 'zipcodes', 'zipcode', 'neighborhoods', 'neighbourhoods'] };
const NAME = { us: ['the US', 'the US'], state: ['state', 'states'], metro: ['metro area', 'metro areas'], county: ['county', 'counties'], zip: ['ZIP code', 'ZIP codes'] };
const QWORDS = new Set(('tell about show give list find compare comparison versus vs between which where what whats how hows is are was were should could would can cant ' +
  'i im ive me my we our us you your the a an of in on at for to from with near around close within inside than and or but by per do does did there here it its ' +
  'that this these those any some all every top best worst good great bad nice right now today currently current time this year look looks like doing ' +
  'home homes house houses housing market markets place places live living area areas region regions buy buying own owning rent renting want looking moving to ' +
  'most least more less highest lowest high low biggest largest smallest fastest slowest cheapest priciest strongest weakest number numbers data stats info ' +
  'please thanks thank k thousand million miles mile mi under below over above less more max min maximum minimum budget afford affordable price prices cost').split(' '));
// words that keep their meaning for picking the data point even though they are also question words
const KEEP = new Set(['price', 'prices', 'cost', 'rent', 'renting', 'afford', 'affordable', 'home', 'cheapest', 'priciest', 'moving', 'fastest', 'slowest', 'growing']);
const HIGH = /\b(highest|most|top|biggest|largest|greatest|high|higher|more|max|maximum|richest|warmest|hottest|rising|growing|gaining|increasing|booming|up|priciest|expensive|strongest|leading)\b/;
const LOW = /\b(lowest|least|cheapest|smallest|slowest|falling|dropping|declining|losing|shrinking|coldest|coolest|low|lower|fewer|fewest|min|minimum|poorest|weakest|down|leaving|decreasing|cheap|cheaper|inexpensive)\b/;
const BEST = /\b(best|safest|quietest|cleanest|nicest|healthiest|top rated|good|great|strongest)\b/;
const WORST = /\b(worst|riskiest|most dangerous|dangerous|unsafe|bad|loudest|dirtiest)\b/;
const CHANGE = /\b(losing|gaining|growing|shrinking|rising|falling|dropping|declining|increasing|decreasing|growth|booming|appreciat\w*|going up|going down)\b/;
// data points where a lower number is better (for "best" and "worst")
const LOW_GOOD = new Set(['risk', 'flood_risk', 'fire_risk', 'hurricane_risk', 'tornado_risk', 'heat_risk', 'quake_risk', 'flood_zone_pct', 'flood_claims', 'flood_claims_rate', 'flood_paid',
  'aqi_bad_days', 'aqi_median', 'noise_db', 'noise_loud', 'unemployment', 'poverty', 'commute', 'denial', 'overvalued', 'rent_overvalued', 'prop_tax', 'prop_tax_rate', 'mtg_pct_income',
  'rent_pct_income', 'rent_burden', 'owner_burden', 'salary_needed', 'hv_income', 'price_rent', 'mtg_pmt', 'rpp_all', 'rpp_housing', 'dti43', 'mtg_late90', 'mtg_late30']);
// "losing population" means the change, not the size
const CHANGE_OF = { hv: 'hv_yoy', pop: 'pop_growth', rent: 'rent_yoy', income: 'income_growth', jobs: 'job_growth', avg_pay: 'pay_growth', inv: 'inv_yoy', sales: 'sales_yoy',
  units: 'units_growth', sfr: 'sfr_yoy', condo: 'condo_yoy', lp: 'lp_yoy', sale_price: 'sale_price_yoy', dom: 'dom_yoy', newl: 'newl_yoy', sfr_inv: 'sfr_inv_yoy' };
const ORDER = {}; GROUPS.forEach(([, ks]) => ks.forEach(k => { if (!(k in ORDER)) ORDER[k] = Object.keys(ORDER).length; }));

// ----- places in the question -----
let PL = null, CITY = null;
function placeDict() {
  if (PL) return PL;
  PL = new Map();
  const add = (name, c) => { const n = norm(name); if (!n) return; if (!PL.has(n)) PL.set(n, []); if (!PL.get(n).some(x => x.level === c.level && x.id === c.id)) PL.get(n).push(c); };
  for (const [id, p] of Object.entries(D.state)) add(p.n, { level: 'state', id, pop: p.v.pop || 0, st: [p.s] });
  for (const [id, p] of Object.entries(D.metro)) {
    const i = p.n.lastIndexOf(', '), cities = i > 0 ? p.n.slice(0, i) : p.n, st = i > 0 ? p.n.slice(i + 2).split('-') : [p.s];
    const c = { level: 'metro', id, pop: p.v.pop || 0, st };
    add(cities, c);
    cities.split(/[-/]/).forEach(x => { add(x, c); if (/ city$/i.test(x) && !/^(salt lake|kansas|oklahoma|new york|jersey|carson|panama|atlantic|ocean|bay|rapid|iowa|sioux|lake havasu|johnson|jefferson|michigan|cedar|dodge|garden|junction|rio grande|silver|union|traverse|elizabeth)\b/i.test(x)) add(x.replace(/ city$/i, ''), c); });
  }
  for (const [id, p] of Object.entries(D.county)) add(p.n, { level: 'county', id, pop: p.v.pop || 0, st: [p.s] });
  return PL;
}
async function cityDict() {
  if (CITY) return CITY;
  await loadZipIndex();
  CITY = new Map();
  for (const x of index) if (x.level === 'zip') {
    const s = x.label.split(' · ')[1] || '', i = s.lastIndexOf(', ');
    if (i <= 0) continue;
    const n = norm(s.slice(0, i));
    if (!CITY.has(n)) CITY.set(n, []);
    CITY.get(n).push({ zip: x.id, st: x.st });
  }
  return CITY;
}
const STATES = () => Object.entries(D.state).map(([id, p]) => ({ id, n: norm(p.n), s: p.s }));
const stateByAbbr = a => STATES().find(x => x.s === a.toUpperCase());
// Every word of the question, with the original spelling kept (capitals tell a city from an ordinary word).
function tokens(q) {
  const out = [];
  String(q).replace(/[’‘]/g, "'").replace(/[A-Za-z0-9][A-Za-z0-9.'*%]*|,|\$/g, o => { out.push({ o, w: norm(o) }); return o; });
  return out;
}
function vocab() { // every everyday word the data points use (a single capital-less word like "mobile" stays a word)
  if (vocab.v) return vocab.v;
  const v = new Set(QWORDS);
  for (const k in M) { (M[k].l + ' ' + (INTENT[k] || '')).toLowerCase().split(/[^a-z]+/).forEach(w => w && v.add(w)); }
  ('safe safest school schools cheap jobs job people weather walkable fast quick sell selling invest investor investors cash flow yield return returns bubble rates rate fed new west east north south central city springs beach park lake island valley falls hill hills grove ' +
   'winter summer spring fall autumn january february march april may june july august september october november december weekend family families kids retire retired retirement ' +
   'golf sun sunny snow rain water ocean mountain mountains country rural suburb suburbs suburban urban downtown college students student young single couple dog dogs ' +
   'remote work working commute job hunting first buyer buyers seller sellers starter condo condos apartment apartments land lot farm ranch view views coast coastal').split(' ').forEach(w => v.add(w));
  Object.values(LEVEL_WORDS).flat().forEach(w => w.split(' ').forEach(x => v.add(x)));
  return vocab.v = v;
}
async function findPlaces(toks) {
  const dict = placeDict(), V = vocab(), out = [];
  const used = new Set();
  const cities = /[A-Z]/.test(toks.map(t => t.o).join('')) || toks.some(t => t.w.length > 3) ? await cityDict() : new Map();
  for (let i = 0; i < toks.length; i++) {
    if (used.has(i) || !toks[i].w || toks[i].o === ',' || toks[i].o === '$') continue;
    // ZIP code
    if (/^\d{5}$/.test(toks[i].o) && toks[i - 1]?.o !== '$' && !/^k$/i.test(toks[i + 1]?.o || '')) {
      await loadZipIndex();
      const z = index.find(x => x.level === 'zip' && x.id === toks[i].o);
      if (z) { out.push({ i, j: i + 1, text: toks[i].o, cands: [{ level: 'zip', id: z.id, st: [z.st], pop: 0 }] }); used.add(i); }
      continue;
    }
    if (/^\d/.test(toks[i].w)) continue;
    // the whole country
    const two = toks.slice(i, i + 2).map(t => t.w).join(' ');
    if (two === 'united states' || toks[i].o === 'US' || toks[i].o === 'U.S.' || toks[i].o === 'U.S' || /^(usa|america|nationwide|nationally|national)$/.test(toks[i].w) || (two === 'the country')) {
      const n = two === 'united states' || two === 'the country' ? 2 : 1;
      out.push({ i, j: i + n, text: 'United States', us: true, cands: [{ level: 'us', id: 'US', pop: 1e9, st: [] }] });
      for (let k = i; k < i + n; k++) used.add(k);
      continue;
    }
    let hit = null;
    for (let n = Math.min(6, toks.length - i); n >= 1 && !hit; n--) {
      const seg = toks.slice(i, i + n);
      if (seg.some(t => t.o === ',' || t.o === '$')) continue;
      let phrase = seg.map(t => t.w).join(' ');
      if (ALIAS[phrase] && !(phrase === 'la' && toks[i - 1]?.o === ',')) phrase = ALIAS[phrase];
      if (phrase === 'new york city') phrase = 'new york';
      const single = n === 1, cap = /^[A-Z]/.test(seg[0].o);
      // an ordinary word on its own ("rent", "mobile home") counts only when written with a capital
      if (single && (V.has(phrase) || phrase.length < 3) && !(cap && !QWORDS.has(phrase)) && !ALIAS[seg[0].w]) continue;
      let cands = (dict.get(phrase) || []).slice();
      if (!cands.length && cities.has(phrase) && (!single || cap || !V.has(phrase))) {
        const zs = cities.get(phrase);
        const byState = {};
        zs.forEach(z => (byState[z.st] ||= []).push(z.zip));
        cands = Object.entries(byState).map(([st, zips]) => ({ level: 'city', id: phrase + '|' + st, name: seg.map(t => t.o).join(' ').replace(/\b\w/g, c => c.toUpperCase()), st: [st], zips, pop: zips.length }));
      }
      if (cands.length) hit = { i, j: i + n, text: seg.map(t => t.o).join(' '), cands };
    }
    if (!hit) continue;
    // a state right after the name picks between same-named places ("Portland, ME", "Springfield Illinois")
    let k = hit.j; if (toks[k]?.o === ',') k++;
    const t1 = toks[k], t2 = toks[k + 1];
    let st = null, stLen = 0;
    if (t1) {
      const two2 = t2 ? t1.w + ' ' + t2.w : '';
      const full = STATES().find(x => x.n === two2) || null;
      if (full) { st = full.s; stLen = 2; }
      else { const one = STATES().find(x => x.n === t1.w); if (one) { st = one.s; stLen = 1; } else if (/^[A-Za-z]{2}$/.test(t1.o) && (t1.o === t1.o.toUpperCase() || toks[k - 1]?.o === ',') && stateByAbbr(t1.o)) { st = t1.o.toUpperCase(); stLen = 1; } }
    }
    if (st && hit.cands.some(c => c.st.includes(st)) && !(hit.cands.length === 1 && hit.cands[0].level === 'state')) {
      hit.cands = hit.cands.filter(c => c.st.includes(st)); hit.j = k + stLen;
    }
    // "New York state" / "Washington state"
    if (toks[hit.j]?.w === 'state' && hit.cands.some(c => c.level === 'state')) { hit.cands = hit.cands.filter(c => c.level === 'state'); hit.j++; }
    if (toks[hit.j]?.w === 'county' || toks[hit.j]?.w === 'parish') { const cc = dict.get(norm(hit.text + ' ' + toks[hit.j].w)); if (cc) { hit.cands = cc.slice(); hit.j++; } }
    for (let x = hit.i; x < hit.j; x++) used.add(x);
    out.push(hit);
    i = hit.j - 1;
  }
  // a state written as its two capital letters ("in TX")
  for (let i = 0; i < toks.length; i++) {
    if (used.has(i)) continue;
    const t = toks[i];
    if (/^[A-Z]{2}$/.test(t.o) && t.o !== 'US' && stateByAbbr(t.o)) {
      const s = stateByAbbr(t.o);
      out.push({ i, j: i + 1, text: t.o, cands: [{ level: 'state', id: s.id, st: [s.s], pop: D.state[s.id].v.pop || 0 }] }); used.add(i);
    }
  }
  out.sort((a, b) => a.i - b.i);
  return { places: out, used };
}
// Pick one place from a mention: the biggest of its kind, a state when the question uses it as an area to look inside.
function choose(m, role) {
  const c = m.cands;
  if (role === 'container') { const s = c.find(x => x.level === 'state'); if (s) return s; }
  const order = { metro: 0, state: 1, county: 2, city: 3, zip: 4, us: 5 };
  return c.slice().sort((a, b) => (order[a.level] - order[b.level]) || (b.pop - a.pop))[0];
}
const others = (m, picked) => m.cands.filter(c => c !== picked && c.level !== 'city').slice(0, 2);

// ----- numbers -----
function moneyAll(q) {
  const out = [];
  const re = /(\$\s*)?(\d[\d,]*(?:\.\d+)?)\s*(k|thousand|m|mil|million)?\b/gi;
  let m;
  while ((m = re.exec(q))) {
    const [all, dollar, num, unit] = m;
    if (!dollar && !unit) { if (/^\d{5}$/.test(num) || +num.replace(/,/g, '') < 1000) continue; }
    let v = +num.replace(/,/g, '');
    if (/^k|thousand/i.test(unit || '')) v *= 1e3; else if (/^m/i.test(unit || '')) v *= 1e6;
    if (!dollar && !unit && v < 10000) continue;
    const before = q.slice(Math.max(0, m.index - 28), m.index).toLowerCase(), after = q.slice(m.index + all.length, m.index + all.length + 30).toLowerCase();
    let role = null;
    if (/\b(under|below|less than|up to|max|maximum|cheaper than|at most|no more than|within)\s*$/.test(before)) role = 'max';
    else if (/\b(over|above|more than|at least|min|minimum|from)\s*$/.test(before)) role = 'min';
    if (/^\s*(down|down payment|deposit|saved|in savings)\b/.test(after)) role = 'down';
    else if (/^\s*(a year|per year|\/yr|\/year|yearly|annual|salary|income|household)/.test(after) || /\b(income|salary|make|making|earn|earning|earns|makes|paid)\b[^$\d]*$/.test(before)) role = role === 'max' || role === 'min' ? role : 'income';
    else if (/^\s*(home|house|homes|houses|condo|place|budget)\b/.test(after) && !role) role = 'max';
    out.push({ v, role, i: m.index });
  }
  return out;
}

// ----- the data point a question is about -----
function findMetric(words, nq) {
  let best = null, bs = 0;
  for (const k in M) {
    if (k === 'afford') continue;
    const lab = M[k].l.toLowerCase().split(/[^a-z0-9%*]+/).filter(Boolean), it = (INTENT[k] || '').split(' ').filter(Boolean), main = it[0];
    let s = 0;
    for (const w of words) {
      const h = Math.max(wordHit(w, lab, w.length > 4) * 10, wordHit(w, it, w.length > 4) * 8);
      if (h >= 16) s += h + (w === main ? 10 : 0);
    }
    const full = M[k].l.toLowerCase().replace(/\s*\(.*?\)\s*/g, ' ').trim();
    if (full.length > 3 && nq.includes(norm(full))) s += 40;
    if (s > bs || (s === bs && s && ORDER[k] < ORDER[best])) { bs = s; best = k; }
  }
  return bs >= 24 ? best : null;
}

// ----- helpers for answers -----
const lv = (level, n) => NAME[level][n === 1 ? 0 : 1];
const nm = (level, id) => level === 'us' ? 'the United States' : level === 'city' ? id : placeName(level, D[level][id]);
const val = (level, id, k) => { const p = D[level] && D[level][id]; return p && p.v[k] != null ? p.v[k] : null; };
const usv = k => val('us', 'US', k);
// ★ Premium data points, for visitors (not signed in as a member): their numbers show as 🔒, and a question that
// is about one gets a short "this is Premium" answer instead (see answer()). Members see everything.
const locked = k => !!(k && M[k] && typeof isLocked === 'function' && isLocked(k));
const fv = (k, v) => locked(k) ? '🔒' : v == null ? '—' : fmtV(k, v);
const plBtn = (level, id, k, label) => `<button type="button" class="ask-pl" data-l="${level}" data-i="${esc(id)}"${k ? ` data-k="${k}"` : ''}>${esc(label || nm(level, id))}</button>`;
const src = k => { try { return sourceText(k); } catch (e) { return ''; } };
function rankOf(level, k, id) {
  const all = Object.values(D[level]).map(p => p.v[k]).filter(v => v != null), v = val(level, id, k);
  if (v == null || all.length < 3) return '';
  const higher = all.filter(x => x > v).length;
  const r = higher + 1, n = all.length;
  return r <= n / 2 ? `#${r} highest of ${n.toLocaleString()} ${lv(level, 2)}` : `#${n - r + 1} lowest of ${n.toLocaleString()} ${lv(level, 2)}`;
}
function center(level, id) {
  if (level === 'zip') {
    const p = D.zip[id], f = p && (zipFeats[p.s] || []).find(x => x.id === id);
    if (!f) return null;
    let a = 90, b = -90, c = 180, d = -180;
    const walk = x => { if (typeof x[0] === 'number') { b = Math.max(b, x[1]); a = Math.min(a, x[1]); d = Math.max(d, x[0]); c = Math.min(c, x[0]); } else x.forEach(walk); };
    walk(f.geometry.coordinates);
    return [(a + b) / 2, (c + d) / 2];
  }
  let bd = null;
  shapesOf(level, id).forEach(l => { bd = bd ? bd.extend(l.getBounds()) : l.getBounds(); });
  return bd ? [bd.getCenter().lat, bd.getCenter().lng] : null;
}
const miles = ([a, b], [c, d]) => { const r = Math.PI / 180, x = Math.sin((c - a) * r / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin((d - b) * r / 2) ** 2; return 7918 * Math.asin(Math.sqrt(x)); };
async function loadZipsFor(container) { // ZIP files for the states an area covers
  const sts = container.level === 'state' ? [D.state[container.id].s] : container.level === 'county' ? [D.county[container.id].s] : container.level === 'zip' ? container.st : container.level === 'metro' ? (container.st || [D.metro[container.id].s]) : [];
  await Promise.all(sts.map(s => loadZipState(s)));
  return sts;
}
function inside(level, p, id, c) { // is place p (of level) inside area c?
  if (!c) return true;
  if (c.level === 'state') { const ab = D.state[c.id].s; return level === 'metro' ? (p.n.slice(p.n.lastIndexOf(', ') + 2).split('-').includes(ab)) : p.s === ab; }
  if (c.level === 'metro') { if (level === 'county') return p.m === c.id; if (level === 'zip') { const k = dataId('county', p.k); return D.county[k] && D.county[k].m === c.id; } return false; }
  if (c.level === 'county') return level === 'zip' && dataId('county', p.k) === c.id;
  return true;
}
const MINPOP = { county: 10000 };

// The core of most answers: places ranked by a data point, with filters.
async function ranked({ k, dir, level, container, near, radius, minHv, maxHv, maxNeed, small, n = 10, sortBy }) {
  if (level === 'zip') { if (container) await loadZipsFor(container); else if (near) await loadZipsFor(near); }
  const nc = near ? center(near.level, near.id) : null;
  let rows = Object.entries(D[level] || {}).map(([id, p]) => ({ id, p, v: p.v[k] }))
    .filter(r => r.v != null && inside(level, r.p, r.id, container));
  if (level === 'county' && !small) rows = rows.filter(r => !r.p.v.pop || r.p.v.pop >= MINPOP.county);
  if (level === 'zip') rows = rows.filter(r => r.p.v.hv != null);
  if (maxHv) rows = rows.filter(r => r.p.v.hv != null && r.p.v.hv <= maxHv);
  if (minHv) rows = rows.filter(r => r.p.v.hv != null && r.p.v.hv >= minHv);
  if (maxNeed) rows = rows.filter(r => r.p.v.salary_needed != null && r.p.v.salary_needed <= maxNeed);
  if (nc) rows = rows.filter(r => { const c = center(level, r.id); return c && miles(nc, c) <= radius; });
  const total = rows.length;
  if (sortBy) rows.sort(sortBy); else rows.sort((a, b) => dir === 'low' ? a.v - b.v : b.v - a.v);
  return { rows: rows.slice(0, n), total };
}
function table(level, rows, cols, k) {
  return `<table class="ask-t"><thead><tr><th>#</th><th>${level === 'zip' ? 'ZIP code' : 'Place'}</th>${cols.map(c => `<th>${esc(shortLabel(c))}</th>`).join('')}</tr></thead><tbody>` +
    rows.map((r, i) => `<tr><td>${i + 1}</td><td>${plBtn(level, r.id, k)}</td>${cols.map(c => `<td>${fv(c, r.p.v[c])}</td>`).join('')}</tr>`).join('') + '</tbody></table>';
}
const SHORT = { hv: 'Home value', hv_yoy: '1-yr change', salary_needed: 'Income needed', rent: 'Rent', gross_yield: 'Yield', cap_rate: 'Cap rate', overvalued: 'vs fair value', dom: 'Days to sell', school_score: 'Schools', mtg_pct_income: 'Mortgage % of income', pop: 'Population', price_rent: 'Price/rent', market_heat: 'Heat' };
const shortLabel = k => SHORT[k] || M[k].l.replace(/\s*\(.*?\)\s*/g, ' ').trim();
const mapBtn = (k, level) => k && M[k] ? `<button type="button" class="ask-act" data-map="${k}" data-lv="${level}">Show ${esc(M[k].l.replace(/\s*\(.*?\)\s*/g, ' ').trim().toLowerCase())} on the map</button>` : '';
const usBtn = (k, label) => `<button type="button" class="ask-act" data-us="${k}">${esc(label || 'See the chart')}</button>`;
function filterNote(o) {
  const b = [];
  if (o.container) b.push(`in ${nm(o.container.level, o.container.id)}`);
  if (o.near) b.push(`within ${o.radius} miles of ${nm(o.near.level, o.near.id)}`);
  if (o.maxHv) b.push(`home value under ${fmt(o.maxHv, 'usd')}`);
  if (o.minHv) b.push(`home value over ${fmt(o.minHv, 'usd')}`);
  if (o.level === 'county' && !o.small) b.push('counties with 10,000+ people');
  return b.length ? ' (' + b.join(', ') + ')' : '';
}
const verdict = {
  overvalued: v => v > 25 ? 'well above its fair value: it looks <b>overvalued</b>' : v > 10 ? 'somewhat <b>above</b> its fair value' : v >= -10 ? '<b>close to</b> its fair value' : v >= -25 ? 'somewhat <b>below</b> its fair value' : 'well below its fair value: it looks <b>undervalued</b>',
  heat: v => v >= 70 ? "a <b>strong seller's market</b>" : v >= 55 ? "a <b>seller's market</b>" : v > 44 ? 'a <b>balanced market</b>' : v > 28 ? "a <b>buyer's market</b>" : "a <b>strong buyer's market</b>",
};

// ----- reading the question -----
async function understand(q) {
  const toks = tokens(q), nq = norm(q);
  const { places, used } = await findPlaces(toks);
  const money = moneyAll(q);
  // level asked for ("metros", "counties", "ZIP codes")
  let level = null;
  for (const [l, ws] of Object.entries(LEVEL_WORDS)) for (const w of ws) {
    const re = new RegExp(`\\b${w}\\b`);
    if (re.test(nq) && !places.some(m => norm(m.text).includes(w))) { level = l; break; }
  }
  if (level) { const L = level; if (/\bcity\b|\bcities\b|\btowns\b/.test(nq) && L === 'metro') level = 'metro'; }
  // the radius for "near"
  const rm = nq.match(/\b(\d{1,3})\s*(mi|mile|miles)\b/);
  // roles of the places: "in Texas" = look inside, "near Austin" = around
  for (const m of places) {
    const prev = toks.slice(Math.max(0, m.i - 3), m.i).map(t => t.w).join(' ');
    m.role = /(near|around|close to|outside|outside of|by|from|of)\s*$/.test(prev) && /(near|around|close to|outside|within \d+ \w+ of|\d+ miles of|miles of)\s*$/.test(prev) ? 'near'
      : /(in|within|inside|across|throughout)\s*(the\s*)?(state of\s*)?$/.test(prev) ? 'in' : 'named';
  }
  const LW = new Set(Object.values(LEVEL_WORDS).flat().flatMap(w => w.split(' ')));
  const words = toks.filter((t, i) => !used.has(i) && /^[a-z]/.test(t.w) && t.w.length > 1).map(t => t.w)
    .filter(w => (!QWORDS.has(w) || KEEP.has(w)) && !LW.has(w)).map(w => ({ cheapest: 'cheap', priciest: 'expensive', safest: 'safe', warmest: 'warm', coldest: 'cold', hottest: 'hot', richest: 'rich', oldest: 'old', youngest: 'young', walkable: 'walk', quietest: 'noise', quiet: 'noise', loudest: 'noise', cleanest: 'air' }[w] || w));
  let metric = findMetric(words.filter(w => !['price', 'prices', 'cost', 'home', 'cheap', 'expensive', 'afford', 'affordable', 'fastest', 'slowest'].includes(w)), nq)
    || findMetric(words, nq) || metricFromSearch(words);
  // everyday phrasings the words alone get wrong
  if (/\bhow old\b.*\b(homes?|houses?|housing)\b|\b(age of|older|old) (the )?(homes|houses|housing)\b|\byear built\b/.test(nq)) metric = 'year_built';
  else if (/\b(job market|labor market|economy|employment)\b/.test(nq) && (!metric || ['jobs', 'market_heat'].includes(metric))) metric = 'job_growth';
  else if (/\b(famil(y|ies)|kids|children)\b/.test(nq) && !/\bsingle.?family\b/.test(nq) && (!metric || /^(sfr|family_hh)/.test(metric))) metric = 'school_score';
  else if (/\breal (fed|interest rate|rate)/.test(nq) && M.real_fed) metric = 'real_fed';
  else if ((/\b(earn|earns|earning|earnings|salary|salaries|wages?|paycheck|incomes?)\b/.test(nq) || /\b(people|they|households?|families|folks|residents|locals) (make|makes|get paid)\b/.test(nq))
    && (!metric || !/income|pay|wage/.test(metric))) metric = 'income';
  // "2 bedroom", "three-bedroom", "studio": HUD's rent for that size (the Census survey's for 3 and 4 bedrooms when asked)
  const bm = nq.match(/\b(studio|efficiency|0|1|2|3|4|one|two|three|four)\s*(bed|beds|bedroom|bedrooms|br|bd|bdr)?\b/);
  if (bm && (bm[2] || /^(studio|efficiency)$/.test(bm[1])) && (!metric || /^(rent|fmr_|rent_3br|rent_4br|rent_census)/.test(metric))) {
    const nb = { studio: 0, efficiency: 0, one: 1, two: 2, three: 3, four: 4 }[bm[1]] ?? +bm[1];
    metric = /\b(census|survey|acs)\b/.test(nq) && nb >= 3 ? `rent_${nb}br` : `fmr_${nb}br`;
  }
  return { q, nq, toks, places, money, level, radius: rm ? Math.min(250, +rm[1]) : null, words, metric };
}

// ----- answering -----
// Visitors asking about ★ Premium data get a short "this is Premium" answer; free questions are answered as usual.
async function answer(q) {
  const a = await answerAll(q);
  return a && a.k && locked(a.k) ? premiumAnswer(a.k) : a;
}
function premiumAnswer(k) {
  return { k, locked: true, html: `<p>🔒 <b>${esc(M[k].l)}</b> is <b>★ Premium</b> data, so this answer is for Premium members.</p>` +
    `<p>Premium unlocks 100+ government data points (income, jobs, schools, natural hazards, people and more), outlook scores and printable reports: $12 a month or $120 a year (2 months free).</p>` +
    `<div class="ask-acts"><button type="button" class="ask-act" data-signin="">Sign up / Sign in</button><a class="ask-act" href="/premium/">See what's in Premium</a></div>` +
    `<p class="ask-note">Questions about home values, rents, the market and mortgage rates stay free. For example:</p>` + chips(['Tell me about Austin', 'Is Boise overvalued?', 'Cheapest metros in Texas', 'How much is rent in Denver?']) };
}
// The data point that best fits the question's words when the rules above find none ("how much do people earn")
function metricFromSearch(words) {
  if (typeof dpScore !== 'function' || !words.length) return null;
  const text = words.join(' ');
  let best = null, bs = 0;
  for (const k in M) { if (k === 'afford') continue; const s = dpScore(k, text, ''); if (s > bs) { bs = s; best = k; } }
  return bs >= 45 ? best : null;
}
async function answerAll(q) {
  // "average / median / typical home price" is the typical home value, not the "Average mortgage rate"
  q = q.replace(/\b(average|median|typical|mean)\s+(?=(home|homes|house|houses|housing|price|prices|value|values|rent|rents|cost|sale|listing)\b)/gi, '');
  const u = await understand(q);
  const { nq, places, money } = u;
  let { metric } = u;
  const has = re => re.test(nq);
  const income = (money.find(m => m.role === 'income') || {}).v;
  const maxHv = (money.find(m => m.role === 'max') || {}).v, minHv = (money.find(m => m.role === 'min') || {}).v;
  const loneMoney = money.length === 1 && !money[0].role ? money[0].v : null;
  const named = places.filter(m => m.role === 'named' && !m.us), within = places.filter(m => m.role === 'in' && !m.us), nearM = places.find(m => m.role === 'near');
  const usAsked = places.some(m => m.us);
  const topN = (nq.match(/\btop (\d{1,2})\b/) || [])[1];
  const n = topN ? Math.min(25, +topN) : 10;
  const small = has(/\b(small|rural|tiny)\b/);

  // 0. empty, thanks, hello
  if (!nq) return help();
  if (/^(hi|hello|hey|thanks|thank you|thx|ok|okay)\b/.test(nq) && nq.split(' ').length < 4) return { html: '<p>Hi! Ask me anything about home prices, rents, affordability, markets or neighborhoods. A few ideas:</p>' + chips(EXAMPLES.slice(0, 6)) };
  // things the atlas does not have: say so honestly
  if (has(/\b(crime|crimes|criminal|murder|theft|police|violent)\b/)) return { html: `<p>I don't have crime data yet, so I can't rank places by safety from crime. What I can show is <b>natural hazard risk</b> (floods, wildfires, hurricanes and more, from FEMA).</p>` + chips(['Lowest natural hazard risk counties in ' + (within[0] ? within[0].text : 'Texas'), 'Lowest flood risk counties in Florida']) };
  if (has(/\b(hoa|hoas|zestimate of my|my house worth|my home worth|value of my)\b/)) return { html: `<p>I don't have values for single homes. I can tell you the typical home value for a ZIP code, though. Try typing your ZIP code, e.g. “Tell me about 78701”.</p>` };

  // 1. explain a term
  if (has(/\b(mean|means|meaning|define|definition|explain|stand for)\b/) || (has(/^(what|whats) (is|are|s)? ?(a|an) /) && !places.length) || (has(/^(what|whats) (is|are)? ?/) && metric && !places.length && !M[metric].national && !has(/\b(the|today|now|current|currently|average)\b/))) {
    const k = metric || (has(/r ?star|neutral rate/) ? 'rstar_gap' : null);
    if (k) return { html: `<p><b>${esc(M[k].l)}</b></p><p>${esc(M[k].i)}</p><div class="ask-acts">${M[k].national ? usBtn(k) : mapBtn(k, levelHas(k, 'metro') ? 'metro' : 'county')}</div>`, k };
    if (has(/fair market rent|fmr|section 8|voucher/)) return { html: `<p><b>HUD Fair Market Rent</b></p><p>${esc(HUD_I)}</p><div class="ask-acts">${mapBtn('fmr_2br', 'county')}</div>` };
  }

  // 2. rates and the economy (nationwide numbers)
  const ratesQ = has(/\b(mortgage rates?|interest rates?|fed|federal reserve|treasury|treasuries|yield curve|inflation|recession|r ?star|neutral rate|economy|bond|bonds|rates)\b/) && !named.some(m => m.cands[0].level !== 'us') && !within.length && !has(/\b(average mortgage rate in|denial|loans?)\b/);
  if ((metric && M[metric].national && !named.length && !within.length) || ratesQ) return rates(u);
  // "is now a good time to buy?" with no place: the whole country right now
  if (!places.length && has(/\b(good|right|best|bad|smart) time to (buy|sell)\b|\btime to buy\b|\bshould i (buy|wait)\b|\bbuy now\b|\bwait to buy\b/)) return timeToBuy(u);

  // 3. compare places
  const pickList = named.concat(places.filter(m => m.role === 'near' && has(/\b(vs|versus|compare|or)\b/)));
  if (pickList.length >= 2 || (has(/\b(compare|vs|versus)\b/) && pickList.length >= 2)) return compare(pickList.slice(0, 4).map(m => ({ m, c: choose(m, 'named') })), metric, u);

  // 4. can I afford
  if (has(/\b(afford|affordable for me|qualify|budget|on my salary|on a salary|with my income|on \$)\b/) || (income && !has(/\b(income of households|buyer income)\b/))) {
    const inc = income || (has(/\bafford\b/) ? loneMoney : null);
    const one = named[0] || within.find(m => choose(m).level !== 'state' && !has(/\bwhere\b/));
    if (one) return affordPlace(choose(one), inc, u);
    if (!inc) return { html: `<p>Tell me your yearly household income and I'll list the places where a typical home fits it. For example: <i>Where can I afford a home on $90K?</i></p><div class="ask-acts"><button type="button" class="ask-act" data-aff="">Open the step-by-step affordability tool</button></div>` + chips(['Where can I afford a home on $90K?', 'Where can I afford a home on $150K in Florida?']) };
    return affordList(inc, u, { container: within[0] && choose(within[0], 'container'), near: nearM && choose(nearM), n, small, maxHv, minHv });
  }

  // 5. buy or rent
  if (has(/\b(buy|buying|own|owning|purchase)\b.{0,25}\b(rent|renting|lease)\b|\b(rent|renting)\b.{0,25}\b(buy|buying|own|owning)\b/)) {
    const one = named[0] || within[0];
    if (one) return buyRent(choose(one), u);
    metric = 'buy_vs_rent';
  }

  // 6. one place, asked about its value or market
  const one = named.length === 1 ? named[0] : (!named.length && within.length === 1 && !has(/\b(where|which|cheapest|most|least|highest|lowest|best|worst|top|fastest|slowest|list|rank|good|great|safest)\b/) && !u.level) ? within[0] : null;
  if (one) {
    const c = choose(one, 'named');
    if (c.level === 'city') return cityAnswer(c, metric, u);
    if (c.level === 'zip' && !D.zip[c.id]) await loadZipState(c.st[0]);
    if (has(/\b(overvalued|undervalued|over valued|under valued|overpriced|underpriced|bubble|fair value|good deal|bargain|worth it)\b/)) return valuePlace(c, one, u);
    if (has(/\b(buyer'?s|buyers|seller'?s|sellers)\s*market\b|\bhot market\b|\bcompetitive\b|\bsell(ing)? (fast|quick)/)) return marketPlace(c, one, u);
    if (metric && !has(/\btell me about|overview|how is|hows|how s\b/)) return placeMetric(c, metric, one, u);
    return about(c, one, u);
  }

  // 7. lists ("where", "which", "cheapest", "best", ...)
  const kind = has(/\b(overvalued|undervalued|overpriced|underpriced|bubble|bargain|good deals?)\b/) ? 'value'
    : has(/\b(invest|investor|investors|investment|investing|rental property|rental properties|cash ?flow|cap rate|yield|landlord|roi|return)\b/) ? 'invest'
    : has(/\b(buyer'?s|buyers|seller'?s|sellers)\s*market|\bhot(test)? markets?\b|\bcompetitive\b|\bsell(ing|s)? (the )?(fast|fastest|quick|quickest)|fastest selling|days on market|bidding/) ? 'market' : null;
  if (kind === 'value') metric = has(/rent/) ? 'rent_overvalued' : 'overvalued';
  if (kind === 'invest') metric = has(/cash ?flow|cap rate|\bnet\b/) ? 'cap_rate' : has(/price.to.rent|price rent/) ? 'price_rent' : 'gross_yield';
  if (kind === 'market' && !(metric && ['dom', 'days_to_pending', 'cut', 'sale_to_list', 'pct_above_list', 'inv'].includes(metric))) metric = has(/\bsell|days|fast|quick/) ? 'dom' : 'market_heat';
  if (!metric && has(/\b(cheap|cheapest|expensive|priciest|pricey|least expensive)\b/)) metric = 'hv';
  if (has(/\baffordable\b/) && (!metric || ['hv', 'rent_pct_income', 'salary_needed', 'hv_income', 'mtg_pct_income', 'mtg_pmt'].includes(metric))) metric = has(/\brents?\b|\brental\b/) ? 'rent_pct_income' : 'mtg_pct_income';
  if (has(/\b(moving|move|moves|leaving|relocating|relocate|migrat\w*)\b/) && !has(/\b(moving|move) (in|out)\b|\b(arriving|newcomers)\b|\bhow many\b/) && (!metric || ['mig_in', 'mig_out', 'density', 'pop', 'mig_net'].includes(metric))) metric = has(/\b(per person|per capita|share|percent|%)\b/) ? 'mig_net_pct' : 'mig_net';
  if (!metric && has(/\b(safe|safest|safety)\b/)) metric = 'risk';
  if (!metric && has(/\b(moving|move|relocating|migrat\w*)\b/)) metric = 'mig_net';
  if (!metric && has(/\b(rising|growing|appreciat\w*|falling|dropping|declining|going up|going down)\b/)) metric = 'hv_yoy';
  if (metric && has(CHANGE) && CHANGE_OF[metric] && !has(/\b(change|yoy)\b/)) metric = CHANGE_OF[metric];
  if (!metric && (maxHv || minHv)) metric = 'hv'; // "where can I buy a house under $200K?"
  if (!metric) return fallback(u);
  // "what is the home value in gold?" with no place and no list words: the US figure
  if (!places.length && !u.level && !maxHv && !minHv && has(/^(what|whats|how much|how many|hows|how is)\b/) && !has(/\b(where|which|top|most|least|highest|lowest|cheapest|priciest|best|worst|rank|list)\b/) && levelHas(metric, 'us'))
    return placeMetric({ level: 'us', id: 'US' }, metric, { text: 'the US', cands: [] }, u);

  let dir;
  if (kind === 'value') dir = has(/\b(undervalued|underpriced|bargain|good deals?)\b/) ? 'low' : 'high';
  else if (kind === 'market' && metric === 'market_heat') dir = has(/buyer/) ? 'low' : 'high';
  else if (['dom', 'days_to_pending'].includes(metric) && has(/\b(fast|fastest|quick|quickest|quickly)\b/)) dir = 'low';
  else if (['dom', 'days_to_pending'].includes(metric) && has(/\b(slow|slowest)\b/)) dir = 'high';
  else if (['mtg_pct_income', 'rent_pct_income'].includes(metric) && has(/\baffordable\b/)) dir = has(/\bleast\b/) ? 'high' : 'low';
  else if (has(BEST)) dir = LOW_GOOD.has(metric) ? 'low' : 'high';
  else if (has(WORST)) dir = LOW_GOOD.has(metric) ? 'high' : 'low';
  else if (metric === 'risk' || /_risk$/.test(metric)) dir = has(/\b(high|highest|most|riskiest)\b/) ? 'high' : 'low';
  else if (has(LOW)) dir = 'low';
  else dir = 'high';
  if (M[metric].national) return rates(u);
  return list(metric, dir, u, { container: within[0] && choose(within[0], 'container'), near: nearM && choose(nearM), n, small, maxHv, minHv, kind });
}

// ----- answer types -----
const EXAMPLES = ['Tell me about Austin', 'Compare Denver vs Salt Lake City', 'Where can I afford a home on $90K?', 'Cheapest metros in Texas', 'Where are prices rising fastest?', 'Is Boise overvalued?',
  'Should I buy or rent in Seattle?', 'Highest rental yield in Florida under $300K', "Is it a buyer's market in Dallas?", 'Best schools near Austin', 'Where are people moving to?', "What's the mortgage rate?", 'What is cap rate?'];
const chips = list => `<div class="ask-chips">${list.map(x => `<button type="button" class="ask-chip" data-q="${esc(x)}">${esc(x)}</button>`).join('')}</div>`;
function help() {
  const visitor = typeof PREM !== 'undefined' && PREM.keys.size && !PREM.on;
  return { html: `<p>Ask a question about US housing in plain English. I answer from this map's data (Zillow, Realtor.com, Census, HUD, FEMA, the Fed and more). Try one of these:</p>` + chips(EXAMPLES) +
    (visitor ? `<p class="ask-note" style="margin-top:8px">Questions about home values, rents, the market and mortgage rates are free. Answers that use ★ Premium data (income, jobs, schools, natural hazards, people…) are for members: <button type="button" class="ask-link" data-signin="">Sign up / Sign in</button></p>` : '') };
}
// "Is now a good time to buy?": the country's numbers that bear on it, then the overview
function timeToBuy(u) {
  const N = nationalNow || {}, U = k => usv(k);
  const bits = [];
  if (N.mtg_rate != null) bits.push(`the 30-year mortgage rate is <b>${fmt(N.mtg_rate, 'pct2')}</b>`);
  if (U('hv_yoy') != null) bits.push(`home prices are ${U('hv_yoy') >= 0 ? 'up' : 'down'} <b>${fmt(Math.abs(U('hv_yoy')), 'pct')}</b> from a year ago`);
  if (U('fc_1y') != null) bits.push(`Zillow expects <b>${signed(U('fc_1y'), 'pct')}</b> over the next 12 months`);
  if (U('overvalued') != null) bits.push(`the typical home is ${verdict.overvalued(U('overvalued'))} (${signed(U('overvalued'), 'pct')})`);
  const o = about({ level: 'us', id: 'US' }, { cands: [], text: 'the US' }, u);
  return { ...o, html: `<p>It depends on the place and your plans, but nationwide right now ${bits.join(', ')}.</p><p class="ask-note">For a local answer, ask about a place: “Is now a good time to buy in Austin?”, “Should I buy or rent in Seattle?” or “Is Boise overvalued?”.</p>` + o.html };
}
function fallback(u) {
  const near = u.places.length ? `<p>I found <b>${esc(u.places.map(m => m.text).join(', '))}</b> but not what you'd like to know about it.</p>` : '';
  return { html: `${near}<p>Sorry, I didn't understand that one. I can answer questions about prices, rents, affordability, the market, investing, schools, natural hazards, people and jobs, and mortgage rates. For example:</p>` + chips(EXAMPLES.slice(0, 8)), miss: true };
}
function about(c, m, u) {
  const { level, id } = c, p = D[level][id];
  if (!p) return fallback(u);
  const v = k => p.v[k];
  const s = [];
  const where = level === 'us' ? 'the US' : nm(level, id);
  if (v('hv') != null) s.push(`The typical home in ${esc(where)} is worth <b>${fv('hv', v('hv'))}</b>${v('hv_yoy') != null ? `, ${v('hv_yoy') >= 0 ? 'up' : 'down'} ${fmt(Math.abs(v('hv_yoy')), 'pct')} from a year ago` : ''}.`);
  if (v('overvalued') != null) s.push(`That is ${verdict.overvalued(v('overvalued'))} (${signed(v('overvalued'), 'pct')}), based on local incomes.`);
  if (v('rent') != null) s.push(`Typical rent is <b>${fv('rent', v('rent'))}</b> a month${v('buy_vs_rent') != null ? `; owning costs ${fmt(Math.abs(v('buy_vs_rent')), 'usd')} ${v('buy_vs_rent') >= 0 ? 'more' : 'less'} a month than renting` : ''}.`);
  if (v('market_heat') != null) s.push(`It is ${verdict.heat(v('market_heat'))}${v('dom') != null ? `: homes take ${fv('dom', v('dom'))} to sell` : ''}.`);
  else if (v('dom') != null) s.push(`Homes take ${fv('dom', v('dom'))} to sell.`);
  const keys = ['hv', 'hv_yoy', 'fc_1y', 'overvalued', 'rent', 'salary_needed', 'income', 'dom', 'school_score', 'risk', 'pop_growth', 'unemployment'].filter(k => M[k] && (v(k) != null || (locked(k) && levelHas(k, level))));
  const rows = keys.slice(0, 10).map(k => `<tr><td>${esc(shortLabel(k))}</td><td><b>${fv(k, v(k))}</b></td><td>${level === 'us' ? '' : fv(k, usv(k))}</td></tr>`).join('');
  const alt = others(m, c);
  return { html: `<p class="ask-h">${plBtn(level, id, null, level === 'us' ? 'United States' : nm(level, id))}</p><p>${s.join(' ') || 'Here are its key numbers.'}</p>` +
    (rows ? `<table class="ask-t ask-kv"><thead><tr><th></th><th>${level === 'us' ? 'US' : 'Here'}</th><th>${level === 'us' ? '' : 'US'}</th></tr></thead><tbody>${rows}</tbody></table>` : '') +
    `<div class="ask-acts"><button type="button" class="ask-act" data-l="${level}" data-i="${esc(id)}">Open on the map, with charts</button></div>` +
    (keys.some(locked) ? `<p class="ask-note">🔒 = ★ Premium. <button type="button" class="ask-link" data-signin="">Sign up / Sign in</button> to see every number.</p>` : '') +
    (alt.length ? `<p class="ask-note">Did you mean ${alt.map(a => plBtn(a.level, a.id)).join(' or ')}?</p>` : ''), place: c };
}
function placeMetric(c, k, m, u) {
  const { level, id } = c;
  if (M[k].national) return rates(u);
  let L = level, I = id;
  if (!levelHas(k, level) && level === 'zip') { const ck = dataId('county', D.zip[id].k); if (levelHas(k, 'county') && D.county[ck]) { L = 'county'; I = ck; } }
  const v = val(L, I, k);
  // not published for a state or metro, but for its counties: list those instead
  if (v == null && (level === 'state' || level === 'metro') && levelHas(k, 'county'))
    return list(k, (LOW_GOOD.has(k) ? !WORST.test(u.nq) : LOW.test(u.nq)) ? 'low' : 'high', { ...u, level: 'county' }, { container: c, n: 10 })
      .then(a => ({ ...a, html: `<p class="ask-note">${esc(M[k].l)} isn't published for ${esc(nm(level, id))} as a whole, so here are its counties.</p>` + a.html }));
  if (v == null) return { html: `<p>I don't have <b>${esc(M[k].l.toLowerCase())}</b> for ${esc(nm(level, id))}.${(() => { const ls = ['state', 'metro', 'county', 'zip'].filter(l => levelHas(k, l)); return ls.length ? ` It is published for ${ls.map(l => lv(l, 2)).join(', ')}.` : ''; })()}</p>` + chips([`Tell me about ${m.text}`]), k };
  const us = level === 'us' ? null : usv(k), rk = L === 'us' ? '' : rankOf(L, k, I);
  const sv = L === 'county' || L === 'metro' || L === 'zip' ? (() => { const st = Object.entries(D.state).find(([, p]) => p.s === D[L][I].s); return st ? [st[1].n, st[1].v[k]] : null; })() : null;
  const cmp = [us != null ? `US: ${fv(k, us)}` : '', sv && sv[1] != null ? `${sv[0]}: ${fv(k, sv[1])}` : '', rk].filter(Boolean).join(' · ');
  const extra = k === 'overvalued' ? `<p>That is ${verdict.overvalued(v)}.</p>` : k === 'market_heat' ? `<p>That is ${verdict.heat(v)}.</p>` : '';
  return { html: `<p>${esc(M[k].l)} in ${plBtn(L, I, k)}${L !== level ? ` (the county of ${esc(nm(level, id))})` : ''}: <b class="ask-big">${fv(k, v)}</b></p>${extra}${cmp ? `<p class="ask-note">${esc(cmp)}</p>` : ''}<p class="ask-note">${esc(M[k].i)}</p><div class="ask-acts">${mapBtn(k, L === 'zip' ? 'county' : L)}</div>`, k };
}
function valuePlace(c, m, u) {
  const { level, id } = c, v = val(level, id, 'overvalued');
  if (v == null) return placeMetric(c, 'overvalued', m, u);
  const hv = val(level, id, 'hv'), fair = val(level, id, 'fair_value'), r = val(level, id, 'rent_overvalued');
  return { html: `<p>${plBtn(level, id, 'overvalued')}: the typical home (${fv('hv', hv)}) is ${verdict.overvalued(v)}${fair != null ? ` of about <b>${fv('fair_value', fair)}</b>` : ''} (${signed(v, 'pct')}).</p>` +
    (r != null ? `<p>Rents are ${signed(r, 'pct')} versus their usual share of local income.</p>` : '') + (val(level, id, 'fc_1y') != null ? `<p>Zillow's 12-month forecast: <b>${signed(val(level, id, 'fc_1y'), 'pct')}</b>.</p>` : '') +
    `<p class="ask-note">Fair value = local household income × the place's average home-price-to-income ratio over the last 20 years. A rough gauge, not a prediction. US: ${signed(usv('overvalued'), 'pct')}.</p><div class="ask-acts">${mapBtn('overvalued', level === 'zip' ? 'county' : level)}</div>`, k: 'overvalued' };
}
function marketPlace(c, m, u) {
  const { level, id } = c, p = D[level][id], v = k => p.v[k];
  const h = v('market_heat');
  const bits = [['dom', 'Days to sell'], ['inv_vs_2019', 'Listings vs 2017–19 normal'], ['cut', 'Listings with a price cut'], ['sale_to_list', 'Sale-to-list price'], ['months_supply', 'Listings per pending sale']].filter(([k]) => v(k) != null);
  let say;
  if (h != null) say = `${plBtn(level, id, 'market_heat')} is ${verdict.heat(h)} (Zillow market heat ${fmt(h, 'score')}; about 50 is balanced).`;
  else if (v('months_supply') != null) say = `${plBtn(level, id, 'months_supply')} has ${fmt(v('months_supply'), 'ratio')} listings per pending sale: ${v('months_supply') > 6 ? 'a <b>buyer\'s market</b>' : v('months_supply') < 3 ? 'a <b>seller\'s market</b>' : 'a fairly <b>balanced market</b>'}.`;
  else return about(c, m, u);
  return { html: `<p>${say}</p><table class="ask-t ask-kv"><tbody>${bits.map(([k, l]) => `<tr><td>${esc(l)}</td><td><b>${fv(k, v(k))}</b></td><td>US ${fv(k, usv(k))}</td></tr>`).join('')}</tbody></table><div class="ask-acts">${mapBtn(h != null ? 'market_heat' : 'dom', level === 'zip' ? 'county' : level)}</div>`, k: 'market_heat' };
}
function buyRent(c, u) {
  const { level, id } = c, p = D[level][id];
  if (!p) return fallback(u);
  const v = k => p.v[k], pmt = v('mtg_pmt'), rent = v('rent'), tax = v('prop_tax');
  if (pmt == null || rent == null) return { html: `<p>I don't have both the mortgage payment and rent for ${esc(nm(level, id))}.</p>` };
  const own = pmt + (tax ? tax / 12 : 0), gap = own - rent;
  return { html: `<p>In ${plBtn(level, id, 'buy_vs_rent')}, owning the typical home costs about <b>${fmt(own, 'usd')}</b> a month${tax ? ` (mortgage ${fmt(pmt, 'usd')} + property tax ${fmt(tax / 12, 'usd')})` : ' for the mortgage'}, versus <b>${fmt(rent, 'usd')}</b> to rent.</p>` +
    `<p>${gap > 0 ? `Renting is cheaper by <b>${fmt(gap, 'usd')}</b> a month.` : `Owning is cheaper by <b>${fmt(-gap, 'usd')}</b> a month.`}${v('price_rent') != null ? ` Price-to-rent ratio: ${fmt(v('price_rent'), 'ratio')} (US ${fmt(usv('price_rent'), 'ratio')}; above about 20 usually favors renting).` : ''}</p>` +
    `<p class="ask-note">Mortgage: 20% down, 30-year fixed at today's national rate. Insurance, upkeep and the money you build as equity are not counted, so this compares monthly costs only.</p><div class="ask-acts">${mapBtn('buy_vs_rent', level === 'zip' ? 'county' : level)}</div>`, k: 'buy_vs_rent' };
}
function affordPlace(c, inc, u) {
  const { level, id } = c, p = D[level] && D[level][id];
  if (!p) return fallback(u);
  const need = p.v.salary_needed, pmt = p.v.mtg_pmt;
  if (need == null) return { html: `<p>I don't have home prices for ${esc(nm(level, id))}.</p>` };
  if (!inc) return { html: `<p>To buy the typical home in ${plBtn(level, id, 'salary_needed')} (${fv('hv', p.v.hv)}), you'd need a household income of about <b>${fv('salary_needed', need)}</b> a year, so the mortgage takes 30% of pay.</p><div class="ask-acts"><button type="button" class="ask-act" data-aff="">Check with your own income and savings</button></div>` };
  const pct = pmt * 12 / inc * 100;
  const ok = inc >= need;
  return { html: `<p>${ok ? '<b>Yes</b>, most likely.' : '<b>It would be a stretch.</b>'} The typical home in ${plBtn(level, id, 'salary_needed')} costs ${fv('hv', p.v.hv)}. Its mortgage payment of ${fmt(pmt, 'usd')} a month would take <b>${fmt(pct, 'pct')}</b> of a ${fmt(inc, 'usd')} income (30% or less is comfortable).</p>` +
    `<p>Income needed for the typical home: <b>${fv('salary_needed', need)}</b>.${!ok && p.v.hv_low != null ? ` Starter homes there (bottom third) are about ${fv('hv_low', p.v.hv_low)}.` : ''}</p>` +
    `<p class="ask-note">20% down, 30-year fixed at today's national rate; taxes and insurance not included.</p><div class="ask-acts"><button type="button" class="ask-act" data-aff="${inc}">Fine-tune with your down payment and debts</button></div>`, k: 'salary_needed' };
}
async function affordList(inc, u, o) {
  const level = u.level || (o.container && o.container.level !== 'state' ? 'zip' : o.container ? 'county' : o.near ? 'county' : 'metro');
  const opt = { ...o, k: 'salary_needed', level, maxNeed: inc, radius: u.radius || 50, n: o.n, maxHv: o.maxHv, sortBy: (a, b) => level === 'zip' ? b.p.v.hv - a.p.v.hv : (b.p.v.pop || 0) - (a.p.v.pop || 0) };
  const { rows, total } = await ranked(opt);
  const all = Object.values(D[level] || {}).filter(p => p.v.salary_needed != null && (!o.container || inside(level, p, null, o.container))).length;
  if (!rows.length) return { html: `<p>On ${fmt(inc, 'usd')} a year, the typical home doesn't fit the 30% rule in any ${lv(level, 1)}${filterNote(opt)}. Starter homes or a bigger down payment can change that.</p><div class="ask-acts"><button type="button" class="ask-act" data-aff="${inc}">Try the step-by-step affordability tool</button></div>`, k: 'salary_needed' };
  return { html: `<p>On <b>${fmt(inc, 'usd')}</b> a year, the typical home fits your budget in <b>${total.toLocaleString()}</b> of ${all.toLocaleString()} ${lv(level, 2)}${esc(filterNote(opt))}. ${level === 'zip' ? 'The priciest that fit:' : 'The biggest ones:'}</p>` + table(level, rows, ['hv', 'salary_needed', 'mtg_pct_income'].filter(k => levelHas(k, level)), 'salary_needed') +
    `<p class="ask-note">“Fits” means the mortgage on the typical home (20% down, 30-year fixed at today's rate) is at most 30% of your income.</p><div class="ask-acts"><button type="button" class="ask-act" data-aff="${inc}">Color the map for your budget</button></div>`, k: 'salary_needed' };
}
async function list(k, dir, u, o) {
  let level = u.level || (o.container && o.container.level === 'metro' ? 'zip' : o.container && o.container.level === 'county' ? 'zip' : o.container ? 'county' : o.near ? 'county' : 'metro');
  let note = '';
  if (level === 'zip' && !o.container && !o.near) { note = 'For ZIP code lists, name a state, metro or county (e.g. “… in Ohio”). Here are counties instead. '; level = 'county'; }
  if (!levelHas(k, level)) { const alt = ['metro', 'county', 'state'].find(l => levelHas(k, l) && l !== level); if (!alt) return { html: `<p>I don't have <b>${esc(M[k].l.toLowerCase())}</b> to rank places by right now.</p>` + chips(EXAMPLES.slice(2, 6)), k }; note += `${M[k].l} isn't published for ${lv(level, 2)}, so here are ${lv(alt, 2)}. `; level = alt; }
  if (level === 'state' && o.container && o.container.level === 'state') level = 'county';
  const opt = { ...o, k, dir, level, radius: u.radius || 50 };
  const { rows, total } = await ranked(opt);
  if (!rows.length) return { html: `<p>${note}No ${lv(level, 2)} match${esc(filterNote(opt))}.</p>`, k };
  const ctx = k === 'hv' ? ['hv_yoy'] : o.kind === 'invest' ? ['hv', 'rent'] : ['hv'];
  const cols = [k, ...ctx.filter(c => c !== k && levelHas(c, level))].slice(0, 3);
  const what = `${dir === 'low' ? 'Lowest' : 'Highest'} ${M[k].l.toLowerCase()}`;
  const usLine = usv(k) != null ? ` US: ${fv(k, usv(k))}.` : '';
  return { html: `<p class="ask-h">${esc(what)}: ${lv(level, 2)}${esc(filterNote(opt))}</p>${note ? `<p class="ask-note">${esc(note)}</p>` : ''}` + table(level, rows, cols, k) +
    `<p class="ask-note">${total > rows.length ? `Top ${rows.length} of ${total.toLocaleString()}.` : ''}${usLine} ${esc(M[k].i)}${k === 'risk' && /safe/.test(u.nq) ? ' (This is natural-hazard risk; crime is not included.)' : ''}</p><div class="ask-acts">${level !== 'zip' ? mapBtn(k, level) : ''}</div>`, k };
}
async function cityAnswer(c, k, u) {
  const st = c.st[0];
  await loadZipState(st);
  const zips = c.zips.filter(z => D.zip[z]);
  if (!zips.length) return fallback(u);
  const cols = (k && levelHas(k, 'zip') ? [k] : []).concat(['hv', 'hv_yoy', 'rent', 'school_score']).filter((x, i, a) => a.indexOf(x) === i && zips.some(z => D.zip[z].v[x] != null)).slice(0, 4);
  const rows = zips.map(z => ({ id: z, p: D.zip[z] })).sort((a, b) => (b.p.v.hv || 0) - (a.p.v.hv || 0)).slice(0, 12);
  const county = D.county[dataId('county', D.zip[zips[0]].k)];
  return { html: `<p class="ask-h">${esc(c.name)}, ${esc(st)}</p><p>${zips.length === 1 ? 'It has one ZIP code' : `It has ${zips.length} ZIP codes`}${county ? ` in ${plBtn('county', dataId('county', D.zip[zips[0]].k))}` : ''}${county && county.m && D.metro[county.m] ? ` (${plBtn('metro', county.m)} metro)` : ''}:</p>` + table('zip', rows, cols, k) +
    `<p class="ask-note">Click a ZIP code to open it on the map.</p>`, k };
}
async function compare(list, k, u) {
  for (const x of list) if (x.c.level === 'zip' && !D.zip[x.c.id]) await loadZipState(x.c.st[0]);
  const ps = list.filter(x => x.c.level !== 'city' && D[x.c.level] && D[x.c.level][x.c.id]);
  if (ps.length < 2) return fallback(u);
  const keys = [k && !M[k].national ? k : null, 'hv', 'hv_yoy', 'overvalued', 'rent', 'salary_needed', 'income', 'dom', 'school_score', 'risk', 'pop_growth'].filter((x, i, a) => x && a.indexOf(x) === i && ps.some(({ c }) => val(c.level, c.id, x) != null || (locked(x) && levelHas(x, c.level)))).slice(0, 10);
  const head = ps.map(({ c }) => `<th>${plBtn(c.level, c.id, k)}</th>`).join('');
  const body = keys.map(x => {
    const vs = ps.map(({ c }) => val(c.level, c.id, x)), ok = vs.filter(v => v != null);
    const hi = ok.length > 1 ? Math.max(...ok) : null;
    return `<tr${x === k ? ' class="ask-hl"' : ''}><td>${esc(shortLabel(x))}</td>${vs.map(v => `<td>${v === hi && ok.length > 1 ? '<b>' + fv(x, v) + '</b>' : fv(x, v)}</td>`).join('')}</tr>`;
  }).join('');
  const lead = k && keys[0] === k ? (() => {
    const vs = ps.map(({ c }) => [nm(c.level, c.id), val(c.level, c.id, k)]).filter(x => x[1] != null).sort((a, b) => b[1] - a[1]);
    return vs.length > 1 ? `<p><b>${esc(vs[0][0])}</b> has the higher ${esc(M[k].l.toLowerCase())} (${fv(k, vs[0][1])} vs ${fv(k, vs[vs.length - 1][1])}).</p>` : '';
  })() : '';
  return { html: lead + `<div class="ask-scroll"><table class="ask-t ask-cmp"><thead><tr><th></th>${head}</tr></thead><tbody>${body}</tbody></table></div>` +
    `<div class="ask-acts"><button type="button" class="ask-act" data-cmp="${esc(JSON.stringify(ps.map(({ c }) => [c.level, c.id])))}" data-k="${keys[0]}">Compare them with charts</button></div>`, k };
}
function rates(u) {
  const N = nationalNow || {}, mh = (D.meta.mortgage || {}).history || {}, ks = Object.keys(mh).sort(), last = ks[ks.length - 1];
  const ago = last ? mh[backKey(last, 12)] : null;
  const avg = ks.length ? ks.reduce((s, x) => s + mh[x], 0) / ks.length : null;
  const rows = rstarRows(), d = rows[rows.length - 1];
  const s = [];
  if (N.mtg_rate != null) s.push(`The average <b>30-year fixed mortgage rate</b> is <b class="ask-big">${fmt(N.mtg_rate, 'pct2')}</b>${ago != null ? ` (a year ago: ${fmt(ago, 'pct2')}` : ''}${avg != null ? `${ago != null ? '; ' : ' ('}average since 1971: ${fmt(avg, 'pct2')})` : ago != null ? ')' : ''}.`);
  if (N.real_rate != null) s.push(`After inflation, that's a real rate of ${fmt(N.real_rate, 'pct2')}.`);
  if (N.t10 != null) s.push(`The 10-year Treasury yield is ${fmt(N.t10, 'pct2')}, so mortgages cost ${N.rate_spread.toFixed(2)} percentage points more than the bond market.`);
  if (N.fed_funds != null) s.push(`The Fed funds rate is ${fmt(N.fed_funds, 'pct2')}${N.curve_spread != null && !locked('curve_spread') ? (N.curve_spread < 0 ? `, above the 10-year yield: the yield curve is <b>inverted</b>, which has come before most recessions` : `, ${N.curve_spread.toFixed(2)} percentage points below the 10-year yield (a normal, upward yield curve)`) : ''}.`);
  if (d && !locked('rstar_gap')) s.push(`Fed policy looks <b>${RS_STANCE[rsStance(d)].toLowerCase()}</b>: the Fed's rate after expected inflation (${fmt(d.real, 'pct2')}) is ${d.real > d.hi ? 'above' : d.real < d.lo ? 'below' : 'inside'} the range of neutral-rate (R*) estimates (${fmt(d.lo, 'pct2')} to ${fmt(d.hi, 'pct2')}).`);
  // (plain "the Fed" questions get the Fed funds rate, which is free; R* and the yield curve are Premium)
  const asked = /\b(neutral|r ?star|tight|loose)\b/.test(u.nq) ? 'rstar_gap' : u.metric && M[u.metric].national ? u.metric
    : /\b(fed|federal)\b/.test(u.nq) ? (locked('rstar_gap') ? 'fed_funds' : 'rstar_gap') : /curve|recession/.test(u.nq) ? 'curve_spread' : /treasury|bond/.test(u.nq) ? 't10' : 'mtg_rate';
  if (['rstar_gap', 'fed_funds', 'curve_spread'].includes(asked)) s.reverse(); // the Fed first when that's the question
  if (asked === 'real_fed' && N.real_fed != null && !locked('real_fed'))
    s.unshift(`The <b>real Fed funds rate</b> (the Fed's rate minus inflation) is <b class="ask-big">${fmt(N.real_fed, 'pct2')}</b>: ${N.real_fed > 2 ? 'high, so money is tight' : N.real_fed < 0 ? 'below zero, so money is cheap' : 'a little above zero'}.`);
  return { html: `<p>${s.join(' ')}</p><div class="ask-acts">${usBtn(asked, 'See the ' + shortLabel(asked).toLowerCase() + ' chart')}${asked !== 'mtg_rate' ? usBtn('mtg_rate', 'Mortgage rate chart') : locked('rstar_gap') ? usBtn('fed_funds', 'Fed funds rate chart') : usBtn('rstar_gap', 'Fed vs. neutral rate chart')}</div><p class="ask-note">Rates are nationwide: the same for every place. Sources: Freddie Mac, Federal Reserve, Cleveland Fed.</p>`, k: asked };
}

// ----- the panel -----
const css = `
.ask-fab { position: absolute; right: 14px; bottom: 140px; z-index: 520; display: inline-flex; align-items: center; gap: 8px; border: 0; border-radius: 999px; padding: 11px 18px 11px 14px;
  background: #172b6b; color: #fff; font-family: inherit; font-weight: 600; font-size: 14.5px; cursor: pointer; box-shadow: 0 8px 22px rgba(23,43,107,.35); }
.ask-fab:hover, .ask-fab.on { background: #1e40af; }
.ask-fab svg { width: 19px; height: 19px; }
.ask-fab .ask-short { display: none; }
.ask-fab.on { visibility: hidden; } /* (the open panel takes its place) */
.ask { position: absolute; top: 72px; right: 14px; bottom: 14px; width: 430px; max-width: calc(100% - 28px); z-index: 760; background: var(--panel); border: 1px solid var(--line); border-radius: 16px; box-shadow: 0 16px 40px rgba(0,0,0,.18); display: none; flex-direction: column; overflow: hidden; }
.ask.show { display: flex; }
.ask-head { display: flex; align-items: center; gap: 10px; padding: 12px 14px 10px; border-bottom: 1px solid var(--line); }
.ask-head h3 { margin: 0; font: 600 18px var(--display); color: #172b6b; }
.ask-head small { color: var(--muted); font-size: 11.5px; flex: 1; }
.ask-head .x { border: 0; background: none; font-size: 17px; cursor: pointer; color: var(--muted); padding: 4px 6px; }
.ask-log { position: relative; flex: 1; overflow: auto; padding: 12px 14px; display: flex; flex-direction: column; gap: 12px; font-size: 14px; line-height: 1.45; }
.ask-log p { margin: 0 0 6px; }
.ask-q { align-self: flex-end; background: #172b6b; color: #fff; padding: 8px 12px; border-radius: 14px 14px 4px 14px; max-width: 85%; }
.ask-a { background: var(--panel-2); border-radius: 14px 14px 14px 4px; padding: 10px 12px; }
.ask-h { font: 600 15.5px var(--display); color: #172b6b; }
.ask-big { font-size: 17px; }
.ask-note { color: var(--muted); font-size: 12px; }
.ask-pl { border: 0; background: none; padding: 0; color: var(--accent); font: inherit; font-weight: 600; cursor: pointer; text-align: left; }
.ask-pl:hover { text-decoration: underline; }
.ask-t { width: 100%; border-collapse: collapse; font-size: 13px; margin: 4px 0 8px; background: var(--panel); border-radius: 10px; overflow: hidden; }
.ask-t th { text-align: left; font-weight: 600; color: var(--muted); font-size: 11.5px; padding: 6px 8px; border-bottom: 1px solid var(--line); }
.ask-t td { padding: 6px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
.ask-t tr:last-child td { border-bottom: 0; }
.ask-t td:first-child { color: var(--muted); }
.ask-t:not(.ask-kv):not(.ask-cmp) td:nth-child(n+3), .ask-t:not(.ask-kv):not(.ask-cmp) th:nth-child(n+3) { text-align: right; white-space: nowrap; }
.ask-kv td:nth-child(n+2), .ask-kv th:nth-child(n+2), .ask-cmp td:nth-child(n+2) { text-align: right; white-space: nowrap; }
.ask-cmp th { vertical-align: bottom; }
.ask-hl td { background: #eef2fd; }
.ask-scroll { overflow-x: auto; }
.ask-acts { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px; }
.ask-act { border: 1px solid var(--accent); color: var(--accent); background: var(--panel); border-radius: 999px; padding: 5px 11px; font-size: 12.5px; font-weight: 600; cursor: pointer; }
.ask-act:hover { background: var(--accent-soft); }
a.ask-act { text-decoration: none; display: inline-flex; align-items: center; }
.ask-link { border: 0; background: none; padding: 0; color: var(--accent); font: inherit; font-weight: 600; text-decoration: underline; cursor: pointer; }
.ask-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px; }
.ask-chip { border: 1px solid var(--line); background: var(--panel); border-radius: 999px; padding: 6px 11px; font-size: 12.5px; cursor: pointer; text-align: left; color: var(--text); }
.ask-chip:hover { border-color: var(--accent); color: var(--accent); }
.ask-form { display: flex; gap: 8px; padding: 10px 12px calc(10px + env(safe-area-inset-bottom)); border-top: 1px solid var(--line); }
.ask-form input { flex: 1; min-width: 0; border: 1px solid var(--line); border-radius: 999px; padding: 10px 14px; font-size: 15px; background: var(--bg); }
.ask-form input:focus { outline: 2px solid var(--accent); outline-offset: 0; border-color: var(--accent); }
.ask-form button { border: 0; background: #172b6b; color: #fff; border-radius: 999px; padding: 0 16px; font-weight: 600; cursor: pointer; }
.ask-think { color: var(--muted); font-style: italic; }
@media (max-width: 820px) {
  .ask-fab { right: 10px; padding: 10px 15px 10px 12px; font-size: 14px; }
  .ask-fab .ask-long { display: none; } .ask-fab .ask-short { display: inline; }
  .ask { top: 0; left: 0; right: 0; bottom: 0; width: auto; max-width: none; border-radius: 0; z-index: 1050; padding-top: env(safe-area-inset-top); }
  .ask-form input { font-size: 16px; }
}`;
function setup() {
  const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
  const btn = document.createElement('button');
  btn.className = 'ask-fab'; btn.id = 'askBtn'; btn.type = 'button'; btn.title = 'Ask a question in plain English';
  btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.9A8 8 0 1 1 21 12z"/><path d="M9.6 9.4a2.5 2.5 0 0 1 4.8.9c0 1.6-2.4 2-2.4 3.4M12 16.6v.1"/></svg><span class="ask-long">Ask a question</span><span class="ask-short">Ask</span>';
  const stage = document.querySelector('.stage');
  stage.appendChild(btn);
  // In the bottom-right corner, at the top of the Feedback and Support stack that sits on the color key.
  const legend = $('legend');
  const place = () => {
    const s = stage.getBoundingClientRect(), r = legend.getBoundingClientRect();
    btn.style.bottom = (r.height ? Math.round(s.bottom - r.top + 84) : 22) + 'px';
  };
  place();
  new ResizeObserver(place).observe(legend);
  new MutationObserver(place).observe(legend, { childList: true, subtree: true, attributes: true });
  addEventListener('resize', place);
  const panel = document.createElement('section');
  panel.className = 'ask'; panel.id = 'askPanel'; panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'Ask the Atlas');
  panel.innerHTML = `<div class="ask-head"><h3>Ask the Atlas</h3><small>Answers straight from the map's data</small><button type="button" class="x" id="askClose" aria-label="Close">✕</button></div>
    <div class="ask-log" id="askLog" aria-live="polite"></div>
    <form class="ask-form" id="askForm"><input id="askQ" type="search" autocomplete="off" placeholder="e.g. Is Boise overvalued?" aria-label="Your question"><button type="submit">Ask</button></form>`;
  document.querySelector('.stage').appendChild(panel);
  btn.addEventListener('click', () => panel.classList.contains('show') ? close() : open());
  $('askClose').addEventListener('click', close);
  $('askForm').addEventListener('submit', e => { e.preventDefault(); const q = $('askQ').value.trim(); if (q) { $('askQ').value = ''; ask(q); } });
  $('askLog').addEventListener('click', onClick);
  addEventListener('keydown', e => { if (e.key === 'Escape' && panel.classList.contains('show') && !document.querySelector('.drawer.open')) close(); });
  const q0 = new URLSearchParams(location.search).get('ask');
  if (q0) whenReady(() => { open(false); ask(q0); });
}
const ready = () => !!(D.county && D.metro && !document.getElementById('loading'));
function whenReady(fn) { if (ready()) return fn(); const t = setInterval(() => { if (ready()) { clearInterval(t); fn(); } }, 150); }
function open(focus = true) {
  const p = $('askPanel'); p.classList.add('show'); $('askBtn').classList.add('on');
  if (!$('askLog').children.length) $('askLog').innerHTML = `<div class="ask-a">${help().html}<p class="ask-note" style="margin-top:8px">Nothing you type leaves your browser: no AI service, no sign-up.</p></div>`;
  if (focus && innerWidth > 820) $('askQ').focus();
  loadZipIndex();
}
function close() { $('askPanel').classList.remove('show'); $('askBtn').classList.remove('on'); }
async function ask(q) {
  const log = $('askLog');
  log.insertAdjacentHTML('beforeend', `<div class="ask-q">${esc(q)}</div><div class="ask-a ask-think">Looking it up…</div>`);
  const box = log.lastElementChild;
  log.scrollTop = log.scrollHeight;
  if (!ready()) await new Promise(r => whenReady(r));
  let a;
  try { a = await answer(q); } catch (e) { console.error(e); a = { html: '<p>Sorry, something went wrong with that question. Try asking it another way.</p>' + chips(EXAMPLES.slice(0, 4)) }; }
  box.classList.remove('ask-think');
  box.innerHTML = a.html;
  log.scrollTo({ top: Math.max(0, box.offsetTop - 50), behavior: 'smooth' }); // (only the answer list scrolls, never the page)
}
async function onClick(e) {
  const t = e.target.closest('button'); if (!t) return;
  if (t.dataset.q) { ask(t.dataset.q); return; }
  if ('signin' in t.dataset) { // the same sign-up / sign-in window as the corner button (no trip to the Premium page)
    if (window.OHA_ACCOUNT && OHA_ACCOUNT.openSignin) OHA_ACCOUNT.openSignin(); else location.href = '/premium/?signin';
    return;
  }
  if (t.dataset.l) {
    const level = t.dataset.l, id = t.dataset.i, k = t.dataset.k;
    if (level === 'zip' && !D.zip[id]) { await loadZipIndex(); const z = index.find(x => x.level === 'zip' && x.id === id); if (z) await loadZipState(z.st); }
    const p = D[level] && D[level][id]; if (!p) return;
    if (k && M[k] && levelHas(k, level === 'us' ? 'us' : level) && hasData(k)) { if (ui.level !== level) setLevel(level); setMetric(k); }
    close();
    pick({ level, id, label: level === 'us' ? 'United States (whole country)' : placeName(level, p), st: p.s });
    return;
  }
  if (t.dataset.map) { const k = t.dataset.map, l = t.dataset.lv; if (l && l !== ui.level && levelHas(k, l)) setLevel(l); if (hasData(k)) setMetric(k); close(); return; }
  if (t.dataset.us) { const k = t.dataset.us; if (ui.level !== 'us') setLevel('us'); setMetric(k); close(); openDetail('us', 'US'); return; }
  if (t.dataset.cmp) {
    cmpList = JSON.parse(t.dataset.cmp); saveCmp(); syncCmp();
    if (t.dataset.k && M[t.dataset.k]) cmpMetric = t.dataset.k;
    close(); $('cmpView').classList.add('show'); renderCompare(); return;
  }
  if ('aff' in t.dataset) {
    if (t.dataset.aff) { aff.income = Number(t.dataset.aff).toLocaleString('en-US'); saveUi(); }
    close();
    openAfford(); return;
  }
}
// for testing from the console: askAtlas('Is Boise overvalued?') returns the answer
window.askAtlas = async q => { const a = await answer(q); return a; };
setup();
})();
