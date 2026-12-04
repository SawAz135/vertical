import * as THREE from 'three';
import { input } from '../core/input.js';
import { isTouch, clamp, smoother } from '../core/util.js';
import { audio } from '../audio/audio.js';

// =====================================================================================
// CINE — the story's film director.
// A cinematic is a list of SHOTS; each shot owns the camera for `dur` seconds through a
// `cam(k, t, cam)` function (k = eased 0..1 progress, t = seconds into the shot) and can
// schedule beats `at: [[seconds, fn], …]` (lines, explosions, music stings…) and run
// per-frame `tick(dt, k, t)`. Letterbox bars slide in, subtitles type themselves out with the
// speaker's name, a soft "handheld" camera breathes, and the player can skip (the story
// always re-applies its final state in `onEnd`, so skipping never breaks anything).
// =====================================================================================
const _v = new THREE.Vector3(), _l = new THREE.Vector3();

export class Cine {
  constructor(game) {
    this.g = game; this.shots = null; this.i = 0; this.t = 0; this.total = 0; this.handheld = 1;
    const el = this.el = document.createElement('div'); el.className = 'cine';
    el.innerHTML = '<div class="cine-bar top"></div><div class="cine-bar bot"></div><div class="cine-title"><div class="ct-k"></div><div class="ct-t"></div></div><div class="cine-sub"><b></b><span></span></div><div class="cine-count"></div><button class="cine-skip">Passer ⏭</button><div class="cine-flash"></div>';
    document.body.appendChild(el);
    this.sub = el.querySelector('.cine-sub'); this.subWho = this.sub.querySelector('b'); this.subTxt = this.sub.querySelector('span');
    this.count = el.querySelector('.cine-count'); this.flashEl = el.querySelector('.cine-flash');
    el.querySelector('.cine-skip').addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); this.skip(); });
    addEventListener('keydown', e => { if (this.active && (e.key === 'Enter' || e.key === 'Escape')) { e.preventDefault(); e.stopImmediatePropagation(); this.skip(); } }, true);
  }
  get active() { return !!this.shots; }

  // ---------- playback ----------
  play(shots, onEnd) {
    const g = this.g;
    this.shots = shots; this.onEnd = onEnd; this.i = 0; this.t = 0; this.fired = new Set(); this.typing = null;
    this.prevState = g.state; g.state = 'story';
    g.player.enabled = false; g.player.vm.visible = false; input.wantLock = false; input.unlock(); input.clear();
    g.ui.closeShop?.(); g.ui.hideHud();
    this.el.classList.add('on'); this.el.classList.toggle('skippable', true);
    this.fov0 = g.camera.fov;
    shots[0].start?.();
  }
  skip() { if (this.active) this._finish(true); }
  _finish(skipped) {
    const g = this.g, end = this.onEnd;
    // run the beats that were not reached, flagged as essential state changes ('!')
    if (skipped) for (let s = this.i; s < this.shots.length; s++) for (const [at, fn, must] of this.shots[s].at || []) if (must && !this.fired.has(fn)) { try { fn(); } catch (e) { console.error(e); } }
    this.shots = null; this.onEnd = null;
    this.el.classList.remove('on'); this.sub.classList.remove('on'); this.count.classList.remove('on');
    g.camera.fov = this.fov0 || 70; g.camera.updateProjectionMatrix();
    if (this.bloom0 != null && g.bloom) { g.bloom.strength = this.bloom0; this.bloom0 = null; }
    g.state = 'play'; g.ui.showHud(); g.player.enabled = true; g.player.vm.visible = true;
    input.wantLock = !isTouch(); input.clear(); if (!isTouch()) input.lock();
    end?.(skipped);
  }
  update(dt) {
    if (!this.shots) return;
    const s = this.shots[this.i];
    this.t += dt;
    const k = s.ease === false ? clamp(this.t / s.dur, 0, 1) : smoother(clamp(this.t / s.dur, 0, 1));
    for (const b of s.at || []) { const [at, fn] = b; if (this.t >= at && !this.fired.has(fn)) { this.fired.add(fn); fn(); } }
    s.tick?.(dt, k, this.t);
    const cam = this.g.camera;
    s.cam(k, this.t, cam);
    // handheld breathing + the game's screen shake
    const hh = (s.handheld ?? 1) * this.handheld, T = this.g.t, sh = this.g.shakeAmt;
    cam.rotateX((Math.sin(T * 0.9) * 0.004 + Math.sin(T * 2.3) * 0.0015) * hh + (Math.random() - 0.5) * sh * 0.05);
    cam.rotateY((Math.sin(T * 0.7 + 1) * 0.004 + Math.sin(T * 1.9) * 0.0015) * hh + (Math.random() - 0.5) * sh * 0.05);
    cam.updateProjectionMatrix();
    // telephoto shots (the moon's close-ups): calm the bloom so the face keeps its colours
    const bl = this.g.bloom; if (bl) { if (this.bloom0 == null) this.bloom0 = bl.strength; bl.strength = this.bloom0 * (s.bloom ?? (0.3 + 0.7 * smoother(clamp((cam.fov - 14) / 16, 0, 1)))); }
    this._type(dt);
    if (this.t >= s.dur) {
      s.end?.();
      this.i++; this.t = 0;
      if (this.i >= this.shots.length) this._finish(false);
      else this.shots[this.i].start?.();
    }
  }

  // ---------- camera helpers (for shot.cam) ----------
  // place the camera at `pos` looking at `look` with `fov`
  set(cam, pos, look, fov) { cam.position.copy(pos); cam.lookAt(look); if (fov) cam.fov = fov; }
  // linear blend between two framings
  move(cam, k, p0, p1, l0, l1, f0, f1) {
    cam.position.lerpVectors(p0, p1, k); _l.lerpVectors(l0, l1, k); cam.lookAt(_l);
    if (f0) cam.fov = f0 + ((f1 ?? f0) - f0) * k;
  }
  // circle around `c` (radius, height, angle from a0 to a1)
  orbit(cam, k, c, rad0, rad1, h0, h1, a0, a1, look, fov) {
    const a = a0 + (a1 - a0) * k, r = rad0 + (rad1 - rad0) * k;
    cam.position.set(c.x + Math.cos(a) * r, h0 + (h1 - h0) * k, c.z + Math.sin(a) * r); cam.lookAt(look || c); if (fov) cam.fov = fov;
  }

  // ---------- subtitles / overlays ----------
  // a line of dialogue: the speaker's name + the text typed out; voice babble per speaker
  line(who, text, opts = {}) {
    const g = this.g;
    this.sub.classList.remove('on'); void this.sub.offsetWidth; this.sub.classList.add('on');
    this.sub.dataset.who = who;
    this.subWho.textContent = who; this.subTxt.textContent = '';
    this.typing = { text, n: 0, hold: Math.max(2.4, text.length * 0.055) + 0.8 };
    if (who === 'Gérard') { audio.speak(text, null); if (opts.gesture) g.shop.npc.play(opts.gesture, opts.gdur || 2.2); }
    else if (who === 'La Lune-Patate' || who === 'Le Mari de la Lune') { audio.speak(text, null, 46, 'sawtooth'); audio.rumble(Math.min(3, text.length * 0.06), 0.35); }
    else if (who === 'Gérobot') audio.speak(text, null, 150, 'square');
  }
  _type(dt) {
    const ty = this.typing; if (!ty) return;
    if (ty.n < ty.text.length) { ty.n = Math.min(ty.text.length, ty.n + dt * 46); this.subTxt.textContent = ty.text.slice(0, Math.floor(ty.n)); }
    else { ty.hold -= dt; if (ty.hold <= 0) { this.sub.classList.remove('on'); this.typing = null; } }
  }
  // chapter title card
  title(kicker, title) {
    const t = this.el.querySelector('.cine-title'); t.querySelector('.ct-k').textContent = kicker; t.querySelector('.ct-t').textContent = title;
    t.classList.remove('on'); void t.offsetWidth; t.classList.add('on');
  }
  // giant countdown digit
  countdown(n) { this.count.textContent = n; this.count.classList.remove('on'); void this.count.offsetWidth; this.count.classList.add('on'); audio.beep(n === 'GO' || n === 0); }
  // warm colour flash (never a blinding white)
  flash(color = 'rgba(255,170,60,.75)', dur = 0.9) {
    const f = this.flashEl; f.style.background = color; f.style.transition = 'none'; f.style.opacity = '1';
    requestAnimationFrame(() => { f.style.transition = `opacity ${dur}s ease-out`; f.style.opacity = '0'; });
  }
}
