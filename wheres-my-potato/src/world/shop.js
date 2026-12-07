import * as THREE from 'three';
import { boxGeo, Batcher } from './build.js';
import { canvasTex, textCanvas } from '../gfx/textures.js';
import { Gerard } from '../actors/npc.js';
import { Bubble } from '../actors/bubble.js';
import { rng } from '../core/util.js';
import { CLEAR } from './field.js';
import { buildStall } from './stall.js';
import { Hand, POSES, gloveMaterial } from '../actors/handmesh.js';

// =====================================================================================
// GÉRARD'S SHOP: wooden market stall, striped awning, shelves displaying every upgrade
// (the displayed models swap as you buy them), chalkboard, bell, and Gérard himself.
// =====================================================================================
export const SHOP = { x: -11, z: -17 };

// Upgrade catalogue: each item has levels; value(level) gives the gameplay value.
export const ITEMS = [
  { id: 'bucket', icon: '🪣', name: 'Contenant', levels: [
    { name: 'Mains nues', price: 0, cap: 0, desc: 'Tu portes les patates dans tes bras.' },
    { name: 'Seau en fer', price: 40, cap: 12, desc: 'Un vieux seau cabossé. Ramasse 12 patates d’un coup.' },
    { name: 'Grand seau galvanisé', price: 260, cap: 30, desc: '30 patates. Ça commence à peser.' },
    { name: 'Bassine géante', price: 1100, cap: 70, desc: 'Une bassine de lessive XXL. 70 patates.' },
    { name: 'Benne à bras', price: 4200, cap: 160, desc: 'Gérard l’a soudée lui-même. 160 patates.' },
  ] },
  { id: 'gloves', icon: '🧤', name: 'Gants de récolte', levels: [
    { name: 'Sans gants', price: 0, cap: 3, desc: '3 patates dans les bras.' },
    { name: 'Gants de jardin', price: 60, cap: 5, desc: '5 patates dans les bras.' },
    { name: 'Gants de pro', price: 320, cap: 8, desc: '8 patates dans les bras, prises plus rapides.' },
  ] },
  { id: 'magnet', icon: '🧲', name: 'Râteau aimanté', levels: [
    { name: 'Aucun', price: 0, radius: 0.85, rate: 9, desc: 'Portée de ramassage normale.' },
    { name: 'Râteau aimanté', price: 190, radius: 1.3, rate: 14, desc: 'Attire les patates de plus loin.' },
    { name: 'Aimant à tubercules', price: 800, radius: 1.85, rate: 20, desc: 'Personne ne sait comment ça marche.' },
    { name: 'Vortex à patates', price: 2900, radius: 2.6, rate: 30, desc: 'Gérard décline toute responsabilité.' },
  ] },
  { id: 'vacuum', icon: '🌀', name: 'Aspirateur à patates', levels: [
    { name: 'Aucun', price: 0, cap: 0, range: 0, rate: 0, desc: 'Pas d’aspirateur.' },
    { name: 'Aspirateur de jardin', price: 480, cap: 45, range: 5, rate: 16, desc: 'Aspire les patates jusqu’à 5 m dans un réservoir de 45. Outil 3.' },
    { name: 'Aspirateur industriel', price: 1900, cap: 110, range: 8, rate: 32, desc: '8 m de portée, 110 patates, deux fois plus vite.' },
    { name: 'Trou noir portatif', price: 6800, cap: 260, range: 12, rate: 60, desc: 'Avale 500 MILLIONS de patates par seconde. Ne pas pointer vers Gérard.' },
  ] },
  { id: 'cannon', icon: '💥', name: 'Canon à patates', levels: [
    { name: 'Aucun', price: 0, power: 0, rate: 0, desc: 'Pas de canon.' },
    { name: 'Canon à patates', price: 750, power: 13, rate: 5, desc: 'Tire tes patates jusqu’au bac depuis les dunes. Outil 4. La trajectoire devient verte quand ça rentre !' },
    { name: 'Double canon', price: 2700, power: 17, rate: 9, desc: 'Deux patates par tir, plus loin, plus vite.' },
  ] },
  { id: 'boots', icon: '🥾', name: 'Bottes', levels: [
    { name: 'Chaussures de ville', price: 0, speed: 1, desc: 'Vitesse normale.' },
    { name: 'Bottes de champ', price: 130, speed: 1.2, desc: '+20 % de vitesse.' },
    { name: 'Bottes de course', price: 650, speed: 1.42, desc: '+42 % de vitesse, saut plus haut.' },
  ] },
  { id: 'motor', icon: '⚙️', name: 'Moteur du convoyeur', levels: [
    { name: 'Moteur d’origine', price: 0, feed: 0.3, speed: 12, desc: '≈ 3 patates / seconde, 1 s jusqu’au sommet.' },
    { name: 'Moteur révisé', price: 110, feed: 0.2, speed: 14, desc: '≈ 5 patates / seconde, 0,8 s jusqu’au sommet.' },
    { name: 'Moteur diesel', price: 380, feed: 0.13, speed: 17, desc: '≈ 8 patates / seconde, 0,7 s jusqu’au sommet.' },
    { name: 'Turbo agricole', price: 1150, feed: 0.08, speed: 20, desc: '≈ 12 patates / seconde, 0,6 s jusqu’au sommet.' },
    { name: 'Moteur de fusée', price: 3600, feed: 0.045, speed: 24, desc: '≈ 22 patates / seconde, 0,5 s jusqu’au sommet. Bruyant.' },
  ] },
  { id: 'fertilizer', icon: '🌱', name: 'Engrais', levels: [
    { name: 'Aucun', price: 0, grow: 1, gold: 0.0, desc: 'Les patates repoussent en 15-35 s.' },
    { name: 'Compost maison', price: 270, grow: 0.6, gold: 0.008, desc: 'Repousse plus vite, quelques patates dorées.' },
    { name: 'Engrais miracle', price: 980, grow: 0.33, gold: 0.025, desc: 'Repousse éclair, patates dorées fréquentes.' },
  ] },
  // ---- MACHINES (unlocked by the story, chapter 2) ----
  { id: 'catapult', icon: '🏰', name: 'Catapulte géante', machine: true, levels: [
    { name: 'Aucune', price: 0, desc: '' },
    { name: 'Catapulte géante', price: 2500, desc: 'Un trébuchet de 9 m qui envoie 140 patates d’un coup DANS le bocal, toutes les 7 s. Tout seul.' },
    { name: 'Trébuchet renforcé', price: 9000, desc: '340 patates par tir, toutes les 6 s. La fronde siffle.' },
    { name: 'Méga-trébuchet', price: 32000, desc: '900 patates par tir. Les voisins ont porté plainte.' },
  ] },
  { id: 'robot', icon: '🤖', name: 'Gérobot', machine: true, levels: [
    { name: 'Aucun', price: 0, desc: '' },
    { name: 'Gérobot', price: 6000, desc: 'Un robot de 8 m à mon image (en plus beau). Il part dans les dunes, pellette 260 patates et les verse dans le bac.' },
    { name: 'Gérobot turbo', price: 22000, desc: '620 patates par pelletée, il marche plus vite. Il laisse des cratères.' },
    { name: 'Gérobot Prime', price: 65000, desc: '1 500 patates par pelletée. Il a demandé un salaire.' },
  ] },
  { id: 'blimp', icon: '🎈', name: 'Dirigeable-filet', machine: true, levels: [
    { name: 'Aucun', price: 0, desc: '' },
    { name: 'Dirigeable-filet', price: 14000, desc: 'Un dirigeable-patate racle les dunes avec son filet, puis largue 900 patates dans le bocal depuis le ciel.' },
    { name: 'Dirigeable géant', price: 45000, desc: '2 200 patates par largage. Gérard Airlines, la classe.' },
    { name: 'Zeppelin royal', price: 130000, desc: '5 500 patates par largage. Il y a un piano à bord.' },
  ] },
  // ---- TAPIS ROULANTS & machines de tapis (everything happens on the belts) ----
  { id: 'tapis', icon: '🛤️', name: 'Tapis roulant', belt: true, levels: [
    { name: 'Aucun', price: 0, m: 0, desc: '' },
    { name: '8 m de tapis', price: 120, m: 8, desc: 'Pose-le où tu veux avec la clé 🔧, étire-le en marchant, relie-le au bac. Verse tes patates dessus : il livre tout seul.' },
    { name: '16 m de tapis', price: 300, m: 16, desc: 'Deux fois plus de tapis. Tu peux en poser plusieurs, sur des étages superposés.' },
    { name: '28 m de tapis', price: 700, m: 28, desc: 'Une vraie chaîne de production entière.' },
    { name: '44 m de tapis', price: 1500, m: 44, desc: 'Des tapis qui serpentent dans les dunes.' },
    { name: '64 m de tapis', price: 3000, m: 64, desc: 'Plusieurs chaînes en parallèle.' },
    { name: '90 m de tapis', price: 6000, m: 90, desc: 'Une autoroute à patates.' },
    { name: '130 m de tapis', price: 11000, m: 130, desc: 'Le désert entier devient ton usine à ciel ouvert.' },
  ] },
  { id: 'hopper', icon: '🏗️', name: 'Automatisation', belt: true, levels: [
    { name: 'Aucune', price: 0, n: 0, rate: 0, desc: '' },
    { name: 'Trémie automatique', price: 1500, n: 1, rate: 0.7, desc: 'Se pose SUR un tapis. Une roue à godets creuse le désert toute seule et remplit le tapis : ta chaîne tourne SANS TOI.' },
    { name: 'Trémie rapide', price: 5000, n: 1, rate: 1.4, desc: 'La roue tourne deux fois plus vite : 1,4 patate par seconde.' },
    { name: '2 trémies turbo', price: 14000, n: 2, rate: 2.0, desc: 'Une 2e trémie pour une autre chaîne, et 2 patates/s chacune.' },
    { name: '3 méga-trémies', price: 40000, n: 3, rate: 3.0, desc: 'Trois trémies à 3 patates/s. Une vraie usine automatique.' },
  ] },
  { id: 'washer', icon: '🧽', name: 'Laveuse à brosses', belt: true, levels: [
    { name: 'Aucune', price: 0, desc: '' },
    { name: 'Laveuse à brosses', price: 400, desc: 'Se pose SUR un tapis. Des brosses rotatives et des jets d’eau : chaque patate lavée vaut ×1,3.' },
    { name: '2e laveuse', price: 2600, desc: 'Une deuxième laveuse pour une autre chaîne.' },
  ] },
  { id: 'cutter', icon: '🔪', name: 'Coupe-frites', belt: true, levels: [
    { name: 'Aucun', price: 0, desc: '' },
    { name: 'Coupe-frites', price: 900, desc: 'Une guillotine à grille qui tranche les patates en frites blanches. ⚠️ Les frites CRUES ne peuvent pas tomber dans le bac : il faut les cuire !' },
    { name: '2e coupe-frites', price: 5000, desc: 'Pour une deuxième chaîne de frites.' },
  ] },
  { id: 'oven', icon: '♨️', name: 'Grand four', belt: true, levels: [
    { name: 'Aucun', price: 0, desc: '' },
    { name: 'Grand four', price: 2500, desc: 'Un tunnel de cuisson sur le tapis. Installe-y des FRITEUSES : les frites en ressortent dorées, ×5 !' },
    { name: '2e grand four', price: 15000, desc: 'Un deuxième four.' },
  ] },
  { id: 'fryer', icon: '🧺', name: 'Friteuse', belt: true, levels: [
    { name: 'Aucune', price: 0, desc: '' },
    { name: '1 friteuse', price: 600, desc: 'Se visse DANS un grand four (3 max par four). Chaque friteuse cuit une portion à la fois.' },
    { name: '2 friteuses', price: 1200, desc: 'Deux portions cuisent en même temps.' },
    { name: '3 friteuses', price: 2200, desc: 'Le four tourne à plein régime.' },
    { name: '4 friteuses', price: 3000, desc: 'De quoi commencer un deuxième four.' },
    { name: '5 friteuses', price: 4200, desc: 'L’huile ne refroidit jamais.' },
    { name: '6 friteuses', price: 5500, desc: 'Deux fours complets. Odeur de frites sur tout le désert.' },
  ] },
  { id: 'salt', icon: '🧂', name: 'Salière géante', belt: true, levels: [
    { name: 'Aucune', price: 0, desc: '' },
    { name: 'Salière géante', price: 3500, desc: 'Une salière de 2 m qui se penche et secoue au-dessus du tapis : ×1,5 sur tout ce qui passe.' },
    { name: '2e salière', price: 14000, desc: 'Pour une deuxième chaîne.' },
  ] },
  { id: 'packer', icon: '🍟', name: 'Emballeuse à cornets', belt: true, levels: [
    { name: 'Aucune', price: 0, desc: '' },
    { name: 'Emballeuse à cornets', price: 6000, desc: 'Roule un cornet en papier et y verse les frites CUITES : ×2. À placer après le four.' },
    { name: '2e emballeuse', price: 24000, desc: 'Pour une deuxième chaîne.' },
  ] },
  { id: 'sauce', icon: '🥫', name: 'Canon à sauce', belt: true, levels: [
    { name: 'Aucun', price: 0, desc: '' },
    { name: 'Canon à sauce', price: 9000, desc: 'Deux tourelles, ketchup et mayo, visent et tirent sur chaque portion : ×1,5.' },
    { name: '2e canon', price: 36000, desc: 'Pour une deuxième chaîne.' },
  ] },
  { id: 'contract', icon: '📜', name: 'Contrat', levels: [
    { name: 'Vente au marché', price: 0, mult: 1, desc: 'Prix normal.' },
    { name: 'Contrat friterie', price: 1600, mult: 1.5, desc: 'La friterie du village paie 50 % de plus.' },
    { name: 'Contrat national', price: 6500, mult: 2.5, desc: 'Tes patates partent dans tout le pays. ×2,5.' },
  ] },
];
export const itemById = Object.fromEntries(ITEMS.map(i => [i.id, i]));

export const LINES = {
  greet: ['Ah ! Le récolteur ! Entre, entre.', 'Bonjour bonjour ! Tu viens dépenser tes sous ?', 'Regarde-moi ce bocal… On n’a jamais vu ça dans le canton.', 'Fais attention, la boutique est fragile. Comme moi.'],
  buy: ['Excellent choix. Vraiment. Je dis pas ça à tout le monde.', 'Tu ne le regretteras pas. Probablement.', 'Ah, ça, c’est du matériel sérieux !', 'Vendu ! Fais-en bon usage.', 'Ma femme disait toujours : un bon outil, c’est la moitié du travail.'],
  poor: ['Il te manque des sous, mon grand. Va ramasser !', 'Hé non. Pas de crédit à la boutique.', 'Reviens avec plus de patates dans le bocal.'],
  max: ['Tu as déjà le meilleur, je ne peux rien faire de plus !'],
  overflow: ['IL DÉBORDE ! Le bocal déborde ! C’est magnifique !', 'Les patates tombent partout ! Continue, continue !'],
  milestone: n => `${n.toLocaleString('fr-FR')} patates ! Je vais devoir agrandir le panneau.`,
  gold: ['Une patate DORÉE ?! Ça vaut une fortune, ça !'],
  idle: ['Il fait beau pour ramasser, hein ?', 'Le convoyeur a 40 ans, sois gentil avec lui.', 'Tu sais combien de patates il faut pour remplir ce bocal ? Moi non plus.', 'N’oublie pas : le seau, c’est la vie.'],
};
const pick = a => a[Math.floor(Math.random() * a.length)];
export { pick };

export class Shop {
  constructor(scene, M) {
    this.scene = scene; this.M = M; this.colliders = [];
    CLEAR.push({ x0: SHOP.x - 3.6, x1: SHOP.x + 4.2, z0: SHOP.z - 2.6, z1: SHOP.z + 2.8 });
    this.group = new THREE.Group(); this.group.position.set(SHOP.x, 0, SHOP.z); scene.add(this.group);
    this.displays = {};
    this._stall();
    this.npc = new Gerard(M);
    this.npc.root.position.set(0, 0.0, 0.85); this.npc.root.rotation.y = Math.PI; // faces the field (-z)
    this.group.add(this.npc.root);
    this.talkPoint = new THREE.Vector3(SHOP.x, 1.5, SHOP.z - 1.2);
    this.bubble = new Bubble(scene); this._head = new THREE.Vector3();
  }
  _stall() {
    buildStall(this);
    this.colliders.push({ min: new THREE.Vector3(SHOP.x - 2.6, 0, SHOP.z - 0.6), max: new THREE.Vector3(SHOP.x + 2.6, 2, SHOP.z + 2.4) }, { x: SHOP.x + 3.1, z: SHOP.z - 1.2, r: 0.45 });
    this._displays();
  }
  // Display models of every upgrade on the shelves (bought ones get a "VENDU" tag... no: they glow)
  _displays() {
    const M = this.M, r = rng(4);
    const place = (id, obj, x, y) => { obj.position.set(x, y, 2.0); obj.rotation.y = Math.PI + (r() - 0.5) * 0.3; this.group.add(obj); this.displays[id] = obj; };
    place('bucket', makeBucket(M, 1), -1.5, 0.98);
    const glove = new THREE.Group(); const gm = gloveMaterial(); for (const s of [-1, 1]) { const h = new Hand(s, gm); h.apply(POSES.relaxed); h.group.rotation.set(-Math.PI / 2 + 0.2, 0, s * 0.25); h.group.position.set(s * 0.08, 0.05, 0); h.group.scale.setScalar(1.1); glove.add(h.group); } place('gloves', glove, -0.4, 1.73);
    const rake = new THREE.Group(); const h = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 1.1, 8), M.wood); h.rotation.z = 1.2; h.position.y = 0.2; rake.add(h); const hd = new THREE.Mesh(boxGeo(0.06, 0.05, 0.45, 1), M.paintRed); hd.position.set(0.5, 0.0, 0); rake.add(hd); place('magnet', rake, 1.2, 1.73);
    const boots = new THREE.Group(); for (const s of [-1, 1]) { const b = new THREE.Mesh(new THREE.LatheGeometry([[0, 0], [0.06, 0], [0.065, 0.2], [0.06, 0.28], [0, 0.28]].map(p => new THREE.Vector2(...p)), 14), M.leather); b.position.x = s * 0.08; boots.add(b); const t = new THREE.Mesh(boxGeo(0.1, 0.08, 0.18, 1), M.leather); t.position.set(s * 0.08, 0.04, 0.08); boots.add(t); } place('boots', boots, 1.6, 0.98);
    const motor = new THREE.Group(); const mb = new THREE.Mesh(boxGeo(0.4, 0.3, 0.3, 1), M.paintYellow); mb.position.y = 0.15; motor.add(mb); for (let k = 0; k < 5; k++) { const fin = new THREE.Mesh(boxGeo(0.42, 0.02, 0.32, 1), M.metal); fin.position.y = 0.04 + k * 0.06; motor.add(fin); } place('motor', motor, 0.2, 0.98);
    const sack = new THREE.Mesh(new THREE.LatheGeometry([[0, 0], [0.15, 0.01], [0.18, 0.12], [0.16, 0.3], [0.06, 0.38], [0, 0.4]].map(p => new THREE.Vector2(...p)), 12), new THREE.MeshStandardMaterial({ map: M.canvas.map, color: 0x8fbf5a })); place('fertilizer', sack, -1.6, 2.43);
    const scroll = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.35, 10), new THREE.MeshStandardMaterial({ color: 0xf1e3bd })); scroll.rotation.z = Math.PI / 2; const sc = new THREE.Group(); sc.add(scroll); scroll.position.y = 0.05; place('contract', sc, 0.4, 2.43);
    this.group.traverse(o => { if (o.isMesh) o.castShadow = true; });
  }
  drawChalk(levels) {
    const x = this.chalkCanvas.getContext('2d'), w = 512, h = 640;
    x.fillStyle = '#1d2a22'; x.fillRect(0, 0, w, h);
    x.strokeStyle = '#6b4a2a'; x.lineWidth = 26; x.strokeRect(0, 0, w, h);
    x.fillStyle = 'rgba(255,255,255,0.05)'; for (let k = 0; k < 40; k++) x.fillRect(Math.random() * w, Math.random() * h, 80, 2);
    x.fillStyle = '#f1f1e8'; x.font = '700 46px "Comic Sans MS", "Segoe Print", cursive'; x.textAlign = 'center'; x.fillText('Tarifs du jour', w / 2, 70);
    x.font = '28px "Comic Sans MS", "Segoe Print", cursive'; x.textAlign = 'left';
    let y = 130;
    for (const it of ITEMS) {
      if (it.machine || it.belt) continue;
      const lv = levels[it.id] || 0, next = it.levels[lv + 1];
      x.fillStyle = '#f1f1e8'; x.fillText(`${it.name}`, 34, y);
      x.textAlign = 'right'; x.fillStyle = next ? '#f6d78a' : '#8fd18f'; x.fillText(next ? `${next.price} ₣` : 'MAX', w - 34, y); x.textAlign = 'left';
      y += 64;
    }
    x.strokeStyle = '#f1f1e8'; x.lineWidth = 3; x.beginPath(); x.moveTo(40, y - 30); x.lineTo(w - 40, y - 30); x.stroke();
    x.fillStyle = '#f1f1e8'; x.font = 'italic 26px "Comic Sans MS", cursive'; x.fillText('Pas de crédit. — G.', 40, y + 10);
    this.chalkTex.needsUpdate = true;
  }
  update(dt, playerPos, talkAmp, t, camera) {
    this.npc.update(dt, playerPos, talkAmp);
    if (camera) { this.npc.head.getWorldPosition(this._head); this._head.y += 0.25; this.bubble.update(dt, this._head, camera); }
    this.sign.rotation.x = Math.sin(t * 1.3) * 0.025; this.sign.rotation.z = Math.sin(t * 0.9) * 0.015;
    this.valance.rotation.x = Math.sin(t * 1.7) * 0.04;
    if (this.lantern) { const n = this.night || 0, f = 0.85 + Math.sin(t * 13) * 0.08 + Math.sin(t * 7.3) * 0.07; this.lantern.light.intensity = n * 4 * f; this.lantern.flame.material.emissiveIntensity = n * 3 * f; }
    for (const id in this.displays) this.displays[id].position.y += Math.sin(t * 2 + id.length) * 0.0;
  }
}

// ---------- shared tool models (used by the shop shelves AND the first-person view) ----------
export function makeBucket(M, tier = 1) {
  const g = new THREE.Group();
  const s = [1, 1, 1.25, 1.6, 2.0][tier] || 1;
  const metal = tier === 4 ? M.paintYellow : tier === 3 ? M.paintBlue : M.metal;
  const r0 = 0.11 * s, r1 = 0.15 * s, h = 0.26 * s * (tier === 3 ? 0.6 : 1);
  const pts = [[0, 0.004], [r0, 0], [r0 + 0.006, 0.01], [r1, h], [r1 + 0.008, h + 0.006], [r1 + 0.004, h + 0.014], [r1 - 0.004, h + 0.008], [r0 - 0.005, 0.016], [0, 0.016]];
  const body = new THREE.Mesh(new THREE.LatheGeometry(pts.map(p => new THREE.Vector2(...p)), 28), metal); body.castShadow = true; g.add(body);
  for (const y of [0.3, 0.65]) { const rib = new THREE.Mesh(new THREE.TorusGeometry(r0 + (r1 - r0) * y + 0.003, 0.004, 4, 28).rotateX(Math.PI / 2), metal); rib.position.y = h * y; g.add(rib); }
  if (tier !== 3) {
    const handle = new THREE.Mesh(new THREE.TorusGeometry(r1, 0.006 * s, 6, 24, Math.PI), M.metal); handle.position.y = h; g.add(handle); g.userData.handle = handle;
    const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.014 * s, 0.014 * s, 0.09 * s, 10), M.woodDark); grip.rotation.z = Math.PI / 2; grip.position.y = h + r1; g.add(grip);
  } else {
    for (const sx of [-1, 1]) { const ear = new THREE.Mesh(new THREE.TorusGeometry(0.04 * s, 0.008, 6, 12, Math.PI), M.metal); ear.position.set(sx * (r1 + 0.01), h * 0.85, 0); ear.rotation.y = Math.PI / 2; g.add(ear); }
  }
  g.userData.inner = { r0, r1, h };
  return g;
}
export function makeGlove(M) {
  const g = new THREE.Group(); const mat = new THREE.MeshStandardMaterial({ color: 0xc8a24a, roughness: 0.9 });
  const palm = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.1, 0.03), mat); g.add(palm);
  for (let f = 0; f < 4; f++) { const fi = new THREE.Mesh(new THREE.CapsuleGeometry(0.009, 0.045, 3, 6), mat); fi.position.set(-0.027 + f * 0.018, 0.08, 0); g.add(fi); }
  const th = new THREE.Mesh(new THREE.CapsuleGeometry(0.01, 0.035, 3, 6), mat); th.position.set(0.05, 0.02, 0); th.rotation.z = -0.7; g.add(th);
  const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.055, 0.06, 12), new THREE.MeshStandardMaterial({ color: 0x8a5a2a })); cuff.scale.z = 0.5; cuff.position.y = -0.075; g.add(cuff);
  return g;
}
