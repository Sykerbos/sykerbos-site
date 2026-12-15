import { analyze, dateRange, fromLocal, localInput, nearestOutcome, stamp, HOUR, DAY, GAP } from './research.js?v=4';
import { chart, scatter, timeAtPointer } from './charts.js';
import { readEntries, readEventReviews, readDailyForecasts, readTelemetry } from './data.js?v=5';
import { describeCurve, forecastTotals, forecastCycleScores, forecastHit, forecastLossComparisons, SUCCESS_TOLERANCE_G } from './forecast.js?v=7';
import { completedDays, weightLoss } from './daily-loss.js';

const $ = selector => document.querySelector(selector);
const all = selector => [...document.querySelectorAll(selector)];
const fixed = (n, digits = 1) => n == null ? '—' : Number(n).toFixed(digits);
const signed = n => (n > 0 ? '+' : '') + fixed(n);
const tag = (name, text, className) => {
  const node = document.createElement(name);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
};
const empty = text => tag('p', text, 'empty');
const button = (text, action) => {
  const node = tag('button', text, 'button');
  node.type = 'button';
  node.addEventListener('click', () => action(node));
  return node;
};
const fmtTime = value => stamp(typeof value === 'number' ? value : Date.parse(value)) + ' PT';
let client, userId, devices = [], device, generation = 0, entriesGeneration = 0;
let days = 14, range, custom, rows = [], cursor = null, entries = [], model = analyze([]);
let loaded = false, loading = false, inspecting = false, selection = -1, eventFilter = 'all', eventLimit = 10;
let recordError = '', noteEdit = null, activeView = 'overview', frame = 0;
let noteSource = null, predictionSource = null;
let forecasts = [], forecastGeneration = 0, forecastStatus = '';
let eventReviews = [], reviewsReady = false, reviewBusy = false, reviewGeneration = 0;

function message(selector, text) {
  const el = $(selector);
  el.textContent = text;
  el.hidden = !text;
}

function connection(text, state = '') {
  message('#connection', text);
  $('#connection').dataset.state = state;
}

function buttons(group, attribute, value) {
  all(group + ' button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset[attribute] === String(value))));
}

function draw() {
  if (activeView !== 'overview' || !range || !device || $('#workspace').hidden) return;
  const selected = inspecting ? model.points[selection] : null;
  chart($('#weight-chart'), range, model, 'w', $('#include-flagged').checked, selected);
  chart($('#temperature-chart'), range, model, 'temp', true, selected);
  scatter($('#correlation-chart'), model.pairs);
}

function redraw() {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(draw);
}

function showView() {
  const target = location.hash.slice(1);
  activeView = ['overview', 'notebook', 'predictions'].includes(target) ? target : 'overview';
  $('#workspace').dataset.view = activeView;
  $('#refresh').textContent = activeView === 'overview' ? 'Refresh readings' : 'Refresh records';
  all('[data-page]').forEach(el => { el.hidden = el.dataset.page !== activeView; });
  all('[data-view]').forEach(el => {
    if (el.dataset.view === activeView) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });
  if (activeView === 'overview') message('#record-status', '');
  if (activeView !== 'overview' && device) void loadRecords();
  redraw();
}

function readingText(point) {
  return [fmtTime(point.t), fixed(point.w) + ' g', fixed(point.temp) + ' °C', point.flag].filter(Boolean).join(' · ');
}

function observationAt(time) {
  return entries.find(entry => entry.kind === 'observation' && Date.parse(entry.event_at) === time);
}

function eventAt(point) {
  return point && model.events.find(event => event.point.t === point.t);
}

function classificationAt(time) {
  return eventReviews.find(review => Date.parse(review.event_at) === time);
}

function updateReadingActions() {
  const point = model.points[selection], event = eventAt(point);
  $('#reading-title').textContent = event?.title || 'Selected reading';
  $('#log-reading').textContent = point && observationAt(point.t) ? 'Open observation' : event ? 'Review event' : 'Log observation';
  $('#log-reading').disabled = !point;
  $('#predict-reading').disabled = !point || point.w === null || Boolean(point.flag);
  const classification = $('#reading-classification');
  classification.value = classificationAt(point?.t)?.classification ?? '';
  classification.disabled = !point || !reviewsReady || reviewBusy;
  const hint = !point ? 'Choose a reading or event to get started.'
    : point.flag ? 'Record what happened here. Choose a usable weight reading to start a prediction.'
    : 'Record what happened, or use this weight as the starting point for a prediction.';
  $('#reading-hint').textContent = hint;
}

function selectPoint(index, active = true) {
  selection = index;
  inspecting = active;
  const p = model.points[index];
  const scrub = $('#scrub');
  scrub.max = Math.max(0, model.points.length - 1);
  scrub.value = Math.max(0, index);
  scrub.disabled = !model.points.length;
  const text = p ? [readingText(p), p.run_id].filter(Boolean).join(' · ') : 'No readings selected.';
  scrub.setAttribute('aria-valuetext', text);
  $('#reading').textContent = text;
  all('#events button[aria-current]').forEach(el => el.removeAttribute('aria-current'));
  if (p && active) $('#events button[data-time="' + p.t + '"]')?.setAttribute('aria-current', 'true');
  updateReadingActions();
  redraw();
}

function inspectTime(time) {
  if (!model.points.length) return;
  const index = model.points.findIndex(p => p.t >= time);
  if (index <= 0) {
    selectPoint(index < 0 ? model.points.length - 1 : 0);
  } else {
    const a = model.points[index - 1], b = model.points[index];
    selectPoint(time - a.t <= b.t - time ? index - 1 : index);
  }
}

function renderEvents() {
  const events = model.events.filter(entry => eventFilter === 'all' || entry.kind === eventFilter).reverse();
  $('#event-count').textContent = events.length ? events.length + ' events in range' : 'No matching events in range';
  const list = $('#events');
  list.replaceChildren();
  if (!events.length) {
    list.append(tag('li', 'No events to review.', 'empty'));
  } else {
    for (const entry of events.slice(0, eventLimit)) {
      const li = tag('li', null, 'event-row');
      const item = tag('button', null, 'event-select');
      item.type = 'button';
      item.dataset.time = entry.point.t;
      if (inspecting && model.points[selection]?.t === entry.point.t) item.setAttribute('aria-current', 'true');
      item.append(tag('span', entry.title, 'event-title ' + entry.kind),
        tag('span', fmtTime(entry.point.t) + ' · ' + entry.detail, 'event-info'));
      item.addEventListener('click', () => inspectTime(entry.point.t));
      const review = button(observationAt(entry.point.t) ? 'Open note' : 'Review', () => {
        inspectTime(entry.point.t);
        startRecord('observation', entry.point, entry);
      });
      review.classList.add('event-review');
      review.setAttribute('aria-label', review.textContent + ' · ' + entry.title + ' · ' + fmtTime(entry.point.t));
      const classification = classificationAt(entry.point.t);
      const select = tag('select');
      select.setAttribute('aria-label', 'Classification · ' + entry.title + ' · ' + fmtTime(entry.point.t));
      select.append(new Option('Automatic', ''), new Option('Confirm irrigation', 'irrigation'), new Option('Mark disturbance', 'disturbance'));
      select.value = classification?.classification ?? '';
      select.disabled = !reviewsReady || reviewBusy;
      select.addEventListener('change', () => void saveEventReview(entry, select.value, classification));
      const actions = tag('div', null, 'event-actions');
      actions.append(select, review);
      li.append(item, actions);
      list.append(li);
    }
  }
  $('#more-events').hidden = events.length <= eventLimit;
}

async function refreshEventReviews() {
  if (!device || reviewBusy) return;
  const generation = ++reviewGeneration;
  try {
    const saved = await readEventReviews(client, device.id);
    if (generation !== reviewGeneration) return;
    eventReviews = saved;
    reviewsReady = true;
    message('#event-status', '');
    if (range) renderTelemetry();
  } catch (error) {
    if (generation !== reviewGeneration) return;
    console.error(error);
    message('#event-status', 'Could not load saved classifications. Refresh readings to retry.');
  }
}

async function saveEventReview(entry, classification, previous) {
  if (!device || !reviewsReady || reviewBusy) return;
  const generation = ++reviewGeneration;
  reviewBusy = true;
  const key = {user_id: userId, device_id: device.id, event_at: new Date(entry.point.t).toISOString()};
  const fields = {
    ...key,
    through_at: previous?.through_at || new Date(entry.through ?? entry.last?.t ?? entry.point.t).toISOString(),
    classification
  };
  renderEvents();
  updateReadingActions();
  message('#event-status', 'Saving classification…');
  try {
    const table = client.from('lab_event_reviews');
    const {error} = await (classification
      ? table.upsert(fields, {onConflict: 'user_id,device_id,event_at'})
      : table.delete().match(key));
    if (generation !== reviewGeneration) return;
    if (error) throw error;
    eventReviews = eventReviews.filter(r => Date.parse(r.event_at) !== entry.point.t);
    if (classification) eventReviews.push(fields);
    message('#event-status', classification === 'irrigation' ? 'Irrigation confirmed.'
      : classification === 'disturbance' ? 'Disturbance saved. Affected weights excluded from analysis.'
        : 'Automatic classification restored.');
    renderTelemetry();
  } catch (error) {
    if (generation !== reviewGeneration) return;
    console.error(error);
    message('#event-status', 'Could not save the classification. Try again.');
  } finally {
    if (generation === reviewGeneration) {
      reviewBusy = false;
      renderEvents();
      updateReadingActions();
    }
  }
}

function forecastPercent(value) {
  return value == null ? '—' : fixed(value, 10) + '%';
}

function forecastRange(low, high, unit) {
  return low == null || high == null ? '—' : fixed(low, 2) + '–' + fixed(high, 2) + ' ' + unit;
}

function forecastSummary(totals) {
  if (!totals.count) return 'Waiting for the first scored day.';
  return totals.count + ' scored · ' + fixed(totals.predicted, 2) + ' g predicted loss · '
    + fixed(totals.actual, 2) + ' g measured loss · ' + fixed(totals.absError / totals.count, 2) + ' g average error'
    + (totals.ranged ? ' · ' + totals.inRange + '/' + totals.ranged + ' in range' : '');
}

function successRate(totals) {
  if (!totals.count) return 'No scored forecasts yet';
  return fixed(100 * totals.hits / totals.count, 1) + '% (' + totals.hits + '/' + totals.count + ')';
}

function previousForecast(record) {
  const comparison = tag('dl', null, 'forecast-comparison');
  for (const [label, weight] of [['Predicted', record.forecast_g], ['Actual', record.actual_g]]) {
    const value = tag('div');
    value.append(tag('dt', label), tag('dd', fixed(weight, 2) + ' g'));
    comparison.append(value);
  }
  return comparison;
}

function forecastName(item) {
  const pots = {Mini01: 'Pot A', Mini02: 'Pot B'};
  return pots[item.device_code] ? pots[item.device_code] + ' · ' + item.device_code : item.device_code;
}

function renderForecasts() {
  const cards = devices.map(item => {
    const history = forecasts.filter(row => row.device_id === item.id);
    const latest = history[0];
    const latestActual = history.find(row => row.status === 'scored');
    const originalCurve = history.at(-1)?.model_curve ?? [];
    const totals = forecastTotals(history, originalCurve);
    const cyclesScored = forecastCycleScores(history, originalCurve).filter(cycle => cycle.count).length;
    const card = tag('article', null, 'forecast-card');
    card.append(tag('h3', forecastName(item)));
    if (latest) {
      card.append(tag('p', fixed(latest.forecast_g, 2) + ' g predicted', 'forecast-number'),
        tag('p', 'Target ' + fmtTime(latest.target_at) + ' · Range ' + forecastRange(latest.forecast_min_g, latest.forecast_max_g, 'g')),
        tag('p', fixed(latest.baseline_g, 2) + ' g start · ' + forecastPercent(latest.weight_loss_pct) + ' expected loss'),
        tag('p', 'Curve adjustment ' + forecastPercent(latest.adjustment_pct) + ' · ' + latest.cycle_source));
      if (latestActual) {
        card.append(tag('p', 'Latest scored · ' + fmtTime(latestActual.target_at)), previousForecast(latestActual),
          tag('p', (forecastHit(latestActual) ? 'Hit' : 'Miss') + ' · '
            + signed(latestActual.error_g) + ' g error (' + forecastPercent(latestActual.error_pct) + ')'));
      } else {
        card.append(tag('p', latest.reason || 'Awaiting the first actual reading.'));
      }
      card.append(tag('p', 'Success rate · ' + successRate(totals), 'forecast-score'));
      if (cyclesScored) card.append(tag('p', cyclesScored + (cyclesScored === 1 ? ' cycle scored' : ' cycles scored')));
    } else {
      card.append(tag('p', 'Waiting for a fresh reading and an identifiable dry-down.'));
    }
    return card;
  });
  $('#forecast-status').textContent = forecastStatus
    || 'A hit is within ±' + SUCCESS_TOLERANCE_G + ' g of the actual. The counter uses scored days only.';
  $('#forecast-cards').replaceChildren(...cards);
  const history = forecasts.filter(row => row.device_id === device?.id);
  const originalCurve = history.at(-1)?.model_curve ?? [];
  const totals = forecastTotals(history, originalCurve);
  $('#forecast-details').hidden = !history.length;
  $('#forecast-history-label').textContent = 'Forecast history · ' + (device?.device_code || '') + ' · latest 60 days';
  $('#forecast-totals').textContent = forecastSummary(totals);
  $('#forecast-benchmark').textContent = totals.benchmarkCount
    ? 'Average error on the same scored days · ' + fixed(totals.modelErrorOnBenchmarkDays / totals.benchmarkCount, 2)
      + ' g for the live forecast · ' + fixed(totals.benchmarkError / totals.benchmarkCount, 2) + ' g for the original curve'
    : 'The original curve and live forecasts will be compared on the same scored days.';
  $('#forecast-curve').textContent = history.length ? 'Learned loss by stage · ' + describeCurve(history[0].model_curve) : '';
  const cycles = forecastCycleScores(history, originalCurve);
  $('#forecast-cycles').hidden = !cycles.length;
  $('#forecast-cycle-scores').replaceChildren(...cycles.map(cycle => {
    const row = tag('tr');
    const started = tag('th', fmtTime(cycle.start) + ' · ' + cycle.source);
    started.scope = 'row';
    row.append(started, tag('td', successRate(cycle)),
      tag('td', cycle.count ? fixed(cycle.absError / cycle.count, 2) + ' g' : '—'),
      tag('td', cycle.count ? fixed(cycle.predicted, 2) + ' g' : '—'),
      tag('td', cycle.count ? fixed(cycle.actual, 2) + ' g' : '—'));
    return row;
  }));
  $('#forecast-history').replaceChildren(...history.slice(0, 60).map(row => {
    const item = tag('tr');
    const target = tag('th', fmtTime(row.target_at));
    target.scope = 'row';
    const actual = row.status === 'scored' ? fixed(row.actual_g, 2) + ' g'
      : row.actual_g != null ? fixed(row.actual_g, 2) + ' g · excluded' : row.reason || 'Pending';
    item.append(target, tag('td', fixed(row.baseline_g, 2) + ' g'), tag('td', fixed(row.forecast_g, 2) + ' g'),
      tag('td', actual), tag('td', row.status === 'scored' ? signed(row.error_g) + ' g · ' + forecastPercent(row.error_pct) : '—'),
      tag('td', row.status === 'scored' ? (forecastHit(row) ? 'Hit' : 'Miss') : '—'),
      tag('td', forecastRange(row.forecast_min_g, row.forecast_max_g, 'g')),
      tag('td', forecastRange(row.actual_min_g, row.actual_max_g, 'g')),
      tag('td', forecastRange(row.temperature_min_c, row.temperature_max_c, '°C')),
      tag('td', forecastPercent(row.weight_loss_pct)), tag('td', forecastPercent(row.adjustment_pct)));
    return item;
  }));
  renderDailyForecasts(history);
}

async function refreshForecasts() {
  if (!devices.length) return;
  const generation = ++forecastGeneration;
  try {
    const result = await readDailyForecasts(client, devices.map(item => item.id));
    if (generation !== forecastGeneration) return;
    forecasts = result;
    forecastStatus = '';
  } catch (error) {
    if (generation !== forecastGeneration) return;
    console.error(error);
    forecastStatus = 'Could not refresh forecasts. Try Refresh readings.';
  }
  renderForecasts();
}

function netWeightLabel(grams, digits = 1) {
  const rounded = fixed(Math.abs(grams), digits);
  return rounded + ' g' + (!Number(rounded) ? '' : grams > 0 ? ' lost' : ' gained');
}

function renderDailyForecasts(history) {
  const comparisons = range ? forecastLossComparisons(history).filter(({row}) => {
    const target = Date.parse(row.target_at);
    const baseline = Date.parse(row.baseline_at);
    return target >= range.start && (target < range.end || (days && row.status === 'pending'
      && baseline >= range.start && baseline < range.end));
  }) : [];
  $('#daily-forecast-table').hidden = !comparisons.length;
  message('#daily-forecast-empty', comparisons.length ? '' : forecastStatus || 'No forecasts for this pot in the selected range.');
  $('#daily-forecast-rows').replaceChildren(...comparisons.map(comparison => {
    const {row, actualLoss, predictedLoss, difference, accuracyChange} = comparison;
    const item = tag('tr');
    const target = tag('th', fmtTime(row.target_at));
    target.scope = 'row';
    const score = tag('td');
    if (difference !== null) {
      const magnitude = Math.round(Math.abs(difference) * 100) / 100;
      const result = magnitude ? fixed(magnitude, 2) + ' g ' + (difference > 0 ? 'more loss' : 'less loss') : '0.00 g';
      score.append(tag('div', result + ' · ' + (forecastHit(row) ? 'Hit' : 'Miss')));
      const change = accuracyChange === null ? null : Math.round(Math.abs(accuracyChange) * 100) / 100;
      const trend = change === null ? 'First scored forecast' : !change ? 'Same accuracy'
        : fixed(change, 2) + ' g ' + (accuracyChange > 0 ? 'closer' : 'farther off');
      score.append(tag('div', trend, 'event-info'));
    } else {
      score.textContent = row.status === 'pending' ? 'Pending' : row.reason || 'Unscored';
    }
    const measured = row.actual_g == null ? '—' : fixed(row.actual_g, 2) + ' g' + (row.status === 'scored' ? '' : ' · excluded');
    item.append(target, tag('td', measured), tag('td', actualLoss === null ? '—' : netWeightLabel(actualLoss, 2)),
      tag('td', predictedLoss === null ? '—' : netWeightLabel(predictedLoss, 2)), score);
    return item;
  }));
}

function renderDailyLoss(extended, latest) {
  const trailing = latest ? weightLoss(extended, latest.t - DAY, latest.t) : {reason: 'No readings in range'};
  $('#loss').textContent = trailing.grams == null ? '—' : netWeightLabel(trailing.grams);
  $('#loss-note').textContent = trailing.reason || '24 h ending ' + stamp(latest.t, {month: 'short', day: 'numeric', hour: 'numeric', minute: 'numeric'});
  $('#short-loss').textContent = model.currentRate == null ? '' : 'Recent pace over 6 h · ' + fixed(model.currentRate, 2) + ' g/day';
  renderDailyForecasts(forecasts.filter(row => row.device_id === device?.id));
  const history = completedDays(extended, range);
  $('#daily-loss-table').hidden = !history.length;
  $('#daily-loss-empty').hidden = Boolean(history.length);
  $('#daily-loss-rows').replaceChildren(...history.map(day => {
    const row = tag('tr');
    const date = tag('th', stamp(day.start, {weekday: 'short', month: 'short', day: 'numeric'}));
    date.scope = 'row';
    row.append(date, tag('td', day.reason || netWeightLabel(day.grams)));
    return row;
  }));
}

const readingTime = row => Date.parse(row.measured_at || row.created_at);

function renderTelemetry() {
  const oldSelected = inspecting ? model.points[selection]?.t : null;
  model = analyze(rows.filter(row => readingTime(row) >= range.start && readingTime(row) < range.end), eventReviews);
  const latest = model.points.at(-1);
  const w = model.points.findLast(p => p.w !== null);
  const t = model.points.findLast(p => p.temp !== null);
  $('#weight').textContent = w ? fixed(w.w) + ' g' : '—';
  $('#weight-note').textContent = w ? (w.flag ? 'Flagged · ' : '') + fmtTime(w.t) : 'No weight in range';
  $('#temperature').textContent = t ? fixed(t.temp) + ' °C' : '—';
  $('#temperature-note').textContent = t ? fmtTime(t.t) : 'No temperature in range';
  renderDailyLoss(analyze(rows, eventReviews), latest);
  $('#irrigations').textContent = model.events.filter(e => e.kind === 'irrigation').length;
  $('#range-summary').textContent = model.points.length.toLocaleString('en-CA') + ' readings · ' +
    stamp(range.start, {month: 'short', day: 'numeric'}) + ' to ' +
    stamp(range.end - 1, {month: 'short', day: 'numeric'}) + ' · Pacific time';
  if (!days) connection('Historical range');
  else if (!latest) connection('No readings in range', 'stale');
  else if (Date.now() - latest.t > GAP) connection('Waiting for a new upload', 'stale');
  else connection('Live · checks each minute', 'live');

  renderEvents();
  if (oldSelected != null && model.points.length) inspectTime(oldSelected);
  else selectPoint(model.points.length - 1, false);

  const cycles = $('#cycles');
  cycles.replaceChildren();
  if (!model.cycles.length) cycles.append(empty('No irrigation-started cycles in this range.'));
  for (const cycle of [...model.cycles].reverse()) {
    const item = tag('div', null, 'cycle');
    const title = tag('div');
    title.append(tag('strong', fmtTime(cycle.start.t)),
      tag('small', cycle.status + (cycle.gain === null ? '' : ' · +' + fixed(cycle.gain) + ' g')
        + ' · ' + fixed((cycle.last.t - cycle.start.t) / HOUR) + ' h'));
    item.append(title, tag('span', cycle.rate == null ? 'Rate unavailable' : fixed(cycle.rate, 2) + ' g/day', 'event-info'));
    cycles.append(item);
  }
  const total = model.pairs.length;
  $('#correlation').replaceChildren(tag('p', model.r == null ? total + ' usable windows · correlation unavailable'
    : 'Pearson r = ' + fixed(model.r, 2) + ' · ' + total + ' windows', 'correlation-stat'));
  $('#correlation-chart').parentElement.hidden = !total;
  $('#correlation-chart').setAttribute('aria-label', 'Mean temperature in °C versus water-loss rate in grams per day across ' + total + ' windows');
  redraw();
}

async function telemetry({reset = false, manual = false} = {}) {
  if (!device || (!reset && loading) || (!days && !manual && !reset)) return;
  const token = reset ? ++generation : generation;
  const selectedDevice = device;
  const now = Date.now();
  const requested = days ? {start: now - days * DAY, end: now + 1} : custom;
  if (!requested) return;
  if (reset) {
    rows = [];
    cursor = null;
    inspecting = false;
    loaded = false;
    range = requested;
    renderTelemetry();
    connection('Loading telemetry');
  }
  loading = true;
  if (manual || reset) $('#refresh').disabled = true;
  message('#error', '');
  try {
    const incremental = !reset && !manual && loaded;
    const extended = {start: requested.start - 4 * HOUR, end: days ? requested.end : requested.end + 2 * HOUR};
    const result = await readTelemetry(client, selectedDevice.id, extended, {after: incremental ? cursor : null});
    if (token !== generation) return;
    const merged = incremental ? new Map(rows.map(row => [row.id, row])) : new Map();
    for (const row of result.rows) merged.set(row.id, row);
    rows = [...merged.values()].filter(row => {
      const time = readingTime(row);
      return time >= extended.start && time < extended.end;
    });
    cursor = result.cursor;
    range = requested;
    loaded = true;
    renderTelemetry();
  } catch (error) {
    if (token !== generation) return;
    console.error(error);
    connection('Connection interrupted', 'stale');
    message('#error', loaded ? 'Could not refresh. Showing the last loaded readings.' : 'Could not load telemetry. ' + (error instanceof Error ? error.message : 'Try refreshing the readings.'));
  } finally {
    if (token === generation) {
      loading = false;
      $('#refresh').disabled = false;
    }
  }
}

function resetNote() {
  noteEdit = null;
  noteSource = null;
  const form = $('#note-form');
  form.reset();
  form.elements.when.value = localInput(Date.now());
  form.elements.body.placeholder = '';
  $('#note-heading').textContent = 'Record an observation';
  $('#cancel-note').hidden = true;
  message('#note-context', '');
}

function resetPrediction() {
  predictionSource = null;
  const form = $('#prediction-form');
  form.reset();
  form.elements.when.value = localInput(Date.now() + DAY);
  form.elements.body.placeholder = '';
  $('#cancel-prediction').hidden = true;
  message('#prediction-context', '');
}

function resetForms() {
  resetNote();
  resetPrediction();
  message('#record-status', '');
}

function editObservation(entry) {
  resetNote();
  noteEdit = entry.id;
  const form = $('#note-form');
  form.elements.title.value = entry.title;
  form.elements.body.value = entry.body;
  form.elements.when.value = localInput(Date.parse(entry.event_at));
  noteSource = {time: Date.parse(entry.event_at)};
  $('#note-heading').textContent = 'Edit observation';
  $('#cancel-note').textContent = 'Cancel edit';
  $('#cancel-note').hidden = false;
  form.elements.title.focus();
}

function startRecord(kind, point, event = null) {
  if (!point) return;
  const isNote = kind === 'observation';
  if (!isNote && (point.w === null || point.flag)) return;
  const form = $(isNote ? '#note-form' : '#prediction-form');
  history.pushState(null, '', isNote ? '#notebook' : '#predictions');
  showView();

  if (form.elements.title.value.trim() || form.elements.body.value.trim() || form.elements.weight?.value) {
    message('#record-status', 'Your draft is still here. Finish it before starting another from the chart.');
    form.elements.body.focus();
    return;
  }
  message('#record-status', '');
  if (isNote) {
    const saved = observationAt(point.t);
    if (saved) {
      editObservation(saved);
      message('#note-context', readingText(point));
      return;
    }
    resetNote();
    noteSource = {time: point.t};
    form.elements.when.value = localInput(point.t);
    form.elements.title.value = event ? 'Review: ' + event.title : 'Reading observation';
    form.elements.body.placeholder = event ? 'What happened here? Record what you saw or did.' : 'What did you observe at this reading?';
    $('#cancel-note').textContent = 'Clear draft';
    $('#cancel-note').hidden = false;
    message('#note-context', readingText(point) + (event ? ' · ' + event.detail : ''));
  } else {
    resetPrediction();
    predictionSource = {text: readingText(point)};
    form.elements.title.value = 'Weight prediction from ' + fixed(point.w) + ' g';
    form.elements.body.placeholder = 'What do you expect to happen to the weight, and why?';
    $('#cancel-prediction').hidden = false;
    message('#prediction-context', 'Baseline · ' + predictionSource.text);
  }
  form.elements.body.focus();
}

function renderRecords() {
  if (!device) return;
  const scope = device.device_code + ' · All saved dates';
  $('#notebook-scope').textContent = scope;
  $('#prediction-scope').textContent = scope;
  for (const [kind, selector, heading] of [
    ['observation', '#note-list', 'Observations'], ['prediction', '#prediction-list', 'Predictions']
  ]) {
    const list = $(selector);
    list.replaceChildren(tag('h3', heading));
    if (recordError) list.append(empty(recordError));
    const items = entries.filter(r => r.kind === kind);
    if (!items.length && !recordError) list.append(empty('No ' + heading.toLowerCase() + ' saved for this device.'));
    for (const entry of items) {
      const item = tag('article', null, 'record');
      const at = tag('time', null, 'record-meta');
      at.dateTime = entry.event_at;
      item.append(tag('h3', entry.title), at, tag('p', entry.body));
      if (kind === 'observation') {
        at.textContent = 'Observed ' + fmtTime(entry.event_at);
        item.append(button('Edit observation', () => editObservation(entry)));
      } else {
        at.textContent = 'Target ' + fmtTime(entry.event_at) + ' · Recorded ' + fmtTime(entry.created_at);
        item.append(tag('p', 'Predicted ' + fixed(entry.predicted_g) + ' g'));
        if (entry.actual_g !== null) {
          const delta = Number(entry.actual_g) - Number(entry.predicted_g);
          item.append(tag('p', 'Actual ' + fixed(entry.actual_g) + ' g · Error ' + signed(delta) + ' g'),
            tag('time', fmtTime(entry.actual_at), 'record-meta'));
        } else if (Date.parse(entry.event_at) + HOUR <= Date.now()) {
          item.append(button('Compare with readings', node => compare(entry, node)));
        } else {
          item.append(tag('p', 'Comparison opens ' + fmtTime(Date.parse(entry.event_at) + HOUR), 'record-meta'));
        }
      }
      list.append(item);
    }
  }
}

async function loadRecords() {
  if (!device) return;
  const token = ++entriesGeneration;
  try {
    const result = await readEntries(client, device.id);
    if (token !== entriesGeneration) return;
    entries = result;
    recordError = '';
  } catch (error) {
    if (token !== entriesGeneration) return;
    console.error(error);
    recordError = 'Could not load saved records. Reopen this tab to retry.';
  }
  renderRecords();
  if (range && device) {
    renderEvents();
    updateReadingActions();
  }
}

async function compare(entry, node) {
  const selected = device;
  node.disabled = true;
  message('#record-status', 'Looking for a usable reading…');
  try {
    const target = Date.parse(entry.event_at);
    const {rows} = await readTelemetry(client, selected.id, {start: target - 4 * HOUR, end: target + 4 * HOUR});
    if (device !== selected) return;
    const outcome = nearestOutcome(analyze(rows, eventReviews).points, target);
    if (!outcome) {
      message('#record-status', 'No usable weight within one hour of this target. Check the telemetry or try again after the next upload.');
      return;
    }
    const {data, error} = await client.from('lab_entries').update({
      actual_g: outcome.w, actual_at: new Date(outcome.t).toISOString(), outcome_reading_id: outcome.id
    }).eq('id', entry.id).eq('device_id', selected.id).is('outcome_reading_id', null).select('id');
    if (error) throw error;
    if (device !== selected) return;
    message('#record-status', data.length ? 'Outcome saved.' : 'The outcome was already saved.');
    await loadRecords();
  } catch (error) {
    console.error(error);
    if (device === selected) message('#record-status', 'Could not save the comparison. Try again.');
  } finally {
    node.disabled = false;
  }
}

async function saveRecord(event, kind) {
  event.preventDefault();
  const form = event.currentTarget, selected = device;
  const editing = kind === 'observation' ? noteEdit : null;
  const title = form.elements.title.value.trim(), body = form.elements.body.value.trim();
  const enteredTime = form.elements.when.value;
  const source = kind === 'observation' ? noteSource : predictionSource;
  const time = kind === 'observation' && source && localInput(source.time) === enteredTime ? source.time : fromLocal(enteredTime);
  if (!title || !body || !Number.isFinite(time)) {
    message('#record-status', 'Enter a title, text and a valid Pacific date and time.');
    return;
  }
  if (kind === 'prediction' && time <= Date.now()) {
    message('#record-status', 'Choose a target time in the future.');
    return;
  }
  const submit = form.querySelector('button:not([type])');
  submit.disabled = true;
  message('#record-status', 'Saving…');
  try {
    const recordBody = kind === 'prediction' && source ? body + '\n\nBaseline · ' + source.text : body;
    if (recordBody.length > 4000) {
      message('#record-status', 'Shorten the hypothesis to leave room for the baseline.');
      return;
    }
    const fields = {title, body: recordBody, event_at: new Date(time).toISOString()};
    const base = client.from('lab_entries');
    const query = editing ? base.update(fields).eq('id', editing).eq('device_id', selected.id)
      : base.insert({...fields, kind, device_id: selected.id, predicted_g: kind === 'prediction' ? form.elements.weight.valueAsNumber : null});
    const {data, error} = await query.select('id');
    if (error || !data.length) throw error || Error('No matching entry');
    if (device !== selected) return;
    if (kind === 'observation') {
      resetNote();
    } else {
      resetPrediction();
    }
    message('#record-status', kind === 'prediction' ? 'Prediction saved.' : 'Observation saved.');
    await loadRecords();
  } catch (error) {
    console.error(error);
    if (device === selected) message('#record-status', 'Could not save. Your draft is still in the form.');
  } finally {
    submit.disabled = false;
  }
}

function chooseDevice() {
  device = devices.find(d => d.id === $('#device').value);
  if (!device) return;
  entriesGeneration++;
  entries = [];
  reviewGeneration++;
  eventReviews = [];
  reviewsReady = reviewBusy = false;
  message('#event-status', '');
  recordError = '';
  eventLimit = 10;
  resetForms();
  renderForecasts();
  renderRecords();
  void loadRecords();
  void telemetry({reset: true});
  void refreshEventReviews();
}

function lock(text, allowSignin = false) {
  generation++;
  entriesGeneration++;
  forecastGeneration++;
  forecasts = [];
  forecastStatus = '';
  reviewGeneration++;
  eventReviews = [];
  reviewsReady = reviewBusy = false;
  loading = false;
  device = null;
  devices = [];
  entries = [];
  rows = [];
  model = analyze([]);
  $('#workspace').hidden = $('#navigation').hidden = true;
  $('#signout').hidden = true;
  $('#gate').hidden = false;
  $('#reconnect').hidden = true;
  $('#signin').hidden = !allowSignin;
  $('#gate-status').textContent = text;
  resetForms();
  for (const selector of ['#device', '#note-list', '#prediction-list', '#cycles', '#events', '#correlation', '#daily-loss-rows', '#daily-forecast-rows', '#forecast-cards', '#forecast-history', '#forecast-cycle-scores']) {
    $(selector).replaceChildren();
  }
  for (const selector of ['#weight', '#weight-note', '#temperature', '#temperature-note', '#loss', '#loss-note', '#reading', '#range-summary']) {
    $(selector).textContent = '';
  }
  for (const canvas of all('canvas')) canvas.width = canvas.width;
  connection('');
}

async function open() {
  lock('Checking your Sykerbos session…');
  try {
    if (!client) {
      ({supabase: client} = await import('../supabase-client.js'));
      client.auth.onAuthStateChange((event, session) => {
        if (event === 'SIGNED_OUT' || (userId && session?.user.id !== userId)) {
          userId = null;
          lock('Sign in with the Sykerbos account that owns your Minis.', true);
          if (session?.user && !session.user.is_anonymous) setTimeout(open, 0);
        }
      });
    }
    const {data: {session}, error} = await client.auth.getSession();
    if (error) throw error;
    if (!session?.user || session.user.is_anonymous) {
      userId = null;
      lock('Sign in with the Sykerbos account that owns your Minis.', true);
      return;
    }
    userId = session.user.id;
    const token = generation;
    const result = await client.from('devices').select('id,device_code,model').ilike('device_code', 'Mini%').order('device_code');
    if (token !== generation) return;
    if (result.error) throw result.error;
    devices = result.data;
    $('#signout').hidden = false;
    if (!devices.length) {
      $('#gate-status').textContent = 'This account has no assigned VyTile Mini. Use the account that owns your research devices.';
      return;
    }
    $('#device').replaceChildren(...devices.map(({id, device_code}) => new Option(device_code, id)));
    $('#gate').hidden = true;
    $('#workspace').hidden = $('#navigation').hidden = false;
    showView();
    chooseDevice();
    void refreshForecasts();
  } catch (error) {
    console.error(error);
    $('#gate-status').textContent = 'Could not reach Sykerbos. Try reconnecting.';
    $('#reconnect').hidden = false;
  }
}

$('#signin').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('button');
  submit.disabled = true;
  $('#gate-status').textContent = 'Signing in…';
  try {
    const {error} = await client.auth.signInWithPassword({email: form.elements.email.value.trim(), password: form.elements.password.value});
    if (error) throw error;
    form.reset();
    await open();
  } catch (error) {
    $('#gate-status').textContent = error.code === 'invalid_credentials' ? 'Email or password not recognised.' : 'Unable to sign in. Check your connection and account.';
  } finally {
    submit.disabled = false;
  }
});
$('#signout').addEventListener('click', async () => {
  const {error} = await client.auth.signOut({scope: 'local'});
  if (error) message('#error', 'Could not sign out. Try again.');
});
$('#reconnect').addEventListener('click', open);
$('#device').addEventListener('change', chooseDevice);
$('#ranges').addEventListener('click', event => {
  const selection = event.target.dataset.range;
  if (!selection) return;
  if (selection === 'custom') {
    const form = $('#custom');
    form.hidden = false;
    if (!form.elements.from.value) {
      form.elements.from.value = localInput(range?.start || Date.now() - 14 * DAY).slice(0, 10);
      form.elements.through.value = localInput(Math.min(Date.now(), (range?.end || Date.now()) - 1)).slice(0, 10);
    }
    form.elements.from.focus();
    return;
  }
  days = Number(selection);
  buttons('#ranges', 'range', days);
  $('#custom').hidden = true;
  void telemetry({reset: true});
});
$('#custom').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  custom = dateRange(form.elements.from.value, form.elements.through.value);
  if (!custom) {
    message('#error', 'Choose an ordered date range of up to 120 days.');
    return;
  }
  days = 0;
  buttons('#ranges', 'range', 'custom');
  void telemetry({reset: true});
});
$('#event-filters').addEventListener('click', event => {
  if (!event.target.dataset.events) return;
  eventFilter = event.target.dataset.events;
  eventLimit = 10;
  buttons('#event-filters', 'events', eventFilter);
  renderEvents();
});
$('#more-events').addEventListener('click', () => {
  eventLimit += 10;
  renderEvents();
});
$('#refresh').addEventListener('click', () => {
  if (activeView === 'overview') {
    void telemetry({manual: true});
    void refreshEventReviews();
    void refreshForecasts();
  }
  else void loadRecords();
});
$('#include-flagged').addEventListener('change', redraw);
$('#scrub').addEventListener('input', event => selectPoint(Number(event.target.value)));
$('#log-reading').addEventListener('click', () => {
  const point = model.points[selection];
  startRecord('observation', point, eventAt(point));
});
$('#reading-classification').addEventListener('change', event => {
  const point = model.points[selection];
  if (point) void saveEventReview(eventAt(point) || {point}, event.target.value, classificationAt(point.t));
});
$('#predict-reading').addEventListener('click', () => startRecord('prediction', model.points[selection]));
for (const canvas of [$('#weight-chart'), $('#temperature-chart')]) {
  canvas.addEventListener('pointermove', event => {
    if (event.pointerType === 'mouse' && range) inspectTime(timeAtPointer(canvas, event, range));
  });
  canvas.addEventListener('click', event => {
    if (range) inspectTime(timeAtPointer(canvas, event, range));
  });
}
$('#note-form').addEventListener('submit', event => saveRecord(event, 'observation'));
$('#prediction-form').addEventListener('submit', event => saveRecord(event, 'prediction'));
$('#cancel-note').addEventListener('click', () => {
  resetNote();
  message('#record-status', '');
});
$('#cancel-prediction').addEventListener('click', () => {
  resetPrediction();
  message('#record-status', '');
});
window.addEventListener('hashchange', showView);
window.addEventListener('resize', redraw);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void telemetry();
});
setInterval(() => {
  if (!document.hidden && activeView === 'overview') {
    void telemetry();
    void refreshForecasts();
  }
}, 60000);
void open();
