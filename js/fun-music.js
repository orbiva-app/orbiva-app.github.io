/** fun-music.js: Bateria Aérea e Piano na Mesa. Todo o som é feito na hora, sem arquivos. */
import * as THREE from 'three';
import { h, segmented } from './window-manager.js';
import { merge, store } from './apps.js';
import { Play, canvasTexture, clamp, col, ease, own, std, TAU, UP } from './kit.js';

/* ---- sons ---- */
const KIT = {
  kick: (s, v, at) => { s.tone({ f: 150, to: 42, d: .34, g: .95 * v, at, bus: 'fx' }); s.noise({ d: .02, g: .3 * v, ff: 2400, q: .7, at, bus: 'fx' }); },
  snare: (s, v, at) => { s.tone({ f: 210, to: 150, d: .13, g: .42 * v, type: 'triangle', at, bus: 'fx' }); s.noise({ d: .2, g: .55 * v, ff: 3400, ft: 2100, q: .5, at, bus: 'fx', rev: .1 }); },
  hat: (s, v, at) => s.noise({ d: .06, g: .3 * v, ff: 9500, q: .8, type: 'highpass', at, bus: 'fx' }), open: (s, v, at) => s.noise({ d: .38, g: .28 * v, ff: 8200, q: .6, type: 'highpass', at, bus: 'fx' }),
  tom1: (s, v, at) => s.tone({ f: 260, to: 150, d: .3, g: .75 * v, at, bus: 'fx', rev: .1 }), tom2: (s, v, at) => s.tone({ f: 190, to: 105, d: .36, g: .8 * v, at, bus: 'fx', rev: .1 }), floor: (s, v, at) => s.tone({ f: 125, to: 64, d: .48, g: .9 * v, at, bus: 'fx', rev: .1 }),
  crash: (s, v, at) => { s.noise({ d: 1.7, g: .36 * v, ff: 6200, ft: 4200, q: .35, type: 'highpass', at, bus: 'fx', rev: .3 }); s.tone({ f: 3170, d: .5, g: .02 * v, type: 'square', at, bus: 'fx' }); }, ride: (s, v, at) => { s.tone({ f: 4300, d: .55, g: .05 * v, type: 'triangle', at, bus: 'fx' }); s.tone({ f: 2890, d: .7, g: .04 * v, type: 'square', lp: 6000, at, bus: 'fx' }); s.noise({ d: .5, g: .13 * v, ff: 9000, q: .7, type: 'highpass', at, bus: 'fx' }); },
};
const PADS = [['crash', -.62, .30, .17, 1], ['tom1', -.17, .12, .125], ['tom2', .17, .12, .135], ['ride', .62, .27, .18, 1], ['hat', -.56, -.06, .135, 1], ['snare', -.22, -.17, .15], ['kick', .06, -.36, .17], ['floor', .47, -.17, .17]], COLORS = { kick: '#ff9b3a', snare: '#ff4d6a', tom1: '#4ea4ff', tom2: '#4ed0ff', floor: '#8a6bff' };
/** Bases: 16 passos por compasso. */
const LOOPS = { none: ['Sem base'], rock: ['Rock', 112, { hat: 'x.x.x.x.x.x.x.x.', bass: [40, 0, 40, 0, 0, 0, 43, 0, 45, 0, 45, 0, 0, 0, 43, 0] }], funk: ['Funk', 130, { kick: 'x..x..x.....x...', snare: '...x..x....x..x.', bass: [36, 0, 0, 36, 0, 0, 39, 0, 0, 0, 0, 0, 34, 0, 0, 0] }], samba: ['Samba', 100, { hat: 'xxxxxxxxxxxxxxxx', kick: 'x..xx..xx..xx..x', bass: [38, 0, 0, 38, 45, 0, 0, 45, 43, 0, 0, 43, 45, 0, 0, 45] }], lofi: ['Lo-fi', 78, { hat: 'x.x.x.xxx.x.x.x.', kick: 'x.......x.x.....', bass: [33, 0, 0, 0, 0, 0, 36, 0, 40, 0, 0, 0, 38, 0, 0, 0] }] };
const hz = n => 440 * 2 ** ((n - 69) / 12);

export class Drums extends Play {
  constructor(sys) { super(sys, { id: 'drums', title: 'Bateria Aérea', icon: 'drum', color: 'g-red', room: false, plain: true, verb: 'Tocar', tips: [['Tocar', 'Bata a ponta do dedo de cima para baixo. O dedo na tela também toca.'], ['Força', 'Mão rápida, som forte.'], ['Gravar', 'Toque em Gravar, faça quatro tempos ou mais e pare: ela repete sozinha.']] }); this.loop = 'none'; }
  extras() { this.tools = this.bar([['rec', '●', 'Gravar'], ...Object.entries(LOOPS).map(([k, v]) => [k, v[0]])], 'none', id => { if (id === 'rec') { this.#rec(); return false; } this.loop = id; this.pos = 0; this.nextT = 0; }); this.tools.classList.add('top'); this.recBtn = this.tools.firstChild; this.recBtn.replaceChildren(h('span', { text: 'Gravar' })); return [this.tools]; }
  build() {
    this.kit = new THREE.Group(); this.root.add(this.kit); const chrome = std('#d9dee6', { metalness: .95, roughness: .2 }), skin = std('#f6f2e8', { roughness: .6 }), brass = std('#d9a53a', { metalness: .9, roughness: .28, side: THREE.DoubleSide });
    this.pads = PADS.map(([id, x, y, r, cym]) => { const g = new THREE.Group(); g.position.set(x, y, cym ? -.08 : 0); g.rotation.x = cym ? .32 : .45; const glow = new THREE.Mesh(new THREE.RingGeometry(r * .9, r * 1.12, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: COLORS[id] || '#ffd27a', transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false })); glow.position.y = .02; if (cym) g.add(new THREE.Mesh(new THREE.LatheGeometry([[0, .024], [.02, .022], [.036, .008], [r, -.006], [r, -.008]].map(p => new THREE.Vector2(...p)), 48), brass)); else { const H = id === 'kick' ? .2 : id === 'floor' ? .2 : .12, sh = new THREE.Mesh(new THREE.CylinderGeometry(r, r, H, 40, 1, true).translate(0, -H / 2, 0), std(COLORS[id], { roughness: .3, metalness: .3 })), top = new THREE.Mesh(new THREE.CircleGeometry(r * .97, 40).rotateX(-Math.PI / 2), skin); g.add(sh, top, new THREE.Mesh(merge([new THREE.TorusGeometry(r, .008, 8, 44).rotateX(Math.PI / 2), new THREE.TorusGeometry(r, .007, 8, 44).rotateX(Math.PI / 2).translate(0, -H, 0)]), chrome)); } g.add(glow); this.kit.add(g); return { id, g, r, glow, hit: 0, cym, base: g.rotation.x, x0: x, y0: y }; });
    this.kit.visible = false; this.tape = null;
  }
  clear() { if (this.kit) this.kit.visible = false; this.tape = null; this.recOn = false; this.recBtn?.classList.remove('on'); }
  play() { const d = this.ahead(), tall = this.sys.view.W < this.sys.view.H, tight = tall ? .52 : 1; for (const p of this.pads) p.g.position.x = tall && Math.abs(p.x0) > .4 ? p.x0 * .72 : p.x0; this.kit.position.copy(this.home).addScaledVector(d, .95); this.kit.position.y -= .035; this.kit.rotation.y = this.front; this.kit.scale.setScalar(tight); this.kit.visible = true; this.clock = 0; this.nextT = 0; this.pos = 0; this.banner('Pode bater', 'Escolha uma base embaixo'); }
  #rec() { if (this.recOn) { this.recOn = false; this.recBtn.firstChild.textContent = 'Apagar'; this.tape.len = Math.max(.6, this.clock - this.tape.t0); this.tape.loop = true; this.tape.pos = 0; this.tape.last = 0; this.sys.sound.play('snap'); } else if (this.tape?.loop) { this.tape = null; this.recBtn.firstChild.textContent = 'Gravar'; this.recBtn.classList.remove('on'); } else { this.recOn = true; this.tape = { t0: this.clock, ev: [] }; this.recBtn.firstChild.textContent = 'Parar'; this.recBtn.classList.add('on'); } }
  #hit(p, v, user = true) { KIT[p.id](this.sys.sound, v, 0); p.hit = Math.max(p.hit, v); const at = p.g.getWorldPosition(this._h ??= new THREE.Vector3()); this.fx.burst(at, col(COLORS[p.id] || '#ffd27a'), Math.round(6 + v * 16), 1.2, 30, .4); if (user) { navigator.vibrate?.(10); if (this.recOn) this.tape.ev.push([this.clock - this.tape.t0, p, v]); } }
  #at(x, y) { const V = this._v ??= new THREE.Vector3(); let best = null, bd = 1; for (const p of this.pads) { const s = this.sys.project(p.g.getWorldPosition(V)); if (!s.front) continue; const R = p.r * this.kit.scale.x / s.depth * this.sys.view.f, d = Math.hypot((x - s.x) / (R * 1.12), (y - s.y) / (R * .85)); if (d < bd) { bd = d; best = p; } } return best; }
  grab(p) { if (p.kind !== 'touch') return; const k = this.#at(p.x, p.y); if (k) this.#hit(k, .85); }
  step(dt, on) {
    if (!on) return; this.clock += dt; const s = this.sys.sound, now = s.ctx?.currentTime || 0;
    for (const q of this.ptr.values()) {
      if (q.kind !== 'hand') continue; const v = q.vy / this.unit; q.cool = Math.max(0, (q.cool || 0) - dt); q.peak = v > (q.peak || 0) ? v : q.peak * Math.exp(-9 * dt);
      // A batida vale no freio da mão: rápida para baixo e, de repente, mais devagar.
      if (!q.cool && q.peak > .95 && v < q.peak * .62) { const k = this.#at(q.x, q.y - q.vy * .012); if (k) { this.#hit(k, clamp(.35 + q.peak * .18, .4, 1)); q.cool = .09; } q.peak = 0; }
    }
    const L = LOOPS[this.loop]; if (L[1] && now) { if (this.nextT < now) this.nextT = now + .05; while (this.nextT < now + .14) { const at = this.nextT - now, i = this.pos++ % 16, P = L[2]; for (const k of ['kick', 'snare', 'hat']) if (P[k]?.[i] === 'x') KIT[k](s, k === 'hat' ? .35 : .55, at); if (P.bass[i]) s.tone({ f: hz(P.bass[i]), d: .26, g: .26, type: 'triangle', lp: 700, at, bus: 'fx' }); this.nextT += 60 / L[1] / 4; } }
    const T = this.tape; if (T?.loop) { const a = T.pos; T.pos += dt; for (const [t, p, v] of T.ev) if (t >= a && t < T.pos) this.#hit(p, v, false); if (T.pos >= T.len) T.pos = 0; }
    for (const p of this.pads) { p.hit = Math.max(0, p.hit - dt * 4); p.glow.material.opacity = p.hit; p.glow.scale.setScalar(1 + (1 - p.hit) * .12); p.g.rotation.x = p.base + (p.cym ? Math.sin(this.clock * 26) * p.hit * .16 : p.hit * .05); p.g.position.y = p.y0 - (p.cym ? 0 : p.hit * .012); }
  }
}

const SONGS = { free: ['Livre'], brilha: ['Brilha, Brilha', '60 60 67 67 69 69 67- 65 65 64 64 62 62 60- 67 67 65 65 64 64 62- 67 67 65 65 64 64 62- 60 60 67 67 69 69 67- 65 65 64 64 62 62 60-'], ode: ['Ode à Alegria', '64 64 65 67 67 65 64 62 60 60 62 64 64 62 62- 64 64 65 67 67 65 64 62 60 60 62 64 62 60 60-'], parabens: ['Parabéns', '60 60 62 60 65 64- 60 60 62 60 67 65- 60 60 72 69 65 64 62- 70 70 69 65 67 65-'], jingle: ['Bate o Sino', '64 64 64- 64 64 64- 64 67 60 62 64- 65 65 65 65 65 64 64 64 62 62 64 62- 67-'] };
const VOICES = { piano: ['Piano', (s, f, v) => { s.tone({ f, d: 1.7, g: .30 * v, type: 'triangle', lp: f * 6, lpTo: f * 1.5, bus: 'fx', rev: .18 }); s.tone({ f: f * 2.001, d: .9, g: .09 * v, bus: 'fx' }); s.tone({ f: f * 3.01, d: .35, g: .035 * v, bus: 'fx' }); s.noise({ d: .018, g: .05 * v, ff: 2800, q: 1, bus: 'fx' }); }], organ: ['Órgão', (s, f, v) => [1, 2, 3, 4].forEach((k, i) => s.tone({ f: f * k, d: .9, g: [.16, .10, .05, .04][i] * v, a: .02, bus: 'fx', rev: .25 }))], box: ['Caixinha', (s, f, v) => { s.tone({ f: f * 2, d: 1.5, g: .2 * v, bus: 'fx', rev: .45 }); s.tone({ f: f * 5.4, d: .25, g: .05 * v, bus: 'fx' }); }], synth: ['Sintetizador', (s, f, v) => { s.tone({ f, d: .6, g: .13 * v, type: 'sawtooth', lp: 2600, lpTo: 500, bus: 'fx', rev: .2 }); s.tone({ f: f * 1.006, d: .6, g: .13 * v, type: 'sawtooth', lp: 2600, lpTo: 500, bus: 'fx' }); }] };
const NAMES = ['Dó', '', 'Ré', '', 'Mi', 'Fá', '', 'Sol', '', 'Lá', '', 'Si'], BLACK = new Set([1, 3, 6, 8, 10]), LO = 60, HI = 76, TIPS = [4, 8, 12, 16, 20];

export class Piano extends Play {
  constructor(sys) { super(sys, { id: 'piano', title: 'Piano na Mesa', icon: 'piano', color: 'g-slate', plain: true, verb: 'Tocar', tips: [['Colocar', 'Olhe para a mesa e toque em Pôr na mesa, ou toque no ar mesmo.'], ['Tocar', 'Desça a ponta de qualquer dedo na tecla. O dedo na tela também toca.'], ['Aula', 'Escolha uma música e siga a tecla acesa.']] }); this.voice = store.get('piano.voice', 'piano'); this.song = 'free'; }
  extras() { const top = this.bar([['table', 'table', 'Pôr na mesa'], ...Object.entries(VOICES).map(([k, v]) => [k, v[0]])], this.voice, id => { if (id === 'table') { this.#place(true); return false; } this.voice = id; store.set('piano.voice', id); }); top.classList.add('top'); return [top, this.songs = this.bar(Object.entries(SONGS).map(([k, v]) => [k, v[0]]), 'free', id => { this.song = id; this.notes = SONGS[id][1]?.split(' ').map(n => parseInt(n, 10)) || []; this.step_ = 0; this.good = 0; if (this.notes.length) this.banner(SONGS[id][0], 'Siga a tecla acesa'); })]; }
  build() {
    this.keys = []; this.board = new THREE.Group(); this.root.add(this.board); const W = .044, L = .19; let x = 0; const whites = []; for (let n = LO; n <= HI; n++) if (!BLACK.has(n % 12)) whites.push(n); const half = whites.length * W / 2; this.w = whites.length * W; this.l = L;
    for (let n = LO; n <= HI; n++) { const b = BLACK.has(n % 12), w = b ? .026 : W - .002, l = b ? .115 : L, hh = b ? .02 : .016, m = this.light(new THREE.Mesh(new THREE.BoxGeometry(w, hh, l).translate(0, -hh / 2, l / 2), std(b ? '#14161c' : '#fbfaf5', { roughness: .25, emissive: '#2aa0ff', emissiveIntensity: 0 }))); const cx = b ? x : x + W / 2; m.position.set(cx - half, b ? .010 : 0, 0); if (!b) x += W; this.board.add(m); const k = { n, m, b, w, l, x: cx - half, y: m.position.y, press: 0, glow: 0 }; if (!b) { const t = own(canvasTexture((g, s) => { g.fillStyle = '#7a8496'; g.font = `600 ${s * .4}px -apple-system, sans-serif`; g.textAlign = 'center'; g.fillText(NAMES[n % 12], s / 2, s * .62); }, 64)); const p = new THREE.Mesh(new THREE.PlaneGeometry(.034, .034).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false })); p.position.set(0, .0008, L - .024); m.add(p); } this.keys.push(k); }
    const body = this.light(new THREE.Mesh(merge([new THREE.BoxGeometry(this.w + .05, .03, .06).translate(0, 0, -.03), new THREE.BoxGeometry(this.w + .05, .014, L + .06).translate(0, -.024, L / 2 - .02), new THREE.BoxGeometry(.02, .03, L).translate(-this.w / 2 - .013, 0, L / 2), new THREE.BoxGeometry(.02, .03, L).translate(this.w / 2 + .013, 0, L / 2)]), std('#1a1d26', { roughness: .3, metalness: .2 }))); this.board.add(body); this.notesFx = []; this.board.visible = false; this.fing = new Map(); this.notes = [];
  }
  clear() { if (this.board) this.board.visible = false; this.fing?.clear(); }
  play() { this.board.visible = true; this.#place(false); this.step_ = 0; }
  #place(table) {
    const { view, gyro, camera } = this.sys, B = this.board, s = table ? this.surface(view.W / 2, view.H / 2, 2.2) : null, tall = view.W < view.H ? .62 : 1; if (table && !(s?.n.y > .7 && s.d < 2)) { this.sys.hint('Olhe para uma mesa perto de você. Com a sala escaneada, ele acha a altura certa.', 3000); return; }
    if (s) { B.position.copy(s.p); B.position.y += .032; B.rotation.set(0, gyro.yaw, 0); this.sys.sound.play('snap'); } else { const a = gyro.yaw, d = camera.getWorldDirection(new THREE.Vector3()); B.position.copy(camera.position).addScaledVector(d, .6); B.rotation.set(.95 + Math.asin(clamp(d.y, -.9, .5)) * .6, a, 0, 'YXZ'); B.position.addScaledVector(new THREE.Vector3(0, 0, -.1).applyEuler(B.rotation), 1); } B.scale.setScalar(s ? 1 : tall); B.updateMatrixWorld(true); this.inv = B.matrixWorld.clone().invert();
  }
  /** Tecla embaixo de um ponto da tela, e o lugar no teclado. */
  #key(x, y) { const r = this.sys.rayFrom(x, y, this._r ??= new THREE.Ray()), o = (this._o ??= new THREE.Vector3()).copy(r.origin).applyMatrix4(this.inv), d = (this._d ??= new THREE.Vector3()).copy(r.direction).transformDirection(this.inv); if (d.y > -.05) return null; const hit = (h0, black) => { const t = (h0 - o.y) / d.y, px = o.x + d.x * t, pz = o.z + d.z * t; return this.keys.find(k => k.b === black && Math.abs(px - k.x) < k.w / 2 + .001 && pz > -.006 && pz < k.l + (black ? 0 : .02)); }; return hit(.01, true) || hit(0, false) || null; }
  #strike(k, v) {
    VOICES[this.voice][1](this.sys.sound, hz(k.n), v); k.press = 1; k.glow = 1; const at = this.board.localToWorld(new THREE.Vector3(k.x, .02, k.l * .6)); this.fx.burst(at, col('#7fd0ff').offsetHSL((k.n - LO) * .03, 0, 0), 8, .4, 20, .8, new THREE.Vector3(0, .9, 0)); navigator.vibrate?.(8);
    if (this.notes.length) { if (k.n === this.notes[this.step_]) { this.step_++; this.good++; if (this.step_ >= this.notes.length) { this.banner('Muito bem!', SONGS[this.song][0]); this.sys.sound.play('power'); this.step_ = 0; } } else this.good = 0; }
  }
  grab(p) { if (p.kind !== 'touch') return; const k = this.#key(p.x, p.y); p.key0 = k; if (k) this.#strike(k, .85); }
  drag(p) { if (p.kind !== 'touch') return; const k = this.#key(p.x, p.y); if (k && k !== p.key0) this.#strike(k, .7); if (k) k.hold = 2; p.key0 = k; }
  step(dt, on) {
    if (!on) return; const { U } = this;
    for (const q of this.ptr.values()) {
      if (q.kind !== 'hand') continue; const s = q.hand.shown, reach = i => Math.hypot(s[i * 3] - s[0], s[i * 3 + 1] - s[1]), lead = TIPS.reduce((b, i) => (reach(i) > reach(b) ? i : b), 8), knY = (s[16] + s[28] + s[40] + s[52]) / 4 * U; TIPS.forEach((i, f) => {
        const key = q.key + f, x = s[i * 3] * U, y = s[i * 3 + 1] * U, rel = (y - knY) / q.size; let F = this.fing.get(key); if (!F) this.fing.set(key, F = { y, rel, vy: 0, vr: 0, on: null, x }); const vy = (y - F.y) / dt / q.size, vr = (rel - F.rel) / dt; const kf = Math.min(1, dt * 26); F.vy += (vy - F.vy) * kf; F.vr += (vr - F.vr) * kf; F.y = y; F.rel = rel; F.x = x;
        const k = this.#key(x, y); if (F.on) { F.on.hold = 2; if (!k || Math.min(F.vy, F.vr) < -1 || k !== F.on) F.on = null; }
        // O dedo dobrou, ou a mão inteira desceu: nesse caso só vale o dedo mais esticado.
        else if (k && (F.vr > 1.25 || (F.vy > 1.5 && i === lead)) && performance.now() - Math.max(F.last || 0, k.last || 0) > 110) { F.on = k; F.last = k.last = performance.now(); this.#strike(k, clamp(.45 + Math.max(F.vy, F.vr) * .09, .5, 1)); }
      });
    }
    const want = this.notes.length ? this.notes[this.step_] : -1; this.t = (this.t || 0) + dt; for (const k of this.keys) { k.hold = Math.max(0, (k.hold || 0) - 1); k.press = k.hold ? 1 : ease(k.press, 0, 16, dt); k.glow = ease(k.glow, 0, 4, dt); k.m.position.y = k.y - k.press * .008; const w = k.n === want; k.m.material.emissive.set(w ? '#24d07a' : '#2aa0ff'); k.m.material.emissiveIntensity = Math.max(k.glow * .8, w ? .55 + Math.sin(this.t * 6) * .25 : 0); }
  }
}
