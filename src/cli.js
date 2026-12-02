// Command-line helpers, handy for cron / Task Scheduler:
//   npm run refresh     refresh every app, platform, country, keyword and review
//   npm run report      print keyword ranks per app / platform / country
import { q } from './db.js';
import * as tracker from './tracker.js';

const cmd = process.argv[2] || 'refresh';

if (cmd === 'refresh') {
  const t = Date.now();
  const r = await tracker.refreshAll();
  console.log(`Refreshed ${r.apps} app(s) in ${Math.round((Date.now() - t) / 1000)}s`);
  if (r.errors.length) console.log(`${r.errors.length} error(s):\n  ${r.errors.join('\n  ')}`);
} else if (cmd === 'report') {
  for (const app of q.apps()) {
    const markets = q.markets(app.id);
    for (const l of q.listings(app.id)) {
      for (const c of markets) {
        const s = q.latestListingSnapshot(l.id, c);
        console.log(`\n${app.name}  [${tracker.STORE_NAMES[l.store]} · ${c.toUpperCase()}]  ★${s?.rating?.toFixed(2) ?? '-'} (${s?.rating_count ?? '-'} ratings)`);
        const kws = q.keywords(app.id, c, l.id, l.store);
        if (!kws.length) console.log('  (no keywords)');
        for (const k of kws) {
          const delta = k.rank_7d_at ? (k.rank_7d ?? 999) - (k.rank ?? 999) : 0;
          const d = delta ? (delta > 0 ? `▲${delta > 900 ? 'new' : delta}` : `▼${delta < -900 ? 'out' : -delta}`) : '';
          console.log(`  ${String(k.rank ?? '-').padStart(4)}  ${d.padEnd(5)} ${k.term}  (pop ${k.popularity ?? '?'}, diff ${k.difficulty ?? '?'})`);
        }
      }
    }
  }
} else {
  console.log('Usage: node src/cli.js [refresh|report]');
  process.exit(1);
}
