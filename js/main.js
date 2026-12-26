/**
 * main.js: inicialização no iPhone e no Android, estado global e loop principal.
 *
 * Camadas, do fundo para a frente:
 *   vídeo da câmera → WebGL do mundo → escurecimento → CSS3D (janelas) → WebGL das mãos → HUD 2D
 * Todas usam a mesma distância focal em pixels (view.f), então ficam alinhadas entre si.
 */
import * as THREE from 'three';
import { Stage } from './stage.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { SoundFX } from './sound-fx.js';
import { GyroscopeController, wrapPi } from './gyroscope.js';
import { HandTracker, HandRenderer } from './hand-tracking.js';
import { WindowManager, InteractionManager, SpatialPanel, PX, h, icon } from './window-manager.js';
import { art } from './app-icons.js';
import { Gate } from './gate.js';
import { Install } from './install.js';
import { ANDROID, APP, TIPS, goFull, on as heard, send } from './device.js';
import { NativeInput, VirtualKeyboard } from './virtual-keyboard.js';
import { RoomSpace } from './space.js';
import { createApps } from './apps.js';
import { Tour, TOUR_VERSION } from './tour.js';
import { Cinema } from './cinema.js';
import { Cards } from './cards.js';
import { applySkin } from './skins.js';
import { VrBox, BOX_DEFAULTS } from './vrbox.js';

/** Apps que não encolhem o vídeo do Questub: ele mesmo, os que abrem por cima e os jogos, que o pausam. */
const FIT_MS = [500, 800, 1300, 2000];               // intervalos entre os ajustes da imagem da câmera
/** Um pedido à câmera pode nunca responder se o app sai da tela no meio dele. */
const soon = (p, ms = 2500) => Promise.race([p, new Promise((_, no) => setTimeout(no, ms, new Error('a câmera não respondeu')))]);
const STAYS = new Set(['questub', 'settings', 'library', 'worlds', 'themes', 'store', 'mode', 'vrbox', 'voice', 'jarvis', 'arena', 'saber', 'hoops', 'scan', 'ninja', 'invasion', 'boxing', 'bowling', 'darts', 'golf', 'drums', 'piano', 'clay', 'blocks', 'planets', 'aquarium', 'breathe', 'measure']);

const $ = id => document.getElementById(id);
const DEG = Math.PI / 180;
const { clamp } = THREE.MathUtils;
const damp = (a, b, l, dt) => a + (b - a) * (1 - Math.exp(-l * dt));

/** Campo de visão da câmera principal do iPhone no lado maior do vídeo 16:9. */
const CAMERA_FOV = 64;
const VIDEO = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } };
const DEFAULTS = {
  mode: 'mr', theme: 'sunset', volume: .8, ptBright: 1, smoothing: .5, cameraFov: CAMERA_FOV,
  eyeHeight: 1.6, hands: true, engine: 'auto', detail: 640, quality: 'auto', autoHide: true, dwell: false, tour: 0,
  world: 'home', handStyle: 'quest', sparks: true, ambience: .5, rain: .85, sway: .6, skin: 'meianoite', ...BOX_DEFAULTS,
};
/** Cores do anel do portal que leva a cada lugar. */
const GATE = { mr: [[.35, .75, 1], [.8, .95, 1]], home: [[1, .55, .15], [1, .85, .45]], space: [[.55, .3, 1], [.35, .7, 1]], sea: [[.1, .85, .8], [.4, 1, .75]], city: [[1, .25, .7], [.3, .75, 1]], snow: [[.6, .9, 1], [.35, 1, .7]], bed: [[1, .62, .28], [.45, .7, .95]] };
const PORTAL_S = .9;

/* ================================================================== ambiente */

const SKY_GLSL = /* glsl */`
  uniform float uNight, uTime; uniform vec3 uSun;
  float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float hash3(vec3 p) { p = fract(p * .3183 + .1); p *= 17.; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
  vec3 skyCol(vec3 d) {
    float e = abs(d.y);
    vec3 s = mix(vec3(1., .70, .46), vec3(.97, .48, .45), smoothstep(0., .13, e));
    s = mix(s, vec3(.62, .32, .56), smoothstep(.09, .30, e));
    s = mix(s, vec3(.20, .18, .46), smoothstep(.25, .60, e));
    s = mix(s, vec3(.06, .07, .23), smoothstep(.55, 1., e));
    vec3 n = mix(vec3(.17, .29, .49), vec3(.07, .12, .29), smoothstep(0., .24, e));
    n = mix(n, vec3(.015, .022, .075), smoothstep(.2, .85, e));
    float a = max(dot(vec3(d.x, e, d.z), uSun), 0.);
    s += vec3(1., .56, .26) * (pow(a, 7.) * .24 + pow(a, 60.) * .4);
    n += vec3(.45, .62, .95) * (pow(a, 24.) * .10 + pow(a, 300.) * .3);
    return mix(s, n, uNight);
  }`;

function ridge(x, seed) {                          // ruído 1D periódico para o contorno das montanhas
  let v = 0;
  for (let o = 0, a = .5, f = 3; o < 6; o++, a *= .52, f *= 2) v += a * Math.abs(Math.sin(x * f + seed * (o + 1.7)) * Math.cos(x * (f + 1) + seed * 2.1 * o));
  return v;
}

class HomeEnvironment {
  constructor() {
    this.group = new THREE.Group();
    this.sun = new THREE.Vector3(.36, .215, -1).normalize();
    this.u = { uNight: { value: 0 }, uTime: { value: 0 }, uSun: { value: this.sun } };
    this.nightGoal = 0;
    this.#sky(); this.#mountains(); this.#lake(); this.#platform(); this.#fireflies();
  }
  #mat(vertexShader, fragmentShader, extra = {}, uniforms = {}) {
    return new THREE.ShaderMaterial({ uniforms: { ...this.u, ...uniforms }, vertexShader, fragmentShader, ...extra });
  }
  #add(geo, mat, order = 0) {
    const m = new THREE.Mesh(geo, mat);
    m.renderOrder = order; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m);
    return m;
  }

  #sky() {
    this.#add(new THREE.SphereGeometry(190, 40, 24), this.#mat(
      'varying vec3 vD; void main(){ vD = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      SKY_GLSL + /* glsl */`
      varying vec3 vD;
      void main() {
        vec3 d = normalize(vD); vec3 c = skyCol(d); float e = abs(d.y);
        float a = max(dot(vec3(d.x, e, d.z), uSun), 0.);
        c = mix(c, mix(vec3(1., .95, .80), vec3(.93, .96, 1.), uNight), smoothstep(mix(.9978, .99925, uNight), mix(.9982, .99945, uNight), a));
        // Nuvens em faixas finas, alongadas na horizontal.
        float az = atan(d.x, -d.z);
        float cl = vnoise(vec2(az * 5. + uTime * .004, e * 42.)) * .6 + vnoise(vec2(az * 13., e * 95.)) * .4;
        cl = smoothstep(.56, .84, cl) * smoothstep(.04, .12, e) * smoothstep(.46, .2, e);
        c = mix(c, mix(vec3(1., .74, .62), vec3(.20, .30, .50), uNight), cl * mix(.5, .32, uNight));
        // Estrelas em uma grade 3D; cintilam devagar.
        vec3 g = d * 95.; vec3 id = floor(g); float r = hash3(id);
        float st = smoothstep(.34, .0, length(fract(g) - .5)) * step(.9925, r);
        st *= .55 + .45 * sin(uTime * (1. + r * 3.) + r * 90.);
        c += st * smoothstep(.12, .5, e) * mix(.4, 1.15, uNight) * step(0., d.y);
        c += (hash(gl_FragCoord.xy) - .5) / 160.;
        gl_FragColor = vec4(c, 1.);
      }`, { side: THREE.BackSide, depthWrite: false }), -10);
  }

  #mountains() {
    const faceted = this.#mat(
      'attribute vec3 aCol; varying vec3 vN, vW, vC; void main(){ vN = normal; vC = aCol; vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
      SKY_GLSL + /* glsl */`
      varying vec3 vN, vW, vC;                      // vC: neblina, altura relativa, tom
      void main() {
        vec3 d = normalize(vW - vec3(0., 1.6, 0.));
        float l = max(dot(normalize(vN), normalize(uSun + vec3(0., .35, 0.))), 0.);
        vec3 day = mix(vec3(.20, .12, .30), vec3(1., .56, .42), l * .85) * mix(.75, 1.15, vC.z);
        vec3 night = mix(vec3(.035, .055, .13), vec3(.24, .36, .60), l * .8) * mix(.75, 1.15, vC.z);
        vec3 c = mix(day, night, uNight);
        float fog = clamp(vC.x + (1. - vC.y) * .30, 0., 1.);
        gl_FragColor = vec4(mix(c, skyCol(vec3(d.x, .03, d.z)), fog), 1.);
      }`, { side: THREE.DoubleSide });

    const parts = [];
    const push = (geo, fog, hMin, hMax) => {
      geo = geo.index ? geo.toNonIndexed() : geo;
      geo.computeVertexNormals(); geo.deleteAttribute('uv');
      const p = geo.attributes.position, col = new Float32Array(p.count * 3);
      for (let i = 0; i < p.count; i++) {
        const tone = Math.abs(Math.sin(Math.floor(i / 3) * 12.9898) * 43758.5453) % 1;
        col.set([fog, clamp((p.getY(i) - hMin) / (hMax - hMin), 0, 1), tone], i * 3);
      }
      geo.setAttribute('aCol', new THREE.BufferAttribute(col, 3));
      parts.push(geo);
    };
    for (const [R, H, fog, seed, N] of [[165, 27, .50, 1.3, 170], [118, 14, .27, 4.1, 150], [78, 5.5, .08, 7.7, 120]]) {
      const rows = 4, pos = [], idx = [];
      for (let j = 0; j <= rows; j++) for (let i = 0; i < N; i++) {
        const a = i / N * Math.PI * 2, t = j / rows, peak = H * (.32 + ridge(a, seed) * 1.7);
        const jit = Math.sin(i * 7.13 + j * 3.7 + seed) * .5;
        const r = R - (1 - t) * H * .95 + (j && j < rows ? jit * H * .12 : 0);
        const aj = a + (j && j < rows ? jit * .4 * Math.PI * 2 / N : 0);
        pos.push(Math.sin(aj) * r, -.6 + peak * Math.pow(t, 1.25), Math.cos(aj) * r);
        if (j < rows) { const n = (i + 1) % N, o = j * N; idx.push(o + i, o + n, o + i + N, o + n, o + n + N, o + i + N); }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
      push(g, fog, -.6, H);
    }
    // Ilhotas com pinheiros estilizados.
    const rnd = (() => { let s = 7; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();
    for (const [a, R, S] of [[-.75, 19, 3.2], [.95, 24, 4.2], [2.1, 17, 2.8], [3.35, 26, 4.6], [-2.05, 21, 3.4], [.12, 40, 5.5]]) {
      const cx = Math.sin(a) * R, cz = -Math.cos(a) * R;
      const rock = new THREE.IcosahedronGeometry(S, 1); rock.scale(1, .22, 1); rock.translate(cx, -.7, cz); push(rock, .04, -1.2, .6);
      for (let i = 0; i < 9; i++) {
        const ta = rnd() * 6.28, tr = Math.sqrt(rnd()) * S * .66, hgt = 1.3 + rnd() * 1.9, y = -.55 + S * .13;
        for (let k = 0; k < 3; k++) {
          const cone = new THREE.ConeGeometry(hgt * (.30 - k * .07), hgt * .5, 6);
          cone.rotateY(rnd() * 3); cone.translate(cx + Math.cos(ta) * tr, y + hgt * (.28 + k * .27), cz + Math.sin(ta) * tr);
          push(cone, .03, -.6, 3.4);
        }
      }
    }
    const geo = mergeGeometries(parts);
    this.#add(geo, faceted);
    const mirror = this.#add(geo, faceted);          // o reflexo é a mesma malha invertida sob o lago
    mirror.scale.y = -1; mirror.position.y = -1.2; mirror.updateMatrix();
  }

  #lake() {
    const g = new THREE.CircleGeometry(170, 64); g.rotateX(-Math.PI / 2); g.translate(0, -.6, 0);
    this.#add(g, this.#mat(
      'varying vec3 vW; void main(){ vW = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      SKY_GLSL + /* glsl */`
      varying vec3 vW;
      void main() {
        vec3 d = normalize(vW - vec3(0., 1.6, 0.)); float dist = length(vW.xz);
        float f = pow(1. - abs(d.y), 5.);
        vec3 deep = mix(vec3(.13, .11, .27), vec3(.02, .045, .11), uNight);
        float rip = vnoise(vec2(vW.x * .5, vW.z * 2.4 + uTime * .35)) * .5 + vnoise(vec2(vW.x * 1.3 + uTime * .2, vW.z * 5.)) * .5;
        vec2 sd = normalize(uSun.xz); float line = max(dot(normalize(vW.xz), sd), 0.);
        float glit = pow(line, 160.) * smoothstep(.55, .8, rip) * smoothstep(3., 20., dist);
        vec3 c = mix(deep, skyCol(vec3(d.x, .06, d.z)), .22 + f * .5) + (rip - .5) * .045;
        c += mix(vec3(1., .72, .45), vec3(.6, .75, 1.), uNight) * glit * .85;
        gl_FragColor = vec4(c, clamp(mix(.80, .26, f) + glit, 0., 1.));
      }`, { transparent: true, depthWrite: false }), 1);
  }

  #platform() {
    const R = 4.6;
    const top = new THREE.CircleGeometry(R, 96); top.rotateX(-Math.PI / 2);
    this.#add(top, this.#mat(
      'varying vec3 vW; void main(){ vW = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      SKY_GLSL + /* glsl */`
      varying vec3 vW;
      float ln(float v, float w) { float a = abs(v); return smoothstep(w + fwidth(v) * 1.2, w, a); }
      void main() {
        vec3 d = normalize(vW - vec3(0., 1.6, 0.)); float r = length(vW.xz), a = atan(vW.x, vW.z);
        float fr = .10 + .90 * pow(1. - abs(d.y), 3.);
        vec3 refl = skyCol(normalize(vec3(d.x, -d.y + .02, d.z)));
        vec3 c = mix(vec3(.10, .095, .16), vec3(.035, .05, .09), uNight);
        c = mix(c, refl, fr * .62);
        float seg = fract(a / 6.28318 * 24. + .5) - .5;
        c *= 1. - .16 * ln(seg * r * .26, .004) * step(1.3, r);
        c *= 1. - .16 * ln(r - 2.45, .006);
        vec3 led = mix(vec3(1., .80, .62), vec3(.45, .80, 1.), uNight);
        float pulse = .75 + .25 * sin(uTime * .8 - r * 1.5);
        c += led * (ln(r - 1.3, .010) * .75 + ln(r - 4.28, .016) * 1.) * pulse;
        c += led * (exp(-abs(r - 1.3) * 9.) * .10 + exp(-abs(r - 4.28) * 6.) * .18);
        gl_FragColor = vec4(c, 1.);
      }`), 2);
    const glow = this.#mat('void main(){ gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      'uniform float uNight; void main(){ gl_FragColor = vec4(mix(vec3(1., .88, .74), vec3(.62, .88, 1.), uNight), 1.); }');
    const dark = this.#mat('varying vec3 vN; void main(){ vN = normal; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      'varying vec3 vN; uniform float uNight; uniform vec3 uSun; void main(){ float l = .45 + .55 * max(dot(normalize(vN), uSun), 0.) + .18 * vN.y; gl_FragColor = vec4(mix(vec3(.30, .25, .36), vec3(.10, .14, .23), uNight) * l, 1.); }');

    const lights = [], solids = [new THREE.CylinderGeometry(R, R * .9, .34, 96, 1, true).translate(0, -.17, 0)];
    lights.push(new THREE.TorusGeometry(R, .018, 6, 120).rotateX(Math.PI / 2));
    lights.push(new THREE.TorusGeometry(3.7, .026, 6, 120).rotateX(Math.PI / 2).translate(0, 5.4, 0));
    solids.push(new THREE.TorusGeometry(3.7, .085, 8, 120).rotateX(Math.PI / 2).translate(0, 5.5, 0));
    for (let i = 0; i < 6; i++) {
      const a = (i + .5) / 6 * Math.PI * 2, x = Math.sin(a) * (R - .18), z = Math.cos(a) * (R - .18);
      solids.push(new THREE.CylinderGeometry(.03, .045, .85, 10).translate(x, .42, z));
      lights.push(new THREE.SphereGeometry(.055, 12, 8).translate(x, .9, z));
    }
    for (const a of [Math.PI * .72, Math.PI * 1.28]) {   // bancos curvos atrás do usuário
      const arc = .62, bench = new THREE.TorusGeometry(3.3, .2, 10, 36, arc).rotateX(Math.PI / 2);
      bench.rotateY(-Math.PI / 2 + arc / 2 + a).scale(1, .55, 1).translate(0, .34, 0); solids.push(bench);
    }
    this.#add(mergeGeometries(lights), glow, 3);
    this.#add(mergeGeometries(solids), dark, 3);
  }

  #fireflies() {
    const N = 150, pos = new Float32Array(N * 3), s = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const a = Math.random() * 6.283, r = 2.2 + Math.pow(Math.random(), .7) * 13;
      pos.set([Math.sin(a) * r, .1 + Math.random() * 4.6, Math.cos(a) * r], i * 3); s[i] = Math.random();
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aS', new THREE.BufferAttribute(s, 1));
    this.uPx = { value: 1 };
    const pts = new THREE.Points(g, this.#mat(/* glsl */`
      attribute float aS; uniform float uTime, uPx; varying float vA;
      void main() {
        vec3 p = position; float t = uTime * (.12 + aS * .2) + aS * 60.;
        p += vec3(sin(t) * .7, sin(t * 1.3 + aS * 9.) * .35, cos(t * .9) * .7);
        vec4 mv = modelViewMatrix * vec4(p, 1.);
        vA = (.35 + .65 * pow(.5 + .5 * sin(uTime * (.6 + aS) + aS * 40.), 2.));
        gl_PointSize = min(34., uPx * (9. + aS * 12.) / -mv.z); gl_Position = projectionMatrix * mv;
      }`,
      `uniform float uNight; varying float vA; void main(){ float d = length(gl_PointCoord - .5) * 2.; float g = pow(max(0., 1. - d), 2.2);
        gl_FragColor = vec4(mix(vec3(1., .84, .58), vec3(.58, .88, 1.), uNight), g * vA); }`,
      { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }, { uPx: this.uPx }));
    pts.frustumCulled = false; pts.renderOrder = 4; this.group.add(pts);
  }

  dispose() { /* o lago fica sempre na memória: é para onde se volta */ }
  setTheme(theme, instant) { this.nightGoal = theme === 'night' ? 1 : 0; if (instant) this.u.uNight.value = this.nightGoal; }
  update(dt) {
    this.u.uTime.value += dt;
    this.u.uNight.value = damp(this.u.uNight.value, this.nightGoal, 2.2, dt);
  }
}

/* ================================================================== Dock */

class Dock {
  constructor(sys) {
    this.sys = sys;
    this.clock = h('b', { text: '--:--' });
    this.net = h('span'); this.batt = h('small'); this.battIcon = h('span', { html: icon('battery') });
    this.icons = {};
    const status = h('button', { class: 'dock-status', 'aria-label': 'Configurações rápidas', on: { click: () => sys.launch('settings') } },
      this.clock, h('span', {}, this.net, this.battIcon, this.batt));
    this.center = h('div', { class: 'dock-seg c' }); this.fill();
    const { center } = this;
    this.el = h('nav', { class: 'dock', 'aria-label': 'Menu universal' },
      h('div', { class: 'dock-seg l' }, status),
      center,
      h('div', { class: 'dock-seg r' }, this.icons.jarvis = h('button', { class: 'app-ic g-blue', html: art('jarvis') + '<span class="tip">Jarvis</span>', 'aria-label': 'Jarvis', on: { click: () => sys.launch('jarvis') } }), h('button', { class: 'app-ic g-slate', html: art('recenter') + '<span class="tip">Recentrar visão</span>', 'aria-label': 'Recentrar visão', on: { click: () => sys.recenter() } })));
    this.el.lastChild.append(h('button', { class: 'app-ic g-blue box-only', html: art('vrbox') + '<span class="tip">Ajustar ou sair do VR Box</span>', 'aria-label': 'Ajustar ou sair do VR Box', on: { click: () => sys.box.tune() } }));
    this.panel = new SpatialPanel(sys, this.el, { tilt: .16, lambda: 13 });
    this.#battery(); this.tick();
    setInterval(() => this.tick(), 5000);
    addEventListener('online', () => this.tick()); addEventListener('offline', () => this.tick());
  }
  get isOpen() { return this.panel.shown; }
  /** Monta os ícones do meio: os fixos e os apps usados por último. */
  fill() {
    const { sys } = this, extra = ['jarvis'].reduce((o, k) => (this.icons[k] ? { ...o, [k]: this.icons[k] } : o), {}); this.icons = extra;
    this.center.replaceChildren(...sys.apps.dock().map((a, i) => {
      const b = h('button', { class: `app-ic ${a.color}`, style: { '--i': i }, html: art(a), 'aria-label': a.title, on: { click: () => (a.action ? a.action() : sys.launch(a.id)) } });
      b.append(h('span', { class: 'tip', text: a.title })); return this.icons[a.id] = b;
    }));
  }
  /** Os ícones crescem conforme a mira passa perto, como uma lente. */
  lens(dt) {
    this.panel.update(dt); if (!this.isOpen || (this.lensN = (this.lensN || 0) + 1) % 2) return;
    const P = Object.values(this.sys.interaction.ptr).filter(p => p.hand?.visible); if (!P.length && !this.lensOn) return;
    let near = false; for (const b of this.center.children) { let k = 0; if (P.length) { const r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; for (const p of P) k = Math.max(k, 1 - Math.hypot(p.x - x, (p.y - y) * 1.2) / (r.width * 2.3)); } k = Math.max(0, k); if (k) near = true; const v = (1 + .16 * k * k).toFixed(2); if (b._k !== v) { b._k = v; b.style.scale = v; } } this.lensOn = near;
  }

  async #battery() {
    // O Safari não expõe a bateria. Sem dado real, o sistema mostra só o ícone, sem número inventado.
    this.battIcon.hidden = this.batt.hidden = true;
    try {
      const b = await navigator.getBattery?.();
      if (!b) return;
      const show = () => { this.level = Math.round(b.level * 100); this.batt.textContent = this.level + '%'; this.battIcon.hidden = this.batt.hidden = false; };
      b.addEventListener('levelchange', show); show();
    } catch { /* indisponível */ }
  }
  tick() {
    this.clock.textContent = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    this.net.innerHTML = icon(navigator.onLine ? 'wifi' : 'nowifi');
  }
  refresh() {
    if (!this.icons.mode) return;
    for (const [id, el] of Object.entries(this.icons)) el.classList.toggle('running', !!this.sys.wm.get(id) || (id === 'library' && this.sys.wm.list.some(w => !this.icons[w.id])));
    const mr = this.sys.state.mode === 'mr', m = this.icons.mode;
    m.innerHTML = art(mr ? 'vr' : 'eye'); m.append(h('span', { class: 'tip', text: mr ? 'Sala virtual' : 'Passthrough' }));
    m.setAttribute('aria-label', mr ? 'Ir para a sala virtual' : 'Ativar passthrough');
  }
  layout(instant) {
    if (this.sys.box.on) { this.el.style.width = '1136px'; this.panel.place({ yaw: this.yaw ?? 0, pitch: (this.pitch ?? 0) - .52, dist: 1.62 }, instant); return; }      // no óculos ela fica embaixo: basta olhar para baixo
    const { W, H, f, portrait } = this.sys.view, w = portrait ? 580 : 1136, hh = portrait ? 220 : 104;
    this.el.style.width = w + 'px';
    const s = Math.min((W - this.sys.view.inset * 2) * .9 / w, H * .21 / 104, .95);
    const down = H / 2 - hh * s / 2 - H * (portrait ? .035 : .05), angle = Math.atan(down / f);
    // Fora do eixo da câmera o painel aparece maior: 1/cos compensa. Deitado, a Dock fica sempre à frente das janelas.
    const dist = f * PX / s / Math.cos(angle);
    this.panel.place({ yaw: this.yaw ?? 0, pitch: (this.pitch ?? 0) - angle, dist: portrait ? dist : Math.min(dist, this.sys.wm.R * .92) }, instant);
  }
  /** Abre na direção em que o usuário está olhando. */
  summon() {
    const { gyro, wm } = this.sys;
    this.yaw = Math.abs(wrapPi(gyro.yaw - wm.baseYaw)) < (this.sys.box.on ? .8 : .35) ? wm.baseYaw : gyro.yaw;
    this.pitch = Math.abs(gyro.pitch - wm.basePitch) < .22 ? wm.basePitch : gyro.pitch;
    if (this.sys.box.on) this.pitch = clamp(wm.basePitch, -1, 1);
    this.layout(!this.isOpen); this.panel.show(true);
  }
  hide() { this.panel.show(false); }
}

/* ================================================================== sistema */

class HorizonSystem {
  constructor() {
    this.settings = { ...DEFAULTS, ...this.#load() };
    this.state = { mode: 'vr', game: false, gameCapture: false, theater: null, camera: false };
    this.view = { W: innerWidth, H: innerHeight, f: 600, portrait: innerHeight > innerWidth };
    this.updaters = new Set();
    this.worldApp = null; this.arena = null;
    this.fps = 60;

    this.video = $('passthrough'); this.worldCanvas = $('world');
    this.scene = new THREE.Scene(); this.cssScene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(60, 1, .04, 420);
    this.camera.position.set(0, this.settings.eyeHeight, 0);
    this.scene.add(this.camera);

    this.renderer = new THREE.WebGLRenderer({ canvas: this.worldCanvas, alpha: true, antialias: true, stencil: true, powerPreference: 'high-performance' });
    this.renderer.setClearColor(0, 0);
    this.worldCanvas.addEventListener('webglcontextlost', e => { e.preventDefault(); this.toast('O gráfico foi interrompido', 'Recarregue a página se a imagem não voltar.', 'warn'); });
    this.stage = new Stage($('spatial')); this.cards = new Cards(this); this.box = new VrBox(this);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), .04).texture;
    this.scene.environmentIntensity = .55;
    pmrem.dispose();
    this.keyLight = new THREE.DirectionalLight(0xffffff, 1.5);
    this.keyLight.position.set(2, 5, 1.5);
    this.scene.add(this.keyLight);

    this.env = this.home = new HomeEnvironment(); this.env.name = 'home';
    this.env.setTheme(this.settings.theme, true);
    this.scene.add(this.env.group);

    this.sound = new SoundFX(); this.sound.volume = this.settings.volume;
    this.gyro = new GyroscopeController(this.camera); this.gyro.smoothing = this.settings.smoothing;
    this.hands = new HandTracker(this.video); this.hands.head = { at: (t, q) => (this.gyro.active ? this.gyro.at(t - this.space.lag * 1000, q) : null), view: q => this.#facing(q) };
    this.handRenderer = new HandRenderer($('hands')); this.handRenderer.setStyle(this.settings.handStyle); this.handRenderer.sparks = this.settings.sparks;
    this.wm = new WindowManager(this);
    this.space = new RoomSpace(this);
    this.nativeInput = new NativeInput(this);
    this.keyboard = new VirtualKeyboard(this);
    this.apps = createApps(this); this.apps.vrbox = this.box; this.jarvis = this.apps.jarvis;
    this.dock = new Dock(this);
    this.cinema = new Cinema(this);                                  // antes da interação: no cinema, é quem recebe os toques
    this.interaction = new InteractionManager(this);
    this.tour = new Tour(this); this.handState = { k: 0, ready: false, failed: false };
    this.wm.onchange = () => this.dock.refresh();

    this._ray = new THREE.Ray(); this._v = new THREE.Vector3();
    this.level = 2; this.perf = { acc: 0, n: 0, bad: 0, good: 0, capped: 0 };
    this.#viewport(); this.view.f = this.#focalGoal(); this.#applyFocal();
    this.applyQuality(); this.wm.relayout(); this.#listeners();
    this.#ptBright(this.settings.ptBright); applySkin(this, this.settings.skin);
  }
  setSkin(id, at) { this.set('skin', id); applySkin(this, id, at); }

  /* ---- câmera em uso ---- */
  /** Ângulo da câmera ligada agora, no lado maior da imagem. */
  get camFov() { return this.wide ? this.settings.wideFov : this.settings.cameraFov; }
  /** Parte da imagem ampla que a câmera normal veria, de 0 a 1. */
  get camCrop() { return this.wide ? Math.min(1, Math.tan(this.settings.cameraFov * DEG / 2) / Math.tan(this.settings.wideFov * DEG / 2)) : 1; }
  /** Para onde o aparelho aponta na imagem que está na tela: sobre a câmera, a hora do quadro; no óculos e nos mundos, agora. */
  #facing(q) {
    const { gyro } = this; if (!gyro.active) return null;
    return this.state.mode === 'mr' && !this.box.on ? gyro.at(this.hands.engine.cap - this.space.lag * 1000, q) : q.copy(gyro.smooth);
  }

  /* ---- preferências ---- */
  #load() { try { return JSON.parse(localStorage.getItem('hz.settings')) || {}; } catch { return {}; } }
  set(key, value) {
    this.settings[key] = value;
    try { localStorage.setItem('hz.settings', JSON.stringify(this.settings)); } catch { /* modo privado */ }
    if (key === 'volume') this.sound.setVolume(value);
    if (key === 'smoothing') this.gyro.smoothing = value;
    if (key === 'ptBright') this.#ptBright(value);
    if (key === 'theme') this.env.setTheme(value);
    if (key === 'quality') this.applyQuality();
    if (key === 'handStyle') this.handRenderer.setStyle(value);
    if (key === 'sparks') this.handRenderer.sparks = value;
    if (key === 'ambience') this.sound.setAmbience(value);
    if (key === 'rain') this.sound.setRain(value);
    if (key === 'detail') this.hands.engine.detailSize = value;
    if (key === 'hands') { this.hands.setEnabled(value); if (value && this.hands.engine.mode === 'off') this.startHands(); }
    if (key === 'engine') this.startHands();
  }

  /* ---- inicialização ---- */
  boot() {
    document.querySelectorAll('[data-boot-art]').forEach(i => { i.innerHTML = art(i.dataset.bootArt); });
    this.door = new Gate(this); this.door.start(); this.install = new Install(); this.install.offer();
    // O mundo escolhido já fica pronto enquanto a pessoa lê: no clarão ele aparece inteiro.
    this.worldReady = new Promise(r => setTimeout(r, 1200)).then(() => (this.settings.world === 'home' ? this.renderer.compileAsync(this.scene, this.camera) : this.setWorld(this.settings.world, { enter: false }))).catch(() => {});
    setTimeout(() => this.apps.questub.prepare(), 1500);             // o player já fica pronto: o toque de entrar libera o som dos vídeos
    const btn = $('enter-btn'), vb = h('button', { class: 'bt-install bt-box', html: icon('vr'), on: { click: () => { this.wantBox = true; btn.click(); } } }, 'Usar no VR Box'); $('boot-install').append(vb);
    btn.addEventListener('click', () => {
      btn.disabled = true; btn.firstElementChild.textContent = 'Preparando…'; this.install.entering = true; this.install.close();
      // As quatro permissões partem do mesmo toque, sem await no meio: o iOS exige.
      const gyro = GyroscopeController.requestPermission();
      const camera = this.openCamera();
      const audio = this.sound.unlock(); this.apps.questub.unlock(); const voice = this.jarvis.allow();
      goFull(); this.#enter(gyro, camera, audio, voice);
    });
    heard('back', () => this.back());
    window.__horizonReady = true;
  }

  async #enter(gyroP, cameraP, audioP, voiceP) {
    const mark = (id, ok, text) => { const li = $(id); li.className = ok ? 'ok' : 'fail'; li.querySelector('em').textContent = text; };
    const [gyro, camera, audio] = await Promise.all([
      gyroP.then(r => { mark('step-gyro', r === 'granted', { granted: 'Ativo', denied: 'Negado', unsupported: 'Sem sensor' }[r] || 'Negado'); if (r === 'granted') this.gyro.start(); return r; }),
      cameraP.then(() => { mark('step-camera', true, 'Ativa'); return true; }, err => { mark('step-camera', false, 'Indisponível'); return err; }),
      audioP.then(ok => { mark('step-audio', ok, ok ? 'Ativo' : 'Bloqueado'); return ok; }, () => { mark('step-audio', false, 'Bloqueado'); return false; }),
      Promise.race([voiceP, new Promise(r => setTimeout(r, 25000))]).then(ok => mark('step-voice', !!ok, ok ? 'Ativa' : 'Negada'), () => mark('step-voice', false, 'Sem voz')),
    ]);
    this.state.camera = camera === true;
    await Promise.all([new Promise(r => setTimeout(r, 480)), Promise.race([this.worldReady, new Promise(r => setTimeout(r, 4000))])]);
    const dive = this.door.dive(() => this.#open());
    if (this.state.camera) this.startHands();
    await dive;
    if (this.settings.tour < TOUR_VERSION && !this.wantBox) await this.tour.run();
    this.recenter(true); this.dock.summon(); this.sound.play('menuOpen'); if (this.wantBox) this.box.setup();
    setTimeout(() => this.apps.questub.warm(), 900); this.jarvis.arm(); setInterval(() => this.#gloom(), 4000);
    if (!this.state.camera) this.toast('Sem câmera', this.#cameraError(camera), 'warn', { ms: 9000 });
    if (!this.gyro.active) setTimeout(() => this.hint(gyro === 'denied' ? 'Movimento negado. Arraste a tela para olhar ao redor.' : 'Arraste a tela para olhar ao redor.', 6000), 900);
  }
  /**
   * Voltar do Android, no app: fecha o que estiver por cima, uma coisa de cada vez. Num jogo, pausa e depois sai. Sem nada aberto, o segundo toque sai.
   */
  back() {
    const card = this.cards.top?.el, scan = document.querySelector('#scan-hud:not([hidden]) > .icon-btn'), top = this.wm.visible.find(w => !w.mini);
    if (document.body.classList.contains('booting')) { if (this.install.el) this.install.close(); else send('exit'); }
    else if (this.box.on) this.box.exit();
    else if (this.arena) this.arena.state === 'playing' ? this.arena.pause() : this.arena.exit();
    else if (card) (card.querySelector('[aria-label^="Fechar"]') || [...card.querySelectorAll('button')].find(b => /^(cancelar|agora não|fechar|voltar|entendi)/i.test(b.textContent.trim())))?.click();
    else if (scan) scan.click();
    else if (this.tour.active) this.tour.finish();
    else if (this.state.theater) this.setTheater(null);
    else if (this.keyboard.isOpen) this.keyboard.close();
    else if (top) top.close();
    else if (performance.now() - (this.backT ?? -1e9) < 2500) send('exit');
    else { this.backT = performance.now(); this.hint('Volte de novo para sair do Orbiva.', 2400); }
  }
  /** No clarão da entrada, a cena da porta dá lugar ao mundo. */
  #open() {
    this.sound.setAmbience(this.settings.ambience); this.sound.setRain(this.settings.rain);
    this.setMode(this.state.camera ? this.settings.mode : 'vr', { instant: true, silent: true });
    this.apps.restore();
    $('hud').hidden = false; document.body.classList.remove('booting');
    this.last = performance.now(); requestAnimationFrame(t => this.#loop(t));
    navigator.wakeLock?.request('screen').then(w => { this.wake = w; }, () => {});
    // As perguntas de permissão do Chrome podem tirar a página da tela cheia: o primeiro toque depois delas a devolve.
    if (ANDROID && !APP && !document.fullscreenElement) addEventListener('click', () => goFull(), { once: true, capture: true });
  }

  #cameraError(e) {
    if (!isSecureContext) return 'O navegador só libera a câmera em https://.';
    if (e?.name === 'NotAllowedError') return TIPS.camera;
    if (e?.name === 'NotFoundError' || e?.message === 'frontal') return 'Nenhuma câmera traseira foi encontrada.';
    if (e?.name === 'NotReadableError') return 'Outro app está usando a câmera. Feche-o e recarregue.';
    return 'O passthrough e as mãos ficam desligados. O toque na tela continua funcionando.';
  }

  async openCamera() {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('sem getUserMedia');
    const base = ANDROID ? { ...VIDEO, zoom: true } : VIDEO;             // o Chrome só mostra o zoom da câmera, e com ele a lente 0,5×, a quem pede
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { exact: 'environment' }, ...base } }); }
    catch (err) {
      if (err.name === 'NotAllowedError') throw err;
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', ...base } });
    }
    const track = stream.getVideoTracks()[0];
    if (track.getSettings?.().facingMode === 'user') { track.stop(); throw new Error('frontal'); }   // nunca usar a frontal
    this.wide = ''; await this.#attach(stream); await this.#trueZoom();
  }
  async #attach(stream) {
    const old = this.video.srcObject, track = this.track = stream.getVideoTracks()[0]; this.lit = false;
    track.addEventListener('ended', () => { if (!document.hidden && this.track === track) this.#reopenCamera(); });
    this.video.srcObject = stream; if (old && old !== stream) old.getTracks().forEach(t => t.stop());
    await this.video.play();
  }
  /**
   * Troca entre a câmera normal e a ultra-angular (0,5×). No VR Box o olho vê bem mais do que a câmera normal: com a ampla, as
   * mãos continuam rastreadas quase até a borda da vista. Se o iPhone não tiver ou recusar, fica a de sempre.
   */
  async lens(wide) {
    this.wantWide = !!wide; if (this.lensing || !this.state.camera) return; this.lensing = true;
    try { while (this.wantWide !== !!this.wide) { if (!await (this.wantWide ? this.#widen() : this.#narrow())) break; this.#optics(); } }
    catch (e) { console.info('[câmera]', e); if (this.track?.readyState !== 'live') await this.#reopenCamera(); this.#optics(); } finally { this.lensing = false; }
  }
  async #widen() {
    if (this.noWide) return false; const { track } = this, z = track?.getCapabilities?.().zoom;
    // Câmera dupla ou tripla: a mesma ligação chega a 0,5×, sem abrir outra.
    if (z?.min <= .62) { try { await soon(track.applyConstraints(this.#zoom(z.min))); if ((track.getSettings().zoom ?? 1) <= .62) { this.wide = 'zoom'; return true; } } catch { /* tenta a lente separada */ } }
    const all = await navigator.mediaDevices.enumerateDevices(), d = all.find(d => d.kind === 'videoinput' && /ultra/i.test(d.label) && !/front|selfie/i.test(d.label));
    if (!d) { this.noWide = true; return false; }
    try { await this.#attach(await navigator.mediaDevices.getUserMedia({ audio: false, video: { deviceId: { exact: d.deviceId }, ...VIDEO } })); this.wide = 'lens'; return true; }
    catch (e) { this.noWide = true; throw e; }
  }
  /** O Chrome recusa zoom e tamanho no mesmo pedido; o Safari esquece o tamanho se ele não vier junto. */
  #zoom(k) { return ANDROID ? { advanced: [{ zoom: k }] } : { ...VIDEO, zoom: k, advanced: [{ zoom: k }] }; }
  async #narrow() {
    if (this.wide === 'zoom') { await soon(this.track.applyConstraints(this.#zoom(1))).catch(() => {}); if ((this.track.getSettings().zoom ?? 1) > .9) { this.wide = ''; return true; } }
    await this.openCamera(); return true;
  }
  /** Confere o zoom da câmera. Uma ligação nova pode herdar o 0,5× da anterior, e o aparelho pode devolvê-la em outro: a sala apareceria menor. */
  async #trueZoom(back) {
    const { track } = this, z = track?.getCapabilities?.().zoom; if (!z || z.min > 1 || z.max < 1.1 || this.wide === 'lens') return;
    const k = this.wide ? z.min : 1; if (Math.abs((track.getSettings().zoom ?? k) - k) < .03 && !(back && z.min < .95)) return;
    // Pedir o zoom que ele acha que já tem não muda nada: na volta ao app, passa antes por um valor vizinho.
    try { if (back) await soon(track.applyConstraints(this.#zoom(k * 1.03))); await soon(track.applyConstraints(this.#zoom(k))); } catch { /* fica como está */ }
  }
  /**
   * O Safari desenha a câmera numa camada à parte, com tamanho próprio, e só o renova quando o elemento muda de tamanho e fica assim por
   * uns 0,4 s. Ao sair e voltar, ou ao girar, esse tamanho pode ficar velho, e a sala aparece menor que a tela. A página não enxerga isso;
   * então mexe 1 px na borda algumas vezes, até tudo assentar.
   */
  fitCamera() {
    clearTimeout(this.fitT); if (this.box?.on) return;
    const next = i => { this.video.classList.toggle('fit'); if (i < FIT_MS.length) this.fitT = setTimeout(next, FIT_MS[i], i + 1); }; next(0);
  }
  /** Camada nova para a imagem da câmera, sem pedir a câmera de novo. */
  async #renewView() {
    const v = this.video, s = v.srcObject; if (!s || this.box.on || s.getVideoTracks()[0]?.readyState !== 'live') return;
    v.srcObject = null; v.srcObject = s; try { await soon(v.play(), 1200); } catch { if (!document.hidden && v.readyState < 2) await this.#reopenCamera(); }
  }
  /** A lente mudou: o que depende do ângulo dela se ajusta, e as mãos recomeçam. */
  #optics() { this.hands.engine.detailSize = this.wide ? Math.max(960, this.settings.detail) : this.settings.detail; this.hands.forget(); this.#applyFocal(); }
  /** Depois de voltar ao app: confere se a imagem anda mesmo. Parada ou preta, abre a câmera de novo. */
  async #wakeCamera() {
    const v = this.video, track = v.srcObject?.getVideoTracks()[0]; if (!track) return;
    if (track.readyState === 'ended') return this.#reopenCamera();
    v.play().catch(() => {}); const t = v.currentTime;
    for (let i = 0; i < 14; i++) { await new Promise(r => setTimeout(r, 100)); if (document.hidden || (v.currentTime !== t && !track.muted)) return; }
    await this.#reopenCamera();
  }
  async #reopenCamera() {
    this.video.srcObject?.getTracks().forEach(t => t.stop());
    try { await this.openCamera(); this.state.camera = true; if (this.box.on && this.settings.boxWide) this.lens(true); } catch { this.toast('A câmera parou', 'Recarregue a página para reativar.', 'warn'); }
  }

  /** Lanterna do celular: ajuda a câmera a enxergar as mãos no escuro. Responde se conseguiu. */
  async torch(on) {
    const { track } = this; if (!track?.applyConstraints || track.getCapabilities?.().torch === false) return false;
    try { await soon(track.applyConstraints({ ...(ANDROID ? {} : VIDEO), advanced: [{ torch: on }] })); const s = track.getSettings?.().torch; this.lit = on && s !== false; return on ? s === true || (s == null && !!track.getCapabilities?.().torch) : true; } catch (e) { console.info('[lanterna]', e.message); return false; }
  }
  /** No escuro a câmera treme e perde as mãos. Avisa uma vez, com a saída que este aparelho tiver. */
  #gloom() {
    const v = this.video; if (this.gloomy > 1 || this.lit || document.hidden || !this.handy || this.state.game || this.state.theater || this.jarvis.busy || this.cards.top || v.readyState < 2) return;
    const g = this.peep ??= Object.assign(document.createElement('canvas'), { width: 24, height: 14 }).getContext('2d', { willReadFrequently: true }); g.drawImage(v, 0, 0, 24, 14); const d = g.getImageData(0, 0, 24, 14).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i] * .3 + d[i + 1] * .59 + d[i + 2] * .11;
    this.gloomy = s / 336 < 30 ? (this.gloomy || 0) + 1 : 0; if (this.gloomy > 1) this.hint(this.track?.getCapabilities?.().torch ? 'Está escuro para as mãos. Diga “Jarvis, acende a luz”.' : 'Está escuro para a câmera ver as mãos. Acenda uma luz.', 6500);
  }
  async startHands() {
    if (!this.settings.hands || !this.state.camera) return;
    const st = this.handState = { k: 0, ready: false, failed: false };
    const t = this.toast('Ativando mãos', 'Baixando o modelo de rastreamento…', 'hand', { ms: 0, progress: true });
    this.hands.engine.detailSize = this.settings.detail;
    try {
      await this.hands.start({ preferred: this.settings.engine, onProgress: k => { st.k = k; t.progress(k); if (k >= 1) t.text('Preparando o detector…'); } });
      t.close();
      st.ready = this.hands.engine.mode !== 'off';
      if (st.ready) this.toast('Mãos prontas', 'Coloque a mão atrás do celular, à vista da câmera.', 'hand');
    } catch (err) {
      console.error('[mãos]', err); t.close(); st.failed = true;
      this.toast('Mãos indisponíveis', 'Não foi possível carregar o rastreamento. Use o toque na tela.', 'warn', { ms: 8000 });
    }
  }

  /* ---- tela e campo de visão ---- */
  #listeners() {
    const onResize = () => { this.#viewport(); if (this.box.on) { this.view.f = this.box.f; this.#applyFocal(); } this.wm.relayout(); this.dock.layout(); if (this.keyboard.isOpen) this.keyboard.layout(); this.cinema.fit(); this.fitCamera(); };
    const settle = () => { if (document.activeElement?.tagName !== 'INPUT') onResize(); };
    addEventListener('resize', settle); this.video.addEventListener('resize', () => this.fitCamera()); addEventListener('focus', () => { if (!this.gone) this.fitCamera(); });
    new ResizeObserver(() => { const b = $('dim').getBoundingClientRect(); if (Math.abs(b.width - (this.box.on ? this.box.full : this.view).W) > 1 || Math.abs(b.height - this.view.H) > 1) settle(); }).observe($('dim'));
    addEventListener('orientationchange', () => { setTimeout(onResize, 120); setTimeout(onResize, 420); });   // o iOS informa o tamanho antigo por um instante
    // Sair do app congela a câmera, o detector e, às vezes, a placa de vídeo. Na volta tudo recomeça limpo.
    const leave = () => { if (this.gone) return; this.gone = true; this.hands.sleep(); };
    const back = async () => {
      if (document.hidden || !this.gone) return; this.gone = false; const n = this.visit = (this.visit || 0) + 1, here = () => n === this.visit && !this.gone;      // saiu de novo no meio da volta: quem cuida é a próxima
      this.last = performance.now(); this.sound.resume(); this.#viewport();
      await this.#wakeCamera(); if (here()) await this.#renewView(); if (!here()) return;
      this.fitCamera(); this.hands.wake(); if (this.state.camera) this.lens(this.box.on && this.settings.boxWide).then(() => here() && this.#trueZoom(true));
      try { this.wake = await navigator.wakeLock?.request('screen'); } catch { /* opcional */ }
    };
    document.addEventListener('visibilitychange', () => (document.hidden ? leave() : back()));
    addEventListener('pagehide', leave); addEventListener('pageshow', back);
    // O iOS suspende o áudio após ligações e bloqueio de tela; qualquer toque o retoma.
    addEventListener('pointerdown', e => { this.sound.resume(); this.lastTouch = { x: e.clientX, y: e.clientY, t: performance.now() }; }, true);
    $('home-btn').addEventListener('click', () => (this.arena ? this.arena.pause() : this.toggleMenu()));
    addEventListener('keydown', e => {
      if (e.target.tagName === 'INPUT') return;
      const look = { ArrowLeft: [.12, 0], ArrowRight: [-.12, 0], ArrowUp: [0, .08], ArrowDown: [0, -.08] }[e.key];
      if (look) this.look(...look);
      else if (e.key === 'Escape') this.arena ? this.arena.pause() : this.toggleMenu();
    });
  }
  #viewport() {
    const v = this.view;
    // Mede a própria camada: no iOS, innerHeight nem sempre bate com ela quando as barras do navegador
    // aparecem ou somem, e a mira desenhada ficaria longe do ponto clicado.
    const box = $('dim').getBoundingClientRect();
    v.W = Math.round(box.width) || innerWidth; v.H = Math.round(box.height) || innerHeight; const was = v.portrait; v.portrait = v.H > v.W;
    if (was && !v.portrait && this.settings?.autoHide && this.wm?.list.length) this.dock?.hide();      // deitou o iPhone com um app aberto: a Dock ficaria por cima dele
    document.documentElement.classList.toggle('portrait', v.portrait && !this.box.on);
    v.inset = $('safe').offsetWidth; v.top = $('safe').offsetHeight;     // recortes da tela do iPhone
    v.tight = v.portrait && v.H < 740;                                   // retrato com as barras do Safari: sem espaço para janela e Dock juntas
    this.stage.setSize(v.W, v.H); if (this.box.on) this.box.view(v);
    this.#sizeCanvases();
  }
  #sizeCanvases() {
    const { box } = this, { W, H } = box.on ? box.full : this.view, dpr = Math.min(devicePixelRatio || 1, (box.on ? [1.25, 2, 2.6] : [1, 1.5, 2])[this.level], this.state.dprCap || 9);
    this.renderer.setPixelRatio(dpr); this.renderer.setSize(W, H, false);
    this.handRenderer.resize(W, H, Math.min(devicePixelRatio || 1, this.level ? 2 : 1.25), this.camera.fov);
    if (box.on) box.size(dpr);
    this.env.uPx.value = this.home.uPx.value = box.on ? box.points(dpr) : H * dpr / 720;
    this.#applyFocal();
  }
  /** Em MR, a lente virtual imita a real para as janelas ficarem presas à sala. Em VR, abre mais. */
  #focalGoal() {
    if (this.box.on) return this.box.f;
    const { W, H, portrait } = this.view;
    if (this.state.mode === 'mr' && !this.cinema?.scene) {
      const vw = this.video.videoWidth || (portrait ? 720 : 1280), vh = this.video.videoHeight || (portrait ? 1280 : 720);
      return Math.max(W / vw, H / vh) * Math.max(vw, vh) / 2 / Math.tan(this.camFov * DEG / 2);
    }
    return H / 2 / Math.tan((portrait ? 78 : 52) * DEG / 2);
  }
  /** Sem brilho para mudar, sem filtro: um filtro de tela cheia sobre a câmera custa caro a cada quadro. */
  #ptBright(v) { this.video.style.setProperty('--pt-bright', v); this.video.style.filter = Math.abs(v - 1) < .01 ? 'none' : ''; }
  #applyFocal() {
    const { W, H, f } = this.view, fov = 2 * Math.atan(H / 2 / f) / DEG;
    this.camera.aspect = W / H; this.camera.fov = fov; this.camera.updateProjectionMatrix();
    this.handRenderer.setFov(W / H, fov);
    Object.assign(this.hands.view, { W, H, f, tan: this.box.on ? Math.tan(this.camFov * DEG / 2) : 0, gain: this.box.on ? (this.wide ? 1.12 : 1.4) : 1.16 });
  }
  /** Mede tudo de novo e arruma janelas, barra e teclado. */
  refit() { this.#viewport(); this.view.f = this.#focalGoal(); this.#applyFocal(); this.wm.relayout(); this.dock.layout(true); if (this.keyboard.isOpen) this.keyboard.layout(); this.cinema.fit(); this.fitCamera(); }

  /* ---- desempenho ---- */
  /** Limite de nitidez pedido por um jogo rápido: menos pontos na tela, mais quadros por segundo. */
  capPixels(v) { this.state.dprCap = v; this.#sizeCanvases(); }
  applyQuality() {
    const q = this.settings.quality;
    this.level = q === 'auto' ? 2 : +q;
    document.documentElement.classList.toggle('lite', this.level === 0);
    this.#sizeCanvases();
  }
  #govern(ms) {
    const p = this.perf;
    p.acc += ms; p.n++;
    if (p.acc < 1500) return;
    this.fps = 1000 * p.n / p.acc; p.acc = p.n = 0;
    if (this.settings.quality !== 'auto' || p.locked) return;
    // No Modo Pouca Energia o iOS trava a tela em 30 fps: reduzir o visual não ajuda, então ele volta ao normal.
    if (this.level === 0 && p.from > 27 && p.from < 31.5 && this.fps < 31.5) { if (++p.capped >= 2) { this.level = 1; p.locked = true; this.#levelChanged(); return; } } else p.capped = 0;
    if (this.fps < 44) { p.good = 0; if (++p.bad >= 2 && this.level > 0) { p.from ??= this.fps; this.level--; p.bad = 0; p.cap = (p.cap ?? 0) + 1; this.#levelChanged(); } }
    else { p.bad = 0; if (this.fps > 57 && this.level < 2 && (p.cap ?? 0) < 3 && ++p.good >= 8) { this.level++; p.good = 0; this.#levelChanged(); } }
  }
  #levelChanged() { document.documentElement.classList.toggle('lite', this.level === 0); this.#sizeCanvases(); }

  /* ---- modos ---- */
  toggleMode() { this.setMode(this.state.mode === 'mr' ? 'vr' : 'mr'); }
  setMode(mode, { instant = false, silent = false } = {}) {
    if (mode === 'mr' && !this.state.camera) { this.toast('Passthrough indisponível', 'A câmera traseira não foi liberada.', 'camera'); return false; }
    const changed = mode !== this.state.mode;
    this.state.mode = mode;
    if (!silent && changed) this.set('mode', mode);
    const c = this.worldCanvas;
    if (instant || !changed) { this.gate = null; this.handRenderer.portal(null); this.env.group.visible = mode === 'vr'; c.style.clipPath = ''; this.view.f = this.#focalGoal(); this.#applyFocal(); this.wm.relayout(); }
    else {
      const vr = mode === 'vr';
      this.sound.play(vr ? 'toVR' : 'toMR'); this.sound.play('whoosh');
      if (this.box.on) this.box.swap(() => { this.env.group.visible = this.state.mode === 'vr'; }); else {
      if (vr) this.env.group.visible = true;
      this.#portal(vr, this.env.name).then(ok => { if (!ok) return; if (!vr) { this.env.group.visible = false; this.renderer.render(this.scene, this.camera); } c.style.clipPath = ''; }); }
    }
    this.dock.refresh();
    this.apps.onMode?.(mode);
    return true;
  }

  /** De onde o portal sai: a mão da pessoa, o último toque ou o centro. */
  #hand() {
    const { W, H } = this.view, U = Math.max(W, H), on = this.hands.hands.filter(x => x.visible).map(x => [x.shown[27] * U, x.shown[28] * U]);
    if (on.length) return { x: clamp(on.reduce((s, p) => s + p[0], 0) / on.length, 0, W), y: clamp(on.reduce((s, p) => s + p[1], 0) / on.length, 0, H) };
    const t = this.lastTouch; return t && performance.now() - t.t < 1500 ? { x: t.x, y: t.y } : { x: W / 2, y: H / 2 };
  }
  /** Abre (ou fecha) o mundo por um círculo com borda de fogo. Resolve false se outra troca começou no meio. */
  #portal(open, to) {
    this.gate?.done(false); if (this.box.on) return this.box.fade(open); const { W, H } = this.view, at = this.#hand(), R = Math.hypot(Math.max(at.x, W - at.x), Math.max(at.y, H - at.y)) + 30;
    return new Promise(done => { this.gate = { ...at, R, open, t: 0, done, colors: GATE[open ? to : 'mr'] }; this.#gate(0); });
  }
  #gate(dt) {
    const g = this.gate; if (!g) return; g.t = Math.min(1, g.t + dt / PORTAL_S);
    const e = g.t < .5 ? 4 * g.t ** 3 : 1 - (2 - 2 * g.t) ** 3 / 2, r = g.R * (g.open ? e : 1 - e); this.worldCanvas.style.clipPath = `circle(${r.toFixed(1)}px at ${g.x.toFixed(1)}px ${g.y.toFixed(1)}px)`;
    this.handRenderer.portal({ x: g.x, y: g.y, r, k: Math.min(1, g.t * 8, (1 - g.t) * 6), colors: g.colors }, this.view);
    if (g.t >= 1) { this.gate = null; this.handRenderer.portal(null); g.done(true); }
  }
  /** Troca o mundo virtual. enter: já leva a pessoa para dentro dele. */
  async setWorld(id, { enter = true } = {}) {
    this.set('world', id); let next = this.home;
    if (id !== 'home') {
      try { const { makeWorld } = await import(id === 'bed' ? './world-bed.js' : './worlds.js'); if (this.settings.world !== id) return; next = this.env.name === id ? this.env : makeWorld(id, this); }
      catch (e) { console.error('[mundo]', e); this.toast('Mundo indisponível', 'Verifique a internet e tente de novo.', 'warn'); return; }
    }
    const vr = this.state.mode === 'vr';
    if (next !== this.env) {
      next.name = id; next.setTheme(this.settings.theme, true); next.uPx.value = this.home.uPx.value;
      next.group.visible = false; this.scene.add(next.group);
      if (enter) this.toast('Abrindo o portal', 'Preparando o mundo…', 'world');
      await this.renderer.compileAsync(next.group, this.camera, this.scene).catch(() => {});   // antes de abrir o portal, para não travar no meio
      if (this.settings.world !== id) { next.group.removeFromParent(); if (next !== this.home) next.dispose(); return; }
      if (vr && enter) { this.sound.play('toMR'); if (!await this.#portal(false, 'mr')) { next.dispose(); return; } }
      const old = this.env; this.env = next; old.group.visible = false; if (old !== this.home) old.dispose();
      if (enter) next.begin?.(); if (vr) { next.group.visible = true; if (enter) { this.sound.play('whoosh'); if (await this.#portal(true, id)) this.worldCanvas.style.clipPath = ''; } }
    }
    if (!vr && enter) this.setMode('vr');
  }

  setTheater(win) {
    const prev = this.state.theater;
    if (prev === win) return;
    if (prev) this.cinema.exit();
    if (prev && !prev.closed) this.wm.setTheater(prev, false);
    else if (prev) for (const w of this.wm.visible) w.panel.show(true);
    this.state.theater = win;
    if (win) { this.dock.hide(); this.keyboard.close(); this.wm.setTheater(win, true); this.cinema.enter(win); }
  }

  /* ---- menu, recentrar, avisos ---- */
  toggleMenu() {
    if (this.tour.active || this.state.game || this.cards.top || (this.box.on && !this.box.settled)) return;
    if (this.dock.isOpen) { this.dock.hide(); this.sound.play('menuClose'); }
    else { this.dock.summon(); this.sound.play('menuOpen'); }
  }
  /** el: o ícone tocado, de onde a janela vai nascer. */
  launch(id, el = this.dock?.icons[id]) {
    this.keyboard.close(); this.origin = this.#originOf(id, el);
    if (!STAYS.has(id)) this.apps.questub.tuck();                    // o vídeo que está tocando vira miniatura no canto
    this.apps.launch(id);
    setTimeout(() => { this.origin = null; }, 900);
  }
  #originOf(id, el) {
    const r = el?.isConnected && el.getBoundingClientRect(), a = this.apps.info[id]; if (!r?.width || !a) return null;
    el.classList.remove('launching'); void el.offsetWidth; el.classList.add('launching'); setTimeout(() => el.classList.remove('launching'), 700);
    const px = Math.max(r.width, r.height); return { ...this.anglesAt(r.left + r.width / 2, r.top + r.height / 2), dist: this.dock.panel.now.dist * .98, px, color: a.color, icon: a.icon, id };
  }
  takeOrigin() { const o = this.origin; this.origin = null; return o; }
  /** Chamado pelo gerenciador sempre que uma janela aparece: a Dock sai da frente. */
  windowOpened() {
    // A janela nasce onde a pessoa está olhando, não onde o iPhone estava ao entrar.
    const { gyro, wm } = this;
    // No óculos quem abre está olhando para a barra, lá embaixo: a janela nasce na altura de sempre.
    if (this.box.on) { const y = this.dock.yaw ?? wm.baseYaw; if (!this.state.theater && Math.abs(wrapPi(y - wm.baseYaw)) > .6) wm.recenter(y, wm.basePitch); }
    else if (!this.state.theater && (Math.abs(wrapPi(gyro.yaw - wm.baseYaw)) > .3 || Math.abs(gyro.pitch - wm.basePitch) > .3)) wm.recenter(gyro.yaw, clamp(gyro.pitch, -1, 1));
    if (!this.box.on && (this.view.tight || (this.settings.autoHide && !this.view.portrait))) setTimeout(() => this.dock.hide(), 260);
  }
  recenter(silent = false) {
    this.fitCamera();
    const pitch = this.gyro.active ? clamp(this.gyro.pitch, -1, 1) : 0, fixed = this.space.anchored;
    // Preso à sala, o mundo não gira: são as janelas que vêm para a frente.
    this.front = fixed ? this.gyro.yaw : 0;
    if (!fixed) this.gyro.recenter();
    if (!this.gyro.active) this.gyro.free.pitch = 0;
    this.wm.recenter(this.front, pitch);
    if (this.dock.isOpen) { this.dock.yaw = this.front; this.dock.pitch = pitch; this.dock.layout(); }
    if (this.keyboard.isOpen) this.keyboard.layout();
    this.apps.onRecenter?.(pitch);
    if (!silent) this.sound.play('recenter');
  }
  /** Arraste na tela. Com o mundo preso à sala, gira só as janelas. */
  look(dYaw, dPitch) { if (this.gyro.active && this.space.anchored) this.turnPanels(dYaw); else this.gyro.addLook(dYaw, dPitch); }
  turnPanels(d) { this.wm.turn(d); for (const p of [this.dock?.panel, this.keyboard?.panel]) if (p) { p.goal.yaw += d; p.now.yaw += d; } if (this.dock) this.dock.yaw = (this.dock.yaw ?? 0) + d; }
  get scan() { return this.apps?.scan; }
  /** As mãos já respondem? Enquanto não, o dedo na tela é a saída, e os textos falam dele. */
  get handy() { return this.box.on || (this.settings.hands && this.state.camera && !!this.handState?.ready); }
  /** Com as mãos funcionando, ou dentro do óculos, as frases que falam do dedo na tela saem dos avisos e das dicas. */
  words(t) {
    if (!this.handy || !t) return t; const all = t.match(/[^.!?]+[.!?]*\s*/g) || [t], fit = all.filter(s => !/(com o|o|um|dois) dedos? (na tela|também|toca|move)|com o dedo|toque na tela|risque a tela|tela do celular|celular apoiado/i.test(s));
    return fit.length ? fit.join('').trim() : t;
  }
  hint(text, ms = 4000) {
    const el = $('hint'); el.textContent = this.words(text); el.classList.add('show');
    el.classList.toggle('low', this.wm.visible.some(w => w.opts.anchor === 'top'));     // não cobre as paletas do topo
    clearTimeout(this._hintT); this._hintT = setTimeout(() => el.classList.remove('show'), ms);
  }
  toast(title, body = '', ic = 'check', { ms = 4600, progress = false } = {}) {
    const p = h('span', { text: this.words(body) }), bar = progress ? h('progress', { max: 1, value: 0 }) : null;
    const el = h('div', { class: 'toast' + (ic === 'warn' ? ' warn' : ''), html: icon(ic) }); el.append(h('b', { text: title }), p, bar || '');
    const box = $('toasts');
    while (box.children.length > 2) box.firstChild.remove();
    box.append(el);
    if (!progress) this.sound.play(ic === 'warn' ? 'error' : 'notify');
    const close = () => { el.classList.add('bye'); setTimeout(() => el.remove(), 320); };
    if (ms) setTimeout(close, ms);
    return { close, text: t => { p.textContent = t; }, progress: k => { if (bar) bar.value = k; } };
  }

  /* ---- geometria da tela ---- */
  /** Da vista para os pixels da tela (getBoundingClientRect) e do quadro de avisos. Só no VR Box são coisas diferentes. */
  toScreen(x, y, el) { return this.box.on ? this.box.screen(x, y, el) : { x, y }; }
  toHud(x, y) { return this.box.on ? this.box.hud(x, y) : { x, y }; }
  get hudSize() { return this.box.on ? this.box.full : this.view; }
  rayFrom(x, y, out = this._ray) {
    const { W, H, f } = this.view;
    out.origin.copy(this.camera.position);
    out.direction.set((x - W / 2) / f, -(y - H / 2) / f, -1).normalize().applyQuaternion(this.camera.quaternion);
    return out;
  }
  anglesAt(x, y) {
    const d = this.rayFrom(x, y).direction;
    return { yaw: Math.atan2(-d.x, -d.z), pitch: Math.asin(clamp(d.y, -1, 1)) };
  }
  /** Converte um deslocamento na tela para os eixos das janelas quando o iPhone está inclinado. */
  unroll(dx, dy) { const c = Math.cos(this.gyro.roll), s = Math.sin(this.gyro.roll); return [dx * c + dy * s, -dx * s + dy * c]; }
  project(v) {
    const p = this._v.copy(v).sub(this.camera.position).applyQuaternion(this.camera.quaternion.clone().invert()), { W, H, f } = this.view;
    return { x: W / 2 + p.x / -p.z * f, y: H / 2 - p.y / -p.z * f, front: p.z < 0, cx: p.x, cy: p.y, depth: -p.z };
  }

  /* ---- loop principal ---- */
  #loop(t) {
    requestAnimationFrame(n => this.#loop(n));
    const ms = t - this.last;
    if (ms <= 0) return;
    this.last = t;
    const dt = Math.min(.05, ms / 1000), now = performance.now();
    if (ms < 400) this.#govern(ms);

    const goal = this.#focalGoal();
    if (Math.abs(goal - this.view.f) > .4) { this.view.f = damp(this.view.f, goal, 7, dt); this.#applyFocal(); this.wm.relayout(); this.cinema.fit(); if (this.dock.isOpen) this.dock.layout(); }

    this.gyro.update(dt);
    this.space.update(dt);
    this.camera.updateMatrixWorld();
    this.hands.view.late = this.state.mode === 'vr' ? .02 : 0;             // nos mundos não há imagem da câmera com que casar: a mão adianta também o atraso dela
    this.hands.update(dt, now); const box = this.box.on ? this.box : null; box?.update(dt, now);
    this.interaction.update(dt); box?.aim();
    for (const fn of this.updaters) fn(dt, now);
    this.cinema.update(dt); this.#gate(dt);
    this.sound.ambience(this.env.group.visible ? this.env.name : null, this.state.game || this.apps.questub.playing === true || this.jarvis.busy || this.jarvis.meeting);
    if (this.env.group.visible && !this.cinema.scene) this.env.update(dt);
    this.sound.update();

    if (!this.state.game) { this.wm.update(dt); this.dock.lens(dt); this.keyboard.update(dt); }
    this.cards.update(dt); if (!this.state.game || this.cards.busy) this.stage.render(this.cssScene, this.camera, this.view.f, box?.on ? box.eyes : null);
    if (box?.on) box.draw(); else if (this.cinema.scene) this.cinema.render(this.renderer, this.camera); else this.renderer.render(this.scene, this.camera);
    const see = (!this.state.gameCapture || this.arena?.showHands) && ((!this.cinema.locked && !this.scan?.active) || !!this.cards.top); this.handRenderer.render(box?.on ? [...(see ? this.hands.hands : []), box.gaze] : see ? this.hands.hands : [], this.view, !this.state.gameCapture, box?.on ? box.lens : null);
  }
}

try {
  const system = new HorizonSystem();
  window.horizon = system;             // acesso pelo console para depuração
  system.boot();
} catch (err) {
  console.error(err);
  window.__bootWarn?.('Este navegador não abriu o sistema', TIPS.old);
}
