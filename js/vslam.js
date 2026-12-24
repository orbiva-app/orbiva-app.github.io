/**
 * vslam.js: descobre onde o iPhone está na sala só com a câmera e o giroscópio.
 *
 * O giroscópio dá o giro; a câmera dá o deslocamento. Pontos marcantes da sala viram um mapa 3D e,
 * a cada quadro, a posição é a que melhor explica onde esses pontos aparecem na imagem.
 *
 *   pontos novos   → profundidade inicial por palpite (chão, sala escaneada ou vizinhos), com incerteza
 *   cada quadro    → acha os pontos conhecidos na imagem, resolve a posição, refina as profundidades
 *   quadros-chave  → ajuste conjunto (bundle adjustment) para não acumular erro
 *   perdeu-se      → procura o quadro-chave parecido e se localiza de novo no mesmo mapa
 *
 * Mapa em metros, Y para cima, chão em y = 0. Câmera no padrão do WebGL: X direita, Y cima, -Z frente.
 * Sem DOM: roda em worker e também no Node, onde é testado com movimento conhecido.
 */

const HALF = 4, PATCH = HALF * 2;              // janela de comparação 8×8
const REF = 26, REFH = REF / 2;                // recorte guardado de cada ponto, por nível
const LEVELS = 3;
const MAX_POINTS = 2200, MAX_TRACK = 120;
const PX_SIGMA = .55;
const D2R = Math.PI / 180;

/* ------------------------------------------------------------------ matrizes 3×3 (linha a linha) */

export const mul = (A, B, o = new Float64Array(9)) => {
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = A[r * 3] * B[c] + A[r * 3 + 1] * B[c + 3] + A[r * 3 + 2] * B[c + 6];
  return o;
};
export const expSO3 = (x, y, z) => {
  const a = Math.hypot(x, y, z), s = a > 1e-8 ? Math.sin(a) / a : 1, c = a > 1e-8 ? (1 - Math.cos(a)) / (a * a) : .5;
  return new Float64Array([1 - c * (y * y + z * z), c * x * y - s * z, c * x * z + s * y, c * x * y + s * z, 1 - c * (x * x + z * z), c * y * z - s * x, c * x * z - s * y, c * y * z + s * x, 1 - c * (x * x + y * y)]);
};
export const logSO3 = R => {
  const c = Math.min(1, Math.max(-1, (R[0] + R[4] + R[8] - 1) / 2)), a = Math.acos(c), k = a > 1e-6 ? a / (2 * Math.sin(a)) : .5;
  return [(R[7] - R[5]) * k, (R[2] - R[6]) * k, (R[3] - R[1]) * k];
};
const mulT = (A, B) => {                       // A · Bᵀ
  const o = new Float64Array(9);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = A[r * 3] * B[c * 3] + A[r * 3 + 1] * B[c * 3 + 1] + A[r * 3 + 2] * B[c * 3 + 2];
  return o;
};

/** Resolve H·x = b (simétrica positiva) por Cholesky, no próprio lugar. Devolve false se degenerar. */
function cholSolve(H, b, n) {
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = H[i * n + j];
      for (let k = 0; k < j; k++) s -= H[i * n + k] * H[j * n + k];
      if (i === j) { if (s <= 1e-14) return false; H[i * n + i] = Math.sqrt(s); } else H[i * n + j] = s / H[j * n + j];
    }
  }
  for (let i = 0; i < n; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= H[i * n + k] * b[k]; b[i] = s / H[i * n + i]; }
  for (let i = n - 1; i >= 0; i--) { let s = b[i]; for (let k = i + 1; k < n; k++) s -= H[k * n + i] * b[k]; b[i] = s / H[i * n + i]; }
  return true;
}

/* ------------------------------------------------------------------ imagem */

function buildPyramid(gray, w, h, pool) {
  const out = pool || [];
  let L = out[0] ??= { w, h, d: new Float32Array(w * h) };
  // Leve desfoque separável (1 2 1): tira o ruído do sensor sem apagar cantos.
  const d = L.d, row = out.row ??= new Float32Array(w * 3);
  const blurRow = (y, o) => { const i = y * w; row[o] = gray[i] * 3 + gray[i + 1]; for (let x = 1; x < w - 1; x++) row[o + x] = gray[i + x - 1] + 2 * gray[i + x] + gray[i + x + 1]; row[o + w - 1] = gray[i + w - 1] * 3 + gray[i + w - 2]; };
  blurRow(0, 0); blurRow(0, w); let r0 = 0, r1 = w, r2 = 2 * w;
  for (let y = 0; y < h; y++) {
    if (y < h - 1) blurRow(y + 1, r2); else row.copyWithin(r2, r1, r1 + w);
    for (let x = 0, i = y * w; x < w; x++, i++) d[i] = (row[r0 + x] + 2 * row[r1 + x] + row[r2 + x]) * .0625;
    const t = r0; r0 = r1; r1 = r2; r2 = t;
  }
  for (let k = 1; k < LEVELS; k++) {
    const P = out[k - 1], W = P.w >> 1, H = P.h >> 1, N = out[k] ??= { w: W, h: H, d: new Float32Array(W * H) };
    const src = P.d, dst = N.d, pw = P.w;
    for (let y = 0, o = 0; y < H; y++) for (let x = 0, i = y * 2 * pw; x < W; x++, i += 2, o++) dst[o] = (src[i] + src[i + 1] + src[i + pw] + src[i + pw + 1]) * .25;
  }
  return out;
}

/** Cantos de Shi-Tomasi: o melhor de cada célula livre. */
function detect(L, cell, taken, minScore, limit) {
  const { w, h, d } = L, found = [];
  for (let cy = 0; cy * cell < h; cy++) for (let cx = 0; cx * cell < w; cx++) {
    if (taken[cy * Math.ceil(w / cell) + cx]) continue;
    let best = minScore, bx = 0, by = 0;
    const x1 = Math.min(w - 9, (cx + 1) * cell), y1 = Math.min(h - 9, (cy + 1) * cell);
    for (let y = Math.max(8, cy * cell); y < y1; y += 2) for (let x = Math.max(8, cx * cell); x < x1; x += 2) {
      let a = 0, b = 0, c = 0;
      for (let v = -2; v <= 2; v++) { let i = (y + v) * w + x - 2; for (let u = 0; u < 5; u++, i++) { const gx = d[i + 1] - d[i - 1], gy = d[i + w] - d[i - w]; a += gx * gx; b += gx * gy; c += gy * gy; } }
      const s = (a + c - Math.sqrt((a - c) * (a - c) + 4 * b * b)) * .5;
      if (s > best) { best = s; bx = x; by = y; }
    }
    if (bx) found.push({ x: bx, y: by, s: best });
  }
  return found.sort((a, b) => b.s - a.s).slice(0, limit);
}

/* ------------------------------------------------------------------ rastreador */

export class Tracker {
  constructor({ w, h, f, height = 1.6, depthAt = null }) {
    Object.assign(this, { w, h, f, height, depthAt, cx: (w - 1) / 2, cy: (h - 1) / 2 });
    this.points = []; this.kfs = []; this.nextId = 1;
    this.p = new Float64Array([0, height, 0]); this.v = new Float64Array(3);
    this.R = new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    this.corr = new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);     // correção lenta do rumo do giroscópio
    this.state = 'init'; this.lost = 0; this.good = 0; this.t = -1; this.frame = 0;
    this.warp = new Float32Array((PATCH + 2) * (PATCH + 2)); this.cur = new Float32Array(PATCH * PATCH);
    this.gx = new Float32Array(PATCH * PATCH); this.gy = new Float32Array(PATCH * PATCH);
    this.lens = { cost: new Float64Array(LENS.length), n: 0 };     // custo acumulado de cada foco candidato
    this.arm = { n: 0, d: 0, L: 0 };
    this.lag = { num: 0, den: 0 };             // atraso entre câmera e giroscópio, em segundos
    this.mask = [];                            // retângulos [x0, y0, x1, y1] com as mãos: nada ali pertence à sala
    this.floorMode = false;                    // o guia está pedindo para mostrar o chão
    this.stats = { tracked: 0, inliers: 0, tried: 0, ms: 0 };
  }

  /* ---- geometria ---- */
  /** Projeta um ponto do mapa. Escreve [u, v, profundidade] em o. */
  project(X, R, p, o) {
    const dx = X[0] - p[0], dy = X[1] - p[1], dz = X[2] - p[2];
    const x = R[0] * dx + R[3] * dy + R[6] * dz, y = R[1] * dx + R[4] * dy + R[7] * dz, z = -(R[2] * dx + R[5] * dy + R[8] * dz);
    o[2] = z;
    if (z < .08) return false;
    o[0] = this.cx + this.f * x / z; o[1] = this.cy - this.f * y / z;
    return true;
  }
  /** Direção no mapa (não normalizada, profundidade 1) do pixel u, v. */
  ray(u, v, R, o = new Float64Array(3)) {
    const x = (u - this.cx) / this.f, y = -(v - this.cy) / this.f;
    o[0] = R[0] * x + R[1] * y - R[2]; o[1] = R[3] * x + R[4] * y - R[5]; o[2] = R[6] * x + R[7] * y - R[8];
    return o;
  }

  #masked(u, v) { for (const m of this.mask) if (u > m[0] && v > m[1] && u < m[2] && v < m[3]) return true; return false; }

  /* ---- comparação de recortes ---- */
  /** Recorta a vizinhança do ponto nos três níveis, junto com a pose de onde foi vista. */
  #setRef(pt, pyr, u, v, R, p) {
    const ref = pt.ref ??= { d: Array.from({ length: LEVELS }, () => new Uint8Array(REF * REF)) };
    for (let l = 0; l < LEVELS; l++) {
      const L = pyr[l], k = 1 / (1 << l), x0 = (u + .5) * k - .5 - REFH + .5, y0 = (v + .5) * k - .5 - REFH + .5;
      for (let j = 0, o = 0; j < REF; j++) for (let i = 0; i < REF; i++, o++) ref.d[l][o] = sample(L, x0 + i, y0 + j) + .5;
    }
    ref.R = Float64Array.from(R); ref.p = Float64Array.from(p); ref.u = u; ref.v = v;
  }
  /** Matriz 2×2: quantos pixels do recorte cabem em um pixel do quadro atual. */
  #affine(pt, R, p, A) {
    const ref = pt.ref, o = this._o1 ??= new Float64Array(3), q = this._q ??= new Float64Array(3), X = pt.X, S = 6;
    const n = pt.floor ? UP : (this._n ??= new Float64Array(3));
    if (!pt.floor) { n[0] = X[0] - ref.p[0]; n[1] = X[1] - ref.p[1]; n[2] = X[2] - ref.p[2]; }
    if (!this.project(X, R, p, o)) return 0;
    const u0 = o[0], v0 = o[1], r = this._r ??= new Float64Array(3);
    const at = (du, dv) => {
      this.ray(ref.u + du, ref.v + dv, ref.R, r);
      const den = r[0] * n[0] + r[1] * n[1] + r[2] * n[2]; if (Math.abs(den) < 1e-6) return false;
      const t = ((X[0] - ref.p[0]) * n[0] + (X[1] - ref.p[1]) * n[1] + (X[2] - ref.p[2]) * n[2]) / den; if (t <= 0) return false;
      q[0] = ref.p[0] + r[0] * t; q[1] = ref.p[1] + r[1] * t; q[2] = ref.p[2] + r[2] * t;
      return this.project(q, R, p, o);
    };
    if (!at(S, 0)) return 0; const a = (o[0] - u0) / S, c = (o[1] - v0) / S;
    if (!at(0, S)) return 0; const b = (o[0] - u0) / S, d = (o[1] - v0) / S;
    const det = a * d - b * c; if (det < .1 || det > 9) return 0;
    A[0] = d / det; A[1] = -b / det; A[2] = -c / det; A[3] = a / det;
    return det;
  }
  /** Deforma o recorte para a vista atual, no nível l. Devolve desvio padrão (0 = sem textura). */
  #warpRef(ref, A, det, l) {
    let rl = l, k = 1;
    if (det < .4 && l < LEVELS - 1) { rl = l + 1; k = .5; }        // longe: amostra o nível menor para não serrilhar
    else if (det > 2.6 && l > 0) { rl = l - 1; k = 2; }
    const src = ref.d[rl], w = this.warp, N = PATCH + 2;
    // O centro do recorte fica em REFH - .5; o do pixel (u, v), idem, em todos os níveis.
    const a = A[0] * k, b = A[1] * k, c = A[2] * k, d = A[3] * k, C = REFH - .5;
    for (let j = 0, o = 0; j < N; j++) for (let i = 0; i < N; i++, o++) {
      const x = i - HALF - .5, y = j - HALF - .5, sx = C + a * x + b * y, sy = C + c * x + d * y;
      if (sx < 0 || sy < 0 || sx >= REF - 1 || sy >= REF - 1) return 0;
      const ix = sx | 0, iy = sy | 0, fx = sx - ix, fy = sy - iy, q = iy * REF + ix;
      w[o] = (src[q] * (1 - fx) + src[q + 1] * fx) * (1 - fy) + (src[q + REF] * (1 - fx) + src[q + REF + 1] * fx) * fy;
    }
    let m = 0, s = 0;
    for (let j = 0; j < PATCH; j++) for (let i = 0; i < PATCH; i++) m += w[(j + 1) * N + i + 1];
    m /= PATCH * PATCH;
    for (let j = 0; j < PATCH; j++) for (let i = 0; i < PATCH; i++) { const v = w[(j + 1) * N + i + 1] - m; s += v * v; }
    this.wm = m;
    return this.ws = Math.sqrt(s / (PATCH * PATCH));
  }
  /** Busca exaustiva no nível l em volta de (u, v), dada em pixels do nível 0. */
  #coarse(L, l, pos, rx, ry = rx) {
    const N = PATCH + 2, w = this.warp, k = 1 / (1 << l), X = Math.round((pos[0] + .5) * k - HALF - .5 + .5), Y = Math.round((pos[1] + .5) * k - HALF - .5 + .5);
    let best = .55, bx = 0, by = 0;
    for (let y = Y - ry; y <= Y + ry; y++) for (let x = X - rx; x <= X + rx; x++) {
      if (x < 0 || y < 0 || x + PATCH > L.w || y + PATCH > L.h) continue;
      let sum = 0, sq = 0, cr = 0;
      for (let j = 0; j < PATCH; j++) { let i = (y + j) * L.w + x, o = (j + 1) * N + 1; for (let n = 0; n < PATCH; n++, i++, o++) { const v = L.d[i]; sum += v; sq += v * v; cr += v * w[o]; } }
      const n = PATCH * PATCH, varr = sq / n - (sum / n) ** 2;
      if (varr < 4) continue;
      const z = (cr / n - sum / n * this.wm) / (Math.sqrt(varr) * this.ws);
      if (z > best) { best = z; bx = x; by = y; }
    }
    if (best <= .55) return false;
    pos[0] = (bx + HALF) / k - .5; pos[1] = (by + HALF) / k - .5;
    return true;
  }
  /** Ajuste fino em subpixel. Devolve a correlação final, ou 0 se fugir. */
  #refine(L, l, pos, maxShift) {
    const N = PATCH + 2, w = this.warp, { gx, gy, cur } = this, n = PATCH * PATCH, k = 1 / (1 << l);
    let a = 0, b = 0, c = 0;
    for (let j = 0, o = 0; j < PATCH; j++) for (let i = 0; i < PATCH; i++, o++) {
      const q = (j + 1) * N + i + 1, x = (w[q + 1] - w[q - 1]) * .5, y = (w[q + N] - w[q - N]) * .5;
      gx[o] = x; gy[o] = y; a += x * x; b += x * y; c += y * y;
    }
    const det = a * c - b * b; if (det < 1e-3 * (a + c) * (a + c) * .25 || det < 1) return 0;
    let x = (pos[0] + .5) * k - .5, y = (pos[1] + .5) * k - .5; const x0 = x, y0 = y;
    let z = 0;
    for (let it = 0; it < 12; it++) {
      const X = x - HALF + .5, Y = y - HALF + .5, ix = Math.floor(X), iy = Math.floor(Y);
      if (ix < 0 || iy < 0 || ix + PATCH + 1 > L.w || iy + PATCH + 1 > L.h) return 0;
      const fx = X - ix, fy = Y - iy, w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
      let m = 0, sq = 0;
      for (let j = 0, o = 0; j < PATCH; j++) { let i = (iy + j) * L.w + ix; for (let u = 0; u < PATCH; u++, i++, o++) { const v = L.d[i] * w00 + L.d[i + 1] * w10 + L.d[i + L.w] * w01 + L.d[i + L.w + 1] * w11; cur[o] = v; m += v; sq += v * v; } }
      m /= n; const sd = Math.sqrt(Math.max(0, sq / n - m * m)); if (sd < 1.6) return 0;
      const gain = this.ws / sd; let bx = 0, by = 0, cr = 0;
      for (let j = 0, o = 0; j < PATCH; j++) for (let i = 0; i < PATCH; i++, o++) { const t = w[(j + 1) * N + i + 1] - this.wm, v = (cur[o] - m) * gain, r = v - t; bx += gx[o] * r; by += gy[o] * r; cr += v * t; }
      z = cr / (n * this.ws * this.ws);
      const dx = (c * bx - b * by) / det, dy = (a * by - b * bx) / det;
      x -= dx; y -= dy;
      if (Math.abs(x - x0) > maxShift || Math.abs(y - y0) > maxShift) return 0;
      if (dx * dx + dy * dy < 4e-4) break;
    }
    pos[0] = (x + .5) / k - .5; pos[1] = (y + .5) / k - .5;
    return z;
  }
  /** Localiza um ponto do mapa no quadro. mode: 0 = só ajuste fino, >0 = raio da busca grossa. */
  #find(pt, pyr, R, p, mode, out) {
    const A = this._A ??= new Float64Array(4), o = this._o ??= new Float64Array(3);
    if (!this.project(pt.X, R, p, o)) return false;
    const u = o[0], v = o[1]; if (u < 7 || v < 7 || u > this.w - 8 || v > this.h - 8) return false;
    const det = this.#affine(pt, R, p, A); if (!det) return false;
    out[0] = u; out[1] = v;
    // Profundidade incerta: a imagem do ponto pode estar em qualquer lugar da linha epipolar.
    const slack = pt.mature ? 0 : Math.min(26, this.#epiSpan(pt, R, p));
    const reach = mode + (slack > 3 ? Math.ceil(slack / 4) : 0);
    if (reach) { if (this.#warpRef(pt.ref, A, det, 2) < 2 || !this.#coarse(pyr[2], 2, out, reach)) return false; }
    if (this.#warpRef(pt.ref, A, det, 1) < 1.5) return false;
    if (!this.#refine(pyr[1], 1, out, reach ? 3 : 2.6)) return false;
    if (!this.#warpRef(pt.ref, A, det, 0)) return false;
    const z = this.#refine(pyr[0], 0, out, 2.2);
    out[2] = z; out[3] = det;
    return z > .72;
  }
  /** Quanto a projeção anda, em pixels, se a profundidade variar um desvio padrão. */
  #epiSpan(pt, R, p) {
    const o = this._o2 ??= new Float64Array(3), X = this._x2 ??= new Float64Array(3), rho = Math.max(.05, pt.rho + Math.sqrt(pt.var));
    this.project(pt.X, R, p, o); const u = o[0], v = o[1];
    for (let k = 0; k < 3; k++) X[k] = pt.a[k] + pt.n[k] / rho;
    if (!this.project(X, R, p, o)) return 30;
    return Math.hypot(o[0] - u, o[1] - v);
  }

  /* ---- posição ---- */
  /**
   * Mínimos quadrados robustos sobre posição (3) e pequena correção do giro (3).
   * obs: { pt, u, v }. A incerteza de profundidade de cada ponto entra só ao longo da linha epipolar.
   */
  #solve(obs, R0, p0, { sr = .5 * D2R, sp = .25, iters = 10, wide = false } = {}) {
    const H = new Float64Array(36), b = new Float64Array(6), p = Float64Array.from(p0); let R = Float64Array.from(R0), D = [0, 0, 0];
    const f = this.f, o = new Float64Array(3);
    let cost = 0, n = 0;
    for (let it = 0; it < iters; it++) {
      H.fill(0); b.fill(0); cost = 0; n = 0;
      const last = it === iters - 1, cut = wide && it < 4 ? 14 : it < 2 ? 7 : 4;
      for (const ob of obs) {
        const { pt } = ob, X = pt.X; ob.ok = false;
        if (!this.project(X, R, p, o)) continue;
        const z = o[2], x = (o[0] - this.cx) / f, y = -(o[1] - this.cy) / f, ru = ob.u - o[0], rv = ob.v - o[1];
        // Covariância: ruído do pixel + profundidade incerta (j = d pixel / d inverso da profundidade).
        let s11 = PX_SIGMA * PX_SIGMA, s22 = s11, s12 = 0;
        if (!pt.mature) { this.#dRho(pt, R, p, o); const ju = this.ju, jv = this.jv; s11 += ju * ju * pt.var; s22 += jv * jv * pt.var; s12 = ju * jv * pt.var; }
        else { const e = pt.sx * f / z; s11 += e * e; s22 += e * e; }
        const det = s11 * s22 - s12 * s12, i11 = s22 / det, i22 = s11 / det, i12 = -s12 / det;
        const m = Math.sqrt(Math.max(0, ru * ru * i11 + 2 * ru * rv * i12 + rv * rv * i22));
        ob.m = m; if (m > cut * 1.6) continue;
        ob.ok = m < 4; n++;
        const w = (m < 1.5 ? 1 : 1.5 / m) * (m > cut ? Math.max(0, 1 - (m - cut) / (cut * .6)) : 1) * (ob.w ?? 1); cost += w * m * m;
        if (last) continue;
        // du/dXc e dv/dXc; dXc/dp = -Rᵀ; dXc/dθ (giro à esquerda, no mapa) = Rᵀ·[X-p]×
        const ax = f / z, az = f * x / z, by = -f / z, bz = -f * y / z;                       // Xc = (x·z, y·z, -z)
        const ux = ax * R[0] + az * R[2], uy = ax * R[3] + az * R[5], uz = ax * R[6] + az * R[8];
        const vx = by * R[1] + bz * R[2], vy = by * R[4] + bz * R[5], vz = by * R[7] + bz * R[8];
        const dx = X[0] - p[0], dy = X[1] - p[1], dz = X[2] - p[2];
        // R ← exp(θ)·R  ⇒  Xc = Rᵀ exp(-θ)(X-p)  ⇒  dXc = Rᵀ (d × θ)
        const Ju = J1, Jv = J2;
        Ju[0] = -ux; Ju[1] = -uy; Ju[2] = -uz; Ju[3] = uz * dy - uy * dz; Ju[4] = ux * dz - uz * dx; Ju[5] = uy * dx - ux * dy;
        Jv[0] = -vx; Jv[1] = -vy; Jv[2] = -vz; Jv[3] = vz * dy - vy * dz; Jv[4] = vx * dz - vz * dx; Jv[5] = vy * dx - vx * dy;
        // d × θ: troca de sinal em relação a θ × d
        Ju[3] = -Ju[3]; Ju[4] = -Ju[4]; Ju[5] = -Ju[5]; Jv[3] = -Jv[3]; Jv[4] = -Jv[4]; Jv[5] = -Jv[5];
        for (let r = 0; r < 6; r++) {
          const wu = w * (Ju[r] * i11 + Jv[r] * i12), wv = w * (Ju[r] * i12 + Jv[r] * i22);
          b[r] += wu * ru + wv * rv;
          for (let c = 0; c <= r; c++) H[r * 6 + c] += wu * Ju[c] + wv * Jv[c];
        }
      }
      if (last) break;
      const ip = 1 / (sp * sp), ir = 1 / (sr * sr);
      for (let k = 0; k < 3; k++) { H[k * 7] += ip; b[k] += ip * (p0[k] - p[k]); H[(k + 3) * 7] += ir; b[k + 3] -= ir * D[k]; }
      for (let r = 0; r < 6; r++) for (let c = r + 1; c < 6; c++) H[r * 6 + c] = H[c * 6 + r];
      if (it === iters - 2) this._H = Float64Array.from(H);
      if (!cholSolve(H, b, 6)) return null;
      p[0] += b[0]; p[1] += b[1]; p[2] += b[2];
      R = mul(expSO3(b[3], b[4], b[5]), R); D = logSO3(mulT(R, R0));
      if (it < iters - 2 && Math.hypot(b[0], b[1], b[2]) < 2e-5 && Math.hypot(b[3], b[4], b[5]) < 2e-5) it = iters - 3;
    }
    let ok = 0; for (const ob of obs) if (ob.ok) ok++;
    return { p, R, D, inliers: ok, used: n, cost };
  }
  /** Derivada do pixel em relação ao inverso da profundidade do ponto, em this.ju / this.jv. */
  #dRho(pt, R, p, o) {
    const ax = pt.a[0] - p[0], ay = pt.a[1] - p[1], az = pt.a[2] - p[2];
    const x = R[0] * ax + R[3] * ay + R[6] * az, y = R[1] * ax + R[4] * ay + R[7] * az, z = -(R[2] * ax + R[5] * ay + R[8] * az);
    const s = this.f / (o[2] * pt.rho), X = (o[0] - this.cx) / this.f, Y = -(o[1] - this.cy) / this.f;
    this.ju = s * (x - X * z); this.jv = -s * (y - Y * z);
  }

  /* ---- profundidade ---- */
  #updateDepth(ob, R, p, sigP) {
    const pt = ob.pt; if (pt.mature || pt.held) return;
    const o = this._o3 ??= new Float64Array(3); if (!this.project(pt.X, R, p, o)) return;
    this.#dRho(pt, R, p, o);
    const s2 = PX_SIGMA * PX_SIGMA + (sigP * this.f * pt.rho) ** 2, { ju, jv } = this, jj = ju * ju + jv * jv;
    if (jj < 1e-9) return;
    const gain = pt.var / (s2 + jj * pt.var), inn = ju * (ob.u - o[0]) + jv * (ob.v - o[1]);
    pt.rho = Math.min(8, Math.max(.04, pt.rho + gain * inn)); pt.var = Math.max(1e-7, pt.var * (1 - gain * jj)) * 1.004;
    this.#place(pt);
    if (pt.obs > 6 && Math.sqrt(pt.var) / pt.rho < .055) { pt.mature = true; pt.sx = Math.sqrt(pt.var) / pt.rho / pt.rho; }
  }
  #place(pt) { const z = 1 / pt.rho; pt.X[0] = pt.a[0] + pt.n[0] * z; pt.X[1] = pt.a[1] + pt.n[1] * z; pt.X[2] = pt.a[2] + pt.n[2] * z; }

  /** Palpite de profundidade (ao longo do eixo óptico) e desvio relativo para um ponto novo. */
  #guess(u, v, R, p, near) {
    const r = this.ray(u, v, R), scan = this.depthAt?.(p, r);
    if (scan) return { z: scan, s: .14 };
    const floor = r[1] < -.05 ? -p[1] / r[1] : 0;
    if (this.floorMode && floor && floor < 6) return { z: floor, s: .06, floor: true };
    const deep = this.#deepAt(p, r, floor && floor < 6 ? floor : 2.4); if (deep) return deep;
    // Vizinhos já medidos na imagem.
    let sw = 0, sz = 0;
    for (const ob of near) { if (!ob.pt.mature) continue; const d = (ob.u - u) ** 2 + (ob.v - v) ** 2; if (d > 3000) continue; const w = 1 / (d + 60); sw += w; sz += w * ob.pt.rho_c; }
    if (sw > 0) return { z: Math.min(sw / sz, floor || 9), s: .4 };
    if (floor && floor < 2.6) return { z: floor * .92, s: .3 };
    return { z: Math.min(floor || 9, 2.4), s: .55 };
  }
  #spawn(pyr, R, p, obs, limit) {
    const cell = 20, cols = Math.ceil(this.w / cell), taken = new Uint8Array(cols * Math.ceil(this.h / cell));
    for (const ob of obs) taken[Math.floor(ob.v / cell) * cols + Math.floor(ob.u / cell)] = 1;
    const o = new Float64Array(3);
    for (const ob of obs) if (ob.pt.mature && this.project(ob.pt.X, R, p, o)) ob.pt.rho_c = 1 / o[2];
    for (const c of detect(pyr[0], cell, taken, 420, limit)) {
      if (this.#masked(c.x, c.y)) continue;
      const g = this.#guess(c.x, c.y, R, p, obs), n = this.ray(c.x, c.y, R);
      const pt = { id: this.nextId++, a: Float64Array.from(p), n, rho: 1 / g.z, var: (g.s / g.z) ** 2, X: new Float64Array(3), obs: 1, miss: 0, mature: false, sx: .02, floor: !!g.floor, seen: this.frame, born: this.frame, score: c.s, kf: 0 };
      this.#place(pt); this.#setRef(pt, pyr, c.x, c.y, R, p); this.points.push(pt); obs.push({ pt, u: c.x, v: c.y, ok: true, m: 0, fresh: true });
    }
  }

  /* ---- quadro ---- */
  /**
   * gray: Uint8Array w×h; Rg: giro do sensor (câmera → mapa); t em segundos; omega: rad/s.
   * Devolve { state, p, corr } com a posição no mapa.
   */
  process(gray, Rg, t, omega = [0, 0, 0]) {
    const t0 = now(); this.frame++;
    const dt = this.t < 0 ? .033 : Math.min(.3, Math.max(.001, t - this.t)); this.t = t;
    const pyr = this.pyr = buildPyramid(gray, this.w, this.h, this.pyr), speed = Math.hypot(...omega);
    const Rp = mul(this.corr, Rg), was = this.R; this._Rg = Rg;
    if (this.state === 'init') {
      this.R = Rp; this.#spawn(pyr, Rp, this.p, [], 140);
      if (this.points.length < 25) this.points.length = 0; else { this.state = 'ok'; this.#keyframe([...this.points].map(pt => ({ pt, u: pt.ref.u, v: pt.ref.v, ok: true })), Rp, Rp); }
      this.stats.ms = now() - t0; return this.#result();
    }
    const decay = Math.exp(-dt * 3), pp = new Float64Array(3);
    // Logo depois de uma parede lisa os pontos são todos novos e a distância deles ainda é um palpite: vale o balanço
    // do braço, e a imagem só pode corrigir aos poucos. Sem isso o mapa saía andando pela sala.
    const fresh = this.bridge && this.bridgeT !== undefined && t - this.bridgeT < (this.agreed ? 1 : 7);
    for (let k = 0; k < 3; k++) pp[k] = this.p[k] + (this.state !== 'ok' ? 0 : fresh ? this.arm.L * (was[k * 3 + 2] - Rp[k * 3 + 2]) : this.v[k] * dt * decay);
    const sp = fresh ? .003 + dt * .1 : .06 + dt * 1.5;

    if (this.state === 'lost') { this.#relocalize(pyr, Rp, Rg); this.stats.ms = now() - t0; return this.#result(); }

    const vis = this.#visible(Rp, pp), out = new Float64Array(4), obs = [];
    // 1ª passada: poucos pontos bem espalhados, busca larga. 2ª: o resto, já com a posição corrigida.
    const lead = vis.filter(x => x.pt.mature || x.pt.obs > 3).slice(0, 36), reach = 2 + Math.min(3, Math.round(speed * .9)) + (this.lost ? 2 : 0);
    let tried = 0;
    for (const { pt } of lead) { tried++; if (this.#find(pt, pyr, Rp, pp, reach, out)) obs.push({ pt, u: out[0], v: out[1], z: out[2] }); }
    // Com poucos pontos firmes o giroscópio sabe mais do giro do que a imagem.
    let firm = 0; for (const o of obs) if (o.pt.mature) firm++;
    const sr = (.22 + Math.min(1.6, speed * .55)) * D2R * (firm < 14 ? .35 + .65 * firm / 14 : 1);
    let sol = obs.length >= 9 ? this.#solve(obs, Rp, pp, { sr, sp, wide: true }) : null;
    let Rn = Rp, pn = pp;
    if (sol && sol.inliers >= 8) { Rn = sol.R; pn = sol.p; }
    const done = new Set(lead.map(x => x.pt));
    for (const { pt } of vis) {
      if (tried >= MAX_TRACK) break;
      if (done.has(pt)) continue;
      tried++;
      if (this.#find(pt, pyr, Rn, pn, sol ? 0 : reach, out)) obs.push({ pt, u: out[0], v: out[1], z: out[2] });
    }
    sol = obs.length >= 9 ? this.#solve(obs, Rp, pp, { sr, sp, wide: !sol }) : null;
    const S = this.stats; S.tried = tried; S.tracked = obs.length; S.inliers = sol ? sol.inliers : 0;

    const jump = sol ? Math.hypot(sol.p[0] - this.p[0], sol.p[1] - this.p[1], sol.p[2] - this.p[2]) : 0;
    const fine = sol && sol.inliers >= 11 && sol.inliers > obs.length * .45 && jump < (this.bridge ? .06 + dt * 2.2 : .12 + dt * 4);
    if (!fine) {
      this.lost++; this.good = 0; for (let k = 0; k < 3; k++) this.v[k] *= .5;
      this.R = Rp;
      if (this.bridge && t - this.okT < 8) {
        // Parede lisa no meio do escaneamento: segue pelo giroscópio e recomeça a medir dali.
        for (let k = 0; k < 3; k++) this.p[k] += this.arm.L * (was[k * 3 + 2] - Rp[k * 3 + 2]);
        if (this.lost > 3 && this.lost % 3 === 1) {
          this.#relocalize(pyr, Rp, Rg);
          if (this.lost > 6 && speed < 1.4 && (t - this.okT > 2.2 || this.deep && t - this.deep.t < 2.5)) {      // espera a IA dizer a distância; só chuta se demorar
            const n = this.points.length, obs = []; this.#spawn(pyr, Rp, this.p, obs, 80);
            if (obs.length < 14) this.points.length = n; else { this.lost = 0; this.good = 0; this.v.fill(0); this.bridged = (this.bridged || 0) + 1; this.bridgeT = t; this.agreed = false; this.#keyframe(obs, Rp, Rp, speed); }
          }
        }
      } else if (this.lost > 14) { this.state = 'lost'; this.lostAt = t; }
      S.ms = now() - t0; return this.#result();
    }
    this.lost = 0; this.good++; this.okT = t; this.#swing(t, sol);
    const a = 1 - Math.exp(-dt * 14);
    for (let k = 0; k < 3; k++) { const v = (sol.p[k] - this.p[k]) / dt; this.v[k] += (Math.max(-3, Math.min(3, v)) - this.v[k]) * a; }
    this.p.set(sol.p); this.R = sol.R;
    // O rumo do giroscópio deriva com o tempo; os pontos firmes da sala o corrigem devagar.
    const g = dt * (speed < 1 ? .2 : .04), c = sol.D; if (firm > 9 || obs.filter(o => o.ok && o.pt.mature).length > 9) this.corr = mul(expSO3(0, c[1] * g, 0), this.corr);      // a gravidade já segura a inclinação
    this.#calibrate(sol, omega, speed);

    const sigP = Math.sqrt(Math.max(1e-8, this.#posVar()));
    for (const ob of obs) {
      const pt = ob.pt;
      if (ob.ok) {
        pt.obs++; pt.miss = 0; pt.seen = this.frame; pt.mu = ob.u; pt.mv = ob.v; this.#updateDepth(ob, sol.R, sol.p, sigP);
        if (this.#stale(pt, sol.R, sol.p) && ob.z > .8 && speed < 1.2) this.#setRef(pt, pyr, ob.u, ob.v, sol.R, sol.p);
      } else pt.miss += 2;
    }
    for (const { pt } of vis.slice(0, tried)) if (pt.seen !== this.frame) pt.miss++;
    const good = obs.filter(o => o.ok);
    if (this.#needKeyframe(good)) { if (this.points.length < MAX_POINTS && speed < 1.4) this.#spawn(pyr, sol.R, sol.p, good, 50); this.#keyframe(good, sol.R, mul(this.corr, Rg), speed); }
    else if (t - (this.bornT ?? -9) > .16 && good.length < 110 && speed < 1.1) { this.bornT = t; this.#spawn(pyr, sol.R, sol.p, good, 26); }
    if (this.frame % 20 === 0) this.#prune();
    S.ms = now() - t0;
    return this.#result();
  }
  /** Quem gira segura o celular à frente do corpo: aprende essa distância para prever o caminho sem imagem. */
  #swing(t, sol) {
    const a = this.arm, z = [sol.R[2], sol.R[5], sol.R[8]];
    if (a.t === undefined || t - a.t > 1) { a.t = t; a.p = Float64Array.from(sol.p); a.z = z; return; } if (t - a.t < .25) return;
    let n = 0, d = 0; for (const k of [0, 2]) { const f = a.z[k] - z[k]; n += (sol.p[k] - a.p[k]) * f; d += f * f; }
    a.n = a.n * .96 + n; a.d = a.d * .96 + d; a.L = Math.max(0, Math.min(.6, a.n / (a.d + .01))); a.t = t; a.p = Float64Array.from(sol.p); a.z = z;
  }
  #result() { return { state: this.state, lost: this.lost, p: this.p, R: this.R, corr: this.corr, kf: this.newKf }; }
  #posVar() { const H = this._H; if (!H) return 1e-6; return 3 / (H[0] + H[7] + H[14] + 1e-9); }

  /** Pontos que devem aparecer no quadro, os mais úteis primeiro e bem distribuídos. */
  #visible(R, p) {
    const o = this._ov ??= new Float64Array(3), list = [], { w, h } = this;
    for (const pt of this.points) {
      if (!this.project(pt.X, R, p, o)) continue;
      const u = o[0], v = o[1]; if (u < 8 || v < 8 || u > w - 9 || v > h - 9 || this.#masked(u, v)) continue;
      const rf = pt.ref, ax = pt.X[0] - p[0], ay = pt.X[1] - p[1], az = pt.X[2] - p[2], bx = pt.X[0] - rf.p[0], by = pt.X[1] - rf.p[1], bz = pt.X[2] - rf.p[2];
      const cos = (ax * bx + ay * by + az * bz) / (Math.hypot(ax, ay, az) * Math.hypot(bx, by, bz) + 1e-9); if (cos < .72) continue;       // visto de outro lado: a textura não confere
      list.push({ pt, u, v, s: (pt.mature ? 3 : 0) + Math.min(3, pt.obs * .12) - pt.miss * .35 + (pt.seen >= this.frame - 2 ? 2.5 : 0) + Math.min(1, pt.score / 6000) + (cos - .72) * 2 });
    }
    list.sort((a, b) => b.s - a.s);
    const cell = 32, cols = Math.ceil(w / cell), n = new Uint16Array(cols * Math.ceil(h / cell));
    for (const x of list) x.k = n[Math.floor(x.v / cell) * cols + Math.floor(x.u / cell)]++;
    return list.sort((a, b) => a.k - b.k || b.s - a.s);
  }
  #stale(pt, R, p) {
    const r = pt.ref, A = this._A2 ??= new Float64Array(4), det = this.#affine(pt, R, p, A);
    if (!det) return true;
    const X = pt.X, ax = X[0] - p[0], ay = X[1] - p[1], az = X[2] - p[2], bx = X[0] - r.p[0], by = X[1] - r.p[1], bz = X[2] - r.p[2];
    return det > 2.6 || det < .34 || (ax * bx + ay * by + az * bz) / (Math.hypot(ax, ay, az) * Math.hypot(bx, by, bz)) < .84;
  }
  #prune() {
    const f = this.frame;
    this.points = this.points.filter(pt => !(pt.miss > (pt.mature ? 24 : 7) && pt.obs < pt.miss * 4) && !(!pt.mature && f - pt.born > 400 && pt.obs < 12) && !pt.bad);
  }

  /* ---- autocalibração ---- */
  /** Aprende o atraso câmera–sensor: erro de giro proporcional à velocidade de giro. */
  #calibrate(sol, w, speed) {
    if (speed > .3 && speed < 3.5 && sol.inliers > 25) {
      const L = this.lag, d = sol.D[0] * w[0] + sol.D[1] * w[1] + sol.D[2] * w[2];
      L.num = L.num * .998 + d; L.den = L.den * .998 + speed * speed;
    }
  }
  /** Atraso estimado, em segundos (positivo: a imagem é mais velha que o sensor). */
  get lagEstimate() { return this.lag.den > 8 ? -this.lag.num / this.lag.den : 0; }
  /**
   * Mede a lente por pares de quadros-chave: com o giro dado pelo sensor, só o foco certo deixa
   * todos os pontos coerentes com um único deslocamento. Não depende do mapa nem o altera.
   */
  #measureLens(k) {
    if (k.speed > .7) return;
    const at = new Map(k.obs.map(o => [o.pt, o])), L = this.lens; let used = 0;
    for (let i = this.kfs.length - 2; i >= 0 && used < 4; i--) {
      const q = this.kfs[i]; if (q.speed > .7 || k.frame - q.frame > 400) continue;
      const rel = mulT(k.Rg, q.Rg), ang = Math.hypot(...logSO3(rel)); if (ang < 10 * D2R || ang > 34 * D2R) continue;
      const pair = []; for (const o of q.obs) { const m = at.get(o.pt); if (m) pair.push(o, m); }
      if (pair.length < 44) continue;
      const r1 = new Float64Array(3), r2 = new Float64Array(3), f0 = this.f, costs = [];
      for (const s of LENS) {
        this.f = f0 * s; const C = []; const M = [0, 0, 0, 0, 0, 0];
        for (let e = 0; e < pair.length; e += 2) {
          this.ray(pair[e].u, pair[e].v, q.Rg, r1); this.ray(pair[e + 1].u, pair[e + 1].v, k.Rg, r2);
          const a = Math.hypot(...r1), b = Math.hypot(...r2), x = (r1[1] * r2[2] - r1[2] * r2[1]) / a / b, y = (r1[2] * r2[0] - r1[0] * r2[2]) / a / b, z = (r1[0] * r2[1] - r1[1] * r2[0]) / a / b;
          C.push([x, y, z]); M[0] += x * x; M[1] += x * y; M[2] += x * z; M[3] += y * y; M[4] += y * z; M[5] += z * z;
        }
        const t = smallestEig(M); let c = 0; const sg = .8 / this.f;
        for (const [x, y, z] of C) { const e = (x * t[0] + y * t[1] + z * t[2]) / sg; c += Math.min(6, e * e); }
        costs.push(c / C.length);
      }
      this.f = f0; for (let c = 0; c < LENS.length; c++) L.cost[c] += costs[c]; L.n++; used++;
    }
  }
  /**
   * A lente, agora com a distância de cada ponto medida pela IA. O giro move todos os pontos por igual e o passo
   * move mais os de perto: sabendo quem está perto, sobra um só foco que explica duas fotos com o giro do sensor.
   */
  #lensByDepth(s, rho) {
    const seen = new Map(), { cx, cy } = this; s.pts.forEach((pt, j) => { if (rho[j] > 0 && s.uv[j * 2]) seen.set(pt.id, [s.uv[j * 2] - cx, cy - s.uv[j * 2 + 1], rho[j]]); });
    const G = this.glass ??= { cost: new Float64Array(FOCI.length), n: 0, past: [], f: this.f }, B = { Rg: s.Rg, seen }; if (G.w !== this.w) { G.w = this.w; G.past = []; }
    for (const A of G.past) {
      const ang = Math.hypot(...logSO3(mulT(B.Rg, A.Rg))); if (ang < 7 * D2R || ang > 32 * D2R) continue;
      const pair = []; for (const [id, a] of A.seen) { const b = seen.get(id); if (b) pair.push([a, b]); } if (pair.length < 14) continue;
      const cost = FOCI.map(k => (pairCost(pair, A.Rg, B.Rg, G.f * k, 0) + pairCost(pair, B.Rg, A.Rg, G.f * k, 1)) / 2), low = Math.min(...cost); if (low > 3.2) continue;
      for (let i = 0; i < cost.length; i++) G.cost[i] += (cost[i] - low) * Math.min(3, pair.length / 20); G.n++;
    }
    G.past.push(B); if (G.past.length > 9) G.past.shift();
  }
  /** Foco real ÷ foco em uso pela medida com profundidade, e a certeza (0 a 1). */
  get focalByDepth() {
    const G = this.glass; if (!G || G.n < 5) return null; let b = 0; for (let i = 1; i < FOCI.length; i++) if (G.cost[i] < G.cost[b]) b = i;
    if (!b || b === FOCI.length - 1) return { k: FOCI[b], sure: 0, n: G.n, edge: true };
    const l = G.cost[b - 1], c = G.cost[b], r = G.cost[b + 1], curve = l + r - 2 * c, at = FOCI[b] + (curve > 0 ? .02 * .5 * (l - r) / curve : 0), a = Math.max(0, b - 2), z = Math.min(FOCI.length - 1, b + 2);
    return { k: at * G.f / this.f, sure: Math.min(1, (Math.min(G.cost[a], G.cost[z]) - c) / 6), n: G.n };
  }
  /** Foco real ÷ foco assumido, ou 0 enquanto não houver certeza. */
  get focalEstimate() {
    const { cost, n } = this.lens; if (n < 36) return 0;
    let b = 0; for (let i = 1; i < cost.length; i++) if (cost[i] < cost[b]) b = i;
    if (!b || b === cost.length - 1) return 0;
    const l = cost[b - 1], c = cost[b], r = cost[b + 1], curve = l + r - 2 * c;
    return curve > 0 ? LENS[b] + .01 * .5 * (l - r) / curve : LENS[b];
  }

  /* ---- quadros-chave e ajuste conjunto ---- */
  #needKeyframe(good) {
    const k = this.kfs.at(-1); if (!k) return true;
    const gap = this.t - (k.t ?? -9); if (gap < .19 || this.frame - k.frame < 2) return false;      // em segundos: com poucos quadros por segundo, contar quadros deixava faltar pontos
    let best = 1e9;
    for (const q of this.kfs) { const d = Math.hypot(q.p[0] - this.p[0], q.p[1] - this.p[1], q.p[2] - this.p[2]), a = Math.hypot(...logSO3(mulT(q.R, this.R))); best = Math.min(best, d / .24 + a / (20 * D2R)); }
    return best > 1 || (good.length < 55 && gap > .4 && best > .3);
  }
  #keyframe(good, R, Rp, speed = 0) {
    const kf = { id: this.kfs.length ? this.kfs.at(-1).id + 1 : 1, frame: this.frame, t: this.t, p: Float64Array.from(this.p), R: Float64Array.from(R), Rg: Float64Array.from(Rp), sg: (.22 + speed * .7) * D2R, speed, obs: good.map(({ pt, u, v }) => ({ pt, u, v })), thumb: this.#thumb(this.pyr[2]) };
    for (const { pt } of good) pt.kf++;
    this.kfs.push(kf); this.newKf = kf.id; this.#measureLens(kf);
    if (this.kfs.length > 90) this.#dropKeyframe();
    if (this.kfs.length < 3) return;
    if (this.sliced) this.owe = true; else { const t0 = now(); this.adjust(); this.stats.ba = now() - t0; }
  }
  /**
   * Arruma o mapa aos poucos, por até ms milissegundos. Feito de uma vez, o ajuste deixava um buraco de 0,2 s sem imagem
   * bem na hora de levantar o celular, e a posição escapava. Devolve true enquanto houver o que fazer.
   */
  work(ms) {
    if (!this.job) { if (!this.owe) return false; this.owe = false; this.job = this.#bundle({}); this.jobK = this.kfs.at(-1); this.jobP = Float64Array.from(this.jobK.p); }
    this.until = now() + ms; if (!this.job.next().done) return true;
    this.job = null; for (let i = 0; i < 3; i++) this.p[i] += this.jobK.p[i] - this.jobP[i];
    return !!this.owe;
  }
  /** Termina já o ajuste em andamento: o que vem a seguir mexe no mapa inteiro. */
  finish() { while (this.job) this.work(1e9); }
  /** Mapa cheio: sai o quadro-chave mais redundante (o mais perto de outro). */
  #dropKeyframe() {
    let bi = 1, best = 1e9;
    for (let i = 1; i < this.kfs.length - 12; i++) for (let j = 0; j < this.kfs.length; j++) {
      if (i === j) continue; const a = this.kfs[i], b = this.kfs[j];
      const d = Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1], a.p[2] - b.p[2]) / .2 + Math.hypot(...logSO3(mulT(a.R, b.R))) / .3; if (d < best) { best = d; bi = i; }
    }
    this.kfs.splice(bi, 1);
  }
  /**
   * Ajuste conjunto: os quadros-chave recentes e os que veem os mesmos pontos se movem com os pontos.
   * Os demais quadros que veem esses pontos entram fixos e seguram a escala.
   */
  adjust(o = {}) { this.until = Infinity; for (const _ of this.#bundle(o)); }
  *#bundle({ windowSize = 5, iters = 3, maxPoints = 240 }) {
    const kfs = this.kfs, last = kfs.at(-1), stamp = this._stamp = (this._stamp || 0) + 1;
    for (const o of last.obs) o.pt.mark = stamp;
    const free = [last];
    const linked = []; for (let i = kfs.length - 2; i > 0; i--) { const k = kfs[i]; let n = 0; for (const o of k.obs) if (o.pt.mark === stamp) n++; if (n > 14) linked.push([k, n + (i > kfs.length - 4 ? 1e3 : 0)]); }
    linked.sort((x, y) => y[1] - x[1]); for (const [k] of linked) if (free.length < windowSize) free.push(k);
    if (last === kfs[0]) return;
    for (const k of kfs) k.slot = -1; free.forEach((k, i) => { k.slot = i; });
    // Observações por ponto. Além das livres, no máximo 5 quadros fixos por ponto já prendem bem a escala.
    const pts = []; for (const k of free) for (const o of k.obs) { const pt = o.pt; if (pt.bad) continue; if (pt.ba !== stamp) { pt.ba = stamp; pt.ob = []; pt.fx = 0; pts.push(pt); } pt.ob.push(k, o); }
    let fixed = 0;
    for (const k of kfs) if (k.slot < 0) for (const o of k.obs) { const pt = o.pt; if (pt.ba === stamp && pt.fx < 5) { pt.fx++; pt.ob.push(k, o); fixed++; } }
    const list = pts.filter(pt => pt.ob.length > 2).sort((x, y) => y.ob.length - x.ob.length).slice(0, maxPoints);
    if (list.length < 12) return;
    for (const pt of list) pt.held = true;                 // enquanto isso, só o ajuste mexe na distância destes pontos
    const n = free.length * 6, F = free.length, f = this.f, q = new Float64Array(3), s2 = PX_SIGMA * PX_SIGMA;
    const H = new Float64Array(n * n), b = new Float64Array(n), N = list.length;
    const I = new Float64Array(N * 6), g = new Float64Array(N * 3), W = new Float64Array(N * F * 18), has = new Uint8Array(N * F), Y = new Float64Array(18);
    const cost = () => {
      let s = 0;
      for (const pt of list) {
        const l = pt.ob;
        for (let e = 0; e < l.length; e += 2) { const k = l[e], o = l[e + 1]; if (!this.project(pt.X, k.R, k.p, q)) { s += 16; continue; } const du = o.u - q[0], dv = o.v - q[1], m = Math.sqrt(du * du + dv * dv) / PX_SIGMA; s += m < 2 ? m * m : 4 * m - 4; }
        if (pt.floor) { const e = pt.X[1] / .02; s += e * e < 9 ? e * e : 9; }
      }
      return s;
    };
    let lambda = 1e-3, c0 = cost();
    for (let it = 0; it < iters; it++) {
      H.fill(0); b.fill(0); W.fill(0); has.fill(0);
      for (let t = 0; t < N; t++) {
        if (!(t & 7) && now() > this.until) yield;
        const pt = list[t], X = pt.X, l = pt.ob; let V0 = 0, V1 = 0, V2 = 0, V3 = 0, V4 = 0, V5 = 0, g0 = 0, g1 = 0, g2 = 0;
        for (let e = 0; e < l.length; e += 2) {
          const k = l[e], o = l[e + 1], R = k.R, p = k.p, i = k.slot; if (!this.project(X, R, p, q)) continue;
          const z = q[2], x = (q[0] - this.cx) / f, y = -(q[1] - this.cy) / f, ru = o.u - q[0], rv = o.v - q[1], m = Math.sqrt(ru * ru + rv * rv) / PX_SIGMA; if (m > 14) continue;
          const w = (m < 2 ? 1 : 2 / m) / s2, ax = f / z, az = f * x / z, by = -f / z, bz = -f * y / z;
          const ux = ax * R[0] + az * R[2], uy = ax * R[3] + az * R[5], uz = ax * R[6] + az * R[8], vx = by * R[1] + bz * R[2], vy = by * R[4] + bz * R[5], vz = by * R[7] + bz * R[8];
          V0 += w * (ux * ux + vx * vx); V1 += w * (ux * uy + vx * vy); V2 += w * (ux * uz + vx * vz); V3 += w * (uy * uy + vy * vy); V4 += w * (uy * uz + vy * vz); V5 += w * (uz * uz + vz * vz);
          g0 += w * (ux * ru + vx * rv); g1 += w * (uy * ru + vy * rv); g2 += w * (uz * ru + vz * rv);
          if (i < 0) continue;
          const dx = X[0] - p[0], dy = X[1] - p[1], dz = X[2] - p[2], Ju = J1, Jv = J2, M = (t * F + i) * 18;
          Ju[0] = -ux; Ju[1] = -uy; Ju[2] = -uz; Ju[3] = uy * dz - uz * dy; Ju[4] = uz * dx - ux * dz; Ju[5] = ux * dy - uy * dx;
          Jv[0] = -vx; Jv[1] = -vy; Jv[2] = -vz; Jv[3] = vy * dz - vz * dy; Jv[4] = vz * dx - vx * dz; Jv[5] = vx * dy - vy * dx;
          has[t * F + i] = 1;
          for (let r = 0; r < 6; r++) {
            const wu = w * Ju[r], wv = w * Jv[r], o0 = (i * 6 + r) * n + i * 6;
            b[i * 6 + r] += wu * ru + wv * rv;
            for (let c = 0; c < 6; c++) H[o0 + c] += wu * Ju[c] + wv * Jv[c];
            W[M + r * 3] += wu * ux + wv * vx; W[M + r * 3 + 1] += wu * uy + wv * vy; W[M + r * 3 + 2] += wu * uz + wv * vz;
          }
        }
        if (pt.floor) { const e = X[1], k = (Math.abs(e) > .06 ? .06 / Math.abs(e) : 1) / 4e-4; V3 += k; g1 -= k * e; }
        // Pontos recentes ainda valem pelo palpite inicial: segura a escala no começo.
        const ww = (pt.mature ? 4 : 1 / Math.max(1e-4, pt.var / pt.rho ** 4)) * .25; V0 += ww; V3 += ww; V5 += ww;
        const d0 = V0 * (1 + lambda) + 1e-6, d1 = V3 * (1 + lambda) + 1e-6, d2 = V5 * (1 + lambda) + 1e-6;
        const A = d1 * d2 - V4 * V4, B = V2 * V4 - V1 * d2, C = V1 * V4 - d1 * V2, det = d0 * A + V1 * B + V2 * C, u = t * 6, h = t * 3;
        g[h] = g0; g[h + 1] = g1; g[h + 2] = g2;
        if (!(det > 1e-18)) { I.fill(0, u, u + 6); for (let i = 0; i < F; i++) has[t * F + i] = 0; continue; }
        const i0 = I[u] = A / det, i1 = I[u + 1] = B / det, i2 = I[u + 2] = C / det, i3 = I[u + 3] = (d0 * d2 - V2 * V2) / det, i4 = I[u + 4] = (V1 * V2 - d0 * V4) / det, i5 = I[u + 5] = (d0 * d1 - V1 * V1) / det;
        const e0 = i0 * g0 + i1 * g1 + i2 * g2, e1 = i1 * g0 + i3 * g1 + i4 * g2, e2 = i2 * g0 + i4 * g1 + i5 * g2;
        for (let i = 0; i < F; i++) {
          if (!has[t * F + i]) continue;
          const M = (t * F + i) * 18;
          for (let r = 0; r < 6; r++) { const a0 = W[M + r * 3], a1 = W[M + r * 3 + 1], a2 = W[M + r * 3 + 2]; Y[r * 3] = a0 * i0 + a1 * i1 + a2 * i2; Y[r * 3 + 1] = a0 * i1 + a1 * i3 + a2 * i4; Y[r * 3 + 2] = a0 * i2 + a1 * i4 + a2 * i5; b[i * 6 + r] -= a0 * e0 + a1 * e1 + a2 * e2; }
          for (let j = 0; j <= i; j++) {
            if (!has[t * F + j]) continue; const Q = (t * F + j) * 18;
            for (let r = 0; r < 6; r++) { const o = (i * 6 + r) * n + j * 6, y0 = Y[r * 3], y1 = Y[r * 3 + 1], y2 = Y[r * 3 + 2]; for (let c = 0; c < 6; c++) H[o + c] -= y0 * W[Q + c * 3] + y1 * W[Q + c * 3 + 1] + y2 * W[Q + c * 3 + 2]; }
          }
        }
      }
      for (let i = 0; i < F; i++) {
        // O giroscópio é confiável na inclinação e bom no rumo.
        const k = free[i], d = logSO3(mulT(k.R, k.Rg)), wr = 1 / (k.sg * k.sg);
        for (let r = 0; r < 3; r++) { const o = i * 6 + 3 + r; H[o * n + o] += wr; b[o] -= wr * d[r]; }
        if (fixed < 20) for (let r = 0; r < 3; r++) { const o = i * 6 + r; H[o * n + o] += 40; }
        for (let r = 0; r < 6; r++) { const o = i * 6 + r; H[o * n + o] = H[o * n + o] * (1 + lambda) + 1e-6; }
      }
      if (!cholSolve(H, b, n)) { lambda *= 10; continue; }
      const oldP = free.map(k => [Float64Array.from(k.p), k.R]), oldX = new Float64Array(N * 3);
      free.forEach((k, i) => { const o = i * 6; for (let r = 0; r < 3; r++) k.p[r] += b[o + r]; k.R = mul(expSO3(b[o + 3], b[o + 4], b[o + 5]), k.R); });
      for (let t = 0; t < N; t++) {
        const X = list[t].X, h = t * 3, u = t * 6; let e0 = g[h], e1 = g[h + 1], e2 = g[h + 2]; oldX[h] = X[0]; oldX[h + 1] = X[1]; oldX[h + 2] = X[2];
        for (let i = 0; i < F; i++) if (has[t * F + i]) { const M = (t * F + i) * 18; for (let r = 0; r < 6; r++) { const s = b[i * 6 + r]; e0 -= W[M + r * 3] * s; e1 -= W[M + r * 3 + 1] * s; e2 -= W[M + r * 3 + 2] * s; } }
        X[0] += I[u] * e0 + I[u + 1] * e1 + I[u + 2] * e2; X[1] += I[u + 1] * e0 + I[u + 3] * e1 + I[u + 4] * e2; X[2] += I[u + 2] * e0 + I[u + 4] * e1 + I[u + 5] * e2;
      }
      const c1 = cost(); if (now() > this.until) yield;
      if (c1 < c0) { const gain = (c0 - c1) / c0; c0 = c1; lambda = Math.max(1e-6, lambda * .2); if (gain < .004) break; }
      else { free.forEach((k, i) => { k.p.set(oldP[i][0]); k.R = oldP[i][1]; }); for (let t = 0; t < N; t++) list[t].X.set(oldX.subarray(t * 3, t * 3 + 3)); lambda *= 8; }
    }
    // Descarta observações incoerentes e reescreve a forma inversa dos pontos que ainda amadurecem.
    let dropped = false, turn_ = 0;
    for (const pt of list) {
      if (!(++turn_ & 15) && now() > this.until) yield;
      pt.held = false;
      const l = pt.ob, m = l.length / 2; let bad = 0;
      for (let e = 0; e < l.length; e += 2) if (!this.project(pt.X, l[e].R, l[e].p, q) || Math.hypot(l[e + 1].u - q[0], l[e + 1].v - q[1]) > 3.2) { l[e + 1].drop = true; bad++; dropped = true; }
      if (bad > m * .5) { pt.bad = true; continue; }
      const v0 = pt.X[0] - pt.a[0], v1 = pt.X[1] - pt.a[1], v2 = pt.X[2] - pt.a[2], nn = pt.n[0] ** 2 + pt.n[1] ** 2 + pt.n[2] ** 2, z = (v0 * pt.n[0] + v1 * pt.n[1] + v2 * pt.n[2]) / nn;
      if (z > .05) { pt.rho = 1 / z; pt.n[0] = v0 / z; pt.n[1] = v1 / z; pt.n[2] = v2 / z; }
      if (m - bad >= 4 && pt.obs > 8) { const s = this.#spread(pt, l); if (s < .06) { pt.mature = true; pt.sx = Math.min(pt.sx, Math.max(.002, s * .5)); } }
      if (!pt.floor && pt.mature && Math.abs(pt.X[1]) < .035 && m > 3 && this.floorSeen) pt.floor = true;
      pt.ob = null;
    }
    if (dropped) for (const k of kfs) if (k.obs.some(o => o.drop || o.pt.bad)) k.obs = k.obs.filter(o => !o.drop && !o.pt.bad);
    // O quadro atual acompanha o último quadro-chave.
    if (!this.sliced && last.frame === this.frame) { this.p.set(last.p); this.R = last.R; }
  }
  /** Erro esperado de profundidade pelo ângulo entre as vistas, em metros. */
  #spread(pt, l) {
    let best = 0; const X = pt.X;
    for (let i = 0; i < l.length; i += 2) for (let j = i + 2; j < l.length; j += 2) {
      const a = l[i].p, b = l[j].p, ax = X[0] - a[0], ay = X[1] - a[1], az = X[2] - a[2], bx = X[0] - b[0], by = X[1] - b[1], bz = X[2] - b[2];
      const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx; best = Math.max(best, Math.hypot(cx, cy, cz) / (Math.hypot(ax, ay, az) * Math.hypot(bx, by, bz) + 1e-9));
    }
    const z = 1 / pt.rho; return best > 1e-4 ? z * PX_SIGMA / this.f / best / Math.sqrt(l.length / 4) : 9;
  }

  /* ---- relocalização ---- */
  #thumb(L) {
    const W = 20, H = Math.round(20 * L.h / L.w), o = new Float32Array(W * H), n = new Float32Array(W * H);
    for (let y = 0; y < L.h; y++) for (let x = 0; x < L.w; x++) { const i = Math.min(H - 1, y * H / L.h | 0) * W + (x * W / L.w | 0); o[i] += L.d[y * L.w + x]; n[i]++; }
    let m = 0, s = 0; for (let i = 0; i < o.length; i++) { o[i] /= n[i] || 1; m += o[i]; } m /= o.length;
    for (let i = 0; i < o.length; i++) { o[i] -= m; s += o[i] * o[i]; } s = Math.sqrt(s) || 1; for (let i = 0; i < o.length; i++) o[i] /= s;
    return o;
  }
  /** freeYaw: o rumo do sensor não vale (mapa salvo de outra sessão); usa o do quadro-chave. */
  #relocalize(pyr, Rp, Rg) {
    const th = this.#thumb(pyr[2]), cand = [];
    for (const k of this.kfs) {
      if (k.obs.length < 14) continue;
      let R = Rp;
      if (this.freeYaw) { const d = yawOf(k.R) - yawOf(Rp); R = mul(expSO3(0, d, 0), Rp); }
      const ang = Math.hypot(...logSO3(mulT(k.R, R))); if (ang > 26 * D2R) continue;
      let s = 0; if (k.thumb?.length === th.length) for (let i = 0; i < th.length; i++) s += th[i] * k.thumb[i];
      cand.push({ k, R, s: s - ang * .9 - (this.freeYaw ? 0 : Math.min(.4, Math.hypot(k.p[0] - this.p[0], k.p[2] - this.p[2]) * .08)) });
    }
    cand.sort((a, b) => b.s - a.s);
    // Os dois mais parecidos entram sempre; os outros se revezam, para nenhum lugar ficar de fora.
    const out = new Float64Array(4), rest = Math.max(1, Math.min(cand.length, 24) - 2), turn = this._rl = ((this._rl ?? -2) + 2) % rest;
    const pick = [...cand.slice(0, 2), ...cand.slice(2 + turn, 4 + turn)];
    for (const { k, R } of pick) {
      let p = k.p, Rc = R, sol = null;
      for (let pass = 0; pass < 2; pass++) {
        const obs = [], vis = this.#visible(Rc, p).filter(x => x.pt.mature).slice(0, pass ? 130 : 60);
        for (const { pt } of vis) if (this.#find(pt, pyr, Rc, p, pass ? 2 : 7, out)) obs.push({ pt, u: out[0], v: out[1], z: out[2] });
        if (obs.length < 12) { sol = null; break; }
        sol = this.#consensus(obs, Rc, p) && this.#solve(obs.filter(o => o.ok), Rc, this._cp, { sr: (this.freeYaw ? 8 : 2.5) * D2R, sp: 1.5, iters: 12, wide: true });
        if (!sol || sol.inliers < (pass ? 18 : 10)) { sol = null; break; }
        p = sol.p; Rc = sol.R;
      }
      if (!sol) continue;
      this.p.set(sol.p); this.R = sol.R; this.v.fill(0); this.state = 'ok'; this.lost = 0; this.good = 0; this.freeYaw = false; this._rl = undefined;
      this.corr = mulT(sol.R, Rg); this.recovered = (this.recovered || 0) + 1;
      return;
    }
  }
  /** Maioria por amostragem: com o giro conhecido, dois pontos bastam para a posição. */
  #consensus(obs, R, p0) {
    const rays = obs.map(o => { const r = this.ray(o.u, o.v, R); const l = Math.hypot(r[0], r[1], r[2]); return [r[0] / l, r[1] / l, r[2] / l]; });
    let best = 0, bp = null; const q = new Float64Array(3);
    for (let it = 0; it < 90; it++) {
      const i = Math.random() * obs.length | 0, j = Math.random() * obs.length | 0; if (i === j) continue;
      const H = new Float64Array(9), b = new Float64Array(3);
      for (const e of [i, j]) { const r = rays[e], X = obs[e].pt.X; for (let a = 0; a < 3; a++) for (let c = 0; c < 3; c++) { const m = (a === c ? 1 : 0) - r[a] * r[c]; H[a * 3 + c] += m; b[a] += m * X[c]; } }
      for (let a = 0; a < 3; a++) H[a * 4] += 1e-6;
      if (!cholSolve(H, b, 3) || Math.hypot(b[0] - p0[0], b[1] - p0[1], b[2] - p0[2]) > 2.2) continue;
      let n = 0; for (const o of obs) if (this.project(o.pt.X, R, b, q) && Math.hypot(q[0] - o.u, q[1] - o.v) < 11) n++;
      if (n > best) { best = n; bp = b; }
    }
    if (best < 9 || best < obs.length * .3) return false;
    for (const o of obs) o.ok = this.project(o.pt.X, R, bp, q) && Math.hypot(q[0] - o.u, q[1] - o.v) < 13;
    this._cp = bp; return true;
  }

  /** Muda a escala do mapa inteiro em torno do chão (usado quando a medida do chão chega depois). */
  rescale(s) {
    const e = pt => { for (let k = 0; k < 3; k++) { pt.X[k] *= s; pt.a[k] *= s; } pt.rho /= s; pt.var /= s * s; pt.sx *= s; for (let k = 0; k < 3; k++) pt.ref.p[k] *= s; };
    this.points.forEach(e); for (const k of this.kfs) for (let i = 0; i < 3; i++) k.p[i] *= s; for (let i = 0; i < 3; i++) { this.p[i] *= s; this.v[i] *= s; }
  }

  /** O iPhone virou: a imagem trocou de lado. As medidas antigas continuam valendo em relação ao centro. */
  resize(w, h) {
    if (w === this.w && h === this.h) return;
    this.finish();
    const du = (w - this.w) / 2, dv = (h - this.h) / 2, f = this.f; Object.assign(this, { w, h, cx: (w - 1) / 2, cy: (h - 1) / 2, f, pyr: null });
    for (const pt of this.points) { pt.ref.u += du; pt.ref.v += dv; }
    for (const k of this.kfs) { k.thumb = null; for (const o of k.obs) { o.u += du; o.v += dv; } }
  }

  /** Só o essencial do mapa, para reconhecer a sala em outro dia. */
  save() {
    this.finish();
    this.bridge = false; this.deep = null;
    const pts = this.points.filter(p => p.mature && !p.bad && p.kf > 1).sort((a, b) => b.obs - a.obs).slice(0, 1600), id = new Map(pts.map((p, i) => [p, i])), n = pts.length, G = REF * REF * LEVELS;
    const img = new Uint8Array(n * G), num = new Float64Array(n * 22), kn = [];
    pts.forEach((p, i) => { p.ref.d.forEach((d, l) => img.set(d, i * G + l * REF * REF)); num.set([...p.X, ...p.a, p.sx, p.floor ? 1 : 0, p.score, ...p.ref.R, p.ref.u, p.ref.v], i * 22); });
    const rp = new Float64Array(n * 3); pts.forEach((p, i) => rp.set(p.ref.p, i * 3));
    for (const k of this.kfs) { const obs = k.obs.filter(o => id.has(o.pt)); if (obs.length > 13) kn.push({ p: k.p, R: k.R, Rg: k.Rg, sg: k.sg, thumb: k.thumb, o: Float32Array.from(obs.flatMap(o => [id.get(o.pt), o.u, o.v])) }); }
    return { v: 1, w: this.w, h: this.h, f: this.f, height: this.height, n, img, num, rp, kn };
  }
  /** Abre um mapa salvo. O rumo do sensor muda a cada sessão, então a primeira localização o descobre. */
  static load(m) {
    const t = new Tracker(m), G = REF * REF * LEVELS;
    for (let i = 0; i < m.n; i++) {
      const d = m.num.subarray(i * 22, i * 22 + 22), X = Float64Array.from(d.subarray(0, 3)), a = Float64Array.from(d.subarray(3, 6));
      const nz = [X[0] - a[0], X[1] - a[1], X[2] - a[2]], z = Math.max(.2, Math.hypot(...nz));
      t.points.push({ id: t.nextId++, a, n: Float64Array.from(nz, v => v / z), rho: 1 / z, var: 1e-6, X, obs: 30, miss: 0, mature: true, sx: d[6], floor: !!d[7], seen: 0, born: 0, score: d[8], kf: 3,
        ref: { d: Array.from({ length: LEVELS }, (_, l) => m.img.slice(i * G + l * REF * REF, i * G + (l + 1) * REF * REF)), R: Float64Array.from(d.subarray(9, 18)), p: Float64Array.from(m.rp.subarray(i * 3, i * 3 + 3)), u: d[18], v: d[19] } });
    }
    for (const k of m.kn) { const obs = []; for (let i = 0; i < k.o.length; i += 3) obs.push({ pt: t.points[k.o[i]], u: k.o[i + 1], v: k.o[i + 2] }); t.kfs.push({ id: t.kfs.length + 1, frame: -1000, p: k.p, R: k.R, Rg: k.Rg, sg: k.sg, speed: 9, obs, thumb: k.thumb }); }
    t.state = 'lost'; t.freeYaw = true; t.floorSeen = true; if (t.kfs.length) t.p.set(t.kfs[0].p);
    return t;
  }

  /** Pontos firmes visíveis agora: [u, v, 1/profundidade, erro relativo]… para alinhar a profundidade da IA. */
  anchors(R = this.R, p = this.p) {
    const o = new Float64Array(3), out = [];
    for (const pt of this.points) if (pt.mature && pt.seen >= this.frame - 3 && this.project(pt.X, R, p, o)) out.push(o[0], o[1], 1 / o[2], Math.min(.5, pt.sx / o[2]));
    return Float32Array.from(out);
  }

  /* ---- distâncias medidas de fora (IA de profundidade) ---- */
  /**
   * Com uma câmera só, a escala escorrega: cada ponto novo herda o erro dos vizinhos. No escaneamento a IA
   * mede cada foto pelo chão e pela sala já montada; estas duas funções trazem essa medida de volta.
   * probe: guarda os pontos vistos agora e devolve [u, v]…; measure: recebe 1/distância de cada um (0: não sei).
   */
  probe(tag) {
    this.bridge = true;
    const o = new Float64Array(3), pts = [], out = [], uv = [];
    for (const pt of this.points) if (!pt.bad && pt.seen >= this.frame - 1 && this.project(pt.X, this.R, this.p, o) && o[0] > 1 && o[1] > 1 && o[0] < this.w - 2 && o[1] < this.h - 2) { pts.push(pt); out.push(o[0], o[1]); const now = pt.seen === this.frame; uv.push(now ? pt.mu : 0, now ? pt.mv : 0); }
    (this.marks ??= new Map()).set(tag, this.frame); (this.shots ??= []).push({ tag, pts, uv, Rg: this._Rg, frame: this.frame, R: Float64Array.from(this.R), p: Float64Array.from(this.p), kf: this.kfs.at(-1)?.id }); if (this.shots.length > 4) this.shots.shift();
    return Float32Array.from(out);
  }
  measure(tag, rho, sure = 1, grid = null) {
    const i = (this.shots ||= []).findIndex(s => s.tag === tag); if (i < 0 || this.state !== 'ok') return 0;
    const s = this.shots[i], c = s.p, o = new Float64Array(3), all = []; this.shots.splice(0, i + 1); this.#lensByDepth(s, rho);
    s.pts.forEach((pt, j) => { if (pt.bad || !(rho[j] > 0) || !this.project(pt.X, s.R, c, o)) return; all.push([Math.log(1 / rho[j] / o[2]), pt, rho[j], (pt.mature ? 1 : .35) * (pt.floor ? 1.5 : 1)]); });
    if (all.length < 8 && !(grid && this.lost)) return 0;
    if (grid) this.deep = { ...grid, R: s.R, p: s.p, w: this.w, h: this.h, t: this.t };
    if (all.length < 8) return 0;
    // Quanto a vizinhança inteira escorregou: mediana com peso dos pontos firmes.
    all.sort((a, b) => a[0] - b[0]); let sum = 0, acc = 0, m = 0; for (const a of all) sum += a[3]; for (const a of all) { acc += a[3]; if (acc >= sum / 2) { m = a[0]; break; } }
    let near = 0; for (const a of all) if (Math.abs(a[0] - m) < .14) near += a[3];
    if (near > sum * .6 && Math.abs(m) < .1 && this.t - (this.bridgeT ?? 0) > .8) this.agreed = true;
    if (near > sum * .45 && Math.abs(m) > .008) this.#stretch(s, Math.exp(Math.max(-.35, Math.min(.35, m)) * SCALE_GAIN * sure)); else if (near <= sum * .45) {
      // Os pontos não concordam nem entre si. Se acabaram de nascer, vale a distância da IA.
      if (!(this.bridgeT !== undefined && this.t - this.bridgeT < 5)) { this.deep = null; return 0; }
      for (const [, pt, r] of all) if (this.project(pt.X, s.R, c, o)) { pt.rho *= r * o[2]; pt.var = Math.max(pt.var, (pt.rho * .12) ** 2); pt.mature = false; this.#place(pt); }
      return m;
    }
    // Pontos ainda sem distância firme recebem a da IA, com o erro típico dela.
    for (const [, pt, r] of all) {
      if (pt.mature || pt.bad || !this.project(pt.X, s.R, c, o)) continue;
      const k = r * o[2], want = pt.rho * k, v = (want * .1 / sure) ** 2, g = pt.var / (pt.var + v);
      if (Math.abs(Math.log(k)) > .9) continue; pt.rho += g * (want - pt.rho); pt.var *= 1 - g; pt.ai = true; this.#place(pt);
    }
    return m;
  }
  /** Distância de um ponto novo segundo a última foto medida pela IA, ou null. */
  #deepAt(p, r, z0) {
    const D = this.deep; if (!D || this.t - D.t > 4 || D.w !== this.w) return null;
    const o = this._o5 ??= new Float64Array(3), X = this._x5 ??= new Float64Array(3); let z = z0, s = .1;
    for (let i = 0; i < 4; i++) {
      for (let k = 0; k < 3; k++) X[k] = p[k] + r[k] * z;
      if (!this.project(X, D.R, D.p, o)) return null;
      const x = (o[0] + .5) / D.w * D.gw - .5, y = (o[1] + .5) / D.h * D.gh - .5; if (x < -.5 || y < -.5 || x > D.gw - .5 || y > D.gh - .5) return null;
      const x0 = Math.max(0, Math.min(D.gw - 2, Math.floor(x))), y0 = Math.max(0, Math.min(D.gh - 2, Math.floor(y))), a = Math.min(1, Math.max(0, x - x0)), b = Math.min(1, Math.max(0, y - y0)), q = y0 * D.gw + x0;
      const g = D.g, c0 = g[q], c1 = g[q + 1], c2 = g[q + D.gw], c3 = g[q + D.gw + 1], lo = Math.min(c0, c1, c2, c3); if (!(lo > 0)) return null;
      s = Math.max(c0, c1, c2, c3) / lo > 1.3 ? .28 : .1; const d = 1 / ((c0 * (1 - a) + c1 * a) * (1 - b) + (c2 * (1 - a) + c3 * a) * b), n = z * d / o[2]; if (Math.abs(n - z) < .01 * z) { z = n; break; } z = Math.max(.2, Math.min(9, n));
    }
    return { z, s };
  }
  /**
   * O escaneamento fechou a volta e corrigiu o caminho: o mapa do rastreador acompanha, trecho por trecho, para a
   * câmera continuar encaixada na sala. fixes: [{ tag, from, p, t, yaw }] (posição antiga, nova, ln da escala, rumo).
   */
  reshape(fixes) {
    const K = fixes.map(f => ({ ...f, at: this.marks?.get(f.tag) })).filter(f => f.at !== undefined).sort((a, b) => a.at - b.at); if (K.length < 2) return false;
    const pick = at => { let j = K.findIndex(k => k.at >= at); if (j < 0) j = K.length; const A = K[Math.max(0, j - 1)], B = K[Math.min(K.length - 1, j)], s = A === B || B.at === A.at ? 0 : Math.max(0, Math.min(1, (at - A.at) / (B.at - A.at))); return { A, B, s, t: A.t + (B.t - A.t) * s, yaw: A.yaw + (B.yaw - A.yaw) * s }; };
    const one = (F, X, k) => { const e = Math.exp(F.t), c = Math.cos(F.yaw), s = Math.sin(F.yaw), x = X[0] - F.from[0], y = X[1] - F.from[1], z = X[2] - F.from[2]; return [F.p[0] + e * (x * c + z * s), F.p[1] + e * y, F.p[2] + e * (z * c - x * s)][k]; };
    const move = (m, X) => { const n = [0, 1, 2].map(k => one(m.A, X, k) * (1 - m.s) + one(m.B, X, k) * m.s); X[0] = n[0]; X[1] = n[1]; X[2] = n[2]; }, spin = (m, R) => mul(expSO3(0, m.yaw, 0), R);
    for (const pt of this.points) {
      const m = pick(pt.born), k = Math.exp(m.t), c = Math.cos(m.yaw), s = Math.sin(m.yaw), n = pt.n, x = n[0], z = n[2]; move(m, pt.a); n[0] = x * c + z * s; n[2] = z * c - x * s;
      pt.rho /= k; pt.var /= k * k; pt.sx *= k; this.#place(pt); move(pick(pt.born), pt.ref.p); pt.ref.R = spin(m, pt.ref.R);
    }
    for (const f of this.kfs) { const m = pick(f.frame); move(m, f.p); f.R = spin(m, f.R); f.Rg = spin(m, f.Rg); }
    const m = pick(this.frame); move(m, this.p); this.R = spin(m, this.R); this.corr = spin(m, this.corr); this.v.fill(0); this.deep = null; this.shots = []; return true;
  }
  /** Estica ou encolhe a vizinhança em torno da câmera daquela foto: na imagem, tudo continua no mesmo lugar. */
  #stretch(s, k) {
    const c = s.p, e = (v) => { for (let i = 0; i < 3; i++) v[i] = c[i] + (v[i] - c[i]) * k; }, stamp = this._grow = (this._grow || 0) + 1;
    for (const pt of s.pts) pt.grow = stamp;
    for (const pt of this.points) {
      if (pt.grow !== stamp && pt.seen < s.frame - 8) continue; pt.grow = stamp; if (pt.floor) continue;
      e(pt.X); e(pt.a); e(pt.ref.p); pt.rho /= k; pt.var /= k * k; pt.sx *= k;
    }
    for (const f of this.kfs) { let n = 0; for (const q of f.obs) if (q.pt.grow === stamp) n++; if (f !== this.kfs[0] && n > f.obs.length * .55) e(f.p); }
    e(this.p); for (let i = 0; i < 3; i++) this.v[i] *= k;
    for (const q of this.shots) if (q !== s) e(q.p); if (this.deep && this.deep.p !== s.p) e(this.deep.p);
  }
}
const SCALE_GAIN = .7;

/** Focos testados com a ajuda da profundidade, em relação ao assumido. */
const FOCI = Array.from({ length: 25 }, (_, i) => .78 + i * .02);
/** Erro médio (em desvios) de levar os pontos da foto A para a B com o giro do sensor, na melhor translação. */
function pairCost(pair, RA, RB, f, flip) {
  const M = mulT(transpose(RB), transpose(RA)), n = pair.length, E = new Float64Array(n * 5); let t = [0, 0, 0];      // M: de A para B
  for (let i = 0; i < n; i++) { const a = pair[i][flip], b = pair[i][1 - flip], z = 1 / a[2], x = a[0] / f * z, y = a[1] / f * z; E.set([M[0] * x + M[1] * y - M[2] * z, M[3] * x + M[4] * y - M[5] * z, -(M[6] * x + M[7] * y - M[8] * z), b[0], b[1]], i * 5); }
  const res = i => { const o = i * 5, z = E[o + 2] + t[2]; if (z < .2) return 9; const ex = f * (E[o] - t[0]) / z - E[o + 3], ey = f * (E[o + 1] - t[1]) / z - E[o + 4], sg = 1 + .07 * f * Math.hypot(t[0], t[1]) / z; return Math.hypot(ex, ey) / sg; };
  for (let it = 0; it < 5; it++) {
    const H = new Float64Array(9), g = new Float64Array(3);
    for (let i = 0; i < n; i++) {
      const o = i * 5, z = E[o + 2], w = (it ? 1 / (1 + (res(i) / 1.5) ** 2) ** 2 : 1) / (z * z), u = E[o + 3], v = E[o + 4], r1 = f * E[o] - u * z, r2 = f * E[o + 1] - v * z;
      H[0] += w * f * f; H[4] += w * f * f; H[2] += w * f * u; H[5] += w * f * v; H[8] += w * (u * u + v * v); g[0] += w * f * r1; g[1] += w * f * r2; g[2] += w * (u * r1 + v * r2);
    }
    H[6] = H[2]; H[7] = H[5]; for (const k of [0, 4]) H[k] += 1e-6 * H[0] + 1e-9; H[8] += H[0] * .001;     // ir para a frente quase não acontece numa volta
    if (!cholSolve(H, g, 3)) return 9; t = Array.from(g);
  }
  let c = 0; for (let i = 0; i < n; i++) c += Math.min(6, res(i) ** 2); return c / n;
}
const transpose = R => [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]];
/** Focos testados, em relação ao assumido. */
const LENS = Array.from({ length: 25 }, (_, i) => .88 + i * .01);
const J1 = new Float64Array(6), J2 = new Float64Array(6), UP = new Float64Array([0, 1, 0]);
const now = () => performance.now();
/** Autovetor do menor autovalor de uma matriz 3×3 simétrica [xx, xy, xz, yy, yz, zz]. */
function smallestEig([a, b, c, d, e, f]) {
  const eps = 1e-9 * (a + d + f) + 1e-18, A = a + eps, D = d + eps, F = f + eps;
  const x = D * F - e * e, y = c * e - b * F, z = b * e - c * D, p = A * F - c * c, q = b * c - A * e, r = A * D - b * b;
  let v = [.4, .5, .6];
  for (let i = 0; i < 9; i++) { const u = [x * v[0] + y * v[1] + z * v[2], y * v[0] + p * v[1] + q * v[2], z * v[0] + q * v[1] + r * v[2]], l = Math.hypot(...u) || 1; v = u.map(k => k / l); }
  return v;
}
export const yawOf = R => { const x = -R[2], z = -R[8]; return Math.abs(R[5]) > .94 ? Math.atan2(-Math.sign(-R[5]) * -R[1], -Math.sign(-R[5]) * -R[7]) : Math.atan2(-x, -z); };
function sample(L, x, y) {
  x = x < 0 ? 0 : x > L.w - 1.001 ? L.w - 1.001 : x; y = y < 0 ? 0 : y > L.h - 1.001 ? L.h - 1.001 : y;
  const ix = x | 0, iy = y | 0, fx = x - ix, fy = y - iy, i = iy * L.w + ix, d = L.d;
  return (d[i] * (1 - fx) + d[i + 1] * fx) * (1 - fy) + (d[i + L.w] * (1 - fx) + d[i + L.w + 1] * fx) * fy;
}
