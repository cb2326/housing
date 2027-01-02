// Open Housing Atlas Premium: a pool, and a busy street or freeway, in the Deal analyzer's estimate (used by property.js and areas.js).
// Street: the US Department of Transportation's traffic counts (HPMS, 2024), one national map. A home counts as next to a street when the middle of its lot
// is within 45 meters of the street's middle line, and as by a freeway within 100 meters. Smaller streets, and one house back, showed no clear effect.
// How much each matters was measured on real sales (Jan 2027), each home against similar ones sold nearby, then pulled toward the average of 17 areas because
// some have few such homes. [20,000+ cars a day, 10,000 to 19,999, freeway] = % less. Listed only where the area's own sales show at least one of them clearly.
// On sales kept apart, this took away a steady overestimate (2.2% next to 20,000+ cars), but single homes still vary as much as before.
// Not tested yet in the counties of counties.js (noEx). No clear effect of its own: DC, New York City, Maryland row houses, the Twin Cities, Sarasota, Chesterfield County and Delaware County (OH). Condos weren't tested.
const CP_STREET = { la: [3.1, 2.4, 3.7], R: [3.2, 2.4, 2.2], wR: [3.6, 2.1, 4.4], wT: [3.6, 2.1, 4.4], dR: [5.7, 2, 3.5], dT: [5.7, 2, 3.5], mR: [2.4, 1.8, 1.6], mT: [2.4, 1.8, 1.6], cR: [4.9, 2.2, 2.8], pR: [3.7, 2.8, 3.3], kR: [2.2, 1.5, 3.4], kT: [2.2, 1.5, 3.4] };
// Pool, as a share of the price (log). LA County +5.9% (5,038 homes; its "pool and misc." code 0103 +12.6%, 213 homes; a spa without a pool, code 0104, +1.4% give
// or take 2.6, so nothing). New York City +7.2% (389 homes, pools drawn from aerial photos). Sarasota: +8% next to the county's own value, which already counts
// most of it, and +18% (full) when the records have it wrong.
const CP_POOL = { la: { c: 0.061, full: 0.061 }, yA: { c: 0.07, full: 0.07 }, sR: { c: 0.077, full: 0.169 } };
const CP_HPMS = 'https://services.arcgis.com/xOi1kZaI0eWDREZv/arcgis/rest/services/HPMS_National_Current/FeatureServer/0/query';
let cpExSay = {}; // the same facts in a few words, for the printable report
let cpPoolSet = null, cpStreetSet = null; // what the member pressed: 'yes'/'no'; 'quiet'/'busy'/'fw'
const cpExKind = a => a.kind || (cpHouse(a.UseCode) ? 'la' : ''), cpExAt = a => a.kind ? [a.la, a.lo] : [a.CENTER_LAT, a.CENTER_LON];
const cpPoolRec = a => a.kind ? (a.pool ? 1 : 0) : a.UseCode === '0101' ? 1 : a.UseCode === '0103' ? 1.9 : 0;
const cpPoolOf = a => cpPoolSet === 'no' ? 0 : cpPoolSet === 'yes' ? Math.max(1, cpPoolRec(a)) : cpPoolRec(a); // this home's, with the member's correction
function cpPoolAdd(a) { const P = CP_POOL[cpExKind(a)], r = cpPoolRec(a); return P ? P.c * r + P.full * (cpPoolOf(a) - r) : 0; }
function cpStreetCut(kind, st) { const T = CP_STREET[kind]; if (!T || !st) return 0; return Math.log(1 - ((st.cars >= 20000 ? T[0] : st.cars >= 10000 ? T[1] : 0) + (st.fw ? T[2] : 0)) / 100); }
const cpStreetOf = a => cpStreetSet === 'quiet' ? { cars: 0 } : cpStreetSet === 'busy' ? { cars: Math.max(10000, (a.st || {}).cars || 0) } : cpStreetSet === 'fw' ? { cars: 0, fw: true } : a.st || { cars: 0 };
// What to add to a nearby sale (log price) so that it has this home's street and pool
const cpExAdj = (home, q) => cpStreetCut(cpExKind(home), cpStreetOf(home)) - cpStreetCut(cpExKind(home), home.st ? q.st : null) + (home.kind && CP_POOL[home.kind] ? cpPoolAdd(home) - CP_POOL[home.kind].c * cpPoolRec(q) : 0);
function cpOffLine(la, lo, p) { // meters from a point to a line of [lon, lat]
  const kx = 111320 * Math.cos(la * Math.PI / 180), ky = 110900; let best = 1e9;
  for (let i = 1; i < p.length; i++) { const ax = (p[i - 1][0] - lo) * kx, ay = (p[i - 1][1] - la) * ky, dx = (p[i][0] - lo) * kx - ax, dy = (p[i][1] - la) * ky - ay, t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1))); best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy)); }
  return best;
}
// Marks the home and the homes sold nearby: st = {cars, fw}, and in New York City pool
async function cpExLoad(home, list) {
  const all = [home, ...(list || []).slice().sort((a, b) => a.mi - b.mi).slice(0, 399).map(q => q.q)].filter(a => cpExAt(a)[0]), jobs = [];
  jobs.push((async () => {
    const d = await cpGet(CP_HPMS, new URLSearchParams({ where: 'AADT>=10000', geometry: JSON.stringify({ points: all.map(a => cpExAt(a).slice().reverse()), spatialReference: { wkid: 4326 } }), geometryType: 'esriGeometryMultipoint', inSR: 4326, distance: 130, units: 'esriSRUnit_Meter', spatialRel: 'esriSpatialRelIntersects', outSR: 4326, outFields: 'AADT,F_SYSTEM', geometryPrecision: 5, maxAllowableOffset: 0.00003, f: 'json' }));
    if (!d.features) throw new Error('no answer');
    const L = d.features.filter(f => f.geometry).flatMap(f => f.geometry.paths.map(p => ({ p, n: f.attributes.AADT, fw: f.attributes.F_SYSTEM <= 2 })));
    for (const a of all) { const [la, lo] = cpExAt(a), st = { cars: 0, fw: false }; for (const r of L) { const m = cpOffLine(la, lo, r.p); if (r.fw) { if (m < 100) st.fw = true; } else if (m <= 45) st.cars = Math.max(st.cars, r.n); } a.st = st; }
  })());
  if (home.kind === 'yA') jobs.push((async () => {
    const la = all.map(a => a.la), lo = all.map(a => a.lo), e = 0.001, r = await cpNy('6uj9-35vn', { $select: 'the_geom', $where: `within_box(the_geom,${Math.max(...la) + e},${Math.min(...lo) - e},${Math.min(...la) - e},${Math.max(...lo) + e})`, $limit: 20000 });
    const P = r.filter(q => q.the_geom).map(q => { const g = q.the_geom.coordinates[0][0], x = g.map(v => v[0]), y = g.map(v => v[1]); return [(Math.min(...y) + Math.max(...y)) / 2, (Math.min(...x) + Math.max(...x)) / 2]; });
    for (const a of all) a.pool = P.some(p => Math.hypot((p[0] - a.la) * 111000, (p[1] - a.lo) * 84000) < 15); home.poolSeen = true;
  })());
  await Promise.allSettled(jobs);
}
// Waits up to 6 seconds; a later answer still gets used, and redraws
async function cpExWait(home, list, tok) { let late = false; const go = cpExLoad(home, list).then(() => { if (late && cpTok === tok && !tok.load) cpRender(); }); await Promise.race([go, new Promise(ok => setTimeout(() => { late = true; ok(); }, 6000))]); }
// The two boxes in the form. part: how much of the estimate comes from nearby sales (0 to 1); mid: the estimate
function cpExShow(a, mid, part) {
  const kind = a ? cpExKind(a) : '', A = a && a.kind ? CP_AREAS[a.src] : null, P = CP_POOL[kind], T = CP_STREET[kind], on = (k, v) => document.querySelectorAll(`#cpForm [data-${k}]`).forEach(b => cpOn(b, b.dataset[k] === v));
  const worth = e => mid && Math.abs(e) > 0.001 ? k$(cpRound(Math.abs(mid * (1 - Math.exp(-e * part))))) : '', condo = /U$/.test(kind), show = !!kind;
  cpEl('cpPool').hidden = !show || condo; cpEl('cpStr').hidden = !show; if (!show) return;
  const who = A ? (a.src === 'nyc' ? 'A city map made from aerial photos' : 'County records') : 'County records', here = A ? A.name : 'Los Angeles County', lack = A && a.src === 'nyc' && !a.poolSeen;
  cpEl('cpPool').querySelector('.dl-beds').hidden = !P; const has = P ? cpPoolOf(a) > 0 : false; on('cppool', has ? 'yes' : 'no');
  const rec = cpPoolRec(a), add = P ? worth(cpPoolAdd(a)) : '', n = { la: '5,038 pool homes sold in Los Angeles County', yA: '389 pool homes sold in New York City', sR: '4,770 pool homes sold in Sarasota County' }[kind];
  cpEl('cpPoolT').textContent = !P && A && A.noEx ? (kind === 'mpR' ? `County records list ${a.X[8] ? 'a pool, and the estimate already counts it' : 'no pool. If it has one, the estimate may be a little low'}.` : `We haven’t measured what a pool adds in ${here}, so nothing is added for one.`) : !P ? `The public records for ${here} don’t say which homes have a pool, so we can’t measure it there. The tax value we compare may already count one.`
    : (cpPoolSet ? 'You set this. ' : lack ? 'The pool map isn’t answering right now, so set this yourself. ' : rec > 1 ? 'County records list a pool plus other extras. ' : a.UseCode === '0104' ? 'County records list a spa but no pool. ' : `${who} ${A && a.src === 'nyc' ? (rec ? 'shows a pool' : 'shows no pool') : rec ? 'list a pool' : 'list no pool'}. `)
      + (has ? `It adds about ${add}, measured on ${n}.` : 'Press Yes if it has one.') + (kind === 'la' ? ' A spa on its own adds nothing: 163 homes with only a spa didn’t clearly sell for more.' : '');
  const st = a.st, now = cpStreetOf(a), cut = worth(cpStreetCut(kind, now)), cars = st && st.cars ? (Math.round(st.cars / 100) * 100).toLocaleString('en-US') : '';
  cpEl('cpStr').querySelector('.dl-beds').hidden = !T; on('cpstreet', now.fw ? 'fw' : now.cars ? 'busy' : 'quiet');
  const near = !st ? 'Traffic counts aren’t answering right now. ' : st.fw || cars ? `${[cars ? `About ${cars} cars a day pass right next to it` : '', st.fw ? `${cars ? 'a' : 'A'} freeway is within about 330 feet` : ''].filter(Boolean).join(', and ')} (US Department of Transportation, 2024). ` : 'No freeway, and no street with 10,000 or more cars a day, is right next to it (US Department of Transportation, 2024). ';
  cpEl('cpStrT').textContent = (cpStreetSet ? 'You set this. ' : near) + (!T ? (st && (st.fw || cars) ? condo ? 'We haven’t tested what that does to condo prices, so nothing is taken off.' : A && A.noEx ? `We haven’t tested what that does to prices in ${here} yet, so nothing is taken off. Expect it to sell for a little less.` : `In our test, homes like that in ${here} didn’t clearly sell for less, so nothing is taken off.` : '') : cut ? `It takes about ${cut} off. That’s the average in real sales ${a.kind ? `in ${here}` : 'here'}: a wall, trees or the way it faces can change it.` : st || cpStreetSet ? '' : 'If it’s on a busy street, press Busy.');
  cpExSay = { pool: condo ? '' : !P && A && A.noEx ? (kind === 'mpR' ? a.X[8] ? 'Yes, already counted' : 'None listed' : 'Not measured here') : !P ? 'The records don’t say' : has ? `Yes${add ? `, adds about ${add}` : ''}` : 'No', street: cpStreetSet || st ? now.fw || now.cars ? `${[now.cars ? cars ? `${cars} cars a day` : 'Busy street' : '', now.fw ? now.cars ? 'by a freeway' : 'By a freeway' : ''].filter(Boolean).join(', ')}${cut ? `, about ${cut} off` : ''}` : 'Not on a busy street' : 'Not checked' };
}
// Garage and ADU, set by the member: the records rarely show them. Measured January 2027, each home against similar ones sold within 0.7 miles:
// - no garage: -3.1% in Minneapolis-St. Paul (5,461 homes without one), -3.7% in Forsyth County NC (4,868), -4.6% in Lake County IL (913). Redfin, 2018 sales: 3.5% in Los Angeles. We use 4%.
// - an ADU counts like extra living space. In seven areas a home 1% bigger sold for 0.37% to 0.60% more, about 0.48%: a square root. In Volusia FL (152 homes) and Clark WA (73), where the
//   county's size already counts a second building, those homes sold for what their size says (0% and -2%, give or take 4 to 6). In the City of Los Angeles 93 homes with a finished garage ADU and no other
//   recent permit sold for about 21% more (plus or minus 4), but some were surely remodeled too; published studies say 6.5% to 9%. Our rule gives about 13% for a 400 sq ft ADU on a 1,450 sq ft home.
// - ADU rent: HUD's rent for its bedrooms (the ZIP code's and the county's, averaged), by size ^ 0.4. Against 130 small houses and guest houses advertised in LA, Portland, Denver and Miami: half within 11%; Miami about 30% high.
// - rent without a garage: -4%, our estimate. The Census survey says 13% less, but the same survey says 12% less for prices, against 3% to 5% next door: most of it is the neighborhood.
const CP_NOGAR = 0.96, CP_ADU0 = () => ({ type: 'no', gar: true, s: null, b: null, inc: null, aft: null }), CP_ADUN = ['studio', '1-bedroom', '2-bedroom', '3-bedroom'], CP_ADUT = [450, 620, 880, 1150];
let cpAduS = CP_ADU0();
const cpAduInc = () => cpAduS.inc ?? (!!cpAuto && cpAuto.a.src === 'volusia'); // Volusia County's size adds up every building on the lot
const cpAduOf = () => { const q = cpAduS, g = q.type === 'gar'; b = q.b ?? (g ? 0 : 1); return q.type === 'no' ? null : { type: q.type, s: q.s || (g ? [400, 450, 600, 800] : [450, 650, 900, 1150])[b], b, inc: cpAduInc() }; };
// What they do to the estimate. f: the home next to one with a garage and no ADU; tf: what the last sale doesn't include yet; house: the main house's own size
function cpAduFx(x, condo) {
  const A = condo ? null : cpAduOf(), aft = cpAduS.aft ?? (x.year != null && x.year < 2018), nogar = !condo && cpAduS.type !== 'gar' && !cpAduS.gar, ok = A && x.sqft && A.s < x.sqft * (A.inc ? 0.8 : 1.5);
  const af = ok && !A.inc ? Math.sqrt(1 + A.s / x.sqft) : 1, house = ok && A.inc ? x.sqft - A.s : x.sqft || 0;
  return { A, aft, nogar, af, f: af * (nogar ? CP_NOGAR : 1), tf: aft ? af : 1, house, hf: ok && A.inc ? Math.sqrt(house / x.sqft) : 1, bad: A && x.sqft && !ok };
}
function cpAduTxt(F, last) { // for "How we got it"
  const p = [F.af > 1 ? `we add ${((F.af - 1) * 100).toFixed(0)}% for the ADU (${F.A.s.toLocaleString('en-US')} sq ft, counted as extra living space)` : '', F.nogar && !last ? 'we take off 4% because there’s no garage' : ''].filter(Boolean).join(', and ');
  return p ? ` ${p[0].toUpperCase()}${p.slice(1)}.` : '';
}
function cpAduShow(F, x, condo, mid, part) { // part: how much of the estimate comes from nearby sales (0 to 1)
  const box = cpEl('cpAdu'); if (!box) return; box.hidden = condo; if (condo) return;
  const q = cpAduS, A = F.A, on = (k, v) => box.querySelectorAll(`[data-${k}]`).forEach(b => cpOn(b, b.dataset[k] === String(v)));
  on('adutype', q.type); on('adugar', q.gar ? 'yes' : 'no'); cpEl('cpGar').hidden = q.type === 'gar'; cpEl('cpAduMore').hidden = !A;
  if (A) { on('adubeds', A.b); const i = cpEl('cpAduS'); i.placeholder = A.s; if (document.activeElement !== i) i.value = q.s || ''; cpOn(cpEl('cpAduInc'), A.inc); const a = cpEl('cpAduAft'); a.hidden = !x.year || A.inc; cpOn(a, F.aft); a.textContent = `Added after the ${x.year || ''} sale`; }
  const add = mid && F.af > 1 ? cpRound(mid * (1 - Math.pow(F.af, -(F.aft ? 1 : part)))) : 0, was = add && !F.aft && part < 0.98;
  cpEl('cpAduT').textContent = !A ? '' : F.bad ? 'Check the ADU’s size: it looks too big for this home.' : !x.sqft ? 'Type the home’s size above to count the ADU in its value. Its rent is counted below.'
    : A.inc ? 'The size above already counts it, so nothing more is added to the value. Its rent is added below.' : `${add ? `Adds about ${k$(add)}. ` : ''}We count it as extra living space. ${was ? `If it was built after the ${x.year} sale, press the button above: that price wouldn’t include it. ` : ''}${q.type === 'gar' ? 'In Los Angeles, homes with a garage ADU sold for even more, but many were remodeled too. ' : ''}Without permits, expect less. Check your city’s rules before renting out both.`;
  cpEl('cpGarT').textContent = q.gar || q.type === 'gar' ? '' : 'Homes without a garage sold for 3% to 5% less in the three areas where we could check. We take off 4%.';
}
// The ADU's own rent, and the house without a garage, on top of the house's likely rent. Every county has HUD rents, so this works everywhere
function dlAduRent(m, A) {
  const at = b => { const k = 'fmr_' + b + 'br', z = m.c.v[k], c = m.c.zip && m.c.county ? m.c.county.v[k] : null, h = z != null && c != null ? Math.sqrt(z * c) : z ?? c; return h == null ? null : { b, z, c, h, f: Math.pow(Math.max(250, Math.min(1200, A.s)) / CP_ADUT[b], 0.4) }; };
  const all = [0, 1, 2, 3].filter(b => b <= A.b).map(at).filter(Boolean); if (!all.length) return null;
  const { b, z, c, h, f } = all.reduce((p, q) => q.h * q.f >= p.h * p.f ? q : p); // (one more bedroom in the same space never rents for less)
  return { r: h * f, t: `HUD’s ${CP_ADUN[b]} rent here, about ${k$(h)}${z != null && c != null ? ' (between the ZIP code’s and the county’s)' : ''}, ${Math.abs(f - 1) < 0.005 ? 'the usual size' : `${f > 1 ? '+' : '−'}${Math.abs((f - 1) * 100).toFixed(0)}% for ${A.s.toLocaleString('en-US')} sq ft`} = ${k$(h * f)}. In our check on 130 small homes for rent in four cities, half were within about 11%. Miami’s ran about 30% lower than this` };
}
function dlRentAll(m, hud, price) {
  const g = dlHomeRent(m) || dlRent(m, hud, price), F = dlFacts; if (!F || g.mid == null || !(F.nogar || F.adu)) return g;
  const o = Object.assign({}, g, { more: [] }), n = F.nogar ? CP_NOGAR : 1; o.mid *= n; o.lo *= n; o.hi *= n;
  if (F.nogar) o.more.push(['No garage', `−4% = ${k$(o.mid)}. Our estimate: the same as what it does to the price`]);
  const a = F.adu && dlAduRent(m, F.adu); if (!a) { o.rng = `after the steps above: ${k$(Math.round(o.lo / 25) * 25)} to ${k$(Math.round(o.hi / 25) * 25)}`; return o; }
  o.main = Math.round(o.mid / 25) * 25; o.adu = Math.round(a.r / 25) * 25; o.more.push(['ADU', a.t], ['House + ADU', `${k$(o.main)} + ${k$(o.adu)} = ${k$(o.main + o.adu)}, rented to two households`]);
  o.mid = o.main + o.adu; o.lo += o.adu * 0.85; o.hi += o.adu * 1.15; o.rng = `the house’s own range, plus the ADU’s rent − 15% to + 15%: ${k$(Math.round(o.lo / 25) * 25)} to ${k$(Math.round(o.hi / 25) * 25)}`; return o;
}
document.addEventListener('click', e => {
  const b = e.target.closest && e.target.closest('#cpAdu button'); if (!b) return; const d = b.dataset, q = cpAduS;
  if (d.adutype) cpAduS = Object.assign(CP_ADU0(), { gar: q.gar, type: d.adutype }); else if (d.adugar) q.gar = d.adugar === 'yes'; else if (d.adubeds) q.b = +d.adubeds; else if (b.id === 'cpAduInc') q.inc = !cpAduInc(); else if (b.id === 'cpAduAft') q.aft = !b.classList.contains('on');
  cpRender();
});
document.addEventListener('input', e => { if (e.target.id === 'cpAduS') cpAduS.s = cpNum(e.target.value) || null; });
