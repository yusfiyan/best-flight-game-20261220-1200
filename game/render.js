// ISLAND POST — renderer.
// Four surfaces carry the evidence, each drawn so its numbers stay
// legible when the frame is shrunk to a quarter: the mission board
// (route map, stall and flap table, wind layers, fuel, score
// split), the chase view (large aeroplane with deflected flap
// surfaces, large active ring, big-digit instruments, mission
// strip, drop-cam inset), the stall check (three load cases —
// empty, full, full with flap — against one speed tape), and the
// arrival view (runway trapezoid, PAPI lights, three-number
// projected grade, flapped stall stated beside it).

import { GATES, FIELDS, DROP_ZONES, groundHeightFt, fieldById, thresholdPoint, runwayAxes } from './course.js';
import { stallKtFor, effectiveStallKt, layerWindKt, burnPerSecond, predictImpact, sustainKtFor, WIND_FROM_DEG, SHAKE_BAND_KT, HEAT_AMBIENT, HEAT_RISE, HEAT_COOL, HEAT_LIMIT, HEAT_RECOVER, HEAT_CAP_LEVER, FLAP_DOWN_DEG, FLAP_STALL_RELIEF_KT, FLAP_DRAG_KT } from './flight-model.js';
import { arrivalGrade } from './scoring.js';
import { gateApproachDir } from './main.js';

export const VIEW_W = 1280;
export const VIEW_H = 480;
const HORIZON_Y = 200;
const FT_PER_M = 3.28084;

// --- Camera ---------------------------------------------------------------
// Chase camera behind and above the aeroplane. Screenshot staging
// may override distance, height and focal length so each staged
// frame puts its evidence in open space.
export function makeCamera(state) {
  const p = state.plane;
  const over = state.camOverride ?? {};
  const backM = over.backM ?? 165;
  const rad = (p.hdgDeg * Math.PI) / 180;
  return {
    east: p.east - Math.sin(rad) * backM,
    north: p.north - Math.cos(rad) * backM,
    altFt: p.altFt + (over.upFt ?? 55),
    hdgDeg: p.hdgDeg,
    pitchDeg: p.pitchDeg,
    bankDeg: p.bankDeg,
    focal: over.focal ?? 650,
  };
}

// Project a world point to screen space; null when behind the lens.
export function projectPoint(cam, east, north, altFt) {
  const rad = (cam.hdgDeg * Math.PI) / 180;
  const sinH = Math.sin(rad);
  const cosH = Math.cos(rad);
  const de = east - cam.east;
  const dn = north - cam.north;
  const forwardM = de * sinH + dn * cosH;
  if (forwardM < 22) return null;
  const rightM = de * cosH - dn * sinH;
  const upM = (altFt - cam.altFt) / FT_PER_M;
  const scale = cam.focal / forwardM;
  let sx = VIEW_W / 2 + rightM * scale;
  let sy = HORIZON_Y - cam.pitchDeg * 2.2 - upM * scale;
  // Lean the world a little against the bank so turns read visually.
  const rollRad = (-cam.bankDeg * 0.5 * Math.PI) / 180;
  const ox = sx - VIEW_W / 2;
  const oy = sy - HORIZON_Y;
  sx = VIEW_W / 2 + ox * Math.cos(rollRad) - oy * Math.sin(rollRad);
  sy = HORIZON_Y + ox * Math.sin(rollRad) + oy * Math.cos(rollRad);
  return { x: sx, y: sy, scale, forwardM };
}

// --- Small drawing helpers --------------------------------------------------
function plate(ctx, x, y, w, h, fill = 'rgba(6, 20, 38, 0.88)') {
  ctx.fillStyle = fill;
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = '#8fc0ee';
  ctx.lineWidth = 2;
  ctx.strokeRect(x, y, w, h);
}

function write(ctx, str, x, y, size, color = '#ffffff', align = 'left') {
  ctx.fillStyle = color;
  ctx.font = `bold ${size}px system-ui, sans-serif`;
  ctx.textAlign = align;
  ctx.fillText(str, x, y);
}

// Centred text that shrinks to fit its box, so a longer evidence
// string narrows the type instead of spilling over the plate.
function fitWrite(ctx, str, cx, y, maxSize, maxW, color = '#ffffff') {
  let size = maxSize;
  ctx.font = `bold ${size}px system-ui, sans-serif`;
  while (size > 12 && ctx.measureText(str).width > maxW) {
    size -= 2;
    ctx.font = `bold ${size}px system-ui, sans-serif`;
  }
  write(ctx, str, cx, y, size, color, 'center');
}

function tracePolygon(ctx, pts) {
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.closePath();
}

// Label plates for world objects. A label is only drawn when its
// plate fits wholly inside the frame and clear of the HUD zones, so
// evidence text is never half-covered.
const HUD_ZONES = [
  { x: 10, y: 8, w: 400, h: 330 },
  { x: 872, y: 8, w: 398, h: 300 },
  { x: 880, y: 238, w: 392, h: 168 },
  { x: 10, y: 404, w: 1260, h: 68 },
  { x: 500, y: 270, w: 280, h: 140 },
];

// Flight-HUD zones: the cause-and-effect chain band across the
// top, instruments below it on the left, wind and drop cam on the
// right, mission strip along the bottom, aeroplane centre-low.
const FLIGHT_ZONES = [
  { x: 10, y: 4, w: 1260, h: 112 },
  { x: 10, y: 118, w: 368, h: 282 },
  { x: 888, y: 118, w: 382, h: 150 },
  { x: 888, y: 268, w: 382, h: 132 },
  { x: 10, y: 404, w: 1260, h: 68 },
  { x: 470, y: 215, w: 340, h: 195 },
];

function hudZonesFor(state) {
  return state.phase === 'final' || state.phase === 'rollout' ? HUD_ZONES : FLIGHT_ZONES;
}

function worldLabel(ctx, str, cx, baselineY, size, color, zones = HUD_ZONES) {
  ctx.font = `bold ${size}px system-ui, sans-serif`;
  const w = ctx.measureText(str).width + 20;
  const h = size + 16;
  const x = cx - w / 2;
  const y = baselineY - h + 4;
  if (x < 4 || x + w > VIEW_W - 4 || y < 4 || y + h > VIEW_H - 4) return;
  for (const z of zones) {
    if (x < z.x + z.w && x + w > z.x && y < z.y + z.h && y + h > z.y) return;
  }
  ctx.fillStyle = 'rgba(6, 20, 38, 0.82)';
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = 'rgba(143, 192, 238, 0.65)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(x, y, w, h);
  write(ctx, str, x + w / 2, y + h - 10, size, color, 'center');
}

// --- Terrain ------------------------------------------------------------------
function groundColor(heightFt, east, north) {
  if (heightFt < 3) return Math.sin(east * 0.0016 + north * 0.0021) > 0 ? '#1a6d99' : '#166487';
  if (heightFt < 20) return '#e3c98a';
  if (heightFt < 120) return '#62a84e';
  if (heightFt < 250) return '#4c8c3e';
  if (heightFt < 370) return '#75805a';
  return '#97887a';
}

// Camera-space mesh: rows of ground stretching to the horizon,
// each cell coloured by its centre height.
function drawTerrain(ctx, cam) {
  const rad = (cam.hdgDeg * Math.PI) / 180;
  const sinH = Math.sin(rad);
  const cosH = Math.cos(rad);
  const depths = [4800, 3900, 3100, 2400, 1850, 1400, 1050, 780, 560, 390, 260, 160, 80];
  const offsets = [-2800, -1900, -1300, -850, -520, -270, -110, 0, 110, 270, 520, 850, 1300, 1900, 2800];
  const worldAt = (fwd, side) => ({
    east: cam.east + sinH * fwd + cosH * side,
    north: cam.north + cosH * fwd - sinH * side,
  });
  for (let r = 0; r < depths.length - 1; r++) {
    for (let c = 0; c < offsets.length - 1; c++) {
      const corners = [
        worldAt(depths[r], offsets[c]),
        worldAt(depths[r], offsets[c + 1]),
        worldAt(depths[r + 1], offsets[c + 1]),
        worldAt(depths[r + 1], offsets[c]),
      ];
      const pts = corners.map((w) => projectPoint(cam, w.east, w.north, groundHeightFt(w.east, w.north)));
      if (pts.some((pt) => pt === null)) continue;
      const midE = (corners[0].east + corners[2].east) / 2;
      const midN = (corners[0].north + corners[2].north) / 2;
      ctx.fillStyle = groundColor(groundHeightFt(midE, midN), midE, midN);
      tracePolygon(ctx, pts);
      ctx.fill();
    }
  }
}

// --- Runways ------------------------------------------------------------------
function runwayQuad(cam, field, halfWidthM) {
  const ax = runwayAxes(field);
  const halfLen = field.lengthM / 2;
  const corner = (along, side) => ({
    east: field.east + ax.alongE * along + ax.acrossE * side,
    north: field.north + ax.alongN * along + ax.acrossN * side,
  });
  return {
    corner,
    pts: [corner(-halfLen, -halfWidthM), corner(-halfLen, halfWidthM), corner(halfLen, halfWidthM), corner(halfLen, -halfWidthM)]
      .map((w) => projectPoint(cam, w.east, w.north, field.elevFt + 2)),
  };
}

function drawRunway(ctx, cam, field, state) {
  const centre = projectPoint(cam, field.east, field.north, field.elevFt + 2);
  if (!centre || centre.forwardM > 6500) return;
  let halfWidth = 30;
  let quad = runwayQuad(cam, field, halfWidth);
  if (quad.pts.some((pt) => pt === null)) return;
  // A far runway seen end-on is widened until it reads as a strip,
  // on a sand apron that marks its island.
  const nearEdgePx = Math.hypot(quad.pts[1].x - quad.pts[0].x, quad.pts[1].y - quad.pts[0].y);
  const widened = nearEdgePx < 36;
  if (widened) {
    halfWidth = Math.min(850, halfWidth * (36 / Math.max(1, nearEdgePx)));
    quad = runwayQuad(cam, field, halfWidth);
    if (quad.pts.some((pt) => pt === null)) return;
    if (centre.x > 40 && centre.x < VIEW_W - 40 && centre.y > 100 && centre.y < VIEW_H - 80) {
      ctx.fillStyle = '#e3c98a';
      ctx.beginPath();
      ctx.ellipse(centre.x, centre.y, 95, 20, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const apron = runwayQuad(cam, field, halfWidth + 8);
  if (!apron.pts.some((pt) => pt === null)) {
    ctx.fillStyle = '#9aa5b1';
    tracePolygon(ctx, apron.pts);
    ctx.fill();
  }
  ctx.fillStyle = '#23262e';
  tracePolygon(ctx, quad.pts);
  ctx.fill();
  ctx.strokeStyle = '#f5f7fa';
  ctx.lineWidth = Math.max(2, 4 * quad.pts[0].scale);
  ctx.stroke();
  // Painted bands: threshold bars at both ends, a yellow touchdown
  // zone 110-190 m past the approach threshold, aiming bars, and
  // centreline dashes.
  const band = (a0, a1, s0, s1, fill) => {
    const pts = [quad.corner(a0, s0), quad.corner(a0, s1), quad.corner(a1, s1), quad.corner(a1, s0)]
      .map((w) => projectPoint(cam, w.east, w.north, field.elevFt + 3));
    if (pts.some((pt) => pt === null)) return;
    ctx.fillStyle = fill;
    tracePolygon(ctx, pts);
    ctx.fill();
  };
  const halfLen = field.lengthM / 2;
  for (const endSign of [-1, 1]) {
    const a0 = endSign * (halfLen - 12);
    const a1 = endSign * (halfLen - 46);
    for (let i = 0; i < 6; i++) {
      const s0 = -halfWidth + (i * 2 * halfWidth) / 6 + halfWidth * 0.05;
      const s1 = -halfWidth + ((i + 0.55) * 2 * halfWidth) / 6;
      band(Math.min(a0, a1), Math.max(a0, a1), s0, s1, '#ffffff');
    }
  }
  band(-225, -95, -halfWidth, halfWidth, 'rgba(255, 210, 63, 0.85)');
  band(-180, -145, -19, -8, '#ffffff');
  band(-180, -145, 8, 19, '#ffffff');
  ctx.strokeStyle = '#ffffff';
  for (let a = -halfLen + 58; a < halfLen - 32; a += 72) {
    const w1 = quad.corner(a, 0);
    const w2 = quad.corner(a + 34, 0);
    const p1 = projectPoint(cam, w1.east, w1.north, field.elevFt + 3);
    const p2 = projectPoint(cam, w2.east, w2.north, field.elevFt + 3);
    if (p1 && p2) {
      ctx.lineWidth = Math.max(2, 3.4 * p1.scale);
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
    }
  }
  const labelAnchor = widened ? { ...centre, y: centre.y - 46 } : (() => {
    const w = quad.corner(120, Math.min(halfWidth, 70) + 55);
    return projectPoint(cam, w.east, w.north, field.elevFt + 30);
  })();
  if (labelAnchor && labelAnchor.forwardM < 5200) {
    worldLabel(ctx, `STRIP ${field.id}`, labelAnchor.x, labelAnchor.y, 26, '#ffffff', hudZonesFor(state));
  }
}

// --- Gates ----------------------------------------------------------------------
// A gate is drawn as a true circle in its approach plane: sample
// points around the rim and project each one.
function gateRimPoints(cam, gateIdx) {
  const gate = GATES[gateIdx];
  const { dirE, dirN } = gateApproachDir(gateIdx);
  const radiusM = gate.openingM / 2;
  const pts = [];
  for (let i = 0; i <= 28; i++) {
    const a = (i / 28) * Math.PI * 2;
    const sideM = Math.cos(a) * radiusM;
    const upFt = Math.sin(a) * radiusM * FT_PER_M;
    const pt = projectPoint(cam, gate.east + dirN * sideM, gate.north - dirE * sideM, gate.altFt + upFt);
    if (!pt) return null;
    pts.push(pt);
  }
  return pts;
}

function drawGates(ctx, cam, state) {
  GATES.forEach((gate, i) => {
    if (i < state.gateIdx) return;
    const centre = projectPoint(cam, gate.east, gate.north, gate.altFt);
    if (!centre || centre.forwardM > 4200) return;
    const rim = gateRimPoints(cam, i);
    if (!rim) return;
    const active = i === state.gateIdx;
    ctx.strokeStyle = active ? '#ffd23f' : 'rgba(255,255,255,0.75)';
    ctx.lineWidth = active ? 14 : 4;
    ctx.beginPath();
    ctx.moveTo(rim[0].x, rim[0].y);
    for (let k = 1; k < rim.length; k++) ctx.lineTo(rim[k].x, rim[k].y);
    ctx.stroke();
    if (active) {
      ctx.strokeStyle = '#ff8c42';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(rim[0].x, rim[0].y);
      for (let k = 1; k < rim.length; k++) ctx.lineTo(rim[k].x, rim[k].y);
      ctx.stroke();
      worldLabel(ctx, `RING ${gate.id} · ${gate.openingM} M`, centre.x, centre.y - (gate.openingM / 2) * centre.scale - 8, 26, '#ffd23f', hudZonesFor(state));
    } else if (i === state.gateIdx + 1) {
      worldLabel(ctx, `RING ${gate.id}`, centre.x, centre.y - (gate.openingM / 2) * centre.scale - 8, 22, '#ffffff', hudZonesFor(state));
    }
  });
}

// --- Drop zones, reticle, falling sacks -----------------------------------------
function drawDropZones(ctx, cam, state) {
  for (const zone of DROP_ZONES) {
    const done = state.dropped.includes(zone.id);
    const centre = projectPoint(cam, zone.east, zone.north, groundHeightFt(zone.east, zone.north) + 4);
    if (!centre || centre.forwardM > 4200) continue;
    const radiusPx = Math.max(9, 45 * centre.scale);
    ctx.strokeStyle = done ? '#7be382' : '#ff5d5d';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.ellipse(centre.x, centre.y, radiusPx, radiusPx * 0.42, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(centre.x - radiusPx, centre.y);
    ctx.lineTo(centre.x + radiusPx, centre.y);
    ctx.moveTo(centre.x, centre.y - radiusPx * 0.42);
    ctx.lineTo(centre.x, centre.y + radiusPx * 0.42);
    ctx.stroke();
    worldLabel(ctx, done ? `D${zone.id} DONE` : `DROP D${zone.id}`, centre.x, centre.y - radiusPx * 0.42 - 10, 24, done ? '#7be382' : '#ffb3ab', hudZonesFor(state));
  }
  // Predicted-impact reticle: where a sack released now would land.
  if (state.reticle) {
    const impact = predictImpact(state.plane);
    const pt = projectPoint(cam, impact.east, impact.north, groundHeightFt(impact.east, impact.north) + 4);
    if (pt) {
      ctx.strokeStyle = '#ffd23f';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.ellipse(pt.x, pt.y, 26, 12, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(pt.x - 34, pt.y);
      ctx.lineTo(pt.x + 34, pt.y);
      ctx.moveTo(pt.x, pt.y - 18);
      ctx.lineTo(pt.x, pt.y + 18);
      ctx.stroke();
    }
  }
  for (const sack of state.falling) {
    const pt = projectPoint(cam, sack.east, sack.north, sack.altFt);
    if (!pt) continue;
    ctx.fillStyle = '#d9a441';
    const s = Math.max(5, 9 * pt.scale);
    ctx.fillRect(pt.x - s / 2, pt.y - s / 2, s, s);
  }
}

// --- PAPI -------------------------------------------------------------------------
// Glidepath angle to the aim point decides how many of the four
// lights show white: two white, two red means on the 3-degree path.
export function papiWhites(state, field = fieldById('C')) {
  const p = state.plane;
  const distM = Math.hypot(p.east - field.east, p.north - field.north);
  const heightM = Math.max(0, (p.altFt - field.elevFt) / FT_PER_M);
  const angleDeg = (Math.atan2(heightM, Math.max(1, distM)) * 180) / Math.PI;
  if (angleDeg > 3.5) return 4;
  if (angleDeg > 3.17) return 3;
  if (angleDeg >= 2.83) return 2;
  if (angleDeg >= 2.5) return 1;
  return 0;
}

function drawPapiLights(ctx, cam, state) {
  if (state.phase !== 'final' && state.phase !== 'fly') return;
  const field = fieldById('C');
  const th = thresholdPoint(field);
  const ax = runwayAxes(field);
  const anchor = projectPoint(cam, th.east - ax.acrossE * 42, th.north - ax.acrossN * 42, field.elevFt + 6);
  if (!anchor || anchor.forwardM > 2600) return;
  const whites = papiWhites(state, field);
  const r = Math.max(5, 3.2 * anchor.scale);
  for (let i = 0; i < 4; i++) {
    const cx = anchor.x + (i - 1.5) * r * 2.6;
    ctx.fillStyle = i < whites ? '#ffffff' : '#ff3b30';
    ctx.beginPath();
    ctx.arc(cx, anchor.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#1c2430';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
}

// --- Aeroplane ----------------------------------------------------------------------
// Screen-space chase silhouette: broad wing, tail feathers, sacks
// visible in the open hold. Bank rolls the whole drawing; buffet
// shake offsets it.
function drawAeroplane(ctx, state) {
  const p = state.plane;
  const cx = VIEW_W / 2;
  // Staging may lift and enlarge the silhouette so the aeroplane
  // and the sacks in its hold stay readable in a shrunk frame.
  const cy = state.planeCy ?? 362;
  const planeScale = state.planeScale ?? 1;
  const shakeX = p.shake > 0 ? Math.sin(p.clock * 31) * 5 * p.shake : 0;
  const shakeY = p.shake > 0 ? Math.cos(p.clock * 27) * 4 * p.shake : 0;
  ctx.save();
  ctx.translate(cx + shakeX, cy + shakeY);
  ctx.scale(planeScale, planeScale);
  ctx.rotate(((p.bankDeg * 0.55) * Math.PI) / 180);
  // Wing: one broad trapezoid, 540 px tip to tip.
  ctx.fillStyle = '#e8b13c';
  tracePolygon(ctx, [
    { x: -270, y: 26 },
    { x: -70, y: -6 },
    { x: 70, y: -6 },
    { x: 270, y: 26 },
    { x: 240, y: 46 },
    { x: -240, y: 46 },
  ]);
  ctx.fill();
  ctx.strokeStyle = '#8a6414';
  ctx.lineWidth = 3;
  ctx.stroke();
  // Flap surfaces on the trailing edge: with flap down they
  // droop below the wing line as two darker panels with a
  // hinge gap, so the deflection the HUD claims is visible
  // on the aeroplane itself; flap up leaves a clean edge.
  if (p.flapDeg >= FLAP_DOWN_DEG) {
    ctx.fillStyle = '#c78f1f';
    for (const side of [-1, 1]) {
      tracePolygon(ctx, [
        { x: side * 72, y: 44 },
        { x: side * 236, y: 44 },
        { x: side * 224, y: 66 },
        { x: side * 82, y: 66 },
      ]);
      ctx.fill();
      ctx.strokeStyle = '#6e4a17';
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }
    ctx.strokeStyle = '#6e4a17';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-236, 44);
    ctx.lineTo(236, 44);
    ctx.stroke();
  }
  // Fuselage.
  ctx.fillStyle = '#f4f6f8';
  tracePolygon(ctx, [
    { x: -26, y: -82 },
    { x: 26, y: -82 },
    { x: 34, y: 40 },
    { x: 14, y: 92 },
    { x: -14, y: 92 },
    { x: -34, y: 40 },
  ]);
  ctx.fill();
  ctx.strokeStyle = '#5a6a7a';
  ctx.stroke();
  // Canopy.
  ctx.fillStyle = '#2c4a66';
  ctx.beginPath();
  ctx.ellipse(0, -52, 17, 30, 0, 0, Math.PI * 2);
  ctx.fill();
  // Tailplane and fin.
  ctx.fillStyle = '#e8b13c';
  tracePolygon(ctx, [
    { x: -92, y: 78 },
    { x: 92, y: 78 },
    { x: 74, y: 96 },
    { x: -74, y: 96 },
  ]);
  ctx.fill();
  ctx.strokeStyle = '#8a6414';
  ctx.stroke();
  tracePolygon(ctx, [
    { x: -7, y: 30 },
    { x: 7, y: 30 },
    { x: 5, y: 84 },
    { x: -5, y: 84 },
  ]);
  ctx.fill();
  // Sacks in the hold, one block per sack aboard.
  for (let i = 0; i < p.sacks; i++) {
    ctx.fillStyle = '#b07a2e';
    ctx.fillRect(-13 + i * 15, -14, 12, 20);
    ctx.strokeStyle = '#6e4a17';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(-13 + i * 15, -14, 12, 20);
  }
  // Propeller arc ahead of the nose.
  ctx.strokeStyle = 'rgba(40,50,60,0.55)';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.ellipse(0, -86, 56, 9, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

// --- HUD: chain panel, instruments, mission strip, drop cam -------------------------
// The cause-and-effect chain in one band across the top: sacks
// aboard set the clean stall, the flap lever relieves it by
// 8 kt at the price of drag and burn, dropping sacks lowers it
// again, and the speed margin grows by the same amount. Every
// number comes from the flight model, so the band stays true
// at any load and either flap setting.
function drawChainPanel(ctx, state) {
  const p = state.plane;
  const flapped = p.flapDeg >= FLAP_DOWN_DEG;
  const stallClean = stallKtFor(p.sacks);
  const stallNow = effectiveStallKt(p.sacks, p.flapDeg);
  const stallEmpty = effectiveStallKt(0, p.flapDeg);
  const marginNow = Math.round(p.iasKt) - stallNow;
  const marginEmpty = Math.round(p.iasKt) - stallEmpty;
  const fallingStall = p.sacks >= 2
    ? `${effectiveStallKt(p.sacks - 1, p.flapDeg)}→${stallEmpty} KT`
    : `${stallEmpty} KT`;
  const steps = [
    { big: `${p.sacks} SACK${p.sacks === 1 ? '' : 'S'}`, small: 'ABOARD NOW', edge: '#8fc0ee', bigColor: '#ffffff' },
    {
      big: flapped ? `${stallClean}→${stallNow} KT` : `${stallClean} KT`,
      small: `STALL · BUFFET <${stallNow + SHAKE_BAND_KT}`,
      edge: '#ff5d5d', bigColor: '#ffb3ab',
    },
    flapped
      ? { big: `FLAPS ${FLAP_DOWN_DEG}°`, small: `DRAG −${FLAP_DRAG_KT} · BURN +25%`, edge: '#57d7ff', bigColor: '#57d7ff' }
      : { big: 'FLAPS UP', small: `F · STALL −${FLAP_STALL_RELIEF_KT} KT`, edge: '#57d7ff', bigColor: '#9fd0ff' },
    p.sacks > 0
      ? { big: 'DROP 1', small: 'SACK BY SACK', edge: '#ffd23f', bigColor: '#ffd23f' }
      : { big: 'LIGHTEST', small: 'HOLD EMPTY', edge: '#ffd23f', bigColor: '#ffd23f' },
    { big: fallingStall, small: p.sacks > 0 ? 'STALL FALLS' : 'LOWEST STALL', edge: '#8fc0ee', bigColor: '#ffffff' },
    { big: p.sacks > 0 ? `${marginNow}→${marginEmpty} KT` : `${marginEmpty} KT`, small: 'SPEED MARGIN', edge: '#7be382', bigColor: '#7be382' },
  ];
  plate(ctx, 14, 8, 1252, 104);
  const boxW = 188;
  const gap = 20;
  const startX = 24;
  steps.forEach((step, i) => {
    const x = startX + i * (boxW + gap);
    ctx.fillStyle = 'rgba(10, 32, 56, 0.95)';
    ctx.fillRect(x, 18, boxW, 84);
    ctx.strokeStyle = step.edge;
    ctx.lineWidth = 4;
    ctx.strokeRect(x, 18, boxW, 84);
    fitWrite(ctx, step.big, x + boxW / 2, 64, 40, boxW - 14, step.bigColor);
    fitWrite(ctx, step.small, x + boxW / 2, 94, 21, boxW - 12, '#9fd0ff');
    if (i < steps.length - 1) {
      write(ctx, '→', x + boxW + gap / 2, 72, 34, '#ffffff', 'center');
    }
  });
}

function drawInstruments(ctx, state) {
  const p = state.plane;
  plate(ctx, 14, 122, 360, 274);
  const rows = [
    ['ALT · FT', `${Math.round(p.altFt)}`],
    ['SPD · KT', `${Math.round(p.iasKt)}`],
    ['HDG · DEG', `${String(Math.round(p.hdgDeg) % 360).padStart(3, '0')}`],
  ];
  rows.forEach((row, i) => {
    const y = 186 + i * 62;
    write(ctx, row[0], 28, y - 44, 19, '#9fd0ff');
    write(ctx, row[1], 150, y, 72, '#ffffff');
  });
  if (p.stalled) {
    write(ctx, 'STALL', 262, 248, 24, '#ff5d5d');
  } else if (p.shake > 0.05) {
    write(ctx, 'BUFFET', 246, 248, 24, '#ffd23f');
  }
  // Flap lever state in the label column under the heading
  // label: down at 20 degrees in cyan, up in muted blue, so
  // the lever position is an instrument reading and not only
  // a chain-panel claim.
  if (p.flapDeg >= FLAP_DOWN_DEG) {
    write(ctx, `FLAP ${FLAP_DOWN_DEG}°`, 28, 294, 21, '#57d7ff');
  } else {
    write(ctx, 'FLAP UP', 28, 294, 21, '#9fd0ff');
  }
  // Engine temperature: the fourth instrument. The number turns
  // amber as it nears the limit and red while the limiter is
  // latched; the bar runs to 130 with a tick at the limit, and
  // the status word says which side of it the engine is on.
  const temp = Math.round(p.engineTemp);
  const tempColor = p.heatLimited ? '#ff5d5d' : temp >= 82 ? '#ffb35c' : '#ffffff';
  write(ctx, `TEMP · LIMIT ${HEAT_LIMIT}`, 28, 342, 19, '#9fd0ff');
  write(ctx, `${temp}`, 150, 390, 64, tempColor);
  const status = p.heatLimited ? 'LIMITED' : temp >= 82 ? 'HOT' : 'POWER OK';
  write(ctx, status, 240, 356, 21, tempColor);
  write(ctx, `THR ${Math.round(p.lever * 100)}%`, 240, 380, 21, '#9fd0ff');
  const barX = 240;
  const barW = 118;
  const barY = 386;
  ctx.fillStyle = 'rgba(143, 192, 238, 0.25)';
  ctx.fillRect(barX, barY, barW, 8);
  ctx.fillStyle = tempColor;
  ctx.fillRect(barX, barY, Math.min(barW, (barW * temp) / 130), 8);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(barX + (barW * HEAT_LIMIT) / 130 - 1, barY - 3, 2, 14);
}

function drawWindScorePanel(ctx, state) {
  const p = state.plane;
  plate(ctx, 892, 122, 374, 142);
  write(ctx, `WIND ${Math.round(p.windKtNow)} KT FROM ${WIND_FROM_DEG}°`, 908, 158, 30);
  write(ctx, `LAYER ${Math.round(p.altFt)} FT → ${layerWindKt(p.altFt)} KT`, 908, 190, 24, '#9fd0ff');
  write(ctx, `SCORE ${state.total}`, 908, 220, 28, '#7be382');
  // The heat consequence in numbers: at the limit thrust caps at
  // 55%, which sustains 81 kt clean (69 kt with flap drag) — the
  // margin over the current effective stall is what the pilot
  // stands to lose by staying hot.
  const limitedKt = Math.round(sustainKtFor(HEAT_CAP_LEVER, p.flapDeg));
  const limitedMargin = limitedKt - effectiveStallKt(p.sacks, p.flapDeg);
  const capPct = Math.round(HEAT_CAP_LEVER * 100);
  if (p.heatLimited) {
    write(ctx, `LIMITED · ${limitedKt} KT MAX · MARGIN ${limitedMargin}`, 908, 250, 22, '#ff5d5d');
  } else {
    write(ctx, `CAP ${capPct}% → ${limitedKt} KT · MARGIN ${limitedMargin}`, 908, 250, 22, '#ffb35c');
  }
}

function drawMissionStrip(ctx, state) {
  const p = state.plane;
  plate(ctx, 14, 408, 1252, 60);
  const ringText = state.gateIdx >= GATES.length ? 'RINGS DONE' : `RING ${state.gateIdx + 1}/12`;
  const flapped = p.flapDeg >= FLAP_DOWN_DEG;
  const stallText = flapped
    ? `STALL ${stallKtFor(p.sacks)}→${effectiveStallKt(p.sacks, p.flapDeg)} KT · FLAP ${FLAP_DOWN_DEG}°`
    : `STALL ${stallKtFor(p.sacks)} KT · FLAP UP`;
  fitWrite(ctx, `${ringText} · SACKS ${p.sacks} · ${stallText} · TEMP ${Math.round(p.engineTemp)}/${HEAT_LIMIT} · FUEL ${Math.round(p.fuelLeft)}/180`, VIEW_W / 2, 450, 36, 1230);
}

// Top-down drop camera: the next drop zone, the predicted impact
// point, and the drift between them.
function drawDropCam(ctx, state) {
  const zone = DROP_ZONES.find((z) => !state.dropped.includes(z.id));
  if (!zone) return;
  const x = 892;
  const y = 272;
  const w = 374;
  const h = 124;
  plate(ctx, x, y, w, h);
  write(ctx, `DROP CAM · D${zone.id}`, x + 14, y + 30, 24, '#ffd23f');
  const impact = predictImpact(state.plane);
  const scale = 0.16; // px per metre, 900 m across the inset
  const toPx = (east, north) => ({
    x: x + w / 2 + (east - zone.east) * scale,
    y: y + h / 2 + 12 - (north - zone.north) * scale,
  });
  const targetPx = toPx(zone.east, zone.north);
  ctx.strokeStyle = '#ff5d5d';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(targetPx.x, targetPx.y, 16, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(targetPx.x - 22, targetPx.y);
  ctx.lineTo(targetPx.x + 22, targetPx.y);
  ctx.moveTo(targetPx.x, targetPx.y - 22);
  ctx.lineTo(targetPx.x, targetPx.y + 22);
  ctx.stroke();
  const impactPx = toPx(impact.east, impact.north);
  const ix = Math.max(x + 12, Math.min(x + w - 12, impactPx.x));
  const iy = Math.max(y + 40, Math.min(y + h - 12, impactPx.y));
  ctx.strokeStyle = '#ffd23f';
  ctx.beginPath();
  ctx.arc(ix, iy, 10, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(ix - 15, iy);
  ctx.lineTo(ix + 15, iy);
  ctx.moveTo(ix, iy - 15);
  ctx.lineTo(ix, iy + 15);
  ctx.stroke();
  const missM = Math.round(Math.hypot(impact.east - zone.east, impact.north - zone.north));
  write(ctx, `IMPACT ${missM} M OFF`, x + w - 14, y + 58, 22, '#ffffff', 'right');
}

function drawBanner(ctx, state, topY = 16) {
  if (!state.banner) return;
  ctx.font = 'bold 30px system-ui, sans-serif';
  const w = ctx.measureText(state.banner).width + 36;
  plate(ctx, VIEW_W / 2 - w / 2, topY, w, 48);
  write(ctx, state.banner, VIEW_W / 2, topY + 34, 30, '#ffd23f', 'center');
}

function drawFlightHud(ctx, state) {
  drawChainPanel(ctx, state);
  drawInstruments(ctx, state);
  drawWindScorePanel(ctx, state);
  drawDropCam(ctx, state);
  drawMissionStrip(ctx, state);
  drawBanner(ctx, state, 122);
}

// --- Arrival HUD -----------------------------------------------------------------------
function drawArrivalHud(ctx, state) {
  const p = state.plane;
  const proj = state.projection ?? { sinkFpm: 0, alignDeg: 0, zoneM: 0 };
  const grade = arrivalGrade(proj.sinkFpm, proj.alignDeg, proj.zoneM);
  plate(ctx, 14, 12, 470, 300);
  write(ctx, `GRADE ${grade}`, 30, 86, 76, '#7be382');
  write(ctx, `SINK ${Math.round(proj.sinkFpm)} FPM`, 30, 140, 40);
  write(ctx, `ALIGN ${Math.round(proj.alignDeg)}°`, 30, 192, 40);
  write(ctx, `ZONE ${Math.round(proj.zoneM)} M`, 30, 244, 40);
  // The approach is flown flapped: the lever position and the
  // effective stall it buys at the current load, stated with
  // the grade numbers it helps protect.
  if (p.flapDeg >= FLAP_DOWN_DEG) {
    write(ctx, `FLAPS ${FLAP_DOWN_DEG}° · STALL ${effectiveStallKt(p.sacks, p.flapDeg)} KT`, 30, 292, 30, '#57d7ff');
  } else {
    write(ctx, `FLAPS UP · STALL ${stallKtFor(p.sacks)} KT`, 30, 292, 30, '#9fd0ff');
  }
  plate(ctx, 876, 12, 390, 196);
  const whites = papiWhites(state);
  write(ctx, 'PAPI', 892, 48, 28, '#9fd0ff');
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = i < whites ? '#ffffff' : '#ff3b30';
    ctx.beginPath();
    ctx.arc(1010 + i * 56, 40, 19, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#1c2430';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  write(ctx, `${whites}W ${4 - whites}R — ${whites === 2 ? 'ON PATH' : whites > 2 ? 'HIGH' : 'LOW'}`, 892, 96, 30, whites === 2 ? '#7be382' : '#ffd23f');
  write(ctx, `SURFACE WIND ${layerWindKt(0)} KT · ${WIND_FROM_DEG}°`, 892, 140, 25);
  write(ctx, `SPD ${Math.round(p.iasKt)} KT · ALT ${Math.round(p.altFt)} FT`, 892, 182, 27, '#9fd0ff');
  drawMissionStrip(ctx, state);
  drawBanner(ctx, state);
}

// --- Mission board ------------------------------------------------------------------------
const MAP = { x: 30, y: 84, w: 752, h: 300, eastMin: -700, eastMax: 9750, northMin: -600, northMax: 2500 };

function mapPx(east, north) {
  return {
    x: MAP.x + ((east - MAP.eastMin) / (MAP.eastMax - MAP.eastMin)) * MAP.w,
    y: MAP.y + MAP.h - ((north - MAP.northMin) / (MAP.northMax - MAP.northMin)) * MAP.h,
  };
}

function drawBoardMap(ctx) {
  ctx.fillStyle = '#14597f';
  ctx.fillRect(MAP.x, MAP.y, MAP.w, MAP.h);
  ctx.strokeStyle = '#8fc0ee';
  ctx.lineWidth = 2;
  ctx.strokeRect(MAP.x, MAP.y, MAP.w, MAP.h);
  // Everything geographic stays inside the map frame.
  ctx.save();
  ctx.beginPath();
  ctx.rect(MAP.x, MAP.y, MAP.w, MAP.h);
  ctx.clip();
  // Island blobs under the route.
  const islands = [
    [0, 0, 1050], [5200, 700, 520], [5400, 1500, 1150], [6750, 760, 520], [8150, 700, 520], [8600, 80, 1000],
  ];
  ctx.fillStyle = '#5da24a';
  for (const isl of islands) {
    const c = mapPx(isl[0], isl[1]);
    const rx = (isl[2] / (MAP.eastMax - MAP.eastMin)) * MAP.w;
    const ry = (isl[2] / (MAP.northMax - MAP.northMin)) * MAP.h;
    ctx.beginPath();
    ctx.ellipse(c.x, c.y, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  // Route line: field A through every gate to field C.
  ctx.strokeStyle = '#ffd23f';
  ctx.lineWidth = 3;
  ctx.beginPath();
  const start = mapPx(FIELDS[0].east, FIELDS[0].north);
  ctx.moveTo(start.x, start.y);
  for (const gate of GATES) {
    const pt = mapPx(gate.east, gate.north);
    ctx.lineTo(pt.x, pt.y);
  }
  const end = mapPx(FIELDS[2].east, FIELDS[2].north);
  ctx.lineTo(end.x, end.y);
  ctx.stroke();
  // Numbered gates.
  for (const gate of GATES) {
    const pt = mapPx(gate.east, gate.north);
    ctx.fillStyle = '#ffd23f';
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#6e4a17';
    ctx.lineWidth = 2;
    ctx.stroke();
    write(ctx, `${gate.id}`, pt.x, pt.y + 7, 19, '#1c2430', 'center');
  }
  // Drop zones as red diamonds.
  for (const zone of DROP_ZONES) {
    const pt = mapPx(zone.east, zone.north);
    ctx.fillStyle = '#ff5d5d';
    tracePolygon(ctx, [
      { x: pt.x, y: pt.y - 12 },
      { x: pt.x + 12, y: pt.y },
      { x: pt.x, y: pt.y + 12 },
      { x: pt.x - 12, y: pt.y },
    ]);
    ctx.fill();
    // Labels sit clear of the neighbouring gate circles.
    const labelAt = zone.id === 2 ? { x: pt.x, y: pt.y - 20, align: 'center' } : { x: pt.x + 16, y: pt.y + 22, align: 'left' };
    write(ctx, `D${zone.id}`, labelAt.x, labelAt.y, 20, '#ffb3ab', labelAt.align);
  }
  // Fields.
  const fieldNotes = { A: 'A START', B: 'B RELOAD', C: 'C LAND' };
  for (const field of FIELDS) {
    const pt = mapPx(field.east, field.north);
    ctx.fillStyle = '#f5f7fa';
    ctx.fillRect(pt.x - 9, pt.y - 9, 18, 18);
    ctx.strokeStyle = '#1c2430';
    ctx.lineWidth = 2;
    ctx.strokeRect(pt.x - 9, pt.y - 9, 18, 18);
    write(ctx, fieldNotes[field.id], pt.x, pt.y - 16, 20, '#ffffff', 'center');
  }
  write(ctx, 'RINGS 80→40 M · 420–960 FT', MAP.x + 12, MAP.y + MAP.h - 12, 22, '#dff3ff');
  ctx.restore();
}

function drawBoardPanels(ctx) {
  const x = 806;
  const w = 444;
  plate(ctx, x, 84, w, 170);
  write(ctx, 'STALL BY SACKS', x + 16, 116, 27, '#9fd0ff');
  write(ctx, '0 SACKS → 52 KT', x + 16, 144, 25);
  write(ctx, '1 SACK → 58 KT', x + 16, 170, 25);
  write(ctx, '2 SACKS → 64 KT', x + 16, 196, 25);
  // The flap trade in the same table: 8 kt of stall relief
  // bought with 12 kt of drag and a quarter more burn.
  write(ctx, `FLAPS ${FLAP_DOWN_DEG}° · STALL −${FLAP_STALL_RELIEF_KT} KT`, x + 16, 222, 23, '#57d7ff');
  write(ctx, `DRAG −${FLAP_DRAG_KT} KT · BURN +25%`, x + 16, 246, 23, '#57d7ff');
  plate(ctx, x, 262, w, 96);
  write(ctx, `WIND FROM ${WIND_FROM_DEG}°`, x + 16, 290, 25, '#9fd0ff');
  write(ctx, 'SURFACE–500 FT · 8 KT', x + 16, 316, 24);
  write(ctx, '500–1000 FT · 14 KT · ABOVE · 22 KT', x + 16, 340, 24);
  plate(ctx, x, 366, w, 108);
  write(ctx, 'FUEL 180 · MAX SCORE 3450', x + 16, 388, 21, '#9fd0ff');
  write(ctx, `BURN 0.11+0.28·THR^1.6 · ${burnPerSecond(0.65).toFixed(2)}/S`, x + 16, 406, 19);
  // Engine heat, stated as its equilibrium so the tradeoff is
  // arithmetic, not flavour: temperature settles at 30 + 115·THR²,
  // the limiter caps thrust at 55% from 100 until it cools to 80,
  // and 55% thrust sustains 81 kt.
  const heatEq = Math.round(HEAT_RISE / HEAT_COOL);
  const limitedKt = Math.round(sustainKtFor(HEAT_CAP_LEVER));
  write(ctx, `HEAT ${HEAT_AMBIENT}+${heatEq}·THR^2 · LIMIT ${HEAT_LIMIT}`, x + 16, 423, 19, '#ffb35c');
  write(ctx, `THR CAP ${Math.round(HEAT_CAP_LEVER * 100)}% → ${limitedKt} KT · COOLS TO ${HEAT_RECOVER}`, x + 16, 440, 19, '#ffb35c');
  write(ctx, 'RINGS 1800 · DROPS 750 · LAND 500', x + 16, 457, 19);
  write(ctx, 'FUEL 200 · TIME 200 · SKIP −150', x + 16, 472, 19);
}

export function drawMissionBoard(ctx) {
  ctx.fillStyle = '#0a1626';
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  write(ctx, 'ISLAND POST — MISSION BOARD', 30, 52, 42, '#ffd23f');
  write(ctx, 'BUFFET BELOW STALL + 8 KT', 1250, 52, 26, '#ffb3ab', 'right');
  drawBoardMap(ctx);
  drawBoardPanels(ctx);
  plate(ctx, 30, 400, 752, 50);
  fitWrite(ctx, 'ENTER FLY · F FLAPS · SPACE DROP · X SKIP −150 · LAND AT B TO RELOAD', 406, 434, 24, 720);
}

// --- Stall check ------------------------------------------------------------------------------
function drawSidePlane(ctx, cx, cy, scale, noseUpDeg, shaking, flapped = false) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((-noseUpDeg * Math.PI) / 180);
  ctx.scale(scale, scale);
  ctx.fillStyle = '#f4f6f8';
  tracePolygon(ctx, [
    { x: -120, y: 6 },
    { x: -30, y: -14 },
    { x: 60, y: -16 },
    { x: 118, y: -4 },
    { x: 124, y: 6 },
    { x: 40, y: 14 },
    { x: -80, y: 14 },
  ]);
  ctx.fill();
  ctx.strokeStyle = '#5a6a7a';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = '#e8b13c';
  tracePolygon(ctx, [
    { x: -6, y: 8 },
    { x: 34, y: 8 },
    { x: 52, y: 34 },
    { x: 16, y: 34 },
  ]);
  ctx.fill();
  ctx.strokeStyle = '#8a6414';
  ctx.stroke();
  // Deflected flap on the wing trailing edge (the left edge of
  // the wing in side view): a darker wedge angled down from
  // the hinge, drawn only for the flapped case.
  if (flapped) {
    ctx.fillStyle = '#c78f1f';
    tracePolygon(ctx, [
      { x: -6, y: 10 },
      { x: 10, y: 10 },
      { x: -2, y: 34 },
      { x: -18, y: 30 },
    ]);
    ctx.fill();
    ctx.strokeStyle = '#6e4a17';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  tracePolygon(ctx, [
    { x: -122, y: 2 },
    { x: -104, y: -26 },
    { x: -92, y: -24 },
    { x: -102, y: 4 },
  ]);
  ctx.fill();
  ctx.fillStyle = '#2c4a66';
  ctx.beginPath();
  ctx.ellipse(52, -10, 20, 7, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  if (shaking) {
    ctx.strokeStyle = '#ff5d5d';
    ctx.lineWidth = 3;
    for (const off of [-70, -30, 10, 50]) {
      ctx.beginPath();
      ctx.moveTo(cx + off, cy - 44);
      ctx.lineTo(cx + off + 10, cy - 30);
      ctx.lineTo(cx + off, cy - 16);
      ctx.stroke();
    }
  }
}

export function drawStallCheck(ctx) {
  ctx.fillStyle = '#0a1626';
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  write(ctx, 'STALL CHECK — SACKS SET THE STALL', VIEW_W / 2, 54, 40, '#ffd23f', 'center');
  // Left case: empty hold.
  plate(ctx, 30, 84, 500, 248, 'rgba(10, 42, 24, 0.92)');
  write(ctx, '0 SACKS · STALL 52 KT · SAFE', 280, 126, 28, '#7be382', 'center');
  drawSidePlane(ctx, 280, 200, 1.35, 2, false);
  write(ctx, 'AT 58 KT: +6 KT MARGIN · CLEAN AIR', 280, 288, 26, '#ffffff', 'center');
  write(ctx, 'NO SHAKE · NO SINK PENALTY', 280, 318, 24, '#9fd0ff', 'center');
  // Right case: full hold.
  plate(ctx, 750, 84, 500, 248, 'rgba(52, 14, 14, 0.92)');
  write(ctx, '2 SACKS · STALL 64 KT · BUFFET', 1000, 126, 28, '#ff8a80', 'center');
  drawSidePlane(ctx, 1000, 200, 1.35, 12, true);
  write(ctx, 'AT 58 KT: −6 KT · STALLED', 1000, 288, 26, '#ffffff', 'center');
  write(ctx, 'SHAKE + SINK · −2 PTS PER SECOND', 1000, 318, 24, '#ffb3ab', 'center');
  // Centre speed tape with the 58 kt needle between the two
  // clean stalls, plus the cyan 56 kt tick the flap lever buys
  // at full load — the same 58 kt that stalls clean is safe
  // flapped, by 2 kt.
  plate(ctx, 548, 84, 184, 248);
  write(ctx, 'SPEED', 640, 112, 24, '#9fd0ff', 'center');
  const tapeTop = 128;
  const tapeBottom = 316;
  const ktToY = (kt) => tapeBottom - ((kt - 44) / 32) * (tapeBottom - tapeTop);
  ctx.strokeStyle = '#8fc0ee';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(640, tapeTop);
  ctx.lineTo(640, tapeBottom);
  ctx.stroke();
  for (const mark of [52, 58, 64]) {
    const y = ktToY(mark);
    ctx.strokeStyle = mark === 58 ? '#ffd23f' : '#ffffff';
    ctx.lineWidth = mark === 58 ? 5 : 3;
    ctx.beginPath();
    ctx.moveTo(618, y);
    ctx.lineTo(662, y);
    ctx.stroke();
    write(ctx, `${mark}`, 610, y + 8, 24, mark === 58 ? '#ffd23f' : '#ffffff', 'right');
  }
  const flapY = ktToY(effectiveStallKt(2, FLAP_DOWN_DEG));
  ctx.strokeStyle = '#57d7ff';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(618, flapY);
  ctx.lineTo(662, flapY);
  ctx.stroke();
  write(ctx, 'YOU 58', 670, ktToY(58) - 14, 21, '#ffd23f');
  write(ctx, '56 FLAP', 670, flapY + 24, 20, '#57d7ff');
  // Third case: the same full hold with flap down. The speed
  // that stalled clean now flies, and the price is stated
  // beside the relief so the trade reads whole.
  plate(ctx, 30, 340, 1220, 52, 'rgba(8, 38, 52, 0.94)');
  drawSidePlane(ctx, 120, 366, 0.55, 4, false, true);
  fitWrite(ctx, `2 SACKS + FLAP ${FLAP_DOWN_DEG}° → STALL ${effectiveStallKt(2, FLAP_DOWN_DEG)} KT · AT 58 KT SAFE (+2) · DRAG −${FLAP_DRAG_KT} · BURN +25%`, 700, 376, 26, 1020, '#57d7ff');
  plate(ctx, 30, 400, 1220, 52);
  write(ctx, 'DROP A SACK → STALL FALLS 6 KT AT ONCE · BUFFET BAND = STALL + 8 KT · 1 SACK = 58 KT', VIEW_W / 2, 434, 26, '#ffffff', 'center');
}

// --- Results -------------------------------------------------------------------------------------
function drawResults(ctx, state) {
  const b = state.breakdown;
  if (!b) return;
  plate(ctx, 340, 70, 600, 330);
  write(ctx, state.crashed ? 'MISSION LOST' : 'MISSION COMPLETE', VIEW_W / 2, 126, 38, state.crashed ? '#ff8a80' : '#7be382', 'center');
  write(ctx, `RINGS ${b.gates} · DROPS ${b.drops}`, VIEW_W / 2, 176, 28, '#ffffff', 'center');
  write(ctx, `LANDING ${b.arrival}${state.arrival ? ` (GRADE ${state.arrival.grade})` : ''}`, VIEW_W / 2, 216, 28, '#ffffff', 'center');
  write(ctx, `FUEL + TIME ${b.fuel + b.time}`, VIEW_W / 2, 256, 28, '#ffffff', 'center');
  write(ctx, `SKIP −${b.skipPenalty} · BUFFET −${b.shakePenalty}`, VIEW_W / 2, 296, 28, '#ffb3ab', 'center');
  write(ctx, `TOTAL ${b.total} / 3450`, VIEW_W / 2, 352, 38, '#ffd23f', 'center');
  write(ctx, 'R FLY AGAIN', VIEW_W / 2, 388, 22, '#9fd0ff', 'center');
}

// --- Scene assembly ----------------------------------------------------------------------------------
export function drawScene(ctx, state) {
  if (state.screen === 'board') {
    drawMissionBoard(ctx);
    return;
  }
  if (state.screen === 'stall') {
    drawStallCheck(ctx);
    return;
  }
  const cam = makeCamera(state);
  const sky = ctx.createLinearGradient(0, 0, 0, HORIZON_Y + 50);
  sky.addColorStop(0, '#57a8e8');
  sky.addColorStop(1, '#e2f4ff');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  ctx.fillStyle = '#166487';
  ctx.fillRect(0, HORIZON_Y - state.plane.pitchDeg * 2.2, VIEW_W, VIEW_H);
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  for (let i = 0; i < 6; i++) {
    const cx = (((i * 271 - state.plane.hdgDeg * 3) % 1400) + 1400) % 1400 - 60;
    const cy = 34 + (i % 3) * 32;
    ctx.beginPath();
    ctx.ellipse(cx, cy, 76, 15, 0, 0, Math.PI * 2);
    ctx.ellipse(cx + 46, cy + 6, 52, 12, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  drawTerrain(ctx, cam);
  for (const field of FIELDS) drawRunway(ctx, cam, field, state);
  drawPapiLights(ctx, cam, state);
  drawGates(ctx, cam, state);
  drawDropZones(ctx, cam, state);
  drawAeroplane(ctx, state);
  if (state.phase === 'final' || state.phase === 'rollout') drawArrivalHud(ctx, state);
  else drawFlightHud(ctx, state);
  if (state.phase === 'done') drawResults(ctx, state);
}
