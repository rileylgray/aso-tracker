// Lines up your Firebase / AdMob numbers with your keyword ranks for one
// listing in one country. Everything works with either source on its own:
// `sources` says which ones this listing has, and callers show only those.
import { q, METRICS } from './db.js';
import { addDays, yesterday, status, currency } from './google.js';
import { project } from './projection.js';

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

// What gets projected: the daily column behind each figure. Averages are shown per day, not added up.
const PROJECTED = {
  new_users: { source: 'firebase', col: 'new_users' },
  daily_active: { source: 'firebase', col: 'active_users', average: true },
  revenue: { source: 'admob', col: 'revenue' },
  impressions: { source: 'admob', col: 'impressions' },
};
const AHEAD = 28;
const lastDayOf = (month) => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };

/**
 * The next 28 days per figure, and where the current month is heading, if things
 * carry on as they are. null when the numbers are too old to project from.
 */
function projections(listing, country, { sources, to, first }) {
  if (to < addDays(yesterday(), -3)) return null;
  const start = addDays(to, -185); // the method looks at up to 180 days
  const rows = new Map(q.dailyMetrics(listing.id, country, start, to).map((r) => [r.date, r]));
  const dates = Array.from({ length: 186 }, (_, i) => addDays(start, i));
  const month = addDays(to, 1).slice(0, 7), lastMonth = addDays(`${month}-01`, -1).slice(0, 7);
  const daysLeft = Math.round((Date.parse(lastDayOf(month)) - Date.parse(to)) / 86400e3);

  const figures = {};
  for (const [key, { source, col, average }] of Object.entries(PROJECTED)) {
    if (!sources.includes(source)) continue;
    const values = dates.map((d) => rows.get(d)?.[col] ?? 0);
    const total = (match) => dates.reduce((t, d, i) => (match(d) ? t + values[i] : t), 0);
    const p = project(values, AHEAD);
    if (!p.total) { figures[key] = p; continue; } // { missing } or { erratic }
    const per = average ? AHEAD : 1;
    figures[key] = {
      value: p.total.value / per, low: p.total.low / per, high: p.total.high / per,
      last: total((d) => d > addDays(to, -AHEAD)) / per,
      shift: p.shift, history: values.slice(-AHEAD), daily: p.daily,
    };
    const rest = average ? {} : project(values, daysLeft);
    if (rest.total) {
      const soFar = total((d) => d.startsWith(month));
      figures[key].month = {
        month, value: soFar + rest.total.value, low: soFar + rest.total.low, high: soFar + rest.total.high,
        last_month: first[source] <= `${lastMonth}-01` ? total((d) => d.startsWith(lastMonth)) : null,
      };
    }
  }
  return { days: AHEAD, history_from: addDays(to, 1 - AHEAD), figures };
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
    projection: projections(listing, country, { sources, to, first }),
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
  const next = ['new_users', 'revenue'].filter((k) => p.projection?.figures[k]?.value).map((k) => {
    const f = p.projection.figures[k];
    return `${LABELS[k][0]} ~${Math.round(f.value)} (likely ${Math.round(f.low)}-${Math.round(f.high)})`;
  });
  return `LAST 28 DAYS to ${p.to} (change vs previous 28): ${parts.join(', ')}${next.length ? `\nNEXT 28 DAYS if things carry on: ${next.join(', ')}` : ''}`;
}
