// Core tracking logic: adding apps, checking keyword ranks, snapshots, reviews.
import { q, db } from './db.js';
import * as appstore from './stores/appstore.js';
import * as playstore from './stores/playstore.js';

const STORES = { ios: appstore, android: playstore };
export const storeApi = (store) => {
  const s = STORES[store];
  if (!s) throw new Error(`Unknown store "${store}" (use ios or android)`);
  return s;
};

const log = (...a) => console.error('[tracker]', ...a);

/** Accepts an App Store / Play URL, a numeric iOS id, or an Android package name. */
export function parseAppInput(input, storeHint) {
  const s = String(input || '').trim();
  if (!s) throw new Error('Enter an app URL, App Store ID, or Play package name');
  let m = s.match(/apps\.apple\.com\/.*?\/id(\d+)/) || s.match(/itunes\.apple\.com\/.*?\/id(\d+)/);
  if (m) return { store: 'ios', id: m[1] };
  m = s.match(/play\.google\.com\/store\/apps\/details\?(?:.*&)?id=([\w.]+)/);
  if (m) return { store: 'android', id: m[1] };
  if (/^(id)?\d{6,}$/.test(s)) return { store: 'ios', id: s.replace(/^id/, '') };
  if (/^[a-zA-Z][\w]*(\.[\w]+)+$/.test(s)) return { store: 'android', id: s };
  if (storeHint) return { store: storeHint, id: s };
  throw new Error(`Couldn't tell which store "${s}" belongs to. Paste the store URL instead.`);
}

export async function addApp({ input, store, country = 'us', competitorOf = null }) {
  const parsed = parseAppInput(input, store);
  country = (country || 'us').toLowerCase();
  if (competitorOf) {
    const parent = q.getApp(competitorOf);
    if (!parent) throw new Error('Parent app not found');
    if (parent.store !== parsed.store) throw new Error(`Competitor must be on the same store as the app (${parent.store})`);
    country = parent.country;
  }
  const existing = q.findApp(parsed.store, parsed.id, country, competitorOf);
  if (existing) return existing;

  const info = await storeApi(parsed.store).lookup(parsed.id, country);
  const existing2 = q.findApp(parsed.store, info.store_id, country, competitorOf);
  if (existing2) return existing2;

  const { lastInsertRowid } = q.insertApp({ ...info, store: parsed.store, country, competitor_of: competitorOf });
  const id = Number(lastInsertRowid);
  q.insertSnapshot(id, info.snapshot);
  if (!competitorOf) await refreshReviews(id).catch((e) => log('reviews failed', e.message));
  return q.getApp(id);
}

export async function snapshotApp(appId) {
  const app = q.getApp(appId);
  const info = await storeApi(app.store).lookup(app.store_id, app.country);
  q.updateAppInfo(appId, info);
  q.insertSnapshot(appId, info.snapshot);
  return info.snapshot;
}

export async function refreshReviews(appId) {
  const app = q.getApp(appId);
  const list = await storeApi(app.store).reviews(app.store_id, app.country);
  let added = 0;
  for (const r of list) {
    if (!r.review_id) continue;
    added += Number(q.insertReview(appId, r).changes);
  }
  return { fetched: list.length, added };
}

// ---- keyword metrics ---------------------------------------------------------

// Play search results lack rating counts, so we look them up (cached) for the top 10.
const playRatingCache = new Map();
async function playRatingCount(appId, country) {
  const key = `${country}:${appId}`;
  const hit = playRatingCache.get(key);
  if (hit && Date.now() - hit.at < 12 * 3600e3) return hit.value;
  const value = await playstore.ratingCount(appId, country).catch(() => ({ ratingCount: 0, rating: null }));
  playRatingCache.set(key, { at: Date.now(), value });
  return value;
}

/**
 * Difficulty (0-100): how entrenched the top 10 results are. Mostly driven by
 * rating volume (log scale; ~100k ratings ≈ maxed out) plus average rating.
 * A heuristic, not a store-provided number.
 */
function difficultyScore(top) {
  if (!top.length) return 0;
  const vol = top.map((a) => Math.min(1, Math.log10((a.ratingCount || 0) + 1) / 5));
  const qual = top.map((a) => (a.rating ? a.rating / 5 : 0.6));
  const avg = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;
  // Fewer than 10 results means a thin market — scale down.
  const fill = Math.min(1, top.length / 10);
  return Math.round((avg(vol) * 75 + avg(qual) * 25) * fill);
}

export async function checkKeyword(keywordId) {
  const kw = q.getKeyword(keywordId);
  const app = q.getApp(kw.app_id);
  const api = storeApi(app.store);
  const results = await api.search(kw.term, app.country);

  const rankOf = (storeId) => {
    const i = results.findIndex((r) => r.id === storeId);
    return i === -1 ? null : i + 1;
  };

  const top = results.slice(0, 10);
  if (app.store === 'android') {
    for (const a of top) Object.assign(a, await playRatingCount(a.id, app.country));
  }

  const competitor_ranks = {};
  for (const c of q.competitors(app.id)) competitor_ranks[c.id] = rankOf(c.store_id);

  const row = {
    rank: rankOf(app.store_id),
    checked_depth: results.length,
    difficulty: difficultyScore(top),
    top_apps: top.map(({ id, name, developer, icon, rating, ratingCount }) => ({ id, name, developer, icon, rating, ratingCount })),
    competitor_ranks,
  };
  q.insertRanking(keywordId, row);
  return row;
}

/**
 * Popularity (0-100) heuristic from store autocomplete: the fewer letters you
 * need to type before the store suggests this exact term, the more people
 * search it. Costs up to ~len(term) requests, so it's run on demand / weekly.
 */
export async function estimatePopularity(keywordId) {
  const kw = q.getKeyword(keywordId);
  const app = q.getApp(kw.app_id);
  const api = storeApi(app.store);
  const term = kw.term.toLowerCase().trim();
  let score = 0;
  for (let i = Math.min(2, term.length); i <= term.length; i++) {
    const prefix = term.slice(0, i);
    if (prefix.endsWith(' ')) continue;
    const sugg = (await api.suggest(prefix, app.country).catch(() => [])).map((s) => s.toLowerCase().trim());
    const pos = sugg.indexOf(term);
    if (pos !== -1) {
      const typedFraction = (i - 1) / Math.max(1, term.length - 1); // 0 = after 1-2 chars, 1 = full term
      score = Math.round(Math.max(8, 100 - typedFraction * 80 - pos * 3));
      break;
    }
  }
  // Not suggested even when fully typed → very low search volume.
  if (!score) score = 5;
  q.setPopularity(keywordId, score);
  return score;
}

export async function addKeywords(appId, terms, { check = true } = {}) {
  const added = [];
  for (const raw of terms) {
    const term = raw.toLowerCase().replace(/\s+/g, ' ').trim();
    if (!term) continue;
    const r = q.insertKeyword(appId, term);
    if (r.changes) added.push(Number(r.lastInsertRowid));
  }
  if (check) {
    for (const id of added) await checkKeyword(id).catch((e) => log('rank check failed', e.message));
  }
  return added;
}

/** Non-AI keyword ideas: store autocomplete for tracked terms + words competitors use. */
export async function keywordIdeas(appId) {
  const app = q.getApp(appId);
  const api = storeApi(app.store);
  const tracked = new Set(q.keywords(appId).map((k) => k.term));
  const ideas = new Map();
  const bump = (term, source) => {
    term = term.toLowerCase().replace(/\s+/g, ' ').trim();
    if (!term || tracked.has(term) || term.length < 3) return;
    const cur = ideas.get(term) || { term, score: 0, sources: new Set() };
    cur.score++;
    cur.sources.add(source);
    ideas.set(term, cur);
  };

  for (const k of [...tracked].slice(0, 15)) {
    for (const s of await api.suggest(k, app.country).catch(() => [])) bump(s, 'autocomplete');
  }
  const stop = new Set('the a an and or for of to in on with by your my you app apps free best new top pro & - : – | game games'.split(' '));
  const titles = q.competitors(appId).flatMap((c) => [c.title || c.name, c.subtitle]).filter(Boolean);
  for (const t of titles) {
    const words = t.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
    for (let n = 1; n <= 3; n++) {
      for (let i = 0; i + n <= words.length; i++) {
        const gram = words.slice(i, i + n);
        if (stop.has(gram[0]) || stop.has(gram[gram.length - 1])) continue;
        bump(gram.join(' '), 'competitors');
      }
    }
  }
  return [...ideas.values()]
    .map((i) => ({ ...i, sources: [...i.sources] }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 60);
}

// ---- refresh ----------------------------------------------------------------

let running = null;
export const refreshStatus = () => ({
  running: !!running,
  progress: running?.progress || null,
  last_refresh: q.getMeta('last_refresh') || null,
  last_error: q.getMeta('last_refresh_error') || null,
});

export function refreshAll({ onlyAppId } = {}) {
  if (running) return running.promise;
  const state = { progress: 'starting' };
  state.promise = (async () => {
    const errors = [];
    const apps = q.listApps().filter((a) => !onlyAppId || a.id === Number(onlyAppId));
    for (const app of apps) {
      const label = app.name || app.store_id;
      const step = async (what, fn) => {
        state.progress = `${label}: ${what}`;
        try { await fn(); } catch (e) { errors.push(`${label} ${what}: ${e.message}`); log(label, what, e.message); }
      };
      await step('metadata', () => snapshotApp(app.id));
      for (const c of q.competitors(app.id)) await step(`competitor ${c.name}`, () => snapshotApp(c.id));
      for (const k of q.keywords(app.id)) await step(`"${k.term}"`, () => checkKeyword(k.id));
      // Popularity changes slowly: recompute weekly.
      for (const k of q.keywords(app.id)) {
        const stale = !k.popularity_at || Date.now() - Date.parse(k.popularity_at.replace(' ', 'T') + 'Z') > 7 * 86400e3;
        if (stale) await step(`popularity "${k.term}"`, () => estimatePopularity(k.id));
      }
      await step('reviews', () => refreshReviews(app.id));
    }
    if (!onlyAppId) q.setMeta('last_refresh', new Date().toISOString());
    q.setMeta('last_refresh_error', errors.slice(0, 20).join('\n'));
    return { apps: apps.length, errors };
  })().finally(() => { running = null; });
  running = state;
  return state.promise;
}

/** True when the last full refresh is older than `hours`. */
export function refreshDue(hours) {
  const last = q.getMeta('last_refresh');
  return !last || Date.now() - Date.parse(last) > hours * 3600e3;
}

export { db };
