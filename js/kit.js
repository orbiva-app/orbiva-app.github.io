/**
 * kit.js: base dos apps de tela cheia da Loja. Junta mão e dedo num ponteiro só e resolve o que todos precisam:
 * velocidade, ponta do dedo, botões que a pinça também aperta, lugar no chão, na mesa ou na parede.
 * Quem herda escreve build(), play(), step(dt), clear() e, se quiser, grab(p), drag(p, dt), drop(p).
 */
import * as THREE from 'three';
import { h, icon } from './window-manager.js';
import { canvasTexture } from './apps.js';
import { Game } from './game.js';

export const { clamp, lerp, smoothstep } = THREE.MathUtils, TAU = Math.PI * 2, UP = new THREE.Vector3(0, 1, 0);
export const col = hex => new THREE.Color(hex);
export const std = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: .6, metalness: .05, ...o });
export const ease = (a, b, l, dt) => a + (b - a) * (1 - Math.exp(-l * dt));
export const own = t => { t.userData.own = true; t.anisotropy = 4; return t; };
/** Texto num cartaz que sempre encara a pessoa. set(texto) troca. */
export function label(text = '', { size = .1, color = '#fff', bg = 'rgba(8,13,24,.8)', px = 256 } = {}) {
  const c = document.createElement('canvas'); c.width = px * 2; c.height = px / 2; const t = own(new THREE.CanvasTexture(c)); t.colorSpace = THREE.SRGBColorSpace; const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true, depthTest: false, depthWrite: false })); s.renderOrder = 30;
  s.set = v => { if (s.text === v) return s; s.text = v; const g = c.getContext('2d'), H = c.height, W = c.width; g.clearRect(0, 0, W, H); g.font = `700 ${H * .56}px -apple-system, "Segoe UI", sans-serif`; const w = Math.min(W - 8, g.measureText(v).width + H * .6); if (bg) { g.fillStyle = bg; g.beginPath(); g.roundRect((W - w) / 2, H * .06, w, H * .88, H * .3); g.fill(); } g.fillStyle = color; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(v, W / 2, H * .53, W - H * .5); t.needsUpdate = true; return s; };
  s.scale.set(size * 4, size, 1); s.set(text); return s;
}

export class Play extends Game {
  constructor(sys, o) { super(sys, o); this.ptr = new Map(); this.bars = []; this.showHands = true; if (o.verb) this.verb = o.verb; if (o.plain) this.plain = true; }
  open() { this.bars = []; this.ptr.clear(); super.open(); }
  step() {} grab() {} drag() {} drop() {}
  get U() { return Math.max(this.sys.view.W, this.sys.view.H); }
  get unit() { return Math.min(this.sys.view.W, this.sys.view.H); }

  /* ---- ponteiros ---- */
  hands(hand, events) { for (const e of events) { if (e === 'pinchstart') (hand._start = true); else if (e === 'pinchend' || e === 'pinchcancel') hand._stop = true; } }
  down(p) { if (this.state !== 'playing') return true; const q = { key: p.id, kind: 'touch', src: p, x: p.x, y: p.y, cx: p.x, cy: p.y, vx: 0, vy: 0, down: true, t: 0, side: p.x < this.sys.view.W / 2 ? 'left' : 'right', size: 1, dsize: 0 }; this.ptr.set(q.key, q); this.#start(q); return true; }
  up(p) { const q = this.ptr.get(p.id); if (!q) return; q.x = p.x; q.y = p.y; q.down = false; this.ptr.delete(p.id); this.drop(q); }
  #start(q) { q.x0 = q.x; q.y0 = q.y; q.t0 = performance.now(); q.held = 0; this.grab(q); }
  tick(dt) { if (this.state === 'playing') this.#point(dt); this.step(dt, this.state === 'playing'); }
  #point(dt) {
    const { U } = this, k = Math.min(1, dt * 20);
    for (const hand of this.sys.hands.hands) {
      let q = this.ptr.get(hand.side);
      if (!hand.visible) { if (q) { this.ptr.delete(hand.side); if (q.down) { q.down = false; q.lost = true; this.drop(q); } } hand._start = hand._stop = false; continue; }
      const s = hand.shown, x = s[24] * U, y = s[25] * U, cx = (s[27] + s[0] * .35 + s[15] * .3 + s[51] * .3) / 1.95 * U, cy = (s[28] + s[1] * .35 + s[16] * .3 + s[52] * .3) / 1.95 * U, size = Math.hypot(s[27] - s[0], s[28] - s[1]) * U;
      if (!q) { q = { key: hand.side, kind: 'hand', side: hand.side, hand, x, y, cx, cy, vx: 0, vy: 0, cvx: 0, cvy: 0, size, dsize: 0, t: 0, down: false }; this.ptr.set(q.key, q); }
      q.vx += ((x - q.x) / dt - q.vx) * k; q.vy += ((y - q.y) / dt - q.vy) * k; q.cvx += ((cx - q.cx) / dt - q.cvx) * k; q.cvy += ((cy - q.cy) / dt - q.cvy) * k; q.dsize += (Math.log(size / q.size) / dt - q.dsize) * k;
      q.px = q.x; q.py = q.y; Object.assign(q, { x, y, cx, cy, size, fist: hand.fist, pinching: hand.pinching }); q.t += dt;
      const b = this.#button(q.pinchX = (s[12] + s[24]) / 2 * U, q.pinchY = (s[13] + s[25]) / 2 * U); if (b !== q.near) { q.near?.classList.remove('near'); b?.classList.add('near'); q.near = b; }
      // Barra comprida: a mão perto da ponta faz ela correr.
      const S = this.sys.toScreen(q.pinchX, q.pinchY); for (const el of this.bars) if (el.scrollWidth > el.clientWidth + 4) { const r = el.getBoundingClientRect(); const e = (r.width || 1) * .1; if (S.y > r.top - 14 && S.y < r.bottom + 14) { if (S.x > r.right - e && S.x < r.right + 40) el.scrollLeft += 340 * dt; else if (S.x < r.left + e && S.x > r.left - 40) el.scrollLeft -= 340 * dt; } }
      if (hand._start) { hand._start = false; if (b) { b.click(); this.sys.sound.play('click'); q.ui = true; } else { q.down = true; this.#start(q); } }
      if (q.down) { q.held += dt; this.drag(q, dt); }
      if (hand._stop) { hand._stop = false; q.ui = false; if (q.down) { q.down = false; this.drop(q); } }
    }
    for (const q of this.ptr.values()) if (q.kind === 'touch') { const { x, y } = q.src; q.vx += ((x - q.x) / dt - q.vx) * k; q.vy += ((y - q.y) / dt - q.vy) * k; q.px = q.x; q.py = q.y; q.cvx = q.vx; q.cvy = q.vy; q.x = q.cx = q.pinchX = x; q.y = q.cy = q.pinchY = y; q.t += dt; q.held += dt; this.drag(q, dt); }
  }
  /** Botão da barra perto da pinça: a mão também aperta os botões da tela. */
  #button(x, y) { ({ x, y } = this.sys.toScreen(x, y)); let best = null, bd = this.sys.box.on ? 9 : 20; for (const b of this.hud.querySelectorAll('button')) { const r = b.getBoundingClientRect(); if (!r.width) continue; const d = Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom)); if (d < bd) { bd = d; best = b; } } return best; }

  /* ---- geometria ---- */
  /** Ponto do mundo que aparece em (x, y) na tela, a z metros da câmera. */
  at(x, y, z, out = new THREE.Vector3()) { const { view, camera } = this.sys; return out.set((x - view.W / 2) / view.f * z, -(y - view.H / 2) / view.f * z, -z).applyMatrix4(camera.matrixWorld); }
  /** Direção para a frente da pessoa, no plano do chão. */
  ahead(side = 0) { const a = (this.front || 0) + side; return new THREE.Vector3(-Math.sin(a), 0, -Math.cos(a)); }
  /** Onde o raio de (x, y) encosta: móvel, parede ou chão. */
  surface(x, y, max = 9) {
    const { space } = this.sys, r = this.sys.rayFrom(x, y, this._sr ??= new THREE.Ray()), o = r.origin, d = r.direction; let t = Math.min(max, space.raycast(r, max)); const f = d.y < -.02 ? -o.y / d.y : Infinity, room = t < max && t < f - .03; if (!room) t = f;
    if (!(t < max)) return null; const p = o.clone().addScaledVector(d, t), n = new THREE.Vector3(0, 1, 0); if (room) space.volume.normal(p.x, p.y, p.z, n); else p.y = 0; return { p, n, d: t, room };
  }
  /** Parede à frente, ou um lugar no ar quando não há sala escaneada: { p, n, wall }. */
  frontWall(y, dist, look = false) {
    const { camera, gyro, space } = this.sys, a = look ? gyro.yaw : this.front, dir = new THREE.Vector3(-Math.sin(a), 0, -Math.cos(a)), o = camera.position.clone().setY(y), hit = space.wall({ origin: o, direction: dir }, 6);
    if (hit?.d > .8) return { p: o.addScaledVector(dir, hit.d), n: hit.n.clone(), wall: true, d: hit.d }; return { p: o.addScaledVector(dir, dist), n: dir.negate(), wall: false, d: dist };
  }
  /** Prende um grupo numa parede: +Z sai dela. */
  stick(g, w, off = .02) { g.position.copy(w.p).addScaledVector(w.n, off); g.rotation.set(0, Math.atan2(w.n.x, w.n.z), 0); g.updateMatrixWorld(true); }
  light(...m) { for (const o of m) { o.castShadow = true; o.receiveShadow = true; } return m[0]; }

  /* ---- barra de ferramentas ---- */
  /** itens: [id, ícone ou texto, título]. on(id) é chamado ao tocar; devolver false não marca. */
  bar(items, value, on, { toggle = true } = {}) {
    const el = h('div', { class: 'gbar', role: 'toolbar' }), set = v => { for (const b of el.children) b.classList.toggle('on', toggle && b.dataset.v === String(v)); };
    for (const [id, ic, title] of items) el.append(h('button', { type: 'button', data: { v: id }, 'aria-label': title || ic, title, html: ic.startsWith?.('#') ? `<i class="dot" style="background:${ic}"></i>` : /<svg[^>]*></.test(icon(ic).replace('></svg>', '')) ? icon(ic) + (title ? `<span>${title}</span>` : '') : `<span>${ic}</span>`, on: { pointerdown: e => e.stopPropagation(), click: () => { if (on(id) !== false && toggle) set(id); } } }));
    el.set = set; set(value); this.bars.push(el); return el;
  }
  stats() { return []; }
}
export { canvasTexture };
