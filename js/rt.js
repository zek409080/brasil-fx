/* Ray tracing por software. O navegador não dá acesso aos núcleos de RT da placa, então os raios
   são traçados no shader: no mapa, bloco a bloco pela grade (DDA em dois níveis, acerto exato na
   caixa); no planeta, em passos sobre a esfera-cubo. Usos:
     · sombra do sol com penumbra      · luz do céu e do chão vizinho (1 rebote)
     · luz das explosões com sombra    · reflexos na água e no chão molhado
   Os raios são sorteados a cada quadro; o acúmulo no tempo e um filtro que respeita as faces
   (à-trous) tiram o granulado. */
(function () {
  'use strict';
  const B = (window.BFX = window.BFX || {});
  if (!window.THREE) return;
  const THREE = window.THREE;

  // ------------------------------------------------------------ mapa: grade regular
  B.RT_MAP_GLSL = /* glsl */ `
    uniform sampler2D uHeight;    // altura de cada coluna (mar = 0); nível 3 = maior altura em cada 8 x 8
    uniform sampler2D uAlbTex;    // cor (raiz quadrada) e queimado
    uniform vec4 uMaskRect;
    uniform float uCell;
    uniform float uMaxH;
    uniform vec2 uGridN;

    bool trace(vec3 ro, vec3 rd, float tmax, int steps, out float tHit, out vec3 n, out ivec2 cell) {
      tHit = -1.0; n = vec3(0.0, 1.0, 0.0); cell = ivec2(0);
      vec2 o = (ro.xz - uMaskRect.xy) / uCell;
      vec2 d = rd.xz / uCell;
      d = vec2(abs(d.x) < 1e-5 ? 1e-5 : d.x, abs(d.y) < 1e-5 ? 1e-5 : d.y);
      vec2 inv = 1.0 / d;
      vec2 a = -o * inv, b = (uGridN - o) * inv;
      vec2 lo = min(a, b), hi = max(a, b);
      float t = max(max(lo.x, lo.y), 0.0) + 1e-4;
      float tm = min(min(hi.x, hi.y), tmax) - 1e-4;
      if (rd.y > 0.0) tm = min(tm, (uMaxH - ro.y) / rd.y);
      else if (ro.y > uMaxH) t = max(t, (uMaxH - ro.y) / rd.y);
      vec2 sg = step(vec2(0.0), d);
      bool xSide = lo.x > lo.y;
      for (int i = 0; i < steps; i++) {
        if (t >= tm) return false;
        vec2 p = o + d * t;
        float y0 = ro.y + rd.y * t;
        ivec2 cc = ivec2(floor(p * 0.125));
        vec2 tc = ((vec2(cc) + sg) * 8.0 - o) * inv;
        float te = min(tc.x, tc.y);
        if (min(y0, ro.y + rd.y * min(te, tm)) > texelFetch(uHeight, cc, 3).r) { xSide = tc.x < tc.y; t = te + 1e-3; continue; }
        ivec2 c = ivec2(floor(p));
        float h = texelFetch(uHeight, c, 0).r;
        if (y0 < h) { tHit = t; n = xSide ? vec3(-sign(d.x), 0.0, 0.0) : vec3(0.0, 0.0, -sign(d.y)); cell = c; return true; }
        vec2 tf = ((vec2(c) + sg) - o) * inv;
        float tx = min(tf.x, tf.y);
        if (ro.y + rd.y * tx < h) { tHit = (h - ro.y) / rd.y; cell = c; return tHit < tm; }
        xSide = tf.x < tf.y;
        t = tx + 1e-3;
      }
      return false;
    }
    vec3 albedoAt(ivec2 cell, vec3 p, vec3 n) {
      vec4 a = texelFetch(uAlbTex, cell, 0);
      vec3 c = a.rgb * a.rgb;
      if (n.y < 0.5) c = mix(c, vec3(0.13, 0.085, 0.055), clamp((1.4 - p.y) * 0.7, 0.35, 0.95));
      return mix(c, vec3(0.02, 0.018, 0.017), a.a * 0.85);
    }
    vec3 upAt(vec3 p) { return vec3(0.0, 1.0, 0.0); }
  `;

  // ------------------------------------------------------------ planeta: esfera-cubo em passos
  B.RT_PLANET_GLSL = /* glsl */ `
    uniform float uR;
    uniform float uN;
    uniform mat3 uInvRot;
    uniform sampler2D uHeight;    // altura acima do mar; -99 = água
    uniform sampler2D uAlbTex;
    ivec2 cellDir(vec3 d) {
      vec3 a = abs(d);
      vec3 fn; vec3 fu; vec3 fv;
      int face;
      if (a.x >= a.y && a.x >= a.z) {
        fv = vec3(0.0, 1.0, 0.0);
        if (d.x > 0.0) { face = 0; fn = vec3(1.0, 0.0, 0.0); fu = vec3(0.0, 0.0, -1.0); }
        else { face = 1; fn = vec3(-1.0, 0.0, 0.0); fu = vec3(0.0, 0.0, 1.0); }
      } else if (a.y >= a.z) {
        fu = vec3(1.0, 0.0, 0.0);
        if (d.y > 0.0) { face = 2; fn = vec3(0.0, 1.0, 0.0); fv = vec3(0.0, 0.0, -1.0); }
        else { face = 3; fn = vec3(0.0, -1.0, 0.0); fv = vec3(0.0, 0.0, 1.0); }
      } else {
        fv = vec3(0.0, 1.0, 0.0);
        if (d.z > 0.0) { face = 4; fn = vec3(0.0, 0.0, 1.0); fu = vec3(1.0, 0.0, 0.0); }
        else { face = 5; fn = vec3(0.0, 0.0, -1.0); fu = vec3(-1.0, 0.0, 0.0); }
      }
      vec2 g = atan(vec2(dot(d, fu), dot(d, fv)) / dot(d, fn)) * (4.0 / 3.14159265);
      ivec2 ci = ivec2(clamp(floor((g * 0.5 + 0.5) * uN), 0.0, uN - 1.0));
      return ivec2(ci.x, face * int(uN) + ci.y);
    }
    float hDir(vec3 d) { return texelFetch(uHeight, cellDir(d), 0).r; }
    vec3 upAt(vec3 p) { return normalize(p); }
    bool trace(vec3 ro, vec3 rd, float tmax, int steps, out float tHit, out vec3 n, out ivec2 cell) {
      tHit = -1.0; n = normalize(ro); cell = ivec2(0);
      float t = 0.12;
      float g = steps > 20 ? 1.16 : 1.27;
      for (int i = 0; i < steps; i++) {
        if (t > tmax) return false;
        vec3 p = ro + rd * t;
        float r = length(p);
        if (r > uR + 9.0) return false;
        cell = cellDir(uInvRot * p);
        float h = texelFetch(uHeight, cell, 0).r;
        if (r - uR < max(h, 0.0)) {
          tHit = t;
          vec3 up = p / r;
          n = max(h, 0.0) - (r - uR) < 0.22 ? up : normalize(-rd + up * dot(rd, up));
          return true;
        }
        t *= g;
      }
      return false;
    }
    vec3 albedoAt(ivec2 cell, vec3 p, vec3 n) {
      if (texelFetch(uHeight, cell, 0).r < -50.0) return vec3(0.012, 0.04, 0.06);
      vec4 a = texelFetch(uAlbTex, cell, 0);
      return mix(a.rgb * a.rgb, vec3(0.02, 0.018, 0.017), a.a * 0.85);
    }
  `;

  // ------------------------------------------------------------ comum: cor do que o raio acertou
  B.RT_COMMON_GLSL = /* glsl */ `
    // base ortonormal estável
    void basis(vec3 n, out vec3 t, out vec3 b) {
      float s = n.z >= 0.0 ? 1.0 : -1.0;
      float a = -1.0 / (s + n.z);
      float c = n.x * n.y * a;
      t = vec3(1.0 + s * n.x * n.x * a, s * c, -s * n.x);
      b = vec3(c, s + n.y * n.y * a, -n.y);
    }
    // direção do sol sorteada dentro do disco (penumbra)
    vec3 sunJit(vec2 r, float size) {
      vec3 t, b;
      basis(uKeyDir, t, b);
      float a = 6.2831853 * r.x;
      return normalize(uKeyDir + (t * cos(a) + b * sin(a)) * sqrt(r.y) * size);
    }
    float shadowRay(vec3 p, vec3 d, float tmax, int steps) {
      float t; vec3 n; ivec2 c;
      return trace(p, d, tmax, steps, t, n, c) ? 0.0 : 1.0;
    }
    vec3 lightsAt(vec3 p, vec3 n) {
      vec3 s = vec3(0.0);
      for (int i = 0; i < NL; i++) {
        vec3 d = uLightPos[i] - p;
        float l = max(length(d), 1e-3);
        float q = l / max(uLightRange[i], 1e-3);
        s += uLightCol[i] / (1.0 + q * q) * max(dot(n, d / l), 0.0);
      }
      return s * 0.2;
    }
    vec3 heatAt(vec3 p) {
      vec2 hd = (p.xz - uHeat.xy) / max(uHeat.z, 1e-3);
      return uHeatCol * uHeat.w * exp(-dot(hd, hd) * 2.0) * step(0.0, p.y);
    }
    // luz que sai do ponto acertado (com raio de sombra se steps > 0)
    vec3 shadeHit(vec3 p, vec3 n, ivec2 cell, int steps) {
      vec3 alb = albedoAt(cell, p, n);
      vec3 up = upAt(p);
      float day = uSpace > 0.5 ? smoothstep(-0.12, 0.35, dot(up, uKeyDir)) : 1.0;
      float ndl = max(dot(n, uKeyDir), 0.0) * day;
      if (ndl > 0.0 && steps > 0) ndl *= shadowRay(p + n * 0.02, uKeyDir, 40.0, steps);
      vec3 L = (uKeyCol * ndl + uAmbient * (0.55 + 0.30 * dot(n, up)) * (0.1 + 0.9 * day)) * uDim + lightsAt(p, n);
      return alb * L + heatAt(p) * (0.25 + alb * 2.0);
    }
    uvec4 rngState;
    void seedRng(vec2 px) { rngState = uvec4(uvec2(px), uint(uFrame), 7u); }
    float rnd() {
      rngState = rngState * 1664525u + 1013904223u;
      rngState.x += rngState.y * rngState.w; rngState.y += rngState.z * rngState.x; rngState.z += rngState.x * rngState.y; rngState.w += rngState.y * rngState.z;
      rngState ^= rngState >> 16u;
      rngState.x += rngState.y * rngState.w; rngState.y += rngState.z * rngState.x; rngState.z += rngState.x * rngState.y; rngState.w += rngState.y * rngState.z;
      return float(rngState.x & 0xffffffu) / 16777216.0;
    }
  `;

  // leitura da luz já filtrada, no shader de cada superfície
  B.GI_READ_GLSL = /* glsl */ `
    uniform sampler2D uGI;       // luz indireta + explosões (rgb), sombra da fumaça e das nuvens (a)
    uniform sampler2D uGeo;      // normal e distância
    uniform vec2 uGIK;           // tamanho do mapa de luz / tamanho do quadro
    vec4 giAt(vec3 n, float dist) {
      vec2 p = gl_FragCoord.xy * uGIK - 0.5;
      ivec2 b = ivec2(floor(p));
      vec2 f = p - vec2(b);
      ivec2 mx = textureSize(uGI, 0) - 1;
      vec4 s = vec4(0.0);
      float ws = 0.0;
      float k = 1.0 / (0.04 + fwidth(dist) * 5.0);
      for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
        ivec2 q = clamp(b + ivec2(i, j), ivec2(0), mx);
        vec4 g = texelFetch(uGeo, q, 0);
        float w = (i == 0 ? 1.0 - f.x : f.x) * (j == 0 ? 1.0 - f.y : f.y) + 0.01;
        w *= exp(-abs(g.w - dist) * k) * pow(max(dot(n, g.xyz), 0.0), 6.0) + 1e-5;
        s += texelFetch(uGI, q, 0) * w;
        ws += w;
      }
      return s / ws;
    }
  `;

  const RECON = /* glsl */ `
    uniform sampler2D uDepth;
    uniform mat4 uProjInv;
    uniform mat4 uCamWorld;
    uniform vec2 uInSize;
    vec3 worldAt(ivec2 c) {
      c = clamp(c, ivec2(0), ivec2(uInSize) - 1);
      float z = texelFetch(uDepth, c, 0).x;
      vec4 v = uProjInv * vec4((vec2(c) + 0.5) / uInSize * 2.0 - 1.0, z * 2.0 - 1.0, 1.0);
      return (uCamWorld * vec4(v.xyz / v.w, 1.0)).xyz;
    }
  `;

  const GI_FRAG = (planet) => B.SCENE_GLSL + B.SIM_GLSL + B.FIELD_GLSL + (planet ? B.RT_PLANET_GLSL : B.RT_MAP_GLSL) + B.RT_COMMON_GLSL + RECON + /* glsl */ `
    layout(location = 1) out highp vec4 oGeo;
    uniform mat4 uViewProj;
    varying vec2 vUv;

    float cloudSh(vec3 p) {
      if (uSpace > 0.5) return 1.0;
      vec2 xz = p.xz + uKeyDir.xz / max(uKeyDir.y, 0.15) * 3.0;
      float c = N3(vec3(xz * 0.011 + uTime * uWind * 0.0022, 0.35 + uTime * 0.0007)).g * 0.65 + N3(vec3(xz * 0.034 + uTime * uWind * 0.003, 0.7)).g * 0.35;
      float th = mix(0.66, 0.42, uCover);
      return 1.0 - 0.55 * smoothstep(th - 0.1, th + 0.06, c) * (1.0 - smoothstep(0.75, 1.0, uCover));
    }
    // sombra de contato pela profundidade: pega os blocos que estão voando
    float contact(vec3 p, vec3 n, float j) {
      float occ = 0.0;
      float st = 0.0;
      for (int i = 0; i < 10; i++) {
        float t = 0.05 + (float(i) + j) * 0.11;
        vec3 q = p + n * 0.03 + uKeyDir * t;
        vec4 c = uViewProj * vec4(q, 1.0);
        vec2 uv = c.xy / c.w * 0.5 + 0.5;
        if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) break;
        vec3 w = worldAt(ivec2(uv * uInSize));
        float ds = length(w - uCamWorld[3].xyz), dr = length(q - uCamWorld[3].xyz);
        if (dr - ds > 0.03 && dr - ds < 0.45) { occ = 1.0; break; }
      }
      return 1.0 - occ * 0.85;
    }

    void main() {
      ivec2 c = ivec2(vUv * uInSize);
      float z = texelFetch(uDepth, clamp(c, ivec2(0), ivec2(uInSize) - 1), 0).x;
      if (z >= 1.0) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); oGeo = vec4(0.0, 0.0, 0.0, 1e5); return; }
      vec3 P = worldAt(c);
      vec3 cam = uCamWorld[3].xyz;
      float dist = length(P - cam);
      // normal pela profundidade, escolhendo o vizinho mais próximo de cada lado
      vec3 r = worldAt(c + ivec2(1, 0)) - P, l = P - worldAt(c - ivec2(1, 0));
      vec3 u = worldAt(c + ivec2(0, 1)) - P, d = P - worldAt(c - ivec2(0, 1));
      vec3 dx = dot(r, r) < dot(l, l) ? r : l;
      vec3 dy = dot(u, u) < dot(d, d) ? u : d;
      vec3 N = normalize(cross(dx, dy) + vec3(0.0, 1e-9, 0.0));
      vec3 up = upAt(P);
      bool water = false;
    #ifdef PLANET
      float hh = hDir(uInvRot * up);
      float sk;
      vec4 sm = simAt(up.xz * uR, hh > -50.0, sk);
      if (P.y < 0.0) sk = 0.0;
      water = hh < -50.0 && length(P) < uR + 0.25 + max(sm.r * sk, 0.0);
      if (hh > -50.0 && sk > 0.0 && sm.g > 0.03 && abs(length(P) - uR - sm.r) < 0.15 + 0.1 * sm.a) N = up;
      if (dot(N, up) > 0.82) N = up;
    #else
      ivec2 cl = ivec2(floor((P.xz - uMaskRect.xy) / uCell));
      bool inside = cl.x >= 0 && cl.y >= 0 && cl.x < int(uGridN.x) && cl.y < int(uGridN.y);
      float hh = inside ? texelFetch(uHeight, cl, 0).r : 0.0;
      float sk;
      vec4 sm = simAt(P.xz, hh != 0.0, sk);
      water = hh == 0.0 && P.y < 0.45 + max(sm.r * sk, 0.0);
      if (hh != 0.0 && sk > 0.0 && sm.g > 0.03 && abs(P.y - sm.r) < 0.12 + 0.1 * abs(sm.a)) { hh = -1e3; if (dot(N, up) > 0.6) N = up; }
      vec3 a = abs(N);
      vec3 ax = a.x > a.y && a.x > a.z ? vec3(sign(N.x), 0.0, 0.0) : a.y > a.z ? vec3(0.0, sign(N.y), 0.0) : vec3(0.0, 0.0, sign(N.z));
      if (dot(ax, N) > 0.86 && P.y < hh + 0.03) N = ax;
    #endif
      if (water) N = up;
      seedRng(gl_FragCoord.xy);
      vec3 o = P + N * (0.012 + dist * 0.0004);
    #ifndef PLANET
      if (water) o.y = max(o.y, 0.015);
    #else
      if (water) o = up * max(length(o), uR + 0.015);
    #endif
      vec3 T, Bt;
      basis(N, T, Bt);
      float day = uSpace > 0.5 ? smoothstep(-0.12, 0.35, dot(up, uKeyDir)) : 1.0;
      vec3 sum = vec3(0.0);
      if (!water && dist < 170.0) {
        for (int i = 0; i < SPP; i++) {
          float r1 = rnd() * 6.2831853, r2 = rnd();
          float s = sqrt(r2);
          vec3 rd = normalize(T * cos(r1) * s + Bt * sin(r1) * s + N * sqrt(1.0 - r2));
          float t; vec3 n; ivec2 cell;
          if (trace(o, rd, 24.0, RAY_STEPS, t, n, cell)) sum += shadeHit(o + rd * t, n, cell, HIT_SHADOW);
          else {
            vec3 sky = uSpace > 0.5 ? uAmbient * (0.10 + 0.9 * day) * uDim * (0.7 + 0.5 * max(dot(rd, up), 0.0)) : skyLod(vec3(rd.x, max(rd.y, 0.01), rd.z), 3.5) * 0.8 + uAmbient * 0.42 * uDim;
            sum += sky * (0.35 + 0.65 * smoothstep(-0.15, 0.35, dot(rd, up)));
          }
        }
        sum /= float(SPP);
      } else sum = uAmbient * (0.10 + 0.9 * day) * uDim * (0.6 + 0.4 * dot(N, up));
      // luz das explosões: raio até um ponto sorteado da bola de fogo
      for (int i = 0; i < NL; i++) {
        float m = max(uLightCol[i].x, max(uLightCol[i].y, uLightCol[i].z));
        if (m < 0.02) continue;
        vec3 q = normalize(vec3(rnd(), rnd(), rnd()) * 2.0 - 1.0 + 1e-4) * uLightRange[i] * 0.10;
        vec3 L = uLightPos[i] + q - P;
        float ld = length(L);
        L /= ld;
        float ndl = max(dot(N, L), 0.0);
        float k = ld / max(uLightRange[i], 1e-3);
        float att = 1.0 / (1.0 + k * k);
        if (m * att < 0.01) continue;
        float vis = ndl > 0.0 ? shadowRay(o, L, max(ld - uLightRange[i] * 0.12, 0.1), RAY_STEPS) : 0.0;
        sum += uLightCol[i] * att * (ndl * vis * 0.20 + 0.012);
      }
      float j = rnd();
      float sh = volTrans(P + N * 0.02, uKeyDir, j, 12) * cloudSh(P);
      if (dist < 90.0 && dot(N, uKeyDir) > 0.0) sh *= contact(P, N, j);
      gl_FragColor = vec4(min(sum, vec3(30.0)), sh);
      oGeo = vec4(N, dist);
    }
  `;

  // acúmulo no tempo: reencontra o ponto no quadro anterior e soma as amostras
  const TEMPORAL = /* glsl */ `
    layout(location = 1) out highp vec4 oGeo;
    uniform sampler2D tRaw;
    uniform sampler2D tGeo;
    uniform sampler2D tHist;
    uniform sampler2D tHGeo;   // normal e distância do quadro anterior; o sinal guarda nada
    uniform sampler2D uDepth;
    uniform mat4 uProjInv;
    uniform mat4 uCamWorld;
    uniform mat4 uPrevVP;
    uniform vec3 uPrevCam;
    uniform float uReset;
    uniform float uReact;
    varying vec2 vUv;
    void main() {
      ivec2 c = ivec2(gl_FragCoord.xy);
      vec4 raw = texelFetch(tRaw, c, 0);
      vec4 geo = texelFetch(tGeo, c, 0);
      oGeo = geo;
      gl_FragColor = raw;
      if (geo.w > 9e4) return;
      vec4 v = uProjInv * vec4(vUv * 2.0 - 1.0, 0.5, 1.0);
      vec3 P = uCamWorld[3].xyz + normalize(mat3(uCamWorld) * (v.xyz / v.w)) * geo.w;
      vec4 pc = uPrevVP * vec4(P, 1.0);
      vec2 pu = pc.xy / pc.w * 0.5 + 0.5;
      // média local do quadro atual: limita a história quando a luz muda de repente
      vec4 m1 = vec4(0.0), m2 = vec4(0.0);
      ivec2 mx = textureSize(tRaw, 0) - 1;
      for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
        vec4 s = texelFetch(tRaw, clamp(c + ivec2(x, y), ivec2(0), mx), 0);
        m1 += s; m2 += s * s;
      }
      m1 /= 25.0;
      vec4 sg = sqrt(max(m2 / 25.0 - m1 * m1, 0.0));
      if (uReset > 0.5 || pu.x < 0.0 || pu.y < 0.0 || pu.x > 1.0 || pu.y > 1.0) { gl_FragColor = mix(raw, m1, 0.7); return; }
      float pd = length(P - uPrevCam);
      vec2 sz = vec2(textureSize(tHist, 0));
      vec2 p = pu * sz - 0.5;
      ivec2 b = ivec2(floor(p));
      vec2 f = p - vec2(b);
      vec4 h = vec4(0.0);
      float ws = 0.0;
      for (int y = 0; y < 2; y++) for (int x = 0; x < 2; x++) {
        ivec2 q = clamp(b + ivec2(x, y), ivec2(0), mx);
        vec4 g = texelFetch(tHGeo, q, 0);
        float w = (x == 0 ? 1.0 - f.x : f.x) * (y == 0 ? 1.0 - f.y : f.y);
        w *= step(abs(g.w - pd), 0.02 * pd + 0.06) * step(0.7, dot(g.xyz, geo.xyz));
        h += texelFetch(tHist, q, 0) * w;
        ws += w;
      }
      if (ws < 0.02) { gl_FragColor = mix(raw, m1, 0.7); return; }
      h /= ws;
      float k = mix(2.6, 0.9, uReact);
      h = clamp(h, m1 - sg * k - 0.004, m1 + sg * k + 0.004);
      gl_FragColor = mix(h, raw, mix(0.055, 0.22, uReact));
    }
  `;

  const ATROUS = /* glsl */ `
    uniform sampler2D tIn;
    uniform sampler2D tGeo;
    uniform float uStep;
    void main() {
      ivec2 c = ivec2(gl_FragCoord.xy);
      vec4 g = texelFetch(tGeo, c, 0);
      vec4 v = texelFetch(tIn, c, 0);
      if (g.w > 9e4) { gl_FragColor = v; return; }
      ivec2 mx = textureSize(tIn, 0) - 1;
      vec4 s = v * 4.0;
      float ws = 4.0;
      float lc = dot(v.rgb, vec3(0.3, 0.6, 0.1));
      int st = int(uStep);
      float kz = 1.0 / (0.03 + 0.006 * g.w * uStep);
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
        if (x == 0 && y == 0) continue;
        ivec2 q = clamp(c + ivec2(x, y) * st, ivec2(0), mx);
        vec4 h = texelFetch(tGeo, q, 0);
        float nn = max(dot(h.xyz, g.xyz), 0.0);
        nn *= nn; nn *= nn; nn *= nn;
        vec4 t = texelFetch(tIn, q, 0);
        float w = (x == 0 || y == 0 ? 2.0 : 1.0) * nn * exp(-abs(h.w - g.w) * kz) * exp(-abs(dot(t.rgb, vec3(0.3, 0.6, 0.1)) - lc) / (0.25 * lc + 0.05));
        s += t * w;
        ws += w;
      }
      gl_FragColor = s / ws;
    }
  `;

  /** Luz indireta, luz das explosões e sombra da fumaça, em meia resolução. */
  class Lighting {
    constructor(renderer, sceneU, cam) {
      this.r = renderer;
      this.cam = cam; // uniforms de reconstrução compartilhados (profundidade, matrizes)
      this.sceneU = sceneU;
      this.w = 0;
      this.k = 0;
      this.reset = true;
      const mrt = () => new THREE.WebGLRenderTarget(2, 2, { count: 2, type: THREE.HalfFloatType, depthBuffer: false, magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter });
      const one = () => new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, depthBuffer: false, magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter });
      this.raw = mrt();
      this.hist = [mrt(), mrt()];
      this.at = [one(), one()];
      this.mT = B.pass(TEMPORAL, {
        tRaw: { value: this.raw.textures[0] }, tGeo: { value: this.raw.textures[1] }, tHist: { value: null }, tHGeo: { value: null },
        uProjInv: cam.uProjInv, uCamWorld: cam.uCamWorld, uPrevVP: cam.uPrevVP, uPrevCam: cam.uPrevCam, uReset: { value: 1 }, uReact: { value: 0 },
      });
      this.mA = B.pass(ATROUS, { tIn: { value: null }, tGeo: { value: this.raw.textures[1] }, uStep: { value: 1 } });
      this.out = { uGI: { value: null }, uGeo: { value: this.raw.textures[1] }, uGIK: { value: new THREE.Vector2(0.5, 0.5) } };
      this.mats = {};
    }
    /** gridU: uniforms do terreno (mapa ou planeta) */
    addWorld(id, gridU) {
      this.mats[id] = B.pass(GI_FRAG(id === 'globe'), Object.assign({}, this.sceneU, B.volU, gridU, this.cam), {
        defines: Object.assign({ SPP: 1, RAY_STEPS: 28, HIT_SHADOW: 0 }, id === 'globe' ? { PLANET: 1 } : {}),
      });
    }
    setQuality(q) {
      const d = q >= 2 ? { SPP: 3, RAY_STEPS: 44, HIT_SHADOW: 16 } : { SPP: 1, RAY_STEPS: 30, HIT_SHADOW: 10 };
      for (const k in this.mats) {
        Object.assign(this.mats[k].defines, d);
        if (k === 'globe') { this.mats[k].defines.RAY_STEPS = q >= 2 ? 18 : 12; this.mats[k].defines.HIT_SHADOW = q >= 2 ? 6 : 0; }
        this.mats[k].needsUpdate = true;
      }
    }
    setSize(iw, ih, scale) {
      const w = Math.max(2, Math.round(iw * scale)), h = Math.max(2, Math.round(ih * scale));
      this.out.uGIK.value.set(w / iw, h / ih);
      if (w === this.w && h === this.h) return;
      this.w = w; this.h = h;
      for (const t of [this.raw, ...this.hist, ...this.at]) t.setSize(w, h);
      this.reset = true;
    }
    render(id, react) {
      const R = this.r;
      const T = this.mT.uniforms;
      B.blit(R, this.mats[id], this.raw);
      const prev = this.hist[this.k];
      this.k ^= 1;
      const cur = this.hist[this.k];
      T.tHist.value = prev.textures[0];
      T.tHGeo.value = prev.textures[1];
      T.uReset.value = this.reset ? 1 : 0;
      T.uReact.value = react;
      this.reset = false;
      B.blit(R, this.mT, cur);
      const A = this.mA.uniforms;
      let src = cur.textures[0];
      for (let i = 0; i < 4; i++) {
        const dst = this.at[i & 1];
        A.tIn.value = src;
        A.uStep.value = 1 << i;
        B.blit(R, this.mA, dst);
        src = dst.texture;
      }
      this.out.uGI.value = src;
    }
  }
  B.Lighting = Lighting;
})();
