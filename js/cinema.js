/**
 * cinema.js: modo cinema do Questub.
 *
 *   salas           sala de cinema e drive-in em 3D (cinema-rooms.js), com lugar marcado e luz que vem do vídeo; os mundos do
 *                   app; ou "Aqui mesmo", onde a tela flutua na sua sala
 *   tela            flutuando, fica na frente, no teto ou deitada de lado, e muda de lugar com um dedo, com a pinça da mão ou
 *                   só olhando ("Com o olhar"). Nas salas com lugar marcado, o dedo vira a sala e dois dedos mudam a fileira
 *   conforto        o tremor da mão que segura o iPhone é descontado: a imagem fica firme para o olho
 *   tamanho         dois dedos na tela do iPhone aumentam e diminuem; girar os dois dedos gira a tela
 *   luz             a sala inteira escurece (sem ficar preta) e o vídeo joga a cor dele em volta
 *   som             o áudio do sistema é suspenso: só o vídeo toca
 *   mãos            o rastreamento para. Um toque do dedo mostra a engrenagem, que libera as mãos e os controles
 */
import * as THREE from 'three';
import { h, icon, iconButton, segmented } from './window-manager.js';
import { pickAt } from './aim.js';
import { VideoLight, ROOMS, SHAPES, CURVES, placeArt } from './video-modes.js';

const { clamp } = THREE.MathUtils;
const DIST = 3, PX = .0016, MIN = .5, MAX = 4;                   // distância da tela, em metros, e o quanto ela pode ocupar da vista
const ROOM = { dark: 1, dim: .9, lit: .55 };                    // o quanto a sala escurece
const STEADY = 1.7 * Math.PI / 180, SLOW_S = .9;                // tremor descontado: até este ângulo, e em quanto tempo ele é esquecido
const LOOSE = 7 * Math.PI / 180;                                // no modo Acompanha, folga antes de a tela vir junto
const HALF = Math.PI / 2, Y = new THREE.Vector3(0, 1, 0), X = new THREE.Vector3(1, 0, 0), Z = new THREE.Vector3(0, 0, 1);
const TIP_MS = 7000, SHOW_MS = 4500;
const VEIL = { dark: .5, dim: .22, lit: 0 }, LAMP = { dark: 0, dim: .10, lit: .5 };     // nos mundos e nas salas, o que "Luz" muda
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));

export class Cinema {
  constructor(sys) {
    this.sys = sys; this.win = null; this.locked = false; this.eat = 0; this.rot = 0; this.size = 1; this.touches = new Map(); this.light = new VideoLight();
    this.hall = 'here'; this.room = null; this.seat = false; this.row = 1; this.yaw = this.yawNow = 0; this.ticket = 0; this.frame = new THREE.Matrix4(); this.shake = new THREE.Quaternion(); this.upFace = new THREE.Quaternion(); this.eyeAt = new THREE.Vector3(0, 1.6, 0);
    this.stage = new THREE.Scene(); this.lens = new THREE.PerspectiveCamera(); this.lens.matrixAutoUpdate = this.lens.matrixWorldAutoUpdate = false;
    this.anchor = new THREE.Quaternion(); this.shown = new THREE.Quaternion(); this.slow = new THREE.Quaternion(); this.pose = new THREE.Quaternion(); this.turn = 0;
    this._a = new THREE.Quaternion(); this._b = new THREE.Quaternion(); this._c = new THREE.Quaternion(); this._v = new THREE.Vector3(); this._u = new THREE.Vector3(); this._e = new THREE.Euler(0, 0, 0, 'YXZ');
    this.gear = iconButton('gear', 'Desbloquear as mãos', () => this.unlock(), 'cine-gear');
    const btn = (ic, label, fn) => iconButton(ic, label, () => { fn(); this.#keepTip(); }, 'cine-btn');
    this.tools = h('div', { class: 'cine-tools' }, btn('minus', 'Diminuir a tela', () => this.resize(1 / 1.2)), btn('plus', 'Aumentar a tela', () => this.resize(1.2)), btn('recenter', 'Trazer a tela para a frente', () => this.center()), iconButton('tune', 'Lugar e conforto da tela', () => this.sheet(), 'cine-btn'));
    this.text = h('span'); this.tip = h('div', { id: 'cine-tip', role: 'status', hidden: true }, this.text, this.tools, this.gear);
    this.glow = h('div', { class: 'cine-glow', 'aria-hidden': 'true' }); this.veil = h('div', { class: 'cine-veil', 'aria-hidden': 'true' }, h('i'), h('i')); this.dim = document.getElementById('dim');
    this.warm = h('div', { id: 'cine-warm', 'aria-hidden': 'true' }); this.box = h('div', { id: 'cine-sheet', hidden: true, role: 'dialog', 'aria-label': 'Lugar e conforto da tela' });
    document.body.append(this.warm, this.tip, this.box);
    // Na captura da janela, antes de qualquer outro: no cinema nenhum toque chega ao resto do sistema.
    addEventListener('pointerdown', e => this.#touch(e), true);
    addEventListener('pointermove', e => this.#moveTouch(e), true);
    for (const ev of ['pointerup', 'pointercancel']) addEventListener(ev, e => this.#endTouch(e), true);
    addEventListener('click', e => { if (this.win && performance.now() < this.eat && !e.target.closest?.('#cine-tip, #cine-sheet')) { e.stopPropagation(); e.preventDefault(); } }, true);     // o toque que mostrou os botões não aperta nenhum
    addEventListener('keydown', e => { if (this.win && e.key === 'Escape') { e.stopPropagation(); sys.setTheater(null); } }, true);
  }
  get on() { return !!this.win; }
  get app() { return this.sys.apps.questub; }
  /** Cena da sala, quando há uma: substitui a do app enquanto o cinema está aberto. */
  get scene() { return this.room ? this.stage : null; }
  /** Qual dos lugares do menu de modos está em uso. */
  get place() { return this.hall !== 'here' ? this.hall : Math.asin(clamp(this._u.set(0, 0, -1).applyQuaternion(this.anchor).y, -1, 1)) > .95 ? 'ceiling' : 'here'; }

  enter(win) {
    const { sys } = this;
    this.win = win; this.t = 0; this.paintT = 0; this.hall = 'here'; this.row = clamp(+sys.settings.cineRow || 1, .7, 1.9); this.awayT = 0; this.touches.clear();
    this.size = clamp(+sys.settings.cineSize || 1, MIN, MAX); this.turn = 0; this.moving = this.lying = false; this.setSleep('off');
    const n = win.panel.now, C = sys.camera.quaternion; this.shown.setFromEuler(this._e.set(n.pitch, n.yaw, 0)); this.slow.copy(C);
    win.panel.lambda = 6; win.panel.pose = this.pose.copy(this.shown); this.center(); win.stage.prepend(this.glow); this.#handGrab(true);
    document.body.classList.add('cinema'); this.#room();
    sys.sound.hold(true); this.app.cinema(true);
    this.light.load(this.app.video); const hall = sys.settings.cineHall ?? 'hall'; if (hall !== 'here' && !this.app.spherical) this.setRoom(hall, { save: false });
    this.lock(true); if (sys.box.on) { this.unlock(); this.app.controls(false); return; }      // no óculos não há dedo na tela: as mãos e o olhar já entram liberados
    this.say(sys.view.portrait && !this.rot ? 'Vire o celular de lado para ver maior' : 'Bom filme!', 4200, false, 'Toque na tela para ver as opções');
  }
  exit() {
    const { sys, win } = this; if (!win) return; const { wm, gyro } = sys;
    if (!sys.box.on && (Math.abs(Math.atan2(Math.sin(gyro.yaw - wm.baseYaw), Math.cos(gyro.yaw - wm.baseYaw))) > .3 || Math.abs(gyro.pitch - wm.basePitch) > .3)) wm.recenter(gyro.yaw, clamp(gyro.pitch, -1, 1));      // a janela volta para onde se está olhando
    const d = this._v.set(0, 0, -1).applyQuaternion(this.pose), n = win.panel.now; n.yaw = Math.atan2(-d.x, -d.z); n.pitch = Math.asin(clamp(d.y, -1, 1)); win.panel.pose = win.panel.face = null; this.#handGrab(false); this.#hideSheet(); this.moving = false;
    win.panel.place({ scale: 1 }); setTimeout(() => { if (this.win !== win) win.panel.lambda = win.mini ? 5 : 12; }, 700);
    this.ticket++; this.#drop(); this.hall = 'here'; this.win = null; win.theaterSized = false; for (const k of ['--crop', '--bar', '--sink', '--tall']) win.el.style.removeProperty(k); this.glow.remove(); this.touches.clear(); this.#tip(null);
    document.body.classList.remove('cinema'); this.dim.style.opacity = 0; this.dim.style.background = ''; this.warm.className = '';
    sys.hands.setLocked(false); this.locked = false; sys.sound.hold(false); this.app.cinema(false);
  }

  /* ---- salas ---- */
  /** Troca de sala: escurece, monta e acende. save: lembra a escolha para a próxima vez. */
  async setRoom(id, { save = true } = {}) {
    const { sys } = this; if (this.win && id !== 'here' && this.app.spherical) { this.#paintRooms(); this.say('Vídeo 360° fica na tela flutuante', 3200, false, 'Nele, você olha em volta mexendo a cabeça'); return; }
    if (save) sys.set('cineHall', id); if (!this.win || id === this.hall) return; const my = ++this.ticket; this.hall = id; this.moving = false; this.#paintRooms(true);
    if (id === 'here') { if (this.room) { this.#drop(); this.turn = 0; this.lying = false; this.center(); } this.#paintRooms(); return; }
    let room; const mine = () => my === this.ticket && this.win, dark = async on => { this.black = on; if (sys.box.on) { if (!on) this.#room(); await Promise.race([sys.box.fade(!on), new Promise(r => setTimeout(r, 700))]); } else { this.dim.style.transitionDuration = on ? '.4s' : '1.4s'; this.#room(); if (on) await new Promise(r => setTimeout(r, 420)); } };
    try {
      const [m] = await Promise.all([import('./cinema-rooms.js'), dark(true)]); if (!mine()) return;
      room = m.makeRoom(id, sys); this.stage.clear(); this.stage.add(room.group); if (!room.seat) { this.stage.environment = sys.scene.environment; this.stage.environmentIntensity = .5; const sun = new THREE.DirectionalLight(0xffffff, 1.3); sun.position.set(3, 7, 4); this.stage.add(sun); }
      room.uPx.value = sys.env.uPx.value; await Promise.race([sys.renderer.compileAsync(this.stage, sys.camera).catch(() => {}), new Promise(r => setTimeout(r, 2500))]);
      if (!mine()) { room.dispose(); return; }
    } catch (e) { console.warn('Cinema: a sala não abriu', e); room?.dispose(); if (mine()) { this.hall = 'here'; dark(false); this.#paintRooms(); this.say('Esta sala não abriu', 3200, false, 'O vídeo continua na tela flutuante'); } return; }
    this.room?.dispose(); this.room = room; this.seat = !!room.seat; this.since = this.t; this.turn = this.rot = 0; this.lying = false; this.row0 = null; document.body.classList.toggle('cine-hall', this.seat); this.app.screen.querySelector('.cine-veil')?.remove();
    if (this.seat) { this.yaw = this.yawNow = this.#heading(); this.z = null; this.fit(); this.#seat(0); this.shown.copy(this.anchor); if (id === 'hall') { this.veil.style.setProperty('--open', 0); this.app.screen.append(this.veil); } }
    else { this.yaw = this.yawNow = this.#heading(); this.eyeAt.set(0, 1.6, 0); this.center(); }
    this.#frame(); dark(false); this.#paintRooms();
  }
  #drop() {
    if (!this.room) { this.black = false; if (this.sys.box.on) this.sys.box.fade(true); this.#room(); return; }
    this.room.dispose(); this.room = null; this.seat = this.black = false; this.stage.clear(); this.stage.environment = null; document.body.classList.remove('cine-hall'); this.veil.remove(); this.rot = 0;
    const d = this.dim; d.style.transitionDuration = '0s'; d.style.opacity = 1; void d.offsetWidth; d.style.transitionDuration = ''; this.#room(); if (this.sys.box.on) this.sys.box.fade(true);      // o corte da sala acontece no escuro
  }
  /** Para que lado a pessoa está virada. */
  #heading() { const d = this.#look(); if (Math.abs(d.y) > .93) d.set(0, d.y > 0 ? -1 : 1, 0).applyQuaternion(this.sys.camera.quaternion); return Math.atan2(-d.x, -d.z); }
  /** Lugar marcado: a fileira decide a distância e a altura dos olhos; a sala inteira gira junto com a tela. */
  #seat(dt) {
    const R = this.room, goal = R.spot(this.row * (this.sys.view.portrait && !this.sys.box.on ? .62 : 1)), n = this.win.panel; this.z = this.z == null || !dt ? goal : this.z + (goal - this.z) * (1 - Math.exp(-dt * 3.4));
    const a = R.at(this.z); this.eyeAt.set(0, a.eye, this.z); R.sit(this.z); n.goal.dist = n.now.dist = a.dist; n.goal.scale = n.now.scale = this.wide || n.now.scale; this.anchor.setFromEuler(this._e.set(a.rise, this.yaw, 0)); return a.rise;
  }
  /** Leva a câmera do app para dentro da sala, que fica parada na origem. */
  #frame() { const q = this._a.setFromAxisAngle(Y, this.yawNow).premultiply(this.shake).invert(); this.frame.makeRotationFromQuaternion(q); this._v.copy(this.sys.camera.position).negate().applyQuaternion(q).add(this.eyeAt); this.frame.setPosition(this._v); }
  render(renderer, camera) {
    const c = this.lens; c.projectionMatrix.copy(camera.projectionMatrix); c.projectionMatrixInverse.copy(camera.projectionMatrixInverse); c.matrixWorld.multiplyMatrices(this.frame, camera.matrixWorld); c.matrixWorldInverse.copy(c.matrixWorld).invert(); renderer.render(this.stage, c);
  }
  #paintRooms(wait) { for (const b of this.box.querySelectorAll('.cine-room')) { b.classList.toggle('on', b.dataset.room === this.hall); b.classList.toggle('wait', !!wait && b.dataset.room === this.hall); } if (!this.box.hidden && !wait) this.#fill(); }

  /* ---- mãos ---- */
  lock(quiet) {
    this.locked = true; this.sys.hands.setLocked(true); for (const id of ['left', 'right']) this.sys.interaction.drop(id);      // a mira solta o que segurava: sem isso, a próxima pinça repetia o último botão
    this.app.controls(false);
    if (!quiet) this.say('Mãos bloqueadas', 1600, false);
  }
  unlock() {
    this.locked = false; this.sys.hands.setLocked(false); this.app.controls(true); this.#reach(); this.showT = performance.now();
    this.say(this.sys.settings.hands && this.sys.state.camera ? 'Mãos liberadas' : 'Controles liberados', 1800, false);
  }
  /** Aviso no canto. Com gear, a engrenagem fica à mão. */
  say(text, ms, gear = true, sub = '') { this.#tip(text, gear, sub); this.tipT = setTimeout(() => this.#tip(null), ms); }
  #tip(text, gear, sub) {
    clearTimeout(this.tipT);
    if (!text) { this.tip.classList.remove('show'); this.tipT = setTimeout(() => { this.tip.hidden = true; }, 300); return; }
    this.text.replaceChildren(text, sub ? h('small', { text: sub }) : ''); this.gear.hidden = this.tools.hidden = !gear; this.tip.hidden = false; void this.tip.offsetWidth; this.tip.classList.add('show');
  }
  /** Mexeu no tamanho pelos botões: o aviso continua aberto e mostra o valor. */
  #keepTip() { this.say(this.#label(), TIP_MS, this.locked, ''); }
  #label() { return this.seat ? { '.75': 'Lá no fundo', '1': 'No meio da sala', '1.4': 'Bem na frente', '1.9': 'Primeira fila' }[String(this.#near()).replace(/^0/, '')] : `Tela em ${Math.round(this.size * 100)}%`; }
  #touch(e) {
    if (!this.win || this.sys.box.on || e.target.closest?.('#cine-tip, #cine-sheet')) return;
    const { tap } = pickAt(this.sys, e.clientX, e.clientY, { touch: true }), on = q => e.target.closest?.(q) || tap?.closest(q);      // o Safari erra o alvo em painéis 3D: vale também a nossa conta
    if (!this.locked && on('.qt-bar, .qt-pop')) { this.showT = performance.now(); return; }
    if (on('.qt-err, .qt-end, .qt-resume')) return;
    e.stopPropagation(); e.preventDefault(); this.eat = performance.now() + 450;
    if (e.button > 0) return;
    this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY }); const T = [...this.touches.values()];
    if (T.length === 2) { this.pinch = { d: Math.max(30, Math.hypot(T[0].x - T[1].x, T[0].y - T[1].y)), a: Math.atan2(T[1].y - T[0].y, T[1].x - T[0].x), twist: 0, size: this.seat ? this.row : this.size }; this.dragged = true; }
    else if (T.length === 1) { this.dragged = false; this.#grab(); }
  }
  /** Guarda a pose de agora: o arraste é sempre em relação a ela, nos eixos da tela do iPhone. */
  #grab() { this.held = { cam: this.sys.camera.quaternion.clone(), at: this.shown.clone() }; }
  #drag(dx, dy) {
    const { f } = this.sys.view, { cam, at } = this.held, inv = this._b.copy(cam).invert();
    const d = this._a.setFromEuler(this._e.set(Math.atan(-dy / f), Math.atan(-dx / f), 0)); const to = this.seat ? this._c.copy(cam) : this.anchor.copy(cam); to.multiply(d).multiply(inv).multiply(at); this.quick = performance.now() + 120;
    if (this.seat) { const v = this._v.set(0, 0, -1).applyQuaternion(to); this.yaw = Math.atan2(-v.x, -v.z); }      // a sala inteira vira com o dedo
  }
  /** Com as mãos liberadas, a pinça em cima do vídeo segura a tela e a leva para outro lugar. */
  #handGrab(on) {
    const el = this.app.screen; if (!on) { delete el.dataset.drag; el.__drag = null; return; }
    let s0, moved; el.dataset.drag = '';
    el.__drag = {
      start: p => { if (p.source !== 'hand') return false; if (this.moving) { this.#let(); return false; } s0 = { x: p.x, y: p.y }; moved = false; this.#grab(); },
      move: p => { const dx = p.x - s0.x, dy = p.y - s0.y; if (!moved && Math.hypot(dx, dy) < 22) return; if (!moved) { moved = true; s0 = { x: p.x, y: p.y }; this.#grab(); this.sys.sound.play('grab'); return; } this.#drag(dx * 1.35, dy * 1.35); },
      end: () => { if (moved) this.#settle(); else { const on = !this.app.shownControls; this.app.controls(on); this.showT = performance.now(); if (on) this.#reach(); } },
    };
  }
  #moveTouch(e) {
    const p = this.win && this.touches.get(e.pointerId); if (!p) return; e.stopPropagation(); p.x = e.clientX; p.y = e.clientY; const T = [...this.touches.values()];
    if (T.length === 2 && this.pinch) {
      this.#setSize(this.pinch.size * Math.hypot(T[0].x - T[1].x, T[0].y - T[1].y) / this.pinch.d); this.win.panel.lambda = 18;
      const a = Math.atan2(T[1].y - T[0].y, T[1].x - T[0].x) - this.pinch.a; this.pinch.twist = Math.atan2(Math.sin(a), Math.cos(a));
      const now = performance.now(); if (now - (this.pinchT || 0) > 90) { this.pinchT = now; this.say(this.#label(), 1500, false); } return;
    }
    if (T.length > 1 || this.app.spherical) return; const dx = p.x - p.x0, dy = p.y - p.y0; if (!this.dragged && Math.hypot(dx, dy) < 16) return;
    if (!this.dragged) { this.dragged = true; this.moving = false; p.x0 = p.x; p.y0 = p.y; this.#grab(); return; }
    this.#drag(p.x - p.x0, p.y - p.y0);
  }
  #endTouch(e) {
    if (!this.touches.delete(e.pointerId) || !this.win) return; e.stopPropagation(); this.eat = performance.now() + 450; this.win.panel.lambda = 6;
    if (this.dragged && !this.pinch && !this.touches.size) this.#settle();
    if (this.pinch && this.touches.size < 2) { const { twist } = this.pinch; this.pinch = null; if (Math.abs(twist) > .6 && !this.seat) { this.rotate(twist > 0 ? -1 : 1); if (this.touches.size) return; } this.say(this.#label(), 1500, false); this.#keepSize(); }
    if (this.touches.size || this.dragged || e.type === 'pointercancel') return;
    if (this.moving) { this.#let(); return; }
    if (!this.box.hidden) { this.#hideSheet(); return; }
    if (this.locked) this.say('Mãos bloqueadas', TIP_MS, true, 'A engrenagem desbloqueia');
    else { const on = !this.app.shownControls; this.app.controls(on); if (on) this.#reach(); this.showT = performance.now(); }
  }

  /* ---- tela flutuante ---- */
  /** Quanto a tela está girada em relação ao iPhone, em passos de 90°: decide se ela ocupa a largura ou a altura. */
  #upright(old, q = this.anchor) {
    const u = this._u.set(0, 1, 0).applyQuaternion(q).applyQuaternion(this._b.copy(this.sys.camera.quaternion).invert());
    if (Math.hypot(u.x, u.y) < .5) return old;
    const a = Math.atan2(-u.x, u.y), d = Math.atan2(Math.sin(a - old), Math.cos(a - old));
    return Math.abs(d) > 1.02 ? Math.round(a / HALF) * HALF : old;
  }
  /** Orientação para uma direção. Perto do horizonte a tela fica em pé; olhando para o teto ou para o chão, segue o jeito de segurar. */
  #orient(dir, out) {
    const pitch = Math.asin(clamp(dir.y, -1, 1)), C = this.sys.camera.quaternion;
    out.setFromEuler(this._e.set(pitch, Math.atan2(-dir.x, -dir.z), 0));
    if (Math.abs(pitch) > .95) {                               // sem "em pé" possível: alinha com as bordas do iPhone
      const u = this._u.set(0, 1, 0).applyQuaternion(C).applyQuaternion(this._b.copy(out).invert()); out.multiply(this._b.setFromAxisAngle(Z, Math.atan2(-u.x, u.y)));
    }
    return this.turn ? out.multiply(this._b.setFromAxisAngle(Z, this.turn * HALF)) : out;
  }
  #look() { return this._v.set(0, 0, -1).applyQuaternion(this.sys.camera.quaternion); }
  /** Depois de arrastar: a tela endireita no lugar em que foi solta. */
  #settle() { if (this.seat) { this.sys.sound.play('release'); return; } this.#orient(this._v.set(0, 0, -1).applyQuaternion(this.anchor), this.anchor); this.awayT = 0; this.#refit(); this.sys.sound.play('release'); }
  #refit() { this.rot = Math.round(this.#exact() / HALF) * HALF; this.fit(); }
  #exact() { const u = this._u.set(0, 1, 0).applyQuaternion(this.anchor).applyQuaternion(this._b.copy(this.sys.camera.quaternion).invert()); return Math.atan2(-u.x, u.y); }
  /** Gira a tela 90°: para ver deitado de lado, por exemplo. */
  rotate(d = 1) { if (this.seat) this.setRoom('here'); this.turn = (this.turn + (this.lying ? 2 : d) + 4) % 4; this.center(); this.sys.sound.play('toggle'); }
  /** Lugares prontos. No teto e deitado de lado a tela já nasce virada para quem está na cama. */
  put(where) {
    if (this.seat && where !== 'front') this.setRoom('here'); else if (this.seat) { this.center(); return; } const { sys } = this, dir = this.#look().clone(), flat = Math.atan2(-dir.x, -dir.z); this.moving = false; this.turn = 0; this.lying = where === 'side';
    if (where === 'front') { this.anchor.setFromEuler(this._e.set(.05, flat, 0)); }
    else if (where === 'ceiling') { this.anchor.setFromEuler(this._e.set(1.36, flat, 0)); }
    else { const u = this._u.set(1, 0, 0).applyQuaternion(sys.camera.quaternion); this.turn = u.y > 0 ? 1 : 3; this.anchor.setFromEuler(this._e.set(clamp(Math.asin(dir.y), -.9, .9), flat, 0)).multiply(this._b.setFromAxisAngle(Z, this.turn * HALF)); }
    this.awayT = -9; this.#refit();                             // dá tempo de a pessoa se deitar antes de a tela vir atrás
    this.say({ front: 'Tela na sua frente', ceiling: 'Tela no teto', side: 'Tela deitada' }[where], 4200, false, { front: '', ceiling: 'Deite e aponte o celular para cima', side: 'Deite de lado. Se ficou ao contrário, toque em Girar' }[where]);
  }
  /** A tela fica presa ao olhar até o próximo toque. */
  carry() { if (this.seat) this.setRoom('here'); this.moving = true; this.calm = -1.2; this.#hideSheet(); this.say('Olhe para onde quer a tela', 9000, false, this.sys.box.on ? 'Pince, ou pare a cabeça, para soltar' : 'Toque para soltar'); }
  #let() { this.moving = false; this.say('Tela presa aqui', 1800, false); this.sys.sound.play('release'); }

  /** Tamanho 1 = a tela encosta nas bordas da vista. Maior que isso, dá para passear o olhar por ela, como no cinema. */
  fit() {
    if (!this.win) return;
    const { win, sys } = this, { view } = sys, side = Math.abs(Math.sin(this.rot)) > .5, { W: vw, H: vh } = view.sight || view, W = side ? vh : vw, H = side ? vw : vh, ar = this.app.ratio, w = this.seat ? 1180 : Math.round(ar < 1 ? (W > H ? 400 : 560) : W > H ? (ar < 1.5 ? 980 : 1180) : 620), hh = Math.round(w / ar);
    if (win.w !== w || win.h !== hh || !win.theaterSized) { win.theaterSized = true; win.applySize({ w, h: hh }); }
    const m = this.seat ? this.room.screen(ar) : null, far = m ? this.room.at(this.room.spot(this.row * (view.portrait && !sys.box.on ? .62 : 1))).dist : DIST; if (m) this.wide = m.w / (w * PX);
    const s = m ? this.wide * PX * view.f / far : Math.min(W / w, H / hh) * this.size * (this.room ? .76 : W > H ? .94 : 1);      // num mundo, sobra espaço em volta para vê-lo
    this.half = { x: Math.atan(w * s / 2 / view.f), y: Math.atan(hh * s / 2 / view.f), vx: Math.atan(W / 2 / view.f), vy: Math.atan(H / 2 / view.f) };
    // Os botões do vídeo têm sempre o mesmo tamanho para o olho e ficam na parte da tela que cabe na vista.
    win.el.style.setProperty('--crop', Math.max(0, (hh * s - H) / 2 / s) + 'px'); const bar = m ? clamp(W * .9 / ((view.portrait ? 560 : 940) * s), .8, 2.4) : Math.min(this.room ? 1.34 : 1.1, W / (w * s)), css = win.el.style; css.setProperty('--bar', bar.toFixed(3)); css.setProperty('--sink', (m ? Math.max(0, H / s - hh) * .4 : 0).toFixed(0) + 'px'); css.setProperty('--tall', (H / s * (m ? .74 : .94) / bar).toFixed(0) + 'px');      // com lugar marcado, os botões descem para baixo da tela
    if (!m) win.panel.place({ dist: DIST, scale: s * DIST / (view.f * PX) });
  }
  #setSize(v) { if (this.seat) this.row = clamp(v, .7, 1.9); else this.size = clamp(v, MIN, MAX); this.fit(); this.sizes?.setValue(this.#preset()); }
  #near() { return [.75, 1, 1.4, 1.9].reduce((a, v) => (Math.abs(v - this.row) < Math.abs(a - this.row) ? v : a)); }
  #preset() { return this.seat ? this.#near() : [.6, 1, 1.6, 2.6].find(v => Math.abs(v - this.size) < .06) ?? ''; }
  #keepSize() { this.seat ? this.sys.set('cineRow', +this.row.toFixed(2)) : this.sys.set('cineSize', +this.size.toFixed(2)); }
  resize(k) { if (!this.win) return; this.#setSize((this.seat ? this.row : this.size) * k); this.#keepSize(); this.showT = performance.now(); }
  /** Os botões vão aparecer: se a tela está de lado, ela vem para a frente, para nenhum ficar fora da vista. */
  #reach() { const d = this._u.set(0, 0, -1).applyQuaternion(this.anchor).applyQuaternion(this._b.copy(this.sys.camera.quaternion).invert()), h = this.half; if (Math.abs(Math.atan2(d.x, -d.z)) > h.vx * .3 || Math.abs(Math.asin(clamp(d.y, -1, 1))) > h.vy * .4) this.center(); }
  /** Traz a tela para onde a pessoa está olhando. */
  center() { if (!this.win) return; if (this.seat) { this.yaw = this.#heading(); this.showT = performance.now(); return; } this.awayT = 0; this.#orient(this.#look(), this.anchor); this.#refit(); this.showT = performance.now(); }

  /* ---- conforto ---- */
  #room() { const s = this.sys.settings; this.dim.style.opacity = this.black ? 1 : this.seat ? 0 : (this.room ? VEIL : ROOM)[s.cineRoom ?? 'dim']; this.warm.className = { soft: 'soft', warm: 'warm' }[s.cineEyes] || ''; }
  setSleep(v) { this.sleep = v; this.sleepAt = +v ? performance.now() + v * 60000 : 0; }
  /** O vídeo acabou. Devolve true quando a pessoa pediu para parar aqui. */
  ended() { if (!this.on || this.sleep !== 'end') return false; this.#rest(); return true; }
  #rest() { this.setSleep('off'); if (this.app.playing) this.app.toggle(); this.say('Boa noite', 6000, false, 'O vídeo parou, como você pediu'); if (this.seat) this.night = true; else this.dim.style.opacity = 1; }
  #hideSheet() { if (this.box.hidden) return; this.box.classList.remove('show'); clearTimeout(this.boxT); this.boxT = setTimeout(() => { this.box.hidden = true; }, 260); }
  sheet() {
    if (!this.box.hidden && this.box.classList.contains('show')) { this.#hideSheet(); return; }
    clearTimeout(this.boxT); this.#tip(null); this.#fill(); this.box.hidden = false; void this.box.offsetWidth; this.box.classList.add('show'); this.box.querySelector('.cine-room.on')?.scrollIntoView({ inline: 'center', block: 'nearest' });
  }
  #fill() {
    const { sys, app } = this, S = sys.settings, at = this.box.scrollTop, side = this.box.querySelector('.cine-rooms')?.scrollLeft || 0, put = (ic, text, fn) => h('button', { class: 'cine-put', on: { click: fn } }, h('span', { html: icon(ic) }), text);
    const row = (t, el, off) => h('div', { class: 'cine-row' + (off ? ' off' : '') }, h('b', { text: t }), el), pick = (key, opts, def) => segmented(opts, S[key] ?? def, v => { sys.set(key, v); this.#room(); }), near = CURVES.reduce((a, c) => (Math.abs(c[0] - app.prefs.curve) < Math.abs(a[0] - app.prefs.curve) ? c : a))[0];
    this.box.replaceChildren(
      h('div', { class: 'cine-head' }, h('b', { text: 'Seu cinema' }), iconButton('close', 'Fechar', () => this.#hideSheet(), 'cine-btn')),
      h('h4', { text: 'Onde assistir' }), h('div', { class: 'cine-rooms scroll-x' }, ROOMS.map(r => h('button', { class: 'cine-room' + (r.id === this.hall ? ' on' : ''), data: { room: r.id }, html: placeArt(r.id), 'aria-label': `${r.name}: ${r.note}`, on: { click: () => this.setRoom(r.id) } }, r.name))),
      h('h4', { text: 'Tela' }),
      row(this.seat ? 'Lugar' : 'Tamanho', this.sizes = segmented(this.seat ? [[.75, 'Fundo'], [1, 'Meio'], [1.4, 'Frente'], [1.9, '1ª fila']] : [[.6, 'TV'], [1, 'Cheia'], [1.6, 'Cinema'], [2.6, 'Gigante']], this.#preset(), v => { this.#setSize(+v); this.#keepSize(); })),
      row('Curvatura', segmented(CURVES.map(([v, n]) => [v, n]), near, v => app.setCurve(+v))),
      row('Formato', segmented(SHAPES.map(([v, n]) => [v, n]), app.prefs.shape, v => app.setShape(v))),
      h('h4', { text: this.seat ? 'Mudar de posição leva para a tela flutuante' : 'Posição' }),
      h('div', { class: 'cine-puts' }, put('cinema', 'Na frente', () => this.put('front')), put('bed', 'No teto', () => this.put('ceiling')), put('phone', 'De lado', () => this.put('side')), put('rotate', 'Girar', () => this.rotate()), put('move', 'Com o olhar', () => this.carry())),
      h('h4', { text: 'Conforto' }),
      row('Luz', pick('cineRoom', [['dark', 'Apagada'], ['dim', 'Penumbra'], ['lit', 'Acesa']], 'dim')),
      row('Tela fica', segmented([['steady', 'Firme na sala'], ['follow', 'Com você']], S.cineHold ?? 'steady', v => sys.set('cineHold', v)), this.seat),
      row('Olhos', pick('cineEyes', [['off', 'Normal'], ['soft', 'Suave'], ['warm', 'Noite']], 'off')),
      row('Parar', segmented([['off', 'Nunca'], ['end', 'No fim'], [30, '30 min'], [60, '1 h']], this.sleep, v => this.setSleep(v))));
    this.box.scrollTop = at; this.box.querySelector('.cine-rooms').scrollLeft = side;
  }

  update(dt) {
    if (!this.win) return;
    this.t += dt; const now = performance.now(), A = this.app, C = this.sys.camera.quaternion, h = this.half, held = this.touches.size > 0;
    this.slow.slerp(C, 1 - Math.exp(-dt / SLOW_S)); if (A.spherical && this.hall !== 'here') this.setRoom('here', { save: false });      // vídeo em 360° já é um lugar
    // No óculos, sem mãos à vista, parar de mexer a cabeça também solta a tela.
    if (this.moving && this.sys.box.on) { const w = this.last ? C.angleTo(this.last) / Math.max(dt, .001) : 1; (this.last ??= C.clone()).copy(C); this.calm = w < .07 || this.calm < 0 ? this.calm + dt : 0; if (this.calm > 1.5) this.#let(); }
    if (this.seat) { const rise = this.#seat(dt); this.yawNow += wrap(this.yaw - this.yawNow) * (1 - Math.exp(-dt * (now < (this.quick || 0) ? 24 : 5))); this.shown.setFromEuler(this._e.set(rise, this.yawNow, 0)); }
    else if (A.spherical || this.moving) { this.#orient(this.#look(), this.anchor); if (A.spherical) this.shown.copy(this.anchor); }      // vídeo 360° ou tela presa ao olhar
    else if (!held && this.sys.settings.cineHold === 'follow') {
      const goal = this.#orient(this.#look(), this._a), off = this.anchor.angleTo(goal); if (off > LOOSE) this.anchor.slerp(goal, (1 - Math.exp(-dt * 3.2)) * (off - LOOSE) / off);
    } else if (!held) {
      // Mudou de posição (deitou, virou de lado) e a tela ficou fora da vista: depois de um tempo ela vem junto.
      const d = this._u.set(0, 0, -1).applyQuaternion(this.anchor).applyQuaternion(this._b.copy(C).invert());
      this.awayT = this.awayT < 0 || d.z > 0 || Math.abs(Math.atan2(d.x, -d.z)) > h.x + h.vx * .8 || Math.abs(Math.asin(clamp(d.y, -1, 1))) > h.y + h.vy * .8 ? this.awayT + dt : 0; if (this.awayT > 2.6) this.center();
    }
    const rot = this.seat ? 0 : this.#upright(this.rot); if (rot !== this.rot) { this.rot = rot; this.fit(); }
    if (!this.seat) this.shown.slerp(this.anchor, 1 - Math.exp(-dt * (now < (this.quick || 0) ? 26 : 6)));
    // O que o iPhone tremeu em relação à média recente é somado à tela: para o olho, ela não se mexe.
    const rel = this._a.copy(C).multiply(this._b.copy(this.slow).invert()); if (rel.w < 0) rel.set(-rel.x, -rel.y, -rel.z, -rel.w);
    const ang = 2 * Math.acos(Math.min(1, rel.w)), keep = this.sys.box.on ? 0 : ang > 1e-5 ? STEADY * Math.tanh(ang / STEADY) / ang : 1; this.pose.copy(this.shake.identity().slerp(rel, keep)).multiply(this.shown); if (this.seat) this.upFace.setFromAxisAngle(Y, this.yawNow).premultiply(this.shake); this.win.panel.face = this.seat ? this.upFace : null;      // na sala, a tela fica reta com a parede
    const [l, r] = this.light.at(dt, A.progress, A.playing);
    if (this.room) {
      this.#frame(); if (this.seat) { const go = this.t - this.since > .9; this.room.light(dt, l, r, A.playing && !this.night, this.night ? 0 : LAMP[this.sys.settings.cineRoom ?? 'dim'], go); if (A.playing) this.night = false; if (this.veil.isConnected) { const k = this.room.gap; if (k >= 1) this.veil.remove(); else this.veil.style.setProperty('--open', Math.max(0, k).toFixed(4)); } } this.room.uPx.value = this.sys.env.uPx.value; this.room.update(dt);
    }
    if (this.sleepAt && now > this.sleepAt) this.#rest();
    if (!this.locked && A.shownControls) {
      if (this.sys.interaction.over(this.win.el) || A.panelKind || !A.playing) this.showT = now;
      if (now - this.showT > SHOW_MS) A.controls(false);
    } else if (!this.locked && this.sys.interaction.over(this.win.el)) { A.controls(true); this.showT = now; }
    if ((this.paintT -= dt) > 0) return; this.paintT = .2; this.light.load(A.video); if (this.seat || this.black) { this.dim.style.background = '#000'; return; }
    // Flutuando, a sala fica na penumbra com um fio da cor do vídeo; a luz mais forte fica logo atrás da tela.
    const int = c => c.map(v => Math.round(clamp(v, 0, 255))).join(), avg = l.map((v, i) => (v + r[i]) / 2);
    this.dim.style.background = `rgb(${int(avg.map((v, i) => [4, 5, 10][i] + v * .07))})`;
    this.glow.style.background = `radial-gradient(closest-side, rgba(${int(l)}, .34), rgba(${int(l)}, .13) 52%, transparent) 0 0 / 74% 100% no-repeat, radial-gradient(closest-side, rgba(${int(r)}, .34), rgba(${int(r)}, .13) 52%, transparent) 100% 0 / 74% 100% no-repeat`;
  }
}
