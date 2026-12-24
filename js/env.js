/* Ambiente: ruído 3D compartilhado, biomas (cor e relevo por latitude/longitude),
   hora do dia (sol, céu, noite) e a cúpula do céu. */
(function () {
  'use strict';
  const B = (window.BFX = window.BFX || {});
  if (!window.THREE) return;
  const THREE = window.THREE;

  // ------------------------------------------------------------ ruído 3D contínuo nas bordas
  // R = "couve-flor" (Worley invertido, 3 oitavas) · G = ruído suave · B = Worley fino · A = suave fino
  function noise3D(N) {
    const rnd = B.util.rng(77123);
    const worley = (n) => {
      const pts = new Float32Array(n * n * n * 3);
      for (let i = 0; i < pts.length; i++) pts[i] = rnd();
      return (x, y, z) => {
        const px = x * n, py = y * n, pz = z * n;
        const ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz);
        let best = 9;
        for (let c = -1; c <= 1; c++) {
          const kz = (iz + c + n) % n;
          for (let b = -1; b <= 1; b++) {
            const ky = (iy + b + n) % n;
            for (let a = -1; a <= 1; a++) {
              const o = ((kz * n + ky) * n + ((ix + a + n) % n)) * 3;
              const dx = ix + a + pts[o] - px;
              const dy = iy + b + pts[o + 1] - py;
              const dz = iz + c + pts[o + 2] - pz;
              const d = dx * dx + dy * dy + dz * dz;
              if (d < best) best = d;
            }
          }
        }
        return 1 - Math.min(1, Math.sqrt(best));
      };
    };
    const value = (n) => {
      const lat = new Float32Array(n * n * n);
      for (let i = 0; i < lat.length; i++) lat[i] = rnd();
      return (x, y, z) => {
        const px = x * n, py = y * n, pz = z * n;
        const ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz);
        let u = px - ix, v = py - iy, w = pz - iz;
        u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v); w = w * w * (3 - 2 * w);
        const x0 = ix % n, x1 = (ix + 1) % n, y0 = iy % n, y1 = (iy + 1) % n, z0 = iz % n, z1 = (iz + 1) % n;
        const at = (a, b, c) => lat[(c * n + b) * n + a];
        const l = (a, b, t) => a + (b - a) * t;
        return l(l(l(at(x0, y0, z0), at(x1, y0, z0), u), l(at(x0, y1, z0), at(x1, y1, z0), u), v),
          l(l(at(x0, y0, z1), at(x1, y0, z1), u), l(at(x0, y1, z1), at(x1, y1, z1), u), v), w);
      };
    };
    const w1 = worley(5), w2 = worley(10), w3 = worley(20);
    const v1 = value(4), v2 = value(8), v3 = value(16), v4 = value(32);
    const data = new Uint8Array(N * N * N * 4);
    let o = 0;
    for (let k = 0; k < N; k++) {
      const z = (k + 0.5) / N;
      for (let j = 0; j < N; j++) {
        const y = (j + 0.5) / N;
        for (let i = 0; i < N; i++) {
          const x = (i + 0.5) / N;
          const b = w2(x, y, z), c = w3(x, y, z);
          const s2 = v3(x, y, z), s3 = v4(x, y, z);
          data[o++] = Math.min(255, (w1(x, y, z) * 0.62 + b * 0.27 + c * 0.11) * 255);
          data[o++] = (v1(x, y, z) * 0.5 + v2(x, y, z) * 0.27 + s2 * 0.15 + s3 * 0.08) * 255;
          data[o++] = Math.min(255, (b * 0.55 + c * 0.45) * 255);
          data[o++] = (s2 * 0.6 + s3 * 0.4) * 255;
        }
      }
    }
    const t = new THREE.Data3DTexture(data, N, N, N);
    t.format = THREE.RGBAFormat;
    t.type = THREE.UnsignedByteType;
    t.minFilter = t.magFilter = THREE.LinearFilter;
    t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
    t.unpackAlignment = 1;
    t.needsUpdate = true;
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
  const PANTANAL = [[-18, -57, 2.6, 1.8]];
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
    caatinga: [0.150, 0.122, 0.070], pampa: [0.085, 0.125, 0.036], pantanal: [0.050, 0.092, 0.040], temperate: [0.060, 0.092, 0.030],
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
    lerp3(c, C.pantanal, blob(PANTANAL, lat, lon, n));
    lerp3(c, C.desert, des);
    const mt = range(lat, lon);
    const rough = Math.max(0, n2 + 0.5);
    const h = mt * (0.45 + 1.1 * rough) + Math.max(0, n2) * 0.3 + Math.max(0, n + 0.05) * 1.5;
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

  // ------------------------------------------------------------ hora do dia
  const L = (r, g, b) => new THREE.Vector3(r, g, b);
  const TIMES = {
    dia: {
      nome: 'Dia', sun: L(-0.42, 0.78, 0.46), sunG: L(-0.35, 0.62, 0.7), key: L(2.7, 2.5, 2.2), amb: L(0.42, 0.55, 0.78),
      zen: L(0.075, 0.2, 0.5), hor: L(0.52, 0.66, 0.82), hor2: L(0.42, 0.58, 0.8), glow: L(0.9, 0.8, 0.6), night: 0, stars: 0, expo: 0.86,
    },
    tarde: {
      nome: 'Entardecer', sun: L(-0.8, 0.4, -0.42), sunG: L(-0.72, 0.4, 0.42), key: L(3.0, 1.85, 1.08), amb: L(0.27, 0.33, 0.5),
      zen: L(0.03, 0.055, 0.14), hor: L(0.85, 0.36, 0.13), hor2: L(0.17, 0.15, 0.24), glow: L(1.2, 0.52, 0.2), night: 0, stars: 0.35, expo: 1.0,
    },
    noite: {
      nome: 'Noite', sun: L(0.45, 0.62, -0.5), sunG: L(0.62, 0.3, -0.55), key: L(0.26, 0.36, 0.58), amb: L(0.085, 0.12, 0.2),
      zen: L(0.0025, 0.005, 0.013), hor: L(0.014, 0.026, 0.05), hor2: L(0.01, 0.018, 0.036), glow: L(0.06, 0.08, 0.12), night: 1, stars: 1, expo: 1.3,
    },
  };
  B.TIMES = TIMES;
  /** aplica a hora do dia aos uniforms da cena; space = vista do planeta */
  B.applyTime = function (u, id, space) {
    const T = TIMES[id] || TIMES.tarde;
    u.uKeyDir.value.copy(space ? T.sunG : T.sun).normalize();
    u.uKeyCol.value.copy(T.key);
    u.uAmbient.value.copy(T.amb);
    u.uSkyZen.value.copy(T.zen);
    u.uSkyHor.value.copy(T.hor);
    u.uSkyHor2.value.copy(T.hor2);
    u.uSkyGlow.value.copy(T.glow);
    u.uNight.value = T.night;
    u.uStarK.value = space ? 1 : T.stars;
    u.uSpace.value = space ? 1 : 0;
    return T;
  };
  B.envUniforms = function () {
    return {
      uSkyZen: { value: L(0, 0, 0) }, uSkyHor: { value: L(0, 0, 0) }, uSkyHor2: { value: L(0, 0, 0) }, uSkyGlow: { value: L(0, 0, 0) },
      uNight: { value: 0 }, uStarK: { value: 1 }, uSpace: { value: 0 },
      uNoise3: { value: B.noise3 || (B.noise3 = noise3D(B.lowEnd ? 48 : 64)) },
      uSmokeSh: { value: new THREE.Vector4(0, 0, 0, 0) },  // centro e raio da nuvem que faz sombra no chão
      uSmokeK: { value: 0 },
      uCloudA: { value: 1 },
    };
  };
  B.ENV_GLSL = /* glsl */ `
    uniform vec3 uSkyZen;
    uniform vec3 uSkyHor;
    uniform vec3 uSkyHor2;
    uniform vec3 uSkyGlow;
    uniform float uNight;
    uniform float uStarK;
    uniform float uSpace;
    uniform sampler3D uNoise3;
    uniform vec4 uSmokeSh;
    uniform float uSmokeK;
    uniform float uCloudA;

    vec3 skyColor(vec3 d) {
      float h = max(d.y, 0.0);
      vec2 a = d.xz + vec2(1e-4);
      vec2 b = uKeyDir.xz + vec2(1e-4);
      float toSun = 0.5 + 0.5 * dot(a, b) / (length(a) * length(b));
      vec3 hor = mix(uSkyHor2, uSkyHor, toSun * toSun * toSun);
      vec3 c = mix(hor, uSkyZen, 1.0 - exp(-h * 5.5));
      float s = max(dot(d, uKeyDir), 0.0);
      c += uSkyGlow * (pow(s, 6.0) * 0.10 + pow(s, 48.0) * 0.35);
      return c * (0.3 + 0.7 * uDim);
    }
    // sombra da nuvem da explosão (esfera macia) projetada na direção do sol
    float smokeShadow(vec3 p) {
      if (uSmokeK < 0.01) return 1.0;
      vec3 q = uSmokeSh.xyz - p;
      float t = max(dot(q, uKeyDir), 0.0);
      float d = length(q - uKeyDir * t) / max(uSmokeSh.w, 0.01);
      return 1.0 - uSmokeK * (1.0 - smoothstep(0.45, 1.15, d)) * step(0.001, t);
    }
  `;

  // ------------------------------------------------------------ cúpula do céu
  const SKY_VERT = /* glsl */ `
    varying vec3 vDir;
    void main() {
      vDir = position;
      vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
      gl_Position = p.xyww;
    }
  `;
  const SKY_FRAG = () => B.SCENE_GLSL + /* glsl */ `
    varying vec3 vDir;
    void main() {
      vec3 d = normalize(vDir);
      // via láctea: faixa de poeira e estrelas não resolvidas
      vec3 ax = normalize(vec3(0.35, 0.5, -0.79));
      float band = dot(d, ax);
      float n = texture(uNoise3, d * 1.1 + 0.2).g;
      float n2 = texture(uNoise3, d * 3.1 + 0.6).g;
      float w = exp(-band * band * 14.0);
      float dust = smoothstep(0.42, 0.72, n * 0.6 + n2 * 0.4 + (0.12 - abs(band)) * 0.6);
      vec3 mw = mix(vec3(0.011, 0.015, 0.026), vec3(0.035, 0.028, 0.024), exp(-band * band * 60.0)) * w * (0.35 + 1.5 * n * n2) * (1.0 - 0.8 * dust * exp(-band * band * 90.0));
      vec3 space = vec3(0.0012, 0.0018, 0.0035) + mw;
      vec3 col = mix(skyColor(d) + mw * uStarK * smoothstep(0.02, 0.4, d.y) * 0.8, space * (0.3 + 0.7 * uDim), uSpace);
      // disco do sol (ou da lua)
      float s = dot(d, uKeyDir);
      float disc = smoothstep(0.99955, 0.9998, s);
      col += uKeyCol * disc * mix(9.0, 5.0, uNight) + uKeyCol * pow(max(s, 0.0), 900.0) * 0.8;
      gl_FragColor = vec4(col, 1.0);
    }
  `;
  B.makeSky = function (sceneU) {
    const m = new THREE.Mesh(
      new THREE.SphereGeometry(1, 48, 32),
      new THREE.ShaderMaterial({ uniforms: Object.assign({}, sceneU), vertexShader: SKY_VERT, fragmentShader: SKY_FRAG(), side: THREE.BackSide, depthWrite: false, depthTest: false }),
    );
    m.frustumCulled = false;
    m.renderOrder = -100;
    return m;
  };
})();
