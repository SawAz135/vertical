import * as THREE from 'three';
import { JAR } from '../world/machine.js';
import { canvasTex, textCanvas } from '../gfx/textures.js';
import { clamp, easeOutBack, rng, TAU } from '../core/util.js';

// =====================================================================================
// LA FUSÉE GÉRARD-1 — the skyscraper jar was a rocket all along.
//  • 4 swept fins + 4 booster pods hidden under the sand, rising one by one (overshoot,
//    sand pouring off) when Gérard pulls his lever;
//  • a painted "GÉRARD-1" livery band and a striped nose cone that screws itself on;
//  • animated flames (layered additive cones with scrolling noise, flicker, shock diamonds),
//    ground plume of sand billowing out radially;
//  • the flight rig: every visible piece of the jar is lifted together (the procedural potato
//    fill follows through its own uniforms), then comes back under a potato-sack parachute.
// =====================================================================================
const FIN_A = [65, 155, 245, 335].map(d => d * Math.PI / 180);
const POD_A = [20, 110, 200, 320].map(d => d * Math.PI / 180);
const O = JAR.R + JAR.th;
const _v = new THREE.Vector3();

const FLAME_VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';
const FLAME_FRAG = `
uniform float uT, uK, uSeed; varying vec2 vUv;
float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f); return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
void main(){
  float t = 1.0 - vUv.y;                                   // 0 at the nozzle → 1 at the tip
  float ang = vUv.x * 6.2831;
  float turb = n(vec2(vUv.x * 9.0 + uSeed, t * 7.0 - uT * 11.0)) * 0.6 + n(vec2(vUv.x * 21.0, t * 15.0 - uT * 19.0)) * 0.4;
  float diamonds = 0.75 + 0.25 * sin(t * 34.0 - uT * 4.0) * (1.0 - t);   // shock diamonds near the bell
  vec3 hot = vec3(1.0, 0.86, 0.55), mid = vec3(1.0, 0.48, 0.1), cool = vec3(0.75, 0.16, 0.04);
  vec3 c = mix(hot, mid, smoothstep(0.0, 0.35, t)); c = mix(c, cool, smoothstep(0.35, 0.9, t));
  float a = pow(1.0 - t, 1.3) * (0.55 + 0.6 * turb) * diamonds * uK;
  a *= smoothstep(1.0, 0.75, t + turb * 0.25);
  gl_FragColor = vec4(min(c * a * 1.25, vec3(1.0)), a);
}`;

export class RocketKit {
  constructor(game) {
    this.g = game; const M = game.M, scene = game.scene;
    this.kit = new THREE.Group(); scene.add(this.kit);          // everything that flies with the jar
    this.U = { uT: { value: 0 } };
    // ---------- fins ----------
    const sh = new THREE.Shape();
    sh.moveTo(0, 0); sh.lineTo(0, 1.75); sh.lineTo(2.0, 1.9); sh.bezierCurveTo(3.2, 3.6, 4.4, 6.4, 5.05, 7.6); sh.lineTo(5.45, 7.2); sh.bezierCurveTo(5.6, 4.6, 5.45, 2.0, 5.2, 0); sh.lineTo(0, 0);
    const finGeo = new THREE.ExtrudeGeometry(sh, { depth: 0.34, bevelEnabled: true, bevelThickness: 0.07, bevelSize: 0.07, bevelSegments: 3, curveSegments: 24 }).translate(0, 0, -0.17);
    const red = new THREE.MeshStandardMaterial({ color: 0xc8281c, roughness: 0.42, metalness: 0.25 });
    const cream = new THREE.MeshStandardMaterial({ color: 0xf3e6c6, roughness: 0.5, metalness: 0.1 });
    // leading-edge stripe: a thin extrusion of the outer edge only
    const st = new THREE.Shape(); st.moveTo(2.0, 1.9); st.bezierCurveTo(3.2, 3.6, 4.4, 6.4, 5.05, 7.6); st.lineTo(5.45, 7.2); st.bezierCurveTo(4.7, 6.0, 3.6, 3.5, 2.55, 1.86); st.lineTo(2.0, 1.9);
    const stripeGeo = new THREE.ExtrudeGeometry(st, { depth: 0.5, bevelEnabled: false, curveSegments: 20 }).translate(0, 0, -0.25);
    this.fins = FIN_A.map((a, k) => {
      const piv = new THREE.Group(); piv.rotation.y = -a; this.kit.add(piv);
      const fin = new THREE.Group(); fin.position.x = O + 0.05; piv.add(fin);
      const m = new THREE.Mesh(finGeo, red); m.castShadow = true; m.receiveShadow = true; fin.add(m);
      const s = new THREE.Mesh(stripeGeo, cream); s.castShadow = true; fin.add(s);
      // big painted number on each fin
      const num = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 1.6), new THREE.MeshStandardMaterial({ map: canvasTex(textCanvas(256, 256, (x, w, h) => { x.clearRect(0, 0, w, h); x.fillStyle = '#f3e6c6'; x.font = '200px Luck, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(String(k + 1), w / 2, h / 2 + 12); }), true), transparent: true, alphaTest: 0.2, roughness: 0.5, polygonOffset: true, polygonOffsetFactor: -3 }));
      num.position.set(3.6, 2.4, 0.25); fin.add(num); const nb = num.clone(); nb.position.z = -0.25; nb.rotation.y = Math.PI; fin.add(nb);
      return { piv, fin, a, k };
    });
    // rivets along the fin roots (instanced, cheap)
    const rg = new THREE.SphereGeometry(0.05, 8, 6), m4 = new THREE.Matrix4();
    this.fins.forEach(f => { const r = new THREE.InstancedMesh(rg, M.chrome, 18); let n = 0; for (const z of [-0.24, 0.24]) for (let j = 0; j < 9; j++) { m4.makeTranslation(0.25 + j * 0.55, 0.32, z); r.setMatrixAt(n++, m4); } f.fin.add(r); });
    // ---------- booster pods + bell nozzles ----------
    const bell = new THREE.LatheGeometry([[0.36, 0.62], [0.42, 0.5], [0.6, 0.25], [0.82, 0.02], [0.86, 0], [0.8, 0.02], [0.55, 0.25], [0.36, 0.5], [0.3, 0.62]].map(p => new THREE.Vector2(p[0], p[1])), 40);
    const bellMat = new THREE.MeshStandardMaterial({ color: 0x3a3632, roughness: 0.35, metalness: 0.9, emissive: 0xff5a10, emissiveIntensity: 0 });
    this.bellMat = bellMat;
    const flameGeo = new THREE.CylinderGeometry(0.62, 0.12, 1, 28, 12, true).translate(0, -0.5, 0);
    this.pods = POD_A.map((a, k) => {
      const piv = new THREE.Group(); piv.rotation.y = -a; this.kit.add(piv);
      const pod = new THREE.Group(); pod.position.set(O + 0.7, 0, 0); piv.add(pod);
      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.66, 1.4, 32), cream); body.position.y = 1.25; body.castShadow = true; pod.add(body);
      const cap = new THREE.Mesh(new THREE.SphereGeometry(0.62, 24, 12, 0, TAU, 0, Math.PI / 2), red); cap.position.y = 1.95; cap.scale.y = 0.9; cap.castShadow = true; pod.add(cap);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.66, 0.05, 8, 32).rotateX(Math.PI / 2), M.brass); ring.position.y = 0.8; pod.add(ring);
      const b = new THREE.Mesh(bell, bellMat); b.position.y = 0.0; pod.add(b);
      const strut = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.22, 0.2), M.metal); strut.position.set(-0.55, 1.4, 0); pod.add(strut);
      // flames: an outer billow and an inner core (independent noise seeds)
      const fl = [];
      for (const [r, s] of [[1.0, 1.0], [0.55, 0.7]]) {
        const mat = new THREE.ShaderMaterial({ uniforms: { uT: this.U.uT, uK: { value: 0 }, uSeed: { value: k * 3.1 + r * 7 } }, vertexShader: FLAME_VERT, fragmentShader: FLAME_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
        const f = new THREE.Mesh(flameGeo, mat); f.scale.set(r, 0.001, r); f.position.y = 0.02; f.visible = false; f.frustumCulled = false; pod.add(f); fl.push({ m: f, s, mat });
      }
      return { piv, pod, a, fl };
    });
    // ---------- livery band ----------
    const band = canvasTex(textCanvas(2048, 128, (x, w, h) => {
      x.fillStyle = '#c8281c'; x.fillRect(0, 0, w, h); x.fillStyle = '#f3e6c6'; x.fillRect(0, 8, w, 6); x.fillRect(0, h - 14, w, 6);
      x.font = '84px Luck, sans-serif'; x.textBaseline = 'middle'; x.textAlign = 'center';
      for (let k = 0; k < 3; k++) { x.fillStyle = '#f3e6c6'; x.fillText('GÉRARD-1  ★', (k + 0.5) * w / 3, h / 2 + 6); }
    }), true);
    this.band = new THREE.Mesh(new THREE.CylinderGeometry(O + 0.05, O + 0.05, 1.5, 96, 1, true), new THREE.MeshStandardMaterial({ map: band, roughness: 0.45, metalness: 0.1 }));
    this.band.position.y = 24.6; this.band.visible = false; this.kit.add(this.band);
    // ---------- nose cone ----------
    const conePts = []; for (let k = 0; k <= 24; k++) { const t = k / 24; conePts.push(new THREE.Vector2((O + 0.16) * Math.pow(1 - t, 0.62) + 0.001, t * 10.5)); }
    const coneTex = canvasTex(textCanvas(64, 512, (x, w, h) => { for (let k = 0; k < 8; k++) { x.fillStyle = k % 2 ? '#f3e6c6' : '#c8281c'; x.fillRect(0, k * h / 8, w, h / 8); } }), true);
    this.cone = new THREE.Group(); this.kit.add(this.cone); this.cone.visible = false;
    const cm = new THREE.Mesh(new THREE.LatheGeometry(conePts, 96), new THREE.MeshStandardMaterial({ map: coneTex, roughness: 0.4, metalness: 0.2 })); cm.castShadow = true; this.cone.add(cm);
    const lip = new THREE.Mesh(new THREE.TorusGeometry(O + 0.16, 0.16, 10, 96).rotateX(Math.PI / 2), M.brass); this.cone.add(lip);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.35, 16, 12), M.brass); tip.position.y = 10.6; this.cone.add(tip);
    const ant = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 2.6, 6), M.chrome); ant.position.y = 12; this.cone.add(ant);
    this.coneRest = JAR.rim + 0.2;
    // ---------- parachute (a giant potato sack) ----------
    this.chute = new THREE.Group(); this.chute.visible = false; scene.add(this.chute);
    const sackTex = canvasTex(textCanvas(1024, 512, (x, w, h) => {
      x.fillStyle = '#b89a62'; x.fillRect(0, 0, w, h);
      x.globalAlpha = 0.18; for (let k = 0; k < w; k += 6) { x.fillStyle = k % 12 ? '#000' : '#fff'; x.fillRect(k, 0, 2, h); } for (let k = 0; k < h; k += 6) { x.fillStyle = k % 12 ? '#000' : '#fff'; x.fillRect(0, k, w, 2); }
      x.globalAlpha = 1; x.fillStyle = '#5a2c10'; x.font = '120px Marker, cursive'; x.textAlign = 'center'; x.textBaseline = 'middle';
      x.fillText('PATATES', w * 0.25, h * 0.45); x.fillText('25 kg', w * 0.75, h * 0.6);
    }), true);
    const canopyPts = []; for (let k = 0; k <= 20; k++) { const a = k / 20 * Math.PI * 0.46; canopyPts.push(new THREE.Vector2(Math.sin(a) * 13 + 0.01, Math.cos(a) * 7)); }
    const canopy = new THREE.Mesh(new THREE.LatheGeometry(canopyPts, 48), new THREE.MeshStandardMaterial({ map: sackTex, roughness: 0.95, side: THREE.DoubleSide }));
    canopy.position.y = 18; canopy.castShadow = true; this.chute.add(canopy); this.canopy = canopy;
    // shroud lines from the canopy rim down to the cone tip
    const lines = [], rimY = 18 + Math.cos(Math.PI * 0.46) * 7, rimR = Math.sin(Math.PI * 0.46) * 13;
    for (let k = 0; k < 16; k++) { const a = k / 16 * TAU; lines.push(Math.cos(a) * rimR, rimY, Math.sin(a) * rimR, 0, 0, 0); }
    const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
    this.chute.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x3a2a1a })));
    // ---------- state ----------
    this.rise = FIN_A.map(() => 0); this.podRise = POD_A.map(() => 0);
    this.setRevealed(0);
    this.lift = 0; this.burn = 0; this.time = 0;
  }
  // 0 = buried, 1 = fully out. Per-part staggering is handled by `reveal(t)`.
  setRevealed(k) { for (let i = 0; i < 4; i++) { this.rise[i] = k; this.podRise[i] = k; } this.band.visible = k > 0.5; this._place(); }
  // story-driven staggered reveal, t in seconds since the lever: fins at 0.6 s intervals, pods after
  reveal(t) {
    for (let i = 0; i < 4; i++) { const a = clamp((t - 0.4 - i * 0.65) / 1.3, 0, 1); this.rise[i] = a ? easeOutBack(a, 2.2) : 0; const b = clamp((t - 3.2 - i * 0.35) / 1.0, 0, 1); this.podRise[i] = b ? easeOutBack(b, 1.8) : 0; }
    this.band.visible = t > 5.4; this._place();
  }
  _place() {
    this.fins.forEach((f, i) => { f.fin.position.y = -8.2 * (1 - this.rise[i]); f.fin.rotation.x = (1 - Math.min(1, this.rise[i])) * 0.12 * (i % 2 ? 1 : -1); });
    this.pods.forEach((p, i) => { p.pod.position.y = -3.4 * (1 - this.podRise[i]); });
  }
  // the parts of the real jar that fly
  _parts() {
    const m = this.g.machine; if (this._p) return this._p;
    const list = [m.jarMesh, m.fillSide, m.fillTopMesh, m.grad, m.tape, ...(m.jarRings || [])].filter(Boolean);
    this._p = list.map(o => ({ o, y: o.position.y })); return this._p;
  }
  // vertical lift (metres) applied to the jar, its fill and the kit
  setLift(y) {
    this.lift = y;
    for (const p of this._parts()) p.o.position.y = p.y + y;
    const U = this.g.machine.jarFill.U; U.uJYb.value = JAR.yb + y; U.uJTop.value = this.g.machine.fillTop + y;
    this.kit.position.y = y;
  }
  // 0..1 flames; also heats the bells
  setBurn(k) {
    this.burn = k;
    for (const p of this.pods) for (const f of p.fl) { f.m.visible = k > 0.01; f.mat.uniforms.uK.value = k; f.m.scale.y = Math.max(0.001, (2.5 + k * 9) * f.s * (0.92 + Math.random() * 0.16)); }
    this.bellMat.emissiveIntensity = k * 1.4;
  }
  coneAt(k) { this.cone.visible = k > 0; this.cone.position.y = this.coneRest + (1 - k) * 46; this.cone.rotation.y = (1 - k) * 9; }
  // ground plume around the pods: sand billowing out radially
  plume(dt, k, fx, groundY = 0) {
    if (k <= 0.02) return;
    const n = Math.ceil(dt * 260 * k);
    for (let i = 0; i < n; i++) {
      const p = this.pods[i % 4], a = p.a + (Math.random() - 0.5) * 1.1, r = O + 0.7 + Math.random() * 2, sp = 5 + Math.random() * 11 * k;
      const c = 0.62 + Math.random() * 0.15;
      fx.soft.emit(Math.cos(a) * r, groundY + 0.4 + Math.random() * 0.6, Math.sin(a) * r, Math.cos(a) * sp, 0.5 + Math.random() * 2.2, Math.sin(a) * sp, 2.2 + Math.random() * 2.2, 0.9 + Math.random() * 0.9, 3.2, -0.15, 0.9, c * 1.12, c * 0.95, c * 0.72, 0.42);
    }
  }
  // exhaust trail behind the flying jar (pods at the current lift)
  trail(dt, k, fx) {
    const y = this.lift, n = Math.ceil(dt * 90 * k);
    for (let i = 0; i < n; i++) { const p = this.pods[i % 4], a = p.a, r = O + 0.7; const c = 0.7 + Math.random() * 0.12; fx.soft.emit(Math.cos(a) * r + (Math.random() - 0.5), y - 2 - Math.random() * 6, Math.sin(a) * r + (Math.random() - 0.5), (Math.random() - 0.5) * 2, -3 - Math.random() * 4, (Math.random() - 0.5) * 2, 3 + Math.random() * 2, 1.2 + Math.random(), 2.2, 0, 0.6, c, c * 0.93, c * 0.85, 0.35); }
  }
  // parachute: y of the jar base, sway angle
  setChute(on, y = 0, sway = 0, open = 1) {
    this.chute.visible = on; if (!on) return;
    this.chute.position.set(JAR.x, y + JAR.rim + 10.5, JAR.z); this.chute.rotation.z = sway; this.chute.rotation.x = sway * 0.6;
    this.canopy.scale.set(0.2 + open * 0.8, 0.3 + open * 0.7, 0.2 + open * 0.8);
  }
  update(dt) { this.time += dt; this.U.uT.value = this.time; if (this.burn > 0) this.setBurn(this.burn); }
  // colliders for the fins and pods once they are out
  colliders() {
    const out = [];
    for (const f of this.fins) for (const r of [O + 1.2, O + 2.6, O + 4.0, O + 5.0]) out.push({ x: Math.cos(f.a) * r, z: Math.sin(f.a) * r, r: 0.42 });
    for (const p of this.pods) out.push({ x: Math.cos(p.a) * (O + 0.7), z: Math.sin(p.a) * (O + 0.7), r: 0.75 });
    return out;
  }
}
