import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { q, appDetail } from './db.js';
import * as tracker from './tracker.js';
import * as ai from './ai.js';
import * as google from './google.js';
import { performance } from './performance.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 4321);
const HOST = process.env.HOST || '127.0.0.1'; // local only by default
const REFRESH_HOURS = Number(process.env.ASO_REFRESH_HOURS ?? 24);

const app = express();
app.use(express.json({ limit: '1mb' }));
// Google sends the browser back to http://127.0.0.1:PORT/?state=…&code=… after sign-in.
app.get('/', async (req, res, next) => {
  const { state, code, error } = req.query;
  if (typeof state !== 'string' || !(code || error)) return next();
  res.redirect(`/${await google.finishSignIn({ state, code: code && String(code), error: error && String(error) })}`);
});
app.use(express.static(path.join(root, 'public')));
app.use('/vendor/chart.js', express.static(path.join(root, 'node_modules/chart.js/dist')));
app.use('/vendor/marked', express.static(path.join(root, 'node_modules/marked/lib')));

// Wrap async handlers so errors become JSON responses.
const h = (fn) => async (req, res) => {
  try {
    const out = await fn(req, res);
    if (!res.headersSent) res.json(out ?? { ok: true });
  } catch (e) {
    console.error('[api]', req.method, req.path, e.message);
    res.status(e.status || 400).json({ error: e.message });
  }
};
const fail = (msg, status = 400) => Object.assign(new Error(msg), { status });
const num = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n)) throw fail('Bad id');
  return n;
};
const mustApp = (id) => {
  const a = q.getApp(num(id));
  if (!a) throw fail('App not found', 404);
  return a;
};
/** Which platform listing + country a request is about (defaults: first of each). `all`: store=all and country=all are allowed. */
const scope = (appId, src, all = false) => {
  try {
    const s = ai.pickScope(appId, { store: src.store, country: src.country }, all);
    return { listing: s.listing, store: s.store, country: s.country };
  } catch (e) {
    throw fail(e.message);
  }
};

app.get('/api/status', h(() => ({ refresh: tracker.refreshStatus(), ai: { ...ai.aiStatus(), usage_30d: q.aiUsage(30) }, google: google.status(), refresh_hours: REFRESH_HOURS })));
app.get('/api/overview', h(() => tracker.overview()));

// ---- apps, platforms, countries ---------------------------------------------------
app.get('/api/apps', h(() => q.apps().map((a) => appDetail(a.id))));
app.post('/api/apps', h((req) => tracker.createApp(req.body || {})));
app.get('/api/apps/:id', h((req) => appDetail(mustApp(req.params.id).id)));
app.patch('/api/apps/:id', h((req) => {
  const a = mustApp(req.params.id);
  q.updateApp(a.id, { name: req.body?.name?.trim() || null });
  return appDetail(a.id);
}));
app.delete('/api/apps/:id', h((req) => { q.deleteApp(mustApp(req.params.id).id); }));
app.post('/api/apps/:id/listings', h((req) => tracker.addListing(mustApp(req.params.id).id, req.body?.input)));
app.delete('/api/apps/:id/listings/:store', h((req) => tracker.removeListing(mustApp(req.params.id).id, req.params.store)));
app.post('/api/apps/:id/markets', h((req) => tracker.addMarket(mustApp(req.params.id).id, req.body?.country, { copyKeywordsFrom: req.body?.copy_from || null })));
app.delete('/api/apps/:id/markets/:country', h((req) => tracker.removeMarket(mustApp(req.params.id).id, req.params.country)));
app.post('/api/apps/:id/refresh', h((req) => {
  tracker.refreshAll({ onlyAppId: mustApp(req.params.id).id }); // runs in background
  return tracker.refreshStatus();
}));

// ---- Firebase + AdMob (optional) -------------------------------------------------------
app.post('/api/google/connect', h((req) => {
  // Google returns the browser to 127.0.0.1, so this only works on the computer running the tracker.
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(req.hostname)) throw fail(`Open http://127.0.0.1:${PORT} on the computer running the tracker to sign in to Google.`);
  return { url: google.beginSignIn({ sources: req.body?.sources, returnTo: req.body?.return_to, redirectUri: `http://127.0.0.1:${PORT}` }) };
}));
app.delete('/api/google', h(async () => { await google.disconnect(); }));
app.post('/api/google/rediscover', h(() => { google.sync({ rediscover: true }).catch(() => {}); }));
app.get('/api/apps/:id/performance', h((req) => {
  const a = mustApp(req.params.id);
  const s = scope(a.id, req.query, true);
  const days = [7, 28, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 28;
  const st = google.status();
  return { google: st, linked: (s.listing.listings || [s.listing]).some(({ id }) => q.googleLinks(id).some((l) => l.external_id)), ...(st.connected ? performance(s.listing, s.country, days) : { sources: [] }) };
}));
app.get('/api/apps/:id/google', h((req) => google.appLinks(mustApp(req.params.id).id)));
app.put('/api/apps/:id/google', h((req) => { google.chooseLink(mustApp(req.params.id).id, req.body?.store, req.body?.source, req.body?.external_id); }));

// Listing + competitor snapshots for one platform/country (history tab).
app.get('/api/apps/:id/history', h((req) => {
  const a = mustApp(req.params.id);
  const s = scope(a.id, req.query);
  return {
    mine: q.listingSnapshots(s.listing.id, s.country),
    competitors: q.competitors(a.id, s.store, s.country).map((c) => ({ id: c.id, name: c.title || c.name, snapshots: q.competitorSnapshots(c.id, s.country) })),
  };
}));

// ---- competitors ---------------------------------------------------------------------
app.get('/api/apps/:id/competitors', h((req) => {
  const a = mustApp(req.params.id);
  const s = scope(a.id, req.query);
  return q.competitors(a.id, req.query.all ? null : s.store, s.country);
}));
app.post('/api/apps/:id/competitors', h((req) => tracker.addCompetitor(mustApp(req.params.id).id, req.body || {})));
app.delete('/api/competitors/:id', h((req) => { q.deleteCompetitor(num(req.params.id)); }));

// Store search (to find apps / competitors by name)
app.get('/api/search', h(async (req) => {
  const { store = 'ios', term, country = 'us' } = req.query;
  if (!term) throw fail('term required');
  return (await tracker.storeApi(store).search(String(term), tracker.normCountry(country), 25)).slice(0, 25);
}));

// ---- keywords -----------------------------------------------------------------------------
app.get('/api/apps/:id/keywords', h((req) => {
  const a = mustApp(req.params.id);
  const s = scope(a.id, req.query);
  return q.keywords(a.id, s.country, s.listing.id, s.store);
}));
app.post('/api/apps/:id/keywords', h(async (req) => {
  const a = mustApp(req.params.id);
  const ids = await tracker.addKeywords(a.id, req.body?.terms, req.body?.countries);
  return { added: ids.length };
}));
app.delete('/api/keywords/:id', h((req) => { q.deleteKeyword(num(req.params.id)); }));
app.post('/api/keywords/:id/check', h((req) => tracker.checkKeyword(num(req.params.id))));
app.post('/api/keywords/:id/popularity', h(async (req) => ({ popularity: await tracker.estimatePopularity(num(req.params.id), req.body?.store || 'ios') })));
const kwListing = (req) => {
  const kw = q.getKeyword(num(req.params.id));
  if (!kw) throw fail('Keyword not found', 404);
  return { kw, listing: scope(kw.app_id, { store: req.query.store, country: kw.country }).listing };
};
app.get('/api/keywords/:id/history', h((req) => {
  const { kw, listing } = kwListing(req);
  return q.rankHistory(kw.id, listing.id, Number(req.query.days || 90));
}));
app.get('/api/keywords/:id/top', h((req) => {
  const { kw, listing } = kwListing(req);
  const r = q.latestRanking(kw.id, listing.id);
  return r ? { checked_at: r.checked_at, top_apps: JSON.parse(r.top_apps || '[]') } : { top_apps: [] };
}));
app.get('/api/apps/:id/opportunities', h((req) => {
  const a = mustApp(req.params.id);
  const s = scope(a.id, req.query);
  return tracker.keywordOpportunities(a.id, s.store, s.country);
}));
app.get('/api/apps/:id/keyword-ideas', h((req) => {
  const a = mustApp(req.params.id);
  const s = scope(a.id, req.query);
  return tracker.keywordIdeas(a.id, s.store, s.country);
}));

// ---- reviews ---------------------------------------------------------------------------------
app.get('/api/apps/:id/reviews', h((req) => {
  const a = mustApp(req.params.id);
  const s = scope(a.id, req.query);
  const country = req.query.country === 'all' ? null : s.country;
  return {
    stats: q.reviewStats(s.listing.id, country),
    reviews: q.reviews(s.listing.id, country, Number(req.query.limit || 100), Number(req.query.max_rating || 5)),
  };
}));

// ---- Claude ------------------------------------------------------------------------------------
app.get('/api/apps/:id/ai', h((req) => q.aiRuns(mustApp(req.params.id).id)));
app.post('/api/apps/:id/ai/:task', h(async (req) => {
  const a = mustApp(req.params.id);
  const task = req.params.task;
  if (!['keywords', 'rewrite', 'reviews', 'projection', 'projection_ask', 'ask'].includes(task)) throw fail('Unknown AI task');
  const { store, country, question, force, include_description } = req.body || {};
  const out = await ai.tasks[task](a.id, { store, country }, { question, force: !!force, options: { includeDescription: !!include_description } });
  return { ...out, provider: ai.provider() };
}));

// Refresh everything
app.post('/api/refresh', h(() => { tracker.refreshAll(); return tracker.refreshStatus(); }));

app.listen(PORT, HOST, () => {
  const a = ai.aiStatus();
  console.log(`\n  ASO Tracker running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  console.log(`  Claude: ${a.provider === 'none' ? 'not connected (see README)' : `${a.provider} · ${a.model}`}`);
  console.log(`  Auto-refresh: ${REFRESH_HOURS > 0 ? `every ${REFRESH_HOURS}h while running` : 'off'}\n`);
});

// Daily auto-refresh while the server is running (and catch-up on start).
if (REFRESH_HOURS > 0) {
  const tick = () => { if (tracker.refreshDue(REFRESH_HOURS) && q.apps().length) tracker.refreshAll(); };
  setTimeout(tick, 10_000);
  setInterval(tick, 30 * 60e3).unref();
}
