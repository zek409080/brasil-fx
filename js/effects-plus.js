/* Efeitos FX-21 a FX-26: raio orbital, chuva de meteoros, explosão submarina, tornado de fogo,
   tempestade de raios e nova de gelo. Ficção visual: sem física, escala ou danos reais. */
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
  const frame0 = (T) => { const f = T.frame; f.flash = 0; f.shake = 0; f.dim = 1; f.smoke = null; f.lens = null; return f; };
  const spark = (T, ctx, o) => T.particles(Object.assign({
    texture: ctx.tex.spark, streak: true, stretch: 0.07, order: 6,
    colors: [C('#fff4dc', 6), C('#ffc060', 4), C('#ff7020', 2.2), C('#b02a08', 0.9), C('#300800', 0.15)],
    stops: [0.15, 0.4, 0.75], alpha: [0.01, 0.7, 1, 0],
  }, o));

  // =====================================================================
  // FX-21 · Raio orbital: uma coluna de luz desce do espaço e corta o chão em linha
  // =====================================================================
  function buildOrbital(ctx) {
    const T = new Take(ctx);
    const { origin: O, r, tex, reduced, stage, camera } = ctx;
    const a = r() * Math.PI * 2;
    const dir = V(Math.cos(a), 0, Math.sin(a));
    const T1 = 5.2;
    const at = (t, out) => out.copy(O).addScaledVector(dir, -5.5 + 11 * clamp01(t / T1)).addScaledVector(V(-dir.z, 0, dir.x), Math.sin(t * 1.7) * 0.9);
    const vol = T.add(new B.Volume({ origin: O, rng: r, core: C('#e8fbff'), mid: C('#ff7a2a'), albedo: V(0.16, 0.15, 0.15), dust: V(0.3, 0.24, 0.18) }));
    const beams = [0, 1, 2].map(() => T.add(new P.Beam({ order: 9 })));
    const spot = T.add(new P.Glow({ tex: tex.glow, order: 12 }));
    const ring = T.add(new P.Ring({ camera, billboard: false, order: 8 }));
    const flat = new THREE.Quaternion().setFromAxisAngle(V(1, 0, 0), -Math.PI / 2);
    const flare = reduced ? null : T.add(new P.LensFlare({ camera, glowTex: tex.glow, hexTex: tex.hex }));
    const p = V(), d = V();
    spark(T, ctx, {
      count: 900, ground: [O.y - 0.02, 0.06],
      colors: [C('#ffffff', 8), C('#bff4ff', 5), C('#ffb050', 3), C('#c03a0a', 1.1), C('#300800', 0.15)],
      spawn(i, q) {
        const t0 = r() * T1;
        at(t0, p);
        r.hemi(d, 0.15, 1.5);
        const sp = r.range(4, 13);
        q.x = p.x; q.y = O.y + 0.15; q.z = p.z;
        q.vx = d.x * sp; q.vy = d.y * sp; q.vz = d.z * sp;
        q.drag = 0.9; q.ay = -9; q.delay = t0; q.life = r.range(0.6, 1.7);
        q.s0 = q.s1 = r.range(0.022, 0.045);
      },
    });
    const hits = [];
    for (let t = 0.05; t < T1; t += 0.11) {
      at(t, p);
      hits.push({ t, dx: p.x - O.x, dz: p.z - O.z, k: 0.5, R: 0.95, D: 1.25, dur: 0.25, lift: 0.8, noSplash: t % 0.33 > 0.12 });
    }
    const CY = C('#9ff0ff'), WH = C('#ffffff'), OR = C('#ff9a40');
    const c = V(), prev = [];
    return {
      duration: 10, hits,
      sound(tDet) {
        const s = ctx.audio, b = ctx.bus;
        s.tone(b, tDet - 2.4, { f0: 90, f1: 1500, glide: 2.4, dur: 2.5, gain: 0.06, attack: 1.6, tau: 0.1, wet: 0.7 });
        s.boom(b, tDet, { power: 1.1, bright: 1.3, length: 1.1, crackle: 1.5, rng: r });
        s.noise(b, tDet, { dur: T1 + 0.4, env: [[0, 0.3], [0.2, 0.22], [T1, 0.2], [T1 + 0.4, 0.0001]], filter: { type: 'bandpass', f0: 2600, f1: 1500, glide: T1, q: 0.8 }, wet: 0.4 });
        s.tone(b, tDet, { type: 'sawtooth', f0: 62, f1: 48, glide: T1, dur: T1 + 0.3, gain: 0.28, attack: 0.02, hold: T1 - 0.4, tau: 0.2, filter: { type: 'lowpass', f0: 420 }, wet: 0.3 });
      },
      update(t) {
        T.tick(t);
        const f = frame0(T);
        const pre = t < 0 ? clamp01((t + 2.4) / 2.4) : 0;
        const on = t >= 0 ? smooth(t / 0.08) * (1 - smooth((t - T1) / 0.35)) : 0;
        at(Math.max(t, 0), c);
        const top = 70;
        const fl = 1 + 0.12 * noise1(t * 40);
        beams[0].set(c, UP, top, 0.05 + 0.02 * pre, 0.02, pre * 0.9, CY);
        beams[1].set(c, UP, top, 0.34 * fl, 0.45, 9 * on, WH);
        beams[2].set(c, UP, top, 1.35 * fl, 1.8, 0.95 * on, CY);
        ring.set(V(c.x, O.y + 0.35, c.z), t < 0 ? 5 - 4.2 * pre : 1.4 + 0.2 * Math.sin(t * 30), 0.05, (pre + on) * 1.6, CY, flat);
        spot.set(V(c.x, O.y + 0.6, c.z), 3.6 * fl, 3.6 * fl, 4 * on, WH);
        if (flare) flare.set(V(c.x, O.y + 1, c.z), 0.55 * on);
        stage.light(0, V(c.x, O.y + 2.4, c.z), CY, 20 * on * fl, 8);
        stage.light(1, V(c.x, O.y + 0.7, c.z), OR, 16 * on + 7 * envelope(t - T1, 0.1, 1.6), 5);
        stage.setHeat(c.x, c.z, 1.6, 3.4 * on + 2 * envelope(t - T1, 0.05, 2), OR);
        const wt = clamp01(t / 2.4);
        if (t >= 0) stage.wave(0, O.x, O.z, 15 * easeOutCubic(wt), 2 * Math.pow(1 - wt, 1.5), 0.3 + 0.7 * wt, CY);
        if (t > 0.05) {
          const g = 1 - Math.exp(-t / 1.6);
          const old = smooth((t - T1 - 0.4) / 4);
          vol.show();
          vol.origin.copy(c);
          vol.cap.set(1.0 + 0.45 * t, 0.7 + 0.35 * t * g, 0.75 + 0.9 * g + 0.12 * t, 0.8);
          vol.stem.set(1.1, 0.8, vol.cap.x, 1);
          vol.skirt.set(1.2 + 3.4 * g, 0.7 * g, 1, 1 - old);
          vol.move.set(0.5, t * 2.2, 0.8);
          vol.shape.set(0.42, vol.cap.z * 0.95, 2.6 / vol.cap.z, 0.1 + 1.1 * old);
          vol.dens = 3.2 * (1 - 0.7 * old) * B.tune.smoke;
          vol.heat.set(0.62 * on + 0.36 * (1 - old), 0.8 * on + 0.26 * (1 - old), 0.3 * on);
          vol.fireP.set(0, 0.8, 0);
          vol.fireC.copy(CY).multiplyScalar(1.6 * on).addScaledVector(OR, 1.0 * (1 - old));
          const w = Math.pow(t, 1.3) * 0.4;
          vol.drift.set(B.tune.wind.x * w, B.tune.wind.y * w, vol.cap.x);
        } else vol.hide();
        f.dim = 1 - 0.35 * Math.max(pre, on);
        f.flash = (reduced ? 0.15 : 0.7) * envelope(t, 0.02, 0.18);
        f.flashColor.copy(CY);
        f.flashPos.set(c.x, O.y + 1, c.z);
        f.shake = reduced ? 0 : 0.9 * envelope(t, 0.02, 0.5) + 0.28 * on;
        return f;
      },
      dispose() { T.dispose(); prev.length = 0; },
    };
  }

  // =====================================================================
  // FX-22 · Chuva de meteoros
  // =====================================================================
  function buildShower(ctx) {
    const T = new Take(ctx);
    const { origin: O, r, tex, reduced, stage } = ctx;
    const a = r() * Math.PI * 2;
    const D = V(Math.cos(a) * 0.8, 1, Math.sin(a) * 0.8).normalize();
    const N = 14;
    const rocks = [];
    for (let i = 0; i < N; i++) {
      const b = r() * Math.PI * 2, q = i === 0 ? 0 : 2 + Math.sqrt(r()) * 11;
      rocks.push({ t: i === 0 ? 0 : 0.35 + i * 0.42 + r() * 0.25, x: Math.cos(b) * q, z: Math.sin(b) * q, s: i === 0 ? 1.15 : 0.45 + r() * 0.55 });
    }
    const d = V();
    // rastros: fogo que vira fumaça ao longo do caminho de cada um
    T.particles({
      count: N * 70, texture: tex.puff, atlas: true, order: 4,
      colors: [C('#fff4e0', 5), C('#ffb35a', 2.8), C('#e0501a', 1.2), C('#4a3a32', 0.8), C('#3a3532', 0.6)],
      stops: [0.08, 0.22, 0.45], alpha: [0.03, 0.45, 0.62, 0], occ: [0.2, 0.5, 0.85], sizeEase: 1.8, turb: [0.3, 1.3], ground: [O.y, 0.3],
      spawn(i, p) {
        const k = rocks[i % N];
        const u = r();
        const h = 34 * u;
        p.x = O.x + k.x + D.x * h; p.y = O.y + D.y * h; p.z = O.z + k.z + D.z * h;
        p.vx = r.range(-0.3, 0.3); p.vy = r.range(-0.1, 0.5); p.vz = r.range(-0.3, 0.3);
        p.drag = 1; p.delay = k.t - u * 0.95; p.life = r.range(1.2, 2.6);
        p.s0 = r.range(0.15, 0.3) * k.s; p.s1 = r.range(0.9, 1.6) * k.s; p.rot = r() * 6.28; p.spin = r.range(-0.6, 0.6);
      },
    });
    spark(T, ctx, {
      count: N * 55, ground: [O.y - 0.02, 0.06],
      spawn(i, p) {
        const k = rocks[i % N];
        r.hemi(d, 0.25, 1.45);
        const sp = r.range(4, 12) * (0.6 + 0.5 * k.s);
        p.x = O.x + k.x; p.y = O.y + 0.2; p.z = O.z + k.z;
        p.vx = d.x * sp; p.vy = d.y * sp; p.vz = d.z * sp;
        p.drag = 0.8; p.ay = -10; p.delay = k.t + r() * 0.05; p.life = r.range(0.8, 1.9);
        p.s0 = p.s1 = r.range(0.022, 0.045);
      },
    });
    // os maiores impactos ganham nuvem volumétrica (até 4 ao mesmo tempo)
    const big = rocks.slice().sort((x, y) => y.s - x.s).slice(0, 5).map((k) => ({
      k, v: blastVolume(ctx, T, { at: V(O.x + k.x, O.y, O.z + k.z), S: 0.95 * k.s, lift: 0.8, life: 4.6, cool: 1.7, albedo: V(0.15, 0.115, 0.085) }),
    }));
    const heads = rocks.map(() => T.add(new P.Glow({ tex: tex.glow, order: 12 })));
    const HEAD = C('#fff0d8'), FIRE = C('#ff9a45');
    const p = V();
    return {
      duration: 11.5,
      hits: rocks.map((k) => ({ t: k.t, dx: k.x, dz: k.z, k: 0.35 + 0.65 * k.s })),
      sound(tDet) {
        const s = ctx.audio, b = ctx.bus;
        s.meteorIncoming(b, tDet - 0.95, tDet);
        for (const k of rocks) s.boom(b, tDet + k.t, { power: 0.35 + 0.65 * k.s, bright: 1, length: 0.5 + 0.5 * k.s, crackle: 0.7, rng: r });
      },
      update(t) {
        T.tick(t);
        const f = frame0(T);
        for (const b of big) b.v.update(t - b.k.t, FIRE, 22 * b.k.s * Math.exp(-(Math.max(t - b.k.t, 0)) * 0.9));
        let slot = 0;
        rocks.forEach((k, i) => {
          const u = (k.t - t) / 0.95;
          if (u > 0 && u < 1) {
            p.set(O.x + k.x + D.x * 34 * u, O.y + D.y * 34 * u, O.z + k.z + D.z * 34 * u);
            heads[i].set(p, 1.6 * k.s, 1.6 * k.s, 8, HEAD);
            if (u < 0.35 && slot < 4) stage.light(slot++, p, FIRE, 18 * k.s * (1 - u / 0.35), 5);
          } else {
            const q = t - k.t;
            const fl = q >= 0 ? envelope(q, 0.03, 0.22) : 0;
            heads[i].set(p.set(O.x + k.x, O.y + 0.6, O.z + k.z), 5 * k.s, 5 * k.s, 6 * fl, HEAD);
            if (q >= 0 && q < 2.2 && slot < 4) stage.light(slot++, p.set(O.x + k.x, O.y + 1.2, O.z + k.z), FIRE, 30 * k.s * Math.exp(-q * 2), 5.5);
            if (q >= 0 && q < 1.4) {
              const w = q / 1.4;
              stage.wave(i % 4, O.x + k.x, O.z + k.z, 7 * k.s * easeOutCubic(w), 2 * Math.pow(1 - w, 1.5), 0.2 + 0.5 * w, FIRE);
              f.shake = Math.max(f.shake, reduced ? 0 : 1.0 * k.s * Math.exp(-q * 4));
              if (fl > 0.3 && k.s > 0.7) { f.flash = Math.max(f.flash, (reduced ? 0.1 : 0.45) * fl * k.s); f.flashColor.copy(HEAD); f.flashPos.copy(p); }
            }
          }
        });
        return f;
      },
      dispose() { T.dispose(); },
    };
  }

  // =====================================================================
  // FX-23 · Explosão submarina: cúpula, coluna de água e chuva de gotas
  // =====================================================================
  function buildDepth(ctx) {
    const T = new Take(ctx);
    const { origin: O, r, tex, reduced, stage, camera } = ctx;
    const d = V();
    const vol = T.add(new B.Volume({ origin: O, rng: r, albedo: V(0.38, 0.45, 0.49), dust: V(0.42, 0.49, 0.53), mid: C('#5fe8ff'), core: C('#e8ffff') }));
    // gotas e jatos
    spark(T, ctx, {
      count: 1500, stretch: 0.05, ground: [O.y - 0.02, 0.05],
      colors: [C('#f2fdff', 2.2), C('#d5f3fa', 1.7), C('#a8dbe6', 1.2), C('#7ab6c4', 0.8), C('#4a8090', 0.3)],
      spawn(i, p) {
        r.hemi(d, 0.35, 1.52);
        const sp = r.range(5, 15);
        p.x = O.x + d.x * 0.8; p.y = O.y + 0.1; p.z = O.z + d.z * 0.8;
        p.vx = d.x * sp * 0.75; p.vy = d.y * sp * 1.05; p.vz = d.z * sp * 0.75;
        p.drag = 0.35; p.ay = -9.5; p.delay = 0.18 + r() * 0.5; p.life = r.range(1.5, 3.2);
        p.s0 = p.s1 = r.range(0.022, 0.06);
      },
    });
    T.particles({
      count: 220, texture: tex.puff, atlas: true, order: 3,
      colors: [C('#ffffff', 1.1), C('#eaf6fa', 0.95), C('#cfe4ea', 0.8), C('#b4ccd4', 0.65), C('#93adb6', 0.5)],
      stops: [0.2, 0.5, 0.8], alpha: [0.08, 0.4, 0.42, 0], occ: [0, 0.2, 0.7], sizeEase: 1.6, turb: [0.4, 0.8], ground: [O.y, 0.3],
      spawn(i, p) {
        const a = r() * Math.PI * 2, sp = r.range(3, 9);
        p.x = O.x + Math.cos(a) * 1.4; p.y = O.y + 0.2; p.z = O.z + Math.sin(a) * 1.4;
        p.vx = Math.cos(a) * sp; p.vy = r.range(0.4, 2.2); p.vz = Math.sin(a) * sp;
        p.drag = 1.1; p.ay = -0.3; p.delay = 0.35 + r() * 1.6; p.life = r.range(2, 4);
        p.s0 = r.range(0.4, 0.8); p.s1 = r.range(2, 3.4); p.rot = r() * 6.28; p.spin = r.range(-0.3, 0.3);
      },
    });
    const dome = T.add(new P.Dome({ tex: tex.noise, colorA: C('#d8fbff', 1.2), colorB: C('#2fb8d0', 0.7), noise: 0.5, core: 0.05, power: 2.4 }));
    const glow = T.add(new P.Glow({ tex: tex.glow, order: 12 }));
    const CY = C('#7feaff'), FO = C('#cdeef4');
    return {
      duration: 11,
      hits: [{ t: 0.12, dx: 0, dz: 0, k: 1.1, cold: true }],
      sound(tDet) {
        const s = ctx.audio, b = ctx.bus;
        s.tone(b, tDet, { f0: 70, f1: 26, glide: 1.4, dur: 3, gain: 0.9, attack: 0.01, hold: 0.2, tau: 0.7, wet: 0.3 });
        s.boom(b, tDet + 0.18, { power: 0.9, bright: 0.5, length: 1.5, crackle: 0.1, rng: r });
        s.noise(b, tDet + 0.25, { dur: 8, env: [[0, 0.0001], [0.4, 0.34], [2.5, 0.2], [8, 0.0001]], filter: { type: 'bandpass', f0: 1400, f1: 3600, glide: 5, q: 0.5 }, wet: 0.6 });
        s.noise(b, tDet + 2.2, { dur: 5, env: [[0, 0.0001], [0.8, 0.2], [5, 0.0001]], filter: { type: 'highpass', f0: 3000 }, wet: 0.7 });
      },
      update(t) {
        T.tick(t);
        const f = frame0(T);
        if (t < 0) { vol.hide(); dome.hide(); glow.hide(); return f; }
        // clarão por baixo da água, depois a cúpula, depois a coluna que sobe e desaba
        glow.set(V(O.x, O.y + 0.2, O.z), 9, 9, 3.2 * envelope(t, 0.03, 0.25), CY);
        const du = clamp01(t / 0.5);
        dome.set(O, 2.6 * easeOutCubic(du), 0.9 * (1 - du), t, 0.7);
        const up = Math.max(0, t - 0.15);
        const v0 = 9.4, g = 5.1;
        const h = Math.max(0.4, v0 * up - 0.5 * g * up * up);
        const fall = smooth((t - 2.3) / 1.6);
        const spread = 1 - Math.exp(-up / 0.7);
        const old = smooth((t - 3.6) / 5.5);
        vol.show();
        vol.cap.set(Math.max(0.9, h * 0.95), 0.4 + 1.9 * spread + 1.5 * fall, 0.5 + 1.25 * spread + 0.7 * fall, mixv(1, 0.6, fall));
        vol.stem.set(1.5 * spread + 0.2 + 0.8 * fall, 1.25 * spread + 0.15, Math.max(0.9, h * 0.95), 1);
        const base = smooth((t - 0.5) / 1.4);
        vol.skirt.set(1.2 + 7.6 * (1 - Math.exp(-Math.max(0, t - 0.7) / 2.2)), 0.35 + 1.15 * base, 1, base * (1 - old));
        vol.move.set(-0.7 * spread, up * 3.2 * (1 - fall * 0.8), Math.pow(2.6 / Math.max(vol.skirt.x, 0.5), 0.8));
        vol.grow = 1;
        vol.shape.set(0.44, vol.cap.z * 0.92, 3.2 / vol.cap.z, 0.05 + 1.25 * old + 0.35 * fall);
        vol.dens = 3.6 * (1 - 0.75 * old) * B.tune.smoke;
        vol.heat.set(0, 0, 0);
        const w = Math.pow(t, 1.35) * 0.45;
        vol.drift.set(B.tune.wind.x * w, B.tune.wind.y * w, Math.max(vol.cap.x, 2));
        vol.fireP.set(0, 0.3, 0);
        vol.fireC.copy(CY).multiplyScalar(5 * Math.exp(-t * 2.4));
        for (let i = 0; i < 4; i++) {
          const q = t - 0.1 - i * 0.75;
          if (q < 0) continue;
          const u = clamp01(q / 4.2);
          stage.wave(i, O.x, O.z, 21 * (1 - Math.pow(1 - u, 1.7)), 2.0 * Math.pow(1 - u, 1.2) * (1 - i * 0.18), 0.55 + 0.7 * u, FO);
        }
        stage.light(0, V(O.x, O.y + 0.8, O.z), CY, 40 * envelope(t, 0.04, 0.5), 8);
        stage.setHeat(O.x, O.z, 4, 1.2 * envelope(t, 0.05, 0.7), CY);
        f.smoke = null;
        f.flash = (reduced ? 0.1 : 0.4) * envelope(t, 0.03, 0.18);
        f.flashColor.copy(CY);
        f.flashPos.copy(O);
        f.shake = reduced ? 0 : 1.3 * Math.exp(-t * 2) * smooth(t / 0.04) + 0.5 * envelope(t - 2.6, 0.3, 0.9);
        return f;
      },
      dispose() { T.dispose(); },
    };
  }
  const mixv = (a, b, t) => a + (b - a) * t;

  // =====================================================================
  // FX-24 · Tornado de fogo
  // =====================================================================
  function buildFirenado(ctx) {
    const T = new Take(ctx);
    const { origin: O, r, reduced, stage, tex } = ctx;
    const a = r() * Math.PI * 2;
    const dir = V(Math.cos(a), 0, Math.sin(a));
    const END = 10.5, H = 9.5;
    const at = (t, out) => { const u = clamp01(t / END); return out.copy(O).addScaledVector(dir, -2.8 + 5.6 * u).addScaledVector(V(-dir.z, 0, dir.x), Math.sin(u * 7) * 1.2); };
    const vol = T.add(new B.Volume({ origin: O, rng: r, core: C('#ffe6a8'), mid: C('#ff7818'), albedo: V(0.07, 0.06, 0.055), dust: V(0.12, 0.09, 0.07) }));
    const p = V();
    T.particles({
      count: 700, texture: tex.glow, order: 5,
      colors: [C('#ffe0a0', 8), C('#ffa040', 6), C('#ff5a18', 3.4), C('#b02a08', 1.4), C('#300800', 0.2)],
      stops: [0.2, 0.5, 0.8], alpha: [0.1, 0.6, 1, 0.6], turb: [0.7, 3], ground: [O.y, 0.1],
      spawn(i, q) {
        const t0 = 0.4 + r() * (END - 1);
        at(t0, p);
        const b = r() * Math.PI * 2, rad = r.range(0.3, 2.4), tg = r.range(4, 9);
        q.x = p.x + Math.cos(b) * rad; q.y = O.y + r.range(0.1, 4); q.z = p.z + Math.sin(b) * rad;
        q.vx = -Math.sin(b) * tg; q.vy = r.range(2, 8); q.vz = Math.cos(b) * tg;
        q.drag = 0.8; q.ay = 1.2; q.delay = t0; q.life = r.range(1, 2.6);
        q.s0 = r.range(0.05, 0.1); q.s1 = 0.02;
      },
    });
    const hits = [];
    for (let t = 0.8; t < END - 0.4; t += 0.36) { at(t, p); hits.push({ t, dx: p.x - O.x, dz: p.z - O.z, k: 0.4, R: 1.4, D: 0.45, pull: { y: 6 }, spread: 0.5, dur: 0.7, noSplash: true }); }
    const FIRE = C('#ff8a30');
    const pos = V();
    return {
      duration: 12.5, hits,
      sound(tDet) {
        const s = ctx.audio, b = ctx.bus;
        s.noise(b, tDet - 0.6, { dur: 12.5, env: [[0, 0.0001], [1.6, 0.26], [9.5, 0.28], [12.5, 0.0001]], filter: { type: 'bandpass', f0: 300, f1: 800, glide: 8, q: 0.6 }, wet: 0.4 });
        s.noise(b, tDet, { buf: 'brown', dur: 12, env: [[0, 0.0001], [1.4, 0.55], [10, 0.5], [12, 0.0001]], filter: { type: 'lowpass', f0: 180, f1: 260, glide: 9 }, wet: 0.3 });
        s.rattle(b, tDet + 0.6, 9, 90, r);
      },
      update(t) {
        T.tick(t);
        const f = frame0(T);
        const g = smooth(clamp01(t / 1.8)) * (1 - smooth(clamp01((t - END + 0.2) / 1.7)));
        at(Math.max(0, t), pos);
        if (g > 0.01) {
          const hh = H * (0.2 + 0.8 * g);
          vol.show();
          vol.origin.set(pos.x, O.y - 0.1, pos.z);
          vol.cap.set(hh, 1.5 * g, 1.25 * g + 0.1, 0.8);
          vol.stem.set(0.85 * g + 0.1, 1.55 * g, hh, 1);
          vol.skirt.set(2.6 * g, 0.7, 1, g);
          vol.twist.set(t * 4.6, 0.75, 0.9, t * 1.6);
          vol.move.set(0, t * 3.4, 0.8);
          vol.shape.set(0.40, 0.95, 2.8, 0.05);
          vol.dens = 3.6 * g * B.tune.smoke;
          const k = 1.15 + 0.1 * noise1(t * 8);
          vol.heat.set(0.34 * k * g, 0.80 * k * g, 0.70 * k * g);
          vol.fireP.set(0, 2.5, 0);
          vol.fireC.copy(FIRE).multiplyScalar(1.3 * g);
        } else vol.hide();
        const fl = 1 + 0.25 * noise1(t * 9);
        stage.light(0, V(pos.x, O.y + 1.6, pos.z), FIRE, 17 * g * fl, 8);
        stage.light(1, V(pos.x, O.y + 6, pos.z), FIRE, 7 * g * fl, 11);
        stage.setHeat(pos.x, pos.z, 3.2, 2.2 * g * fl, C('#ff5a14'));
        f.dim = 1 - 0.3 * g;
        f.shake = reduced ? 0 : 0.2 * g;
        return f;
      },
      dispose() { T.dispose(); },
    };
  }

  // =====================================================================
  // FX-25 · Tempestade de raios
  // =====================================================================
  function buildStorm(ctx) {
    const T = new Take(ctx);
    const { origin: O, r, tex, reduced, stage } = ctx;
    const H = 9.5;
    const vol = T.add(new B.Volume({ origin: O, rng: r, albedo: V(0.12, 0.13, 0.155), dust: V(0.2, 0.2, 0.22) }));
    const N = 18;
    const list = [];
    for (let i = 0; i < N; i++) {
      const a = r() * Math.PI * 2, q = i === 0 ? 0 : Math.sqrt(r()) * 9;
      list.push({ t: i === 0 ? 0 : 0.6 + i * 0.42 + r() * 0.3, x: Math.cos(a) * q, z: Math.sin(a) * q, done: false });
    }
    const bolts = [0, 1].map(() => T.add(new P.Lightning({ bolts: 7, levels: 5, width: reduced ? 0.05 : 0.075, order: 10 })));
    const lists = [0, 1].map(() => Array.from({ length: 7 }, () => ({ a: V(), b: V(), gain: 0, jag: 0.26, taper: 0.45 })));
    const glow = T.add(new P.Glow({ tex: tex.glow, order: 12 }));
    const d = V();
    spark(T, ctx, {
      count: N * 50, ground: [O.y - 0.02, 0.06],
      colors: [C('#ffffff', 8), C('#c8dcff', 5), C('#7a9cff', 2.6), C('#3a4cc0', 0.9), C('#0a0a30', 0.1)],
      spawn(i, p) {
        const k = list[i % N];
        r.hemi(d, 0.2, 1.5);
        const sp = r.range(3, 10);
        p.x = O.x + k.x; p.y = O.y + 0.2; p.z = O.z + k.z;
        p.vx = d.x * sp; p.vy = d.y * sp; p.vz = d.z * sp;
        p.drag = 0.9; p.ay = -9; p.delay = k.t + r() * 0.05; p.life = r.range(0.6, 1.5);
        p.s0 = p.s1 = r.range(0.022, 0.045);
      },
    });
    const BO = C('#bcd2ff');
    return {
      duration: 10.5,
      hits: list.map((k) => ({ t: k.t + 0.02, dx: k.x, dz: k.z, k: 0.45 })),
      sound(tDet) {
        const s = ctx.audio, b = ctx.bus;
        s.noise(b, tDet - 2, { buf: 'brown', dur: 12, env: [[0, 0.0001], [2, 0.3], [9, 0.3], [12, 0.0001]], filter: { type: 'lowpass', f0: 130, f1: 200, glide: 8 }, wet: 0.5 });
        for (const k of list) {
          s.noise(b, tDet + k.t, { dur: 0.22, gain: 0.5, attack: 0.001, tau: 0.04, filter: { type: 'highpass', f0: 1600 }, wet: 0.4 });
          s.boom(b, tDet + k.t + 0.05, { power: 0.5, bright: 0.7, length: 1, crackle: 0.5, rng: r });
        }
      },
      update(t) {
        T.tick(t);
        const f = frame0(T);
        const g = smooth(clamp01((t + 2.6) / 2.4)) * (1 - smooth(clamp01((t - 8.6) / 1.9)));
        if (g > 0.01) {
          vol.show();
          vol.cap.set(H, 5.4, 1.7 * g + 0.1, 0.62);
          vol.stem.set(0, 0, 0, 0);
          vol.skirt.set(0, 0, 1, 0);
          vol.twist.set(t * 0.35, 0, 0, 0);
          vol.move.set(0, t * 0.5, 1);
          vol.shape.set(0.21, 1.9, 1.3, 0.1);
          vol.dens = 2.4 * g;
        } else vol.hide();
        let fl = 0, li = 0;
        bolts.forEach((b) => b.hide());
        for (let i = 0; i < N; i++) {
          const k = list[i];
          const q = t - k.t;
          if (q < 0 || q > 0.5) continue;
          const b = bolts[i % 2], L = lists[i % 2];
          if (!k.done) {
            k.done = true;
            const top = V(O.x + k.x * 0.6 + r.range(-1, 1), O.y + H - 0.5, O.z + k.z * 0.6 + r.range(-1, 1));
            L.forEach((o, j) => {
              if (j === 0) { o.a.copy(top); o.b.set(O.x + k.x, O.y + 0.1, O.z + k.z); o.gain = 1.5; o.taper = 0.1; } else {
                const u = r.range(0.15, 0.8);
                o.a.lerpVectors(L[0].a, L[0].b, u);
                o.b.copy(o.a).add(V(r.range(-3, 3), r.range(-3.4, -0.4), r.range(-3, 3)));
                o.gain = r.range(0.25, 0.6); o.taper = 0.9;
              }
            });
            b.regen(L, r);
          }
          const I = q < 0.07 ? 1 : q > 0.12 && q < 0.2 ? 0.8 : Math.exp(-q * 9) * 0.35;
          b.set(I * 7, BO, V(1, 1, 1.05).multiplyScalar(2));
          if (I > fl) { fl = I; glow.set(V(O.x + k.x, O.y + 0.5, O.z + k.z), 3.2, 3.2, 4 * I, BO); f.flashPos.set(O.x + k.x, O.y + 1, O.z + k.z); }
          if (li < 3) stage.light(li++, V(O.x + k.x, O.y + 3.2, O.z + k.z), BO, 28 * I, 9);
        }
        if (fl <= 0.01) glow.hide();
        stage.light(3, V(O.x, O.y + H, O.z), BO, 16 * fl, 14);
        vol.fireP.set(0, H, 0);
        vol.fireC.copy(BO).multiplyScalar(14 * fl);
        f.dim = 1 - 0.55 * g;
        f.flash = (reduced ? 0.06 : 0.24) * fl;
        f.flashColor.copy(BO);
        f.shake = reduced ? 0 : 0.7 * fl;
        return f;
      },
      dispose() { T.dispose(); },
    };
  }

  // =====================================================================
  // FX-26 · Nova de gelo
  // =====================================================================
  function buildFrost(ctx) {
    const T = new Take(ctx);
    const { origin: O, r, tex, reduced, stage, camera } = ctx;
    const d = V();
    const vol = blastVolume(ctx, T, {
      S: 1.35, life: 9.8, lift: 0.7, heat: 0.62, cool: 1.15, skirt: 1.35, mid: C('#38b8ff'), core: C('#f0fcff'),
      albedo: V(0.24, 0.31, 0.40), dust: V(0.30, 0.37, 0.46),
    });
    const ice = T.add(new B.VoxelBurst({
      count: Math.round(1500 * Math.max(0.35, ctx.q)), rng: r, ground: O.y,
      ramp: [[0, C('#ffffff', 8)], [0.2, C('#9fe6ff', 4)], [0.55, C('#4aa8e8', 1.2)], [1, C('#a8d8f0', 0.35)]],
      spawn(i, c) {
        r.hemi(d, 0.04, 1.4);
        const sp = r.range(3, 15);
        c.x = O.x + d.x * 0.3; c.y = O.y + 0.3; c.z = O.z + d.z * 0.3;
        c.vx = d.x * sp; c.vy = d.y * sp * 0.9 + 1.2; c.vz = d.z * sp;
        c.drag = 1.4; c.g = 5; c.delay = r() * 0.12; c.life = r.range(2.4, 5.5); c.size = r.range(0.07, 0.24);
      },
    }));
    T.particles({
      count: 420, texture: tex.star, order: 7,
      colors: [C('#ffffff', 5), C('#d8f4ff', 5), C('#a8e0ff', 3.4), C('#6ab8f0', 1.6), C('#204060', 0)],
      stops: [0.2, 0.5, 0.8], alpha: [0.15, 0.6, 1, 0.9], turb: [0.7, 0.7], ground: [O.y, 0.2],
      spawn(i, p) {
        r.sphere(d);
        const rad = r.range(1.5, 9);
        p.x = O.x + d.x * rad; p.y = O.y + Math.abs(d.y) * rad * 0.6 + 0.3; p.z = O.z + d.z * rad;
        p.vy = r.range(-0.35, 0.05); p.drag = 0.6; p.delay = 0.3 + r() * 4; p.life = r.range(2, 4.5);
        p.s0 = r.range(0.08, 0.22); p.s1 = p.s0 * 0.5; p.rot = r();
      },
    });
    const flash = T.add(new P.Glow({ tex: tex.glow, order: 12 }));
    const dome = T.add(new P.Dome({ tex: tex.noise, colorA: C('#e8fbff', 1.5), colorB: C('#4ab8ff', 0.8), noise: 0.6, core: 0.04, power: 3 }));
    const flare = reduced ? null : T.add(new P.LensFlare({ camera, glowTex: tex.glow, hexTex: tex.hex }));
    const IC = C('#a8e8ff'), BL = C('#4ab4ff');
    const lc = V();
    const c = V(O.x, O.y + 0.9, O.z);
    return {
      duration: 10,
      sound(tDet) {
        const s = ctx.audio, b = ctx.bus;
        s.boom(b, tDet, { power: 0.8, bright: 1.4, length: 0.8, crackle: 0.2, rng: r });
        s.noise(b, tDet, { dur: 6, gain: 0.2, attack: 0.01, hold: 0.4, tau: 1.6, filter: { type: 'highpass', f0: 3800 }, wet: 0.8 });
        for (let i = 0; i < 24; i++) s.tone(b, tDet + 0.1 + Math.pow(r(), 1.5) * 4, { type: 'triangle', f0: 1400 + r() * 3800, dur: 1.1, gain: 0.02 + r() * 0.02, attack: 0.002, tau: 0.22, pan: r() * 1.6 - 0.8, wet: 0.9 });
      },
      update(t) {
        T.tick(t);
        ice.update(t);
        const f = frame0(T);
        lc.copy(IC).lerp(BL, smooth(t / 2));
        if (t < 0) { vol.update(t, lc, 0); flash.hide(); dome.hide(); if (flare) flare.hide(); return f; }
        const I = keys([[0, 0], [0.05, 40], [0.5, 18], [3, 6], [8, 0]], t);
        const h = vol.update(t, lc, I * 0.55);
        f.smoke = vol.smoke;
        stage.light(0, V(h.x, h.y + 0.4, h.z), lc, I, 8);
        const fs = 3 + 8 * easeOutCubic(t / 0.3);
        flash.set(c, fs, fs, 6 * envelope(t, 0.04, 0.16), IC);
        const du = clamp01(t / 1.1);
        dome.set(O, 9 * easeOutCubic(du), 0.7 * Math.pow(1 - du, 2), t);
        const w = clamp01(t / 3);
        stage.wave(0, O.x, O.z, 16 * easeOutCubic(w), 2.8 * Math.pow(1 - w, 1.4), 0.3 + 1.0 * w, IC);
        const w2 = clamp01((t - 0.4) / 3.4);
        stage.wave(1, O.x, O.z, 11 * easeOutCubic(w2), 1.6 * Math.pow(1 - w2, 1.4) * (t > 0.4 ? 1 : 0), 0.8, BL);
        stage.setHeat(O.x, O.z, 5, 1.1 * envelope(t, 0.2, 4), BL);
        if (flare) flare.set(c, 1.2 * envelope(t, 0.04, 0.4));
        f.flash = (reduced ? 0.2 : 0.8) * envelope(t, 0.03, 0.14);
        f.flashColor.copy(IC);
        f.flashPos.copy(c);
        f.shake = reduced ? 0 : 1.0 * Math.exp(-t * 2.6) * smooth(t / 0.03);
        return f;
      },
      dispose() { T.dispose(); },
    };
  }

  B.EFFECTS.push(
    { id: 'orbital', code: 'FX-21', name: 'Raio orbital', desc: 'Uma coluna de luz desce do espaço, corta o chão em linha e deixa uma vala em brasa.', swatch: ['#ffffff', '#7feaff', '#ff7a2a'], build: buildOrbital, aimY: 3, frameK: 1.45 },
    { id: 'chuvameteoros', code: 'FX-22', name: 'Chuva de meteoros', desc: 'Catorze bólidos riscam o céu e abrem crateras por toda a região.', swatch: ['#fff0d8', '#ff9a45', '#3a2a22'], build: buildShower, aimY: 2.4, frameK: 1.6 },
    { id: 'submarina', code: 'FX-23', name: 'Explosão submarina', desc: 'Cúpula, coluna de água gigante, ondas em anel e chuva de gotas. Melhor no mar.', swatch: ['#ffffff', '#7fdcea', '#0a3a50'], build: buildDepth, aimY: 3.4, frameK: 1.5 },
    { id: 'tornadofogo', code: 'FX-24', name: 'Tornado de fogo', desc: 'Um redemoinho de chamas que ilumina tudo em volta e suga os blocos.', swatch: ['#ffe6a8', '#ff7818', '#2a1410'], build: buildFirenado, aimY: 4.4, frameK: 1.45, event: true },
    { id: 'tempestaderaios', code: 'FX-25', name: 'Tempestade de raios', desc: 'Nuvem carregada e uma sequência de raios que racham o chão.', swatch: ['#ffffff', '#8aa8ff', '#1a2040'], build: buildStorm, aimY: 3.6, frameK: 1.55, event: true },
    { id: 'gelo', code: 'FX-26', name: 'Nova de gelo', desc: 'Explosão azul e branca de névoa gelada, cristais e cubos de gelo.', swatch: ['#ffffff', '#6ac8ff', '#123a6a'], build: buildFrost, craterK: 0.6, aimY: 1.6, frameK: 1.25 },
  );
})();
