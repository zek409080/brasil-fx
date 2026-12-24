/* Fogo e fumaça volumétricos. A nuvem é um campo 3D procedural (capa em anel que rola, coluna e
   saia de poeira) deformado por ruído em várias escalas, com luz que se espalha várias vezes
   lá dentro. O mesmo campo faz a sombra no chão e aparece no reflexo da água.
   Nas qualidades média para cima a nuvem vira fluido (smoke.js) e este campo é a fonte dela.
   A forma é artística: nada aqui calcula energia, alcance ou danos. */
(function () {
  'use strict';
  const B = (window.BFX = window.BFX || {});
  if (!window.THREE) return;
  const THREE = window.THREE;

  B.FIELD_GLSL = B.GRID_GLSL + /* glsl */ `
    uniform float uVolOn;
    uniform vec3 uO;
    uniform vec4 uCap;      // altura do centro, raio do anel, raio do tubo, achatamento
    uniform vec4 uStem;     // raio embaixo, raio em cima, altura, quantidade
    uniform vec4 uSkirt;    // raio, espessura, achatamento, quantidade
    uniform float uGrow;    // a textura da capa cresce junto com ela
    uniform vec3 uMove;     // rolagem da capa (rad), subida da coluna, escala da textura da saia
    uniform vec4 uTwist;    // giro, torção com a altura, curvatura do eixo, fase da curva
    uniform vec3 uDrift;    // vento: deslocamento no topo (x, z) e altura de referência
    uniform float uIris;    // mistura a cor das chamas com a da poeira (nebulosa)
    uniform vec4 uShape;    // frequência do ruído, amplitude, nitidez, erosão
    uniform float uDens;
    uniform vec3 uHeatA;    // calor da capa, da coluna, da saia
    uniform vec3 uCore;     // cor do mais quente
    uniform vec3 uMid;      // cor das chamas
    uniform vec3 uAlb;      // cor da fumaça
    uniform vec3 uDust;     // cor da poeira da saia
    uniform vec4 uBound;    // esfera que contém tudo (relativa a uO)
    uniform vec3 uFireP;
    uniform vec3 uFireC;
    uniform vec3 uSeed;

  #ifdef VOL_SHAPE
    const float uSheet = 1.0;   // na fonte do fluido a poeira cobre também o centro
  #else
    const float uSheet = 0.0;
  #endif
    float smin(float a, float b, float k) {
      float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
      return mix(b, a, h) - k * h * (1.0 - h);
    }
    // distância com sinal da forma lisa; w = pesos (capa, coluna, saia)
    float shape(vec3 p, out vec3 w, out vec2 q) {
      float r = length(p.xz);
      q = vec2(r - uCap.y, (p.y - uCap.x) / uCap.w);
      vec2 qf = q;
      if (qf.x < 0.0) qf.x *= 0.42;
      float a = length(qf) - uCap.z;
      float k = clamp(p.y / max(uStem.z, 1e-3), 0.0, 1.0);
      float rs = mix(uStem.x, uStem.y, k * k) + uStem.x * 0.9 * exp(-p.y * 2.2 / max(uStem.x, 0.05));
      float b = uStem.w > 0.0 ? max(r - rs * uStem.w, p.y - uStem.z) : 1e3;
      float c = 1e3;
      if (uSkirt.w > 0.0) {
        float u = r / max(uSkirt.x, 0.01);
        // frente que rola para fora (anel gordo e irregular) + lençol baixo por dentro
        float lump = 0.92 + 0.34 * sin(p.x * 1.7 + uSeed.x * 9.0) * sin(p.z * 2.1 + uSeed.y * 9.0) + 0.16 * sin((p.x - p.z) * 3.9 + uSeed.z * 9.0);
        float hs = uSkirt.y * uSkirt.w * lump;
        float roll = length(vec2(r - (uSkirt.x - hs * 0.55), p.y - hs * 0.40)) - hs * 0.92;
        float sheet = max(p.y - hs * 0.50 * max(smoothstep(0.15, 0.9, u), 0.42 * uSheet), r - uSkirt.x);
        c = smin(roll, sheet, hs * 0.5 + 0.02);
      }
      w = vec3(1.0 / (1.0 + max(a, 0.0) * 6.0), 1.0 / (1.0 + max(b, 0.0) * 6.0), 1.0 / (1.0 + max(c, 0.0) * 6.0));
      w = w * w * w * vec3(1.0, uStem.w > 0.0 ? 1.0 : 0.0, uSkirt.w > 0.0 ? 1.0 : 0.0);
      w /= max(w.x + w.y + w.z, 1e-4);
      return min(smin(a, b, 0.35 * uCap.z + 0.05), c);
    }
    // coordenada de ruído que acompanha o movimento: a capa rola em torno do anel, a coluna sobe
    vec3 flow(vec3 p, vec3 w, vec2 q) {
      if (w.z > 0.6) return vec3(p.x * uMove.z, p.y * 1.3 - uMove.y * 0.15, p.z * uMove.z);
      float r = max(length(p.xz), 1e-3);
      float an = uMove.x * exp(-dot(q, q) / (uCap.z * uCap.z * 7.0)) * smoothstep(0.0, uCap.y * 0.8 + uCap.z * 0.45, r);
      float cs = cos(an), sn = sin(an);
      vec2 q2 = vec2(cs * q.x - sn * q.y, sn * q.x + cs * q.y);
      vec3 pc = vec3(p.xz * ((q2.x + uCap.y) / r), q2.y * uCap.w).xzy * uGrow;
      vec3 ps = p - vec3(0.0, uMove.y, 0.0);
      return mix(ps, pc, smoothstep(0.25, 0.75, w.x / max(w.x + w.y, 1e-3)));
    }
    // x = densidade, y = calor, z = quanto é poeira, w = distância livre. lod: 0 completo, 1 sombra
    vec4 field(vec3 p, int lod) {
      if (uDrift.z > 0.0) p.xz -= uDrift.xy * pow(clamp(p.y / uDrift.z, 0.0, 1.6), 1.6);
      if (uTwist.z > 0.0) {
        float kb = clamp(p.y / max(uStem.z, 0.1), 0.0, 1.0);
        p.xz += vec2(sin(p.y * 0.55 + uTwist.w), cos(p.y * 0.43 + uTwist.w * 0.83)) * uTwist.z * kb * (1.15 - kb);
      }
      vec3 w; vec2 q;
      float sd = shape(p, w, q);
      float amp = uShape.y * mix(1.0, 0.58, smoothstep(0.55, 0.9, w.y) * step(0.01, uStem.w)) * mix(1.0, 0.60 * smoothstep(0.0, 0.7, uSkirt.w) + 0.02, smoothstep(0.5, 0.85, w.z));
      if (sd > amp * 0.78) return vec4(0.0, 0.0, 0.0, sd - amp * 0.72);
      vec3 fp = p;
      if (uTwist.x != 0.0) {
        float ta = uTwist.x + p.y * uTwist.y;
        float tc = cos(ta), ts = sin(ta);
        fp.xz = vec2(tc * p.x - ts * p.z, ts * p.x + tc * p.z);
        fp.y *= 0.55;
      }
      vec3 c = flow(fp, w, q) * uShape.x + uSeed;
      if (lod == 0) {
        // redemoinhos: dobra o espaço com ruído suave antes de ler as nuvens
        vec4 wv = N3(c * 0.85 + 0.37);
        c += (vec3(wv.g, wv.a, N3(c * 0.85 + 0.71).g) - 0.5) * 0.16;
      }
      vec4 n = N3(c);
      float bump = n.r;
      float e = -sd + (n.r - 0.56) * amp * (1.9 - 0.35 * smoothstep(0.4, 0.7, w.z)) + amp * 0.10 * smoothstep(0.4, 0.7, w.z) - uShape.w * amp * (0.35 + 1.5 * (1.0 - n.g));
      if (lod == 0 && e > -amp * 0.3) {
        vec4 n2 = N3(c * 3.1 + n.g * 0.16);
        vec4 n3 = N3(c * 8.3 + n2.g * 0.14);
        float det = n2.b * 0.64 + n3.b * 0.36;
        // couve-flor em cima, fiapos embaixo e nas bordas velhas
        det = mix(1.0 - det, det, clamp(0.35 + 0.65 * smoothstep(0.1, 0.55, p.y / max(uCap.x, 0.1)) - uShape.w * 0.3, 0.0, 1.0));
        float core = clamp(e / amp, 0.0, 1.0);
        e -= (1.0 - det) * amp * mix(0.62, 0.42, w.z) * (1.0 - 0.72 * core) - amp * 0.14;
        bump = n.r * 0.56 + n2.b * 0.27 + n3.b * 0.17;
      }
      float dens = clamp(e * uShape.z, 0.0, 1.0);
      dens *= smoothstep(0.0, 0.12, p.y + 0.06);
      // as dobras (onde o ruído afunda) mostram o interior quente; as pontas esfriam e escurecem
      float heat = dot(w, uHeatA) * max(2.75 - 3.75 * bump + 0.50 * clamp(e / max(amp, 1e-3), 0.0, 1.0), 0.0);
      return vec4(dens * dens * (3.0 - 2.0 * dens), max(heat, 0.0), w.z, 0.0);
    }
  #ifndef VOL_SHAPE
    bool volHit(vec3 ro, vec3 rd, out float t0, out float t1) {
      vec3 oc = ro - uO - uBound.xyz;
      float b = dot(oc, rd);
      float d = b * b - dot(oc, oc) + uBound.w * uBound.w;
      t0 = t1 = 0.0;
      if (uVolOn < 0.5 || d <= 0.0) return false;
      d = sqrt(d);
      t0 = max(-b - d, 0.0);
      t1 = -b + d;
      return t1 > t0;
    }
    // quanto da luz atravessa a nuvem entre P e o sol (a sombra real da fumaça)
    float volTrans(vec3 P, vec3 dir, float jit, int n) {
      float a, b;
      if (uGridOn > 0.5) {
        if (!gridHit(P, dir, a, b)) return 1.0;
        float dg = (b - a) / float(n + 6), og = 0.0;
        for (int i = 0; i < n + 6; i++) og += max(gridAt(P + dir * (a + (float(i) + jit) * dg)).r - 0.10, 0.0);
        return exp(-og * dg * uDens * 0.72);
      }
      if (!volHit(P, dir, a, b)) return 1.0;
      float dt = (b - a) / float(n);
      float od = 0.0;
      for (int i = 0; i < n; i++) od += field(P + dir * (a + (float(i) + jit) * dt) - uO, 1).x;
      return exp(-od * dt * uDens * 0.75);
    }
    float hg(float c, float g) { float g2 = g * g; return (1.0 - g2) / pow(1.0 + g2 - 2.0 * g * c, 1.5); }

    // integra luz e fumaça ao longo do raio (cor pré-multiplicada, opacidade)
    vec4 marchVolume(vec3 ro, vec3 rd, float tmax, float jit, int steps, int lsteps) {
      float t0, t1;
      if (!volHit(ro, rd, t0, t1)) return vec4(0.0);
      t1 = min(t1, tmax);
      if (t1 <= t0) return vec4(0.0);
      vec3 o = ro - uO;
      float dt0 = max((t1 - t0) / float(steps), uCap.z * 0.03);
      float t = t0 + dt0 * jit;
      vec3 acc = vec3(0.0);
      float T = 1.0;
      float cs = dot(rd, uKeyDir);
      // três oitavas de espalhamento múltiplo
      vec3 ph = vec3(mix(hg(cs, 0.72), hg(cs, -0.18), 0.42), mix(hg(cs, 0.42), hg(cs, -0.1), 0.45), 1.0);
      vec3 skyT = skyLod(vec3(0.0, 1.0, 0.0), 6.0) * 0.75 + uAmbient * 0.55 * uDim;
      skyT *= 1.0 + 1.3 * uCover;
      vec3 skyB = uAmbient * (0.30 + 0.45 * uCover) * uDim;
      float ls = uCap.z * 0.20 + uShape.y * 0.10;
      for (int i = 0; i < steps + 40; i++) {
        if (t > t1 || T < 0.012) break;
        vec3 p = o + rd * t;
        vec4 s = field(p, 0);
        if (s.x <= 0.001) { t += max(dt0, s.w * 0.85); continue; }
        float sig = s.x * uDens;
        float od = 0.0;
        float l = ls * (0.4 + 0.6 * jit), dl = ls;
        for (int j = 0; j < lsteps; j++) {
          od += field(p + uKeyDir * l, j < 2 ? 0 : 1).x * dl;
          dl *= 1.65;
          l += dl;
        }
        od *= uDens;
        float sun = ph.x * exp(-od) + 0.52 * ph.y * exp(-od * 0.42) + 0.30 * ph.z * exp(-od * 0.16);
        float powder = 1.0 - exp(-od * 1.4 - sig * 0.4);
        vec3 alb = mix(uAlb, uDust, s.z);
        // luz que chega de cima: a poeira usa um passo curto para as dobras aparecerem mesmo sem sol
        float ah = mix(uCap.z * 0.42, uSkirt.y * 0.34, s.z);
        float ao = exp(-field(p + vec3(0.0, ah, 0.0), s.z > 0.5 ? 0 : 1).x * uDens * ah * mix(0.67, 1.1, s.z));
        float hgt = clamp(p.y / max(uCap.x + uCap.z, 0.1), 0.0, 1.0);
        vec3 li = uKeyCol * uDim * 0.46 * sun * mix(0.55 + powder * 0.75, 1.0, 0.35 + 0.35 * max(cs, 0.0)) + mix(skyB, skyT, 0.35 + 0.65 * hgt) * (mix(0.22, 0.08, uCover) + 0.78 * ao);
        vec3 fd = p - uFireP;
        li += uFireC / (1.0 + dot(fd, fd) * 0.35) * (1.0 - 0.6 * s.x);
        for (int k = 0; k < NL; k++) {
          vec3 ld = uLightPos[k] - (p + uO);
          float qd = dot(ld, ld) / max(uLightRange[k] * uLightRange[k], 0.01);
          li += uLightCol[k] * (0.05 / (1.0 + qd));
        }
        // emissão: vermelho escuro -> laranja -> amarelo-branco
        float h = s.y;
        vec3 mid = mix(uMid, uDust, uIris * smoothstep(0.42, 0.62, N3(p * uShape.x * 0.55 + uSeed.zxy).g));
        vec3 em = mid * (0.55 * h * h * h + 1.15 * pow(max(h - 0.45, 0.0), 2.0)) * vec3(1.0, 0.45 + 0.55 * min(h, 1.0), 0.4 + 0.6 * min(h, 1.0))
                + uCore * 1.9 * pow(max(h - 0.95, 0.0), 1.6);
        float a = exp(-sig * dt0);
        acc += T * (1.0 - a) * (alb * li + em);
        T *= a;
        t += dt0;
      }
      return vec4(min(acc, vec3(40.0)), 1.0 - T);
    }
  ` + B.GRID_MARCH_GLSL + `
  #endif
  `;

  const VOL_FRAG = () => B.SCENE_GLSL + B.FIELD_GLSL + /* glsl */ `
    uniform sampler2D uDepth;
    uniform mat4 uProjInv;
    uniform mat4 uCamWorld;
    varying vec2 vUv;
    void main() {
      float z = texture2D(uDepth, vUv).x;
      vec4 v = uProjInv * vec4(vUv * 2.0 - 1.0, z * 2.0 - 1.0, 1.0);
      v.xyz /= v.w;
      float tScene = z >= 1.0 ? 1e6 : length(v.xyz);
      vec4 f = uProjInv * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
      vec3 rd = normalize(mat3(uCamWorld) * (f.xyz / f.w));
      vec4 c = uGridOn > 0.5 ? marchGrid(uCamWorld[3].xyz, rd, tScene, ignT(gl_FragCoord.xy), STEPS, GDETAIL)
        : marchVolume(uCamWorld[3].xyz, rd, tScene, ignT(gl_FragCoord.xy), STEPS, LSTEPS);
      if (c.a < 0.004) discard;
      gl_FragColor = c;
    }
  `;
  // a mesma nuvem vista no espelho da água: raio refletido a partir de cada ponto do mar
  const REFL_FRAG = () => B.SCENE_GLSL + B.FIELD_GLSL + /* glsl */ `
    uniform sampler2D uDepth;
    uniform mat4 uProjInv;
    uniform mat4 uCamWorld;
    varying vec2 vUv;
    void main() {
      gl_FragColor = vec4(0.0);
      float z = texture2D(uDepth, vUv).x;
      if (z >= 1.0) return;
      vec4 v = uProjInv * vec4(vUv * 2.0 - 1.0, z * 2.0 - 1.0, 1.0);
      vec3 P = (uCamWorld * vec4(v.xyz / v.w, 1.0)).xyz;
      if (uSpace < 0.5 && P.y > 0.6) return;
      vec3 up = uSpace > 0.5 ? normalize(P) : vec3(0.0, 1.0, 0.0);
      vec3 rd = reflect(normalize(P - uCamWorld[3].xyz), up);
      gl_FragColor = uGridOn > 0.5 ? marchGridLite(P, rd, 1e5, ignT(gl_FragCoord.xy), RSTEPS) : marchVolume(P, rd, 1e5, ignT(gl_FragCoord.xy), RSTEPS, 2);
    }
  `;

  const active = new Set();

  /** Peça de tomada: um volume de fogo/fumaça. Ajuste os campos por quadro e chame show()/hide(). */
  class Volume {
    constructor(o) {
      this.mesh = new THREE.Object3D(); // só para caber na lista de peças da tomada
      this.visible = false;
      this.origin = o.origin.clone();
      this.cap = new THREE.Vector4(1, 0.4, 0.8, 1);
      this.stem = new THREE.Vector4(0, 0, 0, 0);
      this.skirt = new THREE.Vector4(0, 0, 1, 0);
      this.move = new THREE.Vector3();
      this.drift = new THREE.Vector3();
      this.shape = new THREE.Vector4(0.3, 0.7, 2.4, 0);
      this.dens = 4;
      this.grow = 1;
      this.iris = 0;
      this.twist = new THREE.Vector4(0, 0, 0, 0);
      this.heat = new THREE.Vector3();
      this.core = o.core || new THREE.Vector3(1, 0.85, 0.55);
      this.mid = o.mid || new THREE.Vector3(1, 0.32, 0.06);
      this.albedo = o.albedo || new THREE.Vector3(0.2, 0.18, 0.165);
      this.dust = o.dust || new THREE.Vector3(0.42, 0.33, 0.24);
      this.fireP = new THREE.Vector3();
      this.fireC = new THREE.Vector3();
      this.seed = new THREE.Vector3(o.rng(), o.rng(), o.rng());
      this.fluid = !!o.fluid;   // vira fluido quando a qualidade permite (veja smoke.js)
      this.guide = 1;           // quanto a forma ainda manda na corrente (0 = solta)
      this.fade = 0;            // 0–1: quão depressa se desfaz
      active.add(this);
    }
    hide() { this.visible = false; }
    show() { this.visible = true; }
    dispose() { active.delete(this); this.mesh.removeFromParent(); }
  }
  B.Volume = Volume;

  const v3 = () => ({ value: new THREE.Vector3() });
  const v4 = () => ({ value: new THREE.Vector4() });
  /** uniforms do campo, compartilhados por todos os passes que enxergam a fumaça */
  const VU = (B.volU = {
    uVolOn: { value: 0 }, uO: v3(), uCap: v4(), uStem: v4(), uSkirt: v4(), uGrow: { value: 1 }, uMove: v3(), uTwist: v4(), uDrift: v3(), uIris: { value: 0 },
    uShape: v4(), uDens: { value: 1 }, uHeatA: v3(), uCore: v3(), uMid: v3(), uAlb: v3(), uDust: v3(), uBound: v4(), uFireP: v3(), uFireC: v3(), uSeed: v3(),
    uGridOn: { value: 0 }, uGMin: v3(), uGh: { value: 1 }, uG: v4(), uGD: { value: null }, uGL: { value: null }, uGA: { value: null }, uGB: { value: null },
    uGV: { value: null }, uGO: { value: null }, uPhase: v4(), uShiftA: v3(), uShiftB: v3(),
  });
  /** volumes visíveis, do maior para o menor */
  B.activeVolumes = () => [...active].filter((v) => v.visible).sort((a, b) => b.cap.z - a.cap.z);
  B.setVolume = (v) => {
    const u = VU;
    u.uVolOn.value = v && !v.grid ? 1 : 0;
    u.uGridOn.value = v && v.grid ? 1 : 0;
    if (!v) return;
    u.uO.value.copy(v.origin);
    u.uCap.value.copy(v.cap);
    if (v.grid) {
      u.uShape.value.copy(v.shape); u.uDens.value = v.dens; u.uIris.value = v.iris;
      u.uCore.value.copy(v.core); u.uMid.value.copy(v.mid); u.uAlb.value.copy(v.albedo); u.uDust.value.copy(v.dust);
      u.uFireP.value.copy(v.fireP); u.uFireC.value.copy(v.fireC); u.uSeed.value.copy(v.seed);
      return;
    }
    u.uStem.value.copy(v.stem);
    u.uSkirt.value.copy(v.skirt);
    u.uMove.value.copy(v.move);
    u.uShape.value.copy(v.shape);
    u.uDens.value = v.dens;
    u.uGrow.value = v.grow;
    u.uTwist.value.copy(v.twist);
    u.uDrift.value.copy(v.drift);
    u.uIris.value = v.iris;
    u.uHeatA.value.copy(v.heat);
    u.uCore.value.copy(v.core);
    u.uMid.value.copy(v.mid);
    u.uAlb.value.copy(v.albedo);
    u.uDust.value.copy(v.dust);
    u.uFireP.value.copy(v.fireP);
    u.uFireC.value.copy(v.fireC);
    u.uSeed.value.copy(v.seed);
    // esfera que contém capa, coluna e saia (e o quanto o vento empurrou)
    const amp = v.shape.y;
    const top = Math.max(v.cap.x + (v.cap.z + amp) * Math.max(1, v.cap.w), v.stem.w > 0 ? v.stem.z + amp : 0);
    const wide = Math.max(v.cap.y + v.cap.z + amp, v.skirt.w > 0 ? v.skirt.x + v.skirt.y + amp : 0, Math.max(v.stem.x * 2, v.stem.y) * v.stem.w + amp + v.twist.z);
    const cy = top * 0.5;
    u.uBound.value.set(v.drift.x * 0.6, cy, v.drift.y * 0.6, Math.sqrt(wide * wide + cy * cy) + Math.hypot(v.drift.x, v.drift.y) * 0.75);
  };
  B.volumeMaterial = (sceneU, extra, steps, lsteps) => B.pass(VOL_FRAG(), Object.assign({}, sceneU, VU, extra), {
    defines: { STEPS: steps, LSTEPS: lsteps, GDETAIL: 1 }, transparent: true, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
  });
  B.volumeReflMaterial = (sceneU, extra, steps) => B.pass(REFL_FRAG(), Object.assign({}, sceneU, VU, extra), { defines: { RSTEPS: steps } });
})();
