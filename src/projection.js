// Projects a daily number (new users, ad revenue…) a few weeks ahead.
//
// Deliberately simple: the recent level, the usual weekday pattern and, only if
// it would have done better on your own past, the recent trend, fading out. The
// range isn't theory either: the same method is replayed on earlier weeks and
// the range is how far off it was. Pure functions, no database.

const TRAIN = 28;      // days needed before a projection can be made
const REPLAYS = 21;    // and at least this many days of replays to know how far off it gets
const HISTORY = 180;   // older than this says little about next month
const SETTLING = 3;    // Google is still adjusting the last days, so they don't steer it

const sum = (a) => a.reduce((t, v) => t + v, 0);
const mean = (a) => (a.length ? sum(a) / a.length : 0);
const quantile = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]; };

/** Days of numbers needed for a projection of `horizon` days. */
export const daysNeeded = (horizon) => TRAIN + horizon + REPLAYS;

/**
 * Change per day over the last weeks: the median slope between every pair of weeks.
 * A one-off jump (a new subtitle, being featured) moves few of the pairs, so unlike
 * steady growth it isn't mistaken for a trend that carries on.
 */
function trend(weeks) {
  const slopes = weeks.flatMap((a, i) => weeks.slice(i + 1).map((b, j) => (b - a) / (7 * (j + 1)))).sort((x, y) => x - y);
  const mid = slopes.length / 2;
  return (slopes[Math.floor(mid)] + slopes[Math.ceil(mid) - 1]) / 2;
}

/** Averages of the last full weeks (up to 8), oldest first. */
function weekly(v) {
  const n = Math.floor(Math.min(v.length, 56) / 7);
  return Array.from({ length: n }, (_, w) => mean(v.slice(v.length - (n - w) * 7).slice(0, 7)));
}

/**
 * How each of the 7 days after `v` usually compares with the average day (they repeat from there).
 * Pulled towards 1 when there are few weeks to go by.
 */
function weekdays(v) {
  const weeks = weekly(v).length, whole = v.slice(-weeks * 7), all = mean(whole);
  return Array.from({ length: 7 }, (_, d) => (all ? (mean(whole.filter((_, i) => i % 7 === d)) / all * weeks + 1) / (weeks + 1) : 1));
}

/** The next `h` days after `v`, with a fading trend or without one. */
function extend(v, h, withTrend) {
  const weekday = weekdays(v);
  const now = mean(v.slice(-14));
  const slope = withTrend ? trend(weekly(v)) : 0;
  const FADE = 0.97; // a trend rarely runs on for ever: by four weeks out it's under half as steep
  let level = now + slope * 6.5; // the 14-day average sits 6.5 days back
  let step = slope;
  return Array.from({ length: h }, (_, i) => {
    step *= FADE;
    level += step;
    return Math.max(0, level * weekday[i % 7]);
  });
}

/** Replay the method on past days: how far off each lead day, and the total over `h` days, turned out. */
function replay(v, h, withTrend) {
  const totals = [], byWeek = Array.from({ length: Math.ceil(h / 7) }, () => []);
  for (let at = TRAIN; at + h <= v.length; at += 3) {
    const guess = extend(v.slice(0, at), h, withTrend);
    const total = sum(guess);
    if (!total) continue;
    totals.push(Math.abs(sum(v.slice(at, at + h)) - total) / total);
    guess.forEach((g, i) => { if (g) byWeek[Math.floor(i / 7)].push(Math.abs(v[at + i] - g) / g); });
  }
  return { totals, byWeek };
}

/**
 * Project `values` (one per day, oldest first) `horizon` days past the end.
 * → { daily: [{ value, low, high }], total: { value, low, high }, shift? }
 * or { missing: days } when there isn't enough history, or { erratic: true }
 * when past projections would have been off by more than the number itself.
 */
export function project(values, horizon) {
  const start = values.findIndex((x) => x > 0); // the app may be new, or new in this country
  const known = start < 0 ? [] : values.slice(start).slice(-HISTORY);
  const v = known.slice(0, -SETTLING);
  const missing = daysNeeded(horizon) - v.length;
  if (missing > 0) return { missing };
  if (!sum(v.slice(-TRAIN))) return { erratic: true };

  const h = horizon + SETTLING; // starts at the last settled day, so step over the ones being adjusted
  const tried = [false, true].map((withTrend) => ({ withTrend, ...replay(v, horizon, withTrend) }));
  // The trend has to earn its place: clearly better on the past, not just by luck.
  const best = mean(tried[1].totals) < mean(tried[0].totals) * 0.9 ? tried[1] : tried[0];
  const off = quantile(best.totals, 0.8);
  if (!(off < 1)) return { erratic: true };

  const daily = extend(v, h, best.withTrend).slice(SETTLING);
  // Later weeks are never surer than earlier ones; days in between are blended.
  const weeks = best.byWeek.map((e) => quantile(e, 0.8) ?? 1).map((_, i, a) => Math.max(...a.slice(0, i + 1)));
  const offOn = (i) => { const w = Math.max(0, Math.min(weeks.length - 1, (i - 3) / 7)), a = Math.floor(w); return weeks[a] + ((weeks[a + 1] ?? weeks[a]) - weeks[a]) * (w - a); };
  // Nobody knows yet whether a recent jump will last, and the replays may never have seen one. So the
  // range always takes in both ends: falling back to the usual level (the middle one of the last 8 weeks,
  // brought up to date with the trend) and holding at the level of the last few days.
  const value = sum(daily);
  if (!value) return { erratic: true };
  const now = mean(v.slice(-14)), averages = weekly(v), slope = best.withTrend ? trend(averages) : 0;
  const usual = quantile(averages.map((a, i) => a + slope * 7 * (averages.length - 1.5 - i)), 0.5);
  const weekday = weekdays(v);
  const latest = (end) => mean(Array.from({ length: 5 }, (_, i) => known[v.length + end - 1 - i] / Math.max(0.2, weekday[(end + 34 - i) % 7])));
  // Days Google is still filling in can show a rise but not a drop.
  const levels = [usual, latest(0), Math.max(latest(0), latest(SETTLING))].map((l) => 1 + ((l - now) * horizon) / value);
  const low = Math.max(0, Math.min(1, ...levels) * (1 - off)), high = Math.max(1, ...levels) * (1 + off);
  return {
    daily: daily.map((d, i) => ({ value: d, low: d * Math.max(0, Math.min(low, 1 - offOn(i))), high: d * Math.max(high, 1 + offOn(i)) })),
    total: { value, low: value * low, high: value * high },
    // Set when the last few days are clearly off the usual level, which is what makes the range wide.
    ...(Math.abs(latest(0) / usual - 1) > Math.max(0.15, 1.5 * off) ? { shift: latest(0) > usual ? 'up' : 'down' } : {}),
  };
}
