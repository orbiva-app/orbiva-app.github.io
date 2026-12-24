/** fun-bowling.js: Boliche no chão da sala. Pinos e bola com peso oficial, física de verdade e placar de dez rodadas. */
import * as THREE from 'three';
import { h, segmented } from './window-manager.js';
import { store } from './apps.js';
import { Play, canvasTexture, clamp, col, std, own } from './kit.js';

const LEN = { short: 3.4, mid: 5, long: 8 }, W = 1.06, PH = .38, BR = .108, GAP = .3048;
const SPOTS = [[0, 0], [-.5, 1], [.5, 1], [-1, 2], [0, 2], [1, 2], [-1.5, 3], [-.5, 3], [.5, 3], [1.5, 3]];

/** Pontos por rodada segundo a regra oficial. Rodada ainda aberta vale null. */
export function tally(rolls) {
  const out = []; let i = 0, sum = 0;
  for (let f = 0; f < 10; f++) { const a = rolls[i], b = rolls[i + 1], c = rolls[i + 2]; if (a === undefined) { out.push(null); continue; } if (a === 10) { if (b === undefined || c === undefined) out.push(null); else out.push(sum += 10 + b + c); i++; } else if (b === undefined) { out.push(null); i++; } else if (a + b === 10) { if (c === undefined) out.push(null); else out.push(sum += 10 + c); i += 2; } else { out.push(sum += a + b); i += 2; } }
  return out;
}

export class Bowling extends Play {
  constructor(sys) { super(sys, { id: 'bowling', title: 'Boliche', icon: 'bowling', color: 'g-blue', tips: [['Pegar', 'Pince para segurar a bola. Mova a mão de lado para escolher a posição.'], ['Jogar', 'Balance a mão para cima, na direção dos pinos, e solte. Mais rápido, mais força.'], ['Efeito', 'Um movimento de lado na hora de soltar faz a bola curvar.']] }); this.len = store.get('bowling.len', 'mid'); this.guard = store.get('bowling.guard', false); }
  options() { return [segmented([['short', 'Pista curta'], ['mid', 'Média'], ['long', 'Longa']], this.len, v => { this.len = v; store.set('bowling.len', v); }), segmented([['0', 'Com canaleta'], ['1', 'Com proteção']], this.guard ? '1' : '0', v => { this.guard = v === '1'; store.set('bowling.guard', this.guard); })]; }
  extras() { this.board = h('div', { class: 'gtable' }); return [this.board]; }
  build() {
    this.lane = new THREE.Group(); this.root.add(this.lane); this.ready = import('cannon-es').then(C => { this.C = C; });
    const pts = [[0, 0], [.026, 0], [.030, .02], [.046, .07], [.0605, .115], [.055, .165], [.036, .225], [.0235, .265], [.025, .295], [.0325, .335], [.028, .365], [.014, .379], [0, .381]].map(p => new THREE.Vector2(p[0], p[1])); this.pinGeo = new THREE.LatheGeometry(new THREE.SplineCurve(pts).getPoints(34), 22).translate(0, -PH / 2, 0); this.pinMat = std('#fbf8f0', { roughness: .22 }); this.bandGeo = new THREE.CylinderGeometry(.0268, .0305, .022, 20, 1, true).translate(0, .060, 0); this.bandMat = std('#d3202f', { side: THREE.DoubleSide });
    const swirl = own(canvasTexture((g, s) => { g.fillStyle = '#1b2f9c'; g.fillRect(0, 0, s, s); for (let i = 0; i < 90; i++) { g.strokeStyle = ['#4ea4ff', '#7a4dff', '#0d1950', '#9ae2ff'][i % 4]; g.globalAlpha = .35; g.lineWidth = Math.random() * s * .05; g.beginPath(); const x = Math.random() * s, y = Math.random() * s; g.moveTo(x, y); g.bezierCurveTo(x + 60, y - 50, x - 40, y + 70, x + 90, y + 30); g.stroke(); } }, 256));
    this.ballMesh = this.light(new THREE.Mesh(new THREE.SphereGeometry(BR, 36, 26), std('#ffffff', { map: swirl, roughness: .12, metalness: .15 }))); for (const [x, z] of [[-.016, 0], [.016, 0], [0, .032]]) { const o = new THREE.Mesh(new THREE.CircleGeometry(.0105, 16), new THREE.MeshBasicMaterial({ color: 0x05070d })); o.position.set(x, 1, z).normalize().multiplyScalar(BR + .0006); o.lookAt(o.position.clone().multiplyScalar(2)); this.ballMesh.add(o); } this.lane.add(this.ballMesh);
    this.aim = new THREE.Mesh(new THREE.PlaneGeometry(.05, 1).rotateX(-Math.PI / 2).translate(0, 0, -.5), new THREE.MeshBasicMaterial({ color: 0x8fd8ff, transparent: true, opacity: .55, depthWrite: false })); this.aim.position.y = .012; this.lane.add(this.aim); this.pins = []; this.parts = new THREE.Group(); this.lane.add(this.parts);
  }
  #floor(L) {
    this.parts.traverse(o => { o.geometry?.dispose(); }); this.parts.clear(); const wood = this.wood ??= own(canvasTexture((g, s) => { const n = 16; for (let i = 0; i < n; i++) { g.fillStyle = `hsl(${33 + Math.random() * 5} ${52 + Math.random() * 10}% ${62 + Math.random() * 10}%)`; g.fillRect(i * s / n, 0, s / n, s); g.globalAlpha = .12; for (let k = 0; k < 16; k++) { g.fillStyle = '#6b3e16'; g.fillRect(i * s / n + Math.random() * s / n, 0, 1, s); } g.globalAlpha = .5; g.fillStyle = '#7a4a20'; g.fillRect(i * s / n, 0, 1, s); g.globalAlpha = 1; } }, 512));
    const box = (w, hh, d, x, y, z, m) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, hh, d), m); o.position.set(x, y, z); o.receiveShadow = true; this.parts.add(o); return o; }, D = L + 1.5, zc = .25 - D / 2, dark = this.dark ??= std('#232a38', { roughness: .5 });
    box(W, .02, D, 0, 0, zc, this.woodM ??= std('#ffffff', { map: wood, roughness: .22 })); for (const s of [-1, 1]) { box(.20, .008, D, s * (W / 2 + .1), -.004, zc, dark); box(.04, .07, D, s * (W / 2 + .22), .03, zc, dark); if (this.guard) box(.018, .10, D, s * (W / 2 + .012), .06, zc, this.neon ??= new THREE.MeshBasicMaterial({ color: 0x45c8ff })); }
    box(W, .003, .02, 0, .011, 0, this.black ??= std('#111')); for (let i = -3; i <= 3; i++) { const t = new THREE.Mesh(new THREE.ConeGeometry(.02, .09, 3).rotateX(-Math.PI / 2).scale(1, .05, 1), this.black); t.position.set(i * .13, .012, -L * .42 + Math.abs(i) * .1); this.parts.add(t); }
    box(W + .5, .9, .05, 0, .45, zc - D / 2, dark); const sign = box(W + .5, .12, .06, 0, .93, zc - D / 2, this.neon ??= new THREE.MeshBasicMaterial({ color: 0x45c8ff })); sign.receiveShadow = false;
  }
  #world(L) {
    const { C } = this, w = this.phys = new C.World({ gravity: new C.Vec3(0, -9.82, 0) }); w.allowSleep = true; w.solver.iterations = 10; w.defaultContactMaterial.friction = .25; w.defaultContactMaterial.restitution = .12;
    const lane = new C.Material('lane'), pin = new C.Material('pin'), ball = new C.Material('ball'); w.addContactMaterial(new C.ContactMaterial(lane, ball, { friction: .07, restitution: .05 })); w.addContactMaterial(new C.ContactMaterial(pin, ball, { friction: .1, restitution: .45 })); w.addContactMaterial(new C.ContactMaterial(pin, pin, { friction: .12, restitution: .55 })); w.addContactMaterial(new C.ContactMaterial(lane, pin, { friction: .34, restitution: .2 }));
    const D = L + 1.5, zc = .25 - D / 2, fix = (x, y, z, a, b, c) => { const o = new C.Body({ mass: 0, material: lane }); o.addShape(new C.Box(new C.Vec3(a, b, c))); o.position.set(x, y, z); w.addBody(o); }; fix(0, -.24, zc, W / 2, .25, D / 2); fix(0, -.30, zc, 1.2, .25, D / 2); for (const s of [-1, 1]) { fix(s * (W / 2 + .24), .1, zc, .04, .2, D / 2); if (this.guard) fix(s * (W / 2 + .04), .12, zc, .03, .12, D / 2 - .3); } fix(0, .5, zc - D / 2 - .05, 1, .6, .06);
    this.matPin = pin; this.ball = new C.Body({ mass: 6.2, material: ball, linearDamping: .02, angularDamping: .02 }); this.ball.addShape(new C.Sphere(BR)); this.ball.allowSleep = false; this.ball.addEventListener('collide', e => { if (e.body.pin && this.t - (this.lastHit || 0) > .03) { this.lastHit = this.t; this.#clack(Math.abs(e.contact.getImpactVelocityAlongNormal())); } });
  }
  #clack(v) { const g = clamp(v / 5, .12, 1), s = this.sys.sound, pan = this.pan(this.lane.localToWorld(new THREE.Vector3(0, .2, -this.L))); for (let i = 0; i < 3; i++) { s.noise({ d: .06, g: g * .5, ff: 1500 + Math.random() * 1800, q: 5, at: i * .02 * Math.random(), pan, bus: 'fx', rev: .25 }); s.tone({ f: 700 + Math.random() * 600, to: 320, d: .07, g: g * .2, at: i * .02, type: 'triangle', pan, bus: 'fx' }); } }
  #rack(all = true) {
    const { C } = this; if (all) { for (const p of this.pins) { this.phys.removeBody(p.b); this.lane.remove(p.m); } this.pins = SPOTS.map(([x, r]) => { const m = new THREE.Group(), a = this.light(new THREE.Mesh(this.pinGeo, this.pinMat)); m.add(a, new THREE.Mesh(this.bandGeo, this.bandMat)); this.lane.add(m); const b = new C.Body({ mass: 1.55, material: this.matPin, angularDamping: .12, linearDamping: .05 }); b.addShape(this.low ??= new C.Cylinder(.059, .028, .12, 8), new C.Vec3(0, -.13, 0)); b.addShape(this.high ??= new C.Cylinder(.026, .059, .26, 8), new C.Vec3(0, .06, 0)); b.pin = true; b.sleepSpeedLimit = .12; b.sleepTimeLimit = .3; this.phys.addBody(b); return { m, b, home: [x * GAP, PH / 2 + .0105, -this.L - r * GAP * .866], up: true, drop: .5 + r * .05 }; }); }
    for (const p of this.pins) { if (!p.up) continue; p.b.position.set(...p.home); p.b.quaternion.set(0, 0, 0, 1); p.b.velocity.setZero(); p.b.angularVelocity.setZero(); p.b.sleep(); }
  }
  async play() {
    this.el.barBox.parentElement.style.display = 'none'; await this.ready; if (this.state !== 'playing') return; this.showHands = true; this.t = 0; this.L = LEN[this.len]; const d = this.ahead(); this.lane.position.copy(this.home).addScaledVector(d, .75).setY(.012); this.lane.rotation.y = this.front; this.lane.updateMatrixWorld(true);
    this.#floor(this.L); this.#world(this.L); this.pins = []; this.#rack(); this.rolls = []; this.round = 0; this.throw = 0; this.first = 0; this.strikes = this.spares = 0; this.#reset(); this.banner('Rodada 1', 'Pince para pegar a bola'); this.#paint(); this.live = true;
  }
  clear() { for (const p of this.pins || []) this.lane.remove(p.m); this.pins = []; this.parts?.clear(); this.live = false; if (this.ballMesh) this.ballMesh.visible = this.aim.visible = false; this.hold = null; }
  #reset() { this.mode = 'ready'; this.x = 0; this.hold = null; this.phys.removeBody(this.ball); this.ballMesh.visible = true; this.ballMesh.quaternion.identity(); }
  #paint() {
    const T = tally(this.rolls), cells = []; let i = 0; for (let f = 0; f < 10; f++) { const r = this.rolls, last = f === 9; let s = ''; const sym = v => (v === undefined ? '' : v === 10 ? 'X' : v === 0 ? '–' : v); if (last) { const a = r[i], b = r[i + 1], c = r[i + 2]; s = [sym(a), a !== 10 && a + b === 10 ? '/' : sym(b), a === 10 && b !== 10 && b + c === 10 ? '/' : sym(c)].join(' ').trim(); } else if (r[i] === 10) { s = 'X'; i++; } else { s = `${sym(r[i])} ${r[i] + r[i + 1] === 10 ? '/' : sym(r[i + 1])}`.trim(); i += 2; } cells.push(h('div', { class: f === this.round ? 'on' : '' }, h('small', { text: s }), String(T[f] ?? ''))); } this.board.replaceChildren(...cells);
    this.score = T.filter(v => v != null).at(-1) || 0; this.el.score.textContent = this.score; this.el.left.textContent = `Rodada ${Math.min(10, this.round + 1)}`; this.el.right.textContent = this.throw ? '2ª bola' : '1ª bola'; this.el.bar.style.width = this.round * 10 + '%';
  }
  grab(p) { if (this.mode !== 'ready' || this.hold || !this.live) return; this.hold = p; p.path = []; this.sys.sound.play('grab'); }
  drag(p) { if (this.hold === p) p.path.push([performance.now(), p.x, p.y]); }
  drop(p) {
    if (this.hold !== p) return; this.hold = null; const now = performance.now(), path = p.path.filter(q => now - q[0] < 170); if (path.length < 2 || p.lost) return; const a = path[0], b = path.at(-1), dt = Math.max(.04, (b[0] - a[0]) / 1000), up = (a[2] - b[2]) / dt / this.unit, side = (b[1] - a[1]) / dt / this.unit;
    if (up < .45) { this.sys.hint('Balance para cima, na direção dos pinos, e solte.', 2200); return; }
    const v = clamp(2.6 + up * 1.7, 3.2, 9.5), ang = clamp(side / (up + .6) * .16, -.16, .16), { ball } = this; ball.position.set(this.x, BR + .012, -.02); ball.quaternion.set(0, 0, 0, 1); ball.velocity.set(Math.sin(ang) * v, 0, -Math.cos(ang) * v); ball.angularVelocity.set(-v / BR * .55, 0, 0); this.hook = clamp(-side * .5, -1.1, 1.1); this.phys.addBody(ball); (this.from ??= new THREE.Vector3()).copy(this.ballMesh.position); this.fromT = 0; this.mode = 'roll'; this.rollT = 0; this.sys.sound.tone({ f: 90, to: 50, d: .25, g: .5, bus: 'fx' }); navigator.vibrate?.(20); this.speed = v;
  }
  #settle() {
    let down = 0; for (const p of this.pins) { if (!p.up) continue; const q = p.b.quaternion, uy = 1 - 2 * (q.x * q.x + q.z * q.z); if (uy < .82 || p.b.position.y < PH / 2 - .06) { p.up = false; down++; } } const at = this.lane.localToWorld(new THREE.Vector3(0, .6, -this.L)); this.rolls.push(down);
    const left = this.pins.filter(p => p.up).length, ten = this.round === 9; let next = false, rack = false; this.first = this.throw === 0 ? down : this.first;
    if (left === 0) { if (this.throw === 0 || (ten && this.fresh)) { this.strikes++; this.banner('Strike!', this.rolls.slice(-3).every(v => v === 10) && this.rolls.length > 2 ? 'Três seguidos: turkey' : ''); } else { this.spares++; this.banner('Spare!'); } this.sys.sound.play('power'); for (const c of ['#ffd84a', '#5ad1ff', '#ff6ab0']) this.fx.burst(at, col(c), 46, 3.4, 60, 1.1); rack = true; } else this.float(at, down ? `${down} ${down === 1 ? 'pino' : 'pinos'}` : 'Nenhum', down > 6 ? 'head' : down ? '' : 'bad');
    if (ten) { this.throw++; const r = this.rolls.slice(-this.throw), bonus = r[0] === 10 || r[0] + (r[1] || 0) >= 10; next = this.throw === 3 || (this.throw === 2 && !bonus); } else { this.throw++; next = left === 0 || this.throw === 2; } this.fresh = rack;
    if (next) { this.round++; this.throw = 0; rack = true; } this.#paint(); this.mode = 'wait'; this.waitT = 1.3; this.after = () => { if (this.round > 9) return this.over([[this.score, 'Pontos'], [this.strikes, 'Strikes'], [this.spares, 'Spares']], 'Fim da partida'); for (const p of this.pins) if (!p.up) { this.phys.removeBody(p.b); this.lane.remove(p.m); } this.#rack(rack); this.#reset(); if (next) this.banner(`Rodada ${this.round + 1}`); this.sys.sound.play('snap'); };
  }
  step(dt, on) {
    if (!on || !this.live) return; this.t += dt; const { ballMesh: M, ball } = this;
    if (this.mode === 'ready') { const p = this.hold, { view } = this.sys, V = this.lane.worldToLocal(p ? this.at(p.pinchX ?? p.x, p.pinchY ?? p.y, .95, this._v ??= new THREE.Vector3()) : this.at(view.W / 2, view.H * .8, 1.2, this._v ??= new THREE.Vector3())); if (p) this.x += (clamp(V.x, -W / 2 + BR, W / 2 - BR) - this.x) * Math.min(1, dt * 14); V.y = Math.max(BR + .02, V.y); M.position.lerp(V, Math.min(1, dt * (p ? 18 : 9))); M.rotation.y += dt * .5; this.aim.visible = true; this.aim.position.set(this.x, .012, -.1); this.aim.scale.z = this.L * .55; this.aim.material.opacity = p ? .6 : .22; }
    else {
      this.aim.visible = false; if (this.mode === 'roll') { this.rollT += dt; if (ball.position.y > .05 && ball.position.z < -this.L * .35 && ball.position.z > -this.L) ball.velocity.x += this.hook * dt; if (Math.random() < dt * 22) this.sys.sound.noise({ d: .12, g: .10, ff: 180, q: .7, type: 'lowpass', bus: 'fx' }); if (!ball.gone && ball.position.y < BR - .02 && ball.position.z > -this.L + .3) { ball.gone = true; this.sys.sound.play('miss'); this.float(this.lane.localToWorld(new THREE.Vector3(ball.position.x, .3, ball.position.z)), 'Canaleta', 'bad'); } const past = ball.position.z < -this.L - .75 || ball.velocity.length() < .12 || this.rollT > 7; if (past) { this.endT = (this.endT || 0) + dt; const calm = this.pins.every(p => p.b.velocity.length() < .12); if ((this.endT > .9 && calm) || this.endT > 3.2) { this.endT = 0; ball.gone = false; this.#settle(); } } }
      else if ((this.waitT -= dt) <= 0) { this.after?.(); } this.fromT = Math.min(1, (this.fromT ?? 1) + dt * 6); M.position.lerpVectors(this.from ??= new THREE.Vector3(), ball.position, this.fromT); M.quaternion.copy(ball.quaternion);
    }
    if (this.mode !== 'ready') this.phys.step(1 / 90, dt, 5); for (const p of this.pins) { p.m.position.copy(p.b.position); p.m.quaternion.copy(p.b.quaternion); if (p.drop > 0) { p.drop -= dt * 1.6; p.m.position.y += Math.max(0, p.drop); } }
  }
}
