// ISLAND POST main: fixed-step loop, keyboard and mouse input, the
// mission state machine (board, takeoff, rings and drops, reload
// landing at strip B, approach, rollout, results), an autopilot mode
// and deterministic screenshot staging.

import { RINGS, STRIPS, DROP_TARGETS, MAX_SACKS, terrainHeightAt, stripThreshold, stripByName } from './course.js';
import { newFlightState, stepFlight, autopilotInput, autopilotHeadingInput, groundVelocityMs, sackImpactPoint, headingErrorDeg, stallSpeedKt } from './flight-model.js';
import { ringScore, dropScore, landingGrade, missionScore } from './scoring.js';
import { drawScene } from './render.js';

const DT = 1 / 60;

export function createMission() {
  const stripA = STRIPS[0];
  const rad = (stripA.headingDeg * Math.PI) / 180;
  const flight = newFlightState({
    x: stripA.x - Math.sin(rad) * 220,
    y: stripA.y - Math.cos(rad) * 220,
    altFt: stripA.elevFt,
    headingDeg: stripA.headingDeg,
    speedKt: 0,
    throttle: 0,
    onGround: true,
    cargoSacks: MAX_SACKS,
  });
  return {
    flight,
    phase: 'ready',
    screen: 'board',
    activeRing: 0,
    ringScores: [],
    ringsSkipped: 0,
    dropScores: [],
    droppedTargets: [],
    sacksFalling: [],
    landing: null,
    projected: null,
    reloaded: false,
    buffetSeconds: 0,
    score: 0,
    scoreBreakdown: null,
    crashed: false,
    hasFlown: false,
    showReticle: false,
    message: '',
    messageUntil: 0,
    autopilot: false,
    planIndex: 0,
    prevRingSide: null,
    stageCam: null,
    stagePlaneScale: null,
  };
}

function ringNormal(index) {
  const ring = RINGS[index];
  const prev = index === 0 ? { x: STRIPS[0].x, y: STRIPS[0].y } : RINGS[index - 1];
  const dx = ring.x - prev.x;
  const dy = ring.y - prev.y;
  const len = Math.hypot(dx, dy) || 1;
  return { nx: dx / len, ny: dy / len };
}

function checkRingPass(state) {
  if (state.activeRing >= RINGS.length) return;
  const ring = RINGS[state.activeRing];
  const f = state.flight;
  const { nx, ny } = ringNormal(state.activeRing);
  const side = (f.x - ring.x) * nx + (f.y - ring.y) * ny;
  const prev = state.prevRingSide;
  state.prevRingSide = side;
  if (prev === null || prev === 0 || Math.sign(prev) === Math.sign(side)) return;
  const perpM = Math.abs((f.x - ring.x) * ny - (f.y - ring.y) * nx);
  const altM = Math.abs(f.altFt - ring.altFt) * 0.3048;
  const offsetM = Math.hypot(perpM, altM);
  if (offsetM <= ring.diameterM / 2) {
    const gained = ringScore(offsetM, ring.diameterM);
    state.ringScores.push(gained);
    state.activeRing += 1;
    state.prevRingSide = null;
    state.message = `RING ${ring.n} +${gained}`;
    state.messageUntil = f.t + 2.4;
    state.score = missionScore(state).total;
  } else if (offsetM <= ring.diameterM * 1.6) {
    state.message = 'RING MISSED — LOOP BACK';
    state.messageUntil = f.t + 2.4;
  }
}

export function dropSack(state) {
  const f = state.flight;
  if (f.cargoSacks <= 0 || f.onGround) return false;
  f.cargoSacks -= 1;
  const impact = sackImpactPoint(f);
  state.sacksFalling.push({ x: f.x, y: f.y, altFt: f.altFt, impact, fallLeft: impact.fallSec });
  state.message = `SACK AWAY · STALL NOW ${stallSpeedKt(f.cargoSacks)} KT`;
  state.messageUntil = f.t + 2.4;
  return true;
}

function updateSacks(state, dt) {
  for (const sack of state.sacksFalling) {
    sack.fallLeft -= dt;
    sack.altFt = Math.max(terrainHeightAt(sack.impact.x, sack.impact.y), sack.altFt - 160 * dt);
    if (sack.fallLeft <= 0 && !sack.scored) {
      sack.scored = true;
      let best = null;
      let bestDist = Infinity;
      for (const target of DROP_TARGETS) {
        if (state.droppedTargets.includes(target.n)) continue;
        const d = Math.hypot(sack.impact.x - target.x, sack.impact.y - target.y);
        if (d < bestDist) {
          bestDist = d;
          best = target;
        }
      }
      const gained = best && bestDist < 400 ? dropScore(bestDist) : 0;
      if (best && bestDist < 400) state.droppedTargets.push(best.n);
      state.dropScores.push(gained);
      state.message = best ? `DROP ${best.n} +${gained} (${Math.round(bestDist)} M)` : 'SACK LOST AT SEA';
      state.messageUntil = state.flight.t + 2.8;
      state.score = missionScore(state).total;
    }
  }
  state.sacksFalling = state.sacksFalling.filter((s) => !s.scored);
}

function stripLocal(strip, x, y) {
  const rad = (strip.headingDeg * Math.PI) / 180;
  const fx = Math.sin(rad);
  const fy = Math.cos(rad);
  const rx = Math.cos(rad);
  const ry = -Math.sin(rad);
  const dx = x - strip.x;
  const dy = y - strip.y;
  return { alongM: dx * fx + dy * fy, sideM: dx * rx + dy * ry };
}

function checkTouchdown(state) {
  const f = state.flight;
  if (f.onGround || state.phase === 'takeoff' || state.phase === 'takeoff-b') return;
  if (f.altFt > STRIPS[0].elevFt + 45) state.hasFlown = true;
  if (!state.hasFlown || f.verticalFpm > -15) return;
  for (const strip of STRIPS) {
    const local = stripLocal(strip, f.x, f.y);
    const onStrip = Math.abs(local.alongM) <= strip.lengthM / 2 + 40 && Math.abs(local.sideM) <= 30;
    if (onStrip && f.altFt <= strip.elevFt + 4 && f.verticalFpm < 60) {
      f.altFt = strip.elevFt;
      f.onGround = true;
      if (strip.name === 'B' && !state.reloaded && state.phase === 'mission') {
        // The reload landing: roll to a stop, take two fresh sacks
        // aboard (stall back up to 64 kt), and take off again.
        state.phase = 'reload-roll';
        state.message = 'TOUCHDOWN B · RELOAD';
        state.messageUntil = f.t + 4;
        return;
      }
      const sinkFpm = Math.max(0, -f.verticalFpm);
      const alignDeg = Math.abs(headingErrorDeg(f.headingDeg, strip.headingDeg));
      const zoneM = Math.abs(local.alongM);
      const grade = strip.name === 'C' ? landingGrade(sinkFpm, alignDeg, zoneM) : Math.round(landingGrade(sinkFpm, alignDeg, zoneM) * 0.5);
      state.landing = { grade, sinkFpm, alignDeg, zoneM, strip: strip.name };
      state.phase = 'rollout';
      state.message = `TOUCHDOWN STRIP ${strip.name} · GRADE ${grade}`;
      state.messageUntil = f.t + 4;
      state.scoreBreakdown = missionScore(state);
      state.score = state.scoreBreakdown.total;
      return;
    }
  }
  const groundFt = terrainHeightAt(f.x, f.y);
  if (f.altFt <= groundFt + 2 && f.verticalFpm <= 0) {
    state.crashed = true;
    state.phase = 'results';
    state.scoreBreakdown = missionScore(state);
    state.score = state.scoreBreakdown.total;
  }
}

function updateProjectedGrade(state) {
  // Live projection of the touchdown grade on final to strip C: sink
  // now, alignment now, and where the 3-degree glidepath from the
  // current height would put the wheels relative to the ideal point.
  const strip = stripByName('C');
  const f = state.flight;
  const local = stripLocal(strip, f.x, f.y);
  const aglM = Math.max(0, (f.altFt - strip.elevFt) * 0.3048);
  const glideDistM = aglM / Math.tan((3 * Math.PI) / 180);
  const touchdownAlongM = local.alongM + glideDistM;
  state.projected = {
    sinkFpm: Math.max(0, -f.verticalFpm),
    alignDeg: Math.abs(headingErrorDeg(f.headingDeg, strip.headingDeg)),
    zoneM: Math.abs(touchdownAlongM),
  };
}

export function stepMission(state, input, dt) {
  const f = state.flight;
  if (state.phase === 'ready' || state.phase === 'results') return state;
  if (input.skipRing && state.activeRing < RINGS.length) {
    state.ringsSkipped += 1;
    state.ringScores.push(0);
    state.activeRing += 1;
    state.prevRingSide = null;
    state.message = 'RING SKIPPED -150';
    state.messageUntil = f.t + 2.4;
    state.score = missionScore(state).total;
  }
  if (input.drop) dropSack(state);
  f.throttle = Math.max(0, Math.min(1, f.throttle + (input.throttleDelta ?? 0) * dt));
  if (input.throttle !== undefined) f.throttle = Math.max(0, Math.min(1, input.throttle));
  state.flight = stepFlight(f, input, dt);
  const nf = state.flight;
  if (!nf.onGround && nf.buffet > 0.05) state.buffetSeconds += nf.buffet * dt;
  if (nf.onGround) {
    const strip = STRIPS.find((s) => Math.hypot(nf.x - s.x, nf.y - s.y) < 500) ?? STRIPS[0];
    nf.altFt = strip.elevFt;
    if ((state.phase === 'takeoff' || state.phase === 'takeoff-b') && nf.speedKt >= 70) {
      nf.onGround = false;
      state.phase = 'mission';
      state.message = state.reloaded ? 'AIRBORNE — RING 8 AHEAD' : 'AIRBORNE — RING 1 AHEAD';
      state.messageUntil = nf.t + 2.4;
    }
    if (state.phase === 'reload-roll' && nf.speedKt < 30) {
      nf.cargoSacks = MAX_SACKS;
      state.reloaded = true;
      state.phase = 'takeoff-b';
      state.message = `RELOADED · SACKS ${MAX_SACKS} · STALL ${stallSpeedKt(MAX_SACKS)} KT`;
      state.messageUntil = nf.t + 3;
    }
    if (state.phase === 'rollout' && nf.speedKt < 20) {
      state.phase = 'results';
      state.scoreBreakdown = missionScore(state);
      state.score = state.scoreBreakdown.total;
    }
  }
  if (state.phase === 'mission' && state.activeRing >= RINGS.length) state.phase = 'approach';
  if (state.phase === 'approach') updateProjectedGrade(state);
  checkRingPass(state);
  updateSacks(state, dt);
  checkTouchdown(state);
  if (nf.t > state.messageUntil) state.message = '';
  // The world reticle shows when a drop target is within reach.
  const nextTarget = DROP_TARGETS.find((t) => !state.droppedTargets.includes(t.n));
  state.showReticle = Boolean(nextTarget && !nf.onGround && Math.hypot(nf.x - nextTarget.x, nf.y - nextTarget.y) < 1400);
  return state;
}

// The autopilot flies a fixed plan: rings 1-7, drop 1, the reload
// landing at strip B, rings 8-9, drop 2, rings 10-11, drop 3, ring
// 12, then a glidepath approach to strip C.
export function buildAutopilotPlan() {
  const plan = [];
  RINGS.forEach((ring, i) => {
    plan.push({ kind: 'ring', ring: ring.n, x: ring.x, y: ring.y, altFt: ring.altFt, speedKt: 96 });
    if (i === 6) {
      plan.push({ kind: 'drop', target: 1 });
      plan.push({ kind: 'approach-b' });
      plan.push({ kind: 'final-b' });
      plan.push({ kind: 'reload' });
      const ring8 = RINGS[7];
      const { nx, ny } = ringNormal(7);
      plan.push({ kind: 'rejoin', x: ring8.x - nx * 900, y: ring8.y - ny * 900, altFt: ring8.altFt, speedKt: 96 });
    }
    if (i === 8) plan.push({ kind: 'drop', target: 2 });
    if (i === 10) plan.push({ kind: 'drop', target: 3 });
  });
  plan.push({ kind: 'approach' });
  plan.push({ kind: 'final' });
  return plan;
}

function lineFollowInput(state, entry, dirX, dirY, altFt, speedKt) {
  // Direct cross-track control on a line: steer the ground track by
  // the line heading minus a correction from cross-track error and
  // its rate, which converges from a misaligned entry heading.
  const f = state.flight;
  const crossTrackM = (f.x - entry.x) * dirY - (f.y - entry.y) * dirX;
  const lineHeadingDeg = ((Math.atan2(dirX, dirY) * 180) / Math.PI + 360) % 360;
  const gv = groundVelocityMs(f);
  const ctRateMs = gv.vx * dirY - gv.vy * dirX;
  const correctionDeg = Math.max(-45, Math.min(45, (Math.atan2(crossTrackM, 150) * 180) / Math.PI + ctRateMs * 0.3));
  return { input: autopilotHeadingInput(f, lineHeadingDeg - correctionDeg, altFt, speedKt), crossTrackM };
}

function finalApproachInput(state, strip) {
  // Line-follow the strip centreline on a 3-degree glidepath to an
  // aim point 460 m before the ideal touchdown point, then flare so
  // the float carries the aircraft onto the zone.
  const f = state.flight;
  const rad = (strip.headingDeg * Math.PI) / 180;
  const dirX = Math.sin(rad);
  const dirY = Math.cos(rad);
  const aim = { x: strip.x - dirX * 460, y: strip.y - dirY * 460 };
  const lineStart = { x: strip.x - dirX * 1600, y: strip.y - dirY * 1600 };
  const s = (f.x - lineStart.x) * dirX + (f.y - lineStart.y) * dirY;
  const distToAim = Math.hypot(f.x - aim.x, f.y - aim.y);
  const glideAlt = strip.elevFt + distToAim * Math.tan((3 * Math.PI) / 180) * 3.28084;
  const aglFt = f.altFt - strip.elevFt;
  const carrotS = Math.max(0, Math.min(1700, s + 200));
  const carrot = { x: lineStart.x + dirX * carrotS, y: lineStart.y + dirY * carrotS, altFt: glideAlt, speedKt: aglFt < 140 ? 70 : 79 };
  const input = autopilotInput(f, carrot);
  if (aglFt < 38) {
    // Flare: hold about -1 degree so sink settles near 140 fpm, with
    // enough throttle to keep speed above the stall through the float.
    input.pitch = -0.055;
    input.throttle = 0.48;
  }
  return input;
}

export function autopilotStep(state, plan) {
  const f = state.flight;
  if (state.phase === 'takeoff' || state.phase === 'takeoff-b') {
    return { pitch: f.speedKt >= 70 ? 0.55 : 0, roll: 0, throttle: 0.92 };
  }
  if (state.phase === 'reload-roll' || state.phase === 'rollout' || state.phase === 'results') {
    return { pitch: 0, roll: 0, throttle: 0 };
  }
  const leg = plan[state.planIndex];
  if (!leg) return { pitch: 0, roll: 0, throttle: 0.4 };
  if (leg.kind === 'ring') {
    const { nx, ny } = ringNormal(leg.ring - 1);
    const entry = { x: leg.x - nx * 1600, y: leg.y - ny * 1600 };
    const s = (f.x - entry.x) * nx + (f.y - entry.y) * ny;
    const crossTrackM = (f.x - entry.x) * ny - (f.y - entry.y) * nx;
    if (s > 2050 && state.activeRing < leg.ring) leg.reentry = true;
    if (leg.reentry) {
      // Overshot the ring plane without scoring: fly back to the
      // line's entry point (1600 m before the ring) and take a fresh
      // run-in, so the cross-track law starts with a small error and
      // a full run to settle it.
      const back = autopilotInput(f, { x: entry.x, y: entry.y, altFt: leg.altFt, speedKt: 100 });
      if (back.distM < 260) leg.reentry = false;
      return back;
    }
    const { input } = lineFollowInput(state, entry, nx, ny, leg.altFt, s > 1150 || Math.abs(crossTrackM) > 50 ? 86 : 96);
    if (state.activeRing >= leg.ring) state.planIndex += 1;
    return input;
  }
  if (leg.kind === 'drop') {
    const target = DROP_TARGETS[leg.target - 1];
    if (state.droppedTargets.includes(target.n) || f.cargoSacks <= 0) {
      state.planIndex += 1;
      return autopilotStep(state, plan);
    }
    if (state.sacksFalling.length > 0) {
      return autopilotInput(f, { x: target.x, y: target.y, altFt: 520, speedKt: 90 });
    }
    if (!leg.dir) {
      // Approach along the prev-ring to next-ring travel direction, so
      // the drop run hands the aircraft to the next leg already on
      // its line instead of crossing that ring's plane off-centre.
      const prevRing = RINGS[target.afterRing - 1];
      const nextRing = RINGS[target.afterRing];
      const dx = nextRing.x - prevRing.x;
      const dy = nextRing.y - prevRing.y;
      const len = Math.hypot(dx, dy) || 1;
      leg.dir = { x: dx / len, y: dy / len };
      leg.runIn = { x: target.x - leg.dir.x * 650, y: target.y - leg.dir.y * 650 };
    }
    const impact = sackImpactPoint(f);
    const s = (f.x - leg.runIn.x) * leg.dir.x + (f.y - leg.runIn.y) * leg.dir.y;
    const impactS = (impact.x - leg.runIn.x) * leg.dir.x + (impact.y - leg.runIn.y) * leg.dir.y;
    const impactCt = (impact.x - leg.runIn.x) * leg.dir.y - (impact.y - leg.runIn.y) * leg.dir.x;
    if (leg.loop === undefined) leg.loop = s > 350;
    // Release when the predicted impact point crosses the target's
    // along-track position with a small cross-track error.
    if (!leg.loop && impactS >= 618 && impactS < 705 && Math.abs(impactCt) < 48 && f.altFt < 400 && f.cargoSacks > 0) {
      return { pitch: 0, roll: 0, throttle: 0.62, drop: true };
    }
    if (impactS >= 705 && state.sacksFalling.length === 0) leg.loop = true;
    if (s > 950) leg.loop = true;
    if (leg.loop) {
      const back = autopilotInput(f, { x: leg.runIn.x, y: leg.runIn.y, altFt: 330, speedKt: 86 });
      if (s < 120) leg.loop = false;
      else return back;
    }
    const { input } = lineFollowInput(state, leg.runIn, leg.dir.x, leg.dir.y, 330, 82);
    return input;
  }
  if (leg.kind === 'approach-b' || leg.kind === 'approach') {
    const strip = stripByName(leg.kind === 'approach-b' ? 'B' : 'C');
    const th = stripThreshold(strip);
    const rad = (strip.headingDeg * Math.PI) / 180;
    const fix = { x: th.x - Math.sin(rad) * 1600, y: th.y - Math.cos(rad) * 1600, altFt: strip.elevFt + 300, speedKt: 82 };
    const input = autopilotInput(f, fix);
    if (input.distM < 260) state.planIndex += 1;
    return input;
  }
  if (leg.kind === 'final-b') {
    // The leg is done once the reload touchdown has happened; the
    // phase moves reload-roll -> takeoff-b -> mission inside
    // stepMission, so keying only on reload-roll would fly a second
    // final into B after liftoff.
    if (state.phase === 'reload-roll' || state.reloaded) {
      state.planIndex += 1;
      return autopilotStep(state, plan);
    }
    return finalApproachInput(state, stripByName('B'));
  }
  if (leg.kind === 'reload') {
    if (state.reloaded && state.phase === 'mission') {
      state.planIndex += 1;
      return autopilotStep(state, plan);
    }
    return { pitch: 0, roll: 0, throttle: 0 };
  }
  if (leg.kind === 'rejoin') {
    const input = autopilotInput(f, leg);
    if (input.distM < 240) state.planIndex += 1;
    return input;
  }
  // Final to strip C.
  return finalApproachInput(state, stripByName('C'));
}

export function stageShot(state, shot) {
  const f = state.flight;
  state.screen = null;
  state.message = '';
  if (shot === 'board') {
    state.screen = 'board';
    state.phase = 'ready';
    Object.assign(f, { t: 0, fuel: 180, cargoSacks: 2 });
  } else if (shot === 'flight') {
    // 200 m before ring 7 on its line, two sacks aboard: the frame
    // carries the ring, the instruments, the mission strip and the
    // drop-cam inset at once.
    state.phase = 'mission';
    Object.assign(f, { x: 4666, y: 599, altFt: 920, headingDeg: 113, speedKt: 92, throttle: 0.65, fuel: 118, cargoSacks: 2, t: 210, bankDeg: 6, pitchDeg: 3, buffet: 0, stalled: false });
    state.activeRing = 6;
    state.ringScores = [138, 124, 131, 118, 142, 109];
    state.stageCam = { backM: 85, upFt: 40, focal: 950 };
    state.score = missionScore(state).total;
  } else if (shot === 'stall') {
    state.screen = 'stall';
    state.phase = 'ready';
    Object.assign(f, { t: 0, fuel: 180, cargoSacks: 2 });
  } else if (shot === 'landing') {
    // Short final to strip C: runway trapezoid centre frame, PAPI on
    // path, projected grade from the live projection numbers.
    state.phase = 'approach';
    Object.assign(f, { x: 8950, y: 80, altFt: 128, headingDeg: 270, speedKt: 72, throttle: 0.34, fuel: 57, cargoSacks: 0, t: 330, bankDeg: 1, pitchDeg: 2, buffet: 0, stalled: false, verticalFpm: -132 });
    state.activeRing = 12;
    state.ringScores = [138, 124, 131, 118, 142, 109, 126, 97, 133, 121, 115, 108];
    state.dropScores = [210, 176, 154];
    state.droppedTargets = [1, 2, 3];
    state.reloaded = true;
    state.projected = { sinkFpm: 132, alignDeg: 2, zoneM: 38 };
    state.stageCam = { backM: 75, upFt: 35, focal: 1080 };
    state.score = missionScore(state).total;
  }
  return state;
}

function bootBrowserGame() {
  const canvas = document.getElementById('game-canvas');
  const ctx = canvas.getContext('2d');
  const params = new URLSearchParams(location.search);
  const shot = params.get('shot');
  const state = createMission();
  const plan = buildAutopilotPlan();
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
    state.autopilot = true;
    state.screen = null;
    state.phase = 'takeoff';
  }
  const keys = new Set();
  let mouseSteer = null;
  let mouseDrop = false;
  addEventListener('keydown', (e) => {
    keys.add(e.code);
    if (e.code === 'Tab') {
      e.preventDefault();
      state.screen = state.screen === 'stall' ? (state.phase === 'ready' ? 'board' : null) : 'stall';
    }
    if (e.code === 'Enter' && state.phase === 'ready') {
      state.screen = null;
      state.phase = 'takeoff';
    }
    if (e.code === 'KeyR') Object.assign(state, createMission(), { phase: 'takeoff', screen: null, autopilot: state.autopilot });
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
    while (accumulator >= DT) {
      accumulator -= DT;
      if (!state.screen) {
        let input;
        if (state.autopilot) {
          input = autopilotStep(state, plan);
        } else {
          const pitch = (keys.has('ArrowUp') || keys.has('KeyW') ? 1 : 0) - (keys.has('ArrowDown') || keys.has('KeyS') ? 1 : 0);
          const roll = (keys.has('ArrowRight') || keys.has('KeyD') ? 1 : 0) - (keys.has('ArrowLeft') || keys.has('KeyA') ? 1 : 0);
          input = {
            pitch: mouseSteer ? Math.max(-1, Math.min(1, pitch - mouseSteer.y * 1.6)) : pitch,
            roll: mouseSteer ? Math.max(-1, Math.min(1, roll + mouseSteer.x * 1.8)) : roll,
            throttleDelta: (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 0.55 : 0) - (keys.has('ControlLeft') || keys.has('ControlRight') ? 0.55 : 0),
            drop: keys.has('Space') || mouseDrop,
            skipRing: keys.has('KeyX'),
          };
          mouseDrop = false;
        }
        stepMission(state, input, DT);
      }
    }
    drawScene(ctx, state);
    if (state.phase === 'results' && !window.__missionResult) {
      window.__missionResult = { score: state.scoreBreakdown, crashed: state.crashed, fuel: state.flight.fuel, landing: state.landing };
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  window.__islandPostReady = true;
}

if (typeof document !== 'undefined') {
  bootBrowserGame();
}
