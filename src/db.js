// SQLite storage using Node's built-in node:sqlite (Node >= 22.13), so there is
// nothing native to compile. Everything lives in one file under data/.
//
// Model:
//   app            one of your products ("Habit Tracker")
//   ├─ listings    its store listings: one per platform (ios / android)
//   ├─ markets     countries you track it in (us, gb, de, …)
//   ├─ keywords    search terms, each belonging to one country; checked on every listing
//   └─ competitors other apps, per platform; tracked in all of the app's countries
//
// Optional (only if you connect Google): google_links ties a listing to its
// Firebase / AdMob app, daily_metrics holds its numbers per country and day.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dbPath = process.env.ASO_DB_PATH || path.join(root, 'data', 'aso-tracker.db');
export const dataDir = path.dirname(path.resolve(dbPath));
fs.mkdirSync(dataDir, { recursive: true });

export const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS apps (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  icon       TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS listings (
  id         INTEGER PRIMARY KEY,
  app_id     INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  store      TEXT NOT NULL CHECK (store IN ('ios','android')),
  store_id   TEXT NOT NULL,           -- iOS numeric id / Android package name
  name       TEXT,
  developer  TEXT,
  icon       TEXT,
  url        TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (app_id, store)
);

CREATE TABLE IF NOT EXISTS markets (
  app_id     INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  country    TEXT NOT NULL,
  position   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (app_id, country)
);

CREATE TABLE IF NOT EXISTS competitors (
  id         INTEGER PRIMARY KEY,
  app_id     INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  store      TEXT NOT NULL CHECK (store IN ('ios','android')),
  store_id   TEXT NOT NULL,
  name       TEXT,
  developer  TEXT,
  icon       TEXT,
  url        TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (app_id, store, store_id)
);

-- Listing / competitor metadata, per country (ratings differ per App Store country).
CREATE TABLE IF NOT EXISTS snapshots (
  id            INTEGER PRIMARY KEY,
  listing_id    INTEGER REFERENCES listings(id) ON DELETE CASCADE,
  competitor_id INTEGER REFERENCES competitors(id) ON DELETE CASCADE,
  country       TEXT NOT NULL,
  fetched_at    TEXT NOT NULL DEFAULT (datetime('now')),
  title         TEXT,
  subtitle      TEXT,
  description   TEXT,
  version       TEXT,
  rating        REAL,
  rating_count  INTEGER,
  installs      TEXT,
  price         REAL,
  genre         TEXT,
  release_notes TEXT,
  store_updated TEXT,
  screenshots   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_snap_listing ON snapshots(listing_id, country, fetched_at);
CREATE INDEX IF NOT EXISTS idx_snap_comp ON snapshots(competitor_id, country, fetched_at);

CREATE TABLE IF NOT EXISTS keywords (
  id         INTEGER PRIMARY KEY,
  app_id     INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  country    TEXT NOT NULL,
  term       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (app_id, country, term)
);

-- Popularity differs per store (and country, which the keyword already carries).
CREATE TABLE IF NOT EXISTS keyword_popularity (
  keyword_id INTEGER NOT NULL REFERENCES keywords(id) ON DELETE CASCADE,
  store      TEXT NOT NULL,
  popularity INTEGER,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (keyword_id, store)
);

CREATE TABLE IF NOT EXISTS rankings (
  id               INTEGER PRIMARY KEY,
  keyword_id       INTEGER NOT NULL REFERENCES keywords(id) ON DELETE CASCADE,
  listing_id       INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  checked_at       TEXT NOT NULL DEFAULT (datetime('now')),
  rank             INTEGER,   -- NULL = not found in the results checked
  checked_depth    INTEGER,   -- how many results were scanned
  difficulty       INTEGER,   -- 0-100 heuristic: top 10 strength relative to this listing
  top_apps         TEXT,      -- JSON: top 10 results
  competitor_ranks TEXT       -- JSON: {competitorId: rank|null}
);
CREATE INDEX IF NOT EXISTS idx_rank_kw ON rankings(keyword_id, listing_id, checked_at);

CREATE TABLE IF NOT EXISTS reviews (
  id          INTEGER PRIMARY KEY,
  listing_id  INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  country     TEXT NOT NULL,
  review_id   TEXT NOT NULL,
  author      TEXT,
  rating      INTEGER,
  title       TEXT,
  body        TEXT,
  version     TEXT,
  reviewed_at TEXT,
  UNIQUE (listing_id, review_id)
);
CREATE INDEX IF NOT EXISTS idx_reviews ON reviews(listing_id, country, reviewed_at);

CREATE TABLE IF NOT EXISTS ai_runs (
  id         INTEGER PRIMARY KEY,
  app_id     INTEGER REFERENCES apps(id) ON DELETE CASCADE,
  store      TEXT,
  country    TEXT,
  kind       TEXT NOT NULL,
  input      TEXT,
  output     TEXT,
  provider   TEXT,
  input_hash TEXT,          -- reuse an answer when the exact same input is asked again
  input_tokens  INTEGER,
  output_tokens INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT
);

-- Which Firebase (Analytics data stream) / AdMob app a listing is.
CREATE TABLE IF NOT EXISTS google_links (
  listing_id  INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  source      TEXT NOT NULL CHECK (source IN ('firebase','admob')),
  external_id TEXT NOT NULL,   -- '' = you chose "Not used" for this platform
  matched_by  TEXT NOT NULL,   -- store_id / bundle_id / manual
  synced_to   TEXT,            -- last day fetched (YYYY-MM-DD)
  PRIMARY KEY (listing_id, source)
);

-- One row per listing × country × day. A source you don't use leaves its columns NULL.
CREATE TABLE IF NOT EXISTS daily_metrics (
  listing_id       INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  date             TEXT NOT NULL,
  country          TEXT NOT NULL,
  new_users        INTEGER,   -- Firebase
  active_users     INTEGER,
  sessions         INTEGER,
  engagement_secs  REAL,
  revenue          REAL,      -- AdMob, in the AdMob account's currency
  impressions      INTEGER,
  ad_requests      INTEGER,
  matched_requests INTEGER,
  PRIMARY KEY (listing_id, date, country)
) WITHOUT ROWID;
`);

// Additive migrations for databases created by earlier versions.
function addColumns(table, cols) {
  const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
  for (const [name, type] of Object.entries(cols)) if (!have.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
}
addColumns('listings', { bundle_id: 'TEXT' }); // iOS only; Firebase knows iOS apps by bundle ID
addColumns('ai_runs', { input_hash: 'TEXT', input_tokens: 'INTEGER', output_tokens: 'INTEGER' });
db.exec('CREATE INDEX IF NOT EXISTS idx_ai_hash ON ai_runs(app_id, input_hash, created_at)');

const stmt = (sql) => db.prepare(sql);
/** All or nothing, with other processes (dashboard, CLI, MCP server) kept out until it's done. */
function transaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { fn(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// daily_metrics columns by source; the first one tells whether the source has data.
export const METRICS = {
  firebase: ['new_users', 'active_users', 'sessions', 'engagement_secs'],
  admob: ['revenue', 'impressions', 'ad_requests', 'matched_requests'],
};
const SUMS = Object.values(METRICS).flat().map((c) => `SUM(${c}) AS ${c}`).join(', ');

export const q = {
  // ---- apps -----------------------------------------------------------------
  apps: () => stmt('SELECT * FROM apps ORDER BY created_at, id').all(),
  getApp: (id) => stmt('SELECT * FROM apps WHERE id = ?').get(id),
  insertApp: (name, icon) => Number(stmt('INSERT INTO apps (name, icon) VALUES (?, ?)').run(name, icon ?? null).lastInsertRowid),
  updateApp: (id, { name, icon }) => stmt('UPDATE apps SET name = COALESCE(?, name), icon = COALESCE(?, icon) WHERE id = ?').run(name ?? null, icon ?? null, id),
  deleteApp: (id) => stmt('DELETE FROM apps WHERE id = ?').run(id),

  // ---- listings (platforms) -------------------------------------------------
  listings: (appId) => stmt("SELECT * FROM listings WHERE app_id = ? ORDER BY CASE store WHEN 'ios' THEN 0 ELSE 1 END").all(appId),
  getListing: (id) => stmt('SELECT * FROM listings WHERE id = ?').get(id),
  listingFor: (appId, store) => stmt('SELECT * FROM listings WHERE app_id = ? AND store = ?').get(appId, store),
  insertListing: (appId, l) => Number(stmt(`
    INSERT INTO listings (app_id, store, store_id, name, developer, icon, url) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(appId, l.store, l.store_id, l.name ?? null, l.developer ?? null, l.icon ?? null, l.url ?? null).lastInsertRowid),
  updateListing: (id, l) => stmt('UPDATE listings SET name = ?, developer = ?, icon = ?, url = ? WHERE id = ?').run(l.name ?? null, l.developer ?? null, l.icon ?? null, l.url ?? null, id),
  deleteListing: (id) => stmt('DELETE FROM listings WHERE id = ?').run(id),

  // ---- markets (countries) ---------------------------------------------------
  markets: (appId) => stmt('SELECT country FROM markets WHERE app_id = ? ORDER BY position, country').all(appId).map((r) => r.country),
  insertMarket: (appId, country) => stmt(`
    INSERT OR IGNORE INTO markets (app_id, country, position)
    VALUES (?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM markets WHERE app_id = ?))`).run(appId, country, appId),
  deleteMarket: (appId, country) => {
    stmt('DELETE FROM keywords WHERE app_id = ? AND country = ?').run(appId, country);
    stmt('DELETE FROM markets WHERE app_id = ? AND country = ?').run(appId, country);
  },

  // ---- competitors -----------------------------------------------------------
  /** Competitors (optionally of one store) with their latest snapshot in `country`. */
  competitors: (appId, store = null, country = '') => stmt(`
    SELECT c.*, s.title, s.subtitle, s.rating, s.rating_count, s.version, s.installs, s.fetched_at AS last_fetched
    FROM competitors c
    LEFT JOIN snapshots s ON s.id = (SELECT id FROM snapshots WHERE competitor_id = c.id AND country = $country ORDER BY fetched_at DESC, id DESC LIMIT 1)
    WHERE c.app_id = $app AND ($store IS NULL OR c.store = $store)
    ORDER BY c.created_at, c.id`).all({ app: appId, store: store ?? null, country: country ?? '' }),
  getCompetitor: (id) => stmt('SELECT * FROM competitors WHERE id = ?').get(id),
  findCompetitor: (appId, store, storeId) => stmt('SELECT * FROM competitors WHERE app_id = ? AND store = ? AND store_id = ?').get(appId, store, storeId),
  insertCompetitor: (appId, c) => Number(stmt(`
    INSERT INTO competitors (app_id, store, store_id, name, developer, icon, url) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(appId, c.store, c.store_id, c.name ?? null, c.developer ?? null, c.icon ?? null, c.url ?? null).lastInsertRowid),
  updateCompetitor: (id, c) => stmt('UPDATE competitors SET name = ?, developer = ?, icon = ?, url = ? WHERE id = ?').run(c.name ?? null, c.developer ?? null, c.icon ?? null, c.url ?? null, id),
  deleteCompetitor: (id) => stmt('DELETE FROM competitors WHERE id = ?').run(id),

  // ---- snapshots -------------------------------------------------------------
  insertSnapshot: ({ listingId = null, competitorId = null, country }, s) => stmt(`
    INSERT INTO snapshots (listing_id, competitor_id, country, title, subtitle, description, version, rating, rating_count, installs, price, genre, release_notes, store_updated, screenshots)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(listingId, competitorId, country, s.title ?? null, s.subtitle ?? null, s.description ?? null,
    s.version ?? null, s.rating ?? null, s.rating_count ?? null, s.installs ?? null, s.price ?? null, s.genre ?? null, s.release_notes ?? null,
    s.store_updated ?? null, s.screenshots ?? null),
  latestListingSnapshot: (listingId, country) => stmt(`
    SELECT * FROM snapshots WHERE listing_id = ? AND country = ? ORDER BY fetched_at DESC, id DESC LIMIT 1`).get(listingId, country),
  listingSnapshots: (listingId, country, limit = 400) => stmt(`
    SELECT * FROM snapshots WHERE listing_id = ? AND country = ? ORDER BY fetched_at DESC, id DESC LIMIT ?`).all(listingId, country, limit),
  competitorSnapshots: (competitorId, country, limit = 400) => stmt(`
    SELECT * FROM snapshots WHERE competitor_id = ? AND country = ? ORDER BY fetched_at DESC, id DESC LIMIT ?`).all(competitorId, country, limit),

  // ---- keywords --------------------------------------------------------------
  /** Keywords for one country, with the latest / previous / 7-day-old rank on one listing. */
  keywords: (appId, country, listingId, store) => stmt(`
    WITH r AS (
      SELECT r.*, ROW_NUMBER() OVER (PARTITION BY keyword_id ORDER BY checked_at DESC, id DESC) AS rn
      FROM rankings r WHERE listing_id = $listing
    ), wk AS (
      SELECT keyword_id, rank, checked_at, ROW_NUMBER() OVER (PARTITION BY keyword_id ORDER BY checked_at DESC, id DESC) AS rn
      FROM rankings WHERE listing_id = $listing AND checked_at <= datetime('now', '-7 days')
    )
    SELECT k.id, k.term, k.country, k.created_at,
      cur.rank, cur.checked_depth, cur.difficulty, cur.checked_at, cur.competitor_ranks,
      prev.rank AS prev_rank, prev.checked_at AS prev_at,
      wk.rank AS rank_7d, wk.checked_at AS rank_7d_at,
      kp.popularity, kp.updated_at AS popularity_at
    FROM keywords k
    LEFT JOIN r cur  ON cur.keyword_id = k.id AND cur.rn = 1
    LEFT JOIN r prev ON prev.keyword_id = k.id AND prev.rn = 2
    LEFT JOIN wk     ON wk.keyword_id = k.id AND wk.rn = 1
    LEFT JOIN keyword_popularity kp ON kp.keyword_id = k.id AND kp.store = $store
    WHERE k.app_id = $app AND k.country = $country
    ORDER BY k.term`).all({ app: appId, country, listing: listingId ?? -1, store: store ?? '' })
    .map((k) => ({ ...k, competitor_ranks: k.competitor_ranks ? JSON.parse(k.competitor_ranks) : {} })),
  keywordsByApp: (appId) => stmt('SELECT * FROM keywords WHERE app_id = ? ORDER BY country, term').all(appId),
  getKeyword: (id) => stmt('SELECT * FROM keywords WHERE id = ?').get(id),
  findKeyword: (appId, country, term) => stmt('SELECT * FROM keywords WHERE app_id = ? AND country = ? AND term = ?').get(appId, country, term),
  insertKeyword: (appId, country, term) => stmt('INSERT OR IGNORE INTO keywords (app_id, country, term) VALUES (?, ?, ?)').run(appId, country, term),
  deleteKeyword: (id) => stmt('DELETE FROM keywords WHERE id = ?').run(id),
  setPopularity: (keywordId, store, p) => stmt(`
    INSERT INTO keyword_popularity (keyword_id, store, popularity, updated_at) VALUES (?, ?, ?, datetime('now'))
    ON CONFLICT(keyword_id, store) DO UPDATE SET popularity = excluded.popularity, updated_at = excluded.updated_at`).run(keywordId, store, p),
  getPopularity: (keywordId, store) => stmt('SELECT * FROM keyword_popularity WHERE keyword_id = ? AND store = ?').get(keywordId, store),

  // ---- rankings ----------------------------------------------------------------
  insertRanking: (keywordId, listingId, r) => stmt(`
    INSERT INTO rankings (keyword_id, listing_id, rank, checked_depth, difficulty, top_apps, competitor_ranks) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(keywordId, listingId, r.rank, r.checked_depth, r.difficulty, JSON.stringify(r.top_apps), JSON.stringify(r.competitor_ranks || {})),
  rankHistory: (keywordId, listingId, days = 90) => stmt(`
    SELECT checked_at, rank, difficulty FROM rankings
    WHERE keyword_id = ? AND listing_id = ? AND checked_at >= datetime('now', ?) ORDER BY checked_at`).all(keywordId, listingId, `-${days} days`),
  latestRanking: (keywordId, listingId) => stmt(`
    SELECT * FROM rankings WHERE keyword_id = ? AND listing_id = ? ORDER BY checked_at DESC, id DESC LIMIT 1`).get(keywordId, listingId),

  // ---- reviews -------------------------------------------------------------------
  insertReview: (listingId, country, r) => stmt(`
    INSERT OR IGNORE INTO reviews (listing_id, country, review_id, author, rating, title, body, version, reviewed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(listingId, country, r.review_id, r.author ?? null, r.rating ?? null, r.title ?? null, r.body ?? null, r.version ?? null, r.reviewed_at ?? null),
  reviews: (listingId, country = null, limit = 100, maxRating = 5) => stmt(`
    SELECT * FROM reviews WHERE listing_id = $listing AND ($country IS NULL OR country = $country) AND rating <= $max
    ORDER BY reviewed_at DESC LIMIT $limit`).all({ listing: listingId, country, max: maxRating, limit }),
  reviewStats: (listingId, country = null) => stmt(`
    SELECT rating, COUNT(*) AS n FROM reviews WHERE listing_id = $listing AND ($country IS NULL OR country = $country)
    GROUP BY rating ORDER BY rating DESC`).all({ listing: listingId, country }),

  // ---- ai --------------------------------------------------------------------------
  insertAiRun: (appId, { store, country }, kind, input, output, provider, { hash, input: inTok, output: outTok } = {}) => Number(stmt(`
    INSERT INTO ai_runs (app_id, store, country, kind, input, output, provider, input_hash, input_tokens, output_tokens) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(appId, store ?? null, country ?? null, kind, input ?? null, output, provider, hash ?? null, inTok ?? null, outTok ?? null).lastInsertRowid),
  getAiRun: (id) => stmt('SELECT * FROM ai_runs WHERE id = ?').get(id),
  cachedAiRun: (appId, hash, hours) => stmt(`
    SELECT * FROM ai_runs WHERE app_id = ? AND input_hash = ? AND created_at >= datetime('now', ?)
    ORDER BY created_at DESC, id DESC LIMIT 1`).get(appId, hash, `-${hours} hours`),
  aiRuns: (appId, limit = 30) => stmt('SELECT * FROM ai_runs WHERE app_id = ? ORDER BY created_at DESC, id DESC LIMIT ?').all(appId, limit),
  lastAiRun: (appId, kind, store, country) => stmt(`
    SELECT * FROM ai_runs WHERE app_id = ? AND kind = ? AND store = ? AND country = ? ORDER BY created_at DESC, id DESC LIMIT 1`).get(appId, kind, store, country),
  /** Later runs of one kind for the same listing + country, oldest first. */
  aiRunsAfter: (runId, appId, kind, store, country) => stmt(`
    SELECT * FROM ai_runs WHERE id > ? AND app_id = ? AND kind = ? AND store = ? AND country = ? ORDER BY id`).all(runId, appId, kind, store, country),
  aiUsage: (days = 30) => stmt(`
    SELECT COUNT(*) AS runs, COALESCE(SUM(input_tokens), 0) AS input_tokens, COALESCE(SUM(output_tokens), 0) AS output_tokens
    FROM ai_runs WHERE created_at >= datetime('now', ?)`).get(`-${days} days`),

  // ---- google (Firebase + AdMob) ------------------------------------------------------
  setBundleId: (listingId, bundleId) => stmt('UPDATE listings SET bundle_id = ? WHERE id = ?').run(bundleId, listingId),
  googleLinks: (listingId) => stmt('SELECT * FROM google_links WHERE listing_id = ?').all(listingId),
  /** Point a listing at a Firebase / AdMob app ('' = not used). Drops numbers from whatever it pointed at before. */
  setGoogleLink: (listingId, source, externalId, matchedBy) => transaction(() => {
    q.clearMetrics(listingId, source);
    stmt(`INSERT INTO google_links (listing_id, source, external_id, matched_by) VALUES (?, ?, ?, ?)
      ON CONFLICT(listing_id, source) DO UPDATE SET external_id = excluded.external_id, matched_by = excluded.matched_by, synced_to = NULL`).run(listingId, source, externalId, matchedBy);
  }),
  deleteGoogleLink: (listingId, source) => stmt('DELETE FROM google_links WHERE listing_id = ? AND source = ?').run(listingId, source),
  clearMetrics: (listingId, source, from = '', to = '9999') => stmt(`
    UPDATE daily_metrics SET ${METRICS[source].map((c) => `${c} = NULL`).join(', ')}
    WHERE listing_id = ? AND date BETWEEN ? AND ?`).run(listingId, from, to),
  /**
   * Save what was fetched for a link: replaces its numbers from `from` to `to` and marks it synced up to there.
   * rows: [{ date, country, ...columns of that source }]. Saves nothing if the match was changed (here or in another
   * process) since `link` was read, because the numbers are then another app's, or only part of what's needed.
   */
  saveMetrics: ({ listing_id: listingId, source, external_id: app, synced_to: before }, from, to, rows) => transaction(() => {
    const marked = stmt(`UPDATE google_links SET synced_to = ? WHERE listing_id = ? AND source = ? AND external_id = ? AND synced_to IS ?`).run(to, listingId, source, app, before);
    if (!marked.changes) return;
    const cols = METRICS[source];
    const insert = stmt(`INSERT INTO daily_metrics (listing_id, date, country, ${cols.join(', ')}) VALUES (?, ?, ?, ${cols.map(() => '?').join(', ')})
      ON CONFLICT(listing_id, date, country) DO UPDATE SET ${cols.map((c) => `${c} = excluded.${c}`).join(', ')}`);
    q.clearMetrics(listingId, source, from, to);
    for (const r of rows) insert.run(listingId, r.date, r.country, ...cols.map((c) => r[c] ?? 0));
  }),
  // These four add up a list of listings (one platform, or both), and take 'all' for every country together.
  /** Totals per day for a date range. */
  dailyTotals: (listingIds, country, from, to) => stmt(`
    SELECT date, ${SUMS} FROM daily_metrics WHERE listing_id IN (SELECT value FROM json_each(?)) AND ? IN (country, 'all') AND date BETWEEN ? AND ?
    GROUP BY date ORDER BY date`).all(JSON.stringify(listingIds), country, from, to),
  /** Totals per country for a date range. */
  metricTotals: (listingIds, from, to) => stmt(`
    SELECT country, ${SUMS} FROM daily_metrics WHERE listing_id IN (SELECT value FROM json_each(?)) AND date BETWEEN ? AND ?
    GROUP BY country`).all(JSON.stringify(listingIds), from, to),
  /** Every rank check since a day, oldest first. */
  rankChecks: (listingIds, country, since) => stmt(`
    SELECT r.keyword_id, r.listing_id, date(r.checked_at) AS date, r.rank FROM rankings r JOIN keywords k ON k.id = r.keyword_id
    WHERE r.listing_id IN (SELECT value FROM json_each(?)) AND ? IN (k.country, 'all') AND r.checked_at >= ?
    ORDER BY r.checked_at, r.id`).all(JSON.stringify(listingIds), country, since),
  firstRankDay: (listingIds, country) => stmt(`
    SELECT date(MIN(r.checked_at)) AS d FROM rankings r JOIN keywords k ON k.id = r.keyword_id
    WHERE r.listing_id IN (SELECT value FROM json_each(?)) AND ? IN (k.country, 'all')`).get(JSON.stringify(listingIds), country).d,
  /** First day a source has numbers for, in any country (null = none at all). */
  firstMetricDay: (listingId, source) => stmt(`SELECT MIN(date) AS d FROM daily_metrics WHERE listing_id = ? AND ${METRICS[source][0]} IS NOT NULL`).get(listingId).d,

  // ---- meta --------------------------------------------------------------------------
  getMeta: (key) => stmt('SELECT value FROM meta WHERE key = ?').get(key)?.value,
  setMeta: (key, value) => stmt('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value)),
};

/** An app with its listings (each with its latest snapshot per country) and markets. */
export function appDetail(id) {
  const app = q.getApp(id);
  if (!app) return null;
  const markets = q.markets(id);
  const listings = q.listings(id).map((l) => ({
    ...l,
    snapshots: Object.fromEntries(markets.map((c) => [c, q.latestListingSnapshot(l.id, c) || null])),
  }));
  const kwByCountry = Object.fromEntries(markets.map((c) => [c, 0]));
  for (const k of q.keywordsByApp(id)) kwByCountry[k.country] = (kwByCountry[k.country] || 0) + 1;
  return {
    ...app,
    markets,
    listings,
    keywords_by_country: kwByCountry,
    keyword_count: Object.values(kwByCountry).reduce((a, b) => a + b, 0),
    competitor_count: stmt('SELECT COUNT(*) AS n FROM competitors WHERE app_id = ?').get(id).n,
  };
}
