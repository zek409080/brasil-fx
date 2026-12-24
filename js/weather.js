/* Clima: chuva e neve em volta da câmera (movimento calculado na placa de vídeo),
   relâmpagos na tempestade e o som ambiente de cada um. */
(function () {
  'use strict';
  const B = (window.BFX = window.BFX || {});
  if (!window.THREE) return;
  const THREE = window.THREE;

  const VERT = /* glsl */ `
    attribute vec4 aSeed;
    uniform float uClock;
    uniform vec3 uCam;
    uniform vec3 uBox;
    uniform vec2 uBlow;
    uniform float uKind;      // 0 chuva, 1 neve
    uniform float uAmt;
    varying vec2 vUv;
    varying float vA;
    varying vec3 vP;
    void main() {
      float on = step(aSeed.w, uAmt);
      vec3 vel = uKind < 0.5 ? vec3(uBlow.x * 5.0, -21.0 - 7.0 * aSeed.w, uBlow.y * 5.0) : vec3(uBlow.x * 1.8, -1.5 - 1.1 * aSeed.w, uBlow.y * 1.8);
      vec3 p = aSeed.xyz * uBox + vel * uClock;
      if (uKind > 0.5) p.xz += vec2(sin(uClock * 1.1 + aSeed.x * 40.0), cos(uClock * 0.9 + aSeed.z * 40.0)) * 0.55;
      p = mod(p - uCam + uBox * 0.5, uBox) - uBox * 0.5 + uCam;
      vec4 mv = viewMatrix * vec4(p, 1.0);
      vUv = uv;
      vP = p;
      float d = -mv.z;
      vA = on * smoothstep(0.6, 2.5, d) * (1.0 - smoothstep(uBox.x * 0.32, uBox.x * 0.5, length(p - uCam))) * smoothstep(-0.05, 0.3, p.y);
      if (uKind < 0.5) {
        vec3 vv = (viewMatrix * vec4(normalize(vel), 0.0)).xyz;
        vec2 dir = normalize(vv.xy + 1e-5);
        float len = 0.55 * length(vv.xy) + 0.02;
        mv.xy += dir * (position.y) * len + vec2(dir.y, -dir.x) * position.x * (0.008 + 0.0011 * d);
      } else mv.xy += position.xy * (0.045 + 0.05 * fract(aSeed.w * 7.7));
      gl_Position = vA < 0.002 ? vec4(0.0, 0.0, 2.0, 1.0) : projectionMatrix * mv;
    }
  `;
  const FRAG = () => B.SCENE_GLSL + /* glsl */ `
    uniform float uKind;
    varying vec2 vUv;
    varying float vA;
    varying vec3 vP;
    void main() {
      vec2 q = vUv - 0.5;
      vec3 diff; vec3 spec;
      sceneLights(vP, vec3(0.0, 1.0, 0.0), vec3(0.0, 1.0, 0.0), 2.0, diff, spec);
      vec3 L = uAmbient * uDim * 1.2 + uKeyCol * 0.25 * uDim + (diff + spec) * 0.22;
      float a;
      if (uKind < 0.5) a = (1.0 - abs(q.x) * 2.0) * (0.35 + 0.65 * smoothstep(0.5, -0.4, abs(q.y))) * 0.42;
      else a = smoothstep(0.5, 0.05, length(q)) * 0.85;
      a *= vA;
      gl_FragColor = vec4(L * a * (uKind < 0.5 ? 1.5 : 0.95), a * (uKind < 0.5 ? 0.35 : 1.0));
    }
  `;

  class Weather {
    constructor(sceneU, count, camera) {
      this.u = sceneU;
      this.group = new THREE.Group();
      this.kinds = [0, 1].map((k) => {
        const n = k ? Math.round(count * 0.8) : count;
        const g = new THREE.InstancedBufferGeometry();
        const q = new THREE.PlaneGeometry(1, 1);
        g.index = q.index;
        g.setAttribute('position', q.attributes.position);
        g.setAttribute('uv', q.attributes.uv);
        const s = new Float32Array(n * 4);
        const r = B.util.rng(771 + k);
        for (let i = 0; i < s.length; i++) s[i] = r();
        g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(s, 4));
        g.instanceCount = n;
        const u = Object.assign({}, sceneU, {
          uClock: { value: 0 }, uCam: { value: new THREE.Vector3() }, uBox: { value: k ? new THREE.Vector3(34, 26, 34) : new THREE.Vector3(44, 30, 44) },
          uBlow: { value: new THREE.Vector2() }, uKind: { value: k }, uAmt: { value: 0 },
        });
        const m = new THREE.Mesh(g, new THREE.ShaderMaterial({
          uniforms: u, vertexShader: VERT, fragmentShader: FRAG(), transparent: true, depthWrite: false, side: THREE.DoubleSide,
          blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
        }));
        m.frustumCulled = false;
        m.layers.set(1);
        m.renderOrder = 30;
        m.visible = false;
        this.group.add(m);
        return { m, u };
      });
      this.bolts = new B.parts.Lightning({ bolts: 3, levels: 5, width: 0.10, order: 20 });
      this.bolts.mesh.layers.set(1);
      this.group.add(this.bolts.mesh);
      this.list = [0, 1, 2].map(() => ({ a: new THREE.Vector3(), b: new THREE.Vector3(), gain: 0, jag: 0.3, taper: 0.5 }));
      this.next = 2;
      this.flash = 0;
      this.t = 0;
      this.col = new THREE.Vector3(0.72, 0.84, 1.25);
      this.rng = B.util.rng(4242);
    }

    /** devolve quanto o relâmpago clareia a cena (0–1) */
    update(dt, camera, target, conf, wind, audio) {
      this.t += dt;
      const am = [conf.rain, conf.snow];
      this.kinds.forEach(({ m, u }, k) => {
        m.visible = am[k] > 0.01;
        if (!m.visible) return;
        u.uClock.value = this.t % 600;
        u.uCam.value.copy(camera.position).lerp(target, 0.25);
        u.uBlow.value.copy(wind);
        u.uAmt.value = am[k];
      });
      this.flash *= Math.exp(-dt * 7);
      if (conf.bolts) {
        this.next -= dt;
        if (this.next <= 0) {
          const r = this.rng;
          this.next = 2.2 + r() * 6;
          const a = r() * Math.PI * 2;
          const d = 14 + r() * 26;
          const x = target.x + Math.cos(a) * d, z = target.z + Math.sin(a) * d;
          const top = 20 + r() * 6;
          for (const b of this.list) {
            b.a.set(x + (r() - 0.5) * 3, top, z + (r() - 0.5) * 3);
            b.b.set(x + (r() - 0.5) * 9, r() < 0.6 ? 1.2 : 5 + r() * 5, z + (r() - 0.5) * 9);
            b.gain = 0.4 + r() * 0.7;
          }
          this.bolts.regen(this.list, r);
          this.flash = 1;
          this.bt = 0;
          if (audio && audio.running()) audio.thunder(0.2 + d * 0.035, 0.35 + 8 / d);
        }
      } else this.next = 1.5;
      this.bt = (this.bt ?? 9) + dt;
      const on = this.bt < 0.09 || (this.bt > 0.15 && this.bt < 0.24) ? 1 : 0;
      if (this.bt > 0.15 && this.bt < 0.17) this.flash = 0.8;
      this.bolts.set(on * 7, this.col);
      return this.flash;
    }
  }
  B.Weather = Weather;

  // ------------------------------------------------------------ som ambiente
  const S = B.SoundEngine && B.SoundEngine.prototype;
  if (S) {
    /** camada contínua: chuva, vento ou mar */
    S.ambience = function (rain, wind, sea) {
      if (!this.ctx) return;
      const c = this.ctx;
      if (!this._amb) {
        const mk = (buf, type, f, q) => {
          const s = c.createBufferSource();
          s.buffer = buf;
          s.loop = true;
          const b = c.createBiquadFilter();
          b.type = type;
          b.frequency.value = f;
          b.Q.value = q;
          const g = c.createGain();
          g.gain.value = 0;
          s.connect(b);
          b.connect(g);
          g.connect(this.master);
          s.start(0, Math.random() * 2);
          return { g, b };
        };
        this._amb = { rain: mk(this.white, 'highpass', 1700, 0.3), wind: mk(this.brown, 'bandpass', 320, 0.6), sea: mk(this.brown, 'lowpass', 520, 0.2) };
      }
      const t = c.currentTime;
      this._amb.rain.g.gain.setTargetAtTime(rain * 0.085, t, 0.6);
      this._amb.wind.g.gain.setTargetAtTime(wind * 0.20, t, 0.8);
      this._amb.wind.b.frequency.setTargetAtTime(240 + wind * 330, t, 1);
      this._amb.sea.g.gain.setTargetAtTime(sea * 0.13, t, 1);
    };
    S.thunder = function (delay, k) {
      const bus = this.bus();
      if (!bus) return;
      this.boom(bus, this.now() + delay, { power: Math.min(0.9, k), bright: 0.4, length: 1.7, crackle: 0.6 });
      setTimeout(() => this.killBus(bus, 0.5), (delay + 9) * 1000);
    };
  }
})();
