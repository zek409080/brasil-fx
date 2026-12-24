/* Brasil FX — orquestração: renderizador, câmera, interface, tomadas e qualidade adaptativa. */
(function () {
  'use strict';
  const B = window.BFX || {};
  const $ = (id) => document.getElementById(id);
  const loadingEl = $('loading');
  const loadingText = $('loadingText');

  function fail(msg) {
    loadingEl.classList.remove('is-done');
    loadingEl.classList.add('is-error');
    loadingText.textContent = msg;
  }

  if (!window.THREE || !window.THREE_ADDONS || !B.WorldMap || !B.EFFECTS || !B.Particles) {
    fail('Não foi possível carregar o motor 3D. O three.js vem de cdn.jsdelivr.net: verifique a conexão com a internet e recarregue a página.');
    return;
  }
  if (!window.BRASIL_GEO || !window.MUNDO_GEO) {
    fail('Os dados do mapa não foram encontrados (js/brasil-geo.js).');
    return;
  }

  const THREE = window.THREE;
  const { OrbitControls } = window.THREE_ADDONS;
  const U = B.util;
  const { Spring, clamp, clamp01, lerp, smooth } = U;

  // ------------------------------------------------------------ dispositivo e preferências
  const coarse = matchMedia('(pointer: coarse)').matches;
  const isMobile = coarse && Math.min(screen.width, screen.height) < 900;
  B.lowEnd = isMobile;
  const prefersReduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const saved = U.store.read();
  // efeitos criados pelo usuário (guardados só neste navegador)
  const customStore = {
    key: 'brasil-fx:custom',
    read() {
      try { const a = JSON.parse(localStorage.getItem(this.key) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; }
    },
    write(list) {
      try { localStorage.setItem(this.key, JSON.stringify(list)); } catch (e) { /* sem armazenamento: vale só nesta visita */ }
    },
  };
  let customParams = customStore.read().filter((p) => p && typeof p.id === 'string');
  const BUILTIN = B.EFFECTS.length;
  function syncCustomEffects() {
    B.EFFECTS.length = BUILTIN;
    customParams.forEach((p, i) => B.EFFECTS.push(B.makeCustomEffect(Object.assign({}, p, { code: 'MEU-' + String(i + 1).padStart(2, '0') }))));
  }
  syncCustomEffects();
  const num = (v, d, a, b) => (typeof v === 'number' && isFinite(v) ? Math.min(b, Math.max(a, v)) : d);
  const settings = {
    volume: typeof saved.volume === 'number' ? clamp01(saved.volume) : 0.75,
    muted: !!saved.muted,
    reduced: typeof saved.reduced === 'boolean' ? saved.reduced : prefersReduced,
    crater: typeof saved.crater === 'boolean' ? saved.crater : true,
    missile: !!saved.missile,
    // imagem
    preset: ['auto', 'leve', 'media', 'alta', 'ultra', 'livre'].includes(saved.preset) ? saved.preset : 'auto',
    out: ['auto', '1080', '1440', '2160'].includes(saved.out) ? saved.out : 'auto',
    scale: ['auto', '0.5', '0.67', '1'].includes(saved.scale) ? saved.scale : 'auto',
    fps: [60, 120, 180].includes(saved.fps) ? saved.fps : 60,
    rt: [0, 1, 2].includes(saved.rt) ? saved.rt : isMobile ? 0 : 1,
    water: [0, 1, 2].includes(saved.water) ? saved.water : 1,
    vol: [0, 1, 2, 3].includes(saved.vol) ? saved.vol : isMobile ? 0 : 2,
    sat: num(saved.sat, 1, 0, 1.6), contrast: num(saved.contrast, 0.12, 0, 0.8), temp: num(saved.temp, 0, -1, 1), bloom: num(saved.bloom, 1, 0, 2.5),
    lensfx: saved.lensfx !== false, showFps: !!saved.showFps,
    // cena
    hour: typeof saved.hour === 'number' ? num(saved.hour, 16.7, 0, 24) : ({ dia: 10, tarde: 16.7, noite: 21.5 })[saved.time] ?? 16.7,
    clock: !!saved.clock, weather: B.WEATHER[saved.weather] ? saved.weather : 'limpo',
    sea: num(saved.sea, 0.4, 0, 1), wind: num(saved.wind, 0.35, 0, 1), windDir: num(saved.windDir, 25, 0, 360),
    smoke: num(saved.smoke, 1, 0.3, 1.8), parts: num(saved.parts, 1, 0.3, 2), lines: saved.lines !== false,
    // câmera
    shot: ['cinema', 'orbita', 'heli', 'dolly', 'rasante', 'aerea', 'topo', 'livre'].includes(saved.shot) ? saved.shot : saved.cinematic === false ? 'livre' : 'cinema',
    speed: num(saved.speed, 1, 0.1, 2), shake: num(saved.shake, 1, 0, 2), fov: num(saved.fov, 40, 20, 65),
    light: typeof saved.light === 'number' ? Math.min(2.5, Math.max(0.5, saved.light)) : 1.3,
    fx: B.EFFECTS.some((f) => f.id === saved.fx) ? saved.fx : B.EFFECTS[0].id,
  };
  const persist = () => U.store.write(settings);

  const Q = { particles: 1 };

  // ------------------------------------------------------------ renderizador
  const canvas = $('stage');
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, stencil: false, depth: true, powerPreference: 'high-performance' });
  } catch (e) {
    fail('Este navegador não conseguiu iniciar o WebGL 2. Atualize o navegador ou ative a aceleração por hardware nas configurações.');
    return;
  }
  renderer.setClearColor(new THREE.Color('#05090e'), 1);
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.setPixelRatio(1);
  B.renderer = renderer;
  const gpuName = (() => { const g = renderer.getContext(); const e = g.getExtension('WEBGL_debug_renderer_info'); return e ? String(g.getParameter(e.UNMASKED_RENDERER_WEBGL)) : ''; })();
  /** placas que seguram 4K reconstruído com folga */
  const strongGPU = B.strongGPU = !isMobile && /RTX|RX (5[67]|6[6-9]|7|9)\d|Arc|Apple M\d|GTX 1[06][78]0|Radeon VII|Quadro/i.test(gpuName);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 0.25, 2600);

  const gfx = new B.Gfx(renderer, scene, camera, { mobile: isMobile });
  B.gfx = gfx;
  const FU = gfx.F;

  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    toast('O WebGL foi reiniciado pelo navegador. Se a cena não voltar, recarregue a página.', 6000);
  });

  // ------------------------------------------------------------ controles de câmera
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 5;
  controls.maxDistance = 95;
  controls.minPolarAngle = 0.05;
  controls.maxPolarAngle = 1.5;
  controls.screenSpacePanning = false;
  controls.rotateSpeed = 0.65;
  controls.zoomSpeed = 0.9;
  controls.panSpeed = 0.8;
  controls.zoomToCursor = !coarse;
  controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
  controls.target.set(0, 0, 1.5);
  camera.position.setFromSpherical(new THREE.Spherical(130, 0.2, 0)).add(controls.target);

  const ui = {
    body: document.body,
    rack: $('rack'), rackHandle: $('rackHandle'), fxList: $('fxList'), fxIndicator: $('fxIndicator'),
    pointInfo: $('pointInfo'), btnRandom: $('btnRandom'), btnStart: $('btnStart'),
    btnPause: $('btnPause'), btnRepeat: $('btnRepeat'), btnClear: $('btnClear'),
    btnMute: $('btnMute'), volume: $('volume'), btnSettings: $('btnSettings'), settings: $('settings'),
    timelineFill: $('timelineFill'), timelineLabel: $('timelineLabel'),
    timecode: $('timecode'), takeLabel: $('takeLabel'),
    countdown: $('countdown'), leaderNum: $('leaderNum'), leaderSweep: $('leaderSweep'),
    pausedTag: $('pausedTag'), tooltip: $('tooltip'), toast: $('toast'),
    intro: $('intro'), introReduced: $('introReduced'), btnEnter: $('btnEnter'),
  };

  // ------------------------------------------------------------ estado
  const COUNT = 3;
  const audio = new B.SoundEngine();
  audio.volume = settings.volume;
  audio.muted = settings.muted;

  let tex = null;
  let map = null;
  let planet = null; // planeta em blocos (vista "Globo")
  let view = 'map';
  let stage = null;
  let weather = null;
  let sceneU = null;
  let point = null; // { x, z, state, lon, lat }
  let take = null;  // tomada em andamento
  let lastTake = null;
  let takeNo = 0;
  let phase = 'idle'; // idle | countdown | running | done
  let entered = false;
  let clock = 0;
  const markerPos = new THREE.Vector3();

  const TEAL = new THREE.Color('#45c7b5');
  const TUNG = new THREE.Color('#ffae42');
  const markerVis = new Spring(0, { stiffness: 120, damping: 18 });
  const tmpV = new THREE.Vector3();
  const tmpV2 = new THREE.Vector3();
  const UP = new THREE.Vector3(0, 1, 0);
  const beamDir = new THREE.Vector3(0, 1, 0);

  // ------------------------------------------------------------ enquadramento
  function fitRadius() {
    let aspect = camera.aspect;
    if (!isMobileLayout()) {
      const r = ui.rack.getBoundingClientRect();
      const free = Math.max(320, Math.min(window.innerWidth, r.left));
      aspect = free / window.innerHeight;
    }
    const halfV = (camera.fov * Math.PI) / 360;
    const halfH = Math.atan(Math.tan(halfV) * aspect);
    return (20.5 * (map ? map.S : 2)) / Math.sin(Math.min(halfV, halfH));
  }
  /** câmera para ver o mundo inteiro no mapa plano */
  const worldFit = () => (fitRadius() * 330) / 41 * 0.5 + 60;
  const maxDist = () => Math.max(95, fitRadius() * 1.2, worldFit() * 1.15);
  const mapHome = (time, phi = 0.74) => flyTo(tmpV2.set(0, 0, 1.5), fitRadius(), phi, 0, time);
  function mapWorld(time) {
    flyTo(tmpV2.set((map.minX + map.maxX) / 2, 0, map.pz(12)), worldFit(), 0.5, 0, time);
  }
  function takeRadius() { return camera.aspect < 0.8 ? 27 : 21; }

  // centro óptico deslocado: o mapa fica centrado na área livre (fora do painel/gaveta)
  const viewOff = {
    x: new Spring(0, { stiffness: 140, damping: 24, onUpdate: () => applyViewOffset() }),
    y: new Spring(0, { stiffness: 140, damping: 24, onUpdate: () => applyViewOffset() }),
  };
  function applyViewOffset() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (w < 2 || h < 2) return;
    camera.setViewOffset(w, h, viewOff.x.value, viewOff.y.value, w, h);
  }
  function updateViewOffsetTarget(jump) {
    const w = window.innerWidth;
    const h = window.innerHeight;
    let x = 0;
    let y = 0;
    if (isMobileLayout()) {
      const sh = Math.min(ui.rack.getBoundingClientRect().height, h * 0.7);
      y = (sh - 70) / 2;
    } else {
      const r = ui.rack.getBoundingClientRect();
      x = Math.max(0, w - r.left) / 2;
    }
    if (jump) { viewOff.x.jump(x); viewOff.y.jump(y); } else { viewOff.x.set(x); viewOff.y.set(y); }
  }

  /** resolução final da imagem, em pixels (4K = 2160 linhas) */
  function outSize(w, h) {
    const dpr = window.devicePixelRatio || 1;
    let lines = Number(settings.out);
    if (settings.out === 'auto') lines = isMobile ? Math.min(h * dpr, 1500) : autoLines || (strongGPU ? 2160 : Math.min(h * dpr, 1440));
    const k = Math.min(lines / Math.min(w, h), 4320 / Math.max(w, h) * (settings.out === 'auto' ? 1 : 1.2));
    return [Math.max(2, Math.round(w * k)), Math.max(2, Math.round(h * k))];
  }
  let autoLines = 0;
  function resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (w < 2 || h < 2) return; // aba oculta ou minimizada: mantém o tamanho anterior
    camera.aspect = w / h;
    camera.fov = settings.fov + (camera.aspect < 0.8 ? 12 : 0);
    camera.updateProjectionMatrix();
    updateViewOffsetTarget(true);
    const o = outSize(w, h);
    gfx.setSize(o[0], o[1]);
    if (view !== 'globe') controls.maxDistance = maxDist();
    placeIndicator(true);
  }

  // ------------------------------------------------------------ voo de câmera (mola criticamente amortecida)
  const sph = new THREE.Spherical();
  const fly = {
    active: false, target: new THREE.Vector3(), radius: 60, phi: 0.72, theta: null, time: 0.9,
    v: { tx: 0, ty: 0, tz: 0, r: 0, p: 0, th: 0 },
  };
  const orbit = { active: false, speed: 0.05, push: 0 };

  function smoothDamp(cur, target, vel, key, time, dt) {
    const omega = 2 / Math.max(0.0001, time);
    const x = omega * dt;
    const e = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    const change = cur - target;
    const temp = (vel[key] + omega * change) * dt;
    vel[key] = (vel[key] - omega * temp) * e;
    return target + (change + temp) * e;
  }

  function flyTo(target, radius, phi, theta = null, time = 0.9) {
    fly.active = true;
    fly.target.copy(target);
    fly.radius = clamp(radius, controls.minDistance, controls.maxDistance);
    fly.phi = clamp(phi, controls.minPolarAngle, controls.maxPolarAngle);
    fly.theta = theta;
    fly.time = time;
  }

  function updateCamera(dt) {
    if (fly.active || orbit.active) {
      sph.setFromVector3(tmpV.copy(camera.position).sub(controls.target));
      if (fly.active) {
        const t = controls.target;
        t.x = smoothDamp(t.x, fly.target.x, fly.v, 'tx', fly.time, dt);
        t.y = smoothDamp(t.y, fly.target.y, fly.v, 'ty', fly.time, dt);
        t.z = smoothDamp(t.z, fly.target.z, fly.v, 'tz', fly.time, dt);
        sph.radius = smoothDamp(sph.radius, fly.radius, fly.v, 'r', fly.time * 1.1, dt);
        sph.phi = smoothDamp(sph.phi, fly.phi, fly.v, 'p', fly.time, dt);
        if (fly.theta !== null) {
          let dth = fly.theta - sph.theta;
          dth = Math.atan2(Math.sin(dth), Math.cos(dth));
          sph.theta = smoothDamp(sph.theta, sph.theta + dth, fly.v, 'th', fly.time * 1.2, dt);
        }
        const done = t.distanceTo(fly.target) < 0.01 && Math.abs(sph.radius - fly.radius) < 0.02 && Math.abs(sph.phi - fly.phi) < 0.002;
        if (done) fly.active = false;
      }
      if (orbit.active) {
        sph.theta += orbit.speed * dt;
        if (orbit.push > 0 && !fly.active) sph.radius = Math.max(controls.minDistance + 1, sph.radius - orbit.push * dt);
      }
      sph.makeSafe();
      camera.position.setFromSpherical(sph).add(controls.target);
    }
    const t = controls.target;
    if (view === 'globe' && planet) {
      if (t.length() > planet.R + 12) t.setLength(planet.R + 12);
    } else {
      if (map) {
        t.x = clamp(t.x, map.minX, map.maxX);
        t.z = clamp(t.z, map.minZ, map.maxZ);
      }
      t.y = clamp(t.y, 0, 4);
    }
    controls.update(dt);
  }

  controls.addEventListener('start', () => {
    fly.active = false;
    orbit.active = false;
    canvas.classList.add('is-dragging');
  });
  controls.addEventListener('end', () => canvas.classList.remove('is-dragging'));

  // ------------------------------------------------------------ cartões de efeito
  function hexA(hex, a) {
    const c = new THREE.Color(hex);
    return `rgba(${Math.round(c.r * 255)}, ${Math.round(c.g * 255)}, ${Math.round(c.b * 255)}, ${a})`;
  }
  const hexToCss = (hex) => {
    const c = new THREE.Color(hex);
    return '#' + c.getHexString();
  };
  const esc = (t) => String(t).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
  let cards = [];
  function renderCards() {
    for (const c of cards) c.remove();
    cards = B.EFFECTS.map(makeCard);
  }
  function makeCard(fx, i) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'fx-card';
    b.id = 'fx-' + fx.id;
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', 'false');
    b.tabIndex = -1;
    b.dataset.fx = fx.id;
    b.style.setProperty('--sw', `radial-gradient(circle at 34% 30%, ${hexToCss(fx.swatch[0])} 0%, ${hexToCss(fx.swatch[1])} 45%, ${hexToCss(fx.swatch[2])} 100%)`);
    b.style.setProperty('--sw-glow', hexA(fx.swatch[1], 0.45));
    b.innerHTML =
      '<span class="fx-swatch" aria-hidden="true"></span>' +
      `<span class="fx-code mono">${fx.code}${i < 9 ? `<span class="fx-key"> · tecla ${i + 1}</span>` : ''}${fx.event ? '<span class="fx-tag">evento</span>' : ''}</span>` +
      `<span class="fx-name">${esc(fx.name)}</span>` +
      `<span class="fx-desc">${esc(fx.desc)}</span>`;
    b.addEventListener('click', () => selectFx(fx.id, true));
    b.addEventListener('keydown', (e) => {
      const k = e.key;
      if (k === 'ArrowDown' || k === 'ArrowRight' || k === 'ArrowUp' || k === 'ArrowLeft') {
        e.preventDefault();
        const dir = k === 'ArrowDown' || k === 'ArrowRight' ? 1 : -1;
        const next = B.EFFECTS[(i + dir + B.EFFECTS.length) % B.EFFECTS.length];
        selectFx(next.id, true);
        $('fx-' + next.id).focus();
      }
    });
    if (fx.custom) b.classList.add('is-custom');
    ui.fxList.appendChild(b);
    return b;
  }
  renderCards();

  const ind = {
    x: new Spring(0, { onUpdate: () => drawIndicator() }),
    y: new Spring(0, { onUpdate: () => drawIndicator() }),
    w: new Spring(0, { onUpdate: () => drawIndicator() }),
    h: new Spring(0, { onUpdate: () => drawIndicator() }),
    shown: false,
  };
  function drawIndicator() {
    const s = ui.fxIndicator.style;
    s.transform = `translate3d(${ind.x.value}px, ${ind.y.value}px, 0)`;
    s.width = ind.w.value + 'px';
    s.height = ind.h.value + 'px';
  }
  function placeIndicator(jump) {
    const card = $('fx-' + settings.fx);
    if (!card || !card.offsetParent) return;
    const x = card.offsetLeft;
    const y = card.offsetTop;
    const w = card.offsetWidth;
    const h = card.offsetHeight;
    if (jump || !ind.shown) {
      ind.x.jump(x); ind.y.jump(y); ind.w.jump(w); ind.h.jump(h);
      ind.shown = true;
      ui.fxIndicator.style.opacity = '1';
    } else {
      ind.x.set(x); ind.y.set(y); ind.w.set(w); ind.h.set(h);
    }
  }

  function selectFx(id, user) {
    settings.fx = id;
    persist();
    for (const c of cards) {
      const on = c.dataset.fx === id;
      c.setAttribute('aria-checked', on ? 'true' : 'false');
      c.tabIndex = on ? 0 : -1;
    }
    placeIndicator(false);
    const sel = B.EFFECTS.find((f) => f.id === id);
    $('btnEdit').hidden = !(sel && sel.custom);
    const card = $('fx-' + id);
    if (user && card && isMobileLayout()) card.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    if (user) audio.uiBlip('select');
    syncUI();
  }

  const isMobileLayout = () => window.matchMedia('(max-width: 760px)').matches;

  // ------------------------------------------------------------ avisos
  let toastTimer = 0;
  function toast(msg, ms = 2800) {
    ui.toast.textContent = msg;
    ui.toast.hidden = false;
    ui.toast.style.animation = 'none';
    void ui.toast.offsetWidth;
    ui.toast.style.animation = '';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { ui.toast.hidden = true; }, ms);
  }

  // ------------------------------------------------------------ ponto da cena
  function setPoint(x, z, state, opts = {}) {
    point = { kind: 'map', x, z, state, lon: map.lonOf(x), lat: map.latOf(z) };
    const s = map.region(state) || { nome: B.oceanName(point.lat, point.lon), code: 'MAR' };
    markerPos.set(x, map.groundAt(x, z), z);
    sceneU.uMarker.value.x = x;
    sceneU.uMarker.value.y = z;
    sceneU.uMarkSea.value = state < 0 ? 1 : 0;
    map.setSelected(state);
    if (phase !== 'running' && phase !== 'countdown') markerVis.set(1);
    ui.pointInfo.classList.add('is-set');
    ui.pointInfo.innerHTML =
      `<span class="point-name">${esc(s.nome)} <span class="mono" style="color:var(--paper-3)">${esc(s.code)}</span></span>` +
      `<span class="point-coords mono">${U.fmtLat(point.lat)} · ${U.fmtLon(point.lon)}</span>`;
    ui.pointInfo.closest('.step').classList.add('is-done');
    ui.toast.hidden = true;
    if (!opts.silent) {
      audio.uiBlip('point');
      if (!take) {
        sph.setFromVector3(tmpV.copy(camera.position).sub(controls.target));
        flyTo(tmpV2.set(x, map.groundAt(x, z), z), clamp(sph.radius, 16, 34), clamp(sph.phi, 0.86, 1.2), null, 0.8);
      }
    }
    syncUI();
  }

  // ponto em qualquer lugar do planeta em blocos (terra ou mar); o planeta gira até ele ficar no topo
  function setPlanetPoint(d, opts = {}) {
    const inf = planet.info(d);
    point = { kind: 'planet', dir: d.clone(), state: inf.id, lat: inf.lat, lon: inf.lon, x: 0, z: 0 };
    planet.setSelected(inf.id);
    planet.bringToTop(d, opts.instant ? 0 : 1.1);
    sceneU.uMarker.value.x = 0;
    sceneU.uMarker.value.y = 0;
    if (phase !== 'running' && phase !== 'countdown') markerVis.set(1);
    ui.pointInfo.classList.add('is-set');
    ui.pointInfo.innerHTML =
      `<span class="point-name">${esc(inf.nome)} <span class="mono" style="color:var(--paper-3)">${esc(inf.code)}</span></span>` +
      `<span class="point-coords mono">${U.fmtLat(point.lat)} · ${U.fmtLon(point.lon)}</span>`;
    ui.pointInfo.closest('.step').classList.add('is-done');
    ui.toast.hidden = true;
    if (!opts.silent) {
      audio.uiBlip('point');
      if (!take) {
        const top = planet.R + 1.5;
        sph.setFromVector3(tmpV.copy(camera.position).sub(controls.target));
        flyTo(tmpV2.set(0, top, 0), clamp(sph.radius, 18, 40), clamp(sph.phi, 0.8, 1.15), null, 1.2);
      }
      if (isMobileLayout()) setSheet(true);
    }
    syncUI();
  }
  const samePoint = (a, b) => a && b && a.kind === b.kind && (a.kind === 'planet' ? a.dir.equals(b.dir) : a.x === b.x && a.z === b.z);

  function clearPoint() {
    point = null;
    markerVis.set(0);
    map.setSelected(-1);
    if (planet) planet.setSelected(-9);
    ui.pointInfo.classList.remove('is-set');
    ui.pointInfo.innerHTML = `<span class="point-name">Nenhum ponto</span><span class="point-coords mono">${coarse ? 'Toque' : 'Clique'} no mapa</span>`;
    ui.pointInfo.closest('.step').classList.remove('is-done');
  }

  // ------------------------------------------------------------ hora do dia
  let baseExpo = 1;
  let expo = 1;
  const baseAmb = new THREE.Vector3();
  function applyTime(soft) {
    baseExpo = B.applyTime(sceneU, settings.hour, settings.weather, view === 'globe');
    baseAmb.copy(sceneU.uAmbient.value);
    if (!soft) expo = baseExpo;
    const id = Object.keys(B.TIMES).find((k) => Math.abs(B.TIMES[k].h - settings.hour) < 0.02);
    for (const b of document.querySelectorAll('[data-time]')) b.setAttribute('aria-pressed', String(b.dataset.time === id));
  }
  const windV = new THREE.Vector2();
  /** vento, mar e fumaça: valores que os efeitos leem */
  function applyScene() {
    const a = (settings.windDir * Math.PI) / 180;
    windV.set(Math.cos(a), Math.sin(a)).multiplyScalar(settings.wind);
    sceneU.uWind.value.copy(windV).multiplyScalar(2.2).add(tmpWind);
    sceneU.uLines.value = settings.lines ? 1 : 0;
    B.tune.wind.copy(windV);
    B.tune.smoke = settings.smoke;
    if (map && map.water) map.water.rain = B.WEATHER[settings.weather].rain || 0;
    if (map && map.sea) map.sea.setSea(Math.max(settings.sea, settings.weather === 'tempestade' ? 0.75 : 0));
    const W = B.WEATHER[settings.weather];
    audio.ambience(W.rain, settings.wind * 0.8 + (W.bolts ? 0.3 : 0), 0.15 + settings.sea * 0.7);
  }
  const tmpWind = new THREE.Vector2(0.25, 0.1);
  /** liga a simulação da água no tamanho escolhido */
  function applyWater() {
    if (!map || !map.water) return;
    map.water.setQuality(settings.water ? (isMobile ? 320 : settings.water > 1 ? 1024 : strongGPU ? 768 : 512) : 0);
    if (planet) planet.water.setQuality(settings.water ? (isMobile ? 188 : 320) : 0);
  }
  const wcam = { d: 0, px: 0 };

  // ------------------------------------------------------------ tomadas
  function clearLens() {
    FU.uShock.value.w = 0;
    FU.uHaze.value.w = 0;
    FU.uLens.value.w = 0;
    FU.uRays.value = 0;
  }
  const pj = new THREE.Vector3();
  const pc = new THREE.Vector3();
  const pr = new THREE.Vector3();
  /** projeta um ponto e devolve quanto vale, em altura de tela, uma unidade do mundo ali */
  function toScreen(p, out) {
    pj.copy(p).project(camera);
    out.x = pj.x * 0.5 + 0.5;
    out.y = pj.y * 0.5 + 0.5;
    pc.copy(p).sub(camera.position);
    camera.getWorldDirection(pr);
    const depth = Math.max(0.5, pc.dot(pr));
    return 0.5 / (Math.tan((camera.fov * Math.PI) / 360) * depth);
  }
  /** lente de cinema: onda de choque que entorta a imagem, ar quente, raios e exposição do olho */
  function updateLens(t, f, dt) {
    const soft = settings.reduced ? 0.3 : 1;
    // cada clarão forte dispara uma onda (vale também para o colapso do buraco negro e a erupção)
    if (f.flash > 0.22 && !take.flashOn) {
      take.flashOn = true;
      take.shock = { t, p: f.flashPos.clone(), k: Math.min(2.4, 0.7 + (take.def.craterK || 0.6) * 0.45) };
    } else if (f.flash < 0.05) take.flashOn = false;
    const s = take.shock;
    if (s) {
      const u = (t - s.t) / (0.9 + 0.5 * s.k);
      const k = toScreen(s.p, FU.uShock.value);
      FU.uShock.value.z = (1 - Math.pow(1 - Math.min(1, Math.max(0, u)), 2.2)) * (9 + 9 * s.k) * k;
      FU.uShock.value.w = u >= 0 && u < 1 && pj.z < 1 ? Math.pow(1 - u, 1.4) * smooth01(u * 12) * soft : 0;
    }
    const h = stage.heat;
    pj.set(h.x, take.origin.y + 1.2, h.z);
    const hk = toScreen(pc.copy(pj), FU.uHaze.value);
    FU.uHaze.value.z = Math.max(0.02, h.r * 1.9 * hk);
    FU.uHaze.value.w = Math.min(1, h.s * 0.6) * soft;
    if (f.lens) {
      const lk = toScreen(f.lens.pos, FU.uLens.value);
      FU.uLens.value.z = f.lens.r * lk;
      FU.uLens.value.w = f.lens.k;
    } else FU.uLens.value.w = 0;
    // luz total no palco: guia os raios e a adaptação da exposição
    let lum = 0;
    let best = null;
    for (const l of stage.lights) {
      const v = Math.max(l.col.x, l.col.y, l.col.z);
      lum += v;
      if (!best || v > best.v) best = { v, p: l.pos };
    }
    if (f.flash <= 0.001 && best && best.v > 0.5) {
      toScreen(best.p, FU.uFlashPos.value);
    }
    FU.uRays.value = pj.z < 1 ? Math.min(0.55, lum * 0.016) * soft : 0;
    const target = baseExpo / (1 + Math.min(1.1, lum * 0.016 + f.flash * 0.35));
    expo += (target - expo) * (1 - Math.exp(-Math.max(dt, 1 / 120) * (target < expo ? 9 : 1.6)));
    lumNow = lum;
  }
  let lumNow = 0;
  let lumWas = 0;
  const smooth01 = (x) => { const k = clamp01(x); return k * k * (3 - 2 * k); };

  function endTake() {
    if (!take) return;
    if (take.unsaved) saveCraters();
    setSteer(false);
    if (take.missile) take.missile.dispose();
    take.fx.dispose();
    take.root.removeFromParent();
    audio.killBus(take.bus, 0.12);
    stage.reset();
    stage.apply();
    FU.uFlash.value = 0;
    clearLens();
    take = null;
  }

  const terr = () => (view === 'globe' && planet ? planet : map);
  function clearCrater() {
    map.resetBlocks();
    if (planet) planet.resetBlocks();
    saveCraters();
  }
  // crateras salvas no navegador: refeitas ao abrir a página
  const CRATER_KEY = 'brasil-fx:crateras';
  const MAX_SAVED = 1200;
  function saveCraters() {
    try {
      const data = { v: 1, map: map.history.slice(-MAX_SAVED), planet: planet ? planet.history.slice(-MAX_SAVED) : [] };
      localStorage.setItem(CRATER_KEY, JSON.stringify(data));
    } catch (e) { /* sem armazenamento: as crateras valem só nesta visita */ }
  }
  function loadCraters() {
    try {
      const data = JSON.parse(localStorage.getItem(CRATER_KEY) || 'null');
      if (!data || data.v !== 1) return 0;
      if (Array.isArray(data.map)) map.restore(data.map);
      if (planet && Array.isArray(data.planet)) planet.restore(data.planet);
      return (data.map ? data.map.length : 0) + (data.planet ? data.planet.length : 0);
    } catch (e) { return 0; }
  }

  function startTake(repeat, override) {
    if (repeat && !lastTake) return;
    if (!repeat && !point) {
      toast(`${coarse ? 'Toque' : 'Clique'} no mapa para escolher o ponto da cena`);
      audio.uiBlip('error');
      return;
    }
    audio.unlock();
    audio.resume();
    if (repeat && lastTake.point.kind !== (view === 'globe' ? 'planet' : 'map')) setView(lastTake.point.kind === 'planet' ? 'globe' : 'map', true);
    endTake();
    gfx.smoke.sweep();
    map.clearDebris();
    if (planet) planet.clearDebris();
    closeSettings();

    let def;
    let seed;
    let origin;
    if (repeat) {
      def = lastTake.def;
      seed = lastTake.seed;
      if (!samePoint(point, lastTake.point)) {
        if (lastTake.point.kind === 'planet') setPlanetPoint(lastTake.point.dir, { silent: true, instant: true });
        else setPoint(lastTake.point.x, lastTake.point.z, lastTake.point.state, { silent: true });
      }
      if (lastTake.point.kind === 'planet') planet.finishTurn();
      origin = lastTake.point.kind === 'planet' ? new THREE.Vector3(0, planet.groundAt(0, 0), 0) : lastTake.origin.clone();
      if (!def.draft && settings.fx !== def.id) selectFx(def.id, false);
    } else {
      def = override || B.EFFECTS.find((f) => f.id === settings.fx);
      seed = (Math.random() * 4294967295) >>> 0;
      if (point.kind === 'planet') {
        planet.finishTurn();
        origin = new THREE.Vector3(0, planet.groundAt(0, 0), 0);
      } else {
        origin = new THREE.Vector3(point.x, map.groundAt(point.x, point.z), point.z);
      }
      lastTake = { def, seed, origin: origin.clone(), point: { ...point, dir: point.dir ? point.dir.clone() : null } };
    }

    const root = new THREE.Group();
    scene.add(root);
    const bus = audio.bus();
    camera.updateMatrixWorld();
    const fx = def.build({
      root, origin, base: terr().baseAt(origin.x, origin.z), q: Q.particles * settings.parts, reduced: settings.reduced, r: U.rng(seed),
      tex, stage, camera, audio, bus, water: terr().water.on ? terr().water : null, isSea: (x, z) => terr().isSea(x, z), level: view === 'globe' ? planet.R : 0,
      seed, smoke: gfx.smoke, groundAt: (x, z) => terr().groundAt(x, z), baseAt: (x, z) => terr().baseAt(x, z), rec: repeat && lastTake.rec && lastTake.rec.length ? lastTake.rec : null,
    });
    if (!repeat || !(lastTake.rec && lastTake.rec.length)) lastTake.rec = fx.rec || null;
    const missile = settings.missile
      ? B.buildMissile({ root, origin, H: map.H, q: Q.particles * settings.parts, reduced: settings.reduced, r: U.rng(seed ^ 0x51ed), tex, stage, camera, audio, bus })
      : null;
    take = {
      def, fx, missile, seed, origin: origin.clone(), root, bus, t: -COUNT, paused: false, detonated: false, count: 0, audioDet: null,
      hits: (fx.hits || []).map((h, i) => Object.assign({ done: false, i }, h)),
    };
    if (audio.ready && bus) {
      const tDet = audio.now() + COUNT + 0.03;
      take.audioDet = tDet;
      for (let k = 0; k < COUNT; k++) audio.leaderBeep(bus, tDet - COUNT + k);
      fx.sound(tDet);
      if (missile) missile.sound(tDet);
    }
    takeNo += 1;
    gfx.brace();
    ui.takeLabel.textContent = 'Tomada ' + String(takeNo).padStart(2, '0');
    phase = 'countdown';
    setPaused(false);
    ui.countdown.hidden = false;
    ui.body.classList.add('is-filming');
    if (isMobileLayout()) setSheet(false);

    const aim = tmpV2.copy(origin);
    aim.y += def.aimY ?? 1.3;
    sph.setFromVector3(tmpV.copy(camera.position).sub(controls.target));
    const r0 = takeRadius() * (def.frameK ?? 1);
    if (view !== 'globe') controls.maxDistance = Math.max(controls.maxDistance, r0 * 1.8);
    take.aim = aim.clone();
    take.r0 = r0;
    const shot = def.control ? null : { cinema: [1.02, 1.05, 0.03], heli: [1.15, 1.12, 0.16], dolly: [1.6, 1.24, 0.012], orbita: [1, 1.0, 0.055], rasante: [0.92, 1.40, 0.04], aerea: [1.35, 0.62, 0.03], topo: [1.5, 0.08, 0.05] }[settings.shot];
    if (shot) {
      flyTo(aim, r0 * shot[0], shot[1], null, 0.9);
      orbit.active = true;
      orbit.speed = shot[2];
      orbit.push = 0;
    } else {
      flyTo(aim, Math.min(Math.max(sph.radius, r0 * 0.9), r0 * 1.6), clamp(sph.phi, 0.6, def.control ? 0.95 : 1.1), null, 0.9);
      orbit.active = false;
    }
    syncUI();
  }

  function clearAll() {
    endTake();
    gfx.smoke.clear();
    map.clearDebris();
    if (planet) planet.clearDebris();
    phase = 'idle';
    setPaused(false);
    ui.countdown.hidden = true;
    ui.body.classList.remove('is-filming');
    orbit.active = false;
    clearPoint();
    setSheet(true);
    ui.timelineFill.style.transform = 'translateX(-100%)';
    ui.timecode.textContent = U.timecode(0);
    syncUI();
  }

  function setPaused(p) {
    if (take) take.paused = p;
    ui.body.classList.toggle('is-paused', p);
    ui.pausedTag.hidden = !p;
    ui.btnPause.setAttribute('aria-label', p ? 'Continuar' : 'Pausar');
    ui.btnPause.title = p ? 'Continuar (Espaço)' : 'Pausar (Espaço)';
    if (p) audio.pause();
    else audio.resume();
  }

  function togglePause() {
    if (!take) return;
    setPaused(!take.paused);
    syncUI();
  }

  /** marcas no terreno dos eventos (fendas, montanha, rastro do tornado...), cada uma no seu tempo */
  function applyHits(t) {
    let dirty = false;
    const o = take.origin;
    const ground = terr();
    // marcas criadas durante a cena (raio guiado, astros jogados com o clique)
    const live = take.fx.live;
    if (live && live.length) for (const h of live.splice(0)) take.hits.push(Object.assign({ done: false, i: take.hits.length }, h));
    for (const h of take.hits) {
      if (h.done || t < h.t) continue;
      h.done = true;
      const x = o.x + (h.dx || 0);
      const z = o.z + (h.dz || 0);
      const kk = h.k ?? 0.5;
      if (ground.water && !(h.noSplash && !h.pull) && !h.raise && !(h.noSplash && take.fx.wet)) ground.water.hit(x, z, kk, h.R || (1.1 + 2.1 * kk) * 1.25, !!h.pull, h.spread);
      if (!settings.crater) continue;
      const opts = { R: h.R, D: h.D, raise: h.raise, dur: h.dur, spread: h.spread, noSplash: h.noSplash, cold: h.cold, lift: h.lift };
      if (h.pull) {
        const by = h.pull.abs ? o.y : ground.groundAt(x, z);
        opts.pull = new THREE.Vector3(x + (h.pull.dx || 0), by + h.pull.y, z + (h.pull.dz || 0));
      }
      const dep = ground.blast(x, z, h.k ?? 0.5, h.t, U.rng((take.seed + h.i * 7919) >>> 0), opts);
      if (!h.raise) take.depth = Math.max(take.depth || 0, dep);
      dirty = true;
    }
    if (dirty) { if (live) take.unsaved = true; else saveCraters(); }
  }

  function finishTake() {
    const depth = take && take.depth;
    endTake();
    if (depth > 0.5) toast(`Cratera com ${depth.toFixed(1)} blocos de fundo · fica salva · exploda de novo para cavar mais (só visual)`, 4200);
    phase = 'done';
    ui.body.classList.remove('is-filming');
    orbit.active = false;
    if (point) {
      markerVis.set(1);
      if (point.kind === 'planet') planet.setSelected(point.state);
      else map.setSelected(point.state);
    }
    setSheet(true);
    syncUI();
  }

  function updateTake(dt) {
    if (!take) return;
    if (!take.paused) {
      take.t += dt * (take.t >= 0 ? settings.speed : 1);
      if (take.audioDet !== null && audio.running() && settings.speed === 1) {
        const drift = audio.now() - take.audioDet - take.t;
        if (Math.abs(drift) > 0.03 && Math.abs(drift) < 0.75) take.t += drift * 0.2;
      }
    }
    const t = take.t;
    if (t < 0) {
      const n = Math.ceil(-t - 1e-6);
      if (n !== take.count) {
        take.count = n;
        ui.leaderNum.textContent = String(n);
        numSpring.value = 1.45;
        numSpring.set(1);
      }
      const frac = 1 - (-t - (n - 1));
      ui.leaderSweep.style.setProperty('--sweep', (clamp01(frac) * 360).toFixed(1) + 'deg');
      sceneU.uMarker.value.w = clamp01(1 + t / COUNT);
    } else if (!take.detonated) {
      take.detonated = true;
      const pl = take.def.pull, tw = terr().water;
      const ck = take.def.craterK || 0;
      if (tw && pl) tw.hit(take.origin.x, take.origin.z, Math.min(1.4, ck || 1), 4.2, true, pl.spread + 1);
      else if (tw && ck > 0.02 && !take.fx.wet) tw.hit(take.origin.x, take.origin.z, ck, Math.min(16, (1.1 + 2.1 * ck) * 1.25));
      if (settings.crater && (take.def.craterK || 0) > 0.02) {
        const opts = pl ? { pull: new THREE.Vector3(take.origin.x, take.origin.y + pl.y, take.origin.z), spread: pl.spread } : {};
        take.depth = terr().blast(take.origin.x, take.origin.z, take.def.craterK, 0, U.rng(take.seed ^ 0x9e3779b9), opts);
        saveCraters();
      }
      phase = 'running';
      map.setSelected(-1);
      if (planet) planet.setSelected(-9);
      ui.countdown.hidden = true;
      markerVis.set(0);
      sceneU.uMarker.value.w = 0;
      if (orbit.active) orbit.push = ['cinema', 'heli', 'dolly'].includes(settings.shot) ? 0 : 0.18;
      syncUI();
    }

    // câmeras que se mexem durante a cena (o usuário assume o controle ao arrastar)
    if (orbit.active && !manual && take.aim) directShot(t);

    stage.reset();
    if (take.missile) take.missile.update(t);
    if (t >= 0 && (take.hits.length || take.fx.live)) applyHits(t);
    if (take.fx.steer) steerTake(dt, t);
    const f = take.fx.update(t);
    terr().updateBlocks(t);
    stage.dim = f.dim;
    stage.gain = settings.light;
    stage.apply();

    let flash = f.flash * Math.min(1.6, 0.4 + 0.6 * settings.light) * 0.42;
    if (settings.reduced) flash = Math.min(flash, 0.3);
    FU.uFlash.value = flash;
    if (flash > 0.001) {
      tmpV.copy(f.flashPos).project(camera);
      FU.uFlashPos.value.set(tmpV.x * 0.5 + 0.5, tmpV.y * 0.5 + 0.5);
      FU.uFlashColor.value.copy(f.flashColor);
    }
    updateLens(t, f, dt);
    shakeAmp = settings.reduced ? 0 : f.shake * settings.shake;

    const dur = take.fx.duration;
    ui.timelineFill.style.transform = `translateX(${((clamp01((t + COUNT) / (dur + COUNT)) - 1) * 100).toFixed(2)}%)`;
    const tc = U.timecode(t);
    if (tc !== lastTc) {
      lastTc = tc;
      ui.timecode.textContent = tc;
    }
    if (t > dur) finishTake();
  }
  const aimV = new THREE.Vector3();
  function directShot(t) {
    const r = take.r0, k = smooth01(t / Math.min(5, take.fx.duration * 0.5));
    if (settings.shot === 'cinema') {
      // baixa durante a contagem, revela o horizonte e recua junto com a nuvem
      const c = smooth01((t + COUNT) / COUNT);
      aimV.copy(take.aim); aimV.y += 1.5 * k;
      flyTo(aimV, r * (1.02 - 0.10 * c + 0.32 * k), 1.05 + 0.20 * c + 0.05 * k, null, 1.1);
    } else if (settings.shot === 'heli') {
      aimV.copy(take.aim); aimV.y += 0.8 * k;
      flyTo(aimV, r * (1.12 + 0.10 * Math.sin(t * 0.5)), 1.12 + 0.13 * Math.sin(t * 0.37 + 1), null, 1.4);
    } else if (settings.shot === 'dolly') {
      aimV.copy(take.aim); aimV.y += 0.6 * k;
      flyTo(aimV, r * (1.6 - 0.75 * smooth01((t + COUNT) / 9)), 1.24 + 0.06 * k, null, 0.9);
    }
  }
  let lastTc = '';
  let shakeAmp = 0;

  const numSpring = new Spring(1, { onUpdate: (v) => { ui.leaderNum.style.transform = `scale(${v.toFixed(4)})`; } });

  // ------------------------------------------------------------ interface: estado dos botões e rótulos
  function syncUI() {
    const busy = !!take && (phase === 'countdown' || phase === 'running');
    ui.btnStart.disabled = !point || busy;
    ui.btnPause.disabled = !busy;
    ui.btnRepeat.disabled = !lastTake;
    ui.btnClear.disabled = !(take || point || phase === 'done');
    ui.btnRandom.disabled = phase === 'countdown';
    const fxDef = B.EFFECTS.find((f) => f.id === settings.fx) || B.EFFECTS[0];
    let label;
    if (take && take.paused) label = 'Pausado';
    else if (busy && phase === 'countdown') label = 'Contagem · ' + take.def.code;
    else if (busy) label = take.def.code + ' · ' + take.def.name;
    else if (phase === 'done') label = 'Tomada concluída';
    else label = point ? 'Pronto · ' + fxDef.code : 'Marque um ponto';
    ui.timelineLabel.textContent = label;
    const startLabel = ui.btnStart.querySelector('.btn-primary-label');
    startLabel.textContent = phase === 'done' ? 'Nova simulação' : 'Iniciar simulação';
  }

  // ------------------------------------------------------------ gaveta no celular
  function setSheet(open) {
    ui.rack.classList.toggle('is-collapsed', !open);
    ui.rackHandle.setAttribute('aria-expanded', open ? 'true' : 'false');
    requestAnimationFrame(() => placeIndicator(true));
  }
  ui.rackHandle.addEventListener('click', () => setSheet(ui.rack.classList.contains('is-collapsed')));
  if ('ResizeObserver' in window) {
    new ResizeObserver(() => {
      const h = isMobileLayout() ? ui.rack.getBoundingClientRect().height : 0;
      document.documentElement.style.setProperty('--sheet-h', Math.round(h) + 'px');
      updateViewOffsetTarget(false);
    }).observe(ui.rack);
  }

  // ------------------------------------------------------------ ajustes e áudio
  function syncSettingsUI() {
    $('optMissile').checked = settings.missile;
    if (studio) studio.sync();
    ui.volume.value = String(Math.round(settings.volume * 100));
    ui.volume.style.setProperty('--pct', Math.round(settings.volume * 100) + '%');
    ui.btnMute.setAttribute('aria-pressed', settings.muted ? 'true' : 'false');
    ui.btnMute.setAttribute('aria-label', settings.muted ? 'Ativar som' : 'Silenciar');
  }

  function applyQuality() {
    const red = settings.reduced;
    Q.particles = (isMobile ? 0.6 : 1.25) * (red ? 0.4 : 1);
    gfx.bloomOn = settings.bloom > 0.01;
    FU.uBloom.value = 0.17 * settings.bloom * Math.pow(settings.light, 0.4) * (red ? 0.5 : 1);
    FU.uGrain.value = red ? 0 : 0.014;
    FU.uCA.value = red || !settings.lensfx ? 0 : 0.0042;
    FU.uGrade.value.set(settings.sat, settings.contrast, settings.temp, 0);
    ui.body.classList.toggle('low-glass', red || (!strongGPU && !isMobile));
    $('fpsMeter').hidden = !settings.showFps;
  }
  /** liga cada opção de imagem ao motor */
  function applyGfx() {
    const P = { leve: [0, 0], media: [1, 1], alta: [1, 2], ultra: [2, 3] }[settings.preset];
    if (P) { settings.rt = P[0]; settings.vol = P[1]; }
    if (settings.preset === 'auto') { settings.rt = isMobile ? 0 : 1; settings.vol = isMobile ? 0 : strongGPU ? 2 : 1; }
    gfx.setQuality({ rt: settings.rt, vol: settings.vol, fps: settings.fps, scale: settings.scale === 'auto' ? 'auto' : Number(settings.scale) });
    map.setRT(settings.rt);
    if (planet) planet.setRT(settings.rt);
    applyQuality();
  }

  function closeSettings() {
    ui.settings.hidden = true;
    ui.btnSettings.setAttribute('aria-expanded', 'false');
  }
  ui.btnSettings.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = ui.settings.hidden;
    ui.settings.hidden = !open;
    ui.btnSettings.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open && isMobileLayout()) setSheet(false);
  });
  document.addEventListener('pointerdown', (e) => {
    if (!ui.settings.hidden && !ui.settings.contains(e.target) && !ui.btnSettings.contains(e.target)) closeSettings();
  });
  ui.volume.addEventListener('input', () => {
    settings.volume = Number(ui.volume.value) / 100;
    ui.volume.style.setProperty('--pct', ui.volume.value + '%');
    if (settings.muted && settings.volume > 0) {
      settings.muted = false;
      audio.setMuted(false);
    }
    audio.setVolume(settings.volume);
    syncSettingsUI();
    persist();
  });
  function toggleMute() {
    settings.muted = !settings.muted;
    audio.unlock();
    audio.setMuted(settings.muted);
    syncSettingsUI();
    persist();
  }
  ui.btnMute.addEventListener('click', toggleMute);

  ui.btnStart.addEventListener('click', () => startTake(false));
  ui.btnRepeat.addEventListener('click', () => startTake(true));
  ui.btnClear.addEventListener('click', clearAll);
  ui.btnPause.addEventListener('click', togglePause);
  ui.btnRandom.addEventListener('click', () => {
    if (phase === 'countdown') return;
    audio.unlock();
    if (view === 'globe') {
      if (take) { toast('Espere a explosão terminar para marcar outro ponto no planeta'); return; }
      const d = new THREE.Vector3();
      for (let k = 0; k < 60; k++) {
        const z = Math.random() * 2 - 1;
        const a = Math.random() * Math.PI * 2;
        d.set(Math.sqrt(1 - z * z) * Math.cos(a), z, Math.sqrt(1 - z * z) * Math.sin(a));
        if (planet.info(d).land && Math.abs(d.y) < 0.85) break;
      }
      orbit.active = false;
      setPlanetPoint(d);
      return;
    }
    const p = map.randomPoint(Math.random);
    setPoint(p.x, p.z, p.state);
  });

  // botão principal "magnético" (só com mouse)
  if (!coarse) {
    const mx = new Spring(0, { onUpdate: (v) => ui.btnStart.style.setProperty('--mx', v.toFixed(2) + 'px') });
    const my = new Spring(0, { onUpdate: (v) => ui.btnStart.style.setProperty('--my', v.toFixed(2) + 'px') });
    ui.btnStart.addEventListener('pointermove', (e) => {
      if (ui.btnStart.disabled) return;
      const r = ui.btnStart.getBoundingClientRect();
      mx.set((e.clientX - (r.left + r.width / 2)) * 0.1);
      my.set((e.clientY - (r.top + r.height / 2)) * 0.1);
    });
    ui.btnStart.addEventListener('pointerleave', () => { mx.set(0); my.set(0); });
  }

  // ------------------------------------------------------------ ponteiro: toque/clique marca ponto; mouse mostra o estado
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const hit = new THREE.Vector3();
  function groundAt(cx, cy) {
    const rect = canvas.getBoundingClientRect();
    ndc.set(((cx - rect.left) / rect.width) * 2 - 1, -((cy - rect.top) / rect.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    return map.raycast(ray.ray, hit);
  }

  let down = null;
  let multi = false;
  canvas.addEventListener('pointerdown', (e) => {
    if (steer.on) {
      steerPointer(e);
      if (e.isPrimary && e.button === 0 && e.pointerType === 'mouse') steer.hold = true;
      if (!e.isPrimary) steer.px = null;
      return;
    }
    if (e.isPrimary) {
      down = { x: e.clientX, y: e.clientY, t: performance.now() };
      multi = false;
    } else {
      multi = true;
    }
  });
  canvas.addEventListener('pointerup', (e) => {
    if (steer.on) { if (e.button === 0) steer.hold = false; down = null; return; }
    if (!e.isPrimary || !down || multi || !map || !entered) { down = null; return; }
    const dx = e.clientX - down.x;
    const dy = e.clientY - down.y;
    const quick = performance.now() - down.t < 500;
    down = null;
    if (dx * dx + dy * dy > 64 || !quick) return;
    if (phase === 'countdown') {
      toast('Aguarde a contagem ou use Limpar para trocar o ponto');
      return;
    }
    if (throwMore(e.clientX, e.clientY)) return;
    if (view === 'globe') { planetClick(e.clientX, e.clientY); return; }
    if (!groundAt(e.clientX, e.clientY)) return;
    const s = map.pick(hit.x, hit.z);
    if (s < 0 && !nearMap(hit.x, hit.z)) {
      toast('Fora do mapa: escolha um ponto em terra ou no mar');
      audio.uiBlip('error');
      return;
    }
    map.water.poke(hit.x, hit.z);
    setPoint(hit.x, hit.z, s);
  });

  const nearMap = (x, z) => x > map.minX && x < map.maxX && z > map.minZ && z < map.maxZ;

  let hover = null;
  canvas.addEventListener('pointermove', (e) => {
    if (steer.on) { steerPointer(e); return; }
    if (e.pointerType !== 'mouse') return;
    hover = { x: e.clientX, y: e.clientY, buttons: e.buttons };
  });
  canvas.addEventListener('pointerleave', () => {
    hover = null;
    ui.tooltip.hidden = true;
    if (map) map.setHover(-1);
    if (planet) planet.setHover(-9);
  });

  // ------------------------------------------------------------ raio guiado e arremessos
  const steer = { on: false, px: null, py: 0, hold: false, btn: false, shift: false, keys: new Set(), x: 0, z: 0, play: false };
  const steerUI = { bar: $('steer'), fill: $('steerFill'), text: $('steerText'), force: $('steerForce'), stop: $('steerStop') };
  const wp = new THREE.Vector3();
  /** ponto do chão debaixo de (cx, cy), no mundo; null fora do mapa */
  function pointAt(cx, cy) {
    if (view !== 'globe') return groundAt(cx, cy) ? hit : null;
    const d = planetDirAt(cx, cy);
    if (!d) return null;
    planet.worldPoint(d, wp);
    return wp.y > 0 ? wp : null;
  }
  function steerPointer(e) {
    if (!e.isPrimary) return;
    steer.px = e.clientX;
    // no toque, o raio fica um pouco acima do dedo para não sumir embaixo dele
    steer.py = e.clientY - (e.pointerType === 'mouse' ? 0 : 54);
  }
  /** liga e desliga o controle: o botão esquerdo deixa de girar a câmera enquanto o raio está aceso */
  function setSteer(on, play) {
    if (steer.on === on && !on) return;
    steer.on = on;
    steer.play = !!play;
    steer.hold = steer.btn = steer.shift = false;
    steer.keys.clear();
    if (!on) steer.px = null;
    down = null;
    controls.mouseButtons.LEFT = on ? null : THREE.MOUSE.ROTATE;
    controls.mouseButtons.RIGHT = on ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;
    controls.touches.ONE = on ? null : THREE.TOUCH.ROTATE;
    ui.body.classList.toggle('is-steering', on);
    steerUI.bar.hidden = !on;
    if (on) { hover = null; ui.tooltip.hidden = true; map.setHover(-1); if (planet) planet.setHover(-9); }
  }
  const STEER_KEYS = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0], w: [0, -1], s: [0, 1], a: [-1, 0], d: [1, 0] };
  const steerKey = (k) => (k.length === 1 ? k.toLowerCase() : k);
  function steerTake(dt, t) {
    const S = take.fx.steer;
    if (!S.active) { if (steer.on) { setSteer(false); syncUI(); } return; }
    if (t < -0.9) return;
    if (!steer.on) {
      if (!S.replay) {
        setSteer(true);
        steer.x = take.origin.x; steer.z = take.origin.z;
        steerUI.text.textContent = coarse ? 'Arraste o dedo para guiar o raio' : 'Mexa o mouse para guiar · segure o clique para força total';
      } else if (take.paused) return;
    }
    if (take.paused) return;
    if (steer.on) {
      // teclado: anda na direção da tela
      let kx = 0, kz = 0;
      for (const k of steer.keys) { kx += STEER_KEYS[k][0]; kz += STEER_KEYS[k][1]; }
      if (kx || kz) {
        const a = Math.atan2(camera.position.x - controls.target.x, camera.position.z - controls.target.z), v = (13 * dt) / Math.hypot(kx, kz);
        steer.x += (kx * Math.cos(a) + kz * Math.sin(a)) * v;
        steer.z += (kz * Math.cos(a) - kx * Math.sin(a)) * v;
        steer.px = null;
      } else if (steer.px !== null) {
        const p = pointAt(steer.px, steer.py);
        if (p) { steer.x = p.x; steer.z = p.z; }
      }
      if (view !== 'globe') { steer.x = clamp(steer.x, map.minX, map.maxX); steer.z = clamp(steer.z, map.minZ, map.maxZ); }
      S.aim(steer.x, steer.z);
      S.press(steer.hold || steer.btn || steer.shift);
      steerUI.fill.style.transform = `translateX(${((S.energy - 1) * 100).toFixed(1)}%)`;
      steerUI.bar.classList.toggle('is-force', !!S.power);
    }
    // a câmera acompanha quando o raio chega perto da borda da tela
    if (t > 0 && view !== 'globe' && !manual) {
      fly.active = false;
      const dx = S.pos.x - controls.target.x, dz = S.pos.z - controls.target.z, l = Math.hypot(dx, dz);
      const free = camera.position.distanceTo(controls.target) * 0.16;
      if (l > free) {
        const m = ((l - free) / l) * (1 - Math.exp(-dt * 1.5));
        controls.target.x += dx * m; controls.target.z += dz * m;
        camera.position.x += dx * m; camera.position.z += dz * m;
      }
    }
  }
  steerUI.stop.addEventListener('click', () => { if (take && take.fx.steer) take.fx.steer.stop(); });
  steerUI.force.addEventListener('pointerdown', (e) => { steer.btn = true; steerUI.force.setPointerCapture(e.pointerId); });
  for (const n of ['pointerup', 'pointercancel', 'lostpointercapture']) steerUI.force.addEventListener(n, () => { steer.btn = false; });
  window.addEventListener('blur', () => { steer.hold = steer.btn = steer.shift = false; steer.keys.clear(); });
  window.addEventListener('pointerup', (e) => { if (e.button === 0) steer.hold = false; });
  window.addEventListener('keyup', (e) => { steer.keys.delete(steerKey(e.key)); if (e.key === 'Shift') steer.shift = false; });

  /** durante um arremesso, cada clique joga mais um astro (o que estiver escolhido na lista) */
  function throwMore(cx, cy) {
    if (!take || !take.fx.throwAt || phase !== 'running' || take.paused) return false;
    const p = pointAt(cx, cy);
    if (!p) return true;
    if (view !== 'globe' && !nearMap(p.x, p.z)) return true;
    const sel = B.EFFECTS.find((f) => f.id === settings.fx);
    if (take.fx.throwAt(p.x, p.z, sel && sel.sky ? sel.id : take.def.id)) {
      if (view !== 'globe') map.water.poke(p.x, p.z);
      audio.uiBlip('select');
      // a câmera recua para caber tudo o que já foi jogado
      const k = sel && sel.sky ? sel : take.def, A = take.aim, d = Math.hypot(p.x - A.x, p.z - A.z);
      A.x += (p.x - A.x) * 0.4; A.z += (p.z - A.z) * 0.4;
      A.y = Math.max(A.y, take.origin.y + (k.aimY || 3));
      take.r0 = Math.max(take.r0, takeRadius() * (k.frameK || 2) + d * 0.55);
      controls.maxDistance = Math.max(controls.maxDistance, take.r0 * 1.8);
      if (!manual) {
        sph.setFromVector3(tmpV.copy(camera.position).sub(controls.target));
        flyTo(A, Math.max(sph.radius, take.r0), clamp(sph.phi, 0.6, 1.15), null, 1.1);
      }
    } else toast(take.fx.replay ? 'Esta é a repetição: rode uma tomada nova para jogar mais' : 'Limite de astros desta tomada. Espere cair ou rode outra', 2200);
    return true;
  }

  let lastHoverState = -2;
  const lastStir = new THREE.Vector3(1e6, 0, 0);
  function updateHover() {
    if (!hover || !map || !entered) return;
    const h = hover;
    hover = null;
    if (h.buttons) {
      ui.tooltip.hidden = true;
      return;
    }
    if (view === 'globe') {
      const d = planetDirAt(h.x, h.y);
      const inf = d ? planet.info(d) : null;
      planet.setHover(inf && inf.land ? inf.id : -9);
      if (!inf) { ui.tooltip.hidden = true; return; }
      ui.tooltip.innerHTML = `<b>${esc(inf.code)}</b>${esc(inf.nome)}`;
      ui.tooltip.hidden = false;
      ui.tooltip.style.transform = `translate3d(${h.x + 16}px, ${h.y + 16}px, 0)`;
      return;
    }
    let s = -1;
    if (groundAt(h.x, h.y)) {
      s = map.pick(hit.x, hit.z);
      const dx = hit.x - lastStir.x, dz = hit.z - lastStir.z, l = Math.hypot(dx, dz);
      if (l > 0.12) {
        if (l < 6) {
          const v = Math.min(1.3, l * 1.6) / l;
          for (let i = Math.min(8, Math.ceil(l / 0.5)); i > 0; i--) { const u = i / Math.min(8, Math.ceil(l / 0.5)); map.water.stir(lastStir.x + dx * u, lastStir.z + dz * u, dx * v, dz * v); }
        }
        lastStir.copy(hit);
      }
    }
    map.setHover(s);
    if (s < 0) {
      ui.tooltip.hidden = true;
    } else {
      if (s !== lastHoverState) { const r = map.region(s); ui.tooltip.innerHTML = `<b>${esc(r.code)}</b>${esc(r.nome)}`; }
      ui.tooltip.hidden = false;
      ui.tooltip.style.transform = `translate3d(${h.x + 16}px, ${h.y + 16}px, 0)`;
    }
    lastHoverState = s;
  }

  // ------------------------------------------------------------ editor: "Criar meu efeito"
  const ed = {
    el: $('editor'), name: $('edName'), core: $('edCore'), mid: $('edMid'), smoke: $('edSmoke'),
    sliders: $('edSliders'), del: $('edDelete'), test: $('edTest'), save: $('edSave'), close: $('edClose'),
    title: $('editorTitle'), editingId: null, draft: null, draftFor: undefined, confirmDel: false,
  };
  const SLIDERS = [
    ['size', 'Tamanho'], ['fire', 'Fogo'], ['smokeAmt', 'Fumaça'], ['sparks', 'Faíscas'],
    ['wave', 'Onda de choque'], ['flash', 'Clarão'], ['shake', 'Tremor'], ['height', 'Altura'],
    ['power', 'Potência'],
  ];
  // a potência mostra o multiplicador fictício (×1 a ×1000) e o nome da faixa
  const sliderText = (key, v) => {
    if (key !== 'power') return String(v);
    return '×' + B.powerInfo(v / 100).m;
  };
  const sliderLabel = (key, label, v) => (key === 'power' ? `${label} · ${B.powerInfo(v / 100).nome}` : label);
  const MAX_CUSTOM = 12;
  const sliderEls = {};
  for (const [key, label] of SLIDERS) {
    const row = document.createElement('div');
    row.className = 'slider-row';
    const id = 'ed-' + key;
    row.innerHTML = `<label for="${id}">${label}</label><input class="range" id="${id}" type="range" min="0" max="100" step="1"><output for="${id}"></output>`;
    const input = row.querySelector('input');
    const out = row.querySelector('output');
    const lab = row.querySelector('label');
    if (key === 'power') row.classList.add('slider-row--power');
    input.addEventListener('input', () => {
      out.textContent = sliderText(key, input.value);
      lab.textContent = sliderLabel(key, label, input.value);
      input.style.setProperty('--pct', input.value + '%');
    });
    sliderEls[key] = { input, out, lab, label };
    ed.sliders.appendChild(row);
  }
  function edRead() {
    const p = {
      id: ed.editingId || ('meu-' + Date.now().toString(36)),
      name: ed.name.value.trim().slice(0, 24) || 'Meu efeito',
      core: ed.core.value, mid: ed.mid.value, smoke: ed.smoke.value,
    };
    for (const [key] of SLIDERS) p[key] = Number(sliderEls[key].input.value) / 100;
    const snd = document.querySelector('input[name="edSound"]:checked');
    p.sound = snd ? snd.value : 'estrondo';
    return p;
  }
  function edFill(p) {
    ed.name.value = p.name;
    ed.core.value = p.core;
    ed.mid.value = p.mid;
    ed.smoke.value = p.smoke;
    for (const [key] of SLIDERS) {
      const v = Math.round((p[key] ?? B.CUSTOM_DEFAULTS[key] ?? 0.5) * 100);
      const el = sliderEls[key];
      el.input.value = v;
      el.out.textContent = sliderText(key, v);
      el.lab.textContent = sliderLabel(key, el.label, v);
      el.input.style.setProperty('--pct', v + '%');
    }
    const r = document.querySelector(`input[name="edSound"][value="${p.sound}"]`);
    if (r) r.checked = true;
  }
  function openEditor(id) {
    if (phase === 'countdown' || phase === 'running') { toast('Espere a tomada terminar para abrir o editor'); return; }
    closeSettings();
    const existing = id ? customParams.find((p) => p.id === id) : null;
    if (!existing && customParams.length >= MAX_CUSTOM) { toast(`Limite de ${MAX_CUSTOM} efeitos próprios. Apague um para criar outro.`); return; }
    ed.editingId = existing ? existing.id : null;
    let p;
    if (ed.draft && ed.draftFor === ed.editingId) p = ed.draft;
    else if (existing) p = existing;
    else p = Object.assign({}, B.CUSTOM_DEFAULTS, { name: 'Meu efeito ' + (customParams.length + 1) });
    edFill(p);
    ed.title.textContent = existing ? 'Editar meu efeito' : 'Criar meu efeito';
    ed.del.hidden = !existing;
    ed.confirmDel = false;
    ed.del.textContent = 'Apagar';
    ed.el.hidden = false;
    setTimeout(() => ed.name.focus({ preventScroll: true }), 60);
  }
  function closeEditor() {
    ed.el.hidden = true;
  }
  function edTest() {
    const p = edRead();
    ed.draft = p;
    ed.draftFor = ed.editingId;
    if (!point) {
      toast(`${coarse ? 'Toque' : 'Clique'} no mapa para marcar um ponto e teste de novo`);
      closeEditor();
      return;
    }
    const def = B.makeCustomEffect(Object.assign({}, p, { code: 'TESTE' }));
    def.draft = true;
    closeEditor();
    startTake(false, def);
  }
  function edSave() {
    const p = edRead();
    const i = customParams.findIndex((q) => q.id === p.id);
    if (i >= 0) customParams[i] = p; else customParams.push(p);
    customStore.write(customParams);
    syncCustomEffects();
    renderCards();
    ed.draft = null;
    ed.draftFor = undefined;
    closeEditor();
    selectFx(p.id, true);
    toast(`Efeito salvo: ${p.name}`);
  }
  function edDelete() {
    if (!ed.editingId) return;
    if (!ed.confirmDel) {
      ed.confirmDel = true;
      ed.del.textContent = 'Confirmar exclusão';
      return;
    }
    customParams = customParams.filter((q) => q.id !== ed.editingId);
    customStore.write(customParams);
    syncCustomEffects();
    renderCards();
    ed.draft = null;
    ed.draftFor = undefined;
    closeEditor();
    selectFx(B.EFFECTS.some((f) => f.id === settings.fx) ? settings.fx : B.EFFECTS[0].id, false);
    toast('Efeito apagado');
  }
  $('btnCreate').addEventListener('click', () => openEditor(null));
  $('btnEdit').addEventListener('click', () => openEditor(settings.fx));
  ed.close.addEventListener('click', closeEditor);
  ed.test.addEventListener('click', edTest);
  ed.save.addEventListener('click', edSave);
  ed.del.addEventListener('click', edDelete);
  ed.el.addEventListener('pointerdown', (e) => { if (e.target === ed.el) closeEditor(); });

  // ------------------------------------------------------------ globo
  const MAP_FOG = new THREE.Vector2();
  function planetOverview(dur = 1.2) {
    const halfV = (camera.fov * Math.PI) / 360;
    const halfH = Math.atan(Math.tan(halfV) * camera.aspect);
    flyTo(new THREE.Vector3(0, 0, 0), (planet.R * 1.12) / Math.sin(Math.min(halfV, halfH)), 1.15, null, dur);
  }
  function setView(v, quiet) {
    if (!planet) return;
    if (v === view) {
      if (take) return;
      orbit.active = false;
      if (v === 'globe') planetOverview();
      else if (controls.target.distanceTo(camera.position) < worldFit() * 0.8) mapWorld(1.3);   // clique de novo: mundo inteiro
      else mapHome(1.3);
      return;
    }
    if (phase === 'countdown' || phase === 'running') { toast('Espere a tomada terminar para trocar a vista'); return; }
    view = v;
    const g = v === 'globe';
    $('viewMap').setAttribute('aria-pressed', String(!g));
    $('viewGlobe').setAttribute('aria-pressed', String(g));
    ui.body.classList.toggle('is-globe', g);
    map.setMapVisible(!g);
    planet.setVisible(g);
    map.clearDebris();
    planet.clearDebris();
    ui.tooltip.hidden = true;
    fly.active = false;
    if (point && point.kind !== (g ? 'planet' : 'map')) clearPoint();
    if (phase === 'done') phase = 'idle';
    if (g) {
      applyTime();
      MAP_FOG.copy(sceneU.uFog.value);
      sceneU.uFog.value.set(planet.R * 6, planet.R * 12);
      controls.enablePan = false;
      controls.minDistance = 5;
      controls.maxDistance = planet.R * 6;
      controls.maxPolarAngle = Math.PI - 0.05;
      controls.zoomToCursor = false;
      if (point) {
        controls.target.set(0, planet.R + 1.5, 0);
      } else {
        controls.target.set(0, 0, 0);
        camera.position.set(0, planet.R * 1.2, planet.R * 4.5);
        planetOverview(quiet ? 0.6 : 1.4);
        orbit.active = true;
        orbit.speed = 0.04;
        orbit.push = 0;
      }
      if (!quiet) toast(`Gire o planeta e ${coarse ? 'toque' : 'clique'} em qualquer lugar (terra ou mar) para marcar o ponto`, 3800);
    } else {
      applyTime();
      if (MAP_FOG.x > 0) sceneU.uFog.value.copy(MAP_FOG);
      controls.enablePan = true;
      controls.minDistance = 5;
      controls.maxPolarAngle = 1.5;
      controls.zoomToCursor = !coarse;
      controls.maxDistance = maxDist();
      orbit.active = false;
      controls.target.set(0, 0, 1.5);
      camera.position.setFromSpherical(new THREE.Spherical(fitRadius(), 0.3, 0)).add(controls.target);
      mapHome(1.2);
    }
    syncUI();
  }
  const pdir = new THREE.Vector3();
  function planetDirAt(cx, cy) {
    const rect = canvas.getBoundingClientRect();
    ndc.set(((cx - rect.left) / rect.width) * 2 - 1, -((cy - rect.top) / rect.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    return planet.pickDir(ray.ray, pdir);
  }
  function planetClick(cx, cy) {
    const d = planetDirAt(cx, cy);
    if (!d) return;
    if (take) { toast('Espere a explosão terminar para marcar outro ponto no planeta'); return; }
    orbit.active = false;
    setPlanetPoint(d);
  }
  $('viewMap').addEventListener('click', () => setView('map'));
  $('viewGlobe').addEventListener('click', () => setView('globe'));
  $('optMissile').addEventListener('change', () => {
    settings.missile = $('optMissile').checked;
    persist();
  });
  // resetar o mapa: pede um segundo clique (apaga o que ficou salvo), depois volta tudo ao original
  let resetArmed = -Infinity;
  const btnResetMap = $('btnResetMap');
  function resetMap(confirmed) {
    if (phase === 'countdown' || phase === 'running') { toast('Espere a tomada terminar para resetar o mapa'); return; }
    if (!confirmed && performance.now() - resetArmed > 3500) {
      resetArmed = performance.now();
      btnResetMap.classList.add('is-armed');
      setTimeout(() => { if (performance.now() - resetArmed >= 3400) btnResetMap.classList.remove('is-armed'); }, 3500);
      toast('Clique de novo para resetar: apaga todas as crateras, montanhas e fendas salvas', 3400);
      audio.uiBlip('select');
      return;
    }
    resetArmed = -Infinity;
    btnResetMap.classList.remove('is-armed');
    clearAll();
    clearCrater();
    phase = 'idle';
    if (view === 'globe') {
      setView('globe');
    } else {
      fly.active = false;
      mapHome(1.2);
    }
    syncUI();
    audio.uiBlip('point');
    toast('Mapa resetado: terreno de volta ao original');
  }
  btnResetMap.addEventListener('click', () => resetMap(false));
  for (const b of document.querySelectorAll('[data-time]')) {
    b.addEventListener('click', () => {
      settings.hour = B.TIMES[b.dataset.time].h;
      persist();
      applyTime();
      syncSettingsUI();
      audio.uiBlip('select');
    });
  }
  const pct = (v) => Math.round(v * 100) + '%';
  const hhmm = (h) => { const m = Math.round(h * 60) % 1440; return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };
  const studio = B.makeStudio($('settings'), settings, {
    onChange(key) {
      if (key === 'rt' || key === 'vol') { settings.preset = 'livre'; }
      persist();
      if (['preset', 'rt', 'vol', 'fps', 'scale'].includes(key)) applyGfx();
      else if (key === 'out' || key === 'fov') { autoLines = 0; resize(); applyGfx(); }
      else if (key === 'hour' || key === 'weather') { applyTime(true); applyScene(); }
      else if (key === 'water') applyWater();
      else if (['sea', 'wind', 'windDir', 'smoke', 'lines'].includes(key)) applyScene();
      else if (key === 'crater') { if (!settings.crater) clearCrater(); }
      else applyQuality();
      studio.sync();
    },
    onAction(id) {
      if (id === 'photo') photo4K();
      else if (id === 'record') toggleRecord();
      else if (id === 'reset') resetMap(true);
      else if (id === 'defaults') {
        for (const k of ['preset', 'out', 'scale', 'fps', 'sat', 'contrast', 'temp', 'bloom', 'light', 'hour', 'weather', 'sea', 'wind', 'windDir', 'smoke', 'parts', 'shot', 'speed', 'shake', 'fov', 'lensfx', 'lines', 'clock']) settings[k] = DEFAULTS[k];
        persist();
        resize();
        applyGfx();
        applyTime();
        applyScene();
        studio.sync();
        toast('Ajustes de volta ao padrão');
      }
    },
    mobile: isMobile,
  }, [
    { tab: 'Imagem', items: [
      { k: 'preset', t: 'seg', l: 'Qualidade', o: [['auto', 'Auto'], ['leve', 'Leve'], ['media', 'Média'], ['alta', 'Alta'], ['ultra', 'Ultra']] },
      { k: 'out', t: 'seg', l: 'Resolução', o: [['auto', 'Auto'], ['1080', '1080p'], ['1440', '1440p'], ['2160', '4K']] },
      { k: 'fps', t: 'seg', l: 'Alvo de quadros', o: [[60, '60'], [120, '120'], [180, '180']] },
      { k: 'scale', t: 'seg', l: 'Reconstrução', h: 'Dinâmica desenha menor e reconstrói quadro a quadro para segurar o alvo', o: [['auto', 'Dinâmica'], ['0.5', '50%'], ['0.67', '67%'], ['1', 'Nativa']] },
      { k: 'rt', t: 'seg', l: 'Ray tracing', h: 'Sombras, luz indireta, luz das explosões e reflexos traçados', o: [[0, 'Desligado'], [1, 'Ligado'], [2, 'Ultra']] },
      { k: 'vol', t: 'seg', l: 'Fumaça', o: [[0, 'Leve'], [1, 'Média'], [2, 'Alta'], [3, 'Ultra']] },
      { k: 'light', t: 'range', l: 'Luz das explosões', a: 0.5, b: 2.5, s: 0.05, f: pct },
      { k: 'bloom', t: 'range', l: 'Brilho (bloom)', a: 0, b: 2.5, s: 0.05, f: pct },
      { k: 'sat', t: 'range', l: 'Saturação', a: 0, b: 1.6, s: 0.02, f: pct },
      { k: 'contrast', t: 'range', l: 'Contraste', a: 0, b: 0.8, s: 0.02, f: pct },
      { k: 'temp', t: 'range', l: 'Temperatura', a: -1, b: 1, s: 0.05, f: (v) => (v > 0 ? '+' : '') + Math.round(v * 100) },
      { k: 'lensfx', t: 'switch', l: 'Efeitos de lente', h: 'Traço anamórfico, reflexos, sujeira e franja de cor' },
      { k: 'showFps', t: 'switch', l: 'Mostrar FPS', h: 'Quadros por segundo, tempo da placa e resolução' },
    ] },
    { tab: 'Cena', items: [
      { k: 'hour', t: 'range', l: 'Hora', a: 0, b: 23.98, s: 0.05, f: hhmm },
      { k: 'clock', t: 'switch', l: 'Passar o tempo', h: 'Um dia inteiro em 4 minutos' },
      { k: 'weather', t: 'chips', l: 'Clima', o: Object.keys(B.WEATHER).map((k) => [k, B.WEATHER[k].nome]) },
      { k: 'water', t: 'seg', l: 'Física da água', h: 'A água bate na costa, entra nas crateras e reage às explosões', o: [[0, 'Desligada'], [1, 'Ligada'], [2, 'Alta']] },
      { k: 'sea', t: 'range', l: 'Agitação do mar', a: 0, b: 1, s: 0.05, f: (v) => (v < 0.15 ? 'espelho' : v < 0.45 ? 'calmo' : v < 0.75 ? 'agitado' : 'revolto') },
      { k: 'wind', t: 'range', l: 'Vento', a: 0, b: 1, s: 0.05, f: pct },
      { k: 'windDir', t: 'range', l: 'Direção do vento', a: 0, b: 360, s: 5, f: (v) => Math.round(v) + '°' },
      { k: 'smoke', t: 'range', l: 'Densidade da fumaça', a: 0.3, b: 1.8, s: 0.05, f: pct },
      { k: 'parts', t: 'range', l: 'Faíscas e cubos', a: 0.3, b: 2, s: 0.05, f: pct },
      { k: 'lines', t: 'switch', l: 'Nomes e divisas' },
      { k: 'crater', t: 'switch', l: 'Cratera em blocos', h: 'Ficam salvas: exploda de novo no mesmo lugar para cavar mais. Profundidade só visual' },
      { id: 'reset', t: 'action', l: 'Restaurar terreno (apagar crateras)' },
    ] },
    { tab: 'Câmera', items: [
      { k: 'shot', t: 'chips', l: 'Enquadramento', o: [['cinema', 'Cinema'], ['orbita', 'Órbita'], ['heli', 'Helicóptero'], ['dolly', 'Travelling'], ['rasante', 'Rente ao chão'], ['aerea', 'Aérea'], ['topo', 'De cima'], ['livre', 'Livre']] },
      { k: 'speed', t: 'range', l: 'Velocidade da cena', h: 'Abaixo de 1× é câmera lenta (o som segue normal)', a: 0.1, b: 2, s: 0.05, f: (v) => v.toFixed(2).replace('.', ',') + '×' },
      { k: 'shake', t: 'range', l: 'Tremor', a: 0, b: 2, s: 0.05, f: pct },
      { k: 'fov', t: 'range', l: 'Abertura da lente', a: 20, b: 65, s: 1, f: (v) => Math.round(v) + '°' },
      { id: 'photo', t: 'action', l: 'Foto em 4K (tecla P)' },
      { id: 'record', t: 'action', l: 'Gravar vídeo (tecla V)' },
      { k: 'reduced', t: 'switch', l: 'Reduzir efeitos visuais', h: 'Menos partículas e sem clarões fortes ou tremores' },
      { id: 'defaults', t: 'action', l: 'Voltar tudo ao padrão' },
      { t: 'note', l: 'Espaço pausa · R repete · P foto · V vídeo · F fps · H hora · G globo · T reseta o mapa · M silencia · 1–9 efeitos' },
    ] },
  ]);
  const DEFAULTS = {
    preset: 'auto', out: 'auto', scale: 'auto', fps: 60, sat: 1, contrast: 0.12, temp: 0, bloom: 1, light: 1.3, hour: 16.7, weather: 'limpo', sea: 0.4, wind: 0.35, windDir: 25,
    smoke: 1, parts: 1, shot: 'cinema', speed: 1, shake: 1, fov: 40, lensfx: true, lines: true, clock: false,
  };

  // ------------------------------------------------------------ foto e vídeo
  const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  function download(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 20000);
  }
  let shooting = false;
  /** congela a cena, acumula dezenas de quadros sem reconstrução e salva um PNG */
  async function photo4K() {
    if (shooting) return;
    shooting = true;
    closeSettings();
    toast('Fotografando em 4K…', 6000);
    await new Promise((r) => setTimeout(r, 60));
    const was = gfx.o.scale;
    const w = window.innerWidth, h = window.innerHeight;
    const k = 3840 / Math.max(w, h);
    try {
      gfx.o.scale = 1;
      gfx.setSize(Math.round(w * k), Math.round(h * k));
      for (let i = 0; i < 72; i++) {
        gfx.blend = i < 6 ? 0 : 1 / (i - 4);
        gfx.render({ view, dt: 0, dtRaw: 0, react: 0 });
        if (i % 8 === 7) await new Promise((r) => setTimeout(r, 0));
      }
      const blob = await new Promise((r) => { gfx.render({ view, dt: 0, dtRaw: 0, react: 0 }); canvas.toBlob(r, 'image/png'); });
      download(blob, 'brasil-fx-' + stamp() + '.png');
      toast(`Foto salva: ${gfx.ow} × ${gfx.oh}`);
    } catch (e) {
      console.error(e);
      toast('Não deu para salvar a foto neste navegador');
    }
    gfx.blend = 0;
    gfx.o.scale = was;
    shooting = false;
    resize();
    last = performance.now();
  }
  let rec = null;
  function toggleRecord() {
    if (rec) { rec.stop(); return; }
    if (!canvas.captureStream || !window.MediaRecorder) { toast('Este navegador não grava vídeo da tela'); return; }
    audio.unlock();
    const st = canvas.captureStream(60);
    try {
      if (audio.ctx) {
        const d = audio.ctx.createMediaStreamDestination();
        audio.master.connect(d);
        for (const t of d.stream.getAudioTracks()) st.addTrack(t);
        st._d = d;
      }
    } catch (e) { /* grava sem som */ }
    const mime = ['video/mp4;codecs=avc1.640033,mp4a.40.2', 'video/webm;codecs=vp9,opus', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m)) || '';
    const parts = [];
    try { rec = new MediaRecorder(st, { mimeType: mime || undefined, videoBitsPerSecond: 45e6 }); } catch (e) { toast('Não deu para iniciar a gravação'); rec = null; return; }
    rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    rec.onstop = () => {
      try { if (st._d) audio.master.disconnect(st._d); } catch (e) { /* já solto */ }
      const type = rec.mimeType || 'video/webm';
      rec = null;
      ui.body.classList.remove('is-recording');
      download(new Blob(parts, { type }), 'brasil-fx-' + stamp() + (type.includes('mp4') ? '.mp4' : '.webm'));
      toast('Vídeo salvo');
    };
    rec.start(500);
    ui.body.classList.add('is-recording');
    closeSettings();
    toast('Gravando · aperte V para parar e salvar', 3500);
  }
  $('btnRecStop').addEventListener('click', () => toggleRecord());

  // ------------------------------------------------------------ teclado
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    const tgt = e.target;
    const inText = tgt && (tgt.tagName === 'INPUT' && tgt.type !== 'range' && tgt.type !== 'checkbox');
    if (!ed.el.hidden) {
      if (e.key === 'Escape') closeEditor();
      return;
    }
    if (inText) return;
    if (!ui.intro.hidden) {
      if (e.key === 'Enter' && tgt !== ui.btnEnter) { e.preventDefault(); enterSet(); }
      return;
    }
    const onControl = tgt && (tgt.tagName === 'BUTTON' || tgt.tagName === 'INPUT');
    if (steer.on) {
      const k = steerKey(e.key);
      if (STEER_KEYS[k]) { e.preventDefault(); steer.keys.add(k); return; }
      if (e.key === 'Shift') { steer.shift = true; return; }
      if (e.key === 'Escape') { take.fx.steer.stop(); return; }
      if (e.key === ' ' && tgt !== steerUI.stop) { e.preventDefault(); togglePause(); return; }
    }
    switch (e.key) {
      case ' ':
        if (onControl) return;
        e.preventDefault();
        togglePause();
        break;
      case 'Enter':
        if (onControl) return;
        e.preventDefault();
        if (!ui.btnStart.disabled) startTake(false);
        break;
      case 'g': case 'G':
        setView(view === 'globe' ? 'map' : 'globe');
        break;
      case 'r': case 'R':
        if (lastTake) startTake(true);
        break;
      case 'Backspace': case 'Delete':
        if (!ui.btnClear.disabled) { e.preventDefault(); clearAll(); }
        break;
      case 'm': case 'M':
        toggleMute();
        break;
      case 'h': case 'H': {
        const o = ['dia', 'tarde', 'noite'];
        const i = o.findIndex((k) => Math.abs(B.TIMES[k].h - settings.hour) < 0.02);
        settings.hour = B.TIMES[o[(i + 1) % 3]].h;
        persist();
        applyTime();
        syncSettingsUI();
        toast(B.TIMES[o[(i + 1) % 3]].nome, 1200);
        break;
      }
      case 'p': case 'P': photo4K(); break;
      case 'v': case 'V': toggleRecord(); break;
      case 'f': case 'F': settings.showFps = !settings.showFps; persist(); applyQuality(); syncSettingsUI(); break;
      case 't': case 'T':
        resetMap(false);
        break;
      case 'Escape':
        closeSettings();
        break;
      default:
        if (/^[1-9]$/.test(e.key)) {
          const fx = B.EFFECTS[Number(e.key) - 1];
          if (fx) selectFx(fx.id, true);
        }
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden && take && !take.paused) {
      setPaused(true);
      syncUI();
      toast('Tomada pausada ao sair da aba');
    }
  });

  let resizeQueued = false;
  window.addEventListener('resize', () => {
    if (resizeQueued) return;
    resizeQueued = true;
    requestAnimationFrame(() => { resizeQueued = false; resize(); });
  });

  // ------------------------------------------------------------ qualidade adaptativa
  const perf = { acc: 0, frames: 0, bad: 0, fps: 0 };
  function perfSample(dtRaw) {
    if (dtRaw > 0.25 || !entered || manual) return;
    perf.acc += dtRaw;
    perf.frames += 1;
    if (perf.acc < 0.5) return;
    perf.fps = perf.frames / perf.acc;
    perf.acc = 0;
    perf.frames = 0;
    if (settings.showFps) {
      $('fpsMeter').innerHTML = `<b>${Math.round(perf.fps)}</b> fps · ${gfx.ms ? gfx.ms.toFixed(1).replace('.', ',') + ' ms' : '—'} · ${gfx.iw}×${gfx.ih} → ${gfx.ow}×${gfx.oh}${settings.rt ? ' · RT' + (settings.rt > 1 ? ' ultra' : '') : ''}`;
    }
    // já no menor tamanho interno e ainda lento: baixa a resolução final e, por último, o ray tracing
    const slow = perf.fps < Math.min(settings.fps, 60) * 0.72 && gfx.scale <= 0.44;
    perf.bad = slow ? perf.bad + 1 : 0;
    if (perf.bad < 4) return;
    perf.bad = 0;
    if (settings.out === 'auto' && gfx.oh > 1100) {
      autoLines = gfx.oh > 1500 ? 1440 : 1080;
      gfx.si = 3;
      resize();
    } else if (settings.preset === 'auto' && settings.rt) {
      gfx.setQuality({ rt: 0, vol: 0 });
      map.setRT(0);
      if (planet) planet.setRT(0);
      settings.rt = 0;
      toast('Ray tracing desligado para manter a fluidez. Dá para ligar em Ajustes');
    }
  }

  // ------------------------------------------------------------ laço principal
  let last = performance.now();
  const shakeEuler = new THREE.Euler();
  let manual = false;
  function frame(now) {
    requestAnimationFrame(frame);
    if (manual) { last = now; return; }
    tick(now);
  }
  function tick(now) {
    const dtRaw = (now - last) / 1000;
    last = now;
    const dt = Math.min(Math.max(dtRaw, 0), 0.05);
    perfSample(dtRaw);
    if (shooting) return;
    Spring.tick(dt);
    clock += dt;
    sceneU.uTime.value = clock;
    FU.uTime.value = clock;

    updateCamera(dt);
    camera.updateMatrixWorld();
    if (take) {
      updateTake(dt);
    } else {
      FU.uFlash.value = 0;
      shakeAmp = 0;
      expo += (baseExpo - expo) * (1 - Math.exp(-dt * 1.6));
    }
    FU.uExposure.value = 1.15 * expo;
    const fxOn = settings.lensfx && !settings.reduced;
    FU.uDirt.value = fxOn ? 0.05 : 0;
    FU.uStreak.value = fxOn ? 0.55 : 0;
    FU.uGhost.value = fxOn ? 1 : 0;
    if (!fxOn) FU.uRays.value = 0;
    if (settings.clock && !(take && take.paused)) {
      settings.hour = (settings.hour + dt / 10) % 24;
      applyTime(true);
      if ((clock * 2 | 0) !== ((clock - dt) * 2 | 0)) studio.sync();
    }
    // clima
    const W = B.WEATHER[settings.weather];
    const fl = view === 'globe' ? 0 : weather.update(dt, camera, controls.target, W, sceneU.uWind.value, audio);
    weather.group.visible = view !== 'globe';
    sceneU.uAmbient.value.copy(baseAmb);
    if (fl > 0.01) sceneU.uAmbient.value.addScaledVector(weather.col, fl * 1.1);

    if (shakeAmp > 0.001) {
      const a = shakeAmp * 0.011;
      const tt = clock * 1.0;
      shakeEuler.set(U.noise1(tt * 23) * a, U.noise1(tt * 19 + 7) * a, U.noise1(tt * 13 + 3) * a * 0.6);
      camera.rotation.x += shakeEuler.x;
      camera.rotation.y += shakeEuler.y;
      camera.rotation.z += shakeEuler.z;
      camera.updateMatrixWorld();
    }

    // marcador
    if (planet && view === 'globe') {
      planet.update(dt);
      planet.sync(camera);
      if (point && point.kind === 'planet') {
        planet.worldPoint(point.dir, markerPos);
        beamDir.copy(markerPos).normalize();
      }
    } else {
      beamDir.copy(UP);
    }
    const mv = markerVis.value * (view === 'globe' ? planet.settled : 1);
    sceneU.uMarker.value.z = mv;
    const cd = sceneU.uMarker.value.w;
    tmpV.set(TEAL.r, TEAL.g, TEAL.b).lerp(tmpV2.set(TUNG.r, TUNG.g, TUNG.b), cd).multiplyScalar(2.2 + cd * 0.8);
    sceneU.uMarkerCol.value.copy(tmpV);
    if (markerVis.value > 0.01 && point) map.beam.set(markerPos, beamDir, 3.4, 0.07, 0.012, markerVis.value * (1.1 + 0.3 * Math.sin(clock * (3 + cd * 12))), tmpV);
    else map.beam.hide();

    map.setDim(sceneU.uDim.value);
    updateHover();
    map.sync(camera, controls.target);
    // quanto a luz mudou: a iluminação traçada responde mais rápido durante clarões
    const react = clamp01(Math.abs(lumNow - lumWas) * 0.35 / Math.max(dt, 0.004) * 0.016 + (take && take.t > -0.05 && take.t < 0.9 ? 0.6 : 0) + fl);
    lumWas = lumNow;
    if (!take) lumNow = 0;
    const frozen = take && take.paused;
    wcam.d = camera.position.distanceTo(controls.target);
    wcam.px = gfx.ih / (2 * Math.tan((camera.fov * Math.PI) / 360));
    gfx.render({
      view, dt: frozen ? 0 : dt, dtRaw, react, turning: view === 'globe' && planet && planet.settled < 1, ocean: map.sea, speed: take && take.t >= 0 ? settings.speed : 1,
      water: view === 'globe' ? (planet.waterReady() ? planet.water : null) : map.water, wdt: frozen ? 0 : dt * (take && take.t >= 0 ? settings.speed : 1),
      wx: view === 'globe' ? 0 : controls.target.x, wz: view === 'globe' ? 0 : controls.target.z, wcam,
    });
  }

  // ------------------------------------------------------------ abertura
  function enterSet() {
    if (entered) return;
    entered = true;
    audio.unlock();
    audio.setVolume(settings.volume);
    audio.setMuted(settings.muted);
    settings.reduced = ui.introReduced.checked;
    persist();
    applyQuality();
    applyScene();
    syncSettingsUI();
    ui.intro.classList.add('is-leaving');
    setTimeout(() => { ui.intro.hidden = true; }, 520);
    orbit.active = false;
    mapHome(1.6);
    setTimeout(() => {
      if (!point) toast(`${coarse ? 'Toque' : 'Clique'} no mapa para marcar o ponto da cena`, 3600);
    }, 900);
    placeIndicator(true);
  }
  ui.btnEnter.addEventListener('click', enterSet);

  // cede a vez ao navegador (pinta o texto de carregamento) sem depender de requestAnimationFrame,
  // que fica parado em abas em segundo plano
  const nextFrame = () => new Promise((res) => setTimeout(res, 16));
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

  async function warmUp() {
    // compila todos os shaders antes da primeira tomada para não travar no clímax
    const o = new THREE.Vector3(0, map.groundAt(0, 0), 0);
    const built = [];
    camera.updateMatrixWorld();
    for (const def of B.EFFECTS) {
      const root = new THREE.Group();
      scene.add(root);
      const fx = def.build({ root, origin: o, H: map.H, q: 0.15, reduced: false, r: U.rng(1), tex, stage, camera, audio, bus: null, warm: true });
      fx.update(0.3);
      // desenha até o que ainda estaria escondido: a placa só prepara o que passa por ela
      root.traverse((m) => { m.visible = true; m.frustumCulled = false; });
      built.push({ fx, root });
    }
    if (planet) planet.setVisible(true);
    // a placa compila tudo ao mesmo tempo em vez de um shader por vez
    const quad = new THREE.PlaneGeometry(2, 2);
    const inner = new THREE.Scene(), final = new THREE.Scene();
    if (!B.skyMat) B.updateSky(renderer, sceneU, 0);
    for (const m of [...B.passes, gfx.mCompose]) if (m !== gfx.mFinal && !(m === gfx.mRefl && !settings.rt)) inner.add(new THREE.Mesh(quad, m));
    final.add(new THREE.Mesh(quad, gfx.mFinal));
    renderer.setRenderTarget(gfx.hdr);
    const jobs = [renderer.compileAsync(inner, camera), renderer.compileAsync(scene, camera)];
    renderer.setRenderTarget(null);
    jobs.push(renderer.compileAsync(final, camera));
    await Promise.race([Promise.all(jobs), sleep(20000)]);
    quad.dispose();
    for (const p of renderer.info.programs) { p.getUniforms(); p.getAttributes(); }
    gfx.render({ view: 'map', dt: 0.016, dtRaw: 0, react: 0, ocean: map.sea });
    if (planet) gfx.render({ view: 'globe', dt: 0.016, dtRaw: 0, react: 0, ocean: map.sea });
    if (planet) planet.setVisible(false);
    for (const b of built) {
      // guarda os materiais: descartar jogaria fora o shader pronto e a primeira tomada recompilaria tudo
      b.root.traverse((m) => { if (m.material && !Array.isArray(m.material)) m.material.dispose = () => {}; });
      b.fx.dispose();
      b.root.removeFromParent();
    }
    stage.reset();
    stage.apply();
  }

  async function boot() {
    try {
      if (document.fonts && document.fonts.load) {
        await Promise.race([
          Promise.all([
            document.fonts.load('700 64px "Big Shoulders Display"'),
            document.fonts.load('500 32px "JetBrains Mono"'),
          ]),
          sleep(2500),
        ]);
      }
    } catch (e) { /* segue com fontes do sistema */ }
    loadingText.textContent = 'Montando o mapa do mundo…';
    await nextFrame();
    tex = B.makeTextures();
    sceneU = B.makeSceneUniforms();
    gfx.init(sceneU);
    applyTime();
    scene.add(B.makeSky(sceneU));
    const index = new B.WorldIndex(window.MUNDO_GEO, window.BRASIL_GEO, 4096);
    map = new B.WorldMap(index, window.BRASIL_GEO, sceneU, { labelRes: isMobile ? 1024 : strongGPU ? 4096 : 2048, starCount: isMobile ? 800 : 1400, cell: isMobile ? 0.42 : 0.27, near: isMobile ? 42 : strongGPU ? 84 : 60, debris: isMobile ? 2200 : 9000, gfx });
    gfx.light.addWorld('map', map.heightU);
    gfx.smoke.register('map', `
      uniform sampler2D uHeight; uniform vec4 uMaskRect; uniform float uCell;
      float groundY(vec2 xz) {
        ivec2 c = ivec2(floor((xz - uMaskRect.xy) / uCell)), n = textureSize(uHeight, 0);
        return c.x < 0 || c.y < 0 || c.x >= n.x || c.y >= n.y ? 0.0 : max(texelFetch(uHeight, c, 0).r, 0.0);
      }`, map.heightU);
    gfx.onScale = (ih) => { map.starU.uPR.value = ih / Math.max(1, window.innerHeight); };
    map.beam.mesh.layers.set(1);
    scene.add(map.group);
    if (B.VoxelPlanet) {
      loadingText.textContent = 'Montando o planeta em blocos…';
      await nextFrame();
      planet = new B.VoxelPlanet(index, sceneU, isMobile ? { R: 60, n: 136, debris: 2200, gfx, sea: map.sea } : { R: 70, n: 256, debris: 9000, gfx, sea: map.sea });
      gfx.light.addWorld('globe', planet.pu);
      gfx.smoke.register('globe', B.RT_PLANET_GLSL + `
        float groundY(vec2 xz) {
          vec3 p = vec3(xz.x, sqrt(max(uR * uR - dot(xz, xz), 1.0)), xz.y);
          return p.y + max(hDir(uInvRot * (p / uR)), 0.0);
        }`, planet.pu);
      scene.add(planet.root);
    } else {
      document.querySelector('.viewswitch').hidden = true;
    }
    stage = new B.Stage(sceneU);
    weather = new B.Weather(sceneU, isMobile ? 2500 : 16000);
    scene.add(weather.group);
    const restored = loadCraters();
    if (restored) setTimeout(() => toast(`${restored} cratera${restored > 1 ? 's' : ''} salva${restored > 1 ? 's' : ''} recuperada${restored > 1 ? 's' : ''}`, 3000), 1600);
    resize();
    applyQuality();
    syncSettingsUI();
    selectFx(settings.fx, false);
    clearPoint();
    applyGfx();
    applyWater();
    applyScene();
    loadingText.textContent = 'Aquecendo os efeitos…';
    await nextFrame();
    // a contagem também é desenhada uma vez aqui atrás, para o navegador já deixar pronta
    ui.countdown.hidden = false;
    ui.body.classList.add('is-filming');
    try {
      await warmUp();
      await sleep(120);
    } catch (e) {
      console.error(e);
    }
    ui.countdown.hidden = true;
    ui.body.classList.remove('is-filming');
    orbit.active = true;
    orbit.speed = 0.035;
    requestAnimationFrame((t) => { last = t; frame(t); });
    ui.introReduced.checked = settings.reduced;
    ui.intro.hidden = false;
    loadingEl.classList.add('is-done');
    try { sessionStorage.removeItem('bfx-retry'); } catch (e) { /* sem armazenamento */ }
    setTimeout(() => ui.btnEnter.focus({ preventScroll: true }), 50);
    syncUI();
  }

  boot().catch((e) => {
    console.error(e);
    fail('Algo deu errado ao montar a cena 3D. Recarregue a página para tentar de novo.');
  });

  // acesso para depuração no console
  window.BRASIL_FX = {
    get phase() { return phase; },
    get take() { return take; },
    get quality() { return { gpu: gpuName, fps: perf.fps, ms: gfx.ms, scale: gfx.scale, inside: [gfx.iw, gfx.ih], out: [gfx.ow, gfx.oh], rt: settings.rt }; },
    gfx, settings, set(k, v) { settings[k] = v; if (k === 'out') resize(); applyGfx(); applyTime(); applyWater(); applyScene(); studio.sync(); }, photo: () => photo4K(),
    get map() { return map; },
    renderer, scene, camera, controls, FU, sceneU: () => sceneU,
    /** avança n quadros manualmente (depuração com a aba oculta) */
    step(n = 1, dt = 1 / 60) {
      for (let i = 0; i < n; i++) tick(last + dt * 1000);
    },
    /** congela o laço em tempo real para inspeção quadro a quadro */
    manual(on = true) { manual = on; },
    /** salta a tomada para o instante t (os efeitos são funções do tempo) */
    direct(t) { const m = manual; manual = false; directShot(t); for (let i = 0; i < 90; i++) updateCamera(1 / 30); manual = m; fly.active = false; },
    seek(t) {
      if (!take) return;
      take.audioDet = null;
      take.t = t;
      tick(last + 16);
    },
    enter: () => enterSet(),
    start: () => startTake(false),
    point: (lon, lat) => {
      const x = map.px(lon);
      const z = map.pz(lat);
      const s = map.pick(x, z);
      setPoint(x, z, s);
      return s;
    },
    fx: (id) => selectFx(id, false),
    sea: (lon, lat) => setPoint(map.px(lon), map.pz(lat), -1),
    /** posiciona a câmera: ângulo vertical, distância e giro (radianos) */
    look(phi, r, th) { fly.active = false; orbit.active = false; camera.position.setFromSpherical(new THREE.Spherical(r, phi, th)).add(controls.target); },
    view: (v) => setView(v),
    get planet() { return planet; },
    planetPoint: (lat, lon) => {
      if (view !== 'globe') setView('globe', true);
      setPlanetPoint(planet.dirLatLon(lat, lon));
      return planet.info(planet.dirLatLon(lat, lon));
    },
    editor: (id) => openEditor(id || null),
  };
})();
