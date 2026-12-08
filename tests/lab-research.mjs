import assert from 'node:assert/strict';
import { analyze, dateRange, fromLocal, nearestOutcome, HOUR } from '../labs/research.js';

const start = Date.parse('2025-10-31T12:00:00Z');
const reading = (i, weight, run = 'TEST') => ({
  id: i,
  measured_at: new Date(start + i * HOUR / 3).toISOString(),
  weight_g: weight,
  temperature_c: 21,
  run_id: run
});

const disturbance = analyze(
  [490, 490, 490, 490, 490, 6000, 3400, 1650, 605, 604, 602, 600, 599, 597].map((w, i) => reading(i, w))
);
assert.deepEqual(disturbance.points.filter(p => p.flag).map(p => p.w), [6000, 3400, 1650]);
assert.equal(disturbance.events.length, 1);
assert.equal(disturbance.events[0].kind, 'disturbance');
assert.equal(disturbance.events[0].count, 3);
assert.equal(nearestOutcome(disturbance.points, start + 6 * HOUR / 3).w, 490);

const drydown = Array.from({length: 110}, (_, i) => reading(i, 550 - i * .2 + (i > 1 ? 45 : 0)));
const analysis = analyze(drydown);
assert.equal(analysis.cycles.length, 1);
assert.equal(analysis.cycles[0].status, 'Open');
assert.ok(Math.abs(analysis.currentRate - 14.4) < .001);
assert.ok(analysis.pairs.length >= 5);
assert.equal(analysis.r, null);
const interrupted = analyze([...drydown, reading(125, 542)]);
assert.equal(interrupted.cycles[0].status, 'Interrupted');
assert.equal(interrupted.currentRate, null);
assert.equal(interrupted.events.at(-1).title, 'Recording gap');
assert.equal(nearestOutcome(interrupted.points, start + 5 * 24 * HOUR), null);

const fallBack = dateRange('2025-11-02', '2025-11-02');
assert.equal(fallBack.end - fallBack.start, 25 * HOUR);
assert.ok(Number.isNaN(fromLocal('2025-03-09T02:30')));
assert.equal(dateRange('2025-11-02', '2025-11-01'), null);
