/**
 * room-map.js: monta a sala em 3D a partir de imagens de profundidade.
 *
 *   align()      a IA devolve profundidade sem escala; o chão, os pontos do rastreador e o que já foi
 *                escaneado dizem quantos metros ela vale
 *   field()      a rede entorta a cena aos poucos: pontos medidos dizem quanto corrigir em cada região da foto
 *   integrate()  funde cada imagem num volume (TSDF): erros soltos somem na média, ar livre é escavado
 *   polish()     segunda passada: com a sala conhecida, reencaixa todas as fotos nela e funde tudo de novo
 *   mesh()       extrai a superfície, com normal, tipo e hora em que apareceu
 *   planes()     reconhece chão, paredes e teto; o resto é móvel
 *   solids()     caixas para a física
 *
 * Metros, Y para cima, chão em y = 0. Sem DOM: roda em worker e no Node.
 */

export const CLASS = { floor: 0, wall: 1, ceiling: 2, object: 3 };
const D2R = Math.PI / 180, SLIP_MIN = .1;

import { settle, apply } from './room-graph.js';

const GW = 16, GH = 9;                                 // malha de correção sobre a foto
/** voxel: tamanho do cubinho. far: até onde uma foto vale. keep: fotos guardadas para a segunda passada. */
export const QUALITY = {
  normal: { voxel: .05, size: 12, far: 5, keep: 70, passes: 1, full: 1.6, wall: .11, floor: .09, trunc: m => Math.max(.14, .04 * m + .075) },
  fine: { voxel: .03, size: 9.6, far: 4.2, keep: 120, passes: 1, full: 2.8, wall: .07, floor: .05, trunc: m => Math.max(.085, .026 * m + .04) },
};

export class RoomMap {
  constructor({ quality = 'normal', height = 3.1, center = [0, 0] } = {}) {
    const Q = this.Q = QUALITY[quality], { size, voxel } = Q; this.fine = quality === 'fine';
    this.s = voxel; this.nx = this.nz = Math.round(size / voxel); this.ny = Math.round(height / voxel);
    this.ox = center[0] - size / 2; this.oz = center[1] - size / 2; this.oy = -.24;
    const n = this.nx * this.ny * this.nz;
    this.d = new Float32Array(n).fill(1); this.w = new Float32Array(n); this.born = new Uint16Array(n);
    this.bx = (this.nx >> 3) + 2; this.by = (this.ny >> 3) + 2; this.bz = (this.nz >> 3) + 2; this.band = new Uint8Array(this.bx * this.by * this.bz);      // blocos 8×8×8 por onde passa alguma superfície
    this.box = null;                                   // faixa de voxels já observada
    this.frames = 0; this.tick = 1; this.eyes = []; this.walls = []; this.ceilingY = 0; this.shots = [];
  }
  idx(x, y, z) { return (y * this.nz + z) * this.nx + x; }

  /* ---- 1. escala ---- */
  /**
   * Encontra a, b tais que 1/z = a·D + b. D: saída da rede (W×H, maior = mais perto).
   * cam: { R, p, f, cx, cy } nas coordenadas de D. anchors: [u, v, 1/z, erro]…
   */
  align(D, W, H, cam, anchors, rnd = Math.random) {
    const { R, p, f, cx, cy } = cam, S = [];                    // [D, 1/z, peso, tipo, tolerância]
    for (let i = 0; i < anchors.length; i += 4) {
      const u = anchors[i], v = anchors[i + 1]; if (u < 2 || v < 2 || u > W - 3 || v > H - 3) continue;
      S.push([D[Math.round(v) * W + Math.round(u)], anchors[i + 2], 1 / (1 + anchors[i + 3] * 12), 0]);
    }
    const nA = S.length, wA = nA ? Math.min(1, nA / 40) / S.reduce((s, x) => s + x[2], 0) : 0;
    const floor = [], st = Math.max(6, Math.round(W / 40));
    for (let v = st >> 1; v < H; v += st) for (let u = st >> 1; u < W; u += st) {
      const x = (u - cx) / f, y = -(v - cy) / f, ry = R[3] * x + R[4] * y - R[5];
      if (ry < -.1) { const iz = -ry / p[1]; if (iz > .14) floor.push([D[v * W + u], iz, 1, 1]); }
    }
    const model = [];
    if (this.frames > 1) for (let v = st; v < H; v += st * 1.5 | 0) for (let u = st; u < W; u += st * 1.5 | 0) {
      const x = (u - cx) / f, y = -(v - cy) / f, z = this.raycast(p, [R[0] * x + R[1] * y - R[2], R[3] * x + R[4] * y - R[5], R[6] * x + R[7] * y - R[8]], 5.5, true);
      if (z > .3) model.push([D[v * W + u], 1 / z, 1, 2]);
    }
    const total = Math.ceil(W / st) * Math.ceil(H / st), all = [...S, ...floor, ...model]; if (all.length < 24) return null;
    const kF = 1.1 / total, kM = model.length ? .9 / Math.max(model.length, total * .2) : 0;
    for (const s of all) { s[4] = s[1] * (s[3] === 1 ? .055 : .08) + .006; s[5] = s[3] === 0 ? s[2] * wA : s[3] === 1 ? kF : kM; }
    const score = (a, b) => {
      let g = 0;
      for (const s of all) { const e = Math.abs(a * s[0] + b - s[1]) / s[4]; if (e < 1) g += s[5] * (1 - e * e); }
      for (const s of floor) if (a * s[0] + b < s[1] * .86 - .01) g -= kF * .9;       // nada existe abaixo do chão
      return g;
    };
    let best = 0, A = 0, B = 0;
    const pools = [S, floor, model].filter(x => x.length > 7);
    for (let it = 0; it < 260; it++) {
      const P = pools[it % pools.length], Q = rnd() < .5 ? P : pools[rnd() * pools.length | 0], s = P[rnd() * P.length | 0], t = Q[rnd() * Q.length | 0], dd = s[0] - t[0];
      if (Math.abs(dd) < .02) continue;
      const a = (s[1] - t[1]) / dd, b = s[1] - a * s[0]; if (!(a > .01) || a > 12) continue;
      const g = score(a, b); if (g > best) { best = g; A = a; B = b; }
    }
    if (!A) return null;
    for (let it = 0; it < 4; it++) {
      let w = 0, x = 0, y = 0, xx = 0, xy = 0;
      for (const s of all) { const e = Math.abs(A * s[0] + B - s[1]) / s[4]; if (e > 1.6) continue; const k = s[5] / (s[1] * s[1]) * (1 - e / 1.7); w += k; x += k * s[0]; y += k * s[1]; xx += k * s[0] * s[0]; xy += k * s[0] * s[1]; }
      const det = w * xx - x * x; if (Math.abs(det) < 1e-12) break;
      const a = (w * xy - x * y) / det, b = (y - a * x) / w; if (!(a > .01)) break;
      if (score(a, b) < best * .97) break; A = a; B = b;
    }
    const hit = (l, k = 1) => l.reduce((n, s) => n + (Math.abs(A * s[0] + B - s[1]) < s[4] * k), 0);
    const q = { a: A, b: B, score: best, anchors: hit(S) / Math.max(1, nA), nA, floor: hit(floor) / total, model: model.length ? hit(model, 1.4) / model.length : -1, nM: model.length };
    // Precisa de apoio de verdade: chão visível, pontos do rastreador ou sala já escaneada.
    q.ok = (q.floor > .09 || (nA > 14 && q.anchors > .5) || (q.nM > 20 && q.model > .5)) && !(q.nM > 30 && q.model < .28 && q.floor < .2);
    return q;
  }

  /* ---- 2. fusão ---- */
  /** Uma foto inteira: escala, correção por região, fusão, e guarda para a segunda passada. */
  /** 1/distância corrigida num ponto da última foto. strict: 0 nas bordas de objetos, onde a rede borra. */
  look(u, v, strict) {
    const { I, F, W, H } = this.last, x = Math.max(4, Math.min(W - 5, Math.round(u))), y = Math.max(4, Math.min(H - 5, Math.round(v))), c = I[y * W + x]; if (!(c > .14)) return 0;
    if (strict) { const a = I[y * W + x - 4], b = I[y * W + x + 4], d = I[(y - 4) * W + x], e = I[(y + 4) * W + x]; if (Math.max(a, b, c, d, e) > Math.min(a, b, c, d, e) * 1.12) return 0; }
    const gx = Math.max(0, Math.min(GW - 1.001, x / W * GW - .5)), gy = Math.max(0, Math.min(GH - 1.001, y / H * GH - .5)), i = gx | 0, j = gy | 0, s = gx - i, t = gy - j, q = j * GW + i;
    return c * ((F[q] * (1 - s) + F[q + 1] * s) * (1 - t) + (F[q + GW] * (1 - s) + F[q + GW + 1] * s) * t);
  }
  add(D, W, H, cam, anchors, rnd = Math.random, loose = false, tag = 0) {
    const q = this.align(D, W, H, cam, anchors, rnd); if (!q?.ok) return q;
    const I = new Float32Array(W * H); for (let i = 0; i < I.length; i++) I[i] = q.a * D[i] + q.b;
    const trust = loose ? .3 : q.nA > 14 && q.anchors > .55 ? 1 : .6, F = this.field(I, W, H, cam, anchors); this.last = { I, F, W, H };
    this.integrate(RoomMap.toDepth(I, W, H, 1, 0, undefined, F), W, H, cam, trust);
    const raw = new Uint16Array(I.length); for (let i = 0; i < raw.length; i++) raw[i] = Math.max(0, Math.min(65535, I[i] * 12000));
    this.shots.push({ tag, raw, W, H, cam: { ...cam, R: Array.from(cam.R), p: Array.from(cam.p) }, anchors: Float32Array.from(anchors), trust, F }); if (this.shots.length > this.Q.keep) this.#thinShots();
    return q;
  }
  /** Passou do limite: sai a foto mais parecida com outra. */
  #thinShots() {
    let best = 1e9, k = 0; const S = this.shots;
    for (let i = 0; i < S.length - 1; i++) for (let j = i + 1; j < S.length; j++) { const A = S[i].cam, B = S[j].cam, c = A.R[2] * B.R[2] + A.R[5] * B.R[5] + A.R[8] * B.R[8], d = Math.hypot(A.p[0] - B.p[0], A.p[1] - B.p[1], A.p[2] - B.p[2]) + Math.acos(Math.min(1, c)) * 1.6; if (d < best) { best = d; k = i; } }
    S.splice(k, 1);
  }
  /**
   * Fator de correção por região da foto (GW×GH). I: 1/z já na escala certa. Quem diz a verdade: os pontos do
   * rastreador, o chão (altura conhecida), o que já foi fundido e, na segunda passada, os planos reconhecidos.
   */
  field(I, W, H, cam, anchors, planes = null) {
    const { R, p, f, cx, cy } = cam, S = [], put = (u, v, target, w, tol) => { const r = target / I[(v | 0) * W + (u | 0)]; if (Math.abs(r - 1) < tol) S.push([Math.min(GW - 1, u / W * GW | 0) + Math.min(GH - 1, v / H * GH | 0) * GW, r, w]); };
    for (let i = 0; i < anchors.length; i += 4) { const u = Math.round(anchors[i]), v = Math.round(anchors[i + 1]); if (u >= 2 && v >= 2 && u < W - 2 && v < H - 2) put(u, v, anchors[i + 2], 1.6 / (1 + anchors[i + 3] * 12), .16); }
    const st = Math.max(4, Math.round(W / 64)), e = Math.max(2, st >> 1), model = this.frames > 2;
    for (let v = st; v < H - st; v += st) for (let u = st; u < W - st; u += st) {
      const i = v * W + u, iz = I[i]; if (!(iz > .18)) continue; const x = (u - cx) / f, y = -(v - cy) / f, r = [R[0] * x + R[1] * y - R[2], R[3] * x + R[4] * y - R[5], R[6] * x + R[7] * y - R[8]];
      // Normal local, pela profundidade dos vizinhos.
      const zl = 1 / I[i - e], zr = 1 / I[i + e], zu = 1 / I[i - e * W], zd = 1 / I[i + e * W], z = 1 / iz; if (Math.max(Math.abs(zr + zl - 2 * z), Math.abs(zu + zd - 2 * z)) > z * .02) continue;
      const k = e / f, ax = x * (zr - zl) + k * (zr + zl), ay = y * (zr - zl), az = -(zr - zl), bx = x * (zu - zd), by = y * (zu - zd) + k * (zu + zd), bz = -(zu - zd); let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
      const Nx = R[0] * nx + R[1] * ny + R[2] * nz, Ny = R[3] * nx + R[4] * ny + R[5] * nz, Nz = R[6] * nx + R[7] * ny + R[8] * nz;
      if (r[1] < -.08 && Ny > .86) { const t = -r[1] / p[1]; if (Math.abs(t / iz - 1) < .11) { put(u, v, t, 1, .11); continue; } }
      if (planes) {
        let best = .1, hit = 0;
        if (planes.ceilingY && r[1] > .08 && Ny < -.86) { const t = r[1] / (planes.ceilingY - p[1]), q = Math.abs(t / iz - 1); if (q < best) { best = q; hit = t; } }
        for (const P of planes.walls) { if (Nx * P.nx + Nz * P.nz < .86) continue; const t = (r[0] * P.nx + r[2] * P.nz) / (P.e - p[0] * P.nx - p[2] * P.nz), q = Math.abs(t / iz - 1); if (t > 0 && q < best && P.segs.some(([a, b]) => { const s = (p[0] + r[0] / t) * P.nz - (p[2] + r[2] / t) * P.nx; return s > a - .3 && s < b + .3; })) { best = q; hit = t; } }
        if (hit) { put(u, v, hit, 1.2, .1); continue; }
      }
      if (model && (u / st + v / st) % 2 === 0) { const t = this.raycast(p, r, Math.min(this.Q.far, z * 1.25), true); if (t > .3) put(u, v, 1 / t, planes ? .9 : .5, .09); }
    }
    const F = new Float32Array(GW * GH).fill(1), num = new Float32Array(GW * GH), den = new Float32Array(GW * GH);
    for (let round = 0; round < 3; round++) {
      num.fill(0); den.fill(0); for (const [c, r, w] of S) { const o = r / F[c] - 1, k = w / (1 + (o / (round ? .022 : .06)) ** 2); num[c] += k * r; den[c] += k; }
      for (let it = 0; it < 26; it++) for (let y = 0, c = 0; y < GH; y++) for (let x = 0; x < GW; x++, c++) {
        let a = 0, n = 0; if (x) { a += F[c - 1]; n++; } if (x < GW - 1) { a += F[c + 1]; n++; } if (y) { a += F[c - GW]; n++; } if (y < GH - 1) { a += F[c + GW]; n++; }
        F[c] = (num[c] + a * 1.1 + .1) / (den[c] + n * 1.1 + .1);
      }
    }
    for (let i = 0; i < F.length; i++) F[i] = Math.max(.87, Math.min(1.14, F[i])); return F;
  }
  /** Converte a saída da rede em metros e marca com 0 as bordas de objetos, que a rede borra. F: correção por região. */
  static toDepth(D, W, H, a, b, out = new Float32Array(W * H), F = null) {
    const I = new Float32Array(W * H), r = Math.max(1, Math.round(W / 220)), rw = r * W;                // 1/z: as contas abaixo ficam sem divisões
    if (!F) for (let i = 0; i < I.length; i++) I[i] = a * D[i] + b;
    else for (let y = 0, i = 0; y < H; y++) {
      const gy = Math.max(0, Math.min(GH - 1.001, (y + .5) / H * GH - .5)), iy = gy | 0, fy = gy - iy, o = iy * GW;
      for (let x = 0; x < W; x++, i++) { const gx = Math.max(0, Math.min(GW - 1.001, (x + .5) / W * GW - .5)), c = o + (gx | 0), fx = gx - (gx | 0); I[i] = (a * D[i] + b) * ((F[c] * (1 - fx) + F[c + 1] * fx) * (1 - fy) + (F[c + GW] * (1 - fx) + F[c + GW + 1] * fx) * fy); }
    }
    out.fill(0);
    for (let y = r; y < H - r; y++) for (let x = r, i = y * W + r; x < W - r; x++, i++) {
      const c = I[i]; if (!(c > .12)) continue; const l = I[i - r], q = I[i + r], u = I[i - rw], d = I[i + rw], lim = c * .05;
      // Compara a segunda diferença: superfícies inclinadas passam, degraus não.
      if (Math.abs(l + q - 2 * c) > lim || Math.abs(u + d - 2 * c) > lim || Math.min(l, q, u, d) < c * .82) continue; out[i] = 1 / c;
    }
    return out;
  }
  /** Profundidade de poucos pontos espalhados, já corrigida: basta para o reencaixe. [u, v, z]… */
  static sparse(I, W, H, F, st) {
    const out = [], e = Math.max(1, Math.round(W / 220));
    for (let v = st; v < H - st; v += st) for (let u = st; u < W - st; u += st) {
      const i = v * W + u, c = I[i]; if (!(c > .18) || Math.abs(I[i - e] + I[i + e] - 2 * c) > c * .04 || Math.abs(I[i - e * W] + I[i + e * W] - 2 * c) > c * .04) continue;
      const gx = Math.max(0, Math.min(GW - 1.001, (u + .5) / W * GW - .5)), gy = Math.max(0, Math.min(GH - 1.001, (v + .5) / H * GH - .5)), k = (gy | 0) * GW + (gx | 0), fx = gx % 1, fy = gy % 1;
      out.push(u, v, 1 / (c * ((F[k] * (1 - fx) + F[k + 1] * fx) * (1 - fy) + (F[k + GW] * (1 - fx) + F[k + GW + 1] * fx) * fy)));
    }
    return out;
  }
  /** Confiança de cada ponto da foto: superfície vista de raspão e canto da lente valem menos. */
  static trust(Z, W, H, f) {
    const Q = new Float32Array(W * H), e = Math.max(1, Math.round(W / 220)), bx = W * .05, by = H * .05;
    for (let y = e; y < H - e; y++) for (let x = e; x < W - e; x++) {
      const i = y * W + x, z = Z[i]; if (!z) continue; const l = Z[i - e] || z, r = Z[i + e] || z, u = Z[i - e * W] || z, d = Z[i + e * W] || z, k = f / (2 * e * z), t = ((r - l) * k) ** 2 + ((d - u) * k) ** 2;
      Q[i] = 1 / (1 + t / 2.2) * Math.min(1, .35 + Math.min(x, W - x) / bx * .65, .35 + Math.min(y, H - y) / by * .65);
    }
    return Q;
  }
  integrate(Z, W, H, { R, p, f, cx, cy }, trust = 1, far = this.Q.far) {
    const { s, nx, ny, nz, ox, oy, oz, d, w, band, bx, bz } = this, conf = RoomMap.trust(Z, W, H, f), { trunc } = this.Q;
    // Caixa que envolve o cone de visão.
    const lo = [p[0], p[1], p[2]], hi = [p[0], p[1], p[2]];
    for (const [u, v] of [[0, 0], [W, 0], [0, H], [W, H]]) { const x = (u - cx) / f, y = -(v - cy) / f, r = [R[0] * x + R[1] * y - R[2], R[3] * x + R[4] * y - R[5], R[6] * x + R[7] * y - R[8]]; for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k] + r[k] * far); hi[k] = Math.max(hi[k], p[k] + r[k] * far); } }
    const c = (v, n) => Math.max(0, Math.min(n - 1, v));
    const x0 = c(Math.floor((lo[0] - ox) / s), nx), x1 = c(Math.ceil((hi[0] - ox) / s), nx), y0 = c(Math.floor((lo[1] - oy) / s), ny), y1 = c(Math.ceil((hi[1] - oy) / s), ny), z0 = c(Math.floor((lo[2] - oz) / s), nz), z1 = c(Math.ceil((hi[2] - oz) / s), nz);
    const B = this.box ??= [x0, y0, z0, x1, y1, z1]; for (let k = 0; k < 3; k++) { B[k] = Math.min(B[k], [x0, y0, z0][k]); B[k + 3] = Math.max(B[k + 3], [x1, y1, z1][k]); }
    const ax = R[0] * s, ay = R[1] * s, az = -R[2] * s, L = cx + .5, Rr = W - .5 - cx, T = cy + .5, Bb = H - .5 - cy; let touched = 0;
    for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) {
      const Y = oy + (y + .5) * s - p[1], Zw = oz + (z + .5) * s - p[2], X = ox + (x0 + .5) * s - p[0];
      let xc = R[0] * X + R[3] * Y + R[6] * Zw, yc = R[1] * X + R[4] * Y + R[7] * Zw, zc = -(R[2] * X + R[5] * Y + R[8] * Zw);
      // Só o trecho da linha que está dentro do cone: a maior parte da caixa fica fora dele.
      let a = 0, b = x1 - x0; const clip = (g0, g1) => { if (g1 > 1e-9) a = Math.max(a, -g0 / g1); else if (g1 < -1e-9) b = Math.min(b, -g0 / g1); else if (g0 < 0) b = -1; };
      clip(zc - .25, az); clip(far - zc, -az); clip(xc * f + L * zc, ax * f + L * az); clip(Rr * zc - xc * f, Rr * az - ax * f); clip(T * zc - yc * f, T * az - ay * f); clip(yc * f + Bb * zc, ay * f + Bb * az);
      a = Math.ceil(a); b = Math.floor(b); if (a > b) continue; xc += ax * a; yc += ay * a; zc += az * a; const row = ((y >> 3) * bz + (z >> 3)) * bx;
      for (let x = x0 + a, i = this.idx(x, y, z), e = x0 + b; x <= e; x++, i++, xc += ax, yc += ay, zc += az) {
        const q = f / zc, u = (cx + xc * q + .5) | 0, v = (cy - yc * q + .5) | 0; if (u >= W || v >= H) continue;
        const j = v * W + u, m = Z[j]; if (!m || m > far + .6) continue;
        const tr = trunc(m), sd = m - zc; if (sd < -tr) continue; const near = sd <= tr;
        const val = near ? sd / tr : 1, k = trust * (near ? .15 + .85 * conf[j] : .4) / (.24 + m * m * .3), W0 = w[i];
        d[i] = (d[i] * W0 + val * k) / (W0 + k); w[i] = Math.min(12, W0 + k); touched++; if (near) band[row + (x >> 3)] = 1;
      }
    }
    this.frames++; this.tick++; if (!this.eyes.some(e => Math.hypot(e[0] - p[0], e[2] - p[2]) < .25)) this.eyes.push([p[0], p[1], p[2]]);
    return touched;
  }

  /* ---- 2b. segunda passada ---- */
  /** Reencaixa uma foto na sala já montada: pequenos ajustes de posição, giro e escala. Devolve a câmera corrigida. */
  refine(I, W, H, cam, F) {
    const { f, cx, cy } = cam, Z = RoomMap.sparse(I, W, H, F, Math.max(6, Math.round(W / 44))); let R = cam.R.slice(), p = cam.p.slice(), k = 1; const { s } = this, lim = this.fine ? .07 : .1;
    const cost = (R, p, k, A, g) => {
      let e2 = 0, n = 0;
      for (let i = 0; i < Z.length; i += 3) {
        const z = Z[i + 2] * k; if (z > this.Q.far) continue; const X = (Z[i] - cx) / f * z, Y = -(Z[i + 1] - cy) / f * z, r = [R[0] * X + R[1] * Y - R[2] * z, R[3] * X + R[4] * Y - R[5] * z, R[6] * X + R[7] * Y - R[8] * z], x = p[0] + r[0], y = p[1] + r[1], w = p[2] + r[2], q = this.sdf(x, y, w); if (Math.abs(q) > .97) continue;
        const gx = this.sdf(x + s, y, w) - this.sdf(x - s, y, w), gy = this.sdf(x, y + s, w) - this.sdf(x, y - s, w), gz = this.sdf(x, y, w + s) - this.sdf(x, y, w - s), l = Math.hypot(gx, gy, gz); if (l < .12) continue;
        const e = Math.max(-lim, Math.min(lim, q / l * 2 * s)), h = 1 / (1 + (e / .025) ** 2) / (.6 + z * .3); e2 += h * e * e; n += h; if (!A) continue;
        const N = [gx / l, gy / l, gz / l], J = [N[0], N[1], N[2], r[1] * N[2] - r[2] * N[1], r[2] * N[0] - r[0] * N[2], r[0] * N[1] - r[1] * N[0], N[0] * r[0] + N[1] * r[1] + N[2] * r[2]];
        for (let a = 0; a < 7; a++) { g[a] -= h * J[a] * e; for (let b = 0; b < 7; b++) A[a * 7 + b] += h * J[a] * J[b]; }
      }
      return n > 25 ? [e2 / n, n] : null;
    };
    const first = cost(R, p, k); if (!first) return cam; let now = first[0]; const t = [0, 0, 0];
    for (let it = 0; it < 5; it++) {
      const A = new Float64Array(49), g = new Float64Array(7), c = cost(R, p, k, A, g); if (!c) break; const n = c[1], prior = [.02, .02, .02, .008, .008, .008, .02].map(v => (.012 / v) ** 2 * n * .25); for (let a = 0; a < 7; a++) A[a * 8] += prior[a];
      const d = solve(A, g, 7); if (!d) break; const P = [p[0] + d[0], p[1] + d[1], p[2] + d[2]], Rn = turn(R, d[3], d[4], d[5]), kn = k * (1 + d[6]), c2 = cost(Rn, P, kn);
      if (!c2 || c2[0] > now * 1.001) break; for (let a = 0; a < 3; a++) t[a] += d[a]; if (Math.hypot(...t) > .09 || Math.abs(kn - 1) > .06) break; const gain = now - c2[0]; now = c2[0]; R = Rn; p = P; k = kn; if (gain < now * .01) break;
    }
    return { ...cam, R, p, k };
  }
  #clear() { this.d.fill(1); this.w.fill(0); this.band.fill(0); this.frames = 0; this.box = null; this.eyes = []; }
  /**
   * Hora de fechar a volta? Sim, quando as fotos novas voltam a mostrar o que já apareceu bem antes: é o único
   * momento em que dá para saber quanto a posição escorregou no caminho.
   */
  get looped() {
    const S = this.shots, n = S.length, j = n - 1; if (n < 12 || this.seenShot === S[j]) return false; this.seenShot = S[j]; this.since = (this.since ?? 0) + 1;
    const B = S[j].cam; let old = 0; for (let i = 0; i < j - 9; i++) { const A = S[i].cam, d = A.R[2] * B.R[2] + A.R[5] * B.R[5] + A.R[8] * B.R[8]; if (d > .86) old++; }
    this.met = old ? (this.met || 0) + 1 : Math.max(0, (this.met || 0) - 1);
    if (this.met < 3 || this.since < (this.closed ? 12 : 0)) return false; this.met = 0; this.since = 0; this.closed = true; return true;
  }
  /** Escala e posição de todas as fotos, ajustadas de uma vez; a malha é refeita se algo tinha escorregado. */
  *close(rounds = 14) {
    const { shots } = this, age = this.tick; this.fixes = null; if (shots.length < 8) return;
    const G = settle(shots, { rounds }), slip = G ? Math.max(...G.fix.map(c => Math.max(Math.hypot(c.p[0] - c.from[0], c.p[1] - c.from[1], c.p[2] - c.from[2]), Math.abs(c.t) * 1.5, Math.abs(c.yaw) * 2))) : 0; this.slip = slip; this.rms = G?.rms;
    if (!G || G.rms >= .06 || slip <= SLIP_MIN) return;
    this.fixes = G.fix.map((c, i) => ({ tag: shots[i].tag, ...c })); shots.forEach((S, i) => apply(S, G.fix[i])); let done = 0;
    this.#clear(); for (const S of shots) { this.integrate(RoomMap.toDepth(unpack(S.raw), S.W, S.H, 1, 0), S.W, S.H, S.cam, S.trust); yield ++done / shots.length; } this.tick = age + 1;
  }
  /** Passos da segunda passada, um por foto, para mostrar o progresso. yield devolve de 0 a 1. */
  *polish() {
    const { shots, Q } = this; if (shots.length < 4) return; const age = this.tick, total = (Q.passes * 2 + 1) * shots.length; let done = 0;
    for (const k of this.close()) yield k * shots.length / total; done = shots.length;       // antes de tudo, fecha a volta
    for (let pass = 0; pass < Q.passes; pass++) {
      const m = this.mesh(.2); if (!m) return; this.planes(m); const planes = { walls: this.walls, ceilingY: this.ceilingY };
      for (const S of shots) {
        const { W, H } = S, I = unpack(S.raw), c = this.refine(I, W, H, S.cam, S.F);
        S.cam = c; if (c.k && c.k !== 1) { for (let i = 0; i < I.length; i++) { I[i] /= c.k; S.raw[i] = Math.max(0, Math.min(65535, I[i] * 12000)); } } c.k = 1; S.F = this.field(I, W, H, c, S.anchors, planes); yield ++done / total;
      }
      this.#clear();
      for (const S of shots) { this.integrate(RoomMap.toDepth(unpack(S.raw), S.W, S.H, 1, 0, undefined, S.F), S.W, S.H, S.cam, S.trust); yield ++done / total; }
    }
    this.tick = age + 1;
  }

  /* ---- 3. superfície ---- */
  /** Surface nets: um vértice por célula cortada, ligado aos vizinhos. min: confiança mínima. */
  mesh(min = .22) {
    if (!this.box) return null;
    const { s, nx, nz, d, w, born } = this, [x0, y0, z0, x1, y1, z1] = this.box, ny = this.ny, sy = nx * nz, sz = nx;
    const X1 = Math.min(x1, nx - 2), Y1 = Math.min(y1, ny - 2), Z1 = Math.min(z1, nz - 2), wx = X1 - x0 + 2, wz = Z1 - z0 + 2;
    let prev = new Int32Array(wx * wz).fill(-1), cur = new Int32Array(wx * wz).fill(-1);
    // Blocos onde pode haver superfície, incluindo os vizinhos que dividem uma célula com eles.
    const { bx, by, bz, band } = this, live = new Uint8Array(band.length);
    for (let Y = 0; Y < by; Y++) for (let Z = 0; Z < bz; Z++) for (let X = 0; X < bx; X++) if (band[(Y * bz + Z) * bx + X]) for (let k = 0; k < 8; k++) { const a = X - (k & 1), b = Y - (k >> 1 & 1), e = Z - (k >> 2); if (a >= 0 && b >= 0 && e >= 0) live[(b * bz + e) * bx + a] = 1; }
    const pos = [], nor = [], age = [], idx = [], sure = []; const c = CORN.map(([a, b, e]) => a + b * sy + e * sz), g = new Float32Array(8);
    for (let y = y0; y <= Y1; y++) {
      cur.fill(-1);
      for (let z = z0; z <= Z1; z++) for (let x = x0, row = ((y >> 3) * bz + (z >> 3)) * bx; x <= X1; x++) {
        if (!live[row + (x >> 3)]) { x |= 7; continue; }
        const i = (y * nz + z) * nx + x; let mask = 0, ok = true;
        for (let k = 0; k < 8; k++) { const q = i + c[k]; if (w[q] < min) { ok = false; break; } g[k] = d[q]; if (g[k] < 0) mask |= 1 << k; }
        if (!ok || mask === 0 || mask === 255) continue;
        let px = 0, py = 0, pz = 0, n = 0;
        for (const [a, b] of EDGES) { const A = g[a], Bv = g[b]; if ((A < 0) === (Bv < 0)) continue; const t = A / (A - Bv), P = CORN[a], Q = CORN[b]; px += P[0] + (Q[0] - P[0]) * t; py += P[1] + (Q[1] - P[1]) * t; pz += P[2] + (Q[2] - P[2]) * t; n++; }
        px /= n; py /= n; pz /= n;
        let gx = g[1] + g[3] + g[5] + g[7] - g[0] - g[2] - g[4] - g[6], gy = g[2] + g[3] + g[6] + g[7] - g[0] - g[1] - g[4] - g[5], gz = g[4] + g[5] + g[6] + g[7] - g[0] - g[1] - g[2] - g[3];
        const l = Math.hypot(gx, gy, gz) || 1;
        if (!born[i]) born[i] = this.tick;
        const id = pos.length / 3, o = (z - z0 + 1) * wx + (x - x0 + 1); cur[o] = id;
        pos.push(this.ox + (x + .5 + px) * s, this.oy + (y + .5 + py) * s, this.oz + (z + .5 + pz) * s); nor.push(gx / l, gy / l, gz / l); age.push(born[i]); sure.push(Math.min(1, (w[i] + w[i + 1 + sy + sz]) / 2 / this.Q.full));
        // Faces nas três arestas que saem do canto 0.
        const s0 = g[0] < 0, quad = (a, b, e, f2, flip) => { if (a < 0 || b < 0 || e < 0 || f2 < 0) return; flip ? idx.push(a, b, e, b, f2, e) : idx.push(a, e, b, b, e, f2); };
        if (s0 !== (g[1] < 0)) quad(id, cur[o - wx], prev[o], prev[o - wx], !s0);
        if (s0 !== (g[2] < 0)) quad(id, cur[o - 1], cur[o - wx], cur[o - wx - 1], !s0);
        if (s0 !== (g[4] < 0)) quad(id, prev[o], cur[o - 1], prev[o - 1], !s0);
      }
      const t = prev; prev = cur; cur = t;
    }
    return { pos: Float32Array.from(pos), nor: Float32Array.from(nor), age: Uint16Array.from(age), sure: Float32Array.from(sure), idx: Uint32Array.from(idx) };
  }

  /* ---- 4. chão, paredes, teto ---- */
  planes(m) {
    const n = m.pos.length / 3, cls = new Uint8Array(n).fill(CLASS.object), { pos, nor } = m, a2 = this.s * this.s;
    // Teto: pico de faces viradas para baixo.
    const hy = new Float32Array(80); let floorN = 0;
    for (let i = 0; i < n; i++) { const y = pos[i * 3 + 1], ny = nor[i * 3 + 1]; if (ny > .7 && Math.abs(y) < this.Q.floor + .04 * (1 - m.sure[i])) { cls[i] = CLASS.floor; floorN++; } else if (ny < -.7 && y > 1.9) hy[Math.min(79, y / .05 | 0)]++; }
    let by = 0; for (let i = 1; i < 79; i++) if (hy[i - 1] + hy[i] + hy[i + 1] > by) { by = hy[i - 1] + hy[i] + hy[i + 1]; this.ceilingY = (i + .5) * .05; }
    if (by * a2 < .5) this.ceilingY = 0;
    if (this.ceilingY) for (let i = 0; i < n; i++) if (nor[i * 3 + 1] < -.55 && Math.abs(pos[i * 3 + 1] - this.ceilingY) < this.Q.wall + .05) cls[i] = CLASS.ceiling;
    // Rumo das paredes: quase todas são perpendiculares entre si.
    let sx = 0, sy = 0;
    for (let i = 0; i < n; i++) { if (Math.abs(nor[i * 3 + 1]) > .3 || pos[i * 3 + 1] < .25) continue; const a = Math.atan2(nor[i * 3], nor[i * 3 + 2]) * 4; sx += Math.cos(a); sy += Math.sin(a); }
    const th = this.yaw = Math.atan2(sy, sx) / 4, found = [];
    for (let k = 0; k < 4; k++) {
      const a = th + k * Math.PI / 2, nx = Math.sin(a), nz = Math.cos(a), bin = .05, off = 400, hist = new Float32Array(800), list = [];
      for (let i = 0; i < n; i++) { if (nor[i * 3] * nx + nor[i * 3 + 2] * nz < .8) continue; const e = pos[i * 3] * nx + pos[i * 3 + 2] * nz, b = Math.floor(e / bin) + off; if (b > 0 && b < 799) { hist[b]++; list.push(i); } }
      const used = new Uint8Array(800);
      for (let r = 0; r < 6; r++) {
        let bi = 0, bv = 0; for (let b = 2; b < 798; b++) { const v = hist[b - 1] + hist[b] + hist[b + 1]; if (!used[b] && v > bv) { bv = v; bi = b; } }
        if (bv * a2 < .7) break;
        for (let b = Math.max(0, bi - 5); b <= Math.min(799, bi + 5); b++) used[b] = 1;
        // Extensão: ao longo da parede e na altura. Baixa demais é móvel.
        let se = 0, cnt = 0, top = 0, low = 9; const c0 = (bi - off + .5) * bin, along = new Map(), mem = [];
        for (const i of list) { const e = pos[i * 3] * nx + pos[i * 3 + 2] * nz; if (Math.abs(e - c0) > .15) continue; se += e; cnt++; const y = pos[i * 3 + 1]; top = Math.max(top, y); low = Math.min(low, y); mem.push(i); const t = Math.floor((pos[i * 3] * nz - pos[i * 3 + 2] * nx) / .16); const q = along.get(t) || [9, 0]; q[0] = Math.min(q[0], y); q[1] = Math.max(q[1], y); along.set(t, q); }
        const tall = [...along].filter(([, q]) => q[1] > 1.55 && q[1] - q[0] > .5);
        // Sem ver o topo: vale como parede o plano mais externo, com quase nada escaneado atrás dele.
        if (tall.length * .16 < .55 || top < 1.7) {
          if (top < 1.15 || along.size * .16 < .9) continue;
          let behind = 0; for (let i = 0; i < n; i++) if (pos[i * 3] * nx + pos[i * 3 + 2] * nz < c0 - .3 && along.has(Math.floor((pos[i * 3] * nz - pos[i * 3 + 2] * nx) / .16))) behind++;
          if (behind > cnt * .06) continue;
        }
        // Só conta o trecho mais alto que uma mesa ou um sofá.
        const e = se / cnt, ts = [...along].filter(([, q]) => q[1] > 1.1).map(([t]) => t).sort((p, q) => p - q), segs = []; let from = ts[0], last = ts[0];
        for (const t of ts.slice(1)) { if (t - last > 5) { segs.push([from, last + 1]); from = t; } last = t; } segs.push([from, last + 1]);
        found.push({ nx, nz, e, cnt, top, mem, segs: segs.map(([p, q]) => [p * .16, q * .16]).filter(([p, q]) => q - p > .3) });
      }
    }
    this.walls = this.#choose(found);
    // Quadro, prateleira ou TV na parede têm espessura: só vira parede o que está mesmo no plano dela.
    for (const W of this.walls) for (const i of W.mem) if (cls[i] === CLASS.object && Math.abs(pos[i * 3] * W.nx + pos[i * 3 + 2] * W.nz - W.e) < this.Q.wall + .05 * (1 - m.sure[i])) cls[i] = CLASS.wall;
    for (const W of this.walls) delete W.mem;
    m.cls = cls; m.floorArea = floorN * a2;
    m.count = { walls: this.walls.length, ceiling: this.ceilingY > 0, floor: m.floorArea > .6 };
    return m;
  }
  /** Entre os planos verticais achados, separa as paredes de verdade de móveis altos e de cópias por erro de medida. */
  #choose(found) {
    const len = W => W.segs.reduce((n, [p, q]) => n + q - p, 0), near = (A, B) => A.segs.some(([p, q]) => B.segs.some(([r, t]) => p < t + .5 && r < q + .5));
    // Uma parede só existe se alguma foto foi tirada do lado de dentro dela.
    let list = found.filter(W => W.segs.length && (!this.eyes.length || this.eyes.some(o => o[0] * W.nx + o[2] * W.nz > W.e + .2)));
    for (let again = true; again;) {
      again = false;
      pairs: for (const A of list) for (const B of list) {                    // A está na frente de B
        const gap = A.e - B.e; if (A === B || A.nx * B.nx + A.nz * B.nz < .99 || gap < 0 || gap > 1.15 || !near(A, B)) continue;
        const over = overlap(A.segs, B.segs), la = len(A), lb = len(B); let drop = null;
        if (over < .35 * Math.min(la, lb)) {
          if (gap < .45) { A.e = (A.e * A.cnt + B.e * B.cnt) / (A.cnt + B.cnt); A.cnt += B.cnt; A.top = Math.max(A.top, B.top); A.mem.push(...B.mem); A.segs = union(A.segs, B.segs); drop = B; }        // a mesma parede, medida em duas partes
          else if (la < 1.2 && lb > la * 1.3) drop = A;
          else continue;
        } else drop = lb > la * 1.3 || B.cnt > A.cnt * 1.5 ? A : B;                                  // frente de armário, ou eco atrás da parede
        list = list.filter(W => W !== drop); again = true; break pairs;
      }
    }
    return list;
  }
  /** Encosta no plano os vértices de chão, parede e teto: some o ondulado da profundidade estimada. */
  snap(m) {
    const flat = m.flat = new Uint8Array(m.cls.length);                   // em que plano cada vértice foi encostado
    for (let i = 0; i < m.cls.length; i++) {
      const o = i * 3, c = m.cls[i];
      if (c === CLASS.floor) { flat[i] = 1; m.pos[o + 1] = 0; m.nor[o] = m.nor[o + 2] = 0; m.nor[o + 1] = 1; }
      else if (c === CLASS.ceiling) { flat[i] = 2; m.pos[o + 1] = this.ceilingY; m.nor[o] = m.nor[o + 2] = 0; m.nor[o + 1] = -1; }
      else if (c === CLASS.wall) {
        let B = null, bd = .32; for (const W of this.walls) { const e = m.pos[o] * W.nx + m.pos[o + 2] * W.nz - W.e; if (Math.abs(e) < bd && m.nor[o] * W.nx + m.nor[o + 2] * W.nz > .7) { bd = Math.abs(e); B = W; } }
        if (B) { const e = m.pos[o] * B.nx + m.pos[o + 2] * B.nz - B.e; m.pos[o] -= B.nx * e; m.pos[o + 2] -= B.nz * e; m.nor[o] = B.nx; m.nor[o + 1] = 0; m.nor[o + 2] = B.nz; flat[i] = 3 + this.walls.indexOf(B); }
      }
    }
    // Fora da malha: faces que nenhuma foto poderia ter visto e o eco logo atrás das paredes.
    const n = m.cls.length, bad = new Uint8Array(n), { pos, nor, idx } = m;
    for (let i = 0, o = 0; i < n; i++, o += 3) {
      const x = pos[o], y = pos[o + 1], z = pos[o + 2]; if (m.cls[i] !== CLASS.object) continue;
      if (this.eyes.length && !this.eyes.some(e => (e[0] - x) * nor[o] + (e[1] - y) * nor[o + 1] + (e[2] - z) * nor[o + 2] > 0) || this.#behind(x, z)) bad[i] = 1;
    }
    let k = 0; for (let t = 0; t < idx.length; t += 3) if (!bad[idx[t]] && !bad[idx[t + 1]] && !bad[idx[t + 2]]) { idx[k] = idx[t]; idx[k + 1] = idx[t + 1]; idx[k + 2] = idx[t + 2]; k += 3; }
    m.idx = idx.slice(0, k); m.bad = bad;
    return m;
  }
  /** Até um metro atrás de uma parede já reconhecida. */
  #behind(x, z) { for (const W of this.walls) { const e = x * W.nx + z * W.nz - W.e; if (e > -.06 || e < -1) continue; const t = x * W.nz - z * W.nx; for (const [p, q] of W.segs) if (t > p - .1 && t < q + .1) return true; } return false; }

  /** Menos triângulos onde tudo é plano: junta os vértices de chão, parede e teto em quadros de `cell` metros. Bordas e móveis ficam intactos. */
  thin(m, cell = .16) {
    const n = m.cls.length, { pos, idx, flat, nor } = m, edge = new Uint8Array(n), turn = new Int32Array(n), map = new Int32Array(n).fill(-1);
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t], b = idx[t + 1], c = idx[t + 2]; if (!flat[a] || flat[a] !== flat[b] || flat[a] !== flat[c]) edge[a] = edge[b] = edge[c] = 1;
      turn[a] += b - c; turn[b] += c - a; turn[c] += a - b;                                  // volta completa em torno do vértice soma zero; na beirada, não
    }
    const best = new Map(), key = new Array(n);
    for (let i = 0; i < n; i++) {
      if (edge[i] || turn[i] || !flat[i]) continue; const o = i * 3, W = flat[i] > 2 ? this.walls[flat[i] - 3] : null, u = (W ? pos[o] * W.nz - pos[o + 2] * W.nx : pos[o]) / cell, v = (W ? pos[o + 1] : pos[o + 2]) / cell, k = key[i] = (flat[i] * 1024 + Math.floor(u) + 512) * 1024 + Math.floor(v) + 512, d = (u - Math.floor(u) - .5) ** 2 + (v - Math.floor(v) - .5) ** 2, q = best.get(k);
      if (!q || d < q[1]) best.set(k, [i, d]);
    }
    const out = []; let count = 0; const list = [], put = i => { const r = key[i] !== undefined ? best.get(key[i])[0] : i; if (map[r] < 0) { map[r] = count++; list.push(r); } return map[r]; };
    for (let t = 0; t < idx.length; t += 3) {
      const a = put(idx[t]), b = put(idx[t + 1]), c = put(idx[t + 2]); if (a === b || b === c || a === c) continue; const f = flat[idx[t]];
      if (f && f === flat[idx[t + 1]] && f === flat[idx[t + 2]]) {                              // juntar pode virar um triângulo do avesso
        const [A, B, C] = [list[a] * 3, list[b] * 3, list[c] * 3], x = [pos[B] - pos[A], pos[B + 1] - pos[A + 1], pos[B + 2] - pos[A + 2]], y = [pos[C] - pos[A], pos[C + 1] - pos[A + 1], pos[C + 2] - pos[A + 2]], d = (x[1] * y[2] - x[2] * y[1]) * nor[A] + (x[2] * y[0] - x[0] * y[2]) * nor[A + 1] + (x[0] * y[1] - x[1] * y[0]) * nor[A + 2];
        if (Math.abs(d) < 1e-7) continue; if (d < 0) { out.push(a, c, b); continue; }
      }
      out.push(a, b, c);
    }
    const pick = (src, w, T) => { const o = new T(list.length * w); for (let i = 0; i < list.length; i++) for (let k = 0; k < w; k++) o[i * w + k] = src[list[i] * w + k]; return o; };
    return { ...m, pos: pick(pos, 3, Float32Array), nor: pick(nor, 3, Float32Array), age: pick(m.age, 1, Uint16Array), sure: pick(m.sure, 1, Float32Array), cls: pick(m.cls, 1, Uint8Array), idx: Uint32Array.from(out), bad: null, flat: null };
  }
  /** Onde ainda falta ver melhor: a parte firme da malha (0 a 1) e o ponto fraco mais importante. */
  weak(m) {
    const bins = new Map(); let firm = 0, all = 0;
    for (let i = 0; i < m.cls.length; i++) {
      if (m.bad?.[i] || m.cls[i] === CLASS.ceiling) continue; const o = i * 3, k = m.cls[i] === CLASS.object ? 1 : .25; all += k; if (m.sure[i] > .5) { firm += k; continue; }
      const id = [0, 1, 2].map(c => Math.floor(m.pos[o + c] / .45)).join(), q = bins.get(id) || [0, 0, 0, 0]; q[0] += k; for (let c = 0; c < 3; c++) q[c + 1] += m.pos[o + c] * k; bins.set(id, q);
    }
    let top = null; for (const q of bins.values()) if (!top || q[0] > top[0]) top = q;
    return { firm: all ? firm / all : 0, spot: top && top[0] * this.s * this.s > .035 ? [top[1] / top[0], top[2] / top[0], top[3] / top[0]] : null };
  }

  /* ---- 5. física ---- */
  /** Ponto visto como ar livre (e não só desconhecido). */
  #air(x, y, z) { const X = Math.floor((x - this.ox) / this.s), Y = Math.floor((y - this.oy) / this.s), Z = Math.floor((z - this.oz) / this.s); if (X < 0 || Y < 0 || Z < 0 || X >= this.nx || Y >= this.ny || Z >= this.nz) return false; const i = this.idx(X, Y, Z); return this.w[i] > .3 && this.d[i] > .55; }
  /** Caixas estáticas [cx, cy, cz, meia largura, meia altura, meia profundidade, rumo]. Tampo de mesa fica oco embaixo. */
  solids(m) {
    const { fine } = this, g = fine ? .05 : .08, hb = .05, cells = new Map(), out = [], ROW = 4096;
    for (let i = 0; i < m.cls.length; i++) {
      if (m.cls[i] !== CLASS.object || m.bad?.[i]) continue; const y = m.pos[i * 3 + 1]; if (y < (fine ? .05 : .1) || y > 2.1) continue;
      const k = Math.round(m.pos[i * 3] / g) * ROW + Math.round(m.pos[i * 3 + 2] / g), up = m.nor[i * 3 + 1] > .55; let q = cells.get(k); if (!q) cells.set(k, q = { top: 0, ups: [] }); if (up) q.ups.push(y); q.top = Math.max(q.top, y);
    }
    const xz = k => { const z = ((k % ROW) + ROW + ROW / 2) % ROW - ROW / 2; return [(k - z) / ROW, z]; };
    // Níveis de cada coluna, de cima para baixo: altura do topo e onde começa o vão embaixo dele.
    const layers = [new Map(), new Map(), new Map()];
    for (const [k, q] of cells) {
      const [x, z] = xz(k), ups = q.ups.sort((a, b) => b - a), tops = ups.length ? [] : [q.top]; for (const y of ups) if (!tops.length || tops.at(-1) - y > .25) tops.push(y);
      let n = 0; for (const top of tops) {
        if (n > 2) break; let low = 0, run = 0; for (let y = top - .07; y > .08; y -= .04) { if (this.#air(x * g, y, z * g)) { if ((run += .04) > .2) { low = y + run; break; } } else run = 0; }
        layers[n++].set(k, [Math.max(1, Math.round(top / hb)), Math.min(Math.round(low / hb), Math.round(top / hb) - 1)]); if (!low) break;
      }
    }
    // Manchas ligadas: as grandes são móveis; as muito pequenas são ruído e não viram obstáculo.
    const NB = [1, -1, ROW, -ROW, ROW + 1, -ROW - 1, ROW - 1, 1 - ROW], A = layers[0], seen = new Set(); this.furniture = 0;
    for (const k of [...A.keys()]) { if (seen.has(k)) continue; const st = [k]; seen.add(k); for (let i = 0; i < st.length; i++) for (const d of NB) if (A.has(st[i] + d) && !seen.has(st[i] + d)) { seen.add(st[i] + d); st.push(st[i] + d); } if (st.length > 14 && !fine) this.furniture++; else if (st.length < 5) for (const q of st) for (const L of layers) L.delete(q); }
    // Com muitos objetos, conta por degrau: o que está em cima da mesa é outro objeto.
    if (fine) { seen.clear(); for (const k of [...A.keys()]) { if (seen.has(k)) continue; const st = [k]; seen.add(k); let block = 0; for (let i = 0; i < st.length; i++) { const h = A.get(st[i])[0]; for (const d of NB.slice(0, 4)) { const q = A.get(st[i] + d); if (q && !seen.has(st[i] + d) && Math.abs(q[0] - h) <= 1) { seen.add(st[i] + d); st.push(st[i] + d); } } } const own = new Set(st); for (const q of st) if (own.has(q + 1) && own.has(q + ROW) && own.has(q + ROW + 1)) block++; if (block >= 2) this.furniture++; } }
    // Junta células vizinhas de mesma altura em retângulos.
    for (const H of layers) {
      const done = new Set();
      for (const k of [...H.keys()].sort((a, b) => a - b)) {
        if (done.has(k)) continue; const [x, z] = xz(k), [h, l] = H.get(k), same = (a, b) => { const q = a * ROW + b, c = H.get(q); return !!c && !done.has(q) && Math.abs(c[0] - h) <= 1 && Math.abs(c[1] - l) <= 3; };
        let ez = z; while (ez - z < 60 && same(x, ez + 1)) ez++;
        let ex = x; grow: while (ex - x < 60) { for (let b = z; b <= ez; b++) if (!same(ex + 1, b)) break grow; ex++; }
        for (let a = x; a <= ex; a++) for (let b = z; b <= ez; b++) done.add(a * ROW + b);
        const top = h * hb, low = l * hb; if ((ex - x + 1) * (ez - z + 1) < 2 && top < .2) continue;
        out.push([(x + ex) / 2 * g, (top + low) / 2, (z + ez) / 2 * g, (ex - x + 1) * g / 2, (top - low) / 2, (ez - z + 1) * g / 2, 0]);
      }
    }
    out.sort((a, b) => b[3] * b[4] * b[5] - a[3] * a[4] * a[5]); out.length = Math.min(out.length, fine ? 260 : 170);
    for (const W of this.walls) for (const [p, q] of W.segs) { const t = (p + q) / 2, e = W.e - .15; out.push([W.nx * e + W.nz * t, 1.5, W.nz * e - W.nx * t, (q - p) / 2 + .05, 1.7, .15, Math.atan2(W.nx, W.nz)]); }
    return out;
  }

  /* ---- consultas ---- */
  sdf(x, y, z) {
    const { s, nx, ny, nz } = this, X = (x - this.ox) / s - .5, Y = (y - this.oy) / s - .5, Z = (z - this.oz) / s - .5, ix = Math.floor(X), iy = Math.floor(Y), iz = Math.floor(Z);
    if (ix < 0 || iy < 0 || iz < 0 || ix >= nx - 1 || iy >= ny - 1 || iz >= nz - 1) return 1;
    const fx = X - ix, fy = Y - iy, fz = Z - iz, i = this.idx(ix, iy, iz), a = nx * nz, d = this.d, w = this.w;
    if (w[i] < .15 || w[i + 1 + a + nx] < .15) return 1;
    const L = (p, q, t) => p + (q - p) * t;
    return L(L(L(d[i], d[i + 1], fx), L(d[i + nx], d[i + nx + 1], fx), fz), L(L(d[i + a], d[i + a + 1], fx), L(d[i + a + nx], d[i + a + nx + 1], fx), fz), fy);
  }
  /** Primeira superfície ao longo do raio r (não normalizado). Devolve t, ou 0. */
  raycast(o, r, max, coarse = false) {
    const l = Math.hypot(r[0], r[1], r[2]), st = Math.min(coarse ? .1 : .06, this.Q.trunc(0) * .8) / l; let prev = 1;
    for (let t = .2 / l; t < max; t += st) { const v = this.sdf(o[0] + r[0] * t, o[1] + r[1] * t, o[2] + r[2] * t); if (v < 0 && prev > 0 && prev < 1) return t - st * (v / (v - prev)); prev = v; }
    return 0;
  }
  /** Versão compacta para o resto do sistema consultar e guardar. */
  pack() {
    const [x0, y0, z0, x1, y1, z1] = this.box, nx = x1 - x0 + 1, ny = y1 - y0 + 1, nz = z1 - z0 + 1, n = nx * ny * nz, R = .2, tr = this.Q.trunc(1.8), v = new Float32Array(n), d = new Int8Array(n); let o = 0;
    for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++, o++) { const i = this.idx(x, y, z); v[o] = this.w[i] < .2 ? 9 : this.d[i] > .96 ? 1 : this.d[i] * tr / R; }
    // A fusão só sabe a distância bem perto da superfície; aqui ela é estendida até 20 cm, a unidade que o resto do sistema usa.
    const step = this.s / R, relax = (i, j) => { const q = v[j]; if (q < 5 && v[i] < 5 && v[i] > q + step && q > -.2) v[i] = q + step; };
    for (let i = 0; i < n; i++) { if (i % nx) relax(i, i - 1); if (i >= nx * nz) relax(i, i - nx * nz); if (i % (nx * nz) >= nx) relax(i, i - nx); }
    for (let i = n - 1; i >= 0; i--) { if ((i + 1) % nx) relax(i, i + 1); if (i < n - nx * nz) relax(i, i + nx * nz); if (i % (nx * nz) < nx * nz - nx) relax(i, i + nx); }
    for (let i = 0; i < n; i++) d[i] = v[i] > 5 ? 127 : Math.max(-126, Math.min(126, Math.round(v[i] * 126)));
    return { nx, ny, nz, s: this.s, ox: this.ox + x0 * this.s, oy: this.oy + y0 * this.s, oz: this.oz + z0 * this.s, d };
  }
}

/** Volume compacto da sala pronta: distância até a superfície e primeiro obstáculo numa direção. */
export class Volume {
  constructor(v) { Object.assign(this, v); this.row = this.nx; this.slab = this.nx * this.nz; }
  /** Distância com sinal, em unidades do volume (-1 a 1). Fora do que foi visto vale 1 (ar livre). */
  sdf(x, y, z) {
    const { s, nx, ny, nz, row, slab, d } = this, X = (x - this.ox) / s - .5, Y = (y - this.oy) / s - .5, Z = (z - this.oz) / s - .5, ix = Math.floor(X), iy = Math.floor(Y), iz = Math.floor(Z);
    if (ix < 0 || iy < 0 || iz < 0 || ix >= nx - 1 || iy >= ny - 1 || iz >= nz - 1) return 1;
    const i = (iy * nz + iz) * row + ix, fx = X - ix, fy = Y - iy, fz = Z - iz; let v = 0;
    for (let k = 0; k < 8; k++) { const q = d[i + (k & 1) + (k & 2 ? slab : 0) + (k & 4 ? row : 0)]; if (q === 127) return 1; v += q * (k & 1 ? fx : 1 - fx) * (k & 2 ? fy : 1 - fy) * (k & 4 ? fz : 1 - fz); }
    return v / 126;
  }
  /** Distância até a primeira superfície sólida, ou Infinity. Direção unitária. */
  raycast(o, r, max = 12) {
    const st = Math.min(.055, this.s * 1.5); let prev = 1;
    for (let t = .12; t < max; t += st) { const v = this.sdf(o.x + r.x * t, o.y + r.y * t, o.z + r.z * t); if (v < 0 && prev < 1) return prev > 0 ? t - st * (v / (v - prev)) : t; prev = v; }
    return Infinity;
  }
  normal(x, y, z, out) {
    const e = Math.max(.05, this.s), a = this.sdf(x + e, y, z) - this.sdf(x - e, y, z), b = this.sdf(x, y + e, z) - this.sdf(x, y - e, z), c = this.sdf(x, y, z + e) - this.sdf(x, y, z - e), l = Math.hypot(a, b, c);
    return l < .05 ? out.set(0, 1, 0) : out.set(a / l, b / l, c / l);
  }
}

const unpack = raw => { const I = new Float32Array(raw.length); for (let i = 0; i < I.length; i++) I[i] = raw[i] / 12000; return I; };
/** Resolve A·x = g (n×n) por eliminação com pivô. */
function solve(A, g, n) {
  for (let i = 0; i < n; i++) {
    let m = i; for (let r = i + 1; r < n; r++) if (Math.abs(A[r * n + i]) > Math.abs(A[m * n + i])) m = r; if (Math.abs(A[m * n + i]) < 1e-9) return null;
    if (m !== i) { for (let c = 0; c < n; c++) { const t = A[i * n + c]; A[i * n + c] = A[m * n + c]; A[m * n + c] = t; } const t = g[i]; g[i] = g[m]; g[m] = t; }
    for (let r = i + 1; r < n; r++) { const k = A[r * n + i] / A[i * n + i]; for (let c = i; c < n; c++) A[r * n + c] -= k * A[i * n + c]; g[r] -= k * g[i]; }
  }
  for (let i = n - 1; i >= 0; i--) { for (let c = i + 1; c < n; c++) g[i] -= A[i * n + c] * g[c]; g[i] /= A[i * n + i]; } return g;
}
/** Giro pequeno (x, y, z) aplicado por fora de R (linhas). */
function turn(R, x, y, z) {
  const l = Math.hypot(x, y, z); if (l < 1e-9) return R; const c = Math.cos(l), s = Math.sin(l) / l, k = (1 - c) / (l * l), M = [c + k * x * x, k * x * y - s * z, k * x * z + s * y, k * x * y + s * z, c + k * y * y, k * y * z - s * x, k * x * z - s * y, k * y * z + s * x, c + k * z * z], o = [];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o.push(M[i * 3] * R[j] + M[i * 3 + 1] * R[3 + j] + M[i * 3 + 2] * R[6 + j]); return o;
}

const union = (A, B) => { const l = [...A, ...B].map(x => [...x]).sort((p, q) => p[0] - q[0]), out = [l[0]]; for (const x of l.slice(1)) { const o = out.at(-1); if (x[0] <= o[1] + .4) o[1] = Math.max(o[1], x[1]); else out.push(x); } return out; };
const overlap = (A, B) => { let s = 0; for (const [a, b] of A) for (const [c, d] of B) s += Math.max(0, Math.min(b, d) - Math.max(a, c)); return s; };
const CORN = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
const EDGES = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
