// Lines up your Firebase / AdMob numbers with your keyword ranks for one
// listing in one country. Everything works with either source on its own:
// `sources` says which ones this listing has, and callers show only those.
import { q, METRICS } from './db.js';
import { addDays, yesterday, status, currency } from './google.js';
import { project, sinceStart, spreadWeeks } from './projection.js';

/** This listing's sources that have any numbers, and the last day they all cover. */
function coverage(listingId) {
  const links = q.googleLinks(listingId)
    .map((l) => ({ ...l, first: l.external_id && l.synced_to ? q.firstMetricDay(listingId, l.source) : null }))
    .filter((l) => l.first);
  return {
    sources: Object.keys(METRICS).filter((s) => links.some((l) => l.source === s)),
    to: links.map((l) => l.synced_to).sort()[0],
    first: Object.fromEntries(links.map((l) => [l.source, l.first])),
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

/** How many keywords ranked in the top 10 on each day; null before the first check. */
function top10ByDay(listingId, country, days) {
  const first = q.firstRankDay(listingId, country);
  // Start earlier so a day without a check uses the last known rank.
  const checks = q.rankChecks(listingId, country, addDays(days[0], -30));
  const latest = new Map();
  let i = 0;
  const counts = days.map((day) => {
    for (; i < checks.length && checks[i].date <= day; i++) latest.set(checks[i].keyword_id, checks[i].rank);
    if (!first || day < first) return null;
    return [...latest.values()].filter((r) => r && r <= 10).length;
  });
  return { first, counts };
}

/** Name, subtitle, description and version changes, one label per day. */
function listingChanges(listing, country, from, to) {
  const fields = {
    version: (v) => `Version ${v}`, title: () => 'Name changed',
    subtitle: () => (listing.store === 'ios' ? 'Subtitle changed' : 'Short description changed'),
    description: () => 'Description changed',
  };
  const last = {};
  const byDay = new Map();
  for (const s of q.listingSnapshots(listing.id, country, 2000).reverse()) {
    const day = s.fetched_at.slice(0, 10);
    for (const [f, label] of Object.entries(fields)) {
      if (s[f] == null) continue; // a failed subtitle fetch isn't a change
      if (last[f] != null && last[f] !== s[f] && day >= from && day <= to) byDay.set(day, [...(byDay.get(day) || []), label(s[f])]);
      last[f] = s[f];
    }
  }
  return [...byDay].map(([date, labels]) => ({ date, label: labels.join(', ') }));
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
function projectionInput(listing, country, { sources, to, first }) {
  const from = addDays(to, 1 - 26 * 7);
  const dates = Array.from({ length: 26 * 7 }, (_, i) => addDays(from, i));
  const rows = new Map(q.dailyMetrics(listing.id, country, from, to).map((r) => [r.date, r]));
  const values = Object.fromEntries(Object.entries(PROJECTED).filter(([, f]) => sources.some((s) => METRICS[s].includes(f.col)))
    .map(([k, f]) => [k, dates.map((d) => rows.get(d)?.[f.col] ?? 0)]));
  const missing = projectedFigures(sources).map((k) => [k, MIN_DAYS - sinceStart(values[k]).length]);
  return {
    to, first, dates, values,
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
  return { ready, wait, outdated, saved: current ? { result, run: { created_at: run.created_at, input_tokens: run.input_tokens, output_tokens: run.output_tokens } } : null };
}

/** The numbers for one projection, or an error that says why there can't be one yet. */
export function projectionData(listing, country) {
  const cover = coverage(listing.id);
  if (!cover.sources.length) throw new Error('There are no Firebase or AdMob numbers to project from yet.');
  const data = projectionInput(listing, country, cover);
  if (data.outdated) throw new Error(`Google's numbers stop at ${data.to}. Refresh first, then project.`);
  if (!data.ready.length) throw new Error(`Projections need ${MIN_DAYS} days of numbers. Try again in ${Math.min(...Object.values(data.wait))} days.`);
  return { ...data, listing, country, currency: currency() };
}

/** Those numbers as compact tables: 26 weeks, the last 28 days, listing changes and a calculated starting point. */
export function projectionTable({ listing, country, to, dates, values, ready, currency: cur }) {
  const keys = Object.keys(values);
  const name = (k) => `${PROJECTED[k].label}${PROJECTED[k].average ? ' (daily average)' : k === 'revenue' ? ` ${cur}` : ''}`;
  const show = (k, v) => v.toFixed(PROJECTED[k].dp);
  const per = (k, a) => show(k, sum(a) / (PROJECTED[k].average ? a.length : 1));
  const top10 = top10ByDay(listing.id, country, dates).counts;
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
  return `PER WEEK, oldest first (week ending|${keys.map(name).join('|')}|keywords in top 10):
${weeks.map((i) => [dates[i + 6], ...keys.map((k) => per(k, values[k].slice(i, i + 7))), top10[i + 6] ?? '-'].join('|')).join('\n')}

LAST 28 DAYS (date|${ready.map((k) => PROJECTED[k].label).join('|')}):
${dates.slice(-AHEAD).map((d, i) => [`${d} ${weekday(d)}`, ...ready.map((k) => show(k, values[k].at(i - AHEAD)))].join('|')).join('\n')}

LISTING CHANGES: ${changes.length ? changes.map((c) => `${c.date} ${c.label}`).join('; ') : 'none seen'}

SIMPLE CALCULATION for the next 28 days (figure|week 1|week 2|week 3|week 4|28 days|low|high):
${calculated.join('\n')}`;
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
  return { to, currency: cur, figures, why: String(out.why || ''), watch: (Array.isArray(out.watch) ? out.watch : []).slice(0, 3).map(String) };
}

/** Everything the Performance tab shows. `sources` is empty when there's nothing to show yet. */
export function performance(listing, country, days = 28) {
  const { sources, to, first } = coverage(listing.id);
  if (!sources.length) return { sources };
  const from = addDays(to, 1 - days);
  const before = addDays(from, -days);
  const dates = Array.from({ length: days }, (_, i) => addDays(from, i));

  const rows = new Map(q.dailyMetrics(listing.id, country, from, to).map((r) => [r.date, r]));
  const cols = sources.flatMap((s) => METRICS[s]);
  const ranks = top10ByDay(listing.id, country, dates);
  const series = dates.map((date, i) => ({ date, top10: ranks.counts[i], ...Object.fromEntries(cols.map((c) => [c, rows.get(date)?.[c] ?? 0])) }));

  const now = q.metricTotals(listing.id, from, to);
  const pick = (list) => list.find((r) => r.country === country);
  // Only compare with a period the source fully covers (a week's grace for quiet starts).
  const comparable = sources.filter((s) => first[s] <= addDays(before, 7));
  const markets = q.markets(listing.app_id);
  const main = sources.includes('admob') ? 'revenue' : 'new_users';
  const countries = now.filter((r) => r.country !== 'zz' && cols.some((c) => r[c])).sort((a, b) => b[main] - a[main])
    .map((r, i) => ({ country: r.country, position: i + 1, tracked: markets.includes(r.country), ...figures(r, days, sources) }))
    .filter((r) => r.position <= 10 || r.tracked);
  for (const r of countries) {
    if (!r.tracked) continue;
    const kws = q.keywords(listing.app_id, r.country, listing.id, listing.store);
    Object.assign(r, { keywords: kws.length, top10: kws.filter((k) => k.rank && k.rank <= 10).length });
  }
  return {
    sources, from, to, days, currency: currency(), main,
    has_data: cols.some((c) => pick(now)?.[c]),
    totals: figures(pick(now), days, sources),
    previous: figures(pick(q.metricTotals(listing.id, before, addDays(from, -1))), days, comparable),
    rank_since: ranks.first,
    series, countries,
    changes: listingChanges(listing, country, from, to),
    projection: projectionState(listing, country, { sources, to, first }),
  };
}

/** New users and ad revenue per country over the last 28 days, or null without Google. For the overview. */
export function recentNumbers(listing) {
  if (!status().connected) return null;
  const { sources, to } = coverage(listing.id);
  if (!sources.length) return null;
  const sums = new Map(q.metricTotals(listing.id, addDays(to, -27), to).map((r) => [r.country, r]));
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
