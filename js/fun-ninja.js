/** fun-ninja.js: Ninja de Frutas. A mão (ou o dedo) é a lâmina; as frutas se partem no ângulo do golpe. */
import * as THREE from 'three';
import { segmented } from './window-manager.js';
import { rand, store } from './apps.js';
import { Play, clamp, col, std, TAU } from './kit.js';

const KINDS = {
  melancia: { r: .125, skin: '#2f9440', flesh: '#ff4a55', juice: '#ff5560', pts: 1, line: '#0e5a24', seed: '#1d1010' }, laranja: { r: .085, skin: '#ff9422', flesh: '#ffc46b', juice: '#ffab3a', pts: 2 }, limao: { r: .072, skin: '#d7ea3a', flesh: '#f4ffb0', juice: '#e6ff5a', pts: 3 },
  maca: { r: .082, skin: '#e0283a', flesh: '#fff3d4', juice: '#ffe2a8', pts: 2 }, kiwi: { r: .070, skin: '#8a6236', flesh: '#8fd64a', juice: '#a4ee5a', pts: 3, seed: '#20300c' }, coco: { r: .105, skin: '#6b4526', flesh: '#ffffff', juice: '#ffffff', pts: 4 },
  gelo: { r: .090, skin: '#8feaff', flesh: '#e8fdff', juice: '#9af0ff', pts: 5, glow: 1 }, ouro: { r: .080, skin: '#ffc21f', flesh: '#fff0b0', juice: '#ffd84a', pts: 25, glow: 1 }, bomba: { r: .090, skin: '#23262e', juice: '#ff7a2a', bomb: 1 },
};
const COMMON = ['melancia', 'laranja', 'limao', 'maca', 'kiwi', 'coco'], Z = 1.9, G = 2.9;

export class Ninja extends Play {
  constructor(sys) { super(sys, { id: 'ninja', title: 'Ninja de Frutas', icon: 'fruit', color: 'g-green', room: false, tips: [['Cortar', 'Passe a mão rápido por cima da fruta. O dedo na tela também corta.'], ['Combo', 'Três frutas no mesmo golpe valem o dobro.'], ['Especiais', 'Gelo deixa tudo lento, ouro vale 25 e bomba tira uma vida.']] }); this.mode = store.get('ninja.mode', 'classic'); }
  options() { return [segmented([['classic', '3 vidas'], ['time', '60 segundos'], ['zen', 'Sem bombas']], this.mode, v => { this.mode = v; store.set('ninja.mode', v); })]; }
  build() {
    this.geo = new THREE.SphereGeometry(1, 28, 20); this.half = new THREE.SphereGeometry(1, 28, 12, 0, TAU, 0, Math.PI / 2); this.disc = new THREE.CircleGeometry(1, 28).rotateX(Math.PI / 2); this.mats = {};
    for (const [k, K] of Object.entries(KINDS)) this.mats[k] = [std(K.skin, { roughness: K.bomb ? .35 : .45, metalness: K.bomb ? .6 : 0, emissive: K.glow ? K.skin : '#000', emissiveIntensity: K.glow ? .45 : 0 }), std(K.flesh || '#fff', { roughness: .7, emissive: K.flesh || '#000', emissiveIntensity: .14 })];
    this.fuse = new THREE.MeshBasicMaterial({ color: 0xffb04a }); this.items = []; this.trails = new Map();
  }
  clear() { for (const f of this.items || []) this.root.remove(f.m); this.items = []; for (const t of this.trails?.values() || []) this.root.remove(t.m); this.trails?.clear(); }
  play() { this.lives = 3; this.time = this.mode === 'classic' ? 0 : 60; this.next = .6; this.wave = 0; this.slow = 0; this.cuts = 0; this.bestCombo = 0; this.recent = []; this.banner('Corte!', this.mode === 'classic' ? 'Não deixe cair três' : '60 segundos'); this.#paint(); }
  #paint() { const e = this.el; e.score.textContent = this.score; e.bar.style.width = (this.mode === 'classic' ? this.lives / 3 : this.time / 60) * 100 + '%'; e.left.textContent = this.mode === 'classic' ? '♥'.repeat(Math.max(0, this.lives)) : `${Math.ceil(this.time)}s`; e.right.textContent = this.slow > 0 ? 'LENTO' : ''; }
  #spawn(kind, delay = 0) {
    const K = KINDS[kind], g = new THREE.Group(), body = new THREE.Mesh(this.geo, this.mats[kind][0]); g.add(body); g.scale.setScalar(K.r); if (kind === 'melancia') body.scale.set(1.2, 1, 1); if (kind === 'limao') body.scale.set(1.25, 1, 1);
    if (K.bomb) { const s = new THREE.Mesh(this.geo, this.fuse); s.scale.setScalar(.2); s.position.y = 1.15; g.add(s); }
    const { view } = this.sys, hh = view.H / 2 / view.f * Z, hw = Math.min(view.W / 2 / view.f * Z, 1.5), x = rand(-.72, .72) * hw, rise = hh * rand(1.45, 1.8), vy = Math.sqrt(2 * G * rise); this.root.add(g); g.visible = false;
    this.items.push({ m: g, kind, K, x, y: -hh - K.r * 1.2, z: rand(-.12, .12), vx: -x / (vy / G) * rand(.1, .75), vy, w: new THREE.Vector3(rand(-3, 3), rand(-3, 3), rand(-3, 3)), wait: delay, hh, live: true });
  }
  /** Lugar da fruta: sempre no campo de visão de frente, onde o jogo começou. */
  #world(f, out) { const s = Math.sin(this.front), c = Math.cos(this.front), h = this.home, z = Z + f.z; return out.set(h.x - s * z + c * f.x, h.y + f.y, h.z - c * z - s * f.x); }
  #cut(f, ang, p) {
    const { K, kind } = f, at = f.m.position; f.live = false; this.root.remove(f.m); const pan = this.pan(at);
    if (K.bomb) { this.fx.burst(at, col(K.juice), 90, 3.6, 90, .9); this.shake = 1; this.sys.sound.play('explosion', { big: true, pan }); this.el.hurt.style.opacity = .8; navigator.vibrate?.(120); if (this.mode === 'classic') { this.lives--; this.float(at, 'Bomba!', 'bad'); } else { this.score = Math.max(0, this.score - 15); this.float(at, '-15', 'bad'); } for (const o of this.items) if (o.live && !o.K.bomb) o.vy *= .4; if (this.mode === 'classic' && this.lives <= 0) this.#end(); return this.#paint(); }
    for (const s of [1, -1]) { const g = new THREE.Group(), a = new THREE.Mesh(this.half, this.mats[kind][0]), b = new THREE.Mesh(this.disc, this.mats[kind][1]); if (s < 0) a.rotation.x = b.rotation.x = Math.PI; b.material.side = THREE.DoubleSide; g.add(a, b); g.scale.setScalar(K.r); g.position.copy(at); g.rotation.set(0, this.front, 0); g.rotateZ(-ang); this.root.add(g); const nx = Math.sin(ang) * s, ny = Math.cos(ang) * s; this.items.push({ m: g, half: true, K, x: f.x, y: f.y, z: f.z, vx: f.vx + nx * .55, vy: Math.max(f.vy, .1) + ny * .5 + .3, w: new THREE.Vector3(rand(-5, 5), 0, rand(-4, 4)), wait: 0, hh: f.hh }); }
    this.fx.burst(at, col(K.juice), 34, 1.9, 52, .7); this.sys.sound.play('slash', { f: 420 + K.pts * 60, pan }); this.sys.sound.noise({ d: .16, g: .22, ff: 900, ft: 300, q: .8, pan, bus: 'fx' }); navigator.vibrate?.(14);
    const now = performance.now(); this.recent = this.recent.filter(t => now - t < 300); this.recent.push(now); const n = this.recent.length; this.cuts++; const pts = K.pts * (n >= 3 ? 2 : 1); this.score += pts; this.float(at, `+${pts}`, n >= 3 || K.glow ? 'head' : ''); this.bestCombo = Math.max(this.bestCombo, n);
    if (n === 3 || n === 5) { this.banner(`Combo de ${n}`, 'Pontos em dobro'); this.sys.sound.play('power'); } if (kind === 'gelo') { this.slow = 5; this.banner('Gelado', 'Tudo mais lento'); } this.#paint();
  }
  #end() { this.over([[this.score, 'Pontos'], [this.cuts, 'Frutas'], [this.bestCombo, 'Melhor combo']], this.mode === 'classic' ? 'Acabaram as vidas' : 'Acabou o tempo'); }
  #blade(p) {
    let t = this.trails.get(p.key); const N = 12; if (!t) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 6), 3).setUsage(THREE.DynamicDrawUsage)); const idx = []; for (let i = 0; i < N - 1; i++) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2); g.setIndex(idx); const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: p.side === 'left' ? 0x9fe8ff : 0xffe0b0, transparent: true, opacity: .85, side: THREE.DoubleSide, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending })); m.frustumCulled = false; m.renderOrder = 20; this.root.add(m); this.trails.set(p.key, t = { m, pts: [] }); }
    const fast = Math.hypot(p.vx, p.vy) > this.unit * 1.1; t.pts.unshift({ x: p.x, y: p.y }); if (!fast) t.pts.splice(Math.max(2, t.pts.length - 2)); t.pts.length = Math.min(N, t.pts.length); const a = t.m.geometry.attributes.position, V = this._v ??= new THREE.Vector3();
    for (let i = 0; i < N; i++) { const q = t.pts[Math.min(i, t.pts.length - 1)], r = t.pts[Math.min(i + 1, t.pts.length - 1)], d = Math.hypot(q.x - r.x, q.y - r.y) || 1, w = (1 - i / N) * this.unit * .016, nx = -(q.y - r.y) / d * w, ny = (q.x - r.x) / d * w; this.at(q.x + nx, q.y + ny, .7, V).toArray(a.array, i * 6); this.at(q.x - nx, q.y - ny, .7, V).toArray(a.array, i * 6 + 3); } a.needsUpdate = true; t.m.visible = true; t.seen = this.clock; return fast;
  }
  step(dt, on) {
    this.clock = (this.clock || 0) + dt; this.el.hurt.style.opacity = Math.max(0, this.el.hurt.style.opacity - dt * 1.6); this.slow = Math.max(0, this.slow - dt); const k = dt * (this.slow > 0 ? .4 : 1);
    if (on) {
      if (this.mode !== 'classic') { const w = this.time; this.time -= dt; if (this.time < 5 && Math.ceil(w) !== Math.ceil(this.time)) this.sys.sound.play('tick'); if (this.time <= 0) { this.time = 0; this.#end(); } if (Math.ceil(w) !== Math.ceil(this.time)) this.#paint(); }
      if ((this.next -= k) <= 0) { this.wave++; const n = clamp(1 + Math.floor(this.wave / 4) + Math.floor(rand(0, 2.4)), 1, 7), quick = this.wave % 6 === 0; for (let i = 0; i < n; i++) { const r = Math.random(); this.#spawn(r < .03 ? 'ouro' : r < .07 ? 'gelo' : COMMON[Math.floor(Math.random() * 6)], quick ? i * .16 : i * rand(.02, .14)); } if (this.mode !== 'zen' && this.wave > 2 && Math.random() < Math.min(.55, .16 + this.wave * .015)) this.#spawn('bomba', rand(0, .4)); this.next = clamp(2.5 - this.wave * .045, 1.15, 2.5) + (quick ? n * .16 : 0); this.sys.sound.tone({ f: 170, to: 330, d: .16, g: .08, type: 'triangle', bus: 'fx' }); }
      for (const p of this.ptr.values()) {
        if (!this.#blade(p) || p.px == null) continue; const dx = p.x - p.px, dy = p.y - p.py, L = Math.hypot(dx, dy) || 1; for (const f of [...this.items]) { if (!f.live || f.wait > 0) continue; const s = this.sys.project(f.m.position); if (!s.front) continue; const R = f.K.r / s.depth * this.sys.view.f * 1.22 + (p.kind === 'hand' ? this.unit * .025 : 6), u = clamp(((s.x - p.px) * dx + (s.y - p.py) * dy) / (L * L), 0, 1); if (Math.hypot(p.px + dx * u - s.x, p.py + dy * u - s.y) < R) this.#cut(f, Math.atan2(dy, dx), p); }
      }
    }
    for (const t of this.trails.values()) if (this.clock - (t.seen || 0) > .1) t.m.visible = false;
    const q = this._q ??= new THREE.Quaternion(), e = this._e ??= new THREE.Euler();
    for (const f of this.items) { if (f.wait > 0) { f.wait -= k; continue; } f.m.visible = true; f.vy -= G * k; f.x += f.vx * k; f.y += f.vy * k; if (this.home) this.#world(f, f.m.position); f.m.quaternion.multiply(q.setFromEuler(e.set(f.w.x * k, f.w.y * k, f.w.z * k))); if (f.K.bomb && Math.random() < .5) this.fx.burst(f.m.position, col('#ffb04a'), 1, .4, 26, .35); if (f.K.glow && f.live && Math.random() < .35) this.fx.burst(f.m.position, col(f.K.juice), 1, .3, 26, .5); }
    const gone = this.items.filter(f => f.vy < 0 && f.y < -f.hh - .3); if (gone.length) { this.items = this.items.filter(f => !gone.includes(f)); for (const f of gone) { this.root.remove(f.m); if (on && f.live && !f.K.bomb && this.mode === 'classic' && this.state === 'playing') { this.lives--; this.sys.sound.play('miss'); this.el.hurt.style.opacity = .4; this.#paint(); if (this.lives <= 0) this.#end(); } } }
  }
}
