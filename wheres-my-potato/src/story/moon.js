import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { vnoise3, clamp, damp, smoother, rng } from '../core/util.js';

// =====================================================================================
// LA LUNE-PATATE — a living potato the size of a moon, hanging in the sky.
// A lumpy sculpted tuber (noise lumps + real craters + sprout "eyes" of a potato), with a
// face: two big glossy eyes (sclera, iris, pupil, catch-light) under potato-skin eyelids that
// blink and squint, bushy sprout eyebrows, and a mouth that can yawn open.
// It lives at "infinity": it follows the camera (like the sky) at a fixed bearing, so its size
// on screen is purely the story's `approach` (a point near the sun → half the sky).
// `shatter()` breaks it into tumbling chunks for the finale.
// =====================================================================================
const D = 380;                      // render distance (inside the sky sphere, before far plane)
const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _q = new THREE.Quaternion(), _m = new THREE.Matrix4();

// lumpy potato body: displaced sphere with craters, vertex-coloured
export function potatoGeo(seed, seg = 128) {
  const r = rng(seed), geo = mergeVertices(new THREE.SphereGeometry(1, seg, Math.round(seg * 0.72)).deleteAttribute('uv').deleteAttribute('normal'));
  const craters = [];
  for (let k = 0; k < 26; k++) {
    const u = r() * 2 - 1, a = r() * Math.PI * 2, s = Math.sqrt(1 - u * u);
    const c = new THREE.Vector3(Math.cos(a) * s, u, Math.sin(a) * s);
    // keep the face area (front, +z) almost clear so the face reads
    if (c.z > 0.55 && Math.abs(c.y) < 0.6) continue;
    craters.push({ c, r: 0.05 + r() * r() * 0.22, d: 0.02 + r() * 0.035 });
  }
  const sprouts = []; // the little dimples of a real potato
  for (let k = 0; k < 40; k++) { const u = r() * 2 - 1, a = r() * Math.PI * 2, s = Math.sqrt(1 - u * u); sprouts.push(new THREE.Vector3(Math.cos(a) * s, u, Math.sin(a) * s)); }
  const p = geo.attributes.position, col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    _v.fromBufferAttribute(p, i).normalize();
    let h = 0.09 * vnoise3(_v.x * 1.6 + seed, _v.y * 1.6, _v.z * 1.6) + 0.035 * vnoise3(_v.x * 4.5, _v.y * 4.5 + seed, _v.z * 4.5) + 0.012 * vnoise3(_v.x * 13, _v.y * 13, _v.z * 13 + seed);
    let dark = 0, rim = 0;
    for (const c of craters) {
      const d = _v.distanceTo(c.c) / c.r;
      if (d < 1.35) { const bowl = d < 1 ? -(1 - d * d) * c.d : 0, lip = Math.exp(-Math.pow((d - 1.05) / 0.16, 2)) * c.d * 0.55; h += bowl + lip; dark = Math.max(dark, d < 1 ? (1 - d) * 0.9 : 0); rim = Math.max(rim, lip / c.d); }
    }
    for (const s of sprouts) { const d = _v.distanceTo(s) / 0.035; if (d < 1) { h -= (1 - d * d) * 0.012; dark = Math.max(dark, (1 - d) * 0.8); } }
    // potato silhouette: a bit long, a bit flat, one end fatter
    const sx = 1.22 + 0.06 * _v.x, sy = 0.94, sz = 1.0;
    _w.set(_v.x * sx, _v.y * sy, _v.z * sz).multiplyScalar(1 + h);
    p.setXYZ(i, _w.x, _w.y, _w.z);
    const n = vnoise3(_v.x * 7, _v.y * 7, _v.z * 7 + 3) * 0.5 + 0.5;
    const base = [0.86 + n * 0.08, 0.64 + n * 0.08, 0.36 + n * 0.06];
    const k = dark * 0.55, l = rim * 0.12;
    col[i * 3] = Math.pow(base[0] * (1 - k) + l, 2.2); col[i * 3 + 1] = Math.pow(base[1] * (1 - k * 1.1) + l, 2.2); col[i * 3 + 2] = Math.pow(base[2] * (1 - k * 1.25) + l * 0.7, 2.2);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return geo;
}

class Eye {
  constructor(parent, skin, side) {
    this.side = side;
    this.g = new THREE.Group(); parent.add(this.g);
    const R = 0.17;
    const white = new THREE.MeshStandardMaterial({ color: 0xfff6ea, roughness: 0.18, metalness: 0, emissive: 0x2a2520, fog: false });
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(R, 48, 32), white); this.g.add(this.ball);
    // iris + pupil + catch-light live on a pivot that rotates to look around
    this.look = new THREE.Group(); this.g.add(this.look);
    const iris = new THREE.Mesh(new THREE.SphereGeometry(R * 1.004, 40, 20, 0, Math.PI * 2, 0, 0.62), new THREE.MeshStandardMaterial({ color: 0x5a3a1c, roughness: 0.25, emissive: 0x120800, fog: false }));
    iris.rotation.x = Math.PI / 2; this.look.add(iris);
    const pupil = new THREE.Mesh(new THREE.SphereGeometry(R * 1.008, 32, 12, 0, Math.PI * 2, 0, 0.3), new THREE.MeshBasicMaterial({ color: 0x050302, fog: false }));
    pupil.rotation.x = Math.PI / 2; this.look.add(pupil); this.pupil = pupil;
    const glint = new THREE.Mesh(new THREE.SphereGeometry(R * 0.11, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false }));
    glint.position.set(-R * 0.28, R * 0.3, R * 0.93); this.g.add(glint); // fixed: it reflects the sky, not the gaze
    // eyelids: two potato-skin shells hinged on the eye's horizontal axis
    const lidGeo = new THREE.SphereGeometry(R * 1.07, 40, 16, 0, Math.PI * 2, 0, Math.PI / 2);
    this.up = new THREE.Mesh(lidGeo, skin); this.lo = new THREE.Mesh(lidGeo, skin);
    this.upP = new THREE.Group(); this.loP = new THREE.Group(); this.upP.add(this.up); this.loP.add(this.lo); this.g.add(this.upP, this.loP);
    this.lo.rotation.x = Math.PI; // the lower shell points down
    // bushy eyebrow: a row of sprout lumps
    this.brow = new THREE.Group(); this.g.add(this.brow);
    const sg = new THREE.SphereGeometry(1, 12, 8), sm = new THREE.MeshStandardMaterial({ color: 0x6f5a2a, roughness: 0.9, vertexColors: false, fog: false });
    for (let k = 0; k < 7; k++) { const t = k / 6 - 0.5, b = new THREE.Mesh(sg, sm); b.scale.set(0.045, 0.028 + Math.sin((k / 6) * Math.PI) * 0.012, 0.03); b.position.set(t * 0.34, Math.cos(t * 2.4) * 0.03, 0); b.rotation.z = t * 0.6; this.brow.add(b); }
    this.brow.position.set(0, R * 1.35, R * 0.55);
    this.open = 1; this.lx = 0; this.ly = 0;
  }
  set(open, lx, ly, browY, browTilt, squint) {
    // upper lid swings from covering (closed) to tucked up; lower lid rises a little when squinting
    const o = clamp(open, 0, 1);
    this.upP.rotation.x = -0.4 + (1 - o) * 1.95 + squint * 0.55; // +π/2 ≈ the cap covers the front
    this.loP.rotation.x = 0.45 - (1 - o) * 0.6 - squint * 0.55;
    this.look.rotation.set(-ly * 0.5, lx * 0.6, 0);
    this.brow.position.y = 0.17 * 1.35 + browY * 0.06;
    this.brow.rotation.z = this.side * browTilt * 0.5;
  }
}

export class MoonPotato {
  constructor(game, { seed = 7, mustache = false, dir = new THREE.Vector3(0.58, 0.36, -0.73) } = {}) {
    this.g = game; this.dir = dir.clone().normalize();
    const skin = this.skin = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0, emissive: 0xffc27a, emissiveIntensity: 0, fog: false });
    this.root = new THREE.Group(); this.root.visible = false; this.root.renderOrder = -5;
    this.body = new THREE.Group(); this.root.add(this.body);
    this.geo = potatoGeo(seed);
    this.mesh = new THREE.Mesh(this.geo, skin); this.body.add(this.mesh);
    // face on the +z side
    this.eyes = [new Eye(this.body, skin, -1), new Eye(this.body, skin, 1)];
    this.eyes[0].g.position.set(-0.3, 0.2, 0.86); this.eyes[1].g.position.set(0.3, 0.2, 0.86);
    this.eyes[0].g.rotation.y = -0.28; this.eyes[1].g.rotation.y = 0.28;
    // mouth: dark cavity + tongue + lip ring; `mouth` 0 = closed line, 1 = huge yawn
    this.mouthG = new THREE.Group(); this.mouthG.position.set(0, -0.32, 0.9); this.mouthG.rotation.x = -0.2; this.body.add(this.mouthG);
    const cav = new THREE.Mesh(new THREE.SphereGeometry(0.2, 32, 16), new THREE.MeshBasicMaterial({ color: 0x1a0806, fog: false })); cav.scale.set(1.3, 1, 0.35); this.mouthG.add(cav); this.cav = cav;
    const tongue = new THREE.Mesh(new THREE.SphereGeometry(0.12, 24, 12), new THREE.MeshStandardMaterial({ color: 0xc0504a, roughness: 0.4, fog: false })); tongue.scale.set(1.2, 0.45, 0.6); tongue.position.set(0, -0.09, 0.02); this.mouthG.add(tongue); this.tongue = tongue;
    const lip = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.035, 12, 48), skin); lip.scale.set(1.3, 1, 1); this.mouthG.add(lip); this.lip = lip;
    // cheeks (blush) make it cute rather than scary
    const blush = new THREE.MeshBasicMaterial({ color: 0xff8a6a, transparent: true, opacity: 0.35, depthWrite: false, fog: false });
    for (const s of [-1, 1]) { const c = new THREE.Mesh(new THREE.CircleGeometry(0.11, 24), blush); c.position.set(s * 0.52, -0.12, 0.83); c.rotation.y = s * 0.55; this.body.add(c); }
    if (mustache) this._mustache(skin);
    // shatter chunks (built once, hidden)
    this.chunks = [];
    const cr = rng(seed + 11);
    for (let k = 0; k < 9; k++) {
      const m = new THREE.Mesh(this.geo, skin); m.visible = false; const s = 0.28 + cr() * 0.22; m.scale.setScalar(s);
      const a = cr() * Math.PI * 2, u = cr() * 2 - 1, q = Math.sqrt(1 - u * u);
      m.userData = { p0: new THREE.Vector3(Math.cos(a) * q, u, Math.sin(a) * q).multiplyScalar(0.55), v: new THREE.Vector3(Math.cos(a) * q, u, Math.sin(a) * q).multiplyScalar(0.25 + cr() * 0.35), w: new THREE.Vector3(cr() - 0.5, cr() - 0.5, cr() - 0.5).multiplyScalar(3), s };
      this.root.add(m); this.chunks.push(m);
    }
    game.scene.add(this.root);
    // state (all smoothed)
    this.approach = 0; this.approachT = 0;          // 0 → a dot, 1 → fills a third of the sky
    this.awake = 0; this.awakeT = 0;                // eyes open
    this.mouth = 0; this.mouthT = 0;
    this.mood = 'sleep'; this.wob = 0; this.time = 0; this.blinkT = 3; this.blinkK = 0;
    this.gaze = new THREE.Vector2(); this.gazeT = new THREE.Vector2(); this.shaking = 0;
    this.broken = 0; this.offset = new THREE.Vector3(); // extra world offset (finale fly-in)
  }
  _mustache(skin) {
    const mm = new THREE.MeshStandardMaterial({ color: 0x3a2412, roughness: 0.85, fog: false });
    for (const s of [-1, 1]) {
      const curve = new THREE.CatmullRomCurve3([new THREE.Vector3(0, 0, 0), new THREE.Vector3(s * 0.18, -0.04, 0.02), new THREE.Vector3(s * 0.34, 0.02, 0), new THREE.Vector3(s * 0.42, 0.12, -0.04)]);
      const t = new THREE.Mesh(new THREE.TubeGeometry(curve, 24, 0.05, 10, false), mm); t.position.set(0, -0.16, 0.95); this.body.add(t);
      const tip = new THREE.Mesh(new THREE.SphereGeometry(0.05, 10, 8), mm); tip.position.set(s * 0.42, -0.04, 0.91); this.body.add(tip);
    }
  }
  show(on) { this.root.visible = on; }
  shatter() { this.broken = 0.0001; this.mesh.visible = false; this.eyes.forEach(e => (e.g.visible = false)); this.mouthG.visible = false; this.body.children.forEach(c => (c.visible = false)); this.chunks.forEach(c => { c.visible = true; c.position.copy(c.userData.p0); }); }
  restore() { this.broken = 0; this.mesh.visible = true; this.body.children.forEach(c => (c.visible = true)); this.eyes.forEach(e => (e.g.visible = true)); this.mouthG.visible = true; this.chunks.forEach(c => (c.visible = false)); }
  // where it is in the world right now (for cinematics: look at it, fly toward it)
  worldPos(out) { return out.copy(this.root.position); }
  radius() { return this.root.scale.x; }
  update(dt, cam) {
    if (!this.root.visible) return;
    this.time += dt; const t = this.time;
    this.approach = damp(this.approach, this.approachT, 0.9, dt);
    this.awake = damp(this.awake, this.awakeT, 2.2, dt);
    this.mouth = damp(this.mouth, this.mouthT, 3.5, dt);
    this.shaking = Math.max(0, this.shaking - dt * 0.6);
    // size: angular radius from ~1.6° to ~24°
    const ang = THREE.MathUtils.degToRad(1.6 + 22 * smoother(clamp(this.approach, 0, 1.3) / 1.3) * 1.3);
    const R = D * Math.tan(ang);
    this.root.position.copy(cam.position).addScaledVector(this.dir, D).add(this.offset);
    this.root.scale.setScalar(R);
    // faces the viewer, with a slow lazy roll + bob; shaking when angry/hit
    _m.lookAt(this.root.position, cam.position, _w.set(0, 1, 0)); this.root.quaternion.setFromRotationMatrix(_m);
    this.root.rotateY(Math.PI); // lookAt points -z at the target; the face is on +z
    const sh = this.shaking;
    this.body.rotation.set(Math.sin(t * 0.21) * 0.06 + (Math.random() - 0.5) * sh * 0.08, Math.sin(t * 0.13) * 0.1 + (Math.random() - 0.5) * sh * 0.08, Math.sin(t * 0.17) * 0.05 + (Math.random() - 0.5) * sh * 0.05);
    // glow at night so it never vanishes into the dark sky
    this.skin.emissiveIntensity = 0.04 + (this.g.field?.night || 0) * 0.22;
    // blinking (only when awake), with a quick-close / slower-open curve
    this.blinkT -= dt;
    if (this.blinkT <= 0) { this.blinkT = 2.5 + Math.random() * 4; this.blinkK = 1; }
    this.blinkK = Math.max(0, this.blinkK - dt * 5);
    const blink = this.blinkK > 0 ? Math.sin(this.blinkK * Math.PI) : 0;
    // gaze drifts toward its target, with tiny saccades
    if (Math.random() < dt * 0.8) this.gazeT.set(this.gazeT.x + (Math.random() - 0.5) * 0.2, this.gazeT.y + (Math.random() - 0.5) * 0.15);
    this.gaze.x = damp(this.gaze.x, this.gazeT.x, 6, dt); this.gaze.y = damp(this.gaze.y, this.gazeT.y, 6, dt);
    const M = { sleep: [0, 0, 0], awake: [0.1, 0, 0], angry: [-0.6, 1, 0.45], hungry: [0.8, -0.4, 0], shock: [1.2, -0.6, -0.2], happy: [0.5, -0.3, 0.3] }[this.mood] || [0, 0, 0];
    const open = this.awake * (1 - blink) * (this.mood === 'shock' ? 1.15 : 1);
    for (const e of this.eyes) e.set(open, this.gaze.x, this.gaze.y, M[0], M[1], M[2] * this.awake);
    // mouth: a closed smile line → open yawn; sleeping mouth breathes slowly
    const mo = Math.max(this.mouth, this.mood === 'sleep' ? 0.08 + Math.sin(t * 0.8) * 0.05 : 0);
    this.cav.scale.set(1.3, 0.08 + mo * 1.3, 0.35); this.lip.scale.set(1.3, 0.12 + mo * 1.25, 1); this.tongue.visible = mo > 0.25; this.tongue.position.y = -0.04 - mo * 0.12;
    // shatter: chunks drift apart, tumbling, then fall out of the sky
    if (this.broken > 0) {
      this.broken += dt;
      for (const c of this.chunks) { const u = c.userData; c.position.addScaledVector(u.v, dt); u.v.y -= dt * 0.06; c.rotation.x += u.w.x * dt * 0.3; c.rotation.y += u.w.y * dt * 0.3; c.rotation.z += u.w.z * dt * 0.3; c.scale.setScalar(u.s * Math.max(0, 1 - this.broken / 14)); }
    }
  }
}

// =====================================================================================
// SPACE DOME — the black of space for the finale's orbital shots: a deep navy→black
// gradient with a thin warm/blue atmospheric limb below, and ~1800 stars of varied size
// and tint that twinkle softly. Follows the camera; drawn first, behind everything.
// =====================================================================================
export class SpaceDome {
  constructor(scene) {
    const g = this.root = new THREE.Group(); g.visible = false; g.renderOrder = -10; scene.add(g);
    const sky = new THREE.Mesh(new THREE.SphereGeometry(820, 48, 24), new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { uLimb: { value: new THREE.Vector3(0, -1, 0) } },
      vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `varying vec3 vD; uniform vec3 uLimb;
        void main(){
          float d = dot(vD, uLimb);                      // 1 = straight down toward the planet
          vec3 c = mix(vec3(0.004,0.006,0.018), vec3(0.012,0.02,0.055), smoothstep(-0.2, 0.6, d));
          float limb = smoothstep(0.55, 0.78, d) * (1.0 - smoothstep(0.78, 0.86, d));
          c += vec3(0.95,0.55,0.25) * limb * 0.55 + vec3(0.25,0.45,0.9) * smoothstep(0.7, 0.8, d) * 0.35;
          c = mix(c, vec3(0.62,0.48,0.3), smoothstep(0.84, 0.9, d));  // the desert planet itself
          gl_FragColor = vec4(c, 1.0);
        }` }));
    sky.renderOrder = -10; g.add(sky);
    const N = 1800, pos = new Float32Array(N * 3), col = new Float32Array(N * 3), sz = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const u = Math.random() * 2 - 1, a = Math.random() * 6.283, r = Math.sqrt(1 - u * u);
      pos.set([Math.cos(a) * r * 780, u * 780, Math.sin(a) * r * 780], i * 3);
      const tint = Math.random(); col.set(tint < 0.2 ? [1, 0.8, 0.6] : tint < 0.35 ? [0.7, 0.8, 1] : [1, 0.97, 0.92], i * 3);
      sz[i] = Math.pow(Math.random(), 6) * 3.2 + 0.7;
    }
    const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.BufferAttribute(pos, 3)); sg.setAttribute('color', new THREE.BufferAttribute(col, 3)); sg.setAttribute('size', new THREE.BufferAttribute(sz, 1));
    this.starMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending, uniforms: { uT: { value: 0 }, uPx: { value: 1 } },
      vertexShader: `attribute float size; attribute vec3 color; varying vec3 vC; varying float vA; uniform float uT, uPx;
        void main(){ vC = color; vA = 0.65 + 0.35 * sin(uT * (1.3 + fract(position.x * 0.137) * 2.5) + position.z);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); gl_PointSize = size * uPx; }`,
      fragmentShader: 'varying vec3 vC; varying float vA; void main(){ vec2 q = gl_PointCoord - 0.5; float d = dot(q,q); if (d > 0.25) discard; gl_FragColor = vec4(vC * vA * smoothstep(0.25, 0.0, d), 1.0); }',
    });
    const stars = new THREE.Points(sg, this.starMat); stars.renderOrder = -9; stars.frustumCulled = false; g.add(stars);
  }
  show(v, sky) { this.root.visible = v; if (sky) sky.visible = !v; }
  update(dt, cam, px) { if (!this.root.visible) return; this.root.position.copy(cam.position); this.starMat.uniforms.uT.value += dt; this.starMat.uniforms.uPx.value = px; }
}
