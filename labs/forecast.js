const phaseNames = ['First 3 days', 'Days 4–7', 'Day 8 onward'];

export function forecastTotals(rows) {
  const totals = {count: 0, predicted: 0, actual: 0, absError: 0, inRange: 0, ranged: 0};
  for (const row of rows) {
    if (row.status !== 'scored' || row.actual_g == null) continue;
    totals.count++;
    totals.predicted += Number(row.forecast_loss_g);
    totals.actual += Number(row.baseline_g) - Number(row.actual_g);
    totals.absError += Math.abs(Number(row.error_g));
    if (row.forecast_min_g != null && row.forecast_max_g != null) {
      totals.ranged++;
      if (Number(row.actual_g) >= Number(row.forecast_min_g) && Number(row.actual_g) <= Number(row.forecast_max_g)) totals.inRange++;
    }
  }
  return totals;
}

export function describeCurve(curve) {
  return (curve || []).map(({phase, loss_g, cycles}) => {
    const rate = Number(loss_g).toFixed(2);
    const samples = cycles ? ' · ' + cycles + (cycles === 1 ? ' new cycle' : ' new cycles') : '';
    return phaseNames[phase - 1] + ' ' + rate + ' g/day' + samples;
  }).join(' | ');
}
