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
    uniform vec4 uBody[3];
    ${B.ENV_GLSL}

    // sombra dos astros que estão caindo: a conta é exata, com a borda mais macia quanto mais alto
    float bodySh(vec3 p) {
      float s = 1.0;
      for (int i = 0; i < 3; i++) {
        if (uBody[i].w < 0.01) continue;
        vec3 o = uBody[i].xyz - p;
        float t = dot(o, uKeyDir);
        if (t <= 0.0) continue;
        float d = sqrt(max(dot(o, o) - t * t, 0.0)), k = 0.04 + t * 0.045;
        s *= smoothstep(uBody[i].w - k, uBody[i].w + k, d);
      }
      return s;
    }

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

  // terreno em blocos: cada instância é uma coluna, lida das texturas do mundo
  const VOXEL_VERT = /* glsl */ `
    invariant gl_Position;
    attribute vec3 aChunk;        // pedaço (x, z) e tamanho dos blocos (0 a 3)
    uniform sampler2D uHeight;
    uniform sampler2D uIdTex;
    uniform sampler2D uAlbTex;
    uniform vec4 uMaskRect;
    uniform float uCell;
    varying vec3 vWorld;
    varying vec3 vNormal;
    varying float vState;
    varying vec4 vEdge;
    varying vec2 vCellUv;
    varying float vScorch;
    varying vec4 vCol;
    void main() {
      int L = int(aChunk.z + 0.5);
      int n = ${32} >> L;
      int k = gl_InstanceID % (n * n);
      ivec2 b = ivec2(aChunk.xy + 0.5) * n;
      ivec2 c = b + ivec2(k % n, k / n);
      vec4 id = texelFetch(uIdTex, c, L);
      vWorld = vec3(0.0); vNormal = normal; vState = -1.0; vEdge = vec4(0.0); vCellUv = position.xz; vScorch = 0.0; vCol = vec4(0.0);
      if (id.r + id.g < 0.001) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
      float sz = uCell * float(1 << L);
      float h = texelFetch(uHeight, c, L).r;
      vec3 p = vec3(uMaskRect.x + (float(c.x) + position.x) * sz, h, uMaskRect.y + (float(c.y) + position.z) * sz);
      if (position.y < 0.5) {
        // o lado só desce até onde aparece: o topo do vizinho, ou o fundo do mar
        ivec2 q = c + ivec2(normal.xz);
        ivec2 mx = textureSize(uIdTex, L);
        float lo = -3.6;
        if (q.x >= 0 && q.y >= 0 && q.x < mx.x && q.y < mx.y) {
          vec4 iq = texelFetch(uIdTex, q, L);
          if (iq.r + iq.g > 0.001) lo = texelFetch(uHeight, q, L).r;
        }
        ivec2 e = q - b;
        if (e.x < 0 || e.y < 0 || e.x >= n || e.y >= n) lo -= 1.2;
        p.y = min(lo, h);
      }
      vWorld = p;
      vState = floor(id.r * 255.0 + 0.5) + floor(id.g * 255.0 + 0.5) * 256.0 - 1.0;
      int f = int(id.b * 255.0 + 0.5);
      if (f == 255) f = 0;
      vEdge = vec4(float(f & 3), float((f >> 2) & 3), float((f >> 4) & 3), float((f >> 6) & 3));
      vec4 al = texelFetch(uAlbTex, c, L);
      vScorch = al.a;
      vCol = vec4(al.rgb * al.rgb * 1.075, id.a);
      gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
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

  const LAND_FRAG = () => SCENE_GLSL + B.SIM_GLSL + B.RT_MAP_GLSL + B.RT_COMMON_GLSL + B.GI_READ_GLSL + CHEAP_GLSL + WET_GLSL + /* glsl */ `
    uniform float uHover;
    uniform float uSel;
    uniform vec3 uRim;
    uniform vec3 uHoverCol;
    uniform sampler2D uLabels;
    uniform vec4 uLabelRect;
    uniform sampler2D uNames;
    uniform sampler2D uIdTex;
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
      // molhado pela água que passou ou que bate na parede
      float sk0;
      if (top > 0.5) {
        vec4 s0 = simAt(vWorld.xz, true, sk0);
        base *= 1.0 - 0.5 * sk0 * smoothstep(0.0, 0.012, s0.g);
      } else {
        vec2 op = vWorld.xz + n.xz * uCell * 0.5;
        vec4 io = texelFetch(uIdTex, clamp(ivec2(floor((op - uMaskRect.xy) / uCell)), ivec2(0), ivec2(uGridN) - 1), 0);
        vec4 s0 = simAt(op, io.r + io.g > 0.001, sk0);
        if (sk0 > 0.0) {
          base *= 1.0 - 0.5 * sk0 * smoothstep(0.16, 0.02, vWorld.y - s0.r - 0.08 * g1) * step(0.01, s0.g);
          // queda d'água: escorre pela face quando o bloco de cima está alagado
          vec2 cc = (floor((vWorld.xz - n.xz * uCell * 0.5 - uMaskRect.xy) / uCell) + 0.5) * uCell + uMaskRect.xy;
          vec4 s1 = simAt(cc, true, sk0);
          float fall = smoothstep(0.012, 0.09, s1.g) * sk0;
          if (fall > 0.01) {
            float u = dot(vWorld.xz, abs(n.zx));
            float f1 = N3(vec3(u * 0.55, vWorld.y * 0.10 + uTime * 0.30, 0.3 + n.x)).r, f2 = N3(vec3(u * 2.1, vWorld.y * 0.28 + uTime * 0.85, 0.7)).g;
            float cv = smoothstep(0.86 - 0.62 * fall, 1.05 - 0.45 * fall, f1 * 0.6 + f2 * 0.55 + 0.12);
            base = mix(base * (1.0 - 0.45 * fall), vec3(0.60, 0.68, 0.70) * (0.7 + 0.6 * f2), cv);
          }
        }
      }

      float ndl = max(dot(nn, uKeyDir), 0.0);
      vec3 spec = vec3(0.0);
      vec3 col;
    #if RT > 0
      vec4 gi = giAt(n, fd);
      float sh = 0.0;
      if (ndl > 0.0) {
        vec2 j = vec2(ignT(gl_FragCoord.xy), ignT(gl_FragCoord.yx + 31.7));
        sh = gi.a * (uKeyCol.r + uKeyCol.g > 0.02 ? shadowRay(vWorld + n * 0.014, sunJit(j, 0.022), 60.0, SHADOW_STEPS) : 0.0) * bodySh(vWorld);
      }
      col = base * (gi.rgb * ao + uKeyCol * ndl * sh * uDim);
    #else
      vec3 diff;
      sceneLights(vWorld, nn, V, 40.0, diff, spec);
      float sh = ndl > 0.0 ? cheapShadow(vWorld, n) * bodySh(vWorld) : 0.0;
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
        vec2 lq = min(luv, 1.0 - luv);
        // filtro anisotrópico com a derivada certa: a letra vista de lado não fica dentada
        vec2 gx = dFdx(vWorld.xz), gy = dFdy(vWorld.xz), lk = vec2(1.0, -1.0) / uLabelRect.zw;
        float lab = min(lq.x, lq.y) > 0.0 ? textureGrad(uLabels, luv, gx * lk, gy * lk).r : 0.0;
        lab = max(lab, textureGrad(uNames, (vWorld.xz - uMaskRect.xy) / uMaskRect.zw, gx / uMaskRect.zw, gy / uMaskRect.zw).r * mix(0.30, 1.0, smoothstep(0.03, 0.11, px))) * smoothstep(0.55, 0.05, vScorch) * uLines;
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
    uniform vec3 uMesh;      // passo do miolo, tamanho do miolo, crescimento
    varying vec3 vWorld;
    varying vec2 vBase;
    varying float vCrest;
    vec3 seaVertex(vec3 pos) {
      vec2 xz = pos.xz + uSeaC;
      vBase = xz;
      float d = length(vec3(xz.x, 0.0, xz.y) - cameraPosition);
      vec3 s = seaDisp(xz, d);
      float near = coastK(xz);
      s *= 1.0 - 0.7 * smoothstep(0.35, 0.85, near);
      float sk;
    #ifdef FLOOD
      vec4 sm = simAt(xz, true, sk);
    #else
      vec4 sm = simAt(xz, false, sk);
      float st = max(max(abs(pos.x), abs(pos.z)) - uMesh.y, 0.0) * uMesh.z;
      if (sk > 0.0 && st > 0.0) sm = textureLod(uSimP, (xz - uSimW.xy) * uSimW.z, log2(1.0 + st));
    #endif
      s *= mix(1.0, clamp(sm.g * 0.8, 0.02, 1.0), sk);
      vCrest = s.y + clamp(sm.r * sk, 0.0, 0.35) * 0.22;
      s.y += sm.r * sk;
      // ondas que as explosões empurram
      for (int i = 0; i < NL; i++) {
        vec4 w = uWave[i];
        if (w.w > 0.0) { float x = (length(xz - w.xy) - w.z) / max(uWaveWidth[i], 1e-3); s.y += exp(-x * x) * min(w.w, 2.5) * 0.10 * (1.0 - sk); }
      }
      return vec3(xz.x + s.x, s.y - 0.001, xz.y + s.z);
    }
  `;
  const COAST_GLSL = /* glsl */ `
    uniform sampler2D uHalo;
    // 0 = mar aberto, 1 = encostado na terra
    float coastK(vec2 xz) {
      vec2 q = (xz - uMaskRect.xy) / uMaskRect.zw;
      vec2 e = min(q, 1.0 - q) * uMaskRect.zw;
      return min(texture2D(uHalo, q).r * 1.75, 1.0) * smoothstep(-2.5, 0.5, min(e.x, e.y));
    }
  `;
  const OCEAN_VERT = () => '#define fwidth(x) 0.0\nuniform vec4 uMaskRect;\n' + SCENE_GLSL + B.OCEAN_V + B.SIM_GLSL + COAST_GLSL + SEA_POS + /* glsl */ `
    invariant gl_Position;
    void main() {
      vWorld = seaVertex(position);
      gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
    }
  `;
  const SEA_CUT = /* glsl */ `
    uniform vec4 uMaskRect;
    uniform sampler2D uIdTex;
    vec4 idAt(ivec2 c) {
      ivec2 n = textureSize(uIdTex, 0);
      return c.x < 0 || c.y < 0 || c.x >= n.x || c.y >= n.y ? vec4(0.0) : texelFetch(uIdTex, c, 0);
    }
    ivec2 cellAt(vec2 xz) { return ivec2(floor((xz - uMaskRect.xy) / uMaskRect.zw * vec2(textureSize(uIdTex, 0)))); }
    // 0 = não desenha, 1 = mar, 2 = água por cima da terra (cratera inundada, enchente)
    int waterAt(vec2 xz, out vec4 sm, out float sk) {
      vec4 i = idAt(cellAt(xz));
      bool land = i.r + i.g > 0.001;
      sm = simAt(xz, land, sk);
    #ifdef FLOOD
      return land && sk > 0.0 && sm.g > 0.022 ? 2 : 0;
    #else
      return !land ? 1 : sk <= 0.0 && i.b > 0.999 ? 2 : 0;
    #endif
    }
  `;
  const OCEAN_PRE = B.SIM_GLSL + SEA_CUT + /* glsl */ `
    varying vec3 vWorld;
    void main() { vec4 sm; float sk; if (waterAt(vWorld.xz, sm, sk) == 0) discard; gl_FragColor = vec4(1.0); }
  `;

  const OCEAN_FRAG = () => SCENE_GLSL + B.RT_MAP_GLSL + B.RT_COMMON_GLSL + B.GI_READ_GLSL + CHEAP_GLSL + B.OCEAN_F + B.SIM_GLSL + SEA_CUT.replace('uniform vec4 uMaskRect;', '') + COAST_GLSL + WET_GLSL + /* glsl */ `
    uniform vec3 uGrid;
    uniform vec3 uGridHi;
    uniform vec3 uHaloCol;
    uniform sampler2D uRefl;
    uniform vec4 uGeo2;   // lon0, lat0, kx * escala, escala
    varying vec3 vWorld;
    varying vec2 vBase;
    varying float vCrest;

    void main() {
      vec4 sm; float sk;
      int kind = waterAt(vWorld.xz, sm, sk);
      if (kind == 0) discard;
      bool onLand = kind == 2;
      vec2 xz = vBase;
      float rk = length(xz) / uGeo2.w;
      float fd = distance(vWorld, cameraPosition);
      vec3 V = (cameraPosition - vWorld) / fd;
      vec4 sl = seaSlope(xz);
      float calm = mix(1.0, clamp(sm.g * 0.8, onLand ? 0.30 : 0.10, 1.0), sk);
      vec2 g = sl.xy * calm;
      sl.zw *= calm;
      if (sk > 0.0) g += simGrad(xz, onLand, uCell * clamp(fd * 0.02, 0.5, 3.0)) * sk;
      if (sk < 1.0) for (int i = 0; i < NL; i++) {
        vec4 w = uWave[i];
        if (w.w > 0.0) {
          vec2 q = xz - w.xy;
          float r = max(length(q), 1e-3);
          float x = (r - w.z) / max(uWaveWidth[i], 1e-3);
          g += q / r * (-2.0 * x) * exp(-x * x) / max(uWaveWidth[i], 0.2) * min(w.w, 2.5) * 0.10 * (1.0 - sk);
        }
      }
      if (uWet > 0.01) g += rainRipple(xz) * 0.22 * (1.0 - smoothstep(20.0, 60.0, fd));
      vec3 n = normalize(vec3(-g.x, 1.0, -g.y));
      if (dot(n, V) < 0.02) n = normalize(n + V * (0.04 - dot(n, V)));

      float halo = coastK(xz);
      float bed = N3(vec3(xz * 0.05, 0.1)).g;
      float shelf = smoothstep(0.10, 0.92, halo * (0.62 + 0.76 * bed));
      float depth = mix(5.5, 0.10, pow(shelf, 0.62));
      if (sk > 0.0 && !onLand) depth *= mix(1.0, clamp(sm.g / max(sm.g - sm.r, 0.3), 0.0, 1.5), sk);
      vec4 al4 = vec4(0.0);
      if (onLand) {
        ivec2 lc = cellAt(vWorld.xz);
        depth = max(vWorld.y - texelFetch(uHeight, lc, 0).r, 0.02);
        al4 = texelFetch(uAlbTex, lc, 0);
        shelf = clamp(0.95 - depth * 0.25, 0.3, 0.95);
        halo = 0.5;
      }
      float ry = onLand ? vWorld.y : max(vWorld.y, 0.0);
      // água barrenta: a que corre rasa por cima da terra (a onda funda ainda é mar)
      float mud = onLand ? mix(0.12 + 0.4 * smoothstep(0.4, 2.0, sm.a * sk), 0.72 + 0.25 * smoothstep(0.1, 1.5, sm.a * sk), smoothstep(0.25, 1.0, vWorld.y)) : smoothstep(0.85, 1.0, halo) * smoothstep(0.6, 2.5, sm.a * sk) * 0.5;
      if (onLand) mud *= mix(1.0, 0.25, smoothstep(0.5, 2.0, sm.g * sk));

      float ndl = max(dot(n, uKeyDir), 0.0);
    #if RT > 0
      vec4 gi = giAt(vec3(0.0, 1.0, 0.0), fd);
      vec2 j = vec2(ignT(gl_FragCoord.xy), ignT(gl_FragCoord.yx + 31.7));
      float sh = gi.a * shadowRay(vec3(vWorld.x, ry + 0.01, vWorld.z), sunJit(j, 0.022), 60.0, SHADOW_STEPS) * bodySh(vWorld);
      vec3 fire = max(gi.rgb - uAmbient * uDim, 0.0);
    #else
      vec3 diff; vec3 sp0;
      sceneLights(vWorld, n, V, 60.0, diff, sp0);
      float sh = cheapShadow(vWorld, vec3(0.0, 1.0, 0.0)) * bodySh(vWorld);
      vec3 fire = diff * 0.2;
    #endif
      vec3 sunW = uKeyCol * max(uKeyDir.y, 0.05) * uDim;
      vec3 skyW = uAmbient * uDim;

      // --- o que vem de dentro da água: fundo visto por refração + espalhamento
      vec3 T2 = refract(-V, n, 0.752);
      float path = depth / max(-T2.y, 0.25);
      vec2 bx = xz + T2.xz * path * 0.55;
      vec3 ext = mix(vec3(1.25, 0.30, 0.20) * 1.5, vec3(1.9, 2.3, 3.0), mud);
      float ca = N3(vec3(bx * 0.75 + g * 0.6, uTime * 0.09)).r;
      float cb = N3(vec3(bx * 0.75 * 1.3 - g * 0.6 + 0.4, uTime * 0.11)).r;
      float caust = 0.45 + 3.2 * pow(max(1.0 - abs(ca - cb) * 5.0, 0.0), 3.0) * exp(-depth * 0.7);
      vec3 sand = mix(vec3(0.34, 0.27, 0.17), vec3(0.09, 0.115, 0.07), smoothstep(0.42, 0.62, N3(vec3(bx * 0.16, 0.6)).g));
      if (onLand) {
        sand = mix(al4.rgb * al4.rgb * 0.8, vec3(0.05, 0.036, 0.024), 0.35 + 0.6 * al4.a);
      #if RT > 0
        // o raio dobra na superfície e segue até o bloco lá embaixo
        float rt2; vec3 rn; ivec2 rc2;
        if (depth > 0.15 && fd < 90.0 && trace(vWorld - vec3(0.0, 0.01, 0.0), T2, 14.0, 26, rt2, rn, rc2)) {
          path = rt2;
          bx = vWorld.xz + T2.xz * rt2;
          vec3 hp = vWorld + T2 * rt2;
          sand = albedoAt(rc2, hp, rn) * (0.45 + 0.55 * rn.y);
          depth = max(vWorld.y - hp.y, 0.02);
        }
      #endif
      }
      vec3 bott = sand * (0.75 + 0.5 * N3(vec3(bx * 1.4, 0.2)).b) * (sunW * sh * caust * exp(-ext * depth) + skyW * exp(-ext * depth * 0.6) + fire * exp(-ext * depth));
      vec3 scat = mix(vec3(0.0022, 0.0165, 0.036), vec3(0.012, 0.085, 0.080), clamp(shelf * 0.95 + uSea * 0.05, 0.0, 1.0));
      scat = mix(onLand ? scat * vec3(0.8, 0.62, 0.55) : scat, vec3(0.052, 0.034, 0.017), mud);
      vec3 inL = sunW * (0.30 + 0.70 * sh) * 1.15 + skyW * 1.1 + fire * 1.2;
      vec3 body = bott * exp(-ext * path) + scat * inL * (1.0 - exp(-ext.gbb * path));
      // luz do sol atravessando a crista
      float back = pow(max(dot(V, normalize(vec3(-uKeyDir.x, 0.15, -uKeyDir.z))), 0.0), 3.0);
      body += vec3(0.012, 0.115, 0.092) * uKeyCol * uDim * sh * (back * 1.5 + 0.05) * clamp((vCrest - 0.02) * 6.0, 0.0, 1.0) * (onLand ? 0.0 : 1.0);

      // --- reflexo traçado
      vec3 R = reflect(-V, n);
      if (R.y < 0.015) R = normalize(vec3(R.x, 0.015 + abs(R.y) * 0.5, R.z));
      if (onLand) sl.w += 0.035 * mud * mud;
      float rough = sqrt(clamp(sl.w * 0.55 + 0.0004, 0.0, 0.25));
      vec3 rc = skyLod(normalize(vec3(R.x, R.y + rough * 0.35, R.z)), clamp(rough * 11.0, 0.0, 5.0));
    #if RT > 0
      float t; vec3 hn; ivec2 hc;
      if (fd < 190.0 && trace(vec3(vWorld.x, ry + 0.02, vWorld.z), R, 70.0, REFL_STEPS, t, hn, hc)) rc = shadeHit(vWorld + R * t, hn, hc, REFL_SHADOW);
      vec2 suv = gl_FragCoord.xy * uGIK / vec2(textureSize(uGI, 0));
      vec4 vr = texture2D(uRefl, clamp(suv + n.xz * vec2(0.10, 0.16) * (1.0 - smoothstep(20.0, 140.0, fd) * 0.7), 0.002, 0.998));
      rc = rc * (1.0 - vr.a) + vr.rgb;
    #endif
      rc *= 1.0 - 0.45 * mud;
      float ndv = max(dot(n, V), 0.0);
      float F = 0.02 + 0.98 * pow(1.0 - ndv, 5.0) / (1.0 + rough * 6.0);
      vec3 col = mix(body, rc, clamp(F, 0.0, 1.0));

      // brilho do sol e das explosões na superfície
      float al = clamp(sqrt(0.0007 + sl.w * 0.85), 0.026, 0.5);
      vec3 H = normalize(uKeyDir + V);
      float Fh = 0.02 + 0.98 * pow(1.0 - max(dot(V, H), 0.0), 5.0);
      col += uKeyCol * 3.14159 * min(ggx(n, H, V, uKeyDir, al), 60.0) * Fh * sh * uDim * (1.0 - 0.55 * uNight) * (1.0 - 0.5 * smoothstep(40.0, 180.0, fd)) * (1.0 - 0.72 * mud);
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
      // faixa fina encostada nos blocos, com largura que respira
      float shore = 0.0;
      if (fd < 120.0) {
        vec2 q = (vWorld.xz - uMaskRect.xy) / uCell;
        ivec2 c0 = ivec2(floor(q));
        vec2 f0 = q - vec2(c0);
        float d = 9.0;
        for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
          if (i == 0 && j == 0) continue;
          vec4 id = idAt(c0 + ivec2(i, j));
          if (id.r + id.g < 0.001) continue;
          if (texelFetch(uHeight, c0 + ivec2(i, j), 0).r < vWorld.y + 0.02) continue;
          vec2 a = vec2(i, j), w = max(max(a - f0, f0 - a - 1.0), 0.0);
          d = min(d, length(w));
        }
        float wd = (0.20 + 0.22 * sin(uTime * 0.9 + bed * 40.0 + (vWorld.x + vWorld.z) * 0.7) + 0.35 * tex) * (onLand ? 0.6 : 1.0);
        shore = smoothstep(wd, wd * 0.35, d) * smoothstep(0.30, 0.55, tex + 0.12);
        shore = max(shore, smoothstep(1.0, 0.2, d) * smoothstep(0.56, 0.72, tex) * 0.6) * (1.0 - smoothstep(60.0, 120.0, fd));
      }
      float line2 = onLand ? 0.0 : smoothstep(0.03, 0.0, abs(edge - 0.66 - 0.05 * sin(uTime * 0.23 + bed * 30.0))) * smoothstep(0.50, 0.66, tex) * 0.45;
      // espuma da simulação: rendada quando fina, cheia onde a onda acabou de quebrar
      float sf = pow(sm.b, 1.25) * sk * (onLand ? 0.85 : 1.0);
      float lace = N3(vec3(xz * 0.27 + g * 0.08, uTime * 0.02)).r * 0.5 + N3(vec3(xz * 0.60, uTime * 0.035 + 0.3)).b * 0.38 + f2 * 0.12;
      sf = smoothstep(1.02 - sf * 0.84, 1.34 - sf * 0.74, lace + 0.24 * sf) * (0.35 + 0.6 * sf);
      shore *= 0.55 + 0.45 * smoothstep(0.35, 0.65, bed + 0.12 * sin(uTime * 0.4 + xz.x));
      foam = clamp(foam * (onLand ? 0.0 : 1.0) + shore * 0.62 + line2 + sf, 0.0, 1.0);
      vec3 fc = vec3(0.70, 0.76, 0.78) * (skyW * 1.05 + uKeyCol * uDim * (0.18 + 0.82 * ndl) * sh + fire) * (0.58 + 0.62 * lace);
      fc = mix(fc, fc * vec3(0.80, 0.68, 0.52), mud * 0.7);
      col = mix(col, fc, foam * 0.88);
      // película: a água some aos poucos na beirada
      if (onLand && sk > 0.0) {
        float th = smoothstep(0.02, 0.07, sm.g);
        col = mix(sand * 0.6 * (sunW * sh + skyW + fire) + rc * F * 0.6, col, 0.25 + 0.75 * th);
      }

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

  // fundo para a simulação da água: topo dos blocos ou leito do mar
  const BED_FRAG = /* glsl */ `
    uniform vec4 uW;
    uniform vec4 uMaskRect;
    uniform float uCell;
    uniform sampler2D uHeight;
    uniform sampler2D uIdTex;
  ` + COAST_GLSL + /* glsl */ `
    void main() {
      vec2 xz = uW.xy + gl_FragCoord.xy * uW.z;
      ivec2 c = ivec2(floor((xz - uMaskRect.xy) / uCell)), n = textureSize(uIdTex, 0);
      if (c.x >= 0 && c.y >= 0 && c.x < n.x && c.y < n.y) {
        vec4 id = texelFetch(uIdTex, c, 0);
        if (id.r + id.g > 0.001) { gl_FragColor = vec4(texelFetch(uHeight, c, 0).r, id.b > 0.999 ? 2.0 : 1.0, 0.0, 1.0); return; }
      }
      gl_FragColor = vec4(-mix(2.6, 0.5, smoothstep(0.15, 0.95, coastK(xz))), 0.0, 0.0, 1.0);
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
      uBody: { value: [0, 1, 2].map(() => new THREE.Vector4()) },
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
    /** sombra redonda no chão (astro caindo): i de 0 a 2 */
    body(i, pos, r) { this.u.uBody.value[i].set(pos.x, pos.y, pos.z, Math.max(0, r)); }
    reset() {
      for (const b of this.u.uBody.value) b.w = 0;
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

  /** Mapa-múndi plano em blocos. Alturas, cores e países ficam em texturas (com versões menores para
      longe); a placa monta as colunas a partir delas, em pedaços de 32 x 32 blocos perto da câmera
      e blocos 2, 4 e 8 vezes maiores conforme a distância. */
  const CH = 32;
  class WorldMap {
    constructor(index, brasil, sceneU, opts = {}) {
      this.index = index;
      this.geo = brasil;
      this.u = sceneU;
      this.S = opts.scale || 2;   // unidades por grau
      this.H = 1.3;               // altura base da terra (blocos)
      this.gfx = opts.gfx;        // motor de imagem (luz traçada, reflexos)
      this.rt = 0;
      this.DEEP = -9;             // fundo máximo de uma cratera
      this.lon0 = brasil.center[0];
      this.lat0 = brasil.center[1];
      this.kx = Math.cos((this.lat0 * Math.PI) / 180);
      this.lonW = -169.6;         // onde o mapa é cortado (Pacífico, no estreito de Bering)
      this.near = opts.near || 80; // até onde vão os blocos menores
      this.group = new THREE.Group();
      this._prepare();
      this.labelTex = this._labelTexture(opts.labelRes || 2048);
      this._buildGrid(opts.cell || 0.27);
      this.nameTex = this._nameTexture(opts.labelRes > 1024 ? 4096 : 2048);
      this._buildLand(opts.debris || 1600);
      this._buildOcean();
      this.u.uFog.value.set(75 * this.S, 190 * this.S);
      this._buildStars(opts.starCount || 1400);
      this.beam = new B.parts.Beam({ order: 6 });
      this.group.add(this.beam.mesh);
    }

    px(lon) {
      let d = lon - this.lonW;
      d -= Math.floor(d / 360) * 360;
      return (d + this.lonW - this.lon0) * this.kx * this.S;
    }
    pz(lat) { return -(lat - this.lat0) * this.S; }
    lonOf(x) { const l = x / (this.kx * this.S) + this.lon0; return l > 180 ? l - 360 : l; }
    latOf(z) { return -z / this.S + this.lat0; }
    region(id) { return this.index.region(id); }

    _prepare() {
      const bb = this.geo.bbox;
      this.brasil = { minX: this.px(bb[0]), maxX: this.px(bb[2]), minZ: this.pz(bb[3]), maxZ: this.pz(bb[1]) };
    }

    /** siglas e nomes dos estados do Brasil, impressos no chão */
    _labelTexture(N) {
      const b = this.brasil, pad = 1;
      const minX = b.minX - pad, minZ = b.minZ - pad;
      const size = Math.max(b.maxX - b.minX, b.maxZ - b.minZ) + pad * 2;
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
      for (const s of this.geo.states) {
        const R = s.labelR * this.S;
        const fsW = Math.min(1.15 * this.S, Math.max(0.26 * this.S, R * 0.62));
        const x = toPx(this.px(s.label[0]) - minX);
        const y = toPx(this.pz(s.label[1]) - minZ);
        ctx.font = `700 ${Math.round(toPx(fsW))}px "Big Shoulders Display", "Arial Narrow", sans-serif`;
        if ('letterSpacing' in ctx) ctx.letterSpacing = `${Math.round(toPx(fsW) * 0.08)}px`;
        ctx.globalAlpha = 1;
        ctx.fillText(s.uf, x, y);
        if (R > 1.3 * this.S) {
          const small = Math.max(0.2, fsW * 0.3);
          ctx.font = `500 ${Math.round(toPx(small))}px "JetBrains Mono", ui-monospace, monospace`;
          if ('letterSpacing' in ctx) ctx.letterSpacing = `${Math.round(toPx(small) * 0.18)}px`;
          ctx.globalAlpha = 0.55;
          ctx.fillText(s.nome.toUpperCase(), x, y + toPx(fsW * 0.72));
        }
      }
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.NoColorSpace;
      t.format = THREE.RedFormat;
      t.anisotropy = 8;
      return t;
    }

    /** nomes dos países, cada um no meio da maior mancha de terra dele */
    _nameTexture(W) {
      const v = this.vox;
      const H = Math.round((W * v.nz) / v.nx);
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      // para cada país: a faixa horizontal mais larga (média de linhas vizinhas), onde o nome cabe
      const best = new Map();
      const st = 3;
      for (let j = st; j < v.nz - st; j += st) {
        for (let i = 0; i < v.nx;) {
          const id = v.ids[j * v.nx + i];
          let e = i + 1;
          while (e < v.nx && v.ids[j * v.nx + e] === id) e++;
          if (id >= 0 && id < 1000) {
            const w = e - i;
            const m = (i + e) >> 1;
            // altura livre no meio da faixa
            let up = 0, dn = 0;
            while (up < 60 && j - up > 0 && v.ids[(j - up) * v.nx + m] === id) up++;
            while (dn < 60 && j + dn < v.nz && v.ids[(j + dn) * v.nx + m] === id) dn++;
            const sc = Math.min(w, Math.min(up, dn) * 7);
            const b = best.get(id);
            if (!b || sc > b.sc) best.set(id, { sc, w, m, j, hh: Math.min(up, dn) * 2 });
          }
          i = e;
        }
      }
      const k = W / v.nx;
      for (const [id, b] of best) {
        const r = this.region(id);
        if (!r || b.w < 7) continue;
        const nome = r.nome.toUpperCase();
        let fs = Math.min(46, Math.max(5, Math.min((b.w * 0.86) / (nome.length * 0.52), b.hh * 0.62))) * k;
        if (fs < 7) { if (b.w * k < 16) continue; fs = Math.min(12, (b.w * k * 0.9) / 1.4); ctx.font = `700 ${fs}px "Big Shoulders Display", "Arial Narrow", sans-serif`; ctx.fillText(r.code, b.m * k, b.j * k); continue; }
        ctx.font = `700 ${Math.round(fs)}px "Big Shoulders Display", "Arial Narrow", sans-serif`;
        if ('letterSpacing' in ctx) ctx.letterSpacing = `${Math.round(fs * 0.06)}px`;
        ctx.fillText(nome, b.m * k, b.j * k);
      }
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.NoColorSpace;
      t.flipY = false;
      t.format = THREE.RedFormat;
      t.anisotropy = 8;
      return t;
    }

    // ------------------------------------------------------------ grade do mundo
    _buildGrid(c) {
      const S = this.S;
      const nx = Math.ceil((360 * this.kx * S) / c / CH) * CH;
      const nz = Math.ceil((169 * S) / c / CH) * CH;
      const x0 = this.px(this.lonW + 0.001);
      const z0 = this.pz(84.6);
      const N = nx * nz;
      const ids = new Int16Array(N);
      const lonAt = (i) => (x0 + (i + 0.5) * c) / (this.kx * S) + this.lon0;
      for (let j = 0; j < nz; j++) {
        const lat = this.latOf(z0 + (j + 0.5) * c);
        const o = j * nx;
        for (let i = 0; i < nx; i++) { const lon = lonAt(i); ids[o + i] = lon - this.lonW < 360 && lat > -84.2 ? this.index.at(lat, lon) : -1; }
      }
      // clima, relevo e cidades mudam devagar: calculados a cada 4 blocos e interpolados
      const Q = 4, lw = nx / Q + 1, lh = nz / Q + 1;
      const need = new Uint8Array(lw * lh);
      for (let j = 0; j < nz; j++) {
        const r = (j >> 2) * lw;
        for (let i = 0; i < nx; i++) if (ids[j * nx + i] >= 0) need[r + (i >> 2)] = 1;
      }
      const lat5 = new Float32Array(lw * lh * 7);
      const fbm = B.noiseUtil.fbm;
      const bio = {};
      for (let j = 0; j < lh; j++) {
        const z = z0 + j * Q * c, la = this.latOf(z);
        for (let i = 0; i < lw; i++) {
          const k = j * lw + i;
          if (!(need[k] || (i && need[k - 1]) || (j && need[k - lw]) || (i && j && need[k - lw - 1]))) continue;
          const x = x0 + i * Q * c;
          B.biome(la, this.lonOf(x), bio);
          const o = k * 7;
          lat5[o] = bio.r; lat5[o + 1] = bio.g; lat5[o + 2] = bio.b; lat5[o + 3] = bio.h; lat5[o + 4] = bio.city;
          lat5[o + 5] = fbm(x * 0.045 + 50, z * 0.045 + 50, 4096, 7, 4);
          lat5[o + 6] = bio.city > 0.02 ? fbm(x * 0.21 + 200, z * 0.21 + 90, 4096, 31, 3) : 0;
        }
      }
      this.haloTex = this._shelf(ids, nx, nz, c);
      const step = c * 0.5;
      const top = new Float32Array(N);
      const base = new Uint8Array(N);     // relevo original, em degraus
      const alb = new Uint8Array(N * 4);  // raiz quadrada da cor; a = queimado
      const idd = new Uint8Array(N * 4);  // r,g = país + 1; b = divisas (2 bits por lado); a = cidade
      const hs = this._shelfData, hw = nx >> 1;
      const v7 = new Float32Array(7);
      const list = new Set();
      for (let j = 0; j < nz; j++) {
        const lj = j >> 2, fy = ((j & 3) + 0.5) / 4;
        for (let i = 0; i < nx; i++) {
          const p = j * nx + i;
          const id = ids[p];
          if (id < 0) continue;
          const li = i >> 2, fx = ((i & 3) + 0.5) / 4;
          const a = (lj * lw + li) * 7, b = a + 7, d = a + lw * 7, e = d + 7;
          const wa = (1 - fx) * (1 - fy), wb = fx * (1 - fy), wd = (1 - fx) * fy, we = fx * fy;
          for (let q = 0; q < 7; q++) v7[q] = lat5[a + q] * wa + lat5[b + q] * wb + lat5[d + q] * wd + lat5[e + q] * we;
          const st = Math.min(255, Math.round((Math.max(0, v7[5] - 0.42) * 0.9 + v7[3] * 0.95) / step));
          base[p] = st;
          top[p] = this.H + st * step;
          let h = Math.imul(i * 73856093 ^ j * 19349663, 1664525) + 1013904223;
          h = (h ^ (h >>> 15)) >>> 0;
          const jit = 0.93 * (0.86 + 0.28 * ((h & 1023) / 1023));
          const o = p * 4;
          alb[o] = Math.min(255, Math.sqrt(v7[0] * jit) * 255);
          alb[o + 1] = Math.min(255, Math.sqrt(v7[1] * jit) * 255);
          alb[o + 2] = Math.min(255, Math.sqrt(v7[2] * jit) * 255);
          const coast = hs[(j >> 1) * hw + (i >> 1)] < 215 ? 0.16 : 0;
          const t = id + 1;
          const f = (ii, jj) => { if (ii < 0 || jj < 0 || ii >= nx || jj >= nz) return 2; const w = ids[jj * nx + ii]; return w < 0 ? 2 : w !== id ? 1 : 0; };
          idd[o] = t & 255;
          idd[o + 1] = t >> 8;
          idd[o + 2] = f(i - 1, j) | (f(i + 1, j) << 2) | (f(i, j - 1) << 4) | (f(i, j + 1) << 6);
          idd[o + 3] = 255 * Math.min(1, v7[4] * Math.min(1, Math.max(0, (v7[6] + coast - 0.62) * 5)));
          list.add((j >> 5) * (nx >> 5) + (i >> 5));
        }
      }
      const tex = (d, f, type) => {
        const t = new THREE.DataTexture(d, nx, nz, f, type);
        t.magFilter = THREE.NearestFilter;
        t.minFilter = THREE.NearestMipmapNearestFilter;
        t.generateMipmaps = false;
        const C = f === THREE.RedFormat ? 1 : 4, A = d.constructor;
        t.mipmaps = [{ data: d, width: nx, height: nz }];
        for (let L = 1; L < 4; L++) t.mipmaps.push({ data: new A((nx >> L) * (nz >> L) * C), width: nx >> L, height: nz >> L });
        t.needsUpdate = true;
        return t;
      };
      this.heightTex = tex(top, THREE.RedFormat, THREE.FloatType);
      this.albTex = tex(alb, THREE.RGBAFormat, THREE.UnsignedByteType);
      this.idTex = tex(idd, THREE.RGBAFormat, THREE.UnsignedByteType);
      this.vox = { c, x0, z0, nx, nz, step, ids, top, base, alb, blasts: [] };
      this._edge = (p) => {
        const f = (q) => (ids[q] < 0 ? 2 : ids[q] !== ids[p] ? 1 : 0);
        return f(p - 1) | (f(p + 1) << 2) | (f(p - nx) << 4) | (f(p + nx) << 6);
      };
      this.minX = x0; this.maxX = x0 + nx * c;
      this.minZ = z0; this.maxZ = z0 + nz * c;
      this._mips(0, 0, nx - 1, nz - 1, true);
      this.chunks = [...list].map((k) => { const cx = k % (nx >> 5), cz = Math.floor(k / (nx >> 5)); return { cx, cz, x: x0 + (cx + 0.5) * CH * c, z: z0 + (cz + 0.5) * CH * c, d: 0, lod: 3 }; });
      let mx = 0;
      for (let p = 0; p < N; p++) if (top[p] > mx) mx = top[p];
      this.heightU = {
        uHeight: { value: this.heightTex }, uAlbTex: { value: this.albTex }, uIdTex: { value: this.idTex },
        uMaskRect: { value: new THREE.Vector4(x0, z0, nx * c, nz * c) }, uCell: { value: c }, uMaxH: { value: mx + 0.1 }, uGridN: { value: new THREE.Vector2(nx, nz) },
        uSimP: { value: null }, uSimL: { value: null }, uSimW: { value: new THREE.Vector4(0, 0, 1, 0) },
      };
    }

    /** quanto há de terra em volta (0 mar aberto – 1): define a água rasa e a arrebentação */
    _shelf(ids, nx, nz, c) {
      const w = nx >> 1, h = nz >> 1;
      const src = new Float32Array(w * h);
      for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) if (ids[j * nx + i] >= 0) src[(j >> 1) * w + (i >> 1)] += 0.25;
      const blur = (a, r) => {
        let s = a, d = new Float32Array(w * h);
        const n = 2 * r + 1;
        for (let k = 0; k < 2; k++) {
          for (let j = 0; j < h; j++) {
            const o = j * w;
            let q = 0;
            for (let i = -r; i <= r; i++) q += s[o + Math.min(w - 1, Math.max(0, i))];
            for (let i = 0; i < w; i++) { d[o + i] = q / n; q += s[o + Math.min(w - 1, i + r + 1)] - s[o + Math.max(0, i - r)]; }
          }
          const e = new Float32Array(w * h);
          const col = new Float32Array(w);
          for (let j = -r; j <= r; j++) { const o = Math.min(h - 1, Math.max(0, j)) * w; for (let i = 0; i < w; i++) col[i] += d[o + i]; }
          for (let j = 0; j < h; j++) {
            const o = j * w, a1 = Math.min(h - 1, j + r + 1) * w, b1 = Math.max(0, j - r) * w;
            for (let i = 0; i < w; i++) { e[o + i] = col[i] / n; col[i] += d[a1 + i] - d[b1 + i]; }
          }
          s = e;
          d = new Float32Array(w * h);
        }
        return s;
      };
      const A = blur(src, Math.max(1, Math.round(0.66 / (2 * c)))), Bb = blur(src, Math.round(2.2 / (2 * c)));
      const out = new Uint8Array(w * h);
      for (let p = 0; p < out.length; p++) out[p] = Math.min(255, (A[p] * 0.55 + Bb[p] * 0.5) * 255);
      this._shelfData = out;
      const t = new THREE.DataTexture(out, w, h, THREE.RedFormat);
      t.magFilter = THREE.LinearFilter;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.generateMipmaps = true;
      t.unpackAlignment = 1;
      t.needsUpdate = true;
      return t;
    }

    /** refaz as versões menores das texturas num retângulo da grade */
    _mips(i0, j0, i1, j1, withIds) {
      const H = this.heightTex.mipmaps, A = this.albTex.mipmaps, I = this.idTex.mipmaps;
      for (let L = 1; L < 4; L++) {
        const w = H[L].width, W = H[L - 1].width;
        const h0 = H[L - 1].data, h1 = H[L].data, a0 = A[L - 1].data, a1 = A[L].data, d0 = I[L - 1].data, d1 = I[L].data;
        for (let j = j0 >> L; j <= j1 >> L; j++) {
          for (let i = i0 >> L; i <= i1 >> L; i++) {
            const p = j * w + i, q = j * 2 * W + i * 2;
            const k0 = q, k1 = q + 1, k2 = q + W, k3 = q + W + 1;
            h1[p] = Math.max(h0[k0], h0[k1], h0[k2], h0[k3]);
            const l0 = d0[k0 * 4] | d0[k0 * 4 + 1], l1 = d0[k1 * 4] | d0[k1 * 4 + 1], l2 = d0[k2 * 4] | d0[k2 * 4 + 1], l3 = d0[k3 * 4] | d0[k3 * 4 + 1];
            const n = (l0 ? 1 : 0) + (l1 ? 1 : 0) + (l2 ? 1 : 0) + (l3 ? 1 : 0);
            if (!n) continue;
            for (let e = 0; e < 4; e++) a1[p * 4 + e] = ((l0 ? a0[k0 * 4 + e] : 0) + (l1 ? a0[k1 * 4 + e] : 0) + (l2 ? a0[k2 * 4 + e] : 0) + (l3 ? a0[k3 * 4 + e] : 0)) / n;
            if (!withIds) continue;
            const r = l0 ? k0 : l1 ? k1 : l2 ? k2 : k3;
            d1[p * 4] = d0[r * 4]; d1[p * 4 + 1] = d0[r * 4 + 1];
            const m = (a, b, sh) => Math.max((d0[a * 4 + 2] >> sh) & 3, (d0[b * 4 + 2] >> sh) & 3) << sh;
            d1[p * 4 + 2] = m(k0, k2, 0) | m(k1, k3, 2) | m(k0, k1, 4) | m(k2, k3, 6);
            d1[p * 4 + 3] = (d0[k0 * 4 + 3] + d0[k1 * 4 + 3] + d0[k2 * 4 + 3] + d0[k3 * 4 + 3]) / 4;
          }
        }
      }
    }

    /** manda para a placa só o retângulo que mudou */
    _touch(i0, j0, i1, j1) {
      const v = this.vox;
      i0 = Math.max(0, i0); j0 = Math.max(0, j0); i1 = Math.min(v.nx - 1, i1); j1 = Math.min(v.nz - 1, j1);
      if (i1 < i0 || j1 < j0) return;
      this._mips(i0, j0, i1, j1, false);
      let mx = this.heightU.uMaxH.value - 0.1;
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const h = v.top[j * v.nx + i]; if (h > mx) mx = h; }
      this.heightU.uMaxH.value = mx + 0.1;
      if (this.water) this.water.bedDirty = true;
      this._send(this.heightTex, i0, j0, i1, j1);
      this._send(this.albTex, i0, j0, i1, j1);
    }
    _send(t, i0, j0, i1, j1) {
      const R = this.gfx.r, gl = R.getContext(), P = R.properties.get(t);
      if (!P.__webglTexture || P.__version !== t.version) { t.needsUpdate = true; return; }
      const f = t.format === THREE.RedFormat ? gl.RED : gl.RGBA, type = t.type === THREE.FloatType ? gl.FLOAT : gl.UNSIGNED_BYTE;
      R.state.activeTexture(gl.TEXTURE0);
      R.state.bindTexture(gl.TEXTURE_2D, P.__webglTexture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      for (let L = 0; L < 4; L++) {
        const m = t.mipmaps[L], x = i0 >> L, y = j0 >> L;
        gl.pixelStorei(gl.UNPACK_ROW_LENGTH, m.width);
        gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, x);
        gl.pixelStorei(gl.UNPACK_SKIP_ROWS, y);
        gl.texSubImage2D(gl.TEXTURE_2D, L, x, y, (i1 >> L) - x + 1, (j1 >> L) - y + 1, f, type, m.data);
      }
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
      gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
      gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
      R.state.unbindTexture();
    }

    // ------------------------------------------------------------ terra
    _buildLand(debrisMax) {
      const gx = this.gfx;
      this.landU = Object.assign({}, this.u, this.heightU, gx.light.out, {
        uHover: { value: -1 },
        uSel: { value: -1 },
        uRim: { value: lin('#45c7b5', 1.0) },
        uHoverCol: { value: lin('#5fd8c6', 0.3) },
        uLabels: { value: this.labelTex },
        uLabelRect: { value: this.labelRect },
        uNames: { value: this.nameTex },
      });
      this.defs = { RT: 0, SHADOW_STEPS: 48, REFL_STEPS: 40, REFL_SHADOW: 0 };
      const mat = new THREE.ShaderMaterial({ uniforms: this.landU, vertexShader: VOXEL_VERT, fragmentShader: LAND_FRAG(), defines: { ...this.defs } });
      const pre = new THREE.ShaderMaterial({ uniforms: this.landU, vertexShader: VOXEL_VERT, fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }', colorWrite: false });
      this.landMat = mat;
      this.land = new THREE.Group();
      // caixa sem fundo: topo e quatro lados
      const P = [], Nn = [], I = [];
      const face = (n, q) => { const o = P.length / 3; for (const p of q) { P.push(...p); Nn.push(...n); } I.push(o, o + 1, o + 2, o, o + 2, o + 3); };
      face([0, 1, 0], [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]]);
      face([1, 0, 0], [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]]);
      face([-1, 0, 0], [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]]);
      face([0, 0, 1], [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]]);
      face([0, 0, -1], [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]]);
      const pos = new THREE.BufferAttribute(new Float32Array(P), 3), nor = new THREE.BufferAttribute(new Float32Array(Nn), 3);
      this.lods = [];
      for (let L = 0; L < 4; L++) {
        const g = new THREE.InstancedBufferGeometry();
        g.setAttribute('position', pos);
        g.setAttribute('normal', nor);
        g.setIndex(I);
        const per = (CH >> L) * (CH >> L);
        const a = new THREE.InstancedBufferAttribute(new Float32Array(this.chunks.length * 3), 3, false, per);
        a.setUsage(THREE.DynamicDrawUsage);
        g.setAttribute('aChunk', a);
        g.instanceCount = 0;
        const m = new THREE.Mesh(g, mat), q = new THREE.Mesh(g, pre);
        m.frustumCulled = q.frustumCulled = false;
        q.layers.set(2);
        this.land.add(m, q);
        this.lods.push({ g, a, per });
      }
      this.group.add(this.land);
      this._fr = new THREE.Frustum();
      this._fm = new THREE.Matrix4();
      this._sp = new THREE.Sphere(new THREE.Vector3(), CH * this.vox.c * 0.72 + 4);

      // blocos voadores (reaproveitados em anel)
      this.debris = new B.parts.DebrisField(this.u, debrisMax);
      this.debrisMesh = this.debris.mesh;
      this.group.add(this.debrisMesh);
      this.history = [];
    }

    /** escolhe os pedaços visíveis e o tamanho dos blocos de cada um */
    _cull(camera) {
      const f = this._fr.setFromProjectionMatrix(this._fm.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      const C = camera.position, sp = this._sp;
      const vis = [];
      const D = [this.near, this.near * 2.1, this.near * (B.strongGPU ? 9 : 4.2)];
      for (const q of this.chunks) {
        sp.center.set(q.x, 0, q.z);
        q.d = Math.hypot(q.x - C.x, C.y, q.z - C.z);
        if (!f.intersectsSphere(sp)) continue;
        let L = q.d < D[0] ? 0 : q.d < D[1] ? 1 : q.d < D[2] ? 2 : 3;
        // folga na troca, para o tamanho não ficar oscilando
        if (q.lod !== L && Math.abs(q.lod - L) === 1) { const b = D[Math.min(q.lod, L)]; if (Math.abs(q.d - b) < b * 0.05) L = q.lod; }
        q.lod = L;
        vis.push(q);
      }
      vis.sort((a, b) => a.d - b.d);
      const n = [0, 0, 0, 0];
      for (const q of vis) { const l = this.lods[q.lod]; l.a.setXYZ(n[q.lod]++, q.cx, q.cz, q.lod); }
      this.lods.forEach((l, L) => { l.g.instanceCount = n[L] * l.per; l.a.clearUpdateRanges(); l.a.addUpdateRange(0, n[L] * 3); l.a.needsUpdate = true; });
    }

    _cell(x, z) {
      const v = this.vox;
      const i = Math.floor((x - v.x0) / v.c), j = Math.floor((z - v.z0) / v.c);
      return i < 0 || j < 0 || i >= v.nx || j >= v.nz ? -1 : j * v.nx + i;
    }
    /** altura do chão (topo dos blocos) em (x, z); 0 no mar */
    groundAt(x, z) { const p = this._cell(x, z); return p < 0 ? 0 : this.vox.top[p]; }
    isSea(x, z) { const p = this._cell(x, z); return p < 0 || this.vox.ids[p] < 0; }
    /** altura original do chão (antes das crateras) */
    baseAt(x, z) { const p = this._cell(x, z), v = this.vox; return p < 0 || v.ids[p] < 0 ? 0 : this.H + v.base[p] * v.step; }
    /** id do estado ou país sob o ponto, ou -1 no mar */
    pick(x, z) { const p = this._cell(x, z); return p < 0 ? -1 : this.vox.ids[p]; }

    /** primeiro bloco (ou mar) que o raio encontra */
    raycast(ray, out) {
      const o = ray.origin, d = ray.direction;
      const top = this.heightU.uMaxH.value;
      if (d.y > -1e-4) return null;
      let t = o.y > top ? (top - o.y) / d.y : 0;
      const end = Math.min(-o.y / d.y, 2200);
      const st = this.vox.c * 0.45 / Math.max(Math.hypot(d.x, d.z), 0.02);
      for (let k = 0; k < 900 && t < end; k++, t += st) {
        if (this.groundAt(o.x + d.x * t, o.z + d.z * t) > o.y + d.y * t) return out.copy(d).multiplyScalar(t).add(o);
      }
      return out.copy(d).multiplyScalar(end).add(o);
    }

    /** nível de ray tracing: 0 desligado, 1 ligado, 2 ultra */
    setRT(q) {
      if (q === this.rt) return;
      this.rt = q;
      const d = { RT: q, SHADOW_STEPS: q >= 2 ? 80 : 52, REFL_STEPS: q >= 2 ? 90 : 46, REFL_SHADOW: q >= 2 ? 20 : 0 };
      for (const m of [this.landMat, this.ocean.material, this.flood.material]) { Object.assign(m.defines, d); m.needsUpdate = true; }
    }
    /** a malha do mar acompanha a câmera (mais fina onde se olha) */
    sync(camera, target) {
      const c = this.oceanU.uSeaC.value;
      const h = Math.max(camera.position.y, 0.5);
      const k = Math.min(1, h / 60);
      c.set(camera.position.x + (target.x - camera.position.x) * (0.55 - 0.2 * k), camera.position.z + (target.z - camera.position.z) * (0.55 - 0.2 * k));
      const dx = this.oceanU.uMesh.value.x;
      c.set(this.vox.x0 + (Math.round((c.x - this.vox.x0) / dx - 0.5) + 0.5) * dx, this.vox.z0 + (Math.round((c.y - this.vox.z0) / dx - 0.5) + 0.5) * dx);
      this._cull(camera);
      this.flood.visible = this.land.visible && this.water.on;
    }

    // ------------------------------------------------------------ crateras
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
      const col = (o, e) => { const q = v.alb[o + e] / 255; return q * q * 1.29; };
      let depth = 0;
      for (let j = Math.max(0, cj - rr); j <= Math.min(v.nz - 1, cj + rr); j++) {
        for (let i = Math.max(0, ci - rr); i <= Math.min(v.nx - 1, ci + rr); i++) {
          const id = j * v.nx + i;
          if (v.ids[id] < 0) continue;
          const qx = v.x0 + (i + 0.5) * v.c, qz = v.z0 + (j + 0.5) * v.c;
          const r = Math.hypot(qx - x, qz - z) / R;
          if (r > 1.4) continue;
          if (opts.raise && r >= 1) continue;
          const base = this.H + v.base[id] * v.step;
          const top = v.top[id];
          const target = opts.raise
            ? B.parts.raiseProfile(top, r, opts.raise, base)
            : B.parts.craterProfile(top, r, D, this.DEEP, base + 2.4);
          if (r < 0.25) depth = Math.max(depth, (base - target) / v.c);
          const sc = opts.raise ? (r < 1 ? 0.5 + 0.4 * (1 - r) : 0) : r < 1.1 ? Math.min(1, (1.1 - r) * 1.3) : 0;
          aff.push({ id, from: top, to: target, scorch: Math.max(v.alb[id * 4 + 3], sc * 255) });
          if (opts.instant || opts.raise) continue;
          // blocos arrancados voam (ou são sugados)
          const n = Math.min(4, Math.floor((top - target) / (v.c * 0.9)));
          const o = id * 4;
          for (let b = 0; b < n; b++) {
            const a = Math.atan2(qz - z, qx - x) + (rng() - 0.5) * 0.9;
            const out = (1.5 + rng() * 5.5) * (0.6 + 0.6 * Math.min(k, 3)) * (1.15 - r) * (opts.lift || 1);
            const d = {
              x: qx, y: top - b * v.c, z: qz,
              vx: Math.cos(a) * out, vz: Math.sin(a) * out, vy: (3 + rng() * 7) * (0.6 + 0.5 * Math.min(k, 4)) * (1.2 - r) * (opts.lift || 1),
              ax: rng() - 0.5, ay: rng() - 0.5, az: rng() - 0.5, w: 3 + rng() * 10,
              size: v.c * (0.8 + rng() * 0.2), t0: t0 + r * 0.06,
              cr: b ? 0.13 : col(o, 0), cg: b ? 0.085 : col(o, 1), cb: b ? 0.055 : col(o, 2),
              heat: !opts.cold && r < 0.55 && rng() < 0.6 ? 1 - r : 0,
            };
            if (pull) { d.pull = pull; d.dur = 1.1 + rng() * 1.4; d.t0 = t0 + (1 - r) * 0.3 + rng() * spread; d.heat = 0; }
            batch.push(d);
          }
        }
      }
      const bl = { t0, aff, rect: [ci - rr, cj - rr, ci + rr, cj + rr], dur: opts.dur || (pull ? spread + 1 : 0.45) };
      if (opts.instant) this._dig(bl, 1);
      else {
        this.debris.add(batch, rng);
        if (aff.length) v.blasts.push(bl);
      }
      if (aff.length) this.history.push(Object.assign({ x: +x.toFixed(3), z: +z.toFixed(3), k: +k.toFixed(3) }, B.parts.shapeOpts(opts)));
      return depth;
    }

    _dig(bl, dig) {
      const v = this.vox;
      for (const a of bl.aff) {
        v.top[a.id] = a.from + (a.to - a.from) * dig;
        const s = a.scorch * dig;
        if (s > v.alb[a.id * 4 + 3]) v.alb[a.id * 4 + 3] = s;
      }
      if (bl.aff.length) this._touch(...bl.rect);
      if (dig >= 1) { bl.done = true; this._flood(bl); }
    }

    /** marca o que ficou abaixo do mar e encostado nele: a água entra e não sai mais */
    _flood(bl) {
      const v = this.vox, I = this.idTex.mipmaps[0].data, nx = v.nx;
      const low = (p) => v.ids[p] >= 0 && I[p * 4 + 2] !== 255 && v.top[p] < -0.06;
      const wet = (p) => v.ids[p] < 0 || I[p * 4 + 2] === 255;
      const st = [];
      for (const a of bl.aff) if (low(a.id) && (wet(a.id - 1) || wet(a.id + 1) || wet(a.id - nx) || wet(a.id + nx))) st.push(a.id);
      let i0 = 1e9, j0 = 1e9, i1 = -1, j1 = -1;
      while (st.length) {
        const p = st.pop();
        if (!low(p)) continue;
        I[p * 4 + 2] = 255;
        const i = p % nx, j = (p / nx) | 0;
        i0 = Math.min(i0, i); i1 = Math.max(i1, i); j0 = Math.min(j0, j); j1 = Math.max(j1, j);
        st.push(p - 1, p + 1, p - nx, p + nx);
      }
      if (i1 >= 0) { this._mips(i0, j0, i1, j1, true); this._send(this.idTex, i0, j0, i1, j1); }
    }

    /** anima crateras e blocos voadores no tempo t da tomada */
    updateBlocks(t) {
      const v = this.vox;
      for (const bl of v.blasts) {
        const tt = t - bl.t0;
        if (bl.done || tt < 0) continue;
        this._dig(bl, 1 - Math.pow(1 - Math.min(1, tt / bl.dur), 3));
      }
      if (v.blasts.length > 40) v.blasts = v.blasts.filter((b) => !b.done);
      this.debris.update(t, this._ground || (this._ground = (x, z) => this.groundAt(x, z)), this);
    }

    /** refaz crateras salvas (sem animação) */
    restore(list) {
      const r = () => 0.5;
      for (const h of list || []) {
        if (h && isFinite(h.x) && isFinite(h.z) && isFinite(h.k)) this.blast(h.x, h.z, h.k, 0, r, Object.assign(B.parts.shapeOpts(h), { instant: true }));
      }
    }

    /** esconde blocos voadores (mudança de tomada) e termina as crateras pela metade */
    clearDebris() {
      this.debris.clear();
      for (const bl of this.vox.blasts) if (!bl.done) this._dig(bl, 1);
      this.vox.blasts = [];
    }

    /** volta o terreno ao original */
    resetBlocks() {
      const v = this.vox;
      this.clearDebris();
      const I = this.idTex.mipmaps[0].data;
      // só os retângulos mexidos
      for (const h of this.history) {
        let wet = false;
        const R = (h.R || (1.1 + 2.1 * h.k) * (this.S / 2) * 1.25) * 1.4 + v.c * 2;
        const i0 = Math.max(0, Math.floor((h.x - R - v.x0) / v.c)), i1 = Math.min(v.nx - 1, Math.floor((h.x + R - v.x0) / v.c));
        const j0 = Math.max(0, Math.floor((h.z - R - v.z0) / v.c)), j1 = Math.min(v.nz - 1, Math.floor((h.z + R - v.z0) / v.c));
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const p = j * v.nx + i; if (v.ids[p] >= 0) { v.top[p] = this.H + v.base[p] * v.step; v.alb[p * 4 + 3] = 0; if (I[p * 4 + 2] === 255) { I[p * 4 + 2] = this._edge(p); wet = true; } } }
        this._touch(i0, j0, i1, j1);
        if (wet) { this._mips(i0, j0, i1, j1, true); this._send(this.idTex, i0, j0, i1, j1); }
      }
      this.history = [];
      if (this.water) this.water.reset();
    }

    /** ponto de terra ao acaso: um terço das vezes no Brasil, o resto pelo mundo */
    randomPoint(r) {
      const v = this.vox, br = r() < 0.34, b = this.brasil;
      for (let k = 0; k < 4000; k++) {
        const x = br ? b.minX + (b.maxX - b.minX) * r() : this.minX + (this.maxX - this.minX) * r();
        const z = br ? b.minZ + (b.maxZ - b.minZ) * r() : this.pz(74) + (this.pz(-56) - this.pz(74)) * r();
        const id = this.pick(x, z);
        if (id < 0 || (br && id < 1000)) continue;
        // evita a beirada: exige terra também um pouco ao redor
        let ok = true;
        for (let a = 0; a < 6 && ok; a++) if (this.pick(x + Math.cos(a * 1.047) * 0.8, z + Math.sin(a * 1.047) * 0.8) < 0) ok = false;
        if (ok) return { x, z, state: id };
      }
      return { x: 0, z: 0, state: this.pick(0, 0) };
    }

    setDim(d) { this._dim = d; }

    /** mostra/esconde o mapa (as estrelas continuam para o modo globo) */
    setMapVisible(v) {
      for (const o of [this.land, this.ocean, this.debrisMesh]) o.visible = v;
      this.flood.visible = v && this.water.on;
      if (this.water) this.water.setVisible(v);
      if (!v) this.beam.hide();
    }

    setHover(i) { this.landU.uHover.value = i; }
    setSelected(i) { this.landU.uSel.value = i; }

    _buildOcean() {
      this.sea = new B.Ocean(this.gfx.r, { n: B.lowEnd ? 128 : 256 });
      this.oceanU = Object.assign({}, this.u, this.heightU, this.gfx.light.out, this.gfx.reflU, this.sea.u, {
        uSeaC: { value: new THREE.Vector2() },
        uMesh: { value: new THREE.Vector3() },
        uGrid: { value: lin('#2c6f78', 0.05) },
        uGridHi: { value: lin('#ffae42', 0.07) },
        uHaloCol: { value: lin('#27a597', 0.55) },
        uHalo: { value: this.haloTex },
        uGeo2: { value: new THREE.Vector4(this.lon0, this.lat0, this.kx * this.S, this.S) },
      });
      // o miolo da malha tem o passo da simulação da água: queda d'água sai reta, sem dentes
      const [dx, core, gr] = B.lowEnd ? [this.vox.c, 11, 1.07] : B.strongGPU ? [this.vox.c / 2, 24, 1.02] : [this.vox.c / 2, 12, 1.035];
      const g = B.oceanPatch(dx, core, gr, 1500);
      this.oceanU.uMesh.value.set(dx, core, (gr - 1) / (this.vox.c / 2));
      this.ocean = new THREE.Mesh(g, new THREE.ShaderMaterial({
        uniforms: this.oceanU, vertexShader: OCEAN_VERT(), fragmentShader: OCEAN_FRAG(), defines: { ...this.defs },
      }));
      this.ocean.frustumCulled = false;
      const pre = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: this.oceanU, vertexShader: OCEAN_VERT(), fragmentShader: OCEAN_PRE, colorWrite: false }));
      pre.frustumCulled = false;
      pre.layers.set(2);
      this.ocean.add(pre);
      this.group.add(this.ocean);
      const g2 = B.lowEnd ? B.oceanPatch(dx, 11, 1.07, 40) : B.oceanPatch(dx, core, gr, 75);
      const fd = { FLOOD: 1 };
      this.flood = new THREE.Mesh(g2, new THREE.ShaderMaterial({ uniforms: this.oceanU, vertexShader: OCEAN_VERT(), fragmentShader: OCEAN_FRAG(), defines: { ...this.defs, ...fd } }));
      const pre2 = new THREE.Mesh(g2, new THREE.ShaderMaterial({ uniforms: this.oceanU, vertexShader: OCEAN_VERT(), fragmentShader: OCEAN_PRE, colorWrite: false, defines: fd }));
      this.flood.frustumCulled = pre2.frustumCulled = false;
      pre2.layers.set(2);
      this.flood.add(pre2);
      this.group.add(this.flood);
      const c = this.vox.c;
      this.water = new B.Water(this.gfx.r, this.u, this.heightU, this.sea, {
        frag: BED_FRAG,
        uniforms: { uMaskRect: this.heightU.uMaskRect, uCell: this.heightU.uCell, uHeight: this.heightU.uHeight, uIdTex: this.heightU.uIdTex, uHalo: { value: this.haloTex } },
      }, { dx: c / 2, x0: this.vox.x0, z0: this.vox.z0, spray: B.lowEnd ? 2500 : 9000 });
      this.group.add(this.water.spray);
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
  }

  B.SCENE_GLSL = SCENE_GLSL;
  B.makeSceneUniforms = makeSceneUniforms;
  B.Stage = Stage;
  B.WorldMap = WorldMap;
})();
