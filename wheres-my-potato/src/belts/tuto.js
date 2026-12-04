import * as THREE from 'three';
import { BIN } from '../world/machine.js';
import { audio } from '../audio/audio.js';
import { isTouch } from '../core/util.js';
import { INFO } from './stations.js';

// =====================================================================================
// TUTO PAR ACHAT — the first time an item is bought, a step-by-step card slides in:
// each step is checked against the real production counters (sys.fac) relative to the
// moment the tutorial started, Gérard says it out loud, and a bouncing orange 3D arrow
// floats over what you should look at (the bin, the nearest belt, the nearest oven…).
// Every tutorial reminds the player that the chain works with whatever machines they own.
// =====================================================================================
const key = () => (isTouch() ? '' : ' (touche 6)');

function steps(id) {
  const P = (t) => ({ // "place this machine on a belt" step
    t: `Avec la clé 🔧, choisis ${INFO[t].icon} ${INFO[t].short} puis vise un tapis et clique`,
    say: `Prends la clé 🔧${key()}, choisis ${INFO[t].name} dans la barre du bas, vise un de tes tapis : un fantôme vert montre où elle va. Clic pour la poser !`,
    done: (f, s) => (f['pl_' + t] || 0) > (s['pl_' + t] || 0), at: 'belt',
  });
  switch (id) {
    case 'tapis': return [
      { t: `Prends la clé 🔧${key()}`, say: `Voilà tes premiers mètres de tapis ! Prends la clé 🔧${key()} pour construire.`, done: (f, s, g) => g.player.tool === 'build' },
      { t: 'Vise le sol et clique : c’est le DÉBUT du tapis', say: 'Vise le sable et clique : c’est là que le tapis commence.', done: (f, s) => f.dragged && f.dragged !== s.dragged || f.laid > s.laid, at: 'near' },
      { t: 'Marche ou regarde plus loin : il s’étire. Approche le bout du BAC : il s’aimante', say: 'Plus tu avances, plus il grandit ; reviens, il rétrécit. Amène le bout au-dessus du BAC : il se pose pile dedans. Clic pour le poser !', done: (f, s) => f.laid > s.laid, at: 'bin' },
      { t: 'Relie la fin d’un tapis au-dessus du bac', say: 'Il faut que le bout du tapis soit AU-DESSUS du bac, sinon tout tombe par terre. Approche le bout du bac jusqu’au contour vert.', done: (f) => !!f.binLinked, at: 'bin' },
      { t: 'Verse des patates sur le tapis (vise-le avec le seau)', say: 'Maintenant vide tes patates SUR le tapis : vise-le et verse. Le tapis fait le reste !', done: (f, s) => f.cap > s.cap, at: 'belt' },
      { t: 'Regarde-les tomber dans le bac 💰', say: 'Et hop, dans le bac ! Chaque machine que tu ajoutes sur le tapis fera gagner PLUS. Pas besoin de tout avoir : la chaîne marche avec ce que tu possèdes.', done: (f, s) => f.bin > s.bin, at: 'bin' },
    ];
    case 'hopper': return [P('hopper'),
      { t: 'La roue creuse le désert et remplit le tapis', say: 'Regarde la roue à godets : elle creuse le sable et verse les patates dans l’entonnoir. Plus besoin de les porter !', done: (f, s) => (f.auto || 0) > (s.auto || 0), at: 'hopper' },
      { t: 'Ta chaîne tourne toute seule jusqu’au bac 💰', say: 'Pose-la au DÉBUT du tapis : tout ce qu’elle sort passe dans tes machines. Améliore-la chez moi pour qu’elle tourne plus vite !', done: (f, s) => f.bin > s.bin, at: 'bin' }];
    case 'washer': return [P('washer'),
      { t: 'Une patate passe dans les brosses : lavée ×1,3', say: 'Les brosses frottent, l’eau rince : une patate propre vaut 30 % de plus !', done: (f, s) => f.wash > s.wash, at: 'washer' },
      { t: 'Livre une patate lavée au bac', say: 'Tu vois ? Une seule machine suffit déjà à gagner plus. Les autres viendront quand tu voudras.', done: (f, s) => f.bin > s.bin, at: 'bin' }];
    case 'cutter': return [P('cutter'),
      { t: 'Une patate se fait trancher en frites blanches', say: 'TCHAK ! Des frites crues. Mais attention…', done: (f, s) => f.raw > s.raw, at: 'cutter' },
      { t: 'Les frites CRUES s’arrêtent au bout du tapis', say: 'Les frites crues ne peuvent pas aller au bac : elles attendent au bout. Il te faudra le GRAND FOUR et ses friteuses pour les cuire !', done: (f, s, g) => f.rawBlock && (f.cook > s.cook || g.level('oven') > 0 || f.rawBlock !== s.rawBlock || s.rawBlock), at: 'end' }];
    case 'oven': return [P('oven'),
      { t: 'Le four est vide : achète une FRITEUSE chez Gérard', say: 'Un four sans friteuse, ça ne cuit rien : regarde le voyant rouge. Achète au moins une friteuse !', done: (f, s, g) => g.level('fryer') > 0, at: 'oven' },
      { t: 'Avec la clé, choisis 🧺 et vise le four pour l’installer', say: 'Choisis la friteuse 🧺 dans la barre, vise le four et clique : elle se visse dedans.', done: (f, s, g) => g.belts.placed('fryer') > 0, at: 'oven' },
      { t: 'Le four plonge les frites dans l’huile : dorées ×5 !', say: 'Plongée dans l’huile bouillante… et voilà des frites DORÉES : cinq fois plus chères !', done: (f, s) => f.cook > s.cook, at: 'oven' }];
    case 'fryer': return [
      { t: 'Avec la clé, choisis 🧺 et vise un GRAND FOUR', say: 'Une friteuse se pose DANS un grand four. Choisis-la dans la barre, vise le four, clique ! Jusqu’à 3 par four : plus il y en a, plus ça va vite.', done: (f, s, g) => g.belts.placed('fryer') > (s._fry || 0), at: 'oven', init: (s, g) => { s._fry = g.belts.placed('fryer'); } },
      { t: 'Cuis une portion de frites', say: 'Chaque friteuse cuit une portion en même temps. Regarde-les plonger !', done: (f, s) => f.cook > s.cook, at: 'oven' }];
    case 'salt': return [P('salt'),
      { t: 'La salière secoue : ×1,5', say: 'Clac clac clac ! Le sel, ça marche sur tout : patates ou frites. ×1,5 !', done: (f, s) => f.salt > s.salt, at: 'salt' },
      { t: 'Livre au bac', say: 'Pose-la où tu veux sur la chaîne : avant ou après le four, ça marche.', done: (f, s) => f.bin > s.bin, at: 'bin' }];
    case 'packer': return [P('packer'),
      { t: 'Elle n’emballe que les frites CUITES : place-la après le four', say: 'L’emballeuse roule un cornet en papier et y verse les frites CUITES. Les patates crues passent sans s’arrêter.', done: (f, s) => f.cone > s.cone, at: 'packer' },
      { t: 'Livre un cornet au bac : ×2 !', say: 'Un cornet vaut le double ! Voilà du vrai commerce.', done: (f, s) => f.bin > s.bin, at: 'bin' }];
    case 'sauce': return [P('sauce'),
      { t: 'Les canons tirent ketchup et mayo : ×1,5', say: 'Ketchup à gauche, mayo à droite… FEU ! Une portion saucée vaut 50 % de plus.', done: (f, s) => f.sauce > s.sauce, at: 'sauce' },
      { t: 'Livre au bac', say: 'Le canon marche même sans emballeuse. Mais avec tout… c’est la fortune !', done: (f, s) => f.bin > s.bin, at: 'bin' }];
  }
  return null;
}
const TITLE = { tapis: ['🛤️', 'Tapis roulant'], hopper: ['🏗️', 'Trémie automatique'], washer: ['🧽', 'Laveuse à brosses'], cutter: ['🔪', 'Coupe-frites'], oven: ['♨️', 'Grand four'], fryer: ['🧺', 'Friteuse'], salt: ['🧂', 'Salière géante'], packer: ['🍟', 'Emballeuse à cornets'], sauce: ['🥫', 'Canon à sauce'] };

export class Tuto {
  constructor(g, sys) {
    this.g = g; this.sys = sys; this.q = []; this.cur = null; this.t = 0;
    const el = this.el = document.createElement('div'); el.className = 'btuto';
    document.getElementById('hud')?.appendChild(el);
    // the 3D arrow: a chunky orange arrow with a dark rim, bobbing + spinning over the target
    const A = this.arrow = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color: 0xff8a1e, emissive: 0x6a2600, roughness: 0.35, metalness: 0.1 });
    const rim = new THREE.MeshBasicMaterial({ color: 0x2a1408, side: THREE.BackSide });
    const head = new THREE.Mesh(new THREE.ConeGeometry(0.3, 0.45, 20), mat); head.rotation.x = Math.PI; head.position.y = 0.22;
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.5, 14), mat); shaft.position.y = 0.68;
    const h2 = new THREE.Mesh(head.geometry, rim); h2.rotation.x = Math.PI; h2.position.y = 0.22; h2.scale.setScalar(1.12);
    const s2 = new THREE.Mesh(shaft.geometry, rim); s2.position.y = 0.68; s2.scale.set(1.25, 1.04, 1.25);
    A.add(head, shaft, h2, s2);
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.34, 0.44, 32), new THREE.MeshBasicMaterial({ color: 0xffa040, transparent: true, opacity: 0.7, depthWrite: false, side: THREE.DoubleSide }));
    this.ring.rotation.x = -Math.PI / 2; this.ring.renderOrder = 3;
    this.arrowRoot = new THREE.Group(); this.arrowRoot.add(A, this.ring); this.arrowRoot.visible = false; g.scene.add(this.arrowRoot);
    this.aPos = new THREE.Vector3(); this.aVel = new THREE.Vector3(); this.aSet = false;
    this.done = g.stats.tutoDone || (g.stats.tutoDone = {});
  }
  start(id) {
    if (this.done[id] || !steps(id)) return;
    if (this.cur?.id === id || this.q.includes(id)) return;
    if (this.cur) this.q.push(id); else this._begin(id);
  }
  _begin(id) {
    const f = this.sys.fac, s0 = JSON.parse(JSON.stringify(f));
    const st = steps(id); for (const x of st) x.init?.(s0, this.g);
    this.cur = { id, st, s0, k: 0, t: 0, said: -1, out: 0 };
    const [ic, name] = TITLE[id];
    this.el.innerHTML = `<div class="bt-h"><span class="bt-ic">${ic}</span><div><small>NOUVEAU · TUTO</small><b>${name}</b></div><i class="bt-x" title="Passer">✕</i></div><ol>${st.map((x, i) => `<li data-i="${i}"><span class="bt-c"></span><em>${x.t}</em></li>`).join('')}</ol><div class="bt-bar"><div></div></div>`;
    this.el.querySelector('.bt-x').addEventListener('pointerdown', e => { e.stopPropagation(); this._finish(true); });
    this.el.classList.remove('out'); void this.el.offsetWidth; this.el.classList.add('on');
    this._mark();
  }
  _mark() {
    const c = this.cur; if (!c) return;
    this.el.querySelectorAll('li').forEach((li, i) => { li.classList.toggle('ok', i < c.k); li.classList.toggle('now', i === c.k); });
    this.el.querySelector('.bt-bar div').style.width = (100 * c.k / c.st.length) + '%';
  }
  _finish(skip) {
    const c = this.cur; if (!c) return;
    this.done[c.id] = 1; this.cur = null; this.arrowRoot.visible = false; this.aSet = false;
    this.el.classList.add('out'); setTimeout(() => { if (!this.cur) this.el.classList.remove('on', 'out'); }, 650);
    if (!skip) { audio.ui('fanfare'); this.g.ui.toast(`✅ Tuto terminé : ${TITLE[c.id][1]}`, 'good'); }
    this.g._save?.();
    if (this.q.length) setTimeout(() => { if (!this.cur && this.q.length) this._begin(this.q.shift()); }, 1400);
  }
  _target(at) {
    const sys = this.sys, P = this.g.player.pos, v = new THREE.Vector3();
    if (at === 'bin') return v.set(BIN.x, BIN.h + 0.35, BIN.z);
    if (at === 'near') return null;
    let best = null, bd = 1e9;
    for (const bt of sys.belts) {
      if (bt.dying) continue;
      if (at === 'belt' || at === 'end') {
        const s = at === 'end' ? bt.len - 0.3 : Math.max(0.3, Math.min(bt.len - 0.3, (P.x - bt.a.x) * bt.dir.x + (P.z - bt.a.z) * bt.dir.z));
        const p = bt.point(s, 0, 0.35, new THREE.Vector3()), d = p.distanceTo(P);
        if (at === 'end' && !bt.items.some(it => it.form === 1)) continue;
        if (d < bd) { bd = d; best = p; }
      } else for (const st of bt.stations) if (st.type === at) { const p = bt.point(st.s, 0, (st.H || 1.2) + 0.25, new THREE.Vector3()), d = p.distanceTo(P); if (d < bd) { bd = d; best = p; } }
    }
    return best;
  }
  update(dt) {
    const c = this.cur; if (!c) return;
    const g = this.g; if (g.state !== 'play') { this.arrowRoot.visible = false; return; }
    c.t += dt; this.t += dt;
    if (c.fin) { this.arrowRoot.visible = false; return; }
    const step = c.st[c.k];
    if (c.said !== c.k && c.t > 0.6) { c.said = c.k; g.say(step.say, c.k === 0 ? 'wave' : 'point', true); }
    if (c.t > 0.35 && step.done(this.sys.fac, c.s0, g)) {
      audio.ui('page'); const li = this.el.querySelector(`li[data-i="${c.k}"]`); li?.classList.add('pop');
      c.k++; c.t = 0; this._mark();
      if (c.k >= c.st.length) { c.fin = 1; setTimeout(() => { if (this.cur === c) this._finish(false); }, 900); }
    }
    if (c.fin) { this.arrowRoot.visible = false; return; }
    // the arrow springs toward its target, bobs, spins, and the ground ring pulses
    const tgt = this._target(c.st[c.k].at);
    if (!tgt) { this.arrowRoot.visible = false; this.aSet = false; return; }
    if (!this.aSet) { this.aPos.copy(tgt).y += 3; this.aVel.set(0, 0, 0); this.aSet = true; }
    this.aVel.addScaledVector(_d.subVectors(tgt, this.aPos), 60 * dt).multiplyScalar(Math.exp(-9 * dt)); this.aPos.addScaledVector(this.aVel, dt);
    const R = this.arrowRoot; R.visible = true; R.position.copy(this.aPos);
    const bob = Math.abs(Math.sin(this.t * 4.2)); this.arrow.position.y = 0.85 + bob * 0.4;
    const sq = 1 - Math.max(0, 0.25 - bob) * 1.4; this.arrow.scale.set(2 - sq, sq, 2 - sq);
    this.arrow.rotation.y += dt * 2.4;
    const k = (this.t * 1.3) % 1; this.ring.scale.setScalar(0.6 + k * 1.6); this.ring.material.opacity = 0.75 * (1 - k);
    const dist = g.camera.position.distanceTo(this.aPos); R.scale.setScalar(0.7 * Math.max(1, dist / 7)); this.ring.position.y = -0.1 / R.scale.x;
  }
}
const _d = new THREE.Vector3();
