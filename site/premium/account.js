// Open Housing Atlas - "who's signed in" button for the homepage and the map.
// Visitors who never signed in load nothing extra (only a "Sign in" link). Signed-in visitors see a round button with
// their initial and first name (and a "Premium" badge for members); it opens a small menu: Get Premium or My reports,
// Open the map, My account, Sign out. The homepage also gets a thin "Welcome back" bar under its header.
// The sign-in session is the one the Premium page creates (shared through this browser's storage).
(function () {
  const CFG = '/premium/config.js', LIB = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
  const CACHE = 'oha_acct'; // name / premium from the last visit, so the button shows at once (checked again right after)
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const signedInBefore = () => { try { return Object.keys(localStorage).some(k => /^sb-.*-auth-token$/.test(k)); } catch (e) { return false; } };
  const loadScript = src => new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = no; document.head.appendChild(s); });

  const css = `
.oa-in { font-size: 14.5px; font-weight: 600; color: var(--muted, #4b5563); text-decoration: none; white-space: nowrap; }
.oa-in:hover { color: var(--text, #111827); }
.oa-wrap { position: relative; display: inline-block; }
.oa-chip { display: inline-flex; align-items: center; gap: 8px; background: var(--panel, #fff); border: 1px solid var(--line, #e5e7eb); border-radius: 999px; padding: 4px 12px 4px 4px; font-size: 14px; font-weight: 600; font-family: inherit; color: var(--text, #111827); cursor: pointer; white-space: nowrap; }
.oa-chip:hover { border-color: #9ca3af; }
.oa-chip .oa-av { width: 30px; height: 30px; border-radius: 50%; background: #1e40af; color: #fff; display: grid; place-items: center; font-weight: 700; font-size: 14px; flex: none; }
.oa-chip.prem .oa-av { background: #6d28d9; box-shadow: 0 0 0 2px var(--panel, #fff), 0 0 0 4px #c4b5fd; }
.oa-chip .oa-pb { font-weight: 700; font-size: 11px; color: #6d28d9; background: #ede9fe; border-radius: 999px; padding: 2px 8px; }
.oa-chip .oa-nm { max-width: 180px; overflow: hidden; text-overflow: ellipsis; }
.oa-chip .oa-car { color: var(--muted, #4b5563); font-size: 11px; }
.oa-menu { position: absolute; right: 0; top: calc(100% + 8px); width: 270px; background: var(--panel, #fff); border: 1px solid var(--line, #e5e7eb); border-radius: 14px; box-shadow: 0 12px 32px rgba(15,23,42,.16); padding: 8px; z-index: 1200; text-align: left; }
.oa-menu[hidden] { display: none; }
.oa-menu .oa-who { padding: 8px 10px 10px; border-bottom: 1px solid var(--line, #e5e7eb); margin-bottom: 6px; overflow-wrap: anywhere; }
.oa-menu .oa-who b { display: block; font-size: 15px; } .oa-menu .oa-who span { font-size: 13px; color: var(--muted, #4b5563); }
.oa-menu .oa-st { display: inline-block; margin-top: 6px; font-weight: 700; font-size: 12px; border-radius: 999px; padding: 3px 9px; }
.oa-menu .oa-st.on { color: #6d28d9; background: #ede9fe; } .oa-menu .oa-st.off { color: var(--muted, #4b5563); background: var(--band, #f3f4f6); }
.oa-menu a, .oa-menu button { display: block; width: 100%; box-sizing: border-box; padding: 9px 10px; border-radius: 8px; color: var(--text, #111827); text-decoration: none; font: inherit; font-size: 14px; font-weight: 600; background: none; border: 0; text-align: left; cursor: pointer; }
.oa-menu a:hover, .oa-menu button:hover { background: var(--band, #f3f4f6); }
.oa-menu a.oa-up { color: #fff; background: #6d28d9; text-align: center; margin: 4px 0; }
.oa-menu a.oa-up:hover { background: #5b21b6; }
.oa-menu .oa-add { color: var(--accent, #1e40af); }
.oa-menu .oa-out { color: var(--muted, #4b5563); font-weight: 500; border-top: 1px solid var(--line, #e5e7eb); border-radius: 0 0 8px 8px; margin-top: 6px; }
@media (max-width: 600px) { .oa-chip .oa-nm, .oa-chip .oa-pb, .oa-chip .oa-car { display: none; } .oa-chip { padding: 3px; } }
.oa-welcome { background: var(--accent-soft, #e8eefc); border-bottom: 1px solid var(--line, #e5e7eb); font-size: 14px; color: var(--text, #111827); }
.oa-welcome.prem { background: var(--prem-soft, #ede9fe); }
.oa-welcome .in { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; padding-block: 9px; }
.oa-welcome .oa-sp { margin-left: auto; display: flex; flex-wrap: wrap; gap: 6px 14px; }
.oa-welcome a { font-weight: 700; text-decoration: none; color: var(--accent, #1e40af); } .oa-welcome.prem a { color: var(--prem, #6d28d9); }`;
  function addCss() { if (document.getElementById('oa-css')) return; const s = document.createElement('style'); s.id = 'oa-css'; s.textContent = css; document.head.appendChild(s); }

  // the same name everywhere (the one saved on their account, as on the Premium page); no name yet: the start of their email
  const shownName = u => { const n = ((u.user_metadata || {}).name || '').trim(); return n || String(u.email || '').split('@')[0]; };

  // st: null (not signed in) or { name, email, premium }. opts: { welcome: element, premLink: element, count, signOut }
  function render(slot, st, opts) {
    opts = opts || {};
    addCss();
    if (opts.premLink && !opts.premLink.dataset.oaTxt) opts.premLink.dataset.oaTxt = opts.premLink.textContent;
    if (!st) {
      slot.innerHTML = opts.hideSignIn ? '' : '<a class="oa-in" href="/premium/">Sign in</a>';
      if (opts.welcome) opts.welcome.innerHTML = '';
      if (opts.premLink) opts.premLink.textContent = opts.premLink.dataset.oaTxt;
      return;
    }
    const p = !!st.premium, nm = esc(st.name || 'Account'), ini = esc((st.name || st.email || '?').trim().charAt(0).toUpperCase());
    slot.innerHTML = `<span class="oa-wrap"><button type="button" class="oa-chip ${p ? 'prem' : ''}" aria-haspopup="true" aria-expanded="false" title="Signed in as ${esc(st.email)}">`
      + `<span class="oa-av" aria-hidden="true">${ini}</span><span class="oa-nm">${nm}</span>${p ? '<span class="oa-pb">\u2605 Premium</span>' : ''}<span class="oa-car" aria-hidden="true">\u25be</span></button>`
      + `<div class="oa-menu" role="menu" hidden><div class="oa-who"><b>${nm}</b><span>${esc(st.email)}</span><br><span class="oa-st ${p ? 'on' : 'off'}">${p ? '\u2605 Premium \u00b7 active' : 'Free account'}</span></div>`
      + (opts.setName && st.named === false ? '<button type="button" role="menuitem" class="oa-name oa-add">\u270e Add your name</button>' : '')
      + (p ? '' : '<a class="oa-up" role="menuitem" href="/premium/">\u2605 Get Premium</a>')
      + (opts.onMap ? '' : '<a role="menuitem" href="/us/">\ud83d\uddfa\ufe0f Open the map</a>')
      + (p ? '<a role="menuitem" href="/premium/">\ud83d\udcc4 My Premium reports</a>' : '')
      + `<a role="menuitem" href="/premium/">\u2699\ufe0f My account${p ? ' &amp; subscription' : ''}</a>`
      + (opts.setName && st.named ? '<button type="button" role="menuitem" class="oa-name">\u270e Change your name</button>' : '')
      + '<button type="button" role="menuitem" class="oa-out">Sign out</button></div></span>';
    const chip = slot.querySelector('.oa-chip'), menu = slot.querySelector('.oa-menu');
    const show = on => { menu.hidden = !on; chip.setAttribute('aria-expanded', on); };
    chip.onclick = e => { e.stopPropagation(); show(menu.hidden); };
    document.addEventListener('click', e => { if (!menu.hidden && !e.target.closest('.oa-menu')) show(false); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !menu.hidden) { show(false); chip.focus(); } });
    // "Add your name" / "Change your name": saved on their account; shown here and on their printable reports
    const nb = slot.querySelector('.oa-name');
    if (nb) nb.onclick = async () => {
      show(false);
      const v = prompt('Your name (shown at the top of the page and on your printable reports):', st.named ? (st.full || st.name) : '');
      if (v === null) return;
      const full = v.replace(/[<>]/g, '').trim().slice(0, 60);
      try { const r = await opts.setName(full); if (r && r.error) throw r.error; }
      catch (e) { alert('Sorry, your name could not be saved. Please try again.'); return; }
      const st2 = { ...st, full, named: !!full, name: full || String(st.email || '').split('@')[0] };
      remember(st2);
      render(slot, st2, opts);
    };
    slot.querySelector('.oa-out').onclick = async () => {
      try { localStorage.removeItem(CACHE); if (opts.signOut) await opts.signOut(); } catch (e) {}
      location.reload();
    };
    if (opts.premLink) opts.premLink.textContent = p ? '\u2605 My Premium' : opts.premLink.dataset.oaTxt;
    if (opts.welcome) {
      const n = opts.count ? `Unlock ${opts.count} government data points with Premium \u2192` : 'Unlock every government data point with Premium \u2192';
      opts.welcome.innerHTML = `<div class="oa-welcome ${p ? 'prem' : ''}"><div class="in"><span>\ud83d\udc4b Welcome back, <b>${nm}</b>${p ? ' \u00b7 \u2605 Premium is active: every number on the map is unlocked' : ''}</span>`
        + `<span class="oa-sp">${p ? '<a href="/us/">Open the map \u2192</a><a href="/premium/">My reports \u2192</a>' : `<a href="/premium/">${n}</a>`}</span></div></div>`;
    }
  }

  // Works out who is signed in (and whether they're a member). sb: an existing Supabase client (the map has one).
  async function detect(sb) {
    if (!sb) {
      if (!window.OHA_SUPABASE) await loadScript(CFG);
      const cfg = window.OHA_SUPABASE; if (!cfg || !cfg.url) return null;
      const { createClient } = await import(LIB);
      sb = createClient(cfg.url, cfg.key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } });
    }
    const { data: { session } } = await sb.auth.getSession();
    if (!session) return { sb, st: null };
    const { data, error } = await sb.rpc('has_premium');
    const u = session.user;
    const full = ((u.user_metadata || {}).name || '').trim();
    return { sb, st: { name: shownName(u), full, named: !!full, email: u.email, premium: !error && data === true } };
  }
  const cached = () => { try { return JSON.parse(localStorage.getItem(CACHE) || 'null'); } catch (e) { return null; } };
  const remember = st => { try { if (st) localStorage.setItem(CACHE, JSON.stringify(st)); else localStorage.removeItem(CACHE); } catch (e) {} };

  // Show the button in `slot`: at once from the last visit, then from the live check.
  async function mount(slot, opts) {
    opts = opts || {};
    if (!signedInBefore()) { remember(null); render(slot, null, opts); return; }
    const c = cached(); if (c) render(slot, c, opts); else if (!opts.hideSignIn) slot.innerHTML = '';
    try {
      const r = await detect(opts.sb);
      if (!r) { if (!c) render(slot, null, opts); return; }
      remember(r.st);
      if (opts.welcome && r.st && !r.st.premium && !opts.count) {
        try { const l = await fetch('/data/premium_keys.json').then(x => x.ok ? x.json() : null); if (l && l.keys) opts.count = l.keys.length; } catch (e) {}
      }
      render(slot, r.st, { ...opts, signOut: () => r.sb.auth.signOut(), setName: name => r.sb.auth.updateUser({ data: { name } }) });
    } catch (e) { if (!c) render(slot, null, opts); }
  }
  window.OHA_ACCOUNT = { mount, render, detect };

  // Pages that place <span data-oha-account> get the button automatically (the homepage).
  function auto() {
    const slot = document.querySelector('[data-oha-account]'); if (!slot) return;
    const q = s => s ? document.querySelector(s) : null;
    mount(slot, { welcome: q(slot.dataset.welcome), premLink: q(slot.dataset.premLink) });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', auto); else auto();
})();
