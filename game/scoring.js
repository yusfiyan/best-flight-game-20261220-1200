// ISLAND POST scoring: ring centre bonus, mail-drop accuracy, a
// three-number landing grade (sink, alignment, touchdown zone) and a
// buffet penalty for flying slow with sacks aboard.
// Maximum mission score 3450 = rings 1800 + drops 750 + landing 500
// + fuel bonus 200 + time bonus 200.

export const MAX_SCORE = 3450;

export function ringScore(distanceFromCenterM, diameterM = 80) {
  const radiusM = diameterM / 2;
  if (distanceFromCenterM > radiusM) return 0;
  return Math.round(100 + 50 * (1 - distanceFromCenterM / radiusM));
}

export function dropScore(distanceM) {
  const base = Math.max(0, 200 - 2 * distanceM);
  const bullseye = distanceM <= 25 ? 50 : 0;
  return Math.round(base + bullseye);
}

export function landingGrade(sinkFpm, alignDeg, zoneM) {
  // zoneM is the distance in metres from the ideal touchdown point
  // (the strip centre, 150 m past the threshold). Worked examples:
  // sink 132, align 2, zone 38 -> 87; sink 180, align 2, zone 40 -> 83;
  // sink 320, align 6, zone 120 -> 41.
  const grade = 100 - Math.max(0, (sinkFpm - 150) / 10) - 4 * Math.abs(alignDeg) - 0.15 * Math.abs(zoneM);
  return Math.max(0, Math.min(100, Math.round(grade)));
}

export function buffetPenalty(buffetSeconds) {
  // Two points per second spent in the buffet band (below stall + 8 kt
  // with the airframe shaking), capped so one bad minute cannot erase
  // a whole ring.
  return Math.min(150, Math.round(buffetSeconds * 2));
}

export function fuelBonus(fuelLeft) {
  return Math.round(200 * Math.max(0, Math.min(1, fuelLeft / 180)));
}

export function timeBonus(secondsFlown) {
  return Math.round(Math.max(0, Math.min(200, 200 * (1 - secondsFlown / 480))));
}

export function missionScore(state) {
  const rings = state.ringScores.reduce((sum, v) => sum + v, 0);
  const drops = state.dropScores.reduce((sum, v) => sum + v, 0);
  const landing = state.landing ? state.landing.grade * 5 : 0;
  const fuel = fuelBonus(state.flight.fuel);
  const time = timeBonus(state.flight.t);
  const skipPenalty = (state.ringsSkipped ?? 0) * 150;
  const buffet = buffetPenalty(state.buffetSeconds ?? 0);
  return {
    rings,
    drops,
    landing,
    fuel,
    time,
    skipPenalty,
    buffetPenalty: buffet,
    total: rings + drops + landing + fuel + time - skipPenalty - buffet,
  };
}
