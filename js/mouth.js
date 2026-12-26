/**
 * mouth.js: a voz do Jarvis, com as vozes que já vêm no aparelho.
 *
 * O texto é dito frase por frase. O iPhone às vezes não avisa que terminou de falar, e o Chrome engasga com textos longos:
 * cada frase tem um tempo máximo, e sem voz nenhuma a legenda segue no ritmo da leitura.
 */
import { plain } from './ear.js';

const wait = ms => new Promise(r => setTimeout(r, ms));
/** Vozes masculinas naturais primeiro, depois as sintéticas (que combinam com ele), por fim as outras. */
const TASTE = [[/felipe/, 100], [/antonio|donato|fabio|humberto|julio|nicolau|valerio|ricardo/, 92], [/\breed\b/, 72], [/\beddy\b/, 70], [/luciana|francisca|thalita/, 64], [/google/, 62], [/rocko/, 58], [/joaquim|duarte|daniel/, 55], [/maria|catarina|joana/, 50], [/flo|sandy|shelley/, 40], [/grand/, 20]];

/** Divide em frases curtas, sem cortar abreviações nem números. */
export function phrases(text, max = 150) {
  const out = []; for (const s of text.match(/[^.!?…]+(?:[.!?…]+(?=\s|$)|[.!?…](?=\S))*[^.!?…]*?(?:[.!?…]+(?=\s|$)|$)/g) || [text]) {
    let t = s.trim(); if (!t) continue;
    while (t.length > max) { let i = Math.max(t.lastIndexOf(', ', max), t.lastIndexOf('; ', max), t.lastIndexOf(': ', max)); if (i < 40) i = t.lastIndexOf(' ', max); if (i < 1) break; out.push(t.slice(0, i + 1).trim()); t = t.slice(i + 1).trim(); }
    if (t) out.push(t);
  }
  return out;
}

export class Mouth {
  constructor() { this.S = globalThis.speechSynthesis; this.level = 0; this.speaking = false; this.n = 0; this.fails = 0; this.S?.getVoices?.(); }
  /** Vozes em português, da mais para a menos parecida com um mordomo. */
  get voices() {
    const score = v => { const n = plain(v.name), k = TASTE.find(([re]) => re.test(n))?.[1] ?? 45; return k + (/br/i.test(v.lang) ? 20 : 0) + (/enhanced|premium|natural|aprimorad/i.test(v.name + v.voiceURI) ? 9 : 0); };
    return (this.S?.getVoices?.() || []).filter(v => /^pt/i.test(v.lang)).sort((a, b) => score(b) - score(a));
  }
  get voice() { const L = this.voices; let id = null; try { id = localStorage.getItem('hz.jarvis.voice'); } catch { /* bloqueado */ } return L.find(v => v.voiceURI === id) || L[0] || null; }
  nextVoice() { const L = this.voices, i = L.indexOf(this.voice), v = L[(i + 1) % L.length]; if (v) try { localStorage.setItem('hz.jarvis.voice', v.voiceURI); } catch { /* bloqueado */ } return v; }
  /** Precisa rodar dentro de um toque: sem uma primeira fala ali, o iPhone não deixa a página falar sozinha depois. */
  unlock() { if (!this.S || this.open) return; this.open = true; try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; u.lang = 'pt-BR'; this.S.speak(u); this.S.getVoices(); } catch { /* sem voz */ } }

  /** Fala o texto. show(frase): cada frase, na hora em que começa. Resolve true se chegou ao fim, false se foi cortado. */
  async say(text, show) {
    const id = ++this.n; if (this.S?.speaking || this.S?.pending) { this.S.cancel(); await wait(70); } this.speaking = true;
    for (const p of phrases(text)) { if (id !== this.n) return false; show?.(p); await this.#one(p, id); if (id === this.n) await wait(90); }
    if (id !== this.n) return false; this.speaking = false; this.level = 0; return true;
  }
  #one(text, id) {
    const est = 900 + text.length * 68, mute = !this.S || this.fails > 1 || (!this.voice && !this.S.getVoices().length && this.fails);
    return new Promise(done => {
      let live = false, over = false; const t0 = performance.now(), end = () => { if (over) return; over = true; clearInterval(tick); clearTimeout(cap); clearTimeout(none); this.live = null; done(); };
      const tick = setInterval(() => { if (id !== this.n) return end(); const t = (performance.now() - t0) / 1000; this.level = live || mute ? .35 + .3 * Math.abs(Math.sin(t * 7.3)) + .35 * Math.abs(Math.sin(t * 12.7 + 1)) * Math.random() : 0; }, 45); let cap = setTimeout(end, mute ? est : est * 2.1 + 2500), none = 0; this.cut = end; if (mute) return;
      const u = this.live = new SpeechSynthesisUtterance(text), v = this.voice; u.lang = v?.lang || 'pt-BR'; try { if (v) u.voice = v; } catch { /* fica a voz padrão */ } const n = plain(v?.name || ''); u.rate = 1.04; u.pitch = /felipe|antonio|donato|fabio|humberto|julio|nicolau|valerio|ricardo/.test(n) ? .95 : /reed|eddy|rocko/.test(n) ? .85 : .72;
      u.onstart = () => { live = true; this.fails = 0; clearTimeout(none); }; u.onend = end; u.onerror = e => { if (e.error !== 'canceled' && e.error !== 'interrupted' && !live) { this.fails++; clearTimeout(cap); cap = setTimeout(end, est); live = true; } else end(); };
      none = setTimeout(() => { if (live || over) return; this.fails++; clearTimeout(cap); cap = setTimeout(end, est * .8); live = true; }, 2600);      // a voz não respondeu: a legenda segue sozinha
      try { this.S.speak(u); this.S.resume?.(); } catch { this.fails++; clearTimeout(cap); cap = setTimeout(end, est); }
    });
  }
  stop() { this.n++; this.speaking = false; this.level = 0; this.cut?.(); this.S?.cancel?.(); }
}
