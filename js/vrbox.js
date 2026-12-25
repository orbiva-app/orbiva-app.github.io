/**
 * vrbox.js: usa o iPhone dentro de um óculos de lentes (VR Box, Cardboard e parecidos).
 *
 *   dois olhos    o mundo é desenhado duas vezes, com 6 cm de distância, e curvado para compensar a lente (lens.js)
 *   sala          a imagem da câmera vira uma tela larga à frente; o que falta nas bordas é preenchido com um borrão dela
 *   janelas       o olho direito vê um gêmeo de cada painel (twin.js)
 *   avisos        tudo o que ficava preso à tela vai para um quadro que flutua e acompanha a cabeça com folga
 *   mãos          a câmera ultra-angular entra no lugar da normal: vê as mãos em quase toda a vista (main.js, lens)
 *   controle      mãos; sem elas, a mira no centro do olhar clica quando fica parada. Controles Bluetooth também clicam.
 *                 A tela do celular não responde a toque nenhum: tudo se faz aqui dentro
 *   sair          botão do VR Box na barra; com o celular fora do óculos, deixá-lo em pé por alguns segundos.
 *                 No Android a tela fica travada de lado: ali quem sai é o Voltar do celular
 */
import * as THREE from 'three';
import { h, icon, iconButton, segmented, toggle, findScroller } from './window-manager.js';
import { Lessons } from './hand-tracking.js';
import { Stage, StageObject } from './stage.js';
import { bend, unbend, IPD_M, K1, K2 } from './lens.js';
import { art } from './app-icons.js';
import { openSheet } from './apps.js';
import { place } from './install.js';
import { ANDROID, TIPS, landscape } from './device.js';
import { wrapPi } from './gyroscope.js';

const { clamp, smoothstep } = THREE.MathUtils;
const PT_MM = 6.04;                                   // pontos por milímetro na tela dos iPhones
const LENS_MM = 40;                                   // da lente até a tela
const NEAR = .04, FAR = 420, EDGE = 1.2;              // EDGE: até onde vale desenhar, em tangente (50°)
const BOARD = { dist: 1.12, wide: 1.32 };             // quadro de avisos: distância em metros e largura em radianos
const HUD = ['#hud', '#arena-hud', '#scan-hud', '#sheets', '#tour', '#toasts', '#cine-tip', '#cine-sheet', '.voice-chip', '#dream'];
const SETTLE_S = 7;                                   // tempo para encaixar o celular antes de começar
const HANDS_REST_MS = 1600;
const UPRIGHT_S = 6, WAIT_S = 30;                     // celular em pé até sair sozinho: depois de usar e antes de começar
export const BOX_DEFAULTS = { boxIpd: 63, boxZoom: 1, boxLens: 1, boxPlace: 'vr', boxGaze: true, boxWide: true, wideFov: 104, boxVoice: false };

/** A mira do olhar se passa por uma mão que só tem cursor. */
const gazeHand = () => ({ side: 'gaze', gaze: true, visible: false, alpha: 0, cursor: { x: 0, y: 0 }, events: [], hold: 0, hot: false, snap: null, snapX: 0, snapY: 0, ping: 0, hitDist: 1.4, pointing: true, pinching: false, strength: 0, palmProgress: 0 });

const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _n = new THREE.Vector3(), _q = new THREE.Vector3(), _i = new THREE.Matrix4(), _a = new THREE.Quaternion();

export class VrBox {
  constructor(sys) {
    this.sys = sys; this.on = false; this.dark = 0; this.darkGoal = 0; this.gaze = gazeHand(); this.t = 0; this.id = 'vrbox';
    this.eyes = [-1, 1].map(side => ({ side, cx: 0, f: 1, curve: 0, root: null, mat: new THREE.Matrix4(), inv: new THREE.Matrix4(), b: [0, 0, 0, 0] }));
    this.cam = new THREE.PerspectiveCamera(); this.cam.matrixAutoUpdate = this.cam.matrixWorldAutoUpdate = false;
    addEventListener('keydown', e => this.#key(e, true), true); addEventListener('keyup', e => this.#key(e, false), true);
  }
  get full() { return this._full; }
  /** O que o desenho das mãos precisa saber dos dois olhos. */
  get lens() { return { eyes: this.eyes, W: this._full.W, H: this._full.H, far: this.far, flat: this.mr, spot: (P, o, n) => this.spot(P, o, n) }; }

  /* ---- medidas ---- */
  /** Troca o tamanho da vista pelo de um olho. Chamado sempre que a tela muda. */
  view(v) {
    const { settings: s } = this.sys, W = v.W, H = v.H, f = LENS_MM * PT_MM * s.boxZoom, half = W / 2, cx = clamp(half - s.boxIpd * PT_MM / 2, half * .34, half * .72);
    this._full = { W, H }; this.turned = H > W; this.f = f;
    Object.assign(v, { W: 2 * cx, H, f, portrait: false, inset: 0, top: 0, tight: false, sight: { W: 1.2 * f, H: .95 * f } });
    this.eyes.forEach((E, n) => {
      Object.assign(E, { cx: n ? half - cx : cx, f, curve: s.boxLens }); const lim = p => Math.min(EDGE, p * unbend(p * p, s.boxLens));
      E.b = [-lim(E.cx / f), lim((half - E.cx) / f), -lim(H / 2 / f), lim(H / 2 / f)];
    });
    if (this.board) { this.board.style.width = W + 'px'; this.board.style.height = H + 'px'; }
    if (this.wait) this.wait.hidden = !this.turned; this.sys.stage.setSize(v.W, H); this.boardStage?.setSize(v.W, H);
  }
  /** Tamanho das partículas do mundo, na densidade em que cada olho é desenhado. */
  points(dpr) { const { b } = this.eyes[0]; return this._full.W / 2 * dpr / (b[1] - b[0]) / 738; }
  /** Refaz as texturas quando a nitidez ou o tamanho mudam. */
  size(dpr) {
    if (!this.warp) this.#warp(); const { W, H } = this._full, w = Math.floor(W * dpr), hh = Math.floor(H * dpr), u = this.warp.uniforms;
    if (this.shot?.image.width !== w || this.shot?.image.height !== hh) { this.shot?.dispose(); this.shot = new THREE.FramebufferTexture(w, hh); this.shot.minFilter = this.shot.magFilter = THREE.LinearFilter; u.tS.value = this.shot; }
    const [L, R] = this.eyes; u.uSize.value.set(w, hh); u.uF.value = this.f * dpr; u.uC.value.set(L.cx * dpr, W / 2 * dpr + R.cx * dpr); u.uL.value.fromArray(L.b); u.uR.value.fromArray(R.b); u.uK.value = L.curve;
  }
  #warp() {
    this.warp = new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false, toneMapped: false,
      uniforms: { tS: { value: null }, tV: { value: null }, tM: { value: null }, uSize: { value: new THREE.Vector2(1, 1) }, uC: { value: new THREE.Vector2() }, uL: { value: new THREE.Vector4() }, uR: { value: new THREE.Vector4() }, uF: { value: 1 }, uK: { value: 0 }, uMR: { value: 0 }, uCam: { value: new THREE.Vector2(1, 1) }, uTurn: { value: new THREE.Matrix3() }, uShift: { value: 0 }, uLit: { value: 1 }, uDark: { value: 0 } },
      vertexShader: 'void main(){ gl_Position = vec4(position.xy, 0., 1.); }',
      fragmentShader: /* glsl */`
        uniform sampler2D tS, tV, tM; uniform vec2 uSize, uC, uCam; uniform vec4 uL, uR; uniform mat3 uTurn; uniform float uF, uK, uMR, uShift, uLit, uDark;
        void main() {
          bool right = gl_FragCoord.x > uSize.x * .5; vec4 b = right ? uR : uL;
          vec2 p = (gl_FragCoord.xy - vec2(right ? uC.y : uC.x, uSize.y * .5)) / uF; float r = dot(p, p);
          vec2 q = p * (1. + uK * (${K1.toFixed(3)} * r + ${K2.toFixed(3)} * r * r));                       // direção real que o olho vê neste ponto
          vec2 d = min(q - b.xz, b.yw - q); float rim = smoothstep(0., .10, min(d.x, d.y));
          vec2 s = clamp((q - b.xz) / (b.yw - b.xz), .001, .999); vec4 c = texture2D(tS, vec2(s.x * .5 + (right ? .5 : 0.), s.y));
          vec3 o = c.rgb;
          if (uMR > .5) {
            vec3 w = uTurn * vec3(q + vec2(right ? uShift : -uShift, 0.), -1.);                 // a imagem chega atrasada: gira de volta para onde a cabeça aponta agora
            vec2 e = w.xy / max(-w.z, .05), uv = .5 + e / uCam, g = abs(uv - .5) - .5;
            vec3 blur = texture2D(tM, uv).rgb * .62 * exp(-1.9 * length(max(g, 0.) * uCam)), sharp = texture2D(tV, clamp(uv, 0., 1.)).rgb;
            o += mix(blur, sharp, smoothstep(0., -.035, max(g.x, g.y))) * uLit * (1. - c.a);
          }
          gl_FragColor = vec4(o * rim * (1. - uDark), 1.);
        }`,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.warp); quad.frustumCulled = false; this.flatScene = new THREE.Scene(); this.flatScene.add(quad); this.flatCam = new THREE.Camera();
  }

  /* ---- entrar e sair ---- */
  open() { if (this.on) return this.tune(); this.setup(); }
  setup() {
    const { sys } = this, S = sys.settings; this.sheet?.close(); const close = () => { this.sheet?.close(); this.sheet = null; };
    const step = (n, t, d) => h('li', {}, h('b', { text: n }), h('span', {}, t, h('small', { text: d })));
    const where = segmented([['vr', 'Mundo virtual'], ['mr', 'Minha sala']], S.boxPlace, v => { if (v === 'mr' && !sys.state.camera) { sys.toast('Sem câmera', 'A câmera não foi liberada. Use o mundo virtual.', 'camera'); where.setValue('vr'); return; } sys.set('boxPlace', v); });
    if (S.boxPlace === 'mr' && !sys.state.camera) where.setValue('vr');
    const bars = ['safari', 'chrome'].includes(place()), qt = sys.apps.questub; qt.prepare(); import('./voice.js').then(m => { this.voice = m.Voice; }, () => {});
    const talk = !!(window.SpeechRecognition || window.webkitSpeechRecognition), shut = () => { close(); if (!this.on) qt.rest(); };
    this.sheet = openSheet(h('div', { class: 'sheet-card box-card', role: 'dialog', 'aria-label': 'Modo VR Box' },
      h('header', {}, h('span', { class: 'app-ic g-blue', html: art('vrbox') }), h('h2', { text: 'Modo VR Box' }), iconButton('close', 'Fechar', shut)),
      h('ol', { class: 'box-steps' }, step('1', 'Abra a tampa da frente do óculos', 'A câmera precisa ver as suas mãos'), step('2', 'Vire o celular de lado', TIPS.rotate), step('3', 'Encaixe com o risco no meio', `Você tem ${SETTLE_S} segundos depois de começar`)),
      h('div', { class: 'box-rows' },
        h('div', { class: 'box-row' }, h('span', { text: 'Ver' }), where),
        h('div', { class: 'box-row' }, h('span', {}, 'Clicar com o olhar', h('small', { text: 'Quando não houver mãos à vista' })), toggle(S.boxGaze, 'Clicar com o olhar', v => sys.set('boxGaze', v))),
        talk ? h('div', { class: 'box-row' }, h('span', {}, 'Usar comando de voz', h('small', { text: 'O celular pede a permissão agora: lá dentro não dá' })), toggle(S.boxVoice, 'Usar comando de voz', v => sys.set('boxVoice', v))) : null,
        !qt.api.key ? h('div', { class: 'box-row' }, h('span', {}, 'YouTube sem chave', h('small', { text: 'Colar a chave aqui fora é bem mais rápido' })), h('button', { class: 'btn', text: 'Conectar', on: { click: () => { shut(); qt.setup(); } } })) : null),
      bars ? h('p', { class: 'box-note', text: 'Pelo ícone na Tela de Início a imagem ocupa a tela toda. Aqui no navegador, a barra corta um pedaço.' }) : null,
      h('button', { class: 'btn primary big', text: 'Começar', on: { click: () => { qt.unlock(); if (S.boxVoice && talk) this.voice?.allow(); close(); this.start(); } } })));         // último toque: libera o som e a voz para o resto da sessão
  }

  start() {
    const { sys } = this; if (this.on) return; const { settings: S } = sys;
    if (sys.arena) sys.arena.exit(); sys.setTheater(null); sys.keyboard.close(); sys.nativeInput.close(false); sys.gate?.done(false); sys.gate = null; sys.handRenderer.portal(null); sys.worldCanvas.style.clipPath = '';
    landscape(true).then(() => { if (!this.on) landscape(false); });      // tem que partir do toque
    if (ANDROID) document.addEventListener('fullscreenchange', this.onFull ??= () => { if (this.on && !document.fullscreenElement) this.exit(); });
    this.on = true; this.level = false; this.up = 0; Lessons.use(true); this.since = performance.now(); this.settled = false; this.last = -1; this.dark = 1; this.darkGoal = 0; this.was = { mode: sys.state.mode, smooth: sys.gyro.smoothing, dock: sys.dock.isOpen };
    document.documentElement.classList.add('box');
    // Olho direito e quadro de avisos. Ficam depois dos originais: quem procura por id acha sempre o original.
    const pane = id => { const e = h('div', { id, class: 'box-pane', 'aria-hidden': 'true' }); document.body.append(e); return e; };
    this.panes = { right: pane('spatial-r'), left: pane('flat-l'), flat: pane('flat-r') }; this.eyes[0].root = sys.stage.root; this.eyes[1].root = this.panes.right;
    this.board = h('div', { id: 'board' }); this.homes = [];
    for (const q of HUD) for (const el of document.querySelectorAll(q)) if (el.parentNode === document.body) this.#adopt(el);
    this.boardStage = new Stage(this.panes.left); this.boardScene = new THREE.Scene(); this.boardObj = new StageObject(this.board); this.board.style.pointerEvents = 'none'; this.boardScene.add(this.boardObj);
    this.boardEyes = [{ ...this.eyes[0], root: this.panes.left }, { ...this.eyes[1], root: this.panes.flat }]; this.bYaw = sys.gyro.yaw; this.bPitch = clamp(sys.gyro.pitch, -.6, .6);
    sys.stage.frames = f => (f.id === 'qt-yt' ? sys.apps.questub.second() : null);
    this.#guard(); this.video = new THREE.VideoTexture(sys.video); this.video.colorSpace = THREE.NoColorSpace; const c = this.tiny = Object.assign(document.createElement('canvas'), { width: 9, height: 6 }), mid = this.mid = Object.assign(document.createElement('canvas'), { width: 64, height: 36 }); this.pen = c.getContext('2d', { alpha: false }); this.penMid = mid.getContext('2d', { alpha: false });
    this.blur = new THREE.CanvasTexture(c); this.blur.wrapS = this.blur.wrapT = THREE.MirroredRepeatWrapping; this.blur.minFilter = this.blur.magFilter = THREE.LinearFilter; this.blur.generateMipmaps = false;
    if (!this.warp) this.#warp(); this.warp.uniforms.tV.value = this.video; this.warp.uniforms.tM.value = this.blur;
    sys.gyro.smoothing = .12; sys.gyro.ahead = 26; sys.refit(); sys.setMode(S.boxPlace === 'mr' && sys.state.camera ? 'mr' : 'vr', { instant: true, silent: true }); this.mr = sys.state.mode === 'mr'; if (S.boxWide) sys.lens(true);
    this.msg = h('div', { class: 'box-msg', role: 'status' }, h('b'), h('span')); this.board.append(this.msg); sys.dock.hide(); sys.sound.play('toVR');
  }
  #adopt(el) { const mark = document.createComment(''); el.replaceWith(mark); this.board.append(el); this.homes.push([el, mark]); }

  exit(quiet) {
    if (!this.on) return; const { sys } = this; this.on = false; document.documentElement.classList.remove('box'); landscape(false); if (this.onFull) document.removeEventListener('fullscreenchange', this.onFull); Lessons.use(false); sys.lens(false);
    sys.stage.single(); this.boardStage.single(); for (const [el, mark] of this.homes) mark.replaceWith(el); this.homes = [];
    for (const p of Object.values(this.panes)) p.remove(); this.guard.remove(); this.wait = null; this.msg?.remove(); this.boardScene = this.boardStage = this.board = null;
    sys.wm.get('vrbox')?.close(); this.#grid(false); this.gaze.visible = false; this.gaze.alpha = 0; sys.interaction.drop('gaze');
    this.video.dispose(); this.blur.dispose(); this.shot?.dispose(); this.shot = null; this.warp.uniforms.tS.value = null;
    sys.renderer.setScissorTest(false); sys.view.sight = null; sys.gyro.smoothing = this.was.smooth; sys.gyro.ahead = 0; sys.refit(); sys.renderer.setViewport(0, 0, sys.view.W, sys.view.H);
    if (sys.arena) sys.arena.pause(); sys.setMode(sys.state.mode, { instant: true, silent: true }); if (!sys.arena) sys.dock.summon(); sys.sound.play('toMR'); if (!quiet) sys.toast('Modo VR Box desligado', '', 'vr');
  }

  /** A tela do celular não responde ao dedo: um esbarrão ao encaixar não clica em nada. Só mostra, sem agir, como sair. */
  #guard() {
    const { sys } = this; let last = -1e9; this.upT = h('b'); this.upS = h('small');
    this.wait = h('div', { class: 'box-turn', hidden: true }, h('span', { html: icon('rotate') }), this.upT, this.upS);
    this.guard = h('div', { id: 'box-guard' }, h('i', { class: 'box-line' }), this.wait); document.body.append(this.guard);
    const deaf = e => {
      e.preventDefault(); e.stopPropagation(); if (e.type !== 'pointerdown') return; sys.sound.resume(); const now = performance.now();
      if (this.settled && !this.turned && now - last > 9000) { last = now; sys.hint('A tela não responde a toques aqui. Use as mãos ou o olhar. ' + TIPS.leave, 4600); }
    };
    for (const t of ['pointerdown', 'pointerup', 'click', 'touchstart', 'touchend']) this.guard.addEventListener(t, deaf, { passive: false });
  }
  /** Celular em pé está fora do óculos: depois de uma contagem, o modo desliga sozinho. */
  #upright(dt) {
    if (!this.turned) { this.level = true; this.up = 0; return; }
    this.up += dt; const left = Math.ceil((this.level ? UPRIGHT_S : WAIT_S) - this.up), count = this.level || left <= 8; if (left === this.upLast) return; this.upLast = left;
    this.upT.textContent = this.level ? `Saindo do VR Box em ${Math.max(0, left)}` : 'Vire o celular de lado';
    this.upS.textContent = this.level ? 'Para continuar, deixe o celular de lado.' : `${TIPS.stuck}${count ? ` Saindo em ${Math.max(0, left)}.` : ''}`;
    if (count && left > 0) this.sys.sound.play('tick'); if (left <= 0) setTimeout(() => this.exit());
  }

  /* ---- mira do olhar ---- */
  /** Tecla ou controle Bluetooth: aperta e solta no centro do olhar. */
  press(on) {
    const g = this.gaze, { sys } = this; if (!this.on || on === !!this.held) return; this.held = on; this.tapT = performance.now();
    const el = sys.interaction.ptr.gaze.hover;
    if (sys.state.gameCapture) {
      if (on && el) { el.click(); sys.sound.play('click'); this.ate = true; return; } if (!on && this.ate) { this.ate = false; return; }
      const p = this.pad ??= { id: 'gaze', source: 'touch', button: 0, ray: new THREE.Ray() }; p.x = p.sx = g.cursor.x; p.y = p.sy = g.cursor.y; sys.rayFrom(p.x, p.y, p.ray); on ? sys.worldApp?.down?.(p) : sys.worldApp?.up?.(p); return;
    }
    g.pinching = on; g.strength = on ? 1 : 0; if (on) g.visible = true; g.events.push(on ? 'pinchstart' : 'pinchend');
  }
  #key(e, down) {
    if (!this.on || e.target.tagName === 'INPUT') return;
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'MediaPlayPause') { e.preventDefault(); e.stopPropagation(); if (!e.repeat && this.settled) this.press(down); }
    else if (e.key === 'Escape' && down) { e.preventDefault(); e.stopPropagation(); this.sys.arena ? this.sys.arena.pause() : this.sys.toggleMenu(); }
  }
  /** Controle Bluetooth: A clica, B abre o menu, Start recentra e a alavanca rola a lista. */
  #pads(dt) {
    let a = false, b = false, s = false, y = 0; for (const p of navigator.getGamepads?.() || []) if (p?.connected) { a ||= !!(p.buttons[0]?.pressed || p.buttons[7]?.pressed); b ||= !!p.buttons[1]?.pressed; s ||= !!p.buttons[9]?.pressed; for (const i of [1, 3]) if (Math.abs(p.axes[i] || 0) > .25) y = p.axes[i]; }
    if (a !== !!this._a) { this._a = a; this.press(a); } if (b && !this._b) this.sys.arena ? this.sys.arena.pause() : this.sys.toggleMenu(); this._b = b; if (s && !this._s) this.sys.recenter(); this._s = s;
    if (y) { const el = this.sys.interaction.ptr.gaze.over, r = el && findScroller(el, false); if (r) r.el.scrollTop += y * 900 * dt; }
  }
  #look(dt, now) {
    const { sys } = this, g = this.gaze, { view } = sys, hands = sys.hands.hands.some(x => x.visible); if (hands) this.handT = now;
    const rest = now - (this.handT || -1e9) > HANDS_REST_MS, on = this.settled && !this.turned && (this.held || ((rest || sys.state.gameCapture) && (sys.settings.boxGaze || now - (this.tapT || -1e9) < 9000))) && (!sys.state.gameCapture || !!sys.interaction.ptr.gaze.hover || this.#nearHud());
    if (on !== g.visible) { g.visible = on; if (!on) g.events.push('vanish'); }
    g.alpha += ((on ? 1 : 0) - g.alpha) * Math.min(1, dt * 9); g.cursor.x = view.W / 2; g.cursor.y = view.H / 2;
    if (!on) return;
    // Olhar para a borda de uma lista faz ela rolar.
    const p = sys.interaction.ptr.gaze, r = p.over && findScroller(p.over, false); this.rollT = r ? this.rollT || 0 : 0; if (!r) return;
    const box = r.el.getBoundingClientRect(), at = this.screen(g.cursor.x, g.cursor.y, r.el), k = (at.y - box.top) / (box.height || 1), v = k > .86 ? smoothstep(k, .86, 1) : k < .12 ? -smoothstep(1 - k, .88, 1) : 0;
    this.rollT = v ? this.rollT + dt : 0; if (this.rollT > .5) r.el.scrollTop += v * 420 * dt;
  }
  /** Num jogo, a mira só aparece perto dos botões do quadro. */
  #nearHud() { const p = this.hud(this.sys.view.W / 2, this.sys.view.H / 2), { W, H } = this._full; return p && Math.abs(p.x - W / 2) < W * .56 && Math.abs(p.y - H / 2) < H * .6 && (p.x < W * .2 || p.x > W * .8 || p.y < H * .16 || p.y > H * .84); }

  /* ---- geometria ---- */
  objectOf(el) { if (!el) return null; if (this.board?.contains(el)) return this.boardObj; const { wm, dock, keyboard } = this.sys; for (const p of [dock.panel, keyboard.panel, ...wm.list.map(w => w.panel)]) if (p.el.contains(el)) return p.object; return null; }
  /** Ponto do painel sob (x, y) da vista: { P no espaço da cabeça, u, v em pixels do painel }. */
  #plane(o, x, y) {
    const { sys } = this, r = sys.rayFrom(x, y), M = o.matrixWorld; _n.set(0, 0, 1).transformDirection(M); _v.setFromMatrixPosition(M); const k = r.direction.dot(_n); if (Math.abs(k) < 1e-4) return null;
    const t = _v.sub(r.origin).dot(_n) / k; if (t < .05) return null; _w.copy(r.origin).addScaledVector(r.direction, t); _q.copy(_w).applyMatrix4(_i.copy(M).invert());
    return { P: _w.clone().applyMatrix4(sys.camera.matrixWorldInverse), u: _q.x + (o.w || o.element.offsetWidth) / 2, v: (o.h || o.element.offsetHeight) / 2 - _q.y };
  }
  /** Onde um ponto do espaço da cabeça aparece na metade n da tela, passando pela inclinação do painel o. */
  spot(P, o, n) {
    const E = this.eyes[n], s = E.side * IPD_M / 2, z = Math.max(.02, -P.z), x = (P.x - s) / z, y = -P.y / z, M = o?.fits?.[n];
    if (M) return { x: M[0] * x + M[1] * y + M[4], y: M[2] * x + M[3] * y + M[5] }; const k = bend(Math.hypot(x, y), E.curve); return { x: x * k, y: y * k };
  }
  /** Da vista para os pixels da tela, como getBoundingClientRect os mede no olho esquerdo. el: painel em que o ponto está. */
  screen(x, y, el) { const o = this.objectOf(el) || this.boardObj, hit = this.#plane(o, x, y); if (!hit) return { x: -1e4, y: -1e4 }; const s = this.spot(hit.P, o, 0), E = this.eyes[0]; return { x: E.cx + s.x * E.f, y: this._full.H / 2 + s.y * E.f }; }
  /** Da vista para os pixels do quadro de avisos. */
  hud(x, y) { const p = this.#plane(this.boardObj, x, y); return p ? { x: p.u, y: p.v } : { x: -1e4, y: -1e4 }; }

  /* ---- a cada quadro ---- */
  /** Antes da interação: poses dos olhos, quadro de avisos e mira do olhar. */
  update(dt, now) {
    const { sys } = this, { camera, gyro } = sys; this.t += dt; this.dark += clamp(this.darkGoal - this.dark, -dt * 3.2, dt * 5); if (this.dark === this.darkGoal) { this.fadeDone?.(true); this.fadeDone = null; }
    for (const E of this.eyes) { E.mat.makeTranslation(E.side * IPD_M / 2, 0, 0).premultiply(camera.matrixWorld); E.inv.copy(E.mat).invert(); }
    this.boardEyes.forEach((B, n) => { const E = this.eyes[n]; B.cx = E.cx; B.f = E.f; B.curve = E.curve; });
    // O quadro espera parado, para dar tempo de olhar até os botões dele. Só vem para a frente depois de um tempo longe do olhar, ou se ele sair da vista.
    const open = !!document.querySelector('#sheets > *'), zy = open ? .62 : .76, zp = open ? .44 : .5, dy = wrapPi(gyro.yaw - this.bYaw), dp = clamp(gyro.pitch, -1.2, 1.2) - this.bPitch, k = 1 - Math.exp(-dt * 7), used = this.gaze.visible && this.board.contains(sys.interaction.ptr.gaze.hover);
    if (open && !this.sheetOpen) { this.bYaw = gyro.yaw; this.bPitch = clamp(gyro.pitch, -1, 1); } this.sheetOpen = open;
    if (Math.abs(dy) > zy) this.bYaw += (dy - Math.sign(dy) * zy) * k; if (Math.abs(dp) > zp) this.bPitch += (dp - Math.sign(dp) * zp) * k;
    this.away = !open && !used && (Math.abs(dy) > .3 || Math.abs(dp) > .24) ? (this.away || 0) + dt : 0; if (this.away > (sys.hands.enabled || !sys.settings.hands ? 2.2 : .45)) this.pull = true;      // escaneando, as instruções vão com o olhar
    if (this.pull) { this.bYaw += dy * k * .6; this.bPitch += dp * k * .6; if (used || open || Math.hypot(dy, dp) < .03) this.pull = false; }
    const o = this.boardObj, c = Math.cos(this.bPitch), D = BOARD.dist; o.position.set(-Math.sin(this.bYaw) * c, Math.sin(this.bPitch), -Math.cos(this.bYaw) * c).multiplyScalar(D).add(camera.position);
    o.rotation.set(this.bPitch, this.bYaw, 0, 'YXZ'); o.scale.setScalar(2 * D * Math.tan(BOARD.wide / 2) / this._full.W); o.updateMatrixWorld();
    if ((this.n = (this.n || 0) + 1) % 20 === 0) for (const el of document.querySelectorAll('body > .voice-chip, body > #dream')) this.#adopt(el);
    this.#upright(dt); if (!this.settled) this.#settling(now); this.#pads(dt); this.#look(dt, now);
  }
  #settling(now) {
    if (this.turned) { this.since = now; return; } const left = Math.ceil(SETTLE_S - (now - this.since) / 1000), { sys } = this;
    if (left !== this.last) { this.last = left; if (left > 0) { this.msg.classList.add('show'); this.msg.firstChild.textContent = 'Encaixe o celular no óculos'; this.msg.lastChild.textContent = `Olhe para a frente. Começa em ${left}`; if (left < 4) sys.sound.play('tick'); } }
    if (left > 0) return; this.settled = true; this.msg.classList.remove('show'); sys.recenter(true); this.bYaw = sys.front || 0; this.bPitch = clamp(sys.gyro.pitch, -1, 1); if (!sys.state.theater) sys.dock.summon(); sys.sound.play('menuOpen');
    setTimeout(() => this.on && sys.hint(sys.settings.hands && sys.state.camera ? 'Pince com a mão ou deixe a mira parada num botão' : 'Deixe a mira parada num botão para clicar', 5200), 900);
  }
  /** Depois da interação: a mira fica na profundidade exata do que ela toca, senão o olho a vê dobrada. */
  aim() {
    const { sys } = this;
    for (const p of Object.values(sys.interaction.ptr)) {
      const g = p.hand; if (!g?.visible) continue; const o = p.over?.isConnected ? this.objectOf(p.over) : null; g.hitObj = o; if (!o) continue;
      const hit = this.#plane(o, g.cursor.x + g.snapX, g.cursor.y + g.snapY); if (hit) { g.hitDist = clamp(-hit.P.z, .2, 12); g.low = hit.v / (o.h || 1) > .74; }
    }
  }

  draw() {
    const { sys } = this, { renderer: R, camera, cinema } = sys, room = cinema.scene, scene = room || sys.scene, { W, H } = this._full, half = W / 2, cam = this.cam, u = this.warp.uniforms;
    this.boardStage.render(this.boardScene, camera, this.f, this.boardEyes);
    const hide = sys.stage.root.style.visibility; if (hide !== this._hide) { this._hide = hide; this.panes.right.style.visibility = hide; }
    const shadows = R.shadowMap.autoUpdate; R.setScissorTest(true);
    this.eyes.forEach((E, n) => {
      const [l, r, b, t] = E.b; cam.projectionMatrix.makePerspective(l * NEAR, r * NEAR, t * NEAR, b * NEAR, NEAR, FAR); cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert(); cam.near = NEAR; cam.far = FAR;
      cam.matrixWorld.copy(E.mat); if (room) cam.matrixWorld.premultiply(cinema.frame); cam.matrix.copy(cam.matrixWorld); if (room) cam.matrixWorldInverse.copy(cam.matrixWorld).invert(); else cam.matrixWorldInverse.copy(E.inv); cam.position.setFromMatrixPosition(cam.matrixWorld);
      R.setViewport(n * half, 0, half, H); R.setScissor(n * half, 0, half, H); R.render(scene, cam); R.shadowMap.autoUpdate = false;
    });
    R.shadowMap.autoUpdate = shadows; R.setScissorTest(false); R.setViewport(0, 0, W, H); R.copyFramebufferToTexture(this.shot);
    u.uMR.value = this.mr ? 1 : 0; u.uDark.value = this.dark;
    if (this.mr) {
      const v = sys.video, vw = v.videoWidth || 1280, vh = v.videoHeight || 720, t = 2 * Math.tan(sys.camFov * Math.PI / 360) / Math.max(vw, vh), shot = sys.hands.head.at(sys.hands.engine.cap, _a);
      if (shot && shot.angleTo(sys.gyro.smooth) < .6) u.uTurn.value.setFromMatrix4(_i.makeRotationFromQuaternion(shot.invert().multiply(sys.gyro.smooth))); else u.uTurn.value.identity(); u.uCam.value.set(vw * t, vh * t); u.uShift.value = IPD_M / 2 / this.far; u.uLit.value = sys.settings.ptBright;
      if (this.n % 6 === 0 && v.readyState > 1) { this.penMid.drawImage(v, 0, 0, 64, 36); this.pen.drawImage(this.mid, 0, 0, 9, 6); this.blur.needsUpdate = true; }
    }
    R.render(this.flatScene, this.flatCam);
  }
  /** Distância em que a imagem plana da sala aparece: um pouco à frente das janelas, para a mão filmada não brigar com elas. */
  get far() { return this.sys.wm.R * .94; }

  /** Escurece (false) ou clareia (true) os dois olhos. No óculos, um corte seco incomoda. */
  fade(open) { this.fadeDone?.(false); this.darkGoal = open ? 0 : 1; return new Promise(r => { this.fadeDone = r; }); }
  async swap(fn) { if (!await this.fade(false)) return; fn(); this.mr = this.sys.state.mode === 'mr'; this.fade(true); }

  /* ---- ajustes, já dentro do óculos ---- */
  tune() {
    const { sys } = this, S = sys.settings, row = (t, d, c) => h('div', { class: 'set-row' }, h('div', {}, t, d ? h('small', { text: d }) : null), c);
    const step = (key, d, lo, hi, show, name) => { const out = h('output'), paint = () => { out.textContent = show(S[key]); }, go = k => { sys.set(key, Math.round(clamp(S[key] + k * d, lo, hi) * 100) / 100); paint(); sys.refit(); this.#grid(true); }; paint(); return h('div', { class: 'stepper' }, iconButton('minus', `Diminuir: ${name}`, () => go(-1)), out, iconButton('plus', `Aumentar: ${name}`, () => go(1))); };
    sys.wm.open({
      id: 'vrbox', title: 'Modo VR Box', size: () => ({ w: 760, h: 540 }), onClose: () => this.#grid(false),
      content: h('div', { class: 'panel grow', style: { display: 'flex', 'flex-direction': 'column' } }, h('div', { class: 'win-head' }, h('h2', { text: 'Ajustar o VR Box' })),
        h('div', { class: 'set-body scroll', style: { flex: 1 } },
          row('Distância entre as imagens', 'Se você vê tudo dobrado, mexa aqui.', step('boxIpd', 1, 54, 74, v => `${v} mm`, 'distância entre as imagens')),
          row('Tamanho da imagem', 'Maior aproxima, menor mostra mais.', step('boxZoom', .05, .7, 1.5, v => `${Math.round(v * 100)}%`, 'tamanho da imagem')),
          row('Correção da lente', 'Mude até as linhas da grade ficarem retas.', step('boxLens', .1, 0, 2, v => `${Math.round(v * 100)}%`, 'correção da lente')),
          row('Clicar com o olhar', 'Mira parada num botão clica sozinha.', toggle(S.boxGaze, 'Clicar com o olhar', v => sys.set('boxGaze', v))),
          sys.state.camera ? row('Câmera ampla', sys.noWide ? 'Este aparelho não tem, ou não liberou, a câmera 0,5×.' : 'Vê as mãos em quase toda a vista. No escuro, a normal enxerga melhor.', toggle(S.boxWide && !sys.noWide, 'Câmera ampla', v => { sys.set('boxWide', v); sys.lens(v); })) : null,
          h('div', { class: 'box-ends' }, h('button', { class: 'btn', text: 'Trazer para a frente', on: { click: () => sys.recenter() } }), h('button', { class: 'btn', text: 'Voltar ao padrão', on: { click: () => { for (const k of ['boxIpd', 'boxZoom', 'boxLens']) sys.set(k, BOX_DEFAULTS[k]); sys.refit(); sys.wm.get('vrbox').close(); this.tune(); } } }), h('button', { class: 'btn danger', text: 'Sair do VR Box', on: { click: () => this.exit() } })))),
    });
  }
  /** Grade reta atrás da janela, para acertar a lente. Some sozinha. */
  #grid(on) {
    clearTimeout(this.gridT); if (!on) { if (this.lines) { this.lines.removeFromParent(); this.lines.geometry.dispose(); this.lines.material.dispose(); this.lines = null; } return; }
    if (!this.lines) { const P = []; for (let i = -10; i <= 10; i++) P.push(-10, i, 0, 10, i, 0, i, -10, 0, i, 10, 0); const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); this.lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x9fe0ff, transparent: true, opacity: .8, depthTest: false })); this.lines.renderOrder = 50; this.lines.scale.setScalar(.45); this.sys.scene.add(this.lines); }
    const { camera, wm } = this.sys; this.lines.rotation.set(0, wm.baseYaw, 0); this.lines.position.set(-Math.sin(wm.baseYaw) * 3, 0, -Math.cos(wm.baseYaw) * 3).add(camera.position); this.gridT = setTimeout(() => this.#grid(false), 6000);
  }
}
