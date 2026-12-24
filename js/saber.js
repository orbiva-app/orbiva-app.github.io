/**
 * saber.js: Sabre no Ritmo. Os blocos chegam na batida e são cortados com um sabre de luz em cada mão.
 *
 * A música é sintetizada aqui mesmo, passo a passo, e o relógio do jogo é o relógio do áudio: bloco e batida
 * não saem do compasso nem quando a imagem engasga. O corte é testado na tela, com tolerância e com o rastro
 * do sabre entre dois quadros, porque a mão rápida pula de um lugar para o outro.
 */
import * as THREE from 'three';
import { segmented } from './window-manager.js';
import { store, merge, rand } from './apps.js';
import { Game } from './game.js';

const { clamp } = THREE.MathUtils, TAU = Math.PI * 2, HIT = 1.4, FAR = 24;          // onde o bloco é cortado e onde nasce, em metros
const LEVELS = { easy: { label: 'Fácil', every: 8, fly: 2.3, miss: 5 }, normal: { label: 'Normal', every: 4, fly: 1.9, miss: 9 }, hard: { label: 'Difícil', every: 2, fly: 1.55, miss: 12 } };
const N = m => 440 * 2 ** ((m - 69) / 12);
/** Cada música: andamento, compassos, acordes (nota grave) e desenhos de 16 passos. */
const SONGS = {
  sunset: { name: 'Pôr do Sol Neon', bpm: 104, bars: 30, minor: [0, 3, 7, 10], roots: [45, 41, 48, 43], kick: 'x...x...x...x...', snare: '....x.......x...', hat: '..x...x...x...x.', bass: 'x.xx.xx.x.xx.xx.', arp: 'x..x..x.x..x..x.', wave: 'sawtooth', cut: 1500 },
  pulse: { name: 'Pulso', bpm: 124, bars: 36, minor: [0, 3, 7, 14], roots: [50, 50, 46, 48], kick: 'x...x...x...x...', snare: '....x.......x..x', hat: 'x.x.x.x.x.x.x.x.', bass: '..x...x...x...xx', arp: 'x.x..x.xx.x..x.x', wave: 'square', cut: 2200 },
  hyper: { name: 'Hipervelocidade', bpm: 142, bars: 42, minor: [0, 7, 12, 15], roots: [40, 43, 38, 45], kick: 'x...x...x..xx...', snare: '....x.......x...', hat: 'xxx.xxx.xxx.xxx.', bass: 'xxxxxxxxxxxxxxxx', arp: 'x.xx.xx.x.xx.xx.', wave: 'sawtooth', cut: 3000 },
};
const RED = new THREE.Color(1, .16, .38), BLUE = new THREE.Color(.10, .62, 1);

export class Saber extends Game {
  constructor(sys) {
    super(sys, { id: 'saber', title: 'Sabre no Ritmo', icon: 'saber', color: 'g-pink', room: false, tips: [['Cortar', 'Passe a mão pelo bloco quando ele chegar perto. Sem a mão, risque a tela com o dedo.'], ['Seta', 'Cortar na direção da seta vale o dobro.'], ['Duas mãos', 'Rosa é da esquerda, azul é da direita. Precisa do celular apoiado.']] });
    this.level = store.get('saber.level', 'normal'); this.song = store.get('saber.song', 'sunset'); this.two = store.get('saber.two', false);
  }
  options() {
    const keep = (k, f) => v => { this[k] = f ? f(v) : v; store.set('saber.' + k, this[k]); };
    return [segmented(Object.entries(LEVELS).map(([k, v]) => [k, v.label]), this.level, keep('level')), segmented(Object.entries(SONGS).map(([k, v]) => [k, v.name]), this.song, keep('song')), segmented([['1', 'Uma mão'], ['2', 'Duas mãos']], this.two ? '2' : '1', keep('two', v => v === '2'))];
  }

  /* ---- montagem ---- */
  build() {
    this.stage = new THREE.Group(); this.root.add(this.stage); this.u = { uTime: { value: 0 }, uBeat: { value: 0 }, uFever: { value: 0 } };
    const dark = this.dark = new THREE.Mesh(new THREE.SphereGeometry(40, 24, 14), new THREE.MeshBasicMaterial({ color: 0x03040d, transparent: true, opacity: 0, side: THREE.BackSide, depthWrite: false })); dark.renderOrder = -4; this.root.add(dark); this.night = new THREE.Color(0x03040d); this.gold = new THREE.Color(1, .7, .2);
    // Pista: linhas que correm para a pessoa e acendem na batida.
    const lane = new THREE.Mesh(new THREE.PlaneGeometry(2.6, FAR + 2).rotateX(-Math.PI / 2).translate(0, -1.15, -FAR / 2 + 1), new THREE.ShaderMaterial({ uniforms: this.u, transparent: true, depthWrite: false, side: THREE.DoubleSide, vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      fragmentShader: `varying vec2 vUv; uniform float uTime, uBeat, uFever; void main(){ float x = vUv.x, y = vUv.y * 26.; float e = smoothstep(.018, .0, min(x, 1. - x)) * 1.6, g = smoothstep(.012, 0., abs(fract(x * 4.) - .5) - .485); g = smoothstep(.985, 1., abs(fract(x * 4.) * 2. - 1.));
        float c = smoothstep(.93, 1., fract(y * .5 - uTime * 3.)); vec3 A = mix(vec3(1., .16, .5), vec3(1., .75, .2), uFever), B = mix(vec3(.1, .6, 1.), vec3(1., .4, .1), uFever), k = mix(A, B, x); float f = smoothstep(1., .55, vUv.y) * smoothstep(0., .06, vUv.y); gl_FragColor = vec4(k * (1. + uBeat), (e + g * .35 + c * .28 * (.4 + uBeat) + .10) * f); }` }));
    lane.renderOrder = -2; this.stage.add(lane);
    // Arcos ao fundo.
    this.rings = Array.from({ length: 9 }, (_, i) => { const m = new THREE.Mesh(new THREE.TorusGeometry(3.1, .035, 6, 4), new THREE.MeshBasicMaterial({ transparent: true, blending: THREE.AdditiveBlending, depthWrite: false })); m.position.set(0, .3, -4 - i * 2.4); m.renderOrder = -3; this.stage.add(m); return m; });
    const box = new THREE.BoxGeometry(1, 1, 1);
    this.boxGeo = box; this.blockMat = (color, half = false) => new THREE.ShaderMaterial({
      uniforms: { uC: { value: color.clone() }, uDot: { value: 0 }, uCut: { value: new THREE.Vector3(0, 0, 0) }, uA: { value: 1 }, uBeat: this.u.uBeat }, transparent: true, side: half ? THREE.DoubleSide : THREE.FrontSide,
      vertexShader: 'varying vec3 vP, vN, vW; varying vec2 vUv; void main(){ vUv = uv; vP = position; vN = normal; vW = normalize(normalMatrix * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      fragmentShader: `varying vec3 vP, vN, vW; varying vec2 vUv; uniform vec3 uC, uCut; uniform float uDot, uA, uBeat; void main(){
        if (uCut.z != 0. && dot(vP.xy, uCut.xy) * uCut.z < 0.) discard; vec2 p = vUv - .5; float m = max(abs(p.x), abs(p.y)), edge = smoothstep(.41, .455, m), rim = smoothstep(.34, .5, m);
        vec3 c = uC * (.20 + .35 * max(dot(vW, normalize(vec3(.3, .8, .6))), 0.)) + uC * rim * .5; c = mix(c, mix(uC, vec3(1.), .30) * (1.05 + uBeat * .5), edge);
        if (vN.z > .5) { float a; if (uDot > .5) a = smoothstep(.155, .135, length(p)); else { float t = p.y - .06; a = smoothstep(.01, -.01, abs(p.x) - (.30 + (t - .19) * 1.15)) * step(t, .19) * step(-.20, t); } c = mix(c, vec3(1.), a); }
        if (!gl_FrontFacing) c = mix(uC, vec3(1.), .55) * 1.3; gl_FragColor = vec4(c, uA); }` });
    // Blocos e metades prontos de antemão: nada é criado (nem compilado) no meio da música.
    this.pool = Array.from({ length: 14 }, () => this.#block()); this.spare = Array.from({ length: 20 }, () => { const m = new THREE.Mesh(box, this.blockMat(BLUE, true)); m.visible = false; this.stage.add(m); return { m, t: 0, v: new THREE.Vector3(), w: new THREE.Vector3() }; });
    this.sys.capPixels(1.6);
    this.blocks = []; this.halves = []; this.blades = { left: this.#blade(RED), right: this.#blade(BLUE) };
  }
  #block() { const m = new THREE.Mesh(this.boxGeo, this.blockMat(BLUE)); m.visible = false; this.stage.add(m); return { m }; }
  #blade(color) {
    const g = new THREE.Group(), L = 1.02, glow = (r, o) => new THREE.Mesh(new THREE.CapsuleGeometry(r, L, 6, 14).translate(0, L / 2 + .1, 0), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: o, blending: THREE.AdditiveBlending, depthWrite: false }));
    g.add(new THREE.Mesh(new THREE.CapsuleGeometry(.0085, L, 6, 12).translate(0, L / 2 + .1, 0), new THREE.MeshBasicMaterial({ color: 0xffffff })), glow(.017, .8), glow(.034, .26), glow(.06, .10));
    const metal = new THREE.MeshStandardMaterial({ color: 0x9aa6bb, metalness: .9, roughness: .28 }); g.add(new THREE.Mesh(merge([new THREE.CylinderGeometry(.019, .021, .19, 16), new THREE.TorusGeometry(.021, .004, 8, 18).rotateX(Math.PI / 2).translate(0, .09, 0), new THREE.TorusGeometry(.021, .004, 8, 18).rotateX(Math.PI / 2).translate(0, -.03, 0)]), metal));
    g.visible = false; this.sys.camera.add(g);
    // Rastro: fita entre as últimas posições da lâmina.
    const K = 26, geo = new THREE.BufferGeometry(), pos = new Float32Array(K * 6), al = new Float32Array(K * 2), idx = []; for (let i = 0; i < K; i++) { al[i * 2] = al[i * 2 + 1] = 1 - i / (K - 1); if (i < K - 1) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2); }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage)); geo.setAttribute('aA', new THREE.BufferAttribute(al, 1)); geo.setIndex(idx);
    const trail = new THREE.Mesh(geo, new THREE.ShaderMaterial({ uniforms: { uC: { value: color.clone() } }, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, vertexShader: 'attribute float aA; varying float vA; void main(){ vA = aA; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }', fragmentShader: 'varying float vA; uniform vec3 uC; void main(){ gl_FragColor = vec4(uC, vA * vA * .42); }' })); trail.frustumCulled = false; trail.visible = false; this.sys.camera.add(trail);
    return { g, trail, K, pos, color, on: false, vx: 0, vy: 0, od: new THREE.Vector3(0, 1, 0), op: new THREE.Vector3(), a: new THREE.Vector3(), b: new THREE.Vector3(), pa: new THREE.Vector3(), pb: new THREE.Vector3(), dir: new THREE.Vector3(0, 1, 0), swing: 0, cool: 0 };
  }
  onExit() { this.sys.capPixels(0); this.sys.hands.engine.setHands(2); this.sys.renderer.setClearColor(0, 0); for (const b of Object.values(this.blades)) { b.g.removeFromParent(); b.trail.removeFromParent(); for (const o of [b.g, b.trail]) o.traverse(x => { x.geometry?.dispose(); x.material?.dispose(); }); } }
  clear() { if (!this.blocks) return; for (const b of this.blocks) this.#free(b); for (const o of this.halves) { o.m.visible = false; this.spare.push(o); } this.blocks = []; this.halves = []; this.touch = null; for (const b of Object.values(this.blades)) b.g.visible = b.trail.visible = false; }

  /* ---- música ---- */
  #chart() {
    // Os blocos nascem do desenho da própria música: bumbo, caixa e melodia.
    const S = SONGS[this.song], L = LEVELS[this.level], out = []; let seed = S.bpm * 31 + 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647; let hand = 0, lastL = 1, lastR = 2;
    for (let bar = 2; bar < S.bars - 1; bar++) {
      const calm = bar % 8 === 7 || bar < 4, every = calm ? Math.max(4, L.every) : L.every;
      for (let s = 0; s < 16; s += every) {
        if (every < 4 && s % 4 && S.arp[s] !== 'x') continue; if (rnd() < .10) continue;
        const both = this.two && !calm && s % 8 === 0 && rnd() < .28, sides = both ? [0, 1] : [hand]; hand ^= 1;
        for (const side of sides) {
          const col = side ? clamp(lastR + Math.round(rnd() * 2 - 1), 1, 3) : clamp(lastL + Math.round(rnd() * 2 - 1), 0, 2), row = rnd() < .58 ? 1 : rnd() < .5 ? 0 : 2; if (side) lastR = col; else lastL = col;
          out.push({ step: bar * 16 + s, col: both ? (side ? 2 : 1) : col, row: both ? 1 : row, red: this.two && !side, dot: rnd() < (this.level === 'easy' ? .55 : .25), rot: [0, Math.PI, Math.PI / 2, -Math.PI / 2][Math.floor(rnd() * (row === 2 ? 4 : 3.4))] || 0 });
        }
      }
    }
    return out;
  }
  #play(step, at) {
    const S = SONGS[this.song], snd = this.sys.sound, bar = Math.floor(step / 16), s = step % 16, root = S.roots[bar % 4], full = bar >= 4 && bar % 8 !== 7, o = { at, bus: 'music' }, bt = 60 / S.bpm; if (bar >= S.bars) return;
    if (S.kick[s] === 'x' && (bar > 0 || s % 8 === 0)) { snd.tone({ f: 155, to: 44, d: .19, g: .85, ...o }); snd.noise({ d: .012, g: .22, ff: 3400, ...o }); }
    if (S.snare[s] === 'x' && bar >= 2) { snd.noise({ d: .15, g: .40, ff: 1900, q: .6, rev: .18, ...o }); snd.tone({ f: 210, to: 150, d: .08, g: .22, ...o }); }
    if (S.hat[s] === 'x' && bar >= 1) snd.noise({ d: s % 4 === 2 ? .07 : .028, g: .11, ff: 8800, q: .8, type: 'highpass', ...o });
    if (S.bass[s] === 'x' && bar >= 2) snd.tone({ f: N(root - 12 + (s % 8 === 6 ? 12 : 0)), d: bt * .30, g: .34, type: S.wave, lp: 620, lpTo: 160, ...o });
    if (S.arp[s] === 'x' && full) { const n = root + 24 + S.minor[(step * 5 + (s >> 2)) % 4]; snd.tone({ f: N(n), d: .17, g: .105, type: S.wave, lp: S.cut, lpTo: 500, rev: .4, pan: s % 4 < 2 ? -.35 : .35, ...o }); }
    if (s === 0) for (const n of S.minor.slice(0, 3)) snd.tone({ f: N(root + 12 + n), d: bt * 4, a: .12, g: .052, type: 'sawtooth', lp: full ? 1500 : 700, rev: .5, ...o });
    if (s % 4 === 0 && bar >= 8 && bar % 8 < 4) { const m = [12, 10, 7, 10, 15, 14, 12, 7][(bar % 2) * 4 + s / 4]; snd.tone({ f: N(root + 24 + m), d: bt * .85, a: .01, g: .10, type: 'triangle', rev: .55, ...o }); }
    if (bar % 8 === 7 && s === 0) snd.noise({ d: bt * 4, a: bt * 3.6, g: .16, ff: 500, ft: 7000, q: 1, ...o });
  }

  /* ---- partida ---- */
  play() {
    const { view, sound } = this.sys; sound.resume(); this.sys.hands.engine.setHands(this.two ? 2 : 1); this.painted = {}; this.hp = 60; this.cuts = this.good = this.total = this.maxCombo = 0; this.fever = 0;
    this.stage.position.copy(this.home); this.stage.rotation.y = this.front; this.dark.position.copy(this.home);
    const w = view.W / 2 / view.f * HIT, hh = view.H / 2 / view.f * HIT; this.size = clamp(Math.min(w, hh) * .40, .19, .30); this.cols = [-1, -.34, .34, 1].map(x => x * Math.min(.62, Math.max(.2, w - this.size * .75))); this.rows = [-.44, 0, .42].map(y => y * hh);
    this.sdt = 60 / SONGS[this.song].bpm / 4; this.chart = this.#chart(); this.total = this.chart.length; this.next = 0; this.step = 0; this.t = -1.6; this.wall = null;
    this.banner(SONGS[this.song].name, 'Corte na batida'); this.#paint();
  }
  onPause() { this.wall = null; }
  /** Relógio: o do áudio quando ele existe; senão, o dos quadros. */
  #clock(dt) {
    const c = this.sys.sound.ctx; if (!c || c.state !== 'running') { this.t += dt; this.wall = null; return; }
    if (this.wall == null) this.wall = c.currentTime - this.t; const t = c.currentTime - this.wall; this.t += dt; this.t += (t - this.t) * (Math.abs(t - this.t) > .1 ? 1 : .05);
    while (this.step * this.sdt < t + .22) { const at = this.step * this.sdt - t; if (at > -.05) this.#play(this.step, Math.max(0, at)); this.step++; }
  }
  #spawn(n) {
    const b = this.pool.pop() || this.#block(), U = b.m.material.uniforms; Object.assign(b, n, { time: n.step * this.sdt, color: n.red ? RED : BLUE, done: false }); U.uC.value.copy(b.color); U.uDot.value = n.dot ? 1 : 0; U.uA.value = 0;
    b.m.scale.setScalar(this.size); b.m.rotation.set(0, 0, n.dot ? 0 : n.rot); b.spin = rand(-1, 1) * 1.6; b.m.visible = true; this.blocks.push(b);
  }
  #free(b) { b.m.visible = false; this.pool.push(b); }

  /* ---- sabres ---- */
  down(p) { if (this.state === 'playing') { this.touch = p; for (const b of Object.values(this.blades)) b.fresh = true; } return true; }
  up(p) { if (this.touch === p) this.touch = null; }
  #sabers(dt) {
    const { hands, view } = this.sys, playing = this.state === 'playing', f = view.f, T = this._t ??= new THREE.Vector3(), D = this._d ??= new THREE.Vector3();
    for (const side of ['left', 'right']) {
      const B = this.blades[side], hand = hands[side], touch = side === 'right' && this.touch, on = playing && (touch || (hand.visible && !this.touch));
      B.g.visible = B.trail.visible = !!on; B.cool -= dt; if (!on) { B.on = false; continue; }
      if (touch) { T.set(clamp((touch.x - view.W / 2) / f * .55, -.3, .3) * .4 + .03, -view.H / 2 / f * .5, -.5); D.set((touch.x - view.W / 2) / f * 1.25 - T.x, -(touch.y - view.H / 2) / f * 1.25 - T.y, -1.25 - T.z).normalize(); }
      else {
        const c = hand.cam, z = -c[29] || .5, k = .50 / z; T.set(c[27] * k, c[28] * k, -.50);                                         // palma, trazida para uma distância fixa
        // Punho até o meio das juntas, em palmas: mão apontada para a frente deita o sabre para a frente, sem saltos de direção.
        D.set((c[15] + c[27] + c[39] + c[51]) / 4 - c[0], (c[16] + c[28] + c[40] + c[52]) / 4 - c[1], 0).multiplyScalar(1 / .088); const l = D.length(); if (l > 1.15) D.multiplyScalar(1.15 / l); D.z = -.95; D.normalize();
      }
      const first = !B.on || B.fresh; B.fresh = false; B.on = true; B.op.copy(B.g.position); B.od.copy(B.dir);
      // Mão quase parada: alisa mais. Golpe: acompanha na hora. É o que deixa o sabre liso sem parecer pesado.
      if (first) { B.g.position.copy(T); B.dir.copy(D); B.op.copy(T); B.od.copy(D); B.vx = B.vy = 0; } else { B.g.position.lerp(T, 1 - Math.exp(-Math.min(90, 20 + B.g.position.distanceTo(T) * 900) * dt)); B.dir.lerp(D, 1 - Math.exp(-Math.min(80, 18 + B.dir.distanceTo(D) * 240) * dt)).normalize(); }
      B.g.quaternion.setFromUnitVectors(THREE.Object3D.DEFAULT_UP, B.dir); B.pa.copy(B.a); B.pb.copy(B.b); B.a.copy(B.g.position).addScaledVector(B.dir, .1); B.b.copy(B.g.position).addScaledVector(B.dir, 1.14); if (first) { B.pa.copy(B.a); B.pb.copy(B.b); }
      const p = B.pos; if (first) for (let i = 0; i < B.K; i++) p.set([B.a.x, B.a.y, B.a.z, B.b.x, B.b.y, B.b.z], i * 6); else {      // várias fatias por quadro, girando a lâmina: o rastro sai curvo e do mesmo tamanho com 60 ou 30 quadros
        const n = clamp(Math.round(dt * 130), 1, 6); p.copyWithin(n * 6, 0, (B.K - n) * 6);
        for (let i = 0; i < n; i++) { const k = 1 - i / n, o = i * 6; T.lerpVectors(B.op, B.g.position, k); D.lerpVectors(B.od, B.dir, k).normalize(); for (let x = 0; x < 3; x++) { const q = T.getComponent(x), r = D.getComponent(x); p[o + x] = q + r * .1; p[o + 3 + x] = q + r * 1.14; } }
      } B.trail.geometry.attributes.position.needsUpdate = true;
      const sx = p => p.x / -p.z * f, sy = p => p.y / -p.z * f; const kv = 1 - Math.exp(-40 * dt); B.vx += ((sx(B.b) - sx(B.pb)) / Math.max(dt, .008) - B.vx) * kv; B.vy += ((sy(B.b) - sy(B.pb)) / Math.max(dt, .008) - B.vy) * kv; B.swing = Math.max(B.swing * Math.exp(-7 * dt), Math.hypot(B.vx, B.vy) / view.H);
      if (B.swing > 2.2 && B.cool <= 0) { B.cool = .26; this.sys.sound.noise({ d: .16, g: .10, ff: 500, ft: 1700, q: 1.4, bus: 'fx' }); }
    }
  }
  #cut(b) {
    const s = this.sys.project(b.m.getWorldPosition(this._w ??= new THREE.Vector3())); if (!s.front) return null;
    const { view } = this.sys, r = b.m.scale.x / s.depth * view.f * .78 || 0, px = s.x - view.W / 2, py = view.H / 2 - s.y, A = this._a ??= new THREE.Vector3(), E = this._e ??= new THREE.Vector3();
    for (const side of ['right', 'left']) {
      const B = this.blades[side]; if (!B.on || B.swing < .45) continue;
      for (let k = 0; k <= 4; k++) {
        A.lerpVectors(B.pa, B.a, k / 4); E.lerpVectors(B.pb, B.b, k / 4); const ax = A.x / -A.z * view.f, ay = A.y / -A.z * view.f, ex = E.x / -E.z * view.f, ey = E.y / -E.z * view.f, dx = ex - ax, dy = ey - ay, t = clamp(((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1), 0, 1.12);
        if (Math.hypot(ax + dx * t - px, ay + dy * t - py) < r) return { B, side };
      }
    }
    return null;
  }
  #slice(b, { B, side }) {
    const wrong = this.two && !this.touch && b.red !== (side === 'left'), at = b.m.getWorldPosition(new THREE.Vector3()), snd = this.sys.sound, l = Math.hypot(B.vx, B.vy) || 1, vx = B.vx / l, vy = B.vy / l;
    b.done = true; this.#free(b); this.blocks = this.blocks.filter(x => x !== b);
    for (const s of [1, -1]) {      // o corte segue a direção do golpe
      const o = this.spare.pop() || this.halves.shift(), { m } = o, U = m.material.uniforms, a = -b.m.rotation.z, nx = -vy, ny = vx; U.uDot.value = b.dot ? 1 : 0; U.uCut.value.set(nx * Math.cos(a) - ny * Math.sin(a), nx * Math.sin(a) + ny * Math.cos(a), s);
      m.position.copy(b.m.position); m.rotation.copy(b.m.rotation); m.scale.copy(b.m.scale); m.visible = true; U.uC.value.copy(b.color); U.uA.value = 1; o.t = 0; o.v.set(nx * s * 1.3 + vx * .9, ny * s * 1.3 + vy * .9 + .5, rand(1, 2)); o.w.set(rand(-4, 4), rand(-4, 4), s * rand(2, 5)); this.halves.push(o);
    }
    this.fx.burst(at, b.color, 24, 2.4, 34, .5, new THREE.Vector3(vx, vy, 0).applyAxisAngle(THREE.Object3D.DEFAULT_UP, this.front).multiplyScalar(.8)); this.fx.burst(at, new THREE.Color(1, 1, 1), 7, 3.2, 20, .3); this.shake = Math.min(1, this.shake + .22); navigator.vibrate?.(12);
    if (wrong) { snd.play('miss'); this.combo = 0; this.float(at, 'Cor trocada', 'bad'); this.#life(-3); return; }
    // A ponta da seta mostra para onde o golpe deve ir.
    const ang = b.m.rotation.z, right = !b.dot && (Math.sin(ang) * vx - Math.cos(ang) * vy) > .55, off = Math.abs(this.t - b.time), pts = Math.round((60 + 40 * clamp(1 - off / .28, 0, 1)) * (right ? 2 : 1));
    this.cuts++; if (right || b.dot) this.good++; this.combo++; this.maxCombo = Math.max(this.maxCombo, this.combo); this.score += pts * this.mult; this.#life(3);
    snd.play('slash', { f: [523, 587, 659, 784, 880][this.combo % 5], pan: this.pan(at) }); this.float(at, right ? `Perfeito +${pts * this.mult}` : `+${pts * this.mult}`, right ? 'head' : '');
    if ([10, 25, 50, 100].includes(this.combo)) { this.banner(`${this.combo} seguidos`, `Pontos x${this.mult}`); snd.play('power'); }
  }
  get mult() { return this.combo >= 50 ? 8 : this.combo >= 25 ? 4 : this.combo >= 10 ? 2 : 1; }
  #life(d) { this.hp = clamp(this.hp + d, this.level === 'easy' ? 12 : 0, 100); if (this.hp <= 0) { this.banner('A música parou'); this.#end('A música parou'); } }
  #end(title) { const pct = this.total ? this.cuts / this.total : 0; for (const b of this.blocks) this.#free(b); this.blocks = []; this.over([[this.score.toLocaleString('pt-BR'), 'Pontos'], [pct > .97 ? 'S' : pct > .88 ? 'A' : pct > .72 ? 'B' : 'C', 'Nota'], [Math.round(pct * 100) + '%', 'Cortados'], [this.maxCombo, 'Sequência']], title); }
  #paint() {
    const e = this.el, put = (k, v) => { if (this.painted[k] !== v) { this.painted[k] = v; e[k].textContent = v; } }; if (this.painted.hp !== this.hp) { this.painted.hp = this.hp; e.bar.style.width = this.hp + '%'; e.barBox.classList.toggle('low', this.hp <= 25); }
    put('left', 'ENERGIA'); put('right', `${this.cuts}/${this.total}`); put('score', this.score.toLocaleString('pt-BR')); put('combo', this.combo > 1 ? `x${this.mult}  SEQUÊNCIA ${this.combo}` : ''); const S = SONGS[this.song], left = Math.max(0, S.bars * 16 * this.sdt - this.t); put('top', `${S.name}  •  ${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, '0')}`);
  }

  tick(dt) {
    const playing = this.state === 'playing', L = LEVELS[this.level]; this.#sabers(dt);
    // Escurecer a sala: na câmera real basta a cor de fundo do quadro, que não custa nada; no mundo virtual é preciso a cúpula.
    const mr = this.sys.state.mode === 'mr'; this.dim = (this.dim || 0) + ((mr ? .62 : .35) * (playing ? 1 : .6) - (this.dim || 0)) * (1 - Math.exp(-3 * dt)); this.dark.visible = !mr; this.dark.material.opacity = this.dim; this.sys.renderer.setClearColor(this.night, mr ? this.dim : 0);
    this.u.uTime.value = this.t || 0; if (this.sdt) { const beat = this.t / (this.sdt * 4); this.u.uBeat.value = playing ? Math.exp(-(beat - Math.floor(beat)) * 4.5) : 0; }
    this.fever += (clamp(this.combo / 40, 0, 1) - this.fever || 0) * (1 - Math.exp(-2 * dt)); this.u.uFever.value = this.fever || 0;
    this.rings.forEach((r, i) => { const k = this.u.uBeat.value; r.rotation.z = Math.PI / 4 + Math.sin((this.t || 0) * .35 + i * .4) * .5; r.scale.setScalar(1 + k * .05 + i * .02); r.material.color.copy(i % 2 ? BLUE : RED).lerp(this.gold, this.fever || 0); r.material.opacity = (playing ? .30 : .12) + k * .5 * (1 - i / 11); });
    if (playing) {
      this.#clock(dt);
      while (this.next < this.chart.length && this.chart[this.next].step * this.sdt - this.t < L.fly) this.#spawn(this.chart[this.next++]);
      for (const b of [...this.blocks]) {
        if (b.done) continue; const left = b.time - this.t, z = -HIT - left * (FAR - HIT) / L.fly, near = clamp(1 - left / L.fly, 0, 1), k = 1 - (1 - Math.min(1, near * 1.7)) ** 3;
        b.m.position.set(this.cols[b.col] * k, this.rows[b.row] * k + (1 - k) * -.3, z); b.m.rotation.y = (1 - k) * b.spin; b.m.material.uniforms.uA.value = clamp(near * 6, 0, 1);
        if (z > -HIT - 1.5 && z < -.42) { const hit = this.#cut(b); if (hit) { this.#slice(b, hit); if (this.state !== 'playing') return; continue; } }
        if (z > -.35) { b.done = true; this.#free(b); this.blocks = this.blocks.filter(x => x !== b); if (this.combo > 9) this.banner('Perdeu a sequência'); this.combo = 0; this.sys.sound.play('miss'); this.#life(-L.miss); if (this.state !== 'playing') return; }
      }
      if (this.next >= this.chart.length && !this.blocks.length && this.t > SONGS[this.song].bars * 16 * this.sdt) this.#end('Música completa');
      if ((this.pt = (this.pt || 0) - dt) <= 0) { this.pt = .1; this.#paint(); }
    }
    for (const o of this.halves) { o.t += dt; o.v.y -= 5 * dt; o.m.position.addScaledVector(o.v, dt); o.m.rotation.x += o.w.x * dt; o.m.rotation.y += o.w.y * dt; o.m.rotation.z += o.w.z * dt; o.m.material.uniforms.uA.value = clamp(1 - (o.t - .35) / .45, 0, 1); if (o.t > .8) { o.m.visible = false; this.spare.push(o); } }
    if (this.halves.length && this.halves[0].t > .8) this.halves = this.halves.filter(o => o.t <= .8);
  }
}
