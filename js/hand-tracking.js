/**
 * hand-tracking.js
 *   OneEuroBank    filtro anti-tremor
 *   HandEngine     MediaPipe HandLandmarker (worker, com reserva na thread principal)
 *   Glide          movimento contínuo entre detecções, com a mão se movendo como uma peça só
 *   HandState      uma mão: pinça com histerese, gestos, cursor estável e ossos de tamanho fixo
 *   Lessons        aprende com o uso o quanto os dedos desta pessoa fecham
 *   FrameClock     a que horas a luz do quadro que está na tela entrou na câmera
 *   HandTracker    associa detecções às mãos e emite gestos entre as duas
 *   HandRenderer   mãos translúcidas, raio e cursor em WebGL
 *
 * A câmera traseira vê a cena em primeira pessoa, então X nunca é espelhado.
 */
import * as THREE from 'three';
import { unbend, IPD_M, K1, K2 } from './lens.js';

const LIB = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

/** Distância entre as polpas do polegar e do indicador, em palmas. */
export const PINCH = { on: .33, off: .48, soft: .42 };      // soft: fecha aqui só se o movimento de pinça for claro
/** closed: quanto a pinça desta pessoa mede quando os dedos se tocam. O tutorial mede e grava. */
export function tunePinch(closed) {
  if (!(closed > 0 && closed < .6)) return;
  PINCH.on = Math.min(.42, Math.max(.24, closed + .13)); PINCH.soft = PINCH.on + .09; PINCH.off = PINCH.on + .15;
}
/**
 * Aprende com o uso. Guarda até onde os dedos fecham em cada pinça que deu certo e percebe quando a pessoa tenta
 * pinçar e o detector não aceita. Cada modo tem a sua medida: no VR Box a câmera vê a mão de outro ângulo e menor.
 */
export const Lessons = {
  key: 'hz.pinch', deep: [], miss: 0, missT: -1e9,
  use(box) { this.key = box ? 'hz.pinchBox' : 'hz.pinch'; this.deep.length = this.miss = 0; let v = NaN; try { v = parseFloat(localStorage.getItem(this.key) ?? localStorage.getItem('hz.pinch')); } catch { /* sem armazenamento */ } tunePinch(v > 0 ? v : .2); },
  save(closed) { tunePinch(closed); try { localStorage.setItem(this.key, closed.toFixed(3)); } catch { /* sem armazenamento */ } },
  /** Uma pinça completa. Vale a mais folgada das últimas (sem contar as raras): apertar mais nunca deixa de funcionar. */
  hit(closest) { this.miss = 0; this.deep.push(closest); if (this.deep.length > 10) this.deep.shift(); if (this.deep.length < 6) return; const p = [...this.deep].sort((a, b) => a - b)[this.deep.length - 2], want = clamp(p, .17, .29), now = PINCH.on - .13; if (Math.abs(want - now) > .012) this.save(now + (want - now) * .35); },
  /** Dedos que fecharam depressa, quase encostaram e abriram. Duas vezes seguidas é uma pinça que não está sendo aceita. */
  near(t) { this.miss = t - this.missT < 4000 ? this.miss + 1 : 1; this.missT = t; if (this.miss < 2) return; this.miss = 0; this.save(Math.min(.29, PINCH.on - .13 + .03)); },
};
const HOLD_MENU_S = 1.2;
const PALM_MENU_S = .8;
const LOST_GRACE_MS = 260;
/** Mão contínua: rapidez da medida de velocidade, até quando prever (s), quanto prever, mola que alisa (s), velocidade de mão parada, e quanto e quão rápido seguir a curva do movimento. */
export const FLOW = { vel: 24, far: .16, gain: .75, spring: .038, still: .13, acc: .85, turn: 16, hush: 3.2, doubt: .42 };      // hush: até quantas vezes o tremor da câmera a velocidade conta como tremor. doubt: salto de um dedo que pede confirmação
const JUMP = 5;                    // mais rápido que isso (telas por segundo) não é a mesma mão andando: é uma mão nova
const REAL_PALM_M = .095;          // punho até a base do dedo médio

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const TAU = Math.PI * 2;
try { tunePinch(parseFloat(localStorage.getItem('hz.pinch'))); } catch { /* sem armazenamento */ }

/**
 * Leva um ponto da imagem (a[i], a[i + 1], maior lado = 1) para onde ele aparece depois que a cabeça gira.
 * m: giro 3×3 por linhas, da vista antiga para a nova. V: a vista em uso.
 */
function spin(m, V, a, i) {
  const U = Math.max(V.W, V.H), X = (a[i] * U - V.W / 2) / V.f, Y = (V.H / 2 - a[i + 1] * U) / V.f, z = m[8] - m[6] * X - m[7] * Y; if (z < .15) return;
  a[i] = ((m[0] * X + m[1] * Y - m[2]) / z * V.f + V.W / 2) / U; a[i + 1] = (V.H / 2 - (m[3] * X + m[4] * Y - m[5]) / z * V.f) / U;
}

/**
 * Quando a luz do quadro que está na tela entrou na câmera. Sem essa informação, vale o relógio do próprio vídeo, que não
 * atrasa quando a página engasga: a menor diferença entre os dois relógios é a de um quadro que chegou sem espera, e ela
 * sobe bem devagar, para acompanhar a deriva.
 */
export class FrameClock {
  constructor() { this.m = -1; this.o = 0; }
  at(now, md) {
    if (md?.captureTime && now - md.captureTime > 0 && now - md.captureTime < 400) return md.captureTime;
    const m = (md?.mediaTime || 0) * 1000; if (!m) return now - 45;
    const o = now - m; if (this.m < 0 || m < this.m || o - this.o > 1500) this.o = o; else this.o = Math.min(o, this.o + (m - this.m) * .002);
    this.m = m; return m + this.o - 45;
  }
}

/* ------------------------------------------------------------------ filtro */

/** One-Euro (Casiez et al.) aplicado a N canais de uma vez. */
export class OneEuroBank {
  constructor(size, minCutoff, beta, dCutoff = 1) {
    Object.assign(this, { size, minCutoff, beta, dCutoff });
    this.x = new Float32Array(size);
    this.dx = new Float32Array(size);
    this.t = -1;
  }
  reset() { this.t = -1; }
  /** t em segundos. Escreve em out e o devolve. */
  filter(input, t, out = this.x) {
    if (this.t < 0) {
      for (let i = 0; i < this.size; i++) { this.x[i] = input[i]; this.dx[i] = 0; out[i] = input[i]; }
      this.t = t;
      return out;
    }
    const dt = clamp(t - this.t, .001, .2);
    this.t = t;
    const alpha = fc => { const r = TAU * fc * dt; return r / (r + 1); };
    const ad = alpha(this.dCutoff);
    for (let i = 0; i < this.size; i++) {
      const speed = (input[i] - this.x[i]) / dt;
      this.dx[i] += ad * (speed - this.dx[i]);
      this.x[i] += alpha(this.minCutoff + this.beta * Math.abs(this.dx[i])) * (input[i] - this.x[i]);
      out[i] = this.x[i];
    }
    return out;
  }
}

/* ------------------------------------------------------------------ motor */

async function fetchModel(onProgress) {
  const store = await (self.caches?.open('horizon-model-v1').catch(() => null));
  const hit = await store?.match(MODEL);
  if (hit) { onProgress(1); return hit.arrayBuffer(); }
  const res = await fetch(MODEL);
  if (!res.ok) throw new Error('Modelo de mãos: HTTP ' + res.status);
  store?.put(MODEL, res.clone()).catch(() => {});
  const total = +res.headers.get('content-length') || 7.8e6;
  const reader = res.body.getReader(), parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    onProgress(Math.min(1, got / total));
  }
  return new Blob(parts).arrayBuffer();
}

class HandEngine {
  constructor(video, onResult) {
    this.video = video; this.onResult = onResult;
    this.mode = 'off';               // off | worker | main
    this.delegate = '';
    this.detailSize = 640;           // lado maior do quadro enviado ao detector
    this.busy = false; this.flying = 0; this.lastFrame = -1; this.lastSent = 0; this.errors = 0; this.maxHands = 2;
    this.stats = { hz: 0, ms: 0 };
    this.clock = new FrameClock(); this.cap = 0; this.caps = new Map();      // hora da captura do quadro na tela e dos que estão no detector
    this._gen = 0;
    document.addEventListener('visibilitychange', () => { this.lastSent = performance.now(); });   // tempo em segundo plano não conta como travamento
  }

  async start({ preferred = 'auto', onProgress = () => {} } = {}) {
    this.stop();
    const gen = this._gen;
    const model = this._model ??= await fetchModel(onProgress);
    if (gen !== this._gen) return;
    const options = {
      runningMode: 'VIDEO', numHands: this.maxHands,
      minHandDetectionConfidence: .5, minHandPresenceConfidence: .45, minTrackingConfidence: .45,
    };
    this._launch = { model, options };
    if (preferred === 'auto') {
      let best = null; try { best = localStorage.getItem('hz.delegate'); } catch { /* bloqueado */ }
      try {
        await this.#startWorker(best === 'CPU' ? ['CPU'] : ['GPU', 'CPU']);
        this.trial = !best && this.delegate === 'GPU' ? { stage: 'gpu', n: 0, sum: 0 } : null;
        return;
      } catch (err) { console.info('[mãos] worker indisponível, usando a thread principal:', err.message); }
      if (gen !== this._gen) return;
    }
    await this.#startMain(model, options, preferred === 'cpu' ? ['CPU'] : ['GPU', 'CPU']);
  }

  /**
   * No modo automático, a GPU só fica se for rápida de verdade neste aparelho.
   * Lenta ou travada, a CPU é testada e o mais rápido dos dois fica gravado.
   */
  async #judge(ms) {
    const t = this.trial;
    if (!t || ++t.n <= 4) return;                 // os primeiros quadros incluem a compilação
    t.sum += ms;
    if (t.n < 14) return;
    const avg = t.sum / 10;
    if (t.stage === 'gpu' && avg > 60) return this.#swap('CPU', { stage: 'cpu', n: 0, sum: 0, gpu: avg });
    if (t.stage === 'cpu' && avg > t.gpu) return this.#swap('GPU', null, 'GPU');
    this.trial = null; this.#remember(this.delegate);
  }
  #remember(d) { try { localStorage.setItem('hz.delegate', d); } catch { /* bloqueado */ } }
  async #swap(delegate, trial, keep) {
    const gen = this._gen;
    this.worker?.terminate(); this.worker = null; this.mode = 'off'; this.trial = null;
    if (keep) this.#remember(keep);
    try { await this.#startWorker([delegate]); if (gen === this._gen) this.trial = trial; }
    catch { if (gen === this._gen) this.start({ preferred: 'main' }).catch(() => {}); }
  }

  #startWorker(delegates) {
    const { model, options } = this._launch;
    return new Promise((resolve, reject) => {
      const w = new Worker(new URL('./hand-worker.js', import.meta.url));
      const fail = msg => { clearTimeout(timer); w.terminate(); if (this.worker === w) this.worker = null; reject(new Error(msg)); };
      const timer = setTimeout(() => fail('tempo esgotado'), 60000);
      this.worker = w;
      w.onerror = e => fail(e.message || 'erro no worker');
      w.onmessage = ({ data }) => {
        if (data.type === 'ready') { clearTimeout(timer); this.mode = 'worker'; this.delegate = data.delegate; this.busy = false; this.flying = 0; this.#watch(); resolve(); }
        else if (data.type === 'failed') fail(data.message);
        else {
          this.flying = Math.max(0, this.flying - 1); this.busy = false;
          if (data.type === 'result') { this.errors = 0; this.#deliver(data.result, data.time, data.ms); this.#next(); }
          else if (++this.errors > 20) { console.warn('[mãos]', data.message); this.start({ preferred: 'main' }); }
        }
      };
      w.postMessage({ type: 'init', lib: LIB, model, options, delegates });
    });
  }

  async #startMain(model, options, delegates) {
    const { FilesetResolver, HandLandmarker } = await import(LIB + '/vision_bundle.mjs');
    const files = await FilesetResolver.forVisionTasks(LIB + '/wasm');
    let last;
    for (const delegate of delegates) {
      try {
        this.landmarker = await HandLandmarker.createFromOptions(files, {
          ...options, baseOptions: { modelAssetBuffer: new Uint8Array(model.slice(0)), delegate },
        });
        this.mode = 'main'; this.delegate = delegate; this.busy = false; this.#watch();
        return;
      } catch (err) { last = err; }
    }
    throw last;
  }

  /** O app foi para segundo plano. O que estava a caminho não vale mais. */
  sleep() { this.asleep = true; this.away = performance.now(); }
  /** Voltou. O iOS pode ter derrubado a GPU enquanto isso, e aí o detector responde com pontos sem sentido: começa um novo. */
  wake() {
    if (!this.asleep) return; this.asleep = false; const now = performance.now(), gone = now - this.away;
    this.since = now; this.lastSent = now; this.lastFrame = -1; this.errors = 0; this.stats.last = 0;
    if (gone > 2500 && this.mode === 'worker') this.renew(); else if (this.mode === 'worker') { this.busy = false; this.flying = 0; }
  }
  renew() { this.renewed = performance.now(); return this.#swap(this.delegate || 'CPU', null); }

  stop() {
    this._gen++;
    this.worker?.terminate(); this.worker = null;
    this.landmarker?.close?.(); this.landmarker = null;
    this.mode = 'off'; this.busy = false;
  }

  #deliver(result, time, ms) {
    const s = this.stats, now = performance.now();
    s.ms += (ms - s.ms) * .1;
    if (s.last) s.hz += (1000 / Math.max(1, now - s.last) - s.hz) * .08;
    s.last = now; const cap = this.caps.get(time) ?? time - 45; this.caps.delete(time);
    if (this.asleep || time < (this.since || 0)) return;          // foto tirada antes de o app sair da tela
    this.onResult(result, time, cap);
    if (this.mode === 'worker') this.#judge(ms);
  }

  /** Cada quadro novo da câmera segue na hora para o detector, sem esperar o próximo quadro da tela. */
  #watch() {
    const v = this.video; if (!v.requestVideoFrameCallback || this.watching) return; this.watching = true;
    const step = (now, md) => { if (this.mode === 'off') { this.watching = false; return; } this.cap = this.clock.at(now, md); v.requestVideoFrameCallback(step); if (this.mode === 'worker') this.#next(); }; v.requestVideoFrameCallback(step);
  }
  #next() { if (this.gate?.() !== false) this.pump(performance.now()); }
  /** Quantas mãos procurar. Com uma só, o detector não gasta tempo atrás da segunda e fica bem mais rápido. */
  setHands(n) { if (this.maxHands === n) return; this.maxHands = n; if (this._launch) this._launch.options.numHands = n; if (this.worker) this.worker.postMessage({ type: 'hands', n }); else this.landmarker?.setOptions?.({ numHands: n }); }

  /** Só envia quando há imagem nova e o detector está livre (ou quase: o quadro seguinte já fica à espera). */
  pump(now) {
    const v = this.video;
    // Detector preso há 8 s na GPU: troca para a CPU sem esperar mais.
    if (this.flying && this.mode === 'worker' && this.delegate === 'GPU' && this.trial && now - this.lastSent > 8000) { this.busy = false; this.flying = 0; this.#swap('CPU', null, 'CPU'); return; }
    if (this.asleep || this.mode === 'off' || this.busy || v.readyState < 2 || !v.videoWidth || v.currentTime === this.lastFrame) return;
    // Na thread principal, a detecção divide tempo com a interface: espaça conforme o custo dela.
    const gap = this.slow ? this.slow : this.mode === 'worker' ? Math.max(14, this.flying ? this.stats.ms * .7 : 0) : clamp(this.stats.ms * 2.4, 32, 90);
    if (now - this.lastSent < gap) return;
    this.lastFrame = v.currentTime; this.lastSent = now; this.flying++; this.busy = this.mode === 'main' || this.flying > 1;
    if (this.caps.size > 8) this.caps.clear(); this.caps.set(now, now - this.cap < 400 ? this.cap : now - 45);

    if (this.mode === 'main') {
      try {
        const r = this.landmarker.detectForVideo(v, now);
        this.#deliver(r, now, performance.now() - now);
      } catch (err) { if (++this.errors === 1) console.warn('[mãos]', err); }
      this.busy = false; this.flying = 0;
      return;
    }
    const k = Math.min(1, this.detailSize / Math.max(v.videoWidth, v.videoHeight));
    const worker = this.worker;
    createImageBitmap(v, { resizeWidth: Math.round(v.videoWidth * k), resizeHeight: Math.round(v.videoHeight * k), resizeQuality: 'low' })
      .catch(() => createImageBitmap(v))
      .then(bitmap => worker.postMessage({ type: 'frame', bitmap, time: now }, [bitmap]))
      .catch(() => { this.busy = false; this.flying = Math.max(0, this.flying - 1); });
  }
}

/* ------------------------------------------------------------------ mão */

const dist3 = (a, i, j) => Math.hypot(a[i * 3] - a[j * 3], a[i * 3 + 1] - a[j * 3 + 1], a[i * 3 + 2] - a[j * 3 + 2]);
/** Menor distância entre os segmentos a–b e c–d (índices de pontos). dims = 2 ignora a profundidade. */
function segGap(p, a, b, c, d, dims = 3) {
  const P = (i, k) => (k < dims ? p[i * 3 + k] : 0);
  let uu = 0, vv = 0, uv = 0, uw = 0, vw = 0;
  const u = [0, 0, 0], v = [0, 0, 0], w = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    u[k] = P(b, k) - P(a, k); v[k] = P(d, k) - P(c, k); w[k] = P(a, k) - P(c, k);
    uu += u[k] * u[k]; vv += v[k] * v[k]; uv += u[k] * v[k]; uw += u[k] * w[k]; vw += v[k] * w[k];
  }
  uu ||= 1e-9; vv ||= 1e-9;
  const D = uu * vv - uv * uv;
  let s = D > 1e-9 * uu * vv ? clamp((uv * vw - vv * uw) / D, 0, 1) : 1;
  const t = clamp((uv * s + vw) / vv, 0, 1);
  s = clamp((uv * t - uw) / uu, 0, 1);
  return Math.hypot(...w.map((x, k) => x + s * u[k] - t * v[k]));
}
const dist2 = (a, i, b, j) => Math.hypot(a[i * 3] - b[j * 3], a[i * 3 + 1] - b[j * 3 + 1]);

/* ---- esqueleto ---- */
/** Ossos em ordem, do punho para as pontas: [de, até, tamanho em palmas de uma mão adulta média]. */
const LIMBS = [[0, 1, .36], [1, 2, .42], [2, 3, .35], [3, 4, .29], [0, 5, .98], [5, 6, .42], [6, 7, .26], [7, 8, .23], [0, 9, 1], [9, 10, .46], [10, 11, .30], [11, 12, .25], [0, 13, .94], [13, 14, .42], [14, 15, .29], [15, 16, .24], [0, 17, .89], [17, 18, .33], [18, 19, .21], [19, 20, .20]];
const BASE = [0, 5, 9, 13, 17];
/** Palma e dedos. Os pontos de um grupo recebem o mesmo atraso e a mesma previsão: ponto nenhum corre na frente do vizinho. */
const TEAMS = [[0, 1, 5, 9, 13, 17], [2, 3, 4], [6, 7, 8], [10, 11, 12], [14, 15, 16], [18, 19, 20]];

/**
 * Leva a mão de uma detecção à outra sem deformar. A leitura é separada em posição, tamanho e forma: a posição
 * e o tamanho andam rápido e são previstos para a mão inteira; a forma (os dedos) muda devagar e quase não é prevista.
 * Prever ponto por ponto, como antes, fazia cada um andar uma distância diferente e a mão esticava feito elástico.
 */
class Glide {
  constructor() {
    this.C = new Float64Array(3); this.vC = new Float64Array(3); this.rC = new Float64Array(3); this.sC = new Float64Array(3); this.wC = new Float64Array(3);
    this.Q = new Float64Array(63); this.vQ = new Float64Array(63); this.rQ = new Float64Array(63); this.sQ = new Float64Array(63); this.wQ = new Float64Array(63);
    this.aC = new Float64Array(3); this.speed = 0; this.team = TEAMS.map(() => 0); this.late = 0; this.lateT = TEAMS.map(() => 0);
    this.nC = .0004; this.nT = TEAMS.map(() => .0008); this.oC = new Float64Array(2); this.oQ = new Float64Array(63); this.gap = 0;      // tremor medido do centro e de cada dedo, e a penúltima leitura
  }
  /** Separa os 21 pontos em centro, tamanho (logaritmo) e forma. */
  #split(p, C, Q) {
    let x = 0, y = 0, z = 0, r = 0; for (const i of BASE) { x += p[i * 3]; y += p[i * 3 + 1]; z += p[i * 3 + 2]; } x /= 5; y /= 5; z /= 5;
    for (const i of BASE) r += (p[i * 3] - x) ** 2 + (p[i * 3 + 1] - y) ** 2 + (p[i * 3 + 2] - z) ** 2;
    const S = Math.max(.006, Math.sqrt(r / 5)); C[0] = x; C[1] = y; C[2] = Math.log(S);
    for (let i = 0; i < 63; i += 3) { Q[i] = (p[i] - x) / S; Q[i + 1] = (p[i + 1] - y) / S; Q[i + 2] = p[i + 2] / S; }
  }
  /** A cabeça girou: tudo o que está guardado passa para a vista nova. O que sobra de movimento é só o da mão. */
  turn(m, V) {
    for (const a of [this.C, this.rC, this.sC, this.oC]) spin(m, V, a, 0);
    const l = Math.hypot(m[0], m[3]) || 1, c = m[0] / l, s = m[3] / l; if (Math.abs(s) > .0015) for (const a of [this.Q, this.rQ, this.sQ, this.oQ]) for (let i = 0; i < 63; i += 3) { const x = a[i], y = a[i + 1]; a[i] = c * x + s * y; a[i + 1] = c * y - s * x; }
  }
  /** Onde a palma deve estar agora, para comparar com a próxima leitura. */
  guess(gap) { const k = Math.min(gap, .2); return [this.C[0] + this.vC[0] * k, this.C[1] + this.vC[1] * k]; }
  reset(p) {
    this.#split(p, this.rC, this.rQ); this.C.set(this.rC); this.sC.set(this.rC); this.Q.set(this.rQ); this.sQ.set(this.rQ);
    for (const a of [this.vC, this.wC, this.vQ, this.wQ, this.aC]) a.fill(0); this.gap = 0; this.speed = this.late = 0; this.team.fill(0); this.lateT.fill(0);
  }
  /**
   * Dedos que saltaram para longe numa única leitura, com a palma quieta: quase sempre é engano do detector, e um engano no polegar
   * e no indicador vira clique. Eles esperam onde estavam (out recebe os pontos corrigidos) até a leitura seguinte confirmar.
   */
  doubt(p, step, held, out) {
    const c = this._c ??= new Float64Array(3), q = this._q ??= new Float64Array(63); this.#split(p, c, q); const S = Math.exp(c[2]), lim = FLOW.doubt + 3 * step, list = [];
    const off = T => { let s = 0; for (const j of T) for (let x = j * 3; x < j * 3 + 2; x++) s += (q[x] - this.rQ[x] - this.vQ[x] * step * .8) ** 2; return Math.sqrt(s / T.length); };
    if (off(BASE) > .22) return list;
    TEAMS.forEach((T, n) => {
      if (T.includes(0) || off(T) < lim) return; const was = held?.[n]; if (was) { let s = 0; for (const j of T) for (let x = j * 3; x < j * 3 + 2; x++) s += (q[x] - was[x]) ** 2; if (Math.sqrt(s / T.length) < .3 + 3 * step) return; }
      list[n] = q.slice(); for (const j of T) { const x = j * 3; out[x] = c[0] + this.rQ[x] * S; out[x + 1] = c[1] + this.rQ[x + 1] * S; out[x + 2] = this.rQ[x + 2] * S; }
    });
    return list;
  }
  feed(p, step) {
    const c = this._c ??= new Float64Array(3), q = this._q ??= new Float64Array(63), k = 1 - Math.exp(-step * FLOW.vel); this.#split(p, c, q); const S = Math.exp(c[2]);
    const pass = speed => { const r = TAU * (1.4 + 45 * speed) * step; return r / (r + 1); }, lag = speed => Math.min(.05, 1 / (TAU * (1.4 + 45 * speed)));
    // O tremor é o que sobra de uma reta por três leituras seguidas. Pouca luz treme mais: aí a mão parada precisa de mais filtro, sem atrasar a que se move.
    const r = this.gap ? step / this.gap : 0, m2 = 2 * (1 + (1 + r) ** 2 + r * r), quiet = (n, x) => n + (x - n) * (x < n ? .1 : .035), calm = (v, n) => { const x = v * step / (FLOW.hush * n); return x < 1 ? v * x * x : v; };
    if (r) this.nC = quiet(this.nC, Math.sqrt(((c[0] - this.rC[0] - (this.rC[0] - this.oC[0]) * r) ** 2 + (c[1] - this.rC[1] - (this.rC[1] - this.oC[1]) * r) ** 2) / m2)); this.oC[0] = this.rC[0]; this.oC[1] = this.rC[1];
    const ka = 1 - Math.exp(-step * FLOW.turn); for (let i = 0; i < 3; i++) { const v = this.vC[i]; this.vC[i] += ((c[i] - this.rC[i]) / step - v) * k; this.rC[i] = c[i]; this.aC[i] += ((this.vC[i] - v) / step - this.aC[i]) * ka; }
    this.speed = calm(Math.hypot(this.vC[0], this.vC[1], this.vC[2] * S), this.nC); const a = pass(this.speed); this.late = lag(this.speed);
    for (let i = 0; i < 3; i++) this.C[i] += (c[i] - this.C[i]) * a;
    TEAMS.forEach((T, n) => {
      let sum = 0, odd = 0; for (const j of T) for (let x = j * 3; x < j * 3 + 3; x++) { if (x % 3 < 2) odd += (q[x] - this.rQ[x] - (this.rQ[x] - this.oQ[x]) * r) ** 2; this.oQ[x] = this.rQ[x]; this.vQ[x] += ((q[x] - this.rQ[x]) / step - this.vQ[x]) * k; this.rQ[x] = q[x]; if (x % 3 < 2) sum += this.vQ[x] ** 2; }
      if (r) this.nT[n] = quiet(this.nT[n], Math.sqrt(odd / T.length / m2) * S); const v = this.team[n] = calm(Math.sqrt(sum / T.length) * S, this.nT[n]), b = pass(v); this.lateT[n] = lag(v); for (const j of T) for (let x = j * 3; x < j * 3 + 3; x++) this.Q[x] += (q[x] - this.Q[x]) * b;
    });
    this.gap = step;
  }
  /** Um quadro da tela: segue o alvo previsto com uma mola sem oscilação e remonta os pontos em out. */
  step(dt, lead, out) {
    const w = 2 / FLOW.spring, x = w * dt, ease = 1 / (1 + x + .48 * x * x + .235 * x * x * x), sure = v => v * v / (v * v + FLOW.still * FLOW.still);
    const go = (s, v, i, goal) => { const off = s[i] - goal, tmp = (v[i] + w * off) * dt; v[i] = (v[i] - w * tmp) * ease; s[i] = goal + (off + tmp) * ease; };
    const kc = sure(this.speed) * (lead + this.late); const T = lead + this.late, bend = i => (i < 2 ? clamp(this.aC[i] * FLOW.acc * (1 / FLOW.vel + T / 2), -.6, .6) : 0); for (let i = 0; i < 3; i++) go(this.sC, this.wC, i, this.C[i] + clamp((this.vC[i] + bend(i)) * kc, -.3, .3));
    TEAMS.forEach((T, n) => { const kq = sure(this.team[n]) * (Math.min(lead, .07) * .6 + this.lateT[n]); for (const j of T) for (let i = j * 3; i < j * 3 + 3; i++) go(this.sQ, this.wQ, i, this.Q[i] + clamp(this.vQ[i] * kq, -.45, .45)); });
    const S = Math.exp(this.sC[2]); for (let i = 0; i < 63; i += 3) { out[i] = this.sC[0] + this.sQ[i] * S; out[i + 1] = this.sC[1] + this.sQ[i + 1] * S; out[i + 2] = this.sQ[i + 2] * S; }
  }
}

/** Uma leitura com cara de mão? Com a mão cortada pela borda, ou a GPU em mau estado, o detector devolve pontos espalhados. */
function plausible(p) {
  const palm = Math.max(dist3(p, 0, 9), 1.45 * dist3(p, 5, 17), .75 * dist3(p, 0, 17)); if (!(palm > .012 && palm < 1.2)) return false;
  let odd = 0; for (const [a, b, k] of LIMBS) { const d = dist2(p, a, p, b) / palm; if (!(d < k * 1.75 + .12)) odd++; } return odd < 2;
}

export class HandState {
  constructor(side) {
    this.side = side;
    this.visible = false; this.alpha = 0; this.lastSeen = -1e9;
    this.imageIn = new Float32Array(63); this.worldIn = new Float32Array(63);
    this.pts = new Float32Array(63);      // filtrado, em unidades da tela (maior lado = 1)
    this.world = new Float32Array(63);    // filtrado, em metros
    this.shown = new Float32Array(63);    // o que se desenha: contínuo a cada quadro da tela, mesmo entre detecções
    this.glide = new Glide();             // quem leva a mão de uma detecção à outra
    this.size = LIMBS.map(l => l[2]);     // tamanho de cada osso desta pessoa, em palmas, aprendido aos poucos
    this.tilt = new Float32Array(21);     // para onde cada osso aponta em profundidade, de -1 a 1
    this.cam = new Float32Array(63);      // no espaço da câmera, em metros
    this.root = .45; this.fresh = true; this.out = 0; this.first = null;
    this.fImage = new OneEuroBank(63, 1.4, 45);
    this.fWorld = new OneEuroBank(63, 1.6, 11);
    this.fCursor = new OneEuroBank(2, 1.0, 14);
    this.depth = .45; this.palm = .15;
    this.area = null;                     // onde a mão e o antebraço estão no vídeo, de 0 a 1

    this.ratio = 1; this.strength = 0; this.pinching = false; this._pinchVotes = 0; this.fall = 0; this.closest = 1; this.rate = 25;
    this.open = false; this.fist = false; this.gun = false; this.hammer = false; this.trigger = false;
    this.palmFacing = 0; this.palmTime = 0; this.palmLatched = false;
    this.cursor = { x: 0, y: 0 }; this.hist = []; this.offset = { x: 0, y: 0 }; this.lock = null;
    this.cock = .45; this.thumbLow = 0;
    this.aim = { x: 0, y: -1 }; this.dirAvg = null; this.reloadAt = 0;
    this.events = [];

    // Preenchido pela interação e lido pelo desenho do cursor.
    this.hold = 0; this.hot = false; this.snap = null; this.snapX = this.snapY = 0; this.ping = 0; this.hitDist = 2; this.pointing = true;
    this.mismatch = 0; this.armed = false; this.rearm = 1; this.freeAt = 0; this.dip = null; this.rim = false; this.wasOpen = 1;
  }

  /** A cabeça (ou o celular) girou desde o último quadro. A mão, a mira e a trava da pinça continuam no mesmo lugar do mundo. */
  turn(m, V) {
    const U = Math.max(V.W, V.H), G = this.glide, bx = G.sC[0], by = G.sC[1], g = V.gain || 1.16, t = this._t ??= [0, 0], px = o => { t[0] = o.x / U; t[1] = o.y / U; spin(m, V, t, 0); o.x = t[0] * U; o.y = t[1] * U; };
    G.turn(m, V); for (const a of [this.fImage.x, this.pts]) for (let i = 0; i < 63; i += 3) spin(m, V, a, i);
    const hx = (G.sC[0] - bx) * g, hy = (G.sC[1] - by) * g, cx = this.cursor.x, cy = this.cursor.y;
    this.fCursor.x[0] += hx; this.fCursor.x[1] += hy; px(this.cursor); for (const q of this.hist) px(q); if (this.lock) px(this.lock);
    this.offset.x += this.cursor.x - cx - hx * U; this.offset.y += this.cursor.y - cy - hy * U;
  }

  /** Nova detecção. lm e wl vêm do MediaPipe; map() converte para unidades da tela. */
  observe(lm, wl, map, t) {
    let x0 = 1, y0 = 1, x1 = 0, y1 = 0; for (const q of lm) { x0 = Math.min(x0, q.x); y0 = Math.min(y0, q.y); x1 = Math.max(x1, q.x); y1 = Math.max(y1, q.y); }
    const bx = lm[0].x + (lm[0].x - lm[9].x) * 1.6, by = lm[0].y + (lm[0].y - lm[9].y) * 1.6;
    this.area = [Math.min(x0, bx) - .03, Math.min(y0, by) - .04, Math.max(x1, bx) + .03, Math.max(y1, by) + .04];
    this.rim = Math.min(x0, y0, 1 - x1, 1 - y1) < .02;
    const appeared = !this.visible; this.out = lm.reduce((n, q) => n + (q.x < 0 || q.x > 1 || q.y < 0 || q.y > 1), 0);
    for (let i = 0; i < 21; i++) {
      map(lm[i], this.imageIn, i * 3);
      const w = wl?.[i] ?? lm[i];
      this.worldIn[i * 3] = w.x; this.worldIn[i * 3 + 1] = w.y; this.worldIn[i * 3 + 2] = w.z;
    }
    if (appeared) { this.fImage.reset(); this.fWorld.reset(); this.fCursor.reset(); this.hist.length = 0; this.lock = null; this.dirAvg = null; this._pinchVotes = 0; this.ratio = 1; this.fall = 0; this._gt = undefined; this.armed = false; this.rearm = PINCH.on + .07; this.freeAt = 1e12; this.dip = null; }
    const G = this.glide, gap = (t - this.lastSeen) / 1000; let fresh = appeared || this.fresh;
    if (!fresh) {                         // sumiu num canto e voltou em outro antes de dar por perdida: surge no lugar novo, sem atravessar a tela
      const [gx, gy] = G.guess(gap); let x = 0, y = 0; for (const i of BASE) { x += this.imageIn[i * 3] / 5; y += this.imageIn[i * 3 + 1] / 5; }
      const far = Math.hypot(x - gx, y - gy), was = this.leap; fresh = far > Math.max(this.palm * 1.4, JUMP * Math.min(gap, .16)); this.leap = null; const odd = fresh || far > Math.max(this.palm * 1.4, this.palm * 1.1 + 2 * Math.min(gap, .16));
      // Um salto desses só vale quando a leitura seguinte confirma: uma leitura errada não leva a mão embora.
      if (odd && !(was && t - was.t < 420 && Math.hypot(x - was.x, y - was.y) < Math.max(this.palm * 1.2, JUMP * (t - was.t) / 1000))) { this.leap = { x, y, t }; return; }
      if (fresh) { this.fImage.reset(); this.fWorld.reset(); this.held = null; }
      else {
        const G = this.glide, held = this.held = G.doubt(this.imageIn, clamp(gap, .008, .2), this.held, this.imageIn);
        held.forEach((_, n) => { for (const j of TEAMS[n]) for (let k = j * 3; k < j * 3 + 3; k++) this.worldIn[k] = this.worldWas[k]; });
      }
    } else this.leap = this.held = null;
    (this.worldWas ??= new Float32Array(63)).set(this.worldIn);
    this.fImage.filter(this.imageIn, t / 1000, this.pts);
    this.fWorld.filter(this.worldIn, t / 1000, this.world);
    if (fresh) { G.reset(this.imageIn); this.shown.set(this.imageIn); this.fresh = this.settle = true; if (appeared) this.offset.x = this.offset.y = 0; }
    else G.feed(this.imageIn, clamp(gap, .008, .2));
    this.fresh = false; this.#learn();
    this.visible = true; this.lastSeen = t;
    this.#gestures(t);
    if (appeared) this.events.push('appear');
  }

  /** Aprende o tamanho dos ossos desta pessoa. O modelo 3D já é estável; a média tira o resto do ruído. */
  #learn() {
    const w = this.worldIn, palm = Math.max(dist3(w, 0, 9), .02), n = this.lessons = Math.min(60, (this.lessons || 0) + 1), k = Math.max(.02, 1 / (n + 6));
    LIMBS.forEach(([a, b, L], i) => { this.size[i] += (clamp(dist3(w, a, b) / palm, L * .8, L * 1.25) - this.size[i]) * k; });
  }

  #gestures(t) {
    const p = this.pts, w = this.world;
    // Tamanho da palma pelo maior dos dois eixos: resiste à mão inclinada para a câmera.
    this.palm = Math.max(dist3(p, 0, 9), 1.45 * dist3(p, 5, 17), .02);
    const wp = Math.max(dist3(w, 0, 9), 1.45 * dist3(w, 5, 17), .02);

    // Quem pinça encosta as polpas, não as pontas: mede entre as últimas falanges inteiras.
    // A imagem é precisa mas não vê profundidade; o modelo 3D vê, com mais ruído. Dedos afastados
    // na imagem nunca são pinça; juntos na imagem, o 3D decide se um só passa na frente do outro.
    const flat = segGap(p, 3, 4, 7, 8, 2) / this.palm, deep = segGap(w, 3, 4, 7, 8) / wp;
    const tips = .5 * dist3(w, 4, 8) / wp + .5 * dist2(p, 4, p, 8) / this.palm;
    const ratio = Math.max(flat, .5 * flat + .36 * deep + .14 * tips);
    const step = clamp((t - (this._gt ?? t - 40)) / 1000, .01, .2); this._gt = t;
    this.rate += (1 / step - this.rate) * .1;
    const before = this.ratio;
    this.ratio += (ratio - this.ratio) * (ratio < this.ratio ? .85 : .7);
    this.fall = Math.max(this.fall * Math.exp(-step * 7), (before - this.ratio) / step);     // velocidade recente de fechamento, em palmas/s
    this.strength = clamp((.72 - this.ratio) / (.72 - PINCH.on), 0, 1);

    const ext = (tip, pip) => dist3(w, tip, 0) > dist3(w, pip, 0) * 1.12;
    const curl = (tip, pip) => dist3(w, tip, 0) < dist3(w, pip, 0) * 1.04;
    const index = ext(8, 6), others = [[12, 10], [16, 14], [20, 18]];
    const extended = others.filter(([a, b]) => ext(a, b)).length;
    const curled = others.filter(([a, b]) => curl(a, b)).length;
    this.fist = dist3(w, 8, 5) / wp < .34 && curled >= 2;
    this.open = index && extended === 3 && this.ratio > .55;

    // Fecha encostando, ou num movimento de pinça que parou quase encostado (cada mão mede um pouco diferente).
    // Solta em relação ao ponto mais fechado daquela pinça, para não escapar no meio de um arraste.
    const confirm = this.rate < 15 ? 1 : 2;            // detector lento: uma leitura já basta
    // Uma pinça só começa com os dedos vindo de abertos: mão que aparece já fechada ou que treme no limite ao soltar não vira um segundo clique.
    if (!this.pinching) {
      if (!this.armed && (this.ratio > this.rearm || (t > this.freeAt && this.ratio > PINCH.on + .05))) this.armed = true;
      this.wasOpen = Math.max(this.ratio, this.wasOpen - step * .9);
      const stopped = before - this.ratio < .02 && this.ratio < PINCH.soft && this.fall > 1.3;
      this._pinchVotes = this.armed && (this.ratio < PINCH.on || stopped) && !this.fist ? this._pinchVotes + 1 : 0;
      // Quase pinça: fechou depressa, chegou perto e abriu de novo.
      if (this.armed && this.fall > 1 && this.ratio < PINCH.on + .15 && !this.fist && !this.dip) this.dip = { low: this.ratio, t, from: this.wasOpen };
      if (this.dip) { this.dip.low = Math.min(this.dip.low, this.ratio); if (t - this.dip.t > 520 || this.fist) this.dip = null; else if (this.ratio > this.dip.low + .16) { if (this.dip.from > this.dip.low + .28) Lessons.near(t); this.dip = null; } }
      if (this._pinchVotes >= confirm || (this._pinchVotes && (this.ratio < PINCH.on - .1 || (this.ratio < PINCH.on && this.fall > 2.2)))) { this.closest = this.ratio; this.#setPinch(true, t); }
    } else {
      this.closest = Math.min(this.closest, this.ratio);
      const off = clamp(this.closest + .17, PINCH.on + .08, PINCH.off + .06);
      this._pinchVotes = this.ratio > off ? this._pinchVotes + 1 : 0;
      if (this._pinchVotes >= confirm || this.ratio > .6) this.#setPinch(false, t);
    }

    // Arminha: indicador esticado, demais dedos fechados. O polegar é o cão do gatilho.
    const wasGun = this.gun;
    this.gun = index && curled >= 2;
    const thumb = Math.min(dist3(w, 4, 5), dist3(w, 4, 6)) / wp;
    if (!this.gun) this.hammer = false;
    else {
      // O repouso do polegar muda de pessoa para pessoa: o disparo é medido a partir dele, sem limite fixo.
      if (!wasGun) { this.cock = Math.max(thumb, .38); this.hammer = false; }
      if (!this.hammer) {
        this.cock = Math.max(.38, this.cock + (thumb - this.cock) * (thumb > this.cock ? .5 : .012));
        if (thumb < this.cock - .15) { this.hammer = true; this.thumbLow = thumb; }
      } else {
        this.thumbLow = Math.min(this.thumbLow, thumb);
        if (thumb > this.thumbLow + .1) this.hammer = false;
      }
    }
    this.trigger = this.pinching || this.hammer;

    // Palma para a câmera: o sentido da base da mão depende do lado.
    const ax = p[15] - p[0], ay = p[16] - p[1], bx = p[51] - p[0], by = p[52] - p[1];
    const cross = (ax * by - ay * bx) / (this.palm * this.palm);
    this.palmFacing = this.side === 'right' ? -cross : cross;

    // Recarga: apontar a mão para baixo ou girar o punho rápido.
    let dx = (p[15] + p[27]) / 2 - p[0], dy = (p[16] + p[28]) / 2 - p[1];
    const len = Math.hypot(dx, dy) || 1e-4; dx /= len; dy /= len;
    const spread = len / this.palm;                     // baixo quando a mão aponta para a frente
    this.dirAvg ??= { x: dx, y: dy };
    const turn = Math.abs(Math.atan2(this.dirAvg.x * dy - this.dirAvg.y * dx, this.dirAvg.x * dx + this.dirAvg.y * dy));
    this.dirAvg.x += (dx - this.dirAvg.x) * .16; this.dirAvg.y += (dy - this.dirAvg.y) * .16;
    if (spread > .5 && (dy > .4 || turn > .95) && t > this.reloadAt) { this.reloadAt = t + 1100; this.events.push('reload'); }
  }

  #setPinch(on, t) {
    this.pinching = on; this._pinchVotes = 0; this.dip = null;
    if (on) this.pinchT = t; else { this.armed = false; this.rearm = Math.min(.58, Math.max(PINCH.off + .06, this.closest + .22)); this.freeAt = t + 230; const held = t - this.pinchT; if (held > 70 && held < 1200 && this.wasOpen > this.closest + .28) Lessons.hit(this.closest); this.wasOpen = this.ratio; }
    if (on) {
      // Fechar os dedos puxa a mira: volta para onde ela estava quando eles começaram a fechar.
      let past = this.cursor;
      for (let i = this.hist.length - 1; i >= 0 && this.hist[i].t > t - 240; i--) { past = this.hist[i]; if (past.s < .42) break; }
      // Com a mão correndo, voltar esse tempo todo jogaria a mira longe: o recuo cobre só o que os dedos puxam.
      const bx = past.x - this.cursor.x, by = past.y - this.cursor.y, k = Math.min(1, (this.reach || 1e9) / (Math.hypot(bx, by) || 1));
      this.lock = { x: this.cursor.x + bx * k, y: this.cursor.y + by * k, broken: false, fresh: true };
    } else this.lock = null;
    this.events.push(on ? 'pinchstart' : 'pinchend');
  }

  lose() {
    this.visible = false;
    if (this.pinching) { this.pinching = false; this.events.push('pinchcancel'); }
    this.trigger = this.hammer = this.gun = this.open = false;
    this.lock = null; this.hold = 0; this.palmTime = 0; this.palmLatched = false; this.strength = 0;
    this.events.push('vanish');
  }

  /** A cada quadro desenhado. */
  update(dt, now, view, grace = LOST_GRACE_MS) {
    // Quem some no meio da imagem foi o detector que perdeu, e volta logo. Quem some na borda saiu mesmo.
    if (this.visible && now - this.lastSeen > grace * (this.lock?.broken ? 2.6 : this.pinching ? 1.8 : this.rim ? 1 : 1.5)) this.lose();
    const seen = this.visible ? clamp(1.5 - this.out / 9, 0, 1) : 0;                    // quase toda fora da imagem: vai apagando
    this.alpha += (seen - this.alpha) * (1 - Math.exp(-dt * (this.visible ? 16 : 10)));
    if (!this.visible) { if (this.alpha < .01) this.alpha = 0; return; }

    // A detecção chega atrasada e em saltos. Leva cada ponto até onde ele já deve estar agora, pela velocidade,
    // e segue esse alvo com uma mola sem oscilação: o movimento sai contínuo e colado na mão de verdade.
    const s = this.shown, U = Math.max(view.W, view.H), age = clamp((now - this.lastSeen) / 1000, 0, .3), lead = (age < FLOW.far ? age : Math.max(0, FLOW.far * 2 - age)) * FLOW.gain + FLOW.spring + (view.late || 0);
    this.glide.step(dt, lead, s);

    // Profundidade pela perspectiva: palma maior na imagem = mão mais perto.
    const d = clamp(REAL_PALM_M * view.f / (this.palm * U), .16, .95);
    this.depth = this.settle ? d : this.depth + (d - this.depth) * (1 - Math.exp(-dt * 12));
    this.#bones(dt, view, U); this.settle = false;

    // Mira: base estável (juntas do indicador e do polegar) projetada na direção da mão.
    const vx = (s[15] + s[27]) / 2 - s[0], vy = (s[16] + s[28]) / 2 - s[1];
    this.aim.x = vx; this.aim.y = vy;
    let cx = ((s[15] + s[6]) / 2 + vx * 1.4) * U, cy = ((s[16] + s[7]) / 2 + vy * 1.4) * U;
    const gain = view.gain || 1.16;                                // no VR Box a câmera vê menos que o olho: a mira anda um pouco mais que a mão
    cx = view.W / 2 + (cx - view.W / 2) * gain;
    cy = view.H / 2 + (cy - view.H / 2) * gain;
    this.fCursor.filter([cx / U, cy / U], now / 1000, this._c ??= new Float32Array(2));
    cx = this._c[0] * U; cy = this._c[1] * U;

    this.reach = U * .05; this.hist.push({ x: this.cursor.x, y: this.cursor.y, t: now, s: this.strength });
    while (this.hist.length > 40 || now - this.hist[0]?.t > 300) this.hist.shift();

    const L = this.lock, o = this.offset;
    if (L) {
      if (L.fresh) { o.x = L.x - cx; o.y = L.y - cy; L.fresh = false; }
      let px = cx + o.x, py = cy + o.y;
      if (!L.broken) {
        const mx = px - L.x, my = py - L.y, m = Math.hypot(mx, my), dead = U * .02;
        if (m < dead) { px = L.x; py = L.y; }
        else { L.broken = true; o.x -= mx / m * dead; o.y -= my / m * dead; px = cx + o.x; py = cy + o.y; }
      }
      cx = px; cy = py;
    } else {
      const f = Math.exp(-dt * 9);
      o.x *= f; o.y *= f; cx += o.x; cy += o.y;
      // Dedos fechando: a mira fica mais pesada, para não fugir do alvo no último instante.
      const heavy = this.fall > .8 ? clamp((this.strength - .4) / .5, 0, 1) * .8 : 0;
      if (heavy) { const k = 1 - heavy; cx = this.cursor.x + (cx - this.cursor.x) * k; cy = this.cursor.y + (cy - this.cursor.y) * k; }
    }
    const speed = Math.hypot(cx - this.cursor.x, cy - this.cursor.y) / U / Math.max(dt, .001);
    this.cursor.x = clamp(cx, 1, view.W - 2);
    this.cursor.y = clamp(cy, 1, view.H - 2);

    // Palma aberta e parada, virada para a câmera: menu universal.
    if (this.open && this.palmFacing > .42 && !this.pinching && speed < .5) {
      this.palmTime += dt;
      if (this.palmTime > PALM_MENU_S && !this.palmLatched) { this.palmLatched = true; this.events.push('palm'); }
    } else if (this.palmTime > 0) {
      this.palmTime = Math.max(0, this.palmTime - dt * 3);
      if (!this.palmTime) this.palmLatched = false;
    }
  }

  /**
   * Monta a mão no espaço da câmera como um esqueleto: cada osso tem tamanho fixo e só gira.
   * A ponta de cada osso fica na linha de visada do ponto detectado, na profundidade em que o tamanho dá certo.
   * Se a detecção pede um osso maior do que ele é, ele aponta para lá, mas não estica.
   */
  #bones(dt, view, U) {
    const s = this.shown, P = this.cam, f = view.f, X = i => (s[i * 3] * U - view.W / 2) / f, Y = i => -(s[i * 3 + 1] * U - view.H / 2) / f, size = this.size;
    // O lado mais comprido da palma na imagem é o menos inclinado: é ele que diz a distância.
    let big = 1e-4, mz = 0; for (const [a, b, L] of [[0, 5, size[4]], [0, 9, size[8]], [0, 13, size[12]], [0, 17, size[16]], [5, 17, .60]]) big = Math.max(big, Math.hypot(X(a) - X(b), Y(a) - Y(b)) / L);
    for (const i of BASE) mz += s[i * 3 + 2] / 5; const r = clamp(REAL_PALM_M / big, .14, 1.1); this.root = this.settle ? r : this.root + (r - this.root) * (1 - Math.exp(-dt * 16));
    const Z = i => this.root * (1 + clamp((s[i * 3 + 2] - mz) * U / f, -.45, .6)), z0 = Z(0), k = this.settle ? 1 : 1 - Math.exp(-dt * 18); P[0] = X(0) * z0; P[1] = Y(0) * z0; P[2] = -z0;
    for (let n = 0; n < LIMBS.length; n++) {
      const [a, b] = LIMBS[n], L = size[n] * REAL_PALM_M, o = a * 3, q = b * 3, u = X(b), v = Y(b), A = u * u + v * v + 1, B = u * P[o] + v * P[o + 1] - P[o + 2], C = P[o] ** 2 + P[o + 1] ** 2 + P[o + 2] ** 2, mid = B / A, near = Math.sqrt(Math.max(0, C - B * B / A));
      this.tilt[b] += (clamp((Z(b) - mid) / (L * .4), -1, 1) - this.tilt[b]) * k;
      const z = Math.max(.07, mid + this.tilt[b] * Math.sqrt(Math.max(0, L * L - near * near) / A)); P[q] = u * z; P[q + 1] = v * z; P[q + 2] = -z;
      const dx = P[q] - P[o], dy = P[q + 1] - P[o + 1], dz = P[q + 2] - P[o + 2], l = Math.hypot(dx, dy, dz); if (l > L * 1.03) { const g = L * 1.03 / l; P[q] = P[o] + dx * g; P[q + 1] = P[o + 1] + dy * g; P[q + 2] = P[o + 2] + dz * g; }
    }
  }

  get palmProgress() { return this.palmLatched ? 0 : clamp((this.palmTime - .15) / (PALM_MENU_S - .15), 0, 1); }
}

/* ------------------------------------------------------------------ rastreador */

export class HandTracker {
  constructor(video) {
    this.left = new HandState('left');
    this.right = new HandState('right');
    this.hands = [this.left, this.right];
    this.view = { W: 1, H: 1, f: 1 };
    this.video = video;
    this.enabled = true;
    this.head = null;                     // { at(hora, saída), view(saída) }: para onde o aparelho aponta. Quem liga é o sistema
    this._ref = new THREE.Quaternion(); this._qa = new THREE.Quaternion(); this._qb = new THREE.Quaternion(); this._mat = new THREE.Matrix4(); this.held = false;
    this.engine = new HandEngine(video, (r, t, cap) => this.ingest(r, t, cap)); this.engine.gate = () => this.enabled && !this.locked;
    this.pairEvents = [];
    this._tap = { inside: false, last: 0 };
    this.everSeen = false;
  }

  start(opts) { return this.engine.start(opts); }
  /** Trava temporária (cinema): a câmera segue ligada, mas nenhuma mão é procurada. */
  setLocked(on) { this.locked = on; if (on) this.setRest(false); if (on) for (const h of this.hands) { if (h.visible) h.lose(); h.events.length = 0; } }
  /** Descanso (cinema): procura a mão poucas vezes por segundo, só para perceber um chamado. */
  setRest(on) { this.engine.slow = on === true ? 110 : on || 0; }
  /** O app saiu da tela ou voltou: as mãos recomeçam do zero, nunca de onde estavam. */
  sleep() { this.engine.sleep(); this.forget(); }
  wake() { this.forget(); this.engine.wake(); }
  forget() { for (const h of this.hands) { if (h.visible) h.lose(); h.alpha = 0; h.fresh = true; h.first = null; } this._tap.inside = false; }
  setEnabled(on) { this.enabled = on; if (!on) for (const h of this.hands) if (h.visible) h.lose(); }

  /** Giro da vista `from` para a vista `to`, por linhas. */
  #between(from, to) { const e = this._mat.makeRotationFromQuaternion(this._qb.copy(to).invert().multiply(from)).elements; return [e[0], e[4], e[8], e[1], e[5], e[9], e[2], e[6], e[10]]; }
  /** Desconta o giro da cabeça desde o quadro anterior: sem isso, virar o rosto arrasta a mão e a mira. */
  #ride() {
    const q = this.head?.view(this._qa); if (!q) { this.held = false; return; }
    if (this.held) { const a = this._ref.angleTo(q); if (a > .5) for (const h of this.hands) h.fresh = true; else if (a > 2e-5) { const m = this.#between(this._ref, q); for (const h of this.hands) if (h.visible) h.turn(m, this.view); } }
    this._ref.copy(q); this.held = true;
  }

  /** Aceita um resultado no formato do HandLandmarker. t: quando foi enviado. cap: quando a luz entrou na câmera. */
  ingest(result, t, cap = t - 45) {
    if (!this.enabled || this.locked) return;
    const { W, H } = this.view, U = Math.max(W, H);
    const vw = this.video.videoWidth || W, vh = this.video.videoHeight || H;
    const { f, tan } = this.view, scale = tan ? 2 * f * tan / Math.max(vw, vh) : Math.max(W / vw, H / vh);     // mesmo corte do object-fit: cover; no VR Box, a mão fica no ângulo em que está de verdade
    const ox = (vw * scale - W) / 2, oy = (vh * scale - H) / 2;
    const past = this.held && this.head.at(cap, this._qa), turned = past && past.angleTo(this._ref) > 1e-4 ? this.#between(past, this._ref) : null;      // a foto é de instantes atrás: a cabeça já pode ter girado
    const map = (p, out, o) => {
      out[o] = (p.x * vw * scale - ox) / U;
      out[o + 1] = (p.y * vh * scale - oy) / U;
      out[o + 2] = p.z * vw * scale / U;
      if (turned) spin(turned, this.view, out, o);
    };

    const found = (result.landmarks || []).slice(0, 2).map((lm, i) => {
      const c = [0, 0, 0]; map(lm[9], c, 0);
      const cat = (result.handedness || result.handednesses)?.[i]?.[0];
      const w = [0, 0, 0]; map(lm[0], w, 0);
      return { lm, wl: result.worldLandmarks?.[i], x: c[0], y: c[1], size: Math.hypot(c[0] - w[0], c[1] - w[1]), label: (cat?.categoryName || 'Right').toLowerCase() };
    });

    // Associa por continuidade e rótulo juntos: um rótulo que pisca não troca as mãos.
    const cost = (d, h) => {
      const near = h.visible && h.mismatch < 12 ? Math.hypot(h.pts[27] - d.x, h.pts[28] - d.y) : .35;
      return near + (d.label === h.side ? 0 : .25);
    };
    let pairs = [];
    if (found.length === 1) {
      const [d] = found;
      pairs = [[d, cost(d, this.left) < cost(d, this.right) ? this.left : this.right]];
    } else if (found.length === 2) {
      const [a, b] = found;
      const straight = cost(a, this.left) + cost(b, this.right), swapped = cost(a, this.right) + cost(b, this.left);
      // Duas detecções da mesma mão física: fica só uma.
      if (Math.hypot(a.x - b.x, a.y - b.y) < clamp(Math.max(a.size, b.size) * .4, .012, .035)) pairs = [[a, cost(a, this.left) < cost(a, this.right) ? this.left : this.right]];
      else pairs = straight <= swapped ? [[a, this.left], [b, this.right]] : [[a, this.right], [b, this.left]];
    }
    for (const [d, h] of pairs) {
      const P = this._p ??= new Float32Array(63); d.lm.forEach((q, i) => map(q, P, i * 3));
      if (!plausible(P)) { this.odd = (this.odd || 0) + 1; if (this.odd > 24 && this.engine.mode === 'worker' && performance.now() - (this.engine.renewed || -1e9) > 20000) { this.odd = 0; this.engine.renew(); } continue; }
      this.odd = 0;
      if (!h.visible) {                   // na entrada, a primeira leitura costuma vir torta: só vale quando a segunda confirma
        const back = t - h.lastSeen < 1300 && h.rim === false && Math.hypot(h.pts[27] - d.x, h.pts[28] - d.y) < h.palm * 1.3 + .5 * (t - h.lastSeen) / 1000, was = h.first, palm = Math.max(dist2(P, 0, P, 9), dist2(P, 5, P, 17), .03), gap = was ? t - was.t : 1e9; h.first = { x: d.x, y: d.y, palm, t }; const slow = this.engine.stats.hz > .5 ? 2600 / this.engine.stats.hz : 260;
        if (back && palm / h.palm < 1.5 && h.palm / palm < 1.5) { /* é a mesma mão que o detector perdeu por um instante: volta na hora */ }
        else if (gap > Math.max(260, slow) || Math.hypot(d.x - was.x, d.y - was.y) > Math.max(was.palm * 1.3, JUMP * gap / 1000) || palm / was.palm > 1.7 || was.palm / palm > 1.7 || d.lm.filter(q => q.x < 0 || q.x > 1 || q.y < 0 || q.y > 1).length > 9) continue;
      } else if (d.lm.filter(q => q.x < -.02 || q.x > 1.02 || q.y < -.02 || q.y > 1.02).length > 13) continue;      // só um pedaço à vista: melhor apagar do que inventar
      h.mismatch = d.label === h.side ? 0 : h.mismatch + 1;
      h.observe(d.lm, d.wl, map, t);
      this.everSeen = true;
    }
    if (this.left.visible && this.right.visible) this.#pairGestures(t);
    else this._tap.inside = false;
  }

  /** Toque duplo do indicador de uma mão no pulso ou na palma da outra. */
  #pairGestures(t) {
    const touch = (a, b) => {
      if (a.pinching || b.pinching || dist2(a.pts, 0, b.pts, 0) < b.palm * .9) return 9;
      const palm = [(b.pts[0] + b.pts[15] + b.pts[51]) / 3, (b.pts[1] + b.pts[16] + b.pts[52]) / 3, 0];
      return Math.min(dist2(a.pts, 8, b.pts, 0), dist2(a.pts, 8, palm, 0)) / b.palm;
    };
    const d = Math.min(touch(this.left, this.right), touch(this.right, this.left)), s = this._tap;
    if (!s.inside && d < .4) {
      s.inside = true;
      if (t - s.last < 950) { this.pairEvents.push('doubletap'); s.last = 0; } else s.last = t;
    } else if (s.inside && d > .68) s.inside = false;

    // Uma mão encostada na outra também recarrega a arma.
    const gap = dist2(this.left.pts, 9, this.right.pts, 9) / Math.max(this.left.palm, this.right.palm);
    if (gap < .95 && !this._joined) { this._joined = true; this.pairEvents.push('join'); }
    else if (gap > 1.5) this._joined = false;
  }

  update(dt, now) {
    if (this.enabled && !this.locked) this.engine.pump(now);
    // Em aparelhos lentos, a tolerância acompanha o intervalo entre detecções para a mão não piscar.
    const hz = this.engine.stats.hz, grace = hz > .5 ? clamp(2600 / hz, LOST_GRACE_MS, 1200) : LOST_GRACE_MS;
    const { W, H } = this.view; if (W !== this._W || H !== this._H) { this._W = W; this._H = H; for (const h of this.hands) h.fresh = true; }      // girou o aparelho ou a barra do Safari sumiu: as medidas antigas não valem
    this.#ride(); for (const h of this.hands) h.update(dt, now, this.view, grace);
  }
}

/* ------------------------------------------------------------------ desenho */

// [a, b, raio em a, raio em b], raios em metros
const BONES = [
  [0, 1, .0135, .0135], [1, 2, .0135, .0115], [2, 3, .0112, .0098], [3, 4, .0098, .0082],
  [0, 5, .0145, .0118], [0, 9, .0145, .0118], [0, 13, .0145, .0112], [0, 17, .0145, .0108],
  [1, 5, .0115, .0105], [5, 9, .0118, .0118], [9, 13, .0118, .0112], [13, 17, .0112, .0108],
  [5, 6, .0104, .0090], [6, 7, .0090, .0080], [7, 8, .0080, .0070],
  [9, 10, .0104, .0091], [10, 11, .0091, .0081], [11, 12, .0081, .0071],
  [13, 14, .0099, .0086], [14, 15, .0086, .0077], [15, 16, .0077, .0067],
  [17, 18, .0091, .0077], [18, 19, .0077, .0068], [19, 20, .0068, .0060],
  [21, 22, .0088, .0088], [22, 23, .0088, .0084], [23, 24, .0084, .0076], [25, 5, .0112, .0112],          // pele entre os dedos e do polegar
];
/** Pontos extras, no meio de dois ossos: [a, b, fração]. */
const EXTRA = [[5, 6, .26], [9, 10, .26], [13, 14, .26], [17, 18, .24], [1, 2, .6]];
const FADE = [.05, .3, .6, .8, 1, .62, .78, .9, 1, .62, .78, .9, .96, .6, .76, .88, .94, .56, .74, .86, .92]; for (const [a, b, k] of EXTRA) FADE.push(FADE[a] + (FADE[b] - FADE[a]) * k);

/** Placas entre os ossos: sem elas sobram frestas na palma e na base dos dedos. */
const SKIN = [[0, 1, 5], [0, 5, 9], [0, 9, 13], [0, 13, 17], [1, 25, 5], [5, 9, 22], [5, 22, 21], [9, 13, 23], [9, 23, 22], [13, 17, 24], [13, 24, 23]];
const GIRTH = [.0135, .0125, .0113, .0098, .0082, .0116, .0095, .008, .007, .0117, .0096, .0081, .0071, .0111, .0091, .0077, .0067, .0107, .0082, .0068, .006, .0086, .0086, .0082, .0074, .0112];
/** Projeção de um ponto do espaço da cabeça. uEye: [desvio do olho, curva da lente, 0, 1 no VR Box]; uDeep afasta sem mudar o tamanho visto. */
const EYE = /* glsl */`uniform vec4 uEye; uniform float uDeep;
  vec4 eye(vec3 p) {
    if (uEye.w > .5) {
      p *= uDeep; p.x -= uEye.x; float R = length(p.xy) / max(-p.z, 1e-4), c1 = uEye.y * ${K1.toFixed(3)}, c2 = uEye.y * ${K2.toFixed(3)};
      if (R > 1e-4) { float r = R / (1. + c1 * R * R * .7); for (int i = 0; i < 4; i++) { float q = r * r; r -= (r * (1. + c1 * q + c2 * q * q) - R) / (1. + 3. * c1 * q + 5. * c2 * q * q); } p.xy *= r / R; }
    }
    return projectionMatrix * vec4(p, 1.);
  }`;
const SKIN_VERT = /* glsl */`${EYE}
  attribute vec3 aN; attribute float aFade; uniform float uInflate; varying vec3 vN, vPos; varying float vF, vT;
  void main() { vT = .3; vN = aN; vF = aFade; vPos = position + aN * uInflate; gl_Position = eye(vPos); }`;

const CAPSULE_VERT = /* glsl */`${EYE}
  attribute float aT;
  attribute vec3 iA, iB;
  attribute vec4 iP;
  uniform float uInflate;
  varying vec3 vN, vPos; varying float vF, vT;
  void main() {
    vT = aT;
    vec3 ax = iB - iA; float L = length(ax); ax = L > 1e-5 ? ax / L : vec3(0., 1., 0.);
    vec3 u = normalize(abs(ax.y) < .9 ? cross(ax, vec3(0., 1., 0.)) : cross(ax, vec3(1., 0., 0.)));
    vec3 w = cross(u, ax);
    vec3 n = position.x * u + position.y * ax + position.z * w;
    vPos = mix(iA, iB, aT) + n * (mix(iP.x, iP.y, aT) + uInflate);
    vN = n; vF = mix(iP.z, iP.w, aT);
    gl_Position = eye(vPos);
  }`;

function capsuleGeometry(rings = 4, seg = 12) {
  const pos = [], t = [], idx = [];
  const rows = (rings + 1) * 2;
  for (let r = 0; r < rows; r++) {
    const top = r <= rings, phi = (top ? r : r - 1) / (rings * 2) * Math.PI;
    for (let s = 0; s <= seg; s++) {
      const a = s / seg * TAU;
      pos.push(Math.sin(phi) * Math.cos(a), Math.cos(phi), Math.sin(phi) * Math.sin(a)); t.push(top ? 1 : 0);
    }
  }
  const c = seg + 1;
  for (let r = 0; r < rows - 1; r++) for (let s = 0; s < seg; s++) {
    const i = r * c + s;
    idx.push(i, i + 1, i + c, i + 1, i + c + 1, i + c);
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aT', new THREE.Float32BufferAttribute(t, 1));
  g.setIndex(idx);
  return g;
}

/** Estilos de mão: contorno normal, contorno na pinça, brilho e cor das faíscas. */
const STYLES = {
  quest: { id: 0, line: [.80, .96, 1], pinch: [.35, .72, 1], glow: [.35, .78, 1], sparks: [[.45, .8, 1], [1, 1, 1]] },
  neon: { id: 1, line: [1, .25, .85], pinch: [.2, 1, 1], glow: [1, .1, .75], sparks: [[1, .2, .8], [.1, 1, 1]] },
  robot: { id: 2, line: [.32, .36, .42], pinch: [1, .6, .15], glow: [1, .5, .1], sparks: [[1, .62, .15], [1, .95, .6]] },
  ghost: { id: 3, line: [.75, 1, .9], pinch: [1, 1, 1], glow: [.45, 1, .8], sparks: [[.6, 1, .85], [1, 1, 1]] },
  galaxy: { id: 4, line: [.72, .45, 1], pinch: [1, .6, .95], glow: [.5, .25, 1], sparks: [[.65, .4, 1], [1, .55, .9]] },
};
const BODY = /* glsl */`
  float h2(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  void main() {
    vec3 N = normalize(vN), V = normalize(-vPos); float f = pow(1. - abs(dot(N, V)), 2.2), fade = smoothstep(0., .5, vF), a; vec3 c;
    if (uStyle == 1) {
      c = mix(vec3(1., .12, .72), vec3(.08, .95, 1.), .5 + .5 * sin(vPos.y * 26. + vPos.x * 17. + uTime * 1.6)); c *= .8 + f; a = .10 + f * .8 + .10 * smoothstep(.85, 1., sin(vPos.y * 90. - uTime * 7.));
    } else if (uStyle == 2) {
      vec3 L = normalize(vec3(.35, .8, .55)); float d = max(dot(N, L), 0.), s = pow(max(dot(reflect(-L, N), V), 0.), 36.), joint = smoothstep(.17, .11, min(vT, 1. - vT)), seam = smoothstep(.045, .025, abs(vT - .5));
      c = mix(vec3(.55, .60, .68), vec3(.10, .115, .15), joint) * (.30 + .8 * d) + s * .85 + f * vec3(.18, .30, .42); c = mix(c, vec3(1., .52, .10) * (1.1 + uPinch * .7 + .25 * sin(uTime * 4.)), seam); a = .97; fade = smoothstep(0., .25, vF);
    } else if (uStyle == 3) {
      float w = sin(vPos.x * 70. + uTime * 1.7) * sin(vPos.y * 55. - uTime * 1.2) * sin(vPos.z * 60. + uTime); c = mix(vec3(.50, 1., .84), vec3(1.), f); a = .11 + f * .6 + w * .12; fade *= .75 + .25 * sin(uTime * 1.3);
    } else if (uStyle == 4) {
      vec2 q = gl_FragCoord.xy / 9., i = floor(q); float r = h2(i), st = step(.9, r) * smoothstep(.42, .0, length(fract(q) - .5)) * (.5 + .5 * sin(uTime * 3. + r * 60.));
      float n = .5 + .5 * sin(vPos.x * 34. + sin(vPos.y * 27. + uTime * .5) * 1.7), m = .5 + .5 * sin(vPos.y * 38. - uTime * .7 + n * 2.); c = mix(vec3(.07, .03, .24), vec3(.62, .13, .62), n * n); c = mix(c, vec3(.10, .34, .92), m * m * .7) + st * 1.3 + f * vec3(.62, .40, 1.) * .8; a = .88;
    } else { c = mix(vec3(.36, .74, 1.), vec3(.88, .98, 1.), f); a = .13 + f * .5; }
    gl_FragColor = vec4(c, a * fade * uAlpha);
  }`;

/** Faíscas e anel do portal, no espaço da câmera, por cima de tudo. */
class Sparks {
  constructor(scene, uEye, n = 420) {
    this.n = n; this.i = 0; this.live = 0; this.p = new Float32Array(n * 3); this.v = new Float32Array(n * 3); this.c = new Float32Array(n * 3); this.a = new Float32Array(n * 2); this.t = new Float32Array(n * 2);
    const g = new THREE.BufferGeometry(), at = (k, a, s) => g.setAttribute(k, new THREE.BufferAttribute(a, s).setUsage(THREE.DynamicDrawUsage)); at('position', this.p, 3); at('aC', this.c, 3); at('aA', this.a, 2);
    this.uPx = { value: 600 };
    this.mesh = new THREE.Points(g, new THREE.ShaderMaterial({
      uniforms: { uPx: this.uPx, uEye, uDeep: this.uDeep = { value: 1 } }, transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: EYE + 'attribute vec3 aC; attribute vec2 aA; uniform float uPx; varying vec4 vC; void main(){ vC = vec4(aC, aA.x); gl_PointSize = aA.x > 0. ? min(40., aA.y * uPx / max(.05, -position.z)) : 0.; gl_Position = eye(position); }',
      fragmentShader: 'varying vec4 vC; void main(){ float d = length(gl_PointCoord - .5) * 2., g = pow(max(0., 1. - d), 1.9); gl_FragColor = vec4(mix(vC.rgb, vec3(1.), g * .8), g * vC.a); }',
    }));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 15; scene.add(this.mesh);
  }
  emit(x, y, z, vx, vy, vz, c, size, life) { const i = this.i; this.i = (i + 1) % this.n; this.p.set([x, y, z], i * 3); this.v.set([vx, vy, vz], i * 3); this.c.set(c, i * 3); this.a[i * 2 + 1] = size; this.t[i * 2] = this.t[i * 2 + 1] = life; this.live = Math.max(this.live, life); }
  burst(x, y, z, colors, n, speed, size, life) { for (let k = 0; k < n; k++) { const a = Math.random() * TAU, u = Math.random() * 2 - 1, r = Math.sqrt(1 - u * u), s = speed * (.25 + Math.random() * .75); this.emit(x, y, z, Math.cos(a) * r * s, u * s + speed * .25, Math.sin(a) * r * s * .5, colors[k % colors.length], size * (.5 + Math.random()), life * (.5 + Math.random() * .6)); } }
  update(dt) {
    if ((this.mesh.visible = this.live > 0) === false) return; this.live -= dt; const { p, v, a, t } = this, drag = Math.exp(-3 * dt);
    for (let i = 0; i < this.n; i++) { if (t[i * 2] <= 0) { a[i * 2] = 0; continue; } t[i * 2] -= dt; const o = i * 3; v[o] *= drag; v[o + 1] = v[o + 1] * drag - .55 * dt; v[o + 2] *= drag; p[o] += v[o] * dt; p[o + 1] += v[o + 1] * dt; p[o + 2] += v[o + 2] * dt; a[i * 2] = Math.max(0, t[i * 2] / t[i * 2 + 1]); }
    const g = this.mesh.geometry.attributes; g.position.needsUpdate = g.aC.needsUpdate = g.aA.needsUpdate = true;
  }
}

export class HandRenderer {
  constructor(canvas) {
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, stencil: true, premultipliedAlpha: true });
    this.renderer.setClearColor(0, 0);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(60, 1, .02, 30);
    this.canvas = canvas;
    this.shown = true;
    this.uStyle = { value: 0 }; this.uTime = { value: 0 }; this.lines = { line: { value: new THREE.Vector3() }, pinch: { value: new THREE.Vector3() }, glow: { value: new THREE.Vector3() } }; this.setStyle('quest');
    this.uEye = { value: new THREE.Vector4(0, 0, 0, 0) }; this.uNear = { value: 1 }; this.eyes = null;
    this.models = { left: this.#build(0), right: this.#build(1), gaze: this.#build(2, true) };
    this.fx = new Sparks(this.scene, this.uEye); this.sparks = true; this.was = {}; this.last = 0;
    // Anel de fogo do portal: um retângulo do tamanho da tela, só desenhado durante a troca de ambiente.
    this.ring = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      uniforms: { uC: { value: new THREE.Vector2() }, uR: { value: 0 }, uK: { value: 0 }, uTime: this.uTime, uSize: { value: new THREE.Vector2(1, 1) }, uA: { value: new THREE.Vector3(1, .55, .15) }, uB: { value: new THREE.Vector3(.3, .7, 1) } }, transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
      fragmentShader: /* glsl */`varying vec2 vUv; uniform vec2 uC, uSize; uniform float uR, uK, uTime; uniform vec3 uA, uB;
        float h(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
        float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
        void main() {
          vec2 p = vec2(vUv.x, 1. - vUv.y) * uSize - uC; float d = length(p), a = atan(p.y, p.x); vec2 q = vec2(cos(a), sin(a));
          float w = n(q * 3. + vec2(uTime * 2.2, -uTime)) * 13. + n(q * 9. - uTime * 3.) * 7. - 9., e = d - uR + w;
          float core = exp(-e * e / 26.), fire = exp(-abs(e) / 17.) * (.35 + .9 * n(vec2(a * 9. + uTime * 5., d * .05 - uTime * 6.))), halo = exp(-abs(e) / 58.) * .24;
          vec3 c = mix(uA, uB, .5 + .5 * sin(a * 2. + uTime * 4.)); vec3 o = c * (fire + halo) + mix(c, vec3(1.), .8) * core; float m = clamp(max(o.r, max(o.g, o.b)), .0001, 1.); gl_FragColor = vec4(o / m, m * uK);   // alfa = brilho: o que não brilha fica transparente
        }`,
    }));
    this.ring.frustumCulled = false; this.ring.renderOrder = 16; this.ring.visible = false; this.scene.add(this.ring);
  }
  setStyle(name) { const s = this.style = STYLES[name] || STYLES.quest; this.uStyle.value = s.id; const T = s === STYLES.quest && this.tint; Object.keys(this.lines).forEach((k, i) => this.lines[k].value.fromArray(T ? T[i] : s[k])); if (T) this.style = { ...s, sparks: this.tintSparks }; this.styleName = name; }
  /** Cor do tema no estilo padrão das mãos: [contorno, pinça, brilho]. */
  setTint(t, sparks) { this.tint = t; this.tintSparks = sparks; this.setStyle(this.styleName); }
  /** Anel do portal em (x, y), raio r em pixels; k vai de 0 a 1. null apaga. */
  portal(o, view) {
    if (this.eyes) o = null; this.ring.visible = !!o; if (!o) return; const u = this.ring.material.uniforms; u.uC.value.set(o.x, o.y); u.uR.value = o.r; u.uK.value = o.k; u.uSize.value.set(view.W, view.H); if (o.colors) { u.uA.value.fromArray(o.colors[0]); u.uB.value.fromArray(o.colors[1]); }
    for (let i = 0; i < 7; i++) { const a = Math.random() * TAU, c = Math.cos(a), s = Math.sin(a), x = (o.x + c * o.r - view.W / 2) / view.f, y = -(o.y + s * o.r - view.H / 2) / view.f, k = .35 + Math.random() * .7; this.fx.emit(x, y, -1, -s * k + c * .2, -c * k - s * .2, 0, (o.colors || STYLES.robot.sparks)[i % 2], .02, .55); }
  }

  /** only: só a mira, sem mão (a do olhar, no VR Box). */
  #build(order, only = false) {
    const geo = capsuleGeometry(), n = BONES.length;
    const A = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage);
    const B = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage);
    const P = new Float32Array(n * 4);
    BONES.forEach(([a, b, ra, rb], i) => P.set([ra, rb, FADE[a], FADE[b]], i * 4));
    geo.setAttribute('iA', A); geo.setAttribute('iB', B);
    geo.setAttribute('iP', new THREE.InstancedBufferAttribute(P, 4));
    geo.instanceCount = n;

    // Pele: duas faces por placa, uma de cada lado, na espessura dos ossos vizinhos.
    const skin = new THREE.BufferGeometry(), nv = SKIN.length * 6, sp = new THREE.BufferAttribute(new Float32Array(nv * 3), 3).setUsage(THREE.DynamicDrawUsage), sn = new THREE.BufferAttribute(new Float32Array(nv * 3), 3).setUsage(THREE.DynamicDrawUsage), sf = new Float32Array(nv);
    SKIN.forEach((t, i) => t.forEach((a, j) => { sf[i * 6 + j] = sf[i * 6 + 3 + j] = FADE[a]; }));
    skin.setAttribute('position', sp); skin.setAttribute('aN', sn); skin.setAttribute('aFade', new THREE.BufferAttribute(sf, 1));

    const group = new THREE.Group(), uAlpha = { value: 0 }, uPinch = { value: 0 }, uDeep = { value: 1 }, { uEye, uNear } = this;
    const add = (inflate, frag, opts, ro) => {
      const m = new THREE.ShaderMaterial({
        uniforms: { uEye, uDeep, uInflate: { value: inflate }, uAlpha, uPinch, uStyle: this.uStyle, uTime: this.uTime, uLine: this.lines.line, uLine2: this.lines.pinch, uGlow: this.lines.glow }, vertexShader: CAPSULE_VERT,
        fragmentShader: `varying vec3 vN, vPos; varying float vF, vT; uniform float uAlpha, uPinch, uTime; uniform int uStyle; uniform vec3 uLine, uLine2, uGlow; ${frag.includes('void main') ? frag : `void main(){ ${frag} }`}`,
        transparent: true, ...opts,
      });
      const mesh = new THREE.Mesh(geo, m), sm = m.clone(); sm.uniforms = m.uniforms; sm.vertexShader = SKIN_VERT; sm.side = THREE.DoubleSide; const flat = new THREE.Mesh(skin, sm);
      for (const x of [mesh, flat]) { x.frustumCulled = false; x.renderOrder = ro * 2 + order; group.add(x); }
    };
    const S = THREE;
    // 1) silhueta no stencil e na profundidade  2) corpo translúcido  3) contorno e dois halos,
    // cada um só onde o stencil ainda é zero: a união das cápsulas vira um contorno único.
    add(0, 'gl_FragColor = vec4(0.);', { colorWrite: false, stencilWrite: true, stencilRef: 1, stencilFunc: S.AlwaysStencilFunc, stencilZPass: S.ReplaceStencilOp }, 0);
    add(0, BODY, { depthWrite: false, depthFunc: S.LessEqualDepth }, 1);
    const shell = { depthTest: false, depthWrite: false, stencilWrite: true, stencilRef: 0, stencilFunc: S.EqualStencilFunc, stencilZPass: S.IncrementStencilOp };
    add(.0015, 'gl_FragColor = vec4(mix(uLine, uLine2, uPinch), .95 * smoothstep(.05, .55, vF) * uAlpha);', shell, 2);
    add(.0042, 'gl_FragColor = vec4(uGlow, .26 * smoothstep(.1, .6, vF) * uAlpha);', shell, 3);
    add(.0080, 'gl_FragColor = vec4(uGlow * .8, .11 * smoothstep(.1, .6, vF) * uAlpha);', shell, 4);

    const quad = new THREE.PlaneGeometry(1, 1);
    const glow = () => {
      const m = new THREE.Mesh(quad, new THREE.ShaderMaterial({
        uniforms: { uA: { value: 0 }, uEye, uDeep }, transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending,
        vertexShader: EYE + 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = eye((modelViewMatrix * vec4(position, 1.)).xyz); }',
        fragmentShader: 'varying vec2 vUv; uniform float uA; void main(){ float d = length(vUv - .5) * 2.; float g = pow(max(0., 1. - d), 2.4); gl_FragColor = vec4(mix(vec3(.3, .75, 1.), vec3(1.), g), g * uA); }',
      }));
      m.renderOrder = 12; m.frustumCulled = false; group.add(m);
      return m;
    };
    const tips = [glow(), glow()];

    const rayGeo = new THREE.BufferGeometry();
    const rayPos = new THREE.BufferAttribute(new Float32Array(12), 3).setUsage(THREE.DynamicDrawUsage);
    rayGeo.setAttribute('position', rayPos);
    rayGeo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 0, 1, 1, 0, 1, 1], 2));
    rayGeo.setIndex([0, 1, 2, 2, 1, 3]);
    const ray = new THREE.Mesh(rayGeo, new THREE.ShaderMaterial({
      uniforms: { uAlpha, uPinch, uEye, uDeep: uNear }, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: EYE + 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = eye(position); }',
      fragmentShader: `varying vec2 vUv; uniform float uAlpha, uPinch; void main(){
        float edge = 1. - abs(vUv.y - .5) * 2.; float along = smoothstep(0., .25, vUv.x) * mix(1., .25, smoothstep(.55, 1., vUv.x));
        gl_FragColor = vec4(mix(vec3(1.), vec3(.35, .72, 1.), uPinch), edge * along * (.5 + uPinch * .45) * uAlpha); }`,
    }));
    ray.frustumCulled = false; ray.renderOrder = 13; group.add(ray);

    const cursor = new THREE.Mesh(quad, new THREE.ShaderMaterial({
      uniforms: { uEye, uDeep: uNear, uAlpha, uPinch, uPress: { value: 0 }, uHold: { value: 0 }, uHot: { value: 0 }, uPing: { value: 0 } },
      transparent: true, depthTest: false, depthWrite: false,
      vertexShader: EYE + 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = eye((modelViewMatrix * vec4(position, 1.)).xyz); }',
      fragmentShader: /* glsl */`
        varying vec2 vUv; uniform float uAlpha, uPinch, uPress, uHold, uHot, uPing;
        float ring(float d, float r, float w) { return smoothstep(w + .025, w - .025, abs(d - r)); }
        void main() {
          vec2 p = (vUv - .5) * 2.; float d = length(p);
          float r = mix(mix(.44, .52, uHot), .2, uPinch), w = mix(.045, .075, uPinch);
          vec3 blue = vec3(.16, .52, 1.);
          vec3 col = mix(vec3(1.), blue * 1.25, smoothstep(.45, 1., uPinch));
          float a = ring(d, r, w);
          a = max(a, smoothstep(r, r - .06, d) * mix(.10, .95, uPress));          // miolo preenche no clique
          col = mix(col, vec3(1.), uPress * smoothstep(.16, .04, d));
          float shade = smoothstep(r + .3, r, d) * .32;                           // sombra para ler sobre fundo claro
          float ang = atan(p.x, p.y) / 6.28318 + .5; ang = fract(ang + .5);
          float h = ring(d, .82, .06) * step(ang, uHold) * step(.001, uHold);
          vec3 c = mix(vec3(0., .05, .12), col, a); float al = max(a, shade);
          c = mix(c, vec3(.55, .82, 1.), h); al = max(al, h);
          float wave = ring(d, mix(.95, .3, uPing), .05) * uPing;                 // onda que confirma o clique
          c = mix(c, vec3(.6, .88, 1.), wave); al = max(al, wave);
          gl_FragColor = vec4(c, al * uAlpha);
        }`,
    }));
    cursor.frustumCulled = false; cursor.renderOrder = 14; group.add(cursor);

    if (only) for (const x of group.children) x.visible = x === cursor;
    this.scene.add(group);
    return { group, A, B, sp, sn, uAlpha, uPinch, uDeep, tips, ray, rayPos, cursor, only };
  }

  resize(W, H, dpr, vFovDeg) {
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(W, H, false);
    this.setFov(W / H, vFovDeg);
  }
  setFov(aspect, vFovDeg) {
    this.camera.aspect = aspect; this.camera.fov = vFovDeg; this.camera.updateProjectionMatrix();
  }

  /** eyes: os dois olhos do VR Box ({ eyes, W, H, far, spot }); null desenha uma vez só. */
  render(hands, view, pointerEnabled, box = null) {
    const now = performance.now(), dt = Math.min(.05, (now - this.last) / 1000); this.last = now; this.uTime.value = (now / 1000) % 1000;
    this.eyes = box; const seen = new Set(hands.map(h => h.side));
    for (const h of hands) {
      if (h.gaze) continue; const c = h.cam, on = h.pinching && h.visible;
      if (on && !this.was[h.side] && this.sparks) this.fx.burst((c[12] + c[24]) / 2, (c[13] + c[25]) / 2, (c[14] + c[26]) / 2, this.style.sparks, 20, .30, .0052, .5);
      this.was[h.side] = on;
    }
    this.fx.uPx.value = view.f * this.renderer.getPixelRatio(); this.fx.update(dt);
    const any = hands.some(h => h.alpha > .01) || this.fx.live > 0 || this.ring.visible;
    if (any !== this.shown) { this.shown = any; this.canvas.style.visibility = any ? 'visible' : 'hidden'; }
    if (!any) return;
    for (const k in this.models) if (!seen.has(k)) this.models[k].group.visible = false;
    for (const h of hands) this.#pose(this.models[h.side], h, view, pointerEnabled);
    if (!box) { if (this.uEye.value.w) { this.uEye.value.set(0, 0, 0, 0); this.renderer.setScissorTest(false); } this.renderer.render(this.scene, this.camera); return; }
    const R = this.renderer, { W, H } = box, half = W / 2, P = this.camera.projectionMatrix, n0 = .02; R.setScissorTest(true);
    box.eyes.forEach((E, n) => {
      P.makePerspective(-E.cx / E.f * n0, (half - E.cx) / E.f * n0, H / 2 / E.f * n0, -H / 2 / E.f * n0, n0, 30); this.camera.projectionMatrixInverse.copy(P).invert(); this.uEye.value.set(E.side * IPD_M / 2, E.curve, 0, 1);
      for (const h of hands) this.#aimAt(this.models[h.side], h, view, box, n);
      R.setViewport(n * half, 0, half, H); R.setScissor(n * half, 0, half, H); R.render(this.scene, this.camera);
    });
  }
  /** No VR Box a mira precisa cair, em cada olho, no mesmo ponto do painel que o HTML desenhou ali. */
  #aimAt(m, h, view, box, n) {
    if (!m.cursor.visible || !m.to) return; const E = box.eyes[n], D = -m.to.z, s = E.side * IPD_M / 2, q = box.spot(m.to, h.hitObj, n), k = unbend(q.x * q.x + q.y * q.y, E.curve);
    this.#pointer(m, view, q.x * k * D + s, -q.y * k * D, D);
  }

  /** Estica as placas de pele entre os ossos. Normais somadas por ponto, para a palma sair lisa e não facetada. */
  #skin(m, c) {
    const P = m.sp.array, N = m.sn.array, n = SKIN.length, sum = (this._sk ??= new Float32Array(FADE.length * 3)).fill(0);
    for (let i = 0; i < n; i++) {
      const [i0, i1, i2] = SKIN[i], a = i0 * 3, b = i1 * 3, d = i2 * 3, ax = c[b] - c[a], ay = c[b + 1] - c[a + 1], az = c[b + 2] - c[a + 2], bx = c[d] - c[a], by = c[d + 1] - c[a + 1], bz = c[d + 2] - c[a + 2]; let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
      if (nx * c[a] + ny * c[a + 1] + nz * c[a + 2] > 0) { nx = -nx; ny = -ny; nz = -nz; }                       // sempre a face que olha para a câmera
      for (const k of [a, b, d]) { sum[k] += nx; sum[k + 1] += ny; sum[k + 2] += nz; }
    }
    for (let i = 0; i < n; i++) for (let j = 0; j < 3; j++) {
      const k = SKIN[i][j], o = k * 3, l = Math.hypot(sum[o], sum[o + 1], sum[o + 2]) || 1, r = GIRTH[k];
      for (let x = 0; x < 3; x++) { const u = sum[o + x] / l, f = i * 18 + j * 3 + x; N[f] = u; N[f + 9] = -u; P[f] = c[o + x] + u * r; P[f + 9] = c[o + x] - u * r; }
    }
    m.sp.needsUpdate = m.sn.needsUpdate = true;
  }

  #pose(m, h, view, pointerEnabled) {
    m.group.visible = h.alpha > .01;
    if (!m.group.visible) return; if (m.only) { this.#mark(m, h, view, pointerEnabled); return; }
    const c = this._c ??= new Float32Array(FADE.length * 3); c.set(h.cam); EXTRA.forEach(([a, b, k], i) => { for (let x = 0; x < 3; x++) c[63 + i * 3 + x] = c[a * 3 + x] + (c[b * 3 + x] - c[a * 3 + x]) * k; });
    BONES.forEach(([a, b], i) => {
      m.A.array.set(c.subarray(a * 3, a * 3 + 3), i * 3);
      m.B.array.set(c.subarray(b * 3, b * 3 + 3), i * 3);
    });
    m.A.needsUpdate = m.B.needsUpdate = true; this.#skin(m, c);
    m.uAlpha.value = h.alpha; m.uPinch.value += (h.strength - m.uPinch.value) * .45;

    // Sobre a imagem plana da sala, a luva vai para a mesma distância dela; no mundo virtual fica onde a mão está.
    m.uDeep.value = this.eyes?.flat ? this.eyes.far / Math.max(.05, -c[27 + 2]) : 1; this.fx.uDeep.value = m.uDeep.value;
    [4, 8].forEach((id, i) => {
      const t = m.tips[i], s = .036 + h.strength * .026;
      t.position.set(c[id * 3], c[id * 3 + 1], c[id * 3 + 2]); t.scale.setScalar(s);
      t.material.uniforms.uA.value = (.5 + h.strength * .5) * h.alpha;
    });

    this.#mark(m, h, view, pointerEnabled);
  }

  /** Mira e raio. */
  #mark(m, h, view, pointerEnabled) {
    const show = pointerEnabled && h.pointing || !!h.gaze, c = m.only ? null : this._c; if (m.only) m.uAlpha.value = h.alpha;
    m.ray.visible = show && !m.only; m.cursor.visible = show;
    if (!show) return;
    // Perto de um botão, a mira encosta nele: o que se vê é exatamente o que será clicado.
    const want = h.snap && !h.pinching ? h.snap : null;
    if (!h.pinching) { h.snapX += ((want ? want.x - h.cursor.x : 0) - h.snapX) * .4; h.snapY += ((want ? want.y - h.cursor.y : 0) - h.snapY) * .4; }
    const D = h.hitDist, ex = (h.cursor.x + h.snapX - view.W / 2) / view.f * D, ey = -(h.cursor.y + h.snapY - view.H / 2) / view.f * D;
    (m.to ??= new THREE.Vector3()).set(ex, ey, -D); if (c) (m.from ??= new THREE.Vector3()).set(c[12] + c[24], c[13] + c[25], c[14] + c[26]).multiplyScalar(.5 * m.uDeep.value);
    if (!this.eyes) this.#pointer(m, view, ex, ey, D);
    const u = m.cursor.material.uniforms;
    u.uPress.value += ((h.pinching ? 1 : 0) - u.uPress.value) * .5;
    u.uHot.value += ((h.hot ? 1 : 0) - u.uHot.value) * .3;
    u.uHold.value = Math.max(h.hold, h.palmProgress);
    h.ping *= .88; if (h.ping < .02) h.ping = 0; u.uPing.value = h.ping;
  }
  #pointer(m, view, ex, ey, D) {
    m.cursor.position.set(ex, ey, -D); m.cursor.scale.setScalar((this.eyes ? 27 : 46) / view.f * D); if (m.only) return; const { x: sx, y: sy, z: sz } = m.from;

    // Fita voltada para a câmera, com a mesma largura em pixels nas duas pontas.
    const p1x = -sx / sz, p1y = -sy / sz, p2x = ex / D, p2y = ey / D;
    let nx = -(p2y - p1y), ny = p2x - p1x; const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
    const thin = this.eyes ? .7 : 1, w1 = 1.5 * thin / view.f * -sz, w2 = 1.1 * thin / view.f * D, a = m.rayPos.array;
    a.set([sx + nx * w1, sy + ny * w1, sz, sx - nx * w1, sy - ny * w1, sz, ex + nx * w2, ey + ny * w2, -D, ex - nx * w2, ey - ny * w2, -D]);
    m.rayPos.needsUpdate = true;
  }
}

export { HOLD_MENU_S };
