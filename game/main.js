// ISLAND POST — mission control.
// Owns the state machine (briefing board, takeoff roll, the gate
// and drop route, the reload stop at field B, the graded arrival at
// field C, results), keyboard/mouse input, the deterministic
// autopilot that flies the validation mission, and the staged
// screenshot scenes. Simulation runs at a fixed 1/60 s step.

import { GATES, FIELDS, DROP_ZONES, SACK_CAPACITY, groundHeightFt, fieldById, thresholdPoint, runwayAxes, runwayLocal } from './course.js';
import { spawnPlane, advancePlane, predictImpact, steerToPoint, followLine, angleGapDeg, stallKtFor, effectiveStallKt, FLAP_DOWN_DEG, windPushKt } from './flight-model.js';
import { gatePoints, dropPoints, arrivalGrade, tallyMission } from './scoring.js';
import { drawScene } from './render.js';

export const STEP_SEC = 1 / 60;

// Direction of travel into a gate: from the previous gate (or from
// field A for gate 1) toward this one, as a unit vector.
export function gateApproachDir(gateIdx) {
  const gate = GATES[gateIdx];
  const from = gateIdx === 0 ? FIELDS[0] : GATES[gateIdx - 1];
  const de = gate.east - from.east;
  const dn = gate.north - from.north;
  const len = Math.hypot(de, dn) || 1;
  return { dirE: de / len, dirN: dn / len };
}

export function createMission() {
  const home = FIELDS[0];
  const ax = runwayAxes(home);
  const plane = spawnPlane({
    east: home.east - ax.alongE * 220,
    north: home.north - ax.alongN * 220,
    altFt: home.elevFt,
    hdgDeg: home.hdgDeg,
    iasKt: 0,
    lever: 0,
    sacks: SACK_CAPACITY,
    grounded: true,
  });
  return {
    plane,
    phase: 'brief',
    screen: 'board',
    gateIdx: 0,
    gatePts: [],
    gatesSkipped: 0,
    dropPts: [],
    dropped: [],
    falling: [],
    arrival: null,
    projection: null,
    reloaded: false,
    wasHeatLimited: false,
    shakeSecs: 0,
    total: 0,
    breakdown: null,
    crashed: false,
    hasFlown: false,
    climbedAway: false,
    reticle: false,
    banner: '',
    bannerUntil: 0,
    auto: false,
    legIdx: 0,
    prevSide: null,
    camOverride: null,
    planeCy: null,
    planeScale: null,
  };
}

function showBanner(state, text, seconds = 2.4) {
  state.banner = text;
  state.bannerUntil = state.plane.clock + seconds;
}

function refreshTotal(state) {
  state.total = tallyMission(state).total;
}

// A gate counts when the plane crosses the gate's plane inside the
// opening; the crossing offset blends sideways and height error.
function checkGateCrossing(state) {
  if (state.gateIdx >= GATES.length) return;
  const gate = GATES[state.gateIdx];
  const p = state.plane;
  const { dirE, dirN } = gateApproachDir(state.gateIdx);
  const relE = p.east - gate.east;
  const relN = p.north - gate.north;
  const side = relE * dirE + relN * dirN;
  const before = state.prevSide;
  state.prevSide = side;
  if (before === null || before === 0) return;
  if (Math.sign(before) === Math.sign(side)) return;
  const sidewaysM = Math.abs(relE * dirN - relN * dirE);
  const heightM = Math.abs(p.altFt - gate.altFt) * 0.3048;
  const offsetM = Math.hypot(sidewaysM, heightM);
  if (offsetM <= gate.openingM / 2) {
    const pts = gatePoints(offsetM, gate.openingM);
    state.gatePts.push(pts);
    state.gateIdx += 1;
    state.prevSide = null;
    showBanner(state, `RING ${gate.id} +${pts}`);
    refreshTotal(state);
  } else if (offsetM <= gate.openingM * 1.6) {
    showBanner(state, 'RING MISSED — LOOP BACK');
  }
}

export function releaseSack(state) {
  const p = state.plane;
  if (p.sacks <= 0 || p.grounded) return false;
  p.sacks -= 1;
  const impact = predictImpact(p);
  state.falling.push({ east: p.east, north: p.north, altFt: p.altFt, impact, fallLeft: impact.fallSec, scored: false });
  showBanner(state, `SACK AWAY · STALL NOW ${effectiveStallKt(p.sacks, p.flapDeg)} KT`);
  return true;
}

function updateFallingSacks(state, dt) {
  for (const sack of state.falling) {
    sack.fallLeft -= dt;
    const floorFt = groundHeightFt(sack.impact.east, sack.impact.north);
    sack.altFt = Math.max(floorFt, sack.altFt - 165 * dt);
    if (sack.fallLeft > 0 || sack.scored) continue;
    sack.scored = true;
    let bestZone = null;
    let bestMiss = Infinity;
    for (const zone of DROP_ZONES) {
      if (state.dropped.includes(zone.id)) continue;
      const miss = Math.hypot(sack.impact.east - zone.east, sack.impact.north - zone.north);
      if (miss < bestMiss) {
        bestMiss = miss;
        bestZone = zone;
      }
    }
    const pts = bestZone && bestMiss < 400 ? dropPoints(bestMiss) : 0;
    if (bestZone && bestMiss < 400) state.dropped.push(bestZone.id);
    state.dropPts.push(pts);
    showBanner(state, bestZone ? `DROP ${bestZone.id} +${pts} (${Math.round(bestMiss)} M)` : 'SACK LOST AT SEA', 2.8);
    refreshTotal(state);
  }
  state.falling = state.falling.filter((s) => !s.scored);
}

// Touchdown detection: on a runway, sinking gently, after having
// genuinely flown. Field B mid-route triggers the reload stop;
// anywhere else the arrival is graded and the roll-out begins.
function checkTouchdown(state) {
  const p = state.plane;
  if (p.grounded || state.phase === 'roll-a' || state.phase === 'roll-b') return;
  if (p.altFt > FIELDS[0].elevFt + 45) state.hasFlown = true;
  // Touchdown only counts after the plane has genuinely climbed
  // away from the surface since its last liftoff; otherwise the
  // buffet sink in the first airborne second would retrigger it.
  if (p.altFt > 150) state.climbedAway = true;
  if (!state.hasFlown || !state.climbedAway || p.vsFpm > -15) return;
  for (const field of FIELDS) {
    const local = runwayLocal(field, p.east, p.north);
    const overRunway = Math.abs(local.alongM) <= field.lengthM / 2 + 40 && Math.abs(local.sideM) <= 30;
    if (!overRunway || p.altFt > field.elevFt + 5 || p.vsFpm >= 60) continue;
    p.altFt = field.elevFt;
    p.grounded = true;
    if (field.id === 'B' && !state.reloaded && state.phase === 'fly') {
      state.phase = 'reload-roll';
      showBanner(state, 'TOUCHDOWN B · RELOAD', 4);
      return;
    }
    const sink = Math.max(0, -p.vsFpm);
    const align = Math.abs(angleGapDeg(p.hdgDeg, field.hdgDeg));
    const zone = Math.abs(local.alongM);
    const full = arrivalGrade(sink, align, zone);
    const grade = field.id === 'C' ? full : Math.round(full * 0.5);
    state.arrival = { grade, sinkFpm: sink, alignDeg: align, zoneM: zone, field: field.id };
    state.phase = 'rollout';
    showBanner(state, `TOUCHDOWN STRIP ${field.id} · GRADE ${grade}`, 4);
    state.breakdown = tallyMission(state);
    state.total = state.breakdown.total;
    return;
  }
  const groundFt = groundHeightFt(p.east, p.north);
  if (p.altFt <= groundFt + 2 && p.vsFpm <= 0) {
    state.crashed = true;
    state.phase = 'done';
    state.breakdown = tallyMission(state);
    state.total = state.breakdown.total;
  }
}

// Live arrival projection on final to field C: current sink and
// alignment, plus where a 3-degree glide from here would touch
// down relative to the ideal point.
function updateProjection(state) {
  const field = fieldById('C');
  const p = state.plane;
  const local = runwayLocal(field, p.east, p.north);
  const heightM = Math.max(0, (p.altFt - field.elevFt) * 0.3048);
  const glideReachM = heightM / Math.tan((3 * Math.PI) / 180);
  state.projection = {
    sinkFpm: Math.max(0, -p.vsFpm),
    alignDeg: Math.abs(angleGapDeg(p.hdgDeg, field.hdgDeg)),
    zoneM: Math.abs(local.alongM + glideReachM),
  };
}

// Nearest field within 500 m, for pinning altitude while grounded.
function homeField(p) {
  for (const field of FIELDS) {
    if (Math.hypot(p.east - field.east, p.north - field.north) < 500) return field;
  }
  return FIELDS[0];
}

export function stepMission(state, ctl, dt) {
  const p = state.plane;
  if (state.phase === 'brief' || state.phase === 'done') return state;
  if (ctl.skip && state.gateIdx < GATES.length) {
    state.gatesSkipped += 1;
    state.gatePts.push(0);
    state.gateIdx += 1;
    state.prevSide = null;
    showBanner(state, 'RING SKIPPED -150');
    refreshTotal(state);
  }
  if (ctl.drop) releaseSack(state);
  // The F key toggles the flap lever; the banner states the new
  // effective stall so the trade is announced, not silent.
  if (ctl.flapToggle) {
    p.flapDeg = p.flapDeg >= FLAP_DOWN_DEG ? 0 : FLAP_DOWN_DEG;
    showBanner(state, `FLAPS ${p.flapDeg}° · STALL ${effectiveStallKt(p.sacks, p.flapDeg)} KT`, 2.8);
  }
  if (ctl.lever !== undefined) {
    p.lever = Math.max(0, Math.min(1, ctl.lever));
  } else if (ctl.leverDelta) {
    p.lever = Math.max(0, Math.min(1, p.lever + ctl.leverDelta * dt));
  }
  state.plane = advancePlane(p, ctl, dt);
  const np = state.plane;
  // Announce limiter transitions: engaging costs climb power,
  // releasing restores it, and the pilot should know which.
  if (np.heatLimited && !state.wasHeatLimited) {
    showBanner(state, 'ENGINE HOT · POWER LIMITED · THR CAP 55%', 3);
  } else if (!np.heatLimited && state.wasHeatLimited) {
    showBanner(state, 'ENGINE COOL · FULL POWER', 3);
  }
  state.wasHeatLimited = np.heatLimited;
  if (!np.grounded && np.shake > 0.05) state.shakeSecs += np.shake * dt;
  if (np.grounded) {
    np.altFt = homeField(np).elevFt;
    if ((state.phase === 'roll-a' || state.phase === 'roll-b') && np.iasKt >= 70) {
      np.grounded = false;
      state.climbedAway = false;
      state.phase = 'fly';
      showBanner(state, state.reloaded ? 'AIRBORNE — RING 8 AHEAD' : 'AIRBORNE — RING 1 AHEAD');
    }
    if (state.phase === 'reload-roll' && np.iasKt < 30) {
      np.sacks = SACK_CAPACITY;
      state.reloaded = true;
      state.phase = 'roll-b';
      showBanner(state, `RELOADED · SACKS ${SACK_CAPACITY} · STALL ${effectiveStallKt(SACK_CAPACITY, np.flapDeg)} KT`, 3);
    }
    if (state.phase === 'rollout' && np.iasKt < 20) {
      state.phase = 'done';
      state.breakdown = tallyMission(state);
      state.total = state.breakdown.total;
    }
  }
  if (state.phase === 'fly' && state.gateIdx >= GATES.length) state.phase = 'final';
  if (state.phase === 'final') updateProjection(state);
  checkGateCrossing(state);
  updateFallingSacks(state, dt);
  checkTouchdown(state);
  if (np.clock > state.bannerUntil) state.banner = '';
  const nextZone = DROP_ZONES.find((z) => !state.dropped.includes(z.id));
  state.reticle = Boolean(nextZone && !np.grounded && Math.hypot(np.east - nextZone.east, np.north - nextZone.north) < 1400);
  return state;
}

// --- Autopilot -----------------------------------------------------------
// A fixed route card: gates 1-7, drop 1, reload at B, gates 8-9,
// drop 2, gates 10-11, drop 3, gate 12, then the arrival at C.
export function buildPlan() {
  const legs = [];
  GATES.forEach((gate, i) => {
    legs.push({ kind: 'gate', gate: gate.id });
    if (i === 6) {
      legs.push({ kind: 'drop', zone: 1 });
      legs.push({ kind: 'to-field', field: 'B' });
      legs.push({ kind: 'final', field: 'B' });
      legs.push({ kind: 'wait-reload' });
      const { dirE, dirN } = gateApproachDir(7);
      legs.push({ kind: 'rejoin', east: GATES[7].east - dirE * 900, north: GATES[7].north - dirN * 900, altFt: GATES[7].altFt, speedKt: 94 });
    }
    if (i === 8) legs.push({ kind: 'drop', zone: 2 });
    if (i === 10) legs.push({ kind: 'drop', zone: 3 });
  });
  legs.push({ kind: 'to-field', field: 'C' });
  legs.push({ kind: 'final', field: 'C' });
  return legs;
}

// Glidepath final: follow the centreline toward an aim point 460 m
// short of the ideal touchdown, holding the 3-degree height for the
// remaining distance, then flare in the last 38 ft so the float
// carries the plane onto the zone.
function finalCtl(state, field) {
  const p = state.plane;
  const ax = runwayAxes(field);
  const aim = { east: field.east - ax.alongE * 320, north: field.north - ax.alongN * 320 };
  const lineStart = { east: field.east - ax.alongE * 1700, north: field.north - ax.alongN * 1700 };
  const distToAim = Math.hypot(p.east - aim.east, p.north - aim.north);
  // Height for the carrot point ahead, not for the plane itself, so
  // the descent stays on the path instead of chasing it from below.
  const carrotDistM = Math.max(0, distToAim - (150 + p.iasKt * 1.5) * 0.5);
  const glideAltFt = field.elevFt + carrotDistM * Math.tan((3 * Math.PI) / 180) * 3.28084;
  const aglFt = p.altFt - field.elevFt;
  const wantKt = aglFt < 140 ? 70 : 79;
  const ctl = followLine(p, lineStart, ax.alongE, ax.alongN, glideAltFt, wantKt);
  // Final approach is flown flapped: the 8 kt of stall relief is
  // worth more at 70 kt than the 12 kt of drag costs, and the
  // flapped wing touches down slower and steadier.
  ctl.flapDeg = FLAP_DOWN_DEG;
  if (aglFt < 30) {
    // Firm flare: about -205 fpm of sink trades a few grade points
    // for a short, placed float instead of a long drift.
    ctl.pitch = -0.075;
    ctl.lever = 0.44;
  }
  if (aglFt < 18) {
    // Gentle de-crab in the last feet: ease the nose onto the
    // runway heading so the wheels meet the strip aligned, without
    // banking hard enough to drift off the centreline.
    ctl.roll = Math.max(-0.35, Math.min(0.35, angleGapDeg(p.hdgDeg, field.hdgDeg) / 22));
  }
  return ctl;
}

function gateLegCtl(state, leg) {
  const gate = GATES[leg.gate - 1];
  const { dirE, dirN } = gateApproachDir(leg.gate - 1);
  const entry = { east: gate.east - dirE * 1700, north: gate.north - dirN * 1700 };
  const p = state.plane;
  const alongM = (p.east - entry.east) * dirE + (p.north - entry.north) * dirN;
  if (alongM > 2150 && state.gateIdx < leg.gate) leg.reentry = true;
  if (leg.reentry) {
    const back = steerToPoint(p, { ...entry, altFt: gate.altFt, speedKt: 98 });
    if (back.rangeM < 280) leg.reentry = false;
    return back;
  }
  const sideM = Math.abs((p.east - entry.east) * dirN - (p.north - entry.north) * dirE);
  // Inside the last 750 m, home straight at the gate centre: line
  // following alone leaves a few metres of cross-track error that a
  // 40 m opening cannot forgive.
  if (1700 - alongM < 750) {
    const ctl = steerToPoint(p, { east: gate.east, north: gate.north, altFt: gate.altFt, speedKt: 88 });
    if (state.gateIdx >= leg.gate) state.legIdx += 1;
    return ctl;
  }
  const wantKt = alongM > 1100 || sideM > 40 ? 88 : 100;
  const ctl = followLine(p, entry, dirE, dirN, gate.altFt, wantKt);
  if (state.gateIdx >= leg.gate) state.legIdx += 1;
  return ctl;
}

function dropLegCtl(state, leg) {
  const zone = DROP_ZONES[leg.zone - 1];
  const p = state.plane;
  if (state.dropped.includes(zone.id) || p.sacks <= 0) {
    state.legIdx += 1;
    return null;
  }
  if (state.falling.length > 0) {
    return steerToPoint(p, { east: zone.east, north: zone.north, altFt: 520, speedKt: 88 });
  }
  if (!leg.dirE) {
    // Run in along the route direction from the previous gate to
    // the next, so the drop hands over cleanly to the next gate leg.
    const prevGate = GATES[zone.afterGate - 1];
    const nextGate = GATES[zone.afterGate];
    const de = nextGate.east - prevGate.east;
    const dn = nextGate.north - prevGate.north;
    const len = Math.hypot(de, dn) || 1;
    leg.dirE = de / len;
    leg.dirN = dn / len;
    leg.runIn = { east: zone.east - leg.dirE * 700, north: zone.north - leg.dirN * 700 };
  }
  const impact = predictImpact(p);
  const impactAlong = (impact.east - leg.runIn.east) * leg.dirE + (impact.north - leg.runIn.north) * leg.dirN;
  const impactSide = (impact.east - leg.runIn.east) * leg.dirN - (impact.north - leg.runIn.north) * leg.dirE;
  const planeAlong = (p.east - leg.runIn.east) * leg.dirE + (p.north - leg.runIn.north) * leg.dirN;
  if (leg.looping === undefined) leg.looping = planeAlong > 380;
  // Release as the predicted impact crosses the marker, low and
  // centred on the run-in line.
  if (!leg.looping && impactAlong >= 662 && impactAlong < 726 && Math.abs(impactSide) < 46 && p.altFt < 420) {
    return { pitch: 0, roll: 0, lever: 0.62, flapDeg: p.flapDeg, drop: true };
  }
  if (impactAlong >= 726 || planeAlong > 980) leg.looping = true;
  if (leg.looping) {
    const back = steerToPoint(p, { ...leg.runIn, altFt: 330, speedKt: 86 });
    if (planeAlong < 140) leg.looping = false;
    else return back;
  }
  // The run-in is slow precision work at 82 kt and 330 ft: flap
  // down gives a steadier platform (effective stall 56 kt with
  // two sacks, 50 with one) and the drag helps hold the speed
  // instead of surging through the release window.
  const runIn = followLine(p, leg.runIn, leg.dirE, leg.dirN, 330, 82);
  runIn.flapDeg = FLAP_DOWN_DEG;
  return runIn;
}

export function autopilotCtl(state, plan) {
  const p = state.plane;
  if (state.phase === 'roll-a' || state.phase === 'roll-b') {
    // Rotate from 64 kt so the nose is already up at liftoff speed.
    // The roll itself is flown clean (flap drag only slows the
    // acceleration); the margin rule lowers flap the moment the
    // climb-out margin over the 64 kt stall runs thin.
    return { pitch: p.iasKt >= 64 ? 0.55 : 0, roll: 0, lever: 0.92, flapDeg: 0 };
  }
  if (state.phase === 'reload-roll' || state.phase === 'rollout' || state.phase === 'done') {
    return { pitch: 0, roll: 0, lever: 0 };
  }
  const leg = plan[state.legIdx];
  if (!leg) return { pitch: 0, roll: 0, lever: 0.4 };
  if (leg.kind === 'gate') return gateLegCtl(state, leg);
  if (leg.kind === 'drop') {
    const ctl = dropLegCtl(state, leg);
    return ctl ?? autopilotCtl(state, plan);
  }
  if (leg.kind === 'to-field') {
    const field = fieldById(leg.field);
    const th = thresholdPoint(field);
    const ax = runwayAxes(field);
    const fix = { east: th.east - ax.alongE * 1650, north: th.north - ax.alongN * 1650, altFt: field.elevFt + 300, speedKt: 82 };
    const ctl = steerToPoint(p, fix);
    if (ctl.rangeM < 280) state.legIdx += 1;
    return ctl;
  }
  if (leg.kind === 'final') {
    if (leg.field === 'B' && (state.phase === 'reload-roll' || state.reloaded)) {
      state.legIdx += 1;
      return autopilotCtl(state, plan);
    }
    return finalCtl(state, fieldById(leg.field));
  }
  if (leg.kind === 'wait-reload') {
    if (state.reloaded && state.phase === 'fly') {
      state.legIdx += 1;
      return autopilotCtl(state, plan);
    }
    return { pitch: 0, roll: 0, lever: 0 };
  }
  // rejoin
  const ctl = steerToPoint(p, leg);
  if (ctl.rangeM < 240) state.legIdx += 1;
  return ctl;
}

// --- Screenshot staging ---------------------------------------------------
// Each staged scene is a real mission state, frozen: the renderer
// draws exactly what gameplay would draw from that state.
export function stageShot(state, shot) {
  const p = state.plane;
  state.screen = null;
  state.banner = '';
  if (shot === 'board') {
    state.screen = 'board';
    state.phase = 'brief';
    Object.assign(p, { clock: 0, fuelLeft: 180, sacks: 2 });
  } else if (shot === 'flight') {
    // One hundred and fifty metres short of gate 7 on its approach
    // line, both sacks still aboard, flying slightly below the ring
    // centre so the enlarged aeroplane threads the lower half of
    // the ring: chain band, gate, instruments, mission strip and
    // the drop-cam inset all share the frame. Flaps are down for
    // the threading: at 76 kt the clean margin over the 64 kt
    // stall is 12 kt, and the flapped stall of 56 kt stretches it
    // to 20 kt — the drag and burn price is stated in the chain
    // band beside the relief. The engine is staged hot — 94
    // degrees, six under the power limit — so the heat tradeoff
    // reads in the same frame: keep the lever up and thrust caps
    // at 55% (69 kt flapped, a 13 kt margin over the 56 kt stall),
    // ease off and it cools.
    const gate = GATES[6];
    const { dirE, dirN } = gateApproachDir(6);
    state.phase = 'fly';
    Object.assign(p, {
      east: gate.east - dirE * 150,
      north: gate.north - dirN * 150,
      altFt: 900,
      hdgDeg: ((Math.atan2(dirE, dirN) * 180) / Math.PI + 360) % 360,
      iasKt: 76,
      lever: 0.88,
      flapDeg: FLAP_DOWN_DEG,
      engineTemp: 94,
      heatLimited: false,
      fuelLeft: 118,
      sacks: 2,
      clock: 210,
      bankDeg: 5,
      pitchDeg: 3,
      shake: 0,
      stalled: false,
      grounded: false,
    });
    p.windKtNow = windPushKt(p.altFt, p.clock).kt;
    state.gateIdx = 6;
    state.gatePts = [138, 124, 131, 118, 142, 109];
    state.camOverride = { backM: 70, upFt: 134, focal: 950 };
    state.planeCy = 330;
    state.planeScale = 1.25;
    refreshTotal(state);
  } else if (shot === 'stall') {
    state.screen = 'stall';
    state.phase = 'brief';
    Object.assign(p, { clock: 0, fuelLeft: 180, sacks: 2 });
  } else if (shot === 'landing') {
    // Short final to field C: runway centred, PAPI on path, the
    // projected grade carrying its three live numbers. Flaps are
    // down as the autopilot flies every final: with the hold
    // empty the flapped stall is 44 kt, a 28 kt margin at 72 kt.
    state.phase = 'final';
    Object.assign(p, {
      east: 8950,
      north: 80,
      altFt: 128,
      hdgDeg: 270,
      iasKt: 72,
      lever: 0.34,
      flapDeg: FLAP_DOWN_DEG,
      engineTemp: 48,
      heatLimited: false,
      fuelLeft: 57,
      sacks: 0,
      clock: 330,
      bankDeg: 1,
      pitchDeg: 2,
      shake: 0,
      stalled: false,
      grounded: false,
      vsFpm: -132,
    });
    p.windKtNow = windPushKt(p.altFt, p.clock).kt;
    state.gateIdx = 12;
    state.gatePts = [138, 124, 131, 118, 142, 109, 126, 97, 133, 121, 115, 108];
    state.dropPts = [210, 176, 154];
    state.dropped = [1, 2, 3];
    state.reloaded = true;
    state.projection = { sinkFpm: 132, alignDeg: 2, zoneM: 38 };
    state.camOverride = { backM: 70, upFt: 32, focal: 1100 };
    refreshTotal(state);
  }
  return state;
}

// --- Browser boot ----------------------------------------------------------
function bootBrowser() {
  const canvas = document.getElementById('game-canvas');
  const ctx = canvas.getContext('2d');
  const params = new URLSearchParams(location.search);
  const shot = params.get('shot');
  const state = createMission();
  const plan = buildPlan();
  if (shot) {
    stageShot(state, shot);
    const drawStatic = () => {
      drawScene(ctx, state);
      requestAnimationFrame(drawStatic);
    };
    drawStatic();
    window.__islandPostReady = true;
    return;
  }
  if (params.get('autopilot') === '1') {
    state.auto = true;
    state.screen = null;
    state.phase = 'roll-a';
  }
  const keys = new Set();
  let mouseSteer = null;
  let mouseDrop = false;
  let flapPending = false;
  addEventListener('keydown', (e) => {
    keys.add(e.code);
    if (e.code === 'KeyF' && !e.repeat) flapPending = true;
    if (e.code === 'Tab') {
      e.preventDefault();
      state.screen = state.screen === 'stall' ? (state.phase === 'brief' ? 'board' : null) : 'stall';
    }
    if (e.code === 'Enter' && state.phase === 'brief') {
      state.screen = null;
      state.phase = 'roll-a';
    }
    if (e.code === 'KeyR') {
      const keepAuto = state.auto;
      Object.assign(state, createMission(), { phase: 'roll-a', screen: null, auto: keepAuto });
    }
    if (e.code === 'Space') e.preventDefault();
  });
  addEventListener('keyup', (e) => keys.delete(e.code));
  canvas.addEventListener('mousemove', (e) => {
    const rect = canvas.getBoundingClientRect();
    mouseSteer = { x: (e.clientX - rect.left) / rect.width - 0.5, y: (e.clientY - rect.top) / rect.height - 0.5 };
  });
  canvas.addEventListener('mousedown', () => {
    mouseDrop = true;
  });
  let accumulator = 0;
  let last = performance.now();
  const frame = (now) => {
    accumulator += Math.min(0.25, (now - last) / 1000);
    last = now;
    while (accumulator >= STEP_SEC) {
      accumulator -= STEP_SEC;
      if (!state.screen) {
        let ctl;
        if (state.auto) {
          ctl = autopilotCtl(state, plan);
        } else {
          const pitchKeys = (keys.has('ArrowUp') || keys.has('KeyW') ? 1 : 0) - (keys.has('ArrowDown') || keys.has('KeyS') ? 1 : 0);
          const rollKeys = (keys.has('ArrowRight') || keys.has('KeyD') ? 1 : 0) - (keys.has('ArrowLeft') || keys.has('KeyA') ? 1 : 0);
          ctl = {
            pitch: mouseSteer ? Math.max(-1, Math.min(1, pitchKeys - mouseSteer.y * 1.6)) : pitchKeys,
            roll: mouseSteer ? Math.max(-1, Math.min(1, rollKeys + mouseSteer.x * 1.8)) : rollKeys,
            leverDelta: (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 0.55 : 0) - (keys.has('ControlLeft') || keys.has('ControlRight') ? 0.55 : 0),
            drop: keys.has('Space') || mouseDrop,
            skip: keys.has('KeyX'),
            flapToggle: flapPending,
          };
          mouseDrop = false;
          flapPending = false;
        }
        stepMission(state, ctl, STEP_SEC);
      }
    }
    drawScene(ctx, state);
    if (state.phase === 'done' && !window.__missionResult) {
      window.__missionResult = { score: state.breakdown, crashed: state.crashed, fuel: state.plane.fuelLeft, landing: state.arrival };
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  window.__islandPostReady = true;
}

if (typeof document !== 'undefined') {
  bootBrowser();
}
