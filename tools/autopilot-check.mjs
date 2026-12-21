// Validation flight: run the whole mission headlessly with the
// deterministic autopilot (pure model imports, no DOM) and enforce
// the rebuild gates — mission finished, 12/12 rings, 3 drops, the
// strip-B reload used, score 55-75% of 3450, fuel left 10-35%,
// landing grade at least 60. The engine-heat system is reported
// alongside: peak temperature and seconds spent power-limited, so
// the run shows the autopilot managing heat rather than ignoring
// it.

import { createMission, stepMission, buildPlan, autopilotCtl, STEP_SEC } from '../game/main.js';
import { MAX_TOTAL } from '../game/scoring.js';
import { effectiveStallKt, FLAP_DOWN_DEG } from '../game/flight-model.js';

function flyMission() {
  const state = createMission();
  state.auto = true;
  state.screen = null;
  state.phase = 'roll-a';
  const plan = buildPlan();
  const stepCap = 60 * 900;
  let steps = 0;
  let peakTemp = 0;
  let limitedSecs = 0;
  let capSecs = 0;
  let flapSecs = 0;
  let minEffMarginKt = Infinity;
  let flapAtArrival = false;
  while (state.phase !== 'done' && steps < stepCap) {
    stepMission(state, autopilotCtl(state, plan), STEP_SEC);
    steps += 1;
    const p = state.plane;
    if (p.engineTemp > peakTemp) peakTemp = p.engineTemp;
    if (p.heatLimited) limitedSecs += STEP_SEC;
    if (p.engineTemp >= 82) capSecs += STEP_SEC;
    if (p.flapDeg >= FLAP_DOWN_DEG) flapSecs += STEP_SEC;
    if (!p.grounded) {
      const effMargin = p.iasKt - effectiveStallKt(p.sacks, p.flapDeg);
      if (effMargin < minEffMarginKt) minEffMarginKt = effMargin;
    }
    if (state.arrival) flapAtArrival = p.flapDeg >= FLAP_DOWN_DEG;
    if (process.env.TRACE && steps % 1200 === 0) {
      console.log(`t=${Math.round(p.clock)} phase=${state.phase} leg=${state.legIdx} gate=${state.gateIdx} pos=${Math.round(p.east)},${Math.round(p.north)} alt=${Math.round(p.altFt)} ias=${Math.round(p.iasKt)} hdg=${Math.round(p.hdgDeg)} fuel=${Math.round(p.fuelLeft)} temp=${Math.round(p.engineTemp)}${p.heatLimited ? ' LIMITED' : ''} sacks=${p.sacks} dropped=${state.dropped} reloaded=${state.reloaded} banner=${state.banner}`);
    }
  }
  return { state, peakTemp, limitedSecs, capSecs, flapSecs, minEffMarginKt, flapAtArrival };
}

const { state: final, peakTemp, limitedSecs, capSecs, flapSecs, minEffMarginKt, flapAtArrival } = flyMission();
const ledger = final.breakdown;
const scorePct = ledger ? (ledger.total / MAX_TOTAL) * 100 : 0;
const fuelPct = (final.plane.fuelLeft / 180) * 100;
const grade = final.arrival ? final.arrival.grade : 0;
const gatesScored = final.gatePts.filter((v) => v > 0).length;

console.log(JSON.stringify({
  phase: final.phase,
  crashed: final.crashed,
  seconds: Math.round(final.plane.clock),
  gatesPassed: gatesScored,
  gatePts: final.gatePts,
  dropPts: final.dropPts,
  reloaded: final.reloaded,
  arrival: final.arrival,
  breakdown: ledger,
  scorePct: Math.round(scorePct * 10) / 10,
  fuelLeft: Math.round(final.plane.fuelLeft * 10) / 10,
  fuelPct: Math.round(fuelPct * 10) / 10,
  grade,
  peakTemp: Math.round(peakTemp * 10) / 10,
  limitedSecs: Math.round(limitedSecs * 10) / 10,
  heatCapSecs: Math.round(capSecs * 10) / 10,
  finalTemp: Math.round(final.plane.engineTemp * 10) / 10,
  flapSecs: Math.round(flapSecs * 10) / 10,
  minEffMarginKt: Math.round(minEffMarginKt * 10) / 10,
  flapAtArrival,
  effStallExamples: {
    clean2Sacks: effectiveStallKt(2, 0),
    flap2Sacks: effectiveStallKt(2, FLAP_DOWN_DEG),
    flap0Sacks: effectiveStallKt(0, FLAP_DOWN_DEG),
  },
}, null, 2));

const gates = {
  finished: final.phase === 'done' && !final.crashed,
  allGates: gatesScored === 12,
  allDrops: final.dropPts.length === 3,
  reloaded: final.reloaded,
  scoreBand: scorePct >= 55 && scorePct <= 75,
  fuelBand: fuelPct >= 10 && fuelPct <= 35,
  gradeFloor: grade >= 60,
  flapUsed: flapSecs > 5 && flapAtArrival,
};
for (const [name, passed] of Object.entries(gates)) {
  console.log(`${passed ? 'ok  ' : 'FAIL'} ${name}`);
}
const ok = Object.values(gates).every(Boolean);
console.log(ok ? 'AUTOPILOT CHECK PASS' : 'AUTOPILOT CHECK FAIL');
process.exit(ok ? 0 : 1);
