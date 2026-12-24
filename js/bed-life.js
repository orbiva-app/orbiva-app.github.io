/**
 * bed-life.js: a vida em volta da cama no oceano.
 *
 *   gato      dorme na coberta e respira; ao receber carinho, levanta a cabeça e ronrona
 *   baleia    passa de tempos em tempos, solta o jato e mergulha. A de pelúcia, ao pé da cama, chama a de verdade
 *   lampião   um toque apaga as luzes, outro acende
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const { clamp, smoothstep, lerp } = THREE.MathUtils, TAU = Math.PI * 2, rnd = (a, b) => a + Math.random() * (b - a);
const paint = (g, r, gg, b) => { g = g.index ? g.toNonIndexed() : g; const n = g.attributes.position.count, c = new Float32Array(n * 3); for (let i = 0; i < n; i++) c.set([r, gg, b], i * 3); g.setAttribute('color', new THREE.BufferAttribute(c, 3)); g.deleteAttribute('uv'); return g; };
const ball = (x, y, z, sx, sy, sz, col, n = 18) => paint(new THREE.SphereGeometry(1, n, n * .7 | 0).scale(sx, sy, sz).translate(x, y, z), ...col);
const CAT = new THREE.Vector3(.64, .775, -1.30), PLUSH = new THREE.Vector3(-.72, .91, -1.28), SWIM = 12;

export class BedLife {
  /** bed: o mundo da cama. air e lamp vêm dele: as cores do ar e o lugar do lampião. */
  constructor(bed, air, lamp) { this.bed = bed; this.air = air; this.lampAt = lamp; this.on = true; this.love = 0; this.lift = 0; this.swim = -1; this.next = 16; this.inv = new THREE.Matrix4(); this.ray = new THREE.Ray(); this.v = new THREE.Vector3(); this.#cat(); this.#whale(); }

  #cat() {
    const { bed } = this, fur = [.50, .52, .57], light = [.95, .93, .90], g = new THREE.Group(); g.position.copy(CAT); g.rotation.y = -.10; g.scale.setScalar(1.12); bed.rig.add(g);
    // Deitado de lado: lombo, quadril, ombro, patas brancas sob a cabeça e o rabo dando a volta pela frente.
    const tail = new THREE.TubeGeometry(new THREE.CatmullRomCurve3([[.17, .035, -.03], [.235, .024, .02], [.215, .020, .10], [.12, .020, .145], [.02, .020, .150]].map(q => new THREE.Vector3(...q))), 34, .0165, 10);
    const body = mergeGeometries([ball(.03, .070, 0, .160, .080, .100, fur, 26), ball(.115, .070, .018, .082, .078, .092, fur, 22), ball(-.075, .064, .010, .078, .070, .086, fur, 22), ball(.098, .022, .098, .058, .021, .026, light, 14), ball(-.150, .018, .118, .023, .017, .044, light, 14), ball(-.092, .018, .124, .023, .017, .044, light, 14), ball(-.105, .050, .068, .050, .044, .036, light, 14), paint(tail, ...fur), ball(.02, .020, .150, .019, .018, .017, light, 12)]);
    const coat = 'float bar = smoothstep(.30, .95, sin(vL.x * 88. + sin(vL.z * 34.) * 1.1 + sin(vL.y * 30.))) * smoothstep(.045, .115, vL.y); c *= 1. - .40 * bar; c *= .88 + .24 * n2(vL.xz * 240. + vL.y * 90.);';
    this.cat = bed.add2(g, body, bed._soft(coat, 'float br = .5 + .5 * sin(uTime * 1.55); p.y *= 1. + .075 * br; p.xz *= 1. + .014 * br;'), 4);
    const dark = [.10, .10, .13], ear = s => { const e = new THREE.ConeGeometry(.025, .052, 4).rotateY(Math.PI / 4).scale(1, 1, .55).rotateZ(-s * .28).translate(s * .036, .058, -.004); return paint(e, ...fur); }, shut = s => paint(new THREE.TorusGeometry(.0105, .0021, 6, 12, Math.PI).rotateZ(Math.PI).translate(s * .0245, .012, .0565), ...dark);
    const head = mergeGeometries([ball(0, 0, 0, .062, .054, .058, fur), ear(1), ear(-1), ball(.012, -.017, .050, .017, .013, .013, light, 10), ball(-.012, -.017, .050, .017, .013, .013, light, 10), ball(0, -.008, .0615, .0060, .0045, .0045, [.86, .40, .40], 8), shut(1), shut(-1)]);
    this.head = bed.add2(g, head, bed._soft('c *= 1. - .42 * smoothstep(.4, .95, cos(vL.x * 270.)) * smoothstep(.018, .040, vL.y) * step(vL.y, .054) * step(abs(vL.x), .030); c *= .92 + .16 * n2(vL.xy * 300.);'), 4); this.headAt = new THREE.Vector3(-.122, .074, .098);
    this.hearts = bed.points(9, i => [CAT.x + rnd(-.09, .09), CAT.y + .14, CAT.z + rnd(-.05, .09), i / 9], 'float k = fract(uTime * .55 + aS.x); p += vec3(sin(k * 6. + aS.y * 6.) * .03, k * .30, 0.); size = 20. + aS.z * 16.; vA = sin(k * 3.1416) * uLove;', 'vec2 q = (gl_PointCoord - .5) * 2.7; q.y = .18 - q.y; float a = dot(q, q) - 1.; if (a * a * a - q.x * q.x * q.y * q.y * q.y > 0.) discard; gl_FragColor = vec4(1., .36, .50, vA);', { uLove: this.uLove = { value: 0 } }, 8);
    this.hearts.material.vertexShader = this.hearts.material.vertexShader.replace('void main', 'uniform float uLove; void main'); this.hearts.material.blending = THREE.NormalBlending; bed.rig.add(this.hearts);
  }

  #whale() {
    const { bed } = this, w = this.whale = new THREE.Group(), body = new THREE.SphereGeometry(1, 48, 30), p = body.attributes.position; w.visible = false; bed.group.add(w);
    for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i), z = p.getZ(i), thin = 1 - .86 * smoothstep(-z, -.15, 1), jaw = z > .3 ? 1 - .22 * smoothstep(z, .3, 1) : 1; p.setXYZ(i, x * 1.15 * thin * jaw, y * (y > 0 ? .92 : 1.12) * thin, z * 4.6 + (z > .6 ? .35 * (z - .6) : 0)); }
    const wing = (x, y, z, sx, sz, ry, rz) => { const g = new THREE.SphereGeometry(1, 18, 10).scale(sx, .10, sz).translate(sx * .85, 0, 0).rotateZ(rz).rotateY(ry).translate(x, y, z); return paint(g, .5, .5, .5); };
    const fin = paint(new THREE.ConeGeometry(.42, .55, 12).scale(.22, 1, 1).rotateX(-.55).translate(0, .82, -1.35), .5, .5, .5);
    const g = mergeGeometries([paint(body, .5, .5, .5), fin, wing(.05, .02, -4.35, .82, .42, .42, .12), wing(-.05, .02, -4.35, .82, .42, Math.PI - .42, -.12), wing(.75, -.45, 1.5, 1.05, .34, .65, -.42), wing(-.75, -.45, 1.5, 1.05, .34, Math.PI - .65, .42)]); g.computeVertexNormals();
    this.uBend = { value: 0 };
    bed.add2(w, g, bed.mat('varying vec3 vN, vP, vL; uniform float uBend; void main(){ vec3 p = position; float b = min(p.z, 0.); p.y += uBend * b * b * .055; vL = position; vN = normalize(mat3(modelMatrix) * normal); vP = (modelMatrix * vec4(p, 1.)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.); }',
      `varying vec3 vN, vP, vL; ${this.air} void main(){ vec3 to = cameraPosition - vP, V = normalize(to), N = normalize(vN), R = reflect(-V, N); float d = length(to), low = smoothstep(-.05, -.55, vL.y);
        vec3 c = mix(vec3(.105, .150, .205), vec3(.45, .52, .58), low * (.72 + .28 * smoothstep(-.2, .5, sin(vL.x * 24.)))); c *= mix(vec3(1.35), vec3(.72, .84, 1.12), uNight) * (.42 + .72 * (.5 + .5 * N.y)); c += horizon() * (pow(1. - max(dot(N, V), 0.), 3.) * .75 + .10) + zenith() * .22;
        c += (horizon() + .22) * pow(max(dot(R, normalize(vec3(-.32, .50, -.70))), 0.), 26.) * .85; c = mix(c, horizon(), 1. - exp(-pow(d * .0145, 1.35))); gl_FragColor = vec4(c, 1.); }`, {}, { uBend: this.uBend }), 1);
    // Jato e a espuma em volta do corpo. As bolhas usam o relógio próprio de cada um.
    this.uBlow = { value: 9 }; this.uFoam = { value: 0 }; const declare = (m, u) => { m.material.vertexShader = m.material.vertexShader.replace('void main', `uniform float ${u}; void main`); return m; };
    this.jet = declare(bed.points(170, () => [0, 0, 0], 'float k = uBlow - aS.w * .75; vec2 o = aS.xz - .5; p += vec3(o.x * (.35 + 2.6 * k * k), (3.2 + aS.y * 4.6) * k - 3.0 * k * k, o.y * (.35 + 2.6 * k * k)); size = 190. + 620. * k; vA = step(0., k) * smoothstep(0., .12, k) * smoothstep(1.8, .3, k) * (.05 + .07 * aS.y);', 'gl_FragColor = vec4(.72, .80, .90, pow(max(0., 1. - d), 1.4) * vA);', { uBlow: this.uBlow }, 6), 'uBlow');
    this.foam = declare(bed.points(190, () => { const a = Math.random() * TAU, r = rnd(.85, 1.35); return [Math.sin(a) * 1.35 * r, 0, Math.cos(a) * 3.7 * r]; }, 'float k = fract(uTime * (.7 + aS.x * .6) + aS.y); p.y += sin(k * 3.1416) * (.15 + aS.z * .55); p.xz *= 1. + k * .22; size = 260. + aS.w * 320.; vA = (1. - k) * uFoam * .34;', 'gl_FragColor = vec4(.74, .83, .90, pow(max(0., 1. - d), 1.3) * vA);', { uFoam: this.uFoam }, 6), 'uFoam');
  }

  /** Chama a baleia. Ela passa de lado, na frente de quem está olhando. */
  call() {
    if (this.swim >= 0) return false; const yaw = this.bed.sys.gyro?.yaw || 0, side = Math.random() < .5 ? -1 : 1, a = yaw + side * rnd(.05, .30), R = rnd(12.5, 16);
    this.at = new THREE.Vector3(-Math.sin(a) * R, 0, -Math.cos(a) * R); this.dir = -a + side * (Math.PI / 2 + rnd(-.25, .15)); this.go = new THREE.Vector3(Math.sin(this.dir), 0, Math.cos(this.dir)); this.swim = 0; this.blown = false; this.bed.sys.sound.play('whale'); return true;
  }
  lamp() { this.on = !this.on; this.lit = this.on ? 0 : null; if (!this.on) this.bed.lit.value = 0; this.bed.sys.sound.play('toggle'); }
  pet() { const s = this.bed.sys.sound; if (this.love < .05) s.play('meow'); this.love = 1; for (let i = 0; i < 5; i++) setTimeout(() => this.love > 0 && this.bed.sys.env === this.bed && s.play('purr'), 380 + i * 470); }

  /** Um toque ou uma pinça na cena. Devolve se acertou alguma coisa. */
  touch(p) {
    if (!this.bed.group.visible) return false; this.bed.rig.updateWorldMatrix(true, false); const r = this.ray.copy(p.ray).applyMatrix4(this.inv.copy(this.bed.rig.matrixWorld).invert());
    const hits = [[this.v.copy(this.lampAt).distanceTo(r.origin), this.lampAt, .15, () => this.lamp()], [CAT.distanceTo(r.origin), CAT.clone().setY(CAT.y + .06), .21, () => this.pet()], [PLUSH.distanceTo(r.origin), PLUSH, .24, () => { this.squeeze = 1; if (!this.call()) this.bed.sys.sound.play('press'); }]].filter(([, c, R]) => r.distanceSqToPoint(c) < R * R).sort((a, b) => a[0] - b[0]);
    if (!hits.length) return false; hits[0][3](); return true;
  }

  tick(dt, t) {
    const { bed } = this, ease = v => 1 - Math.exp(-dt * v);
    // Luzes: acendem em sequência, como na chegada.
    const u = bed.u.uLamp; u.value += ((this.on ? 1 + .05 * Math.sin(t * 9) * Math.sin(t * 5.3) : 0) - u.value) * ease(7); bed.flame.visible = u.value > .12; if (this.lit != null) { this.lit += dt * 26; bed.lit.value = this.lit; if (this.lit > 46) { bed.lit.value = 99; this.lit = null; } }
    // Gato: a cabeça sobe com o carinho e acompanha a respiração.
    this.love = Math.max(0, this.love - dt * .30); const up = this.love > .02 ? 1 : 0; this.lift += (up - this.lift) * ease(4); this.uLove.value = clamp(this.love * 1.6, 0, 1); const H = this.head;
    H.position.copy(this.headAt); H.position.y += .055 * this.lift + .0045 * Math.sin(t * 1.55 - .3); H.position.z += .012 * this.lift; H.rotation.set(.20 - .42 * this.lift, -.30 + .25 * this.lift, .34 * (1 - this.lift) + Math.sin(t * 3.2) * .13 * this.lift);
    // Baleia.
    if (this.swim < 0) { this.uFoam.value = 0; this.uBlow.value += dt; if ((this.next -= dt) < 0) { this.next = rnd(55, 100); this.call(); } return; }
    const k = this.swim += dt / SWIM; if (k >= 1) { this.swim = -1; this.whale.visible = false; return; }
    const W = this.whale, s = lerp(-9, 9, k), y = -2.9 + 3.6 * Math.sin(Math.PI * k) ** .8; W.visible = true; W.position.copy(this.at).addScaledVector(this.go, s); W.position.y = y; W.rotation.set(-.34 * Math.cos(Math.PI * k), this.dir, .05 * Math.sin(t), 'YXZ'); this.uBend.value = lerp(-.35, 1.5, smoothstep(k, .45, .92)) + .22 * Math.sin(t * 2.1);
    const F = this.foam; F.position.copy(W.position); F.position.y = .05; F.rotation.y = this.dir; this.uFoam.value = smoothstep(y, -1.5, -.3); this.uBlow.value += dt;
    if (!this.blown && k > .36) { this.blown = true; this.uBlow.value = 0; bed.sys.sound.play('blow'); }
    if (this.uBlow.value < 2.7) this.jet.position.set(0, .85, 2.7).applyEuler(W.rotation).add(W.position);
  }
}
