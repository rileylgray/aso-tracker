// Lines up your Firebase / AdMob numbers with your keyword ranks for one
// listing in one country, for both platforms together (`bothStores`), and for
// every country together (country = 'all', which also counts countries you don't
// track). Everything works with either source on its own: `sources` says which
// ones there are, and callers show only those.
import { q, METRICS } from './db.js';
import { addDays, yesterday, status, currency } from './google.js';
import { project, sinceStart, spreadWeeks } from './projection.js';

/** An app's listings as one, for store = 'all'. Everything here takes this or a single listing. */
export const bothStores = (listings) => ({ app_id: listings[0].app_id, store: 'all', listings });
const each = (listing) => listing.listings || [listing];
const ids = (listing) => each(listing).map((l) => l.id);

/**
 * The sources that have any numbers, the last day they all cover and the first day of each.
 * With both stores, `only` names the stores behind a source that doesn't cover all of them.
 */
function coverage(listing) {
  const links = each(listing).flatMap(({ id, store }) => q.googleLinks(id)
    .map((l) => ({ ...l, store, first: l.external_id && l.synced_to ? q.firstMetricDay(id, l.source) : null })))
    .filter((l) => l.first);
  const sources = Object.keys(METRICS).filter((s) => links.some((l) => l.source === s));
  const of = (s) => links.filter((l) => l.source === s);
  return {
    sources,
    to: links.map((l) => l.synced_to).sort()[0],
    first: Object.fromEntries(sources.map((s) => [s, of(s).map((l) => l.first).sort()[0]])),
    only: Object.fromEntries(sources.filter((s) => of(s).length < each(listing).length).map((s) => [s, of(s).map((l) => l.store)])),
  };
}

const ratio = (a, b) => (b ? a / b : null);
/** Summed columns → the figures we show. Averages are per day, so periods of any length compare. */
function figures(sum, days, sources) {
  const s = sum || {};
  return {
    ...(sources.includes('firebase') ? {
      new_users: s.new_users ?? 0,
      daily_active: (s.active_users ?? 0) / days,
      sessions_per_user: ratio(s.sessions, s.active_users),
      secs_per_user: ratio(s.engagement_secs, s.active_users),
    } : {}),
    ...(sources.includes('admob') ? {
      revenue: s.revenue ?? 0,
      impressions: s.impressions ?? 0,
      ecpm: s.impressions ? (s.revenue / s.impressions) * 1000 : null,
      match_rate: ratio(s.matched_requests, s.ad_requests),
    } : {}),
  };
}

/**
 * How many keywords ranked in the top 10 on each day; null before the first check. For 'all' countries, in the ones you
 * track together; with both stores, a keyword counts in each.
 */
function top10ByDay(listing, country, days) {
  const first = q.firstRankDay(ids(listing), country);
  // Start earlier so a day without a check uses the last known rank.
  const checks = q.rankChecks(ids(listing), country, addDays(days[0], -30));
  const latest = new Map();
  let i = 0;
  const counts = days.map((day) => {
    for (; i < checks.length && checks[i].date <= day; i++) latest.set(`${checks[i].listing_id} ${checks[i].keyword_id}`, checks[i].rank);
    if (!first || day < first) return null;
    return [...latest.values()].filter((r) => r && r <= 10).length;
  });
  return { first, counts };
}

/** Name, subtitle, description and version changes, one label per day. */
function listingChanges(listing, country, from, to) {
  if (listing.listings) {
    const found = listing.listings.flatMap((l) => listingChanges(l, country, from, to).map((c) => ({ ...c, on: l.store === 'ios' ? 'iOS' : 'Android' })));
    return [...new Set(found.map((c) => c.date))].sort().map((date) => {
      const day = found.filter((c) => c.date === date);
      const same = day.length > 1 && day.every((c) => c.label === day[0].label); // the usual release on both stores
      return { date, label: same ? day[0].label : day.map((c) => `${c.on}: ${c.label}`).join('; ') };
    });
  }
  const fields = {
    version: (v) => `Version ${v}`, title: () => 'Name changed',
    subtitle: () => (listing.store === 'ios' ? 'Subtitle changed' : 'Short description changed'),
    description: () => 'Description changed',
  };
  const byDay = new Map();
  const versions = new Set(); // a version can reach countries on different days: mark the first
  for (const c of country === 'all' ? q.markets(listing.app_id) : [country]) {
    const last = {};
    for (const s of q.listingSnapshots(listing.id, c, 2000).reverse()) {
      const day = s.fetched_at.slice(0, 10);
      for (const [f, label] of Object.entries(fields)) {
        if (s[f] == null) continue; // a failed subtitle fetch isn't a change
        if (last[f] != null && last[f] !== s[f] && day >= from && day <= to) byDay.set(day, (byDay.get(day) || new Set()).add(label(s[f])));
        last[f] = s[f];
      }
    }
  }
  return [...byDay].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, labels]) => {
    const fresh = [...labels].filter((l) => !versions.has(l));
    fresh.filter((l) => l.startsWith('Version ')).forEach((l) => versions.add(l));
    return { date, label: fresh.join(', ') };
  }).filter((c) => c.label);
}

// ---- projection: what Claude gets when you press the button, and what comes back ------

const AHEAD = 28;
const MIN_DAYS = 14; // fewer days than this say too little about a normal week
const PROJECTED = {
  new_users: { label: 'new users', col: 'new_users', dp: 0 },
  daily_active: { label: 'daily active users', col: 'active_users', dp: 0, average: true },
  revenue: { label: 'ad revenue', col: 'revenue', dp: 2 },
  impressions: { label: 'ad impressions', col: 'impressions', dp: 0 },
};
/** The two figures the tab charts for these sources (LAYOUTS in public/app.js). */
const projectedFigures = (sources) => (sources.length > 1 ? ['new_users', 'revenue'] : sources[0] === 'admob' ? ['impressions', 'revenue'] : ['new_users', 'daily_active']);
const sum = (a) => a.reduce((t, v) => t + v, 0);
const lastDayOf = (month) => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };

/** The last 26 weeks of daily numbers, and which figures have enough of them to project. */
function projectionInput(listing, country, { sources, to, first, only }) {
  const from = addDays(to, 1 - 26 * 7);
  const dates = Array.from({ length: 26 * 7 }, (_, i) => addDays(from, i));
  const rows = new Map(q.dailyTotals(ids(listing), country, from, to).map((r) => [r.date, r]));
  const values = Object.fromEntries(Object.entries(PROJECTED).filter(([, f]) => sources.some((s) => METRICS[s].includes(f.col)))
    .map(([k, f]) => [k, dates.map((d) => rows.get(d)?.[f.col] ?? 0)]));
  const missing = projectedFigures(sources).map((k) => [k, MIN_DAYS - sinceStart(values[k]).length]);
  return {
    to, first, only, dates, values,
    ready: missing.filter(([, n]) => n <= 0).map(([k]) => k),
    wait: Object.fromEntries(missing.filter(([, n]) => n > 0)),
    outdated: to < addDays(yesterday(), -3),
  };
}

/** Whether the button can be offered, and Claude's last projection while its 28 days aren't over. */
function projectionState(listing, country, cover) {
  const { ready, wait, outdated } = projectionInput(listing, country, cover);
  const run = q.lastAiRun(listing.app_id, 'projection', listing.store, country);
  const result = run && JSON.parse(run.output);
  const current = result && addDays(result.to, AHEAD) > yesterday() && Object.keys(result.figures).every((k) => cover.sources.some((s) => METRICS[s].includes(PROJECTED[k]?.col)));
  if (!current) return { ready, wait, outdated, saved: null };
  const questions = q.aiRunsAfter(run.id, listing.app_id, 'projection_ask', listing.store, country)
    .map((r) => ({ id: r.id, question: r.input, answer: r.output, created_at: r.created_at, input_tokens: r.input_tokens, output_tokens: r.output_tokens }));
  return { ready, wait, outdated, saved: { result, run: { created_at: run.created_at, input_tokens: run.input_tokens, output_tokens: run.output_tokens }, questions } };
}

/** The numbers for one projection, or an error that says why there can't be one yet. */
export function projectionData(listing, country) {
  const cover = coverage(listing);
  if (!cover.sources.length) throw new Error('There are no Firebase or AdMob numbers to project from yet.');
  const data = projectionInput(listing, country, cover);
  if (data.outdated) throw new Error(`Google's numbers stop at ${data.to}. Refresh first, then project.`);
  if (!data.ready.length) throw new Error(`Projections need ${MIN_DAYS} days of numbers. Try again in ${Math.min(...Object.values(data.wait))} days.`);
  return { ...data, listing, country, currency: currency() };
}

/** Those numbers as compact tables: 26 weeks, the last 28 days, listing changes and a calculated starting point. */
export function projectionTable({ listing, country, to, only, dates, values, ready, currency: cur }) {
  const keys = Object.keys(values);
  const name = (k) => `${PROJECTED[k].label}${PROJECTED[k].average ? ' (daily average)' : k === 'revenue' ? ` ${cur}` : ''}`;
  const show = (k, v) => v.toFixed(PROJECTED[k].dp);
  const per = (k, a) => show(k, sum(a) / (PROJECTED[k].average ? a.length : 1));
  const top10 = top10ByDay(listing, country, dates).counts;
  const partly = Object.entries(only).map(([s, stores]) => `NOTE: ${s === 'firebase' ? 'users are' : 'ad figures are'} from ${stores[0] === 'ios' ? 'the App Store' : 'Google Play'} only; the other store's aren't known.\n\n`).join('');
  const known = Math.max(...keys.map((k) => sinceStart(values[k]).length));
  const weeks = Array.from({ length: Math.floor(known / 7) }, (_, w) => dates.length - (Math.floor(known / 7) - w) * 7);
  const weekday = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
  const changes = listingChanges(listing, country, dates[0], to);
  const calculated = ready.map((k) => {
    const p = project(values[k], AHEAD);
    if (!p.total) return `${name(k)}|not enough steady history to calculate from`;
    const days = PROJECTED[k].average ? AHEAD : 1;
    return [name(k), ...[0, 7, 14, 21].map((i) => per(k, p.daily.slice(i, i + 7))), ...[p.total.value, p.total.low, p.total.high].map((v) => show(k, v / days))].join('|');
  });
  return `${partly}PER WEEK, oldest first (week ending|${keys.map(name).join('|')}|keywords in top 10):
${weeks.map((i) => [dates[i + 6], ...keys.map((k) => per(k, values[k].slice(i, i + 7))), top10[i + 6] ?? '-'].join('|')).join('\n')}

LAST 28 DAYS (date|${ready.map((k) => PROJECTED[k].label).join('|')}):
${dates.slice(-AHEAD).map((d, i) => [`${d} ${weekday(d)}`, ...ready.map((k) => show(k, values[k].at(i - AHEAD)))].join('|')).join('\n')}

LISTING CHANGES: ${changes.length ? changes.map((c) => `${c.date} ${c.label}`).join('; ') : 'none seen'}

SIMPLE CALCULATION for the next 28 days (figure|week 1|week 2|week 3|week 4|28 days|low|high):
${calculated.join('\n')}`;
}

/** What Claude gets with a question about its projection: the numbers, the projection and the last questions about it. */
export function projectionQuestionData(listing, country, question) {
  const cover = coverage(listing);
  const saved = cover.sources.length ? projectionState(listing, country, cover).saved : null;
  if (!saved) throw new Error('Make a projection first, then ask about it.');
  const earlier = saved.questions.filter((x) => x.question !== question).slice(-3);
  return { ...projectionInput(listing, country, cover), listing, country, currency: currency(), projection: saved.result, earlier };
}

export function projectionQuestionTable(data) {
  const { to, figures, why, watch, currency: cur } = data.projection;
  const short = (s) => (s.length > 500 ? `${s.slice(0, 499)}…` : s).replace(/\s+/g, ' ');
  const lines = Object.entries(figures).map(([k, f]) => {
    const { label, average, dp } = PROJECTED[k];
    const weeks = [0, 7, 14, 21].map((i) => sum(f.daily.slice(i, i + 7)) / (average ? 7 : 1));
    return [`${label}${average ? ' (daily average)' : k === 'revenue' ? ` ${cur}` : ''}`, ...[...weeks, f.value, f.low, f.high, f.last].map((v) => v.toFixed(dp))].join('|');
  });
  return `${projectionTable(data)}

PROJECTION the user is looking at, ${addDays(to, 1)} to ${addDays(to, AHEAD)} (figure|week 1|week 2|week 3|week 4|28 days|low|high|the 28 days before):
${lines.join('\n')}${why ? `\nReason given: ${why}` : ''}${watch.length ? `\nCould change it: ${watch.join('; ')}` : ''}${data.earlier.length ? `

EARLIER QUESTIONS about it:
${data.earlier.map((x) => `Q: ${short(x.question)}\nA: ${short(x.answer)}`).join('\n')}` : ''}`;
}

/** What Claude is asked for: the figures, their units and the dates. */
export const projectionAsk = ({ to, ready }) => ({
  from: addDays(to, 1), until: addDays(to, AHEAD), keys: ready,
  figures: ready.map((k) => `${k} (${PROJECTED[k].average ? 'average per day' : 'total'})`).join(', '),
});

/** Claude's weekly numbers → what the tab draws: days, 28-day total, range and how this month ends up. */
export function buildProjection({ to, first, dates, values, ready, currency: cur }, out) {
  const round = (v) => Math.round(v * 100) / 100;
  const month = addDays(to, 1).slice(0, 7), lastMonth = addDays(`${month}-01`, -1).slice(0, 7);
  const daysLeft = Math.round((Date.parse(lastDayOf(month)) - Date.parse(to)) / 86400e3);
  const inMonth = (k, m) => sum(values[k].filter((_, i) => dates[i].startsWith(m)));
  const figures = {};
  for (const k of ready) {
    const f = out.figures?.[k] || {}, { average, col } = PROJECTED[k];
    const weeks = [f.week1, f.week2, f.week3, f.week4];
    if (![...weeks, f.low, f.high].every((v) => Number.isFinite(v) && v >= 0)) throw new Error('Claude didn\'t return usable numbers. Please try again.');
    const value = sum(weeks) / (average ? 4 : 1);
    const daily = spreadWeeks(values[k], weeks.map((w) => w * (average ? 7 : 1)));
    const started = first[METRICS.firebase.includes(col) ? 'firebase' : 'admob'];
    figures[k] = {
      value: round(value), low: round(Math.min(f.low, value)), high: round(Math.max(f.high, value)),
      last: round(sum(values[k].slice(-AHEAD)) / (average ? AHEAD : 1)),
      history: values[k].slice(-AHEAD).map(round), daily: daily.map(round),
      ...(average || daysLeft > AHEAD ? {} : {
        month: { month, value: round(inMonth(k, month) + sum(daily.slice(0, daysLeft))), last_month: started <= `${lastMonth}-01` ? round(inMonth(k, lastMonth)) : null },
      }),
    };
  }
  // Claude Code isn't held to the schema and sometimes puts these inside `figures`.
  const why = out.why || out.figures.why || '', watch = out.watch || out.figures.watch;
  return { to, currency: cur, figures, why: String(why), watch: (Array.isArray(watch) ? watch : []).slice(0, 3).map(String) };
}

/** Everything the Performance tab shows. `sources` is empty when there's nothing to show yet. */
export function performance(listing, country, days = 28) {
  const cover = coverage(listing), { sources, to, first, only } = cover;
  if (!sources.length) return { sources };
  const from = addDays(to, 1 - days);
  const before = addDays(from, -days);
  const dates = Array.from({ length: days }, (_, i) => addDays(from, i));

  const rows = new Map(q.dailyTotals(ids(listing), country, from, to).map((r) => [r.date, r]));
  const cols = sources.flatMap((s) => METRICS[s]);
  const ranks = top10ByDay(listing, country, dates);
  const series = dates.map((date, i) => ({ date, top10: ranks.counts[i], ...Object.fromEntries(cols.map((c) => [c, rows.get(date)?.[c] ?? 0])) }));

  const now = q.metricTotals(ids(listing), from, to);
  const pick = (list) => (country === 'all' ? Object.fromEntries(cols.map((c) => [c, sum(list.map((r) => r[c] ?? 0))])) : list.find((r) => r.country === country));
  // Only compare with a period the source fully covers (a week's grace for quiet starts).
  const comparable = sources.filter((s) => first[s] <= addDays(before, 7));
  const markets = q.markets(listing.app_id);
  const main = sources.includes('admob') ? 'revenue' : 'new_users';
  const countries = now.filter((r) => r.country !== 'zz' && cols.some((c) => r[c])).sort((a, b) => b[main] - a[main])
    .map((r, i) => ({ country: r.country, position: i + 1, tracked: markets.includes(r.country), ...figures(r, days, sources) }))
    .filter((r) => r.position <= 10 || r.tracked);
  for (const r of countries) {
    if (!r.tracked) continue;
    const kws = each(listing).flatMap((l) => q.keywords(listing.app_id, r.country, l.id, l.store));
    Object.assign(r, { keywords: kws.length, top10: kws.filter((k) => k.rank && k.rank <= 10).length });
  }
  return {
    sources, only, from, to, days, currency: currency(), main,
    has_data: cols.some((c) => pick(now)?.[c]),
    totals: figures(pick(now), days, sources),
    previous: figures(pick(q.metricTotals(ids(listing), before, addDays(from, -1))), days, comparable),
    rank_since: ranks.first,
    series, countries,
    changes: listingChanges(listing, country, from, to),
    projection: projectionState(listing, country, cover),
  };
}

/** New users and ad revenue per country over the last 28 days, or null without Google. For the overview. */
export function recentNumbers(listing) {
  if (!status().connected) return null;
  const { sources, to } = coverage(listing);
  if (!sources.length) return null;
  const sums = new Map(q.metricTotals(ids(listing), addDays(to, -27), to).map((r) => [r.country, r]));
  return (country) => ({
    ...(sources.includes('firebase') ? { new_users_28d: sums.get(country)?.new_users ?? 0 } : {}),
    ...(sources.includes('admob') ? { ad_revenue_28d: Math.round((sums.get(country)?.revenue ?? 0) * 100) / 100 } : {}),
  });
}

const LABELS = {
  new_users: ['new users', 0], daily_active: ['daily active users', 0], revenue: ['ad revenue', 2], ecpm: ['eCPM', 2],
};
/** One short line for Claude's context, or undefined when there's nothing to say. */
export function performanceLine(listing, country) {
  if (!status().connected) return undefined;
  const p = performance(listing, country, 28);
  if (!p.has_data) return undefined;
  const parts = Object.entries(LABELS).filter(([k]) => p.totals[k] != null).map(([k, [label, dp]]) => {
    const change = p.previous[k] ? Math.round((p.totals[k] / p.previous[k] - 1) * 100) : null;
    return `${label} ${p.totals[k].toFixed(dp)}${k === 'revenue' || k === 'ecpm' ? ` ${p.currency}` : ''}${change != null ? ` (${change >= 0 ? '+' : ''}${change}%)` : ''}`;
  });
  return `LAST 28 DAYS to ${p.to} (change vs previous 28): ${parts.join(', ')}`;
}
