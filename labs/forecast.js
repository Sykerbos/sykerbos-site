const phaseNames = ['First 3 days', 'Days 4–7', 'Day 8 onward'];
export const SUCCESS_TOLERANCE_G = 2.7;

export function forecastHit(row) {
  return row.status === 'scored' && row.error_g != null && Math.abs(Number(row.error_g)) <= SUCCESS_TOLERANCE_G;
}

export function forecastLossComparisons(rows) {
  let priorError = null;
  return [...rows].sort((a, b) => Date.parse(a.target_at) - Date.parse(b.target_at)).map(row => {
    const predictedLoss = row.forecast_loss_g == null ? null : Number(row.forecast_loss_g);
    const actualLoss = row.status === 'scored' && row.actual_g != null
      ? Number(row.baseline_g) - Number(row.actual_g) : null;
    const difference = actualLoss === null || predictedLoss === null ? null : actualLoss - predictedLoss;
    const error = difference === null ? null : Math.abs(difference);
    const accuracyChange = error === null || priorError === null ? null : priorError - error;
    if (error !== null) priorError = error;
    return {row, predictedLoss, actualLoss, difference, accuracyChange};
  }).reverse();
}

export function forecastTotals(rows, originalCurve = []) {
  const totals = {count: 0, predicted: 0, actual: 0, absError: 0, hits: 0, inRange: 0, ranged: 0,
    benchmarkCount: 0, benchmarkError: 0, modelErrorOnBenchmarkDays: 0};
  const original = new Map(originalCurve.map(entry => [entry.phase, Number(entry.loss_g)]));
  for (const row of rows) {
    if (row.status !== 'scored' || row.actual_g == null || row.error_g == null) continue;
    const error = Math.abs(Number(row.error_g));
    const actualLoss = Number(row.baseline_g) - Number(row.actual_g);
    totals.count++;
    if (forecastHit(row)) totals.hits++;
    totals.predicted += Number(row.forecast_loss_g);
    totals.actual += actualLoss;
    totals.absError += error;
    const originalLoss = original.get(row.phase);
    if (Number.isFinite(originalLoss)) {
      totals.benchmarkCount++;
      totals.benchmarkError += Math.abs(actualLoss - originalLoss);
      totals.modelErrorOnBenchmarkDays += error;
    }
    if (row.forecast_min_g != null && row.forecast_max_g != null) {
      totals.ranged++;
      if (Number(row.actual_g) >= Number(row.forecast_min_g) && Number(row.actual_g) <= Number(row.forecast_max_g)) totals.inRange++;
    }
  }
  return totals;
}

export function forecastCycleScores(rows, originalCurve) {
  const grouped = new Map();
  for (const row of rows) {
    if (!row.cycle_at) continue;
    if (!grouped.has(row.cycle_at)) grouped.set(row.cycle_at, []);
    grouped.get(row.cycle_at).push(row);
  }
  return [...grouped].map(([start, days]) => ({
    start, source: days[0].cycle_source, ...forecastTotals(days, originalCurve)
  })).sort((a, b) => Date.parse(b.start) - Date.parse(a.start));
}

export function describeCurve(curve) {
  return (curve || []).map(({phase, loss_g, cycles}) => {
    const rate = Number(loss_g).toFixed(2);
    const samples = cycles ? ' · ' + cycles + (cycles === 1 ? ' new cycle' : ' new cycles') : '';
    return phaseNames[phase - 1] + ' ' + rate + ' g/day' + samples;
  }).join(' | ');
}
