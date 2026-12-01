// Generates the forward-swept-wing aerospace craft recipe files.
// Writes examples/scifi-jet-fsw/ops.json plus numbered append chunks.
import { writeFileSync } from 'node:fs';

const OUT = 'examples/scifi-jet-fsw';
const ops = [];
const push = (op) => ops.push(op);
const box = (a, b, mat) => push({ op: 'box', a, b, mat });

// ---------------------------------------------------------------- materials
const materials = [
  { name: 'airframe_white', baseColor: '#eef2f6', metallic: 0.22, roughness: 0.3, randomization: { value: 0.022 } },
  { name: 'airframe_gray', baseColor: '#c6cfd9', metallic: 0.28, roughness: 0.36, randomization: { value: 0.028 } },
  { name: 'airframe_dark', baseColor: '#8b95a2', metallic: 0.34, roughness: 0.42, randomization: { value: 0.03 } },
  { name: 'panel_line', baseColor: '#58626e', metallic: 0.4, roughness: 0.5 },
  { name: 'seam_dark', baseColor: '#333b45', metallic: 0.36, roughness: 0.55 },
  { name: 'metal_steel', baseColor: '#9ca8b7', metallic: 0.78, roughness: 0.29, randomization: { value: 0.03 } },
  { name: 'metal_chrome', baseColor: '#dce5ee', metallic: 0.9, roughness: 0.16 },
  { name: 'canopy_glass', baseColor: '#14303d', metallic: 0.45, roughness: 0.12 },
  { name: 'canopy_sheen', baseColor: '#2f6376', metallic: 0.5, roughness: 0.1 },
  { name: 'vent_black', baseColor: '#10141a', metallic: 0.3, roughness: 0.62 },
  { name: 'nozzle_dark', baseColor: '#2b323b', metallic: 0.55, roughness: 0.44 },
  { name: 'engine_glow', baseColor: '#5fe4ff', metallic: 0.1, roughness: 0.4, emissive: '#4fdcff', emissiveIntensity: 1.55 },
  { name: 'glow_cyan', baseColor: '#35e9ff', metallic: 0.1, roughness: 0.4, emissive: '#35e9ff', emissiveIntensity: 1.45 },
  { name: 'nav_red', baseColor: '#ff445c', metallic: 0.1, roughness: 0.45, emissive: '#ff334f', emissiveIntensity: 1.4 },
  { name: 'nav_green', baseColor: '#3dffa8', metallic: 0.1, roughness: 0.45, emissive: '#2bff9e', emissiveIntensity: 1.4 },
];

// ---------------------------------------------------------------- fuselage
// control stations: [z, halfWidth, yBottom, yTop]
const FKEYS = [
  [-40, 1.5, 11.5, 13.5],
  [-36, 3.0, 10.5, 15.0],
  [-30, 4.6, 9.5, 16.2],
  [-22, 5.8, 8.5, 17.2],
  [-12, 6.6, 8.0, 18.0],
  [0, 6.6, 8.0, 18.0],
  [12, 6.2, 8.2, 18.0],
  [22, 5.6, 8.6, 18.0],
  [32, 5.2, 9.0, 17.8],
  [40, 4.4, 9.6, 17.2],
  [46, 3.4, 10.2, 16.4],
  [51, 2.4, 10.8, 15.4],
  [56, 1.2, 11.4, 13.8],
];

function lerpKeys(z) {
  if (z <= FKEYS[0][0]) return FKEYS[0];
  if (z >= FKEYS[FKEYS.length - 1][0]) return FKEYS[FKEYS.length - 1];
  for (let i = 0; i < FKEYS.length - 1; i += 1) {
    const [z0, w0, b0, t0] = FKEYS[i];
    const [z1, w1, b1, t1] = FKEYS[i + 1];
    if (z >= z0 && z <= z1) {
      const t = (z - z0) / (z1 - z0);
      return [z, w0 + (w1 - w0) * t, b0 + (b1 - b0) * t, t0 + (t1 - t0) * t];
    }
  }
  return FKEYS[FKEYS.length - 1];
}

const stations = [];
for (let z = -40; z <= 56; z += 1) {
  const [, w, b0, t0] = lerpKeys(z);
  stations.push({
    z,
    hw: Math.max(1, Math.round(w)),
    y0: Math.round(b0),
    y1: Math.round(t0),
  });
}

// octagonal cross-section, one z slice at a time
for (const { z, hw, y0, y1 } of stations) {
  const w1 = Math.max(1, hw - 1);
  const w2 = Math.max(1, hw - 2);
  box([-hw, y0 + 1, z], [hw, y1 - 1, z], 'airframe_white');
  box([-w1, y0, z], [w1, y1, z], 'airframe_white');
  if (y1 - y0 >= 4) {
    box([-w2, y1, z], [w2, y1, z], 'airframe_white');
    box([-w2, y0, z], [w2, y0, z], 'airframe_gray');
  }
}

// chine strake: crisp edge line along the flank
for (const { z, hw } of stations) {
  if (hw < 3) continue;
  box([hw, 12, z], [hw, 12, z], 'airframe_gray');
  box([-hw, 12, z], [-hw, 12, z], 'airframe_gray');
}

// dorsal spine fairing
box([-1, 18, -22], [1, 18, 4], 'airframe_gray');
box([-2, 18, -10], [-2, 18, 2], 'airframe_white');
box([2, 18, -10], [2, 18, 2], 'airframe_white');

// ---------------------------------------------------------------- canopy
// stepped windscreen: each course steps forward, forming a raked windshield
box([-3, 17, 22], [3, 18, 32], 'canopy_glass');
box([-3, 17, 33], [3, 18, 33], 'seam_dark');
box([-2, 19, 23], [2, 19, 31], 'canopy_glass');
box([-1, 20, 24], [1, 20, 29], 'canopy_glass');
box([-2, 19, 25], [-2, 19, 29], 'canopy_sheen');
box([0, 20, 25], [0, 20, 28], 'canopy_sheen');
// raked front: 3 stepped courses walking forward
box([-2, 18, 21], [2, 18, 21], 'canopy_glass');
box([-1, 19, 22], [1, 19, 22], 'canopy_glass');
box([-1, 20, 23], [1, 20, 23], 'seam_dark');
// frame
box([-3, 17, 20], [3, 18, 20], 'seam_dark');
box([-4, 17, 21], [-4, 18, 32], 'airframe_white');
box([4, 17, 21], [4, 18, 32], 'airframe_white');
box([-1, 19, 31], [1, 19, 31], 'airframe_white');
box([-1, 20, 24], [1, 20, 24], 'seam_dark');
box([-1, 20, 30], [1, 20, 30], 'airframe_white');

// ---------------------------------------------------------------- main wing
// profile: root 4 voxels thick -> mid 3 -> tip 2
const SPAN0 = 6;
const SPAN1 = 34;
const wingCols = [];
for (let x = SPAN0; x <= SPAN1; x += 1) {
  const t = (x - SPAN0) / (SPAN1 - SPAN0);
  const le = Math.round(14 + t * 26);
  const chord = Math.round(27 - t * 12);
  const te = le - chord;
  const y0 = x <= 12 ? 10 : 11;
  const y1 = x <= 24 ? 13 : 12;
  wingCols.push({ x, le, te, y0, y1, t });
}
const OUTER = 23;

// flap band runs (trailing edge), merged where the TE z repeats
const flapRuns = [];
for (const c of wingCols) {
  const last = flapRuns[flapRuns.length - 1];
  if (last && last.te === c.te) last.x1 = c.x;
  else flapRuns.push({ x0: c.x, x1: c.x, te: c.te });
}

for (const s of [1, -1]) {
  for (const { x, le, te, y0, y1 } of wingCols) {
    const mat = x >= OUTER ? 'airframe_gray' : 'airframe_white';
    // main panel, top + bottom chamfer baked into the leading edge strip below
    box([s * x, y0 + 1, te + 3], [s * x, y1, le - 2], mat);
    box([s * x, y0, te + 3], [s * x, y0, le - 2], 'airframe_dark'); // dark underside edge
    // leading edge: bottom reaches `le`, top stops at `le-1` -> chamfer
    box([s * x, y0, le - 1], [s * x, y1 - 1, le], mat);
    box([s * x, y0, le - 1], [s * x, y0, le], 'airframe_dark');
    // wing-root fairing
    if (x <= 12) {
      box([s * x, 9, te + 6], [s * x, 9, le - 5], 'airframe_white');
      box([s * x, 14, te + 8], [s * x, 14, le - 8], 'airframe_white');
    }
  }
  for (const run of flapRuns) {
    box([s * run.x0, 11, run.te], [s * run.x1, 12, run.te + 2], 'airframe_gray');
  }
  // LERX: forward strake from the wing root toward the nose
  for (let x = 5; x <= 10; x += 1) {
    const le = Math.round(14 + ((x - SPAN0) / (SPAN1 - SPAN0)) * 26);
    const reach = 11 - (x - 5) * 2;
    box([s * x, 11, le + 1], [s * x, 12, le + reach], 'airframe_white');
    box([s * x, 11, le + reach], [s * x, 11, le + reach], 'airframe_gray');
  }
}

// wingtip: upright canted winglet (not a clamp lying on the surface)
for (const s of [1, -1]) {
  const tip = wingCols[wingCols.length - 1];
  for (let i = 0; i < 6; i += 1) {
    const k = Math.round(i * 0.4);
    box([s * (SPAN1 + k), 13 + i, tip.le - 10 + i], [s * (SPAN1 + k), 13 + i, tip.le - 4 + i], 'airframe_white');
  }
  box([s * (SPAN1 + 2), 18, tip.le - 6], [s * (SPAN1 + 2), 18, tip.le - 2], 'airframe_dark');
  box([s * (SPAN1 + 2), 18, tip.le - 1], [s * (SPAN1 + 2), 18, tip.le - 1], 'glow_cyan');
  box([s * (SPAN1 + 1), 18, tip.le - 9], [s * (SPAN1 + 1), 18, tip.le - 3], 'airframe_dark');
}

// ---------------------------------------------------------------- canard
for (const s of [1, -1]) {
  for (let x = 3; x <= 15; x += 1) {
    const le = Math.round(42 - (x - 3) * 0.9);
    const te = le - 6;
    box([s * x, 10, te], [s * x, 11, le - 2], 'airframe_white');
    box([s * x, 10, te], [s * x, 10, le - 2], 'airframe_dark');
    box([s * x, 10, le - 1], [s * x, 11, le], 'airframe_white');
  }
}

// ---------------------------------------------------------------- engine nacelles
for (const s of [1, -1]) {
  const cx = s * 8;
  // solid nacelle body, tapering forward
  push({ op: 'cylinder', base: [cx, 14, -44], radius: 5.6, topRadius: 3.6, height: 22, axis: 2, mat: 'airframe_white' });
  // converging nozzle: four overlapping rings (solid, no facets breaking apart)
  for (let i = 0; i < 4; i += 1) {
    push({
      op: 'cylinder',
      base: [cx, 14, -48 + i],
      radius: 5.6 - i * 0.4,
      height: 1,
      axis: 2,
      innerRadius: 3.8 - i * 0.4,
      mat: 'nozzle_dark',
    });
  }
  // burnt sleeve around the nozzle
  push({ op: 'repaint', box: [cx - 7, 7, -48, cx + 7, 21, -41], mat: 'nozzle_dark' });
  // flame: bright core, dark surround (inverted from the old "lens" read)
  push({ op: 'disc', center: [cx, 14, -44], radius: 4.2, axis: 2, mat: 'vent_black', innerRadius: 2.8 });
  push({ op: 'disc', center: [cx, 14, -44], radius: 2.8, axis: 2, mat: 'engine_glow' });
  push({ op: 'disc', center: [cx, 14, -44], radius: 1.0, axis: 2, mat: 'glow_cyan' });
  // intake mouth with lip
  push({ op: 'disc', center: [cx, 14, -22], radius: 2.8, axis: 2, mat: 'vent_black' });
  box([cx - 3, 15, -23], [cx + 3, 15, -23], 'airframe_dark');
  box([cx - 3, 13, -23], [cx + 3, 13, -23], 'airframe_dark');
  box([cx - 3, 13, -23], [cx - 3, 15, -23], 'airframe_dark');
  box([cx + 3, 13, -23], [cx + 3, 15, -23], 'airframe_dark');
  // cowl collar ring
  push({ op: 'cylinder', base: [cx, 14, -34], radius: 4.35, height: 2, axis: 2, mat: 'airframe_gray' });
  // upper cowl spine + mount fairing
  box([cx - 1, 19, -40], [cx + 1, 19, -24], 'airframe_gray');
  box([s * 5, 11, -30], [s * 7, 17, -24], 'airframe_white');
  box([s * 5, 12, -30], [s * 5, 12, -24], 'airframe_gray');
}

// centre boat-tail: stepped cone, not a flat black wall
box([-1, 12, -44], [1, 13, -42], 'metal_steel');
box([-2, 11, -42], [2, 14, -40], 'airframe_white');
box([-3, 10, -40], [3, 15, -37], 'airframe_white');
box([-1, 12, -44], [1, 13, -44], 'seam_dark');

// ---------------------------------------------------------------- twin canted fins
for (const s of [1, -1]) {
  // root fillet: wide at the base, monotonic taper (no tray overhangs)
  box([s * 1, 17, -28], [s * 4, 17, -13], 'airframe_gray');
  box([s * 2, 18, -27], [s * 4, 18, -15], 'airframe_gray');
  for (let y = 19; y <= 34; y += 1) {
    const k = Math.round((y - 19) * 0.28);
    const za = -28 + Math.round((y - 19) * 0.5);
    const zb = -14 - Math.round((y - 19) * 0.2);
    const mat = y >= 31 ? 'airframe_dark' : 'airframe_gray';
    box([s * (2 + k), y, za], [s * (3 + k), y, zb], mat);
    box([s * (2 + k), y, za], [s * (2 + k), y, za], 'airframe_white');
  }
  box([s * 6, 34, -21], [s * 7, 34, -17], 'metal_steel');
  box([s * 6, 33, -20], [s * 7, 33, -19], s === 1 ? 'nav_green' : 'nav_red');
}

// ---------------------------------------------------------------- tailplanes
for (const s of [1, -1]) {
  for (let x = 12; x <= 22; x += 1) {
    const za = -44 + Math.round((x - 12) * 0.5);
    const zb = -33 + Math.round((x - 12) * 0.6);
    box([s * x, 13, za], [s * x, 14, zb], 'airframe_gray');
    box([s * x, 14, za], [s * x, 14, za], 'metal_steel');
    box([s * x, 13, za], [s * x, 13, za], 'airframe_dark');
  }
}

// ---------------------------------------------------------------- flanks + greebles
for (const s of [1, -1]) {
  for (let i = 0; i < 4; i += 1) box([s * 6, 13 + i, -8], [s * 6, 13 + i, -2], 'seam_dark');
  box([s * 5, 15, 15], [s * 6, 15, 19], 'panel_line');
  box([s * 4, 9, -20], [s * 6, 9, -16], 'panel_line');
  box([s * 4, 13, 38], [s * 4, 14, 42], 'canopy_glass');
  box([s * 4, 12, 37], [s * 4, 12, 43], 'seam_dark');
  box([s * 4, 15, 37], [s * 4, 15, 43], 'seam_dark');
  box([s * 4, 11, 37], [s * 4, 11, 43], 'seam_dark');
  box([s * 6, 10, -16], [s * 6, 10, 8], 'airframe_gray');
  // access hatch on the upper wing
  box([s * 15, 14, 6], [s * 18, 14, 10], 'airframe_dark');
  box([s * 15, 14, 6], [s * 15, 14, 10], 'panel_line');
}

// ---------------------------------------------------------------- landing gear
box([-1, 3, 35], [1, 11, 36], 'metal_steel');
push({ op: 'cylinder', base: [0, 3, 36], radius: 1.6, height: 2, axis: 0, mat: 'nozzle_dark' });
push({ op: 'disc', center: [0, 3, 36], radius: 0.9, axis: 0, mat: 'metal_chrome' });
for (const s of [1, -1]) {
  box([s * 4, 4, -13], [s * 6, 9, -11], 'metal_steel');
  push({ op: 'cylinder', base: [s * 5, 3, -12], radius: 2.3, height: 3, axis: 0, mat: 'nozzle_dark' });
  push({ op: 'disc', center: [s * 6, 3, -12], radius: 1.1, axis: 0, mat: 'metal_chrome' });
}

// ---------------------------------------------------------------- lights
box([-3, 12, 44], [-3, 12, 44], 'glow_cyan');
box([3, 12, 44], [3, 12, 44], 'glow_cyan');
box([-4, 10, -2], [-4, 10, -2], 'glow_cyan');
box([4, 10, -2], [4, 10, -2], 'glow_cyan');
box([-1, 13, 52], [1, 13, 52], 'glow_cyan');

// ---------------------------------------------------------------- panel seams
const seamOps = [];
const sm = (a, b, mat) => seamOps.push({ op: 'box', a, b, mat });
for (let z = -30; z <= 50; z += 10) {
  const st = stations.find((item) => item.z === z);
  if (!st) continue;
  sm([-Math.max(1, st.hw - 1), st.y1, z], [Math.max(1, st.hw - 1), st.y1, z], 'panel_line');
}
for (const s of [1, -1]) {
  for (const { x, le, y1, te } of wingCols) {
    // two spanwise panel seams tracking the sweep, softened into 2-voxel dashes
    if ((x - SPAN0) % 2 !== 0) continue;
    if (le - 9 >= te + 3) sm([s * x, y1, le - 9], [s * x, y1, le - 8], 'panel_line');
    if (le - 18 >= te + 3) sm([s * x, y1, le - 18], [s * x, y1, le - 17], 'panel_line');
    if (te + 5 < le - 20) sm([s * x, y1, te + 5], [s * x, y1, te + 6], 'panel_line');
  }
  sm([s * 6, 13, 20], [s * 6, 13, 26], 'panel_line');
  sm([s * 2, 18, -20], [s * 2, 18, 2], 'panel_line');
  sm([s * 6, 16, 8], [s * 6, 16, 14], 'panel_line');
}
sm([-3, 16, 30], [3, 16, 30], 'seam_dark');

// ---------------------------------------------------------------- assemble + chunk
const all = ops.concat(seamOps);
const LIMIT = 240;
const chunks = [];
for (let i = 0; i < all.length; i += LIMIT) chunks.push(all.slice(i, i + LIMIT));

chunks.forEach((chunk, i) => {
  const name = i === 0 ? 'ops.json' : `ops-${i + 1}.json`;
  const payload = {
    name: '科幻前掠翼空天飞行器',
    note: '灰白主色的前掠翼空天飞行器：八边形渐缩机身、4-3-2 变厚度前掠主翼（倒角前缘 + 分段襟翼 + 边条）、鸭翼、外倾双垂尾、直立倾转翼尖小翼、双发短舱收敛喷口、斜坡风挡，单一连通机体。',
    ...(i === 0 ? { materials } : {}),
    ops: chunk,
  };
  writeFileSync(`${OUT}/${name}`, JSON.stringify(payload, null, 2) + '\n', 'utf8');
});
console.log(JSON.stringify({ totalOps: all.length, chunks: chunks.map((c) => c.length) }));