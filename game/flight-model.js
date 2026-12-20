// ISLAND POST flight model: stall speed set by the sacks aboard
// (52 / 58 / 64 kt), a buffet band below stall + 8 kt, three wind
// layers with gusts, and throttle-driven fuel burn. Pure functions of
// state — no DOM — so the node autopilot check can import this file.

export const KT_TO_MS = 0.514444;
export const FUEL_CAPACITY = 180;
export const BUFFET_MARGIN_KT = 8;

export function stallSpeedKt(cargoSacks) {
  // Each sack aboard raises the stall speed by 6 kt: 52 kt empty,
  // 58 kt with one sack, 64 kt with two. Dropping a sack is therefore
  // a visible decision: the stall speed falls the moment it leaves.
  return 52 + 6 * cargoSacks;
}

export function buffetState(speedKt, cargoSacks) {
  // marginKt > 8: clean air. 0..8: buffet — the airframe shakes and
  // sink grows. Below 0: stalled.
  const stallKt = stallSpeedKt(cargoSacks);
  const marginKt = speedKt - stallKt;
  const buffet = marginKt < BUFFET_MARGIN_KT ? Math.min(1, (BUFFET_MARGIN_KT - marginKt) / BUFFET_MARGIN_KT) : 0;
  return { stallKt, marginKt, buffet, stalled: marginKt < 0 };
}

export function windAtAltitudeFt(ft) {
  if (ft < 500) return { kt: 8, fromDeg: 270 };
  if (ft <= 1000) return { kt: 14, fromDeg: 300 };
  return { kt: 22, fromDeg: 330 };
}

export function gustKt(t) {
  return 3.2 * Math.sin(t * 0.9) + 1.5 * Math.sin(t * 2.27 + 0.8);
}

export function fuelBurnPerSec(throttle) {
  // Cruise at 0.65 throttle burns 0.25/s (about 12 minutes on 180);
  // full throttle burns 0.39/s. The reload detour at strip B makes
  // the route long enough that flat-out flying still runs dry.
  return 0.11 + 0.28 * Math.pow(throttle, 1.6);
}

export function windVectorKt(ft, t) {
  const layer = windAtAltitudeFt(ft);
  const speed = Math.max(0, layer.kt + gustKt(t));
  const towardRad = ((layer.fromDeg + 180) * Math.PI) / 180;
  return { vxKt: Math.sin(towardRad) * speed, vyKt: Math.cos(towardRad) * speed, kt: speed, fromDeg: layer.fromDeg };
}

export function newFlightState(start) {
  return {
    t: 0,
    x: start.x,
    y: start.y,
    altFt: start.altFt,
    headingDeg: start.headingDeg,
    speedKt: start.speedKt ?? 0,
    pitchDeg: 0,
    bankDeg: 0,
    throttle: start.throttle ?? 0,
    fuel: FUEL_CAPACITY,
    cargoSacks: start.cargoSacks ?? 2,
    verticalFpm: 0,
    stalled: false,
    buffet: 0,
    onGround: start.onGround ?? false,
    windKt: 0,
    windFromDeg: 270,
  };
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function moveToward(v, target, maxStep) {
  if (v < target) return Math.min(target, v + maxStep);
  return Math.max(target, v - maxStep);
}

export function stepFlight(state, input, dt) {
  const s = { ...state };
  s.t += dt;
  const burn = s.fuel > 0 ? fuelBurnPerSec(s.throttle) : 0;
  s.fuel = Math.max(0, s.fuel - burn * dt);
  const power = s.fuel > 0 ? s.throttle : 0;

  // Pitch and roll answer at fixed rates; bank is capped at 45 degrees.
  const wantPitch = clamp(input.pitch, -1, 1) * 22;
  const wantBank = clamp(input.roll, -1, 1) * 45;
  s.pitchDeg = moveToward(s.pitchDeg, wantPitch, 28 * dt);
  s.bankDeg = moveToward(s.bankDeg, wantBank, 60 * dt);

  // Buffet shake: in the band below stall + 8 kt the nose and wings
  // judder, more the deeper the margin is eaten.
  const buf = buffetState(s.speedKt, s.cargoSacks);
  s.buffet = s.onGround ? 0 : buf.buffet;
  s.stalled = !s.onGround && buf.stalled;
  if (!s.onGround && buf.buffet > 0) {
    s.pitchDeg += Math.sin(s.t * 9.1) * 5 * buf.buffet * dt * 4;
    s.bankDeg += Math.sin(s.t * 6.7 + 1.3) * 7 * buf.buffet * dt * 4;
  }

  // Speed chases a throttle equilibrium (about 95 kt near 0.65, 145 kt
  // flat out); climbing bleeds speed, diving gains it, buffet drags.
  const equilibriumKt = 20 + 125 * Math.pow(power, 1.1);
  let accelKtPerSec = (equilibriumKt - s.speedKt) * 0.22 - s.pitchDeg * 0.55;
  accelKtPerSec -= buf.buffet * 6;
  if (s.onGround) accelKtPerSec = power > 0.05 ? (equilibriumKt - s.speedKt) * 0.35 : -s.speedKt * 0.8;
  s.speedKt = clamp(s.speedKt + accelKtPerSec * dt, 0, 175);

  if (s.stalled) {
    s.pitchDeg = moveToward(s.pitchDeg, -14, 40 * dt);
  }

  // Coordinated turn: rate from bank and speed.
  if (!s.onGround && s.speedKt > 20) {
    const turnDegPerSec = (1091 * Math.tan((s.bankDeg * Math.PI) / 180)) / Math.max(40, s.speedKt);
    s.headingDeg = (s.headingDeg + turnDegPerSec * dt + 360) % 360;
  }

  // Vertical speed from pitch and airspeed, minus the buffet sink and
  // the deeper stall sink.
  let fpm = Math.sin((s.pitchDeg * Math.PI) / 180) * s.speedKt * 101.27;
  fpm -= buf.buffet * 320;
  if (s.stalled) fpm -= 650;
  if (s.onGround) fpm = 0;
  s.verticalFpm = fpm;
  s.altFt += (fpm / 60) * dt;

  // Ground track: air velocity along heading plus the wind layer's push.
  const wind = windVectorKt(s.altFt, s.t);
  s.windKt = wind.kt;
  s.windFromDeg = wind.fromDeg;
  const headRad = (s.headingDeg * Math.PI) / 180;
  const vxKt = Math.sin(headRad) * s.speedKt + (s.onGround ? 0 : wind.vxKt);
  const vyKt = Math.cos(headRad) * s.speedKt + (s.onGround ? 0 : wind.vyKt);
  s.x += vxKt * KT_TO_MS * dt;
  s.y += vyKt * KT_TO_MS * dt;
  return s;
}

export function sackImpactPoint(state) {
  // A dropped sack keeps the aircraft's ground velocity, drifts with
  // the wind layer, and falls under gravity from the release altitude.
  const heightM = Math.max(0, state.altFt * 0.3048);
  const fallSec = Math.sqrt((2 * heightM) / 9.81);
  const wind = windVectorKt(state.altFt, state.t);
  const headRad = (state.headingDeg * Math.PI) / 180;
  const vx = (Math.sin(headRad) * state.speedKt + wind.vxKt) * KT_TO_MS;
  const vy = (Math.cos(headRad) * state.speedKt + wind.vyKt) * KT_TO_MS;
  return { x: state.x + vx * fallSec, y: state.y + vy * fallSec, fallSec };
}

export function headingErrorDeg(fromDeg, toDeg) {
  let err = (toDeg - fromDeg) % 360;
  if (err > 180) err -= 360;
  if (err < -180) err += 360;
  return err;
}

export function autopilotHeadingInput(state, trackHeadingDeg, altFt, speedKt) {
  // Crab into the wind layer so the ground track, not just the nose,
  // follows the desired heading: without this a 13 kt crosswind leaves
  // a steady cross-track error larger than a small ring.
  const wind = windVectorKt(state.altFt, state.t);
  const trackRad = (trackHeadingDeg * Math.PI) / 180;
  const windPerpKt = wind.vxKt * Math.cos(trackRad) - wind.vyKt * Math.sin(trackRad);
  const crabDeg = (Math.asin(clamp(windPerpKt / Math.max(45, state.speedKt), -0.6, 0.6)) * 180) / Math.PI;
  const desiredHeading = trackHeadingDeg - crabDeg;
  const err = headingErrorDeg(state.headingDeg, desiredHeading);
  const roll = clamp(err / 10, -1, 1);
  const altErrFt = altFt - state.altFt;
  const pitch = clamp(altErrFt / 300, -0.65, 1);
  const cruiseKt = altErrFt > 200 ? (speedKt ?? 95) - 10 : (speedKt ?? 95);
  const speedErr = cruiseKt - state.speedKt;
  const throttle = clamp(0.66 + speedErr * 0.035 + Math.max(0, altErrFt) * 0.0002, 0.15, 0.92);
  return { pitch, roll, throttle, headingErrDeg: err };
}

export function autopilotInput(state, target) {
  // Deterministic waypoint follower shared by the in-game autopilot
  // mode and the node validation check. target: {x, y, altFt, speedKt}.
  const dx = target.x - state.x;
  const dy = target.y - state.y;
  const distM = Math.hypot(dx, dy);
  const trackHeading = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
  return { ...autopilotHeadingInput(state, trackHeading, target.altFt, target.speedKt), distM };
}

export function groundVelocityMs(state) {
  const wind = windVectorKt(state.altFt, state.t);
  const rad = (state.headingDeg * Math.PI) / 180;
  return {
    vx: (Math.sin(rad) * state.speedKt + wind.vxKt) * KT_TO_MS,
    vy: (Math.cos(rad) * state.speedKt + wind.vyKt) * KT_TO_MS,
  };
}
