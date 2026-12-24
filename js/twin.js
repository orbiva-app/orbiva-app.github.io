/**
 * twin.js: cópia viva de um elemento, para o outro olho.
 *
 * O navegador não desenha o mesmo elemento em dois lugares. Aqui cada painel ganha um gêmeo, e tudo o que muda no
 * original (textos, classes, rolagem, valores) é repetido nele antes de o quadro ir para a tela.
 * O gêmeo é só imagem: quem recebe cliques é sempre o original.
 */
const SKIP = new Set(['transform', 'display', 'visibility', 'z-index']);      // o palco cuida destas no elemento de fora

export class Twin {
  /** frames(iframe) → { el, close() } troca um iframe por outra coisa; null usa uma cópia comum. */
  constructor(el, { frames } = {}) {
    this.src = el; this.frames = frames; this.map = new WeakMap(); this.rolled = new Map(); this.canvas = new Map(); this.open = new Map(); this.style = {};
    this.el = this.#copy(el); this.el.inert = true; this.el.setAttribute('aria-hidden', 'true'); Object.assign(this.el.style, { pointerEvents: 'none' }); this.#root();
    this.watch = new MutationObserver(l => this.#apply(l)); this.watch.observe(el, { subtree: true, childList: true, attributes: true, characterData: true });
    this.scroll = e => this.rolled.set(e.target, performance.now()); el.addEventListener('scroll', this.scroll, { capture: true, passive: true });
    this.input = e => { const c = this.map.get(e.target); if (c && 'value' in c) c.value = e.target.value; }; el.addEventListener('input', this.input, true);
  }
  #copy(n) {
    if (n.nodeType !== 1) { const c = n.cloneNode(false); this.map.set(n, c); return c; }
    if (n.tagName === 'IFRAME') {
      const own = this.frames?.(n); if (own) { this.map.set(n, own.el); this.open.set(n, own); return own.el; }
      const c = n.cloneNode(false); c.removeAttribute('id'); this.map.set(n, c); return c;
    }
    const c = n.cloneNode(false); this.map.set(n, c);
    if (n.tagName === 'CANVAS') this.canvas.set(n, c); if ('value' in n && n.tagName !== 'BUTTON' && n.tagName !== 'LI') c.value = n.value;
    for (const k of n.childNodes) c.append(this.#copy(k)); if (n.scrollTop || n.scrollLeft) this.rolled.set(n, performance.now()); return c;
  }
  #root() { const s = this.src.style, t = this.el.style, old = this.style, now = this.style = {}; for (let i = 0; i < s.length; i++) { const k = s[i]; if (!SKIP.has(k)) now[k] = s.getPropertyValue(k); } for (const k in now) if (old[k] !== now[k]) t.setProperty(k, now[k]); for (const k in old) if (!(k in now)) t.removeProperty(k); t.pointerEvents = 'none'; }
  /** Refaz a lista de filhos na mesma ordem, mexendo só no que mudou: mover um iframe faria ele recarregar. */
  #kids(n) {
    const c = this.map.get(n); if (!c || this.open.has(n)) return; const keep = new Set(); let at = c.firstChild;
    for (const k of n.childNodes) { const t = this.map.get(k) || this.#copy(k); keep.add(t); }
    for (const t of [...c.childNodes]) if (!keep.has(t)) t.remove();
    at = c.firstChild; for (const k of n.childNodes) { const t = this.map.get(k); if (t === at) at = at.nextSibling; else c.insertBefore(t, at); }
    for (const [f, o] of this.open) if (!f.isConnected) { o.close(); this.open.delete(f); } for (const x of this.canvas.keys()) if (!x.isConnected) this.canvas.delete(x);
  }
  #apply(list) {
    const kids = new Set(), attrs = new Map(); let root = false;
    for (const r of list) {
      if (r.type === 'childList') kids.add(r.target); else if (r.type === 'characterData') { const c = this.map.get(r.target); if (c) c.data = r.target.data; }
      else if (r.target === this.src && r.attributeName === 'style') root = true; else { let s = attrs.get(r.target); if (!s) attrs.set(r.target, s = new Set()); s.add(r.attributeName); }
    }
    for (const n of kids) if (this.src.contains(n)) this.#kids(n);
    for (const [n, names] of attrs) {
      const c = this.map.get(n); if (!c) continue; const frame = n.tagName === 'IFRAME';
      for (const a of names) { if (frame && (a === 'id' || (a === 'src' && this.open.has(n)))) continue; if (n === this.src && (a === 'inert' || a === 'aria-hidden')) continue; const v = n.getAttribute(a); v == null ? c.removeAttribute(a) : c.setAttribute(a, v); }
    }
    if (root) this.#root();
  }
  /** A cada quadro: rolagem e desenhos, que não avisam quando mudam. */
  sync(now) {
    const late = this.watch.takeRecords(); if (late.length) this.#apply(late);
    for (const [n, t] of this.rolled) { const c = this.map.get(n); if (!c || !n.isConnected || now - t > 900) this.rolled.delete(n); if (c) { if (c.scrollTop !== n.scrollTop) c.scrollTop = n.scrollTop; if (c.scrollLeft !== n.scrollLeft) c.scrollLeft = n.scrollLeft; } }
    for (const [n, c] of this.canvas) { if (!n.width || !n.offsetWidth) continue; if (c.width !== n.width || c.height !== n.height) { c.width = n.width; c.height = n.height; } const g = c.getContext('2d'); g.clearRect(0, 0, c.width, c.height); g.drawImage(n, 0, 0); }
    for (const o of this.open.values()) o.sync?.(now);
  }
  close() { this.watch.disconnect(); this.src.removeEventListener('scroll', this.scroll, true); this.src.removeEventListener('input', this.input, true); for (const o of this.open.values()) o.close(); this.open.clear(); this.el.remove(); }
}
