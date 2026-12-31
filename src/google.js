// Optional: your own Firebase (Google Analytics) and AdMob numbers next to your
// ranks. Nothing here runs until you connect Google from the Performance tab.
//
//  - Sign-in: OAuth with your own "Desktop app" keys from .env. Google sends you
//    back to this computer; no server of ours is involved.
//  - It lasts across restarts: the refresh token is kept in data/ (git-ignored),
//    so the dashboard, `npm run refresh` and the MCP server all share it.
//  - Access is read-only, and either source works without the other.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { q, dataDir } from './db.js';
import { bundleId } from './stores/appstore.js';

export const SOURCES = {
  firebase: { name: 'Firebase', scope: 'https://www.googleapis.com/auth/analytics.readonly' },
  admob: { name: 'AdMob', scope: 'https://www.googleapis.com/auth/admob.readonly' },
};
const BACKFILL_DAYS = 180; // enough to compare 90 days with the 90 before
const OVERLAP_DAYS = 4;    // Google keeps adjusting the last ~3 days, so fetch them again
const REDISCOVER_MS = 3600e3;

const log = (...a) => console.error('[google]', ...a);
const fail = (msg, props = {}) => Object.assign(new Error(msg), { status: 400 }, props);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- days (YYYY-MM-DD strings, which compare and sort correctly) -----------------

const pad = (n) => String(n).padStart(2, '0');
export const addDays = (day, n) => new Date(Date.parse(day) + n * 86400e3).toISOString().slice(0, 10);
/** Yesterday on this computer's clock: today is still incomplete and would look like a drop. */
export function yesterday(now = new Date()) {
  return addDays(`${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`, -1);
}
const dashed = (d) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`; // both APIs answer 20261225
/** Two-letter country, or "zz" for unknown ones ("(not set)", empty). */
const country = (c) => (/^[a-z]{2}$/i.test(c || '') ? c.toLowerCase() : 'zz');

// ---- saved sign-in ----------------------------------------------------------------

const FILE = path.join(dataDir, 'google-signin.json');
const load = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return null; } };
function save(data) {
  // Written to a temp file first so a crash can't leave half a sign-in. Readable only by you.
  fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(`${FILE}.tmp`, FILE);
}

const clientKeys = () => {
  const id = process.env.GOOGLE_CLIENT_ID?.trim();
  const secret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (id && secret) return { client_id: id, client_secret: secret };
  const saved = load(); // signing in again works even if .env has gone
  return saved ? { client_id: saved.client_id, client_secret: saved.client_secret } : null;
};

const pending = new Map(); // state → sign-in in progress
let signInError = null; // { text, at }: shown for a few minutes

/** Start a sign-in and return Google's consent page to send the browser to. */
export function beginSignIn({ sources, returnTo, redirectUri }) {
  const keys = clientKeys();
  if (!keys) throw fail('Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to .env and restart first');
  const wanted = Object.keys(SOURCES).filter((s) => sources?.includes(s));
  if (!wanted.length) throw fail('Pick Firebase, AdMob or both');
  signInError = null;
  for (const [k, p] of pending) if (Date.now() - p.at > 15 * 60e3) pending.delete(k);
  const state = randomBytes(24).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  pending.set(state, { at: Date.now(), keys, sources: wanted, verifier, redirectUri, returnTo: /^#\/[\w/-]*$/.test(returnTo || '') ? returnTo : '#/' });
  return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: keys.client_id,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: ['openid', 'email', ...wanted.map((s) => SOURCES[s].scope)].join(' '),
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    access_type: 'offline', // gives a refresh token, which is what keeps you signed in
    prompt: 'consent',
  })}`;
}

/** Google sent the browser back. Returns the dashboard page to show; problems end up in status().sign_in_error. */
export async function finishSignIn({ state, code, error }) {
  const p = pending.get(state);
  pending.delete(state);
  if (!p) { signInError = { text: 'That sign-in link is no longer valid. Try connecting again.', at: Date.now() }; return '#/'; }
  try {
    if (!code) throw fail(error === 'access_denied' ? 'Google sign-in was cancelled.' : `Google sign-in failed (${error || 'no code'}).`);
    const t = await tokenRequest({ ...p.keys, code, code_verifier: p.verifier, redirect_uri: p.redirectUri, grant_type: 'authorization_code' });
    if (!t.refresh_token) throw fail('Google didn\'t return a lasting sign-in. Try connecting again.');
    // The consent page lets you untick things, so go by what was granted.
    const granted = String(t.scope || '').split(' ');
    const sources = p.sources.filter((s) => granted.includes(SOURCES[s].scope));
    if (!sources.length) throw fail('Google sign-in worked, but no access was ticked. Connect again and tick the boxes Google shows.');
    access = null;
    save({ ...p.keys, refresh_token: t.refresh_token, sources, email: emailFrom(t.id_token) });
    q.setMeta('google_apps', '{}'); // maybe a different account: look its apps up afresh
    sync().catch((e) => log(e.message));
  } catch (e) {
    signInError = { text: e.message, at: Date.now() };
  }
  return p.returnTo;
}

const emailFrom = (idToken) => { try { return JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url')).email || null; } catch { return null; } };

/** Forget the sign-in here and tell Google to cancel it. Numbers already saved stay in your database. */
export async function disconnect() {
  const s = load();
  fs.rmSync(FILE, { force: true });
  access = null;
  if (s?.refresh_token) await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', body: new URLSearchParams({ token: s.refresh_token }) }).catch(() => {});
}

// ---- requests ------------------------------------------------------------------------

async function tokenRequest(params) {
  const res = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams(params) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw fail(`Google sign-in failed: ${body.error_description || body.error || res.status}`, { code: body.error });
  return body;
}

let access = null; // { token, until, from }: lives about an hour, kept in memory only
async function accessToken() {
  const s = load();
  if (!s) throw fail('Google isn\'t connected');
  if (access?.from === s.refresh_token && access.until > Date.now()) return access.token;
  try {
    const t = await tokenRequest({ client_id: s.client_id, client_secret: s.client_secret, refresh_token: s.refresh_token, grant_type: 'refresh_token' });
    access = { token: t.access_token, until: Date.now() + (t.expires_in - 120) * 1000, from: s.refresh_token };
    return access.token;
  } catch (e) {
    if (e.code !== 'invalid_grant') throw e;
    // Revoked, or expired by Google: only a new sign-in helps. Skipped if you disconnected or signed in again meanwhile.
    if (load()?.refresh_token === s.refresh_token) save({ ...s, expired: true });
    throw fail('Your Google sign-in has expired. Connect again from the Performance tab.', { code: 'expired' });
  }
}

async function call(url, body) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${await accessToken()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.ok) return res.json();
    if (res.status === 401 && attempt === 0) { access = null; continue; }
    if ((res.status === 429 || res.status >= 500) && attempt < 2) { await sleep(3000 * (attempt + 1)); continue; }
    let err = await res.json().catch(() => ({}));
    if (Array.isArray(err)) err = err[0] || {}; // AdMob's streaming reports wrap errors in a list too
    err = err.error || {};
    const off = err.details?.find((d) => d.reason === 'SERVICE_DISABLED');
    if (off) throw fail(`The ${API_NAMES[new URL(url).host]} is turned off in your Google Cloud project. Enable it, wait a few minutes, then refresh.`);
    throw fail(`${API_NAMES[new URL(url).host]}: ${err.message || `error ${res.status}`}`);
  }
}
const API_NAMES = {
  'analyticsadmin.googleapis.com': 'Google Analytics Admin API',
  'analyticsdata.googleapis.com': 'Google Analytics Data API',
  'admob.googleapis.com': 'AdMob API',
};

async function callPages(url, key) {
  const out = [];
  let token = '';
  do {
    const page = await call(`${url}?pageSize=200${token && `&pageToken=${encodeURIComponent(token)}`}`);
    out.push(...(page[key] || []));
    token = page.nextPageToken || '';
  } while (token);
  return out;
}

// ---- which apps are on the account -----------------------------------------------------
// Every app as { id, store, key, name, group }. `key` is what ties it to a store listing:
// the Android package, the iOS bundle ID (Firebase) or the App Store ID (AdMob).

const DISCOVER = {
  async firebase() {
    const accounts = await callPages('https://analyticsadmin.googleapis.com/v1beta/accountSummaries', 'accountSummaries');
    const apps = [];
    for (const p of accounts.flatMap((a) => a.propertySummaries || [])) {
      for (const s of await callPages(`https://analyticsadmin.googleapis.com/v1beta/${p.property}/dataStreams`, 'dataStreams')) {
        const key = s.androidAppStreamData?.packageName || s.iosAppStreamData?.bundleId;
        if (key) apps.push({ id: s.name, store: s.androidAppStreamData ? 'android' : 'ios', key, name: s.displayName || key, group: p.displayName });
      }
    }
    return { apps };
  },
  async admob() {
    const [account] = (await call('https://admob.googleapis.com/v1/accounts')).account || [];
    if (!account) return { apps: [] };
    const apps = await callPages(`https://admob.googleapis.com/v1/${account.name}/apps`, 'apps');
    return {
      currency: account.currencyCode,
      apps: apps.map((a) => ({
        id: a.appId, store: a.platform === 'IOS' ? 'ios' : 'android', key: a.linkedAppInfo?.appStoreId || null,
        name: a.linkedAppInfo?.displayName || a.manualAppInfo?.displayName || a.appId,
      })),
    };
  },
};

const found = () => JSON.parse(q.getMeta('google_apps') || '{}'); // { firebase: { apps, at, error }, admob: { …, currency } }
const setFound = (source, patch) => { const f = found(); q.setMeta('google_apps', JSON.stringify({ ...f, [source]: { ...f[source], ...patch } })); };

/** Tie listings that have no link for this source yet to the matching app on the account. */
async function matchListings(source, listings) {
  const { apps } = found()[source];
  const ids = new Set(apps.map((a) => a.id));
  for (const l of listings) {
    const link = q.googleLinks(l.id).find((x) => x.source === source);
    if (link && (link.external_id === '' || ids.has(link.external_id))) continue;
    if (link) q.deleteGoogleLink(l.id, source); // that app isn't on this account
    const candidates = apps.filter((a) => a.store === l.store);
    if (!candidates.length) continue;
    let key = l.store_id;
    if (source === 'firebase' && l.store === 'ios') {
      key = l.bundle_id || await bundleId(l.store_id, q.markets(l.app_id)[0]).catch(() => null);
      if (key && !l.bundle_id) q.setBundleId(l.id, key);
    }
    const app = key && candidates.find((a) => a.key?.toLowerCase() === key.toLowerCase());
    if (q.googleLinks(l.id).some((x) => x.source === source)) continue; // you picked one during that lookup
    if (app) q.setGoogleLink(l.id, source, app.id, source === 'firebase' && l.store === 'ios' ? 'bundle_id' : 'store_id');
  }
}

// ---- daily numbers ----------------------------------------------------------------------

const FETCH = {
  async firebase(links, to) {
    for (const link of links) {
      const from = startDay(link, to);
      const [property, stream] = link.external_id.split('/dataStreams/');
      const rows = [];
      for (let total = 1; rows.length < total;) {
        const r = await call(`https://analyticsdata.googleapis.com/v1beta/${property}:runReport`, {
          dateRanges: [{ startDate: from, endDate: to }],
          dimensions: [{ name: 'date' }, { name: 'countryId' }],
          metrics: [{ name: 'newUsers' }, { name: 'activeUsers' }, { name: 'sessions' }, { name: 'userEngagementDuration' }],
          dimensionFilter: { filter: { fieldName: 'streamId', inListFilter: { values: [stream] } } },
          limit: 100000, offset: rows.length,
        });
        if (!r.rows?.length) break;
        rows.push(...r.rows);
        total = r.rowCount;
      }
      store(link, from, to, rows.map(({ dimensionValues: [d, c], metricValues: m }) => ({
        date: dashed(d.value), country: country(c.value),
        new_users: Number(m[0].value), active_users: Number(m[1].value), sessions: Number(m[2].value), engagement_secs: Number(m[3].value),
      })));
    }
  },
  async admob(links, to) {
    const from = links.map((l) => startDay(l, to)).sort()[0];
    // ca-app-pub-123~456 belongs to accounts/pub-123
    const account = `accounts/${links[0].external_id.match(/pub-\d+/)[0]}`;
    const ids = [...new Set(links.map((l) => l.external_id))];
    const rows = [];
    for (let start = from; start <= to; start = addDays(start, 30)) { // reports stop at 100,000 rows
      const end = [addDays(start, 29), to].sort()[0];
      const date = (d) => { const [year, month, day] = d.split('-').map(Number); return { year, month, day }; };
      const report = async (kind) => (await call(`https://admob.googleapis.com/v1/${account}/${kind}:generate`, {
        reportSpec: {
          dateRange: { startDate: date(start), endDate: date(end) },
          dimensions: ['DATE', 'APP', 'COUNTRY'],
          metrics: ['ESTIMATED_EARNINGS', 'IMPRESSIONS', 'AD_REQUESTS', 'MATCHED_REQUESTS'],
          dimensionFilters: [{ dimension: 'APP', matchesAny: { values: ids } }],
        },
      })).flatMap((part) => (part.row ? [part.row] : []));
      // The mediation report covers every ad network you run through AdMob, AdMob's own included.
      let part = await report('mediationReport');
      if (!part.length) part = await report('networkReport');
      for (const { dimensionValues: d, metricValues: m } of part) {
        rows.push({ app: d.APP.value, numbers: {
          date: dashed(d.DATE.value), country: country(d.COUNTRY?.value),
          revenue: Number(m.ESTIMATED_EARNINGS?.microsValue || 0) / 1e6,
          impressions: Number(m.IMPRESSIONS?.integerValue || 0),
          ad_requests: Number(m.AD_REQUESTS?.integerValue || 0),
          matched_requests: Number(m.MATCHED_REQUESTS?.integerValue || 0),
        } });
      }
    }
    for (const link of links) store(link, from, to, rows.filter((r) => r.app === link.external_id).map((r) => ({ ...r.numbers })));
  },
};

const startDay = (link, to) => (link.synced_to ? addDays(link.synced_to, 1 - OVERLAP_DAYS) : addDays(to, 1 - BACKFILL_DAYS));

function store(link, from, to, rows) {
  // Several unknown countries can fold into one "zz" row per day.
  const merged = new Map();
  for (const r of rows) {
    const key = `${r.date} ${r.country}`;
    const have = merged.get(key);
    if (!have) merged.set(key, r);
    else for (const k of Object.keys(r)) if (typeof r[k] === 'number') have[k] += r[k];
  }
  q.saveMetrics(link, from, to, [...merged.values()]);
}

// ---- sync -----------------------------------------------------------------------------------

let queue = Promise.resolve();
let active = 0;

/**
 * Match apps and fetch their latest numbers. Does nothing when Google isn't
 * connected. Runs one at a time; one source failing doesn't stop the other.
 * Returns a list of error messages.
 */
export function sync(opts = {}) {
  active++;
  const run = queue.then(() => runSync(opts)).finally(() => { active--; });
  queue = run.catch(() => {});
  return run;
}

async function runSync({ onlyAppId, rediscover = false } = {}) {
  const s = load();
  if (!s || s.expired) return [];
  const errors = [];
  const to = yesterday();
  const listings = q.apps().filter((a) => !onlyAppId || a.id === Number(onlyAppId)).flatMap((a) => q.listings(a.id));
  for (const source of s.sources) {
    try {
      const f = found()[source];
      const unmatched = listings.some((l) => !q.googleLinks(l.id).some((x) => x.source === source));
      if (rediscover || !f?.apps || (unmatched && Date.now() - f.at > REDISCOVER_MS)) setFound(source, { ...(await DISCOVER[source]()), at: Date.now() });
      await matchListings(source, listings);
      const links = listings.flatMap((l) => q.googleLinks(l.id)).filter((x) => x.source === source && x.external_id);
      if (links.length) await FETCH[source](links, to);
      setFound(source, { error: null });
    } catch (e) {
      if (e.code === 'expired') return [e.message]; // the banner says what to do
      setFound(source, { error: e.message });
      errors.push(`${SOURCES[source].name}: ${e.message}`);
      log(source, e.message);
    }
  }
  return errors;
}

// ---- status + settings --------------------------------------------------------------------------

/** What the dashboard needs to know. Never includes keys or tokens. */
export function status() {
  const s = load();
  const f = found();
  return {
    keys_found: !!clientKeys(),
    connected: !!s,
    expired: !!s?.expired,
    email: s?.email || null,
    syncing: active > 0,
    sign_in_error: signInError && Date.now() - signInError.at < 10 * 60e3 ? signInError.text : null,
    currency: currency(),
    sources: Object.fromEntries((s?.sources || []).map((k) => [k, { apps: f[k]?.apps?.length ?? null, error: f[k]?.error || null }])),
  };
}

export const currency = () => found().admob?.currency || 'USD';

/** The matches for one app, with the choices for changing them (Settings). */
export function appLinks(appId) {
  const f = found();
  return (load()?.sources || []).filter((s) => f[s]?.apps?.length).map((source) => ({
    source,
    listings: q.listings(appId).map((l) => {
      const link = q.googleLinks(l.id).find((x) => x.source === source);
      return {
        store: l.store, external_id: link ? link.external_id : null, matched_by: link?.matched_by || null,
        choices: f[source].apps.filter((a) => a.store === l.store).map(({ id, name, group }) => ({ id, name: group && group !== name ? `${name} · ${group}` : name })),
      };
    }),
  }));
}

/** Choose a match by hand; '' means this platform doesn't use that source. */
export function chooseLink(appId, store, source, externalId) {
  const listing = q.listingFor(appId, store);
  if (!listing || !SOURCES[source]) throw fail('No such platform or source');
  const id = String(externalId ?? '');
  if (id && !found()[source]?.apps?.some((a) => a.id === id && a.store === store)) throw fail('That app isn\'t on the connected Google account');
  q.setGoogleLink(listing.id, source, id, 'manual');
  if (id) sync({ onlyAppId: appId }).catch((e) => log(e.message));
}
