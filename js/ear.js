/**
 * ear.js: o ouvido do Jarvis. Pede o microfone no botão de entrar, espera o nome dele e entrega o que foi dito em seguida.
 *
 * Quem transcreve é o ditado do próprio navegador. Onde ele não existe, ou onde apitaria sem parar (Android), quem espera
 * o nome é o name-spotter.js, dentro do aparelho.
 */
import { ANDROID, APP } from './device.js';
import { NameSpotter } from './name-spotter.js';

const SR = () => window.SpeechRecognition || window.webkitSpeechRecognition;
export const plain = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w\s%]/g, ' ').replace(/\s+/g, ' ').trim();
/** Jeitos como o ditado costuma escrever o nome. */
const NAME = /^(?:jarvi[sxz]?|jarv[eay]s|jarvys|jarvez|jarvins?|jarb[ia]s|jervis|javis|javes|garvis|gervis|charvis|sharvis|darvis|djarvis|djavis|yarvis|harvis|jarvistar)$/, HALVES = /^(?:ja|jar|djar) (?:vis|viz|bis|ves)$/;

/** O iPhone recusa o microfone enquanto a página está no modo “só tocar”. Fora da escuta, esse modo volta: o som fica mais alto. */
export function session(type) { try { if (navigator.audioSession && navigator.audioSession.type !== type) navigator.audioSession.type = type; } catch { /* API opcional */ } }
export const mic = { granted: false };

/** O que vem depois do nome, com as palavras originais. null: o nome não foi dito. */
export function afterName(said) {
  const W = said.trim().split(/\s+/), P = W.map(plain); let at = -1;
  for (let i = 0; i < W.length; i++) { if (NAME.test(P[i])) at = i; else if (i && HALVES.test(P[i - 1] + ' ' + P[i])) at = i; }
  return at < 0 ? null : W.slice(at + 1).join(' ');
}

export class Ear {
  /** on.name(): ouviu o nome. on.hear(texto): transcrição ao vivo. on.said(texto, alternativas, porNome): terminou a frase. on.state(): mudou. */
  constructor(on) { this.on = on; this.can = ''; this.want = false; this.state = 'off'; this.retry = 0; this.quick = 0; this.until = 0; this.spot = new NameSpotter(); this.spot.onname = () => this.#named(); }
  /** Consegue transcrever frases, e não só perceber o nome? */
  get writes() { return this.can === 'sr' || this.canWrite === true; }
  get listening() { return this.until > performance.now(); }
  /** Falta a pessoa ensinar o nome? */
  get untaught() { return this.can === 'local' && !this.spot.ready; }

  /** Precisa rodar dentro do toque de entrar. Resolve true se o microfone foi liberado. */
  allow() {
    if (this.allowed && (mic.granted || this.pending)) return this.allowed; this.pending = true;                 // negada antes, no próximo toque pede de novo
    return this.allowed = new Promise(done => {
      const R = SR(), end = ok => { this.pending = false; mic.granted = ok; this.#set(ok ? 'idle' : 'blocked'); done(ok); setTimeout(() => { if (!this.rec && !this.spot.stream) session('playback'); }, 500); };
      const local = () => { session('play-and-record'); if (!navigator.mediaDevices?.getUserMedia) return end(false); this.can = 'local'; this.spot.start().then(() => { if (!this.want) this.spot.stop(); end(true); }, () => { this.can = ''; end(false); }); };
      if (APP) { this.can = ''; this.canWrite = true; return end(true); }          // no app do Android a permissão sai no primeiro pedido, com o aviso do próprio Android
      if (!R || ANDROID) { this.canWrite = !!R; return local(); }
      session('play-and-record'); const r = new R(); r.lang = 'pt-BR'; let over = false; const fin = ok => { if (over) return; over = true; if (ok) this.can = 'sr'; end(ok); };
      r.onstart = () => { fin(true); setTimeout(() => { try { r.abort(); } catch { /* já parou */ } }, 60); };
      r.onerror = e => { if (over) return; if (e.error === 'not-allowed') fin(false); else if (e.error === 'service-not-allowed' || e.error === 'language-not-supported') { over = true; local(); } else fin(true); };
      r.onend = () => { this.asking = false; if (!over) { over = true; local(); } }; this.asking = true;
      try { r.start(); } catch { this.asking = false; over = true; local(); }
    });
  }
  #set(s) { if (this.state === s) return; this.state = s; this.on.state?.(s); }

  /** Liga ou desliga a escuta. Chamado várias vezes por segundo; só age quando algo muda. */
  tick(want, now = performance.now()) {
    this.want = want && mic.granted; if (this.asking) return;
    if (!this.want) { if (this.rec || this.spot.stream) { this.#drop(); session('playback'); } if (mic.granted) this.#set('idle'); return; }
    if (this.can === 'local' && !(this.listening && this.canWrite)) { if (this.rec) this.#drop(); if (!this.spot.stream && !this.spot.opening && now > this.retry && (this.spot.ready || this.spot.wanted)) { this.retry = now + 3000; session('play-and-record'); this.spot.start().then(() => this.#set('on'), () => this.#set('touch')); } return; }
    if (!this.can && !this.listening) return;
    if (!this.rec && now > this.retry) { if (this.spot.stream) { this.spot.stop(); this.retry = now + 250; return; } this.#hear(); }
  }
  /** Espera uma frase por este tempo, sem precisar do nome. */
  listen(ms = 11000) { if (!this.writes) return false; this.until = performance.now() + ms; this.named = false; this.text = ''; return true; }
  rest() { this.until = 0; this.named = false; clearTimeout(this.settle); }
  #drop() { const r = this.rec; this.rec = null; clearTimeout(this.settle); this.named = false; if (r) try { r.abort(); } catch { /* já parou */ } this.spot.stop(); }
  #named() { if (!this.want) return; this.on.name?.(); if (this.canWrite) { this.spot.stop(); this.retry = 0; this.until = performance.now() + 6000; this.byName = true; } else this.on.said?.('', [], true); }

  #hear() {
    const R = SR(); if (!R) return; session('play-and-record'); const r = this.rec = new R(), born = performance.now(); let shown = false;
    r.lang = 'pt-BR'; r.continuous = !APP && !ANDROID; r.interimResults = true; r.maxAlternatives = 4; this.text = ''; this.named = false;
    const mine = () => this.rec === r, finish = (text, alts) => { if (!mine()) return; const by = this.named || !!this.byName; this.byName = false; this.until = 0; this.#drop(); this.retry = performance.now() + 220; this.on.said?.(text, alts, by); };
    r.onstart = () => { if (mine()) { shown = true; this.#set('on'); } };
    r.onresult = e => {
      if (!mine()) return; let full = '', end = true; const last = e.results[e.results.length - 1]; for (const x of e.results) { full += ' ' + x[0].transcript; end &&= !!x.isFinal; } full = full.trim();
      const open = this.listening, alts = Array.from(last, a => a.transcript); let rest = afterName(full); if (rest == null) for (const a of alts) { rest = afterName(a); if (rest != null) break; }
      if (rest != null && !this.named) { this.named = true; this.on.name?.(); } if (!this.named && !open) return;
      const text = this.named ? (rest ?? this.text) : full; if (text === this.text && this.settling && !end) return; this.text = text; if (open) this.until = Math.max(this.until, performance.now() + 2600); this.on.hear?.(text);
      clearTimeout(this.settle); this.settling = true; this.settle = setTimeout(() => { this.settling = false; finish(text, this.named ? [text] : [full, ...alts.filter(a => a !== full)]); }, end ? 420 : text ? 1250 : 1500);
    };
    r.onerror = e => {
      if (!mine()) return; const now = performance.now();
      if (e.error === 'service-not-allowed') { if (this.can === 'sr') { this.can = 'local'; this.canWrite = false; } }
      else if (e.error === 'not-allowed') { this.#set('touch'); this.retry = now + 1e9; addEventListener('pointerdown', () => { this.retry = 0; }, { once: true, capture: true }); }      // o navegador quer um toque de verdade: o próximo serve
      else if (e.error === 'network') this.retry = now + 5000; else if (e.error === 'audio-capture') this.retry = now + 2500;
    };
    r.onend = () => { if (!mine()) return; this.rec = null; const now = performance.now(); if (this.named && this.text != null && this.settling) { clearTimeout(this.settle); this.settling = false; const by = true; this.until = 0; this.retry = now + 220; this.on.said?.(this.text, [this.text], by); return; }
      this.quick = now - born < 700 && !shown ? this.quick + 1 : 0; this.retry = Math.max(this.retry, now + (this.quick > 4 ? 6000 : 240)); };
    try { r.start(); } catch { this.rec = null; this.retry = performance.now() + 1500; }
  }
}
