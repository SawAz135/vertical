import * as THREE from 'three';
import { Cine } from './cine.js';
import { MoonPotato, SpaceDome } from './moon.js';
import { RocketKit } from './rocket.js';
import { JAR, BIN } from '../world/machine.js';
import { SHOP } from '../world/shop.js';
import { ground } from '../world/field.js';
import { digMap } from '../world/dig.js';
import { audio } from '../audio/audio.js';
import { clamp, damp, rng, smoother, easeInCubic, easeOutCubic } from '../core/util.js';

// =====================================================================================
// L'HISTOIRE — « LA LUNE-PATATE »
//  1. Un point dans le ciel        (120 patates ramassées)
//  2. Elle ouvre les yeux           (1 200)   → les MACHINES arrivent chez Gérard
//  3. La marée lunaire              (4 000)   → gravité réduite, patates qui s'envolent
//  4. Le secret du bocal            (9 000)   → le bocal est une FUSÉE (ailerons, réacteurs)
//  5. Décollage !                   (fusée remplie de 20 000 patates, va voir Gérard)
//     compte à rebours, allumage, décollage, poursuite, impact, pluie de patates,
//     retour en parachute-sac, morceaux de lune à ramasser… et le Mari de la Lune.
// Every chapter is a real cinematic (Cine); its final state is re-applied on skip/load.
// =====================================================================================
export const FUEL = 20000;
const CH = [
  { at: 120 }, { at: 1200 }, { at: 4000 }, { at: 9000 },
];
const APPROACH = [0, 0.05, 0.22, 0.38, 0.5, 0.62, 0];
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3();
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const fmt = n => Math.floor(n).toLocaleString('fr-FR');

export class Story {
  constructor(game) {
    this.g = game;
    this.cine = new Cine(game);
    this.moon = new MoonPotato(game, { seed: 7 });
    this.moon2 = new MoonPotato(game, { seed: 21, mustache: true, dir: new THREE.Vector3(-0.3, 0.42, -0.86) });
    this.rocket = new RocketKit(game);
    this.space = new SpaceDome(game.scene);
    this.cool = 8; this.tide = null; this.nextTide = 60; this.rain = 0; this.chunks = []; this.readyTold = false;
    this._lever(); this._goggles();
    this.goalEl = document.createElement('div'); this.goalEl.className = 'story-goal';
    document.getElementById('hud')?.appendChild(this.goalEl);
    this.goalT = 0;
  }
  get ch() { return this.g.stats.story || 0; }
  set ch(v) { this.g.stats.story = v; }

  // ---------- persistent world state for the current chapter (load / skip / end) ----------
  apply() {
    const c = this.ch, m = this.moon;
    m.show(c >= 1 && c < 6); m.restore?.();
    if (c >= 6) m.show(false);
    m.approachT = m.approach = APPROACH[Math.min(c, 5)] + (c === 5 ? 0 : 0);
    m.awakeT = m.awake = c >= 2 ? 1 : 0; m.mood = c >= 5 ? 'angry' : c >= 3 ? 'hungry' : c >= 2 ? 'awake' : 'sleep'; m.mouthT = 0;
    this.moon2.show(c >= 6); this.moon2.approachT = this.moon2.approach = 0.16; this.moon2.awakeT = this.moon2.awake = 0.25; this.moon2.mood = 'angry';
    this.rocket.setRevealed(c >= 4 ? 1 : 0); this.rocket.setLift(0); this.rocket.setBurn(0); this.rocket.coneAt(0); this.rocket.setChute(false);
    this._parts(true);
    if (c >= 4 && !this.collAdded) { this.collAdded = true; this.g.colliders.push(...this.rocket.colliders()); }
    this.goggles.visible = false; this.g.gerardLook = null;
  }
  _parts(vis) { for (const p of this.rocket._parts()) p.o.visible = vis; this.g.machine.setFill(this.g.machine.fillUnits); const jf = this.g.machine.jarFill; if (!vis) for (const m of jf.meshes) m.visible = false; }

  // ---------- props ----------
  _lever() {
    const M = this.g.M, g = new THREE.Group(); g.position.set(SHOP.x - 3.15, 0, SHOP.z - 0.5); this.g.scene.add(g);
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.9, 0.4), M.paintGrey); box.position.y = 0.45; box.castShadow = true; g.add(box);
    const plate = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.2, 0.02), new THREE.MeshStandardMaterial({ color: 0xffd23a, roughness: 0.5 })); plate.position.set(0, 0.68, -0.21); g.add(plate);
    const stripes = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.08, 0.41), new THREE.MeshStandardMaterial({ color: 0x1a1a1a })); stripes.position.y = 0.06; g.add(stripes);
    this.leverArm = new THREE.Group(); this.leverArm.position.set(0, 0.9, 0); g.add(this.leverArm);
    const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.7, 10), M.chrome); arm.position.y = 0.35; this.leverArm.add(arm);
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.08, 16, 12), M.paintRed); knob.position.y = 0.72; this.leverArm.add(knob);
    this.leverArm.rotation.x = -0.6;
    this.leverPos = g.position.clone();
    this.g.colliders?.push?.({ x: g.position.x, z: g.position.z, r: 0.4 });
  }
  _goggles() {
    const head = this.g.shop.npc.head, g = this.goggles = new THREE.Group(); g.visible = false; head.add(g);
    const rim = new THREE.MeshStandardMaterial({ color: 0x1a8ad8, roughness: 0.3 }), lens = new THREE.MeshStandardMaterial({ color: 0x9fe0ff, roughness: 0.05, metalness: 0.2, transparent: true, opacity: 0.55 });
    for (const s of [-1, 1]) {
      const r = new THREE.Mesh(new THREE.TorusGeometry(0.03, 0.008, 8, 20), rim); r.position.set(s * 0.038, 0.125, 0.112); g.add(r);
      const l = new THREE.Mesh(new THREE.CircleGeometry(0.03, 20), lens); l.position.set(s * 0.038, 0.125, 0.115); g.add(l);
    }
    const strap = new THREE.Mesh(new THREE.TorusGeometry(0.105, 0.007, 6, 40), rim); strap.rotation.x = Math.PI / 2; strap.position.set(0, 0.125, 0.0); strap.scale.set(1, 1.1, 1); g.add(strap);
  }

  // ---------- per frame ----------
  update(dt) {
    const g = this.g, cam = g.camera;
    this.moon.update(dt, cam); this.moon2.update(dt, cam); this.rocket.update(dt);
    this.cine.update(dt);
    this.space.update(dt, this.g.camera, this.g.renderer.getPixelRatio());
    this._tide(dt); this._rain(dt); this._chunks(dt);
    if (g.state !== 'play') return;
    this.cool -= dt;
    this.goalT -= dt; if (this.goalT <= 0) { this.goalT = 0.25; this._goal(); }
    if (this.cool > 0 || g.ui.shopOpen || g.ui.panelOpen || g.coop?.guest) return;
    const c = this.ch, s = g.stats;
    if (c < 4 && s.picked >= CH[c].at) { this.cool = 25; g.coop?.onCine('ch' + (c + 1)); [this.ch1, this.ch2, this.ch3, this.ch4][c].call(this); return; }
    if (c === 4 && s.jar >= FUEL) { this.ch = 5; this.apply(); g._save(); }
    if (c === 5) {
      if (!this.readyTold) { this.readyTold = true; g.ui.banner('LA FUSÉE EST PLEINE', '🚀 VA VOIR GÉRARD !'); audio.ui('fanfare'); g.say('ELLE EST PLEINE ! Viens me voir, on la lance ! Maintenant ! Tout de suite !', 'cheer', true); }
      const d = Math.hypot(g.player.pos.x - SHOP.x, g.player.pos.z - (SHOP.z - 1));
      if (d < 4.6) { this.cool = 30; g.coop?.onCine('finale'); this.finale(); }
    }
    if (c >= 3 && c < 6) { this.nextTide -= dt; if (this.nextTide <= 0 && !this.tide) { this.nextTide = 150 + Math.random() * 110; this.startTide(16); } }
  }
  _goal() {
    const c = this.ch, s = this.g.stats, el = this.goalEl;
    const bar = (v, max) => `<span class="bar"><i style="width:${clamp(v / max, 0, 1) * 100}%"></i></span>`;
    let h = '';
    if (c === 1) h = `<b>CH.1</b> 🔭 Un point brille dans le ciel… récolte ${fmt(s.picked)} / 1 200 ${bar(s.picked, 1200)}`;
    else if (c === 2) h = `<b>CH.2</b> 🌕 Construis des MACHINES · récolte ${fmt(s.picked)} / 4 000 ${bar(s.picked, 4000)}`;
    else if (c === 3) h = `<b>CH.3</b> 🌊 Marées lunaires ! récolte ${fmt(s.picked)} / 9 000 ${bar(s.picked, 9000)}`;
    else if (c === 4) h = `<b>CH.4</b> 🚀 Carburant de la fusée : ${fmt(s.jar)} / ${fmt(FUEL)} ${bar(s.jar, FUEL)}`;
    else if (c === 5) h = `<b>CH.5</b> 🚀 LA FUSÉE EST PLEINE ! Va voir Gérard pour le lancement`;
    else if (c >= 6) h = this.chunks.some(k => !k.got && k.landed) ? `🌑 Ramasse les morceaux de lune tombés dans le désert !` : '';
    if (this.tide) h = `🌕 <b>MARÉE LUNAIRE</b> — gravité réduite, saute ! (${Math.ceil(this.tide.t)} s)`;
    if (el.innerHTML !== h) el.innerHTML = h;
  }

  // ---------- shared camera helpers ----------
  moonPoint(from, out, dist = 120) { return out.copy(from).addScaledVector(this.moon.dir, dist); }
  gerardHead(out) { this.g.shop.npc.head.getWorldPosition(out); return out; }
  // a framing of Gérard: camera on his front side (-z), `side` offset, distance, height
  gerardCam(cam, k, d0, d1, side = 0.5, up = 0.05, fov = 38) {
    const h = this.gerardHead(_a), d = d0 + (d1 - d0) * k;
    cam.position.set(h.x + side * d * 0.5, h.y + up, h.z - d); cam.lookAt(h.x, h.y - 0.02, h.z); cam.fov = fov;
  }
  _say(who, text, opts) { return () => this.cine.line(who, text, opts); }
  _eye() { const p = this.g.player; return V(p.pos.x, p.pos.y + 1.62, p.pos.z); }

  // ===================================================================================
  // CHAPITRE 1 — Un point dans le ciel
  // ===================================================================================
  ch1() {
    const g = this.g, m = this.moon, eye = this._eye(), yaw = g.player.yaw;
    const fwd = V(-Math.sin(yaw), -0.15, -Math.cos(yaw)).normalize();
    m.show(true); m.approach = m.approachT = 0.05; m.awake = m.awakeT = 0; m.mood = 'sleep';
    const gl = V(); this.g.gerardLook = this.moonPoint(this.gerardHead(_a), gl, 200);
    this.cine.play([
      { dur: 5.2, cam: (k, t, cam) => { cam.position.copy(eye); _b.copy(eye).addScaledVector(fwd, 10); this.moonPoint(eye, _c, 10); _b.lerp(_c, smoother(clamp((t - 0.8) / 3.6, 0, 1))); cam.lookAt(_b); cam.fov = 70 - k * 12; },
        at: [[0.2, () => this.cine.title('Chapitre 1', 'Un point dans le ciel')], [0.6, () => audio.sting('mystery')], [1.6, this._say('Gérard', 'Hé, petit… Tu vois ce truc, là-haut ?')]] },
      { dur: 5.5, cam: (k, t, cam) => this.gerardCam(cam, k, 2.2, 1.6, -0.7, 0.08, 36),
        at: [[0.3, this._say('Gérard', 'Il n’était pas là hier. Ni avant-hier. Ni… jamais, en fait.', { gesture: 'point', gdur: 4 })]] },
      { dur: 6.5, cam: (k, t, cam) => { const h = this.gerardHead(_a); cam.position.set(h.x + 0.6, h.y + 0.1, h.z - 0.6); this.moonPoint(cam.position, _b); cam.lookAt(_b); cam.fov = 40 - easeInCubic(k) * 36; },
        at: [[2.6, this._say('Gérard', 'On dirait… une PATATE ?!', { gesture: 'shrug' })], [4.2, () => audio.sting('reveal')]] },
    ], () => { this.ch = 1; this.apply(); g._save(); g.ui.toast('🔭 Quelque chose brille dans le ciel… continue la récolte', 'gold'); });
  }

  // ===================================================================================
  // CHAPITRE 2 — Elle ouvre les yeux
  // ===================================================================================
  ch2() {
    const g = this.g, m = this.moon, eye = this._eye();
    m.show(true); m.approach = m.approachT = 0.22; m.awake = m.awakeT = 0; m.mood = 'sleep';
    const base = V(-6, 0, -26); base.y = ground(base.x, base.z) + 0.9;
    this.cine.play([
      { dur: 5, cam: (k, t, cam) => { cam.position.copy(eye); this.moonPoint(eye, _b); cam.lookAt(_b); cam.fov = 12 - k * 2; },
        at: [[0.2, () => this.cine.title('Chapitre 2', 'Elle ouvre les yeux')], [0.8, () => audio.rumble(3.5, 0.35)], [1.2, this._say('Gérard', 'Chut… Elle dort. Elle… ronfle, même.')]] },
      { dur: 4.2, cam: (k, t, cam) => { cam.position.copy(eye); this.moonPoint(eye, _b); _b.y += 1.5; cam.lookAt(_b); cam.fov = 5.5 - k * 1; },
        at: [[1.3, () => { m.awakeT = 1; m.mood = 'shock'; audio.sting('reveal'); audio.rumble(3, 1); g.shake(0.6); }], [2.8, () => { m.mood = 'awake'; m.gazeT.set(0, -0.3); }]] },
      { dur: 4.6, cam: (k, t, cam) => { cam.position.set(base.x + k * 3, base.y + 0.2, base.z); cam.lookAt(JAR.x, 9 + k * 3, JAR.z); cam.fov = 62; },
        at: [[0.1, () => { g.shake(0.9); audio.rumble(4.5, 1.2); this.hop(base, 60, 14); }], [1.4, () => this.hop(base, 50, 18)], [1.6, this._say('Gérard', 'WOUAH ! Ça secoue ! Ma boutique !', { gesture: 'shrug' })], [2.8, () => this.hop(base, 40, 14)]], tick: () => g.shake(0.25) },
      { dur: 5.2, cam: (k, t, cam) => { cam.position.copy(eye); this.moonPoint(eye, _b); cam.lookAt(_b); cam.fov = 8 + k * 2; },
        at: [[0.4, () => { m.mood = 'angry'; m.gazeT.set(0, -0.15); }], [0.8, this._say('La Lune-Patate', '…MES… ENFANTS…')], [2.6, () => { m.mouthT = 0.7; }], [4.2, () => { m.mouthT = 0; m.mood = 'hungry'; }]] },
      { dur: 9.5, cam: (k, t, cam) => this.gerardCam(cam, k, 2.6, 1.9, 0.6, 0.06, 34),
        at: [[0.3, this._say('Gérard', 'Ma grand-mère me l’avait dit : quand le désert déborde de patates, la Patate Mère revient chercher ses enfants…', { gesture: 'count', gdur: 4 })],
          [5.6, this._say('Gérard', '…et ses enfants, c’est TOUTES ces patates ! Il nous faut des machines. Des GROSSES machines !', { gesture: 'point', gdur: 3 })]] },
    ], () => {
      this.ch = 2; this.apply(); g._save();
      g.ui.banner('NOUVEAU', '🏗️ RAYON MACHINES OUVERT'); audio.ui('fanfare');
      g.ui.toast('🏗️ Catapulte géante, Gérobot, Dirigeable : chez Gérard !', 'gold');
    });
  }
  // potatoes hop out of the ground around a point (quakes)
  hop(c, n, r) {
    const d = this.g.dyn, R = rng((Math.random() * 1e9) | 0);
    for (let k = 0; k < n && d.live.length < 700; k++) {
      const a = Math.random() * 6.283, rr = 1 + Math.random() * r, x = c.x + Math.cos(a) * rr, z = c.z + Math.sin(a) * rr;
      const i = d.spawnRandom(R, x, ground(x, z) + 0.06, z); if (i < 0) continue;
      d.setFree(i, (Math.random() - 0.5) * 1.5, 2.5 + Math.random() * 4.5, (Math.random() - 0.5) * 1.5);
    }
  }

  // ===================================================================================
  // CHAPITRE 3 — La marée lunaire
  // ===================================================================================
  ch3() {
    const g = this.g, m = this.moon, eye = this._eye(), p = g.player.pos;
    m.approach = m.approachT = 0.38; m.awake = m.awakeT = 1; m.mood = 'hungry';
    const c0 = V(p.x, 0, p.z);
    this.cine.play([
      { dur: 5, cam: (k, t, cam) => { cam.position.copy(eye); this.moonPoint(eye, _b); cam.lookAt(_b); cam.fov = 9 - k * 1.5; },
        at: [[0.2, () => this.cine.title('Chapitre 3', 'La marée lunaire')], [0.6, () => { m.mouthT = 1; }], [1, this._say('La Lune-Patate', '…J’AI… FAAAIM…')], [3.6, () => { m.mouthT = 0.35; }]] },
      { dur: 7, cam: (k, t, cam) => { const a = 0.4 + k * 0.9; cam.position.set(c0.x + Math.cos(a) * 9, ground(c0.x, c0.z) + 1.2 + k * 11, c0.z + Math.sin(a) * 9); cam.lookAt(c0.x, ground(c0.x, c0.z) + 3 + k * 5, c0.z); cam.fov = 60; },
        at: [[0.2, () => this.startTide(24, c0)], [1.5, this._say('Gérard', 'Elle les ASPIRE ! Les patates s’envolent vers elle !', { gesture: 'point' })]] },
      { dur: 6, cam: (k, t, cam) => { cam.position.set(c0.x, ground(c0.x, c0.z) + 1.6, c0.z); this.moonPoint(cam.position, _b, 40); _c.set(c0.x + 6, 4, c0.z + 6); _c.lerp(_b, 0.4 + k * 0.3); cam.lookAt(_c); cam.fov = 70; },
        at: [[0.5, this._say('Gérard', 'Attrape-les avant qu’elles partent ! Et… tu te sens léger, toi ? SAUTE !', { gesture: 'cheer' })]] },
    ], () => { this.ch = 3; this.apply(); g._save(); if (!this.tide) this.startTide(14); });
  }
  startTide(dur, center) {
    const g = this.g; this.tide = { t: dur, dur, spawn: 0, center }; g.coop?.onTide(dur);
    g.ui.toast('🌕 MARÉE LUNAIRE ! Gravité réduite — saute et ramasse les patates qui flottent !', 'gold');
    audio.rumble(3, 0.6); audio.sting('mystery'); this.moon.mood = 'hungry'; this.moon.mouthT = 0.6;
  }
  _tide(dt) {
    const g = this.g, T = this.tide;
    if (!T) { g.gravMul = damp(g.gravMul ?? 1, 1, 2, dt); return; }
    T.t -= dt; const k = clamp(T.t / T.dur, 0, 1), on = T.t > 0;
    g.gravMul = damp(g.gravMul ?? 1, on ? 0.3 : 1, 1.5, dt);
    this.moon.approachT = APPROACH[Math.min(this.ch, 5)] + (on ? 0.07 : 0);
    if (on) {
      T.spawn += dt * 22;
      const d = g.dyn, R = rng((Math.random() * 1e9) | 0), c = T.center || g.player.pos;
      while (T.spawn >= 1) {
        T.spawn--; if (d.live.length > 560) continue;
        const a = Math.random() * 6.283, r = 2.5 + Math.random() * 15, x = c.x + Math.cos(a) * r, z = c.z + Math.sin(a) * r, y0 = ground(x, z) + 0.05;
        const i = d.spawnRandom(R, x, y0, z); if (i < 0) continue;
        const tgt = V(x + (Math.random() - 0.5) * 3, y0 + 3 + Math.random() * 7, z + (Math.random() - 0.5) * 3);
        d.fly(i, tgt, 2.2 + Math.random() * 1.8, 0, id => d.setFree(id, (Math.random() - 0.5) * 0.8, 0.6, (Math.random() - 0.5) * 0.8));
      }
      if (Math.random() < dt * 0.5) audio.whoosh(null);
    } else if (T.t < -1.5) { this.tide = null; this.moon.mouthT = 0; g.ui.toast('🌕 La marée lunaire est passée.'); }
    void k;
  }

  // ===================================================================================
  // CHAPITRE 4 — Le secret du bocal
  // ===================================================================================
  ch4() {
    const g = this.g, R = this.rocket, lever = this.leverPos;
    R.setRevealed(0);
    let shook = [0, 0, 0, 0, 0, 0, 0, 0];
    this.cine.play([
      { dur: 6, cam: (k, t, cam) => this.gerardCam(cam, k, 2.4, 1.8, -0.6, 0.06, 36),
        at: [[0.2, () => this.cine.title('Chapitre 4', 'Le secret du bocal')], [0.5, this._say('Gérard', 'Bon. Il est temps que je te montre un truc. Un truc que PERSONNE n’a jamais vu.', { gesture: 'count', gdur: 4 })]] },
      { dur: 3.2, cam: (k, t, cam) => { cam.position.set(lever.x + 1.2 - k * 0.3, 1.25, lever.z - 1.3 + k * 0.3); cam.lookAt(lever.x, 0.95, lever.z); cam.fov = 40; },
        tick: (dt, k, t) => { this.leverArm.rotation.x = -0.6 + easeOutCubic(clamp((t - 1.0) / 0.35, 0, 1)) * 1.25 + (t > 1.35 ? Math.sin((t - 1.35) * 30) * Math.exp(-(t - 1.35) * 6) * 0.12 : 0); },
        at: [[1.05, () => { audio.thud('metal', null, 6); audio.creak(null); }], [1.6, () => audio.rumble(8, 1.1)]] },
      { dur: 9, cam: (k, t, cam) => { const a = -2.2 + k * 0.5; cam.position.set(Math.cos(a) * 30, 1.4 + k * 2, Math.sin(a) * 30); cam.lookAt(0, 3 + k * 2, 0); cam.fov = 55; },
        tick: (dt, k, t) => {
          R.reveal(t); g.shake(0.18);
          // sand pours off each part as it breaks out
          R.fins.forEach((f, i) => { const r = R.rise[i]; if (r > 0.02 && r < 0.98) for (let n = 0; n < 4; n++) { const rr = 7.5 + Math.random() * 5; g.fx.soft.emit(Math.cos(f.a) * rr, ground(0, 0) + 0.2 + Math.random() * 1.5, Math.sin(f.a) * rr, (Math.random() - 0.5) * 2, 1 + Math.random() * 2, (Math.random() - 0.5) * 2, 1.5 + Math.random(), 0.5 + Math.random() * 0.5, 2, 1.2, 1, 0.72, 0.6, 0.42, 0.5); } if (r > 0.6 && !shook[i]) { shook[i] = 1; audio.stomp({ x: Math.cos(f.a) * 10, y: 1, z: Math.sin(f.a) * 10 }, 1.3); g.shake(0.5); } });
          R.pods.forEach((p, i) => { if (R.podRise[i] > 0.6 && !shook[4 + i]) { shook[4 + i] = 1; audio.thud('metal', { x: Math.cos(p.a) * 8, y: 1, z: Math.sin(p.a) * 8 }, 5); } });
        } },
      { dur: 7.5, cam: (k, t, cam) => { const a = -1.7 + k * 1.3; cam.position.set(Math.cos(a) * (26 + k * 8), 4 + k * 24, Math.sin(a) * (26 + k * 8)); cam.lookAt(0, 6 + k * 16, 0); cam.fov = 55; },
        at: [[0.1, () => { R.reveal(99); audio.sting('epic'); }], [0.8, this._say('Gérard', 'Ce bocal n’a JAMAIS été un bocal. C’est la fusée GÉRARD-1. Quarante ans que je la construis en cachette.')]] },
      { dur: 7, cam: (k, t, cam) => this.gerardCam(cam, k, 2.0, 1.5, 0.5, 0.05, 34),
        at: [[0.3, this._say('Gérard', `Il lui faut ${fmt(FUEL)} patates de carburant. Remplis-la… et on renvoie Maman Patate dans l’espace !`, { gesture: 'cheer', gdur: 3 })]] },
    ], () => { this.ch = 4; this.apply(); this.leverArm.rotation.x = -0.6; g._save(); g.ui.toast(`🚀 Remplis la fusée : ${fmt(FUEL)} patates dans le bocal !`, 'gold'); });
  }

  // ===================================================================================
  // FINALE — Décollage !
  // ===================================================================================
  finale() {
    const g = this.g, R = this.rocket, m = this.moon, d = g.dyn;
    m.mood = 'angry'; m.approach = m.approachT = 0.62;
    const fuel = Math.max(g.stats.jar, FUEL);
    g.machine.setFill(Math.max(g.machine.fillUnits, g.stats.jar));
    let rocketSnd = null, lifted = 0, v = 0;
    const pad = V(Math.cos(-2.4) * 46, 0, Math.sin(-2.4) * 46); pad.y = ground(pad.x, pad.z) + 1.2;
    // the jar's own loose top layer would hang in the air: the fill volume carries the look
    const freeJarTop = () => { for (const i of d.settled.filter(i => d.inJar[i] || d.paid[i])) d.free(i); };
    // the space shot uses a proxy: the jar + kit cloned, rotated toward the moon
    const proxy = this._proxy();
    const space = V(0, 260, 0); let shatter = false;
    const ground0 = V(-20, 0, -30); ground0.y = ground(ground0.x, ground0.z) + 1.5;
    const countShot = (n, camFn) => ({ dur: 1.05, ease: false, handheld: 0.5, cam: camFn, at: [[0, () => this.cine.countdown(n)]] });
    this.cine.play([
      { dur: 5.5, cam: (k, t, cam) => this.gerardCam(cam, k, 1.7, 1.25, -0.5, 0.06, 34),
        at: [[0.2, () => this.cine.title('Final', 'Décollage !')], [0.6, () => { this.goggles.visible = true; this.goggles.scale.setScalar(0.01); audio.ui('open'); }],
          [0.9, this._say('Gérard', 'Lunettes de piscine : OK. Casquette : OK. Courage : … on verra bien !', { gesture: 'thumbs', gdur: 3 })]],
        tick: (dt, k, t) => { this.goggles.scale.setScalar(Math.min(1, 0.01 + Math.max(0, t - 0.6) * 4)); } },
      { dur: 4.5, cam: (k, t, cam) => { const a = -1.2 + k * 0.9; cam.position.set(Math.cos(a) * 24, 38 - k * 3, Math.sin(a) * 24); cam.lookAt(0, 30, 0); cam.fov = 50; },
        tick: (dt, k) => R.coneAt(smoother(clamp(k * 1.15, 0, 1))),
        at: [[0, () => { R.coneAt(0.001); audio.servo(null); }], [3.8, () => { audio.thud('metal', null, 8); g.shake(0.3); }]] },
      countShot(5, (k, t, cam) => { cam.position.set(Math.cos(-0.4) * 15, 0.6, Math.sin(-0.4) * 15); cam.lookAt(0, 3, 0); cam.fov = 70; }),
      countShot(4, (k, t, cam) => this.gerardCam(cam, k, 1.1, 0.95, 0.3, 0.05, 30)),
      countShot(3, (k, t, cam) => { const e = this._eye(); cam.position.copy(e); this.moonPoint(e, _b); cam.lookAt(_b); cam.fov = 7; }),
      countShot(2, (k, t, cam) => { const p = R.pods[1]; cam.position.set(Math.cos(p.a) * 12.5, 0.45, Math.sin(p.a) * 12.5); cam.lookAt(Math.cos(p.a) * 8, 0.4, Math.sin(p.a) * 8); cam.fov = 45; }),
      { ...countShot(1, (k, t, cam) => { cam.position.copy(pad); cam.lookAt(0, 12, 0); cam.fov = 60; }), tick: (dt, k) => { R.setBurn(k * 0.15); g.shake(0.1); } },
      // IGNITION
      { dur: 4.6, handheld: 2, cam: (k, t, cam) => { cam.position.copy(pad); cam.position.y -= k * 0.3; cam.lookAt(0, 12 + k * 2, 0); cam.fov = 60 + k * 6; },
        at: [[0, () => { this.cine.countdown('GO'); freeJarTop(); rocketSnd = audio.rocket(); audio.boom(null, 1.2); this.cine.flash('rgba(255,150,40,.45)', 0.7); }], [0.8, this._say('Gérard', 'ALLUMAAAAAAGE !')], [1.2, () => this.hop(V(0, 0, 0), 80, 22)], [2.6, () => this.hop(V(0, 0, 0), 60, 26)]],
        tick: (dt, k, t) => { R.setBurn(0.2 + k * 0.8); rocketSnd?.set(0.4 + k * 0.6); R.plume(dt, k, g.fx); g.shake(0.35 + k * 0.5); if (t > 3) { v += dt * 2; lifted += v * dt; R.setLift(lifted); } } },
      // LIFTOFF
      { dur: 6, handheld: 1.5, cam: (k, t, cam) => { cam.position.copy(pad); cam.lookAt(0, 14 + lifted * 0.85, 0); cam.fov = 66 - k * 12; },
        tick: (dt, k) => { v += dt * (4 + k * 12); lifted += v * dt; R.setLift(lifted); R.setBurn(1); rocketSnd?.set(1, k * 0.3); R.plume(dt, 1 - k * 0.7, g.fx); R.trail(dt, 1, g.fx); g.shake(0.6 - k * 0.35); },
        at: [[0.5, () => audio.sting('epic')], [2.2, this._say('Gérard', 'VAS-Y MA BELLE ! VAS-Y !', { gesture: 'cheer', gdur: 3 })]] },
      // CHASE: alongside the climbing jar, the desert falling away
      { dur: 4.8, handheld: 1.2, cam: (k, t, cam) => { cam.position.set(26 - k * 6, lifted + 12 - k * 4, -20 + k * 4); cam.lookAt(0, lifted + 14, 0); cam.fov = 58; },
        tick: (dt, k) => { v += dt * 14; lifted += v * dt; R.setLift(lifted); R.trail(dt, 1, g.fx); m.approachT = 0.62 + k * 0.25; rocketSnd?.set(1, 0.4); },
        end: () => { this._parts(false); R.kit.visible = false; g.machine.setFill(0); g.stats.lifetimeJar = (g.stats.lifetimeJar || 0) + g.stats.jar; g.stats.jar = 0; this._parts(false); } },
      // SPACE: the jar-rocket races into the moon's open mouth
      { dur: 6.2, handheld: 0.6, cam: (k, t, cam) => { cam.position.copy(space); this.moonPoint(space, _b); cam.lookAt(_b); cam.fov = 44 - k * 6; },
        bloom: 0.45,
        start: () => { proxy.visible = true; m.approach = m.approachT = 0.6; m.mood = 'angry'; this.space.show(true, g.field.sky); this._fogFar = g.scene.fog.far; g.scene.fog.far = 6000; },
        tick: (dt, k, t) => {
          m.approachT = 0.6 + k * 0.28;
          const dist = 40 + easeInCubic(k) * 200; proxy.position.copy(space).addScaledVector(m.dir, dist); proxy.position.y -= 14 * (1 - k);
          proxy.rotation.z += dt * 0.3; this._proxyBurn(proxy, 1);
          if (t > 1.2) m.mouthT = 1;
          rocketSnd?.set(1, 0.6 + k * 0.3);
        },
        at: [[0.8, this._say('La Lune-Patate', '…C’EST… QUOI… ÇA… ?')], [3.6, () => { m.mood = 'shock'; m.mouthT = 1; }]] },
      // IMPACT
      { dur: 4, handheld: 2.5, bloom: 0.6, cam: (k, t, cam) => { cam.position.copy(space).addScaledVector(m.dir, -k * 40); this.moonPoint(space, _b); cam.lookAt(_b); cam.fov = 38 + k * 14; },
        end: () => { this.space.show(false, g.field.sky); if (this._fogFar) { g.scene.fog.far = this._fogFar; this._fogFar = 0; } },
        start: () => { proxy.visible = false; m.shatter(); shatter = true; this.cine.flash('rgba(255,180,90,.85)', 1.6); audio.boom(null, 2.2); g.shake(1.2); rocketSnd?.stop(); rocketSnd = null; },
        at: [[0.6, () => audio.sting('epic')], [1.2, () => audio.rumble(4, 1)]] },
      // RAIN of potatoes + meteor chunks
      { dur: 8, cam: (k, t, cam) => { cam.position.copy(ground0); cam.position.y += k * 0.6; this.moonPoint(ground0, _b, 60); _b.y = 26 - k * 10; cam.lookAt(_b); cam.fov = 66; },
        start: () => { this.rain = 26; this.rainC = ground0.clone().addScaledVector(_d.set(m.dir.x, 0, m.dir.z).normalize(), 26); this.spawnChunks(ground0); m.show(false); },
        at: [[1.2, this._say('Gérard', 'IL PLEUT DES PATATES ! C’EST LE PLUS BEAU JOUR DE MA VIE !', { gesture: 'cheer', gdur: 4 })]] },
      // PARACHUTE: the empty jar comes home under a giant potato sack
      { dur: 10, cam: (k, t, cam) => { cam.position.set(Math.cos(-2.6) * 52, ground(Math.cos(-2.6) * 52, Math.sin(-2.6) * 52) + 2, Math.sin(-2.6) * 52); cam.lookAt(0, 6 + Math.max(0, lifted) * 0.8, 0); cam.fov = 52; },
        start: () => { this._parts(true); g.machine.setFill(0); R.kit.visible = true; R.setBurn(0); R.setLift(150); lifted = 150; R.coneAt(1); },
        tick: (dt, k, t) => {
          const y = 150 * Math.pow(1 - k, 1.35); lifted = y; R.setLift(y);
          const sway = Math.sin(t * 1.3) * 0.12 * (1 - k); R.setChute(true, y, sway, smoother(clamp(t / 1.2, 0, 1)));
        },
        end: () => { R.setLift(0); R.setChute(false); R.coneAt(0); audio.thud('metal', null, 9); audio.boom(null, 0.6); g.shake(0.5); for (let k = 0; k < 40; k++) { const a = k / 40 * 6.283; g.fx.soft.emit(Math.cos(a) * 9, 0.4, Math.sin(a) * 9, Math.cos(a) * 6, 0.8, Math.sin(a) * 6, 2.5, 1.2, 3, 0, 1, 0.75, 0.64, 0.48, 0.45); } } },
      // TEASE
      { dur: 9, cam: (k, t, cam) => { const e = this._eye(); cam.position.copy(e); _b.copy(e).addScaledVector(this.moon2.dir, 100); cam.lookAt(_b); cam.fov = 14 - k * 4; },
        start: () => { this.moon2.show(true); this.moon2.approach = this.moon2.approachT = 0.22; this.moon2.awake = 0; this.moon2.awakeT = 0; this.moon2.mood = 'sleep'; },
        at: [[1.4, () => { this.moon2.awakeT = 1; this.moon2.mood = 'angry'; audio.rumble(4, 1); }], [2.2, this._say('Le Mari de la Lune', '…QUI… A CASSÉ… MA CHÉRIE… ?')],
          [5.4, this._say('Gérard', 'Ah. Elle était mariée.', { gesture: 'shrug' })], [7, () => this.cine.title('À suivre…', 'Le Mari de la Lune')]] },
    ], skipped => {
      rocketSnd?.stop(); proxy.visible = false; this.space.show(false, g.field.sky); if (this._fogFar) { g.scene.fog.far = this._fogFar; this._fogFar = 0; }
      if (!shatter) { this.rain = 20; this.rainC = null; this.spawnChunks(g.player.pos); }
      if (g.stats.jar > 0) { g.stats.lifetimeJar = (g.stats.lifetimeJar || 0) + g.stats.jar; g.stats.jar = 0; }
      for (const i of d.settled.filter(i => d.inJar[i] || d.paid[i])) d.free(i);
      this.ch = 6; this.apply(); g.machine.setFill(0);
      const prize = Math.round((100000 + fuel * 1.5) * g.mult());
      g.money += prize; g.stats.earned += prize; g.ui.gain(prize);
      g.ui.banner('HISTOIRE TERMINÉE', `🏅 SAUVEUR DU CANTON · +${fmt(prize)} ₣`); audio.ui('fanfare'); audio.coin(null, true);
      setTimeout(() => g.say('On a réussi ! Ramasse les morceaux de lune dans le désert, ils valent une fortune. Et… surveille le ciel.', 'thumbs', true), 3500);
      g._save(); void skipped;
    });
  }
  // ===================================================================================
  // MACHINE ARRIVALS — each first purchase gets its own little cinematic
  // ===================================================================================
  machineIntro(id) {
    const g = this.g, Mc = g.machines, eye = this._eye();
    if (id === 'catapult') {
      const c = Mc.cata, P = c.root.position.clone(), yaw = c.yaw;
      c.root.scale.setScalar(0.01);
      this.cine.play([
        { dur: 4.2, cam: (k, t, cam) => { const a = -yaw + 2.2 + k * 1.1; cam.position.set(P.x + Math.cos(a) * 14, P.y + 3 + k * 2, P.z + Math.sin(a) * 14); cam.lookAt(P.x, P.y + 3.5, P.z); cam.fov = 55; },
          tick: (dt, k, t) => { const e = clamp((t - 0.3) / 1.6, 0, 1); c.root.scale.set(e ? Math.max(0.01, 1 + Math.sin(e * 9) * 0.12 * (1 - e)) : 0.01, e ? smoother(e) * (1 + Math.sin(e * 11) * 0.15 * (1 - e)) + 0.01 : 0.01, e ? Math.max(0.01, 1 + Math.sin(e * 9) * 0.12 * (1 - e)) : 0.01); },
          at: [[0.3, () => { audio.thud('wood', P, 8); audio.creak(P); g.fx.dirt(P.x, P.y, P.z, 30, 2.5); }], [1.0, () => audio.sting('reveal')], [1.4, this._say('Gérard', 'LA CATAPULTE GÉANTE ! Elle vise le bocal toute seule. Enfin… normalement.', { gesture: 'point' })]],
          end: () => c.root.scale.setScalar(1) },
        { dur: 4.6, cam: (k, t, cam) => { cam.position.set(P.x - Math.cos(yaw) * 9 + 3, P.y + 2.2, P.z + Math.sin(yaw) * 9 + 3); cam.lookAt(P.x * (1 - k) + JAR.x * k, P.y + 5 + k * 20, P.z * (1 - k) + JAR.z * k); cam.fov = 60; },
          start: () => { c.state = 'load'; c.t = 5.5; } },
      ], () => { c.root.scale.setScalar(1); });
    } else if (id === 'robot') {
      const r = Mc.robot, P = new THREE.Vector3(r.pos.x, ground(r.pos.x, r.pos.z), r.pos.z);
      r.dropY = 60; r.state = 'idle';
      this.cine.play([
        { dur: 4.4, cam: (k, t, cam) => { cam.position.set(P.x - 7, P.y + 1.2, P.z - 11); cam.lookAt(P.x, P.y + 3 + r.dropY * 0.7, P.z); cam.fov = 58; },
          tick: (dt, k, t) => { const e = clamp(t / 2.2, 0, 1); r.dropY = 60 * (1 - e * e); if (e >= 1 && !r._landed) { r._landed = true; r.dropY = 0; audio.boom(P, 1.2); audio.stomp(P, 2); g.shake(1); digMap.dig(P.x + 0.7, P.z, 0.4, 1.6); digMap.dig(P.x - 0.7, P.z, 0.4, 1.6); g.fx.dirt(P.x, P.y, P.z, 50, 3.5); for (let n = 0; n < 30; n++) { const a = n / 30 * 6.283; g.fx.soft.emit(P.x, P.y + 0.3, P.z, Math.cos(a) * 8, 1, Math.sin(a) * 8, 2, 1.2, 3, 0, 1.2, 0.72, 0.6, 0.44, 0.5); } this.hop(P, 40, 8); } if (r._landed) r.scoop = Math.max(0, 0.9 - (t - 2.2) * 0.6); },
          at: [[0.2, () => { audio.whistle(P, 2); }]] },
        { dur: 4.6, cam: (k, t, cam) => { r.head.getWorldPosition(_a); cam.position.set(_a.x - Math.sin(r.yaw) * -6 + 2, _a.y + 0.5 - k, _a.z + Math.cos(r.yaw) * 6); cam.lookAt(_a.x, _a.y + 0.9, _a.z); cam.fov = 42; },
          at: [[0.4, () => { r.eyeMat.emissiveIntensity = 3; audio.servo(P); }], [0.8, this._say('Gérobot', 'BONJOUR. JE SUIS. GÉROBOT. JE VAIS. TOUT. RÉCOLTER.')], [3.4, this._say('Gérard', 'Il a ma moustache ! Il a MA moustache !', { gesture: 'shrug' })]] },
      ], () => { r.dropY = 0; r._landed = false; r.scoop = 0; r.state = 'out'; r._pick(); });
    } else if (id === 'blimp') {
      const b = Mc.blimp; b.pos.set(-60, 30, -40); b.vel.set(6, 0, 4); b.state = 'down'; b.t = 0;
      this.cine.play([
        { dur: 7, cam: (k, t, cam) => { cam.position.copy(eye); cam.lookAt(b.root.position.x, b.root.position.y - 2, b.root.position.z); cam.fov = 50 - k * 10; },
          at: [[0.5, () => audio.sting('reveal')], [1.2, this._say('Gérard', 'GÉRARD AIRLINES ! Premier vol ! Accrochez vos ceintures… enfin, vos patates.', { gesture: 'cheer' })]] },
      ]);
    }
  }
  // a cheap stand-in for the far space shot: jar glass + a golden potato fill + the kit, aimed at the moon
  _proxy() {
    if (this.proxyObj) return this.proxyObj;
    const mc = this.g.machine, root = new THREE.Group(), inner = new THREE.Group(); root.add(inner);
    inner.add(new THREE.Mesh(mc.jarMesh.geometry, mc.jarMesh.material));
    const fill = new THREE.Mesh(new THREE.CylinderGeometry(JAR.R - 0.2, JAR.R - 0.2, 18, 48), new THREE.MeshStandardMaterial({ color: 0xd9a24a, roughness: 0.9 })); fill.position.y = 9.5; inner.add(fill);
    const kit = this.rocket.kit.clone(true); kit.position.set(0, 0, 0); kit.visible = true; inner.add(kit);
    this.rocket.cone.visible = true; const cone = this.rocket.cone.clone(true); this.rocket.cone.visible = false; cone.visible = true; cone.position.y = this.rocket.coneRest; inner.add(cone);
    inner.position.y = -15; // pivot near the middle
    // orient +y along the moon direction
    root.quaternion.setFromUnitVectors(V(0, 1, 0), this.moon.dir); root.scale.setScalar(0.6); root.visible = false;
    root.userData.flames = []; kit.traverse(o => { if (o.material?.uniforms?.uK) root.userData.flames.push(o); });
    this.g.scene.add(root); this.proxyObj = root; return root;
  }
  _proxyBurn(p, k) { for (const f of p.userData.flames) { f.visible = true; f.material.uniforms.uK.value = k; f.scale.y = 9 + Math.random() * 2; } }

  // ---------- potato rain ----------
  _rain(dt) {
    if (this.rain <= 0) return;
    this.rain -= dt;
    const g = this.g, d = g.dyn, c = this.rainC && g.state === 'story' ? this.rainC : g.player.pos, R = rng((Math.random() * 1e9) | 0);
    const film = this.rainC && g.state === 'story', n = Math.ceil(dt * (film ? 70 : 30));
    for (let k = 0; k < n && d.live.length < (film ? 900 : 640); k++) {
      const a = Math.random() * 6.283, r = 2 + Math.random() * (film ? 30 : 24), x = c.x + Math.cos(a) * r, z = c.z + Math.sin(a) * r;
      const i = d.spawnRandom(R, x, ground(x, z) + 26 + Math.random() * 18, z); if (i < 0) continue;
      d.setFree(i, (Math.random() - 0.5) * 2, -6 - Math.random() * 6, (Math.random() - 0.5) * 2);
      if (d.vscale) d.vscale[i] = 1 + Math.random() * 0.7;
    }
    if (Math.random() < dt * 3) audio.whistle({ x: c.x + (Math.random() - 0.5) * 20, y: 10, z: c.z + (Math.random() - 0.5) * 20 }, 1);
  }
  // ---------- meteor chunks of moon: crash into the dunes, collectible ----------
  spawnChunks(near) {
    const g = this.g;
    for (let k = 0; k < 6; k++) {
      const a = -2.2 + (k - 2.5) * 0.45 + (Math.random() - 0.5) * 0.3, r = 14 + Math.random() * 22;
      const x = clamp(near.x + Math.cos(a) * r, -40, 40), z = clamp(near.z + Math.sin(a) * r, -40, 40);
      if (Math.hypot(x, z) < 13 || (Math.abs(x - SHOP.x) < 5 && Math.abs(z - SHOP.z) < 5) || (Math.abs(x - BIN.x) < 4 && Math.abs(z - BIN.z) < 4)) continue;
      const s = 1.1 + Math.random() * 0.9, mesh = new THREE.Mesh(this.moon.geo, this.moon.skin); mesh.scale.setScalar(s); mesh.castShadow = true;
      const from = V(x + this.moon.dir.x * 140, 150 + Math.random() * 40, z + this.moon.dir.z * 140);
      mesh.position.copy(from); g.scene.add(mesh);
      this.chunks.push({ mesh, from, to: V(x, ground(x, z) - s * 0.35, z), t: -k * 0.7 - Math.random() * 0.5, dur: 2.4 + Math.random() * 0.8, s, spin: V(Math.random(), Math.random(), Math.random()).multiplyScalar(4), landed: false, got: false });
    }
  }
  _chunks(dt) {
    const g = this.g;
    for (const c of this.chunks) {
      if (c.got) continue;
      if (!c.landed) {
        c.t += dt; if (c.t < 0) { c.mesh.visible = false; continue; } c.mesh.visible = true;
        const k = Math.min(1, c.t / c.dur), e = k * k;
        c.mesh.position.lerpVectors(c.from, c.to, e);
        c.mesh.rotation.x += c.spin.x * dt; c.mesh.rotation.y += c.spin.y * dt;
        // smoke trail (warm, natural: no sparkles)
        for (let n = 0; n < 2; n++) g.fx.soft.emit(c.mesh.position.x, c.mesh.position.y, c.mesh.position.z, (Math.random() - 0.5), (Math.random() - 0.5), (Math.random() - 0.5), 1.6, c.s * 0.9, 1.5, 0, 0.5, 0.42, 0.36, 0.3, 0.45);
        if (k >= 1) {
          c.landed = true; const p = c.to;
          digMap.dig(p.x, p.z, 0.9, 2.6 * c.s); digMap.dig(p.x, p.z, 0.5, 4 * c.s);
          g.fx.dirt(p.x, p.y + 0.5, p.z, 40, 3.2); for (let n = 0; n < 24; n++) { const a = n / 24 * 6.283; g.fx.soft.emit(p.x, p.y + 0.6, p.z, Math.cos(a) * 7, 1.5 + Math.random() * 2, Math.sin(a) * 7, 2.2, 1.4, 3, 0.5, 1.2, 0.72, 0.6, 0.44, 0.5); }
          audio.boom(p, 1); const dd = g.camera.position.distanceTo(p); g.shake(clamp(1.4 - dd / 40, 0.15, 1));
          this.hop(p, 30, 5);
        }
      } else {
        c.mesh.position.y = ground(c.to.x, c.to.z) - c.s * 0.35; c.mesh.rotation.y += dt * 0.05;
        if (g.state === 'play') {
          const pp = g.player.pos, d = Math.hypot(pp.x - c.to.x, pp.z - c.to.z);
          if (d < c.s + 1.6) {
            c.got = true; g.scene.remove(c.mesh);
            const v = Math.round(2500 * c.s * g.mult()); g.money += v; g.stats.earned += v; g.ui.gain(v);
            g.ui.floater(`+${fmt(v)} ₣`, c.to.clone().setY(c.to.y + 2), '#ffd27a'); g.fx.coinBurst(c.to.x, c.to.y + 1, c.to.z, 16); audio.coin(c.to, true); audio.ui('buy');
            g.ui.toast(`🌑 Morceau de Lune-Patate ramassé : +${fmt(v)} ₣ !`, 'gold'); g.stats.moonbits = (g.stats.moonbits || 0) + 1;
          }
        }
      }
    }
  }
}
