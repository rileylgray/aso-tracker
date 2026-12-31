// Offline tests: no network, no Claude. Run with `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aso-test-'));
process.env.ASO_DB_PATH = path.join(tmp, 'test.db');
process.env.ASO_AI_PROVIDER = 'none-for-tests';

const { q, appDetail } = await import('../src/db.js');
const tracker = await import('../src/tracker.js');
const ai = await import('../src/ai.js');

test('parseAppInput understands store links, ids and package names', () => {
  assert.deepEqual(tracker.parseAppInput('https://apps.apple.com/us/app/some-app/id123456789'), { store: 'ios', id: '123456789' });
  assert.deepEqual(tracker.parseAppInput('id123456789'), { store: 'ios', id: '123456789' });
  assert.deepEqual(tracker.parseAppInput('https://play.google.com/store/apps/details?id=com.example.app&hl=en'), { store: 'android', id: 'com.example.app' });
  assert.deepEqual(tracker.parseAppInput('com.example.app'), { store: 'android', id: 'com.example.app' });
  assert.throws(() => tracker.parseAppInput('not an app'));
});

test('normCountry accepts 2-letter codes only', () => {
  assert.equal(tracker.normCountry(' GB '), 'gb');
  assert.throws(() => tracker.normCountry('usa'));
});

test('apps group platforms, countries, keywords and competitors', () => {
  const appId = q.insertApp('Test App', null);
  q.insertMarket(appId, 'us');
  q.insertMarket(appId, 'gb');
  const ios = q.insertListing(appId, { store: 'ios', store_id: '111111111', name: 'Test App' });
  q.insertListing(appId, { store: 'android', store_id: 'com.test.app', name: 'Test App' });
  q.insertSnapshot({ listingId: ios, country: 'us' }, { title: 'Test App', subtitle: 'Fun', rating: 4.5, rating_count: 10, description: 'A  test\n\napp' });
  const comp = q.insertCompetitor(appId, { store: 'ios', store_id: '222222222', name: 'Rival' });

  const kw = Number(q.insertKeyword(appId, 'us', 'test game').lastInsertRowid);
  q.insertKeyword(appId, 'gb', 'test game');
  q.insertRanking(kw, ios, { rank: 7, checked_depth: 200, difficulty: 40, top_apps: [], competitor_ranks: { [comp]: 3 } });

  const d = appDetail(appId);
  assert.deepEqual(d.markets, ['us', 'gb']);
  assert.deepEqual(d.listings.map((l) => l.store), ['ios', 'android']);
  assert.deepEqual(d.keywords_by_country, { us: 1, gb: 1 });
  assert.equal(d.competitor_count, 1);

  const [k] = q.keywords(appId, 'us', ios, 'ios');
  assert.equal(k.rank, 7);
  assert.equal(k.competitor_ranks[comp], 3);
  assert.equal(q.competitors(appId, 'android').length, 0, 'competitors are per platform');

  const rows = tracker.overview().filter((r) => r.app_id === appId);
  assert.equal(rows.length, 4, 'one overview row per platform × country');

  q.deleteMarket(appId, 'gb');
  assert.deepEqual(appDetail(appId).keywords_by_country, { us: 1 }, 'removing a country removes its keywords');
});

test('Claude context is compact and respects the review budget', () => {
  const appId = q.apps().find((a) => a.name === 'Test App').id;
  const ios = q.listingFor(appId, 'ios').id;
  for (let i = 0; i < 30; i++) {
    q.insertReview(ios, 'us', { review_id: `r${i}`, rating: (i % 5) + 1, title: 'T', body: i < 5 ? 'same text' : `review number ${i} `.repeat(20), version: '1.0', reviewed_at: new Date(Date.now() - i * 3600e3).toISOString() });
  }
  const ctx = ai.buildContext(appId, { store: 'ios', country: 'us' }, { reviews: { max: 100, chars: 100, budget: 1000, lowFirst: true } });
  assert.ok(!('installs' in ctx.app), 'empty fields are dropped');
  assert.equal(ctx.app.description, 'A test app', 'whitespace is collapsed');
  assert.ok(ctx.reviews.every((r) => r.text.length <= 100));
  assert.ok(ctx.reviews.reduce((s, r) => s + r.text.length, 0) <= 1000);
  assert.equal(ctx.reviews.filter((r) => r.text.includes('same text')).length, 1, 'duplicates are removed');
  assert.ok(ctx.reviews[0].rating <= 3, 'low ratings come first when lowFirst');

  const text = ai.contextText(ctx);
  assert.match(text, /^APP: Test App \| App Store US/);
  assert.match(text, /KEYWORDS \(term\|rank\|rank 7d ago\|pop\|diff\):\ntest game\|7\|-\|-\|40/);
});

test('keyword ideas: phrases from store text', () => {
  const p = tracker.phrasesIn('Couple Games: 2 Player Games for You\nThe best truth or dare. Truth or dare night!');
  assert.ok(p.has('couple games'));
  assert.ok(p.has('2 player games'));
  assert.equal(p.get('truth or dare'), 2);
  assert.ok(!p.has('games 2 player'), 'phrases stop at punctuation');
  assert.ok(!p.has('games for you') && !p.has('the best'), 'no stop-word edges');
  assert.ok(!p.has('games') && !p.has('free couple'), 'generic words never stand alone or lead');
});

test('front-end script parses', () => {
  const r = spawnSync(process.execPath, ['--check', 'public/app.js'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

test('server starts and answers /api/status', async () => {
  const port = 40000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.js'], {
    env: { ...process.env, PORT: String(port), ASO_REFRESH_HOURS: '0', ASO_DB_PATH: path.join(tmp, 'server.db') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    let body;
    for (let i = 0; i < 50 && !body; i++) {
      await new Promise((r) => setTimeout(r, 200));
      body = await fetch(`http://127.0.0.1:${port}/api/status`).then((r) => r.json()).catch(() => null);
    }
    assert.ok(body, 'server did not respond');
    assert.equal(body.refresh.running, false);
    assert.deepEqual(await fetch(`http://127.0.0.1:${port}/api/apps`).then((r) => r.json()), []);
    // Google is optional: off by default, and a stray sign-in link just leads home.
    assert.equal(body.google.connected, false);
    const back = await fetch(`http://127.0.0.1:${port}/?state=made-up&code=x`, { redirect: 'manual' });
    assert.deepEqual([back.status, back.headers.get('location')], [302, '/#/']);
    assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 200);
  } finally {
    child.kill();
  }
});

test('listing rules: keyword field cleanup and checks', async () => {
  const { normalizeKeywordField, checkListing, fitText } = await import('../src/listing.js');
  const k = normalizeKeywordField('Couple, games, date night,party, quiz,quiz,  trivia ', { title: 'Couple Games', subtitle: 'Date Night Fun', limit: 20 });
  assert.equal(k.value, 'party,quiz,trivia');
  assert.deepEqual(k.removed, ['couple', 'games', 'date night']);
  const k2 = normalizeKeywordField('aaaaaaaaaa,bbbbbbbbbb,cccccccccc', { limit: 21 });
  assert.equal(k2.value, 'aaaaaaaaaa,bbbbbbbbbb');
  assert.deepEqual(k2.dropped, ['cccccccccc']);

  const [title, short] = checkListing('android', { title: 'BEST Couple Games 🎉 for Two Players!', short_description: 'Play Mellova-style games' }, { competitorNames: ['Mellova: Couples Games'] });
  assert.ok(title.issues.some((i) => i.level === 'error' && /over/.test(i.text)));
  assert.ok(title.issues.some((i) => /Emojis/.test(i.text)));
  assert.ok(title.issues.some((i) => /claims/.test(i.text)));
  assert.ok(short.issues.some((i) => /competitor/.test(i.text)));
  const [ok] = checkListing('ios', { title: 'Couple Games: 2 Player' });
  assert.deepEqual(ok.issues, []);

  assert.ok(fitText('One sentence here. Two sentence here. Three.', 30).length <= 30);
});

test('difficulty is relative to your own app', () => {
  const { difficultyScore } = tracker;
  const top = (ratingCount, rating = 4.5, n = 10) => Array.from({ length: n }, () => ({ ratingCount, rating }));
  const me = (ratingCount, rating = 4.5) => ({ ratingCount, rating });

  assert.equal(difficultyScore(top(1000), me(1000)), 50); // evenly matched
  assert.equal(difficultyScore(top(100000), me(1000)), 90); // they have 100x more ratings
  assert.equal(difficultyScore(top(9), me(999)), 10); // they have 100x fewer
  // The same top 10 is harder for a small app than a big one.
  assert.ok(difficultyScore(top(5000), me(50)) > difficultyScore(top(5000), me(50000)));
  // Better-rated rivals are a bit harder; a thin market is easier.
  assert.ok(difficultyScore(top(1000, 4.9), me(1000, 4.0)) > difficultyScore(top(1000, 4.0), me(1000, 4.0)));
  assert.equal(difficultyScore(top(1000, 4.5, 5), me(1000)), 25);
  assert.equal(difficultyScore([], me(1000)), 0);
  // No rating count for your listing yet: absolute market strength.
  assert.equal(difficultyScore(top(99999, 5)), 100);
});
