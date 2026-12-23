// Line chart for articles. Reads its numbers from the <script type="application/json"> inside .chart, draws to fit the
// screen, and shows the values on hover, touch or with the arrow keys.
document.querySelectorAll('.chart').forEach(box => {
  const c = JSON.parse(box.querySelector('script').textContent), n = c.x.length, tip = box.querySelector('.tip'), slot = box.querySelector('.plot');
  const usd = v => c.pct ? Math.round(v) + '%' : '$' + Math.round(v).toLocaleString('en-US'), k = v => c.pct ? usd(v) : v >= 1e6 ? '$' + v / 1e6 + 'M' : v >= 10000 ? '$' + Math.round(v / 1000) + 'K' : usd(v);
  let at = null, lastW = 0;
  function draw() {
    const W = Math.round(slot.clientWidth); if (!W || W === lastW) return; lastW = W;
    const small = W < 520, H = small ? 330 : 420, L = small ? 54 : 58, R = small ? 14 : 20, T = 18, B = 30, top = c.max;
    const X = i => L + (W - L - R) * i / (n - 1), Y = v => T + (H - T - B) * (1 - v / top);
    let s = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" tabindex="0" aria-label="${c.label}" font-family="Inter, Segoe UI, sans-serif">`;
    for (let v = 0; v <= top; v += c.step) s += `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" stroke="${v ? '#e5e7eb' : '#9ca3af'}"/><text x="${L - 8}" y="${Y(v) + 4}" text-anchor="end" font-size="12.5" fill="#4b5563">${k(v)}</text>`;
    c.x.forEach((y, i) => { if (y % (small ? 20 : 10) === 0 || i === n - 1 || i === 0) if (!(y === 1980 && W < 700) && !(y === 2020 && small)) s += `<text x="${X(i)}" y="${H - 8}" text-anchor="${i === n - 1 ? 'end' : i ? 'middle' : 'start'}" font-size="12.5" fill="#4b5563">${y}</text>`; });
    for (const l of c.lines) s += `<path d="${l.v.map((v, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ',' + Y(v).toFixed(1)).join('')}" fill="none" stroke="${l.c}" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/>`;
    for (const l of c.lines) s += `<circle cx="${X(0)}" cy="${Y(l.v[0])}" r="4.5" fill="${l.c}" stroke="#fff" stroke-width="2"/>` + (l.at != null ? `<text x="${X(l.at)}" y="${Y(l.v[l.at]) + l.dy}" text-anchor="middle" font-size="${small ? 12.5 : 14}" font-weight="700" fill="#111827" stroke="#fff" stroke-width="4" paint-order="stroke">${l.label || (small ? l.short : l.name)}</text>` : '');
    const e = c.lines[0].v[n - 1];
    s += `<circle cx="${X(n - 1)}" cy="${Y(e)}" r="5.5" fill="#111827" stroke="#fff" stroke-width="2"/><text x="${W - R}" y="${Y(e) - 24}" text-anchor="end" font-size="${small ? 12.5 : 14}" font-weight="700" fill="#111827" stroke="#fff" stroke-width="4" paint-order="stroke">Today: ${k(e)}</text><line class="xh" y1="${T}" y2="${H - B}" stroke="#6b7280" stroke-dasharray="3 3" visibility="hidden"/></svg>`;
    slot.innerHTML = s;
    const svg = slot.firstChild, xh = svg.querySelector('.xh');
    const show = i => { at = i; xh.setAttribute('x1', X(i)); xh.setAttribute('x2', X(i)); xh.setAttribute('visibility', 'visible'); tip.innerHTML = `<b>${c.x[i]}</b><br>` + c.lines.map(l => `<i style="background:${l.c}"></i>${l.short}: <b>${usd(l.v[i])}</b>`).join('<br>'); tip.style.display = 'block'; const w = tip.offsetWidth; tip.style.left = (X(i) + 14 + w > W ? Math.max(0, X(i) - w - 14) : X(i) + 14) + 'px'; };
    const hide = () => { at = null; xh.setAttribute('visibility', 'hidden'); tip.style.display = 'none'; };
    const move = e => { const r = svg.getBoundingClientRect(); show(Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) * W / r.width - L) / (W - L - R) * (n - 1))))); };
    svg.addEventListener('pointermove', move); svg.addEventListener('pointerdown', move); svg.addEventListener('pointerleave', hide); svg.addEventListener('blur', hide);
    svg.addEventListener('keydown', e => { const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (d) { e.preventDefault(); show(Math.max(0, Math.min(n - 1, (at == null ? n - 1 - d : at) + d))); } else if (e.key === 'Escape') hide(); });
  }
  draw(); new ResizeObserver(draw).observe(slot);
});
