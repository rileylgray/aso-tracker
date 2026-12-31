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

// A stand-in for the Claude API. One for all tests, since the client keeps the first `fetch` it sees.
const asked = [];
let answer;
const claude = async (url, init) => {
  assert.match(String(url), /^https:\/\/api\.anthropic\.com\//);
  asked.push(JSON.parse(init.body));
  const text = typeof answer === 'string' ? answer : JSON.stringify(answer);
  return Response.json({ id: 'msg', type: 'message', role: 'assistant', model: 'test', stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: { input_tokens: 900, output_tokens: 300 } });
};
const withClaude = async (fn) => {
  Object.assign(process.env, { ASO_AI_PROVIDER: 'api', ANTHROPIC_API_KEY: 'test-key' });
  const real = globalThis.fetch;
  globalThis.fetch = claude;
  try { return await fn(await import('../src/ai.js')); } finally { globalThis.fetch = real; }
};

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

test('a match changed while numbers are loading never mixes two apps', async () => {
  const others = { firebase: IDS.fbOther, admob: IDS.adOther }, mine = { firebase: IDS.fbIos, admob: IDS.adIos };
  const numbers = (_m, _c, _d, app) => (Object.values(others).includes(app) ? 3 : 10);
  /** Do something once, while the first report of a source is on its way. */
  const whileLoading = (source, act) => {
    let done = false;
    return (url) => { if (done || !(source === 'firebase' ? /runReport/ : /mediationReport/).test(url)) return; done = true; act(); };
  };
  const total = (source) => { const { totals } = performance(listing(ios), 'us', 90); return source === 'firebase' ? totals.new_users : totals.revenue; };
  for (const source of ['firebase', 'admob']) {
    const choose = (id) => google.chooseLink(appId, 'ios', source, id);

    await reset();
    await connect({ numbers, during: whileLoading(source, () => choose(others[source])) });
    await google.sync();
    assert.equal(total(source), 90 * 3, `${source}: changed during the first load`);

    choose(mine[source]);
    await google.sync();
    assert.equal(total(source), 90 * 10);
    globalThis.fetch = fakeGoogle({ numbers, during: whileLoading(source, () => choose(others[source])) });
    await google.sync();
    await google.sync();
    assert.equal(total(source), 90 * 3, `${source}: changed during a daily update`);

    globalThis.fetch = fakeGoogle({ numbers, during: whileLoading(source, () => { choose(''); choose(others[source]); }) });
    await google.sync();
    await google.sync();
    assert.equal(total(source), 90 * 3, `${source}: switched off and on again keeps all its days`);

    globalThis.fetch = fakeGoogle({ numbers, during: whileLoading(source, () => choose('')) });
    await google.sync();
    assert.deepEqual(performance(listing(ios), 'us', 90).sources, [source === 'firebase' ? 'admob' : 'firebase'], `${source}: switched off stays off`);
    assert.equal(db.prepare(`SELECT COUNT(${source === 'firebase' ? 'new_users' : 'revenue'}) AS n FROM daily_metrics WHERE listing_id = ?`).get(ios).n, 0);
  }

  await reset();
  db.prepare('UPDATE listings SET bundle_id = NULL WHERE id = ?').run(ios);
  let picked = false;
  await connect({ numbers, during: (url) => { if (!picked && url.startsWith('itunes.apple.com')) { picked = true; google.chooseLink(appId, 'ios', 'firebase', IDS.fbOther); } } });
  await google.sync();
  assert.equal(picked, true);
  assert.deepEqual([linkOf(ios, 'firebase').external_id, linkOf(ios, 'firebase').matched_by], [IDS.fbOther, 'manual'], 'your pick wins over automatic matching');
  await reset();
  await connect();
});

test('projections: Claude makes them, only when asked, from whichever source is there', async () => {
  const project = (opts) => withClaude(({ tasks }) => tasks.projection(appId, { store: 'ios', country: 'us' }, opts));
  const state = () => performance(listing(ios), 'us', 7).projection;
  const week = (w, low, high) => ({ week1: w, week2: w, week3: w, week4: w, low, high });

  await reset();
  await connect({ noFirebase: true });
  const to = google.yesterday();
  assert.deepEqual(state(), { ready: ['impressions', 'revenue'], wait: {}, outdated: false, saved: null });
  performanceLine(listing(ios), 'us');
  assert.equal(asked.length, 0, 'opening the tab asks Claude nothing');

  answer = { figures: { impressions: week(700, 2000, 3500), revenue: week(77, 280, 340) }, why: 'Steady.', watch: ['a', 'b', 'c', 'd'] };
  const { result, cached } = await project();
  assert.equal(cached, false);
  const prompt = asked[0].messages[0].content;
  assert.match(prompt, /ad revenue EUR\|70\.00\|70\.00\|70\.00\|70\.00\|280\.00/, 'starts from the calculation');
  assert.doesNotMatch(prompt, /new users|daily active/, 'nothing about a source that isn\'t used');
  assert.deepEqual(Object.keys(asked[0].output_config.format.schema.properties.figures.properties), ['impressions', 'revenue']);
  const r = result.figures.revenue;
  assert.deepEqual([r.value, r.low, r.high, r.last, r.history.length, r.daily.length], [308, 280, 340, 280, 28, 28]);
  assert.equal(result.watch.length, 3);
  const month = google.addDays(to, 1).slice(0, 7), [y, m] = month.split('-').map(Number);
  const inMonth = new Date(Date.UTC(y, m, 0)).getUTCDate(), left = inMonth - (to.startsWith(month) ? Number(to.slice(8)) : 0);
  if (left <= 28) {
    assert.equal(r.month.month, month);
    assert.ok(Math.abs(r.month.value - (10 * (inMonth - left) + 11 * left)) < 0.1, 'days so far + Claude\'s days');
    assert.equal(r.month.last_month, 10 * new Date(Date.UTC(y, m - 1, 0)).getUTCDate());
  } else assert.equal(r.month, undefined);

  assert.deepEqual(state().saved.result, result, 'still there next time');
  assert.equal(performance(listing(ios), 'de', 7).projection.saved, null, 'only for that country');
  assert.equal((await project()).cached, true);
  assert.equal(asked.length, 1, 'same numbers, same answer, no tokens');
  answer = { figures: { impressions: week(700, 2000, 3500), revenue: { ...week(77, 280, 340), week2: null } }, why: '', watch: [] };
  await assert.rejects(project({ force: true }), /usable numbers/);
  assert.deepEqual(state().saved.result, result, 'a bad answer replaces nothing');

  await reset();
  await connect({ noAdmob: true });
  assert.equal(state().saved, null, 'not shown once its source is gone');
  answer = { figures: { new_users: week(70, 200, 300), daily_active: week(100, 90, 130) }, why: 'Steady.', watch: [] };
  const users = (await project()).result.figures;
  assert.equal(users.daily_active.value, 100, 'an average per day, not a sum');
  assert.equal(users.daily_active.month, undefined);

  const count = asked.length;
  db.prepare('DELETE FROM daily_metrics WHERE date < ?').run(google.addDays(to, -9));
  assert.deepEqual(state().wait, { new_users: 4, daily_active: 4 });
  await assert.rejects(project(), /need 14 days of numbers. Try again in 4 days/);
  db.prepare('UPDATE google_links SET synced_to = ?').run(google.addDays(to, -5));
  assert.equal(state().outdated, true);
  await assert.rejects(project(), /numbers stop at/);
  assert.equal(asked.length, count, 'no tokens spent when it can\'t work');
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

test('"all" adds every country up, tracked or not', async () => {
  const to = google.yesterday();
  const at = (n) => `${google.addDays(to, -n)} 12:00:00`;
  q.insertMarket(appId, 'de');
  const kw = Number(q.insertKeyword(appId, 'de', 'gewohnheit').lastInsertRowid);
  db.prepare('INSERT INTO rankings (keyword_id, listing_id, checked_at, rank) VALUES (?, ?, ?, 3)').run(kw, ios, at(1));
  const snap = db.prepare("INSERT INTO snapshots (listing_id, country, fetched_at, title, version) VALUES (?, 'de', ?, ?, ?)");
  snap.run(ios, at(6), 'Test', '1.0');
  snap.run(ios, at(2), 'Test', '1.1');
  snap.run(ios, at(1), 'Prüfung', '1.1');
  const p = performance(listing(ios), 'all', 7);
  assert.equal(p.totals.new_users, 3 * 10 * 7, 'US, DE and the users Google has no country for');
  assert.equal(p.totals.revenue, 2 * 10 * 7);
  assert.deepEqual([p.series[0].new_users, p.series[0].revenue], [30, 20]);
  assert.equal(p.previous.new_users, 210);
  assert.deepEqual(p.series.map((d) => d.top10), [null, 0, 0, 0, 1, 2, 2], 'both countries\' keywords');
  assert.deepEqual(p.changes, [{ date: google.addDays(to, -3), label: 'Version 1.1, Subtitle changed' }, { date: google.addDays(to, -1), label: 'Name changed' }], 'one version, marked once');
  assert.deepEqual(p.countries.map((c) => c.country).sort(), ['de', 'us']);
  assert.equal(performance(listing(ios), 'us', 7).totals.new_users, 70, 'one country is still one country');

  const { pickScope, buildContext } = await import('../src/ai.js');
  assert.deepEqual([pickScope(appId, { country: 'all' }).country, pickScope(appId, { store: 'all' }).store], ['us', 'ios'], 'only where it\'s supported');
  assert.equal(pickScope(appId, { country: 'all' }, true).country, 'all');
  const ctx = buildContext(appId, { store: 'ios', country: 'all' }, { all: true, competitors: false, reviews: false });
  assert.deepEqual(ctx.keywords.map((k) => k.term), ['gewohnheit (DE)', 'habit (US)']);
});

test('both stores together', async () => {
  const to = google.yesterday();
  const { pickScope, buildContext, tasks } = await import('../src/ai.js');
  const both = pickScope(appId, { store: 'all', country: 'us' }, true).listing;
  assert.equal(both.store, 'all');
  const kw = q.keywords(appId, 'us', ios, 'ios').find((k) => k.term === 'habit').id;
  db.prepare('INSERT INTO rankings (keyword_id, listing_id, checked_at, rank) VALUES (?, ?, ?, 2)').run(kw, android, `${google.addDays(to, -1)} 12:00:00`);

  // Android has Firebase numbers here, but its AdMob app was never matched.
  const p = performance(both, 'us', 7);
  assert.deepEqual([p.totals.new_users, p.totals.daily_active, p.totals.revenue], [140, 200, 70]);
  assert.deepEqual(p.only, { admob: ['ios'] }, 'says when a source covers one store');
  assert.deepEqual(p.series.map((d) => d.top10), [null, 0, 0, 0, 1, 2, 2], 'the same keyword counts in each store');
  assert.deepEqual(p.changes, [{ date: google.addDays(to, -3), label: 'iOS: Version 1.1, Subtitle changed' }]);
  const snap = db.prepare("INSERT INTO snapshots (listing_id, country, fetched_at, version) VALUES (?, 'us', ?, ?)");
  for (const id of [ios, android]) { snap.run(id, `${google.addDays(to, -2)} 12:00:00`, '1.1'); snap.run(id, `${google.addDays(to, -1)} 12:00:00`, '1.2'); }
  assert.equal(performance(both, 'us', 7).changes.at(-1).label, 'Version 1.2', 'the same release on both stores is one label');
  const us = p.countries.find((c) => c.country === 'us');
  assert.deepEqual([us.keywords, us.top10, us.new_users], [2, 2, 140]);
  assert.equal(performance(both, 'all', 7).totals.new_users, 2 * 3 * 10 * 7, 'with every country too');
  assert.deepEqual(performance(listing(ios), 'us', 7).only, {}, 'nothing to say about a single store');

  google.chooseLink(appId, 'android', 'admob', IDS.adAndroid);
  await google.sync();
  const all = performance(both, 'us', 7);
  assert.deepEqual([all.totals.revenue, all.only], [140, {}]);

  const ctx = buildContext(appId, { store: 'all', country: 'us' }, { all: true, competitors: false, reviews: false });
  assert.deepEqual(ctx.keywords.map((k) => k.term), ['habit (Android)', 'habit (iOS)']);
  assert.equal(ctx.app.ratings, undefined, 'ratings are per store');
  const week = (w, low, high) => ({ week1: w, week2: w, week3: w, week4: w, low, high });
  answer = { why: 'Steady.', watch: [], figures: { new_users: week(140, 500, 600), revenue: week(140, 500, 600) } };
  await withClaude(() => tasks.projection(appId, { store: 'all', country: 'us' }));
  assert.match(asked.at(-1).messages[0].content, /App Store \+ Google Play US/);
  assert.equal(performance(both, 'us', 7).projection.saved.result.figures.new_users.last, 560);
  assert.notEqual(performance(listing(android), 'us', 7).projection.saved?.result.figures.new_users.last, 560, 'kept apart from one store\'s');
  google.chooseLink(appId, 'android', 'admob', '');
});

test('questions about a projection use it, and stay with it', async () => {
  const scope = { store: 'ios', country: 'all' }, before = asked.length;
  const ask = (question, text) => { answer = text; return withClaude(({ tasks }) => tasks.projection_ask(appId, scope, { question })); };
  const project = (opts) => { answer = projection; return withClaude(({ tasks }) => tasks.projection(appId, scope, opts)); };
  const prompt = () => asked.at(-1).messages[0].content;
  const saved = () => performance(listing(ios), 'all', 7).projection.saved;

  await assert.rejects(ask('Why?', 'x'), /Make a projection first/);
  assert.equal(asked.length, before);
  const week = (w, low, high) => ({ week1: w, week2: w, week3: w, week4: w, low, high });
  // Claude Code sometimes puts the explanation in the wrong place.
  const projection = { figures: { new_users: week(231, 800, 1000), revenue: week(154, 500, 700), why: 'Ranks are rising.', watch: ['a new release'] } };
  await project();
  assert.deepEqual([saved().result.why, saved().result.watch, saved().questions], ['Ranks are rising.', ['a new release'], []]);
  assert.notEqual(performance(listing(ios), 'us', 7).projection.saved?.result.why, 'Ranks are rising.', 'not shown for one country');

  await assert.rejects(ask('  ', 'x'), /Ask a question/);
  await ask('What drives it?', 'Mostly **gewohnheit**.');
  assert.match(prompt(), /new users\|231\|231\|231\|231\|924\|800\|1000\|840/, 'the projection itself');
  assert.match(prompt(), /Reason given: Ranks are rising\./);
  assert.match(prompt(), /Question about the PROJECTION: What drives it\?/);
  assert.doesNotMatch(prompt(), /EARLIER QUESTIONS/);
  await ask('And in January?', 'Lower ad prices.');
  assert.match(prompt(), /Q: What drives it\?\nA: Mostly \*\*gewohnheit\*\*\./, 'follow-ups know what was said');
  assert.deepEqual(saved().questions.map((x) => [x.question, x.answer]), [['What drives it?', 'Mostly **gewohnheit**.'], ['And in January?', 'Lower ad prices.']]);

  await project({ force: true });
  assert.deepEqual(saved().questions, [], 'a new projection starts fresh');
  q.deleteMarket(appId, 'de');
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
