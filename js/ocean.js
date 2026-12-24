/* Oceano por FFT: um espectro de vento vira ondas reais (altura e deslocamento horizontal)
   por transformada de Fourier na placa de vídeo, em duas escalas. Depois saem as inclinações,
   a "variância" (que alarga o reflexo ao longe) e a espuma onde a crista dobra sobre si mesma. */
(function () {
  'use strict';
  const B = (window.BFX = window.BFX || {});
  if (!window.THREE) return;
  const THREE = window.THREE;
  const TAU = Math.PI * 2;

  const EVOLVE = /* glsl */ `
    precision highp float;
    uniform highp sampler2D uH0;
    uniform float uN;
    uniform float uL;
    uniform float uT;
    uniform float uChop;
    varying vec2 vUv;
    vec2 cmul(vec2 a, vec2 b) { return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
    void main() {
      vec2 px = floor(vUv * uN);
      vec2 n = mix(px, px - uN, step(uN * 0.5, px));
      vec2 k = n * 6.2831853 / uL;
      float kl = max(length(k), 1e-4);
      vec4 h0 = texture2D(uH0, vUv);
      float w = sqrt(1.35 * kl * (1.0 + kl * kl * 0.0009));
      // frequência arredondada: a animação repete sem emenda a cada 200 s
      w = floor(w * 200.0 / 6.2831853 + 0.5) * 6.2831853 / 200.0;
      float c = cos(w * uT), s = sin(w * uT);
      vec2 h = cmul(h0.xy, vec2(c, s)) + cmul(vec2(h0.z, -h0.w), vec2(c, -s));
      vec2 ih = vec2(-h.y, h.x);
      vec2 dx = -ih * (k.x / kl) * uChop;
      vec2 dz = -ih * (k.y / kl) * uChop;
      // dois campos reais por número complexo: (Dx + i h) e (Dz)
      gl_FragColor = vec4(dx + ih, dz);
    }
  `;
  const FFT = /* glsl */ `
    precision highp float;
    uniform highp sampler2D uIn;
    uniform float uN;
    uniform float uSub;
    uniform float uHor;
    varying vec2 vUv;
    vec2 cmul(vec2 a, vec2 b) { return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
    void main() {
      vec2 p = floor(gl_FragCoord.xy);
      float index = uHor > 0.5 ? p.x : p.y;
      float hs = uSub * 0.5;
      float ev = floor(index / uSub) * hs + mod(index, hs);
      float od = ev + uN * 0.5;
      ivec2 a = uHor > 0.5 ? ivec2(int(ev), int(p.y)) : ivec2(int(p.x), int(ev));
      ivec2 b = uHor > 0.5 ? ivec2(int(od), int(p.y)) : ivec2(int(p.x), int(od));
      vec4 e = texelFetch(uIn, a, 0);
      vec4 o = texelFetch(uIn, b, 0);
      float ang = 6.2831853 * index / uSub;
      vec2 tw = vec2(cos(ang), sin(ang));
      gl_FragColor = vec4(e.xy + cmul(tw, o.xy), e.zw + cmul(tw, o.zw));
    }
  `;
  const COPY = /* glsl */ `
    uniform highp sampler2D uIn;
    void main() { vec4 v = texelFetch(uIn, ivec2(gl_FragCoord.xy), 0); gl_FragColor = vec4(v.x, v.y, v.z, 1.0); }
  `;
  // inclinações + espuma com memória (a espuma aparece na dobra e some devagar)
  const SLOPE = /* glsl */ `
    uniform sampler2D uD;
    uniform sampler2D uPrev;
    uniform float uN;
    uniform float uL;
    uniform float uDt;
    uniform float uFoamT;
    varying vec2 vUv;
    void main() {
      ivec2 c = ivec2(gl_FragCoord.xy);
      int n = int(uN);
      #define AT(i, j) texelFetch(uD, (c + ivec2(i, j) + n) % n, 0).xyz
      vec3 l = AT(-1, 0), r = AT(1, 0), d = AT(0, -1), u = AT(0, 1);
      float s = uN / uL * 0.5;
      vec3 dx = (r - l) * s;
      vec3 dz = (u - d) * s;
      float jxx = 1.0 + dx.x, jzz = 1.0 + dz.z, jxz = dx.z, jzx = dz.x;
      float J = jxx * jzz - jxz * jzx;
      vec2 sl = vec2(dx.y / max(jxx, 0.3), dz.y / max(jzz, 0.3));
      float f = texture2D(uPrev, vUv).z;
      f = max(f * exp(-uDt * 0.42) - uDt * 0.012, clamp((uFoamT - J) * 2.2, 0.0, 1.0));
      gl_FragColor = vec4(sl, f, dot(sl, sl));
    }
  `;

  class Ocean {
    constructor(renderer, opts = {}) {
      this.r = renderer;
      const N = (this.N = opts.n || 256);
      const gl = renderer.getContext();
      const full = !!gl.getExtension('EXT_color_buffer_float');
      gl.getExtension('OES_texture_float_linear');
      const type = full ? THREE.FloatType : THREE.HalfFloatType;
      const mk = (t, f, mip) => new THREE.WebGLRenderTarget(N, N, {
        type: t, depthBuffer: false, magFilter: f ? THREE.LinearFilter : THREE.NearestFilter,
        minFilter: mip ? THREE.LinearMipmapLinearFilter : f ? THREE.LinearFilter : THREE.NearestFilter,
        generateMipmaps: !!mip, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping,
        anisotropy: mip ? Math.min(8, renderer.capabilities.getMaxAnisotropy()) : 1,
      });
      this.ping = mk(type);
      this.pong = mk(type);
      this.casc = (opts.sizes || [31, 6.7]).map((L, i) => ({
        L, i, h0: null, disp: mk(THREE.HalfFloatType, true), sl: [mk(THREE.HalfFloatType, true, true), mk(THREE.HalfFloatType, true, true)], k: 0,
      }));
      this.mE = B.pass(EVOLVE, { uH0: { value: null }, uN: { value: N }, uL: { value: 1 }, uT: { value: 0 }, uChop: { value: 1 } });
      this.mF = B.pass(FFT, { uIn: { value: null }, uN: { value: N }, uSub: { value: 2 }, uHor: { value: 1 } });
      this.mC = B.pass(COPY, { uIn: { value: null } });
      this.mS = B.pass(SLOPE, { uD: { value: null }, uPrev: { value: null }, uN: { value: N }, uL: { value: 1 }, uDt: { value: 0 }, uFoamT: { value: 0.6 } });
      this.u = {
        uD0: { value: this.casc[0].disp.texture }, uD1: { value: this.casc[1].disp.texture },
        uS0: { value: this.casc[0].sl[0].texture }, uS1: { value: this.casc[1].sl[0].texture },
        uOL: { value: new THREE.Vector2(1 / this.casc[0].L, 1 / this.casc[1].L) },
        uSea: { value: 1 },
      };
      this.t = 0;
      this.setSea(opts.sea ?? 0.45);
    }

    /** estado do mar 0 (espelho) – 1 (tempestade): vento, altura e quanto a crista dobra */
    setSea(s) {
      if (s === this.sea) return;
      this.sea = s;
      const N = this.N;
      const rnd = B.util.rng(9127);
      const gauss = () => { const u = Math.max(rnd(), 1e-9); return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * rnd()); };
      const wind = [Math.cos(0.7), Math.sin(0.7)];
      const Lw = 1.4 + 5.6 * s;               // comprimento dominante
      const rms = 0.010 + 0.105 * Math.pow(s, 1.35);
      const kc = TAU / (this.casc[1].L * 0.42); // corte entre as duas escalas
      let total = 0;
      for (const c of this.casc) {
        const d = new Float32Array(N * N * 4);
        const amp = (kx, ky) => {
          const k2 = kx * kx + ky * ky;
          if (k2 < 1e-9) return 0;
          const k = Math.sqrt(k2);
          if (c.i === 0 ? k > kc : k <= kc) return 0;
          const cw = (kx * wind[0] + ky * wind[1]) / k;
          let p = Math.exp(-1 / (k2 * Lw * Lw * 0.09)) / (k2 * k2) * (0.18 + 0.82 * cw * cw);
          if (cw < 0) p *= 0.12;
          p *= Math.exp(-k2 * 0.00022) * (1 + 0.9 * Math.min(1, k / 9));
          return Math.sqrt(p * 0.5) / c.L;    // densidade -> amplitude no passo desta grade
        };
        c.raw = d;
        for (let j = 0; j < N; j++) {
          const ky = (TAU * (j < N / 2 ? j : j - N)) / c.L;
          for (let i = 0; i < N; i++) {
            const kx = (TAU * (i < N / 2 ? i : i - N)) / c.L;
            const a = amp(kx, ky);
            const o = (j * N + i) * 4;
            d[o] = gauss() * a;
            d[o + 1] = gauss() * a;
            total += 2 * (d[o] * d[o] + d[o + 1] * d[o + 1]);
          }
        }
      }
      const k = rms / Math.sqrt(Math.max(total, 1e-12));
      for (const c of this.casc) {
        const d = c.raw;
        for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const o = (j * N + i) * 4; d[o] *= k; d[o + 1] *= k; }
        for (let j = 0; j < N; j++) {         // guarda também h0(-k)
          for (let i = 0; i < N; i++) {
            const o = (j * N + i) * 4;
            const m = (((N - j) % N) * N + ((N - i) % N)) * 4;
            d[o + 2] = d[m];
            d[o + 3] = d[m + 1];
          }
        }
        if (!c.h0) {
          c.h0 = new THREE.DataTexture(d, N, N, THREE.RGBAFormat, THREE.FloatType);
          c.h0.magFilter = c.h0.minFilter = THREE.NearestFilter;
        } else c.h0.image.data = d;
        c.h0.needsUpdate = true;
        c.raw = null;
      }
      this.chop = 0.75 + 0.55 * s;
      this.foamT = 0.40 + 0.36 * s;
      this.u.uSea.value = s;
    }

    update(dt) {
      this.t = (this.t + dt) % 200;
      const R = this.r;
      const N = this.N;
      for (const c of this.casc) {
        const E = this.mE.uniforms;
        E.uH0.value = c.h0; E.uL.value = c.L; E.uT.value = this.t; E.uChop.value = this.chop;
        let a = this.ping, b = this.pong;
        B.blit(R, this.mE, a);
        const F = this.mF.uniforms;
        for (let h = 1; h >= 0; h--) {
          F.uHor.value = h;
          for (let s = 2; s <= N; s *= 2) {
            F.uSub.value = s;
            F.uIn.value = a.texture;
            B.blit(R, this.mF, b);
            const x = a; a = b; b = x;
          }
        }
        this.mC.uniforms.uIn.value = a.texture;
        B.blit(R, this.mC, c.disp);
        const S = this.mS.uniforms;
        S.uD.value = c.disp.texture; S.uPrev.value = c.sl[c.k].texture; S.uL.value = c.L; S.uDt.value = Math.min(dt, 0.1); S.uFoamT.value = this.foamT - 0.05 * c.i;
        c.k ^= 1;
        B.blit(R, this.mS, c.sl[c.k]);
      }
      this.u.uS0.value = this.casc[0].sl[this.casc[0].k].texture;
      this.u.uS1.value = this.casc[1].sl[this.casc[1].k].texture;
    }
  }
  B.Ocean = Ocean;

  /** malha polar em torno da câmera: muito fina perto, larga no horizonte */
  B.oceanGrid = function (rings, segs, r0, r1) {
    const pos = new Float32Array((rings * segs + 1) * 3);
    const q = Math.pow(r1 / r0, 1 / (rings - 1));
    for (let i = 0; i < rings; i++) {
      const r = r0 * Math.pow(q, i);
      for (let j = 0; j < segs; j++) {
        const a = ((j + (i & 1) * 0.5) / segs) * TAU;
        const o = (i * segs + j + 1) * 3;
        pos[o] = Math.cos(a) * r;
        pos[o + 2] = Math.sin(a) * r;
      }
    }
    const idx = new Uint32Array((segs + (rings - 1) * segs * 2) * 3);
    let n = 0;
    for (let j = 0; j < segs; j++) { idx[n++] = 0; idx[n++] = 1 + ((j + 1) % segs); idx[n++] = 1 + j; }
    for (let i = 0; i < rings - 1; i++) {
      for (let j = 0; j < segs; j++) {
        const j1 = (j + 1) % segs;
        const a = 1 + i * segs + j, b = 1 + i * segs + j1, c = 1 + (i + 1) * segs + j, d = 1 + (i + 1) * segs + j1;
        if (i & 1) { idx[n++] = a; idx[n++] = d; idx[n++] = c; idx[n++] = a; idx[n++] = b; idx[n++] = d; } else { idx[n++] = a; idx[n++] = b; idx[n++] = c; idx[n++] = b; idx[n++] = d; idx[n++] = c; }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    return g;
  };

  // deslocamento (vértice) e inclinação/espuma/variância (pixel)
  /** malha do mar com miolo uniforme (passo dx até core) que vai abrindo até o horizonte; sem emendas */
  B.oceanPatch = function (dx, core, grow, far) {
    const half = [0];
    let st = dx;
    while (half[half.length - 1] < far) { const x = half[half.length - 1]; if (x >= core) st *= grow; half.push(x + st); }
    const ax = [...half.slice(1).reverse().map((v) => -v), ...half];
    const n = ax.length;
    const pos = new Float32Array(n * n * 3);
    for (let j = 0, o = 0; j < n; j++) for (let i = 0; i < n; i++, o += 3) { pos[o] = ax[i]; pos[o + 2] = ax[j]; }
    const idx = new Uint32Array((n - 1) * (n - 1) * 6);
    // de dentro para fora, para o que está perto cobrir o que está longe
    const mid = (n - 1) >> 1;
    let o = 0;
    for (let r = 0; r < mid; r++) {
      const lo = mid - 1 - r, hi = mid + r;
      for (let j = lo; j <= hi; j++) {
        for (let i = lo; i <= hi; i += j === lo || j === hi || i === hi ? 1 : Math.max(1, hi - lo)) {
          const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
          idx[o++] = a; idx[o++] = c; idx[o++] = b; idx[o++] = b; idx[o++] = c; idx[o++] = d;
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setIndex(new THREE.BufferAttribute(idx.subarray(0, o), 1));
    return g;
  };
  B.OCEAN_V = /* glsl */ `
    uniform sampler2D uD0;
    uniform sampler2D uD1;
    uniform vec2 uOL;
    vec3 seaDisp(vec2 p, float dist) {
      float a = exp(-dist * 0.012), b = exp(-dist * 0.045);
      return textureLod(uD0, p * uOL.x, 0.0).xyz * a + textureLod(uD1, p * uOL.y, 0.0).xyz * b;
    }
  `;
  B.OCEAN_F = /* glsl */ `
    uniform sampler2D uS0;
    uniform sampler2D uS1;
    uniform vec2 uOL;
    uniform float uSea;
    // xy = inclinação, z = espuma, w = variância que a mipmap escondeu (vira aspereza)
    vec4 seaSlope(vec2 p) {
      vec4 a = texture2D(uS0, p * uOL.x);
      vec4 b = texture2D(uS1, p * uOL.y);
      vec4 b2 = texture2D(uS1, mat2(0.8, 0.6, -0.6, 0.8) * p * uOL.y * 3.7);
      vec2 s = a.xy + b.xy * 1.15 + b2.xy * 0.8;
      float v = max(a.w - dot(a.xy, a.xy), 0.0) + max(b.w - dot(b.xy, b.xy), 0.0) + 0.6 * max(b2.w - dot(b2.xy, b2.xy), 0.0);
      return vec4(s, clamp(a.z + b.z * 0.5, 0.0, 1.0), v);
    }
    float ggx(vec3 n, vec3 h, vec3 v, vec3 l, float a) {
      float nh = max(dot(n, h), 0.0), nv = max(dot(n, v), 1e-3), nl = max(dot(n, l), 0.0);
      float a2 = a * a;
      float d = nh * nh * (a2 - 1.0) + 1.0;
      float k = a * 0.5;
      return a2 / (3.14159 * d * d) * nl / (4.0 * mix(nv, 1.0, k) * mix(nl, 1.0, k) + 1e-3);
    }
  `;
})();
