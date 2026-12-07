import { storage, Emitter, isTouch } from './util.js';

// Quality presets (applied in main.js / field.js). Field potato count scales with quality.
export const QUALITY = {
  low:    { carpet: 150, carpet2: 2, pixelRatio: 1.0, shadows: true, shadowMap: 2048, bloom: true, potatoRadius: 30, nearLod: 6,  field: 40000, grass: 2500, jarMax: 7000, antialias: true, msaa: 2, shadowEvery: 2, bloomScale: 0.45, shadowSoft: false, aniso: 8, sharp: 0.5, rtx: 6 },
  medium: { carpet: 175, carpet2: 3, pixelRatio: 1.5, shadows: true,  shadowMap: 2048, bloom: true,  potatoRadius: 32, nearLod: 6,  field: 50000, grass: 3500, jarMax: 8000, antialias: true, shadowEvery: 2, bloomScale: 0.5, shadowSoft: false, aniso: 8, sharp: 0.5, rtx: 8 },
  high:   { carpet: 210, carpet2: 4, pixelRatio: 1.5, shadows: true,  shadowMap: 2048, bloom: true,  potatoRadius: 45, nearLod: 9,  field: 80000, grass: 7000, jarMax: 9000, antialias: true, shadowEvery: 1, bloomScale: 0.75, shadowSoft: true, aniso: 16, sharp: 0.45, rtx: 10 },
  ultra:  { carpet: 270, carpet2: 6, pixelRatio: 2.0, shadows: true,  shadowMap: 4096, bloom: true,  potatoRadius: 70, nearLod: 14, field: 120000, grass: 12000, jarMax: 11000, antialias: true, shadowEvery: 1, bloomScale: 1, shadowSoft: true, aniso: 16, sharp: 0.4, rtx: 14 },
};

// graphics start at the MAXIMUM the device can plausibly hold: computers in ULTRA, phones and
// tablets in HIGH, only really weak machines lower. The game then settles by itself on the highest
// level that keeps 60 fps (it steps down when slow and tries again higher when it has headroom).
function autoQuality() {
  const cores = navigator.hardwareConcurrency || 4, mem = navigator.deviceMemory || 8;
  const weak = (cores <= 2 || mem <= 2) || /CrOS/.test(navigator.userAgent);
  if (isTouch()) return weak ? 'medium' : 'high';
  return weak ? 'medium' : cores >= 6 ? 'ultra' : 'high';
}
const DEFAULTS = {
  quality: autoQuality(),
  adaptiveResolution: true, rtx: true,
  fov: 76, mouseSens: 1.0, padSens: 1.0, touchSens: 1.0, invertY: false,
  headBob: 0.7, cameraShake: 0.7, cameraSmoothing: 0.1, sprintToggle: false,
  volMaster: 0.9, volMusic: 0.45, volSfx: 0.9, volVoice: 1.0, volAmbience: 0.8,
  showFps: false,
};

class Settings extends Emitter {
  constructor() {
    super();
    this.v = Object.assign({}, DEFAULTS, storage.get('wmp.settings', {}));
    if (!QUALITY[this.v.quality]) this.v.quality = DEFAULTS.quality;
    // v2 graphics: older saves had the cautious automatic level stored; move everyone to the new maximum once
    if ((this.v.gfx || 0) < 4) { this.v.gfx = 4; this.v.quality = DEFAULTS.quality; this.v.adaptiveResolution = true; storage.set('wmp.settings', this.v); }
  }
  get q() { return QUALITY[this.v.quality]; }
  set(k, val) {
    if (this.v[k] === val) return;
    this.v[k] = val; storage.set('wmp.settings', this.v);
    this.emit('change', k, val); this.emit('change:' + k, val);
  }
}
export const settings = new Settings();
