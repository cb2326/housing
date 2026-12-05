// Open Housing Atlas - report pages for Premium members
// State, metro, county and ZIP report pages are the same for everyone, so their government numbers show "(lock) Premium".
// For a signed-in Premium member (session shared with the map and the Premium page), this fills those rows in from
// private storage. Visitors who never signed in don't load anything extra.
(function () {
  const CFG = '/premium/config.js', LIB = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
  const fmt = (v, kind) => {
    if (v == null || typeof v !== 'number') return '\u2014';
    const sign = v > 0 ? '+' : v < 0 ? '\u2212' : '', n = (x, d) => x.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
    switch (kind) {
      case 'usd': return '$' + n(v, 0);
      case 'spct': return sign + Math.abs(v).toFixed(1) + '%';
      case 'pct': return v.toFixed(1) + '%';
      case 'pct2': return v.toFixed(2) + '%';
      case 'x': return v.toFixed(1) + '\u00d7';
      case 'num': return n(v, 0);
      case 'snum': return sign + n(Math.abs(v), 0);
      case 'n1': return v.toFixed(1);
      case 'db': return v.toFixed(0) + ' dB';
      default: return String(v);
    }
  };
  const loadScript = src => new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = no; document.head.appendChild(s); });
  async function run() {
    try {
      const box = document.querySelector('[data-prem-lvl]');
      const rows = box ? box.querySelectorAll('tr.lk[data-k]') : [];
      if (!rows.length) return;
      if (!Object.keys(localStorage).some(k => /^sb-.*-auth-token$/.test(k))) return; // never signed in here
      if (!window.OHA_SUPABASE) await loadScript(CFG);
      const cfg = window.OHA_SUPABASE; if (!cfg || !cfg.url) return;
      const { createClient } = await import(LIB);
      const sb = createClient(cfg.url, cfg.key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } });
      const { data: { session } } = await sb.auth.getSession();
      if (!session) return;
      const { data: ok, error } = await sb.rpc('has_premium');
      if (error || ok !== true) return;
      const lvl = box.dataset.premLvl, id = box.dataset.premId;
      const path = lvl === 'zip' ? `data/zip/${box.dataset.premSt}.json` : `data/${lvl}.json`;
      const { data: file, error: e2 } = await sb.storage.from('premium').download(path);
      if (e2 || !file) return;
      const v = (JSON.parse(await file.text()) || {})[id] || {};
      rows.forEach(tr => {
        const x = v[tr.dataset.k];
        tr.cells[1].textContent = x == null ? '\u2014' : fmt(x, tr.dataset.f);
        tr.classList.remove('lk'); tr.classList.add('pk'); tr.title = 'Premium';
      });
      const sub = document.querySelector('p.sub');
      if (sub && !sub.querySelector('.pm')) sub.insertAdjacentHTML('beforeend', ' \u00b7 <b class="pm" style="color:#6d28d9">\u2605 Premium numbers shown</b>');
    } catch (e) { /* the free page still works */ }
  }
  window.OHA_UNLOCK = run;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run); else run();
})();
