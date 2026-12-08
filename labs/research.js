import { grossWeightFault, transientWeightSpikes } from '../reading-quality.js';

export const HOUR = 3600000;
export const DAY = 24 * HOUR;
export const GAP = 90 * 60000;
export const ZONE = 'America/Vancouver';
const localParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});
export const stamp = (time, options = {dateStyle: 'medium', timeStyle: 'short'}) =>
  new Intl.DateTimeFormat('en-CA', {timeZone: ZONE, ...options}).format(time);

export function localInput(time) {
  const values = Object.fromEntries(localParts.formatToParts(time).map(part => [part.type, part.value]));
  return values.year + '-' + values.month + '-' + values.day + 'T' + values.hour + ':' + values.minute;
}

export function fromLocal(input) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(input)) return NaN;
  const naive = Date.parse(input + 'Z');
  if (!Number.isFinite(naive)) return NaN;
  let time = naive;
  for (let i = 0; i < 3; i++) {
    time += naive - Date.parse(localInput(time) + 'Z');
    if (localInput(time) === input) return time;
  }
  return NaN;
}

export function dateRange(from, through) {
  const start = fromLocal(from + 'T00:00');
  const last = Date.parse(through + 'T00:00Z');
  if (!Number.isFinite(start) || !Number.isFinite(last)) return null;
  const days = (last - Date.parse(from + 'T00:00Z')) / DAY + 1;
  if (days < 1 || days > 120) return null;
  const endDay = new Date(last + DAY).toISOString().slice(0, 10);
  return {start, end: fromLocal(endDay + 'T00:00')};
}

const numeric = value => value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;

function fit(xs, ys) {
  const x = mean(xs), y = mean(ys);
  let xx = 0, yy = 0, xy = 0;
  for (let i = 0; i < xs.length; i++) {
    xx += (xs[i] - x) ** 2;
    yy += (ys[i] - y) ** 2;
    xy += (xs[i] - x) * (ys[i] - y);
  }
  return {slope: xx ? xy / xx : null, r: xx && yy ? Math.max(-1, Math.min(1, xy / Math.sqrt(xx * yy))) : null};
}

function loss(points) {
  if (points.length < 3) return null;
  const slope = fit(points.map(p => (p.t - points[0].t) / DAY), points.map(p => p.w)).slope;
  return slope !== null && slope <= 0 ? -slope : null;
}

const comparable = (a, b) => a && b && a.run_id === b.run_id && b.t > a.t && b.t - a.t <= GAP;
const jump = weight => Math.max(15, .035 * Math.abs(weight));

export function analyze(rows, reviews = []) {
  const reviewed = new Map(reviews.map(review => [Date.parse(review.event_at), {
    kind: review.classification, through: Date.parse(review.through_at)
  }]));
  const exclusions = [...reviewed].filter(([, review]) => review.kind === 'disturbance');
  const excluded = time => exclusions.some(([start, review]) => start <= time && time <= review.through);
  const grouped = new Map();
  for (const row of rows) {
    const t = Date.parse(row.measured_at || row.created_at);
    if (Number.isFinite(t)) grouped.set(t, {...row, t, w: numeric(row.weight_g), temp: numeric(row.temperature_c)});
  }
  const points = [...grouped.values()].sort((a, b) => a.t - b.t);
  const weights = points.filter(p => p.w !== null && !excluded(p.t));
  const solitary = transientWeightSpikes(weights);
  const events = [], cycles = [], segments = [];
  let segment = [], cycle = null, lastSample = null, previousWeight = null, lastOffset = null;

  function end(reason) {
    if (segment.length) segments.push(segment);
    segment = [];
    if (cycle) {
      cycle.status = reason;
      cycles.push(cycle);
      cycle = null;
    }
  }

  function event(kind, point, title, detail) {
    const value = {kind, point, title, detail};
    events.push(value);
    return value;
  }

  for (let i = 0; i < points.length; i++) {
    const p = points[i], next = points[i + 1];
    const review = reviewed.get(p.t);
    p.breakBefore = Boolean(lastSample && !comparable(lastSample, p));
    if (p.breakBefore) {
      const changed = p.run_id !== lastSample.run_id;
      if (!review) {
        event('disturbance', p, changed ? 'Measurement run changed' : 'Recording gap',
          changed ? 'A new analysis segment starts here.' : ((p.t - lastSample.t) / HOUR).toFixed(1) + ' h between samples.');
      }
      end('Interrupted');
      previousWeight = lastOffset = null;
    }
    lastSample = p;
    if (excluded(p.t)) {
      p.flag = 'Confirmed disturbance';
      if (review?.kind === 'disturbance') {
        const detail = review.through > p.t
          ? 'Readings excluded through ' + stamp(review.through) + ' PT'
          : 'Reading excluded from dry-down analysis';
        event('disturbance', p, p.flag, detail).through = review.through;
      } else if (review?.kind === 'irrigation') {
        event('irrigation', p, 'Confirmed irrigation', 'Reading overlaps an excluded disturbance');
      }
      end('Interrupted');
      previousWeight = lastOffset = null;
      continue;
    }
    if (p.w === null) {
      if (review?.kind === 'irrigation') event('irrigation', p, 'Confirmed irrigation', 'Weight unavailable');
      end('Interrupted');
      previousWeight = lastOffset = null;
      continue;
    }

    const neighbors = points.slice(Math.max(0, i - 5), i + 6)
      .filter(q => q !== p && q.run_id === p.run_id && q.w >= 50 && Math.abs(q.t - p.t) <= 2 * HOUR && !excluded(q.t))
      .map(q => q.w).sort((a, b) => a - b);
    const median = neighbors.length >= 3 ? neighbors[Math.floor(neighbors.length / 2)] : null;
    const reference = lastOffset?.reference ?? median ?? previousWeight?.w;
    const gross = grossWeightFault(p.w, reference);
    const bent = previousWeight && comparable(previousWeight, p) && comparable(p, next)
      && next.w !== null && previousWeight.w - p.w >= jump(previousWeight.w) && Math.abs(next.w - previousWeight.w) <= 8;
    if (gross || solitary.has(p) || bent || p.w < 50) {
      p.flag = gross ? 'Gross weight offset' : p.w < 50 ? 'Low or unloaded reading' : 'Isolated weight jump';
      if (review?.kind === 'irrigation') {
        event('irrigation', p, 'Confirmed irrigation', p.flag + ' · weight excluded').through = review.through;
        lastOffset = null;
      } else if (lastOffset && lastOffset.title === p.flag && comparable(lastOffset.last, p)) {
        lastOffset.last = p;
        lastOffset.count++;
        lastOffset.detail = lastOffset.firstWeight + ' g to ' + p.w + ' g · ' + lastOffset.count + ' flagged readings';
      } else {
        lastOffset = Object.assign(event('disturbance', p, p.flag, p.w + ' g flagged'), {
          last: p, firstWeight: p.w, count: 1, reference: previousWeight?.w ?? reference
        });
      }
      end('Interrupted');
      previousWeight = null;
      continue;
    }
    lastOffset = null;

    if (review?.kind === 'irrigation') {
      const delta = comparable(previousWeight, p) ? p.w - previousWeight.w : null;
      const gain = delta > 0 ? delta : null;
      end('Completed');
      event('irrigation', p, 'Confirmed irrigation', gain === null ? 'Confirmed by you' : '+' + gain.toFixed(1) + ' g · confirmed by you').through = review.through;
      cycle = {start: p, gain, points: []};
    } else if (comparable(previousWeight, p)) {
      const delta = p.w - previousWeight.w;
      if (delta >= jump(previousWeight.w)) {
        const sustained = comparable(p, next) && next.w !== null && !excluded(next.t) &&
          next.w >= previousWeight.w + Math.max(8, delta * .65) && !grossWeightFault(next.w, p.w);
        end(sustained ? 'Completed' : 'Interrupted');
        if (sustained) {
          event('irrigation', p, 'Irrigation candidate', '+' + delta.toFixed(1) + ' g · held into the next reading');
          cycle = {start: p, gain: delta, points: []};
        } else {
          p.flag = 'Unconfirmed weight increase';
          event('disturbance', p, p.flag, '+' + delta.toFixed(1) + ' g · needs a confirming sample');
          previousWeight = null;
          continue;
        }
      } else if (delta <= -jump(previousWeight.w)) {
        event('disturbance', p, 'Abrupt weight drop', delta.toFixed(1) + ' g · possible handling or drainage');
        p.flag = 'Abrupt weight drop';
        end('Interrupted');
        previousWeight = null;
        continue;
      }
    }
    if (cycle) cycle.points.push(p);
    if (!cycle || p.t - cycle.start.t >= 2 * HOUR) segment.push(p);
    previousWeight = p;
  }

  const recentSegment = segment;
  end('Open');
  const cycleSummary = cycles.map(({start, points: samples, gain, status}) => {
    const settled = samples.filter(p => p.t - start.t >= 2 * HOUR);
    const rate = settled.length && settled.at(-1).t - settled[0].t >= 6 * HOUR ? loss(settled) : null;
    return {start, last: samples.at(-1) || start, gain, status, rate};
  });
  const last = recentSegment.at(-1);
  const window = last ? recentSegment.filter(p => p.t >= last.t - 6 * HOUR) : [];
  const currentRate = window.length && last.t - window[0].t >= 5.5 * HOUR ? loss(window) : null;

  const pairs = [];
  for (const run of segments) {
    for (let first = 0, last = 0; first < run.length; first = last) {
      const endTime = run[first].t + 6 * HOUR;
      while (last < run.length && run[last].t < endTime) last++;
      const window = run.slice(first, last);
      const temperatures = window.filter(p => p.temp !== null).map(p => p.temp);
      if (temperatures.length < 3 || window.at(-1).t - window[0].t < 5 * HOUR) continue;
      const rate = loss(window);
      if (rate !== null) pairs.push({temp: mean(temperatures), rate});
    }
  }
  const r = pairs.length >= 5 ? fit(pairs.map(p => p.temp), pairs.map(p => p.rate)).r : null;
  return {points, events, cycles: cycleSummary, currentRate, pairs, r};
}

export function nearestOutcome(points, target) {
  return points.reduce((best, point) => {
    const distance = Math.abs(point.t - target);
    return !point.flag && point.w !== null && distance <= HOUR && (!best || distance < Math.abs(best.t - target))
      ? point : best;
  }, null);
}
