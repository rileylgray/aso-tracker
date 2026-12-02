// ASO Tracker front-end: vanilla JS, hash routing, no build step.
const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => (n == null ? '–' : Number(n).toLocaleString());
const ago = (iso) => {
  if (!iso) return 'never';
  const t = Date.parse(iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z');
  const s = (Date.now() - t) / 1000;
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};
const md = (text) => window.marked.parse(esc(text || '').replace(/&gt;/g, '>')); // keep blockquotes, block raw HTML
const COUNTRIES = ['us', 'gb', 'ca', 'au', 'nz', 'ie', 'de', 'fr', 'es', 'it', 'nl', 'se', 'no', 'dk', 'br', 'mx', 'in', 'jp', 'kr', 'sg', 'za', 'ph'];

async function api(path, opts = {}) {
  const res = await fetch(`/api${path}`, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

let toastTimer;
function toast(msg, error = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast${error ? ' error' : ''}`;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, error ? 6000 : 3000);
}

async function busy(btn, fn) {
  const label = btn?.innerHTML;
  if (btn) { btn.disabled = true; btn.innerHTML = `<span class="spinner"></span> ${label}`; }
  try { return await fn(); } catch (e) { toast(e.message, true); } finally { if (btn) { btn.disabled = false; btn.innerHTML = label; } }
}

const storeBadge = (s) => `<span class="badge ${s}">${s === 'ios' ? 'App Store' : 'Google Play'}</span>`;
const iconImg = (src, cls = '') => src ? `<img class="icon ${cls}" src="${esc(src)}" alt="" loading="lazy">` : `<div class="icon ${cls}"></div>`;
const stars = (r) => (r ? '★'.repeat(Math.round(r)) + '☆'.repeat(5 - Math.round(r)) : '');
const rankCell = (r, depth) => r == null ? `<span class="muted" title="Not in the top ${depth || ''} results">–</span>` : `<span class="rank ${r <= 10 ? 'top10' : ''}">${r}</span>`;
function deltaCell(now, before) {
  if (before === undefined) return '';
  if (now == null && before == null) return '';
  if (before == null) return '<span class="delta up">new</span>';
  if (now == null) return '<span class="delta down">out</span>';
  const d = before - now;
  if (!d) return '<span class="delta muted">=</span>';
  return `<span class="delta ${d > 0 ? 'up' : 'down'}">${d > 0 ? '▲' : '▼'}${Math.abs(d)}</span>`;
}
const meter = (v, cls = '') => v == null ? '<span class="muted small">–</span>' : `<div class="meter ${cls}"><div class="track"><div class="fill" style="width:${v}%"></div></div><span>${v}</span></div>`;

// ---- state + status bar -------------------------------------------------------

const state = { apps: [], status: null, charts: [] };

async function loadStatus() {
  try {
    state.status = await api('/status');
    const { refresh, ai } = state.status;
    $('#status').innerHTML = `
      <span><span class="dot ${refresh.running ? 'busy' : 'on'}"></span>${refresh.running ? esc(refresh.progress || 'Refreshing…') : `Last refresh ${ago(refresh.last_refresh)}`}</span>
      <span title="${esc(ai.help || '')}"><span class="dot ${ai.provider === 'none' ? '' : 'on'}"></span>Claude: ${ai.provider === 'none' ? 'not connected' : ai.provider === 'api' ? 'API' : 'Claude Code'}</span>`;
    $('#refreshAll').disabled = refresh.running;
    return state.status;
  } catch { /* server restarting */ }
}

async function loadApps() {
  state.apps = await api('/apps');
  const cur = currentRoute().id;
  $('#appList').innerHTML = state.apps.map((a) => `
    <li><a href="#/app/${a.id}" class="${a.id === cur ? 'active' : ''}">
      ${iconImg(a.icon)}
      <div class="meta"><div class="name">${esc(a.name)}</div>
      <div class="small muted">${a.store === 'ios' ? 'iOS' : 'Android'} · ${a.country.toUpperCase()} · ${a.keyword_count} kw</div></div>
    </a></li>`).join('') || '<li class="muted small" style="padding:8px">No apps yet</li>';
}

// Poll while a refresh is running, then reload the view.
let pollTimer;
async function pollRefresh() {
  clearTimeout(pollTimer);
  const s = await loadStatus();
  if (s?.refresh.running) pollTimer = setTimeout(pollRefresh, 2500);
  else { await loadApps(); render(); }
}

// ---- routing ------------------------------------------------------------------

function currentRoute() {
  const [, kind, id, tab] = location.hash.split('/');
  return { kind: kind || '', id: id ? Number(id) : null, tab: tab || 'keywords' };
}

function destroyCharts() {
  state.charts.forEach((c) => c.destroy());
  state.charts = [];
}

async function render() {
  destroyCharts();
  const r = currentRoute();
  document.querySelectorAll('#appList a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === `#/app/${r.id}`));
  const main = $('#main');
  try {
    if (r.kind === 'app' && r.id) await renderApp(main, r.id, r.tab);
    else await renderHome(main);
  } catch (e) {
    main.innerHTML = `<div class="empty"><h2>Something went wrong</h2><p>${esc(e.message)}</p></div>`;
  }
}

// ---- home -----------------------------------------------------------------------

async function renderHome(main) {
  if (!state.apps.length) {
    main.innerHTML = `<div class="empty">
      <h2>Track your first app</h2>
      <p>Paste an App Store or Google Play link. Then add the keywords you care about and the tracker records where you rank every day.</p>
      <button class="btn primary" id="emptyAdd">+ Add an app</button></div>`;
    $('#emptyAdd').onclick = () => openAddApp();
    return;
  }
  const rows = await Promise.all(state.apps.map(async (a) => ({ a, kws: await api(`/apps/${a.id}/keywords`) })));
  main.innerHTML = `<div class="stack">
    <h2>Overview</h2>
    <div class="card table-wrap"><table>
      <thead><tr><th>App</th><th>Rating</th><th>Keywords</th><th>Top 10</th><th>Top 50</th><th>Up (7d)</th><th>Down (7d)</th><th>Updated</th></tr></thead>
      <tbody>${rows.map(({ a, kws }) => {
        const moved = (k) => (k.rank_7d_at ? (k.rank_7d ?? 999) - (k.rank ?? 999) : 0);
        const up = kws.filter((k) => moved(k) > 0).length;
        const down = kws.filter((k) => moved(k) < 0).length;
        return `<tr>
          <td><a href="#/app/${a.id}" class="row" style="color:var(--text);flex-wrap:nowrap">${iconImg(a.icon, 'sm')} <b>${esc(a.name)}</b> ${storeBadge(a.store)}</a></td>
          <td class="num">${a.rating ? `${a.rating.toFixed(2)} <span class="muted small">(${fmt(a.rating_count)})</span>` : '–'}</td>
          <td class="num">${kws.length}</td>
          <td class="num">${kws.filter((k) => k.rank && k.rank <= 10).length}</td>
          <td class="num">${kws.filter((k) => k.rank && k.rank <= 50).length}</td>
          <td class="num delta up">${up || ''}</td>
          <td class="num delta down">${down || ''}</td>
          <td class="small muted">${ago(a.last_fetched)}</td></tr>`;
      }).join('')}</tbody></table></div>
    <div class="card">
      <h3>Biggest moves this week</h3>
      <div class="table-wrap"><table><tbody>${rows.flatMap(({ a, kws }) => kws.filter((k) => k.rank_7d_at).map((k) => ({ a, k, d: (k.rank_7d ?? 251) - (k.rank ?? 251) })))
        .filter((x) => x.d)
        .sort((x, y) => Math.abs(y.d) - Math.abs(x.d)).slice(0, 10)
        .map(({ a, k }) => `<tr><td>${esc(k.term)}</td><td class="small muted">${esc(a.name)} ${storeBadge(a.store)}</td><td>${rankCell(k.rank, k.checked_depth)}</td><td>${deltaCell(k.rank, k.rank_7d)}</td></tr>`).join('')
        || '<tr><td class="muted">Rank changes show up here after a week of daily checks.</td></tr>'}</tbody></table></div>
    </div></div>`;
}

// ---- app page ------------------------------------------------------------------

async function renderApp(main, id, tab) {
  const app = await api(`/apps/${id}`);
  const s = app.snapshot || {};
  const tabs = [['keywords', 'Keywords'], ['competitors', 'Competitors'], ['reviews', 'Reviews'], ['history', 'History'], ['claude', 'Claude']];
  main.innerHTML = `
    <div class="card">
      <div class="app-head">
        ${iconImg(app.icon, 'lg')}
        <div style="min-width:0">
          <h1>${esc(s.title || app.name)}</h1>
          <div class="sub">${esc(s.subtitle || '')}</div>
          <div class="row small muted" style="margin-top:6px">${storeBadge(app.store)} <span>${app.country.toUpperCase()}</span> <span>${esc(app.developer || '')}</span>
            ${app.url ? `<a href="${esc(app.url)}" target="_blank" rel="noopener">Store page ↗</a>` : ''}</div>
        </div>
        <div class="spacer"></div>
        <div class="row">
          <button class="btn" id="refreshApp">Refresh</button>
          <button class="btn ghost" id="deleteApp" title="Stop tracking this app">Remove</button>
        </div>
      </div>
      <div class="kpis">
        <div class="kpi"><div class="label">Rating</div><div class="value">${s.rating ? s.rating.toFixed(2) : '–'} <span class="stars small">${stars(s.rating)}</span></div></div>
        <div class="kpi"><div class="label">Ratings</div><div class="value num">${fmt(s.rating_count)}</div></div>
        ${s.installs ? `<div class="kpi"><div class="label">Installs</div><div class="value">${esc(s.installs)}</div></div>` : ''}
        <div class="kpi"><div class="label">Version</div><div class="value">${esc(s.version || '–')}</div></div>
        <div class="kpi"><div class="label">Keywords</div><div class="value" id="kpiKw">–</div></div>
        <div class="kpi"><div class="label">In top 10</div><div class="value" id="kpiTop">–</div></div>
      </div>
    </div>
    <nav class="tabs">${tabs.map(([k, l]) => `<a href="#/app/${id}/${k}" class="${k === tab ? 'active' : ''}">${l}</a>`).join('')}</nav>
    <section id="tab"></section>`;

  $('#refreshApp').onclick = async () => {
    await api(`/apps/${id}/refresh`, { method: 'POST' });
    toast('Refreshing… this takes a moment per keyword');
    pollRefresh();
  };
  $('#deleteApp').onclick = async () => {
    if (!confirm(`Stop tracking ${app.name}? This deletes its history, keywords and competitors.`)) return;
    await api(`/apps/${id}`, { method: 'DELETE' });
    location.hash = '#/';
    await loadApps();
  };

  api(`/apps/${id}/keywords`).then((kws) => {
    $('#kpiKw').textContent = kws.length;
    $('#kpiTop').textContent = kws.filter((k) => k.rank && k.rank <= 10).length;
  }).catch(() => {});

  const el = $('#tab');
  const fn = { keywords: tabKeywords, competitors: tabCompetitors, reviews: tabReviews, history: tabHistory, claude: tabClaude }[tab] || tabKeywords;
  await fn(el, app);
}

// ---- keywords tab ----------------------------------------------------------------

const kwSort = { key: 'rank', dir: 1 };

async function tabKeywords(el, app) {
  const [kws, comps] = await Promise.all([api(`/apps/${app.id}/keywords`), api(`/apps/${app.id}/competitors`)]);

  const sortVal = (k, key) => {
    const v = k[key];
    if (key === 'term') return v;
    if (v == null) return key === 'rank' ? 9999 : -1;
    return v;
  };
  const sorted = [...kws].sort((a, b) => {
    const x = sortVal(a, kwSort.key), y = sortVal(b, kwSort.key);
    return (x > y ? 1 : x < y ? -1 : 0) * kwSort.dir;
  });
  const th = (key, label, title = '') => `<th class="sortable" data-sort="${key}" title="${title}">${label}${kwSort.key === key ? (kwSort.dir > 0 ? ' ↑' : ' ↓') : ''}</th>`;

  el.innerHTML = `<div class="stack">
    <div class="card">
      <div class="row">
        <textarea id="newKw" rows="1" placeholder="Add keywords: comma or newline separated, e.g. couple games, date night ideas" style="flex:1;min-width:240px"></textarea>
        <button class="btn primary" id="addKw">Track</button>
        <button class="btn" id="ideasBtn" title="Ideas from store autocomplete and competitor metadata (no AI)">Ideas</button>
      </div>
      <div id="ideas"></div>
    </div>
    ${kws.length ? `<div class="grid-2">
      <div class="card table-wrap" style="padding:6px 6px 0">
        <table><thead><tr>
          ${th('term', 'Keyword')}${th('rank', 'Rank')}<th title="Change since previous check / 7 days ago">Δ / 7d</th>
          ${th('popularity', 'Pop.', 'Estimated search popularity (0-100) from store autocomplete')}
          ${th('difficulty', 'Diff.', 'How hard it is to rank: strength of the current top 10 (0-100)')}
          ${comps.length ? '<th title="Best-ranked competitor">Comp. best</th>' : ''}<th></th>
        </tr></thead>
        <tbody>${sorted.map((k) => {
          const cr = Object.entries(k.competitor_ranks || {}).filter(([, r]) => r != null).sort((a, b) => a[1] - b[1])[0];
          const cname = cr ? comps.find((c) => c.id === Number(cr[0]))?.name : null;
          return `<tr data-id="${k.id}">
            <td class="term">${esc(k.term)}</td>
            <td>${rankCell(k.rank, k.checked_depth)}</td>
            <td>${deltaCell(k.rank, k.prev_at ? k.prev_rank : undefined) || '<span class="muted small">–</span>'} <span class="small muted">/</span> ${deltaCell(k.rank, k.rank_7d_at ? k.rank_7d : undefined) || '<span class="muted small">–</span>'}</td>
            <td>${k.popularity == null ? `<button class="btn small ghost" data-pop="${k.id}" title="Estimate popularity">estimate</button>` : meter(k.popularity)}</td>
            <td>${meter(k.difficulty, 'diff')}</td>
            ${comps.length ? `<td class="small">${cr ? `<b>${cr[1]}</b> <span class="muted">${esc((cname || '').slice(0, 18))}</span>` : '<span class="muted">–</span>'}</td>` : ''}
            <td style="white-space:nowrap;text-align:right">
              <button class="btn small ghost" data-check="${k.id}" title="Re-check rank now">↻</button>
              <button class="btn small ghost" data-del="${k.id}" title="Stop tracking">✕</button></td></tr>`;
        }).join('')}</tbody></table>
        <p class="small muted" style="padding:4px 8px">Rank = position in ${app.store === 'ios' ? 'App Store' : 'Google Play'} search (${app.country.toUpperCase()}), checked up to ${app.store === 'ios' ? 200 : 250} results. Pop. and Diff. are estimates.</p>
      </div>
      <div class="card" id="kwDetail"><p class="muted">Select a keyword to see its rank history and who's in the top 10.</p></div>
    </div>` : `<div class="empty"><h2>No keywords yet</h2><p>Add the search terms you want to rank for. Not sure? Try <b>Ideas</b>, or ask Claude in the Claude tab.</p></div>`}
  </div>`;

  const addTerms = async (terms, btn) => busy(btn, async () => {
    const r = await api(`/apps/${app.id}/keywords`, { body: { terms } });
    toast(`Tracking ${r.added} new keyword${r.added === 1 ? '' : 's'}`);
    await loadApps();
    render();
  });
  $('#addKw').onclick = (e) => { const v = $('#newKw').value.trim(); if (v) addTerms(v, e.currentTarget); };
  $('#newKw').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#addKw').click(); } };
  $('#ideasBtn').onclick = (e) => busy(e.currentTarget, async () => {
    const ideas = await api(`/apps/${app.id}/keyword-ideas`);
    $('#ideas').innerHTML = ideas.length ? `<p class="small muted" style="margin:12px 0 8px">Click + to track. From store autocomplete${comps.length ? ' and competitor titles' : ''}.</p>
      <div class="chips">${ideas.map((i) => `<span class="chip" title="${esc(i.sources.join(', '))}">${esc(i.term)} <button data-idea="${esc(i.term)}">+</button></span>`).join('')}</div>`
      : '<p class="small muted">No ideas yet. Track a few keywords or add competitors first.</p>';
    $('#ideas').querySelectorAll('[data-idea]').forEach((b) => { b.onclick = () => addTerms([b.dataset.idea], b); });
  });

  el.querySelectorAll('th[data-sort]').forEach((t) => { t.onclick = () => {
    const key = t.dataset.sort;
    kwSort.dir = kwSort.key === key ? -kwSort.dir : (key === 'popularity' ? -1 : 1);
    kwSort.key = key;
    tabKeywords(el, app);
  }; });
  el.querySelectorAll('[data-del]').forEach((b) => { b.onclick = async (e) => {
    e.stopPropagation();
    const k = kws.find((x) => x.id === Number(b.dataset.del));
    if (!confirm(`Stop tracking "${k.term}"?`)) return;
    await api(`/keywords/${k.id}`, { method: 'DELETE' });
    tabKeywords(el, app);
  }; });
  el.querySelectorAll('[data-check]').forEach((b) => { b.onclick = (e) => { e.stopPropagation(); busy(b, async () => { await api(`/keywords/${b.dataset.check}/check`, { method: 'POST' }); tabKeywords(el, app); }); }; });
  el.querySelectorAll('[data-pop]').forEach((b) => { b.onclick = (e) => { e.stopPropagation(); busy(b, async () => { await api(`/keywords/${b.dataset.pop}/popularity`, { method: 'POST' }); tabKeywords(el, app); }); }; });
  el.querySelectorAll('tbody tr[data-id]').forEach((tr) => { tr.onclick = () => {
    el.querySelectorAll('tr.selected').forEach((x) => x.classList.remove('selected'));
    tr.classList.add('selected');
    showKeywordDetail(app, kws.find((k) => k.id === Number(tr.dataset.id)));
  }; });
  if (sorted[0]) el.querySelector('tbody tr[data-id]')?.click();
}

async function showKeywordDetail(app, kw) {
  const box = $('#kwDetail');
  const [hist, top] = await Promise.all([api(`/keywords/${kw.id}/history?days=180`), api(`/keywords/${kw.id}/top`)]);
  destroyCharts();
  box.innerHTML = `<div class="row"><h3>“${esc(kw.term)}”</h3><span class="spacer"></span><span class="small muted">checked ${ago(kw.checked_at)}</span></div>
    <div class="chart-box" style="height:200px;margin:10px 0 14px"><canvas id="rankChart"></canvas></div>
    <h3 style="margin-bottom:6px">Top 10 right now</h3>
    <ol class="top-list">${(top.top_apps || []).map((a, i) => `<li>
      <span class="pos">${i + 1}</span>${iconImg(a.icon, 'sm')}
      <div class="t"><div class="${a.id === app.store_id ? 'mine' : ''}">${esc(a.name)}</div><div class="small muted">${esc(a.developer || '')}</div></div>
      <span class="small muted num" title="Ratings">${a.ratingCount != null ? fmt(a.ratingCount) : ''} ${a.rating ? `★${Number(a.rating).toFixed(1)}` : ''}</span></li>`).join('')}</ol>`;
  const css = getComputedStyle(document.documentElement);
  const color = css.getPropertyValue('--accent').trim();
  const grid = css.getPropertyValue('--border').trim();
  const muted = css.getPropertyValue('--muted').trim();
  const depth = kw.checked_depth || 200;
  state.charts.push(new Chart($('#rankChart'), {
    type: 'line',
    data: {
      labels: hist.map((h) => h.checked_at.slice(5, 10)),
      datasets: [{ label: 'Rank', data: hist.map((h) => h.rank), borderColor: color, backgroundColor: color, spanGaps: false, tension: 0.2, pointRadius: hist.length > 40 ? 0 : 3 }],
    },
    options: {
      maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => (c.raw == null ? `Not in top ${depth}` : `#${c.raw}`) } } },
      scales: {
        y: { reverse: true, min: 0, suggestedMax: Math.min(depth, Math.max(10, ...hist.map((h) => h.rank || 0)) + 5), ticks: { color: muted, precision: 0, callback: (v) => (v === 0 ? '' : v) }, grid: { color: grid } },
        x: { ticks: { color: muted, maxTicksLimit: 8 }, grid: { display: false } },
      },
    },
  }));
}

// ---- competitors tab -------------------------------------------------------------

async function tabCompetitors(el, app) {
  const [comps, kws] = await Promise.all([api(`/apps/${app.id}/competitors`), api(`/apps/${app.id}/keywords`)]);
  const mine = app.snapshot || {};
  el.innerHTML = `<div class="stack">
    <div class="row"><h2>Competitors</h2><span class="spacer"></span><button class="btn primary" id="addComp">+ Add competitor</button></div>
    ${comps.length ? `
    <div class="card table-wrap"><table>
      <thead><tr><th>App</th><th>${app.store === 'ios' ? 'Subtitle' : 'Short description'}</th><th>Rating</th><th>Ratings</th>${app.store === 'android' ? '<th>Installs</th>' : ''}<th>Version</th><th></th></tr></thead>
      <tbody>
        <tr style="background:var(--accent-soft)"><td><div class="row" style="flex-wrap:nowrap">${iconImg(app.icon, 'sm')}<b>${esc(mine.title || app.name)}</b> <span class="badge">you</span></div></td>
          <td class="small">${esc(mine.subtitle || '')}</td><td class="num">${mine.rating?.toFixed(2) ?? '–'}</td><td class="num">${fmt(mine.rating_count)}</td>${app.store === 'android' ? `<td>${esc(mine.installs || '')}</td>` : ''}<td>${esc(mine.version || '')}</td><td></td></tr>
        ${comps.map((c) => `<tr><td><div class="row" style="flex-wrap:nowrap">${iconImg(c.icon, 'sm')}<a href="${esc(c.url)}" target="_blank" rel="noopener" style="color:var(--text)">${esc(c.title || c.name)}</a></div></td>
          <td class="small">${esc(c.subtitle || '')}</td><td class="num">${c.rating?.toFixed(2) ?? '–'}</td><td class="num">${fmt(c.rating_count)}</td>${app.store === 'android' ? `<td>${esc(c.installs || '')}</td>` : ''}<td>${esc(c.version || '')}</td>
          <td><button class="btn small ghost" data-del="${c.id}" title="Remove competitor">✕</button></td></tr>`).join('')}
      </tbody></table></div>
    ${kws.length ? `<div class="card table-wrap"><h3 style="margin-bottom:8px">Keyword ranks: you vs competitors</h3><table>
      <thead><tr><th>Keyword</th><th>You</th>${comps.map((c) => `<th title="${esc(c.name)}">${esc((c.name || '').slice(0, 14))}</th>`).join('')}</tr></thead>
      <tbody>${kws.map((k) => `<tr><td>${esc(k.term)}</td><td>${rankCell(k.rank, k.checked_depth)}</td>${comps.map((c) => {
        const r = k.competitor_ranks?.[c.id];
        const better = r != null && (k.rank == null || r < k.rank);
        return `<td>${r === undefined ? '<span class="muted small">next check</span>' : `<span style="${better ? 'color:var(--bad);font-weight:650' : ''}">${r ?? '<span class="muted">–</span>'}</span>`}</td>`;
      }).join('')}</tr>`).join('')}</tbody></table>
      <p class="small muted">Red = competitor outranks you. Competitor ranks are captured on each rank check.</p></div>` : ''}
    ` : `<div class="empty"><h2>No competitors yet</h2><p>Add the apps you compete with to compare ratings and metadata, see who outranks you per keyword, and feed better context to Claude.</p></div>`}
  </div>`;
  $('#addComp').onclick = () => openAddApp({ competitorOf: app });
  el.querySelectorAll('[data-del]').forEach((b) => { b.onclick = async () => {
    if (!confirm('Remove this competitor?')) return;
    await api(`/apps/${b.dataset.del}`, { method: 'DELETE' });
    tabCompetitors(el, app);
  }; });
}

// ---- reviews tab -----------------------------------------------------------------

async function tabReviews(el, app, maxRating = 5) {
  const { stats, reviews } = await api(`/apps/${app.id}/reviews?limit=200&max_rating=${maxRating}`);
  const total = stats.reduce((s, x) => s + x.n, 0);
  const byStar = Object.fromEntries(stats.map((s) => [s.rating, s.n]));
  el.innerHTML = `<div class="grid-2">
    <div class="card">
      <div class="row"><h2>Recent reviews</h2><span class="spacer"></span>
        <select id="ratingFilter">${[5, 4, 3, 2, 1].map((n) => `<option value="${n}" ${n === maxRating ? 'selected' : ''}>${n === 5 ? 'All ratings' : `${n}★ and below`}</option>`).join('')}</select></div>
      ${reviews.map((r) => `<div class="review">
        <div class="row"><span class="stars">${stars(r.rating)}</span><span class="title">${esc(r.title || '')}</span><span class="spacer"></span>
        <span class="small muted">${esc(r.author || '')} · v${esc(r.version || '?')} · ${esc((r.reviewed_at || '').slice(0, 10))}</span></div>
        <p>${esc(r.body || '')}</p></div>`).join('') || '<p class="muted">No reviews stored yet. They are fetched on each refresh.</p>'}
    </div>
    <div class="stack">
      <div class="card"><h3 style="margin-bottom:10px">Stored reviews (${fmt(total)})</h3>
        <div class="dist">${[5, 4, 3, 2, 1].map((n) => `<span class="small">${n}★</span><div class="track"><div class="fill" style="width:${total ? ((byStar[n] || 0) / total) * 100 : 0}%"></div></div><span class="small muted num">${byStar[n] || 0}</span>`).join('')}</div>
        <p class="small muted">The stores only expose recent reviews (Apple: last ~500, Play: newest ~150 per fetch), so history builds up as the tracker runs.</p></div>
      <div class="card"><h3>Want the gist?</h3><p class="small muted">Claude can summarise complaints, praise and feature requests.</p>
        <a class="btn" href="#/app/${app.id}/claude">Analyse with Claude →</a></div>
    </div></div>`;
  $('#ratingFilter').onchange = (e) => tabReviews(el, app, Number(e.target.value));
}

// ---- history tab -----------------------------------------------------------------

async function tabHistory(el, app) {
  const [mine, comps] = await Promise.all([api(`/apps/${app.id}/history`), api(`/apps/${app.id}/competitors`)]);
  const snaps = mine.reverse(); // oldest first
  const fields = [['title', 'Title'], ['subtitle', app.store === 'ios' ? 'Subtitle' : 'Short description'], ['version', 'Version'], ['genre', 'Category'], ['price', 'Price'], ['screenshots', 'Screenshots'], ['description', 'Description']];
  const diff = (list, who) => {
    const out = [];
    for (let i = 1; i < list.length; i++) {
      for (const [f, label] of fields) {
        const a = list[i - 1][f], b = list[i][f];
        if (a != null && b != null && String(a) !== String(b)) out.push({ at: list[i].fetched_at, who, label, a, b, long: f === 'description' });
      }
    }
    return out;
  };
  const compHist = await Promise.all(comps.map(async (c) => diff((await api(`/apps/${c.id}/history`)).reverse(), c.title || c.name)));
  const changes = [...diff(snaps, null), ...compHist.flat()].sort((x, y) => (x.at < y.at ? -1 : 1));
  // One point per day for the chart.
  const daily = new Map();
  for (const s of snaps) daily.set(s.fetched_at.slice(0, 10), s);
  const pts = [...daily.entries()];
  el.innerHTML = `<div class="grid-2">
    <div class="card"><h3>Rating & rating count</h3><div class="chart-box"><canvas id="ratingChart"></canvas></div>
      ${pts.length < 2 ? '<p class="small muted">The chart fills in as daily snapshots accumulate.</p>' : ''}</div>
    <div class="card"><h3 style="margin-bottom:4px">Metadata changes</h3>
      ${changes.reverse().map((c) => `<div class="change"><div class="field">${c.who ? `${esc(c.who)} · ` : ''}${c.label} · ${esc(c.at.slice(0, 10))}</div>
        ${c.long ? '<div class="small muted">Description updated</div>' : `<div><del>${esc(c.a)}</del> → <ins>${esc(c.b)}</ins></div>`}</div>`).join('')
        || '<p class="small muted">No changes recorded yet. Every refresh snapshots the listing, so title, subtitle and version changes (yours and competitors\') show up here.</p>'}
    </div></div>`;
  const css = getComputedStyle(document.documentElement);
  const accent = css.getPropertyValue('--accent').trim(), muted = css.getPropertyValue('--muted').trim(), grid = css.getPropertyValue('--border').trim();
  state.charts.push(new Chart($('#ratingChart'), {
    type: 'line',
    data: {
      labels: pts.map(([d]) => d.slice(5)),
      datasets: [
        { label: 'Rating', data: pts.map(([, s]) => s.rating), borderColor: '#f59e0b', backgroundColor: '#f59e0b', yAxisID: 'y', tension: 0.2 },
        { label: 'Ratings', data: pts.map(([, s]) => s.rating_count), borderColor: accent, backgroundColor: accent, yAxisID: 'y1', tension: 0.2 },
      ],
    },
    options: {
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { labels: { color: muted, boxWidth: 10 } } },
      scales: {
        y: { position: 'left', suggestedMin: 3, suggestedMax: 5, ticks: { color: muted }, grid: { color: grid } },
        y1: { position: 'right', ticks: { color: muted, precision: 0 }, grid: { display: false } },
        x: { ticks: { color: muted, maxTicksLimit: 8 }, grid: { display: false } },
      },
    },
  }));
}

// ---- Claude tab --------------------------------------------------------------------

async function tabClaude(el, app) {
  const ai = state.status?.ai || (await loadStatus())?.ai;
  const runs = await api(`/apps/${app.id}/ai`);
  const label = { keywords: 'Keyword suggestions', metadata: 'Metadata rewrite', reviews: 'Review analysis', ask: 'Question' };
  el.innerHTML = `<div class="stack">
    ${ai?.provider === 'none' ? `<div class="card" style="border-color:var(--warn)"><b>Claude isn't connected.</b> <span class="muted">${esc(ai.help)}</span></div>` : `<p class="small muted" style="margin:0">Using ${ai?.provider === 'api' ? `the Anthropic API (${esc(ai.model)})` : 'your Claude Code login'}. Claude sees this app's metadata, keywords, competitors and recent reviews.</p>`}
    <div class="ai-actions">
      <button class="btn ai-action" data-task="keywords"><b>Suggest keywords</b><span>20 new terms worth tracking, one click to add</span></button>
      <button class="btn ai-action" data-task="metadata"><b>Optimise metadata</b><span>Title / ${app.store === 'ios' ? 'subtitle / keyword field' : 'short description'} options</span></button>
      <button class="btn ai-action" data-task="reviews"><b>Analyse reviews</b><span>Complaints, praise, feature requests</span></button>
    </div>
    <div class="card"><div class="row">
      <input type="text" id="question" placeholder="Ask anything, e.g. “Why did I drop for couple games?” or “Which keywords should I drop?”" style="flex:1;min-width:240px">
      <button class="btn primary" id="askBtn">Ask Claude</button></div></div>
    <div class="card" id="aiOut" hidden></div>
    ${runs.length ? `<div class="card"><h3>Earlier results</h3>${runs.map((r) => `<details class="run"><summary>${label[r.kind] || r.kind}${r.input ? `: “${esc(r.input.slice(0, 80))}”` : ''} · ${ago(r.created_at)}</summary>
      <div class="md">${r.kind === 'keywords' ? keywordList(JSON.parse(r.output || '{}'), app, false) : md(r.output)}</div></details>`).join('')}</div>` : ''}
  </div>`;

  const out = $('#aiOut');
  const run = (task, btn, question) => busy(btn, async () => {
    out.hidden = false;
    out.innerHTML = '<p class="muted"><span class="spinner"></span> Claude is thinking. This can take up to a minute.</p>';
    try {
      const { result } = await api(`/apps/${app.id}/ai/${task}`, { body: { question } });
      out.innerHTML = task === 'keywords' ? keywordList(result, app, true) : `<div class="md">${md(result)}</div>`;
      wireKeywordAdds(out, app);
    } catch (e) {
      out.innerHTML = `<p style="color:var(--bad)">${esc(e.message)}</p>`;
    }
  });
  el.querySelectorAll('[data-task]').forEach((b) => { b.onclick = () => run(b.dataset.task, b); });
  $('#askBtn').onclick = (e) => { const v = $('#question').value.trim(); if (v) run('ask', e.currentTarget, v); };
  $('#question').onkeydown = (e) => { if (e.key === 'Enter') $('#askBtn').click(); };
  wireKeywordAdds(el, app);
}

function keywordList(result, app, fresh) {
  const list = result?.keywords || [];
  const pr = { high: 0, medium: 1, low: 2 };
  return `${fresh ? '<div class="row"><h3>Suggested keywords</h3><span class="spacer"></span><button class="btn small" data-addall>Track all high priority</button></div>' : ''}
    <table><tbody>${[...list].sort((a, b) => pr[a.priority] - pr[b.priority]).map((k) => `<tr>
      <td><b>${esc(k.term)}</b></td><td><span class="badge">${esc(k.priority)}</span></td><td class="small muted">${esc(k.reason)}</td>
      <td><button class="btn small" data-addkw="${esc(k.term)}">+ Track</button></td></tr>`).join('')}</tbody></table>`;
}

function wireKeywordAdds(root, app) {
  root.querySelectorAll('[data-addkw]').forEach((b) => { b.onclick = () => busy(b, async () => {
    await api(`/apps/${app.id}/keywords`, { body: { terms: [b.dataset.addkw] } });
    b.textContent = '✓ Tracking';
    b.disabled = true;
    loadApps();
  }); });
  root.querySelectorAll('[data-addall]').forEach((b) => { b.onclick = () => busy(b, async () => {
    const terms = [...root.querySelectorAll('tr')].filter((tr) => tr.querySelector('.badge')?.textContent === 'high').map((tr) => tr.querySelector('[data-addkw]').dataset.addkw);
    const r = await api(`/apps/${app.id}/keywords`, { body: { terms } });
    toast(`Tracking ${r.added} keywords`);
    loadApps();
  }); });
}

// ---- add app / competitor modal -------------------------------------------------

function openAddApp({ competitorOf } = {}) {
  const dlg = $('#modal');
  const form = $('#modalForm');
  const lockedStore = competitorOf?.store;
  form.innerHTML = `
    <h2>${competitorOf ? `Add a competitor to ${esc(competitorOf.name)}` : 'Track an app'}</h2>
    <div><label>Store link, App Store ID or Play package name</label>
      <div class="row" style="margin-top:4px"><input type="text" id="appInput" placeholder="https://apps.apple.com/us/app/…/id123456789" style="flex:1">
      ${competitorOf ? '' : `<select id="appCountry">${COUNTRIES.map((c) => `<option>${c}</option>`).join('')}</select>`}
      <button class="btn primary" id="appAdd" type="button">Add</button></div>
      ${competitorOf ? '' : '<div class="small muted" style="margin-top:4px">Country = the store you want to track rankings in. Add the app again for another country.</div>'}</div>
    <div><label>…or search by name</label>
      <div class="row" style="margin-top:4px">
        <input type="text" id="appSearch" placeholder="App name" style="flex:1">
        <select id="appStore" ${lockedStore ? 'disabled' : ''}><option value="ios" ${lockedStore === 'ios' ? 'selected' : ''}>App Store</option><option value="android" ${lockedStore === 'android' ? 'selected' : ''}>Google Play</option></select>
        <button class="btn" id="appSearchBtn" type="button">Search</button></div></div>
    <div class="results" id="appResults" hidden></div>
    <div class="row"><span class="spacer"></span><button class="btn ghost" value="cancel">Close</button></div>`;
  const country = () => competitorOf?.country || $('#appCountry').value;
  const add = (input, store, btn) => busy(btn, async () => {
    const body = { input, store, country: country() };
    const created = competitorOf ? await api(`/apps/${competitorOf.id}/competitors`, { body }) : await api('/apps', { body });
    dlg.close();
    toast(`Added ${created.name}`);
    await loadApps();
    if (!competitorOf) location.hash = `#/app/${created.id}/keywords`; else render();
  });
  $('#appAdd').onclick = (e) => { const v = $('#appInput').value.trim(); if (v) add(v, lockedStore, e.currentTarget); };
  $('#appInput').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#appAdd').click(); } };
  $('#appSearch').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#appSearchBtn').click(); } };
  $('#appSearchBtn').onclick = (e) => busy(e.currentTarget, async () => {
    const term = $('#appSearch').value.trim();
    if (!term) return;
    const store = lockedStore || $('#appStore').value;
    const results = await api(`/search?store=${store}&country=${country()}&term=${encodeURIComponent(term)}`);
    const box = $('#appResults');
    box.hidden = false;
    box.innerHTML = results.map((r) => `<button type="button" data-id="${esc(r.id)}">${iconImg(r.icon, 'sm')}<div style="flex:1;min-width:0"><div>${esc(r.name)}</div><div class="small muted">${esc(r.developer || '')}</div></div><span class="small muted">${r.ratingCount != null ? fmt(r.ratingCount) : ''}</span></button>`).join('') || '<p class="muted" style="padding:10px">No results</p>';
    box.querySelectorAll('button[data-id]').forEach((b) => { b.onclick = () => add(b.dataset.id, store, b); });
  });
  dlg.showModal();
  $('#appInput').focus();
}

// ---- boot --------------------------------------------------------------------------

$('#addAppBtn').onclick = () => openAddApp();
$('#refreshAll').onclick = async () => {
  await api('/refresh', { method: 'POST' });
  toast('Refreshing all apps…');
  pollRefresh();
};
window.addEventListener('hashchange', render);

await loadStatus();
await loadApps();
await render();
if (state.status?.refresh.running) pollRefresh();
setInterval(loadStatus, 60_000);
