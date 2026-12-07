import * as THREE from 'three';
import { ATMOS } from './gfx/atmos.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { RtxPass } from './gfx/rtx.js';
import { GradeShader } from './gfx/grade.js';
import { settings } from './core/settings.js';
import { input } from './core/input.js';
import { storage, isTouch, rng, damp } from './core/util.js';
import { setAniso } from './gfx/textures.js';
import { createMaterials } from './gfx/materials.js';
import { FX } from './gfx/fx.js';
import { FieldWorld, ground } from './world/field.js';
import { DynPotatoes, ST } from './world/dynpotatoes.js';
import { Machine, JAR, BIN } from './world/machine.js';
import { Shop, itemById, LINES, pick, SHOP } from './world/shop.js';
import { VARIETIES } from './world/potatoes.js';
import { Book3D } from './ui/book3d.js';
import { Slides } from './world/slides.js';
import { BeltSystem } from './belts/belts.js';
import { cloud, CODE_RE, normCode } from './net/cloud.js';
import { Player } from './player/player.js';
import { audio } from './audio/audio.js';
import { UI } from './ui/ui.js';
import { Achievements } from './game/achievements.js';
import { NightEvents } from './world/night.js';
import { Coop, net } from './net/coop.js';
import { Story } from './story/story.js';
import { Machines, registerPads } from './machines/machines.js';

// =====================================================================================
// GAME — boot, render pipeline, state machine (menu ⇄ play ⇄ pause / shop / book),
// economy, saving, milestones and Gérard's reactions.
// =====================================================================================
const SAVE_KEY = 'wmp.save.v1';
const MILESTONES = [10, 50, 100, 250, 500, 1000, 2000, 3500, 5000, 7500, 10000, 15000, 25000, 50000, 100000];
const tick = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));

class Game {
  constructor() {
    if (isTouch()) document.body.classList.add('touch');
    this.state = 'loading'; this.money = 0; this.levels = {}; this.stats = { jar: 0, picked: 0, gold: 0, dumped: 0, earned: 0, time: 0, thrown: 0, kicked: 0, prestige: 0, lifetimeJar: 0, hour: 17.4 };
    this.shakeAmt = 0; this.fps = 60; this.renderScale = 1; this.slow = 0; this.fast = 0; this.t = 0;
    this.attract = new Set(); this.attractT = 0; this.lastGreet = -999; this.nextIdle = 40; this.overflowed = false;
  }
  level(id) { return this.levels[id] || 0; }
  shopItem(id) { return itemById[id]; }
  val(id, key) { return itemById[id].levels[this.level(id)][key]; }
  shake(a) { this.shakeAmt = Math.max(this.shakeAmt, a); }
  mult() { return this.val('contract', 'mult') * (1 + 0.25 * (this.stats.prestige || 0)); }
  saleBonus() { return Math.round(this.stats.jar * 1.5 * this.mult()); }

  async boot() {
    this.ui = new UI(this);
    this.ach = new Achievements(this);
    this.coop = new Coop(this);
    const q = settings.q;
    // ---- renderer ----
    const canvas = document.getElementById('game');
    // no MSAA on the canvas: the scene is drawn into the composer's targets, which carry the MSAA
    // (a multisampled canvas only cost memory and bandwidth here, without smoothing anything)
    const r = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false, desynchronized: true });
    r.outputColorSpace = THREE.SRGBColorSpace; r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1.04;
    r.shadowMap.enabled = q.shadows; r.shadowMap.type = q.shadowSoft ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    setAniso(r);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(settings.v.fov, innerWidth / innerHeight, 0.05, 900); this.scene.add(this.camera);
    this._resize(); addEventListener('resize', () => this._resize());
    // the GPU driver can drop the context (phones under memory pressure): recover and lighten the load
    r.domElement.addEventListener('webglcontextlost', e => { e.preventDefault(); this.ctxLost = true; }, false);
    r.domElement.addEventListener('webglcontextrestored', () => {
      this.ctxLost = false; const order = ['ultra', 'high', 'medium', 'low'], k = order.indexOf(settings.v.quality);
      this.renderScale = Math.min(this.renderScale || 1, 0.75); this._resize();
      if (k >= 0 && k < order.length - 1) { settings.set('quality', order[k + 1]); this.ui?.toast('⚙️ Qualité réduite pour rester fluide sur cet appareil'); }
    }, false);
    this.ui.progress(0.05, 'Chargement des polices…');
    try { await Promise.race([Promise.all(['230px Marker', '52px Fred', '40px Luck'].map(f => document.fonts.load(f))), new Promise(r => setTimeout(r, 2500))]); } catch { /* fonts optional */ }
    this.ui.progress(0.08, 'Peinture des textures…'); await tick();
    this.M = createMaterials(isTouch() ? 256 : 512);
    this.ui.progress(0.2, 'Formation des dunes de patates…'); await tick();
    this.field = new FieldWorld(this.scene, this.M, q); this.field.camera = this.camera;
    this.ui.progress(0.55, 'Montage du convoyeur et du bocal…'); await tick();
    this.fx = new FX(this.scene, ground);
    const world = { ground: (x, z) => ground(x, z), boxes: [], jar: JAR, inBin: (x, y, z) => this.machine.inBin(x, y, z) };
    this.machine = new Machine(this.scene, this.M, world);   // registers its cleared zones
    this.shop = new Shop(this.scene, this.M);                 // idem
    registerPads();                                           // the machines' pads (catapult, robot dock)
    this.field.build(); this.field.envFrom(r);                // now the potato sea can be generated around them
    this.machine.build();
    world.boxes = this.machine.boxes;
    this.dyn = new DynPotatoes(this.scene, { liveCap: 900, settledCap: q.jarMax, world, onImpact: (x, y, z, s, kind) => this._impact(x, y, z, s, kind), onSettleInJar: () => {} });
    this.machine.dyn = this.dyn;
    this.dyn.onSpill = () => { if (this.machine.fillRatio(this.dyn) > 0.85) this._overflow(); };
    this.machine.onPay = (i, x, y, z) => this._pay(i, x, y, z);
    this.machine.onFeed = () => { if (Math.random() < 0.5) audio.thud('wood', { x: BIN.x + 0.8, y: 0.8, z: BIN.z }, 2); };
    this.ui.progress(0.7, 'Gérard enfile sa casquette…'); await tick();
    this.field.onTake = j => {
      this.coop.onTake(j);
      if (!this.stats.digHint && this.state === 'play' && (this._pk = (this._pk || 0) + 1) >= 4) { this.stats.digHint = 1; this.say('Dessus, il n’y a que des dorées. Mais si tu creuses toujours au même endroit, tu tomberas sur des violettes : rares, et 25 fois plus chères !', 'point', true); }
    };
    this.field.onPurple = () => {
      this.stats.purple = (this.stats.purple || 0) + 1;
      // the black hole swallows dozens per second: group them into one toast every 2.5 s
      const now = performance.now(); this._pq = (this._pq || 0) + 1;
      if (now - (this._pt || 0) < 2500) return;
      const n = this._pq; this._pq = 0; this._pt = now;
      this.ui.toast(n > 1 ? `🟣 ×${n} Vitelottes violettes avalées ! (${VARIETIES[4].price} ₣ pièce au bocal)` : `🟣 Vitelotte violette trouvée en creusant ! (${VARIETIES[4].price} ₣ au bocal)`, 'gold'); audio.coin(this.player.pos, true);
      if (this.stats.purple === 1) this.say('Une violette ! Elles dorment au fond du tas. Continue de creuser au même endroit, c’est là qu’elles se cachent.', 'point', true);
    };
    this.colliders = [...this.field.colliders, ...this.machine.colliders, ...this.shop.colliders];
    this.bounds = this.field.bounds;
    this.player = new Player(this, this.camera);
    this.belts = new BeltSystem(this);
    cloud.onError = k => { if (k === 'missing' && !this._cloudWarned) { this._cloudWarned = 1; this.ui.toast('☁️ Sauvegarde en ligne pas encore activée sur le serveur', 'warn'); } if (k === 'stale') { this.ui.toast('☁️ Une partie plus récente existe sur un autre appareil : relance le jeu pour la récupérer', 'warn'); cloud.asked = false; } };
    this.machines = new Machines(this);
    this.story = new Story(this);
    this.book3d = new Book3D(this);
    this.slides = new Slides(this); this.field.onDig = (x, z) => this.slides.onDig(x, z);
    this.night = new NightEvents(this);
    this.dyn.onDetach = j => { const F = this.field; F.db.state[j] = 1; F.regrow.push({ i: j, at: F.time + F.regrowDelay() }); };
    this.dyn.onRestore = i => { const j = this.dyn.fieldId[i], d = this.dyn.db; this.field.restore(j, d.px[i], d.py[i] - d.radius(i) * 0.35, d.pz[i], d.quat(i, new THREE.Quaternion())); this.dyn.free(i); };
    this.player.vm.visible = false;
    // ---- post-processing ----
    // the scene target keeps its depth as a texture (resolved from MSAA) for the RTX pass
    this.composer = new EffectComposer(r, new THREE.WebGLRenderTarget(innerWidth, innerHeight, { type: THREE.HalfFloatType, samples: q.msaa ?? (q.antialias ? 4 : 0), depthTexture: new THREE.DepthTexture(innerWidth, innerHeight) }));
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.rtx = new RtxPass(this.camera); this.composer.addPass(this.rtx);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.42, 0.6, 0.82);
    { // the glow is soft by nature: render its blur chain at a fraction of the screen resolution
      const bs = this.bloom.setSize.bind(this.bloom);
      this.bloom.setSize = (w, h) => { const k = settings.q.bloomScale || 1; bs(Math.max(2, Math.round(w * k)), Math.max(2, Math.round(h * k))); };
    }
    this.composer.addPass(this.bloom); this.composer.addPass(this.player.bh.pass); this.composer.addPass(new OutputPass());
    this.grade = new ShaderPass(GradeShader); this.composer.addPass(this.grade);
    this._applyQuality();
    settings.on('change', k => { if (k === 'quality' || k === 'rtx') this._applyQuality(); });
    // ---- save ----
    this.ui.progress(0.85, 'Remplissage du bocal…'); await tick();
    this._load();
    this.shop.drawChalk(this.levels);
    // warm up EVERY shader (hidden objects included: tools, fill, bubbles, beams…) so nothing compiles mid-game
    const hidden = []; this.scene.traverse(o => { if (!o.visible) { hidden.push(o); o.visible = true; } });
    try { if (r.compileAsync) await r.compileAsync(this.scene, this.camera); else r.compile(this.scene, this.camera); } catch { r.compile(this.scene, this.camera); }
    hidden.forEach(o => (o.visible = false));
    this.ui.progress(1, 'Prêt !'); await tick();
    input.attach(canvas, document.getElementById('touch'));
    input.onLock(locked => { if (!locked && this.state === 'play' && !this.ui.shopOpen && !this.ui.panelOpen) this.pause(); });
    // first user gesture starts audio
    const unlock = () => { audio.init(); audio.motor({ x: this.machine.drum.position.x, y: this.machine.drum.position.y, z: this.machine.drum.position.z }); };
    addEventListener('pointerdown', unlock); addEventListener('keydown', unlock);
    addEventListener('keydown', e => { if (e.key === 'Escape' && this.state === 'play' && !this.ui.shopOpen) this.pause(); });
    // secret code 290925 (keyboard digits, numpad too) → the black hole
    let codeBuf = '';
    addEventListener('keydown', e => { if (!/^[0-9]$/.test(e.key)) return; codeBuf = (codeBuf + e.key).slice(-6); if (codeBuf === '290925') { codeBuf = ''; this.unlockBlackHole(); } });
    // phones: 5 quick taps on the potato counter open a secret keypad
    { let taps = 0, last = 0; document.querySelector('.left-n')?.closest('div')?.addEventListener('pointerdown', () => { const n = performance.now(); taps = n - last < 450 ? taps + 1 : 1; last = n; if (taps >= 5) { taps = 0; this._codePad(); } }); }
    document.addEventListener('visibilitychange', () => { if (document.hidden) { this._save(); cloud.flush(); if (this.state === 'play') this.pause(); } });
    this.ui.hideLoading();
    this.toMenu();
    const qs = new URLSearchParams(location.search), room = qs.get('room');
    if (room) {
      const prof = storage.get('wmp.profile', { name: 'Récolteur ' + (100 + Math.floor(Math.random() * 900)), color: '#2a9de8' });
      this.coop.join(room, { name: prof.name, color: prof.color, kind: qs.get('net') === 'local' ? 'local' : 'online' }).then(ok => { if (ok) this.startPlay(); else this.ui.toast('Impossible de rejoindre la session ' + room, 'warn'); });
    }
    this.last = performance.now();
    this.renderer.setAnimationLoop(() => this._frame());
  }
  _resize() {
    const q = settings.q, pr = Math.min(devicePixelRatio || 1, q.pixelRatio) * this.renderScale;
    this.camera.aspect = innerWidth / innerHeight; this.camera.updateProjectionMatrix();
    if (this.bookSharp) { this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2)); this.renderer.setSize(innerWidth, innerHeight); return; } // keep the backdrop buffers
    this.renderer.setPixelRatio(pr); this.renderer.setSize(innerWidth, innerHeight);
    this.composer?.setPixelRatio(pr); this.composer?.setSize(innerWidth, innerHeight);
    if (this.grade) { const U = this.grade.uniforms; U.uTexel.value.set(1 / (innerWidth * pr), 1 / (innerHeight * pr)); U.uSharp.value = (q.sharp ?? 0.4) + (1 - (this.renderScale || 1)) * 0.8; }
  }
  _applyQuality() {
    const q = settings.q; this.bloom.enabled = q.bloom;
    if (this.rtx) { this.rtx.enabled = settings.v.rtx !== false && (q.rtx || 0) > 0; this.rtx.setTaps(q.rtx || 6); }
    this.renderer.shadowMap.enabled = q.shadows; this.field.sun.castShadow = q.shadows;
    this.renderer.shadowMap.type = q.shadowSoft ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    const ms = q.msaa ?? (q.antialias ? 4 : 0);
    for (const rt of [this.composer.renderTarget1, this.composer.renderTarget2]) if (rt.samples !== ms) { rt.samples = ms; rt.dispose(); }
    if (this.field.sun.shadow.mapSize.x !== q.shadowMap) { this.field.sun.shadow.mapSize.set(q.shadowMap, q.shadowMap); this.field.sun.shadow.map?.dispose(); this.field.sun.shadow.map = null; }
    this.field.q = Object.assign({}, this.field.q, { potatoRadius: q.potatoRadius, nearLod: q.nearLod, shadows: q.shadows });
    this.field.carpet?.setQuality(q);
    // anisotropic filtering: ground, belts, wood and potato textures stay sharp at grazing angles
    const an = Math.min(q.aniso || 1, this.renderer.capabilities.getMaxAnisotropy());
    this.scene.traverse(o => { if (o.material) [].concat(o.material).forEach(m => { m.needsUpdate = true; for (const k of ['map', 'normalMap', 'roughnessMap', 'bumpMap']) if (m[k] && m[k].anisotropy !== an) { m[k].anisotropy = an; m[k].needsUpdate = true; } }); });
    this._resize();
  }

  // ---------------- save / load ----------------
  _load() {
    const s = storage.get(SAVE_KEY);
    this.hasSave = !!s;
    if (s) { this.money = s.money || 0; this.levels = s.levels || {}; Object.assign(this.stats, s.stats || {}); this.overflowed = !!s.overflowed; }
    this.ui.moneyShown = this.money; this.lastMilestone = MILESTONES.filter(n => n <= this.stats.jar).pop() || 0;
    this._applyUpgrades();
    this.belts?.load();
    // rebuild the jar contents (packed) to match the saved count
    this.machine.setFill(this.stats.jar);
    this.story.apply();
  }
  _save() {
    if (this.state === 'loading' || this.coop?.guest) return; // guests never overwrite their own save
    const d = this._saveData();
    storage.set(SAVE_KEY, d); cloud.push(d);
    this.hasSave = true;
  }
  _saveData() { this.belts?.serialize(); return { v: 1, money: Math.round(this.money * 100) / 100, levels: this.levels, stats: this.stats, overflowed: this.overflowed, at: Date.now() }; }

  // ---------------- ☁️ online save by code ----------------
  _cloudApply(data) {
    this._newGame(); storage.set(SAVE_KEY, data); this._load(); this.hasSave = true;
  }
  // before playing (solo or group): offer to find the save back with its code, or to create one
  _cloudGate(next) {
    if (cloud.asked) return next();
    cloud.asked = true;
    if (cloud.linked) { // this device knows its code: pull the online save if it is newer, then play
      const local = storage.get(SAVE_KEY);
      Promise.race([cloud.load(cloud.code), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 5000))])
        .then(d => { void local; if (d && (d.rev || 0) > cloud.rev) { cloud.setRev(d.rev); this._cloudApply(d); this.ui.toast(`☁️ Sauvegarde « ${cloud.code} » récupérée`, 'gold'); } })
        .catch(e => { if (e.missing) this.ui.toast('☁️ Sauvegarde en ligne pas encore activée', 'warn'); })
        .finally(() => next());
      return;
    }
    this._cloudPanel(next);
  }
  _cloudPanel(next, back) {
    const body = document.createElement('div'); body.className = 'cloud';
    body.innerHTML = `<div class="cl-ico">☁️</div>
      <p>Retrouve ta partie sur <b>n’importe quel téléphone ou ordi</b> avec ton code de sauvegarde.</p>
      <input class="cl-code" maxlength="16" placeholder="ton code, ex : 1234" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="go">
      <div class="cl-msg">4 à 16 chiffres ou lettres. Choisis-en un difficile à deviner !</div>`;
    const inp = body.querySelector('.cl-code'), msg = body.querySelector('.cl-msg');
    inp.addEventListener('input', () => { inp.value = inp.value.replace(/[^a-zA-Z0-9]/g, '').slice(0, 16); });
    inp.addEventListener('keydown', e => e.stopPropagation());
    const say = (t, k = '') => { msg.textContent = t; msg.className = 'cl-msg ' + k; if (k === 'bad') { body.classList.remove('shake'); void body.offsetWidth; body.classList.add('shake'); audio.ui('deny'); } };
    let busy = false;
    const valid = () => { const c = normCode(inp.value); if (!CODE_RE.test(c)) { say('Le code doit faire 4 à 16 chiffres ou lettres.', 'bad'); return null; } return c; };
    const fail = e => { busy = false; say(e?.missing ? 'La sauvegarde en ligne n’est pas encore activée sur le serveur.' : 'Pas de connexion au serveur… réessaie.', 'bad'); };
    const done = (text) => { this.ui.closePanel(); audio.ui('fanfare'); next(); setTimeout(() => this.ui.toast(text, 'gold'), 1200); };
    this.ui.panel('Sauvegarde en ligne', body, [
      ['🔑 Retrouver ma sauvegarde', () => {
        const c = valid(); if (!c || busy) return; busy = true; say('Recherche…');
        cloud.load(c).then(d => { busy = false; if (!d) return say('Aucune sauvegarde avec ce code.', 'bad'); cloud.link(c, d.rev); this._cloudApply(d); done(`☁️ Partie « ${c} » retrouvée !`); }, fail);
      }, true],
      ['✨ Créer ce code', () => {
        const c = valid(); if (!c || busy) return; busy = true; say('Création…');
        cloud.create(c, this._saveData()).then(ok => { busy = false; if (!ok) return say('Ce code est déjà pris : choisis-en un autre.', 'bad'); cloud.link(c, 1); storage.set(SAVE_KEY, this._saveData()); done(`☁️ Ton code de sauvegarde : ${c} — retiens-le !`); }, fail);
      }],
      [back ? 'Retour' : 'Jouer sans', () => { this.ui.closePanel(); (back || next)(); }],
    ]);
    setTimeout(() => { if (!isTouch()) inp.focus(); }, 50);
  }
  _newGame() {
    storage.del(SAVE_KEY);
    this.money = 0; this.levels = {}; this.stats = { jar: 0, picked: 0, gold: 0, dumped: 0, earned: 0, time: 0, thrown: 0, kicked: 0, prestige: 0, lifetimeJar: 0, hour: 17.4 }; this.overflowed = false; this.ui.moneyShown = 0; this.lastMilestone = 0;
    // empty the jar and everything loose
    for (const i of [...this.dyn.settled, ...this.dyn.live]) this.dyn.free(i);
    this.machine.setFill(0);
    this.player.hands.length = 0; this.player.bucket.length = 0; this.player.tool = 'hands';
    this.belts.clear(); this.belts.tuto.done = this.stats.tutoDone = {};
    this._applyUpgrades(); this.shop.drawChalk(this.levels);
    this.story.tide = null; this.story.rain = 0; this.story.apply();
  }
  _applyUpgrades() {
    this.machine.feedEvery = this.val('motor', 'feed'); this.machine.speed = this.val('motor', 'speed');
    this.field.growthMul = this.val('fertilizer', 'grow'); this.field.goldBoost = this.val('fertilizer', 'gold');
    this.machines?.apply();
  }

  // ---------------- economy ----------------
  buy(id) {
    const it = itemById[id], lv = this.level(id), next = it.levels[lv + 1];
    if (!next) { this.say('max'); return false; }
    if (this.money < next.price) { audio.ui('deny'); this.say('poor', 'shrug'); return false; }
    this.money -= next.price; this.levels[id] = lv + 1; this._applyUpgrades(); this.coop.onBuy(id, lv + 1, next.price);
    audio.ui('buy'); this.say('buy', 'thumbs');
    if (id === 'bucket') { this.player.setTool('bucket'); }
    this.ui.renderShop(id, 'bought'); this.shop.drawChalk(this.levels); this._save();
    if (it.machine && lv === 0) { this.ui.closeShop(); setTimeout(() => this.story.machineIntro(id), 250); }
    if (it.belt) { this.belts.onBuy(id, lv + 1); if (lv === 0) { this.ui.closeShop(); if (this.belts.unlocked()) this.player.setTool('build'); } }
    this.fx.sparkle(SHOP.x, 1.6, SHOP.z - 0.3, 24);
    return true;
  }
  _pay(i, x, y, z) {
    if (this.state === 'menu') { this.attract.add(i); return; } // demo potatoes are free
    const v = this.dyn.db.variety[i], gold = v === 5;
    const value = Math.round(VARIETIES[v].price * this.mult() * 10) / 10;
    this.dyn.paid[i] = 1;
    const p = new THREE.Vector3(x, y + 0.3, z);
    if (this.dyn.remote[i]) { audio.coin(p, gold); if (Math.random() < 0.3) this.fx.coinBurst(x, y, z, 1); return; } // a teammate's potato: they get it counted
    this.money += value; this.stats.jar++; this.stats.earned += value; this.coop.onPay(value, gold);
    this.ui.gain(value);
    if (gold || this.stats.jar % 3 === 0 || value >= 2) this.ui.floater(`+${value % 1 ? value.toFixed(1) : value} ₣`, p, gold ? '#fff2a0' : null);
    audio.coin(p, gold);
    if (gold) { this.fx.coinBurst(x, y, z, 8); this.fx.ring(x, y, z); this.shake(0.15); } else if (this.stats.jar % 4 === 0) this.fx.coinBurst(x, y, z, 1);
    this._milestones();
  }
  _milestones() {
    const m = MILESTONES.filter(n => n <= this.stats.jar).pop();
    if (m && m > (this.lastMilestone || 0)) {
      this.lastMilestone = m; if (this.stats.jar - m > 30) return; // reached long ago (loaded save / sync)
      this.ui.banner('PALIER ATTEINT', `${m.toLocaleString('fr-FR')} PATATES !`); audio.ui('fanfare'); this.say(LINES.milestone(m), 'cheer', true); this.fx.sparkle(JAR.x, JAR.rim + 0.5, JAR.z, 60, [1, 0.85, 0.4], 3); this._save();
    }
  }
  // ---------------- La Grande Vente (prestige) ----------------
  grandSale(remote = false, bonus) {
    if (!remote && this.stats.jar < 500) { audio.ui('deny'); this.say('Il faut au moins 500 patates dans le bocal pour intéresser la friterie !', 'shrug', true); return; }
    this.ui.closeShop(); this.player.enabled = false; input.wantLock = false; input.unlock();
    this.state = 'cine'; this.cineT = 0; this.ui.hideHud();
    const d = this.dyn;
    this.saleQueue = d.settled.filter(i => d.inJar[i] || d.paid[i]).sort((a, b) => d.db.py[b] - d.db.py[a]);
    this.saleBonusAmt = remote ? bonus : this.saleBonus(); this.saleCount = this.stats.jar; this.saleFill0 = this.machine.fillUnits;
    if (!remote) this.coop.onSale(this.saleBonusAmt);
    this.ui.banner('LA GRANDE VENTE', 'LA FRITERIE ACHÈTE TOUT !'); audio.ui('fanfare');
    this.say('La friterie rachète TOUT le bocal ! Regarde-moi ça !', 'cheer', true);
  }
  _saleCine(dt) {
    this.cineT += dt; const t = this.cineT, d = this.dyn;
    // orbiting crane shot: low & close, rising and pulling back
    const a = -1.9 + t * 0.25, rad = 30 + t * 2.2, h = 3 + t * 4.5;
    this.camera.position.set(JAR.x + Math.cos(a) * rad, h, JAR.z + Math.sin(a) * rad);
    this.camera.lookAt(JAR.x, 12 + t * 1.2, JAR.z); this.camera.fov = 55; this.camera.updateProjectionMatrix();
    if (t > 1.2 && this.machine.fillUnits > 0) {
      const drain = Math.max(30, this.saleFill0 / (60 * 3.5));
      this.machine.setFill(Math.max(0, this.machine.fillUnits - drain));
      for (let k = 0; k < 6; k++) { const a = Math.random() * 6.28, rr = Math.random() * JAR.R; this.fx.sparkle(JAR.x + Math.cos(a) * rr, this.machine.fillTop + 0.1, JAR.z + Math.sin(a) * rr, 1, [1, 0.85, 0.35], 2.5); }
      if (Math.random() < 0.3) { this.fx.coinBurst(JAR.x + (Math.random() - 0.5) * 4, this.machine.fillTop + 0.3, JAR.z + (Math.random() - 0.5) * 4, 2); audio.coin(null); }
    }
    if (t > 1.2) {
      const per = Math.max(8, Math.ceil(this.saleQueue.length / (60 * 3.2)));
      for (let k = 0; k < per && this.saleQueue.length; k++) {
        const i = this.saleQueue.shift(); if (d.st[i] !== ST.SETTLED) continue;
        const x = d.db.px[i], y = d.db.py[i], z = d.db.pz[i]; d.free(i);
        if (Math.random() < 0.35) this.fx.sparkle(x, y, z, 2, [1, 0.8, 0.3], 1.2);
        if (Math.random() < 0.04) { this.fx.coinBurst(x, y + 0.2, z, 2); audio.coin({ x, y, z }); }
      }
      this.shake(0.05);
    }
    if (t > 1.2 && !this.saleQueue.length && this.machine.fillUnits <= 0 && !this.saleDone) {
      this.saleDone = true; this.machine.setFill(0);
      this.money += this.saleBonusAmt; this.stats.earned += this.saleBonusAmt; this.ui.gain(this.saleBonusAmt);
      this.stats.prestige = (this.stats.prestige || 0) + 1; this.stats.lifetimeJar = (this.stats.lifetimeJar || 0) + this.saleCount; this.stats.jar = 0; this.overflowed = false;
      this.fx.ring(JAR.x, 1, JAR.z, [1, 0.85, 0.35], 64, 5); this.fx.sparkle(JAR.x, 2, JAR.z, 120, [1, 0.85, 0.4], 4); this.fx.coinBurst(JAR.x, 2.6, JAR.z, 30);
      audio.ui('fanfare'); audio.coin(null, true);
      this.ui.banner(`★ ${this.stats.prestige} · +${Math.round(this.saleBonusAmt).toLocaleString('fr-FR')} ₣`, 'VENDU !');
      this.saleEnd = t + 3;
    }
    if (this.saleDone && t > this.saleEnd) {
      this.saleDone = false; this.state = 'play'; this.ui.showHud(); this.player.enabled = true; input.wantLock = !isTouch(); input.clear(); if (!isTouch()) input.lock();
      this.say(`Tous tes gains sont maintenant multipliés par ${this.mult().toFixed(2).replace('.', ',')} ! On recommence ?`, 'thumbs', true); this._save();
    }
  }
  _overflow() {
    if (this.state !== 'play') return;
    this.spills = (this.spills || 0) + 1;
    if (!this.overflowed) { this.overflowed = true; this.ui.banner('INCROYABLE', 'LE BOCAL DÉBORDE !'); audio.ui('fanfare'); this.say('overflow', 'cheer'); this.shake(0.3); this.fx.sparkle(JAR.x, JAR.rim + 0.3, JAR.z, 80, [1, 0.85, 0.4], 3.5); this._save(); }
    else if (this.spills % 150 === 0) this.say('overflow', 'cheer');
  }
  _impact(x, y, z, s, kind) {
    const p = { x, y, z };
    if (kind === 'tramp') audio.boing(p, 1.3); else if (kind === 'glass') audio.thud('glass', p, s); else if (kind === 'wood') audio.thud('wood', p, s); else if (kind === 'potato') audio.thud('potato', p, s); else { audio.thud('ground', p, s); if (s > 2.5) this.fx.dust(x, y - 0.05, z, 2); }
  }
  // Gérard speaks (voice babble + bubble + gesture)
  say(key, gesture, raw) {
    const text = raw ? key : pick(Array.isArray(LINES[key]) ? LINES[key] : [String(key)]);
    const head = new THREE.Vector3(); this.shop.npc.head.getWorldPosition(head);
    const dur = audio.speak(text, head);
    this.shop.bubble.show(text, dur);
    if (this.camera.position.distanceTo(head) > 14 || this.ui.shopOpen) this.ui.say(text, dur); // far away: subtitle too
    const gs = gesture || { greet: 'wave', buy: 'thumbs', poor: 'shrug', gold: 'cheer', overflow: 'cheer', idle: 'point' }[key];
    if (gs) this.shop.npc.play(gs, gs === 'wave' ? 2.2 : 1.8);
  }

  // ---------------- states ----------------
  toMenu() {
    this.state = 'menu'; input.wantLock = false; input.unlock(); this.player.enabled = false; this.player.vm.visible = false;
    this.ui.hideHud(); this.ui.closePanel(); this.ui.showMenu(this.hasSave, { jar: this.stats.jar, money: this.money });
    this.menuT = 0; this.attractT = 0;
  }
  menuAction(a) {
    if (a === 'play') this._cloudGate(() => this.startPlay());
    else if (a === 'new') this.ui.panel('Nouvelle partie ?', '<div style="text-align:center">Ta progression, ton argent et le bocal seront remis à zéro.</div>', [['Oui, tout recommencer', () => { this.ui.closePanel(); this._newGame(); this.hasSave = false; cloud.unlink(); cloud.asked = false; this._cloudGate(() => this.startPlay()); }, true], ['Annuler', () => this.ui.closePanel()]]);
    else if (a === 'settings') this.ui.panel('Réglages', this.ui.settingsBody(), [['Retour', () => this.ui.closePanel(), true]]);
    else if (a === 'mp') this._cloudGate(() => this.ui.mpPanel({
      host: async o => { const code = await this.coop.host(o); if (code) { this.coop.lastName = o.name; this.ui.closePanel(); net.stopList(); this.startPlay(); setTimeout(() => this.ui.toast(`👥 Session ${code} créée — partage le code !`), 1500); } return code; },
      join: async (code, o) => { const ok = await this.coop.join(code, o); if (ok) { this.ui.closePanel(); net.stopList(); this.startPlay(); } return ok; },
      list: (kind, cb) => { const go = async () => { if (kind === 'online') { try { await this.coop.loadSupabase(); } catch { cb(null, true); return; } } net.listPublic(kind, cb); }; go(); },
      stopList: () => net.stopList(),
    }));
    else if (a === 'ach') this.ui.panel('Succès & Patatothèque', this.ach.panelHtml(), [['Retour', () => this.ui.closePanel(), true]]);
    else if (a === 'credits') this.ui.panel('Crédits', this.ui.credits(), [['Retour', () => this.ui.closePanel(), true]]);
  }
  startPlay() {
    audio.init();
    this.ui.fade(true);
    setTimeout(() => {
      // remove demo potatoes thrown in during the menu
      for (const i of this.attract) if (this.dyn.st[i] !== ST.NONE && !this.dyn.paid[i]) this.dyn.free(i);
      this.attract.clear(); this.dyn.recomputeTop();
      this.ui.hideMenu(); this.ui.showHud(); this.state = 'play';
      this.player.enabled = true; this.player.vm.visible = true; input.wantLock = !isTouch(); input.clear();
      this.ui.fade(false);
      const first = !this.hasSave && this.stats.picked === 0;
      if (!isTouch() && !first) input.lock();
      this._save();
      if (first) { this.readBook(() => this._welcome(true)); return; }
      this._welcome(false);
    }, 650);
  }
  // the tutorial: a real book appears in the player's hands; play resumes when it is closed
  readBook(after) {
    this.state = 'book'; this.player.enabled = false; input.wantLock = false; input.unlock(); this.ui.hideHud();
    this._bookMode(true);
    this.book3d.show(() => {
      this._bookMode(false);
      this.state = 'play'; this.ui.showHud(); this.player.enabled = true; input.wantLock = !isTouch(); input.clear(); if (!isTouch()) input.lock();
      after?.();
    });
  }
  // Reading mode: the world is frozen into a soft backdrop (one snapshot of the full post
  // pipeline) and only the book + hands are rendered each frame, at the device's full
  // pixel density: razor-sharp pages and very little GPU work.
  _bookMode(on) {
    const r = this.renderer;
    if (on) {
      if (!this.bookBg) {
        this.bookBgMat = new THREE.ShaderMaterial({ uniforms: { tMap: { value: null } }, depthTest: false, depthWrite: false,
          vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
          fragmentShader: 'uniform sampler2D tMap; varying vec2 vUv; void main(){ vec3 c = texture2D(tMap, vUv).rgb; float v = smoothstep(1.15, 0.35, length(vUv - 0.5) * 1.6); gl_FragColor = vec4(c * mix(0.62, 0.92, v), 1.0); }' });
        this.bookBg = new THREE.Scene(); const q = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.bookBgMat); q.frustumCulled = false; this.bookBg.add(q);
        this.bookBgCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
        // what the sharp pass needs to see: the hands/arms and the lights
        this.player.vm.traverse(o => o.layers.enable(1));
        this.scene.traverse(o => { if (o.isLight) o.layers.enable(1); });
      }
      // the snapshot is taken a few frames later, once the camera is at the player's eyes
      this.bookSnapIn = 3;
    } else {
      this.bookSnapIn = 0; this.bookSharp = false; r.shadowMap.autoUpdate = true; this._resize();
    }
  }
  _bookSnap() {
    const vmv = this.player.vm.visible, bv = this.book3d.root.visible; this.player.vm.visible = false; this.book3d.root.visible = false;
    this.composer.renderToScreen = false; this.composer.render(); this.composer.renderToScreen = true;
    this.player.vm.visible = vmv; this.book3d.root.visible = bv;
    this.bookBgMat.uniforms.tMap.value = this.composer.readBuffer.texture;
    this.renderer.shadowMap.autoUpdate = false;
    this.bookSharp = true; this._resize();
  }
  _renderBook() {
    const r = this.renderer, c = this.camera, ac = r.autoClear;
    r.setRenderTarget(null); r.autoClear = false; r.clear();
    r.render(this.bookBg, this.bookBgCam);
    const bg = this.scene.background; this.scene.background = null; // a colour background would clear the backdrop
    r.clearDepth(); c.layers.set(1); r.render(this.scene, c); c.layers.set(0);
    this.scene.background = bg;
    r.autoClear = ac;
  }
  _welcome(first) {
    setTimeout(() => {
      if (first) { this.say('Bienvenue ! Ramasse les patates du désert et verse-les dans le bac, au pied du bocal. Bonne récolte !', 'wave', true); this.ui.toast('🥔 Ramasse des patates dans le désert !'); }
      else this.say('greet', 'wave');
      this.lastGreet = this.t;
    }, 700);
  }
  pause() {
    if (this.state !== 'play') return;
    this.state = 'pause'; input.wantLock = false; input.unlock(); this.player.enabled = false; this._save();
    this.ui.panel('Pause', `<div style="text-align:center;opacity:.85">🥔 ${this.stats.jar.toLocaleString('fr-FR')} dans le bocal · ${this.stats.picked.toLocaleString('fr-FR')} ramassées · ✨ ${this.stats.gold} dorées</div>`, [
      ['Reprendre', () => this.resume(), true],
      ...(net.active ? [['📋 Copier le lien d’invitation', () => { navigator.clipboard?.writeText(this.coop.inviteLink()).then(() => this.ui.toast('Lien copié !'), () => this.ui.toast(this.coop.inviteLink())); }], ['🚪 Quitter la session', () => { this.ui.closePanel(); this.coop.leave().then(() => { this.state = 'play'; this.pause(); }); }]] : []),
      [cloud.linked ? `☁️ Code de sauvegarde : ${cloud.code}` : '☁️ Sauvegarder en ligne', () => {
        const back = () => { this.state = 'play'; this.pause(); };
        if (!cloud.linked) return this._cloudPanel(back, back);
        this.ui.panel('Sauvegarde en ligne', `<div class="cloud"><div class="cl-ico">☁️</div><p>Ta partie est sauvegardée en ligne avec le code</p><div class="cl-big">${cloud.code}</div><p style="opacity:.75">Tape ce code sur un autre appareil pour la retrouver.</p></div>`, [
          ['Retour', back, true],
          ['Utiliser un autre code', () => { cloud.unlink(); this._cloudPanel(back, back); }],
        ]);
      }],
      ['📖 Relire le manuel', () => { this.ui.closePanel(); this.readBook(); }],
      ['Succès & Patatothèque', () => this.ui.panel('Succès & Patatothèque', this.ach.panelHtml(), [['Retour', () => { this.state = 'play'; this.pause(); }, true]])],
      ['Réglages', () => this.ui.panel('Réglages', this.ui.settingsBody(), [['Retour', () => { this.state = 'play'; this.pause(); }, true]])],
      ['Menu principal', () => { this._save(); this.ui.fade(true); setTimeout(() => { this.toMenu(); this.ui.fade(false); }, 600); }],
    ]);
  }
  resume() { this.ui.closePanel(); this.state = 'play'; this.player.enabled = true; input.wantLock = !isTouch(); input.clear(); if (!isTouch()) input.lock(); }
  openShop() {
    if (this.ui.shopOpen) return;
    this.player.enabled = false; input.wantLock = false; input.unlock(); input.clear();
    audio.ui('open'); audio.thud('metal', null, 2);
    const line = pick(LINES.greet); this.ui.openShop(line); this.say(line, 'wave', true);
  }
  onOverlayClosed() {
    if (this.state === 'play' && !this.ui.shopOpen && !this.ui.panelOpen) { this.player.enabled = true; input.wantLock = !isTouch(); input.clear(); if (!isTouch()) input.lock(); }
    if (this.state === 'pause') { this.state = 'play'; this.pause(); }
  }

  // ---------------- menu cinematic ----------------
  _menuCamera(dt) {
    this.menuT += dt;
    // slow orbit-and-dolly around the jar + farm, looping smoothly
    // low, slow orbit looking UP at the building-sized jar and its elevator tower (jar framed on the right)
    const t = this.menuT * 0.03, a = -1.75 + Math.sin(t * Math.PI * 2) * 0.8;
    const rad = 36 + Math.sin(t * 4.1) * 5, h = 1.8 + Math.sin(t * 2.3) * 1.2 + 1.2;
    this.camera.position.set(JAR.x + Math.cos(a) * rad, ground(JAR.x + Math.cos(a) * rad, JAR.z + Math.sin(a) * rad) + h, JAR.z + Math.sin(a) * rad);
    this.camera.lookAt(JAR.x, 13 + Math.sin(t * 3) * 2, JAR.z);
    this.camera.rotateY(0.34); this.camera.rotateZ(Math.sin(t * 5) * 0.015);
    if (this.camera.fov !== 50) { this.camera.fov = 50; this.camera.updateProjectionMatrix(); }
    // demo: the farm runs on its own — potatoes fly from the field into the bin
    this.attractT -= dt;
    const jarFull = this.machine.fillRatio(this.dyn) > 1.05;
    if (this.attractT <= 0 && this.dyn.live.length < 300 && !jarFull) {
      this.attractT = 0.22;
      const r = Math.random, sx = BIN.x - 4 + r() * 3, sz = BIN.z - 6 - r() * 4;
      const i = this.dyn.spawnRandom(rng((r() * 1e9) | 0), sx, ground(sx, sz) + 0.1, sz);
      if (i >= 0) {
        this.attract.add(i);
        const tg = new THREE.Vector3(); this.machine.binTarget(r, tg);
        this.dyn.fly(i, tg, 1.0 + r() * 0.3, 2.5 + r(), id => this.dyn.setFree(id, 0, -2, 0));
      }
    }
  }

  // ---------------- frame ----------------
  _frame() {
    const now = performance.now(); const dt = Math.min(0.05, (now - this.last) / 1000); this.last = now;
    this.fps = damp(this.fps, 1 / Math.max(dt, 1e-3), 3, dt);
    if (!this.bookSharp) this._adaptive(dt);
    this._update(dt);
    this.grade.uniforms.uTime.value = this.t % 100;
    if (this.ctxLost) return;
    if (this.bookSnapIn > 0 && --this.bookSnapIn === 0) this._bookSnap();
    if (this.bookSharp) this._renderBook();
    else {
      // shadows: phones refresh the shadow map every other frame (the sun barely moves; the
      // light matrices are only updated with the map, so it always stays consistent)
      const every = settings.q.shadowEvery || 1, sm = this.renderer.shadowMap;
      sm.autoUpdate = every <= 1; if (every > 1) sm.needsUpdate = (this.frameN = (this.frameN || 0) + 1) % every === 0;
      this.composer.render();
    }
  }
  // advance the simulation by `sec` seconds at 60 Hz without rendering (automated tests)
  step(sec) { for (let k = 0; k < Math.round(sec * 60); k++) this._update(1 / 60); }
  _update(dt) {
    this.t += dt;
    input.update(dt);
    this.shakeAmt = Math.max(0, this.shakeAmt - dt * 1.5);
    if (this.state === 'menu') this._menuCamera(dt);
    else {
      if (this.state === 'play' && input.pressed('pause')) this.pause();
      this.player.update(dt, this.t);
      this.story.update(dt);
      if (this.state === 'play') { this.stats.time += dt; this._gerardAI(dt); this.ach.update(dt); }
      if (this.state === 'cine') this._saleCine(dt);
    }
    this.book3d.update(dt, this.t);
    // clock: 1 in-game hour = 45 s by day, nights pass 3x faster
    const h = this.stats.hour, night = h >= 20.5 || h < 5.5, golden = h >= 15.5 && h < 19.5;
    this.stats.hour = (h + dt / (golden ? 110 : 55) * (night ? 3 : 1)) % 24; this.field.setTime(this.stats.hour); this.night.update(dt); this.coop.update(dt);
    if (this.field.night > 0.5 && Math.random() < dt * 25) { const a = Math.random() * 6.28, r = 3 + Math.random() * 14, c = this.camera.position; const x = c.x + Math.cos(a) * r, z = c.z + Math.sin(a) * r; this.fx.glow.emit(x, ground(x, z) + 0.4 + Math.random() * 1.4, z, (Math.random() - 0.5) * 0.3, 0.05, (Math.random() - 0.5) * 0.3, 2.5 + Math.random() * 2, 0.06, 0, -0.02, 0.2, 0.75, 1, 0.35, 1); }
    this.field.followSun(this.camera.position);
    this.field.update(dt, this.camera.position, this.fx); this.machine.jarFill.update(this.camera.position);
    this.slides.update(dt);
    this.machines.update(dt);
    this.belts.update(dt);
    if (this.state === 'menu') this.story.update(dt);
    this.machine.update(dt, this.dyn, this.t);
    this.dyn.update(dt, { belt: this.machine.belt });
    this.machine.setCount(this.stats.jar);
    this.shop.night = this.field.night;
    this.shop.update(dt, this.gerardLook || this.camera.position, audio.voiceAmp(), this.t, this.camera);
    this.fx.update(dt);
    audio.setListener(this.camera); audio.setMotor(this.machine.speed, Math.min(1, this.machine.queue / 20));
    if (this.state !== 'menu' && this.state !== 'loading') this.ui.updateHud(dt);
    this.autosave = (this.autosave || 0) + dt; if (this.autosave > 15 && this.state === 'play') { this.autosave = 0; this._save(); }
  }
  unlockBlackHole() {
    if (this.state !== 'play' && this.state !== 'pause') return;
    const first = !this.stats.blackhole; this.stats.blackhole = 1; this._save();
    this.player.setTool('blackhole');
    this.ui.banner(first ? 'CODE SECRET' : 'TROU NOIR', first ? '🕳️ TROU NOIR DÉBLOQUÉ' : 'DANS TES MAINS');
    audio.ui('fanfare'); this.shake(0.4);
    if (first) this.say('Qu’est-ce que… Un TROU NOIR ?! Range ça tout de suite… ou alors vide-le dans mon bac, hein.', 'point', true);
  }
  _codePad() {
    if (document.querySelector('.code-pad')) return;
    const pad = document.createElement('div'); pad.className = 'code-pad';
    pad.innerHTML = '<div class="box">Code secret<div class="scr"></div><div class="keys">' + [1, 2, 3, 4, 5, 6, 7, 8, 9, '✕', 0, '⌫'].map(k => `<button data-k="${k}">${k}</button>`).join('') + '</div></div>';
    document.body.appendChild(pad); let v = ''; const scr = pad.querySelector('.scr');
    pad.addEventListener('pointerdown', e => {
      const b = e.target.closest('button'); if (!b) { if (e.target === pad) pad.remove(); return; }
      e.preventDefault(); audio.ui('click'); const k = b.dataset.k;
      if (k === '✕') { pad.remove(); return; }
      v = k === '⌫' ? v.slice(0, -1) : (v + k).slice(0, 6); scr.textContent = v.replace(/./g, '•');
      if (v.length === 6) { if (v === '290925') { pad.remove(); this.unlockBlackHole(); } else { scr.textContent = '✗'; audio.ui('deny'); v = ''; } }
    });
  }
  _gerardAI() {
    const d = Math.hypot(this.player.pos.x - SHOP.x, this.player.pos.z - SHOP.z);
    if (d < 7 && this.t - this.lastGreet > 75) { this.lastGreet = this.t; this.say('greet', 'wave'); }
    if (this.t > this.nextIdle) { this.nextIdle = this.t + 45 + Math.random() * 50; if (d < 16) this.say('idle', Math.random() < 0.5 ? 'point' : null); }
  }
  _adaptive(dt) {
    if (!settings.v.adaptiveResolution) { if (this.renderScale !== 1) { this.renderScale = 1; this._resize(); } return; }
    if (this.state !== 'play' && this.state !== 'cine') { this.slow = 0; this.fast = 0; return; } // menus/pauses don't count
    const STEPS = [1, 0.85, 0.72, 0.6, 0.5], order = ['ultra', 'high', 'medium', 'low'];
    this.adCool = Math.max(0, (this.adCool || 0) - dt); this.goodT = this.goodT || 0;
    // sustained frames under 50 fps: lower the internal resolution one notch (never twice within
    // 1.5 s, so buffers are not reallocated in a burst); smooth frames slowly win it back
    // reacts fast: under ~52 fps the slowness accumulates (twice as fast under 35 fps), and the
    // first seconds of play settle quickly on the right level instead of stuttering for long
    this.playT = (this.playT || 0) + dt; const early = this.playT < 6;
    if (dt > 1 / 52) { this.slow += dt > 1 / 35 ? dt * 2 : dt; this.fast = 0; this.goodT = 0; } else if (dt < 1 / 57) { this.fast += dt; this.goodT += dt; this.slow = Math.max(0, this.slow - dt * 0.5); }
    const k = STEPS.indexOf(this.renderScale) < 0 ? 0 : STEPS.indexOf(this.renderScale);
    if (this.slow > 0.35 && this.adCool <= 0 && k < STEPS.length - 1) { this.renderScale = STEPS[Math.min(STEPS.length - 1, k + (dt > 1 / 30 ? 2 : 1))]; this.slow = 0; this.adCool = early ? 0.4 : 0.9; this._resize(); }
    // at the lowest resolution and still slow: one quality level down, back to sharp resolution.
    // If a level climbed back up fails again, it stays locked for the session (no ping-pong).
    else if (this.slow > (early ? 0.8 : 1.6) && k === STEPS.length - 1) {
      const qi = order.indexOf(settings.v.quality); this.slow = 0;
      if (qi >= 0 && qi < order.length - 1) {
        if (this.climbT && performance.now() - this.climbT < 20000) this.qLock = settings.v.quality;
        settings.set('quality', order[qi + 1]); this.renderScale = STEPS[1]; this._resize(); this.adCool = 3; this.ui?.toast('⚙️ Qualité ajustée pour rester fluide');
      }
    }
    if (this.fast > 4 && k > 0 && this.adCool <= 0) { this.renderScale = STEPS[k - 1]; this.fast = 0; this.adCool = 1.5; this._resize(); }
    // a full minute of perfectly smooth play at full resolution below the device's best level:
    // try one level higher again (the game always looks for the maximum the device can hold)
    const qi = order.indexOf(settings.v.quality), best = order.indexOf(this.qBest || settings.v.quality);
    if (!this.qBest || qi < best) this.qBest = settings.v.quality;
    if (this.goodT > 60 && k === 0 && qi > 0 && order[qi - 1] !== this.qLock && !this.climbDone?.[qi - 1]) {
      this.goodT = 0; (this.climbDone ||= {})[qi - 1] = 1; this.climbT = performance.now();
      settings.set('quality', order[qi - 1]); this.ui?.toast('✨ Graphismes augmentés : ton appareil tient le coup !');
    }
  }
}

const game = new Game();
window.__game = game; game.rng = rng; game.input = input; // handy for debugging / automated tests
game.boot().catch(e => { console.error(e); const t = document.querySelector('.ld-text'); if (t) t.textContent = 'Erreur : ' + e.message; });
