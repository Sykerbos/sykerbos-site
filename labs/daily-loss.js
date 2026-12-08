import { DAY, GAP, HOUR, fromLocal, localInput } from './research.js';

export function weightLoss(model, start, end) {
  const {points, events} = model;
  if (events.some(e => e.kind === 'irrigation' && e.point.t > start - 2 * HOUR && e.point.t <= end)) {
    return {reason: 'Irrigation or settling'};
  }
  const first = points.findLastIndex(p => p.t <= start);
  const last = points.findIndex(p => p.t >= end);
  if (first < 0 || last <= first) return {reason: 'Missing readings'};
  const window = points.slice(first, last + 1);
  if (window.some(p => p.flag)) return {reason: 'Disturbed readings'};
  if (window.some((p, i) => i > 0 && p.breakBefore)) return {reason: 'Recording gap or run change'};
  if (window.some(p => p.w === null)) return {reason: 'Missing weight'};

  function interpolate(a, b, time) {
    if (b.t - a.t > GAP) return null;
    return a.w + (b.w - a.w) * (time - a.t) / (b.t - a.t);
  }
  const startWeight = window[0].t === start ? window[0].w : interpolate(window[0], window[1], start);
  const endWeight = window.at(-1).t === end ? window.at(-1).w : interpolate(window.at(-2), window.at(-1), end);
  if (startWeight === null || endWeight === null) return {reason: 'Missing readings'};
  return {grams: startWeight - endWeight};
}

export function completedDays(model, range, now = Date.now()) {
  const end = Math.min(now, range.end);
  const date = localInput(end).slice(0, 10);
  const midnight = Date.parse(date + 'T00:00Z');
  const days = [];
  for (let i = 1; i <= 7; i++) {
    const startDate = new Date(midnight - i * DAY).toISOString().slice(0, 10);
    const endDate = new Date(midnight - (i - 1) * DAY).toISOString().slice(0, 10);
    const start = fromLocal(startDate + 'T00:00');
    if (start < range.start) break;
    const stop = fromLocal(endDate + 'T00:00');
    days.push({start, ...weightLoss(model, start, stop)});
  }
  return days;
}
