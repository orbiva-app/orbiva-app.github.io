/**
 * jarvis-theme.js: a trilha própria do Jarvis, um rock de garagem feito aqui mesmo: duas guitarras, baixo e bateria.
 *
 * Ela fica embaixo da voz durante as notícias (no iPhone, o volume de um vídeo do YouTube não pode ser baixado pela página)
 * e toma o lugar do clipe quando não há internet. É desenhada uma vez só, em segundo plano, e depois repete.
 */
const BPM = 126, S16 = 60 / BPM / 4, BARS = 8, LEN = BARS * 16 * S16;
const E2 = 82.41, up = n => E2 * 2 ** (n / 12);
/** Riff: [passo, nota em semitons acima do mi, duração em passos, abafada]. Duas partes de dois compassos. */
const A = [[0, 0, 2.6], [3, 0, 1, 1], [4, 0, 1, 1], [5, 0, 1, 1], [6, 3, 1.8], [8, 0, 1, 1], [9, 0, 1, 1], [10, 6, 1.7], [12, 5, 2.6], [15, 0, 1, 1], [16, 0, 1.8], [18, 0, 1, 1], [19, 0, 1, 1], [20, 8, 3.6], [24, 10, 2.7], [27, 10, 1, 1], [28, 11, 1.8], [30, 7, 1.8]];
const B = [[0, 8, 3.7], [4, 8, 1, 1], [5, 8, 1, 1], [6, 8, 1.8], [8, 10, 3.7], [12, 10, 1, 1], [13, 10, 1, 1], [14, 11, 1.8], [16, 12, 5.6], [22, 7, 1.8], [24, 3, 1.8], [26, 5, 1.8], [28, 6, 1.8], [30, 7, 1.8]];
const LEAD = [[0, 24], [3, 27], [6, 31], [8, 30], [11, 27], [14, 24], [16, 26], [19, 31], [22, 34], [24, 36], [27, 34], [30, 31]];

export function render(rate = 32000) {
  const C = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(2, Math.ceil(LEN * rate), rate), out = C.createDynamicsCompressor(); out.threshold.value = -14; out.ratio.value = 5; out.attack.value = .004; out.release.value = .12; out.connect(C.destination);
  const noise = C.createBuffer(1, rate, rate), nd = noise.getChannelData(0); for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
  const curve = new Float32Array(1024).map((_, i) => { const x = i / 512 - 1; return Math.tanh(x * 7 + .35) * .92; }), wire = (...n) => { n.reduce((a, b) => (a.connect(b), b)); return n[0]; };
  const flt = (type, f, q = .7) => { const b = C.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; }, amp = v => { const g = C.createGain(); g.gain.value = v; return g; };
  // Duas guitarras gravadas “duas vezes”, uma de cada lado, com o alto-falante imitado por filtros.
  const amps = [-.75, .75].map(pan => { const drive = C.createWaveShaper(); drive.curve = curve; drive.oversample = '2x'; const p = C.createStereoPanner(); p.pan.value = pan; const mid = flt('peaking', 850, .9); mid.gain.value = 5; const input = amp(.55); wire(input, flt('highpass', 95), drive, mid, flt('lowpass', 3900, .9), flt('lowpass', 5200), amp(.20), p, out); return input; });
  const chord = (t, n, len, mute) => amps.forEach((bus, side) => {
    const e = amp(0), at = t + (side ? .006 : 0) + Math.random() * .003, d = mute ? S16 * .62 : len * S16, tone = flt('lowpass', mute ? 620 : 5200); e.gain.setValueAtTime(0, at); e.gain.linearRampToValueAtTime(mute ? .62 : .5, at + .004); e.gain.setTargetAtTime(mute ? 0 : .34, at + .012, mute ? .035 : .5); e.gain.setTargetAtTime(0, at + d, .018); wire(e, tone, bus);
    for (const k of mute ? [0, 7] : [0, 7, 12]) { const o = C.createOscillator(); o.type = 'sawtooth'; o.frequency.value = up(n + k); o.detune.value = (side ? 7 : -6) + Math.random() * 5; o.connect(e); o.start(at); o.stop(at + d + .14); }
  });
  const bass = (t, n, len) => { const e = amp(0), o = C.createOscillator(); o.type = 'sawtooth'; o.frequency.value = up(n) / 2; e.gain.setValueAtTime(0, t); e.gain.linearRampToValueAtTime(.42, t + .006); e.gain.setTargetAtTime(.24, t + .03, .12); e.gain.setTargetAtTime(0, t + len * S16 * .92, .02); wire(o, flt('lowpass', 520, 1.1), e, out); o.start(t); o.stop(t + len * S16 + .12); };
  const hit = (t, d, g, type, f, q) => { const s = C.createBufferSource(), e = amp(0); s.buffer = noise; e.gain.setValueAtTime(g, t); e.gain.exponentialRampToValueAtTime(.0008, t + d); wire(s, flt(type, f, q), e, out); s.start(t, Math.random() * .4, d + .02); };
  const drum = (t, f, to, d, g) => { const o = C.createOscillator(), e = amp(0); o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(to, t + d * .45); e.gain.setValueAtTime(g, t); e.gain.exponentialRampToValueAtTime(.001, t + d); wire(o, e, out); o.start(t); o.stop(t + d + .02); };
  const lead = (t, n, len) => { const e = amp(0), p = C.createStereoPanner(); p.pan.value = Math.sin(t * 3) * .3; e.gain.setValueAtTime(0, t); e.gain.linearRampToValueAtTime(.075, t + .01); e.gain.setTargetAtTime(0, t + len * S16 * .8, .07); for (const c of [-8, 8]) { const o = C.createOscillator(); o.type = 'square'; o.frequency.value = up(n); o.detune.value = c; o.connect(e); o.start(t); o.stop(t + len * S16 + .4); } wire(e, flt('lowpass', 2600, 1.4), p, out); };

  for (let two = 0; two < BARS / 2; two++) {
    const t0 = two * 32 * S16, part = two === 1 || two === 3 ? B : A;
    for (const [s, n, len, mute] of part) { chord(t0 + s * S16, n, len, mute); bass(t0 + s * S16, n, len); }
    if (two >= 2) LEAD.forEach(([s, n], i) => lead(t0 + s * S16, n - (two === 3 && s > 15 ? 0 : 0), ((LEAD[i + 1]?.[0] ?? 32) - s)));
    for (let s = 0; s < 32; s++) {
      const t = t0 + s * S16, b = s % 16, fill = two === 3 && s >= 26;
      if ([0, 6, 8].includes(b) || (b === 11 && s > 15)) drum(t, 150, 44, .24, .95);
      if (b === 4 || b === 12 || fill) { drum(t, 230, 150, .12, .35); hit(t, .17, .5, 'bandpass', 1900, .6); }
      if (s % 2 === 0) hit(t, b % 4 === 2 ? .09 : .035, .13, 'highpass', 7800, .8);
    }
    if (two % 2 === 0) hit(t0, 1.5, .26, 'highpass', 4300, .4);
  }
  return C.startRendering();
}

/** Toca a trilha em volta, com dois volumes: cheia e por baixo da voz. */
export class Theme {
  constructor(sound) { this.sound = sound; }
  prepare() { return this.ready ??= Promise.resolve().then(() => render()).then(b => (this.buf = b), e => { console.info('[trilha]', e); this.ready = null; return null; }); }
  async play(low = false, fade = .5) {
    const buf = this.buf || await this.prepare(), { ctx, master } = this.sound; if (!buf || !ctx) return false; if (this.src) { this.under(low); return true; }
    const t = ctx.currentTime, src = this.src = ctx.createBufferSource(), f = this.f = ctx.createBiquadFilter(), g = this.g = ctx.createGain(); src.buffer = buf; src.loop = true; f.type = 'lowpass'; f.frequency.value = low ? 900 : 16000; g.gain.value = 0; g.gain.setTargetAtTime(low ? .13 : .62, t, fade / 3); src.connect(f).connect(g).connect(master); src.start(); return true;
  }
  under(low) { if (!this.src) return; const t = this.sound.ctx.currentTime; this.g.gain.setTargetAtTime(low ? .13 : .62, t, .18); this.f.frequency.setTargetAtTime(low ? 900 : 16000, t, .15); }
  stop(fade = 1.2) { const { src, g } = this; this.src = null; if (!src) return; g.gain.cancelScheduledValues(0); g.gain.setTargetAtTime(0, this.sound.ctx.currentTime, fade / 4); setTimeout(() => { try { src.stop(); } catch { /* já parou */ } g.disconnect(); }, fade * 1000 + 200); }
}
