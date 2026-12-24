/* Fumaça como fluido de verdade, simulada na placa de vídeo.
   Uma grade 3D (guardada em fatias dentro de texturas 2D) acompanha a explosão e leva velocidade,
   densidade, calor e poeira. A cada passo:
     1 tudo é carregado pela própria corrente     4 pressão: a corrente deixa de comprimir o ar
     2 a explosão empurra e solta fumaça          5 luz: sombra do sol, claridade do céu, brilho do fogo
     3 o calor sobe, os redemoinhos se mantêm     6 mapa de vazios, para o desenho pular o que não tem nada
   O terreno é obstáculo: a fumaça escorre pelas crateras e contorna os morros.
   É simulação para imagem, sem unidades reais: nada aqui calcula energia, alcance ou danos. */
(function () {
  'use strict';
  const B = (window.BFX = window.BFX || {});
  if (!window.THREE) return;
  const THREE = window.THREE;
  const NPUSH = 4;

  // ------------------------------------------------------------ leitura da grade (todos os passes)
  const ATLAS = /* glsl */ `
    uniform vec3 uGMin;      // canto da grade no mundo
    uniform float uGh;       // lado da célula
    uniform vec4 uG;         // células (x e z), células (y), fatias por linha, linhas
    ivec2 gAt(ivec3 c) { int n = int(uG.x), tx = int(uG.z); return ivec2((c.y % tx) * n + c.x, (c.y / tx) * n + c.z); }
    ivec3 gCell(ivec2 p) { int n = int(uG.x); ivec2 t = p / n; return ivec3(p.x - t.x * n, t.y * int(uG.z) + t.x, p.y - t.y * n); }
    vec4 triG(sampler2D s, vec3 g, vec4 G) {
      g.xz = clamp(g.xz, 0.5, G.x - 0.5);
      float y = clamp(g.y - 0.5, 0.0, G.y - 1.0);
      float y0 = floor(y), y1 = min(y0 + 1.0, G.y - 1.0);
      vec2 iv = 1.0 / (G.zw * G.x);
      vec2 a = (vec2(mod(y0, G.z), floor(y0 / G.z)) * G.x + g.xz) * iv;
      vec2 b = (vec2(mod(y1, G.z), floor(y1 / G.z)) * G.x + g.xz) * iv;
      return mix(textureLod(s, a, 0.0), textureLod(s, b, 0.0), y - y0);
    }
  `;
  const SOLID = /* glsl */ `
    uniform sampler2D uGround;
    bool solid(ivec3 c) { return uGMin.y + (float(c.y) + 0.5) * uGh < texelFetch(uGround, clamp(c.xz, ivec2(0), ivec2(int(uG.x) - 1)), 0).r; }
    bool inside(ivec3 c) { int n = int(uG.x); return c.x >= 0 && c.z >= 0 && c.x < n && c.z < n && c.y >= 0 && c.y < int(uG.y); }
  `;

  // ------------------------------------------------------------ o que os outros shaders enxergam
  B.GRID_GLSL = ATLAS + /* glsl */ `
    uniform float uGridOn;
    uniform sampler2D uGD;    // densidade, calor, poeira, idade (1 = nova)
    uniform sampler2D uGL;    // sombra do sol, sombra do céu, brilho do fogo, densidade borrada
    vec4 gridAt(vec3 P) { return triG(uGD, (P - uGMin) / uGh, uG); }
    vec4 gridLight(vec3 P) { return triG(uGL, (P - uGMin) / (uGh * 2.0), vec4(uG.xy * 0.5, uG.z * 0.5, uG.w)); }
    bool gridHit(vec3 ro, vec3 rd, out float t0, out float t1) {
      vec3 iv = 1.0 / (rd + vec3(equal(rd, vec3(0.0))) * 1e-6);
      vec3 a = (uGMin - ro) * iv, b = (uGMin + uG.xyx * uGh - ro) * iv;
      vec3 lo = min(a, b), hi = max(a, b);
      t0 = max(max(lo.x, max(lo.y, lo.z)), 0.0);
      t1 = min(hi.x, min(hi.y, hi.z));
      return t1 > t0;
    }
    // some aos poucos perto das paredes da grade, para não aparecer um corte reto
    float gridEdge(vec3 P) {
      vec3 u = (P - uGMin) / (uG.xyx * uGh);
      vec3 e = min(u, 1.0 - u);
      return smoothstep(0.0, 0.07, min(e.x, e.z)) * smoothstep(0.0, 0.07, 1.0 - u.y);
    }
  `;

  /** desenho da fumaça simulada: vai dentro de FIELD_GLSL (usa as cores e luzes de lá) */
  B.GRID_MARCH_GLSL = /* glsl */ `
    uniform sampler2D uGA;    // coordenadas levadas pela corrente, em duas fases que se revezam
    uniform sampler2D uGB;
    uniform sampler2D uGV;    // velocidade
    uniform sampler2D uGO;    // vazios
    uniform vec4 uPhase;      // peso da fase A, peso da fase B, segundos desde o último passo, frequência do detalhe
    uniform vec3 uShiftA;
    uniform vec3 uShiftB;
    // densidade com detalhe; saem também o calor modulado pelas dobras e a leitura crua
    float gridDetail(vec3 P, float far, out vec4 d, out float bump, out vec4 L) {
      vec3 g = (P - uGMin) / uGh;
      g -= triG(uGV, g, uG).xyz * uPhase.z / uGh;
      d = triG(uGD, g, uG);
      L = gridLight(P);
      bump = 0.5;
      float base = min(d.r, 1.0) * 0.35 + min(L.a, 1.0) * 0.80;
      if (base < 0.05) return 0.0;
      vec3 q = P - uO;
      vec3 qa = (q + triG(uGA, g, uG).xyz) * uPhase.w + uShiftA;
      vec3 qb = (q + triG(uGB, g, uG).xyz) * uPhase.w + uShiftB;
      float big = N3(qa).r * uPhase.x + N3(qb).r * uPhase.y;
      float mid = N3(qa * 2.7 + 0.31).b * uPhase.x + N3(qb * 2.7 + 0.31).b * uPhase.y;
      float fin = far > 0.5 ? mid : N3(qa * 7.3 + 0.17).b * uPhase.x + N3(qb * 7.3 + 0.17).b * uPhase.y;
      // misturar duas fases achata o contraste: devolve
      float k = 1.0 / sqrt(uPhase.x * uPhase.x + uPhase.y * uPhase.y);
      big = clamp((big - 0.58) * k + 0.58, 0.0, 1.0);
      mid = clamp((mid - 0.52) * k + 0.52, 0.0, 1.0);
      fin = clamp((fin - 0.52) * k + 0.52, 0.0, 1.0);
      float old = 1.0 - clamp(d.a, 0.0, 1.0);
      float det = mid * 0.62 + fin * 0.38;
      // fumaça nova é couve-flor; a velha se desfaz em fiapos
      det = mix(det, 1.0 - abs(det * 2.0 - 1.02) * 1.35, old * 0.62);
      bump = big * 0.50 + mid * 0.30 + fin * 0.20;
      float er = (1.0 - big) * 0.80 + (1.0 - det) * mix(0.52, 0.60, old);
      // nova: as dobras mordem a borda; velha: afina por igual e fica meio transparente
      float e = mix(base - er * mix(1.0, 0.50, smoothstep(0.55, 1.12, base)) + 0.04, base * (1.12 - er * 1.05), 0.30 + 0.60 * old);
      float s = smoothstep(0.0, mix(0.16, 0.50, old), e);
      return s * mix(1.0, clamp(base * 1.5, 0.0, 1.0), old) * gridEdge(P);
    }
    vec4 marchGrid(vec3 ro, vec3 rd, float tmax, float jit, int steps, int detail) {
      float t0, t1;
      if (!gridHit(ro, rd, t0, t1)) return vec4(0.0);
      t1 = min(t1, tmax);
      if (t1 <= t0) return vec4(0.0);
      float ds = max(uGh * (steps > 100 ? 0.55 : steps > 70 ? 0.72 : 1.0), (t1 - t0) / float(steps * 2));
      float t = t0 + ds * jit;
      vec3 acc = vec3(0.0);
      float T = 1.0;
      float cs = dot(rd, uKeyDir);
      vec3 ph = vec3(mix(hg(cs, 0.74), hg(cs, -0.22), 0.40), mix(hg(cs, 0.42), hg(cs, -0.12), 0.45), 1.0);
      vec3 skyT = (skyLod(vec3(0.0, 1.0, 0.0), 6.0) * 0.75 + uAmbient * 0.55 * uDim) * (1.0 + 1.3 * uCover);
      vec3 skyB = uAmbient * (0.30 + 0.45 * uCover) * uDim;
      float cw = uGh * 8.0;
      ivec3 on = ivec3(uG.xyx) / 8;
      vec3 iv = 1.0 / (rd + vec3(equal(rd, vec3(0.0))) * 1e-6);
      for (int i = 0; i < steps * 2 + 60; i++) {
        if (t > t1 || T < 0.010) break;
        vec3 P = ro + rd * t;
        ivec3 oc = clamp(ivec3(floor((P - uGMin) / cw)), ivec3(0), on - 1);
        if (texelFetch(uGO, ivec2(oc.y * on.x + oc.x, oc.z), 0).r < 0.012) {
          // bloco vazio: pula direto para a saída dele
          vec3 e = (uGMin + (vec3(oc) + step(vec3(0.0), rd)) * cw - ro) * iv;
          t = max(min(e.x, min(e.y, e.z)), t) + ds * (0.15 + 0.85 * jit);
          continue;
        }
        vec4 d, L; float bump;
        float far = t > uGh * 420.0 ? 1.0 : 0.0;
        float s = gridDetail(P, far, d, bump, L);
        if (s <= 0.003) { t += ds; continue; }
        float sig = s * uDens;
        float od = L.r;
        // um passo com detalhe na direção do sol desenha as dobras
        for (int j = 0; j < detail; j++) {
          vec4 d2, l2; float b2;
          float l = uGh * (1.6 + 2.6 * float(j));
          od += gridDetail(P + uKeyDir * l, 1.0, d2, b2, l2) * uGh * (2.0 + 1.8 * float(j)) * 0.85;
        }
        od *= uDens;
        float sun = ph.x * exp(-od) + 0.50 * ph.y * exp(-od * 0.40) + 0.27 * ph.z * exp(-od * 0.14);
        float powder = 1.0 - exp(-od * 1.3 - sig * 0.35);
        float dust = clamp(d.b / max(d.r, 0.02), 0.0, 1.0);
        float tone = 0.82 + 0.40 * N3((P - uO) * uPhase.w * 0.45 + uSeed.yzx).g;
        vec3 alb = mix(uAlb, uDust, dust) * tone;
        float ao = exp(-L.g * uDens * 0.55) * (0.50 + 0.50 * smoothstep(0.30, 0.80, bump));
        vec3 li = uKeyCol * uDim * 0.50 * sun * mix(0.50 + powder * 0.80, 1.0, 0.35 + 0.35 * max(cs, 0.0)) + mix(skyB, skyT, 0.35 + 0.65 * ao) * (0.10 + 0.90 * ao);
        // o fogo ilumina a fumaça por dentro
        float glow = L.b * (0.55 + 0.75 * (1.0 - bump));
        vec3 em = vec3(0.0);
        vec3 fcol = mix(uMid, uCore, clamp(L.b * 0.22, 0.0, 0.45));
        li += fcol * glow * 1.15;
        em += fcol * glow * 0.020;
        vec3 fd = P - uO - uFireP;
        li += uFireC / (1.0 + dot(fd, fd) * 0.35) * (1.0 - 0.6 * s) * 0.6;
        for (int k = 0; k < NL; k++) {
          vec3 ld = uLightPos[k] - P;
          float qd = dot(ld, ld) / max(uLightRange[k] * uLightRange[k], 0.01);
          li += uLightCol[k] * (0.05 / (1.0 + qd));
        }
        // as dobras mostram o interior quente; as pontas esfriam e viram fuligem
        float h = d.g * max(2.55 - 3.30 * bump + 0.45 * s, 0.0);
        vec3 fire = mix(uMid, uDust, uIris * smoothstep(0.42, 0.62, N3((P - uO) * uShape.x * 0.55 + uSeed.zxy).g));
        em += fire * (0.55 * h * h * h + 1.15 * pow(max(h - 0.45, 0.0), 2.0)) * vec3(1.0, 0.45 + 0.55 * min(h, 1.0), 0.4 + 0.6 * min(h, 1.0))
            + uCore * 1.9 * pow(max(h - 0.95, 0.0), 1.6);
        float a = exp(-sig * ds);
        acc += T * (1.0 - a) * (alb * li + em);
        T *= a;
        t += ds;
      }
      return vec4(min(acc, vec3(40.0)), 1.0 - T);
    }
    // versão barata, para o espelho da água
    vec4 marchGridLite(vec3 ro, vec3 rd, float tmax, float jit, int steps) {
      float t0, t1;
      if (!gridHit(ro, rd, t0, t1)) return vec4(0.0);
      t1 = min(t1, tmax);
      if (t1 <= t0) return vec4(0.0);
      float ds = (t1 - t0) / float(steps);
      float t = t0 + ds * jit, T = 1.0;
      vec3 acc = vec3(0.0);
      for (int i = 0; i < steps; i++) {
        vec3 P = ro + rd * t;
        t += ds;
        vec4 d = gridAt(P);
        if (d.r < 0.02) continue;
        float n = N3((P - uO) * uPhase.w).r;
        float s = smoothstep(0.0, 0.5, d.r * 1.1 - (1.0 - n) * 0.7) * gridEdge(P);
        vec4 L = gridLight(P);
        vec3 alb = mix(uAlb, uDust, clamp(d.b / max(d.r, 0.02), 0.0, 1.0));
        float h = d.g * max(2.4 - 3.0 * n, 0.0);
        vec3 li = uKeyCol * uDim * 0.30 * (exp(-L.r * uDens * 0.5) + 0.3) + uAmbient * uDim * (0.2 + 0.6 * exp(-L.g * uDens * 0.5)) + uMid * L.b;
        vec3 em = uMid * (0.55 * h * h * h + 1.15 * pow(max(h - 0.45, 0.0), 2.0)) + uCore * 1.9 * pow(max(h - 0.95, 0.0), 1.6);
        float a = exp(-s * uDens * ds);
        acc += T * (1.0 - a) * (alb * li + em);
        T *= a;
        if (T < 0.03) break;
      }
      return vec4(min(acc, vec3(40.0)), 1.0 - T);
    }
  `;

  // ------------------------------------------------------------ passos da simulação
  // 1 carrega tudo pela corrente. A grade pode ter andado ou crescido: lê nas medidas antigas
  const ADVECT = ATLAS + /* glsl */ `
    layout(location = 1) out vec4 oD;
    layout(location = 2) out vec4 oA;
    layout(location = 3) out vec4 oB;
    uniform sampler2D uV;
    uniform sampler2D uD;
    uniform sampler2D uA;
    uniform sampler2D uB;
    uniform vec4 uOld;       // canto e célula do passo anterior
    uniform float uDt;
    uniform vec4 uLoss;      // dissipação, esfriamento, atrito, envelhecimento
    uniform vec2 uZero;      // fase que recomeça agora
    void main() {
      vec3 x = uGMin + (vec3(gCell(ivec2(gl_FragCoord.xy))) + 0.5) * uGh;
      float ih = 1.0 / uOld.w;
      vec3 v = triG(uV, (x - uOld.xyz) * ih, uG).xyz;
      v = triG(uV, (x - v * uDt * 0.5 - uOld.xyz) * ih, uG).xyz;
      vec3 xb = x - v * uDt;
      vec3 g = (xb - uOld.xyz) * ih;
      bool ok = all(greaterThan(g, vec3(0.0))) && all(lessThan(g, uG.xyx));
      vec4 V = ok ? triG(uV, g, uG) : vec4(0.0);
      vec4 D = ok ? triG(uD, g, uG) : vec4(0.0);
      vec3 a = ok ? triG(uA, g, uG).xyz : vec3(0.0);
      vec3 b = ok ? triG(uB, g, uG).xyz : vec3(0.0);
      gl_FragColor = vec4(V.xyz * exp(-uLoss.z * uDt), 0.0);
      float thin = 1.0 - smoothstep(0.15, 0.95, D.r);
      float keep = exp(-uLoss.x * uDt * (0.35 + 1.3 * thin));
      D.rb *= keep;
      D.r = max(D.r - uDt * 0.007, 0.0);
      D.b = min(max(D.b - uDt * 0.007, 0.0), D.r);
      D.g = max(D.g * exp(-uLoss.y * uDt * (0.55 + 1.6 * thin)) - uDt * 0.03, 0.0);
      D.a = clamp(D.a * exp(-uLoss.w * uDt), 0.0, 1.0);
      // a mistura da grade borra a nuvem; isto devolve a borda enquanto ela é nova
      float gn = 1.0 + uDt * 5.5 * (0.15 + 0.85 * D.a) * (1.0 - min(D.r, 1.0)) * (D.r - 0.24);
      D.rb *= max(gn, 0.0);
      if (D.r <= 0.0) D = vec4(0.0);
      oD = D;
      oA = vec4(uZero.x > 0.5 ? vec3(0.0) : clamp(xb + a - x, -60.0, 60.0), 1.0);
      oB = vec4(uZero.y > 0.5 ? vec3(0.0) : clamp(xb + b - x, -60.0, 60.0), 1.0);
    }
  `;
  const CURL = ATLAS + /* glsl */ `
    uniform sampler2D uV;
    vec3 f(ivec3 c) { return texelFetch(uV, gAt(clamp(c, ivec3(0), ivec3(uG.xyx) - 1)), 0).xyz; }
    void main() {
      ivec3 c = gCell(ivec2(gl_FragCoord.xy));
      ivec3 X = ivec3(1, 0, 0), Y = ivec3(0, 1, 0), Z = ivec3(0, 0, 1);
      vec3 dx = f(c + X) - f(c - X), dy = f(c + Y) - f(c - Y), dz = f(c + Z) - f(c - Z);
      vec3 w = vec3(dy.z - dz.y, dz.x - dx.z, dx.y - dy.x) * 0.5;
      gl_FragColor = vec4(w, length(w));
    }
  `;
  // 2 e 3: forças do ar (uma vez) e o empurrão de cada nuvem que está nascendo
  const FORCE = () => B.SCENE_GLSL + B.FIELD_GLSL + SOLID + /* glsl */ `
    layout(location = 1) out vec4 oD;
    uniform sampler2D uV;
    uniform sampler2D uD;
    uniform sampler2D uW;
    uniform float uDt;
    uniform float uFirst;
    uniform float uTurbF;         // escala da turbulência
    uniform vec4 uAir;            // empuxo, peso, redemoinho, turbulência
    uniform vec3 uWindV;
    uniform vec4 uPushA[${NPUSH}];  // centro, raio
    uniform vec4 uPushB[${NPUSH}];  // sopro para fora, para cima, giro, calor
    uniform vec4 uCapV;           // subida, abertura do anel, engorda, giro do anel
    uniform vec4 uStemV;          // subida da coluna, avanço da saia, vento no topo (x, z)
    uniform vec2 uGuide;          // quanto a forma manda: na densidade, na corrente
    float wl(ivec3 c) { return texelFetch(uW, gAt(clamp(c, ivec3(0), ivec3(uG.xyx) - 1)), 0).a; }
    void main() {
      ivec2 px = ivec2(gl_FragCoord.xy);
      ivec3 c = gCell(px);
      vec4 V = texelFetch(uV, px, 0), D = texelFetch(uD, px, 0);
      vec3 x = uGMin + (vec3(c) + 0.5) * uGh;
      if (solid(c)) { gl_FragColor = vec4(0.0); oD = vec4(0.0); return; }
      if (uFirst > 0.5) {
        V.w = 0.0;
        float m = clamp(D.r * 1.5, 0.0, 1.0);
        V.y += uDt * (uAir.x * D.g - uAir.y * (D.r + D.b * 0.8));
        ivec3 X = ivec3(1, 0, 0), Y = ivec3(0, 1, 0), Z = ivec3(0, 0, 1);
        vec4 w = texelFetch(uW, px, 0);
        vec3 gr = vec3(wl(c + X) - wl(c - X), wl(c + Y) - wl(c - Y), wl(c + Z) - wl(c - Z));
        vec3 fc = cross(gr / (length(gr) + 1e-4), w.xyz) * uAir.z / uGh * m;
        V.xyz += clamp(fc * uDt, -1.2, 1.2);
        // ar agitado: quebra a simetria e solta rolos menores
        vec3 q = x * uTurbF + vec3(0.0, -uTime * 0.05, uTime * 0.03);
        vec3 tb = vec3(N3(q).g - N3(q + 0.37).g, N3(q + 0.61).g - N3(q + 0.13).g, N3(q + 0.83).g - N3(q + 0.29).g);
        V.xyz += tb * uAir.w * uDt * m * (0.5 + min(D.g, 2.0) + 0.35 * length(V.xyz));
        float hg0 = clamp((x.y - uGMin.y) / (uG.y * uGh), 0.0, 1.0);
        V.xz += (uWindV.xz * (0.35 + 1.1 * hg0) - V.xz) * (1.0 - exp(-uDt * uWindV.y * (0.25 + 0.75 * hg0)));
        for (int i = 0; i < ${NPUSH}; i++) {
          vec4 a = uPushA[i], b = uPushB[i];
          if (a.w <= 0.0) continue;
          vec3 r = (x - a.xyz) / a.w;
          float k = exp(-dot(r, r));
          V.xyz += (r * b.x + vec3(0.0, b.y, 0.0) + vec3(-r.z, 0.0, r.x) * b.z) * k * uDt;
          D.g += b.w * k * uDt * step(0.02, D.r);
        }
      }
      // a nuvem que nasce: mesma forma de antes, agora como fonte
      if (uGuide.x + uGuide.y > 0.0) {
        vec3 p = x - uO;
        if (uDrift.z > 0.0) p.xz -= uDrift.xy * pow(clamp(p.y / uDrift.z, 0.0, 1.6), 1.6);
        float deep = min(p.y, 0.0);
        p.y = max(p.y, 0.04);           // a poeira enche a cratera
        vec3 w; vec2 q;
        float sd = shape(p, w, q);
        float amp = max(uShape.y * mix(1.0, 0.45, smoothstep(0.5, 0.9, w.y)) * mix(1.0, 0.65, smoothstep(0.5, 0.85, w.z)), uGh);
        float lump = N3(flow(p, w, q) * uShape.x + uSeed).r;
        float e = -sd + (lump - 0.62) * amp * 1.25;
        float in0 = smoothstep(-uGh * 0.6, uGh * 1.6 + amp * 0.18, e) * smoothstep(-5.0, -2.0, deep);
        if (in0 > 0.0) {
          float kd = 1.0 - exp(-uDt * uGuide.x);
          float add = max(in0 - D.r, 0.0) * kd;
          D.b += add * w.z + max(in0 * w.z - D.b - add * w.z, 0.0) * kd * 0.35;
          D.r += add;
          float ht = dot(w, uHeatA) * in0;
          D.g += max(ht - D.g, 0.0) * kd;
          D.a = max(D.a, in0 * min(1.0, kd * 6.0));
          float kv = (1.0 - exp(-uDt * uGuide.y)) * in0;
          float r = max(length(p.xz), 1e-3);
          vec2 rd2 = p.xz / r;
          float ql = max(length(q), 1e-3);
          float tube = clamp(ql / max(uCap.z, 0.05), 0.0, 1.3);
          // capa: sobe, abre, engorda e rola em volta do anel (por dentro sobe, por fora desce)
          vec2 cv = vec2(uCapV.y * clamp(r / max(uCap.y, 0.1), 0.0, 1.4), uCapV.x) + q / ql * tube * uCapV.z + vec2(q.y, -q.x) / max(uCap.z, 0.05) * uCapV.w;
          vec3 vc = vec3(rd2.x * cv.x, cv.y, rd2.y * cv.x);
          vec3 vs = vec3(-rd2.x * 0.25, 1.0, -rd2.y * 0.25) * uStemV.x;
          float fr = clamp(r / max(uSkirt.x, 0.1), 0.0, 1.1);
          vec3 vk = vec3(rd2.x, 0.10 + 0.55 * smoothstep(0.75, 1.0, fr), rd2.y) * vec3(1.0, 0.7, 1.0) * uStemV.y * fr;
          vec3 vt = vc * w.x + vs * w.y + vk * w.z;
          vt.xz += uStemV.zw * clamp(p.y / max(uDrift.z, 0.5), 0.0, 1.3);
          V.xyz = mix(V.xyz, vt, kv);
          V.w = max(V.w, uGh * 2.4 * max(uCapV.z, 0.0) / max(uCap.z, 0.1) * w.x * kv);
        }
      }
      gl_FragColor = V;
      oD = min(D, vec4(1.6, 4.0, 1.6, 1.0));
    }
  `;
  const DIV = ATLAS + SOLID + /* glsl */ `
    uniform sampler2D uV;
    vec3 f(ivec3 c, vec3 o) { if (!inside(c)) return o; return solid(c) ? vec3(0.0) : texelFetch(uV, gAt(c), 0).xyz; }
    void main() {
      ivec3 c = gCell(ivec2(gl_FragCoord.xy));
      ivec3 X = ivec3(1, 0, 0), Y = ivec3(0, 1, 0), Z = ivec3(0, 0, 1);
      vec4 o = texelFetch(uV, ivec2(gl_FragCoord.xy), 0);
      if (solid(c)) { gl_FragColor = vec4(0.0); return; }
      float d = f(c + X, o.xyz).x - f(c - X, o.xyz).x + f(c + Y, o.xyz).y - f(c - Y, o.xyz).y + f(c + Z, o.xyz).z - f(c - Z, o.xyz).z;
      gl_FragColor = vec4(0.5 * d - o.w, 0.0, 0.0, 1.0);
    }
  `;
  const JACOBI = ATLAS + SOLID + /* glsl */ `
    uniform sampler2D uP;
    uniform sampler2D uDv;
    float f(ivec3 c, float o) { if (!inside(c)) return 0.0; return solid(c) ? o : texelFetch(uP, gAt(c), 0).r; }
    void main() {
      ivec2 px = ivec2(gl_FragCoord.xy);
      ivec3 c = gCell(px);
      ivec3 X = ivec3(1, 0, 0), Y = ivec3(0, 1, 0), Z = ivec3(0, 0, 1);
      float o = texelFetch(uP, px, 0).r;
      float s = f(c + X, o) + f(c - X, o) + f(c + Y, o) + f(c - Y, o) + f(c + Z, o) + f(c - Z, o);
      gl_FragColor = vec4((s - texelFetch(uDv, px, 0).r) / 6.0, 0.0, 0.0, 1.0);
    }
  `;
  const PROJECT = ATLAS + SOLID + /* glsl */ `
    uniform sampler2D uV;
    uniform sampler2D uP;
    float f(ivec3 c, float o) { if (!inside(c)) return 0.0; return solid(c) ? o : texelFetch(uP, gAt(c), 0).r; }
    void main() {
      ivec2 px = ivec2(gl_FragCoord.xy);
      ivec3 c = gCell(px);
      if (solid(c)) { gl_FragColor = vec4(0.0); return; }
      ivec3 X = ivec3(1, 0, 0), Y = ivec3(0, 1, 0), Z = ivec3(0, 0, 1);
      float o = texelFetch(uP, px, 0).r;
      vec3 v = texelFetch(uV, px, 0).xyz;
      v -= 0.5 * vec3(f(c + X, o) - f(c - X, o), f(c + Y, o) - f(c - Y, o), f(c + Z, o) - f(c - Z, o));
      if (solid(c - Y)) v.y = max(v.y, 0.0);
      if (solid(c - X)) v.x = max(v.x, 0.0);
      if (solid(c + X)) v.x = min(v.x, 0.0);
      if (solid(c - Z)) v.z = max(v.z, 0.0);
      if (solid(c + Z)) v.z = min(v.z, 0.0);
      gl_FragColor = vec4(clamp(v, -40.0, 40.0), 0.0);
    }
  `;
  // 5 luz em meia resolução: quanta fumaça há até o sol e até o céu, e o fogo espalhado por dentro
  const LIGHT = ATLAS + /* glsl */ `
    uniform sampler2D uD;
    uniform sampler2D uLp;     // luz do passo anterior
    uniform vec4 uOld;
    uniform vec3 uKeyDir;
    uniform float uDensK;
    uniform float uSpin;
    uniform float uKeep;
    void main() {
      int n = int(uG.x) / 2, tx = int(uG.z) / 2;
      ivec2 p = ivec2(gl_FragCoord.xy), t2 = p / n;
      vec3 c = vec3(p.x - t2.x * n, t2.y * tx + t2.x, p.y - t2.y * n);
      vec3 g = (c + 0.5) * 2.0;
      float od = 0.0, s = 1.5, l = 1.2;
      for (int i = 0; i < 16; i++) {
        vec3 q = g + uKeyDir * l;
        if (q.x < 0.0 || q.z < 0.0 || q.y > uG.y || q.x > uG.x || q.z > uG.x) break;
        od += triG(uD, q, uG).r * s;
        l += s; s *= 1.17;
      }
      float up = 0.0;
      s = 2.0; l = 1.5;
      for (int i = 0; i < 9; i++) {
        vec3 q = g + vec3(0.0, l, 0.0);
        if (q.y > uG.y) break;
        vec2 o = vec2(cos(float(i) * 2.4 + uSpin), sin(float(i) * 2.4 + uSpin)) * l * 0.55;
        up += triG(uD, q + vec3(o.x, 0.0, o.y), uG).r * s;
        l += s; s *= 1.32;
      }
      float gl = 0.0;
      for (int i = 0; i < 26; i++) {
        float fi = float(i) + 0.5;
        float y = 1.0 - fi / 13.0, r = sqrt(max(1.0 - y * y, 0.0)), a = fi * 2.399963 + uSpin;
        float rad = uG.x * (0.018 + 0.17 * fract(fi * 0.618034 + uSpin * 0.159));
        vec4 d = triG(uD, g + vec3(cos(a) * r, y, sin(a) * r) * rad, uG);
        vec4 m = triG(uD, g + vec3(cos(a) * r, y, sin(a) * r) * rad * 0.5, uG);
        float h = max(d.g - 0.15, 0.0);
        gl += h * h * exp(-m.r * uDensK * rad * uGh * 0.28) / (1.0 + rad * rad * uGh * uGh * 0.55);
      }
      vec3 x = uGMin + g * uGh;
      vec4 old = triG(uLp, (x - uOld.xyz) / (uOld.w * 2.0), vec4(uG.xy * 0.5, uG.z * 0.5, uG.w));
      // densidade borrada: dá uma casca larga onde as dobras podem morder
      float bl = triG(uD, g, uG).r * 2.0;
      for (int i = 0; i < 14; i++) {
        float fi = float(i) + 0.5, y = 1.0 - fi / 7.0, r = sqrt(max(1.0 - y * y, 0.0)), a = fi * 2.399963;
        bl += triG(uD, g + vec3(cos(a) * r, y, sin(a) * r) * (i % 2 == 0 ? 1.8 : 3.4), uG).r;
      }
      gl_FragColor = vec4(mix(vec3(od * uGh, up * uGh, gl / 26.0 * 3.4), old.rgb, uKeep), bl / 16.0);
    }
  `;
  // 6 maior densidade em cada bloco de 8 x 8 x 8 (com uma célula de folga)
  const OCC = ATLAS + /* glsl */ `
    uniform sampler2D uD;
    void main() {
      int n = int(uG.x) / 8;
      ivec2 p = ivec2(gl_FragCoord.xy);
      ivec3 b = ivec3(p.x % n, p.x / n, p.y) * 8;
      float m = 0.0;
      ivec3 mx = ivec3(uG.xyx) - 1;
      for (int y = -1; y < 9; y += 1) for (int z = -1; z < 9; z += 1) for (int x = -1; x < 9; x += 1)
        m = max(m, texelFetch(uD, gAt(clamp(b + ivec3(x, y, z), ivec3(0), mx)), 0).r);
      gl_FragColor = vec4(m, 0.0, 0.0, 1.0);
    }
  `;

  const SIZES = [null, [96, 72, 12, 6, 12], [128, 96, 12, 8, 16], [160, 120, 12, 10, 20]];   // lado, altura, fatias por linha, linhas, voltas da pressão

  class Smoke {
    constructor(R, sceneU) {
      this.r = R;
      this.sceneU = sceneU;
      this.N = 0;
      this.alive = false;
      this.push = [];
      const VU = B.volU;
      this.vu = VU;
      const c = { uGMin: VU.uGMin, uGh: VU.uGh, uG: VU.uG };
      const u = (o) => Object.assign({}, c, o);
      const tex = () => ({ value: null });
      this.uGround = tex();
      this.uOld = { value: new THREE.Vector4(0, 0, 0, 1) };
      this.uDt = { value: 0.016 };
      const g = { uGround: this.uGround };
      this.mA = B.pass(ADVECT, u({ uV: tex(), uD: tex(), uA: tex(), uB: tex(), uOld: this.uOld, uDt: this.uDt, uLoss: { value: new THREE.Vector4() }, uZero: { value: new THREE.Vector2() } }));
      this.mC = B.pass(CURL, u({ uV: tex() }));
      const v4 = () => Array.from({ length: NPUSH }, () => new THREE.Vector4());
      this.mF = B.pass(FORCE(), Object.assign({}, sceneU, VU, g, {
        uV: tex(), uD: tex(), uW: tex(), uDt: this.uDt, uFirst: { value: 1 }, uTurbF: { value: 0.2 },
        uAir: { value: new THREE.Vector4() }, uWindV: { value: new THREE.Vector3() }, uPushA: { value: v4() }, uPushB: { value: v4() },
        uCapV: { value: new THREE.Vector4() }, uStemV: { value: new THREE.Vector4() }, uGuide: { value: new THREE.Vector2() },
      }), { defines: { VOL_SHAPE: 1 } });
      this.mD = B.pass(DIV, u({ ...g, uV: tex() }));
      this.mJ = B.pass(JACOBI, u({ ...g, uP: tex(), uDv: tex() }));
      this.mP = B.pass(PROJECT, u({ ...g, uV: tex(), uP: tex() }));
      this.mL = B.pass(LIGHT, u({ uD: tex(), uLp: tex(), uOld: this.uOld, uKeyDir: sceneU.uKeyDir, uDensK: { value: 3 }, uSpin: { value: 0 }, uKeep: { value: 0 } }));
      this.mO = B.pass(OCC, u({ uD: tex() }));
      this.mats = {};
      // o que o desenho precisa saber da nuvem principal
      this.vol = {
        grid: true, visible: true, origin: new THREE.Vector3(), shape: new THREE.Vector4(0.4, 0.8, 3, 0), dens: 3, iris: 0, cap: new THREE.Vector4(1, 1, 1, 1),
        core: new THREE.Vector3(1, 0.85, 0.55), mid: new THREE.Vector3(1, 0.32, 0.06), albedo: new THREE.Vector3(0.1, 0.1, 0.1), dust: new THREE.Vector3(0.3, 0.25, 0.2),
        fireP: new THREE.Vector3(), fireC: new THREE.Vector3(), seed: new THREE.Vector3(),
      };
      this.box = { x: 0, y: 0, z: 0, L: 4 };
    }

    /** chão de cada vista: um passe pequeno que devolve a altura do terreno em cada coluna da grade */
    register(id, glsl, uniforms) {
      this.mats[id] = B.pass(ATLAS + glsl + /* glsl */ `
        void main() { gl_FragColor = vec4(groundY(uGMin.xz + gl_FragCoord.xy * uGh), 0.0, 0.0, 1.0); }
      `, Object.assign({}, uniforms, { uGMin: this.vu.uGMin, uGh: this.vu.uGh, uG: this.vu.uG }));
    }

    setQuality(q) {
      const S = SIZES[q] || null;
      const n = S ? S[0] : 0;
      if (n === this.N) return;
      for (const t of this.rts || []) t.dispose();
      this.rts = [];
      this.N = n;
      this.alive = false;
      if (!n) { this.vu.uGridOn.value = 0; return; }
      const [N, NY, TX, TY, it] = S;
      this.iters = it;
      this.NY = NY;
      this.vu.uG.value.set(N, NY, TX, TY);
      const mk = (w, h, o = {}) => {
        const t = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, ...o });
        this.rts.push(t);
        return t;
      };
      const w = N * TX, h = N * TY;
      this.S = [mk(w, h, { count: 4 }), mk(w, h, { count: 4 })];
      this.J = [mk(w, h, { count: 2 }), mk(w, h, { count: 2 })];
      this.W = mk(w, h);
      this.C = mk(w, h);
      const R1 = { format: THREE.RedFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter };
      this.Dv = mk(w, h, R1);
      this.P = [mk(w, h, R1), mk(w, h, R1)];
      this.L = [mk(w / 4, h / 2), mk(w / 4, h / 2)];
      this.O = mk((N / 8) * (NY / 8), N / 8, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
      this.G = mk(N, N, { type: THREE.FloatType, format: THREE.RedFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
      this.uGround.value = this.G.texture;
      this.vu.uGO.value = this.O.texture;
      this.clear();
    }

    /** some com a fumaça agora */
    clear() { this.alive = false; this.fresh = true; this.puffs = []; this.idle = 0; this.kill = 0; this.acc = 0; this.push.length = 0; }
    /** uma tomada nova vai começar: a fumaça antiga se desfaz depressa */
    sweep() { this.kill = 1; }

    /** sopro: { p, r, out, up, spin, heat } na corrente, em unidades por segundo ao quadrado */
    blow(o) { if (this.alive && this.push.length < NPUSH) this.push.push(o); }

    _bounds(v) {
      const amp = v.shape.y;
      const top = Math.max(v.cap.x + (v.cap.z + amp) * Math.max(1, v.cap.w), v.stem.w > 0 ? v.stem.z + amp : 0);
      const wide = Math.max(v.cap.y + v.cap.z + amp * 0.8, v.skirt.w > 0 ? v.skirt.x + v.skirt.y * 0.7 : 0);
      return { x: v.origin.x + v.drift.x * 0.6, z: v.origin.z + v.drift.y * 0.6, y: v.origin.y, r: wide + Math.hypot(v.drift.x, v.drift.y) * 0.6, top };
    }

    /**
     * all: volumes visíveis (do maior para o menor); dt: segundos da cena; view: 'map' | 'globe'.
     * Devolve a lista que deve ser desenhada: a grade no lugar de todos os volumes fluidos.
     */
    collect(all, dt, view) {
      if (!this.N || !this.mats[view]) return all;
      const src = [], rest = [];
      for (const v of all) (v.fluid ? src : rest).push(v);
      if (view !== this.view) { this.view = view; this.clear(); }
      if (!src.length && !this.alive) return rest;
      if (dt > 0) {
        this.acc = Math.min((this.acc || 0) + dt, 0.05);
        // a corrente roda a 50 passos por segundo; entre dois passos o desenho avança pela velocidade
        if (this.acc >= (src.length ? 1 / 50 : 1 / 36) || !this.alive) { this._step(src, Math.max(this.acc, 1 / 240)); this.acc = 0; }
      }
      if (!this.alive) return rest;
      this.vu.uPhase.value.z = this.acc;
      return [this.vol, ...rest];
    }

    _step(src, dt) {
      const R = this.r, VU = this.vu, b = this.box, V = this.vol;
      const wind = B.tune.wind;
      if (src.length) {
        // caixa que cabe todas as nuvens; numa cena nova começa do zero
        const bs = src.map((v) => this._bounds(v));
        const far = this.alive && this.idle > 0 && bs.every((q) => Math.hypot(q.x - b.x, q.z - b.z) > b.L * 0.42);
        if (!this.alive || far || this.kill) this.clear();
        bs.forEach((q, i) => this._puff(src[i], q));
        this._frame(dt);
        if (!this.alive) { this.time = 0; this.phase = 0.5; }
        this.alive = true;
        this.idle = 0;
        const d = src[0];
        for (const n of ['origin', 'core', 'mid', 'albedo', 'dust', 'fireP', 'fireC', 'seed']) V[n].copy(d[n]);
        V.shape.copy(d.shape); V.cap.copy(d.cap); V.iris = d.iris;
        V.dens = d.dens;
        this.freq = d.shape.x * (d.detail || 1);
        this.fade = d.fade || 0;
        this.buoy = d.buoy ?? 1;
      } else {
        this.idle += dt;
        V.fireC.multiplyScalar(Math.exp(-dt * 3));
        this._frame(dt);
        this.fade = Math.min(1, 0.45 + this.idle * 0.25);
        if (this.idle > (this.kill ? 1.6 : 9) || !this.puffs.length) { this.clear(); return; }
      }
      this.time += dt;
      const h = b.L / this.N;
      const old = this.uOld.value;
      const gm = VU.uGMin.value;
      if (this.fresh) old.set(0, 0, 0, 1); else old.set(gm.x, gm.y, gm.z, VU.uGh.value);
      gm.set(b.x - b.L / 2, b.y, b.z - b.L / 2);
      VU.uGh.value = h;
      if (this.fresh) {
        old.set(gm.x, gm.y, gm.z, h);
        const a = R.autoClear, cc = this._cc || (this._cc = new THREE.Color());
        R.getClearColor(cc); const ca = R.getClearAlpha();
        R.setClearColor(0, 0);
        for (const t of [...this.S, ...this.J, this.W, ...this.P, ...this.L, this.O]) { R.setRenderTarget(t); R.clear(true, false, false); }
        R.setClearColor(cc, ca);
        R.autoClear = a;
        this.fresh = false;
        this.k = 0; this.j = 0; this.pk = 0; this.lk = 0;
        this.first = true;
      } else this.first = false;
      this.uDt.value = dt;

      B.blit(R, this.mats[this.view], this.G);

      // fases do detalhe: enquanto uma recomeça a outra está no auge
      const period = Math.min(3.4, 0.55 + 0.42 * this.time);
      const f0 = this.phase, f1 = (f0 + dt / period) % 1;
      const za = f1 < f0 ? 1 : 0, zb = (f0 + 0.5) % 1 > (f1 + 0.5) % 1 ? 1 : 0;
      this.phase = f1;
      if (za) VU.uShiftA.value.set(Math.random(), Math.random(), Math.random());
      if (zb) VU.uShiftB.value.set(Math.random(), Math.random(), Math.random());
      const wa = 1 - Math.abs(2 * f1 - 1);
      VU.uPhase.value.set(wa, 1 - wa, 0, this.freq);

      // 1 corrente
      const A = this.mA.uniforms, S0 = this.S[this.k], S1 = this.S[this.k ^= 1];
      A.uV.value = this.W.texture; A.uD.value = this.J[this.j].textures[1];
      A.uA.value = S0.textures[2]; A.uB.value = S0.textures[3];
      A.uZero.value.set(za, zb);
      const gone = this.kill ? 2.6 : 0.02 + 0.30 * this.fade * this.fade;
      A.uLoss.value.set(gone, 0.36 + 0.4 * this.fade, 0.38, 0.15);
      B.blit(R, this.mA, S1);
      this.mC.uniforms.uV.value = S1.textures[0];
      B.blit(R, this.mC, this.C);

      // 2 e 3 forças e nuvens que nascem
      const F = this.mF.uniforms;
      F.uW.value = this.C.texture;
      const sc = Math.max(0.5, Math.min(3, b.L / 12));
      F.uTurbF.value = 0.30 / sc;
      F.uAir.value.set(1.0 * this.buoy * Math.sqrt(sc), 0.05, 0.22 * h, 5.5);
      F.uWindV.value.set(wind.x * 0.75, 0.55, wind.y * 0.75);
      for (let i = 0; i < NPUSH; i++) {
        const p = this.push[i], a = F.uPushA.value[i], q = F.uPushB.value[i];
        if (p) { a.set(p.p.x, p.p.y, p.p.z, p.r); q.set(p.out || 0, p.up || 0, p.spin || 0, p.heat || 0); } else a.w = 0;
      }
      this.push.length = 0;
      let cv = S1.textures[0], cd = S1.textures[1];
      const n = Math.max(1, Math.min(src.length, 6));
      for (let i = 0; i < n; i++) {
        const v = src[i];
        F.uFirst.value = i ? 0 : 1;
        F.uV.value = cv; F.uD.value = cd;
        if (v) this._guide(v, dt, F); else F.uGuide.value.set(0, 0);
        B.blit(R, this.mF, this.J[this.j ^= 1]);
        cv = this.J[this.j].textures[0]; cd = this.J[this.j].textures[1];
      }

      // 4 pressão
      this.mD.uniforms.uV.value = cv;
      B.blit(R, this.mD, this.Dv);
      const P = this.mJ.uniforms;
      P.uDv.value = this.Dv.texture;
      for (let i = this.iters + (this.time < 0.4 ? 6 : 0); i > 0; i--) { P.uP.value = this.P[this.pk].texture; B.blit(R, this.mJ, this.P[this.pk ^= 1]); }
      this.mP.uniforms.uV.value = cv;
      this.mP.uniforms.uP.value = this.P[this.pk].texture;
      B.blit(R, this.mP, this.W);

      // 5 luz  6 vazios
      const L = this.mL.uniforms;
      L.uD.value = cd; L.uLp.value = this.L[this.lk].texture;
      L.uDensK.value = V.dens;
      L.uSpin.value = (L.uSpin.value + 2.39996) % 6.28318;
      L.uKeep.value = this.first ? 0 : Math.exp(-dt / 0.045);
      B.blit(R, this.mL, this.L[this.lk ^= 1]);
      this.mO.uniforms.uD.value = cd;
      B.blit(R, this.mO, this.O);

      VU.uGV.value = this.W.texture;
      VU.uGD.value = cd;
      VU.uGA.value = S1.textures[2];
      VU.uGB.value = S1.textures[3];
      VU.uGL.value = this.L[this.lk].texture;
    }

    /** anota onde cada nuvem nasceu: a caixa da grade acompanha essas marcas, sem ler nada da placa */
    _puff(v, q) {
      const l = v._puff;
      const m = l && l.gen === this.puffs && this.time - l.t0 < 0.3 && Math.hypot(q.x - l.x, q.z - l.z) < q.r * 0.3 ? l : null;
      if (v.guide < 0.045 && l && l.gen === this.puffs) return;
      const o = m || { gen: this.puffs, t0: this.alive ? this.time : 0, wide: 0, up: 0 };
      if (!m) { this.puffs.push(o); v._puff = o; }
      o.x = q.x; o.z = q.z; o.r = q.r; o.y0 = q.y - 0.25; o.y1 = q.y + q.top; o.stay = v.stay || 12; o.age = 0;
      o.buoy = (v.buoy ?? 1) * Math.min(1.4, 0.25 + v.heat.x);
    }
    /** enquadra a grade: cabem a nuvem que nasce e a fumaça já solta, com folga para ela andar */
    _frame(dt) {
      const b = this.box, k = this.NY / this.N, w = B.tune.wind;
      let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9, z0 = 1e9, z1 = -1e9;
      this.puffs = this.puffs.filter((p) => p.age < p.stay);
      for (const p of this.puffs) {
        p.gen = this.puffs;
        const f = Math.exp(-p.age * 0.35), h = 0.35 + 0.65 * Math.min(1, (p.y1 - p.y0) / 8);
        if (p.age > 0) { p.x += w.x * 0.55 * h * dt; p.z += w.y * 0.55 * h * dt; p.r += (0.10 + 0.35 * f) * dt; p.y1 += (0.12 + 0.85 * p.buoy * f) * dt; }
        p.age += dt;
        x0 = Math.min(x0, p.x - p.r); x1 = Math.max(x1, p.x + p.r); z0 = Math.min(z0, p.z - p.r); z1 = Math.max(z1, p.z + p.r); y0 = Math.min(y0, p.y0); y1 = Math.max(y1, p.y1);
      }
      if (x1 < x0) return;
      const pad = this.fresh ? 0.35 : b.L * 0.045;
      const want = Math.min(90, Math.max(x1 - x0 + 2 * pad, z1 - z0 + 2 * pad, (y1 - y0 + 2 * pad) / k, 2.6));
      const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
      if (this.fresh) { b.L = want * 1.08; b.x = cx; b.z = cz; b.y = y0 - pad; return; }
      if (want > b.L) b.L = Math.min(want, b.L * (1 + dt * 9));
      else if (want < b.L * 0.72) b.L *= 1 - dt * 0.18;
      // só anda o que precisa para não cortar nada
      const h = b.L / 2, H = b.L * k, m = 1 - Math.exp(-dt * 9);
      const ax = x1 - x0 + 2 * pad > b.L ? cx : x1 + pad > b.x + h ? x1 + pad - h : x0 - pad < b.x - h ? x0 - pad + h : b.x;
      const az = z1 - z0 + 2 * pad > b.L ? cz : z1 + pad > b.z + h ? z1 + pad - h : z0 - pad < b.z - h ? z0 - pad + h : b.z;
      const ay = y0 - pad < b.y ? y0 - pad : y1 + pad > b.y + H ? Math.min(y1 + pad - H, y0 - pad) : b.y;
      b.x += (ax - b.x) * m; b.z += (az - b.z) * m; b.y += (ay - b.y) * m;
    }

    /** velocidade com que a forma desenhada cresce e sobe: é o que ela imprime na corrente */
    _guide(v, dt, F) {
      B.setVolume(v);
      const w = v._was || (v._was = { h: 0, r: 0, a: 0, s: 0, k: 0, m: 0, dx: 0, dz: 0, n: 0 });
      const rate = (now, was, lim) => (w.n ? Math.max(-lim, Math.min(lim, (now - was) / dt)) : 0);
      const S = Math.max(v.cap.z, 0.3);
      F.uCapV.value.set(rate(v.cap.x, w.h, 26), rate(v.cap.y, w.r, 16), Math.max(0, rate(v.cap.z, w.a, 20)), Math.min(9, rate(v.move.x, w.m, 9) * S * 0.9 + (v.roll || 0)));
      F.uStemV.value.set(Math.max(0, rate(v.move.y, w.s, 16)), Math.max(0, rate(v.skirt.x, w.k, 26)), rate(v.drift.x, w.dx, 6), rate(v.drift.y, w.dz, 6));
      w.h = v.cap.x; w.r = v.cap.y; w.a = v.cap.z; w.m = v.move.x; w.s = v.move.y; w.k = v.skirt.x; w.dx = v.drift.x; w.dz = v.drift.y;
      const g = v.guide ?? 1;
      F.uGuide.value.set(g > 0.003 ? 26 * g : 0, (w.n ? 20 : 0) * Math.pow(g, 0.8));
      w.n++;
    }
  }
  B.Smoke = Smoke;
})();
