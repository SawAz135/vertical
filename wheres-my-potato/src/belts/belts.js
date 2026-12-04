import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { BIN } from '../world/machine.js';
import { ground } from '../world/field.js';
import { ST, indexedIco } from '../world/dynpotatoes.js';
import { VARIETIES } from '../world/potatoes.js';
import { input } from '../core/input.js';
import { audio } from '../audio/audio.js';
import { clamp, smooth, rng, vnoise3, TAU, isTouch } from '../core/util.js';
import { canvasTex, textCanvas } from '../gfx/textures.js';
import { makeStation, INFO } from './stations.js';
import { Tuto } from './tuto.js';

// =====================================================================================
// LES TAPIS ROULANTS — the player buys metres of conveyor, lays them out anywhere in the
// desert with the 🔧 tool (click: start · walk/look: it stretches · click: drop), raises
// them on stacked levels, and bolts MACHINES onto them. Everything happens on the belts:
//   🥔 potato → 🧽 Laveuse (×1,3) → 🔪 Coupe-frites (raw white fries, they can NOT fall off:
//   they wait at the end of the belt) → ♨️ Grand four + friteuses (golden ×5) → 🧂 Salière
//   (×1,5) → 🍟 Emballeuse à cornets (×2) → 🥫 Canon à sauce (×1,5) → the bin → the jar.
// A belt is a semi-rigid sprung ribbon: it drapes over the dunes (hills lift it, holes make it
// sag a little, every sample is a damped spring so it settles with a bounce), unrolls from a
// drum when laid, rolls back up when removed. Its end snaps exactly over the bin (or over
// another belt) so what falls off lands inside. Items, legs and rollers are all instanced.
// =====================================================================================
export const BW = 0.72, LV = [0.5, 1.45, 2.5, 3.6], SPEED = 1.5, GAP = 0.34, STEP = 0.25;
export const FORM = { POT: 0, RAW: 1, COOK: 2, CONE: 3 };
const ORDER = ['belt', 'hopper', 'washer', 'cutter', 'oven', 'fryer', 'salt', 'packer', 'sauce'];
const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _u = new THREE.Vector3(), _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _m = new THREE.Matrix4(), _s = new THREE.Vector3(), _c = new THREE.Color(), _e = new THREE.Euler();
const Y = new THREE.Vector3(0, 1, 0);
const fmt = n => Math.floor(n).toLocaleString('fr-FR');
const f1 = n => (Math.round(n * 10) / 10).toLocaleString('fr-FR');

export function itemValue(it) {
  return VARIETIES[it.vi].price * (it.w ? 1.3 : 1) * (it.form >= FORM.COOK ? 5 : 1) * (it.sa ? 1.5 : 1) * (it.form === FORM.CONE ? 2 : 1) * (it.sc >= 1 ? 1.5 : 1);
}
export function newItem(vi) { return { s: 0, form: FORM.POT, w: 0, sa: 0, sc: 0, vi, lat: (Math.random() - 0.5) * 0.3, rot: Math.random() * TAU, rx: Math.random() * TAU, hop: 0, hv: 0, pop: 0, pv: 0 }; }

// ------------------------------------------------------------------------------------
// instanced renderer for everything that rides the belts (potatoes, fries, cones, sauce)
// ------------------------------------------------------------------------------------
function friesGeo(n, seed, len = 0.15) {
  const r = rng(seed), parts = [];
  for (let k = 0; k < n; k++) {
    const b = new THREE.BoxGeometry(len * (0.8 + r() * 0.35), 0.024, 0.024);
    b.rotateY((r() - 0.5) * 0.5); b.rotateZ((r() - 0.5) * 0.25);
    b.translate((r() - 0.5) * 0.05, 0.014 + (k % 3) * 0.02 + r() * 0.008, ((k % 3) - 1) * 0.028 + (r() - 0.5) * 0.01);
    parts.push(b);
  }
  return mergeGeometries(parts);
}
function vcol(geo, fn) { const p = geo.attributes.position, c = new Float32Array(p.count * 3); for (let i = 0; i < p.count; i++) { const col = fn(p.getX(i), p.getY(i), p.getZ(i)); c.set(col, i * 3); } geo.setAttribute('color', new THREE.BufferAttribute(c, 3)); return geo; }
function coneGeo() {
  const body = new THREE.CylinderGeometry(0.085, 0.014, 0.2, 20, 1, true); body.translate(0, 0.1, 0);
  vcol(body, (x, y, z) => { const a = Math.atan2(z, x); return Math.floor((a + Math.PI) / TAU * 10) % 2 ? [0.86, 0.12, 0.08] : [0.97, 0.94, 0.88]; });
  const rim = new THREE.TorusGeometry(0.085, 0.008, 6, 20); rim.rotateX(Math.PI / 2); rim.translate(0, 0.2, 0); vcol(rim, () => [0.97, 0.94, 0.88]);
  const tips = []; const r = rng(77);
  for (let k = 0; k < 9; k++) { const b = new THREE.BoxGeometry(0.022, 0.13 + r() * 0.04, 0.022); b.rotateZ((r() - 0.5) * 0.5); b.rotateX((r() - 0.5) * 0.5); const a = k / 9 * TAU; b.translate(Math.cos(a) * 0.04 * (k % 2 ? 1 : 0.4), 0.22, Math.sin(a) * 0.04 * (k % 2 ? 1 : 0.4)); vcol(b, () => [0.92, 0.62, 0.2]); tips.push(b.toNonIndexed()); }
  const parts = [body.toNonIndexed(), rim.toNonIndexed(), ...tips];
  for (const g of parts) g.deleteAttribute('uv');
  return mergeGeometries(parts);
}
class ItemRender {
  constructor(scene) {
    const pot = indexedIco(1), p = pot.attributes.position;
    for (let i = 0; i < p.count; i++) { _v.fromBufferAttribute(p, i); const n = 1 + vnoise3(_v.x * 2.2, _v.y * 2.2, _v.z * 2.2) * 0.18; p.setXYZ(i, _v.x * 1.25 * n, _v.y * 0.92 * n, _v.z * n); }
    pot.computeVertexNormals(); pot.scale(0.085, 0.085, 0.085);
    const mk = (geo, mat, cap) => { const m = new THREE.InstancedMesh(geo, mat, cap); m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.frustumCulled = false; m.castShadow = true; m.count = 0; m.setColorAt(0, _c.set(0xffffff)); scene.add(m); return { m, n: 0, cap }; };
    this.k = {
      pot: mk(pot, new THREE.MeshStandardMaterial({ roughness: 0.7 }), 700),
      fries: mk(friesGeo(9, 5), new THREE.MeshStandardMaterial({ roughness: 0.55 }), 700),
      stick: mk(new THREE.BoxGeometry(0.15, 0.024, 0.024), new THREE.MeshStandardMaterial({ roughness: 0.55 }), 400),
      cone: mk(coneGeo(), new THREE.MeshStandardMaterial({ roughness: 0.6, vertexColors: true, side: THREE.DoubleSide }), 300),
      blob: mk(new THREE.SphereGeometry(0.032, 12, 8), new THREE.MeshStandardMaterial({ roughness: 0.25 }), 700),
    };
  }
  begin() { for (const k in this.k) this.k[k].n = 0; }
  put(kind, pos, quat, scale, color) {
    const K = this.k[kind]; if (K.n >= K.cap) return;
    _s.setScalar(scale); K.m.setMatrixAt(K.n, _m.compose(pos, quat, _s)); K.m.setColorAt(K.n, typeof color === 'number' ? _c.set(color) : color); K.n++;
  }
  end() { for (const k in this.k) { const K = this.k[k]; K.m.count = K.n; if (K.n) { K.m.instanceMatrix.needsUpdate = true; K.m.instanceColor.needsUpdate = true; } } }
}
// colour of an item (sRGB-correct)
const COL = { raw: new THREE.Color(0xf4e9c8), cook: new THREE.Color(0xe0a234), salt: new THREE.Color(0xeec46c), white: new THREE.Color(0xffffff) };
export function itemColor(it, out = _c) {
  if (it.form === FORM.POT) { const c = VARIETIES[it.vi].col, k = it.w ? 1.14 : 0.92; return out.setRGB(Math.min(1, c[0] * k), Math.min(1, c[1] * k), Math.min(1, c[2] * k), THREE.SRGBColorSpace); }
  if (it.form === FORM.RAW) return out.copy(COL.raw);
  if (it.form === FORM.COOK) return out.copy(it.sa ? COL.salt : COL.cook);
  return out.copy(COL.white);
}
// draw an item at a world position with a base orientation
export function drawItem(R, it, pos, q, scale = 1) {
  if (it.form === FORM.POT) { _e.set(it.rx, it.rot, it.rx * 0.6); _q2.setFromEuler(_e); R.put('pot', pos, _q2.premultiply(q), scale, itemColor(it)); return; }
  _q2.setFromAxisAngle(Y, it.rot * 0.15).premultiply(q);
  if (it.form === FORM.CONE) {
    R.put('cone', pos, _q2, scale, COL.white);
    if (it.sc > 0) {
      for (const [dx, col, k] of [[-0.022, 0xc8241a, 0], [0.024, 0xf2d24a, 0.5]]) {
        const a = clamp(it.sc * 2 - k * 2, 0, 1); if (a <= 0) continue;
        _p.set(dx, 0.255, 0.005).multiplyScalar(scale).applyQuaternion(_q2).add(pos); R.put('blob', _p, _q2, scale * (0.4 + 0.8 * a) * 1.15, col);
      }
    }
    return;
  }
  R.put('fries', pos, _q2, scale, itemColor(it));
}
const restH = it => (it.form === FORM.POT ? 0.075 : it.form === FORM.CONE ? 0.012 : 0.004);

// ------------------------------------------------------------------------------------
// one conveyor belt
// ------------------------------------------------------------------------------------
const STRIPS = [ // [s0,u0, s1,u1, ns,nu]  cross-section (side, up) faces of the frame
  [-0.45, 0.06, -0.45, -0.2, -1, 0], [-0.45, -0.2, -0.36, -0.2, 0, -1], [-0.36, -0.2, -0.36, 0.06, 1, 0], [-0.36, 0.06, -0.45, 0.06, 0, 1],
  [0.45, -0.2, 0.45, 0.06, 1, 0], [0.36, -0.2, 0.45, -0.2, 0, -1], [0.36, 0.06, 0.36, -0.2, -1, 0], [0.45, 0.06, 0.36, 0.06, 0, 1],
  [-0.36, -0.13, 0.36, -0.13, 0, -1],
];
class Belt {
  constructor(sys, a, b, snap, ghost = false) {
    this.sys = sys; this.ghost = ghost; this.items = []; this.stations = []; this.reveal = ghost ? 1 : 0; this.dying = false; this.retT = Math.random() * 0.7;
    this.y = new Float32Array(0); this.vy = new Float32Array(0); this.ty = new Float32Array(0); this.n = 0;
    this.set(a, b, snap, true);
  }
  set(a, b, snap, first = false) {
    const oldY = this.y, oldN = this.n;
    this.a = { ...a }; this.b = { ...b }; this.snap = snap || null;
    const dx = b.x - a.x, dz = b.z - a.z; this.len = Math.max(0.6, Math.hypot(dx, dz));
    this.dir = new THREE.Vector3(dx / this.len, 0, dz / this.len); this.side = new THREE.Vector3(-this.dir.z, 0, this.dir.x);
    this.yaw = Math.atan2(-this.dir.z, this.dir.x);
    const n = this.n = Math.max(2, Math.ceil(this.len / STEP)); this.step = this.len / n;
    this.y = new Float32Array(n + 1); this.vy = new Float32Array(n + 1); this.ty = new Float32Array(n + 1);
    this.target();
    for (let k = 0; k <= n; k++) this.y[k] = oldN && !first ? oldY[Math.min(oldN, Math.round(k / n * oldN))] : this.ty[k];
    this._geo(); this.moving = 1;
    this.box = { x0: Math.min(a.x, b.x) - 0.6, x1: Math.max(a.x, b.x) + 0.6, z0: Math.min(a.z, b.z) - 0.6, z1: Math.max(a.z, b.z) + 0.6 };
  }
  // where the belt wants to be: draped over the (smoothed) terrain, at its level, snapped ends
  target() {
    const n = this.n, base = new Float32Array(n + 1), sm = new Float32Array(n + 1);
    for (let k = 0; k <= n; k++) { const s = k * this.step; base[k] = ground(this.a.x + this.dir.x * s, this.a.z + this.dir.z * s); }
    // semi-rigid: average the terrain over ~1.2 m (twice) → bridges small holes, sags into big ones
    let src = base;
    for (let pass = 0; pass < 2; pass++) { const R = Math.round(0.6 / this.step); for (let k = 0; k <= n; k++) { let t = 0, c = 0; for (let j = -R; j <= R; j++) { const q = clamp(k + j, 0, n); t += src[q]; c++; } sm[k] = t / c; } src = sm.slice(); }
    for (let k = 0; k <= n; k++) {
      const u = k / n, off = LV[this.a.lv] + (LV[this.b.lv] - LV[this.a.lv]) * smooth(u);
      let y = src[k] + off;
      if (this.snap) { const dEnd = (n - k) * this.step, w = smooth(clamp(1 - dEnd / 2.2, 0, 1)); y = y + (this.snap.y - y) * w; }
      this.ty[k] = Math.max(y, base[k] + 0.26);
    }
  }
  yAt(s) { const f = clamp(s / this.step, 0, this.n), k = Math.min(this.n - 1, Math.floor(f)), t = f - k; return this.y[k] + (this.y[k + 1] - this.y[k]) * t; }
  slope(s) { return (this.yAt(s + 0.2) - this.yAt(s - 0.2)) / 0.4; }
  point(s, lat, h, out) { return out.set(this.a.x + this.dir.x * s + this.side.x * lat, this.yAt(s) + h, this.a.z + this.dir.z * s + this.side.z * lat); }
  // orientation frame at s: x = along (with slope), y = up, z = side
  frame(s, out) {
    const sl = this.slope(s); _v.set(this.dir.x, sl, this.dir.z).normalize(); _u.crossVectors(this.side, _v).normalize();
    _m.makeBasis(_v, _u, this.side); return out.setFromRotationMatrix(_m);
  }
  spaceAt(s, ignore) { for (const it of this.items) if (it !== ignore && Math.abs(it.s - s) < GAP * 0.92) return false; return true; }
  insert(it) { let i = this.items.length; while (i > 0 && this.items[i - 1].s > it.s) i--; this.items.splice(i, 0, it); }
  stationAt(s) { return this.stations.find(st => Math.abs(st.s - s) < st.L / 2 + 0.05); }

  _geo() {
    const n = this.n, nv = (n + 1) * 2;
    if (this.mesh) { this.mesh.geometry.dispose(); this.beltMesh.geometry.dispose(); }
    const fg = new THREE.BufferGeometry(), fpos = new Float32Array(STRIPS.length * nv * 3), fnor = new Float32Array(STRIPS.length * nv * 3), fuv = new Float32Array(STRIPS.length * nv * 2), fi = [];
    for (let st = 0; st < STRIPS.length; st++) { const o = st * nv; for (let k = 0; k < n; k++) { const a = o + k * 2; fi.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); } for (let k = 0; k <= n; k++) { fuv[(o + k * 2) * 2] = 0; fuv[(o + k * 2) * 2 + 1] = k * this.step; fuv[(o + k * 2 + 1) * 2] = 0.3; fuv[(o + k * 2 + 1) * 2 + 1] = k * this.step; } }
    fg.setAttribute('position', new THREE.BufferAttribute(fpos, 3)); fg.setAttribute('normal', new THREE.BufferAttribute(fnor, 3)); fg.setAttribute('uv', new THREE.BufferAttribute(fuv, 2)); fg.setIndex(fi);
    const bg = new THREE.BufferGeometry(), bpos = new Float32Array(nv * 3), bnor = new Float32Array(nv * 3), buv = new Float32Array(nv * 2), bi = [];
    for (let k = 0; k < n; k++) { const a = k * 2; bi.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    for (let k = 0; k <= n; k++) { buv[k * 4] = 0; buv[k * 4 + 1] = k * this.step / 0.6; buv[k * 4 + 2] = 1; buv[k * 4 + 3] = k * this.step / 0.6; }
    bg.setAttribute('position', new THREE.BufferAttribute(bpos, 3)); bg.setAttribute('normal', new THREE.BufferAttribute(bnor, 3)); bg.setAttribute('uv', new THREE.BufferAttribute(buv, 2)); bg.setIndex(bi);
    if (!this.mesh) {
      const S = this.sys;
      this.mesh = new THREE.Mesh(fg, this.ghost ? S.ghostMat : S.frameMat); this.beltMesh = new THREE.Mesh(bg, this.ghost ? S.ghostMat : S.beltMat);
      for (const m of [this.mesh, this.beltMesh]) { m.frustumCulled = false; m.castShadow = !this.ghost; m.receiveShadow = !this.ghost; S.scene.add(m); }
    } else { this.mesh.geometry = fg; this.beltMesh.geometry = bg; }
  }
  // write the ribbon vertices from the sprung profile (and the unrolling head)
  _write() {
    const n = this.n, head = this.reveal * this.len, fp = this.mesh.geometry.attributes.position.array, fn = this.mesh.geometry.attributes.normal.array, bp = this.beltMesh.geometry.attributes.position.array, bn = this.beltMesh.geometry.attributes.normal.array;
    const nv = (n + 1) * 2, S = this.side;
    for (let k = 0; k <= n; k++) {
      const s = Math.min(k * this.step, head);
      const y = s < k * this.step ? this.yAt(head) + 0.25 : this.y[k];
      const px = this.a.x + this.dir.x * s, pz = this.a.z + this.dir.z * s;
      const y0 = k > 0 ? this.y[k - 1] : this.y[k], y1 = k < n ? this.y[k + 1] : this.y[k];
      _v.set(this.dir.x * this.step * 2, y1 - y0, this.dir.z * this.step * 2).normalize(); _u.crossVectors(S, _v).normalize(); // T, U
      for (let st = 0; st < STRIPS.length; st++) {
        const [s0, u0, s1, u1, ns, nu] = STRIPS[st], o = (st * nv + k * 2) * 3;
        fp[o] = px + S.x * s0 + _u.x * u0; fp[o + 1] = y + _u.y * u0; fp[o + 2] = pz + S.z * s0 + _u.z * u0;
        fp[o + 3] = px + S.x * s1 + _u.x * u1; fp[o + 4] = y + _u.y * u1; fp[o + 5] = pz + S.z * s1 + _u.z * u1;
        const nx = S.x * ns + _u.x * nu, ny = _u.y * nu, nz = S.z * ns + _u.z * nu;
        fn[o] = fn[o + 3] = nx; fn[o + 1] = fn[o + 4] = ny; fn[o + 2] = fn[o + 5] = nz;
      }
      const o = k * 6;
      bp[o] = px - S.x * 0.37 + _u.x * 0.005; bp[o + 1] = y + _u.y * 0.005; bp[o + 2] = pz - S.z * 0.37 + _u.z * 0.005;
      bp[o + 3] = px + S.x * 0.37 + _u.x * 0.005; bp[o + 4] = y + _u.y * 0.005; bp[o + 5] = pz + S.z * 0.37 + _u.z * 0.005;
      bn[o] = bn[o + 3] = _u.x; bn[o + 1] = bn[o + 4] = _u.y; bn[o + 2] = bn[o + 5] = _u.z;
    }
    for (const m of [this.mesh, this.beltMesh]) { m.geometry.attributes.position.needsUpdate = true; m.geometry.attributes.normal.needsUpdate = true; m.geometry.computeBoundingSphere(); }
  }
  // damped springs: each sample is pulled to its target and to its neighbours (belt stiffness)
  physics(dt) {
    const n = this.n, head = this.reveal * this.len; let mv = 0;
    this.retT -= dt; if (this.retT <= 0 && !this.ghost) { this.retT = 0.7; this.target(); }
    const sub = dt > 1 / 45 ? 2 : 1, h = dt / sub;
    for (let it = 0; it < sub; it++) for (let k = 0; k <= n; k++) {
      if (k * this.step > head + 0.01) continue;
      const yl = this.y[Math.max(0, k - 1)], yr = this.y[Math.min(n, k + 1)];
      const a = (this.ty[k] - this.y[k]) * 55 + ((yl + yr) * 0.5 - this.y[k]) * 140 - this.vy[k] * 7.5;
      this.vy[k] += a * h; this.y[k] += this.vy[k] * h;
      mv = Math.max(mv, Math.abs(this.vy[k]), Math.abs(this.ty[k] - this.y[k]) * 4);
    }
    this.moving = mv;
  }
  kick(s, v, rad = 1.2) { for (let k = 0; k <= this.n; k++) { const d = Math.abs(k * this.step - s); if (d < rad) this.vy[k] += v * (1 - d / rad); } this.moving = 1; }
  dispose() { const S = this.sys.scene; for (const m of [this.mesh, this.beltMesh]) { S.remove(m); m.geometry.dispose(); } }
}

// ------------------------------------------------------------------------------------
// the whole system
// ------------------------------------------------------------------------------------
export class BeltSystem {
  constructor(g) {
    this.g = g; this.scene = g.scene; this.belts = []; this.fallers = []; this.litter = []; this.t = 0;
    this.R = new ItemRender(this.scene);
    // belt rubber: dark with raised chevrons, scrolled by the texture offset
    const tex = canvasTex(textCanvas(128, 256, (x, w, h) => {
      x.fillStyle = '#2a2624'; x.fillRect(0, 0, w, h);
      for (let k = 0; k < 900; k++) { x.fillStyle = `rgba(${Math.random() < 0.5 ? '255,255,255' : '0,0,0'},${Math.random() * 0.06})`; x.fillRect(Math.random() * w, Math.random() * h, 2, 2); }
      x.strokeStyle = '#4a4440'; x.lineWidth = 14; x.lineCap = 'round';
      for (const y0 of [64, 192]) { x.beginPath(); x.moveTo(14, y0 + 30); x.lineTo(w / 2, y0 - 22); x.lineTo(w - 14, y0 + 30); x.stroke(); }
      x.strokeStyle = 'rgba(255,255,255,0.08)'; x.lineWidth = 3; for (const y0 of [64, 192]) { x.beginPath(); x.moveTo(14, y0 + 24); x.lineTo(w / 2, y0 - 28); x.lineTo(w - 14, y0 + 24); x.stroke(); }
    }));
    this.beltTex = tex;
    this.beltMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85, metalness: 0 });
    this.frameMat = new THREE.MeshStandardMaterial({ color: 0xc9471f, roughness: 0.42, metalness: 0.35 });
    this.ghostMat = new THREE.MeshBasicMaterial({ color: 0x7cff8a, transparent: true, opacity: 0.38, depthWrite: false, side: THREE.DoubleSide });
    this.ghostBad = new THREE.MeshBasicMaterial({ color: 0xff6a4a, transparent: true, opacity: 0.38, depthWrite: false, side: THREE.DoubleSide });
    // instanced hardware: legs, feet, braces, rollers, drive motors
    const metal = g.M.metal, dark = new THREE.MeshStandardMaterial({ color: 0x3a3632, roughness: 0.5, metalness: 0.6 }), chrome = g.M.chrome;
    const inst = (geo, mat, cap) => { const m = new THREE.InstancedMesh(geo, mat, cap); m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false; m.count = 0; this.scene.add(m); return m; };
    this.hw = {
      leg: inst(new THREE.CylinderGeometry(0.035, 0.04, 1, 8).translate(0, 0.5, 0), metal, 900),
      foot: inst(new THREE.BoxGeometry(0.2, 0.04, 0.2), dark, 900),
      brace: inst(new THREE.BoxGeometry(0.05, 0.05, 1), metal, 450),
      roller: inst(new THREE.CylinderGeometry(0.1, 0.1, 0.8, 16), chrome, 200),
      motor: inst(new THREE.BoxGeometry(0.34, 0.3, 0.28), new THREE.MeshStandardMaterial({ color: 0x2d5a8a, roughness: 0.45, metalness: 0.4 }), 100),
      fan: inst(new THREE.CylinderGeometry(0.13, 0.13, 0.12, 14), dark, 100),
      // drop chute at an end snapped onto another belt: a hood (front plate + two cheeks) guiding things straight down
      chute: inst(mergeGeometries([
        new THREE.BoxGeometry(0.04, 0.62, 0.86).translate(0.3, -0.2, 0),
        new THREE.BoxGeometry(0.34, 0.62, 0.04).translate(0.13, -0.2, 0.41),
        new THREE.BoxGeometry(0.34, 0.62, 0.04).translate(0.13, -0.2, -0.41),
        new THREE.BoxGeometry(0.4, 0.05, 0.9).translate(0.12, 0.12, 0),
      ]), this.frameMat, 60),
    };
    // placement markers: a bobbing orange pin, the green "snap" outline over the bin
    this.pin = new THREE.Group();
    { const cone = new THREE.Mesh(new THREE.ConeGeometry(0.13, 0.34, 16), new THREE.MeshStandardMaterial({ color: 0xff8a2a, roughness: 0.4, emissive: 0x501800 })); cone.rotation.x = Math.PI; cone.position.y = 0.35; this.pin.add(cone);
      const disc = new THREE.Mesh(new THREE.CircleGeometry(0.28, 24), new THREE.MeshBasicMaterial({ color: 0xff9a3a, transparent: true, opacity: 0.35, depthWrite: false })); disc.rotation.x = -Math.PI / 2; disc.position.y = 0.03; this.pin.add(disc); }
    this.pin.visible = false; this.scene.add(this.pin);
    { const o = new THREE.Mesh(new THREE.TorusGeometry(1, 0.035, 6, 4), new THREE.MeshBasicMaterial({ color: 0x7cff8a })); o.rotation.x = Math.PI / 2; o.rotation.z = Math.PI / 4; o.scale.set(BIN.w * 0.72, BIN.d * 0.72, 1); o.position.set(BIN.x, BIN.h + 0.06, BIN.z); o.visible = false; this.binMark = o; this.scene.add(o); }
    this.build = { sel: 'belt', lv: 0, drag: null, ghostSt: null, ghostType: null };
    this.payAcc = { v: 0, n: 0, t: 0, p: new THREE.Vector3() };
    this.tuto = new Tuto(g, this);
    this._hud();
  }
  get fac() { const s = this.g.stats; return s.fac || (s.fac = { cap: 0, wash: 0, raw: 0, cook: 0, salt: 0, cone: 0, sauce: 0, bin: 0, rawBlock: 0, placed: 0, laid: 0 }); }

  // ---------------- inventory ----------------
  totalMeters() { return this.g.level('tapis') ? this.g.val('tapis', 'm') : 0; }
  usedMeters(except) { let t = 0; for (const b of this.belts) if (b !== except && !b.dying) t += b.len; return t; }
  freeMeters(except) { return Math.max(0, this.totalMeters() - this.usedMeters(except)); }
  placed(type) { let n = 0; for (const b of this.belts) for (const st of b.stations) { if (st.type === type) n++; if (type === 'fryer' && st.type === 'oven') n += st.fryers; } return n; }
  owned(type) { return type === 'belt' ? this.totalMeters() : type === 'hopper' ? (this.g.level('hopper') ? this.g.val('hopper', 'n') : 0) : this.g.level(type); }
  avail(type) { return type === 'belt' ? this.freeMeters() : this.owned(type) - this.placed(type); }
  unlocked() { return this.g.level('tapis') > 0; }

  // ---------------- belts ----------------
  addBelt(a, b, snap, animate = true) {
    const bt = new Belt(this, a, b, snap); this.belts.push(bt);
    if (!animate) { bt.reveal = 1; bt._write(); }
    else { for (let k = 0; k <= bt.n; k++) { bt.y[k] = bt.ty[k] + 0.9; bt.vy[k] = 0; } audio.clack(new THREE.Vector3(a.x, LV[a.lv], a.z)); }
    return bt;
  }
  removeBelt(bt) {
    if (bt.dying) return;
    bt.dying = true;
    for (const st of [...bt.stations]) this.removeStation(st, true);
    for (const it of bt.items) this._fall(it, bt, it.s, 0.6);
    bt.items.length = 0;
    audio.creak(this._pt(bt, bt.len / 2)); this.g.fx.dust(bt.a.x, bt.yAt(0), bt.a.z, 4);
    this._saveSoon();
  }
  _pt(bt, s) { return bt.point(s, 0, 0, new THREE.Vector3()); }

  // ---------------- stations ----------------
  addStation(bt, type, s, animate = true, fryers = 0) {
    const st = makeStation(this, type, bt, s); st.fryers = fryers || 0; st.syncFryers?.();
    bt.stations.push(st); bt.stations.sort((a, b) => a.s - b.s);
    if (!animate) st.drop = 0;
    this._colliders(); return st;
  }
  removeStation(st, silent) {
    const bt = st.belt; bt.stations.splice(bt.stations.indexOf(st), 1);
    for (const sl of st.slots) { sl.it.s = Math.min(bt.len - 0.01, st.x); bt.insert(sl.it); }
    st.dispose(); this._colliders();
    if (!silent) { audio.servo(this._pt(bt, st.s)); this.g.fx.dust(...this._pt(bt, st.s).toArray(), 6); this._saveSoon(); }
  }
  fits(bt, type, s) {
    const L = INFO[type].L;
    if (s < L / 2 + 0.2 || s > bt.len - L / 2 - 0.2) return false;
    for (const o of bt.stations) if (Math.abs(o.s - s) < (o.L + L) / 2 + 0.12) return false;
    return true;
  }
  _colliders() {
    const g = this.g, extra = [];
    for (const b of this.belts) for (const st of b.stations) for (let x = -st.L / 2 + 0.4; x <= st.L / 2 - 0.39; x += 0.7) { const s = st.s + x; extra.push({ x: b.a.x + b.dir.x * s, z: b.a.z + b.dir.z * s, r: 0.5, _belt: 1 }); }
    g.colliders = g.colliders.filter(c => !c._belt).concat(extra);
  }

  // ---------------- update ----------------
  update(dt) {
    const g = this.g; this.t += dt;
    this.beltTex.offset.y -= dt * SPEED / 0.6;
    this._capture();
    for (const bt of [...this.belts]) {
      if (bt.dying) { bt.reveal -= dt * 9 / bt.len; if (bt.reveal <= 0) { bt.dispose(); this.belts.splice(this.belts.indexOf(bt), 1); continue; } bt._write(); continue; }
      if (bt.reveal < 1) {
        const h0 = bt.reveal * bt.len; bt.reveal = Math.min(1, bt.reveal + dt * 9 / bt.len); const h1 = bt.reveal * bt.len;
        if (Math.floor(h1 / 1.2) !== Math.floor(h0 / 1.2)) { const p = this._pt(bt, h1); audio.thud('metal', p, 2.5); g.fx.dust(p.x, ground(p.x, p.z), p.z, 2); }
        if (bt.reveal >= 1) { audio.clack(this._pt(bt, bt.len)); if (bt.snap?.k === 'bin') { g.fx.sparkle(BIN.x, BIN.h + 0.3, BIN.z, 10, [0.5, 1, 0.55], 1.2); } }
      }
      bt.physics(dt);
      if (bt.moving > 0.002 || bt.reveal < 1) bt._write();
      for (const st of bt.stations) st.update(dt);
      for (const st of bt.stations) st.tryOutput();
      this._move(bt, dt);
    }
    this._fallers(dt);
    this._hardware();
    this._render(dt);
    this._pay(dt);
    if (this.build.drag?.ghost) { const gb = this.build.drag.ghost; gb.physics(dt); gb._write(); }
    this.tuto.update(dt);
    this._hudTick(dt);
  }
  // items advance, queue up, enter machines, fall off the end
  _move(bt, dt) {
    if (bt.reveal < 1) return;
    const items = bt.items;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      const canExit = it.form !== FORM.RAW;
      let lim = i === items.length - 1 ? (canExit ? Infinity : bt.len - 0.2) : items[i + 1].s - GAP;
      let taken = false;
      for (const st of bt.stations) {
        if (it.s > st.e + 0.02 || !st.accepts(it)) continue;
        if (st.canTake() && it.s >= st.e - 0.03) { items.splice(i, 1); st.take(it); taken = true; break; }
        lim = Math.min(lim, st.e); break;
      }
      if (taken) continue;
      const ns = Math.min(it.s + SPEED * dt, lim); if (ns > it.s) it.s = ns;
      // raw fries reaching the end: they're stuck (they can't go in the bin uncooked)
      if (!canExit && it.s >= bt.len - 0.25) { if (!this.fac.rawBlock) { this.fac.rawBlock = 1; this.g.say('Oh là ! Les frites CRUES restent coincées au bout du tapis : on ne vend pas des frites crues ! Il faut le GRAND FOUR et des friteuses pour les cuire.', 'shrug', true); } }
      if (it.s >= bt.len) { items.splice(i, 1); this._fall(it, bt, bt.len, 0); }
    }
  }
  _fall(it, bt, s, side) {
    const p = bt.point(s, it.lat + side * (Math.random() - 0.5), restH(it), new THREE.Vector3());
    // an end snapped onto another belt has a little drop chute: things fall almost straight down onto it
    const ch = bt.snap?.k === 'belt' && s >= bt.len - 0.01 ? 0.1 : 1;
    const v = new THREE.Vector3(bt.dir.x * SPEED * ch, ch < 1 ? 0 : 0.35 + bt.slope(s) * SPEED, bt.dir.z * SPEED * ch);
    if (side) v.addScaledVector(bt.side, (Math.random() - 0.5) * 2);
    this.fallers.push({ it, p, v, from: bt, t: 0, spin: (Math.random() - 0.5) * 8, q: new THREE.Quaternion().setFromAxisAngle(Y, bt.yaw) });
  }
  _fallers(dt) {
    const g = this.g;
    for (let i = this.fallers.length - 1; i >= 0; i--) {
      const f = this.fallers[i]; f.t += dt;
      f.v.y -= 13 * (g.gravMul ?? 1) * dt; f.p.addScaledVector(f.v, dt);
      _q.setFromAxisAngle(_w.set(-f.v.z, 0, f.v.x).normalize(), f.spin * dt); if (f.t > 0.05) f.q.premultiply(_q);
      // into the bin → paid
      if (Math.abs(f.p.x - BIN.x) < BIN.w / 2 - 0.04 && Math.abs(f.p.z - BIN.z) < BIN.d / 2 - 0.04 && f.p.y < BIN.h - 0.05) { this.fallers.splice(i, 1); this._deliver(f.it, f.p); continue; }
      // onto another belt
      if (f.v.y < 0 && f.t > 0.04) {
        let landed = false;
        for (const bt of this.belts) {
          if (bt.dying || bt.reveal < 1 || (bt === f.from && f.t < 0.25)) continue;
          if (f.p.x < bt.box.x0 || f.p.x > bt.box.x1 || f.p.z < bt.box.z0 || f.p.z > bt.box.z1) continue;
          _v.set(f.p.x - bt.a.x, 0, f.p.z - bt.a.z); const s = _v.dot(bt.dir), lat = _v.dot(bt.side);
          if (s < 0 || s > bt.len || Math.abs(lat) > 0.4) continue;
          const top = bt.yAt(s) + restH(f.it);
          if (f.p.y <= top && f.p.y > top - 0.45) {
            const it = f.it; it.s = s; it.lat = clamp(lat, -0.22, 0.22); it.hop = 0.06; it.hv = -f.v.y * 0.25; bt.insert(it); bt.kick(s, f.v.y * 0.05, 0.8);
            audio.thud(it.form === FORM.POT ? 'potato' : 'wood', f.p, 1.5); this.fallers.splice(i, 1); landed = true; break;
          }
        }
        if (landed) continue;
      }
      // on the ground: potatoes become loose potatoes again, food lies there (wasted)
      const gy = ground(f.p.x, f.p.z);
      if (f.p.y <= gy + 0.04) {
        this.fallers.splice(i, 1);
        if (f.it.form === FORM.POT) {
          const d = g.dyn, k = d.spawnRandom(rng((Math.random() * 1e9) | 0), f.p.x, gy + 0.08, f.p.z);
          if (k >= 0) { d.db.variety[k] = f.it.vi; d.setFree(k, f.v.x * 0.4, 0.6, f.v.z * 0.4); }
        } else {
          this.litter.push({ it: f.it, p: f.p.clone().setY(gy + 0.02), q: f.q.clone(), t: 0 }); audio.thud('potato', f.p, 1.2);
          if (!this.fac.litterHint) { this.fac.litterHint = 1; g.say('Les frites qui tombent par terre, c’est perdu ! La fin du tapis doit être AU-DESSUS du bac : approche-la du bac, elle se met en place toute seule.', 'shrug', true); }
        }
      }
    }
    for (let i = this.litter.length - 1; i >= 0; i--) { const L = this.litter[i]; L.t += dt; if (L.t > 14) L.p.y -= dt * 0.15; if (L.t > 16) this.litter.splice(i, 1); }
  }
  // dyn potatoes that fall onto a belt are taken by it
  _capture() {
    const d = this.g.dyn, db = d.db;
    if (!this.belts.length) return;
    for (let n = d.live.length - 1; n >= 0; n--) {
      const i = d.live[n]; if (d.st[i] !== ST.FREE || d.paid[i] || d.inJar[i]) continue;
      const x = db.px[i], y = db.py[i], z = db.pz[i];
      for (const bt of this.belts) {
        if (bt.dying || bt.reveal < 1 || x < bt.box.x0 || x > bt.box.x1 || z < bt.box.z0 || z > bt.box.z1) continue;
        _v.set(x - bt.a.x, 0, z - bt.a.z); const s = _v.dot(bt.dir), lat = _v.dot(bt.side);
        if (s < 0.05 || s > bt.len - 0.05 || Math.abs(lat) > 0.42) continue;
        const top = bt.yAt(s);
        if (y < top - 0.12 || y > top + 0.7) continue;
        const it = newItem(db.variety[i]); it.s = s; it.lat = clamp(lat, -0.22, 0.22); it.hop = Math.max(0, y - top - 0.07); it.hv = d.vy ? d.vy[i] * 0.3 : 0;
        bt.insert(it); d.free(i); this.fac.cap++;
        if (Math.random() < 0.4) audio.thud('potato', { x, y, z }, 1.2);
        break;
      }
    }
  }
  _deliver(it, p) {
    const g = this.g, v = itemValue(it) * g.mult();
    g.money += v; g.stats.jar += 1; g.stats.earned += v; g.ui.gain(v);
    g.machine.setFill(g.machine.fillUnits + 1); this.fac.bin++;
    if (it.form >= FORM.COOK) this.fac.binFood = (this.fac.binFood || 0) + 1;
    const A = this.payAcc; A.v += v; A.n++; A.p.copy(p); A.food = A.food || it.form >= FORM.COOK; A.cone = A.cone || it.form === FORM.CONE;
    audio.thud(it.form === FORM.POT ? 'potato' : 'wood', p, 1); if (v >= 4) audio.coin(p, v >= 20);
    g._milestones?.();
  }
  _pay(dt) {
    const A = this.payAcc; A.t += dt;
    if (A.n && A.t > 0.45) { this.g.ui.floater(`+${f1(A.v)} ₣ ${A.cone ? '🍟🥤' : A.food ? '🍟' : '🥔'}${A.n > 1 ? ' ×' + A.n : ''}`, A.p.clone().setY(BIN.h + 0.5), A.food ? '#ffd27a' : null); A.v = 0; A.n = 0; A.t = 0; A.food = A.cone = false; }
  }

  // ---------------- rendering ----------------
  _hardware() {
    const H = this.hw; let nl = 0, nf = 0, nb = 0, nr = 0, nm = 0;
    for (const bt of this.belts) {
      const head = bt.reveal * bt.len;
      // legs every ~1.4 m (both sides), feet, a cross brace when tall
      const cnt = Math.max(1, Math.round((bt.len - 0.6) / 1.4));
      for (let k = 0; k <= cnt; k++) {
        const s = 0.3 + (bt.len - 0.6) * k / cnt; if (s > head) break;
        const y = bt.yAt(s) - 0.18;
        for (const lat of [-0.4, 0.4]) {
          bt.point(s, lat, 0, _p); const gy = ground(_p.x, _p.z) - 0.04, h = y - gy;
          if (h < 0.04 || nl >= 900) continue;
          _p.y = gy; _s.set(1, h, 1); H.leg.setMatrixAt(nl++, _m.compose(_p, _q.identity(), _s));
          _q.setFromAxisAngle(Y, bt.yaw); _s.set(1, 1, 1); _p.y = gy + 0.02; H.foot.setMatrixAt(nf++, _m.compose(_p, _q, _s));
        }
        if (y - ground(bt.a.x + bt.dir.x * s, bt.a.z + bt.dir.z * s) > 1.0 && nb < 450) { bt.point(s, 0, -0.18 - (y - ground(bt.a.x + bt.dir.x * s, bt.a.z + bt.dir.z * s)) * 0.45, _p); _q.setFromAxisAngle(Y, bt.yaw); _s.set(1, 1, 0.82); H.brace.setMatrixAt(nb++, _m.compose(_p, _q, _s)); }
      }
      // end rollers turning with the belt, drive motor at the start; while unrolling a big drum at the head
      const ang = -this.t * SPEED / 0.1;
      _q2.setFromUnitVectors(Y, bt.side);
      for (const s of [0, Math.min(head, bt.len)]) { if (nr >= 200) break; bt.point(s, 0, -0.06, _p); _q.setFromAxisAngle(bt.side, ang).multiply(_q2); _s.set(1, 1, 1); H.roller.setMatrixAt(nr++, _m.compose(_p, _q, _s)); }
      if (bt.reveal < 1 || bt.dying) { bt.point(head, 0, 0.25, _p); _q.setFromAxisAngle(bt.side, ang * 0.4).multiply(_q2); _s.set(2.6, 0.95, 2.6); H.roller.setMatrixAt(nr++, _m.compose(_p, _q, _s)); }
      if (nm < 100) { bt.point(0.15, -0.6, -0.08, _p); _q.setFromAxisAngle(Y, bt.yaw); _s.set(1, 1, 1); H.motor.setMatrixAt(nm, _m.compose(_p, _q, _s)); bt.point(0.15, -0.78, -0.08, _p); _q.setFromAxisAngle(bt.side, this.t * 30).multiply(_q2); H.fan.setMatrixAt(nm++, _m.compose(_p, _q, _s)); }
    }
    let nc = 0;
    for (const bt of this.belts) if (bt.snap?.k === 'belt' && bt.reveal >= 1 && !bt.dying && nc < 60) { bt.point(bt.len, 0, 0, _p); _q.setFromAxisAngle(Y, bt.yaw); _s.set(1, 1, 1); H.chute.setMatrixAt(nc++, _m.compose(_p, _q, _s)); }
    H.chute.count = nc;
    H.leg.count = nl; H.foot.count = nf; H.brace.count = nb; H.roller.count = nr; H.motor.count = nm; H.fan.count = nm;
    for (const k in H) H[k].instanceMatrix.needsUpdate = true;
  }
  _render(dt) {
    const R = this.R; R.begin();
    for (const bt of this.belts) {
      for (const it of bt.items) {
        // landing hop + transform pop (springs)
        if (it.hop > 0 || it.hv) { it.hv -= 13 * dt; it.hop += it.hv * dt; if (it.hop <= 0) { it.hop = 0; it.hv = Math.abs(it.hv) > 0.6 ? -it.hv * 0.3 : 0; } }
        if (it.pop || it.pv) { it.pv += (-it.pop * 260 - it.pv * 14) * dt; it.pop += it.pv * dt; if (Math.abs(it.pop) < 0.002 && Math.abs(it.pv) < 0.01) it.pop = it.pv = 0; }
        if (bt.stationAt(it.s)?.hides?.(it)) continue;
        bt.point(it.s, it.lat, restH(it) + it.hop, _p); bt.frame(it.s, _q);
        drawItem(R, it, _p, _q, 1 + it.pop);
      }
      for (const st of bt.stations) st.render(R);
    }
    for (const f of this.fallers) drawItem(R, f.it, f.p, f.q, 1);
    for (const L of this.litter) drawItem(R, L.it, L.p, L.q, 1);
    R.end();
  }

  // ---------------- player: pour onto a belt ----------------
  dumpPoint(player) {
    const hit = this._aim(player.cam, 3.6); if (!hit?.belt) return null;
    return hit.belt.point(clamp(hit.s, 0.3, hit.belt.len - 0.3), 0, 0.45, new THREE.Vector3());
  }
  // ---------------- aiming: march the view ray onto belts / stations / ground ----------------
  _aim(cam, max = 12) {
    cam.getWorldDirection(_w); const o = cam.position;
    for (let s = 0.3; s <= max; s += 0.1) {
      _p.copy(o).addScaledVector(_w, s);
      for (const bt of this.belts) {
        if (bt.dying || bt.reveal < 1 || bt.ghost) continue;
        if (_p.x < bt.box.x0 || _p.x > bt.box.x1 || _p.z < bt.box.z0 || _p.z > bt.box.z1) continue;
        _v.set(_p.x - bt.a.x, 0, _p.z - bt.a.z); const bs = _v.dot(bt.dir), lat = _v.dot(bt.side);
        if (bs < -0.1 || bs > bt.len + 0.1 || Math.abs(lat) > 0.5) continue;
        const st = bt.stationAt(bs), top = bt.yAt(bs);
        if (_p.y < top + (st ? st.H : 0.1) && _p.y > top - 0.3) return { p: _p.clone(), belt: bt, s: clamp(bs, 0, bt.len), lat, st };
      }
      const gy = ground(_p.x, _p.z);
      if (_p.y < gy) return { p: _p.clone().setY(gy), belt: null, d: s };
    }
    return null;
  }

  // ---------------- 🔧 build tool ----------------
  selectable() { return ORDER.filter(t => t === 'belt' ? this.unlocked() : this.avail(t) > 0); }
  cycle(dir = 1) { const L = this.selectable(); if (!L.length) return; const k = L.indexOf(this.build.sel); this.build.sel = L[(k + dir + L.length) % L.length]; this._cancelDrag(); audio.ui('click'); this._hudDirty = true; }
  select(type) { if (this.selectable().includes(type)) { this.build.sel = type; this._cancelDrag(); this._hudDirty = true; } }
  _cancelDrag() { const d = this.build.drag; if (d) { d.ghost?.dispose(); if (d.edit) { d.edit.mesh.visible = d.edit.beltMesh.visible = true; } this.build.drag = null; } this.binMark.visible = false; }
  leaveBuild() { this._cancelDrag(); this._ghostStation(null); this.pin.visible = false; }
  interact(dt, player) {
    const B = this.build, g = this.g;
    if (!this.selectable().includes(B.sel)) B.sel = this.selectable()[0] || 'belt';
    if (input.pressed('inspect') || input.pressed('bCycle')) this.cycle(1);
    const wh = input.consumeWheel();
    const lvUp = input.pressed('bUp') || (B.drag && wh < 0), lvDn = input.pressed('bDown') || (B.drag && wh > 0);
    if (!B.drag && wh) this.cycle(wh > 0 ? 1 : -1);
    if (lvUp || lvDn) { B.lv = clamp(B.lv + (lvUp ? 1 : -1), 0, LV.length - 1); audio.ui('click'); this._hudDirty = true; }
    const use = input.pressed('use'), del = input.pressed('mark') || input.pressed('bDel'), cancel = input.pressed('drop') || input.pressed('alt');
    const hit = this._aim(player.cam, 12);
    this.pin.visible = false; this.binMark.visible = false;
    if (B.sel === 'belt') { this._ghostStation(null); return this._beltTool(dt, player, hit, use, del, cancel); }
    if (B.drag) this._cancelDrag();
    return this._stationTool(dt, player, hit, use, del);
  }
  _beltTool(dt, player, hit, use, del, cancel) {
    const B = this.build, g = this.g;
    if (!B.drag) {
      if (hit?.belt) {
        const bt = hit.belt, nearEnd = hit.s > bt.len - 1.0 ? 'b' : hit.s < 1.0 ? 'a' : null;
        player.prompt = nearEnd ? '🔧 Clic : ÉTIRER / déplacer ce bout du tapis' + (isTouch() ? ' · 🗑️ ranger' : ' · [X] ranger le tapis') : (isTouch() ? '🗑️ : ranger ce tapis' : '[X] Ranger ce tapis (les mètres te reviennent)');
        if (del) { this.removeBelt(bt); return; }
        if (use && nearEnd) {
          const fixed = nearEnd === 'b' ? bt.a : bt.b;
          B.lv = nearEnd === 'b' ? bt.b.lv : bt.a.lv;
          B.drag = { from: { ...fixed }, edit: bt, flip: nearEnd === 'a', ghost: null }; bt.mesh.visible = bt.beltMesh.visible = false; audio.ui('click');
        }
        return;
      }
      if (!hit) { player.prompt = '🔧 Vise le sol pour poser un tapis'; return; }
      const free = this.freeMeters();
      this.pin.visible = true; this.pin.position.copy(hit.p); this.pin.children[0].position.y = 0.35 + Math.sin(this.t * 5) * 0.06 + LV[B.lv] - 0.5;
      player.prompt = free >= 1.2 ? `🔧 Clic : DÉBUT du tapis · ${f1(free)} m libres · étage ${B.lv + 1}` : '🔧 Plus de tapis libre — achète des mètres chez Gérard (ou range un tapis)';
      if (use && free >= 1.2) { B.drag = { from: { x: hit.p.x, z: hit.p.z, lv: B.lv }, edit: null, ghost: null }; audio.clack(hit.p); this.fac.dragged = 1; }
      return;
    }
    // ---- dragging: the belt stretches from the fixed end to where you look ----
    const d = B.drag, from = d.from;
    if (cancel) { this._cancelDrag(); audio.ui('click'); return; }
    const avail = this.freeMeters(d.edit);
    let ex, ez, snap = null;
    if (hit) { ex = hit.p.x; ez = hit.p.z; } else { player.cam.getWorldDirection(_w); ex = player.pos.x + _w.x * 6; ez = player.pos.z + _w.z * 6; }
    let dx = ex - from.x, dz = ez - from.z, L = Math.hypot(dx, dz);
    if (L < 0.01) { dx = 1; dz = 0; L = 0.01; }
    // snap: over the bin (the end sits exactly so everything falls INSIDE) or over another belt
    const toBin = Math.hypot(ex - BIN.x, ez - BIN.z);
    if (!d.flip && toBin < 2.0) {
      const bx = BIN.x - from.x, bz = BIN.z - from.z, bl = Math.hypot(bx, bz);
      if (bl > 1.6) { const ux = bx / bl, uz = bz / bl, back = 0.4; ex = BIN.x - ux * back; ez = BIN.z - uz * back; dx = ex - from.x; dz = ez - from.z; L = Math.hypot(dx, dz); snap = { k: 'bin', y: BIN.h + 0.5 }; }
    } else if (!d.flip && hit?.belt && hit.belt !== d.edit) {
      const o = hit.belt; o.point(hit.s, 0, 0, _p); ex = _p.x; ez = _p.z; dx = ex - from.x; dz = ez - from.z; L = Math.hypot(dx, dz); snap = { k: 'belt', y: Math.max(o.yAt(hit.s) + 0.62, ground(ex, ez) + LV[B.lv]) };
    }
    let over = false, short = null; const L0 = L;
    if (L > avail) { over = true; if (snap) { short = snap.k; snap = null; } dx *= avail / L; dz *= avail / L; L = avail; ex = from.x + dx; ez = from.z + dz; }
    const end = { x: ex, z: ez, lv: B.lv };
    const a = d.flip ? end : from, b = d.flip ? from : end, sn = d.flip ? d.edit?.snap : snap;
    if (!d.ghost) d.ghost = new Belt(this, a, b, sn, true);
    else if (Math.hypot(d.ghost.a.x - a.x, d.ghost.a.z - a.z) + Math.hypot(d.ghost.b.x - b.x, d.ghost.b.z - b.z) > 0.02 || d.ghost.a.lv !== a.lv || d.ghost.b.lv !== b.lv || (d.ghost.snap?.k) !== (sn?.k)) d.ghost.set(a, b, sn);
    const ok = L >= 1.2;
    d.ghost.mesh.material = d.ghost.beltMesh.material = ok ? this.ghostMat : this.ghostBad;
    this.binMark.visible = snap?.k === 'bin'; if (this.binMark.visible) this.binMark.scale.setScalar(1 + Math.sin(this.t * 8) * 0.04).multiply(_v.set(BIN.w * 0.72, BIN.d * 0.72, 1));
    if (snap?.k === 'bin' && !d.snapped) { d.snapped = 1; audio.clack(new THREE.Vector3(BIN.x, BIN.h, BIN.z)); }
    if (snap?.k !== 'bin') d.snapped = 0;
    player.prompt = `${snap?.k === 'bin' ? '✅ Pile au-dessus du BAC ! ' : snap?.k === 'belt' ? '✅ Au-dessus d’un autre tapis ! ' : short ? `⚠️ Il manque ${f1(Math.hypot(ex - from.x, ez - from.z) > 0 ? L0 - avail : 0)} m pour atteindre ${short === 'bin' ? 'le bac' : 'ce tapis'} · ` : ''}📏 ${f1(L)} m${over ? ' (max)' : ''} · étage ${B.lv + 1}/${LV.length} ${isTouch() ? '▲▼' : '(molette)'} · Clic : poser`;
    if (use) {
      if (!ok) { audio.ui('deny'); this.g.ui.toast('Un tapis doit faire au moins 1,2 m', 'warn'); return; }
      const ed = d.edit; this._cancelDrag();
      if (ed) {
        const keep = ed.stations.filter(st => st.s < L - st.L / 2 - 0.2);
        for (const st of ed.stations.filter(s => !keep.includes(s))) this.removeStation(st, true);
        for (const it of ed.items) if (it.s > L) it.s = L - 0.1;
        ed.set(a, b, sn); ed.kick(L * 0.5, -1.5, L); audio.clack(new THREE.Vector3(b.x, ground(b.x, b.z), b.z));
      } else {
        const bt = this.addBelt(a, b, sn); this.fac.laid++;
        if (sn?.k === 'bin') this.fac.binLinked = 1;
      }
      this._saveSoon();
    }
  }
  _ghostStation(type) {
    const B = this.build;
    if (B.ghostType === type) return B.ghostSt;
    if (B.ghostSt) { this.scene.remove(B.ghostSt.root); B.ghostSt.dispose(true); }
    B.ghostSt = null; B.ghostType = type;
    if (type) { const st = makeStation(this, type, null, 0, true); st.fryers = type === 'oven' ? 0 : 0; B.ghostSt = st; st.root.traverse(o => { if (o.isMesh) { o.material = this.ghostMat; o.castShadow = false; } }); }
    return B.ghostSt;
  }
  _stationTool(dt, player, hit, use, del) {
    const B = this.build, type = B.sel, info = INFO[type];
    if (hit?.st && del) { this.removeStation(hit.st); return; }
    if (type === 'fryer') {
      this._ghostStation(null);
      const ov = hit?.st?.type === 'oven' ? hit.st : null;
      if (!ov) { player.prompt = '🧺 Vise un GRAND FOUR posé sur un tapis pour y installer la friteuse'; return; }
      if (ov.fryers >= 3) { player.prompt = '♨️ Ce four est plein (3 friteuses max)'; return; }
      player.prompt = `🧺 Clic : installer la friteuse dans le four (${ov.fryers}/3)`;
      if (use) { ov.addFryer(player); this.fac.fryIn = (this.fac.fryIn || 0) + 1; this._saveSoon(); this._hudDirty = true; }
      return;
    }
    const gs = this._ghostStation(type);
    if (!hit?.belt) { gs.root.visible = false; player.prompt = `${info.icon} Vise un TAPIS pour poser : ${info.name}${hit?.st ? (isTouch() ? ' · 🗑️ reprendre la machine' : ' · [X] reprendre cette machine') : ''}`; return; }
    const bt = hit.belt, s = clamp(hit.s, info.L / 2 + 0.2, bt.len - info.L / 2 - 0.2), ok = this.fits(bt, type, s);
    gs.root.visible = true; gs.belt = bt; gs.s = s; gs.place(true);
    gs.root.traverse(o => { if (o.isMesh) o.material = ok ? this.ghostMat : this.ghostBad; });
    player.prompt = ok ? `${info.icon} Clic : poser ${info.name} ici` : (bt.len < info.L + 0.4 ? `Tapis trop court pour ${info.name} (${f1(info.L + 0.4)} m min)` : 'Pas de place ici (une machine gêne)') + (hit.st ? (isTouch() ? ' · 🗑️ reprendre' : ' · [X] reprendre la machine') : '');
    if (use && ok) {
      this.addStation(bt, type, s); this.fac.placed++; this.fac['pl_' + type] = (this.fac['pl_' + type] || 0) + 1;
      this._saveSoon(); this._hudDirty = true;
      if (this.avail(type) <= 0) { this._ghostStation(null); this.cycle(1); }
    }
  }

  // ---------------- HUD: the build bar ----------------
  _hud() {
    const el = this.hudEl = document.createElement('div'); el.className = 'bbar';
    document.getElementById('hud')?.appendChild(el);
    el.addEventListener('pointerdown', e => { const c = e.target.closest('[data-bt]'); if (c) { e.stopPropagation(); this.select(c.dataset.bt); } });
    this._hudDirty = true; this._hudT = 0;
  }
  _hudTick(dt) {
    const on = this.g.player?.tool === 'build' && this.g.state === 'play';
    document.body.classList.toggle('building', on);
    this.hudEl.classList.toggle('on', on);
    if (!on) return;
    this._hudT -= dt; if (!this._hudDirty && this._hudT > 0) return; this._hudDirty = false; this._hudT = 0.5;
    const html = this.selectable().map(t => { const i = INFO[t], n = t === 'belt' ? f1(this.freeMeters()) + ' m' : '×' + this.avail(t); return `<div class="bb${t === this.build.sel ? ' sel' : ''}" data-bt="${t}"><span>${i.icon}</span><b>${i.short}</b><i>${n}</i></div>`; }).join('')
      + `<div class="bb-help">${isTouch() ? '⟳ changer · ▲▼ étage · 🗑️ ranger' : '[R] changer · molette : étage · [X] ranger · [G] annuler'}</div>`;
    if (html !== this._hudHtml) { this.hudEl.innerHTML = html; this._hudHtml = html; }
  }

  // ---------------- save / load ----------------
  _saveSoon() { if (!this._st) this.layRev = (this.layRev || 0) + 1; clearTimeout(this._st); this._st = setTimeout(() => { this._st = null; this.serialize(); this.g._save(); this.g.coop?.onBeltLayout({ r: this.layRev, d: this.g.stats.belts }); }, 250); } // version bumped at once: older layouts arriving meanwhile can't undo the edit
  // ---------------- co-op ----------------
  makeItem(vi) { return newItem(vi); }
  // another player changed the conveyors: rebuild the same layout, keeping what was already riding on unchanged belts
  applyRemote(data, rev = 0) {
    // layouts carry a version: an older one (a snapshot sent before my edit reached the host) is ignored
    if (rev < (this.layRev || 0)) return;
    if (this.build.drag) return;
    this.layRev = rev;
    if (!Array.isArray(data)) return;
    this.serialize(); const key = b => JSON.stringify([b.a, b.b, b.sn]);
    if (JSON.stringify(this.g.stats.belts) === JSON.stringify(data)) return;
    const keep = new Map(); for (const b of this.belts) if (!b.dying) keep.set(key({ a: [b.a.x, b.a.z, b.a.lv], b: [b.b.x, b.b.z, b.b.lv], sn: b.snap }), b.items);
    const was = new Set(keep.keys());
    this.g.stats.belts = data; this.load();
    for (const bt of this.belts) {
      const k = key({ a: [bt.a.x, bt.a.z, bt.a.lv], b: [bt.b.x, bt.b.z, bt.b.lv], sn: bt.snap });
      if (keep.has(k)) bt.items = keep.get(k);
      else if (!was.has(k)) { bt.reveal = 0; for (let n = 0; n <= bt.n; n++) { bt.y[n] = bt.ty[n] + 0.9; bt.vy[n] = 0; } audio.clack(this._pt(bt, 0)); } // a new belt unrolls like a local one
    }
    this._hudDirty = true;
  }
  // compact contents of every belt (host → guests)
  itemsState() { return this.belts.filter(b => !b.dying).map(b => b.items.map(it => [Math.round(it.s * 100), it.form, it.vi, it.w ? 1 : 0, it.sa ? 1 : 0, Math.round((it.sc || 0) * 10) / 10]).flat()); }
  syncItems(st) {
    if (!Array.isArray(st)) return; const live = this.belts.filter(b => !b.dying);
    if (live.length !== st.length) return; // layouts not in step yet
    live.forEach((bt, k) => {
      const d = st[k], n = d.length / 6, old = bt.items, out = [];
      for (let j = 0; j < n; j++) {
        const s = d[j * 6] / 100; let it = old[j];
        // keep the same object (rotation, hop) when it is the same thing, else a new one
        if (!it || it.vi !== d[j * 6 + 2] || Math.abs(it.s - s) > 0.8) it = newItem(d[j * 6 + 2]);
        if (Math.abs(it.s - s) > 0.08) it.s = s;
        it.form = d[j * 6 + 1]; it.w = d[j * 6 + 3]; it.sa = d[j * 6 + 4]; it.sc = d[j * 6 + 5];
        out.push(it);
      }
      out.sort((a, b) => a.s - b.s); bt.items = out;
    });
  }
  serialize() {
    this.g.stats.belts = this.belts.filter(b => !b.dying).map(b => ({ a: [b.a.x, b.a.z, b.a.lv], b: [b.b.x, b.b.z, b.b.lv], sn: b.snap, st: b.stations.map(s => [s.type, Math.round(s.s * 100) / 100, s.fryers || 0]) }));
  }
  load() {
    this.clear();
    for (const d of this.g.stats.belts || []) {
      const bt = this.addBelt({ x: d.a[0], z: d.a[1], lv: d.a[2] }, { x: d.b[0], z: d.b[1], lv: d.b[2] }, d.sn, false);
      for (const [type, s, fr] of d.st || []) {
        if (!INFO[type]) continue;
        // never lose a bought machine: nudge it to the nearest free spot if it no longer fits exactly
        let at = null; for (let k = 0; k <= 60 && at === null; k++) for (const sg of [1, -1]) { const t = s + sg * k * 0.1; if (this.fits(bt, type, t)) { at = t; break; } }
        if (at !== null) this.addStation(bt, type, at, false, fr);
      }
    }
    this._colliders(); this._hudDirty = true;
  }
  clear() {
    for (const b of this.belts) { for (const st of b.stations) st.dispose(); b.dispose(); }
    this.belts.length = 0; this.fallers.length = 0; this.litter.length = 0; this._cancelDrag(); this._colliders();
  }
  onBuy(id, lv) {
    this._hudDirty = true;
    if (lv === 1) this.tuto.start(id);
  }
}
