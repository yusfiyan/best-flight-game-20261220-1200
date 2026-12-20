// ISLAND POST — points ledger.
// A perfect run is worth 3450: gates 1800 (twelve gates at up to
// 150), drops 750 (three sacks at up to 250), arrival 500 (grade
// times five), plus 200 for fuel remaining and 200 for a swift run.
// Skipping a gate costs 150; lingering in the buffet band bleeds
// two points per shaking second, capped at 150.

export const MAX_TOTAL = 3450;

export const LEDGER_CAPS = {
  gates: 1800,
  drops: 750,
  arrival: 500,
  fuel: 200,
  time: 200,
};

function clampPoints(v, cap) {
  if (v < 0) return 0;
  if (v > cap) return cap;
  return Math.round(v);
}

// Gate points: a clean pass through the opening pays 100, and the
// closer to the middle the crossing, the nearer the 50-point centre
// bonus. Missing the opening pays nothing.
export function gatePoints(offsetM, openingM) {
  const half = openingM / 2;
  if (offsetM > half) return 0;
  const centred = 1 - offsetM / half;
  return clampPoints(100 + 50 * centred, 150);
}

// Drop points: 200 minus two per metre of miss distance, with a
// 50-point bullseye bonus for landing within 25 m of the marker.
export function dropPoints(missM) {
  const accuracy = 200 - 2 * missM;
  const bonus = missM <= 25 ? 50 : 0;
  return clampPoints(accuracy + bonus, 250);
}

// Arrival grade from three measured numbers. Sink beyond 150 fpm
// costs a point per 10 fpm; each degree of misalignment costs 4;
// each metre away from the ideal touchdown point costs 0.15.
// Example: sink 132, align 2, zone 38 -> 87.
export function arrivalGrade(sinkFpm, alignDeg, zoneM) {
  const sinkCost = sinkFpm > 150 ? (sinkFpm - 150) / 10 : 0;
  const alignCost = 4 * Math.abs(alignDeg);
  const zoneCost = 0.15 * Math.abs(zoneM);
  const grade = 100 - sinkCost - alignCost - zoneCost;
  if (grade < 0) return 0;
  if (grade > 100) return 100;
  return Math.round(grade);
}

// Points docked for time spent shaking in the buffet band.
export function shakePenalty(shakingSeconds) {
  const raw = Math.round(shakingSeconds * 2);
  return raw > 150 ? 150 : raw;
}

export function fuelPoints(fuelLeft, capacity = 180) {
  const share = fuelLeft / capacity;
  return clampPoints(LEDGER_CAPS.fuel * share, LEDGER_CAPS.fuel);
}

// Time points taper linearly from 200 at the start to nothing at
// eight minutes (480 s).
export function timePoints(elapsedSec) {
  const share = 1 - elapsedSec / 480;
  return clampPoints(LEDGER_CAPS.time * share, LEDGER_CAPS.time);
}

// Assemble the full ledger from mission state. State carries the
// per-gate and per-drop point arrays, the arrival record, the skip
// count, accumulated shaking seconds, and the plane (fuel + clock).
export function tallyMission(state) {
  let gateTotal = 0;
  for (const v of state.gatePts) gateTotal += v;
  let dropTotal = 0;
  for (const v of state.dropPts) dropTotal += v;
  const arrivalTotal = state.arrival ? state.arrival.grade * 5 : 0;
  const fuelTotal = fuelPoints(state.plane.fuelLeft);
  const timeTotal = timePoints(state.plane.clock);
  const skipCost = state.gatesSkipped * 150;
  const shakeCost = shakePenalty(state.shakeSecs);
  const earned = gateTotal + dropTotal + arrivalTotal + fuelTotal + timeTotal;
  return {
    gates: gateTotal,
    drops: dropTotal,
    arrival: arrivalTotal,
    fuel: fuelTotal,
    time: timeTotal,
    skipPenalty: skipCost,
    shakePenalty: shakeCost,
    total: earned - skipCost - shakeCost,
  };
}
