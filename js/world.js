/* Índice dos países: rasteriza as malhas numa grade de latitude/longitude, uma vez só, para o
   mapa plano e o globo saberem de quem é cada bloco. Os estados do Brasil (IBGE) entram por cima
   dos países (Natural Earth) e as frestas entre as duas malhas são preenchidas. */
(function () {
  'use strict';
  const B = (window.BFX = window.BFX || {});
  const STATE = 1000;

  class WorldIndex {
    constructor(world, brasil, W) {
      this.stateBase = STATE;
      this.W = W;
      this.H = W / 2;
      this._names(world, brasil);
      this._raster(world, brasil);
    }

    _names(world, brasil) {
      let dn = null;
      try { dn = new Intl.DisplayNames(['pt-BR'], { type: 'region' }); } catch (e) { dn = null; }
      this.regions = world.countries.map((c) => {
        let nome = c.name || 'País';
        if (dn && c.a2) { try { nome = dn.of(c.a2) || nome; } catch (e) { /* mantém o nome em inglês */ } }
        return { nome, code: c.a2 || '', brasil: c.id === '076' };
      });
      this.brStates = brasil.states.map((s) => ({ nome: s.nome, code: s.uf, brasil: true }));
    }

    region(id) {
      if (id >= STATE) return this.brStates[id - STATE] || null;
      return this.regions[id] || null;
    }

    _raster(world, brasil) {
      const { W, H } = this;
      const N = W * H;
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      const X = (lon) => ((lon + 180) / 360) * W;
      const Y = (lat) => ((90 - lat) / 180) * H;
      const unwrap = (flat) => {
        const pts = [];
        let prev = null;
        for (let i = 0; i < flat.length; i += 2) {
          let lon = flat[i];
          if (prev !== null) {
            while (lon - prev > 180) lon -= 360;
            while (lon - prev < -180) lon += 360;
          }
          pts.push(lon, flat[i + 1]);
          prev = lon;
        }
        return pts;
      };
      const fill = (polys, v) => {
        ctx.fillStyle = `rgb(${v & 255},${v >> 8},255)`;
        for (const poly of polys) {
          const rings = poly.map(unwrap);
          for (const shift of [-360, 0, 360]) {
            ctx.beginPath();
            for (const r of rings) {
              for (let i = 0; i < r.length; i += 2) {
                const x = X(r[i] + shift), y = Y(r[i + 1]);
                if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
              }
              ctx.closePath();
            }
            ctx.fill('evenodd');
          }
        }
      };
      // cor = id + 1 em r e g; o azul cheio diz "pixel inteiro" (borda misturada perde azul)
      const decode = (x0, y0, w, h, valid) => {
        const d = ctx.getImageData(x0, y0, w, h).data;
        const out = new Int16Array(w * h);
        for (let p = 0, o = 0; p < out.length; p++, o += 4) {
          const b = d[o + 2];
          if (b < 118) { out[p] = -1; continue; }
          const id = d[o] + d[o + 1] * 256 - 1;
          out[p] = b > 250 && valid(id) ? id : -2;
        }
        const NB = [1, -1, w, -w, w + 1, -w - 1, w - 1, 1 - w, 2, -2, 2 * w, -2 * w];
        for (let p = 0; p < out.length; p++) {
          if (out[p] !== -2) continue;
          let id = -1;
          for (const o of NB) { const q = out[p + o]; if (q >= 0) { id = q; break; } }
          out[p] = id;
        }
        return out;
      };
      const clear = () => { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); };
      clear();
      world.countries.forEach((cty, i) => { if (cty.id !== '076') fill(cty.polys, i + 1); });
      const ids = decode(0, 0, W, H, (id) => id >= 0 && id < this.regions.length);
      // Brasil: estados e, à parte, o contorno grosso do país (para tapar as frestas da fronteira)
      const bb = brasil.bbox;
      const x0 = Math.floor(X(bb[0])) - 24, y0 = Math.floor(Y(bb[3])) - 24;
      const w = Math.ceil(X(bb[2])) + 24 - x0, h = Math.ceil(Y(bb[1])) + 24 - y0;
      clear();
      brasil.states.forEach((s, i) => fill(s.polys, STATE + i + 1));
      const st = decode(x0, y0, w, h, (id) => id >= STATE && id < STATE + brasil.states.length);
      clear();
      const br = world.countries.find((q) => q.id === '076');
      if (br) fill(br.polys, 1);
      const gap = decode(x0, y0, w, h, () => true);
      const loc = new Int16Array(w * h);
      for (let j = 0; j < h; j++) {
        for (let i = 0; i < w; i++) {
          const p = j * w + i;
          const o = (y0 + j) * W + x0 + i;
          loc[p] = st[p] >= 0 ? st[p] : ids[o] >= 0 ? ids[o] : gap[p] >= 0 ? -3 : -1;
        }
      }
      // a fresta só vira terra quando encosta num país vizinho (no litoral fica mar)
      const grow = (seed, from, to, max) => {
        let edge = [];
        const near = (p) => [p - 1, p + 1, p - w, p + w];
        for (let p = w; p < loc.length - w; p++) if (loc[p] === from && near(p).some((q) => seed(loc[q]))) edge.push(p);
        for (let k = 0; k < max && edge.length; k++) {
          const next = [];
          const val = edge.map((p) => (to !== null ? to : loc[near(p).find((q) => seed(loc[q]))]));
          edge.forEach((p, i) => { loc[p] = val[i]; });
          for (const p of edge) for (const q of near(p)) if (loc[q] === from && !next.includes(q)) next.push(q);
          edge = next;
        }
      };
      grow((v) => (v >= 0 && v < STATE) || v === -4, -3, -4, 14);
      grow((v) => v >= STATE, -4, null, 40);
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) { const v = loc[j * w + i]; ids[(y0 + j) * W + x0 + i] = v < -1 ? -1 : v; }
      this.ids = ids;
      c.width = c.height = 1;
    }

    /** id da região (ou -1 = mar) numa latitude/longitude em graus */
    at(lat, lon) {
      const { W, H } = this;
      let x = Math.floor(((lon + 180) / 360) * W) % W;
      if (x < 0) x += W;
      const y = Math.min(H - 1, Math.max(0, Math.floor(((90 - lat) / 180) * H)));
      return this.ids[y * W + x];
    }
    free() { this.ids = null; }
  }

  B.oceanName = function (lat, lon) {
    if (lat > 66) return 'Oceano Ártico';
    if (lat < -58) return 'Oceano Antártico';
    if (lon > 20 && lon < 147 && lat < 30 && !(lon > 100 && lat > 0)) return 'Oceano Índico';
    if (lon >= -70 && lon <= 20) return 'Oceano Atlântico';
    if (lon > -100 && lon < -70 && lat > 8) return 'Oceano Atlântico';
    return 'Oceano Pacífico';
  };
  B.WorldIndex = WorldIndex;
})();
