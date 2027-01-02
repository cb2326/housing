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
