// Likes and comments on articles. Everyone sees them; only Premium members can like and comment (the database checks it).
// Visitors who never signed in load no account code. If the service can't be reached, the section stays hidden.
(function () {
  const box = document.querySelector('[data-article]'), like = document.querySelector('[data-like]'), wait = document.querySelector('[data-waiting]');
  if (!box && !wait) return;
  const slug = box && box.dataset.article, L = location;
  let sb = null, user = null, feed = null;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const script = src => new Promise((ok, no) => { const s = el('script'); s.src = src; s.onload = ok; s.onerror = no; document.head.appendChild(s); });
  const signedInBefore = () => { try { return Object.keys(localStorage).some(k => /^sb-.*-auth-token$/.test(k)); } catch (e) { return false; } };
  async function rpc(fn, args) {
    if (sb) { const { data, error } = await sb.rpc(fn, args); if (error) throw error; return data; }
    const c = window.OHA_SUPABASE, r = await fetch(c.url + '/rest/v1/rpc/' + fn, { method: 'POST', headers: { apikey: c.key, 'Content-Type': 'application/json' }, body: JSON.stringify(args || {}) });
    if (!r.ok) throw new Error('rpc ' + r.status);
    return r.json();
  }
  const WHY = { premium_only: 'Only Premium members can do this. If you just joined, refresh the page.', bad_name: 'Please choose another name (2 to 40 letters, not an email address).', bad_length: 'Please write between 2 and 1,500 characters.', too_many: 'You have posted several comments in a short time. Please try again later.' };
  const why = e => WHY[Object.keys(WHY).find(k => String(e && e.message).includes(k))] || 'Sorry, that did not work. Please try again in a moment.';
  const link = (href, text, cls) => { const a = el('a', cls, text); a.href = href; return a; };
  const btn = (text, cls, fn) => { const b = el('button', cls, text); b.type = 'button'; b.onclick = async () => { b.disabled = true; try { await fn(b); } finally { b.disabled = false; } }; return b; };
  const load = async () => { feed = await rpc('article_feed', { p_article: slug }); };
  const signIn = async () => { if (!window.OHA_ACCOUNT) await script('/premium/account.js'); window.OHA_ACCOUNT.openSignin(); };

  function drawLike() {
    if (!like) return;
    like.hidden = false; like.setAttribute('aria-pressed', feed.liked); like.classList.toggle('on', feed.liked);
    like.querySelector('span').textContent = (feed.liked ? 'Liked' : 'Like') + (feed.likes ? ' \u00b7 ' + feed.likes : '');
    like.setAttribute('aria-label', (feed.liked ? 'Liked. ' : 'Like this article. ') + feed.likes + (feed.likes === 1 ? ' like' : ' likes'));
  }
  if (like) like.onclick = async () => {
    if (!feed.premium) { box.scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
    like.disabled = true;
    try { await rpc('article_like', { p_article: slug, p_on: !feed.liked }); await load(); drawLike(); } catch (e) { alert(why(e)); }
    like.disabled = false;
  };

  function draw(note, keep) {
    drawLike();
    const n = feed.comments.filter(c => c.shown).length;
    box.textContent = ''; box.hidden = false;
    box.append(el('h2', '', n ? 'Comments (' + n + ')' : 'Comments'));
    if (feed.admin) {
      const a = el('p', 'c-admin', feed.approve_first ? 'Owner: new comments wait for your approval. ' : 'Owner: new comments show right away. ');
      a.append(btn(feed.approve_first ? 'Show them right away instead' : 'Approve them first instead', 'c-link', async () => { try { await rpc('article_approve_first', { p_on: !feed.approve_first }); await load(); draw(); } catch (e) { alert(why(e)); } }));
      box.append(a);
    }
    const list = el('ol', 'c-list');
    for (const c of feed.comments) {
      const li = el('li', c.shown ? '' : 'c-wait'), top = el('div', 'c-top');
      top.append(el('b', '', c.name)); if (c.owner) top.append(el('em', '', 'Author'));
      const d = new Date(c.at), t = el('time', '', d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })); t.dateTime = c.at; top.append(t);
      li.append(top, el('p', '', c.body));
      if (!c.shown) li.append(el('span', 'c-flag', feed.admin ? 'Waiting for your approval. Only you and its author can see it.' : 'Waiting for approval. Only you can see it for now.'));
      const act = el('div', 'c-act');
      if (feed.admin && !c.shown) act.append(btn('Approve', 'c-ok', async () => { try { await rpc('article_comment_approve', { p_id: c.id }); await load(); draw(); } catch (e) { alert(why(e)); } }));
      if (c.mine || feed.admin) act.append(btn('Delete', 'c-link', async () => { if (!confirm('Delete this comment? This cannot be undone.')) return; try { await rpc('article_comment_delete', { p_id: c.id }); await load(); draw(); } catch (e) { alert(why(e)); } }));
      if (act.childNodes.length) li.append(act);
      list.append(li);
    }
    if (feed.comments.length) box.append(list); else box.append(el('p', 'c-none', 'No comments yet.'));
    if (feed.premium) box.append(form(keep));
    else {
      const j = el('div', 'c-join'); j.append(el('b', '', 'Want to like or comment?'), el('p', '', 'Everyone can read the comments. Liking and commenting are for Premium members.'));
      const r = el('div', 'c-row'); r.append(link('/premium/', '\u2605 See Premium', 'btn prem'));
      if (!user) r.append(btn('I\u2019m a member: sign in', 'c-link', signIn));
      j.append(r); box.append(j);
    }
    const msg = el('p', 'c-msg', note || ''); msg.setAttribute('role', 'status'); box.append(msg);
    const foot = el('p', 'c-foot', 'Comments are their authors\u2019 opinions, not advice. '); foot.append(link('mailto:contact@openhousingatlas.com?subject=Report%20a%20comment', 'Report a comment')); box.append(foot);
  }
  function form(keep) {
    const f = el('form', 'c-form'); f.noValidate = true;
    const l1 = el('label', '', 'Name shown with your comment'), name = el('input'); name.maxLength = 40; name.autocomplete = 'nickname';
    name.value = (keep && keep.name) || ((user && user.user_metadata && user.user_metadata.name) || '').slice(0, 40); l1.append(name);
    const l2 = el('label', '', 'Your comment'), body = el('textarea'); body.rows = 4; body.maxLength = 1500; l2.append(body);
    const send = el('button', 'btn', 'Post comment'); send.type = 'submit';
    f.append(l1, l2, el('p', 'c-hint', 'Your name and comment are public. Your email is never shown.' + (feed.approve_first && !feed.admin ? ' Comments appear after a quick check.' : '')), send);
    f.onsubmit = async e => {
      e.preventDefault(); const msg = box.querySelector('.c-msg');
      if (name.value.trim().length < 2) { msg.textContent = 'Please add a name first.'; name.focus(); return; }
      if (body.value.trim().length < 2) { msg.textContent = 'Please write a comment first.'; body.focus(); return; }
      send.disabled = true; msg.textContent = 'Posting\u2026';
      let r; try { r = await rpc('article_comment', { p_article: slug, p_name: name.value, p_body: body.value }); }
      catch (err) { msg.textContent = why(err); send.disabled = false; return; }
      const k = { name: name.value }; try { await load(); } catch (err) {}
      draw(r === 'shown' ? 'Your comment is posted.' : 'Thank you. Your comment will appear after a quick check.', k);
    };
    return f;
  }
  (async () => {
    try {
      if (signedInBefore()) {
        if (!window.OHA_ACCOUNT) await script('/premium/account.js');
        const r = await window.OHA_ACCOUNT.detect().catch(() => null);
        if (r && r.st) { sb = r.sb; const s = await sb.auth.getSession(); user = s.data.session && s.data.session.user; }
      }
      if (!window.OHA_SUPABASE) await script('/premium/config.js');
      if (box) { await load(); draw(); }
      if (sb && wait) { // the owner sees where comments are waiting (nobody else gets anything back)
        const w = await rpc('article_comments_waiting', {});
        if (w && w.length) { wait.hidden = false; wait.append(el('b', '', 'Comments waiting for you: ')); w.forEach((x, i) => { if (i) wait.append(', '); wait.append(link('/articles/' + x.article + '/#comments', x.article.replace(/-/g, ' ') + ' (' + x.n + ')')); }); }
      }
      if (box && L.hash === '#comments') box.scrollIntoView();
    } catch (e) { /* not reachable: the article still reads fine */ }
  })();
})();
