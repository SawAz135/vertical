import * as THREE from 'three';
import { audio } from '../audio/audio.js';
import { clamp, smooth, smoother, easeOutBack, easeInCubic, easeOutCubic, TAU, rng } from '../core/util.js';
import { canvasTex, textCanvas } from '../gfx/textures.js';
import { FORM, SPEED, GAP, drawItem, itemColor, newItem } from './belts.js';
import { ground } from '../world/field.js';

// =====================================================================================
// LES MACHINES DE TAPIS — bolted onto a belt by the player. Every machine is a little
// choreographed show (anticipation → action → impact → overshoot → settle):
//   🧽 Laveuse à brosses   two counter-rotating nylon brushes + spray bar, potatoes roll through
//   🔪 Coupe-frites        cast-iron press: wind-up, SLAM through a blade grid, the sticks burst
//                          out and gather into a bundle; flywheel + piston follow the stroke
//   ♨️ Grand four          stainless monster straddling the belt: fries arc up into hanging
//                          baskets (the friteuses you install), dunk into bubbling oil, turn
//                          golden, get shaken, tipped back onto the belt
//   🧂 Salière géante      a 1 m glass shaker on a gantry: lean back, three hard shakes, grains
//   🍟 Emballeuse          paper roll → a mandrel spins a striped cone, a scoop arm pours the fries
//   🥫 Canon à sauce       two swivel turrets aim, squash their bottles, ketchup then mayo arcs
// Local frame of a station: x along the belt (flow direction), y up from the belt surface,
// z across. Items inside are drawn by the station itself through the shared instanced renderer.
// =====================================================================================
export const INFO = {
  belt: { name: 'Tapis roulant', short: 'Tapis', icon: '🛤️' },
  hopper: { name: 'Trémie automatique', short: 'Auto', icon: '🏗️', L: 1.4 },
  washer: { name: 'Laveuse à brosses', short: 'Laveuse', icon: '🧽', L: 1.6 },
  cutter: { name: 'Coupe-frites', short: 'Coupe', icon: '🔪', L: 1.5 },
  oven: { name: 'Grand four', short: 'Four', icon: '♨️', L: 3.0 },
  fryer: { name: 'Friteuse', short: 'Friteuse', icon: '🧺' },
  salt: { name: 'Salière géante', short: 'Sel', icon: '🧂', L: 1.3 },
  packer: { name: 'Emballeuse à cornets', short: 'Cornets', icon: '🍟', L: 2.0 },
  sauce: { name: 'Canon à sauce', short: 'Sauce', icon: '🥫', L: 1.4 },
};
const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _e = new THREE.Euler(), _c = new THREE.Color();
const ph = (t, a, b) => clamp((t - a) / (b - a), 0, 1);

// ---------- shared materials ----------
let MATS = null;
function mats(g) {
  if (MATS) return MATS;
  const S = (c, r = 0.4, m = 0.5, extra = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: r, metalness: m, ...extra });
  const stripes = canvasTex(textCanvas(128, 32, (x, w, h) => { for (let k = 0; k < 8; k++) { x.fillStyle = k % 2 ? '#1c1a18' : '#f2c230'; x.beginPath(); x.moveTo(k * 20 - 10, h); x.lineTo(k * 20 + 10, 0); x.lineTo(k * 20 + 30, 0); x.lineTo(k * 20 + 10, h); x.fill(); } }));
  const paperTex = canvasTex(textCanvas(128, 64, (x, w, h) => { x.fillStyle = '#f6f0e2'; x.fillRect(0, 0, w, h); x.fillStyle = '#d32a1c'; for (let k = 0; k < 8; k += 2) x.fillRect(k * 16, 0, 16, h); }));
  const oil = new THREE.ShaderMaterial({
    uniforms: { uT: { value: 0 }, uHeat: { value: 0 } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `uniform float uT, uHeat; varying vec2 vUv;
      float h(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
      void main(){
        vec2 p = vUv * 7.0; vec2 i = floor(p), f = fract(p); float b = 0.0;
        for (int y=-1;y<=1;y++) for (int x=-1;x<=1;x++){ vec2 o = vec2(x,y); float r = h(i+o); float ph = fract(uT*(0.6+r*1.4)+r*7.0);
          vec2 c = o + vec2(h(i+o+3.1), h(i+o+7.7)) - f; float d = length(c); float rad = 0.12 + 0.3*ph; b += smoothstep(0.06, 0.0, abs(d-rad)) * (1.0-ph) * step(r, uHeat); }
        vec3 cold = vec3(0.28,0.18,0.05), hot = vec3(0.95,0.62,0.12);
        vec3 col = mix(cold, hot, uHeat) + b * vec3(1.0,0.85,0.45) * 0.8;
        col *= 0.85 + 0.15 * sin(vUv.x*20.0 + uT*3.0) * sin(vUv.y*17.0 - uT*2.3);
        gl_FragColor = vec4(col, 1.0);
      }` });
  const brushed = canvasTex(textCanvas(256, 256, (x, w, h) => {
    x.fillStyle = '#c9cdd1'; x.fillRect(0, 0, w, h);
    for (let k = 0; k < 1400; k++) { const y = Math.random() * h, l = 20 + Math.random() * 120, a = Math.random() * 0.09; x.fillStyle = Math.random() < 0.5 ? `rgba(255,255,255,${a})` : `rgba(40,44,50,${a})`; x.fillRect(Math.random() * w - 20, y, l, 1); }
    x.strokeStyle = 'rgba(30,32,36,.35)'; x.lineWidth = 2; x.strokeRect(1, 1, w - 2, h - 2); // panel seams
    x.fillStyle = 'rgba(30,32,36,.45)'; for (const [px, py] of [[10, 10], [w - 10, 10], [10, h - 10], [w - 10, h - 10], [w / 2, 10], [w / 2, h - 10]]) { x.beginPath(); x.arc(px, py, 3.2, 0, 7); x.fill(); }
    x.fillStyle = 'rgba(255,255,255,.5)'; for (const [px, py] of [[9, 9], [w - 11, 9], [9, h - 11], [w - 11, h - 11], [w / 2 - 1, 9], [w / 2 - 1, h - 11]]) { x.beginPath(); x.arc(px, py, 1.2, 0, 7); x.fill(); }
  }));
  const paint = canvasTex(textCanvas(128, 128, (x, w, h) => {
    x.fillStyle = '#ffffff'; x.fillRect(0, 0, w, h);
    for (let k = 0; k < 260; k++) { x.fillStyle = `rgba(${Math.random() < 0.7 ? '60,50,40' : '255,255,255'},${Math.random() * 0.07})`; const r = 1 + Math.random() * 5; x.beginPath(); x.arc(Math.random() * w, Math.random() * h, r, 0, 7); x.fill(); }
    x.fillStyle = 'rgba(70,60,50,.18)'; x.fillRect(0, h - 6, w, 6);
  }));
  const P = (c, r, m) => new THREE.MeshStandardMaterial({ color: c, roughness: r, metalness: m, map: paint });
  MATS = {
    steel: new THREE.MeshStandardMaterial({ color: 0xffffff, map: brushed, roughness: 0.32, metalness: 0.8 }), steelDark: S(0x4a4d52, 0.45, 0.7), iron: S(0x2c2a28, 0.6, 0.6), red: P(0xb8321f, 0.42, 0.3), yellow: P(0xe6ac2c, 0.42, 0.3), blue: P(0x2d5a8a, 0.42, 0.35),
    chrome: g.M.chrome, brass: g.M.brass, rubber: S(0x18181a, 0.9, 0), wood: g.M.wood,
    glass: new THREE.MeshStandardMaterial({ color: 0xcfe2e6, roughness: 0.05, metalness: 0, transparent: true, opacity: 0.32, depthWrite: false }),
    salt: S(0xf1eee6, 0.9, 0), water: new THREE.MeshStandardMaterial({ color: 0x5aa6d6, roughness: 0.1, transparent: true, opacity: 0.6 }),
    stripes: new THREE.MeshStandardMaterial({ map: stripes, roughness: 0.5 }),
    paper: new THREE.MeshStandardMaterial({ map: paperTex, roughness: 0.85, side: THREE.DoubleSide }),
    glow: new THREE.MeshStandardMaterial({ color: 0x220800, emissive: 0xff7a1e, emissiveIntensity: 1.4 }),
    lampR: new THREE.MeshStandardMaterial({ color: 0x300000, emissive: 0xff2a10, emissiveIntensity: 0 }),
    lampG: new THREE.MeshStandardMaterial({ color: 0x002000, emissive: 0x3aff4a, emissiveIntensity: 0 }),
    bristleY: S(0xf2c230, 0.8, 0), bristleB: S(0x2f78c4, 0.8, 0),
    ketchup: S(0xc8241a, 0.3, 0), mayo: S(0xf2d24a, 0.3, 0), white: S(0xf4f1ea, 0.6, 0),
    oil,
  };
  return MATS;
}
// bevelled boxes: every edge catches a highlight (cached per size, shared by all stations)
const RB = new Map();
function rboxGeo(w, h, d) {
  const r = Math.min(0.035, Math.min(w, h, d) * 0.18), key = `${w.toFixed(3)}|${h.toFixed(3)}|${d.toFixed(3)}`;
  let g = RB.get(key); if (g) return g;
  if (r < 0.006) { g = new THREE.BoxGeometry(w, h, d); RB.set(key, g); return g; }
  g = new THREE.BoxGeometry(w, h, d, 3, 3, 3);
  const P = g.attributes.position, hx = w / 2 - r, hy = h / 2 - r, hz = d / 2 - r, v = new THREE.Vector3(), c = new THREE.Vector3();
  // snap the grid onto the inner box edges, then push the corner rings out by r
  for (let i = 0; i < P.count; i++) {
    v.fromBufferAttribute(P, i);
    const sx = Math.sign(v.x), sy = Math.sign(v.y), sz = Math.sign(v.z);
    const ax = Math.abs(v.x) > w / 2 - 1e-4 ? 1 : Math.abs(v.x) > w / 6 ? 0.5 : 0, ay = Math.abs(v.y) > h / 2 - 1e-4 ? 1 : Math.abs(v.y) > h / 6 ? 0.5 : 0, az = Math.abs(v.z) > d / 2 - 1e-4 ? 1 : Math.abs(v.z) > d / 6 ? 0.5 : 0;
    c.set(ax ? sx * hx : 0, ay ? sy * hy : 0, az ? sz * hz : 0);
    const o = v.set(ax === 1 ? sx : ax ? sx * 0.0001 : 0, ay === 1 ? sy : ay ? sy * 0.0001 : 0, az === 1 ? sz : az ? sz * 0.0001 : 0).normalize().multiplyScalar(r);
    P.setXYZ(i, c.x + o.x, c.y + o.y, c.z + o.z);
  }
  g.computeVertexNormals(); RB.set(key, g); return g;
}
const box = (p, w, h, d, m, x, y, z, rx = 0, ry = 0, rz = 0) => { const o = new THREE.Mesh(rboxGeo(w, h, d), m); o.position.set(x, y, z); o.rotation.set(rx, ry, rz); o.castShadow = true; o.receiveShadow = true; p.add(o); return o; };
const cyl = (p, r1, r2, h, m, x, y, z, rx = 0, ry = 0, rz = 0, seg = 18) => { const o = new THREE.Mesh(new THREE.CylinderGeometry(r1, r2, h, seg), m); o.position.set(x, y, z); o.rotation.set(rx, ry, rz); o.castShadow = true; p.add(o); return o; };
const grp = (p, x = 0, y = 0, z = 0) => { const o = new THREE.Group(); o.position.set(x, y, z); p.add(o); return o; };
function plate(text, w = 256, h = 64, bg = '#2a2a2a', fg = '#f2c230') {
  return new THREE.MeshStandardMaterial({ map: canvasTex(textCanvas(w, h, (x) => { x.fillStyle = bg; x.fillRect(0, 0, w, h); x.strokeStyle = fg; x.lineWidth = 4; x.strokeRect(5, 5, w - 10, h - 10); x.fillStyle = fg; x.font = `700 ${Math.round(h * 0.42)}px "Luck", "Arial Black", sans-serif`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(text, w / 2, h / 2 + 2); })), roughness: 0.5, metalness: 0.3 });
}

// =====================================================================================
class Station {
  constructor(sys, type, belt, s, ghost = false) {
    this.sys = sys; this.g = sys.g; this.type = type; this.belt = belt; this.s = s; this.ghost = ghost;
    this.L = INFO[type].L; this.H = 1.2; this.slots = []; this.T = 0;
    this.drop = ghost ? 0 : 2.8; this.dv = 0; this.sq = 1; this.sqv = 0;
    this.M = mats(sys.g);
    this.root = new THREE.Group(); this.body = grp(this.root); sys.scene.add(this.root);
    this.build(this.body);
  }
  get e() { return this.s - this.L / 2; }
  get x() { return this.s + this.L / 2; }
  cap() { return 1; }
  canTake() { return this.drop <= 0 && this.slots.length < this.cap(); }
  take(it) { this.slots.push({ it, t: 0, ready: false }); this.onTake?.(this.slots[this.slots.length - 1]); }
  // world placement on the (sprung) belt, plus the drop-in fall and the squash on impact
  place() {
    const b = this.belt; if (!b) return;
    b.point(this.s, 0, 0, this.root.position); b.frame(this.s, this.root.quaternion);
    if (this.drop > 0) this.root.position.y += this.drop;
    const k = this.sq; this.body.scale.set(1 + (1 - k) * 0.45, k, 1 + (1 - k) * 0.45);
    this.root.updateMatrixWorld(true);
  }
  local(x, y, z, out = new THREE.Vector3()) { return out.set(x, y, z).applyMatrix4(this.root.matrixWorld); }
  update(dt) {
    this.T += dt;
    if (this.drop > 0) {
      this.dv -= 30 * dt; this.drop += this.dv * dt;
      if (this.drop <= 0) {
        this.drop = 0; this.sqv = this.dv * 0.6; this.dv = 0;
        const p = this.local(0, 0, 0); audio.stomp(p, 0.6); audio.thud('metal', p, 5); this.g.fx.dust(p.x, p.y - 0.4, p.z, 10); this.g.shake(0.1);
        this.belt.kick(this.s, -2.4, this.L);
      }
    }
    this.sqv += ((1 - this.sq) * 320 - this.sqv * 13) * dt; this.sq += this.sqv * dt;
    this.place();
    for (const sl of this.slots) { if (!sl.ready) { sl.t += dt; if (sl.t >= this.dur(sl)) { sl.t = this.dur(sl); sl.ready = true; } } }
    this.animate(dt);
  }
  dur() { return 1; }
  tryOutput() {
    for (let i = 0; i < this.slots.length; i++) {
      const sl = this.slots[i]; if (!sl.ready) continue;
      if (!this.belt.spaceAt(this.x + 0.02)) return;
      const it = sl.it; it.s = this.x + 0.02; this.finish(it); it.pop = 0.35; it.pv = 0; this.belt.insert(it); this.slots.splice(i, 1); i--;
    }
  }
  render() {}
  dispose() { this.sys.scene.remove(this.root); this.root.traverse(o => { if (o.isMesh) o.geometry.dispose(); }); }
  // draw a belt-carried item at local x (flow) inside the station
  drawAt(R, it, x, y = 0, z = 0, scale = 1, q) {
    const p = this.local(x, (it.form === FORM.POT ? 0.075 : it.form === FORM.CONE ? 0.012 : 0.004) + y, z + it.lat * 0.3);
    drawItem(R, it, p, q || this.root.quaternion, scale);
  }
}

// =====================================================================================
// 🧽 LAVEUSE À BROSSES
// =====================================================================================
class Washer extends Station {
  build(p) {
    const M = this.M; this.H = 0.95;
    for (const z of [-0.47, 0.47]) { box(p, 1.6, 0.5, 0.05, M.steel, 0, 0.18, z); box(p, 1.6, 0.06, 0.09, M.blue, 0, 0.45, z); }
    box(p, 1.5, 0.04, 0.86, M.blue, 0, -0.26, 0);                     // drip tray
    for (const x of [-0.72, 0.72]) { for (const z of [-0.47, 0.47]) cyl(p, 0.025, 0.025, 0.4, M.steel, x, 0.62, z); box(p, 0.05, 0.05, 1.0, M.steel, x, 0.82, 0); }
    // spray bar + 5 nozzles
    cyl(p, 0.035, 0.035, 1.5, M.chrome, 0, 0.82, 0, 0, 0, Math.PI / 2);
    this.nozzles = []; for (let k = 0; k < 5; k++) { const x = -0.6 + k * 0.3; cyl(p, 0.02, 0.035, 0.08, M.brass, x, 0.76, 0); this.nozzles.push(x); }
    // water tank on the side with its level window
    cyl(p, 0.2, 0.2, 0.6, M.steel, -0.35, 0.1, -0.7, 0, 0, 0, 20); this.water = cyl(p, 0.17, 0.17, 0.4, M.water, -0.35, 0.05, -0.81, 0, 0, 0, 16); this.water.scale.z = 0.2;
    cyl(p, 0.03, 0.03, 0.5, M.chrome, -0.35, 0.52, -0.6, 0.6, 0, 0);
    // label
    const lab = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.15), plate('LAVEUSE', 256, 64, '#1f4f80', '#ffffff')); lab.position.set(0.3, 0.22, 0.5); p.add(lab);
    // the two brushes: core + 72 nylon bristles each (merged), alternating colour rings
    this.brushes = [];
    for (const x of [-0.38, 0.38]) {
      const gB = grp(p, x, 0.3, 0);
      cyl(gB, 0.07, 0.07, 0.8, M.steelDark, 0, 0, 0, Math.PI / 2);
      for (const [col, off] of [[M.bristleY, 0], [M.bristleB, 1]]) {
        const parts = [];
        for (let ring = off; ring < 12; ring += 2) for (let k = 0; k < 12; k++) { const a = k / 12 * TAU + ring * 0.3, b = new THREE.BoxGeometry(0.016, 0.17, 0.05); b.translate(0, 0.15, 0); b.rotateZ(a); b.translate(0, 0, -0.36 + ring * 0.066); parts.push(b); }
        const m = new THREE.Mesh(mergeG(parts), col); m.castShadow = true; gB.add(m);
      }
      this.brushes.push(gB);
    }
    this.spin = 2;
  }
  cap() { return 3; }
  accepts(it) { return it.form === FORM.POT && !it.w; }
  dur() { return this.L / (SPEED * 0.55); }
  finish(it) { it.w = 1; this.sys.fac.wash++; }
  animate(dt) {
    const busy = this.slots.length > 0;
    this.spin += ((busy ? 16 : 2.5) - this.spin) * Math.min(1, dt * 4);
    this.brushes[0].rotation.z -= this.spin * dt; this.brushes[1].rotation.z -= this.spin * dt * 1.08;
    for (const b of this.brushes) { const near = this.slots.some(sl => Math.abs(-this.L / 2 + this.L * sl.t / this.dur() - b.position.x) < 0.2); b.position.y += ((near ? 0.34 : 0.3) - b.position.y) * Math.min(1, dt * 12); }
    if (this.water) this.water.scale.y = 0.6 + Math.sin(this.T * 2) * 0.03;
    if (busy && !this.ghost) {
      const fx = this.g.fx.soft;
      for (const x of this.nozzles) if (Math.random() < 0.55) { const p = this.local(x, 0.72, (Math.random() - 0.5) * 0.1); _v.set((Math.random() - 0.5) * 0.6, -2.2, (Math.random() - 0.5) * 0.6).applyQuaternion(this.root.quaternion); fx.emit(p.x, p.y, p.z, _v.x, _v.y, _v.z, 0.35, 0.028, 0, 6, 0.4, 0.5, 0.74, 0.95, 0.75); }
      if (Math.random() < dt * 8) { const p = this.local((Math.random() - 0.5) * 1.2, 0.08, (Math.random() < 0.5 ? -1 : 1) * 0.3); _v.set(0, 1.4, (Math.random() - 0.5) * 2).applyQuaternion(this.root.quaternion); fx.emit(p.x, p.y, p.z, _v.x, _v.y, _v.z, 0.5, 0.03, 0, 9, 0.2, 0.55, 0.78, 0.96, 0.7); }
      if (Math.random() < dt * 3) audio.splash(this.local(0, 0.3, 0), 0.5);
    }
  }
  render(R) {
    for (const sl of this.slots) {
      const u = sl.t / this.dur(), x = -this.L / 2 + this.L * u, it = sl.it;
      it.rx += this.spin * 0.008; // tumbling under the brushes
      const wob = Math.sin(this.T * 18 + it.rot) * 0.015 * (u > 0.1 && u < 0.9 ? 1 : 0);
      const w0 = it.w; if (u > 0.5) it.w = 1; this.drawAt(R, it, x, wob + 0.01, Math.sin(this.T * 7 + it.rot) * 0.03); it.w = w0;
    }
  }
}
function mergeG(parts) { const out = []; for (const g of parts) { const n = g.index ? g.toNonIndexed() : g; out.push(n); } return mergeGeometriesLite(out); }
function mergeGeometriesLite(list) {
  let n = 0; for (const g of list) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3); let o = 0;
  for (const g of list) { pos.set(g.attributes.position.array, o * 3); nor.set(g.attributes.normal.array, o * 3); o += g.attributes.position.count; }
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); return geo;
}

// =====================================================================================
// 🔪 COUPE-FRITES — wind-up, slam, burst, gather
// =====================================================================================
class Cutter extends Station {
  build(p) {
    const M = this.M; this.H = 1.45;
    for (const z of [-0.46, 0.46]) { box(p, 0.16, 1.35, 0.14, M.red, 0, 0.55, z); box(p, 0.5, 0.12, 0.2, M.iron, 0, -0.15, z); }
    box(p, 0.36, 0.22, 1.08, M.red, 0, 1.28, 0);
    const st = box(p, 0.37, 0.08, 1.09, M.stripes, 0, 1.2, 0); st.material = M.stripes;
    cyl(p, 0.09, 0.09, 0.32, M.steelDark, 0, 1.08, 0);
    // guides on the belt (a narrow chute in, a wide mouth out)
    for (const z of [-1, 1]) { box(p, 0.5, 0.07, 0.012, M.chrome, -0.48, 0.04, z * 0.16, 0, z * 0.25, 0); box(p, 0.5, 0.07, 0.012, M.chrome, 0.5, 0.04, z * 0.26, 0, -z * 0.15, 0); }
    // the press: chrome rod + head + blade grid underneath
    const pr = this.press = grp(p, 0, 0.82, 0);
    cyl(pr, 0.045, 0.045, 0.7, M.chrome, 0, 0.35, 0);
    box(pr, 0.36, 0.07, 0.36, M.iron, 0, 0, 0); box(pr, 0.3, 0.03, 0.3, M.steel, 0, -0.045, 0);
    for (let k = -1; k <= 1; k++) { box(pr, 0.012, 0.06, 0.3, M.chrome, k * 0.075, -0.08, 0); box(pr, 0.3, 0.06, 0.012, M.chrome, 0, -0.08, k * 0.075); }
    // flywheel + crank on the side
    const fw = this.fly = grp(p, 0, 0.95, 0.62);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.045, 8, 28), M.iron); fw.add(rim);
    for (let k = 0; k < 6; k++) box(fw, 0.04, 0.62, 0.035, M.iron, 0, 0, 0, 0, 0, k * Math.PI / 6);
    cyl(fw, 0.06, 0.06, 0.12, M.brass, 0, 0, 0, Math.PI / 2);
    box(fw, 0.05, 0.05, 0.05, M.brass, 0.26, 0, 0.06);
    cyl(p, 0.04, 0.04, 0.2, M.steelDark, 0, 0.95, 0.53, Math.PI / 2);
    const lab = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.1), plate('COUPE', 256, 72, '#2a1810', '#f2c230')); lab.position.set(0.181, 1.28, 0); lab.rotation.y = Math.PI / 2; p.add(lab);
    this.pY = 0.82; this.wA = 0;
  }
  accepts(it) { return it.form === FORM.POT; }
  dur() { return 1.3; }
  onTake(sl) { sl.sticks = null; }
  finish(it) { it.form = FORM.RAW; this.sys.fac.raw++; }
  animate(dt) {
    let y = 0.82, wv = 0.6;
    const sl = this.slots[0];
    if (sl) {
      const t = sl.t;
      if (t < 0.24) y = 0.82;
      else if (t < 0.44) y = 0.82 + 0.14 * easeOutCubic(ph(t, 0.24, 0.44));                 // wind-up
      else if (t < 0.52) y = 0.96 - 0.84 * easeInCubic(ph(t, 0.44, 0.52));                  // SLAM
      else if (t < 0.64) y = 0.12;
      else y = 0.12 + 0.7 * easeOutBack(ph(t, 0.64, 1.0), 2.2);                               // return with overshoot
      wv = t > 0.44 && t < 0.6 ? 30 : t > 0.24 && t < 0.44 ? -3 : 4;
      if (t >= 0.52 && !sl.cut) {
        sl.cut = true;
        const p = this.local(0, 0.08, 0); audio.chop(p); audio.thud('metal', p, 4); if (this.g.player.pos.distanceTo(p) < 8) this.g.shake(0.06);
        for (let k = 0; k < 5; k++) { _v.set((Math.random() - 0.5) * 2, 1 + Math.random(), (Math.random() - 0.5) * 2).applyQuaternion(this.root.quaternion); this.g.fx.soft.emit(p.x, p.y, p.z, _v.x, _v.y, _v.z, 0.5, 0.025, 0, 9, 0.3, 0.97, 0.92, 0.72, 0.9); }
        const r = rng((Math.random() * 1e9) | 0);
        sl.sticks = Array.from({ length: 9 }, (_, k) => ({ p: new THREE.Vector3(0.02, 0.05, ((k % 3) - 1) * 0.04), v: new THREE.Vector3(0.8 + r() * 1.6, 0.6 + r() * 1.4, (r() - 0.5) * 2.2), a: r() * TAU, w: (r() - 0.5) * 18, home: new THREE.Vector3(0.45 + (r() - 0.5) * 0.04, 0.014 + (k % 3) * 0.02, ((k % 3) - 1) * 0.028), ry: (r() - 0.5) * 0.4 }));
      }
    }
    this.pY += (y - this.pY) * Math.min(1, dt * 40); this.press.position.y = this.pY;
    this.wA += wv * dt; this.fly.rotation.z = -this.wA;
    // sticks: fly out, land on the belt, then slide together into a neat bundle
    if (sl?.sticks) {
      const g = Math.min(1, ph(sl.t, 0.85, 1.12));
      for (const k of sl.sticks) {
        if (sl.t < 0.85) { k.v.y -= 9 * dt; k.p.addScaledVector(k.v, dt); if (k.p.y < 0.014) { k.p.y = 0.014; k.v.y = Math.abs(k.v.y) * 0.25; k.v.x *= 0.6; k.v.z *= 0.6; k.w *= 0.5; } k.a += k.w * dt; k.p.z = clamp(k.p.z, -0.28, 0.28); k.p.x = Math.min(k.p.x, 0.68); }
        else { k.p.lerp(k.home, smoother(g) * 0.5 + 0.05); k.a += (0 - k.a) * Math.min(1, dt * 10); }
      }
    }
  }
  render(R) {
    const sl = this.slots[0]; if (!sl) return; const it = sl.it, t = sl.t;
    if (!sl.sticks) {
      const x = -0.75 + 0.75 * smoother(ph(t, 0, 0.24));
      const sq = t > 0.44 ? 1 - 0.55 * ph(t, 0.44, 0.52) : 1 + Math.sin(t * 60) * 0.04 * (t > 0.3 ? 1 : 0);
      const p = this.local(x, 0.075 * sq, 0); _e.set(it.rx, it.rot, 0); _q.setFromEuler(_e).premultiply(this.root.quaternion);
      R.put('pot', p, _q, 1, itemColor(it)); // (squash approximated by sinking under the blade)
      return;
    }
    if (t < 1.12) { for (const k of sl.sticks) { _q.setFromAxisAngle(_w.set(0, 1, 0), k.a * 0.3 + k.ry).premultiply(this.root.quaternion); _e.set(0, 0, k.a); _q2.setFromEuler(_e); _q.multiply(_q2); R.put('stick', this.local(k.p.x, k.p.y, k.p.z, _v), _q, 1, 0xf4e9c8); } return; }
    const x = 0.45 + 0.3 * ph(t, 1.12, 1.3); const f0 = it.form; it.form = FORM.RAW; this.drawAt(R, it, x); it.form = f0;
  }
}

// =====================================================================================
// ♨️ GRAND FOUR À FRITEUSES — baskets on hinged arms over three oil vats
// =====================================================================================
const BX = [-0.95, 0, 0.95];
class Oven extends Station {
  build(p) {
    const M = this.M; this.H = 2.3; this.fryers = 0;
    for (const z of [-0.62, 0.62]) {
      box(p, 3.0, 1.85, 0.32, M.steel, 0, 0.35, z);
      box(p, 3.04, 0.08, 0.36, M.red, 0, 1.28, z); box(p, 3.04, 0.06, 0.36, M.steelDark, 0, -0.55, z);
      for (const x of [-1.2, 1.2]) box(p, 0.06, 1.8, 0.34, M.steelDark, x, 0.35, z);
      // hot tunnel walls
      const gl = new THREE.Mesh(new THREE.PlaneGeometry(2.7, 0.5), M.glow); gl.position.set(0, 0.28, z * 0.73); gl.rotation.y = z > 0 ? Math.PI : 0; p.add(gl);
    }
    box(p, 3.0, 0.12, 1.56, M.steel, 0, 1.34, 0);
    box(p, 3.0, 0.3, 0.06, M.steelDark, 0, 0.75, 0.76); // tunnel lintel front/back trims
    // portholes with the fire glow
    this.ports = [];
    for (const x of [-0.9, 0, 0.9]) { const r = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.035, 8, 24), M.brass); r.position.set(x, 0.55, 0.785); p.add(r); const gl = new THREE.Mesh(new THREE.CircleGeometry(0.16, 24), M.glow.clone()); gl.position.set(x, 0.55, 0.78); p.add(gl); this.ports.push(gl); }
    // vats + oil surfaces + lids
    this.vats = []; this.oil = M.oil;
    for (const x of BX) {
      box(p, 0.66, 0.08, 0.66, M.steelDark, x, 1.42, 0);
      const o = new THREE.Mesh(new THREE.PlaneGeometry(0.56, 0.56), M.oil); o.rotation.x = -Math.PI / 2; o.position.set(x, 1.465, 0); p.add(o);
      const lidG = grp(p, x, 1.47, -0.3); box(lidG, 0.62, 0.035, 0.62, M.steel, 0, 0.02, 0.3); box(lidG, 0.16, 0.05, 0.05, M.chrome, 0, 0.06, 0.52);
      this.vats.push({ x, lid: lidG, lidA: 0 });
    }
    // chimney, control panel, lamps, dial, brand plate
    cyl(p, 0.14, 0.16, 1.0, M.steelDark, 1.25, 1.85, -0.56); cyl(p, 0.22, 0.14, 0.12, M.steelDark, 1.25, 2.4, -0.56);
    box(p, 0.5, 0.36, 0.1, M.steelDark, -1.1, 1.6, -0.7);
    this.lampR = new THREE.Mesh(new THREE.SphereGeometry(0.035, 10, 8), M.lampR.clone()); this.lampR.position.set(-1.25, 1.7, -0.64); p.add(this.lampR);
    this.lampG = new THREE.Mesh(new THREE.SphereGeometry(0.035, 10, 8), M.lampG.clone()); this.lampG.position.set(-1.15, 1.7, -0.64); p.add(this.lampG);
    const dial = new THREE.Mesh(new THREE.CircleGeometry(0.09, 20), M.white); dial.position.set(-0.98, 1.6, -0.645); dial.rotation.y = Math.PI; p.add(dial);
    this.needle = grp(p, -0.98, 1.6, -0.65); box(this.needle, 0.012, 0.08, 0.01, M.red, 0, 0.035, 0);
    const lab = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 0.24), plate('GRAND FOUR GÉRARD', 512, 88, '#7a1a10', '#ffe08a')); lab.position.set(0, 1.0, 0.786); p.add(lab);
    // three fryer arms (hidden until a friteuse is installed)
    this.arms = BX.map(x => {
      const piv = grp(p, x, 1.62, -0.52), arm = grp(piv);
      box(arm, 0.05, 0.05, 0.52, M.chrome, 0, 0, 0.26); cyl(piv, 0.05, 0.05, 0.14, M.steelDark, 0, 0, 0, 0, 0, Math.PI / 2);
      const bk = grp(arm, 0, -0.12, 0.52);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) box(bk, 0.015, 0.22, 0.015, M.chrome, sx * 0.2, -0.11, sz * 0.2);
      for (const yy of [0, -0.22]) for (const sz of [-1, 1]) { box(bk, 0.42, 0.015, 0.015, M.chrome, 0, yy, sz * 0.2); box(bk, 0.015, 0.015, 0.42, M.chrome, sz * 0.2, yy, 0); }
      for (let k = -2; k <= 2; k++) box(bk, 0.4, 0.008, 0.008, M.steel, 0, -0.22, k * 0.08);
      box(bk, 0.04, 0.04, 0.2, M.rubber, 0, 0.03, -0.15);
      piv.visible = false;
      return { piv, arm, bk, a: 0, lift: 0, tip: 0, show: 0, sv: 0 };
    });
    this.heat = 0;
  }
  cap() { return this.fryers; }
  accepts(it) { return it.form === FORM.RAW; }
  dur() { return 4.7; }
  syncFryers() { this.arms.forEach((a, k) => { a.piv.visible = k < this.fryers; a.show = k < this.fryers ? 1 : 0; }); }
  addFryer() {
    if (this.fryers >= 3) return; const k = this.fryers++; const a = this.arms[k];
    a.piv.visible = true; a.show = 0.01; a.sv = 0; audio.clack(this.local(BX[k], 1.6, 0)); audio.servo(this.local(BX[k], 1.6, 0));
    this.g.fx.dust(...this.local(BX[k], 1.5, 0).toArray(), 4);
  }
  take(it) { // assign to a free basket
    const used = new Set(this.slots.map(s => s.k)); let k = 0; while (used.has(k)) k++;
    this.slots.push({ it, t: 0, ready: false, k });
  }
  finish(it) { it.form = FORM.COOK; this.sys.fac.cook++; }
  update(dt) {
    // the tip-out phase waits until the exit of the tunnel is free
    for (const sl of this.slots) if (sl.t >= 4.05 && sl.t < 4.1 && !this.belt?.spaceAt(this.x + 0.02)) sl.t = 4.05 - dt;
    super.update(dt);
  }
  animate(dt) {
    const M = this.M, cooking = this.slots.filter(s => s.t > 0.9 && s.t < 3.7).length;
    this.heat += ((this.fryers ? 0.45 + cooking * 0.18 : 0.05) - this.heat) * Math.min(1, dt * 1.5);
    M.oil.uniforms.uT.value = this.T; M.oil.uniforms.uHeat.value = clamp(this.heat, 0, 1);
    for (const p of this.ports) p.material.emissiveIntensity = 0.4 + this.heat * 2.2 + Math.sin(this.T * 13 + p.position.x * 5) * 0.15 * this.heat;
    this.needle.rotation.z = 1.2 - this.heat * 2.3 + Math.sin(this.T * 9) * 0.04 * this.heat;
    this.lampR.material.emissiveIntensity = this.fryers ? 0 : (Math.sin(this.T * 6) > 0 ? 2.5 : 0.2);
    this.lampG.material.emissiveIntensity = this.fryers ? 1.6 : 0;
    // lids open where a friteuse sits
    this.vats.forEach((v, k) => { const want = k < this.fryers ? -1.9 : 0; v.lidA += (want - v.lidA) * Math.min(1, dt * 5); v.lid.rotation.x = v.lidA; });
    // arms: rest = lifted, basket over the vat; phases drive lift + swing + tip + shake
    this.arms.forEach((a, k) => {
      if (k >= this.fryers) return;
      a.sv += ((1 - a.show) * 260 - a.sv * 10) * dt; a.show += a.sv * dt;
      const sl = this.slots.find(s => s.k === k);
      let lift = 0.5, tip = 0, swing = 0, shake = 0;
      if (sl) {
        const t = sl.t;
        if (t < 0.6) lift = 0.5 - Math.sin(ph(t, 0.45, 0.6) * Math.PI) * 0.06;                       // catches the fries (dip)
        else if (t < 1.0) lift = 0.5 - 0.5 * smoother(ph(t, 0.6, 1.0));                             // dunk
        else if (t < 3.6) lift = 0.02 * Math.sin(t * 7);                                              // frying, gentle bob
        else if (t < 4.05) { lift = 0.55 * easeOutBack(ph(t, 3.6, 3.85), 2); shake = Math.sin(ph(t, 3.8, 4.05) * Math.PI * 6) * 0.22 * (1 - ph(t, 3.8, 4.05)); }
        else { lift = 0.55; swing = smoother(ph(t, 4.05, 4.3)) * (1 - smoother(ph(t, 4.55, 4.7))); tip = swing * 1.25; }
        if (!this.ghost) {
          const fx = this.g.fx.soft, P = this.local(BX[k], 1.47, 0);
          if (t >= 0.95 && !sl.splash) { sl.splash = 1; audio.splash(P, 1); audio.sizzle(P, 2.6, 1.2); for (let n = 0; n < 12; n++) { const a = Math.random() * TAU; fx.emit(P.x + Math.cos(a) * 0.2, P.y + 0.02, P.z + Math.sin(a) * 0.2, Math.cos(a) * 1.2, 1.6 + Math.random(), Math.sin(a) * 1.2, 0.5, 0.03, 0, 9, 0.2, 0.95, 0.66, 0.16, 0.95); } }
          if (t > 1.0 && t < 3.6) { if (Math.random() < 0.7) fx.emit(P.x + (Math.random() - 0.5) * 0.45, P.y + 0.01, P.z + (Math.random() - 0.5) * 0.45, 0, 0.5 + Math.random() * 0.4, 0, 0.3, 0.022 + Math.random() * 0.02, 0.04, 0, 0, 1, 0.78, 0.3, 0.9); if (Math.random() < dt * 2.5) { const c = this.local(1.25, 2.5, -0.56); fx.emit(c.x, c.y, c.z, (Math.random() - 0.5) * 0.3, 0.8, (Math.random() - 0.5) * 0.3, 2.2, 0.18, 0.35, -0.15, 0.4, 0.42, 0.38, 0.34, 0.35); } }
          if (t > 3.8 && t < 4.05 && Math.random() < 0.5) { const b = this.local(BX[k], 1.47 + lift * 0.7, 0); fx.emit(b.x, b.y - 0.15, b.z, 0, -0.5, 0, 0.5, 0.02, 0, 9, 0, 0.95, 0.66, 0.16, 0.9); }
        }
      }
      a.lift += (lift - a.lift) * Math.min(1, dt * 14);
      a.arm.rotation.x = -0.15 - a.lift * 0.75;
      a.bk.rotation.z = shake - tip;                       // shakes, then tips toward the exit
      a.piv.position.x = BX[k] + swing * (1.55 - BX[k]) * 0.5; // slides toward the tunnel exit
      a.piv.scale.setScalar(Math.max(0.01, a.show));
      a.bk.rotation.x = 0.15 + a.lift * 0.75; // keep the basket level while the arm swings
    });
  }
  render(R) {
    for (const sl of this.slots) {
      const it = sl.it, t = sl.t, a = this.arms[sl.k]; if (!a) continue;
      a.bk.updateMatrixWorld(true);
      const inBk = a.bk.localToWorld(_w.set(0, -0.19, 0));
      // fried colour: raw → gold through the frying
      const cook = ph(t, 1.2, 3.4), f0 = it.form;
      if (t < 0.55) { // arcs up from the tunnel mouth into the basket
        const u = ph(t, 0, 0.55); const p0 = this.local(-1.5, 0.02, 0, _v); p0.lerp(inBk, easeOutCubic(u)); p0.y += Math.sin(u * Math.PI) * 0.6;
        _q.setFromAxisAngle(_w.set(1, 0, 0), u * 5).premultiply(this.root.quaternion); it.form = FORM.RAW; drawItem(R, it, p0, _q, 1); it.form = f0; continue;
      }
      if (t < 4.3) { _c.copy(itemColor({ form: FORM.RAW })).lerp(itemColor({ form: FORM.COOK, sa: 0 }), cook); a.bk.getWorldQuaternion(_q); R.put('fries', inBk, _q, 1.05, _c); continue; }
      // tipped out: arc down onto the belt at the exit
      const u = ph(t, 4.3, 4.7), p1 = this.local(this.L / 2 + 0.02, 0.004, 0); const p = inBk.clone().lerp(p1, easeInCubic(u)); p.y += Math.sin(u * Math.PI) * 0.25;
      _q.setFromAxisAngle(_w.set(0, 0, 1), (1 - u) * 2).premultiply(this.root.quaternion); it.form = FORM.COOK; drawItem(R, it, p, _q, 1); it.form = f0;
    }
  }
}

// =====================================================================================
// 🧂 SALIÈRE GÉANTE
// =====================================================================================
class Salt extends Station {
  build(p) {
    const M = this.M; this.H = 2.0;
    for (const z of [-0.5, 0.5]) { box(p, 0.1, 1.85, 0.1, M.yellow, 0, 0.72, z); box(p, 0.5, 0.06, 0.12, M.iron, 0, -0.18, z); box(p, 0.05, 0.6, 0.05, M.yellow, 0, 1.4, z * 0.7, z * 0.6, 0, 0); }
    box(p, 0.14, 0.12, 1.14, M.yellow, 0, 1.68, 0); const s = box(p, 0.145, 0.05, 1.15, M.stripes, 0, 1.6, 0); void s;
    const piv = this.piv = grp(p, 0, 1.6, 0);
    cyl(piv, 0.04, 0.04, 0.12, M.steelDark, 0, 0, 0, Math.PI / 2);
    cyl(piv, 0.025, 0.025, 0.3, M.chrome, 0, -0.16, 0);
    const sh = this.shaker = grp(piv, 0, -0.32, 0);
    cyl(sh, 0.16, 0.16, 0.06, M.chrome, 0, 0, 0);                    // bottom (now on top) of the shaker
    cyl(sh, 0.16, 0.16, 0.5, M.glass, 0, -0.28, 0, 0, 0, 0, 24);
    this.fill = cyl(sh, 0.145, 0.145, 0.46, M.salt, 0, -0.29, 0, 0, 0, 0, 20);
    const cap = cyl(sh, 0.17, 0.14, 0.14, M.chrome, 0, -0.6, 0, 0, 0, 0, 24);
    const holes = new THREE.Mesh(new THREE.CircleGeometry(0.13, 20), new THREE.MeshStandardMaterial({ map: canvasTex(textCanvas(64, 64, (x) => { x.fillStyle = '#c9cdd2'; x.fillRect(0, 0, 64, 64); x.fillStyle = '#1a1a1a'; for (let r = 0; r < 3; r++) for (let k = 0; k < (r ? r * 6 : 1); k++) { const a = k / (r ? r * 6 : 1) * TAU; x.beginPath(); x.arc(32 + Math.cos(a) * r * 9, 32 + Math.sin(a) * r * 9, 2.6, 0, TAU); x.fill(); } })), metalness: 0.8, roughness: 0.3 }));
    holes.rotation.x = Math.PI / 2; holes.position.y = -0.675; sh.add(holes); void cap;
    this.level = 1; this.lean = 0; this.lv = 0; this.jig = 1; this.jv = 0;
  }
  accepts(it) { return it.form === FORM.COOK && !it.sa; }
  dur() { return 1.7; }
  finish(it) { it.sa = 1; this.sys.fac.salt++; }
  animate(dt) {
    const sl = this.slots[0]; let want = 0;
    if (sl) {
      const t = sl.t;
      if (t > 0.3 && t < 0.5) want = 0.42 * easeOutCubic(ph(t, 0.3, 0.5));                     // leans back
      else if (t >= 0.5 && t < 1.25) { const u = ph(t, 0.5, 1.25); want = -0.32 * Math.sin(u * Math.PI * 6) * (1 - u * 0.3) - 0.1; // three hard shakes
        const k = Math.floor(u * 6); if (k % 2 === 1 && sl.last !== k) { sl.last = k; this._grains(); this.jv -= 6; audio.shake(this.local(0, 0.9, 0)); } }
      else if (t >= 1.25) want = 0;
    }
    // springy lean (overshoots back into place), jelly squash of the glass body
    this.lv += ((want - this.lean) * 420 - this.lv * 16) * dt; this.lean += this.lv * dt;
    this.piv.rotation.x = this.lean;
    this.jv += ((1 - this.jig) * 380 - this.jv * 12) * dt; this.jig += this.jv * dt; this.shaker.scale.set(1 + (1 - this.jig) * 0.5, this.jig, 1 + (1 - this.jig) * 0.5);
    this.level = Math.min(1, this.level + dt * 0.012); this.fill.scale.y = Math.max(0.05, this.level); this.fill.position.y = -0.52 + 0.23 * this.level;
  }
  _grains() {
    if (this.ghost) return; this.level = Math.max(0.15, this.level - 0.03);
    const P = this.local(0, 0.9, 0); this.shaker.updateMatrixWorld(true); const c = this.shaker.localToWorld(_v.set(0, -0.68, 0));
    for (let k = 0; k < 14; k++) this.g.fx.soft.emit(c.x + (Math.random() - 0.5) * 0.18, c.y, c.z + (Math.random() - 0.5) * 0.18, (Math.random() - 0.5) * 0.5, -1.2 - Math.random() * 1.6, (Math.random() - 0.5) * 0.5, 0.45, 0.016 + Math.random() * 0.01, 0, 9, 0.1, 0.93, 0.91, 0.86, 0.95);
    void P;
  }
  render(R) {
    const sl = this.slots[0]; if (!sl) return; const t = sl.t, it = sl.it;
    const x = t < 0.3 ? -this.L / 2 + (this.L / 2) * smoother(ph(t, 0, 0.3)) : t > 1.35 ? (this.L / 2) * smoother(ph(t, 1.35, 1.7)) : 0;
    const s0 = it.sa; if (t > 1.0) it.sa = 1; const hop = t > 1.0 && t < 1.2 ? Math.sin(ph(t, 1.0, 1.2) * Math.PI) * 0.04 : 0;
    this.drawAt(R, it, x, hop, 0, 1 + hop * 3); it.sa = s0;
  }
}

// =====================================================================================
// 🍟 EMBALLEUSE À CORNETS — the mandrel rolls a striped cone, the scoop pours the fries in
// =====================================================================================
class Packer extends Station {
  build(p) {
    const M = this.M; this.H = 1.6;
    box(p, 1.9, 1.0, 0.32, M.blue, 0, 0.25, -0.6); box(p, 1.94, 0.06, 0.36, M.steelDark, 0, 0.76, -0.6); box(p, 1.94, 0.06, 0.36, M.steelDark, 0, -0.26, -0.6);
    const lab = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.18), plate('CORNETS', 384, 76, '#f6f0e2', '#c8241a')); lab.position.set(0.3, 0.45, -0.438); p.add(lab);
    // overhead gantry: two blue posts on the far side, cantilevers, a rail above the belt
    for (const x of [-0.85, 0.75]) { box(p, 0.1, 1.45, 0.1, M.blue, x, 0.45, 0.58); box(p, 0.08, 0.08, 0.66, M.blue, x, 1.17, 0.27); }
    box(p, 1.75, 0.08, 0.1, M.steelDark, -0.05, 1.22, 0); const rs = box(p, 1.76, 0.03, 0.11, M.stripes, -0.05, 1.27, 0); void rs;
    // paper roll on its spindle, the sheet feeding toward the mandrel
    cyl(p, 0.03, 0.03, 0.5, M.chrome, 0.35, 1.0, -0.55, Math.PI / 2);
    this.roll = grp(p, 0.35, 1.0, -0.55); this.rollMesh = cyl(this.roll, 0.22, 0.22, 0.36, M.paper, 0, 0, 0, 0, 0, Math.PI / 2, 24);
    this.sheet = new THREE.Mesh(new THREE.PlaneGeometry(0.28, 0.5), M.paper); this.sheet.position.set(0.35, 0.62, -0.32); this.sheet.rotation.x = -0.5; p.add(this.sheet);
    // mandrel carriage (fixed x = +0.35): a spinning wooden cone on a vertical slide
    const mc = grp(p, 0.35, 1.22, 0); box(mc, 0.16, 0.12, 0.16, M.steelDark, 0, 0, 0);
    this.mRod = grp(mc); cyl(this.mRod, 0.025, 0.025, 1, M.chrome, 0, -0.5, 0);
    this.mHead = grp(mc, 0, -0.9, 0); cyl(this.mHead, 0.05, 0.05, 0.08, M.steelDark, 0, 0.04, 0); cyl(this.mHead, 0.072, 0.01, 0.2, M.wood, 0, -0.1, 0, 0, 0, 0, 16);
    // the cone being wrapped: 13 precomputed partial cones, swapped as the paper winds on
    this.cones = Array.from({ length: 13 }, (_, k) => { const g = new THREE.CylinderGeometry(0.085, 0.014, 0.2, 20, 1, true, 0, 0.25 + (TAU - 0.25) * k / 12); g.translate(0, 0.1, 0); return g; });
    this.wrap = new THREE.Mesh(this.cones[0], M.paper); this.wrap.visible = false; this.wrap.castShadow = true; p.add(this.wrap);
    // scoop carriage: runs along the rail, telescopic rod, steel half-pipe scoop
    this.sCar = grp(p, -0.45, 1.22, 0); box(this.sCar, 0.18, 0.14, 0.18, M.yellow, 0, 0, 0);
    this.sRod = grp(this.sCar); cyl(this.sRod, 0.022, 0.022, 1, M.chrome, 0, -0.5, 0);
    this.sHead = grp(this.sCar, 0, -0.6, 0);
    const sc = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.3, 16, 1, true, Math.PI / 2, Math.PI), M.steel); sc.rotation.z = Math.PI / 2; sc.castShadow = true; this.sHead.add(sc);
    for (const x of [-0.15, 0.15]) { const cap = new THREE.Mesh(new THREE.CircleGeometry(0.11, 16, Math.PI, Math.PI), M.steel); cap.position.x = x; cap.rotation.y = Math.PI / 2; this.sHead.add(cap); }
    this.rollR = 0.22; this.sx = -0.45; this.sLen = 0.6; this.mLen = 0.9;
  }
  accepts(it) { return it.form === FORM.COOK; }
  dur() { return 2.4; }
  finish(it) { it.form = FORM.CONE; this.sys.fac.cone++; }
  animate(dt) {
    const sl = this.slots[0], t = sl ? sl.t : 9;
    // mandrel slides down into position, spins the paper into a cone, rises away
    const mDown = sl ? smoother(ph(t, 0.15, 0.35)) * (1 - easeOutBack(ph(t, 0.92, 1.15), 1.6)) : 0;
    this.mLen = 0.9 + mDown * 0.32; this.mHead.position.y = -this.mLen; this.mRod.scale.y = this.mLen;
    this.mHead.rotation.y += (sl && t > 0.33 && t < 0.95 ? 26 : 0.6) * dt;
    const wrapU = sl ? ph(t, 0.35, 0.9) : 0;
    this.wrap.visible = !!sl && t > 0.33 && t < 1.7;
    if (this.wrap.visible) {
      this.wrap.geometry = this.cones[Math.min(12, Math.floor(wrapU * 12.99))];
      this.wrap.position.set(0.35, 0.012, 0); this.wrap.rotation.y = t < 0.92 ? this.mHead.rotation.y : this.wrap.rotation.y;
      const pop = t > 0.92 && t < 1.25 ? Math.sin(ph(t, 0.92, 1.25) * Math.PI) * 0.22 : 0; this.wrap.scale.set(1 + pop, 1 - pop * 0.5, 1 + pop);
      if (t > 0.36 && !sl.paper) { sl.paper = 1; audio.paper(this.local(0.35, 0.3, 0)); }
    }
    this.rollMesh.rotation.x += (sl && t > 0.35 && t < 0.9 ? 10 : 0) * dt;
    if (sl && t > 0.9 && !sl.used) { sl.used = 1; this.rollR = this.rollR <= 0.1 ? 0.22 : this.rollR - 0.006; this.rollMesh.scale.set(1, this.rollR / 0.22, this.rollR / 0.22); }
    this.sheet.position.y = 0.62 + (sl && t > 0.35 && t < 0.9 ? Math.sin(this.T * 40) * 0.01 : 0);
    // scoop: dive onto the fries, lift, travel to the cone (overshoot), tip, come back
    let x = -0.45, len = 0.6, tip = 0;
    if (sl) {
      if (t < 0.5) { x = -0.45; len = 0.6; }
      else if (t < 0.75) { len = 0.6 + 0.52 * easeInCubic(ph(t, 0.5, 0.75)); }
      else if (t < 0.95) { len = 1.12 - 0.42 * easeOutCubic(ph(t, 0.75, 0.95)); }
      else if (t < 1.35) { len = 0.7; x = -0.45 + 0.8 * easeOutBack(ph(t, 0.95, 1.35), 1.5); }
      else if (t < 1.7) { len = 0.7 + 0.12 * smooth(ph(t, 1.35, 1.5)); x = 0.35; tip = Math.sin(ph(t, 1.35, 1.7) * Math.PI) * 1.9; }
      else { x = 0.35 - 0.8 * smoother(ph(t, 1.7, 2.3)); len = 0.82 - 0.22 * smoother(ph(t, 1.7, 2.0)); }
      if (t > 0.74 && !sl.dug) { sl.dug = 1; audio.thud('metal', this.local(-0.45, 0.1, 0), 2); }
      if (t > 1.5 && !sl.pour) { sl.pour = 1; audio.paper(this.local(0.35, 0.3, 0)); }
    }
    this.sx += (x - this.sx) * Math.min(1, dt * 20); this.sLen += (len - this.sLen) * Math.min(1, dt * 22);
    this.sCar.position.x = this.sx; this.sRod.scale.y = this.sLen; this.sHead.position.y = -this.sLen; this.sHead.rotation.x = tip;
  }
  render(R) {
    const sl = this.slots[0]; if (!sl) return; const t = sl.t, it = sl.it, f0 = it.form;
    if (t < 0.75) { const x = -this.L / 2 + (this.L / 2 - 0.45) * smoother(ph(t, 0, 0.35)); it.form = FORM.COOK; this.drawAt(R, it, x); it.form = f0; return; }
    if (t < 1.62) { // carried in the scoop, then poured into the cone
      this.sHead.updateMatrixWorld(true); const p = this.sHead.localToWorld(_v.set(0, -0.05, 0));
      let s = 1; if (t > 1.42) { const u = ph(t, 1.42, 1.62); p.lerp(this.local(0.35, 0.16, 0, _w), easeInCubic(u)); s = 1 - 0.45 * u; }
      this.sHead.getWorldQuaternion(_q); it.form = FORM.COOK; drawItem(R, it, p, _q, s); it.form = f0; return;
    }
    if (t < 1.7) return; // the paper cone mesh is still standing in for it
    const x = 0.35 + (this.L / 2 - 0.35) * smoother(ph(t, 1.95, 2.4)); it.form = FORM.CONE; const pop = t < 1.95 ? Math.sin(ph(t, 1.7, 1.95) * Math.PI) * 0.25 : 0; this.drawAt(R, it, x, 0, 0, 1 + pop); it.form = f0;
  }
}

// =====================================================================================
// 🥫 CANON À SAUCE — two swivel turrets, ketchup then mayo
// =====================================================================================
class Sauce extends Station {
  build(p) {
    const M = this.M; this.H = 1.3;
    this.tur = [[-1, M.ketchup], [1, M.mayo]].map(([sd, mat]) => {
      cyl(p, 0.16, 0.2, 0.62, M.steelDark, 0, 0.1, sd * 0.64); cyl(p, 0.2, 0.2, 0.05, M.yellow, 0, 0.42, sd * 0.64);
      const yawG = grp(p, 0, 0.5, sd * 0.64), pitchG = grp(yawG, 0, 0.12, 0);
      cyl(yawG, 0.05, 0.05, 0.2, M.chrome, 0, 0.06, 0);
      const bot = grp(pitchG, 0, 0, 0); bot.rotation.x = -sd * Math.PI / 2; // bottle points toward the belt
      const body = cyl(bot, 0.09, 0.09, 0.34, mat, 0, 0.05, 0, 0, 0, 0, 20); cyl(bot, 0.092, 0.092, 0.1, M.white, 0, 0.05, 0, 0, 0, 0, 20);
      cyl(bot, 0.09, 0.04, 0.08, mat, 0, 0.26, 0); cyl(bot, 0.02, 0.008, 0.08, M.white, 0, 0.33, 0);
      box(yawG, 0.04, 0.2, 0.04, M.steelDark, 0, 0.1, -sd * 0.12);
      return { sd, yawG, pitchG, bot, body, yaw: 0, yv: 0, pit: 0, pv: 0, sq: 1, sqv: 0 };
    });
    const lab = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.12), plate('SAUCE !', 256, 64, '#c8241a', '#fff4d0')); lab.position.set(0.21, 0.2, -0.64); lab.rotation.y = Math.PI / 2; p.add(lab);
    this.stream = [];
  }
  accepts(it) { return it.form === FORM.CONE && it.sc < 1; }
  dur() { return 2.0; }
  finish(it) { it.sc = 1; this.sys.fac.sauce++; }
  animate(dt) {
    const sl = this.slots[0], t = sl ? sl.t : 9;
    this.tur.forEach((u, k) => {
      const active = sl && t > 0.3 && t < 1.65, my = k === 0 ? t > 0.55 && t < 1.05 : t > 1.05 && t < 1.55;
      const wantY = active ? -u.sd * 0.05 : u.sd * 0.5, wantP = active ? 0.35 : 0;
      u.yv += ((wantY - u.yaw) * 260 - u.yv * 12) * dt; u.yaw += u.yv * dt; u.pv += ((wantP - u.pit) * 260 - u.pv * 12) * dt; u.pit += u.pv * dt;
      u.yawG.rotation.y = u.yaw; u.pitchG.rotation.x = -u.sd * u.pit;
      const wantSq = my ? 0.72 + Math.sin(this.T * 30) * 0.04 : 1; u.sqv += ((wantSq - u.sq) * 400 - u.sqv * 14) * dt; u.sq += u.sqv * dt; u.body.scale.set(1 + (1 - u.sq) * 0.6, u.sq, 1 + (1 - u.sq) * 0.6);
      if (my && !sl['s' + k]) { sl['s' + k] = 1; audio.squirt(this.local(0, 0.6, u.sd * 0.6)); }
    });
  }
  render(R) {
    const sl = this.slots[0]; if (!sl) return; const t = sl.t, it = sl.it;
    const x = t < 0.3 ? -this.L / 2 + (this.L / 2) * smoother(ph(t, 0, 0.3)) : t > 1.6 ? (this.L / 2) * smoother(ph(t, 1.6, 2.0)) : 0;
    const sc0 = it.sc; it.sc = clamp((t - 0.7) / 0.85, 0, 1) * (t > 0.7 ? 1 : 0); this.drawAt(R, it, x); it.sc = sc0;
    // the two sauce streams: blobs flowing along a parabola from the nozzle to the cone
    for (let k = 0; k < 2; k++) {
      const a = k === 0 ? 0.58 : 1.08, b = a + 0.45; if (t < a || t > b + 0.1) continue;
      const u = this.tur[k]; u.bot.updateMatrixWorld(true); const n0 = u.bot.localToWorld(_v.set(0, 0.36, 0)).clone(), n1 = this.local(0, 0.27, 0);
      for (let j = 0; j < 9; j++) {
        const f = ((this.T * 2.4 + j / 9) % 1); if (t > b && f < (t - b) * 10) continue;
        const pp = n0.clone().lerp(n1, f); pp.y += Math.sin(f * Math.PI) * 0.18;
        R.put('blob', pp, this.root.quaternion, 0.55 + 0.25 * Math.sin(j * 2.1), k === 0 ? 0xc8241a : 0xf2d24a);
      }
    }
  }
}

// =====================================================================================
// 🏗️ TRÉMIE AUTOMATIQUE — the automation upgrade: a bucket-wheel elevator digs potatoes out
// of the desert beside the belt, tips them into a vibrating funnel, and a gate drops them one
// by one onto the belt. The whole chain then runs on its own. Upgrades make it spin faster.
// =====================================================================================
const NB = 8;
class Hopper extends Station {
  build(p) {
    const M = this.M; this.H = 2.2;
    const yel2 = M.yellow2 || (M.yellow2 = (() => { const m = M.yellow.clone(); m.side = THREE.DoubleSide; return m; })());
    // four legs straddling the belt + cross braces
    for (const x of [-0.55, 0.55]) for (const z of [-0.52, 0.52]) box(p, 0.08, 1.9, 0.08, M.steelDark, x, 0.55, z);
    for (const z of [-0.52, 0.52]) box(p, 1.18, 0.06, 0.06, M.steelDark, 0, 1.45, z);
    for (const x of [-0.55, 0.55]) box(p, 0.06, 0.06, 1.1, M.steelDark, x, 1.45, 0);
    // the funnel (square pyramid, open) with a rim and hazard band
    const fun = this.fun = grp(p, 0, 1.55, 0);
    const f = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.16, 0.7, 4, 1, true), yel2); f.rotation.y = Math.PI / 4; f.castShadow = true; fun.add(f);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.62 * 1.0, 0.035, 6, 4), M.steelDark); rim.rotation.set(Math.PI / 2, 0, Math.PI / 4); rim.position.y = 0.35; rim.scale.set(1, 1, 1); fun.add(rim);
    box(fun, 0.26, 0.16, 0.26, M.steelDark, 0, -0.42, 0);
    const lab = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.14), plate('AUTO', 256, 60, '#1c1a18', '#f2c230')); lab.position.set(0, 0.02, 0.46); lab.rotation.x = -0.6; fun.add(lab);
    // the gate at the bottom: two flaps that snap open
    this.flaps = [-1, 1].map(sd => { const g = grp(fun, sd * 0.12, -0.5, 0); box(g, 0.12, 0.02, 0.24, M.chrome, -sd * 0.06, 0, 0); return g; });
    // the vibrator motor on the side of the funnel
    this.vib = grp(fun, 0.42, 0.05, 0); box(this.vib, 0.12, 0.18, 0.18, M.blue, 0, 0, 0); cyl(this.vib, 0.05, 0.05, 0.06, M.chrome, 0.07, 0, 0, 0, 0, Math.PI / 2);
    // bucket wheel on the far side, with its drive and a chute into the funnel
    this.wC = new THREE.Vector3(0, 0.95, -1.05);
    const hub = grp(p, this.wC.x, this.wC.y, this.wC.z); box(hub, 0.1, 1.2, 0.1, M.steelDark, 0, -0.55, 0.12); cyl(hub, 0.06, 0.06, 0.5, M.chrome, 0, 0, 0.2, Math.PI / 2);
    const motor = box(hub, 0.3, 0.26, 0.24, M.blue, 0, 0, 0.36); void motor;
    const wheel = this.wheel = grp(hub);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.85, 0.035, 8, 40), M.red); wheel.add(ring);
    const ring2 = new THREE.Mesh(new THREE.TorusGeometry(0.85, 0.035, 8, 40), M.red); ring2.position.z = -0.2; wheel.add(ring2);
    for (let k = 0; k < NB; k++) {
      const a = k * TAU / NB; box(wheel, 0.04, 0.85, 0.04, M.red, Math.cos(a) * 0.42, Math.sin(a) * 0.42, -0.1, 0, 0, a - Math.PI / 2);
      const b = grp(wheel, Math.cos(a) * 0.9, Math.sin(a) * 0.9, -0.1); b.rotation.z = a;
      const bk = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.26, 12, 1, true, 0, Math.PI), M.steel); bk.rotation.set(Math.PI / 2, 0, Math.PI / 2); bk.position.x = 0.06; bk.castShadow = true; b.add(bk);
    }
    cyl(wheel, 0.1, 0.1, 0.3, M.brass, 0, 0, -0.1, Math.PI / 2);
    const ch = box(p, 0.3, 0.04, 0.9, M.steel, 0, 1.82, -0.62, -0.35, 0, 0); void ch;
    for (const x of [-0.15, 0.15]) box(p, 0.03, 0.12, 0.9, M.steel, x, 1.86, -0.62, -0.35, 0, 0);
    this.acc = 0.5; this.fly = []; this.load = 0; this.gate = 0; this.spin = 0; this.lastB = -1;
  }
  accepts() { return false; } // belt items simply pass under it
  rate() { return this.g.level('hopper') ? this.g.val('hopper', 'rate') : 0; }
  update(dt) {
    super.update(dt);
    if (this.ghost || this.drop > 0 || !this.belt) return;
    const r = this.rate(); this.spin += r * TAU / NB * dt; this.wheel.rotation.z = -this.spin;
    // each bucket reaching the top tips a potato into the chute
    const bi = Math.floor(this.spin / (TAU / NB));
    if (bi !== this.lastB) {
      if (this.lastB >= 0 && this.load < 4) { this.fly.push({ t: 0, it: newItem(pickV()) }); audio.thud('potato', this.local(0, 1.7, -0.8), 1.2); }
      this.lastB = bi;
      const gp = this.local(this.wC.x, this.wC.y - 0.85, this.wC.z);
      if (Math.abs(gp.y - ground(gp.x, gp.z)) < 0.6) this.g.fx.dust(gp.x, ground(gp.x, gp.z) + 0.05, gp.z, 2);
    }
    for (let i = this.fly.length - 1; i >= 0; i--) { const f = this.fly[i]; f.t += dt / 0.55; if (f.t >= 1) { this.fly.splice(i, 1); this.load++; this.kick = 1; } }
    // the gate drops one onto the belt whenever there is room
    this.gate = Math.max(0, this.gate - dt * 4);
    if (this.load > 0 && this.belt.spaceAt(this.s + 0.02) && (this.gT = (this.gT || 0) - dt) <= 0) {
      this.load--; this.gate = 1; this.gT = 0.25;
      // in co-op only the host's hoppers create items; guests receive the very same ones
      if (!this.sys.g.coop?.guest) { const it = newItem(pickV()); it.s = this.s + 0.02; it.hop = 0.9; it.hv = 0; this.belt.insert(it); this.sys.fac.auto = (this.sys.fac.auto || 0) + 1; this.sys.g.coop?.onBeltItem(this.sys.belts.filter(b => !b.dying).indexOf(this.belt), it); }
      audio.clack(this.local(0, 1, 0));
    }
  }
  animate(dt) {
    this.kick = Math.max(0, (this.kick || 0) - dt * 5);
    const r = this.rate(), sh = (r > 0 ? 0.008 : 0) + this.kick * 0.03;
    this.fun.position.set(Math.sin(this.T * 61) * sh, 1.55 + Math.sin(this.T * 47) * sh * 0.5, Math.cos(this.T * 53) * sh);
    this.vib.rotation.x += dt * 40 * (r > 0 ? 1 : 0);
    this.flaps.forEach((f, k) => { f.rotation.z = (k ? -1 : 1) * easeOutBack(this.gate, 2) * 1.1; });
  }
  hides() { return false; }
  render(R) {
    // potatoes arcing from the top bucket down the chute into the funnel, and the heap inside
    for (const f of this.fly) {
      const u = f.t, a = this.local(this.wC.x, this.wC.y + 0.95, this.wC.z), b = this.local(0, 1.75, -0.05);
      _v.lerpVectors(a, b, smoother(u)); _v.y += Math.sin(u * Math.PI) * 0.35;
      _q.setFromEuler(_e.set(u * 7, u * 3, 0)); drawItem(R, f.it, _v, _q, 1);
    }
    for (let k = 0; k < Math.min(this.load, 4); k++) { const p = this.local(Math.sin(this.T * 61 + k) * 0.01 + (k - 1.5) * 0.12, 1.5 + (k % 2) * 0.08, 0); drawItem(R, this.heap || (this.heap = newItem(0)), p, this.root.quaternion, 1); }
  }
}
function pickV() { const r = Math.random(); return r < 0.45 ? 0 : r < 0.75 ? 1 : r < 0.95 ? 2 : 3; }

const TYPES = { hopper: Hopper, washer: Washer, cutter: Cutter, oven: Oven, salt: Salt, packer: Packer, sauce: Sauce };
export function makeStation(sys, type, belt, s, ghost = false) { return new TYPES[type](sys, type, belt, s, ghost); }
void GAP; void smooth;
