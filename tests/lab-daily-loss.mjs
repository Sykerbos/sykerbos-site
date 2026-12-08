import assert from 'node:assert/strict';
import { completedDays, weightLoss } from '../labs/daily-loss.js';
import { analyze, HOUR } from '../labs/research.js';

const start = Date.parse('2025-11-02T07:00Z');
const data = Array.from({ length: 55 }, (_, i) => ({
  measured_at: new Date(start - HOUR + i * HOUR / 2).toISOString(),
  weight_g: 560 - i / 4,
  run_id: 'test'
}));
const normal = analyze(data);
assert.deepEqual(weightLoss(normal, start + HOUR / 4, start + 24.25 * HOUR), {grams: 12});
assert.deepEqual(completedDays(normal, {start, end: start + 25 * HOUR}, start + 26 * HOUR), [{start, grams: 12.5}]);
const interrupted = analyze(data.filter((_, i) => i < 10 || i > 14));
assert.equal(weightLoss(interrupted, start, start + 24 * HOUR).reason, 'Recording gap or run change');
const watered = analyze(data.map((r, i) => i < 12 ? r : {...r, weight_g: r.weight_g + 35}));
assert.equal(weightLoss(watered, start, start + 24 * HOUR).reason, 'Irrigation or settling');
const shifted = analyze(data.map((r, i) => i === 12 ? {...r, weight_g: 5800} : r));
assert.equal(weightLoss(shifted, start, start + 24 * HOUR).reason, 'Disturbed readings');
assert.equal(weightLoss(normal, start, start + 48 * HOUR).reason, 'Missing readings');
