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

const review = (first, last, classification) => ({
  event_at: first.measured_at, through_at: last.measured_at, classification
});
const cover = Array.from({length: 40}, (_, i) => reading(i, 600 - i * .1 + (i >= 8 ? 5 : 0)));
const covered = analyze(cover, [review(cover[8], cover[8], 'disturbance')]);
assert.equal(covered.events[0].title, 'Confirmed disturbance');
assert.deepEqual(covered.points.filter(p => p.flag).map(p => p.id), [8]);
assert.notEqual(nearestOutcome(covered.points, covered.points[8].t).id, 8);
assert.equal(analyze(cover).events.length, 0);
const smallIrrigation = analyze(cover, [review(cover[8], cover[8], 'irrigation')]);
assert.equal(smallIrrigation.events[0].kind, 'irrigation');
assert.equal(smallIrrigation.cycles[0].start.id, 8);
const mislabeled = analyze(drydown, [review(drydown[2], drydown[3], 'disturbance')]);
assert.deepEqual(mislabeled.points.filter(p => p.flag).map(p => p.id), [2,3]);
assert.equal(mislabeled.cycles.length, 0);
