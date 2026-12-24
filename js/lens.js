/**
 * lens.js: a conta da lente do óculos.
 *
 * A lente estica as bordas da imagem. Para compensar, o que vai para a tela é encolhido nas bordas na mesma medida.
 * Tudo aqui é em tangente do ângulo, medida a partir do centro da lente.
 *   real = tela · (1 + k1·r² + k2·r⁴)      r: distância ao centro, na tela
 */
export const K1 = .22, K2 = .12, IPD_M = .063;

/** Quanto multiplicar um ponto da tela para saber o ângulo real que o olho vê. */
export const unbend = (r2, c) => 1 + c * (K1 * r2 + K2 * r2 * r2);
/** O contrário: onde desenhar, na tela, algo que está a uma distância R do centro. Devolve o fator. */
export function bend(R, c) {
  if (R < 1e-5 || !c) return 1; let r = R / (1 + c * K1 * R * R * .7);
  for (let i = 0; i < 4; i++) { const r2 = r * r, f = r * unbend(r2, c) - R; r -= f / (1 + c * (3 * K1 * r2 + 5 * K2 * r2 * r2)); }
  return r / R;
}

const G = 5, S = new Float64Array(6), B = new Float64Array(6);
/**
 * Um painel HTML não pode ser curvado, só inclinado e esticado. Esta função acha a inclinação que mais se aproxima da
 * lente na parte do painel que o olho vê, para ele ficar no lugar certo em relação ao mundo desenhado atrás.
 * at(u, v) → [x, y] ou null (atrás da pessoa). Devolve [m00, m01, m10, m11, bx, by].
 */
export function fit(at, c, out) {
  S.fill(0); B.fill(0); let sum = 0;
  for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) {
    const p = at(i / (G - 1), j / (G - 1)); if (!p) continue; const [x, y] = p, R = Math.hypot(x, y); if (R > 4) continue;
    const w = 1 / (1 + (R / .6) ** 6) + 1e-3, k = bend(R, c), tx = x * k, ty = y * k; sum += w;
    S[0] += w * x * x; S[1] += w * x * y; S[2] += w * x; S[3] += w * y * y; S[4] += w * y; S[5] += w;
    B[0] += w * x * tx; B[1] += w * y * tx; B[2] += w * tx; B[3] += w * x * ty; B[4] += w * y * ty; B[5] += w * ty;
  }
  if (sum < .02) return out.fill(0), out[0] = out[3] = .85, out;
  // Mínimos quadrados com um leve puxão para "só encolher": impede contas absurdas quando sobra uma ponta do painel à vista.
  const e = .004 * sum, a = S[0] + e, b = S[1], d = S[2], g = S[3] + e, h = S[4], i = S[5] + e, k0 = .93;
  const c0 = g * i - h * h, c1 = d * h - b * i, c2 = b * h - d * g, det = a * c0 + b * c1 + d * c2, c3 = a * i - d * d, c4 = b * d - a * h, c5 = a * g - b * b;
  const s = (p, q, r) => [(c0 * p + c1 * q + c2 * r) / det, (c1 * p + c3 * q + c4 * r) / det, (c2 * p + c4 * q + c5 * r) / det];
  const X = s(B[0] + e * k0, B[1], B[2]), Y = s(B[3], B[4] + e * k0, B[5]);
  out[0] = X[0]; out[1] = X[1]; out[4] = X[2]; out[2] = Y[0]; out[3] = Y[1]; out[5] = Y[2]; return out;
}
