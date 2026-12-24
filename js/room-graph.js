/**
 * room-graph.js: fecha a volta do escaneamento.
 *
 * Cada foto herda um pouco do erro da anterior, e no fim da volta a escala e a posição já escorregaram. Mas as
 * últimas fotos veem de novo o que as primeiras viram. Aqui todas são ajustadas juntas até concordarem:
 *
 *   fotos que veem o mesmo lugar  → a mesma superfície na mesma distância
 *   chão                          → altura 0
 *   caminho do rastreador         → cada passo mantém a direção, e o tamanho acompanha a escala daquele trecho
 *
 *   pontos do rastreador         → a IA e o rastreador medem a mesma distância, cada um com a sua escala
 *
 * Incógnitas por foto: escala e deslocamento do relevo da IA, rumo, posição e escala do rastreador naquele trecho.
 * Sem DOM: roda em worker e no Node.
 */
const NV = 7, MAX_PAIRS = 11;
const TIE = 6000, STEP = [[0, .15], [1, .08], [2, .006], [6, .04]];

/** shots: [{ raw: Uint16Array (12000/z), W, H, cam: { R, p, f, cx, cy } }] na ordem em que foram tiradas. Devolve as correções, ou null. */
export function settle(shots, { rounds = 14 } = {}) {
  const n = shots.length; if (n < 8) return null;
  const V = shots.map(S => {
    const { raw, W, H, anchors = [], cam: { R, p, f, cx, cy } } = S, pts = [], tie = [], sx = W / 17, sy = H / 11, e = Math.max(1, Math.round(W / 150));
    for (let v = sy; v < H - sy * .6; v += sy) for (let u = sx; u < W - sx * .6; u += sx) {
      const x = Math.round(u), y = Math.round(v), i = y * W + x, c = raw[i] / 12000, l = raw[i - e] / 12000, r = raw[i + e] / 12000, t = raw[i - e * W] / 12000, b = raw[i + e * W] / 12000;
      if (!(c > .16) || Math.abs(l + r - 2 * c) > c * .03 || Math.abs(t + b - 2 * c) > c * .03) continue;
      const a = (x - cx) / f, q = -(y - cy) / f; pts.push([R[0] * a + R[1] * q - R[2], R[3] * a + R[4] * q - R[5], R[6] * a + R[7] * q - R[8], c, (r - l) / (2 * e), (b - t) / (2 * e), a, q]);
    }
    for (let i = 0; i < anchors.length; i += 4) { const x = Math.round(anchors[i]), y = Math.round(anchors[i + 1]); if (x < 5 || y < 5 || x > W - 6 || y > H - 6 || !(anchors[i + 2] > .1)) continue; const q = y * W + x, c = raw[q] / 12000, k = Math.max(3, e * 2), all = [c, raw[q - k] / 12000, raw[q + k] / 12000, raw[q - k * W] / 12000, raw[q + k * W] / 12000]; if (Math.min(...all) > .1 && Math.max(...all) < Math.min(...all) * 1.15) tie.push([c, Math.log(anchors[i + 2]), 1 / (1 + anchors[i + 3] * 12)]); }
    return { raw, W, H, R, f, cx, cy, p0: p, pts, tie, fwd: [-R[2], -R[5], -R[8]] };
  });
  // Pares que podem ver o mesmo lugar: vizinhos no tempo e, sobretudo, quem voltou ali depois.
  const pairs = [];
  for (let i = 0; i < n; i++) {
    const c = []; for (let j = 0; j < n; j++) if (j !== i) { const A = V[i].fwd, B = V[j].fwd, d = A[0] * B[0] + A[1] * B[1] + A[2] * B[2]; if (d > .72) c.push([j, Math.abs(i - j) < 4 ? 3 - Math.abs(i - j) * .3 : d + Math.min(1, Math.abs(i - j) / n) * .8]); }
    c.sort((a, b) => b[1] - a[1]); for (const [j] of c.slice(0, MAX_PAIRS)) pairs.push([i, j]);
  }
  const M = n * NV, x = new Float64Array(M), P = V.map(v => Float64Array.from(v.p0));       // x: escala, relevo, rumo, posição
  const H = new Float64Array(M * M), g = new Float64Array(M), J = new Float64Array(12);
  const at = (v, u, w) => { const X = u | 0, Y = w | 0, a = u - X, b = w - Y, i = Y * v.W + X, r = v.raw; return ((r[i] * (1 - a) + r[i + 1] * a) * (1 - b) + (r[i + v.W] * (1 - a) + r[i + v.W + 1] * a) * b) / 12000; };
  const add = (idx, val, k, r, w) => { for (let a = 0; a < k; a++) { const va = val[a] * w; if (!va) continue; const o = idx[a] * M; g[idx[a]] -= va * r; for (let b = 0; b < k; b++) H[o + idx[b]] += va * val[b]; } };
  const ids = new Int32Array(12); let err = 0, used = 0;
  for (let it = 0; it < rounds; it++) {
    H.fill(0); g.fill(0); err = 0; used = 0; const ker = Math.max(.035, .32 * .74 ** it), kf = Math.max(.03, .2 * .78 ** it);
    for (const [i, j] of pairs) {
      const A = V[i], B = V[j], xi = i * NV, xj = j * NV, si = Math.exp(x[xi]), ca = Math.cos(x[xi + 2]), sa = Math.sin(x[xi + 2]), cb = Math.cos(x[xj + 2]), sb = Math.sin(x[xj + 2]), R = B.R, near = Math.abs(i - j) < 4 ? 1 : 1.6;
      for (const q of A.pts) {
        const iz = q[3] + x[xi + 1]; if (iz < .1) continue; const z = si / iz, dx = (q[0] * ca + q[2] * sa) * z, dy = q[1] * z, dz = (q[2] * ca - q[0] * sa) * z;       // rumo: giro em torno de Y
        const ex = P[i][0] + dx - P[j][0], ey = P[i][1] + dy - P[j][1], ez = P[i][2] + dz - P[j][2], wx = ex * cb - ez * sb, wz = ez * cb + ex * sb;
        const cx = R[0] * wx + R[3] * ey + R[6] * wz, cy = R[1] * wx + R[4] * ey + R[7] * wz, cz = -(R[2] * wx + R[5] * ey + R[8] * wz); if (cz < .25) continue;
        const u = B.cx + B.f * cx / cz, v = B.cy - B.f * cy / cz; if (u < 3 || v < 3 || u > B.W - 5 || v > B.H - 5) continue;
        const Ij = at(B, u, v), ij = Ij + x[xj + 1]; if (Ij < .12 || ij < .1) continue; const r = Math.log(cz * ij) - x[xj]; if (Math.abs(r) > ker * 3) continue;
        const e = 3, Iu = (at(B, u + e, v) - at(B, u - e, v)) / (2 * e), Iv = (at(B, u, v + e) - at(B, u, v - e)) / (2 * e); if (Math.abs(at(B, u + e, v) + at(B, u - e, v) - 2 * Ij) > Ij * .04) continue;
        // r = ln(cz) + ln(Ij(u,v) + relevo) - escala; derivada em relação ao ponto no mundo.
        const gu = Iu / ij * B.f / cz, gv = -Iv / ij * B.f / cz, a0 = gu, a1 = gv, a2 = 1 / cz - (gu * cx + gv * cy) / cz;     // em (cx, cy, cz)
        const l0 = R[0] * a0 + R[1] * a1 - R[2] * a2, l1 = R[3] * a0 + R[4] * a1 - R[5] * a2, l2 = R[6] * a0 + R[7] * a1 - R[8] * a2, G0 = l0 * cb + l2 * sb, G1 = l1, G2 = l2 * cb - l0 * sb;
        const w = near / (1 + (r / ker) ** 2) ** 2, rad = G0 * dx + G1 * dy + G2 * dz;
        ids[0] = xi; J[0] = rad; ids[1] = xi + 1; J[1] = -rad / iz; ids[2] = xi + 2; J[2] = G0 * dz - G2 * dx; ids[3] = xi + 3; J[3] = G0; ids[4] = xi + 4; J[4] = G1; ids[5] = xi + 5; J[5] = G2;
        ids[6] = xj; J[6] = -1; ids[7] = xj + 1; J[7] = 1 / ij; ids[8] = xj + 2; J[8] = -(G0 * ez - G2 * ex); ids[9] = xj + 3; J[9] = -G0; ids[10] = xj + 4; J[10] = -G1; ids[11] = xj + 5; J[11] = -G2;
        add(ids, J, 12, r, w * 60); err += w * r * r; used += w;
      }
    }
    for (let i = 0; i < n; i++) {
      const A = V[i], xi = i * NV, si = Math.exp(x[xi]);
      // Chão: superfície virada para cima e perto da altura 0.
      for (const q of A.pts) {
        if (q[1] > -.12) continue; const iz = q[3] + x[xi + 1]; if (iz < .1) continue; const r = Math.log(si / iz * -q[1] / P[i][1]); if (Math.abs(r) > kf * 2.5) continue;
        const n0 = q[4] * A.f / si, n1 = -q[5] * A.f / si, n2 = (iz - q[4] * A.f * q[6] + q[5] * A.f * q[7]) / si, up = Math.abs(n0 * A.R[3] + n1 * A.R[4] - n2 * A.R[5]) / Math.hypot(n0, n1, n2); if (up < .93) continue;
        ids[0] = xi; J[0] = 1; ids[1] = xi + 1; J[1] = -1 / iz; ids[2] = xi + 4; J[2] = -1 / P[i][1]; add(ids, J, 3, r, 120 / (1 + (r / kf) ** 2) ** 2);
      }
      // Pontos do rastreador: mesma distância nas duas medidas.
      const wt = TIE / Math.max(12, A.tie.length); for (const [c, la, w0] of A.tie) { const iz = c + x[xi + 1]; if (iz < .1) continue; const r = Math.log(iz) - x[xi] - la + x[xi + 6], k2 = Math.max(.05, ker); if (Math.abs(r) > k2 * 3) continue; ids[0] = xi; J[0] = -1; ids[1] = xi + 1; J[1] = 1 / iz; ids[2] = xi + 6; J[2] = 1; add(ids, J, 3, r, w0 * wt / (1 + (r / k2) ** 2) ** 2); }
      const hold = i < 3 ? 1 : 0, one = (k, v, s) => { H[(xi + k) * (M + 1)] += 1 / (s * s); g[xi + k] -= v / (s * s); };
      one(0, x[xi], hold ? .01 : 1.2); one(1, x[xi + 1], hold ? .01 : .12); one(6, x[xi + 6], hold ? .01 : 1); one(2, x[xi + 2], hold ? .001 : .035);
      for (let k = 0; k < 3; k++) one(3 + k, P[i][k] - V[i].p0[k], hold ? .004 : k === 1 ? .035 : 3);
      if (!i) continue;
      // Caminho: o passo medido pelo rastreador, com o tamanho corrigido pela escala do trecho.
      const xh = xi - NV, s = (x[xi + 6] + x[xh + 6]) / 2, k = Math.exp(s), d = [0, 1, 2].map(c => V[i].p0[c] - V[i - 1].p0[c]), len = Math.hypot(...d), sg = .012 + .1 * len, W = 1 / (sg * sg);
      for (const c of [0, 2]) { ids[0] = xi + 3 + c; J[0] = 1; ids[1] = xh + 3 + c; J[1] = -1; ids[2] = xi + 6; J[2] = -k * d[c] / 2; ids[3] = xh + 6; J[3] = J[2]; add(ids, J, 4, P[i][c] - P[i - 1][c] - k * d[c], W); }
      for (const [c, q] of STEP) { ids[0] = xi + c; J[0] = 1; ids[1] = xh + c; J[1] = -1; add(ids, J, 2, x[xi + c] - x[xh + c], 1 / (q * q)); }
    }
    for (let k = 0; k < M; k++) H[k * (M + 1)] *= 1.001;
    if (!chol(H, g, M)) return null; let big = 0;
    for (let i = 0; i < n; i++) { const o = i * NV; x[o + 6] += Math.max(-.3, Math.min(.3, g[o + 6])); for (let k = 0; k < 3; k++) { x[o + k] += Math.max(-.3, Math.min(.3, g[o + k])); P[i][k] += Math.max(-.4, Math.min(.4, g[o + 3 + k])); big = Math.max(big, Math.abs(g[o + k]), Math.abs(g[o + 3 + k])); } }
    if (it > 8 && big < .002) break;
  }
  return { rms: Math.sqrt(err / Math.max(1, used)), fix: V.map((v, i) => ({ s: x[i * NV], b: x[i * NV + 1], yaw: x[i * NV + 2], t: x[i * NV + 6], p: Array.from(P[i]), from: Array.from(v.p0) })) };
}
/** Aplica a correção numa foto: relevo, escala, rumo e posição. */
export function apply(S, c) {
  const at = Math.exp(-c.t), an = S.anchors; if (an) for (let i = 2; i < an.length; i += 4) an[i] *= at;
  const k = Math.exp(-c.s) * 12000, co = Math.cos(c.yaw), si = Math.sin(c.yaw), R = S.cam.R, raw = S.raw; for (let i = 0; i < raw.length; i++) raw[i] = Math.max(0, Math.min(65535, (raw[i] / 12000 + c.b) * k));
  S.cam = { ...S.cam, p: c.p.slice(), R: [R[0] * co + R[6] * si, R[1] * co + R[7] * si, R[2] * co + R[8] * si, R[3], R[4], R[5], R[6] * co - R[0] * si, R[7] * co - R[1] * si, R[8] * co - R[2] * si] };
}
function chol(H, b, n) {
  for (let i = 0; i < n; i++) { const oi = i * n; for (let j = 0; j <= i; j++) { const oj = j * n; let s = H[oi + j]; for (let k = 0; k < j; k++) s -= H[oi + k] * H[oj + k]; if (i === j) { if (!(s > 1e-12)) return false; H[oi + i] = Math.sqrt(s); } else H[oi + j] = s / H[oj + j]; } }
  for (let i = 0; i < n; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= H[i * n + k] * b[k]; b[i] = s / H[i * n + i]; }
  for (let i = n - 1; i >= 0; i--) { let s = b[i]; for (let k = i + 1; k < n; k++) s -= H[k * n + i] * b[k]; b[i] = s / H[i * n + i]; }
  return true;
}
