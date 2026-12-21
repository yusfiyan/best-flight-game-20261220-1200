// ISLAND POST — aeroplane physics.
// The load decides the stall: an empty mail plane stalls at 52 kt,
// one sack aboard raises it to 58 kt, two sacks to 64 kt. Within
// 8 kt above the stall the airframe shakes (buffet) and sinks;
// below it the nose drops. Wind comes in three altitude layers —
// 8 kt near the surface, 14 kt in the middle band, 22 kt up high,
// all from 300 degrees with a slow gust riding on top. The tank
// holds 180 and burns 0.11 + 0.28 * lever^1.6 per second, so speed
// is bought with endurance. The engine runs hot at high throttle:
// temperature climbs with the square of the lever and cools toward
// ambient when the lever comes back. At 100 the power limiter caps
// thrust at 55% until the engine cools to 80, so a long full-
// throttle climb trades speed margin over the stall for height.
// Flaps are the low-speed lever: lowering them to 20 degrees
// drops the effective stall by 8 kt (two sacks: 64 to 56), but
// the deflected surface drags — sustain speed falls 12 kt and
// fuel burn rises 25% while they are down — so flap is bought
// with speed and endurance, exactly when the margin is thin.
// Pure functions only: the node checks import this module directly.

export const KT_IN_MS = 0.514444;
export const TANK_SIZE = 180;
export const SHAKE_BAND_KT = 8;
export const WIND_FROM_DEG = 300;

// Engine heat: dT/dt = HEAT_RISE * lever^2 - HEAT_COOL * (T -
// HEAT_AMBIENT), so the equilibrium temperature is HEAT_AMBIENT +
// (HEAT_RISE / HEAT_COOL) * lever^2 = 30 + 115 * lever^2. Cruise
// lever (0.65-0.75) settles at 79-95, already warm; full throttle
// (lever 0.92) settles near 127 and crosses the limit in about
// fourteen seconds from cruise temperature, so a sustained climb
// has to be flown with the temperature in mind.
export const HEAT_AMBIENT = 30;
export const HEAT_RISE = 5.75;
export const HEAT_COOL = 0.05;
export const HEAT_LIMIT = 100;
export const HEAT_RECOVER = 80;
export const HEAT_CAP_LEVER = 0.55;

// Flaps: one lever, two positions. Down at 20 degrees the wing
// stalls 8 kt slower at any load; the price is 12 kt of sustain
// speed and a quarter more fuel burn for as long as they stay
// down. The autopilot lowers them when the clean speed margin
// over the stall shrinks under 12 kt (and on final approach),
// and raises them again once the margin is back over 16 kt.
export const FLAP_DOWN_DEG = 20;
export const FLAP_STALL_RELIEF_KT = 8;
export const FLAP_DRAG_KT = 12;
export const FLAP_BURN_MULT = 1.25;

const GRAVITY = 9.81;
const MS_IN_FPM = 196.85;

// Stall speed for a given number of sacks in the hold, clean wing.
export function stallKtFor(sacks) {
  return 52 + 6 * sacks;
}

// Effective stall with the flap lever where it is: flaps down at
// 20 degrees relieve the stall by FLAP_STALL_RELIEF_KT at every
// load — 52 to 44 empty, 58 to 50 with one sack, 64 to 56 with
// two. This is the number the buffet band and the stall itself
// are measured against.
export function effectiveStallKt(sacks, flapDeg = 0) {
  return stallKtFor(sacks) - (flapDeg >= FLAP_DOWN_DEG ? FLAP_STALL_RELIEF_KT : 0);
}

// How hard the airframe is shaking at this speed, load and flap
// setting: 0 in clean air, rising to 1 at the effective stall.
export function shakeAmount(iasKt, sacks, flapDeg = 0) {
  const margin = iasKt - effectiveStallKt(sacks, flapDeg);
  if (margin >= SHAKE_BAND_KT) return 0;
  const depth = (SHAKE_BAND_KT - margin) / SHAKE_BAND_KT;
  return depth > 1 ? 1 : depth;
}

export function isStalled(iasKt, sacks, flapDeg = 0) {
  return iasKt < effectiveStallKt(sacks, flapDeg);
}

// Layer table: [ceilingFt, windKt]. The top layer is open-ended.
const WIND_LAYERS = [
  [500, 8],
  [1000, 14],
  [Infinity, 22],
];

export function layerWindKt(altFt) {
  for (const layer of WIND_LAYERS) {
    if (altFt < layer[0]) return layer[1];
  }
  return 22;
}

// Deterministic gust: two slow sine waves beating together, worth
// about plus or minus five knots.
export function gustKtAt(clock) {
  return 2.9 * Math.sin(clock * 0.83 + 0.4) + 1.8 * Math.cos(clock * 2.11);
}

// Fuel burn per second at a throttle-lever setting (0..1).
// Flaps down, the same speed costs a quarter more fuel: drag
// has to be paid for at the tank as well as at the wing.
export function burnPerSecond(lever, flapDeg = 0) {
  const clean = 0.11 + 0.28 * Math.pow(lever, 1.6);
  return flapDeg >= FLAP_DOWN_DEG ? clean * FLAP_BURN_MULT : clean;
}

// The speed a thrust setting can sustain in level flight. The
// heat limiter caps thrust at HEAT_CAP_LEVER, which sustains
// 81 kt clean: with two sacks aboard that leaves 17 kt over the
// stall, and any climb pitch eats into it. Flaps down subtract
// FLAP_DRAG_KT from whatever the thrust can sustain — under the
// limiter that is 69 kt, still 13 kt over the flapped 56 kt
// stall with two sacks, which is the trade the flap lever makes.
export function sustainKtFor(thrust, flapDeg = 0) {
  const clean = 16 + 132 * Math.pow(thrust, 1.18);
  return flapDeg >= FLAP_DOWN_DEG ? clean - FLAP_DRAG_KT : clean;
}

// Temperature the engine settles at for a held lever setting.
export function heatEquilibrium(lever) {
  return HEAT_AMBIENT + (HEAT_RISE / HEAT_COOL) * lever * lever;
}

// One heat step: quadratic heating from the lever, linear cooling
// toward ambient, and the limiter latch — it engages at HEAT_LIMIT
// and only releases once the engine has cooled to HEAT_RECOVER, so
// the cap cannot chatter on and off at the threshold.
export function advanceHeat(temp, limited, lever, dt) {
  const rate = HEAT_RISE * lever * lever - HEAT_COOL * (temp - HEAT_AMBIENT);
  const nextTemp = temp + rate * dt;
  let nextLimited = limited;
  if (!nextLimited && nextTemp >= HEAT_LIMIT) nextLimited = true;
  if (nextLimited && nextTemp <= HEAT_RECOVER) nextLimited = false;
  return { temp: nextTemp, limited: nextLimited };
}

// Wind push in knots along east/north axes, gust included. Wind
// reported FROM 300 degrees blows TOWARD 120 degrees.
export function windPushKt(altFt, clock) {
  const totalKt = Math.max(0, layerWindKt(altFt) + gustKtAt(clock));
  const towardRad = ((WIND_FROM_DEG + 180) * Math.PI) / 180;
  return {
    eastKt: Math.sin(towardRad) * totalKt,
    northKt: Math.cos(towardRad) * totalKt,
    kt: totalKt,
    fromDeg: WIND_FROM_DEG,
  };
}

function clampTo(v, lo, hi) {
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}

// Move a value toward a target by at most maxStep.
function approach(v, target, maxStep) {
  const gap = target - v;
  if (gap > maxStep) return v + maxStep;
  if (gap < -maxStep) return v - maxStep;
  return target;
}

// Wrap an angle difference into -180..180.
export function angleGapDeg(fromDeg, toDeg) {
  let gap = (toDeg - fromDeg) % 360;
  if (gap > 180) gap -= 360;
  if (gap < -180) gap += 360;
  return gap;
}

// Fresh aeroplane state. cfg: {east, north, altFt, hdgDeg, iasKt,
// lever, sacks, grounded}.
export function spawnPlane(cfg) {
  return {
    clock: 0,
    east: cfg.east,
    north: cfg.north,
    altFt: cfg.altFt,
    hdgDeg: cfg.hdgDeg,
    iasKt: cfg.iasKt ?? 0,
    pitchDeg: 0,
    bankDeg: 0,
    lever: cfg.lever ?? 0,
    engineTemp: cfg.engineTemp ?? HEAT_AMBIENT,
    heatLimited: false,
    fuelLeft: TANK_SIZE,
    sacks: cfg.sacks ?? 2,
    flapDeg: cfg.flapDeg ?? 0,
    vsFpm: 0,
    shake: 0,
    stalled: false,
    grounded: cfg.grounded ?? false,
    windKtNow: 0,
    windFromNow: WIND_FROM_DEG,
  };
}

// Advance the aeroplane one step. ctl: {pitch, roll, lever} with
// pitch/roll in -1..1 and lever the absolute throttle setting the
// mission layer has already resolved.
export function advancePlane(prev, ctl, dt) {
  const p = { ...prev };
  p.clock += dt;
  // The flap lever is a state, not a rate: a control that names
  // a flap setting moves it there this step; controls that do
  // not mention flaps leave the lever where it was.
  if (ctl.flapDeg !== undefined) p.flapDeg = ctl.flapDeg >= FLAP_DOWN_DEG ? FLAP_DOWN_DEG : 0;

  // Fuel first: an empty tank means no thrust, whatever the lever.
  if (p.fuelLeft > 0) {
    p.fuelLeft = Math.max(0, p.fuelLeft - burnPerSecond(p.lever, p.flapDeg) * dt);
  }
  // Heat follows the lever the engine is actually fed: a dry tank
  // makes no heat. While the limiter is latched, thrust is capped
  // at HEAT_CAP_LEVER even though the lever (and the burn) stay
  // high — holding full throttle against the limiter wastes fuel.
  const heat = advanceHeat(p.engineTemp, p.heatLimited, p.fuelLeft > 0 ? p.lever : 0, dt);
  p.engineTemp = heat.temp;
  p.heatLimited = heat.limited;
  let thrust = p.fuelLeft > 0 ? p.lever : 0;
  if (p.heatLimited) thrust = Math.min(thrust, HEAT_CAP_LEVER);

  // Attitude follows the stick at limited rates; bank caps at 45.
  const pitchGoal = clampTo(ctl.pitch, -1, 1) * 22;
  const bankGoal = clampTo(ctl.roll, -1, 1) * 45;
  p.pitchDeg = approach(p.pitchDeg, pitchGoal, 30 * dt);
  p.bankDeg = approach(p.bankDeg, bankGoal, 62 * dt);

  // Buffet judder rides on top of the commanded attitude. Both
  // the shake and the stall are judged against the effective
  // (flapped) stall, so lowering flap in the buffet band can
  // fly the aeroplane back into clean air at the same speed.
  p.shake = p.grounded ? 0 : shakeAmount(p.iasKt, p.sacks, p.flapDeg);
  p.stalled = !p.grounded && isStalled(p.iasKt, p.sacks, p.flapDeg);
  if (p.shake > 0) {
    p.pitchDeg += Math.sin(p.clock * 8.3) * 16 * p.shake * dt;
    p.bankDeg += Math.cos(p.clock * 6.1 + 0.7) * 22 * p.shake * dt;
  }
  if (p.stalled) {
    p.pitchDeg = approach(p.pitchDeg, -13, 42 * dt);
  }

  // Airspeed relaxes toward the speed the thrust can sustain;
  // pitch trades speed for height, buffet drag bleeds it away.
  // Under the heat limiter the sustain speed drops to 81 kt, so a
  // climb held at high pitch decays toward the buffet band.
  // Flaps down pull the sustain speed 12 kt lower still — the
  // drag side of the flap trade, felt here as slower accel.
  const sustainKt = sustainKtFor(thrust, p.flapDeg);
  let accel;
  if (p.grounded) {
    accel = thrust > 0.05 ? (sustainKt - p.iasKt) * 0.34 : -p.iasKt * 0.85;
  } else {
    accel = (sustainKt - p.iasKt) * 0.21 - p.pitchDeg * 0.52 - p.shake * 5.5;
  }
  p.iasKt = clampTo(p.iasKt + accel * dt, 0, 178);

  // Turn rate from bank and true speed: omega = g * tan(bank) / v.
  if (!p.grounded && p.iasKt > 22) {
    const speedMs = Math.max(21, p.iasKt * KT_IN_MS);
    const omegaDeg = ((GRAVITY * Math.tan((p.bankDeg * Math.PI) / 180)) / speedMs) * (180 / Math.PI);
    p.hdgDeg = (p.hdgDeg + omegaDeg * dt + 360) % 360;
  }

  // Vertical speed: the climb component of the flight path, minus
  // buffet sink, minus the deeper stall sink.
  let vs = 0;
  if (!p.grounded) {
    vs = Math.sin((p.pitchDeg * Math.PI) / 180) * p.iasKt * KT_IN_MS * MS_IN_FPM;
    vs -= p.shake * 310;
    if (p.stalled) vs -= 620;
  }
  p.vsFpm = vs;
  p.altFt += (vs / 60) * dt;

  // Ground track: air velocity along the nose plus the wind push.
  const wind = windPushKt(p.altFt, p.clock);
  p.windKtNow = wind.kt;
  p.windFromNow = wind.fromDeg;
  const hdgRad = (p.hdgDeg * Math.PI) / 180;
  const driftE = p.grounded ? 0 : wind.eastKt;
  const driftN = p.grounded ? 0 : wind.northKt;
  p.east += (Math.sin(hdgRad) * p.iasKt + driftE) * KT_IN_MS * dt;
  p.north += (Math.cos(hdgRad) * p.iasKt + driftN) * KT_IN_MS * dt;
  return p;
}

// Where a sack released right now would land: it keeps the ground
// velocity, drifts with the layer wind, and falls under gravity.
export function predictImpact(p) {
  const heightM = Math.max(0, p.altFt * 0.3048);
  const fallSec = Math.sqrt((2 * heightM) / GRAVITY);
  const gv = groundVelocityMs(p);
  return {
    east: p.east + gv.eastMs * fallSec,
    north: p.north + gv.northMs * fallSec,
    fallSec,
  };
}

export function groundVelocityMs(p) {
  const wind = windPushKt(p.altFt, p.clock);
  const hdgRad = (p.hdgDeg * Math.PI) / 180;
  return {
    eastMs: (Math.sin(hdgRad) * p.iasKt + wind.eastKt) * KT_IN_MS,
    northMs: (Math.cos(hdgRad) * p.iasKt + wind.northKt) * KT_IN_MS,
  };
}

// --- Autopilot guidance -------------------------------------------------
// The autopilot steers the GROUND TRACK, not the nose: it crabs
// into the layer wind so crosswind does not push the track off the
// route line. Altitude is flown with pitch, speed with the lever.

export function steerTrack(p, trackDeg, wantAltFt, wantKt) {
  const wind = windPushKt(p.altFt, p.clock);
  const trackRad = (trackDeg * Math.PI) / 180;
  // Wind component across the desired track, crabbed out.
  const acrossKt = wind.eastKt * Math.cos(trackRad) - wind.northKt * Math.sin(trackRad);
  const crab = (Math.asin(clampTo(acrossKt / Math.max(45, p.iasKt), -0.55, 0.55)) * 180) / Math.PI;
  const noseGoal = trackDeg - crab;
  const hdgGap = angleGapDeg(p.hdgDeg, noseGoal);
  const roll = clampTo(hdgGap / 9, -1, 1);
  const altGap = wantAltFt - p.altFt;
  const pitch = clampTo(altGap / 280, -0.6, 1);
  const targetKt = altGap > 220 ? wantKt - 9 : wantKt;
  // Heat management: as the engine approaches the limit the
  // autopilot caps its own lever — 0.80 from 82 degrees, 0.72
  // from 88 — trading climb rate for cooling margin so the power
  // limiter never has to intervene. Both caps still sustain over
  // 100 kt, well clear of the buffet band.
  const heatCap = p.engineTemp >= 88 ? 0.72 : p.engineTemp >= 82 ? 0.8 : 0.92;
  const lever = clampTo(0.65 + (targetKt - p.iasKt) * 0.034 + Math.max(0, altGap) * 0.0002, 0.16, heatCap);
  // Flap management: lower the flaps when the clean margin over
  // the stall is thin (under 12 kt — climb-out, slow ring work),
  // raise them once 16 kt of margin is back, so the lever does
  // not chatter at one speed. Final approach and the drop
  // run-in override this and hold flap down for their slow,
  // precise work.
  const marginCleanKt = p.iasKt - stallKtFor(p.sacks);
  const flapDeg = p.flapDeg >= FLAP_DOWN_DEG
    ? (marginCleanKt < 16 ? FLAP_DOWN_DEG : 0)
    : (marginCleanKt < 12 ? FLAP_DOWN_DEG : 0);
  return { pitch, roll, lever, flapDeg, hdgGapDeg: hdgGap };
}

// Steer toward a point. Returns the control plus range to the point.
export function steerToPoint(p, point) {
  const de = point.east - p.east;
  const dn = point.north - p.north;
  const rangeM = Math.hypot(de, dn);
  const trackDeg = ((Math.atan2(de, dn) * 180) / Math.PI + 360) % 360;
  const ctl = steerTrack(p, trackDeg, point.altFt, point.speedKt ?? 94);
  return { ...ctl, rangeM, trackDeg };
}

// Line following by lookahead: project the plane onto the route
// line, aim at a carrot point ahead of the projection, and steer
// the track at the carrot. Lookahead grows with speed so the
// capture stays smooth at cruise and tightens when slow.
export function followLine(p, lineStart, dirE, dirN, wantAltFt, wantKt) {
  const relE = p.east - lineStart.east;
  const relN = p.north - lineStart.north;
  const alongM = relE * dirE + relN * dirN;
  const sideM = relE * dirN - relN * dirE;
  const lookaheadM = 150 + p.iasKt * 1.5;
  const carrot = {
    east: lineStart.east + dirE * (alongM + lookaheadM),
    north: lineStart.north + dirN * (alongM + lookaheadM),
    altFt: wantAltFt,
    speedKt: wantKt,
  };
  const ctl = steerToPoint(p, carrot);
  return { ...ctl, alongM, sideM };
}
