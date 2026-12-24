/**
 * world-bed.js: Cama no oceano. Uma cama de dossel flutuando em mar aberto, com chuva forte, céu fechado e luz quente.
 *
 *   chegada   a pessoa começa acima das nuvens, sob a lua, desce devagar por dentro delas e pousa na cama
 *   lugar     a pessoa fica recostada sempre no mesmo ponto da cama (SEAT), com qualquer altura escolhida nos ajustes
 *   balanço   a cama gira em torno dos olhos de quem está nela e o mar sobe e desce em volta: a vista não sai do lugar
 *   céu       com a chuva no zero as nuvens abrem: lua e estrelas à noite, sol baixo de dia
 *   custo     mar, chuva e nuvens são animados na placa de vídeo; a textura de nuvens é desenhada uma vez
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { World, PASS, NOISE } from './worlds.js';
import { BedLife } from './bed-life.js';

const { clamp, smoothstep } = THREE.MathUtils, TAU = Math.PI * 2;
/** Ondas longas e lentas: direção x, direção z, número de onda, altura, velocidade. As mesmas no shader e aqui, para a cama acompanhar o mar. */
const WAVES = [[.28, .96, .20, .40, .82], [-.52, .85, .37, .21, 1.05], [.88, .47, .66, .11, 1.42], [-.95, .30, 1.25, .045, 2.0]];
const SEA = /* glsl */`
  uniform float uWave;
  vec3 sea(vec2 p, float t) {                                   // altura e inclinação da água em p
    vec3 r = vec3(0.);
    ${WAVES.map(([x, z, k, a, w]) => `{ vec2 d = vec2(${x.toFixed(3)}, ${z.toFixed(3)}); float f = dot(d, p) * ${k.toFixed(3)} + t * ${w.toFixed(3)}; r += vec3(sin(f), cos(f) * ${k.toFixed(3)} * d) * ${a.toFixed(3)}; }`).join('\n    ')}
    return r * uWave * mix(.42, 1., smoothstep(2.5, 14., length(p)));
  }`;
const AIR = /* glsl */`
  uniform float uNight, uFlash, uAbove, uClear; uniform vec3 uBolt;
  vec3 horizon() { return mix(mix(vec3(.60, .67, .73), vec3(.105, .145, .215), uNight), mix(vec3(.98, .77, .60), vec3(.115, .150, .315), uNight), uClear) + uFlash * vec3(.10, .12, .16); }
  vec3 zenith() { return mix(mix(vec3(.31, .38, .46), vec3(.035, .052, .095), uNight), mix(vec3(.30, .50, .76), vec3(.014, .022, .072), uNight), uClear) + uFlash * vec3(.12, .14, .19); }`;
const LAMP = new THREE.Vector3(.66, 1.02, -.62), TOP = 2.62, HW = 1.18, Z0 = -1.95, Z1 = .92;      // lampião, altura do dossel e medidas da cama
/** Altura dos olhos em relação à cama. O mundo inteiro sobe ou desce para que ela caia na câmera. */
const SEAT = 1.6;
const START = 74, CLOUD = 38, TIME = 13.5;

class Bed extends World {
  build() {
    this.seat = true;
    Object.assign(this.u, { uWave: { value: 1 }, uFlash: { value: 0 }, uAbove: { value: 0 }, uClear: { value: 0 }, uBolt: { value: new THREE.Vector3(.4, .35, -.85).normalize() }, uRain: { value: 1 }, uLamp: { value: 1 }, uMist: { value: 0 }, uLampAt: { value: LAMP.clone() } });
    // Ruído que se repete sem emenda: nuvens (r, g) e detalhe da água (b, a).
    const tile = this.bake(`varying vec2 vUv;
      float tn(vec2 p, float per, float s) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(h1(mod(i, per) + s), h1(mod(i + vec2(1, 0), per) + s), f.x), mix(h1(mod(i + vec2(0, 1), per) + s), h1(mod(i + vec2(1, 1), per) + s), f.x), f.y); }
      float tf(vec2 u, float per, float s) { float a = .5, v = 0.; for (int i = 0; i < 6; i++) { v += a * tn(u * per, per, s); per *= 2.; a *= .52; s += 17.3; } return v; }
      void main() { vec2 w = vec2(tf(vUv, 4., 3.), tf(vUv, 4., 51.)) - .5; gl_FragColor = vec4(tf(vUv + w * .22, 5., 9.), tf(vUv - w * .18, 7., 77.), tf(vUv, 12., 31.), tf(vUv, 12., 131.)); }`, 512, 512, true);
    this.tile = { value: tile };
    this._sky(); this._water(); this._rain(); this._bed(); this._far(); this._clouds(); this.life = new BedLife(this, AIR, LAMP);
    this.t0 = -1; this.bolt = 5; this.flash = 0; this.group.traverse(o => { o.frustumCulled = false; });
    this._place(0);
  }

  /** Põe o mundo na altura certa. alt: quanto a pessoa ainda está acima da cama, na chegada. */
  _place(alt) { const y = this.base = this.sys.settings.eyeHeight - SEAT; this.group.position.y = y - alt; this.u.uLampAt.value.y = LAMP.y + y - alt; }

  _sky() {
    this.dome = this.add(new THREE.SphereGeometry(300, 40, 24), this.mat(PASS, `varying vec3 vP; uniform float uTime; uniform sampler2D uT; ${NOISE} ${AIR} void main(){
      vec3 d = normalize(vP - cameraPosition); float e = max(d.y, 0.);
      vec2 q = d.xz / (e + .20) * .30; float n = texture2D(uT, q * .45 + uTime * vec2(.0016, .0022)).r * .62 + texture2D(uT, q * 1.15 + uTime * vec2(-.0030, .0048)).g * .38;
      vec3 c = mix(zenith() * .72, mix(horizon(), zenith(), .35) * 1.12, smoothstep(.30, .68, n)); c = mix(c, horizon(), exp(-e * 5.)); { float az = atan(d.x, -d.z), v = texture2D(uT, vec2(az * 1.2 + e * .35, e * .22 - uTime * .035)).b; c = mix(c, horizon() * .84, smoothstep(.42, .70, v) * exp(-e * 3.2) * .55); }
      c += uFlash * vec3(.75, .85, 1.) * exp(-acos(clamp(dot(d, uBolt), -1., 1.)) * 3.2) * smoothstep(.25, .75, n) * 1.5;
      if (uClear > .001) {                                       // sem chuva: as nuvens abrem
        vec3 M = normalize(vec3(-.32, .25, -.88)), g = mix(horizon(), zenith(), pow(clamp(d.y * 1.5, 0., 1.), .62)); float m = dot(d, M), veil = smoothstep(.50, .78, n) * .55, dark = uNight * (1. - veil);
        g += dark * (stars(d, 120., .980) + stars(d, 210., .965) * .45) * smoothstep(.0, .22, d.y) * (.65 + .35 * sin(uTime * 2. + d.x * 90.)); g += dark * vec3(.16, .15, .30) * exp(-pow(dot(d, normalize(vec3(.55, .42, .72))) * 3., 2.)) * smoothstep(.3, .8, n + .2) * .8;
        g += mix(vec3(1., .80, .52) * (smoothstep(.9975, .9990, m) + pow(max(m, 0.), 14.) * .55), vec3(.95, .95, .88) * smoothstep(.99885, .99915, m) * (.82 + .18 * n3(d * 40.)) + vec3(.40, .48, .85) * pow(max(m, 0.), 40.) * .32, uNight);
        float id = floor(uTime / 9.), f = fract(uTime / 9.) * 9.; vec3 a0 = normalize(vec3(h1(vec2(id, 1.)) * 2. - 1., .55 + h1(vec2(id, 2.)) * .3, -.3 - h1(vec2(id, 3.)))), hd = normalize(a0 + vec3(.55, -.30, .1) * f * .9), tl = normalize(a0 + vec3(.55, -.30, .1) * max(0., f * .9 - .22)), sg = hd - tl; float q0 = clamp(dot(d - tl, sg) / max(dot(sg, sg), 1e-5), 0., 1.); g += dark * vec3(.85, .93, 1.) * smoothstep(.0035, .0, length(d - tl - sg * q0)) * q0 * step(f, .85) * smoothstep(.85, .5, f) * 1.6;
        c = mix(c, mix(g, horizon() * 1.05, veil * .5), uClear); }
      if (uAbove > .001) {                                       // acima das nuvens: lua, estrelas e um fio de luz no horizonte
        vec3 s = mix(vec3(.16, .13, .30), vec3(.018, .025, .075), smoothstep(-.05, .55, d.y)); s += vec3(.95, .50, .42) * exp(-abs(d.y + .02) * 9.) * .42;
        vec3 M = normalize(vec3(-.32, .36, -.88)); float m = dot(d, M); s += vec3(.95, .95, .88) * smoothstep(.99885, .99915, m) * (.82 + .18 * n3(d * 40.)) + vec3(.45, .52, .85) * pow(max(m, 0.), 40.) * .35;
        s += stars(d, 120., .985) * smoothstep(.02, .3, d.y) * (.6 + .4 * sin(uTime * 2. + d.x * 90.)); c = mix(c, s, uAbove); }
      c += (h1(gl_FragCoord.xy) - .5) / 150.; gl_FragColor = vec4(c, 1.); }`, { side: THREE.BackSide, depthWrite: false }, { uT: this.tile }), -10);
  }

  _water() {
    // Malha em anéis: fina perto da cama, larga no horizonte.
    const R = 74, S = 96, pos = [0, 0, 0], idx = []; for (let j = 1; j <= R; j++) { const r = .5 * (Math.exp(j / R * 6.15) - 1) / (Math.exp(6.15 / R) - 1) * .11; for (let i = 0; i < S; i++) { const a = (i + (j % 2) * .5) / S * TAU; pos.push(Math.sin(a) * r, 0, Math.cos(a) * r); } }
    for (let i = 0; i < S; i++) idx.push(0, 1 + i, 1 + (i + 1) % S); for (let j = 1; j < R; j++) for (let i = 0; i < S; i++) { const a = 1 + (j - 1) * S + i, b = 1 + (j - 1) * S + (i + 1) % S, c = a + S, d = b + S; idx.push(a, c, b, b, c, d); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
    this.water = this.add(g, this.mat(`uniform float uTime; varying vec3 vP; varying float vH, vY; ${SEA} void main(){ vec3 p = position; vec3 s = sea(p.xz, uTime); vH = s.x; p.y += s.x; vY = p.y; vP = (modelMatrix * vec4(p, 1.)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.); }`,
      `varying vec3 vP; varying float vH, vY; uniform float uTime, uLamp, uRain; uniform sampler2D uT; uniform vec3 uLampAt; ${NOISE} ${AIR} ${SEA}
      vec2 drops(vec2 p, float rate, float s) { vec2 i = floor(p), f = fract(p) - .5; float h = h1(i + s), k = uTime * rate + h * 7., a = fract(k); vec2 o = (vec2(h1(i + floor(k) + s), h1(i - floor(k) + s + 9.)) - .5) * .5; f -= o; float l = length(f) + 1e-4, r = l - a * .42; return f / l * sin(r * 46.) * exp(-abs(r) * 20.) * (1. - a) * step(h1(i + floor(k) * 3. + s), uRain); }
      void main(){
        vec3 to = cameraPosition - vP; float dist = length(to), fade = 1. / (1. + dist * .055); vec3 V = to / dist, s = sea(vP.xz, uTime);
        vec4 a = texture2D(uT, vP.xz * .085 + uTime * vec2(.010, .016)), b = texture2D(uT, vP.xz * .27 + uTime * vec2(-.022, .013)); vec2 n = s.yz + ((a.ba - .5) * .62 + (b.ba - .5) * .50) * (.35 + .65 * fade);
        if (dist < 17.) { float k = smoothstep(17., 5., dist); n += (drops(vP.xz * 2.1, 1.35, 1.) + drops(vP.xz * 3.3 + 5., 1.7, 40.)) * .62 * k; }
        vec3 N = normalize(vec3(-n.x, 1., -n.y)); float F = .025 + .975 * pow(1. - max(dot(N, V), 0.), 5.); vec3 r = reflect(-V, N); r.y = abs(r.y);
        vec3 up = mix(horizon(), zenith(), pow(clamp(r.y * 1.15, 0., 1.), .55)) + uFlash * vec3(.5, .6, .75) * pow(max(dot(r, uBolt), 0.), 5.);
        vec3 deep = mix(vec3(.060, .165, .195), vec3(.010, .034, .058), uNight), crest = mix(vec3(.17, .39, .41), vec3(.035, .115, .155), uNight);
        vec3 c = mix(deep, crest, smoothstep(-.35, .75, vH + (a.r - .5) * .5)); c = mix(c, up, F * .9);
        // Espuma: fios nas cristas e um anel onde a jangada toca a água.
        float raft = length(max(abs(vP.xz - vec2(0., -.5)) - vec2(1.42, 1.72), 0.)), foam = smoothstep(.60, .80, b.r * .55 + a.g * .45 + vH * .34) * .32 * fade + smoothstep(.55, 0., raft + (b.r - .5) * .7) * .5 * step(.001, raft); c = mix(c, horizon() * 1.12 + .05, clamp(foam, 0., .75));
        // Céu aberto: o rastro da lua ou do sol e, à noite, a espuma que brilha.
        c += uClear * mix(vec3(1., .66, .36), vec3(.60, .70, .98), uNight) * pow(max(dot(r, normalize(vec3(-.32, .25, -.88))), 0.), mix(50., 130., uNight)) * 1.3 + uClear * uNight * vec3(.03, .46, .58) * clamp(foam, 0., 1.) * .8;
        // O lampião pinta a água em volta.
        vec3 L = uLampAt - vP; float ld = length(L); L /= ld; c += vec3(1., .55, .22) * uLamp * (pow(max(dot(reflect(-L, N), V), 0.), 22.) * 1.25 + .10) * (1. / (1. + ld * ld * .13)) * mix(.55, 1., uNight);
        c = mix(c, horizon(), 1. - exp(-pow(dist * .0145, 1.35))); gl_FragColor = vec4(c, 1.); }`, {}, { uT: this.tile }), 0);
    this.water.position.y = -.02;
  }

  _rain() {
    const N = 2300, g = new THREE.InstancedBufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], 3)); g.setIndex([0, 1, 2, 0, 2, 3]); g.instanceCount = N;
    const s = new Float32Array(N * 4); for (let i = 0; i < N; i++) { const a = Math.random() * TAU, r = 1.6 + Math.sqrt(Math.random()) * 15; s.set([Math.sin(a) * r, Math.random(), Math.cos(a) * r - .4, i / N], i * 4); } g.setAttribute('iS', new THREE.InstancedBufferAttribute(s, 4));
    this.drops = this.add(g, this.mat(`attribute vec4 iS; uniform float uTime, uRain; varying float vA; varying vec2 vQ; void main(){
        float v = 8.5 + fract(iS.w * 91.7) * 3., H = 13., y = mod(iS.y * H - uTime * v, H); vec3 fall = normalize(vec3(.055, -1., .03)), b = vec3(iS.x + (H - y) * .055, y, iS.z + (H - y) * .03);
        bool dry = abs(b.x) < ${(HW + .2).toFixed(2)} && b.z > ${(Z0 - .2).toFixed(2)} && b.z < ${(Z1 + .2).toFixed(2)};
        vec3 w = (modelMatrix * vec4(b, 1.)).xyz, side = normalize(cross(fall, w - cameraPosition)); float d = length(w - cameraPosition); w += side * position.x * (.0022 + d * .00062) - fall * position.y * (.42 + fract(iS.w * 13.) * .46);
        vA = step(iS.w, uRain) * (dry ? 0. : 1.) * smoothstep(1., 2.4, d) * smoothstep(17., 7., d); vQ = position.xy; gl_Position = vA > 0. ? projectionMatrix * viewMatrix * vec4(w, 1.) : vec4(2., 2., 2., 1.); }`,
      `varying float vA; varying vec2 vQ; ${AIR} void main(){ gl_FragColor = vec4(mix(vec3(.86, .92, .97), vec3(.55, .66, .82), uNight) + uFlash, vA * (1. - abs(vQ.x)) * smoothstep(0., .25, vQ.y) * smoothstep(1., .5, vQ.y) * .72); }`, { transparent: true, depthWrite: false, side: THREE.DoubleSide }), 9);
    // Respingos na água e pingos que escorrem da borda do dossel.
    this.points(420, () => { const a = Math.random() * TAU, r = 2.2 + Math.random() ** .7 * 9; return [Math.sin(a) * r, .02, Math.cos(a) * r - .4]; }, 'float k = fract(uTime * (1.6 + aS.x) + aS.y); p.y += sin(k * 3.1416) * (.05 + aS.z * .10); p.xz += (aS.xw - .5) * k * .16; size = 7.; vA = (1. - k) * step(aS.w, uRain) * .55;', 'gl_FragColor = vec4(.80, .88, .95, pow(max(0., 1. - d), 1.4) * vA);', {}, 8).material.vertexShader = this.group.children.at(-1).material.vertexShader.replace('void main', 'uniform float uRain; void main');
    const edge = this.points(110, i => { const u = Math.random(), k = i % 4; return [k < 2 ? (k ? HW + .1 : -HW - .1) : (u * 2 - 1) * HW, TOP - .16, k < 2 ? Z0 + u * (Z1 - Z0) : k === 2 ? Z0 - .1 : Z1 + .1]; }, 'float k = fract(uTime * (.55 + aS.x * .5) + aS.y); p.y -= k < .3 ? 0. : (k - .3) * (k - .3) * 5.4; size = 9.; vA = step(aS.w, uRain) * .8 * smoothstep(0., .25, k);', 'gl_FragColor = vec4(.86, .93, 1., pow(max(0., 1. - d), 1.2) * vA);', {}, 8);
    edge.material.vertexShader = edge.material.vertexShader.replace('void main', 'uniform float uRain; void main');
  }

  /** Tecido e madeira: luz fria do céu por cima, luz quente do lampião e das lâmpadas por dentro. */
  _soft(extra = '', vert = '') {
    return this.mat(`attribute vec3 color; varying vec3 vN, vP, vC, vL; uniform float uTime; void main(){ vec3 p = position; ${vert} vL = p; vC = color; vN = normalize(mat3(modelMatrix) * normal); vP = (modelMatrix * vec4(p, 1.)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.); }`,
      `varying vec3 vN, vP, vC, vL; uniform float uTime, uLamp; uniform vec3 uLampAt; ${NOISE} ${AIR} void main(){
        vec3 N = normalize(vN); if (!gl_FrontFacing) N = -N; vec3 V = normalize(cameraPosition - vP), c = vC; float al = 1.; ${extra}
        vec3 cold = mix(horizon() * .55, zenith() * 1.05, .5 + .5 * N.y) * .95, L = uLampAt - vP; float d = length(L); L /= d; float w = max(dot(N, L) * .7 + .3, 0.) / (.35 + d * d * 1.05);
        vec3 bulbs = vec3(1., .70, .40) * (.24 + .22 * N.y) * smoothstep(3.4, .6, length(vP.xz - vec2(0., -.5))) * uLamp;
        vec3 o = c * (cold + vec3(1., .60, .28) * w * uLamp * mix(.62, .95, uNight) + bulbs * mix(.6, 1., uNight)) + pow(1. - max(dot(N, V), 0.), 3.) * horizon() * .10; gl_FragColor = vec4(o, al); }`, { side: THREE.DoubleSide });
  }
  _bed() {
    const rig = this.rig = new THREE.Group(); this.group.add(rig); const top = .72, parts = [];
    const paint = (g, r, gg, b) => { g = g.index ? g.toNonIndexed() : g; const n = g.attributes.position.count, c = new Float32Array(n * 3); for (let i = 0; i < n; i++) c.set([r, gg, b], i * 3); g.setAttribute('color', new THREE.BufferAttribute(c, 3)); g.deleteAttribute('uv'); return g; };
    const put = (g, x, y, z, col) => { g.translate(x, y, z); parts.push(paint(g, ...col)); }, box = (w, h, d, x, y, z, col) => put(new THREE.BoxGeometry(w, h, d), x, y, z, col), wood = [.44, .29, .18], dark = [.30, .19, .12], cream = [.93, .88, .80];
    for (let i = 0; i < 11; i++) box(2.84, .08, .285, 0, .17, -2.13 + i * .305, i % 2 ? wood : [.40, .265, .165]);     // jangada
    for (const x of [-1.05, 0, 1.05]) put(new THREE.CylinderGeometry(.17, .17, 3.3, 12).rotateX(Math.PI / 2), x, .02, -.6, dark);
    box(2.16, .26, 2.72, 0, .34, -.52, dark); box(2.04, .30, 2.6, 0, .56, -.52, cream);                                // estrado e colchão
    box(2.24, 1.02, .09, 0, .92, Z1 - .06, wood); for (let i = 0; i < 5; i++) { const g = new THREE.SphereGeometry(1, 14, 10); g.scale(.21, .32, .07); put(g, (i - 2) * .42, 1.0, Z1 - .13, [.55, .62, .72]); }
    for (const x of [-HW, HW]) for (const z of [Z0, Z1]) { put(new THREE.CylinderGeometry(.035, .045, TOP - .2, 10), x, .2 + (TOP - .2) / 2, z, wood); put(new THREE.SphereGeometry(.065, 12, 8), x, TOP + .06, z, wood); }
    for (const z of [Z0, Z1]) put(new THREE.CylinderGeometry(.025, .025, HW * 2, 8).rotateZ(Math.PI / 2), 0, TOP, z, wood); for (const x of [-HW, HW]) put(new THREE.CylinderGeometry(.025, .025, Z1 - Z0, 8).rotateX(Math.PI / 2), x, TOP, (Z0 + Z1) / 2, wood);
    const pillow = (w, h, d, x, y, z, rx, ry, col) => { const g = new THREE.SphereGeometry(1, 26, 18), p = g.attributes.position; for (let i = 0; i < p.count; i++) { const f = v => Math.sign(v) * Math.abs(v) ** .55, a = p.getX(i), b = p.getY(i), c = p.getZ(i), e = Math.max(Math.abs(f(a)), Math.abs(f(c))); p.setXYZ(i, f(a) * w, b * h * (1.1 - .45 * e * e), f(c) * d); } g.computeVertexNormals(); g.rotateX(rx).rotateY(ry); put(g, x, y, z, col); };
    pillow(.42, .13, .27, -.52, top + .22, .62, -.95, .1, [.96, .93, .88]); pillow(.42, .13, .27, .52, top + .22, .62, -.95, -.1, [.96, .93, .88]); pillow(.25, .10, .25, -.80, top + .12, .22, -.35, .5, [.86, .52, .40]); pillow(.23, .09, .23, .82, top + .12, .24, -.35, -.5, [.36, .52, .62]);
    // Bandeja: lampião, caneca e livros.
    box(.52, .025, .36, .70, top + .075, -.62, wood); put(new THREE.CylinderGeometry(.075, .085, .03, 16), LAMP.x, top + .10, LAMP.z, dark); put(new THREE.ConeGeometry(.095, .08, 16), LAMP.x, top + .385, LAMP.z, dark); for (let i = 0; i < 4; i++) { const a = i / 4 * TAU + .4; put(new THREE.CylinderGeometry(.006, .006, .25, 5), LAMP.x + Math.sin(a) * .068, top + .23, LAMP.z + Math.cos(a) * .068, dark); } put(new THREE.TorusGeometry(.05, .006, 6, 18), LAMP.x, top + .46, LAMP.z, dark);
    put(new THREE.CylinderGeometry(.042, .036, .095, 18), .52, top + .135, -.53, [.90, .87, .82]); put(new THREE.TorusGeometry(.027, .007, 6, 14), .475, top + .135, -.53, [.90, .87, .82]); box(.19, .03, .25, -.72, top + .08, -.42, [.60, .28, .26]); box(.18, .028, .24, -.71, top + .109, -.41, [.28, .42, .48]); box(.165, .025, .22, -.725, top + .135, -.43, [.82, .70, .46]);
    // Baleia de pelúcia ao pé da cama.
    { const g = new THREE.SphereGeometry(1, 22, 16), p = g.attributes.position; for (let i = 0; i < p.count; i++) { const z = p.getZ(i), k = 1 - .62 * smoothstep(z, -.1, 1); p.setXYZ(i, p.getX(i) * .15 * k, p.getY(i) * .12 * k + Math.max(0, z) ** 2 * .08, z * .24); } g.computeVertexNormals(); g.rotateY(2.5); put(g, -.72, top + .19, -1.28, [.36, .50, .66]); for (const s of [-1, 1]) { const f = new THREE.SphereGeometry(1, 10, 8); f.scale(.085, .016, .045); f.rotateY(2.5 + s * .5); put(f, -.72 + Math.sin(2.5) * .25 + s * .05, top + .29, -1.28 + Math.cos(2.5) * .25, [.36, .50, .66]); } }
    this.add2(rig, mergeGeometries(parts), this._soft('c *= .92 + .16 * n2(vL.xz * vec2(9., 60.) + vL.y * 30.);'), 3);
    // Coberta: dobras, as pernas por baixo e as pontas caindo dos lados.
    const W = 110, D = 84, b = new THREE.PlaneGeometry(1, 1, W, D), P = b.attributes.position; for (let i = 0; i < P.count; i++) {
      const s = P.getX(i) * 2.72, z = -1.90 + (P.getY(i) + .5) * 1.72, over = Math.max(0, Math.abs(s) - 1.05), x = Math.sign(s) * Math.min(Math.abs(s), 1.05 + over * .10), along = smoothstep(z, -1.5, -1.36) * (1 - smoothstep(z, -.36, -.18)), leg = c => Math.exp(-(((s - c) / .105) ** 2));
      const legs = Math.max(leg(-.17), leg(.17)) * (.115 + .10 * Math.exp(-(((z + 1.36) / .09) ** 2)) + .05 * Math.exp(-(((z + .85) / .16) ** 2))) * along, fold = .013 * Math.sin(s * 9 + Math.sin(z * 5) * 1.6) + .010 * Math.sin(z * 13 + s * 6) + .008 * Math.sin((s + z) * 23), hem = z > -.30 ? .05 * Math.sin(clamp((z + .30) / .12, 0, 1) * Math.PI) : 0;
      P.setXYZ(i, x + (over ? .02 * Math.sin(z * 17) * Math.min(1, over * 6) : 0), top + .035 + legs + fold * (1 - Math.min(1, over * 5)) + hem - over * 1.18 - (z < -1.80 ? (-1.80 - z) * 1.6 : 0), z); }
    b.computeVertexNormals(); this.add2(rig, paint(b, .80, .78, .74), this._soft('vec2 q = vL.xz * vec2(4.2, 4.2); vec2 g = abs(fract(q) - .5); float st = smoothstep(.47, .5, max(g.x, g.y)); float k = h1(floor(q)); c = mix(vec3(.30, .43, .52), k < .33 ? vec3(.80, .74, .64) : k < .66 ? vec3(.45, .58, .62) : vec3(.66, .42, .34), step(.28, k) * .85); c *= 1. - st * .35; c *= .93 + .14 * n2(vL.xz * 90.); if (vL.z > -.40) c = vec3(.93, .89, .82);'), 4);
    // Dossel de tecido claro, com franja, e cortinas presas nas quatro colunas.
    const roof = new THREE.PlaneGeometry(HW * 2 + .24, Z1 - Z0 + .24, 40, 40).rotateX(-Math.PI / 2), rp = roof.attributes.position; for (let i = 0; i < rp.count; i++) { const x = rp.getX(i), z = rp.getZ(i), ex = Math.abs(x) / (HW + .12), ez = Math.abs(z) / ((Z1 - Z0) / 2 + .12), e = Math.max(ex, ez); rp.setY(i, TOP + .30 * (1 - ex ** 2) * (1 - ez ** 2) - (e > .93 ? (e - .93) * 3.0 : 0)); rp.setZ(i, z + (Z0 + Z1) / 2); } roof.computeVertexNormals();
    this.add2(rig, paint(roof, .95, .92, .86), this._soft('c *= .9 + .1 * sin(vL.x * 26.); c += (vec3(1., .78, .52) * .16 * uLamp);', 'p.y += sin(p.x * 3. + uTime * 1.3) * .012 + sin(p.z * 4. + uTime * 1.7) * .010;'), 5);
    const veil = []; for (const x of [-1, 1]) for (const z of [Z0, Z1]) { const g = new THREE.CylinderGeometry(.11, .16, TOP - .32, 40, 22, true), p = g.attributes.position; for (let i = 0; i < p.count; i++) { const y = p.getY(i) / (TOP - .32) + .5, a = Math.atan2(p.getX(i), p.getZ(i)), tie = 1 - .62 * Math.exp(-(((y - .42) / .10) ** 2)); p.setX(i, p.getX(i) * tie * (1 + .22 * Math.sin(a * 6)) * 1.1); p.setZ(i, p.getZ(i) * tie * (1 + .22 * Math.sin(a * 6))); } g.computeVertexNormals(); g.translate(x * (HW - .02), .24 + (TOP - .32) / 2, z + (z === Z0 ? .06 : -.06)); const v = paint(g, .95, .92, .87), q = v.attributes.position, c = v.attributes.color; for (let i = 0; i < q.count; i++) { const a = Math.atan2(q.getX(i) - x * (HW - .02), q.getZ(i) - z), f = .74 + .26 * Math.sin(a * 11 + q.getY(i) * .9) * Math.sin(a * 6 + 1); c.setXYZ(i, .95 * f, .92 * f, .87 * f); } veil.push(v); }
    this.add2(rig, mergeGeometries(veil), this._soft('', `float f = smoothstep(${TOP.toFixed(2)}, .3, p.y); p.x += sin(uTime * 1.1 + p.z * 2. + p.y * 2.) * .035 * f; p.z += cos(uTime * .9 + p.x * 2. + p.y) * .03 * f;`), 5);
    // Cordão de luzes: acendem uma a uma quando a pessoa chega.
    const path = [[-HW, Z1], [-HW, Z0], [HW, Z0], [HW, Z1]], bulbs = []; for (let k = 0; k < 3; k++) { const [x0, z0] = path[k], [x1, z1] = path[k + 1], n = k === 1 ? 13 : 16; for (let i = 0; i < n; i++) { const u = (i + .5) / n; bulbs.push([x0 + (x1 - x0) * u, TOP - .10 - .16 * Math.sin((u * 3 % 1) * Math.PI), z0 + (z1 - z0) * u]); } } this.lit = { value: 99 };
    const flame = new THREE.SphereGeometry(.032, 12, 10); flame.scale(1, 1.7, 1); this.flame = this.add2(rig, flame, new THREE.MeshBasicMaterial({ color: 0xffd9a0 }), 6); this.flame.position.set(LAMP.x, top + .22, LAMP.z);
    const glow = this.points(bulbs.length + 1, i => (i < bulbs.length ? [...bulbs[i], i / bulbs.length] : [LAMP.x, top + .22, LAMP.z, 0, .5, .5, 2]), 'float on = smoothstep(aS.x * 40., aS.x * 40. + 1.5, uLit); size = aS.w > 1.5 ? 300. * uLamp : 74. + 8. * sin(uTime * 1.7 + aS.y * 40.); vA = aS.w > 1.5 ? .42 : on * (.80 + .2 * sin(uTime * 2.3 + aS.z * 30.));', 'float g = pow(max(0., 1. - d), 2.6) + smoothstep(.24, .12, d) * step(vS.w, 1.5) * 1.2; gl_FragColor = vec4(1., .74, .42, g * vA);', { uLit: this.lit }, 7);
    glow.material.vertexShader = glow.material.vertexShader.replace('void main', 'uniform float uLit, uLamp; void main').replace('min(60.,', 'min(120.,'); rig.add(glow);
    const steam = this.points(9, i => [.52, top + .19, -.53, i / 9], 'float k = fract(uTime * .16 + aS.x); p += vec3(sin(k * 7. + aS.y * 6.) * .02, k * .24, cos(k * 5.) * .015); size = 22. + k * 50.; vA = sin(k * 3.1416) * .16;', 'gl_FragColor = vec4(.95, .92, .88, pow(max(0., 1. - d), 1.5) * vA);', {}, 7); rig.add(steam);
  }
  add2(parent, geo, mat, order) { const m = new THREE.Mesh(geo, mat); m.renderOrder = order; m.frustumCulled = false; parent.add(m); return m; }

  /** Farol distante. */
  _far() {
    const at = [-58, 0, -122], g = mergeGeometries([new THREE.CylinderGeometry(1.5, 2.3, 17, 14).translate(0, 9, 0), new THREE.CylinderGeometry(2, 2, .5, 14).translate(0, 17.6, 0), new THREE.ConeGeometry(1.7, 2.2, 14).translate(0, 21, 0), new THREE.IcosahedronGeometry(8, 1).scale(1.3, .32, 1)].map(x => (x.index ? x.toNonIndexed() : x)));
    const m = this.add(g, this.mat(PASS, `varying vec3 vP; ${AIR} void main(){ gl_FragColor = vec4(mix(horizon() * .62, horizon(), .55), 1.); }`), -4); m.position.set(...at);
    this.beam = this.add(new THREE.PlaneGeometry(1, 1).translate(.5, 0, 0), this.mat('varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position.x * 95., position.y * (.8 + position.x * 11.), 0., 1.); }', 'varying vec2 vUv; uniform float uA, uNight; void main(){ gl_FragColor = vec4(1., .90, .66, pow(1. - vUv.x, 1.4) * smoothstep(.5, 0., abs(vUv.y - .5)) * .34 * mix(.35, 1., uNight)); }', { transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }), -3); this.beam.position.set(at[0], 19, at[2]);
    this.star = this.points(1, () => [at[0], 19, at[2] + 2], 'size = 5200.; vA = uSee;', 'gl_FragColor = vec4(1., .92, .7, (pow(max(0., 1. - d), 3.) + smoothstep(.2, .05, d)) * vA);', { uSee: this.see = { value: 0 } }, -2); this.star.material.vertexShader = this.star.material.vertexShader.replace('void main', 'uniform float uSee; void main');
  }

  /** Só para a chegada: o topo das nuvens, tufos que passam pela pessoa e a névoa no meio do caminho. */
  _clouds() {
    const g = this.sky2 = new THREE.Group(); g.visible = false; this.group.add(g);
    const sheet = this.add2(g, new THREE.CircleGeometry(280, 60).rotateX(-Math.PI / 2), this.mat(PASS, `varying vec3 vP; uniform float uTime; uniform sampler2D uT; void main(){ vec2 q = vP.xz * .011; float n = texture2D(uT, q + uTime * .002).r * .6 + texture2D(uT, q * 2.7 - uTime * .003).g * .4, l = texture2D(uT, q + vec2(.010, .022) + uTime * .002).r; float r = length(vP.xz);
      vec3 c = mix(vec3(.20, .21, .40), vec3(.80, .80, .98), smoothstep(.34, .68, n) * .75 + (n - l) * 2.2); c = mix(c, vec3(.62, .40, .52), smoothstep(60., 270., r)); gl_FragColor = vec4(c, smoothstep(280., 170., r)); }`, { transparent: true, side: THREE.DoubleSide }, { uT: this.tile }), -8); sheet.position.y = CLOUD;
    const N = 24, q = new THREE.InstancedBufferGeometry(); q.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3)); q.setIndex([0, 1, 2, 0, 2, 3]); q.instanceCount = N; const s = new Float32Array(N * 4); for (let i = 0; i < N; i++) { const a = i * 2.4, r = 7 + (i % 6) * 5; s.set([Math.sin(a) * r, CLOUD - 9 + i / N * 32, Math.cos(a) * r - 4, 4 + (i * 7 % 5) * 1.3], i * 4); } q.setAttribute('iS', new THREE.InstancedBufferAttribute(s, 4));
    this.add2(g, q, this.mat('attribute vec4 iS; varying vec2 vQ; varying float vR; void main(){ vQ = position.xy; vR = iS.x; vec4 m = viewMatrix * modelMatrix * vec4(iS.xyz, 1.); m.xy += position.xy * iS.w * vec2(1.7, 1.); gl_Position = projectionMatrix * m; }', 'varying vec2 vQ; varying float vR; uniform sampler2D uT; uniform float uTime; void main(){ float n = texture2D(uT, vQ * .16 + vR + uTime * .003).r, a = smoothstep(1., .1, length(vQ)) * smoothstep(.30, .72, n + .16); gl_FragColor = vec4(mix(vec3(.42, .43, .66), vec3(.92, .90, 1.), n * .8 + vQ.y * .25 + .1), a * .55); }', { transparent: true, depthWrite: false }, { uT: this.tile }), 10);
    this.mist = this.add2(g, new THREE.SphereGeometry(.5, 12, 8), this.mat(PASS, `uniform float uMist; ${AIR} void main(){ gl_FragColor = vec4(mix(horizon() * 1.12, vec3(.62, .62, .80), uAbove), uMist); }`, { side: THREE.BackSide, transparent: true, depthTest: false, depthWrite: false }), 20);
  }

  touch(p) { return this.t0 < 0 && this.life.touch(p); }

  /* ---- chegada ---- */
  begin() {
    this.t0 = 0; this.said = 0; this.sky2.visible = true; this.lit.value = 0; this.u.uLamp.value = .25; this.u.uAbove.value = 1; this._place(START); document.body.classList.add('dreaming');
    this.cap ??= Object.assign(document.createElement('div'), { id: 'dream' }); document.body.append(this.cap); this.sys.sound.play('dream');
    this.skip = () => { if (this.t0 > 1) this.t0 = Math.max(this.t0, TIME - 1.2); }; setTimeout(() => addEventListener('pointerdown', this.skip), 600);
  }
  _say(t) { this.cap.classList.remove('show'); setTimeout(() => { this.cap.textContent = t; if (t) this.cap.classList.add('show'); }, 350); }
  _end() { this.t0 = -1; this._place(0); this.sky2.visible = false; this.u.uMist.value = this.u.uAbove.value = 0; document.body.classList.remove('dreaming'); removeEventListener('pointerdown', this.skip); this.cap.classList.remove('show'); setTimeout(() => this.cap?.remove(), 900); this.sys.sound.play('land'); this.sys.recenter?.(true); this.sys.dock.summon(); setTimeout(() => this.sys.env === this && this.sys.hint?.('Toque no gato, no lampião ou na baleia de pelúcia', 5200), 2600); }
  _arrive(dt) {
    const T = this.t0 += dt, k = clamp(T / TIME, 0, 1), alt = k < .42 ? THREE.MathUtils.lerp(START, CLOUD, (k / .42) ** 1.5) : CLOUD * .82 * (1 - (k - .42) / .58) ** 2.6;
    this._place(alt); this.u.uMist.value = Math.exp(-(((k - .42) / .065) ** 2)) * 1.02; this.u.uAbove.value = k < .42 ? 1 : 0;
    const cam = this.sys.camera.position; this.mist.position.set(cam.x, cam.y - this.group.position.y, cam.z); if (k > .5) this.sky2.children[0].visible = this.sky2.children[1].visible = false; else this.sky2.children[0].visible = this.sky2.children[1].visible = true;
    this.water.visible = this.drops.visible = k > .42; this.u.uLamp.value = .25 + .75 * smoothstep(k, .72, .95); this.lit.value = Math.max(0, (k - .62) / .34) * 44;
    if (this.said === 0 && T > 1.2) { this.said = 1; this._say('Respire fundo'); } if (this.said === 1 && T > 5.2) { this.said = 2; this._say(''); } if (this.said === 2 && T > 7.4) { this.said = 3; this._say('Está chovendo lá fora'); this.sys.sound.play('thunder', { g: .5 }); }
    if (k >= 1) this._end();
  }

  tick(dt, t) {
    const S = this.sys.settings, sway = S.sway ?? .6, e = 1 - Math.exp(-dt * 1.5); this.u.uWave.value += (.35 + sway * 1.05 - this.u.uWave.value) * e; this.u.uRain.value += ((S.rain ?? .85) - this.u.uRain.value) * e; this.u.uClear.value += (((S.rain ?? .85) < .1 ? 1 : 0) - this.u.uClear.value) * (1 - Math.exp(-dt * .7));
    if (this.t0 >= 0) this._arrive(dt); else { this._place(0); this.life.tick(dt, t); }
    // A cama acompanha as ondas que passam por baixo dela. O giro é em torno dos olhos e quem sobe e desce é a água:
    // o ponto da cama onde a pessoa está nunca muda.
    let y = 0, sx = 0, sz = 0; for (const [dx, dz, k, a, w] of WAVES) { const f = t * w - dz * k * .5, c = Math.cos(f) * k * a; y += Math.sin(f) * a; sx += c * dx; sz += c * dz; } const g = this.u.uWave.value * .42;
    const R = this.rig; R.rotation.set(sz * g * .62, 0, -sx * g * .62); R.position.set(0, -SEAT, 0).applyEuler(R.rotation); R.position.y += SEAT; this.water.position.y = -.02 - y * g * .30; this.flame.scale.set(1 + .1 * Math.sin(t * 13), 1 + .16 * Math.sin(t * 17 + 1), 1);
    this.dome.position.y = -this.group.position.y; const a = t * .42; this.beam.rotation.y = a; const face = Math.max(0, Math.cos(a + Math.PI / 2 - Math.atan2(58, 122))); this.see.value = .25 + face ** 40;
    // Relâmpagos distantes; o trovão chega depois, baixo.
    if (this.t0 < 0 && (this.bolt -= dt) < 0) { this.bolt = 14 + Math.random() * 24; if ((S.rain ?? .85) > .45) { this.flash = 1; const b = Math.random() * TAU; this.u.uBolt.value.set(Math.sin(b), .32, Math.cos(b)).normalize(); clearTimeout(this.boom); this.boom = setTimeout(() => this.sys.env === this && this.group.visible && this.sys.sound.play('thunder', { pan: Math.sin(b - this.sys.gyro.yaw) * -.6, amb: true }), 1800 + Math.random() * 1500); } }
    if (this.flash > 0) { this.flash = Math.max(0, this.flash - dt * 1.15); const f = this.flash; this.u.uFlash.value = f ** 2 * (.55 + .45 * Math.sin(f * 19)) * .75; } else this.u.uFlash.value = 0;
  }
  dispose() { clearTimeout(this.boom); if (this.skip) removeEventListener('pointerdown', this.skip); document.body.classList.remove('dreaming'); this.cap?.remove(); super.dispose(); }
}
export const makeWorld = (id, sys) => new Bed(sys);
