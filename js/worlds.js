/**
 * worlds.js: mundos virtuais além do lago. Só é baixado quando alguém escolhe um deles.
 *
 * Tudo é gerado por código. O que é caro (nebulosa, planeta) é desenhado uma vez em textura; o que se move
 * em grande quantidade (peixes, neve, janelas da cidade) é animado na placa de vídeo, em uma chamada só.
 * Interface comum: group, uPx, setTheme(theme, instant), update(dt), dispose().
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const TAU = Math.PI * 2, { clamp } = THREE.MathUtils;
export const PASS = 'varying vec3 vP; varying vec2 vUv; void main(){ vP = (modelMatrix * vec4(position, 1.)).xyz; vUv = uv; gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.); }';
export const NOISE = /* glsl */`
  float h1(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float h3(vec3 p) { p = fract(p * .3183 + .1); p *= 17.; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float n2(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(h1(i), h1(i + vec2(1, 0)), f.x), mix(h1(i + vec2(0, 1)), h1(i + vec2(1, 1)), f.x), f.y); }
  float n3(vec3 p) { vec3 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
    return mix(mix(mix(h3(i), h3(i + vec3(1, 0, 0)), f.x), mix(h3(i + vec3(0, 1, 0)), h3(i + vec3(1, 1, 0)), f.x), f.y), mix(mix(h3(i + vec3(0, 0, 1)), h3(i + vec3(1, 0, 1)), f.x), mix(h3(i + vec3(0, 1, 1)), h3(i + vec3(1, 1, 1)), f.x), f.y), f.z); }
  float fbm(vec3 p) { float a = .5, v = 0.; for (int i = 0; i < 5; i++) { v += a * n3(p); p = p * 2.03 + 7.1; a *= .5; } return v; }
  float ln(float v, float w) { float a = abs(v); return smoothstep(w + fwidth(v) * 1.2, w, a); }
  float stars(vec3 d, float s, float cut) { vec3 g = d * s, id = floor(g); float r = h3(id); return smoothstep(.36, 0., length(fract(g) - .5)) * step(cut, r) * (.4 + .6 * fract(r * 91.)); }
`;
const seeded = s => () => (s = (s * 16807) % 2147483647) / 2147483647;

export class World {
  constructor(sys) { this.sys = sys; this.group = new THREE.Group(); this.u = { uTime: { value: 0 }, uNight: { value: 1 } }; this.uPx = { value: 1 }; this.made = []; this.night = 1; this.build(); }
  mat(vertexShader, fragmentShader, extra = {}, uniforms = {}) { return new THREE.ShaderMaterial({ uniforms: { ...this.u, uPx: this.uPx, ...uniforms }, vertexShader, fragmentShader, ...extra }); }
  add(geo, mat, order = 0) { const m = new THREE.Mesh(geo, mat); m.renderOrder = order; m.frustumCulled = false; this.group.add(m); return m; }
  /** Desenha um shader em uma textura, uma única vez. */
  bake(frag, w, h, tile = false) {
    const t = new THREE.WebGLRenderTarget(w, h, { depthBuffer: false, ...(tile ? { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping } : {}) }), r = this.sys.renderer, s = new THREE.Scene(), m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat('varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }', NOISE + frag, { depthTest: false }));
    m.frustumCulled = false; s.add(m); const old = r.getRenderTarget(); r.setRenderTarget(t); r.render(s, this.sys.camera); r.setRenderTarget(old); m.geometry.dispose(); m.material.dispose();
    t.texture.wrapS = THREE.RepeatWrapping; this.made.push(t); return t.texture;
  }
  /** Céu em textura panorâmica: frag recebe a direção d e devolve a cor em c. */
  sky(frag, w = 2048) {
    const tex = this.bake(`varying vec2 vUv; void main(){ float a = (vUv.x - .5) * 6.28318, b = (vUv.y - .5) * 3.14159; vec3 d = vec3(sin(a) * cos(b), sin(b), -cos(a) * cos(b)), c = vec3(0.); ${frag} gl_FragColor = vec4(c, 1.); }`, w, w / 2);
    return this.add(new THREE.SphereGeometry(200, 48, 28), this.mat(PASS, `varying vec3 vP; uniform sampler2D uS; ${NOISE} void main(){ vec3 d = normalize(vP - vec3(0., 1.6, 0.)); vec2 q = vec2(atan(d.x, -d.z) / 6.28318 + .5, asin(clamp(d.y, -1., 1.)) / 3.14159 + .5);
      vec2 gx = dFdx(q), gy = dFdy(q); gx.x -= round(gx.x); gy.x -= round(gy.x); gl_FragColor = vec4(textureGrad(uS, q, gx, gy).rgb + (h1(gl_FragCoord.xy) - .5) / 150., 1.); }`, { side: THREE.BackSide, depthWrite: false }, { uS: { value: tex } }), -10);
  }
  points(n, fill, vert, frag, uniforms = {}, order = 5) {
    const g = new THREE.BufferGeometry(), p = new Float32Array(n * 3), s = new Float32Array(n * 4); for (let i = 0; i < n; i++) { const [x, y, z, a = Math.random(), b = Math.random(), c = Math.random(), d = Math.random()] = fill(i); p.set([x, y, z], i * 3); s.set([a, b, c, d], i * 4); }
    g.setAttribute('position', new THREE.BufferAttribute(p, 3)); g.setAttribute('aS', new THREE.BufferAttribute(s, 4));
    const o = new THREE.Points(g, this.mat(`attribute vec4 aS; uniform float uTime, uPx, uNight; varying vec4 vS; varying float vA; void main(){ vec3 p = position; float size = 8.; vA = 1.; vS = aS; ${vert} vec4 mv = modelViewMatrix * vec4(p, 1.); gl_PointSize = min(60., uPx * size / max(.2, -mv.z)); gl_Position = projectionMatrix * mv; }`,
      `varying vec4 vS; varying float vA; void main(){ float d = length(gl_PointCoord - .5) * 2.; ${frag} }`, { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }, uniforms));
    o.frustumCulled = false; o.renderOrder = order; this.group.add(o); return o;
  }
  /** Plataforma onde a pessoa pisa. */
  deck(frag, R = 4.6, trim = 0x9fd8ff) {
    this.add(new THREE.CircleGeometry(R, 80).rotateX(-Math.PI / 2), this.mat(PASS, `varying vec3 vP; uniform float uTime, uNight; ${NOISE} void main(){ vec3 d = normalize(vP - vec3(0., 1.6, 0.)); float r = length(vP.xz), a = atan(vP.x, vP.z); vec3 c = vec3(0.); float al = 1.; ${frag} gl_FragColor = vec4(c, al); }`, { transparent: true }), 2);
    this.add(new THREE.TorusGeometry(R, .02, 6, 110).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: trim }), 3);
  }
  build() {}
  setTheme(t, now) { this.night = t === 'night' ? 1 : 0; if (now) this.u.uNight.value = this.night; }
  update(dt) { this.u.uTime.value += dt; this.u.uNight.value += (this.night - this.u.uNight.value) * (1 - Math.exp(-2.2 * dt)); this.tick?.(dt, this.u.uTime.value); }
  dispose() { this.group.removeFromParent(); this.group.traverse(o => { o.geometry?.dispose(); o.material?.dispose?.(); }); for (const t of this.made) t.dispose(); }
}

/* ================================================================== espaço */

class Space extends World {
  build() {
    this.sky(`
      float band = exp(-pow(dot(d, normalize(vec3(.35, .8, .5))) * 2.6, 2.)), n = fbm(d * 3.2 + 3.), m = fbm(d * 6.5 + n * 2.);
      c = vec3(.006, .008, .022); c += band * mix(vec3(.10, .06, .22), vec3(.42, .22, .38), m) * smoothstep(.32, .75, n) * 1.05;
      c += smoothstep(.52, .82, fbm(d * 2.1 + 11.)) * vec3(.05, .16, .30) * m * 1.5; c -= band * smoothstep(.5, .7, m) * .05;
      c += stars(d, 150., .985) * vec3(.75, .82, 1.) * .8 + stars(d, 80., .992) * vec3(1., .9, .78) + stars(d, 230., .97) * .35 * (.3 + band);`);
    this.points(260, () => { const a = Math.random() * TAU, y = Math.random() * 2 - .9, r = Math.sqrt(Math.max(0, 1 - Math.min(1, y * y))) || .1; return [Math.sin(a) * r * 180, y * 180, Math.cos(a) * r * 180]; },
      'size = 900. + aS.x * 1500.; vA = pow(.5 + .5 * sin(uTime * (.5 + aS.y * 2.) + aS.z * 40.), 2.);', 'float g = pow(max(0., 1. - d), 3.); gl_FragColor = vec4(mix(vec3(.7, .85, 1.), vec3(1., .85, .7), vS.w), g * vA);');
    // Planeta: superfície em textura; nuvens, noite com luzes de cidades e atmosfera no shader.
    const map = this.bake(`varying vec2 vUv; void main(){ float a = vUv.x * 6.28318, b = (vUv.y - .5) * 3.14159; vec3 d = vec3(sin(a) * cos(b), sin(b), cos(a) * cos(b));
      float land = smoothstep(.49, .53, fbm(d * 2.3 + 4.)), cl = smoothstep(.46, .72, fbm(vec3(d.x, d.y * 2.2, d.z) * 4.2 + fbm(d * 3.) * 1.6)); gl_FragColor = vec4(land, cl, fbm(d * 9.), land * step(.60, n3(d * 60.)) * step(.5, fbm(d * 14.))); }`, 1024, 512);
    const sun = new THREE.Vector3(-.75, .5, -.2).normalize(), P = this.planet = this.add(new THREE.SphereGeometry(92, 72, 48), this.mat(
      'varying vec3 vN, vP; varying vec2 vUv; void main(){ vUv = uv; vN = normalize(mat3(modelMatrix) * normal); vP = (modelMatrix * vec4(position, 1.)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.); }', `
      varying vec3 vN, vP; varying vec2 vUv; uniform sampler2D uM; uniform vec3 uSun; uniform float uTime; void main(){
        vec3 V = normalize(cameraPosition - vP); vec4 m = texture2D(uM, vUv), k = texture2D(uM, vUv + vec2(uTime * .0006, 0.)); float l = dot(vN, uSun), day = smoothstep(-.12, .3, l), rim = pow(1. - max(dot(vN, V), 0.), 3.);
        vec3 c = mix(mix(vec3(.01, .07, .20), vec3(.03, .22, .38), m.b), mix(vec3(.10, .22, .09), vec3(.42, .34, .20), m.b), m.r);
        c += (1. - m.r) * pow(max(dot(reflect(-uSun, vN), V), 0.), 26.) * vec3(1., .85, .6) * .8; c = mix(c, vec3(.95), k.g * .85);
        c = c * (max(l, 0.) * 1.15 * day + .012); c += (1. - day) * m.a * (1. - k.g) * vec3(1., .72, .36) * .9; c += rim * vec3(.25, .55, 1.) * (day * 1.1 + .06); gl_FragColor = vec4(c, 1.); }`, {}, { uM: { value: map }, uSun: { value: sun } }), -6);
    P.position.set(18, -88, -128); P.rotation.set(.35, 0, .3);
    const air = this.add(new THREE.SphereGeometry(96, 64, 40), this.mat('varying vec3 vN, vP; void main(){ vN = normalize(mat3(modelMatrix) * normal); vP = (modelMatrix * vec4(position, 1.)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.); }',
      'varying vec3 vN, vP; uniform vec3 uSun; void main(){ float r = max(-dot(vN, normalize(cameraPosition - vP)), 0.); gl_FragColor = vec4(vec3(.28, .58, 1.) * (.35 + smoothstep(-.4, .5, dot(vN, uSun))), pow(r, 3.4) * 1.9); }', { side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }, { uSun: { value: sun } }), -5); air.position.copy(P.position);
    // Gigante com anéis e lua, ao longe.
    const lit = (a, b) => this.mat('varying vec3 vN, vP; void main(){ vN = normalize(mat3(modelMatrix) * normal); vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }', `varying vec3 vN, vP; uniform vec3 uSun; ${NOISE} void main(){ float b = n2(vec2(vP.y * 1.3 + n3(vP * .4) * .8, 3.)), l = smoothstep(-.1, .9, dot(vN, uSun)); gl_FragColor = vec4(mix(${a}, ${b}, b) * (l * 1.1 + .015), 1.); }`, {}, { uSun: { value: sun } });
    const big = this.add(new THREE.SphereGeometry(13, 40, 28), lit('vec3(.62, .40, .28)', 'vec3(.95, .80, .58)'), -7); big.position.set(-105, 58, -105);
    const ring = this.add(new THREE.RingGeometry(17, 29, 90), this.mat(PASS, `varying vec3 vP; varying vec2 vUv; ${NOISE} void main(){ float r = length(vUv - .5) * 2.; gl_FragColor = vec4(vec3(.92, .80, .64), (.2 + .6 * n2(vec2(r * 60., 1.))) * smoothstep(.58, .63, r) * smoothstep(1., .96, r) * .75); }`, { side: THREE.DoubleSide, transparent: true, depthWrite: false }), -6); ring.position.copy(big.position); ring.rotation.set(1.25, .35, 0);
    const moon = this.add(new THREE.SphereGeometry(6, 32, 22), lit('vec3(.30, .30, .33)', 'vec3(.72, .71, .70)'), -7); moon.position.set(82, 44, -118);
    // Asteroides.
    const rnd = seeded(11), N = 46, rock = new THREE.DodecahedronGeometry(1, 1), q = rock.attributes.position; for (let i = 0; i < q.count; i++) { const k = .78 + .34 * Math.abs(Math.sin(q.getX(i) * 5.1 + q.getY(i) * 7.3 + q.getZ(i) * 3.7)); q.setXYZ(i, q.getX(i) * k, q.getY(i) * k, q.getZ(i) * k); } rock.computeVertexNormals();
    this.rocks = new THREE.InstancedMesh(rock, new THREE.MeshStandardMaterial({ color: 0x8a8076, roughness: .95, flatShading: true }), N); this.rocks.frustumCulled = false; this.group.add(this.rocks);
    this.orbit = Array.from({ length: N }, () => ({ a: rnd() * TAU, r: 16 + rnd() * 34, y: -4 + rnd() * 16, s: .25 + rnd() ** 3 * 2.2, v: .004 + rnd() * .010, w: rnd() * 2 }));
    // Estação: piso de vidro com o planeta embaixo e um anel de luz.
    this.deck(`float g = max(ln(fract(r * 1.0 + .5) - .5, .006), ln((fract(a / 6.28318 * 24. + .5) - .5) * r * .262, .006) * step(1.2, r)); float led = ln(r - 1.2, .012) + ln(r - 4.25, .02); c = vec3(.10, .16, .26) + g * vec3(.25, .42, .62) + led * vec3(.55, .85, 1.) * (.8 + .2 * sin(uTime * 1.4)); al = clamp(.30 + g * .5 + led + pow(1. - abs(d.y), 3.) * .35, 0., 1.);`, 4.6, 0xa9dcff);
    const metal = new THREE.MeshStandardMaterial({ color: 0x59657c, metalness: .8, roughness: .38 }), parts = [new THREE.TorusGeometry(4.75, .16, 10, 90).rotateX(Math.PI / 2).translate(0, -.12, 0), new THREE.TorusGeometry(4.5, .05, 8, 90).rotateX(Math.PI / 2).translate(0, 1.02, 0)];
    for (let i = 0; i < 8; i++) { const a = (i + .5) / 8 * TAU; parts.push(new THREE.CylinderGeometry(.03, .05, 1.1, 8).translate(Math.sin(a) * 4.6, .48, Math.cos(a) * 4.6), new THREE.TorusGeometry(5.4, .09, 8, 30, 1.2).rotateZ(.15).rotateY(a - Math.PI / 2)); }
    this.add(mergeGeometries(parts.map(p => p.toNonIndexed())), metal, 3);
    const trail = this.trail = this.add(new THREE.PlaneGeometry(26, .22), this.mat(PASS, 'varying vec2 vUv; uniform float uA; void main(){ gl_FragColor = vec4(mix(vec3(.5, .75, 1.), vec3(1.), vUv.x), pow(vUv.x, 3.) * smoothstep(.5, 0., abs(vUv.y - .5)) * uA); }', { transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }, { uA: { value: 0 } }), -4); trail.next = 4;
  }
  tick(dt, t) {
    this.planet.rotation.y += dt * .006; const m = this._m ??= new THREE.Matrix4(), q = this._q ??= new THREE.Quaternion(), e = this._e ??= new THREE.Euler(), p = this._p ??= new THREE.Vector3(), s = this._s ??= new THREE.Vector3();
    this.orbit.forEach((o, i) => { const a = o.a + t * o.v; m.compose(p.set(Math.sin(a) * o.r, o.y + Math.sin(t * .1 + i) * .6, Math.cos(a) * o.r), q.setFromEuler(e.set(t * .06 * o.w, t * .09 * o.w, i)), s.setScalar(o.s)); this.rocks.setMatrixAt(i, m); }); this.rocks.instanceMatrix.needsUpdate = true;
    const T = this.trail; if ((T.next -= dt) < 0) { T.next = 5 + Math.random() * 9; T.k = 0; const a = Math.random() * TAU, y = 40 + Math.random() * 60; T.position.set(Math.sin(a) * 130, y, Math.cos(a) * 130); T.lookAt(0, 1.6, 0); T.rotateZ(Math.random() * TAU); T.go = new THREE.Vector3(1, 0, 0).applyQuaternion(T.quaternion); }
    if (T.k != null && T.k < 1) { T.k += dt / 1.1; T.position.addScaledVector(T.go, dt * 95); T.material.uniforms.uA.value = Math.sin(Math.min(1, T.k) * Math.PI); }
  }
}

/* ================================================================== fundo do mar */

const WATER = /* glsl */`
  vec3 water(vec3 d) { float y = d.y * .5 + .5; vec3 c = mix(vec3(.004, .045, .10), vec3(.02, .20, .32), smoothstep(.25, .62, y)); return mix(c, vec3(.22, .62, .72), smoothstep(.62, 1., y)); }
  float caustic(vec2 p, float t) { vec2 i = p; float c = 1.; for (int n = 0; n < 3; n++) { float k = t * (1. - .35 / float(n + 1)); i = p + vec2(cos(k - i.x) + sin(k + i.y), sin(k - i.y) + cos(k + i.x)); c += 1. / length(vec2(p.x / (sin(i.x + k) / .006), p.y / (cos(i.y + k) / .006))); } c = 1.17 - pow(c / 3., 1.4); return pow(abs(c), 8.); }
`;
class Sea extends World {
  build() {
    this.add(new THREE.SphereGeometry(120, 40, 24), this.mat(PASS, `varying vec3 vP; uniform float uTime; ${NOISE}${WATER} void main(){ vec3 d = normalize(vP - vec3(0., 1.6, 0.)); vec3 c = water(d); if (d.y > .15) { vec2 q = d.xz / d.y; float w = n2(q * 1.7 + uTime * .35) * .5 + n2(q * 3.9 - uTime * .5) * .5; c += vec3(.35, .75, .8) * pow(w, 4.) * 2.4 * smoothstep(.2, .8, d.y); c += vec3(.8, 1., .95) * pow(max(dot(d, normalize(vec3(.25, 1., -.3))), 0.), 60.) * .8; } gl_FragColor = vec4(c + (h1(gl_FragCoord.xy) - .5) / 140., 1.); }`, { side: THREE.BackSide, depthWrite: false }), -10);
    const fog = 'float fg = 1. - exp(-pow(length(vP - cameraPosition) * .042, 1.35)); c = mix(c, water(normalize(vP - cameraPosition)), fg);';
    const ring = new THREE.PlaneGeometry(150, 150, 70, 70).rotateX(-Math.PI / 2), rp = ring.attributes.position;
    const land = (x, z) => { const r = Math.hypot(x, z), k = clamp((r - 5) / 14, 0, 1); return -.01 + k * (1.3 * Math.sin(x * .16 + 1) * Math.cos(z * .13) + .5 * Math.sin(x * .41 + z * .37)); };
    for (let i = 0; i < rp.count; i++) rp.setY(i, land(rp.getX(i), rp.getZ(i))); ring.computeVertexNormals();
    this.add(ring, this.mat('varying vec3 vP, vN; void main(){ vN = normal; vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }', `varying vec3 vP, vN; uniform float uTime; ${NOISE}${WATER} void main(){ float w = sin((vP.x + n2(vP.xz * .7) * 1.6) * 5. + vP.z * 1.4) * .5 + .5; vec3 c = mix(vec3(.30, .34, .28), vec3(.52, .55, .43), w * .5 + n2(vP.xz * 9.) * .4) * (.42 + .3 * vN.y); c += vec3(.55, .95, .85) * caustic(mod(vP.xz * .85, 6.28318) - 250., uTime * .55) * .55 * exp(-length(vP.xz) * .06); ${fog} gl_FragColor = vec4(c, 1.); }`), 0);
    // Rochas, corais e esponjas: uma malha só, com cor por vértice.
    const rnd = seeded(23), parts = [], put = (g, col, x, y, z) => { g = g.index ? g.toNonIndexed() : g; g.deleteAttribute('uv'); g.translate(x, y, z); g.computeVertexNormals(); const n = g.attributes.position.count, c = new Float32Array(n * 3), C = new THREE.Color(col); for (let i = 0; i < n; i++) { const k = .8 + .3 * rnd(); c.set([C.r * k, C.g * k, C.b * k], i * 3); } g.setAttribute('aC', new THREE.BufferAttribute(c, 3)); parts.push(g); };
    const spots = Array.from({ length: 34 }, (_, i) => { const a = i / 34 * TAU + rnd() * .4, r = 5.2 + rnd() ** 1.4 * 26; return [Math.sin(a) * r, Math.cos(a) * r]; });
    for (const [x, z] of spots) {
      const y = land(x, z), S = .5 + rnd() * 1.5; const rock = new THREE.IcosahedronGeometry(S, 1); rock.scale(1, .55 + rnd() * .5, 1); put(rock, 0x3d4a4c, x, y, z);
      const kind = rnd(), col = [0xff6f7d, 0xff9d4a, 0xb06bff, 0xffd257, 0xf04fa0][Math.floor(rnd() * 5)];
      if (kind < .45) for (let b = 0; b < 9; b++) { const L = .5 + rnd() * .9, g = new THREE.ConeGeometry(.07, L, 5).translate(0, L / 2, 0); g.rotateZ((rnd() - .5) * 1.5); g.rotateX((rnd() - .5) * 1.5); put(g, col, x + (rnd() - .5) * .5, y + S * .5, z + (rnd() - .5) * .5); }
      else if (kind < .75) for (let b = 0; b < 4; b++) put(new THREE.SphereGeometry(.2 + rnd() * .25, 10, 7).scale(1, .7, 1), col, x + (rnd() - .5) * S * 1.4, y + S * .45, z + (rnd() - .5) * S * 1.4);
      else for (let b = 0; b < 5; b++) { const L = .5 + rnd() * .8; put(new THREE.CylinderGeometry(.13, .09, L, 8, 1, true).translate(0, L / 2, 0).rotateZ((rnd() - .5) * .6), col, x + (rnd() - .5) * .7, y + S * .4, z + (rnd() - .5) * .7); }
    }
    this.add(mergeGeometries(parts), this.mat('attribute vec3 aC; varying vec3 vP, vN, vC; void main(){ vN = normal; vC = aC; vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }', `varying vec3 vP, vN, vC; uniform float uTime; ${NOISE}${WATER} void main(){ vec3 N = normalize(vN); vec3 c = vC * (.22 + .55 * max(N.y, 0.) + .18 * abs(N.x)); c += vec3(.5, .9, .8) * caustic(mod(vP.xz * 1.1, 6.28318) - 250., uTime * .6) * max(N.y, 0.) * .4; ${fog} gl_FragColor = vec4(c, 1.); }`, { side: THREE.DoubleSide }), 1);
    // Algas: ondulam no vértice.
    const kelp = new THREE.PlaneGeometry(.16, 1, 1, 9).translate(0, .5, 0), KN = 150, K = new THREE.InstancedBufferGeometry(); K.index = kelp.index; K.attributes.position = kelp.attributes.position; K.instanceCount = KN; const ka = new Float32Array(KN * 4), kb = new Float32Array(KN * 2);
    for (let i = 0; i < KN; i++) { const c = spots[Math.floor(rnd() * spots.length)], x = c[0] * 1.08 + (rnd() - .5) * 2.4, z = c[1] * 1.08 + (rnd() - .5) * 2.4; ka.set([x, land(x, z) - .05, z, 1.2 + rnd() * 3.2], i * 4); kb.set([rnd() * TAU, rnd()], i * 2); }
    K.setAttribute('iA', new THREE.InstancedBufferAttribute(ka, 4)); K.setAttribute('iB', new THREE.InstancedBufferAttribute(kb, 2));
    this.add(K, this.mat('attribute vec4 iA; attribute vec2 iB; uniform float uTime; varying vec3 vP; varying float vY; void main(){ float y = position.y, s = sin(uTime * .9 + iB.x + y * 2.6) * y * y * .34; float c = cos(iB.x), n = sin(iB.x); vec3 p = vec3(position.x * (1. - y * .7) * c, y * iA.w, position.x * (1. - y * .7) * n) + vec3(s, 0., s * .6) * iA.w * .5; vY = y + iB.y * .2; vP = p + iA.xyz; gl_Position = projectionMatrix * modelViewMatrix * vec4(vP, 1.); }', `varying vec3 vP; varying float vY; ${WATER} void main(){ vec3 c = mix(vec3(.03, .14, .08), vec3(.30, .55, .20), vY); ${fog} gl_FragColor = vec4(c, 1.); }`, { side: THREE.DoubleSide }), 1);
    // Peixes: cada um segue a sua órbita dentro do cardume.
    const body = new THREE.SphereGeometry(.5, 10, 7).scale(.34, .62, 1), tail = new THREE.ConeGeometry(.34, .5, 4).rotateX(-Math.PI / 2).scale(.16, 1, 1).translate(0, 0, .68), fish = mergeGeometries([body.toNonIndexed(), tail.toNonIndexed()]); fish.computeVertexNormals();
    const FN = 170, F = new THREE.InstancedBufferGeometry(); F.attributes.position = fish.attributes.position; F.attributes.normal = fish.attributes.normal; F.instanceCount = FN; const fa = new Float32Array(FN * 4), fb = new Float32Array(FN * 4), fc = new Float32Array(FN * 3);
    const schools = [[0, 2.4, -7, 3, 0xffa12e, .15], [-6, 1.8, -3, 4, 0x4fd3ff, .12], [5, 3.4, -9, 5, 0xffe04a, .17], [0, 4.6, 5, 9, 0xb4c6d8, .26], [2, 1.2, 4, 5, 0xff5d8f, .13]];
    for (let i = 0; i < FN; i++) { const [x, y, z, r, col, s] = schools[i % schools.length], C = new THREE.Color(col); fa.set([x + (rnd() - .5) * 1.6, y + (rnd() - .5) * 1.7, z + (rnd() - .5) * 1.6, r * (.7 + rnd() * .5)], i * 4); fb.set([(i % schools.length) * 1.3 + rnd() * 1.3, (.16 + rnd() * .05) * (i % 2 ? 1 : 1), s * (.7 + rnd() * .7), rnd() * TAU], i * 4); fc.set([C.r, C.g, C.b], i * 3); }
    F.setAttribute('iA', new THREE.InstancedBufferAttribute(fa, 4)); F.setAttribute('iB', new THREE.InstancedBufferAttribute(fb, 4)); F.setAttribute('iC', new THREE.InstancedBufferAttribute(fc, 3));
    this.add(F, this.mat('attribute vec4 iA, iB; attribute vec3 iC; uniform float uTime; varying vec3 vP, vN, vC; void main(){ float a = iB.x + uTime * iB.y, w = sin(uTime * 9. + iB.w - position.z * 3.) * .13 * smoothstep(-.5, .9, position.z); vec3 q = position + vec3(w, 0., 0.); vec3 dir = vec3(cos(a), .12 * cos(uTime * .7 + iB.w), -sin(a)); vec3 z = -normalize(dir), x = normalize(cross(vec3(0., 1., 0.), z)), y = cross(z, x); vec3 c = iA.xyz + vec3(sin(a) * iA.w, sin(uTime * .5 + iB.w) * .35, cos(a) * iA.w); vP = c + (x * q.x + y * q.y + z * q.z) * iB.z; vN = x * normal.x + y * normal.y + z * normal.z; vC = iC * (.75 + .5 * step(.0, sin(position.z * 14.))); gl_Position = projectionMatrix * modelViewMatrix * vec4(vP, 1.); }',
      `varying vec3 vP, vN, vC; ${WATER} void main(){ vec3 N = normalize(vN); vec3 c = vC * (.35 + .6 * max(N.y, 0.) + .15); c += pow(max(dot(N, normalize(vec3(.2, 1., -.2))), 0.), 18.) * .5; ${fog} gl_FragColor = vec4(c, 1.); }`), 1);
    // Águas-vivas.
    const bell = new THREE.SphereGeometry(.5, 20, 9, 0, TAU, 0, Math.PI * .56), arms = Array.from({ length: 9 }, (_, i) => new THREE.PlaneGeometry(.035, 1.5, 1, 8).translate(0, -.72, 0).rotateY(i / 9 * TAU).translate(Math.sin(i / 9 * TAU) * .28, .02, Math.cos(i / 9 * TAU) * .28)), jelly = mergeGeometries([bell, ...arms].map(g => g.toNonIndexed())), JN = 9, J = new THREE.InstancedBufferGeometry(); J.attributes.position = jelly.attributes.position; J.attributes.normal = jelly.attributes.normal; J.instanceCount = JN; const ja = new Float32Array(JN * 4);
    for (let i = 0; i < JN; i++) { const a = i / JN * TAU + .5, r = 6 + rnd() * 8; ja.set([Math.sin(a) * r, 2.6 + rnd() * 3.6, -Math.cos(a) * r, rnd() * TAU], i * 4); } J.setAttribute('iA', new THREE.InstancedBufferAttribute(ja, 4));
    this.add(J, this.mat('attribute vec4 iA; uniform float uTime; varying vec3 vP, vN; varying float vY; void main(){ float t = uTime * 1.5 + iA.w, k = sin(t); vec3 p = position; float low = smoothstep(.1, -1.4, p.y); p.xz *= 1. + k * .14 * (1. - low); p.y *= 1. - k * .08; p.x += sin(t * .8 + p.y * 4.) * low * .3; p.z += cos(t * .7 + p.y * 3.) * low * .3; vY = low; vN = normal; vP = p * 1.15 + iA.xyz + vec3(sin(uTime * .1 + iA.w) * 1.4, sin(t * .5) * .35, cos(uTime * .09 + iA.w) * 1.4); gl_Position = projectionMatrix * modelViewMatrix * vec4(vP, 1.); }',
      'varying vec3 vP, vN; varying float vY; uniform float uTime; void main(){ float f = pow(1. - abs(dot(normalize(vN), normalize(cameraPosition - vP))), 1.6); vec3 c = mix(vec3(.55, .35, 1.), vec3(.35, .95, 1.), .5 + .5 * sin(uTime * .4 + vP.x)); gl_FragColor = vec4(c * (.35 + f), (.16 + f * .6) * (1. - vY * .75)); }', { transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }), 6);
    // Raios de luz descendo da superfície.
    const rays = []; for (let i = 0; i < 13; i++) { const a = rnd() * TAU, r = 4 + rnd() * 15; rays.push(new THREE.PlaneGeometry(1.1 + rnd() * 1.8, 17).rotateZ(.22).rotateY(rnd() * Math.PI).translate(Math.sin(a) * r, 7.4, Math.cos(a) * r)); }
    this.add(mergeGeometries(rays), this.mat(PASS, `varying vec3 vP; varying vec2 vUv; uniform float uTime; ${NOISE} void main(){ float e = smoothstep(0., .5, vUv.x) * smoothstep(1., .5, vUv.x); float k = n2(vec2(vP.x * .5 + uTime * .22, vP.z * .5)); gl_FragColor = vec4(.55, .95, 1., e * e * k * k * .30 * smoothstep(0., .55, vUv.y)); }`, { transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }), 7);
    this.points(200, () => [(Math.random() - .5) * 22, Math.random() * 9, (Math.random() - .5) * 22], 'p.y = mod(position.y + uTime * (.25 + aS.x * .5), 9.); p.x += sin(uTime * 1.6 + aS.y * 40.) * .08; size = 5. + aS.z * 16.; vA = smoothstep(0., .6, p.y) * smoothstep(9., 7., p.y) * .7;', 'float ring = smoothstep(1., .82, d) * smoothstep(.55, .92, d) + smoothstep(.28, 0., length(gl_PointCoord - vec2(.34, .32)) * 2.) * .8; gl_FragColor = vec4(.75, .97, 1., ring * vA);');
    // Arraia que passa de vez em quando.
    const ray = new THREE.PlaneGeometry(5.2, 3, 22, 8).rotateX(-Math.PI / 2), yp = ray.attributes.position; for (let i = 0; i < yp.count; i++) { const x = yp.getX(i), z = yp.getZ(i), k = 1 - Math.abs(x) / 2.6; yp.setXYZ(i, x, k * k * .3 * (1 - Math.abs(z) / 2), z * (.12 + k * .88) + Math.abs(x) * .28); } ray.computeVertexNormals();
    this.ray = this.add(ray, this.mat('uniform float uTime; varying vec3 vP, vN; void main(){ vec3 p = position; p.y += sin(uTime * 1.5 - abs(p.x) * .9) * abs(p.x) * .32; vN = normalMatrix * normal; vP = (modelMatrix * vec4(p, 1.)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.); }', `varying vec3 vP, vN; ${WATER} void main(){ vec3 c = (gl_FrontFacing ? vec3(.10, .16, .22) : vec3(.62, .70, .72)) * .8; ${fog} gl_FragColor = vec4(c, 1.); }`, { side: THREE.DoubleSide }), 1);
  }
  tick(dt, t) { const a = t * .075; this.ray.position.set(Math.sin(a) * 11, 4.6 + Math.sin(t * .3) * .5, Math.cos(a) * 11 - 1); this.ray.rotation.set(0, a + Math.PI / 2 * -1, .16); }
}

/* ================================================================== cidade */

class City extends World {
  build() {
    this.sky(`float y = d.y; c = mix(vec3(.13, .055, .16), vec3(.012, .016, .055), smoothstep(-.05, .5, y)); c += vec3(.55, .20, .22) * exp(-max(y, 0.) * 13.) * .42;
      vec3 q = vec3(d.x, d.y * 3., d.z) * 2.6; float cl = smoothstep(.46, .78, fbm(q + 5.)) * smoothstep(.0, .2, y); c = mix(c, vec3(.17, .085, .19), cl * .8); c += stars(d, 170., .988) * smoothstep(.15, .5, y) * .55 * (1. - cl);
      vec3 M = normalize(vec3(.45, .5, -.8)); float m = dot(d, M); c += vec3(.75, .8, .95) * pow(max(m, 0.), 240.) * .35; if (m > .9989) { float k = .78 + .3 * fbm(d * 60.); c = vec3(.93, .94, .90) * k; }`);
    const rnd = seeded(5), DEPTH = -78, cell = 24, H = [], pos = [];
    for (let gx = -8; gx <= 8; gx++) for (let gz = -8; gz <= 8; gz++) { if (!gx && !gz) continue; const r = Math.hypot(gx, gz); if (r > 8.4) continue; for (let k = 0; k < (r < 4 ? 2 : 1); k++) { const tall = Math.exp(-(((gx - 1) ** 2 + (gz + 4) ** 2) / 14)), hh = 22 + rnd() * 48 + tall * 92 * (.5 + rnd() * .6) - (r < 1.8 ? 26 : 0), w = (k ? 7 : 12) + rnd() * 5; H.push([gx * cell + (k ? 5 : -1.5) * (rnd() > .5 ? 1 : -1), gz * cell + (rnd() - .5) * 5, w, Math.max(16, hh), 8 + rnd() * 8]); } }
    const box = new THREE.BoxGeometry(1, 1, 1).translate(0, .5, 0), B = new THREE.InstancedBufferGeometry(); B.index = box.index; B.attributes.position = box.attributes.position; B.attributes.normal = box.attributes.normal; B.instanceCount = H.length; const ia = new Float32Array(H.length * 4), ib = new Float32Array(H.length * 3);
    H.forEach(([x, z, w, hh, d], i) => { ia.set([x, z, w, d], i * 4); ib.set([hh, rnd(), rnd()], i * 3); if (hh + DEPTH > -8 && rnd() < .7) pos.push([x, hh + DEPTH + .8, z]); }); B.setAttribute('iA', new THREE.InstancedBufferAttribute(ia, 4)); B.setAttribute('iB', new THREE.InstancedBufferAttribute(ib, 3));
    this.add(B, this.mat(`attribute vec4 iA; attribute vec3 iB; varying vec3 vP, vN, vB; varying vec2 vW; void main(){ vec3 p = position * vec3(iA.z, iB.x, iA.w); vN = normal; vB = iB; vW = abs(normal.y) > .5 ? vec2(-9.) : vec2(abs(normal.x) > .5 ? p.z + iA.w * .5 : p.x + iA.z * .5, p.y); vP = p + vec3(iA.x, ${DEPTH}., iA.y); gl_Position = projectionMatrix * modelViewMatrix * vec4(vP, 1.); }`, `
      varying vec3 vP, vN, vB; varying vec2 vW; uniform float uTime; ${NOISE} void main(){
        vec3 c = mix(vec3(.030, .034, .062), vec3(.055, .042, .075), vB.y) * (.7 + .5 * abs(vN.x)); float dist = length(vP - cameraPosition);
        if (vW.x > -5.) { vec2 s = vB.z > .6 ? vec2(1.5, 3.2) : vec2(2.1, 3.), g = vW / s, id = floor(g), f = fract(g); float r = h1(id + floor(vB.yz * 97.)), on = step(.56 - .18 * vB.z, r), w = smoothstep(.10, .20, f.x) * smoothstep(.90, .80, f.x) * smoothstep(.16, .28, f.y) * smoothstep(.86, .74, f.y), fade = smoothstep(150., 40., dist); w = mix(.42, w, fade);
          float slow = step(.985, h1(id * 1.7 + floor(uTime * .12 + r * 9.))); on = abs(on - slow); vec3 lamp = mix(vec3(1., .72, .38), mix(vec3(.62, .82, 1.), vec3(1., .46, .72), step(.86, fract(r * 13.))), step(.62, fract(r * 7.))); c += lamp * w * on * (.35 + .75 * fract(r * 31.)); c += vec3(1., .5, .25) * exp(-vW.y * .10) * .20; }
        else c += vec3(.02, .022, .04);
        c = mix(c, vec3(.16, .075, .15), 1. - exp(-pow(dist * .0072, 1.6))); gl_FragColor = vec4(c, 1.); }`), -4);
    // Ruas com faróis passando: branco para um lado, vermelho para o outro.
    this.add(new THREE.PlaneGeometry(420, 420).rotateX(-Math.PI / 2).translate(0, DEPTH, 0), this.mat(PASS, `varying vec3 vP; uniform float uTime; ${NOISE} float road(float v) { return abs(abs(mod(v + ${cell / 2}., ${cell}.) - ${cell / 2}.) - ${cell / 2}.); }
      vec3 cars(float along, float across, float seed) { float lane = across > 0. ? 1. : -1., s = along * lane + uTime * 11. + seed * 37., id = floor(s / 9.), f = fract(s / 9.); float on = step(.45, h1(vec2(id, seed))); float a = smoothstep(.12, .0, abs(f - .5)) * smoothstep(1.4, .2, abs(abs(across) - 2.)); return (lane > 0. ? vec3(1., .93, .78) : vec3(1., .13, .10)) * a * on * 2.2; }
      void main(){ vec3 c = vec3(.028, .022, .042); float ax = mod(vP.x, ${cell}.) - ${cell / 2}., az = mod(vP.z, ${cell}.) - ${cell / 2}.; float rx = step(abs(ax), 4.), rz = step(abs(az), 4.); c += (rx + rz) * vec3(.20, .11, .06) * .7; c += rx * cars(vP.z, ax, floor(vP.x / ${cell}.)) + rz * cars(vP.x, az, floor(vP.z / ${cell}.) + 40.); c = mix(c, vec3(.16, .075, .15), 1. - exp(-pow(length(vP.xz) * .0075, 1.7))); gl_FragColor = vec4(c, 1.); }`), -5);
    this.points(pos.length, i => pos[i], 'size = 520.; vA = pow(.5 + .5 * sin(uTime * 2.2 + aS.x * 6.28), 6.);', 'gl_FragColor = vec4(1., .16, .12, pow(max(0., 1. - d), 2.2) * vA);');
    this.points(90, i => [0, 0, 0, Math.random(), Math.random(), i % 5, Math.random()], 'float s = mod(uTime * (14. + aS.x * 8.) + aS.y * 360., 360.) - 180.; float l = (aS.z - 2.) * 26. + 9.; p = aS.w > .5 ? vec3(s, 10. + aS.z * 6. - 22., l) : vec3(l, 6. + aS.z * 7. - 20., -s); size = 260.; vA = smoothstep(180., 130., abs(s)) * .9;', 'gl_FragColor = vec4(mix(vec3(.55, .85, 1.), vec3(1., .45, .75), step(.5, vS.w)), pow(max(0., 1. - d), 2.4) * vA);');
    // Letreiros.
    const sign = (x, y, z, w, hh, ry, k) => { const m = this.add(new THREE.PlaneGeometry(w, hh), this.mat(PASS, `varying vec2 vUv; uniform float uTime; ${NOISE} void main(){ vec2 p = vUv; float t = uTime + ${k}.; vec3 a = .5 + .5 * cos(vec3(0., 2., 4.) + t * .5 + ${k}.), b = .5 + .5 * cos(vec3(1., 3., 5.) + t * .37); vec3 c = mix(a, b, smoothstep(.3, .7, n2(p * vec2(3., 5.) + t * .5))); vec2 o = p - .5; o.x *= ${(w / hh).toFixed(2)}; float r = length(o), s = smoothstep(.02, .0, abs(r - .18 - .1 * sin(t))) + smoothstep(.02, 0., abs(r - .30)); c = c * .55 + s; c *= .75 + .25 * sin(p.y * 260.); c *= step(.015, p.x) * step(p.x, .985) * step(.015, p.y) * step(p.y, .985); gl_FragColor = vec4(c, 1.); }`, { side: THREE.DoubleSide }), -3); m.position.set(x, y, z); m.rotation.y = ry; };
    sign(-15.5, -4, -15, 9, 15, .75, 1); sign(20, 2, -21, 13, 8, -.72, 5); sign(3, -11, 24, 16, 9, Math.PI, 9);
    for (const [x, z, k] of [[-60, -95, 0], [85, -70, 2.4]]) { const b = this.add(new THREE.CylinderGeometry(7, .4, 130, 18, 1, true).translate(0, 65, 0), this.mat(PASS, 'varying vec2 vUv; void main(){ gl_FragColor = vec4(.72, .8, 1., (1. - vUv.y) * .13); }', { transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }), -2); b.position.set(x, -20, z); (this.beams ??= []).push([b, k]); }
    // Terraço com heliponto.
    this.deck(`float hh = max(step(abs(abs(vP.x) - .62), .16) * step(abs(vP.z), 1.05), step(abs(vP.z), .16) * step(abs(vP.x), .62)); c = vec3(.055, .058, .085) * (.85 + .3 * n2(vP.xz * 8.)); c = mix(c, vec3(.72, .74, .80) * .55, max(hh, ln(r - 2., .07)) * .8); float led = smoothstep(.10, .0, abs(r - 4.3)) * step(.5, fract(a / 6.28318 * 20. - uTime * .25)); c += led * vec3(1., .42, .72); c += pow(1. - abs(d.y), 4.) * vec3(.22, .10, .22);`, 4.6, 0xff6fae);
    this.add(new THREE.CylinderGeometry(4.6, 4.6, 80, 48, 1, true).translate(0, -40.02, 0), new THREE.MeshBasicMaterial({ color: 0x0b0c16 }), 1);
    this.add(new THREE.CylinderGeometry(4.55, 4.55, 1, 60, 1, true).translate(0, .5, 0), this.mat(PASS, 'varying vec3 vP; varying vec2 vUv; void main(){ gl_FragColor = vec4(.55, .75, 1., .05 + smoothstep(.95, 1., vUv.y) * .7); }', { transparent: true, depthWrite: false, side: THREE.DoubleSide }), 4);
  }
  tick(dt, t) { for (const [b, k] of this.beams) b.rotation.set(Math.sin(t * .22 + k) * .42, 0, Math.cos(t * .17 + k) * .42); }
}

/* ================================================================== neve */

class Snow extends World {
  build() {
    const SKY = /* glsl */`vec3 dome(vec3 d) { float y = max(d.y, 0.); vec3 n = mix(vec3(.055, .11, .20), vec3(.008, .016, .055), smoothstep(0., .55, y)), s = mix(vec3(1., .62, .50), vec3(.36, .34, .62), smoothstep(0., .34, y)); s = mix(s, vec3(.11, .16, .42), smoothstep(.28, .9, y)); return mix(s, n, uNight); }`;
    this.add(new THREE.SphereGeometry(200, 48, 28), this.mat(PASS, `varying vec3 vP; uniform float uTime, uNight; ${NOISE}${SKY} void main(){ vec3 d = normalize(vP - vec3(0., 1.6, 0.)); vec3 c = dome(d);
      c += stars(d, 130., .988) * smoothstep(.12, .45, d.y) * mix(.15, .9, uNight);
      if (d.y > .06) { vec2 q = d.xz / (d.y + .18); float t = uTime * .06, glow = 0.; vec3 au = vec3(0.); for (int i = 0; i < 3; i++) { float k = float(i); float w = n2(q * vec2(.9, .55) + vec2(t + k * 3.7, k * 5.1)); float line = 1. - abs(sin((q.x * 1.1 + w * 3.2 + k * 1.9) * 1.25)); line = pow(line, 5.) * (.55 + .45 * n2(vec2(q.x * 9. + t * 6., k))); au += line * mix(vec3(.12, 1., .55), vec3(.62, .25, 1.), clamp(d.y * 1.5 - .25 + w * .4, 0., 1.)); } c += au * smoothstep(.06, .30, d.y) * smoothstep(1.05, .5, d.y) * mix(.10, .62, uNight); }
      gl_FragColor = vec4(c + (h1(gl_FragCoord.xy) - .5) / 150., 1.); }`, { side: THREE.BackSide, depthWrite: false }), -10);
    const shade = `varying vec3 vP, vN; uniform float uNight; ${NOISE}${SKY}`, land = (x, z) => { const r = Math.hypot(x, z), k = clamp((r - 5) / 12, 0, 1); return -.35 - (1 - k) * .1 + k * (1.5 * Math.sin(x * .09 + 2) * Math.cos(z * .08) + .5 * Math.sin(x * .27 + z * .22)); };
    const g = new THREE.PlaneGeometry(180, 180, 80, 80).rotateX(-Math.PI / 2), p = g.attributes.position; for (let i = 0; i < p.count; i++) p.setY(i, land(p.getX(i), p.getZ(i))); g.computeVertexNormals();
    const V = 'varying vec3 vP, vN; void main(){ vN = normalize(normal); vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }';
    const air = 'c = mix(c, dome(vec3(normalize(vP).x, .02, normalize(vP).z)), 1. - exp(-pow(length(vP.xz) * .0088, 1.7)));';
    this.add(g, this.mat(V, `${shade} void main(){ vec3 N = normalize(vN + vec3(n2(vP.xz * 2.) - .5, 0., n2(vP.xz * 2. + 9.) - .5) * .25); float l = max(dot(N, normalize(vec3(.4, .55, -.6))), 0.); vec3 c = mix(mix(vec3(.38, .36, .58), vec3(1., .82, .78), l), mix(vec3(.07, .11, .22), vec3(.34, .46, .66), l), uNight); c += step(.992, h1(floor(vP.xz * 60.))) * .25 * l; float fire = exp(-length(vP.xz - vec2(-1.6, -4.9)) * .55); c += vec3(1., .45, .14) * fire * .7; ${air} gl_FragColor = vec4(c, 1.); }`), 0);
    // Montanhas com neve no alto e rocha nas encostas.
    const ridge = (x, s) => { let v = 0; for (let o = 0, a = .5, f = 3; o < 6; o++, a *= .52, f *= 2) v += a * Math.abs(Math.sin(x * f + s * (o + 1.7)) * Math.cos(x * (f + 1) + s * 2.1 * o)); return v; }, parts = [];
    for (const [R, H, seed, n] of [[150, 58, 2.2, 190], [104, 27, 5.4, 160]]) { const rows = 7, pos = [], idx = []; for (let j = 0; j <= rows; j++) for (let i = 0; i < n; i++) { const a = i / n * TAU, t = j / rows, peak = H * (.28 + ridge(a, seed) * 1.5), jit = Math.sin(i * 7.13 + j * 3.7 + seed) * .5, r = R - (1 - t) * H * .9 + (j && j < rows ? jit * H * .10 : 0), aj = a + (j && j < rows ? jit * .5 * TAU / n : 0); pos.push(Math.sin(aj) * r, -2 + peak * Math.pow(t, 1.3), Math.cos(aj) * r); if (j < rows) { const q = (i + 1) % n, o = j * n; idx.push(o + i, o + q, o + i + n, o + q, o + q + n, o + i + n); } } const m = new THREE.BufferGeometry(); m.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); m.setIndex(idx); const f = m.toNonIndexed(); f.computeVertexNormals(); parts.push(f); }
    this.add(mergeGeometries(parts), this.mat(V, `${shade} void main(){ vec3 N = normalize(vN); N *= sign(dot(N, -vP)) ; float l = max(dot(N, normalize(vec3(.5, .5, -.2))), 0.), snow = smoothstep(.22, .48, abs(N.y) + n2(vP.xy * .35) * .3 + vP.y * .008); vec3 rock = mix(vec3(.30, .22, .30), vec3(.05, .065, .11), uNight), ice = mix(mix(vec3(.46, .40, .62), vec3(1., .74, .66), l), mix(vec3(.10, .15, .28), vec3(.50, .64, .86), l), uNight); vec3 c = mix(rock * (.5 + l), ice, snow); c = mix(c, dome(vec3(normalize(vP).x, .03, normalize(vP).z)), clamp(.62 - vP.y * .013, .10, .62)); gl_FragColor = vec4(c, 1.); }`, { side: THREE.DoubleSide }), -3);
    // Pinheiros com neve nos galhos.
    const rnd = seeded(31), tree = []; for (let k = 0; k < 4; k++) tree.push(new THREE.ConeGeometry(.62 - k * .13, .85, 8).translate(0, .75 + k * .48, 0)); tree.push(new THREE.CylinderGeometry(.08, .11, .5, 6).translate(0, .2, 0)); const T = mergeGeometries(tree.map(x => x.toNonIndexed())), TN = 210, I = new THREE.InstancedBufferGeometry(); I.attributes.position = T.attributes.position; I.attributes.normal = T.attributes.normal; I.instanceCount = TN; const ta = new Float32Array(TN * 4);
    for (let i = 0; i < TN; i++) { const a = rnd() * TAU, r = 10 + rnd() ** .8 * 60, x = Math.sin(a) * r, z = Math.cos(a) * r; ta.set([x, land(x, z) - .1, z, 1.3 + rnd() * 2.1], i * 4); } I.setAttribute('iA', new THREE.InstancedBufferAttribute(ta, 4));
    this.add(I, this.mat('attribute vec4 iA; varying vec3 vP, vN; varying float vY; void main(){ float a = iA.x * 9.; vec3 q = vec3(position.x * cos(a) - position.z * sin(a), position.y, position.x * sin(a) + position.z * cos(a)); vN = vec3(normal.x * cos(a) - normal.z * sin(a), normal.y, normal.x * sin(a) + normal.z * cos(a)); vY = position.y; vP = q * iA.w + iA.xyz; gl_Position = projectionMatrix * modelViewMatrix * vec4(vP, 1.); }', `${shade} varying float vY; void main(){ float tier = fract((vY - .33) / .48), s = smoothstep(.34, .74, tier + n2(vP.xz * 5.) * .3) * step(.35, vY), l = .35 + .65 * max(dot(normalize(vN), normalize(vec3(.4, .6, -.5))), 0.); vec3 c = mix(mix(vec3(.13, .16, .16), vec3(.02, .045, .055), uNight), mix(vec3(.98, .84, .86), vec3(.36, .47, .66), uNight), s) * l; if (vY < .38) c = vec3(.09, .06, .05) * (1.5 - uNight); ${air} gl_FragColor = vec4(c, 1.); }`), 1);
    // Cabana com as janelas acesas.
    const cab = new THREE.Group(), wood = new THREE.MeshStandardMaterial({ color: 0x5b3a24, roughness: .9 }), white = new THREE.MeshStandardMaterial({ color: 0xdfe8f5, roughness: .9 }), lamp = new THREE.MeshBasicMaterial({ color: 0xffc46b }), B = (w, h, d, x, y, z, m, rz = 0) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(x, y, z); o.rotation.z = rz; cab.add(o); };
    B(4.4, 2.3, 3.4, 0, 1.1, 0, wood); B(3.2, .22, 4.1, -1.25, 2.95, 0, white, .66); B(3.2, .22, 4.1, 1.25, 2.95, 0, white, -.66); B(.7, .8, .05, -1.2, 1.3, 1.72, lamp); B(.7, .8, .05, 1.2, 1.3, 1.72, lamp); B(.8, 1.6, .05, 0, .85, 1.72, new THREE.MeshStandardMaterial({ color: 0x2f1d12 })); B(.55, 1.5, .55, 1.4, 3.6, -.5, wood);
    const cx = 9.5, cz = -13.5; cab.position.set(cx, land(cx, cz), cz); cab.rotation.y = -.55; this.group.add(cab);
    this.points(24, i => [cx + 1.1, land(cx, cz) + 4.4, cz - .9, i / 24], 'float k = fract(uTime * .11 + aS.x); p += vec3(k * k * 1.8 + sin(k * 9. + aS.y * 6.) * .15, k * 4.2, -k * .5); size = 130. + k * 420.; vA = sin(k * 3.1416) * .13;', 'gl_FragColor = vec4(.75, .78, .88, pow(max(0., 1. - d), 1.4) * vA);');
    // Fogueira.
    const F = [-1.6, -.02, -4.9], logs = Array.from({ length: 5 }, (_, i) => new THREE.CylinderGeometry(.06, .07, .8, 7).rotateZ(1.15).rotateY(i / 5 * TAU).translate(F[0], F[1] - .15, F[2])); this.add(mergeGeometries(logs), wood, 1);
    this.points(70, () => [F[0], F[1], F[2]], 'float k = fract(uTime * (.7 + aS.x * .7) + aS.y); float s = aS.z * 6.28; p += vec3(sin(s + k * 3.) * .17 * (1. - k), k * (.55 + aS.w * .5), cos(s + k * 2.) * .17 * (1. - k)); size = 230. * (1. - k * .75); vA = smoothstep(0., .12, k) * (1. - k) * .55;', 'gl_FragColor = vec4(mix(vec3(1., .75, .3), vec3(1., .25, .05), d + .1), pow(max(0., 1. - d), 1.5) * vA);');
    this.points(26, () => [F[0], F[1], F[2]], 'float k = fract(uTime * .28 + aS.y); p += vec3(sin(aS.z * 30. + k * 6.) * .35 * k, k * 2.6, cos(aS.x * 30. + k * 5.) * .35 * k); size = 12.; vA = (1. - k);', 'gl_FragColor = vec4(1., .55, .18, pow(max(0., 1. - d), 1.5) * vA);');
    this.points(1100, () => [(Math.random() - .5) * 26, Math.random() * 13, (Math.random() - .5) * 26], 'p.y = mod(position.y - uTime * (.45 + aS.x * .5), 13.) - .8; p.x += sin(uTime * .7 + aS.y * 30.) * .5 + uTime * .0; p.z += cos(uTime * .6 + aS.z * 30.) * .4; size = 8. + aS.w * 13.; vA = .75 * smoothstep(-.8, 0., p.y) * smoothstep(.5, 1.4, length(p - vec3(0., 1.6, 0.)));', 'gl_FragColor = vec4(.92, .96, 1., pow(max(0., 1. - d), 1.3) * vA);', {}, 8);
    this.deck(`float b = fract(vP.x * 3.6), id = floor(vP.x * 3.6); c = mix(vec3(.23, .145, .09), vec3(.34, .22, .14), h1(vec2(id, 2.))) * (.8 + .25 * n2(vec2(vP.x * 30., vP.z * 1.8))); c *= .45 + .55 * smoothstep(.0, .06, b) * smoothstep(1., .94, b); c *= mix(1.15, .5, uNight); float s = smoothstep(.52, .7, n2(vP.xz * 1.5 + 4.) * .6 + r / 4.6 * .5); c = mix(c, mix(vec3(.95, .82, .84), vec3(.33, .43, .62), uNight), s); c += vec3(1., .45, .14) * exp(-length(vP.xz - vec2(-1.6, -4.9)) * .7) * .8 * (.85 + .15 * sin(uTime * 9.));`, 4.6, 0xffc987);
  }
}

const MAKE = { space: Space, sea: Sea, city: City, snow: Snow };
export const makeWorld = (id, sys) => new MAKE[id](sys);
