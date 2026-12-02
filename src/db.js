// SQLite storage using Node's built-in node:sqlite (Node >= 22.13), so there is
// nothing native to compile. Everything lives in one file under data/.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dbPath = process.env.ASO_DB_PATH || path.join(root, 'data', 'aso.db');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

export const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS apps (
  id            INTEGER PRIMARY KEY,
  store         TEXT NOT NULL CHECK (store IN ('ios','android')),
  store_id      TEXT NOT NULL,            -- iOS trackId, Android package name
  country       TEXT NOT NULL DEFAULT 'us',
  name          TEXT,
  developer     TEXT,
  icon          TEXT,
  url           TEXT,
  competitor_of INTEGER REFERENCES apps(id) ON DELETE CASCADE,  -- NULL = one of my apps
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (store, store_id, country, competitor_of)
);

CREATE TABLE IF NOT EXISTS app_snapshots (
  id           INTEGER PRIMARY KEY,
  app_id       INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  fetched_at   TEXT NOT NULL DEFAULT (datetime('now')),
  title        TEXT,
  subtitle     TEXT,
  description  TEXT,
  version      TEXT,
  rating       REAL,
  rating_count INTEGER,
  installs     TEXT,
  price        REAL,
  genre        TEXT,
  release_notes TEXT,
  store_updated TEXT,
  screenshots  INTEGER
);
CREATE INDEX IF NOT EXISTS idx_snap_app ON app_snapshots(app_id, fetched_at);

CREATE TABLE IF NOT EXISTS keywords (
  id          INTEGER PRIMARY KEY,
  app_id      INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  term        TEXT NOT NULL,
  popularity  INTEGER,       -- 0-100 heuristic from store autocomplete
  popularity_at TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (app_id, term)
);

CREATE TABLE IF NOT EXISTS rankings (
  id          INTEGER PRIMARY KEY,
  keyword_id  INTEGER NOT NULL REFERENCES keywords(id) ON DELETE CASCADE,
  checked_at  TEXT NOT NULL DEFAULT (datetime('now')),
  rank        INTEGER,       -- NULL = not found in the results checked
  checked_depth INTEGER,     -- how many results were scanned
  difficulty  INTEGER,       -- 0-100 heuristic from the top 10 results
  top_apps    TEXT,          -- JSON: top 10 [{id,name,developer,ratingCount,rating}]
  competitor_ranks TEXT      -- JSON: {competitorAppDbId: rank|null}
);
CREATE INDEX IF NOT EXISTS idx_rank_kw ON rankings(keyword_id, checked_at);

CREATE TABLE IF NOT EXISTS reviews (
  id         INTEGER PRIMARY KEY,
  app_id     INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  review_id  TEXT NOT NULL,
  author     TEXT,
  rating     INTEGER,
  title      TEXT,
  body       TEXT,
  version    TEXT,
  reviewed_at TEXT,
  UNIQUE (app_id, review_id)
);
CREATE INDEX IF NOT EXISTS idx_reviews_app ON reviews(app_id, reviewed_at);

CREATE TABLE IF NOT EXISTS ai_runs (
  id         INTEGER PRIMARY KEY,
  app_id     INTEGER REFERENCES apps(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  input      TEXT,
  output     TEXT,
  provider   TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT
);
`);

const one = (sql) => db.prepare(sql);

export const q = {
  // apps
  listApps: () => one(`
    SELECT a.*, s.title, s.rating, s.rating_count, s.version, s.installs, s.fetched_at AS last_fetched,
           (SELECT COUNT(*) FROM keywords k WHERE k.app_id = a.id) AS keyword_count,
           (SELECT COUNT(*) FROM apps c WHERE c.competitor_of = a.id) AS competitor_count
    FROM apps a
    LEFT JOIN app_snapshots s ON s.id = (SELECT id FROM app_snapshots WHERE app_id = a.id ORDER BY fetched_at DESC, id DESC LIMIT 1)
    WHERE a.competitor_of IS NULL
    ORDER BY a.created_at`).all(),
  getApp: (id) => one('SELECT * FROM apps WHERE id = ?').get(id),
  allApps: () => one('SELECT * FROM apps ORDER BY id').all(),
  competitors: (appId) => one(`
    SELECT a.*, s.title, s.subtitle, s.rating, s.rating_count, s.version, s.installs, s.fetched_at AS last_fetched
    FROM apps a
    LEFT JOIN app_snapshots s ON s.id = (SELECT id FROM app_snapshots WHERE app_id = a.id ORDER BY fetched_at DESC, id DESC LIMIT 1)
    WHERE a.competitor_of = ? ORDER BY a.created_at`).all(appId),
  insertApp: (a) => one(`
    INSERT INTO apps (store, store_id, country, name, developer, icon, url, competitor_of)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(a.store, a.store_id, a.country, a.name, a.developer, a.icon, a.url, a.competitor_of ?? null),
  findApp: (store, storeId, country, competitorOf) => one(`
    SELECT * FROM apps WHERE store = ? AND store_id = ? AND country = ? AND competitor_of IS ?`).get(store, storeId, country, competitorOf ?? null),
  updateAppInfo: (id, a) => one('UPDATE apps SET name = ?, developer = ?, icon = ?, url = ? WHERE id = ?').run(a.name, a.developer, a.icon, a.url, id),
  deleteApp: (id) => one('DELETE FROM apps WHERE id = ?').run(id),

  // snapshots
  insertSnapshot: (appId, s) => one(`
    INSERT INTO app_snapshots (app_id, title, subtitle, description, version, rating, rating_count, installs, price, genre, release_notes, store_updated, screenshots)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(appId, s.title, s.subtitle ?? null, s.description ?? null, s.version ?? null,
      s.rating ?? null, s.rating_count ?? null, s.installs ?? null, s.price ?? null, s.genre ?? null, s.release_notes ?? null, s.store_updated ?? null, s.screenshots ?? null),
  latestSnapshot: (appId) => one('SELECT * FROM app_snapshots WHERE app_id = ? ORDER BY fetched_at DESC, id DESC LIMIT 1').get(appId),
  snapshots: (appId, limit = 365) => one('SELECT * FROM app_snapshots WHERE app_id = ? ORDER BY fetched_at DESC, id DESC LIMIT ?').all(appId, limit),

  // keywords
  keywords: (appId) => one(`
    SELECT k.*,
      (SELECT rank FROM rankings r WHERE r.keyword_id = k.id ORDER BY checked_at DESC, id DESC LIMIT 1) AS rank,
      (SELECT checked_depth FROM rankings r WHERE r.keyword_id = k.id ORDER BY checked_at DESC, id DESC LIMIT 1) AS checked_depth,
      (SELECT difficulty FROM rankings r WHERE r.keyword_id = k.id ORDER BY checked_at DESC, id DESC LIMIT 1) AS difficulty,
      (SELECT checked_at FROM rankings r WHERE r.keyword_id = k.id ORDER BY checked_at DESC, id DESC LIMIT 1) AS checked_at,
      (SELECT competitor_ranks FROM rankings r WHERE r.keyword_id = k.id ORDER BY checked_at DESC, id DESC LIMIT 1) AS competitor_ranks,
      (SELECT rank FROM rankings r WHERE r.keyword_id = k.id ORDER BY checked_at DESC, id DESC LIMIT 1 OFFSET 1) AS prev_rank,
      (SELECT checked_at FROM rankings r WHERE r.keyword_id = k.id ORDER BY checked_at DESC, id DESC LIMIT 1 OFFSET 1) AS prev_at,
      (SELECT rank FROM rankings r WHERE r.keyword_id = k.id AND r.checked_at <= datetime('now', '-7 days') ORDER BY checked_at DESC, id DESC LIMIT 1) AS rank_7d,
      (SELECT checked_at FROM rankings r WHERE r.keyword_id = k.id AND r.checked_at <= datetime('now', '-7 days') ORDER BY checked_at DESC, id DESC LIMIT 1) AS rank_7d_at
    FROM keywords k WHERE k.app_id = ? ORDER BY k.term`).all(appId),
  getKeyword: (id) => one('SELECT * FROM keywords WHERE id = ?').get(id),
  insertKeyword: (appId, term) => one('INSERT OR IGNORE INTO keywords (app_id, term) VALUES (?, ?)').run(appId, term),
  deleteKeyword: (id) => one('DELETE FROM keywords WHERE id = ?').run(id),
  setPopularity: (id, p) => one("UPDATE keywords SET popularity = ?, popularity_at = datetime('now') WHERE id = ?").run(p, id),

  // rankings
  insertRanking: (keywordId, r) => one(`
    INSERT INTO rankings (keyword_id, rank, checked_depth, difficulty, top_apps, competitor_ranks) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(keywordId, r.rank, r.checked_depth, r.difficulty, JSON.stringify(r.top_apps), JSON.stringify(r.competitor_ranks || {})),
  rankHistory: (keywordId, days = 90) => one(`
    SELECT checked_at, rank, difficulty FROM rankings
    WHERE keyword_id = ? AND checked_at >= datetime('now', ?) ORDER BY checked_at`).all(keywordId, `-${days} days`),
  latestRanking: (keywordId) => one('SELECT * FROM rankings WHERE keyword_id = ? ORDER BY checked_at DESC, id DESC LIMIT 1').get(keywordId),

  // reviews
  insertReview: (appId, r) => one(`
    INSERT OR IGNORE INTO reviews (app_id, review_id, author, rating, title, body, version, reviewed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(appId, r.review_id, r.author, r.rating, r.title, r.body, r.version, r.reviewed_at),
  reviews: (appId, limit = 100, maxRating = 5) => one(`
    SELECT * FROM reviews WHERE app_id = ? AND rating <= ? ORDER BY reviewed_at DESC LIMIT ?`).all(appId, maxRating, limit),
  reviewStats: (appId) => one(`
    SELECT rating, COUNT(*) AS n FROM reviews WHERE app_id = ? GROUP BY rating ORDER BY rating DESC`).all(appId),

  // ai
  insertAiRun: (appId, kind, input, output, provider) => one(`
    INSERT INTO ai_runs (app_id, kind, input, output, provider) VALUES (?, ?, ?, ?, ?)`).run(appId, kind, input, output, provider),
  aiRuns: (appId, limit = 20) => one('SELECT * FROM ai_runs WHERE app_id = ? ORDER BY created_at DESC, id DESC LIMIT ?').all(appId, limit),

  // meta
  getMeta: (key) => one('SELECT value FROM meta WHERE key = ?').get(key)?.value,
  setMeta: (key, value) => one('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value)),
};
