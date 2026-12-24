/* Efeitos FX-27 a FX-33: o raio que você guia e os astros que você arremessa.
   · raio guiado: sai de um satélite e segue o mouse (ou o dedo) enquanto houver energia
   · astros: Lua, Marte, Júpiter, Saturno, Sol e um cometa feitos de blocos; clique em outro
     lugar durante a cena para jogar mais um
   Tamanhos, tempos e estragos são de cinema: nada aqui calcula órbita, energia ou danos. */
(function () {
  'use strict';
  const B = (window.BFX = window.BFX || {});
  if (!window.THREE || !B.fxKit || !B.VoxelBurst) return;
  const THREE = window.THREE;
  const U = B.util;
  const P = B.parts;
  const { Take, V, C, blastVolume } = B.fxKit;
  const { clamp01, smooth, easeOutCubic, envelope, keys, noise1 } = U;
  const UP = V(0, 1, 0);
  const FLAT = new THREE.Quaternion().setFromAxisAngle(V(1, 0, 0), -Math.PI / 2);
  const WH = C('#ffffff');
  const frame0 = (T) => { const f = T.frame; f.flash = 0; f.shake = 0; f.dim = 1; f.smoke = null; f.lens = null; return f; };
  const ADD = { transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor };

  // =====================================================================
  // Peças
  // =====================================================================
  /** feixe com energia correndo por dentro: miolo branco, casca e três filetes em hélice */
  const RAY_VERT = /* glsl */ `
    uniform vec3 uStart;
    uniform vec3 uAxis;
    uniform float uLen;
    uniform float uW;
    varying vec2 vUv;
    varying float vS;
    void main() {
      float s = (position.y + 0.5);
      s = s * s;                               // mais segmentos perto do chão
      vS = s * uLen;
      vec3 p = uStart + uAxis * vS;
      vec3 side = cross(uAxis, normalize(cameraPosition - p));
      side /= max(length(side), 1e-4);
      p += side * position.x * 2.0 * uW * (1.0 + 0.010 * vS);
      vUv = vec2(position.x * 2.0, s);
      gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
    }
  `;
  const RAY_FRAG = /* glsl */ `
    uniform vec3 uCoreC;
    uniform vec3 uShell;
    uniform float uT;
    uniform float uK;
    uniform float uW;
    uniform highp sampler3D uNoise3;
    varying vec2 vUv;
    varying float vS;
    void main() {
      float x = vUv.x;
      float n = textureLod(uNoise3, vec3(x * 0.10, vS * 0.045 + uT * 1.7, uT * 0.21), 0.0).r;
      float n2 = textureLod(uNoise3, vec3(x * 0.23 + 0.5, vS * 0.13 + uT * 3.1, 0.4), 0.0).b;
      float w = 1.0 + (n2 - 0.5) * 0.55;
      float core = exp(-x * x * 95.0 / (w * w));
      float inner = exp(-x * x * 26.0 / w);
      float shell = exp(-x * x * 5.0) * (0.35 + 1.1 * n * n);
      float fil = 0.0;
      for (int i = 0; i < 3; i++) {
        float a = vS * (1.15 / max(uW, 0.2)) * 0.42 + uT * 15.0 + float(i) * 2.0944;
        float d = (x - sin(a) * 0.36) * 15.0;
        fil += exp(-d * d) * (0.55 + 0.45 * cos(a));
      }
      float edge = 1.0 - smoothstep(0.72, 1.0, abs(x));
      float up = (1.0 - smoothstep(0.35, 1.0, vUv.y)) * smoothstep(-0.02, 0.02, vS);
      vec3 c = uCoreC * (core * 5.0 + inner * 0.8) + uShell * (inner * 1.6 + shell * 0.55 + fil * 1.5 * (0.6 + n));
      gl_FragColor = vec4(c * uK * up * edge, 0.0);
    }
  `;
  class EnergyRay {
    constructor(order = 9) {
      this.u = {
        uStart: { value: V() }, uAxis: { value: V(0, 1, 0) }, uLen: { value: 60 }, uW: { value: 1 }, uK: { value: 0 }, uT: { value: 0 },
        uCoreC: { value: V(1, 1, 1) }, uShell: { value: V() }, uNoise3: B.sceneU.uNoise3,
      };
      this.material = new THREE.ShaderMaterial({ uniforms: this.u, vertexShader: RAY_VERT, fragmentShader: RAY_FRAG, side: THREE.DoubleSide, ...ADD });
      this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 1, 40), this.material);
      this.mesh.frustumCulled = false;
      this.mesh.renderOrder = order;
      this.mesh.visible = false;
    }
    set(start, axis, len, w, k, t, shell) {
      this.mesh.visible = k > 0.002;
      if (!this.mesh.visible) return;
      const u = this.u;
      u.uStart.value.copy(start); u.uAxis.value.copy(axis); u.uLen.value = len; u.uW.value = w; u.uK.value = k; u.uT.value = t;
      u.uShell.value.copy(shell);
    }
    hide() { this.mesh.visible = false; }
    dispose() { this.mesh.removeFromParent(); this.mesh.geometry.dispose(); this.material.dispose(); }
  }

  /** faíscas soltas na hora (o caminho não é conhecido antes): anel de partículas reescrito aos poucos */
  function liveSparks(T, ctx, n, o) {
    const p = T.particles(Object.assign({
      count: n, texture: ctx.tex.spark, streak: true, stretch: 0.07, order: 6,
      stops: [0.15, 0.4, 0.75], alpha: [0.01, 0.7, 1, 0],
      spawn(i, q) { q.delay = 1e6; q.life = 1; q.s0 = q.s1 = 0.03; },
    }, o));
    const g = p.mesh.geometry, N = p.count, A = g.getAttribute('aPos'), W = g.getAttribute('aVel'), M = g.getAttribute('aTime'), S = g.getAttribute('aSize');
    for (const a of [A, W, M, S]) a.setUsage(THREE.DynamicDrawUsage);
    let next = 0;
    return (t, cnt, fill) => {
      const q = {};
      for (let k = 0; k < cnt; k++) {
        const i = next;
        next = (next + 1) % N;
        q.delay = t; q.life = 1; q.drag = 0.9; q.ay = -9; q.s = 0.03;
        fill(q);
        A.setXYZ(i, q.x, q.y, q.z); W.setXYZ(i, q.vx, q.vy, q.vz); M.setXYZW(i, q.delay, q.life, q.drag, q.ay); S.setXYZW(i, q.s, q.s, 0, 0);
      }
      if (cnt) for (const a of [A, W, M, S]) a.needsUpdate = true;
    };
  }

  // =====================================================================
  // FX-27 · Raio guiado
  // =====================================================================
  const RAY_TIME = 22;      // segundos de energia (a força total gasta mais depressa)
  function buildRay(ctx) {
    const T = new Take(ctx);
    const { origin: O, r, tex, reduced, stage, camera } = ctx;
    const globe = ctx.level > 0;
    const gy = ctx.groundAt || (() => O.y);
    const by = ctx.baseAt || null;
    const SAT = V(O.x + 20, O.y + 66, O.z - 26);
    const play = ctx.rec || null;     // "Repetir" refaz o mesmo caminho
    const rec = play || [];
    const CY = C('#79e8ff'), VI = C('#b78bff'), OR = C('#ff9a40');
    const vol = T.add(new B.Volume({ origin: O, rng: r, core: C('#f2fbff'), mid: C('#ff8a34'), albedo: V(0.15, 0.135, 0.13), dust: V(0.34, 0.27, 0.2), fluid: true }));
    vol.stay = 3.6;
    const ray = T.add(new EnergyRay());
    const aim = T.add(new P.Beam({ order: 9 }));
    const spot = T.add(new P.Glow({ tex: tex.glow, order: 12 }));
    const star = T.add(new P.Glow({ tex: tex.glow, order: 12 }));
    const ring = T.add(new P.Ring({ camera, billboard: false, order: 8 }));
    const flare = reduced ? null : T.add(new P.LensFlare({ camera, glowTex: tex.glow, hexTex: tex.hex }));
    const arcs = T.add(new P.Lightning({ bolts: 7, levels: 4, width: reduced ? 0.025 : 0.04, order: 10 }));
    const arcList = Array.from({ length: 7 }, () => ({ a: V(), b: V(), gain: 0, jag: 0.34, taper: 0.55 }));
    let arcT = -1;
    const sparks = liveSparks(T, ctx, 1400, {
      ground: [O.y - (globe ? 30 : 4), 0.06],
      colors: [C('#ffffff', 8), C('#bff4ff', 5), C('#ffb050', 3), C('#c03a0a', 1.1), C('#300800', 0.15)],
    });
    const st = { x: O.x, z: O.z, vx: 0, vz: 0, tx: O.x, tz: O.z, p: 0, press: false, e: 1, off: 0, last: null, hx: O.x, hz: O.z, ht: -9, n: 0, sea: 0, em: 0, dir: V(1, 0, 0) };
    const live = [];
    const c = V(), ax = V(), d = V(), shell = V(), lc = V();
    const lim = globe ? ctx.level * 0.46 : 1e9;
    let hum = null;
    const steer = {
      replay: !!play,
      get active() { return !st.off; },
      get energy() { return st.e; },
      get power() { return st.press; },
      pos: c,
      aim(x, z) {
        if (play) return;
        const l = Math.hypot(x, z);
        if (l > lim) { x *= lim / l; z *= lim / l; }
        st.tx = x; st.tz = z;
      },
      press(on) { if (!play) st.press = !!on; },
      stop() { if (!st.off && st.last !== null) st.off = Math.max(0.01, st.last); },
    };
    const at = (t) => {          // caminho gravado
      let i = st.ri || 0;
      while (i < rec.length - 2 && rec[i + 1][0] < t) i++;
      st.ri = i;
      const a = rec[i], b = rec[Math.min(i + 1, rec.length - 1)], k = b[0] > a[0] ? clamp01((t - a[0]) / (b[0] - a[0])) : 0;
      st.x = a[1] + (b[1] - a[1]) * k; st.z = a[2] + (b[2] - a[2]) * k; st.press = a[3] > 0;
      if (t > rec[rec.length - 1][0] && !st.off) st.off = t;
    };
    return {
      get duration() { return (st.off || RAY_TIME + 2) + 5.5; },
      live, rec, steer, wet: false,
      sound(tDet) {
        const s = ctx.audio, b = ctx.bus;
        s.tone(b, tDet - 2.4, { f0: 90, f1: 1500, glide: 2.4, dur: 2.5, gain: 0.06, attack: 1.6, tau: 0.1, wet: 0.7 });
        s.boom(b, tDet, { power: 1.1, bright: 1.3, length: 1.1, crackle: 1.2, rng: r });
        hum = s.bus();
        const L = RAY_TIME + 2;
        s.noise(hum, tDet, { dur: L, env: [[0, 0.3], [0.3, 0.2], [L - 0.2, 0.2], [L, 0.0001]], filter: { type: 'bandpass', f0: 2400, f1: 1700, glide: L, q: 0.8 }, wet: 0.4 });
        s.noise(hum, tDet, { buf: 'brown', dur: L, env: [[0, 0.5], [0.4, 0.42], [L - 0.2, 0.42], [L, 0.0001]], filter: { type: 'lowpass', f0: 260 }, wet: 0.3 });
        s.tone(hum, tDet, { type: 'sawtooth', f0: 62, f1: 54, glide: L, dur: L, gain: 0.26, attack: 0.02, hold: L - 0.4, tau: 0.2, trem: { rate: 27, depth: 0.25 }, filter: { type: 'lowpass', f0: 460 }, wet: 0.3 });
      },
      update(t) {
        T.tick(t);
        const f = frame0(T);
        const dt = st.last === null ? 0 : Math.min(0.06, Math.max(0, t - st.last));
        st.last = t;
        const firing = t >= 0 && !st.off;
        if (play) { if (t >= 0 && rec.length) at(t); }
        else {
          // persegue o alvo com peso: acelera, faz curva e não teleporta
          const w = 8.5, vmax = 24;
          const n = Math.max(1, Math.ceil(dt / 0.012)), h = dt / n;
          for (let i = 0; i < n; i++) {
            st.vx += ((st.tx - st.x) * w * w - 2 * w * st.vx) * h; st.vz += ((st.tz - st.z) * w * w - 2 * w * st.vz) * h;
            const v = Math.hypot(st.vx, st.vz);
            if (v > vmax) { st.vx *= vmax / v; st.vz *= vmax / v; }
            st.x += st.vx * h; st.z += st.vz * h;
          }
          if (firing) {
            st.e = Math.max(0, st.e - (dt / RAY_TIME) * (1 + 0.8 * st.p));
            if (!st.e) st.off = t;
            const l = rec[rec.length - 1];
            if (!l || t - l[0] > 0.033) rec.push([+t.toFixed(3), +st.x.toFixed(3), +st.z.toFixed(3), st.press ? 1 : 0]);
          }
        }
        st.p += ((st.press && firing ? 1 : 0) - st.p) * (1 - Math.exp(-dt * 7));
        if (st.off && hum) { ctx.audio.killBus(hum, 0.35); hum = null; }
        const p = st.p;
        // num buraco fundo, a luz fica na boca dele em vez de sumir lá embaixo
        const deep = gy(st.x, st.z);
        const g = by ? Math.max(deep, by(st.x, st.z) - 1.1) : deep;
        c.set(st.x, g, st.z);
        const sea = ctx.isSea && ctx.isSea(st.x, st.z) ? 1 : 0;
        st.sea += (sea - st.sea) * (1 - Math.exp(-dt * 5));
        const pre = t < 0 ? clamp01((t + 2.4) / 2.4) : 0;
        const on = t >= 0 ? smooth(t / 0.08) * (st.off ? 1 - smooth((t - st.off) / 0.35) : 1) : 0;
        const fl = 1 + 0.10 * noise1(t * 40) + 0.05 * noise1(t * 97);
        shell.copy(CY).lerp(VI, p * 0.85);
        ax.copy(SAT).sub(c).normalize();
        aim.set(c, ax, 90, 0.05 + 0.02 * pre, 0.03, pre * 1.1, CY);
        ray.set(d.copy(c).addScaledVector(ax, -0.5 - (g - deep)), ax, 95 + g - deep, (1.15 + 0.75 * p) * fl, on * (1.5 + 0.9 * p), t, shell);
        ring.set(d.set(c.x, g + 0.35, c.z), t < 0 ? 5 - 4.2 * pre : (1.5 + 0.8 * p) * (1 + 0.12 * Math.sin(t * 30)), 0.05, (pre + on) * 1.6, shell, FLAT);
        d.copy(c).addScaledVector(ax, 0.6);
        spot.set(d, (4.0 + 2.4 * p) * fl, (4.0 + 2.4 * p) * fl, (4 + 3 * p) * on, WH);
        star.set(d, 15 + 7 * p, 0.5, (1.0 + 0.8 * p) * on, shell);
        if (flare) flare.set(d, (0.5 + 0.25 * p) * on);
        // arcos elétricos que correm pelo chão em volta
        if (on > 0.02 && Math.abs(t - arcT) > 0.055) {
          arcT = t;
          for (const b of arcList) {
            const a = r() * 6.28, q = (2.0 + 3.2 * r()) * (1 + 0.5 * p);
            b.a.copy(d); b.b.set(c.x + Math.cos(a) * q, 0, c.z + Math.sin(a) * q);
            b.b.y = Math.max(gy(b.b.x, b.b.z), g - 1) + 0.12;
            b.gain = r() < 0.72 ? 0.5 + 0.7 * r() : 0;
          }
          arcs.regen(arcList, r);
        }
        arcs.set(on * (1.5 + p), shell, WH);
        // marcas no chão: uma a cada passo do caminho, ou parado cavando
        if (firing) {
          const mv = Math.hypot(st.x - st.hx, st.z - st.hz);
          if ((mv > 0.42 + 0.25 * p && t - st.ht > 0.05) || t - st.ht > 0.24) {
            st.hx = st.x; st.hz = st.z; st.ht = t; st.n++;
            live.push({ t, dx: st.x - O.x, dz: st.z - O.z, k: 0.5 + 0.45 * p, R: 0.95 + 0.8 * p, D: 1.15 + 0.9 * p, dur: 0.22, lift: 0.8 + 0.35 * p, noSplash: st.n % 3 !== 0 });
          }
          st.em += dt * (reduced ? 60 : 210) * (1 + p) * ctx.q;
          const cnt = Math.floor(st.em);
          st.em -= cnt;
          sparks(t, cnt, (q) => {
            r.hemi(d, 0.15, 1.5);
            const sp = r.range(4, 13) * (1 + 0.45 * p);
            q.x = c.x; q.y = g + 0.15; q.z = c.z;
            q.vx = d.x * sp + st.vx * 0.2; q.vy = d.y * sp; q.vz = d.z * sp + st.vz * 0.2;
            q.life = r.range(0.5, 1.5); q.s = r.range(0.022, 0.048);
          });
        }
        const ag = t - st.off;
        const af = st.off ? envelope(ag, 0.05, 1.7) : 0;
        stage.light(0, d.set(c.x, g + 2.2, c.z).addScaledVector(ax, 1), shell, (20 + 12 * p) * on * fl, 8 + 2 * p);
        stage.light(1, d.set(c.x, g + 0.7, c.z), OR, (16 + 9 * p) * on + 7 * af, 5 + p);
        stage.setHeat(c.x, c.z, 1.6 + 0.7 * p, 3.4 * on + 2 * af, OR);
        const wt = clamp01(t / 2.4);
        if (t >= 0) stage.wave(0, O.x, O.z, 15 * easeOutCubic(wt), 2 * Math.pow(1 - wt, 1.5), 0.3 + 0.7 * wt, CY);
        // poeira (ou vapor, no mar) que nasce no ponto e fica para trás, levada pela corrente
        if (firing && t > 0.03) {
          const k = smooth(t / 0.7);
          vol.show();
          vol.origin.copy(c);
          vol.cap.set(1.0 + 0.6 * k + 0.4 * p, 0.4 + 0.4 * k, (0.65 + 0.6 * k) * (1 + 0.45 * p), 0.9);
          vol.stem.set(0.8, 0.6, vol.cap.x, 1);
          vol.skirt.set((1.1 + 1.0 * k) * (1 + 0.4 * p), 0.6 + 0.3 * p, 1, 1);
          vol.move.set(1.6 * t, t * 2.4, 0.8);
          vol.shape.set(0.5, 0.75, 3, 0.2);
          vol.dens = 4.4 * B.tune.smoke;
          vol.heat.set(0.95 + 0.5 * p, 1.1, 0.35);
          vol.guide = 0.55; vol.fade = 0.62; vol.buoy = 1.5; vol.roll = 3 + 2 * p;
          vol.albedo.set(0.15, 0.135, 0.13).lerp(d.set(0.62, 0.68, 0.72), st.sea);
          vol.dust.set(0.34, 0.27, 0.2).lerp(d.set(0.7, 0.76, 0.8), st.sea);
          vol.fireP.set(0, 0.8, 0);
          vol.fireC.copy(shell).multiplyScalar(1.7 * on);
          if (ctx.smoke) ctx.smoke.blow({ p: d.set(c.x, g + 0.4, c.z).clone(), r: 2.0 + p, out: 26 + 20 * p, up: 7 });
        } else vol.hide();
        f.dim = 1 - 0.30 * Math.max(pre, on);
        f.flash = (reduced ? 0.15 : 0.6) * envelope(t, 0.02, 0.18);
        f.flashColor.copy(CY);
        f.flashPos.set(c.x, g + 1, c.z);
        f.shake = reduced ? 0 : 0.9 * envelope(t, 0.02, 0.5) + (0.22 + 0.25 * p) * on;
        return f;
      },
      dispose() { if (hum) ctx.audio.killBus(hum, 0.1); T.dispose(); },
    };
  }

  // =====================================================================
  // Astros de blocos
  // =====================================================================
  const hash = (x, y, z) => { const h = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453; return h - Math.floor(h); };
  /** ruído suave 3D na CPU (só para pintar os blocos uma vez) */
  function vn(x, y, z) {
    const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
    const s = (t) => t * t * (3 - 2 * t), u = s(x - i), v = s(y - j), w = s(z - k);
    let a = 0;
    for (let c = 0; c < 8; c++) {
      const p = c & 1, q = (c >> 1) & 1, o = c >> 2;
      a += hash(i + p, j + q, k + o) * (p ? u : 1 - u) * (q ? v : 1 - v) * (o ? w : 1 - w);
    }
    return a;
  }
  const fbm = (x, y, z) => vn(x, y, z) * 0.55 + vn(x * 2.1 + 7, y * 2.1, z * 2.1) * 0.29 + vn(x * 4.3, y * 4.3 + 3, z * 4.3) * 0.16;
  const mix3 = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
  const L3 = (hex, k = 1) => { const c = new THREE.Color(hex); return [c.r * k, c.g * k, c.b * k]; };
  const bands = (list, y) => { const f = clamp01(y * 0.5 + 0.5) * (list.length - 1), i = Math.min(list.length - 2, Math.floor(f)); return mix3(list[i], list[i + 1], smooth(f - i)); };
  const spots = (seed, n) => { const g = U.rng(seed); return Array.from({ length: n }, () => { const z = g() * 2 - 1, a = g() * 6.2832, q = Math.sqrt(1 - z * z); return [q * Math.cos(a), z, q * Math.sin(a), 0.10 + 0.24 * Math.pow(g(), 2)]; }); };

  const MOON_CR = spots(91, 34);
  const JUP = ['#b98a63', '#d9c3a2', '#a5673f', '#efe2c8', '#c98d5c', '#f1e6d2', '#8f5233', '#e6d2ae', '#b5764a', '#dcc6a4', '#9c7a5e'].map((h) => L3(h));
  const SAT = ['#a88b5c', '#cdb27c', '#e6d3a0', '#d8bf88', '#f0e2b8', '#dcc48e', '#c6a86e', '#e2cc98', '#b39662'].map((h) => L3(h));
  /** R raio, n blocos no raio, cor(d) da casca, in cores de dentro (manto, núcleo) */
  const BODIES = {
    lua: {
      R: 4.2, n: 15, spin: 0.5, tilt: 0.1, inner: [L3('#5a544e'), L3('#ff7a2a', 2.2)], dust: V(0.42, 0.40, 0.38), albedo: V(0.13, 0.125, 0.125), mid: '#ff8a34', core: '#ffe9c0',
      color(x, y, z) {
        const m = smooth((fbm(x * 1.7 + 4, y * 1.7, z * 1.7) - 0.47) / 0.10);
        let c = mix3(L3('#b9b6b0'), L3('#5f6064'), m);
        for (const q of MOON_CR) {
          const a = Math.acos(Math.min(1, Math.max(-1, x * q[0] + y * q[1] + z * q[2]))) / q[3];
          if (a < 0.8) c = mix3(c, L3('#6d6a66'), 0.65); else if (a < 1.25) c = mix3(c, L3('#e9e6df'), 0.7);
        }
        return c;
      },
    },
    marte: {
      R: 5.0, n: 16, spin: 0.7, tilt: 0.44, inner: [L3('#5a2716'), L3('#ff5a1c', 2.6)], dust: V(0.46, 0.22, 0.12), albedo: V(0.16, 0.085, 0.06), mid: '#ff6a22', core: '#ffdca0',
      color(x, y, z) {
        let c = mix3(L3('#c4602f'), L3('#6b3220'), smooth((fbm(x * 2, y * 2.4 + 9, z * 2) - 0.46) / 0.12));
        c = mix3(c, L3('#e2a06a'), 0.5 * smooth((fbm(x * 3 + 5, y * 3, z * 3) - 0.54) / 0.1));
        if (Math.abs(y + 0.12 + 0.05 * Math.sin(x * 7)) < 0.045 && x > -0.2) c = L3('#3a1810');
        if (y > 0.88 + 0.05 * (vn(x * 6, 0, z * 6) - 0.5) || y < -0.93) c = L3('#eef2f4');
        return c;
      },
    },
    jupiter: {
      R: 9.5, n: 23, spin: 0.9, tilt: 0.05, inner: [L3('#d79a62', 1.3), L3('#ffb45a', 3)], dust: V(0.50, 0.38, 0.27), albedo: V(0.24, 0.17, 0.12), mid: '#ff9a3a', core: '#fff0c8',
      color(x, y, z) {
        const a = Math.atan2(z, x), w = (fbm(Math.cos(a) * 2.4, y * 7, Math.sin(a) * 2.4) - 0.5) * 0.16;
        let c = bands(JUP, y + w);
        const e = Math.hypot((Math.atan2(Math.sin(a - 1.2), Math.cos(a - 1.2))) / 0.40, (y + 0.36) / 0.17);
        if (e < 1) c = mix3(L3('#a8351c'), L3('#d9774a'), e * e); else if (e < 1.35) c = mix3(L3('#f3e6d0'), c, (e - 1) / 0.35);
        return c;
      },
    },
    saturno: {
      R: 6.4, n: 18, spin: 0.8, tilt: 0.42, ring: [1.42, 2.35], inner: [L3('#c79a5a', 1.2), L3('#ffb45a', 2.6)], dust: V(0.52, 0.44, 0.30), albedo: V(0.22, 0.18, 0.12), mid: '#ffa040', core: '#fff0c8',
      color(x, y, z) { const a = Math.atan2(z, x); return bands(SAT, y + (fbm(Math.cos(a) * 1.8, y * 5, Math.sin(a) * 1.8) - 0.5) * 0.07); },
      ringColor(q, g) {
        if (q > 1.98 && q < 2.08) return null;            // vão entre os anéis
        const s = 0.5 + 0.5 * Math.sin(q * 23) * Math.sin(q * 61 + 1);
        if (g() > (q < 1.62 ? 0.5 : 0.94)) return null;
        return mix3(L3('#8d7a5c'), L3('#efe0bd'), s);
      },
    },
    sol: {
      R: 7.6, n: 20, spin: 0.4, tilt: 0.1, glow: 1, inner: [L3('#ff7a1a', 5), L3('#fff2c0', 9)], dust: V(0.22, 0.13, 0.08), albedo: V(0.09, 0.06, 0.05), mid: '#ff8a1c', core: '#fff4c8',
      color(x, y, z) {
        const g = fbm(x * 3.4, y * 3.4, z * 3.4), h = fbm(x * 9, y * 9, z * 9);
        let c = mix3(L3('#ff5a08', 2.6), L3('#ffd060', 6.2), smooth((g * 0.6 + h * 0.4 - 0.34) / 0.30));
        if (fbm(x * 2 + 11, y * 3, z * 2) > 0.665) c = L3('#7a1c04', 1.3);
        return c;
      },
    },
    cometa: {
      R: 2.4, n: 10, spin: 1.6, tilt: 0.3, rough: 0.42, tail: 1, cold: 1, inner: [L3('#9fdcf0', 1.1), L3('#d8f6ff', 2.4)], dust: V(0.60, 0.70, 0.76), albedo: V(0.42, 0.50, 0.55), mid: '#6fd8ff', core: '#f2fdff',
      color(x, y, z) { return mix3(L3('#dff4fb'), L3('#5d7f8e'), smooth((fbm(x * 3, y * 3, z * 3) - 0.44) / 0.16)); },
    },
  };

  const BODY_VERT = /* glsl */ `
    invariant gl_Position;
    attribute vec3 aP;
    attribute vec4 aC;       // cor, camada (0 casca, 1 dentro)
    attribute vec4 aR;       // sorteio
    uniform vec3 uCtr;       // centro agora
    uniform mat3 uRot;
    uniform float uSize;
    uniform float uT;        // tempo desde o toque (negativo: no ar)
    uniform vec3 uHit;       // ponto do toque
    uniform vec3 uDir;       // de onde veio
    uniform float uRad;
    uniform vec2 uFloor;     // altura do chão, raio do globo (0 = plano)
    uniform float uEntry;    // calor da entrada
    varying vec3 vWorld;
    varying vec3 vNormal;
    varying vec3 vCol;
    vec3 turn(vec3 v, vec3 k, float a) { float c = cos(a); return v * c + cross(k, v) * sin(a) + k * dot(k, v) * (1.0 - c); }
    void main() {
      vec3 off = uRot * aP;
      vec3 p = uCtr + off;
      vec3 lp = position;
      vec3 n = normal;
      float s = uSize * (0.985 + 0.03 * aR.x);
      vec3 col = aC.rgb;
      // racha de baixo para cima: cada bloco se solta quando a pancada chega nele
      float td = 0.02 + length(p - uHit) / (2.0 * uRad) * 0.42 + aR.y * 0.07;
      float tt = uT - td;
      if (tt > 0.0) {
        vec3 q = (p - uHit) / uRad;
        vec3 d = normalize(vec3(q.x, 0.25 + 0.75 * max(q.y, 0.0), q.z) + (aR.xyz - 0.5) * 0.9);
        float sp = (2.6 + 5.4 * aR.w) * sqrt(uRad) * mix(1.0, 0.55, aC.a);
        vec3 v = d * sp + vec3(0.0, 1.8 * sqrt(uRad) * aR.z, 0.0) - uDir * sp * 0.25;
        float k = 0.35;
        p += v * (1.0 - exp(-k * tt)) / k - vec3(0.0, 0.5 * 8.0 * tt * tt, 0.0);
        float fl = uFloor.x;
        if (uFloor.y > 0.0) fl = sqrt(max(uFloor.y * uFloor.y - dot(p.xz, p.xz), 1.0)) + 0.2;
        float hit = step(p.y, fl + s * 0.5);
        p.y = max(p.y, fl + s * 0.42);
        vec3 ax = normalize(aR.xyz - 0.5 + 1e-3);
        float w = mix(3.0 + 9.0 * aR.w, 0.0, hit) * tt + aR.x * 6.28 * hit;
        lp = turn(lp, ax, w); n = turn(n, ax, w);
        float life = 2.6 + 2.6 * aR.y;
        s *= 1.0 - smoothstep(life - 0.9, life, tt);
        float heat = exp(-tt * (0.9 + 0.8 * aR.x)) * (0.35 + 0.65 * aC.a) * step(0.35, aR.z + aC.a);
        col = mix(col, vec3(6.5, 2.1, 0.45), heat * uEntry);
      } else {
        lp = uRot * lp; n = uRot * n;
        // a frente incandesce ao entrar no ar; depois do toque a base também
        float fr = max(dot(normalize(off + 1e-4), -uDir), 0.0);
        float h = fr * fr * uEntry * smoothstep(0.62, 1.12, fr + 0.2 * aR.x) + (uT > 0.0 ? uEntry * exp(-4.0 * length(p - uHit) / uRad) : 0.0);
        col = mix(col, vec3(7.0, 2.6, 0.7), clamp(h, 0.0, 0.92));
        if (aC.a > 0.5) s *= 0.98;
      }
      vec4 w4 = vec4(p + lp * s, 1.0);
      vWorld = w4.xyz; vNormal = n; vCol = col;
      gl_Position = projectionMatrix * viewMatrix * w4;
    }
  `;
  const bodyFrag = () => B.SCENE_GLSL + /* glsl */ `
    varying vec3 vWorld;
    varying vec3 vNormal;
    varying vec3 vCol;
    uniform vec3 uCtr;
    uniform float uT;
    void main() {
      vec3 n = normalize(vNormal);
      vec3 V = normalize(cameraPosition - vWorld);
      vec3 diff; vec3 spec;
      sceneLights(vWorld, n, V, 40.0, diff, spec);
      float up = 0.5 + 0.5 * n.y;
      float g = N3(vWorld * 1.3).a;
      // no ar a bola inteira faz sombra nela mesma: lado de lá do sol fica escuro
      vec3 o = normalize(vWorld - uCtr);
      float self = uT < 0.0 ? smoothstep(-0.12, 0.22, dot(o, uKeyDir)) : 1.0;
      diff /= 1.0 + 0.07 * max(diff.r, max(diff.g, diff.b));
      vec3 L = (uAmbient * (0.30 + 0.70 * up) + uKeyCol * max(dot(n, uKeyDir), 0.0) * self) * uDim + diff * 0.22;
      vec3 c = min(vCol, vec3(1.0)) * (0.72 + 0.5 * g) * L + spec * 0.015;
      c += max(vCol - vec3(1.0), vec3(0.0)) * (0.55 + 0.6 * g) * (0.75 + 0.25 * up);
      gl_FragColor = vec4(c, 1.0);
    }
  `;

  const geoCache = {};
  function bodyGeo(id) {
    if (geoCache[id]) return geoCache[id];
    const D = BODIES[id], n = B.lowEnd ? Math.round(D.n * 0.72) : D.n, s = D.R / n, g = U.rng(7 + D.n * 131);
    const ps = [], cs = [], rs = [];
    const add = (x, y, z, c, inner) => { ps.push(x * s, y * s, z * s); cs.push(c[0], c[1], c[2], inner); rs.push(g(), g(), g(), g()); };
    const lim = (x, y, z) => {
      if (!D.rough) return n;
      const l = Math.hypot(x, y, z) || 1;
      return n * (1 - D.rough * (1 - fbm((x / l) * 1.6 + 3, (y / l) * 1.6, (z / l) * 1.6) * 1.35));
    };
    const full = (x, y, z) => Math.hypot(x, y, z) <= lim(x, y, z);
    for (let y = -n; y <= n; y++) for (let z = -n; z <= n; z++) for (let x = -n; x <= n; x++) {
      if (!full(x, y, z)) continue;
      const l = Math.hypot(x, y, z) || 1;
      const shell = !(full(x + 1, y, z) && full(x - 1, y, z) && full(x, y + 1, z) && full(x, y - 1, z) && full(x, y, z + 1) && full(x, y, z - 1));
      if (shell) add(x, y, z, D.color(x / l, y / l, z / l), 0);
      else if (g() < (l > n * 0.55 ? 0.12 : 0.36)) { const c = l > n * 0.55 ? D.inner[0] : D.inner[1]; add(x, y, z, c, 1); }
    }
    if (D.ring) {
      const m = Math.ceil(n * D.ring[1]);
      for (let z = -m; z <= m; z++) for (let x = -m; x <= m; x++) {
        const q = Math.hypot(x, z) / n;
        if (q < D.ring[0] || q > D.ring[1]) continue;
        const c = D.ringColor(q, g);
        if (c) add(x, 0, z, c, 0);
      }
    }
    const box = new THREE.BoxGeometry(1, 1, 1), geo = new THREE.InstancedBufferGeometry();
    geo.index = box.index;
    geo.setAttribute('position', box.getAttribute('position'));
    geo.setAttribute('normal', box.getAttribute('normal'));
    geo.setAttribute('aP', new THREE.InstancedBufferAttribute(new Float32Array(ps), 3));
    geo.setAttribute('aC', new THREE.InstancedBufferAttribute(new Float32Array(cs), 4));
    geo.setAttribute('aR', new THREE.InstancedBufferAttribute(new Float32Array(rs), 4));
    geo.instanceCount = ps.length / 3;
    return (geoCache[id] = { geo, size: s, count: geo.instanceCount });
  }

  /** um astro: voa até o ponto, afunda, racha e espalha os blocos */
  class Body {
    constructor(id, ctx) {
      const G = bodyGeo(id), D = (this.D = BODIES[id]);
      this.u = {
        uCtr: { value: V(0, -999, 0) }, uRot: { value: new THREE.Matrix3() }, uSize: { value: G.size }, uT: { value: -1 }, uHit: { value: V() }, uDir: { value: V(0, 1, 0) },
        uRad: { value: D.R }, uFloor: { value: new THREE.Vector2(0, ctx.level || 0) }, uEntry: { value: 0 },
      };
      this.material = new THREE.ShaderMaterial({ uniforms: Object.assign({}, B.sceneU, this.u), vertexShader: BODY_VERT, fragmentShader: bodyFrag() });
      this.mesh = new THREE.Mesh(G.geo, this.material);
      this.mesh.frustumCulled = false;
      this.mesh.visible = false;
      this.pm = new THREE.ShaderMaterial({ uniforms: this.u, vertexShader: BODY_VERT, fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }', colorWrite: false });
      this.pre = new THREE.Mesh(G.geo, this.pm);
      this.pre.frustumCulled = false;
      this.mesh.add(this.pre);
      this.q = new THREE.Quaternion();
      this.q2 = new THREE.Quaternion();
      this.m4 = new THREE.Matrix4();
    }
    /** t: segundos do toque; c: centro; dir: de onde veio; heat: brasa da entrada */
    set(t, c, hit, dir, floor, heat, ang) {
      const u = this.u;
      this.mesh.visible = t < 5.4;
      u.uCtr.value.copy(c); u.uHit.value.copy(hit); u.uDir.value.copy(dir); u.uT.value = t; u.uFloor.value.x = floor; u.uEntry.value = heat;
      this.q.setFromAxisAngle(V(0, 0, 1), this.D.tilt).multiply(this.q2.setFromAxisAngle(UP, ang));
      u.uRot.value.setFromMatrix4(this.m4.makeRotationFromQuaternion(this.q));
    }
    hide() { this.mesh.visible = false; }
    dispose() { this.mesh.removeFromParent(); this.material.dispose(); this.pm.dispose(); }
  }

  const FLY = 2.7;           // segundos de voo de cada astro
  const SPEED = 27;          // unidades por segundo na descida
  const MAX_THROW = 5;       // o primeiro e mais quatro
  function buildBody(id) {
    return function (ctx) {
      const T = new Take(ctx);
      const { origin: O, tex, reduced, stage, camera } = ctx;
      const gy = ctx.groundAt || (() => O.y);
      const SKYB = C('#9fe6ff');
      const live = [];
      const list = [];
      const rec = [];
      const flare = reduced ? null : T.add(new P.LensFlare({ camera, glowTex: tex.glow, hexTex: tex.hex }));
      const d = V(), lp = V(), lcol = V();
      let clock = -9, nextT = 0;

      function add(ti, x, z, kind, az0) {
        const D = BODIES[kind] || BODIES[id], R = D.R, K = clamp01((R - 2) / 7.5), FIRE = C(D.mid), CORE = C(D.core);
        const r = U.rng(((ctx.seed || 1) + list.length * 7717) >>> 0);
        const g = gy(x, z);
        const hit = V(x, g, z);
        // vem do fundo da cena, de lado, para dar tempo de ver chegar
        const side = (r() < 0.5 ? -1 : 1) * r.range(0.35, 0.95), el = r.range(0.55, 0.78);
        const az = az0 ?? Math.atan2(camera.position.x - x, camera.position.z - z) + Math.PI + side;
        const dir = V(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
        const b = {
          ti, x, z, g, hit, dir, D, R, K, FIRE, CORE, r, ang: r() * 6.28,
          body: T.add(new Body(BODIES[kind] ? kind : id, ctx)), halo: T.add(new P.Glow({ tex: tex.glow, order: 11 })), flash: T.add(new P.Glow({ tex: tex.glow, order: 12 })),
          shock: T.add(new P.Dome({ tex: tex.noise, hemisphere: false, colorA: D.cold ? C('#d8f6ff', 2.2) : C('#ffd9a0', 2.4), colorB: D.cold ? C('#48b8ff', 0.8) : C('#ff6a1c', 1.0), noise: 0.6, core: 0.05, power: 2.4 })),
          dome: T.add(new P.Dome({ tex: tex.noise, hemisphere: !ctx.level, colorA: C('#ffffff', 1.0), colorB: C('#cfe0ff', 0.35), noise: 0.5, core: 0.03, power: 3 })),
          vol: blastVolume(ctx, T, { at: hit, S: 0.75 + R * 0.30, mush: R > 3, lift: R > 3 ? 0.85 : 0.9, life: 12, heat: D.cold ? 0.45 : D.glow ? 1.25 : 0.66, core: CORE, mid: FIRE, albedo: D.albedo.clone(), dust: D.dust.clone(), skirt: 1.15, stemW: 1.1 }),
          ctr: V(), q: 0,
        };
        b.body.pre.layers.set(2);
        // rastro da queda
        if (!ctx.warm) b.trail = T.particles({
          count: D.tail ? 1300 : 700, texture: tex.puff, atlas: true, order: 4,
          colors: D.cold ? [C('#f2fdff', 4), C('#9fe6ff', 2.2), C('#5fb8e8', 1.1), C('#8fb8c8', 0.7), C('#a8c4cf', 0.5)] : [C('#fff4e0', 5), C('#ffb35a', 2.8), C('#e0501a', 1.2), C('#4a3a32', 0.8), C('#3a3532', 0.6)],
          stops: [0.08, 0.24, 0.48], alpha: [0.03, D.tail ? 0.16 : 0.26, 0.5, 0], occ: [0.2, 0.5, D.cold ? 0.4 : 0.8], sizeEase: 1.8, turb: [0.4, 1.3], ground: [g - 3, 0.3], t0: ti - FLY,
          spawn(i, p) {
            const u = Math.pow(r(), D.tail ? 0.8 : 1.2), h = SPEED * 2 * u, a = r() * 6.28, e = Math.sqrt(r()) * R * 0.75;
            p.x = x + dir.x * h + Math.cos(a) * e; p.y = g + R + dir.y * h + Math.sin(a) * e * 0.7; p.z = z + dir.z * h + Math.sin(a) * e;
            p.vx = dir.x * 4 + r.range(-0.6, 0.6); p.vy = dir.y * 4 + r.range(-0.4, 0.6); p.vz = dir.z * 4 + r.range(-0.6, 0.6);
            p.drag = 1; p.delay = FLY - u * 2; p.life = r.range(0.8, 1.9);
            p.s0 = r.range(0.35, 0.65) * R * 0.5; p.s1 = r.range(0.7, 1.3) * R * 0.6; p.rot = r() * 6.28; p.spin = r.range(-0.6, 0.6);
          },
        });
        b.sparks = T.particles({
          count: 420, texture: tex.spark, streak: true, stretch: 0.07, order: 6, t0: ti,
          colors: D.cold ? [C('#ffffff', 6), C('#bff0ff', 4), C('#6ac8ff', 2.2), C('#2a78b0', 0.9), C('#0a2030', 0.15)] : [C('#fffaf0', 7), C('#ffd08a', 4.4), C('#ff7020', 2.4), C('#b02a08', 0.9), C('#300800', 0.15)],
          stops: [0.15, 0.4, 0.75], alpha: [0.01, 0.7, 1, 0], ground: [g - 3, 0.06],
          spawn(i, p) {
            r.hemi(d, 0.2, 1.5);
            const sp = r.range(6, 15) * (0.8 + 0.6 * K);
            p.x = x + d.x * R * 0.5; p.y = g + 0.3; p.z = z + d.z * R * 0.5;
            p.vx = d.x * sp; p.vy = d.y * sp; p.vz = d.z * sp;
            p.drag = 0.7; p.ay = -9; p.delay = r() * 0.2; p.life = r.range(1, 2.6); p.s0 = p.s1 = r.range(0.025, 0.055);
          },
        });
        list.push(b);
        rec.push([+ti.toFixed(3), +x.toFixed(3), +z.toFixed(3), kind, +az.toFixed(3)]);
        // cratera principal e os pedaços que caem em volta
        const CR = R * 1.32 + 0.4;
        live.push({ t: ti, dx: x - O.x, dz: z - O.z, k: Math.min(3.4, 0.7 + R * 0.28), R: CR, D: 1.1 + R * 0.55, dur: 0.55, lift: 1.05, cold: !!D.cold });
        const m = Math.round(4 + R);
        for (let i = 0; i < m; i++) {
          const a = r() * 6.28, q = CR * r.range(1.25, 2.5), s = r.range(0.35, 1) * (0.5 + 0.5 * K);
          live.push({ t: ti + 0.45 + (q / CR) * 0.35 + r() * 0.7, dx: x - O.x + Math.cos(a) * q, dz: z - O.z + Math.sin(a) * q, k: 0.35 + 0.6 * s, R: 0.8 + 1.5 * s, D: 0.6 + 1.1 * s, dur: 0.3, cold: !!D.cold });
        }
        return b;
      }

      function boom(at, { D, K, r }) {
        const s = ctx.audio, b = ctx.bus;
        s.meteorIncoming(b, at - 1.7, at);
        s.noise(b, at - 2.4, { buf: 'brown', dur: 2.5, env: [[0, 0.0001], [2.2, 0.5 + 0.3 * K], [2.45, 0.0001]], filter: { type: 'lowpass', f0: 70, f1: 210, glide: 2.4 }, wet: 0.4 });
        s.boom(b, at, { power: 1.15 + 0.6 * K, bright: D.cold ? 1.4 : 0.8, length: 1.3 + 0.7 * K, crackle: 1, rng: r });
        s.boom(b, at + 0.42, { power: 0.7 + 0.4 * K, bright: 0.5, length: 1.5, crackle: 0.4, rng: r });
        s.rattle(b, at + 0.5, 2.6, 34, r);
        s.noise(b, at + 0.2, { buf: 'brown', dur: 8, gain: 0.45, attack: 0.8, hold: 1.8, tau: 2, filter: { type: 'lowpass', f0: 120 }, wet: 0.6 });
      }

      if (ctx.rec) for (const q of ctx.rec) add(...q);
      else add(0, O.x, O.z, id);
      const replay = !!ctx.rec;

      return {
        get duration() { let m = 0; for (const b of list) m = Math.max(m, b.ti); return m + 11.5; },
        live, rec, replay,
        /** joga mais um em (x, z); kind = qual astro (o mesmo, se não disser) */
        throwAt(x, z, kind) {
          if (replay || list.length >= MAX_THROW || clock < 0) return false;
          const ti = Math.max(clock + FLY * 0.72, nextT + 0.25);
          nextT = ti;
          const b = add(ti, x, z, BODIES[kind] ? kind : id);
          if (ctx.audio.ready && ctx.bus) boom(ctx.audio.now() + ti - clock, b);
          return true;
        },
        sound(tDet) { for (const b of list) boom(tDet + b.ti, b); },
        update(t) {
          clock = t;
          T.tick(t);
          const f = frame0(T);
          let slot = 0, best = 0;
          for (const b of list) {
            const tt = t - b.ti, { D, R, K, FIRE, CORE } = b;
            if (tt < -FLY || tt > 12) { b.body.hide(); b.halo.hide(); b.flash.hide(); b.shock.hide(); b.dome.hide(); b.vol.v.hide(); continue; }
            const near = smooth((tt + 1.5) / 1.5);
            // desce em linha reta; ao tocar, freia afundando até um terço do raio
            const sink = tt < 0 ? 0 : (1 - Math.exp(-tt / 0.13)) * R * 0.75;
            const h = tt < 0 ? -tt * SPEED : 0;
            b.ctr.set(b.x + b.dir.x * h, b.g + R * 0.98 + b.dir.y * h - sink, b.z + b.dir.z * h);
            const heat = D.cold ? 0.12 * near : D.glow ? 0.6 : 0.9 * smooth((tt + 0.8) / 0.8);
            b.body.set(tt, b.ctr, b.hit, b.dir, b.g, tt < 0 ? heat : Math.max(heat, D.cold ? 0.12 : 0.9), b.ang + t * D.spin);
            // capa de ar em brasa em volta da frente
            b.shock.set(d.copy(b.ctr).addScaledVector(b.dir, -R * 0.10), R * (1.10 + 0.05 * noise1(t * 20)), tt < 0 ? (D.glow ? 0.5 : D.cold ? 0 : 0.26 * Math.pow(smooth((tt + 0.7) / 0.7), 2)) * smooth((tt + FLY) / 0.4) : 0.8 * (1 - smooth(tt / 0.22)), t);
            const gl = D.glow ? 0.85 : 0.13 * near;
            b.halo.set(b.ctr, R * (D.glow ? 6.2 : 4.4), R * (D.glow ? 6.2 : 4.4), tt < 0 ? gl * smooth((tt + FLY) / 0.5) : gl * (1 - smooth(tt / 0.5)), D.cold ? SKYB : FIRE);
            // sombra no chão enquanto vem (o Sol não faz sombra)
            if (stage.body && slot < 3 && !D.glow && tt < 0.30) stage.body(slot, b.ctr, R * (tt < 0 ? 1 : 1 - smooth(tt / 0.30)));
            // explosão
            const I = tt < 0 ? 0 : keys([[0, 0], [0.05, 30 + 26 * K], [0.6, 24 + 14 * K], [2.2, 11 + 7 * K], [5, 3.5], [9, 0]], tt) * (D.cold ? 0.6 : 1);
            lcol.copy(CORE).lerp(FIRE, smooth(tt / 1.6));
            const head = b.vol.update(tt - 0.06, lcol, I);
            const L = Math.max(I, tt < 0 ? (D.glow ? 26 : 7 * near) : 0);
            if (slot < 2 || L > 6) {
              lp.copy(tt < 0.25 ? b.ctr : head);
              if (tt < 0 && !D.glow) lp.addScaledVector(b.dir, -R * 1.5);
              lp.y = Math.max(lp.y, b.g + 1.2);
              if (slot < 3) stage.light(slot, lp, tt < 0 ? FIRE : lcol, L, (D.glow && tt < 0 ? 9 : 5) + R * 0.9);
            }
            if (tt >= 0) {
              const wt = clamp01(tt / (2.6 + K));
              if (slot < 3) stage.wave(slot, b.x, b.z, (13 + 16 * K) * easeOutCubic(wt), 3 * Math.pow(1 - wt, 1.4), 0.4 + 1.2 * wt, D.cold ? SKYB : FIRE);
              const dt = clamp01(tt / 0.9);
              b.dome.set(b.hit, (R * 1.2 + (9 + 12 * K) * easeOutCubic(dt)), 0.6 * Math.pow(1 - dt, 1.6), t);
              b.flash.set(d.set(b.x, b.g + R * 0.6, b.z), R * 9, R * 9, (reduced ? 0.8 : 2.1) * envelope(tt, 0.03, 0.24), CORE);
              const e = envelope(tt, 0.02, 0.30);
              if (e > best) { best = e; f.flashPos.set(b.x, b.g + 1, b.z); f.flashColor.copy(CORE); }
              f.flash = Math.max(f.flash, (reduced ? 0.2 : 0.7) * e);
              f.shake = Math.max(f.shake, reduced ? 0 : (1.6 + 1.5 * K) * envelope(tt, 0.02, 1.2 + 0.6 * K));
              if (tt < 7) stage.setHeat(b.x, b.z, R * 1.2, D.cold ? 0 : 3.6 * envelope(tt, 0.05, 2.4), FIRE);
              if (flare) flare.set(d.set(b.x, b.g + 1.5, b.z), 0.8 * envelope(tt, 0.03, 0.7));
            } else {
              b.dome.hide(); b.flash.hide();
              f.shake = Math.max(f.shake, reduced ? 0 : 0.30 * Math.pow(near, 3) * (0.4 + K));
              if (D.glow) f.dim = Math.min(f.dim, 1 - 0.25 * smooth((tt + FLY) / 1));
            }
            slot++;
          }
          return f;
        },
        dispose() { T.dispose(); },
      };
    };
  }

  B.EFFECTS.push(
    { id: 'raio', code: 'FX-27', name: 'Raio guiado', desc: 'Você atira e controla: o raio segue o mouse (ou o dedo) e corta por onde passa.', swatch: ['#ffffff', '#79e8ff', '#7a4bff'], build: buildRay, aimY: 1.5, frameK: 1.75, control: true },
    { id: 'lua', code: 'FX-28', name: 'Arremessar a Lua', desc: 'A Lua inteira cai no ponto e se despedaça em blocos. Clique para jogar outra.', swatch: ['#f4f2ec', '#a9a7a2', '#4a4a4e'], build: buildBody('lua'), aimY: 3.4, frameK: 2.2, sky: true },
    { id: 'marte', code: 'FX-29', name: 'Arremessar Marte', desc: 'O planeta vermelho mergulha no chão e levanta uma nuvem de pó ferrugem.', swatch: ['#f0b48a', '#c4602f', '#4a1c10'], build: buildBody('marte'), aimY: 4, frameK: 2.4, sky: true },
    { id: 'jupiter', code: 'FX-30', name: 'Arremessar Júpiter', desc: 'O gigante gasoso, com a mancha vermelha e tudo. O maior estrago da lista.', swatch: ['#f3e6d0', '#c98d5c', '#8f3a1e'], build: buildBody('jupiter'), aimY: 6, frameK: 3.5, sky: true },
    { id: 'saturno', code: 'FX-31', name: 'Arremessar Saturno', desc: 'Cai com os anéis, que se partem e voam para todos os lados.', swatch: ['#fff3cf', '#dcc48e', '#7a6238'], build: buildBody('saturno'), aimY: 5, frameK: 3.0, sky: true },
    { id: 'sol', code: 'FX-32', name: 'Arremessar o Sol', desc: 'Uma estrela em miniatura que ilumina tudo na descida e explode em plasma.', swatch: ['#fffbe0', '#ffb01c', '#d63a04'], build: buildBody('sol'), aimY: 5.4, frameK: 3.1, sky: true },
    { id: 'cometa', code: 'FX-33', name: 'Arremessar um cometa', desc: 'Bola de gelo com cauda azul; estoura em névoa e cristais.', swatch: ['#ffffff', '#8fe0ff', '#1c5a80'], build: buildBody('cometa'), aimY: 2.2, frameK: 1.75, sky: true },
  );
  B.spaceKit = { BODIES, bodyGeo, MAX_THROW };
})();
