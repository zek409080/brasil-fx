/* Fogo e fumaça volumétricos (ray marching) e o passe de cena que os combina com o resto.
   Ordem do quadro: objetos opacos (com profundidade) → volumes em resolução menor → objetos
   transparentes (faíscas, clarões, vidro) por cima. Assim a fumaça some atrás dos blocos,
   os blocos somem dentro da fumaça e as faíscas continuam nítidas.

   A forma é procedural e artística: uma capa em anel (toro) que rola, uma coluna e uma saia
   de poeira, deformadas por ruído 3D. Nada aqui calcula energia, alcance ou danos. */
(function () {
  'use strict';
  const B = (window.BFX = window.BFX || {});
  if (!window.THREE) return;
  const THREE = window.THREE;

  const QUAD_VERT = /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }
  `;

  const VOL_FRAG = () => B.SCENE_GLSL + /* glsl */ `
    uniform sampler2D uDepth;
    uniform mat4 uProjInv;
    uniform mat4 uCamWorld;
    uniform float uJit;
    uniform vec3 uO;
    uniform vec4 uCap;      // altura do centro, raio do anel, raio do tubo, achatamento
    uniform vec4 uStem;     // raio embaixo, raio em cima, altura, quantidade
    uniform vec4 uSkirt;    // raio, espessura, achatamento, quantidade
    uniform float uGrow;    // a textura da capa cresce junto com ela
    uniform vec3 uMove;     // rolagem da capa (rad), subida da coluna, escala da textura da saia
    uniform vec4 uTwist;    // giro, torção com a altura, curvatura do eixo, fase da curva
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
    uniform float uLight;
    varying vec2 vUv;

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
      // saia: lençol baixo de poeira que engrossa na frente
      float c = 1e3;
      if (uSkirt.w > 0.0) {
        float u = r / max(uSkirt.x, 0.01);
        float hs = uSkirt.y * uSkirt.w * (0.12 + 0.88 * smoothstep(0.35, 0.95, u));
        c = max(p.y - hs, (r - uSkirt.x - hs * 0.4) * 0.8);
      }
      w = vec3(1.0 / (1.0 + max(a, 0.0) * 6.0), 1.0 / (1.0 + max(b, 0.0) * 6.0), 1.0 / (1.0 + max(c, 0.0) * 6.0));
      w = pow(w, vec3(3.0)) * vec3(1.0, uStem.w > 0.0 ? 1.0 : 0.0, uSkirt.w > 0.0 ? 1.0 : 0.0);
      w /= max(w.x + w.y + w.z, 1e-4);
      float kk = 0.35 * uCap.z + 0.05;
      return min(smin(a, b, kk), c);
    }

    // coordenada de ruído que acompanha o movimento: a capa rola em torno do anel, a coluna sobe
    vec3 flow(vec3 p, vec3 w, vec2 q) {
      float r = max(length(p.xz), 1e-3);
      float an = uMove.x * exp(-dot(q, q) / (uCap.z * uCap.z * 7.0)) * smoothstep(0.0, uCap.y * 0.8 + uCap.z * 0.45, r);
      float cs = cos(an), sn = sin(an);
      vec2 q2 = vec2(cs * q.x - sn * q.y, sn * q.x + cs * q.y);
      vec3 pc = vec3(p.xz * ((q2.x + uCap.y) / r), q2.y * uCap.w).xzy * uGrow;
      vec3 ps = p - vec3(0.0, uMove.y, 0.0);
      vec3 pk = vec3(p.x * uMove.z, p.y * 1.3 - uMove.y * 0.15, p.z * uMove.z);
      if (w.z > 0.6) return pk;
      return mix(ps, pc, smoothstep(0.25, 0.75, w.x / max(w.x + w.y, 1e-3)));
    }

    // x = densidade, y = calor, z = quanto é poeira, w = distância livre
    vec4 field(vec3 p, bool fine) {
      vec3 w; vec2 q;
      if (uTwist.z > 0.0) {
        float kb = clamp(p.y / max(uStem.z, 0.1), 0.0, 1.0);
        p.xz += vec2(sin(p.y * 0.55 + uTwist.w), cos(p.y * 0.43 + uTwist.w * 0.83)) * uTwist.z * kb * (1.15 - kb);
      }
      float sd = shape(p, w, q);
      float amp = uShape.y;
      if (sd > amp * 0.75) return vec4(0.0, 0.0, 0.0, sd - amp * 0.7);
      vec3 fp = p;
      if (uTwist.x != 0.0) {
        float ta = uTwist.x + p.y * uTwist.y;
        float tc = cos(ta), ts = sin(ta);
        fp.xz = vec2(tc * p.x - ts * p.z, ts * p.x + tc * p.z);
        fp.y *= 0.55;
      }
      vec3 c = flow(fp, w, q) * uShape.x + uSeed;
      vec4 n = texture(uNoise3, c);
      float bump = n.r;
      if (fine) {
        vec4 n2 = texture(uNoise3, c * 2.9 + n.g * 0.18);
        float n3 = texture(uNoise3, c * 7.3 + n2.g * 0.12).b;
        bump = n.r * 0.60 + n2.r * 0.27 + n3 * 0.15 + (n2.a - 0.5) * 0.08;
      }
      float e = -sd + (bump - 0.56) * amp * (1.9 + 0.9 * step(0.6, w.z)) - uShape.w * amp * (0.35 + 1.5 * (1.0 - n.g));
      float dens = clamp(e * uShape.z, 0.0, 1.0);
      dens *= smoothstep(0.0, 0.12, p.y + 0.06);
      float H = dot(w, uHeatA);
      // as dobras (onde o ruído afunda) mostram o interior quente; as pontas esfriam e escurecem
      float heat = H * (2.15 - 2.6 * bump + 0.55 * clamp(e / max(amp, 1e-3), 0.0, 1.0));
      return vec4(dens * dens * (3.0 - 2.0 * dens), max(heat, 0.0), w.z, 0.0);
    }

    float hg(float c, float g) { float g2 = g * g; return (1.0 - g2) / pow(1.0 + g2 - 2.0 * g * c, 1.5) * 0.25; }

    void main() {
      float z = texture2D(uDepth, vUv).x;
      vec4 v = uProjInv * vec4(vUv * 2.0 - 1.0, z * 2.0 - 1.0, 1.0);
      v.xyz /= v.w;
      float tScene = z >= 1.0 ? 1e6 : length(v.xyz);
      vec4 f = uProjInv * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
      vec3 rd = normalize(mat3(uCamWorld) * (f.xyz / f.w));
      vec3 ro = uCamWorld[3].xyz - uO;
      // interseção com a esfera que contém o volume
      vec3 oc = ro - uBound.xyz;
      float b = dot(oc, rd);
      float disc = b * b - dot(oc, oc) + uBound.w * uBound.w;
      if (disc <= 0.0) discard;
      disc = sqrt(disc);
      float t0 = max(-b - disc, 0.05);
      float t1 = min(-b + disc, tScene);
      if (rd.y < 0.0) t1 = min(t1, (-0.1 - ro.y) / rd.y);
      if (t1 <= t0) discard;

      float dt0 = max((t1 - t0) / float(STEPS), uCap.z * 0.055);
      float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))) + uJit);
      float t = t0 + dt0 * jit;
      vec3 acc = vec3(0.0);
      float T = 1.0;
      float cosS = dot(rd, uKeyDir);
      float phase = mix(hg(cosS, 0.55), 0.25, 0.55) * 4.0;
      float ls = uCap.z * 0.34 + uShape.y * 0.15;
      for (int i = 0; i < STEPS + 24; i++) {
        if (t > t1 || T < 0.015) break;
        vec3 p = ro + rd * t;
        vec4 s = field(p, true);
        if (s.x <= 0.001) { t += max(dt0, s.w * 0.8); continue; }
        float sig = s.x * uDens;
        // sombra própria em direção ao sol
        float od = 0.0;
        float lt = ls * 0.5;
        for (int j = 0; j < LSTEPS; j++) {
          od += field(p + uKeyDir * lt, false).x * ls;
          lt += ls * (1.0 + float(j) * 0.7);
        }
        od *= uDens;
        float sun = exp(-od) * 0.72 + exp(-od * 0.22) * 0.28;
        float powder = 1.0 - exp(-od * 1.6 - sig * 0.35);
        vec3 alb = mix(uAlb, uDust, s.z);
        float hgt = clamp(p.y / max(uCap.x + uCap.z, 0.1), 0.0, 1.0);
        vec3 amb = uAmbient * (0.35 + 0.65 * hgt) * (1.0 - 0.55 * s.x) * uDim;
        vec3 li = uKeyCol * sun * phase * mix(1.0, 0.55 + powder, 0.6) * uDim + amb;
        vec3 fd = p - uFireP;
        li += uFireC / (1.0 + dot(fd, fd) * 0.35) * (1.0 - 0.6 * s.x);
        for (int k = 0; k < NL; k++) {
          vec3 ld = uLightPos[k] - (p + uO);
          float qd = dot(ld, ld) / max(uLightRange[k] * uLightRange[k], 0.01);
          li += uLightCol[k] * (0.05 / (1.0 + qd));
        }
        // emissão: vermelho escuro -> laranja -> amarelo-branco
        float h = s.y;
        vec3 mid = mix(uMid, uDust, uIris * smoothstep(0.42, 0.62, texture(uNoise3, p * uShape.x * 0.55 + uSeed.zxy).g));
        vec3 em = mid * (0.55 * h * h * h + 1.15 * pow(max(h - 0.45, 0.0), 2.0)) * vec3(1.0, 0.45 + 0.55 * min(h, 1.0), 0.4 + 0.6 * min(h, 1.0))
                + uCore * 1.9 * pow(max(h - 0.95, 0.0), 1.6);
        vec3 src = alb * li + em * uLight;
        float a = exp(-sig * dt0);
        acc += T * (1.0 - a) * src;
        T *= a;
        t += dt0;
      }
      if (T > 0.995) discard;
      acc = min(acc, vec3(40.0));
      gl_FragColor = vec4(acc, 1.0 - T);
    }
  `;

  const COPY_FRAG = /* glsl */ `
    uniform sampler2D tMap;
    varying vec2 vUv;
    void main() { gl_FragColor = texture2D(tMap, vUv); }
  `;
  // amplia o volume respeitando as bordas: pesa os 4 vizinhos pela diferença de profundidade
  const UP_FRAG = /* glsl */ `
    uniform sampler2D tMap;
    uniform sampler2D uDepth;
    uniform vec2 uLow;
    uniform vec2 uNF;
    varying vec2 vUv;
    float lin(float z) { return uNF.x * uNF.y / (uNF.y - z * (uNF.y - uNF.x)); }
    void main() {
      float d = lin(texture2D(uDepth, vUv).x);
      vec2 p = vUv * uLow - 0.5;
      vec2 b = floor(p);
      vec2 f = p - b;
      vec4 sum = vec4(0.0);
      float ws = 0.0;
      for (int j = -1; j <= 2; j++) for (int i = -1; i <= 2; i++) {
        vec2 o = vec2(float(i), float(j));
        vec2 uv = (b + o + 0.5) / uLow;
        vec2 dd = (o - f) * 0.62;
        float w = exp(-dot(dd, dd) * 1.7);
        float dz = lin(texture2D(uDepth, uv).x);
        w *= 1.0 / (0.02 + abs(dz - d) / max(min(d, dz), 0.1)) + 1e-3;
        sum += texture2D(tMap, uv) * w;
        ws += w;
      }
      gl_FragColor = sum / ws;
    }
  `;

  const quadGeo = new THREE.BufferGeometry();
  quadGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const PREMULT = {
    transparent: true, depthTest: false, depthWrite: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
  };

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
      active.add(this);
    }
    hide() { this.visible = false; }
    show() { this.visible = true; }
    dispose() { active.delete(this); this.mesh.removeFromParent(); }
  }

  /** Passe que substitui o RenderPass: opacos, volumes e transparentes. */
  class ScenePass {
    constructor(renderer, scene, camera, opt) {
      this.enabled = true;
      this.needsSwap = false;
      this.clear = false;
      this.renderToScreen = false;
      this.scene = scene;
      this.camera = camera;
      this.scale = opt.scale || 0.6;
      this.steps = opt.steps || 56;
      this.lsteps = opt.lsteps || 4;
      this.rt = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, samples: opt.samples || 0, depthBuffer: true });
      this.rt.depthTexture = new THREE.DepthTexture(2, 2);
      this.low = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
      this.qcam = new THREE.Camera();
      this.qscene = new THREE.Scene();
      this.quad = new THREE.Mesh(quadGeo);
      this.quad.frustumCulled = false;
      this.qscene.add(this.quad);
      this.copyMat = new THREE.ShaderMaterial({ uniforms: { tMap: { value: this.rt.texture } }, vertexShader: QUAD_VERT, fragmentShader: COPY_FRAG, depthTest: false, depthWrite: false });
      this.upMat = new THREE.ShaderMaterial({
        uniforms: { tMap: { value: this.low.texture }, uDepth: { value: this.rt.depthTexture }, uLow: { value: new THREE.Vector2() }, uNF: { value: new THREE.Vector2() } },
        vertexShader: QUAD_VERT, fragmentShader: UP_FRAG, ...PREMULT,
      });
      this.frame = 0;
    }
    /** depois que os uniforms da cena existem */
    init(sceneU) {
      const v3 = () => ({ value: new THREE.Vector3() });
      const v4 = () => ({ value: new THREE.Vector4() });
      this.vu = Object.assign({}, sceneU, {
        uDepth: { value: this.rt.depthTexture }, uProjInv: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() }, uJit: { value: 0 },
        uO: v3(), uCap: v4(), uStem: v4(), uSkirt: v4(), uMove: v3(), uShape: v4(), uGrow: { value: 1 }, uTwist: v4(), uIris: { value: 0 }, uDens: { value: 1 }, uHeatA: v3(), uCore: v3(), uMid: v3(),
        uAlb: v3(), uDust: v3(), uBound: v4(), uFireP: v3(), uFireC: v3(), uSeed: v3(), uLight: { value: 1 },
      });
      this.volMat = new THREE.ShaderMaterial({
        uniforms: this.vu, vertexShader: QUAD_VERT, fragmentShader: VOL_FRAG(), defines: { STEPS: this.steps, LSTEPS: this.lsteps }, ...PREMULT,
      });
    }
    /** qualidade dos volumes (passos e resolução) */
    setQuality(steps, lsteps, scale) {
      if (this.volMat && (steps !== this.steps || lsteps !== this.lsteps)) {
        this.volMat.defines.STEPS = steps;
        this.volMat.defines.LSTEPS = lsteps;
        this.volMat.needsUpdate = true;
      }
      this.steps = steps;
      this.lsteps = lsteps;
      if (scale !== this.scale) { this.scale = scale; if (this.w) this.setSize(this.w, this.h); }
    }
    setSize(w, h) {
      this.w = w; this.h = h;
      this.rt.setSize(w, h);
      const lw = Math.max(2, Math.round(w * this.scale));
      const lh = Math.max(2, Math.round(h * this.scale));
      this.low.setSize(lw, lh);
      this.upMat.uniforms.uLow.value.set(lw, lh);
    }
    _quad(renderer, mat, target, clear) {
      this.quad.material = mat;
      renderer.setRenderTarget(target);
      if (clear) renderer.clear(true, false, false);
      renderer.render(this.qscene, this.qcam);
    }
    render(renderer, writeBuffer, readBuffer) {
      const auto = renderer.autoClear;
      const cam = this.camera;
      renderer.autoClear = false;
      renderer.setRenderTarget(this.rt);
      renderer.clear();
      cam.layers.set(0);
      renderer.render(this.scene, cam);

      let n = 0;
      if (this.volMat) {
        const u = this.vu;
        for (const v of active) {
          if (!v.visible) continue;
          if (!n) {
            u.uProjInv.value.copy(cam.projectionMatrixInverse);
            u.uCamWorld.value.copy(cam.matrixWorld);
            renderer.getClearColor(this._cc || (this._cc = new THREE.Color()));
            this._ca = renderer.getClearAlpha();
            renderer.setClearColor(0x000000, 0);
          }
          u.uO.value.copy(v.origin);
          u.uCap.value.copy(v.cap);
          u.uStem.value.copy(v.stem);
          u.uSkirt.value.copy(v.skirt);
          u.uMove.value.copy(v.move);
          u.uShape.value.copy(v.shape);
          u.uDens.value = v.dens;
          u.uGrow.value = v.grow;
          u.uTwist.value.copy(v.twist);
          u.uIris.value = v.iris;
          u.uHeatA.value.copy(v.heat);
          u.uCore.value.copy(v.core);
          u.uMid.value.copy(v.mid);
          u.uAlb.value.copy(v.albedo);
          u.uDust.value.copy(v.dust);
          u.uFireP.value.copy(v.fireP);
          u.uFireC.value.copy(v.fireC);
          u.uSeed.value.copy(v.seed);
          // esfera que contém capa, coluna e saia
          const amp = v.shape.y;
          const top = Math.max(v.cap.x + (v.cap.z + amp) * Math.max(1, v.cap.w), v.stem.w > 0 ? v.stem.z + amp : 0);
          const wide = Math.max(v.cap.y + v.cap.z + amp, v.skirt.w > 0 ? v.skirt.x + v.skirt.y + amp : 0, Math.max(v.stem.x * 2, v.stem.y) * v.stem.w + amp + v.twist.z);
          const cy = top * 0.5;
          u.uBound.value.set(0, cy, 0, Math.sqrt(wide * wide + cy * cy));
          this._quad(renderer, this.volMat, this.low, n === 0);
          n++;
        }
        if (n) {
          renderer.setClearColor(this._cc, this._ca);
          this.upMat.uniforms.uNF.value.set(cam.near, cam.far);
        }
      }
      if (n) {
        // a profundidade está em uso como textura: escreve no buffer final e desenha os transparentes lá
        this._quad(renderer, this.copyMat, readBuffer, false);
        this._quad(renderer, this.upMat, readBuffer, false);
      } else {
        this._quad(renderer, this.copyMat, readBuffer, false);
      }
      // transparentes: precisam da profundidade da cena; o buffer do compositor a recebe por cópia
      this._copyDepth(renderer, readBuffer);
      renderer.setRenderTarget(readBuffer);
      cam.layers.set(1);
      renderer.render(this.scene, cam);
      cam.layers.enable(0);
      renderer.autoClear = auto;
    }
    _copyDepth(renderer, target) {
      if (!this.depthMat) {
        this.depthMat = new THREE.ShaderMaterial({
          uniforms: { uDepth: { value: this.rt.depthTexture } }, vertexShader: QUAD_VERT,
          fragmentShader: 'uniform sampler2D uDepth; varying vec2 vUv; void main() { gl_FragDepth = texture2D(uDepth, vUv).x; gl_FragColor = vec4(0.0); }',
          depthTest: true, depthWrite: true, depthFunc: THREE.AlwaysDepth, colorWrite: false,
        });
      }
      this._quad(renderer, this.depthMat, target, false);
    }
    dispose() { this.rt.dispose(); this.low.dispose(); }
  }

  B.Volume = Volume;
  B.ScenePass = ScenePass;
})();
