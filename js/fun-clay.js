/** fun-clay.js: Escultor 3D. Uma bola de argila com milhares de pontos que os dedos puxam, empurram, alisam e pintam. */
import * as THREE from 'three';
import { h, icon, iconButton } from './window-manager.js';
import { store } from './apps.js';
import { Play, clamp, col, std } from './kit.js';

const TOOLS = [['pull', 'hand', 'Puxar'], ['add', 'plus', 'Inflar'], ['push', 'minus', 'Afundar'], ['smooth', 'curve', 'Alisar'], ['paint', 'palette', 'Pintar']];
const PAINT = ['#d98a5b', '#f4efe6', '#e2413f', '#ffb52e', '#3fae5a', '#2f86e8', '#8a55e0', '#2a2c33'], BASE = .12, KEEP = 8, KEY = 'clay.saved';
const pack = a => { const b = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(s); }, unpack = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

export class Clay extends Play {
  constructor(sys) { super(sys, { id: 'clay', title: 'Escultor 3D', icon: 'clay', color: 'g-orange', room: false, plain: true, verb: 'Nova escultura', tips: [['Moldar', 'Pince em cima da argila e mova a mão. Escolha a ferramenta embaixo.'], ['Girar', 'Pince fora da argila e arraste. O torno gira sozinho.'], ['Guardar', 'Toque em Guardar para achar a escultura aqui depois.']] }); this.tool = 'pull'; this.paint = PAINT[2]; this.size = .045; }
  options() {
    const all = store.get(KEY, []); if (!all.length) return [];
    return [h('div', { class: 'sheet-row', style: { flexWrap: 'wrap' } }, all.map((s, i) => h('span', { style: { display: 'inline-flex', gap: '4px' } }, h('button', { class: 'pill', text: s.name, on: { click: () => { this.load = s; this.start(); } } }), iconButton('close', `Apagar ${s.name}`, () => { const L = store.get(KEY, []); L.splice(i, 1); store.set(KEY, L); this.menu(); }))))];
  }
  extras() {
    this.t1 = this.bar(TOOLS, this.tool, id => { this.tool = id; this.t2.hidden = false; });
    this.t2 = this.bar([...PAINT.map(c => [c, c, '']), ['size', '●', 'Pincel'], ['spin', 'rotate', 'Torno'], ['mirror', 'move', 'Espelho'], ['undo', 'undo', 'Voltar'], ['save', 'check', 'Guardar']], this.paint, id => {
      if (id[0] === '#') { this.paint = id; this.tool = 'paint'; this.t1.set('paint'); return; }
      if (id === 'size') { this.size = this.size > .06 ? .025 : this.size > .035 ? .075 : .045; this.sys.hint(`Pincel ${this.size > .06 ? 'grande' : this.size > .035 ? 'médio' : 'pequeno'}`, 1200); }
      if (id === 'spin') { this.spin = !this.spin; this.sys.hint(this.spin ? 'Torno ligado' : 'Torno parado', 1200); } if (id === 'mirror') { this.mirror = !this.mirror; this.sys.hint(this.mirror ? 'Os dois lados iguais' : 'Um lado de cada vez', 1400); }
      if (id === 'undo') this.#undo(); if (id === 'save') this.#save(); return false;
    }); this.t1.classList.add('top'); return [this.t1, this.t2];
  }
  build() {
    // Bola com pontos bem distribuídos e vizinhos conhecidos, para poder alisar.
    const raw = new THREE.IcosahedronGeometry(1, 26).attributes.position, map = new Map(), pos = [], idx = []; for (let i = 0; i < raw.count; i++) { const x = raw.getX(i), y = raw.getY(i), z = raw.getZ(i), k = `${Math.round(x * 4000)},${Math.round(y * 4000)},${Math.round(z * 4000)}`; let n = map.get(k); if (n === undefined) { n = pos.length / 3; map.set(k, n); pos.push(x * BASE, y * BASE, z * BASE); } idx.push(n); }
    const n = this.n = pos.length / 3, near = Array.from({ length: n }, () => new Set()); for (let i = 0; i < idx.length; i += 3) for (let k = 0; k < 3; k++) { near[idx[i + k]].add(idx[i + (k + 1) % 3]); near[idx[i + (k + 1) % 3]].add(idx[i + k]); } this.near = near.map(s => Uint16Array.from(s)); this.ball = Float32Array.from(pos);
    const g = this.geo = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3).setUsage(THREE.DynamicDrawUsage)); g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage)); g.setIndex(idx); this.P = g.attributes.position.array; this.C = g.attributes.color.array;
    this.mesh = new THREE.Mesh(g, std('#fff', { vertexColors: true, roughness: .62 })); this.mesh.frustumCulled = false; this.body = new THREE.Group(); this.body.add(this.mesh); this.root.add(this.body); this.plate = new THREE.Mesh(new THREE.CylinderGeometry(.13, .14, .014, 48), std('#3a4152', { roughness: .35, metalness: .5 })); this.plate.position.y = -BASE - .012; this.body.add(this.plate);
    this.ring = new THREE.Mesh(new THREE.RingGeometry(.94, 1, 44), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: .8, depthTest: false, side: THREE.DoubleSide })); this.ring.renderOrder = 20; this.ring.visible = false; this.root.add(this.ring); this.body.visible = false; this.hist = []; this.rotY = 0; this.rotX = 0;
  }
  clear() { if (this.body) this.body.visible = false; if (this.ring) this.ring.visible = false; this.act = null; }
  play() {
    const s = this.load, c = col(PAINT[0]); this.load = null; this.hist = []; this.P.set(this.ball); for (let i = 0; i < this.n; i++) this.C.set([c.r, c.g, c.b], i * 3); this.name = null;
    if (s?.p) { const p = new Int16Array(unpack(s.p).buffer), k = unpack(s.c); if (p.length === this.P.length) { for (let i = 0; i < p.length; i++) { this.P[i] = p[i] / 40000; this.C[i] = k[i] / 255; } this.name = s.name; } }
    const d = this.ahead(); this.body.position.copy(this.home).addScaledVector(d, .56); this.body.position.y += .005; this.rotY = this.front; this.rotX = 0; this.body.visible = true; this.#sync(); this.banner(this.name || 'Argila nova', 'Pince e puxe');
  }
  #sync(shape = true) { const a = this.geo.attributes; if (shape) { a.position.needsUpdate = true; this.geo.computeVertexNormals(); } a.color.needsUpdate = true; }
  #keep() { this.hist.push([this.P.slice(), this.C.slice()]); if (this.hist.length > 12) this.hist.shift(); }
  #undo() { const s = this.hist.pop(); if (!s) return this.sys.hint('Nada para voltar.', 1200); this.P.set(s[0]); this.C.set(s[1]); this.#sync(); this.sys.sound.play('snap'); }
  #save() {
    const p = new Int16Array(this.P.length), c = new Uint8Array(this.C.length); for (let i = 0; i < p.length; i++) { p[i] = clamp(Math.round(this.P[i] * 40000), -32767, 32767); c[i] = clamp(Math.round(this.C[i] * 255), 0, 255); } const all = store.get(KEY, []), old = all.findIndex(s => s.name === this.name), used = new Set(all.map(s => s.name)); if (old < 0) { if (all.length >= KEEP) return this.sys.hint(`Cabem ${KEEP} esculturas. Apague uma no menu.`, 3000); let k = 1; while (used.has(`Escultura ${k}`)) k++; this.name = `Escultura ${k}`; }
    const item = { name: this.name, p: pack(p), c: pack(c) }; if (old >= 0) all[old] = item; else all.push(item); if (!store.set(KEY, all)) { if (old < 0) this.name = null; return this.sys.hint('Não coube na memória do navegador. Apague uma escultura no menu.', 3400); } this.sys.sound.play('install'); this.banner('Guardada', this.name);
  }
  /** Ponto da argila embaixo da pinça, no espaço dela. */
  #pick(x, y) {
    const r = this.sys.rayFrom(x, y, this._r ??= new THREE.Ray()), inv = (this._m ??= new THREE.Matrix4()).copy(this.mesh.matrixWorld).invert(), o = (this._o ??= new THREE.Vector3()).copy(r.origin).applyMatrix4(inv), d = (this._d ??= new THREE.Vector3()).copy(r.direction).transformDirection(inv), { P, n } = this; let best = Infinity, at = -1; const R = .011 ** 2;
    for (let i = 0; i < n; i++) { const a = P[i * 3] - o.x, b = P[i * 3 + 1] - o.y, c = P[i * 3 + 2] - o.z, t = a * d.x + b * d.y + c * d.z; if (t < best && a * a + b * b + c * c - t * t < R) { best = t; at = i; } } return at < 0 ? null : { p: new THREE.Vector3(P[at * 3], P[at * 3 + 1], P[at * 3 + 2]), d: d.clone(), t: best };
  }
  grab(p) { if (this.act) return; const x = p.pinchX ?? p.x, y = p.pinchY ?? p.y, hit = this.#pick(x, y); this.act = { p, x, y, hit, z: 0 }; if (hit) { this.#keep(); if (this.tool === 'pull') { const a = this.act, r2 = (this.size * 1.7) ** 2, f = q => { a[q] = []; }; f('w'); f('m'); for (let i = 0; i < this.n; i++) { const d = this.#d2(i, hit.p, 1); if (d < r2 * 3) a.w.push([i, Math.exp(-d / r2 * 1.6)]); if (this.mirror) { const e = this.#d2(i, hit.p, -1); if (e < r2 * 3) a.m.push([i, Math.exp(-e / r2 * 1.6)]); } } } this.sys.sound.tone({ f: 180, to: 120, d: .1, g: .1, bus: 'fx' }); } }
  #d2(i, c, s) { const { P } = this, a = P[i * 3] - c.x * s, b = P[i * 3 + 1] - c.y, d = P[i * 3 + 2] - c.z; return a * a + b * b + d * d; }
  drag(p, dt) {
    const A = this.act; if (A?.p !== p) return; const x = p.pinchX ?? p.x, y = p.pinchY ?? p.y, dx = x - A.x, dy = y - A.y; A.x = x; A.y = y; if (!A.hit) { this.rotY += dx / this.unit * 3.4; this.rotX = clamp(this.rotX + dy / this.unit * 2.4, -1.2, 1.2); return; }
    const { P, C, n } = this, N = this.geo.attributes.normal.array;
    if (this.tool === 'pull') { const v = this.at(x, y, this._z ?? .56, this._a ??= new THREE.Vector3()).sub(this.at(x - dx, y - dy, .56, this._b ??= new THREE.Vector3())), cam = this.sys.camera.getWorldDirection(this._c ??= new THREE.Vector3()); if (p.kind === 'hand') v.addScaledVector(cam, clamp(-p.dsize, -1.5, 1.5) * dt * .28); const q = (this._q ??= new THREE.Quaternion()).copy(this.body.quaternion).invert(); v.applyQuaternion(q); for (const [i, w] of A.w) { P[i * 3] += v.x * w; P[i * 3 + 1] += v.y * w; P[i * 3 + 2] += v.z * w; } for (const [i, w] of A.m) { P[i * 3] -= v.x * w; P[i * 3 + 1] += v.y * w; P[i * 3 + 2] += v.z * w; } return this.#sync(); }
    const hit = this.#pick(x, y); if (!hit) return; const r2 = this.size ** 2, c = col(this.paint), k = Math.min(1, dt * 60);
    for (const s of this.mirror ? [1, -1] : [1]) {
      if (this.tool === 'paint') { for (let i = 0; i < n; i++) { const d = this.#d2(i, hit.p, s); if (d < r2) { const w = Math.min(1, (1 - d / r2) * 1.6) * .5 * k; C[i * 3] += (c.r - C[i * 3]) * w; C[i * 3 + 1] += (c.g - C[i * 3 + 1]) * w; C[i * 3 + 2] += (c.b - C[i * 3 + 2]) * w; } } continue; }
      if (this.tool === 'smooth') { const L = []; for (let i = 0; i < n; i++) { const d = this.#d2(i, hit.p, s); if (d < r2 * 1.6) L.push([i, (1 - d / r2 / 1.6) * .5 * k]); } const out = L.map(([i]) => { let a = 0, b = 0, e = 0; const q = this.near[i]; for (const j of q) { a += P[j * 3]; b += P[j * 3 + 1]; e += P[j * 3 + 2]; } return [a / q.length, b / q.length, e / q.length]; }); L.forEach(([i, w], j) => { for (let a = 0; a < 3; a++) P[i * 3 + a] += (out[j][a] - P[i * 3 + a]) * w; }); continue; }
      const f = (this.tool === 'add' ? 1 : -1) * dt * .075; for (let i = 0; i < n; i++) { const d = this.#d2(i, hit.p, s); if (d < r2 * 2) { const w = Math.exp(-d / r2 * 2) * f; P[i * 3] += N[i * 3] * w; P[i * 3 + 1] += N[i * 3 + 1] * w; P[i * 3 + 2] += N[i * 3 + 2] * w; } }
    }
    this.#sync(this.tool !== 'paint');
  }
  drop(p) { if (this.act?.p === p) this.act = null; }
  step(dt, on) {
    if (!on) return; if (this.spin) this.rotY += dt * 1.8; this.body.rotation.set(this.rotX, this.rotY, 0, 'YXZ'); this.body.updateMatrixWorld(true);
    let show = false; if (!this.act || this.act.hit) for (const p of this.ptr.values()) { if (p.near) continue; const hit = this.#pick(p.pinchX ?? p.x, p.pinchY ?? p.y); if (hit) { show = true; this.ring.position.copy(hit.p).applyMatrix4(this.mesh.matrixWorld); this.ring.quaternion.copy(this.sys.camera.quaternion); this.ring.scale.setScalar(this.size * (this.tool === 'pull' ? 1.5 : 1)); this.ring.material.color.set(this.tool === 'paint' ? this.paint : '#ffffff'); break; } } this.ring.visible = show;
  }
}
