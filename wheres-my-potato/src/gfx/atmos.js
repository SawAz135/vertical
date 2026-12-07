import * as THREE from 'three';

// =====================================================================================
// ATMOSPHERE — replaces three.js' flat linear fog for EVERY lit material with a cheap
// aerial-perspective model (a few ALU per pixel, no extra pass):
//   • distance haze that thickens near the ground and thins with altitude (dunes in the
//     distance sink into a warm haze, mountain tops stay readable),
//   • a faint blue "Rayleigh" tint that builds up with distance before the warm haze,
//   • forward scattering: the haze glows toward the sun (gold by day, orange at dusk),
//     cool and dim on the opposite side.
// The shared values are plain objects (not cloned per material), so a single update per
// frame drives every shader. The old fogNear/fogFar stay the base distances.
// =====================================================================================
export const ATMOS = {
  sun: { value: { x: -0.55, y: 0.42, z: -0.72 } },      // direction toward the sun (world)
  sunCol: { value: { x: 1.0, y: 0.78, z: 0.5 } },       // in-scatter colour toward the sun
  sky: { value: { x: 0.55, y: 0.7, z: 0.95 } },         // distant blue tint
  p: { value: { x: 1, y: 0.0, z: 0.0 } },               // x: day, y: dusk, z: extra density (tides, rain)
};

const PARS_V = /* glsl */`
#ifdef USE_FOG
  varying float vFogDepth;
  varying vec3 vFogV;
#endif`;
const VERT = /* glsl */`
#ifdef USE_FOG
  vFogDepth = - mvPosition.z;
  vFogV = mvPosition.xyz;
#endif`;
const PARS_F = /* glsl */`
#ifdef USE_FOG
  uniform vec3 fogColor;
  varying float vFogDepth;
  varying vec3 vFogV;
  #ifdef FOG_EXP2
    uniform float fogDensity;
  #else
    uniform float fogNear;
    uniform float fogFar;
  #endif
  uniform vec3 atmSun; uniform vec3 atmSunCol; uniform vec3 atmSky; uniform vec3 atmP;
#endif`;
const FRAG = /* glsl */`
#ifdef USE_FOG
  {
    float dist = length(vFogV);
    vec3 dir = (vec4(vFogV / max(dist, 1e-4), 0.0) * viewMatrix).xyz;   // view → world direction
    float wy = cameraPosition.y + dir.y * dist;                            // world height of this point
    #ifdef FOG_EXP2
      float base = 1.0 - exp(- fogDensity * fogDensity * dist * dist);
    #else
      float base = smoothstep(fogNear, fogFar, dist);
    #endif
    // height falloff: low ground haze is thick, high slopes come through
    float hk = mix(1.0, 0.45, smoothstep(2.0, 38.0, wy));
    float fogF = clamp(base * hk + atmP.z * (1.0 - exp(-dist * 0.03)), 0.0, 1.0);
    // aerial perspective: distant things turn slightly blue before the warm haze swallows them
    float aer = (1.0 - exp(-dist * 0.0075)) * (1.0 - fogF) * 0.32 * atmP.x;
    float mu = max(dot(dir, atmSun), 0.0);
    vec3 fc = fogColor + atmSunCol * (pow(mu, 6.0) * 0.55 + pow(mu, 40.0) * 0.45) * (atmP.x + atmP.y);
    fc *= mix(0.86, 1.0, mu) ;                                             // the side away from the sun is a bit deeper
    gl_FragColor.rgb = mix(gl_FragColor.rgb, atmSky * (0.5 + 0.5 * atmP.x), aer);
    gl_FragColor.rgb = mix(gl_FragColor.rgb, fc, fogF);
  }
#endif`;

let done = false;
export function installAtmosphere() {
  if (done) return; done = true;
  const C = THREE.ShaderChunk;
  C.fog_pars_vertex = PARS_V; C.fog_vertex = VERT; C.fog_pars_fragment = PARS_F; C.fog_fragment = FRAG;
  // every built-in shader that supports fog gets the shared atmosphere uniforms (by reference)
  for (const k in THREE.ShaderLib) {
    const U = THREE.ShaderLib[k].uniforms;
    if (U && U.fogColor) { U.atmSun = ATMOS.sun; U.atmSunCol = ATMOS.sunCol; U.atmSky = ATMOS.sky; U.atmP = ATMOS.p; }
  }
  // UniformsUtils.clone copies Vector3 but keeps plain objects by reference: share them
  const keep = THREE.UniformsUtils.clone;
  void keep;
}
installAtmosphere();
