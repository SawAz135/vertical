import { storage } from '../core/util.js';
import { SUPABASE_URL, SUPABASE_KEY } from './net.js';

// =====================================================================================
// SAUVEGARDE EN LIGNE PAR CODE — the player picks a code (e.g. 1234); the whole save is
// stored online under it (Supabase, see supabase/cloud_saves.sql), so typing the same code
// on any phone or computer brings the game back. The code is remembered on this device and
// the save is pushed again a few seconds after every local save.
// =====================================================================================
const KEY = 'wmp.cloud';
export const CODE_RE = /^[a-z0-9]{4,16}$/;
export const normCode = c => String(c || '').trim().toLowerCase();

class Cloud {
  constructor() { this.code = storage.get(KEY, null); this.rev = storage.get(KEY + '.rev', 0); this.sb = null; this.dirty = null; this.t = null; this.asked = false; this.off = false; }
  get linked() { return !!this.code; }
  async _client() {
    if (this.sb) return this.sb;
    if (!window.supabase) await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'vendor/supabase.js'; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
    this.sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: false } });
    return this.sb;
  }
  async _rpc(fn, args) {
    const sb = await this._client();
    const { data, error } = await sb.rpc(fn, args);
    if (error) { const e = new Error(error.message); e.missing = error.code === 'PGRST202' || /function|schema cache/i.test(error.message); throw e; }
    return data;
  }
  link(code, rev = 0) { this.code = normCode(code); storage.set(KEY, this.code); this.setRev(rev); this.off = false; }
  unlink() { this.code = null; storage.del(KEY); this.setRev(0); }
  setRev(r) { this.rev = r || 0; storage.set(KEY + '.rev', this.rev); }
  load(code) { return this._rpc('wmp_load', { p_code: normCode(code) }); }
  create(code, data) { data.rev = 1; return this._rpc('wmp_create', { p_code: normCode(code), p_data: data }); }
  // throttled upload of the latest local save
  push(data, now = false) {
    if (!this.code || this.off) return;
    this.dirty = data; clearTimeout(this.t);
    this.t = setTimeout(() => this.flush(), now ? 0 : 6000);
  }
  async flush() {
    const d = this.dirty; if (!d || !this.code) return; this.dirty = null;
    const rev = this.rev + 1; d.rev = rev;
    try {
      const ok = await this._rpc('wmp_put', { p_code: this.code, p_data: d });
      if (ok === false) { this.off = true; this.onError?.('stale'); } // a newer version exists online: stop, pull it at next launch
      else { this.setRev(rev); this.lastOk = Date.now(); }
    }
    catch (e) { this.dirty = this.dirty || d; if (e.missing) { this.off = true; this.onError?.('missing'); } }
  }
}
export const cloud = new Cloud();
