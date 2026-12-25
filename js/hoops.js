/**
 * hoops.js: Basquete em Casa. A cesta fica presa na parede de verdade (ou no ar, sem sala escaneada) e a bola
 * tem tamanho, peso e quique reais. A bola gruda na mão que chega perto (ou que se fecha) e sai no impulso para cima.
 * O dedo na tela também serve.
 */
import * as THREE from 'three';
import { h, icon, segmented } from './window-manager.js';
import { store, merge, canvasTexture, rand } from './apps.js';
import { Game } from './game.js';

const { clamp } = THREE.MathUtils, G = 9.81, R = .12, RIM = .235, ROUND = 60, STEP = 1 / 240;
/** Quanto do erro de mira e de força sobra depois da ajuda. */
const LEVELS = { easy: { label: 'Fácil', keep: .16 }, normal: { label: 'Normal', keep: .38 }, pro: { label: 'Profissional', keep: .8 } };
const ORANGE = new THREE.Color(1, .5, .12), FIRE = new THREE.Color(1, .34, .06), GOLD = new THREE.Color(1, .82, .35);

export class Hoops extends Game {
  constructor(sys) {
    super(sys, { id: 'hoops', title: 'Basquete em Casa', icon: 'hoop', color: 'g-orange', tips: [['Pegar', 'Chegue a mão perto da bola e ela gruda sozinha. Fechar a mão ou pinçar também pega, de longe.'], ['Arremessar', 'Jogue a mão para cima: a bola sai no impulso, nem precisa abrir os dedos. Com o dedo na tela, deslize para cima.'], ['Em chamas', 'Três seguidas acendem a bola e os pontos valem o dobro.']] });
    this.showHands = true; this.level = store.get('hoops.level', 'normal'); this.free = store.get('hoops.free', false);
  }
  options() { return [segmented(Object.entries(LEVELS).map(([k, v]) => [k, v.label]), this.level, v => { this.level = v; store.set('hoops.level', v); }), segmented([['t', '60 segundos'], ['f', 'Livre']], this.free ? 'f' : 't', v => { this.free = v === 'f'; store.set('hoops.free', this.free); })]; }
  extras() { return [h('div', { class: 'bl' }, h('button', { class: 'btn', style: { 'pointer-events': 'auto' }, html: icon('hoop'), on: { pointerdown: e => { e.stopPropagation(); if (this.state === 'playing') { this.#place(true); this.sys.sound.play('snap'); } } } }, 'Pôr aqui'))]; }

  build() {
    this.sys.hands.engine.setHands(1);
    // Cesta: a origem é o centro do aro; +Z sai da parede.
    const g = this.hoop = new THREE.Group(); this.root.add(g); const Z = -(RIM + .15);
    const board = new THREE.Mesh(new THREE.BoxGeometry(1.1, .74, .03), new THREE.MeshStandardMaterial({ roughness: .25, metalness: .05, map: own(canvasTexture((c, s) => {
      c.fillStyle = '#f7f9fd'; c.fillRect(0, 0, s, s); c.strokeStyle = '#ff5a1f'; c.lineWidth = s * .035; c.strokeRect(s * .02, s * .02, s * .96, s * .96); c.lineWidth = s * .026; c.strokeRect(s * .32, s * .36, s * .36, s * .42); c.fillStyle = 'rgba(20,40,80,.05)'; for (let i = 0; i < 40; i++) c.fillRect(Math.random() * s, Math.random() * s, s * .2, 1);
    }, 512)) })); board.position.set(0, .27, Z); board.castShadow = board.receiveShadow = true; g.add(board); this.boardZ = Z + .015;
    const orange = new THREE.MeshStandardMaterial({ color: 0xff5a1f, metalness: .55, roughness: .35, emissive: 0xff3a00, emissiveIntensity: .12 }), rim = this.rim = new THREE.Mesh(merge([new THREE.TorusGeometry(RIM, .011, 10, 44).rotateX(Math.PI / 2), new THREE.BoxGeometry(.13, .06, .16).translate(0, -.012, Z + .085)]), orange); rim.castShadow = true; g.add(rim);
    // Rede: fios em losango; o balanço e a abertura são feitos no vértice.
    const seg = 14, rows = 6, pos = [], at = (i, j) => { const a = (i + (j % 2) * .5) / seg * Math.PI * 2, k = j / rows; pos.push(Math.cos(a), k, Math.sin(a)); };
    for (let j = 0; j < rows; j++) for (let i = 0; i < seg; i++) { at(i, j); at(j % 2 ? i + 1 : i, j + 1); at(i, j); at(j % 2 ? i : i - 1, j + 1); }
    const net = new THREE.BufferGeometry(); net.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); this.netU = { uT: { value: 9 }, uS: { value: 0 }, uTime: { value: 0 } };
    const mesh = new THREE.LineSegments(net, new THREE.ShaderMaterial({ uniforms: this.netU, transparent: true, vertexShader: `uniform float uT, uS, uTime; varying float vK; void main(){ float k = position.y, e = exp(-uT * 3.2), w = sin(uT * 15. - k * 5.) * e * uS; float r = ${RIM} * mix(1., .56, smoothstep(0., .8, k)) * (1. + w * .32 * sin(k * 3.14)); vec3 p = vec3(position.x * r, -k * (.42 - w * .10), position.z * r); p.x += (sin(uTime * 1.3) * .008 + cos(uT * 11.) * e * uS * .06) * k * k; p.z += sin(uT * 9.) * e * uS * .05 * k * k; vK = k; gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.); }`, fragmentShader: 'varying float vK; void main(){ gl_FragColor = vec4(vec3(.98), .92 - vK * .15); }' })); mesh.frustumCulled = false; g.add(mesh);
    this.ring = new THREE.Mesh(new THREE.TorusGeometry(RIM, .02, 8, 44).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffb347, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false })); g.add(this.ring);
    // Aro de luz em volta da bola: acende quando a mão está ao alcance.
    this.halo = new THREE.Mesh(new THREE.TorusGeometry(R * 1.2, .0045, 8, 56), new THREE.MeshBasicMaterial({ color: 0xffc46b, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false })); this.halo.renderOrder = 5; this.root.add(this.halo);
    this.ballGeo = new THREE.SphereGeometry(R, 36, 24); this.skin = own(canvasTexture((c, s) => {
      c.fillStyle = '#d9702a'; c.fillRect(0, 0, s, s); for (let i = 0; i < 5200; i++) { c.fillStyle = `rgba(${Math.random() < .5 ? '90,35,5' : '255,190,120'},.16)`; c.fillRect(Math.random() * s, Math.random() * s, 2, 2); }
      c.strokeStyle = '#1d120c'; c.lineWidth = s * .012; const L = (...p) => { c.beginPath(); c.moveTo(p[0] * s, p[1] * s); for (let i = 2; i < p.length; i += 2) c.lineTo(p[i] * s, p[i + 1] * s); c.stroke(); }; L(0, .5, 1, .5); L(.25, 0, .25, 1); L(.75, 0, .75, 1);
      for (const x of [0, .5, 1]) { c.beginPath(); c.ellipse(x * s, .5 * s, .135 * s, .30 * s, 0, 0, 7); c.stroke(); }
    }, 512)); this.balls = [];
  }
  /** Com a bola na mão, a palma aberta é parte do arremesso, não um pedido de pausa. */
  holding(hand) { return this.held?.hand === hand || (this.touchT || 0) > 0; }
  onExit() { this.sys.hands.engine.setHands(2); }
  clear() { for (const b of this.balls || []) { this.root.remove(b.m); b.m.material.dispose(); } this.balls = []; this.held = null; }
  onRoom() { if (this.state === 'playing') this.#place(false); }

  /** Põe a cesta na parede para onde a pessoa olha; sem parede, no ar à frente. */
  #place(look) {
    const { space, camera, gyro } = this.sys, yaw = look ? gyro.yaw : this.front, eye = camera.position, dir = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw)), top = Math.min(2.05, (space.room?.ceilingY || 9) - .72), from = eye.clone().setY(Math.min(top + .2, (space.room?.ceilingY || 9) - .3)), hit = space.wall({ origin: from, direction: dir }, 6), n = new THREE.Vector3(), wall = hit?.d > 1.3;
    if (wall) { n.copy(hit.n); this.hoop.position.copy(from).addScaledVector(dir, hit.d).addScaledVector(n, RIM + .19); }
    if (!wall) { n.copy(dir).negate(); this.hoop.position.copy(eye).addScaledVector(dir, 2.9); }
    this.hoop.position.y = wall ? top : Math.max(1.75, eye.y + .42); this.hoop.rotation.y = Math.atan2(n.x, n.z); this.hoop.updateMatrixWorld(true); this.inv = this.hoop.matrixWorld.clone().invert(); this.normal = n.clone();
    this.pop = 0; this.fx.burst(this.hoop.position, ORANGE, 26, 2, 40, .6); if (look) this.sys.hint(wall ? 'Cesta presa na parede.' : 'Sem parede reconhecida aqui: a cesta ficou no ar.', 2600);
  }
  play() { this.time = ROUND; this.made = this.shots = this.streak = this.bestStreak = 0; this.count = 3; this.countT = 0; this.#place(false); this.#new(); this.banner(this.free ? 'Jogo livre' : 'Valendo', 'Chegue a mão na bola e jogue para cima'); this.#paint(); }
  #new() { const m = new THREE.Mesh(this.ballGeo, new THREE.MeshStandardMaterial({ map: this.skin, roughness: .78, emissive: 0xff4a00, emissiveIntensity: 0 })); m.castShadow = true; const b = { m, p: m.position, v: new THREE.Vector3(), w: new THREE.Vector3(1, .4, 0), state: 'ready', t: 0, scale: 0, touched: false, scored: false }; this.root.add(m); this.balls.push(b); this.ready = b; b.p.copy(this.#rest()); if (this.balls.length > 7) { const o = this.balls.shift(); this.root.remove(o.m); o.m.material.dispose(); } }
  /** Onde a bola espera: à frente e abaixo do centro, onde a câmera ainda enxerga bem a mão. Com a mão por perto, vem até ela. */
  #rest() {
    const { camera, view } = this.sys, z = .95, hh = view.H / 2 / view.f, r = (this._r ??= new THREE.Vector3()).set(0, -Math.min(hh * .56, .36) * z, -z);
    if (this.pull > .01 && this.lure) r.lerp((this._u ??= new THREE.Vector3()).set((this.lure.x - view.W / 2) / view.f * z, -(this.lure.y - view.H / 2) / view.f * z, -z), this.pull * .8);
    return r.applyMatrix4(camera.matrixWorld);
  }

  /* ---- pegar e soltar ---- */
  down(p) { if (this.state === 'playing' && p.source !== 'hand') this.#grab({ by: p, touch: true }); return true; }
  up(p) { const H = this.held; if (H?.by === p) { if (H.vy > .35) this.#throw(H); else this.#drop(); } }
  /** Centro da mão na tela (onde a bola fica) e a ponta do movimento (punho e dedos juntos). */
  #palm(hand) { const s = hand.shown, U = Math.max(this.sys.view.W, this.sys.view.H), x = (s[15] + s[27] + s[39] + s[18] + s[30]) / 5 * U, y = (s[16] + s[28] + s[40] + s[19] + s[31]) / 5 * U; return { x, y, sx: (s[27] * 1.5 - s[0] * .5) * U, sy: (s[28] * 1.5 - s[1] * .5) * U }; }
  static closed(hand) { return hand.pinching || hand.fist || hand.strength > .8; }
  /** A mão chegou perto: a bola vem e gruda. Mão fechada pega de qualquer lugar. */
  #reach(dt) {
    let want = 0; const b = this.ready, { view, project } = this.sys;
    if (b && !this.held && b.scale > .5) {
      const s = this.sys.project(b.p), r = R / s.depth * view.f, near = Math.max(r * 1.55, Math.min(view.W, view.H) * .30); let best = null, bd = 1e9;
      for (const hand of this.sys.hands.hands) if (hand.visible) { const p = this.#palm(hand), d = Math.hypot(p.x - s.x, p.y - s.y); if (d < bd) { bd = d; best = { hand, p }; } }
      if (best) {
        const shut = Hoops.closed(best.hand); want = shut || bd < near ? 1 : clamp(1.8 - bd / near, 0, .6); this.lure = best.p; this.touchT = bd < near ? (this.touchT || 0) + dt : 0;
        if ((shut && bd < near * 3.2) || this.touchT > .10) { this.#grab({ by: best.hand, hand: best.hand, shut }); want = 1; }
      }
    }
    this.pull = (this.pull || 0) + (want - (this.pull || 0)) * (1 - Math.exp(-9 * dt));
  }
  #grab(H) { if (this.held || !this.ready) return; this.touchT = 0; this.held = Object.assign(H, { ball: this.ready, trace: [], t: 0, vx: 0, vy: 0, peak: 0, age: 0, gone: 0 }); this.ready.state = 'held'; this.sys.sound.play('grab'); navigator.vibrate?.(12); }
  #drop() { if (!this.held) return; this.held.ball.state = 'ready'; this.held = null; }
  /** Segue a mão e decide a hora de soltar: no pico do impulso para cima, ao abrir os dedos ou se a mão rápida sumir da câmera. */
  #carry(H, dt) {
    const { view } = this.sys, now = performance.now(), unit = Math.min(view.W, view.H), lost = H.hand && !H.hand.visible; H.age += dt;
    if (lost) { H.gone += dt; if (H.peak > .9 && now - H.peakT < 300) return this.#throw(H, true); if (H.gone > .45) this.#drop(); return; }
    H.gone = 0; const p = H.hand ? this.#palm(H.hand) : { x: H.by.x, y: H.by.y, sx: H.by.x, sy: H.by.y }; H.p = p;
    H.trace.push({ x: p.sx, y: p.sy, t: now }); while (H.trace.length > 2 && now - H.trace[0].t > 85) H.trace.shift();
    const a = H.trace[0], s = (now - a.t) / 1000; if (s < .03) return; H.vx = (p.sx - a.x) / s / unit; H.vy = (a.y - p.sy) / s / unit;      // alturas de tela por segundo
    if (H.peak && now - H.peakT > 320) H.peak = 0; if (H.vy > H.peak) { H.peak = H.vy; H.peakT = now; H.px = H.vx; }
    if (!H.hand) return; const shut = Hoops.closed(H.hand);
    if (H.shut && !shut) { if ((H.openT = (H.openT || 0) + dt) > .03) { H.shut = false; if (H.peak > .7) return this.#throw(H, true); } } else { H.openT = 0; H.shut ||= shut; }
    H.low = Math.max(p.sy, (H.low ?? p.sy) - unit * .25 * dt); const rise = (H.low - p.sy) / unit;          // um tranco curto não arremessa: a mão tem de subir de verdade
    if (H.age > .12 && rise > .18 && H.peak > (H.shut ? 2.3 : 1.7) && H.vy < H.peak * .74) this.#throw(H, true);
  }
  #throw(H, peak = false) {
    const b = H.ball, { camera } = this.sys, vx = peak ? H.px : H.vx, vy = peak ? H.peak : H.vy; this.held = null; b.state = 'ready';
    const rim = this.hoop.position, dx = rim.x - b.p.x, dz = rim.z - b.p.z, d = Math.hypot(dx, dz) || .01, dy = rim.y - b.p.y, keep = LEVELS[this.level].keep, look = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    const want = Math.atan2(dx, dz), aim = Math.atan2(look.x, look.z) - Math.atan2(vx, vy) * .55; let off = Math.atan2(Math.sin(aim - want), Math.cos(aim - want)); if (Math.abs(off) < .5) off *= keep;   // olhando para longe da cesta não há ajuda
    const ang = this.#arc(b.p.y, d, dy), c = Math.cos(ang), v0 = Math.sqrt(Math.max(1, G * d * d / (2 * c * c * Math.max(.05, d * Math.tan(ang) - dy))));
    const speed = Math.hypot(vx, vy), pow = clamp(Math.sqrt(speed / 3.4), .6, 1.4), k = 1 + (pow - 1) * keep * .22 + rand(-.004, .004), yaw = want + off;
    b.v.set(Math.sin(yaw) * c * v0 * k, Math.sin(ang) * v0 * k, Math.cos(yaw) * c * v0 * k); b.w.set(-Math.cos(yaw) * 9, 0, Math.sin(yaw) * 9); b.state = 'fly'; b.t = 0; b.shot = { pow, k, off, ang, d }; b.fire = this.streak >= 3; b.dist = d; b.scored = b.touched = b.missed = false; this.ready = null; this.pull = 0; this.nextT = .32; this.shots++;
    this.sys.sound.noise({ d: .2, g: .14, ff: 700, ft: 1500, q: 1, bus: 'fx' });
  }
  /** Ângulo em que a bola chega ao aro já descendo (perto de 45°), sem bater no teto. */
  #arc(y, d, dy) { const top = (this.sys.space.room?.ceilingY || 9) - R - .04; let t; for (let e = 1.1; e > .72; e -= .06) { t = Math.max(1, 2 * dy / d + e); if (y + d * d * t * t / (4 * Math.max(.05, d * t - dy)) < top) break; } return Math.min(1.45, Math.atan(t)); }

  /* ---- física ---- */
  #ball(b, dt) {
    const L = this._l ??= new THREE.Vector3(), V = this._v ??= new THREE.Vector3(), Nn = this._n ??= new THREE.Vector3(), rot = this.hoop.rotation.y, up = THREE.Object3D.DEFAULT_UP;
    for (let left = dt; left > 1e-5; left -= STEP) {
      const s = Math.min(STEP, left); b.v.y -= G * s; b.p.addScaledVector(b.v, s);
      // Aro e tabela, no espaço da cesta.
      L.copy(b.p).applyMatrix4(this.inv);
      if (Math.abs(L.x) < 1 && Math.abs(L.y) < 1 && L.z > -.6 && L.z < 1) {
        const was = b.ly ?? L.y, hr = Math.hypot(L.x, L.z); V.copy(b.v).applyAxisAngle(up, -rot); let hit = null;
        const cx = L.x / (hr || 1) * RIM, cz = L.z / (hr || 1) * RIM; Nn.set(L.x - cx, L.y, L.z - cz); let q = Nn.length(); if (q < R + .011) { Nn.divideScalar(q || 1); this.#bounce(L, V, Nn, R + .011 - q, .52, 'rim', b); hit = true; }
        const bx = clamp(L.x, -.55, .55), by = clamp(L.y, -.10, .64), bz = this.boardZ; if (L.z > bz - .05) { Nn.set(L.x - bx, L.y - by, L.z - Math.min(L.z, bz)); q = Nn.length(); if (q < R && q > 0) { Nn.divideScalar(q); this.#bounce(L, V, Nn, R - q, .62, 'board', b); hit = true; } else if (q === 0) { Nn.set(0, 0, 1); this.#bounce(L, V, Nn, R, .62, 'board', b); hit = true; } }
        if (hit) { b.p.copy(L).applyMatrix4(this.hoop.matrixWorld); b.v.copy(V).applyAxisAngle(up, rot); }
        // Dentro da rede a bola perde velocidade.
        if (was >= 0 && L.y < 0 && hr < RIM - .02 && V.y < 0 && !b.scored) this.#basket(b);
        if (b.scored && L.y < 0 && L.y > -.42 && hr < RIM) { b.v.x *= 1 - 6 * s; b.v.z *= 1 - 6 * s; b.v.y *= 1 - 2.6 * s; }
        b.ly = L.y;
      } else b.ly = null;
      if (b.p.y < R && b.v.y < 0) { const v = -b.v.y; b.p.y = R; b.v.y = v > .35 ? v * .76 : 0; b.v.x *= .985; b.v.z *= .985; b.w.set(b.v.z / R, 0, -b.v.x / R); if (v > .5) this.sys.sound.play('dribble', { v, pan: this.pan(b.p) }); if (b.state === 'fly' && !b.scored) this.#miss(b); if (v < .4) { b.v.x *= 1 - 1.2 * s; b.v.z *= 1 - 1.2 * s; } }
    }
    // Paredes e móveis de verdade.
    const { space } = this.sys; if (space.volume) { const q = space.inside(b.p); if (q < R && b.p.y > R + .02) { space.volume.normal(b.p.x, b.p.y, b.p.z, Nn); const vn = b.v.dot(Nn); b.p.addScaledVector(Nn, Math.min(.06, R - q)); if (vn < 0) { b.v.addScaledVector(Nn, -vn * 1.6); if (vn < -.6) this.sys.sound.play('dribble', { v: -vn, pan: this.pan(b.p) }); } } }
    const w = b.w.length(); if (w > .01) b.m.quaternion.premultiply((this._q ??= new THREE.Quaternion()).setFromAxisAngle(this._x ??= new THREE.Vector3(), 0).setFromAxisAngle(this._x.copy(b.w).divideScalar(w), w * dt));
  }
  #bounce(p, v, n, deep, e, kind, b) { p.addScaledVector(n, deep); const vn = v.dot(n); if (vn >= 0) return; v.addScaledVector(n, -vn * (1 + e)); b.w.multiplyScalar(.7); if (kind === 'rim') b.touched = true; if (vn < -.4 && b.t - (b.sfx ?? -1) > .06) { b.sfx = b.t; this.sys.sound.play(kind === 'rim' ? 'rim' : 'dribble', { v: -vn, pan: this.pan(b.p) }); if (kind === 'rim') this.rimT = 1; } }
  #basket(b) {
    b.scored = true; this.made++; this.streak++; this.bestStreak = Math.max(this.bestStreak, this.streak); this.combo = this.streak; const swish = !b.touched, pts = ((swish ? 3 : 2) + (b.dist > 3.6 ? 1 : 0)) * (this.streak > 3 ? 2 : 1), at = this.hoop.position; this.score += pts;
    this.netU.uT.value = 0; this.netU.uS.value = 1; this.glow = 1; this.shake = Math.min(1, this.shake + .35); this.sys.sound.play('swish', { pan: this.pan(at) }); navigator.vibrate?.(25);
    this.fx.burst(at, this.streak >= 3 ? FIRE : GOLD, 34, 2.4, 44, .7); this.fx.burst(at, ORANGE, 18, 1.6, 60, .5); this.float(at, `${swish ? 'Só rede! ' : ''}+${pts}`, swish ? 'head' : '');
    if (this.streak === 3) { this.banner('Em chamas', 'Pontos em dobro'); this.sys.sound.play('power'); } else if (this.streak > 3 && this.streak % 5 === 0) this.banner(`${this.streak} seguidas`);
    if (!this.free) this.time = Math.min(ROUND, this.time + (swish ? 2 : 1)); this.#paint();
  }
  #miss(b) { b.state = 'loose'; if (this.streak >= 3) this.sys.sound.play('miss'); this.streak = this.combo = 0; this.#paint(); }
  #paint() { const e = this.el; e.bar.style.width = (this.free ? 100 : this.time / ROUND * 100) + '%'; e.barBox.classList.toggle('low', !this.free && this.time < 10); e.left.textContent = this.free ? 'LIVRE' : `${Math.ceil(this.time)}s`; e.right.textContent = `${this.made}/${this.shots}`; e.score.textContent = this.score; e.combo.textContent = this.streak > 1 ? `SEQUÊNCIA ${this.streak}` : ''; e.top.textContent = ''; }

  tick(dt) {
    const playing = this.state === 'playing', { camera, view } = this.sys, T = this._t ??= new THREE.Vector3();
    this.netU.uT.value += dt; this.netU.uTime.value += dt; this.glow = Math.max(0, (this.glow || 0) - dt * 1.6); this.ring.material.opacity = this.glow; this.ring.scale.setScalar(1 + (1 - this.glow) * 1.1); this.rimT = Math.max(0, (this.rimT || 0) - dt * 4); this.rim.rotation.x = Math.sin(this.rimT * 16) * this.rimT * .05;
    if (this.pop != null) { this.pop = Math.min(1, this.pop + dt * 2.6); const k = 1 - (1 - this.pop) ** 3; this.hoop.scale.setScalar(Math.max(.001, k + Math.sin(k * Math.PI) * .12)); if (this.pop >= 1) { this.hoop.scale.setScalar(1); this.pop = null; } }
    if (playing) {
      if (!this.ready && !this.held && (this.nextT -= dt) <= 0) this.#new();
      this.#reach(dt); if (this.held) this.#carry(this.held, dt);
      if (!this.free) { const was = this.time; this.time -= dt; if (this.time < 6 && Math.ceil(was) !== Math.ceil(this.time)) this.sys.sound.play('tick', { hi: this.time < 1 }); if (this.time <= 0) { this.sys.sound.play('buzzer'); this.#drop(); this.over([[this.score, 'Pontos'], [`${this.made}/${this.shots}`, 'Cestas'], [this.shots ? Math.round(this.made / this.shots * 100) + '%' : '0%', 'Acerto'], [this.bestStreak, 'Sequência']], 'Acabou o tempo'); } }
      if ((this.pt = (this.pt || 0) - dt) <= 0) { this.pt = .15; this.#paint(); }
    }
    for (const b of this.balls) {
      b.t += dt; b.scale = Math.min(1, b.scale + dt * 5); b.m.scale.setScalar(b.scale);
      if (b.state === 'ready') { b.p.lerp(this.#rest(), 1 - Math.exp(-16 * dt)); b.m.rotation.y += dt * .8; }
      else if (b.state === 'held') {
        const p = this.held?.p; if (!this.held) { b.state = 'ready'; continue; } if (!p) continue;
        T.set((p.x - view.W / 2) / view.f * .82, -(p.y - view.H / 2) / view.f * .82 + .03, -.82).applyMatrix4(camera.matrixWorld); b.p.lerp(T, 1 - Math.exp(-(this.held.age < .2 ? 18 : 45) * dt)); b.m.rotation.x -= this.held.vy * dt * 2;
      } else this.#ball(b, dt);
      const hot = b.state === 'fly' ? b.fire : this.streak >= 3 && b === this.ready; b.m.material.emissiveIntensity += ((hot ? .55 : 0) - b.m.material.emissiveIntensity) * Math.min(1, dt * 8); if (hot) this.fx.burst(b.p, Math.random() < .5 ? FIRE : GOLD, 2, .35, 46, .45, T.set(0, .5, 0));
      if (b.state === 'fly' && b.t > 6) this.#miss(b);
    }
    const B = this.held?.ball || this.ready, glow = playing && B ? (this.held ? .25 : .18 + .75 * (this.pull || 0)) : 0; this.halo.visible = glow > 0; if (B) { this.halo.position.copy(B.p); this.halo.quaternion.copy(camera.quaternion); this.halo.scale.setScalar(B.scale * (1 + .035 * Math.sin(this.netU.uTime.value * 5))); } this.halo.material.opacity += (glow - this.halo.material.opacity) * Math.min(1, dt * 10);
    const old = this.balls.filter(b => b.t > 11 && (b.state === 'loose' || b.scored)); for (const b of old) { this.root.remove(b.m); b.m.material.dispose(); } if (old.length) this.balls = this.balls.filter(b => !old.includes(b));
  }
}
const own = t => { t.userData.own = true; t.anisotropy = 4; return t; };
