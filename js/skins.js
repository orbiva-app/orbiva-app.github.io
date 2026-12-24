/** skins.js: temas do Orbiva. Cada um muda as cores, a Dock, os sons da interface e o brilho das mãos. */
import { h, icon } from './window-manager.js';

/** sound: tom, timbre e eco dos sons da interface. hand: contorno, pinça e brilho. wave: cores da onda ao trocar. */
export const SKINS = [
  { id: 'meianoite', title: 'Meia-Noite', note: 'Vidro escuro e azul', sound: { k: 1 }, hand: null, wave: [[.35, .7, 1], [.8, .95, 1]] },
  { id: 'vidro', title: 'Vidro Claro', note: 'Branco, leve e limpo', sound: { k: 1.19, rev: 1.6 }, hand: [[1, 1, 1], [.2, .5, 1], [.75, .88, 1]], wave: [[1, 1, 1], [.6, .8, 1]] },
  { id: 'neon', title: 'Neon', note: 'Rosa e ciano na noite', sound: { k: 1.06, type: 'sawtooth', g: .5, lp: 2600 }, hand: [[.2, 1, 1], [1, .2, .8], [.1, .9, 1]], wave: [[1, .15, .75], [.1, 1, 1]] },
  { id: 'porsol', title: 'Pôr do Sol', note: 'Laranja quente e vinho', sound: { k: .84, rev: 1.5 }, hand: [[1, .88, .72], [1, .5, .25], [1, .55, .3]], wave: [[1, .5, .2], [1, .82, .45]] },
  { id: 'floresta', title: 'Floresta', note: 'Musgo, madeira e folhas', sound: { k: .75, type: 'triangle', rev: 1.3 }, hand: [[.85, 1, .8], [.55, 1, .45], [.4, .95, .5]], wave: [[.35, .95, .45], [.85, 1, .55]] },
  { id: 'gelo', title: 'Gelo', note: 'Cristal frio e redondo', sound: { k: 1.5, rev: 2.2 }, hand: [[.88, .98, 1], [.5, .9, 1], [.6, .93, 1]], wave: [[.6, .93, 1], [1, 1, 1]] },
  { id: 'retro', title: 'Retrô', note: 'Monitor de fósforo verde', sound: { k: .94, type: 'square', g: .42, rev: .2 }, hand: [[.4, 1, .5], [1, .8, .2], [.2, .9, .35]], wave: [[.3, 1, .45], [1, .8, .2]] },
];
export const skinOf = id => SKINS.find(s => s.id === id) || SKINS[0];

/** Aplica o tema. Com at, uma onda de luz sai desse ponto e as cores trocam quando ela passa. */
export function applySkin(sys, id, at = null) {
  const S = skinOf(id), set = () => { document.documentElement.dataset.skin = S.id; sys.sound.voice = S.sound; sys.handRenderer.setTint(S.hand, S.wave); };
  if (!at) return set();
  sys.sound.voice = S.sound; sys.sound.play('skin');
  const wave = h('div', { class: 'skin-wave', style: { '--x': at.x + 'px', '--y': at.y + 'px', '--a': `rgb(${S.wave[0].map(v => v * 255 | 0)})`, '--b': `rgb(${S.wave[1].map(v => v * 255 | 0)})` } }); document.body.append(wave);
  setTimeout(set, 260); setTimeout(() => wave.remove(), 1300);
  for (const w of sys.wm.visible) { w.el.classList.remove('reskin'); void w.el.offsetWidth; w.el.classList.add('reskin'); setTimeout(() => w.el.classList.remove('reskin'), 1100); }
  // Fagulhas do tema em volta da onda, no mesmo desenho do portal.
  const { W, H } = sys.view, R = Math.hypot(W, H), t0 = performance.now(), step = () => { const k = (performance.now() - t0) / 900; if (k >= 1 || sys.gate) return sys.gate || sys.handRenderer.portal(null); sys.handRenderer.portal({ x: at.x, y: at.y, r: 20 + R * (1 - (1 - k) ** 2.2), k: Math.min(1, (1 - k) * 2) * .8, colors: S.wave }, sys.view); requestAnimationFrame(step); }; step();
}

export class Themes {
  constructor(sys) { this.sys = sys; }
  open() {
    const { sys } = this; if (sys.wm.get('themes')) return sys.wm.open({ id: 'themes' });
    const grid = h('div', { class: 'sk-grid' }, SKINS.map((s, i) => h('button', { class: `sk-card${sys.settings.skin === s.id ? ' on' : ''}`, style: { '--i': i }, data: { skin: s.id }, 'aria-pressed': sys.settings.skin === s.id, on: { click: e => {
      const el = e.currentTarget, r = el.getBoundingClientRect(); if (sys.settings.skin === s.id) return;
      for (const b of grid.children) { b.classList.toggle('on', b === el); b.setAttribute('aria-pressed', b === el); }
      sys.setSkin(s.id, { x: r.left + r.width / 2, y: r.top + r.height / 2 });
    } } }, h('span', { class: 'sk-demo', 'aria-hidden': 'true' }, h('i'), h('i'), h('u', {}, h('b', { class: 'g-red' }), h('b', { class: 'g-blue' }), h('b', { class: 'g-teal' }), h('b', { class: 'g-orange' }))), h('span', { class: 'sk-name' }, h('b', { text: s.title }), h('small', { text: s.note })), h('span', { class: 'sk-ok', html: icon('check') }))));
    sys.wm.open({ id: 'themes', title: 'Temas', size: p => (p ? { w: 580, h: 820 } : { w: 900, h: 560 }),
      content: h('div', { class: 'panel grow', style: { display: 'flex', 'flex-direction': 'column' } }, h('div', { class: 'win-head' }, h('h2', { text: 'Temas' })), h('div', { class: 'scroll lib', style: { flex: 1 } }, h('h3', { text: 'Mudam as cores, a barra, os sons e o brilho das mãos' }), grid)) });
  }
}
