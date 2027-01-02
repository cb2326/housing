// Open Housing Atlas Premium: the "🏠 Buy or rent" tab.
// Four tools for one place, built only on government data (the owner's rule: Premium never sells Zillow, Realtor.com
// or Freddie Mac numbers):
//  - the typical home's price: the median price of homes bought with a mortgage (CFPB HMDA), moved back and forward
//    in time with FHFA's yearly House Price Index change;
//  - the mortgage rate: the average rate on home-purchase mortgages made here (HMDA, 2018 on); other years, and today,
//    the 10-year Treasury yield (Federal Reserve) plus this place's usual HMDA spread over it;
//  - rent: the average of HUD's Fair Market Rents for 3 and 4 bedrooms (2017 on; else the Census medians), taken back in time
//    with the BLS rent index;
//  - property tax (Census, with California's Prop 13 rule), home insurance (U.S. Treasury + BLS price index), repairs
//    (Census housing survey, NAHB) on the house without the land (FHFA), savings at the Fed funds rate, inflation (BLS)
//    and the money supply (Federal Reserve).
// Uses the page's own data and helpers: C, MET, STA, US, CBYID, ZIPST, META, LIVE, byName, priv, gunz, loadHist,
// loadZipPlace, attachSuggest, fmt, esc.

let MF = null; // the site's nationwide series (meta.json) + the Premium ones
async function brMeta() {
  if (MF) return MF;
  const pub = await fetch('/data/meta.json').then(r => r.json()).catch(() => fetch(LIVE + '/data/meta.json').then(r => r.json())).catch(() => ({}));
  return (MF = Object.assign(pub, await priv('meta.json')));
}
// A place's yearly figures ({key: {year: value}}): the public history file plus its private (Premium) part
const BRH = {};
async function brHist(c) {
  const lvl = c.zip ? 'zip' : c.lvl || 'county', id = String(c.id), key = lvl + ':' + id;
  if (BRH[key]) return BRH[key];
  if (lvl === 'county') return (BRH[key] = await loadHist(id));
  const url = lvl === 'zip' ? `/data/hist/zip/${id.slice(0, 3)}.json.gz` : lvl === 'metro' ? `/data/hist/metro/b${id.slice(0, 3)}.json.gz` : `/data/hist/${lvl}/${id}.json.gz`;
  let a = {};
  try {
    const all = JSON.parse(await gunz(await (await fetch(url)).arrayBuffer()));
    const h = lvl === 'zip' || lvl === 'metro' ? all[id] : all;
    a = Object.assign({}, (h && h.a) || {});
  } catch (e) { }
  const p = await priv(`hist/${lvl}/${lvl === 'us' || lvl === 'state' ? 'all' : id.slice(0, 2)}.json.gz`);
  if (p[id] && p[id].a) for (const [k, s] of Object.entries(p[id].a)) a[k] = Object.assign(a[k] || {}, s);
  return (BRH[key] = a);
}

const pmt30 = (loan, rate) => { const m = rate / 1200; return m ? loan * m / (1 - Math.pow(1 + m, -360)) : loan / 360; };
// Repairs and upkeep (NAHB, from the Census/HUD American Housing Survey 2023, single-family owners): routine upkeep a
// year per $100,000 of property value by the year the home was built, plus major repairs a year per home ($214 for
// homes built after 2010, $665–$1,162 for older ones: the middle, $914), scaled by how the house (not the land)
// compares with the average US house.
const BW_UPKEEP = [[2010, 181, 214], [2000, 388, 914], [1980, 480, 914], [1960, 643, 914], [0, 1001, 914]];
const BW_US_LAND = 0.399, BW_US_HOUSE = 480100 * (1 - 0.399); // average US home and its land share (FHFA, 2022)
function upkeepFor(v, price) {
  const yb = v.year_built, band = BW_UPKEEP.find(([y]) => (yb || 1985) >= y), land = v.land_share;
  const house$ = price * (1 - (land != null ? land : BW_US_LAND));
  return { yb, land, house$, upk: band[1] / (1 - BW_US_LAND) * house$ / 1e5 + band[2] * house$ / BW_US_HOUSE };
}
const k$ = x => '$' + Math.round(Math.abs(x)).toLocaleString('en-US');
const nonEmpty = s => s && Object.keys(s).length ? s : null;

// Everything the four tools need for one place. a: its yearly figures; ca: its county's (a ZIP code borrows what it lacks).
function brModel(c, a, ca) {
  const v = c.v, cv = c.zip && c.county ? c.county.v : {}, M = MF || {}, now = new Date(), nowY = now.getFullYear();
  const notes = [];
  // the typical price: this place's own mortgage records, else (a ZIP code) its county's
  let price0 = v.price_med, PS = a.price_med || {}, priceFrom = 'here';
  if (price0 == null && c.zip && cv.price_med != null) { price0 = cv.price_med; PS = (ca || {}).price_med || {}; priceFrom = 'county'; }
  if (!price0) return null;
  const L = +(META.hmda || Math.max(...Object.keys(PS).map(Number)) || nowY - 1);
  const H = nonEmpty(a.hpi_change) || (ca && nonEmpty(ca.hpi_change)) || {}, hpiFrom = H === a.hpi_change ? 'here' : 'county';
  const hk = Object.keys(H).map(Number).sort((x, y) => x - y), hLast = hk.length ? hk[hk.length - 1] : L;
  const priceAt = y => { // the typical price in year y: year L's price, moved with FHFA's yearly change
    let p = price0;
    if (y < L) { for (let t = L; t > y; t--) { if (H[t] == null) return null; p /= 1 + H[t] / 100; } }
    else for (let t = L + 1; t <= y; t++) if (H[t] != null) p *= 1 + H[t] / 100;
    return p;
  };
  const worthY = Math.max(L, hLast), worth = priceAt(worthY);
  // mortgage rates: HMDA's average here; other years (and today) the 10-year Treasury + the usual spread here
  const T = (M.rates || {}).t10 || {};
  const t10Y = y => { const xs = Object.keys(T).filter(m => m.startsWith(y + '-')).map(m => T[m]).filter(x => x != null); return xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null; };
  const AR = nonEmpty(a.avg_rate) || (c.zip && ca && nonEmpty(ca.avg_rate)) || {};
  const sp = Object.keys(AR).sort().map(y => [y, AR[y] - t10Y(y)]).filter(([, s]) => isFinite(s));
  const usSp = US && US.v.avg_rate != null && t10Y(L) != null ? US.v.avg_rate - t10Y(L) : 1.8;
  const spread = sp.length ? sp.reduce((s, [, x]) => s + x, 0) / sp.length : usSp, spLast = sp.length ? sp[sp.length - 1][1] : spread;
  const rateAt = y => AR[y] != null ? AR[y] : t10Y(y) != null ? t10Y(y) + spread : null;
  const t10now = (M.rates || {}).t10_now, rateNow = t10now != null ? t10now + spLast : rateAt(L);
  // rent for a house-sized home: the average of HUD's Fair Market Rents for 3 and 4 bedrooms (owner's choice; else the
  // Census medians for 3 and 4 bedrooms), taken back in time with the BLS rent index
  const avg34 = (x3, x4) => x3 != null && x4 != null ? (x3 + x4) / 2 : x3 ?? x4 ?? null;
  const F3 = nonEmpty(a.fmr_3br) || (c.zip && ca && nonEmpty(ca.fmr_3br)) || {}, F4 = nonEmpty(a.fmr_4br) || (c.zip && ca && nonEmpty(ca.fmr_4br)) || {};
  const FM = {}; for (const y of new Set([...Object.keys(F3), ...Object.keys(F4)])) { const r = avg34(F3[y], F4[y]); if (r != null) FM[y] = r; }
  const fk = Object.keys(FM).sort();
  const rentNow = avg34(v.fmr_3br, v.fmr_4br) ?? avg34(cv.fmr_3br, cv.fmr_4br) ?? (fk.length ? FM[fk[fk.length - 1]] : null) ?? avg34(v.rent_3br, v.rent_4br) ?? avg34(cv.rent_3br, cv.rent_4br);
  const rentKind = avg34(v.fmr_3br, v.fmr_4br) != null || avg34(cv.fmr_3br, cv.fmr_4br) != null || fk.length ? 'hud' : 'acs';
  const RCo = M.rent_cpi || {}, RC = RCo.years || {};
  const rcAt = y => y >= nowY ? RCo.now || RC[nowY - 1] || RC[nowY - 2] : yearVal(RC, RCo.now, y);
  const rentY = y => { // monthly rent in year y
    if (FM[y] != null) return FM[y];
    const f = fk.length ? (String(y) < fk[0] ? fk[0] : fk[fk.length - 1]) : null, base = f ? FM[f] : rentNow, by = f ? +f : nowY;
    const r1 = rcAt(y), r0 = rcAt(by); return base == null ? null : base * (r1 && r0 ? r1 / r0 : 1);
  };
  // the costs of owning
  const st = c.s ? String(c.s).slice(0, 2) : null, caBuy = v.tax_buy || cv.tax_buy || null;
  const avgTax = v.prop_tax_rate ?? cv.prop_tax_rate ?? null;
  const insHere = v.ins_est ?? cv.ins_est ?? null, landHere = v.land_share ?? cv.land_share;
  const vv = Object.assign({}, v, { year_built: v.year_built ?? cv.year_built, land_share: landHere });
  const L2 = M.long || {}, cpiAt = y => y >= nowY ? L2.cpi_now : yearVal(L2.cpi, L2.cpi_now, y), infl = y => (cpiAt(y) || L2.cpi_now) / L2.cpi_now;
  const FFo = M.fed_funds || {}, FF = FFo.monthly || {}, ffK = Object.keys(FF).sort(), ffNow = FFo.now ?? (ffK.length ? FF[ffK[ffK.length - 1]] : 4);
  return { c, v, vv, st, nowY, now, price0, priceFrom, L, H, hpiFrom, hk, priceAt, worthY, worth, t10Y, AR, spread, spLast, rateAt, rateNow, t10now,
    FM, fk, rentNow, rentKind, rentY, RC, rcAt, RI: c.lvl === 'us' ? null : nonEmpty(a.rent_idx) || (c.zip && ca && nonEmpty(ca.rent_idx)) || null,
    riFrom: nonEmpty(a.rent_idx) ? 'here' : 'county', caBuy, avgTax, insHere, IXo: M.ins_index || {}, cpiAt, infl, FF, ffNow, A: M.assets || {}, STK: M.stocks, L2 };
}
// A yearly record's value in a year. Every January the year that just ended has no figure yet (stocks: not until March):
// use the newest reading, never drop the whole row
const yearVal = (S, now, y) => { const v = S && S[y]; if (v) return v; const k = Object.keys(S || {}).map(Number); return k.length && y > Math.max(...k) ? now : null; };
const placeWord = m => m.c.lvl === 'us' ? 'across the US' : 'here';

// How far next year's FHFA price change landed from last year's, in 8 years out of 10 (10th to 90th percentile),
// every year 1978-2025 (drafts/forecast_backtest.py, owner-approved 2026-12-08: "last year + range" instead of a
// forecast, which didn't beat it). ZIP codes: FHFA's ZIP index, 19,023 ZIPs, 618,795 ZIP-years.
const BR_RANGE = { us: [-5.8, 4.0], state: [-5.5, 4.6], metro: [-5.9, 5.5], county: [-7.6, 7.5], zip: [-10.2, 9.8] };

// ---------- 1. Buy now or wait a year? ----------
// One home, from its address: the Deal analyzer (property.js) looks it up, and its value, likely rent and last sale are used here
// in place of the typical home's. {c, addr, price, src, rent, beds, sold: {y, p}}; null: the typical home
let brHome = null, brSeek = 0;
const brHomeIn = m => brHome && brHome.c === m.c && brHome.price ? brHome : null;
function brUseHome() { // the home open in the Deal analyzer
  const c = Object.getPrototypeOf(cpPlace), own = dlOwn.price != null && dlOwn.price !== dlPrice, price = own ? dlOwn.price : dlPrice || null, est = dlEst && price === dlEst.mid;
  brHome = { c, addr: cpPlace.addr || c.label, price, rent: price && dlTop ? dlTop.rent : null, fit: !!dlTop && dlTop.kind === 'home',  beds: dlBeds, sold: cpSale, demo: cpPlace.demo,
    src: est ? `our ${cpToday()} estimate from the Deal analyzer${dlEst.rough ? ', a rough one' : ''}${cpEl('cpCond').hidden ? '' : `, for a home ${{ avg: 'in average condition', fix: 'that needs work', new: 'that was remodeled' }[cpRead().cond]}`}` : 'the price in the Deal analyzer' };
  brOwn = { c }; brEOwn = { c }; brYear = brHome.sold && new Date().getFullYear() - brHome.sold.y >= 3 ? brHome.sold.y : 2015; // (a sale a few months ago says little about owning)
  return renderBR(c);
}
async function brFromAddress(v) {
  const mine = ++brSeek, out = document.getElementById('brOut'), note = document.getElementById('brNote'); note.textContent = '';
  brPlace = null; out.innerHTML = cpLoading(...CP_WAIT);
  document.getElementById('dlPick').value = v; await cpTake(); if (mine !== brSeek) return;
  if (cpPlace && !cpTok.load) { await brUseHome(); return; }
  note.textContent = cpZip ? 'We don’t have that ZIP code. Check the address.' : 'We couldn’t place that address. Add its ZIP code at the end.';
  out.innerHTML = '<p class="note">Type an address with its ZIP code, or pick a place above.</p>';
}
let brDrop = 0.5 /* how far rates fall in a year (negative: they rise) */, brOwn = {}; // the member's own numbers, for one place
function brBuyWait(m) {
  if (brOwn.c !== m.c) brOwn = { c: m.c };
  const here = placeWord(m), hm = brHomeIn(m), priceAuto = hm ? hm.price : m.priceAt(m.nowY) || m.price0;
  const price = brOwn.price || priceAuto, rent = brOwn.rent || (hm && hm.rent) || m.rentNow, rate = brOwn.rate || m.rateNow;
  const dp = Math.min(100, brOwn.down ?? 20) / 100;
  if (!price || !rent || !rate) return '';
  // next year's price change: our forecast for ZIP codes and counties (where it beat "last year repeats" in the
  // back-test), else last year's FHFA change repeating
  const ownFc = (m.c.zip || (m.c.lvl || 'county') === 'county') && m.v.hpi_fc != null && m.v.hpi_fc_lo != null && m.v.hpi_fc_hi != null;
  const lastFc = m.H[m.hk[m.hk.length - 1]] ?? 0, fcY = m.hk[m.hk.length - 1];
  const fc = ownFc ? m.v.hpi_fc : lastFc;
  const trpAuto = Math.max(m.avgTax || 0, m.caBuy || 0) || 1.1, trp = brOwn.tax ?? trpAuto;
  const taxSrc = brOwn.tax != null ? 'your number'
    : m.caBuy && m.caBuy >= (m.avgTax || 0) ? `${m.st} new-buyer rate: about 1% of the price plus local bonds (Prop 13)${m.avgTax ? `; owners who bought years ago average ${m.avgTax.toFixed(2)}%` : ''}`
    : m.avgTax != null ? `average of all owners ${here} (Census)` : 'rough rate (no local figure)';
  const ix = m.IXo, mo = ix.date ? new Date(ix.date + '-15').toLocaleString('en-US', { month: 'short', year: 'numeric' }) : '';
  const ins = brOwn.ins ?? m.insHere ?? price * 0.005;
  const insSrc = brOwn.ins != null ? 'your quote' : m.insHere != null ? `average policy ${here} (U.S. Treasury, 2022), brought up to ${mo || 'today'} with the BLS home-insurance price index` : 'rough rule: 0.5% of the price (no local figure)';
  const { yb, land, house$, upk: upkAuto } = upkeepFor(m.vv, price), upkeep = brOwn.upk ?? upkAuto;
  const upkSrc = brOwn.upk != null ? 'your number' : `what owners spend on ${yb ? `homes built around ${yb}` : 'homes of typical age'} (routine upkeep plus roof, heating and other big repairs; Census housing survey), on the house's ${k$(house$)} share of the price (the land is ${Math.round((land ?? BW_US_LAND) * 100)}%${land != null ? '' : ', the US average'}, FHFA)`;
  const SAVE = brOwn.save ?? m.ffNow;
  const down = price * dp, loan = price - down, pi = pmt30(loan, rate);
  let bal = loan, intr = 0; for (let i = 0; i < 12; i++) { const it = bal * rate / 1200; intr += it; bal -= pi - it; }
  const tax = price * trp / 100, lost = down * SAVE / 100, buy = intr + tax + ins + upkeep + lost;
  const rise = price * fc / 100, wait = rent * 12 + rise;
  const newRate = Math.max(0.5, rate - brDrop), pi2 = pmt30((price + rise) * (1 - dp), newRate), dm = pi2 - pi;
  const gap = buy - wait, cheaper = gap > 0 ? 'Renting for a year, then buying' : 'Buying now';
  // the honest range: how far next year's change has landed from last year's, 8 years out of 10 since 1978
  const rg = BR_RANGE[m.c.zip ? 'zip' : m.c.lvl || 'county'] || BR_RANGE.county;
  const fLo = ownFc ? m.v.hpi_fc_lo : fc + rg[0], fHi = ownFc ? m.v.hpi_fc_hi : fc + rg[1], gLo = buy - (rent * 12 + price * fLo / 100), gHi = buy - (rent * 12 + price * fHi / 100);
  const pc = x => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(1)}%`;
  const flip = (gLo > 0) !== (gHi > 0);
  const fcYear = fcY + 1, fcOld = fcYear < m.nowY, span = `${cpToday()} to ${cpToday().replace(/\d+/, y => +y + 1)}`, bt = m.c.zip ? ['5.4', '6.3'] : ['4.1', '4.8'];
  const tail = `For this home that means somewhere between <b>${pc(fLo)}</b> (${k$(Math.abs(price * fLo / 100))} ${fLo >= 0 ? 'more' : 'less'}) and <b>${pc(fHi)}</b> (${k$(Math.abs(price * fHi / 100))} ${fHi >= 0 ? 'more' : 'less'}). ${flip ? `<b>That’s enough to change the answer:</b> if prices end up near the low end, waiting wins; near the high end, buying now wins.` : `Even at either end of that range, <b>${cheaper.toLowerCase()}</b> still comes out cheaper.`}`;
  const rangeNote = ownFc
    ? `<p class="bw-range"><b>Our forecast for ${fcYear}: ${pc(fc)}</b>, likely between ${pc(fLo)} and ${pc(fHi)} (8 years out of 10). It starts from last year’s FHFA change and adjusts it with what usually happened next in places like this, using only government data.${fcOld ? ` <b>It’s the newest we have:</b> our ${m.nowY} forecast needs FHFA’s ${m.nowY - 1} prices, which aren’t out yet.` : ''} Tested on every year since 1978 without seeing the future: it missed by ${bt[0]} points on average, against ${bt[1]} for assuming last year repeats. ${tail}</p>`
    : `<p class="bw-range"><b>No one knows next year’s prices.</b> Since 1978, ${m.c.lvl === 'us' ? 'the US’s' : m.c.zip ? 'a ZIP code’s' : `a ${m.c.lvl || 'county'}’s`} price change landed between ${Math.abs(rg[0]).toFixed(1)} points lower and ${rg[1].toFixed(1)} points higher than the year before, in 8 years out of 10 (FHFA). ${tail}${m.c.zip || (m.c.lvl || 'county') === 'county' ? '' : ` (For whole metro areas, states and the US, last year’s change has been a better guide than any forecast we tested.)`}</p>`;
  const line = (l, x, neg, src) => `<div class="bw-l"><span>${l}${src ? `<i class="bw-src">${src}</i>` : ''}</span><b>${neg ? '−' : ''}${k$(x)}</b></div>`;
  const inp = (key, label, val, unit, step) => `<label>${label}<span>${unit === '$' ? '$' : ''}<input type="number" min="0" step="${step}" data-bwin="${key}" value="${unit === '$' ? Math.round(val) : +val.toFixed(2)}" inputmode="decimal">${unit === '%' ? '%' : ''}</span></label>`;
  const own = ['price', 'down', 'rate', 'rent', 'ins', 'tax', 'upk', 'save'].some(x => brOwn[x] != null);
  const drop = d => `<button type="button" class="lk-opt ${brDrop === d ? 'on' : ''}" data-bw="${d}" aria-pressed="${brDrop === d}">${d > 0 ? 'Fall ' + d + ' pt' : d < 0 ? 'Rise ' + -d + ' pt' : 'Stay the same'}</button>`;
  const priceSrc = brOwn.price ? 'your number' : hm ? hm.src : `${m.priceFrom === 'county' ? 'the county’s' : 'the'} median price of homes bought with a mortgage in ${m.L} (HMDA)${m.nowY > m.L && m.hk.some(y => y > m.L) ? ', moved up to date with FHFA’s price index' : ''}`;
  const rentSrc = brOwn.rent ? 'your number' : hm && hm.rent ? `the likely rent for a ${hm.beds ? `${hm.beds >= 5 ? '5+' : hm.beds}-bedroom home` : 'studio'} here, from the Deal analyzer (without utilities)` : m.rentKind === 'hud' ? `the average of HUD’s ${META.hud ? META.hud + ' ' : ''}Fair Market Rents for 3 and 4 bedrooms here` : 'the average of the Census median rents for 3 and 4 bedrooms here';
  brSum.bw = Math.abs(gap) < price * 0.002 ? 'Buying now and waiting a year cost <b>about the same</b>.' : `<b>${cheaper}</b> costs about <b>${k$(gap)} less</b> over the next 12 months.`;
  const rateSrc = brOwn.rate ? `your rate` : `today's 10-year Treasury (${m.t10now != null ? m.t10now.toFixed(2) + '%' : '—'}, Federal Reserve) + ${m.spLast.toFixed(2)} points, the gap ${here} in the latest mortgage records (HMDA)`;
  return `<h2 class="snap-h">Buy now or wait a year?</h2>
    <div class="like-box bw">
      <p class="bw-q">For ${hm ? 'this home' : brOwn.price ? 'your home' : `the typical home ${here}`}, <b>${k$(price)}</b>, with ${+(dp * 100).toFixed(1)}% down, from ${span}:<i class="bw-src">Price: ${priceSrc}.</i></p>
      <p class="bw-verdict">${Math.abs(gap) < price * 0.002 ? 'Over the next 12 months, <b>buying now and waiting cost about the same.</b>'
        : `<b>${cheaper} costs about ${k$(gap)} less</b> over the next 12 months.`}</p>
      <div class="bw-cols">
        <div class="${gap <= 0 ? 'win' : ''}"><h5>Buy now</h5><small>Money you'd spend in the first year and not get back:</small>
          ${line('Mortgage interest', intr, false, `first 12 payments at ${rate.toFixed(2)}%: ${rateSrc}`)}
          ${line(`Property tax (${trp.toFixed(2)}%)`, tax, false, taxSrc)}${line('Home insurance', ins, false, insSrc)}${line('Repairs and upkeep', upkeep, false, upkSrc)}
          ${line(`What your ${k$(down)} down payment could earn in savings (${(+SAVE).toFixed(2)}%)`, lost, false, brOwn.save != null ? 'your rate' : 'the Fed funds rate (Federal Reserve)')}
          <div class="bw-l tot"><span>Total</span><b>${k$(buy)}</b></div></div>
        <div class="${gap > 0 ? 'win' : ''}"><h5>Rent for a year, then buy</h5><small>What waiting costs you:</small>
          ${line(`Rent: ${k$(rent)} a month × 12`, rent * 12, false, rentSrc)}
          ${(() => { const why = ownFc ? `our forecast for ${fcYear}${fcOld ? ', the newest we have' : ''}` : `if ${fcY}’s change repeats: FHFA`;
            return rise >= 0 ? line(`The home costs more by then (${fc >= 0 ? '+' : ''}${fc.toFixed(1)}%, ${why})`, rise) : line(`The home costs less by then (${fc.toFixed(1)}%, ${why})`, -rise, true); })()}
          <div class="bw-l tot"><span>Total</span><b>${rise < 0 && -rise > rent * 12 ? '−' : ''}${k$(wait)}</b></div></div>
      </div>
      ${rangeNote}
      <div class="br-fold br-show"><h3 class="br-show-h">What if mortgage rates change before you buy?</h3>
      <div class="bw-rate"><div class="lk-opts">${drop(1)}${drop(0.5)}${drop(0)}${drop(-0.5)}${drop(-1)}</div></div>
      <p class="bw-pay">Buying now at ${rate.toFixed(2)}%, the monthly loan payment is <b>${k$(pi)}</b>. Buying in a year at ${newRate.toFixed(2)}%, on the ${rise >= 0 ? 'higher' : 'lower'} price, it would be <b>${k$(pi2)}</b>:
        <em class="${dm <= 0 ? 'up' : 'dn'}">${k$(dm)} ${dm <= 0 ? 'less' : 'more'} every month</em>${Math.abs(dm) >= 1 ? `, about ${k$(dm * 360)} over the 30-year loan` : ''}. (That isn't in the 12-month totals above.)</p></div>
      <details class="bw-own" ${own || (brHome && brHome.c === m.c && !hm) ? 'open' : ''}><summary>Use your own numbers${own ? ' (in use)' : ''}</summary>
        <div class="bw-in">${inp('price', 'Home price', price, '$', 5000)}${inp('down', 'Down payment', dp * 100, '%', 1)}${inp('rate', 'Mortgage rate', rate, '%', 0.125)}${inp('rent', 'Rent for a home like it, a month', rent, '$', 50)}${inp('ins', 'Insurance quote, a year', ins, '$', 50)}${inp('tax', 'Property tax rate', trp, '%', 0.05)}${inp('upk', 'Repairs and upkeep, a year', upkeep, '$', 100)}${inp('save', 'Savings rate', +SAVE, '%', 0.25)}</div>
        ${own ? '<button type="button" class="lk-opt" data-bwreset>Back to our numbers</button>' : '<small>Change any number and press Enter. It stays on this page only.</small>'}
      </details>
      <p class="oc-note">Not counted: buying and selling costs (you'd pay them either way), tax deductions, ${hm ? 'HOA dues, ' : ''}and price changes outside the range above. In the first year an owner also pays off about ${k$(loan - bal)} of the loan: that's savings, not a cost. Rough numbers, not advice.</p>
    </div>`;
}

// ---------- 1b. Buy, or rent and invest the difference: the next N years, at long-run averages ----------
// Today's home, price, rate and rent (or the member's own numbers from "Buy now or wait"), carried forward N years with
// each input's average yearly growth over the same past window (this place's FHFA history, from its first year): home
// prices (FHFA), rent (HUD's Fair Market Rent history for the place; the US: BLS rent index), all over the same years, insurance and upkeep (inflation, BLS), and the renter's investment: US stocks
// (Federal Reserve, no dividends), gold (World Bank) or savings (the average Fed funds rate). Averages, not a forecast.
let brHz = 10;
// After selling: the home's selling costs and federal tax on gains (2026 rules, the gain sold in one year, other income
// not counted). single | couple | off (before taxes and selling costs)
let brNet = 'single';
const BR_SELL = 0.06; // selling a home usually takes 5–6% of the price (agents, transfer tax, closing)
const BR_TAX = { single: { excl: 250000, top: 545500, niit: 200000 }, couple: { excl: 500000, top: 613700, niit: 250000 } };
function brGainTax(gain, kind, who) { // federal tax on a gain: long-term capital gains (stocks, the home), collectibles (gold), income (savings interest)
  if (!(gain > 0)) return 0;
  const T = BR_TAX[who];
  const base = kind === 'gold' ? gain * 0.28 : kind === 'save' ? gain * 0.22 : gain * 0.15 + Math.max(0, gain - T.top) * 0.05;
  return base + Math.max(0, gain - T.niit) * 0.038; // + the 3.8% net investment income tax above $200,000 ($250,000 a couple)
}
function brAhead(m) {
  const hm = brHomeIn(m), priceAuto = hm ? hm.price : m.priceAt(m.nowY) || m.price0;
  const price = brOwn.price || priceAuto, rent0 = brOwn.rent || (hm && hm.rent) || m.rentNow, rate = brOwn.rate || m.rateNow;
  if (!price || !rent0 || !rate) return '';
  const dp = Math.min(100, brOwn.down ?? 20) / 100, down = price * dp, loan = price - down, pay = pmt30(loan, rate);
  // rent: HUD's Fair Market Rent history for this place (a ZIP code: its county's; a metro or state: its counties',
  // weighted by population); the US: BLS's rent index
  const rentS = m.RI || m.RC;
  // the window: the years this place has both home prices (FHFA) and rents, so every input is averaged over the same years
  const rk = Object.keys(rentS).map(Number).filter(y => rentS[y]).sort((a, b) => a - b);
  const hy = m.hk.filter(y => m.H[y] != null);
  if (!rk.length || !hy.length) return '';
  const y0 = rk.find(y => y >= Math.max(hy[0] - 1, 1975)), y1 = [...rk].reverse().find(y => y <= hy[hy.length - 1]);
  if (y0 == null || y1 == null || y1 - y0 < 15) return '';
  const yrs = hy.filter(y => y > y0 && y <= y1);
  const gHome = Math.exp(yrs.reduce((s, y) => s + Math.log(1 + m.H[y] / 100), 0) / yrs.length) - 1;
  const lvl = (S, a, b) => S && S[a] && S[b] ? Math.pow(S[b] / S[a], 1 / (b - a)) - 1 : null;
  const firstIn = (S, from) => { for (let y = from; y <= y1; y++) if (S && S[y]) return y; return null; };
  const gRent = lvl(rentS, y0, y1);
  const rentWhere = m.RI ? `HUD Fair Market Rents ${m.riFrom === 'county' ? 'for its county' : m.c.lvl === 'metro' || m.c.lvl === 'state' ? 'for its counties, weighted by population' : 'here'}` : 'BLS rent index, US';
  const cpi = m.L2.cpi || {}, cY = firstIn(cpi, y0), gCpi = cY ? lvl(cpi, cY, y1) : 0.03;
  const SK = m.STK, A2 = m.A;
  const ffAvg = (() => { const xs = Object.entries(m.FF).filter(([k]) => +k.slice(0, 4) > y0 && +k.slice(0, 4) <= y1).map(([, x]) => x); return xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length / 100 : null; })();
  const sY = SK && SK.y ? firstIn(SK.y, y0) : null, gY = A2.gold ? firstIn(A2.gold, y0) : null;
  const G = { stocks: sY ? lvl(SK.y, sY, y1) : null, gold: gY ? lvl(A2.gold, gY, y1) : null, save: ffAvg };
  const opts = [['save', 'Savings (Fed’s rate)'], ['stocks', 'US stock market (Federal Reserve)'], ['gold', 'Gold (World Bank)']].filter(([k]) => G[k] != null);
  if (!opts.length || gRent == null) return '';
  const kind = opts.some(([k]) => k === brInv) ? brInv : opts[0][0], gInv = G[kind];
  // costs of owning today
  const trpAuto = Math.max(m.avgTax || 0, m.caBuy || 0) || 1.1, trp = brOwn.tax ?? trpAuto, prop13 = m.caBuy && brOwn.tax == null && m.caBuy >= (m.avgTax || 0);
  const ins0 = brOwn.ins ?? m.insHere ?? price * 0.005, upk0 = brOwn.upk ?? upkeepFor(m.vv, price).upk;
  const N = brHz * 12, mg = x => Math.pow(1 + x, 1 / 12);
  const mh = mg(gHome), mi = mg(gInv);
  let value = price, bal = loan, rentInv = down, ownInv = 0, rentIn = down, ownIn = 0, rentPaid = 0, ownPaid = 0, lastOwn = 0, lastRent = 0;
  for (let i = 1; i <= N; i++) {
    const yr = Math.floor((i - 1) / 12), f = Math.pow(1 + gCpi, yr);
    value *= mh; rentInv *= mi; ownInv *= mi;
    let p = 0; if (bal > 0) { const it = bal * rate / 1200; p = Math.min(pay, bal + it); bal = Math.max(0, bal - (p - it)); }
    const tax = (prop13 ? price * m.caBuy / 100 * Math.pow(1.02, yr) : value * trp / 100) / 12;
    const own = p + tax + ins0 * f / 12 + upk0 * f / 12, rent = rent0 * Math.pow(1 + gRent, yr);
    ownPaid += own; rentPaid += rent; lastOwn = own; lastRent = rent;
    if (own > rent) { rentInv += own - rent; rentIn += own - rent; } else { ownInv += rent - own; ownIn += rent - own; }
  }
  // after selling: the owner pays selling costs and tax on the home's gain above the exclusion; both pay tax on
  // what their investments earned
  const net = brNet !== 'off', who = net ? brNet : 'single';
  const sell = net ? value * BR_SELL : 0, homeGain = value - sell - price, excl = BR_TAX[who].excl;
  const homeTax = net ? brGainTax(homeGain - excl, 'stocks', who) : 0;
  const ownInvTax = net ? brGainTax(ownInv - ownIn, kind, who) : 0, rentTax = net ? brGainTax(rentInv - rentIn, kind, who) : 0;
  const equity = value - bal, owner = equity + ownInv - sell - homeTax - ownInvTax, renter = rentInv - rentTax, diff = owner - renter;
  const big = Math.max(owner, renter, 1), bw = x => (Math.max(x, 0) / big * 100).toFixed(1);
  brSum.ahead = Math.abs(diff) < big * 0.02 ? `Over ${brHz} years, buying and renting (investing the difference) come out <b>about even</b>.`
    : `Over ${brHz} years, <b>${diff >= 0 ? 'buying' : 'renting and investing'}</b> comes out about <b>${k$(diff)} ahead</b>${net ? ', after selling and taxes' : ''}.`;
  const nb = (k, l) => `<button type="button" class="lk-opt ${k === brNet ? 'on' : ''}" data-brnet="${k}" aria-pressed="${k === brNet}">${k === brNet ? '✓ ' : ''}${l}</button>`;
  const pc = x => `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(1)}%`;
  const hz = h => `<button type="button" class="lk-opt ${h === brHz ? 'on' : ''}" data-brhz="${h}" aria-pressed="${h === brHz}">${h} years</button>`;
  const ab = ([k, l]) => `<button type="button" class="lk-opt ${k === kind ? 'on' : ''}" data-brinv="${k}" aria-pressed="${k === kind}">${k === kind ? '✓ ' : ''}${l}</button>`;
  const own = ['price', 'down', 'rate', 'rent', 'ins', 'tax', 'upk'].some(x => brOwn[x] != null);
  return `<h2 class="snap-h">Buy, or rent and invest the difference?</h2>
    <div class="like-box ahead">
      <p class="bw-q">Buy this home for <b>${k$(price)}</b> (${+(dp * 100).toFixed(1)}% down, ${rate.toFixed(2)}%), or rent one like it for <b>${k$(rent0)}</b> a month and invest the ${k$(down)} down payment, plus the difference every month owning costs more.<i class="bw-src">${own ? 'Using your own numbers from “Buy now or wait”. ' : ''}<button type="button" class="linkish" data-brtab="bw">Change the price, rate or rent</button> (in “Buy now or wait”, under “Use your own numbers”).</i></p>
      <div class="lk-opts"><b style="font-size:12.5px;margin-right:4px">For how long?</b>${[5, 10, 15, 20, 30].map(hz).join('')}</div>
      <div class="lk-opts"><b style="font-size:12.5px;margin-right:4px">The renter invests in</b>${opts.map(ab).join('')}</div>
      <div class="lk-opts"><b style="font-size:12.5px;margin-right:4px">At the end</b>${nb('single', 'After selling and taxes: single')}${nb('couple', 'After selling and taxes: couple')}${nb('off', 'Before selling and taxes')}</div>
      <div class="vr-row ${diff >= 0 ? 'win' : ''}"><div class="vr-top"><span>The owner after ${brHz} years (${m.nowY + brHz})</span><b>${k$(owner)}</b></div><div class="vr-bar"><i style="width:${bw(owner)}%"></i></div>
        <p class="vr-eq">home worth <b>${k$(value)}</b>${bal > 0 ? ` − <b>${k$(bal)}</b> still owed` : ', loan paid off'}${ownInv > 1 ? ` + <b>${k$(ownInv)}</b> from investing ${k$(ownIn)} in months rent cost more` : ''}${net ? ` − <b>${k$(sell)}</b> to sell (6%)${homeTax > 0 ? ` − <b>${k$(homeTax)}</b> tax on the home’s gain above ${k$(excl)}` : `, no tax on the home’s gain (under ${k$(excl)})`}${ownInvTax > 0 ? ` − <b>${k$(ownInvTax)}</b> tax on the investments’ gain` : ''}` : ''}</p></div>
      <div class="vr-row ${diff < 0 ? 'win' : ''}"><div class="vr-top"><span>The renter after ${brHz} years (${m.nowY + brHz})</span><b>${k$(renter)}</b></div><div class="vr-bar"><i style="width:${bw(renter)}%"></i></div>
        <p class="vr-eq"><b>${k$(rentIn)}</b> invested (down payment + monthly savings) grew to <b>${k$(rentInv)}</b>${net && rentTax > 0 ? ` − <b>${k$(rentTax)}</b> tax on the gain` : ''}</p></div>
      <p class="vr-eq">Both go up every year. By year ${brHz}, rent is about <b>${k$(lastRent)}</b> a month (up from ${k$(rent0)}, ${pc(gRent)} a year), and owning costs about <b>${k$(lastOwn)}</b> a month (mortgage, tax, insurance, upkeep). The home’s value grows ${pc(gHome)} a year.</p>
      <p class="vr-verdict">${Math.abs(diff) < big * 0.02 ? 'They come out about even.' : `<b>At long-run averages, ${diff >= 0 ? 'buying' : 'renting and investing'} comes out about ${k$(diff)} ahead after ${brHz} years.</b>`}</p>
      <div class="br-fold br-show br-avg"><h3 class="br-show-h">The averages used (${y0 + 1}–${y1})</h3>
        <p>Every input grows at its own average over the same years, ${y0 + 1} to ${y1}:</p>
        <p>Home prices ${m.hpiFrom === 'county' ? 'in the county' : 'here'}: <b>${pc(gHome)}</b> a year (FHFA) · Rent: <b>${pc(gRent)}</b> a year (${rentWhere}) · Insurance and upkeep: with inflation, <b>${pc(gCpi)}</b> a year (BLS) · ${kind === 'stocks' ? `US stocks: <b>${pc(gInv)}</b> a year (Federal Reserve: the growth in the value of all US stocks, a stand-in for a stock fund)` : kind === 'gold' ? `Gold: <b>${pc(gInv)}</b> a year (World Bank)` : `Savings: <b>${(gInv * 100).toFixed(1)}%</b> a year, the average Fed funds rate`} · Property tax: ${prop13 ? `${m.caBuy}% of the price, up 2% a year at most (Prop 13)` : `${trp.toFixed(2)}% of the home’s value`}.</p>
        <p>Over ${brHz} years the owner pays about ${k$(ownPaid)} (mortgage, tax, insurance, upkeep) and the renter about ${k$(rentPaid)} in rent.</p>
        ${net ? `<p>At the end, both sell everything. The owner pays ${BR_SELL * 100}% to sell the home; up to ${k$(excl)} of the home’s gain is tax-free for ${who === 'couple' ? 'a married couple' : 'a single owner'} who lived in it 2 of the last 5 years. Gains are taxed at the federal ${kind === 'gold' ? 'rate for collectibles like gold (28%)' : kind === 'save' ? 'income tax rate (22% assumed; savings interest is really taxed every year)' : 'long-term capital gains rates (15%, 20% on the part above ' + k$(BR_TAX[who].top) + ')'} plus 3.8% on the part above ${k$(BR_TAX[who].niit)}, as if sold in one year with no other income (2026 rules). State taxes on gains aren’t counted.</p>` : ''}</div>
      <p class="oc-note">Averages, not a forecast: real years swing a lot (see the range in “Buy now or wait a year?”). ${gHome > gRent + 0.005 ? 'Home prices here grew faster than rents in the past, partly because mortgage rates fell from about 18% to 3%; that can’t repeat the same way, so the long run may favor the owner too much. ' : ''}${kind === 'stocks' ? 'The stock figure counts no dividends (it does grow when companies issue new shares), so it’s only a rough stand-in for a stock fund. ' : ''}Not counted: closing costs when buying, ${hm ? 'HOA dues, ' : ''}${net ? '' : 'selling costs and taxes on gains (choose “After selling and taxes”), '}state taxes, mortgage tax deductions, and the discipline it takes to invest every month. Rough numbers, not advice.</p>
    </div>`;
}

// ---------- 2. What did owning here really earn? + 3. Was it worth it vs renting? ----------
let brYear = 2015, brAll = false; // brAll: count the interest paid as the owner's money too
let brInv = 'stocks'; // where the renter invests the difference: save | stocks | gold
let brEOwn = {}; // the member's own numbers for "What did owning earn" (price paid, down payment %, rate, today's rent), one place
function brEarn(m) {
  const { nowY, now } = m;
  if (brEOwn.c !== m.c) brEOwn = { c: m.c };
  const years = []; for (let y = 1975; y < nowY; y++) if (m.priceAt(y) && (m.rateAt(y) || brEOwn.rate)) years.push(String(y));
  if (years.length < 3) return '';
  const y = years.includes(String(brYear)) ? String(brYear) : years.includes('2015') ? '2015' : years[0];
  // your own price: the home's value since then moves with FHFA's index from what you paid
  // one home: its price today taken back with FHFA's index; from the year it really sold, its real price then, moving evenly to today's
  const hm = brEOwn.price ? null : brHomeIn(m), real = hm && hm.sold && hm.sold.y === +y ? hm.sold.p : null, rentOwn = brEOwn.rent || (brHomeIn(m) || {}).rent;
  const pAuto = m.priceAt(+y), sc1 = brEOwn.price ? brEOwn.price / pAuto : hm ? hm.price / m.worth : 1, sc = real ? real / pAuto : sc1;
  const pAt = yy => (m.priceAt(yy) || 0) * sc * Math.pow(sc1 / sc, Math.min(1, (yy - y) / Math.max(1, m.worthY - y)));
  const dp = Math.min(100, brEOwn.down ?? 20) / 100;
  const price = pAuto * sc, worth = m.worth * sc1, rate = brEOwn.rate || m.rateAt(+y), down = price * dp, loan = price - down, pay = pmt30(loan, rate);
  // your own rent (today's, a month): earlier years follow the same path as the government rents, else the BLS rent index
  const rentAt = yy => { const r = m.rentY(yy); if (!rentOwn) return r;
    if (r != null && m.rentNow) return r * rentOwn / m.rentNow;
    const a = m.rcAt(yy), b = m.rcAt(nowY); return rentOwn * (a && b ? a / b : 1); };
  const n = Math.min(360, Math.max(0, (nowY - +y) * 12 + now.getMonth() - 6)); // months of payments, from July of that year
  const ymOf = i => { const t = +y * 12 + 6 + i; return `${Math.floor(t / 12)}-${String(t % 12 + 1).padStart(2, '0')}`; };
  const yearOf = i => +ymOf(i).slice(0, 4);
  const gf = new Array(n + 1); gf[n] = 1; // savings at that month's Fed funds rate: gf[i] = growth from month i to now
  for (let j = n; j >= 1; j--) gf[j - 1] = gf[j] * (1 + (m.FF[ymOf(j)] ?? m.ffNow) / 1200);
  const insNow = m.insHere ?? worth * 0.005, IX = m.IXo.years || {};
  const insAt = yy => IX[yy] && m.IXo.now ? insNow * IX[yy] / m.IXo.now : insNow * m.infl(yy);
  const upkNow = upkeepFor(m.vv, worth).upk, avgTax = m.avgTax ?? 1.1;
  const flows = [[0, down]], flowsAll = [[0, down]];
  let bal = loan, intr = 0, taxT = 0, insT = 0, upkT = 0, rentT = 0, rentEst = 0;
  const f0 = m.fk[0];
  const monthly = []; // [month index, what owning cost that month, the rent that month] for "rent and invest the difference"
  for (let i = 0; i < n; i++) {
    const it = bal * rate / 1200; intr += it; bal -= pay - it; flows.push([i + 1, pay - it]); flowsAll.push([i + 1, pay]);
    const ym = ymOf(i + 1), yy = +ym.slice(0, 4);
    const tx = (m.caBuy ? price * m.caBuy / 100 * Math.pow(1.02, Math.floor(i / 12)) : (pAt(yy) || worth) * avgTax / 100) / 12; // (California: Prop 13, +2% a year at most)
    const ins = insAt(yy) / 12, upk = upkNow * m.infl(yy) / 12;
    taxT += tx; insT += ins; upkT += upk;
    const rn = rentAt(yy); if (rn != null) { rentT += rn; if (!rentOwn && (!f0 || String(yy) < f0)) rentEst += rn; }
    monthly.push([i + 1, pay + tx + ins + upk, rn]);
  }
  bal = Math.max(0, bal);
  const paid = pay * n, princ = loan - bal, equity = worth - bal, mine = down + princ;
  const putIn = brAll ? down + paid : mine, F = brAll ? flowsAll : flows, gain = equity - putIn, ownAll = down + paid + taxT + insT + upkT;
  // the same money, on the same dates, kept pace with government yardsticks instead
  const grow = (at, nowV) => { let t = 0; for (const [i, x] of F) { const a = at(yearOf(i)); if (!a) return null; t += x * nowV / a; } return t; };
  const A = m.A, rows = [['Your equity in the home', equity, 'home']];
  const add = (label, x) => { if (x) rows.push([label, x, '']); };
  add('Money supply (Federal Reserve)', A.m2 && A.m2_now && grow(yy => yy >= nowY ? A.m2_now : yearVal(A.m2, A.m2_now, yy), A.m2_now));
  add('In gold (World Bank)', A.gold && A.gold_now && grow(yy => yy >= nowY ? A.gold_now : yearVal(A.gold, A.gold_now, yy), A.gold_now));
  const SK = m.STK;
  add('In the US stock market (Federal Reserve)', SK && SK.now && grow(yy => yy >= nowY ? SK.now : yearVal(SK.y, SK.now, yy), SK.now));
  add('Inflation (BLS)', m.L2.cpi_now && grow(m.cpiAt, m.L2.cpi_now));
  add('In savings (Fed’s rate)', F.reduce((t, [i, x]) => t + x * gf[i], 0));
  rows.sort((a, b) => b[1] - a[1]);
  const top = Math.max(...rows.map(r => r[1]), 1);
  const sel = `<span class="ey-wrap"><button type="button" class="earn-y" data-eyopen aria-haspopup="listbox" aria-expanded="false" aria-label="Year bought: ${y}">${y} ▾</button>
    <span class="ey-list" role="listbox" aria-label="Year bought" hidden>${years.map(yy => `<button type="button" role="option" class="${yy === y ? 'on' : ''}" aria-selected="${yy === y}" data-eyset="${yy}">${yy}</button>`).join('')}</span></span>`;
  const eOwn = ['price', 'down', 'rate', 'rent'].some(x => brEOwn[x] != null);
  const einp = (key, label, val, unit, step) => `<label>${label}<span>${unit === '$' ? '$' : ''}<input type="number" min="0" step="${step}" data-ein="${key}" value="${unit === '$' ? Math.round(val) : +(+val).toFixed(2)}" inputmode="decimal">${unit === '%' ? '%' : ''}</span></label>`;
  const ln = (l, x, src) => `<div class="bw-l"><span>${l}${src ? `<i class="bw-src">${src}</i>` : ''}</span><b>${k$(x)}</b></div>`;
  const all = down + paid, w = x => (x / all * 100).toFixed(2), yrs = `${Math.floor(n / 12)} years${n % 12 ? ' ' + (n % 12) + ' months' : ''}`, lp = princ / loan * 100;
  const rateSrc = brEOwn.rate ? 'your rate' : m.AR[y] != null ? 'the average on home-purchase mortgages here that year (HMDA)' : `that year's 10-year Treasury + ${m.spread.toFixed(2)} points, the usual gap here (HMDA)`;
  const priceSrc = real ? `what this home sold for in ${y}. Its value today, ${k$(worth)}: ${hm.src}` : hm ? `this home’s value today, ${k$(worth)} (${hm.src}), taken back to ${y} with FHFA’s price index${m.hpiFrom === 'county' ? ' for the county' : ''}` : brEOwn.price ? `your number; its value since then follows FHFA’s price index${m.hpiFrom === 'county' ? ' for the county' : ''}` : `${m.priceFrom === 'county' ? 'the county’s' : 'the'} ${m.L} median mortgage purchase price (HMDA), moved back to ${y} with FHFA’s price index${m.hpiFrom === 'county' ? ' for the county' : ''}`;
  const vsRent = rentT ? (() => {
    const interest = down * gf[0] - down, ownCost = ownAll - equity, rentCost = rentT - interest, d = rentCost - ownCost;
    const big = Math.max(ownCost, rentCost, 1), bw = x => (Math.max(x, 0) / big * 100).toFixed(1);
    const kind = m.rentKind === 'hud' ? 'the average of HUD’s Fair Market Rents for 3 and 4 bedrooms here (what a renter moving in pays)' : 'the average of the Census median rents for 3 and 4 bedrooms here';
    const rentSrc = rentOwn ? `<p>${brEOwn.rent ? 'Your rent' : 'Rent for a home like it, from the Deal analyzer'}: ${k$(rentOwn)} a month today, taken back year by year ${m.rentNow ? 'along the same path as the government rents here' : 'with the national BLS rent index'} (${k$(rentT)} in all).</p>` : [rentEst && f0 ? `<p>${y}–${+f0 - 1} (${k$(rentEst)}): estimated. HUD’s yearly rents start in ${f0}, so its ${f0} rent was taken back in time with the national BLS rent index.</p>` : '',
      `<p>${rentEst && f0 ? f0 : y} on (${k$(rentT - rentEst)}): ${kind}${m.fk.length ? ', year by year' : ', moved with the BLS rent index'}.</p>`].join('');
    const row = (cls, label, cost, eq, det) => `<div class="vr-row ${cls}">
        <div class="vr-top"><span>${cost >= 0 ? label : label.split(' ')[0]}</span><b>${cost >= 0 ? k$(cost) : `made you ${k$(cost)}`}</b></div>
        <div class="vr-bar"><i style="width:${bw(cost)}%"></i></div><p class="vr-eq">${eq}</p>${det}</div>`;
    const rr = x => Math.round(Math.abs(x) / 1000) * 1000, r = x => '$' + rr(x).toLocaleString('en-US');
    const dd = (ownCost < 0) !== (rentCost < 0) ? rr(ownCost) + rr(rentCost) : Math.abs(rr(ownCost) - rr(rentCost));
    return `<div class="vr"><h3 class="vr-h">Was it worth it vs renting?</h3>
      <p class="vr-q">What living here since ${y} really cost: the money spent, minus what you'd have to show for it today.</p>
      ${row(d >= 0 ? 'win' : '', 'Owning cost', ownCost, `<b>${k$(ownAll)}</b> you paid − <b>${k$(equity)}</b> your share of the home today`,
        `<details class="vr-det"><summary>What you paid</summary>
          ${ln('Down payment', down)}${ln('Mortgage payments', paid, `${n} × ${k$(pay)}`)}
          ${ln('Property tax', taxT, m.caBuy ? `${m.st}: ${m.caBuy}% of the price paid, up 2% a year at most (Prop 13)` : `${avgTax.toFixed(2)}% of the home's value each year (Census average here)`)}
          ${ln('Home insurance', insT, m.insHere != null ? 'the average policy here (U.S. Treasury), by the BLS insurance price index' : 'rough rule: 0.5% of the value (no local figure)')}
          ${ln('Repairs and upkeep', upkT, 'what owners spend (Census housing survey), by inflation')}</details>`)}
      ${row(d < 0 ? 'win' : '', 'Renting would have cost', rentCost, `<b>${k$(rentT)}</b> in rent − <b>${k$(interest)}</b> your ${k$(down)} down payment would have earned in savings (the Fed’s rate)`,
        `<details class="vr-det"><summary>Where the rent comes from</summary>${rentSrc}</details>`)}
      ${(brSum.earnRent = Math.abs(d) < ownAll * 0.02 ? 'Owning and renting came out about even.' : `${d >= 0 ? 'Owning' : 'Renting'} was about ${k$(d)} ${ownCost < 0 && d >= 0 ? 'better' : 'cheaper'} than ${d >= 0 ? 'renting' : 'owning'}.`, '')}
      <p class="vr-verdict">${Math.abs(d) < ownAll * 0.02 ? 'Owning and renting came out about even.' : `<b>${d >= 0 ? 'Owning' : 'Renting'} was about ${k$(d)} ${ownCost < 0 && d >= 0 ? 'better' : 'cheaper'}.</b>`}</p>
      <details class="vr-how"><summary>How we worked this out</summary>
        <p>Imagine two neighbors who moved in on the same day in ${y}: one bought this home, the other rented one just like it. Today we ask each: <i>how much money is gone for good?</i></p>
        <p><b>The buyer</b> spent about ${r(ownAll)} (down payment, mortgage, tax, insurance and repairs). If they sold today and paid off the loan, they'd get about ${r(equity)} back. ${ownCost < 0 ? `They got back more than they spent, so nothing is gone: they're <b>${r(ownCost)} ahead</b>.` : `<b>${r(ownAll)} spent − ${r(equity)} back = ${r(ownCost)} gone for good.</b>`}</p>
        <p><b>The renter</b> paid about ${r(rentT)} in rent, and that's gone. They didn't need a down payment, so they kept ${r(down)} in savings, which earned about ${r(interest)}. <b>${r(rentT)} − ${r(interest)} = ${r(rentCost)} gone for good.</b></p>
        <p><b>Who did better?</b> ${ownCost < 0 ? `The buyer is ${r(ownCost)} ahead and the renter ${r(rentCost)} behind: ${r(ownCost)} + ${r(rentCost)} = about <b>${r(dd)}</b> between them.`
          : rentCost < 0 ? `The renter is ${r(rentCost)} ahead and the buyer ${r(ownCost)} behind: about <b>${r(dd)}</b> between them.`
          : `The buyer lost ${r(ownCost)} and the renter ${r(rentCost)}: a difference of about <b>${r(dd)}</b>, in the ${d >= 0 ? 'buyer' : 'renter'}’s favor.`}</p>
        <p>Rent money disappears; most of what a buyer spends comes back when the home is sold, plus or minus what the home's value did.</p></details>
      ${brInvest()}</div>`;
  })() : '';
  // "Rent and invest the difference": both neighbors spend the same each month. The renter invests the down payment, and
  // every month that owning costs more than rent, the difference; in months when rent costs more, the owner invests the
  // difference instead. Today: the renter has their investments; the owner has the home (equity) plus theirs.
  function brInvest() {
    const SK = m.STK, A2 = m.A;
    const G = {
      save: j => gf[j],
      stocks: SK && SK.now && SK.y ? j => { const yy = yearOf(j); const a = yy >= nowY ? SK.now : yearVal(SK.y, SK.now, yy); return a ? SK.now / a : null; } : null,
      gold: A2.gold && A2.gold_now ? j => { const yy = yearOf(j); const a = yy >= nowY ? A2.gold_now : yearVal(A2.gold, A2.gold_now, yy); return a ? A2.gold_now / a : null; } : null,
    };
    const opts = [['save', 'Savings (Fed’s rate)'], ['stocks', 'US stock market (Federal Reserve)'], ['gold', 'Gold (World Bank)']].filter(([k]) => G[k]);
    const kind = opts.some(([k]) => k === brInv) ? brInv : 'save', g = G[kind];
    let renter = down * (g(0) ?? NaN), owner = equity, rIn = down, oIn = 0, mRent = 0, mOwn = 0;
    for (const [j, own, rn] of monthly) {
      if (rn == null) continue;
      const f = g(j); if (f == null) return '';
      if (own > rn) { renter += (own - rn) * f; rIn += own - rn; mRent++; } else { owner += (rn - own) * f; oIn += rn - own; mOwn++; }
    }
    if (!isFinite(renter)) return '';
    const diff = owner - renter, big = Math.max(owner, renter, 1), bw = x => (Math.max(x, 0) / big * 100).toFixed(1);
    const btn = ([k, l]) => `<button type="button" class="lk-opt ${k === kind ? 'on' : ''}" data-brinv="${k}" aria-pressed="${k === kind}">${k === kind ? '✓ ' : ''}${l}</button>`;
    return `<div class="inv"><h4 class="vr-h">What if the renter invested the difference?</h4>
      <p class="vr-q">Both neighbors spend the same each month. The renter invests the ${k$(down)} they didn't put down, and every month owning costs more than rent (${mRent} of ${mRent + mOwn} months), the difference. When rent costs more, the owner invests the difference instead.</p>
      <div class="lk-opts">${opts.map(btn).join('')}</div>
      <div class="vr-row ${diff >= 0 ? 'win' : ''}"><div class="vr-top"><span>The owner today</span><b>${k$(owner)}</b></div><div class="vr-bar"><i style="width:${bw(owner)}%"></i></div>
        <p class="vr-eq"><b>${k$(equity)}</b> share of the home${oIn ? ` + <b>${k$(owner - equity)}</b> from investing ${k$(oIn)}` : ''}</p></div>
      <div class="vr-row ${diff < 0 ? 'win' : ''}"><div class="vr-top"><span>The renter today</span><b>${k$(renter)}</b></div><div class="vr-bar"><i style="width:${bw(renter)}%"></i></div>
        <p class="vr-eq">${k$(rIn)} invested (down payment + monthly savings) grew to <b>${k$(renter)}</b></p></div>
      <p class="vr-verdict">${Math.abs(diff) < big * 0.02 ? 'They came out about even.' : `<b>The ${diff >= 0 ? 'owner' : 'renter'} ended up about ${k$(diff)} ahead.</b>`}</p>
      <p class="oc-note">${kind === 'stocks' ? 'Stocks leave out dividends, so a real stock investor likely did somewhat better. ' : kind === 'save' ? 'Savings: the Fed funds rate, month by month. ' : ''}Not counted: taxes on gains, selling costs, and the discipline it takes to invest every month.</p></div>`;
  }
  brSum.earn = `Bought in ${y} for ${k$(price)}: your share of the home is now <b>${k$(equity)}</b>.${brSum.earnRent ? ' ' + brSum.earnRent : ''}`;
  return `<h2 class="snap-h">What did owning here really earn?</h2>
    <div class="like-box earn">
      <p class="bw-verdict">Bought in ${sel} for <b>${k$(price)}</b> with <b>${k$(down)} down</b> (${+(dp * 100).toFixed(1)}%) and a 30-year mortgage at ${rate.toFixed(2)}%:</p>
      <p class="oc-note" style="margin:-6px 0 8px">Price: ${priceSrc}. Rate: ${rateSrc}.</p>
      <details class="bw-own earn-own" ${eOwn ? 'open' : ''}><summary>Use your own numbers${eOwn ? ' (in use)' : ''}</summary>
        <div class="bw-in">${einp('price', `Price you paid in ${y}`, price, '$', 5000)}${einp('down', 'Down payment', dp * 100, '%', 1)}${einp('rate', 'Your mortgage rate', rate, '%', 0.125)}${einp('rent', 'Rent for a home like it today, a month', rentOwn || m.rentNow || 0, '$', 50)}</div>
        ${eOwn ? '<button type="button" class="lk-opt" data-ereset>Back to our numbers</button>' : '<small>Change any number and press Enter. It stays on this page only.</small>'}
      </details>
      <div class="br-fold br-show"><h3 class="br-show-h">Where your payments went: ${k$(mine)} still yours, ${k$(intr)} interest</h3>
      <div class="ep">
        <div class="ep-big"><span>Down payment and mortgage paid so far</span><b>${k$(all)}</b><em>the ${k$(down)} down payment, then ${n} monthly payments of ${k$(pay)} (${yrs})</em></div>
        <div class="ep-bar"><i class="ep-d" style="width:${w(down)}%"></i><i class="ep-p" style="width:${w(princ)}%"></i><i class="ep-x" style="width:${w(intr)}%"></i></div>
        <div class="ep-groups">
          <div class="ep-g mine"><span>Your money in the home</span><b>${k$(mine)}</b>
            <p><i class="ep-d"></i>Down payment <em>${k$(down)}</em></p><p><i class="ep-p"></i>Loan paid off <em>${k$(princ)}</em></p><small>Still yours: it's part of your equity.</small></div>
          <div class="ep-g cost"><span>Cost of borrowing</span><b>${k$(intr)}</b>
            <p><i class="ep-x"></i>Interest: ${(paid ? intr / paid * 100 : 0).toFixed(0)}% of every dollar of monthly payments so far</p><small>Gone, like rent: paid to the lender.</small></div>
        </div>
        <div class="ep-big ep-loan-h"><span>The loan: ${k$(loan)} at ${rate.toFixed(2)}%</span><b>${lp.toFixed(0)}% paid off</b></div>
        <div class="ep-bar ep-loan"><i class="ep-p" style="width:${lp.toFixed(2)}%"></i><i class="ep-o" style="width:${(100 - lp).toFixed(2)}%"></i></div>
        <div class="ep-loan-k"><span><i class="ep-p"></i>Paid off <b>${k$(princ)}</b></span><span>Still owed <b>${k$(bal)}</b><i class="ep-o"></i></span></div>
      </div></div>
      <div class="ep-eq">
        <span>Your share of the home today (equity)</span><b>${k$(equity)}</b>
        <div class="ep-eq-m"><span>Home worth <b>${k$(worth)}</b></span><i>−</i><span>Still owed <b>${k$(bal)}</b></span><i>=</i><span>Yours <b>${k$(equity)}</b></span></div>
        <p class="oc-note" style="margin-top:4px">Home worth: FHFA’s price index through ${m.worthY}, its latest year.</p>
      </div>
      <div class="earn-base"><b>Which money should we compare?</b><div class="eb-opts">
        <button type="button" class="eb-opt ${brAll ? '' : 'on'}" data-earnall="0" aria-pressed="${!brAll}"><span class="eb-t"><i class="eb-dot"></i>Only the part that’s still yours</span>
          <span class="ep-bar"><i class="ep-d" style="width:${w(down)}%"></i><i class="ep-p" style="width:${w(princ)}%"></i></span><span class="eb-k"><i class="ep-d"></i>Down payment + <i class="ep-p"></i>loan paid off</span><b>${k$(mine)}</b></button>
        <button type="button" class="eb-opt ${brAll ? 'on' : ''}" data-earnall="1" aria-pressed="${brAll}"><span class="eb-t"><i class="eb-dot"></i>Everything you paid</span>
          <span class="ep-bar"><i class="ep-d" style="width:${w(down)}%"></i><i class="ep-p" style="width:${w(princ)}%"></i><i class="ep-x" style="width:${w(intr)}%"></i></span><span class="eb-k"><i class="ep-d"></i>Down payment + <i class="ep-p"></i>loan paid off + <i class="ep-x"></i>interest</span><b>${k$(all)}</b></button>
      </div></div>
      <p class="bw-pay">${brAll
        ? `Everything you paid, <b>${k$(putIn)}</b> (down payment ${k$(down)} + loan paid off ${k$(princ)} + interest ${k$(intr)}), became ${(equity / putIn).toFixed(1)}× as much${gain >= 0 ? `: <b>${k$(gain)}</b> more than you paid` : `: <b>${k$(gain)}</b> less than you paid`}.`
        : `Your ${k$(putIn)} became ${(equity / putIn).toFixed(1)}× as much${gain >= 0 ? `, and <b>${k$(gain)}</b> of it is the home's rise in value` : `: the home lost ${k$(gain)} of it`}. (The ${k$(intr)} of interest isn't in your share: like rent, it's a cost of living there.)`}</p>
      <p class="earn-cmp">The same ${k$(putIn)} put elsewhere instead, on the same dates (the down payment in ${y}, then ${brAll ? `each month's full payment of ${k$(pay)}` : `each month's loan payoff`}):</p>
      ${rows.map(([l, x, cl]) => `<div class="earn-row ${cl}"><span>${esc(l)}</span><b>${k$(x)}</b><em>×${(x / putIn).toFixed(1)}</em><i style="width:${Math.max(2, x / top * 100).toFixed(1)}%"></i></div>`).join('')}
      ${vsRent}
      <p class="oc-note">US stocks: how much the market value of all US companies’ stocks grew (Federal Reserve), a rough stand-in for a stock index; it leaves out dividends. Gold: the World Bank’s yearly average gold price.</p>
      <p class="oc-note">Not counted: buying and selling costs (selling usually takes 5–6% of the price), mortgage tax deductions, refinancing, and taxes on gains or interest. Rough numbers, not advice.</p>
    </div>`;
}

// ---------- 4. Places like this ----------
// (ZIP codes: "Same state" starts on, since comparing across the country loads every state's ZIP codes, about 30 MB)
let brLikeOpt = { cheaper: true, state: false, zstate: true }, brLikeList = [], brZipAll = null;
function brLoadAllZips() { // every state's ZIP codes, once, then the open place is drawn again
  if (brZipAll) return brZipAll;
  brZipAll = (async () => {
    const idx = ZIPIDX || await fetch(LIVE + '/data/zip/index.json').then(r => r.json()).catch(() => fetch('/data/zip/index.json').then(r => r.json()));
    const first = {}; for (const [z, e] of Object.entries(idx)) if (!first[e[1]]) first[e[1]] = z;
    const sts = Object.keys(first);
    for (let i = 0; i < sts.length; i += 6) await Promise.all(sts.slice(i, i + 6).map(st => ZIPST[st] ? null : loadZipPlace(first[st]).catch(() => null)));
    brZipAllDone = true;
    if (brPlace && brPlace.zip && brTab === 'like') renderBR(brPlace);
    return true;
  })();
  return brZipAll;
}
let brZipAllDone = false;
function brLike(c) {
  if (c.lvl === 'us') return '';
  const zState = brLikeOpt.zstate;
  if (c.zip && !zState && !brZipAllDone) {
    brLoadAllZips();
    return `<h2 class="snap-h">ZIP codes like this</h2><div class="like-box"><div class="lk-opts"><button type="button" class="lk-opt ${brLikeOpt.cheaper ? 'on' : ''}" data-like="cheaper" aria-pressed="${brLikeOpt.cheaper}">${brLikeOpt.cheaper ? '✓ ' : ''}Cheaper only</button><button type="button" class="lk-opt" data-like="zstate" aria-pressed="false">Same state</button></div><p class="note">Loading ZIP codes in every state… (about 30 MB, once)</p></div>`;
  }
  const zipPool = () => (zState ? [(ZIPST[c.s] || {}).list || []] : Object.values(ZIPST).map(x => x.list)).flat();
  const pool0 = c.zip ? zipPool().filter(z => (z.v.pop || 0) >= 2000 || z === c) : c.lvl === 'metro' ? MET : c.lvl === 'state' ? STA : C.filter(x => (x.v.pop || 0) >= 20000 || x === c);
  const p = c.v, LOG = new Set(['price_med', 'fmr_3br', 'income']);
  const W = { price_med: brLikeOpt.cheaper ? 0.6 : 1.5, fmr_3br: 1.2, income: 1, hpi_change: 0.6, job_growth: 0.8, unemployment: 0.6, pop_growth: 0.6, school_score: 1, vacancy: 0.4 };
  const feats = Object.keys(W).filter(k => p[k] != null && (!LOG.has(k) || p[k] > 0));
  if (!p.price_med || feats.length < 3) return '';
  const val = (k, x) => LOG.has(k) ? Math.log(x) : x, sd = {};
  for (const k of feats) {
    const xs = pool0.map(q => q.v[k]).filter(x => x != null && (!LOG.has(k) || x > 0)).map(x => val(k, x));
    const mu = xs.reduce((a, b) => a + b, 0) / xs.length; sd[k] = Math.sqrt(xs.reduce((a, b) => a + (b - mu) ** 2, 0) / xs.length) || 1;
  }
  // "Same state": every kind of place but states (and the US, which has no places like it)
  const canState = c.lvl !== 'state' && c.s, sKey = c.zip ? 'zstate' : 'state', sameSt = brLikeOpt[sKey];
  const pool = pool0.filter(q => q !== c && q.v.price_med && (!brLikeOpt.cheaper || q.v.price_med < p.price_med) && (!canState || !sameSt || q.s === c.s));
  const scored = [];
  for (const q of pool) {
    let s = 0, wt = 0, nn = 0;
    for (const k of feats) { const x = q.v[k]; if (x == null || (LOG.has(k) && x <= 0)) continue; const z = (val(k, x) - val(k, p[k])) / sd[k]; s += W[k] * z * z; wt += W[k]; nn++; }
    if (nn >= Math.max(3, feats.length * 0.6)) scored.push([q, Math.sqrt(s / wt)]);
  }
  scored.sort((a, b) => a[1] - b[1]);
  const top = scored.slice(0, 6); brLikeList = top.map(x => x[0]);
  const opt = (k, l) => `<button type="button" class="lk-opt ${brLikeOpt[k] ? 'on' : ''}" data-like="${k}" aria-pressed="${brLikeOpt[k]}">${brLikeOpt[k] ? '✓ ' : ''}${l}</button>`;
  const allIn = canState && !sameSt && top.length && top.every(([q]) => q.s === c.s);
  const where = canState && sameSt ? 'in ' + esc(c.s) : 'anywhere in the country';
  const names = { price_med: 'home price', fmr_3br: 'HUD rent', income: 'income', hpi_change: 'price change', job_growth: 'job growth', unemployment: 'unemployment', pop_growth: 'population change', school_score: 'schools', vacancy: 'rental vacancy' };
  const kind = c.zip ? ['ZIP codes', 'ZIP code', 'ZIP codes'] : c.lvl === 'metro' ? ['Metro areas', 'metro area', 'metro areas'] : c.lvl === 'state' ? ['States', 'state', 'states'] : ['Counties', 'county', 'counties'];
  return `<h2 class="snap-h">${kind[0]} like this</h2>
    <div class="like-box"><div class="lk-opts">${opt('cheaper', 'Cheaper only')}${canState ? opt(sKey, 'Same state') : ''}</div>
    ${top.length ? `<p class="lk-sum">Showing the ${top.length} closest ${kind[2]} <b>${brLikeOpt.cheaper ? `cheaper than this one (${k$(p.price_med)})` : 'at any price'}</b>, <b>${where}</b>.${allIn ? ` (They’re all in ${esc(c.s)} anyway.)` : ''}</p>` : ''}
    ${top.length ? top.map(([q, d], i) => { const ch = (q.v.price_med / p.price_med - 1) * 100; return `<div class="lk-row"><button type="button" class="linkish" data-brgo="${i}">${esc(q.label)}</button><small>${Math.round(100 * Math.exp(-d / 2))}% match</small><b>${k$(q.v.price_med)} <em class="${ch < 0 ? 'up' : 'dn'}">${ch < 0 ? '−' : '+'}${Math.abs(ch).toFixed(0)}%</em></b></div>`; }).join('') : '<p class="note">No close matches with these choices.</p>'}
    <p class="oc-note">Matched on ${feats.map(k => names[k]).join(', ')} (government data only). Prices: median price of homes bought with a mortgage (HMDA). Only ${kind[2]} are compared with a ${kind[1]}. Click one to see its numbers here.</p></div>`;
}

// ---------- the tab ----------
let brPlace = null;
async function renderBR(c) {
  if (!c) return;
  brPlace = c;
  if (brHome && brHome.c !== c) brHome = null;
  const out = document.getElementById('brOut'), pick = document.getElementById('brPick'), home = brHome;
  pick.value = pick._did = home ? home.addr : c.label;
  if (!BRH[(c.zip ? 'zip' : c.lvl || 'county') + ':' + c.id]) out.innerHTML = cpLoading('Loading local numbers…', 'Home prices, mortgage rates and rents for this place.');
  const [a, ca] = await Promise.all([brHist(c), c.zip && c.county ? loadHist(c.county.id) : null, brMeta()]);
  if (brPlace !== c) return; // another place was picked meanwhile
  const m = brModel(c, a, ca);
  if (!m) { out.innerHTML = `<p class="note">${esc(c.label)} has too few home-purchase mortgages in the government records to work these out. Try its county.</p>`; return; }
  brSum = {};
  const noRent = t => `<h2 class="snap-h">${t}</h2><p class="note">There’s no HUD rent for this place yet, so this can’t be worked out here. ${c.zip ? 'Try its county.' : c.lvl === 'us' || c.lvl === 'state' ? 'Try a county or ZIP code.' : 'Try one of its counties.'}</p>`;
  const P = {
    bw: brBuyWait(m) || noRent('Buy now or wait a year?'),
    earn: brEarn(m) || '<h2 class="snap-h">What did owning here really earn?</h2><p class="note">Not enough price history here.</p>',
    ahead: brAhead(m) || noRent('Buy, or rent and invest the difference?'),
    like: brLike(c) || '<h2 class="snap-h">Places like this</h2><p class="note">No similar places to show.</p>',
  };
  const tabs = BR_TABS.filter(([k]) => k !== 'like' || c.lvl !== 'us'); // (the US has no places like it)
  if (!tabs.some(([k]) => k === brTab)) brTab = 'bw';
  // answers first: one line from each tool; a click opens it below
  const icon = Object.fromEntries(BR_TABS.map(([k, , i]) => [k, i]));
  const box = (k, q) => `<button type="button" class="br-box ${k === brTab ? 'on' : ''}" data-brtab="${k}" aria-pressed="${k === brTab}">
      <span class="br-box-q"><i aria-hidden="true">${icon[k]}</i>${q}</span><span class="br-box-a">${brSum[k] || 'Can’t be worked out here.'}</span><span class="br-box-go">${k === brTab ? 'Open below ↓' : 'See how →'}</span></button>`;
  out.innerHTML = `<p class="br-place">Showing <b>${esc(home ? home.addr : c.label)}</b>${home && home.demo ? ' (made-up example)' : ''}${home && home.price ? ` · price ${k$(home.price)}: ${home.src}` : m.priceFrom === 'county' ? ` · this ZIP code has too few mortgages of its own, so its price comes from <b>${esc(c.county.label)}</b>` : ''}.</p>${home && !home.price ? `<p class="br-nov">We can’t estimate this home’s value, so these are the numbers for the typical home in ${esc(String(c.id))}. Type this home’s price and rent under “Use your own numbers”.</p>` : home && home.rent && !home.fit && !brOwn.rent && home.price > m.worth * 1.4 ? `<p class="br-nov"><b>Check the rent.</b> This home’s price is ${(home.price / m.worth).toFixed(1)} times the typical one here, but the rent used, ${k$(home.rent)}, is for an ordinary ${home.beds ? `${home.beds >= 5 ? '5+' : home.beds}-bedroom home` : 'studio'}. A home like this likely rents for more, so renting looks better here than it should. <button type="button" class="linkish" data-brrent>Type a closer rent</button></p>` : ''}${home && home.price && /#|\b(?:apt|unit)\b/i.test(home.addr) ? '<p class="br-nov"><b>HOA dues aren’t counted.</b> Most condos charge them every month, so buying looks better here than it should. Ask for the amount, then add a year of it to “Repairs and upkeep” under “Use your own numbers”.</p>' : ''}
    <div class="br-sum">${box('bw', 'Buy now or wait a year?')}${box('earn', 'What did owning here really earn?')}${box('ahead', 'Buy, or rent and invest the difference?')}</div>
    <div class="br-tabs" role="tablist" aria-label="Buy or rent tools">${tabs.map(([k, l, i]) => `<button type="button" role="tab" id="brt-${k}" aria-selected="${k === brTab}" aria-controls="brPanel" class="${k === brTab ? 'on' : ''}" data-brtab="${k}"><span aria-hidden="true">${i}</span> ${l}</button>`).join('')}</div>
    <div class="card br-panel" id="brPanel" role="tabpanel" aria-labelledby="brt-${brTab}">${P[brTab]}</div>`;
}
const BR_TABS = [['bw', 'Buy now or wait', '⏳'], ['earn', 'What owning earned', '📈'], ['ahead', 'Rent and invest', '💼'], ['like', 'Places like this', '🧭']];
let brTab = 'bw', brSum = {}, brOpen = new Set(); // the open tool; each tool's one-line answer; folded sections left open
async function brFind(q) {
  q = (q || '').trim(); const z = (q.match(/\b\d{5}\b/) || [])[0];
  if (z) return loadZipPlace(z).catch(() => null);
  return byName[q] || null;
}
function brStart(fallback) {
  const pick = document.getElementById('brPick'), out = document.getElementById('brOut');
  const note = document.getElementById('brNote');
  const go = () => {
    const v = pick.value.trim(); if (!v || v === pick._did) return; pick._did = v; note.textContent = '';
    if (cpIsHome(v)) { brFromAddress(v); return; }
    const mine = ++brSeek; brFind(v).then(c => { if (mine !== brSeek) return; if (c) { brHome = null; renderBR(c); } else note.textContent = 'We couldn’t find that place. Pick one from the list as you type, or use a ZIP code or a full address.'; });
  };
  attachSuggest(pick, { us: true, onPick: go, find: (v, show) => typeof cpSuggest === 'function' && cpSuggest(v, show), stop: () => { if (typeof cpSuggestEnd === 'function') cpSuggestEnd(); } });
  pick.addEventListener('change', go); pick.addEventListener('paste', () => setTimeout(() => { if (cpIsHome(pick.value)) go(); }));
  out.addEventListener('click', e => {
    const t = e.target, c = brPlace; if (!c) return;
    if (t.closest('[data-brrent]')) { brTab = 'bw'; renderBR(c).then(() => { const d = out.querySelector('.bw-own'), i = d && d.querySelector('[data-bwin="rent"]'); if (i) { d.open = true; i.scrollIntoView({ block: 'center' }); i.focus(); i.select(); } }); return; }
    const tb = t.closest('[data-brtab]');
    if (tb) { const fromBox = tb.classList.contains('br-box'); brTab = tb.dataset.brtab; renderBR(c).then(() => { if (fromBox) document.querySelector('#brOut .br-tabs')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }); return; }
    const bw = t.closest('[data-bw]'); if (bw) { brDrop = +bw.dataset.bw; renderBR(c); return; }
    const eo = t.closest('[data-eyopen]');
    if (eo) { // the year list, opened with the chosen year in the middle
      const list = eo.nextElementSibling, open = list.hidden; list.hidden = !open; eo.setAttribute('aria-expanded', open);
      if (open) { const on = list.querySelector('.on'); if (on) list.scrollTop = on.offsetTop - (list.clientHeight - on.offsetHeight) / 2; (on || list.firstElementChild).focus(); }
      return;
    }
    const es = t.closest('[data-eyset]'); if (es) { brYear = +es.dataset.eyset; renderBR(c); return; }
    out.querySelectorAll('.ey-list:not([hidden])').forEach(l => { l.hidden = true; l.previousElementSibling.setAttribute('aria-expanded', 'false'); });
    const ea = t.closest('[data-earnall]'); if (ea) { brAll = ea.dataset.earnall === '1'; renderBR(c); return; }
    if (t.closest('[data-bwreset]')) { brOwn = { c }; renderBR(c); return; }
    const iv = t.closest('[data-brinv]'); if (iv) { brInv = iv.dataset.brinv; renderBR(c); return; }
    const hz = t.closest('[data-brhz]'); if (hz) { brHz = +hz.dataset.brhz; renderBR(c); return; }
    const nt = t.closest('[data-brnet]'); if (nt) { brNet = nt.dataset.brnet; renderBR(c); return; }
    if (t.closest('[data-ereset]')) { brEOwn = { c }; renderBR(c); return; }
    const lk = t.closest('[data-like]'); if (lk) { brLikeOpt[lk.dataset.like] = !brLikeOpt[lk.dataset.like]; renderBR(c); return; }
    const go = t.closest('[data-brgo]'); if (go) { const q = brLikeList[+go.dataset.brgo]; if (q) { brHome = null; renderBR(q); pick.scrollIntoView({ behavior: 'smooth', block: 'center' }); } }
  });
  out.addEventListener('toggle', e => { const f = e.target.dataset && e.target.dataset.fold; if (f) e.target.open ? brOpen.add(f) : brOpen.delete(f); }, true);
  out.addEventListener('change', e => {
    const i = e.target.closest('[data-bwin], [data-ein]'); if (!i || !brPlace) return;
    const x = parseFloat(i.value), ok = isFinite(x) && x >= 0 ? x : undefined;
    const earn = i.dataset.ein != null, key = earn ? i.dataset.ein : i.dataset.bwin;
    if (earn) brEOwn[key] = ok; else brOwn[key] = ok;
    renderBR(brPlace).then(() => { const d = out.querySelector(earn ? '.earn-own' : '.bw-own:not(.earn-own)'); if (d) d.open = true; });
  });
  out.addEventListener('keydown', e => {
    const list = e.target.closest('.ey-list'); if (!list) return;
    if (e.key === 'Escape') { list.hidden = true; list.previousElementSibling.setAttribute('aria-expanded', 'false'); list.previousElementSibling.focus(); e.preventDefault(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { const n = e.key === 'ArrowDown' ? e.target.nextElementSibling : e.target.previousElementSibling; if (n) n.focus(); e.preventDefault(); }
  });
  // a place sent from the map (?l=county&id=06037#buyrent), else the default
  const qs = new URLSearchParams(location.search), l = qs.get('l'), id = qs.get('id');
  (async () => {
    let c = null;
    if (l && id) c = l === 'zip' ? await loadZipPlace(id).catch(() => null) : l === 'county' ? CBYID[id] : l === 'metro' ? MET.find(x => x.id === id) : l === 'state' ? STA.find(x => x.id === id) : l === 'us' ? US : null;
    if (c && location.hash !== '#buyrent') showTab('buyrent');
    keepTyped(pick, () => renderBR(c || fallback));
  })();
}
