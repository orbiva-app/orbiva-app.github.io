/**
 * questub.js: o aplicativo de vídeos.
 *
 *   navegar    menu à esquerda, busca por voz ou teclado, destaque, "Continuar assistindo", categorias e lista infinita
 *   assistir   três painéis em volta da pessoa: a descrição, o vídeo no meio e o que vem a seguir. O controle fica solto,
 *              na frente e embaixo. Mirar num painel do lado traz ele para o meio; o vídeo inteiro também é um botão
 *   no canto   voltar para a lista não para o vídeo: ele continua pequeno, por cima dela
 *   folhas     Modos, Curvatura, Formato, Imagem, Som e Ajustes abrem por cima do vídeo, com botões grandes
 *   ambiente   a sala escurece enquanto o vídeo toca, ou fica como a pessoa preferir
 *   memória    cada vídeo guarda onde parou e continua dali
 *
 * A conversa com o YouTube fica em youtube.js; as opções de tela, em video-modes.js; o cinema, em cinema.js.
 */
import { h, icon, iconButton, slider, toggle, segmented } from './window-manager.js';
import { art } from './app-icons.js';
import { textField, readClipboard } from './virtual-keyboard.js';
import { store, fmtTime, fmtCount, ago, openSheet } from './base.js';
import { YouTubeAPI, Feed, DEMO, CATEGORIES, parseVideoId, loadYT, SecondPlayer } from './youtube.js';
import { CURVES, SHAPES, RATIO, LOOKS, PLACES, ROOMS, placeArt, curveArt, shapeArt, bent, VideoLight } from './video-modes.js';
import { IOS } from './device.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
/** Tempo sem a mão na janela até os botões do vídeo sumirem. */
const IDLE_MS = 6000, HERO_MS = 7000, NEXT_S = 6;
const NAV = [['home', 'home', 'Início'], ['trending', 'flame', 'Em Alta'], ['shorts', 'shorts', 'Shorts'], ['subs', 'star', 'Salvos'], ['history', 'history', 'Histórico']];
const ENVS = [['auto', 'Automático', 'Escurece enquanto o vídeo toca'], ['dark', 'Escuro', 'A sala some quase toda'], ['light', 'Claro', 'Um fundo branco e suave'], ['room', 'Sua sala', 'Nada na frente dela']];
const DECK = 146, DECK_UP = 204, SIDE = 304, GAP = 14;           // alturas do controle (deitado, em pé), largura das abas e folga
const TABS = [['place', 'Modos'], ['curve', 'Curvatura'], ['shape', 'Formato'], ['look', 'Imagem']];
const still = matchMedia('(prefers-reduced-motion: reduce)');
const calm = () => still.matches || document.documentElement.classList.contains('lite');
const pic = (id, name) => `https://i.ytimg.com/vi/${id}/${name}.jpg`;

export class Questub {
  constructor(sys) {
    this.sys = sys;
    this.api = new YouTubeAPI();
    this.demo = false;
    this.favs = store.get('qt.favs', []); this.history = store.get('qt.history', []); this.subs = store.get('qt.subs', []);
    this.queue = store.get('qt.queue', []);                            // próximos vídeos, na ordem
    this.spots = store.get('qt.pos', {});                              // onde cada vídeo parou: id → [segundo, duração, quando]
    this.asked4 = store.get('qt.searches', []);                        // últimas buscas
    this.prefs = { curve: .5, quality: 'auto', volume: 1, rate: 1, auto: false, shape: 'auto', look: 'natural', aura: true, env: 'auto', cc: false, ...store.get('qt.prefs', {}) };
    this.bend = this.prefs.curve; this.light = new VideoLight();
    this.feeds = new Map();
    this.noChart = new Set(store.get('qt.noChart', [], sessionStorage));   // categorias sem ranking no Brasil
  }
  /** O vídeo está na frente? No canto da lista, não. */
  get watching() { return !!this.video && !this.corner; }
  savePrefs() { store.set('qt.prefs', this.prefs); }
  second() { return new SecondPlayer(this); }

  /* ---- som liberado antes do óculos ---- */
  /**
   * O iPhone só deixa um player ter som se ele for ligado dentro de um toque, e guarda essa licença enquanto o player existir.
   * O único toque de quem usa só as mãos é o de entrar. Então a janela é montada antes, escondida, com um vídeo mudo parado; o
   * botão de entrar liga o som dela por um instante (unlock), e daí em diante o Questub usa sempre esse mesmo player.
   */
  prepare() {
    if (this.yt || this.win) return; loadYT().then(YT => { if (this.yt || this.win) return; this.shell ??= this.#shell(); requestAnimationFrame(() => requestAnimationFrame(() => { if (!this.yt && this.shell) this.#engine(YT, DEMO[0].id); })); }, () => {});      // este começa em silêncio: nada escapa quando o som é liberado
  }
  /** Precisa rodar dentro de um toque: o pedido chega ao player ainda valendo como toque. */
  unlock() {
    const p = this.yt; if (!p?.unMute || this.soundOk) return; const idle = !this.video, PAUSED = 2; this.opening = true; p.unMute(); p.setVolume(this.prefs.volume * 100); if (idle || this.playing || this.needStart) p.playVideo();
    this.needTap = this.asked = false; this.soundTip.hidden = true; clearTimeout(this.lockT);
    this.lockT = setTimeout(() => {
      this.opening = false; if (this.yt !== p) return; this.soundOk = !p.isMuted?.() && (idle || p.getPlayerState() !== PAUSED) ? true : undefined;
      if (idle && !this.video) p.pauseVideo(); else if (!this.soundOk && this.video) { p.mute(); p.playVideo(); this.#askSound(); }
    }, 420);
  }
  /** Desistiu de entrar: o vídeo escondido para. */
  rest() { if (!this.video) this.yt?.pauseVideo?.(); }
  /** Adianta o trabalho enquanto o menu está na tela: lista do início (1 unidade, só se não houver uma da sessão), capas e player. */
  async warm() {
    loadYT().catch(() => {});
    let list = DEMO;
    if (this.api.key) {
      const f = this.feed('p:'); list = f.shown;
      if (f.stale || !f.started) list = await f.refresh().catch(() => f.shown);
    }
    for (const v of list.slice(0, 12)) new Image().src = pic(v.id, 'mqdefault');
  }

  open() {
    const w = this.sys.wm.get('questub');
    if (w) return this.sys.wm.open({ id: 'questub' });
    if (!this.api.key && !this.demo) return this.setup();
    this.#window();
  }

  /* ---- tela da chave: folha 2D com <input> nativo, fora do espaço 3D ---- */
  setup() {
    if (this.sheet) return; const box = this.sys.box.on;
    const msg = h('p', { class: 'sheet-msg', role: 'status' });
    const say = (t, cls = '') => { msg.textContent = t; msg.className = 'sheet-msg ' + cls; };
    const close = () => { this.sheet?.close(); this.sheet = null; scrollTo(0, 0); };

    const paste = async e => {
      if (!(e.isTrusted || e.fromTouch)) return say('O navegador só libera a área de transferência com um toque do dedo.', 'err');
      try { const t = await readClipboard(); if (!t) return say('A área de transferência está vazia.', 'err'); field.set(t); say('Chave colada. Agora, Salvar e entrar.', 'ok'); }
      catch { say('O navegador bloqueou a colagem. Toque no campo com o dedo e escolha Colar.', 'err'); }
    };
    const save = async () => {
      const key = field.value.trim().replace(/\s+/g, '');
      if (!key) { say('Cole a chave antes de continuar.', 'err'); return; }
      saveBtn.disabled = true; say('Verificando a chave…');
      const before = this.api.key;
      this.api.setKey(key); this.#resetFeeds();
      try {
        await this.feed('p:').more();                     // a verificação já é a primeira página do início
        this.demo = false; this.sys.keyboard.close(); close();
        this.sys.wm.get('questub')?.close(); this.#window();
      } catch (e) {
        if (e.reason === 'quota') { this.demo = false; close(); this.sys.toast('Cota do dia esgotada', 'A chave foi salva. Os vídeos salvos e links continuam abrindo.', 'warn'); this.#window(); return; }
        this.api.setKey(before); say(e.message, 'err');
      } finally { saveBtn.disabled = false; }
    };
    const saveBtn = h('button', { class: 'btn primary', text: 'Salvar e entrar', on: { click: save } });
    // Pinçado, o campo abre o teclado que flutua; tocado com o dedo, o do celular.
    const field = textField(this.sys, { placeholder: 'AIza…', value: this.api.key, iconName: 'key', label: 'Chave da API', onSubmit: save });
    const card = h('div', { class: 'sheet-card', role: 'dialog', 'aria-labelledby': 'qt-setup-t' },
      h('header', {}, h('span', { class: 'app-ic g-red', html: art('questub') }), h('h2', { id: 'qt-setup-t', text: 'Conectar o Questub ao YouTube' }), iconButton('close', 'Fechar', close)),
      h('p', { text: box ? 'Digite a chave da YouTube Data API v3, ou entre sem chave. Colar só funciona fora do óculos.' : 'Digite ou cole a sua chave da YouTube Data API v3. Ela fica salva só neste navegador e é enviada apenas ao Google.' }),
      h('label', { text: 'Chave da API' }), field.el,
      h('div', { class: 'sheet-row qt-key-row' }, box ? null : h('button', { class: 'btn', html: icon('clipboard'), data: { touchOnly: 'O celular só entrega o que você copiou com um toque de verdade na tela.' }, on: { click: paste } }, 'Colar'), saveBtn),
      msg,
      h('button', { class: 'link', text: 'Entrar sem chave', on: { click: () => { this.demo = true; close(); this.sys.wm.get('questub')?.close(); this.#window(); } } }),
      this.api.key ? h('button', { class: 'link', text: 'Remover a chave salva', on: { click: () => { this.api.setKey(''); this.#resetFeeds(); field.set(''); say('Chave removida deste navegador.', 'ok'); } } }) : null);
    this.sheet = openSheet(card);
  }
  #resetFeeds() { this.feeds.clear(); Feed.clear(); }

  /* ---- listas ---- */
  feed(id) {
    if (this.feeds.has(id)) return this.feeds.get(id);
    const [kind, arg] = [id.slice(0, 2), id.slice(2)];
    let loader;
    if (kind === 'p:') loader = tok => this.api.popular(arg || undefined, tok);
    else if (kind === 's:') loader = tok => this.api.search(JSON.parse(arg), tok);
    else if (kind === 'u:') loader = async () => ({ items: await this.api.uploads(this.subs.map(s => s.id)), next: null });
    const f = new Feed(id, async tok => {
      const page = await loader(tok);
      this.api.loadAvatars(page.items).then(changed => changed && this.#paintAvatars()).catch(() => {});
      return page;
    });
    this.feeds.set(id, f);
    return f;
  }
  /** Lista fixa (demo, favoritos, histórico) com a mesma interface de Feed. */
  #local(items) { let done = false; return { local: true, items, scroll: 0, get shown() { return done ? items : []; }, get done() { return done; }, started: true, more: async () => { if (done) return []; done = true; return items; }, save() {} }; }

  #feedFor(view, cat, tab) {
    if (view === 'history') return this.#local(this.history);
    if (view === 'subs') return tab === 'favs' ? this.#local(this.favs) : this.demo || !this.api.key ? this.#local([]) : this.subs.length ? this.feed('u:' + this.subs.map(s => s.id).join()) : this.#local([]);
    const c = CATEGORIES.find(c => c.id === cat);
    if (this.demo || !this.api.key) return this.#local(view === 'shorts' ? DEMO.filter(v => v.sec && v.sec < 200) : view === 'trending' || cat === 'all' ? DEMO : DEMO.filter(c.demo || (v => v.cat === c.popular)));
    if (view === 'search') return this.feed('s:' + JSON.stringify({ q: this.query }));
    if (view === 'shorts') return this.feed('s:' + JSON.stringify({ q: '#shorts', videoDuration: 'short', order: 'viewCount' }));
    if (view === 'trending') return this.feed('p:');                 // mesma lista do início: sai do cache
    return c.search ? this.feed('s:' + JSON.stringify(c.search)) : this.noChart.has(c.id) ? this.#searchFeed(c) : this.feed('p:' + c.popular);
  }
  #searchFeed(c) { return this.feed('s:' + JSON.stringify({ q: c.q, order: 'viewCount', videoCategoryId: c.popular })); }

  /* ---- janela ---- */
  #window() {
    const { sys } = this, win = this.shell ??= this.#shell(); this.win = win;
    this.search.placeholder = this.demo ? 'Cole um link do YouTube' : 'Pesquisar ou colar um link'; this.search.set('', false);
    sys.wm.open({ id: 'questub', reuse: win }); this.#curve(this.prefs.curve); this.#look();
    this.tick = dt => this.#update(dt); sys.updaters.add(this.tick);
    this.cat = 'all'; this.tab = 'favs';
    this.go('home');
  }
  /** Monta a janela, sem mostrar. */
  #shell() {
    const sys = this.sys;
    this.nav = {}; this.mark = h('i', { class: 'qt-mark' });
    const rail = h('div', { class: 'qt-rail' }, this.mark, NAV.map(([id, ic, label]) =>
      this.nav[id] = h('button', { class: 'qt-nav', html: icon(ic), on: { click: () => this.go(id) } }, h('span', { text: label }))));
    this.search = textField(sys, {
      placeholder: this.demo ? 'Cole um link do YouTube' : 'Pesquisar ou colar um link', label: 'Pesquisar no Questub',
      onSubmit: q => this.#submit(q),
    });
    this.head = h('div', { class: 'qt-head' });
    this.pills = h('div', { class: 'qt-cats scroll-x' });
    this.grid = h('div', { class: 'qt-grid' }); this.tail = h('div');
    this.scroller = h('div', { class: 'qt-feed scroll' }, this.head, this.pills, this.grid, this.tail);
    this.upBtn = iconButton('back', 'Voltar ao topo', () => this.#toTop(), 'icon-btn qt-up');
    this.browse = h('div', { class: 'qt-browse' },
      h('div', { class: 'qt-top' }, h('button', { class: 'qt-brand', 'aria-label': 'Início', html: `<i>${icon('play')}</i><span>Questub</span>`, on: { click: () => { this.go('home', { cat: 'all' }); this.#toTop(); } } }),
        h('div', { class: 'qt-find' }, this.search.el, iconButton('mic', 'Pesquisar falando', () => sys.apps.load('voice').then(v => v.open(q => { this.search.set(q); this.#submit(q); })))), iconButton('gear', 'Chave e cota do YouTube', () => this.setup())),
      h('div', { class: 'qt-mid' }, rail, this.scroller), this.upBtn);
    this.main = h('div', { class: 'panel qt-main' }, this.browse, this.#player());
    this.leftEl = this.#left(); this.rightEl = this.#right();

    // Rolagem infinita: vale para dedo, roda do mouse e pinça, porque todos disparam "scroll".
    let ticking = false;
    this.scroller.addEventListener('scroll', () => {
      if (ticking) return; ticking = true;
      requestAnimationFrame(() => { ticking = false; const s = this.scroller; if (this.current && !this.watching && s.clientHeight) this.current.scroll = s.scrollTop; this.browse.classList.toggle('deep', s.scrollTop > s.clientHeight * 1.4); this.#nearEnd(); this.#sharpen(); });
    }, { passive: true });

    const win = sys.wm.make({
      id: 'questub', title: 'Questub', content: [this.leftEl, this.main, this.rightEl, this.bar], keep: () => this.soundOk === true && !!this.yt?.loadVideoById,
      size: p => (p ? { w: 580, h: 820 } : { w: 1000, h: 560 }), minW: 520, minH: 420,
      onResize: () => requestAnimationFrame(() => { this.#lay(); this.#fit(); this.#moveMark(); }),
      onMinimize: () => this.yt?.pauseVideo?.(),
      onExpand: () => this.mini(false),
      onClose: () => this.#dispose(),
    });
    win.el.classList.add('qt-win'); document.body.append(this.veil ??= h('div', { id: 'qt-veil', 'aria-hidden': 'true' }));
    win.stage.prepend(this.aura = h('div', { class: 'qt-aura', 'aria-hidden': 'true' }));
    this.wakeOn ??= (addEventListener('pointerdown', () => { this.pokeT = performance.now(); }, true), true);          // um toque em qualquer lugar da tela traz os botões de volta
    win.panel.object.live = true; return win;
  }
  #toTop() { const s = this.scroller; if (calm()) s.scrollTop = 0; else s.scrollTo({ top: 0, behavior: 'smooth' }); }
  /** A marca vermelha desliza até a aba escolhida. */
  #moveMark() { const b = this.nav[this.view], m = this.mark; if (!b?.offsetHeight) { m.style.opacity = 0; return; } Object.assign(m.style, { opacity: 1, width: b.offsetWidth + 'px', height: b.offsetHeight + 'px', transform: `translate(${b.offsetLeft}px, ${b.offsetTop}px)` }); }

  go(view, { cat = this.cat } = {}) {
    if (this.watching) this.#leave();
    if (view !== this.view || view === 'home') this.cat = view === 'home' ? cat : 'all';
    this.view = view;
    for (const [id, b] of Object.entries(this.nav)) { b.classList.toggle('on', id === view); b.setAttribute('aria-current', id === view ? 'page' : 'false'); }
    requestAnimationFrame(() => this.win && this.#moveMark());
    const pill = (label, on, act, ic) => h('button', { class: 'pill' + (on ? ' on' : ''), html: ic ? icon(ic) : '', on: { click: act } }, label);
    this.pills.replaceChildren(...(view === 'home' ? CATEGORIES.map(c => pill(c.label, c.id === this.cat, () => this.go('home', { cat: c.id })))
      : view === 'subs' ? [pill('Favoritos', this.tab === 'favs', () => { this.tab = 'favs'; this.go('subs'); }), pill('Inscrições', this.tab === 'subs', () => { this.tab = 'subs'; this.go('subs'); })]
      : view === 'history' && this.history.length ? [pill('Limpar histórico', false, () => { this.history = []; this.spots = {}; store.set('qt.history', []); store.set('qt.pos', {}); this.go('history'); }, 'trash')]
      : view === 'search' ? [pill(this.query, true, () => {}, 'search'), pill('Limpar', false, () => { this.search.set(''); this.go('home'); }, 'close'), ...this.asked4.filter(q => q !== this.query).slice(0, 5).map(q => pill(q, false, () => { this.search.set(q); this.#submit(q); }, 'history'))] : []));
    this.pills.hidden = !this.pills.children.length;
    this.#show(this.#feedFor(view, this.cat, this.tab));
  }

  #show(feed) {
    this.current = feed;
    const shorts = this.view === 'shorts';
    this.grid.className = 'qt-grid' + (shorts ? ' shorts' : '');
    this.grid.replaceChildren(); this.tail.replaceChildren(); this.head.replaceChildren(); this.hero = null;
    if (feed.stale) {
      this.#top(feed.shown); this.#append(feed.shown); this.scroller.scrollTop = 0;
      feed.refresh().then(list => {
        if (this.current !== feed) return;
        // Quem já desceu na lista não perde o lugar: o que é novo entra embaixo.
        const old = new Map([...this.grid.children].map(e => [e.dataset.id, e]));
        if (this.scroller.scrollTop < 60) { this.#top(list); for (const e of old.values()) e.classList.add('still'); this.grid.replaceChildren(...this.#rest(list).map((v, i) => old.get(v.id) || this.#card(v, this.view === 'trending' ? i + 1 : 0))); }
        else this.#append(list.filter(v => !old.has(v.id)));
        this.#sharpen(); this.#nearEnd();
      }).catch(() => { /* fica a lista guardada; o erro aparece se a pessoa pedir mais */ });
    } else if (feed.shown.length) {                                   // veio do cache: nenhuma unidade gasta
      this.#top(feed.shown); this.#append(feed.shown);
      this.scroller.scrollTop = feed.scroll;
      this.#nearEnd();
    } else { this.scroller.scrollTop = 0; feed.retryAt = 0; this.#more(); }     // abrir a lista de novo é um pedido explícito
  }

  /* ---- topo do início: destaque e continuar assistindo ---- */
  /** O que já está no destaque não se repete na grade. */
  #rest(list) { const up = this.hero?.ids; return up ? list.filter(v => !up.has(v.id)) : list; }
  #top(list) {
    const home = this.view === 'home' && this.cat === 'all', best = home ? list.filter(v => !v.live).slice(0, 4) : [], key = best.map(v => v.id).join(), same = key && this.hero?.key === key;
    if (same) while (this.hero.el.nextSibling) this.hero.el.nextSibling.remove(); else { this.head.replaceChildren(); this.hero = null; }      // o destaque que já está passando não recomeça
    if (!home) return;
    if (best.length > 1 && !same) {
      const slides = best.map((v, i) => h('button', { class: 'qt-slide', 'aria-label': 'Assistir ' + v.title, on: { click: e => this.play(v, { from: e.currentTarget.querySelector('img') }) } }, this.#cover(v.id),
        h('span', { class: 'qt-slide-text' }, h('em', { text: this.demo || !this.api.key ? 'Destaque' : `Nº ${i + 1} em alta` }), h('b', { text: v.title }), h('small', { text: [v.ch, this.#facts(v)].filter(Boolean).join(' • ') }), h('span', { class: 'qt-watch', html: icon('play') + 'Assistir' }))));
      const bars = best.map((v, i) => h('button', { class: 'qt-dot', 'aria-label': `Destaque ${i + 1}`, on: { click: () => this.#slide(i) } }, h('i')));
      this.hero = { el: h('div', { class: 'qt-hero' }, slides, h('div', { class: 'qt-dots' }, bars)), slides, bars, key, at: -1, t: 0, ids: new Set(best.map(v => v.id)) };
      this.head.append(this.hero.el); this.#slide(0);
    }
    const again = this.history.filter(v => { const p = this.spots[v.id]; return p && !v.live && p[0] > 12 && p[0] < p[1] * .94; }).slice(0, 8);
    if (again.length) this.head.append(h('h3', { class: 'qt-h', text: 'Continuar assistindo' }), h('div', { class: 'qt-shelf scroll-x' }, again.map((v, i) => { const [t, d] = this.spots[v.id];
      return h('button', { class: 'qt-again', style: { '--i': i }, 'aria-label': 'Continuar ' + v.title, on: { click: e => this.play(v, { from: e.currentTarget.querySelector('img') }) } }, this.#thumb(v), h('b', { text: v.title }), h('small', { text: d - t < 60 ? 'Falta menos de 1 min' : `Faltam ${Math.round((d - t) / 60)} min` })); })));
    if (this.head.children.length) this.head.append(h('h3', { class: 'qt-h', text: 'Para você' }));
  }
  /** Capa grande. Sem versão grande, o YouTube devolve um cinza de 120 px: fica a menor. */
  #cover(id) {
    const low = pic(id, 'hqdefault'), img = h('img', { alt: '', decoding: 'async', src: low }), hi = new Image(); hi.onload = () => { if (hi.naturalWidth > 480) img.src = hi.src; }; hi.src = pic(id, 'maxresdefault'); return img;
  }
  #slide(i) { const H = this.hero; if (!H) return; H.at = i; H.t = 0; H.slides.forEach((s, n) => { s.classList.toggle('on', n === i); s.toggleAttribute('inert', n !== i); }); H.bars.forEach((b, n) => { b.classList.toggle('on', n === i); b.classList.toggle('was', n < i); }); }

  #append(list) {
    const base = this.grid.children.length;
    this.grid.append(...this.#rest(list).map((v, i) => this.#card(v, this.view === 'trending' ? base + i + 1 : 0, i)));
    this.#sharpen();
  }
  /** Capas leves primeiro; as que estão à vista ganham a versão nítida logo depois. */
  #sharpen() {
    clearTimeout(this.sharpT);
    this.sharpT = setTimeout(() => {
      const s = this.scroller, h = s?.clientHeight; if (!h || this.watching) return;
      for (const c of this.grid.children) {
        const img = c.querySelector('.thumb img'); if (!img) continue;
        const y = c.offsetTop - s.scrollTop, near = y > -h * 1.2 && y < h * 1.6;
        if (near && !img.dataset.hd) {
          img.dataset.hd = 1; const hi = new Image(); hi.decoding = 'async';
          hi.onload = () => { if (hi.naturalWidth > 320 && img.dataset.hd) { img.src = hi.src; } }; hi.src = pic(c.dataset.id, 'sddefault');      // sem versão maior, o YouTube devolve um cinza de 120 px
        } else if (!near && img.dataset.hd && Math.abs(y) > h * 5) { delete img.dataset.hd; img.src = img.dataset.low; }     // longe da vista: devolve a memória
      }
    }, 350);
  }
  #nearEnd() {
    const s = this.scroller;
    if (!this.current || this.watching || !s.clientHeight) return;
    if (s.scrollHeight - s.scrollTop - s.clientHeight < s.clientHeight * 1.2) this.#more();
  }
  async #more() {
    const feed = this.current;
    if (feed.loading || feed.done) return;                            // trava contra requisições repetidas
    if (Date.now() < (feed.retryAt || 0)) return;
    const first = !this.grid.children.length;
    this.tail.replaceChildren(first ? this.#skeleton() : h('div', { class: 'spinner' }));
    try {
      const items = await feed.more();
      if (this.current !== feed) return;
      this.tail.replaceChildren();
      if (first) this.#top(items);
      this.#append(items);
      if (!this.grid.children.length && !this.hero) this.tail.replaceChildren(this.#empty());
      else requestAnimationFrame(() => this.#nearEnd());
    } catch (e) {
      if (this.current !== feed) return;
      const c = CATEGORIES.find(c => c.id === this.cat);
      if (e.reason === 'noChart' && this.view === 'home' && c.q) {    // sem ranking no Brasil: uma busca, guardada na sessão
        this.noChart.add(c.id); store.set('qt.noChart', [...this.noChart], sessionStorage);
        this.#show(this.#searchFeed(c));
        return;
      }
      this.tail.replaceChildren(h('div', { class: 'empty' }, h('b', { text: 'Não deu para carregar' }), e.message, h('br'),
        h('button', { class: 'btn', text: e.reason === 'keyInvalid' || e.reason === 'referrer' || e.reason === 'disabled' ? 'Trocar chave' : 'Tentar de novo', on: { click: () => { feed.retryAt = 0; ['keyInvalid', 'referrer', 'disabled'].includes(e.reason) ? this.setup() : this.#more(); } } })));
    }
  }
  #skeleton() {
    const s = this.view === 'shorts', bone = i => h('div', { style: { '--i': i } }, h('span', { class: 'thumb skel' }), h('div', { class: 'skel line' }));
    return h('div', {}, this.view === 'home' && this.cat === 'all' ? h('div', { class: 'qt-hero skel' }) : null, h('div', { class: 'qt-grid' + (s ? ' shorts' : '') }, Array.from({ length: s ? 10 : 6 }, (_, i) => bone(i))));
  }
  #empty() {
    const [ic, t, b] = this.view === 'subs' && this.tab === 'subs' ? ['star', 'Nenhuma inscrição', 'Abra um vídeo e escolha Seguir, na descrição. Os vídeos novos do canal aparecem aqui.']
      : this.view === 'subs' ? ['heart', 'Nenhum favorito', 'Na descrição de um vídeo, escolha Salvar.']
      : this.view === 'history' ? ['history', 'Histórico vazio', 'Os vídeos que você assistir aparecem aqui.'] : ['search', 'Nada encontrado', 'Tente outras palavras.'];
    return h('div', { class: 'empty qt-empty' }, h('span', { html: icon(ic) }), h('b', { text: t }), b);
  }

  #avatar(v, cls = 'qt-ava') {
    const url = this.api.avatars[v.chId];
    return url ? h('img', { class: cls, src: url, alt: '', decoding: 'async', referrerpolicy: 'no-referrer' }) : h('i', { class: cls, text: (v.ch || '?')[0].toUpperCase(), data: { ch: v.chId || '' } });
  }
  #paintAvatars() { for (const el of this.win?.el.querySelectorAll('i.qt-ava[data-ch]') || []) if (this.api.avatars[el.dataset.ch]) el.replaceWith(this.#avatar({ chId: el.dataset.ch })); }
  #thumb(v) {
    // Sem carregamento preguiçoso: no espaço 3D ele depende de o navegador acertar o que está à vista.
    const low = pic(v.id, 'mqdefault'), img = h('img', { alt: '', decoding: 'async', data: { low } }), p = this.spots[v.id];
    img.onload = () => img.classList.add('in');
    img.onerror = () => { if (img.src === low) img.remove(); else img.src = low; };      // sem nenhuma miniatura, fica só o fundo
    img.src = low;
    return h('span', { class: 'thumb' }, img, v.vr ? h('em', { class: 'vr', text: '360°' }) : null,
      v.live ? h('em', { class: 'live', text: 'AO VIVO' }) : v.sec ? h('em', { text: fmtTime(v.sec) }) : null, p && p[0] > 12 && !v.live ? h('u', { style: { width: Math.min(100, p[0] / p[1] * 100) + '%' } }) : null);
  }
  #facts(v) { return [v.views != null ? `${fmtCount(v.views)} visualizações` : null, v.at ? ago(v.at) : null].filter(Boolean).join(' • '); }
  #card(v, rank, i = 0) {
    return h('div', { class: 'qt-cell', data: { id: v.id }, style: { '--i': Math.min(i, 11) } }, h('button', { class: 'qt-card', 'aria-label': v.title, on: { click: e => this.play(v, { from: e.currentTarget.querySelector('.thumb img') }) } }, this.#thumb(v), rank ? h('i', { class: 'qt-rank', text: rank }) : null,
      h('span', { class: 'qt-meta' }, this.#avatar(v), h('b', { text: v.title }), h('small', { text: [v.ch, this.#facts(v)].filter(Boolean).join(' • ') }))), this.#addBtn(v));
  }
  /** Com a mira parada numa capa, ela mostra três momentos do vídeo, como um trailer mudo. */
  #peek(now) {
    if (now - (this.peekT || 0) < 160) return; this.peekT = now; const card = this.scroller.querySelector('.qt-card.hover'), P = this.peeked;
    if (P && P.card !== card) { P.el.classList.remove('in'); setTimeout(() => P.el.remove(), 300); this.peeked = null; }
    if (!card || calm()) return; const id = card.parentNode.dataset.id;
    if (!this.peeked) { this.peeked = { card, id, t: now, i: 0, el: h('span', { class: 'qt-peek' }) }; for (const n of [1, 2, 3]) this.peeked.el.append(h('img', { alt: '', src: pic(id, 'mq' + n) })); card.querySelector('.thumb').append(this.peeked.el); return; }
    const q = this.peeked, i = Math.floor((now - q.t - 450) / 900); if (i < 0) return; q.el.classList.add('in'); [...q.el.children].forEach((m, n) => m.classList.toggle('on', n === i % 3));
  }

  /* ---- fila ---- */
  #addBtn(v) {
    const has = this.queue.some(q => q.id === v.id), b = iconButton(has ? 'check' : 'plus', 'Colocar na fila', () => { const on = this.enqueue(v); b.innerHTML = icon(on ? 'check' : 'plus'); b.classList.toggle('on', on); this.#pop(b); }, 'qt-add' + (has ? ' on' : ''));
    return b;
  }
  #pop(el) { el.classList.remove('popped'); void el.offsetWidth; el.classList.add('popped'); }
  /** Põe ou tira da fila. Devolve se ficou nela. */
  enqueue(v, front = false) {
    const had = this.queue.some(q => q.id === v.id); this.queue = this.queue.filter(q => q.id !== v.id);
    if (!had) front ? this.queue.unshift(v) : this.queue.push(v);
    store.set('qt.queue', this.queue); this.#paintQueue();
    if (!this.sys.cinema.on) this.sys.hint(had ? 'Saiu da fila.' : this.queue.length === 1 ? 'É o próximo a tocar.' : `Na fila: ${this.queue.length} vídeos.`, 2200);
    return !had;
  }
  #paintQueue() {
    if (!this.queueBox || !this.video) return;
    const n = this.queue.length, row = v => h('div', { class: 'qt-cell' }, this.#row(v, () => { this.queue = this.queue.filter(q => q !== v); store.set('qt.queue', this.queue); this.play(v); }), iconButton('close', 'Tirar da fila', () => this.enqueue(v), 'qt-add'));
    this.queueBox.replaceChildren(...(n ? [h('h4', { text: n === 1 ? 'Na fila' : `Na fila, ${n} vídeos` }), ...this.queue.map(row), h('h4', { text: 'Relacionados' })] : []));
  }
  /** Quem toca depois deste: a fila primeiro; depois, se a pessoa quiser, um relacionado. */
  #upNext() { return this.queue[0] || (this.prefs.auto && this.related?.find(x => x.id !== this.video?.id && !this.history.slice(0, 12).some(q => q.id === x.id))) || null; }
  next(pick = false) {
    const v = this.#upNext() || (pick && this.related?.find(x => x.id !== this.video?.id)); if (!v) return false;
    if (v === this.queue[0]) { this.queue.shift(); store.set('qt.queue', this.queue); }
    this.play(v, { stay: true }); return true;
  }
  /** O vídeo visto antes deste. Já no começo do atual, volta um; depois disso, recomeça. */
  prev() {
    const at = this.yt?.getCurrentTime?.() || 0, i = this.history.findIndex(x => x.id === this.video?.id), v = this.history[i + 1];
    if (at > 5 || !v) { this.yt?.seekTo?.(0, true); this.seekTo = 0; this.seekHold = performance.now() + 1100; return; } this.play(v, { stay: true, quiet: true });
  }

  async #submit(q) {
    if (!q) return;
    const id = parseVideoId(q);
    if (id) { this.search.set(''); return this.play(await this.#lookup(id)); }
    this.asked4 = [q, ...this.asked4.filter(x => x !== q)].slice(0, 8); store.set('qt.searches', this.asked4);
    if (this.demo || !this.api.key) {
      const hits = DEMO.filter(v => (v.title + v.ch).toLowerCase().includes(q.toLowerCase()));
      if (hits.length) { this.query = q; this.view = 'search'; this.pills.hidden = true; this.#show(this.#local(hits)); }
      else this.sys.toast('Busca indisponível no modo demo', 'Cole um link do YouTube ou adicione sua chave na engrenagem.', 'key');
      return;
    }
    this.query = q; this.go('search');
  }
  async #lookup(id) {
    const known = [...DEMO, ...this.history, ...this.favs, ...Feed.cached().flatMap(f => f.items)].find(v => v.id === id);
    if (known) return known;
    try {
      if (this.api.key && !this.demo) { const [v] = await this.api.byIds([id]); if (v) return v; }
      else { const o = await (await fetch(`https://www.youtube.com/oembed?format=json&url=https://www.youtube.com/watch?v=${id}`)).json(); return { id, title: o.title, ch: o.author_name, sec: 0, views: null }; }
    } catch { /* segue sem metadados */ }
    return { id, title: 'Vídeo do YouTube', ch: '', sec: 0, views: null };
  }

  /* ---- player ---- */
  #player() {
    this.frame = h('div', { class: 'qt-frame' }, this.slot = h('div', { id: 'qt-yt' }));
    this.soundTip = h('div', { class: 'qt-sound', text: '', hidden: true }); this.tapOn ??= (addEventListener('click', e => { if (e.isTrusted && this.needTap && !this.sys.box.on) this.unlock(); }, true), true);      // vale um toque em qualquer lugar da tela
    this.poster = h('div', { class: 'qt-poster' }, h('i', { class: 'spinner' })); this.rim = h('div', { class: 'qt-rim' }); this.frame.append(this.poster, this.rim);
    // Cobre o player: o toque do dedo chega a nós, e não ao YouTube.
    this.cover = h('div', { class: 'qt-catch' }); this.flash = h('div', { class: 'qt-flash', 'aria-hidden': 'true' });
    this.edges = ['a', 'b'].map(c => h('span', { class: 'qt-edge ' + c }));
    this.screen = h('div', { class: 'qt-screen' }, this.frame, this.cover, this.flash, this.soundTip, this.edges);
    this.frame.addEventListener('handtap', e => this.#tapAt(e.detail));
    this.cover.addEventListener('click', e => this.#tapAt({ x: e.clientX, y: e.clientY })); this.cover.dataset.tap = '';
    this.tNow = h('span', { text: '0:00' }); this.tEnd = h('span', { text: '0:00' }); this.bubble = h('div', { class: 'qt-bubble', 'aria-hidden': 'true' });
    this.seek = slider({ label: 'Progresso', max: 1, onStart: () => this.bubble.classList.add('in'), onInput: v => { this.tNow.textContent = this.bubble.textContent = fmtTime(v); this.bubble.style.left = v / (this.seek.max || 1) * 100 + '%'; }, onChange: v => { this.bubble.classList.remove('in'); this.yt?.seekTo?.(v, true); this.seekTo = v; this.seekHold = performance.now() + 1100; } });
    this.seek.el.append(this.bubble);
    this.playBtn = iconButton('play', 'Reproduzir ou pausar', () => this.toggle(), 'icon-btn play');
    const tile = (ic, label, act, cls = '') => h('button', { class: 'qt-tile ' + cls, html: icon(ic), 'aria-label': label, on: { click: act } }, h('span', { text: label }));
    this.volBtn = tile('audio', 'Som', () => this.panel('sound')); this.tuneBtn = tile('gear', 'Ajustes', () => this.panel('tune'));
    this.curveBtn = tile('curve', 'Curvar', () => this.panel('curve'), 'hot'); this.modeBtn = tile('modes', 'Modos', () => this.panel('place'), 'hot');
    this.cineBtn = tile('cinema', 'Cinema', () => this.sys.setTheater(this.win.theater ? null : this.win), 'cine');
    this.miniPlay = iconButton('play', 'Reproduzir ou pausar', () => this.toggle()); this.miniTitle = h('b'); this.miniLine = h('u');
    const chip = (ic, label, to) => h('button', { class: 'qt-chip', html: icon(ic), 'aria-label': label, on: { click: () => this.turn(to, true) } }, h('span', { text: label }));
    this.chips = { left: chip('info', 'Descrição', 'left'), right: chip('queue', 'A seguir', 'right') }; this.clock = h('span', { class: 'qt-clock' });
    // Por cima do vídeo, como no Quest: de um lado, voltar e a hora; do outro, a busca e as abas.
    this.over = h('div', { class: 'qt-over' }, h('button', { class: 'qt-chip home', html: icon('back') + `<i>${icon('play')}</i>`, 'aria-label': 'Voltar para a lista', on: { click: () => this.back() } }), this.clock, h('i'),
      h('button', { class: 'qt-chip round', html: icon('search'), 'aria-label': 'Pesquisar outro vídeo', on: { click: () => { this.back(); this.search.el.click(); } } }), this.chips.left, this.chips.right);
    this.nowT = h('b'); this.nowS = h('small');
    this.bar = h('div', { class: 'qt-bar' },
      h('div', { class: 'qt-seek' }, this.tNow, this.seek.el, this.tEnd),
      h('div', { class: 'qt-ctl' },
        h('div', { class: 'qt-now' }, this.nowT, this.nowS),
        h('div', { class: 'qt-keys' }, iconButton('prev', 'Vídeo anterior', () => this.prev()), iconButton('back10', 'Voltar 10 segundos', () => this.#skip(-10)), this.playBtn, iconButton('fwd10', 'Avançar 10 segundos', () => this.#skip(10)), iconButton('skip', 'Próximo vídeo', () => this.next(true))),
        h('div', { class: 'qt-tiles' }, this.volBtn, this.curveBtn, this.modeBtn, tile('move', 'Tela', () => this.sys.cinema.sheet(), 'cine-only'), this.tuneBtn, this.cineBtn)));
    return this.playerEl = h('div', { class: 'qt-player' }, this.screen, this.over,
      h('div', { class: 'qt-minibar' }, this.miniLine, this.miniPlay, this.miniTitle, iconButton('expand', 'Voltar ao tamanho normal', () => (this.corner ? this.#tuckIn(false) : this.mini(false))), iconButton('close', 'Fechar o vídeo', () => (this.corner ? this.#stop() : this.win.close()))));
  }
  #paintPlay() { for (const b of [this.playBtn, this.miniPlay]) b.innerHTML = icon(this.playing ? 'pause' : 'play'); }
  /** Pinça ou toque no vídeo: nos lados, volta ou avança; no meio, pausa. */
  #tapAt(at) {
    if (!this.video || this.needTap || this.needStart || this.win.theater) return; if (this.corner) return this.#tuckIn(false); if (this.panelKind) return this.panel(null); if (this.turned && !this.sys.view.portrait) return this.turn(null);
    const [A, B] = this.edges.map(e => e.getBoundingClientRect()), dx = B.left - A.left, dy = B.top - A.top, q = at && this.sys.toScreen(at.x, at.y, this.screen), k = q ? ((q.x - A.left) * dx + (q.y - A.top) * dy) / (dx * dx + dy * dy || 1) : .5;      // vale também com o iPhone inclinado
    if (k < .24 || k > .76) this.#skip(k < .5 ? -10 : 10); else { this.toggle(); this.#blink(this.playing ? 'play' : 'pause'); }
  }
  /** Símbolo que pulsa no meio do vídeo. */
  #blink(ic) { this.flash.className = 'qt-flash'; this.flash.innerHTML = `<i>${icon(ic)}</i>`; void this.flash.offsetWidth; this.flash.classList.add('mid'); }

  /* ---- cinema, miniatura e botões que somem ---- */
  get progress() { return this.video && !this.video.live && this.seek.max > 1 ? this.seek.value / this.seek.max : 0; }
  get #tall() { return this.view === 'shorts' && this.video?.sec <= 180 && !this.win?.theater; }
  /** Largura dividida pela altura da imagem que aparece. */
  get ratio() { return this.prefs.shape === 'auto' && this.#tall ? 9 / 16 : RATIO[this.prefs.shape] || RATIO.auto; }
  /** Chamado pelo modo cinema ao entrar e ao sair. */
  cinema(on) {
    if (!this.win) return; if (on && this.corner) this.#tuckIn(false); this.panel(null); this.turn(null); this.cineBtn.lastChild.textContent = on ? 'Sair' : 'Cinema';
    this.#setIdle(false); this.controls(!on); this.pokeT = performance.now(); this.#catching(); this.#lay();
    if (this.prefs.volume > 0 && !this.needTap) this.yt?.setVolume?.(on ? 100 : this.prefs.volume * 100);
  }
  controls(on) { this.shownControls = on; this.bar.toggleAttribute('inert', !on); this.win.el.classList.toggle('ctl', on); if (!on) this.panel(null); }
  #catching() { const need = this.needTap || this.needStart || (this.spherical && !this.win?.theater && !this.idle); this.playerEl.classList.toggle('catch', !need); }
  mini(on) {
    if (!this.win || this.win.mini === on || (on && !this.video)) return;
    if (this.win.theater) this.sys.setTheater(null); if (this.corner) this.#tuckIn(false);
    this.#setIdle(false); this.panel(null); this.turn(null); this.win.el.classList.toggle('small', on); requestAnimationFrame(() => { this.#lay(); this.#fit(); }); this.miniTitle.textContent = this.video?.title || ''; this.sys.wm.setMini(this.win, on); this.pokeT = performance.now();
  }
  /** Outro app vai abrir: se algo está tocando, segue num canto. */
  tuck() { if (this.video && this.playing && !this.win?.minimized) this.mini(true); }
  /** Sem ninguém passar a mira (ou o dedo) pela janela por um tempo, tudo some e o vídeo cresce até encher a tela. */
  #watchIdle(now, dt) {
    const { win } = this, { interaction: I, dock } = this.sys, can = this.playing && this.started && !this.corner && !win.theater && !win.mini && !win.minimized && !win.el.classList.contains('dragging') && !this.panelKind && !this.needStart && !this.seek.dragging && !this.endCard && !this.frame.querySelector('.qt-err');
    if (!can || (!this.wantClean && (I.busy(win.el, dt) || I.over(dock.el) || I.over(document.getElementById('home-btn'))))) this.pokeT = now;
    if (this.wantClean && now > this.wantClean) this.wantClean = 0;
    this.#setIdle(now - this.pokeT > IDLE_MS); this.#catching();
  }
  /** Quanto a janela cresce para o vídeo encher a tela. Com outras abertas, fica do tamanho que está. */
  #fullSize() {
    const { sys, win } = this, { view: V, wm } = sys, others = wm.visible.some(w => w !== win && !w.mini), px = wm.scale; if (others) return { scale: 1, drop: 0 };
    const ar = this.ratio, w = Math.min(win.w, win.h * ar) * px, k = Math.min(V.W / w, V.H / (w / ar)) * (win.moved ? win.panel.goal.dist / wm.R : 1);
    return { scale: clamp(k, 1, sys.box.on ? 1.15 : 2), drop: win.moved ? 0 : wm.lift };
  }
  #setIdle(on) {
    if (!!this.idle === on) return; this.idle = on; clearTimeout(this.idleT);
    const p = this.playerEl, W = this.win.el; if (on) this.turn(null); for (const e of [this.over, this.bar, this.win.bar, this.leftEl, this.rightEl]) e.toggleAttribute('inert', on);
    p.classList.add('easing'); W.classList.toggle('idle', on); document.body.classList.toggle('watching', on);
    if (on) this.idleT = setTimeout(() => { W.classList.add('gone'); this.#lay(); this.#fit(); this.win.panel.full = this.#fullSize(); }, 380); else { W.classList.remove('gone'); this.win.panel.full = null; this.#lay(); this.#fit(); this.idleT = setTimeout(() => p.classList.remove('easing'), 450); }
  }
  #left() {
    this.title = h('b'); this.sub = h('small'); this.face = h('span', { class: 'qt-face' }); this.chName = h('b');
    this.follow = h('button', { class: 'pill qt-follow', text: 'Seguir', on: { click: () => this.#toggleSub() } });
    this.likeBtn = h('button', { class: 'qt-act fav', on: { click: () => this.#like() } }); this.words = h('p', { class: 'qt-text' }); this.nums = h('small');
    this.about = h('div', { class: 'qt-about' }, this.title, this.sub, h('div', { class: 'qt-chan' }, this.face, this.chName, this.follow), h('div', { class: 'qt-acts' }, this.likeBtn, this.lineBtn = h('button', { class: 'qt-act', on: { click: () => { this.enqueue(this.video); this.#paintLike(); } } })), h('div', { class: 'qt-story' }, this.nums, this.words));
    this.talk = h('div', { class: 'qt-list scroll' }); this.talk.addEventListener('scroll', () => { const s = this.talk; if (this.leftMode === 'com' && s.scrollHeight - s.scrollTop - s.clientHeight < s.clientHeight) this.#moreTalk(); }, { passive: true });
    this.leftTab = segmented([['desc', 'Descrição'], ['com', 'Comentários']], 'desc', v => { this.leftMode = v; this.#fillLeft(); });
    return h('div', { class: 'panel qt-side qt-left' }, h('div', { class: 'qt-side-head' }, this.leftTab), this.talk);
  }
  #right() {
    this.list = h('div', { class: 'qt-list scroll' });
    this.list.addEventListener('scroll', () => { const s = this.list; if (s.scrollHeight - s.scrollTop - s.clientHeight < s.clientHeight) this.#moreRight(); }, { passive: true });
    return h('div', { class: 'panel qt-side qt-right' }, h('div', { class: 'qt-side-head' }, h('h4', { text: 'A seguir' }), h('span', { text: 'Automático' }), toggle(this.prefs.auto, 'Tocar o próximo sozinho', v => { this.prefs.auto = v; this.savePrefs(); })), this.list);
  }

  /* ---- os três painéis ---- */
  /**
   * Traz para o meio a aba de um lado. Pedida pelo botão, fica até ser fechada ou até a mira passar por ela e voltar ao vídeo.
   * Com o celular em pé, as duas dividem o mesmo lugar, embaixo do controle.
   */
  turn(side, press = false) {
    if (press && this.turned === side) side = null; if (this.turned === side) return; this.turned = side; this.turnBy = press ? 'press' : 'aim'; this.turnT = 0;
    const W = this.win?.el; if (!W) return; W.classList.toggle('turn-left', side === 'left'); W.classList.toggle('turn-right', side === 'right'); for (const k in this.chips) this.chips[k].classList.toggle('on', k === side); this.#lay(); if (press || side) this.sys.sound.play('hover');
  }
  /** Mira parada numa aba do lado: ela vem. De volta ao vídeo, tudo volta. */
  #lean(dt) {
    const I = this.sys.interaction; if (this.sys.view.portrait || this.idle || this.panelKind || this.crowd || !this.watching || this.win.theater || this.win.mini) return;
    const on = I.over(this.leftEl) ? 'left' : I.over(this.rightEl) ? 'right' : I.over(this.main) || I.over(this.bar) ? 'mid' : null;
    if (on && on !== 'mid' && on === this.turned) this.turnBy = 'aim';                         // quem veio pelo botão e já foi usado sai como os outros
    const want = !on || on === (this.turned || 'mid') || (on === 'mid' && this.turnBy === 'press') ? null : on;
    this.turnT = want && want === this.turnTo ? (this.turnT || 0) + dt : 0; this.turnTo = want; if (this.turnT > (want === 'mid' ? .5 : .28)) this.turn(want === 'mid' ? null : want);
  }
  /** Lugar de cada peça ao assistir, em pixels da janela: o vídeo no meio, o controle embaixo, as abas dos lados. */
  #lay() {
    const { win, sys } = this; if (!win) return; const { w: W, h: H } = win, up = sys.view.portrait, s = win.el.style, set = o => { for (const k in o) o[k] == null ? s.removeProperty(k) : s.setProperty(k, typeof o[k] === 'number' ? Math.round(o[k]) + 'px' : o[k]); };
    this.crowd = !up && sys.wm.visible.some(w => w !== win && !w.mini); win.el.classList.toggle('crowd', this.crowd);
    this.area = null; const free = !this.watching || win.theater || win.mini;
    if (free || win.el.classList.contains('gone')) { if (!free) this.area = { w: W, h: H }; set({ '--mx': null, '--my': null, '--mw': null, '--mh': null, '--pan': null }); return; }
    const deck = up ? DECK_UP : DECK, w = Math.min(W, (H - deck) * 16 / 9), hh = w * 9 / 16, x = (W - w) / 2, y = up ? 0 : Math.max(0, (H - deck - hh) / 2), pan = up || this.crowd || !this.turned ? 0 : Math.max(0, SIDE + GAP * 2 - x) * (this.turned === 'left' ? 1 : -1);
    this.area = { w, h: hh }; set({ '--mx': x, '--my': y, '--mw': w, '--mh': hh, '--deck': deck - GAP, '--pan': pan, '--side': SIDE, '--low': up ? hh + deck + GAP : null, '--lh': up ? Math.max(120, H - hh - deck - GAP) : null });
  }
  /** Sai do vídeo para a lista: tocando, ele continua no canto; parado, fecha. */
  back() { this.#leave(); if (this.current?.local && (this.view === 'history' || this.view === 'subs')) return this.go(this.view); this.#listAgain(); }
  #leave() { if (this.playing && this.started && !this.endCard) this.#tuckIn(true); else this.#stop(); }
  /** A grade continua montada; só devolve a posição da rolagem. Nenhuma chamada à API. */
  #listAgain() {
    if (this.view === 'home' && this.cat === 'all' && this.current) this.#top(this.current.shown);      // o que acabou de ser visto entra em "Continuar assistindo"
    this.scroller.scrollTop = this.current?.scroll || 0; this.#moveMark(); this.current?.save();
  }
  /** O vídeo vai para o canto da lista, ou volta a ocupar o meio. */
  #tuckIn(on) {
    if (!this.video || !!this.corner === on) return; this.panel(null); this.turn(null); this.#setIdle(false); this.#mark(true); if (on && this.win.theater) this.sys.setTheater(null);
    this.corner = on; const W = this.win.el; W.classList.toggle('corner', on); W.classList.toggle('playing', !on); if (on && !calm()) this.#enter(); this.pokeT = performance.now(); this.#catching(); this.#lay(); requestAnimationFrame(() => this.#fit());
  }
  #enter() { this.browse.classList.remove('enter'); void this.browse.offsetWidth; this.browse.classList.add('enter'); }

  /** from: a capa que foi tocada; ela voa e vira a tela. */
  async play(v, { from, stay = false, quiet = false } = {}) {
    const small = stay && this.corner, fly = from && !small && this.#flight(from); this.#mark(true); this.#endOff();
    this.halted = false; this.video = v; if (!small) { this.corner = false; this.win.el.classList.remove('corner'); this.win.el.classList.add('playing'); }
    this.title.textContent = this.nowT.textContent = v.title; this.sub.textContent = this.#facts(v); this.nowS.textContent = this.chName.textContent = v.ch || 'YouTube'; this.face.replaceChildren(v.ch ? this.#avatar(v) : '');
    this.follow.hidden = !v.chId; this.#paintSub(); this.#paintLike();
    this.seek.setMax(v.sec || 1); this.seek.set(0); this.seek.setBuffer(0); this.tNow.textContent = '0:00'; this.tEnd.textContent = v.live ? 'AO VIVO' : fmtTime(v.sec);
    this.frame.querySelector('.qt-err')?.remove(); this.panel(null);
    this.spherical = false; this.started = this.needStart = this.asked = this.needTap = false; this.soundTip.hidden = true; this.seekTo = null; this.seekHold = 0;
    // Continua de onde parou, a não ser que já estivesse no fim.
    const p = this.spots[v.id], at = this.startAt = p && !v.live && p[0] > 12 && p[0] < p[1] * .94 ? Math.max(0, p[0] - 2) : 0;
    if (!quiet) { this.history = [v, ...this.history.filter(x => x.id !== v.id)].slice(0, 100); store.set('qt.history', this.history); }      // voltar um vídeo não embaralha a ordem
    this.poster.style.backgroundImage = `url(${pic(v.id, 'mqdefault')})`; this.poster.classList.remove('off');      // a capa cobre a espera
    this.light.load(v);
    this.miniTitle.textContent = v.title; this.related = null; if (!this.win.theater) this.pokeT = performance.now();
    this.leftMode = 'desc'; this.leftTab.setValue('desc'); this.#fillLeft(); this.#fillRight(); this.turn(null); this.#lay();
    requestAnimationFrame(() => { this.#lay(); this.#fit(); fly?.(); });
    try {
      const YT = await loadYT();
      if (this.video !== v) return;
      // Som já liberado neste player continua liberado: não silencia de novo a cada vídeo.
      if (this.yt?.loadVideoById) { if (!this.soundOk) this.yt.mute(); this.yt.loadVideoById({ videoId: v.id, startSeconds: at }); this.#watch(v); return; }
      if (this.yt) return;
      this.#engine(YT, v.id, at);
    } catch (e) { this.#error(e.message); }
  }
  /** Lugar de um elemento dentro do painel, sem contar a inclinação 3D. */
  #spot(el) { let x = 0, y = 0; for (let e = el; e && e !== this.main; e = e.offsetParent) { x += e.offsetLeft - (e === el ? 0 : e.scrollLeft); y += e.offsetTop - (e === el ? 0 : e.scrollTop); } return { x, y, w: el.offsetWidth, h: el.offsetHeight }; }
  /** Prepara o voo da capa até a tela. Devolve a função que solta a animação quando a tela já tem tamanho. */
  #flight(img) {
    if (calm() || this.sys.box.on || !img.offsetWidth || !this.main.contains(img)) return null; const a = this.#spot(img), src = img.currentSrc || img.src;
    return () => {
      const b = this.#spot(this.frame); if (!b.w) return; const g = h('img', { class: 'qt-fly', src, alt: '' }); Object.assign(g.style, { left: b.x + 'px', top: b.y + 'px', width: b.w + 'px', height: b.h + 'px' }); this.main.append(g);
      const go = g.animate([{ transform: `translate(${a.x - b.x}px, ${a.y - b.y}px) scale(${a.w / b.w}, ${a.h / b.h})`, borderRadius: '40px' }, { transform: 'none', borderRadius: '0px' }], { duration: 480, easing: 'cubic-bezier(.22, 1, .36, 1)' });
      const end = () => { g.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, fill: 'forwards' }).finished.then(() => g.remove(), () => g.remove()); }; go.finished.then(end, () => g.remove());
    };
  }
  /** Começa mudo: é a única forma de o iOS iniciar sem um toque dentro do player. */
  #engine(YT, id, at = 0) {
    this.yt = new YT.Player(this.slot, {
      width: 1280, height: 720, videoId: id,
      playerVars: { autoplay: 1, mute: 1, controls: 0, playsinline: 1, rel: 0, fs: 0, iv_load_policy: 3, disablekb: 1, hl: 'pt-BR', start: Math.floor(at), origin: location.origin },
      events: {
        onReady: () => { this.#fit(); if (!this.video) return; if (this.video.id !== id) this.yt.loadVideoById({ videoId: this.video.id, startSeconds: this.startAt || 0 }); else this.yt.playVideo(); this.#watch(this.video); },
        onAutoplayBlocked: () => this.#needStart(),
        onStateChange: e => this.#state(e.data),
        onError: e => this.#error(e.data),
        onPlaybackQualityChange: () => this.#paintQuality(),
      },
    });
    const f = this.yt.getIframe?.(); if (f) { f.allow = 'autoplay; encrypted-media; gyroscope; accelerometer; picture-in-picture'; f.referrerPolicy = 'strict-origin-when-cross-origin'; }
  }

  #state(s) {
    if (!this.video) { if (s === 1 && !this.opening) this.yt?.pauseVideo?.(); return; }      // ainda é o vídeo mudo da preparação: carregou, para
    const { PLAYING, PAUSED, ENDED, BUFFERING } = window.YT.PlayerState;
    this.playing = s === PLAYING || s === BUFFERING;
    this.#paintPlay();
    if (s === PLAYING) {
      this.poster.classList.add('off'); this.#endOff();
      if (this.needStart) { this.needStart = false; this.soundTip.hidden = true; }
      if (!this.started) { this.started = true; this.frame.querySelector('.qt-err')?.remove(); this.yt.setPlaybackRate(this.prefs.rate); this.#trySound(); this.#paintQuality(); if (this.prefs.cc) this.#captions(); if (this.startAt) this.#resumed(); }
      const sp = this.yt.getSphericalProperties?.(); this.spherical = !!(sp && Object.keys(sp).length); if (this.spherical && this.win.theater) this.sys.cinema.setRoom('here', { save: false });      // no 360° a imagem é que cerca a pessoa: sem sala
    }
    if (s === PAUSED && this.needTap && !this.asked && !this.halted) {          // o toque do dedo dentro do player destrava o som
      this.needTap = false; this.soundTip.hidden = true; this.soundOk = true;
      this.yt.unMute(); this.yt.setVolume(this.prefs.volume * 100); this.yt.playVideo();
    }
    if (s === PAUSED || s === PLAYING) this.asked = false;
    if (s === PAUSED) this.#mark(true);
    if (s === ENDED) this.#ended();
  }
  /** Avisa que retomou, com um botão para ver do começo. */
  #resumed() {
    const el = h('div', { class: 'qt-resume', data: { cover: '' } }, h('span', { text: `Continuando de ${fmtTime(this.startAt)}` }), h('button', { class: 'pill', text: 'Ver do início', on: { click: () => { this.seekTo = 0; this.yt.seekTo(0, true); this.seekHold = performance.now() + 1100; el.remove(); } } }));
    this.screen.querySelector('.qt-resume')?.remove(); this.screen.append(el); setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 400); }, 6500);
  }
  /** Guarda onde o vídeo está. */
  #mark(now) {
    const v = this.video; if (!v || v.live || this.tune || !this.started || !this.yt?.getCurrentTime) return; const t = performance.now(); if (!now && t - (this.markT || 0) < 5000) return; this.markT = t;
    const at = this.yt.getCurrentTime() || 0, d = this.yt.getDuration?.() || v.sec; if (!d || at < 1) return; this.spots[v.id] = [Math.round(at), Math.round(d), Date.now()];
    const ids = Object.keys(this.spots); if (ids.length > 150) for (const k of ids.sort((a, b) => this.spots[a][2] - this.spots[b][2]).slice(0, 30)) delete this.spots[k]; store.set('qt.pos', this.spots);
  }

  /* ---- fim do vídeo ---- */
  #ended() {
    const v = this.video; if (this.tune) return; delete this.spots[v.id]; store.set('qt.pos', this.spots);
    if (this.sys.cinema.ended()) return; if (this.win.mini || this.corner) { this.next(); return; }
    this.#endOff(); this.panel(null); const nxt = this.#upNext(), again = h('button', { class: 'btn', html: icon('reload'), on: { click: () => { this.#endOff(); this.yt.seekTo(0, true); this.yt.playVideo(); } } }, 'De novo');
    if (nxt) {
      const ring = h('b', { text: NEXT_S }), art2 = h('button', { class: 'qt-next', 'aria-label': 'Tocar agora: ' + nxt.title, on: { click: () => this.next() } }, this.#thumb(nxt), h('span', { class: 'qt-ring', html: '<svg viewBox="0 0 60 60"><circle cx="30" cy="30" r="26"/><circle class="run" cx="30" cy="30" r="26" pathLength="100"/></svg>' }, ring));
      this.endCard = h('div', { class: 'qt-end', data: { cover: '' } }, h('small', { text: 'A seguir' }), h('h3', { text: nxt.title }), art2, h('div', {}, h('button', { class: 'btn primary', html: icon('play'), on: { click: () => this.next() } }, 'Tocar agora'), h('button', { class: 'btn', text: 'Cancelar', on: { click: () => { clearInterval(this.endT); this.#endOff(); this.#finale(v); } } }), again));
      let left = NEXT_S; this.endT = setInterval(() => { if (document.hidden) return; ring.textContent = --left; if (left <= 0) { clearInterval(this.endT); this.next(); } }, 1000); this.screen.append(this.endCard);
    } else this.#finale(v, again);
  }
  #finale(v, again) {
    again ??= h('button', { class: 'btn', html: icon('reload'), on: { click: () => { this.#endOff(); this.yt.seekTo(0, true); this.yt.playVideo(); } } }, 'De novo');
    const more = (this.related || []).filter(x => x.id !== v.id).slice(0, 3);
    this.endCard = h('div', { class: 'qt-end', data: { cover: '' } }, h('h3', { text: 'Fim' }), more.length ? h('div', { class: 'qt-more' }, more.map((x, i) => h('button', { class: 'qt-again', style: { '--i': i }, on: { click: () => this.play(x) } }, this.#thumb(x), h('b', { text: x.title })))) : null, h('div', {}, again)); this.screen.append(this.endCard);
  }
  #endOff() { clearInterval(this.endT); this.endCard?.remove(); this.endCard = null; }

  /** O iOS pausa vídeos que ganham som sem toque. Se acontecer, volta a tocar mudo e pede o toque. */
  #trySound() {
    if (this.prefs.volume <= 0) return;
    if (this.soundOk === false) { this.#askSound(); return; }              // já se sabe que este iPhone pede o toque: não interrompe o vídeo de novo
    this.yt.unMute(); this.yt.setVolume(this.prefs.volume * 100);
    const v = this.video;
    setTimeout(() => {
      if (this.video !== v || !this.yt?.getPlayerState) return;
      if (this.yt.getPlayerState() === window.YT.PlayerState.PAUSED || this.yt.isMuted()) {
        if (this.asked || this.halted) return;                             // foi a pessoa que pausou, ou o Jarvis
        this.soundOk = false; this.yt.mute(); this.yt.playVideo();
        setTimeout(() => this.video === v && this.#askSound(), 350);
      } else this.soundOk = true;
    }, 650);
  }
  #askSound() { this.needTap = true; this.soundTip.textContent = this.sys.box.on ? 'O celular segurou o som deste vídeo. Ele é liberado no botão Começar, ao entrar' : 'O celular segurou o som. Um toque na tela libera, só desta vez'; this.soundTip.hidden = false; if (this.sys.box.on) setTimeout(() => { if (this.sys.box.on) this.soundTip.hidden = true; }, 7000); }
  #needStart() { if (!this.video || this.started) return; this.needStart = true; this.poster.classList.add('off'); this.soundTip.textContent = this.sys.box.on ? 'O vídeo não começou. A economia de bateria do celular pode segurar vídeos: desligue antes de entrar' : 'O celular segurou o vídeo. Um toque nele com o dedo libera'; this.soundTip.hidden = false; }
  /** Se o vídeo não começar em alguns segundos, tenta de novo uma vez e depois explica o que fazer. */
  #watch(v) {
    clearTimeout(this.watchT); let tries = 0;
    const look = () => {
      if (this.video !== v || this.started || this.frame.querySelector('.qt-err')) return;
      if (tries++ >= 1) return this.#needStart();
      if (this.startAt && !this.yt?.getVideoLoadedFraction?.()) { this.startAt = 0; this.yt?.loadVideoById?.({ videoId: v.id, startSeconds: 0 }); } else this.yt?.playVideo?.();      // retomar do meio não respondeu: começa do início
      this.watchT = setTimeout(look, 4500);
    };
    this.watchT = setTimeout(look, 4500);
  }
  #error(code) {
    const text = { 100: 'Este vídeo foi removido ou é privado.', 101: 'O dono deste vídeo não permite assistir fora do YouTube.', 150: 'O dono deste vídeo não permite assistir fora do YouTube.', 153: 'O YouTube não recebeu o endereço desta página. Abra o site por https://.' }[code] || (typeof code === 'string' ? code : 'O player do YouTube não conseguiu abrir este vídeo.');
    this.frame.querySelector('.qt-err')?.remove();
    this.frame.append(h('div', { class: 'qt-err' }, text, this.sys.box.on ? null : h('a', { class: 'btn', href: `https://www.youtube.com/watch?v=${this.video?.id}`, target: '_blank', rel: 'noopener', text: 'Abrir no YouTube' })));
  }

  toggle() {
    if (!this.yt?.playVideo || !this.video) return;
    this.asked = true;                             // diferencia esta pausa do toque que destrava o som
    // O botão responde na hora; o estado real chega do YouTube logo depois.
    const on = !this.playing; this.playing = on; this.#paintPlay(); if (on) this.#endOff();
    on ? this.yt.playVideo() : this.yt.pauseVideo();
  }
  /** Enquanto o trecho novo carrega, o YouTube ainda informa o tempo antigo: vale o destino. */
  #seeking(now) { const hold = this.seekHold || 0; return this.seekTo != null && (now < hold || (now < hold + 9000 && this.yt?.getPlayerState?.() === 3 /* carregando */)); }
  #skip(s) {
    if (!this.yt?.getCurrentTime || !this.video) return;
    // Toques seguidos somam: parte do destino anterior, não do tempo que o player ainda mostra.
    const now = performance.now(), more = now - (this.skipT || 0) < 900 && Math.sign(s) === Math.sign(this.skipSum || 0), from = this.#seeking(now) ? this.seekTo : this.yt.getCurrentTime(), end = this.yt.getDuration?.() || Infinity;
    this.seekTo = clamp(from + s, 0, Math.max(0, end - 1)); this.yt.seekTo(this.seekTo, true); this.seek.set(this.seekTo); this.tNow.textContent = fmtTime(this.seekTo); this.seekHold = now + 1100;
    this.skipT = now; this.skipSum = more ? this.skipSum + s : s; this.flash.className = 'qt-flash'; this.flash.innerHTML = `<i>${icon(s < 0 ? 'back10' : 'fwd10')}<b>${s < 0 ? '−' : '+'}${Math.abs(this.skipSum)} s</b></i>`; void this.flash.offsetWidth; this.flash.classList.add(s < 0 ? 'left' : 'right');
  }
  #like() {
    const v = this.video, on = this.favs.some(f => f.id === v.id);
    this.favs = on ? this.favs.filter(f => f.id !== v.id) : [v, ...this.favs]; store.set('qt.favs', this.favs); this.#paintLike(); if (!on) { this.#pop(this.likeBtn); this.#blink('heartOn'); this.flash.classList.add('love'); }
  }
  #paintLike() {
    const on = this.favs.some(f => f.id === this.video?.id), q = this.queue.some(x => x.id === this.video?.id), put = (b, ic, text, on) => { b.innerHTML = icon(ic) + `<span>${text}</span>`; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); };
    put(this.likeBtn, on ? 'heartOn' : 'heart', on ? 'Salvo' : 'Salvar', on); put(this.lineBtn, q ? 'check' : 'queue', q ? 'Na fila' : 'Ver de novo depois', q);
  }
  #toggleSub() {
    const { chId, ch } = this.video, on = this.subs.some(s => s.id === chId);
    this.subs = on ? this.subs.filter(s => s.id !== chId) : [{ id: chId, name: ch }, ...this.subs]; store.set('qt.subs', this.subs); this.#paintSub(); this.#pop(this.follow);
  }
  #paintSub() { const on = this.subs.some(s => s.id === this.video?.chId); this.follow.textContent = on ? 'Seguindo' : 'Seguir'; this.follow.classList.toggle('on', !on); }

  /* ---- a seguir, descrição e comentários ---- */
  #fillRight() { this.list.replaceChildren(this.queueBox = h('div', { class: 'qt-queue' })); this.list.scrollTop = 0; this.right = null; this.#paintQueue(); this.#moreRight(); }
  async #moreRight() {
    if (this.rightBusy || !this.video) return; const v = this.video, spin = h('div', { class: 'spinner' }); this.rightBusy = true;
    try {
      if (!this.right) {
        // Mesma categoria pelo ranking (1 unidade, ou 0 se já está em cache). Nunca usa search.
        const online = this.api.key && !this.demo, f = online ? this.feed('p:' + (v.cat || '')) : this.#local(DEMO); this.right = { feed: f, seen: new Set([v.id]) };
        this.#rows(f.shown);
        if (!f.shown.length) { this.list.append(spin); await f.more().catch(() => {}); if (this.video === v) this.#rows(f.shown); }
        if (this.video === v && this.right.seen.size < 8) this.#rows([...Feed.cached().flatMap(c => c.items), ...this.history, ...this.favs].slice(0, 30));
      } else if (!this.right.feed.done) { this.list.append(spin); const more = await this.right.feed.more(); if (this.video === v) this.#rows(more); }
    } catch (e) { if (this.video === v && !this.list.querySelector('.qt-row')) this.list.append(h('div', { class: 'empty', text: e.message })); }
    finally { spin.remove(); this.rightBusy = false; if (this.video && this.video !== v && !this.list.querySelector('.qt-row')) this.#moreRight(); }
  }
  #fillLeft() {
    const v = this.video; if (!v) return; this.talk.scrollTop = 0; if (this.leftMode === 'com') { this.talk.replaceChildren(); this.comments = null; this.#moreTalk(); return; }
    const online = this.api.key && !this.demo, draw = a => { this.nums.textContent = [a.likes != null ? `${fmtCount(a.likes)} curtidas` : null, a.talk != null ? `${fmtCount(a.talk)} comentários` : null].filter(Boolean).join(' • '); this.words.textContent = a.text || 'Este vídeo não tem descrição.'; };
    this.talk.replaceChildren(this.about); this.nums.textContent = ''; this.words.textContent = online ? 'Carregando…' : 'A descrição e os comentários aparecem quando você conecta a sua chave, na engrenagem da lista.';
    if (online) this.api.about(v.id).then(a => this.video === v && draw(a), () => { if (this.video === v) this.words.textContent = 'A descrição não abriu agora.'; });
  }
  async #moreTalk() {
    if (this.talkBusy || !this.video) return; const v = this.video, here = () => this.video === v && this.leftMode === 'com', L = this.talk, spin = h('div', { class: 'spinner' });
    if (!this.api.key || this.demo) { L.replaceChildren(h('div', { class: 'empty' }, h('b', { text: 'Comentários precisam da chave' }), 'Conecte a sua chave na engrenagem da lista.')); return; }
    const c = this.comments ??= (this.commentCache ??= new Map()).get(v.id) || { items: [], next: undefined };
    const draw = items => L.append(...items.map(i => h('div', { class: 'qt-com' }, h('img', { class: 'qt-ava', src: i.img, alt: '', decoding: 'async', referrerpolicy: 'no-referrer' }), h('b', { text: `${i.who} • ${ago(i.at)}` }), h('span', { text: i.text }), h('small', { text: i.likes ? `${fmtCount(i.likes)} curtidas` : '' }))));
    if (!L.children.length && c.items.length) return draw(c.items); if (c.next === null) return; this.talkBusy = true; L.append(spin);
    try {
      const r = await this.api.comments(v.id, c.next); if (!here()) return; c.items.push(...r.items); c.next = r.next; this.commentCache.set(v.id, c); draw(r.items);
      if (!c.items.length) L.append(h('div', { class: 'empty', text: 'Ainda não há comentários.' }));
    } catch (e) { c.next = null; if (here() && !L.querySelector('.empty')) L.append(h('div', { class: 'empty', text: e.message })); }
    finally { spin.remove(); this.talkBusy = false; if (this.video && this.leftMode === 'com' && !L.children.length) this.#moreTalk(); }
  }
  #rows(items) {
    const seen = this.right?.seen; if (!seen) return;
    const fresh = items.filter(v => !seen.has(v.id) && seen.add(v.id));
    (this.related ??= []).push(...fresh);
    this.list.append(...fresh.map((v, i) => h('div', { class: 'qt-cell', style: { '--i': Math.min(i, 9) } }, this.#row(v, () => this.play(v)), this.#addBtn(v))));
  }
  #row(v, act) { return h('button', { class: 'qt-row', on: { click: act } }, this.#thumb(v), h('span', {}, h('b', { text: v.title }), h('small', { text: [v.ch, v.views != null ? fmtCount(v.views) + ' views' : null].filter(Boolean).join(' • ') }))); }

  /* ---- folhas de opções ---- */
  /** kind: 'place' | 'curve' | 'shape' | 'look' | 'sound' | 'tune' | 'quality' | 'speed' | 'env' | null. Chamar de novo com a mesma fecha. */
  panel(kind) {
    const same = this.panelKind === kind, old = this.panelEl; this.panelKind = null; this.panelEl = null;
    if (old && (!kind || same)) { old.classList.add('out'); setTimeout(() => old.remove(), 220); }
    const inner = { quality: 'Qualidade', speed: 'Velocidade', env: 'Ambiente' }[kind];
    for (const [b, k] of [[this.volBtn, 'sound'], [this.tuneBtn, 'tune'], [this.curveBtn, 'curve'], [this.modeBtn, 'place']]) b?.classList.toggle('on', !same && (k === kind || (k === 'place' && (kind === 'shape' || kind === 'look')) || (k === 'tune' && !!inner)));
    if (!kind || same || !this.video) return;
    this.panelKind = kind; const family = TABS.some(([k]) => k === kind);
    const head = h('div', { class: 'qt-pop-head' }, inner ? iconButton('back', 'Voltar aos ajustes', () => this.panel('tune')) : null, family ? segmented(TABS, kind, k => this.panel(k)) : h('h4', { text: inner || (kind === 'sound' ? 'Som' : 'Ajustes') }), iconButton('close', 'Fechar', () => this.panel(null)));
    this.panelEl = h('div', { class: 'qt-pop ' + kind + (old && !same ? ' swap' : ''), role: 'dialog', 'aria-label': 'Opções do vídeo' }, head, h('div', { class: 'qt-pop-body scroll' }, this.#body(kind)));
    old && !same ? old.replaceWith(this.panelEl) : this.playerEl.append(this.panelEl);
  }
  /** Cartões com desenho: um clique escolhe e mostra o resultado na hora. */
  #cards(list, cur, act, cls = '') {
    const el = h('div', { class: 'qt-cards ' + cls }, list.map(([v, name, drawing, note], i) => h('button', { class: 'qt-opt' + (v === cur ? ' on' : ''), style: { '--i': i }, html: drawing, on: { click: e => { for (const b of el.children) b.classList.toggle('on', b === e.currentTarget); act(v); } } }, h('b', { text: name }), note ? h('small', { text: note }) : null)));
    return el;
  }
  #body(kind) {
    const P = this.prefs, row = (t, el, note) => h('div', { class: 'qt-line' }, h('span', {}, h('b', { text: t }), note ? h('small', { text: note }) : null), el), save = () => this.savePrefs();
    if (kind === 'place') { const C = this.sys.cinema, cur = this.win.theater ? C.place : 'window'; return this.#cards(PLACES.map(p => [p.id, p.name, placeArt(p.id)]), cur, id => this.place(id), 'places'); }
    if (kind === 'curve') {
      const near = v => CURVES.reduce((a, c) => (Math.abs(c[0] - v) < Math.abs(a[0] - v) ? c : a))[0]; let cards;
      const fine = slider({ label: 'Curvatura', value: P.curve, onInput: v => { this.#curve(v); [...cards.children].forEach((b, i) => b.classList.toggle('on', CURVES[i][0] === near(v))); }, onChange: save });
      cards = this.#cards(CURVES.map(([v, n]) => [v, n, curveArt(v)]), near(P.curve), v => { fine.set(v); this.#curve(v); save(); });
      return [cards, h('div', { class: 'qt-fine' }, h('span', { text: 'Plana' }), fine.el, h('span', { text: 'Imersiva' }))];
    }
    if (kind === 'shape') return this.#cards(SHAPES.map(([v, n, note]) => [v, n, shapeArt(v), note]), P.shape, v => this.setShape(v));
    if (kind === 'look') return [this.#cards(LOOKS.map(([v, n]) => [v, n, `<img class="vm-art look-${v}" src="${pic(this.video.id, 'mqdefault')}" alt="">`]), P.look, v => { P.look = v; save(); this.#look(); }, 'looks'),
      row('Luz em volta', toggle(P.aura, 'Luz em volta', v => { P.aura = v; save(); this.#look(); }), 'A cor do vídeo brilha atrás da tela')];
    if (kind === 'sound') return [slider({ label: 'Volume', value: P.volume, onInput: v => this.#volume(v), onChange: save }).el, h('div', { class: 'opts' }, [[0, 'Mudo'], [.3, 'Baixo'], [.65, 'Médio'], [1, 'Alto']].map(([v, l]) => h('button', { class: 'pill' + (v === P.volume ? ' on' : ''), text: l, on: { click: () => { this.#volume(v); save(); this.panel(null); } } }))),
      IOS ? h('p', { text: 'No iPhone, o nível é o dos botões laterais. Aqui, zero silencia o vídeo.' }) : null];
    /** Lista de escolha: uma linha por opção, a atual com o sinal. */
    const pick = (list, cur, act) => h('div', { class: 'qt-pick' }, list.map(([v, l, note]) => h('button', { class: 'qt-set' + (v === cur ? ' on' : ''), html: icon('check'), 'aria-pressed': String(v === cur), on: { click: e => { for (const b of e.currentTarget.parentNode.children) b.classList.toggle('on', b === e.currentTarget); act(v); save(); } } }, h('b', { text: l }), note ? h('small', { text: note }) : null)));
    if (kind === 'speed') return pick([.5, .75, 1, 1.25, 1.5, 2].map(r => [r, r === 1 ? 'Normal' : r + 'x']), P.rate, r => { P.rate = r; this.yt?.setPlaybackRate?.(r); });
    if (kind === 'env') return pick(ENVS, P.env, v => { P.env = v; if (v === 'room' && this.sys.state.mode === 'vr' && !this.sys.box.on) this.sys.setMode('mr'); this.#dusk(); });
    if (kind === 'quality') return [this.qualityName = h('h5'), pick([['auto', 'Automática'], ['1080', '1080p'], ['720', '720p'], ['480', '480p'], ['360', '360p']], P.quality, q => { P.quality = q; this.#fit(); this.#paintQuality(); }), (this.#paintQuality(), h('p', { text: 'Quem decide a resolução final é o YouTube. Esta opção muda o tamanho do player, que é o que ele usa para decidir.' }))];
    // Ajustes: a lista do YouTube, com o valor atual à direita.
    const go = (ic, name, value, to) => h('button', { class: 'qt-set', html: icon(ic), on: { click: () => this.panel(to) } }, h('b', { text: name }), h('span', { text: value }), h('i', { html: icon('forward') })), sw = (ic, name, on, act) => h('div', { class: 'qt-set', html: icon(ic) }, h('b', { text: name }), toggle(on, name, v => { act(v); save(); })), of = (list, v) => list.find(x => x[0] === v)?.[1] || '';
    return h('div', { class: 'qt-menu' }, sw('cc', 'Legendas', P.cc, v => { P.cc = v; this.#captions(); }), go('gear', 'Qualidade', P.quality === 'auto' ? 'Automática' : P.quality + 'p', 'quality'), go('reload', 'Velocidade', P.rate === 1 ? 'Normal' : P.rate + 'x', 'speed'),
      sw('curve', 'Tela curva', P.curve > .02, v => { this.#curve(v ? P.bow || .5 : 0); }), go('eye', 'Ambiente', of(ENVS, P.env), 'env'), go('modes', 'Formato', of(SHAPES, P.shape), 'shape'), go('photo', 'Imagem', of(LOOKS, P.look), 'look'), go('cinema', 'Modos de tela', 'Cinema, mundos…', 'place'));
  }
  /** Legendas: o player as liga por este módulo. Sem faixa em português, pede a tradução. */
  #captions() {
    const p = this.yt, v = this.video; if (!p?.loadModule || !v) return; if (!this.prefs.cc) { try { p.unloadModule('captions'); } catch { /* já estava sem */ } return; }
    try { p.loadModule('captions'); } catch { return; } let tries = 0;
    const look = () => {
      if (this.video !== v || !this.prefs.cc) return; let list = []; try { list = p.getOption('captions', 'tracklist') || []; } catch { /* ainda carregando */ }
      if (!list.length) { if (++tries < 6) setTimeout(look, 900); else this.sys.hint('Este vídeo não tem legendas.', 2600); return; }
      const pt = list.find(t => /^pt/.test(t.languageCode)), t = pt || list[0]; try { p.setOption('captions', 'track', pt ? { languageCode: t.languageCode } : { languageCode: t.languageCode, translationLanguage: { languageCode: 'pt', languageName: 'Português' } }); } catch { /* fica a faixa padrão */ }
    }; setTimeout(look, 900);
  }
  /** Ambiente: um véu entre a sala e as janelas. Só com o Questub sozinho na frente. */
  #dusk() {
    const { sys, win } = this, E = this.prefs.env, alone = !!win && !win.minimized && !win.mini && !win.theater && !sys.state.game && !sys.wm.visible.some(w => w !== win && !w.mini), on = this.watching && this.started && this.playing;
    const a = !alone || E === 'room' ? 0 : E === 'light' ? .66 : E === 'dark' ? (on ? .9 : .76) : on ? .64 : 0; if (a === this.duskA && E === this.duskE) return; this.duskA = a; this.duskE = E;
    this.veil.classList.toggle('light', E === 'light'); this.veil.style.opacity = a;
  }
  /** Onde o vídeo aparece: janela, só o vídeo, miniatura ou uma das salas do cinema. */
  place(id) {
    const { sys, win } = this, C = sys.cinema; if (!win || !this.video) return;
    if (id === 'window' || id === 'clean' || id === 'mini') {
      if (win.theater) sys.setTheater(null); this.panel(null); if (id === 'mini') return this.mini(true);
      if (id === 'clean') { this.pokeT = performance.now() - IDLE_MS + 300; this.wantClean = performance.now() + 2500; } return;
    }
    const room = id === 'ceiling' ? 'here' : ROOMS.some(r => r.id === id) ? id : 'hall'; if (win.theater) C.setRoom(room); else { sys.set('cineHall', room); sys.setTheater(win); }
    if (id === 'ceiling') C.put('ceiling'); this.panel(null);
  }
  setCurve(v) { this.#curve(v); this.savePrefs(); }
  setShape(v) { this.prefs.shape = v; this.savePrefs(); this.playerEl.classList.add('easing'); this.#fit(); this.sys.cinema.fit(); setTimeout(() => { if (!this.idle) this.playerEl.classList.remove('easing'); }, 450); }
  #look() { const p = this.playerEl; for (const [v] of LOOKS) p.classList.toggle('look-' + v, v === this.prefs.look); this.win?.el.classList.toggle('aura', this.prefs.aura); }
  #volume(v) {
    this.prefs.volume = v; this.volBtn.firstChild.outerHTML = icon(v > 0 ? 'audio' : 'mute');
    if (!this.yt?.setVolume) return;
    if (v <= 0) this.yt.mute(); else { if (!this.needTap) this.yt.unMute(); this.yt.setVolume(v * 100); }
  }
  #paintQuality() {
    const real = { highres: '4K', hd2160: '4K', hd1440: '1440p', hd1080: '1080p', hd720: '720p', large: '480p', medium: '360p', small: '240p', tiny: '144p' }[this.yt?.getPlaybackQuality?.()];
    if (this.qualityName) this.qualityName.textContent = real ? `Qualidade, agora em ${real}` : 'Qualidade';
  }

  /** Ajusta o iframe à área livre. O tamanho interno segue a qualidade pedida; a escala o encaixa e, nos formatos, recorta as faixas. */
  #fit() {
    if (!this.win || !this.video) return;
    const W = this.area?.w || this.screen.clientWidth, H = this.area?.h || this.screen.clientHeight;      // a conta sai do destino, não do meio da animação
    if (!W || !H) return; this.fitAt = W + ' ' + H;
    const ar = this.ratio, w = Math.min(W, H * ar), hh = w / ar, tall = this.prefs.shape === 'auto' && this.#tall, own = tall ? 9 / 16 : 16 / 9;
    this.box = { w, h: hh }; this.frame.style.width = w + 'px'; this.frame.style.height = hh + 'px';
    const lines = { auto: 720, 1080: 1080, 720: 720, 480: 480, 360: 360 }[this.prefs.quality];
    const iw = tall ? lines : Math.round(lines * 16 / 9), ih = Math.round(iw / own), s = Math.max(w / iw, hh / ih), el = this.frame.querySelector('iframe');
    if (el) { el.style.width = iw + 'px'; el.style.height = ih + 'px'; el.style.transform = `translate(${((w - iw * s) / 2).toFixed(2)}px, ${((hh - ih * s) / 2).toFixed(2)}px) scale(${s})`; }
    this.#bendTo();
  }
  /** Contorno côncavo de uma tela curva vista de dentro, com um fio de luz na borda. */
  #bendTo() {
    const { w, h: hh } = this.box || {}; if (!w) return; const k = this.win.mini ? 0 : this.bend * .062 * hh, on = k > .5;
    this.frame.style.clipPath = on ? `path('${bent(w, hh, k)}')` : ''; this.playerEl.classList.toggle('bent', on);
    this.rim.innerHTML = on ? `<svg viewBox="0 0 ${w} ${hh}" preserveAspectRatio="none"><path d="M0 0Q${w / 2} ${2 * k} ${w} 0M0 ${hh}Q${w / 2} ${hh - 2 * k} ${w} ${hh}"/></svg>` : '';
  }
  #curve(v) { this.prefs.curve = v; if (v > .02) this.prefs.bow = v; this.win.el.style.setProperty('--curve', (v * 2).toFixed(3)); }

  #update(dt = .016) {
    const now = performance.now();
    if (now - (this.duskT || 0) > 250) { this.duskT = now; if (!this.area && this.video && this.screen.clientWidth && this.fitAt !== this.screen.clientWidth + ' ' + this.screen.clientHeight) this.#fit(); this.#dusk(); document.body.classList.toggle('qt-on', this.watching && !this.win.minimized && !this.win.mini && this.sys.handy); this.clock.textContent = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }); if (this.watching && !this.win.theater && !this.win.mini && !this.idle && this.crowd !== (!this.sys.view.portrait && this.sys.wm.visible.some(w => w !== this.win && !w.mini))) { this.#lay(); this.#fit(); } }
    if (!this.watching) {
      const H = this.hero; this.#peek(now);
      if (H && !this.win.minimized) { H.t += dt * 1000; if (H.el.querySelector('.qt-slide.hover')) H.t = Math.min(H.t, HERO_MS - 1500); if (H.t > HERO_MS && this.scroller.scrollTop < H.el.offsetHeight) this.#slide((H.at + 1) % H.slides.length); }
      if (!this.video) return;
    }
    this.#lean(dt);
    if (Math.abs(this.bend - this.prefs.curve) > .002) { const e = calm() ? 1 : 1 - Math.exp(-dt * 9); this.bend += (this.prefs.curve - this.bend) * e; if (Math.abs(this.bend - this.prefs.curve) < .003) this.bend = this.prefs.curve; this.#bendTo(); }
    if (!this.yt?.getCurrentTime) return;
    this.#watchIdle(now, dt); this.#mark();
    if (this.win.theater && this.spherical && now - (this.sphT || 0) > 45) {      // vídeo 360°: a cabeça gira a imagem e a tela acompanha
      this.sphT = now;
      const g = this.sys.gyro, deg = 180 / Math.PI;
      this.yt.setSphericalProperties({ yaw: ((g.yaw * deg) % 360 + 360) % 360, pitch: clamp(g.pitch * deg, -90, 90), roll: 0, fov: 85, enableOrientationSensor: false });
    }
    if (now - (this.pollT || 0) < 250) return;
    this.pollT = now;
    const t = this.yt.getCurrentTime() || 0, d = this.yt.getDuration() || 0;
    if (d && !this.video.live) { if (this.seek.max !== d) { this.seek.setMax(d); this.tEnd.textContent = fmtTime(d); } this.seek.setBuffer(this.yt.getVideoLoadedFraction?.() || 0); }
    if (!this.seek.dragging && !this.#seeking(now)) { this.seek.set(this.video.live ? this.seek.max : t); this.tNow.textContent = fmtTime(t); }
    if (this.win.mini || this.corner) this.miniLine.style.width = this.progress * 100 + '%';
    if (this.prefs.aura && !this.win.theater && !this.corner) {                       // a cor do vídeo brilha atrás da janela
      const [l, r] = this.light.at(.25, this.progress, this.playing), c = (v, a) => `rgba(${v.map(x => Math.round(clamp(x, 0, 255))).join()}, ${a})`;
      this.aura.style.background = `radial-gradient(closest-side, ${c(l, .42)}, ${c(l, .14)} 55%, transparent) 0 0 / 70% 100% no-repeat, radial-gradient(closest-side, ${c(r, .42)}, ${c(r, .14)} 55%, transparent) 100% 0 / 70% 100% no-repeat`;
    }
  }

  #stop() {
    this.#mark(true); this.#endOff(); if (this.win.theater) this.sys.setTheater(null);
    this.#setIdle(false); if (this.win.mini) this.mini(false); this.turn(null); const small = this.corner; this.corner = false; this.win.el.classList.remove('corner');
    this.panel(null); this.screen.querySelector('.qt-resume')?.remove();
    clearTimeout(this.watchT);
    this.yt?.stopVideo?.(); this.video = null; this.needTap = this.needStart = this.asked = false; this.soundTip.hidden = true; this.playing = false;
    this.win.el.classList.remove('playing'); this.#lay(); if (!calm() && !small) this.#enter();
  }
  #dispose() {
    this.#mark(true); this.#endOff(); this.sys.updaters.delete(this.tick); clearTimeout(this.watchT); clearTimeout(this.lockT); this.#setIdle(false); this.panel(null); this.turn(null); this.corner = false; this.win.el.classList.remove('corner', 'crowd', 'ctl', 'small'); this.veil.style.opacity = this.duskA = 0; document.body.classList.remove('qt-on');
    // Som liberado: o player fica guardado com a janela, e da próxima vez o vídeo já abre com som.
    if (this.soundOk === true && this.yt?.loadVideoById) { try { this.yt.stopVideo(); } catch { /* player ocupado */ } this.poster.classList.add('off'); this.win.el.classList.remove('playing'); }
    else { this.soundOk = undefined; try { this.yt?.destroy?.(); } catch { /* player já removido */ } this.yt = null; this.shell = null; }
    this.needTap = this.needStart = this.playing = this.started = false; this.video = null; this.win = null; this.current?.save(); this.current = null; this.hero = null; this.peeked = null; this.panelEl = null; this.panelKind = null; this.idle = false; clearTimeout(this.idleT);
  }

  /** Pausa pedida pelo sistema, enquanto o Jarvis fala ou escuta. Não é a pessoa, nem o iPhone segurando o som. */
  halt(on) { this.halted = on; on ? this.yt?.pauseVideo?.() : this.yt?.playVideo?.(); }
  /** Trilha do Jarvis: toca o clipe numa miniatura, fora do histórico. Devolve a janela, ou null se já houver um vídeo ou não houver internet. */
  soundtrack(v) {
    if (this.video || !navigator.onLine) return null; const fresh = !this.win; if (fresh) this.#window(); if (!this.win) return null;
    delete this.spots[v.id]; this.halted = false; this.tune = { fresh }; this.play(v, { quiet: true }); this.mini(true); return this.win;
  }
  endSoundtrack() {
    const T = this.tune; if (!T) return; this.halted = false; if (this.prefs.volume > 0) this.yt?.setVolume?.(this.prefs.volume * 100);
    if (this.win) T.fresh ? this.win.close() : this.#stop(); this.tune = null;
  }

  /** Pedido por voz: abre, pesquisa e, com play, já toca o primeiro resultado. */
  async ask(q, { play = false } = {}) {
    if (!this.win) this.open(); if (!this.win) return false;
    if (this.win.minimized || this.win.mini) this.sys.wm.open({ id: 'questub' });
    if (this.watching) this.back(); this.search.set(q); await this.#submit(q); if (!play || this.watching) return true;
    const feed = this.current; for (let i = 0; i < 40 && this.current === feed && !feed.shown.length; i++) await new Promise(r => setTimeout(r, 200));
    if (this.current === feed && feed.shown[0]) this.play(feed.shown[0]); return true;
  }
}
