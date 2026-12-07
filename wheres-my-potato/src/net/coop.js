import * as THREE from 'three';
import { net, makeCode } from './net.js';
import { Farmer } from '../actors/farmer.js';
import { ST } from '../world/dynpotatoes.js';
import { BIN } from '../world/machine.js';
import { rng } from '../core/util.js';
import { audio } from '../audio/audio.js';

// =====================================================================================
// CO-OP GLUE between the Net layer and the game.
// Batched events: picks (field ids), dumps (visual potatoes flying to the bin), pays
// (shared wallet + jar), shots, purchases, grand sale. Host snapshots every 3 s.
// Guests never write their own save; leaving a session reloads your own save.
// =====================================================================================
export const COLORS = ['#e8572a', '#2a9de8', '#6ac23a', '#c23aa8', '#e8c22a', '#2ae8c2'];

export class Coop {
  constructor(game) {
    this.g = game; this.remotes = new Map(); this.sendT = 0; this.syncT = 0; this.flushT = 0;
    this.picks = []; this.dumps = []; this.payN = 0; this.payV = 0; this.payGold = 0; this.applying = false;
    net.on('msg', (t, d, from) => this._msg(t, d, from));
    net.on('joined', m => { if (this.g.state !== 'menu') this.g.ui.toast(`👋 ${m.name} a rejoint la récolte`); audio.ui('open'); if (net.isHost) this._snapshot(true); });
    net.on('left', id => { const r = this.remotes.get(id); if (r) { this.g.ui.toast(`🚪 ${r.name} est parti`); r.f.dispose(); this.remotes.delete(id); } });
    net.on('host', () => this.g.ui.toast('👑 Tu es maintenant l’hôte de la session'));
    net.on('full', () => this.g.ui.toast('Session pleine (4 joueurs max).', 'warn'));
    net.on('members', list => this.g.ui.players?.(list, net));
  }
  get active() { return net.active; }
  get guest() { return net.active && !net.isHost; }

  // ---------------- session control ----------------
  async loadSupabase() {
    if (window.supabase) return true;
    await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'vendor/supabase.js'; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
    return !!window.supabase;
  }
  async host({ name, color, kind, visibility }) {
    if (kind === 'online') await this.loadSupabase();
    const code = makeCode();
    const ok = await net.join(code, { name, color, kind, visibility, create: true });
    return ok ? code : null;
  }
  async join(code, { name, color, kind }) {
    if (kind === 'online') await this.loadSupabase();
    const ok = await net.join(code.toUpperCase(), { name, color, kind, visibility: 'private' });
    if (ok) { this.waitingSnap = true; setTimeout(() => net.send('hello', {}), 400); }
    return ok;
  }
  async leave() { clearInterval(this.bgT); this.bgT = null; const wasGuest = this.guest; await net.leave(); for (const r of this.remotes.values()) r.f.dispose(); this.remotes.clear(); if (wasGuest) location.href = location.pathname; }
  inviteLink() { return `${location.origin}${location.pathname}?room=${net.room}&net=${net.kind}`; }

  // ---------------- outgoing hooks (called by the game) ----------------
  onTake(j) { if (net.active && !this.applying) this.picks.push(j); }
  onDump(i, onto) { if (!net.active) return; const d = this.g.dyn.db; this.dumps.push(d.variety[i], Math.round(d.size[i] * 100)); if (onto) (this.beltDumps ||= []).push(this.dumps.length - 2, +onto.x.toFixed(2), +onto.y.toFixed(2), +onto.z.toFixed(2)); }
  // conveyor layout changed here → everyone rebuilds the same belts and machines
  onBeltLayout(data) { if (net.active && !this.applying) net.send('blay', data); }
  // the host's hopper fed an item onto belt b → guests add the same item (guests' hoppers don't spawn)
  onBeltItem(b, it) { if (net.active && net.isHost) (this.bitems ||= []).push(b, +it.s.toFixed(2), it.vi); }
  // a story cinematic starts on the host → everybody watches it together
  onCine(k) { if (net.active && net.isHost) net.send('cine', { k, ch: this.g.stats.story || 0 }); }
  onTide(dur) { if (net.active && net.isHost && !this.applying) net.send('tide', { dur }); }
  onShot(p, v, variety) { if (net.active) net.send('shot', { p: p.toArray().map(x => +x.toFixed(2)), v: v.toArray().map(x => +x.toFixed(2)), k: variety }); }
  onPay(value, gold) { if (!net.active) return; this.payN++; this.payV += value; if (gold) this.payGold++; }
  onBuy(id, lv, price) { if (net.active) net.send('buy', { id, lv, price }); }
  onSale(bonus) { if (net.active) net.send('sale', { bonus }); }

  // ---------------- incoming ----------------
  _msg(t, d, from) {
    const g = this.g;
    if (t === 'st') { this._remoteState(from, d); return; }
    if (t === 'pick') { this.applying = true; for (const j of d.ids) if (j < g.field.db.n && g.field.db.state[j] === 0) g.field.take(j); this.applying = false; return; }
    if (t === 'dump') { this._remoteDump(from, d); return; }
    if (t === 'shot') { const i = g.dyn.spawnRandom(rng((Math.random() * 1e9) | 0), d.p[0], d.p[1], d.p[2]); if (i >= 0) { g.dyn.db.variety[i] = d.k; g.dyn.remote[i] = 1; g.dyn.setFree(i, d.v[0], d.v[1], d.v[2]); audio.cannon({ x: d.p[0], y: d.p[1], z: d.p[2] }); } return; }
    if (t === 'pay') { g.money += d.v; g.stats.jar += d.n; g.stats.earned += d.v; g.ui.gain(d.v); if (d.gold) g.ui.toast('✨ Un coéquipier a trouvé une patate dorée !', 'gold'); g._milestones?.(); return; }
    if (t === 'buy') {
      if ((g.levels[d.id] || 0) < d.lv) {
        g.levels[d.id] = d.lv; g.money -= d.price; g._applyUpgrades(); g.shop.drawChalk(g.levels); if (g.ui.shopOpen) g.ui.renderShop(); g.ui.toast(`🛒 ${this.remotes.get(from)?.name || 'Un coéquipier'} a acheté une amélioration`);
        // a new giant machine arrives for EVERYONE with its cinematic
        if (d.lv === 1 && g.shopItem?.(d.id)?.machine) this._together(() => g.story.machineIntro(d.id));
        if (g.belts) g.belts._hudDirty = true;
      }
      return;
    }
    // team potato counter: every potato picked by anyone counts once for everybody
    if (t === 'pk') { g.stats.picked = (g.stats.picked || 0) + d.n; this.pkBase = (this.pkBase ?? 0) + d.n; return; }
    if (t === 'blay') { this.applying = true; g.belts?.applyRemote(d.d, d.r); this.applying = false; return; }
    if (t === 'bit') { this._beltItems(d); return; }
    if (t === 'bsync') { if (!net.isHost && from === net.hostId) g.belts?.syncItems(d); return; }
    if (t === 'cine') { this._cine(d); return; }
    if (t === 'tide') { this.applying = true; if (!g.story.tide) g.story.startTide(d.dur); this.applying = false; return; }
    if (t === 'sale') { if (g.state === 'play') g.grandSale(true, d.bonus); return; }
    if (t === 'hello') { if (net.isHost) this._snapshot(true); return; }
    if (t === 'snap') { if (!net.isHost && from === net.hostId) this._applySnap(d); return; }
  }
  _remoteState(id, s) {
    let r = this.remotes.get(id);
    if (!r) { const m = net.members.find(x => x.id === id); r = { name: s.n || m?.name || 'Joueur', f: new Farmer(this.g.scene, this.g.M, s.n || m?.name || 'Joueur', s.col || m?.color || '#e8572a') }; this.remotes.set(id, r); }
    r.f.setState(s);
  }
  _remoteDump(id, d) {
    const g = this.g, r = this.remotes.get(id); const from = r ? r.f.pos.clone().add(new THREE.Vector3(0, 1.1, 0)) : new THREE.Vector3(BIN.x, 2, BIN.z - 2);
    const onto = new Map(); for (let k = 0; k < (d.b || []).length; k += 4) onto.set(d.b[k], new THREE.Vector3(d.b[k + 1], d.b[k + 2], d.b[k + 3]));
    for (let k = 0; k < d.v.length; k += 2) {
      const i = g.dyn.spawnRandom(rng((Math.random() * 1e9) | 0), from.x, from.y, from.z); if (i < 0) break;
      g.dyn.db.variety[i] = d.v[k]; g.dyn.db.size[i] = d.v[k + 1] / 100; g.dyn.remote[i] = 1;
      const tg = new THREE.Vector3(); if (onto.has(k)) tg.copy(onto.get(k)).add(new THREE.Vector3((Math.random() - 0.5) * 0.25, Math.random() * 0.15, (Math.random() - 0.5) * 0.25)); else g.machine.binTarget(Math.random, tg);
      setTimeout(() => g.dyn.fly(i, tg, 0.45 + Math.random() * 0.15, 0.7, id2 => g.dyn.setFree(id2, 0, -2.5, 0)), k * 18);
    }
  }
  _beltItems(d) {
    const B = this.g.belts; if (!B) return; const live = B.belts.filter(b => !b.dying);
    for (let k = 0; k < d.length; k += 3) { const bt = live[d[k]]; if (!bt) continue; const it = B.makeItem(d[k + 2]); it.s = Math.min(bt.len - 0.05, d[k + 1]); it.hop = 0.9; bt.insert(it); }
  }
  // a shared cinematic starts as soon as this player can watch it: after the current one,
  // and even from the pause menu (the menu closes, the whole team watches together)
  _together(fn, tries = 0) {
    const g = this.g;
    if (tries > 60) return;
    const busy = g.story.cine.active || (g.state !== 'play' && g.state !== 'pause');
    if (busy) { setTimeout(() => this._together(fn, tries + 1), 500); return; }
    if (g.state === 'pause') g.resume();
    g.ui.closeShop?.();
    try { fn(); } catch (e) { console.error(e); }
  }
  _cine(d) {
    const g = this.g, S = g.story; if (net.isHost) return;
    this._together(() => {
      if (d.k === 'finale') { if (S.ch < 6) { S.ch = 5; S.cool = 30; S.finale(); } return; }
      const n = +d.k.slice(2); if (!(n >= 1 && n <= 4) || S.ch >= n) return;
      S.ch = n - 1; S.apply(); S.cool = 25; S[d.k]();
    });
  }
  _snapshot(full) {
    const g = this.g, db = g.field.db;
    // taken field potatoes as a compact bitset (base64): 1 bit per potato instead of a long id list
    const bits = new Uint8Array((db.n + 7) >> 3); for (let i = 0; i < db.n; i++) if (db.state[i] !== 0) bits[i >> 3] |= 1 << (i & 7);
    let bin = ''; for (let k = 0; k < bits.length; k += 8192) bin += String.fromCharCode.apply(null, bits.subarray(k, k + 8192));
    const taken = btoa(bin);
    const snap = { money: Math.round(g.money * 10) / 10, levels: g.levels, jar: g.stats.jar, prestige: g.stats.prestige || 0, hour: +g.stats.hour.toFixed(2), over: g.overflowed, taken,
      story: g.stats.story || 0, picked: g.stats.picked || 0 };
    if (g.belts) { g.belts.serialize(); snap.bl = g.stats.belts || []; snap.blr = g.belts.layRev || 0; }
    if (full) { const gens = []; for (let i = 0; i < db.n; i++) if (g.field.gen[i]) gens.push(i, g.field.gen[i]); snap.gens = gens; const deps = []; for (let i = 0; i < db.n; i++) if (g.field.depth[i]) deps.push(i, g.field.depth[i]); snap.deps = deps; snap.full = 1; }
    net.send('snap', snap);
  }
  _applySnap(s) {
    const g = this.g, F = g.field, db = F.db;
    g.money = s.money; g.levels = s.levels || {}; g.stats.prestige = s.prestige; g.overflowed = s.over;
    // the host's counter is the reference; on the first snapshot a guest adopts it exactly
    if (this.waitingSnap && s.full) { const d0 = s.picked - (g.stats.picked || 0); g.stats.picked = s.picked; this.pkBase = (this.pkBase ?? 0) + d0; }
    else if (s.picked > (g.stats.picked || 0)) { this.pkBase = (this.pkBase ?? 0) + (s.picked - g.stats.picked); g.stats.picked = s.picked; }
    // conveyors: same belts and machines as the host
    if (s.bl && g.belts) { this.applying = true; g.belts.applyRemote(s.bl, s.blr || 0); this.applying = false; }
    // story: a guest who joins (or missed a beat) jumps silently to the host's chapter
    if (s.story != null && s.story > (g.stats.story || 0) && !g.story.cine.active) { g.stats.story = s.story; g.story.apply(); }
    if (Math.abs(g.stats.hour - s.hour) > 0.3) g.stats.hour = s.hour;
    g._applyUpgrades(); g.shop.drawChalk(g.levels);
    if (s.full) {
      for (let k = 0; k < (s.gens || []).length; k += 2) if (s.gens[k] < db.n) F.gen[s.gens[k]] = s.gens[k + 1];
      for (let k = 0; k < (s.deps || []).length; k += 2) if (s.deps[k] < db.n) F.depth[s.deps[k]] = s.deps[k + 1];
      if (this.waitingSnap) { // first snapshot: rebuild the jar to the shared count
        this.waitingSnap = false; g.stats.jar = s.jar;
        for (const i of [...g.dyn.settled]) if (g.dyn.inJar[i]) g.dyn.free(i);
        g.machine.setFill(s.jar);
        g.ui.toast('🤝 Synchronisé avec l’hôte'); g.say('Bienvenue dans l’équipe ! Plus on est de fous, plus on ramasse.', 'wave', true);
      }
    }
    if (s.jar > g.stats.jar) g.stats.jar = s.jar;
    // field reconciliation
    let list = s.taken;
    if (typeof list === 'string') { const bin = atob(list); list = []; for (let k = 0; k < bin.length; k++) { const v = bin.charCodeAt(k); if (v) for (let b = 0; b < 8; b++) if (v & (1 << b)) list.push(k * 8 + b); } }
    const hostTaken = new Set(list);
    this.applying = true;
    for (const j of list) if (j < db.n && db.state[j] === 0) F.take(j);
    for (const r of F.regrow) if (!hostTaken.has(r.i)) r.at = Math.min(r.at, F.time);
    this.applying = false;
    if (g.ui.shopOpen) g.ui.renderShop();
  }

  // ---------------- per frame ----------------
  // Network timers run on the REAL clock and keep running (setInterval) when the tab is in the
  // background or the frame rate collapses: a host who switches app keeps the session alive.
  update(dt) {
    if (!net.active) return;
    for (const [id, r] of this.remotes) { if (performance.now() - r.f.last > 8000) { r.f.dispose(); this.remotes.delete(id); continue; } r.f.update(dt); }
    this._netTick();
    if (!this.bgT) this.bgT = setInterval(() => { if (net.active && performance.now() - this.lastTick > 300) this._netTick(); }, 250);
  }
  _netTick() {
    const now = performance.now(), dt = Math.min(1, (now - (this.lastTick || now)) / 1000); this.lastTick = now;
    if (!net.active) return;
    const g = this.g, p = g.player;
    this.sendT -= dt;
    if (this.sendT <= 0 && g.state !== 'menu') {
      this.sendT = 1 / 10;
      net.send('st', { n: net.name, col: net.color, p: [+p.pos.x.toFixed(2), +p.pos.y.toFixed(2), +p.pos.z.toFixed(2)], y: +p.yaw.toFixed(3), pi: +p.pitch.toFixed(2), v: +Math.hypot(p.vel.x, p.vel.z).toFixed(1), t: p.tool, c: p.carried() });
    }
    this.flushT -= dt;
    if (this.flushT <= 0) {
      this.flushT = 0.15;
      // my own new potatoes since the last packet (picks, digging, vacuum, black hole, host machines)
      const pk = g.stats.picked || 0; if (this.pkBase == null || this.pkBase > pk) this.pkBase = pk;
      if (pk > this.pkBase) { net.send('pk', { n: pk - this.pkBase }); this.pkBase = pk; }
      if (this.picks.length) { net.send('pick', { ids: this.picks }); this.picks = []; }
      if (this.dumps.length) { net.send('dump', this.beltDumps?.length ? { v: this.dumps, b: this.beltDumps } : { v: this.dumps }); this.dumps = []; this.beltDumps = []; }
      if (this.bitems?.length) { net.send('bit', this.bitems); this.bitems = []; }
      if (this.payN) { net.send('pay', { n: this.payN, v: Math.round(this.payV * 10) / 10, gold: this.payGold }); this.payN = 0; this.payV = 0; this.payGold = 0; }
    }
    if (net.isHost) {
      this.syncT -= dt; if (this.syncT <= 0) { this.syncT = 2; this._snapshot(false); }
      // conveyor contents: guests simulate the same belts, the host corrects any drift every 1.5 s
      this.bsT = (this.bsT || 0) - dt; if (this.bsT <= 0 && g.belts?.belts.length && this.remotes.size) { this.bsT = 1.5; net.send('bsync', g.belts.itemsState()); }
    }
  }
}
export { net };
