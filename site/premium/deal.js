// Open Housing Atlas Premium: the "🧮 Deal analyzer" tab. Does a rental property make money?
// The visitor types the price, down payment, rent and bedrooms; the rest is filled in from the place's own government
// numbers (and every figure can be changed):
//  - mortgage rate: today's 10-year Treasury (Federal Reserve) + this place's usual spread on home-purchase mortgages
//    (CFPB HMDA), the same rate as Buy or rent;
//  - property tax: Census average for owners here (California: the new-buyer rate, Prop 13);
//  - home insurance: the average policy here (U.S. Treasury, 2022) brought up to today with the BLS insurance index;
//  - repairs: NAHB/American Housing Survey upkeep by the age of homes here (same rule as Buy or rent);
//  - vacancy: the Census share of homes for rent standing empty here (at least 4%);
//  - rent check: HUD's Fair Market Rent for that bedroom count (5+ bedrooms: HUD's rule, +15% a bedroom over 4).
// Uses the page's helpers: brHist, brMeta, brModel, brFind, upkeepFor, loadHist, attachSuggest, esc, k$.

let dlPlace = null, dlModel = null, dlOwn = {}, dlBeds = 3, dlHome = '', dlRows = [], dlEst = null, dlTop = null, dlFold = false, dlPrice = null; // dlHome: the address, when a specific home is open (property.js)
// The three answers on top; each one opens its own part of the page. dlEst: the home's estimate (property.js), null without one
function dlView(v) { const t = document.getElementById('tab-deal'); t.dataset.view = v; document.querySelectorAll('#dlTop [data-dlview]').forEach(b => { const on = b.dataset.dlview === v; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }); }
function dlTiles() {
  const box = document.getElementById('dlTop'); if (!box || !dlTop) return;
  const q = dlTop, home = typeof cpPlace !== 'undefined' && cpPlace, view = document.getElementById('tab-deal').dataset.view || 'rent';
  const t = (v, l, n, c, s) => `<button type="button" class="dl-tile" data-dlview="${v}"><span>${l}</span><b class="${c}">${n}</b><small>${s}</small></button>`;
  box.innerHTML = `<p class="dl-who"><b>${esc(dlHome || q.label)}</b> ${dlHome ? esc(q.label) : home ? '' : 'the typical home here'}${home && home.demo ? ' · <span class="cp-demo">made-up example</span>' : ''}</p>
    <div class="dl-tiles" role="group" aria-label="Choose what to see">${home ? dlEst ? t('value', 'What it’s worth', k$(dlEst.mid), '', `Fair: ${k$(dlEst.lo)} – ${k$(dlEst.hi)}`) : t('value', 'What it’s worth', 'Add facts', '', 'to get an estimate') : ''}
    ${t('rent', '<i class="dl-wide">Monthly </i><i class="dl-cf">cash flow</i>', sm$(q.cf), q.cf < 0 ? 'dn' : 'up', `if you rent it out for ${k$(q.rent)}`)}${t('ten', 'In 10 years', sm$(q.sale), q.sale < 0 ? 'dn' : 'up', `your gain or loss if you sold in ${new Date().getFullYear() + 10}`)}</div>`;
  box.hidden = false; dlView(!home && view === 'value' ? 'rent' : view);
}
const DL_IN = [ // [key, label, unit, step]
  ['price', 'Purchase price', '$', 5000], ['down', 'Down payment', '%', 1], ['rate', 'Mortgage rate', '%', 0.125],
  ['rent', 'Rent you expect', '$/mo', 25], ['close', 'Closing costs', '$', 500], ['fix', 'Repairs before renting', '$', 500],
];
const DL_COST = [
  ['tax', 'Property tax', '%/yr', 0.05], ['ins', 'Home insurance', '$/yr', 50], ['upk', 'Repairs and upkeep', '$/yr', 100],
  ['vac', 'Vacancy', '%', 1], ['mgt', 'Property management', '% of rent', 1], ['hoa', 'HOA fee', '$/mo', 10],
];
const DL_GROW = [['gp', 'Home prices go up', '%/yr', 0.5], ['gr', 'Rents go up', '%/yr', 0.5]];
const pct = (x, d = 1) => (x == null || !isFinite(x) ? '—' : x.toFixed(d) + '%');
const sm$ = x => (x < 0 ? '−' : '') + k$(x);
// HUD's Fair Market Rent for a bedroom count (5+: the 4-bedroom rent + 15% for each bedroom over 4, HUD's own rule)
function dlHud(v, cv, b) {
  const g = n => v['fmr_' + n + 'br'] ?? (cv || {})['fmr_' + n + 'br'] ?? null;
  if (b <= 4) return { r: g(b), from: v['fmr_' + b + 'br'] != null ? 'here' : 'county' };
  const r4 = g(4); return { r: r4 == null ? null : r4 * (1 + 0.15 * (b - 4)), r4, from: v.fmr_4br != null ? 'here' : 'county', rule: true };
}
// A likely rent range for this bedroom count: the average of every government rent for that size,
// this ZIP code's own figures first and the county's where the ZIP has none:
//  - HUD Fair Market Rent: what 4 in 10 recent movers pay or less for a standard home this size, utilities included,
//    less 5% to get the rent alone (5+ bedrooms: the 4-bedroom rent +15% a bedroom, HUD's rule). Checked in 7,672 ZIP
//    codes against house rents there (Dec 2026): the middle difference is 3%; the +8% used before was 10% too high;
//  - Census median rent for this many bedrooms (American Community Survey, 5 years), brought up to today with
//    HUD's yearly rent change here (or 3% a year);
//  - if neither exists: the Census median rent for all sizes, scaled by HUD's usual bedroom ratios;
//  - if there is no rent data at all: a rough rule of 0.6% to 0.8% of the price a month.
// The government rents include utilities; the rent here doesn't. HUD: see above. The others are typical rents already, so more comes off (our estimate, not tested).
const DL_NET_HUD = 0.95, DL_NET = 0.91;
const DL_BEDX = [0.8, 0.87, 1, 1.3, 1.5, 1.7]; // rent by bedrooms vs a 2-bedroom (HUD's national ratios, rounded)
// What the home's condition does to its rent, in %. Needs work: -7, the Census survey below (homes with serious problems; -19 among renters who moved
// in since 2021). Remodeled: no data found, so 0.4% for each 1% it adds to the price, which is how rents and prices go together across 3,063 counties.
let dlCond = 0; // what the condition does to the price, in % (property.js): -12 needs work, + for a remodel, 0 average
const dlCp = () => dlCond < 0 ? -7 : 0.4 * dlCond;
// One house or townhouse: the county's HUD 3-bedroom rent, moved by this home's own bedrooms, size and value. HUD's ZIP code rents mostly follow
// apartments and didn't help for houses. Bedrooms and size: Census American Housing Survey 2023, 1,461 rented houses moved into since 2021, same metro.
// x 1.04: HUD's figure is the 40th percentile with utilities (+9% to the middle, -5% utilities). Value: 0.35% for each 1% (0.31 to 0.40 in ZIP codes and counties).
// Checked, not fitted, on 500 houses advertised for rent in LA, Raleigh, Columbus, Miami, Denver and Minneapolis (Jan 2027): half within 13%, 7% low on
// the whole (asking rents run a little high); the old way (HUD's ZIP code rent) 19%, and 14% low. Weakest: Miami, 2 bedrooms, homes over 1.3x the county's price.
let dlFacts = null; // {v: value in average condition, s: square feet, condo}, from property.js
const DL_BEDF = [0.78, 0.78, 0.87, 1, 1.13, 1.22];
function dlHomeRent(m) {
  const F = dlFacts, cv = m.c.zip && m.c.county ? m.c.county.v : {}, h = cv.fmr_3br; if (!F || F.condo || !F.v || !h) return null;
  const b = dlBeds, P = cv.price_med || m.price0, fb = DL_BEDF[b], fs = F.s ? Math.pow(Math.max(600, Math.min(6000, F.s)) / 1500, 0.25) : 1, fv = P ? Math.pow(Math.max(0.5, Math.min(2.5, F.v / P)), 0.35) : 1;
  const r0 = h * 1.04, mid0 = r0 * fb * fs * fv, cp = dlCp(), mid = mid0 * (1 + cp / 100), lo = mid * 0.87, hi = mid * 1.13, r25 = x => k$(Math.round(x / 25) * 25), up = f => Math.abs(f - 1) < 0.005 ? 'no change' : `${f >= 1 ? '+' : '−'}${Math.abs((f - 1) * 100).toFixed(0)}%`, hudY = (typeof META !== 'undefined' && META.hud) || '';
  const steps = [{ l: `HUD’s 3-bedroom rent in the county${hudY ? ` (${hudY})` : ''}`, m: `${k$(h)} × 1.04. HUD’s figure is a little under the typical rent (+9%) and includes utilities (−5%)`, r: r0 }];
  if (b !== 3) steps.push({ l: `${b === 0 ? 'Studio' : b >= 5 ? '5+ bedrooms' : b + ' bedroom' + (b === 1 ? '' : 's')}: ${up(fb)}`, m: 'next to a 3-bedroom of the same size (Census survey of renters)', r: r0 * fb });
  if (F.s) steps.push({ l: `${F.s.toLocaleString('en-US')} sq ft: ${up(fs)}`, m: 'next to 1,500 sq ft. A home 10% bigger rents for about 2.5% more (Census survey of renters)', r: r0 * fb * fs });
  if (P) steps.push({ l: `Worth ${k$(F.v)}: ${up(fv)}`, m: `next to ${k$(P)}, the typical purchase in the county. Rent goes up about 0.35% for each 1% of value`, r: mid0 });
  return { lo, mid, hi, kind: 'home', steps, cp, avg: `${k$(mid0)}${cp ? '' : `, rounded to ${r25(mid)}`}`,
    cond: !cp ? '' : `${k$(mid0)} ${cp < 0 ? '−' : '+'} ${Math.abs(cp).toFixed(1).replace('.0', '')}% = ${k$(mid)}, rounded to ${r25(mid)}. ${cp < 0 ? 'In the Census survey, homes in poor repair rented for about 7% less.' : `A remodel like this adds about ${dlCond}% to the price. Rents move less: about 0.4% for each 1% of price. That’s our estimate.`}`,
    rng: `the middle − 13% to + 13% = ${r25(lo)} to ${r25(hi)}. In our check on 500 houses advertised for rent in six metro areas, half were within about 13%. Advertised rents ran about 7% above ours` };
}
function dlRent(m, hud, price) {
  const v = m.c.v, cv = m.c.zip && m.c.county ? m.c.county.v : {}, b = dlBeds, isZip = !!m.c.zip;
  const pick = k => v[k] != null ? [v[k], isZip ? 'this ZIP' : 'here'] : cv[k] != null ? [cv[k], 'the county'] : [null];
  const size = b === 0 ? 'studios' : b >= 5 ? '5+ bedrooms' : b + ' bedroom' + (b === 1 ? '' : 's');
  const acsEnd = +((typeof META !== 'undefined' && META.acs) || 0), yrs = acsEnd ? Math.max(0, new Date().getFullYear() - (acsEnd - 2)) : 3;
  const grow = Math.min(0.08, Math.max(0, (v.fmr_yoy ?? cv.fmr_yoy ?? 3) / 100));
  const src = [], hudY = (typeof META !== 'undefined' && META.hud) || '', gTxt = (v.fmr_yoy ?? cv.fmr_yoy) != null ? 'HUD’s yearly rent change here' : 'about 3% a year';
  const gMath = n => `× ${(1 + grow).toFixed(3).replace(/0+$/, '')} for each of ${yrs} year${yrs === 1 ? '' : 's'} (${gTxt})`;
  if (hud.r != null) src.push({ r: hud.r * DL_NET_HUD, t: `HUD Fair Market Rent for ${size}, ${hud.from === 'here' ? (isZip ? 'this ZIP' : 'here') : 'the county'} (${k$(hud.r)}, less 5% for utilities)`,
    l: `HUD Fair Market Rent, ${size}, ${hud.from === 'here' ? (isZip ? 'this ZIP' : 'here') : 'the county'}${hudY ? ` (${hudY})` : ''}`,
    m: `${hud.rule ? `${k$(hud.r4)} for 4 bedrooms × ${(1 + 0.15 * (b - 4)).toFixed(2)} (HUD’s rule) = ${k$(hud.r)}; ` : ''}${k$(hud.r)} × 0.95 (HUD’s figure includes utilities; this takes them out)` });
  const [cr, cw] = pick('rent_' + b + 'br');
  // a bigger home renting for less than the next smaller size in the same place means the Census surveyed too few
  // of them there (in one ZIP the 5+ bedroom figure can be ± $2,000): skip it rather than drag the average down
  const prev = b > 0 ? (cw === 'the county' ? cv : v)['rent_' + (b - 1) + 'br'] : null, thin = cr != null && prev != null && cr < prev;
  if (thin) src.skip = { t: `the Census figure for ${size} here (${k$(cr)}) is left out: it is below the next smaller size’s, a sign too few homes were surveyed`,
    l: `Census median rent, ${size}, ${cw}: ${k$(cr)}`, m: `left out: lower than the ${b - 1 === 0 ? 'studio' : b - 1 + '-bedroom'} figure (${k$(prev)}), a sign too few homes were surveyed` };
  if (cr != null && !thin) src.push({ r: cr * Math.pow(1 + grow, yrs) * DL_NET, t: `Census median rent for ${size}, ${cw} (${k$(cr)}, brought up to today, less utilities)`,
    l: `Census median rent, ${size}, ${cw}${acsEnd ? ` (${acsEnd - 4}–${acsEnd})` : ''}`, m: `${k$(cr)} ${gMath()}, × 0.91 to take out utilities` });
  // the military housing allowance for the rank priced from a home this size (E-4: about 2 bedrooms; E-6: a
  // 3-bedroom townhouse). Like HUD's and the Census rents it includes utilities (taken out here), and it's this year's rate.
  const bk = b === 2 ? ['bah_e4_dep', 'E-4'] : b === 3 ? ['bah_e6_dep', 'E-6'] : null;
  if (bk && src.length) {
    const [br, bw] = pick(bk[0]), bY = (typeof META !== 'undefined' && META.bah) || '';
    if (br != null) src.push({ r: br * DL_NET, t: `the military housing allowance for an ${bk[1]} with family, ${bw} (${k$(br)})`,
      l: `Military housing allowance, ${bk[1]} with family (about ${b} bedrooms), ${bw}${bY ? ` (${bY})` : ''}`, m: `${k$(br)}, this year’s Department of Defense rate, × 0.91 to take out utilities` });
  }
  if (!src.length) {
    const [all, aw] = pick('rent_census');
    if (all != null) src.push({ r: all * Math.pow(1 + grow, yrs) * DL_BEDX[b] / 1.05 * DL_NET, t: `Census median rent for all sizes, ${aw} (${k$(all)}), scaled for ${size}`,
      l: `Census median rent, all sizes, ${aw}`, m: `${k$(all)} ${gMath()}, × ${(DL_BEDX[b] / 1.05).toFixed(2)} for ${size} (HUD’s usual size ratios), × 0.91 to take out utilities` });
  }
  if (src.length) {
    const rs = src.map(s => s.r), mid0 = rs.reduce((s, x) => s + x, 0) / rs.length, cp = dlCp(), cf = 1 + cp / 100, mid = mid0 * cf;
    const lo = Math.min(mid0 * 0.88, ...rs.map(x => x * 0.95)) * cf, hi = Math.max(mid0 * 1.15, ...rs.map(x => x * 1.05)) * cf;
    const r25 = x => k$(Math.round(x / 25) * 25);
    const steps = src.map(s => ({ l: s.l, m: s.m, r: s.r }));
    if (src.skip) steps.push({ l: src.skip.l, m: src.skip.m, r: null });
    const avg = src.length > 1 ? `(${rs.map(k$).join(' + ')}) ÷ ${rs.length} = ${k$(mid0)}${cp ? '' : `, rounded to ${r25(mid)}`}` : `${k$(mid0)}${cp ? '' : `, rounded to ${r25(mid)}`}`;
    const cond = cp ? `${k$(mid0)} ${cp < 0 ? '−' : '+'} ${Math.abs(cp).toFixed(1)}% = ${k$(mid)}, rounded to ${r25(mid)}. ${cp < 0 ? 'In the Census survey, homes in poor repair rented for about 7% less.' : 'Rents move less than prices: about 0.4% for each 1%. That’s our estimate.'}` : '';
    const rng = `low end: the lower of ${src.length > 1 ? 'the smallest figure − 5%' : 'the figure − 5%'} and the middle − 12%${cp ? ', for the condition' : ''} = ${r25(lo)}; high end: the higher of ${src.length > 1 ? 'the largest figure + 5%' : 'the figure + 5%'} and the middle + 15%${cp ? ', for the condition' : ''} = ${r25(hi)}`;
    return { lo, mid, hi, kind: 'gov', steps, avg, rng, cp, cond,
      basis: (src.length > 1 ? `the average of ${src.map(s => s.t).join(' and ')}` : src[0].t) + (src.skip ? `; ${src.skip.t}` : '') };
  }
  if (price) { // (a typical home is about 3 bedrooms: smaller or bigger ones by HUD's usual bedroom ratios)
    const f = DL_BEDX[b] / DL_BEDX[3];
    return { lo: price * 0.006 * f, mid: price * 0.007 * f, hi: price * 0.008 * f, kind: 'rule',
      steps: [{ l: 'No rent data here: a rough rule', m: `${k$(price)} × 0.6%, 0.7% and 0.8% a month${b === 3 ? '' : ` × ${f.toFixed(2)} for ${size} (HUD’s usual size ratios)`}`, r: price * 0.007 * f }],
      avg: `${k$(price * 0.007 * f)}`, rng: `0.6% to 0.8% of the price${b === 3 ? '' : ', adjusted the same way'}`,
      basis: `a rough rule, since there’s no rent data here: 0.6% to 0.8% of the price a month for a 3-bedroom${b === 3 ? '' : ', adjusted for ' + size + ' by HUD’s usual size ratios'}` };
  }
  return { lo: null, mid: null, hi: null };
}
// The military's housing allowance here (rent plus average utilities, with family): a check on the rent, not part
// of the average (it's set by pay grade, not by bedrooms). Near a base, service members are a big, steady group of renters.
function dlBah(m, home) {
  const v = m.c.v, cv = m.c.zip && m.c.county ? m.c.county.v : {}, own = v.bah_e6_dep != null;
  const g = [['E-4, about 2 bedrooms', 'bah_e4_dep'], ['E-6, about 3 bedrooms', 'bah_e6_dep'], ['O-3, about 2–3 bedrooms', 'bah_o3_dep']].map(([n, k]) => [n, v[k] ?? cv[k]]).filter(x => x[1] != null);
  if (!g.length) return '';
  return `<span class="dl-bah"><b>Military renters ${own ? (m.c.zip ? 'in this ZIP' : 'here') : 'in this county'}</b> get ${g.map(([n, r]) => `<em>${k$(r)}</em> (${n})`).join(', ')} a month for rent and utilities (Department of Defense, with family). Near a base, that’s roughly what they’ll pay${!home && (dlBeds === 2 || dlBeds === 3) ? ` (the ${dlBeds === 2 ? 'E-4' : 'E-6'} figure is counted in the likely rent above)` : ''}.</span>`;
}
function dlRange(rg, rent, bah) {
  if (rg.mid == null) return bah || '';
  const r25 = x => k$(Math.round(x / 25) * 25), mid = Math.round(rg.mid / 25) * 25;
  const pos = rent < rg.lo ? '<span class="dl-ok">below the range: a cautious guess</span>' : rent > rg.hi ? '<span class="dl-warn">above the range: check local listings first</span>' : '<span class="dl-ok">inside the range</span>';
  const math = (rg.steps || []).map((s, i) => `<li><b>${i + 1}. ${s.l}</b><span>${s.m}${s.r != null ? ` = <em>${k$(s.r)}</em>` : ''}</span></li>`).join('');
  return `<span class="dl-range"><span class="dl-range-h">Likely rent: <b>${r25(rg.lo)} – ${r25(rg.hi)}</b>${rent !== mid ? ` <button type="button" data-dlrent="${mid}">Use ${k$(mid)}</button>` : ''}</span>
    <span class="dl-range-bar"><i style="left:${Math.max(0, Math.min(100, (rent - rg.lo) / (rg.hi - rg.lo) * 100))}%"></i></span>
    <span class="dl-range-n">Yours ${k$(rent)}: ${pos}.${rg.cp ? ` The range is ${Math.abs(rg.cp).toFixed(0)}% ${rg.cp < 0 ? 'lower' : 'higher'} for the home’s condition.` : ''}</span>
    <details class="dl-math"><summary>How we got ${k$(mid)}</summary><ol>${math}
      <li class="dl-math-t"><b>Middle</b><span>${rg.avg}</span></li>${rg.cond ? `<li class="dl-math-t"><b>Condition</b><span>${rg.cond}</span></li>` : ''}${(rg.more || []).map(([a, b]) => `<li class="dl-math-t"><b>${a}</b><span>${b}</span></li>`).join('')}<li class="dl-math-t"><b>Range</b><span>${rg.rng}</span></li></ol>
      <small>Rent only: the tenant pays the utilities. ${rg.kind === 'home' ? 'From HUD, the Census, home loan records and county records. It can’t see the yard, the finishes or a view, so check homes for rent nearby.' : 'Government data only: HUD, the Census and the Department of Defense. The cut for utilities and the yearly increase are our estimates.'}</small></details>${bah || ''}</span>`;
}// State real estate transfer tax, % of the price (PropertyShark's state table, December 2025). Two numbers: the
// rate under $1 million and from $1 million (graduated taxes, approximate). Counties and cities can add their own.
const DL_XFER = { AL: 0.1, AK: 0, AZ: 0, AR: 0.33, CA: 0.11, CO: 0, CT: 'ct', DE: 2.5, DC: 'dc', FL: 0.7, GA: 0.1, HI: [0.1, 1.25],
  ID: 0, IL: 0.1, IN: 0, IA: 0.16, KS: 0, KY: 0.1, LA: 0, ME: [0.44, 0.76], MD: 0.5, MA: 0.456, MI: 0.75, MN: 0.33, MS: 0, MO: 0,
  MT: 0, NE: 0.232, NV: 0.39, NH: 1.5, NJ: [0.4, 1.21], NM: 0, NY: [0.4, 0.65], NC: 0.2, ND: 0, OH: 0.1, OK: 0.15, OR: 0, PA: 1,
  RI: 0.75, SC: 0.37, SD: 0.1, TN: 0.37, TX: 0, UT: 0, VT: [1.45, 1.75], VA: 0.25, WA: 'wa', WV: 0.22, WI: 0.3, WY: 0 };
// Who usually pays it (custom, and always negotiable): the buyer's usual share. Unlisted: the seller.
const DL_XFER_BUYER = { DE: 0.5, PA: 0.5, NH: 0.5, ME: 0.5, MD: 0.5, DC: 0.5, VT: 1 };
const dlMarginal = (p, br) => { let t = 0, lo = 0; for (const [hi, r] of br) { if (p > lo) t += (Math.min(p, hi) - lo) * r / 100; lo = hi; } return t; };
function dlXfer(st, p) {
  const r = DL_XFER[st];
  if (r == null) return null;
  if (r === 'wa') return { tax: dlMarginal(p, [[525000, 1.1], [1525000, 1.28], [3025000, 2.75], [Infinity, 3]]), how: 'graduated: 1.1% up to $525,000, then 1.28%, 2.75% and 3%' };
  if (r === 'ct') return { tax: dlMarginal(p, [[800000, 0.75], [2500000, 1.25], [Infinity, 2.25]]), how: 'graduated: 0.75% up to $800,000, then 1.25% and 2.25%' };
  if (r === 'dc') { const q = p < 400000 ? 1.1 : 1.45; return { tax: p * q / 100, how: `${q}% (1.1% under $400,000, 1.45% from $400,000)` }; }
  if (Array.isArray(r)) { const q = p < 1e6 ? r[0] : r[1]; return { tax: p * q / 100, how: `about ${q}% (graduated from ${r[0]}% to ${r[1]}%)` }; }
  return { tax: p * r / 100, how: r ? `${r}% of the price` : 'no state transfer tax' };
}
// Closing costs, the buyer's side: the lender's costs (CFPB mortgage records, this ZIP or county), the buyer's usual
// share of the state transfer tax, New York's "mansion tax", and recording plus an owner's title policy (rough rule).
function dlClose(m, x) {
  const c = m.c, v = c.v, cv = c.zip && c.county ? c.county.v : {}, isZip = !!c.zip;
  const st = c.s || (c.county || {}).s || '', loan = x.price * (1 - x.down / 100), steps = [];
  let total = 0;
  if (loan > 0) {
    const pi = v.close_loan_pct_inv ?? cv.close_loan_pct_inv, pa = v.close_loan_pct ?? cv.close_loan_pct;
    const where = (v.close_loan_pct_inv ?? v.close_loan_pct) != null ? (isZip ? 'this ZIP' : 'here') : 'the county';
    const [pct, l] = pi != null ? [pi, `Loan costs, investor mortgages, ${where} (CFPB mortgage records)`] : pa != null ? [pa, `Loan costs, all purchase mortgages, ${where} (CFPB mortgage records)`] : [2, 'Loan costs: rough rule (no local figure)'];
    const a = loan * pct / 100; total += a;
    steps.push({ l, m: `${k$(loan)} loan × ${pct}% (lender fees, points, appraisal, lender’s title, less lender credits)`, r: a });
  } else steps.push({ l: 'Loan costs', m: 'none: you’re paying cash', r: 0 });
  const xf = dlXfer(st, x.price);
  if (xf) {
    const share = DL_XFER_BUYER[st] || 0, a = xf.tax * share; total += a;
    steps.push({ l: `${st} transfer tax`, m: `${k$(x.price)} × ${xf.how} = ${k$(xf.tax)}; ${share === 1 ? 'the buyer usually pays it here' : share ? 'buyer and seller usually split it here: your half' : xf.tax ? 'the seller usually pays it here, so $0 for you (it’s negotiable)' : 'nothing to pay'}`, r: a });
  }
  if (st === 'NY' && x.price >= 1e6) { const a = x.price * 0.01; total += a; steps.push({ l: 'New York “mansion tax” (buyer pays)', m: `1% of a price of $1 million or more (more in New York City above $2 million)`, r: a }); }
  const rec = 300 + x.price * 0.003; total += rec;
  steps.push({ l: 'Recording and owner’s title policy: rough rule', m: `$300 recording + 0.3% of the price for the owner’s title policy (the seller pays it in some areas)`, r: rec });
  return { total, steps, note: 'Counties and cities can add their own transfer tax (the City of Los Angeles adds 0.45%, more above $5.3 million): add it if this property is inside one. Prepaid insurance, taxes and escrow deposits aren’t closing costs here.' };
}
function dlCloseBox(cl, close) {
  const mid = Math.round(cl.total / 100) * 100;
  return `<span class="dl-range"><span class="dl-range-h">Estimate here: <b>${k$(mid)}</b>${close !== mid ? ` <button type="button" data-dlclose="${mid}">Use ${k$(mid)}</button>` : ''}</span>
    <details class="dl-math"><summary>How we got ${k$(mid)}</summary><ol>${cl.steps.map((s, i) => `<li><b>${i + 1}. ${s.l}</b><span>${s.m} = <em>${k$(s.r)}</em></span></li>`).join('')}
      <li class="dl-math-t"><b>Total</b><span>${cl.steps.map(s => k$(s.r)).join(' + ')} = ${k$(cl.total)}, rounded to ${k$(mid)}</span></li></ol>
      <small>${cl.note}</small></details></span>`;
}
function dlBasic(c) {
  const v = c.v, cv = c.zip && c.county ? c.county.v : {}, M = MF || {}, t10 = (M.rates || {}).t10_now;
  return { c, v, vv: Object.assign({}, v, { year_built: v.year_built ?? cv.year_built, land_share: v.land_share ?? cv.land_share }),
    worth: null, price0: null, rateNow: t10 != null ? t10 + 1.8 : 7, avgTax: v.prop_tax_rate ?? cv.prop_tax_rate ?? null,
    caBuy: v.tax_buy || cv.tax_buy || null, insHere: v.ins_est ?? cv.ins_est ?? null, IXo: M.ins_index || {}, hk: [], H: {}, fk: [], FM: {}, basic: true };
}
function dlDefaults(m) {
  const c = m.c, v = c.v, cv = c.zip && c.county ? c.county.v : {}, IX = m.IXo || {};
  const price = Math.round((m.worth || m.price0 || 300000) / 1000) * 1000;
  const hud = dlHud(v, cv, dlBeds);
  const taxAuto = Math.max(m.avgTax || 0, m.caBuy || 0) || 1.1;
  const ins22 = m.insHere, insNow = ins22 != null && IX.now && (IX.years || {})[2022] ? ins22 * IX.now / IX.years[2022] : ins22;
  const vac = Math.max(4, Math.round(v.vacancy ?? cv.vacancy ?? 6));
  return {
    price, down: 20, rate: +(m.rateNow || 7).toFixed(2), rent: hud.r != null ? Math.round(hud.r / 25) * 25 : Math.round(price * 0.007 / 25) * 25,
    close: Math.round(price * 0.03 / 500) * 500, fix: 0, tax: +taxAuto.toFixed(2), ins: Math.round(insNow ?? price * 0.005), upk: Math.round(upkeepFor(m.vv, price).upk),
    vac, mgt: 8, hoa: 0, hud, vacFrom: v.vacancy != null ? 'here' : cv.vacancy != null ? 'county' : null, insFrom: ins22 != null,
  };
}
// growth for the 10-year view. Home prices: how much faster than inflation they rose here over the whole FHFA record (up to
// 50 years, back to 1975), plus 3% a year, the same rate used for costs; at most 6%. A record under 10 years counts for less.
// Tested on past decades in up to 13,070 ZIP codes (Dec 2026): typical miss 3.1 points a year, no lean either way; the last
// 10 years alone, used before, missed by 4.0. Rents: HUD's average change over its whole record here (at most 6% a year).
function dlGrowth(m) {
  const cpi = (m.L2 || {}).cpi || {}, end = m.hk.length ? +m.hk[m.hk.length - 1] : 0; let y = end, t = 0;
  while (end && m.H[y] != null && (cpi[y - 1] || y - 1 < 1975)) { t += Math.log(1 + m.H[y] / 100); y--; }
  const n = end - y, hi = cpi[end] ? end : end - 1, inf = n > 1 && cpi[y] && cpi[hi] ? Math.log(cpi[hi] / cpi[y]) / (hi - y) : null;
  const real = inf == null ? null : t / n - inf, hp = real == null ? 0.03 : Math.exp(real * Math.min(1, n / 10) + Math.log(1.03)) - 1;
  const fk = m.fk, rn = fk.length > 3 ? fk[fk.length - 1] - fk[0] : 0, rg = rn ? Math.pow(m.FM[fk[fk.length - 1]] / m.FM[fk[0]], 1 / rn) - 1 : 0.03;
  return { hp: Math.max(0, Math.min(0.06, hp)), rg: Math.max(0, Math.min(0.06, rg)), cg: 0.03, from: real == null ? null : y, to: end, real, inf, avg: n ? Math.exp(t / n) - 1 : null, rf: rn ? fk[0] : null };
}
function dlCalc(x, g) {
  const loan = x.price * (1 - x.down / 100), pi = pmt30(loan, x.rate), cash = x.price * x.down / 100 + x.close + (x.fix || 0);
  const tax = x.price * x.tax / 1200, ins = x.ins / 12, upk = x.upk / 12, vac = x.rent * x.vac / 100, mgt = x.rent * x.mgt / 100, hoa = x.hoa;
  const opex = tax + ins + upk + vac + mgt + hoa, noi = x.rent - opex, cf = noi - pi;
  const be = (tax + ins + upk + hoa + pi) / (1 - (x.vac + x.mgt) / 100);
  // 10 years: rent and costs grow, the loan pays down, the home's value follows the price trend
  const rows = []; let bal = loan, cum = 0, r = x.rent, costs = tax + ins + upk + hoa;
  const mr = x.rate / 1200;
  for (let y = 1; y <= 10; y++) {
    for (let mth = 0; mth < 12; mth++) { const int = bal * mr; bal -= pi - int; cum += r * (1 - (x.vac + x.mgt) / 100) - costs - pi; }
    const val = x.price * Math.pow(1 + g.hp, y);
    rows.push({ y, val, bal: Math.max(0, bal), eq: val - Math.max(0, bal), cum, rent: r, sale: val * 0.94 - Math.max(0, bal) + cum - cash });
    r *= 1 + g.rg; costs *= 1 + g.cg;
  }
  return { loan, pi, cash, tax, ins, upk, vac, mgt, hoa, opex, noi, cf, be, cap: noi * 12 / x.price * 100, coc: cf * 12 / cash * 100, rows };
}
function dlRender() {
  const out = document.getElementById('dlOut'), m = dlModel; if (!m) return;
  const d = dlDefaults(m), x = {}; for (const [k] of [...DL_IN, ...DL_COST]) x[k] = dlOwn[k] ?? d[k];
  // (unless typed: these follow the price you enter)
  const cl = dlClose(m, x); // (needs the price and down payment above)
  if (dlOwn.close == null) x.close = Math.round(cl.total / 100) * 100;
  if (dlOwn.upk == null) x.upk = Math.round(upkeepFor(m.vv, x.price).upk);
  if (dlOwn.ins == null && !d.insFrom) x.ins = Math.round(x.price * 0.005 / 50) * 50;
  if (dlOwn.rent == null) { const g0 = dlRentAll(m, d.hud, x.price); x.rent = g0.mid != null ? Math.round(g0.mid / 25) * 25 : Math.round(x.price * 0.007 / 25) * 25; }
  const g = dlGrowth(m); g.hp0 = g.hp; g.rg0 = g.rg;
  x.gp = dlOwn.gp ?? +(g.hp * 100).toFixed(1); x.gr = dlOwn.gr ?? +(g.rg * 100).toFixed(1); g.hp = x.gp / 100; g.rg = x.gr / 100;
  const r = dlCalc(x, g), c = m.c, here = c.zip ? 'this ZIP code' : 'here';
  const inp = ([k, l, u, s], note) => `<label class="dl-f"><span class="dl-l">${l}${dlOwn[k] != null ? `<em class="dl-own">${k === 'price' && dlEst && dlOwn.price === dlEst.mid ? 'estimate' : 'yours'}</em>` : ''}</span><span class="dl-in">${u === '$' || u === '$/mo' || u === '$/yr' ? '<i>$</i>' : ''}<input type="number" inputmode="decimal" step="${s}" min="0" data-dl="${k}" value="${x[k]}">${u !== '$' ? `<i>${u.replace('$', '')}</i>` : ''}</span>${note ? `<small>${note}</small>` : ''}</label>`;
  const rg = dlRentAll(m, d.hud, x.price);
  const v = r.cf >= 150 ? ['good', 'Makes money', `Positive cash flow from month one.`]
    : r.cf >= 0 ? ['meh', 'Breaks about even', 'A thin margin: one big repair can wipe out a year.']
    : ['bad', 'Loses money each month', `You’d add about ${k$(-r.cf)} a month and rely on the price rising.`];
  const y10 = r.rows[9], cagr = (Math.pow(Math.max(0.01, (y10.sale + r.cash) / r.cash), 0.1) - 1) * 100;
  // where each month's rent goes
  const parts = [['Mortgage', r.pi, '#0b1f3a'], ['Property tax', r.tax, '#3b5b8c'], ['Insurance', r.ins, '#6f8fbf'], ['Repairs', r.upk, '#a3b8d8'],
    ['Vacancy', r.vac, '#c9b37e'], ['Management', r.mgt, '#ddd0a8'], ['HOA', r.hoa, '#ece4cc']].filter(p => p[1] > 0.5);
  const outflow = parts.reduce((s, p) => s + p[1], 0), scale = Math.max(outflow, x.rent), rentPct = x.rent / scale * 100;
  const bar = `<div class="dl-bar">${parts.map(p => `<i style="width:${p[1] / scale * 100}%;background:${p[2]}" title="${p[0]}: ${k$(p[1])}"></i>`).join('')}${r.cf > 0 ? `<i class="dl-keep" style="width:${r.cf / scale * 100}%" title="You keep: ${k$(r.cf)}"></i>` : ''}<b class="dl-rentmark" style="left:${rentPct}%"><span>Rent ${k$(x.rent)}</span></b></div>`;
  // 10 years: equity (bars) and what you'd walk away with (line)
  const W = 560, H = 190, P = 34, rows = r.rows, vals = rows.flatMap(w => [w.eq, w.sale, 0]), lo = Math.min(...vals), hi = Math.max(...vals) || 1;
  const yS = v => H - 22 - (v - lo) / (hi - lo || 1) * (H - 40), bw = (W - P - 10) / 10;
  dlRows = rows;
  const chart = `<div class="dl-cw"><svg viewBox="0 0 ${W} ${H}" class="dl-chart" role="img" aria-label="Equity and what you would walk away with, years 1 to 10">
    <line x1="${P}" x2="${W - 6}" y1="${yS(0)}" y2="${yS(0)}" class="dl-zero"/>
    ${rows.map((w, i) => `<rect x="${P + i * bw + bw * 0.2}" width="${bw * 0.6}" y="${Math.min(yS(w.eq), yS(0))}" height="${Math.abs(yS(w.eq) - yS(0))}" rx="3" class="dl-eqbar" data-y="${i}"/>
      <text x="${P + i * bw + bw / 2}" y="${H - 6}" class="dl-ax">${w.y}</text>`).join('')}
    <polyline class="dl-sale" points="${rows.map((w, i) => `${P + i * bw + bw / 2},${yS(w.sale)}`).join(' ')}"/>
    ${rows.map((w, i) => `<circle cx="${P + i * bw + bw / 2}" cy="${yS(w.sale)}" r="3.5" class="dl-saledot" data-y="${i}"/>`).join('')}
    ${rows.map((w, i) => `<rect x="${P + i * bw}" y="0" width="${bw}" height="${H}" class="dl-hit" data-dly="${i}" tabindex="0" role="img" aria-label="Year ${w.y}: home value ${k$(w.val)}, your equity ${k$(w.eq)}, if you sold ${sm$(w.sale)}"/>`).join('')}
    <text x="${P - 6}" y="${yS(hi) + 4}" class="dl-ax" text-anchor="end">${k$(hi / 1000)}K</text><text x="${P - 6}" y="${yS(0) + 4}" class="dl-ax" text-anchor="end">0</text>
  </svg><div class="dl-tip" hidden></div></div><div class="dl-leg"><span><i style="background:#0b1f3a"></i>Your equity</span><span><i class="dl-line"></i>If you sold (after all costs)</span></div>`;
  const line = (l, a, note) => `<tr><td>${l}${note ? `<small>${note}</small>` : ''}</td><td>${sm$(a)}</td></tr>`;
  const sw = n => { const p = parts.find(q => q[0] === n); return p ? `<i class="dl-sw" style="background:${p[2]}"></i>` : ''; };
  out.innerHTML = `<div class="dl-grid">
    <aside class="dl-ins">
     <div data-v="rent">
      <div class="dl-sec">Your numbers</div>
      <p class="dl-sub">Local numbers are filled in. Change any of them.</p>
      <div class="dl-beds"${dlHome ? ' hidden style="display:none"' : ''} role="group" aria-label="Bedrooms">${[0, 1, 2, 3, 4, 5].map(b => `<button type="button" data-dlbeds="${b}" class="${b === dlBeds ? 'on' : ''}">${b === 0 ? 'Studio' : b === 5 ? '5+' : b + ' bd'}</button>`).join('')}</div>
      ${DL_IN.map(f => inp(f, f[0] === 'price' && m.basic ? 'enter the asking price' : f[0] === 'close' ? dlCloseBox(cl, x.close) : f[0] === 'fix' ? 'work needed before the first tenant moves in' : f[0] === 'rent' ? dlRange(rg, x.rent, dlBah(m, rg.kind === 'home')) : '')).join('')}
      <details class="dl-fold" data-dlfold${dlFold ? ' open' : ''}><summary>Monthly costs <span>${k$(r.opex)} a month</span></summary>
      ${inp(DL_COST[0], m.caBuy && m.caBuy >= (m.avgTax || 0) ? 'California new-buyer rate (Prop 13)' : m.avgTax != null ? `Census average for owners ${here}` : 'rough rate (no local figure)')}
      ${inp(DL_COST[1], d.insFrom ? 'average policy here (U.S. Treasury), brought up to today' : 'rough rule: 0.5% of the price')}
      ${inp(DL_COST[2], 'by the age of homes here (NAHB, American Housing Survey)')}
      ${inp(DL_COST[3], d.vacFrom ? `homes standing empty ${d.vacFrom === 'here' ? here : 'in this county'} (Census), at least 4%` : 'rough rule')}
      ${inp(DL_COST[4], '8% if a company manages it; 0 if you do')}
      ${inp(DL_COST[5], '')}
      </details>
     </div>
     <div data-v="ten"><div class="dl-sec">What you expect</div>
      ${inp(DL_GROW[0], g.from != null ? `prices here since ${g.from}, past inflation taken out, plus 3%` : 'no long price record here, so 3%')}
      ${inp(DL_GROW[1], g.rf ? `HUD rents here since ${g.rf}` : 'no rent record here, so 3%')}
      <p class="dl-sub">Costs go up 3% a year. The price, loan and rent come from “Monthly cash flow”.</p></div>
      ${Object.keys(dlOwn).some(k => !dlHome || (k !== 'price' && k !== 'fix') || (k === 'price' && dlPrice !== dlOwn.price)) ? '<button type="button" class="dl-reset" data-dlreset>↺ Reset to local numbers</button>' : ''}
    </aside>
    <div class="dl-res">
      <section class="dl-hero ${v[0]}" data-v="rent">
        <div class="dl-hero-main"><span class="dl-badge">${v[1]}</span><b class="dl-big">${sm$(r.cf)}<small>/month</small></b><p>${v[2]}</p></div>
        <div class="dl-hero-kpis">
          <div><span>Cash-on-cash</span><b>${pct(r.coc)}</b><small>on ${k$(r.cash)} in</small></div>
          <div><span>Cap rate</span><b>${pct(r.cap)}</b><small>before the loan</small></div>
          <div><span>Break-even rent</span><b>${k$(r.be)}</b><small>a month</small></div>
          <div><span>After 10 years</span><b>${sm$(y10.sale)}</b><small>${pct(cagr)} a year on your cash</small></div>
        </div>
      </section>
      <section class="dl-card dl-live" data-v="rent"><h3>If you live in it</h3><p><b>${k$(r.pi + r.tax + r.ins + r.hoa)}</b> a month: mortgage ${k$(r.pi)}, property tax ${k$(r.tax)}, insurance ${k$(r.ins)}${x.hoa ? `, HOA ${k$(r.hoa)}` : ''}. With ${x.down}% down${x.down < 20 ? ', and mortgage insurance is usually added' : ''}.</p></section>
      <section class="dl-card" data-v="rent"><h3>Where the rent goes</h3>${bar}<table class="dl-tab">
        ${line('Rent', x.rent)}${line(sw('Mortgage') + 'Mortgage (principal and interest)', -r.pi, `${k$(r.loan)} loan, 30 years at ${x.rate}%`)}
        ${line(sw('Property tax') + 'Property tax', -r.tax)}${line(sw('Insurance') + 'Home insurance', -r.ins)}${line(sw('Repairs') + 'Repairs and upkeep', -r.upk)}
        ${line(sw('Vacancy') + 'Vacancy', -r.vac)}${line(sw('Management') + 'Management', -r.mgt)}${x.hoa ? line(sw('HOA') + 'HOA', -r.hoa) : ''}
        <tr class="dl-tot"><td>${r.cf >= 0 ? 'You keep' : 'You’re short'}</td><td>${sm$(r.cf)}</td></tr></table></section>
      <section class="dl-card" data-v="ten"><h3>The next 10 years</h3>
        <p class="dl-sub">${m.basic ? 'No local price or rent trend here, so a steady 3% a year for prices, rents and costs.' : `Home prices +${pct(g.hp * 100)} a year${dlOwn.gp != null ? ' (your number)' : g.from != null ? `. Since ${g.from} they rose ${pct(g.avg * 100)} a year here (FHFA), ${pct(Math.abs(g.real) * 100)} ${g.real >= 0 ? 'more' : 'less'} than inflation. We use that plus 3% inflation${g.hp0 >= 0.06 ? ', at most 6%' : ''}` : ''}. Rents +${pct(g.rg * 100)} a year${dlOwn.gr != null ? ' (your number)' : g.rf ? ` (HUD since ${g.rf}${g.rg0 >= 0.06 ? ', at most 6%' : ''})` : ''}, costs +3%. You can change these.`}</p>
        ${chart}
        <table class="dl-tab dl-10"><thead><tr><th>Year</th><th>Home value</th><th>Your equity</th><th>Cash flow so far</th><th>If you sold</th></tr></thead>
        ${rows.filter(w => [1, 3, 5, 10].includes(w.y)).map(w => `<tr><td>${w.y}</td><td>${k$(w.val)}</td><td>${k$(w.eq)}</td><td>${sm$(w.cum)}</td><td>${sm$(w.sale)}</td></tr>`).join('')}</table>
        <p class="dl-sub">“If you sold”: value minus 6% selling costs and the loan left, plus all cash flow, minus the ${k$(r.cash)} you put in. Past trends, not a forecast.</p>
      </section>
      <p class="dl-sub">For information only, not financial advice. Get real insurance quotes and a local rent estimate before you buy.</p>
    </div>
  </div>`;
  dlTop = { label: c.label, cf: r.cf, rent: x.rent, sale: y10.sale, r, x, g, cp: dlOwn.rent != null ? null : rg.cp || 0, kind: rg.kind, adu: dlOwn.rent == null && rg.adu ? [rg.main, rg.adu] : null }; dlTiles();
}
async function renderDeal(c) {
  if (!c) return;
  dlPlace = c; dlOwn = {}; dlHome = ''; dlEst = null; dlCond = 0; dlFacts = null; document.getElementById('dlTop').hidden = true; if (typeof cpClose === 'function') cpClose();
  const out = document.getElementById('dlOut'); document.getElementById('dlPick').value = c.label;
  out.innerHTML = '<p class="note">Loading…</p>';
  const [a, ca] = await Promise.all([brHist(c), c.zip && c.county ? loadHist(c.county.id) : null, brMeta()]);
  if (dlPlace !== c) return;
  // too few home purchases here for Buy or rent's model: still analyze the deal, with whatever local costs exist
  // and rough defaults for the rest (every figure can be typed over)
  dlModel = brModel(c, a, ca) || dlBasic(c);
  dlRender();
}
function dealStart(fallback) {
  const pick = document.getElementById('dlPick'), out = document.getElementById('dlOut');
  if (!pick) return;
  attachSuggest(pick, { us: false, onPick: fireChange('dlPick'), find: (v, show) => typeof cpSuggest === 'function' && cpSuggest(v, show), stop: () => { if (typeof cpSuggestEnd === 'function') cpSuggestEnd(); } });
  pick.addEventListener('change', () => { if (typeof cpIsHome === 'function' && cpIsHome(pick.value)) return; const s = pick.value.trim(); brFind(s).then(c => { if (c) renderDeal(c); else if (s && pick.value.trim() === s) document.getElementById('cpNote').textContent = 'We couldn’t find that place. Pick one from the list as you type, or use a ZIP code or a full address.'; }); });
  out.addEventListener('click', e => {
    const b = e.target.closest('[data-dlbeds]');
    if (b) { dlBeds = +b.dataset.dlbeds; const h = dlHome && document.querySelector(`#cpForm [data-cpbeds="${dlBeds}"]`); if (h && !h.classList.contains('on')) { h.click(); return; } delete dlOwn.rent; dlRender(); return; }
    const ur = e.target.closest('[data-dlrent]'); if (ur) { e.preventDefault(); delete dlOwn.rent; dlRender(); return; }
    const uc = e.target.closest('[data-dlclose]'); if (uc) { e.preventDefault(); delete dlOwn.close; dlRender(); return; }
    if (e.target.closest('[data-dlreset]')) { dlOwn = {}; if (dlHome && typeof cpReset === 'function') cpReset(); else dlRender(); }
  });
  document.getElementById('dlTop').addEventListener('click', e => { const b = e.target.closest('[data-dlview]'); if (b) dlView(b.dataset.dlview); });
  out.addEventListener('toggle', e => { if (e.target.matches('[data-dlfold]')) dlFold = e.target.open; }, true);
  // the 10-year chart: hover, tap or tab to a year to see its numbers
  const tip = e => {
    const h = e.target.closest && e.target.closest('[data-dly]'), w = out.querySelector('.dl-cw'); if (!w) return;
    const t = w.querySelector('.dl-tip'); w.querySelectorAll('.hot').forEach(n => n.classList.remove('hot'));
    if (!h) { t.hidden = true; return; }
    const i = +h.dataset.dly, q = dlRows[i], row = (l, v, c) => `<span>${c ? `<i class="${c}"></i>` : '<i></i>'}${l}<b>${v}</b></span>`;
    w.querySelectorAll(`[data-y="${i}"]`).forEach(n => n.classList.add('hot'));
    t.innerHTML = `<strong>Year ${q.y}</strong>${row('Your equity', k$(q.eq), 'e')}${row('If you sold', sm$(q.sale), 's')}${row('Home value', k$(q.val))}${row('Loan left', k$(q.bal))}${row('Cash flow so far', sm$(q.cum))}`;
    t.hidden = false;
    const W = w.clientWidth, b = h.getBoundingClientRect(), x = b.left - w.getBoundingClientRect().left + b.width / 2, tw = t.offsetWidth;
    t.style.left = Math.max(0, Math.min(W - tw, x < W / 2 ? x + b.width / 2 + 4 : x - b.width / 2 - tw - 4)) + 'px';
  };
  for (const ev of ['pointerover', 'click', 'focusin']) out.addEventListener(ev, tip);
  out.addEventListener('pointerleave', e => { if (e.pointerType !== 'touch') tip({ target: out }); });
  out.addEventListener('change', e => {
    const i = e.target.closest('[data-dl]'); if (!i) return;
    const v = parseFloat(i.value); if (isFinite(v) && v >= 0) dlOwn[i.dataset.dl] = v; else delete dlOwn[i.dataset.dl];
    dlRender();
  });
  keepTyped(pick, () => renderDeal(fallback));
}
