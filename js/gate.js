/**
 * gate.js: a porta de entrada. Um planeta de vidro com dois anéis, desenhado no mesmo canvas do mundo.
 *
 *   start()      a cena da tela inicial, que acompanha a inclinação do aparelho e o dedo
 *   dive(open)   ao entrar: os anéis aceleram, a câmera mergulha no planeta e, no clarão, open() abre o mundo
 *   shot(w, h)   a mesma cena em imagem, de onde saem o ícone da Tela de Início e a capa do link
 */
import * as THREE from 'three';
import { h } from './window-manager.js';

const TAU = Math.PI * 2, wait = ms => new Promise(r => setTimeout(r, ms));
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), ease = k => k * k * (3 - 2 * k);
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

const FRAG = /* glsl */`
  precision highp float;
  uniform vec2 uRes, uC, uTilt, uRings; uniform float uGlow, uR, uTime, uGo, uIn, uSpin, uLine, uStars, uFlash;
  float h1(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float h3(vec3 p) { p = fract(p * .3183 + .1); p *= 17.; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float n3(vec3 p) { vec3 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
    return mix(mix(mix(h3(i), h3(i + vec3(1, 0, 0)), f.x), mix(h3(i + vec3(0, 1, 0)), h3(i + vec3(1, 1, 0)), f.x), f.y), mix(mix(h3(i + vec3(0, 0, 1)), h3(i + vec3(1, 0, 1)), f.x), mix(h3(i + vec3(0, 1, 1)), h3(i + vec3(1, 1, 1)), f.x), f.y), f.z); }
  float fbm(vec3 p) { return n3(p) * .52 + n3(p * 2.03 + 3.1) * .27 + n3(p * 4.1 + 7.7) * .14 + n3(p * 8.3 + 1.3) * .07; }
  const float D = 4.4;
  /** Anel fino visto em perspectiva: linha de largura constante, cometa com cauda e brilho em volta. tS: onde o planeta começa. */
  vec4 ring(vec3 ro, vec3 rd, vec3 u, vec3 v, float R, float ph, float draw, float tS, vec3 a, vec3 b) {
    vec3 n = cross(u, v); float dn = dot(rd, n), t = -dot(ro, n) / (abs(dn) < 1e-4 ? 1e-4 : dn); vec3 p = ro + rd * t; float r = length(p), ang = atan(dot(p, v), dot(p, u)), px = clamp(fwidth(r), 1e-4, .06), d = abs(r - R) / px / uLine;
    float back = fract((ph - ang) / 6.28318), tail = pow(1. - back, 2.6), on = step(0., t) * step(t, 14.) * step(r, 4.) * smoothstep(tS + .02, tS - .02, t) * smoothstep(draw, draw - .06, back);
    vec3 c = mix(a, b, .5 + .5 * sin(ang + 1.)); float line = smoothstep(1.9, .5, d) * (.38 + .95 * tail), soft = tail * smoothstep(0., .14, back), e = d * sqrt(uLine), halo = exp(-e / 7.) * (.12 + .42 * soft) + exp(-e / 26.) * .10 * soft;
    vec3 H = (u * cos(ph) + v * sin(ph)) * R, w = H - ro; float tH = dot(w, rd), q = length(w - rd * tH), free = smoothstep(tS + .05, tS - .05, tH);
    float head = (.0016 / (q * q + .0009) + smoothstep(.062, .045, q) * 2.) * free * smoothstep(.0, .12, draw);
    return vec4((c * (line + halo)) * on + mix(c, vec3(1.), .75) * head * .6, 1.); }
  void main() {
    vec2 f = gl_FragCoord.xy, p = (f - uC) / uR, uv = (f - .5 * uRes) / min(uRes.x, uRes.y); float k = sqrt(D * D - 1.);
    vec3 ro = vec3(0., 0., D), rd = normalize(vec3(p, -k)); float cx = cos(uTilt.y), sx = sin(uTilt.y), cy = cos(uTilt.x), sy = sin(uTilt.x);
    mat3 M = mat3(cy, 0., -sy, 0., 1., 0., sy, 0., cy) * mat3(1., 0., 0., 0., cx, sx, 0., -sx, cx); ro = M * ro; rd = M * rd;
    // Fundo: azul profundo com duas névoas lentas e estrelas que viram riscos no mergulho.
    vec2 g = uv + uTilt * vec2(.10, -.10); float m1 = fbm(vec3(g * 1.7, uTime * .03)), m2 = fbm(vec3(g * 2.3 + 9., uTime * .025 + 4.)), far = length(p);
    vec3 c = mix(vec3(.016, .024, .070), vec3(.004, .006, .020), smoothstep(-.6, .9, length(uv)));
    c += vec3(.16, .10, .46) * smoothstep(.42, .85, m1) * .75 + vec3(.02, .26, .42) * smoothstep(.45, .85, m2) * .62 + vec3(.42, .08, .34) * smoothstep(.55, .9, m1 * m2 * 2.4) * .30;
    c += uGlow * mix(vec3(.10, .16, .62), vec3(.30, .06, .52), smoothstep(-.6, .6, uv.x - uv.y)) * (1. - .55 * length(uv));
    vec2 q = f - uC + .013; float a = atan(q.y, q.x), l = length(q) / min(uRes.x, uRes.y);
    for (int i = 0; i < 2; i++) { float s = i == 0 ? 26. : 46.; vec2 e = g * s * (1. - uGo * .5), id = floor(e); float r = h1(id + float(i) * 7.); vec2 o = fract(e) - .5 - (vec2(h1(id + 3.), h1(id + 5.)) - .5) * .7;
      c += uStars * (1. - uGo) * step(.86, r) * smoothstep(.10, .0, length(o)) * (.45 + .55 * sin(uTime * (1. + r * 3.) + r * 80.)) * mix(vec3(.75, .86, 1.), vec3(1., .86, .8), fract(r * 37.)) * (i == 0 ? 1.1 : .6); }
    if (uGo > .001) { float n = 150., s = floor(a / 6.28318 * n), r = h1(vec2(s, 3.)), e = fract(log(l + .001) * .55 - uTime * (1.1 + r) - r * 9.), w = abs(fract(a / 6.28318 * n) - .5);
      c += smoothstep(.5, .1, w) * smoothstep(.0, .5, e) * smoothstep(1., .75, e) * step(.45, r) * mix(vec3(.55, .85, 1.), vec3(.85, .6, 1.), h1(vec2(s, 9.))) * smoothstep(.05, .5, l) * smoothstep(0., .5, uGo) * 1.5; }
    // Planeta.
    float b = dot(ro, rd), hh = b * b - (dot(ro, ro) - 1.), near = sqrt(max(dot(ro, ro) - b * b, 0.)), grow = smoothstep(0., .55, uIn), tS = 1e3; vec3 V = -rd;
    c += (vec3(.20, .50, 1.) * exp(-max(near - 1., 0.) * 3.4) * .62 + vec3(.55, .25, 1.) * exp(-max(near - 1., 0.) * 1.3) * .16) * grow;
    if (hh > 0. && grow > .02) {
      float t = -b - sqrt(hh); tS = t; vec3 n = ro + rd * t; float sp = uTime * .10; vec3 s = vec3(n.x * cos(sp) + n.z * sin(sp), n.y, n.z * cos(sp) - n.x * sin(sp));
      vec3 w = s * 1.55 + vec3(0., uTime * .02, 0.); float x = fbm(w + 2.1 * vec3(fbm(w + 1.7), fbm(w * 1.2 + 8.3), fbm(w + 4.4))), y = fbm(s * 3.6 + x * 2.4);
      vec3 L = normalize(vec3(-.52, .66, .62)); float d = clamp(dot(n, L) * .62 + .42, 0., 1.), rim = pow(1. - max(dot(n, V), 0.), 2.6);
      vec3 base = mix(vec3(.05, .10, .52), vec3(.10, .62, 1.), smoothstep(.34, .62, x)); base = mix(base, vec3(.62, .24, .98), smoothstep(.52, .74, y) * .75); base = mix(base, vec3(.78, .97, 1.), smoothstep(.60, .78, x) * .85);
      vec3 o = base * (d * 1.25 + .10) + base * exp(-near * near * 2.) * .28; o += vec3(.45, .80, 1.) * rim * (.55 + .9 * d) + vec3(1., .45, .85) * pow(rim, 1.6) * smoothstep(.2, -.6, dot(n, L)) * .75;
      vec3 R = reflect(rd, n); o += vec3(1.) * (pow(max(dot(R, L), 0.), 60.) * .95 + pow(max(dot(R, L), 0.), 9.) * .16); o += smoothstep(.93, .985, dot(R, normalize(vec3(.75, -.15, .6)))) * vec3(.6, .85, 1.) * .22;
      c = mix(c, o, smoothstep(0., .035, hh) * grow); }
    float dr = smoothstep(.12, .95, uIn) * 1.08;
    vec3 u1 = normalize(vec3(.94, .30, .16)), v1 = normalize(cross(vec3(-.20, .84, .50), u1)), u2 = normalize(vec3(.50, .86, -.06)), v2 = normalize(cross(vec3(.80, -.44, .42), u2));
    c += ring(ro, rd, u1, v1, uRings.x, uSpin, dr, tS, vec3(.35, .82, 1.), vec3(.55, .55, 1.)).rgb + ring(ro, rd, u2, v2, uRings.y, -uSpin * .72 + 2.2, dr * smoothstep(.2, .8, uIn), tS, vec3(.78, .45, 1.), vec3(1., .50, .82)).rgb * .85;
    c += vec3(.70, .88, 1.) * uFlash * (.4 + 1.6 * exp(-far * .55)); c = c / (1. + max(max(c.r, max(c.g, c.b)) - 1., 0.)); c += (h1(f + fract(uTime)) - .5) / 220.; gl_FragColor = vec4(c, 1.);
  }`;

export class Gate {
  constructor(sys) {
    this.sys = sys; this.t = 0; this.go = 0; this.spin = .9; this.tilt = { x: 0, y: 0, gx: 0, gy: 0 };
    const v2 = (x = 0, y = 0) => ({ value: new THREE.Vector2(x, y) }), n = v => ({ value: v }); this.u = { uRes: v2(1, 1), uC: v2(), uTilt: v2(), uRings: v2(1.72, 2.16), uGlow: n(0), uR: n(100), uTime: n(0), uGo: n(0), uIn: n(0), uSpin: n(.9), uLine: n(1), uStars: n(1), uFlash: n(0) };
    this.scene = new THREE.Scene(); this.cam = new THREE.Camera();
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms: this.u, vertexShader: 'void main(){ gl_Position = vec4(position.xy, 0., 1.); }', fragmentShader: FRAG, depthTest: false, depthWrite: false })); this.mesh.frustumCulled = false; this.scene.add(this.mesh);
  }

  start() {
    const { sys } = this; this.on = true; this.last = performance.now(); sys.capPixels(1.6); document.body.classList.add('gate');
    this.move = e => { this.tilt.gx = (e.clientX / innerWidth - .5) * .55; this.tilt.gy = (e.clientY / innerHeight - .5) * .45; }; addEventListener('pointermove', this.move, { passive: true });
    this.lean = e => { if (e.gamma == null) return; this.g0 ??= [e.gamma, e.beta]; const d = (a, b) => { const x = ((a - b + 540) % 360) - 180; return clamp(x / 60, -.5, .5); }; this.tilt.gx = d(e.gamma, this.g0[0]) * .9; this.tilt.gy = d(e.beta, this.g0[1]) * .7; }; addEventListener('deviceorientation', this.lean);
    let n = 0, slow = 0; const step = now => {
      if (!this.on) return; requestAnimationFrame(step); const ms = now - this.last; this.last = now; this.draw(Math.min(.05, ms / 1000));
      if (n < 90 && ms < 250 && ++n > 20) { slow += ms; if (n === 90 && slow / 70 > 21) sys.capPixels(1); }        // aparelho lento: menos pontos, mesma fluidez
    }; requestAnimationFrame(step);
  }
  /** O planeta fica onde a página reservou o lugar dele. */
  #place(pr) {
    const s = document.getElementById('boot-orb')?.getBoundingClientRect(), { W, H } = this.sys.view; if (s?.width) this.at = { x: s.left + s.width / 2, y: s.top + s.height / 2, r: Math.min(s.width, s.height) * .215 };
    const A = this.at || { x: W / 2, y: H * .3, r: 70 }, k = this.go; const pull = ease(clamp(k / .3)), dive = clamp((k - .22) / .78), cx = A.x + (W / 2 - A.x) * ease(clamp(k / .55)), cy = A.y + (H / 2 - A.y) * ease(clamp(k / .55));
    this.u.uRes.value.set(W * pr, H * pr); this.u.uC.value.set(cx * pr, (H - cy) * pr); this.u.uR.value = A.r * (1 - .14 * pull * (1 - dive)) * Math.exp(dive ** 2.3 * Math.log(Math.hypot(W, H) * 1.5 / A.r)) * pr;
  }
  draw(dt) {
    const { u, sys } = this, k = this.go; this.t += dt; if (this.diving) this.go = Math.min(1, this.go + dt / (calm ? .5 : 1.75));
    const T = this.tilt, e = 1 - Math.exp(-dt * 4); T.x += (T.gx - T.x) * e; T.y += (T.gy - T.y) * e; this.spin += dt * (.85 + 9 * k * k);
    u.uTime.value = this.t; u.uIn.value = calm ? 1 : clamp((this.t - .15) / 1.9); u.uSpin.value = this.spin % (TAU * 100); u.uGo.value = clamp((k - .2) / .6); u.uFlash.value = clamp((k - .72) / .28) ** 2 * 2.6; u.uTilt.value.set(T.x + .10 * Math.sin(this.t * .35), T.y + .06 * Math.sin(this.t * .27 + 1));
    this.#place(sys.renderer.getPixelRatio()); sys.renderer.render(this.scene, this.cam);
  }

  /** Mergulha no planeta. No clarão chama open(), que troca a cena, e mostra o nome enquanto o mundo aparece. Um toque pula. */
  async dive(open) {
    const { sys } = this; document.getElementById('boot')?.classList.add('leaving'); sys.sound.play('startup'); this.diving = true; let quick = false;
    const veil = h('div', { id: 'flash', 'aria-hidden': 'true' }, h('div', { class: 'fl-word' }, [...'Orbiva'].map((c, i) => h('span', { text: c, style: { '--i': i } }))), h('div', { class: 'fl-sub', text: 'Seu espaço, na sua frente' })); document.body.append(veil);
    setTimeout(() => sys.sound.play('whoosh'), calm ? 0 : 620);
    for (let i = 0; i < 40 && this.go < .985; i++) await wait(50);
    veil.classList.add('full'); await wait(110); this.stop(); document.getElementById('boot')?.remove();
    open(); await wait(calm ? 60 : 220); veil.classList.add('open'); sys.sound.play('land');
    await Promise.race([wait(calm ? 900 : 2100), new Promise(r => setTimeout(() => addEventListener('pointerdown', () => { quick = true; r(); }, { once: true }), 300))]);
    veil.classList.add('gone'); setTimeout(() => veil.remove(), 700); await wait(quick ? 120 : 420);
  }
  stop() { this.on = false; document.body.classList.remove('gate'); removeEventListener('pointermove', this.move); removeEventListener('deviceorientation', this.lean); this.sys.capPixels(0); this.mesh.geometry.dispose(); this.mesh.material.dispose(); }

  /** Desenha a cena em uma imagem. o: { x, y } em fração da imagem, r em fração do lado menor, e time, spin, line, stars, rings, glow. */
  shot(w, h_, o = {}) {
    const R = this.sys.renderer, t = new THREE.WebGLRenderTarget(w, h_, { depthBuffer: false }), u = this.u, m = Math.min(w, h_), keep = Object.fromEntries(Object.entries(u).map(([k, v]) => [k, v.value.clone?.() ?? v.value]));
    u.uRes.value.set(w, h_); u.uC.value.set((o.x ?? .5) * w, (o.y ?? .5) * h_); u.uR.value = (o.r ?? .235) * m; u.uTime.value = o.time ?? 6; u.uIn.value = 1; u.uGo.value = u.uFlash.value = 0; u.uSpin.value = o.spin ?? 1.2; u.uLine.value = o.line ?? 1; u.uStars.value = o.stars ?? 1; u.uTilt.value.set(...(o.tilt || [0, 0])); u.uRings.value.set(...(o.rings || [1.72, 2.16])); u.uGlow.value = o.glow || 0;
    const old = R.getRenderTarget(); R.setRenderTarget(t); R.render(this.scene, this.cam); const px = new Uint8Array(w * h_ * 4); R.readRenderTargetPixels(t, 0, 0, w, h_, px); R.setRenderTarget(old); t.dispose(); for (const k in u) keep[k].isVector2 ? u[k].value.copy(keep[k]) : (u[k].value = keep[k]);
    const c = document.createElement('canvas'); c.width = w; c.height = h_; const g = c.getContext('2d'), im = g.createImageData(w, h_), row = w * 4; for (let y = 0; y < h_; y++) im.data.set(px.subarray((h_ - 1 - y) * row, (h_ - y) * row), y * row); g.putImageData(im, 0, 0); return c;
  }
}
