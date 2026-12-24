/* Física da água: equações de águas rasas resolvidas na placa de vídeo, numa janela quadrada que
   acompanha a câmera, com meio bloco de resolução. Cada ponto guarda a altura da coluna de água, a
   velocidade e a espuma. O fundo é o próprio terreno, então a água bate no litoral e volta, entra
   em crateras abertas até o mar, passa por cima da costa num tsunami e escorre de volta.
   É uma simulação para ver, com números escolhidos pela aparência. */
(function () {
  'use strict';
  const B = (window.BFX = window.BFX || {});
  if (!window.THREE) return;
  const THREE = window.THREE;
  const NSP = 16;

  const COMMON = /* glsl */ `
    uniform highp sampler2D uS;     // altura da água, velocidade nas faces +x e +z, espuma
    uniform highp sampler2D uBed;   // fundo; tipo (0 mar, 1 terra, 2 cratera ligada ao mar)
    uniform vec4 uW;                // canto (x, z), tamanho do passo, lado em passos
    uniform float uDt;
    uniform float uT;
    uniform float uAmp;
    const float G = 9.8;
    vec4 S(ivec2 p) { return texelFetch(uS, clamp(p, ivec2(0), ivec2(int(uW.w) - 1)), 0); }
    vec2 Z(ivec2 p) { return texelFetch(uBed, clamp(p, ivec2(0), ivec2(int(uW.w) - 1)), 0).rg; }
    vec4 bil(vec2 p) {
    #ifdef FLIN
      return textureLod(uS, p / uW.w, 0.0);
    #else
      p -= 0.5;
      vec2 b = floor(p), f = p - b;
      ivec2 i = ivec2(b);
      return mix(mix(S(i), S(i + ivec2(1, 0)), f.x), mix(S(i + ivec2(0, 1)), S(i + ivec2(1, 1)), f.x), f.y);
    #endif
    }
    vec2 pos() { return uW.xy + gl_FragCoord.xy * uW.z; }
    // ondulação que chega do mar aberto: dois trens de onda, em séries
    float swell(vec2 p) {
      vec2 d1 = vec2(0.765, 0.644), d2 = vec2(0.955, 0.296), d3 = vec2(0.40, 0.916);
      float g = 0.65 + 0.35 * sin(dot(p, d1.yx) * 0.11 + uT * 0.13);
      return uAmp * (g * sin((dot(p, d1) - uT * 5.05) * 0.86) + 0.55 * sin((dot(p, d2) - uT * 5.05) * 1.31 + 1.7) + 0.35 * sin((dot(p, d3) - uT * 5.05) * 1.9 + 0.6));
    }
    float rim() { vec2 e = min(gl_FragCoord.xy, uW.w - gl_FragCoord.xy) / uW.w; return 1.0 - smoothstep(0.0, 0.05, min(e.x, e.y)); }
    // parede de água guiada (tsunami)
    uniform vec4 uRidge;            // ponto da frente (x, z), direção
    uniform vec4 uRidgeP;           // altura, velocidade, meia largura, chão de referência
    float ridge(vec2 p) {
      if (uRidgeP.x < 0.01) return 0.0;
      vec2 q = p - uRidge.xy;
      float x = dot(q, vec2(-uRidge.w, uRidge.z));
      float s = dot(q, uRidge.zw) + 0.012 * x * x + 0.35 * sin(x * 0.9 + uT) + 0.2 * sin(x * 2.3 - uT * 1.3);
      float k = s > 0.0 ? s / 0.75 : s / 3.4;
      return exp(-k * k) * (1.0 - smoothstep(uRidgeP.z * 0.45, uRidgeP.z, abs(x)));
    }
  `;

  // velocidade: carrega a si mesma, a diferença de nível empurra, o fundo freia
  const VEL = COMMON + /* glsl */ `
    uniform vec4 uWave[4];          // anéis de choque das explosões: x, z, raio, força
    uniform float uWaveWidth[4];
    float press(vec2 p) {
      float s = 0.0;
      for (int i = 0; i < 4; i++) {
        vec4 w = uWave[i];
        if (w.w < 0.02) continue;
        float x = (length(p - w.xy) - w.z) / max(uWaveWidth[i], 0.35);
        s += exp(-x * x) * min(w.w, 3.0) * 0.22;
      }
      return s;
    }
    void main() {
      ivec2 p = ivec2(gl_FragCoord.xy);
      ivec2 X = ivec2(1, 0), Y = ivec2(0, 1);
      vec4 c = S(p), r = S(p + X), u = S(p + Y);
      vec2 zc = Z(p), zr = Z(p + X), zu = Z(p + Y);
      vec2 vu = vec2(c.g, 0.25 * (c.b + r.b + S(p - Y).b + S(p + X - Y).b));
      vec2 vw = vec2(0.25 * (c.g + u.g + S(p - X).g + S(p - X + Y).g), c.b);
      float k = uDt / uW.z;
      vec2 v = vec2(bil(gl_FragCoord.xy - vu * k).g, bil(gl_FragCoord.xy - vw * k).b);
      v = mix(v, 0.25 * (r.gb + u.gb + S(p - X).gb + S(p - Y).gb), min(uDt * 5.0, 0.3));
      float fx = max(zc.x, zr.x), fz = max(zc.x, zu.x);
      float a0 = max(zc.x + c.r - fx, 0.0), a1 = max(zr.x + r.r - fx, 0.0);
      float b0 = max(zc.x + c.r - fz, 0.0), b1 = max(zu.x + u.r - fz, 0.0);
      vec2 hf = vec2(max(a0, a1), max(b0, b1));
      vec2 dn = vec2(a0 - a1, b0 - b1);
      vec2 xz = pos();
      float p0 = press(xz);
      dn += vec2(p0 - press(xz + vec2(uW.z, 0.0)), p0 - press(xz + vec2(0.0, uW.z)));
      v += k * G * min(vec2(1.0), 4.5 / max(hf, 0.01)) * dn;
      float cf = max(zc.y, max(zr.y, zu.y)) > 0.5 ? 0.028 : 0.004;
      v /= 1.0 + uDt * (cf * abs(v) / max(hf, 0.03) + 0.004 / (hf * hf + 0.0015));
      // na borda da janela entra a ondulação e saem as ondas
      float e = rim();
      if (e > 0.0 && zc.y < 0.5) v = mix(v, vec2(0.765, 0.644) * swell(xz) * sqrt(G / max(-zc.x, 0.3)), 1.0 - exp(-uDt * 7.0 * e));
      float rd = ridge(xz);
      if (rd > 0.02) v = mix(v, uRidge.zw * uRidgeP.y * 1.12, (1.0 - exp(-uDt * 9.0)) * rd);
      v *= step(1e-4, hf);
      float lim = min(0.42 / k, 13.0);
      gl_FragColor = vec4(c.r, clamp(v, -lim, lim), c.a);
    }
  `;

  // altura: o que entra menos o que sai; espuma onde a onda quebra ou bate
  const HGT = COMMON + /* glsl */ `
    uniform float uRain;
    void main() {
      ivec2 p = ivec2(gl_FragCoord.xy);
      ivec2 X = ivec2(1, 0), Y = ivec2(0, 1);
      vec4 c = S(p), r = S(p + X), l = S(p - X), u = S(p + Y), d = S(p - Y);
      vec2 z = Z(p);
      float zr = Z(p + X).x, zl = Z(p - X).x, zu = Z(p + Y).x, zd = Z(p - Y).x;
      float e0 = z.x + c.r;
      float fr = max(z.x, zr), fl = max(z.x, zl), fu = max(z.x, zu), fd = max(z.x, zd);
      float Fr = c.g * max((c.g > 0.0 ? e0 : zr + r.r) - fr, 0.0);
      float Fl = l.g * max((l.g > 0.0 ? zl + l.r : e0) - fl, 0.0);
      float Fu = c.b * max((c.b > 0.0 ? e0 : zu + u.r) - fu, 0.0);
      float Fd = d.b * max((d.b > 0.0 ? zd + d.r : e0) - fd, 0.0);
      float q = (Fr - Fl + Fu - Fd) / uW.z;
      float h = max(c.r - uDt * q, 0.0);
      vec2 xz = pos();
      bool sea = z.y < 0.5;
      if (sea) {
        float tg = max(swell(xz) * smoothstep(0.4, 1.6, -z.x) - z.x, 0.0);
        h += (tg - h) * (1.0 - exp(-uDt * (0.05 + 7.0 * rim())));
      } else {
        h += uDt * uRain;
        // o chão original bebe a enchente; dentro das crateras a água quase não some
        if (z.y < 1.5) h = max(h - uDt * (z.x > 1.25 ? 0.030 + 0.07 * h : 0.0015) * (1.0 - step(1e-5, uRain) * 0.85), 0.0);
        h *= 1.0 - rim() * uDt * 2.0;
      }
      float rd = ridge(xz);
      if (rd > 0.01) {
        float tg = min(max(z.x, 0.0), uRidgeP.w + 0.6) + uRidgeP.x * rd - z.x;
        if (tg > h) h += (tg - h) * (1.0 - exp(-uDt * 12.0));
      }
      // espuma
      vec2 v = 0.5 * vec2(c.g + l.g, c.b + d.b);
      float a = bil(gl_FragCoord.xy - v * uDt / uW.z).a;
      vec2 g = 0.5 * vec2(max(zr + r.r, z.x) - max(zl + l.r, z.x), max(zu + u.r, z.x) - max(zd + d.r, z.x)) / uW.z;
      float sp = length(v);
      float br = smoothstep(0.30, 0.85, length(g)) * smoothstep(0.05, 0.3, h) * smoothstep(0.25, 1.2, sp)
        + smoothstep(0.7, 3.5, q / max(h, 0.2) * -1.0)
        + 0.35 * smoothstep(1.8, 5.0, sp) * smoothstep(1.2, 0.2, h) * step(0.01, h);
      a = clamp(a * exp(-uDt * (sea ? 0.50 : 1.0)) + uDt * 2.3 * br, 0.0, 1.0) * smoothstep(0.0, 0.01, h);
      gl_FragColor = vec4(h, c.gb, a);
    }
  `;

  // empurrões: explosões, blocos caindo, o ponteiro
  const SPLAT = COMMON + /* glsl */ `
    uniform vec4 uA[${NSP}];        // x, z, raio, forma (1 = conserva a água, 0 = só tira)
    uniform vec4 uB[${NSP}];        // afunda, joga para fora, direção (x, z)
    uniform int uCnt;
    void main() {
      ivec2 p = ivec2(gl_FragCoord.xy);
      vec4 c = S(p);
      vec2 z = Z(p);
      vec2 xz = pos();
      float wet = z.y < 0.5 ? 1.0 : clamp(c.r * 2.5, 0.0, 1.0);
      for (int i = 0; i < ${NSP}; i++) {
        if (i >= uCnt) break;
        vec4 a = uA[i], b = uB[i];
        vec2 q = (xz - a.xy) / a.z;
        float r2 = dot(q, q);
        if (r2 > 9.0) continue;
        float e = exp(-r2);
        if (a.w > 1.5) {
          // redemoinho: puxa para o centro, gira e ergue a água
          vec2 ux = q + vec2(0.5 * uW.z / a.z, 0.0), uz = q + vec2(0.0, 0.5 * uW.z / a.z);
          c.r = max(c.r + b.x * (1.0 - r2) * e * wet, 0.0);
          c.g += (ux.x * b.y - ux.y * b.z) * exp(-dot(ux, ux)) * wet;
          c.b += (uz.y * b.y + uz.x * b.z) * exp(-dot(uz, uz)) * wet;
          c.a = min(1.0, c.a + b.w * wet * smoothstep(0.15, 0.6, r2) * e);
          continue;
        }
        c.r = max(c.r - b.x * (1.0 - a.w * r2) * e * wet, 0.0);
        vec2 qx = q + vec2(0.5 * uW.z / a.z, 0.0), qz = q + vec2(0.0, 0.5 * uW.z / a.z);
        c.g += (qx.x * b.y + b.z) * exp(-dot(qx, qx)) * wet;
        c.b += (qz.y * b.y + b.w) * exp(-dot(qz, qz)) * wet;
        c.a = min(1.0, c.a + e * wet * clamp((abs(b.x) + abs(b.y) * 0.3 + length(b.zw) * 0.5) * 1.2 - 0.12, 0.0, 0.8));
      }
      gl_FragColor = c;
    }
  `;

  // a janela andou: leva junto o que já existia e começa o resto do repouso
  const SHIFT = COMMON + /* glsl */ `
    uniform vec2 uOff;
    uniform float uFresh;
    void main() {
      ivec2 p = ivec2(gl_FragCoord.xy), q = p + ivec2(uOff), n = ivec2(int(uW.w));
      if (uFresh < 0.5 && all(greaterThanEqual(q, ivec2(0))) && all(lessThan(q, n))) { gl_FragColor = texelFetch(uS, q, 0); return; }
      vec2 z = Z(p);
      float h = z.y > 0.5 && z.y < 1.5 ? 0.0 : max(-z.x + (z.y < 0.5 ? swell(pos()) * smoothstep(0.4, 1.6, -z.x) : 0.0), 0.0);
      gl_FragColor = vec4(h, z.y < 0.5 ? vec2(0.765, 0.644) * swell(pos()) * sqrt(G / max(-z.x, 0.3)) : vec2(0.0), 0.0);
    }
  `;

  // para desenhar, duas camadas que se encaixam: o mar e a água por cima da terra. Cada nível é
  // estendido um pouco além da sua beirada, para a malha não formar dentes na queda d'água
  const SHOW = COMMON + /* glsl */ `
    layout(location = 1) out highp vec4 o1;
    void main() {
      ivec2 p = ivec2(gl_FragCoord.xy);
      vec4 c = S(p);
      vec2 z = Z(p);
      bool land = z.y > 0.5;
      float e = z.x + c.r;
      bool wet = c.r > 0.004;
      // a frente da enchente é redonda: o nível baixa perto do chão seco (parede alta não conta)
      if (land && wet) {
        float a = 0.0;
        for (int k = 2; k <= 4; k += 2) for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
          ivec2 q = p + ivec2(i, j) * k;
          vec2 g = Z(q);
          a += g.y > 0.5 && g.x < e - 0.02 ? min(S(q).r / c.r, 1.0) : 1.0;
        }
        e -= c.r * 0.86 * (1.0 - smoothstep(0.42, 0.97, a / 18.0));
      }
      float sea = e, flo = e;
      if (land) {
        float s = 0.0, w = 0.0;
        for (int k = 1; k <= 5 && w == 0.0; k++) for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
          ivec2 q = p + ivec2(i, j) * k;
          vec2 a = Z(q);
          if (a.y < 0.5) { s += a.x + S(q).r; w += 1.0; }
        }
        sea = w > 0.0 ? s / w : 0.0;
        if (wet && abs(e - sea) < 0.5) sea = e;
      }
      if (!land || !wet) {
        float s = 0.0, w = 0.0, bz = 1e3;
        for (int k = 1; k <= 6 && w == 0.0; k++) for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
          ivec2 q = p + ivec2(i, j) * k;
          vec2 a = Z(q);
          float h = S(q).r;
          if (a.y > 0.5 && h > 0.004) { s += a.x + h; w += 1.0; bz = min(bz, a.x); }
        }
        if (w > 0.0) {
          flo = s / w;
          if (!land && abs(e - flo) < 0.5) flo = e;
          else if ((land ? z.x : e) < bz - 0.1) flo = bz - 0.05;
        } else flo = -6.0;
      }
      // onda grande passando por cima da beirada: as duas camadas usam o mesmo nível, sem rasgo entre elas
      if (!land || wet) {
        float hd = land ? c.r : 0.0;
        for (int j = -2; j <= 2; j++) for (int i = -2; i <= 2; i++) { ivec2 q = p + ivec2(i, j); if (Z(q).y > 0.5) hd = max(hd, S(q).r); }
        float k = smoothstep(0.22, 0.65, hd);
        sea = mix(sea, e, k); flo = mix(flo, e, k);
      }
      vec2 v = 0.5 * vec2(c.g + S(p - ivec2(1, 0)).g, c.b + S(p - ivec2(0, 1)).b);
      gl_FragColor = vec4(sea, c.r, c.a, length(v));
      o1 = vec4(flo, land ? 1.0 : 0.0, land ? c.r : 0.0, 1.0);
    }
  `;

  // borrifo: gotas que nascem onde a água está quebrando
  const SPRAY_VERT = /* glsl */ `
    attribute vec4 aSeed;
    uniform sampler2D uSimP;
    uniform sampler2D uSimL;
    uniform vec4 uSimW;
    uniform float uT;
    uniform float uPx;
    uniform vec2 uCtr;
    uniform float uRad;
    uniform float uCurve;
    varying float vA;
    varying float vS;
    float h1(float n) { return fract(sin(n) * 43758.5453); }
    void main() {
      float life = 0.7 + 0.8 * aSeed.w;
      float tt = uT / life + aSeed.z * 17.0;
      float cyc = floor(tt), u = tt - cyc;
      vec4 best = vec4(0.0);
      vec2 at = vec2(0.0);
      float bk = 0.0;
      for (int i = 0; i < 5; i++) {
        float s = aSeed.x * 91.7 + cyc * 7.31 + float(i) * 3.17;
        float a = h1(s) * 6.2831853, r = sqrt(h1(s + 1.7)) * uRad;
        vec2 q = uCtr + vec2(cos(a), sin(a)) * r;
        vec2 uv = (q - uSimW.xy) * uSimW.z;
        if (uv.x < 0.03 || uv.y < 0.03 || uv.x > 0.97 || uv.y > 0.97) continue;
        vec4 m = textureLod(uSimP, uv, 0.0);
        float k = smoothstep(0.35, 0.95, m.b) * smoothstep(0.5, 3.0, m.a) * step(0.02, m.g);
        if (k > bk) { vec4 l = textureLod(uSimL, uv, 0.0); bk = k; best = m; at = q; if (l.g > 0.5) best.r = l.r; }
      }
      vA = 0.0; vS = aSeed.y;
      gl_PointSize = 0.0;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      if (bk < 0.04) return;
      float t = u * life;
      float up = (0.9 + 2.6 * aSeed.y) * (0.45 + 0.55 * min(best.a * 0.3, 1.6)) * bk;
      float an = aSeed.y * 40.0 + cyc;
      float hy = up * t - 3.6 * t * t;
      if (hy < -0.08) return;
      vec3 p = vec3(at.x, best.r + 0.03 + hy, at.y);
      if (uCurve > 0.0) p = vec3(at.x, sqrt(max(uCurve * uCurve - dot(at, at), 1.0)), at.y) * (1.0 + p.y / uCurve);
      p += vec3(cos(an), 0.0, sin(an)) * t * (0.25 + 0.7 * aSeed.w);
      vec4 mv = viewMatrix * vec4(p, 1.0);
      gl_Position = projectionMatrix * mv;
      float sz = mix(0.05, 0.42, aSeed.w * aSeed.w) * (0.6 + 1.3 * u);
      gl_PointSize = clamp(sz * uPx / -mv.z, 1.0, 90.0);
      vA = bk * (1.0 - u) * smoothstep(0.0, 0.1, u) * mix(0.8, 0.16, aSeed.w);
    }
  `;
  const SPRAY_FRAG = /* glsl */ `
    uniform vec3 uKeyCol;
    uniform vec3 uKeyDir;
    uniform vec3 uAmbient;
    uniform float uDim;
    varying float vA;
    varying float vS;
    void main() {
      vec2 q = gl_PointCoord - 0.5;
      float d = length(q) * 2.0;
      float a = vA * pow(max(1.0 - d, 0.0), 1.4);
      if (a < 0.004) discard;
      vec3 c = vec3(0.80, 0.88, 0.92) * (uAmbient * 1.1 + uKeyCol * 0.65 * max(uKeyDir.y, 0.1)) * uDim;
      gl_FragColor = vec4(c * a, a);
    }
  `;

  // o que os outros shaders usam para ler a água
  B.SIM_GLSL = /* glsl */ `
    uniform sampler2D uSimP;        // nível do mar, profundidade, espuma, velocidade
    uniform sampler2D uSimL;        // água sobre a terra: nível, é terra?, profundidade
    uniform vec4 uSimW;             // canto (x, z), 1 / lado, ligada
    // k = quanto da simulação vale aqui (cai a zero na borda da janela)
    vec4 simAt(vec2 xz, bool land, out float k) {
      vec2 uv = (xz - uSimW.xy) * uSimW.z;
      vec2 e = min(uv, 1.0 - uv);
      k = uSimW.w * smoothstep(0.006, 0.05, min(e.x, e.y));
      if (k <= 0.0) return vec4(0.0, 1.0, 0.0, 0.0);
      vec4 s = textureLod(uSimP, uv, 0.0);
      if (land) s.rg = textureLod(uSimL, uv, 0.0).rb;
      return s;
    }
    vec2 simGrad(vec2 xz, bool land, float e) {
      vec2 uv = (xz - uSimW.xy) * uSimW.z, X = vec2(e * uSimW.z, 0.0), Y = X.yx;
      if (land) return vec2(textureLod(uSimL, uv + X, 0.0).r - textureLod(uSimL, uv - X, 0.0).r, textureLod(uSimL, uv + Y, 0.0).r - textureLod(uSimL, uv - Y, 0.0).r) / (2.0 * e);
      return vec2(textureLod(uSimP, uv + X, 0.0).r - textureLod(uSimP, uv - X, 0.0).r, textureLod(uSimP, uv + Y, 0.0).r - textureLod(uSimP, uv - Y, 0.0).r) / (2.0 * e);
    }
  `;

  /**
   * bed: { frag, uniforms } desenha o fundo da janela. gridU recebe uSimP/uSimW (lidos pelos outros shaders).
   * dx: tamanho do passo; x0, z0: canto da grade do terreno, para a janela casar com os blocos.
   */
  class Water {
    constructor(R, sceneU, gridU, sea, bed, o) {
      this.r = R;
      this.sea = sea;
      this.gridU = gridU;
      this.dx = o.dx;
      this.x0 = o.x0 || 0;
      this.z0 = o.z0 || 0;
      this.on = false;
      this.t = 0;
      this.q = [];
      this.force = [];
      this.rain = 0;
      this.bedDirty = true;
      this.fresh = true;
      this.ox = this.oz = 0;
      const float = R.extensions.has('EXT_color_buffer_float');
      const lin = float ? R.extensions.has('OES_texture_float_linear') : true;
      this.type = float ? THREE.FloatType : THREE.HalfFloatType;
      const defs = lin ? { FLIN: 1 } : {};
      this.lin = lin;
      this.sceneU = sceneU;
      const W = { value: new THREE.Vector4() };
      this.c = {
        uS: { value: null }, uBed: { value: null }, uW: W, uDt: { value: 0 }, uT: { value: 0 }, uAmp: { value: 0.05 },
        uRidge: { value: new THREE.Vector4(0, 0, 1, 0) }, uRidgeP: { value: new THREE.Vector4(0, 0, 1, 0) },
      };
      const mk = (f, u) => B.pass(f, Object.assign({}, this.c, u), { defines: { ...defs } });
      this.mV = mk(VEL, { uWave: sceneU.uWave, uWaveWidth: sceneU.uWaveWidth });
      this.mH = mk(HGT, { uRain: { value: 0 } });
      const v4 = () => Array.from({ length: NSP }, () => new THREE.Vector4());
      this.mP = mk(SPLAT, { uA: { value: v4() }, uB: { value: v4() }, uCnt: { value: 0 } });
      this.mM = mk(SHIFT, { uOff: { value: new THREE.Vector2() }, uFresh: { value: 1 } });
      this.mS = mk(SHOW, {});
      this.mB = B.pass(bed.frag, Object.assign({ uW: W }, bed.uniforms));
      this.N = 0;
      // borrifo
      const n = o.spray || 9000;
      const g = new THREE.BufferGeometry();
      const sd = new Float32Array(n * 4);
      const rnd = B.util.rng(4417);
      for (let i = 0; i < sd.length; i++) sd[i] = rnd();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
      g.setAttribute('aSeed', new THREE.BufferAttribute(sd, 4));
      this.sprayU = {
        uSimP: gridU.uSimP, uSimL: gridU.uSimL, uSimW: gridU.uSimW, uT: { value: 0 }, uPx: { value: 900 }, uCtr: { value: new THREE.Vector2() }, uRad: { value: 30 }, uCurve: { value: o.R || 0 },
        uKeyCol: sceneU.uKeyCol, uKeyDir: sceneU.uKeyDir, uAmbient: sceneU.uAmbient, uDim: sceneU.uDim,
      };
      this.spray = new THREE.Points(g, new THREE.ShaderMaterial({
        uniforms: this.sprayU, vertexShader: SPRAY_VERT, fragmentShader: SPRAY_FRAG, transparent: true, depthWrite: false,
        blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      }));
      this.spray.frustumCulled = false;
      this.spray.layers.set(1);
      this.spray.renderOrder = 3;
      this.spray.visible = false;
      this.shown = true;
    }

    /** n = lado da janela em passos; 0 desliga */
    setQuality(n) {
      if (n === this.N) return;
      for (const t of this.rts || []) t.dispose();
      this.rts = null;
      this.N = n;
      this.on = n > 0;
      this.fresh = true;
      this.q = [];
      this.force = [];
      if (!n) { this.gridU.uSimW.value.w = 0; this.spray.visible = false; return; }
      const mk = (type, f) => new THREE.WebGLRenderTarget(n, n, { type, minFilter: f, magFilter: f, depthBuffer: false });
      const f = this.lin ? THREE.LinearFilter : THREE.NearestFilter;
      this.s = [mk(this.type, f), mk(this.type, f)];
      this.bed = mk(this.type, THREE.NearestFilter);
      this.out = new THREE.WebGLRenderTarget(n, n, { type: THREE.HalfFloatType, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true, depthBuffer: false, count: 2 });
      this.rts = [...this.s, this.bed, this.out];
      this.c.uBed.value = this.bed.texture;
      this.c.uW.value.z = this.dx;
      this.c.uW.value.w = n;
      this.gridU.uSimP.value = this.out.textures[0];
      this.gridU.uSimL.value = this.out.textures[1];
    }
    setVisible(v) { this.shown = v; if (!v) { this.gridU.uSimW.value.w = 0; this.spray.visible = false; } }
    reset() { this.fresh = true; this.q = []; this.force = []; this.ridge(null); }

    /** explosão: abre um buraco na água e joga tudo para fora; a volta faz a coluna e os anéis */
    hit(x, z, k, R, pull, dur) {
      if (!this.on) return;
      const r = Math.max(R * 0.62, this.dx * 3);
      if (pull) { this.force.push({ x, z, r, t: 0, dur: dur || 2.5, a: 0.5 + 0.35 * k, v: -(1.6 + 1.6 * k) }); return; }
      const e = Math.min(k, 6);
      this.q.push([x, z, r, 1, Math.min(2.6, 0.35 + 0.75 * e), Math.min(9, 1.2 + 2.6 * e), 0, 0]);
    }
    /** bloco caindo na água */
    drop(x, z, size) { if (this.on && this.q.length < 150) this.q.push([x, z, Math.max(size * 1.3, this.dx * 1.6), 1, 0.10 + size * 0.55, 0.35, 0, 0]); }
    /** ponteiro passando por cima */
    stir(x, z, dx, dz) { if (this.on && this.q.length < 40) this.q.push([x, z, 0.42, 1, 0.035, 0, dx, dz]); }
    poke(x, z) { if (this.on) this.q.push([x, z, 0.62, 1, 0.42, 0.6, 0, 0]); }
    /** parede de água que anda: { x, z, dx, dz, h, v, half, base } */
    ridge(o) {
      const a = this.c.uRidge.value, b = this.c.uRidgeP.value;
      if (!o || !this.on) { b.x = 0; return; }
      a.set(o.x, o.z, o.dx, o.dz);
      b.set(o.h, o.v, o.half, Math.max(0, o.base));
    }

    _swap(m) {
      this.c.uS.value = this.s[0].texture;
      B.blit(this.r, m, this.s[1]);
      this.s.reverse();
    }

    /** cx, cz: centro da janela; dt em segundos da cena; amp: ondulação */
    update(dt, cx, cz, cam) {
      if (!this.on || !this.shown) return;
      const N = this.N, w = this.c.uW.value;
      this.c.uAmp.value = 0.012 + 0.085 * Math.pow(this.sea.sea, 1.2);
      this.t += dt;
      this.c.uT.value = this.t;
      const ox = 2 * Math.round(((cx - this.x0) / this.dx - N / 2) / 2), oz = 2 * Math.round(((cz - this.z0) / this.dx - N / 2) / 2);
      const mv = Math.max(Math.abs(ox - this.ox), Math.abs(oz - this.oz));
      const go = this.fresh || mv > 40;
      if (go) {
        const O = this.mM.uniforms;
        O.uOff.value.set(ox - this.ox, oz - this.oz);
        O.uFresh.value = this.fresh ? 1 : 0;
        this.ox = ox; this.oz = oz;
        w.x = this.x0 + ox * this.dx;
        w.y = this.z0 + oz * this.dx;
      }
      if (go || this.bedDirty) { B.blit(this.r, this.mB, this.bed); this.bedDirty = false; }
      if (go) { this._swap(this.mM); this.fresh = false; }
      if (dt > 0) {
        for (const f of this.force) {
          f.t += dt;
          const e = Math.min(1, f.t * 3) * Math.min(1, Math.max(0, f.dur - f.t) * 2);
          this.q.push([f.x, f.z, f.r * 1.5, 2, f.a * e * dt * 0.25, f.v * e * dt * 2.3, -f.v * e * dt * 0.45, e * dt * 0.10]);
        }
        this.force = this.force.filter((f) => f.t < f.dur);
        for (let guard = 0; this.q.length && guard < 10; guard++) {
          const part = this.q.splice(0, NSP), U = this.mP.uniforms;
          part.forEach((p, i) => { U.uA.value[i].set(p[0], p[1], p[2], p[3]); U.uB.value[i].set(p[4], p[5], p[6], p[7]); });
          U.uCnt.value = part.length;
          this._swap(this.mP);
        }
        this.mH.uniforms.uRain.value = this.rain * 0.006;
        const max = this.dx / 16.2;               // passo que a onda mais rápida ainda aguenta
        const n = Math.min(6, Math.max(1, Math.ceil(dt / max)));
        this.c.uDt.value = Math.min(dt / n, max);
        for (let i = 0; i < n; i++) { this._swap(this.mV); this._swap(this.mH); }
      }
      this.c.uS.value = this.s[0].texture;
      B.blit(this.r, this.mS, this.out);
      this.gridU.uSimW.value.set(w.x, w.y, 1 / (N * this.dx), 1);
      const s = this.sprayU;
      s.uT.value = this.t;
      if (cam) {
        s.uCtr.value.set(cx, cz);
        s.uRad.value = Math.min(N * this.dx * 0.47, Math.max(12, cam.d * 1.1));
        s.uPx.value = cam.px;
        this.spray.visible = cam.d < 130;
      }
    }
  }
  B.Water = Water;
})();
