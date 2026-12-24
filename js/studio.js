/* Painel do estúdio: abas e controles montados a partir de uma lista de opções. */
(function () {
  'use strict';
  const B = (window.BFX = window.BFX || {});

  /** valores que os efeitos leem na hora de se construir e animar */
  if (window.THREE) B.tune = { wind: new window.THREE.Vector2(), smoke: 1 };

  /**
   * root: elemento; state: objeto das opções; cb: { onChange(chave), onAction(id) };
   * tabs: [{ tab, items: [{ k, t: 'seg'|'chips'|'range'|'switch'|'action'|'note', l, h, o, a, b, s, f }] }]
   */
  B.makeStudio = function (root, state, cb, tabs) {
    const el = (tag, cls, html) => {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      if (html !== undefined) e.innerHTML = html;
      return e;
    };
    const syncs = [];
    root.classList.add('studio');
    const bar = el('div', 'studio-tabs');
    bar.setAttribute('role', 'tablist');
    bar.setAttribute('aria-label', 'Ajustes');
    root.appendChild(bar);
    const panes = tabs.map((T, i) => {
      const b = el('button', 'studio-tab', T.tab);
      b.type = 'button';
      b.id = 'st-tab-' + i;
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-controls', 'st-pane-' + i);
      const p = el('div', 'studio-pane');
      p.id = 'st-pane-' + i;
      p.setAttribute('role', 'tabpanel');
      p.setAttribute('aria-labelledby', b.id);
      b.addEventListener('click', () => show(i));
      b.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        const n = (i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
        show(n);
        panes[n].b.focus();
      });
      bar.appendChild(b);
      root.appendChild(p);
      for (const it of T.items) p.appendChild(control(it));
      return { b, p };
    });
    function show(n) {
      panes.forEach(({ b, p }, i) => {
        b.setAttribute('aria-selected', String(i === n));
        b.tabIndex = i === n ? 0 : -1;
        p.hidden = i !== n;
      });
    }

    function control(it) {
      const id = 'st-' + (it.k || it.id || 'nota');
      const hint = it.h ? `<small>${it.h}</small>` : '';
      if (it.t === 'note') return el('p', 'settings-keys mono', it.l);
      if (it.t === 'action') {
        const b = el('button', 'settings-reset', it.l);
        b.type = 'button';
        b.id = id;
        b.addEventListener('click', () => cb.onAction(it.id));
        return b;
      }
      if (it.t === 'switch') {
        const l = el('label', 'switch', `<input type="checkbox" id="${id}"><span class="switch-ui" aria-hidden="true"></span><span class="switch-text"><span>${it.l}</span>${hint}</span>`);
        l.htmlFor = id;
        const i = l.querySelector('input');
        i.addEventListener('change', () => { state[it.k] = i.checked; cb.onChange(it.k); });
        syncs.push(() => { i.checked = !!state[it.k]; });
        return l;
      }
      if (it.t === 'range') {
        const r = el('div', 'slider-row', `<label for="${id}">${it.l}${hint}</label><input class="range" id="${id}" type="range" min="${it.a}" max="${it.b}" step="${it.s}"><output for="${id}"></output>`);
        const i = r.querySelector('input');
        const o = r.querySelector('output');
        const paint = () => {
          o.textContent = it.f ? it.f(Number(i.value)) : i.value;
          i.style.setProperty('--pct', ((Number(i.value) - it.a) / (it.b - it.a)) * 100 + '%');
        };
        i.addEventListener('input', () => { state[it.k] = Number(i.value); paint(); cb.onChange(it.k); });
        syncs.push(() => { if (document.activeElement !== i || Math.abs(Number(i.value) - state[it.k]) > it.s) i.value = state[it.k]; paint(); });
        return r;
      }
      const r = el('div', it.t === 'chips' ? 'chip-row' : 'seg-row', `<span id="${id}-l">${it.l}${hint}</span>`);
      const g = el('div', it.t === 'chips' ? 'chips' : 'seg');
      g.setAttribute('role', 'group');
      g.setAttribute('aria-labelledby', id + '-l');
      const bs = it.o.map(([v, t]) => {
        const b = el('button', '', t);
        b.type = 'button';
        b.dataset.opt = it.k + ':' + v;
        b.addEventListener('click', () => { state[it.k] = v; cb.onChange(it.k); });
        g.appendChild(b);
        return [v, b];
      });
      r.appendChild(g);
      syncs.push(() => { for (const [v, b] of bs) b.setAttribute('aria-pressed', String(state[it.k] === v)); });
      return r;
    }
    show(0);
    const api = { sync() { for (const f of syncs) f(); }, show };
    api.sync();
    return api;
  };
})();
