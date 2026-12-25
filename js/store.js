/** store.js: a Loja. Página por app, categorias, busca, instalar e remover. Instalar baixa o código do app de verdade. */
import { h, icon, iconButton } from './window-manager.js';
import { art, figure, backdrop } from './app-icons.js';
import { textField } from './virtual-keyboard.js';
import { CATALOG, GROUPS } from './catalog.js';

const plain = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export class Store {
  constructor(sys) { this.sys = sys; this.cat = 'all'; this.busy = new Map(); }
  get apps() { return CATALOG.filter(a => a.store); }

  open(id) {
    const { sys } = this;
    if (!sys.wm.get('store')) {
      this.body = h('div', { class: 'scroll st-body', style: { flex: 1 } });
      this.search = textField(sys, { placeholder: 'Buscar apps', label: 'Buscar apps', iconName: 'search', onSubmit: q => { this.query = q.trim(); this.page = null; this.#paint(); }, onInput: q => { this.query = q.trim(); this.page = null; this.#paint(); } });
      this.tabs = h('div', { class: 'st-tabs scroll-x' }, [['all', 'Destaques'], ...GROUPS.slice(1, 5).map(g => [g, g]), ['mine', 'Instalados']].map(([v, t]) => h('button', { class: 'pill', data: { v }, text: t, on: { click: () => { this.cat = v; this.query = ''; this.search.set('', false); this.page = null; this.#paint(); } } })));
      sys.wm.open({ id: 'store', title: 'Loja', size: p => (p ? { w: 580, h: 820 } : { w: 1000, h: 580 }), content: h('div', { class: 'panel grow st', style: { display: 'flex', 'flex-direction': 'column' } }, h('div', { class: 'st-top' }, h('h2', { text: 'Loja' }), this.search.el), this.tabs, this.body) });
      this.query = ''; this.page = null;
    } else sys.wm.open({ id: 'store' });
    if (id) this.page = id; this.#paint();
  }

  /** Botão que serve para Obter, mostrar o progresso e Abrir. */
  #button(a, big) {
    const { sys } = this, on = sys.apps.has(a.id), b = h('button', { class: `st-get${big ? ' big' : ''}${on ? ' on' : ''}`, data: { get: a.id }, on: { click: e => { e.stopPropagation(); if (this.busy.has(a.id)) return; if (sys.apps.has(a.id)) { const ic = b.closest('.st-row, .st-hero, .st-page')?.querySelector('.app-ic'); sys.launch(a.id, ic); setTimeout(() => sys.wm.get('store')?.close(), 80); } else this.install(a); } } }, h('i'), h('span', { text: on ? 'Abrir' : 'Obter' }));
    if (this.busy.has(a.id)) this.#progress(a.id, this.busy.get(a.id), b); return b;
  }
  #progress(id, k, only) {
    for (const b of only ? [only] : document.querySelectorAll(`[data-get="${id}"]`)) { b.classList.toggle('busy', k < 1); b.classList.toggle('on', k >= 1); b.style.setProperty('--k', k); b.lastChild.textContent = k < 1 ? `${Math.round(k * 100)}%` : 'Abrir'; }
    for (const e of document.querySelectorAll(`[data-fill="${id}"]`)) { e.classList.toggle('filling', k < 1); e.style.setProperty('--k', k); }
  }
  async install(a) {
    const { sys } = this; this.busy.set(a.id, 0); let k = 0, ready = false, failed = null; sys.sound.play('press');
    const job = sys.apps.load(a.id).then(() => { ready = true; }, e => { failed = e; });
    // A barra anda no tempo mínimo da animação e só termina quando o código chegou.
    await new Promise(done => { const t0 = performance.now(), step = () => { const t = (performance.now() - t0) / 1100; k = ready ? Math.min(1, Math.max(k + .03, t)) : Math.min(.86, t * .86); if (failed) return done(); this.busy.set(a.id, k); this.#progress(a.id, Math.min(.99, k)); k >= 1 ? done() : setTimeout(step, 33); }; step(); });
    await job; this.busy.delete(a.id);
    if (failed) { console.error('[loja]', failed); this.#progress(a.id, 1); this.#paint(); sys.toast('Não instalou', 'Verifique a internet e tente de novo.', 'warn'); return; }
    sys.apps.setInstalled(a.id, true); this.#progress(a.id, 1); sys.sound.play('install');
    for (const e of document.querySelectorAll(`[data-fill="${a.id}"]`)) { e.classList.remove('done'); void e.offsetWidth; e.classList.add('done'); }
    sys.toast(`${a.title} instalado`, 'Está em Todos os apps.', 'check'); if (this.page === a.id) setTimeout(() => this.page === a.id && this.#paint(), 700);
  }
  remove(a) { this.sys.apps.setInstalled(a.id, false); this.sys.sound.play('back'); this.sys.toast(`${a.title} removido`, 'Seus recordes e criações ficam guardados.', 'trash'); this.#paint(); }

  #icon(a, cls = '') { return h('span', { class: `app-ic ${a.color} ${cls}`, data: { fill: a.id }, html: art(a) }); }
  #row(a, i = 0) { return h('div', { class: 'st-row', data: { tap: '' }, style: { '--i': Math.min(i, 9) }, role: 'button', tabindex: '0', 'aria-label': a.title, on: { click: () => { this.page = a.id; this.sys.sound.play('open'); this.#paint(); } } }, this.#icon(a), h('div', {}, h('b', { text: a.title }), h('small', { text: a.note })), this.#button(a)); }

  #paint() {
    const { sys, body } = this; for (const t of this.tabs.children) t.classList.toggle('on', !this.query && !this.page && t.dataset.v === this.cat); this.tabs.hidden = !!this.page; body.scrollTop = 0;
    if (this.page) return body.replaceChildren(this.#page(CATALOG.find(a => a.id === this.page)));
    const list = L => h('div', { class: 'st-grid' }, L.map((a, i) => this.#row(a, i)));
    if (this.query) { const q = plain(this.query), L = this.apps.filter(a => plain(`${a.title} ${a.note} ${a.group} ${a.text}`).includes(q)); return body.replaceChildren(L.length ? list(L) : h('div', { class: 'empty', text: `Nada com "${this.query}". Tente jogo, música ou relaxar.` })); }
    if (this.cat === 'mine') { const L = this.apps.filter(a => sys.apps.has(a.id)); return body.replaceChildren(L.length ? list(L) : h('div', { class: 'empty', text: 'Nenhum app da Loja instalado ainda.' })); }
    if (this.cat !== 'all') return body.replaceChildren(list(this.apps.filter(a => a.group === this.cat)));
    const day = Math.floor(Date.now() / 864e5), fresh = this.apps.filter(a => a.fresh), star = fresh[day % fresh.length];
    body.replaceChildren(this.#hero(star), h('h3', { text: 'Novidades' }), list(fresh.filter(a => a !== star)), h('h3', { text: 'Mais apps' }), list(this.apps.filter(a => !a.fresh)));
  }
  #art(a) { return h('div', { class: `st-art ${a.color}`, 'aria-hidden': 'true', style: { 'background-image': backdrop(a) } }, Array.from({ length: 4 }, (_, i) => h('i', { style: { '--n': i }, html: figure(a) })), h('b', { html: figure(a) })); }
  #hero(a) { return h('div', { class: 'st-hero', data: { tap: '' }, role: 'button', tabindex: '0', 'aria-label': `App do dia: ${a.title}`, on: { click: () => { this.page = a.id; this.sys.sound.play('open'); this.#paint(); } } }, this.#art(a), h('div', { class: 'st-cap' }, this.#icon(a), h('div', {}, h('small', { text: 'App do dia' }), h('b', { text: a.title }), h('span', { text: a.note })), this.#button(a))); }
  #page(a) {
    const { sys } = this, on = sys.apps.has(a.id);
    return h('div', { class: 'st-page' }, h('div', { class: 'st-back' }, iconButton('back', 'Voltar para a Loja', () => { this.page = null; this.#paint(); })), this.#art(a),
      h('div', { class: 'st-cap' }, this.#icon(a), h('div', {}, h('b', { text: a.title }), h('span', { text: a.note })), this.#button(a, true)),
      h('p', { text: a.text }), a.how ? h('div', { class: 'st-how' }, h('h3', { text: 'Como usar' }), h('ol', {}, a.how.map(t => h('li', { text: t })))) : null,
      h('div', { class: 'st-facts' }, [['Preço', 'Grátis'], ['Categoria', a.group], ['Usa', a.group === 'Na sua sala' || a.how?.some(t => /Escaneie/.test(t)) ? 'Suas mãos e a sala escaneada' : 'Só as suas mãos']].map(([t, v]) => h('div', {}, h('small', { text: t }), h('b', { text: v })))),
      on ? h('button', { class: 'btn danger', html: icon('trash'), on: { click: () => this.remove(a) } }, 'Remover') : null);
  }
}
