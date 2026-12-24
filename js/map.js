/* Mapa 3D do Brasil: estados extrudados (malha do IBGE), fronteiras, siglas impressas,
   oceano com graticulado (linha do Equador e Trópico de Capricórnio), céu estrelado,
   marcador do ponto escolhido e o "palco" de luzes/ondas que os efeitos controlam. */
(function () {
  'use strict';
  const B = (window.BFX = window.BFX || {});
  if (!window.THREE) return;
  const THREE = window.THREE;
  const NL = 4;

  const lin = (hex, k = 1) => {
    const c = new THREE.Color(hex);
    return new THREE.Vector3(c.r * k, c.g * k, c.b * k);
  };

  // ------------------------------------------------ GLSL compartilhado (luzes, ondas, marcador)
  const SCENE_GLSL = /* glsl */ `
    #define NL ${NL}
    uniform vec3 uLightPos[NL];
    uniform vec3 uLightCol[NL];
    uniform float uLightRange[NL];
    uniform vec4 uWave[NL];
    uniform vec3 uWaveCol[NL];
    uniform float uWaveWidth[NL];
    uniform vec4 uHeat;
    uniform vec3 uHeatCol;
    uniform vec4 uMarker;
    uniform vec3 uMarkerCol;
    uniform float uTime;
    uniform float uDim;
    uniform vec3 uAmbient;
    uniform vec3 uKeyDir;
    uniform vec3 uKeyCol;
    uniform vec3 uFogCol;
    uniform vec2 uFog;
    uniform float uLines;
    uniform float uMarkSea;
    ${B.ENV_GLSL}

    void sceneLights(vec3 p, vec3 n, vec3 V, float shine, out vec3 diff, out vec3 spec) {
      diff = vec3(0.0);
      spec = vec3(0.0);
      for (int i = 0; i < NL; i++) {
        vec3 d = uLightPos[i] - p;
        float dist = max(length(d), 1e-3);
        vec3 L = d / dist;
        float q = dist / max(uLightRange[i], 1e-3);
        float att = 1.0 / (1.0 + q * q);
        float lam = max(dot(n, L), 0.0) * 0.8 + 0.2;
        diff += uLightCol[i] * att * lam;
        vec3 H = normalize(L + V + vec3(0.0, 1e-4, 0.0));
        spec += uLightCol[i] * att * pow(max(dot(n, H), 0.0), shine);
      }
    }

    vec3 groundFx(vec2 xz) {
      vec3 acc = vec3(0.0);
      for (int i = 0; i < NL; i++) {
        vec4 w = uWave[i];
        if (w.w > 0.0) {
          float r = length(xz - w.xy);
          float x = (r - w.z) / max(uWaveWidth[i], 1e-3);
          // frente nítida por fora e rastro macio por dentro, quebrados por ruído
          float ring = x > 0.0 ? exp(-x * x * 3.5) : exp(-x * x * 0.55);
          float wake = smoothstep(0.0, max(w.z, 1e-3), r) * step(r, w.z) * 0.10;
          float br = 0.55 + 0.9 * N3(vec3(xz * 0.16, 0.3)).g;
          acc += uWaveCol[i] * w.w * (ring * 0.5 + wake) * br;
        }
      }
      if (uHeat.w > 0.0) {
        vec2 hd = (xz - uHeat.xy) / max(uHeat.z, 1e-3);
        acc += uHeatCol * uHeat.w * exp(-dot(hd, hd) * 2.0);
      }
      return acc;
    }

    vec3 markerFx(vec2 xz) {
      vec2 d = xz - uMarker.xy;
      float r = length(d);
      float aa = fwidth(r) * 1.2 + 0.004;
      if (uMarker.z <= 0.001) return vec3(0.0);
      float cd = uMarker.w;
      float pulse = 0.5 + 0.5 * sin(uTime * (3.0 + cd * 14.0));
      float R = mix(0.62, 0.26, cd);
      float ring = 1.0 - smoothstep(0.012, 0.032 + aa, abs(r - R));
      float ring2 = (1.0 - smoothstep(0.006, 0.018 + aa, abs(r - R * 0.45))) * 0.6;
      float ang = atan(d.y, d.x + 1e-5) + uTime * (0.8 + cd * 3.0);
      float arcs = (1.0 - smoothstep(0.01, 0.025 + aa, abs(r - R * 1.55))) * step(0.55, cos(ang * 3.0));
      float dotc = 1.0 - smoothstep(0.02, 0.05 + aa, r);
      float halo = exp(-r * r * 5.0) * 0.35 * (0.5 + 0.5 * pulse);
      return uMarkerCol * uMarker.z * (ring * (0.7 + 0.6 * pulse) + ring2 + arcs * 0.8 + dotc + halo);
    }
  `;

  // terreno em blocos: cada instância é uma coluna (caixa de base 0..1 em y)
  const VOXEL_VERT = /* glsl */ `
    invariant gl_Position;
    attribute float aState;
    attribute vec4 aEdge;
    attribute float aScorch;
    attribute vec4 aCol;
    varying vec3 vWorld;
    varying vec3 vNormal;
    varying float vState;
    varying vec4 vEdge;
    varying vec2 vCellUv;
    varying float vScorch;
    varying vec4 vCol;
    void main() {
      vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
      vWorld = w.xyz;
      vNormal = normalize(mat3(modelMatrix) * normal);
      vState = aState;
      vEdge = aEdge;
      vCellUv = position.xz + 0.5;
      vScorch = aScorch;
      vCol = aCol;
      gl_Position = projectionMatrix * viewMatrix * w;
    }
  `;

  // sem ray tracing (celulares): sombra curta e oclusão por amostras da textura de alturas
  const CHEAP_GLSL = /* glsl */ `
    float hAt(vec2 xz) {
      ivec2 c = ivec2(floor((xz - uMaskRect.xy) / uCell));
      if (c.x < 0 || c.y < 0 || c.x >= int(uGridN.x) || c.y >= int(uGridN.y)) return 0.0;
      return texelFetch(uHeight, c, 0).r;
    }
    float cheapShadow(vec3 p, vec3 n) {
      vec3 q = p + n * 0.05;
      float t = uCell * 0.4, s = 1.0;
      for (int i = 0; i < 11; i++) {
        vec3 x = q + uKeyDir * t;
        if (x.y > uMaxH) break;
        s = min(s, 0.5 + (x.y - hAt(x.xz)) * 5.0 / (0.25 + t));
        if (s <= 0.0) return 0.0;
        t *= 1.42;
      }
      return smoothstep(0.0, 1.0, clamp(s, 0.0, 1.0));
    }
    float cheapOcc(vec3 p) {
      float o = 0.0;
      for (int i = 0; i < 5; i++) {
        float a = float(i) * 1.2566 + 0.4;
        vec2 d = vec2(cos(a), sin(a)) * uCell * 3.0;
        o += clamp((hAt(p.xz + d) - p.y) / (uCell * 3.0), 0.0, 1.2);
      }
      return 1.0 / (1.0 + o * 0.6);
    }
  `;
  // chão molhado: poças, brilho e anéis de chuva
  const WET_GLSL = /* glsl */ `
    float hh2(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
    vec2 rainRipple(vec2 p) {
      vec2 g = vec2(0.0);
      for (int k = 0; k < 2; k++) {
        vec2 q = p * (k == 0 ? 5.0 : 7.7) + float(k) * 3.7;
        vec2 c = floor(q);
        float r0 = hh2(c + float(k) * 17.0);
        float t = fract(uTime * 1.3 + r0);
        vec2 o = fract(q) - 0.5 - (vec2(hh2(c + 3.1), hh2(c + 9.7)) - 0.5) * 0.4;
        float r = length(o);
        float w = sin((r - t * 0.45) * 60.0) * exp(-pow((r - t * 0.45) * 14.0, 2.0)) * (1.0 - t);
        g += o / max(r, 1e-3) * w;
      }
      return g * uWet;
    }
  `;

  const LAND_FRAG = () => SCENE_GLSL + B.RT_MAP_GLSL + B.RT_COMMON_GLSL + B.GI_READ_GLSL + CHEAP_GLSL + WET_GLSL + /* glsl */ `
    uniform float uHover;
    uniform float uSel;
    uniform vec3 uRim;
    uniform vec3 uHoverCol;
    uniform sampler2D uLabels;
    uniform vec4 uLabelRect;
    varying vec3 vWorld;
    varying vec3 vNormal;
    varying float vState;
    varying vec4 vEdge;
    varying vec2 vCellUv;
    varying float vScorch;
    varying vec4 vCol;

    void main() {
      vec3 n = normalize(vNormal);
      float fd = distance(vWorld, cameraPosition);
      vec3 V = (cameraPosition - vWorld) / fd;
      float top = step(0.5, n.y);
      vec2 cu = vCellUv;
      float px = max(fwidth(cu.x), fwidth(cu.y));         // células por pixel: some com o detalhe ao longe
      float near = 1.0 - smoothstep(0.10, 0.55, px);
      vec4 dist = vec4(cu.x, 1.0 - cu.x, cu.y, 1.0 - cu.y);

      vec3 base = vCol.rgb;
      float g0 = N3(vWorld * 2.3).b;
      float g1 = N3(vWorld * 0.55).a;
      float g2 = N3(vWorld * 0.13 + 0.3).g;
      base *= 0.55 + 0.42 * g1 + 0.36 * g2 + 0.22 * (g0 - 0.35) * near;

      vec3 nn = n;
      float ao = 1.0;
      if (top > 0.5) {
        // quina chanfrada: a borda do bloco pega luz
        vec4 e = (1.0 - smoothstep(0.0, 0.10, dist)) * near;
        nn = normalize(n + vec3(e.y - e.x, 0.0, e.w - e.z) * 0.32);
        // microrrelevo
        float h0 = N3(vWorld * 1.6).g;
        nn = normalize(nn + vec3(h0 - N3(vWorld * 1.6 + vec3(0.04, 0.0, 0.0)).g, 0.0, h0 - N3(vWorld * 1.6 + vec3(0.0, 0.0, 0.04)).g) * 1.6 * near);
        ao *= 1.0 - 0.18 * max(max(e.x, e.y), max(e.z, e.w));
      } else {
        // estratos de terra e rocha na parede do corte
        float st = N3(vec3(vWorld.x * 0.12, vWorld.y * 1.3, vWorld.z * 0.12)).g;
        float st2 = N3(vec3(vWorld.x * 0.5, vWorld.y * 4.1, vWorld.z * 0.5)).a;
        float dep = clamp((1.3 - vWorld.y) * 0.8, 0.0, 1.0);
        vec3 soil = mix(vec3(0.16, 0.085, 0.045), vec3(0.11, 0.095, 0.085), smoothstep(0.4, 0.65, st));
        base = mix(base, soil * (0.55 + 0.6 * st + 0.35 * st2), 0.35 + 0.6 * dep);
      }
      // chão queimado: fuligem com cinza clara nas falhas
      float ash = N3(vWorld * 0.9).r;
      base = mix(base, mix(vec3(0.010, 0.009, 0.008), vec3(0.06, 0.054, 0.05), smoothstep(0.55, 0.85, ash)), clamp(vScorch * 1.5 - (1.0 - ash) * 0.3, 0.0, 0.95));
      // neve e água
      float snow = uSnow * top * smoothstep(0.30, 0.52, g2 * 0.6 + g1 * 0.4 + 0.12) * (1.0 - vScorch * 0.8);
      base = mix(base, vec3(0.62, 0.67, 0.75), snow * 0.93);
      float pud = uWet * top * smoothstep(0.50, 0.60, N3(vec3(vWorld.xz * 0.35, 0.2)).g * 0.7 + g2 * 0.3);
      base *= 1.0 - 0.42 * uWet;

      float ndl = max(dot(nn, uKeyDir), 0.0);
      vec3 spec = vec3(0.0);
      vec3 col;
    #if RT > 0
      vec4 gi = giAt(n, fd);
      float sh = 0.0;
      if (ndl > 0.0) {
        vec2 j = vec2(ignT(gl_FragCoord.xy), ignT(gl_FragCoord.yx + 31.7));
        sh = gi.a * (uKeyCol.r + uKeyCol.g > 0.02 ? shadowRay(vWorld + n * 0.014, sunJit(j, 0.022), 60.0, SHADOW_STEPS) : 0.0);
      }
      col = base * (gi.rgb * ao + uKeyCol * ndl * sh * uDim);
    #else
      vec3 diff;
      sceneLights(vWorld, nn, V, 40.0, diff, spec);
      float sh = ndl > 0.0 ? cheapShadow(vWorld, n) : 0.0;
      ao *= top > 0.5 ? cheapOcc(vWorld + n * uCell * 0.5) : 0.45 + 0.55 * smoothstep(0.0, uCell * 3.0, vWorld.y - max(hAt(vWorld.xz + n.xz * uCell * 0.5), 0.0));
      col = base * ((uAmbient * (0.62 + 0.38 * nn.y) * ao + uKeyCol * ndl * sh) * uDim + diff * 0.2 * (0.35 + 0.65 * ao));
    #endif

      if (top > 0.5) {
        if (uWet > 0.01) {
          // reflexo traçado nas poças
          vec2 rp = pud > 0.02 ? rainRipple(vWorld.xz) * near : vec2(0.0);
          vec3 wn = normalize(mix(nn, vec3(0.0, 1.0, 0.0), pud) + vec3(rp.x, 0.0, rp.y) * 0.5);
          vec3 R = reflect(-V, wn);
          R.y = abs(R.y);
          vec3 rc = skyLod(R, mix(4.5, 0.5, pud));
        #if RT > 0
          float t; vec3 hn; ivec2 hc;
          if (pud > 0.05 && trace(vWorld + n * 0.02, R, 40.0, 28, t, hn, hc)) rc = shadeHit(vWorld + R * t, hn, hc, 0);
        #endif
          float F = 0.02 + 0.98 * pow(1.0 - max(dot(wn, V), 0.0), 5.0);
          col = mix(col, rc, F * uWet * (0.35 + 0.65 * pud));
          for (int i = 0; i < NL; i++) {
            vec3 L = uLightPos[i] - vWorld;
            float l = length(L);
            float q = l / max(uLightRange[i], 1e-3);
            col += uLightCol[i] / (1.0 + q * q) * pow(max(dot(wn, normalize(L / l + V)), 0.0), mix(40.0, 420.0, pud)) * 0.25 * uWet;
          }
        }
        // divisas (1) e litoral (2) desenhados na borda de cada bloco
        float wl = mix(0.13, 0.34, smoothstep(0.05, 0.5, px));
        vec4 on = (1.0 - smoothstep(wl * 0.45, wl, dist)) * step(0.5, vEdge) * (1.0 - step(1.5, vEdge));
        float bState = max(max(on.x, on.y), max(on.z, on.w));
        float lum = dot(uAmbient, vec3(0.33));
        vec3 line = mix(vec3(0.92, 0.9, 0.82) * (0.10 + 0.5 * lum), uRim * 0.5, uNight);
        col = mix(col, line, bState * 0.55 * (1.0 - 0.8 * vScorch) * uLines);
        vec2 luv = vec2((vWorld.x - uLabelRect.x) / uLabelRect.z, 1.0 - (vWorld.z - uLabelRect.y) / uLabelRect.w);
        float lab = texture2D(uLabels, luv).r * (1.0 - 0.85 * vScorch) * uLines;
        col = mix(col, mix(vec3(0.95, 0.93, 0.86) * (0.16 + 0.75 * lum), uRim * 0.55, uNight), lab * 0.5 * (0.4 + 0.6 * uDim));
        // luzes de cidade à noite
        if (uNight > 0.01) {
          vec2 cq = vWorld.xz * 9.0;
          vec2 ci = floor(cq);
          float hh = hh2(ci);
          float dotL = 1.0 - smoothstep(0.1, 0.42, length(fract(cq) - 0.5));
          float cN = mix(step(1.0 - vCol.a * 0.75, hh) * dotL * 1.9, vCol.a * vCol.a * 0.5, smoothstep(0.1, 0.5, px));
          col += mix(vec3(1.0, 0.50, 0.16), vec3(1.0, 0.78, 0.5), hh2(ci + 5.0)) * cN * uNight * (1.0 - vScorch) * uDim * 1.6;
        }
      }
      float hov = 1.0 - step(0.5, abs(vState - uHover));
      float sel = 1.0 - step(0.5, abs(vState - uSel));
      col += uHoverCol * (hov * 0.45 + sel * 0.10) * (0.4 + 0.6 * top) * (0.25 + 1.6 * dot(uAmbient, vec3(0.33)));
      col += groundFx(vWorld.xz) * (0.45 + 0.4 * top) * (0.35 + 0.65 * min(base * 5.0, vec3(1.0)));
      col += markerFx(vWorld.xz) * top;
      gl_FragColor = vec4(col, 1.0);
    }
  `;

  const SEA_POS = /* glsl */ `
    uniform vec2 uSeaC;
    uniform sampler2D uHalo;
    uniform vec4 uHaloRect;
    varying vec3 vWorld;
    varying vec2 vBase;
    varying float vCrest;
    vec3 seaVertex(vec3 pos) {
      vec2 xz = pos.xz + uSeaC;
      vBase = xz;
      float d = length(vec3(xz.x, 0.0, xz.y) - cameraPosition);
      vec3 s = seaDisp(xz, d);
      vec2 huv = vec2((xz.x - uHaloRect.x) / uHaloRect.z, 1.0 - (xz.y - uHaloRect.y) / uHaloRect.w);
      float near = min(textureLod(uHalo, huv, 0.0).r * 1.75, 1.0);
      s *= 1.0 - 0.7 * smoothstep(0.35, 0.85, near);
      vCrest = s.y;
      // ondas que as explosões empurram
      for (int i = 0; i < NL; i++) {
        vec4 w = uWave[i];
        if (w.w > 0.0) { float x = (length(xz - w.xy) - w.z) / max(uWaveWidth[i], 1e-3); s.y += exp(-x * x) * min(w.w, 2.5) * 0.10; }
      }
      return vec3(xz.x + s.x, s.y - 0.001, xz.y + s.z);
    }
  `;
  const OCEAN_VERT = () => '#define fwidth(x) 0.0\n' + SCENE_GLSL + B.OCEAN_V + SEA_POS + /* glsl */ `
    invariant gl_Position;
    void main() {
      vWorld = seaVertex(position);
      gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
    }
  `;
  const SEA_CUT = /* glsl */ `
    uniform vec4 uMaskRect;
    uniform sampler2D uLandMask;
    void seaCut(vec2 xz) {
      vec2 muv = (xz - uMaskRect.xy) / uMaskRect.zw;
      if (muv.x > 0.0 && muv.y > 0.0 && muv.x < 1.0 && muv.y < 1.0 && texture2D(uLandMask, muv).r > 0.5) discard;
    }
  `;
  const OCEAN_PRE = SEA_CUT + /* glsl */ `
    varying vec3 vWorld;
    void main() { seaCut(vWorld.xz); gl_FragColor = vec4(1.0); }
  `;

  const OCEAN_FRAG = () => SCENE_GLSL + B.RT_MAP_GLSL + B.RT_COMMON_GLSL + B.GI_READ_GLSL + CHEAP_GLSL + B.OCEAN_F + SEA_CUT.replace('uniform vec4 uMaskRect;', '') + WET_GLSL + /* glsl */ `
    uniform vec3 uGrid;
    uniform vec3 uGridHi;
    uniform vec3 uHaloCol;
    uniform sampler2D uHalo;
    uniform sampler2D uRefl;
    uniform vec4 uHaloRect;
    uniform vec4 uGeo2;   // lon0, lat0, kx * escala, escala
    varying vec3 vWorld;
    varying vec2 vBase;
    varying float vCrest;

    void main() {
      seaCut(vWorld.xz);
      vec2 xz = vBase;
      float rk = length(xz) / uGeo2.w;
      float fd = distance(vWorld, cameraPosition);
      vec3 V = (cameraPosition - vWorld) / fd;
      vec4 sl = seaSlope(xz);
      vec2 g = sl.xy;
      for (int i = 0; i < NL; i++) {
        vec4 w = uWave[i];
        if (w.w > 0.0) {
          vec2 q = xz - w.xy;
          float r = max(length(q), 1e-3);
          float x = (r - w.z) / max(uWaveWidth[i], 1e-3);
          g += q / r * (-2.0 * x) * exp(-x * x) / max(uWaveWidth[i], 0.2) * min(w.w, 2.5) * 0.10;
        }
      }
      if (uWet > 0.01) g += rainRipple(xz) * 0.22 * (1.0 - smoothstep(20.0, 60.0, fd));
      vec3 n = normalize(vec3(-g.x, 1.0, -g.y));
      if (dot(n, V) < 0.02) n = normalize(n + V * (0.04 - dot(n, V)));

      vec2 huv = vec2((xz.x - uHaloRect.x) / uHaloRect.z, 1.0 - (xz.y - uHaloRect.y) / uHaloRect.w);
      float halo = clamp(texture2D(uHalo, huv).r * 1.75, 0.0, 1.0);
      float bed = N3(vec3(xz * 0.05, 0.1)).g;
      float shelf = smoothstep(0.10, 0.92, halo * (0.62 + 0.76 * bed));
      float depth = mix(5.5, 0.10, pow(shelf, 0.62));

      float ndl = max(dot(n, uKeyDir), 0.0);
    #if RT > 0
      vec4 gi = giAt(vec3(0.0, 1.0, 0.0), fd);
      vec2 j = vec2(ignT(gl_FragCoord.xy), ignT(gl_FragCoord.yx + 31.7));
      float sh = gi.a * shadowRay(vec3(vWorld.x, max(vWorld.y, 0.0) + 0.01, vWorld.z), sunJit(j, 0.022), 60.0, SHADOW_STEPS);
      vec3 fire = max(gi.rgb - uAmbient * uDim, 0.0);
    #else
      vec3 diff; vec3 sp0;
      sceneLights(vWorld, n, V, 60.0, diff, sp0);
      float sh = cheapShadow(vWorld, vec3(0.0, 1.0, 0.0));
      vec3 fire = diff * 0.2;
    #endif
      vec3 sunW = uKeyCol * max(uKeyDir.y, 0.05) * uDim;
      vec3 skyW = uAmbient * uDim;

      // --- o que vem de dentro da água: fundo visto por refração + espalhamento
      vec3 T2 = refract(-V, n, 0.752);
      float path = depth / max(-T2.y, 0.25);
      vec2 bx = xz + T2.xz * path * 0.55;
      vec3 ext = vec3(1.25, 0.30, 0.20) * 1.5;
      float ca = N3(vec3(bx * 0.75 + g * 0.6, uTime * 0.09)).r;
      float cb = N3(vec3(bx * 0.75 * 1.3 - g * 0.6 + 0.4, uTime * 0.11)).r;
      float caust = 0.45 + 3.2 * pow(max(1.0 - abs(ca - cb) * 5.0, 0.0), 3.0) * exp(-depth * 0.7);
      vec3 sand = mix(vec3(0.34, 0.27, 0.17), vec3(0.09, 0.115, 0.07), smoothstep(0.42, 0.62, N3(vec3(bx * 0.16, 0.6)).g));
      vec3 bott = sand * (0.75 + 0.5 * N3(vec3(bx * 1.4, 0.2)).b) * (sunW * sh * caust * exp(-ext * depth) + skyW * exp(-ext * depth * 0.6) + fire * exp(-ext * depth));
      vec3 scat = mix(vec3(0.0022, 0.0165, 0.036), vec3(0.012, 0.085, 0.080), clamp(shelf * 0.95 + uSea * 0.05, 0.0, 1.0));
      vec3 inL = sunW * (0.30 + 0.70 * sh) * 1.15 + skyW * 1.1 + fire * 1.2;
      vec3 body = bott * exp(-ext * path) + scat * inL * (1.0 - exp(-ext.gbb * path));
      // luz do sol atravessando a crista
      float back = pow(max(dot(V, normalize(vec3(-uKeyDir.x, 0.15, -uKeyDir.z))), 0.0), 3.0);
      body += vec3(0.012, 0.115, 0.092) * uKeyCol * uDim * sh * (back * 1.5 + 0.05) * clamp((vCrest - 0.02) * 6.0, 0.0, 1.0);

      // --- reflexo traçado
      vec3 R = reflect(-V, n);
      if (R.y < 0.015) R = normalize(vec3(R.x, 0.015 + abs(R.y) * 0.5, R.z));
      float rough = sqrt(clamp(sl.w * 0.55 + 0.0004, 0.0, 0.25));
      vec3 rc = skyLod(normalize(vec3(R.x, R.y + rough * 0.35, R.z)), clamp(rough * 11.0, 0.0, 5.0));
    #if RT > 0
      float t; vec3 hn; ivec2 hc;
      if (fd < 190.0 && trace(vec3(vWorld.x, max(vWorld.y, 0.0) + 0.02, vWorld.z), R, 70.0, REFL_STEPS, t, hn, hc)) rc = shadeHit(vWorld + R * t, hn, hc, REFL_SHADOW);
      vec2 suv = gl_FragCoord.xy * uGIK / vec2(textureSize(uGI, 0));
      vec4 vr = texture2D(uRefl, clamp(suv + n.xz * vec2(0.10, 0.16) * (1.0 - smoothstep(20.0, 140.0, fd) * 0.7), 0.002, 0.998));
      rc = rc * (1.0 - vr.a) + vr.rgb;
    #endif
      float ndv = max(dot(n, V), 0.0);
      float F = 0.02 + 0.98 * pow(1.0 - ndv, 5.0) / (1.0 + rough * 6.0);
      vec3 col = mix(body, rc, clamp(F, 0.0, 1.0));

      // brilho do sol e das explosões na superfície
      float al = clamp(sqrt(0.0007 + sl.w * 0.85), 0.026, 0.5);
      vec3 H = normalize(uKeyDir + V);
      float Fh = 0.02 + 0.98 * pow(1.0 - max(dot(V, H), 0.0), 5.0);
      col += uKeyCol * 3.14159 * min(ggx(n, H, V, uKeyDir, al), 60.0) * Fh * sh * uDim * (1.0 - 0.55 * uNight);
      for (int i = 0; i < NL; i++) {
        float m = max(uLightCol[i].x, max(uLightCol[i].y, uLightCol[i].z));
        if (m < 0.05) continue;
        vec3 L = uLightPos[i] - vWorld;
        float l = length(L);
        L /= l;
        float q = l / max(uLightRange[i], 1e-3);
        vec3 h2 = normalize(L + V);
        float a2 = clamp(al + uLightRange[i] * 0.05 / l, 0.03, 0.6);
        col += uLightCol[i] / (1.0 + q * q) * min(ggx(n, h2, V, L, a2), 12.0) * (0.02 + 0.98 * pow(1.0 - max(dot(V, h2), 0.0), 5.0)) * 0.8;
      }

      // --- espuma: cristas que dobram + rebentação na praia
      float f1 = N3(vec3(xz * 0.42 + g * 0.25, uTime * 0.03)).r;
      float f2 = N3(vec3(xz * 1.35, uTime * 0.05 + 0.5)).b;
      float tex = f1 * 0.55 + f2 * 0.45;
      float foam = smoothstep(0.30, 0.72, sl.z * 1.25 + tex - 0.62) * smoothstep(0.02, 0.25, sl.z);
      float edge = halo - 0.04 + 0.05 * sin(uTime * 0.55 + bed * 22.0) + vCrest * 0.5;
      float surf = smoothstep(0.78, 0.96, edge) * smoothstep(0.44, 0.66, tex + smoothstep(0.86, 1.0, edge) * 0.2);
      float line2 = smoothstep(0.035, 0.0, abs(edge - 0.72 - 0.05 * sin(uTime * 0.23 + bed * 30.0))) * smoothstep(0.5, 0.62, tex) * 0.6;
      foam = clamp(foam + surf * 0.9 + line2, 0.0, 1.0);
      vec3 fc = vec3(0.70, 0.76, 0.78) * (skyW * 1.05 + uKeyCol * uDim * (0.25 + 0.75 * ndl) * sh + fire) * (0.72 + 0.5 * f2);
      col = mix(col, fc, foam * 0.88);

      vec2 ll = vec2(xz.x / uGeo2.z + uGeo2.x, -xz.y / uGeo2.w + uGeo2.y);
      vec2 fw = fwidth(ll) * 1.25;
      float eq = 1.0 - smoothstep(0.0, fw.y * 1.6, abs(ll.y));
      float trop = (1.0 - smoothstep(0.0, fw.y * 1.6, abs(ll.y + 23.44))) * step(0.45, fract(ll.x * 0.6));
      col += uGridHi * (eq + trop) * 0.5 * (1.0 - smoothstep(22.0, 75.0, rk)) * (0.35 + 0.65 * uDim) * uLines;
      col += uHaloCol * halo * uNight * 0.10 * uDim * uLines;
      col += groundFx(xz) * (0.05 + 0.35 * F + 0.18 * shelf + 0.3 * foam);
      col += markerFx(xz) * uMarkSea;
      gl_FragColor = vec4(col, 1.0);
    }
  `;

  const STAR_VERT = /* glsl */ `
    attribute float aSize;
    attribute float aSeed;
    uniform float uTime;
    uniform float uPR;
    varying float vTw;
    void main() {
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      gl_Position = projectionMatrix * mv;
      gl_PointSize = aSize * uPR;
      vTw = 0.55 + 0.45 * sin(uTime * (0.4 + aSeed * 1.8) + aSeed * 50.0);
    }
  `;
  const STAR_FRAG = /* glsl */ `
    uniform vec3 uStarCol;
    uniform float uDim;
    uniform float uStarK;
    varying float vTw;
    void main() {
      float d = length(gl_PointCoord - 0.5);
      float a = 1.0 - smoothstep(0.1, 0.5, d);
      gl_FragColor = vec4(uStarCol * a * vTw * (0.4 + 0.6 * uDim) * uStarK, 0.0);
    }
  `;

  function makeSceneUniforms() {
    const v3s = () => Array.from({ length: NL }, () => new THREE.Vector3());
    const u = {
      uLightPos: { value: v3s() },
      uLightCol: { value: v3s() },
      uLightRange: { value: new Array(NL).fill(1) },
      uWave: { value: Array.from({ length: NL }, () => new THREE.Vector4()) },
      uWaveCol: { value: v3s() },
      uWaveWidth: { value: new Array(NL).fill(1) },
      uHeat: { value: new THREE.Vector4() },
      uHeatCol: { value: new THREE.Vector3() },
      uMarker: { value: new THREE.Vector4(0, 0, 0, 0) },
      uMarkerCol: { value: lin('#45c7b5', 2.2) },
      uTime: { value: 0 },
      uDim: { value: 1 },
      uAmbient: { value: new THREE.Vector3(0.62, 0.7, 0.86) },
      uKeyDir: { value: new THREE.Vector3(-0.35, 1, 0.3).normalize() },
      uKeyCol: { value: new THREE.Vector3(0.95, 1.0, 1.12) },
      uFogCol: { value: lin('#05090e') },
      uFog: { value: new THREE.Vector2(75, 190) },
      uLines: { value: 1 },
      uMarkSea: { value: 1 },
    };
    Object.assign(u, B.envUniforms());
    B.sceneU = u; // partículas e peças leem o sol e o céu daqui
    return u;
  }

  /** O palco que os efeitos controlam: 4 luzes pontuais, 4 ondas no chão, calor e escurecimento. */
  class Stage {
    constructor(u) {
      this.u = u;
      this.lights = Array.from({ length: NL }, () => ({ pos: new THREE.Vector3(), col: new THREE.Vector3(), range: 5 }));
      this.waves = Array.from({ length: NL }, () => ({ x: 0, z: 0, r: 0, s: 0, w: 0.5, col: new THREE.Vector3() }));
      this.heat = { x: 0, z: 0, r: 1, s: 0, col: new THREE.Vector3() };
      this.dim = 1;
      this.gain = 1;
    }
    light(i, pos, color, intensity, range) {
      const l = this.lights[i];
      l.pos.copy(pos);
      l.col.copy(color).multiplyScalar(Math.max(0, intensity));
      l.range = range;
    }
    wave(i, x, z, r, s, w, color) {
      const q = this.waves[i];
      q.x = x; q.z = z; q.r = r; q.s = Math.max(0, s); q.w = w;
      q.col.copy(color);
    }
    setHeat(x, z, r, s, color) {
      const h = this.heat;
      h.x = x; h.z = z; h.r = r; h.s = Math.max(0, s);
      h.col.copy(color);
    }
    reset() {
      for (const l of this.lights) l.col.set(0, 0, 0);
      for (const w of this.waves) w.s = 0;
      this.heat.s = 0;
      this.dim = 1;
    }
    apply() {
      const u = this.u;
      for (let i = 0; i < NL; i++) {
        const l = this.lights[i];
        u.uLightPos.value[i].copy(l.pos);
        u.uLightCol.value[i].copy(l.col).multiplyScalar(this.gain);
        u.uLightRange.value[i] = l.range;
        const w = this.waves[i];
        u.uWave.value[i].set(w.x, w.z, w.r, w.s);
        u.uWaveCol.value[i].copy(w.col);
        u.uWaveWidth.value[i] = w.w;
      }
      const h = this.heat;
      u.uHeat.value.set(h.x, h.z, h.r, h.s);
      u.uHeatCol.value.copy(h.col);
      u.uDim.value = this.dim;
    }
  }

  function pip(ring, x, z) {
    let c = false;
    const n = ring.length / 2;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = ring[i * 2];
      const zi = ring[i * 2 + 1];
      const xj = ring[j * 2];
      const zj = ring[j * 2 + 1];
      if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
    }
    return c;
  }

  class BrazilMap {
    constructor(geo, sceneU, opts = {}) {
      this.geo = geo;
      this.u = sceneU;
      this.S = opts.scale || 2;   // unidades por grau
      this.H = 1.3;               // altura base da terra (blocos)
      this.gfx = opts.gfx;        // motor de imagem (luz traçada, reflexos)
      this.rt = 0;
      this.FLOOR = 10;            // as colunas descem até aqui: crateras podem passar do nível do mar
      this.DEEP = -9;             // fundo máximo de uma cratera
      this.lon0 = geo.center[0];
      this.lat0 = geo.center[1];
      this.kx = Math.cos((this.lat0 * Math.PI) / 180);
      this.group = new THREE.Group();
      this.labelRes = opts.labelRes || 2048;
      this._prepare();
      this.labelTex = this._labelTexture();
      this._buildVoxels(opts.cell || 0.34, opts.debris || 1600);
      this._buildOcean();
      this.u.uFog.value.set(75 * this.S, 190 * this.S);
      this._buildStars(opts.starCount || 1400);
      this.beam = new B.parts.Beam({ order: 6 });
      this.group.add(this.beam.mesh);
    }

    px(lon) { return (lon - this.lon0) * this.kx * this.S; }
    pz(lat) { return -(lat - this.lat0) * this.S; }
    lonOf(x) { return x / (this.kx * this.S) + this.lon0; }
    latOf(z) { return -z / this.S + this.lat0; }

    _prepare() {
      const g = this.geo;
      this.minX = this.px(g.bbox[0]);
      this.maxX = this.px(g.bbox[2]);
      this.minZ = this.pz(g.bbox[3]);
      this.maxZ = this.pz(g.bbox[1]);
      this.states = g.states.map((s) => {
        const rings = [];
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        for (const poly of s.polys) {
          const outer = poly[0];
          const ring = new Float32Array(outer.length);
          for (let k = 0; k < outer.length; k += 2) {
            const x = this.px(outer[k]);
            const z = this.pz(outer[k + 1]);
            ring[k] = x;
            ring[k + 1] = z;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (z < minZ) minZ = z;
            if (z > maxZ) maxZ = z;
          }
          rings.push(ring);
        }
        return {
          uf: s.uf, nome: s.nome, regiao: s.regiao, area: s.area, rings, minX, maxX, minZ, maxZ,
          lx: this.px(s.label[0]), lz: this.pz(s.label[1]), labelR: s.labelR * this.S,
        };
      });
    }

    _labelTexture() {
      const N = this.labelRes;
      const pad = 1;
      const minX = this.minX - pad;
      const minZ = this.minZ - pad;
      const size = Math.max(this.maxX - this.minX, this.maxZ - this.minZ) + pad * 2;
      this.labelRect = new THREE.Vector4(minX, minZ, size, size);
      const c = document.createElement('canvas');
      c.width = c.height = N;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, N, N);
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const toPx = (w) => (w / size) * N;
      for (const s of this.states) {
        const fsW = Math.min(1.15 * this.S, Math.max(0.26 * this.S, s.labelR * 0.62));
        const x = toPx(s.lx - minX);
        const y = toPx(s.lz - minZ);
        ctx.font = `700 ${Math.round(toPx(fsW))}px "Big Shoulders Display", "Arial Narrow", sans-serif`;
        if ('letterSpacing' in ctx) ctx.letterSpacing = `${Math.round(toPx(fsW) * 0.08)}px`;
        ctx.globalAlpha = 1;
        ctx.fillText(s.uf, x, y);
        if (s.labelR > 1.3 * this.S) {
          const small = Math.max(0.2, fsW * 0.3);
          ctx.font = `500 ${Math.round(toPx(small))}px "JetBrains Mono", ui-monospace, monospace`;
          if ('letterSpacing' in ctx) ctx.letterSpacing = `${Math.round(toPx(small) * 0.18)}px`;
          ctx.globalAlpha = 0.55;
          ctx.fillText(s.nome.toUpperCase(), x, y + toPx(fsW * 0.72));
        }
      }
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.NoColorSpace;
      t.anisotropy = 4;
      return t;
    }

    _haloTexture() {
      const N = 512;
      const pad = 12 * this.S;
      const minX = this.minX - pad;
      const minZ = this.minZ - pad;
      const size = Math.max(this.maxX - this.minX, this.maxZ - this.minZ) + pad * 2;
      this.haloRect = new THREE.Vector4(minX, minZ, size, size);
      const mask = document.createElement('canvas');
      mask.width = mask.height = N;
      const m = mask.getContext('2d');
      m.fillStyle = '#fff';
      for (const s of this.states) {
        for (const ring of s.rings) {
          m.beginPath();
          for (let k = 0; k < ring.length; k += 2) {
            const x = ((ring[k] - minX) / size) * N;
            const y = ((ring[k + 1] - minZ) / size) * N;
            if (k === 0) m.moveTo(x, y);
            else m.lineTo(x, y);
          }
          m.closePath();
          m.fill();
        }
      }
      const shrink = (w) => {
        const c = document.createElement('canvas');
        c.width = c.height = w;
        const x = c.getContext('2d');
        x.imageSmoothingEnabled = true;
        x.imageSmoothingQuality = 'high';
        x.drawImage(mask, 0, 0, w, w);
        return c;
      };
      const mid = shrink(96);
      const tiny = shrink(28);
      const out = document.createElement('canvas');
      out.width = out.height = N;
      const o = out.getContext('2d');
      o.imageSmoothingEnabled = true;
      o.imageSmoothingQuality = 'high';
      o.fillStyle = '#000';
      o.fillRect(0, 0, N, N);
      o.globalCompositeOperation = 'lighter';
      o.globalAlpha = 0.55;
      o.drawImage(mid, 0, 0, N, N);
      o.globalAlpha = 0.5;
      o.drawImage(tiny, 0, 0, N, N);
      const t = new THREE.CanvasTexture(out);
      t.colorSpace = THREE.NoColorSpace;
      return t;
    }

    _buildOcean() {
      this.haloTex = this._haloTexture();
      this.sea = new B.Ocean(this.gfx.r, { n: B.lowEnd ? 128 : 256 });
      this.oceanU = Object.assign({}, this.u, this.heightU, this.gfx.light.out, this.gfx.reflU, this.sea.u, {
        uSeaC: { value: new THREE.Vector2() },
        uGrid: { value: lin('#2c6f78', 0.05) },
        uGridHi: { value: lin('#ffae42', 0.07) },
        uHaloCol: { value: lin('#27a597', 0.55) },
        uHalo: { value: this.haloTex },
        uHaloRect: { value: this.haloRect },
        uGeo2: { value: new THREE.Vector4(this.lon0, this.lat0, this.kx * this.S, this.S) },
        uLandMask: { value: this.landMask },
      });
      const g = B.lowEnd ? B.oceanGrid(90, 160, 0.6, 1500) : B.oceanGrid(300, 520, 0.35, 1500);
      this.ocean = new THREE.Mesh(g, new THREE.ShaderMaterial({
        uniforms: this.oceanU, vertexShader: OCEAN_VERT(), fragmentShader: OCEAN_FRAG(), defines: { ...this.defs },
      }));
      this.ocean.frustumCulled = false;
      const pre = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: this.oceanU, vertexShader: OCEAN_VERT(), fragmentShader: OCEAN_PRE, colorWrite: false }));
      pre.frustumCulled = false;
      pre.layers.set(2);
      this.ocean.add(pre);
      this.group.add(this.ocean);
    }

    _buildStars(n) {
      const pos = new Float32Array(n * 3);
      const size = new Float32Array(n);
      const seed = new Float32Array(n);
      const r = B.util.rng(20260927);
      for (let i = 0; i < n; i++) {
        const el = Math.asin(0.05 + 0.95 * r());
        const th = r() * Math.PI * 2;
        const R = 330 * this.S;
        pos[i * 3] = Math.cos(el) * Math.cos(th) * R;
        pos[i * 3 + 1] = Math.sin(el) * R;
        pos[i * 3 + 2] = Math.cos(el) * Math.sin(th) * R;
        size[i] = 0.8 + Math.pow(r(), 5) * 2.6;
        seed[i] = r();
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
      g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
      this.starU = {
        uTime: this.u.uTime,
        uDim: this.u.uDim,
        uStarK: this.u.uStarK,
        uPR: { value: 1 },
        uStarCol: { value: new THREE.Vector3(0.75, 0.85, 1.0) },
      };
      this.stars = new THREE.Points(g, new THREE.ShaderMaterial({
        uniforms: this.starU,
        vertexShader: STAR_VERT,
        fragmentShader: STAR_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.CustomBlending,
        blendEquation: THREE.AddEquation,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneMinusSrcAlphaFactor,
      }));
      this.stars.frustumCulled = false;
      this.group.add(this.stars);
    }

    _buildVoxels(c, debrisMax) {
      this._m = new THREE.Matrix4();
      this._q = new THREE.Quaternion();
      this._p = new THREE.Vector3();
      this._s = new THREE.Vector3();
      this._col = new THREE.Color();
      const pad = c * 2;
      const x0 = this.minX - pad;
      const z0 = this.minZ - pad;
      const nx = Math.ceil((this.maxX - this.minX + pad * 2) / c);
      const nz = Math.ceil((this.maxZ - this.minZ + pad * 2) / c);
      const grid = new Int16Array(nx * nz).fill(-1);
      for (let j = 0; j < nz; j++) {
        for (let i = 0; i < nx; i++) grid[j * nx + i] = this.pick(x0 + (i + 0.5) * c, z0 + (j + 0.5) * c);
      }
      const cells = [];
      const index = new Int32Array(nx * nz).fill(-1);
      const fbm = B.noiseUtil.fbm;
      for (let j = 0; j < nz; j++) {
        for (let i = 0; i < nx; i++) {
          const s = grid[j * nx + i];
          if (s < 0) continue;
          const x = x0 + (i + 0.5) * c;
          const z = z0 + (j + 0.5) * c;
          const n = fbm(x * 0.045 + 50, z * 0.045 + 50, 4096, 7, 4);
          const b = B.biome(this.latOf(z), this.lonOf(x), {});
          const step = c * 0.5;
          const relief = Math.round((Math.max(0, n - 0.42) * 0.9 + b.h * 0.95) / step) * step;
          index[j * nx + i] = cells.length;
          cells.push({ i, j, x, z, s, base: this.H + relief, b });
        }
      }
      const N = cells.length;
      const box = new THREE.BoxGeometry(1, 1, 1);
      box.translate(0, 0.5, 0);
      const aState = new Float32Array(N);
      const aEdge = new Float32Array(N * 4);
      const aScorch = new Float32Array(N);
      const aCol = new Float32Array(N * 4);
      const flag = (i, j, s) => {
        if (i < 0 || j < 0 || i >= nx || j >= nz) return 2;
        const o = grid[j * nx + i];
        return o < 0 ? 2 : o !== s ? 1 : 0;
      };
      cells.forEach((q, k) => {
        aState[k] = q.s;
        const jit = 0.86 + 0.28 * ((Math.sin(q.i * 12.9898 + q.j * 78.233) * 43758.5453) % 1 + 1) % 1;
        // cidades: aglomerados de ruído, mais densos perto do litoral
        const cn = fbm(q.x * 0.21 + 200, q.z * 0.21 + 90, 4096, 31, 3);
        const coast = this._nearSea(grid, nx, nz, q.i, q.j, Math.round(2.6 / c)) ? 0.16 : 0;
        aCol.set([q.b.r * jit, q.b.g * jit, q.b.b * jit, q.b.city * Math.min(1, Math.max(0, (cn + coast - 0.62) * 5.0))], k * 4);
        aEdge[k * 4] = flag(q.i - 1, q.j, q.s);
        aEdge[k * 4 + 1] = flag(q.i + 1, q.j, q.s);
        aEdge[k * 4 + 2] = flag(q.i, q.j - 1, q.s);
        aEdge[k * 4 + 3] = flag(q.i, q.j + 1, q.s);
      });
      box.setAttribute('aState', new THREE.InstancedBufferAttribute(aState, 1));
      box.setAttribute('aEdge', new THREE.InstancedBufferAttribute(aEdge, 4));
      const scorchAttr = new THREE.InstancedBufferAttribute(aScorch, 1);
      scorchAttr.setUsage(THREE.DynamicDrawUsage);
      box.setAttribute('aScorch', scorchAttr);
      box.setAttribute('aCol', new THREE.InstancedBufferAttribute(aCol, 4));
      // alturas das colunas numa textura (sombras e oclusão no shader); mar = 0
      const hd = new Float32Array(nx * nz);
      this.heightTex = new THREE.DataTexture(hd, nx, nz, THREE.RedFormat, THREE.FloatType);
      this.heightTex.magFilter = this.heightTex.minFilter = THREE.NearestFilter;
      const cs = B.coarseHeights(hd, nx, nz);
      this.coarse = cs;
      this.coarseTex = new THREE.DataTexture(cs.d, cs.w, cs.h, THREE.RedFormat, THREE.FloatType);
      this.coarseTex.magFilter = this.coarseTex.minFilter = THREE.NearestFilter;
      const ad = new Uint8Array(nx * nz * 4);
      this.albTex = new THREE.DataTexture(ad, nx, nz, THREE.RGBAFormat);
      this.albTex.magFilter = this.albTex.minFilter = THREE.NearestFilter;
      cells.forEach((q, k) => {
        const o = (q.j * nx + q.i) * 4;
        for (let e = 0; e < 3; e++) ad[o + e] = Math.min(255, Math.sqrt(aCol[k * 4 + e] * 0.93) * 255);
      });
      this.heightU = {
        uHeight: { value: this.heightTex }, uHCoarse: { value: this.coarseTex }, uAlbTex: { value: this.albTex },
        uMaskRect: { value: new THREE.Vector4(x0, z0, nx * c, nz * c) }, uCell: { value: c }, uMaxH: { value: 6 }, uGridN: { value: new THREE.Vector2(nx, nz) },
      };
      const gx = this.gfx;
      this.landU = Object.assign({}, this.u, this.heightU, gx.light.out, {
        uHover: { value: -1 },
        uSel: { value: -1 },
        uRim: { value: lin('#45c7b5', 1.0) },
        uHoverCol: { value: lin('#5fd8c6', 0.3) },
        uLabels: { value: this.labelTex },
        uLabelRect: { value: this.labelRect },
      });
      this.defs = { RT: 0, SHADOW_STEPS: 48, REFL_STEPS: 40, REFL_SHADOW: 0 };
      const mat = new THREE.ShaderMaterial({ uniforms: this.landU, vertexShader: VOXEL_VERT, fragmentShader: LAND_FRAG(), defines: { ...this.defs } });
      this.land = new THREE.InstancedMesh(box, mat, N);
      this.land.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.land.frustumCulled = false;
      this.vox = { c, x0, z0, nx, nz, grid, index, cells, top: new Float32Array(N), scorch: aScorch, scorchAttr, col: aCol, blasts: [] };
      for (let k = 0; k < N; k++) this.vox.top[k] = cells[k].base;
      this._writeColumns(null);
      B.parts.depthPrepass(this.land);
      this.group.add(this.land);

      const md = new Uint8Array(nx * nz * 4);
      for (let k = 0; k < nx * nz; k++) if (index[k] >= 0) md[k * 4] = 255;
      this.landMask = new THREE.DataTexture(md, nx, nz, THREE.RGBAFormat);
      this.landMask.magFilter = THREE.NearestFilter;
      this.landMask.minFilter = THREE.NearestFilter;
      this.landMask.needsUpdate = true;

      // blocos voadores (reaproveitados em anel)
      this.debris = new B.parts.DebrisField(this.u, debrisMax);
      this.debrisMesh = this.debris.mesh;
      this.group.add(this.debrisMesh);
      this.history = [];
      this.innerLines = null;
      this.coastLines = null;
    }

    _nearSea(grid, nx, nz, i, j, d) {
      for (const [a, b] of [[d, 0], [-d, 0], [0, d], [0, -d]]) {
        const x = i + a, y = j + b;
        if (x < 0 || y < 0 || x >= nx || y >= nz || grid[y * nx + x] < 0) return true;
      }
      return false;
    }

    _writeColumns(list) {
      const v = this.vox;
      const m = this._m;
      const ids = list || v.cells.keys();
      for (const k of ids) {
        const q = v.cells[k];
        const h = Math.max(0.03, v.top[k] + this.FLOOR);
        m.makeScale(v.c, h, v.c);
        m.setPosition(q.x, -this.FLOOR, q.z);
        this.land.setMatrixAt(k, m);
      }
      this.land.instanceMatrix.needsUpdate = true;
      const hd = this.heightTex.image.data;
      let mx = list ? this.heightU.uMaxH.value : 0;
      for (const k of list || v.cells.keys()) {
        const q = v.cells[k];
        hd[q.j * v.nx + q.i] = v.top[k];
        if (v.top[k] > mx) mx = v.top[k];
      }
      this.heightU.uMaxH.value = mx + 0.1;
      this.heightTex.needsUpdate = true;
      B.coarseHeights(hd, v.nx, v.nz, this.coarse.d);
      this.coarseTex.needsUpdate = true;
      const ad = this.albTex.image.data;
      for (const k of list || v.cells.keys()) { const q = v.cells[k]; ad[(q.j * v.nx + q.i) * 4 + 3] = Math.min(255, v.scorch[k] * 255); }
      this.albTex.needsUpdate = true;
    }

    /** altura do chão (topo dos blocos) em (x, z); 0 no mar */
    groundAt(x, z) {
      const v = this.vox;
      const i = Math.floor((x - v.x0) / v.c);
      const j = Math.floor((z - v.z0) / v.c);
      if (i < 0 || j < 0 || i >= v.nx || j >= v.nz) return 0;
      const k = v.index[j * v.nx + i];
      return k < 0 ? 0 : v.top[k];
    }

    /** nível de ray tracing: 0 desligado, 1 ligado, 2 ultra */
    setRT(q) {
      if (q === this.rt) return;
      this.rt = q;
      const d = { RT: q, SHADOW_STEPS: q >= 2 ? 80 : 52, REFL_STEPS: q >= 2 ? 90 : 46, REFL_SHADOW: q >= 2 ? 20 : 0 };
      for (const m of [this.land, this.ocean]) { Object.assign(m.material.defines, d); m.material.needsUpdate = true; }
    }
    /** a malha do mar acompanha a câmera (mais fina onde se olha) */
    sync(camera, target) {
      const c = this.oceanU.uSeaC.value;
      const h = Math.max(camera.position.y, 0.5);
      const k = Math.min(1, h / 60);
      c.set(camera.position.x + (target.x - camera.position.x) * (0.55 - 0.2 * k), camera.position.z + (target.z - camera.position.z) * (0.55 - 0.2 * k));
    }

    /** altura original do chão (antes das crateras) */
    baseAt(x, z) {
      const v = this.vox;
      const i = Math.floor((x - v.x0) / v.c);
      const j = Math.floor((z - v.z0) / v.c);
      const k = i < 0 || j < 0 || i >= v.nx || j >= v.nz ? -1 : v.index[j * v.nx + i];
      return k < 0 ? 0 : v.cells[k].base;
    }

    /** Abre uma cratera em (x, z). k = intensidade artística; t0 = tempo da tomada na detonação.
        opts.pull = ponto que suga os blocos (buraco negro); opts.instant = aplica já, sem destroços
        (usado ao refazer crateras salvas). Profundidade e raio são só visuais.
        Devolve a profundidade no centro, em blocos abaixo do chão original. */
    blast(x, z, k, t0, rng, opts = {}) {
      if (k <= 0.02) return 0;
      const v = this.vox;
      const R = opts.R || (1.1 + 2.1 * k) * (this.S / 2) * 1.25;
      const D = opts.D || 0.4 + 0.9 * k;
      const rr = Math.ceil((R * 1.4) / v.c);
      const ci = Math.floor((x - v.x0) / v.c);
      const cj = Math.floor((z - v.z0) / v.c);
      const aff = [];
      const batch = [];
      const pull = opts.pull || null;
      const spread = opts.spread || 2.5;
      let depth = 0;
      for (let j = cj - rr; j <= cj + rr; j++) {
        for (let i = ci - rr; i <= ci + rr; i++) {
          if (i < 0 || j < 0 || i >= v.nx || j >= v.nz) continue;
          const id = v.index[j * v.nx + i];
          if (id < 0) continue;
          const q = v.cells[id];
          const r = Math.hypot(q.x - x, q.z - z) / R;
          if (r > 1.4) continue;
          if (opts.raise && r >= 1) continue;
          const target = opts.raise
            ? B.parts.raiseProfile(v.top[id], r, opts.raise, q.base)
            : B.parts.craterProfile(v.top[id], r, D, this.DEEP, q.base + 2.4);
          if (r < 0.25) depth = Math.max(depth, (q.base - target) / v.c);
          const sc = opts.raise ? (r < 1 ? 0.5 + 0.4 * (1 - r) : 0) : r < 1.1 ? Math.min(1, (1.1 - r) * 1.3) : 0;
          aff.push({ id, r, from: v.top[id], to: target, scorch: Math.max(v.scorch[id], sc) });
          if (opts.instant || opts.raise) continue;
          // blocos arrancados voam (ou são sugados)
          const removed = v.top[id] - target;
          const n = Math.min(4, Math.floor(removed / (v.c * 0.9)));
          const o = id * 4;
          for (let b = 0; b < n; b++) {
            const a = Math.atan2(q.z - z, q.x - x) + (rng() - 0.5) * 0.9;
            const out = (1.5 + rng() * 5.5) * (0.6 + 0.6 * Math.min(k, 3)) * (1.15 - r) * (opts.lift || 1);
            const d = {
              x: q.x, y: v.top[id] - b * v.c, z: q.z,
              vx: Math.cos(a) * out, vz: Math.sin(a) * out, vy: (3 + rng() * 7) * (0.6 + 0.5 * Math.min(k, 4)) * (1.2 - r) * (opts.lift || 1),
              ax: rng() - 0.5, ay: rng() - 0.5, az: rng() - 0.5, w: 3 + rng() * 10,
              size: v.c * (0.8 + rng() * 0.2), t0: t0 + r * 0.06,
              cr: b ? 0.13 : v.col[o] * 1.2, cg: b ? 0.085 : v.col[o + 1] * 1.2, cb: b ? 0.055 : v.col[o + 2] * 1.2,
              heat: !opts.cold && r < 0.55 && rng() < 0.6 ? 1 - r : 0,
            };
            if (pull) { d.pull = pull; d.dur = 1.1 + rng() * 1.4; d.t0 = t0 + (1 - r) * 0.3 + rng() * spread; d.heat = 0; }
            batch.push(d);
          }
        }
      }
      if (opts.instant) {
        const ids = [];
        for (const a of aff) { v.top[a.id] = a.to; v.scorch[a.id] = Math.max(v.scorch[a.id], a.scorch); ids.push(a.id); }
        this._writeColumns(ids);
        v.scorchAttr.needsUpdate = true;
      } else {
        this.debris.add(batch, rng);
        v.blasts.push({ t0, aff, dur: opts.dur || (pull ? spread + 1 : 0.45) });
      }
      this.history.push(Object.assign({ x: +x.toFixed(3), z: +z.toFixed(3), k: +k.toFixed(3) }, B.parts.shapeOpts(opts)));
      return depth;
    }

    /** anima crateras e blocos voadores no tempo t da tomada */
    updateBlocks(t) {
      const v = this.vox;
      let changed = null;
      for (const bl of v.blasts) {
        const tt = t - bl.t0;
        if (bl.done || tt < 0) continue;
        const e = Math.min(1, tt / bl.dur);
        const dig = 1 - Math.pow(1 - e, 3);
        changed = changed || [];
        for (const a of bl.aff) {
          v.top[a.id] = a.from + (a.to - a.from) * dig;
          v.scorch[a.id] = Math.max(v.scorch[a.id], a.scorch * dig);
          changed.push(a.id);
        }
        if (e >= 1) bl.done = true;
      }
      if (changed) {
        this._writeColumns(changed);
        v.scorchAttr.needsUpdate = true;
      }
      this.debris.update(t, (px, pz) => this.groundAt(px, pz));
    }

    /** refaz crateras salvas (sem animação) */
    restore(list) {
      const r = () => 0.5;
      for (const h of list || []) {
        if (h && isFinite(h.x) && isFinite(h.z) && isFinite(h.k)) this.blast(h.x, h.z, h.k, 0, r, Object.assign(B.parts.shapeOpts(h), { instant: true }));
      }
    }

    /** esconde blocos voadores (mudança de tomada) */
    clearDebris() {
      this.debris.clear();
      const v = this.vox;
      for (const bl of v.blasts) {
        if (bl.done) continue;
        // termina a cratera na forma final
        for (const a of bl.aff) { v.top[a.id] = a.to; v.scorch[a.id] = Math.max(v.scorch[a.id], a.scorch); }
        this._writeColumns(bl.aff.map((a) => a.id));
        v.scorchAttr.needsUpdate = true;
        bl.done = true;
      }
    }

    /** volta o terreno ao original */
    resetBlocks() {
      const v = this.vox;
      this.clearDebris();
      v.blasts = [];
      this.history = [];
      for (let k = 0; k < v.cells.length; k++) v.top[k] = v.cells[k].base;
      v.scorch.fill(0);
      v.scorchAttr.needsUpdate = true;
      this._writeColumns(null);
    }

    /** índice do estado sob o ponto (x, z) do mapa, ou -1 */
    pick(x, z) {
      for (let i = 0; i < this.states.length; i++) {
        const s = this.states[i];
        if (x < s.minX || x > s.maxX || z < s.minZ || z > s.maxZ) continue;
        for (const ring of s.rings) if (pip(ring, x, z)) return i;
      }
      return -1;
    }

    randomPoint(r) {
      for (let k = 0; k < 400; k++) {
        const x = this.minX + (this.maxX - this.minX) * r();
        const z = this.minZ + (this.maxZ - this.minZ) * r();
        const i = this.pick(x, z);
        if (i < 0) continue;
        // evita a beirada: exige terra também um pouco ao redor
        let ok = true;
        for (let a = 0; a < 6 && ok; a++) {
          const ang = (a / 6) * Math.PI * 2;
          if (this.pick(x + Math.cos(ang) * 0.8, z + Math.sin(ang) * 0.8) < 0) ok = false;
        }
        if (ok) return { x, z, state: i };
      }
      return { x: 0, z: 0, state: this.pick(0, 0) };
    }

    /** escurece também as linhas de fronteira (usado pelo "Apagão" e pela Supernova) */
    setDim(d) {
      this._dim = d;
    }

    /** mostra/esconde o mapa (as estrelas continuam para o modo globo) */
    setMapVisible(v) {
      for (const o of [this.land, this.ocean, this.debrisMesh]) o.visible = v;
      if (!v) this.beam.hide();
    }

    setHover(i) { this.landU.uHover.value = i; }
    setSelected(i) { this.landU.uSel.value = i; }
  }

  B.SCENE_GLSL = SCENE_GLSL;
  B.makeSceneUniforms = makeSceneUniforms;
  B.Stage = Stage;
  B.BrazilMap = BrazilMap;
})();
