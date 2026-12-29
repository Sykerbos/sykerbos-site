# Pot conditions and adaptive dry-down

`plants.measurement_context` records the analysis start, repot/location reason,
explicitly confirmed drained full weight, optional low reference, and earlier
contexts. Changes are scoped to owner, plant and device and use an optimistic
comparison of the old JSON value to reject stale saves. Original setup columns
and device telemetry are preserved. Existing plant RLS applies unchanged.

Repotting invalidates old absolute weights. Moving restarts the environmental
trend; a move after repotting cannot resurrect pre-repot references. New full
weight remains unknown until the user confirms a drained pot. Watering uses the
same effective references and saves a new full weight into the active context.

Dashboard and plant analysis consume saved Lab disturbance reviews. The graph,
radial and predictions use only current-period rows. Earlier telemetry remains
available in Labs. Review rows do not override gross sensor-fault checks.

Forecasts use half-hour median bins and a Theil–Sen slope from the last
uninterrupted day. Four hours are required. Short records produce a provisional
12-hour forecast, 12–22 hours permit 24 hours, and a full day permits 72 hours.
Recorded gaps and disturbances break the fitted segment. Working bands widen
with residual noise, slope variation and past-only three-hour forecast errors;
they are not calibrated probability intervals. Backtest errors are recalculated
from past prefixes, not represented as forecasts issued before this release.

When no valid range exists, the radial shows measured loss in g/day and compares
its pace with recent faster measured loss. It is explicitly labelled Dry-down
pace. It does not pretend to measure remaining water. With valid endpoints the
existing observed-range dial remains. A past observed low is not a wilting or
zero-available-water threshold. Temperature is displayed but is not used as an
unvalidated demand multiplier. These are adaptive statistical estimates, not a
trained plant physiology model or a claim of root development.

A damped slowing-loss curve is considered after 16 hours. It is selected only
after at least three past-only three-hour checks outperform the recent linear
baseline by 5%. Time to an established low integrates the selected curve.
The radial, grams above low and time estimate use the same working endpoints.
