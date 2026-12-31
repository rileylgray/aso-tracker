// The arithmetic Claude's projections start from, on made-up apps. No database, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { project, daysNeeded, spreadWeeks } from '../src/projection.js';

// Repeatable "random" numbers, so a run can't fail by luck.
function noise(seed) {
  let s = seed;
  const next = () => { s = (s * 1664525 + 1013904223) % 4294967296; return (s + 1) / 4294967297; };
  return (size) => 1 + size * Math.sqrt(-2 * Math.log(next())) * Math.cos(2 * Math.PI * next());
}
const WEEK = [1.3, 1.2, 1, 0.9, 0.8, 0.8, 1];
const days = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const sum = (a) => a.reduce((t, v) => t + v, 0);
const near = (a, b, within, what) => assert.ok(Math.abs(a / b - 1) <= within, `${what}: ${a} is not within ${within * 100}% of ${b}`);

test('a steady app keeps its level and weekday pattern', () => {
  const p = project(days(180, (i) => 100 * WEEK[i % 7]), 28);
  near(p.total.value, 2800, 0.01, 'total');
  assert.equal(p.daily.length, 28);
  p.daily.forEach((d, i) => near(d, 100 * WEEK[(180 + i) % 7], 0.05, `day ${i}`));
});

test('steady growth and decline carry on, better than repeating the last 28 days', () => {
  for (const rate of [0.005, -0.005]) {
    const all = days(208, (i) => 100 * Math.exp(rate * i) * WEEK[i % 7]), real = sum(all.slice(180));
    const p = project(all.slice(0, 180), 28);
    near(p.total.value, real, 0.05, 'total');
    assert.ok(Math.abs(p.total.value - real) < Math.abs(sum(all.slice(152, 180)) - real) / 2);
    assert.ok(p.total.low <= real && real <= p.total.high);
  }
});

test('a one-off jump is not projected as growth, and the range covers it lasting or not', () => {
  const rand = noise(3);
  const p = project(days(180, (i) => (i >= 165 ? 150 : 100) * WEEK[i % 7] * rand(0.05)), 28);
  assert.ok(p.total.value < 1.05 * 28 * 150, 'does not run past the new level');
  assert.ok(p.total.low < 1.05 * 28 * 100, 'reaches down to the usual level');
  assert.ok(p.total.high > 28 * 150, 'reaches up to the new level');
});

test('ranges keep their promise: about 4 in 5 real totals land inside', () => {
  const rand = noise(7);
  let inside = 0;
  for (let app = 0; app < 60; app++) {
    let level = 100;
    const all = days(208, (i) => { level *= rand(0.03); return level * WEEK[i % 7]; });
    const { total } = project(all.slice(0, 180), 28), real = sum(all.slice(180));
    if (real >= total.low && real <= total.high) inside++;
  }
  assert.ok(inside >= 45, `${inside} of 60 inside`);
});

test('says how long to wait instead of guessing from little', () => {
  const need = daysNeeded(28) + 3; // the last 3 days are still settling
  assert.deepEqual(project(days(need - 10, () => 5), 28), { missing: 10 });
  assert.ok(project(days(need, () => 5), 28).total);
  // Days before the first number don't count: the app wasn't there yet.
  assert.deepEqual(project([...days(150, () => 0), ...days(need - 10, () => 5)], 28), { missing: 10 });
  assert.ok(project(days(180, () => 0), 28).missing);
});

test('half-counted last days don\'t drag the projection down, and stopped or wild numbers are refused', () => {
  const p = project(days(180, (i) => (i >= 177 ? 20 : 100)), 28);
  near(p.total.value, 2800, 0.01, 'total');
  assert.deepEqual(project(days(180, (i) => (i < 120 ? 50 : 0)), 28), { erratic: true });
  assert.deepEqual(project(days(180, (i) => (i < 160 ? 50 : 0)), 28), { erratic: true });
});

test('weekly totals are spread over the days with the app\'s own weekday pattern', () => {
  const daily = spreadWeeks(days(180, (i) => 100 * WEEK[i % 7]), [700, 1400, 0, 700]);
  assert.equal(daily.length, 28);
  [700, 1400, 0, 700].forEach((t, w) => assert.ok(Math.abs(sum(daily.slice(w * 7, w * 7 + 7)) - t) < 1e-6));
  daily.slice(0, 7).forEach((d, i) => near(d, 100 * WEEK[(180 + i) % 7], 0.05, `day ${i}`));
  assert.ok(spreadWeeks(days(14, () => 1), [7, 7, 7, 7]).every((d) => Math.abs(d - 1) < 1e-6), 'two weeks is enough');
});
