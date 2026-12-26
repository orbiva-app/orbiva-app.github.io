/**
 * cards.js: folhas que flutuam na frente da pessoa: menu e pausa dos jogos, tutorial, avisos que pedem uma escolha.
 *
 * Uma folha aberta fica mais perto que as janelas e é a única coisa que a mão alcança. Ela espera parada no
 * lugar; se a pessoa vira para outro lado, vem atrás. A barra branca embaixo leva a folha para onde se quiser.
 */
import * as THREE from 'three';
import { h, SpatialPanel, makeDrag, PX } from './window-manager.js';

const { clamp } = THREE.MathUtils, NEAR = .8, BAR = 58;      // NEAR: parte da distância das janelas; BAR: altura da barra de mover
const _e = new THREE.Euler(0, 0, 0, 'YXZ'), _q = new THREE.Quaternion(), _v = new THREE.Vector3(), _w = new THREE.Vector3();

class Card {
  constructor(all, node, { cls = '', size = null, spread = 1, onclose = null } = {}) {
    const { sys } = this.all = all; let from = null;
    this.sys = sys; this.size = size; this.spread = spread; this.onclose = onclose; this.wide = node.matches?.('.arena-card, .scan-card, .box-card');
    const grab = makeDrag(h('div', { class: 'win-grab', 'aria-label': 'Mover' }, h('i')), {
      start: p => { from = { d: sys.rayFrom(p.x, p.y).direction.clone(), q: this.rot.clone() }; this.held = true; this.el.classList.add('dragging'); sys.sound.play('grab'); },
      move: p => { _w.copy(sys.rayFrom(p.x, p.y).direction); this.goal.setFromUnitVectors(from.d, _w).multiply(from.q); this.#level(); },
      end: () => { this.held = false; this.awayT = 0; this.el.classList.remove('dragging'); sys.sound.play('release'); },
    });
    this.body = h('div', { class: 'card-body scroll' }, node);
    this.el = h('div', { class: 'card3d ' + cls }, this.body, h('div', { class: 'win-bar' }, grab));
    this.panel = new SpatialPanel(sys, this.el, { lambda: 16 }); this.panel.object.front = 1;
    this.rot = new THREE.Quaternion(); this.goal = new THREE.Quaternion(); this.awayT = this.shift = this.lift = 0;
    this.#ahead(this.goal); const last = all.last;                  // no lugar da folha que acabou de sair, para não pular
    if (last && performance.now() - last.t < 500) this.goal.copy(last.q); this.rot.copy(this.goal);
    this.panel.pose = this.rot; this.fit(); this.panel.place({ dist: sys.wm.R * NEAR, scale: 1 }, true); this.panel.show(true);
  }
  /** Direção em que a pessoa olha, com a folha em pé. Deitado no cinema, segue a tela. */
  #ahead(out) {
    const { sys } = this, lie = sys.cinema?.facing?.(); if (lie) return out.copy(lie);
    _v.set(0, 0, -1).applyQuaternion(sys.camera.quaternion); const p = Math.asin(clamp(_v.y, -1, 1));
    return out.setFromEuler(_e.set(clamp(p, -1.05, 1.05), Math.atan2(-_v.x, -_v.z), 0));
  }
  #level() { _v.set(0, 0, -1).applyQuaternion(this.goal); if (Math.abs(_v.y) < .9) this.goal.setFromEuler(_e.set(Math.asin(_v.y), Math.atan2(-_v.x, -_v.z), 0)); }
  /** Tamanho para caber na vista com folga. No óculos, só o miolo da lente é nítido. */
  fit() {
    const { sys, el } = this, { W, H, f, portrait } = sys.view, box = sys.box?.on, w = this.size?.(portrait) || { w: portrait ? 430 : this.wide ? 700 : 580 };
    if (this.w !== w.w || this.hh !== w.h) { this.w = w.w; this.hh = w.h; el.style.width = w.w + 'px'; this.body.style.height = w.h ? w.h + 'px' : ''; }
    const hh = el.offsetHeight + BAR; if (hh < 90) return; const k = box ? Math.min(f * .74 * this.spread / w.w, f * .62 * this.spread / hh) : Math.min(W * .95 / w.w, H * .93 / hh, H > 560 ? 1.5 : 1.25), dist = sys.wm.R * NEAR;
    this.panel.size = k * dist / (f * PX); this.panel.goal.dist = dist;
    // Com o teclado aberto, a folha sobe para ele não a cobrir. Sem ele, a barra de baixo também conta no meio da vista.
    const up = sys.keyboard?.isOpen ? (box ? .16 : Math.atan(H * .27 / f)) : Math.atan(BAR * k * .45 / f); this.lift = up;
  }
  update(dt) {
    const { sys } = this; this.fit();
    if (!this.held && this.el.isConnected) {
      this.#ahead(_q); const off = _q.angleTo(this.goal), lim = Math.atan(sys.view.W / 2 / sys.view.f) * .85 + .1;
      this.awayT = off > lim ? this.awayT + dt : 0; if (this.awayT > .45) this.come = true; if (this.come) { this.goal.slerp(_q, 1 - Math.exp(-dt * 6)); if (off < .04) { this.come = false; this.awayT = 0; } }
    }
    this.shift += (this.lift - this.shift) * (1 - Math.exp(-dt * 12));
    this.rot.slerp(_q.copy(this.goal).multiply(_tilt.setFromEuler(_e.set(this.shift, 0, 0))), 1 - Math.exp(-dt * (this.held ? 22 : 14))); this.panel.update(dt);
  }
  close() {
    const { all } = this; if (this.gone) return; this.gone = true; all.last = { q: this.goal.clone(), t: performance.now() };
    all.list = all.list.filter(c => c !== this); all.leaving.add(this); all.mark(); this.el.inert = true; this.panel.show(false);
    setTimeout(() => { this.panel.dispose(); all.leaving.delete(this); }, 290); this.onclose?.();
  }
}
const _tilt = new THREE.Quaternion();

export class Cards {
  static now = null;
  constructor(sys) { this.sys = sys; this.list = []; this.leaving = new Set(); Cards.now = this; }
  get top() { return this.list.at(-1) || null; }
  /** Há alguma folha na tela, nem que seja saindo? */
  get busy() { return this.list.length > 0 || this.leaving.size > 0; }
  mark() { document.body.classList.toggle('carded', this.list.length > 0); }
  open(node, opts) { const c = new Card(this, node, opts); this.list.push(c); this.mark(); this.sys.sound.play('open'); return c; }
  update(dt) { for (const c of this.list) c.update(dt); for (const c of this.leaving) c.panel.update(dt); }
  /** Num jogo, as janelas somem e só as folhas continuam à vista. */
  only(on) { this.alone = on; this.sys.stage.root.classList.toggle('only-cards', on); }
}

/** Abre uma folha com este cartão. Devolve { el, close }. */
export const openSheet = (node, opts) => Cards.now.open(node, opts);
