/* Ambiente: ruído 3D gerado na placa de vídeo, biomas (cor e relevo por latitude/longitude),
   relógio de 24 horas com atmosfera física (Rayleigh, Mie e ozônio), nuvens e clima. */
(function () {
  'use strict';
  const B = (window.BFX = window.BFX || {});
  if (!window.THREE) return;
  const THREE = window.THREE;

  // ------------------------------------------------------------ utilitário: desenhar um retângulo cheio
  const tri = new THREE.BufferGeometry();
  tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  B.QUAD_VERT = /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }
  `;
  const qcam = new THREE.Camera();
  const qmesh = new THREE.Mesh(tri);
  qmesh.frustumCulled = false;
  const qscene = new THREE.Scene();
  qscene.add(qmesh);
  /** material de tela cheia */
  B.passes = [];   // todos os passes de tela cheia, para compilar em paralelo na abertura
  B.pass = (fragmentShader, uniforms, extra = {}) => {
    const m = new THREE.ShaderMaterial({
      vertexShader: B.QUAD_VERT, fragmentShader, uniforms, depthTest: false, depthWrite: false, blending: THREE.NoBlending, ...extra,
    });
    B.passes.push(m);
    return m;
  };
  B.blit = (renderer, mat, target, layer = 0) => {
    qmesh.material = mat;
    const a = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(target, layer);
    renderer.render(qscene, qcam);
    renderer.autoClear = a;
  };

  // ------------------------------------------------------------ ruído 3D contínuo nas bordas (128³, feito na GPU)
  // R = "couve-flor" (Worley invertido, 4 oitavas) · G = ruído suave · B = Worley fino · A = suave fino
  const NOISE_FRAG = /* glsl */ `
    uniform float uZ;
    varying vec2 vUv;
    uvec3 pcg(uvec3 v) {
      v = v * 1664525u + 1013904223u;
      v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
      v ^= v >> 16u;
      v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
      return v;
    }
    vec3 h3(ivec3 c, int n, int s) {
      c = ((c % n) + n) % n;
      return vec3(pcg(uvec3(c + s * 131)) & 0xffffu) / 65535.0;
    }
    float worley(vec3 p, int n, int s) {
      p *= float(n);
      ivec3 i = ivec3(floor(p));
      vec3 f = fract(p);
      float b = 9.0;
      for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
        ivec3 o = ivec3(x, y, z);
        vec3 d = vec3(o) + h3(i + o, n, s) - f;
        b = min(b, dot(d, d));
      }
      return 1.0 - min(1.0, sqrt(b));
    }
    float value(vec3 p, int n, int s) {
      p *= float(n);
      ivec3 i = ivec3(floor(p));
      vec3 f = fract(p);
      f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
      #define H(a, b, c) h3(i + ivec3(a, b, c), n, s).x
      return mix(mix(mix(H(0,0,0), H(1,0,0), f.x), mix(H(0,1,0), H(1,1,0), f.x), f.y),
                 mix(mix(H(0,0,1), H(1,0,1), f.x), mix(H(0,1,1), H(1,1,1), f.x), f.y), f.z);
    }
    void main() {
      vec3 p = vec3(vUv, uZ);
      float w1 = worley(p, 5, 1), w2 = worley(p, 10, 2), w3 = worley(p, 20, 3), w4 = worley(p, 40, 4);
      float v1 = value(p, 4, 5), v2 = value(p, 8, 6), v3 = value(p, 16, 7), v4 = value(p, 32, 8);
      gl_FragColor = vec4(w1 * 0.60 + w2 * 0.27 + w3 * 0.09 + w4 * 0.04, v1 * 0.5 + v2 * 0.27 + v3 * 0.15 + v4 * 0.08,
        w2 * 0.48 + w3 * 0.34 + w4 * 0.18, v3 * 0.6 + v4 * 0.4);
    }
  `;
  function noise3D(renderer, N) {
    const rt = new THREE.WebGL3DRenderTarget(N, N, N, { depthBuffer: false });
    const t = rt.texture;
    t.format = THREE.RGBAFormat;
    t.type = THREE.UnsignedByteType;
    t.minFilter = t.magFilter = THREE.LinearFilter;
    t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
    const m = B.pass(NOISE_FRAG, { uZ: { value: 0 } });
    for (let k = 0; k < N; k++) {
      m.uniforms.uZ.value = (k + 0.5) / N;
      B.blit(renderer, m, rt, k);
    }
    renderer.setRenderTarget(null);
    m.dispose();
    return t;
  }

  // ------------------------------------------------------------ biomas
  // elipses [lat, lon, raio lat, raio lon] e cadeias de montanhas (linhas) aproximadas à mão
  const DESERT = [[23, 8, 10, 27], [23, 47, 9, 10], [29, 62, 6, 13], [41, 92, 6, 19], [-23, 19, 8, 6], [-25, 131, 8, 16], [-23, -69.5, 8, 2.2], [34, -112, 7, 8], [43, 62, 6, 12], [8, 47, 6, 5]];
  const JUNGLE = [[-4, -62, 11, 18], [-10, -69, 6, 6], [0, 20, 7, 11], [0, 113, 11, 19], [6, -5, 3.5, 10], [14, -86, 6, 8], [-5, 142, 7, 9], [16, 101, 8, 7], [4, -75, 6, 4]];
  const ATLANTIC = [[-24, -48.5, 5, 4], [-16, -39.6, 6, 1.6], [-21, -42, 3, 2.5]];
  const CERRADO = [[-14, -49, 7, 6.5], [-18, -46, 4, 5]];
  const CAATINGA = [[-9, -40.5, 5, 4.5]];
  const PAMPA = [[-32, -56, 5, 6]];
  const PANTANAL = [[-17.6, -57.2, 3.6, 2.6]];
  const ICE = [[73, -40, 11, 15], [79, 95, 3, 12], [79, 20, 3, 8]];
  const RANGES = [ // [altura, largura em graus, pontos]
    [3.0, 2.6, [[10, -73], [1, -78], [-9, -77], [-15, -72], [-21, -67.5], [-33, -70], [-42, -72], [-51, -73]]],
    [2.4, 4.0, [[63, -140], [58, -128], [50, -117], [41, -109], [33, -107], [24, -104], [17, -96]]],
    [3.6, 3.2, [[37, 71], [33, 78], [29, 85], [28, 93], [30, 100]]],
    [2.6, 6.0, [[34, 82], [34, 92]]],
    [2.2, 2.2, [[44, 6.5], [46.5, 10], [47, 14]]],
    [2.0, 1.8, [[43.4, 41], [41.5, 47]]],
    [1.4, 2.6, [[60, 7], [66, 15], [69, 21]]],
    [1.2, 1.6, [[52, 59], [60, 59.5], [66, 62]]],
    [1.8, 3.5, [[13, 38], [7, 38], [-1, 36], [-8, 34]]],
    [1.6, 3.0, [[31, -6], [35, 2]]],
    [1.6, 3.0, [[37, 34], [38, 43], [33, 49], [29, 53]]],
    [1.5, 3.0, [[49, 88], [51, 97], [54, 108], [60, 118], [64, 140]]],
    [1.4, 1.6, [[36, 138], [40, 140.5]]],
    [1.6, 1.6, [[-3.5, 137], [-6, 144]]],
    [1.2, 1.6, [[-43.5, 170.5], [-41, 173]]],
    [0.9, 2.0, [[-37, 148], [-28, 152]]],
    [0.8, 1.8, [[35, -83], [41, -76]]],
    [0.9, 1.7, [[-19.5, -43.5], [-22.4, -45], [-25.2, -49], [-28.3, -49.6]]],
    [0.8, 2.6, [[5, -61.5], [1.8, -64.5]]],
    [0.7, 1.7, [[-10.5, -41.4], [-14, -41.8], [-17, -43]]],
    [0.5, 3.2, [[-14, -47.5], [-16.5, -51]]],
  ];
  const C = {
    jungle: [0.017, 0.046, 0.016], atlantic: [0.022, 0.054, 0.018], savanna: [0.105, 0.102, 0.046], cerrado: [0.062, 0.080, 0.031],
    caatinga: [0.150, 0.122, 0.070], pampa: [0.085, 0.125, 0.036], pantanal: [0.068, 0.100, 0.034], temperate: [0.060, 0.092, 0.030],
    boreal: [0.024, 0.044, 0.024], tundra: [0.135, 0.120, 0.085], desert: [0.430, 0.275, 0.135], rock: [0.150, 0.128, 0.105], ice: [0.47, 0.53, 0.61],
  };
  const lerp3 = (a, b, t) => { a[0] += (b[0] - a[0]) * t; a[1] += (b[1] - a[1]) * t; a[2] += (b[2] - a[2]) * t; };
  const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  function blob(list, lat, lon, n) {
    let m = 0;
    for (const e of list) {
      const a = (lat - e[0]) / e[2];
      let dl = lon - e[1];
      if (dl > 180) dl -= 360; else if (dl < -180) dl += 360;
      const b = dl / e[3];
      m = Math.max(m, 1 - ss(0.55, 1.15, Math.sqrt(a * a + b * b) + n * 0.55));
    }
    return m;
  }
  function range(lat, lon) {
    let h = 0;
    const cl = Math.cos((lat * Math.PI) / 180);
    for (const [H, w, pts] of RANGES) {
      let best = 1e9;
      for (let i = 0; i < pts.length - 1; i++) {
        const [ay, ax] = pts[i];
        const [by, bx] = pts[i + 1];
        const ux = (bx - ax) * cl, uy = by - ay;
        const px = (lon - ax) * cl, py = lat - ay;
        const t = Math.min(1, Math.max(0, (px * ux + py * uy) / (ux * ux + uy * uy)));
        const dx = px - ux * t, dy = py - uy * t;
        best = Math.min(best, dx * dx + dy * dy);
      }
      const d = Math.sqrt(best) / w;
      if (d < 1.6) h = Math.max(h, H * Math.exp(-d * d * 1.6));
    }
    return h;
  }
  /** cor (albedo linear), altura extra (em "alturas de montanha") e chance de cidade em (lat, lon) */
  B.biome = function (lat, lon, out) {
    const f = B.noiseUtil.fbm;
    const u = (lon + 180) * 0.22, v = (lat + 90) * 0.22;
    const n = f(u, v, 4096, 3, 4) - 0.5;          // manchas grandes
    const n2 = f(u * 4 + 9, v * 4 + 3, 4096, 21, 4) - 0.5; // textura
    const al = Math.abs(lat + n * 10);
    const c = [C.savanna[0], C.savanna[1], C.savanna[2]];
    lerp3(c, C.temperate, ss(24, 36, al));
    lerp3(c, C.boreal, ss(47, 57, al));
    lerp3(c, C.tundra, ss(63, 70, al));
    const des = blob(DESERT, lat, lon, n);
    const jun = blob(JUNGLE, lat, lon, n);
    const caa = blob(CAATINGA, lat, lon, n);
    lerp3(c, C.cerrado, blob(CERRADO, lat, lon, n));
    lerp3(c, C.pampa, blob(PAMPA, lat, lon, n));
    lerp3(c, C.caatinga, caa);
    lerp3(c, C.jungle, jun);
    lerp3(c, C.atlantic, blob(ATLANTIC, lat, lon, n));
    lerp3(c, C.pantanal, blob(PANTANAL, lat, lon, n * 1.6 + n2 * 0.8) * 0.75);
    lerp3(c, C.desert, des);
    const mt = range(lat, lon);
    const rough = Math.max(0, n2 + 0.5);
    const h = mt * (0.45 + 1.1 * rough) + Math.max(0, n + 0.05) * 1.7;
    lerp3(c, C.rock, ss(0.7, 2.0, h) * 0.85);
    const snow = ss(2.5 - Math.abs(lat) * 0.014, 3.5 - Math.abs(lat) * 0.014, h);
    let ice = Math.max(blob(ICE, lat, lon, n * 0.5), ss(76, 80, Math.abs(lat)), lat < 0 ? ss(61, 63, -lat) : 0);
    ice = Math.max(ice, mt > 0.6 ? snow : 0);
    lerp3(c, C.ice, ice);
    const k = 1 + n2 * 0.75;
    out.r = c[0] * k; out.g = c[1] * k; out.b = c[2] * k;
    out.h = h;
    out.city = (1 - des) * (1 - ice) * (1 - jun * 0.85) * (1 - ss(1, 2, h)) * (1 - ss(52, 64, Math.abs(lat)));
    return out;
  };

  // ------------------------------------------------------------ relógio: sol, lua, luz ambiente
  const L = (r, g, b) => new THREE.Vector3(r, g, b);
  const clamp01 = (x) => Math.min(1, Math.max(0, x));
  /** cor da luz direta depois de atravessar a atmosfera, para uma elevação em graus */
  function sunColor(el) {
    const e = Math.max(el, -1.5);
    const m = 1 / (Math.sin((e * Math.PI) / 180) + 0.50572 * Math.pow(e + 6.07995, -1.6364));
    const mie = 0.055 * m;
    const f = (b) => Math.exp(-(b * m * 0.92 + mie));
    const up = ss(-2.5, 3, el);
    const k = 3.35 * (1 + 0.55 * (1 - ss(5, 40, el))) * up;
    return L(f(0.046) * k, f(0.115) * k, f(0.262) * k);
  }
  const AMB = [ // elevação do sol -> luz ambiente
    [-18, 0.055, 0.080, 0.145], [-6, 0.15, 0.16, 0.27], [0, 0.26, 0.25, 0.36], [10, 0.30, 0.345, 0.47], [35, 0.39, 0.50, 0.70], [70, 0.42, 0.55, 0.78],
  ];
  function ambient(el) {
    let i = 0;
    while (i < AMB.length - 2 && el > AMB[i + 1][0]) i++;
    const a = AMB[i], b = AMB[i + 1];
    const t = clamp01((el - a[0]) / (b[0] - a[0]));
    return L(a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t);
  }
  B.TIMES = { dia: { nome: 'Dia', h: 10 }, tarde: { nome: 'Entardecer', h: 16.7 }, noite: { nome: 'Noite', h: 21.5 } };
  B.WEATHER = {
    limpo: { nome: 'Céu limpo', cover: 0.12, fog: 0.0, rain: 0, snow: 0, sun: 1, amb: 1 },
    nuvens: { nome: 'Nuvens', cover: 0.5, fog: 0.06, rain: 0, snow: 0, sun: 0.88, amb: 1 },
    nublado: { nome: 'Nublado', cover: 0.95, fog: 0.22, rain: 0, snow: 0, sun: 0.22, amb: 0.9 },
    chuva: { nome: 'Chuva', cover: 1.0, fog: 0.38, rain: 0.7, snow: 0, sun: 0.10, amb: 0.72 },
    tempestade: { nome: 'Tempestade', cover: 1.0, fog: 0.5, rain: 1, snow: 0, sun: 0.04, amb: 0.46, bolts: 1 },
    neve: { nome: 'Neve', cover: 0.95, fog: 0.5, rain: 0, snow: 1, sun: 0.22, amb: 1.05 },
    neblina: { nome: 'Neblina', cover: 0.7, fog: 1.0, rain: 0, snow: 0, sun: 0.4, amb: 0.95 },
  };
  /** aplica hora (0–24) e clima aos uniforms da cena; space = vista do planeta. Devolve a exposição base. */
  B.applyTime = function (u, hour, weather, space) {
    const W = B.WEATHER[weather] || B.WEATHER.limpo;
    const a = ((hour - 6) / 12) * Math.PI;             // 6 h = nascente, 18 h = poente
    const el = Math.sin(a) * 66;                        // elevação do sol em graus
    const er = (el * Math.PI) / 180;
    const sun = L(Math.cos(a), 0, -0.42).normalize().multiplyScalar(Math.cos(er));
    sun.y = Math.sin(er);
    u.uSunDir.value.copy(sun);
    const night = 1 - ss(-9, -1.5, el);
    const key = sunColor(el);
    const dir = sun.clone();
    if (el < -2.2) {                                    // a lua assume
      dir.set(0.45, 0.62, -0.5).normalize();
      const k = ss(-2.2, -9, el) * -1 + 1;
      key.set(0.24, 0.335, 0.54).multiplyScalar(1 - k * 0.9);
    }
    if (space) {
      const day = ss(-6, 20, el);
      dir.set(-0.72 + 0.3 * day, 0.30 + 0.34 * day, 0.42 + 0.25 * day);
      if (night > 0.5) { dir.set(0.62, 0.3, -0.55); key.set(0.5, 0.62, 0.85); }
      dir.normalize();
    }
    const cl = space ? 1 : W.sun;
    u.uKeyDir.value.copy(dir);
    u.uKeyCol.value.copy(key).multiplyScalar(cl);
    u.uAmbient.value.copy(ambient(el)).multiplyScalar(space ? 1 : W.amb);
    if (!space && W.cover > 0.6) {                      // céu fechado: luz ambiente cinza
      const m = (u.uAmbient.value.x + u.uAmbient.value.y + u.uAmbient.value.z) / 3;
      u.uAmbient.value.lerp(L(m * 0.96, m, m * 1.06), (W.cover - 0.6) * 2);
    }
    u.uNight.value = night;
    u.uStarK.value = space ? 1 : night * (1 - W.cover);
    u.uSpace.value = space ? 1 : 0;
    u.uCover.value = space ? 0.3 : W.cover;
    u.uSkySun.value = cl;
    u.uFogD.value = space ? 0 : W.fog;
    u.uWet.value = space ? 0 : W.rain;
    u.uSnow.value = space ? 0 : W.snow;
    B.skyDirty = true;
    return (0.92 + 0.12 * (1 - ss(5, 40, el))) * (1 + 0.34 * night + 0.30 * ss(7, 0, el) * ss(-11, -4, el));
  };
  B.envUniforms = function () {
    const R = B.renderer;
    if (!B.noise3) B.noise3 = noise3D(R, B.lowEnd ? 64 : 128);
    if (!B.skyRT) {
      B.skyRT = new THREE.WebGLRenderTarget(B.lowEnd ? 256 : 512, B.lowEnd ? 128 : 256, {
        type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
        wrapS: THREE.RepeatWrapping, wrapT: THREE.ClampToEdgeWrapping,
      });
    }
    return {
      uSunDir: { value: L(0, 1, 0) }, uSkyTex: { value: B.skyRT.texture }, uSkySun: { value: 1 }, uCover: { value: 0.2 },
      uNight: { value: 0 }, uStarK: { value: 1 }, uSpace: { value: 0 },
      uFogD: { value: 0 }, uWet: { value: 0 }, uSnow: { value: 0 },
      uNoise3: { value: B.noise3 },
      uWind: { value: new THREE.Vector2(0.6, 0.25) },
      uCloudA: { value: 1 },
      uFrame: { value: 0 },                              // sorteio por quadro (raios e volumes)
    };
  };
  B.ENV_GLSL = /* glsl */ `
    uniform vec3 uSunDir;
    uniform sampler2D uSkyTex;
    uniform float uCover;
    uniform float uNight;
    uniform float uStarK;
    uniform float uSpace;
    uniform float uFogD;
    uniform float uWet;
    uniform float uSnow;
    uniform sampler3D uNoise3;
    vec4 N3(vec3 p) { return textureLod(uNoise3, p, 0.0); }
    uniform vec2 uWind;
    uniform float uCloudA;
    uniform float uFrame;

    vec2 skyUv(vec3 d) {
      float el = asin(clamp(d.y, -1.0, 1.0)) / 1.5707963;
      return vec2(atan(d.z, d.x + 1e-6) / 6.2831853, 0.5 + 0.5 * sign(el) * sqrt(abs(el)));
    }
    vec3 skyLod(vec3 d, float lod) { return textureLod(uSkyTex, skyUv(d), lod).rgb * (0.3 + 0.7 * uDim); }
    vec3 skyColor(vec3 d) { return skyLod(d, 0.0); }

    float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
    float ignT(vec2 p) { return ign(p + 5.588238 * mod(uFrame, 64.0)); }
  `;

  // ------------------------------------------------------------ céu físico, assado num mapa pequeno
  const SKYBAKE = /* glsl */ `
    uniform vec3 uSunDir;
    uniform float uSkySun;
    uniform float uCover;
    uniform float uNight;
    uniform float uTime;
    uniform float uFogD;
    uniform vec3 uAmbient;
    uniform vec3 uKeyCol;
    uniform vec3 uKeyDir;
    uniform sampler3D uNoise3;
    vec4 N3(vec3 p) { return textureLod(uNoise3, p, 0.0); }
    varying vec2 vUv;
    const vec3 BR = vec3(5.802e-6, 13.558e-6, 33.1e-6);
    const float BM = 3.996e-6;
    const vec3 BO = vec3(0.650e-6, 1.881e-6, 0.085e-6);
    const float RG = 6360e3;
    const float RA = 6440e3;
    float exitDist(vec3 o, vec3 d, float r) { float b = dot(o, d); float c = dot(o, o) - r * r; float h = b * b - c; return h < 0.0 ? -1.0 : -b + sqrt(h); }
    vec3 dens(float h) { return vec3(exp(-h / 8000.0), exp(-h / 1200.0), max(0.0, 1.0 - abs(h - 25000.0) / 15000.0)); }
    vec3 scatter(vec3 rd) {
      vec3 ro = vec3(0.0, RG + 600.0, 0.0);
      float tm = exitDist(ro, rd, RA);
      float b = dot(ro, rd);
      float c = dot(ro, ro) - RG * RG;
      float h = b * b - c;
      if (h > 0.0 && -b - sqrt(h) > 0.0) tm = min(tm, -b - sqrt(h));
      float ds = tm / 28.0;
      vec3 od = vec3(0.0);
      vec3 sr = vec3(0.0), sm = vec3(0.0), ms = vec3(0.0);
      for (int i = 0; i < 28; i++) {
        vec3 p = ro + rd * (float(i) + 0.5) * ds;
        vec3 dn = dens(length(p) - RG) * ds;
        od += dn;
        float tl = exitDist(p, uSunDir, RA);
        float bl = dot(p, uSunDir);
        float hl = bl * bl - (dot(p, p) - RG * RG);
        float shade = hl > 0.0 && bl < 0.0 ? 0.0 : 1.0;
        vec3 ol = vec3(0.0);
        float dl = tl / 8.0;
        for (int j = 0; j < 8; j++) ol += dens(length(p + uSunDir * (float(j) + 0.5) * dl) - RG) * dl;
        vec3 o = od + ol;
        vec3 T = exp(-(BR * o.x + BM * 1.1 * o.y + BO * o.z));
        sr += T * dn.x * shade;
        sm += T * dn.y * shade;
        // rebotes múltiplos aproximados: ilumina o crepúsculo e clareia o horizonte
        ms += exp(-(BR * (od.x + ol.x * 0.35) + BM * od.y + BO * (od.z + ol.z * 0.5))) * dn.x * smoothstep(-0.22, 0.12, dot(normalize(p), uSunDir));
      }
      float mu = dot(rd, uSunDir);
      float pr = 0.0596831 * (1.0 + mu * mu);
      float g = 0.76;
      float pm = 0.1193662 * ((1.0 - g * g) * (1.0 + mu * mu)) / ((2.0 + g * g) * pow(1.0 + g * g - 2.0 * g * mu, 1.5));
      return (sr * BR * pr + sm * BM * pm + ms * BR * 0.030) * 20.0;
    }
    void main() {
      float az = vUv.x * 6.2831853;
      float s = vUv.y * 2.0 - 1.0;
      float el = sign(s) * s * s * 1.5707963;
      float below = min(el, 0.0);
      el = max(el, 0.004);
      vec3 d = vec3(cos(el) * cos(az), sin(el), cos(el) * sin(az));
      vec3 c = scatter(d) + vec3(0.0022, 0.0042, 0.0105) * (1.0 - 0.5 * d.y);
      float lc = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = max(mix(vec3(lc), c, 1.16), 0.0);
      // nuvens numa camada curva, com espessura e borda iluminada
      float cov = uCover;
      c *= mix(1.0, 0.30, smoothstep(0.6, 1.0, cov) * (1.0 - uSkySun));
      if (cov > 0.02) {
        vec2 p = d.xz / (d.y + 0.16);
        vec3 q = vec3(p * 0.16 + uTime * 0.0011, 0.31 + uTime * 0.0004);
        float w = N3(q * 0.6).g - 0.5;
        float n = N3(q + w * 0.25).g * 0.55 + N3(q * 2.7 + w * 0.4).r * 0.30 + N3(q * 7.1).b * 0.15;
        float th = mix(0.70, 0.26, cov);
        float dn = smoothstep(th, th + 0.24, n);
        vec3 q2 = q + vec3(uKeyDir.xz * 0.035, 0.0);
        float n2 = N3(q2 + w * 0.25).g * 0.55 + N3(q2 * 2.7 + w * 0.4).r * 0.30 + 0.075;
        float od = smoothstep(th, th + 0.34, n2) * 2.6;
        float mu = max(dot(d, uKeyDir), 0.0);
        vec3 lit = uKeyCol * (0.24 * exp(-od) + 0.05 + 0.9 * pow(mu, 14.0) * exp(-od * 1.8)) + uAmbient * mix(0.62, 0.42, cov * dn);
        lit = mix(lit, c * 1.3, 0.3 * exp(-d.y * 9.0));
        c = mix(c, lit, dn * smoothstep(0.0, 0.10, d.y) * mix(0.9, 0.99, cov));
      }
      // neblina clareia o horizonte
      c = mix(c, uAmbient * 0.95 + uKeyCol * 0.06, clamp(uFogD * exp(-d.y * 3.5), 0.0, 1.0) * 0.92);
      c *= mix(1.0, 0.55, smoothstep(0.0, -0.8, below));
      gl_FragColor = vec4(min(c, vec3(60.0)), 1.0);
    }
  `;
  /** refaz o mapa do céu quando a hora muda ou, devagar, por causa das nuvens */
  B.updateSky = function (renderer, u, time) {
    if (!B.skyMat) B.skyMat = B.pass(SKYBAKE, Object.assign({}, u));
    if (!B.skyDirty && time - (B._skyT || 0) < 0.1) return;
    B.skyDirty = false;
    B._skyT = time;
    B.blit(renderer, B.skyMat, B.skyRT);
  };

  // ------------------------------------------------------------ cúpula do céu
  const SKY_VERT = /* glsl */ `
    varying vec3 vDir;
    void main() {
      vDir = position;
      vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
      gl_Position = vec4(p.xy, p.w * 0.9999999, p.w);
    }
  `;
  const SKY_FRAG = () => B.SCENE_GLSL + /* glsl */ `
    varying vec3 vDir;
    void main() {
      vec3 d = normalize(vDir);
      // via láctea: faixa de poeira e estrelas não resolvidas
      vec3 ax = normalize(vec3(0.35, 0.5, -0.79));
      float band = dot(d, ax);
      float n = N3(d * 1.1 + 0.2).g;
      float n2 = N3(d * 3.1 + 0.6).g;
      float w = exp(-band * band * 14.0);
      float dust = smoothstep(0.42, 0.72, n * 0.6 + n2 * 0.4 + (0.12 - abs(band)) * 0.6);
      vec3 mw = mix(vec3(0.011, 0.015, 0.026), vec3(0.035, 0.028, 0.024), exp(-band * band * 60.0)) * w * (0.35 + 1.5 * n * n2) * (1.0 - 0.8 * dust * exp(-band * band * 90.0));
      vec3 space = vec3(0.0012, 0.0018, 0.0035) + mw;
      vec3 col = mix(skyColor(d) + mw * uStarK * smoothstep(0.02, 0.4, d.y) * 0.8, space * (0.3 + 0.7 * uDim), uSpace);
      // disco do sol (ou da lua) com escurecimento da borda
      float s = dot(d, uKeyDir);
      float disc = smoothstep(0.99962, 0.99984, s);
      float hide = 1.0 - (1.0 - uSpace) * smoothstep(0.3, 0.75, uCover);
      col += uKeyCol * (disc * mix(14.0, 4.0, uNight) + pow(max(s, 0.0), 1400.0) * 0.7) * hide;
      gl_FragColor = vec4(col, 1.0);
    }
  `;
  B.makeSky = function (sceneU) {
    const m = new THREE.Mesh(
      new THREE.SphereGeometry(1, 48, 32),
      new THREE.ShaderMaterial({ uniforms: Object.assign({}, sceneU), vertexShader: SKY_VERT, fragmentShader: SKY_FRAG(), side: THREE.BackSide, depthWrite: false, depthFunc: THREE.LessEqualDepth }),
    );
    m.frustumCulled = false;
    m.renderOrder = 50; // por último entre os opacos: só pinta onde não há nada na frente
    return m;
  };
})();
