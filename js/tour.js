/**
 * tour.js: abertura do sistema e tutorial de gestos.
 *   intro()  animação curta a cada entrada
 *   run()    lições com uma mão animada; as principais pedem que a pessoa repita o gesto
 *   A lição de pinça mede o quanto os dedos desta pessoa fecham e ajusta o detector.
 */
import { h, icon } from './window-manager.js';
import { tunePinch } from './hand-tracking.js';

export const TOUR_VERSION = 1;
const TAU = Math.PI * 2;
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), mix = (a, b, k) => a + (b - a) * k;
const ease = k => k * k * (3 - 2 * k), seg = (t, a, b) => ease(clamp((t - a) / (b - a)));
const pulse = (t, a, d) => (t < a || t > a + d ? 0 : 1 - (t - a) / d);
const wait = ms => new Promise(r => setTimeout(r, ms));

/* ------------------------------------------------------------------ mão animada */

// Punho na origem, dedos para cima, dorso para quem olha, polegar à esquerda (mão direita). Unidade: palma.
const FINGERS = [[-.27, .93, [.46, .28, .22]], [0, 1, [.52, .33, .24]], [.23, .94, [.48, .31, .23]], [.43, .8, [.37, .23, .2]]];
const THUMB = [-.2, .2, -.05], TLEN = [.42, .34, .28];
const POSES = {
  open: { f: [[.06, .1, .06], [.03, .08, .05], [.05, .1, .06], [.08, .14, .08]], s: 1, p: 0, u: 0 },
  aim: { f: [[.3, .4, .25], [.42, .6, .3], [.5, .7, .35], [.52, .7, .35]], s: .5, p: .12, u: 0 },
  pinch: { f: [[.8, 1.2, .6], [.5, .75, .35], [.42, .6, .3], [.35, .5, .25]], s: .55, p: 1, u: 0 },
  gun: { f: [[0, .03, .02], [1.35, 1.75, .9], [1.4, 1.75, .9], [1.42, 1.7, .9]], s: .1, p: 0, u: 1 },
  fire: { f: [[0, .03, .02], [1.35, 1.75, .9], [1.4, 1.75, .9], [1.42, 1.7, .9]], s: .1, p: 0, u: 2 },
  point: { f: [[.04, .06, .04], [1.2, 1.6, .8], [1.3, 1.65, .8], [1.35, 1.6, .8]], s: .2, p: 0, u: 3 },
};
const THUMBS = [[[-.72, .66, -.2], [-.55, .82, -.1], [-.42, .9, -.05]], [[-.86, .5, .06], [-.97, .22, 0], [-1, .06, 0]], [[-.5, .86, -.05], [-.42, .9, -.08], [-.3, .95, -.1]], [[-.3, .8, -.5], [.35, .75, -.55], [.6, .6, -.5]]];
const blend = (A, B, k) => ({ f: A.f.map((x, i) => x.map((v, j) => mix(v, B.f[i][j], k))), s: mix(A.s, B.s, k), p: mix(A.p, B.p, k), t: [0, 1, 2].map(i => [0, 1, 2].map(j => mix(thumbOf(A)[i][j], thumbOf(B)[i][j], k))) });
const thumbOf = P => P.t || THUMBS[P.u];
const mid = (a, b, k) => blend(POSES[a], POSES[b], k);

/** Pose → pontos 3D já girados: { palm, fingers[4], thumb }. */
function solve(P, [rx, ry, rz], mirror) {
  const fingers = FINGERS.map(([x, y, len], i) => {
    const out = [[x, y, 0]], spread = (i - 1.2) * .11 * P.s; let a = 0;
    len.forEach((l, j) => { a += P.f[i][j]; const q = out.at(-1), c = Math.cos(a); out.push([q[0] + Math.sin(spread) * c * l, q[1] + Math.cos(spread) * c * l, q[2] - Math.sin(a) * l]); });
    return out;
  });
  const thumb = [THUMB.slice()]; thumbOf(P).forEach((d, i) => { const q = thumb[i], n = Math.hypot(...d); thumb.push(q.map((v, k) => v + d[k] / n * TLEN[i])); });
  if (P.p > 0) {                                                  // leva a ponta do polegar até a do indicador
    const goal = thumb[3].map((v, k) => mix(v, fingers[0][3][k] + [-.06, -.05, .02][k], P.p));
    const pull = (a, b, l) => { const n = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) || 1; return a.map((v, k) => b[k] + (v - b[k]) / n * l); };
    for (let it = 0; it < 6; it++) { thumb[3] = goal.slice(); thumb[2] = pull(thumb[2], thumb[3], TLEN[2]); thumb[1] = pull(thumb[1], thumb[2], TLEN[1]); thumb[1] = pull(thumb[1], THUMB, TLEN[0]); thumb[2] = pull(thumb[2], thumb[1], TLEN[1]); thumb[3] = pull(thumb[3], thumb[2], TLEN[2]); }
  }
  const cx = Math.cos(rx), sx = Math.sin(rx), cy = Math.cos(ry), sy = Math.sin(ry), cz = Math.cos(rz), sz = Math.sin(rz), m = mirror ? -1 : 1;
  const R = ([x, y, z]) => { let a = x * cy + z * sy, c = -x * sy + z * cy, b = y * cx - c * sx; c = y * sx + c * cx; return [(a * cz - b * sz) * m, a * sz + b * cz, c]; };
  return { wrist: R([.06, 0, 0]), arm: R([.08, -1.15, 0]), palm: [[-.2, .12, 0], [-.27, .9, 0], [0, .97, 0], [.23, .92, 0], [.42, .78, 0], [.26, .1, 0]].map(R), fingers: fingers.map(f => f.map(R)), thumb: thumb.map(R) };
}

class Painter {
  constructor(canvas) { this.c = canvas; this.g = canvas.getContext('2d'); }
  /** Palco virtual de 400 × 300, centralizado. */
  begin(W, H, t) {
    const d = Math.min(devicePixelRatio || 1, 2), { c, g } = this;
    if (c.width !== Math.round(W * d) || c.height !== Math.round(H * d)) { c.width = Math.round(W * d); c.height = Math.round(H * d); }
    const k = Math.min(W / 400, H / 300) * d; g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, c.width, c.height); g.setTransform(k, 0, 0, k, (c.width - 400 * k) / 2, (c.height - 300 * k) / 2); g.globalAlpha = 1; g.lineCap = g.lineJoin = 'round'; this.t = t;
  }
  box(x, y, w, hh, r, fill, stroke, lw = 1.2) { const { g } = this; g.beginPath(); g.roundRect(x, y, w, hh, r); if (fill) { g.fillStyle = fill; g.fill(); } if (stroke) { g.strokeStyle = stroke; g.lineWidth = lw; g.stroke(); } }
  grad(x0, y0, x1, y1, ...stops) { const q = this.g.createLinearGradient(x0, y0, x1, y1); stops.forEach((s, i) => q.addColorStop(i / (stops.length - 1), s)); return q; }
  text(s, x, y, size = 11, color = 'rgba(230,238,252,.75)', weight = 600) { const { g } = this; g.font = `${weight} ${size}px -apple-system, "SF Pro Text", "Segoe UI", sans-serif`; g.textAlign = 'center'; g.fillStyle = color; g.fillText(s, x, y); }
  panel(x, y, w, hh, r = 14) { this.g.save(); this.g.shadowColor = 'rgba(0,0,0,.5)'; this.g.shadowBlur = 22; this.g.shadowOffsetY = 8; this.box(x, y, w, hh, r, this.grad(x, y, x, y + hh, 'rgba(58,68,90,.95)', 'rgba(24,30,42,.95)')); this.g.restore(); this.box(x, y, w, hh, r, null, 'rgba(255,255,255,.2)'); }
  app(x, y, s, a, b, hot = 0, press = 0) { const z = s * (1 + hot * .14 - press * .16), { g } = this; if (hot) { g.save(); g.globalAlpha = hot; g.shadowColor = a; g.shadowBlur = 20; this.box(x - z / 2 - 3, y - z / 2 - 3, z + 6, z + 6, z * .34, null, 'rgba(255,255,255,.85)', 2); g.restore(); } this.box(x - z / 2, y - z / 2, z, z, z * .31, this.grad(x, y - z / 2, x, y + z / 2, a, b), 'rgba(255,255,255,.28)', 1); }
  play(x, y, s) { const { g } = this; g.beginPath(); g.moveTo(x - s * .5, y - s * .62); g.lineTo(x + s * .68, y); g.lineTo(x - s * .5, y + s * .62); g.closePath(); g.fillStyle = g.strokeStyle = '#fff'; g.lineWidth = s * .28; g.fill(); g.stroke(); }
  /** A mesma mira usada no sistema. */
  ring(x, y, press = 0, hold = 0) {
    const { g } = this, r = mix(10, 5.5, press); g.beginPath(); g.arc(x, y, r, 0, TAU); g.fillStyle = `rgba(40,130,255,${.12 + press * .8})`; g.fill(); g.strokeStyle = press > .5 ? '#58a8ff' : '#fff'; g.lineWidth = 2; g.stroke();
    if (hold > 0) { g.beginPath(); g.arc(x, y, 17, -Math.PI / 2, -Math.PI / 2 + TAU * hold); g.strokeStyle = '#8fd0ff'; g.lineWidth = 3; g.stroke(); }
  }
  wave(x, y, k, r = 34, color = '150,215,255') { if (k <= 0) return; const { g } = this; g.beginPath(); g.arc(x, y, mix(r, 6, k), 0, TAU); g.strokeStyle = `rgba(${color},${k * .9})`; g.lineWidth = 2.6; g.stroke(); }
  glow(x, y, r, a, color = '120,200,255') { if (a <= 0) return; const { g } = this, q = g.createRadialGradient(x, y, 0, x, y, r); q.addColorStop(0, `rgba(255,255,255,${a})`); q.addColorStop(.3, `rgba(${color},${a * .7})`); q.addColorStop(1, `rgba(${color},0)`); g.fillStyle = q; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill(); }
  ray(x0, y0, x1, y1, a = .5) { const { g } = this; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.strokeStyle = this.grad(x0, y0, x1, y1, 'rgba(255,255,255,0)', `rgba(190,226,255,${a})`, 'rgba(255,255,255,.12)'); g.lineWidth = 1.8; g.stroke(); }

  /** Desenha a mão e devolve pontos úteis na tela. */
  hand(P, x, y, S, rot = [0, 0, 0], { mirror = false, lit = 0, alpha = 1 } = {}) {
    const { g } = this, q = solve(P, rot, mirror), at = ([a, b, c]) => { const k = S * (1 + c * .13); return [x + a * k, y - b * k]; };
    const chain = (pts, wide) => pts.slice(1).map((p, i) => ({ a: at(pts[i]), b: at(p), w: mix(wide[0], wide[1], (i + .5) / (pts.length - 1)) * S }));
    const parts = [...q.fingers.map(f => ({ bones: chain(f, [.215, .16]), z: (f[1][2] + f[3][2]) / 2 })), { bones: chain(q.thumb, [.25, .185]), z: (q.thumb[1][2] + q.thumb[3][2]) / 2 }].sort((a, b) => a.z - b.z);
    const palm = q.palm.map(at), w0 = at(q.wrist), a0 = at(q.arm), pz = q.palm.reduce((s, p) => s + p[2], 0) / 6;
    const tip = at(q.fingers[1][3]), fade = (c, a) => { const l = g.createLinearGradient(a0[0], a0[1], w0[0] + (w0[0] - a0[0]) * .5, w0[1] + (w0[1] - a0[1]) * .5); l.addColorStop(0, `rgba(${c},0)`); l.addColorStop(.62, `rgba(${c},${a * .75})`); l.addColorStop(1, `rgba(${c},${a})`); return l; };
    const line = fade(lit > .5 ? '110,190,255' : '205,238,255', .96), body = fade(lit > .5 ? '40,92,170' : '38,58,96', .97);
    const drawPalm = (extra, style) => { g.strokeStyle = g.fillStyle = style; g.lineWidth = .2 * S + extra; g.beginPath(); palm.forEach((p, i) => (i ? g.lineTo(...p) : g.moveTo(...p))); g.closePath(); g.fill(); g.stroke(); g.lineWidth = .5 * S + extra; g.beginPath(); g.moveTo(...a0); g.lineTo(...w0); g.stroke(); };
    const drawBones = (l, extra, style) => { g.strokeStyle = style; for (const o of l) { g.lineWidth = o.w + extra; g.beginPath(); g.moveTo(...o.a); g.lineTo(...o.b); g.stroke(); } };
    g.save(); g.globalAlpha = alpha; g.shadowColor = 'rgba(70,160,255,.75)'; g.shadowBlur = 16;
    drawPalm(3.4, line); g.shadowBlur = 0; for (const p of parts) drawBones(p.bones, 3.4, line);
    const back = parts.filter(p => p.z < pz - .12), front = parts.filter(p => p.z >= pz - .12);
    for (const p of back) { drawBones(p.bones.slice(1), 2.6, line); drawBones(p.bones, 0, body); }
    if (back.length) drawPalm(1.6, fade('205,238,255', .35)); drawPalm(0, body);
    for (const p of front) { drawBones(p.bones.slice(1), 2.4, line); drawBones(p.bones, 0, body); }
    g.lineWidth = 1; g.strokeStyle = 'rgba(190,228,255,.28)'; for (const f of q.fingers) { const [a, b] = [at(f[0]), at(f[1])]; g.beginPath(); g.arc(a[0], a[1], .07 * S, 0, TAU); g.stroke(); void b; }
    const I = at(q.fingers[0][3]), T = at(q.thumb[3]); this.glow(...I, 10 + lit * 8, .5 + lit * .5); this.glow(...T, 10 + lit * 8, .5 + lit * .5);
    g.restore();
    return { index: I, thumb: T, knuckle: at(q.fingers[0][0]), palm: at([.05, .5, 0].map((v, k) => (q.palm[0][k] + q.palm[3][k]) / 2)), touch: [(I[0] + T[0]) / 2, (I[1] + T[1]) / 2], tip };
  }
}

/* ------------------------------------------------------------------ cenas */

const VIEW = [-.32, .62, -.1];                                     // ângulo em que a pessoa vê a própria mão
const APPS = [['#ff6a6e', '#c3122f'], ['#b06cff', '#4c1fd0'], ['#5db8ff', '#1257e0'], ['#ffbb5c', '#e2571a'], ['#4be8b0', '#0b8a5c']];
const SCENES = {
  aim(p, t) {
    t %= 6; const xs = [120, 200, 280], hx = mix(mix(120, 280, seg(t, .4, 2.6)), 200, seg(t, 3.4, 5.2)), near = xs.reduce((a, b) => (Math.abs(b - hx) < Math.abs(a - hx) ? b : a)), k = clamp(1.35 - Math.abs(near - hx) / 26), rx = mix(hx, near, clamp(k)), hot = clamp(k * 1.4);
    xs.forEach((x, i) => p.app(x, 74, 54, ...APPS[i], x === near ? hot : 0)); p.play(120, 74, 11);
    const H = p.hand(POSES.aim, hx + 22, 268 + Math.sin(t * 2) * 2, 72, VIEW); p.ray(...H.knuckle, rx, 78, .7); p.ring(rx, 78 + (1 - hot) * 14, 0);
  },
  pinch(p, t) {
    t %= 2.9; const k = seg(t, .55, .95) - seg(t, 1.35, 1.75), hit = pulse(t, .95, .7), on = t > .95 && t < 1.4;
    p.app(200, 70, 66, ...APPS[0], 1, on ? 1 : 0); p.play(200, 70, on ? 11 : 13); p.wave(200, 70, hit, 62);
    const H = p.hand(mid('aim', 'pinch', k), 236, 276, 82, VIEW, { lit: k > .9 ? 1 : 0 }); p.ray(...H.knuckle, 200, 88, .55); p.ring(200, 86, k > .9 ? 1 : 0); p.wave(...H.touch, hit, 30); p.glow(...H.touch, 24, k > .9 ? .9 : 0);
    p.text('encoste', 82, 214, 13, `rgba(160,215,255,${.35 + .65 * (on || (t > .5 && t < 1) ? 1 : 0)})`, 700); p.text('e solte', 82, 232, 13, `rgba(160,215,255,${.35 + .65 * (t > 1.35 && t < 2.1 ? 1 : 0)})`, 700);
  },
  scroll(p, t) {
    t %= 4.4; const k = seg(t, .4, .75) - seg(t, 2.05, 2.35), m = seg(t, .9, 2) - seg(t, 3.1, 4.1), off = 96 * m + 26 * (seg(t, 2, 2.8) - seg(t, 3.1, 4.1)), { g } = p;
    p.panel(112, 14, 176, 142, 18); g.save(); g.beginPath(); g.roundRect(113, 15, 174, 140, 17); g.clip();
    for (let i = 0; i < 7; i++) { const y = 26 + i * 44 - off, [a, b] = APPS[i % 5]; p.box(124, y, 56, 34, 7, p.grad(124, y, 180, y + 34, a, b)); p.box(190, y + 5, 80 - (i % 3) * 14, 8, 4, 'rgba(255,255,255,.75)'); p.box(190, y + 19, 52, 6, 3, 'rgba(255,255,255,.3)'); }
    g.restore(); const bar = 22 + off * .5; p.box(279, bar, 4, 42, 2, 'rgba(255,255,255,.55)');
    const y = 292 - 62 * (k > .5 ? m : seg(t, .9, 2) - seg(t, 2.5, 3.6)), H = p.hand(mid('aim', 'pinch', k), 262, y, 74, VIEW, { lit: k > .9 ? 1 : 0 }), cy = 128 - 62 * (m || 0); p.ring(226, clamp(cy, 40, 140), k > .9 ? 1 : 0); p.ray(...H.knuckle, 226, clamp(cy, 40, 140), .4);
    if (k > .9) for (let i = 0; i < 3; i++) { const a = (t * 1.6 + i / 3) % 1; g.strokeStyle = `rgba(150,215,255,${(1 - a) * .9})`; g.lineWidth = 3; g.beginPath(); g.moveTo(326, 190 - a * 46); g.lineTo(335, 181 - a * 46); g.lineTo(344, 190 - a * 46); g.stroke(); }
  },
  window(p, t) {
    t %= 6; const k = seg(t, .4, .75) - seg(t, 4.5, 4.85), dx = 78 * (seg(t, .9, 2) - seg(t, 5.1, 5.9)), near = seg(t, 2.5, 3.4) - seg(t, 5.1, 5.9), s = 1 + near * .34, x = 158 + dx, y = 72 + near * 8, w = 142 * s, hh = 84 * s;
    p.panel(x - w / 2, y - hh / 2, w, hh, 13 * s); p.box(x - w / 2 + 9 * s, y - hh / 2 + 9 * s, w - 18 * s, hh - 34 * s, 7 * s, p.grad(x, y - hh / 2, x, y + hh / 2, '#4d8dff', '#7b3cff')); p.play(x, y - 9 * s, 8 * s); p.box(x - w / 2 + 9 * s, y + hh / 2 - 17 * s, w * .5, 6 * s, 3, 'rgba(255,255,255,.55)');
    const by = y + hh / 2 + 13; p.box(x - 32 * s, by - 3, 64 * s, 6, 3, k > .8 ? '#6db4ff' : 'rgba(255,255,255,.85)');
    const H = p.hand(mid('aim', 'pinch', k), x + 44, 292 + near * 6, 66 * (1 + near * .3), VIEW, { lit: k > .9 ? 1 : 0 }); p.ray(...H.knuckle, x, by, .45); p.ring(x, by, k > .9 ? 1 : 0);
    p.text(t < 2.3 ? 'arraste' : 'aproxime a mão para trazer', 200, 16, 12, `rgba(160,215,255,${k})`, 700);
  },
  menu(p, t) {
    t %= 4.8; const up = seg(t, .1, .8) - seg(t, 4.2, 4.8), hold = clamp((t - .9) / .9), open = seg(t, 1.8, 2.25) - seg(t, 4.1, 4.5);
    if (open > 0) { const y = 272 - open * 26, { g } = p; g.save(); g.globalAlpha = open; p.panel(78, y - 25, 244, 50, 19); APPS.forEach((a, i) => p.app(108 + i * 46, y, 33 * clamp(open * 1.5 - i * .1), ...a)); g.restore(); }
    const H = p.hand(POSES.open, 200, 214 - up * 22 + open * -8, 76, [.05, Math.PI + .12, .04], { lit: hold >= 1 && t < 2.2 ? 1 : 0 });
    if (t > .9 && t < 2.4) { const { g } = p, [x, y] = H.palm, a = t < 1.8 ? 1 : 1 - seg(t, 1.8, 2.3); g.beginPath(); g.arc(x, y - 6, 26, 0, TAU); g.strokeStyle = `rgba(255,255,255,${.22 * a})`; g.lineWidth = 5; g.stroke(); g.beginPath(); g.arc(x, y - 6, 26, -Math.PI / 2, -Math.PI / 2 + TAU * hold); g.strokeStyle = `rgba(140,208,255,${a})`; g.stroke(); p.wave(x, y - 6, pulse(t, 1.8, .7), 84); }
  },
  mode(p, t) {
    t %= 5.4; const { g } = p, tap = s => Math.max(0, 1 - Math.abs(t - s) / .16), d = Math.max(tap(1), tap(1.42)), vr = seg(t, 1.5, 2.3) - seg(t, 4.7, 5.3);
    g.save(); g.beginPath(); g.roundRect(40, 8, 320, 170, 24); g.clip(); p.box(40, 8, 320, 170, 0, p.grad(0, 8, 0, 178, '#4a5262', '#2b313d')); g.strokeStyle = 'rgba(255,255,255,.2)'; g.lineWidth = 1.5;
    for (const [a, b, c, e] of [[110, 48, 290, 48], [110, 48, 110, 130], [290, 48, 290, 130], [110, 130, 290, 130], [40, 8, 110, 48], [360, 8, 290, 48], [40, 178, 110, 130], [360, 178, 290, 130]]) { g.beginPath(); g.moveTo(a, b); g.lineTo(c, e); g.stroke(); } p.box(150, 104, 86, 26, 5, 'rgba(255,255,255,.14)'); p.box(252, 66, 22, 40, 4, 'rgba(255,255,255,.12)');
    if (vr > 0) { g.save(); g.beginPath(); g.arc(200, 150, vr * 230, 0, TAU); g.clip(); p.box(40, 8, 320, 170, 0, p.grad(0, 8, 0, 178, '#241c5a', '#d4577f', '#ffb36b')); p.glow(200, 122, 74, .95, '255,190,110'); for (const [c, y, a] of [['#5b2f74', 128, 16], ['#2c1c4c', 146, 11]]) { g.fillStyle = c; g.beginPath(); g.moveTo(40, 180); for (let x = 40; x <= 360; x += 8) g.lineTo(x, y + Math.sin(x * .03 + y) * a * .6 + Math.sin(x * .071) * a * .4); g.lineTo(360, 180); g.fill(); } g.restore(); if (vr < 1) { g.beginPath(); g.arc(200, 150, vr * 230, 0, TAU); g.strokeStyle = 'rgba(190,230,255,.9)'; g.lineWidth = 4; g.stroke(); } }
    g.restore(); p.box(40, 8, 320, 170, 24, null, 'rgba(255,255,255,.22)');
    const A = p.hand(POSES.open, 158, 284, 74, [0, Math.PI - .15, .1], { mirror: true }), tx = A.palm[0] + 8, ty = A.palm[1] - 2; p.wave(tx, ty, Math.max(pulse(t, 1, .5), pulse(t, 1.42, .6)), 34);
    p.hand(POSES.point, tx + 122 - d * 26, ty + 92 - d * 16, 66, [.1, .25, .95], { lit: d > .6 ? 1 : 0 });
  },
  gun(p, t) {
    t %= 5; const { g } = p, shots = [.8, 1.35, 1.9], last = shots.filter(s => t >= s).at(-1), f = last != null ? pulse(t, last, .22) : 0, down = seg(t, 2.7, 3.05) - seg(t, 3.5, 3.9), full = t > 3.3 ? 1 : 0, ammo = full ? 6 : 6 - shots.filter(s => t >= s).length * 2, kick = f * .12, alive = t < 1.9 || t > 3.9;
    const ex = 318, ey = 84 + Math.sin(t * 2) * 5; if (alive) { const a = t > 3.9 ? seg(t, 3.9, 4.4) : 1; g.save(); g.globalAlpha = a; p.glow(ex, ey, 40, .3, '255,90,90'); g.beginPath(); g.arc(ex, ey, 21, 0, TAU); g.fillStyle = p.grad(ex, ey - 21, ex, ey + 21, '#59617a', '#1d2230'); g.fill(); g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 1.5; g.stroke(); p.glow(ex - 5, ey, 13, 1, '255,60,70'); g.restore(); }
    const bk = pulse(t, 1.9, .9); if (bk) for (let i = 0; i < 12; i++) { const a = i / 12 * TAU + .3, r = (1 - bk) * 70 + 8; p.box(ex + Math.cos(a) * r - 3, ey + Math.sin(a) * r - 3 + (1 - bk) ** 2 * 40, 6, 6, 2, `rgba(255,${150 + i * 7},90,${bk})`); }
    const H = p.hand(mid('gun', 'fire', f > .3 ? 1 : 0), 74, 196 + down * 12, 84, [0, .16, -1.36 + kick - down * 1.05], { lit: f > .3 ? 1 : 0 });
    if (f) { p.ray(...H.index, ex, ey, 1); g.beginPath(); g.moveTo(...H.index); g.lineTo(ex - 14, ey); g.strokeStyle = `rgba(120,225,255,${f})`; g.lineWidth = 5 * f + 1; g.stroke(); p.glow(...H.index, 26, f); p.glow(ex - 14, ey, 24, f); }
    for (let i = 0; i < 6; i++) p.box(160 + i * 14, 262, 9, 17, 3, i < ammo ? '#6fd8ff' : 'rgba(255,255,255,.14)');
    p.text(down > .3 ? 'mão para baixo: recarrega' : 'polegar baixou: atira', 200, 250, 12, 'rgba(160,215,255,.95)', 700);
  },
  touch(p, t) {
    t %= 7.5; const { g } = p, ph = Math.floor(t / 2.5), u = t - ph * 2.5, x0 = 62, y0 = 70, w = 276, hh = 140, sw = ph === 1 ? Math.sin(seg(u, .4, 2.1) * Math.PI) * 60 : 0;
    p.box(x0 - 7, y0 - 7, w + 14, hh + 14, 27, '#0b0e15', 'rgba(255,255,255,.5)', 2); g.save(); g.beginPath(); g.roundRect(x0, y0, w, hh, 21); g.clip(); p.box(x0, y0, w, hh, 0, p.grad(0, y0, 0, y0 + hh, '#39507c', '#c4688a', '#ffb77a'));
    g.fillStyle = '#33225a'; g.beginPath(); g.moveTo(x0, y0 + hh); for (let x = 0; x <= w; x += 8) g.lineTo(x0 + x, y0 + hh * .74 + Math.sin((x - sw * 1.4) * .035) * 9); g.lineTo(x0 + w, y0 + hh); g.fill();
    const hot = ph === 0 && u > .8 && u < 1.6 ? 1 : 0; p.panel(x0 + 72 + sw, y0 + 44, 132, 44, 17); for (let i = 0; i < 3; i++) p.app(x0 + 98 + sw + i * 40, y0 + 66, 28, ...APPS[i], i === 1 ? hot : 0, i === 1 && u > .95 && u < 1.2 ? hot : 0); g.restore();
    const hb = ph === 2 ? pulse(u, .8, 1) : 0; p.box(x0 + 11, y0 + 11, 25, 25, 13, `rgba(${ph === 2 ? '70,150,255' : '16,20,28'},.8)`, 'rgba(255,255,255,.55)'); p.box(x0 + 17, y0 + 19, 13, 8, 4, null, '#fff', 1.5); p.wave(x0 + 23, y0 + 23, hb, 36);
    const [fx, fy] = ph === 0 ? [x0 + 138, y0 + 66] : ph === 1 ? [x0 + 108 + sw, y0 + 112] : [x0 + 23, y0 + 23], pr = ph === 1 ? seg(u, .2, .4) - seg(u, 2.1, 2.3) : seg(u, .5, .8) - seg(u, 1.2, 1.5); if (ph === 0) p.wave(fx, fy, pulse(u, .85, .7), 40);
    g.beginPath(); g.arc(fx, fy, mix(18, 13, pr), 0, TAU); g.fillStyle = `rgba(255,255,255,${.18 + pr * .42})`; g.fill(); g.strokeStyle = 'rgba(255,255,255,.9)'; g.lineWidth = 2; g.stroke();
    p.text(['toque nos botões', 'arraste para olhar em volta', 'botão do menu'][ph], 200, 246, 13, 'rgba(160,215,255,.95)', 700);
  },
};

const LOGO = '<svg viewBox="0 0 120 120"><defs><radialGradient id="oi" cx=".35" cy=".3" r=".9"><stop offset="0" stop-color="#fff"/><stop offset=".45" stop-color="#8fcaff"/><stop offset="1" stop-color="#3a5bff"/></radialGradient></defs><g class="o2"><ellipse cx="60" cy="60" rx="52" ry="19" transform="rotate(62 60 60)"/></g><g class="o1"><ellipse cx="60" cy="60" rx="52" ry="19" transform="rotate(-28 60 60)"/></g><circle class="core" cx="60" cy="60" r="17" fill="url(#oi)"/><circle class="moon" cx="60" cy="60" r="5"/></svg>';

const LESSONS = [
  { id: 'aim', title: 'Mire com a mão', text: 'Estenda a mão atrás do iPhone. O anel mostra para onde ela aponta e encosta sozinho no botão mais próximo.', ask: 'Mostre a mão para a câmera', done: 'Mão encontrada' },
  { id: 'pinch', title: 'Pince para clicar', text: 'Encoste o polegar no indicador e solte. Você pode pinçar rápido, sem apertar.', ask: 'Pince 3 vezes', done: 'Pinça ajustada à sua mão', need: 3 },
  { id: 'scroll', title: 'Pince e arraste para rolar', text: 'Segure a pinça e mova a mão. A lista acompanha e continua deslizando quando você solta.', ask: 'Segure a pinça e mova a mão', done: 'Isso mesmo' },
  { id: 'window', title: 'Leve as janelas com você', text: 'Pince a barra branca embaixo da janela para movê-la. Aproxime a mão para trazer, afaste para empurrar.' },
  { id: 'menu', title: 'Abra o menu', text: 'Mostre a palma aberta para a câmera por um instante. Também vale segurar a pinça no vazio.', ask: 'Mostre a palma aberta', done: 'Menu aberto' },
  { id: 'mode', title: 'Troque de ambiente', text: 'Toque duas vezes na palma de uma mão com o indicador da outra. A sua sala vira a sala virtual, e vice-versa.' },
  { id: 'gun', title: 'No jogo de tiro', text: 'Faça uma arminha com a mão. Baixe o polegar para atirar e aponte a mão para baixo para recarregar.' },
  { id: 'touch', title: 'O dedo também funciona', text: 'Tudo aceita toque na tela. Com dois dedos, a janela vem para perto ou vai para longe.' },
];
const SHEET = [['aim', 1.4, 'Mirar', 'Aponte a mão'], ['pinch', 1.1, 'Clicar', 'Pince e solte'], ['scroll', 1.5, 'Rolar', 'Pince e arraste'], ['window', 1.6, 'Mover janela', 'Pince a barra branca'], ['menu', 2.9, 'Menu', 'Palma aberta'], ['mode', 2.2, 'Trocar ambiente', 'Dois toques na palma'], ['gun', .85, 'Atirar', 'Baixe o polegar'], ['touch', 1, 'Tela', 'Toque com o dedo']];

/* ------------------------------------------------------------------ tutorial */

export class Tour {
  constructor(sys) { this.sys = sys; this.el = document.getElementById('tour'); this.stage = null; }
  get active() { return !!this.stage; }

  /** Abertura: estrelas caem para o centro, as órbitas se desenham e o nome aparece. Um toque pula. */
  async intro() {
    const { sys, el } = this; this.stage = 'intro'; document.body.classList.add('touring');
    const word = h('div', { class: 'in-word', 'aria-label': 'Orbiva' }, [...'Orbiva'].map((c, i) => h('span', { text: c, 'aria-hidden': 'true', style: { '--i': i } })));
    const box = h('div', { class: 'intro' }, h('i', { class: 'in-sky' }), h('i', { class: 'in-line' }), h('i', { class: 'in-ring a' }), h('i', { class: 'in-ring b' }), h('i', { class: 'in-ring c' }),
      h('div', { class: 'in-logo boot-orb', html: LOGO }), h('div', { class: 'in-stars', 'aria-hidden': 'true' }, Array.from({ length: 26 }, (_, i) => h('i', { style: { '--a': `${i * 137.5}deg`, '--r': `${24 + (i * 37 % 60)}vmin`, '--d': `${(i % 9) * .07}s` } }))), word, h('div', { class: 'in-sub', text: 'Seu espaço, na sua frente' }));
    el.replaceChildren(box); el.hidden = false; sys.sound.play('startup');
    await Promise.race([wait(3300), new Promise(r => { this.skip = r; box.addEventListener('pointerdown', r); })]);
    this.skip = null; box.classList.add('out'); await wait(520); if (this.stage === 'intro') this.#close();
  }

  run(from = 0) {
    this.stage = 'lesson'; document.body.classList.add('touring');
    const { el } = this; el.hidden = false; this.canvas = h('canvas', { class: 'tour-stage', 'aria-hidden': 'true' }); this.painter = new Painter(this.canvas);
    this.count = h('span', { class: 'tour-count' }); this.h2 = h('h2'); this.p = h('p'); this.tryBox = h('div', { class: 'tour-try', role: 'status' });
    this.back = h('button', { class: 'btn', text: 'Voltar', on: { click: () => this.#go(-1) } }); this.next = h('button', { class: 'btn primary', on: { click: () => this.#go(1) } });
    this.dots = h('div', { class: 'tour-dots', 'aria-hidden': 'true' }, LESSONS.map(() => h('i')));
    this.text = h('div', { class: 'tour-text' }, this.count, this.h2, this.p, this.tryBox); this.body = h('div', { class: 'tour-body' }, this.canvas, this.text);
    el.replaceChildren(h('div', { class: 'tour' }, h('div', { class: 'tour-top' }, this.dots, h('button', { class: 'btn ghost', text: 'Pular tutorial', on: { click: () => this.finish() } })), this.body, h('div', { class: 'tour-nav' }, this.back, this.next)));
    this.tick = dt => this.#update(dt); this.sys.updaters.add(this.tick); this.#show(from);
    return new Promise(r => { this.resolve = r; });
  }
  #show(i) {
    if (i < 0) return; clearTimeout(this.auto);
    if (i >= LESSONS.length) return this.#summary();
    if (this.sheet) { this.sheet.remove(); this.sheet = null; this.body.hidden = false; }
    const L = this.L = LESSONS[i]; this.i = i; this.t = 0; this.ok = false; this.n = 0; this.mins = []; this.high = 0; this.low = 9; this.from = null;
    this.count.textContent = `${i + 1} de ${LESSONS.length}`; this.h2.textContent = L.title; this.p.textContent = L.text; this.back.disabled = !i; this.next.textContent = i === LESSONS.length - 1 ? 'Ver resumo' : 'Próximo';
    [...this.dots.children].forEach((d, k) => { d.className = k < i ? 'was' : k === i ? 'on' : ''; });
    this.text.classList.remove('in'); void this.text.offsetWidth; this.text.classList.add('in'); this.canvas.classList.remove('in'); void this.canvas.offsetWidth; this.canvas.classList.add('in');
    this._try = ''; this.#paintTry(); if (i) this.sys.sound.play('pop');
  }
  #paintTry() {
    const { L, sys } = this; let cls = '', html = '', text = '';
    if (!L.ask) { this.tryBox.hidden = true; return; }
    const st = sys.handState || {}, seen = sys.hands.hands.some(x => x.visible);
    if (this.ok) { cls = 'ok'; html = icon('check'); text = L.done; }
    else if (!sys.state.camera || st.failed) { html = icon('phone'); text = 'Sem câmera agora: você pode usar o dedo'; }
    else if (!st.ready) { cls = 'load'; html = icon('hand'); text = st.k < 1 ? `Preparando as mãos ${Math.round((st.k || 0) * 100)}%` : 'Preparando as mãos'; }
    else { cls = seen ? 'go' : ''; html = icon('hand'); text = !seen ? 'Mostre a mão para a câmera' : L.need ? `Sua vez: ${this.n} de ${L.need}` : `Sua vez: ${L.ask[0].toLowerCase()}${L.ask.slice(1)}`; }
    const key = cls + text; if (key === this._try) return; this._try = key; this.tryBox.hidden = false; this.tryBox.className = 'tour-try ' + cls; this.tryBox.innerHTML = html; this.tryBox.append(h('span', { text }));
    if (L.need && !this.ok && st.ready) this.tryBox.append(h('i', { class: 'tour-pips' }, Array.from({ length: L.need }, (_, k) => h('b', { class: k < this.n ? 'on' : '' }))));
  }
  #success() {
    if (this.ok) return; this.ok = true; this.okAt = this.t; this.sys.sound.play('power'); this.#paintTry();
    this.auto = setTimeout(() => this.stage === 'lesson' && this.#show(this.i + 1), 1500);
  }

  /** Conta pinças pela curva da distância entre os dedos, mesmo que o detector ainda não as aceite. */
  #measure(hand) {
    const r = hand.ratio; this.high = Math.max(this.high * .995, r);
    if (r < this.low) this.low = r;
    if (this.low < .44 && this.high - this.low > .22 && r > this.low + .13) {
      this.mins.push(this.low); this.n++; this.low = 9; this.high = r; this.sys.sound.play('click');
      if (this.n >= this.L.need) { const closed = [...this.mins].sort((a, b) => a - b)[this.mins.length >> 1]; tunePinch(closed); try { localStorage.setItem('hz.pinch', closed.toFixed(3)); } catch { /* bloqueado */ } this.#success(); }
    }
    if (r > this.low + .13) this.low = r;
  }
  #update(dt) {
    if (this.stage !== 'lesson') return; this.t += dt;
    const r = this.canvas.getBoundingClientRect(), W = this.canvas.clientWidth, H = this.canvas.clientHeight; if (!r.width) return;
    this.painter.begin(W, H, this.t); SCENES[this.L.id](this.painter, this.t);
    if (this.ok) { const k = pulse(this.t, this.okAt, .9); this.painter.wave(200, 150, k, 190, '80,240,170'); }
    if (this.ok) return; const hand = this.sys.hands.hands.find(x => x.visible);
    if (this.L.id === 'aim') { this.seen = hand ? (this.seen || 0) + dt : 0; if (this.seen > 1.1 && this.t > 2) this.#success(); }
    else if (this.L.id === 'pinch' && hand) this.#measure(hand);
    else if (this.L.id === 'scroll') { const p = this.sys.hands.hands.find(x => x.pinching); if (!p) this.from = null; else { this.from ??= { x: p.cursor.x, y: p.cursor.y }; if (Math.hypot(p.cursor.x - this.from.x, p.cursor.y - this.from.y) > Math.max(this.sys.view.W, this.sys.view.H) * .09) this.#success(); } }
    this.#paintTry();
  }
  /** Evento de gesto vindo da interação. Devolve true quando o tutorial o consome. */
  handEvent(ev) {
    if (!this.stage) return false;
    if (this.stage === 'intro') { if (ev === 'pinchstart') this.skip?.(); return ev !== 'appear' && ev !== 'vanish'; }
    if (ev === 'palm') { if (this.L.id === 'menu') this.#success(); return true; }
    if (ev === 'doubletap') { if (this.L.id === 'mode') { this.sys.toggleMode(); this.sys.sound.play('power'); } return true; }
    return false;
  }

  #summary() {
    this.i = LESSONS.length; this.stage = 'summary'; this.body.hidden = true; this.sheet?.remove(); [...this.dots.children].forEach(d => { d.className = 'was'; });
    const cells = SHEET.map(([id, t, a, b], i) => { const c = h('canvas'); queueMicrotask(() => { const q = new Painter(c); q.begin(c.clientWidth || 130, c.clientHeight || 98, t); SCENES[id](q, t); }); return h('div', { class: 'tour-cell', style: { '--i': i } }, c, h('b', { text: a }), h('small', { text: b })); });
    this.sheet = h('div', { class: 'tour-sheet' }, h('h2', { text: 'Todos os gestos' }), h('div', { class: 'tour-grid' }, cells)); this.body.after(this.sheet);
    this.back.disabled = false; this.next.textContent = 'Começar'; this.sys.sound.play('power');
  }
  #go(d) {
    if (this.stage === 'summary') { if (d > 0) return this.finish(); this.stage = 'lesson'; return this.#show(LESSONS.length - 1); }
    if (this.stage === 'lesson') this.#show(this.i + d);
  }
  finish() { clearTimeout(this.auto); this.sys.updaters.delete(this.tick); this.sys.set('tour', TOUR_VERSION); this.sheet = null; this.el.firstChild?.classList.add('out'); this.stage = 'leaving'; setTimeout(() => { this.#close(); this.resolve?.(); this.resolve = null; }, 320); }
  #close() { this.stage = null; this.el.hidden = true; this.el.replaceChildren(); document.body.classList.remove('touring'); }
}
