// Command-line helpers, handy for cron / Task Scheduler:
//   npm run refresh            refresh every app, keyword and review
//   node src/cli.js report     print a keyword rank summary
import { q } from './db.js';
import * as tracker from './tracker.js';

const cmd = process.argv[2] || 'refresh';

if (cmd === 'refresh') {
  const t = Date.now();
  const r = await tracker.refreshAll();
  console.log(`Refreshed ${r.apps} app(s) in ${Math.round((Date.now() - t) / 1000)}s`);
  if (r.errors.length) console.log(`${r.errors.length} error(s):\n  ${r.errors.join('\n  ')}`);
} else if (cmd === 'report') {
  for (const app of q.listApps()) {
    console.log(`\n${app.name}  [${app.store} · ${app.country.toUpperCase()}]  ★${app.rating?.toFixed(2) ?? '-'} (${app.rating_count ?? 0})`);
    for (const k of q.keywords(app.id)) {
      const delta = k.rank && k.rank_7d ? k.rank_7d - k.rank : null;
      console.log(`  ${String(k.rank ?? '-').padStart(4)}  ${delta ? (delta > 0 ? `▲${delta}` : `▼${-delta}`).padEnd(5) : '     '} ${k.term}  (pop ${k.popularity ?? '?'}, diff ${k.difficulty ?? '?'})`);
    }
  }
} else {
  console.log('Usage: node src/cli.js [refresh|report]');
  process.exit(1);
}
