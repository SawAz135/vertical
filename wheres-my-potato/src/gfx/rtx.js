import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

// =====================================================================================
// "MODE RTX" — screen-space ambient occlusion + one-bounce indirect light (SSAO + SSGI),
// computed from the scene's depth buffer in a single full-screen pass right after the
// scene render (HDR, before bloom/tone mapping):
//   • occlusion: for each pixel, N taps on a spiral disk (world-space radius projected to
//     the screen) test how much of the hemisphere above the surface is blocked by nearby
//     geometry (Scalable-AO style falloff, no halos at depth discontinuities);
//   • bounce: the same taps read the lit colour of the occluders and add a little of it
//     back (warm potato light bleeding into the gaps between potatoes);
//   • a 4×4 interleaved rotation pattern spreads the sample noise into a fine grain.
// Taps per quality level: cheap on low, dense on ultra. The sky (depth = 1) is untouched.
// =====================================================================================
const RtxShader = {
  uniforms: {
    tDiffuse: { value: null }, tDepth: { value: null },
    uProj: { value: new THREE.Matrix4() }, uInvProj: { value: new THREE.Matrix4() },
    uRes: { value: new THREE.Vector2(1, 1) }, uRadius: { value: 0.32 }, uAO: { value: 1.0 }, uGI: { value: 0.35 }, uFade: { value: 70 },
  },
  vertexShader: /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
  fragmentShader: /* glsl */`
    #ifndef TAPS
    #define TAPS 8
    #endif
    uniform sampler2D tDiffuse, tDepth; uniform mat4 uProj, uInvProj; uniform vec2 uRes;
    uniform float uRadius, uAO, uGI, uFade; varying vec2 vUv;
    vec3 viewPos(vec2 uv, float d){ vec4 p = uInvProj * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0); return p.xyz / p.w; }
    void main(){
      vec4 base = texture2D(tDiffuse, vUv);
      float d = texture2D(tDepth, vUv).r;
      if (d >= 0.99999) { gl_FragColor = base; return; }
      vec3 P = viewPos(vUv, d);
      float dist = -P.z; float fade = 1.0 - smoothstep(uFade * 0.55, uFade, dist);
      if (fade <= 0.0) { gl_FragColor = base; return; }
      // normal from the depth of the closest neighbours (sharp on potato edges)
      vec2 px = 1.0 / uRes;
      vec3 Pr = viewPos(vUv + vec2(px.x, 0.0), texture2D(tDepth, vUv + vec2(px.x, 0.0)).r), Pl = viewPos(vUv - vec2(px.x, 0.0), texture2D(tDepth, vUv - vec2(px.x, 0.0)).r);
      vec3 Pu = viewPos(vUv + vec2(0.0, px.y), texture2D(tDepth, vUv + vec2(0.0, px.y)).r), Pd = viewPos(vUv - vec2(0.0, px.y), texture2D(tDepth, vUv - vec2(0.0, px.y)).r);
      vec3 dx = abs(Pr.z - P.z) < abs(P.z - Pl.z) ? Pr - P : P - Pl;
      vec3 dy = abs(Pu.z - P.z) < abs(P.z - Pd.z) ? Pu - P : P - Pd;
      vec3 N = normalize(cross(dx, dy));
      // world radius → pixels (grows a little with distance so far dunes still get shape)
      float R = uRadius * (1.0 + dist * 0.035);
      float rPx = R * uProj[1][1] / dist * 0.5 * uRes.y;
      rPx = clamp(rPx, 2.0, 90.0);
      vec2 ip = floor(mod(gl_FragCoord.xy, 4.0));
      float rot = (ip.x * 4.0 + ip.y) * 0.3926991 + fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 0.8;
      float occ = 0.0; vec3 gi = vec3(0.0); float giw = 0.0;
      for (int i = 0; i < TAPS; i++) {
        float t = (float(i) + 0.5) / float(TAPS);
        float a = t * 15.0 + rot; float r = rPx * t;                         // spiral disk
        vec2 suv = vUv + vec2(cos(a), sin(a)) * r * px;
        if (suv.x < 0.0 || suv.y < 0.0 || suv.x > 1.0 || suv.y > 1.0) continue;
        vec3 Q = viewPos(suv, texture2D(tDepth, suv).r);
        vec3 v = Q - P; float vv = dot(v, v), vn = dot(v, N);
        float f = max(1.0 - vv / (R * R), 0.0);                              // range falloff
        float cosA = vn / sqrt(vv + 1e-6);                                  // horizon angle of the occluder
        occ += max(cosA - 0.18, 0.0) * f;
        // one bounce: light from the surfaces facing us within the radius
        float w = f * max(vn, 0.0) / sqrt(vv + 1e-4);
        gi += texture2D(tDiffuse, suv).rgb * w; giw += w;
      }
      float ao = clamp(1.0 - occ * 1.5 / float(TAPS), 0.0, 1.0);
      ao = mix(1.0, ao, uAO * fade);
      vec3 bounce = giw > 0.0 ? gi / giw : vec3(0.0);
      vec3 col = base.rgb * ao + bounce * base.rgb * uGI * fade * (1.0 - ao * 0.6) * 0.9;
      gl_FragColor = vec4(col, base.a);
    }`,
};

export class RtxPass extends Pass {
  constructor(camera) {
    super();
    this.camera = camera; this.taps = 8;
    this.material = new THREE.ShaderMaterial({ ...RtxShader, uniforms: THREE.UniformsUtils.clone(RtxShader.uniforms), depthTest: false, depthWrite: false, defines: { TAPS: 8 } });
    this.quad = new FullScreenQuad(this.material);
  }
  setTaps(n) { if (n !== this.taps) { this.taps = n; this.material.defines.TAPS = n; this.material.needsUpdate = true; } }
  setSize(w, h) { this.material.uniforms.uRes.value.set(w, h); }
  render(renderer, writeBuffer, readBuffer) {
    const U = this.material.uniforms;
    U.tDiffuse.value = readBuffer.texture; U.tDepth.value = readBuffer.depthTexture;
    U.uProj.value.copy(this.camera.projectionMatrix); U.uInvProj.value.copy(this.camera.projectionMatrixInverse);
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }
  dispose() { this.material.dispose(); this.quad.dispose(); }
}
