import assert from 'node:assert/strict';
import { describeCurve, forecastCycleScores, forecastHit, forecastLossComparisons, forecastTotals } from '../labs/forecast.js';

const cycle = '2026-12-06T12:00:00Z';
const row = {
  status: 'scored', baseline_g: 600, forecast_loss_g: 12, forecast_g: 588, actual_g: 590,
  error_g: 2, forecast_min_g: 585, forecast_max_g: 591, cycle_at: cycle, phase: 1
};
const original = [{phase: 1, loss_g: 14}];
assert.deepEqual(forecastTotals([row, {...row, status: 'interrupted'}, {...row, status: 'pending', actual_g: null}], original), {
  count: 1, predicted: 12, actual: 10, absError: 2, hits: 1, inRange: 1, ranged: 1,
  benchmarkCount: 1, benchmarkError: 4, modelErrorOnBenchmarkDays: 2
});
assert.equal(forecastHit({...row, error_g: '-2.7'}), true);
assert.equal(forecastHit({...row, error_g: '2.70001', forecast_max_g: 600}), false);
assert.equal(forecastHit({...row, status: 'pending', error_g: null}), false);
const nextCycle = '2026-12-13T12:00:00Z';
const cycles = forecastCycleScores([
  row, {...row, cycle_at: nextCycle, error_g: 4}, {...row, status: 'interrupted', cycle_at: nextCycle}
], original);
assert.deepEqual(cycles.map(c => [c.start, c.count, c.hits]), [[nextCycle, 1, 0], [cycle, 1, 1]]);
assert.match(describeCurve([{phase: 3, cycles: 2, loss_g: 5.1}]), /Day 8 onward 5.10 g\/day · 2 new cycles/);

const daily = (day, fields = {}) => ({...row, target_at: `2026-12-${day}T19:21Z`, ...fields});
const comparisons = forecastLossComparisons([
  daily('14', {actual_g: 587, error_g: -1}),
  daily('11'),
  daily('12', {status: 'interrupted', actual_g: 620}),
  daily('15', {status: 'pending', actual_g: null}),
  daily('13', {actual_g: 592, error_g: 4})
]);
assert.deepEqual(comparisons.map(({predictedLoss, actualLoss, difference, accuracyChange}) =>
  [predictedLoss, actualLoss, difference, accuracyChange]), [
  [12, null, null, null],
  [12, 13, 1, 3],
  [12, 8, -4, -2],
  [12, null, null, null],
  [12, 10, -2, null]
]);
