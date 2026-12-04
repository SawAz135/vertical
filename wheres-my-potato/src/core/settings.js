import { storage, Emitter, isTouch } from './util.js';

// Quality presets (applied in main.js / field.js). Field potato count scales with quality.
export const QUALITY = {
  low:    { carpet: 104, carpet2: 1, pixelRatio: 1.0, shadows: false, shadowMap: 1024, bloom: false, potatoRadius: 22, nearLod: 4,  field: 30000, grass: 1500, jarMax: 6500, antialias: false, shadowEvery: 0, bloomScale: 0.5, shadowSoft: false, aniso: 4, sharp: 0.55 },
  medium: { carpet: 136, carpet2: 2, pixelRatio: 1.5, shadows: true,  shadowMap: 1024, bloom: true,  potatoRadius: 32, nearLod: 6,  field: 50000, grass: 3500, jarMax: 8000, antialias: true, shadowEvery: 2, bloomScale: 0.5, shadowSoft: false, aniso: 8, sharp: 0.5 },
  high:   { carpet: 210, carpet2: 4, pixelRatio: 1.5, shadows: true,  shadowMap: 2048, bloom: true,  potatoRadius: 45, nearLod: 9,  field: 80000, grass: 7000, jarMax: 9000, antialias: true, shadowEvery: 1, bloomScale: 0.75, shadowSoft: true, aniso: 16, sharp: 0.45 },
  ultra:  { carpet: 270, carpet2: 6, pixelRatio: 2.0, shadows: true,  shadowMap: 4096, bloom: true,  potatoRadius: 70, nearLod: 14, field: 120000, grass: 12000, jarMax: 11000, antialias: true, shadowEvery: 1, bloomScale: 1, shadowSoft: true, aniso: 16, sharp: 0.4 },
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
  adaptiveResolution: true,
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
    if ((this.v.gfx || 0) < 2) { this.v.gfx = 2; this.v.quality = DEFAULTS.quality; this.v.adaptiveResolution = true; storage.set('wmp.settings', this.v); }
  }
  get q() { return QUALITY[this.v.quality]; }
  set(k, val) {
    if (this.v[k] === val) return;
    this.v[k] = val; storage.set('wmp.settings', this.v);
    this.emit('change', k, val); this.emit('change:' + k, val);
  }
}
export const settings = new Settings();
