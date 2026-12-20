// ISLAND POST course data: 12 numbered rings shrinking 80 m to 40 m,
// 3 island strips (A start, B cargo reload, C final landing), 3 mail
// drop targets and a deterministic island heightmap.
// World units: metres east (x) and north (y); altitudes in feet.

export const RINGS = [
  { n: 1, x: 650, y: 120, altFt: 420, diameterM: 80 },
  { n: 2, x: 1350, y: 520, altFt: 620, diameterM: 76 },
  { n: 3, x: 2050, y: 300, altFt: 760, diameterM: 72 },
  { n: 4, x: 2750, y: 720, altFt: 860, diameterM: 68 },
  { n: 5, x: 3450, y: 420, altFt: 560, diameterM: 64 },
  { n: 6, x: 4150, y: 820, altFt: 760, diameterM: 60 },
  { n: 7, x: 4850, y: 520, altFt: 960, diameterM: 56 },
  { n: 8, x: 5650, y: 900, altFt: 520, diameterM: 52 },
  { n: 9, x: 6350, y: 620, altFt: 820, diameterM: 48 },
  { n: 10, x: 7050, y: 880, altFt: 620, diameterM: 45 },
  { n: 11, x: 7750, y: 580, altFt: 920, diameterM: 42 },
  { n: 12, x: 8550, y: 820, altFt: 420, diameterM: 40 },
];

export const STRIPS = [
  { name: 'A', x: 0, y: 0, headingDeg: 90, lengthM: 600, elevFt: 60 },
  { name: 'B', x: 5400, y: 1500, headingDeg: 140, lengthM: 600, elevFt: 90 },
  { name: 'C', x: 8600, y: 80, headingDeg: 270, lengthM: 600, elevFt: 70 },
];

// The aircraft carries at most 2 sacks, so the third drop needs the
// reload landing at strip B between drops 1 and 2.
export const MAX_SACKS = 2;
export const RELOAD_STRIP = 'B';

export const DROP_TARGETS = [
  { n: 1, x: 5200, y: 700, afterRing: 7 },
  { n: 2, x: 6750, y: 760, afterRing: 9 },
  { n: 3, x: 8150, y: 700, afterRing: 11 },
];

const ISLANDS = [
  { x: 0, y: 0, radiusM: 1050, heightFt: 125 },
  { x: 5200, y: 700, radiusM: 520, heightFt: 145 },
  { x: 5400, y: 1500, radiusM: 1150, heightFt: 210 },
  { x: 6750, y: 760, radiusM: 520, heightFt: 140 },
  { x: 8150, y: 700, radiusM: 520, heightFt: 150 },
  { x: 8600, y: 80, radiusM: 1000, heightFt: 150 },
];

const HILLS = [
  { x: 1700, y: 1500, radiusM: 500, heightFt: 310 },
  { x: 4300, y: 2100, radiusM: 550, heightFt: 400 },
  { x: 6700, y: 2200, radiusM: 480, heightFt: 350 },
  { x: 9200, y: 2000, radiusM: 600, heightFt: 440 },
  { x: 3900, y: -800, radiusM: 520, heightFt: 270 },
  { x: 9600, y: -1700, radiusM: 500, heightFt: 290 },
];

function bump(x, y, cx, cy, radiusM, heightFt) {
  const dx = x - cx;
  const dy = y - cy;
  const d2 = (dx * dx + dy * dy) / (radiusM * radiusM);
  if (d2 >= 1) return 0;
  const t = 1 - d2;
  return heightFt * t * t * (3 - 2 * t);
}

export function terrainHeightAt(x, y) {
  let h = 0;
  for (const isl of ISLANDS) h = Math.max(h, bump(x, y, isl.x, isl.y, isl.radiusM, isl.heightFt));
  for (const hill of HILLS) h = Math.max(h, bump(x, y, hill.x, hill.y, hill.radiusM, hill.heightFt));
  // Deterministic low relief so the coastlines are not perfect circles.
  if (h > 4) h += 6 * Math.sin(x * 0.0041 + y * 0.0026) + 4 * Math.sin(x * 0.0012 - y * 0.0033);
  // Flatten the ground under each strip so a landing roll is possible,
  // and clear the approach corridor so the 3-degree glidepath is not
  // buried in the island slope.
  for (const s of STRIPS) {
    const dx = x - s.x;
    const dy = y - s.y;
    if (dx * dx + dy * dy < 420 * 420) h = Math.min(h, s.elevFt);
    const rad = (s.headingDeg * Math.PI) / 180;
    const alongM = dx * Math.sin(rad) + dy * Math.cos(rad);
    const sideM = dx * Math.cos(rad) - dy * Math.sin(rad);
    if (alongM > -1700 && alongM < 350 && Math.abs(sideM) < 170) h = Math.min(h, s.elevFt + 8);
  }
  return Math.max(0, h);
}

export function stripThreshold(strip) {
  // Threshold is 150 m before the strip centre along its heading; the
  // ideal touchdown point is the strip centre, 150 m past it.
  const rad = (strip.headingDeg * Math.PI) / 180;
  return {
    x: strip.x - Math.sin(rad) * 150,
    y: strip.y - Math.cos(rad) * 150,
  };
}

export function stripByName(name) {
  return STRIPS.find((s) => s.name === name);
}
