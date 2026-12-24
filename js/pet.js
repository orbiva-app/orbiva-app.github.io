/**
 * pet.js: Bichinho virtual. Anda pelo chão de verdade, pula em cima dos móveis escaneados, busca a bolinha,
 * dorme, come e gosta de carinho. Lembra do nome, da cor e do quanto gosta da pessoa.
 *
 * Todo o corpo é feito de formas simples com uma casca de pelo; as animações saem de poucas molas (altura,
 * inclinação, esticar), então nada precisa ser baixado.
 */
import * as THREE from 'three';
import { h, icon } from './window-manager.js';
import { textField } from './virtual-keyboard.js';
import { store, glowTexture, canvasTexture, rand } from './apps.js';

const { clamp } = THREE.MathUtils, UP = THREE.Object3D.DEFAULT_UP, SIZE = 1.15;
const COLORS = { mel: ['Mel', 0xf2b25c, 0xfff0d2], neve: ['Neve', 0xf1f3f8, 0xffd9e2], noite: ['Noite', 0x4b4f78, 0xb9c2ff], menta: ['Menta', 0x6fd8b4, 0xe9fff4], rosa: ['Rosa', 0xff9fc0, 0xfff0f5] };
let _heart, _z;
const heart = () => _heart ??= canvasTexture((g, s) => { g.fillStyle = '#ff5c8a'; g.shadowColor = '#ff9dbb'; g.shadowBlur = 8; g.beginPath(); g.moveTo(s / 2, s * .82); g.bezierCurveTo(-s * .08, s * .42, s * .22, s * .02, s / 2, s * .32); g.bezierCurveTo(s * .78, s * .02, s * 1.08, s * .42, s / 2, s * .82); g.fill(); });
const zed = () => _z ??= canvasTexture((g, s) => { g.fillStyle = '#dfe9ff'; g.font = `800 ${s * .8}px system-ui`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('z', s / 2, s / 2); });

export class Pet {
  constructor(sys) { this.sys = sys; Object.assign(this, { name: store.get('pet.name', 'Bibo'), color: store.get('pet.color', 'mel'), love: store.get('pet.love', 10) }); }

  open() {
    const { sys } = this, { space } = sys;
    if (sys.wm.get('pet')) { sys.worldApp = this; return sys.wm.open({ id: 'pet' }); }
    if (!this.group) { this.#build(); this.tick = dt => this.update(dt); sys.updaters.add(this.tick); space.acquire('pet'); space.castShadows(true); }
    const b = (ic, text, fn) => h('button', { class: 'btn', html: icon(ic), on: { click: fn } }, text);
    const name = textField(sys, { value: this.name, placeholder: 'Nome', iconName: 'paw', label: 'Nome do bichinho', onSubmit: v => { this.name = v || 'Bibo'; store.set('pet.name', this.name); this.title.textContent = this.name; this.#happy(2); } }); name.el.style.maxWidth = '230px';
    this.title = h('h2', { text: this.name }); this.meter = h('i'); const dots = h('div', { class: 'pet-dots' }, Object.entries(COLORS).map(([k, [n, c]]) => h('button', { class: 'pet-dot' + (k === this.color ? ' on' : ''), 'aria-label': n, style: { background: '#' + c.toString(16).padStart(6, '0') }, on: { click: e => { this.color = k; store.set('pet.color', k); this.#paintFur(); this.#poof(); for (const x of dots.children) x.classList.toggle('on', x === e.currentTarget); } } })));
    sys.wm.open({
      id: 'pet', title: 'Bichinho', anchor: 'top', resizable: false, size: p => (p ? { w: 580, h: 340 } : { w: 980, h: 214 }),
      content: h('div', { class: 'panel grow' }, h('div', { class: 'win-head' }, this.title, h('span', { class: 'pet-love', 'aria-label': 'Carinho' }, this.meter), name.el),
        h('div', { class: 'tool' }, h('div', { class: 'tool-row' }, b('paw', 'Chamar', () => this.call()), b('bone', 'Petisco', () => this.treat()), b('recenter', 'Bolinha', () => this.throwBall()), b('moon', 'Dormir', () => this.state === 'sleep' ? this.#wake() : this.#sleep()), dots))),
      onClose: () => this.dispose(), onMinimize: () => { if (sys.worldApp === this) sys.worldApp = null; }, onRestore: () => { sys.worldApp = this; },
    });
    sys.worldApp = this; this.#meter(); this.#arrive();
  }
  async #arrive() {
    const { space } = this.sys; this.group.visible = false; await space.settled(); if (!this.group) return;
    const p = this.#ahead(1.9); this.pos.copy(p); this.pos.y = this.#top(p.x, p.z); this.group.visible = true; this.#face(this.sys.camera.position, true); this.#poof(); this.squash = -.5; this.vy = 2.4; this.air = true; this.#go('look', 2.4);
    this.sys.sound.play('chirp'); this.sys.hint(`${this.name} está no chão: incline o celular para baixo. Faça carinho passando a mão nele.`, 7000);
  }

  /* ---- corpo ---- */
  #build() {
    const g = this.group = new THREE.Group(); this.sys.scene.add(g); this.body = new THREE.Group(); g.add(this.body); g.scale.setScalar(SIZE); Object.assign(this, { pos: g.position, yaw: 0, squash: 0, squashV: 0, vy: 0, air: false, t: 0, blink: 2, state: 'idle', stateT: 0, walk: 0, bits: [], props: [], lean: 0, petting: 0 });
    // Pelo: luz macia, contorno claro e textura de fios.
    const fur = this.furU = { uA: { value: new THREE.Color() }, uB: { value: new THREE.Color() }, uL: { value: new THREE.Vector3(.35, .85, .45).normalize() } }, mat = this.fur = new THREE.ShaderMaterial({ uniforms: fur, vertexShader: 'varying vec3 vN, vP, vV; void main(){ vP = position; vN = normalize(mat3(modelMatrix) * normal); vec4 w = modelMatrix * vec4(position, 1.); vV = normalize(cameraPosition - w.xyz); gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: `varying vec3 vN, vP, vV; uniform vec3 uA, uB, uL; float h(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
        void main(){ vec3 N = normalize(vN); float d = dot(N, uL) * .5 + .5, rim = pow(1. - max(dot(N, vV), 0.), 2.4), a = atan(vP.x, vP.z), k = h(floor(vec2(a * 46., vP.y * 120.))) * .10 - .05; vec3 c = mix(uA, uB, smoothstep(.02, -.07, vP.y - .02 + abs(vP.x) * .35) * step(0., vP.z)); c *= (.52 + .56 * d) * (1. + k); c += rim * uB * .34; gl_FragColor = vec4(c, 1.); }` });
    const add = (geo, m, x = 0, y = 0, z = 0, to = this.body) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = true; to.add(o); return o; }, dark = new THREE.MeshStandardMaterial({ color: 0x17131c, roughness: .12 }), white = new THREE.MeshBasicMaterial({ color: 0xffffff }), pink = this.pink = new THREE.MeshStandardMaterial({ color: 0xff9db0, roughness: .7 });
    add(new THREE.SphereGeometry(.12, 32, 24).scale(1, .95, .96), mat, 0, .125, 0);
    this.head = new THREE.Group(); this.head.position.set(0, .205, .03); this.body.add(this.head); add(new THREE.SphereGeometry(.105, 32, 24).scale(1.08, .94, .98), mat, 0, .03, .02, this.head);
    this.ears = [-1, 1].map(s => { const e = new THREE.Group(); e.position.set(.062 * s, .105, .005); this.head.add(e); add(new THREE.ConeGeometry(.036, .105, 16).translate(0, .04, 0), mat, 0, 0, 0, e); add(new THREE.ConeGeometry(.021, .075, 12).translate(0, .034, .017), pink, 0, 0, 0, e); e.rotation.z = -.34 * s; return e; });
    this.eyes = [-1, 1].map(s => { const e = new THREE.Group(); e.position.set(.045 * s, .042, .112); e.rotation.y = .3 * s; this.head.add(e); add(new THREE.SphereGeometry(.0195, 18, 14).scale(1, 1.25, .5), dark, 0, 0, 0, e); add(new THREE.SphereGeometry(.0065, 8, 6), white, .006, .010, .0085, e); add(new THREE.SphereGeometry(.0032, 6, 5), white, -.005, -.007, .009, e); return e; });
    add(new THREE.SphereGeometry(.0095, 12, 8).scale(1.3, .85, .8), dark, 0, .012, .123, this.head); this.mouth = add(new THREE.TorusGeometry(.0105, .0022, 6, 12, Math.PI).rotateZ(Math.PI), dark, 0, -.001, .119, this.head);
    [-1, 1].forEach(s => { const c = add(new THREE.SphereGeometry(.013, 10, 8).scale(1.3, .8, .3), pink, .068 * s, .010, .098, this.head); c.rotation.y = .6 * s; c.castShadow = false; });
    this.feet = [[-1, 1], [1, 1], [-1, -1], [1, -1]].map(([x, z]) => add(new THREE.SphereGeometry(.031, 14, 10).scale(1, .8, 1.25), mat, .058 * x, .022, .055 * z, g));
    this.tail = new THREE.Group(); this.tail.position.set(0, .13, -.105); this.body.add(this.tail); this.tailBits = []; let on = this.tail; for (let i = 0; i < 5; i++) { const n = new THREE.Group(); n.position.set(0, i ? .030 : 0, i ? -.016 : 0); on.add(n); add(new THREE.SphereGeometry(.030 - Math.abs(i - 3) * .003, 12, 9), mat, 0, 0, 0, n); this.tailBits.push(n); on = n; }
    this.#paintFur();
  }
  #paintFur() { const [, a, b] = COLORS[this.color]; this.furU.uA.value.set(a); this.furU.uB.value.set(b); }
  #ahead(d, side = 0) { const { camera, gyro, space } = this.sys, yaw = gyro.yaw + side, dir = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw)), from = camera.position.clone(); from.y = Math.min(from.y, 1); return from.addScaledVector(dir, Math.min(d, Math.max(.6, space.raycast({ origin: from, direction: dir }, 6) - .35))); }
  /** Altura do que houver embaixo do ponto: chão ou móvel. */
  #top(x, z) { const { space } = this.sys, t = space.raycast({ origin: new THREE.Vector3(x, 1.45, z), direction: new THREE.Vector3(0, -1, 0) }, 2); return t < 1.4 ? Math.max(0, 1.45 - t) : 0; }
  #free(x, z) { const { space } = this.sys; return space.inside(new THREE.Vector3(x, this.#top(x, z) + .2, z)) > .12; }

  /* ---- vontades ---- */
  #go(state, time = 0) { this.state = state; this.stateT = time; this.stuck = 0; }
  #walkTo(x, z, then = 'idle', run = false) { this.goal = { x, z, then, run }; this.#go('walk', 9); }
  #think() {
    const r = Math.random(), eye = this.sys.camera.position, far = Math.hypot(eye.x - this.pos.x, eye.z - this.pos.z); if (far > 3.6) return this.call(true);
    if (r < .30) return this.#go('look', rand(1.6, 3.4)); if (r < .42) { this.#go('groom', 2.4); return; } if (r < .50) { this.vy = 2.1; this.air = true; this.sys.sound.play('chirp', { k: 1.2 }); return this.#go('idle', 1); }
    // Procura um lugar: às vezes em cima de um móvel.
    const perch = this.sys.space.room && r > .72, view = this.#ahead(1.7); for (let i = 0; i < 14; i++) { const a = rand(0, 6.28), d = rand(.5, 2.2), x = this.pos.x + Math.sin(a) * d, z = this.pos.z + Math.cos(a) * d, y = this.#top(x, z); if (Math.hypot(x - eye.x, z - eye.z) < .55 || (i < 10 && Math.hypot(x - view.x, z - view.z) > .95) || !this.#free(x, z) || y > 1.1 || (perch && y < .25 && i < 11) || (!perch && y > .25)) continue; return this.#walkTo(x, z, perch ? 'look' : 'idle'); }
    this.#go('look', 2);
  }
  call(quiet) { this.#wake(true); const p = this.#ahead(1.15, rand(-.2, .2)); this.#walkTo(p.x, p.z, 'look', true); this.sys.sound.play('chirp', { k: 1.1 }); if (!quiet) this.#where(); }
  #where() { setTimeout(() => { if (!this.group) return; const s = this.sys.project(this.pos), { H, W } = this.sys.view; if (!s.front || s.y > H * .98 || s.x < 0 || s.x > W) this.sys.hint(s.front && s.y > H ? `${this.name} está perto do seu pé: incline o celular para baixo.` : `${this.name} está ${s.cx < 0 ? 'à esquerda' : 'à direita'}.`, 3200); }, 1500); }
  #sleep() { this.#go('sleep', 1e9); this.sys.hint(`${this.name} dormiu. Toque nele ou em Chamar para acordar.`, 3000); }
  #wake(quiet) { if (this.state !== 'sleep') return; this.squash = -.35; this.#go('look', 1.6); if (!quiet) this.sys.sound.play('chirp', { k: .9 }); }
  treat() {
    this.#wake(true); const p = this.#ahead(1.3, rand(-.25, .25)), m = new THREE.Mesh(new THREE.TorusGeometry(.026, .013, 10, 20).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xc98142, roughness: .8 })); m.castShadow = true; m.position.copy(p).setY(1.1); this.sys.scene.add(m); this.props.push({ m, kind: 'treat', v: new THREE.Vector3(), r: .016, bounce: .3 }); this.sys.sound.play('pop'); this.#where();
  }
  throwBall() {
    this.#wake(true); for (const o of this.props.filter(o => o.kind === 'ball')) this.#drop(o); const { camera, gyro } = this.sys, m = new THREE.Mesh(new THREE.SphereGeometry(.036, 20, 14), new THREE.MeshStandardMaterial({ color: 0xff4d5e, roughness: .4 })); m.castShadow = true; m.position.copy(this.#ahead(.5)).setY(camera.position.y - .15); this.sys.scene.add(m);
    this.props.push({ m, kind: 'ball', v: new THREE.Vector3(-Math.sin(gyro.yaw) * 2.1, .9, -Math.cos(gyro.yaw) * 2.1), r: .036, bounce: .68, t: 0 }); this.sys.sound.play('release');
  }
  #drop(o) { this.sys.scene.remove(o.m); o.m.geometry.dispose(); o.m.material.dispose(); this.props = this.props.filter(x => x !== o); if (this.mouthful === o) this.mouthful = null; }
  #happy(n, sound = true) { for (let i = 0; i < n; i++) this.#bit(heart(), .05, 1.5); this.love = Math.min(100, this.love + n * .7); store.set('pet.love', this.love); this.#meter(); if (sound) this.sys.sound.play('chirp', { k: 1.25 }); }
  #meter() { if (this.meter) this.meter.style.width = this.love + '%'; }
  #bit(map, size, life) { const m = new THREE.Sprite(new THREE.SpriteMaterial({ map, transparent: true, depthWrite: false })); m.position.copy(this.pos); m.position.y += .36; m.position.x += rand(-.09, .09); m.position.z += rand(-.09, .09); m.scale.setScalar(.001); this.sys.scene.add(m); this.bits.push({ m, t: 0, life, size: size * rand(.8, 1.3), x: rand(-.08, .08) }); }
  #poof() { for (let i = 0; i < 10; i++) { this.#bit(glowTexture(), .11, .55); const b = this.bits.at(-1); b.x = rand(-.8, .8); b.m.material.color.set(COLORS[this.color][1]); b.m.position.y -= .2; } this.sys.sound.play('pop'); }
  #face(p, now) { const y = Math.atan2(p.x - this.pos.x, p.z - this.pos.z); if (now) this.yaw = y; this.want = y; }

  /* ---- mão ---- */
  #hit(ray) { const c = this._c ??= new THREE.Vector3(); c.copy(this.pos); c.y += .16 * SIZE; const d = c.distanceTo(ray.origin); return ray.distanceToPoint(c) < .17 + d * .02 && c.sub(ray.origin).dot(ray.direction) > 0 ? d : 0; }
  hover(p) {
    if (!this.group?.visible || this.held) return null; const d = this.#hit(p.ray); if (p.hand) p.hand.hot = !!d; if (!d) { this.px = null; return null; }
    if (this.px != null) { const m = Math.hypot(p.x - this.px, p.y - this.py); if (m > 1.2 && m < 160) this.#stroke(m); } this.px = p.x; this.py = p.y; return d;
  }
  #stroke(m) { this.petting = Math.min(1.4, this.petting + m * .004); this.joy = (this.joy || 0) + m; if (this.state === 'sleep' && this.joy > 260) this.#wake(); else if (this.state !== 'sleep' && this.state !== 'pet' && this.petting > .3) this.#go('pet', 1.6); if (this.state === 'pet') this.stateT = 1.4; if (this.joy > 420) { this.joy = 0; this.#happy(1, false); this.sys.sound.play('purr'); } }
  down(p) { if (!this.#hit(p.ray)) return false; this.#wake(true); this.held = { p, dist: clamp(this.pos.distanceTo(p.ray.origin), .6, 2.5), last: this.pos.clone(), v: new THREE.Vector3(), t: 0 }; this.#go('held'); this.sys.sound.play('chirp', { k: 1.35 }); return true; }
  move(p) { if (p.source === 'touch' && this.held?.p === p) this.held.touch = true; }
  up() { const g = this.held; if (!g) return; this.held = null; if (g.t < .28) { this.#happy(1); this.vy = 1.6; this.air = true; this.#go('look', 1.4); return; } this.vel = g.v.clone().clampLength(0, 3); this.vy = this.vel.y; this.air = true; this.#go('look', 1.6); this.sys.sound.play('release'); }

  /* ---- quadro ---- */
  update(dt) {
    if (!this.group.visible) return; this.t += dt; this.stateT -= dt; this.petting = Math.max(0, this.petting - dt * .5); const { camera } = this.sys, eye = camera.position, moving = this.state === 'walk', S = this.state, T = this._t ??= new THREE.Vector3(); let speed = 0;
    for (const o of [...this.props]) this.#prop(o, dt);
    if (S === 'held') {
      const g = this.held; g.t += dt; this.sys.rayFrom(g.p.x, g.p.y, g.p.ray).at(g.dist, T); T.y -= .14; g.dist += (Math.min(g.dist, .95) - g.dist) * Math.min(1, dt * 2); if (g.p.hand) g.p.hand.hitDist = g.dist; g.last.copy(this.pos); this.pos.lerp(T, 1 - Math.exp(-14 * dt)); this.pos.y = Math.max(0, this.pos.y); g.v.lerp(T.copy(this.pos).sub(g.last).divideScalar(Math.max(dt, .004)), .3); this.#face(eye); this.lean = clamp(g.v.x * .12, -.5, .5); this.air = false; if (g.t > 1.5 && Math.random() < dt * .8) this.#happy(1, false);
    } else {
      const ground = this.#top(this.pos.x, this.pos.z);
      if (this.air) {
        this.vy -= 9.8 * dt; this.pos.y += this.vy * dt; if (this.vel) { T.copy(this.pos).addScaledVector(this.vel, dt); if (this.#free(T.x, T.z)) { this.pos.x = T.x; this.pos.z = T.z; } else this.vel = null; }
        if (this.jump) { const j = this.jump; j.k = Math.min(1, j.k + dt / j.T); this.pos.x = j.x0 + (j.x - j.x0) * j.k; this.pos.z = j.z0 + (j.z - j.z0) * j.k; if (j.k >= 1) this.jump = null; }
        if (this.vy < 0 && this.pos.y <= ground && !this.jump) { this.pos.y = ground; this.air = false; this.vel = null; this.squashV = -Math.min(5, -this.vy * 1.6); this.vy = 0; this.sys.sound.play('dribble', { v: .8, pan: 0 }); }
      } else if (this.pos.y > ground + .05) { this.air = true; this.vy = 0; } else this.pos.y += (ground - this.pos.y) * Math.min(1, dt * 14);
      if (moving && !this.air) speed = this.#step(dt); else if (S === 'look') this.#face(eye); else if (S === 'pet') this.#face(eye);
      const treat = this.props.find(o => o.kind === 'treat' && o.rest), ball = this.props.find(o => o.kind === 'ball' && o.t > .5 && !o.done); if (ball?.t > 16) { ball.held = false; ball.done = true; this.mouthful = null; }
      if (S !== 'sleep' && S !== 'eat' && !this.air) {
        if (treat) { const d = Math.hypot(treat.m.position.x - this.pos.x, treat.m.position.z - this.pos.z); if (d < .17) { this.#go('eat', 1.5); this.food = treat; this.sys.sound.play('munch'); } else if (!this.goal?.treat) { this.#walkTo(treat.m.position.x, treat.m.position.z, 'look', true); this.goal.treat = true; } }
        else if (ball && !this.mouthful) { const d = Math.hypot(ball.m.position.x - this.pos.x, ball.m.position.z - this.pos.z); if (d < .18 && ball.m.position.y < this.pos.y + .3) { this.mouthful = ball; ball.held = true; this.sys.sound.play('chirp', { k: 1.3 }); const p = this.#ahead(1); this.#walkTo(p.x, p.z, 'give', true); } else { this.#walkTo(ball.m.position.x, ball.m.position.z, 'idle', true); } }
      }
      if (S === 'eat' && this.stateT <= 0) { if (this.food) this.#drop(this.food); this.food = null; this.goal = null; this.#happy(3); this.#go('look', 1.5); }
      else if (S === 'give') { this.#face(eye); if (this.mouthful) { const b = this.mouthful; b.held = false; b.done = true; b.v.set(Math.sin(this.yaw) * .5, .6, Math.cos(this.yaw) * .5); this.mouthful = null; this.#happy(2); setTimeout(() => this.group && this.props.includes(b) && this.#drop(b), 5000); } this.#go('look', 2); }
      else if (this.stateT <= 0 && S !== 'sleep') this.#think();
      this.lean *= Math.exp(-6 * dt);
    }
    // Molas e pose.
    this.squashV += (-this.squash * 190 - this.squashV * 13) * dt; this.squash = clamp(this.squash + this.squashV * dt, -.45, .45);
    let dy = Math.atan2(Math.sin((this.want ?? this.yaw) - this.yaw), Math.cos((this.want ?? this.yaw) - this.yaw)); this.yaw += dy * (1 - Math.exp(-(moving ? 10 : 5) * dt)); this.group.rotation.set(0, this.yaw, this.lean);
    const sleep = S === 'sleep', eat = S === 'eat', petted = S === 'pet', breath = Math.sin(this.t * (sleep ? 1.6 : 3)) * (sleep ? .035 : .014); this.walk += speed * dt * 21; const hop = speed ? Math.abs(Math.sin(this.walk)) * .022 : 0, air = this.air ? clamp(this.vy * .05, -.16, .2) : 0;
    this.body.scale.set(1 - this.squash * .5 - breath * .4 - air * .5, 1 + this.squash + breath + air, 1 - this.squash * .5 - breath * .4 - air * .5); this.body.position.y = hop - (sleep ? .03 : 0); this.body.rotation.set(speed ? .10 : eat ? .28 : 0, 0, speed ? Math.sin(this.walk) * .07 : petted ? Math.sin(this.t * 5) * .06 : 0);
    // Cabeça segue a pessoa.
    T.copy(eye).sub(this.pos); const ry = Math.atan2(T.x, T.z) - this.yaw, near = Math.atan2(Math.sin(ry), Math.cos(ry)), look = !sleep && !eat && Math.abs(near) < 1.3; const hy = look ? near * .6 : 0, hx = sleep ? .42 : eat ? .35 + Math.sin(this.t * 17) * .16 : S === 'groom' ? .5 + Math.sin(this.t * 9) * .12 : look ? clamp(-Math.atan2(T.y - .25, Math.hypot(T.x, T.z)) * .55, -.55, .3) : 0, k = 1 - Math.exp(-8 * dt);
    this.head.rotation.y += (hy - this.head.rotation.y) * k; this.head.rotation.x += (hx - this.head.rotation.x) * k; this.head.rotation.z += ((petted ? Math.sin(this.t * 3.2) * .22 : S === 'look' ? Math.sin(this.t * .9) * .14 : 0) - this.head.rotation.z) * k; this.head.position.y = .205 - (sleep ? .05 : 0);
    this.blink -= dt; if (this.blink < -.13) this.blink = rand(1.5, 4.5); const shut = sleep || petted ? .10 : this.blink < 0 ? .12 : 1; for (const e of this.eyes) e.scale.y += (shut - e.scale.y) * Math.min(1, dt * 26);
    const wag = petted || S === 'look' || eat ? 9 : speed ? 7 : 2; this.tailBits.forEach((b, i) => { b.rotation.y = Math.sin(this.t * wag - i * .5) * (sleep ? .05 : .22); b.rotation.x = i ? (sleep ? -.5 : .18) : 0; });
    this.ears.forEach((e, i) => { const s = i ? 1 : -1; e.rotation.z = -.34 * s + (Math.random() < dt * .25 ? .3 * s : 0) - (petted ? .35 * s : 0) - this.squash * .8 * s; e.rotation.x = speed ? -.25 : sleep ? -.4 : 0; });
    this.feet.forEach((f, i) => { const a = this.walk + (i === 0 || i === 3 ? 0 : Math.PI); f.position.y = .022 + (speed ? Math.max(0, Math.sin(a)) * .026 : this.air ? -.012 : 0); f.position.z = (i < 2 ? .055 : -.055) + (speed ? Math.cos(a) * .026 : 0); });
    if (sleep && Math.random() < dt * .8) this.#bit(zed(), .05, 2.2);
    if (this.mouthful) { T.set(0, .195, .165).multiplyScalar(SIZE).applyAxisAngle(UP, this.yaw).add(this.pos); this.mouthful.m.position.copy(T); }
    for (const b of this.bits) { b.t += dt; const q = b.t / b.life; b.m.position.y += dt * .22; b.m.position.x += b.x * dt * (1 + Math.sin(b.t * 5)); b.m.scale.setScalar(b.size * Math.min(1, q * 6)); b.m.material.opacity = clamp((1 - q) * 2.2, 0, 1); if (q >= 1) { this.sys.scene.remove(b.m); b.m.material.dispose(); } } this.bits = this.bits.filter(b => b.t < b.life);
  }
  /** Um passo na direção do destino; pula degraus e desvia de paredes. */
  #step(dt) {
    const g = this.goal, dx = g.x - this.pos.x, dz = g.z - this.pos.z, d = Math.hypot(dx, dz); if (d < .07 || this.stateT <= 0) { this.goal = null; this.#go(this.stateT <= 0 && g.then === 'give' ? 'give' : g.then, g.then === 'idle' ? rand(.4, 1.6) : 2.2); return 0; }
    const v = (g.run ? 1.15 : .42) * Math.min(1, .35 + d * 2.4); let yaw = Math.atan2(dx, dz) + (this.detour || 0); this.want = yaw; const x = this.pos.x + Math.sin(yaw) * v * dt, z = this.pos.z + Math.cos(yaw) * v * dt, ax = this.pos.x + Math.sin(yaw) * .19, az = this.pos.z + Math.cos(yaw) * .19, up = this.#top(ax, az) - this.pos.y;
    if (Math.abs(up) > .09) {
      if (up < 1.05) { const L = up > 0 ? .34 : .30, X = this.pos.x + Math.sin(yaw) * L, Z = this.pos.z + Math.cos(yaw) * L, h1 = Math.max(0, this.#top(X, Z) - this.pos.y) + .16; this.vy = Math.sqrt(2 * 9.8 * h1); this.jump = { x0: this.pos.x, z0: this.pos.z, x: X, z: Z, k: 0, T: this.vy / 9.8 * 1.1 }; this.air = true; this.squashV = 2.4; this.sys.sound.play('chirp', { k: 1.15 }); return v; }
      this.detour = (this.detour || 0) + (this.side ??= Math.random() < .5 ? 1 : -1) * dt * 5; return 0;
    }
    if (!this.#free(ax, az)) { this.detour = (this.detour || 0) + (this.side ??= Math.random() < .5 ? 1 : -1) * dt * 5; if ((this.stuck += dt) > 1.6) { this.stuck = 0; this.side = null; this.goal = null; this.#go('look', 1.4); } return 0; }
    this.detour = (this.detour || 0) * Math.exp(-1.6 * dt); this.pos.x = x; this.pos.z = z; return v;
  }
  #prop(o, dt) {
    if (o.held) return; if (o.t != null) o.t += dt; if (o.rest && o.kind === 'treat') return; const p = o.m.position, n = this._n ??= new THREE.Vector3(); o.v.y -= 9.8 * dt; p.addScaledVector(o.v, dt); const { space } = this.sys, down = space.raycast({ origin: n.copy(p).setY(p.y + .06), direction: this._down ??= new THREE.Vector3(0, -1, 0) }, 3), top = down < 3 && down > .001 ? Math.max(0, p.y + .06 - down) : 0;      // o que há embaixo dela, não o alto da parede ao lado
    if (p.y < top + o.r) { p.y = top + o.r; if (o.v.y < -.5) this.sys.sound.play('dribble', { v: -o.v.y * .4 }); o.v.y = o.v.y < -.45 ? -o.v.y * o.bounce : 0; const k = Math.exp(-1.5 * dt); o.v.x *= k; o.v.z *= k; if (!o.v.y) o.rest = true; }
    const deep = space.inside(p); if (deep < -.12 || p.y < -.5) { p.copy(this.#ahead(.9)).setY(1); o.v.set(0, 0, 0); } else if (deep < o.r && p.y > top + o.r + .03) { space.volume?.normal(p.x, p.y, p.z, n); const vn = o.v.dot(n); if (vn < 0) o.v.addScaledVector(n, -vn * 1.6); p.addScaledVector(n, .02); } o.m.rotation.x += o.v.z * dt / o.r; o.m.rotation.z -= o.v.x * dt / o.r;
  }
  onRoom() { if (this.group) this.air = true; }
  dispose() {
    const { sys } = this; sys.updaters.delete(this.tick); if (sys.worldApp === this) sys.worldApp = null; for (const o of [...this.props]) this.#drop(o); for (const b of this.bits) { sys.scene.remove(b.m); b.m.material.dispose(); }
    sys.scene.remove(this.group); this.group.traverse(o => { o.geometry?.dispose(); o.material?.dispose?.(); }); this.group = null; this.held = this.goal = null; sys.space.castShadows(false); sys.space.release('pet');
  }
}
