// Core tracking logic: apps, platforms, countries, competitors, keyword ranks,
// snapshots and reviews.
import { q, appDetail } from './db.js';
import * as appstore from './stores/appstore.js';
import * as playstore from './stores/playstore.js';
import * as google from './google.js';
import { recentNumbers } from './performance.js';

const STORES = { ios: appstore, android: playstore };
export const STORE_NAMES = { ios: 'App Store', android: 'Google Play' };
export const storeApi = (store) => {
  const s = STORES[store];
  if (!s) throw new Error(`Unknown store "${store}" (use ios or android)`);
  return s;
};

const log = (...a) => console.error('[tracker]', ...a);
const fail = (msg, status = 400) => Object.assign(new Error(msg), { status });

export function normCountry(c) {
  const v = String(c || '').trim().toLowerCase();
  if (!/^[a-z]{2}$/.test(v)) throw fail(`"${c}" isn't a 2-letter country code (e.g. us, gb, de)`);
  return v;
}
const normCountries = (list) => [...new Set((Array.isArray(list) ? list : String(list || '').split(/[\s,]+/)).filter(Boolean).map(normCountry))];
const normTerm = (t) => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim();

/** Accepts an App Store / Play URL, a numeric iOS id, or an Android package name. */
export function parseAppInput(input, storeHint) {
  const s = String(input || '').trim();
  if (!s) throw fail('Enter an app URL, App Store ID, or Play package name');
  let m = s.match(/apps\.apple\.com\/.*?\/id(\d+)/) || s.match(/itunes\.apple\.com\/.*?\/id(\d+)/);
  if (m) return { store: 'ios', id: m[1] };
  m = s.match(/play\.google\.com\/store\/apps\/details\?(?:.*&)?id=([\w.]+)/);
  if (m) return { store: 'android', id: m[1] };
  if (/^(id)?\d{6,}$/.test(s)) return { store: 'ios', id: s.replace(/^id/, '') };
  if (/^[a-zA-Z][\w]*(\.[\w]+)+$/.test(s)) return { store: 'android', id: s };
  if (storeHint) return { store: storeHint, id: s };
  throw fail(`Couldn't tell which store "${s}" belongs to. Paste the store URL instead.`);
}

// ---- apps / platforms / countries ---------------------------------------------

/**
 * Create an app from one or more store links (e.g. its App Store and Play
 * listings) and the countries to track it in.
 */
export async function createApp({ inputs, countries = ['us'], name }) {
  const list = (Array.isArray(inputs) ? inputs : String(inputs || '').split(/[\s,]+/)).map((s) => s.trim()).filter(Boolean);
  if (!list.length) throw fail('Paste at least one App Store or Google Play link');
  const parsed = list.map((i) => parseAppInput(i));
  const stores = parsed.map((p) => p.store);
  if (new Set(stores).size !== stores.length) throw fail('Add one link per store: one App Store and/or one Google Play listing');
  const markets = normCountries(countries);
  if (!markets.length) markets.push('us');

  // Look everything up before writing, so a bad link doesn't leave a half-made app.
  const infos = [];
  for (const p of parsed) infos.push({ store: p.store, ...(await storeApi(p.store).lookup(p.id, markets[0])) });

  const appId = q.insertApp(name?.trim() || infos[0].name, infos[0].icon);
  for (const c of markets) q.insertMarket(appId, c);
  for (const info of infos) {
    const listingId = q.insertListing(appId, info);
    q.insertSnapshot({ listingId, country: markets[0] }, info.snapshot);
  }
  // Remaining countries + reviews in the background-ish (awaited, but errors don't fail the create).
  await syncListingsMeta(appId, { skipFirst: true }).catch((e) => log('snapshot', e.message));
  for (const l of q.listings(appId)) {
    for (const c of markets) await refreshReviews(l.id, c).catch((e) => log('reviews', e.message));
  }
  google.sync({ onlyAppId: appId }).catch((e) => log('google', e.message)); // in the background; no-op unless connected
  return appDetail(appId);
}

/** Add the app's listing on another platform. */
export async function addListing(appId, input) {
  const app = q.getApp(appId);
  if (!app) throw fail('App not found', 404);
  const p = parseAppInput(input);
  if (q.listingFor(appId, p.store)) throw fail(`${app.name} already has a ${STORE_NAMES[p.store]} listing. Remove it first to replace it.`);
  const markets = q.markets(appId);
  const info = await storeApi(p.store).lookup(p.id, markets[0] || 'us');
  const listingId = q.insertListing(appId, { store: p.store, ...info });
  for (const c of markets) {
    await snapshotListing(listingId, c).catch((e) => log('snapshot', e.message));
    await refreshReviews(listingId, c).catch((e) => log('reviews', e.message));
  }
  for (const k of q.keywordsByApp(appId)) await checkKeyword(k.id, { listingIds: [listingId] }).catch((e) => log('rank', e.message));
  google.sync({ onlyAppId: appId }).catch((e) => log('google', e.message));
  return appDetail(appId);
}

export function removeListing(appId, store) {
  const l = q.listingFor(appId, store);
  if (!l) throw fail('No such listing', 404);
  if (q.listings(appId).length === 1) throw fail('An app needs at least one platform. Delete the app instead.');
  q.deleteListing(l.id);
  return appDetail(appId);
}

/** Start tracking the app in another country; optionally copy keywords from an existing one. */
export async function addMarket(appId, country, { copyKeywordsFrom } = {}) {
  const app = q.getApp(appId);
  if (!app) throw fail('App not found', 404);
  const c = normCountry(country);
  if (q.markets(appId).includes(c)) throw fail(`Already tracking ${c.toUpperCase()}`);
  q.insertMarket(appId, c);
  for (const l of q.listings(appId)) {
    await snapshotListing(l.id, c).catch((e) => log('snapshot', e.message));
    await refreshReviews(l.id, c).catch((e) => log('reviews', e.message));
  }
  for (const comp of q.competitors(appId)) await snapshotCompetitor(comp.id, c).catch((e) => log('snapshot', e.message));
  if (copyKeywordsFrom) {
    const terms = q.keywordsByApp(appId).filter((k) => k.country === normCountry(copyKeywordsFrom)).map((k) => k.term);
    await addKeywords(appId, terms, [c]);
  }
  return appDetail(appId);
}

export function removeMarket(appId, country) {
  const markets = q.markets(appId);
  const c = normCountry(country);
  if (!markets.includes(c)) throw fail('Not tracking that country', 404);
  if (markets.length === 1) throw fail('An app needs at least one country. Delete the app instead.');
  q.deleteMarket(appId, c);
  return appDetail(appId);
}

// ---- competitors ------------------------------------------------------------------

export async function addCompetitor(appId, { input, store }) {
  const app = q.getApp(appId);
  if (!app) throw fail('App not found', 404);
  const p = parseAppInput(input, store);
  if (!q.listingFor(appId, p.store)) throw fail(`${app.name} has no ${STORE_NAMES[p.store]} listing, so a ${STORE_NAMES[p.store]} competitor can't be compared. Add that platform first.`);
  if (q.listingFor(appId, p.store).store_id === p.id) throw fail("That's your own app");
  const existing = q.findCompetitor(appId, p.store, p.id);
  if (existing) return existing;
  const markets = q.markets(appId);
  const info = await storeApi(p.store).lookup(p.id, markets[0] || 'us');
  const id = q.insertCompetitor(appId, { store: p.store, ...info });
  q.insertSnapshot({ competitorId: id, country: markets[0] }, info.snapshot);
  for (const c of markets.slice(1)) await snapshotCompetitor(id, c).catch((e) => log('snapshot', e.message));
  return q.getCompetitor(id);
}

// ---- snapshots + reviews -------------------------------------------------------

export async function snapshotListing(listingId, country) {
  const l = q.getListing(listingId);
  const info = await storeApi(l.store).lookup(l.store_id, country);
  q.updateListing(listingId, info);
  q.insertSnapshot({ listingId, country }, info.snapshot);
  return info.snapshot;
}

export async function snapshotCompetitor(competitorId, country) {
  const c = q.getCompetitor(competitorId);
  const info = await storeApi(c.store).lookup(c.store_id, country);
  q.updateCompetitor(competitorId, info);
  q.insertSnapshot({ competitorId, country }, info.snapshot);
  return info.snapshot;
}

async function syncListingsMeta(appId, { skipFirst = false } = {}) {
  const markets = q.markets(appId);
  for (const l of q.listings(appId)) {
    for (const [i, c] of markets.entries()) {
      if (skipFirst && i === 0) continue;
      await snapshotListing(l.id, c);
    }
  }
}

export async function refreshReviews(listingId, country) {
  const l = q.getListing(listingId);
  const list = await storeApi(l.store).reviews(l.store_id, country);
  let added = 0;
  for (const r of list) {
    if (!r.review_id) continue;
    added += Number(q.insertReview(listingId, country, r).changes);
  }
  return { fetched: list.length, added };
}

// ---- keyword metrics --------------------------------------------------------------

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

const avg = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const logRatings = (n) => Math.log10((n || 0) + 1);

/**
 * Difficulty (0-100): how hard it is for *your* app to break into the top 10.
 * Each top-10 app (other than yours) is compared with your listing in that
 * country: rating volume on a log scale (same count ≈ 50, 10× more ≈ 75,
 * 100× more = 100, 10× fewer ≈ 25), plus a smaller star-rating term. Fewer than
 * 10 results means a thin market and scales the score down.
 *
 * Without your own rating count (no snapshot yet) it falls back to absolute
 * market strength: ~100k ratings ≈ maxed out. A heuristic, not store data.
 */
export function difficultyScore(top, own) {
  if (!top.length) return 0;
  const fill = Math.min(1, top.length / 10); // fewer than 10 results = thin market
  if (own?.ratingCount == null) {
    const vol = top.map((a) => Math.min(1, logRatings(a.ratingCount) / 5));
    const qual = top.map((a) => (a.rating ? a.rating / 5 : 0.6));
    return Math.round((avg(vol) * 75 + avg(qual) * 25) * fill);
  }
  const mine = logRatings(own.ratingCount);
  const vol = top.map((a) => clamp01(0.5 + (logRatings(a.ratingCount) - mine) / 4));
  const ownRating = own.rating ?? 4;
  const qual = top.map((a) => clamp01(0.5 + ((a.rating ?? 4) - ownRating) / 2));
  return Math.round((avg(vol) * 80 + avg(qual) * 20) * fill);
}

/** Check a keyword's rank on each of the app's listings (or just `listingIds`). */
export async function checkKeyword(keywordId, { listingIds } = {}) {
  const kw = q.getKeyword(keywordId);
  if (!kw) throw fail('Keyword not found', 404);
  const out = {};
  const errors = [];
  for (const l of q.listings(kw.app_id)) {
    if (listingIds && !listingIds.includes(l.id)) continue;
    let results;
    try {
      results = await storeApi(l.store).search(kw.term, kw.country);
    } catch (e) {
      errors.push(`${STORE_NAMES[l.store]}: ${e.message}`);
      continue;
    }
    const rankOf = (storeId) => {
      const i = results.findIndex((r) => r.id === storeId);
      return i === -1 ? null : i + 1;
    };
    const top = results.slice(0, 10);
    if (l.store === 'android') {
      for (const a of top) Object.assign(a, await playRatingCount(a.id, kw.country));
    }
    const competitor_ranks = {};
    for (const c of q.competitors(kw.app_id, l.store)) competitor_ranks[c.id] = rankOf(c.store_id);
    const snap = q.latestListingSnapshot(l.id, kw.country);
    const own = snap?.rating_count != null ? { ratingCount: snap.rating_count, rating: snap.rating } : null;
    const rivals = results.filter((r) => r.id !== l.store_id).slice(0, 10);
    if (l.store === 'android') {
      for (const a of rivals) if (a.ratingCount == null) Object.assign(a, await playRatingCount(a.id, kw.country));
    }
    const row = {
      rank: rankOf(l.store_id),
      checked_depth: results.length,
      difficulty: difficultyScore(rivals, own),
      top_apps: top.map(({ id, name, developer, icon, rating, ratingCount }) => ({ id, name, developer, icon, rating, ratingCount })),
      competitor_ranks,
    };
    q.insertRanking(keywordId, l.id, row);
    out[l.store] = row;
  }
  if (errors.length) throw fail(`Rank check for "${kw.term}" (${kw.country.toUpperCase()}) failed on ${errors.join('; ')}`);
  return out;
}

/**
 * Popularity (0-100) heuristic from store autocomplete: the fewer letters you
 * need to type before the store suggests this exact term, the more people
 * search it. Costs up to ~len(term) requests, so it's run on demand / weekly.
 */
export async function estimatePopularity(keywordId, store) {
  const kw = q.getKeyword(keywordId);
  if (!kw) throw fail('Keyword not found', 404);
  const api = storeApi(store);
  const term = kw.term;
  let score = 0;
  for (let i = Math.min(2, term.length); i <= term.length; i++) {
    const prefix = term.slice(0, i);
    if (prefix.endsWith(' ')) continue;
    const sugg = (await api.suggest(prefix, kw.country).catch(() => [])).map((s) => normTerm(s));
    const pos = sugg.indexOf(term);
    if (pos !== -1) {
      const typedFraction = (i - 1) / Math.max(1, term.length - 1); // 0 = after 1-2 chars, 1 = full term
      score = Math.round(Math.max(8, 100 - typedFraction * 80 - pos * 3));
      break;
    }
  }
  if (!score) score = 5; // not suggested even when fully typed → very low search volume
  q.setPopularity(keywordId, store, score);
  return score;
}

/** Track terms in one or more countries (default: all of the app's countries). */
export async function addKeywords(appId, terms, countries, { check = true } = {}) {
  const markets = q.markets(appId);
  const targets = countries?.length ? normCountries(countries) : markets;
  for (const c of targets) if (!markets.includes(c)) throw fail(`${c.toUpperCase()} isn't one of this app's countries. Add the country first.`);
  const list = (Array.isArray(terms) ? terms : String(terms || '').split(/[\n,]/)).map(normTerm).filter(Boolean);
  const added = [];
  for (const c of targets) {
    for (const t of list) {
      const r = q.insertKeyword(appId, c, t);
      if (r.changes) added.push(Number(r.lastInsertRowid));
    }
  }
  if (check) {
    for (const id of added) await checkKeyword(id).catch((e) => log('rank check failed', e.message));
  }
  return added;
}

// Words that can't start or end a keyword phrase.
const STOP = new Set(`a an and or but nor the of to in on at by for with from into over as is are be been being it its this that these
those your you my our we us they them their he she his her i me so if than then also just more most very can will all any each every
no not do does get got has have here there what when where which who how why up out about whether even while both too only
youre youll yours theyre dont its`.split(/\s+/));
// Too generic to stand alone or lead a phrase ("free couple games"), fine at the end ("zombie games").
const GENERIC = new Set('app apps game games free best new top pro'.split(' '));

/** Candidate keyword phrases (1-3 words) in store text, with how often each appears. Phrases don't cross punctuation. */
export function phrasesIn(text, maxWords = 3) {
  const counts = new Map();
  const segments = String(text || '').toLowerCase().replace(/['’]/g, '').split(/[.,:;!?|()[\]{}"“”/\n•·–—]+|\s-\s/);
  for (const seg of segments) {
    const words = seg.replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
    for (let n = 1; n <= maxWords; n++) {
      for (let i = 0; i + n <= words.length; i++) {
        const g = words.slice(i, i + n);
        if (STOP.has(g[0]) || STOP.has(g[n - 1]) || GENERIC.has(g[0])) continue;
        if (n === 1 && (g[0].length < 3 || /^\p{N}+$/u.test(g[0]))) continue;
        if (new Set(g).size < n) continue; // "teardown teardown"
        const term = g.join(' ');
        counts.set(term, (counts.get(term) || 0) + 1);
      }
    }
  }
  return counts;
}

/**
 * Non-AI keyword ideas for one platform + country, from your own title, subtitle and description, store
 * autocomplete (seeded with tracked keywords and your own phrases) and competitor titles/subtitles.
 * A few long-tail autocomplete phrases that match your listing's words come back flagged `niche`.
 * Costs up to ~24 autocomplete requests.
 */
export async function keywordIdeas(appId, store, country) {
  const api = storeApi(store);
  const tracked = new Set(q.keywordsByApp(appId).filter((k) => k.country === country).map((k) => k.term));
  const listing = q.listingFor(appId, store);
  const snap = listing ? q.latestListingSnapshot(listing.id, country) : null;
  const ideas = new Map();
  const bump = (term, source, weight = 1) => {
    term = normTerm(term);
    if (!term || tracked.has(term) || term.length < 3) return;
    const cur = ideas.get(term) || { term, score: 0, sources: new Set() };
    cur.score += weight;
    cur.sources.add(source);
    ideas.set(term, cur);
  };

  // Your own listing. Description phrases only count when repeated: that's what the app is about.
  // Single words make weak search terms, so they score low and sink below phrases.
  const multi = (t) => t.includes(' ');
  const title = snap?.title || listing?.name || '';
  const head = [...phrasesIn([title, snap?.subtitle].filter(Boolean).join('\n')).keys()];
  const desc = [...phrasesIn(snap?.description)]
    .filter(([t, n]) => multi(t) && n >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([t]) => t);
  for (const t of head) bump(t, 'your title/subtitle', multi(t) ? 3 : 1);
  for (const t of desc) bump(t, 'your description', 2);

  // Autocomplete: tracked keywords first, then your own phrases, then one level deeper for long-tail.
  const seeds = [...new Set([
    ...[...tracked].slice(0, 10),
    ...head.filter(multi),
    ...head.filter((t) => !multi(t) && t.length >= 4),
    ...desc,
  ])].slice(0, 20);
  const fromAutocomplete = new Set();
  const complete = async (seed) => {
    for (const s of await api.suggest(seed, country).catch(() => [])) {
      const t = normTerm(s);
      // "brand: tagline" / "brand - tagline" is another app's name, not a search.
      if (/[^\p{L}\p{N}\s'’&-]|\s[-–]\s/u.test(t) || new Set(t.split(' ')).size < t.split(' ').length) continue;
      bump(t, 'autocomplete', 2);
      fromAutocomplete.add(t);
    }
  };
  for (const seed of seeds) await complete(seed);
  const deeper = [...fromAutocomplete]
    .filter((t) => t.split(' ').length === 2 && !seeds.includes(t) && !tracked.has(t))
    .sort((a, b) => (ideas.get(b)?.score || 0) - (ideas.get(a)?.score || 0))
    .slice(0, 4);
  for (const seed of deeper) await complete(seed);

  const titles = q.competitors(appId, store, country).flatMap((c) => [c.title || c.name, c.subtitle]).filter(Boolean);
  for (const [t, n] of phrasesIn(titles.join('\n'))) bump(t, 'competitors', n);

  // Niche: 3+ word searches people actually type that share words with your listing. Less traffic, easier to rank.
  // A match needs 2+ of your words, or nothing but your words: "life is strange" isn't a niche for a "couple life" app.
  const content = (t) => [...new Set(t.split(' ').filter((w) => !STOP.has(w) && !GENERIC.has(w) && !/^\p{N}+$/u.test(w)))];
  const vocab = new Set([...head, ...desc, ...tracked].flatMap(content));
  const relevance = (t) => content(t).filter((w) => vocab.has(w)).length;
  const ownName = normTerm(title.replace(/[^\p{L}\p{N}\s]/gu, ' '));
  const niche = [...fromAutocomplete]
    .filter((t) => ideas.has(t) && t.split(' ').length >= 3 && t !== ownName)
    .filter((t) => relevance(t) >= 2 || (relevance(t) >= 1 && relevance(t) === content(t).length))
    .sort((a, b) => relevance(b) - relevance(a) || ideas.get(b).score - ideas.get(a).score)
    .filter((t, i, all) => all.slice(0, i).filter((u) => u.split(' ')[0] === t.split(' ')[0]).length < 2) // variety
    .slice(0, 6);
  for (const t of niche) ideas.get(t).niche = true;

  const out = (i) => ({ ...i, sources: [...i.sources] });
  const rest = [...ideas.values()].filter((i) => !i.niche).sort((a, b) => b.score - a.score).slice(0, 60);
  return [...rest, ...niche.map((t) => ideas.get(t))].map(out);
}

// ---- overview -------------------------------------------------------------------

// ---- keyword opportunities -------------------------------------------------------

/**
 * Rank tracked keywords by how much a metadata change could gain:
 * popularity × (1 − difficulty), weighted by headroom (an unranked or #40
 * keyword has more to gain than a #2 one). Popularity defaults to 40 when it
 * hasn't been estimated yet.
 *   status: "win"  ranks 1-3, keep it in the metadata
 *           "push" ranks 4-10, close to the top
 *           "gap"  ranks 11+ or not found: the biggest upside
 */
export function keywordOpportunities(appId, store, country) {
  const listing = q.listingFor(appId, store);
  if (!listing) return [];
  return q.keywords(appId, country, listing.id, store)
    .map((k) => {
      const pop = k.popularity ?? 40;
      const diff = k.difficulty ?? 50;
      const status = k.rank && k.rank <= 3 ? 'win' : k.rank && k.rank <= 10 ? 'push' : 'gap';
      const headroom = { win: 0.35, push: 0.7, gap: 1 }[status];
      return {
        term: k.term, rank: k.rank, pop: k.popularity, diff: k.difficulty, status,
        score: Math.round(pop * (1 - diff / 130) * headroom),
      };
    })
    .sort((a, b) => b.score - a.score);
}

/** One row per app × platform × country with rank counts and 7-day movement. */
export function overview() {
  const rows = [];
  for (const a of q.apps()) {
    const markets = q.markets(a.id);
    for (const l of q.listings(a.id)) {
      const recent = recentNumbers(l);
      for (const c of markets) {
        const kws = q.keywords(a.id, c, l.id, l.store);
        const snap = q.latestListingSnapshot(l.id, c);
        const moved = (k) => (k.rank_7d_at ? (k.rank_7d ?? 999) - (k.rank ?? 999) : 0);
        rows.push({
          app_id: a.id, app_name: a.name, icon: a.icon, store: l.store, country: c,
          rating: snap?.rating ?? null, rating_count: snap?.rating_count ?? null, last_fetched: snap?.fetched_at ?? null,
          keywords: kws.length,
          top10: kws.filter((k) => k.rank && k.rank <= 10).length,
          top50: kws.filter((k) => k.rank && k.rank <= 50).length,
          up: kws.filter((k) => moved(k) > 0).length,
          down: kws.filter((k) => moved(k) < 0).length,
          ...recent?.(c),
          movers: kws.filter((k) => moved(k)).map((k) => ({ term: k.term, rank: k.rank, rank_7d: k.rank_7d, delta: moved(k) })),
        });
      }
    }
  }
  return rows;
}

// ---- refresh ------------------------------------------------------------------

let running = null;
export const refreshStatus = () => ({
  running: !!running,
  progress: running?.progress || null,
  last_refresh: q.getMeta('last_refresh') || null,
  last_error: q.getMeta('last_refresh_error') || null,
});

const staleDays = (iso, days) => !iso || Date.now() - Date.parse(iso.replace(' ', 'T') + 'Z') > days * 86400e3;

export function refreshAll({ onlyAppId } = {}) {
  if (running) return running.promise;
  const state = { progress: 'starting' };
  state.promise = (async () => {
    const errors = [];
    const apps = q.apps().filter((a) => !onlyAppId || a.id === Number(onlyAppId));
    if (google.status().connected) { // quick, so it goes before the slow store checks
      state.progress = 'Firebase and AdMob numbers';
      errors.push(...await google.sync({ onlyAppId }).catch((e) => [e.message]));
    }
    for (const app of apps) {
      const markets = q.markets(app.id);
      const listings = q.listings(app.id);
      const step = async (what, fn) => {
        state.progress = `${app.name}: ${what}`;
        try { await fn(); } catch (e) { errors.push(`${app.name} ${what}: ${e.message}`); log(app.name, what, e.message); }
      };
      for (const l of listings) {
        for (const c of markets) await step(`${STORE_NAMES[l.store]} ${c.toUpperCase()} metadata`, () => snapshotListing(l.id, c));
      }
      for (const comp of q.competitors(app.id)) {
        for (const c of markets) await step(`competitor ${comp.name} ${c.toUpperCase()}`, () => snapshotCompetitor(comp.id, c));
      }
      for (const k of q.keywordsByApp(app.id)) await step(`"${k.term}" ${k.country.toUpperCase()}`, () => checkKeyword(k.id));
      // Popularity changes slowly: recompute weekly.
      for (const k of q.keywordsByApp(app.id)) {
        for (const l of listings) {
          if (staleDays(q.getPopularity(k.id, l.store)?.updated_at, 7)) {
            await step(`popularity "${k.term}" ${k.country.toUpperCase()}`, () => estimatePopularity(k.id, l.store));
          }
        }
      }
      for (const l of listings) {
        for (const c of markets) await step(`${STORE_NAMES[l.store]} ${c.toUpperCase()} reviews`, () => refreshReviews(l.id, c));
      }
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
