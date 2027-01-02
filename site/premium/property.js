// Open Housing Atlas Premium: a specific home, inside the Deal analyzer. What is it worth, and is its asking price fair?
// The visitor types the home's address or pastes a listing link (only its text is read, for the address and ZIP code: the listing site is never
// opened) or types a ZIP code, and types the facts on the listing. The estimate uses those facts and government data only:
//  1. the home's last sale, grown with FHFA's home price index for the ZIP code (its county's where the ZIP has none),
//     and this site's own forecast for the year FHFA hasn't published yet;
//  2. up to 3 similar homes that sold nearby (typed in): their price per square foot times this home's size.
// Rent and monthly costs come from the Deal analyzer (deal.js), so the two tools always agree.
// Asking prices and days listed in the ZIP (Realtor.com) are free on the map: shown apart, never used in the estimate.
// Uses the page's helpers: brFind, brHist, brMeta, brModel, loadHist, esc, k$, sm$, pmt30, dlBasic, dlDefaults, dlRent, dlClose, dlCalc, dlGrowth.

let cpTake = null, cpSale = null; // cpTake: look up what's in the box; cpSale: the last sale the estimate could use {y, p}
let cpLast = null; // the last estimate drawn: {e, co, x, A}, for the printable report
let cpPlace = null, cpModel = null, cpFree = null, cpCty = null, cpZip = '', cpTok = 0;
const cpEl = id => document.getElementById(id);
const cpNum = s => { const x = parseFloat(String(s || '').replace(/[$,\s]/g, '')); return isFinite(x) && x >= 0 ? x : null; };

// Shown while records are being fetched
const cpLoading = (t, s) => `<div class="ld" role="status"><i class="ld-spin" aria-hidden="true"></i><b>${t}</b><p>${s}</p><div class="ld-bar"></div><div class="ld-bar"></div><p class="ld-late">Still working. Some counties’ records answer slowly.</p></div>`;
const CP_WAIT = ['Looking up this home…', 'Getting its public records, nearby sales and local prices. This usually takes a few seconds.'];

// The address and ZIP code written inside a Zillow, Redfin, Realtor.com or Homes.com link (or a typed address)
function cpParse(raw) {
  const s = String(raw || '').trim();
  if (/^\d{5}$/.test(s)) return { zip: s, addr: '' };
  let path = null;
  try { const u = new URL(/^https?:\/\//i.test(s) ? s : 'https://' + s); if (/\.[a-z]{2,}$/i.test(u.hostname) && u.pathname.length > 1) path = decodeURIComponent(u.pathname); } catch (e) { }
  if (path == null) { // a typed address: the ZIP code is the last 5 digits (never the house number at the start)
    const m = [...s.matchAll(/\b(\d{5})(?:-\d{4})?\b/g)].filter(x => x.index > 0).pop();
    return { zip: m ? m[1] : '', addr: /[a-z]/i.test(s) ? s : '' };
  }
  const segs = path.split('/').filter(Boolean);
  const words = x => x.replace(/[-_+]+/g, ' ').replace(/\s+/g, ' ').trim();
  for (const g of segs) {
    const z = g.match(/^(.+?)[-_](\d{5})(?:-\d{4})?(?:[-_]M[\d-]+)?(?:_rb)?$/i); // …-CO-80516, …_CA_91324_M12345-67890
    if (z && /\d/.test(z[1]) && /[a-z]/i.test(z[1])) return { zip: z[2], addr: words(z[1]) };
  }
  const a = segs.find(g => /^\d+[a-z]?[-_].*[a-z]/i.test(g));
  return { zip: '', addr: a ? words(a) : '' };
}

// ---- The home's facts from free public records: Los Angeles County's parcel service (its terms allow commercial use).
// California resets a home's tax value to its price when it sells, then raises it by a set factor (2% at most) a year, so the
// price can be worked back from the tax value and the year it was set. Never exact for family transfers or after building work.
const CP_LA = 'https://public.gis.lacounty.gov/public/rest/services/LACounty_Cache/LACounty_Parcel/MapServer/0/query?';
const CP_FACTOR = { 2004: 1.01867, 2010: 0.99763, 2011: 1.00753, 2014: 1.00454, 2015: 1.01998, 2016: 1.01525, 2021: 1.01036 };
const CP_SFX = { STREET: 'ST', AVENUE: 'AVE', AV: 'AVE', DRIVE: 'DR', ROAD: 'RD', LANE: 'LN', PLACE: 'PL', BOULEVARD: 'BLVD', COURT: 'CT', CIRCLE: 'CIR', TERRACE: 'TER', PARKWAY: 'PKWY', HIGHWAY: 'HWY', TRAIL: 'TRL' };
const CP_DIR = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W', N: 'N', S: 'S', E: 'E', W: 'W' };
let cpHist = null, cpAuto = null; // {comps, a}: the looked-up home and the homes sold nearby
async function cpAsk(p) {
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), 15000);
  try {
    const d = await fetch(CP_LA + new URLSearchParams(Object.assign({ returnGeometry: 'false', f: 'json' }, p)), { signal: ac.signal, credentials: 'omit' }).then(r => r.json());
    if (!d.features) throw new Error('no answer');
    return d.features.map(f => f.attributes);
  } finally { clearTimeout(t); }
}
function cpStreet(addr) { // "123 N Sample Street #4, Anytown" -> {no: '123', dir: 'N', w: ['SAMPLE', 'ST', …], unit: '4'}
  const s = String(addr || '').toUpperCase(), unit = (s.match(/(?:#|\b(?:APT|UNIT|STE)\b\.?)\s*#?\s*([A-Z0-9-]+)/) || [])[1] || '';
  const w = s.replace(/[^A-Z0-9 ]+/g, ' ').trim().split(/\s+/), no = /^\d+$/.test(w[0] || '') ? w.shift() : '';
  const dir = CP_DIR[w[0]] && w.length > 1 ? CP_DIR[w.shift()] : '';
  return { no, dir, unit, w: w.map(x => CP_SFX[x] || x) };
}
function cpPick(list, q) { // the parcel whose street name is what was typed
  const typed = q.w.join(' ') + ' ';
  const hit = list.filter(a => { const n = String(a.SitusStreet || '').toUpperCase().trim().split(/\s+/).map(x => CP_SFX[x] || x); a._full = n.join(' '); const core = n.length > 1 ? n.slice(0, -1).join(' ') : n[0]; return core && typed.startsWith(core + ' '); });
  let r = hit; const tight = f => { const k = r.filter(f); if (k.length) r = k; };
  tight(a => typed.startsWith(a._full + ' ')); if (q.dir) tight(a => String(a.SitusDirection || '').trim() === q.dir);
  if (q.unit) tight(a => String(a.SitusUnit || '').replace(/[^A-Z0-9]/gi, '').toUpperCase() === q.unit.replace(/-/g, ''));
  return r;
}
const cpSold = a => { // the price worked back from the tax value; null when it can't be
  const y = +a.Roll_LandBaseYear, v = (a.Roll_LandValue || 0) + (a.Roll_ImpValue || 0), roll = +a.Roll_Year;
  if (!y || y <= 1975 || v < 20000 || a.Roll_LandBaseYear !== a.Roll_ImpBaseYear || roll < y) return null;
  let f = 1; for (let k = y + 1; k <= roll; k++) f *= CP_FACTOR[k] || 1.02;
  // real prices are round ($785,000); a family transfer, a part sale or a deed on paper only leaves an odd number ($479,407)
  const p = v / f; return { price: Math.round(p / 100) * 100, year: y, round: Math.abs(p - Math.round(p / 500) * 500) <= 2.5 };
};
const CP_FIELDS = 'AIN,SitusHouseNo,SitusDirection,SitusStreet,SitusUnit,SitusAddress,SitusCity,SitusZIP,UseCode,Bedrooms1,Bathrooms1,SQFTmain1,YearBuilt1,EffectiveYear1,QualityClass1,Units1,Roll_Year,Roll_LandValue,Roll_ImpValue,Roll_LandBaseYear,Roll_ImpBaseYear,CENTER_LAT,CENTER_LON,Shape.STArea()';
async function cpFind(addr, zip) { // -> {a} the home, {many} or {} when it isn't there
  const q = cpStreet(addr); if (!q.no || !q.w.length) return {};
  const first = q.w[0].replace(/[^A-Z0-9]/g, '');
  const list = await cpAsk({ where: `SitusHouseNo='${q.no}' AND ` + (/^\d{5}$/.test(zip) ? `SitusZIP LIKE '${zip}%'` : `SitusStreet LIKE '${first}%'`), outFields: CP_FIELDS });
  const r = cpPick(list, q);
  return r.length === 1 ? { a: r[0] } : r.length ? { many: r.length } : {};
}
// Its earlier sales, from the county's yearly tax rolls back to 2006
const CP_ROLL = 'https://services.arcgis.com/RmCCgQtiZLDCtblq/arcgis/rest/services/Parcel_Data_', CP_ROLLS = ['2006_2010', '2011_2015', '2016_2020', '2021'];
async function cpPast(a) {
  const ain = String(a.AIN).replace(/\D/g, ''), got = await Promise.all(CP_ROLLS.map(t => {
    const ac = new AbortController(), k = setTimeout(() => ac.abort(), 6000);
    return fetch(`${CP_ROLL}${t}_Table/FeatureServer/0/query?` + new URLSearchParams({ where: `AIN='${ain}'`, outFields: 'RollYear,RecordingDate,Roll_LandValue,Roll_ImpValue,Roll_LandBaseYear,Roll_ImpBaseYear', returnGeometry: 'false', f: 'json' }), { signal: ac.signal, credentials: 'omit' })
      .then(r => r.json()).then(d => (d.features || []).map(f => f.attributes)).catch(() => []).finally(() => clearTimeout(k));
  }));
  const by = {}; for (const q of [...got.flat(), a].sort((m, n) => m.Roll_Year - n.Roll_Year || m.RollYear - n.RollYear)) { const s = cpSold(Object.assign({}, q, { Roll_Year: q.Roll_Year || q.RollYear })); if (s && !by[s.year]) by[s.year] = { y: cpYear(s.year, q.RecordingDate || (q === a ? a._rec : null)), p: s.price }; }
  return Object.values(by);
}
const CP_HU = ['0100', '0101', '0103', '0104'], cpHouse = u => CP_HU.includes(u); // a house; with a pool, with a pool and other extras, with a spa only
// The county files a sale under the tax year it starts to count in (July to June), so the real date comes from the yearly roll.
const cpYear = (base, rec, roll) => { const d = rec ? new Date(rec) : null; return d && rec >= Date.UTC(base - 1, 0, 1) && rec < Date.UTC(base, 11, 31) ? d.getUTCFullYear() : base === roll ? base - 1 : base; };
const cpKnown = {}; // dates already fetched, so the same home always gets the same answer
async function cpDates(ains, roll) { // {AIN: when its last deed was recorded}
  const all = ains.map(x => String(x).replace(/\D/g, '')).filter(Boolean), known = cpKnown[roll] = cpKnown[roll] || {}, ids = all.filter(x => !(x in known));
  const ac = new AbortController(), k = setTimeout(() => ac.abort(), 22000), parts = [];
  for (let i = 0; i < ids.length; i += 200) parts.push(ids.slice(i, i + 200));
  try {
    // (the service now and then stalls for a while: more requests go out after 1.5, 4 and 9 seconds, and the first answer wins)
    let done = false; const keep = go => Promise.any([0, 1500, 4000, 9000].map(w => new Promise((ok, no) => setTimeout(() => done ? no() : go().then(ok, no), w))));
    await Promise.all(parts.map(p => keep(() => fetch(`https://services.arcgis.com/RmCCgQtiZLDCtblq/arcgis/rest/services/Assessor%20Parcel%20Data%20Roll%20${+roll}/FeatureServer/0/query`, { method: 'POST', signal: ac.signal, credentials: 'omit',
      body: new URLSearchParams({ where: `AIN IN (${p.map(x => `'${x}'`).join(',')})`, outFields: 'AIN,RecordingDate', returnGeometry: 'false', f: 'json' }) })
      .then(r => r.json()).then(d => { if (!d.features) throw new Error('no answer'); return d; })).then(d => { p.forEach(x => { known[x] = null; }); d.features.forEach(q => { known[String(q.attributes.AIN).replace(/\D/g, '')] = q.attributes.RecordingDate; }); })));
    done = true;
  } catch (e) { /* no dates: the tax year is shown instead */ } finally { clearTimeout(k); }
  return Object.fromEntries(all.filter(x => known[x] != null).map(x => [x, known[x]]));
}
// Homes to compare with, chosen by the main rules appraisers follow: sold in the last 6 months, or up to 12 when there are too few
// (Fannie Mae Selling Guide B4-1.3-08 allows 12: closed sales in the same area, similar in type, size and rooms; older or farther ones only when there are too few, and then it's said).
// The months count back from the newest sale in the county's records, which come out once a year.
async function cpNearby(a) {
  const s = a.SQFTmain1, y = +a.Roll_Year, bd = a.Bedrooms1 || 0, use = cpHouse(a.UseCode) ? `UseCode IN (${CP_HU.map(u => `'${u}'`).join(',')})` : `UseCode='${String(a.UseCode).replace(/\W/g, '')}'`;
  if (!s || !a.CENTER_LAT) return [];
  for (const [mi, sz, strict] of [[1, 0.25, true], [2, 0.4, false]]) {
    const l = await cpAsk({ where: `${use} AND Roll_LandBaseYear IN ('${y - 1}','${y}') AND Roll_ImpBaseYear=Roll_LandBaseYear AND SQFTmain1 BETWEEN ${Math.round(s * (1 - sz))} AND ${Math.round(s * (1 + sz))}`,
      geometry: `${a.CENTER_LON},${a.CENTER_LAT}`, geometryType: 'esriGeometryPoint', inSR: 4326, distance: mi, units: 'esriSRUnit_StatuteMile', spatialRel: 'esriSpatialRelIntersects', outFields: CP_FIELDS });
    let c = l.filter(q => q.AIN !== a.AIN && (!strict || !bd || !q.Bedrooms1 || Math.abs(q.Bedrooms1 - bd) <= 1)).map(q => ({ q, sold: cpSold(q), s: q.SQFTmain1 })).filter(q => q.sold && q.sold.round).map(q => ({ p: q.sold.price, s: q.s, y: q.sold.year, at: String(q.q.SitusAddress || '').trim(), q: q.q }));
    if (c.length < 5 && strict) continue;
    const by = await cpDates(c.map(q => q.q.AIN), y);
    c.forEach(q => { const r = by[String(q.q.AIN).replace(/\D/g, '')], yr = cpYear(q.y, r); q.rec = r && r >= Date.UTC(q.y - 1, 0, 1) && r < Date.UTC(q.y, 11, 31) ? r : null; q.base = q.y; q.y = yr; });
    const top = Math.max(0, ...c.map(q => q.rec || 0));
    if (!top) c.forEach(q => { q.y = y - 1; }); // no dates came back: the newest tax year holds the same homes, those sold July to December before it
    let mo = 0; if (!top && strict) { const k = c.filter(q => q.base === y); mo = k.length >= 5 ? 6 : 18; if (mo === 6) c = k; }
    // 6 months at most; only when that leaves fewer than 5 homes, up to 12
    if (top && strict) for (mo of [6, 12]) { const k = c.filter(q => q.rec && q.rec > top - mo * 30.5 * 864e5); if (k.length >= 5 || mo === 12) { c = k; break; } }
    const ps = c.map(q => q.p / q.s).sort((m, n) => m - n), med = ps[ps.length >> 1];
    c = c.filter(q => q.p / q.s > med * 0.5 && q.p / q.s < med * 2); // family transfers and part sales
    if (c.length < 5 && strict) continue;
    c.forEach(q => { q.mi = Math.hypot((q.q.CENTER_LAT - a.CENTER_LAT) * 69, (q.q.CENTER_LON - a.CENTER_LON) * 57); });
    c.strict = strict; c.top = top || Date.UTC(y - 1, 11, 31); c.mo = mo; c.late = !top && c.length > 0; return c;
  }
  return [];
}
// The value from homes sold nearby. Each one's price is first adjusted to this home (size, lot, bathrooms, age, build quality,
// pool: how much each matters was learned from 6,900 real sales in 16 LA County ZIP codes), then the closest matches count most.
// Tested with the last-sale mix on 854 sales in 12 other ZIP codes (Dec 2026, odd sales left out): half within 8.8% using
// the 6 months before each sale, 9.5% when those nearby sales were 12 to 18 months old (12 months of sales: 8.2%). The range is
// (Leaving out prices that aren't round, 1 in 6, was tested on 8,175 sales: as close as before, 7.6% against 7.7%, and the homes listed are real
// sales. Their prices disagree less, 0.094 against 0.107, so the spread is scaled back up by 1.14 to keep the range as wide as it was tested.)
// CP_RNG[0] + CP_RNG[1] x how much the adjusted prices disagree, used only when nothing else is known; see cpBlend.
const CP_SL = [0.238, 0.108, 0.021, 0.011, 0.035, 0.061], CP_RNG = [0.1, 0.37];
const cpQual = s => { const n = +((String(s || '').match(/\d+/) || [])[0] || 0); return !n ? null : n >= 20 ? n / 10 : n; };
function cpFeat(a, sqft) {
  const y = +a.EffectiveYear1 || +a.YearBuilt1 || null;
  return [Math.log(sqft || a.SQFTmain1), Math.log(Math.max(1500, Math.min(60000, a['Shape.STArea()'] || 6000))), Math.min(6, a.Bathrooms1 || 2), y ? Math.min(2026, Math.max(1920, y)) / 10 : null, cpQual(a.QualityClass1), cpPoolRec(a)];
}
function cpMiddle(c) { // the middle of what the homes say (sorted best match first), the best matches counting most and odd ones little
  c.forEach(q => { q.w = Math.exp(c[0].k - q.k); });
  const W = c.reduce((t, q) => t + q.w, 0), by = c.slice().sort((a, b) => a.v - b.v); let t = 0, m = by[0].v;
  for (const q of by) { t += q.w; if (t >= W / 2) { m = q.v; break; } }
  for (let i = 0; i < 3; i++) { let a = 0, b = 0; for (const q of c) { const u = q.w / Math.max(0.08, Math.abs(q.v - m)); a += u * q.v; b += u; q.u = u; } m = a / b; c.forEach(q => { q.pct = q.u / b * 100; }); }
  return { m, spread: c.reduce((t, q) => t + q.w * Math.abs(q.v - m), 0) / W };
}
function cpAutoComps(list, home, sqft, grow) { // grow(year): how much prices have changed since then
  const s = sqft || home.SQFTmain1; if (!s || list.length < 5) return null;
  const house = cpHouse(home.UseCode), X = Object.assign(cpFeat(home, s), { 5: cpPoolOf(home) }), sl = house ? CP_SL : [0.6, 0, 0.02, 0, 0, 0];
  let c = list.map(q => { const Y = cpFeat(q.q, q.s), d = i => X[i] == null || Y[i] == null ? 0 : X[i] - Y[i];
    return Object.assign({}, q, { k: q.mi / 0.3 + Math.abs(d(0)) + (house ? 0.5 * Math.abs(d(1)) : 0) + 0.15 * Math.abs(d(4)), v: Math.log(q.p * (grow ? grow(q.y) : 1)) + sl.reduce((t, b, i) => t + b * d(i), 0) + cpExAdj(home, q.q) }); });
  c.sort((a, b) => a.k - b.k); c = c.slice(0, 25);
  const mid = cpMiddle(c), m = mid.m, spread = 1.14 * mid.spread, miss = (CP_RNG[0] + CP_RNG[1] * spread + (house ? 0 : 0.05)) * 100;
  return { spread, value: Math.exp(m), psf: Math.exp(m) / s, n: c.length, list: c, auto: true, house, strict: list.strict, late: list.late, top: list.top, mo: list.mo, miss, far: false, wide: false };
}
// Condition, which the records can't show. Measured on 15,498 LA County house sales (July 2024 to Dec 2025, 59 ZIP codes) matched to the City of Los Angeles'
// building permits (data.lacity.org, CC BY 4.0), each against what nearby sales said, additions and ADUs left out. 1,685 had one of these permits in the
// 3 years before the sale: kitchen + bathrooms only sold for 11.5% more (116 homes), all five 16.7% (54), a roof or heating alone under 1%. The split is the best fit, each
// good to about 1 to 2 points, held up on ZIP codes left out (typical miss 9.4%, 10.5% without it). Floors and paint need no permit: 1% is a judgment, and what the
// kitchen and bathroom homes have left over. Older work counts less (kitchens 2-6 years old: about half). 551 homes whose buyers then redid the kitchen and
// bathrooms within a year had sold for 11.6% less: needs work.
const CP_FIX = 0.88;
// What "Needs work" and "Average" mean, both shown so they can be compared; the one picked stands out
const cpMean = (on, fix) => [
  ['fix', 'Needs work', `worn or outdated kitchen and bathrooms that need replacing, or a big repair such as the roof, plumbing or wiring. ${fix ? 'We take off the repair cost you typed.' : 'Worth about 12% less than similar homes nearby.'}`],
  ['avg', 'Average', 'clean, and everything works. The kitchen and bathrooms may be older but don’t need replacing, and no big repairs are due. Worth about the same as similar homes nearby.'],
].map(([k, n, t]) => `<span class="${k === on ? 'on' : ''}"><b>${n}:</b> ${t}</span>`).join('');
const CP_DONE = { kit: 7, bath: 3.5, win: 3, floor: 1, roof: 1, hvac: 1 }, CP_ALL = Object.values(CP_DONE).reduce((t, v) => t + v, 0), CP_DEF = ['kit', 'bath', 'floor'];
const cpTitle = s => String(s || '').toLowerCase().replace(/\b[a-z]/g, m => m.toUpperCase()).replace(/\b(\d+)(St|Nd|Rd|Th)\b/g, (m, a, z) => a + z.toLowerCase());

const CP_YEAR = new Date().getFullYear();
const cpToday = () => new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' }); // "January 2027"
// How recent the prices behind the estimate are. A new year's own changes are never known in its first months: say so.
function cpWhen(co, tr, area, last, fc) {
  const to = last && fc != null && last < CP_YEAR ? last + 1 : last, up = to > last ? `, brought up to ${to} with our price forecast` : '';
  const top = co && co.auto && co.top ? co.top : null, y = Math.max(top ? new Date(top).getUTCFullYear() : 0, top && area ? 0 : to || 0);
  const t = top ? `Uses nearby sales through ${cpMon(top)}${area || new Date(top).getUTCFullYear() > last ? '' : up}.` : co ? 'Uses the similar homes you typed.' : tr && tr.value ? `Uses this home’s last sale${up || `, brought up to ${last}`}.` : '';
  return t + (y && y < CP_YEAR ? ` Price changes in ${CP_YEAR} aren’t known yet.` : '');
}
// The last sale brought up to today's prices. H: {year: FHFA % change}; fc: this site's forecast for the year after the last one.
function cpTrend(price, year, H, fcY, fc) {
  const ys = Object.keys(H || {}).map(Number).sort((a, b) => a - b);
  if (!price || !year || !ys.length) return null;
  const last = ys[ys.length - 1];
  if (year > CP_YEAR || year < ys[0] - 1) return { bad: `price records here start in ${ys[0] - 1}` };
  let f = 1;
  for (let y = year + 1; y <= last; y++) { if (H[y] == null) return { bad: 'some years are missing from the price records here' }; f *= 1 + H[y] / 100; }
  const useFc = fc != null && fcY === last + 1 && fcY <= CP_YEAR && year <= last;
  if (useFc) f *= 1 + fc / 100;
  return { value: price * f, pct: (f - 1) * 100, last, fc: useFc ? fc : null, fcY, age: Math.max(0, CP_YEAR - year) };
}
// Similar homes sold nearby: the average of their prices per square foot, times this home's size
function cpComps(list, sqft) {
  const ok = list.filter(c => c.p > 0 && c.s > 0);
  if (!ok.length || !sqft) return null;
  const ps = ok.map(c => c.p / c.s), avg = ps.reduce((a, b) => a + b, 0) / ps.length;
  return { value: avg * sqft, psf: avg, n: ok.length, list: ok, far: ok.some(c => c.s < sqft * 0.75 || c.s > sqft * 1.25), wide: Math.max(...ps) / Math.min(...ps) > 1.3 };
}
// How far off each way can be, in % either side (similar homes: from the test above; the rest are rules of thumb): fewer similar homes or an
// older last sale = wider. Each way counts by how close it usually gets (1 / miss squared).
const cpMissComps = n => n >= 3 ? 11 : n === 2 ? 13 : 17;
const cpMissTrend = age => 8 + 2 * Math.sqrt(age);
// Nearby sales and the home's own last sale together. How much the last sale counts, by its age in years, was learned from
// 3,723 LA County sales in 16 ZIP codes (using each home's sale before that one), and tested on 2,803 homes in 12 others (Dec 2026): half within 8.3%.
// (Homes resold within a year were mostly fixed up and flipped, so the years 0-1 use the 2-3 year share: a judgment, not a test.)
// Two ranges: a likely one (about half of real prices) and a wide one (about 7 in 10), wider where the evidence disagrees.
const cpShare = age => age <= 5 ? 0.5 : age <= 8 ? 0.4 : age <= 12 ? 0.35 : age <= 18 ? 0.1 : 0.05;
function cpBlend(tr, co, fix) {
  const c = Math.log(co.value), t = tr && tr.value ? Math.log(tr.value) : null, d = t == null ? 0 : t - c, odd = t != null && Math.abs(d) >= 0.6;
  const s = t == null || odd ? 0 : (co.kind ? cpAreaShare(co.kind, tr.age) : cpShare(tr.age)) * (tr.keep == null ? 1 : tr.keep) * Math.min(1, 0.35 / Math.max(0.001, Math.abs(d))), v = Math.exp(c + s * d), g = s ? Math.min(0.4, Math.abs(d)) : 0, ex = co.house ? 0 : 0.04;
  const K = CP_KIND[co.kind], wide = r => Math.max(0.03, r[0] + r[1] * co.spread + r[2] * g + (s ? r[3] : 0)) + (co.own ? 0 : 0.03);
  const m5 = K ? wide(K.r5) : 1.06 * (0.032 + 0.5 * co.spread + 0.082 * g - (s ? 0.019 : 0)) + ex, m7 = K ? wide(K.r7) : 1.04 * (0.084 + 0.625 * co.spread + 0.15 * g - (s ? 0.048 : 0)) + ex;
  const at = m => Math.max(0, v * Math.exp(m) - fix), w = [{ k: 'comps', v: co.value, share: (1 - s) * 100 }]; if (s) w.unshift({ k: 'trend', v: tr.value, share: s * 100 });
  const rough = !!(K && K.tau && co.own && co.spread >= K.tau && !(t != null && K.s0 != null && Math.abs(d) < 0.2 && tr.age >= 2 && tr.age <= 25)); // (areas.js: how the cutoff was tested)
  return { rough, mid: at(0), lo: at(-m5), hi: at(m5), lo2: at(-m7), hi2: at(m7), miss: m5 * 100, w, odd, mid0: v, tested: K ? co.own : co.house };
}
function cpEstimate(tr, co, fix, ask, typ) { // typ: a typical home's price here, only to catch an impossible last sale when nothing else was typed
  if (co && co.auto) return cpBlend(tr, co, fix || 0);
  const w = [], ref = co ? co.value : ask;
  // a last sale that lands far from everything else was probably not a normal sale (family transfer), or the home was rebuilt
  const odd = tr && tr.value && ref && (tr.value < ref * 0.55 || tr.value > ref * 1.8);
  if (tr && tr.value && !(odd && co)) w.push({ k: 'trend', v: tr.value, m: cpMissTrend(tr.age) });
  if (co) w.push({ k: 'comps', v: co.value, m: cpMissComps(co.n) + (co.far ? 3 : 0) + (co.wide ? 3 : 0) });
  // (and with nothing else to go on, a sale price that far off says nothing about today's value)
  if (tr && tr.value && !ref && typ && (tr.value < typ * 0.2 || tr.value > typ * 8)) return { odd: true, no: true };
  if (!w.length || (odd && !co && (tr.value < ref * 0.35 || tr.value > ref * 2.9))) return { odd, no: !!w.length };
  const W = w.reduce((s, x) => s + 1 / (x.m * x.m), 0), mid0 = w.reduce((s, x) => s + x.v / (x.m * x.m), 0) / W;
  let miss = Math.max(9, 1 / Math.sqrt(W));
  if (w.length > 1) miss = Math.max(miss, Math.abs(w[0].v - w[1].v) / 2 / mid0 * 100);
  if (odd) miss = Math.max(miss, 20);
  w.forEach(x => { x.share = 1 / (x.m * x.m) / W * 100; });
  const mid = Math.max(0, mid0 - (fix || 0));
  return { mid, lo: Math.max(0, mid0 * (1 - miss / 100) - (fix || 0)), hi: Math.max(0, mid0 * (1 + miss / 100) - (fix || 0)), miss, w, odd, mid0 };
}
// A year-by-year line with a hover box. rows: [{y, v, t: [[label, value]], dot}]
function cpLine(rows, label, id) {
  if (rows.length < 3) return '';
  const W = 560, H = 190, P = 46, R = 14, hi = Math.max(...rows.flatMap(r => [r.v, r.dot || 0])) * 1.06, X = i => P + i * (W - P - R) / (rows.length - 1), Y = v => H - 24 - v / hi * (H - 38), bw = (W - P - R) / (rows.length - 1);
  const step = Math.pow(10, Math.floor(Math.log10(hi / 2))), tick = [5, 2.5, 2, 1].map(m => m * step).find(q => hi / q >= 2) || step, ks = v => v >= 1e6 ? '$' + +(v / 1e6).toFixed(2) + 'M' : v >= 1e4 ? '$' + Math.round(v / 1e3) + 'K' : k$(v), ts = []; for (let v = 0; v <= hi; v += tick) ts.push(v);
  const every = Math.ceil(rows.length / 8);
  CP_CH[id] = rows;
  return `<div class="dl-cw" data-cpch="${id}"><svg viewBox="0 0 ${W} ${H}" class="dl-chart" role="img" aria-label="${esc(label)}">
    ${ts.map(v => `<line x1="${P}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" class="cp-grid"/><text x="${P - 6}" y="${Y(v) + 4}" class="dl-ax" style="text-anchor:end">${ks(v)}</text>`).join('')}
    <polyline class="cp-vl" points="${rows.map((r, i) => `${X(i)},${Y(r.v)}`).join(' ')}"/>
    ${rows.map((r, i) => `${(rows.length - 1 - i) % every === 0 ? `<text x="${X(i)}" y="${H - 6}" class="dl-ax">${r.y}</text>` : ''}${r.dot ? `<circle cx="${X(i)}" cy="${Y(r.dot)}" r="5.5" class="cp-sale"/>` : ''}<circle cx="${X(i)}" cy="${Y(r.v)}" r="4" class="cp-pt" data-y="${i}"/>`).join('')}
    ${rows.map((r, i) => `<rect x="${X(i) - bw / 2}" y="0" width="${bw}" height="${H}" class="dl-hit" data-cpy="${i}" tabindex="0" role="img" aria-label="${r.y}: ${esc(r.t.map(q => q.join(' ')).join(', '))}"/>`).join('')}
  </svg><div class="dl-tip" hidden></div></div>`;
}
const CP_CH = {};
function cpValueChart(mid, H, last, fc, x, where) {
  if (!last) return '';
  const sales = {}; ((cpAuto && cpAuto.sales) || []).forEach(s => { sales[s.y] = s.p; }); if (x.last && x.year) sales[x.year] = x.last;
  const v = {}; let y = last, f = CP_YEAR > last && fc != null ? 1 + fc / 100 : 1; for (let q = last + 1; q <= CP_YEAR; q++) v[q] = mid; // (each January two years can be missing)
  v[y] = mid / f; while (H[y] != null && H[y - 1] != null) { v[y - 1] = v[y] / (1 + H[y] / 100); y--; }
  const sy = Object.keys(sales).map(Number).filter(q => v[q] && sales[q] > v[q] * 0.4 && sales[q] < v[q] * 2.2), from = Math.max(y, Math.min(2000, ...sy.map(q => q - 1)));
  const rows = Object.keys(v).map(Number).filter(q => q >= from).sort((a, b) => a - b).map(q => ({ y: q, v: v[q], dot: sy.includes(q) ? sales[q] : 0, t: [['Estimated value', k$(cpRound(v[q]))], ...(sy.includes(q) ? [['Sold for', k$(sales[q])]] : [])] }));
  const ch = cpLine(rows, 'Estimated value of this home by year', 'v'); if (!ch) return '';
  return `<section class="dl-card"><h3>This home’s value over the years</h3><p class="dl-sub">Today’s estimate, taken back with the FHFA House Price Index (US government) for ${where}.${CP_YEAR > last ? ` ${CP_YEAR > last + 1 ? `${last + 1} and ${CP_YEAR} ${fc != null ? 'use our forecast' : 'show today’s estimate'}` : `${CP_YEAR}${fc != null ? ' uses our forecast' : ' is today’s estimate'}`}.` : ''}${sy.length ? ` Gold dots are its sales${cpAuto ? ` (${cpAuto.area ? CP_AREAS[cpAuto.area].dots : 'Los Angeles County tax records'})` : ''}.` : ''} Hover or tap a year.</p>${ch}</section>`;
}
function cpRentChart(x) {
  const b = Math.min(4, x.beds), r = nonEmpty((cpHist || {})['fmr_' + b + 'br']); if (!r) return '';
  const rows = Object.keys(r).map(Number).sort((p, q) => p - q).filter(y => r[y] != null).map(y => ({ y, v: +r[y], t: [['HUD rent', k$(+r[y]) + '/mo']] }));
  const ch = cpLine(rows, 'HUD Fair Market Rent by year', 'r'); if (!ch) return '';
  const p = rows[0], q = rows[rows.length - 1];
  return `<section class="dl-card"><h3>Rent history here, ${b === 0 ? 'studio' : b + ' bedroom' + (b > 1 ? 's' : '')}</h3><p class="dl-sub">HUD Fair Market Rent for ZIP code ${esc(cpZip)}: ${k$(p.v)} in ${p.y}, ${k$(q.v)} in ${q.y}. It includes utilities. Hover or tap a year.</p>${ch}</section>`;
}
// Signs the seller may take less (a simple rule of thumb: points)
function cpSeller(days, ask, orig, tr) {
  const why = []; let p = 0;
  if (days != null) {
    if (days > 90) { p += 2; why.push(`Listed ${days} days: a long time.`); }
    else if (days > 45) { p += 1; why.push(`Listed ${days} days: longer than a home that sells quickly.`); }
    else why.push(`Listed ${days} days: still fairly new, so the seller may wait.`);
  }
  if (orig && ask && orig > ask) { const c = (1 - ask / orig) * 100; p += c >= 5 ? 2 : 1; why.push(`Price already cut ${c.toFixed(1)}% (from ${k$(orig)}).`); }
  else if (orig && ask && orig === ask) why.push('No price cut so far.');
  if (!why.length) return null;
  return { p, why, t: p >= 3 ? 'More room' : p >= 1 ? 'Some room' : 'Little room' };
}

const cpMon = t => new Date(t).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const cpRound = x => Math.round(x / 1000) * 1000;
function cpRead() {
  const g = k => cpNum((document.querySelector(`#cpForm [data-cp="${k}"]`) || {}).value);
  return { ask: g('ask'), sqft: g('sqft'), beds: +(document.querySelector('#cpForm [data-cpbeds].on') || { dataset: { cpbeds: 3 } }).dataset.cpbeds,
    cond: (document.querySelector('#cpForm [data-cpcond].on') || { dataset: { cpcond: 'avg' } }).dataset.cpcond,
    up: [...document.querySelectorAll('#cpForm [data-cpdone].on')].reduce((t, q) => t + CP_DONE[q.dataset.cpdone], 0),
    last: g('last'), year: g('year'), days: g('days'), orig: g('orig'), fix: g('fix') || 0,
    comps: [1, 2, 3].map(i => ({ p: g('c' + i + 'p'), s: g('c' + i + 's') })) };
}
function cpProblems(x) {
  const e = [];
  if (x.ask != null && x.ask < 10000) e.push('The asking price looks too low. Type the full price, like 850000.');
  if (x.sqft != null && (x.sqft < 150 || x.sqft > 30000)) e.push('Check the size: it should be the living area in square feet.');
  if (x.year != null && (x.year < 1900 || x.year > CP_YEAR)) e.push(`Check the year it last sold: it should be ${CP_YEAR} or earlier.`);
  return e;
}
const cpOdds = (K, rough) => { const [n, near] = rough ? K.rough : K.firm, N = n.toLocaleString('en-US');
  return rough ? `<b>Treat this one as rough.</b> Nearby homes like it sold for very different prices, and its own last sale doesn’t settle it. In our test on ${N} recent sales like this (${K.n}), about half of the estimates were off by more than ${near}%. Compare it with similar homes you’ve seen.`
    : `How close is it? There’s good evidence for this home. In our test on ${N} recent sales like this (${K.n}), half of the estimates were within about ${near}% of the sale price.`; };
function cpRender() {
  const out = cpEl('cpOut'); if (!out || cpTok.load) return;
  const x = cpRead(), c = cpPlace, more = cpEl('cpMore'); more.innerHTML = '';
  document.querySelectorAll('#cpForm [data-cpneed]').forEach(l => l.classList.toggle('cp-miss', cpNum(l.querySelector('input').value) == null));
  if (!c) { out.innerHTML = cpZip && cpPlace === null && cpTok.msg ? cpTok.msg : `<div class="cp-empty"><b>Type an address or paste a listing link to start</b><p>We fill in the facts for you in the places below. Anywhere else, include the ZIP code and type the facts in the boxes. The home doesn’t have to be for sale.</p><details class="cp-places"><summary>See the places we cover</summary><ul>${CP_PLACES.map(([s, t]) => `<li><b>${s}:</b> ${t}</li>`).join('')}</ul></details><button type="button" class="cp-btn" data-cpdemo>See an example</button></div>`; return; }
  const bad = cpProblems(x);
  if (bad.length) { out.innerHTML = `<div class="cp-empty">${bad.map(b => `<p>${b}</p>`).join('')}</div>`; return; }
  const m = cpModel, v = c.v, cv = c.county ? c.county.v : {};
  const own = v.hpi_fc != null, fc = own ? v.hpi_fc : cv.hpi_fc ?? null;
  let H = m.H || {}, from = m.hpiFrom;
  if (from !== 'county' && cpCty && (cpTrend(x.last, x.year, H) || {}).bad && !(cpTrend(x.last, x.year, cpCty) || { bad: 1 }).bad) { H = cpCty; from = 'county'; } // the ZIP code's record has gaps
  const hk = Object.keys(H).map(Number), last = hk.length ? Math.max(...hk) : null;
  let tr = cpTrend(x.last, x.year, H, last ? last + 1 : null, fc), co = cpComps(x.comps, x.sqft) || (cpAuto && cpAuto.comps ? cpAuto.area ? cpAreaComps(cpAuto.comps, cpAuto.a, x.sqft) : cpAutoComps(cpAuto.comps, cpAuto.a, x.sqft, y => { const g = cpTrend(1, y, H, last ? last + 1 : null, fc); return g && g.value ? g.value : 1; }) : null);
  const auto = co && co.auto && co.house && co.kind !== 'dc', A = cpAuto && CP_AREAS[cpAuto.area]; cpEl('cpCond').hidden = !auto; cpEl('cpSrc').textContent = A ? `These amounts come from Los Angeles sales, July 2024 to December 2025. We haven’t tested them in ${A.name}.` : 'Based on 15,498 real sales, July 2024 to December 2025, matched to City of Los Angeles building permits (CC BY 4.0). Floors and paint are our estimate.';
  cpEl('cpMean').innerHTML = cpMean(x.cond, x.fix) + (x.cond === 'new' || x.fix ? '' : `<em>The 12% comes from Los Angeles house sales, July 2024 to December 2025.${A ? ` We haven’t tested it in ${A.name}.` : ''}</em>`);
  const cond = !auto || (x.cond === 'fix' && x.fix) ? 'avg' : x.cond; // typed repairs already cover "needs work"
  const up = cond === 'new' ? x.up : 0, was = up ? cpEstimate(tr, co, x.fix, x.ask, dlDefaults(m).price).mid : 0; cpEl('cpDone').hidden = x.cond !== 'new';
  const condo = !!cpAuto && /U$/.test(cpAuto.a.kind || (cpHouse(cpAuto.a.UseCode) ? '' : 'U')), ad = cpAduFx(x, condo), co9 = co, tr9 = tr && tr.value && ad.f !== ad.tf ? Object.assign({}, tr, { value: tr.value * ad.tf / ad.f }) : tr; // (extras.js) garage and ADU
  if (co && ad.f !== 1) co = Object.assign({}, co, { ex0: co.value, value: co.value * ad.f });
  if (tr && tr.value && ad.tf !== 1) tr = Object.assign({}, tr, { value: tr.value * ad.tf, ex: true });
  const co0 = co9, tr0 = tr9; // before the condition: the rent starts from the home in average condition
  if (cond === 'fix' || up) co = Object.assign({}, co, { base: co.value, value: co.value * (up ? 1 + up / 100 : CP_FIX) });
  // the more was redone, the less the last sale says about the home now: it fades out as the remodel gets bigger (unless it's the higher of the two: a remodel never lowers the value)
  if (up && tr && tr.value) { const keep = tr.value < co.base ? 1 - up / CP_ALL : 1; tr = keep > 0 ? Object.assign({}, tr, { value: tr.value * (1 + up / 100), keep }) : { bad: 'the home was fully remodeled after it' }; }
  const e = cpEstimate(tr, co, x.fix, x.ask, dlDefaults(m).price);
  cpExShow(co && co.auto && e.mid ? cpAuto.a : null, e.mid, ((e.w || []).find(q => q.k === 'comps') || { share: 0 }).share / 100);
  cpEl('cpUp').textContent = up && e.mid ? `Adds about ${k$(cpRound(e.mid) - cpRound(was))}.` : '';
  const plain = (!e.mid ? (x.ask || 0) / ad.f : cond === 'fix' || up || x.fix || ad.f !== 1 ? cpEstimate(tr0, co0, 0, x.ask ? x.ask / ad.f : x.ask, dlDefaults(m).price).mid || e.mid / ad.f : e.mid) * ad.hf; cpAduShow(ad, x, condo, e.mid, ((e.w || []).find(q => q.k === 'comps') || { share: 0 }).share / 100); x.adu = ad;
  const price = x.ask || (e.mid ? cpRound(e.mid) : 0); // a home that isn't for sale: the monthly costs use the middle estimate
  const where = from === 'county' ? 'the county' : 'this ZIP code';
  let hero; dlEst = null; cpSale = e.mid && tr && tr.value && !e.no && !e.odd ? { y: x.year, p: x.last } : null;
  if (e.mid) {
    const mid = cpRound(e.mid), lo = cpRound(e.lo), hi = cpRound(e.hi), d = price - mid;
    // The fair zone is half the likely range (lo to hi): a price to act on, not a promise of where it sells. Past the likely range = clearly high or low.
    const fl = cpRound((e.mid + e.lo) / 2), fh = cpRound((e.mid + e.hi) / 2), gap = k$(Math.abs(d));
    dlEst = { mid, lo: fl, hi: fh, rough: !e.tested || !!e.rough };
    const S = !x.ask ? ['meh', e.rough ? 'Rough estimate' : 'Estimated value', '']
      : x.ask > hi ? ['bad', 'Asking price looks high', `It’s ${gap} above our estimate. Ask what makes this home worth more.`]
      : x.ask > fh ? ['meh', 'Asking price is a bit high', `It’s ${gap} above our estimate. There may be room to negotiate.`]
      : x.ask < lo ? ['good', 'Asking price looks low', `It’s ${gap} below our estimate. Find out why: condition, location, or a rushed sale.`]
      : x.ask < fl ? ['good', 'Asking price is a bit low', `It’s ${gap} below our estimate. Check the home’s condition.`]
      : ['meh', 'Asking price looks fair', Math.abs(d) < 1000 ? 'It matches our estimate.' : `It’s ${gap} ${d > 0 ? 'above' : 'below'} our estimate.`];
    const w3 = Math.max(fh - mid, mid - fl), a = Math.min(fl - w3, x.ask || fl), b = Math.max(fh + w3, x.ask || fh), P = n => (n - a) / (b - a) * 100, askP = P(price);
    hero = `<section class="dl-hero cp-hero ${S[0]}">
      <div class="dl-hero-main"><span class="dl-badge">${S[1]}</span><span class="cp-k">Our estimate for ${cpToday()}</span><b class="dl-big">${k$(mid)}</b><p>${x.sqft ? k$(mid / x.sqft) + ' a sq ft. ' : ''}${S[2]}</p><p class="cp-when">${cpWhen(co, tr, A, last, fc)}</p></div>
      <div class="dl-hero-kpis cp-zones">
        <div class="g"><span>Good price</span><b>under ${k$(fl)}</b></div>
        <div class="f"><span>Fair price</span><b>${k$(fl)} – ${k$(fh)}</b></div>
        <div class="h"><span>High price</span><b>over ${k$(fh)}</b></div>
      </div>
      <div class="cp-scale" role="img" aria-label="Fair price ${k$(fl)} to ${k$(fh)}; ${x.ask ? 'asking' : 'our estimate'} ${k$(price)}"><i class="cp-z g" style="left:0;width:${P(fl)}%"></i><i class="cp-z f" style="left:${P(fl)}%;width:${P(fh) - P(fl)}%"></i><i class="cp-z h" style="left:${P(fh)}%;width:${100 - P(fh)}%"></i>${x.ask ? `<i class="cp-mid" style="left:${P(mid)}%"></i>` : ''}<b class="cp-ask" style="left:${Math.max(1.5, Math.min(98.5, askP))}%"><span class="${askP > 80 ? 'r' : askP < 20 ? 'l' : ''}">${x.ask ? 'Asking' : 'Our estimate'} ${k$(price)}</span></b></div>
      <p class="cp-odds">${e.tested && CP_KIND[co.kind] && CP_KIND[co.kind].tau ? cpOdds(CP_KIND[co.kind], e.rough) : e.tested && co.kind ? `How close is it? In our test on ${CP_KIND[co.kind].test.toLocaleString('en-US')} recent sales of ${CP_KIND[co.kind].n}, half of the estimates were within about ${CP_KIND[co.kind].near}% of the sale price.${co.kind === 'dc' ? ' The city may have updated some condition ratings after those sales, so real results may be a little less close.' : ''}` : e.tested ? `How close is it? In our test on 854 real LA County sales, half of the estimates were within about ${co && co.top > Date.now() - 183 * 864e5 ? 9 : 10}% of the sale price. Setting the condition helps.` : `A rough estimate${co && co.kind ? ' (the records have no assessed value for it yet)' : co && co.auto ? ' (we haven’t tested condos yet)' : ', not tested on real sales'}. More similar homes make it better.`}</p>
    </section>`;
  } else hero = `<div class="cp-empty"><b>Two ways to get an estimate</b><p>Type <b>what it last sold for and when</b>, or add <b>similar homes that sold nearby</b>${x.sqft ? '' : ' (plus this home’s size)'}. Both together work best.</p>${tr && tr.bad ? `<p>The last sale can’t be used: ${tr.bad}.</p>` : e.no ? `<p class="dl-warn">The last sale is too far from ${x.ask ? 'the asking price' : 'local prices'} to use. It may have been a family transfer, or the home was rebuilt. Add similar homes instead.</p>` : ''}</div>`;
  // how we got it
  const steps = []; if (!e.mid) { if (tr) tr.value = null; }
  cpLast = { e, co, x, A, tr, when: cpWhen(co, tr, A, last, fc) };
  const wOf = k => (e.w || []).find(q => q.k === k);
  if (e.mid) { const t = wOf('trend'), n = wOf('comps'), p = t ? t.share.toFixed(0) : 0;
    steps.push(`<li class="cp-sum"><b>Our estimate <em>${k$(cpRound(e.mid))}</em></b><span>${t && n ? (p === '50' ? 'Halfway between the two numbers below' : `A mix of the two numbers below: ${p}% the last sale, ${100 - p}% the nearby homes`) : n ? 'From the similar homes below' : 'From its last sale, below'}${x.fix ? `, minus ${k$(x.fix)} for repairs` : ''}.</span></li>`); }
  if (tr && tr.value) steps.push(`<li><b>1. This home’s own last sale <em>${k$(cpRound(tr.value))}</em></b><span>Sold for ${k$(x.last)} in ${x.year}${x.year >= CP_YEAR ? ', so it needs little adjusting' : ''}.${x.year >= CP_YEAR ? '' : ` Prices in ${where} have changed ${tr.pct >= 0 ? '+' : '−'}${Math.abs(tr.pct).toFixed(0)}% since (government home price index to ${tr.last}${tr.fc != null ? `, plus our ${tr.fcY} forecast of ${tr.fc >= 0 ? '+' : '−'}${Math.abs(tr.fc)}%` : ''}).`}${tr.keep != null ? ` Plus ${up}% for the remodel.` : ''}${tr.ex ? cpAduTxt(ad, true) : ''}</span>${wOf('trend') && e.w.length > 1 && !(co && co.auto) ? `<small>Counts for ${wOf('trend').share.toFixed(0)}% of the estimate.</small>` : ''}${A && (A.all || A.city) && e.w.length && !wOf('trend') && !e.odd ? `<small>Shown to compare, not counted: ${co && (CP_KIND[co.kind] || {}).s0 != null ? 'in our test, a sale this old didn’t bring estimates closer, or there were too few to tell' : 'we couldn’t test how much an older sale should count here'}.</small>` : ''}${e.odd ? `<small class="dl-warn">This lands far from ${co ? 'the similar homes, so it’s left out' : 'the asking price'}. The last sale may have been a family transfer, or the home was rebuilt or remodeled.</small>` : ''}</li>`);
  else if (tr && tr.bad && e.mid) steps.push(`<li><b>Its last sale</b><span>Not used: ${tr.bad}.</span></li>`);
  if (co && co.auto) steps.push(`<li><b>${tr && tr.value ? '2. ' : ''}${co.n} similar homes sold nearby <em>${k$(cpRound(co.value))}</em></b><span>${co.strict ? `Chosen the way appraisers do: same type of home, within ${co.rad === 0.5 ? 'half a mile' : '1 mile'}, size within 25%, ${A ? '' : 'about the same bedrooms, '}sold in the ${co.mo} months to ${cpMon(co.top)}, the newest sales in ${A ? 'the public' : 'the county’s'} records.${co.late ? ' <b>The exact sale dates didn’t load, so this number may change a little. Reload the page to try again.</b>' : ''}${co.mo > 6 ? ` (Fewer than 5 sold in 6 months, so it goes back ${co.mo}.)` : ''}` : A ? `Too few close matches sold nearby, so these go out to ${co.rad} miles${co.mo > 6 ? ' and back 12 months' : ''}.` : 'Too few close matches sold nearby, so these go out to 2 miles, or further back in time.'}</span><span>We turn each sale into what it says this home is worth: a smaller home’s price goes up, a bigger one’s comes down.${A && co.own ? ` We also compare the values the ${co.kind === 'dc' ? 'city' : A.by || 'state'} gave each home for taxes${co.kind === 'dc' ? ', and their condition' : ''}.` : ''}${cpExKind(cpAuto.a) in CP_POOL || cpExKind(cpAuto.a) in CP_STREET ? ` We adjust for ${[cpExKind(cpAuto.a) in CP_POOL ? 'pools' : '', cpExKind(cpAuto.a) in CP_STREET ? 'busy streets' : ''].filter(Boolean).join(' and ')} too.` : ''} Their answers run from ${k$(cpRound(Math.exp(Math.min(...co.list.map(q => q.v)))))} to ${k$(cpRound(Math.exp(Math.max(...co.list.map(q => q.v)))))}, mostly because of remodeling and condition. ${k$(cpRound(co.ex0 || co.base || co.value))} is their average, with the best matches counting most.${cpAduTxt(ad)}${co.base ? ` ${up ? `Remodeled: we add ${up}%` : 'Needs work: we take off 12%'}, measured on real Los Angeles sales matched to building permits.` : ''}${co.n > 6 ? ' The 6 best matches:' : ''}</span><table class="dl-tab cp-ct">${co.list.slice(0, 6).map(q => `<tr><td>${esc(A ? q.at : cpTitle(q.at))}<small>${q.s.toLocaleString('en-US')} sq ft · ${q.mi.toFixed(1)} mi · ${q.rec ? 'sold ' + cpMon(q.rec) : (q.base === +cpAuto.a.Roll_Year ? `sold July–Dec ${q.base - 1}` : 'tax year ' + q.base)}</small></td><td>${k$(cpRound(Math.exp(q.v)))}<small>sold for ${k$(q.p)} · counts ${q.pct < 1 ? 'under 1' : q.pct.toFixed(0)}%</small></td></tr>`).join('')}</table><small>The big number is what that sale says this home is worth. ${A && A.all ? `Prices come from ${A.from}. They don’t mark family transfers or foreclosures. We leave out prices that look far from normal, but one can slip through. Data: ${A.credit}.` : A ? `Prices come from ${A.from}, which mark family transfers and foreclosures. We leave those out.${co.kind === 'dc' ? ' Data: DC Office of Tax and Revenue (CC BY 4.0).' : A.credit ? ` Data: ${A.credit}.` : ''}` : 'Prices come from Los Angeles County tax values. We leave out transfers that don’t look like real sales, but one can slip through.'}</small></li>`);
  else if (co) steps.push(`<li><b>Similar homes sold nearby <em>${k$(cpRound(co.value))}</em></b><span>${co.list.map(q => k$(q.p / q.s)).join(', ')} a sq ft${co.n > 1 ? `, average ${k$(co.psf)}` : ''} × ${x.sqft.toLocaleString('en-US')} sq ft.${cpAduTxt(ad)}</span>${wOf('comps') && e.w.length > 1 ? `<small>Counts for ${wOf('comps').share.toFixed(0)}% of the estimate.</small>` : ''}${co.far ? '<small class="dl-warn">One is much bigger or smaller than this home, so the range is wider. Closer sizes work better.</small>' : ''}${co.wide ? '<small class="dl-warn">Their prices per square foot are far apart, so the range is wider.</small>' : ''}</li>`);
  const how = steps.length ? `<section class="dl-card"><h3>How we got it</h3><ol class="cp-steps">${steps.join('')}</ol><p class="dl-sub">${auto ? 'It can’t see inside the home or its view, so set the condition yourself.' : co && co.kind === 'dc' ? 'It can’t see inside the home or its view. If it needs work, add the cost in More details.' : 'It can’t see the home’s condition, view, lot or remodeling.'} ${co && co.auto ? 'The range is wider where nearby prices disagree more.' : 'The range is our rule of thumb, wider when there’s less to go on.'}</p></section>` : '';
  const sl = cpSeller(x.days, x.ask, x.orig, tr);
  const seller = sl ? `<section class="dl-card"><h3>Room to negotiate: ${sl.t.toLowerCase()}</h3><ul class="cp-why">${sl.why.map(w => `<li>${w}</li>`).join('')}</ul><p class="dl-sub">A simple rule of thumb from the days listed and price cuts. It doesn’t change the estimate.</p></section>` : '';
  const F = cpFree, free = F && (F.ppsf || F.dom) ? `<section class="dl-card cp-free"><h3>Homes for sale in this ZIP code</h3><p>${[F.ppsf ? `Typical asking price: <b>${k$(F.ppsf)} a sq ft</b>${x.sqft && x.ask ? ` (this home: <b>${k$(x.ask / x.sqft)}</b>)` : ''}` : '', F.dom ? `Typical time listed: <b>${Math.round(F.dom)} days</b>${x.days != null ? ` (this home: <b>${x.days}</b>)` : ''}` : ''].filter(Boolean).join('<br>')}</p><p class="dl-sub">Realtor.com, also free on the map. For comparison only: not used in the estimate.</p></section>` : '';
  out.innerHTML = hero;
  more.innerHTML = `<div class="cp-cols"><div>${e.mid ? cpValueChart(cpRound(e.mid), H, last, fc, x, where) : ''}${cpRentChart(x)}${free}</div><div>${how}${seller}</div></div><button type="button" class="cp-link cp-br" data-cpbr>Buy this home now, wait, or rent? Open Buy or rent →</button> ${e.mid ? '<button type="button" class="cp-link cp-br" data-cprep>Print a report for this home →</button>' : ''}
    <p class="dl-sub">An estimate for information only. It is not an appraisal or financial advice. Have an agent or appraiser look at the home before you make an offer.</p>`;
  cpDeal(price, x, up || (cond === 'fix' ? Math.round((CP_FIX - 1) * 100) : 0), { v: cpRound(plain), s: ad.house, condo, adu: ad.A && !ad.bad ? ad.A : null, nogar: ad.nogar }); dlTiles();
}

// Fill the form from the county's records, only where the member hasn't typed something
async function cpLook(addr, zip, tok, known) {
  const note = cpEl('cpNote'), set = (k, v) => { const i = document.querySelector(`#cpForm [data-cp="${k}"]`); if (i && !i.value && v) i.value = (+v).toLocaleString('en-US', { useGrouping: k !== 'year' }); };
  try {
    note.textContent = 'Looking up the home in Los Angeles County’s records…';
    const r = known ? { a: known } : await cpFind(addr, zip); if (cpTok !== tok) return;
    if (!r.a) { note.textContent = r.many ? `Found ${r.many} homes at that address. Add the unit number, like “#4”, or fill in the facts below.` : 'We couldn’t find that address in the county’s records. Check it, or fill in the facts below.'; return; }
    const a = r.a, sold = cpSold(a), one = /^01/.test(a.UseCode), near = one ? cpNearby(a).catch(() => null) : null, past = one ? cpPast(a).catch(() => []) : null;
    if (sold && one) { a._rec = (await cpDates([a.AIN], a.Roll_Year))[String(a.AIN).replace(/\D/g, '')]; if (cpTok !== tok) return; sold.year = cpYear(sold.year, a._rec, +a.Roll_Year); }
    if (!one) { note.textContent = 'The county lists this as something other than a single home, so the lookup can’t be used. Fill in the facts below.'; return; }
    set('sqft', a.SQFTmain1); if (sold) { set('last', sold.price); set('year', sold.year); }
    if (a.Bedrooms1) { const b = document.querySelector(`#cpForm [data-cpbeds="${Math.min(5, a.Bedrooms1)}"]`); if (b) b.click(); }
    cpAuto = { a, comps: null };
    note.textContent = `Found: ${addr}. Filled in from Los Angeles County’s public records. Fix anything that looks wrong${sold ? '' : ', and add its last sale if you know it'}.`;
    const comps = await near; if (cpTok !== tok || !cpAuto) return; await cpExWait(a, comps, tok); if (cpTok !== tok || !cpAuto) return;
    cpAuto.comps = comps; cpAuto.sales = await past; if (sold && cpAuto) cpAuto.sales.forEach(q => { if (q.p === sold.price) q.y = sold.year; });
  } catch (e) { if (cpTok === tok) note.textContent = 'The county’s records aren’t answering right now. Try again in a minute, or fill in the facts below.'; }
}

async function cpLoad(zip, addr, demo, known) {
  const tok = { load: true }; cpTok = tok; cpZip = zip; cpPlace = null; cpModel = null; cpFree = null;
  const out = cpEl('cpOut'); out.innerHTML = addr && !demo ? cpLoading(...CP_WAIT) : cpLoading('Loading local prices…', 'Home prices and rents for this ZIP code.'); cpEl('cpMore').innerHTML = ''; cpEl('dlTop').hidden = true; dlView('value');
  const c = await brFind(zip);
  if (cpTok !== tok) return;
  if (!c) { tok.load = false; cpEl('cpNote').textContent = ''; tok.msg = `<div class="cp-empty"><b>We don’t have ZIP code ${esc(zip)}</b><p>Check the number, or try a ZIP code next to it.</p></div>`; cpRender(); return; }
  const area = known && known.src ? [known.src] : cpAreasOf(c, zip), look = demo || !addr || !c.county ? null : String(c.county.id) === '06037' ? cpLook(addr, zip, tok, known) : area.length ? cpAreaLook(area, addr, zip, tok, known) : null;
  if (!look && addr && !demo) cpEl('cpNote').textContent = `Found: ${addr}. We can’t look up homes in this area yet, so fill in the facts below.`;
  const [a, ca] = await Promise.all([brHist(c), c.county ? loadHist(c.county.id) : null, brMeta()]);
  const free = await fetch(LIVE + `/data/zip/${c.s}.json`).then(r => r.json()).then(d => (d[zip] || {}).v || {}).catch(() => null);
  await look; if (cpTok !== tok) return;
  cpModel = brModel(c, a, ca) || dlBasic(c);
  if (!Object.keys(cpModel.H || {}).length) { const h = nonEmpty(a.hpi_change) || (ca && nonEmpty(ca.hpi_change)); if (h) { cpModel.H = h; cpModel.hpiFrom = h === a.hpi_change ? 'here' : 'county'; } }
  cpCty = (ca && nonEmpty(ca.hpi_change)) || null; cpFree = free; cpHist = a; tok.load = false; cpPlace = Object.assign(Object.create(c), { addr: addr || '', demo: !!demo });
  cpRender();
}
// The home's own numbers go into the rental analysis below: its price (the asking price, or the middle estimate), bedrooms and repairs
let cpSent = null;
function cpReset() { cpSent = null; cpRender(); } // back to this home's own price and local numbers
function cpDeal(price, x, cond, facts) { // cond: what the condition does to the price, in %; the likely rent follows it, by less
  dlPrice = price;
  const c = Object.getPrototypeOf(cpPlace), now = [cpPlace.addr, cpZip, price, x.beds, x.fix, cond, facts.v, facts.s, facts.condo, JSON.stringify(facts.adu), facts.nogar].join('|'); if (now === cpSent) return; dlCond = cond || 0; dlFacts = facts;
  if (dlPlace !== c || dlHome !== cpPlace.addr) dlOwn = {};
  const pr = (cpSent || '').split('|'); cpSent = now; dlPlace = c; dlModel = cpModel; dlHome = cpPlace.addr;
  if (dlBeds !== Math.min(5, x.beds)) { dlBeds = Math.min(5, x.beds); delete dlOwn.rent; }
  if (price) { if (+pr[2] !== price || dlOwn.price == null) dlOwn.price = price; } else delete dlOwn.price;
  if (x.fix) dlOwn.fix = x.fix; else delete dlOwn.fix;
  dlRender();
}
const cpIsHome = s => { s = String(s || '').trim(); return /^https?:\/\/|^www\.|\.(com|net)\//i.test(s) || /^\d+(-\d+)?\s+\S*[a-z0-9]/i.test(s) && /[a-z]/i.test(s); };
function cpClose() { const w = cpEl('cpWrap'); if (!w) return; w.hidden = true; cpTok = {}; cpZip = ''; cpPlace = null; cpSent = null; cpClear(); cpEl('cpNote').textContent = ''; }
function cpClear() { cpAuto = null; cpPoolSet = cpStreetSet = null; cpAduS = CP_ADU0(); if (cpEl('cpPool')) cpExShow(null); document.querySelectorAll('#cpForm input').forEach(i => { i.value = ''; }); cpPress('avg'); document.querySelectorAll('#cpForm [data-cpdone]').forEach(q => cpOn(q, CP_DEF.includes(q.dataset.cpdone))); }
const cpOn = (q, on) => { q.classList.toggle('on', on); q.setAttribute('aria-pressed', on); };
const cpPress = k => document.querySelectorAll('#cpForm [data-cpcond]').forEach(q => { q.classList.toggle('on', q.dataset.cpcond === k); q.setAttribute('aria-pressed', q.dataset.cpcond === k); });
function cpStart() {
  const link = cpEl('dlPick'), form = cpEl('cpForm'), out = cpEl('cpWrap'), note = cpEl('cpNote'); if (!link) return;
  const setZip = z => { form.querySelector('[data-cpzip]').value = z; };
  const wait = () => { cpEl('cpOut').innerHTML = cpLoading(...CP_WAIT); cpEl('cpMore').innerHTML = ''; };
  new MutationObserver(() => note.classList.toggle('busy', /…$/.test(note.textContent))).observe(note, { childList: true, characterData: true, subtree: true }); // "Looking up the home…": a turning circle
  const take = cpTake = async () => {
    const had = note.textContent; if (!cpIsHome(link.value)) return; // a ZIP code, county or metro area: deal.js
    const r = cpParse(link.value); cpEl('cpWrap').hidden = false; if (!cpPlace) cpEl('dlTop').hidden = true; dlView('value');
    const by = !r.zip && /^\d+(-\d+)?\s/.test(r.addr) ? cpAreasBy(r.addr) : [];
    if (by.length) { // no ZIP code, but it names a place we cover
      const was = link.value; note.textContent = 'Looking for that address…'; wait();
      const got = await Promise.all(by.map(k => CP_AREAS[k].find(r.addr, '').catch(() => []))); if (link.value !== was) return;
      const f = got.filter((q, i) => q.length === 1 && q[0].src && /^\d{5}$/.test(q[0].zip || '') && cpCityOk(by[i], q[0], r.addr)).flat();
      if (f.length === 1) { r.zip = f[0].zip; r.known = f[0]; r.addr = `${cpAreaAt(f[0])}, ${cpTitle(f[0].city)}, ${CP_AREAS[f[0].src].st} ${r.zip}`; }
    }
    if (!r.zip && /^\d+\s/.test(r.addr) && !/\b(A[KLRZ]|C[OT]|D[CE]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY])\s*$/.test(r.addr.trim())) { // no ZIP code: Los Angeles County's records may still know it
      const was = link.value; note.textContent = 'Looking for that address…'; wait();
      const f = await cpFind(r.addr, '').catch(() => ({})); if (link.value !== was) return;
      const z = f.a && String(f.a.SitusZIP || '').slice(0, 5);
      if (/^\d{5}$/.test(z || '')) { r.zip = z; r.addr = `${cpTitle(f.a.SitusAddress)}, ${cpTitle(String(f.a.SitusCity || '').replace(/ CA$/, ''))}, CA ${z}`; r.known = f.a; }
    }
    if (!r.zip) {
      note.textContent = r.addr ? `Found: ${r.addr}. Now type its ZIP code below.` : 'No address found. Type the ZIP code below.';
      if (cpPlace) { cpClear(); setZip(''); cpTok = {}; cpZip = ''; cpPlace = null; cpEl('dlTop').hidden = true; } // another home: never leave the last one's facts or ZIP code
      cpTok = {}; cpZip = ''; cpRender();
      link._addr = r.addr; form.querySelector('[data-cpzip]').focus(); return; }
    if (r.zip === cpZip && r.addr === link._addr && cpPlace) { note.textContent = had; return; } // the same home again: keep its message
    note.textContent = r.addr ? `Found: ${r.addr}. Loading…` : 'ZIP code found. Now fill in the facts below.';
    if (cpPlace && (cpPlace.addr || cpPlace.demo || r.zip !== cpZip)) cpClear(); // another home: never mix its facts with the last one's
    link._addr = r.addr; setZip(r.zip); return cpLoad(r.zip, r.addr, false, r.known);
  };
  link.addEventListener('paste', () => setTimeout(take)); link.addEventListener('change', take);
  link.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); take(); } });
  let t; form.addEventListener('input', e => {
    const i = e.target;
    if (i.matches('[data-cpzip]')) { const z = i.value.trim(); if (/^\d{5}$/.test(z) && z !== cpZip) { if (link._addr && !cpPlace) note.textContent = `Found: ${link._addr}. Now fill in the facts below.`; cpLoad(z, link._addr); } return; }
    clearTimeout(t); t = setTimeout(cpRender, 250);
  });
  form.addEventListener('change', e => { // $1,234,567 is easier to check than 1234567
    const i = e.target; if (i.dataset.fmt) { const n = cpNum(i.value); if (n != null) i.value = n.toLocaleString('en-US'); }
  });
  form.addEventListener('submit', e => e.preventDefault());
  form.addEventListener('click', e => {
    const d = e.target.closest('[data-cpdone]'); if (d) { cpOn(d, !d.classList.contains('on')); cpRender(); return; }
    const po = e.target.closest('[data-cppool]'); if (po) { cpPoolSet = po.dataset.cppool; cpRender(); return; }
    const sb = e.target.closest('[data-cpstreet]'); if (sb) { cpStreetSet = sb.dataset.cpstreet; cpRender(); return; }
    const k = e.target.closest('[data-cpcond]'); if (k) { cpPress(k.dataset.cpcond); cpRender(); return; }
    const b = e.target.closest('[data-cpbeds]'); if (!b) return;
    form.querySelectorAll('[data-cpbeds]').forEach(q => { q.classList.toggle('on', q === b); q.setAttribute('aria-pressed', q === b); }); cpRender();
  });
  const tip = e => {
    out.querySelectorAll('.dl-tip').forEach(t => { t.hidden = true; }); out.querySelectorAll('.hot').forEach(n => n.classList.remove('hot'));
    const h = e.target.closest && e.target.closest('[data-cpy]'); if (!h) return;
    const w = h.closest('.dl-cw'), t = w.querySelector('.dl-tip'), i = +h.dataset.cpy, r = CP_CH[w.dataset.cpch][i]; w.querySelector(`[data-y="${i}"]`).classList.add('hot');
    t.innerHTML = `<strong>${r.y}</strong>${r.t.map(q => `<span>${q[0]}<b>${q[1]}</b></span>`).join('')}`; t.hidden = false;
    const b = h.getBoundingClientRect(), c = b.left - w.getBoundingClientRect().left + b.width / 2, W = w.clientWidth;
    t.style.left = Math.max(0, Math.min(W - t.offsetWidth, c < W / 2 ? c + 12 : c - t.offsetWidth - 12)) + 'px';
  };
  for (const ev of ['pointerover', 'click', 'focusin']) out.addEventListener(ev, tip);
  out.addEventListener('pointerleave', e => { if (e.pointerType !== 'touch') tip({ target: out }); });
  out.addEventListener('click', async e => {
    if (e.target.closest('[data-cpbr]')) { showTab('buyrent'); scrollTo(0, 0); if (typeof brUseHome === 'function') brUseHome(); return; }
    if (e.target.closest('[data-cprep]')) { showTab('report'); scrollTo(0, 0); repUseHome(); return; }
    if (e.target.closest('[data-cpdemo]')) {
      const D = { ask: '950,000', sqft: '1,850', last: '375,000', year: '2012', days: '62', orig: '985,000', c1p: '935,000', c1s: '1,800', c2p: '905,000', c2s: '1,760', c3p: '990,000', c3s: '2,000' };
      for (const [k, v] of Object.entries(D)) form.querySelector(`[data-cp="${k}"]`).value = v;
      form.querySelector('details').open = true; form.querySelector('[data-cpbeds="4"]').click();
      cpEl('cpWrap').hidden = false; setZip('91324'); link.value = ''; link._addr = 'Example home'; note.textContent = ''; cpLoad('91324', 'Example home', true); return;
    }
  });
  cpRender();
}
