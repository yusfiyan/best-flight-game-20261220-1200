// ISLAND POST — route geography.
// Coordinates: metres east / metres north of strip A. Heights in feet.
// The mail route threads twelve gates whose openings shrink from
// 80 m down to 40 m, visits three drop clearings, and touches three
// island fields: A for departure, B for a mid-route sack reload,
// C for the graded arrival.

// Gate table: [east, north, altitudeFt, openingMetres].
const GATE_ROWS = [
  [650, 120, 420, 80],
  [1350, 520, 620, 76],
  [2050, 300, 760, 72],
  [2750, 720, 860, 68],
  [3450, 420, 560, 64],
  [4150, 820, 760, 60],
  [4850, 520, 960, 56],
  [5650, 900, 520, 52],
  [6350, 620, 820, 48],
  [7050, 880, 620, 45],
  [7750, 580, 920, 42],
  [8550, 820, 420, 40],
];

export const GATES = GATE_ROWS.map((row, i) => ({
  id: i + 1,
  east: row[0],
  north: row[1],
  altFt: row[2],
  openingM: row[3],
}));

// Fields: [id, east, north, runwayHeadingDeg, elevationFt]. Every
// runway is 600 m of grass; the graded touchdown point sits at the
// field centre, 150 m beyond the threshold.
export const RUNWAY_LENGTH_M = 600;

export const FIELDS = [
  ['A', 0, 0, 90, 60],
  ['B', 5400, 1500, 140, 90],
  ['C', 8600, 80, 270, 70],
].map((row) => ({
  id: row[0],
  east: row[1],
  north: row[2],
  hdgDeg: row[3],
  elevFt: row[4],
  lengthM: RUNWAY_LENGTH_M,
}));

// The hold takes two sacks, so drop three is only possible after the
// reload stop at field B.
export const SACK_CAPACITY = 2;
export const RELOAD_FIELD_ID = 'B';

// Drop clearings: [id, east, north, gateAfterWhichItOpens].
export const DROP_ZONES = [
  [1, 5200, 700, 7],
  [2, 6750, 760, 9],
  [3, 8150, 700, 11],
].map((row) => ({ id: row[0], east: row[1], north: row[2], afterGate: row[3] }));

// Terrain domes: [east, north, radiusM, summitFt]. Islands first,
// then the inland hills that dress the horizon.
const DOMES = [
  [0, 0, 1050, 125],
  [5200, 700, 520, 145],
  [5400, 1500, 1150, 210],
  [6750, 760, 520, 140],
  [8150, 700, 520, 150],
  [8600, 80, 1000, 150],
  [1700, 1500, 500, 310],
  [4300, 2100, 550, 400],
  [6700, 2200, 480, 350],
  [9200, 2000, 600, 440],
  [3900, -800, 520, 270],
  [9600, -1700, 500, 290],
];

// One dome contributes a cosine cap: full height at the centre,
// easing to zero at the rim.
function domeHeight(east, north, dome) {
  const de = east - dome[0];
  const dn = north - dome[1];
  const dist = Math.sqrt(de * de + dn * dn);
  if (dist >= dome[2]) return 0;
  const t = dist / dome[2];
  return dome[3] * 0.5 * (1 + Math.cos(Math.PI * t));
}

// Small deterministic ripple so coastlines wobble instead of tracing
// perfect circles.
function coastalRipple(east, north) {
  return 5 * Math.sin(east * 0.0037 - north * 0.0029) + 3 * Math.cos(north * 0.0044 + east * 0.0011);
}

// Unit vectors along and across a runway heading.
export function runwayAxes(field) {
  const rad = (field.hdgDeg * Math.PI) / 180;
  return {
    alongE: Math.sin(rad),
    alongN: Math.cos(rad),
    acrossE: Math.cos(rad),
    acrossN: -Math.sin(rad),
  };
}

// Position of a world point in runway coordinates: metres past the
// field centre along the runway, metres sideways from centreline.
export function runwayLocal(field, east, north) {
  const ax = runwayAxes(field);
  const de = east - field.east;
  const dn = north - field.north;
  return {
    alongM: de * ax.alongE + dn * ax.alongN,
    sideM: de * ax.acrossE + dn * ax.acrossN,
  };
}

// Threshold point: 150 m before the centre, on the approach side.
export function thresholdPoint(field) {
  const ax = runwayAxes(field);
  return { east: field.east - ax.alongE * 150, north: field.north - ax.alongN * 150 };
}

export function fieldById(id) {
  for (const f of FIELDS) if (f.id === id) return f;
  return null;
}

// Ground height in feet. Near a field the domes are pressed flat to
// field elevation, and the approach corridor is shaved so the
// three-degree glidepath stays clear of the island slope.
export function groundHeightFt(east, north) {
  let h = 0;
  for (const dome of DOMES) {
    const v = domeHeight(east, north, dome);
    if (v > h) h = v;
  }
  if (h > 5) h += coastalRipple(east, north);
  for (const field of FIELDS) {
    const de = east - field.east;
    const dn = north - field.north;
    const dist2 = de * de + dn * dn;
    if (dist2 < 430 * 430) {
      // Blend toward field elevation across the inner apron.
      const blend = Math.min(1, Math.sqrt(dist2) / 430);
      const flat = field.elevFt + blend * blend * 8;
      if (h > flat) h = flat;
    }
    const local = runwayLocal(field, east, north);
    if (local.alongM > -1750 && local.alongM < 320 && Math.abs(local.sideM) < 165) {
      const cap = field.elevFt + 2;
      if (h > cap) h = cap;
    }
  }
  return h < 0 ? 0 : h;
}
