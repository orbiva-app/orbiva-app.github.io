/** worlds-app.js: escolha do mundo virtual, do som ambiente e do estilo das mãos. */
import { h, slider, toggle } from './window-manager.js';

export const WORLDS = [
  ['home', 'Lago', 'Montanhas e um lago calmo'], ['space', 'Espaço', 'Estação em órbita de um planeta'], ['sea', 'Fundo do mar', 'Peixes, corais e raios de luz'],
  ['city', 'Cidade à noite', 'No alto de um prédio'], ['snow', 'Montanha com neve', 'Neve caindo e aurora no céu'], ['bed', 'Cama no oceano', 'Chuva forte, ondas lentas e luz quente'],
];
export const HAND_STYLES = [['quest', 'Quest'], ['neon', 'Neon'], ['robot', 'Robô'], ['ghost', 'Fantasma'], ['galaxy', 'Galáxia']];

export class WorldsApp {
  constructor(sys) { this.sys = sys; }
  open() {
    const { sys } = this, s = sys.settings;
    if (sys.wm.get('worlds')) return sys.wm.open({ id: 'worlds' });
    const pick = (box, el) => { for (const b of box.querySelectorAll('button')) { b.classList.toggle('on', b === el); b.setAttribute('aria-pressed', b === el); } };
    const worlds = h('div', { class: 'wl-grid' }, WORLDS.map(([id, t, d]) => h('button', { class: `wl-card w-${id}` + (s.world === id ? ' on' : ''), 'aria-pressed': s.world === id, on: { click: e => { pick(worlds, e.currentTarget); sys.setWorld(id); } } }, h('img', { src: `assets/mundo-${id}.webp`, alt: '', width: 560, height: 350 }), h('b', { text: t }), h('small', { text: d }))));
    const hands = h('div', { class: 'wl-hands' }, HAND_STYLES.map(([id, t]) => h('button', { class: `wl-hand s-${id}` + (s.handStyle === id ? ' on' : ''), 'aria-pressed': s.handStyle === id, on: { click: e => { pick(hands, e.currentTarget); sys.set('handStyle', id); } } }, h('img', { src: `assets/mao-${id}.webp`, alt: '', width: 92, height: 92 }), h('span', { text: t }))));
    sys.wm.open({
      id: 'worlds', title: 'Mundos e mãos', size: p => (p ? { w: 580, h: 820 } : { w: 900, h: 560 }),
      content: h('div', { class: 'panel grow', style: { display: 'flex', 'flex-direction': 'column' } }, h('div', { class: 'win-head' }, h('h2', { text: 'Mundos e mãos' })),
        h('div', { class: 'scroll lib', style: { flex: 1 } }, h('h3', { text: 'Mundo virtual' }), worlds,
          h('div', { class: 'set-row' }, h('div', {}, 'Som ambiente', h('small', { text: 'Toca na sala virtual e para quando há vídeo.' })), slider({ label: 'Som ambiente', value: s.ambience, onInput: v => { s.ambience = v; sys.sound.setAmbience(v); }, onChange: v => sys.set('ambience', v) }).el),
          h('div', { class: 'set-row' }, h('div', {}, 'Chuva', h('small', { text: 'Na cama no oceano. No zero, o céu abre.' })), slider({ label: 'Força da chuva', value: s.rain, onInput: v => { s.rain = v; sys.sound.setRain(v); }, onChange: v => sys.set('rain', v) }).el),
          h('div', { class: 'set-row' }, h('div', {}, 'Balanço das ondas', h('small', { text: 'Na cama no oceano.' })), slider({ label: 'Balanço das ondas', value: s.sway, onInput: v => { s.sway = v; }, onChange: v => sys.set('sway', v) }).el),
          h('h3', { text: 'Suas mãos' }), hands,
          h('div', { class: 'set-row' }, h('div', {}, 'Faíscas ao pinçar'), toggle(s.sparks, 'Faíscas ao pinçar', v => sys.set('sparks', v))))),
    });
  }
}
