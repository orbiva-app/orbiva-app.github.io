/**
 * game.js: o que todo jogo em tela cheia precisa: esconder as janelas, menu, pausa, placar, textos e saída.
 * Quem herda escreve: build(), play(), tick(dt), clear() e, se quiser, hands(hand, events), down/move/up.
 */
import * as THREE from 'three';
import { h, icon, iconButton, segmented } from './window-manager.js';
import { art } from './app-icons.js';
import { store, openSheet, Particles, rand } from './apps.js';

const { clamp } = THREE.MathUtils;

export class Game {
  constructor(sys, { id, title, icon: ic, color, tips, room = true }) { Object.assign(this, { sys, id, title, ic, color, tips, room }); this.state = 'off'; this.best = store.get(`${id}.best`, 0); }

  open() {
    const { sys } = this; if (sys.arena) return;
    sys.arena = this; sys.state.game = true;
    sys.setTheater(null); sys.keyboard.close(); sys.apps.questub.yt?.pauseVideo?.();
    this.prevWorld = sys.worldApp; sys.worldApp = this;
    sys.cards.only(true); document.getElementById('hud').classList.add('gaming');
    this.root = new THREE.Group(); sys.scene.add(this.root); this.fx = new Particles(this.root, 420);
    this.shake = 0; this.#hud(); this.build(); sys.renderer.compile(sys.scene, sys.camera);
    if (this.room) { sys.space.acquire(this.id); sys.space.castShadows(true); } else sys.space.ghost = true;           // sem sala: as paredes não escondem o jogo
    this.frame = dt => this.#frame(dt); sys.updaters.add(this.frame);
    this.state = 'menu'; this.menu();
  }
  sheet(card) { this.card?.close(); this.card = card ? openSheet(card) : null; }
  dialog(label, ...kids) { this.sheet(h('div', { class: 'sheet-card arena-card', role: 'dialog', 'aria-label': label }, ...kids)); }
  /** Opções extras do menu: lista de elementos. */
  options() { return []; }
  menu() {
    const { sys } = this, mode = segmented([['mr', 'Na sua sala'], ['vr', 'Sala virtual']], sys.state.mode, v => { if (sys.setMode(v) === false) mode.setValue(sys.state.mode); });
    this.dialog(this.title,
      h('header', {}, h('span', { class: `app-ic ${this.color}`, html: art({ id: this.id, icon: this.ic }) }), h('h2', { text: this.title }), this.best ? h('span', { class: 'arena-best', text: `Recorde ${this.best.toLocaleString('pt-BR')}` }) : null, iconButton('close', 'Sair', () => this.exit())),
      h('div', { class: 'arena-tips' }, this.tips.map(([t, b]) => h('div', {}, h('b', { text: t }), sys.words(b)))),
      h('div', { class: 'arena-opts' }, mode, ...this.options()),
      h('button', { class: 'btn primary big', text: this.verb || 'Jogar', on: { click: () => this.start() } }));
  }
  async start() {
    const { sys } = this, { space } = sys; this.sheet(null); this.clear();
    if (this.room && space.on && space.state !== 'ok') { this.hud.hidden = false; this.state = 'wait'; if (space.recall) this.banner('Olhe em volta', 'Reconhecendo a sua sala'); await space.settled(); if (this.state !== 'wait') return; }
    sys.recenter(true); this.front = sys.front || 0; this.home = sys.camera.position.clone();
    this.score = 0; this.combo = 0; this.state = 'playing'; sys.state.gameCapture = true; this.hud.hidden = false;
    this.play(); if (sys.handy && (Game.told = (Game.told || 0) + 1) < 3) setTimeout(() => this.state === 'playing' && sys.hint('Palma aberta por um segundo: pausa', 3600), 3200);
  }
  pause() {
    if (this.state === 'paused') return this.resume(); if (this.state !== 'playing') return;
    this.state = 'paused'; this.sys.state.gameCapture = false; this.onPause?.(true);
    this.dialog(this.plain ? 'Pausado' : 'Jogo pausado', h('header', {}, h('h2', { text: 'Pausado' })),
      h('button', { class: 'btn primary big', text: 'Continuar', on: { click: () => this.resume() } }),
      h('div', { class: 'sheet-row' }, h('button', { class: 'btn', text: this.plain ? 'Começar de novo' : 'Recomeçar', on: { click: () => this.start() } }), h('button', { class: 'btn', html: icon('vr'), on: { click: () => this.sys.toggleMode() } }, 'Trocar ambiente')),
      h('div', { class: 'sheet-row' }, h('button', { class: 'btn', text: this.plain ? 'Menu' : 'Menu do jogo', on: { click: () => this.toMenu() } }), h('button', { class: 'btn danger', text: this.plain ? 'Sair' : 'Sair do jogo', on: { click: () => this.exit() } })));
  }
  resume() { this.sheet(null); this.state = 'playing'; this.sys.state.gameCapture = true; this.onPause?.(false); }
  toMenu() { this.sys.state.gameCapture = false; this.state = 'menu'; this.hud.hidden = true; this.clear(); this.menu(); }
  /** Fim: stats é uma lista [valor, legenda]. */
  over(stats, title = 'Fim de jogo') {
    const record = this.score > this.best; this.state = 'over'; this.sys.state.gameCapture = false;
    if (record) { this.best = this.score; store.set(`${this.id}.best`, this.best); }
    this.sys.sound.play(record ? 'power' : 'over');
    setTimeout(() => this.state === 'over' && this.dialog(title, h('header', {}, h('h2', { text: record ? 'Novo recorde' : title })),
      h('div', { class: 'arena-stats' }, stats.map(([v, l]) => h('div', {}, h('b', { text: v }), l))),
      h('button', { class: 'btn primary big', text: this.plain ? 'De novo' : 'Jogar de novo', on: { click: () => this.start() } }),
      h('div', { class: 'sheet-row' }, h('button', { class: 'btn', text: this.plain ? 'Menu' : 'Menu do jogo', on: { click: () => this.toMenu() } }), h('button', { class: 'btn', text: 'Sair', on: { click: () => this.exit() } }))), 1000);
  }
  exit() {
    const { sys } = this; this.state = 'off'; this.sheet(null); this.clear(); this.onExit?.();
    sys.updaters.delete(this.frame); sys.arena = null; sys.state.game = sys.state.gameCapture = false; sys.worldApp = this.prevWorld || null;
    if (this.room) { sys.space.castShadows(false); sys.space.release(this.id); } sys.space.ghost = false;
    sys.scene.remove(this.root); this.root.traverse(o => { if (!o.isSprite) o.geometry?.dispose(); for (const m of [o.material].flat()) { m?.map?.userData?.own && m.map.dispose(); m?.dispose?.(); } });
    this.hud.hidden = true; this.hud.replaceChildren();
    sys.cards.only(false); document.getElementById('hud').classList.remove('gaming');
    sys.dock.summon(); sys.sound.play('close');
  }

  /* ---- placar ---- */
  #hud() {
    this.hud = document.getElementById('arena-hud'); const d = (c, ...k) => h('div', { class: c }, ...k);
    this.el = { bar: h('i'), left: h('span'), right: h('span'), top: d('ah-wave'), score: d('ah-score', '0'), combo: d('ah-combo'), hurt: d('ah-hurt'), banner: d('ah-banner') };
    this.el.barBox = d('ah-bar', this.el.bar);
    this.nums = Array.from({ length: 14 }, () => { const e = d('ah-dmg'); e.style.opacity = 0; return { e, t: 0, x: 0, y: 0 }; }); this.num = 0;
    this.hud.replaceChildren(this.el.hurt, ...this.nums.map(n => n.e), d('tl', this.el.barBox, d('ah-label', this.el.left, this.el.right)), d('tc', this.el.top), d('tr', d('', this.el.score, this.el.combo), iconButton('pause', 'Pausar', () => this.pause())), ...(this.extras?.() || []), this.el.banner);
    this.hud.classList.toggle('plain', !!this.plain); this.hud.hidden = true;
  }
  banner(text, sub = '') { const b = this.el.banner; b.textContent = text; if (sub) b.append(h('small', { text: sub })); b.classList.remove('go'); void b.offsetWidth; b.classList.add('go'); }
  /** Texto que sobe a partir de um ponto do mundo. */
  float(world, text, cls = '') { const s = this.sys.project(world); if (!s.front) return; const n = this.nums[this.num++ % this.nums.length], q = this.sys.toHud(s.x, s.y); n.t = 1; n.x = q.x + rand(-10, 10); n.y = q.y - 16; n.e.textContent = text; n.e.className = 'ah-dmg ' + cls; }
  pan(v) { return clamp(this.sys.project(v).cx / 3, -1, 1); }

  /* ---- entrada ---- */
  handEvents(hand, events) { if (this.state === 'playing') this.hands?.(hand, events); }
  reload() {}
  hover() { return null; }
  down() { return true; }

  #frame(dt) {
    if (this.state === 'paused') return;
    this.tick(dt);
    this.fx.u.uPx.value = this.sys.view.f * this.sys.renderer.getPixelRatio() / 620; this.fx.update(dt);
    this.shake *= Math.exp(-7 * dt);
    if (this.shake > .01) { const a = this.shake * .009, t = performance.now() * .05, { camera } = this.sys; camera.quaternion.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.sin(t * 1.7) * a, Math.cos(t * 1.3) * a, Math.sin(t * 2.1) * a * .7))); camera.updateMatrixWorld(); }
    for (const n of this.nums) if (n.t > 0) { n.t -= dt * 1.3; n.y -= dt * 60; const k = 1 - n.t; n.e.style.transform = `translate(${n.x}px, ${n.y}px) translate(-50%, -50%) scale(${k < .12 ? .5 + k * 5.5 : 1.1})`; n.e.style.opacity = clamp(n.t * 2.4, 0, 1); }
  }
}
