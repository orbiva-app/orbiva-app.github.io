/**
 * cinema-rooms.js: as salas do modo cinema. Só é baixado quando alguém entra no cinema.
 *
 *   Sala de cinema   arquibancada de poltronas, cortina que abre, arandelas que apagam, teto de estrelas e o feixe do projetor
 *   Drive-in         carros, varal de luzes, árvores e estrelas; você assiste de cima do capô do seu
 *   Mundos           os mesmos do app (espaço, mar, cidade, neve), com a tela flutuando
 *
 * A luz de tudo vem da tela: cada ponto da sala recebe a cor que o vídeo tem agora na esquerda e na direita.
 * A sala fica parada na origem, e é a câmera que muda de lugar: por isso o cinema desenha com uma câmera própria.
 * Medidas em metros. O centro da tela fica em (0, Y, 0) e o público olha para -z.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { World, PASS, NOISE, makeWorld } from './worlds.js';

const { clamp, lerp } = THREE.MathUtils, TAU = Math.PI * 2;
const PLAIN = 0, WALL = 1, ROOF = 2, FLOOR = 3, GLOW = 4, GLOSS = 5, LAMP = 6, PAINT = 7, CLOTH = 8;

/** Junta formas num corpo só. Cada parte traz cor (linear) e tipo de material. */
const part = (g, [r, gr, b], kind = PLAIN, shade) => {
  g = g.index ? g.toNonIndexed() : g; const n = g.attributes.position.count, c = new Float32Array(n * 3), k = new Float32Array(n).fill(kind), P = g.attributes.position;
  for (let i = 0; i < n; i++) { const s = shade ? shade(P.getX(i), P.getY(i), P.getZ(i)) : 1; c.set([r * s, gr * s, b * s], i * 3); }
  g.deleteAttribute('uv'); g.setAttribute('aC', new THREE.BufferAttribute(c, 3)); g.setAttribute('aK', new THREE.BufferAttribute(k, 1)); return g;
};
const box = (w, h, d, x, y, z) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
const soft = (w, h, d, r, x, y, z, tilt = 0) => new RoundedBoxGeometry(w, h, d, 1, r).rotateX(tilt).translate(x, y, z);

const LIT_V = /* glsl */`
  attribute vec3 aC; attribute float aK; varying vec3 vP, vN, vC; varying float vK;
  void main() {
    vC = aC; vK = aK; vec4 p = vec4(position, 1.); vec3 n = normal;
    #ifdef USE_INSTANCING
      p = instanceMatrix * p; n = mat3(instanceMatrix) * n;
    #endif
    #ifdef USE_INSTANCING_COLOR
      if (aK > 6.5 && aK < 7.5) vC *= instanceColor;
    #endif
    vP = p.xyz; vN = n; gl_Position = projectionMatrix * modelViewMatrix * p;
  }`;
/** Luz da tela como duas metades coloridas, e o reflexo dela nas partes brilhantes. uS: altura do centro, meia largura, meia altura. */
const LIGHT = /* glsl */`
  varying vec3 vP, vN, vC; varying float vK; uniform vec3 uL, uR, uS; uniform float uTime, uHouse; ${NOISE}
  vec3 lit(vec3 p, vec3 n, float wrap) {
    vec3 c = vec3(0.);
    for (int i = 0; i < 2; i++) { vec3 d = vec3((i == 0 ? -.5 : .5) * uS.y, uS.x, 0.) - p; float r2 = dot(d, d); d /= sqrt(r2); c += (i == 0 ? uL : uR) * max((dot(n, d) + wrap) / (1. + wrap), 0.) * (.2 + .8 * max(-d.z, 0.)) * 17. / (r2 + 9.); }
    return c;
  }
  vec3 mirror(vec3 p, vec3 n, float base) {
    vec3 v = normalize(p - cameraPosition), r = reflect(v, n); if (r.z > -.02) return vec3(0.);
    float t = -p.z / r.z; vec2 q = vec2(p.x + r.x * t, p.y + r.y * t - uS.x) / uS.yz; float m = smoothstep(1.3, .75, abs(q.x)) * smoothstep(1.4, .65, abs(q.y));
    return mix(uL, uR, clamp(q.x * .5 + .5, 0., 1.)) * m * (base + (1. - base) * pow(1. - max(dot(-v, n), 0.), 4.));
  }
  vec4 show(vec3 c) { return vec4(pow(max(c, 0.), vec3(.4545)) + (h1(gl_FragCoord.xy + fract(uTime)) - .5) / 170., 1.); }`;

/** Sala com lugar marcado: a tela tem tamanho e posição fixos, e a pessoa escolhe a distância. */
class Theater extends World {
  constructor(sys) { super(sys); this.seat = true; this.open = 0; this.house = 1; }
  lights() { Object.assign(this.u, { uL: { value: new THREE.Vector3() }, uR: { value: new THREE.Vector3() }, uS: { value: new THREE.Vector3(this.Y, this.W / 2, this.H / 2) }, uHouse: { value: 1 }, uOpen: { value: 0 } }); this.w = this.W; this.h = this.H; }
  body(parts, frag, order = 0) { return this.add(mergeGeometries(parts), this.mat(LIT_V, LIGHT + frag, { side: THREE.DoubleSide }), order); }
  /** Tamanho da tela em metros para o formato do vídeo. */
  screen(ar) { const w = Math.min(this.W, this.H * ar); this.w = w; this.h = w / ar; this.u.uS.value.set(this.Y, w / 2, this.h / 2); return { w, h: this.h }; }
  /** Ponto de vista para uma distância z: altura dos olhos, distância e subida até o centro da tela. */
  at(z) { const eye = this.eye(z), up = this.Y - eye; return { eye, dist: Math.hypot(up, z), rise: Math.atan2(up, z) }; }
  /** l, r: cor da tela em cada lado (0 a 255). lamp: o quanto a sala fica acesa durante o vídeo. open: a cortina abre. */
  light(dt, l, r, playing, lamp, open) {
    const { u } = this, k = 1 - Math.exp(-dt * 7); [[u.uL, l], [u.uR, r]].forEach(([q, c]) => { const v = q.value; v.x += ((c[0] / 255) ** 2.2 - v.x) * k; v.y += ((c[1] / 255) ** 2.2 - v.y) * k; v.z += ((c[2] / 255) ** 2.2 - v.z) * k; });
    this.house += clamp((playing ? lamp : Math.max(lamp, .5)) - this.house, -dt * .42, dt * .7); u.uHouse.value = this.house * this.house * (3 - 2 * this.house);
    this.open += clamp((open ? 1 : 0) - this.open, 0, dt / 2.6); const o = this.open; u.uOpen.value = o * o * (3 - 2 * o);
  }
  /** Quanto da tela a cortina já descobriu. */
  get gap() { const o = this.u.uOpen.value; return (-.12 + o * (this.w / 2 + .40)) / (this.w / 2); }
}

/* ================================================================== sala de cinema */

const ROWS = 14, Z0 = 5, STEP = 1.15, LIFT = .32, HALF = 8.3, DEEP = 23, TOP = 10.2;
const floorAt = z => Math.max(0, Math.round((z - Z0) / STEP) + 1) * LIFT;

class CineHall extends Theater {
  get W() { return 12.6; } get H() { return 7.09; } get Y() { return 4.75; }
  eye(z) { return 1.22 + LIFT + (z - .3 - Z0) / STEP * LIFT; }
  range() { return [Z0 + STEP * .3, Z0 + STEP * (ROWS - 2)]; }
  /** Tamanho 1 é o meio da sala. */
  spot(size) { const [a, b] = this.range(), z = clamp(11.6 / size, a, b); return Z0 + Math.round((z - Z0) / STEP) * STEP + .12; }
  build() {
    this.lights(); const P = [], dark = [.028, .020, .026], carpet = [.075, .014, .024], wood = [.09, .045, .022];
    // Chão, degraus e fios de luz nos corredores.
    P.push(part(box(HALF * 2, .1, Z0 + .6, 0, -.05, (Z0 - .6) / 2), carpet, FLOOR));
    for (let i = 0; i < ROWS + 2; i++) {
      const z = Z0 + i * STEP, y = (i + 1) * LIFT; P.push(part(box(HALF * 2, y, STEP, 0, y / 2, z), carpet, FLOOR));
      for (const s of [-1, 1]) P.push(part(box(1.1, .022, .022, s * 7.55, y - .02, z - STEP / 2 - .012), [1., .62, .28], GLOW));
    }
    // Paredes, teto, fundo com a janela do projetor e palco.
    for (const s of [-1, 1]) P.push(part(new THREE.PlaneGeometry(DEEP + 1, TOP).rotateY(-s * Math.PI / 2).translate(s * HALF, TOP / 2, DEEP / 2 - .5), [.115, .030, .045], WALL));
    P.push(part(new THREE.PlaneGeometry(HALF * 2, DEEP + 1).rotateX(Math.PI / 2).translate(0, TOP, DEEP / 2 - .5), [.012, .012, .02], ROOF), part(new THREE.PlaneGeometry(HALF * 2, TOP).rotateY(Math.PI).translate(0, TOP / 2, DEEP), dark), part(new THREE.PlaneGeometry(HALF * 2, TOP).translate(0, TOP / 2, -.75), [.012, .009, .012]));
    P.push(part(box(1.5, .62, .1, 0, 8.7, DEEP - .05), [.16, .13, .1]), part(box(1.1, .34, .12, 0, 8.7, DEEP - .07), [1., .95, .86], GLOW));
    P.push(part(box(HALF * 2, .62, 2.1, 0, .31, .35), wood, GLOSS), part(box(HALF * 2, .03, .05, 0, .6, 1.41), [1., .55, .22], LAMP));
    // Arandelas: corpo de metal com luz para cima e para baixo.
    for (let i = 0; i < 6; i++) for (const s of [-1, 1]) { const z = 2.6 + i * 3.4, y = Math.max(0, (z - Z0) / STEP + 1) * LIFT + 2.7; P.push(part(new THREE.CylinderGeometry(.085, .085, .5, 14).translate(s * (HALF - .13), y, z), [.32, .22, .12]), part(new THREE.CylinderGeometry(.07, .07, .54, 12).translate(s * (HALF - .13), y, z), [1., .72, .42], LAMP)); }
    // Saídas.
    for (const s of [-1, 1]) { P.push(part(box(.05, 2.3, 1.15, s * (HALF - .02), 1.15, 3.9), [.022, .012, .010])); this.add(new THREE.PlaneGeometry(.74, .27).rotateY(-s * Math.PI / 2).translate(s * (HALF - .05), 2.62, 3.9), new THREE.MeshBasicMaterial({ map: this.sign ??= this.label('SAÍDA') }), 2); }
    this.body(P, `
      void main() {
        vec3 n = normalize(vN), p = vP, base = vC, c; float house = max(uHouse, .035); if (dot(n, cameraPosition - p) < 0.) n = -n;
        if (vK > 3.5 && vK < 4.5) { gl_FragColor = show(vC * .8); return; }
        if (vK > 5.5 && vK < 6.5) { gl_FragColor = show(vC * (.05 + 1.5 * uHouse)); return; }
        vec3 warm = vec3(1., .60, .30); float amb = .16 + .10 * n.y;
        if (vK > .5 && vK < 1.5) {                                     // tecido em pregas, com o cone de luz de cada arandela
          float f = sin(p.z * 15.7), low = max(0., (p.z - 5.) / 1.15 + 1.) * .32, h = p.y - low; n = normalize(n + vec3(0., 0., f * .75)); base *= .72 + .4 * f * f; base = mix(base, vec3(.05, .024, .014), step(h, 1.05)); base += step(abs(h - 1.09), .03) * vec3(.16, .09, .04);
          float q = (fract((p.z - .9) / 3.4) - .5) * 3.4, v = h - 2.7, cone = exp(-q * q / (.05 + .30 * abs(v))) * exp(-abs(v) * .85) * smoothstep(.16, .34, abs(v)); amb = .10 + 7. * cone;
        } else if (vK > 1.5 && vK < 2.5) {                               // teto de estrelas
          vec2 g = p.xz * 2.1, id = floor(g); float r = h1(id), d = length(fract(g) - .3 - .4 * vec2(fract(r * 7.), fract(r * 13.))), w = fwidth(g.x) + .02; float s = step(.55, r) * smoothstep(w * 1.1, 0., d) * (.55 + .45 * sin(uTime * (.4 + r * 1.6) + r * 40.)) * min(1., .055 / w);
          gl_FragColor = show(base * (.4 + lit(p, n, .3) * 1.1) + s * vec3(.75, .85, 1.) * (.30 + .5 * r) * (1. - .6 * uHouse)); return;
        } else if (vK > 2.5 && vK < 3.5) { float m = n2(p.xz * 34.) * .5 + n2(p.xz * 5.) * .5; base *= .6 + .8 * m; amb *= 1.1; }
        c = base * (warm * house * amb * 1.5 + lit(p, n, .12) * 2.3);
        if (vK > 4.5 && vK < 5.5) c += mirror(p, n, .10) * .55 + base * .25 * n2(vec2(p.x * 3., p.z * 60.)) * house;
        gl_FragColor = show(c);
      }`);
    this.seats(); this.curtains(); this.beam(); this.lap();
  }
  label(text) {
    const c = document.createElement('canvas'); c.width = 256; c.height = 96; const g = c.getContext('2d'); g.fillStyle = '#04170c'; g.fillRect(0, 0, 256, 96); g.font = '700 62px -apple-system, "Segoe UI", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#3fd98a'; g.fillText(text, 128, 51);
    const t = new THREE.CanvasTexture(c); this.made.push(t); return t;
  }
  seats() {
    const V = [.20, .010, .022], M = [.03, .028, .032], sh = (x, y) => .3 + .7 * clamp(y / .8, 0, 1);
    const g = mergeGeometries([part(soft(.58, .74, .15, .07, 0, .74, .30, .14), V, CLOTH, sh), part(soft(.54, .15, .52, .06, 0, .40, 0), V, CLOTH, sh), part(soft(.075, .10, .50, .035, -.315, .63, .02), M, CLOTH, sh), part(soft(.075, .10, .50, .035, .315, .63, .02), M, CLOTH, sh), part(box(.06, .58, .34, -.315, .30, .04), M), part(box(.06, .58, .34, .315, .30, .04), M)].map(q => (q.deleteAttribute('uv'), q)));
    const N = 19, mesh = this.chairs = new THREE.InstancedMesh(g, this.mat(LIT_V, LIGHT + `
      void main() {
        vec3 n = normalize(vN), v = normalize(cameraPosition - vP); if (dot(n, v) < 0.) n = -n; float rim = pow(1. - max(dot(n, v), 0.), 3.), house = max(uHouse, .03);
        vec3 k = lit(vP, n, .25), c = vC * (vec3(1., .62, .34) * house * (.20 + .16 * n.y) * 1.6 + k * 3.4) + rim * (k * .16 + vC * house * vec3(1., .6, .3) * .8); gl_FragColor = show(c);
      }`), ROWS * N), m = new THREE.Matrix4(); mesh.frustumCulled = false; this.group.add(mesh);
    for (let r = 0; r < ROWS; r++) for (let i = 0; i < N; i++) mesh.setMatrixAt(r * N + i, m.makeTranslation((i - (N - 1) / 2) * .705, (r + 1) * LIFT, Z0 + r * STEP + .05));
    mesh.instanceMatrix.needsUpdate = true;
  }
  curtains() {
    // De cada lado, o pano vai da parede até a borda da tela. As pregas apertam quando ele abre.
    const g = new THREE.PlaneGeometry(1, 1, 90, 1), V = `uniform float uOpen; uniform vec3 uS; uniform float uSide; varying vec3 vP; varying vec2 vUv; void main(){ vUv = uv; float a = mix(-.12, uS.y + .28, uOpen), x = mix(a, 8.3, uv.x), y = mix(.62, 9.0, uv.y);
      vP = vec3(x * uSide, y, .30 + .11 * sin(uv.x * 82.)); gl_Position = projectionMatrix * modelViewMatrix * vec4(vP, 1.); }`, F = `varying vec3 vP; varying vec2 vUv; uniform vec3 uL, uR, uS; uniform float uHouse, uSide, uTime, uOpen; ${NOISE} void main(){
      float f = vUv.x * 82., c1 = cos(f), up = .5 + .5 * sin(f); vec3 e = uSide < 0. ? uL : uR; float away = max(abs(vP.x) - uS.y, 0.), side = clamp(-c1 * .9 + .25, 0., 1.);
      vec3 base = vec3(.24, .010, .026) * (.35 + .65 * up), c = base * (vec3(1., .56, .30) * (max(uHouse, .04) * (.16 + .55 * exp(-pow((vP.y - .6) * .42, 2.)))) + e * exp(-away * 1.1) * side * 2.6 * uOpen);
      gl_FragColor = vec4(pow(c, vec3(.4545)) + (h1(gl_FragCoord.xy) - .5) / 170., 1.); }`;
    for (const s of [-1, 1]) this.add(g, this.mat(V, F, { side: THREE.DoubleSide }, { uSide: { value: s } }), 1);
    // Bandô em ondas, na frente da cortina.
    this.add(new THREE.PlaneGeometry(HALF * 2, 1.6, 1, 1).translate(0, TOP - .8, .75), this.mat(PASS, `varying vec3 vP; varying vec2 vUv; uniform vec3 uL, uR; uniform float uHouse; ${NOISE} void main(){
      float k = vUv.x * 9., q = fract(k) - .5, hem = .30 - .30 * sqrt(max(0., 1. - q * q * 4.)); if (vUv.y < hem) discard; float f = .5 + .5 * sin((vUv.y * 2.2 + q * q * 9.) * 14.), gold = smoothstep(.055, .035, vUv.y - hem);
      vec3 c = mix(vec3(.20, .009, .022) * (.3 + .7 * f), vec3(.42, .24, .07), gold); c *= vec3(1., .6, .33) * max(uHouse, .04) * .55 + mix(uL, uR, vUv.x) * .22; gl_FragColor = vec4(pow(c, vec3(.4545)), 1.); }`, { side: THREE.DoubleSide }), 2);
  }
  /** Feixe do projetor: três pirâmides, uma dentro da outra, e poeira que brilha ao passar por ele. */
  beam() {
    const A = [0, 8.7, DEEP - .2], pos = [], C = [[-1, -1], [1, -1], [1, 1], [-1, 1]]; for (const k of [1, .68, .38]) for (let i = 0; i < 4; i++) { const a = C[i], b = C[(i + 1) % 4]; pos.push(0, 0, 1, a[0] * k, a[1] * k, 0, b[0] * k, b[1] * k, 0); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    this.add(g, this.mat('uniform vec3 uS, uA; varying vec3 vP; void main(){ vP = mix(vec3(position.x * uS.y, uS.x + position.y * uS.z, .4), uA, position.z); gl_Position = projectionMatrix * modelViewMatrix * vec4(vP, 1.); }',
      `varying vec3 vP; uniform vec3 uL, uR; uniform float uTime, uHouse, uOpen; ${NOISE} void main(){ float k = clamp(vP.z / ${DEEP.toFixed(1)}, 0., 1.), d = n3(vP * vec3(.9, .9, .35) + vec3(uTime * .06, uTime * .03, 0.)); vec3 c = mix(uL, uR, clamp(vP.x / 12. + .5, 0., 1.));
      gl_FragColor = vec4(pow(c + .02, vec3(.4545)) * (.004 + .040 * k * k) * (.45 + 1.1 * d) * uOpen * (1. - uHouse * .75), 1.); }`, { transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }, { uA: { value: new THREE.Vector3(...A) } }), 6);
    this.points(150, () => { const k = .12 + Math.random() * .75, x = (Math.random() * 2 - 1) * (1 - k), y = (Math.random() * 2 - 1) * (1 - k); return [x * 6, lerp(4.75 + y * 3.4, A[1], k), lerp(.4, A[2], k)]; },
      'p += vec3(sin(uTime * .21 + aS.x * 40.), cos(uTime * .17 + aS.y * 40.), sin(uTime * .13 + aS.z * 40.)) * .35; size = 5. + aS.w * 6.; vA = .10 + .22 * pow(.5 + .5 * sin(uTime * (.4 + aS.x) + aS.y * 30.), 3.);', 'float g = pow(max(0., 1. - d), 2.); gl_FragColor = vec4(vec3(1., .95, .88), g * vA);', {}, 7);
  }
  /** Balde de pipoca no braço da poltrona, para quem olha para baixo. */
  lap() {
    const P = [], N = 14; for (let i = 0; i < N; i++) P.push(part(new THREE.CylinderGeometry(.105, .078, .2, 2, 1, true, i / N * TAU, TAU / N), i % 2 ? [.62, .02, .03] : [.8, .76, .7]));
    let s = 7; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647; for (let i = 0; i < 46; i++) { const a = rnd() * TAU, r = Math.sqrt(rnd()) * .088, q = .016 + rnd() * .012; P.push(part(new THREE.IcosahedronGeometry(q, 0).scale(1, .8 + rnd() * .4, 1).rotateX(rnd() * 3).translate(Math.sin(a) * r, .10 + (.09 - r) * .5 + rnd() * .012, Math.cos(a) * r), rnd() > .3 ? [.9, .80, .52] : [.86, .62, .22])); }
    this.pop = this.body(P, 'void main(){ vec3 n = normalize(vN); if (dot(n, cameraPosition - vP) < 0.) n = -n; gl_FragColor = show(vC * (vec3(1., .66, .4) * max(uHouse, .05) * .35 + lit(vP, n, .3) * 3.2)); }', 3);
    this.pop.material.vertexShader = LIT_V.replace('vP = p.xyz;', 'vP = (modelMatrix * p).xyz;');
  }
  sit(z) { this.pop.position.set(.34, this.eye(z) - .50, z - .36); }
}

/* ================================================================== drive-in */

class DriveIn extends Theater {
  get W() { return 14.4; } get H() { return 8.1; } get Y() { return 5.25; }
  eye() { return 2.2; }
  range() { return [8, 21]; }
  spot(size) { const [a, b] = this.range(); return clamp(14.5 / size, a, b); }
  build() {
    this.lights();
    this.sky(`
      float band = exp(-pow(dot(d, normalize(vec3(.55, .5, .62))) * 2.8, 2.)), n = fbm(d * 3.4 + 2.), y = max(d.y, 0.); c = mix(vec3(.115, .075, .165), vec3(.012, .020, .060), pow(y, .42)); c += vec3(.20, .07, .06) * exp(-y * 11.) * (.6 + .4 * d.x);
      c += band * mix(vec3(.05, .05, .13), vec3(.24, .19, .30), n) * smoothstep(.25, .75, n) * .55 * smoothstep(.02, .3, y); c += (stars(d, 150., .984) * vec3(.8, .87, 1.) + stars(d, 85., .991) * vec3(1., .9, .78) + stars(d, 230., .972) * .4) * smoothstep(.02, .22, y);
      float m = dot(d, normalize(vec3(.62, .52, -.62))); c = mix(c, vec3(1., .95, .82) * (.82 + .18 * n3(d * 90.)), smoothstep(.99905, .9992, m)); c += vec3(.5, .45, .38) * pow(max(m, 0.), 420.) * .55 + vec3(.2, .19, .2) * pow(max(m, 0.), 40.) * .25;
      float hill = .035 + .055 * n2(vec2(a * 2.2 + 9., 1.)) + .018 * n2(vec2(a * 9., 4.)); c = mix(c, vec3(.020, .024, .052), smoothstep(hill + .003, hill, d.y));
      float t = a * 46., id = floor(t), hh = .022 + .05 * h1(vec2(id, 7.)) * smoothstep(.15, .5, abs(a)), w = 1. - abs(fract(t) - .5) * 2.; float tr = hh * smoothstep(0., 1., w * (.75 + .25 * step(.5, fract(d.y * 190.)))); c = mix(c, vec3(.006, .010, .016), smoothstep(tr + .002, tr, d.y));`);
    this.points(90, () => { const a = Math.random() * TAU, y = .15 + Math.random() * .8, r = Math.sqrt(1 - y * y); return [Math.sin(a) * r * 180, y * 180, Math.cos(a) * r * 180]; }, 'size = 700. + aS.x * 1300.; vA = pow(.5 + .5 * sin(uTime * (.4 + aS.y * 1.6) + aS.z * 40.), 2.) * .8;', 'float g = pow(max(0., 1. - d), 3.); gl_FragColor = vec4(mix(vec3(.75, .86, 1.), vec3(1., .86, .7), vS.w), g * vA);');
    const P = [part(new THREE.CircleGeometry(150, 60).rotateX(-Math.PI / 2), [.040, .040, .050], FLOOR)], steel = [.10, .11, .13];
    // Estrutura da tela: moldura clara, travessas e pernas em X.
    P.push(part(box(15.6, 9.3, .34, 0, this.Y, -.42), [.16, .17, .2])); for (const x of [-6.6, -2.2, 2.2, 6.6]) P.push(part(box(.26, 3.2, .26, x, .6, -.75), steel), part(box(.16, 7.4, .16, x, 3.2, -2.1).rotateX(0), steel));
    for (const [a, b] of [[-6.6, -2.2], [-2.2, 2.2], [2.2, 6.6]]) for (const s of [-1, 1]) P.push(part(new THREE.CylinderGeometry(.05, .05, 4.7, 6).rotateZ(s * 1.25).translate((a + b) / 2, .75, -.7), steel));
    // Quiosque com janela acesa e toldo listrado.
    P.push(part(box(4.6, 2.7, 3, -14.5, 1.35, 9), [.20, .10, .07]), part(box(.06, 1.1, 2.3, -12.18, 1.65, 9), [1., .66, .30], GLOW), part(box(.5, .1, 2.6, -12, 1.06, 9), [.3, .2, .12])); for (let i = 0; i < 9; i++) P.push(part(new THREE.BoxGeometry(1.1, .05, .335).rotateZ(-.42).translate(-11.8, 2.55, 7.66 + i * .335), i % 2 ? [.7, .7, .66] : [.62, .03, .05]));
    // Postes e varal de luzes.
    const bulbs = []; for (const s of [-1, 1]) { for (let i = 0; i < 5; i++) P.push(part(new THREE.CylinderGeometry(.05, .07, 5, 8).translate(s * 10.6, 2.5, 2 + i * 6), steel));
      for (let i = 0; i < 4; i++) for (let j = 0; j < 8; j++) { const k = j / 8, y = 4.9 - Math.sin(k * Math.PI) * .85, z = 2 + (i + k) * 6; bulbs.push([s * 10.6, y, z]); P.push(part(new THREE.IcosahedronGeometry(.07, 1).translate(s * 10.6, y - .07, z), [1., .70, .34], LAMP)); } }
    this.body(P, `
      void main() {
        vec3 n = normalize(vN), p = vP, base = vC; if (dot(n, cameraPosition - p) < 0.) n = -n; if (vK > 3.5 && vK < 4.5) { gl_FragColor = show(vC * .85); return; } if (vK > 5.5 && vK < 6.5) { gl_FragColor = show(vC * (.25 + 1.6 * uHouse)); return; }
        float house = .22 + uHouse, lane = exp(-pow((abs(p.x) - 10.6) * .32, 2.)) * smoothstep(-6., 3., p.z) * smoothstep(34., 24., p.z); vec3 amb = vec3(.030, .042, .090) * (.6 + .5 * n.y) + vec3(1., .62, .30) * lane * house * .34 * exp(-max(p.y - 4., 0.));
        amb += vec3(1., .6, .28) * .8 * exp(-length(p.xz - vec2(-11., 9.)) * .42);
        if (vK > 2.5) { float g = n2(p.xz * 11.) * .5 + n2(p.xz * 43.) * .3 + n2(p.xz * 2.) * .35, far = length(p.xz); base *= .35 + 1.1 * g; float line = smoothstep(.09, .05, abs(abs(p.x) - 1.55)) * step(3., p.z) * step(p.z, 24.) * (.5 + .5 * n2(p.xz * 6.)); base = mix(base, vec3(.34), line * .5);
          vec3 c = base * (amb * 1.7 + lit(p, n, .1) * 3.2) + mirror(p, normalize(n + vec3(n2(p.xz * 6.) - .5, 0., n2(p.zx * 6.) - .5) * .12), .02) * .10 * smoothstep(.42, .7, n2(p.xz * .7)); gl_FragColor = show(mix(vec3(.0035, .0045, .010), c, exp(-far * .020))); return; }
        gl_FragColor = show(base * (amb * 1.8 + lit(p, n, .1) * 2.6));
      }`);
    this.points(bulbs.length, i => bulbs[i], 'size = 62. + aS.x * 16.; p.y -= .07; vA = .30 + .06 * sin(uTime * 2. + aS.y * 40.);', 'float g = pow(max(0., 1. - d), 2.6); gl_FragColor = vec4(vec3(1., .66, .32), g * vA);', {}, 6);
    this.points(46, () => [(Math.random() - .5) * 26, .4 + Math.random() * 1.6, 1 + Math.random() * 22], 'p += vec3(sin(uTime * .5 + aS.x * 40.), sin(uTime * .8 + aS.y * 40.) * .4, cos(uTime * .4 + aS.z * 40.)) * .8; size = 13.; vA = pow(max(0., sin(uTime * (.6 + aS.w) + aS.x * 60.)), 4.);', 'float g = pow(max(0., 1. - d), 2.); gl_FragColor = vec4(vec3(.75, 1., .35), g * vA);', {}, 7);
    this.cars(); this.mine();
  }
  cars() {
    const S = new THREE.Shape([[-2.12, .34], [-2.14, .74], [-1.95, .86], [-.75, .96], [1.92, .93], [2.10, .80], [2.12, .36]].map(p => new THREE.Vector2(...p))), T = new THREE.Shape([[-1.0, .92], [-.36, 1.37], [.78, 1.40], [1.52, .92]].map(p => new THREE.Vector2(...p)));
    const ex = (s, w, b) => new THREE.ExtrudeGeometry(s, { depth: w - b * 2, bevelEnabled: true, bevelThickness: b, bevelSize: b * .6, bevelSegments: 2 }).translate(0, 0, -(w - b * 2) / 2).rotateY(-Math.PI / 2);
    const parts = [part(ex(S, 1.78, .12), [1, 1, 1], PAINT), part(ex(T, 1.42, .16), [.012, .014, .02], GLOSS), part(soft(1.16, .05, .9, .02, 0, 1.44, .22), [1, 1, 1], PAINT)];
    for (const s of [-1, 1]) { parts.push(part(box(.40, .13, .04, s * .62, .72, 2.19), [1., .05, .03], GLOW), part(box(.36, .10, .04, s * .62, .60, 2.18), [.42, .38, .36])); for (const z of [-1.32, 1.32]) parts.push(part(new THREE.CylinderGeometry(.33, .33, .2, 18).rotateZ(Math.PI / 2).translate(s * .82, .33, z), [.012, .012, .014]), part(new THREE.CylinderGeometry(.18, .18, .21, 12).rotateZ(Math.PI / 2).translate(s * .825, .33, z), [.3, .3, .33])); }
    const spots = []; for (const z of [5.2, 10.6, 16, 21.4]) for (const x of [-8.6, -5.9, -3.2, 3.2, 5.9, 8.6]) if (Math.abs(Math.sin(x * 12.9 + z * 78.2)) > .22) spots.push([x, z]);
    const mesh = new THREE.InstancedMesh(mergeGeometries(parts), this.mat(LIT_V, LIGHT + `
      void main() {
        vec3 n = normalize(vN), v = normalize(cameraPosition - vP); if (vK > 3.5 && vK < 4.5) { gl_FragColor = show(vC * .55); return; } if (dot(n, v) < 0.) n = -n;
        vec3 c = vC * (vec3(.045, .06, .12) * (.7 + .5 * n.y) + vec3(1., .62, .3) * (.05 + .10 * uHouse) * max(n.y, .1) + lit(vP, n, .15) * 2.4); float shine = step(4.5, vK);
        c += shine * (mirror(vP, n, .05) * .8 + pow(1. - max(dot(n, v), 0.), 4.) * vec3(.05, .06, .11)); gl_FragColor = show(c);
      }`), spots.length), m = new THREE.Matrix4(), e = new THREE.Euler(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1), col = new THREE.Color(), tones = [0x8c1220, 0x0f3f86, 0xb9b2a2, 0x14532e, 0x16181e, 0xb5711a, 0x3c7f8e, 0x6b1f58];
    spots.forEach(([x, z], i) => { m.compose(new THREE.Vector3(x, 0, z), q.setFromEuler(e.set(0, Math.sin(i * 7.1) * .05, 0)), one); mesh.setMatrixAt(i, m); mesh.setColorAt(i, col.setHex(tones[(i * 5) % tones.length])); }); mesh.frustumCulled = false; this.group.add(mesh);
  }
  /** O seu carro: capô e painel, vistos de dentro. */
  mine() {
    const red = [.34, .012, .02], P = [part(soft(1.72, .34, 1.55, .15, 0, -1.02, -1.85, -.05), red, PAINT), part(soft(.5, .05, 1.35, .024, 0, -.845, -1.85, -.05), red, PAINT), part(soft(1.62, .20, .36, .08, 0, -.80, -.98), [.045, .022, .016], CLOTH), part(new THREE.TorusGeometry(.185, .017, 8, 32).rotateX(-.5).translate(-.40, -.66, -.72), [.05, .045, .04], GLOSS), part(new THREE.CylinderGeometry(.045, .045, .03, 14).rotateX(1.07).translate(-.40, -.665, -.725), [.45, .42, .38], GLOSS), part(box(.32, .016, .016, -.40, -.66, -.72), [.4, .38, .35], GLOSS)];
    for (const [x, w] of [[-.40, .12], [.02, .2]]) P.push(part(box(w, .05, .012, x, -.755, -.795), [.10, .55, .45], GLOW)); for (const s of [-1, 1]) P.push(part(new THREE.SphereGeometry(.10, 14, 10).scale(1, .8, 1.3).translate(s * .70, -.90, -2.55), [.5, .5, .52], GLOSS));
    this.car = this.body(P, 'void main(){ vec3 n = normalize(vN), v = normalize(cameraPosition - vP); if (dot(n, v) < 0.) n = -n; if (vK > 3.5 && vK < 4.5) { gl_FragColor = show(vC * .5); return; } vec3 c = vC * (vec3(.05, .06, .11) * (.8 + .5 * n.y) + vec3(1., .72, .5) * uHouse * .035 + lit(vP, n, .2) * 2.8); if (vK > 4.5 && vK < 7.5) c += mirror(vP, n, .07) * .85; gl_FragColor = show(c); }', 3);
    this.car.material.vertexShader = LIT_V.replace('vP = p.xyz;', 'vP = (modelMatrix * p).xyz;');
  }
  sit(z) { this.car.position.set(0, this.eye(z), z); }
}

/** Monta uma sala. Os mundos do app também servem de sala. */
export function makeRoom(id, sys) { const room = id === 'hall' ? new CineHall(sys) : id === 'drive' ? new DriveIn(sys) : makeWorld(id, sys); room.setTheme('night', true); return room; }
