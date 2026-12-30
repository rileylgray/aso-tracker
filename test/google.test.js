// Firebase + AdMob, against a fake Google. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fakeGoogle, IDS } from './fake-google.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aso-google-'));
process.env.ASO_DB_PATH = path.join(tmp, 'test.db');
process.env.GOOGLE_CLIENT_ID = 'client-id';
process.env.GOOGLE_CLIENT_SECRET = 'client-secret';

const { db, q } = await import('../src/db.js');
const google = await import('../src/google.js');
const { performance, recentNumbers, performanceLine } = await import('../src/performance.js');
const signInFile = path.join(tmp, 'google-signin.json');

const appId = q.insertApp('Test App', null);
q.insertMarket(appId, 'us');
const ios = q.insertListing(appId, { store: 'ios', store_id: '111111111', name: 'Test App' });
const android = q.insertListing(appId, { store: 'android', store_id: 'com.test.app', name: 'Test App' });
const listing = (id) => q.getListing(id);
const linkOf = (id, source) => q.googleLinks(id).find((l) => l.source === source);

/** Sign in from scratch with a given fake Google. */
async function connect(opts = {}, sources = ['firebase', 'admob']) {
  globalThis.fetch = fakeGoogle(opts);
  const url = new URL(google.beginSignIn({ sources, returnTo: '#/app/1/performance', redirectUri: 'http://127.0.0.1:4321' }));
  const back = await google.finishSignIn({ state: url.searchParams.get('state'), code: 'code' });
  await google.sync();
  return { url, back };
}
async function reset() {
  await google.disconnect();
  db.exec('DELETE FROM google_links; DELETE FROM daily_metrics;');
}

test('nothing happens, and nothing is requested, until Google is connected', async () => {
  globalThis.fetch = () => { throw new Error('no requests expected'); };
  assert.deepEqual(await google.sync(), []);
  assert.equal(google.status().connected, false);
  assert.equal(recentNumbers(listing(ios)), null);
  assert.equal(performanceLine(listing(ios), 'us'), undefined);
});

test('sign-in: consent link, saved sign-in, automatic matching, 180 days of numbers', async () => {
  const opts = { calls: [], numbers: (m, c) => (c === 'US' ? 10 : 4) };
  const { url, back } = await connect(opts);
  const p = url.searchParams;
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(p.get('access_type'), 'offline');
  assert.equal(p.get('code_challenge_method'), 'S256');
  assert.match(p.get('scope'), /analytics\.readonly.*admob\.readonly/);
  assert.equal(back, '#/app/1/performance');

  const st = google.status();
  assert.equal(st.connected, true);
  assert.equal(st.email, 'dev@example.com');
  assert.doesNotMatch(JSON.stringify(st), /secret|access-|refresh-|client-id/, 'status never leaks keys or tokens');
  if (process.platform !== 'win32') assert.equal(fs.statSync(signInFile).mode & 0o777, 0o600, 'only you can read the saved sign-in');

  assert.equal(linkOf(ios, 'firebase').external_id, IDS.fbIos, 'iOS + Firebase match by bundle ID, ignoring case');
  assert.equal(linkOf(android, 'firebase').external_id, IDS.fbAndroid);
  assert.equal(linkOf(ios, 'admob').external_id, IDS.adIos);
  assert.equal(linkOf(android, 'admob'), undefined, 'an AdMob app without a store link is left for you to pick');

  const p90 = performance(listing(ios), 'us', 90);
  assert.deepEqual(p90.sources, ['firebase', 'admob']);
  assert.equal(p90.to, google.yesterday());
  assert.equal(p90.series.length, 90);
  assert.equal(p90.currency, 'EUR');
  assert.equal(p90.totals.new_users, 900);
  assert.equal(p90.totals.daily_active, 100);
  assert.equal(p90.totals.sessions_per_user, 2);
  assert.equal(p90.totals.secs_per_user, 60);
  assert.equal(p90.totals.revenue, 900);
  assert.equal(p90.totals.ecpm, 10);
  assert.equal(p90.totals.match_rate, 0.9);
  assert.deepEqual(p90.previous, p90.totals, '180 days are enough to compare 90 with the 90 before');
  assert.deepEqual(p90.countries.map((c) => [c.country, c.tracked]), [['us', true], ['de', false]], 'untracked countries show up, unknown ones don\'t');
  assert.deepEqual(recentNumbers(listing(ios))('us'), { new_users_28d: 280, ad_revenue_28d: 280 });
  assert.match(performanceLine(listing(ios), 'us'), /new users 280 \(\+0%\).*ad revenue 280\.00 EUR/);
});

test('the sign-in is still there after a restart, even without the keys in .env', () => {
  const env = { ...process.env };
  delete env.GOOGLE_CLIENT_ID;
  delete env.GOOGLE_CLIENT_SECRET;
  const code = `
    import { fakeGoogle } from ${JSON.stringify(new URL('./fake-google.js', import.meta.url).href)};
    globalThis.fetch = fakeGoogle();
    const g = await import(${JSON.stringify(new URL('../src/google.js', import.meta.url).href)});
    const errors = await g.sync();
    console.log(JSON.stringify({ ...g.status(), errors }));`;
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', code], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const st = JSON.parse(r.stdout);
  assert.equal(st.connected, true);
  assert.equal(st.email, 'dev@example.com');
  assert.deepEqual(st.errors, []);
});

test('later syncs fetch only recent days and replace adjusted numbers', async () => {
  const last = google.yesterday();
  const opts = { calls: [], numbers: (m, c, d) => (d === last ? 99 : 10), pageRows: 5 };
  globalThis.fetch = fakeGoogle(opts);
  assert.deepEqual(await google.sync(), []);
  const reports = opts.calls.filter((c) => /runReport|generate/.test(c.url));
  assert.ok(reports.length && reports.every((c) => !c.body.dateRanges || c.body.dateRanges[0].startDate === google.addDays(last, -3)));
  const p = performance(listing(ios), 'us', 7);
  assert.equal(p.series.at(-1).new_users, 99);
  assert.equal(p.series.at(-1).revenue, 99);
  assert.equal(p.totals.new_users, 60 + 99, 'replaced, not added; every page was read');
});

test('AdMob only and Firebase only each stand on their own', async () => {
  await reset();
  await connect({ noFirebase: true });
  let p = performance(listing(ios), 'us', 28);
  assert.deepEqual(p.sources, ['admob']);
  assert.deepEqual(Object.keys(p.totals), ['revenue', 'impressions', 'ecpm', 'match_rate']);
  assert.ok(!('new_users' in p.series[0]) && !('new_users' in p.countries[0]));
  assert.deepEqual(recentNumbers(listing(ios))('us'), { ad_revenue_28d: 280 });
  assert.deepEqual(google.appLinks(appId).map((l) => l.source), ['admob'], 'Settings leaves out a source with no apps');
  assert.deepEqual(performance(listing(android), 'us', 28), { sources: [] });

  await reset();
  const { url } = await connect({ noMediation: true }, ['firebase']);
  assert.doesNotMatch(url.searchParams.get('scope'), /admob/, 'only asks for what you picked');
  p = performance(listing(ios), 'us', 28);
  assert.deepEqual(p.sources, ['firebase']);
  assert.equal(p.main, 'new_users');
  assert.deepEqual(Object.keys(p.totals), ['new_users', 'daily_active', 'sessions_per_user', 'secs_per_user']);
});

test('unticking a box on Google\'s page, or a switched-off API, only affects that source', async () => {
  await reset();
  await connect({ granted: 'openid https://www.googleapis.com/auth/admob.readonly', noMediation: true });
  assert.deepEqual(Object.keys(google.status().sources), ['admob']);
  assert.equal(performance(listing(ios), 'us', 28).totals.revenue, 280, 'falls back to the AdMob Network report');

  await reset();
  await connect({ off: ['analyticsadmin.googleapis.com'] });
  assert.match(google.status().sources.firebase.error, /Google Analytics Admin API is turned off/);
  assert.deepEqual(performance(listing(ios), 'us', 28).sources, ['admob']);
});

test('matches can be changed or switched off by hand', async () => {
  await reset();
  await connect();
  google.chooseLink(appId, 'android', 'admob', IDS.adAndroid);
  await google.sync();
  assert.deepEqual(performance(listing(android), 'us', 28).sources, ['firebase', 'admob']);
  google.chooseLink(appId, 'android', 'firebase', '');
  await google.sync();
  assert.deepEqual(performance(listing(android), 'us', 28).sources, ['admob'], '"Not used" survives the next sync');
  assert.throws(() => google.chooseLink(appId, 'ios', 'admob', IDS.adAndroid), /isn't on the connected/);
});

test('projections: next 28 days and this month, for whichever source is there', async () => {
  await reset();
  await connect({ noFirebase: true });
  const to = google.yesterday();
  let { projection } = performance(listing(ios), 'us', 7);
  assert.deepEqual(Object.keys(projection.figures), ['revenue', 'impressions'], 'only what the source has');
  const r = projection.figures.revenue;
  assert.equal(Math.round(r.value), 280);
  assert.equal(Math.round(r.last), 280);
  assert.equal(r.history.length + r.daily.length, 56);
  const month = google.addDays(to, 1).slice(0, 7), [y, m] = month.split('-').map(Number);
  assert.equal(r.month.month, month);
  assert.equal(Math.round(r.month.value), 10 * new Date(Date.UTC(y, m, 0)).getUTCDate(), 'days so far + the rest');
  assert.equal(r.month.last_month, 10 * new Date(Date.UTC(y, m - 1, 0)).getUTCDate());
  assert.match(performanceLine(listing(ios), 'us'), /NEXT 28 DAYS if things carry on: ad revenue ~280 \(likely \d+-\d+\)/);

  await reset();
  await connect({ noAdmob: true });
  ({ projection } = performance(listing(ios), 'us', 28));
  assert.deepEqual(Object.keys(projection.figures), ['new_users', 'daily_active']);
  assert.equal(Math.round(projection.figures.daily_active.value), 100, 'an average per day, not a sum');
  assert.equal(projection.figures.daily_active.month, undefined);

  db.prepare('DELETE FROM daily_metrics WHERE date < ?').run(google.addDays(to, -29));
  assert.deepEqual(performance(listing(ios), 'us', 28).projection.figures.new_users, { missing: 50 });
  db.prepare('UPDATE google_links SET synced_to = ?').run(google.addDays(to, -10));
  assert.equal(performance(listing(ios), 'us', 28).projection, null, 'nothing is projected from old numbers');
  await reset();
  await connect();
});

test('ranks and listing changes line up with the numbers', async () => {
  const to = google.yesterday();
  const at = (n) => `${google.addDays(to, -n)} 12:00:00`;
  const kw = Number(q.insertKeyword(appId, 'us', 'habit').lastInsertRowid);
  const rank = db.prepare('INSERT INTO rankings (keyword_id, listing_id, checked_at, rank) VALUES (?, ?, ?, ?)');
  rank.run(kw, ios, at(5), 30);
  rank.run(kw, ios, at(2), 8);
  const snap = db.prepare("INSERT INTO snapshots (listing_id, country, fetched_at, title, subtitle, version) VALUES (?, 'us', ?, 'Test', ?, ?)");
  snap.run(ios, at(6), 'Old', '1.0');
  snap.run(ios, at(4), null, '1.0');
  snap.run(ios, at(3), 'New', '1.1');
  const p = performance(listing(ios), 'us', 7);
  assert.deepEqual(p.series.map((d) => d.top10), [null, 0, 0, 0, 1, 1, 1], 'empty before the first check, then the last known rank');
  assert.equal(p.rank_since, google.addDays(to, -5));
  assert.deepEqual(p.changes, [{ date: google.addDays(to, -3), label: 'Version 1.1, Subtitle changed' }]);
  const us = p.countries.find((c) => c.country === 'us');
  assert.deepEqual([us.keywords, us.top10], [1, 1]);
});

test('an expired sign-in is flagged, and saved numbers stay visible', async () => {
  const file = JSON.parse(fs.readFileSync(signInFile, 'utf8'));
  fs.writeFileSync(signInFile, JSON.stringify({ ...file, refresh_token: 'another' })); // forget the cached access token
  globalThis.fetch = fakeGoogle({ revoked: true });
  const errors = await google.sync();
  assert.match(errors[0], /expired/);
  assert.equal(google.status().expired, true);
  assert.equal(performance(listing(ios), 'us', 28).sources.length, 2);
  await connect();
  assert.equal(google.status().expired, false, 'signing in again clears it');
});

test('sign-in links are single use and only return to the dashboard', async () => {
  globalThis.fetch = fakeGoogle();
  assert.equal(await google.finishSignIn({ state: 'made-up', code: 'x' }), '#/');
  assert.match(google.status().sign_in_error, /no longer valid/);
  const url = new URL(google.beginSignIn({ sources: ['admob'], returnTo: '//evil.example', redirectUri: 'http://127.0.0.1:4321' }));
  assert.equal(await google.finishSignIn({ state: url.searchParams.get('state'), error: 'access_denied' }), '#/');
  assert.match(google.status().sign_in_error, /cancelled/);
  assert.equal(google.status().connected, true, 'cancelling keeps the sign-in you had');
  assert.throws(() => google.beginSignIn({ sources: [] }), /Pick/);
});

test('disconnect removes the saved sign-in', async () => {
  await google.disconnect();
  assert.equal(fs.existsSync(signInFile), false);
  assert.equal(google.status().connected, false);
  assert.equal(recentNumbers(listing(ios)), null);
});
