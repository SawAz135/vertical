import * as THREE from 'three';
import { GLSL_NOISE, TAU } from '../core/util.js';
import { VARIETIES, R0 } from './potatoes.js';
import { digMap, DIG_GLSL, DIG } from './dig.js';

// =====================================================================================
// PROCEDURAL 3D POTATOES (GPU) — real, lit, shadowed, deformed 3D potatoes generated
// entirely in the vertex shader from gl_InstanceID: no per-instance buffers, no texture
// of potatoes anywhere. Two placements share the same potato shading:
//   • PotatoCarpet: the endless potato desert. Camera-centred clipmap rings (each ring
//     doubles the cell size), two staggered layers so it is a tight pile, heights from a
//     baked height field (dunes + mountains), cells are world-locked (no swimming).
//   • JarFill: the potatoes stacked against the jar glass + the domed top surface.
// Far potatoes grow slowly with distance so they never fall below ~2 px (no shimmer).
// =====================================================================================

// beige-realistic palette (golden potatoes are never part of the pile)
const PILE = VARIETIES.filter(v => v.id !== 'doree');
const COLS = PILE.map(v => new THREE.Vector3(...v.col));

const COMMON = /* glsl */`
${GLSL_NOISE}
uniform vec3 uPCol[5];
varying vec3 vPD; varying vec4 vPM;
bool gAlive; float gPurple = 0.0; // chance of a rare purple potato in this placement
mat3 wmpRotY(float a){ float c=cos(a), s=sin(a); return mat3(c,0.0,-s, 0.0,1.0,0.0, s,0.0,c); }
mat3 wmpRotX(float a){ float c=cos(a), s=sin(a); return mat3(1.0,0.0,0.0, 0.0,c,s, 0.0,-s,c); }
mat3 wmpRotZ(float a){ float c=cos(a), s=sin(a); return mat3(c,s,0.0, -s,c,0.0, 0.0,0.0,1.0); }
float wmpH2(vec2 p, float k){ return wmpH3(vec3(p, k)); }
`;

// vertex body: needs the placement to define  bool wmpPlace(out vec3 P, out float S, out vec4 R, out float AO)
const VERT_NORMAL = /* glsl */`
vec3 pP; float pS; vec4 pR; float pAO;
gAlive = wmpPlace(pP, pS, pR, pAO);
vec3 wn = normalize(position);
float elong = 1.08 + pR.y * 0.42, flt = 0.78 + pR.z * 0.16, bend = pR.w < 0.7 ? pR.w * 0.14 : (pR.w - 0.7) * 1.2;
float seed = pR.x * 97.0;
vec3 q = wn;
if (gAlive) {
  float r = 1.0 + 0.09 * wmpNoise(wn * 2.1 + seed) + 0.035 * wmpNoise(wn * 5.3 + seed * 1.7);
#ifdef WMP_HQ
  r -= 0.02 * smoothstep(0.55, 0.9, wmpNoise(wn * 9.0 + seed * 3.1));
#endif
  q = wn * r; q.y += bend * q.x * q.x * 1.35 - bend * 0.32;
}
mat3 rot = wmpRotY(pR.x * 6.2831 + pR.y * 17.0) * wmpRotX((fract(pR.z * 13.7) - 0.5) * 0.7) * wmpRotZ((fract(pR.w * 7.3) - 0.5) * 0.6);
vec3 sc = vec3(elong, flt, 1.0);
vec3 objectNormal = normalize(rot * (normalize(q) / sc));
vec3 gPos = gAlive ? pP + rot * (q * sc) * (pS * ${R0.toFixed(4)}) : vec3(0.0, -1.0e4, 0.0);
// contact shading: undersides and deeper layers are darker (potatoes shadow each other)
float vy = (rot * wn).y;
float vari = fract(pR.x * 31.7 + pR.y * 5.1);
// golden potatoes on top; the rare purple ones only show up deeper in the pile
float vf = vari < 0.72 ? 0.0 : 1.0; if (fract(pR.y * 47.3 + pR.z * 3.7) < gPurple) vf = 4.0;
vPD = wn; vPM = vec4(seed, vf, pAO * mix(0.42, 1.0, smoothstep(-0.75, 0.55, vy)), pR.w);
`;

const FRAG = /* glsl */`
{
  vec3 n = normalize(vPD); float seed = vPM.x;
  vec3 base = uPCol[int(vPM.y + 0.5)];
  float tone = wmpNoise(n * 3.0 + seed) * 0.5 + 0.5;
  float fine = wmpNoise(n * 24.0 + seed * 2.0);
  vec3 col = base * (0.84 + tone * 0.24) + fine * 0.025;
  col *= 1.0 - 0.05 * smoothstep(0.2, 0.7, abs(wmpNoise(n * 14.0 + seed)));
  float e = wmpNoise(n * 9.0 + seed * 3.1);
  col = mix(col, col * vec3(0.72, 0.6, 0.5), smoothstep(0.7, 0.9, e) * 0.8);
#ifdef WMP_HQ
  float sp1 = wmpNoise(n * 46.0 + seed * 4.0);
  col = mix(col, vec3(0.38, 0.27, 0.16), smoothstep(0.84, 0.93, sp1) * 0.6);
#endif
  float d = wmpNoise(n * 4.2 + seed * 5.0 + 10.0);
  col = mix(col, vec3(0.5, 0.38, 0.24), smoothstep(0.35, 0.85, d) * 0.3);
  // occasional dark spot
  if (vPM.w > 0.86) { float sd = dot(n, normalize(vec3(sin(seed), cos(seed * 1.3), sin(seed * 2.1)))) + wmpNoise(n * 7.0 + seed) * 0.04; col = mix(col, vec3(0.14, 0.09, 0.06), smoothstep(0.93, 0.96, sd) * 0.9); }
  col *= vPM.z;
  diffuseColor.rgb = pow(clamp(col, 0.0, 1.5), vec3(2.2));
}`;

const BUMP = /* glsl */`
// skin relief: tiny bumps, shallow eyes and lenticels perturb the shading normal (bump from
// screen-space derivatives: no tangents, no textures, ~3 noise taps)
{
  vec3 bn = normalize(BUMPDIR);
  float bh = wmpNoise(bn * 22.0 + BUMPSEED) * 0.55 + wmpNoise(bn * 47.0 - BUMPSEED) * 0.3
           - smoothstep(0.7, 0.92, wmpNoise(bn * 9.0 + BUMPSEED * 3.1)) * 1.6;
  bh *= BUMPAMP;
  vec3 bp = -vViewPosition; vec3 bsx = dFdx(bp), bsy = dFdy(bp);
  vec2 bdh = vec2(dFdx(bh), dFdy(bh));
  vec3 bR1 = cross(bsy, normal), bR2 = cross(normal, bsx);
  float bdet = dot(bsx, bR1) * faceDirection;
  vec3 bgrad = sign(bdet) * (bdh.x * bR1 + bdh.y * bR2);
  normal = normalize(abs(bdet) * normal - bgrad);
}`;
function procMaterial(key, placementGLSL, uniforms, hq) {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0, color: 0xffffff });
  const U = Object.assign({ uPCol: { value: COLS } }, uniforms);
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, U);
    const def = hq ? '#define WMP_HQ\n' : '';
    sh.vertexShader = def + sh.vertexShader
      .replace('#include <common>', '#include <common>\n' + COMMON + placementGLSL)
      .replace('#include <beginnormal_vertex>', VERT_NORMAL)
      .replace('#include <begin_vertex>', 'vec3 transformed = gPos;')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\nif (!gAlive) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);');
    sh.fragmentShader = def + sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${GLSL_NOISE}\nuniform vec3 uPCol[5]; varying vec3 vPD; varying vec4 vPM;`)
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + FRAG)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\nroughnessFactor = mix(0.74, 0.52, smoothstep(0.3, 0.8, wmpNoise(normalize(vPD) * 6.0 + vPM.x)));`)
      // relief on the near (HQ) potatoes; contact occlusion also darkens reflections between potatoes
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + (hq ? BUMP.replace(/BUMPDIR/g, 'vPD').replace(/BUMPSEED/g, 'vPM.x').replace(/BUMPAMP/g, '0.0035') : ''))
      .replace('#include <aomap_fragment>', '#include <aomap_fragment>\n{ float cao = clamp(vPM.z, 0.0, 1.0); reflectedLight.indirectSpecular *= cao * cao; reflectedLight.indirectDiffuse *= mix(0.7, 1.0, cao); }');
  };
  m.customProgramCacheKey = () => 'wmp-proc-' + key + (hq ? '-hq' : '');
  m.userData.U = U;
  return m;
}
function potatoGeo(detail) {
  // merged icosphere so the deformation keeps a watertight surface
  // detail -1: an octahedron (6 vertices) for far rings, where a potato covers a few pixels
  const g = detail < 0 ? new THREE.OctahedronGeometry(1, 0) : new THREE.IcosahedronGeometry(1, detail), pos = g.attributes.position, map = new Map(), verts = [], idx = [];
  for (let i = 0; i < pos.count; i++) {
    const key = `${pos.getX(i).toFixed(4)},${pos.getY(i).toFixed(4)},${pos.getZ(i).toFixed(4)}`;
    let j = map.get(key); if (j === undefined) { j = verts.length / 3; verts.push(pos.getX(i), pos.getY(i), pos.getZ(i)); map.set(key, j); }
    idx.push(j);
  }
  const out = new THREE.InstancedBufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(verts.slice(), 3));
  out.setIndex(idx);
  return out;
}

// ------------------------------------------------------------------------------------
// height field: baked once (near: fine grid, far: coarse grid up to the mountains)
// ------------------------------------------------------------------------------------
function heightTex(fn, half, n) {
  const data = new Uint16Array(n * n), step = (2 * half) / (n - 1); let lo = 1e9, hi = -1e9;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const h = fn(-half + i * step, -half + j * step); lo = Math.min(lo, h); hi = Math.max(hi, h); data[j * n + i] = THREE.DataUtils.toHalfFloat(h); }
  const t = new THREE.DataTexture(data, n, n, THREE.RedFormat, THREE.HalfFloatType); t.userData.range = [lo, hi];
  t.magFilter = t.minFilter = THREE.LinearFilter; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; t.needsUpdate = true;
  return t;
}

const CARPET_GLSL = /* glsl */`
${DIG_GLSL}
uniform vec3 uCam; uniform float uS, uSP, uN, uLvl, uLayers, uRmax, uD1, uL0;
uniform vec3 uRect; // x, z: first cell of this strip, y: strip width in cells (only the visible part of the ring is drawn)
uniform float uCnt; // cells in the strip (instances beyond it are the second, staggered layer)
uniform sampler2D uHN, uHF; uniform vec3 uHNI, uHFI; // half extent, texel count
uniform vec4 uJarC; // x, z, radius (no potatoes inside the jar plinth)
float wmpHgtT(sampler2D t, vec3 I, vec2 p){ vec2 uv = (p + I.x) / (2.0 * I.x); uv = (uv * (I.y - 1.0) + 0.5) / I.y; return texture(t, uv).r; }
float wmpHgt(vec2 p){ vec2 a = abs(p); return max(a.x, a.y) < uHNI.x - 1.0 ? wmpHgtT(uHN, uHNI, p) : wmpHgtT(uHF, uHFI, p); }
bool wmpPlace(out vec3 P, out float S, out vec4 R, out float AO){
  float id = float(gl_InstanceID), layer = uL0;
  if (id >= uCnt) { layer = 1.0; id -= uCnt; }
  float row = floor((id + 0.5) / uRect.y);
  vec2 cell = uRect.xz + vec2(id - row * uRect.y, row);
  float k = layer * 3.0 + uLvl * 7.0;
  R = vec4(wmpH2(cell, k + 0.11), wmpH2(cell, k + 1.37), wmpH2(cell, k + 2.71), wmpH2(cell, k + 4.13));
  vec2 jit = vec2(wmpH2(cell, k + 5.9), wmpH2(cell, k + 6.7)) - 0.5;
  vec2 wp = (cell + 0.5 + layer * 0.5 + jit * 0.55) * uS; // gentle jitter: no clumps, no holes
  S = 1.0; AO = 1.0; P = vec3(0.0);
  // the finer ring already covers this cell
  if (uLvl > 0.5) { vec2 c2 = floor(wp / uSP) - floor(uCam.xz / uSP); if (all(greaterThanEqual(c2, vec2(-uN * 0.5))) && all(lessThan(c2, vec2(uN * 0.5)))) return false; }
  vec2 dc = wp - uCam.xz; float dist = length(dc);
  if (dist > uRmax) return false;
  if (length(wp - uJarC.xy) < uJarC.z) return false;
  float grow = max(1.0, dist / uD1);
  S = (0.95 + R.y * 0.35) * grow * (1.0 - layer * 0.04);
  float dug = wmpDig(wp);
  float h = wmpHgt(wp) + dug;
  P = vec3(wp.x, h + ${R0.toFixed(4)} * S * (0.34 - layer * 0.62) + (R.z - 0.5) * 0.02 * grow, wp.y);
  // cheap frustum rejection before any deformation work
  vec4 cp = projectionMatrix * viewMatrix * vec4(P, 1.0);
  float rad = ${R0.toFixed(4)} * S * 2.2;
  if (cp.w < -rad) return false;
  float m = cp.w * 1.04 + rad * 3.0;
  if (abs(cp.x) > m || abs(cp.y) > m) return false;
  AO = layer > 0.5 ? 0.72 : 1.0; gPurple = (layer > 0.5 && uLvl < 2.5 ? 0.05 : 0.0) + clamp(-dug * 0.35, 0.0, 0.3); // deeper = more purple
  AO *= 1.0 - clamp(-dug * 0.45, 0.0, 0.4); // the bottom of a hole is in shade
  return true;
}`;

// ---- view footprint: the camera frustum projected on the ground plane (convex polygon) ----
const _hullIn = [];
const FR_EDGES = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
function cross2(o, a, b) { return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]); }
function hull(pts) { // monotone chain
  pts.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const lo = [], up = [];
  for (const p of pts) { while (lo.length >= 2 && cross2(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (up.length >= 2 && cross2(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
  up.pop(); lo.pop(); return lo.concat(up);
}
// Sutherland–Hodgman clip of a convex polygon to an axis-aligned rectangle → its bounding box
function clipBox(poly, x0, z0, x1, z1, out) {
  let P = poly;
  const edge = (P, inside, cut) => { const R = []; for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length], ia = inside(a), ib = inside(b); if (ia) R.push(a); if (ia !== ib) R.push(cut(a, b)); } return R; };
  const lerpAt = (a, b, k, v) => { const t = (v - a[k]) / (b[k] - a[k]); return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; };
  P = edge(P, p => p[0] >= x0, (a, b) => lerpAt(a, b, 0, x0)); if (!P.length) return false;
  P = edge(P, p => p[0] <= x1, (a, b) => lerpAt(a, b, 0, x1)); if (!P.length) return false;
  P = edge(P, p => p[1] >= z0, (a, b) => lerpAt(a, b, 1, z0)); if (!P.length) return false;
  P = edge(P, p => p[1] <= z1, (a, b) => lerpAt(a, b, 1, z1)); if (!P.length) return false;
  let ax = 1e9, az = 1e9, bx = -1e9, bz = -1e9;
  for (const p of P) { ax = Math.min(ax, p[0]); bx = Math.max(bx, p[0]); az = Math.min(az, p[1]); bz = Math.max(bz, p[1]); }
  out[0] = ax; out[1] = az; out[2] = bx; out[3] = bz; return true;
}

export class PotatoCarpet {
  constructor(scene, ground, q, jar) {
    const N = q.carpet || 220, levels = 7, S0 = 0.1;
    this.N = N; this.q = q;
    this.near = heightTex(ground, 64, 513); this.far = heightTex(ground, 440, 881);
    this.levels = []; this.strips = [];
    // potatoes sit between the bottom of the deepest hole and the top of the highest mountain
    this.slab = [Math.min(this.near.userData.range[0], this.far.userData.range[0]) - 1.6 - 1.5, Math.max(this.near.userData.range[1], this.far.userData.range[1]) + 4];
    // Each ring is drawn as up to 4 strips around the hole the finer ring covers (level 0 and
    // the layer underneath: one full square). Every frame each strip is cropped to the part
    // the camera can actually see, so no vertex work is spent behind you or under finer rings.
    const strip = (L, U0, key, hq, detail, layers, under) => {
      const U = Object.assign({}, U0, { uRect: { value: new THREE.Vector3() }, uCnt: { value: 0 } });
      const geo = potatoGeo(detail); geo.instanceCount = 0;
      const mesh = new THREE.Mesh(geo, procMaterial(key, CARPET_GLSL, U, hq));
      mesh.frustumCulled = false; mesh.receiveShadow = true; mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.renderOrder = -1; mesh.visible = false;
      scene.add(mesh);
      const st = { L, U, mesh, layers, under }; this.strips.push(st); return st;
    };
    for (let l = 0; l < levels; l++) {
      const s = S0 * 2 ** l;
      const U = {
        uCam: { value: new THREE.Vector3() }, uS: { value: s }, uSP: { value: s / 2 }, uN: { value: N }, uLvl: { value: l }, uLayers: { value: 1 },
        uRmax: { value: 430 }, uD1: { value: Math.max(7, N * 0.07) },
        uHN: { value: this.near }, uHF: { value: this.far }, uHNI: { value: new THREE.Vector3(64, 513, 0) }, uHFI: { value: new THREE.Vector3(440, 881, 0) },
        uJarC: { value: new THREE.Vector4(jar.x, jar.z, jar.r, 0) },
        uDig: digMap.uniforms.uDig, uDigI: digMap.uniforms.uDigI, uL0: { value: 0 },
      };
      const L = { l, s, U, layers: 1, strips: [] };
      this.levels.push(L);
      if (l === 0) {
        // detailed potatoes (finer mesh, eyes and speckles) only in the 6.4 m around you; the
        // rest of the first ring uses the light mesh (a 10 cm potato is a few pixels there)
        L.strips.push(strip(L, U, 'carpet', true, 1, 1, false));
        for (let k = 0; k < 4; k++) L.strips.push(strip(L, U, 'carpet', false, 0, 1, false));
        // the layer underneath, staggered half a cell: fills every gap at your feet (light mesh, mostly hidden)
        L.strips.push(strip(L, Object.assign({}, U, { uL0: { value: 1 } }), 'carpet', false, 0, 1, true));
      } else for (let k = 0; k < 4; k++) L.strips.push(strip(L, U, 'carpet', false, l >= 2 ? -1 : 0, 1, false)); // 20 m+: half the vertex work
    }
    this.setQuality(q);
    // fine support floor over the diggable area: follows the holes (the coarse far floor is cut out there)
    const fg = new THREE.PlaneGeometry(2 * DIG.HALF, 2 * DIG.HALF, 200, 200); fg.rotateX(-Math.PI / 2);
    const fm = new THREE.MeshStandardMaterial({ color: new THREE.Color(0.42, 0.29, 0.13), roughness: 1 });
    const FU = { uHN: { value: this.near }, uHNI: { value: new THREE.Vector3(64, 513, 0) }, uDig: digMap.uniforms.uDig, uDigI: digMap.uniforms.uDigI };
    fm.onBeforeCompile = sh => {
      Object.assign(sh.uniforms, FU);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>
${DIG_GLSL}
uniform sampler2D uHN; uniform vec3 uHNI;
float fH(vec2 p){ vec2 uv = (p + uHNI.x) / (2.0 * uHNI.x); uv = (uv * (uHNI.y - 1.0) + 0.5) / uHNI.y; return texture(uHN, uv).r + wmpDig(p) - 0.03; }`)
        .replace('#include <beginnormal_vertex>', `vec2 fp = position.xz; float e = 0.25;
vec3 objectNormal = normalize(vec3(fH(fp - vec2(e, 0.0)) - fH(fp + vec2(e, 0.0)), 2.0 * e, fH(fp - vec2(0.0, e)) - fH(fp + vec2(0.0, e))));`)
        .replace('#include <begin_vertex>', 'vec3 transformed = vec3(position.x, fH(position.xz), position.z);');
    };
    fm.customProgramCacheKey = () => 'wmp-digfloor';
    this.floor = new THREE.Mesh(fg, fm); this.floor.receiveShadow = true; this.floor.frustumCulled = false; this.floor.renderOrder = -2; scene.add(this.floor);
    this.box = [0, 0, 0, 0];
  }
  // the ground footprint of the view: the camera frustum intersected with the height slab the
  // potatoes live in (bottom of the deepest hole → top of the highest mountain), projected on
  // XZ. Exact for a convex volume: its vertices are the frustum corners inside the slab plus
  // the frustum edges crossing the slab planes. Looking at your feet, this is a few metres.
  _footprint(camera) {
    camera.updateMatrixWorld();
    const far = Math.min(camera.far, 440), ty = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2), tx = ty * camera.aspect;
    const C = this._corners || (this._corners = Array.from({ length: 8 }, () => new THREE.Vector3()));
    let k = 0;
    for (const d of [camera.near, far]) for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) C[k++].set(sx * tx * d, sy * ty * d, -d).applyMatrix4(camera.matrixWorld);
    const y0 = this.slab[0], y1 = this.slab[1];
    _hullIn.length = 0;
    for (const c of C) if (c.y >= y0 && c.y <= y1) _hullIn.push([c.x, c.z]);
    for (const [a, b] of FR_EDGES) {
      const A = C[a], B = C[b];
      for (const y of [y0, y1]) if ((A.y - y) * (B.y - y) < 0) { const t = (y - A.y) / (B.y - A.y); _hullIn.push([A.x + (B.x - A.x) * t, A.z + (B.z - A.z) * t]); }
    }
    if (_hullIn.length < 3) return _hullIn.length ? null : []; // degenerate: draw everything / nothing
    return hull(_hullIn);
  }
  update(camPos, camera) {
    const poly = camera ? this._footprint(camera) : null, N = this.N, h = N / 2, box = this.box;
    for (const L of this.levels) {
      L.U.uCam.value.copy(camPos);
      const s = L.s, ccx = Math.floor(camPos.x / s), ccz = Math.floor(camPos.z / s);
      const x0 = ccx - h, x1 = ccx + h, z0 = ccz - h, z1 = ccz + h; // [x0, x1) cells
      let rects;
      if (L.l === 0) {
        const r = Math.min(h, 32), ix0 = ccx - r, ix1 = ccx + r, iz0 = ccz - r, iz1 = ccz + r;
        rects = [[ix0, iz0, ix1, iz1], [x0, z0, x1, iz0], [x0, iz1, x1, z1], [x0, iz0, ix0, iz1], [ix1, iz0, x1, iz1], [x0, z0, x1, z1]];
      }
      else { // hole covered by the finer ring (shrunk by a cell: the shader decides at the seam)
        const sp = s / 2, px = Math.floor(camPos.x / sp), pz = Math.floor(camPos.z / sp);
        const hx0 = Math.ceil((px - h) / 2) + 1, hx1 = Math.floor((px + h) / 2) - 1, hz0 = Math.ceil((pz - h) / 2) + 1, hz1 = Math.floor((pz + h) / 2) - 1;
        rects = [[x0, z0, x1, hz0], [x0, hz1, x1, z1], [x0, hz0, hx0, hz1], [hx1, hz0, x1, hz1]];
      }
      const m = s * 1.6 + 0.6; // potatoes sit up to a cell past their own cell (stagger, jitter, growth)
      L.strips.forEach((st, k) => {
        let [ax, az, bx, bz] = rects[k];
        if (poly && poly.length === 0) bx = ax; // nothing of the slab in view
        else if (poly && bx > ax && bz > az) {
          if (!clipBox(poly, ax * s - m, az * s - m, bx * s + m, bz * s + m, box)) { bx = ax; }
          else { ax = Math.max(ax, Math.floor((box[0] - m) / s)); bx = Math.min(bx, Math.ceil((box[2] + m) / s)); az = Math.max(az, Math.floor((box[1] - m) / s)); bz = Math.min(bz, Math.ceil((box[3] + m) / s)); }
        }
        const w = Math.max(0, bx - ax), d = Math.max(0, bz - az), cnt = w * d;
        st.U.uRect.value.set(ax, w, az); st.U.uCnt.value = cnt;
        st.mesh.geometry.instanceCount = cnt * st.layers; st.mesh.visible = cnt > 0;
      });
    }
  }
  get count() { return this.strips.reduce((s, st) => s + st.mesh.geometry.instanceCount, 0); }
  // live quality change: grid size and number of layers per ring (no buffers to rebuild)
  setQuality(q) {
    const N = q.carpet || 220; this.N = N; this.q = q;
    for (const L of this.levels) {
      L.U.uN.value = N; L.U.uD1.value = Math.max(7, N * 0.07);
      const layers = L.l === 0 ? 1 : L.l <= (q.carpet2 ?? 6) ? 2 : 1;
      for (const st of L.strips) { st.layers = st.under ? 1 : layers; st.U.uN.value = N; st.U.uD1.value = L.U.uD1.value; }
    }
  }
}

// ------------------------------------------------------------------------------------
// jar fill: potatoes against the glass (staggered rings) + sunflower-packed domed top
// ------------------------------------------------------------------------------------
const JAR_GLSL = /* glsl */`
uniform vec3 uJC; uniform float uJR, uJYb, uJTop, uJDome, uJPer, uJRowH, uJTopN; uniform vec3 uCamP; uniform vec2 uLod;
bool wmpPlace(out vec3 P, out float S, out vec4 R, out float AO){
  float id = float(gl_InstanceID);
  R = vec4(wmpH2(vec2(id, 1.3), 0.7), wmpH2(vec2(id, 2.9), 1.1), wmpH2(vec2(id, 4.1), 2.3), wmpH2(vec2(id, 7.7), 3.9));
  S = 0.82 + R.y * 0.4; AO = 1.0; P = vec3(0.0);
  float fill = uJTop - uJYb; if (fill < 0.03) return false;
  if (id < uJTopN) {
    // golden-angle disc on the (domed) top
    float t = (id + 0.5) / uJTopN, r = (uJR - 0.12) * sqrt(t), a = id * 2.39996323;
    float d2 = (r * r) / (uJR * uJR);
    P = vec3(uJC.x + cos(a) * r, uJTop + uJDome * max(0.0, 1.0 - d2) + 0.02 + (R.z - 0.5) * 0.03, uJC.z + sin(a) * r);
  } else {
    float k = id - uJTopN, row = floor(k / uJPer), i = mod(k, uJPer);
    float y = uJYb + (row + 0.5) * uJRowH + (R.z - 0.5) * 0.025;
    if (y > uJTop - 0.02) return false;
    float a = (i + 0.5 * mod(row, 2.0) + (R.w - 0.5) * 0.35) / uJPer * 6.2831853;
    vec2 dir = vec2(cos(a), sin(a));
    // only the half facing the camera is visible through the glass (the dark core hides the rest)
    vec2 tc = uCamP.xz - uJC.xz; if (dot(dir, tc) < -0.35 * uJR) return false;
    float rr = uJR - 0.07 - R.x * 0.03;
    P = vec3(uJC.x + dir.x * rr, y, uJC.z + dir.y * rr);
  }
  gPurple = 0.025;
  float dl = distance(P, uCamP); if (dl < uLod.x || dl >= uLod.y) return false; // near: detailed mesh, far: light mesh
  vec4 cp = projectionMatrix * viewMatrix * vec4(P, 1.0);
  float rad = 0.15, m = cp.w * 1.04 + rad * 3.0;
  if (cp.w < -rad || abs(cp.x) > m || abs(cp.y) > m) return false;
  return true;
}`;

export class JarFill {
  constructor(scene, J) {
    const per = Math.round(TAU * (J.R - 0.08) / 0.1), rowH = 0.082, rows = Math.ceil((J.rim - J.yb) / rowH) + 1;
    const topN = Math.round(Math.PI * (J.R - 0.1) ** 2 / 0.0095);
    this.per = per; this.rowH = rowH; this.rows = rows; this.topN = topN; this.J = J;
    this.U = {
      uJC: { value: new THREE.Vector3(J.x, 0, J.z) }, uJR: { value: J.R }, uJYb: { value: J.yb }, uJTop: { value: J.yb }, uJDome: { value: 0 },
      uJPer: { value: per }, uJRowH: { value: rowH }, uJTopN: { value: topN }, uCamP: { value: new THREE.Vector3() },
    };
    // two LODs sharing the placement: detailed potatoes within 14 m of the camera, light ones beyond
    this.meshes = [[1, 0, 14, true], [0, 14, 1e9, false]].map(([det, a, b, hq]) => {
      const U = Object.assign({}, this.U, { uLod: { value: new THREE.Vector2(a, b) } });
      const geo = potatoGeo(det); geo.instanceCount = 0;
      const mesh = new THREE.Mesh(geo, procMaterial('jar' + det, JAR_GLSL, U, hq));
      mesh.frustumCulled = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; scene.add(mesh);
      return mesh;
    });
    this.mesh = this.meshes[0]; this.geo = this.meshes[0].geometry;
  }
  set(top, dome) {
    this.U.uJTop.value = top; this.U.uJDome.value = dome;
    const h = top - this.J.yb;
    const n = h < 0.03 ? 0 : this.topN + Math.min(this.rows, Math.ceil(h / this.rowH) + 1) * this.per;
    for (const m of this.meshes) { m.geometry.instanceCount = n; m.visible = n > 0; }
  }
  update(camPos) { this.U.uCamP.value.copy(camPos); }
}
