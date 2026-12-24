/* Planeta em blocos: a Terra inteira feita de colunas sobre uma "esfera-cubo" (6 faces × N × N células).
   Países do Natural Earth 1:110m, o Brasil com os estados do IBGE. Qualquer ponto (terra ou mar) pode
   receber uma explosão: o planeta gira até o ponto ficar no topo (+y) e os efeitos rodam ali como no mapa.
   Crateras e blocos voadores são só visuais, sem relação com energia ou danos reais. */
(function () {
  'use strict';
  const B = (window.BFX = window.BFX || {});
  if (!window.THREE) return;
  const THREE = window.THREE;

  const lin = (hex, k = 1) => {
    const c = new THREE.Color(hex);
    return new THREE.Vector3(c.r * k, c.g * k, c.b * k);
  };

  // eixos das 6 faces: normal, u, v
  const FACES = [
    [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
    [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
    [[0, 1, 0], [1, 0, 0], [0, 0, -1]],
    [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
    [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
    [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
  ].map((f) => f.map((a) => new THREE.Vector3(a[0], a[1], a[2])));

  const Q4 = Math.PI / 4;

  const LAND_VERT = /* glsl */ `
    invariant gl_Position;
    attribute float aState;
    attribute vec4 aEdge;
    attribute float aScorch;
    attribute vec4 aCol;
    varying vec3 vWorld;
    varying vec3 vNormal;
    varying vec3 vUp;
    varying vec4 vCol;
    varying float vState;
    varying vec4 vEdge;
    varying vec2 vCellUv;
    varying float vScorch;
    varying float vH;
    void main() {
      vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
      vWorld = w.xyz;
      mat3 im = mat3(modelMatrix) * mat3(instanceMatrix);
      vNormal = normalize(im * normal);
      vUp = normalize(im * vec3(0.0, 1.0, 0.0));
      vCol = aCol;
      vState = aState;
      vEdge = aEdge;
      vCellUv = position.xz + 0.5;
      vScorch = aScorch;
      vH = position.y;
      gl_Position = projectionMatrix * viewMatrix * w;
    }
  `;

  // sol, terminador, nuvens e sombras do relevo. As alturas ficam numa textura N x 6N (uma linha
  // por fileira de células da esfera-cubo): serve de máscara de terra, sombra e oclusão.
  const PLANET_GLSL = /* glsl */ `
    uniform float uNear;          // 1 perto da superfície (liga as sombras finas)
    float topGate(vec3 p) { return smoothstep(uR * 0.72, uR * 0.9, p.y); }
    float reliefShadow(vec3 p, vec3 n) {
      if (uNear < 0.02) return 1.0;
      vec3 q = p + n * 0.06;
      float s = 1.0;
      float t = 0.2;
      for (int i = 0; i < SH_STEPS; i++) {
        vec3 x = q + uKeyDir * t;
        float r = length(x);
        s = min(s, 0.5 + (r - uR - max(hDir(uInvRot * x), 0.0)) * 5.0 / (0.25 + t));
        if (s <= 0.0) break;
        t *= SH_GROW;
      }
      return mix(1.0, smoothstep(0.0, 1.0, clamp(s, 0.0, 1.0)), uNear);
    }
    // cobertura de nuvens numa direção local (0–1)
    float cloudCover(vec3 d) {
      vec3 q = d * 1.15 + vec3(0.0, uTime * 0.0012, 0.0);
      float w = N3(d * 0.55 + 0.4).g - 0.5;
      float n = N3(q + w * 0.55).g * 0.62 + N3(q * 3.3 + w).g * 0.28 + N3(q * 8.7).b * 0.12;
      float bands = 0.035 * cos(d.y * 11.0);
      float c = smoothstep(0.545, 0.74, n + bands);
      return c * (0.55 + 0.45 * c);
    }
    vec3 haze(vec3 col, vec3 n, vec3 V, float day) {
      float f = pow(1.0 - max(dot(n, V), 0.0), 3.2);
      return mix(col, vec3(0.13, 0.33, 0.72) * (0.03 + 1.05 * day) * (0.4 + 0.6 * uDim), f * 0.75 * (1.0 - uNear * 0.45));
    }
    float cityDots(vec3 l, float k, float px) {
      vec3 q = l * 7.0;
      float hh = fract(sin(dot(floor(q), vec3(127.1, 311.7, 74.7))) * 43758.5453);
      float dn = step(1.0 - k * 0.8, hh) * (1.0 - smoothstep(0.12, 0.5, length(fract(q) - 0.5))) * 2.2;
      return mix(dn, k * k * 0.7, smoothstep(0.08, 0.45, px));
    }
  `;

  const LAND_FRAG = () => B.SCENE_GLSL + B.SIM_GLSL + B.RT_PLANET_GLSL + B.RT_COMMON_GLSL + B.GI_READ_GLSL + PLANET_GLSL + /* glsl */ `
    uniform float uHover;
    uniform float uSel;
    uniform vec3 uHoverCol;
    varying vec3 vWorld;
    varying vec3 vNormal;
    varying vec3 vUp;
    varying vec4 vCol;
    varying float vState;
    varying vec4 vEdge;
    varying vec2 vCellUv;
    varying float vScorch;
    varying float vH;


    void main() {
      vec3 n = normalize(vNormal);
      vec3 up = normalize(vUp);
      vec3 V = normalize(cameraPosition - vWorld);
      float top = step(0.5, dot(n, up));
      float day = smoothstep(-0.12, 0.35, dot(up, uKeyDir));
      vec2 cu = vCellUv;
      float px = max(fwidth(cu.x), fwidth(cu.y));
      float near = 1.0 - smoothstep(0.08, 0.45, px);
      vec4 dist = vec4(cu.x, 1.0 - cu.x, cu.y, 1.0 - cu.y);
      vec3 loc = uInvRot * vWorld;
      float g1 = N3(loc * 0.42).a;
      float g2 = N3(loc * 0.09).g;
      vec3 base = vCol.rgb * (0.62 + 0.42 * g1 + 0.36 * g2);
      float ao = 1.0;
      vec3 nn = n;
      if (top > 0.5) {
        vec4 e = (1.0 - smoothstep(0.0, 0.12, dist)) * near;
        vec3 tx = normalize(dFdx(vWorld) * dFdy(cu.y) - dFdy(vWorld) * dFdx(cu.y) + 1e-6);
        ao *= 1.0 - 0.2 * max(max(e.x, e.y), max(e.z, e.w));
        nn = normalize(n + tx * (e.y - e.x) * 0.4);
      #if RT == 0
        if (uNear > 0.02) {
          float r0 = length(vWorld) - uR;
          float o = 0.0;
          vec3 a1 = normalize(cross(up, vec3(0.31, 0.2, 0.93)));
          vec3 a2 = cross(up, a1);
          for (int i = 0; i < 6; i++) {
            float an = float(i) * 1.0472;
            vec3 dd = a1 * cos(an) + a2 * sin(an);
            o += clamp((hDir(uInvRot * (vWorld + dd * 0.75)) - r0) / 0.75, 0.0, 1.2) + clamp((hDir(uInvRot * (vWorld + dd * 2.6)) - r0) / 2.6, 0.0, 1.2);
          }
          ao *= mix(1.0, 1.0 / (1.0 + o * 0.42), uNear);
        }
      #endif
      } else {
        float r0 = length(vWorld) - uR;
        ao = 0.5 + 0.5 * smoothstep(-2.0, 1.0, r0);
        float st = N3(vec3(loc.xz * 0.12, r0 * 1.3)).g;
        base = mix(base, mix(vec3(0.16, 0.085, 0.045), vec3(0.11, 0.095, 0.085), smoothstep(0.4, 0.65, st)) * (0.7 + 0.6 * st), 0.35 + 0.6 * clamp((1.0 - r0) * 0.8, 0.0, 1.0));
      }
      float ash = N3(loc * 0.7).r;
      base = mix(base, mix(vec3(0.010, 0.009, 0.008), vec3(0.06, 0.054, 0.05), smoothstep(0.55, 0.85, ash)), clamp(vScorch * 1.5 - (1.0 - ash) * 0.3, 0.0, 0.95));

      // molhado e quedas d'água
      if (uSimW.w > 0.5 && up.y > 0.8) {
        float sk;
        vec2 sxz = up.xz * uR;
        if (top > 0.5) base *= 1.0 - 0.5 * smoothstep(0.0, 0.012, simAt(sxz, true, sk).g) * step(0.001, uSimW.w);
        else {
          vec2 ho = normalize(n.xz + 1e-5);
          float fall = smoothstep(0.02, 0.10, simAt(sxz - ho * 0.16, true, sk).g) * sk;
          if (fall > 0.01) {
            float r0 = length(vWorld) - uR, u = dot(vWorld.xz, vec2(-ho.y, ho.x));
            float f1 = N3(vec3(u * 0.55, r0 * 0.10 + uTime * 0.30, 0.3)).r, f2 = N3(vec3(u * 2.1, r0 * 0.28 + uTime * 0.85, 0.7)).g;
            base = mix(base * (1.0 - 0.45 * fall), vec3(0.60, 0.68, 0.70) * (0.7 + 0.6 * f2), smoothstep(0.86 - 0.62 * fall, 1.05 - 0.45 * fall, f1 * 0.6 + f2 * 0.55 + 0.12));
          }
        }
      }

      float gate = topGate(vWorld);
      float cl = cloudCover(normalize(uInvRot * (up + uKeyDir * 0.03)));
      float ndl = max(dot(nn, uKeyDir), 0.0);
      float sh = (1.0 - cl * 0.6 * (1.0 - uNear * 0.6)) * bodySh(vWorld);
    #if RT > 0
      vec4 gi = giAt(n, distance(vWorld, cameraPosition));
      sh *= gi.a;
      if (ndl > 0.0 && uNear > 0.02) sh *= mix(1.0, shadowRay(vWorld + n * 0.03, sunJit(vec2(ignT(gl_FragCoord.xy), ignT(gl_FragCoord.yx + 31.7)), 0.02), 30.0, SHADOW_STEPS), uNear);
      vec3 col = base * (gi.rgb * mix(1.0, ao, 0.6) + uKeyCol * ndl * sh * day * uDim);
    #else
      vec3 diff;
      vec3 spec;
      sceneLights(vWorld, nn, V, 40.0, diff, spec);
      if (ndl > 0.0) sh *= reliefShadow(vWorld, n);
      vec3 col = base * ((uAmbient * ao * (0.10 + 0.9 * day) + uKeyCol * ndl * sh * day) * uDim + diff * 0.2) + spec * 0.012;
    #endif
      if (top > 0.5) {
        float wl = mix(0.13, 0.3, smoothstep(0.05, 0.5, px));
        vec4 on = (1.0 - smoothstep(wl * 0.45, wl, dist)) * step(0.5, vEdge) * (1.0 - step(1.5, vEdge));
        float bState = max(max(on.x, on.y), max(on.z, on.w));
        col = mix(col, vec3(0.9, 0.88, 0.8) * (0.05 + 0.30 * day) , bState * 0.38 * (1.0 - vScorch) * uLines);
        float city = cityDots(loc, vCol.a, px * 1.4) * max(uNight, 1.0 - smoothstep(-0.05, 0.22, dot(up, uKeyDir)));
        col += vec3(1.0, 0.56, 0.2) * city * (1.0 - vScorch) * (1.0 - cl * 0.7) * uDim * 1.6;
      }
      float hov = 1.0 - step(0.5, abs(vState - uHover));
      float sel = 1.0 - step(0.5, abs(vState - uSel));
      col += uHoverCol * (hov * 0.4 + sel * 0.16) * (0.4 + 0.6 * top) * (0.3 + 0.7 * day);
      col += groundFx(vWorld.xz) * (0.45 + 0.4 * top) * gate * (0.35 + 0.65 * min(base * 5.0, vec3(1.0))) * ao;
      col += markerFx(vWorld.xz) * top * gate;
      col = haze(col, up, V, day);
      gl_FragColor = vec4(col, 1.0);
    }
  `;

  const OCEAN_VERT = /* glsl */ `
    invariant gl_Position;
    varying vec3 vWorld;
    varying vec3 vLocal;
    varying vec3 vNormal;
    void main() {
      vec4 w = modelMatrix * vec4(position, 1.0);
      vWorld = w.xyz;
      vLocal = position;
      vNormal = normalize(mat3(modelMatrix) * normal);
      gl_Position = projectionMatrix * viewMatrix * w;
    }
  `;

  // remendo em volta do topo: segue o nível da água simulada
  const PATCH_VERT = () => B.SIM_GLSL + B.OCEAN_V + /* glsl */ `
    invariant gl_Position;
    uniform float uR;
    uniform mat3 uInvRot;
    varying vec3 vWorld;
    varying vec3 vLocal;
    varying vec3 vNormal;
    void main() {
      vec2 xz = position.xz;
      vec3 up = vec3(xz.x, sqrt(max(uR * uR - dot(xz, xz), 1.0)), xz.y) / uR;
      float sk;
    #ifdef FLOOD
      vec4 sm = simAt(xz, true, sk);
    #else
      vec4 sm = simAt(xz, false, sk);
    #endif
      float lv = sm.r * sk + seaDisp(xz, distance(up * uR, cameraPosition)).y * 0.7 * sk * clamp(sm.g * 0.7, 0.0, 1.0);
      vWorld = up * (uR + lv);
      vLocal = uInvRot * up * uR;
      vNormal = up;
      gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
    }
  `;
  // quem desenha o quê: esfera (longe), remendo (mar perto) ou enchente (água sobre a terra)
  const WHERE = /* glsl */ `
    bool inPatch(vec3 up) {
      if (uSimW.w < 0.5 || up.y < 0.5) return false;
      vec2 uv = (up.xz * uR - uSimW.xy) * uSimW.z;
      vec2 e = min(uv, 1.0 - uv);
      return min(e.x, e.y) > 0.012;
    }
    bool waterHere(vec3 up, vec3 d, out bool land, out vec4 sm, out float sk) {
      land = hDir(d) > -50.0;
      sk = 0.0; sm = vec4(0.0, 1.0, 0.0, 0.0);
    #ifdef PATCH
      if (!inPatch(up)) return false;
      sm = simAt(up.xz * uR, land, sk);
      #ifdef FLOOD
        return land && sk > 0.0 && sm.g > 0.022;
      #else
        return !land;
      #endif
    #else
      return !land && !inPatch(up);
    #endif
    }
  `;
  const OCEAN_PRE = () => B.SIM_GLSL + B.RT_PLANET_GLSL + WHERE + /* glsl */ `
    varying vec3 vLocal;
    varying vec3 vNormal;
    void main() { bool l; vec4 s; float k; if (!waterHere(normalize(vNormal), normalize(vLocal), l, s, k)) discard; gl_FragColor = vec4(1.0); }
  `;
  const BED_FRAG = () => B.RT_PLANET_GLSL + /* glsl */ `
    uniform vec4 uW;
    vec3 dirAt(vec2 p) { return uInvRot * normalize(vec3(p.x, sqrt(max(uR * uR - dot(p, p), 1.0)), p.y)); }
    void main() {
      vec2 xz = uW.xy + gl_FragCoord.xy * uW.z;
      float h = hDir(dirAt(xz));
      if (h > -50.0) { gl_FragColor = vec4(h, 1.0, 0.0, 1.0); return; }
      float s = 0.0;
      for (int i = 0; i < 10; i++) {
        float a = float(i) * 0.6283;
        vec2 q = vec2(cos(a), sin(a));
        s += step(-50.0, hDir(dirAt(xz + q * 1.1))) + step(-50.0, hDir(dirAt(xz + q * 2.6))) * 0.6;
      }
      gl_FragColor = vec4(-mix(2.4, 0.55, smoothstep(0.0, 0.75, s / 9.0)), 0.0, 0.0, 1.0);
    }
  `;
  // mar: as mesmas ondas da FFT perto da câmera, reflexo traçado e profundidade junto à costa
  const OCEAN_FRAG = () => B.SCENE_GLSL + B.RT_PLANET_GLSL + B.RT_COMMON_GLSL + B.GI_READ_GLSL + PLANET_GLSL + B.OCEAN_F + B.SIM_GLSL + WHERE + /* glsl */ `
    uniform sampler2D uRefl;
    varying vec3 vWorld;
    varying vec3 vLocal;
    varying vec3 vNormal;

    void main() {
      vec3 up = normalize(vNormal);
      float fd = distance(cameraPosition, vWorld);
      vec3 V = (cameraPosition - vWorld) / fd;
      vec3 d = normalize(vLocal);
      bool onLand; vec4 sm; float sk;
      if (!waterHere(up, d, onLand, sm, sk)) discard;
      vec2 sxz = up.xz * uR;
      vec3 ro = up * (max(length(vWorld), uR) + 0.03);
      float day = smoothstep(-0.12, 0.35, dot(up, uKeyDir));
      float gate = topGate(vWorld);
      // raso: quanto há de terra em volta
      vec3 a1 = normalize(cross(d, vec3(0.31, 0.2, 0.93)));
      vec3 a2 = cross(d, a1);
      float shelf = 0.0;
      float js = ignT(gl_FragCoord.xy) * 1.0472;
      for (int i = 0; i < 6; i++) {
        float an = float(i) * 1.0472 + js;
        vec3 dd = a1 * cos(an) + a2 * sin(an);
        shelf += step(-50.0, hDir(d + dd * 0.012)) + step(-50.0, hDir(d + dd * 0.026)) * 0.7 + step(-50.0, hDir(d + dd * 0.045)) * 0.45;
      }
      shelf = clamp(shelf / 7.5, 0.0, 1.0);
      // quanto desta água corre sobre a terra: muda aos poucos na beirada, sem recortar os blocos
      float lf = onLand ? 1.0 : 0.0;
      if (sk > 0.0) {
        float sum = 0.0;
        for (int i = 0; i < 6; i++) {
          float an = float(i) * 1.0472 + js, q = 0.30 + 0.75 * fract(js * 7.3 + float(i) * 0.618);
          sum += smoothstep(0.08, 0.45, textureLod(uSimL, (sxz + vec2(cos(an), sin(an)) * q - uSimW.xy) * uSimW.z, 0.0).b);
        }
        lf = mix(lf, sum / 6.0, (onLand ? smoothstep(0.12, 0.5, sm.g) : 1.0) * sk);
      }
      float mud = lf * (0.72 + 0.25 * smoothstep(0.1, 1.5, sm.a * sk)) * mix(0.3, 1.0, smoothstep(uR + 0.3, uR + 0.7, length(vWorld)));
      mud *= mix(1.0, 0.25, smoothstep(0.5, 2.0, sm.g * sk));
      vec4 sl = seaSlope(vWorld.xz) * gate * mix(1.0, clamp(sm.g * 0.8, 0.2, 1.0), sk);
      sl.w += 0.035 * mud * mud;
      vec2 g = sl.xy;
      if (sk > 0.0) g += simGrad(sxz, onLand, 0.2) * sk;
      if (sk < 1.0) for (int i = 0; i < NL; i++) {
        vec4 w = uWave[i];
        if (w.w > 0.0) {
          vec2 q = vWorld.xz - w.xy;
          float r = max(length(q), 1e-3);
          float x = (r - w.z) / max(uWaveWidth[i], 1e-3);
          g += q / r * (-2.0 * x) * exp(-x * x) / max(uWaveWidth[i], 0.2) * min(w.w, 2.5) * 0.10 * gate * (1.0 - sk);
        }
      }
      vec3 q = vLocal * 0.11;
      vec3 tm = vec3(uTime * 0.006);
      float w0 = N3(q + tm).g;
      vec3 b = (a1 * (N3(q + tm + a1 * 0.03).g - w0) + a2 * (N3(q + tm + a2 * 0.03).g - w0)) * 0.5 * (1.0 - gate);
      vec3 n = normalize(up - vec3(g.x, 0.0, g.y) - b * uInvRot);
      if (dot(n, V) < 0.02) n = normalize(n + V * (0.04 - dot(n, V)));

      float cl = cloudCover(normalize(uInvRot * (up + uKeyDir * 0.03)));
      float sh = (1.0 - cl * 0.6 * (1.0 - uNear * 0.6)) * bodySh(vWorld);
      vec3 skyW = uAmbient * (0.08 + 0.92 * day) * uDim;
      vec3 sunW = uKeyCol * max(dot(up, uKeyDir), 0.0) * uDim;
    #if RT > 0
      vec4 gi = giAt(up, fd);
      sh *= gi.a;
      if (uNear > 0.02 && day > 0.0) sh *= mix(1.0, shadowRay(ro, uKeyDir, 24.0, SHADOW_STEPS), uNear);
      vec3 fire = max(gi.rgb - uAmbient * (0.10 + 0.9 * day) * uDim, 0.0);
    #else
      vec3 diff; vec3 s0;
      sceneLights(vWorld, n, V, 60.0, diff, s0);
      vec3 fire = diff * 0.2;
    #endif
      float depth = mix(5.0, 0.12, pow(shelf, 0.7));
      if (sk > 0.0) depth = onLand ? sm.g : depth * mix(1.0, clamp(sm.g / max(sm.g - sm.r, 0.3), 0.0, 1.5), sk) + max(sm.r, 0.0) * sk;
      vec3 ext = mix(vec3(1.25, 0.30, 0.20) * 1.5, vec3(1.9, 2.3, 3.0), mud);
      vec3 sand = mix(vec3(0.32, 0.26, 0.17), vec3(0.09, 0.115, 0.07), smoothstep(0.42, 0.62, N3(vLocal * 0.16).g));
      vec3 scat = mix(vec3(0.0035, 0.019, 0.042), vec3(0.010, 0.060, 0.066), clamp(shelf * 0.8 + uSea * 0.08, 0.0, 1.0)) * (0.8 + 0.5 * N3(vLocal * 0.02).g);
      if (onLand) { vec4 al4 = texelFetch(uAlbTex, cellDir(d), 0); sand = mix(al4.rgb * al4.rgb * 0.8, vec3(0.05, 0.036, 0.024), 0.35 + 0.6 * al4.a); }
      scat = mix(scat, vec3(0.052, 0.034, 0.017), mud);
      vec3 inL = sunW * (0.30 + 0.70 * sh) * 1.15 + skyW * 1.2 + fire * 1.2;
      vec3 col = sand * (sunW * sh + skyW + fire) * exp(-ext * depth * 2.0) + scat * inL * (1.0 - exp(-ext.gbb * depth * 1.3));

      vec3 R = reflect(-V, n);
      float ru = dot(R, up);
      if (ru < 0.02) R = normalize(R + up * (0.02 - ru));
      vec3 rc = vec3(0.10, 0.24, 0.5) * day * (0.4 + 0.6 * uDim) * (0.25 + 0.75 * pow(1.0 - max(dot(R, up), 0.0), 3.0));
    #if RT > 0
      float t; vec3 hn; ivec2 hc;
      if (uNear > 0.05 && trace(ro, R, 40.0, REFL_STEPS, t, hn, hc)) rc = mix(rc, shadeHit(vWorld + R * t, hn, hc, 0), uNear);
      vec2 suv = gl_FragCoord.xy * uGIK / vec2(textureSize(uGI, 0));
      vec4 vr = texture2D(uRefl, clamp(suv + (n - up).xz * vec2(0.10, 0.16), 0.002, 0.998));
      rc = rc * (1.0 - vr.a) + vr.rgb;
    #endif
      float rough = sqrt(clamp(sl.w * 0.55 + 0.0006, 0.0, 0.25));
      float F = 0.02 + 0.98 * pow(1.0 - max(dot(n, V), 0.0), 5.0) / (1.0 + rough * 6.0);
      col = mix(col, rc, clamp(F, 0.0, 0.9));
      float al = clamp(sqrt(mix(0.016, 0.0009, gate) + sl.w * 0.85), 0.03, 0.5);
      vec3 H = normalize(uKeyDir + V);
      col += uKeyCol * 3.14159 * min(ggx(n, H, V, uKeyDir, al), 40.0) * (0.02 + 0.98 * pow(1.0 - max(dot(V, H), 0.0), 5.0)) * sh * day * uDim;
      for (int i = 0; i < NL; i++) {
        float m = max(uLightCol[i].x, max(uLightCol[i].y, uLightCol[i].z));
        if (m < 0.05) continue;
        vec3 L = uLightPos[i] - vWorld;
        float l = length(L);
        L /= l;
        float qq = l / max(uLightRange[i], 1e-3);
        vec3 h2 = normalize(L + V);
        col += uLightCol[i] / (1.0 + qq * qq) * min(ggx(n, h2, V, L, clamp(al + uLightRange[i] * 0.05 / l, 0.03, 0.6)), 12.0) * (0.02 + 0.98 * pow(1.0 - max(dot(V, h2), 0.0), 5.0)) * 0.8;
      }
      float tex = N3(vWorld * 0.42).r * 0.55 + N3(vWorld * 1.35).b * 0.45;
      float foam = smoothstep(0.30, 0.72, sl.z * 1.25 + tex - 0.62) * smoothstep(0.02, 0.25, sl.z);
      float sf = pow(sm.b, 1.25) * sk;
      float lace = N3(vWorld * 0.27).r * 0.5 + N3(vWorld * 0.60 + uTime * 0.02).b * 0.38 + tex * 0.12;
      sf = smoothstep(1.02 - sf * 0.84, 1.34 - sf * 0.74, lace + 0.24 * sf) * (0.35 + 0.6 * sf);
      float surf = (1.0 - lf) * smoothstep(0.62, 1.0, shelf + 0.05 * sin(uTime * 0.55 + tex * 14.0)) * smoothstep(0.50, 0.68, tex) * mix(0.7, 0.4, sk) * uNear;
      foam = clamp(foam * (1.0 - lf) + surf + sf, 0.0, 1.0);
      col = mix(col, vec3(0.70, 0.76, 0.78) * (skyW + uKeyCol * uDim * day * (0.18 + 0.82 * max(dot(n, uKeyDir), 0.0)) * sh + fire) * (0.55 + 0.62 * lace) * mix(vec3(1.0), vec3(0.80, 0.68, 0.52), mud * 0.7), foam * 0.85);
      col += groundFx(vWorld.xz) * (0.05 + 0.35 * F + 0.18 * shelf + 0.3 * foam) * gate;
      col += markerFx(vWorld.xz) * gate;
      col = haze(col, up, V, day);
      gl_FragColor = vec4(col, 1.0);
    }
  `;

  // nuvens: uma casca fina que some quando a câmera desce
  const CLOUD_FRAG = () => B.SCENE_GLSL + B.RT_PLANET_GLSL + PLANET_GLSL + /* glsl */ `
    varying vec3 vWorld;
    varying vec3 vLocal;
    varying vec3 vNormal;
    void main() {
      vec3 up = normalize(vNormal);
      vec3 d = normalize(uInvRot * vWorld);
      float c = cloudCover(d);
      if (c * uCloudA < 0.004) discard;
      vec3 V = normalize(cameraPosition - vWorld);
      float day = smoothstep(-0.12, 0.35, dot(up, uKeyDir));
      // volume falso: compara a cobertura um pouco adiante na direção do sol
      float c2 = cloudCover(normalize(d + uInvRot * uKeyDir * 0.022));
      float lit = clamp(0.72 + (c - c2) * 1.5, 0.25, 1.35);
      vec3 col = vec3(0.86) * (uKeyCol * max(dot(up, uKeyDir) * 0.85 + 0.12, 0.0) * lit * 0.62 + uAmbient * (0.05 + 0.6 * day)) * uDim;
      vec3 diff;
      vec3 spec;
      sceneLights(vWorld, up, V, 10.0, diff, spec);
      col += diff * 0.15;
      col = haze(col, up, V, day);
      float a = c * uCloudA * 0.94;
      gl_FragColor = vec4(col * a, a);
    }
  `;

  const ATM_VERT = /* glsl */ `
    varying vec3 vN;
    varying vec3 vWorld;
    void main() {
      vec4 w = modelMatrix * vec4(position, 1.0);
      vWorld = w.xyz;
      vN = normalize(mat3(modelMatrix) * normal);
      gl_Position = projectionMatrix * viewMatrix * w;
    }
  `;
  // atmosfera: brilho calculado pela altura mínima do raio em relação ao planeta
  const ATM_FRAG = /* glsl */ `
    uniform vec3 uKeyDir;
    uniform vec3 uKeyCol;
    uniform float uDim;
    uniform float uR;
    varying vec3 vN;
    varying vec3 vWorld;
    void main() {
      vec3 rd = normalize(vWorld - cameraPosition);
      float tc = -dot(cameraPosition, rd);
      vec3 c = cameraPosition + rd * max(tc, 0.0);
      float h = length(c) - uR;
      float dens = exp(-max(h, 0.0) / (uR * 0.030));
      vec3 cn = normalize(c);
      float s = dot(cn, uKeyDir);
      float day = smoothstep(-0.32, 0.28, s);
      float edge = smoothstep(-0.30, 0.0, s) * (1.0 - smoothstep(0.0, 0.35, s));
      vec3 col = mix(vec3(0.09, 0.27, 0.72), vec3(0.95, 0.38, 0.12), edge * 0.65) * day;
      col += vec3(1.0, 0.8, 0.55) * pow(max(dot(rd, uKeyDir), 0.0), 24.0) * 0.6;
      float lum = 0.25 + 0.3 * dot(uKeyCol, vec3(0.33));
      gl_FragColor = vec4(col * dens * 1.25 * lum * (0.3 + 0.7 * uDim), 0.0);
    }
  `;

  // ruído de valor 3D simples para o relevo
  function hash3(x, y, z) {
    const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
    return s - Math.floor(s);
  }
  function vnoise3(x, y, z) {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    const xf = x - xi, yf = y - yi, zf = z - zi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
    let r = 0;
    for (let k = 0; k < 8; k++) {
      const dx = k & 1, dy = (k >> 1) & 1, dz = (k >> 2) & 1;
      r += hash3(xi + dx, yi + dy, zi + dz) * (dx ? u : 1 - u) * (dy ? v : 1 - v) * (dz ? w : 1 - w);
    }
    return r;
  }
  function fbm3(x, y, z) {
    let s = 0, a = 0.5, f = 1, n = 0;
    for (let o = 0; o < 4; o++) {
      s += a * vnoise3(x * f, y * f, z * f);
      n += a;
      a *= 0.5;
      f *= 2;
    }
    return s / n;
  }

  class VoxelPlanet {
    constructor(index, sceneU, opts = {}) {
      this.u = sceneU;
      this.R = opts.R || 70;
      this.N = opts.n || 192;
      this.gfx = opts.gfx;
      this.sea = opts.sea;
      this.rt = 0;
      this.FLOOR = 14;   // as colunas descem até R - 14: dá para cavar abaixo do mar
      this.DEEP = -12;   // fundo máximo de uma cratera (relativo ao nível do mar)
      this.history = [];
      this.root = new THREE.Group();     // não gira: atmosfera e blocos voadores
      this.group = new THREE.Group();    // gira: terra e mar
      this.root.add(this.group);
      this._m = new THREE.Matrix4();
      this._q = new THREE.Quaternion();
      this._qi = new THREE.Quaternion();
      this._p = new THREE.Vector3();
      this._s = new THREE.Vector3();
      this._d = new THREE.Vector3();
      this._col = new THREE.Color();
      this.turn = null;
      this.settled = 1;
      this.index = index;
      this.stateBase = index.stateBase;
      this._buildLand();
      this._buildOcean();
      this._buildClouds();
      this._buildAtmosphere();
      this._buildDebris(opts.debris || 1600);
      this.root.visible = false;
    }

    region(id) { return this.index.region(id); }

    /** id da região na direção local d (ou -1 = mar) */
    _sample(d) {
      return this.index.at((Math.asin(Math.max(-1, Math.min(1, d.y))) * 180) / Math.PI, (Math.atan2(d.z, -d.x) * 180) / Math.PI);
    }

    // ------------------------------------------------------------ esfera-cubo
    /** direção local (unitária) do centro da célula (f, i, j); i/j podem sair da face (vizinhas) */
    dirOf(f, i, j, out = new THREE.Vector3()) {
      const N = this.N;
      const a = -1 + ((i + 0.5) * 2) / N;
      const b = -1 + ((j + 0.5) * 2) / N;
      const [n, u, v] = FACES[f];
      return out.copy(n).addScaledVector(u, Math.tan(a * Q4)).addScaledVector(v, Math.tan(b * Q4)).normalize();
    }

    /** célula (f, i, j) da direção local d */
    cellOf(d) {
      const ax = Math.abs(d.x), ay = Math.abs(d.y), az = Math.abs(d.z);
      let f;
      if (ax >= ay && ax >= az) f = d.x > 0 ? 0 : 1;
      else if (ay >= az) f = d.y > 0 ? 2 : 3;
      else f = d.z > 0 ? 4 : 5;
      const [n, u, v] = FACES[f];
      const k = 1 / d.dot(n);
      const a = Math.atan(d.dot(u) * k) / Q4;
      const b = Math.atan(d.dot(v) * k) / Q4;
      const N = this.N;
      const i = Math.min(N - 1, Math.max(0, Math.floor(((a + 1) / 2) * N)));
      const j = Math.min(N - 1, Math.max(0, Math.floor(((b + 1) / 2) * N)));
      return (f * N + j) * N + i;
    }

    _buildLand() {
      const N = this.N;
      const total = 6 * N * N;
      const regionOf = new Int16Array(total);
      const index = new Int32Array(total).fill(-1);
      const cells = [];
      const d = new THREE.Vector3();
      const e = new THREE.Vector3();
      for (let f = 0; f < 6; f++) {
        for (let j = 0; j < N; j++) {
          for (let i = 0; i < N; i++) {
            const key = (f * N + j) * N + i;
            this.dirOf(f, i, j, d);
            const id = this._sample(d);
            regionOf[key] = id;
            if (id < 0) continue;
            index[key] = cells.length;
            cells.push({ f, i, j, key, id, dir: d.clone() });
          }
        }
      }
      this.cellRegion = regionOf;
      const L = cells.length;
      const aState = new Float32Array(L);
      const aEdge = new Float32Array(L * 4);
      const aScorch = new Float32Array(L);
      const aCol = new Float32Array(L * 4);
      const bio = {};
      const top = new Float32Array(L);
      const base = new Float32Array(L);
      const dirs = new Float32Array(L * 3);
      const wid = new Float32Array(L * 2);
      const R = this.R;
      const flag = (f, i, j, id) => {
        const o = this._sample(this.dirOf(f, i, j, e));
        return o < 0 ? 2 : o !== id ? 1 : 0;
      };
      const tmp = new THREE.Vector3();
      cells.forEach((q, k) => {
        const { f, i, j, id } = q;
        aState[k] = id;
        aEdge[k * 4] = flag(f, i - 1, j, id);
        aEdge[k * 4 + 1] = flag(f, i + 1, j, id);
        aEdge[k * 4 + 2] = flag(f, i, j - 1, id);
        aEdge[k * 4 + 3] = flag(f, i, j + 1, id);
        const dd = q.dir;
        dirs.set([dd.x, dd.y, dd.z], k * 3);
        // largura real da célula nos dois eixos da face
        const du = this.dirOf(f, i + 0.5, j, e).distanceTo(this.dirOf(f, i - 0.5, j, tmp)) * R;
        const dv = this.dirOf(f, i, j + 0.5, e).distanceTo(this.dirOf(f, i, j - 0.5, tmp)) * R;
        wid[k * 2] = du * 1.03;
        wid[k * 2 + 1] = dv * 1.03;
        const lat = (Math.asin(Math.max(-1, Math.min(1, dd.y))) * 180) / Math.PI;
        const lon = (Math.atan2(dd.z, -dd.x) * 180) / Math.PI;
        B.biome(lat, lon, bio);
        const nz = fbm3(dd.x * 3.2 + 10, dd.y * 3.2 + 10, dd.z * 3.2 + 10);
        const h = 0.8 + Math.round((Math.max(0, nz - 0.45) * 0.9 + bio.h * 0.85) / 0.2) * 0.2;
        base[k] = h;
        top[k] = h;
        const jit = 0.86 + 0.28 * hash3(q.key, 1.3, 2.9);
        const cn = fbm3(dd.x * 9 + 4, dd.y * 9 + 4, dd.z * 9 + 4);
        const coast = aEdge[k * 4] > 1 || aEdge[k * 4 + 1] > 1 || aEdge[k * 4 + 2] > 1 || aEdge[k * 4 + 3] > 1 ? 0.1 : 0;
        aCol.set([bio.r * jit, bio.g * jit, bio.b * jit, bio.city * Math.min(1, Math.max(0, (cn + coast - 0.56) * 5.0))], k * 4);
      });
      const box = new THREE.BoxGeometry(1, 1, 1);
      box.translate(0, 0.5, 0);
      box.setAttribute('aState', new THREE.InstancedBufferAttribute(aState, 1));
      box.setAttribute('aEdge', new THREE.InstancedBufferAttribute(aEdge, 4));
      box.setAttribute('aCol', new THREE.InstancedBufferAttribute(aCol, 4));
      const scorchAttr = new THREE.InstancedBufferAttribute(aScorch, 1);
      scorchAttr.setUsage(THREE.DynamicDrawUsage);
      box.setAttribute('aScorch', scorchAttr);
      this.keys = new Int32Array(L);
      cells.forEach((q, k) => { this.keys[k] = q.key; });
      const hd = new Float32Array(total).fill(-99);
      this.heightTex = new THREE.DataTexture(hd, N, 6 * N, THREE.RedFormat, THREE.FloatType);
      this.heightTex.magFilter = this.heightTex.minFilter = THREE.NearestFilter;
      const ad = new Uint8Array(total * 4);
      cells.forEach((q, k) => { for (let c = 0; c < 3; c++) ad[q.key * 4 + c] = Math.min(255, Math.sqrt(aCol[k * 4 + c] * 0.93) * 255); });
      this.albTex = new THREE.DataTexture(ad, N, 6 * N, THREE.RGBAFormat);
      this.albTex.magFilter = this.albTex.minFilter = THREE.NearestFilter;
      this.pu = { uR: { value: R }, uN: { value: N }, uNear: { value: 0 }, uInvRot: { value: new THREE.Matrix3() }, uHeight: { value: this.heightTex }, uAlbTex: { value: this.albTex }, uSimP: { value: null }, uSimL: { value: null }, uSimW: { value: new THREE.Vector4(0, 0, 1, 0) } };
      this.defs = { RT: 0, SH_STEPS: 7, SH_GROW: 1.7, SHADOW_STEPS: 16, REFL_STEPS: 16 };
      const lo = this.gfx.light.out;
      this.landU = Object.assign({}, this.u, this.pu, lo, {
        uHover: { value: -9 },
        uSel: { value: -9 },
        uHoverCol: { value: lin('#5fd8c6', 0.22) },
      });
      const mat = new THREE.ShaderMaterial({ uniforms: this.landU, vertexShader: LAND_VERT, fragmentShader: LAND_FRAG(), defines: { ...this.defs } });
      this.land = new THREE.InstancedMesh(box, mat, L);
      this.land.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.land.frustumCulled = false;
      this.vox = { index, cells: L, dirs, wid, top, base, scorch: aScorch, scorchAttr, col: aCol, blasts: [] };
      this._writeColumns(null);
      B.parts.depthPrepass(this.land);
      this.group.add(this.land);
    }

    _writeColumns(list) {
      if (this.water) this.water.bedDirty = true;
      const v = this.vox;
      const m = this._m;
      const R = this.R;
      const floor = R - this.FLOOR;
      const X = this._p;
      const Y = this._d;
      const Z = this._s;
      const n = list ? list.length : v.cells;
      for (let t = 0; t < n; t++) {
        const k = list ? list[t] : t;
        Y.set(v.dirs[k * 3], v.dirs[k * 3 + 1], v.dirs[k * 3 + 2]);
        // eixo tangente estável: projeta um eixo do mundo que não seja quase paralelo
        if (Math.abs(Y.y) < 0.9) X.set(0, 1, 0); else X.set(1, 0, 0);
        X.cross(Y).normalize();
        Z.crossVectors(X, Y);
        const h = Math.max(0.05, R + v.top[k] - floor);
        m.makeBasis(X.multiplyScalar(v.wid[k * 2]), Y.clone().multiplyScalar(h), Z.multiplyScalar(v.wid[k * 2 + 1]));
        m.setPosition(Y.x * floor, Y.y * floor, Y.z * floor);
        this.land.setMatrixAt(k, m);
      }
      const hd = this.heightTex.image.data, ad = this.albTex.image.data;
      for (let t = 0; t < n; t++) {
        const k = list ? list[t] : t;
        hd[this.keys[k]] = v.top[k];
        ad[this.keys[k] * 4 + 3] = Math.min(255, v.scorch[k] * 255);
      }
      this._upload(list);
    }

    /** manda para a placa só as fileiras e o retângulo que mudaram (o raio cava várias vezes por segundo) */
    _upload(list) {
      const N = this.N, v = this.vox, im = this.land.instanceMatrix, sa = v.scorchAttr;
      const span = (a, b) => { im.addUpdateRange(a * 16, (b - a + 1) * 16); sa.addUpdateRange(a, b - a + 1); };
      im.needsUpdate = sa.needsUpdate = true;
      if (!list || list.length > v.cells * 0.3 || im.updateRanges.length > 300) {
        im.clearUpdateRanges(); sa.clearUpdateRanges();
        span(0, v.cells - 1);
        this.heightTex.needsUpdate = this.albTex.needsUpdate = true;
        return;
      }
      if (!list.length) return;
      const ids = Int32Array.from(list).sort();
      let a = ids[0], b = a;
      for (const k of ids) { if (k - b > N * 2) { span(a, b); a = k; } b = k; }
      span(a, b);
      const box = [];
      for (const k of ids) {
        const key = this.keys[k], x = key % N, y = (key / N) | 0, f = (y / N) | 0, q = box[f];
        if (!q) box[f] = [x, y, x, y];
        else { if (x < q[0]) q[0] = x; if (y < q[1]) q[1] = y; if (x > q[2]) q[2] = x; if (y > q[3]) q[3] = y; }
      }
      for (const q of box) if (q) { this._send(this.heightTex, q); this._send(this.albTex, q); }
    }
    _send(t, [x0, y0, x1, y1]) {
      const R = this.gfx.r, gl = R.getContext(), P = R.properties.get(t);
      if (!P.__webglTexture || P.__version !== t.version) { t.needsUpdate = true; return; }
      const fl = t.type === THREE.FloatType;
      R.state.activeTexture(gl.TEXTURE0);
      R.state.bindTexture(gl.TEXTURE_2D, P.__webglTexture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, t.image.width);
      gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, x0);
      gl.pixelStorei(gl.UNPACK_SKIP_ROWS, y0);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1, fl ? gl.RED : gl.RGBA, fl ? gl.FLOAT : gl.UNSIGNED_BYTE, t.image.data);
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
      gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
      gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
      R.state.unbindTexture();
    }

    _buildOcean() {
      this.oceanU = Object.assign({}, this.u, this.pu, this.gfx.light.out, this.gfx.reflU, this.sea.u);
      const seg = this.N > 150 ? 192 : 128;
      this.ocean = new THREE.Mesh(
        new THREE.SphereGeometry(this.R, seg, seg / 2),
        new THREE.ShaderMaterial({ uniforms: this.oceanU, vertexShader: OCEAN_VERT, fragmentShader: OCEAN_FRAG(), defines: { ...this.defs } }),
      );
      const pre = new THREE.Mesh(this.ocean.geometry, new THREE.ShaderMaterial({ uniforms: this.oceanU, vertexShader: OCEAN_VERT, fragmentShader: OCEAN_PRE(), colorWrite: false }));
      pre.layers.set(2);
      this.ocean.add(pre);
      this.group.add(this.ocean);
      // água simulada em volta do topo
      const dx = this.simDx = this.N > 150 ? 0.2 : 0.34;
      const g = B.oceanPatch(dx, 32, 1, 32);
      const layer = (defs) => {
        const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: this.oceanU, vertexShader: PATCH_VERT(), fragmentShader: OCEAN_FRAG(), defines: { ...this.defs, ...defs } }));
        const q = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: this.oceanU, vertexShader: PATCH_VERT(), fragmentShader: OCEAN_PRE(), colorWrite: false, defines: { ...defs } }));
        m.frustumCulled = q.frustumCulled = false;
        q.layers.set(2);
        m.add(q);
        m.visible = false;
        this.root.add(m);
        return m;
      };
      this.patch = [layer({ PATCH: 1 }), layer({ PATCH: 1, FLOOD: 1 })];
      this.water = new B.Water(this.gfx.r, this.u, this.pu, this.sea, { frag: BED_FRAG(), uniforms: this.pu }, { dx, R: this.R, spray: B.lowEnd ? 1500 : 6000 });
      this.root.add(this.water.spray);
    }
    /** a água só é simulada com o planeta parado */
    waterReady() {
      const ok = this.root.visible && this.settled >= 1 && this.water.on;
      // girou: a água de antes era de outro lugar
      const q = this.group.quaternion, w = this._wq || (this._wq = q.clone());
      if (!w.equals(q)) { w.copy(q); this.water.reset(); }
      if (!ok) { this.pu.uSimW.value.w = 0; this.water.fresh = true; this.water.spray.visible = false; }
      for (const m of this.patch) m.visible = ok;
      return ok;
    }
    isSea(x, z) {
      const R = this.R;
      this._qi.copy(this.group.quaternion).invert();
      return this.vox.index[this.cellOf(this._d.set(x, Math.sqrt(Math.max(0, R * R - x * x - z * z)), z).normalize().applyQuaternion(this._qi))] < 0;
    }

    _buildClouds() {
      this.clouds = new THREE.Mesh(
        new THREE.SphereGeometry(this.R + 5, 160, 80),
        new THREE.ShaderMaterial({
          uniforms: Object.assign({}, this.u, this.pu), vertexShader: OCEAN_VERT, fragmentShader: CLOUD_FRAG(), defines: { ...this.defs },
          transparent: true, depthWrite: false,
          blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
        }),
      );
      this.clouds.layers.set(1);
      this.clouds.renderOrder = 1;
      this.root.add(this.clouds);
    }

    /** por quadro: rotação para o shader, nuvens e sombras conforme a distância da câmera */
    sync(camera) {
      this._qi.copy(this.group.quaternion).invert();
      this._m.makeRotationFromQuaternion(this._qi);
      this.pu.uInvRot.value.setFromMatrix4(this._m);
      const alt = camera.position.length() - this.R;
      const k = Math.min(1, Math.max(0, (alt - 26) / 70));
      this.u.uCloudA.value = k * k * (3 - 2 * k);
      this.pu.uNear.value = 1 - Math.min(1, Math.max(0, (alt - 50) / 70));
    }

    _buildAtmosphere() {
      const atm = new THREE.Mesh(
        new THREE.SphereGeometry(this.R * 1.3, 96, 48),
        new THREE.ShaderMaterial({
          uniforms: { uKeyDir: this.u.uKeyDir, uKeyCol: this.u.uKeyCol, uDim: this.u.uDim, uR: this.pu.uR },
          vertexShader: ATM_VERT, fragmentShader: ATM_FRAG, side: THREE.BackSide, transparent: true, depthWrite: false,
          blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
        }),
      );
      this.root.add(atm);
    }

    _buildDebris(max) {
      this.debris = new B.parts.DebrisField(this.u, max);
      this.debrisMesh = this.debris.mesh;
      this.root.add(this.debrisMesh);
    }

    // ------------------------------------------------------------ navegação
    setVisible(v) { this.root.visible = v; }

    /** direção local sob o raio (ou null) */
    pickDir(ray, out = new THREE.Vector3()) {
      const s = new THREE.Sphere(new THREE.Vector3(), this.R + 0.6);
      if (!ray.intersectSphere(s, out)) return null;
      this._qi.copy(this.group.quaternion).invert();
      return out.normalize().applyQuaternion(this._qi);
    }

    /** descrição do ponto na direção local d */
    info(d) {
      const key = this.cellOf(d);
      const id = this.cellRegion[key];
      const lat = (Math.asin(Math.max(-1, Math.min(1, d.y))) * 180) / Math.PI;
      const lon = (Math.atan2(d.z, -d.x) * 180) / Math.PI;
      if (id < 0) return { id: -1, land: false, nome: B.oceanName(lat, lon), code: 'MAR', lat, lon };
      const r = this.region(id);
      return { id, land: true, nome: r.nome, code: r.brasil && id < this.stateBase ? 'BR' : r.code, brasil: !!r.brasil, lat, lon };
    }

    /** direção local de uma latitude/longitude */
    dirLatLon(lat, lon, out = new THREE.Vector3()) {
      const la = (lat * Math.PI) / 180;
      const lo = (lon * Math.PI) / 180;
      return out.set(-Math.cos(lo) * Math.cos(la), Math.sin(la), Math.sin(lo) * Math.cos(la));
    }

    /** ponto do mundo (na superfície) de uma direção local */
    worldPoint(d, out = new THREE.Vector3()) {
      const key = this.cellOf(d);
      const k = this.vox.index[key];
      const r = this.R + (k >= 0 ? this.vox.top[k] : 0);
      return out.copy(d).applyQuaternion(this.group.quaternion).multiplyScalar(r);
    }

    /** gira o planeta até a direção local d ficar no topo (+y). dur = 0 salta direto. */
    bringToTop(d, dur = 1.1) {
      const w = this._d.copy(d).applyQuaternion(this.group.quaternion);
      const q = new THREE.Quaternion().setFromUnitVectors(w, new THREE.Vector3(0, 1, 0)).multiply(this.group.quaternion);
      if (dur <= 0) {
        this.group.quaternion.copy(q);
        this.turn = null;
        this.settled = 1;
        return;
      }
      this.turn = { from: this.group.quaternion.clone(), to: q, t: 0, dur };
    }

    finishTurn() {
      if (!this.turn) return;
      this.group.quaternion.copy(this.turn.to);
      this.turn = null;
      this.settled = 1;
    }

    update(dt) {
      const tr = this.turn;
      if (tr) {
        tr.t += dt;
        const e = Math.min(1, tr.t / tr.dur);
        const s = e < 0.5 ? 4 * e * e * e : 1 - Math.pow(-2 * e + 2, 3) / 2;
        this.group.quaternion.slerpQuaternions(tr.from, tr.to, s);
        this.settled = e >= 1 ? 1 : 0;
        if (e >= 1) this.turn = null;
      }
    }

    /** altura (y do mundo) do chão logo abaixo de (x, z), válido perto do topo */
    groundAt(x, z) {
      const R = this.R;
      const y = Math.sqrt(Math.max(0, R * R - x * x - z * z));
      this._qi.copy(this.group.quaternion).invert();
      const d = this._d.set(x, y, z).normalize().applyQuaternion(this._qi);
      const k = this.vox.index[this.cellOf(d)];
      const r = R + (k >= 0 ? this.vox.top[k] : 0);
      return Math.sqrt(Math.max(0, r * r - x * x - z * z));
    }

    /** nível de ray tracing: 0 desligado, 1 ligado, 2 ultra */
    setRT(q) {
      if (q === this.rt) return;
      this.rt = q;
      const d = { RT: q, SHADOW_STEPS: q >= 2 ? 26 : 16, REFL_STEPS: q >= 2 ? 26 : 14 };
      for (const m of [this.land, this.ocean, ...this.patch]) { Object.assign(m.material.defines, d); m.material.needsUpdate = true; }
    }

    /** altura original do chão em (x, z) do mundo, antes das crateras (sem nada: no topo) */
    baseAt(x = 0, z = 0) {
      const R = this.R, q = x * x + z * z;
      this._qi.copy(this.group.quaternion).invert();
      const k = this.vox.index[this.cellOf(this._d.set(x, Math.sqrt(Math.max(0, R * R - q)), z).normalize().applyQuaternion(this._qi))];
      const r = R + (k >= 0 ? this.vox.base[k] : 0);
      return Math.sqrt(Math.max(0, r * r - q));
    }

    // ------------------------------------------------------------ crateras e blocos voadores
    /** Cratera em (x, z) do mundo (perto do topo). k = intensidade artística; só visual.
        opts.pull = ponto do mundo que suga os blocos; opts.instant = aplica já, sem destroços.
        Devolve a profundidade no centro, em blocos abaixo do chão original. */
    blast(x, z, k, t0, rng, opts = {}) {
      const R = this.R;
      this._qi.copy(this.group.quaternion).invert();
      const c = new THREE.Vector3(x, Math.sqrt(Math.max(0, R * R - x * x - z * z)), z).normalize().applyQuaternion(this._qi);
      return this.blastDir(c, k, t0, rng, opts);
    }

    /** colunas perto da direção c: a esfera é dividida em quadras de 16 x 16 para não olhar todas */
    _near(c, ang) {
      const v = this.vox, N = this.N;
      if (!this._quads) {
        const m = new Map();
        for (let id = 0; id < v.cells; id++) {
          const key = this.keys[id], i = key % N, j = (key / N) | 0;
          const q = (j >> 4) * 4096 + (i >> 4);
          let b = m.get(q);
          if (!b) m.set(q, (b = { ids: [], x: 0, y: 0, z: 0, a: 0 }));
          b.ids.push(id); b.x += v.dirs[id * 3]; b.y += v.dirs[id * 3 + 1]; b.z += v.dirs[id * 3 + 2];
        }
        this._quads = [...m.values()];
        for (const b of this._quads) {
          const l = Math.hypot(b.x, b.y, b.z) || 1;
          b.x /= l; b.y /= l; b.z /= l;
          for (const id of b.ids) b.a = Math.max(b.a, Math.acos(Math.min(1, b.x * v.dirs[id * 3] + b.y * v.dirs[id * 3 + 1] + b.z * v.dirs[id * 3 + 2])));
        }
      }
      const out = [];
      for (const b of this._quads) if (Math.acos(Math.max(-1, Math.min(1, b.x * c.x + b.y * c.y + b.z * c.z))) <= b.a + ang) for (const id of b.ids) out.push(id);
      return out;
    }

    /** a mesma cratera, pela direção local c (usado também para refazer as salvas) */
    blastDir(c, k, t0, rng, opts = {}) {
      if (k <= 0.02) return 0;
      const v = this.vox;
      const R = this.R;
      const BR = opts.R || (1.1 + 2.1 * k) * 1.25;
      const D = opts.D || 0.4 + 0.9 * k;
      const ang = BR / R;
      const cosMax = Math.cos(ang * 1.4);
      const cellW = (Math.PI / 2 / this.N) * R;
      const q = this.group.quaternion;
      const wp = new THREE.Vector3();
      const cw = c.clone().applyQuaternion(q).multiplyScalar(R);
      const aff = [];
      const batch = [];
      const pull = opts.pull || null;
      const spread = opts.spread || 2.5;
      const onLand = v.index[this.cellOf(c)] >= 0;
      let depth = 0;
      for (const id of this._near(c, ang * 1.4)) {
        const dx = v.dirs[id * 3], dy = v.dirs[id * 3 + 1], dz = v.dirs[id * 3 + 2];
        const dot = dx * c.x + dy * c.y + dz * c.z;
        if (dot < cosMax) continue;
        const r = Math.acos(Math.min(1, dot)) / ang;
        if (opts.raise && r >= 1) continue;
        const target = opts.raise
          ? B.parts.raiseProfile(v.top[id], r, opts.raise, v.base[id])
          : B.parts.craterProfile(v.top[id], r, D, this.DEEP, v.base[id] + 2.4);
        if (r < 0.25) depth = Math.max(depth, (v.base[id] - target) / cellW);
        const sc = opts.raise ? (r < 1 ? 0.5 + 0.4 * (1 - r) : 0) : r < 1.1 ? Math.min(1, (1.1 - r) * 1.3) : 0;
        aff.push({ id, r, from: v.top[id], to: target, scorch: Math.max(v.scorch[id], sc) });
        if (opts.instant || opts.raise) continue;
        const removed = v.top[id] - target;
        const n = Math.min(4, Math.floor(removed / (cellW * 0.9)));
        if (!n) continue;
        wp.set(dx, dy, dz).applyQuaternion(q).multiplyScalar(R + v.top[id]);
        const a0 = Math.atan2(wp.z - cw.z, wp.x - cw.x);
        for (let b = 0; b < n; b++) {
          const a = a0 + (rng() - 0.5) * 0.9;
          const out = (1.5 + rng() * 5.5) * (0.6 + 0.6 * Math.min(k, 3)) * (1.15 - r) * (opts.lift || 1);
          const d = {
            x: wp.x, y: wp.y - b * cellW, z: wp.z,
            vx: Math.cos(a) * out, vz: Math.sin(a) * out, vy: (3 + rng() * 7) * (0.6 + 0.5 * Math.min(k, 4)) * (1.2 - r) * (opts.lift || 1),
            ax: rng() - 0.5, ay: rng() - 0.5, az: rng() - 0.5, w: 3 + rng() * 10,
            size: cellW * (0.8 + rng() * 0.2), t0: t0 + r * 0.06,
            cr: b ? 0.13 : v.col[id * 4] * 1.2, cg: b ? 0.085 : v.col[id * 4 + 1] * 1.2, cb: b ? 0.055 : v.col[id * 4 + 2] * 1.2,
            heat: !opts.cold && r < 0.55 && rng() < 0.6 ? 1 - r : 0,
          };
          if (pull) { d.pull = pull; d.dur = 1.1 + rng() * 1.4; d.t0 = t0 + (1 - r) * 0.3 + rng() * spread; d.heat = 0; }
          batch.push(d);
        }
      }
      // no mar: cubos de água sobem e caem (ou são sugados)
      if (!onLand && !opts.instant && !opts.raise && !opts.noSplash) {
        const cnt = Math.round(30 + 90 * Math.min(k, 4));
        const y0 = cw.y;
        for (let b = 0; b < cnt; b++) {
          const a = rng() * Math.PI * 2;
          const rr = Math.sqrt(rng()) * BR * 0.7;
          const out = (1 + rng() * 5) * (0.6 + 0.6 * Math.min(k, 3));
          const d = {
            x: cw.x + Math.cos(a) * rr, y: y0, z: cw.z + Math.sin(a) * rr,
            vx: Math.cos(a) * out, vz: Math.sin(a) * out, vy: (4 + rng() * 9) * (0.6 + 0.5 * Math.min(k, 4)),
            ax: rng() - 0.5, ay: rng() - 0.5, az: rng() - 0.5, w: 2 + rng() * 8,
            size: cellW * (0.45 + rng() * 0.4), t0: t0 + rng() * 0.15,
            cr: 0.10, cg: 0.26, cb: 0.32, water: true,
          };
          if (pull) { d.pull = pull; d.dur = 1 + rng() * 1.5; d.t0 = t0 + rng() * spread; d.water = false; }
          batch.push(d);
        }
      }
      if (opts.instant) {
        const ids = [];
        for (const a of aff) { v.top[a.id] = a.to; v.scorch[a.id] = Math.max(v.scorch[a.id], a.scorch); ids.push(a.id); }
        if (ids.length) this._writeColumns(ids);
      } else {
        this.debris.add(batch, rng);
        if (aff.length) v.blasts.push({ t0, aff, dur: opts.dur || (pull ? spread + 1 : 0.45) });
      }
      if (aff.length) this.history.push(Object.assign({ d: [+c.x.toFixed(5), +c.y.toFixed(5), +c.z.toFixed(5)], k: +k.toFixed(3) }, B.parts.shapeOpts(opts)));
      return depth;
    }

    updateBlocks(t) {
      const v = this.vox;
      let changed = null;
      for (const bl of v.blasts) {
        const tt = t - bl.t0;
        if (bl.done || tt < 0) continue;
        const e = Math.min(1, tt / bl.dur);
        const dig = 1 - Math.pow(1 - e, 3);
        changed = changed || [];
        for (const a of bl.aff) {
          v.top[a.id] = a.from + (a.to - a.from) * dig;
          v.scorch[a.id] = Math.max(v.scorch[a.id], a.scorch * dig);
          changed.push(a.id);
        }
        if (e >= 1) bl.done = true;
      }
      if (changed) this._writeColumns(changed);
      this.debris.update(t, (px, pz) => this.groundAt(px, pz), this);
    }

    clearDebris() {
      this.debris.clear();
      const v = this.vox;
      for (const bl of v.blasts) {
        if (bl.done) continue;
        // termina a cratera na forma final
        for (const a of bl.aff) { v.top[a.id] = a.to; v.scorch[a.id] = Math.max(v.scorch[a.id], a.scorch); }
        this._writeColumns(bl.aff.map((a) => a.id));
        bl.done = true;
      }
    }

    resetBlocks() {
      const v = this.vox;
      this.clearDebris();
      v.blasts = [];
      this.history = [];
      v.top.set(v.base);
      if (this.water) this.water.reset();
      v.scorch.fill(0);
      this._writeColumns(null);
    }

    /** refaz crateras salvas (sem animação) */
    restore(list) {
      const r = () => 0.5;
      const d = new THREE.Vector3();
      for (const h of list || []) {
        if (!h || !Array.isArray(h.d) || !isFinite(h.k)) continue;
        d.set(h.d[0], h.d[1], h.d[2]);
        if (!(d.lengthSq() > 0.5)) continue;
        this.blastDir(d.normalize(), h.k, 0, r, Object.assign(B.parts.shapeOpts(h), { instant: true }));
      }
    }

    setHover(id) { this.landU.uHover.value = id; }
    setSelected(id) { this.landU.uSel.value = id; }
  }

  B.VoxelPlanet = VoxelPlanet;
})();
