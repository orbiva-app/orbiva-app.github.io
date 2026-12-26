/**
 * name-spotter.js: reconhece uma palavra só, a que a pessoa ensinou, dentro do aparelho.
 *
 * É a reserva do Jarvis para quando o navegador não oferece o ditado (acontece em alguns iPhones com o app na Tela de
 * Início) ou quando o ditado apita a cada vez que liga (Android). A pessoa diz o nome três vezes; daí em diante cada
 * fala curta é comparada com essas três. Nenhum som é guardado nem enviado: só ficam os números que descrevem o timbre.
 */
const HOP = .010, BANDS = 26, COEF = 12, LOW = 110, HIGH = 6800;
export const LOOSE = 1.5, FLOOR = 4, CEIL = 5.3, NEAR = 1.2;           // folga sobre a diferença entre as três gravações, e os limites dela

/** Som contínuo → um conjunto de números a cada 10 ms (coeficientes mel-cepstrais). */
export class Features {
  constructor(rate) {
    this.rate = rate; this.hop = Math.round(rate * HOP); this.n = 1; while (this.n < rate * .023) this.n *= 2;
    const { n } = this, mel = f => 2595 * Math.log10(1 + f / 700), inv = m => 700 * (10 ** (m / 2595) - 1), a = mel(LOW), b = mel(Math.min(HIGH, rate * .45));
    this.win = Float32Array.from({ length: n }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / (n - 1)));
    const edge = Array.from({ length: BANDS + 2 }, (_, i) => inv(a + (b - a) * i / (BANDS + 1)) * n / rate);
    this.bank = Array.from({ length: BANDS }, (_, k) => { const [l, c, r] = [edge[k], edge[k + 1], edge[k + 2]], out = []; for (let i = Math.ceil(l); i <= r; i++) out.push([i, i < c ? (i - l) / (c - l) : (r - i) / (r - c)]); return out.length ? out : [[Math.round(c), 1]]; });
    this.dct = Array.from({ length: COEF }, (_, q) => Float32Array.from({ length: BANDS }, (_, k) => Math.cos(Math.PI * (q + 1) * (k + .5) / BANDS) * (1 + 11 * Math.sin(Math.PI * (q + 1) / 22)) / 12));
    this.re = new Float32Array(n); this.im = new Float32Array(n); this.tail = new Float32Array(0); this.pre = 0;
  }
  #fft() {
    const { re, im, n } = this;
    for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { const t = re[i]; re[i] = re[j]; re[j] = t; } }
    for (let len = 2; len <= n; len <<= 1) { const w = -2 * Math.PI / len, half = len >> 1; for (let k = 0; k < half; k++) { const c = Math.cos(w * k), s = Math.sin(w * k); for (let i = k; i < n; i += len) { const j = i + half, x = re[j] * c - im[j] * s, y = re[j] * s + im[j] * c; re[j] = re[i] - x; im[j] = im[i] - y; re[i] += x; im[i] += y; } } }
  }
  /** Devolve as medidas completas até aqui: [{ e: volume em dB, c: coeficientes }]. */
  push(chunk) {
    const all = new Float32Array(this.tail.length + chunk.length), out = []; all.set(this.tail); all.set(chunk, this.tail.length); let at = 0;
    for (; at + this.n <= all.length; at += this.hop) {
      let sum = 0; for (let i = 0; i < this.n; i++) { const x = all[at + i]; sum += x * x; this.re[i] = (x - .95 * (i ? all[at + i - 1] : x)) * this.win[i]; this.im[i] = 0; } this.#fft();
      const m = this.bank.map(b => { let s = 0; for (const [i, w] of b) s += (this.re[i] ** 2 + this.im[i] ** 2) * w; return Math.log(s + 1e-7); });
      out.push({ e: 10 * Math.log10(sum / this.n + 1e-10), c: Float32Array.from(this.dct, d => { let s = 0; for (let k = 0; k < BANDS; k++) s += d[k] * m[k]; return s; }) });
    }
    this.tail = all.slice(at); return out;
  }
}

/** Tira a média: some o que é da sala e do microfone, fica o que é da fala. */
export function level(frames) { const m = new Float32Array(COEF); for (const f of frames) for (let i = 0; i < COEF; i++) m[i] += f[i] / frames.length; return frames.map(f => f.map((x, i) => x - m[i])); }

/**
 * Diferença entre o nome guardado (a) e o começo de uma fala (b), esticando ou encolhendo o tempo. O nome precisa caber
 * inteiro, mas a fala pode continuar depois dele: “Jarvis, abre o Questub” também vale.
 */
export function warp(a, b) {
  const n = a.length, m = Math.min(b.length, Math.ceil(n * 1.6)); if (m < n * .6) return Infinity;
  let prev = new Float32Array(m + 1).fill(Infinity), cur = new Float32Array(m + 1), pl = new Uint16Array(m + 1), cl = new Uint16Array(m + 1); prev[0] = 0;
  for (let i = 1; i <= n; i++) {
    cur.fill(Infinity); const mid = i, wide = Math.max(8, n * .34);
    for (let j = Math.max(1, Math.floor(mid - wide)); j <= Math.min(m, Math.ceil(mid * 1.25 + wide)); j++) {
      const p = a[i - 1], q = b[j - 1]; let d = 0; for (let k = 0; k < COEF; k++) { const x = p[k] - q[k]; d += x * x; } d = Math.sqrt(d);
      let best = prev[j - 1], len = pl[j - 1]; if (prev[j] + .35 < best) { best = prev[j] + .35; len = pl[j]; } if (cur[j - 1] + .35 < best) { best = cur[j - 1] + .35; len = cl[j - 1]; }
      cur[j] = best + d; cl[j] = len + 1;
    }
    [prev, cur] = [cur, prev]; [pl, cl] = [cl, pl];
  }
  let out = Infinity; for (let j = Math.floor(n * .6); j <= m; j++) if (prev[j] < Infinity) out = Math.min(out, prev[j] / pl[j]); return out;
}

/** Corta o som contínuo em falas, comparando com o barulho de fundo do lugar. */
export class Cutter {
  constructor() { this.floor = -60; this.on = 0; this.off = 0; this.seg = null; this.pre = []; this.seen = 0; }
  /** Devolve a fala quando ela termina ou quando já é longa o bastante para conter o nome. */
  push({ e, c }) {
    if (e < -88) { if (!this.seg) { this.seen = 0; this.on = 0; this.pre.length = 0; } e = Math.max(e, this.floor); }       // microfone ainda abrindo: silêncio digital não é o som do lugar
    this.seen++; this.lv = (this.lv ?? e) + (e - (this.lv ?? e)) * .04; this.floor += (e - this.floor) * (this.seen < 25 ? .3 : e < this.floor ? .12 : this.seg ? .0008 : .006); const loud = e > this.floor + 9 && e > -68;
    if (!this.seg) { this.pre.push(c); if (this.pre.length > 7) this.pre.shift(); this.on = loud ? this.on + 1 : 0; if (this.on >= 4) { this.seg = this.pre.slice(-7); this.off = 0; this.sent = false; this.on = 0; } return null; }
    this.seg.push(c); this.off = loud ? 0 : this.off + 1; const end = this.off >= 20, long = this.seg.length >= 125;
    if (end) { const s = this.seg.slice(0, this.seg.length - this.off + 3); this.seg = null; this.pre = []; return this.sent || s.length < 18 ? null : { frames: s, whole: true }; }
    if (this.seg.length > 260) { this.floor = this.lv; this.seg = null; this.pre = []; return null; }                          // barulho que não para: vira o fundo
    if (long && !this.sent) { this.sent = true; return { frames: this.seg.slice(), whole: false }; } return null;
  }
}

export class NameSpotter {
  constructor() { this.names = []; this.limit = 0; this.onname = this.onnear = null; this.turn = 0; this.level = 0; this.nearT = -1e9; try { const d = JSON.parse(localStorage.getItem('hz.jarvis.name')); if (d?.names?.length >= 3) { this.names = d.names.map(n => n.map(f => Float32Array.from(f, x => x / 100))); this.limit = d.limit; } } catch { /* ainda não ensinado */ } }
  get ready() { return this.names.length >= 3; }
  /** Compara uma fala com as gravações. Vale a média das duas mais parecidas. */
  score(frames) { const d = this.names.map(n => warp(n, level(frames.slice(0, Math.ceil(n.length * 1.25))))).sort((a, b) => a - b); return (d[0] + d[1]) / 2; }
  hears(frames) { return this.ready && this.score(frames) < this.limit; }
  /** Guarda as três gravações e calcula a tolerância pela diferença entre elas. Devolve false se elas não combinam. */
  teach(list, slack = 0) {
    const T = list.map(level), d = [warp(T[0], T[1]), warp(T[0], T[2]), warp(T[1], T[2])], mean = d.reduce((a, b) => a + b, 0) / 3; if (!(mean < CEIL + .3 + slack)) { const k = d.indexOf(Math.min(...d)); this.pair = d[k] < CEIL + slack ? [[0, 1], [0, 2], [1, 2]][k] : null; return false; }
    this.names = T; this.limit = Math.min(CEIL + slack / 2, Math.max(FLOOR, mean * LOOSE)); this.wanted = null; this.#keep(); return true;
  }
  /** Uma fala que a pessoa confirmou vira mais um exemplo: ele aprende os outros tons dela. Ficam as três primeiras e as duas últimas. */
  grow(frames) { this.names.push(level(frames)); if (this.names.length > 5) this.names.splice(3, 1); this.#keep(); }
  #keep() {
    try { localStorage.setItem('hz.jarvis.name', JSON.stringify({ limit: this.limit, names: this.names.map(n => n.map(f => Array.from(f, x => Math.round(x * 100)))) })); } catch { /* sem armazenamento */ }
  }
  /** Ensina o nome. step(n): quantas vezes já ouviu; -2 ou -1: não combinaram, e valem só duas ou uma. Resolve true quando aprendeu. */
  learn(step) { this.forget(); return new Promise(done => { this.wanted = { list: [], step, done, t: 0, miss: 0 }; }); }
  forget() { const w = this.wanted; this.wanted = null; w?.done(false); }

  feed(chunk) {
    for (const f of this.feat.push(chunk)) {
      if (f.e > -88) this.live = true; const s = this.cut.push(f), up = Math.min(1, Math.max(0, (f.e - this.cut.floor - 6) / 26)); this.level += (up - this.level) * (up > this.level ? .5 : .04); if (!s) continue; const L = this.wanted, now = performance.now();
      if (!L) {
        if (!this.ready) continue; const d = this.score(s.frames); if (d < this.limit) { this.nearT = -1e9; this.onname?.(); continue; }
        // Parecido, mas não o bastante: pergunta. Se a próxima também parecer, era o nome.
        if (!s.whole || s.frames.length < 24 || s.frames.length > 115 || d > this.limit * NEAR) continue; if (now - this.nearT < 8000) { this.nearT = -1e9; this.grow(s.frames); this.onname?.(); } else { this.nearT = now; this.onnear?.(); } continue;
      }
      if (now - L.t > 15000) L.list = []; L.t = now;
      if (!s.whole || s.frames.length < 24 || s.frames.length > 115) { L.step?.(L.list.length, true); continue; }
      L.list.push(s.frames); if (L.list.length < 3) { L.step?.(L.list.length); continue; }
      // Uma das três destoou: ficam as duas parecidas e falta uma. A cada tropeço ele aceita um pouco mais de diferença.
      if (this.teach(L.list, Math.min(1.2, L.miss * .4))) { L.step?.(3); L.done(true); } else { L.miss++; L.list = this.pair ? this.pair.map(i => L.list[i]) : [L.list[2]]; L.step?.(this.pair ? -2 : -1); }
    }
  }
  /** Precisa rodar uma vez dentro de um toque: o iPhone só deixa o som correr se ele nasceu ali. */
  prime() { if (this.room?.state === 'closed') this.room = null; const C = window.AudioContext || window.webkitAudioContext; if (!C) return; try { this.room ??= new C(); this.room.resume().catch(() => {}); } catch { this.room = null; } }
  /** Liga o microfone. live fica verdadeiro quando o som começa mesmo a chegar, o que pode levar um segundo. Lança o erro do navegador se a pessoa não permitir. */
  async start() {
    if (this.stream || this.opening) return; const run = this.run = {}; this.opening = true;
    try {
      const turn = this.turn % 3, st = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: turn > 0, noiseSuppression: false, autoGainControl: true } });
      if (this.run !== run) { st.getTracks().forEach(t => t.stop()); return; } this.stream = st; this.t0 = performance.now(); if (this.way != null && this.way !== turn) { this.room?.close().catch(() => {}); this.room = null; } this.way = turn; this.prime(); const ctx = this.room;
      this.feat = new Features(ctx.sampleRate); this.cut = new Cutter(); const src = ctx.createMediaStreamSource(st), hush = ctx.createGain(); hush.gain.value = 0;
      let node; try {
        if (turn === 2) throw new Error('outro caminho');
        const code = 'registerProcessor("tap", class extends AudioWorkletProcessor { constructor() { super(); this.b = new Float32Array(1024); this.n = 0; } process([i]) { const c = i[0]; if (c) for (let k = 0; k < c.length; k++) { this.b[this.n++] = c[k]; if (this.n === 1024) { this.port.postMessage(this.b.slice()); this.n = 0; } } return true; } });';
        if (!ctx.tap) { const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' })); await ctx.audioWorklet.addModule(url); URL.revokeObjectURL(url); ctx.tap = true; } node = new AudioWorkletNode(ctx, 'tap'); node.port.onmessage = e => this.run === run && this.feed(e.data);
      } catch { node = ctx.createScriptProcessor(1024, 1, 1); node.onaudioprocess = e => this.run === run && this.feed(e.inputBuffer.getChannelData(0)); }
      if (this.run !== run) return; src.connect(node).connect(hush).connect(ctx.destination); this.node = node; this.links = [src, node, hush];
    } finally { if (this.run === run) this.opening = false; }
  }
  stop() { this.run = null; this.opening = this.live = false; this.level = 0; this.stream?.getTracks().forEach(t => t.stop()); this.links?.forEach(n => n.disconnect()); this.room?.suspend?.().catch(() => {}); this.stream = this.node = this.links = null; }
}
