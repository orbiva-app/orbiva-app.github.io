/**
 * name-spotter.js: reconhece uma palavra só, a que a pessoa ensinou, dentro do aparelho.
 *
 * É a reserva do Jarvis para quando o navegador não oferece o ditado (acontece em alguns iPhones com o app na Tela de
 * Início) ou quando o ditado apita a cada vez que liga (Android). A pessoa diz o nome três vezes; daí em diante cada
 * fala curta é comparada com essas três. Nenhum som é guardado nem enviado: só ficam os números que descrevem o timbre.
 */
const HOP = .010, WIN = .025, BANDS = 26, COEF = 12, LOW = 110, HIGH = 6800;
/**
 * Régua, medida com vozes em ritmos, tons, salas e ruídos diferentes: a mesma pessoa repetindo o nome fica por volta de .68,
 * as outras palavras por volta de 1.1. Até LIMIT é o nome; dali até ASK ele pergunta. O primeiro número de cada par vale para
 * quem fala sempre igual, o segundo para quem varia mais. Num lugar silencioso o desenho da fala tem mais relevo e as outras
 * palavras se afastam (1.3 ou mais): ali o limite sobe junto com o relevo, até CALM.
 */
export const LIMIT = [.75, .84], ASK = 1.13, ALIKE = .95, CALM = 1.1, RELIEF = .42, SHORT = 22, LONG = 135;

/** Som contínuo → a energia em cada faixa de frequência, a cada 10 ms. */
export class Features {
  constructor(rate) {
    this.rate = rate; this.hop = Math.round(rate * HOP); this.w = Math.round(rate * WIN); this.n = 1; while (this.n < this.w) this.n *= 2;
    const { n, w } = this, mel = f => 2595 * Math.log10(1 + f / 700), inv = m => 700 * (10 ** (m / 2595) - 1), a = mel(LOW), b = mel(Math.min(HIGH, rate * .45));
    this.win = Float32Array.from({ length: w }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / (w - 1)));
    const edge = Array.from({ length: BANDS + 2 }, (_, i) => inv(a + (b - a) * i / (BANDS + 1)) * n / rate);
    this.bank = Array.from({ length: BANDS }, (_, k) => { const [l, c, r] = [edge[k], edge[k + 1], edge[k + 2]], out = []; for (let i = Math.ceil(l); i <= r; i++) out.push([i, i < c ? (i - l) / (c - l) : (r - i) / (r - c)]); return out.length ? out : [[Math.round(c), 1]]; });
    this.re = new Float32Array(n); this.im = new Float32Array(n); this.tail = new Float32Array(0);
  }
  #fft() {
    const { re, im, n } = this;
    for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { const t = re[i]; re[i] = re[j]; re[j] = t; } }
    for (let len = 2; len <= n; len <<= 1) { const w = -2 * Math.PI / len, half = len >> 1; for (let k = 0; k < half; k++) { const c = Math.cos(w * k), s = Math.sin(w * k); for (let i = k; i < n; i += len) { const j = i + half, x = re[j] * c - im[j] * s, y = re[j] * s + im[j] * c; re[j] = re[i] - x; im[j] = im[i] - y; re[i] += x; im[i] += y; } } }
  }
  /** Devolve as medidas completas até aqui: [{ e: volume em dB, m: energia por faixa }]. */
  push(chunk) {
    const all = new Float32Array(this.tail.length + chunk.length), out = [], { w } = this; all.set(this.tail); all.set(chunk, this.tail.length); let at = 0;
    for (; at + w <= all.length; at += this.hop) {
      let sum = 0; this.re.fill(0); this.im.fill(0); for (let i = 0; i < w; i++) { const x = all[at + i]; sum += x * x; this.re[i] = (x - .95 * (i ? all[at + i - 1] : x)) * this.win[i]; } this.#fft();
      out.push({ e: 10 * Math.log10(sum / w + 1e-10), m: Float32Array.from(this.bank, b => { let s = 0; for (const [i, g] of b) s += (this.re[i] ** 2 + this.im[i] ** 2) * g; return s; }) });
    }
    this.tail = all.slice(at); return out;
  }
}

const DCT = Array.from({ length: COEF }, (_, q) => Float32Array.from({ length: BANDS }, (_, k) => Math.cos(Math.PI * (q + 1) * (k + .5) / BANDS) * Math.sqrt(2 / BANDS)));
/** Uma fala recortada → o desenho dela. O ruído do lugar vira um piso, e a média sai: some o que é da sala e do microfone, fica o que é da voz. */
export function shape({ frames, quiet }) {
  const C = frames.map(m => { const l = m.map((v, k) => Math.log(v + .4 * quiet[k] + 1e-9)); return Float32Array.from(DCT, d => { let s = 0; for (let k = 0; k < BANDS; k++) s += d[k] * l[k]; return s; }); });
  const mean = new Float32Array(COEF); for (const c of C) for (let i = 0; i < COEF; i++) mean[i] += c[i] / C.length; return C.map(c => c.map((x, i) => x - mean[i]));
}

/**
 * Diferença entre o nome guardado (a) e o começo de uma fala (b), esticando ou encolhendo o tempo. O nome precisa caber
 * inteiro, mas a fala pode continuar depois dele: “Jarvis, abre o Questub” também vale.
 */
export function warp(a, b) {
  const n = a.length, m = Math.min(b.length, Math.ceil(n * 1.8)), wide = Math.max(10, n * .42); if (m < n * .5) return 9;
  let prev = new Float32Array(m + 1).fill(1e9), cur = new Float32Array(m + 1), pl = new Uint16Array(m + 1), cl = new Uint16Array(m + 1); prev[0] = 0;
  for (let i = 1; i <= n; i++) {
    cur.fill(1e9);
    for (let j = Math.max(1, Math.floor(i - wide)); j <= Math.min(m, Math.ceil(i * 1.3 + wide)); j++) {
      const p = a[i - 1], q = b[j - 1]; let d = 0; for (let k = 0; k < COEF; k++) { const x = p[k] - q[k]; d += x * x; } d = Math.sqrt(d / COEF);
      let best = prev[j - 1], len = pl[j - 1]; if (prev[j] + .1 < best) { best = prev[j] + .1; len = pl[j]; } if (cur[j - 1] + .1 < best) { best = cur[j - 1] + .1; len = cl[j - 1]; }
      cur[j] = best + d; cl[j] = len + 1;
    }
    [prev, cur] = [cur, prev]; [pl, cl] = [cl, pl];
  }
  let out = 9; for (let j = Math.floor(n * .55); j <= m; j++) if (prev[j] < 1e8) out = Math.min(out, prev[j] / pl[j]); return out;
}
/** Tem o tamanho de um nome? */
export const fits = s => s.frames.length >= SHORT && s.frames.length <= LONG;
/** Quanto a fala varia em volta da própria média. */
export const relief = form => Math.sqrt(form.reduce((a, c) => a + c.reduce((s, x) => s + x * x, 0) / COEF, 0) / form.length);
const both = (a, b) => (warp(a, b) + warp(b, a)) / 2;

/** Corta o som contínuo em falas, comparando com o barulho de fundo do lugar. */
export class Cutter {
  constructor() { this.floor = -60; this.on = 0; this.off = 0; this.seg = null; this.pre = []; this.seen = 0; this.quiet = null; }
  /** Devolve a fala quando ela termina ou quando já é longa o bastante para conter o nome. */
  push({ e, m }) {
    if (e < -88) { if (!this.seg) { this.seen = 0; this.on = 0; this.pre.length = 0; } e = Math.max(e, this.floor); }       // microfone ainda abrindo: silêncio digital não é o som do lugar
    this.seen++; this.lv = (this.lv ?? e) + (e - (this.lv ?? e)) * .04; this.floor += (e - this.floor) * (this.seen < 25 ? .3 : e < this.floor ? .12 : this.seg ? .0008 : .006); const loud = e > this.floor + 9 && e > -68;
    if (!this.seg) {
      if (!loud) { this.quiet ??= m.slice(); const k = this.seen < 25 ? .2 : .04; for (let i = 0; i < m.length; i++) this.quiet[i] += (m[i] - this.quiet[i]) * k; }
      this.pre.push(m); if (this.pre.length > 7) this.pre.shift(); this.on = loud ? this.on + 1 : 0; if (this.on >= 4) { this.seg = this.pre.slice(-7); this.off = 0; this.sent = false; this.on = 0; } return null;
    }
    this.seg.push(m); this.off = loud ? 0 : this.off + 1; const end = this.off >= 20, long = this.seg.length >= LONG, give = (frames, whole) => ({ frames, whole, quiet: (this.quiet || m).slice() });
    if (end) { const s = this.seg.slice(0, this.seg.length - this.off + 3); this.seg = null; this.pre = []; return this.sent || s.length < 18 ? null : give(s, true); }
    if (this.seg.length > 260) { this.floor = this.lv; this.seg = null; this.pre = []; return null; }                          // barulho que não para: vira o fundo
    if (long && !this.sent) { this.sent = true; return give(this.seg.slice(), false); } return null;
  }
}

const KEY = 'hz.jarvis.nome';
export class NameSpotter {
  constructor() { this.names = []; this.limit = 0; this.onname = this.onnear = null; this.turn = 0; this.level = 0; this.nearT = -1e9; try { const d = JSON.parse(localStorage.getItem(KEY)); if (d?.names?.length >= 3) { this.names = d.names.map(n => n.map(f => Float32Array.from(f, x => x / 100))); this.limit = d.limit; } } catch { /* ainda não ensinado */ } }
  get ready() { return this.names.length >= 3; }
  /** Compara uma fala com as gravações. Vale a média das duas mais parecidas. */
  score(form) { const d = this.names.map(n => warp(n, form)).sort((a, b) => a - b); return (d[0] + d[1]) / 2; }
  /** O limite para esta fala. */
  bar(form) { this.span ??= this.names.reduce((a, n) => a + relief(n), 0) / this.names.length; return Math.max(this.limit, Math.min(CALM, RELIEF * Math.min(this.span, relief(form)))); }
  /** 'nome', 'talvez' ou ''. */
  judge(s, form = shape(s)) { if (!this.ready) return ''; const d = this.score(form), lim = this.bar(form); return d < lim ? 'nome' : d < lim * ASK && s.whole && fits(s) ? 'talvez' : ''; }
  /** Escolhe, entre 3 e 5 gravações, as três mais parecidas. Só devolve false se ainda vale pedir mais uma; na quinta, aceita sempre. */
  teach(list) {
    const n = list.length, D = list.map((a, i) => list.map((b, j) => (j > i ? both(a, b) : 0))); let best = null;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) for (let k = j + 1; k < n; k++) { const mean = (D[i][j] + D[i][k] + D[j][k]) / 3, top = Math.max(D[i][j], D[i][k], D[j][k]); if (!best || mean < best.mean) best = { mean, top, T: [i, j, k] }; }
    if (!best || (best.top > Math.max(ALIKE, RELIEF * 1.1 * relief(list[0])) && n < 5)) return false;
    this.names = best.T.map(i => list[i]); this.limit = Math.min(LIMIT[1], Math.max(LIMIT[0], best.mean * 1.2)); this.wanted = null; this.#keep(); return true;
  }
  /** Uma fala que a pessoa confirmou vira mais um exemplo: ele aprende os outros tons dela. Ficam as três primeiras e as três últimas. */
  grow(form) { this.names.push(form); if (this.names.length > 6) this.names.splice(3, 1); this.#keep(); }
  #keep() { this.span = null; try { localStorage.setItem(KEY, JSON.stringify({ limit: this.limit, names: this.names.map(n => n.map(f => Array.from(f, x => Math.round(x * 100)))) })); } catch { /* sem armazenamento */ } }
  /** Ensina o nome. step(n, aviso): quantas vezes já ouviu; aviso 'curta': não valeu; 'outra': saíram diferentes, falta mais uma. Resolve true quando aprendeu. */
  learn(step) { this.forget(); return new Promise(done => { this.wanted = { list: [], step, done, t: 0 }; }); }
  forget() { const w = this.wanted; this.wanted = null; w?.done(false); }

  feed(chunk) {
    for (const f of this.feat.push(chunk)) {
      if (f.e > -88) this.live = true; const s = this.cut.push(f), up = Math.min(1, Math.max(0, (f.e - this.cut.floor - 6) / 26)); this.level += (up - this.level) * (up > this.level ? .5 : .04); if (!s) continue; const L = this.wanted, now = performance.now();
      if (!L) {
        if (!this.ready) continue; const form = shape(s), r = this.judge(s, form); if (!r) continue;
        // Parecido, mas não o bastante: pergunta. Se a próxima também parecer, era o nome, e esse jeito de falar fica guardado.
        if (r === 'talvez' && now - this.nearT > 9000) { this.nearT = now; this.onnear?.(); continue; }
        if (r === 'talvez') this.grow(form); this.nearT = -1e9; this.onname?.(); continue;
      }
      if (now - L.t > 20000) L.list = []; if (!s.whole || !fits(s)) { L.step?.(Math.min(2, L.list.length), 'curta'); continue; }
      L.t = now; L.list.push(shape(s)); if (L.list.length < 3) L.step?.(L.list.length); else if (this.teach(L.list)) { L.step?.(3); L.done(true); } else L.step?.(2, 'outra');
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
