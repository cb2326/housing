// Open Housing Atlas Premium: addresses that pop up while typing in the Deal analyzer.
// They come from the same free public records property.js and areas.js look homes up in, so only homes in those areas are listed.
// Each area is asked once for a house number and the start of a street; typing more letters only narrows what came back.
const SG_MAX = 300, sgSaved = {};
const sgNum = w => w.replace(/^(\d+)(S|N|R|T|ST|ND|RD|TH)$/, '$1'); // "144th", or still typing it
const SG_FULL = {}; for (const [k, v] of [...Object.entries(CP_SFX), ...Object.entries(CP_WORD)]) (SG_FULL[v] = SG_FULL[v] || []).push(k); // ST -> STREET
const SG_DIR = /^(N|S|E|W|NW|NE|SW|SE|NORTH|SOUTH|EAST|WEST|NORTHWEST|NORTHEAST|SOUTHWEST|SOUTHEAST)$/;
// The house number, then the start of the street name, with or without N, S, E or W before it
const sgLike = (f, no, p, dirs) => '(' + ['', ...(dirs || ['_', '__'])].map(d => `${f} LIKE '${no} ${d ? d + ' ' : ''}${p}%'`).join(' OR ') + ')';
const sgArc = (url, where, fields, signal) => fetch(url + '/query?' + new URLSearchParams({ where, outFields: fields, returnGeometry: 'false', resultRecordCount: SG_MAX, f: 'json' }), { signal, credentials: 'omit' }).then(r => r.json()).then(d => { if (!d.features) throw new Error('no answer'); return d.features.map(f => f.attributes); });
const sgSoc = (url, q, signal) => fetch(url + '?' + new URLSearchParams(Object.assign({ $limit: SG_MAX }, q)), { signal, credentials: 'omit' }).then(r => r.json()).then(d => { if (!Array.isArray(d)) throw new Error('no answer'); return d; });
const sgZip = z => (/^\d{5}/.exec(z || '') || [''])[0];
// Each gives [{ad, un, city, zip}] for a house number (no) and the start of a street (p)
const SG_AREAS = {
  la: { st: 'CA', get: async (no, p, s) => (await sgArc(CP_LA.replace(/\/query\?$/, ''), `SitusHouseNo='${no}' AND SitusStreet LIKE '${p}%' AND UseCode LIKE '0%'`, 'SitusHouseNo,SitusDirection,SitusStreet,SitusUnit,SitusCity,SitusZIP', s)).map(o => ({ ad: [o.SitusHouseNo, o.SitusDirection, o.SitusStreet].map(x => String(x || '').trim()).filter(Boolean).join(' '), un: cpUnit(o.SitusUnit), city: String(o.SitusCity || '').replace(/ CA$/, ''), zip: sgZip(o.SitusZIP) })) },
  dc: { st: 'DC', get: async (no, p, s) => (await sgArc(CP_DC + '40', sgLike('PREMISEADD', no, p), 'PREMISEADD', s)).map(o => ({ ad: String(o.PREMISEADD).replace(/\s+WASHINGTON\s+DC.*$/, ''), un: '', city: 'Washington', zip: (/DC (\d{5})/.exec(o.PREMISEADD) || [])[1] || '' })) },
  md: { st: 'MD', get: async (no, p, s) => (await sgSoc(CP_MD.replace(/\?$/, ''), { $select: ['ad', 'un', 'un2', 'city', 'zip', 'zip2'].map(k => `${CP_MDF[k]} as ${k}`).join(','), $where: `${sgLike(CP_MDF.ad, no, p)} AND ${CP_MDU}` }, s)).map(o => ({ ad: o.ad, un: cpUnit(o.un) || cpUnit(String(o.un2 || '').replace(/\b(unit|apt)\b/i, '')), city: o.city || '', zip: sgZip(o.zip) || sgZip(o.zip2) })) },
  wake: { st: 'NC', get: async (no, p, s) => (await sgArc(CP_WK, `${sgLike('SITE_ADDRESS', no, p)} AND TYPE_USE_DECODE='SINGLFAM'`, 'SITE_ADDRESS,CITY_DECODE,ZIPNUM', s)).map(o => ({ ad: o.SITE_ADDRESS, un: '', city: o.CITY_DECODE || '', zip: sgZip(String(o.ZIPNUM || '')) })) },
  twin: { st: 'MN', get: async (no, p, s) => /^\d+$/.test(no) ? (await sgArc(CP_TC, `ANUMBER=${no} AND UPPER(ST_NAME) LIKE '${p}%' AND FIN_SQ_FT>300 AND CO_NAME<>'Hennepin'`, 'ANUMBER,ST_PRE_MOD,ST_PRE_DIR,ST_PRE_TYP,ST_NAME,ST_POS_TYP,ST_POS_DIR,SUB_ID1,CTU_NAME,ZIP', s)).map(o => ({ ad: [o.ANUMBER, o.ST_PRE_MOD, o.ST_PRE_DIR, o.ST_PRE_TYP, o.ST_NAME, o.ST_POS_TYP, o.ST_POS_DIR].map(x => String(x || '').trim()).filter(Boolean).join(' '), un: cpUnit(o.SUB_ID1), city: o.CTU_NAME || '', zip: sgZip(String(o.ZIP || '')) })) : [] },
  denver: { st: 'CO', get: async (no, p, s) => (await sgArc(CP_DVP, `SITUS_ADDR_NBR='${no}' AND SITUS_STR_NAME LIKE '${p}%' AND (D_CLASS_CN LIKE 'SFR%' OR D_CLASS_CN LIKE '%ROW%')`, 'SITUS_ADDRESS_LINE1,SITUS_ZIP', s)).map(o => ({ ...cpAdUn(o.SITUS_ADDRESS_LINE1), city: 'Denver', zip: sgZip(o.SITUS_ZIP) })) },
  miami: { st: 'FL', get: async (no, p, s) => (await sgArc(CP_MI, `${sgLike('TRUE_SITE_ADDR', no, p)} AND DOR_CODE_CUR IN (${Object.keys(CP_MIK).map(k => `'${k}'`).join(',')})`, 'TRUE_SITE_ADDR,TRUE_SITE_ADDR_NO_UNIT,TRUE_SITE_UNIT,TRUE_SITE_CITY,TRUE_SITE_ZIP_CODE', s)).map(o => ({ ad: o.TRUE_SITE_ADDR_NO_UNIT || o.TRUE_SITE_ADDR, un: cpUnit(o.TRUE_SITE_UNIT), city: /UNINCORP/i.test(o.TRUE_SITE_CITY || '') ? 'Miami' : o.TRUE_SITE_CITY || 'Miami', zip: sgZip(o.TRUE_SITE_ZIP_CODE) })) },
  columbus: { st: 'OH', get: async (no, p, s) => (await sgArc(CP_CO, `${sgLike('SITEADDRESS', no, p)} AND CLASSCD IN ('510','511','550','551','552','553')`, 'SITEADDRESS,ZIPCD,CVTTXDSCRP', s)).map(o => ({ ...cpAdUn(o.SITEADDRESS), city: (/^(?:CITY|VILLAGE) OF ([A-Z ]+)$/i.exec(o.CVTTXDSCRP || '') || [])[1] || 'Columbus', zip: sgZip(o.ZIPCD) })) },
  nyc: { st: 'NY', get: async (no, p, s) => (await sgSoc('https://data.cityofnewyork.us/resource/' + CP_NYP + '.json', { $select: 'address,borough,zipcode', $where: `(${sgLike('address', no, p, ['EAST', 'WEST', 'NORTH', 'SOUTH'])}${/^\d{3,5}$/.test(no) ? ' OR ' + sgLike('address', no.slice(0, -2) + '-' + no.slice(-2), p, ['EAST', 'WEST', 'NORTH', 'SOUTH']) : ''}) AND bldgclass like 'A%'` }, s)).map(o => ({ ad: o.address, un: '', city: CP_NYB[o.borough] || '', zip: sgZip(o.zipcode) })) },
  portland: { st: 'OR', get: async (no, p, s) => (await sgArc(CP_PO, `${sgLike('SITEADDR', no, p)} AND LANDUSE='SFR'`, 'SITEADDR,SITECITY,SITEZIP', s)).map(o => ({ ...cpAdUn(cpNoExtra(o.SITEADDR)), city: o.SITECITY || '', zip: sgZip(o.SITEZIP) })) },
  clark: { st: 'WA', get: async (no, p, s) => /^\d+$/.test(no) ? (await sgArc(CP_CK, `SitusHsNum=${no} AND ${sgLike('SitusAddrs', no, p)} AND (BldgType='CONVENTIONAL' OR BldgType LIKE '%CONDO%' OR BldgType LIKE '%UNIT%')`, 'SitusAddrs,SitusCity,SitusZip1', s)).map(o => ({ ...cpAdUn(cpNoExtra(o.SitusAddrs)), city: o.SitusCity || '', zip: sgZip(String(o.SitusZip1 || '')) })) : [] },
  chesterfield: { st: 'VA', get: async (no, p, s) => (await sgArc(CP_CF, `${sgLike('Address', no, p)} AND StateCode IN ('01','02') AND FinishedArea>300`, 'Address,Zip', s)).map(o => ({ ...cpAdUn(cpNoExtra(o.Address)), city: CP_CFC[o.Zip] || 'Richmond', zip: sgZip(o.Zip) })) },
  sarasota: { st: 'FL', get: async (no, p, s) => (await sgArc(CP_SA, `LOCN='${no}' AND LOCS LIKE '${p}%' AND STCD IN ('0100','0101')`, 'LOCN,LOCD,LOCS,LOCT,LOCCITY,LOCZIP', s)).map(o => ({ ad: [o.LOCN, o.LOCD, o.LOCS, o.LOCT].map(cpNoExtra).filter(Boolean).join(' '), un: '', city: o.LOCCITY || '', zip: sgZip(o.LOCZIP) })) },
  delaware: { st: 'OH', get: async (no, p, s) => (await sgArc(CP_DL, `${sgLike('ADDR1', no, p)} AND CLASS IN ('510','511','550')`, 'ADDR1,ADDR2', s)).map(o => { const t = /^(.*),\s*OH\s+(\d{5})/.exec(o.ADDR2 || '') || []; return { ...cpAdUn(cpNoExtra(o.ADDR1)), city: t[1] || '', zip: t[2] || '' }; }) }
};
for (const k in CP_AREAS) if (!SG_AREAS[k] && CP_AREAS[k].start) SG_AREAS[k] = { st: CP_AREAS[k].st, get: CP_AREAS[k].start }; // counties.js
// "1634 s emer" -> {no: '1634', w: ['S', 'EMER'], core: 'EMER', unit: null, open: true}; null when there isn't enough to search yet
function sgRead(raw) {
  const m = /^\s*(\d+(?:-\d+)?)\s+(.+)$/.exec(raw); if (!m || /https?:|www\.|\.(com|net)\//i.test(raw)) return null;
  const u = /(?:#|\b(?:apt|unit|ste)\b\.?)\s*#?\s*([a-z0-9-]*)/i.exec(m[2]), t = (u ? m[2].slice(0, u.index) + ' ' + m[2].slice(u.index + u[0].length) : m[2]).toUpperCase().replace(/'/g, '').replace(/[^A-Z0-9 ]+/g, ' ');
  const w = t.trim().split(/\s+/).filter(Boolean), i = w.length > 1 && SG_DIR.test(w[0]) ? 1 : 0, open = !u && /[a-z0-9]$/i.test(raw), core = sgNum(w[i] || '');
  if (!core || (/^\d+$/.test(core) ? core.length < 2 && open && w.length === i + 1 : core.length < 3 && (open && w.length === i + 1))) return null;
  return { no: m[1], w, i, core, unit: u ? cpUnit(u[1]) : null, open };
}
const sgSame = (typed, word, part) => { // is this word of an address what was typed? part: still typing it
  const a = CP_SFX[typed] || CP_WORD[typed] || sgNum(typed), b = CP_SFX[word] || CP_WORD[word] || sgNum(word);
  return a === b || (part && (word.startsWith(typed) || b.startsWith(a) || (SG_FULL[b] || []).some(f => f.startsWith(typed))));
};
function sgFits(h, q, st) { // the words typed, in order; a direction, a street ending or the city may be skipped
  const split = s => String(s || '').toUpperCase().replace(/'/g, '').replace(/[^A-Z0-9 ]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  const street = split(h.ad.replace(/^\s*[\d-]+\s*/, '')), j = street.length > 1 && SG_DIR.test(street[0]) ? 1 : 0, all = [...street, ...split(h.city), st, h.zip];
  const last = q.w.length - 1, ok = (k, x) => sgSame(q.w[k], x, q.open && k === last);
  let at = 0, k = 0;
  if (q.i) { if (ok(0, street[0])) { at = 1; } else if (j) return 0; k = 1; } else if (j && !ok(0, street[0])) at = 1;
  if (k <= last && !ok(k, all[at] || '')) return 0;
  const whole = sgSame(q.w[k] || '', all[at] || '', false); at++; k++;
  for (; k <= last; k++) { while (at < all.length && !ok(k, all[at])) at++; if (at >= all.length) return 0; at++; }
  return whole ? 2 : 1; // 2: the whole street name was typed
}
const sgText = h => `${cpTitle(h.ad).replace(/\b(Nw|Ne|Sw|Se)\b/g, m => m.toUpperCase())}${h.un ? ` #${h.un}` : ''}`;
const sgRest = (h, st) => [h.city ? cpTitle(h.city) : '', `${st} ${h.zip}`.trim()].filter(Boolean).join(', ');
// Now and then a service stalls: after 2.5 seconds ask once more, and take whichever answers first
const sgTwice = (ask, signal) => { const one = ask(); return Promise.any([one, new Promise((ok, no) => { const t = setTimeout(() => signal.aborted ? no() : ask().then(ok, no), 2500); one.then(() => { clearTimeout(t); no(); }, () => {}); })]); };
let sgStop = null, sgWait = 0;
function cpSuggestEnd() { clearTimeout(sgWait); if (sgStop) sgStop.abort(); sgStop = null; }
// Called on every key: false when it isn't an address, else true, and show({items, foot, busy, sure}) as each area answers.
// busy: some areas haven't answered yet; sure: all of them did
function cpSuggest(raw, show) {
  cpSuggestEnd();
  if (!/^\s*\d+(-\d+)?\s+\S/.test(raw)) return false;
  const q = sgRead(raw); if (!q) { show({ items: [], foot: '', sure: false }); return true; }
  const by = cpAreasBy(raw.replace(/[\s,]+\d{0,5}\s*$/, '')), ca = /\b(CA|California)[\s,]*\d{0,5}\s*$/i.test(raw);
  // (a state typed after the street narrows it to one area; DC's NW, NE, SW and SE are also street endings elsewhere)
  const keys = Object.keys(SG_AREAS).filter(k => ca ? k === 'la' : !by.length || by.includes(k) || (by[0] === 'dc' && !/\bD\.?C\.?[\s,]*\d{0,5}\s*$/i.test(raw)));
  const got = {}, key = (k, p) => k + '|' + q.no + '|' + p;
  const saved = k => { for (let n = q.core.length; n > 0; n--) { const s = sgSaved[key(k, q.core.slice(0, n))]; if (s && (n === q.core.length || s.length < SG_MAX)) return s; } return null; };
  const draw = left => {
    const all = []; for (const k of keys) if (Array.isArray(got[k])) { const home = {}; for (const h of got[k]) { const f = h.ad && sgFits(h, q, SG_AREAS[k].st); if (!f) continue; const id = cpTitle(h.ad) + h.zip; (home[id] = home[id] || { h, f, k, un: new Set() }).un.add(h.un || ''); } all.push(...Object.values(home)); }
    all.sort((a, b) => b.f - a.f || a.h.ad.length - b.h.ad.length || (a.h.ad < b.h.ad ? -1 : 1));
    const items = [];
    for (const x of all) { if (items.length >= 8) break; const st = SG_AREAS[x.k].st, un = [...x.un].filter(Boolean), line = (h, kind, more) => ({ value: `${sgText(h)}, ${sgRest(h, st)}`, kind, more, html: `<b>${esc(sgText(h))}</b><br><small>${esc(sgRest(h, st))}</small>` });
      if (un.length < 2) { if (!q.unit || un[0] === q.unit || !un.length || un[0].startsWith(q.unit)) items.push(line(Object.assign({}, x.h, { un: un[0] || '' }), 'Home')); }
      else if (q.unit == null) items.push(Object.assign(line(Object.assign({}, x.h, { un: '' }), `${un.length}${got[x.k].length >= SG_MAX ? '+' : ''} units`), { more: true, value: sgText(Object.assign({}, x.h, { un: '' })) + ' #' }));
      else for (const u of un.filter(u => u.startsWith(q.unit)).sort((a, b) => a.length - b.length || (a < b ? -1 : 1)).slice(0, 8 - items.length)) items.push(line(Object.assign({}, x.h, { un: u }), 'Unit')); }
    const down = keys.filter(k => got[k] === 0).length;
    show({ items, busy: left > 0, sure: !left && !down, foot: items.length ? (items.some(i => i.more) ? 'Pick the building, then type the unit number.' : '') : down ? 'Some records aren’t answering. Type the full address with its ZIP code.' : 'No match in the areas we can look up yet. Type the full address with its ZIP code.' });
  };
  for (const k of keys) { const s = saved(k); if (s) got[k] = s; }
  const need = keys.filter(k => !got[k]); draw(need.length); if (!need.length) return true;
  sgWait = setTimeout(() => {
    const ac = sgStop = new AbortController(), t = setTimeout(() => ac.abort(), 9000); let left = need.length;
    for (const k of need) sgTwice(() => SG_AREAS[k].get(q.no, q.core, ac.signal), ac.signal).then(r => { got[k] = sgSaved[key(k, q.core)] = r; }, () => { got[k] = 0; }).then(() => { left--; if (sgStop !== ac) return; if (!left) clearTimeout(t); draw(left); });
  }, 250);
  return true;
}
