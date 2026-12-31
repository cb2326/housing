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
  'rent_pct_income', 'rent_burden', 'owner_burden', 'salary_needed', 'hv_income', 'price_rent', 'mtg_pmt', 'rpp_all', 'rpp_housing', 'dti43', 'mtg_late90', 'mtg_late30',
  'elec_bill', 'gas_bill', 'elec_high', 'late90_mtg', 'late90_cc', 'late90_auto', 'late90_student', 'mtg_late_us', 'debt_service', 'mtg_service', 'rec_prob',
  'h_poor_health', 'h_obesity', 'h_smoking', 'h_diabetes', 'h_bp', 'h_depression', 'h_inactive', 'h_uninsured', 'h_housing_insecure']);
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
   'remote work working commute job hunting first buyer buyers seller sellers starter condo condos apartment apartments land lot farm ranch view views coast coastal power networth buffett buffet gdp buying utility utilities energy electric').split(' ').forEach(w => v.add(w));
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
  let c = m.cands;
  // "Wyoming" is the state, not the Grand Rapids-Wyoming metro; "New York" stays the metro, whose first city it is
  const stt = c.find(x => x.level === 'state');
  if (stt) c = c.filter(x => x.level !== 'metro' || norm((D.metro[x.id] || {}).n || '').startsWith(norm(D.state[stt.id].n)));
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
let askS8 = false; // the question is about Section 8: answers add its estimated range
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
    .filter(w => (!QWORDS.has(w) || KEEP.has(w)) && !LW.has(w)).map(w => ({ cheapest: 'cheap', priciest: 'expensive', safest: 'safe', warmest: 'warm', coldest: 'cold', hottest: 'hot', richest: 'rich', oldest: 'old', youngest: 'young', walkable: 'walk', quietest: 'noise', quiet: 'noise', loudest: 'noise', cleanest: 'air', healthiest: 'health', unhealthiest: 'health', healthy: 'health', unhealthy: 'health', longest: 'life' }[w] || w));
  const named0 = () => places.some(p => !p.us);
  let metric = findMetric(words.filter(w => !['price', 'prices', 'cost', 'home', 'cheap', 'expensive', 'afford', 'affordable', 'fastest', 'slowest'].includes(w)), nq)
    || findMetric(words, nq) || metricFromSearch(words);
  // everyday phrasings the words alone get wrong
  if (/\bhow old\b.*\b(homes?|houses?|housing)\b|\b(age of|older|old) (the )?(homes|houses|housing)\b|\byear built\b/.test(nq)) metric = 'year_built';
  else if (M.vs_m2 && ((/\b(stocks?|stock market|s ?(and|&)? ?p ?500|sp500|gold|bitcoin|btc)\b/.test(nq) && /\b(vs|versus|or|compared?|than|beat\w*|outperform\w*|better|real estate|return\w*)\b/.test(nq) && !/\b(income|value|price|worth|cost\w*) in (gold|bitcoins?)\b/.test(nq)) || (/\b(beat\w*|outperform\w*|outpace\w*|keep up|kept up|faster than)\b/.test(nq) && /\b(money supply|m2|money printing)\b/.test(nq)))) metric = 'vs_m2';
  // home values and rents of decades ago: the long charts, for the whole country
  else if (named0() && !/\b\d{5}\b/.test(nq) && /\b(19[2-9]\d(s)?|200\d|201[0-4]|long run|long history|decades?)\b/.test(nq) && /\brents?\b/.test(nq) && !/\b(income|own|buy|vs|versus|zip)\b/.test(nq)) { metric = 'fmr_2br'; setHudReal(/\b(real|inflation|today'?s dollars)\b/.test(nq)); } // local rents before Zillow's: HUD
  else if (M.rent_long && !named0() && /\b(19[2-9]\d(s)?|200\d|201[0-4]|long run|long history|historical(ly)?|decades?)\b/.test(nq) && /\brents?\b/.test(nq) && !/\b(income|own|buy|vs|versus)\b/.test(nq)) metric = /\b(real|inflation|today'?s dollars)\b/.test(nq) ? 'rent_real' : 'rent_long';
  else if (M.rent_long && !named0() && /\b(19[2-9]\d(s)?)\b/.test(nq) && /\b(home|house|housing) (values?|prices?|costs?)\b/.test(nq) && !/\b(gold|bitcoin|money supply|m2|income)\b/.test(nq)) metric = /\b(real|inflation|today'?s dollars)\b/.test(nq) ? 'hv_real' : 'hv_long';
  else if (/\binflation\b/.test(nq) && /\b(forecast\w*|project\w*|predict\w*|outlook|headed|heading|future|expect\w*|next year|going to|will|calculator|what if)\b/.test(nq) && M.inf_whatif) metric = 'inf_whatif';
  else if (/\binflation\b/.test(nq) && /\b(velocity|cause\w*|driv\w+|why|production)\b/.test(nq) && M.inf_drivers) metric = 'inf_drivers';
  else if (/\bvelocity\b/.test(nq) && M.vel) metric = 'vel';
  else if (/\bdebts?\b/.test(nq) && /\b(money|currency|currencies|circulation|m2)\b/.test(nq) && /\b(ratio|per|every|vs|versus|compared|divided)\b/.test(nq) && M.debt_money) metric = 'debt_money';
  else if (/\b(world|worlds|worldwide|global|globally|everyone|all countries)\b/.test(nq) && /\b(debts?|owes?|owed|borrowed|indebted)\b/.test(nq) && M.world_debt) metric = 'world_debt';
  else if (/\b(euro ?dollars?|offshore dollars?)\b|\b(dollars?|usd|money)\b.*\b(outside|abroad|overseas)\b/.test(nq) && M.usd_world) metric = /\b(owes?|owed|debts?|borrow\w*|loans?)\b/.test(nq) ? 'usd_owed' : 'usd_world';
  else if (/\b(world|worlds|worldwide|global|globally)\b/.test(nq) && /\b(dollars?|usd)\b/.test(nq) && M.usd_world) metric = 'usd_world';
  else if (/\b(world|worlds|worldwide|global|globally)\b/.test(nq) && /\b(money|m2|cash)\b/.test(nq) && M.world_money) metric = M.world_money_all && /\b(unofficial|uncounted|real|true|actual|currency|currencies)\b/.test(nq) ? 'world_money_all' : 'world_money';
  else if (/\b(money supply|m2)\b/.test(nq) && /\b(how much|how big|total|level|size|cumulative|trillions?)\b/.test(nq) && !/\b(grow\w*|growth|change|mortgages?|payments?|homes?|houses?|income)\b/.test(nq) && M.m2_level) metric = 'm2_level';
  else if (/\b(money supply|m2)\b/.test(nq) && /\b(mortgage|payments?)\b/.test(nq) && !/\b(rates?|debt|and|vs|versus)\b/.test(nq) && M.mtg_m2) metric = 'mtg_m2';
  else if (/\b(job market|labor market|economy|employment)\b/.test(nq) && (!metric || ['jobs', 'market_heat'].includes(metric))) metric = 'job_growth';
  else if (/\b(famil(y|ies)|kids|children)\b/.test(nq) && !/\bsingle.?family\b/.test(nq) && (!metric || /^(sfr|family_hh)/.test(metric))) metric = 'school_score';
  else if (/\breal (fed|interest rate|rate)/.test(nq) && M.real_fed) metric = 'real_fed';
  else if (/\b(life expectancy|lifespans?|live (the )?longest|longest (lives|life|living)|longevity|how long (do )?people live)\b/.test(nq) && M.life_exp) metric = 'life_exp';
  else if (/\b(recession|recessions)\b/.test(nq) && /\b(chance|odds|probability|likely|likelihood|coming|risk|heading|will there|is there)\b/.test(nq) && M.rec_prob) metric = 'rec_prob';
  else if (/\b(gas|heating) (bills?|costs?)\b|\bnatural gas\b/.test(nq) && M.gas_bill) metric = 'gas_bill';
  else if (/\b(net ?worth|wealth)\b/.test(nq) && /\b(median|typical|middle class|ordinary|normal|per (household|family)|famil(y|ies))\b/.test(nq) && !/\b(gdp|buffett?)\b/.test(nq) && M.nw_med) metric = 'nw_med';
  else if (/\b(net ?worth|wealth)\b/.test(nq) && /\b(per (person|capita|american|head)|average|avg|(each|every|an) (person|american)|americans?|real|inflation|today'?s dollars)\b/.test(nq) && !/\b(gdp|buffett?|households?)\b/.test(nq.replace(/\bhousehold net/, 'net')) && M.nw_pc) metric = 'nw_pc';
  else if (/\b(net ?worth|buffett?|wealth (to|vs|versus|and|as)\b.*\bgdp)\b/.test(nq) && M.nw_gdp) metric = M.nw_gdp_st && (level === 'state' || places.some(p => (p.cands || []).some(c => c.level === 'state'))) ? 'nw_gdp_st' : 'nw_gdp';
  else if (/\b(electricity|utilities)\b|\b(electric|utility|energy|power) (bills?|costs?|prices?)\b/.test(nq) && M.elec_bill) metric = /\b(share|percent|how many|high) \b.*\b(bills?|electricity)\b/.test(nq) && !/\bhighest\b/.test(nq) && M.elec_high ? 'elec_high' : 'elec_bill';
  else if (/\b(healthiest|unhealthiest|healthy|unhealthy)\b/.test(nq) && (!metric || !/^h_|life_exp/.test(metric)) && M.h_poor_health) metric = 'h_poor_health';
  else if (/\bdebt\b/.test(nq) && /\b(payments?|service|share of income)\b/.test(nq) && !/\b(late|behind|delinquen\w*)\b/.test(nq) && M.debt_service) metric = /\bmortgage\b/.test(nq) && M.mtg_service ? 'mtg_service' : 'debt_service';
  else if (/\b(debt|owe|indebted)\b/.test(nq) && (!metric || !/debt_|late90/.test(metric) || (/service/.test(metric) && !/\b(payment|payments|service|share of income|of income)\b/.test(nq))) && M.debt_pc)
    metric = /\b(real|inflation|today'?s dollars)\b/.test(nq) ? 'debt_pc_real' : /\bstudent\b/.test(nq) ? 'debt_student_pc' : /\bcredit card\b/.test(nq) ? 'debt_cc_pc' : /\b(car|auto)\b/.test(nq) ? 'debt_auto_pc' : /\bmortgage\b/.test(nq) ? 'debt_mtg_pc' : 'debt_pc';
  else if ((/\b(earn|earns|earning|earnings|salary|salaries|wages?|paycheck|incomes?)\b/.test(nq) || /\b(people|they|households?|families|folks|residents|locals) (make|makes|get paid)\b/.test(nq))
    && (!metric || !/income|pay|wage/.test(metric))) metric = 'income';
  // "2 bedroom", "three-bedroom", "studio": HUD's rent for that size (the Census survey's for 3 and 4 bedrooms when asked)
  const bm = nq.match(/\b(studio|efficiency|0|1|2|3|4|5|6|one|two|three|four|five|six)\s*(bed|beds|bedroom|bedrooms|br|bd|bdr)?\b/);
  if (bm && (bm[2] || /^(studio|efficiency)$/.test(bm[1])) && (!metric || /^(rent|fmr_|rent_3br|rent_4br|rent_census)/.test(metric))) {
    const nb = { studio: 0, efficiency: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 }[bm[1]] ?? +bm[1];
    if (nb > 4 || /^fmr_/.test(metric || '')) metric = `fmr_${nb}br`;
    else metric = /\b(census|survey|acs)\b/.test(nq) && nb >= 3 ? `rent_${nb}br` : `fmr_${nb}br`;
  }
  // Section 8 payment standards, for the size asked about (2 bedrooms if none)
  askS8 = /\b(section 8|payment standards?|vouchers?)\b/.test(nq);
  if (askS8 && !/^fmr_/.test(metric || '')) metric = `fmr_${bm && (bm[2] || /^(studio|efficiency)$/.test(bm[1])) ? { studio: 0, efficiency: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 }[bm[1]] ?? +bm[1] : 2}br`;
  if (/^(usd_|world_|debt_money)/.test(metric) && !/\b(money|cash|dollars?|usd|euro ?dollars?|debts?|owes?|owed|borrow\w*|m2)\b/.test(nq)) metric = null; // "cheapest city in the world"
  // a figure for states only: "Wyoming" is the state, not the metro with Wyoming in its name
  if (metric === 'nw_gdp_st') for (const p of places) { const s = (p.cands || []).filter(c => c.level === 'state'); if (s.length) p.cands = s; }
  return { q, nq, toks, places, money, level, radius: rm ? Math.min(250, +rm[1]) : null, words, metric };
}

// ----- answering -----
// Visitors asking about ★ Premium data get a short "this is Premium" answer; free questions are answered as usual.
// figures that exist for the whole country (or the world) only, whatever place the question names
const WHOLE = new Set(['vs_m2', 'rent_long', 'rent_real', 'nw_gdp', 'nw_pc', 'nw_med', 'm2_yoy', 'vel', 'inf_drivers', 'inf_whatif', 'm2_level', 'usd_world', 'usd_owed', 'world_money', 'world_money_all', 'world_debt', 'debt_money']);
let last = { place: '', k: null }; // the last question's place and data point, for follow-ups
async function answer(q) {
  // "net worth vs GDP" is one data point, not two to put on a chart
  q = q.replace(/\b(household )?(net ?worth|wealth)\s*(vs\.?|versus|to|over|and|\/|÷|divided by|compared (?:to|with)|as an? (?:%|percent|percentage|share) of|% of)\s*(the )?(gdp|economy)( per (person|capita))?\b/gi, 'net worth');
  const fu = /^\s*(and|what about|how about|what of|same for|same in|now|ok and|then)\b/i.test(q) || q.trim().split(/\s+/).length <= 3;
  if (fu && (last.place || last.k)) {
    const u = await understand(q);
    const hasPlace = u.places.some(m => !m.us) || u.places.some(m => m.us);
    if (!hasPlace && last.place && u.metric && !WHOLE.has(u.metric)) q = q.replace(/[?.!\s]*$/, '') + ' in ' + last.place;
    else if (hasPlace && !u.metric && last.k && M[last.k] && /^\s*(and|what about|how about|what of|same for|same in|now|ok and|then)\b/i.test(q)) q = q.replace(/[?.!\s]*$/, '') + ' ' + shortLabel(last.k).toLowerCase();
  }
  const a = await answerAll(q);
  try {
    const u = await understand(q), m = u.places.find(x => !x.us) || u.places.find(x => x.us);
    if (m) last.place = m.us ? 'the US' : m.text;
    if (a && a.k) last.k = a.k;
  } catch (e) {}
  return a && a.k && locked(a.k) && !a.free ? premiumAnswer(a.k) : a;
}
function premiumAnswer(k) {
  return { k, locked: true, html: `<p>🔒 <b>${esc(M[k].l)}</b> is <b>★ Premium</b> data, so this answer is for Premium members.</p>` +
    `<p>Premium unlocks ${premCount()} government data points (income, jobs, schools, natural hazards, household debt, health, people and more), outlook scores and printable reports: $12 a month or $120 a year (2 months free).</p>` +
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

  // free or Premium? ("is household debt free?", "what's in Premium?")
  if (has(/\b(premium|paid|subscription|members? only|locked|free)\b/) && has(/\b(is|are|what|whats|which|does|do|can)\b/) && !has(/\b(price|prices|home|homes|value|rent)\b.*\bfree\b.*\b(fall|drop)/))
    return freeOrPremium(metric, u);
  // a chart, its history, or a download ("chart of rent in Denver since 2015", "download mortgage rates")
  const chartQ = has(/\b(chart|charts|graph|graphs|plot|history|historical|trend|trends|over time|over the (last|past) \d+ years|since (19|20)\d\d|download|csv|png|excel|spreadsheet|export)\b/);
  if (chartQ && named.length + (named.length && within.length === 1 && has(/\b(vs|versus|compare|and|or)\b/) ? 1 : 0) < 2 && !twoMetrics(u)) {
    const k = metric || (has(/\brent\b/) ? 'rent' : has(/\b(mortgage rate|rates?)\b/) ? 'mtg_rate' : 'hv');
    const m = named[0] || within[0] || nearM;
    const c = M[k].national || !m ? { level: 'us', id: 'US' } : choose(m, 'named');
    if (c.level !== 'city') return chartAnswer(c, k, u);
  }
  // the nationwide figures that aren't interest rates: recession odds, household debt payments, bank lending, ...
  if (metric && M[metric].national && !RATE_KEYS.has(metric) && (WHOLE.has(metric) || (!named.length && !within.length))) {
    const r = await chartAnswer({ level: 'us', id: 'US' }, metric, u);
    // asked about a place, but this figure exists for the whole country only: say so first
    if ((metric === 'nw_pc' || metric === 'nw_med') && places.some(p => !p.us) && !locked(metric)) r.html = '<p>This figure is only published for the whole country, so here is the US.</p>' + r.html;
    return r;
  }

  // "Section 8 payment standard", with no place or ranking asked for: what it is, and how it differs from HUD's rent
  if (has(/section 8|payment standard|vouchers?/) && !places.some(p => !p.us) && !within.length && !has(/\b(highest|lowest|most|least|top|best|worst|cheapest|where|which|rank\w*|metros?|counties|states|zips?|cities)\b/))
    return { html: `<p><b>HUD Fair Market Rent and Section 8</b></p><p>${esc(HUD_I)}</p><div class="ask-acts">${mapBtn('fmr_2br', 'county')}</div>` };

  // 1. explain a term
  if (has(/\b(mean|means|meaning|define|definition|explain|stand for)\b/) || (has(/^(what|whats) (is|are|s)? ?(a|an) /) && !places.length) || (has(/^(what|whats) (is|are)? ?/) && metric && !places.length && !M[metric].national && !has(/\b(the|today|now|current|currently|average)\b/))) {
    const k = metric || (has(/r ?star|neutral rate/) ? 'rstar_gap' : null);
    if (k) return { html: `<p><b>${esc(M[k].l)}</b></p><p>${esc(M[k].i)}</p><div class="ask-acts">${M[k].national ? usBtn(k) : mapBtn(k, levelHas(k, 'metro') ? 'metro' : 'county')}</div>`, k };
    if (has(/fair market rent|fmr|section 8|voucher/)) return { html: `<p><b>HUD Fair Market Rent</b></p><p>${esc(HUD_I)}</p><div class="ask-acts">${mapBtn('fmr_2br', 'county')}</div>` };
  }

  // 2. rates and the economy (nationwide numbers)
  const ratesQ = has(/\b(mortgage rates?|interest rates?|fed|federal reserve|treasury|treasuries|yield curve|inflation|r ?star|neutral rate|economy|bond|bonds|rates)\b/) && !named.some(m => m.cands[0].level !== 'us') && !within.length && !has(/\b(average mortgage rate in|denial|loans?)\b/);
  if ((metric && M[metric].national && !named.length && !within.length) || ratesQ) return rates(u);
  // "is now a good time to buy?" with no place: the whole country right now
  if (!places.length && has(/\b(good|right|best|bad|smart) time to (buy|sell)\b|\btime to buy\b|\bshould i (buy|wait)\b|\bbuy now\b|\bwait to buy\b/)) return timeToBuy(u);

  const pickList = named.concat(places.filter(m => m.role === 'near' && has(/\b(vs|versus|compare|or)\b/)));
  if (named.length >= 1 && within.length === 1 && has(/\b(vs|versus|compare|and|or)\b/) && !has(/\b(where|which|cheapest|priciest|best|worst|top|list|rank|most|least|highest|lowest|counties|metros|zips?|cities)\b/)) pickList.unshift(within[0]);
  // two data points on one chart for one place
  const two = twoMetrics(u);
  if (two && pickList.length <= 1) {
    const m = named[0] || within[0] || nearM;
    const c = m ? choose(m, 'named') : { level: 'us', id: 'US' };
    if (c.level !== 'city') return overlayAnswer(c, two, u);
  }

  // 3. compare places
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
const RATE_KEYS = new Set(['mtg_rate', 't10', 'fed_funds', 'real_fed', 'rstar_gap', 'curve_spread', 'real_rate', 'rate_spread', 'inflation']);
const isPrem = k => typeof PREM !== 'undefined' && PREM.keys && PREM.keys.has(k);
// Premium data points visitors can pick on the map (the list also holds a few that only feed Premium tools)
function premCount() { try { const n = GROUPS.flatMap(g => g[1]).filter(k => M[k] && isPrem(k)).length; return n >= 100 ? n : 167; } catch (e) { return 167; } }
function freeOrPremium(k, u) {
  const member = typeof PREM !== 'undefined' && PREM.on;
  const price = '$12 a month or $120 a year (2 months free)';
  if (k && M[k]) {
    const prem = isPrem(k);
    return { free: true, k, html: `<p><b>${esc(M[k].l)}</b> is ${prem ? '<b>★ Premium</b> (government data, for members)' : '<b>free</b> for everyone'}.${prem && member ? ' You have Premium, so it is open for you.' : ''}</p>` +
      `<p class="ask-note">Source: ${esc(src(k))}</p><div class="ask-acts">${M[k].national ? usBtn(k) : mapBtn(k, levelHas(k, 'metro') ? 'metro' : levelHas(k, 'county') ? 'county' : 'state')}` +
      (prem && !member ? `<button type="button" class="ask-act" data-signin="">Sign up / Sign in</button>` : '') + '</div>' };
  }
  const n = premCount();
  return { html: `<p><b>Free for everyone:</b> home values and rents (Zillow), listings and the market (Realtor.com), forecasts, mortgage rates, the 10-year Treasury and the Fed funds rate, and market reports. Ask the Atlas charts and downloads of free data are free too.</p>` +
    `<p><b>★ Premium</b> (${esc(price)}): ${n} government data points (income, jobs, people and migration, schools, natural hazards, household debt, health and life expectancy, recession odds and more), outlook scores, top markets, buy-or-rent answers, the deal analyzer, neighborhoods and printable reports. In Ask the Atlas: several data points on one chart, and downloads of Premium data.</p>` +
    `<p class="ask-note">On the map, 🔒 marks Premium data points.${member ? ' You have Premium, so everything is open for you.' : ''}</p>` +
    `<div class="ask-acts"><a class="ask-act" href="/premium/">See what's in Premium</a>${member ? '' : '<button type="button" class="ask-act" data-signin="">Sign up / Sign in</button>'}</div>` };
}
// A place's history for one data point: a small chart, the story in words, and buttons to download the chart or its numbers.
async function chartAnswer(c, k, u) {
  const { level, id } = c;
  if (level === 'zip' && !D.zip[id]) await loadZipState(c.st[0]);
  const p = D[level] && D[level][id];
  if (!p) return fallback(u);
  if (!levelHas(k, level)) {
    if (levelHas(k, 'us') && M[k].national) return chartAnswer({ level: 'us', id: 'US' }, k, u);
    return { k, html: `<p>I don't have <b>${esc(M[k].l.toLowerCase())}</b> for ${esc(nm(level, id))}.${M[k].none && level === 'state' ? ' ' + esc(M[k].none) : ''}</p>` + chips([`Tell me about ${nm(level, id)}`]) };
  }
  if (locked(k)) return premiumAnswer(k);
  if (k === 'vs_m2') { // one row per investment for a start year (its history is not a line over time)
    const B = beatM(), ys = Object.keys(B.y || {}), y0 = (u.nq.match(/\b(?:since|from|after|in) ((?:19|20)\d\d)\b/) || [])[1], dp = (u.nq.match(/\b(5|10|20)\W*(?:percent )?down\b/) || [])[1], y = ys.includes(y0) ? y0 : vmY();
    if (dp && B.down) vmDown = dp;
    const r = (B.y || {})[y] && vmRow(y);
    if (!r) return { k, html: '<p>Those numbers are not available right now.</p>' };
    vmYear = y;
    return { k, html: `<p class="ask-h">${esc(M[k].l)}</p><p>Average growth per year since the start of ${y}, to the end of ${B.end}. The money supply grew <b class="ask-big">${fmt(r[0], 'pct')}</b> a year${vmCpi(y) != null ? ` and everyday prices (CPI) <b>${fmt(vmCpi(y), 'pct')}</b>` : ''}.</p><p>${VM.map((l, i) => i && r[i] != null ? `${i > 3 ? 'Home: ' + esc(l.toLowerCase()) : esc(l)}: <b>${vmPct(r, i, y)}</b> (${vmGap(vmDiff(r, i, y))})` : '').filter(Boolean).join('<br>')}</p>${vmStar(3, y) ? `<p class="ask-note">${vmStarNote()}</p>` : ''}` +
      `<p class="ask-note">In brackets: points above or below the money supply. Homes are the typical US home; the mortgage is ${vmDown}% down${vmDown === '20' ? '' : ', with mortgage insurance'}; rent is after 35% for costs. Past results, not a forecast and not advice.</p><div class="ask-acts"><button type="button" class="ask-act" data-l="us" data-i="US" data-k="vs_m2">Open the full chart</button></div>` };
  }
  let s = null;
  try { s = seriesFor(k, await loadHist(level, id), p); } catch (e) { s = null; }
  const where = level === 'us' ? 'the US' : nm(level, id);
  const btns = `<div class="ask-acts"><button type="button" class="ask-act" data-dl="png" data-l="${level}" data-i="${esc(id)}" data-k="${k}">Download chart (PNG)</button>` +
    `<button type="button" class="ask-act" data-dl="csv" data-l="${level}" data-i="${esc(id)}" data-k="${k}">Download data (CSV)</button>` +
    `<button type="button" class="ask-act" data-l="${level}" data-i="${esc(id)}" data-k="${k}">Open the full chart</button></div>`;
  let ks = s ? Object.keys(s).filter(x => s[x] != null && isFinite(s[x])).sort() : [];
  const since = (u.nq.match(/\b(?:since|from|after) ((?:19|20)\d\d)\b/) || [])[1], lastN = (u.nq.match(/\b(?:last|past) (\d{1,2}) years\b/) || [])[1];
  const from = since || (lastN && ks.length ? String(+ks[ks.length - 1].slice(0, 4) - +lastN) : null);
  if (from) { const f = ks.filter(x => x.slice(0, 4) >= from); if (f.length >= 2) ks = f; }
  if (ks.length < 2) {
    const v = val(level, id, k);
    return { k, html: `<p>${esc(M[k].l)} in ${plBtn(level, id, k, where)}: <b class="ask-big">${fv(k, v)}</b></p><p class="ask-note">There is only one value so far, so there is no history to chart yet. ${esc(M[k].i)}</p>` + btns };
  }
  const vals = ks.map(x => s[x]), a = vals[0], b = vals[vals.length - 1];
  const hi = ks[vals.indexOf(Math.max(...vals))], lo = ks[vals.indexOf(Math.min(...vals))];
  const lab = x => x.length === 4 ? x : ymLabel(x);
  const pctLike = /^pct/.test(M[k].f) || M[k].d || /_yoy$|_pct$|_growth$/.test(k);
  const chg = pctLike ? `${b - a >= 0 ? 'up' : 'down'} ${Math.abs(b - a).toFixed(2).replace(/\.?0+$/, '')} percentage points`
    : a ? `${b >= a ? 'up' : 'down'} ${fmt(Math.abs(b / a - 1) * 100, 'pct')}` : '';
  const say = `<p>${scopeName(k) ? plBtn(level, id, k, M[k].l) : `${esc(M[k].l)} in ${plBtn(level, id, k, where)}`} went from <b>${fv(k, a)}</b> (${esc(lab(ks[0]))}) to <b>${fv(k, b)}</b> (${esc(lab(ks[ks.length - 1]))})${chg ? `, ${chg}` : ''}. ` +
    `Highest: ${fv(k, s[hi])} (${esc(lab(hi))}); lowest: ${fv(k, s[lo])} (${esc(lab(lo))}).</p>`;
  const art = saveArt({ title: `${M[k].l} · ${where}`, k, lines: [{ name: shortLabel(k), k, s }], since: ks[0].slice(0, 4) > Object.keys(s).sort()[0].slice(0, 4) ? ks[0].slice(0, 4) : null });
  return { k, html: `<p class="ask-h">${esc(M[k].l)} · ${esc(scopeName(k) || (level === 'us' ? 'United States' : nm(level, id)))}</p>` + say + multiChart(art) +
    `<p class="ask-note">Source: ${esc(src(k))}. The downloads show the full history; the PNG has the source and the site's name on it.</p>` + btns };
}
// "rent vs income", "home value and income", "mortgage rate compared to inflation": two different data points
function twoMetrics(u) {
  const strong = /\b(vs|versus|against|compared (to|with)|on top of)\b/.test(u.nq);
  const chartW = /\b(chart|charts|graph|plot|history|trend|over time|since (19|20)\d\d|together|same chart)\b/.test(u.nq);
  const listQ = (u.q.match(/,/g) || []).length >= 1;
  if (!strong && !chartW && !listQ) return null;
  if (/\b(where|which|cheapest|priciest|best|worst|top|list|rank|most|least|highest|lowest)\b/.test(u.nq)) return null;
  const parts = u.q.split(/[,;&+]/).map(norm).flatMap(x => x.split(/\b(?:vs|versus|against|compared (?:to|with)|and|with|plus|on top of|over)\b/)).map(x => x.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const pick = txt => {
    const ws = txt.split(' ').filter(w => w.length > 1 && (!QWORDS.has(w) || KEEP.has(w)) && !/^(chart|graph|plot|history|compare|show|same|one|together|in|since|\d+)$/.test(w));
    return ws.length ? (findMetric(ws, txt) || metricFromSearch(ws)) : null;
  };
  const ks = [...new Set(parts.map(pick).filter(Boolean))].slice(0, 4);
  return ks.length >= (strong || chartW ? 2 : 3) ? ks : null;
}
async function overlayAnswer(c, KS, u) {
  const { level, id } = c;
  if (level === 'zip' && !D.zip[id]) await loadZipState(c.st[0]);
  const p = D[level] && D[level][id];
  if (!p) return fallback(u);
  const lk = KS.find(locked); if (lk) return premiumAnswer(lk);
  if (typeof PREM === 'undefined' || !PREM.on) {
    const where = level === 'us' ? 'the US' : nm(level, id);
    return { k: KS[0], html: `<p>🔒 Putting several data points on one chart (${esc(KS.map(k => shortLabel(k).toLowerCase()).join(', '))}) is a <b>★ Premium</b> extra: $12 a month or $120 a year (2 months free).</p>` +
      `<p class="ask-note">You can still see each one on its own chart for free (free data only):</p>` + chips(KS.filter(k => !isPrem(k)).slice(0, 4).map(k => `Chart of ${shortLabel(k).toLowerCase()} in ${where}`)) +
      `<div class="ask-acts"><button type="button" class="ask-act" data-signin="">Sign up / Sign in</button><a class="ask-act" href="/premium/">See what's in Premium</a></div>` };
  }
  // keep the place: leave out a data point it doesn't have (and say so), unless fewer than two are left
  // not all here: try the ZIP's county, then its metro area, then its state, then the US (the first with two or more)
  const tries = [[level, id]];
  if (level === 'zip' || level === 'county') { if (p.k && D.county[p.k]) tries.push(['county', p.k]); if (p.m && D.metro[p.m]) tries.push(['metro', p.m]); }
  if (p.s && D.state && D.state[p.s] && level !== 'state') tries.push(['state', p.s]);
  tries.push(['us', 'US']);
  const natl = k => M[k].national && levelHas(k, 'us');
  const has2 = l => KS.filter(k => levelHas(k, l) || natl(k)).length >= 2 && KS.some(k => levelHas(k, l) && !natl(k) || l === 'us');
  const hit = tries.find(([l, i]) => i && D[l] && D[l][i] && has2(l));
  const [L, I] = hit || [level, id];
  const moved = L !== level || I !== id;
  if (!hit) { const miss = KS.filter(k => !levelHas(k, level)); return { k: KS[0], html: `<p>I don't have ${(miss.length ? miss : KS).map(k => `<b>${esc(M[k].l.toLowerCase())}</b>`).join(' or ')} for ${esc(nm(level, id))}${level === 'zip' ? ', its county or its metro area' : ''}, so I can't put them on one chart.</p>` + chips(KS.filter(k => levelHas(k, level)).slice(0, 2).map(k => `Chart of ${shortLabel(k).toLowerCase()} in ${nm(level, id)}`)) }; }
  const movedNote = moved ? `<p class="ask-note">${esc(nm(level, id))} doesn't have ${esc(KS.filter(k => !levelHas(k, level) && !natl(k)).map(k => M[k].l.toLowerCase()).join(', '))}, so this chart is for ${esc(L === 'us' ? 'the United States' : nm(L, I))}.</p>` : '';
  const h = await loadHist(L, I).catch(() => ({}));
  const hUS = L !== 'us' && KS.some(k => natl(k) && !levelHas(k, L)) ? await loadHist('us', 'US').catch(() => ({})) : null;
  const lines = KS.map(k => {
    const us = hUS && natl(k) && !levelHas(k, L);
    return { name: shortLabel(k), k, us, s: seriesFor(k, us ? hUS : h, us ? D.us.US : D[L][I]) || {} };
  }).filter(l => Object.keys(l.s).length > 1);
  const missing = KS.filter(k => !lines.some(l => l.k === k));
  if (lines.length < 2) return { k: KS[0], html: `<p>I don't have the history of ${KS.map(k => `<b>${esc(M[k].l.toLowerCase())}</b>`).join(' and ')} for ${esc(nm(L, I))}.</p>` };
  const since = (u.nq.match(/\b(?:since|from|after) ((?:19|20)\d\d)\b/) || [])[1];
  const where = L === 'us' ? 'United States' : nm(L, I);
  const art = saveArt({ title: `${lines.map(l => M[l.k].l).join(', ')} · ${where}`, lines, since, own: true });
  lines.forEach(l => { const ks = Object.keys(l.s).sort(); l.name = `${shortLabel(l.k)}${l.us ? ', US' : ''} (${fmtV(l.k, l.s[ks[ks.length - 1]])})`; });
  const k1 = lines[0].k, k2 = lines[1].k;
  return { k: k1, html: `<p class="ask-h">${esc(lines.map(l => shortLabel(l.k)).join(' · '))} · ${plBtn(L, I, k1, where)}</p>` + movedNote + multiChart(art) +
    `<p class="ask-note">${lines.length === 2 ? 'Each line has its own scale: the left labels are for the first, the right labels for the second. The legend shows each one\'s latest value.' : ''}` +
    `${missing.length ? ` No history here for ${esc(missing.map(k => M[k].l).join(', '))}.` : ''} Sources: ${esc([...new Set(lines.map(l => src(l.k)))].join('; '))}.</p>` +
    `<div class="ask-acts"><button type="button" class="ask-act" data-ov="${k2}" data-l="${L}" data-i="${esc(I)}" data-k="${k1}">Open ${lines.length > 2 ? 'the first two' : 'both'} on the full chart</button>` +
    `<button type="button" class="ask-act" data-art="${art.id}" data-fmt="png">Download chart (PNG)</button><button type="button" class="ask-act" data-art="${art.id}" data-fmt="csv">Download data (CSV)</button></div>` };
}
// A download is for members when any data point in it is ★ Premium (like the map's own downloads).
function dlLocked(b) {
  if (typeof PREM !== 'undefined' && PREM.on) return false;
  const a = b.dataset.art != null ? ARTS[+b.dataset.art] : null;
  const ks = a ? a.lines.map(l => l.k || a.k) : [b.dataset.k];
  return ks.some(k => !k || isPrem(k));
}
// Charts drawn in an answer are kept here (by number) so their download buttons and timeframe buttons can use them later.
const ARTS = [];
function saveArt(a) {
  a.id = ARTS.length;
  // one row per date that any line has; "since 2015" / "last 5 years" trims the start
  a.full = [...new Set(a.lines.flatMap(l => Object.keys(l.s)))].filter(x => a.lines.some(l => l.s[x] != null && isFinite(l.s[x]))).sort();
  a.ks = a.full;
  // several data points: start where they all have numbers (a 1971 mortgage rate next to a 2008 home value starts in 2008)
  if (a.own) { const st = a.lines.map(l => Object.keys(l.s).filter(x => l.s[x] != null).sort()[0]).sort().pop(); const f = a.full.filter(x => x.slice(0, 4) >= st.slice(0, 4)); if (f.length >= 2) a.ks = f; }
  if (a.since) { const f = a.full.filter(x => x.slice(0, 4) >= a.since); if (f.length >= 2) a.ks = f; }
  ARTS.push(a);
  return a;
}
const COLORS = ['#1e40af', '#b45309', '#047857', '#9d174d'];
const tOf = x => +x.slice(0, 4) + (x.length > 4 ? (+x.slice(5, 7) - 1) / 12 : 0);
// short labels for the axis: $490K, $1.2M, 7.2%
function axisV(k, v) {
  const t = fmtV(k, v);
  if (/^[−-]?\$/.test(t)) { const a = Math.abs(v), sg = v < 0 ? '−' : ''; return a >= 1e6 ? `${sg}$${+(a / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M` : a >= 1e4 ? `${sg}$${Math.round(a / 1e3)}K` : a >= 1e3 ? `${sg}$${+(a / 1e3).toFixed(1)}K` : t; }
  return t.length > 8 ? String(+v.toFixed(1)) : t;
}
const nice = raw => { const p = Math.pow(10, Math.floor(Math.log10(raw || 1))), n = raw / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p; };
// round grid values covering mn..mx in n steps
function ticks(mn, mx, n = 4) {
  if (mn === mx) { mn -= Math.abs(mn) * 0.05 || 1; mx += Math.abs(mx) * 0.05 || 1; }
  let st = nice((mx - mn) / n), lo = Math.floor(mn / st) * st;
  for (let i = 0; i < 6 && lo + st * n < mx - 1e-9; i++) { st = nice(st * 1.05); lo = Math.floor(mn / st) * st; }
  return { lo, hi: lo + st * n, list: Array.from({ length: n + 1 }, (_, i) => lo + st * i) };
}
// The chart in an answer: real axes (values left, and right for a second line; years along the bottom) and timeframe buttons.
// One unit (one data point, or several places): one shared scale. Two data points: one scale on each side.
// Three or four data points: each line as its % change since the first year shown, so they share one axis.
function multiChart(a, W = 380, H = 172) {
  const ks = a.ks, n = a.lines.length;
  const mode = !a.own ? 'shared' : n === 2 ? 'dual' : 'index';
  const T = 10, B = 22, L = 46, R = mode === 'dual' ? 46 : 12, PW = W - L - R, PH = H - T - B;
  const t0 = tOf(ks[0]), t1 = tOf(ks[ks.length - 1]) || t0 + 1;
  const xs = x => L + PW * (tOf(x) - t0) / ((t1 - t0) || 1);
  const vis = l => ks.filter(x => l.s[x] != null && isFinite(l.s[x]));
  // the numbers each line draws (index mode: % change from its first value shown)
  const drawn = a.lines.map(l => { const kk = vis(l); if (mode !== 'index') return kk.map(x => [x, l.s[x]]); const b = kk.length ? l.s[kk[0]] : null; return b ? kk.map(x => [x, (l.s[x] / b - 1) * 100]) : []; });
  const span = arr => { const v = arr.map(p => p[1]); return [Math.min(...v), Math.max(...v)]; };
  const allV = drawn.flat();
  const sc = [];
  if (mode === 'dual') drawn.forEach(d => { const [mn, mx] = span(d); sc.push(ticks(mn, mx)); });
  else { const [mn, mx] = span(allV); const tk = ticks(mn, mx); drawn.forEach(() => sc.push(tk)); }
  const ys = (j, v) => T + PH * (1 - (v - sc[j].lo) / ((sc[j].hi - sc[j].lo) || 1));
  const lab = (j, v) => mode === 'index' ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(+v.toFixed(Math.abs(v) < 10 ? 1 : 0))}%` : axisV(a.lines[j].k || a.k, v);
  let svg = `<svg class="ask-chart" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" font-family="Segoe UI, Helvetica, Arial, sans-serif" role="img" aria-label="${esc(a.title)}"><rect width="${W}" height="${H}" fill="#ffffff"/>`;
  // grid and value labels
  sc[0].list.forEach((v, i) => {
    const y = ys(0, v).toFixed(1);
    svg += `<line x1="${L}" x2="${W - R}" y1="${y}" y2="${y}" stroke="#e5e7eb"/>`;
    svg += `<text x="${L - 5}" y="${+y + 3}" font-size="9.5" fill="${mode === 'dual' ? COLORS[0] : '#6b7280'}" text-anchor="end">${esc(lab(0, v))}</text>`;
    if (mode === 'dual') svg += `<text x="${W - R + 5}" y="${+y + 3}" font-size="9.5" fill="${COLORS[1]}">${esc(lab(1, sc[1].list[i]))}</text>`;
  });
  if (mode === 'index' && sc[0].lo < 0 && sc[0].hi > 0) svg += `<line x1="${L}" x2="${W - R}" y1="${ys(0, 0).toFixed(1)}" y2="${ys(0, 0).toFixed(1)}" stroke="#9ca3af"/>`;
  // years along the bottom
  const yrs = t1 - t0, stp = yrs <= 3 ? 1 : yrs <= 7 ? 1 : yrs <= 14 ? 2 : yrs <= 35 ? 5 : 10;
  for (let y = Math.ceil(t0 / stp) * stp; y <= t1 + 1e-9; y += stp) {
    const x = (L + PW * (y - t0) / ((t1 - t0) || 1)).toFixed(1);
    svg += `<line x1="${x}" x2="${x}" y1="${T + PH}" y2="${T + PH + 4}" stroke="#9ca3af"/><text x="${x}" y="${H - 6}" font-size="9.5" fill="#6b7280" text-anchor="middle">${y}</text>`;
  }
  svg += `<line x1="${L}" x2="${W - R}" y1="${T + PH}" y2="${T + PH}" stroke="#9ca3af"/>`;
  drawn.forEach((d, j) => {
    const path = d.map(([x, v], i) => `${i ? 'L' : 'M'}${xs(x).toFixed(1)},${ys(j, v).toFixed(1)}`).join('');
    if (path) svg += `<path d="${path}" fill="none" stroke="${COLORS[j]}" stroke-width="2" stroke-linejoin="round"/>`;
  });
  svg += '</svg>';
  a.svg = svg;
  const legend = n > 1 ? `<div class="ask-legend">${a.lines.map((l, j) => `<span><i style="background:${COLORS[j]}"></i>${esc(l.name)}</span>`).join('')}</div>` : '';
  const yrsAll = tOf(a.full[a.full.length - 1]) - tOf(a.full[0]);
  const rngs = [['5', '5Y'], ['10', '10Y'], ['20', '20Y'], ['all', 'All']].filter(([r]) => r === 'all' || yrsAll > +r);
  const cur = a.rng || (ks.length === a.full.length ? 'all' : '');
  const btns = rngs.length > 1 ? `<div class="ask-rng" role="group" aria-label="Timeframe">${rngs.map(([r, t]) => `<button type="button" data-rng="${r}" data-art-id="${a.id}" class="${cur === r ? 'on' : ''}">${t}</button>`).join('')}` +
    `<span>${esc(ks[0].length > 4 ? ymLabel(ks[0]) : ks[0])} – ${esc(ks[ks.length - 1].length > 4 ? ymLabel(ks[ks.length - 1]) : ks[ks.length - 1])}</span></div>` : '';
  const note = mode === 'index' ? `<p class="ask-note ask-idx">Each line shows its % change since ${esc(ks[0].slice(0, 4))}, so data points in different units share one scale; the legend has each one's latest value.</p>` : '';
  return `<div class="ask-cw" data-art-wrap="${a.id}">${svg}${legend}${btns}${note}</div>`;
}
function setRange(a, r) {
  a.rng = r;
  const last = tOf(a.full[a.full.length - 1]);
  const f = r === 'all' ? a.full : a.full.filter(x => tOf(x) >= last - +r);
  a.ks = f.length >= 2 ? f : a.full;
  const el = document.querySelector(`[data-art-wrap="${a.id}"]`);
  if (el) el.outerHTML = multiChart(a);
}
function downloadArt(a, fmtName) {
  const file = a.title.replace(/[^\w\s.-]+/g, '').replace(/\s+/g, ' ').trim();
  if (fmtName === 'csv') {
    saveCsv(a.title, [[a.ks[0] && a.ks[0].length === 4 ? 'Year' : 'Month', ...a.lines.map(l => l.k ? M[l.k].l : l.name)],
      ...a.ks.map(x => [x, ...a.lines.map(l => rawV(l.k || a.k, l.s[x]))]), [],
      [`Source: ${[...new Set(a.lines.map(l => src(l.k || a.k)))].join('; ')}`], ...csvFoot([])]);
    return;
  }
  const W = 760, H = 300, TOP = 64, BOT = 70, S = 2;
  const big = a.svg.replace(/viewBox="0 0 (\d+) (\d+)"/, 'viewBox="0 0 $1 $2" width="' + W + '" height="' + H + '"');
  const img = new Image();
  img.onload = () => {
    const c = document.createElement('canvas'); c.width = W * S; c.height = (H + TOP + BOT) * S;
    const g = c.getContext('2d'); g.scale(S, S);
    const font = '"Inter", "Segoe UI", system-ui, sans-serif';
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H + TOP + BOT);
    g.fillStyle = '#1e40af'; g.font = `700 18px ${font}`; g.fillText(a.title.slice(0, 90), 18, 30);
    let x = 18; g.font = `600 12.5px ${font}`;
    a.lines.forEach((l, j) => { g.fillStyle = COLORS[j]; g.fillRect(x, 44, 14, 4); g.fillStyle = '#111827'; g.fillText(l.name, x + 20, 50); x += 30 + g.measureText(l.name).width; });
    g.drawImage(img, 0, TOP, W, H);
    g.fillStyle = '#6b7280'; g.font = `11px ${font}`;
    g.fillText(('Source: ' + [...new Set(a.lines.map(l => src(l.k || a.k)))].join('; ')).slice(0, 140), 18, TOP + H + 20);
    g.fillStyle = '#1e40af'; g.font = `700 13px ${font}`; g.fillText('Open Housing Atlas · openhousingatlas.com', 18, TOP + H + 46);
    c.toBlob(b => { const el = document.createElement('a'); el.href = URL.createObjectURL(b); el.download = file + '.png'; document.body.appendChild(el); el.click(); el.remove(); setTimeout(() => URL.revokeObjectURL(el.href), 2000); }, 'image/png');
  };
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(big);
}
const EXAMPLES = ['Tell me about Austin', 'Compare Denver vs Salt Lake City', 'Where can I afford a home on $90K?', 'Cheapest metros in Texas', 'Where are prices rising fastest?', 'Is Boise overvalued?',
  'Should I buy or rent in Seattle?', 'Highest rental yield in Florida under $300K', "Is it a buyer's market in Dallas?", 'Best schools near Austin', 'Where are people moving to?', "What's the mortgage rate?",
  'Chart of rent in Denver since 2015', 'Download mortgage rate history', 'Rent vs income in Austin', 'Home value, rent and income in Boise since 2010', 'Compare home values in Miami and Tampa', 'Is household debt free or Premium?', 'Healthiest counties in Colorado', 'What is cap rate?'];
const chips = list => `<div class="ask-chips">${list.map(x => `<button type="button" class="ask-chip" data-q="${esc(x)}">${esc(x)}</button>`).join('')}</div>`;
function help() {
  const visitor = typeof PREM !== 'undefined' && PREM.keys.size && !PREM.on;
  return { html: `<p>Ask a question about US housing in plain English. I answer from this map's data (Zillow, Realtor.com, Census, HUD, FEMA, CDC, the Fed and more), and I can download charts for you. Try one of these:</p>` + chips(EXAMPLES) +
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
  if (v == null && isFmr(k) && level === 'zip' && D.county[D.zip[id].k]) { // HUD sets rents by ZIP code only in some areas
    const cn = nm('county', D.zip[id].k), sz = S8_SIZES[+k[4]].toLowerCase();
    return { html: `<p><b>Data not available for ${esc(nm(level, id))}.</b> HUD doesn't set a separate rent for this ZIP code. Its county's HUD rent applies.</p>` + chips([`${sz} HUD rent in ${cn}`]), k };
  }
  if (v == null) return { html: `<p>I don't have <b>${esc(M[k].l.toLowerCase())}</b> for ${esc(nm(level, id))}.${M[k].none && level === 'state' ? ' ' + esc(M[k].none) : ''}${(() => { const ls = ['state', 'metro', 'county', 'zip'].filter(l => levelHas(k, l)); return ls.length ? ` It is published for ${ls.map(l => lv(l, 2)).join(', ')}.` : ''; })()}</p>` + chips([`Tell me about ${m.text}`]), k };
  const us = level === 'us' ? null : usv(k), rk = L === 'us' ? '' : rankOf(L, k, I);
  const sv = L === 'county' || L === 'metro' || L === 'zip' ? (() => { const st = Object.entries(D.state).find(([, p]) => p.s === D[L][I].s); return st ? [st[1].n, st[1].v[k]] : null; })() : null;
  const cmp = [us != null ? `US: ${fv(k, us)}` : '', sv && sv[1] != null ? `${sv[0]}: ${fv(k, sv[1])}` : '', rk].filter(Boolean).join(' · ');
  const extra = k === 'overvalued' ? `<p>That is ${verdict.overvalued(v)}.</p>` : k === 'market_heat' ? `<p>That is ${verdict.heat(v)}.</p>` : '';
  return { html: `<p>${esc(M[k].l)} in ${plBtn(L, I, k)}${L !== level ? ` (the county of ${esc(nm(level, id))})` : ''}: <b class="ask-big">${fv(k, v)}</b></p>${askS8 && isFmr(k) && v > 0 && !locked(k) ? `<p>Section 8 limit (estimate): <b>${s8Text(v)}</b> a month.</p>` : ''}${extra}${cmp ? `<p class="ask-note">${esc(cmp)}</p>` : ''}<p class="ask-note">${esc(M[k].i)}</p><div class="ask-acts">${mapBtn(k, L === 'zip' ? 'county' : L)}</div>`, k };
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
  // the same place typed twice ("91326 with 91326") is shown once
  const seen = new Set(), twice = [];
  const ps = list.filter(x => x.c.level !== 'city' && D[x.c.level] && D[x.c.level][x.c.id]).filter(x => {
    const key = x.c.level + ':' + x.c.id;
    if (seen.has(key)) { twice.push(nm(x.c.level, x.c.id)); return false; }
    seen.add(key); return true;
  });
  const dupNote = twice.length ? `<p class="ask-note">${esc([...new Set(twice)].join(', '))} was listed more than once, so it is shown once.</p>` : '';
  if (ps.length < 2) return twice.length ? { html: `<p>That's the same place twice: ${esc(twice[0])}. Name at least two different places to compare.</p>` + chips([`Tell me about ${twice[0]}`]) } : fallback(u);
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
  const ck = keys[0] && !locked(keys[0]) ? keys[0] : 'hv';
  const lines = [];
  for (const { c } of ps) {
    try { const sr = seriesFor(ck, await loadHist(c.level, c.id), D[c.level][c.id]); if (sr && Object.keys(sr).length > 1) lines.push({ name: nm(c.level, c.id), s: sr }); } catch (e) {}
  }
  const since = (u.nq.match(/\b(?:since|from|after) ((?:19|20)\d\d)\b/) || [])[1];
  const art = lines.length >= 2 ? saveArt({ title: `${M[ck].l}: ${lines.map(l => l.name).join(' vs ')}`, k: ck, lines, since }) : null;
  return { html: lead + dupNote + `<div class="ask-scroll"><table class="ask-t ask-cmp"><thead><tr><th></th>${head}</tr></thead><tbody>${body}</tbody></table></div>` +
    (art ? `<p class="ask-h" style="margin-top:6px">${esc(M[ck].l)} over time</p>` + multiChart(art) : '') +
    `<div class="ask-acts"><button type="button" class="ask-act" data-cmp="${esc(JSON.stringify(ps.map(({ c }) => [c.level, c.id])))}" data-k="${ck}">Compare them with charts</button>` +
    (art ? `<button type="button" class="ask-act" data-art="${art.id}" data-fmt="png">Download chart (PNG)</button><button type="button" class="ask-act" data-art="${art.id}" data-fmt="csv">Download data (CSV)</button>` : '') + '</div>' +
    (art ? `<p class="ask-note">Ask “compare rent in Austin and Denver since 2015” to chart another data point.</p>` : ''), k };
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
.ask-chart { width: 100%; height: auto; display: block; margin: 2px 0 6px; background: var(--panel); border-radius: 10px; }
.ask-rng { display: flex; align-items: center; gap: 4px; margin: 0 0 6px; font-size: 11.5px; color: var(--muted); }
.ask-rng button { border: 1px solid var(--line); background: var(--panel); color: inherit; border-radius: 999px; padding: 2px 9px; font: inherit; font-weight: 600; cursor: pointer; }
.ask-rng button.on { background: #1e40af; border-color: #1e40af; color: #fff; }
.ask-rng span { margin-left: auto; }
.ask-legend { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 12px; color: var(--muted); margin: -2px 0 6px; }
.ask-legend i { display: inline-block; width: 12px; height: 3px; border-radius: 2px; margin-right: 5px; vertical-align: middle; }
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
  // downloads work like the map's: free data downloads for everyone, ★ Premium data for members
  box.querySelectorAll('[data-dl], [data-art]').forEach(b => { if (dlLocked(b)) b.textContent = '★ ' + b.textContent + ' · Premium'; });
  log.scrollTo({ top: Math.max(0, box.offsetTop - 50), behavior: 'smooth' }); // (only the answer list scrolls, never the page)
}
async function onClick(e) {
  const t = e.target.closest('button'); if (!t) return;
  if (t.dataset.q) { ask(t.dataset.q); return; }
  if ('signin' in t.dataset) { // the same sign-up / sign-in window as the corner button (no trip to the Premium page)
    if (window.OHA_ACCOUNT && OHA_ACCOUNT.openSignin) OHA_ACCOUNT.openSignin(); else location.href = '/premium/?signin';
    return;
  }
  if ((t.dataset.dl || t.dataset.art) && dlLocked(t)) {
    const box = t.closest('.ask-a');
    if (box && !box.querySelector('.ask-sumnote')) t.closest('.ask-acts').insertAdjacentHTML('afterend', '<p class="ask-note ask-sumnote">★ This chart uses Premium data, so its downloads are for members. Downloads of free data are free. <button type="button" class="ask-link" data-signin="">Sign up / Sign in</button> · <a href="/premium/">See Premium</a></p>');
    return;
  }
  if (t.dataset.dl) { downloadFor(t.dataset.l, t.dataset.i, t.dataset.k, t.dataset.dl, t); return; }
  if (t.dataset.rng) { const a = ARTS[+t.dataset.artId]; if (a) setRange(a, t.dataset.rng); return; }
  if (t.dataset.art) { const a = ARTS[+t.dataset.art]; if (a) downloadArt(a, t.dataset.fmt); return; }
  if (t.dataset.ov) {
    const level = t.dataset.l, id = t.dataset.i, p = D[level] && D[level][id]; if (!p || !M[t.dataset.k]) return;
    if (ui.level !== level) setLevel(level);
    setMetric(t.dataset.k); overlayKey = t.dataset.ov; close();
    if (level === 'us') openDetail('us', 'US'); else pick({ level, id, label: placeName(level, p), st: p.s });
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
async function downloadFor(level, id, k, kind, btn) {
  if (!M[k] || locked(k)) return;
  const old = btn.textContent; btn.textContent = 'Preparing…'; btn.disabled = true;
  try {
    if (level === 'zip' && !D.zip[id]) { await loadZipIndex(); const z = index.find(x => x.level === 'zip' && x.id === id); if (z) await loadZipState(z.st); }
    const p = D[level] && D[level][id]; if (!p) return;
    if (ui.level !== level) setLevel(level);
    setMetric(k);
    chartRange = 'all';
    if (level === 'us') await openDetail('us', 'US'); else pick({ level, id, label: placeName(level, p), st: p.s });
    // wait until the place's chart is drawn (its history loads first)
    for (let i = 0; i < 60; i++) {
      if (openPlace && openPlace.level === level && openPlace.id === id && hist && ui.metric === k && document.querySelector('#chart svg')) break;
      await new Promise(r => setTimeout(r, 150));
    }
    if (kind === 'png') exportChart(); else csvDownload('chart');
  } finally { btn.textContent = old; btn.disabled = false; }
}
// for testing from the console: askAtlas('Is Boise overvalued?') returns the answer
window.askAtlas = async q => { const a = await answer(q); return a; };
setup();
})();
