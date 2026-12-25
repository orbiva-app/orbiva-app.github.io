/**
 * scan.js: Escaneamento de sala.
 *
 *   1 chão    a pessoa mostra um pedaço livre do chão e anda de lado: dá a escala real
 *   2 volta   cada foto vira profundidade no depth-worker.js e a sala vai aparecendo em malha
 *   3 pronto  chão, paredes, teto e móveis passam a esconder, segurar e sombrear os objetos 3D
 *
 * Modo avançado, para ambientes com muitos objetos: fotos maiores e mais próximas umas das outras, malha de
 * 3 cm em vez de 5, cor que mostra onde ainda falta ver de perto e um marcador que leva até o ponto fraco.
 */
import * as THREE from 'three';
import { h, icon, iconButton, segmented } from './window-manager.js';
import { art } from './app-icons.js';
import { GRID } from './space.js';
import { openSheet } from './cards.js';

const { clamp } = THREE.MathUtils, D2R = Math.PI / 180;
const memo = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* bloqueado */ } }, del(k) { try { localStorage.removeItem(k); } catch { /* bloqueado */ } } };
const metres = (v, d = 1) => v.toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });
const CLASSES = [['floor', 'Chão', 0x35e0a1], ['wall', 'Paredes', 0x4aa3ff], ['ceiling', 'Teto', 0xa98bff], ['object', 'Móveis', 0xffb648]];
/** Quando vale tirar outra foto: giro, passo (m) e o quanto a câmera pode estar se mexendo (rad/s). */
const PACE = { normal: { ang: 6.5, step: .11, still: .75 }, fine: { ang: 4.5, step: .07, still: .5 } };
const MODES = { normal: ['Normal', 'Rápido. Paredes, teto e móveis, com detalhe de 5 cm.'], fine: ['Avançado', 'Para lugares cheios de objetos: detalhe de 3 cm, fotos maiores e uma segunda passada no fim. Demora mais.'] };
const AUTO_S = 9;                                               // segundos sem nada novo até a sala fechar sozinha
const SECT = 24, BANDS = [[-38, .35], [-5, .5], [24, .15]];

export class RoomScan {
  constructor(sys) { this.sys = sys; this.stage = 'off'; this.mode = memo.get('hz.scan') === 'fine' ? 'fine' : 'normal'; }
  get fine() { return this.mode === 'fine'; }
  get active() { return this.stage !== 'off'; }

  /* ---- entrada ---- */
  open() {
    const { sys } = this;
    if (this.stage !== 'off' || sys.arena) return;
    if (!sys.state.camera) return sys.toast('Câmera necessária', 'O escaneamento usa a câmera traseira. Libere o acesso e recarregue.', 'camera');
    if (!sys.gyro.active) return sys.toast('Sensor necessário', 'O escaneamento usa o sensor de movimento do celular, que não está ativo.', 'gyro');
    sys.setTheater(null); this.#intro();
  }
  #sheet(card) { this.sheet?.close(); this.sheet = card ? openSheet(card) : null; }
  async #intro() {
    const { sys } = this, { space } = sys; await space.ready;
    const old = space.room || space.stored?.room, tip = (n, t, b) => h('div', {}, h('i', { text: n }), h('b', { text: t }), b);
    const out = h('output', { text: metres(sys.settings.eyeHeight, 2) + ' m' }), step = d => { sys.set('eyeHeight', Math.round(clamp(sys.settings.eyeHeight + d, .8, 2.1) * 100) / 100); out.textContent = metres(sys.settings.eyeHeight, 2) + ' m'; };
    const about = h('small', { text: MODES[this.mode][1] }), pick = segmented(Object.entries(MODES).map(([k, v]) => [k, v[0]]), this.mode, v => { this.mode = v; memo.set('hz.scan', v); about.textContent = MODES[v][1]; });
    this.#sheet(h('div', { class: 'sheet-card scan-card', role: 'dialog', 'aria-label': 'Escaneamento de sala' },
      h('header', {}, h('span', { class: 'app-ic g-green', html: art('scan') }), h('h2', { text: 'Escaneamento de sala' }), iconButton('close', 'Fechar', () => this.#sheet(null))),
      old ? h('p', { class: 'scan-old', html: icon('check') }, h('span', { text: `Sala salva: ${this.#describe(old)}` })) : null,
      h('div', { class: 'scan-tips' }, tip('1', 'Chão', 'Mostre um pedaço livre do chão e dê um passo para o lado.'), tip('2', 'Volta', 'Gire devagar e mostre paredes, cantos e móveis.'), tip('3', 'Passeio', 'Ande por todo o espaço que você vai usar.')),
      h('div', { class: 'scan-mode' }, pick, about),
      h('div', { class: 'scan-height' }, h('div', {}, h('b', { text: 'Altura do celular até o chão' }), h('small', { text: 'É ela que deixa tudo em tamanho real. Meça como você vai segurar.' })), h('div', { class: 'stepper' }, iconButton('minus', 'Diminuir', () => step(-.05)), out, iconButton('plus', 'Aumentar', () => step(.05)))),
      h('button', { class: 'btn primary big', text: old ? 'Escanear de novo' : 'Começar', on: { click: () => this.start() } }),
      old ? h('div', { class: 'sheet-row' }, h('button', { class: 'btn', html: icon('eye'), on: { click: () => this.preview() } }, 'Ver a sala'), h('button', { class: 'btn danger', html: icon('trash'), on: { click: () => { space.erase(); this.#sheet(null); sys.toast('Sala apagada', 'Os objetos deixam de respeitar as paredes.', 'trash'); } } }, 'Apagar')) : null,
      h('p', { class: 'scan-note', text: memo.get('hz.depth') ? 'As imagens são processadas só neste celular.' : 'Na primeira vez, baixa cerca de 30 MB. As imagens são processadas só neste celular.' })));
  }
  #describe(r) {
    const s = this.#size(r), n = r.walls.length;
    return [s ? `${metres(s[0])} × ${metres(s[1])} m` : `${metres(r.floorArea)} m² de chão`, n ? `${n} ${n > 1 ? 'paredes' : 'parede'}` : null].filter(Boolean).join(', ');
  }
  /** Largura e comprimento entre paredes opostas. */
  #size(r) {
    const span = [0, 0], c = Math.cos(r.yaw), s = Math.sin(r.yaw);
    for (const a of r.walls) for (const b of r.walls) if (a.nx * b.nx + a.nz * b.nz < -.98) { const k = Math.abs(a.nx * s + a.nz * c) > .7 ? 0 : 1; span[k] = Math.max(span[k], Math.abs(a.e + b.e)); }
    return span[0] > 1 && span[1] > 1 ? span.sort((p, q) => q - p) : null;
  }

  /* ---- começo e fim ---- */
  start() {
    const { sys } = this, { space } = sys;
    this.#sheet(null);
    if (this.stage === 'off') {
      this.back = sys.state.mode; sys.keyboard.close(); sys.dock.hide(); sys.setMode('mr');
      this.prevWorld = sys.worldApp; sys.worldApp = null; sys.state.game = true;
      sys.cards.only(true); document.getElementById('hud').classList.add('gaming');
      sys.hands.setRest(160); this.#build(); this.#hud();          // as mãos quase param, para a IA de profundidade correr; só a palma aberta interessa agora
      this.tick = (dt, now) => this.#update(dt, now); sys.updaters.add(this.tick);
      this.#depth();
    }
    Object.assign(this, { stage: 'floor', t: 0, cover: new Float32Array(SECT * BANDS.length), pct: 0, steps: 0, missed: 0, waiting: false, calmT: 0, seen: 0, viewR: null, yaw0: null, dir: 0, viewP: new THREE.Vector3(1e3, 0, 0), path: 0, lastP: null, box: null, found: {}, latest: null, born: new Map(), hintT: 0, moved: 0, slowT: 0, firm: 0, spot: null, polish: null, closing: false, lensK: 0, lensDone: false });
    this.mesh.visible = false; this.points.visible = true; this.mesh.material.uniforms.uFade.value = 1; this.#chips(null); this.done.hidden = true; this.skip.hidden = true; this.guide.hidden = false;
    space.acquire('scan', { fresh: true }); space.cloudOn = true; space.oncloud = c => this.#cloud(c);
    space.worker?.postMessage({ type: 'floor', on: true });
    this.worker?.postMessage({ type: 'begin', center: [sys.camera.position.x, sys.camera.position.z] });
    space.onlost = () => {}; sys.sound.play('open');
  }
  #end() {
    const { sys } = this, { space } = sys;
    this.stage = 'off'; space.cloudOn = false; space.oncloud = space.onlost = null; space.want = null;
    sys.updaters.delete(this.tick); this.hud.hidden = true; this.hud.replaceChildren(); this.root.removeFromParent(); this.root.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); });
    this.worker?.terminate(); this.worker = null; this.ready = false;
    this.#sheet(null); sys.hands.setRest(false); sys.state.game = false; sys.worldApp = this.prevWorld || null;
    sys.cards.only(false); document.getElementById('hud').classList.remove('gaming');
    space.release('scan'); sys.recenter(true); if (this.back === 'vr') sys.setMode('vr'); sys.dock.summon();
  }
  cancel() { this.sys.sound.play('close'); this.#end(); }
  /** Palma aberta durante o escaneamento: as escolhas aparecem no espaço, e a mão volta a ser rápida enquanto a folha está ali. */
  menu() {
    const { sys } = this; if ((this.stage !== 'floor' && this.stage !== 'sweep') || this.sheet) return;
    const go = fn => () => { this.#sheet(null); sys.hands.setRest(160); fn?.(); }, b = (text, cls, fn) => h('button', { class: 'btn ' + cls, text, on: { click: go(fn) } }); sys.hands.setRest(false); sys.sound.play('open');
    this.#sheet(h('div', { class: 'sheet-card scan-card', role: 'dialog', 'aria-label': 'Escaneamento' }, h('header', {}, h('span', { class: 'app-ic g-green', html: art('scan') }), h('h2', { text: 'Escaneando a sala' })),
      h('p', { text: 'O que já apareceu continua guardado. Quando nada novo surgir, a sala fecha sozinha.' }), b('Continuar', 'primary big'),
      h('div', { class: 'sheet-row' }, this.stage === 'floor' ? b('Pular o chão', '', () => this.#sweep()) : this.done.hidden ? null : b('Concluir agora', '', () => this.finish()), b('Sair sem salvar', 'danger', () => this.cancel()))));
  }

  /* ---- IA de profundidade ---- */
  #depth() {
    // Se a GPU derrubou a página da última vez, a marca continua aqui: usa a CPU.
    const gpu = memo.get('hz.depth.try') !== '1'; if (gpu) memo.set('hz.depth.try', '1');
    this.load = { k: 0, text: 'Baixando a IA de profundidade' }; this.ready = false;
    const w = this.worker = new Worker(new URL('./depth-worker.js', import.meta.url), { type: 'module' });
    w.onerror = e => this.#broken(e.message);
    w.onmessage = ({ data: m }) => {
      if (w !== this.worker) return;
      if (m.type === 'progress') this.load.k = m.k;
      else if (m.type === 'preparing') this.load = { k: 1, text: 'Preparando a IA de profundidade' };
      else if (m.type === 'polish') { this.polish = m.k; const s = Math.ceil(m.left / 1000); this.#say('Refinando a sala', m.k > .08 && s > 2 ? `Reencaixando cada foto. Faltam uns ${s} segundos` : 'Reencaixando cada foto na sala'); }
      else if (m.type === 'ready') { this.size = m.size; memo.del('hz.depth.try'); this.ready = true; this.ep = m.ep; memo.set('hz.depth', m.ep === 'webgpu' ? 'GPU' : 'CPU'); }
      else if (m.type === 'failed') this.#broken(m.message);
      else if (m.type === 'step') this.#step(m);
      else if (m.type === 'closing') { this.closing = m.on; if (m.fixes) { this.sys.space.warp(m.fixes); this.sys.sound.play('snap'); } }
      else if (m.type === 'mesh') this.#mesh(m);
      else if (m.type === 'room') { if (m.fixes && m.room) this.sys.space.warp(m.fixes); this.#room(m.room); }
    };
    w.postMessage({ type: 'init', gpu, fine: this.fine });
  }
  #broken(msg) {
    console.warn('[escaneamento]', msg); memo.del('hz.depth.try'); this.sys.toast('Escaneamento indisponível', navigator.onLine ? 'Não foi possível preparar a IA de profundidade neste aparelho.' : 'Conecte à internet para baixar a IA na primeira vez.', 'warn', { ms: 8000 }); this.cancel();
  }
  #shoot(now) {
    const { space, camera } = this.sys; if (!this.ready || this.waiting || this.closing || !space.tracking) return;
    // Só vale a pena uma foto nova se a vista mudou.
    const ang = this.viewR ? this.viewR.angleTo(camera.quaternion) : 9, dist = this.viewP.distanceTo(camera.position), pace = PACE[this.mode];
    if (ang < pace.ang * D2R && dist < pace.step && now - this.shotT < 2600) return;
    this.waiting = true; this.shotT = now;
    space.snapshot(this.size, pace.still, s => {
      if (!s || !this.worker || this.stage === 'off') { this.waiting = false; s?.bitmap.close?.(); return; }
      (this.viewR ??= new THREE.Quaternion()).copy(camera.quaternion); this.viewP.copy(camera.position); this.shotDims = [s.w, s.h, s.f];
      this.worker.postMessage({ type: 'depth', ...s }, [s.bitmap, s.anchors.buffer]);
    });
  }
  #step(m) {
    this.waiting = false; if (m.fix) this.sys.space.measure(m.fix); if (m.ms) this.depthMs = m.ms; if (m.error) console.warn('[profundidade]', m.error);
    if (this.stage !== 'sweep') return;
    if (!m.ok) { this.missed++; return; }
    this.missed = 0; this.steps++; const [w, hh, f] = this.shotDims, R = m.R; let sum = 0, all = 0;
    BANDS.forEach(([deg, weight], b) => { for (let s = 0; s < SECT; s++) {
      const y = s / SECT * Math.PI * 2, p = deg * D2R, d = [-Math.sin(y) * Math.cos(p), Math.sin(p), -Math.cos(y) * Math.cos(p)], i = b * SECT + s;
      const x = R[0] * d[0] + R[3] * d[1] + R[6] * d[2], v = R[1] * d[0] + R[4] * d[1] + R[7] * d[2], z = -(R[2] * d[0] + R[5] * d[1] + R[8] * d[2]);
      if (z > .2 && Math.abs(x / z) < w / 2 / f * .96 && Math.abs(v / z) < hh / 2 / f * 1.25) this.cover[i] = Math.min(1, this.cover[i] + .55);
      sum += this.cover[i] * weight; all += weight;
    } });
    this.cov = sum / all; this.#progress(); this.sys.sound.play('hover');
  }

  /** No modo avançado, ver tudo não basta: metade do progresso é ter visto bem, de perto e de mais de um lado. */
  #progress() { const c = this.cov || 0; this.pct = this.fine ? c * .5 + Math.min(1, this.firm / .62) * .41 : c; }

  /* ---- malha viva ---- */
  #build() {
    const { sys } = this; this.root = new THREE.Group(); sys.scene.add(this.root);
    const cols = CLASSES.map(c => new THREE.Color(c[2]));
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.ShaderMaterial({
      transparent: true, depthWrite: true, side: THREE.FrontSide,
      uniforms: { uTime: { value: 0 }, uPulse: { value: 0 }, uFade: { value: 1 }, uSweep: { value: -1 }, uQ: { value: 0 }, uEye: { value: new THREE.Vector3() }, uYaw: { value: new THREE.Vector2(1, 0) }, uC: { value: cols } },
      vertexShader: /* glsl */`attribute float aC, aT, aQ; uniform float uTime, uQ; uniform vec3 uC[4]; varying vec3 vW, vN, vCol; varying float vAge;
        void main(){ vAge = uTime - aT; vN = normal; vCol = uC[int(aC + .5)]; if (uQ > .5) vCol = mix(vec3(1., .34, .12), mix(vCol, vec3(.2, .95, .55), .45), smoothstep(.12, .62, aQ)); vec3 p = position + normal * .09 * exp(-max(vAge, 0.) * 5.); vW = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.); }`,
      fragmentShader: GRID + /* glsl */`uniform float uPulse, uFade, uSweep; uniform vec3 uEye; varying vec3 vCol; varying float vAge;
        void main(){
          float d = distance(vW, uEye), g = grid(vW, vN, .2), fresh = exp(-max(vAge, 0.) * 1.5), born = smoothstep(0., .45, vAge);
          float ring = smoothstep(.5, 0., uPulse - d) * step(d, uPulse) * .8, sweep = uSweep < 0. ? 0. : smoothstep(.7, 0., abs(d - uSweep));
          float shade = .55 + .45 * abs(dot(normalize(uEye - vW), vN));
          vec3 c = vCol * (.45 * shade + g * .85) + vec3(.75, .97, 1.) * (fresh * (.35 + g) + sweep * .9) + vCol * ring;
          float a = .20 + g * .55 + fresh * .5 + ring * .35 + sweep * .6; if (uSweep > 0. && d < uSweep) a *= .35 + .65 * g;
          gl_FragColor = vec4(c, clamp(a, 0., .92) * born * uFade);
        }`,
    }));
    this.mesh.frustumCulled = false; this.mesh.visible = false;
    this.points = new THREE.Points(new THREE.BufferGeometry(), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, uniforms: { uPx: { value: 1 }, uA: { value: 1 } },
      vertexShader: 'attribute float aF; uniform float uPx; varying float vF; void main(){ vF = aF; vec4 m = modelViewMatrix * vec4(position, 1.); gl_PointSize = clamp(uPx * mix(9., 17., aF) / -m.z, 3., 26.); gl_Position = projectionMatrix * m; }',
      fragmentShader: 'uniform float uA; varying float vF; void main(){ float d = length(gl_PointCoord - .5) * 2.; float a = pow(max(0., 1. - d), 2.) + smoothstep(.34, .2, d); gl_FragColor = vec4(mix(vec3(.45, .7, 1.), vec3(.35, 1., .75), vF), a * uA * mix(.45, 1., vF)); }' }));
    this.points.frustumCulled = false; this.points.renderOrder = 4; this.root.add(this.mesh, this.points);
    // Modo avançado: alvo que pulsa onde a malha ainda está fraca.
    this.mark = new THREE.Group(); for (const [r, w] of [[.13, .012], [.055, .02]]) this.mark.add(new THREE.Mesh(new THREE.RingGeometry(r - w, r, 40), new THREE.MeshBasicMaterial({ color: 0xffd08a, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide }))); this.mark.renderOrder = 7; this.mark.visible = false; this.root.add(this.mark);
  }
  #cloud(c) {
    const n = c.length / 4, p = new Float32Array(n * 3), f = new Float32Array(n); for (let i = 0; i < n; i++) { p.set(c.subarray(i * 4, i * 4 + 3), i * 3); f[i] = c[i * 4 + 3]; }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p, 3)); g.setAttribute('aF', new THREE.BufferAttribute(f, 1)); this.points.geometry.dispose(); this.points.geometry = g;
  }
  #mesh(m, instant) {
    const n = m.pos.length / 3, t = new Float32Array(n), c = new Float32Array(n), q = m.sure || new Float32Array(n).fill(1), now = this.t; let last = -1, lt = 0;
    for (let i = 0; i < n; i++) { const a = m.age[i]; if (a !== last) { last = a; lt = instant ? -9 : this.born.get(a) ?? (this.born.set(a, now), now); } t[i] = lt; c[i] = m.cls[i]; }
    const g = new THREE.BufferGeometry(), at = (k, a, s) => g.setAttribute(k, new THREE.BufferAttribute(a, s)); at('position', m.pos, 3); at('normal', m.nor, 3); at('aT', t, 1); at('aC', c, 1); at('aQ', q, 1); g.setIndex(new THREE.BufferAttribute(m.idx, 1));
    this.mesh.geometry.dispose(); this.mesh.geometry = g; this.mesh.visible = true; this.mesh.material.uniforms.uYaw.value.set(Math.cos(m.yaw), Math.sin(m.yaw)); this.latest = m; this.mesh.material.uniforms.uQ.value = this.fine && !instant ? 1 : 0; if (instant) return; this.firm = m.firm || 0; this.spot = m.spot ? (this._spot ??= new THREE.Vector3()).fromArray(m.spot) : null; this.#progress(); this.#chips(m);
  }

  /* ---- painel ---- */
  #hud() {
    this.hud = document.getElementById('scan-hud');
    this.title = h('b'); this.sub = h('span'); this.arrow = h('i', { class: 'sc-arrow', html: icon('forward') });
    this.chip = {}; const chips = h('div', { class: 'sc-chips' }, CLASSES.map(([k, label, col]) => this.chip[k] = h('div', { class: 'sc-chip', style: { '--c': '#' + col.toString(16).padStart(6, '0') } }, h('i', { html: icon('check') }), h('span', { text: label }), h('em'))));
    this.ring = h('canvas', { width: 220, height: 220, 'aria-hidden': 'true' }); this.num = h('b', { text: '0%' });
    this.done = h('button', { class: 'btn primary', text: 'Concluir', on: { click: () => this.finish() } });
    this.skip = h('button', { class: 'btn', text: 'Pular', on: { click: () => this.#sweep() } });
    this.bar = h('progress', { max: 1, value: 0 }); this.loadT = h('small'); this.loadBox = h('div', { class: 'sc-load' }, this.loadT, this.bar);
    this.guide = h('div', { class: 'sc-guide', html: '<svg viewBox="0 0 240 150" aria-hidden="true"><g class="fl"><path d="M20 128h200M44 104h152M64 84h112"/><path d="M20 128l44-44M70 128l22-44M120 128V84M170 128l-22-44M220 128l-44-44"/></g><g class="ph"><path class="be" d="M120 50L76 118h88z"/><rect x="84" y="22" width="72" height="36" rx="8"/><circle cx="96" cy="34" r="4"/></g></svg>' });
    this.hud.replaceChildren(h('div', { class: 'sc-top' }, h('div', { class: 'sc-msg', role: 'status' }, this.arrow, h('div', {}, this.title, this.sub))), chips, iconButton('close', 'Cancelar escaneamento', () => this.cancel()), this.guide,
      h('div', { class: 'sc-bottom' }, this.loadBox, h('div', { class: 'sc-ring' }, this.ring, this.num), this.done, this.skip));
    this.hud.hidden = false;
  }
  #say(title, sub = '', arrow = '') { if (this._said === title + sub + arrow) return; this._said = title + sub + arrow; sub = this.sys.words(sub); this.title.textContent = title; this.sub.textContent = sub; this.arrow.className = 'sc-arrow ' + arrow; this.arrow.hidden = !arrow; }
  #chips(m) {
    if (!m) { for (const k in this.chip) { this.chip[k].classList.remove('on'); this.chip[k].lastChild.textContent = ''; } return; }
    const n = m.walls.length, big = m.cls.reduce((s, c) => s + (c === 3), 0) * (m.voxel || .08) ** 2;
    const vals = { floor: m.floorArea > .8 && `${metres(m.floorArea)} m²`, wall: n && String(n), ceiling: m.ceilingY && `${metres(m.ceilingY, 2)} m`, object: big > .7 && (m.furniture ? String(m.furniture) : 'sim') };
    for (const [k, v] of Object.entries(vals)) if (v) { const e = this.chip[k]; e.lastChild.textContent = v === 'sim' ? '' : v; if (!this.found[k]) { this.found[k] = true; e.classList.add('on'); this.sys.sound.play('pop'); } }
  }
  #paintRing() {
    const c = this.ring.getContext('2d'), S = 220, R = 92; c.clearRect(0, 0, S, S); c.save(); c.translate(S / 2, S / 2);
    const yaw = this.sys.gyro.yaw, step = Math.PI * 2 / SECT;
    for (let s = 0; s < SECT; s++) for (let b = 0; b < 2; b++) {
      const a = -(s * step) + yaw - Math.PI / 2, v = this.cover[(1 - b) * SECT + s], r = b ? R - 20 : R;      // anel de fora: paredes; de dentro: chão
      c.beginPath(); c.arc(0, 0, r, a - step * .4, a + step * .4); c.lineWidth = b ? 9 : 15; c.lineCap = 'round'; c.strokeStyle = v > .5 ? (b ? '#35e0a1' : '#4aa3ff') : v > 0 ? 'rgba(125,190,255,.5)' : 'rgba(255,255,255,.16)'; c.stroke();
    }
    c.beginPath(); c.moveTo(0, -S / 2 + 1); c.lineTo(9, -S / 2 + 13); c.lineTo(-9, -S / 2 + 13); c.fillStyle = '#fff'; c.fill(); c.restore();
    this.num.textContent = Math.round((this.polish ?? Math.min(1, this.pct / .82)) * 100) + '%';
  }

  /* ---- guia ---- */
  #sweep() { this.stage = 'sweep'; this.t0 = this.t; this.sys.space.worker?.postMessage({ type: 'floor', on: false }); this.guide.hidden = true; this.skip.hidden = true; this.sys.sound.play('recenter'); }
  #update(dt, now) {
    const { sys } = this, { space, camera, gyro } = sys, I = space.info; this.t += dt;
    const u = this.mesh.material.uniforms; u.uTime.value = this.t; u.uEye.value.copy(camera.position); u.uPulse.value = (this.t % 2.6) / 2.6 * 8; this.points.material.uniforms.uPx.value = sys.view.f * sys.renderer.getPixelRatio() / 420;
    const p = camera.position; if (space.tracking) { if (this.lastP) this.path += this.lastP.distanceTo(p); this.lastP = p.clone(); const b = this.box ??= new THREE.Box3().makeEmpty(); b.expandByPoint(p); this.moved = b.getSize(new THREE.Vector3()).setY(0).length(); }
    const loading = !this.ready && this.stage !== 'done'; this.loadBox.hidden = !loading; if (loading) { this.loadT.textContent = this.load.text + (this.load.k < 1 ? ` ${Math.round(this.load.k * 100)}%` : '…'); this.bar.value = this.load.k; }
    // Perdeu a posição logo no começo: quase nada foi mapeado, então recomeçar pelo chão é mais rápido que procurar.
    this.lostT = space.state === 'lost' ? (this.lostT || 0) + dt : 0;
    if (this.lostT > (this.stage === 'floor' ? 3 : 5) && this.stage !== 'done' && this.stage !== 'finish' && this.steps < 4) { this.lostT = 0; if (this.stage === 'sweep') sys.toast('Vamos recomeçar pelo chão', 'Perdi a posição antes de mapear a sala. Mova devagar.', 'scan'); this.start(); }
    if (this.stage === 'floor') this.#floorGuide(I);
    else if (this.stage === 'sweep') { this.#shoot(now); if ((this.hintT -= dt) <= 0) { this.hintT = .25; this.#sweepGuide(I); this.#lens(I); } }
    else if (this.stage === 'done') { u.uSweep.value += dt * 3.2; if (u.uSweep.value > 11 && u.uFade.value > .55) u.uFade.value -= dt * .5; }
    const M = this.mark, near = this.fine && this.stage === 'sweep' && this.spot && this.cov > .45; M.visible = !!near;
    if (near) { M.position.lerp(this.spot, this.marked ? 1 - Math.exp(-dt * 5) : 1); this.marked = true; M.quaternion.copy(camera.quaternion); M.scale.setScalar(1 + .16 * Math.sin(this.t * 5)); } else this.marked = false;
    const A = this.points.material.uniforms.uA; A.value += ((this.stage === 'floor' ? 1 : this.stage === 'sweep' && !this.steps ? .9 : .28) - A.value) * (1 - Math.exp(-dt * 3)); this.points.visible = this.stage !== 'done';
    if ((this.ringT = (this.ringT || 0) - dt) <= 0) { this.ringT = .1; this.#paintRing(); }
  }
  #floorGuide(I) {
    const down = this.sys.gyro.pitch < -.42, ok = this.sys.space.tracking; this.pct = 0;
    const k = Math.min(1, this.moved / .28) * .6 + Math.min(1, (I.floor || 0) / 16) * .4; this.num.parentElement.style.setProperty('--k', k);
    if (!down) this.#say('Aponte para o chão', 'Escolha um pedaço livre, sem móveis', 'down');
    else if (!ok) this.#say('Procurando detalhes no chão', this.t > 5 ? 'Chão liso? Ponha um tapete ou uma revista aberta ali' : 'Segure firme');
    else if (this.moved < .28) this.#say('Agora dê um passo para o lado', 'Devagar, com a câmera ainda no chão', 'side');
    else this.#say('Medindo a escala', 'Continue mostrando o chão');
    this.guide.classList.toggle('go', down && ok); this.skip.hidden = this.t < 14;
    if ((ok && down && this.moved > .28 && (I.floor || 0) >= 16 && this.t > 2) || (ok && this.t > 26)) this.#sweep();      // chão difícil: segue sozinho, sem ninguém tocar em Pular
  }
  /** Ninguém precisa tocar em Concluir: quando já se viu o bastante e nada novo aparece, a sala fecha sozinha. */
  #auto() {
    const got = (this.cov || 0) + (this.firm || 0) * .5, ok = !this.done.hidden && this.pct > (this.fine ? .8 : .78) && this.moved > .5 && this.sys.space.tracking && !this.closing;
    if (!ok || got > this.seen + .012) { this.seen = Math.max(this.seen, got); this.calmT = ok ? 0 : Math.max(0, this.calmT - .25); }
    else this.calmT += .25;                                       // chamado quatro vezes por segundo
    const left = Math.ceil(AUTO_S - this.calmT); if (this.calmT > 2 && left > 0) { this.#say('Sala mapeada', `Concluindo em ${left}. Mostre algo novo para continuar`); return true; }
    if (left <= 0) { this.finish(); return true; } return false;
  }
  #sweepGuide(I) {
    const { space, gyro } = this.sys; if (space.omega > 1.05) this.slowT = this.t + 1; this.done.hidden = !(this.steps >= 5 && this.pct > .3 && this.latest);
    if (space.state === 'lost' || space.state === 'search') return this.#say('Perdi a posição', 'Volte a câmera para um lugar que já apareceu');
    if (!this.ready) return this.#say('Olhe em volta devagar', 'A sala começa a aparecer assim que a IA estiver pronta');
    if (this.closing) return this.#say('Encaixando a volta', 'Segure firme um instante');
    if (this.t < this.slowT) return this.#say('Mais devagar', 'Movimentos rápidos borram a imagem');
    if (this.#auto()) return;
    if (this.missed > 3) return this.#say('Afaste-se um pouco', 'Mostre também o chão ou a quina entre a parede e o chão');
    if (I.tried > 20 && I.inliers < 16) return this.#say('Pouco detalhe aqui', 'Acenda a luz ou mostre um móvel junto');
    if (this.fine && this.spot && this.cov > .72 && this.pct < .82) {      // o que falta agora é ver de perto
      const s = this.sys.project(this.spot), { W, H } = this.sys.view, d = this.spot.distanceTo(this.sys.camera.position), out = !s.front || s.x < W * .08 || s.x > W * .92, v = s.y < H * .1 ? 'up' : s.y > H * .9 ? 'down' : '';
      if (out) { const yaw = Math.atan2(-(this.spot.x - this.sys.camera.position.x), -(this.spot.z - this.sys.camera.position.z)), a = Math.atan2(Math.sin(yaw - gyro.yaw), Math.cos(yaw - gyro.yaw)); return this.#say('Falta ver um canto melhor', 'Siga a seta até o alvo', a > 0 ? 'left' : 'right'); }
      return d > 1.25 ? this.#say('Chegue perto do alvo', 'Mostre os objetos de uns 80 cm', v) : this.#say('Mostre dos dois lados', 'Passe a câmera devagar em volta dos objetos', v || 'side');
    }
    if (this.pct > .8) return this.moved < .8 ? this.#say('Agora ande pela sala', 'Mostre atrás dos móveis e os cantos') : this.#say('Sala mapeada', 'Mostre o que faltar, ou segure firme para concluir');
    // Aponta para o trecho vazio mais próximo.
    const cur = gyro.yaw, near = (b, lim) => { let best = 9; for (let s = 0; s < SECT; s++) if (this.cover[b * SECT + s] < .5) { let d = s / SECT * Math.PI * 2 - cur; d = Math.atan2(Math.sin(d), Math.cos(d)); if (Math.abs(d) < Math.abs(best)) best = d; } return Math.abs(best) < lim ? best : null; };
    // Mantém o sentido em que a pessoa já vem girando, para a seta não ficar trocando de lado.
    if (this.yaw0 != null) { const w = Math.atan2(Math.sin(cur - this.yaw0), Math.cos(cur - this.yaw0)); if (Math.abs(w) > .03) this.dir = w > 0 ? 1 : -1; } this.yaw0 = cur;
    const along = b => { for (let k = 0; k < SECT; k++) { const s = ((Math.round(cur / (Math.PI * 2) * SECT) + k * (this.dir || 1)) % SECT + SECT) % SECT; if (this.cover[b * SECT + s] < .5) return (this.dir || 1) * k * Math.PI * 2 / SECT; } return null; };
    const mid = along(1), low = near(0, .35);
    if (low != null && mid != null && Math.abs(mid) > .3) return this.#say('Incline para baixo', 'Falta o chão deste lado', 'down');
    if (mid != null) return this.steps < 2 ? this.#say('Levante a câmera e gire devagar', 'Mostre a sala inteira', mid > 0 ? 'left' : 'right') : this.#say(mid > 0 ? 'Continue girando para a esquerda' : 'Continue girando para a direita', this.moved < .5 && this.pct > .35 ? 'Dê alguns passos também: melhora a precisão' : 'Devagar, passando por paredes e móveis', mid > 0 ? 'left' : 'right');
    const l2 = along(0); if (l2 != null) return this.#say('Agora o chão em volta', 'Incline para baixo e continue girando', Math.abs(l2) < .35 ? 'down' : l2 > 0 ? 'left' : 'right');
    this.#say('Mostre a parte de cima', 'Teto e topo das paredes', 'up');
  }
  /** A primeira sala também mede a lente deste iPhone, que muda de modelo para modelo. */
  #lens(I) {
    const L = I.lens; if (this.sys.wide || !L || L.edge && L.n < 20) return; const known = !!memo.get('hz.lens2'), was = this.lensK; this.lensK = L.k;
    if (L.n < (known ? 26 : 13) || !was || Math.abs(was - L.k) > .008 || this.lensDone) return; const e = L.k; this.lensDone = true; memo.set('hz.lens2', e.toFixed(3));
    if (Math.abs(e - 1) < (known ? .03 : .012)) return;
    const fov = 2 * Math.atan(Math.tan(this.sys.settings.cameraFov * D2R / 2) / e) / D2R; this.sys.set('cameraFov', Math.round(clamp(fov, 45, 95) * 10) / 10);
    this.sys.toast('Câmera calibrada', 'Medi a lente do seu celular: é isso que segura a sala no lugar quando você vira. Vamos recomeçar com a medida certa.', 'camera', { ms: 6000 }); this.start();
  }

  /* ---- resultado ---- */
  finish() {
    if (this.stage !== 'sweep') return; this.stage = 'finish'; this.done.hidden = true; this.polish = 0; this.#say('Montando a sala', 'Achando paredes e móveis'); this.sys.sound.play('scan');
    this.worker.postMessage({ type: 'finish' });
  }
  async #room(room) {
    const { sys } = this, { space } = sys;
    if (!room) { this.sys.toast('Faltou informação', 'Mostre um pouco mais da sala antes de concluir.', 'warn'); this.cancel(); return; }
    this.#mesh(room, true); this.#chips(room); this.stage = 'done'; this.polish = null; const u = this.mesh.material.uniforms; u.uSweep.value = 0; u.uFade.value = 1; this.#say('Sala pronta', this.#describe(room)); sys.sound.play('power');
    space.setRoom(room); this.pct = 1; const saved = space.store();
    await new Promise(r => setTimeout(r, 2600)); if (this.stage !== 'done') return;
    const stat = (v, l) => h('div', {}, h('b', { text: v }), l), size = this.#size(room), n = room.walls.length, f = room.furniture;
    this.#sheet(h('div', { class: 'sheet-card scan-card', role: 'dialog', 'aria-label': 'Sala pronta' }, h('header', {}, h('span', { class: 'app-ic g-green', html: art('check') }), h('h2', { text: 'Sala pronta' })),
      h('div', { class: 'arena-stats' }, stat(size ? `${metres(size[0])} × ${metres(size[1])}` : metres(room.floorArea) + ' m²', size ? 'metros' : 'de chão'), stat(n, n === 1 ? 'parede' : 'paredes'), stat(room.ceilingY ? metres(room.ceilingY, 2) + ' m' : '-', 'altura do teto'), stat(f, f === 1 ? 'móvel ou objeto' : 'móveis e objetos')),
      h('p', { class: 'scan-old', html: icon('check') }, h('span', { text: `${this.fine ? 'Modo avançado: ' : ''}${room.shots} fotos, detalhe de ${Math.round(room.voxel * 100)} cm` })),
      h('p', { text: 'Os objetos 3D agora se apoiam nos seus móveis e somem atrás das suas paredes.' }),
      h('button', { class: 'btn primary big', text: 'Testar no Sandbox 3D', on: { click: () => this.#leave('sandbox') } }),
      h('div', { class: 'sheet-row' }, h('button', { class: 'btn', text: 'Fechar', on: { click: () => this.#leave() } }))));
    if (!(await saved)) sys.toast('Sala não salva', 'Ela vale até você fechar esta página.', 'warn');
  }
  #leave(app) { this.#sheet(null); this.back = app ? 'mr' : this.back; this.#end(); if (app) this.sys.launch(app); }

  /** Mostra a malha salva por alguns segundos sobre a sala de verdade. */
  async preview() {
    const { sys } = this, { space } = sys; this.#sheet(null); if (this.showing) return; this.showing = true; sys.dock.hide(); sys.setMode('mr');
    space.acquire('preview'); if (space.state !== 'ok') sys.hint('Olhe em volta para eu reconhecer a sala.', 6000);
    const ok = await space.settled();
    if (ok && space.room) {
      this.#build(); this.t = 0; this.born = new Map(); this.#mesh(space.room, true); this.points.visible = false; const u = this.mesh.material.uniforms; u.uSweep.value = 0;
      const tick = dt => { this.t += dt; u.uTime.value = this.t; u.uEye.value.copy(sys.camera.position); u.uPulse.value = -1; u.uSweep.value += dt * 3; u.uFade.value = clamp((14 - this.t) * .8, 0, 1); if (this.t > 14.5) end(); };
      const end = () => { sys.updaters.delete(tick); this.root.removeFromParent(); this.root.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); }); space.release('preview'); this.showing = false; };
      sys.updaters.add(tick);
    } else { space.release('preview'); this.showing = false; }
  }
}
