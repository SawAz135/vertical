import * as THREE from 'three';
import { Pass } from 'three/addons/postprocessing/Pass.js';
import { ground } from '../world/field.js';
import { digMap } from '../world/dig.js';
import { BIN, JAR, JAR_CAP } from '../world/machine.js';
import { audio } from '../audio/audio.js';

// =====================================================================================
// THE BLACK HOLE (secret: type 290925) — held between both hands, infinite capacity.
// It swallows 500 000 000 potatoes per second, smoothly: the count is a continuous flow, and
// what you SEE is a bounded stream (a pooled instanced mesh of potatoes spiralling in,
// stretched as they cross the event horizon) + real field potatoes vanishing + the pile
// caving in where it sucks. Nothing scales with the number swallowed, so it never lags.
// At the bin it pours everything back out at the same rate (money + jar), same trick.
// =====================================================================================
export const BH_RATE = 500_000_000; // 500 millions par seconde
const POOL = 420;
const _v = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0), _d = new THREE.Vector3();

// swirling accretion disk: polar spiral arms, white-hot inner edge → orange → violet rim
const DISK_FRAG = `
uniform float uT, uPow, uIn; varying vec2 vUv;
float h(vec2 p){ return fract(sin(dot(p, vec2(41.3, 289.1))) * 45758.5453); }
float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f); return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
void main(){
  vec2 p = vUv * 2.0 - 1.0; float r = length(p), a = atan(p.y, p.x);
  if (r < uIn || r > 1.0) discard;
  float k = (r - uIn) / (1.0 - uIn);
  float swirl = a * 3.0 + 7.0 / (r + 0.15) - uT * (3.0 + 4.0 * uPow);
  float arms = 0.55 + 0.45 * sin(swirl) * 0.6 + 0.4 * n(vec2(swirl * 1.3, r * 9.0 - uT * 2.0));
  vec3 hot = vec3(1.0, 0.95, 0.85), mid = vec3(1.0, 0.45, 0.08), cold = vec3(0.45, 0.12, 0.85);
  vec3 c = mix(hot, mid, smoothstep(0.0, 0.35, k)); c = mix(c, cold, smoothstep(0.35, 1.0, k));
  float a0 = smoothstep(0.0, 0.06, k) * (1.0 - smoothstep(0.55, 1.0, k));
  gl_FragColor = vec4(min(c * arms * (0.75 + uPow * 0.35), vec3(0.9)), a0 * arms); // capped: bloom must not wash over the shadow
}`;
// camera-facing glow: bright photon ring hugging the horizon + soft violet halo
const HALO_FRAG = `
uniform float uT, uPow; varying vec2 vUv;
void main(){
  float r = length(vUv * 2.0 - 1.0);
  float ring = exp(-pow((r - 0.27) / 0.035, 2.0)) * smoothstep(0.2, 0.25, r) * (1.2 + 0.25 * sin(uT * 9.0));
  float halo = exp(-pow(max(r - 0.27, 0.0) / (0.18 + 0.1 * uPow), 2.0)) * 0.55 * smoothstep(0.22, 0.27, r); // nothing glows inside the horizon
  vec3 c = vec3(1.0, 0.78, 0.45) * ring + vec3(0.55, 0.22, 1.0) * halo;
  float a = clamp(ring + halo, 0.0, 1.0) * smoothstep(1.0, 0.8, r);
  gl_FragColor = vec4(min(c * (0.7 + uPow * 0.3), vec3(0.95)), a);
}`;
const VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';

export class BlackHole {
  constructor(player) {
    this.p = player; const g = player.g;
    this.U = { uT: { value: 0 }, uPow: { value: 0 } };
    const add = (frag, inner = 0.46) => new THREE.ShaderMaterial({ uniforms: { ...this.U, uIn: { value: inner } }, vertexShader: VERT, fragmentShader: frag, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
    // `obj` is the anchor animated in the viewmodel; the visible hole lives in its own little
    // scene, drawn by `pass` AFTER the bloom: otherwise the glow of the bright desert bleeds
    // into the shadow and the hole reads brown instead of truly black
    this.obj = new THREE.Group(); this.obj.visible = false;
    const root = this.root = new THREE.Group(); root.matrixAutoUpdate = false;
    this.holeScene = new THREE.Scene(); this.holeScene.add(root);
    this.core = new THREE.Mesh(new THREE.SphereGeometry(0.06, 32, 20), new THREE.MeshBasicMaterial({ color: 0x000000 }));
    this.core.renderOrder = 20; root.add(this.core);
    this.disk = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.36), add(DISK_FRAG)); this.disk.rotation.x = -Math.PI / 2 + 0.38; this.disk.renderOrder = 21;
    // the far side of the disk, lensed up and around the shadow: a camera-facing annulus that
    // starts outside the horizon and sits behind it, so the black core always reads
    this.disk2 = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.24), add(DISK_FRAG, 0.62)); this.disk2.position.z = -0.03; this.disk2.renderOrder = 18;
    this.halo = new THREE.Mesh(new THREE.PlaneGeometry(0.44, 0.44), add(HALO_FRAG)); this.halo.renderOrder = 22;
    this.tilt = new THREE.Group(); this.tilt.add(this.disk); root.add(this.tilt, this.disk2, this.halo);
    player.vm.add(this.obj);
    this.pass = new HolePass(this);
    // the stream: pooled instanced potatoes (world space), recycled forever
    const geo = new THREE.IcosahedronGeometry(0.052, 1);
    this.stream = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ color: 0xe9b65a, roughness: 0.75 }), POOL);
    this.stream.frustumCulled = false; this.stream.count = 0; this.stream.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.stream.renderOrder = 19;
    g.scene.add(this.stream);
    const F = Float32Array;
    this.sx = new F(POOL); this.sy = new F(POOL); this.sz = new F(POOL); this.t = new F(POOL); this.dur = new F(POOL); this.spin = new F(POOL); this.sz0 = new F(POOL); this.mode = new Uint8Array(POOL);
    this.alive = 0; this.acc = 0; this.spawnAcc = 0; this.pow = 0; this.time = 0; this.digT = 0; this.sndT = 0; this.payAcc = 0;
  }
  get count() { return this.p.g.stats.bh || 0; }
  set count(v) { this.p.g.stats.bh = v; }
  holeWorld(out) { return this.obj.getWorldPosition(out); }

  _spawn(fromGround, x, y, z) {
    if (this.alive >= POOL) return;
    const k = this.alive++;
    this.sx[k] = x; this.sy[k] = y; this.sz[k] = z; this.t[k] = 0; this.dur[k] = fromGround ? 0.45 + Math.random() * 0.45 : 0.5 + Math.random() * 0.3;
    this.spin[k] = (Math.random() < 0.5 ? -1 : 1) * (5 + Math.random() * 5); this.sz0[k] = 0.8 + Math.random() * 0.5; this.mode[k] = fromGround ? 0 : 1;
  }
  // ---------------- swallowing ----------------
  suck(dt, use) {
    const P = this.p, g = P.g;
    if (!P.prompt) P.prompt = use ? `🕳️ ${fmt(this.count)} avalées…` : '🕳️ Trou noir : maintenir pour tout avaler';
    if (!use) return;
    this.pow = 1;
    // the flow: exactly 500 000 000 / s, carried over between frames
    this.acc += BH_RATE * dt; const n = Math.floor(this.acc); this.acc -= n;
    this.count += n; g.stats.picked += n;
    const cam = P.cam, fwd = cam.getWorldDirection(_d);
    // what you see: a bounded stream from the pile in front of you (≈380 potatoes / s)
    this.spawnAcc += dt * 380;
    while (this.spawnAcc >= 1) {
      this.spawnAcc--;
      const dist = 1.2 + Math.pow(Math.random(), 0.7) * 11, a = (Math.random() - 0.5) * 1.6;
      const yaw = Math.atan2(fwd.x, fwd.z) + a, x = cam.position.x + Math.sin(yaw) * dist, z = cam.position.z + Math.cos(yaw) * dist;
      this._spawn(true, x, ground(x, z) + 0.05, z);
    }
    // real field potatoes in front of you vanish into it, and the pile caves in
    const db = g.field.db, ids = g.field.field.query(cam.position.x + fwd.x * 4, cam.position.z + fwd.z * 4, 5, this._ids || (this._ids = []));
    let taken = 0;
    for (const i of ids) { if (taken >= 6) break; if (db.state[i] !== 0) continue; this._spawn(true, db.px[i], db.py[i], db.pz[i]); g.field.take(i); taken++; }
    this.digT -= dt;
    if (this.digT <= 0) {
      this.digT = 0.05;
      for (let k = 0; k < 3; k++) { const dd = 1.5 + Math.random() * 7, a = (Math.random() - 0.5) * 1.3, yaw = Math.atan2(fwd.x, fwd.z) + a; digMap.dig(cam.position.x + Math.sin(yaw) * dd, cam.position.z + Math.cos(yaw) * dd, 0.05, 0.9); }
      const x = cam.position.x + fwd.x * 3, z = cam.position.z + fwd.z * 3; g.fx.dirt(x, ground(x, z), z, 4, 1.2);
    }
    g.shake(0.03);
    this.sndT -= dt; if (this.sndT <= 0) { this.sndT = 0.12; audio.pickup(null, 0.5 + Math.random() * 0.4); if (Math.random() < 0.4) audio.whoosh(null); }
  }
  // ---------------- pouring into the bin ----------------
  pour(dt) {
    const P = this.p, g = P.g;
    if (this.count <= 0) return;
    this.pow = 1;
    this.acc += BH_RATE * dt; const n = Math.min(this.count, Math.floor(this.acc)); this.acc -= n;
    this.count -= n;
    const value = n * 1.1 * g.mult(); // bintje / charlotte mix
    g.money += value; g.stats.jar += n; g.stats.earned += value; g.stats.dumped += n;
    g.ui.gain(value);
    g.machine.setFill(Math.min(JAR_CAP, g.machine.fillUnits + n));
    this.payAcc += dt;
    if (this.payAcc > 0.15) { this.payAcc = 0; g.ui.floater(`+${fmt(value / dt * 0.15)} ₣`, _v.set(BIN.x, BIN.h + 0.6, BIN.z), '#e0b8ff'); audio.coin(_v, Math.random() < 0.3); g.fx.coinBurst(BIN.x, BIN.h, BIN.z, 2); }
    this.spawnAcc += dt * 300;
    while (this.spawnAcc >= 1) { this.spawnAcc--; this._spawn(false, BIN.x + (Math.random() - 0.5) * BIN.w * 0.8, BIN.h * 0.7, BIN.z + (Math.random() - 0.5) * BIN.d * 0.8); }
    g._milestones?.();
    g.shake(0.02);
    this.sndT -= dt; if (this.sndT <= 0) { this.sndT = 0.1; audio.thud('wood', { x: BIN.x, y: BIN.h, z: BIN.z }, 2); }
  }

  // ---------------- per frame: visuals ----------------
  update(dt, active) {
    this.time += dt; this.pow = Math.max(0, this.pow - dt * 2.5);
    this.U.uT.value = this.time; this.U.uPow.value = this.pow;
    this.obj.visible = active;
    // the stream (also finishes its flight after you switch tools)
    if (!this.alive) { this.stream.count = 0; return; }
    const hole = this.holeWorld(_a);
    let w = 0;
    for (let k = 0; k < this.alive; k++) {
      this.t[k] += dt; const u = this.t[k] / this.dur[k];
      if (u >= 1) { this._kill(k); k--; continue; }
      const pourOut = this.mode[k] === 1;
      // spiral: ease in toward the hole, orbiting faster and faster (pour: the reverse, into the bin)
      const e = pourOut ? u : u * u * (3 - 2 * u), from = pourOut ? hole : _b.set(this.sx[k], this.sy[k], this.sz[k]), to = pourOut ? _b.set(this.sx[k], this.sy[k], this.sz[k]) : hole;
      _v.lerpVectors(from, to, e);
      const rad = (pourOut ? e : 1 - e) * 0.9, ang = this.spin[k] * this.t[k] * (1 + e * 3);
      _v.x += Math.cos(ang) * rad * 0.6; _v.z += Math.sin(ang) * rad * 0.6; _v.y += Math.sin(u * Math.PI) * (pourOut ? 1.2 : 0.8);
      // spaghettification near the horizon: stretched along the fall, then gone
      const near = pourOut ? 1 - e : e, s = this.sz0[k] * Math.pow(1 - near, 1.7) * (1 - 0.15 * near), st = 1 + near * near * near * 2.6;
      _d.subVectors(to, from).normalize(); _q.setFromUnitVectors(_up, _d);
      _m.compose(_v, _q, _s.set(s / Math.sqrt(st), s * st, s / Math.sqrt(st)));
      this.stream.setMatrixAt(w++, _m);
    }
    this.stream.count = w; this.stream.instanceMatrix.needsUpdate = true;
  }
  _kill(k) {
    const j = --this.alive;
    this.sx[k] = this.sx[j]; this.sy[k] = this.sy[j]; this.sz[k] = this.sz[j]; this.t[k] = this.t[j]; this.dur[k] = this.dur[j]; this.spin[k] = this.spin[j]; this.sz0[k] = this.sz0[j]; this.mode[k] = this.mode[j];
  }
  // held between both palms, slowly turning, pulsing while it works
  animate(dt, arms, sw, swY, lagX, lagY, swap) {
    const [L, R] = arms, pw = this.pow, jit = pw ? (Math.random() - 0.5) * 0.004 : 0;
    this.obj.position.set(lagX + sw + jit, -0.2 + swY + lagY - swap + Math.sin(this.time * 1.7) * 0.008 + jit, -0.45);
    this.tilt.rotation.y += dt * (0.6 + pw * 4); this.disk2.rotation.z -= dt * (0.4 + pw * 2.5);
    const s = 1 + pw * 0.12 + Math.sin(this.time * 3) * 0.02; this.obj.scale.setScalar(s);
    L.target.copy(this.obj.position).add(_v.set(-0.14, -0.04, 0.03)); R.target.copy(this.obj.position).add(_v.set(0.14, -0.04, 0.03));
  }
}

// Draws the hole over the finished, bloomed image, depth-tested against the scene that is
// still in the buffer (the hands in front of it keep covering it). Its own glows stay soft.
class HolePass extends Pass {
  constructor(bh) { super(); this.bh = bh; this.needsSwap = false; }
  render(renderer, writeBuffer, readBuffer) {
    const bh = this.bh, a = bh.obj, vm = bh.p.vm;
    if (!a.visible || !vm.visible) return;
    a.updateWorldMatrix(true, false); bh.root.matrix.copy(a.matrixWorld); bh.root.matrixWorldNeedsUpdate = true;
    const ac = renderer.autoClear, sh = renderer.shadowMap.autoUpdate;
    renderer.autoClear = false; renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(this.renderToScreen ? null : readBuffer);
    renderer.render(bh.holeScene, bh.p.cam);
    renderer.autoClear = ac; renderer.shadowMap.autoUpdate = sh;
  }
}

export function fmt(n) {
  n = Math.floor(n);
  if (n >= 1e9) return (n / 1e9).toFixed(2).replace('.', ',') + ' Md';
  if (n >= 1e6) return (n / 1e6).toFixed(2).replace('.', ',') + ' M';
  if (n >= 1e4) return Math.round(n / 1e3).toLocaleString('fr-FR') + ' k';
  return n.toLocaleString('fr-FR');
}
