/* Motor de imagem. Um quadro:
     1 profundidade dos blocos, mar e destroços        5 composição: neblina, halos de luz, volumes
     2 luz por ray tracing (rt.js), meia resolução     6 transparentes (faíscas, clarões, chuva)
     3 fumaça e o reflexo dela na água                 7 reconstrução temporal até a resolução final
     4 objetos opacos, lendo a luz do passo 2          8 bloom, raios, lente, tom e nitidez
   A cena é desenhada menor e com um desvio de subpixel por quadro; o passo 7 junta os quadros
   e devolve uma imagem na resolução escolhida (até 4K). O tempo medido na placa de vídeo
   decide quanto menor, para segurar os quadros por segundo pedidos. */
(function () {
  'use strict';
  const B = (window.BFX = window.BFX || {});
  if (!window.THREE) return;
  const THREE = window.THREE;
  const HF = THREE.HalfFloatType;

  const COMPOSE = () => B.SCENE_GLSL + /* glsl */ `
    uniform sampler2D tScene;
    uniform sampler2D tVol;
    uniform sampler2D uDepth;
    uniform mat4 uProjInv;
    uniform mat4 uCamWorld;
    uniform vec2 uLow;
    uniform vec2 uNF;
    uniform float uHasVol;
    uniform float uHalo;
    varying vec2 vUv;
    float lin(float z) { return uNF.x * uNF.y / (uNF.y - z * (uNF.y - uNF.x)); }
    void main() {
      ivec2 c = ivec2(gl_FragCoord.xy);
      float z = texelFetch(uDepth, c, 0).x;
      gl_FragDepth = z;
      vec3 col = texelFetch(tScene, c, 0).rgb;
      if (any(isnan(col)) || any(isinf(col))) col = vec3(0.0);
      vec4 v = uProjInv * vec4(vUv * 2.0 - 1.0, z * 2.0 - 1.0, 1.0);
      v.xyz /= v.w;
      vec3 cam = uCamWorld[3].xyz;
      float dist = z >= 1.0 ? 1500.0 : length(v.xyz);
      vec4 fv = uProjInv * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
      vec3 rd = normalize(mat3(uCamWorld) * (fv.xyz / fv.w));
      if (uSpace < 0.5) {
        // neblina que se acumula perto do chão (integral exata ao longo do raio)
        float hf = 0.16;
        float y0 = max(cam.y, 0.0);
        float ry = abs(rd.y) < 1e-4 ? 1e-4 : rd.y;
        float od = (0.0006 + 0.022 * uFogD * uFogD) * exp(-y0 * hf) * (1.0 - exp(-dist * ry * hf)) / (ry * hf);
        od += (0.00007 + 0.0016 * uFogD) * min(dist, 700.0);
        float f = 1.0 - exp(-max(od, 0.0));
        if (z >= 1.0) f *= 0.35 + 0.65 * uFogD;
        vec3 hz = normalize(vec3(rd.x, 0.02, rd.z));
        float mu = max(dot(rd, uKeyDir), 0.0);
        vec3 fc = skyLod(hz, 5.0) * 0.8 + uAmbient * 0.30 * uDim + uKeyCol * uDim * (0.02 + 0.16 * pow(mu, 10.0)) * (1.0 - 0.6 * uCover);
        col = mix(col, fc, f);
      }
      // halo: ar iluminado em volta das explosões (integral de 1/(d²+e²) no raio)
      vec3 air = vec3(0.0);
      for (int i = 0; i < NL; i++) {
        float m = max(uLightCol[i].x, max(uLightCol[i].y, uLightCol[i].z));
        if (m < 0.05) continue;
        vec3 q = uLightPos[i] - cam;
        float b = dot(q, rd);
        float e = uLightRange[i] * 0.55;
        float h = sqrt(max(dot(q, q) - b * b, 0.0) + e * e);
        float I = (atan((min(dist, 400.0) - b) / h) + atan(b / h)) / h;
        air += uLightCol[i] * I * uHalo * (0.0035 + 0.05 * uFogD) * uLightRange[i] * 0.12;
      }
      col += air / (1.0 + max(air.r, max(air.g, air.b)) * (3.2 - 2.0 * uFogD));
      if (uHasVol > 0.5) {
        // amplia a fumaça respeitando as bordas dos blocos
        float d = lin(z);
        vec2 p = vUv * uLow - 0.5;
        vec2 b = floor(p);
        vec2 f = p - b;
        vec4 s = vec4(0.0);
        float ws = 0.0;
        for (int j = -1; j <= 2; j++) for (int i = -1; i <= 2; i++) {
          vec2 o = vec2(float(i), float(j));
          vec2 dd = (o - f);
          float r2 = dot(dd, dd);
          if (r2 > 3.4) continue;
          float w = exp(-r2 * 0.95);
          vec2 uv = (b + o + 0.5) / uLow;
          float dz = lin(texture2D(uDepth, uv).x);
          w *= 1.0 / (0.03 + abs(dz - d) / max(min(d, dz), 0.1)) + 1e-3;
          s += texture2D(tVol, uv) * w;
          ws += w;
        }
        s /= ws;
        col = col * (1.0 - s.a) + s.rgb;
      }
      gl_FragColor = vec4(col, 1.0);
    }
  `;

  const TAAU = /* glsl */ `
    uniform sampler2D tCur;
    uniform sampler2D tHist;
    uniform sampler2D uDepth;
    uniform vec2 uIn;
    uniform vec2 uOut;
    uniform vec2 uJit;
    uniform mat4 uProjInv;
    uniform mat4 uCamWorld;
    uniform mat4 uPrevVP;
    uniform float uReset;
    uniform float uBlend;    // > 0: média fixa (foto)
    varying vec2 vUv;
    vec3 tm(vec3 c) { return c / (1.0 + max(c.r, max(c.g, c.b))); }
    vec3 im(vec3 c) { return c / max(1.0 - max(c.r, max(c.g, c.b)), 1e-3); }
    vec3 Y(vec3 c) { return vec3(dot(c, vec3(0.25, 0.5, 0.25)), dot(c, vec3(0.5, 0.0, -0.5)), dot(c, vec3(-0.25, 0.5, -0.25))); }
    vec3 iY(vec3 c) { float t = c.x - c.z; return vec3(t + c.y, c.x + c.z, t - c.y); }
    vec3 hist(vec2 uv) {   // Catmull-Rom em 5 leituras: a história não borra ao mexer a câmera
      vec2 p = uv * uOut;
      vec2 c = floor(p - 0.5) + 0.5;
      vec2 f = p - c;
      vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
      vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
      vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
      vec2 w3 = f * f * (-0.5 + 0.5 * f);
      vec2 w12 = w1 + w2;
      vec2 t0 = (c - 1.0) / uOut, t3 = (c + 2.0) / uOut, t12 = (c + w2 / w12) / uOut;
      vec4 s = vec4(texture2D(tHist, vec2(t12.x, t0.y)).rgb, 1.0) * (w12.x * w0.y)
             + vec4(texture2D(tHist, vec2(t0.x, t12.y)).rgb, 1.0) * (w0.x * w12.y)
             + vec4(texture2D(tHist, t12).rgb, 1.0) * (w12.x * w12.y)
             + vec4(texture2D(tHist, vec2(t3.x, t12.y)).rgb, 1.0) * (w3.x * w12.y)
             + vec4(texture2D(tHist, vec2(t12.x, t3.y)).rgb, 1.0) * (w12.x * w3.y);
      return max(s.rgb / s.a, 0.0);
    }
    void main() {
      vec2 pos = vUv * uIn;
      ivec2 i0 = ivec2(floor(pos + uJit));
      ivec2 mx = ivec2(uIn) - 1;
      vec3 sum = vec3(0.0), m1 = vec3(0.0), m2 = vec3(0.0), lo = vec3(1e3), hi = vec3(-1e3);
      float ws = 0.0, wc = 0.0, zm = 1.0;
      float k = mix(1.9, 3.2, clamp(uOut.x / uIn.x - 1.0, 0.0, 1.0));
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
        ivec2 q = clamp(i0 + ivec2(x, y), ivec2(0), mx);
        vec3 c = Y(tm(max(texelFetch(tCur, q, 0).rgb, 0.0)));
        vec2 d = vec2(i0 + ivec2(x, y)) + 0.5 - uJit - pos;
        float w = exp(-dot(d, d) * k);
        sum += c * w; ws += w; wc = max(wc, w);
        m1 += c; m2 += c * c;
        lo = min(lo, c); hi = max(hi, c);
        zm = min(zm, texelFetch(uDepth, q, 0).x);
      }
      vec3 cur = sum / ws;
      if (uReset > 0.5) { gl_FragColor = vec4(im(max(iY(cur), 0.0)), 1.0); return; }
      vec4 v = uProjInv * vec4(vUv * 2.0 - 1.0, min(zm, 0.99999) * 2.0 - 1.0, 1.0);
      vec4 pc = uPrevVP * vec4((uCamWorld * vec4(v.xyz / v.w, 1.0)).xyz, 1.0);
      vec2 pu = pc.xy / pc.w * 0.5 + 0.5;
      if (pu.x < 0.0 || pu.y < 0.0 || pu.x > 1.0 || pu.y > 1.0) { gl_FragColor = vec4(im(max(iY(cur), 0.0)), 1.0); return; }
      vec3 h = Y(tm(hist(pu)));
      float mv = length((pu - vUv) * uOut);
      if (uBlend > 0.0) { gl_FragColor = vec4(im(max(iY(mix(h, cur, clamp(uBlend * wc * 2.2, 0.0, 1.0))), 0.0)), 1.0); return; }
      m1 /= 9.0;
      vec3 sg = sqrt(max(m2 / 9.0 - m1 * m1, 0.0));
      float g = mix(1.55, 1.0, clamp(mv * 0.08, 0.0, 1.0));
      vec3 a = max(m1 - sg * g, lo), b = min(m1 + sg * g, hi);
      vec3 ct = 0.5 * (a + b), ex = 0.5 * (b - a) + 1e-4;
      vec3 dv = h - ct;
      vec3 r = abs(dv / ex);
      float mxr = max(r.x, max(r.y, r.z));
      if (mxr > 1.0) h = ct + dv / mxr;
      float al = clamp(wc * mix(0.085, 0.16, clamp(mv * 0.1, 0.0, 1.0)), 0.012, 0.2);
      gl_FragColor = vec4(im(max(iY(mix(h, cur, al)), 0.0)), 1.0);
    }
  `;

  const DOWN = /* glsl */ `
    uniform sampler2D tIn;
    uniform vec2 uPx;
    uniform float uFirst;
    varying vec2 vUv;
    vec3 s(vec2 o) { vec3 c = min(max(texture2D(tIn, vUv + o * uPx).rgb, 0.0), 60.0); return c; }
    float kw(vec3 c) { return 1.0 / (1.0 + dot(c, vec3(0.3, 0.6, 0.1))); }
    void main() {
      vec3 a = s(vec2(-2, 2)), b = s(vec2(0, 2)), c = s(vec2(2, 2)), d = s(vec2(-2, 0)), e = s(vec2(0)), f = s(vec2(2, 0)), g = s(vec2(-2, -2)), h = s(vec2(0, -2)), i = s(vec2(2, -2));
      vec3 j = s(vec2(-1, 1)), k = s(vec2(1, 1)), l = s(vec2(-1, -1)), m = s(vec2(1, -1));
      vec3 o;
      if (uFirst > 0.5) {
        vec3 g0 = (a + b + d + e) * 0.25, g1 = (b + c + e + f) * 0.25, g2 = (d + e + g + h) * 0.25, g3 = (e + f + h + i) * 0.25, g4 = (j + k + l + m) * 0.25;
        float w0 = kw(g0) * 0.125, w1 = kw(g1) * 0.125, w2 = kw(g2) * 0.125, w3 = kw(g3) * 0.125, w4 = kw(g4) * 0.5;
        o = (g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / (w0 + w1 + w2 + w3 + w4);
        float br = max(o.r, max(o.g, o.b));
        o *= smoothstep(0.55, 1.9, br);
      } else o = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
      gl_FragColor = vec4(o, 1.0);
    }
  `;
  const UP = /* glsl */ `
    uniform sampler2D tIn;
    uniform sampler2D tSame;
    uniform vec2 uPx;
    uniform float uMix;
    varying vec2 vUv;
    void main() {
      vec3 c = texture2D(tIn, vUv).rgb * 4.0;
      c += (texture2D(tIn, vUv + uPx * vec2(1, 0)).rgb + texture2D(tIn, vUv - uPx * vec2(1, 0)).rgb + texture2D(tIn, vUv + uPx * vec2(0, 1)).rgb + texture2D(tIn, vUv - uPx * vec2(0, 1)).rgb) * 2.0;
      c += texture2D(tIn, vUv + uPx).rgb + texture2D(tIn, vUv - uPx).rgb + texture2D(tIn, vUv + uPx * vec2(1, -1)).rgb + texture2D(tIn, vUv + uPx * vec2(-1, 1)).rgb;
      gl_FragColor = vec4(mix(texture2D(tSame, vUv).rgb, c / 16.0, uMix), 1.0);
    }
  `;
  // raios de luz, traço anamórfico, fantasmas e sujeira da lente, num quarto da resolução
  const LENS = /* glsl */ `
    uniform sampler2D tB1;
    uniform sampler2D tB3;
    uniform vec2 uSrc;
    uniform float uAspect;
    uniform float uRays;
    uniform float uStreak;
    uniform float uDirt;
    uniform float uGhost;
    varying vec2 vUv;
    float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
    float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
    void main() {
      vec3 o = vec3(0.0);
      float j = hash(gl_FragCoord.xy);
      if (uRays > 0.001) {
        vec2 dl = (uSrc - vUv) / 40.0 * 0.95;
        vec2 p = vUv + dl * j;
        float w = 1.0;
        for (int i = 0; i < 40; i++) { o += min(texture2D(tB1, p).rgb, 6.0) * w * uRays / 40.0; p += dl; w *= 0.968; }
      }
      if (uStreak > 0.001) {
        vec3 st = vec3(0.0);
        for (int i = -14; i <= 14; i++) { float k = float(i) + (j - 0.5); st += min(texture2D(tB3, vUv + vec2(k * 0.021, 0.0)).rgb, 8.0) * exp(-k * k * 0.016); }
        o += st * vec3(0.45, 0.68, 1.0) * uStreak * 0.022;
      }
      if (uGhost > 0.001) {
        vec2 q = 1.0 - vUv;
        vec2 gv = (vec2(0.5) - q) * 0.42;
        for (int i = 0; i < 5; i++) {
          vec2 s = q + gv * float(i);
          float f = pow(max(1.0 - length(s - 0.5) * 1.5, 0.0), 3.0);
          vec3 ti = 0.5 + 0.5 * cos(float(i) * 1.7 + vec3(0.0, 2.1, 4.2));
          o += max(texture2D(tB3, s).rgb - 0.35, 0.0) * f * ti * uGhost * 0.016;
        }
      }
      if (uDirt > 0.001) {
        vec2 dp = vUv * vec2(uAspect, 1.0);
        float sp = smoothstep(0.62, 0.95, vn(dp * 9.0) * 0.7 + vn(dp * 31.0) * 0.3) + 0.6 * smoothstep(0.75, 0.98, vn(dp * vec2(4.0, 60.0) + 7.0));
        o += min(texture2D(tB3, vUv).rgb, 4.0) * sp * uDirt;
      }
      gl_FragColor = vec4(o, 1.0);
    }
  `;

  // íris: 1 pixel que guarda a abertura. Fecha depressa no clarão, reabre devagar
  const IRIS = /* glsl */ `
    uniform sampler2D tIn;
    uniform sampler2D tPrev;
    uniform vec2 uSpeed;
    varying vec2 vUv;
    void main() {
      float s = 0.0, w = 0.0;
      for (int j = 0; j < 7; j++) for (int i = 0; i < 11; i++) {
        vec2 p = (vec2(float(i), float(j)) + 0.5) / vec2(11.0, 7.0);
        vec3 c = texture2D(tIn, p).rgb;
        float k = exp(-dot(p - 0.5, p - 0.5) * 2.5);
        s += min(dot(c, vec3(0.3, 0.5, 0.2)), 9.0) * k;
        w += k;
      }
      float want = max(0.40, 1.0 / (1.0 + 1.15 * max(s / w - 0.10, 0.0)));
      float prev = texture2D(tPrev, vec2(0.5)).r;
      if (!(prev > 0.0)) prev = 1.0;
      gl_FragColor = vec4(mix(prev, want, want < prev ? uSpeed.x : uSpeed.y), 0.0, 0.0, 1.0);
    }
  `;

  const FINAL = /* glsl */ `
    uniform sampler2D tIris;
    uniform float uIris;
    uniform sampler2D tDiffuse;
    uniform sampler2D tBloom;
    uniform sampler2D tLens;
    uniform float uBloom;
    uniform float uTime;
    uniform float uCA;
    uniform float uGrain;
    uniform float uVignette;
    uniform float uExposure;
    uniform float uAspect;
    uniform float uFlash;
    uniform vec3 uFlashColor;
    uniform vec2 uFlashPos;
    uniform vec4 uShock;
    uniform vec4 uHaze;
    uniform vec4 uLens;
    uniform float uSharp;
    uniform vec2 uTexel;
    uniform vec4 uGrade;     // saturação, contraste, temperatura, tinta
    varying vec2 vUv;

    vec3 aces(vec3 c) {
      const mat3 inM = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
      const mat3 outM = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
      c = inM * (c / 0.6);
      c = (c * (c + 0.0245786) - 0.000090537) / (c * (0.983729 * c + 0.4329510) + 0.238081);
      return clamp(outM * c, 0.0, 1.0);
    }
    vec3 toSRGB(vec3 c) { return mix(1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, c * 12.92, vec3(lessThanEqual(c, vec3(0.0031308)))); }
    float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
    float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
    vec3 px(vec2 uv) { vec3 c = max(texture2D(tDiffuse, uv).rgb, 0.0); return c / (1.0 + max(c.r, max(c.g, c.b))); }
    void main() {
      vec2 asp = vec2(uAspect, 1.0);
      vec2 uv = vUv;
      float edge = 0.0;
      if (uShock.w > 0.0) {
        vec2 q = (vUv - uShock.xy) * asp;
        float r = length(q);
        float w = 0.014 + uShock.z * 0.075;
        float x = (r - uShock.z) / w;
        float g = exp(-x * x) * uShock.w;
        uv -= (q / max(r, 1e-4)) * g * sin(clamp(x, -1.5, 1.5) * 1.6) * 0.040 / asp;
        edge = g * smoothstep(-0.2, 0.7, x) * (1.0 - smoothstep(0.7, 1.8, x));
      }
      if (uHaze.w > 0.0) {
        vec2 q = (vUv - uHaze.xy) * asp / max(uHaze.z, 1e-3);
        q.y = q.y > 0.0 ? q.y * 0.5 : q.y * 1.6;
        float m = exp(-dot(q, q) * 1.4) * uHaze.w;
        vec2 np = vUv * asp * 26.0;
        uv += (vec2(vn(np + vec2(0.0, -uTime * 3.4)), vn(np + vec2(17.0, -uTime * 2.9))) - 0.5) * m * 0.010;
      }
      if (uLens.w > 0.0) {
        vec2 q = (vUv - uLens.xy) * asp;
        float r = length(q);
        float rs = uLens.z;
        float bend = rs * rs / max(r, rs * 0.35) * (1.0 - smoothstep(rs * 4.0, rs * 8.0, r)) * step(rs * 0.92, r);
        uv -= (q / max(r, 1e-4)) * bend * uLens.w / asp;
      }
      vec2 d = vUv - 0.5;
      vec2 da = d * asp;
      float r2 = dot(da, da);
      // nitidez adaptativa (RCAS): recupera o detalhe sem criar halo
      vec3 e = px(uv), b = px(uv - vec2(0.0, uTexel.y)), t = px(uv + vec2(0.0, uTexel.y)), l = px(uv - vec2(uTexel.x, 0.0)), r = px(uv + vec2(uTexel.x, 0.0));
      vec3 mn = min(min(b, t), min(l, r)), mx = max(max(b, t), max(l, r));
      vec3 hitMin = min(mn, e) / (4.0 * max(mx, 1e-4));
      vec3 hitMax = (1.0 - max(mx, e)) / (4.0 * mn - 4.0);
      vec3 lb = max(-hitMin, hitMax);
      float lobe = max(-0.1875, min(max(lb.r, max(lb.g, lb.b)), 0.0)) * uSharp;
      vec3 col = max((lobe * (b + t + l + r) + e) / (4.0 * lobe + 1.0), 0.0);
      float caK = r2 * uCA + edge * 0.02;
      if (caK > 0.0002) {
        vec2 off = d * caK;
        col.r = mix(col.r, px(uv + off).r, 0.85);
        col.b = mix(col.b, px(uv - off).b, 0.85);
      }
      col = col / max(1.0 - max(col.r, max(col.g, col.b)), 2e-3);
      col *= 1.0 + edge * 0.35;
      col += texture2D(tBloom, uv).rgb * uBloom + texture2D(tLens, vUv).rgb;
      if (uFlash > 0.0) {
        vec2 fd = (vUv - uFlashPos) * asp;
        col += uFlashColor * uFlash * (0.3 + 1.7 * exp(-dot(fd, fd) * 3.0));
      }
      col *= uExposure * mix(1.0, texture2D(tIris, vec2(0.5)).r, uIris) * vec3(1.0 + 0.12 * uGrade.z, 1.0 - 0.05 * uGrade.w, 1.0 - 0.14 * uGrade.z);
      col = aces(col);
      float lm = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(lm), col, 1.07 * uGrade.x);
      col += (vec3(-0.006, 0.0, 0.010) * (1.0 - lm) + vec3(0.012, 0.003, -0.010) * lm) * smoothstep(0.0, 0.15, lm);
      col = clamp(col, 0.0, 1.0);
      col = mix(col, col * col * (3.0 - 2.0 * col), uGrade.y);
      col = toSRGB(col);
      col *= 1.0 - uVignette * smoothstep(0.45, 1.25, length(da) * 1.35);
      col += (hash(gl_FragCoord.xy + fract(uTime * 7.13) * 431.0) - 0.5) * uGrain;
      gl_FragColor = vec4(col, 1.0);
    }
  `;

  const halton = (i, b) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };
  const STEPS = [1, 0.87, 0.77, 0.67, 0.59, 0.5, 0.43, 0.36];

  class Gfx {
    constructor(renderer, scene, camera, o = {}) {
      this.r = renderer;
      this.scene = scene;
      this.camera = camera;
      this.o = Object.assign({ scale: 'auto', fps: 60, rt: 1, vol: 1, mobile: false }, o);
      this.si = this.o.mobile ? 5 : 3;          // posição na escala de resolução
      this.frame = 0;
      this.reset = true;
      this.blend = 0;
      const t = (w = 2, extra = {}) => new THREE.WebGLRenderTarget(w, w, { type: HF, depthBuffer: false, ...extra });
      this.rt = t(2, { depthBuffer: true, magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter });
      this.rt.depthTexture = new THREE.DepthTexture(2, 2);
      this.hdr = t(2, { depthBuffer: true });
      this.low = t();
      this.refl = t();
      this.taa = [t(), t()];
      this.k = 0;
      this.bl = Array.from({ length: 7 }, () => t());
      this.bu = Array.from({ length: 6 }, () => t());
      this.lens = t();
      this.black = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
      this.black.needsUpdate = true;
      this.white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
      this.white.needsUpdate = true;
      this.zero = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
      this.zero.needsUpdate = true;
      const m4 = () => ({ value: new THREE.Matrix4() });
      /** reconstrução de posição: usada por todos os passes que leem a profundidade */
      this.cam = {
        uDepth: { value: this.rt.depthTexture }, uProjInv: m4(), uCamWorld: m4(), uViewProj: m4(), uPrevVP: m4(),
        uPrevCam: { value: new THREE.Vector3() }, uInSize: { value: new THREE.Vector2() },
      };
      this.reflU = { uRefl: { value: this.zero } };
      this.jit = new THREE.Vector2();
      this.base = new THREE.Matrix4();
      this.vp = new THREE.Matrix4();
      const v2 = () => ({ value: new THREE.Vector2() });
      this.mTaa = B.pass(TAAU, {
        tCur: { value: this.hdr.texture }, tHist: { value: null }, uIn: v2(), uOut: v2(), uJit: { value: this.jit }, uReset: { value: 1 }, uBlend: { value: 0 },
        uDepth: this.cam.uDepth, uProjInv: m4(), uCamWorld: this.cam.uCamWorld, uPrevVP: this.cam.uPrevVP,
      });
      this.mDown = B.pass(DOWN, { tIn: { value: null }, uPx: v2(), uFirst: { value: 0 } });
      this.mUp = B.pass(UP, { tIn: { value: null }, tSame: { value: null }, uPx: v2(), uMix: { value: 0.55 } });
      this.mLens = B.pass(LENS, {
        tB1: { value: this.bl[1].texture }, tB3: { value: this.bl[3].texture }, uSrc: v2(), uAspect: { value: 1 },
        uRays: { value: 0 }, uStreak: { value: 0 }, uDirt: { value: 0 }, uGhost: { value: 0 },
      });
      const L = this.mLens.uniforms;
      this.iris = [t(1), t(1)];
      this.ik = 0;
      this.mIris = B.pass(IRIS, { tIn: { value: this.bl[4].texture }, tPrev: { value: null }, uSpeed: v2() });
      this.F = {
        tDiffuse: { value: null }, tBloom: { value: this.bu[0].texture }, tLens: { value: this.lens.texture }, uBloom: { value: 0.16 },
        uTime: { value: 0 }, uCA: { value: 0.0045 }, uGrain: { value: 0.016 }, uVignette: { value: 0.25 }, uExposure: { value: 1.15 }, uAspect: L.uAspect,
        uFlash: { value: 0 }, uFlashColor: { value: new THREE.Vector3(1, 1, 1) }, uFlashPos: L.uSrc,
        uShock: { value: new THREE.Vector4(0.5, 0.5, 0, 0) }, uHaze: { value: new THREE.Vector4(0.5, 0.5, 0.1, 0) }, uLens: { value: new THREE.Vector4(0.5, 0.5, 0.1, 0) },
        tIris: { value: null }, uIris: { value: 1 },
        uSharp: { value: 0.75 }, uTexel: v2(), uGrade: { value: new THREE.Vector4(1, 0.12, 0, 0) },
        uRays: L.uRays, uStreak: L.uStreak, uDirt: L.uDirt, uGhost: L.uGhost,
      };
      this.mFinal = B.pass(FINAL, this.F);
      this.bloomOn = true;
      // cronômetro da placa de vídeo
      const gl = renderer.getContext();
      this.tq = gl.getExtension('EXT_disjoint_timer_query_webgl2');
      this.q = [];
      this.ms = 0;
      this.hold = 0;
    }

    init(sceneU) {
      this.sceneU = sceneU;
      this.low.texture.minFilter = this.low.texture.magFilter = THREE.LinearFilter;
      const c = this.cam;
      this.mCompose = new THREE.ShaderMaterial({
        vertexShader: B.QUAD_VERT, fragmentShader: COMPOSE(), depthTest: true, depthWrite: true, depthFunc: THREE.AlwaysDepth, blending: THREE.NoBlending,
        uniforms: Object.assign({}, sceneU, {
          tScene: { value: this.rt.texture }, tVol: { value: this.low.texture }, uDepth: c.uDepth, uProjInv: c.uProjInv, uCamWorld: c.uCamWorld,
          uLow: { value: new THREE.Vector2() }, uNF: { value: new THREE.Vector2() }, uHasVol: { value: 0 }, uHalo: { value: 1 },
        }),
      });
      this.mVol = B.volumeMaterial(sceneU, { uDepth: c.uDepth, uProjInv: c.uProjInv, uCamWorld: c.uCamWorld }, 64, 5);
      this.mRefl = B.volumeReflMaterial(sceneU, { uDepth: c.uDepth, uProjInv: c.uProjInv, uCamWorld: c.uCamWorld }, 26);
      this.light = new B.Lighting(this.r, sceneU, c);
      this.smoke = new B.Smoke(this.r, sceneU);
    }

    /** qualidade: rt 0–2, vol 0–3 */
    setQuality(o) {
      Object.assign(this.o, o);
      const v = [[30, 2, 0.40], [56, 4, 0.55], [88, 5, 0.70], [120, 6, 1.0]][this.o.vol];
      if (this.mVol && (this.mVol.defines.STEPS !== v[0])) {
        this.mVol.defines.STEPS = v[0];
        this.mVol.defines.LSTEPS = v[1];
        this.mVol.defines.GDETAIL = this.o.vol >= 3 ? 2 : 1;
        this.mVol.needsUpdate = true;
      }
      if (this.smoke) this.smoke.setQuality(this.o.vol);
      this.volScale = v[2];
      if (this.light && this.o.rt !== this._rt) { this._rt = this.o.rt; if (this.o.rt) this.light.setQuality(this.o.rt); }
      this.giScale = this.o.rt >= 2 ? 0.6 : 0.5;
      if (this.ow) this.setSize(this.ow, this.oh);
    }
    get scale() { return this.o.scale === 'auto' ? STEPS[this.si] : this.o.scale; }

    setSize(ow, oh) {
      const nw = ow !== this.ow || oh !== this.oh;
      this.ow = ow; this.oh = oh;
      if (nw) {
        this.r.setPixelRatio(1);
        this.r.setSize(ow, oh, false);
        for (const t of this.taa) t.setSize(ow, oh);
        let w = ow, h = oh;
        for (let i = 0; i < this.bl.length; i++) {
          w = Math.max(2, w >> 1); h = Math.max(2, h >> 1);
          this.bl[i].setSize(w, h);
          if (i < this.bu.length) this.bu[i].setSize(w, h);
        }
        this.lens.setSize(Math.max(2, ow >> 2), Math.max(2, oh >> 2));
        this.F.uAspect.value = ow / oh;
        this.F.uTexel.value.set(1 / ow, 1 / oh);
        this.mTaa.uniforms.uOut.value.set(ow, oh);
        this.reset = true;
      }
      const s = this.scale;
      const iw = Math.max(2, Math.round(ow * s)), ih = Math.max(2, Math.round(oh * s));
      this.iw = iw; this.ih = ih;
      if (this.rt.width !== iw || this.rt.height !== ih) {
        this.rt.setSize(iw, ih);
        this.hdr.setSize(iw, ih);
        this.cam.uInSize.value.set(iw, ih);
        this.mTaa.uniforms.uIn.value.set(iw, ih);
      }
      const lw = Math.max(2, Math.round(iw * (this.volScale || 0.55))), lh = Math.max(2, Math.round(ih * (this.volScale || 0.55)));
      if (this.low.width !== lw || this.low.height !== lh) this.low.setSize(lw, lh);
      if (this.mCompose) this.mCompose.uniforms.uLow.value.set(lw, lh);
      const rw = Math.max(2, Math.round(iw * 0.4)), rh = Math.max(2, Math.round(ih * 0.4));
      if (this.refl.width !== rw || this.refl.height !== rh) this.refl.setSize(rw, rh);
      if (this.light) this.light.setSize(iw, ih, this.giScale || 0.5);
      if (this.onScale) this.onScale(ih);
    }

    _timer(begin) {
      const gl = this.r.getContext();
      if (!this.tq) return;
      if (begin) {
        if (this.q.length < 4 && !this._open) { const q = gl.createQuery(); gl.beginQuery(this.tq.TIME_ELAPSED_EXT, q); this._open = q; }
      } else if (this._open) { gl.endQuery(this.tq.TIME_ELAPSED_EXT); this.q.push(this._open); this._open = null; }
      while (!begin && this.q.length && gl.getQueryParameter(this.q[0], gl.QUERY_RESULT_AVAILABLE)) {
        const q = this.q.shift();
        const bad = gl.getParameter(this.tq.GPU_DISJOINT_EXT);
        const ms = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
        gl.deleteQuery(q);
        if (!bad && ms > 0 && ms < 400) this.ms += (ms - this.ms) * (this.ms ? (ms > this.ms ? 0.22 : 0.1) : 1);
      }
    }
    /** resolução dinâmica: mantém o tempo da placa dentro do quadro */
    _adapt(dtRaw) {
      if (this.o.scale !== 'auto' || this.blend || dtRaw > 0.25) return;
      this.hold -= dtRaw;
      const ms = this.ms || 0;
      if (!ms || this.hold > 0) return;
      const goal = 1000 / this.o.fps;
      if (ms > goal * 0.79 && this.si < STEPS.length - 1) { this.si += ms > goal * 1.02 ? Math.min(2, STEPS.length - 1 - this.si) : 1; this.hold = 0.9; this.ms = 0; this.setSize(this.ow, this.oh); }
      else if (this.si > 0 && ms * Math.pow(STEPS[this.si - 1] / STEPS[this.si], 1.7) < goal * 0.65) { this.si -= 1; this.hold = 2.2; this.ms = 0; this.setSize(this.ow, this.oh); }
    }

    /** uma explosão vem aí: já reduz um degrau se a folga for pequena, para não engasgar no clarão */
    brace() {
      if (this.o.scale !== 'auto' || !this.ms) return;
      if (this.ms > (1000 / this.o.fps) * 0.45 && this.si < 4) { this.si += 1; this.hold = 1.5; this.ms = 0; this.setSize(this.ow, this.oh); }
    }

    /** st: { view, dt, react, turning, ocean } */
    render(st) {
      const R = this.r, cam = this.camera, C = this.cam;
      const sceneU = this.sceneU;
      this._timer(true);
      const auto = R.autoClear;
      R.autoClear = false;
      this.frame++;
      sceneU.uFrame.value = this.frame % 4096;
      B.updateSky(R, sceneU, sceneU.uTime.value);
      if (st.ocean) st.ocean.update(st.dt);
      if (st.water) st.water.update(st.wdt, st.wx, st.wz, st.wcam);

      // desvio de subpixel
      const n = Math.ceil(8 * Math.pow(this.ow / this.iw, 2)) + 8;
      const i = (this.frame % n) + 1;
      this.jit.set(halton(i, 2) - 0.5, halton(i, 3) - 0.5);
      this.base.copy(cam.projectionMatrix);
      this.vp.multiplyMatrices(this.base, cam.matrixWorldInverse);
      this.mTaa.uniforms.uProjInv.value.copy(cam.projectionMatrixInverse);
      cam.projectionMatrix.elements[8] -= (2 * this.jit.x) / this.iw;
      cam.projectionMatrix.elements[9] -= (2 * this.jit.y) / this.ih;
      cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
      C.uProjInv.value.copy(cam.projectionMatrixInverse);
      C.uCamWorld.value.copy(cam.matrixWorld);
      C.uViewProj.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);

      // 1 profundidade
      R.setRenderTarget(this.rt);
      R.clear(true, true, false);
      cam.layers.set(2);
      R.render(this.scene, cam);

      // 2 luz traçada
      const id = st.view === 'globe' ? 'globe' : 'map';
      const vols = this.smoke.collect(B.activeVolumes(), st.dt * (st.speed || 1), id);
      B.setVolume(vols[0]);
      if (this.o.rt && this.light.mats[id]) {
        if (this._id !== id || st.turning) this.light.reset = true;
        this._id = id;
        this.light.render(id, st.react || 0);
      }

      // 3 fumaça e reflexo
      const cc = this._cc || (this._cc = new THREE.Color());
      R.getClearColor(cc);
      const ca = R.getClearAlpha();
      R.setClearColor(0x000000, 0);
      let any = 0;
      for (const v of vols) {
        B.setVolume(v);
        if (!any) { R.setRenderTarget(this.low); R.clear(true, false, false); }
        B.blit(R, this.mVol, this.low);
        any++;
      }
      B.setVolume(vols[0]);
      if (any && this.o.rt) { B.blit(R, this.mRefl, this.refl); this.reflU.uRefl.value = this.refl.texture; } else this.reflU.uRefl.value = this.zero;
      R.setClearColor(cc, ca);

      // 4 opacos
      R.setRenderTarget(this.rt);
      cam.layers.set(0);
      R.render(this.scene, cam);

      // 5 composição  6 transparentes
      const M = this.mCompose.uniforms;
      M.uHasVol.value = any ? 1 : 0;
      M.uNF.value.set(cam.near, cam.far);
      B.blit(R, this.mCompose, this.hdr);
      cam.layers.set(1);
      R.setRenderTarget(this.hdr);
      R.render(this.scene, cam);
      cam.layers.enable(0);

      // 7 reconstrução temporal
      const T = this.mTaa.uniforms;
      if (st.turning) this.soft = 6;
      T.uReset.value = this.reset ? 1 : 0;
      T.uBlend.value = this.blend;
      T.tHist.value = this.taa[this.k].texture;
      this.k ^= 1;
      const out = this.taa[this.k];
      B.blit(R, this.mTaa, out);
      this.reset = false;
      C.uPrevVP.value.copy(this.vp);
      C.uPrevCam.value.setFromMatrixPosition(cam.matrixWorld);
      cam.projectionMatrix.copy(this.base);
      cam.projectionMatrixInverse.copy(this.base).invert();

      // 8 bloom, lente, saída
      if (this.bloomOn) {
        const D = this.mDown.uniforms, U = this.mUp.uniforms;
        let src = out;
        for (let j = 0; j < this.bl.length; j++) {
          D.tIn.value = src.texture;
          D.uPx.value.set(1 / src.width, 1 / src.height);
          D.uFirst.value = j ? 0 : 1;
          B.blit(R, this.mDown, this.bl[j]);
          src = this.bl[j];
        }
        for (let j = this.bu.length - 1; j >= 0; j--) {
          U.tIn.value = src.texture;
          U.tSame.value = this.bl[j].texture;
          U.uPx.value.set(1 / src.width, 1 / src.height);
          B.blit(R, this.mUp, this.bu[j]);
          src = this.bu[j];
        }
        B.blit(R, this.mLens, this.lens);
        const I = this.mIris.uniforms;
        const idt = Math.min(st.dtRaw || st.dt || 0.016, 0.1);
        I.tPrev.value = this.iris[this.ik].texture;
        I.uSpeed.value.set(1 - Math.exp(-idt / 0.07), 1 - Math.exp(-idt / 0.55));
        this.ik ^= 1;
        B.blit(R, this.mIris, this.iris[this.ik]);
        this.F.tIris.value = this.iris[this.ik].texture;
        this.F.tBloom.value = this.bu[0].texture;
        this.F.tLens.value = this.lens.texture;
      } else {
        this.F.tIris.value = this.white;
        this.F.tBloom.value = this.black;
        this.F.tLens.value = this.black;
      }
      this.F.tDiffuse.value = out.texture;
      B.blit(R, this.mFinal, null);
      R.autoClear = auto;
      this._timer(false);
      this._adapt(st.dtRaw || 0);
    }
  }
  B.Gfx = Gfx;
})();
