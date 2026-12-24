/**
 * cinema.js: modo cinema do Questub.
 *
 *   tela            uma tela gigante que flutua na sala. Pode ficar na frente, no teto ou deitada de lado, e muda de
 *                   lugar com um dedo, com a pinça da mão ou só olhando ("Mover com o olhar")
 *   conforto        o tremor da mão que segura o iPhone é descontado: a imagem fica firme para o olho
 *   tamanho         dois dedos na tela do iPhone aumentam e diminuem; girar os dois dedos gira a tela
 *   luz             a sala inteira escurece (sem ficar preta) e o vídeo joga a cor dele em volta
 *   som             o áudio do sistema é suspenso: só o vídeo toca
 *   mãos            o rastreamento para. Um toque do dedo mostra a engrenagem, que libera as mãos e os controles
 */
import * as THREE from 'three';
import { h, icon, iconButton, segmented } from './window-manager.js';

const { clamp } = THREE.MathUtils;
const DIST = 3, PX = .0016, MIN = .5, MAX = 4;                   // distância da tela, em metros, e o quanto ela pode ocupar da vista
const ROOM = { dark: 1, dim: .9, lit: .55 };                    // o quanto a sala escurece
const STEADY = 1.7 * Math.PI / 180, SLOW_S = .9;                // tremor descontado: até este ângulo, e em quanto tempo ele é esquecido
const LOOSE = 7 * Math.PI / 180;                                // no modo Acompanha, folga antes de a tela vir junto
const HALF = Math.PI / 2, Y = new THREE.Vector3(0, 1, 0), X = new THREE.Vector3(1, 0, 0), Z = new THREE.Vector3(0, 0, 1);
const TIP_MS = 7000, SHOW_MS = 4500;
const mix = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);

export class Cinema {
  constructor(sys) {
    this.sys = sys; this.win = null; this.locked = false; this.eat = 0; this.rot = 0; this.keys = []; this.size = 1; this.touches = new Map();
    this.now = { l: [60, 70, 110], r: [60, 70, 110] };
    this.anchor = new THREE.Quaternion(); this.shown = new THREE.Quaternion(); this.slow = new THREE.Quaternion(); this.pose = new THREE.Quaternion(); this.turn = 0;
    this._a = new THREE.Quaternion(); this._b = new THREE.Quaternion(); this._v = new THREE.Vector3(); this._u = new THREE.Vector3(); this._e = new THREE.Euler(0, 0, 0, 'YXZ');
    this.gear = iconButton('gear', 'Desbloquear as mãos', () => this.unlock(), 'cine-gear');
    const btn = (ic, label, fn) => iconButton(ic, label, () => { fn(); this.#keepTip(); }, 'cine-btn');
    this.tools = h('div', { class: 'cine-tools' }, btn('minus', 'Diminuir a tela', () => this.resize(1 / 1.2)), btn('plus', 'Aumentar a tela', () => this.resize(1.2)), btn('recenter', 'Trazer a tela para a frente', () => this.center()), iconButton('tune', 'Lugar e conforto da tela', () => this.sheet(), 'cine-btn'));
    this.text = h('span'); this.tip = h('div', { id: 'cine-tip', role: 'status', hidden: true }, this.text, this.tools, this.gear);
    this.glow = h('div', { class: 'cine-glow', 'aria-hidden': 'true' });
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

  enter(win) {
    const { sys } = this;
    this.win = win; this.t = 0; this.keys = []; this.seen = null; this.paintT = 0; this.awayT = 0; this.touches.clear();
    this.size = clamp(+sys.settings.cineSize || 1, MIN, MAX); this.turn = 0; this.moving = this.lying = false; this.setSleep('off');
    const n = win.panel.now, C = sys.camera.quaternion; this.shown.setFromEuler(this._e.set(n.pitch, n.yaw, 0)); this.slow.copy(C);
    win.panel.lambda = 6; win.panel.pose = this.pose.copy(this.shown); this.center(); win.stage.prepend(this.glow); this.#handGrab(true);
    document.body.classList.add('cinema'); this.#room();
    sys.sound.hold(true); this.app.cinema(true);
    this.lock(true); this.#colors(); if (sys.box.on) { this.unlock(); this.app.controls(false); return; }      // no óculos não há dedo na tela: as mãos e o olhar já entram liberados
    this.say(sys.view.portrait && !this.rot ? 'Vire o celular de lado para ver maior' : 'Bom filme!', 4200, false, 'Um dedo move a tela, dois mudam o tamanho');
  }
  exit() {
    const { sys, win } = this; if (!win) return; const { wm, gyro } = sys;
    if (!sys.box.on && (Math.abs(Math.atan2(Math.sin(gyro.yaw - wm.baseYaw), Math.cos(gyro.yaw - wm.baseYaw))) > .3 || Math.abs(gyro.pitch - wm.basePitch) > .3)) wm.recenter(gyro.yaw, clamp(gyro.pitch, -1, 1));      // a janela volta para onde se está olhando
    const d = this._v.set(0, 0, -1).applyQuaternion(this.pose), n = win.panel.now; n.yaw = Math.atan2(-d.x, -d.z); n.pitch = Math.asin(clamp(d.y, -1, 1)); win.panel.pose = null; this.#handGrab(false); this.#hideSheet(); this.moving = false;
    win.panel.place({ scale: 1 }); setTimeout(() => { if (this.win !== win) win.panel.lambda = win.mini ? 5 : 12; }, 700);
    this.win = null; win.theaterSized = false; for (const k of ['--crop', '--bar']) win.el.style.removeProperty(k); this.glow.remove(); this.touches.clear(); this.#tip(null);
    document.body.classList.remove('cinema'); const dim = document.getElementById('dim'); dim.style.opacity = 0; dim.style.background = ''; this.warm.className = '';
    sys.hands.setLocked(false); this.locked = false; sys.sound.hold(false); this.app.cinema(false);
  }

  /* ---- mãos ---- */
  lock(quiet) {
    this.locked = true; this.sys.hands.setLocked(true); this.app.controls(false);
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
  #label() { return `Tela em ${Math.round(this.size * 100)}%`; }
  #touch(e) {
    if (!this.win || this.sys.box.on || e.target.closest?.('#cine-tip, #cine-sheet')) return;
    if (!this.locked && e.target.closest?.('.qt-bar, .qt-pop')) { this.showT = performance.now(); return; }
    if (e.target.closest?.('.qt-err')) return;
    e.stopPropagation(); e.preventDefault(); this.eat = performance.now() + 450;
    if (e.button > 0) return;
    this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY }); const T = [...this.touches.values()];
    if (T.length === 2) { this.pinch = { d: Math.max(30, Math.hypot(T[0].x - T[1].x, T[0].y - T[1].y)), a: Math.atan2(T[1].y - T[0].y, T[1].x - T[0].x), twist: 0, size: this.size }; this.dragged = true; }
    else if (T.length === 1) { this.dragged = false; this.#grab(); }
  }
  /** Guarda a pose de agora: o arraste é sempre em relação a ela, nos eixos da tela do iPhone. */
  #grab() { this.held = { cam: this.sys.camera.quaternion.clone(), at: this.shown.clone() }; }
  #drag(dx, dy) {
    const { f } = this.sys.view, { cam, at } = this.held, inv = this._b.copy(cam).invert();
    const d = this._a.setFromEuler(this._e.set(Math.atan(-dy / f), Math.atan(-dx / f), 0)); this.anchor.copy(cam).multiply(d).multiply(inv).multiply(at); this.quick = performance.now() + 120;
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
    if (this.pinch && this.touches.size < 2) { const { twist } = this.pinch; this.pinch = null; if (Math.abs(twist) > .6) { this.rotate(twist > 0 ? -1 : 1); if (this.touches.size) return; } this.say(this.#label(), 1500, false); this.sys.set('cineSize', +this.size.toFixed(2)); }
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
  #settle() { this.#orient(this._v.set(0, 0, -1).applyQuaternion(this.anchor), this.anchor); this.awayT = 0; this.#refit(); this.sys.sound.play('release'); }
  #refit() { this.rot = Math.round(this.#exact() / HALF) * HALF; this.fit(); }
  #exact() { const u = this._u.set(0, 1, 0).applyQuaternion(this.anchor).applyQuaternion(this._b.copy(this.sys.camera.quaternion).invert()); return Math.atan2(-u.x, u.y); }
  /** Gira a tela 90°: para ver deitado de lado, por exemplo. */
  rotate(d = 1) { this.turn = (this.turn + (this.lying ? 2 : d) + 4) % 4; this.center(); this.sys.sound.play('toggle'); }
  /** Lugares prontos. No teto e deitado de lado a tela já nasce virada para quem está na cama. */
  put(where) {
    const { sys } = this, dir = this.#look().clone(), flat = Math.atan2(-dir.x, -dir.z); this.moving = false; this.turn = 0; this.lying = where === 'side';
    if (where === 'front') { this.anchor.setFromEuler(this._e.set(.05, flat, 0)); }
    else if (where === 'ceiling') { this.anchor.setFromEuler(this._e.set(1.36, flat, 0)); }
    else { const u = this._u.set(1, 0, 0).applyQuaternion(sys.camera.quaternion); this.turn = u.y > 0 ? 1 : 3; this.anchor.setFromEuler(this._e.set(clamp(Math.asin(dir.y), -.9, .9), flat, 0)).multiply(this._b.setFromAxisAngle(Z, this.turn * HALF)); }
    this.awayT = -9; this.#refit();                             // dá tempo de a pessoa se deitar antes de a tela vir atrás
    this.say({ front: 'Tela na sua frente', ceiling: 'Tela no teto', side: 'Tela deitada' }[where], 4200, false, { front: '', ceiling: 'Deite e aponte o celular para cima', side: 'Deite de lado. Se ficou ao contrário, toque em Girar' }[where]);
  }
  /** A tela fica presa ao olhar até o próximo toque. */
  carry() { this.moving = true; this.calm = -1.2; this.#hideSheet(); this.say('Olhe para onde quer a tela', 9000, false, this.sys.box.on ? 'Pince, ou pare a cabeça, para soltar' : 'Toque para soltar'); }
  #let() { this.moving = false; this.say('Tela presa aqui', 1800, false); this.sys.sound.play('release'); }

  /** Tamanho 1 = a tela encosta nas bordas da vista. Maior que isso, dá para passear o olhar por ela, como no cinema. */
  fit() {
    if (!this.win) return;
    const { win, sys } = this, { view } = sys, side = Math.abs(Math.sin(this.rot)) > .5, { W: vw, H: vh } = view.sight || view, W = side ? vh : vw, H = side ? vw : vh, w = W > H ? 1180 : 620, hh = Math.round(w * 9 / 16);
    if (win.w !== w || win.h !== hh || !win.theaterSized) { win.theaterSized = true; win.applySize({ w, h: hh }); }
    const s = Math.min(W / w, H / hh) * this.size * (W > H ? .94 : 1);
    this.half = { x: Math.atan(w * s / 2 / view.f), y: Math.atan(hh * s / 2 / view.f), vx: Math.atan(W / 2 / view.f), vy: Math.atan(H / 2 / view.f) };
    // Os botões do vídeo têm sempre o mesmo tamanho para o olho e ficam na parte da tela que cabe na vista.
    win.el.style.setProperty('--crop', Math.max(0, (hh * s - H) / 2 / s) + 'px'); win.el.style.setProperty('--bar', Math.min(1.1, W / (w * s)).toFixed(3));
    win.panel.place({ dist: DIST, scale: s * DIST / (view.f * PX) });
  }
  #setSize(v) { this.size = clamp(v, MIN, MAX); this.fit(); this.sizes?.setValue(this.#preset()); }
  #preset() { return [.6, 1, 1.6, 2.6].find(v => Math.abs(v - this.size) < .06) ?? ''; }
  resize(k) { if (!this.win) return; this.#setSize(this.size * k); this.sys.set('cineSize', +this.size.toFixed(2)); this.showT = performance.now(); }
  /** Os botões vão aparecer: se a tela está de lado, ela vem para a frente, para nenhum ficar fora da vista. */
  #reach() { const d = this._u.set(0, 0, -1).applyQuaternion(this.anchor).applyQuaternion(this._b.copy(this.sys.camera.quaternion).invert()), h = this.half; if (Math.abs(Math.atan2(d.x, -d.z)) > h.vx * .3 || Math.abs(Math.asin(clamp(d.y, -1, 1))) > h.vy * .4) this.center(); }
  /** Traz a tela para onde a pessoa está olhando. */
  center() { if (!this.win) return; this.awayT = 0; this.#orient(this.#look(), this.anchor); this.#refit(); this.showT = performance.now(); }

  /* ---- conforto ---- */
  #room() { const s = this.sys.settings; document.getElementById('dim').style.opacity = ROOM[s.cineRoom] ?? ROOM.dim; this.warm.className = { soft: 'soft', warm: 'warm' }[s.cineEyes] || ''; }
  setSleep(v) { this.sleep = v; this.sleepAt = +v ? performance.now() + v * 60000 : 0; }
  /** O vídeo acabou. Devolve true quando a pessoa pediu para parar aqui. */
  ended() { if (!this.on || this.sleep !== 'end') return false; this.#rest(); return true; }
  #rest() { this.setSleep('off'); if (this.app.playing) this.app.toggle(); this.say('Boa noite', 6000, false, 'O vídeo parou, como você pediu'); document.getElementById('dim').style.opacity = 1; }
  #hideSheet() { if (this.box.hidden) return; this.box.classList.remove('show'); clearTimeout(this.boxT); this.boxT = setTimeout(() => { this.box.hidden = true; }, 260); }
  sheet() {
    if (!this.box.hidden && this.box.classList.contains('show')) { this.#hideSheet(); return; }
    const { sys } = this, S = sys.settings, put = (ic, text, fn) => h('button', { class: 'cine-put', on: { click: fn } }, h('span', { html: icon(ic) }), text);
    const row = (t, el) => h('div', { class: 'cine-row' }, h('b', { text: t }), el), pick = (key, opts, def) => segmented(opts, S[key] ?? def, v => { sys.set(key, v); this.#room(); });
    clearTimeout(this.boxT); this.#tip(null);
    this.box.replaceChildren(
      h('div', { class: 'cine-head' }, h('b', { text: 'Tela do cinema' }), iconButton('close', 'Fechar', () => this.#hideSheet(), 'cine-btn')),
      h('div', { class: 'cine-puts' }, put('cinema', 'Na frente', () => this.put('front')), put('bed', 'No teto', () => this.put('ceiling')), put('phone', 'De lado', () => this.put('side')), put('rotate', 'Girar', () => this.rotate()), put('move', 'Com o olhar', () => this.carry())),
      row('Tamanho', this.sizes = segmented([[.6, 'TV'], [1, 'Cheia'], [1.6, 'Cinema'], [2.6, 'Gigante']], this.#preset(), v => { this.#setSize(+v); sys.set('cineSize', +v); })),
      row('Tela', segmented([['steady', 'Firme na sala'], ['follow', 'Acompanha você']], S.cineHold ?? 'steady', v => sys.set('cineHold', v))),
      row('Sala', pick('cineRoom', [['dark', 'Apagada'], ['dim', 'Penumbra'], ['lit', 'Acesa']], 'dim')),
      row('Olhos', pick('cineEyes', [['off', 'Normal'], ['soft', 'Suave'], ['warm', 'Noite']], 'off')),
      row('Parar', segmented([['off', 'Nunca'], ['end', 'No fim'], [30, '30 min'], [60, '1 h']], this.sleep, v => this.setSleep(v))));
    this.box.hidden = false; void this.box.offsetWidth; this.box.classList.add('show');
  }

  /* ---- luz do vídeo na sala ---- */
  /** Cores do vídeo em quatro momentos (capa, 25%, 50% e 75%), lidas de miniaturas públicas. */
  #colors() {
    const v = this.app.video; if (!v || this.seen === v.id) return; this.seen = v.id; this.keys = [];
    [['mqdefault', 0], ...(v.live ? [] : [['mq1', .25], ['mq2', .5], ['mq3', .75]])].forEach(([name, at]) => {
      const img = new Image(); img.crossOrigin = 'anonymous';
      img.onload = () => {
        if (this.seen !== v.id) return;
        const c = document.createElement('canvas'); c.width = 16; c.height = 9; const g = c.getContext('2d', { willReadFrequently: true });
        try { g.drawImage(img, 0, 0, 16, 9); const d = g.getImageData(0, 0, 16, 9).data; this.keys.push({ at, l: tint(d, 0, 8), r: tint(d, 8, 16) }); this.keys.sort((a, b) => a.at - b.at); } catch { /* sem leitura: fica a cor neutra */ }
      };
      img.src = `https://i.ytimg.com/vi/${v.id}/${name}.jpg`;
    });
  }
  #light(dt) {
    const K = this.keys, k = this.app.progress; let l = [60, 72, 120], r = l;
    if (K.length) { let i = K.length - 1; while (i > 0 && K[i].at > k) i--; const a = K[i], b = K[i + 1] || a, m = b === a ? 0 : clamp((k - a.at) / (b.at - a.at), 0, 1); l = mix(a.l, b.l, m); r = mix(a.r, b.r, m); }
    // Pulsa de leve, como a luz de uma TV; parado, descansa.
    const t = this.t, live = this.app.playing ? 1 : .55, w = live * (.82 + .1 * Math.sin(t * 2.3) + .08 * Math.sin(t * 5.1 + 1.7));
    const e = 1 - Math.exp(-dt * 2.4); this.now.l = mix(this.now.l, l, e); this.now.r = mix(this.now.r, r, e);
    return [this.now.l.map(v => v * w), this.now.r.map(v => v * w)];
  }

  update(dt) {
    if (!this.win) return;
    this.t += dt; const now = performance.now(), A = this.app, C = this.sys.camera.quaternion, h = this.half, held = this.touches.size > 0;
    this.slow.slerp(C, 1 - Math.exp(-dt / SLOW_S));
    // No óculos, sem mãos à vista, parar de mexer a cabeça também solta a tela.
    if (this.moving && this.sys.box.on) { const w = this.last ? C.angleTo(this.last) / Math.max(dt, .001) : 1; (this.last ??= C.clone()).copy(C); this.calm = w < .07 || this.calm < 0 ? this.calm + dt : 0; if (this.calm > 1.5) this.#let(); }
    if (A.spherical || this.moving) { this.#orient(this.#look(), this.anchor); if (A.spherical) this.shown.copy(this.anchor); }      // vídeo 360° ou tela presa ao olhar
    else if (!held && this.sys.settings.cineHold === 'follow') {
      const goal = this.#orient(this.#look(), this._a), off = this.anchor.angleTo(goal); if (off > LOOSE) this.anchor.slerp(goal, (1 - Math.exp(-dt * 3.2)) * (off - LOOSE) / off);
    } else if (!held) {
      // Mudou de posição (deitou, virou de lado) e a tela ficou fora da vista: depois de um tempo ela vem junto.
      const d = this._u.set(0, 0, -1).applyQuaternion(this.anchor).applyQuaternion(this._b.copy(C).invert());
      this.awayT = this.awayT < 0 || d.z > 0 || Math.abs(Math.atan2(d.x, -d.z)) > h.x + h.vx * .8 || Math.abs(Math.asin(clamp(d.y, -1, 1))) > h.y + h.vy * .8 ? this.awayT + dt : 0; if (this.awayT > 2.6) this.center();
    }
    const rot = this.#upright(this.rot); if (rot !== this.rot) { this.rot = rot; this.fit(); }
    this.shown.slerp(this.anchor, 1 - Math.exp(-dt * (now < (this.quick || 0) ? 26 : 6)));
    // O que o iPhone tremeu em relação à média recente é somado à tela: para o olho, ela não se mexe.
    const rel = this._a.copy(C).multiply(this._b.copy(this.slow).invert()); if (rel.w < 0) rel.set(-rel.x, -rel.y, -rel.z, -rel.w);
    const ang = 2 * Math.acos(Math.min(1, rel.w)), keep = this.sys.box.on ? 0 : ang > 1e-5 ? STEADY * Math.tanh(ang / STEADY) / ang : 1; this.pose.copy(this._b.identity().slerp(rel, keep)).multiply(this.shown);
    if (this.sleepAt && now > this.sleepAt) this.#rest();
    if (!this.locked && A.shownControls) {
      if (this.sys.interaction.over(this.win.el) || A.popKind || !A.playing) this.showT = now;
      if (now - this.showT > SHOW_MS) A.controls(false);
    } else if (!this.locked && this.sys.interaction.over(this.win.el)) { A.controls(true); this.showT = now; }
    if ((this.paintT -= dt) > 0) return; this.paintT = .2; this.#colors();
    // A sala fica toda na penumbra, com um fio da cor do vídeo; a luz mais forte fica logo atrás da tela.
    const [l, r] = this.#light(.2), int = c => c.map(v => Math.round(clamp(v, 0, 255))).join(), avg = l.map((v, i) => (v + r[i]) / 2);
    document.getElementById('dim').style.background = `rgb(${int(avg.map((v, i) => [4, 5, 10][i] + v * .07))})`;
    this.glow.style.background = `radial-gradient(closest-side, rgba(${int(l)}, .34), rgba(${int(l)}, .13) 52%, transparent) 0 0 / 74% 100% no-repeat, radial-gradient(closest-side, rgba(${int(r)}, .34), rgba(${int(r)}, .13) 52%, transparent) 100% 0 / 74% 100% no-repeat`;
  }
}

/** Cor média de um lado do quadro, puxada para as partes vivas e clareada: é a luz que a tela joga na parede. */
function tint(d, x0, x1) {
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = 0; y < 9; y++) for (let x = x0; x < x1; x++) { const i = (y * 16 + x) * 4, hi = Math.max(d[i], d[i + 1], d[i + 2]), sat = hi - Math.min(d[i], d[i + 1], d[i + 2]), w = .15 + hi / 255 + sat / 128; r += d[i] * w; g += d[i + 1] * w; b += d[i + 2] * w; n += w; }
  const c = [r / n, g / n, b / n], top = Math.max(...c, 1), k = Math.min(3, Math.max(1, 190 / top)) * .75 + .25; return c.map(v => v * k);
}
