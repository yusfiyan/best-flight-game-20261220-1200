// Node validation: fly the whole mission with the deterministic
// autopilot (pure model imports, no DOM) and check the rebuild gates —
// mission complete, score 55-75% of 3450, fuel left 10-35%, landing
// grade >= 60, reload at strip B used.

import { createMission, stepMission, buildAutopilotPlan, autopilotStep } from '../game/main.js';
import { MAX_SCORE } from '../game/scoring.js';

const DT = 1 / 60;
const state = createMission();
state.autopilot = true;
state.screen = null;
state.phase = 'takeoff';
const plan = buildAutopilotPlan();
const maxSteps = 60 * 900;
let steps = 0;
while (state.phase !== 'results' && steps < maxSteps) {
  const input = autopilotStep(state, plan);
  stepMission(state, input, DT);
  steps += 1;
  if (process.env.TRACE && steps % (process.env.FINE ? 120 : 1200) === 0) {
    const f = state.flight;
    console.log(`t=${Math.round(f.t)} phase=${state.phase} plan=${state.planIndex} ring=${state.activeRing} pos=${Math.round(f.x)},${Math.round(f.y)} alt=${Math.round(f.altFt)} spd=${Math.round(f.speedKt)} hdg=${Math.round(f.headingDeg)} fuel=${Math.round(f.fuel)} sacks=${f.cargoSacks} drops=${state.droppedTargets} reloaded=${state.reloaded} msg=${state.message}`);
  }
}
const breakdown = state.scoreBreakdown;
const scorePct = breakdown ? (breakdown.total / MAX_SCORE) * 100 : 0;
const fuelPct = (state.flight.fuel / 180) * 100;
const grade = state.landing ? state.landing.grade : 0;
const ringsDone = state.ringScores.filter((v) => v > 0).length;
console.log(JSON.stringify({
  phase: state.phase,
  crashed: state.crashed,
  seconds: Math.round(state.flight.t),
  ringsPassed: ringsDone,
  ringScores: state.ringScores,
  dropScores: state.dropScores,
  reloaded: state.reloaded,
  landing: state.landing,
  breakdown,
  scorePct: Math.round(scorePct * 10) / 10,
  fuelLeft: Math.round(state.flight.fuel * 10) / 10,
  fuelPct: Math.round(fuelPct * 10) / 10,
  grade,
}, null, 2));
const ok = state.phase === 'results' && !state.crashed && ringsDone === 12
  && state.dropScores.length === 3 && state.reloaded
  && scorePct >= 55 && scorePct <= 75
  && fuelPct >= 10 && fuelPct <= 35 && grade >= 60;
console.log(ok ? 'AUTOPILOT CHECK PASS' : 'AUTOPILOT CHECK FAIL');
process.exit(ok ? 0 : 1);
