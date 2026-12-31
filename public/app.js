// ASO Tracker front-end: vanilla JS, hash routing, no build step.
// Routes: #/                         overview of every app × platform × country
//         #/app/:id/:tab/:store/:cc  one app, on one platform, in one country
//         (the performance tab also takes "all" for both platforms and for every country together)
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
const md = (text) => window.marked.parse(esc(text || '').replace(/&gt;/g, '>')); // markdown, but no raw HTML
const STORE = { ios: 'App Store', android: 'Google Play' };
const COUNTRIES = {
  us: 'United States', gb: 'United Kingdom', ca: 'Canada', au: 'Australia', nz: 'New Zealand', ie: 'Ireland',
  de: 'Germany', fr: 'France', es: 'Spain', it: 'Italy', nl: 'Netherlands', se: 'Sweden', no: 'Norway', dk: 'Denmark',
  fi: 'Finland', pl: 'Poland', pt: 'Portugal', ch: 'Switzerland', at: 'Austria', be: 'Belgium', br: 'Brazil',
  mx: 'Mexico', ar: 'Argentina', in: 'India', jp: 'Japan', kr: 'South Korea', sg: 'Singapore', ph: 'Philippines',
  my: 'Malaysia', id: 'Indonesia', th: 'Thailand', za: 'South Africa', ae: 'UAE', sa: 'Saudi Arabia', tr: 'Turkey',
};
const flag = (cc) => cc.toUpperCase().replace(/./g, (ch) => String.fromCodePoint(127397 + ch.charCodeAt(0)));
const ccLabel = (cc) => (cc === 'all' ? '🌍 All' : `${flag(cc)} ${cc.toUpperCase()}`);
const local = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};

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
  toastTimer = setTimeout(() => { t.hidden = true; }, error ? 7000 : 3000);
}

async function busy(btn, fn) {
  const label = btn?.innerHTML;
  if (btn) { btn.disabled = true; btn.innerHTML = btn.closest('.chip') ? '<span class="spinner"></span>' : `<span class="spinner"></span> ${label}`; }
  try { return await fn(); } catch (e) { toast(e.message, true); } finally { if (btn?.isConnected) { btn.disabled = false; btn.innerHTML = label; } }
}

const storeBadge = (s) => `<span class="badge ${s}">${STORE[s]}</span>`;
// Falls back to a blank tile if the store's image server can't be reached.
const iconImg = (src, cls = '') => (src ? `<img class="icon ${cls}" src="${esc(src)}" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:this.className}))">` : `<div class="icon ${cls}"></div>`);
const stars = (r) => (r ? '★'.repeat(Math.round(r)) + '☆'.repeat(5 - Math.round(r)) : '');
const rankCell = (r, depth) => (r == null ? `<span class="muted" title="Not in the top ${depth || ''} results">–</span>` : `<span class="rank ${r <= 10 ? 'top10' : ''}">${r}</span>`);
function deltaCell(now, before) {
  if (before === undefined) return '';
  if (now == null && before == null) return '<span class="delta muted">=</span>';
  if (before == null) return '<span class="delta up">new</span>';
  if (now == null) return '<span class="delta down">out</span>';
  const d = before - now;
  if (!d) return '<span class="delta muted">=</span>';
  return `<span class="delta ${d > 0 ? 'up' : 'down'}">${d > 0 ? '▲' : '▼'}${Math.abs(d)}</span>`;
}
const meter = (v, cls = '') => (v == null ? '<span class="muted small">–</span>' : `<div class="meter ${cls}"><div class="track"><div class="fill" style="width:${v}%"></div></div><span>${v}</span></div>`);
const ktok = (n) => (n == null ? '?' : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
const tokens = (r) => (r?.input_tokens != null ? `${ktok(r.input_tokens)} in · ${ktok(r.output_tokens)} out tokens` : '');
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// ---- state + status bar -------------------------------------------------------

const state = { apps: [], status: null, charts: [] };

async function loadStatus() {
  try {
    state.status = await api('/status');
    const { refresh, ai, google } = state.status;
    $('#status').innerHTML = `
      <span><span class="dot ${refresh.running ? 'busy' : 'on'}"></span>${refresh.running ? esc(refresh.progress || 'Refreshing…') : `Last refresh ${ago(refresh.last_refresh)}`}</span>
      <span title="${esc(ai.help || '')}"><span class="dot ${ai.provider === 'none' ? '' : 'on'}"></span>Claude: ${ai.provider === 'none' ? 'not connected' : ai.provider === 'api' ? 'API' : 'Claude Code'}</span>
      ${google.connected ? `<span><span class="dot ${google.syncing ? 'busy' : google.expired ? '' : 'on'}"></span>Google: ${google.expired ? 'signed out' : 'connected'}</span>` : ''}`;
    $('#refreshAll').disabled = refresh.running;
    return state.status;
  } catch { return null; /* server restarting */ }
}

async function loadApps() {
  state.apps = await api('/apps');
  $('#appList').innerHTML = state.apps.map((a) => `
    <li><a href="#/app/${a.id}" data-app="${a.id}">
      ${iconImg(a.icon)}
      <div class="meta"><div class="name">${esc(a.name)}</div>
      <div class="small muted">${a.listings.map((l) => (l.store === 'ios' ? 'iOS' : 'Android')).join(' + ')} · ${a.markets.map((c) => c.toUpperCase()).join(' ')}</div></div>
    </a></li>`).join('') || '<li class="muted small" style="padding:8px">No apps yet</li>';
  markActiveApp();
}
function markActiveApp() {
  const r = currentRoute();
  document.querySelectorAll('#appList a').forEach((a) => a.classList.toggle('active', Number(a.dataset.app) === r.id));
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
  const [, kind, id, tab, st, cc] = location.hash.split('/');
  return { kind: kind || '', id: id ? Number(id) : null, tab: tab || 'keywords', store: st || null, country: cc || null };
}
const appUrl = (id, tab, st, cc) => `#/app/${id}/${tab}/${st}/${cc}`;

function destroyCharts() {
  state.charts.forEach((c) => c.destroy());
  state.charts = [];
}

async function render() {
  destroyCharts();
  markActiveApp();
  const r = currentRoute();
  const main = $('#main');
  try {
    if (r.kind === 'app' && r.id) await renderApp(main, r);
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
      <p>Paste your App Store and/or Google Play link and pick the countries you care about. Then add keywords and the tracker records where you rank every day, on every platform, in every country.</p>
      <button class="btn primary" id="emptyAdd">+ Add an app</button></div>`;
    $('#emptyAdd').onclick = () => openAddApp();
    return;
  }
  const rows = await api('/overview');
  // Real position changes first (biggest first), then keywords that entered / dropped out of the results.
  const weight = (m) => (m.rank == null || m.rank_7d == null ? 0.5 : Math.abs(m.delta) + 1);
  const movers = rows.flatMap((r) => r.movers.map((m) => ({ ...m, r }))).sort((a, b) => weight(b) - weight(a)).slice(0, 12);
  // Only for sources at least one app uses; a dash where an app doesn't.
  const extra = [['new_users_28d', 'New users (28d)', fmt], ['ad_revenue_28d', 'Ad revenue (28d)', (v) => money(v, state.status?.google.currency || 'USD')]].filter(([k]) => rows.some((r) => k in r));
  main.innerHTML = `<div class="stack">
    <h2>Overview</h2>
    <div class="card table-wrap"><table class="wrap-heads">
      <thead><tr><th>App</th><th>Platform</th><th>Country</th><th>Rating</th><th>Keywords</th><th>Top 10</th><th>Top 50</th><th>Up (7d)</th><th>Down (7d)</th>${extra.map(([, label]) => `<th>${label}</th>`).join('')}<th>Updated</th></tr></thead>
      <tbody>${rows.map((r, i) => {
        const first = i === 0 || rows[i - 1].app_id !== r.app_id;
        return `<tr class="${first ? 'group-start' : ''}" data-href="${appUrl(r.app_id, 'keywords', r.store, r.country)}" style="cursor:pointer">
          <td>${first ? `<div class="row" style="flex-wrap:nowrap">${iconImg(r.icon, 'sm')} <b>${esc(r.app_name)}</b></div>` : ''}</td>
          <td>${storeBadge(r.store)}</td>
          <td style="white-space:nowrap">${ccLabel(r.country)}</td>
          <td class="num">${r.rating ? `${r.rating.toFixed(2)} <span class="muted small">(${fmt(r.rating_count)})</span>` : '–'}</td>
          <td class="num">${r.keywords}</td>
          <td class="num">${r.top10}</td>
          <td class="num">${r.top50}</td>
          <td class="num delta up">${r.up || ''}</td>
          <td class="num delta down">${r.down || ''}</td>
          ${extra.map(([k, , f]) => `<td class="num">${k in r ? esc(f(r[k])) : '<span class="muted">–</span>'}</td>`).join('')}
          <td class="small muted">${ago(r.last_fetched)}</td></tr>`;
      }).join('')}</tbody></table></div>
    <div class="card">
      <h3>Biggest moves this week</h3>
      <div class="table-wrap"><table><tbody>${movers.map((m) => `<tr data-href="${appUrl(m.r.app_id, 'keywords', m.r.store, m.r.country)}" style="cursor:pointer">
        <td>${esc(m.term)}</td><td class="small muted">${esc(m.r.app_name)}</td><td>${storeBadge(m.r.store)}</td><td style="white-space:nowrap">${ccLabel(m.r.country)}</td>
        <td>${rankCell(m.rank)}</td><td>${deltaCell(m.rank, m.rank_7d)}</td></tr>`).join('')
        || '<tr><td class="muted">Rank changes show up here after a week of daily checks.</td></tr>'}</tbody></table></div>
    </div></div>`;
  main.querySelectorAll('tr[data-href]').forEach((tr) => { tr.onclick = () => { location.hash = tr.dataset.href; }; });
}

// ---- app page ------------------------------------------------------------------

async function renderApp(main, r) {
  const app = await api(`/apps/${r.id}`);
  // Resolve platform + country: URL → last used → first available.
  const remembered = local.get(`scope:${app.id}`) || {};
  const stores = app.listings.map((l) => l.store);
  const st = [r.store, remembered.store].find((s) => stores.includes(s)) || stores[0];
  const cc = [r.country, remembered.country].find((c) => app.markets.includes(c)) || app.markets[0];
  // Performance can also add up both platforms and every country. The other tabs keep a real one, and coming back brings "All" back.
  const perf = r.tab === 'performance', all = perf ? r.country === 'all' : !!remembered.all;
  const both = stores.length > 1 && (perf ? r.store === 'all' : !!remembered.both);
  const view = perf && all ? 'all' : cc, viewStore = perf && both ? 'all' : st;
  if (r.store !== viewStore || r.country !== view) history.replaceState(null, '', appUrl(app.id, r.tab, viewStore, view));
  local.set(`scope:${app.id}`, { store: st, country: cc, all, both });
  const listing = app.listings.find((l) => l.store === st);
  const s = listing?.snapshots?.[cc] || {};
  const ctx = { app, listing, store: viewStore, country: view, tab: r.tab, qs: `store=${viewStore}&country=${view}` };

  const tabs = [['keywords', 'Keywords'], ['performance', 'Performance'], ['competitors', 'Competitors'], ['reviews', 'Reviews'], ['history', 'History'], ['claude', 'Claude'], ['settings', 'Settings']];
  main.innerHTML = `
    <div class="card">
      <div class="app-head">
        ${iconImg(listing?.icon || app.icon, 'lg')}
        <div style="min-width:0;flex:1">
          <h1>${esc(app.name)}</h1>
          <div class="sub">${esc(s.subtitle || '')}</div>
          <div class="row small muted" style="margin-top:6px">
            <span>${esc(listing?.developer || '')}</span>
            ${(viewStore === 'all' ? app.listings : [listing]).filter((l) => l?.url).map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener">${STORE[l.store]} page ↗</a>`).join('')}</div>
        </div>
        <button class="btn" id="refreshApp">Refresh</button>
      </div>
      <div class="scope">
        <div class="seg" role="group" aria-label="Platform">
          ${perf && stores.length > 1 ? `<a class="${both ? 'active' : ''}" href="${appUrl(app.id, r.tab, 'all', view)}" title="App Store and Google Play together">All</a>` : ''}
          ${app.listings.map((l) => `<a class="${l.store === viewStore ? 'active' : ''}" href="${appUrl(app.id, r.tab, l.store, view)}">${STORE[l.store]}</a>`).join('')}
          ${stores.length < 2 ? `<a href="${appUrl(app.id, 'settings', st, cc)}" class="add" title="Add the other platform">+ ${STORE[stores[0] === 'ios' ? 'android' : 'ios']}</a>` : ''}
        </div>
        <div class="seg" role="group" aria-label="Country">
          ${perf ? `<a class="${all ? 'active' : ''}" href="${appUrl(app.id, r.tab, viewStore, 'all')}" title="Every country together, including ones you don't track">${ccLabel('all')}</a>` : ''}
          ${app.markets.map((c) => `<a class="${c === view ? 'active' : ''}" href="${appUrl(app.id, r.tab, viewStore, c)}" title="${esc(COUNTRIES[c] || c)} · ${app.keywords_by_country[c] || 0} keywords">${ccLabel(c)}</a>`).join('')}
          <a href="${appUrl(app.id, 'settings', st, cc)}" class="add" title="Track another country">+ Country</a>
        </div>
      </div>
      ${r.tab === 'performance' ? '' : `<div class="kpis">
        <div class="kpi"><div class="label">Rating</div><div class="value">${s.rating ? s.rating.toFixed(2) : '–'} <span class="stars small">${stars(s.rating)}</span></div></div>
        <div class="kpi"><div class="label">Ratings</div><div class="value num">${fmt(s.rating_count)}</div></div>
        ${s.installs ? `<div class="kpi"><div class="label">Installs</div><div class="value">${esc(s.installs)}</div></div>` : ''}
        <div class="kpi"><div class="label">Version</div><div class="value">${esc(s.version || '–')}</div></div>
        <div class="kpi"><div class="label">Keywords · ${cc.toUpperCase()}</div><div class="value" id="kpiKw">${app.keywords_by_country[cc] || 0}</div></div>
        <div class="kpi"><div class="label">In top 10</div><div class="value" id="kpiTop">–</div></div>
      </div>`}
    </div>
    <nav class="tabs">${tabs.map(([k, l]) => `<a href="${k === 'performance' ? appUrl(app.id, k, both ? 'all' : st, all ? 'all' : cc) : appUrl(app.id, k, st, cc)}" class="${k === r.tab ? 'active' : ''}">${l}</a>`).join('')}</nav>
    <section id="tab"></section>`;

  $('#refreshApp').onclick = async () => {
    await api(`/apps/${app.id}/refresh`, { method: 'POST' });
    toast('Refreshing… this takes a moment per keyword');
    pollRefresh();
  };
  api(`/apps/${app.id}/keywords?${ctx.qs}`).then(setKeywordKpis).catch(() => {});

  const fn = { keywords: tabKeywords, performance: tabPerformance, competitors: tabCompetitors, reviews: tabReviews, history: tabHistory, claude: tabClaude, settings: tabSettings }[r.tab] || tabKeywords;
  await fn($('#tab'), ctx);
}

// ---- keywords tab ----------------------------------------------------------------

const kwSort = { key: 'rank', dir: 1 };
let kwIdeas = null; // { key, list }

/** Header KPIs from the current listing + country's keywords; the keywords tab re-renders without the header. */
function setKeywordKpis(kws) {
  const kw = $('#kpiKw'), top = $('#kpiTop');
  if (kw) kw.textContent = kws.length;
  if (top) top.textContent = kws.filter((k) => k.rank && k.rank <= 10).length;
}

async function tabKeywords(el, ctx) {
  const { app, store: st, country: cc, qs } = ctx;
  const [kws, comps] = await Promise.all([api(`/apps/${app.id}/keywords?${qs}`), api(`/apps/${app.id}/competitors?${qs}`)]);
  setKeywordKpis(kws);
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
  const many = app.markets.length > 1;

  el.innerHTML = `<div class="stack">
    <div class="card">
      <div class="row">
        <textarea id="newKw" rows="1" placeholder="Add keywords, comma separated: habit tracker, planner" style="flex:1;min-width:240px"></textarea>
        ${many ? `<select id="kwScope" title="Which countries to track these keywords in">
          <option value="${cc}">${ccLabel(cc)} only</option>
          <option value="all">All countries (${app.markets.map((c) => c.toUpperCase()).join(', ')})</option></select>` : ''}
        <button class="btn primary" id="addKw">Track</button>
        <button class="btn" id="ideasBtn" title="Ideas from your listing text, ${STORE[st]} autocomplete and competitor metadata (no AI)">Ideas</button>
        <button class="btn" id="rewriteBtn" title="Have Claude write a ${STORE[st]} listing around your best keyword opportunities">✍ Rewrite listing</button>
      </div>
      <p class="small muted" style="margin:8px 0 0">Keywords belong to a country and are checked on every platform (${app.listings.map((l) => STORE[l.store]).join(' and ')}).</p>
      <div id="ideas"></div>
    </div>
    ${kws.length ? `<div class="grid-2">
      <div class="card table-wrap" style="padding:6px 6px 0">
        <table><thead><tr>
          ${th('term', 'Keyword')}${th('rank', 'Rank')}<th title="Change since previous check / since 7 days ago">Δ / 7d</th>
          ${th('popularity', 'Pop.', 'Estimated search popularity (0-100) from store autocomplete')}
          ${th('difficulty', 'Diff.', 'How hard it is for your app to rank: the current top 10 compared with your app’s ratings (0-100)')}
          ${comps.length ? '<th title="Best-ranked competitor on this platform">Comp. best</th>' : ''}<th></th>
        </tr></thead>
        <tbody>${sorted.map((k) => {
          const cr = Object.entries(k.competitor_ranks || {}).filter(([, rk]) => rk != null).sort((a, b) => a[1] - b[1])[0];
          const cname = cr ? comps.find((c) => c.id === Number(cr[0]))?.name : null;
          return `<tr data-id="${k.id}">
            <td class="term">${esc(k.term)}</td>
            <td>${k.checked_at ? rankCell(k.rank, k.checked_depth) : '<span class="muted small">pending</span>'}</td>
            <td style="white-space:nowrap">${deltaCell(k.rank, k.prev_at ? k.prev_rank : undefined) || '<span class="muted small">–</span>'} <span class="small muted">/</span> ${deltaCell(k.rank, k.rank_7d_at ? k.rank_7d : undefined) || '<span class="muted small">–</span>'}</td>
            <td>${k.popularity == null ? `<button class="btn small ghost" data-pop="${k.id}" title="Estimate popularity now">estimate</button>` : meter(k.popularity)}</td>
            <td>${meter(k.difficulty, 'diff')}</td>
            ${comps.length ? `<td class="small">${cr ? `<b>${cr[1]}</b> <span class="muted">${esc((cname || '').slice(0, 18))}</span>` : '<span class="muted">–</span>'}</td>` : ''}
            <td style="white-space:nowrap;text-align:right">
              <button class="btn small ghost" data-check="${k.id}" title="Re-check rank now">↻</button>
              <button class="btn small ghost" data-del="${k.id}" title="Stop tracking in ${cc.toUpperCase()}">✕</button></td></tr>`;
        }).join('')}</tbody></table>
        <p class="small muted" style="padding:4px 8px">Rank = position in ${STORE[st]} search in ${esc(COUNTRIES[cc] || cc.toUpperCase())}, checked up to ${st === 'ios' ? 200 : 250} results. Pop. and Diff. are estimates.</p>
      </div>
      <div class="card" id="kwDetail"><p class="muted">Select a keyword to see its rank history and the current top 10.</p></div>
    </div>` : `<div class="empty"><h2>No keywords in ${esc(COUNTRIES[cc] || cc.toUpperCase())} yet</h2><p>Add the search terms you want to rank for. Not sure? Try <b>Ideas</b>, or ask Claude in the Claude tab.</p></div>`}
    ${app.listings.length > 1 || many ? '<div class="card table-wrap" id="matrix"><h3>All platforms & countries</h3><p class="muted small"><span class="spinner"></span> Loading…</p></div>' : ''}
  </div>`;

  const addTerms = (terms, btn, countries, keepIdeas = false) => busy(btn, async () => {
    const r = await api(`/apps/${app.id}/keywords`, { body: { terms, countries } });
    toast(`Tracking ${r.added} new keyword${r.added === 1 ? '' : 's'}`);
    await loadApps();
    if (keepIdeas) await tabKeywords(el, ctx);
    else render();
  });
  const scopeCountries = () => ($('#kwScope')?.value === 'all' ? app.markets : [cc]);
  $('#addKw').onclick = (e) => { const v = $('#newKw').value.trim(); if (v) addTerms(v, e.currentTarget, scopeCountries()); };
  $('#newKw').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#addKw').click(); } };
  $('#rewriteBtn').onclick = () => {
    try { sessionStorage.setItem('autorun', 'rewrite'); } catch { /* ignore */ }
    location.hash = appUrl(app.id, 'claude', st, cc);
  };
  const ideasKey = `${app.id}/${st}/${cc}`;
  const tracked = new Set(kws.map((k) => k.term.toLowerCase()));
  const showIdeas = () => {
    const ideas = kwIdeas?.list || [];
    const chip = (i) => {
      const on = tracked.has(i.term.toLowerCase());
      return `<span class="chip ${on ? 'tracked' : ''}" title="${esc(i.sources.join(', '))}">${esc(i.term)} ${on ? '<button disabled title="Already tracked">✓</button>' : `<button data-idea="${esc(i.term)}" title="Track">+</button>`}</span>`;
    };
    const chips = (list) => `<div class="chips">${list.map(chip).join('')}</div>`;
    const niche = ideas.filter((i) => i.niche);
    $('#ideas').innerHTML = ideas.length ? `<p class="small muted" style="margin:12px 0 8px">Click + to track in ${cc.toUpperCase()}. From your listing, ${STORE[st]} autocomplete${comps.length ? ' and competitor titles' : ''}. Hover for sources.</p>
      ${chips(ideas.filter((i) => !i.niche))}
      ${niche.length ? `<p class="small muted" style="margin:12px 0 8px"><b>Niche</b>: longer, specific searches people type. Less traffic, easier to rank.</p>${chips(niche)}` : ''}`
      : '<p class="small muted">No ideas yet. Refresh the app so its listing text is loaded, or track a keyword or competitor.</p>';
    $('#ideas').querySelectorAll('[data-idea]').forEach((b) => { b.onclick = () => addTerms([b.dataset.idea], b, [cc], true); });
  };
  if (kwIdeas?.key === ideasKey) showIdeas();
  else kwIdeas = null;
  $('#ideasBtn').onclick = (e) => busy(e.currentTarget, async () => {
    kwIdeas = { key: ideasKey, list: await api(`/apps/${app.id}/keyword-ideas?${qs}`) };
    showIdeas();
  });

  el.querySelectorAll('th[data-sort]').forEach((t) => { t.onclick = () => {
    const key = t.dataset.sort;
    kwSort.dir = kwSort.key === key ? -kwSort.dir : (key === 'popularity' ? -1 : 1);
    kwSort.key = key;
    tabKeywords(el, ctx);
  }; });
  el.querySelectorAll('[data-del]').forEach((b) => { b.onclick = async (e) => {
    e.stopPropagation();
    const k = kws.find((x) => x.id === Number(b.dataset.del));
    if (!confirm(`Stop tracking "${k.term}" in ${cc.toUpperCase()}? Its rank history is deleted.`)) return;
    await api(`/keywords/${k.id}`, { method: 'DELETE' });
    await loadApps();
    render();
  }; });
  el.querySelectorAll('[data-check]').forEach((b) => { b.onclick = (e) => { e.stopPropagation(); busy(b, async () => { await api(`/keywords/${b.dataset.check}/check`, { method: 'POST' }); tabKeywords(el, ctx); }); }; });
  el.querySelectorAll('[data-pop]').forEach((b) => { b.onclick = (e) => { e.stopPropagation(); busy(b, async () => { await api(`/keywords/${b.dataset.pop}/popularity`, { body: { store: st } }); tabKeywords(el, ctx); }); }; });
  el.querySelectorAll('tbody tr[data-id]').forEach((tr) => { tr.onclick = () => {
    el.querySelectorAll('tr.selected').forEach((x) => x.classList.remove('selected'));
    tr.classList.add('selected');
    showKeywordDetail(ctx, kws.find((k) => k.id === Number(tr.dataset.id)));
  }; });
  el.querySelector('tbody tr[data-id]')?.click();
  if ($('#matrix')) renderMatrix(ctx);
}

/** Term × (platform, country) rank grid for the whole app. */
async function renderMatrix(ctx) {
  const { app } = ctx;
  const cols = app.listings.flatMap((l) => app.markets.map((c) => ({ store: l.store, country: c })));
  const data = await Promise.all(cols.map((c) => api(`/apps/${app.id}/keywords?store=${c.store}&country=${c.country}`)));
  const terms = [...new Set(data.flat().map((k) => k.term))].sort();
  const box = $('#matrix');
  if (!box) return;
  if (!terms.length) { box.remove(); return; }
  const lookup = cols.map((_, i) => Object.fromEntries(data[i].map((k) => [k.term, k])));
  box.innerHTML = `<h3 style="margin-bottom:8px">All platforms & countries</h3><table>
    <thead><tr><th>Keyword</th>${cols.map((c) => `<th style="white-space:nowrap"><a href="${appUrl(app.id, 'keywords', c.store, c.country)}" style="color:inherit">${c.store === 'ios' ? 'iOS' : 'Play'} ${ccLabel(c.country)}</a></th>`).join('')}</tr></thead>
    <tbody>${terms.map((t) => `<tr><td class="term">${esc(t)}</td>${cols.map((c, i) => {
      const k = lookup[i][t];
      if (!k) return '<td><span class="muted small" title="Not tracked in this country">·</span></td>';
      return `<td style="white-space:nowrap">${k.checked_at ? rankCell(k.rank, k.checked_depth) : '<span class="muted small">…</span>'} ${deltaCell(k.rank, k.rank_7d_at ? k.rank_7d : undefined)}</td>`;
    }).join('')}</tr>`).join('')}</tbody></table>
    <p class="small muted">· = not tracked in that country. Arrows show the change over 7 days. Click a column to open it.</p>`;
}

async function showKeywordDetail(ctx, kw) {
  const { store: st, listing } = ctx;
  const box = $('#kwDetail');
  const [hist, top] = await Promise.all([api(`/keywords/${kw.id}/history?store=${st}&days=180`), api(`/keywords/${kw.id}/top?store=${st}`)]);
  destroyCharts();
  box.innerHTML = `<div class="row"><h3>“${esc(kw.term)}”</h3><span class="small muted">${STORE[st]} · ${ccLabel(kw.country)}</span><span class="spacer"></span><span class="small muted">checked ${ago(kw.checked_at)}</span></div>
    <div class="chart-box" style="height:200px;margin:10px 0 14px"><canvas id="rankChart"></canvas></div>
    <h3 style="margin-bottom:6px">Top 10 right now</h3>
    <ol class="top-list">${(top.top_apps || []).map((a, i) => `<li>
      <span class="pos">${i + 1}</span>${iconImg(a.icon, 'sm')}
      <div class="t"><div class="${a.id === listing.store_id ? 'mine' : ''}">${esc(a.name)}</div><div class="small muted">${esc(a.developer || '')}</div></div>
      <span class="small muted num" title="Ratings">${a.ratingCount != null ? fmt(a.ratingCount) : ''} ${a.rating ? `★${Number(a.rating).toFixed(1)}` : ''}</span></li>`).join('') || '<li class="muted">Not checked yet.</li>'}</ol>`;
  const depth = kw.checked_depth || 200;
  const muted = cssVar('--muted'), grid = cssVar('--border'), color = cssVar('--accent');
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

// ---- performance tab (Firebase + AdMob) ---------------------------------------------
// Built from whichever sources the listing has: always four tiles, up to three
// charts and one country table, so one source looks as complete as both.

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
const countryName = (cc) => COUNTRIES[cc] || (() => { try { return regionNames.of(cc.toUpperCase()); } catch { return cc.toUpperCase(); } })();
const money = (v, currency, dp) => (v == null ? '–' : new Intl.NumberFormat(undefined, { style: 'currency', currency, minimumFractionDigits: dp ?? (Math.abs(v) < 100 ? 2 : 0), maximumFractionDigits: dp ?? (Math.abs(v) < 100 ? 2 : 0) }).format(v));
const shortDay = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400e3);
const whole = (v) => fmt(v == null ? null : Math.round(v));

// Every figure: label, short table label, how to print it, and the series behind its chart.
const FIGURES = {
  new_users: { label: 'New users', f: whole, daily: ['New users per day', 'new_users', 'new'] },
  daily_active: { label: 'Daily active users', short: 'Daily active', f: whole, daily: ['Daily active users', 'active_users', 'active'] },
  sessions_per_user: { label: 'Sessions per user', f: (v) => (v == null ? '–' : v.toFixed(1)), title: 'Per active user per day' },
  secs_per_user: { label: 'Time per user, daily', short: 'Time per user', f: (v) => { const s = Math.round(v || 0); return v == null ? '–' : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`; }, title: 'Time in the app per active user per day' },
  revenue: { label: 'Ad revenue', f: money, daily: ['Ad revenue per day', 'revenue', ''] },
  impressions: { label: 'Ad impressions', short: 'Impressions', f: whole, daily: ['Ad impressions per day', 'impressions', 'impressions'] },
  ecpm: { label: 'eCPM', f: (v, cur) => money(v, cur, 2), title: 'Ad revenue per 1,000 impressions' },
  match_rate: { label: 'Match rate', f: (v) => (v == null ? '–' : `${(v * 100).toFixed(1)}%`), points: true, title: 'Share of ad requests that got an ad' },
};
const LAYOUTS = {
  both: { tiles: ['new_users', 'daily_active', 'revenue', 'ecpm'], charts: ['new_users', 'revenue'], question: 'Did better rankings bring users and money?', plain: 'Users and ad revenue, day by day', table: 'Where users and revenue come from', nothing: 'new users or ad revenue' },
  admob: { tiles: ['revenue', 'impressions', 'ecpm', 'match_rate'], charts: ['impressions', 'revenue'], question: 'Did better rankings bring more ad revenue?', plain: 'Ad revenue, day by day', table: 'Where ad revenue comes from', nothing: 'ad revenue' },
  firebase: { tiles: ['new_users', 'daily_active', 'sessions_per_user', 'secs_per_user'], charts: ['new_users', 'daily_active'], question: 'Did better rankings bring more users?', plain: 'Users, day by day', table: 'Where users come from', nothing: 'users' },
};
const GOOGLE = {
  firebase: { name: 'Firebase', what: 'New users, active users and time in app', short: 'Users and activity', add: 'Use Firebase too? Add it to see new and active users.' },
  admob: { name: 'AdMob', what: 'Ad revenue, impressions and eCPM', short: 'Ad revenue', add: 'Use AdMob too? Add it to see ad revenue.' },
};

/** Send the browser to Google's sign-in; it comes back to this page. */
async function connectGoogle(sources) {
  const { url } = await api('/google/connect', { body: { sources, return_to: location.hash } });
  location.href = url;
  await new Promise(() => {}); // keep the button busy until the page changes
}

/** While numbers are being fetched, check back and call `done` once they're in. */
let googleTimer;
function watchGoogle(done) {
  clearTimeout(googleTimer);
  googleTimer = setTimeout(async () => {
    const s = await loadStatus();
    if (!s || s.google.syncing) return watchGoogle(done);
    done();
  }, 2000);
}

const expiredNotice = (g) => (g.expired ? `<div class="card notice"><div><b>Google signed you out.</b> The numbers below are from before that. If this happens every week, your Google app is in “Testing”. README, section 7 shows how to stop that.</div><button class="btn primary" data-reconnect>Sign in again</button></div>` : '');
const bindReconnect = (el, g) => { el.querySelectorAll('[data-reconnect]').forEach((b) => { b.onclick = () => busy(b, () => connectGoogle(Object.keys(g.sources))); }); };

async function tabPerformance(el, ctx) {
  const { app, store: st, country: cc } = ctx;
  const both = st === 'all', where = both ? 'the App Store and Google Play' : STORE[st];
  const days = [7, 28, 90].includes(local.get('perf:days')) ? local.get('perf:days') : 28;
  const p = await api(`/apps/${app.id}/performance?${ctx.qs}&days=${days}`);
  const g = p.google;
  if (!g.connected) return connectScreen(el, g);
  if (g.syncing) watchGoogle(() => { if (el.isConnected && currentRoute().tab === 'performance') render(); });

  if (!p.sources.length) {
    const errors = Object.entries(g.sources).filter(([, s]) => s.error).map(([k, s]) => `<p class="check warn">${GOOGLE[k].name}: ${esc(s.error)}</p>`).join('');
    const settings = appUrl(app.id, 'settings', st, cc);
    el.innerHTML = `${expiredNotice(g)}<div class="card empty">${g.syncing
      ? '<h2><span class="spinner"></span> Getting your numbers from Google</h2><p>The last 180 days are being filled in. This usually takes under a minute, and the page updates by itself.</p>'
      : p.linked ? `<h2>No numbers yet</h2><p>${esc(app.name)} on ${where} is connected, but Google has nothing for it in the last 180 days. New numbers are picked up on every refresh.</p>${errors}`
        : `<h2>Not matched on ${where}</h2><p>No ${Object.keys(g.sources).map((k) => GOOGLE[k].name).join(' or ')} app on your Google account matches this listing. You can pick one in Settings.</p>${errors}<a class="btn" href="${settings}">Open Settings</a>`}</div>`;
    return bindReconnect(el, g);
  }

  const L = LAYOUTS[p.sources.length > 1 ? 'both' : p.sources[0]];
  const cur = p.currency;
  const val = (k, v) => FIGURES[k].f(v, cur);
  const delta = (k) => {
    const now = p.totals[k], was = p.previous[k];
    if (!was || now == null) return '<span class="muted">No earlier period to compare yet</span>';
    const d = FIGURES[k].points ? Math.round((now - was) * 100) : Math.round((now / was - 1) * 100);
    const change = d ? `<span class="delta ${d > 0 ? 'up' : 'down'}"><b>${d > 0 ? '▲' : '▼'} ${Math.abs(d)}${FIGURES[k].points ? ' pts' : '%'}</b></span>` : '<b>No change</b>';
    return `${change} vs previous ${days} days`;
  };
  // A week of ranks makes a line worth reading; before that the chart shows Google's numbers only.
  const withRanks = p.rank_since && daysBetween(p.rank_since, p.to) >= 6;
  const all = cc === 'all', tracked = app.markets.length > 4 ? `your ${app.markets.length} countries` : app.markets.map((c) => c.toUpperCase()).join(' + ');
  const of = [both && 'both stores', all && tracked].filter(Boolean).join(', ');
  const plots = [...(withRanks ? [[`${both ? 'Top 10 rankings' : 'Keywords in top 10'}${of && ` (${of})`}`, 'top10']] : []), ...L.charts.map((k) => FIGURES[k].daily)];
  const gap = p.countries.find((c) => !c.tracked && c.position <= 5);
  // A source that's only there for one store would otherwise pass for the total of both.
  const partly = Object.entries(p.only).map(([k, [s]]) => `<p class="check warn" style="margin:0">${GOOGLE[k].short} here: ${STORE[s]} only. ${GOOGLE[k].name} has no numbers for the ${STORE[s === 'ios' ? 'android' : 'ios']} version.</p>`).join('');
  const stale = p.sources.filter((k) => g.sources[k]?.error).map((k) => `<p class="check warn" style="margin:0">${GOOGLE[k].name} didn't update: ${esc(g.sources[k].error)}</p>`).join('');

  el.innerHTML = `<div class="stack">
    ${expiredNotice(g)}
    <div class="row">
      <div class="seg" role="group" aria-label="Period">${[7, 28, 90].map((d) => `<a href="#" role="button" data-days="${d}" class="${d === days ? 'active' : ''}" aria-pressed="${d === days}">${d} days</a>`).join('')}</div>
      <span class="small muted">${shortDay(p.from)} to ${shortDay(p.to)}. Google can still adjust the last 3 days.${g.syncing ? ' <span class="spinner"></span> Updating…' : ''}</span>
    </div>
    ${stale}${g.syncing ? '' : partly}
    ${p.has_data ? `<div class="tiles">${L.tiles.map((k) => `<div class="card tile" title="${FIGURES[k].title || ''}"><div class="muted">${FIGURES[k].label}</div><div class="value">${esc(val(k, p.totals[k]))}</div><div class="small muted">${delta(k)}</div></div>`).join('')}</div>
    <div class="card">
      <div class="row" style="justify-content:space-between;gap:4px 16px"><h2>${withRanks ? L.question : L.plain}</h2><div class="num" id="perfRead" aria-live="polite"></div></div>
      <div id="perfChart"></div>
      <p class="small muted" style="margin:12px 0 0">${withRanks ? `${both ? 'A keyword in the top 10 of both stores counts twice. ' : ''}Changes to your listing are marked from History. Timing is a hint, not proof: Google doesn't say which keyword brought someone in.`
        : (all ? app.keyword_count : app.keywords_by_country[cc]) ? 'Your keyword ranks join this chart after a week of daily checks.' : `Track keywords${all ? '' : ` in ${esc(countryName(cc))}`} and their ranks join this chart after a week.`}</p>
    </div>
    <div class="card" id="projection"></div>` : `<div class="card">No ${L.nothing} from ${all ? 'any country' : esc(countryName(cc))} on ${where} in this period.${p.countries.length ? ' Here\'s where they do come from.' : ''}</div>`}
    ${p.countries.length ? `<div class="card table-wrap"><h2>${L.table}</h2>
      ${gap ? `<p style="margin:4px 0 0">${esc(countryName(gap.country))} is your #${gap.position} country for ${p.main === 'revenue' ? 'ad revenue' : 'new users'}, and you don't track it yet.</p>` : ''}
      <table class="figures" style="margin-top:8px"><thead><tr><th>Country</th>${L.tiles.map((k) => `<th title="${FIGURES[k].title || ''}">${FIGURES[k].short || FIGURES[k].label}</th>`).join('')}<th title="At the latest rank check${both ? ', each store counted' : ''}">In top 10 now</th></tr></thead>
      <tbody>${p.countries.map((c) => `<tr><td>${flag(c.country)} ${esc(countryName(c.country))}</td>${L.tiles.map((k) => `<td class="num">${k === p.main ? `<b>${esc(val(k, c[k]))}</b>` : esc(val(k, c[k]))}</td>`).join('')}
        <td class="num">${!c.tracked ? `<button class="btn small" data-track="${c.country}">+ Track country</button>` : c.keywords ? `${c.top10} of ${c.keywords}` : `<a href="${appUrl(app.id, 'keywords', st, c.country)}">Add keywords</a>`}</td></tr>`).join('')}</tbody></table></div>` : ''}
  </div>`;

  bindReconnect(el, g);
  el.querySelectorAll('[data-days]').forEach((a) => { a.onclick = (e) => { e.preventDefault(); local.set('perf:days', Number(a.dataset.days)); tabPerformance(el, ctx).catch((err) => toast(err.message, true)); }; });
  el.querySelectorAll('[data-track]').forEach((b) => { b.onclick = () => busy(b, async () => {
    const country = b.dataset.track;
    toast(`Adding ${countryName(country)}… fetching data for every platform`);
    await api(`/apps/${app.id}/markets`, { body: { country, copy_from: null } });
    await loadApps();
    location.hash = appUrl(app.id, 'keywords', st, country);
    toast(`Now tracking ${countryName(country)}. Add keywords to see your ranks there.`);
  }); });
  if (p.has_data) drawTimeline($('#perfChart'), $('#perfRead'), p, plots);
  if (p.has_data) projectionCard($('#projection'), p, ctx, state.status?.ai || (await loadStatus())?.ai);
}

/** A round number just above `max` for the top of an axis. */
function axisTop(max) {
  const unit = 10 ** Math.floor(Math.log10(max));
  return [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((m) => m * unit).find((v) => v >= max - 1e-9);
}
const axisLabel = (top, k, currency) => (k === 'revenue' ? money(top, currency, top < 10 ? 2 : 0) : fmt(top));
/** Step through the days of a chart by mouse, touch or arrow keys. `show(day, moving)` draws the readout. */
function pickDays(hit, n, show) {
  const cursor = $('.cursor', hit);
  let day = n - 1;
  const go = (i, moving) => {
    day = Math.max(0, Math.min(n - 1, i));
    cursor.hidden = !moving;
    cursor.style.left = `${(day / (n - 1)) * 100}%`;
    const text = show(day, moving);
    hit.setAttribute('aria-valuenow', day);
    hit.setAttribute('aria-valuetext', text);
  };
  go(n - 1, false);
  hit.onpointermove = (e) => { const b = hit.getBoundingClientRect(); go(Math.round(((e.clientX - b.left) / b.width) * (n - 1)), true); };
  hit.onpointerleave = hit.onblur = () => go(n - 1, false);
  hit.onkeydown = (e) => { const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (step) { e.preventDefault(); go(day + step, true); } };
}

/** Small charts stacked on one shared timeline, with listing changes marked across all of them. */
function drawTimeline(box, read, p, plots) {
  const n = p.series.length;
  const x = (i) => (i / (n - 1)) * 100;
  const print = (k, v) => (v == null ? '–' : k === 'revenue' ? money(v, p.currency) : fmt(v));
  const changes = p.changes.map((c) => ({ ...c, i: daysBetween(p.from, c.date) }));
  box.innerHTML = `<div class="tl-labels"></div>
    <div class="tl">${plots.map(([name, k]) => {
      const top = axisTop(Math.max(...p.series.map((d) => d[k] || 0), k === 'revenue' ? 0.01 : 5));
      // A gap (no rank check yet) starts a new piece of line instead of dropping to zero.
      const pieces = [];
      p.series.forEach((d, i) => { if (d[k] == null) return; if (!i || p.series[i - 1][k] == null) pieces.push([]); pieces.at(-1).push([x(i) * 10, 100 - (d[k] / top) * 100]); });
      const line = pieces.map((pts) => `M${pts.map((q) => q.map((v) => v.toFixed(1)).join(' ')).join('L')}`).join('');
      const area = pieces.map((pts) => `M${pts[0][0].toFixed(1)} 100L${pts.map((q) => q.map((v) => v.toFixed(1)).join(' ')).join('L')}L${pts.at(-1)[0].toFixed(1)} 100Z`).join('');
      return `<div class="tl-name">${name}</div><div class="tl-plot"><div class="tl-axis num" aria-hidden="true"><span>${esc(axisLabel(top, k, p.currency))}</span><span>0</span></div>
        <svg viewBox="0 0 1000 100" preserveAspectRatio="none" role="img" aria-label="${name}, ${shortDay(p.from)} to ${shortDay(p.to)}, ending at ${esc(print(k, p.series.at(-1)[k]))}">
          <path class="grid" d="M0 0H1000M0 100H1000"/><path class="area" d="${area}"/><path class="line" d="${line}"/></svg></div>`;
    }).join('')}
      <div class="tl-hit" tabindex="0" role="slider" aria-label="Day" aria-valuemin="0" aria-valuemax="${n - 1}">${changes.map((c) => `<i style="left:${x(c.i)}%"></i>`).join('')}<i class="cursor" hidden></i></div>
    </div>
    <div class="tl-ticks small muted" aria-hidden="true">${[0, 0.25, 0.5, 0.75, 1].map((f) => `<span>${shortDay(p.series[Math.round(f * (n - 1))].date)}</span>`).join('')}</div>`;

  const hit = $('.tl-hit', box), labels = $('.tl-labels', box);
  // Two rows of labels; ones that would overlap are left to the readout.
  const layLabels = () => {
    const width = hit.clientWidth, taken = [[], []];
    labels.innerHTML = changes.map((c) => {
      const text = c.label.length > 30 ? `${c.label.slice(0, 29)}…` : c.label;
      const w = text.length * 6.6 + 12, at = (x(c.i) / 100) * width;
      const left = at + w > width ? at - w : at;
      const row = left < -48 ? -1 : taken.findIndex((r) => r.every(([a, b]) => left > b || left + w < a));
      if (row < 0) return '';
      taken[row].push([left, left + w]);
      return `<span title="${esc(c.label)}" style="top:${row * 18}px;${left < at ? `right:${100 - x(c.i)}%` : `left:${x(c.i)}%`}">${esc(text)}</span>`;
    }).join('');
    labels.style.height = `${taken.filter((r) => r.length).length * 18 + 4}px`;
  };
  new ResizeObserver(layLabels).observe(hit);
  layLabels();

  pickDays(hit, n, (day, moving) => {
    const d = p.series[day];
    const parts = plots.map(([, k]) => (k === 'top10' ? `${print(k, d[k])} in top 10` : `${print(k, d[k])} ${Object.values(FIGURES).find((f) => f.daily?.[1] === k).daily[2]}`.trim()));
    const what = changes.find((c) => c.i === day);
    read.innerHTML = `<b>${shortDay(d.date)}</b> · ${esc(parts.join(' · '))}${what && moving ? ` · ${esc(what.label)}` : ''}`;
    return read.textContent;
  });
}

// ---- projection card: the next 28 days for the two charted figures ----

/** Projections are estimates, so no false precision: 2,853 → 2,850, $1,312.40 → $1,310. */
const approx = (k, v, currency) => {
  const r = Number(v.toPrecision(v < 100 ? 2 : 3));
  return k === 'revenue' ? money(r, currency, r < 10 ? 2 : 0) : fmt(Math.round(r));
};
const monthName = (m) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString(undefined, { month: 'long', timeZone: 'UTC' });

const addMonths = (m, n) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo - 1 + n, 1)).toISOString().slice(0, 7); };
const addDay = (d, n) => new Date(Date.parse(d) + n * 86400e3).toISOString().slice(0, 10);
const inWords = (keys) => keys.map((k, i) => (i ? FIGURES[k].label.toLowerCase() : FIGURES[k].label)).join(' and ');

// Projections being made right now, so switching period or tab and back neither loses nor repeats one.
const projecting = new Map();
const asking = new Map(); // the same for questions about one

/** The projection card: a button until you ask, then Claude's last answer. Nothing runs by itself. */
function projectionCard(box, p, ctx, ai, note = '') {
  const { app, store: st, country: cc } = ctx, { ready, wait, outdated, saved } = p.projection;
  const key = `${app.id}/${st}/${cc}`, busyNow = projecting.has(key), waitForAnswer = asking.has(key);
  const waiting = Object.entries(wait).map(([k, n]) => `${FIGURES[k].label}: can be projected ${n === 1 ? 'tomorrow' : `in ${n} days`}, once there are 14 days of numbers.`);
  const blocked = outdated ? `Google's numbers stop at ${shortDay(p.to)}. Refresh them first to make a new projection.` : !ready.length ? waiting.join('<br>') : ai?.provider === 'none' ? `Projections are made by Claude. ${esc(ai.help)}` : '';
  const button = blocked ? '' : `<button class="btn ${saved ? '' : 'primary'}" id="project" ${busyNow || waitForAnswer ? 'disabled' : ''}>${busyNow ? '<span class="spinner"></span> Claude is projecting…' : saved ? 'Project again' : 'Project with Claude'}</button>`;
  box.innerHTML = `<div class="row" style="justify-content:space-between;align-items:flex-start;gap:8px 16px"><div style="flex:1;min-width:240px"><h2>Next 28 days</h2>
      <div class="small muted" style="margin-top:2px">${saved ? `${shortDay(addDay(saved.result.to, 1))} to ${shortDay(addDay(saved.result.to, 28))}, projected by Claude ${ago(saved.run.created_at)} from numbers up to ${shortDay(saved.result.to)}`
        : blocked || `Claude reads the last 6 months of numbers with your keyword ranks and listing changes, and projects ${inWords(ready).toLowerCase()}. It only runs when you press the button.`}</div></div>${button}</div>
    ${note}
    ${saved ? projectionView(saved.result) : ''}
    ${saved && blocked ? `<p class="small muted" style="margin:12px 0 0">${blocked}</p>` : ''}
    ${ready.length && waiting.length ? `<p class="small muted" style="margin:12px 0 0">${waiting.join('<br>')}</p>` : ''}
    ${saved ? `<p class="small muted" style="margin:16px 0 0">An estimate, not a promise: it can't foresee new releases, being featured or sudden rank changes.${tokens(saved.run) ? ` Used ${tokens(saved.run)}.` : ''}</p><div class="run" id="projectionAsk"></div>` : ''}`;
  if (saved) projectionQuestions($('#projectionAsk', box), p, ctx, ai, { redraw: () => projectionCard(box, p, ctx, ai), busyNow });
  if (saved) box.querySelectorAll('[data-outlook]').forEach((el) => drawOutlook(el, saved.result, el.dataset.outlook));

  const show = (work) => work.then((res) => {
    if (!box.isConnected) return;
    projectionCard(box, { ...p, projection: { ...p.projection, saved: { result: res.result, run: res.run, questions: res.cached ? saved?.questions || [] : [] } } }, ctx, ai, res.cached
      ? '<div class="row small muted" style="margin-top:8px">The numbers haven\'t changed since, so this is the same answer and used no tokens. <button class="btn small" id="projectAnew">Ask Claude again anyway</button></div>' : '');
  }, (e) => { if (box.isConnected) projectionCard(box, p, ctx, ai, `<p style="color:var(--bad);margin:8px 0 0">${esc(e.message)}</p>`); });
  const ask = (force) => {
    const work = api(`/apps/${app.id}/ai/projection`, { body: { store: st, country: cc, force } }).finally(() => projecting.delete(key));
    projecting.set(key, work);
    projectionCard(box, p, ctx, ai);
    work.then((res) => { if (!res.cached) loadStatus(); }, () => {});
  };
  if (busyNow) show(projecting.get(key));
  const start = $('#project', box), anew = $('#projectAnew', box);
  if (start) start.onclick = () => ask(false);
  if (anew) anew.onclick = () => ask(true);
}

/** Questions about the projection on screen, with Claude's answers. Only asks when you press the button. */
function projectionQuestions(box, p, ctx, ai, { redraw, busyNow }) {
  const { app, store: st, country: cc } = ctx, { questions } = p.projection.saved;
  const key = `${app.id}/${st}/${cc}`, pending = asking.get(key);
  if (ai?.provider === 'none' && !questions.length) return void box.remove();
  box.innerHTML = `<h3>Ask about this projection</h3>
    ${questions.map((x, i) => `<details class="run" ${i === questions.length - 1 && !pending ? 'open' : ''}><summary><b>${esc(x.question)}</b> · ${ago(x.created_at)}${tokens(x) ? ` · ${tokens(x)}` : ''}</summary><div class="md">${md(x.answer)}</div></details>`).join('')}
    <div id="projectionNote" aria-live="polite">${pending ? `<p class="muted" style="margin:12px 0 0"><span class="spinner"></span> Claude is answering “${esc(pending.question)}”</p>` : ''}</div>
    ${ai?.provider === 'none' ? '' : `<form class="row" style="margin-top:12px"><input type="text" maxlength="500" aria-label="Your question about this projection" placeholder="e.g. “What's behind this?” or “What if I reach the top 3 for my best keyword?”" style="flex:1;min-width:min(100%,240px)" ${pending || busyNow ? 'disabled' : ''}>
      <button class="btn" ${pending || busyNow ? 'disabled' : ''}>Ask Claude</button></form>
    <p class="small muted" style="margin:8px 0 0">Claude answers from this projection and the numbers behind it. It only runs when you press the button.</p>`}`;

  const show = ({ question, work }) => work.then((res) => {
    const { id, created_at, input_tokens, output_tokens } = res.run;
    const old = questions.findIndex((x) => x.id === id);
    if (old >= 0) questions.splice(old, 1); // asked before with the same numbers: the same answer, moved to the end
    questions.push({ id, question, answer: res.result, created_at, input_tokens, output_tokens });
    if (box.isConnected) redraw();
  }, (e) => {
    if (!box.isConnected) return;
    projectionQuestions(box, p, ctx, ai, { redraw, busyNow });
    $('input', box).value = question;
    $('#projectionNote', box).innerHTML = `<p style="color:var(--bad);margin:12px 0 0">${esc(e.message)}</p>`;
  });
  if (pending) return void show(pending);
  const form = $('form', box);
  if (form) form.onsubmit = (e) => {
    e.preventDefault();
    const question = $('input', form).value.trim();
    if (!question) return;
    const work = api(`/apps/${app.id}/ai/projection_ask`, { body: { store: st, country: cc, question } }).finally(() => asking.delete(key));
    asking.set(key, { question, work });
    work.then((res) => { if (!res.cached) loadStatus(); }, () => {});
    redraw();
  };
}

/** Claude's projection: each figure with its range and chart, why, and what could change it. */
function projectionView(r, charts = true) {
  const cur = r.currency;
  return `<div class="outlook">${Object.entries(r.figures).map(([k, f]) => {
    const d = f.last ? Math.round((f.value / f.last - 1) * 100) : null, m = f.month;
    const change = d == null ? '' : d ? `<span class="delta ${d > 0 ? 'up' : 'down'}"><b>${d > 0 ? '▲' : '▼'} ${Math.abs(d)}%</b></span> vs the 28 days before` : '<b>No change</b> vs the 28 days before';
    return `<div><div class="muted">${FIGURES[k].label}</div>
      <div class="value">about ${esc(approx(k, f.value, cur))}</div>
      <div class="small muted">Likely ${esc(approx(k, f.low, cur))} to ${esc(approx(k, f.high, cur))}${change && ` · ${change}`}</div>
      ${charts ? `<div data-outlook="${k}"></div>` : ''}
      ${m ? `<p class="small" style="margin:10px 0 0"><b>${monthName(m.month)}</b> is heading for about <b>${esc(approx(k, m.value, cur))}</b>${m.last_month ? `<span class="muted"> (${monthName(addMonths(m.month, -1))}: ${esc(approx(k, m.last_month, cur))})</span>` : ''}</p>` : ''}</div>`;
  }).join('')}</div>
  ${r.why ? `<p style="margin:16px 0 0;max-width:75ch"><b>Why:</b> ${esc(r.why)}</p>` : ''}
  ${r.watch.length ? `<div style="margin-top:12px"><b>What could change it</b><ul style="margin:4px 0 0;padding-left:20px">${r.watch.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}`;
}

/** The 28 days before as a line, the 28 projected ones dashed, with the likely range shaded. */
function drawOutlook(box, r, k) {
  const f = r.figures[k], past = f.history.length, n = past + f.daily.length;
  const date = (i) => addDay(r.to, i + 1 - past);
  // Claude's range is for the whole 28 days, so each day gets the same share of it.
  const days = f.daily.map((v, i) => ({ i: past + i, value: v, low: f.value ? (v * f.low) / f.value : 0, high: f.value ? (v * f.high) / f.value : f.high / past }));
  const top = axisTop(Math.max(...f.history, ...days.map((d) => d.high), k === 'revenue' ? 0.01 : 5));
  const at = (i, v) => `${((i / (n - 1)) * 1000).toFixed(1)} ${(100 - (v / top) * 100).toFixed(1)}`;
  const now = at(past - 1, f.history.at(-1)); // the projection starts from the last real day
  const seam = ((past - 1) / (n - 1)) * 100;
  box.innerHTML = `<div class="tl" style="margin-top:12px"><div class="tl-plot"><div class="tl-axis num" aria-hidden="true"><span>${esc(axisLabel(top, k, r.currency))}</span><span>0</span></div>
      <svg viewBox="0 0 1000 100" preserveAspectRatio="none" role="img" aria-label="${FIGURES[k].daily[0]}, 28 days and the next 28 projected">
        <path class="grid" d="M0 0H1000M0 100H1000"/>
        <path class="area" d="M${now}L${days.map((d) => at(d.i, d.high)).join('L')}L${days.toReversed().map((d) => at(d.i, d.low)).join('L')}Z"/>
        <path class="line" d="M${f.history.map((v, i) => at(i, v)).join('L')}"/><path class="line ahead" d="M${now}L${days.map((d) => at(d.i, d.value)).join('L')}"/></svg></div>
      <div class="tl-hit" tabindex="0" role="slider" aria-label="Day" aria-valuemin="0" aria-valuemax="${n - 1}"><i style="left:${seam}%"></i><i class="cursor" hidden></i></div></div>
    <div class="tl-ticks small muted" aria-hidden="true"><span>${shortDay(date(0))}</span><span>${shortDay(date(past - 1))}</span><span>${shortDay(date(n - 1))}</span></div>
    <div class="small num outlook-read" aria-live="polite"></div>`;
  const read = $('.outlook-read', box);
  const one = (v) => (k === 'revenue' ? money(v, r.currency) : whole(v));
  pickDays($('.tl-hit', box), n, (i, moving) => {
    const d = days[i - past];
    read.innerHTML = !moving ? '<span class="muted">Dashed: projected. Shaded: low to high.</span>'
      : `<b>${shortDay(date(i))}</b> · ${esc(d ? `about ${approx(k, d.value, r.currency)}` : one(f.history[i]))}`;
    return read.textContent;
  });
}

const APIS = {
  firebase: [['Google Analytics Data API', 'analyticsdata.googleapis.com'], ['Google Analytics Admin API', 'analyticsadmin.googleapis.com']],
  admob: [['AdMob API', 'admob.googleapis.com']],
};
/** First-time setup. Asks what you use first, so nobody sets up something they don't have. */
function connectScreen(el, g) {
  const picked = new Set(local.get('google:sources') || ['firebase', 'admob']);
  const out = (href, text) => `<a href="${href}" target="_blank" rel="noopener">${text}</a>`;
  const console_ = 'https://console.cloud.google.com';
  el.innerHTML = `<div class="card">
    <h2 style="font-size:20px">See what your rankings bring in</h2>
    <p class="muted" style="max-width:640px;margin:6px 0 16px">Connect Google to chart your users, your ad revenue or both under your keyword ranks. It's optional and read-only, and everything stays on this computer.</p>
    ${g.sign_in_error ? `<p class="check warn">${esc(g.sign_in_error)}</p>` : ''}
    <fieldset class="picks"><legend>What do you use? Either one is enough.</legend>
      ${Object.entries(GOOGLE).map(([k, s]) => `<label><input type="checkbox" value="${k}" ${picked.has(k) ? 'checked' : ''}><span><b>${s.name}</b><br><span class="muted">${s.what}</span></span></label>`).join('')}</fieldset>
    <ol class="steps">
      <li><b>Create your own Google keys</b><div class="muted">Open ${out(`${console_}/auth/overview/personal`, 'Personal mode')} with the Google account that has your apps, since only that account can sign in. Create a new project, pick <b>Desktop app</b> and press Continue.</div>
        ${g.keys_found ? '<div class="check ok" style="margin-top:6px">✓ Keys found in .env</div>' : '<div class="muted" style="margin-top:6px">Put both values in a file called .env in the aso-tracker folder, then restart:</div><pre class="paste" style="margin:6px 0 0;font-size:13px">GOOGLE_CLIENT_ID=\nGOOGLE_CLIENT_SECRET=</pre>'}</li>
      <li><b>Turn on the Google APIs</b><div class="muted" id="apiList"></div></li>
      <li><b>Sign in once</b><div class="muted">Your apps are matched automatically and the last 180 days are filled in. You stay signed in after restarts.</div>
        <div class="row" style="margin-top:10px"><button class="btn primary" id="connectGoogle">Connect Google</button><span class="small muted" id="connectHint"></span></div></li>
    </ol>
    <p class="small muted" style="margin:16px 0 0">Step-by-step help: ${out('https://github.com/rileylgray/aso-tracker#7-connect-firebase-and-admob', 'README, section 7')}</p></div>`;
  const update = () => {
    const apis = [...picked].flatMap((k) => APIS[k]);
    $('#apiList').innerHTML = apis.length ? `In the same project, open each one and click Enable: ${apis.map(([name, id]) => out(`${console_}/apis/library/${id}`, name)).join(', ')}.` : 'Pick Firebase, AdMob or both above to see what to turn on.';
    $('#connectGoogle').disabled = !g.keys_found || !picked.size;
    $('#connectHint').textContent = !g.keys_found ? 'Turns on once your keys are found.' : picked.size ? '' : 'Pick at least one above.';
  };
  el.querySelectorAll('.picks input').forEach((i) => { i.onchange = () => { if (i.checked) picked.add(i.value); else picked.delete(i.value); local.set('google:sources', [...picked]); update(); }; });
  $('#connectGoogle').onclick = (e) => busy(e.currentTarget, () => connectGoogle([...picked]));
  update();
}

/** Settings card: which Firebase / AdMob app each platform is matched to. */
async function googleCard(box, ctx) {
  const { app } = ctx;
  const [{ google: g }, links] = await Promise.all([loadStatus(), api(`/apps/${app.id}/google`)]);
  if (!g.connected) {
    box.innerHTML = `<h3>Google data</h3><div class="row" style="margin-top:8px"><span class="muted">Show users from Firebase or ad revenue from AdMob next to your ranks. Optional.</span><a class="btn" href="${appUrl(app.id, 'performance', ctx.store, ctx.country)}">Set up</a></div>`;
    return;
  }
  if (g.syncing) watchGoogle(() => { if (box.isConnected) googleCard(box, ctx).catch(() => {}); }); // only this card, so nothing you're typing is lost
  const how = { bundle_id: 'Matched by bundle ID', store_id: 'Matched by store listing', manual: 'Picked by you' };
  const cell = (source, l) => `<td><select data-link="${source}" data-store="${l.store}" aria-label="${GOOGLE[source].name} app for ${STORE[l.store]}" style="max-width:100%">
      ${l.external_id == null ? '<option value="" selected disabled>Choose an app…</option>' : ''}
      ${l.choices.map((c) => `<option value="${esc(c.id)}" ${c.id === l.external_id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
      <option value="" ${l.external_id === '' ? 'selected' : ''}>Not used</option></select>
    <div class="small muted">${l.external_id == null ? 'No match found' : l.external_id === '' ? '' : how[l.matched_by]}</div></td>`;
  const lines = Object.keys(GOOGLE).map((k) => {
    const s = g.sources[k];
    if (!s) return `<div class="row"><span class="muted">${GOOGLE[k].add}</span><button class="btn small" data-add>Add ${GOOGLE[k].name}</button></div>`;
    if (s.error) return `<div class="check warn">${GOOGLE[k].name}: ${esc(s.error)}</div>`;
    if (s.apps === 0) return `<div class="row"><span class="muted">No ${GOOGLE[k].name} apps on this Google account, so it's left out.</span><button class="btn small" data-again>Look again</button></div>`;
    return '';
  }).join('');
  box.innerHTML = `<div class="row"><div style="flex:1;min-width:220px"><h3>Google data ${g.syncing ? '<span class="spinner"></span>' : ''}</h3><div class="muted">Signed in${g.email ? ` as ${esc(g.email)}` : ''}. Read-only, shared by all your apps.</div></div>
      ${g.expired ? '<button class="btn primary" data-reconnect>Sign in again</button>' : ''}<button class="btn" id="googleOff">Disconnect</button></div>
    ${g.sign_in_error ? `<p class="check warn">${esc(g.sign_in_error)}</p>` : ''}
    ${links.length ? `<div class="table-wrap"><table style="margin-top:10px"><thead><tr><th>Source</th>${links[0].listings.map((l) => `<th>${STORE[l.store]}</th>`).join('')}</tr></thead>
      <tbody>${links.map((s) => `<tr><td><b>${GOOGLE[s.source].name}</b><div class="small muted">${GOOGLE[s.source].short}</div></td>${s.listings.map((l) => cell(s.source, l)).join('')}</tr>`).join('')}</tbody></table></div>` : ''}
    <div class="stack" style="gap:8px;margin-top:12px">${lines}</div>`;

  const redraw = () => googleCard(box, ctx);
  bindReconnect(box, g);
  box.querySelectorAll('[data-link]').forEach((sel) => { sel.onchange = () => busy(null, async () => {
    await api(`/apps/${app.id}/google`, { method: 'PUT', body: { source: sel.dataset.link, store: sel.dataset.store, external_id: sel.value } });
    toast(sel.value ? 'Saved. Fetching its numbers…' : 'Saved');
    await redraw();
  }); });
  box.querySelectorAll('[data-add]').forEach((b) => { b.onclick = () => busy(b, () => connectGoogle(Object.keys(GOOGLE))); });
  box.querySelectorAll('[data-again]').forEach((b) => { b.onclick = () => busy(b, async () => { await api('/google/rediscover', { method: 'POST' }); await redraw(); }); });
  $('#googleOff', box).onclick = async (e) => {
    if (!confirm('Disconnect Google for all your apps? The saved sign-in is deleted. Numbers already fetched stay on this computer.')) return;
    await busy(e.target, () => api('/google', { method: 'DELETE' }));
    toast('Google disconnected');
    await redraw();
  };
}

// ---- competitors tab -------------------------------------------------------------

async function tabCompetitors(el, ctx) {
  const { app, store: st, country: cc, qs, listing } = ctx;
  const [comps, kws] = await Promise.all([api(`/apps/${app.id}/competitors?${qs}`), api(`/apps/${app.id}/keywords?${qs}`)]);
  const mine = listing.snapshots[cc] || {};
  el.innerHTML = `<div class="stack">
    <div class="row"><h2>${STORE[st]} competitors</h2><span class="small muted">data for ${ccLabel(cc)}</span><span class="spacer"></span><button class="btn primary" id="addComp">+ Add competitor</button></div>
    ${comps.length ? `
    <div class="card table-wrap"><table>
      <thead><tr><th>App</th><th>${st === 'ios' ? 'Subtitle' : 'Short description'}</th><th>Rating</th><th>Ratings</th>${st === 'android' ? '<th>Installs</th>' : ''}<th>Version</th><th></th></tr></thead>
      <tbody>
        <tr style="background:var(--accent-soft)"><td><div class="row" style="flex-wrap:nowrap">${iconImg(listing.icon, 'sm')}<b>${esc(mine.title || listing.name)}</b> <span class="badge">you</span></div></td>
          <td class="small">${esc(mine.subtitle || '')}</td><td class="num">${mine.rating?.toFixed(2) ?? '–'}</td><td class="num">${fmt(mine.rating_count)}</td>${st === 'android' ? `<td>${esc(mine.installs || '')}</td>` : ''}<td>${esc(mine.version || '')}</td><td></td></tr>
        ${comps.map((c) => `<tr><td><div class="row" style="flex-wrap:nowrap">${iconImg(c.icon, 'sm')}<a href="${esc(c.url)}" target="_blank" rel="noopener" style="color:var(--text)">${esc(c.title || c.name)}</a></div></td>
          <td class="small">${esc(c.subtitle || '')}</td><td class="num">${c.rating?.toFixed(2) ?? '–'}</td><td class="num">${fmt(c.rating_count)}</td>${st === 'android' ? `<td>${esc(c.installs || '')}</td>` : ''}<td>${esc(c.version || '')}</td>
          <td><button class="btn small ghost" data-del="${c.id}" title="Remove competitor">✕</button></td></tr>`).join('')}
      </tbody></table></div>
    ${kws.length ? `<div class="card table-wrap"><h3 style="margin-bottom:8px">Keyword ranks in ${ccLabel(cc)}: you vs competitors</h3><table>
      <thead><tr><th>Keyword</th><th>You</th>${comps.map((c) => `<th title="${esc(c.name)}">${esc((c.name || '').slice(0, 14))}</th>`).join('')}</tr></thead>
      <tbody>${kws.map((k) => `<tr><td>${esc(k.term)}</td><td>${rankCell(k.rank, k.checked_depth)}</td>${comps.map((c) => {
        const rk = k.competitor_ranks?.[c.id];
        const better = rk != null && (k.rank == null || rk < k.rank);
        return `<td>${rk === undefined ? '<span class="muted small">next check</span>' : `<span style="${better ? 'color:var(--bad);font-weight:650' : ''}">${rk ?? '<span class="muted">–</span>'}</span>`}</td>`;
      }).join('')}</tr>`).join('')}</tbody></table>
      <p class="small muted">Red = competitor outranks you. Competitor ranks are captured on each rank check.</p></div>` : ''}
    ` : `<div class="empty"><h2>No ${STORE[st]} competitors yet</h2><p>Add the apps you compete with to compare ratings and metadata, see who outranks you on each keyword in every country, and give Claude better context.</p></div>`}
  </div>`;
  $('#addComp').onclick = () => openAddCompetitor(ctx);
  el.querySelectorAll('[data-del]').forEach((b) => { b.onclick = async () => {
    if (!confirm('Remove this competitor?')) return;
    await api(`/competitors/${b.dataset.del}`, { method: 'DELETE' });
    tabCompetitors(el, ctx);
  }; });
}

// ---- reviews tab -----------------------------------------------------------------

async function tabReviews(el, ctx, opts = { maxRating: 5, allCountries: false }) {
  const { app, store: st, country: cc } = ctx;
  const { stats, reviews } = await api(`/apps/${app.id}/reviews?store=${st}&country=${opts.allCountries ? 'all' : cc}&limit=200&max_rating=${opts.maxRating}`);
  const total = stats.reduce((s, x) => s + x.n, 0);
  const byStar = Object.fromEntries(stats.map((s) => [s.rating, s.n]));
  el.innerHTML = `<div class="grid-2">
    <div class="card">
      <div class="row"><h2>${STORE[st]} reviews</h2><span class="spacer"></span>
        ${app.markets.length > 1 ? `<select id="revCountry"><option value="0">${ccLabel(cc)}</option><option value="1" ${opts.allCountries ? 'selected' : ''}>All countries</option></select>` : ''}
        <select id="ratingFilter">${[5, 4, 3, 2, 1].map((n) => `<option value="${n}" ${n === opts.maxRating ? 'selected' : ''}>${n === 5 ? 'All ratings' : `${n}★ and below`}</option>`).join('')}</select></div>
      ${reviews.map((r) => `<div class="review">
        <div class="row"><span class="stars">${stars(r.rating)}</span><span class="title">${esc(r.title || '')}</span><span class="spacer"></span>
        <span class="small muted">${esc(r.author || '')} · ${r.country.toUpperCase()} · v${esc(r.version || '?')} · ${esc((r.reviewed_at || '').slice(0, 10))}</span></div>
        <p>${esc(r.body || '')}</p></div>`).join('') || '<p class="muted">No reviews stored yet. They are fetched on each refresh.</p>'}
    </div>
    <div class="stack">
      <div class="card"><h3 style="margin-bottom:10px">Stored reviews (${fmt(total)})</h3>
        <div class="dist">${[5, 4, 3, 2, 1].map((n) => `<span class="small">${n}★</span><div class="track"><div class="fill" style="width:${total ? ((byStar[n] || 0) / total) * 100 : 0}%"></div></div><span class="small muted num">${byStar[n] || 0}</span>`).join('')}</div>
        <p class="small muted">The stores only expose recent reviews (Apple: last ~500 per country, Play: newest ~150 per fetch), so the archive builds up as the tracker runs.</p></div>
      <div class="card"><h3>Want the gist?</h3><p class="small muted">Claude can summarise complaints, praise and feature requests.</p>
        <a class="btn" href="${appUrl(app.id, 'claude', st, cc)}">Analyse with Claude →</a></div>
    </div></div>`;
  $('#ratingFilter').onchange = (e) => tabReviews(el, ctx, { ...opts, maxRating: Number(e.target.value) });
  const rc = $('#revCountry');
  if (rc) rc.onchange = (e) => tabReviews(el, ctx, { ...opts, allCountries: e.target.value === '1' });
}

// ---- history tab -----------------------------------------------------------------

async function tabHistory(el, ctx) {
  const { app, store: st, country: cc, qs } = ctx;
  const { mine, competitors } = await api(`/apps/${app.id}/history?${qs}`);
  const fields = [['title', 'Title'], ['subtitle', st === 'ios' ? 'Subtitle' : 'Short description'], ['version', 'Version'], ['genre', 'Category'], ['price', 'Price'], ['screenshots', 'Screenshots'], ['description', 'Description']];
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
  const snaps = [...mine].reverse(); // oldest first
  const changes = [...diff(snaps, null), ...competitors.flatMap((c) => diff([...c.snapshots].reverse(), c.name))].sort((x, y) => (x.at < y.at ? 1 : -1));
  const daily = new Map();
  for (const s of snaps) daily.set(s.fetched_at.slice(0, 10), s);
  const pts = [...daily.entries()];
  el.innerHTML = `<div class="grid-2">
    <div class="card"><h3>Rating & rating count · ${STORE[st]} ${ccLabel(cc)}</h3><div class="chart-box"><canvas id="ratingChart"></canvas></div>
      ${pts.length < 2 ? '<p class="small muted">The chart fills in as daily snapshots accumulate.</p>' : ''}</div>
    <div class="card"><h3 style="margin-bottom:4px">Metadata changes</h3>
      ${changes.map((c) => `<div class="change"><div class="field">${c.who ? `${esc(c.who)} · ` : ''}${c.label} · ${esc(c.at.slice(0, 10))}</div>
        ${c.long ? '<div class="small muted">Description updated</div>' : `<div><del>${esc(c.a)}</del> → <ins>${esc(c.b)}</ins></div>`}</div>`).join('')
        || "<p class=\"small muted\">No changes recorded yet. Every refresh snapshots the listing, so title, subtitle and version changes (yours and competitors') show up here.</p>"}
    </div></div>`;
  const accent = cssVar('--accent'), muted = cssVar('--muted'), grid = cssVar('--border');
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

async function tabClaude(el, ctx) {
  const { app, store: st, country: cc } = ctx;
  const ai = state.status?.ai || (await loadStatus())?.ai;
  const runs = await api(`/apps/${app.id}/ai`);
  const label = { keywords: 'Keyword suggestions', rewrite: 'Listing rewrite', metadata: 'Metadata ideas', reviews: 'Review analysis', projection: 'Projection', projection_ask: 'Projection question', ask: 'Question' };
  el.innerHTML = `<div class="stack">
    ${ai?.provider === 'none' ? `<div class="card" style="border-color:var(--warn)"><b>Claude isn't connected.</b> <span class="muted">${esc(ai.help)}</span></div>` : `<p class="small muted" style="margin:0">Using ${ai?.provider === 'api' ? `the Anthropic API (${esc(ai.model)})` : 'your Claude Code login'}. Claude sees this app's <b>${STORE[st]}</b> data for <b>${esc(COUNTRIES[cc] || cc.toUpperCase())}</b>: metadata, keywords, competitors and recent reviews. Switch platform or country above to change that.</p>`}
    ${ai?.usage_30d?.runs ? `<p class="small muted" style="margin:0">Last 30 days: ${ai.usage_30d.runs} Claude runs, ${ktok(ai.usage_30d.input_tokens)} input + ${ktok(ai.usage_30d.output_tokens)} output tokens. Identical requests within 24h reuse the earlier answer at no cost.</p>` : ''}
    <div class="card rewrite-cta">
      <div style="flex:1;min-width:240px"><b>Rewrite my ${STORE[st]} listing</b>
        <div class="small muted">Uses your best keyword opportunities in ${ccLabel(cc)} and ${STORE[st]}'s rules to write ${st === 'ios' ? 'the name, subtitle, keyword field and promotional text' : 'the name, short description and full description'}, checked against the character limits and ready to copy.</div></div>
      ${st === 'ios' ? '<label class="small row" style="gap:6px"><input type="checkbox" id="incDesc"> Include description</label>' : ''}
      <button class="btn primary" data-task="rewrite">✍ Rewrite listing</button>
    </div>
    <div class="ai-actions">
      <button class="btn ai-action" data-task="keywords"><b>Suggest keywords</b><span>20 new terms for ${ccLabel(cc)}, one click to track</span></button>
      <button class="btn ai-action" data-task="reviews"><b>Analyse reviews</b><span>Complaints, praise, feature requests</span></button>
    </div>
    <div class="card"><div class="row">
      <input type="text" id="question" placeholder="Ask anything, e.g. “Why did I drop this week?” or “Which keywords should I stop tracking?”" style="flex:1;min-width:240px">
      <button class="btn primary" id="askBtn">Ask Claude</button></div></div>
    <div class="card" id="aiOut" hidden></div>
    ${runs.length ? `<div class="card"><h3>Earlier results</h3>${runs.map((r) => `<details class="run"><summary>${label[r.kind] || r.kind}${r.input ? `: “${esc(r.input.slice(0, 80))}”` : ''} · ${r.store === 'all' ? 'both stores' : r.store ? STORE[r.store] : ''} ${r.country === 'all' ? 'all countries' : r.country ? r.country.toUpperCase() : ''} · ${ago(r.created_at)}${r.input_tokens != null ? ` · ${ktok(r.input_tokens + r.output_tokens)} tokens` : ''}</summary>
      <div class="md">${r.kind === 'keywords' ? keywordList(JSON.parse(r.output || '{}'), false, r.country) : r.kind === 'rewrite' ? rewriteView(JSON.parse(r.output || '{}'), r.id) : r.kind === 'projection' ? projectionView(JSON.parse(r.output), false) : md(r.output)}</div></details>`).join('')}</div>` : ''}
  </div>`;

  const out = $('#aiOut');
  const run = (task, btn, question, force = false) => busy(btn, async () => {
    out.hidden = false;
    out.innerHTML = '<p class="muted"><span class="spinner"></span> Claude is thinking. This can take up to a minute.</p>';
    try {
      const res = await api(`/apps/${app.id}/ai/${task}`, { body: { store: st, country: cc, question, force, include_description: !!$('#incDesc')?.checked } });
      const meta = res.cached
        ? `<div class="row small muted" style="margin-bottom:8px">Reused the answer from ${ago(res.run.created_at)}: the data hasn't changed, so no tokens were used. <button class="btn small" id="rerun">Run again</button></div>`
        : `<div class="small muted" style="margin-bottom:8px">${tokens(res.run)}</div>`;
      out.innerHTML = meta + (task === 'keywords' ? keywordList(res.result, true, cc) : task === 'rewrite' ? rewriteView(res.result, 'new') : `<div class="md">${md(res.result)}</div>`);
      wireKeywordAdds(out, app);
      wireCopy(out);
      if (task === 'rewrite') out.scrollIntoView({ behavior: 'smooth', block: 'start' });
      const again = $('#rerun');
      if (again) again.onclick = () => run(task, again, question, true);
      if (!res.cached) loadStatus();
    } catch (e) {
      out.innerHTML = `<p style="color:var(--bad)">${esc(e.message)}</p>`;
    }
  });
  el.querySelectorAll('[data-task]').forEach((b) => { b.onclick = () => run(b.dataset.task, b); });
  $('#askBtn').onclick = (e) => { const v = $('#question').value.trim(); if (v) run('ask', e.currentTarget, v); };
  $('#question').onkeydown = (e) => { if (e.key === 'Enter') $('#askBtn').click(); };
  wireKeywordAdds(el, app);
  wireCopy(el);
  // Arrived from the Keywords tab's "Rewrite listing" button.
  let autorun = null;
  try { autorun = sessionStorage.getItem('autorun'); sessionStorage.removeItem('autorun'); } catch { /* storage blocked */ }
  if (autorun === 'rewrite') el.querySelector('[data-task="rewrite"]')?.click();
}

// ---- listing rewrite view -------------------------------------------------------------

const copyStore = new Map(); // id -> text, so long values don't go into attributes
let copySeq = 0;
const copyBtn = (text, label = 'Copy') => {
  const id = `c${++copySeq}`;
  copyStore.set(id, text);
  return `<button class="btn small" data-copy="${id}">${label}</button>`;
};

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = Object.assign(document.createElement('textarea'), { value: text });
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
}

function wireCopy(root) {
  root.querySelectorAll('[data-copy]').forEach((b) => {
    b.onclick = async (e) => {
      e.preventDefault();
      await copyText(copyStore.get(b.dataset.copy) ?? '');
      const t = b.textContent;
      b.textContent = '✓ Copied';
      setTimeout(() => { b.textContent = t; }, 1500);
    };
  });
}

function countBadge(f) {
  const over = f.count > f.limit;
  return `<span class="count ${over ? 'over' : f.count >= f.limit * 0.9 ? 'full' : ''}">${f.count}/${f.limit}</span>`;
}

function issuesList(f) {
  if (!f.issues.length) return '<div class="check ok">✓ Within limits and policy checks</div>';
  return f.issues.map((i) => `<div class="check ${i.level}">${i.level === 'error' ? '✕' : '!'} ${esc(i.text)}</div>`).join('');
}

function rewriteView(r, runId) {
  if (!r?.fields) return '<p class="muted">No result.</p>';
  const all = r.fields.map((f) => `${f.label}:\n${f.value}`).join('\n\n');
  const statusLabel = { win: 'keep', push: 'push to top 3', gap: 'opportunity' };
  return `<div class="rewrite">
    <div class="row"><h3>Ready-to-paste ${STORE[r.store]} listing · ${ccLabel(r.country)}</h3><span class="spacer"></span>${copyBtn(all, 'Copy all')}</div>
    <p class="small muted" style="margin:4px 0 12px">Paste into ${esc(r.where)}</p>
    ${r.fields.map((f) => `<div class="field-card">
      <div class="row"><b>${esc(f.label)}</b><span class="badge">${f.indexed ? 'searchable' : 'not searchable'}</span><span class="spacer"></span>${countBadge(f)}${copyBtn(f.value)}</div>
      <div class="paste ${f.key === 'description' ? 'long' : ''}">${esc(f.value)}</div>
      ${issuesList(f)}
      ${f.current != null && f.key !== 'description' ? `<div class="small muted">Now: ${esc(f.current)}</div>` : ''}
      ${f.key === 'keywords' ? '<div class="small muted">Now: hidden (only you can see it in App Store Connect)</div>' : ''}
      ${f.note ? `<div class="small muted">${esc(f.note)}</div>` : ''}
    </div>`).join('')}
    ${r.alternatives?.length ? `<h3 style="margin-top:16px">Other options</h3>
      <div class="table-wrap"><table><tbody>${r.alternatives.map((alt) => `<tr>${alt.map((f) => `<td><div class="small muted">${esc(f.label)} ${countBadge(f)}</div>${esc(f.value)}${f.issues.length ? `<div class="check ${f.issues.some((i) => i.level === 'error') ? 'error' : 'warn'}">${esc(f.issues[0].text)}</div>` : ''}</td>`).join('')}
        <td style="text-align:right">${copyBtn(alt.map((f) => f.value).join('\n'))}</td></tr>`).join('')}</tbody></table></div>` : ''}
    ${r.notes ? `<p class="small" style="margin-top:12px"><b>Trade-offs:</b> ${esc(r.notes)}</p>` : ''}
    ${r.fixes?.length ? `<div class="small muted"><b>Automatic fixes:</b> ${r.fixes.map(esc).join(' ')}</div>` : ''}
    ${r.opportunities?.length ? `<h3 style="margin-top:16px">Keyword opportunities</h3>
      <div class="table-wrap"><table><thead><tr><th>Keyword</th><th>Rank</th><th>Pop.</th><th>Diff.</th><th>Status</th><th>Used in</th></tr></thead><tbody>
      ${r.opportunities.map((o) => {
        const t = (r.targets || []).find((x) => x.term.toLowerCase() === o.term.toLowerCase());
        return `<tr><td>${esc(o.term)}</td><td>${rankCell(o.rank)}</td><td class="num">${o.pop ?? '–'}</td><td class="num">${o.diff ?? '–'}</td>
          <td><span class="badge status-${o.status}">${statusLabel[o.status]}</span></td><td class="small">${t ? esc(t.field.replace('_', ' ')) : '<span class="muted">–</span>'}</td></tr>`;
      }).join('')}</tbody></table></div>` : ''}
    ${(r.targets || []).filter((t) => !r.opportunities?.some((o) => o.term.toLowerCase() === t.term.toLowerCase())).length
      ? `<p class="small muted">Also targets new terms: ${(r.targets || []).filter((t) => !r.opportunities?.some((o) => o.term.toLowerCase() === t.term.toLowerCase())).map((t) => esc(t.term)).join(', ')}. Track them on the Keywords tab to measure the effect.</p>` : ''}
  </div>`;
}

function keywordList(result, fresh, country) {
  const list = result?.keywords || [];
  const pr = { high: 0, medium: 1, low: 2 };
  const avoid = result?.avoid || [];
  return `${fresh ? `<div class="row"><h3>Suggested keywords for ${ccLabel(country)}</h3><span class="spacer"></span><button class="btn small" data-addall="${country}">Track all high priority</button></div>` : ''}
    ${result?.summary ? `<p>${esc(result.summary)}</p>` : ''}
    <table><thead><tr><th>Keyword</th>
      <th title="How worth targeting this is for your app right now, weighing search demand against competition for an app your size">Priority</th>
      <th title="How strong the apps already ranking for this term likely are (Claude's estimate; track it to get a measured difficulty)">Competition</th>
      <th>Why</th><th></th></tr></thead>
    <tbody>${[...list].sort((a, b) => pr[a.priority] - pr[b.priority]).map((k) => `<tr data-priority="${esc(k.priority)}">
      <td><b>${esc(k.term)}</b></td><td><span class="badge">${esc(k.priority)}</span></td><td class="small">${esc(k.competition || '-')}</td><td class="small muted">${esc(k.reason)}</td>
      <td><button class="btn small" data-addkw="${esc(k.term)}" data-country="${esc(country || '')}">+ Track</button></td></tr>`).join('')}</tbody></table>
    ${avoid.length ? `<h4 style="margin:16px 0 6px">Avoiding</h4>
    <table><thead><tr><th>Keyword</th><th>Why not</th></tr></thead><tbody>${avoid.map((a) => `<tr>
      <td>${esc(a.term)}</td><td class="small muted">${esc(a.reason)}</td></tr>`).join('')}</tbody></table>` : ''}`;
}

function wireKeywordAdds(root, app) {
  root.querySelectorAll('[data-addkw]').forEach((b) => { b.onclick = () => busy(b, async () => {
    await api(`/apps/${app.id}/keywords`, { body: { terms: [b.dataset.addkw], countries: b.dataset.country ? [b.dataset.country] : undefined } });
    b.textContent = '✓ Tracking';
    b.disabled = true;
    loadApps();
  }); });
  root.querySelectorAll('[data-addall]').forEach((b) => { b.onclick = () => busy(b, async () => {
    const terms = [...root.querySelectorAll('tr[data-priority="high"]')].map((tr) => tr.querySelector('[data-addkw]').dataset.addkw);
    const r = await api(`/apps/${app.id}/keywords`, { body: { terms, countries: [b.dataset.addall] } });
    toast(`Tracking ${r.added} keywords`);
    loadApps();
  }); });
}

// ---- settings tab: name, platforms, countries ----------------------------------------

async function tabSettings(el, ctx) {
  const { app } = ctx;
  const missing = ['ios', 'android'].filter((s) => !app.listings.some((l) => l.store === s));
  el.innerHTML = `<div class="stack">
    <div class="card"><h3>Name</h3>
      <div class="row" style="margin-top:8px"><input type="text" id="appName" value="${esc(app.name)}" style="flex:1;max-width:420px"><button class="btn" id="saveName">Save</button></div></div>

    <div class="card"><h3>Platforms</h3>
      <div class="table-wrap"><table style="margin-top:6px"><tbody>${app.listings.map((l) => `<tr>
        <td>${storeBadge(l.store)}</td><td><div class="row" style="flex-wrap:nowrap">${iconImg(l.icon, 'sm')} ${esc(l.name)}</div></td>
        <td class="small muted">${esc(l.store_id)}</td><td>${l.url ? `<a href="${esc(l.url)}" target="_blank" rel="noopener" class="small">Store page ↗</a>` : ''}</td>
        <td style="text-align:right">${app.listings.length > 1 ? `<button class="btn small ghost" data-rmstore="${l.store}">Remove</button>` : ''}</td></tr>`).join('')}</tbody></table></div>
      ${missing.length ? `<div class="row" style="margin-top:12px">
        <input type="text" id="newListing" placeholder="${missing[0] === 'android' ? 'Google Play link or package name, e.g. com.example.app' : 'App Store link or ID, e.g. https://apps.apple.com/us/app/…/id123456789'}" style="flex:1;min-width:260px">
        <button class="btn primary" id="addListing">Add ${STORE[missing[0]]}</button></div>
        <p class="small muted">Keywords, countries and history are shared, so you see iOS and Android side by side.</p>` : ''}
    </div>

    <div class="card"><h3>Countries</h3>
      <table style="margin-top:6px"><tbody>${app.markets.map((c) => `<tr>
        <td style="white-space:nowrap">${ccLabel(c)}</td><td>${esc(COUNTRIES[c] || '')}</td><td class="small muted">${app.keywords_by_country[c] || 0} keywords</td>
        <td style="text-align:right">${app.markets.length > 1 ? `<button class="btn small ghost" data-rmcc="${c}">Remove</button>` : ''}</td></tr>`).join('')}</tbody></table>
      <div class="row" style="margin-top:12px">
        <select id="newCountry">${Object.entries(COUNTRIES).filter(([c]) => !app.markets.includes(c)).map(([c, n]) => `<option value="${c}">${flag(c)} ${esc(n)}</option>`).join('')}<option value="other">Other (type a code)…</option></select>
        <input type="text" id="newCountryCode" placeholder="2-letter code" maxlength="2" style="width:110px" hidden>
        <label class="small row" style="gap:6px">Copy keywords from <select id="copyFrom"><option value="">none</option>${app.markets.map((c) => `<option value="${c}" ${c === app.markets[0] ? 'selected' : ''}>${c.toUpperCase()}</option>`).join('')}</select></label>
        <button class="btn primary" id="addCountry">Add country</button></div>
      <p class="small muted">Each country has its own keywords, ranks, ratings and reviews. Copying keywords is handy for countries that search in the same language.</p>
    </div>

    <div class="card" id="googleCard"><h3>Google data</h3></div>

    <div class="card" style="border-color:var(--bad)"><h3>Delete app</h3>
      <p class="small muted">Deletes this app's platforms, countries, keywords, competitors and all history.</p>
      <button class="btn" id="deleteApp" style="color:var(--bad)">Delete ${esc(app.name)}</button></div>
  </div>`;

  googleCard($('#googleCard'), ctx).catch((e) => toast(e.message, true));

  const after = async (msg) => { if (msg) toast(msg); await loadApps(); render(); };
  $('#saveName').onclick = (e) => busy(e.currentTarget, async () => { await api(`/apps/${app.id}`, { method: 'PATCH', body: { name: $('#appName').value } }); after('Saved'); });
  $('#addListing')?.addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const v = $('#newListing').value.trim();
    if (!v) return;
    toast('Adding platform… checking ranks for every keyword');
    await api(`/apps/${app.id}/listings`, { body: { input: v } });
    after('Platform added');
  }));
  el.querySelectorAll('[data-rmstore]').forEach((b) => { b.onclick = async () => {
    if (!confirm(`Remove the ${STORE[b.dataset.rmstore]} listing and its rank history?`)) return;
    await busy(b, () => api(`/apps/${app.id}/listings/${b.dataset.rmstore}`, { method: 'DELETE' }));
    after('Platform removed');
  }; });
  $('#newCountry').onchange = (e) => { $('#newCountryCode').hidden = e.target.value !== 'other'; };
  $('#addCountry').onclick = (e) => busy(e.currentTarget, async () => {
    const sel = $('#newCountry').value;
    const country = (sel === 'other' ? $('#newCountryCode').value.trim() : sel).toLowerCase();
    if (!country) return;
    toast(`Adding ${country.toUpperCase()}… fetching data for every platform`);
    await api(`/apps/${app.id}/markets`, { body: { country, copy_from: $('#copyFrom').value || null } });
    await loadApps();
    location.hash = appUrl(app.id, 'keywords', ctx.store, country);
    toast(`Now tracking ${country.toUpperCase()}`);
  });
  el.querySelectorAll('[data-rmcc]').forEach((b) => { b.onclick = async () => {
    if (!confirm(`Stop tracking ${b.dataset.rmcc.toUpperCase()}? Its keywords and rank history are deleted.`)) return;
    await busy(b, () => api(`/apps/${app.id}/markets/${b.dataset.rmcc}`, { method: 'DELETE' }));
    after('Country removed');
  }; });
  $('#deleteApp').onclick = async () => {
    if (!confirm(`Delete ${app.name} and all its history? This can't be undone.`)) return;
    await api(`/apps/${app.id}`, { method: 'DELETE' });
    await loadApps();
    location.hash = '#/';
    toast('App deleted');
  };
}

// ---- modals ---------------------------------------------------------------------

function searchBlock(storeChoice, countryFn, onPick) {
  return {
    html: `<div><label>…or search by name</label>
      <div class="row" style="margin-top:4px">
        <input type="text" id="appSearch" placeholder="App name" style="flex:1">
        ${storeChoice.length > 1 ? `<select id="appStore">${storeChoice.map((s) => `<option value="${s}">${STORE[s]}</option>`).join('')}</select>` : ''}
        <button class="btn" id="appSearchBtn" type="button">Search</button></div></div>
      <div class="results" id="appResults" hidden></div>`,
    wire() {
      $('#appSearch').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#appSearchBtn').click(); } };
      $('#appSearchBtn').onclick = (e) => busy(e.currentTarget, async () => {
        const term = $('#appSearch').value.trim();
        if (!term) return;
        const st = $('#appStore')?.value || storeChoice[0];
        const results = await api(`/search?store=${st}&country=${countryFn()}&term=${encodeURIComponent(term)}`);
        const box = $('#appResults');
        box.hidden = false;
        box.innerHTML = results.map((r) => `<button type="button" data-id="${esc(r.id)}">${iconImg(r.icon, 'sm')}<div style="flex:1;min-width:0"><div>${esc(r.name)}</div><div class="small muted">${esc(r.developer || '')}</div></div><span class="small muted">${r.ratingCount != null ? fmt(r.ratingCount) : ''}</span></button>`).join('') || '<p class="muted" style="padding:10px">No results</p>';
        box.querySelectorAll('button[data-id]').forEach((b) => { b.onclick = () => onPick(b.dataset.id, st, b); });
      });
    },
  };
}

function openAddApp() {
  const dlg = $('#modal');
  const form = $('#modalForm');
  const picked = new Set(['us']);
  const search = searchBlock(['ios', 'android'], () => [...picked][0] || 'us', (id, st) => {
    $(st === 'ios' ? '#iosInput' : '#playInput').value = id;
    $('#appResults').hidden = true;
  });
  form.innerHTML = `
    <h2>Track an app</h2>
    <div><label for="iosInput">App Store link or ID</label>
      <input type="text" id="iosInput" placeholder="https://apps.apple.com/us/app/…/id123456789" style="margin-top:4px"></div>
    <div><label for="playInput">Google Play link or package name</label>
      <input type="text" id="playInput" placeholder="https://play.google.com/store/apps/details?id=com.example.app" style="margin-top:4px"></div>
    <p class="small muted" style="margin:-4px 0 0">Fill in one or both. If your app is on both stores, add both so they're grouped as one app.</p>
    ${search.html}
    <div><label>Countries to track</label>
      <div class="chips" id="ccChips" style="margin-top:6px"></div>
      <div class="row" style="margin-top:6px"><select id="ccAdd"><option value="">+ Add country…</option>${Object.entries(COUNTRIES).map(([c, n]) => `<option value="${c}">${flag(c)} ${esc(n)}</option>`).join('')}</select>
      <input type="text" id="ccCustom" placeholder="or a code, e.g. hu" maxlength="2" style="width:150px"></div></div>
    <div class="row"><span class="spacer"></span><button class="btn ghost" value="cancel">Cancel</button><button class="btn primary" id="createApp" type="button">Add app</button></div>`;
  const drawChips = () => {
    $('#ccChips').innerHTML = [...picked].map((c) => `<span class="chip">${ccLabel(c)} <button type="button" data-rm="${c}" title="Remove">×</button></span>`).join('') || '<span class="small muted">Pick at least one country</span>';
    $('#ccChips').querySelectorAll('[data-rm]').forEach((b) => { b.onclick = () => { picked.delete(b.dataset.rm); drawChips(); }; });
  };
  drawChips();
  $('#ccAdd').onchange = (e) => { if (e.target.value) picked.add(e.target.value); e.target.value = ''; drawChips(); };
  $('#ccCustom').onkeydown = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); const v = e.target.value.trim().toLowerCase(); if (/^[a-z]{2}$/.test(v)) { picked.add(v); e.target.value = ''; drawChips(); } }
  };
  search.wire();
  $('#createApp').onclick = (e) => busy(e.currentTarget, async () => {
    const custom = $('#ccCustom').value.trim().toLowerCase();
    if (/^[a-z]{2}$/.test(custom)) picked.add(custom);
    const inputs = [$('#iosInput').value.trim(), $('#playInput').value.trim()].filter(Boolean);
    if (!inputs.length) throw new Error('Add an App Store or Google Play link');
    if (!picked.size) throw new Error('Pick at least one country');
    const created = await api('/apps', { body: { inputs, countries: [...picked] } });
    dlg.close();
    toast(`Added ${created.name}`);
    await loadApps();
    location.hash = appUrl(created.id, 'keywords', created.listings[0].store, created.markets[0]);
  });
  dlg.showModal();
  $('#iosInput').focus();
}

function openAddCompetitor(ctx) {
  const { app, store: st, country: cc } = ctx;
  const dlg = $('#modal');
  const form = $('#modalForm');
  const stores = app.listings.map((l) => l.store);
  const add = (input, s, btn) => busy(btn, async () => {
    const c = await api(`/apps/${app.id}/competitors`, { body: { input, store: s } });
    dlg.close();
    toast(`Added ${c.name}. It's tracked in all ${app.markets.length} countr${app.markets.length === 1 ? 'y' : 'ies'}.`);
    if (c.store !== st) location.hash = appUrl(app.id, 'competitors', c.store, cc); else render();
  });
  const search = searchBlock([st, ...stores.filter((s) => s !== st)], () => cc, (id, s, b) => add(id, s, b));
  form.innerHTML = `
    <h2>Add a competitor to ${esc(app.name)}</h2>
    <div><label for="compInput">Store link, App Store ID or Play package name</label>
      <div class="row" style="margin-top:4px"><input type="text" id="compInput" placeholder="${st === 'ios' ? 'https://apps.apple.com/us/app/…/id123456789' : 'https://play.google.com/store/apps/details?id=…'}" style="flex:1">
      <button class="btn primary" id="compAdd" type="button">Add</button></div>
      <div class="small muted" style="margin-top:4px">Competitors belong to one platform and are compared in every country you track.</div></div>
    ${search.html}
    <div class="row"><span class="spacer"></span><button class="btn ghost" value="cancel">Close</button></div>`;
  $('#compAdd').onclick = (e) => { const v = $('#compInput').value.trim(); if (v) add(v, null, e.currentTarget); };
  $('#compInput').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#compAdd').click(); } };
  search.wire();
  dlg.showModal();
  $('#compInput').focus();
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
