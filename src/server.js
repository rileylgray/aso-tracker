import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { q } from './db.js';
import * as tracker from './tracker.js';
import * as ai from './ai.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 4321);
const HOST = process.env.HOST || '127.0.0.1'; // local only by default
const REFRESH_HOURS = Number(process.env.ASO_REFRESH_HOURS || 24);

const app = express();
app.use(express.json({ limit: '1mb' }));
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
const num = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n)) throw Object.assign(new Error('Bad id'), { status: 400 });
  return n;
};
const mustApp = (id) => {
  const a = q.getApp(num(id));
  if (!a) throw Object.assign(new Error('App not found'), { status: 404 });
  return a;
};

app.get('/api/status', h(() => ({ refresh: tracker.refreshStatus(), ai: ai.aiStatus(), refresh_hours: REFRESH_HOURS })));

// Apps
app.get('/api/apps', h(() => q.listApps()));
app.post('/api/apps', h((req) => tracker.addApp(req.body)));
app.get('/api/apps/:id', h((req) => {
  const a = mustApp(req.params.id);
  return { ...a, snapshot: q.latestSnapshot(a.id) };
}));
app.delete('/api/apps/:id', h((req) => { q.deleteApp(mustApp(req.params.id).id); }));
app.get('/api/apps/:id/history', h((req) => q.snapshots(mustApp(req.params.id).id)));
app.post('/api/apps/:id/refresh', h(async (req) => {
  const a = mustApp(req.params.id);
  tracker.refreshAll({ onlyAppId: a.id }); // runs in background
  return tracker.refreshStatus();
}));

// Competitors
app.get('/api/apps/:id/competitors', h((req) => q.competitors(mustApp(req.params.id).id)));
app.post('/api/apps/:id/competitors', h((req) => tracker.addApp({ ...req.body, competitorOf: mustApp(req.params.id).id })));

// Store search (to find apps / competitors by name)
app.get('/api/search', h(async (req) => {
  const { store = 'ios', term, country = 'us' } = req.query;
  if (!term) throw new Error('term required');
  return (await tracker.storeApi(store).search(String(term), String(country).toLowerCase(), 25)).slice(0, 25);
}));

// Keywords
app.get('/api/apps/:id/keywords', h((req) => q.keywords(mustApp(req.params.id).id).map((k) => ({
  ...k, competitor_ranks: k.competitor_ranks ? JSON.parse(k.competitor_ranks) : {},
}))));
app.post('/api/apps/:id/keywords', h(async (req) => {
  const a = mustApp(req.params.id);
  const terms = Array.isArray(req.body.terms) ? req.body.terms : String(req.body.terms || '').split(/[\n,]/);
  const ids = await tracker.addKeywords(a.id, terms);
  return { added: ids.length };
}));
app.delete('/api/keywords/:id', h((req) => { q.deleteKeyword(num(req.params.id)); }));
app.post('/api/keywords/:id/check', h((req) => tracker.checkKeyword(num(req.params.id))));
app.post('/api/keywords/:id/popularity', h(async (req) => ({ popularity: await tracker.estimatePopularity(num(req.params.id)) })));
app.get('/api/keywords/:id/history', h((req) => q.rankHistory(num(req.params.id), Number(req.query.days || 90))));
app.get('/api/keywords/:id/top', h((req) => {
  const r = q.latestRanking(num(req.params.id));
  return r ? { checked_at: r.checked_at, top_apps: JSON.parse(r.top_apps || '[]') } : { top_apps: [] };
}));
app.get('/api/apps/:id/keyword-ideas', h((req) => tracker.keywordIdeas(mustApp(req.params.id).id)));

// Reviews
app.get('/api/apps/:id/reviews', h((req) => {
  const a = mustApp(req.params.id);
  return { stats: q.reviewStats(a.id), reviews: q.reviews(a.id, Number(req.query.limit || 100), Number(req.query.max_rating || 5)) };
}));

// Claude
app.get('/api/apps/:id/ai', h((req) => q.aiRuns(mustApp(req.params.id).id)));
app.post('/api/apps/:id/ai/:task', h(async (req) => {
  const a = mustApp(req.params.id);
  const task = req.params.task;
  if (!['keywords', 'metadata', 'reviews', 'ask'].includes(task)) throw new Error('Unknown AI task');
  const result = await ai.tasks[task](a.id, req.body?.question);
  return { result, provider: ai.provider() };
}));

// Refresh everything
app.post('/api/refresh', h(() => { tracker.refreshAll(); return tracker.refreshStatus(); }));

app.listen(PORT, HOST, () => {
  const a = ai.aiStatus();
  console.log(`\n  ASO Tracker running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  console.log(`  Claude: ${a.provider === 'none' ? 'not connected (see README)' : `${a.provider} · ${a.model}`}`);
  console.log(`  Auto-refresh: every ${REFRESH_HOURS}h while running\n`);
});

// Daily auto-refresh while the server is running (and catch-up on start).
if (REFRESH_HOURS > 0) {
  const tick = () => { if (tracker.refreshDue(REFRESH_HOURS) && q.listApps().length) tracker.refreshAll(); };
  setTimeout(tick, 10_000);
  setInterval(tick, 30 * 60e3).unref();
}
