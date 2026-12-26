/**
 * sound-fx.js: todos os sons são sintetizados com Web Audio, sem arquivos.
 * Cada efeito é uma receita curta em RECIPES, montada com tone() e noise().
 */

const RECIPES = {
  // ---- Interface ----
  hover: s => s.tone({ f: 1850, to: 2050, d: .035, g: .035, type: 'sine' }),
  press: s => { s.tone({ f: 620, to: 420, d: .05, g: .16, type: 'triangle' }); s.noise({ d: .016, g: .07, ff: 4200, q: 1.2 }); },
  click: s => { s.tone({ f: 980, to: 1320, d: .07, g: .15, rev: .25 }); s.tone({ f: 1960, d: .05, g: .05, at: .012 }); },
  back: s => { s.tone({ f: 880, to: 620, d: .09, g: .13, rev: .2 }); },
  key: s => { s.tone({ f: 1250 + Math.random() * 130, to: 760, d: .03, g: .11, type: 'triangle' }); s.noise({ d: .012, g: .1, ff: 5200, q: .9 }); },
  toggle: s => { s.tone({ f: 740, d: .06, g: .12 }); s.tone({ f: 1110, d: .09, g: .11, at: .055, rev: .25 }); },
  open: s => { [523, 784, 1175].forEach((f, i) => s.tone({ f, d: .24, g: .075, at: i * .045, rev: .5 })); s.noise({ d: .26, g: .035, ff: 900, ft: 4200, q: .8 }); },
  close: s => { [1046, 698, 466].forEach((f, i) => s.tone({ f, d: .17, g: .07, at: i * .04, rev: .35 })); s.noise({ d: .2, g: .03, ff: 3600, ft: 700, q: .8 }); },
  menuOpen: s => { s.tone({ f: 392, to: 587, d: .2, g: .13, rev: .45 }); s.tone({ f: 1175, d: .26, g: .06, at: .07, rev: .5 }); },
  menuClose: s => { s.tone({ f: 587, to: 370, d: .18, g: .12, rev: .35 }); },
  grab: s => { s.tone({ f: 240, to: 360, d: .09, g: .2, type: 'triangle' }); s.noise({ d: .04, g: .05, ff: 1800 }); },
  release: s => { s.tone({ f: 380, to: 220, d: .11, g: .18, type: 'triangle' }); },
  scan: s => { s.noise({ d: 1.1, g: .06, ff: 300, ft: 5200, q: 1.4, rev: .5 }); [330, 440, 587, 880].forEach((f, i) => s.tone({ f, d: .5, g: .06, at: i * .16, rev: .6 })); },
  recenter: s => { s.noise({ d: .42, g: .07, ff: 500, ft: 3200, q: 1.6, rev: .4 }); [440, 660, 880].forEach((f, i) => s.tone({ f, d: .28, g: .075, at: .1 + i * .06, rev: .55 })); },
  toMR: s => { s.noise({ d: .7, g: .13, ff: 2800, ft: 350, q: .7, rev: .35 }); s.tone({ f: 660, to: 440, d: .5, g: .09, rev: .5 }); },
  toVR: s => { s.noise({ d: .7, g: .13, ff: 350, ft: 3200, q: .7, rev: .35 }); s.tone({ f: 330, to: 660, d: .5, g: .09, rev: .5 }); },
  notify: s => { s.tone({ f: 880, d: .16, g: .1, rev: .45 }); s.tone({ f: 1318, d: .28, g: .09, at: .1, rev: .55 }); },
  error: s => { s.tone({ f: 330, d: .13, g: .13, type: 'triangle' }); s.tone({ f: 247, d: .22, g: .13, at: .11, type: 'triangle', rev: .2 }); },
  handOn: s => s.tone({ f: 1320, to: 1760, d: .11, g: .035, rev: .4 }),
  handOff: s => s.tone({ f: 1320, to: 880, d: .11, g: .028, rev: .3 }),
  startup: s => {
    s.noise({ d: 1.9, g: .06, ff: 200, ft: 2600, q: .6, a: .7, rev: .6 });
    [[261.6, 0], [392, .16], [523.3, .32], [784, .52], [1174.7, .74]].forEach(([f, at]) => {
      s.tone({ f, d: 1.7 - at, g: .1, at, a: .03, rev: .8 });
      s.tone({ f: f * 2.002, d: 1.2 - at, g: .025, at, a: .05, rev: .8 });
    });
    s.tone({ f: 65.4, d: 2, g: .22, a: .1 });
  },
  bounce: (s, o) => s.tone({ f: 190 + (o.v || 0) * 40, to: 90, d: .09, g: Math.min(.22, .04 + (o.v || 0) * .04), type: 'triangle', pan: o.pan }),
  pop: s => { s.tone({ f: 420, to: 1250, d: .08, g: .13 }); },

  whoosh: s => { s.noise({ d: .55, g: .16, ff: 300, ft: 2400, q: .9, a: .12, rev: .5 }); s.tone({ f: 90, to: 240, d: .6, g: .12, type: 'sawtooth', lp: 500, lpTo: 1600, a: .1, rev: .5 }); [659, 988, 1318].forEach((f, i) => s.tone({ f, d: .5, g: .05, at: .22 + i * .07, rev: .8 })); },

  // ---- Loja e temas ----
  install: s => { [523, 659, 784, 1046].forEach((f, i) => s.tone({ f, d: .3, g: .09, at: i * .07, rev: .5 })); s.tone({ f: 2093, d: .4, g: .03, at: .3, rev: .8 }); },
  skin: s => { s.noise({ d: .9, g: .07, ff: 400, ft: 4200, q: .8, a: .2, rev: .5 }); [262, 330, 392, 523, 659].forEach((f, i) => s.tone({ f, d: .6, g: .07, at: i * .06, rev: .7 })); },

  // ---- Jarvis ----
  jvBoot: s => { s.tone({ f: 38, to: 118, d: 1.9, a: .5, g: .4, type: 'sawtooth', lp: 260, lpTo: 1100, bus: 'fx', rev: .4 }); s.noise({ d: 1.7, a: .9, g: .12, ff: 240, ft: 5200, q: 1.2, rev: .6, bus: 'fx' }); [220, 330, 440, 660, 880, 1320].forEach((f, i) => s.tone({ f, d: .5, g: .06, at: .85 + i * .085, rev: .7, bus: 'fx' })); s.tone({ f: 65, to: 41, d: 1.1, g: .5, at: 1.45, bus: 'fx' }); },
  jvTick: s => { s.tone({ f: 1480, d: .05, g: .09, rev: .3, bus: 'fx' }); s.tone({ f: 2220, d: .08, g: .05, at: .045, rev: .4, bus: 'fx' }); }, jvMiss: s => s.tone({ f: 330, to: 262, d: .2, g: .1, type: 'triangle', rev: .3, bus: 'fx' }),
  jvHear: s => { s.tone({ f: 880, d: .09, g: .11, rev: .4, bus: 'fx' }); s.tone({ f: 1320, d: .16, g: .1, at: .08, rev: .5, bus: 'fx' }); }, jvSkip: s => { s.noise({ d: .3, g: .12, ff: 3800, ft: 500, q: .9, rev: .3, bus: 'fx' }); s.tone({ f: 990, to: 440, d: .2, g: .1, rev: .3, bus: 'fx' }); },
  jvReady: s => { [440, 660, 990].forEach((f, i) => s.tone({ f, d: .4, g: .08, at: i * .08, rev: .7, bus: 'fx' })); s.tone({ f: 110, to: 42, d: 1.2, a: .02, g: .3, at: .1, bus: 'fx' }); }, jvAlarm: s => [0, .16, .32].forEach(at => s.tone({ f: 1175, d: .11, g: .2, at, rev: .3, type: 'triangle', bus: 'fx' })),

  // ---- Cama no oceano ----
  thunder: (s, o) => { const g = o.g || .34, r = { pan: o.pan, rev: .8, bus: o.amb ? 'amb' : 'fx' }; s.noise({ d: 4.6, a: .5, g: g * 1.5, ff: 210, ft: 60, q: .4, type: 'lowpass', ...r }); s.noise({ at: .9, d: 3.6, a: .7, g, ff: 130, ft: 50, q: .5, type: 'lowpass', ...r }); s.tone({ f: 46, to: 30, d: 3.4, a: .5, g: g * .8, ...r }); },
  dream: s => { [196, 246.9, 293.7, 370, 440, 587.3].forEach((f, i) => { s.tone({ f, d: 7.5 - i * .5, a: 1.6, at: i * .55, g: .045, rev: 1 }); s.tone({ f: f * 2.003, d: 5, a: 1.4, at: i * .55 + .3, g: .012, rev: 1 }); }); s.noise({ d: 9, a: 3, g: .05, ff: 260, ft: 900, q: .5, rev: .6 }); },
  land: s => { s.noise({ d: 1.5, a: .12, g: .16, ff: 700, ft: 200, q: .5, type: 'lowpass', rev: .5 }); [293.7, 440, 587.3].forEach((f, i) => s.tone({ f, d: 2.2, a: .05, at: i * .12, g: .05, rev: .9 })); },

  // ---- Arena ----
  crumble: (s, o) => { for (let i = 0; i < 7; i++) s.noise({ at: .08 + i * .07 + Math.random() * .05, d: .07, g: .22 - i * .02, ff: 500 + Math.random() * 1500, q: 2.5, pan: o.pan, bus: 'fx' }); s.noise({ d: .7, g: .4, ff: 900, ft: 90, q: .4, type: 'lowpass', pan: o.pan, rev: .3, bus: 'fx' }); s.tone({ f: 84, to: 30, d: .5, g: .5, pan: o.pan, bus: 'fx' }); },

  // ---- Sabre, basquete e bichinho ----
  slash: (s, o) => { s.noise({ d: .13, g: .34, ff: 2200, ft: 7200, q: 1.1, pan: o.pan, bus: 'fx' }); s.tone({ f: o.f || 520, to: (o.f || 520) * 2, d: .11, g: .17, type: 'sawtooth', lp: 4200, pan: o.pan, rev: .25, bus: 'fx' }); s.tone({ f: 120, to: 52, d: .10, g: .3, pan: o.pan, bus: 'fx' }); },
  miss: s => s.tone({ f: 150, to: 90, d: .16, g: .22, type: 'square', lp: 600, bus: 'fx' }),
  dribble: (s, o) => { const v = Math.min(1, (o.v || 1) / 5); s.tone({ f: 132, to: 62, d: .13, g: .10 + v * .42, pan: o.pan, bus: 'fx' }); s.noise({ d: .035, g: .05 + v * .16, ff: 900, q: 1, pan: o.pan, bus: 'fx' }); },
  rim: (s, o) => { [523, 1187, 1744].forEach((f, i) => s.tone({ f: f * (.98 + Math.random() * .04), d: .5 - i * .1, g: .13 - i * .03, type: 'triangle', pan: o.pan, rev: .3, bus: 'fx' })); s.noise({ d: .03, g: .2, ff: 3200, q: 2, pan: o.pan, bus: 'fx' }); },
  swish: (s, o) => { s.noise({ d: .28, g: .36, ff: 5200, ft: 1500, q: .7, pan: o.pan, rev: .25, bus: 'fx' }); [784, 1175].forEach((f, i) => s.tone({ f, d: .3, g: .1, at: .08 + i * .08, rev: .5, bus: 'fx' })); },
  buzzer: s => { [233, 311].forEach(f => s.tone({ f, d: .8, g: .18, type: 'sawtooth', lp: 1700, a: .02, bus: 'fx' })); },
  tick: (s, o) => s.tone({ f: o.hi ? 1320 : 880, d: .08, g: .16, rev: .2, bus: 'fx' }),
  meow: s => { s.tone({ f: 500, to: 720, d: .17, g: .06, type: 'sawtooth', lp: 900, lpTo: 2100, a: .04, rev: .3 }); s.tone({ f: 715, to: 430, d: .34, g: .06, at: .15, type: 'sawtooth', lp: 2100, lpTo: 700, a: .02, rev: .4 }); },
  whale: s => { [[196, 118, 2.3, 0], [104, 176, 1.9, 2.0], [262, 148, 2.6, 3.7]].forEach(([f, to, d, at]) => { s.tone({ f, to, d, g: .11, at, a: .5, lp: 700, rev: .9 }); s.tone({ f: f * 2.01, to: to * 2, d: d * .9, g: .03, at: at + .08, a: .6, lp: 900, rev: .9 }); }); },
  blow: s => { s.noise({ d: 1.5, g: .15, ff: 1500, ft: 500, q: .5, a: .05, rev: .6 }); s.noise({ d: .5, g: .10, ff: 260, q: .7, type: 'lowpass', rev: .4 }); },
  purr: s => { for (let i = 0; i < 9; i++) s.noise({ at: i * .045, d: .035, g: .10, ff: 180, q: 1.2, type: 'lowpass' }); },
  chirp: (s, o) => { const k = o.k || 1; s.tone({ f: 720 * k, to: 1180 * k, d: .09, g: .11, type: 'triangle', rev: .2 }); s.tone({ f: 1080 * k, to: 860 * k, d: .11, g: .09, at: .1, type: 'triangle', rev: .2 }); },
  munch: s => { for (let i = 0; i < 4; i++) s.noise({ at: i * .16, d: .05, g: .2, ff: 1500 + Math.random() * 900, q: 1.6 }); },
  shot: (s, o) => {
    const p = o.pan || 0, det = .96 + Math.random() * .08;
    s.tone({ f: 1750 * det, to: 170, d: .15, g: .2, type: 'sawtooth', lp: 5200, lpTo: 900, pan: p, bus: 'fx' });
    s.tone({ f: 190 * det, to: 48, d: .16, g: .42, type: 'sine', pan: p, bus: 'fx' });
    s.noise({ d: .09, g: .3, ff: 3600, ft: 700, q: .5, pan: p, rev: .3, bus: 'fx' });
  },
  shotHeavy: (s, o) => {
    s.tone({ f: 2300, to: 110, d: .23, g: .23, type: 'sawtooth', lp: 6200, lpTo: 600, pan: o.pan, rev: .3, bus: 'fx' });
    s.tone({ f: 150, to: 36, d: .26, g: .5, pan: o.pan, bus: 'fx' });
    s.noise({ d: .16, g: .34, ff: 2600, ft: 320, q: .4, pan: o.pan, rev: .4, bus: 'fx' });
  },
  empty: s => { s.noise({ d: .02, g: .3, ff: 2600, q: 4, bus: 'fx' }); s.tone({ f: 330, to: 210, d: .04, g: .13, type: 'square', lp: 1500, bus: 'fx' }); },
  hit: (s, o) => { s.tone({ f: 1500, to: 850, d: .05, g: .16, type: 'square', lp: 4200, pan: o.pan, bus: 'fx' }); s.noise({ d: .06, g: .2, ff: 5200, q: 1.5, pan: o.pan, bus: 'fx' }); },
  headshot: (s, o) => { s.tone({ f: 2093, d: .2, g: .17, pan: o.pan, rev: .4, bus: 'fx' }); s.tone({ f: 3136, d: .27, g: .1, at: .035, pan: o.pan, rev: .5, bus: 'fx' }); s.noise({ d: .05, g: .24, ff: 6500, q: 1, pan: o.pan, bus: 'fx' }); },
  shield: (s, o) => { s.tone({ f: 540, to: 680, d: .12, g: .13, type: 'triangle', pan: o.pan, rev: .3, bus: 'fx' }); s.noise({ d: .1, g: .1, ff: 2400, q: 7, pan: o.pan, bus: 'fx' }); },
  explosion: (s, o) => {
    const k = o.big ? 1.6 : 1;
    s.noise({ d: .55 * k, g: .5, ff: 2600, ft: 90, q: .3, pan: o.pan, rev: .4, bus: 'fx', type: 'lowpass' });
    s.tone({ f: 130, to: 28, d: .5 * k, g: .52, pan: o.pan, bus: 'fx' });
    s.noise({ d: .12, g: .22, ff: 5200, q: .7, pan: o.pan, bus: 'fx' });
  },
  reload: s => {
    // Trava, carregador saindo, carregador entrando e ferrolho: quatro estalos metálicos.
    const clank = (at, f, g) => { s.noise({ at, d: .035, g, ff: f, q: 5, bus: 'fx' }); s.tone({ at, f: f * .52, to: f * .4, d: .06, g: g * .35, type: 'square', lp: 3600, bus: 'fx', rev: .12 }); s.tone({ at, f: f * 1.31, d: .09, g: g * .13, bus: 'fx', rev: .2 }); };
    clank(0, 2100, .4); s.noise({ at: .05, d: .15, g: .08, ff: 1300, ft: 2700, q: 2, bus: 'fx' });
    clank(.34, 1500, .5); clank(.4, 2500, .3);
    s.noise({ at: .53, d: .09, g: .13, ff: 2200, ft: 3800, q: 2.5, bus: 'fx' }); clank(.63, 2900, .55); clank(.67, 1800, .36);
  },
  enemyShot: (s, o) => { s.tone({ f: 420, to: 950, d: .17, g: .12, type: 'sawtooth', lp: 2200, pan: o.pan, rev: .3, bus: 'fx' }); },
  charge: (s, o) => s.tone({ f: 160, to: 940, d: .7, g: .1, type: 'sawtooth', lp: 1700, a: .25, pan: o.pan, bus: 'fx' }),
  hurt: s => { s.tone({ f: 210, to: 55, d: .32, g: .45, type: 'sawtooth', lp: 900, bus: 'fx' }); s.noise({ d: .22, g: .3, ff: 800, ft: 200, q: .5, bus: 'fx' }); },
  portal: (s, o) => { s.tone({ f: 85, to: 270, d: .75, g: .15, type: 'sawtooth', lp: 700, lpTo: 2200, a: .15, pan: o.pan, rev: .5, bus: 'fx' }); s.noise({ d: .7, g: .08, ff: 400, ft: 2700, q: 3, a: .1, pan: o.pan, rev: .5, bus: 'fx' }); },
  power: s => [523, 659, 784, 1046, 1318].forEach((f, i) => s.tone({ f, d: .22, g: .12, at: i * .055, type: 'triangle', rev: .4, bus: 'fx' })),
  wave: s => { [196, 294, 392].forEach((f, i) => s.tone({ f, d: .5, g: .13, at: i * .11, type: 'sawtooth', lp: 1500, rev: .5, bus: 'fx' })); s.tone({ f: 58, d: .9, g: .3, bus: 'fx' }); },
  over: s => { [392, 330, 262, 196].forEach((f, i) => s.tone({ f, d: .6, g: .14, at: i * .2, type: 'sawtooth', lp: 1100, rev: .5, bus: 'fx' })); s.tone({ f: 49, d: 1.7, g: .32, at: .3, bus: 'fx' }); },
};

/** Som de cada mundo: ruído filtrado [corte, Q, ganho, ritmo, variação, tipo], notas graves [Hz, ganho, ritmo] e acasos. */
const AMBIENCE = {
  home: { noise: [[420, .4, .30, .11, .5], [2600, .8, .018, .07, .8, 'bandpass']], chance: s => { const f = 2300 + Math.random() * 900; for (let i = 0; i < 3; i++) s.tone({ f, d: .05, g: .02, at: i * .09, pan: Math.random() * 2 - 1, rev: .8, bus: 'amb' }); } },
  space: { noise: [[150, .8, .30, .05, .4]], drone: [[55, .11, .07], [82.6, .06, .05], [110.4, .035, .09]], chance: s => { const f = [440, 523, 659, 784][Math.floor(Math.random() * 4)]; s.tone({ f, d: 3, a: 1, g: .035, rev: 1, bus: 'amb', pan: Math.random() * 1.6 - .8 }); } },
  sea: { noise: [[260, 1, .62, .09, .55], [700, 3, .05, .21, .8, 'bandpass']], drone: [[48, .08, .06]], chance: s => { if (Math.random() < .35) s.tone({ f: 190 + Math.random() * 70, to: 120 + Math.random() * 160, d: 2.6, a: .7, g: .05, rev: 1, bus: 'amb' }); else for (let i = 0; i < 6; i++) s.tone({ f: 420 + i * 60 + Math.random() * 220, to: 900 + Math.random() * 500, d: .07, g: .035, at: i * .08 + Math.random() * .05, rev: .5, bus: 'amb' }); } },
  city: { noise: [[210, .5, .62, .06, .35], [900, .6, .05, .13, .8, 'bandpass']], drone: [[61, .03, .11]], chance: s => { const pan = Math.random() * 1.8 - .9; if (Math.random() < .6) s.noise({ d: 3.4, a: 1.5, g: .10, ff: 500, ft: 260, q: .7, pan, bus: 'amb' }); else [349, 440].forEach(f => s.tone({ f, d: .28, a: .03, g: .018, type: 'sawtooth', lp: 900, pan, rev: 1, bus: 'amb' })); } },
  bed: { rain: 1, noise: [[5200, .3, .15, .05, .18, 'highpass'], [1500, .5, .20, .07, .25, 'bandpass'], [330, .7, .34, .11, .6], [150, .8, .40, .08, .75]], chance: s => { const n = 5 + Math.floor(Math.random() * 7); for (let i = 0; i < n; i++) s.tone({ f: 620 + Math.random() * 900, to: 380 + Math.random() * 300, d: .045, g: .022 * (s.rainVol ?? 1), at: Math.random() * 1.1, pan: Math.random() * 1.6 - .8, rev: .25, bus: 'amb' }); } },
  snow: { noise: [[480, 2.4, .20, .08, .75, 'bandpass'], [190, .6, .34, .05, .6]], chance: s => { for (let i = 0; i < 5; i++) s.noise({ at: Math.random() * .7, d: .02, g: .10, ff: 1800 + Math.random() * 2600, q: 2, pan: -.3, bus: 'amb' }); } },
};

/** Intervalo mínimo entre repetições do mesmo som, em segundos. */
const MIN_GAP = { hover: .045, bounce: .05, hit: .03, key: .02 };

export class SoundFX {
  constructor() {
    this.ctx = null;
    this.volume = 0.8;
    this.last = {};
    this.music = null;
  }

  /** Precisa rodar dentro de um toque real para o iOS liberar o áudio. */
  async unlock() {
    if (!this.ctx) this.#build();
    // Sem isto a chave de silencioso do iPhone corta o Web Audio.
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* API opcional */ }
    if (this.ctx.state !== 'running') {
      const blip = this.ctx.createBufferSource();
      blip.buffer = this.ctx.createBuffer(1, 1, 22050);
      blip.connect(this.ctx.destination);
      blip.start();
      await this.ctx.resume();
    }
    return this.ctx.state === 'running';
  }

  #build() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = this.ctx = new Ctx({ latencyHint: 'interactive' });
    this.master = ctx.createGain();
    this.master.gain.value = this.volume;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -12; limiter.ratio.value = 9; limiter.attack.value = .002; limiter.release.value = .14;
    this.master.connect(limiter).connect(ctx.destination);

    this.buses = { ui: ctx.createGain(), fx: ctx.createGain(), music: ctx.createGain(), amb: ctx.createGain() }; this.buses.amb.gain.value = 0;
    this.buses.ui.gain.value = .9; this.buses.fx.gain.value = .75; this.buses.music.gain.value = .3;
    for (const b of Object.values(this.buses)) b.connect(this.master);

    // Reverb curto com resposta impulsiva gerada.
    const len = Math.floor(ctx.sampleRate * 1.3), ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.4);
    }
    this.reverb = ctx.createConvolver(); this.reverb.buffer = ir;
    const wet = ctx.createGain(); wet.gain.value = .38;
    this.reverb.connect(wet).connect(this.master);

    this.noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const n = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < n.length; i++) n[i] = Math.random() * 2 - 1;
  }

  get ready() { return !!this.ctx && !this.held && this.ctx.state === 'running'; }
  setVolume(v) {
    this.volume = v;
    if (this.ctx && !this.held) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, .02);
  }

  /** Prioridade para o vídeo: suspende todo o áudio do sistema, em vez de só abaixar. */
  hold(on) {
    if (this.held === on || !this.ctx) { this.held = on; return; }
    this.held = on; clearTimeout(this.holdT); const g = this.master.gain, t = this.ctx.currentTime;
    if (on) { g.setTargetAtTime(0, t, .09); this.holdT = setTimeout(() => this.held && this.ctx.suspend(), 420); }
    else this.resume().then(() => g.setTargetAtTime(this.volume, this.ctx.currentTime, .12));
  }
  async resume() { if (this.ctx && !this.held && this.ctx.state !== 'running') await this.ctx.resume().catch(() => {}); }

  /* ---- som do mundo virtual ---- */
  setAmbience(v) { this.ambVol = v; this.#ambLevel(); }
  /** Força da chuva: some só com o chiado, as ondas continuam. */
  setRain(v) { this.rainVol = .15 + v; if (this.amb?.rain) this.amb.rain.forEach(g => g.gain.setTargetAtTime(this.rainVol, this.ctx.currentTime, .3)); }
  /** name: mundo cujo som deve tocar, ou null. quiet: há um vídeo ou um jogo com som próprio. */
  ambience(name, quiet = false) {
    if (!this.ctx) return; if (this.quiet !== quiet) { this.quiet = quiet; this.#ambLevel(); }
    if (this.amb?.name === name || (!name && !this.amb)) return;
    const old = this.amb, t = this.ctx.currentTime; this.amb = null;
    if (old) { old.out.gain.setTargetAtTime(0, t, .4); setTimeout(() => { for (const n of old.nodes) { try { n.stop(); } catch { /* já parado */ } } old.out.disconnect(); }, 2400); }
    const A = AMBIENCE[name]; if (!A) return;
    const out = this.ctx.createGain(); out.gain.value = 0; out.gain.setTargetAtTime(1, t, 1.2); out.connect(this.buses.amb); this.amb = { name, out, nodes: [], next: t + 2, chance: A.chance };
    for (const [ff, q, g, rate, depth, type = 'lowpass'] of A.noise || []) {
      const src = this.ctx.createBufferSource(), f = this.ctx.createBiquadFilter(), amp = this.ctx.createGain(), lfo = this.ctx.createOscillator(), k = this.ctx.createGain(), k2 = this.ctx.createGain(); src.buffer = this.noiseBuf; src.loop = true; f.type = type; f.frequency.value = ff; f.Q.value = q; amp.gain.value = g; lfo.frequency.value = rate; k.gain.value = g * depth; k2.gain.value = ff * depth * .4;
      let end = out; if (A.rain && ff > 1000) { end = this.ctx.createGain(); end.gain.value = this.rainVol ?? 1; end.connect(out); (this.amb.rain ??= []).push(end); }
      src.connect(f).connect(amp).connect(end); lfo.connect(k).connect(amp.gain); lfo.connect(k2).connect(f.frequency); src.start(t, Math.random()); lfo.start(); this.amb.nodes.push(src, lfo);
    }
    for (const [fq, g, rate] of A.drone || []) { const o = this.ctx.createOscillator(), amp = this.ctx.createGain(), lfo = this.ctx.createOscillator(), k = this.ctx.createGain(); o.frequency.value = fq; amp.gain.value = g; lfo.frequency.value = rate; k.gain.value = g * .7; o.connect(amp).connect(out); lfo.connect(k).connect(amp.gain); o.start(); lfo.start(); this.amb.nodes.push(o, lfo); }
  }
  #ambLevel() { if (this.ctx) this.buses.amb.gain.setTargetAtTime(this.quiet ? 0 : (this.ambVol ?? .5) * .9, this.ctx.currentTime, .3); }

  play(name, opts = {}) {
    if (!this.ctx || this.held || this.volume <= 0) return;
    if (this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    if (now - (this.last[name] ?? -1) < (MIN_GAP[name] ?? .012)) return;
    this.last[name] = now;
    RECIPES[name]?.(this, opts);
  }

  #out(gainNode, { pan, rev, bus = 'ui' }) {
    let node = gainNode;
    if (pan) {
      const p = this.ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, pan));
      node = gainNode.connect(p);
    }
    node.connect(this.buses[bus]);
    if (rev) {
      const send = this.ctx.createGain();
      send.gain.value = rev;
      node.connect(send).connect(this.reverb);
    }
  }

  #env(g, t, a, d) {
    const amp = this.ctx.createGain();
    amp.gain.setValueAtTime(.0001, t);
    amp.gain.exponentialRampToValueAtTime(Math.max(.0002, g), t + a);
    amp.gain.exponentialRampToValueAtTime(.0001, t + Math.max(a + .01, d));
    return amp;
  }

  tone({ f, to, d, g, at = 0, a = .004, type = 'sine', lp, lpTo, ...route }) {
    if (!this.ready) return;
    const V = !route.bus && this.voice;                       // sons da interface seguem o tema
    if (V) { f *= V.k; if (to) to *= V.k; if (V.type) { type = V.type; g *= V.g ?? 1; lp ??= V.lp; } if (V.rev && route.rev) route.rev = Math.min(1, route.rev * V.rev); }
    const t = this.ctx.currentTime + at, o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f, t);
    if (to) o.frequency.exponentialRampToValueAtTime(to, t + d);
    const amp = this.#env(g, t, a, d);
    if (lp) {
      const flt = this.ctx.createBiquadFilter();
      flt.type = 'lowpass'; flt.frequency.setValueAtTime(lp, t);
      if (lpTo) flt.frequency.exponentialRampToValueAtTime(lpTo, t + d);
      o.connect(flt).connect(amp);
    } else o.connect(amp);
    this.#out(amp, route);
    o.start(t); o.stop(t + d + .03);
  }

  noise({ d, g, ff, ft, q = 1, at = 0, a = .003, type = 'bandpass', ...route }) {
    if (!this.ready) return;
    const t = this.ctx.currentTime + at, src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf; src.loop = true;
    const flt = this.ctx.createBiquadFilter();
    flt.type = type; flt.Q.value = q; flt.frequency.setValueAtTime(ff, t);
    if (ft) flt.frequency.exponentialRampToValueAtTime(ft, t + d);
    const amp = this.#env(g, t, a, d);
    src.connect(flt).connect(amp);
    this.#out(amp, route);
    src.start(t, Math.random() * 1.5); src.stop(t + d + .03);
  }

  // ---- Trilha da Arena: baixo e percussão agendados com antecedência ----
  startMusic() {
    if (!this.ctx || this.music) return;
    this.music = { next: this.ctx.currentTime + .1, step: 0, level: 1 };
  }
  stopMusic() { this.music = null; }
  setMusicLevel(level) { if (this.music) this.music.level = level; }

  /** Chamado pelo loop principal; agenda 200 ms à frente para não falhar com queda de FPS. */
  update() {
    const A = this.amb; if (A?.chance && !this.quiet && !this.held && this.ctx.currentTime > A.next) { A.next = this.ctx.currentTime + 1.5 + Math.random() * 6; AMBIENCE[A.name].chance(this); }
    const m = this.music;
    if (!m || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    if (m.next < now - .5) m.next = now + .05;
    while (m.next < now + .2) {
      const at = m.next - now, i = m.step % 16, bar = Math.floor(m.step / 16) % 4;
      const root = [55, 55, 65.4, 49][bar], route = { bus: 'music' };
      if (i % 4 === 0) this.tone({ f: 125, to: 40, d: .16, g: .85, at, ...route });
      if (i % 4 !== 0) this.tone({ f: root * (i % 8 === 6 ? 2 : 1), d: .11, g: .34, at, type: 'sawtooth', lp: 380 + m.level * 110, ...route });
      if (m.level > 1 && i % 8 === 4) this.noise({ d: .13, g: .45, ff: 1900, q: .7, at, ...route });
      if (m.level > 2 && i % 2 === 1) this.noise({ d: .03, g: .2, ff: 8500, q: 1.2, at, ...route });
      if (m.level > 3 && i % 3 === 0) this.tone({ f: root * [8, 9.6, 12, 14.4][(m.step >> 1) % 4], d: .1, g: .1, at, type: 'square', lp: 2400, rev: .3, ...route });
      m.next += 60 / (118 + Math.min(5, m.level) * 4) / 4;
      m.step++;
    }
  }
}
