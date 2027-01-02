// Open Housing Atlas Premium: where else a home can be looked up by its address (property.js does Los Angeles County).
//  - Washington, DC: the Office of Tax and Revenue's property records, through the city's open map service (CC BY 4.0).
//  - Maryland, the whole state: the State Department of Assessments and Taxation's records, on opendata.maryland.gov (public domain).
//  - Raleigh (Wake County, NC): Wake County GIS (CC BY 4.0).
//  - Twin Cities, MN (Anoka, Carver, Dakota, Ramsey, Scott and Washington counties): the Metropolitan Council's parcel points (public domain).
//    Not Hennepin County (Minneapolis): it leaves home sizes out.
// All publish real sale prices and dates and each home's assessed value, which the assessors set at market value. DC and Maryland also say which
// were ordinary market sales. Owner names are never asked for.
//  - Denver, CO: the city's parcels, sales and home records (CC BY 3.0), with the kind of deed: only warranty deeds count as ordinary sales.
//  - Miami-Dade County, FL: the Property Appraiser's records, with its own mark for ordinary ("qualified") sales.
//  - Columbus (Franklin County, OH): the County Auditor's records; its separate list of valid sales gives the home's own last sale.
//  - New York City: one-family houses only, from the city's sales list and PLUTO (NYC Open Data).
// Those four are less close, so each home is marked firm or rough. Firm: its nearby sales agree (spread under tau), or its own last sale 2 to 25 years ago
// lands within 20% of them. The cutoff was picked on the learning half of the map and scored on the other half: see firm and rough [sales, half within %].
// Tried in Dec 2026 and left out, half within: Denver condos 10.2%, Chicago houses 13.1%, New York City 2-family 14.6%. Chicago townhouses did well (6.2%), but on only 227 sales in 6 townships.
// The value: homes sold nearby, each adjusted to this home (size, assessed value, lot, age, build quality; in DC also bathrooms, condition and
// year remodeled), the best matches counting most, then mixed with the home's own last sale. How much each thing counts was learned on
// half of the map and tested on the other half (Dec 2026), on sales since June 2026 (DC: May), using only homes that sold before each one. Half were within:
// DC houses 6.9% (992 sales), Maryland row and town houses 6.0% (2,991), detached houses 8.6% (2,992), condos 7.0% (1,627).
// Raleigh houses 5.5% (2,000), townhouses 4.4% (1,253); Twin Cities houses 7.9% (1,999), townhouses 5.8% (368), condos 7.0% (143).
// (Those two list only the newest sale, so the last sale's weight couldn't be tested there: it counts only when under a year old.)
// (DC rates condition itself, maybe updated after some of those sales: 9.8% without condition and remodeling, before the last sale is mixed in.)
// Added Jan 2027, same test on sales since June 2026, half within: Portland, OR houses 7.6% (2,497), Vancouver, WA houses 6.1% (1,109), townhouses 6.8% (60),
// condos 8.5% (87), Chesterfield County, VA 6.1% (1,632), Sarasota County, FL houses 8.1% (1,891), Delaware County, OH houses 7.7% (696), condos 5.4% (130).
// Left out: Philadelphia 15-19%, Cleveland 15.7%, Toledo 13.3%, Connecticut 12%, Greensboro 10.9%; Weld County, CO (its terms say internal use only).
// Streets and pools: extras.js. 16 more counties, added Jan 2027: counties.js.
// B: with the assessed value; B0: without one (a new home). share: how much the last sale counts at 0-5, 6-8, 9-12, 13-18, 19+ years old (0-1 counts
// for half: a judgment, as the few homes resold that fast were mostly flips). r5, r7: half-width that held 5 and 7 in 10 real prices.
const CP_KIND = {
  dc: { n: 'DC houses', test: 992, near: 7, B: [0.288, 0.243, 0.072, -0.002, 0.036, 0.038, 0.122, 0.042], B0: [0.399, 0, 0.067, -0.011, 0.08, 0.061, 0.116, 0.048], share: [0.15, 0.25, 0.15, 0.05, 0.1], r5: [0.053, 0.348, 0.001, -0.019], r7: [0.102, 0.437, 0.024, -0.044] },
  T: { n: 'Maryland row and town houses', test: 2991, near: 6, B: [0.235, 0.435, 0.038, 0.002, 0.063], B0: [0.463, 0, 0.082, 0.015, 0.098], share: [0.35, 0.25, 0.15, 0.2, 0.15], r5: [0.008, 0.91, 0.059, -0.02], r7: [0.021, 1.447, 0.086, -0.034] },
  R: { n: 'Maryland houses', test: 2992, near: 9, B: [0.162, 0.527, 0.038, 0.004, 0.038], B0: [0.463, 0, 0.082, 0.015, 0.098], share: [0.45, 0.5, 0.5, 0.3, 0.25], r5: [0.05, 0.535, 0.156, -0.039], r7: [0.075, 0.943, 0.225, -0.064] },
  U: { n: 'Maryland condos', test: 1627, near: 7, B: [0.122, 0.821, 0, -0.001, 0], B0: [0.744, 0, 0, 0.021, 0], share: [0.45, 0.3, 0.15, 0.25, 0.1], r5: [0.04, 0.506, 0.15, -0.03], r7: [0.082, 0.637, 0.177, -0.053] },
  wR: { n: 'Raleigh-area houses', test: 2000, near: 6, B: [0.09, 0.85, 0.033, 0.003], B0: [0.463, 0, 0.082, 0.015], share: [0, 0, 0, 0, 0], r5: [0.024, 0.551, 0, 0], r7: [0.035, 0.932, 0, 0] },
  wT: { n: 'Raleigh-area townhouses', test: 1253, near: 5, B: [0.216, 0.664, 0.067, 0.018], B0: [0.463, 0, 0.082, 0.015], share: [0, 0, 0, 0, 0], r5: [0.01, 0.706, 0, 0], r7: [0.02, 1.04, 0, 0] },
  nR: { n: 'Twin Cities houses', test: 1999, near: 8, B: [0.19, 0.65, 0.059, 0.009], B0: [0.463, 0, 0.082, 0.015], share: [0, 0, 0, 0, 0], r5: [0.028, 0.645, 0, 0], r7: [0.056, 0.925, 0, 0] },
  nT: { n: 'Twin Cities townhouses', test: 368, near: 6, B: [0.259, 0.548, 0.021, 0.023], B0: [0.463, 0, 0.082, 0.015], share: [0, 0, 0, 0, 0], r5: [0.033, 0.461, 0, 0], r7: [0.06, 0.632, 0, 0] },
  nU: { n: 'Twin Cities condos', test: 143, near: 7, B: [0.167, 0.916, 0, -0.002], B0: [0.744, 0, 0, 0.021], share: [0, 0, 0, 0, 0], r5: [0.021, 0.583, 0, 0], r7: [0.026, 1.055, 0, 0] },
  // s0: how much a last sale 0-1 years old counts. Homes resold that fast were mostly flips, so the test alone said 0 (Columbus 0.4); half is a judgment, and the results below include it.
  dR: { n: 'Denver houses', test: 1562, near: 10, tau: 0.14, firm: [1251, 9], rough: [311, 18], B: [0.117, 0.799, 0.01, 0.005], B0: [0.463, 0, 0.082, 0.015], s0: 0.5, share: [0.4, 0.3, 0.35, 0, 0], r5: [0.061, 0.604, 0.24, -0.071], r7: [0.127, 0.914, 0.457, -0.143] },
  dT: { n: 'Denver row houses', test: 351, near: 9, B: [0.233, 0.642, 0.092, -0.001], B0: [0.463, 0, 0.082, 0.015], s0: 0.5, share: [0.25, 0.1, 0.2, 0, 0], r5: [0.038, 0.696, 0.09, -0.04], r7: [0.102, 0.691, 0.234, -0.073] },
  mR: { n: 'Miami-area houses', test: 2220, near: 10, tau: 0.1, firm: [1397, 8], rough: [823, 14], B: [0.137, 0.709, 0.028, 0.009], B0: [0.463, 0, 0.082, 0.015], s0: 0.5, share: [0.3, 0.2, 0.1, 0.05, 0.1], r5: [0.054, 0.586, 0.139, -0.04], r7: [0.09, 0.884, 0.241, -0.057] },
  mT: { n: 'Miami-area townhouses', test: 413, near: 4, B: [0.067, 0.925, 0.01, 0.002], B0: [0.463, 0, 0.082, 0.015], s0: 0.5, share: [0, 0.05, 0, 0, 0.05], r5: [0.026, 0.522, 0.015, -0.008], r7: [0.048, 0.574, 0.049, -0.015] },
  mU: { n: 'Miami-area condos', test: 1997, near: 9, tau: 0.14, firm: [1759, 8], rough: [238, 15], B: [0.017, 0.953, 0, 0.001], B0: [0.744, 0, 0, 0.021], s0: 0.5, share: [0.05, 0.1, 0, 0, 0], r5: [0.026, 0.646, -0.066, 0.011], r7: [0.055, 0.955, -0.044, 0] },
  cR: { n: 'Columbus-area houses', test: 3500, near: 10, tau: 0.14, firm: [2120, 7], rough: [1380, 20], B: [0.157, 0.572, 0.045, 0.013], B0: [0.463, 0, 0.082, 0.015], s0: 0.5, share: [0.6, 0.25, 0, 0, 0], r5: [0.014, 0.787, 0.216, -0.051], r7: [0.033, 1.27, 0.351, -0.089] },
  cU: { n: 'Columbus-area condos', test: 799, near: 7, tau: 0.14, firm: [722, 6], rough: [77, 17], B: [0.084, 0.89, 0, 0.004], B0: [0.744, 0, 0, 0.021], s0: 0.5, share: [0.4, 0.1, 0, 0, 0], r5: [0.043, 0.332, 0.026, -0.028], r7: [0.056, 0.789, -0.094, -0.025] },
  yA: { n: 'one-family houses in New York City', test: 2183, near: 12, tau: 0.1, firm: [676, 9], rough: [1507, 14], B: [0.18, 0.397, 0.152, 0.01], B0: [0.463, 0, 0.082, 0.015], s0: 0.5, share: [0.3, 0.5, 0.65, 0, 0], r5: [0.025, 0.665, 0.41, -0.051], r7: [0.048, 1.046, 0.515, -0.078] },
  pR: { n: 'Portland-area houses', test: 2497, near: 8, tau: 0.14, firm: [2104, 7], rough: [393, 11], B: [0.167, 0.569, 0.062, 0.008], B0: [0.463, 0, 0.082, 0.015], share: [0, 0, 0, 0, 0], r5: [0.027, 0.541, 0, 0], r7: [0.037, 1.005, 0, 0] },
  kR: { n: 'houses in the Vancouver, WA area', test: 1109, near: 6, tau: 0.14, firm: [1019, 6], rough: [90, 11], B: [0.07, 0.769, 0.041, 0.009], B0: [0.463, 0, 0.082, 0.015], share: [0, 0, 0, 0, 0], r5: [0.043, 0.279, 0, 0], r7: [0.063, 0.668, 0, 0] },
  kT: { n: 'townhouses in the Vancouver, WA area', test: 60, near: 7, B: [-0.191, 0.976, 0.076, 0.037], B0: [0.463, 0, 0.082, 0.015], share: [0, 0, 0, 0, 0], r5: [0.039, 0.412, 0, 0], r7: [0.032, 1.114, 0, 0] },
  kU: { n: 'condos in the Vancouver, WA area', test: 87, near: 9, B: [-0.021, 0.793, 0, 0.022], B0: [0.744, 0, 0, 0.021], share: [0, 0, 0, 0, 0], r5: [0.034, 0.583, 0, 0], r7: [0.112, 0.283, 0, 0] },
  xR: { n: 'homes in Chesterfield County, VA', test: 1632, near: 6, tau: 0.14, firm: [1513, 6], rough: [119, 11], B: [0.102, 0.693, 0.009, 0.013], B0: [0.463, 0, 0.082, 0.015], share: [0, 0, 0, 0, 0], r5: [0.025, 0.507, 0, 0], r7: [0.034, 0.926, 0, 0] },
  sR: { n: 'Sarasota County houses', test: 1891, near: 8, tau: 0.14, firm: [1685, 8], rough: [206, 12], B: [0.2, 0.736, 0.057, 0.013], B0: [0.463, 0, 0.082, 0.015], share: [0, 0, 0, 0, 0], r5: [0.043, 0.478, 0, 0], r7: [0.075, 0.791, 0, 0] },
  oR: { n: 'houses in Delaware County, OH', test: 696, near: 8, tau: 0.14, firm: [571, 7], rough: [125, 13], B: [0.129, 0.737, 0.028, -0.006], B0: [0.463, 0, 0.082, 0.015], share: [0, 0, 0, 0, 0], r5: [0.014, 0.726, 0, 0], r7: [0.012, 1.41, 0, 0] },
  oU: { n: 'condos in Delaware County, OH', test: 130, near: 5, B: [0.097, 0.692, 0, 0.04], B0: [0.744, 0, 0, 0.021], share: [0, 0, 0, 0, 0], r5: [0.06, 0.056, 0, 0], r7: [0.085, 0.087, 0, 0] }
};
const cpDay = 864e5;
async function cpGet(url, body) { // one quick retry: both services now and then drop a request
  for (let i = 0; ; i++) {
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), 12000);
    try { const r = await fetch(url, { signal: ac.signal, credentials: 'omit', ...(body ? { method: 'POST', body } : {}) }), d = await r.json(); if (!r.ok || d.error) throw new Error('no answer'); return d; }
    catch (e) { if (i) throw e; } finally { clearTimeout(t); }
  }
}
// Street names: "5008 Lake Circle West" and "5008 LAKE CIR W" are the same
const CP_WORD = { NORTHWEST: 'NW', NORTHEAST: 'NE', SOUTHWEST: 'SW', SOUTHEAST: 'SE', NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W', CIRCLE: 'CIR', SQUARE: 'SQ', TERR: 'TER', CRT: 'CT', CRESCENT: 'CRES', ALLEY: 'ALY', PIKE: 'PIKE', PLAZA: 'PLZ', COVE: 'CV', GARTH: 'GARTH' };
const cpWords = s => String(s || '').toUpperCase().replace(/'/g, '').replace(/[^A-Z0-9 ]+/g, ' ').trim().split(/\s+/).map(x => CP_SFX[x] || CP_WORD[x] || x.replace(/^(\d+)(ST|ND|RD|TH)$/, '$1')); // ("77th St" and "77 ST" too)
function cpMatch(list, addr) { // the homes whose address (q.ad) is what was typed
  const t = cpWords(addr), dirs = /^(N|S|E|W|NW|NE|SW|SE)$/, has = (a, b) => b.length > 1 && b.every((w, i) => w === a[i]);
  const drop = a => a.filter((w, i) => i < 1 || !dirs.test(w)), bare = a => { const b = drop(a); return b.length > 2 ? b.slice(0, -1) : b; };
  for (const f of [a => has(t, a), a => has(drop(t), drop(a)), a => has(drop(t), bare(a))]) {
    const r = list.filter(q => f(cpWords(q.ad))); if (!r.length) continue;
    const full = Math.max(...r.map(q => cpWords(q.ad).length)); return r.length > 1 ? r.filter(q => cpWords(q.ad).length === full) : r; // "Park Hill" before "Park"
  }
  return [];
}
const cpUnit = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^0+/, '');

// ---- Maryland
const CP_MD = 'https://opendata.maryland.gov/resource/ed4q-f8tm.json?', CP_MDF = {
  id: 'account_id_mdp_field_acctid', ad: 'mdp_street_address_mdp_field_address', un: 'premise_address_condominium_unit_no_sdat_field_28', un2: 'mdp_street_address_units_mdp_field_strtunt', city: 'premise_address_city_mdp_field_premcity_sdat_field_25', zip: 'premise_address_zip_code_mdp_field_premzip_sdat_field_26', zip2: 'mdp_street_address_zip_code_mdp_field_zipcode',
  lu: 'land_use_code_mdp_field_lu_desclu_sdat_field_50', s: 'c_a_m_a_system_data_structure_area_sq_ft_mdp_field_sqftstrc_sdat_field_241', yb: 'c_a_m_a_system_data_year_built_yyyy_mdp_field_yearblt_sdat_field_235', dt: 'additional_c_a_m_a_data_dwelling_type_mdp_field_strubldg_sdat_field_265',
  gr: 'c_a_m_a_system_data_dwelling_grade_code_and_description_mdp_field_strugrad_strudesc_sdat_field_230', la: 'mdp_latitude_mdp_field_digycord_converted_to_wgs84', lo: 'mdp_longitude_mdp_field_digxcord_converted_to_wgs84', lot: 'c_a_m_a_system_data_land_area_mdp_field_landarea_sdat_field_242', lum: 'c_a_m_a_system_data_land_unit_of_measure_mdp_field_luom_sdat_field_243',
  al: 'current_cycle_data_land_value_mdp_field_names_nfmlndvl_curlndvl_and_sallndvl_sdat_field_164', ai: 'current_cycle_data_improvements_value_mdp_field_names_nfmimpvl_curimpvl_and_salimpvl_sdat_field_165',
  d1: 'sales_segment_1_transfer_date_yyyy_mm_dd_mdp_field_tradate_sdat_field_89', p1: 'sales_segment_1_consideration_mdp_field_considr1_sdat_field_90', c1: 'sales_segment_1_how_conveyed_ind_mdp_field_convey1_sdat_field_87',
  d2: 'sales_segment_2_transfer_date_yyyy_mm_dd_sdat_field_109', p2: 'sales_segment_2_consideration_sdat_field_110', c2: 'sales_segment_2_how_conveyed_ind_sdat_field_107', d3: 'sales_segment_3_transfer_date_yyyy_mm_dd_sdat_field_129', p3: 'sales_segment_3_consideration_sdat_field_130', c3: 'sales_segment_3_how_conveyed_ind_sdat_field_127' };
const CP_MDS = Object.entries(CP_MDF).map(([k, v]) => `${v} as ${k}`).join(','), CP_MDU = `${CP_MDF.lu} in('Residential (R)','Town House (TH)','Residential Condominium (U)')`;
const cpMdDate = s => { const m = /^(\d{4})\.(\d\d)\.(\d\d)$/.exec(s || ''), t = m && +m[2] ? Date.UTC(+m[1], m[2] - 1, +m[3] || 1) : 0; return t && t <= Date.now() && +m[1] > 1950 ? t : 0; };
const cpMdAsk = (where, n) => cpGet(CP_MD + new URLSearchParams({ $select: CP_MDS, $where: where, $limit: n || 50 }));
function cpMdHome(r) {
  const lot = (+r.lot || 0) * (r.lum === 'A' ? 43560 : 1), yb = +r.yb || 0, g = +((String(r.gr || '').match(/\((\d+)\)/) || [])[1] || 0), ai = +r.ai || 0;
  const sales = [1, 2, 3].map(i => ({ t: cpMdDate(r['d' + i]), p: +r['p' + i] || 0, ok: /^(Private )?arms-length transfer, Improved/i.test(r['c' + i] || '') })).filter(q => q.t && q.ok && q.p >= 40000);
  return { src: 'md', id: r.id, ad: r.ad, un: cpUnit(r.un) || cpUnit(String(r.un2 || '').replace(/\b(unit|apt)\b/i, '')), city: r.city, zip: r.zip, kind: /Condominium/.test(r.lu + (r.dt || '')) ? 'U' : /Center|End Unit/.test(r.dt || '') ? 'T' : 'R', s: +r.s || 0, la: +r.la, lo: +r.lo, a: ai > 0 ? (+r.al || 0) + ai : 0, sales,
    X: [0, 0, Math.log(Math.max(1000, Math.min(200000, lot || 5000))), (yb > 1700 ? Math.max(1900, yb) : 1970) / 10, g || 4] };
}
// ---- Washington, DC (houses and row houses; condo records there have no assessed value to match on yet)
const CP_DC = 'https://maps2.dcgis.dc.gov/dcgis/rest/services/DCGIS_DATA/Property_and_Land_WebMercator/MapServer/', CP_DCO = 'SSL,PREMISEADD,SALEPRICE,SALEDATE,ACCEPTCODE,LANDAREA,NEWTOTAL';
const cpDcAsk = (layer, p) => cpGet(CP_DC + layer + '/query', new URLSearchParams(Object.assign({ returnGeometry: 'false', f: 'json' }, p))).then(d => d.features || []);
const CP_GEO = { returnGeometry: 'true', outSR: 4326, geometryPrecision: 5, maxAllowableOffset: 0.0001 };
async function cpDcFacts(parcels) { // adds the building's facts to each lot
  const by = {}, ids = [...new Set(parcels.map(f => f.attributes.SSL).filter(Boolean))], parts = []; for (let i = 0; i < ids.length; i += 300) parts.push(ids.slice(i, i + 300));
  (await Promise.all(parts.map(p => cpDcAsk(25, { where: `SSL IN (${p.map(x => `'${String(x).replace(/'/g, '')}'`).join(',')})`, outFields: 'SSL,BATHRM,HF_BATHRM,BEDRM,AYB,YR_RMDL,GBA,GRADE,CNDTN,CNDTN_D' })))).flat().forEach(f => { const q = f.attributes; if (!by[q.SSL] || (q.GBA || 0) > (by[q.SSL].GBA || 0)) by[q.SSL] = q; });
  // the city empties its building table while reloading it (seen January 1, 2027): that's "not answering", not "no such home"
  if (ids.length && !Object.keys(by).length && !(await cpGet(CP_DC + '25/query', new URLSearchParams({ where: '1=1', returnCountOnly: 'true', f: 'json' }))).count) throw new Error('no answer');
  return parcels.filter(f => by[f.attributes.SSL] && f.geometry && f.geometry.rings).map(f => {
    const o = f.attributes, b = by[o.SSL], r = f.geometry.rings[0], mid = i => r.reduce((t, c) => t + c[i], 0) / r.length, yr = b.YR_RMDL || 0;
    return { src: 'dc', id: o.SSL, ad: String(o.PREMISEADD || '').replace(/\s+WASHINGTON\s+DC.*$/, ''), zip: (String(o.PREMISEADD || '').match(/DC (\d{5})/) || [])[1] || '', city: 'Washington', un: '', kind: 'dc', s: b.GBA || 0, beds: b.BEDRM || 0, la: mid(1), lo: mid(0), a: o.NEWTOTAL || 0, cond: b.CNDTN_D, yr,
      sales: o.ACCEPTCODE === 'Market Sale' && o.SALEPRICE >= 40000 && o.SALEDATE <= Date.now() ? [{ t: o.SALEDATE, p: o.SALEPRICE }] : [],
      X: [0, 0, Math.log(Math.max(500, o.LANDAREA || 1500)), Math.max(1880, b.AYB || 1930) / 10, b.GRADE || 4, (b.BATHRM || 1) + 0.5 * (b.HF_BATHRM || 0), b.CNDTN || 3, yr ? Math.max(0, (yr - 2006) / 10) : 0] };
  });
}
// ---- Raleigh (Wake County) and the Twin Cities: both on county map services that answer the same way
const cpArc = (url, p, a, mi) => cpGet(url + '/query', new URLSearchParams(Object.assign({ f: 'json', returnGeometry: 'true', outSR: 4326, geometryPrecision: 5 }, a ? { geometry: `${a.lo},${a.la}`, geometryType: 'esriGeometryPoint', inSR: 4326, distance: mi, units: 'esriSRUnit_StatuteMile', spatialRel: 'esriSpatialRelIntersects' } : {}, p))).then(d => d.features || []);
const cpAgo = n => new Date(Date.now() - n * cpDay).toISOString().slice(0, 10);
const cpSize = (f, a) => `${f} BETWEEN ${Math.round(a.s * 0.6)} AND ${Math.round(a.s * 1.4)}`;
const cpX4 = (lot, yr) => [0, 0, Math.log(Math.max(500, Math.min(200000, lot || 5000))), (yr > 1700 ? Math.max(1880, yr) : 1960) / 10];
// one sale per home, the newest; a price far from the assessed value isn't an ordinary sale
const cpOne = (t, p, a) => t && t <= Date.now() && p >= 50000 && (!a || (p / a > 0.35 && p / a < 3)) ? [{ t, p }] : [];
const CP_WK = 'https://maps.wake.gov/arcgis/rest/services/Property/Parcels/MapServer/0', CP_WKF = 'PIN_NUM,SITE_ADDRESS,CITY_DECODE,ZIPNUM,HEATEDAREA,YEAR_BUILT,TOTAL_VALUE_ASSD,BLDG_VAL,DEED_ACRES,CALC_AREA,TOTSALPRICE,SALE_DATE,TYPE_USE_DECODE,DESIGN_STYLE_DECODE';
function cpWkHome(f) {
  const o = f.attributes, r = ((f.geometry || {}).rings || [[]])[0], mid = i => r.length ? r.reduce((t, c) => t + c[i], 0) / r.length : 0, a = o.BLDG_VAL > 0 ? o.TOTAL_VALUE_ASSD || 0 : 0;
  return { src: 'wake', id: o.PIN_NUM, ad: o.SITE_ADDRESS, un: '', city: o.CITY_DECODE || '', zip: String(o.ZIPNUM || ''), kind: /townh/i.test(o.DESIGN_STYLE_DECODE || '') ? 'wT' : 'wR', home: o.TYPE_USE_DECODE === 'SINGLFAM' && !/condo/i.test(o.DESIGN_STYLE_DECODE || ''), s: o.HEATEDAREA || 0, la: mid(1), lo: mid(0), a, sales: cpOne(o.SALE_DATE, o.TOTSALPRICE, a), X: cpX4((o.DEED_ACRES || o.CALC_AREA || 0) * 43560, +o.YEAR_BUILT) };
}
const CP_TC = 'https://arcgis.metc.state.mn.us/data1/rest/services/parcels/Parcel_Points_Aggregate/FeatureServer/0', CP_TCF = 'STATE_PIN,CO_NAME,ANUMBER,ST_PRE_MOD,ST_PRE_DIR,ST_PRE_TYP,ST_NAME,ST_POS_TYP,ST_POS_DIR,SUB_ID1,ZIP,CTU_NAME,POSTCOMM,FIN_SQ_FT,YEAR_BUILT,EMV_TOTAL,EMV_BLDG,ACRES_POLY,SALE_DATE,SALE_VALUE,USECLASS1,DWELL_TYPE,HOME_STYLE';
function cpTcHome(f) {
  const o = f.attributes, g = f.geometry || {}, z = [o.USECLASS1, o.DWELL_TYPE, o.HOME_STYLE].join(' ').toLowerCase(), a = o.EMV_BLDG > 20000 ? o.EMV_TOTAL || 0 : 0;
  const no = /commerc|indust|agric|apart|duplex|two fam|double|triplex|seasonal|vacant|storage|trust/.test(z) || (o.CO_NAME === 'Washington' && !/^100/.test(o.USECLASS1 || ''));
  return { src: 'twin', id: o.STATE_PIN, ad: [o.ANUMBER, o.ST_PRE_MOD, o.ST_PRE_DIR, o.ST_PRE_TYP, o.ST_NAME, o.ST_POS_TYP, o.ST_POS_DIR].map(q => String(q || '').trim()).filter(Boolean).join(' '), un: cpUnit(o.SUB_ID1), city: o.CTU_NAME || '', post: o.POSTCOMM || '', zip: String(o.ZIP || '').slice(0, 5), kind: /condo/.test(z) ? 'nU' : /town|twin/.test(z) ? 'nT' : 'nR', home: !no && o.CO_NAME !== 'Hennepin', s: o.FIN_SQ_FT || 0, la: g.y || 0, lo: g.x || 0, a, sales: cpOne(o.SALE_DATE, o.SALE_VALUE, a), X: cpX4((o.ACRES_POLY || 0) * 43560, +o.YEAR_BUILT) };
}
// ---- Denver, Miami-Dade County and Columbus (Franklin County, OH)
const cpMid = f => { const g = f.geometry || {}, r = (g.rings || [[]])[0], mid = i => r.length ? r.reduce((t, c) => t + c[i], 0) / r.length : 0; return g.x != null ? [g.y, g.x] : [mid(1), mid(0)]; };
const cpAdUn = s => { const m = /^(.*\S)\s+(?:(?:UNIT|APT)\s+#?|U-|#)(\S+)$/i.exec(s || ''); return m ? { ad: m[1], un: cpUnit(m[2]) } : { ad: s || '', un: '' }; }; // "945 QUAY AVE UNIT H"
const cpAddPast = (a, list) => { for (const q of list) if (q.t && q.p >= 40000 && q.t <= Date.now() && !a.sales.some(x => Math.abs(x.t - q.t) < 60 * cpDay)) a.sales.push(q); };
const CP_DV = 'https://services1.arcgis.com/zdB7qR0BtYrg0Xpl/arcgis/rest/services/', CP_DVP = CP_DV + 'ODC_PROP_PARCELS_A/FeatureServer/245', CP_DVF = 'SCHEDNUM,SITUS_ADDRESS_LINE1,SITUS_ZIP,D_CLASS_CN,RES_ABOVE_GRADE_AREA,RES_ORIG_YEAR_BUILT,LAND_AREA,APPRAISED_TOTAL_VALUE,APPRAISED_IMP_VALUE,SALE_PRICE,SALE_DATE,ASAL_INSTR';
function cpDvHome(f) {
  const o = f.attributes, k = String(o.D_CLASS_CN || '').toUpperCase(), a = o.APPRAISED_IMP_VALUE > 0 ? o.APPRAISED_TOTAL_VALUE || 0 : 0, [la, lo] = cpMid(f);
  return { src: 'denver', id: o.SCHEDNUM, ...cpAdUn(o.SITUS_ADDRESS_LINE1), city: 'Denver', zip: String(o.SITUS_ZIP || '').slice(0, 5), kind: /ROW/.test(k) ? 'dT' : 'dR', home: /ROW|SFR/.test(k), s: o.RES_ABOVE_GRADE_AREA || 0, la, lo, a, sales: /^(WD|SW)/.test(o.ASAL_INSTR || '') ? cpOne(o.SALE_DATE, o.SALE_PRICE, a) : [], X: cpX4(o.LAND_AREA, +o.RES_ORIG_YEAR_BUILT) };
}
const CP_MI = 'https://gisweb.miamidade.gov/arcgis/rest/services/MD_ComparableSales/MapServer/5', CP_MIF = 'FOLIO,TRUE_SITE_ADDR,TRUE_SITE_ADDR_NO_UNIT,TRUE_SITE_UNIT,TRUE_SITE_CITY,TRUE_SITE_ZIP_CODE,DOR_CODE_CUR,BEDROOM_COUNT,BUILDING_HEATED_AREA,BUILDING_EFFECTIVE_AREA,LOT_SIZE,YEAR_BUILT,TOTAL_VAL_PRI,BUILDING_VAL_PRI,DOS_1,PRICE_1,QU_FLG_1,DOS_2,PRICE_2,QU_FLG_2,DOS_3,PRICE_3,QU_FLG_3', CP_MIK = { '0101': 'mR', '0102': 'mR', '0104': 'mR', '0105': 'mR', '0407': 'mU', '0410': 'mT' };
function cpMiHome(f) {
  const o = f.attributes, day = s => /^\d{8}$/.test(s || '') ? Date.UTC(+s.slice(0, 4), Math.max(0, s.slice(4, 6) - 1), Math.max(1, +s.slice(6))) : 0, kind = CP_MIK[o.DOR_CODE_CUR], a = o.BUILDING_VAL_PRI > 0 || kind !== 'mR' ? o.TOTAL_VAL_PRI || 0 : 0, [la, lo] = cpMid(f);
  const sales = [1, 2, 3].map(i => ({ t: day(o['DOS_' + i]), p: o['PRICE_' + i] || 0, ok: o['QU_FLG_' + i] === 'Q' })).filter(q => q.ok && q.t && q.p >= 40000 && q.t <= Date.now());
  return { src: 'miami', id: o.FOLIO, ad: o.TRUE_SITE_ADDR_NO_UNIT || o.TRUE_SITE_ADDR, un: cpUnit(o.TRUE_SITE_UNIT), city: o.TRUE_SITE_CITY || 'Miami', post: 'Miami', zip: String(o.TRUE_SITE_ZIP_CODE || '').slice(0, 5), kind: kind || 'mR', home: !!kind, s: o.BUILDING_HEATED_AREA || o.BUILDING_EFFECTIVE_AREA || 0, beds: o.BEDROOM_COUNT || 0, la, lo, a, sales, X: cpX4(o.LOT_SIZE, +o.YEAR_BUILT) };
}
const CP_CO = 'https://gis.franklincountyohio.gov/hosting/rest/services/ParcelFeatures/Parcel_Features/MapServer/0', CP_COF = 'PARCELID,SITEADDRESS,ZIPCD,CVTTXDSCRP,CLASSCD,RESFLRAREA_AG,RESYRBLT,BEDRMS,ACRES,SALEDATE,SALEPRICE,TOTVALUEBASE', CP_COS = 'https://services1.arcgis.com/7r2Wl09a1Apy459r/arcgis/rest/services/';
function cpCoHome(f) {
  const o = f.attributes, c = String(o.CLASSCD || ''), a = o.TOTVALUEBASE || 0, [la, lo] = cpMid(f);
  return { src: 'columbus', id: o.PARCELID, ...cpAdUn(o.SITEADDRESS), city: String(o.CVTTXDSCRP || '').replace(/^.*\b(CITY|VILLAGE|TOWNSHIP) OF /i, '') || 'Columbus', post: 'Columbus', zip: String(o.ZIPCD || '').slice(0, 5), kind: /^55/.test(c) ? 'cU' : 'cR', home: ['510', '511', '550', '551', '552', '553'].includes(c), s: +o.RESFLRAREA_AG || 0, beds: +o.BEDRMS || 0, la, lo, a, sales: cpOne(o.SALEDATE, o.SALEPRICE, a), X: cpX4((o.ACRES || 0) * 43560, +o.RESYRBLT) };
}
// ---- New York City, one-family houses: PLUTO has each home's size and value, the sales are in two other lists
const cpNy = (id, p) => cpGet(`https://data.cityofnewyork.us/resource/${id}.json?` + new URLSearchParams(p)), CP_NYP = '64uk-42ks', CP_NYS = 'usep-8jbt', CP_NYF = 'bbl,borough,address,zipcode,bldgclass,resarea,bldgarea,assesstot,lotarea,yearbuilt,latitude,longitude', CP_NYB = { BK: 'Brooklyn', BX: 'Bronx', MN: 'New York', QN: 'Queens', SI: 'Staten Island' };
function cpNyHome(o) { // (the city's assessed value is capped and far below market; 16 times it only puts it on a familiar scale)
  const a = Math.round((+o.assesstot || 0) * 16);
  return { src: 'nyc', id: String(Math.round(+o.bbl)), ad: o.address || '', un: '', city: CP_NYB[o.borough] || '', zip: o.zipcode || '', kind: 'yA', home: /^A/.test(o.bldgclass || ''), s: +o.resarea || +o.bldgarea || 0, la: +o.latitude || 0, lo: +o.longitude || 0, a, sales: [], X: cpX4(+o.lotarea, +o.yearbuilt) };
}
const cpNyNo = addr => (/^\s*(\d+(?:-\d+)?)\b/.exec(addr) || [])[1] || '';
function cpHomeAt(list, addr) { // the single homes at that address, narrowed to the unit when one was typed
  const hit = cpMatch(list, addr), r = hit.filter(q => q.home && q.s >= 300), u = cpUnit(cpStreet(addr).unit); if (hit.length && !r.length) return 'other';
  const k = u ? r.filter(q => q.un === u) : r; return k.length ? k : r;
}
// ---- Portland, OR (Metro's three counties), Vancouver, WA (Clark County), Chesterfield County, VA, Sarasota County, FL and Delaware County, OH.
// None says which sales were ordinary; each gives the newest sale only.
const CP_GIS = (n, id, s) => `https://services${n}.arcgis.com/${id}/arcgis/rest/services/${s}`;
const CP_PO = CP_GIS(2, 'McQ0OlIABe29rJJy', 'Taxlots_(Public)/FeatureServer/3'), CP_POF = 'TLID,SITEADDR,SITECITY,SITEZIP,BLDGSQFT,YEARBUILT,SALEDATE,SALEPRICE,TOTALVAL,BLDGVAL,GIS_ACRES,LANDUSE,STATECLASS';
const CP_CK = CP_GIS(2, 'ylxwjFBdCPBzP16d', 'TaxlotsforPublicUse/FeatureServer/0'), CP_CKF = 'Prop_id,SitusAddrs,SitusCity,SitusZip1,SaleDate,SaleAmount,MktTotVal,MktBldgVal,AssrSqFt,BldgYrBlt,BldgSqft,BldgType,PropertyUseClass,BldgCount';
const CP_CF = CP_GIS(3, 'TsynfzBSE6sXfoLq', 'Cadastral_ProdA/FeatureServer/3'), CP_CFF = 'TaxID,Address,Zip,SaleDate,SalePrice,StateCode,DeededAcres,FairMarketValue,ImprovementValue,YearBuilt,FinishedArea,Bedrooms,NumberLots';
const CP_SA = CP_GIS(3, 'icrWMv7eBkctFu1f', 'ParcelHosted/FeatureServer/0'), CP_SAF = 'ACCOUNT,LOCN,LOCD,LOCS,LOCT,UNIT,LOCCITY,LOCZIP,STCD,JUST,SALE_AMT,SALE_DATE,POOL,LIVING,BEDR,YRBL,LSQFT,LIVUNITS';
const CP_DL = CP_GIS(2, 'ziXVKVy3BiopMCCU', 'Parcel/FeatureServer/0'), CP_DLF = 'OBJECTID,ADDR1,ADDR2,SALE_DATE,SALE_AMNT,CLASS,ACRES,MARKET_TOT,MARKET_IMP,YRBUILT,SQFT,BDROOMS';
const CP_CFC = { 23112: 'Midlothian', 23113: 'Midlothian', 23114: 'Midlothian', 23120: 'Moseley', 23831: 'Chester', 23836: 'Chester', 23832: 'Chesterfield', 23838: 'Chesterfield' }; // (the county lists no cities)
const cpNoExtra = s => String(s || '').replace(/\s+/g, ' ').trim();
function cpPoHome(f) {
  const o = f.attributes, m = /^(\d{4})(\d\d)$/.exec(String(o.SALEDATE || '').trim()), a = o.BLDGVAL > 0 ? o.TOTALVAL || 0 : 0, [la, lo] = cpMid(f);
  return { src: 'portland', id: o.TLID, ...cpAdUn(cpNoExtra(o.SITEADDR)), city: o.SITECITY || '', post: 'Portland', zip: String(o.SITEZIP || '').slice(0, 5), kind: 'pR', home: o.LANDUSE === 'SFR', s: +o.BLDGSQFT || 0, la, lo, a, sales: cpOne(m ? Date.UTC(+m[1], m[2] - 1, 1) : 0, o.SALEPRICE, a), X: cpX4((o.GIS_ACRES || 0) * 43560, +o.YEARBUILT) };
}
function cpCkHome(f) {
  const o = f.attributes, k = String(o.BldgType || ''), a = o.MktBldgVal > 0 ? o.MktTotVal || 0 : 0, [la, lo] = cpMid(f), kind = /CONDO/.test(k) ? 'kU' : /UNIT/.test(k) ? 'kT' : 'kR';
  return { src: 'clark', id: o.Prop_id, ...cpAdUn(cpNoExtra(o.SitusAddrs)), city: o.SitusCity || '', post: 'Vancouver', zip: String(o.SitusZip1 || ''), kind, home: (kind !== 'kR' || k === 'CONVENTIONAL') && o.BldgCount === 1, isNew: o.PropertyUseClass === 'New Construction', s: o.BldgSqft || 0, la, lo, a, sales: cpOne(o.SaleDate, o.SaleAmount, a), X: cpX4(o.AssrSqFt, +o.BldgYrBlt) };
}
function cpCfHome(f) {
  const o = f.attributes, d = /^(\d{4}-\d\d-\d\d)/.exec(o.SaleDate || ''), a = o.ImprovementValue > 0 ? (o.FairMarketValue || 0) + o.ImprovementValue : 0, [la, lo] = cpMid(f);
  return { src: 'chesterfield', id: o.TaxID, ...cpAdUn(cpNoExtra(o.Address)), city: CP_CFC[o.Zip] || 'Richmond', post: 'Chesterfield', zip: o.Zip || '', kind: 'xR', home: /^0[12]$/.test(o.StateCode || ''), s: o.FinishedArea || 0, beds: +o.Bedrooms || 0, la, lo, a, sales: o.NumberLots > 1 ? [] : cpOne(d ? Date.parse(d[1]) : 0, o.SalePrice, a), X: cpX4((o.DeededAcres || 0) * 43560, +o.YearBuilt) };
}
function cpSaHome(f) {
  const o = f.attributes, [la, lo] = cpMid(f), a = o.JUST || 0;
  return { src: 'sarasota', id: o.ACCOUNT, ad: [o.LOCN, o.LOCD, o.LOCS, o.LOCT].map(cpNoExtra).filter(Boolean).join(' '), un: cpUnit(o.UNIT), city: o.LOCCITY || '', post: 'Sarasota', zip: String(o.LOCZIP || '').slice(0, 5), kind: 'sR', home: /^010[01]$/.test(o.STCD || '') && o.LIVUNITS === 1, pool: o.POOL === 'X', s: o.LIVING || 0, beds: o.BEDR || 0, la, lo, a, sales: cpOne(o.SALE_DATE, o.SALE_AMT, a), X: cpX4(o.LSQFT, +o.YRBL) };
}
function cpDlHome(f) {
  const o = f.attributes, c = String(o.CLASS || ''), a = o.MARKET_IMP > 0 ? o.MARKET_TOT || 0 : 0, [la, lo] = cpMid(f), t = /^(.*),\s*OH\s+(\d{5})/.exec(o.ADDR2 || '') || [];
  return { src: 'delaware', id: o.OBJECTID, ...cpAdUn(cpNoExtra(o.ADDR1)), city: t[1] || 'Delaware', post: 'Columbus', zip: t[2] || '', kind: c === '550' ? 'oU' : 'oR', home: /^(510|511|550)$/.test(c), s: o.SQFT || 0, beds: o.BDROOMS || 0, la, lo, a, sales: cpOne(o.SALE_DATE, o.SALE_AMNT, a), X: cpX4((o.ACRES || 0) * 43560, +o.YRBUILT) };
}
// These five are asked the same way. num: the house number's condition; zip: the ZIP code's; recent: sold lately, ordinary homes of this kind
const cpFive = (url, fields, home, num, zip, size, recent, date) => ({
  async find(addr, z) { const no = cpNoOf(addr); return no ? cpHomeAt((await cpArc(url, { where: num(no) + (cpZ5(z) ? ' AND ' + zip(z) : ''), outFields: fields, maxAllowableOffset: 0.0001 })).map(home), addr) : []; },
  sold: async (a, mi) => (await cpArc(url, { where: `${recent(a)} AND ${cpSize(size, a)}`, outFields: fields, orderByFields: date + ' DESC', maxAllowableOffset: 0.0001 }, a, mi)).map(home).filter(q => q.home && !q.isNew)
});
const cpNoOf = addr => (/^\s*(\d+)\b/.exec(addr) || [])[1] || '', cpZ5 = z => /^\d{5}$/.test(z);
const CP_AREAS = {
  dc: { name: 'Washington, DC', st: 'DC', from: 'Washington, DC’s public records', dots: 'DC property records', is: c => String((c.county || {}).id) === '11001',
    async find(addr, zip) {
      const no = (/^\s*(\d+)\b/.exec(addr) || [])[1]; if (!no) return [];
      const l = await cpDcAsk(40, Object.assign({ where: `PREMISEADD LIKE '${no} %'` + (/^\d{5}$/.test(zip) ? ` AND PREMISEADD LIKE '%DC ${zip}%'` : ''), outFields: CP_DCO }, CP_GEO));
      const hit = cpMatch(l.map(f => ({ ad: String(f.attributes.PREMISEADD || '').replace(/\s+WASHINGTON\s+DC.*$/, ''), f })), addr), r = await cpDcFacts(hit.map(q => q.f));
      if (hit.length && !r.length) return 'other';
      if (r.length === 1) { const s = await cpDcAsk(57, { where: `SSL='${r[0].id.replace(/'/g, '')}' AND SALE_PRICE>=40000 AND QUALIFIED='Q'`, outFields: 'SALE_DATE,SALE_PRICE' }).catch(() => []);
        for (const q of s) if (q.attributes.SALE_DATE <= Date.now() && !r[0].sales.some(x => Math.abs(x.t - q.attributes.SALE_DATE) < 60 * cpDay)) r[0].sales.push({ t: q.attributes.SALE_DATE, p: q.attributes.SALE_PRICE }); }
      return r;
    },
    sold: async (a, mi) => cpDcFacts(await cpDcAsk(40, Object.assign({ where: `SALEPRICE>=40000 AND ACCEPTCODE='Market Sale' AND SALEDATE>date '${new Date(Date.now() - 400 * cpDay).toISOString().slice(0, 10)}'`, geometry: `${a.lo},${a.la}`, geometryType: 'esriGeometryPoint', inSR: 4326, distance: mi, units: 'esriSRUnit_StatuteMile', spatialRel: 'esriSpatialRelIntersects', outFields: CP_DCO, orderByFields: 'SALEDATE DESC' }, CP_GEO))),
    note: a => `${a.cond ? ` The city rates its condition “${a.cond}”${a.yr ? `, last remodeled in ${a.yr}` : ''}, and that’s already counted.` : ''}` },
  md: { name: 'Maryland', st: 'MD', from: 'Maryland’s public records', dots: 'Maryland property records', is: c => /^24/.test(String((c.county || {}).id)),
    async find(addr, zip) {
      const w = cpWords(addr), no = /^\d+$/.test(w[0]) ? w[0] : ''; if (!no || !w[1]) return [];
      const z = /^\d{5}$/.test(zip) ? `(${CP_MDF.zip}='${zip}' OR ${CP_MDF.zip2}='${zip}') AND ${CP_MDF.ad} like '${no} %'` : `${CP_MDF.ad} like '${no} ${w[1].replace(/\W/g, '')}%'`;
      const hit = cpMatch((await cpMdAsk(z, 1000)).map(r => Object.assign(cpMdHome(r), { lu: r.lu })), addr), r = hit.filter(q => /^(Residential \(R\)|Town House|Residential Condominium)/.test(q.lu) && q.s >= 300), u = cpUnit(cpStreet(addr).unit);
      if (hit.length && !r.length) return 'other';
      const k = u ? r.filter(q => q.un === u) : r; return k.length ? k : r;
    },
    async sold(a, mi) {
      const dy = mi / 69, dx = mi / (69.17 * Math.cos(a.la * Math.PI / 180)), f = x => x.toFixed(5), d = new Date(Date.now() - 430 * cpDay).toISOString().slice(0, 10).replace(/-/g, '.');
      return (await cpMdAsk(`${CP_MDF.la} between ${f(a.la - dy)} AND ${f(a.la + dy)} AND ${CP_MDF.lo} between ${f(a.lo - dx)} AND ${f(a.lo + dx)} AND ${CP_MDF.d1}>'${d}' AND ${CP_MDF.p1}>=40000 AND ${CP_MDF.c1} like '%arms-length transfer, Improved%' AND ${CP_MDU} AND ${CP_MDF.s} between ${Math.round(a.s * 0.6)} AND ${Math.round(a.s * 1.4)}`, 10000)).map(cpMdHome);
    },
    note: () => ' The state doesn’t list bedrooms or condition, so set those yourself.' },
  wake: { name: 'the Raleigh area', st: 'NC', from: 'Wake County’s public records', dots: 'Wake County property records', by: 'county', all: true, credit: 'Wake County GIS (CC BY 4.0)', zips: ['27501', '27520', '27523', '27526', '27562', '27596', '27703'], is: c => String((c.county || {}).id) === '37183',
    async find(addr, zip) {
      const no = cpNoOf(addr); if (!no) return [];
      return cpHomeAt((await cpArc(CP_WK, { where: `SITE_ADDRESS LIKE '${no} %'` + (cpZ5(zip) ? ` AND ZIPNUM='${zip}'` : ''), outFields: CP_WKF, maxAllowableOffset: 0.0001 })).map(cpWkHome), addr);
    },
    sold: async (a, mi) => (await cpArc(CP_WK, { where: `SALE_DATE>date '${cpAgo(430)}' AND TOTSALPRICE>=50000 AND TYPE_USE_DECODE='SINGLFAM' AND ${cpSize('HEATEDAREA', a)}`, outFields: CP_WKF, orderByFields: 'SALE_DATE DESC', maxAllowableOffset: 0.0001 }, a, mi)).map(cpWkHome).filter(q => q.home),
    note: () => ' The county doesn’t list bedrooms or condition, so set those yourself.' },
  twin: { name: 'the Twin Cities', st: 'MN', from: 'the Twin Cities’ public records', dots: 'Twin Cities property records', by: 'county', all: true, credit: 'Metropolitan Council and its counties', zips: ['55009', '55057', '55079', '55088', '55330', '55331', '56071'], is: c => ['27003', '27019', '27037', '27123', '27139', '27163'].includes(String((c.county || {}).id)),
    async find(addr, zip) {
      const no = cpNoOf(addr); if (!no) return [];
      return cpHomeAt((await cpArc(CP_TC, { where: `ANUMBER=${no}` + (cpZ5(zip) ? ` AND ZIP='${zip}'` : ''), outFields: CP_TCF })).map(cpTcHome), addr);
    },
    sold: async (a, mi) => (await cpArc(CP_TC, { where: `SALE_DATE>date '${cpAgo(430)}' AND SALE_VALUE>=50000 AND ${cpSize('FIN_SQ_FT', a)}`, outFields: CP_TCF, orderByFields: 'SALE_DATE DESC' }, a, mi)).map(cpTcHome).filter(q => q.home),
    note: () => ' The county doesn’t list bedrooms or condition, so set those yourself.' },
  denver: { name: 'Denver', st: 'CO', from: 'Denver’s public records', dots: 'Denver property records', by: 'city', city: true, credit: 'City and County of Denver (CC BY 3.0)', zips: ['80123', '80214', '80221', '80226', '80227', '80232', '80235'], is: c => String((c.county || {}).id) === '08031', other: 'We can look up houses and row houses in Denver, but not condos or other buildings (our test there wasn’t close enough). Fill in the facts below.',
    async find(addr, zip) {
      const no = cpNoOf(addr); if (!no) return [];
      const r = cpHomeAt((await cpArc(CP_DVP, { where: `SITUS_ADDR_NBR='${no}'` + (cpZ5(zip) ? ` AND (SITUS_ZIP LIKE '${zip}%' OR SITUS_ZIP IS NULL)` : ''), outFields: CP_DVF, maxAllowableOffset: 0.0001 })).map(cpDvHome), addr);
      if (r.length === 1) { const a = r[0], [h, b] = await Promise.all([cpArc(CP_DV + 'ODC_real_property_sales_and_transfers/FeatureServer/51', { where: `PARID=${+a.id} AND SALE_PRICE>=40000 AND INSTRUMENT IN ('WD','SW')`, outFields: 'SALE_YEAR,SALE_MONTHDAY,SALE_PRICE', returnGeometry: 'false' }).catch(() => []), cpArc(CP_DV + 'ODC_real_property_residential_characteristics/FeatureServer/50', { where: `PARID='${a.id}'`, outFields: 'BED_RMS', returnGeometry: 'false' }).catch(() => [])]);
        cpAddPast(a, h.map(q => q.attributes).map(q => ({ t: Date.UTC(q.SALE_YEAR, Math.floor((q.SALE_MONTHDAY || 101) / 100) - 1, (q.SALE_MONTHDAY || 101) % 100), p: q.SALE_PRICE }))); a.beds = ((b[0] || {}).attributes || {}).BED_RMS || 0; }
      return r;
    },
    sold: async (a, mi) => (await cpArc(CP_DVP, { where: `SALE_DATE>date '${cpAgo(430)}' AND SALE_PRICE>=50000 AND (ASAL_INSTR LIKE 'WD%' OR ASAL_INSTR LIKE 'SW%') AND ${cpSize('RES_ABOVE_GRADE_AREA', a)}`, outFields: CP_DVF, orderByFields: 'SALE_DATE DESC', maxAllowableOffset: 0.0001 }, a, mi)).map(cpDvHome).filter(q => q.home),
    note: () => ' The size leaves out the basement. The city doesn’t list condition, so set that yourself.' },
  miami: { name: 'the Miami area', st: 'FL', from: 'Miami-Dade County’s public records', dots: 'Miami-Dade property records', by: 'county', city: true, credit: 'Miami-Dade County, which says not to rely on its records for financial decisions', zips: [], is: c => String((c.county || {}).id) === '12086',
    async find(addr, zip) {
      const no = cpNoOf(addr); if (!no) return [];
      return cpHomeAt((await cpArc(CP_MI, { where: `TRUE_SITE_ADDR LIKE '${no} %'` + (cpZ5(zip) ? ` AND TRUE_SITE_ZIP_CODE LIKE '${zip}%'` : ''), outFields: CP_MIF })).map(cpMiHome), addr);
    },
    sold: async (a, mi) => (await cpArc(CP_MI, { where: `DOS_1>'${cpAgo(430).replace(/-/g, '')}' AND PRICE_1>=50000 AND QU_FLG_1='Q' AND DOR_CODE_CUR IN (${Object.keys(CP_MIK).filter(k => CP_MIK[k] === a.kind).map(k => `'${k}'`).join(',')}) AND (${cpSize('BUILDING_HEATED_AREA', a)} OR ((BUILDING_HEATED_AREA=0 OR BUILDING_HEATED_AREA IS NULL) AND ${cpSize('BUILDING_EFFECTIVE_AREA', a)}))`, outFields: CP_MIF, orderByFields: 'DOS_1 DESC' }, a, mi)).map(cpMiHome),
    note: () => ' The county doesn’t list condition, so set that yourself.' },
  columbus: { name: 'the Columbus area', st: 'OH', from: 'Franklin County’s public records', dots: 'Franklin County property records', by: 'county', all: true, credit: 'Franklin County Auditor', zips: ['43065', '43110', '43137', '43140', '43146'], is: c => String((c.county || {}).id) === '39049',
    async find(addr, zip) {
      const no = cpNoOf(addr); if (!no) return [];
      const r = cpHomeAt((await cpArc(CP_CO, { where: `SITEADDRESS LIKE '${no} %'` + (cpZ5(zip) ? ` AND (ZIPCD='${zip}' OR ZIPCD IS NULL OR ZIPCD='')` : ''), outFields: CP_COF, maxAllowableOffset: 0.0001 })).map(cpCoHome), addr);
      if (r.length === 1) { const a = r[0], id = a.id.replace(/'/g, ''), [v, w] = await Promise.all([cpArc(CP_COS + 'ValidSales/FeatureServer/0', { where: `PARCELID='${id}' AND SALE_PRICE>40000`, outFields: 'SALE_DATE,SALE_PRICE', returnGeometry: 'false' }).catch(() => []), cpArc(CP_COS + '2019ResSales/FeatureServer/0', { where: `PARCELID='${id}' AND SalePrice>40000 AND ValidSale='Y'`, outFields: 'SALEDATE,SalePrice', returnGeometry: 'false' }).catch(() => [])]);
        cpAddPast(a, [...v.map(q => ({ t: q.attributes.SALE_DATE, p: q.attributes.SALE_PRICE })), ...w.map(q => ({ t: q.attributes.SALEDATE, p: q.attributes.SalePrice }))]); }
      return r;
    },
    sold: async (a, mi) => (await cpArc(CP_CO, { where: `SALEDATE>date '${cpAgo(430)}' AND SALEPRICE>=50000 AND CLASSCD IN (${a.kind === 'cU' ? "'550','551','552','553'" : "'510','511'"}) AND ${cpSize('RESFLRAREA_AG', a)}`, outFields: CP_COF, orderByFields: 'SALEDATE DESC', maxAllowableOffset: 0.0001 }, a, mi)).map(cpCoHome),
    note: () => ' The size leaves out the basement. Set the condition yourself.' },
  nyc: { name: 'New York City', st: 'NY', from: 'New York City’s public records', dots: 'New York City property records', by: 'city', all: true, credit: 'NYC Open Data (Department of Finance sales and PLUTO)', zips: ['11001', '11040'], is: c => ['36005', '36047', '36061', '36081', '36085'].includes(String((c.county || {}).id)), other: 'In New York City we can look up one-family houses, but not condos, co-ops or homes with two or more apartments (our test on two-family homes wasn’t close enough). Fill in the facts below.',
    async find(addr, zip) {
      const no = cpNyNo(addr); if (!no) return [];
      const ask = async (n, s) => cpHomeAt((await cpNy(CP_NYP, { $select: CP_NYF, $where: `address like '${n} %'` + (cpZ5(zip) ? ` AND zipcode='${zip}'` : ''), $limit: 2000 })).map(cpNyHome), s);
      let r = await ask(no, addr); if (!r.length && /^\d{3,5}$/.test(no)) { const q = no.slice(0, -2) + '-' + no.slice(-2); r = await ask(q, addr.replace(no, q)); } // Queens: "8518" is "85-18"
      if (r.length === 1) { const a = r[0], b = a.id, got = await Promise.all([cpNy(CP_NYS, { $select: 'sale_date,sale_price', $where: `borough='${b[0]}' AND block='${+b.slice(1, 6)}' AND lot='${+b.slice(6)}' AND sale_price>100000` }).catch(() => []), cpNy('w2pb-icbu', { $select: 'sale_date,sale_price', $where: `bbl='${b}' AND sale_price>100000` }).catch(() => [])]);
        cpAddPast(a, got.flat().map(q => ({ t: Date.parse(q.sale_date.slice(0, 10)), p: +q.sale_price })).sort((x, y) => y.t - x.t)); }
      return r;
    },
    async sold(a, mi) {
      const dy = mi / 69, dx = mi / (69.17 * Math.cos(a.la * Math.PI / 180)), f = x => x.toFixed(5), z = (await cpNy(CP_NYP, { $select: 'zipcode,count(1) as n', $where: `latitude between ${f(a.la - dy)} and ${f(a.la + dy)} and longitude between ${f(a.lo - dx)} and ${f(a.lo + dx)}`, $group: 'zipcode' })).map(q => q.zipcode).filter(cpZ5); if (!z.length) return [];
      const S = {}; for (const q of await cpNy(CP_NYS, { $select: 'borough,block,lot,sale_price,sale_date', $where: `zip_code in(${z.map(q => `'${q}'`).join(',')}) AND building_class_at_time_of like 'A%' AND sale_price>100000`, $order: 'sale_date DESC', $limit: 20000 })) { const b = q.borough + String(q.block).padStart(5, '0') + String(q.lot).padStart(4, '0'); if (!S[b]) S[b] = q; }
      const ids = Object.keys(S), parts = []; for (let i = 0; i < ids.length; i += 350) parts.push(ids.slice(i, i + 350));
      return (await Promise.all(parts.map(p => cpNy(CP_NYP, { $select: CP_NYF, $where: `bbl in(${p.join(',')})`, $limit: 1000 })))).flat().map(cpNyHome).filter(q => q.home && S[q.id]).map(q => Object.assign(q, { sales: cpOne(Date.parse(S[q.id].sale_date.slice(0, 10)), +S[q.id].sale_price, q.a) }));
    },
    note: () => ' The city doesn’t list bedrooms or condition, so set those yourself.' },
  portland: { name: 'the Portland area', st: 'OR', from: 'the Portland area’s public records', dots: 'Portland-area property records', by: 'county', all: true, credit: 'Regional Land Information System data are a product of Metro and made publicly available according to the license agreement found at rlisdiscovery.oregonmetro.gov/pages/open-database-license', zips: [], is: c => ['41005', '41051', '41067'].includes(String((c.county || {}).id)),
    ...cpFive(CP_PO, CP_POF, cpPoHome, n => `SITEADDR LIKE '${n} %'`, z => `SITEZIP='${z}'`, 'BLDGSQFT', () => `SALEDATE>='${cpAgo(430).slice(0, 7).replace('-', '')}' AND SALEPRICE>=50000 AND LANDUSE='SFR'`, 'SALEDATE'), note: () => ' The records don’t list bedrooms or condition, so set those yourself.' },
  clark: { name: 'the Vancouver, WA area', st: 'WA', from: 'Clark County’s public records', dots: 'Clark County property records', by: 'county', all: true, credit: 'Clark County, WA GIS', zips: ['98674'], is: c => String((c.county || {}).id) === '53011',
    ...cpFive(CP_CK, CP_CKF, cpCkHome, n => `SitusHsNum=${n}`, z => `SitusZip1=${z}`, 'BldgSqft', () => `SaleDate>date '${cpAgo(430)}' AND SaleAmount>=50000`, 'SaleDate'), note: () => ' The county doesn’t list bedrooms, so set those and the condition yourself.' },
  chesterfield: { name: 'Chesterfield County', st: 'VA', from: 'Chesterfield County’s public records', dots: 'Chesterfield County property records', by: 'county', all: true, credit: 'Chesterfield County, VA GIS', zips: ['23224', '23225', '23234', '23235', '23236', '23803', '23834'], is: c => String((c.county || {}).id) === '51041',
    ...cpFive(CP_CF, CP_CFF, cpCfHome, n => `Address LIKE '${n} %'`, z => `Zip='${z}'`, 'FinishedArea', () => `SaleDate>='${cpAgo(430)}' AND SalePrice>=50000 AND StateCode IN ('01','02')`, 'SaleDate'), note: () => ' Set the condition yourself.' },
  sarasota: { name: 'Sarasota County', st: 'FL', from: 'Sarasota County’s public records', dots: 'Sarasota County property records', by: 'county', all: true, credit: 'Sarasota County, FL', zips: ['34224', '34228', '34243'], is: c => String((c.county || {}).id) === '12115', other: 'We can look up houses in Sarasota County, but not condos or other buildings (our test there wasn’t close enough). Fill in the facts below.',
    ...cpFive(CP_SA, CP_SAF, cpSaHome, n => `LOCN='${n}'`, z => `LOCZIP='${z}'`, 'LIVING', () => `SALE_DATE>date '${cpAgo(430)}' AND SALE_AMT>=50000 AND STCD IN ('0100','0101')`, 'SALE_DATE'), note: () => ' The county doesn’t list condition, so set that yourself.' },
  delaware: { name: 'Delaware County, OH', st: 'OH', from: 'Delaware County’s public records', dots: 'Delaware County property records', by: 'county', all: true, credit: 'Delaware County, OH Auditor', zips: ['43016', '43017', '43081', '43082', '43235', '43240'], is: c => String((c.county || {}).id) === '39041',
    ...cpFive(CP_DL, CP_DLF, cpDlHome, n => `ADDR1 LIKE '${n} %'`, z => `ADDR2 LIKE '%${z}%'`, 'SQFT', a => `SALE_DATE>date '${cpAgo(430)}' AND SALE_AMNT>=50000 AND CLASS IN (${a.kind === 'oU' ? "'550'" : "'510','511'"})`, 'SALE_DATE'), note: () => ' The size may leave out the basement. Set the condition yourself.' }
};
const cpAreasOf = (c, zip) => { const K = Object.keys(CP_AREAS), own = K.filter(k => CP_AREAS[k].is(c)); return [...own, ...K.filter(k => !own.includes(k) && (CP_AREAS[k].zips || []).includes(zip))]; }; // (zips: partly in the area, but filed under the next county; the home's own county is tried first)
// An address with no ZIP code: which records to try
const CP_STS = { DC: 'D\\.?C\\.?|NW|NE|SW|SE|Northwest|Northeast|Southwest|Southeast', MD: 'MD|Maryland', NC: 'NC|North Carolina', MN: 'MN|Minnesota', CO: 'CO|Colorado', FL: 'FL|Florida', OH: 'OH|Ohio', NY: 'NY|New York', OR: 'OR|Oregon', WA: 'WA|Washington', VA: 'VA|Virginia', IL: 'IL|Illinois', PA: 'PA|Pennsylvania', SC: 'SC|South Carolina', TN: 'TN|Tennessee' };
const cpAreasBy = s => { const t = Object.keys(CP_STS).find(k => new RegExp(`\\b(${CP_STS[k]})\\s*$`, 'i').test(s.trim())); return t ? Object.keys(CP_AREAS).filter(k => CP_AREAS[k].st === t) : []; };
// No ZIP code typed: the city must match too, or a street in another city could be taken for it
const cpCityKey = s => String(s || '').toUpperCase().replace(/\bSAINT\b/g, 'ST').replace(/[^A-Z]/g, '');
const cpCityOk = (key, a, typed) => !(CP_AREAS[key].all || CP_AREAS[key].city) || [a.city, a.post].some(q => q && cpCityKey(typed).replace(/(NC|NORTHCAROLINA|MN|MINNESOTA|CO|COLORADO|FL|FLORIDA|OH|OHIO|NY|NEWYORK|OR|OREGON|WA|WASHINGTON|VA|VIRGINIA|IL|ILLINOIS|PA|PENNSYLVANIA|SC|SOUTHCAROLINA|TN|TENNESSEE)$/, '').endsWith(cpCityKey(q)));
const cpAreaAt = a => cpTitle(a.ad).replace(/\b(Nw|Ne|Sw|Se)\b/g, m => m.toUpperCase()) + (a.un ? ` #${a.un}` : '');
// Homes sold nearby: 6 months at most, near first; further out or up to 12 months only when there are too few
async function cpAreaNear(key, a) {
  const got = {}; let sold = [];
  for (const [mi, sz, mo, need, ask] of [[0.5, 0.25, 6, 12, 1], [1, 0.25, 6, 5, 1], [1, 0.25, 12, 5, 1], [3, 0.3, 6, 5, 3], [8, 0.4, 12, 5, 8]]) {
    sold = got[ask] || (got[ask] = (await CP_AREAS[key].sold(a, ask)).filter(q => q.id !== a.id && q.kind === a.kind && q.sales.length && q.s >= 300 && q.a >= 20000 && q.la)
      .map(q => ({ q, p: q.sales[0].p, s: q.s, rec: q.sales[0].t, y: new Date(q.sales[0].t).getUTCFullYear(), at: cpAreaAt(q), mi: Math.hypot((q.la - a.la) * 69, (q.lo - a.lo) * 69.17 * Math.cos(a.la * Math.PI / 180)) })));
    const top = Math.max(0, ...sold.map(q => q.rec));
    let c = sold.filter(q => q.mi <= mi && Math.abs(q.s / a.s - 1) <= sz && q.rec > top - mo * 30.5 * cpDay); if (c.length < need) continue;
    const ps = c.map(q => q.p / q.s).sort((m, n) => m - n), med = ps[ps.length >> 1]; c = c.filter(q => q.p / q.s > med * 0.4 && q.p / q.s < med * 2.5); if (c.length < 5) continue;
    c.strict = mi <= 1; c.top = Math.max(...c.map(q => q.rec)); c.mo = mo; c.rad = mi; c.sz = sz; return c;
  }
  return [];
}
function cpAreaComps(list, home, sqft) {
  const s = sqft || home.s; if (!s || list.length < 5) return null;
  const K = CP_KIND[home.kind], own = home.a >= 20000, B = own ? K.B : K.B0, gap = Math.log(s / home.s);
  // a size the member corrected moves the assessed value too, by about 0.6 as much: a judgment
  const X = home.X.slice(); X[0] = Math.log(s); X[1] = own ? Math.log(home.a) + 0.6 * gap : 0;
  let c = list.map(q => { const Y = q.q.X.slice(); Y[0] = Math.log(q.s); Y[1] = own ? Math.log(q.q.a) : 0; const d = X.map((v, i) => v - Y[i]);
    return Object.assign({}, q, { k: q.mi / Math.max(0.3, list.rad * 0.4) + Math.abs(d[0]) + 2 * Math.abs(d[1]) + 0.3 * Math.abs(d[2]) + 0.15 * Math.abs(d[4] || 0), v: Math.log(q.p) + B.reduce((t, b, i) => t + b * d[i], 0) + cpExAdj(home, q.q) }); });
  c.sort((a, b) => a.k - b.k); c = c.slice(0, 25);
  const { m, spread } = cpMiddle(c);
  return { spread, value: Math.exp(m), psf: Math.exp(m) / s, n: c.length, list: c, auto: true, house: !/U$/.test(home.kind), kind: home.kind, own, strict: list.strict, top: list.top, mo: list.mo, rad: list.rad, sz: list.sz, far: false, wide: false };
}
const cpAreaShare = (kind, age) => age <= 1 ? CP_KIND[kind].s0 ?? 0.5 : CP_KIND[kind].share[age <= 5 ? 0 : age <= 8 ? 1 : age <= 12 ? 2 : age <= 18 ? 3 : 4];

// Fill the form from these records, only where the member hasn't typed something
async function cpAreaLook(keys, addr, zip, tok, known) {
  let key = known ? known.src : keys[0], A = CP_AREAS[key]; const note = cpEl('cpNote'), set = (k, v) => { const i = document.querySelector(`#cpForm [data-cp="${k}"]`); if (i && !i.value && v) i.value = (+v).toLocaleString('en-US', { useGrouping: k !== 'year' }); };
  try {
    note.textContent = `Looking up the home in ${A.from}…`;
    let r = known ? [known] : await A.find(addr, zip); if (cpTok !== tok) return;
    for (const k of keys.slice(1)) { if (r.length) break; const q = await CP_AREAS[k].find(addr, zip).catch(() => []); if (cpTok !== tok) return; if (q.length) { r = q; key = k; A = CP_AREAS[k]; } } // a ZIP code in two counties
    if (r === 'other') { note.textContent = A.other ? A.other : key === 'dc' ? 'We can look up houses and row houses in DC, but not condos, apartments or other buildings yet. Fill in the facts below.' : A.all || A.city ? 'The county doesn’t list this as a single home with a size, so the lookup can’t be used. Fill in the facts below.' : 'The state lists this as something other than a single home, so the lookup can’t be used. Fill in the facts below.'; return; }
    if (r.length !== 1) { note.textContent = r.length ? `Found ${r.length} homes at that address. Add the unit number, like “#4”${key === 'dc' ? ', or NW, NE, SW or SE' : ''}, or fill in the facts below.` : `We couldn’t find that address in ${A.from}. Check it${key === 'dc' ? ' (with NW, NE, SW or SE; condos aren’t covered yet)' : ''}, or fill in the facts below.`; return; }
    const a = r[0], past = a.sales.sort((x, y) => y.t - x.t), last = past[0]; set('sqft', a.s);
    if (last) { set('last', last.p); set('year', new Date(last.t).getUTCFullYear()); }
    { const b = document.querySelector(`#cpForm [data-cpbeds="${Math.min(5, a.beds || 3)}"]`); if (b) b.click(); } // (not all list them: then 3, never the last home's)
    cpAuto = { a, area: key, comps: null, sales: past.slice().reverse().map(q => ({ y: new Date(q.t).getUTCFullYear(), p: q.p })) };
    note.textContent = `Found: ${addr}. Filled in from ${A.from}.${A.note(a)} Fix anything that looks wrong${last ? '' : ', and add its last sale if you know it'}.`;
    const c = a.s >= 300 && a.la ? await cpAreaNear(key, a) : []; if (cpTok === tok) await cpExWait(a, c, tok); if (cpTok === tok && cpAuto) cpAuto.comps = c;
  } catch (e) { if (cpTok === tok) note.textContent = `${A.from[0].toUpperCase() + A.from.slice(1)} aren’t answering right now. Try again later, or fill in the facts below.`; }
}
