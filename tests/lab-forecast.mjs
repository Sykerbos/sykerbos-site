import assert from 'node:assert/strict';
import { describeCurve, forecastTotals } from '../labs/forecast.js';

const row = {
  status: 'scored', baseline_g: 600, forecast_loss_g: 12, forecast_g: 588, actual_g: 590,
  error_g: 2, forecast_min_g: 585, forecast_max_g: 591
};
assert.deepEqual(forecastTotals([row, {...row, status: 'interrupted'}, {...row, status: 'pending', actual_g: null}]), {
  count: 1, predicted: 12, actual: 10, absError: 2, inRange: 1, ranged: 1
});
assert.match(describeCurve([{phase: 3, cycles: 2, loss_g: 5.1}]), /Day 8 onward 5.10 g\/day · 2 new cycles/);
