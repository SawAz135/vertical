import * as THREE from 'three';
import { Batcher, boxGeo, cylGeo } from '../world/build.js';
import { JAR, BIN, JAR_CAP } from '../world/machine.js';
import { SHOP } from '../world/shop.js';
import { ground, CLEAR } from '../world/field.js';
import { digMap } from '../world/dig.js';
import { indexedIco } from '../world/dynpotatoes.js';
import { Bubble } from '../actors/bubble.js';
import { audio } from '../audio/audio.js';
import { clamp, damp, dampAngle, smoother, easeOutCubic, easeInCubic, rng, TAU, vnoise3 } from '../core/util.js';
import { potatoGeo } from '../story/moon.js';

// =====================================================================================
// LES MACHINES — three giant automatons bought in Gérard's MACHINES aisle. Each one really
// harvests: potatoes are counted out of the desert, flown visibly, and land in the jar.
//   🏰 La Catapulte géante: a 9 m trebuchet. Real 2-D Verlet physics for the sling and the
//      swinging counterweight; the bundle is released at the top of the whip and arcs 30 m up
//      into the jar's mouth.
//   🤖 Le Gérobot: an 8 m walking robot in Gérard's image (cap, moustache). Walk cycle with
//      planted feet that leave craters in the potato sea, scoops with a giant shovel, walks
//      back and pours into the bin. Talks like a robot.
//   🎈 Le Dirigeable-filet: a potato-shaped airship dragging a net through the dunes (it
//      digs a real trench), then climbs over the jar and releases the whole net.
// Everything is a handful of draw calls (static parts merged per moving piece), the flying
// potatoes share one instanced pool, and machines out of view keep working without cost.
// =====================================================================================
export const CATA = { x: 11, z: -17, yaw: 0 };   // yaw computed toward the jar below
const DOCK = { x: BIN.x - 4.4, z: BIN.z + 1.2 };
const JAR_MOUTH = new THREE.Vector3(JAR.x, JAR.rim + 1.2, JAR.z);
const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _u = new THREE.Vector3(), _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _e = new THREE.Euler();
const fmt = n => Math.floor(n).toLocaleString('fr-FR');

// register the cleared pads BEFORE the potato sea is generated
export function registerPads() {
  CLEAR.push({ x0: CATA.x - 3.2, x1: CATA.x + 3.2, z0: CATA.z - 3.4, z1: CATA.z + 3.4 });
  CLEAR.push({ x: DOCK.x, z: DOCK.z, r: 2.2 });
}

// potatoes counted into the jar by a machine (money, stats, jar fill, milestones)
export function deliver(g, n, pos, who) {
  if (n <= 0) return;
  const value = n * 1.1 * g.mult();
  g.money += value; g.stats.jar += n; if (!g.coop?.guest) g.stats.picked += n; // in co-op the host's machines count for the team g.stats.earned += value; g.stats.machined = (g.stats.machined || 0) + n;
  g.ui.gain(value); g.machine.setFill(Math.min(JAR_CAP, g.machine.fillUnits + n));
  if (pos) { g.ui.floater(`+${fmt(n)} 🥔 · +${fmt(value)} ₣`, pos, '#ffe08a'); audio.coin(pos, n > 200); }
  g.stats[who] = (g.stats[who] || 0) + n;
  g._milestones?.();
}

// ------------------------------------------------------------------------------------
// shared instanced pool of flying potatoes (bundles, pours, scoops)
// ------------------------------------------------------------------------------------
class Flyers {
  constructor(scene, cap = 700) {
    const geo = indexedIco(1), p = geo.attributes.position;
    for (let i = 0; i < p.count; i++) { _v.fromBufferAttribute(p, i); const n = 1 + vnoise3(_v.x * 2.2, _v.y * 2.2, _v.z * 2.2) * 0.18; p.setXYZ(i, _v.x * 1.25 * n, _v.y * 0.92 * n, _v.z * n); }
    geo.computeVertexNormals(); geo.scale(0.075, 0.075, 0.075);
    this.mesh = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ roughness: 0.8, color: 0xffffff }), cap);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.mesh.frustumCulled = false; this.mesh.castShadow = true; this.mesh.count = 0;
    const cols = [0xd9a24a, 0xe0b260, 0xc98f3e, 0xb8793a, 0xe9c37a], c = new THREE.Color();
    for (let i = 0; i < cap; i++) { c.set(cols[i % cols.length]); this.mesh.setColorAt(i, c); }
    scene.add(this.mesh);
    this.cap = cap; this.n = 0; this.a = []; // {p0, p1, arc, t, dur, s, rot, spin, done}
  }
  // fly from p0 to p1 (Vector3s copied) along an arc of height `arc`, then call done
  add(p0, p1, dur, arc, s = 1, done) {
    if (this.a.length >= this.cap) return false;
    this.a.push({ p0: p0.clone(), p1: p1.clone(), arc, t: 0, dur, s: s * (0.8 + Math.random() * 0.5), rx: Math.random() * 6, ry: Math.random() * 6, spin: 3 + Math.random() * 8, done });
    return true;
  }
  update(dt) {
    let w = 0; const a = this.a;
    for (let k = 0; k < a.length; k++) {
      const f = a[k]; f.t += dt; const u = Math.min(1, f.t / f.dur);
      if (u >= 1) { f.done?.(f); a[k] = a[a.length - 1]; a.pop(); k--; continue; }
      _v.lerpVectors(f.p0, f.p1, u); _v.y += Math.sin(u * Math.PI) * f.arc;
      f.rx += f.spin * dt; _e.set(f.rx, f.ry + f.rx * 0.6, 0); _q.setFromEuler(_e); _s.setScalar(f.s);
      this.mesh.setMatrixAt(w++, _m.compose(_v, _q, _s));
    }
    this.mesh.count = w; if (w) this.mesh.instanceMatrix.needsUpdate = true;
  }
}

// merge the static meshes of a built sub-tree into a few meshes under `parent`
function bake(parent, build) {
  const tmp = new THREE.Group(); build(tmp); const B = new Batcher(); B.addTree(tmp, { cast: true }); B.build(parent);
}
const box = (p, w, h, d, mat, x, y, z, rx = 0, ry = 0, rz = 0) => { const m = new THREE.Mesh(boxGeo(w, h, d, 1), mat); m.position.set(x, y, z); m.rotation.set(rx, ry, rz); m.castShadow = true; p.add(m); return m; };
const cyl = (p, r1, r2, h, mat, x, y, z, rx = 0, ry = 0, rz = 0, seg = 16) => { const m = new THREE.Mesh(cylGeo(r1, r2, h, seg, 1), mat); m.position.set(x, y, z); m.rotation.set(rx, ry, rz); m.castShadow = true; p.add(m); return m; };
const sph = (p, r, mat, x, y, z, sx = 1, sy = 1, sz = 1) => { const m = new THREE.Mesh(new THREE.SphereGeometry(r, 20, 14), mat); m.position.set(x, y, z); m.scale.set(sx, sy, sz); m.castShadow = true; p.add(m); return m; };

// =====================================================================================
// 🏰 LA CATAPULTE GÉANTE — trebuchet with Verlet sling + counterweight
// =====================================================================================
class Catapult {
  constructor(g, fly) {
    this.g = g; this.fly = fly; const M = g.M;
    const root = this.root = new THREE.Group(); const gy = ground(CATA.x, CATA.z);
    root.position.set(CATA.x, gy, CATA.z);
    // local +x points at the jar
    this.yaw = Math.atan2(-(JAR.z - CATA.z), JAR.x - CATA.x); root.rotation.y = this.yaw;
    g.scene.add(root);
    const wood = M.woodDark, wood2 = M.wood, metal = M.metal;
    const AX = 5.4; this.AX = AX;
    bake(root, p => {
      // chassis: two long rails + cross beams on 4 big wheels
      for (const z of [-1.15, 1.15]) { box(p, 6.6, 0.42, 0.42, wood, 0, 0.95, z); box(p, 6.2, 0.3, 0.3, wood2, 0, 0.45, z); }
      for (const x of [-2.9, -1, 1, 2.9]) box(p, 0.36, 0.36, 2.7, wood, x, 0.95, 0);
      for (const [x, z] of [[-2.4, -1.5], [2.4, -1.5], [-2.4, 1.5], [2.4, 1.5]]) {
        const wh = new THREE.Group(); wh.position.set(x, 0.75, z); p.add(wh);
        const rim = new THREE.Mesh(new THREE.TorusGeometry(0.68, 0.1, 8, 24), wood); wh.add(rim);
        const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.34, 12).rotateX(Math.PI / 2), metal); wh.add(hub);
        for (let k = 0; k < 6; k++) { const sp = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.3, 0.08), wood2); sp.rotation.z = k * Math.PI / 6; wh.add(sp); }
        const tire = new THREE.Mesh(new THREE.TorusGeometry(0.75, 0.05, 6, 24), metal); wh.add(tire);
      }
      // A-frame towers (two per side) up to the axle
      for (const z of [-1.0, 1.0]) {
        box(p, 0.34, AX * 1.04, 0.34, wood, -1.1, AX / 2 + 0.6, z, 0, 0, -0.22);
        box(p, 0.34, AX * 1.04, 0.34, wood, 1.1, AX / 2 + 0.6, z, 0, 0, 0.22);
        box(p, 2.6, 0.26, 0.3, wood2, 0, 2.8, z);
        box(p, 0.24, 3.4, 0.24, wood2, 0, 2.6, z, 0, 0, 0.6);
      }
      cyl(p, 0.2, 0.2, 2.6, metal, 0, AX + 0.6, 0, Math.PI / 2, 0, 0, 14);
      // winch at the back
      cyl(p, 0.3, 0.3, 2.0, wood2, -2.7, 1.5, 0, Math.PI / 2);
      for (const z of [-1.05, 1.05]) { const c = cyl(p, 0.45, 0.45, 0.12, wood, -2.7, 1.5, z, Math.PI / 2); void c; }
      // pennant pole + flag
      cyl(p, 0.05, 0.05, 2.5, metal, 1.1, AX + 2.0, -1.0);
    });
    // flag (animated)
    this.flag = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 0.6, 8, 2), new THREE.MeshStandardMaterial({ color: 0xc8281c, side: THREE.DoubleSide, roughness: 0.8 }));
    this.flag.position.set(1.65, AX + 2.9, -1.0); root.add(this.flag); this.flagBase = this.flag.geometry.attributes.position.array.slice();
    // the arm pivots on the axle; long end along local -x
    const arm = this.arm = new THREE.Group(); arm.position.set(0, AX + 0.6, 0); root.add(arm);
    this.LONG = 7.4; this.SHORT = 1.9;
    bake(arm, p => {
      box(p, this.LONG + this.SHORT, 0.46, 0.5, wood, -(this.LONG - this.SHORT) / 2, 0, 0);
      box(p, 0.6, 0.6, 0.6, metal, 0, 0, 0);
      for (const x of [-2, -4, -6]) box(p, 0.12, 0.52, 0.56, metal, x, 0, 0);
      box(p, 0.3, 0.3, 0.9, metal, this.SHORT - 0.1, 0, 0);
    });
    // counterweight: a crate full of rocks hanging from the short end (pendulum)
    this.cw = new THREE.Group(); root.add(this.cw);
    bake(this.cw, p => {
      box(p, 1.7, 1.5, 1.6, M.crate, 0, -1.4, 0);
      for (let k = 0; k < 6; k++) sph(p, 0.32, M.paintGrey, (k % 3 - 1) * 0.5, -0.55, (k < 3 ? -0.35 : 0.35), 1, 0.7, 1);
      cyl(p, 0.04, 0.04, 0.8, metal, -0.6, -0.35, 0, 0, 0, 0.6); cyl(p, 0.04, 0.04, 0.8, metal, 0.6, -0.35, 0, 0, 0, -0.6);
    });
    // sling ropes + pouch + loaded bundle
    this.ropeGeo = new THREE.BufferGeometry(); this.ropeGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(12), 3));
    this.rope = new THREE.LineSegments(this.ropeGeo, new THREE.LineBasicMaterial({ color: 0x3a2a1a })); this.rope.frustumCulled = false; root.add(this.rope);
    this.pouch = new THREE.Group(); root.add(this.pouch);
    const net = new THREE.Mesh(new THREE.SphereGeometry(0.55, 16, 10, 0, TAU, Math.PI * 0.45, Math.PI * 0.55), new THREE.MeshStandardMaterial({ color: 0x8a6a3a, roughness: 0.95, side: THREE.DoubleSide })); this.pouch.add(net);
    this.bundle = new THREE.Group(); this.pouch.add(this.bundle);
    const pg = indexedIco(1); pg.computeVertexNormals(); const pm = new THREE.MeshStandardMaterial({ color: 0xd9a24a, roughness: 0.8 });
    for (let k = 0; k < 9; k++) { const m = new THREE.Mesh(pg, pm); m.scale.set(0.2, 0.15, 0.16); m.position.set((Math.random() - 0.5) * 0.5, -0.15 + Math.random() * 0.3, (Math.random() - 0.5) * 0.5); this.bundle.add(m); }
    // physics state (in the root's local x-y plane)
    this.ang = 0.66; this.av = 0; this.state = 'load'; this.t = 0;
    this.sp = new THREE.Vector2(); this.spp = new THREE.Vector2(); this.cp = new THREE.Vector2(); this.cpp = new THREE.Vector2();
    this._tips(); this.sp.copy(this.tipL).add(new THREE.Vector2(0.4, -2.1)); this.spp.copy(this.sp); this.cp.copy(this.tipS).add(new THREE.Vector2(0, -1.2)); this.cpp.copy(this.cp);
    g.colliders.push({ x: CATA.x, z: CATA.z, r: 2.6 }, { x: CATA.x + Math.cos(this.yaw) * 2.6, z: CATA.z - Math.sin(this.yaw) * 2.6, r: 1.6 }, { x: CATA.x - Math.cos(this.yaw) * 2.6, z: CATA.z + Math.sin(this.yaw) * 2.6, r: 1.6 });
    this.root.visible = false; this.level = 0;
  }
  _tips() {
    this.tipL = this.tipL || new THREE.Vector2(); this.tipS = this.tipS || new THREE.Vector2();
    const c = Math.cos(this.ang), s = Math.sin(this.ang), y0 = this.AX + 0.6;
    this.tipL.set(-c * this.LONG, y0 - s * this.LONG); this.tipS.set(c * this.SHORT, y0 + s * this.SHORT);
  }
  setLevel(l) { this.level = l; this.root.visible = l > 0; }
  stats() { return [null, { n: 140, period: 7.5 }, { n: 340, period: 6.2 }, { n: 900, period: 5 }][this.level]; }
  update(dt, near) {
    if (!this.level) return;
    const st = this.stats(), g = this.g; this.t += dt;
    // ---- arm motion (scripted phases with physical feel) ----
    if (this.state === 'load') {
      // winch the long end down, ratchet clicks; loaders throw potatoes into the pouch
      this.ang = damp(this.ang, 0.66, 2.5, dt);
      if (this.t > 0.6 && this.t < st.period - 2.2 && Math.random() < dt * 14) this._loadOne();
      this.bundle.visible = this.t > 1.2;
      if (near && Math.random() < dt * 4) audio.creak(this.root.position);
      if (this.t > st.period - 1.6) { this.state = 'fire'; this.t = 0; this.av = 0; if (near) audio.thwack(this.root.position); }
    } else if (this.state === 'fire') {
      // the counterweight falls: angular acceleration grows as the arm comes up
      this.av -= dt * (16 + 10 * Math.max(0, -this.ang)); this.ang += this.av * dt;
      if (this.ang < -1.95) { this.ang = -1.95; this.av = -this.av * 0.32; this.state = 'swing'; this.t = 0; if (near) { audio.thud('wood', this.root.position, 7); g.shake(0.15); } }
    } else if (this.state === 'swing') {
      // damped rebound, then the slow wind back down
      this.av += (-1.6 - this.ang) * dt * 30 - this.av * dt * 3; this.ang += this.av * dt;
      if (this.t > 1.6) { this.state = 'load'; this.t = 0; }
    }
    this._tips();
    this.arm.rotation.z = this.ang;
    // ---- Verlet: counterweight pendulum + sling pouch ----
    this._verlet(this.cp, this.cpp, this.tipS, 1.15, dt, 0.4);
    const L = 2.6; this._verlet(this.sp, this.spp, this.tipL, L, dt, this.state === 'load' ? 0.6 : 0.02, this.state === 'load');
    // release at the top of the whip
    if (this.state !== 'load' && this.bundle.visible && ((this.sp.y > this.tipL.y + 0.5 && this.sp.x > this.tipL.x) || (this.state === 'swing' && this.t > 1))) this._release(st);
    // place the meshes
    this.cw.position.set(this.cp.x, this.cp.y, 0); this.cw.rotation.z = Math.atan2(this.cp.x - this.tipS.x, -(this.cp.y - this.tipS.y));
    this.pouch.position.set(this.sp.x, this.sp.y, 0); this.pouch.rotation.z = Math.atan2(this.sp.x - this.tipL.x, -(this.sp.y - this.tipL.y));
    const r = this.ropeGeo.attributes.position.array;
    r[0] = this.tipL.x; r[1] = this.tipL.y; r[2] = -0.25; r[3] = this.sp.x; r[4] = this.sp.y; r[5] = -0.35;
    r[6] = this.tipL.x; r[7] = this.tipL.y; r[8] = 0.25; r[9] = this.sp.x; r[10] = this.sp.y; r[11] = 0.35;
    this.ropeGeo.attributes.position.needsUpdate = true;
    // flag ripples
    if (near) { const f = this.flag.geometry.attributes.position, b = this.flagBase; for (let i = 0; i < f.count; i++) { const x = b[i * 3] + 0.55; f.setZ(i, Math.sin(x * 5 - g.t * 7) * 0.12 * x); } f.needsUpdate = true; }
  }
  _verlet(p, pp, anchor, L, dt, drag, rest) {
    const h = Math.min(dt, 1 / 30), sub = 3, hh = h / sub;
    for (let k = 0; k < sub; k++) {
      const vx = (p.x - pp.x) * (1 - drag * hh * 10), vy = (p.y - pp.y) * (1 - drag * hh * 10);
      pp.copy(p); p.x += vx; p.y += vy - 9.8 * hh * hh;
      // rope constraint
      const dx = p.x - anchor.x, dy = p.y - anchor.y, d = Math.hypot(dx, dy) || 1; p.x = anchor.x + dx / d * L; p.y = anchor.y + dy / d * L;
      if (rest && p.y < 0.55) { p.y = 0.55; pp.y = p.y; } // the pouch rests on the ground while loading
    }
  }
  _toWorld(x, y, out) { return out.set(x, y, 0).applyMatrix4(this.root.matrixWorld); }
  _loadOne() {
    const a = Math.random() * TAU, r = 2 + Math.random() * 4, x = CATA.x + Math.cos(a) * r, z = CATA.z + Math.sin(a) * r;
    this.root.updateMatrixWorld(); this._toWorld(this.sp.x, this.sp.y, _w);
    this.fly.add(_v.set(x, ground(x, z) + 0.05, z), _w, 0.7 + Math.random() * 0.3, 1.5 + Math.random(), 1);
  }
  _release(st) {
    const g = this.g; this.bundle.visible = false;
    this.root.updateMatrixWorld(); this._toWorld(this.sp.x, this.sp.y, _w);
    // the payload: a tight cloud of potatoes arcing into the jar mouth
    let landed = 0; const N = 28, n = st.n;
    for (let k = 0; k < N; k++) {
      _u.copy(JAR_MOUTH).add(_v.set((Math.random() - 0.5) * 5, (Math.random() - 0.5) * 0.6, (Math.random() - 0.5) * 5));
      this.fly.add(_w.clone().add(_v.set((Math.random() - 0.5) * 0.6, (Math.random() - 0.5) * 0.6, (Math.random() - 0.5) * 0.6)), _u, 1.55 + Math.random() * 0.12, 9 + Math.random() * 1.5, 1.2, () => {
        if (++landed === 1) { deliver(g, n, JAR_MOUTH.clone().setY(JAR.rim + 2), 'cata'); g.fx.dirt(JAR.x, g.machine.fillTop + 0.2, JAR.z, 18, 2); audio.thud('potato', JAR_MOUTH, 6); }
      });
    }
    audio.whoosh(_w);
  }
}

// =====================================================================================
// 🤖 LE GÉROBOT — 8 m walking harvester in Gérard's image
// =====================================================================================
class Gerobot {
  constructor(g, fly) {
    this.g = g; this.fly = fly; const M = g.M;
    const red = new THREE.MeshStandardMaterial({ color: 0xb8301e, roughness: 0.45, metalness: 0.55 });
    const blue = new THREE.MeshStandardMaterial({ color: 0x2f5f9a, roughness: 0.5, metalness: 0.5 });
    const steel = M.metal, chrome = M.chrome, dark = new THREE.MeshStandardMaterial({ color: 0x2a2724, roughness: 0.6, metalness: 0.7 });
    const skin = new THREE.MeshStandardMaterial({ color: 0xd9a27a, roughness: 0.55, metalness: 0.35 });
    const eyeMat = this.eyeMat = new THREE.MeshStandardMaterial({ color: 0x101010, emissive: 0x6fd0ff, emissiveIntensity: 1.2 });
    this.root = new THREE.Group(); g.scene.add(this.root);
    const S = 1; // metres
    // hips
    this.hips = new THREE.Group(); this.hips.position.y = 3.9; this.root.add(this.hips);
    bake(this.hips, p => { box(p, 2.2, 0.8, 1.3, blue, 0, 0, 0); box(p, 2.4, 0.25, 1.4, dark, 0, 0.45, 0); });
    // legs: hip → thigh → knee → shin → ankle → foot
    this.legs = [-1, 1].map(s => {
      const hip = new THREE.Group(); hip.position.set(s * 0.75, -0.2, 0); this.hips.add(hip);
      bake(hip, p => { sph(p, 0.45, steel, 0, 0, 0); cyl(p, 0.36, 0.3, 1.7, blue, 0, -0.95, 0); });
      const knee = new THREE.Group(); knee.position.y = -1.85; hip.add(knee);
      bake(knee, p => { sph(p, 0.38, chrome, 0, 0, 0); cyl(p, 0.3, 0.24, 1.6, steel, 0, -0.85, 0); for (let k = 0; k < 3; k++) cyl(p, 0.31, 0.31, 0.06, dark, 0, -0.4 - k * 0.45, 0); });
      const ankle = new THREE.Group(); ankle.position.y = -1.75; knee.add(ankle);
      bake(ankle, p => { sph(p, 0.26, chrome, 0, 0, 0); box(p, 0.9, 0.36, 1.55, dark, 0, -0.18, 0.25); box(p, 0.95, 0.12, 0.4, red, 0, -0.04, 0.85); });
      return { s, hip, knee, ankle, planted: true };
    });
    // torso (Gérard's red checked shirt → red panels, blue overall straps)
    this.torso = new THREE.Group(); this.torso.position.y = 0.4; this.hips.add(this.torso);
    bake(this.torso, p => {
      box(p, 2.6, 2.4, 1.6, red, 0, 1.3, 0);
      box(p, 2.2, 1.6, 0.2, blue, 0, 0.9, 0.82);                       // bib
      for (const x of [-0.75, 0.75]) box(p, 0.3, 1.3, 0.2, blue, x, 2.1, 0.82); // straps
      for (const x of [-0.75, 0.75]) cyl(p, 0.1, 0.1, 0.08, chrome, x, 1.5, 0.94, Math.PI / 2);
      // chest gauge + vents + exhaust pipes
      cyl(p, 0.32, 0.32, 0.1, chrome, 0.55, 0.95, 0.95, Math.PI / 2, 0, 0, 24);
      for (let k = 0; k < 4; k++) box(p, 0.7, 0.07, 0.05, dark, -0.5, 0.6 + k * 0.16, 0.95);
      for (const x of [-0.7, 0.7]) cyl(p, 0.14, 0.14, 1.0, chrome, x, 2.7, -0.7);
      sph(p, 0.55, steel, 0, 2.55, 0, 1.3, 0.5, 1);
    });
    this.gauge = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.26, 0.02), new THREE.MeshBasicMaterial({ color: 0xc8281c })); this.gauge.position.set(0.55, 0.95, 1.02); this.torso.add(this.gauge);
    this.puffT = 0;
    // head: Gérard's face as a tin head (cap, nose, moustache, glowing eyes)
    this.head = new THREE.Group(); this.head.position.y = 2.85; this.torso.add(this.head);
    bake(this.head, p => {
      cyl(p, 0.28, 0.32, 0.4, steel, 0, 0.2, 0);
      box(p, 1.25, 1.15, 1.15, skin, 0, 0.95, 0);
      sph(p, 0.18, skin, 0, 0.85, 0.66, 1, 1, 1.2);                       // nose
      for (let k = 0; k < 9; k++) box(p, 0.09, 0.22, 0.1, dark, -0.36 + k * 0.09, 0.62 - Math.abs(k - 4) * 0.025, 0.6); // moustache bristles
      box(p, 0.85, 0.08, 0.12, dark, 0, 0.6, 0.6);
      sph(p, 0.72, red, 0, 1.52, 0, 1, 0.45, 1);                            // cap
      box(p, 1.0, 0.08, 0.6, red, 0, 1.5, 0.75);                            // visor
      for (const x of [-0.65, 0.65]) cyl(p, 0.2, 0.2, 0.12, chrome, x, 0.95, 0, 0, 0, Math.PI / 2); // ear bolts
      cyl(p, 0.03, 0.03, 0.8, chrome, 0.3, 2.0, -0.2);
    });
    this.eyes = [-0.27, 0.27].map(x => { const e = new THREE.Mesh(new THREE.SphereGeometry(0.14, 16, 10), eyeMat); e.position.set(x, 1.05, 0.58); this.head.add(e); return e; });
    this.bulb = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), new THREE.MeshStandardMaterial({ color: 0x400000, emissive: 0xff3020, emissiveIntensity: 2 })); this.bulb.position.set(0.3, 2.42, -0.2); this.head.add(this.bulb);
    // arms holding a giant shovel
    this.arms = [-1, 1].map(s => {
      const sh = new THREE.Group(); sh.position.set(s * 1.55, 2.2, 0); this.torso.add(sh);
      bake(sh, p => { sph(p, 0.42, steel, 0, 0, 0); cyl(p, 0.26, 0.22, 1.5, red, 0, -0.85, 0); });
      const el = new THREE.Group(); el.position.y = -1.65; sh.add(el);
      bake(el, p => { sph(p, 0.28, chrome, 0, 0, 0); cyl(p, 0.22, 0.2, 1.4, steel, 0, -0.75, 0); box(p, 0.45, 0.4, 0.45, dark, 0, -1.55, 0); });
      return { s, sh, el };
    });
    // shovel: handle + blade, held in front between the hands
    this.shovel = new THREE.Group(); this.torso.add(this.shovel);
    bake(this.shovel, p => {
      cyl(p, 0.09, 0.09, 4.6, M.wood, 0, 0, 0, Math.PI / 2);
      box(p, 1.9, 0.12, 1.7, steel, 0, -0.18, 2.95); box(p, 1.9, 0.6, 0.12, steel, 0, 0.1, 2.1); for (const x of [-0.95, 0.95]) box(p, 0.12, 0.5, 1.7, steel, x, 0.05, 2.95);
    });
    // its load (a heap of potatoes on the blade)
    this.heap = new THREE.Mesh(new THREE.SphereGeometry(0.85, 18, 10, 0, TAU, 0, Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xd2a050, roughness: 0.95 }));
    this.heap.scale.set(1, 0.55, 0.95); this.heap.position.set(0, -0.1, 2.95); this.heap.visible = false; this.shovel.add(this.heap);
    this.root.traverse(o => { if (o.isMesh) o.castShadow = true; });
    this.bubble = new Bubble(g.scene);
    // locomotion state
    this.pos = new THREE.Vector3(DOCK.x, 0, DOCK.z); this.yaw = Math.PI / 2; this.phase = 0; this.speed = 0;
    this.state = 'idle'; this.t = 0; this.target = new THREE.Vector3(); this.r = rng(77); this.bob = 0; this.lean = 0; this.scoop = 0;
    this.col = { x: this.pos.x, z: this.pos.z, r: 1.7 }; g.colliders.push(this.col);
    this.root.visible = false; this.level = 0; this.talkT = 6;
  }
  setLevel(l) { this.level = l; this.root.visible = l > 0; if (l && this.state === 'idle') { this.state = 'out'; this._pick(); } }
  stats() { return [null, { n: 260, v: 2.3 }, { n: 620, v: 3.2 }, { n: 1500, v: 4.2 }][this.level]; }
  _pick() {
    // a harvest spot out in the dunes, reachable without crossing the jar or the shop
    for (let k = 0; k < 40; k++) {
      const a = this.r() * TAU, d = 18 + this.r() * 18, x = Math.cos(a) * d, z = Math.sin(a) * d;
      if (Math.abs(x) > 38 || Math.abs(z) > 38) continue;
      if (Math.abs(x - SHOP.x) < 7 && Math.abs(z - SHOP.z) < 6) continue;
      if (Math.abs(x - CATA.x) < 6 && Math.abs(z - CATA.z) < 6) continue;
      { const cx2 = CATA.x - DOCK.x, cz2 = CATA.z - DOCK.z, bx2 = x - DOCK.x, bz2 = z - DOCK.z, t2 = clamp((cx2 * bx2 + cz2 * bz2) / (bx2 * bx2 + bz2 * bz2), 0, 1); if (Math.hypot(DOCK.x + bx2 * t2 - CATA.x, DOCK.z + bz2 * t2 - CATA.z) < 6) continue; }
      // distance from the jar centre to the walking segment
      const ax = DOCK.x, az = DOCK.z, bx = x - ax, bz = z - az, t = clamp(-(ax * bx + az * bz) / (bx * bx + bz * bz), 0, 1), cx = ax + bx * t, cz = az + bz * t;
      if (Math.hypot(cx, cz) < 15) continue;
      const sx = SHOP.x - ax, sz = SHOP.z - az, ts = clamp((sx * bx + sz * bz) / (bx * bx + bz * bz), 0, 1); if (Math.hypot(ax + bx * ts - SHOP.x, az + bz * ts - SHOP.z) < 5) continue;
      this.target.set(x, 0, z); return;
    }
    this.target.set(DOCK.x - 14, 0, DOCK.z - 10);
  }
  say(t) { this.head.getWorldPosition(_v); this.bubble.show(t, 1.4, 'Gérobot'); if (this.near) audio.speak(t, _v, 150, 'square'); }
  update(dt, near) {
    if (!this.level) return;
    const g = this.g, st = this.stats(); this.near = near; this.t += dt;
    // ---- brain ----
    let want = 0;
    if (this.state === 'out' || this.state === 'back') {
      const tgt = this.state === 'out' ? this.target : _w.set(DOCK.x, 0, DOCK.z);
      const dx = tgt.x - this.pos.x, dz = tgt.z - this.pos.z, d = Math.hypot(dx, dz);
      const yawT = Math.atan2(dx, dz); this.yaw = dampAngle(this.yaw, yawT, 2.2, dt);
      want = d > 0.6 ? st.v * clamp(d / 3, 0.3, 1) : 0;
      if (d < 0.7) {
        if (this.state === 'out') { this.state = 'scoop'; this.t = 0; }
        else { this.state = 'dump'; this.t = 0; }
      }
    } else if (this.state === 'scoop') {
      // bend, bite into the potatoes, lift the heavy shovel
      const k = this.t;
      this.scoop = k < 1.1 ? smoother(k / 1.1) : k < 2.0 ? 1 : 1 - smoother((k - 2.0) / 1.2);
      if (k > 1.0 && !this.bit) { this.bit = true; this._bite(); }
      if (k > 3.3) { this.bit = false; this.state = 'back'; this.t = 0; this.heap.visible = true; if (Math.random() < 0.5) this.say(['BIP. PELLETÉE. OPTIMALE.', 'PATATES. DÉTECTÉES. MIAM.', 'JE SUIS. GÉRARD. EN MIEUX.'][(Math.random() * 3) | 0]); }
    } else if (this.state === 'dump') {
      const yawT = Math.atan2(BIN.x - this.pos.x, BIN.z - this.pos.z); this.yaw = dampAngle(this.yaw, yawT, 3, dt);
      const k = this.t;
      this.scoop = k < 0.8 ? -smoother(k / 0.8) * 0.8 : k < 2.2 ? -0.8 : -0.8 * (1 - smoother((k - 2.2) / 0.8));
      if (k > 0.8 && !this.poured) { this.poured = true; this._pour(st); }
      if (k > 3.1) { this.poured = false; this.state = 'out'; this.t = 0; this._pick(); }
    }
    // ---- locomotion ----
    this.speed = damp(this.speed, want, 3, dt);
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    this.pos.x += fx * this.speed * dt; this.pos.z += fz * this.speed * dt;
    const stride = 3.0, prev = this.phase;
    this.phase += (this.speed / stride) * TAU * dt;
    const walk = clamp(this.speed / 1.2, 0, 1), ph = this.phase;
    // footfalls: craters in the potato sea + stomp + dust
    for (const L of this.legs) {
      const a = ph + (L.s > 0 ? Math.PI : 0), pa = prev + (L.s > 0 ? Math.PI : 0);
      if (walk > 0.2 && Math.floor(a / TAU + 0.25) !== Math.floor(pa / TAU + 0.25)) this._step(L);
    }
    const gy = ground(this.pos.x, this.pos.z);
    this.root.position.set(this.pos.x, gy - 0.15 + (this.dropY || 0), this.pos.z); this.root.rotation.y = this.yaw;
    this.col.x = this.pos.x; this.col.z = this.pos.z;
    // body: bob on each step, sway side to side, lean into the walk; scoop bends forward
    this.hips.position.y = 3.9 - Math.abs(Math.cos(ph)) * 0.22 * walk - Math.max(0, this.scoop) * 0.7;
    this.hips.rotation.z = Math.sin(ph) * 0.05 * walk;
    this.torso.rotation.x = 0.06 * walk + Math.max(0, this.scoop) * 0.62 + Math.min(0, this.scoop) * -0.25;
    this.torso.rotation.y = -Math.sin(ph) * 0.08 * walk;
    for (const L of this.legs) {
      const a = ph + (L.s > 0 ? Math.PI : 0);
      L.hip.rotation.x = -Math.sin(a) * 0.42 * walk - Math.max(0, this.scoop) * 0.55;
      L.knee.rotation.x = Math.max(0, Math.cos(a)) * 0.85 * walk + Math.max(0, this.scoop) * 0.9;
      L.ankle.rotation.x = -L.hip.rotation.x - L.knee.rotation.x;
    }
    for (const A of this.arms) {
      const sw = Math.sin(ph + (A.s > 0 ? 0 : Math.PI)) * 0.12 * walk;
      A.sh.rotation.x = -0.75 - this.scoop * 0.45 + sw; A.sh.rotation.z = A.s * 0.12;
      A.el.rotation.x = -0.9 + this.scoop * 0.2;
    }
    // the shovel follows the hands
    this.shovel.position.set(0, 0.25 - this.scoop * 0.5, 1.6 + this.scoop * 0.2);
    this.shovel.rotation.x = 0.15 + this.scoop * 0.75 + (this.state === 'dump' ? Math.min(0, this.scoop) * 0.9 : 0);
    this.head.rotation.y = Math.sin(this.g.t * 0.4) * 0.25 * (1 - walk); this.head.rotation.x = -Math.max(0, this.scoop) * 0.3;
    this.gauge.rotation.z = Math.sin(this.g.t * 3) * 0.6 * walk + 0.3;
    this.eyeMat.emissiveIntensity = 1 + Math.sin(this.g.t * 4) * 0.25;
    // exhaust puffs from the back pipes
    this.puffT -= dt; if (this.puffT <= 0 && near) { this.puffT = 0.25 + (1 - walk) * 0.5; this.torso.localToWorld(_v.set(0.7 * (Math.random() < 0.5 ? -1 : 1), 3.3, -0.7)); g.fx.soft.emit(_v.x, _v.y, _v.z, 0, 1.2, 0, 1.6, 0.35, 1.5, -0.2, 1, 0.45, 0.42, 0.4, 0.4); }
    this.head.getWorldPosition(_v); _v.y += 1.9; this.bubble.update(dt, _v, g.camera);
    this.talkT -= dt; if (this.talkT <= 0) { this.talkT = 30 + Math.random() * 40; if (near && this.state === 'out') this.say(['BIP BOUP. JE MARCHE.', 'GÉRARD. EST. MON. PAPA.', 'ATTENTION. GROS. PIEDS.'][(Math.random() * 3) | 0]); }
  }
  _step(L) {
    const g = this.g, x = this.pos.x + Math.cos(this.yaw) * 0.75 * L.s, z = this.pos.z - Math.sin(this.yaw) * 0.75 * L.s;
    digMap.dig(x, z, 0.12, 0.75);
    if (this.near) {
      const p = _v.set(x, ground(x, z), z); audio.stomp(p, 1); g.fx.dirt(x, p.y, z, 8, 1.3); g.fx.dust(x, p.y, z, 4);
      const d = g.camera.position.distanceTo(p); if (d < 30) g.shake(clamp(0.35 - d / 90, 0.02, 0.3));
    }
  }
  _bite() {
    const g = this.g; this.shovel.localToWorld(_v.set(0, 0, 2.95)); const x = _v.x, z = _v.z;
    digMap.dig(x, z, 0.45, 1.5); g.fx.dirt(x, ground(x, z), z, 26, 2.2); if (this.near) { audio.thud('potato', _v, 6); audio.servo(_v); }
    for (let k = 0; k < 14; k++) { const a = Math.random() * TAU, r = 1 + Math.random() * 3; this.fly.add(_w.set(x + Math.cos(a) * r, ground(x, z), z + Math.sin(a) * r), _v, 0.5 + Math.random() * 0.3, 1 + Math.random(), 1.2); }
  }
  _pour(st) {
    const g = this.g; this.heap.visible = false; this.shovel.localToWorld(_v.set(0, 0, 3.4)); const from = _v.clone();
    let first = true;
    for (let k = 0; k < 40; k++) this.fly.add(from.clone().add(_w.set((Math.random() - 0.5) * 1.4, Math.random() * 0.4, (Math.random() - 0.5) * 1.4)), _u.set(BIN.x + (Math.random() - 0.5) * 1.2, BIN.h + 0.2, BIN.z + (Math.random() - 0.5) * 1.2), 0.45 + k * 0.025, 0.4, 1.2, () => { if (first) { first = false; deliver(g, st.n, new THREE.Vector3(BIN.x, BIN.h + 1.5, BIN.z), 'robot'); audio.thud('wood', { x: BIN.x, y: BIN.h, z: BIN.z }, 5); g.fx.coinBurst(BIN.x, BIN.h + 0.5, BIN.z, 6); } });
    if (this.near) audio.servo(from);
  }
}

// =====================================================================================
// 🎈 LE DIRIGEABLE-FILET — potato airship: trawls the dunes, drops the haul into the jar
// =====================================================================================
class Blimp {
  constructor(g, fly) {
    this.g = g; this.fly = fly; const M = g.M;
    this.root = new THREE.Group(); g.scene.add(this.root);
    this.body = new THREE.Group(); this.root.add(this.body);
    // the envelope: a lumpy potato (same sculptor as the moon), with seams and patches
    const env = new THREE.Mesh(potatoGeo(33, 72), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }));
    env.scale.set(6.2, 2.6, 2.6); env.rotation.y = Math.PI / 2; env.castShadow = true; this.body.add(env);
    bake(this.body, p => {
      // gondola: a wooden cabin with windows and a striped awning
      box(p, 1.6, 1.0, 3.4, M.woodDark, 0, -3.4, 0); box(p, 1.7, 0.12, 3.6, M.paintRed, 0, -2.85, 0);
      for (const z of [-1.1, 0, 1.1]) for (const x of [-0.81, 0.81]) box(p, 0.04, 0.4, 0.6, M.paintCream, x, -3.3, z);
      for (const [x, z] of [[-0.6, -1.4], [0.6, -1.4], [-0.6, 1.4], [0.6, 1.4]]) cyl(p, 0.04, 0.04, 1.3, M.metal, x, -2.5, z);
      // tail fins
      for (const [rx, rz] of [[0, 0], [0, Math.PI / 2], [0, Math.PI], [0, -Math.PI / 2]]) { const f = box(p, 0.1, 1.9, 1.6, M.paintRed, 0, 0, -6.4, rx, 0, rz); f.position.set(Math.sin(rz) * -1.3, Math.cos(rz) * 1.3, -6.4); }
      // engine pods
      for (const s of [-1, 1]) { cyl(p, 0.35, 0.3, 1.2, M.paintGrey, s * 1.4, -2.6, -1.2, Math.PI / 2); cyl(p, 0.04, 0.04, 1.4, M.metal, s * 0.9, -2.6, -1.2, 0, 0, Math.PI / 2); }
      // banner
      box(p, 0.06, 1.0, 5.5, M.paintCream, 2.45, 0.2, 0.4);
    });
    // banner text
    const tex = new THREE.CanvasTexture((() => { const c = document.createElement('canvas'); c.width = 1024; c.height = 192; const x = c.getContext('2d'); x.fillStyle = '#f3e6c6'; x.fillRect(0, 0, 1024, 192); x.fillStyle = '#c8281c'; x.font = '120px Luck, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('GÉRARD AIRLINES', 512, 104); return c; })()); tex.colorSpace = THREE.SRGBColorSpace;
    for (const s of [-1, 1]) { const b = new THREE.Mesh(new THREE.PlaneGeometry(5.4, 0.95), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7 })); b.position.set(s * 2.49, 0.2, 0.4); b.rotation.y = s * Math.PI / 2; this.body.add(b); }
    // propellers
    this.props = [-1, 1].map(s => { const pr = new THREE.Group(); pr.position.set(s * 1.4, -2.6, -1.85); this.body.add(pr); for (let k = 0; k < 3; k++) { const bl = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.3, 0.04), M.woodDark); bl.rotation.z = k * TAU / 3; pr.add(bl); } return pr; });
    // the net: a bag hanging under the gondola on ropes; it swells as it fills
    this.netG = new THREE.Group(); this.netG.position.y = -4.2; this.body.add(this.netG);
    const netTex = new THREE.CanvasTexture((() => { const c = document.createElement('canvas'); c.width = c.height = 128; const x = c.getContext('2d'); x.clearRect(0, 0, 128, 128); x.strokeStyle = '#5a3a1a'; x.lineWidth = 7; for (let k = 0; k <= 128; k += 32) { x.beginPath(); x.moveTo(k, 0); x.lineTo(k, 128); x.stroke(); x.beginPath(); x.moveTo(0, k); x.lineTo(128, k); x.stroke(); } return c; })());
    netTex.wrapS = netTex.wrapT = THREE.RepeatWrapping; netTex.repeat.set(10, 5);
    this.net = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12, 0, TAU, Math.PI * 0.35, Math.PI * 0.65), new THREE.MeshStandardMaterial({ map: netTex, transparent: true, alphaTest: 0.3, side: THREE.DoubleSide, roughness: 1 }));
    this.net.position.y = -2.6; this.netG.add(this.net);
    this.load = new THREE.Mesh(new THREE.SphereGeometry(0.95, 18, 10), new THREE.MeshStandardMaterial({ color: 0xd2a050, roughness: 0.95 })); this.load.position.y = -2.6; this.netG.add(this.load);
    const rl = []; for (let k = 0; k < 8; k++) { const a = k / 8 * TAU; rl.push(0, 0.3, 0, Math.cos(a) * 1.3, -2.2, Math.sin(a) * 1.3); }
    const rg = new THREE.BufferGeometry(); rg.setAttribute('position', new THREE.Float32BufferAttribute(rl, 3)); this.netRopes = new THREE.LineSegments(rg, new THREE.LineBasicMaterial({ color: 0x3a2a1a })); this.netG.add(this.netRopes);
    this.root.traverse(o => { if (o.isMesh) o.castShadow = true; });
    // flight state
    this.pos = new THREE.Vector3(-30, 14, 10); this.vel = new THREE.Vector3(); this.heading = 0; this.bank = 0; this.pitch = 0;
    this.state = 'trawl'; this.fill = 0; this.t = 0; this.ang = 2.4; this.digT = 0; this.drop = 0;
    this.root.visible = false; this.level = 0;
  }
  setLevel(l) { this.level = l; this.root.visible = l > 0; }
  stats() { return [null, { n: 900, lap: 0.13 }, { n: 2200, lap: 0.16 }, { n: 5500, lap: 0.19 }][this.level]; }
  update(dt, near) {
    if (!this.level) return;
    const g = this.g, st = this.stats(); this.t += dt;
    const R = 31, tgt = _w;
    if (this.state === 'trawl') {
      // circle the jar low over the dunes; the net drags in the potatoes
      this.ang += st.lap * dt; tgt.set(Math.cos(this.ang) * R, 0, Math.sin(this.ang) * R); tgt.y = ground(tgt.x, tgt.z) + 8.6;
      this.fill = Math.min(1, this.fill + dt * st.lap / (TAU * 0.75));
      this.digT -= dt;
      if (this.digT <= 0) { this.digT = 0.12; this.netG.localToWorld(_v.set(0, -3.4, 0)); const gy = ground(_v.x, _v.z); if (_v.y - gy < 1.6) { digMap.dig(_v.x, _v.z, 0.05, 1.3); if (near) { g.fx.dirt(_v.x, gy, _v.z, 5, 1.4); if (Math.random() < 0.3) audio.pickup(_v, 0.6); } } }
      if (this.fill >= 1) { this.state = 'climb'; this.t = 0; }
    } else if (this.state === 'climb') {
      this.ang += st.lap * 0.5 * dt; tgt.set(Math.cos(this.ang) * R, 46, Math.sin(this.ang) * R);
      if (this.pos.y > 43) { this.state = 'cross'; this.t = 0; }
    } else if (this.state === 'cross') {
      tgt.set(JAR.x, 46, JAR.z);
      if (Math.hypot(this.pos.x - JAR.x, this.pos.z - JAR.z) < 1.5 && this.vel.length() < 1.5) { this.state = 'drop'; this.t = 0; this.dropped = false; if (near || g.camera.position.y > 20) audio.ui('open'); }
    } else if (this.state === 'drop') {
      tgt.set(JAR.x, 46, JAR.z);
      // the net opens: a stream of potatoes pours 15 m down into the jar
      this.drop = smoother(clamp(this.t / 0.8, 0, 1));
      if (this.t > 0.4 && this.t < 3.2) {
        this.fill = Math.max(0, 1 - (this.t - 0.4) / 2.8);
        this.netG.localToWorld(_v.set(0, -3.2, 0));
        for (let k = 0; k < 6; k++) this.fly.add(_v.clone().add(_u.set((Math.random() - 0.5) * 1.2, 0, (Math.random() - 0.5) * 1.2)), _u.set(JAR.x + (Math.random() - 0.5) * 6, g.machine.fillTop + 0.2, JAR.z + (Math.random() - 0.5) * 6), 1.1 + Math.random() * 0.3, -0.5, 1.2);
        if (!this.dropped && this.t > 1.3) { this.dropped = true; deliver(g, st.n, JAR_MOUTH.clone().setY(JAR.rim + 3), 'blimp'); g.fx.dirt(JAR.x, g.machine.fillTop + 0.2, JAR.z, 26, 2.5); }
      }
      if (this.t > 3.8) { this.state = 'down'; this.t = 0; this.drop = 0; }
    } else if (this.state === 'down') {
      tgt.set(Math.cos(this.ang) * R, 18, Math.sin(this.ang) * R);
      if (_v.set(this.pos.x - tgt.x, 0, this.pos.z - tgt.z).length() < 4) { this.state = 'trawl'; this.fill = 0; }
    }
    // ---- flight: seek the target with inertia, bank into turns, pitch with climbs ----
    const dx = tgt.x - this.pos.x, dy = tgt.y - this.pos.y, dz = tgt.z - this.pos.z, dist = Math.hypot(dx, dz);
    const maxV = this.state === 'trawl' ? 7 : 9, slow = this.state === 'cross' || this.state === 'drop' ? clamp(dist / 12, 0, 1) : 1;
    _v.set(dx, 0, dz).normalize().multiplyScalar(dist > 0.3 ? maxV * slow : 0);
    this.vel.x = damp(this.vel.x, _v.x, 0.8, dt); this.vel.z = damp(this.vel.z, _v.z, 0.8, dt); this.vel.y = damp(this.vel.y, clamp(dy * 0.6, -4, 5), 0.9, dt);
    // stay clear of the jar tower while low
    const rj = Math.hypot(this.pos.x, this.pos.z); if (this.pos.y < 40 && rj < 17) { this.vel.x += this.pos.x / rj * dt * 6; this.vel.z += this.pos.z / rj * dt * 6; }
    this.pos.addScaledVector(this.vel, dt);
    const sp = Math.hypot(this.vel.x, this.vel.z);
    if (sp > 0.4) { const h = Math.atan2(this.vel.x, this.vel.z), prev = this.heading; this.heading = dampAngle(this.heading, h, 1.4, dt); let dh = this.heading - prev; dh = Math.atan2(Math.sin(dh), Math.cos(dh)); this.bank = damp(this.bank, clamp(-dh / dt * 0.35, -0.3, 0.3), 2, dt); }
    this.pitch = damp(this.pitch, clamp(-this.vel.y * 0.04, -0.2, 0.2), 2, dt);
    this.root.position.copy(this.pos); this.root.position.y += Math.sin(g.t * 0.8) * 0.25;
    this.root.rotation.set(0, this.heading, 0); this.body.rotation.set(this.pitch, 0, this.bank);
    // net hangs under its own inertia, swells with the catch, opens at the drop
    this.netG.rotation.x = damp(this.netG.rotation.x, clamp(sp * 0.035, 0, 0.4), 2, dt);
    const f = this.fill; this.net.scale.set(0.8 + f * 0.9, 0.8 + f * 1.0 - this.drop * 0.5, 0.8 + f * 0.9); this.load.visible = f > 0.05; this.load.scale.setScalar(0.2 + f * 1.25); this.load.position.y = -2.6 - f * 0.4 - this.drop * 1.5;
    for (const pr of this.props) pr.rotation.z += dt * (14 + sp * 3);
    if (near && Math.random() < dt * 8) audio.propeller(this.pos);
  }
}

// =====================================================================================
export class Machines {
  constructor(g) {
    this.g = g; this.fly = new Flyers(g.scene);
    this.cata = new Catapult(g, this.fly); this.robot = new Gerobot(g, this.fly); this.blimp = new Blimp(g, this.fly);
    this.list = [this.cata, this.robot, this.blimp];
    this.apply();
  }
  apply() { const g = this.g; this.cata.setLevel(g.level('catapult')); this.robot.setLevel(g.level('robot')); this.blimp.setLevel(g.level('blimp')); }
  update(dt) {
    const c = this.g.camera.position;
    for (const m of this.list) { if (!m.level) continue; const p = m.root.position; m.update(dt, Math.hypot(p.x - c.x, p.z - c.z) < 60); }
    this.fly.update(dt);
  }
  // a showcase framing for the purchase cinematic
  showcase(id) { return { catapult: this.cata, robot: this.robot, blimp: this.blimp }[id]; }
}
