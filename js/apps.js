/**
 * apps.js: os aplicativos principais do Orbiva.
 *   1 Utilidades · 2 YouTube (API, cota, cache) · 3 Questub · 4 Navegador
 *   5 Sandbox 3D · 6 Desenho Aéreo · 7 Widgets · 8 Configurações · 9 Arena · 10 Registro
 */
import { IOS as IS_IOS } from './device.js';
import * as THREE from 'three';
import { h, icon, iconButton, slider, toggle, segmented, makeDrag } from './window-manager.js';
import { art } from './app-icons.js';
import { textField, readClipboard } from './virtual-keyboard.js';
import { CATALOG, GROUPS, STARTERS } from './catalog.js';
import { RoomScan } from './scan.js';
import { WorldsApp } from './worlds-app.js';

const { clamp } = THREE.MathUtils;

/* ================================================================== 1. utilidades */

export const store = {
  get(k, fallback, area = localStorage) { try { const v = area.getItem(k); return v == null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(k, v, area = localStorage) { try { area.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  del(k, area = localStorage) { try { area.removeItem(k); } catch { /* sem armazenamento */ } },
};

function fmtTime(s) {
  s = Math.max(0, Math.floor(s || 0));
  const hh = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, ss = String(s % 60).padStart(2, '0');
  return hh ? `${hh}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
const fmtCount = n => new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
function ago(iso) {
  const s = (Date.now() - new Date(iso)) / 1000, rtf = new Intl.RelativeTimeFormat('pt-BR', { numeric: 'always' });
  for (const [u, n] of [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]]) if (s >= n) return rtf.format(-Math.floor(s / n), u);
  return 'agora';
}
const decode = html => new DOMParser().parseFromString(html || '', 'text/html').documentElement.textContent;

/** Folha 2D presa à tela (fora do 3D), usada quando o iPhone precisa de um toque real. */
export function openSheet(card) {
  const el = h('div', { class: 'sheet' }, card);
  document.getElementById('sheets').append(el);
  return { el, close: () => el.remove() };
}

/* ================================================================== 2. YouTube Data API */

const DAILY_QUOTA = 10000;
// Só os campos usados: a resposta completa traz descrições e etiquetas de cada vídeo, dezenas de vezes maior.
const VIDEO_FIELDS = 'nextPageToken,items(id,snippet(title,channelTitle,channelId,categoryId,publishedAt,liveBroadcastContent),contentDetails(duration,projection),statistics/viewCount)';
const SNAP = 'qt.snap:', SNAP_MS = 864e5;
const COST = { videos: 1, channels: 1, playlistItems: 1, commentThreads: 1, search: 100 };
const FEED_PREFIX = 'qt.feed:';

class ApiError extends Error {
  constructor(reason, status) {
    const site = location.origin;
    const text = {
      keyInvalid: 'Chave inválida. Confira se ela foi copiada inteira.',
      disabled: 'Ative a "YouTube Data API v3" no projeto dessa chave e tente de novo.',
      quota: 'A cota diária desta chave acabou. Ela volta à meia-noite do horário do Pacífico.',
      referrer: `Esta chave é restrita a outros sites. Libere ${site} nas restrições da chave.`,
      network: 'Sem conexão com o YouTube. Verifique a internet.',
      noChart: 'O YouTube não tem um ranking para esta categoria.',
      commentsOff: 'Os comentários deste vídeo estão desativados.',
    }[reason] || `O YouTube respondeu com erro ${status || ''}.`;
    super(text); this.reason = reason;
  }
  static async from(res) {
    let body = {}; try { body = await res.json(); } catch { /* resposta sem JSON */ }
    const raw = [body.error?.errors?.[0]?.reason, ...(body.error?.details || []).map(d => d.reason), body.error?.message].join(' ');
    const reason = /keyInvalid|API_KEY_INVALID|API key not valid/i.test(raw) ? 'keyInvalid'
      : /REFERRER|refererBlocked/i.test(raw) ? 'referrer'
      : /quotaExceeded|rateLimit|dailyLimit/i.test(raw) ? 'quota'
      : /accessNotConfigured|SERVICE_DISABLED|API_KEY_SERVICE_BLOCKED/i.test(raw) ? 'disabled'
      : /commentsDisabled/i.test(raw) ? 'commentsOff'
      : /videoChartNotFound|chart/i.test(raw) ? 'noChart' : 'other';
    return new ApiError(reason, res.status);
  }
}

/**
 * Economia de cota:
 *  - início e categorias: videos?chart=mostPopular (1 unidade por página de 20)
 *  - busca (100 unidades): só quando não há ranking; pede 50 itens de uma vez, pelo mesmo preço
 *  - toda página vai para o sessionStorage; chamadas iguais em andamento são compartilhadas
 */
class YouTubeAPI {
  constructor() {
    this.key = store.get('qt.key', '');
    this.pending = new Map();
    this.avatars = store.get('qt.avatars', {});
  }
  setKey(k) { this.key = k; k ? store.set('qt.key', k) : store.del('qt.key'); }

  // A cota do Google vira à meia-noite do Pacífico. Esta contagem é local, só deste navegador.
  #day() { return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }); }
  get used() { const q = store.get('qt.quota', {}); return q.day === this.#day() ? q.used : 0; }
  #spend(n) { store.set('qt.quota', { day: this.#day(), used: this.used + n }); this.onspend?.(); }

  call(endpoint, params) {
    const id = endpoint + JSON.stringify(params);
    if (this.pending.has(id)) return this.pending.get(id);
    const run = (async () => {
      if (this.used + COST[endpoint] > DAILY_QUOTA) throw new ApiError('quota');
      const url = new URL('https://www.googleapis.com/youtube/v3/' + endpoint);
      for (const [k, v] of Object.entries({ ...params, key: this.key })) if (v != null && v !== '') url.searchParams.set(k, v);
      let res;
      const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 15000);
      try { res = await fetch(url, { signal: stop.signal }); } catch { throw new ApiError('network'); } finally { clearTimeout(timer); }
      this.#spend(COST[endpoint]);
      if (!res.ok) throw await ApiError.from(res);
      return res.json();
    })().finally(() => this.pending.delete(id));
    this.pending.set(id, run);
    return run;
  }

  static video(it) {
    const s = it.snippet || {}, d = /P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(it.contentDetails?.duration || '') || [];
    const sec = (+d[1] || 0) * 86400 + (+d[2] || 0) * 3600 + (+d[3] || 0) * 60 + (+d[4] || 0);
    return {
      id: it.id, title: decode(s.title), ch: decode(s.channelTitle), chId: s.channelId, cat: s.categoryId, at: s.publishedAt, sec,
      views: it.statistics?.viewCount != null ? +it.statistics.viewCount : null,
      live: s.liveBroadcastContent === 'live' || undefined, vr: it.contentDetails?.projection === '360' || undefined,
    };
  }

  async popular(categoryId, pageToken) {
    const r = await this.call('videos', { part: 'snippet,contentDetails,statistics', chart: 'mostPopular', regionCode: 'BR', hl: 'pt_BR', maxResults: 20, videoCategoryId: categoryId, pageToken, fields: VIDEO_FIELDS });
    return { items: r.items.map(YouTubeAPI.video), next: r.nextPageToken || null };
  }
  async search(params, pageToken) {
    const r = await this.call('search', { part: 'snippet', type: 'video', videoEmbeddable: 'true', safeSearch: 'moderate', regionCode: 'BR', relevanceLanguage: 'pt', maxResults: 50, fields: 'nextPageToken,items/id/videoId', ...params, pageToken });
    return { items: await this.byIds(r.items.map(i => i.id.videoId).filter(Boolean)), next: r.nextPageToken || null };
  }
  async byIds(ids) {
    if (!ids.length) return [];
    const r = await this.call('videos', { part: 'snippet,contentDetails,statistics', id: ids.slice(0, 50).join(','), hl: 'pt_BR', maxResults: 50, fields: VIDEO_FIELDS });
    return r.items.map(YouTubeAPI.video);
  }
  async uploads(channelIds) {
    const lists = await Promise.allSettled(channelIds.slice(0, 12).map(id => this.call('playlistItems', { part: 'contentDetails', playlistId: 'UU' + id.slice(2), maxResults: 6 })));
    const ids = lists.flatMap(l => l.value?.items.map(i => i.contentDetails.videoId) || []);
    const out = [];
    for (let i = 0; i < ids.length; i += 50) out.push(...await this.byIds(ids.slice(i, i + 50)));
    return out.sort((a, b) => b.at.localeCompare(a.at));
  }
  async comments(videoId, pageToken) {
    const r = await this.call('commentThreads', { part: 'snippet', videoId, order: 'relevance', textFormat: 'plainText', maxResults: 50, pageToken });
    return {
      next: r.nextPageToken || null,
      items: r.items.map(i => { const c = i.snippet.topLevelComment.snippet; return { who: c.authorDisplayName, img: c.authorProfileImageUrl, text: c.textDisplay, likes: c.likeCount, at: c.publishedAt }; }),
    };
  }
  /** Avatares ficam guardados entre sessões: cada canal é consultado uma única vez (1 unidade por até 50). */
  async loadAvatars(videos) {
    const need = [...new Set(videos.map(v => v.chId))].filter(id => id && !this.avatars[id]).slice(0, 50);
    if (!need.length) return false;
    const r = await this.call('channels', { part: 'snippet', id: need.join(','), maxResults: 50, fields: 'items(id,snippet/thumbnails/default/url)' });
    for (const c of r.items || []) this.avatars[c.id] = c.snippet.thumbnails?.default?.url;
    const keys = Object.keys(this.avatars);
    for (const k of keys.slice(0, Math.max(0, keys.length - 800))) delete this.avatars[k];
    store.set('qt.avatars', this.avatars);
    return true;
  }
}

/** Uma lista paginada com trava de carregamento e cache de sessão. */
class Feed {
  constructor(id, loader, { page = 20 } = {}) {
    Object.assign(this, { id, loader, page });
    const c = store.get(FEED_PREFIX + id, null, sessionStorage);
    this.items = c?.items || []; this.next = c?.next; this.started = !!c; this.scroll = c?.scroll || 0;
    this.visible = Math.max(page, c?.visible || 0);
    this.loading = null; this.retryAt = 0;
    // Rankings da última visita aparecem na hora; a lista nova chega por trás e substitui.
    const old = !c && id.startsWith('p:') && store.get(SNAP + id);
    if (old && Date.now() - old.t < SNAP_MS) { this.items = old.items; this.visible = page; this.stale = true; }
  }
  /** Troca a lista guardada pela atual. Resolve com a primeira página. */
  refresh() {
    return this.loading ||= (async () => {
      try {
        const r = await this.loader(undefined);
        this.items = r.items; this.next = r.next; this.started = true; this.stale = false; this.visible = Math.min(r.items.length, this.page);
        this.save(); return this.shown;
      } catch (e) { this.retryAt = Date.now() + 4000; throw e; }
      finally { this.loading = null; }
    })();
  }
  get done() { return this.started && !this.next && this.visible >= this.items.length; }
  get shown() { return this.items.slice(0, this.visible); }

  /** Avança uma página. Chamadas repetidas durante o carregamento devolvem a mesma promessa. */
  more() {
    if (this.loading) return this.loading;
    if (this.done || Date.now() < this.retryAt) return Promise.resolve([]);
    if (this.stale) { const had = new Set(this.items.map(v => v.id)); return this.refresh().then(l => l.filter(v => !had.has(v.id))); }
    if (this.started && this.visible < this.items.length) {          // já baixado: só revela, sem gastar cota
      const from = this.visible; this.visible += this.page; this.save();
      return Promise.resolve(this.items.slice(from, this.visible));
    }
    this.loading = (async () => {
      try {
        const from = this.started ? this.visible : 0;
        const r = await this.loader(this.started ? this.next : undefined);
        const have = new Set(this.items.map(v => v.id));
        this.items.push(...r.items.filter(v => !have.has(v.id)));
        this.next = r.next; this.started = true;
        this.visible = Math.min(this.items.length, from + this.page);
        this.save();
        return this.items.slice(from, this.visible);
      } catch (e) { this.retryAt = Date.now() + 4000; throw e; }
      finally { this.loading = null; }
    })();
    return this.loading;
  }
  save() {
    if (this.id.startsWith('p:') && this.started && this.items.length) store.set(SNAP + this.id, { t: Date.now(), items: this.items.slice(0, this.page) });
    const data = { items: this.items, next: this.next, visible: this.visible, scroll: this.scroll, t: Date.now() };
    while (!store.set(FEED_PREFIX + this.id, data, sessionStorage)) {   // cheio: descarta a lista mais antiga
      const old = Feed.cached().filter(f => f.key !== FEED_PREFIX + this.id).sort((a, b) => a.t - b.t)[0];
      if (!old) return;
      store.del(old.key, sessionStorage);
    }
  }
  static cached() {
    const out = [];
    try { for (let i = 0; i < sessionStorage.length; i++) { const key = sessionStorage.key(i); if (key.startsWith(FEED_PREFIX)) { const f = store.get(key, null, sessionStorage); if (f) out.push({ key, ...f }); } } } catch { /* bloqueado */ }
    return out;
  }
  static clear() { for (const f of Feed.cached()) store.del(f.key, sessionStorage); }
}

// Modo demo: vídeos públicos que permitem incorporação, com duração e data conferidas.
const DEMO = [
  ['aqz-KE-bpKQ', 'Big Buck Bunny 60fps 4K', 'Blender', 'UCSMOQeBJ2RAnuFungnQOxLg', 635, '2014-11-10', '1'],
  ['LXb3EKWsInQ', 'Costa Rica in 4K 60fps HDR (Ultra HD)', 'Jacob + Katie Schwarz', 'UCYq-iAOSZBvoUxvfzwKIZWA', 314, '2018-06-12', '19'],
  ['fn3KWM1kuAw', 'Do You Love Me?', 'Boston Dynamics', 'UC7vVhkEfw4nOGp8TyDk7RcQ', 175, '2020-12-29', '28'],
  ['_cMxraX_5RE', 'Sprite Fright', 'Blender Studio', 'UCz75RVbH8q2jdBJ4SnwuZZQ', 630, '2021-10-29', '1'],
  ['hEdzv7D4CbQ', '360° VR Spacewalk Experience', 'Vicinity360', 'UCqOVnEltnqEein52CE9Zv3g', 383, '2020-11-09', '28', 'vr'],
  ['QdBZY2fkU-0', 'Grand Theft Auto VI Trailer 1', 'Rockstar Games', 'UC6VcWc1rAoWdBCM0JxrRQ3A', 90, '2023-12-04', '20'],
  ['WhWc3b3KhnY', 'Spring', 'Blender Studio', 'UCz75RVbH8q2jdBJ4SnwuZZQ', 464, '2019-04-04', '1'],
  ['-7rurBIgjgw', 'Live Video from the International Space Station', 'NASA', 'UCLA_DiR1FfKNvjuUpBHmylQ', 0, '2026-12-16', '28', 'live'],
  ['UXqq0ZvbOnk', 'CHARGE', 'Blender Studio', 'UCz75RVbH8q2jdBJ4SnwuZZQ', 263, '2022-12-15', '20'],
  ['sPyAQQklc1s', 'Lions 360°', 'National Geographic', 'UCpVm7bg6pXKo1Pr6k5kxG9A', 271, '2017-06-19', '15', 'vr'],
  ['MmB9b5njVbA', 'Official Minecraft Trailer', 'Minecraft', 'UC1sELGmy5jp5fQUugmuYlXQ', 60, '2011-12-06', '20'],
  ['mN0zPOpADL4', 'Agent 327: Operation Barbershop', 'Blender Studio', 'UCz75RVbH8q2jdBJ4SnwuZZQ', 232, '2017-05-15', '1'],
  ['G-XZhKqQAHU', '360 Google Spotlight Stories: HELP', 'Google Spotlight Stories', 'UCJadKNYMahhqtdAhDZSy4cg', 293, '2016-04-18', '1', 'vr'],
  ['PVGeM40dABA', 'Coffee Run', 'Blender Studio', 'UCz75RVbH8q2jdBJ4SnwuZZQ', 185, '2020-05-29', '10'],
  ['eRsGyueVLvQ', 'Sintel', 'Blender', 'UCSMOQeBJ2RAnuFungnQOxLg', 888, '2010-09-30', '1'],
  ['R6MlUcmOul8', 'Tears of Steel', 'Blender', 'UCSMOQeBJ2RAnuFungnQOxLg', 734, '2012-09-26', '28'],
  ['SkVqJ1SGeL0', 'Caminandes 3: Llamigos', 'Blender', 'UCSMOQeBJ2RAnuFungnQOxLg', 150, '2016-01-29', '1'],
  ['u9lj-c29dxI', 'WING IT!', 'Blender Studio', 'UCz75RVbH8q2jdBJ4SnwuZZQ', 238, '2023-09-12', '1'],
  ['Y-rmzh0PI3c', 'Cosmos Laundromat: First Cycle', 'Blender', 'UCSMOQeBJ2RAnuFungnQOxLg', 731, '2015-08-10', '1'],
  ['lqiN98z6Dak', 'Glass Half', 'Blender', 'UCSMOQeBJ2RAnuFungnQOxLg', 193, '2015-10-30', '1'],
].map(([id, title, ch, chId, sec, at, cat, tag]) => ({ id, title, ch, chId, sec, at, cat, views: null, live: tag === 'live' || undefined, vr: tag === 'vr' || undefined }));

const CATEGORIES = [
  { id: 'all', label: 'Todos', popular: '' },
  { id: 'games', label: 'Jogos', popular: '20', q: 'jogos gameplay' },
  { id: 'music', label: 'Música', popular: '10', q: 'música' },
  { id: 'tech', label: 'Tecnologia', popular: '28', q: 'tecnologia' },
  { id: 'live', label: 'Ao Vivo', search: { q: 'ao vivo', eventType: 'live', order: 'viewCount' }, demo: v => v.live },
  { id: 'vr', label: 'VR 360°', search: { q: 'vr 360 video', order: 'relevance' }, demo: v => v.vr },
];

function parseVideoId(s) {
  s = s.trim();
  if (/^[\w-]{11}$/.test(s) && /[\d_A-Z-]/.test(s)) return s;
  const m = /(?:youtu\.be\/|[?&]v=|\/(?:embed|shorts|live|v)\/)([\w-]{11})/.exec(s);
  return m ? m[1] : null;
}

/* ================================================================== 3. Questub */

/** Tempo sem a mão na janela até os botões do vídeo sumirem. */
const IDLE_MS = 6000;

let ytReady;
const loadYT = () => ytReady ??= new Promise((ok, fail) => {
  if (window.YT?.Player) return ok(window.YT);
  window.onYouTubeIframeAPIReady = () => ok(window.YT);
  const s = h('script', { src: 'https://www.youtube.com/iframe_api' });
  s.onerror = () => { ytReady = null; fail(new Error('Sem acesso ao player do YouTube.')); };
  document.head.append(s);
});

/**
 * O vídeo no olho direito (VR Box): um segundo player, sempre mudo, que persegue o primeiro.
 * Atraso de até 3 s se corrige mudando a velocidade; maior, pulando para o ponto certo.
 */
class SecondPlayer {
  constructor(q) { this.q = q; this.slot = h('div'); this.el = h('div', { class: 'qt-two' }, this.slot); this.t = this.hold = 0; this.lead = .25; }
  sync(now) {
    const { q } = this, v = q.video, main = q.yt; if (now - this.t < 250 || !v || !q.started || !main?.getCurrentTime || !this.el.isConnected) return; this.t = now;
    const { PLAYING, PAUSED, BUFFERING } = window.YT.PlayerState;
    if (!this.yt) {
      this.id = v.id;
      this.yt = new window.YT.Player(this.slot, { width: '100%', height: '100%', videoId: v.id, playerVars: { autoplay: 1, mute: 1, controls: 0, playsinline: 1, rel: 0, fs: 0, iv_load_policy: 3, disablekb: 1, start: Math.floor(main.getCurrentTime()), origin: location.origin }, events: { onReady: () => { this.ok = true; this.yt.mute(); this.yt.playVideo(); } } });
      const f = this.yt.getIframe?.(); if (f) { f.allow = 'autoplay; encrypted-media'; f.referrerPolicy = 'strict-origin-when-cross-origin'; f.tabIndex = -1; } return;
    }
    if (!this.ok) return; const yt = this.yt; if (this.id !== v.id) { this.id = v.id; this.#show(false); yt.mute(); yt.loadVideoById(v.id); this.hold = now + 1500; this.stuck = 0; return; }
    const a = main.getPlayerState(), b = yt.getPlayerState(), at = main.getCurrentTime(), late = at - yt.getCurrentTime(), far = Math.abs(late); this.late = late;
    if (a === PAUSED) { this.stuck = 0; if (b === PLAYING || b === BUFFERING) yt.pauseVideo(); else if (far > .05 && now > this.hold) { yt.seekTo(at, true); this.hold = now + 900; } this.#show(far < .5); return; }
    if (a !== PLAYING) { if (a === BUFFERING && b === PLAYING && late < -.15) yt.pauseVideo(); return; }      // o principal parou para carregar: este espera
    this.#show(b === PLAYING && far < 1);
    if (b !== PLAYING) {
      // Às vezes ele para em "carregando" já com o trecho baixado: pedir para tocar de novo solta. Se não soltar, recomeça do ponto certo.
      this.stuck ||= now; if (now - this.stuck > 11000) { this.stuck = now; yt.loadVideoById({ videoId: v.id, startSeconds: at + 1.5 }); this.hold = now + 3000; }
      else if (now > this.hold) { yt.playVideo(); this.hold = now + (b === BUFFERING ? 2200 : 900); } return;
    }
    this.stuck = 0; if (this.jumped) { this.lead = clamp(this.lead + late, 0, 2.5); this.jumped = false; }
    if (far > 3.5) { if (now > this.hold) { yt.seekTo(at + this.lead, true); this.hold = now + 2500; this.jumped = true; } return; }
    const base = q.prefs.rate || 1, want = far < .04 ? base : late > .7 ? 2 : late < -.7 ? Math.max(.25, base - .5) : base + (late > 0 ? .25 : -.25); if (want !== this.rate) { this.rate = want; yt.setPlaybackRate(want); }
  }
  /** Um olho escuro incomoda menos do que cada olho ver um quadro diferente. */
  #show(on) { if (on !== this.shown) { this.shown = on; this.el.classList.toggle('out', !on); } }
  close() { try { this.yt?.destroy?.(); } catch { /* já saiu da página */ } this.yt = null; this.ok = false; }
}

class Questub {
  constructor(sys) {
    this.sys = sys;
    this.api = new YouTubeAPI();
    this.demo = false;
    this.favs = store.get('qt.favs', []); this.history = store.get('qt.history', []); this.subs = store.get('qt.subs', []);
    this.queue = store.get('qt.queue', []);                            // próximos vídeos, na ordem
    this.prefs = { curve: .5, quality: 'auto', volume: 1, rate: 1, auto: false, ...store.get('qt.prefs', {}) };
    this.feeds = new Map();
    this.noChart = new Set(store.get('qt.noChart', [], sessionStorage));   // categorias sem ranking no Brasil
  }
  savePrefs() { store.set('qt.prefs', this.prefs); }
  second() { return new SecondPlayer(this); }

  /* ---- som liberado antes do óculos ---- */
  /**
   * O iPhone só deixa um player ter som se ele for ligado dentro de um toque, e guarda essa licença enquanto o player existir.
   * No VR Box não há toque. Então a janela é montada antes, escondida, com um vídeo mudo tocando; o botão Começar liga o som
   * dela por um instante (unlock), e lá dentro o Questub usa sempre esse mesmo player.
   */
  prepare() {
    if (this.yt || this.win) return; loadYT().then(YT => { if (this.yt || this.win) return; this.shell ??= this.#shell(); requestAnimationFrame(() => requestAnimationFrame(() => { if (!this.yt && this.shell) this.#engine(YT, (this.history[0] || DEMO[0]).id); })); }, () => {});
  }
  /** Precisa rodar dentro de um toque: o pedido chega ao player ainda valendo como toque. */
  unlock() {
    const p = this.yt; if (!p?.unMute || this.soundOk) return; const idle = !this.video, PAUSED = 2; p.unMute(); p.setVolume(this.prefs.volume * 100); if (idle || this.playing || this.needStart) p.playVideo();
    this.needTap = this.asked = false; this.soundTip.hidden = true; clearTimeout(this.lockT);
    this.lockT = setTimeout(() => {
      if (this.yt !== p) return; this.soundOk = !p.isMuted?.() && (idle || p.getPlayerState() !== PAUSED) ? true : undefined;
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
    for (const v of list.slice(0, 12)) new Image().src = `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`;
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
    const input = h('input', { type: 'text', id: 'qt-key', placeholder: 'AIza…', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'go', data: { touchOnly: '' } });
    input.value = this.api.key;
    const msg = h('p', { class: 'sheet-msg', role: 'status' });
    const say = (t, cls = '') => { msg.textContent = t; msg.className = 'sheet-msg ' + cls; };
    const close = () => { this.sheet?.close(); this.sheet = null; scrollTo(0, 0); };

    const paste = async e => {
      if (!(e.isTrusted || e.fromTouch)) return say('O navegador só libera a área de transferência com um toque do dedo.', 'err');
      try { const t = await readClipboard(); if (!t) return say('A área de transferência está vazia.', 'err'); input.value = t; say('Chave colada. Toque em Salvar e Entrar.', 'ok'); }
      catch { say('O navegador bloqueou a colagem. Segure o dedo no campo e escolha Colar.', 'err'); input.focus(); }
    };
    const save = async () => {
      const key = input.value.trim().replace(/\s+/g, '');
      if (!key) { say('Cole a chave antes de continuar.', 'err'); return; }
      saveBtn.disabled = true; say('Verificando a chave…');
      const before = this.api.key;
      this.api.setKey(key); this.#resetFeeds();
      try {
        await this.feed('p:').more();                     // a verificação já é a primeira página do início
        this.demo = false; input.blur(); close();
        this.sys.wm.get('questub')?.close(); this.#window();
      } catch (e) {
        if (e.reason === 'quota') { this.demo = false; close(); this.sys.toast('Cota do dia esgotada', 'A chave foi salva. Os vídeos salvos e links continuam abrindo.', 'warn'); this.#window(); return; }
        this.api.setKey(before); say(e.message, 'err');
      } finally { saveBtn.disabled = false; }
    };
    const saveBtn = h('button', { class: 'btn primary', text: 'Salvar e Entrar', on: { click: save } });
    // Dentro do óculos, o campo é o do sistema: abre o teclado que flutua.
    const typed = box ? textField(this.sys, { placeholder: 'AIza…', value: input.value, iconName: null, label: 'Chave da API', onInput: v => { input.value = v; }, onSubmit: save }) : null;
    const card = h('div', { class: 'sheet-card', role: 'dialog', 'aria-labelledby': 'qt-setup-t' },
      h('header', {}, h('span', { class: 'app-ic g-red', html: art('questub') }), h('h2', { id: 'qt-setup-t', text: 'Conectar o Questub ao YouTube' }), iconButton('close', 'Fechar', close)),
      h('p', { text: box ? 'Digite a chave da YouTube Data API v3, ou entre sem chave. Colar só funciona fora do óculos.' : 'Cole sua chave da YouTube Data API v3. Ela fica salva só neste navegador e é enviada apenas ao Google.' }),
      h('label', { for: 'qt-key', text: 'Chave da API' }), typed?.el || input,
      h('div', { class: 'sheet-row qt-key-row' }, box ? null : h('button', { class: 'btn', html: icon('clipboard'), on: { click: paste } }, 'Colar da Área de Transferência'), saveBtn),
      msg,
      h('button', { class: 'link', text: 'Entrar sem chave (Modo Demo/Link Direto)', on: { click: () => { this.demo = true; close(); this.sys.wm.get('questub')?.close(); this.#window(); } } }),
      this.api.key ? h('button', { class: 'link', text: 'Remover a chave salva', on: { click: () => { this.api.setKey(''); this.#resetFeeds(); input.value = ''; say('Chave removida deste navegador.', 'ok'); } } }) : null);
    input.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') save(); });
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
    sys.wm.open({ id: 'questub', reuse: win }); this.#curve(this.prefs.curve);
    this.tick = dt => this.#update(dt); sys.updaters.add(this.tick);
    this.cat = 'all'; this.tab = 'favs';
    this.go('home');
  }
  /** Monta a janela, sem mostrar. */
  #shell() {
    const sys = this.sys;
    this.nav = {};
    const side = h('div', { class: 'panel left qt-side' }, [['home', 'home', 'Início'], ['trending', 'flame', 'Em Alta'], ['shorts', 'shorts', 'Shorts'], ['subs', 'star', 'Salvos'], ['history', 'history', 'Histórico']].map(([id, ic, label]) =>
      this.nav[id] = h('button', { class: 'qt-nav', html: icon(ic), on: { click: () => this.go(id) } }, h('span', { text: label }))));
    this.search = textField(sys, {
      placeholder: this.demo ? 'Cole um link do YouTube' : 'Pesquisar ou colar um link', label: 'Pesquisar no Questub',
      onSubmit: q => this.#submit(q),
    });
    this.pills = h('div', { class: 'qt-cats scroll-x' });
    this.grid = h('div', { class: 'qt-grid' }); this.tail = h('div');
    this.scroller = h('div', { class: 'qt-feed scroll' }, this.grid, this.tail);
    this.browse = h('div', { class: 'qt-browse' },
      h('div', { class: 'qt-top' }, h('div', { class: 'qt-brand', html: `<i>${icon('play')}</i><span>Questub</span>` }), this.search.el, iconButton('gear', 'Chave e cota do YouTube', () => this.setup())),
      this.pills, this.scroller);
    const main = h('div', { class: 'panel grow qt-main' }, this.browse, this.#player());
    this.sidebar = this.#right();

    // Rolagem infinita: vale para dedo, roda do mouse e pinça, porque todos disparam "scroll".
    let ticking = false;
    this.scroller.addEventListener('scroll', () => {
      if (ticking) return; ticking = true;
      requestAnimationFrame(() => { ticking = false; if (this.current && !this.video && this.scroller.clientHeight) this.current.scroll = this.scroller.scrollTop; this.#nearEnd(); this.#sharpen(); });
    }, { passive: true });

    const win = sys.wm.make({
      id: 'questub', title: 'Questub', content: [side, main, this.sidebar], keep: () => this.soundOk === true && !!this.yt?.loadVideoById,
      size: p => (p ? { w: 580, h: 820 } : { w: 1000, h: 560 }), minW: 520, minH: 420,
      onResize: () => requestAnimationFrame(() => this.#fit()),
      onMinimize: () => this.yt?.pauseVideo?.(),
      onExpand: () => this.mini(false),
      onClose: () => this.#dispose(),
    });
    this.wakeOn ??= (addEventListener('pointerdown', () => { this.pokeT = performance.now(); }, true), true);          // um toque em qualquer lugar da tela traz os botões de volta
    win.panel.object.live = true; return win;
  }

  go(view, { cat = this.cat } = {}) {
    if (this.video) this.#stop();
    if (view !== this.view || view === 'home') this.cat = view === 'home' ? cat : 'all';
    this.view = view;
    for (const [id, b] of Object.entries(this.nav)) { b.classList.toggle('on', id === view); b.setAttribute('aria-current', id === view ? 'page' : 'false'); }
    const pill = (label, on, act) => h('button', { class: 'pill' + (on ? ' on' : ''), text: label, on: { click: act } });
    this.pills.replaceChildren(...(view === 'home' ? CATEGORIES.map(c => pill(c.label, c.id === this.cat, () => this.go('home', { cat: c.id })))
      : view === 'subs' ? [pill('Favoritos', this.tab === 'favs', () => { this.tab = 'favs'; this.go('subs'); }), pill('Inscrições', this.tab === 'subs', () => { this.tab = 'subs'; this.go('subs'); })]
      : view === 'history' && this.history.length ? [pill('Limpar histórico', false, () => { this.history = []; store.set('qt.history', []); this.go('history'); })]
      : view === 'search' ? [pill(`Resultados para "${this.query}"`, true, () => {}), pill('Limpar', false, () => { this.search.set(''); this.go('home'); })] : []));
    this.pills.hidden = !this.pills.children.length;
    this.#show(this.#feedFor(view, this.cat, this.tab));
  }

  #show(feed) {
    this.current = feed;
    const shorts = this.view === 'shorts';
    this.grid.className = 'qt-grid' + (shorts ? ' shorts' : '');
    this.grid.replaceChildren(); this.tail.replaceChildren();
    if (feed.stale) {
      this.#append(feed.shown); this.scroller.scrollTop = 0;
      feed.refresh().then(list => {
        if (this.current !== feed) return;
        // Quem já desceu na lista não perde o lugar: o que é novo entra embaixo.
        const old = new Map([...this.grid.children].map(e => [e.dataset.id, e]));
        if (this.scroller.scrollTop < 60) this.grid.replaceChildren(...list.map((v, i) => old.get(v.id) || this.#card(v, this.view === 'trending' ? i + 1 : 0)));
        else this.#append(list.filter(v => !old.has(v.id)));
        this.#sharpen(); this.#nearEnd();
      }).catch(() => { /* fica a lista guardada; o erro aparece se a pessoa pedir mais */ });
    } else if (feed.shown.length) {                                   // veio do cache: nenhuma unidade gasta
      this.#append(feed.shown);
      this.scroller.scrollTop = feed.scroll;
      this.#nearEnd();
    } else { this.scroller.scrollTop = 0; feed.retryAt = 0; this.#more(); }     // abrir a lista de novo é um pedido explícito
  }
  #append(list) {
    const base = this.grid.children.length;
    this.grid.append(...list.map((v, i) => this.#card(v, this.view === 'trending' ? base + i + 1 : 0)));
    this.#sharpen();
  }
  /** Capas leves primeiro; as que estão à vista ganham a versão nítida logo depois. */
  #sharpen() {
    clearTimeout(this.sharpT);
    this.sharpT = setTimeout(() => {
      const s = this.scroller, h = s?.clientHeight; if (!h || this.video) return;
      for (const c of this.grid.children) {
        const img = c.querySelector('.thumb img'); if (!img) continue;
        const y = c.offsetTop - s.scrollTop, near = y > -h * 1.2 && y < h * 1.6;
        if (near && !img.dataset.hd) {
          img.dataset.hd = 1; const hi = new Image(); hi.decoding = 'async';
          hi.onload = () => { if (hi.naturalWidth > 320 && img.dataset.hd) { img.src = hi.src; } }; hi.src = `https://i.ytimg.com/vi/${c.dataset.id}/sddefault.jpg`;      // sem versão maior, o YouTube devolve um cinza de 120 px
        } else if (!near && img.dataset.hd && Math.abs(y) > h * 5) { delete img.dataset.hd; img.src = img.dataset.low; }     // longe da vista: devolve a memória
      }
    }, 350);
  }
  #nearEnd() {
    const s = this.scroller;
    if (!this.current || this.video || !s.clientHeight) return;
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
      this.#append(items);
      if (!this.grid.children.length) this.tail.replaceChildren(this.#empty());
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
    const s = this.view === 'shorts';
    return h('div', { class: 'qt-grid' + (s ? ' shorts' : '') }, Array.from({ length: s ? 10 : 9 }, () => h('div', {}, h('span', { class: 'thumb skel' }), h('div', { class: 'skel', style: { height: '20px', 'border-radius': '8px', margin: '12px 30% 0 0' } }))));
  }
  #empty() {
    const [t, b] = this.view === 'subs' && this.tab === 'subs' ? ['Nenhuma inscrição', 'Abra um vídeo e toque em Seguir. Os vídeos novos do canal aparecem aqui.']
      : this.view === 'subs' ? ['Nenhum favorito', 'Toque no coração do player para guardar um vídeo.']
      : this.view === 'history' ? ['Histórico vazio', 'Os vídeos que você assistir aparecem aqui.'] : ['Nada encontrado', 'Tente outras palavras.'];
    return h('div', { class: 'empty' }, h('b', { text: t }), b);
  }

  #avatar(v, cls = 'qt-ava') {
    const url = this.api.avatars[v.chId];
    return url ? h('img', { class: cls, src: url, alt: '', decoding: 'async', referrerpolicy: 'no-referrer' }) : h('i', { class: cls, text: (v.ch || '?')[0].toUpperCase(), data: { ch: v.chId || '' } });
  }
  #paintAvatars() { for (const el of this.win?.el.querySelectorAll('i.qt-ava[data-ch]') || []) if (this.api.avatars[el.dataset.ch]) el.replaceWith(this.#avatar({ chId: el.dataset.ch })); }
  #thumb(v) {
    // Sem carregamento preguiçoso: no espaço 3D ele depende de o navegador acertar o que está à vista.
    const low = `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`, img = h('img', { alt: '', decoding: 'async', data: { low } });
    img.onload = () => img.classList.add('in');
    img.onerror = () => { if (img.src === low) img.remove(); else img.src = low; };      // sem nenhuma miniatura, fica só o fundo
    img.src = low;
    return h('span', { class: 'thumb' }, img, v.vr ? h('em', { class: 'vr', text: '360°' }) : null,
      v.live ? h('em', { class: 'live', text: 'AO VIVO' }) : v.sec ? h('em', { text: fmtTime(v.sec) }) : null);
  }
  #facts(v) { return [v.views != null ? `${fmtCount(v.views)} visualizações` : null, v.at ? ago(v.at) : null].filter(Boolean).join(' • '); }
  #card(v, rank) {
    return h('div', { class: 'qt-cell', data: { id: v.id } }, h('button', { class: 'qt-card', 'aria-label': v.title, on: { click: () => this.play(v) } }, this.#thumb(v),
      h('span', { class: 'qt-meta' }, this.#avatar(v), h('b', { text: (rank ? `#${rank} ` : '') + v.title }), h('small', { text: [v.ch, this.#facts(v)].filter(Boolean).join(' • ') }))), this.#addBtn(v));
  }

  /* ---- fila ---- */
  #addBtn(v) {
    const has = this.queue.some(q => q.id === v.id), b = iconButton(has ? 'check' : 'plus', 'Colocar na fila', () => { const on = this.enqueue(v); b.innerHTML = icon(on ? 'check' : 'plus'); b.classList.toggle('on', on); }, 'qt-add' + (has ? ' on' : ''));
    return b;
  }
  /** Põe ou tira da fila. Devolve se ficou nela. */
  enqueue(v, front = false) {
    const had = this.queue.some(q => q.id === v.id); this.queue = this.queue.filter(q => q.id !== v.id);
    if (!had) front ? this.queue.unshift(v) : this.queue.push(v);
    store.set('qt.queue', this.queue); this.#paintQueue();
    if (!this.sys.cinema.on) this.sys.hint(had ? 'Saiu da fila.' : this.queue.length === 1 ? 'É o próximo a tocar.' : `Na fila: ${this.queue.length} vídeos.`, 2200);
    return !had;
  }
  #paintQueue() {
    const n = this.queue.length, b = this.rightTab?.children[2]; if (b) b.textContent = n ? `Fila ${n}` : 'Fila';
    if (this.rightMode !== 'fila' || !this.video) return;
    const row = (v, i) => h('div', { class: 'qt-cell' }, this.#row(v, () => { this.queue = this.queue.filter(q => q !== v); store.set('qt.queue', this.queue); this.play(v); }), iconButton('close', 'Tirar da fila', () => this.enqueue(v), 'qt-add'));
    this.list.replaceChildren(...this.queue.map(row),
      n ? '' : h('div', { class: 'empty' }, h('b', { text: 'Fila vazia' }), 'Aperte o + de um vídeo e ele toca sozinho depois deste.'),
      h('div', { class: 'qt-auto' }, h('span', { text: 'Sem fila, tocar um relacionado' }), toggle(this.prefs.auto, 'Tocar relacionados sozinho', v => { this.prefs.auto = v; this.savePrefs(); })));
  }
  /** Fim do vídeo: a fila primeiro; depois, se a pessoa quiser, um relacionado. */
  next() {
    let v = this.queue.shift(); if (v) store.set('qt.queue', this.queue);
    else if (this.prefs.auto) v = this.related?.find(x => x.id !== this.video?.id && !this.history.slice(0, 12).some(q => q.id === x.id));
    if (v) this.play(v); return !!v;
  }

  async #submit(q) {
    if (!q) return;
    const id = parseVideoId(q);
    if (id) { this.search.set(''); return this.play(await this.#lookup(id)); }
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
    this.frame.addEventListener('handtap', () => this.toggle());
    this.soundTip = h('div', { class: 'qt-sound', text: '', hidden: true }); this.tapOn ??= (addEventListener('click', e => { if (e.isTrusted && this.needTap && !this.sys.box.on) this.unlock(); }, true), true);      // vale um toque em qualquer lugar da tela
    this.poster = h('div', { class: 'qt-poster' }, h('i', { class: 'spinner' })); this.frame.append(this.poster);
    // Cobre o player quando os botões estão escondidos: o toque do dedo chega a nós, e não ao YouTube.
    this.screen = h('div', { class: 'qt-screen' }, this.frame, h('div', { class: 'qt-catch' }), this.soundTip);
    this.title = h('b'); this.sub = h('small');
    this.follow = h('button', { class: 'pill', text: 'Seguir', on: { click: () => this.#toggleSub() } });
    this.tNow = h('span', { text: '0:00' }); this.tEnd = h('span', { text: '0:00' });
    this.seek = slider({ label: 'Progresso', max: 1, onInput: v => { this.tNow.textContent = fmtTime(v); }, onChange: v => { this.yt?.seekTo?.(v, true); this.seekTo = v; this.seekHold = performance.now() + 1100; } });
    this.playBtn = iconButton('play', 'Reproduzir ou pausar', () => this.toggle(), 'icon-btn play');
    this.likeBtn = iconButton('heart', 'Salvar nos favoritos', () => this.#like(), 'icon-btn fav');
    this.volBtn = iconButton('audio', 'Volume', () => this.#pop('vol'));
    this.rateBtn = h('button', { class: 'icon-btn txt', text: '1x', 'aria-label': 'Velocidade', on: { click: () => this.#pop('rate') } });
    this.qualBtn = h('button', { class: 'icon-btn txt', text: 'Auto', 'aria-label': 'Qualidade', on: { click: () => this.#pop('quality') } });
    this.curveBtn = iconButton('curve', 'Curvatura da tela', () => this.#pop('curve'), 'icon-btn win-only');
    this.cineBtn = iconButton('cinema', 'Modo cinema', () => this.sys.setTheater(this.win.theater ? null : this.win));
    this.miniPlay = iconButton('play', 'Reproduzir ou pausar', () => this.toggle()); this.miniTitle = h('b');
    this.info = h('div', { class: 'qt-info' }, iconButton('back', 'Voltar para a lista', () => this.back()), h('div', {}, this.title, this.sub), this.follow);
    this.bar = h('div', { class: 'qt-bar' },
      h('div', { class: 'qt-seek' }, this.tNow, this.seek.el, this.tEnd),
      h('div', { class: 'qt-ctl' },
        h('div', {}, iconButton('back10', 'Voltar 10 segundos', () => this.#skip(-10)), this.playBtn, iconButton('fwd10', 'Avançar 10 segundos', () => this.#skip(10))),
        h('div', {}, this.volBtn, this.rateBtn, this.qualBtn, this.curveBtn, this.likeBtn, iconButton('mini', 'Miniatura', () => this.mini(true), 'icon-btn win-only'),
          iconButton('minus', 'Diminuir a tela', () => this.sys.cinema.resize(1 / 1.2), 'icon-btn cine-only'), iconButton('plus', 'Aumentar a tela', () => this.sys.cinema.resize(1.2), 'icon-btn cine-only'), iconButton('tune', 'Lugar e conforto da tela', () => this.sys.cinema.sheet(), 'icon-btn cine-only'), iconButton('lock', 'Bloquear as mãos de novo', () => this.sys.cinema.lock(), 'icon-btn cine-only'), this.cineBtn)));
    return this.playerEl = h('div', { class: 'qt-player' }, this.screen, this.info, this.bar,
      h('div', { class: 'qt-minibar' }, this.miniPlay, this.miniTitle, iconButton('expand', 'Voltar ao tamanho normal', () => this.mini(false)), iconButton('close', 'Fechar o vídeo', () => this.win.close())));
  }
  #paintPlay() { for (const b of [this.playBtn, this.miniPlay]) b.innerHTML = icon(this.playing ? 'pause' : 'play'); }

  /* ---- cinema, miniatura e botões que somem ---- */
  get progress() { return this.video && !this.video.live && this.seek.max > 1 ? this.seek.value / this.seek.max : 0; }
  /** Chamado pelo modo cinema ao entrar e ao sair. */
  cinema(on) {
    if (!this.win) return;
    this.#setIdle(false); this.controls(!on); this.pokeT = performance.now(); this.#catching();
    if (this.prefs.volume > 0 && !this.needTap) this.yt?.setVolume?.(on ? 100 : this.prefs.volume * 100);
  }
  controls(on) { this.shownControls = on; this.bar.toggleAttribute('inert', !on); this.playerEl.classList.toggle('show', on); if (!on) this.#pop(null); }
  #catching() { const need = this.needTap || this.needStart; this.playerEl.classList.toggle('catch', !need && (this.idle || !!this.win?.theater)); }
  mini(on) {
    if (!this.win || this.win.mini === on || (on && !this.video)) return;
    if (this.win.theater) this.sys.setTheater(null);
    this.#setIdle(false); this.#pop(null); this.miniTitle.textContent = this.video?.title || ''; this.sys.wm.setMini(this.win, on); this.pokeT = performance.now();
  }
  /** Outro app vai abrir: se algo está tocando, segue num canto. */
  tuck() { if (this.video && this.playing && !this.win?.minimized) this.mini(true); }
  /** Sem ninguém passar a mira (ou o dedo) pela janela por um tempo, tudo some e o vídeo cresce até encher a tela. */
  #watchIdle(now, dt) {
    const { win } = this, { interaction: I, dock } = this.sys, can = this.playing && this.started && !win.theater && !win.mini && !win.minimized && !win.el.classList.contains('dragging') && !this.popKind && !this.needStart && !this.seek.dragging && !this.frame.querySelector('.qt-err');
    if (!can || I.busy(win.el, dt) || I.over(dock.el) || I.over(document.getElementById('home-btn'))) this.pokeT = now;
    this.#setIdle(now - this.pokeT > IDLE_MS); this.#catching();
  }
  /** Quanto a janela cresce para o vídeo encher a tela. Com outras abertas, fica do tamanho que está. */
  #fullSize() {
    const { sys, win } = this, { view: V, wm } = sys, others = wm.visible.some(w => w !== win && !w.mini), px = wm.scale; if (others) return { scale: 1, drop: 0 };
    const tall = this.view === 'shorts' && this.video.sec <= 180, ar = tall ? 9 / 16 : 16 / 9, w = Math.min(win.w, win.h * ar) * px, k = Math.min(V.W / w, V.H / (w / ar)) * (win.moved ? win.panel.goal.dist / wm.R : 1);
    return { scale: clamp(k, 1, sys.box.on ? 1.15 : 2), drop: win.moved ? 0 : wm.lift };
  }
  #setIdle(on) {
    if (!!this.idle === on) return; this.idle = on; clearTimeout(this.idleT);
    const p = this.playerEl, W = this.win.el; for (const e of [this.info, this.bar, this.win.bar, this.sidebar]) e.toggleAttribute('inert', on);
    p.classList.add('easing'); W.classList.toggle('idle', on); document.body.classList.toggle('watching', on);
    if (on) this.idleT = setTimeout(() => { W.classList.add('gone'); this.#fit(); this.win.panel.full = this.#fullSize(); }, 380); else { W.classList.remove('gone'); this.win.panel.full = null; this.#fit(); this.idleT = setTimeout(() => p.classList.remove('easing'), 450); }
  }
  #right() {
    this.list = h('div', { class: 'qt-list scroll' });
    this.list.addEventListener('scroll', () => { const s = this.list; if (s.scrollHeight - s.scrollTop - s.clientHeight < s.clientHeight) this.#moreRight(); }, { passive: true });
    this.rightTab = segmented([['rel', 'Relacionados'], ['com', 'Comentários'], ['fila', 'Fila']], 'rel', v => { this.rightMode = v; this.#fillRight(); });
    return h('div', { class: 'panel right qt-right' }, this.rightTab, this.list);
  }

  async play(v) {
    this.video = v;
    this.win.el.classList.add('playing');
    this.title.textContent = v.title; this.sub.textContent = [v.ch, this.#facts(v)].filter(Boolean).join(' • ');
    this.follow.hidden = !v.chId; this.#paintSub(); this.#paintLike();
    this.seek.setMax(v.sec || 1); this.seek.set(0); this.seek.setBuffer(0); this.tNow.textContent = '0:00'; this.tEnd.textContent = v.live ? 'AO VIVO' : fmtTime(v.sec);
    this.frame.querySelector('.qt-err')?.remove(); this.#pop(null);
    this.spherical = false; this.started = this.needStart = this.asked = this.needTap = false; this.soundTip.hidden = true; this.seekTo = null; this.seekHold = 0;
    this.history = [v, ...this.history.filter(x => x.id !== v.id)].slice(0, 100); store.set('qt.history', this.history);
    this.poster.style.backgroundImage = `url(https://i.ytimg.com/vi/${v.id}/mqdefault.jpg)`; this.poster.classList.remove('off');      // a capa cobre a espera
    this.win.el.style.setProperty('--ambient', 'rgba(70, 120, 255, .22)');
    this.miniTitle.textContent = v.title; this.related = null; if (!this.win.theater) this.pokeT = performance.now();
    if (this.rightMode !== 'fila') { this.rightMode = 'rel'; this.rightTab.setValue('rel'); } this.#fillRight(); this.#paintQueue();
    requestAnimationFrame(() => this.#fit());
    try {
      const YT = await loadYT();
      if (this.video !== v) return;
      // Som já liberado neste player continua liberado: não silencia de novo a cada vídeo.
      if (this.yt?.loadVideoById) { if (!this.soundOk) this.yt.mute(); this.yt.loadVideoById(v.id); this.#watch(v); return; }
      if (this.yt) return;
      this.#engine(YT, v.id);
    } catch (e) { this.#error(e.message); }
  }
  /** Começa mudo: é a única forma de o iOS iniciar sem um toque dentro do player. */
  #engine(YT, id) {
      this.yt = new YT.Player(this.slot, {
        width: 1280, height: 720, videoId: id,
        playerVars: { autoplay: 1, mute: 1, controls: 0, playsinline: 1, rel: 0, fs: 0, iv_load_policy: 3, disablekb: 1, hl: 'pt-BR', origin: location.origin },
        events: {
          onReady: () => { this.#fit(); if (!this.video) return; if (this.video.id !== id) this.yt.loadVideoById(this.video.id); else this.yt.playVideo(); this.#watch(this.video); },
          onAutoplayBlocked: () => this.#needStart(),
          onStateChange: e => this.#state(e.data),
          onError: e => this.#error(e.data),
          onPlaybackQualityChange: () => this.#paintQuality(),
        },
      });
      const f = this.yt.getIframe?.(); if (f) { f.allow = 'autoplay; encrypted-media; gyroscope; accelerometer; picture-in-picture'; f.referrerPolicy = 'strict-origin-when-cross-origin'; }
  }

  #state(s) {
    if (!this.video) return;                       // ainda é o vídeo mudo da preparação
    const { PLAYING, PAUSED, ENDED, BUFFERING } = window.YT.PlayerState;
    this.playing = s === PLAYING || s === BUFFERING;
    this.#paintPlay();
    if (s === PLAYING) {
      this.poster.classList.add('off');
      if (this.needStart) { this.needStart = false; this.soundTip.hidden = true; }
      if (!this.started) { this.started = true; this.frame.querySelector('.qt-err')?.remove(); this.yt.setPlaybackRate(this.prefs.rate); this.#trySound(); this.#paintQuality(); }
      const sp = this.yt.getSphericalProperties?.(); this.spherical = !!(sp && Object.keys(sp).length);
    }
    if (s === PAUSED && this.needTap && !this.asked) {          // o toque do dedo dentro do player destrava o som
      this.needTap = false; this.soundTip.hidden = true; this.soundOk = true;
      this.yt.unMute(); this.yt.setVolume(this.prefs.volume * 100); this.yt.playVideo();
    }
    if (s === PAUSED || s === PLAYING) this.asked = false;
    if (s === ENDED && this.sys.cinema.ended()) return;
    if (s === ENDED && !this.next() && !this.sys.cinema.on && !this.win.mini) this.sys.hint('Fim do vídeo. Escolha o próximo ao lado.');
  }
  /** O iOS pausa vídeos que ganham som sem toque. Se acontecer, volta a tocar mudo e pede o toque. */
  #trySound() {
    if (this.prefs.volume <= 0) return;
    if (this.soundOk === false) { this.#askSound(); return; }              // já se sabe que este iPhone pede o toque: não interrompe o vídeo de novo
    this.yt.unMute(); this.yt.setVolume(this.prefs.volume * 100);
    const v = this.video;
    setTimeout(() => {
      if (this.video !== v || !this.yt?.getPlayerState) return;
      if (this.yt.getPlayerState() === window.YT.PlayerState.PAUSED || this.yt.isMuted()) {
        if (this.asked) return;                                            // foi a pessoa que pausou
        this.soundOk = false; this.yt.mute(); this.yt.playVideo();
        setTimeout(() => this.video === v && this.#askSound(), 350);
      } else this.soundOk = true;
    }, 650);
  }
  #askSound() { this.needTap = true; this.soundTip.textContent = this.sys.box.on ? 'O celular segurou o som deste vídeo. Ele é liberado no botão Começar, ao entrar' : 'Toque na tela com o dedo para ligar o som'; this.soundTip.hidden = false; if (this.sys.box.on) setTimeout(() => { if (this.sys.box.on) this.soundTip.hidden = true; }, 7000); }
  #needStart() { if (!this.video || this.started) return; this.needStart = true; this.poster.classList.add('off'); this.soundTip.textContent = this.sys.box.on ? 'O vídeo não começou. A economia de bateria do celular pode segurar vídeos: desligue antes de entrar' : 'Toque no vídeo com o dedo para começar'; this.soundTip.hidden = false; }
  /** Se o vídeo não começar em alguns segundos, tenta de novo uma vez e depois explica o que fazer. */
  #watch(v) {
    clearTimeout(this.watchT); let tries = 0;
    const look = () => {
      if (this.video !== v || this.started || this.frame.querySelector('.qt-err')) return;
      if (tries++ < 1) { this.yt?.playVideo?.(); this.watchT = setTimeout(look, 3500); } else this.#needStart();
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
    const on = !this.playing; this.playing = on; this.#paintPlay();
    on ? this.yt.playVideo() : this.yt.pauseVideo();
  }
  /** Enquanto o trecho novo carrega, o YouTube ainda informa o tempo antigo: vale o destino. */
  #seeking(now) { const hold = this.seekHold || 0; return this.seekTo != null && (now < hold || (now < hold + 9000 && this.yt?.getPlayerState?.() === 3 /* carregando */)); }
  #skip(s) {
    if (!this.yt?.getCurrentTime || !this.video) return;
    // Toques seguidos somam: parte do destino anterior, não do tempo que o player ainda mostra.
    const now = performance.now(), from = this.#seeking(now) ? this.seekTo : this.yt.getCurrentTime(), end = this.yt.getDuration?.() || Infinity;
    this.seekTo = clamp(from + s, 0, Math.max(0, end - 1)); this.yt.seekTo(this.seekTo, true); this.seek.set(this.seekTo); this.tNow.textContent = fmtTime(this.seekTo); this.seekHold = now + 1100;
  }
  #like() {
    const v = this.video, on = this.favs.some(f => f.id === v.id);
    this.favs = on ? this.favs.filter(f => f.id !== v.id) : [v, ...this.favs]; store.set('qt.favs', this.favs); this.#paintLike();
  }
  #paintLike() { const on = this.favs.some(f => f.id === this.video?.id); this.likeBtn.innerHTML = icon(on ? 'heartOn' : 'heart'); this.likeBtn.style.color = on ? '#ff5470' : ''; this.likeBtn.setAttribute('aria-pressed', on); }
  #toggleSub() {
    const { chId, ch } = this.video, on = this.subs.some(s => s.id === chId);
    this.subs = on ? this.subs.filter(s => s.id !== chId) : [{ id: chId, name: ch }, ...this.subs]; store.set('qt.subs', this.subs); this.#paintSub();
  }
  #paintSub() { const on = this.subs.some(s => s.id === this.video?.chId); this.follow.textContent = on ? 'Seguindo' : 'Seguir'; this.follow.classList.toggle('on', !on); }

  /* ---- relacionados e comentários ---- */
  #fillRight() {
    this.list.replaceChildren(); this.list.scrollTop = 0;
    this.right = null; this.comments = null;
    if (this.rightMode === 'fila') { this.#paintQueue(); return; }
    this.#moreRight();
  }
  async #moreRight() {
    if (this.rightBusy || !this.video || this.rightMode === 'fila') return;
    const v = this.video, mode = this.rightMode;
    this.rightBusy = true;
    const spin = h('div', { class: 'spinner' });
    try {
      if (mode === 'rel') {
        if (!this.right) {
          // Mesma categoria pelo ranking (1 unidade, ou 0 se já está em cache). Nunca usa search.
          const online = this.api.key && !this.demo;
          this.right = { feed: online ? this.feed('p:' + (v.cat || '')) : this.#local(DEMO), seen: new Set([v.id]) };
          const f = this.right.feed;
          this.#rows(f.shown);
          if (!f.shown.length) { this.list.append(spin); await f.more().catch(() => {}); if (this.video === v && this.rightMode === mode) this.#rows(f.shown); }
          if (this.right.seen.size < 8) this.#rows([...Feed.cached().flatMap(c => c.items), ...this.history, ...this.favs].slice(0, 30));
        } else if (!this.right.feed.done) { this.list.append(spin); const more = await this.right.feed.more(); if (this.video === v && this.rightMode === mode) this.#rows(more); }
      } else {
        if (!this.api.key || this.demo) { this.list.replaceChildren(h('div', { class: 'empty' }, h('b', { text: 'Comentários precisam da chave' }), 'Adicione sua chave da API na engrenagem do Questub.')); return; }
        const c = this.comments ??= (this.commentCache ??= new Map()).get(v.id) || { items: [], next: undefined };
        const draw = items => this.list.append(...items.map(i => h('div', { class: 'qt-com' }, h('img', { class: 'qt-ava', src: i.img, alt: '', decoding: 'async', referrerpolicy: 'no-referrer' }), h('b', { text: `${i.who} • ${ago(i.at)}` }), h('span', { text: i.text }), h('small', { text: i.likes ? `${fmtCount(i.likes)} curtidas` : '' }))));
        if (!this.list.children.length && c.items.length) { draw(c.items); return; }
        if (c.next === null) return;
        this.list.append(spin);
        const r = await this.api.comments(v.id, c.next);
        if (this.video !== v || this.rightMode !== mode) return;
        c.items.push(...r.items); c.next = r.next; this.commentCache.set(v.id, c);
        draw(r.items);
        if (!c.items.length) this.list.append(h('div', { class: 'empty', text: 'Ainda não há comentários.' }));
      }
    } catch (e) {
      if (this.video === v && !this.list.querySelector('.empty')) this.list.append(h('div', { class: 'empty', text: e.message }));
      if (this.comments) this.comments.next = null;
    } finally {
      spin.remove(); this.rightBusy = false;
      if (this.video && (this.video !== v || this.rightMode !== mode) && !this.list.children.length) this.#moreRight();
    }
  }
  #rows(items) {
    const seen = this.right?.seen; if (!seen) return;
    const fresh = items.filter(v => !seen.has(v.id) && seen.add(v.id));
    (this.related ??= []).push(...fresh);
    this.list.append(...fresh.map(v => h('div', { class: 'qt-cell' }, this.#row(v, () => this.play(v)), this.#addBtn(v))));
  }
  #row(v, act) { return h('button', { class: 'qt-row', on: { click: act } }, this.#thumb(v), h('span', {}, h('b', { text: v.title }), h('small', { text: [v.ch, v.views != null ? fmtCount(v.views) + ' views' : null].filter(Boolean).join(' • ') }))); }

  /* ---- painéis de ajuste ---- */
  #pop(kind) {
    const same = this.popKind === kind;
    this.popEl?.remove(); this.popEl = null; this.popKind = null;
    if (!kind || same) return;
    this.popKind = kind;
    const opts = (list, cur, act) => h('div', { class: 'opts' }, list.map(([v, l]) => h('button', { class: 'pill' + (v === cur ? ' on' : ''), text: l, on: { click: () => { act(v); this.#pop(null); } } })));
    const body = {
      vol: () => [h('h4', { text: 'Volume' }), slider({ label: 'Volume', value: this.prefs.volume, onInput: v => this.#volume(v), onChange: () => this.savePrefs() }).el,
        IS_IOS ? h('p', { text: 'No iPhone, o nível é o dos botões laterais. Aqui, zero silencia o vídeo.' }) : null],
      rate: () => [h('h4', { text: 'Velocidade' }), opts([.5, .75, 1, 1.25, 1.5, 2].map(r => [r, r + 'x']), this.prefs.rate, r => { this.prefs.rate = r; this.savePrefs(); this.yt?.setPlaybackRate?.(r); this.rateBtn.textContent = r + 'x'; })],
      quality: () => [h('h4', { text: 'Qualidade' }), opts([['auto', 'Auto'], ['1080', '1080p'], ['720', '720p'], ['480', '480p'], ['360', '360p']], this.prefs.quality, q => { this.prefs.quality = q; this.savePrefs(); this.#fit(); this.#paintQuality(); }),
        h('p', { text: 'O YouTube decide a resolução final. Esta opção muda o tamanho do player, que é o que ele usa para decidir.' })],
      curve: () => [h('h4', { text: 'Curvatura da tela' }), slider({ label: 'Curvatura', value: this.prefs.curve, onInput: v => this.#curve(v), onChange: () => this.savePrefs() }).el],
    }[kind]();
    this.popEl = h('div', { class: 'qt-pop' }, body);
    this.playerEl.append(this.popEl);
  }
  #volume(v) {
    this.prefs.volume = v; this.volBtn.innerHTML = icon(v > 0 ? 'audio' : 'mute');
    if (!this.yt?.setVolume) return;
    if (v <= 0) this.yt.mute(); else { if (!this.needTap) this.yt.unMute(); this.yt.setVolume(v * 100); }
  }
  #paintQuality() {
    const real = { highres: '4K', hd2160: '4K', hd1440: '1440p', hd1080: '1080p', hd720: '720p', large: '480p', medium: '360p', small: '240p', tiny: '144p' }[this.yt?.getPlaybackQuality?.()];
    this.qualBtn.textContent = real || (this.prefs.quality === 'auto' ? 'Auto' : this.prefs.quality + 'p');
    this.rateBtn.textContent = this.prefs.rate + 'x';
  }

  /** Ajusta o iframe à área livre. O tamanho interno segue a qualidade pedida; a escala o encaixa. */
  #fit() {
    if (!this.win || !this.video) return;
    const W = this.screen.clientWidth, H = this.screen.clientHeight;
    if (!W || !H) return;
    const tall = this.view === 'shorts' && !this.win.theater && this.video.sec <= 180, ar = tall ? 9 / 16 : 16 / 9;
    const w = Math.min(W, H * ar), hh = w / ar;
    this.frame.style.width = w + 'px'; this.frame.style.height = hh + 'px';
    const lines = { auto: 720, 1080: 1080, 720: 720, 480: 480, 360: 360 }[this.prefs.quality];
    const iw = tall ? lines : Math.round(lines * 16 / 9), ih = Math.round(iw / ar), el = this.frame.querySelector('iframe');
    if (el) { el.style.width = iw + 'px'; el.style.height = ih + 'px'; el.style.transform = `scale(${w / iw})`; }
    // Contorno côncavo de uma tela curva vista de dentro. O recorte é de no máximo 4,5% no meio.
    const k = this.win.theater || this.win.mini ? 0 : this.prefs.curve * .045 * hh;
    this.frame.style.clipPath = k > .5 ? `path('M0 0 Q ${w / 2} ${2 * k} ${w} 0 L ${w} ${hh} Q ${w / 2} ${hh - 2 * k} 0 ${hh} Z')` : '';
  }
  #curve(v) { this.prefs.curve = v; this.win.el.style.setProperty('--curve', (v * 2).toFixed(3)); this.#fit(); }

  #update(dt = .016) {
    const now = performance.now();
    if (!this.video || !this.yt?.getCurrentTime) return;
    this.#watchIdle(now, dt);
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
  }

  back() {
    this.#stop();
    // A grade continua montada; só devolve a posição da rolagem. Nenhuma chamada à API.
    if (this.current?.local && (this.view === 'history' || this.view === 'subs')) return this.go(this.view);
    this.scroller.scrollTop = this.current?.scroll || 0;
    this.current?.save();
  }
  #stop() {
    if (this.win.theater) this.sys.setTheater(null);
    this.#setIdle(false); if (this.win.mini) this.mini(false);
    this.#pop(null);
    clearTimeout(this.watchT);
    this.yt?.stopVideo?.(); this.video = null; this.needTap = this.needStart = this.asked = false; this.soundTip.hidden = true; this.playing = false;
    this.win.el.classList.remove('playing');
  }
  #dispose() {
    this.sys.updaters.delete(this.tick); clearTimeout(this.watchT); clearTimeout(this.lockT); this.#setIdle(false);
    // Som liberado: o player fica guardado com a janela, e da próxima vez o vídeo já abre com som.
    if (this.soundOk === true && this.yt?.loadVideoById) { try { this.yt.stopVideo(); } catch { /* player ocupado */ } this.poster.classList.add('off'); }
    else { this.soundOk = undefined; try { this.yt?.destroy?.(); } catch { /* player já removido */ } this.yt = null; this.shell = null; }
    this.needTap = this.needStart = this.playing = this.started = false; this.video = null; this.win = null; this.current?.save(); this.current = null; this.popEl = null; this.popKind = null; this.idle = false; clearTimeout(this.idleT); this.rightMode = 'rel';
  }

  /** Pedido por voz: abre, pesquisa e, com play, já toca o primeiro resultado. */
  async ask(q, { play = false } = {}) {
    if (!this.win) this.open(); if (!this.win) return false;
    if (this.win.minimized || this.win.mini) this.sys.wm.open({ id: 'questub' });
    if (this.video) this.back(); this.search.set(q); await this.#submit(q); if (!play || this.video) return true;
    const feed = this.current; for (let i = 0; i < 40 && this.current === feed && !feed.shown.length; i++) await new Promise(r => setTimeout(r, 200));
    if (this.current === feed && feed.shown[0]) this.play(feed.shown[0]); return true;
  }
}

/* ================================================================== 4. Navegador */

const WIKI = 'https://pt.wikipedia.org';
const SITES = [
  ['Wikipédia', 's-wiki', 'g-slate', 'wiki:'], ['Mapa', 's-map', 'g-teal', 'https://www.openstreetmap.org/export/embed.html?bbox=-46.75%2C-23.62%2C-46.55%2C-23.49'],
  ['Vento ao vivo', 's-wind', 'g-blue', 'https://earth.nullschool.net'], ['Planetário', 's-sky', 'g-violet', 'https://stellarium-web.org'],
  ['Quadro branco', 's-board', 'g-pink', 'https://excalidraw.com'], ['Internet Archive', 's-archive', 'g-orange', 'https://archive.org'],
  ['g1', 's-news', 'g-red', 'https://g1.globo.com'], ['three.js', 's-three', 'g-slate', 'https://threejs.org/examples/webgl_animation_keyframes.html'],
];

class Browser {
  constructor(sys, id = 'browser') { this.sys = sys; this.id = id; }
  /** Outra janela do navegador, ao lado desta. */
  #another() { for (let i = 2; i < 5; i++) if (!this.sys.wm.get('browser-' + i)) return new Browser(this.sys, 'browser-' + i).open(); }
  open() {
    const sys = this.sys, { id } = this;
    if (sys.wm.get(id)) return sys.wm.open({ id });
    this.stack = []; this.pos = -1;
    this.url = textField(sys, { placeholder: 'Endereço ou assunto', label: 'Endereço ou pesquisa', iconName: 'globe', onSubmit: q => this.go(q) });
    this.body = h('div', { class: 'br-body' });
    const external = h('button', { class: 'icon-btn', html: icon('external'), 'aria-label': 'Abrir no navegador', on: { click: e => { const u = this.stack[this.pos]; const href = u?.startsWith('http') ? u : WIKI + (u?.startsWith('wiki:') ? '/wiki/' + encodeURIComponent(u.slice(5)) : ''); if (sys.box.on) return sys.toast('Isso abre em outra página', 'Sairia do VR Box. Abra depois, com o celular na mão.', 'external'); if (!(e.isTrusted || e.fromTouch)) return sys.toast('Toque com o dedo', 'O navegador só abre abas com um toque real.', 'phone'); window.open(href, '_blank', 'noopener'); } } });
    sys.wm.open({
      id, title: 'Navegador', size: p => (p ? { w: 580, h: 820 } : { w: 1000, h: 560 }),
      content: h('div', { class: 'panel grow', style: { display: 'flex', 'flex-direction': 'column' } },
        h('div', { class: 'qt-top' }, iconButton('back', 'Voltar', () => this.#step(-1)), iconButton('forward', 'Avançar', () => this.#step(1)), this.url.el, iconButton('home', 'Página inicial', () => this.go('home')), external, iconButton('plus', 'Nova janela', () => this.#another())),
        this.body),
    });
    this.go('home');
  }
  go(q) {
    q = q.trim(); if (!q) return;
    let u = q;
    if (q !== 'home' && !/^(https?:|wiki:|busca:)/.test(q)) u = /^[^\s]+\.[a-z]{2,}(\/\S*)?$/i.test(q) ? 'https://' + q : 'busca:' + q;
    if (parseVideoId(u) && /youtu/.test(u)) { this.sys.apps.launch('questub'); this.sys.toast('Links do YouTube abrem no Questub', 'Cole o link na busca do Questub.', 'play'); return; }
    this.stack = [...this.stack.slice(0, this.pos + 1), u]; this.pos = this.stack.length - 1; this.#render();
  }
  #step(d) { const p = this.pos + d; if (p >= 0 && p < this.stack.length) { this.pos = p; this.#render(); } }

  async #render() {
    const u = this.stack[this.pos], page = h('div', { class: 'br-page scroll' });
    this.url.set(u === 'home' ? '' : u.replace(/^(busca|wiki):/, ''), false);
    this.body.replaceChildren(page);
    if (u === 'home' || u === 'wiki:') {
      page.append(h('div', { class: 'br-tiles' }, SITES.map(([t, ic, c, url]) => h('button', { class: 'br-tile', on: { click: () => (url === 'wiki:' ? this.go('wiki:Wikipédia') : this.go(url)) } }, h('span', { class: 'app-ic ' + c, html: art(ic) }), t))),
        h('p', { class: 'empty', style: { padding: '0 20px' }, text: 'Digite um assunto para ler na Wikipédia ou um endereço para abrir o site. Sites que bloqueiam janelas abrem pelo botão do navegador.' }));
      return;
    }
    if (u.startsWith('http')) {
      let host; try { host = new URL(u); } catch { page.append(h('div', { class: 'empty', text: 'Endereço inválido.' })); return; }
      if (host.origin === location.origin) { page.append(h('div', { class: 'empty', text: 'Você já está aqui.' })); return; }
      const f = h('iframe', { src: u, sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups', referrerpolicy: 'strict-origin-when-cross-origin', title: host.hostname });
      f.addEventListener('handtap', () => (this.sys.box.on ? this.sys.toast('Esta página é só para olhar', 'O navegador não deixa a pinça agir dentro de outros sites. A Wikipédia funciona inteira aqui.', 'globe') : this.sys.toast('Use o dedo nesta página', 'O navegador não deixa a pinça agir dentro de outros sites.', 'hand')));
      this.body.replaceChildren(f);
      return;
    }
    page.append(h('div', { class: 'spinner' }));
    try {
      if (u.startsWith('busca:')) {
        const r = await (await fetch(`${WIKI}/w/api.php?action=query&list=search&format=json&origin=*&srlimit=20&srsearch=${encodeURIComponent(u.slice(6))}`)).json();
        const hits = r.query?.search || [];
        page.replaceChildren(...(hits.length ? hits.map(s => h('button', { class: 'br-res', on: { click: () => this.go('wiki:' + s.title) } }, h('b', { text: s.title }), decode(s.snippet) + '…')) : [h('div', { class: 'empty', text: 'Nenhum artigo encontrado.' })]));
      } else {
        const r = await (await fetch(`${WIKI}/w/api.php?action=parse&format=json&origin=*&redirects=1&prop=text|displaytitle&mobileformat=1&page=${encodeURIComponent(u.slice(5))}`)).json();
        if (!r.parse) throw new Error('Artigo não encontrado.');
        page.replaceChildren(h('article', { class: 'article' }, h('h1', { text: decode(r.parse.displaytitle) }), this.#clean(r.parse.text['*'])));
      }
    } catch (e) { page.replaceChildren(h('div', { class: 'empty', text: e.message || 'Sem conexão.' })); }
  }
  /** Mantém só o conteúdo do artigo: nada de scripts, estilos, molduras ou eventos embutidos. */
  #clean(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('script,style,link,meta,iframe,object,embed,form,input,button,base,svg,.mw-editsection,.navbox,.noprint,.ambox,.reference,.metadata').forEach(e => e.remove());
    for (const el of doc.body.querySelectorAll('*')) {
      for (const a of [...el.attributes]) if (!['href', 'src', 'alt', 'width', 'height', 'colspan', 'rowspan'].includes(a.name)) el.removeAttribute(a.name);
      if (el.tagName === 'IMG') { const s = el.getAttribute('src') || ''; el.setAttribute('src', s.startsWith('//') ? 'https:' + s : s.startsWith('/') ? WIKI + s : s); el.loading = 'lazy'; if (!/^https:\/\/[\w.]+\.wiki[mp]edia\.org\//.test(el.src)) el.remove(); }
      if (el.tagName === 'A') {
        const m = /^(?:https:\/\/pt\.wikipedia\.org)?\/wiki\/([^#:]+)(?:#.*)?$/.exec(el.getAttribute('href') || '');
        el.removeAttribute('href');
        if (m) { el.dataset.tap = ''; el.addEventListener('click', () => this.go('wiki:' + decodeURIComponent(m[1]).replace(/_/g, ' '))); }
      }
    }
    return document.adoptNode(doc.body.firstElementChild || doc.body);
  }
}

/* ================================================================== 5. Sandbox 3D */

/** Objetos em medidas reais: metros e quilos. */
const THINGS = {
  box: { label: 'Caixa', icon: 'cube', mass: 1.6, grip: .75, bounce: .3, size: [.4, .3, .3] },
  ball: { label: 'Bola', icon: 'recenter', mass: .43, grip: .8, bounce: .82, r: .11 },
  can: { label: 'Lata', icon: 'battery', mass: .36, grip: .6, bounce: .3, r: .033, h: .122 },
  chair: { label: 'Cadeira', icon: 'chair', mass: 4.5, grip: .8, bounce: .15 },
  table: { label: 'Mesa', icon: 'chair', mass: 26, grip: .85, bounce: .1 },
};
const CHAIR = [[.44, .035, .42, 0, .45, 0], [.44, .38, .03, 0, .72, .195], ...[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([x, z]) => [.036, .44, .036, x * .198, .22, z * .188])];   // largura, altura, fundo e centro
const TABLE = [[1.5, .045, .72, 0, .7175, 0], ...[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([x, z]) => [.06, .695, .06, x * .69, .3475, z * .3])];
const FURNITURE = { chair: [CHAIR, .42], table: [TABLE, .5] };

class Sandbox {
  constructor(sys) { this.sys = sys; }
  async open() {
    const { sys } = this, { space } = sys;
    if (sys.wm.get('sandbox')) { sys.worldApp = this; return sys.wm.open({ id: 'sandbox' }); }
    let C;
    try { C = this.C = await import('cannon-es'); } catch { sys.toast('Sandbox indisponível', 'O motor de física não carregou. Verifique a internet.', 'warn'); return; }
    if (sys.wm.get('sandbox')) return;
    this.group = new THREE.Group(); sys.scene.add(this.group);
    this.world = new C.World({ gravity: new C.Vec3(0, -9.81, 0) });
    this.world.allowSleep = true; this.world.solver.iterations = 14; this.world.defaultContactMaterial.friction = .5;
    this.items = []; this.held = new Map(); this.fixed = []; this.mats = {};
    space.acquire('sandbox'); space.castShadows(true); this.#ground();
    const add = name => h('button', { class: 'btn', html: icon(THINGS[name].icon), on: { click: () => { this.spawn(name); this.#whereabouts(this.items.at(-1)); } } }, THINGS[name].label);
    sys.wm.open({
      id: 'sandbox', title: 'Sandbox 3D', anchor: 'top', resizable: false, size: p => (p ? { w: 580, h: 296 } : { w: 980, h: 158 }),
      content: h('div', { class: 'panel grow' }, h('div', { class: 'win-head' }, h('h2', { text: 'Sandbox 3D' }), h('span', { class: 'tool-row', text: 'Gravidade' }), toggle(true, 'Gravidade', on => { this.world.gravity.y = on ? -9.81 : 0; for (const i of this.items) i.body.wakeUp(); })),
        h('div', { class: 'tool' }, h('div', { class: 'tool-row' }, add('box'), add('ball'), add('can'), add('chair'), h('button', { class: 'btn', text: 'Torre', on: { click: () => this.tower() } }),
          h('button', { class: 'btn', text: 'Trazer', on: { click: () => this.bring() } }), h('button', { class: 'btn danger', html: icon('trash'), 'aria-label': 'Limpar', on: { click: () => this.clear() } })))),
      onClose: () => this.dispose(), onMinimize: () => { if (sys.worldApp === this) sys.worldApp = null; this.group.visible = false; }, onRestore: () => { sys.worldApp = this; this.group.visible = true; },
    });
    sys.worldApp = this;
    this.tick = dt => this.update(dt); sys.updaters.add(this.tick);
    if (space.recall) sys.hint('Olhe em volta para eu reconhecer a sala.', 9000);
    await space.settled(); if (!this.world || this.items.length) return;
    this.tower(); this.spawn('ball');
    sys.hint(!space.on ? 'Pince um objeto para pegar. Solte em movimento para arremessar.' : space.room ? 'Tamanho real: apoie nos móveis e ande em volta. Pince para pegar.' : 'Tamanho real: ande em volta. Escaneie a sala para os objetos usarem seus móveis.', 6500);
  }
  /** O que cai no chão sai da tela estreita do iPhone: diz para onde olhar. */
  #whereabouts(item) {
    clearTimeout(this.lookT);
    this.lookT = setTimeout(() => {
      if (!this.items?.includes(item)) return; const { view } = this.sys, s = this.sys.project(item.mesh.position);
      if (s.front && s.y > view.H * .97) this.sys.hint(`${THINGS[item.kind].label} no chão: incline o celular para baixo.`, 3200);
    }, 1100);
  }
  /** Chão infinito e, se a sala foi escaneada, móveis e paredes. */
  #ground() {
    const C = this.C, { space } = this.sys, m = this.floorMat ??= Object.assign(new C.Material('floor'), { friction: .9, restitution: 1 });
    for (const b of this.fixed) this.world.removeBody(b); this.fixed = [];
    const add = (shape, x, y, z, yaw = 0) => { const b = new C.Body({ mass: 0, shape, material: m }); b.position.set(x, y, z); if (shape instanceof C.Plane) b.quaternion.setFromEuler(-Math.PI / 2, 0, 0); else b.quaternion.setFromAxisAngle(new C.Vec3(0, 1, 0), yaw); this.world.addBody(b); this.fixed.push(b); };
    add(new C.Plane(), 0, 0, 0);
    if (space.room) for (const [x, y, z, a, b, c, yaw] of space.room.solids) add(new C.Box(new C.Vec3(a, b, c)), x, y, z, yaw);
    for (const i of this.items) i.body.wakeUp();
  }
  onRoom() { if (this.world) this.#ground(); }
  /** Ponto à frente da pessoa, antes da parede. */
  #ahead(d, side = 0) {
    const { camera, gyro, space } = this.sys, yaw = gyro.yaw + side, dir = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw)), from = camera.position.clone(); from.y = Math.max(.7, from.y - .5);
    return from.addScaledVector(dir, Math.min(d, Math.max(.5, space.raycast({ origin: from, direction: dir }, 6) - .4)));
  }
  /** Altura do que houver embaixo do ponto: chão ou móvel. */
  #top(x, z) { const o = new THREE.Vector3(x, 1.5, z), t = this.sys.space.raycast({ origin: o, direction: new THREE.Vector3(0, -1, 0) }, 2); return t < 1.45 ? Math.max(0, 1.5 - t) : 0; }

  #look(kind) {
    return this.mats[kind] ??= {
      box: () => new THREE.MeshStandardMaterial({ roughness: .86, map: canvasTexture((g, s) => { g.fillStyle = '#c08a55'; g.fillRect(0, 0, s, s); for (let i = 0; i < 900; i++) { g.fillStyle = `rgba(${Math.random() < .5 ? '70,40,15' : '255,225,180'},.05)`; g.fillRect(Math.random() * s, Math.random() * s, 14, 1.4); } g.fillStyle = 'rgba(236,206,160,.85)'; g.fillRect(0, s * .43, s, s * .14); g.strokeStyle = 'rgba(70,40,15,.55)'; g.lineWidth = 3; g.strokeRect(1.5, 1.5, s - 3, s - 3); }, 256) }),
      ball: () => new THREE.MeshStandardMaterial({ roughness: .42, map: canvasTexture((g, s) => { g.fillStyle = '#f4f6fa'; g.fillRect(0, 0, s, s); g.fillStyle = '#171b24'; for (let y = 0; y < 5; y++) for (let x = 0; x < 6; x++) { const cx = (x + (y % 2) * .5 + .25) * s / 6, cy = (y + .5) * s / 5, r = s * .052; for (const o of [0, s, -s]) { g.beginPath(); for (let k = 0; k < 5; k++) g.lineTo(cx + o + Math.sin(k * 1.2566) * r, cy - Math.cos(k * 1.2566) * r * 1.35); g.fill(); } } }, 256) }),
      can: () => new THREE.MeshStandardMaterial({ roughness: .28, metalness: .65, map: canvasTexture((g, s) => { g.fillStyle = '#d3172d'; g.fillRect(0, 0, s, s); g.fillStyle = '#f3f5f8'; g.beginPath(); g.moveTo(0, s * .62); g.bezierCurveTo(s * .3, s * .3, s * .6, s * .9, s, s * .5); g.lineTo(s, s * .66); g.bezierCurveTo(s * .6, s * 1.02, s * .3, s * .46, 0, s * .76); g.fill(); g.fillStyle = '#c9ced8'; g.fillRect(0, 0, s, s * .05); g.fillRect(0, s * .95, s, s * .05); }, 256) }),
      chair: () => new THREE.MeshStandardMaterial({ color: 0xb07a48, roughness: .55 }),
      table: () => new THREE.MeshStandardMaterial({ color: 0x8a5a36, roughness: .5 }),
    }[kind]();
  }
  spawn(kind, pos, yaw = this.sys.gyro.yaw + (Math.random() - .5) * .5) {
    const C = this.C, T = THINGS[kind], S = new THREE.Vector3(...(T.size || [0, 0, 0])), mat = this.#look(kind).clone();
    const cm = this.mats['c' + kind] ??= Object.assign(new C.Material(kind), { friction: T.grip, restitution: T.bounce }), body = new C.Body({ mass: T.mass, material: cm, linearDamping: kind === 'ball' ? .05 : .02, angularDamping: kind === 'ball' ? .22 : .06, sleepSpeedLimit: .09, sleepTimeLimit: .6 });
    let geo, low = 0;
    if (kind === 'box') { geo = new THREE.BoxGeometry(S.x, S.y, S.z); body.addShape(new C.Box(new C.Vec3(S.x / 2, S.y / 2, S.z / 2))); low = S.y / 2; }
    else if (kind === 'ball') { geo = new THREE.SphereGeometry(T.r, 32, 20); body.addShape(new C.Sphere(T.r)); low = T.r; }
    else if (kind === 'can') { geo = new THREE.CylinderGeometry(T.r, T.r, T.h, 28); body.addShape(new C.Cylinder(T.r, T.r, T.h, 14)); low = T.h / 2; }
    else { const [parts, c] = FURNITURE[kind]; low = c; geo = merge(parts.map(([w, hh, d, x, y, z]) => new THREE.BoxGeometry(w, hh, d).translate(x, y - c, z))); for (const [w, hh, d, x, y, z] of parts) body.addShape(new C.Box(new C.Vec3(w / 2, hh / 2, d / 2)), new C.Vec3(x, y - c, z)); }
    const mesh = new THREE.Mesh(geo, mat); mesh.castShadow = mesh.receiveShadow = true;
    if (!pos) { pos = this.#ahead(kind === 'chair' ? 1.7 : 1.25, (Math.random() - .5) * .36); pos.y = Math.max(this.#top(pos.x, pos.z) + low + .12, kind === 'chair' ? .5 : 1.15); }
    else pos = pos.clone().setY(pos.y + low);
    body.position.copy(pos); body.quaternion.setFromAxisAngle(new C.Vec3(0, 1, 0), yaw);
    body.addEventListener('collide', e => { const v = Math.abs(e.contact.getImpactVelocityAlongNormal()); if (v > .7) this.sys.sound.play('bounce', { v: v * .7, pan: clamp(this.sys.project(mesh.position).cx / 3, -1, 1) }); });
    this.world.addBody(body); this.group.add(mesh); mesh.position.copy(pos);
    this.items.push({ kind, mesh, body, mat, low }); mesh.userData.item = this.items.at(-1);
    if (this.items.length > 40) this.#remove(this.items[0]);
    this.sys.sound.play('pop');
  }
  /** Pirâmide de caixas à frente, na altura dos olhos: sobre o móvel que houver ali ou sobre uma mesa. */
  tower() {
    const yaw = this.sys.gyro.yaw, at = this.#ahead(2.2), side = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw)), floor = this.#top(at.x, at.z), [w, hh] = THINGS.box.size; let y0 = floor;
    if (floor < .4) { if (!this.items.some(i => i.kind === 'table' && Math.hypot(i.body.position.x - at.x, i.body.position.z - at.z) < .5)) this.spawn('table', at.clone().setY(floor), yaw); y0 = floor + .745; }
    for (let y = 0; y < 3; y++) for (let x = 0; x < 3 - y; x++) this.spawn('box', at.clone().addScaledVector(side, (x - (2 - y) / 2) * (w + .02)).setY(y0 + .004 + y * (hh + .003)), yaw);
  }
  /** Os objetos ficam onde foram deixados; este botão traz todos para perto. */
  bring() {
    this.items.forEach((i, n) => { const p = this.#ahead(1.3 + (n % 3) * .4, ((n % 7) - 3) * .16); i.body.position.set(p.x, this.#top(p.x, p.z) + i.low + .1 + Math.floor(n / 7) * .45, p.z); i.body.velocity.setZero(); i.body.angularVelocity.setZero(); i.body.quaternion.set(0, 0, 0, 1); i.body.wakeUp(); });
    this.sys.sound.play('recenter');
  }
  #remove(i) { this.world.removeBody(i.body); this.group.remove(i.mesh); i.mesh.geometry.dispose(); i.mat.dispose(); this.items = this.items.filter(x => x !== i); for (const [k, g] of this.held) if (g.item === i) this.held.delete(k); }
  clear() { for (const i of [...this.items]) this.#remove(i); }

  #pick(ray) {
    const rc = this._rc ??= new THREE.Raycaster(); rc.ray.copy(ray);
    const wall = this.sys.space.raycast(ray, 9) + .22, hit = rc.intersectObjects(this.items.map(i => i.mesh), false)[0];
    if (hit && hit.distance < wall) return { item: hit.object.userData.item, dist: hit.distance };
    // Tolerância: aceita apontar bem perto do objeto.
    let best = null;
    for (const item of this.items) { const off = ray.distanceToPoint(item.mesh.position), d = item.mesh.position.distanceTo(ray.origin); if (d < wall && off < .06 + d * .035 && (!best || off < best.off)) best = { item, dist: d, off }; }
    return best;
  }
  hover(p) { const hit = this.#pick(p.ray); p.hand.hot = !!hit; return hit?.dist; }
  down(p) {
    const hit = this.#pick(p.ray);
    if (!hit) return false;
    hit.item.body.wakeUp(); hit.item.mat.emissive.set(0x2a7bff); hit.item.mat.emissiveIntensity = .45;
    this.held.set(p.id, { item: hit.item, dist: hit.item.mesh.position.distanceTo(p.ray.origin), depth: p.hand?.depth, p });
    this.sys.sound.play('grab');
    return true;
  }
  move() { /* a posição é lida em update() */ }
  up(p) { const g = this.held.get(p.id); if (!g) return; g.item.mat.emissive.set(0); this.held.delete(p.id); this.sys.sound.play('release'); }
  update(dt) {
    if (!this.group.visible) return;
    const t = this._t ??= new THREE.Vector3();
    for (const g of this.held.values()) {
      const b = g.item.body, far = g.depth ? clamp(g.dist * Math.pow(g.p.hand.depth / g.depth, 1.8), .5, 6) : g.dist;
      if (g.p.hand) g.p.hand.hitDist = far;
      this.sys.rayFrom(g.p.x, g.p.y, g.p.ray).at(far, t);                 // relê o raio: a pessoa pode estar andando com o objeto
      b.wakeUp(); const k = 13, v = b.velocity; v.set((t.x - b.position.x) * k, (t.y - b.position.y) * k, (t.z - b.position.z) * k); const s = v.length(); if (s > 9) v.scale(9 / s, v); b.angularVelocity.scale(.86, b.angularVelocity);
    }
    this.world.step(1 / 90, dt, 5);
    for (const i of [...this.items]) {
      if (i.body.position.y < -2 || i.body.position.length() > 40) { this.#remove(i); continue; }
      i.mesh.position.copy(i.body.interpolatedPosition); i.mesh.quaternion.copy(i.body.interpolatedQuaternion);
    }
  }
  dispose() {
    const { sys } = this; sys.updaters.delete(this.tick); if (sys.worldApp === this) sys.worldApp = null;
    this.clear(); sys.scene.remove(this.group); for (const m of Object.values(this.mats)) { m.map?.dispose(); m.dispose?.(); } this.world = null; this.floorMat = null;
    sys.space.castShadows(false); sys.space.release('sandbox');
  }
}

/* ================================================================== 6. Desenho Aéreo */

const RADIAL = 7, MAX_PTS = 420;
class Stroke {
  constructor(color, width, neon) {
    this.n = 0; this.w = width; this.last = null; this.dir = new THREE.Vector3(1, 0, 0);
    const g = this.geo = new THREE.BufferGeometry(), idx = [];
    this.pos = new Float32Array(MAX_PTS * RADIAL * 3); this.nor = new Float32Array(MAX_PTS * RADIAL * 3);
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage)); g.setAttribute('normal', new THREE.BufferAttribute(this.nor, 3).setUsage(THREE.DynamicDrawUsage));
    for (let i = 0; i < MAX_PTS - 1; i++) for (let j = 0; j < RADIAL; j++) { const a = i * RADIAL + j, b = i * RADIAL + (j + 1) % RADIAL; idx.push(a, b, a + RADIAL, b, b + RADIAL, a + RADIAL); }
    g.setIndex(idx); g.setDrawRange(0, 0);
    this.mesh = new THREE.Mesh(g, neon ? new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }) : new THREE.MeshStandardMaterial({ color, roughness: .35, metalness: .1, emissive: color, emissiveIntensity: .22, side: THREE.DoubleSide }));
    this.mesh.frustumCulled = false;
  }
  add(p, eye) {
    if (this.n >= MAX_PTS) return false;
    if (this.last && this.last.distanceTo(p) < .006) return true;
    if (this.last) { this.dir.lerp(p.clone().sub(this.last).normalize(), .6).normalize(); }
    const side = p.clone().sub(eye).cross(this.dir).normalize(), up = side.clone().cross(this.dir).normalize();
    const taper = Math.min(1, .25 + this.n * .2);
    for (let j = 0; j < RADIAL; j++) {
      const a = j / RADIAL * Math.PI * 2, c = Math.cos(a), s = Math.sin(a), o = (this.n * RADIAL + j) * 3;
      const nx = side.x * c + up.x * s, ny = side.y * c + up.y * s, nz = side.z * c + up.z * s;
      this.nor.set([nx, ny, nz], o); this.pos.set([p.x + nx * this.w * taper, p.y + ny * this.w * taper, p.z + nz * this.w * taper], o);
    }
    this.n++; this.last = p.clone();
    this.geo.attributes.position.needsUpdate = this.geo.attributes.normal.needsUpdate = true;
    this.geo.setDrawRange(0, Math.max(0, this.n - 1) * RADIAL * 6);
    return true;
  }
  dispose() { this.geo.dispose(); this.mesh.material.dispose(); }
}

class AirDraw {
  constructor(sys) { this.sys = sys; this.strokes = []; this.live = new Map(); this.color = '#7fe3ff'; this.width = .009; this.neon = true; }
  open() {
    const sys = this.sys;
    if (!this.group) { this.group = new THREE.Group(); sys.scene.add(this.group); }
    this.group.visible = true; sys.worldApp = this; sys.space.acquire('draw');
    if (sys.wm.get('draw')) return sys.wm.open({ id: 'draw' });
    const sw = h('div', { class: 'tool-row' }, ['#ffffff', '#7fe3ff', '#3b8dff', '#a56bff', '#ff5a9c', '#ff5a5f', '#ffc24b', '#3ddc97'].map(c =>
      h('button', { class: 'swatch' + (c === this.color ? ' on' : ''), style: { '--c': c }, 'aria-label': 'Cor ' + c, on: { click: e => { this.color = c; for (const b of sw.children) b.classList.toggle('on', b === e.currentTarget); } } })));
    sys.wm.open({
      id: 'draw', title: 'Desenho Aéreo', anchor: 'top', resizable: false, size: p => (p ? { w: 580, h: 300 } : { w: 980, h: 170 }),
      content: h('div', { class: 'panel grow' }, h('div', { class: 'win-head' }, h('h2', { text: 'Desenho Aéreo' }), iconButton('undo', 'Desfazer', () => this.undo()), iconButton('trash', 'Apagar tudo', () => this.clear())),
        h('div', { class: 'tool', style: { 'grid-template-columns': 'auto 1fr' } }, sw, h('div', { class: 'tool-row', style: { 'flex-wrap': 'nowrap' } }, 'Traço', slider({ label: 'Espessura', min: .003, max: .03, value: this.width, onInput: v => { this.width = v; } }).el, segmented([['neon', 'Neon'], ['solid', 'Sólido']], this.neon ? 'neon' : 'solid', v => { this.neon = v === 'neon'; })))),
      onMinimize: () => { if (sys.worldApp === this) sys.worldApp = null; }, onRestore: () => { sys.worldApp = this; }, onClose: () => { if (sys.worldApp === this) sys.worldApp = null; this.clear(); sys.space.release('draw'); },
    });
    sys.hint(sys.space.on ? 'Pince e mova a mão para desenhar. O traço fica no lugar: ande em volta dele.' : 'Pince e mova a mão para desenhar. Aproxime ou afaste para mudar a profundidade.', 5500);
  }
  #point(p) { const d = p.hand ? clamp(p.hand.depth * 2.6, .55, 2.4) : 1.2; if (p.hand) p.hand.hitDist = d; return p.ray.at(d, new THREE.Vector3()); }
  hover(p) { return clamp(p.hand.depth * 2.6, .55, 2.4); }
  down(p) { this.#begin(p); return true; }
  #begin(p) { const s = new Stroke(this.color, this.width, this.neon); this.group.add(s.mesh); this.strokes.push(s); this.live.set(p.id, s); s.add(this.#point(p), p.ray.origin); return s; }
  move(p) { const s = this.live.get(p.id), v = this.#point(p); if (s && !s.add(v, p.ray.origin)) this.#begin(p); }
  up(p) { const s = this.live.get(p.id); this.live.delete(p.id); if (s && s.n < 3) this.#drop(s); }
  #drop(s) { this.group.remove(s.mesh); s.dispose(); this.strokes = this.strokes.filter(x => x !== s); }
  undo() { const s = this.strokes.at(-1); if (s) { this.#drop(s); this.sys.sound.play('back'); } }
  clear() { for (const s of [...this.strokes]) this.#drop(s); this.live.clear(); }
}

/* ================================================================== 7. Widgets */

const CITIES = [['São Paulo', -23.55, -46.63], ['Rio de Janeiro', -22.91, -43.17], ['Brasília', -15.79, -47.88], ['Salvador', -12.97, -38.5], ['Recife', -8.05, -34.9], ['Fortaleza', -3.73, -38.52], ['Belo Horizonte', -19.92, -43.94], ['Curitiba', -25.43, -49.27], ['Porto Alegre', -30.03, -51.23], ['Manaus', -3.12, -60.02], ['Belém', -1.46, -48.49], ['Goiânia', -16.69, -49.26], ['Lisboa', 38.72, -9.14]];
const WEATHER = c => (c === 0 ? 'Céu limpo' : c <= 2 ? 'Poucas nuvens' : c === 3 ? 'Nublado' : c <= 48 ? 'Neblina' : c <= 57 ? 'Garoa' : c <= 67 ? 'Chuva' : c <= 77 ? 'Neve' : c <= 82 ? 'Pancadas de chuva' : 'Tempestade');

class Widgets {
  constructor(sys) { this.sys = sys; }
  open() {
    const sys = this.sys;
    if (sys.wm.get('widgets')) return sys.wm.open({ id: 'widgets' });
    this.clock = h('div', { class: 'num' }); this.date = h('div');
    this.temp = h('div', { class: 'num', text: '--°' }); this.cond = h('div', { text: 'Carregando…' });
    const cityBtn = h('button', { class: 'pill', on: { click: () => { this.city = (this.city + 1) % CITIES.length; store.set('hz.city', this.city); this.#weather(); } } }); this.cityBtn = cityBtn;
    this.city = store.get('hz.city', 0) % CITIES.length;
    this.left = 25 * 60; this.running = false;
    this.timer = h('div', { class: 'num', text: '25:00' });
    this.timerBtn = h('button', { class: 'pill', text: 'Iniciar', on: { click: () => { this.running = !this.running; this.timerBtn.textContent = this.running ? 'Pausar' : 'Iniciar'; } } });
    this.sysdl = h('dl');
    sys.wm.open({
      id: 'widgets', title: 'Widgets', size: p => (p ? { w: 580, h: 820 } : { w: 960, h: 560 }),
      content: h('div', { class: 'panel grow', style: { display: 'flex', 'flex-direction': 'column' } }, h('div', { class: 'win-head' }, h('h2', { text: 'Widgets' })),
        h('div', { class: 'scroll', style: { flex: 1 } }, h('div', { class: 'wd-grid' },
          h('div', { class: 'wd' }, h('h3', { html: icon('clock') + 'Agora' }), this.clock, h('span', { class: 'sp' }), this.date),
          h('div', { class: 'wd' }, h('h3', { html: icon('sun') + 'Clima' }), this.temp, this.cond, h('span', { class: 'sp' }), cityBtn),
          h('div', { class: 'wd full' }, h('h3', { html: icon('history') + 'Foco' }), this.timer, h('span', { class: 'sp' }), h('div', { class: 'tool-row wd-act' }, this.timerBtn, h('button', { class: 'pill', text: '+5 min', on: { click: () => { this.left += 300; this.#paintTimer(); } } }), iconButton('reload', 'Zerar', () => { this.left = 1500; this.running = false; this.timerBtn.textContent = 'Iniciar'; this.#paintTimer(); }))),
          h('div', { class: 'wd w6' }, h('h3', { html: icon('calendar') + new Date().toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }) }), this.#calendar()),
          h('div', { class: 'wd w6' }, h('h3', { html: icon('cpu') + 'Sistema' }), this.sysdl)))),
      onClose: () => sys.updaters.delete(this.tick),
    });
    let acc = 1;
    this.tick = dt => { acc += dt; if (this.running) { this.left -= dt; if (this.left <= 0) { this.left = 0; this.running = false; this.timerBtn.textContent = 'Iniciar'; sys.toast('Tempo de foco encerrado', 'Faça uma pausa.', 'clock'); } } if (acc >= .5) { acc = 0; this.#paint(); } };
    sys.updaters.add(this.tick); this.#paint(); this.#weather();
  }
  #paintTimer() { this.timer.textContent = fmtTime(Math.ceil(this.left)); }
  #paint() {
    const d = new Date(), e = this.sys.hands.engine, seen = this.sys.hands.hands.filter(x => x.visible).length;
    this.clock.textContent = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    this.date.textContent = d.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
    this.#paintTimer();
    const rows = [['Quadros por segundo', Math.round(this.sys.fps)], ['Detecções por segundo', e.mode === 'off' ? 'desligado' : Math.round(e.stats.hz)], ['Tempo por detecção', e.mode === 'off' ? '-' : e.stats.ms.toFixed(0) + ' ms'], ['Processamento', e.mode === 'off' ? '-' : `${e.delegate}${e.mode === 'worker' ? ', em paralelo' : ''}`], ['Mãos à vista', seen], ['Posição na sala', this.#place()]];
    this.sysdl.replaceChildren(...rows.flatMap(([a, b]) => [h('dt', { text: a }), h('dd', { text: b })]));
  }
  #place() {
    const s = this.sys.space, i = s.info; if (!s.on) return s.room ? 'pausada, sala salva' : s.possible ? 'liga nos apps 3D' : 'sem sensor';
    return `${{ ok: 'ativa', init: 'começando', search: 'procurando', lost: 'perdida' }[s.state]}, ${Math.round(i.hz)}/s, ${Math.round(i.ms)} ms`;
  }
  #calendar() {
    const now = new Date(), y = now.getFullYear(), m = now.getMonth(), first = new Date(y, m, 1).getDay(), days = new Date(y, m + 1, 0).getDate();
    return h('div', { class: 'wd-cal' }, [...'DSTQQSS'].map(c => h('i', { text: c })), Array.from({ length: first }, () => h('span')), Array.from({ length: days }, (_, i) => h('b', { class: i + 1 === now.getDate() ? 'on' : '', text: i + 1 })));
  }
  async #weather() {
    const i = this.city, [name, la, lo] = CITIES[i]; this.cityBtn.textContent = name;
    try {
      const r = await (await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${la}&longitude=${lo}&current=temperature_2m,weather_code&timezone=auto`)).json();
      if (i !== this.city) return;
      this.temp.textContent = Math.round(r.current.temperature_2m) + '°'; this.cond.textContent = WEATHER(r.current.weather_code);
    } catch { this.temp.textContent = '--°'; this.cond.textContent = 'Sem conexão'; }
  }
}

/* ================================================================== 8. Configurações */

class Settings {
  constructor(sys) { this.sys = sys; }
  #height() {
    const { sys } = this, out = h('output'), show = () => { out.textContent = sys.settings.eyeHeight.toLocaleString('pt-BR', { minimumFractionDigits: 2 }) + ' m'; }, step = d => { sys.set('eyeHeight', Math.round(clamp(sys.settings.eyeHeight + d, .8, 2.1) * 100) / 100); show(); };
    show(); return h('div', { class: 'stepper' }, iconButton('minus', 'Diminuir altura', () => step(-.05)), out, iconButton('plus', 'Aumentar altura', () => step(.05)));
  }
  open() {
    const sys = this.sys, s = sys.settings;
    if (sys.wm.get('settings')) return sys.wm.open({ id: 'settings' });
    const row = (t, d, ctl) => h('div', { class: 'set-row' }, h('div', {}, t, d ? h('small', { text: d }) : null), ctl);
    const sl = (key, label, min, max) => slider({ label, min, max, value: s[key], onInput: v => { s[key] = v; if (key === 'volume') sys.sound.setVolume(v); if (key === 'ptBright') sys.video.style.setProperty('--pt-bright', v); if (key === 'smoothing') sys.gyro.smoothing = v; }, onChange: v => { sys.set(key, v); if (key === 'volume') sys.sound.play('click'); } }).el;
    this.mode = segmented([['mr', 'Passthrough'], ['vr', 'Sala virtual']], sys.state.mode, v => { if (sys.setMode(v) === false) this.mode.setValue(sys.state.mode); });
    sys.wm.open({
      id: 'settings', title: 'Configurações rápidas', size: p => (p ? { w: 580, h: 820 } : { w: 780, h: 560 }),
      content: h('div', { class: 'panel grow', style: { display: 'flex', 'flex-direction': 'column' } }, h('div', { class: 'win-head' }, h('h2', { text: 'Configurações rápidas' })),
        h('div', { class: 'set-body scroll', style: { flex: 1 } },
          row('Ambiente', null, this.mode),
          row('Modo VR Box', 'Duas imagens, para usar dentro de um óculos de lentes.', h('button', { class: 'pill', text: sys.box.on ? 'Ajustar' : 'Abrir', on: { click: () => sys.launch('vrbox') } })),
          row('Tema do sistema', 'Cores, barra, sons e brilho das mãos.', h('button', { class: 'pill', text: 'Escolher', on: { click: () => sys.launch('themes') } })),
          row('Céu da sala virtual', null, segmented([['sunset', 'Pôr do sol'], ['night', 'Noite']], s.theme, v => sys.set('theme', v))),
          row('Volume do sistema', null, sl('volume', 'Volume do sistema', 0, 1)),
          row('Brilho do passthrough', null, sl('ptBright', 'Brilho do passthrough', .3, 1.5)),
          row('Tutorial de gestos', 'Mostra os movimentos e ajusta a pinça à sua mão.', h('button', { class: 'pill', text: 'Abrir', on: { click: () => { sys.dock.hide(); sys.tour.run(); } } })),
          row('Clique por espera', 'Parar a mira num botão por um segundo também clica.', toggle(s.dwell, 'Clique por espera', v => sys.set('dwell', v))),
          row('Rastreamento de mãos', 'Desligue para economizar bateria.', toggle(s.hands, 'Rastreamento de mãos', v => sys.set('hands', v))),
          row('Alcance das mãos', 'Longe usa uma imagem maior e exige mais do celular.', segmented([['640', 'Normal'], ['960', 'Longe']], String(s.detail), v => sys.set('detail', +v))),
          row('Detector', 'Se as mãos falharem, experimente Compatível.', segmented([['auto', 'Auto'], ['main', 'GPU'], ['cpu', 'Compatível']], s.engine, v => sys.set('engine', v))),
          row('Suavização do olhar', 'Mais suave responde um pouco depois.', sl('smoothing', 'Suavização do olhar', 0, 1)),
          row('Ângulo da câmera', 'O escaneamento de sala mede sozinho. Ajuste só se algo escorregar ao girar.', sl('cameraFov', 'Ângulo da câmera', 50, 85)),
          row('Altura do celular até o chão', 'Em metros. Deixa os objetos em tamanho real.', this.#height()),
          row('Sala escaneada', 'Objetos 3D se apoiam nos móveis e somem atrás das paredes.', h('button', { class: 'pill', text: sys.space.room || sys.space.stored ? 'Ver ou refazer' : 'Escanear', on: { click: () => sys.launch('scan') } })),
          row('Qualidade gráfica', null, segmented([['auto', 'Auto'], ['0', 'Leve'], ['1', 'Média'], ['2', 'Alta']], s.quality, v => sys.set('quality', v))),
          row('Ocultar a barra ao abrir apps', 'Só com o celular deitado.', toggle(s.autoHide, 'Ocultar a barra ao abrir apps', v => sys.set('autoHide', v))),
          row('Bateria', 'A carga aparece quando o navegador a informa.', h('span', { text: sys.dock.level != null ? sys.dock.level + '%' : 'Indisponível' })))),
    });
  }
}

/* ================================================================== 9. Arena (Modo de Tiro VR) */

const MAG = 24, FIRE_GAP = .145, RELOAD_S = .78;
const CYAN = new THREE.Color(0x4fd8ff), HOT = new THREE.Color(0xff7a2a), RED = new THREE.Color(0xff3355), GOLD = new THREE.Color(0xffd66b);
const KINDS = {
  scout: { hp: 100, r: .23, score: 100, color: 0x39c8ff, near: 2.7 },
  striker: { hp: 70, r: .19, score: 150, color: 0xff5a3c, near: 0 },
  tank: { hp: 460, r: .36, score: 400, color: 0xb36bff, near: 3.2 },
  boss: { hp: 2600, r: .72, score: 3000, color: 0xff2f5e, near: 4.6 },
};
const LEVELS = { relax: { label: 'Leve', dmg: .5, rate: 1.5 }, normal: { label: 'Normal', dmg: 1, rate: 1 }, insane: { label: 'Insano', dmg: 1.5, rate: .62 } };
const POWERS = {
  heal: { label: 'REPARO +35', color: new THREE.Color(0x3ddc97) }, over: { label: 'DANO DUPLO', color: new THREE.Color(0xff9a3c) },
  slow: { label: 'TEMPO LENTO', color: new THREE.Color(0x8f7bff) }, nova: { label: 'NOVA', color: new THREE.Color(0xffffff) },
};
export const rand = (a, b) => a + Math.random() * (b - a);

/** Partículas em um único draw call, com posições atualizadas na CPU. */
export class Particles {
  constructor(scene, n = 640) {
    this.n = n; this.i = 0; this.hi = 0;
    this.p = new Float32Array(n * 3); this.v = new Float32Array(n * 3); this.c = new Float32Array(n * 3); this.a = new Float32Array(n * 2); this.life = new Float32Array(n * 2);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.p, 3).setUsage(THREE.DynamicDrawUsage)); g.setAttribute('aC', new THREE.BufferAttribute(this.c, 3).setUsage(THREE.DynamicDrawUsage)); g.setAttribute('aA', new THREE.BufferAttribute(this.a, 2).setUsage(THREE.DynamicDrawUsage));
    this.u = { uPx: { value: 1 } };
    this.mesh = new THREE.Points(g, new THREE.ShaderMaterial({
      uniforms: this.u, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: 'attribute vec3 aC; attribute vec2 aA; uniform float uPx; varying vec4 vC; void main(){ vec4 m = modelViewMatrix * vec4(position, 1.); vC = vec4(aC, aA.x); gl_PointSize = aA.x > 0. ? clamp(aA.y * uPx / -m.z, 1., 90.) : 0.; gl_Position = projectionMatrix * m; }',
      fragmentShader: 'varying vec4 vC; void main(){ float d = length(gl_PointCoord - .5) * 2.; float g = pow(max(0., 1. - d), 1.7); gl_FragColor = vec4(mix(vC.rgb, vec3(1.), g * .6), g * vC.a); }',
    }));
    this.mesh.frustumCulled = false; scene.add(this.mesh);
  }
  burst(at, color, count, speed, size, life, dir) {
    for (let k = 0; k < count; k++) {
      const i = this.i; this.i = (i + 1) % this.n;
      const a = Math.random() * 6.283, z = rand(-1, 1), r = Math.sqrt(1 - z * z), s = speed * rand(.25, 1);
      this.p.set([at.x, at.y, at.z], i * 3);
      this.v.set([Math.cos(a) * r * s + (dir ? dir.x * speed : 0), z * s + (dir ? dir.y * speed : 0), Math.sin(a) * r * s + (dir ? dir.z * speed : 0)], i * 3);
      this.c.set([color.r, color.g, color.b], i * 3); this.a[i * 2 + 1] = size * rand(.5, 1.3);
      this.life[i * 2] = this.life[i * 2 + 1] = life * rand(.5, 1.1);
    }
  }
  update(dt) {
    const { p, v, a, life, n } = this, drag = Math.exp(-2.4 * dt);
    for (let i = 0; i < n; i++) {
      if (life[i * 2] <= 0) { a[i * 2] = 0; continue; }
      life[i * 2] -= dt; const o = i * 3;
      v[o] *= drag; v[o + 1] = v[o + 1] * drag - 1.7 * dt; v[o + 2] *= drag;
      p[o] += v[o] * dt; p[o + 1] += v[o + 1] * dt; p[o + 2] += v[o + 2] * dt; if (p[o + 1] < .01 && v[o + 1] < 0) { p[o + 1] = .01; v[o + 1] *= -.4; }
      a[i * 2] = Math.max(0, life[i * 2] / life[i * 2 + 1]);
    }
    const at = this.mesh.geometry.attributes; at.position.needsUpdate = at.aC.needsUpdate = at.aA.needsUpdate = true;
  }
}

/** Pistola de plasma presa à mão. O cano aponta para -Z. */
class Gun {
  constructor(camera, side) {
    this.side = side; this.sign = side === 'left' ? -1 : 1;
    this.ammo = MAG; this.recoil = 0; this.reload = 0; this.cool = 0; this.heldFor = 0; this.wasDown = false; this.on = 0; this.alpha = 0;
    const metal = new THREE.MeshStandardMaterial({ color: 0x59647a, roughness: .32, metalness: .85 }), dark = new THREE.MeshStandardMaterial({ color: 0x141a26, roughness: .5, metalness: .6 });
    const glow = this.glow = new THREE.MeshBasicMaterial({ color: 0x6fe6ff });
    const box = (w, hh, d, x, y, z, rx = 0) => new THREE.BoxGeometry(w, hh, d).rotateX(rx).translate(x, y, z);
    const mesh = (geos, m) => { const o = new THREE.Mesh(geos.length > 1 ? merge(geos) : geos[0], m); o.frustumCulled = false; return o; };
    this.root = new THREE.Group(); this.body = new THREE.Group(); this.root.add(this.body);
    this.body.add(mesh([box(.030, .040, .150, 0, 0, -.045), box(.034, .016, .060, 0, -.018, -.095), box(.012, .030, .008, 0, -.036, -.022), box(.012, .006, .040, 0, -.050, -.006)], dark));
    this.body.add(mesh([box(.030, .098, .044, 0, -.062, .030, .26), box(.035, .012, .050, 0, -.108, .043, .26)], dark));
    this.body.add(mesh([box(.018, .070, .003, 0, -.056, .0535, .26), box(.0312, .060, .024, 0, -.062, .032, .26)], metal));      // apoio da palma
    this.slide = new THREE.Group();
    this.slide.add(mesh([box(.029, .030, .185, 0, .034, -.052), box(.022, .010, .150, 0, .053, -.050), box(.004, .010, .006, 0, .062, -.128), box(.016, .010, .006, 0, .062, .024)], metal));
    this.slide.add(mesh([box(.0305, .004, .120, 0, .034, -.060), box(.012, .003, .070, 0, .0585, -.050),
      box(.0035, .0045, .002, -.0052, .0625, .028), box(.0035, .0045, .002, .0052, .0625, .028), box(.017, .0028, .002, 0, .042, .041), box(.017, .0028, .002, 0, .027, .041)], glow));     // mira e luzes traseiras
    this.body.add(this.slide);
    this.body.add(mesh([new THREE.CylinderGeometry(.0085, .0095, .055, 14).rotateX(Math.PI / 2).translate(0, .034, -.165)], metal));
    this.body.add(mesh([new THREE.TorusGeometry(.0115, .0022, 8, 20).translate(0, .034, -.182), new THREE.TorusGeometry(.0125, .0018, 8, 20).translate(0, .034, -.160)], glow));
    this.mag = mesh([box(.020, .088, .030, 0, -.064, .030, .26), box(.0215, .060, .006, 0, -.058, .016, .26)], glow.clone()); this.body.add(this.mag);
    this.muzzle = new THREE.Object3D(); this.muzzle.position.set(0, .034, -.20); this.body.add(this.muzzle);
    this.flash = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0x9fefff, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0 }));
    this.muzzle.add(this.flash);
    this.pos = new THREE.Vector3(.14 * this.sign, -.15, -.42); this.root.position.copy(this.pos);
    camera.add(this.root);
    this.root.visible = false;
  }
  startReload(sound) { if (this.reload > 0 || this.ammo === MAG) return false; this.reload = RELOAD_S; sound.play('reload'); return true; }
  animate(dt) {
    this.cool -= dt; this.recoil *= Math.exp(-15 * dt);
    this.flash.material.opacity *= Math.exp(-34 * dt);
    let tilt = 0, magY = 0, back = this.recoil;
    if (this.reload > 0) {
      this.reload -= dt;
      const k = 1 - Math.max(0, this.reload) / RELOAD_S;             // 0–.45 sai o carregador, .45–.6 entra outro, .75 bate o ferrolho
      tilt = Math.sin(Math.min(1, k * 1.15) * Math.PI) * .75;
      magY = k < .45 ? -(k / .45) * .26 : k < .6 ? -(1 - (k - .45) / .15) * .16 : 0;
      this.mag.visible = k < .4 || k > .45;
      back = Math.max(back, k > .55 && k < .86 ? 1 : 0);
      if (this.reload <= 0) { this.ammo = MAG; this.mag.visible = true; }
    }
    this.slide.position.z = back * .042;
    this.mag.position.y = magY;
    this.body.position.z = this.recoil * .045; this.body.rotation.set(this.recoil * .24, 0, tilt * this.sign);
    this.mag.material.color.setHex(this.ammo > 6 ? 0x6fe6ff : 0xff5a4a);
  }
  dispose() { this.root.removeFromParent(); this.root.traverse(o => { if (!o.isSprite) o.geometry?.dispose(); o.material?.dispose(); }); }
}

export const merge = geos => {
  // Junta geometrias simples (posição e normal) sem depender de índices iguais.
  const parts = geos.map(g => (g.index ? g.toNonIndexed() : g)), n = parts.reduce((s, g) => s + g.attributes.position.count, 0);
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3); let o = 0;
  for (const g of parts) { pos.set(g.attributes.position.array, o); nor.set(g.attributes.normal.array, o); o += g.attributes.position.array.length; }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  return out;
};
export function canvasTexture(draw, size = 128) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  draw(c.getContext('2d'), size); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
let _glow, _ret;
export const glowTexture = () => _glow ??= canvasTexture((g, s) => { const r = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2); r.addColorStop(0, '#fff'); r.addColorStop(.25, 'rgba(255,255,255,.75)'); r.addColorStop(.6, 'rgba(255,255,255,.16)'); r.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = r; g.fillRect(0, 0, s, s); });
const reticleTexture = () => _ret ??= canvasTexture((g, s) => {
  g.translate(s / 2, s / 2); g.strokeStyle = g.fillStyle = '#fff'; g.lineCap = 'round'; g.shadowColor = '#fff'; g.shadowBlur = 5;
  for (let i = 0; i < 4; i++) { g.save(); g.rotate(i * Math.PI / 2); g.lineWidth = 5; g.beginPath(); g.arc(0, 0, 40, .3, Math.PI / 2 - .3); g.stroke(); g.lineWidth = 4; g.beginPath(); g.moveTo(26, 0); g.lineTo(54, 0); g.stroke(); g.restore(); }
  g.beginPath(); g.arc(0, 0, 5, 0, 7); g.fill();
});

class Arena {
  constructor(sys) { this.sys = sys; this.level = store.get('arena.level', 'normal'); this.best = store.get('arena.best', 0); }

  /* ---- telas ---- */
  open() {
    const sys = this.sys;
    if (sys.arena) return;
    sys.arena = this; sys.state.game = true;
    sys.setTheater(null); sys.keyboard.close(); sys.apps.questub.yt?.pauseVideo?.();
    this.prevWorld = sys.worldApp; sys.worldApp = this;
    document.getElementById('spatial').style.visibility = 'hidden'; document.getElementById('hud').classList.add('gaming');
    this.#build(); sys.space.acquire('arena'); sys.space.castShadows(true);
    this.tick = (dt, now) => this.#update(dt, now); sys.updaters.add(this.tick);
    this.state = 'menu'; this.#menu();
  }
  #sheet(card) { this.sheet?.close(); this.sheet = card ? openSheet(card) : null; }
  #menu() {
    const sys = this.sys;
    const mode = segmented([['mr', 'Na sua sala'], ['vr', 'Sala virtual']], sys.state.mode, v => { if (sys.setMode(v) === false) mode.setValue(sys.state.mode); });
    const tip = (t, b) => h('div', {}, h('b', { text: t }), b);
    this.#sheet(h('div', { class: 'sheet-card arena-card', role: 'dialog', 'aria-label': 'Cyber Arena' },
      h('header', {}, h('span', { class: 'app-ic g-violet', html: art('arena') }), h('h2', { text: 'Cyber Arena' }), this.best ? h('span', { class: 'arena-best', text: `Recorde ${this.best.toLocaleString('pt-BR')}` }) : null, iconButton('close', 'Sair', () => this.exit())),
      h('div', { class: 'arena-tips' }, tip('Atirar', 'Pince rápido ou faça arminha e abaixe o polegar. Segure para rajada.'), tip('Recarregar', 'Incline a mão para baixo ou encoste a outra mão na arma.'), tip('Na sua sala', this.sys.space.room || this.sys.space.stored ? 'Eles saem das suas paredes. Ande, desvie e use os móveis como escudo.' : 'Ande e desvie dos tiros. Com a sala escaneada, eles saem das paredes.')),
      h('div', { class: 'arena-opts' }, mode, segmented(Object.entries(LEVELS).map(([k, v]) => [k, v.label]), this.level, v => { this.level = v; store.set('arena.level', v); })),
      h('button', { class: 'btn primary big', text: 'Jogar', on: { click: () => this.start() } })));
  }
  async start() {
    this.#sheet(null); this.#clearWorld();
    const { space } = this.sys;
    if (space.recall) { this.state = 'wait'; this.hud.hidden = false; this.banner('Olhe em volta', 'Reconhecendo a sua sala'); }
    if (space.on && space.state !== 'ok') { await space.settled(); if (this.state === 'off') return; }
    Object.assign(this, { state: 'playing', score: 0, wave: 0, combo: 0, comboT: 0, maxCombo: 0, hp: 100, shots: 0, hits: 0, heads: 0, kills: 0, queue: [], spawnT: 0, breakT: 1.2, buffs: { over: 0, slow: 0 }, shake: 0, hurt: 0, touch: null, aimAt: null });
    for (const g of Object.values(this.guns)) { g.ammo = MAG; g.reload = 0; }
    this.sys.state.gameCapture = true; this.hud.hidden = false;
    this.sys.recenter(true); this.front = this.sys.front || 0; this.sys.sound.startMusic(); this.sys.sound.setMusicLevel(1);
    this.#paint();
  }
  pause() {
    if (this.state !== 'playing') { if (this.state === 'paused') this.resume(); return; }
    this.state = 'paused'; this.sys.state.gameCapture = false; this.sys.sound.stopMusic();
    this.#sheet(h('div', { class: 'sheet-card arena-card', role: 'dialog', 'aria-label': 'Jogo pausado' }, h('header', {}, h('h2', { text: 'Pausado' })),
      h('button', { class: 'btn primary big', text: 'Continuar', on: { click: () => this.resume() } }),
      h('div', { class: 'sheet-row' }, h('button', { class: 'btn', html: icon('recenter'), on: { click: () => { this.sys.recenter(); this.front = this.sys.front || 0; } } }, 'Recentrar'), h('button', { class: 'btn', html: icon('vr'), on: { click: () => this.sys.toggleMode() } }, 'Trocar ambiente')),
      h('div', { class: 'sheet-row' }, h('button', { class: 'btn danger', text: 'Sair do jogo', on: { click: () => this.exit() } }))));
  }
  resume() { this.#sheet(null); this.state = 'playing'; this.sys.state.gameCapture = true; this.sys.sound.startMusic(); this.sys.sound.setMusicLevel(Math.min(5, this.wave)); }
  #over() {
    this.state = 'over'; this.sys.state.gameCapture = false; this.sys.sound.stopMusic(); this.sys.sound.play('over');
    const record = this.score > this.best; if (record) { this.best = this.score; store.set('arena.best', this.best); }
    const stat = (v, l) => h('div', {}, h('b', { text: v }), l);
    setTimeout(() => this.state === 'over' && this.#sheet(h('div', { class: 'sheet-card arena-card', role: 'dialog', 'aria-label': 'Fim de jogo' },
      h('header', {}, h('h2', { text: record ? 'Novo recorde' : 'Fim de jogo' })),
      h('div', { class: 'arena-stats' }, stat(this.score.toLocaleString('pt-BR'), 'Pontos'), stat(this.wave, 'Onda'), stat(this.shots ? Math.round(this.hits / this.shots * 100) + '%' : '0%', 'Precisão'), stat(this.heads, 'Headshots')),
      h('button', { class: 'btn primary big', text: 'Jogar de novo', on: { click: () => this.start() } }),
      h('div', { class: 'sheet-row' }, h('button', { class: 'btn', text: 'Sair', on: { click: () => this.exit() } })))), 900);
  }
  exit() {
    const sys = this.sys;
    this.state = 'off'; this.#sheet(null); sys.sound.stopMusic();
    sys.updaters.delete(this.tick); sys.arena = null; sys.state.game = sys.state.gameCapture = false;
    sys.worldApp = this.prevWorld || null;
    sys.space.castShadows(false); sys.space.release('arena');
    this.#clearWorld(); for (const g of Object.values(this.guns)) g.dispose();
    sys.scene.remove(this.root); this.root.traverse(o => { if (!o.isSprite) o.geometry?.dispose(); o.material?.dispose?.(); });
    this.hud.hidden = true; this.hud.replaceChildren();
    document.getElementById('spatial').style.visibility = ''; document.getElementById('hud').classList.remove('gaming');
    sys.dock.summon(); sys.sound.play('close');
  }

  /* ---- montagem ---- */
  #build() {
    const { sys } = this;
    this.root = new THREE.Group(); sys.scene.add(this.root);
    this.enemies = []; this.bullets = []; this.drops = []; this.portals = []; this.bolts = []; this.rings = []; this.marks = []; this.holes = []; this.dusts = [];
    this.guns = { right: new Gun(sys.camera, 'right'), left: new Gun(sys.camera, 'left') };
    this.fx = new Particles(this.root);
    this.light = new THREE.PointLight(0x7fe3ff, 0, 7, 1.6); this.root.add(this.light);
    this.geo = {
      sphere: new THREE.SphereGeometry(1, 24, 16), bolt: new THREE.CylinderGeometry(1, 1, 1, 6).rotateX(Math.PI / 2), quad: new THREE.PlaneGeometry(1, 1), gem: new THREE.OctahedronGeometry(.12, 0),
      hull: merge([new THREE.SphereGeometry(.92, 20, 12).scale(1, .62, .9).translate(0, -.25, 0), new THREE.BoxGeometry(.34, .16, .9).translate(-1.02, -.2, 0), new THREE.BoxGeometry(.34, .16, .9).translate(1.02, -.2, 0), new THREE.CylinderGeometry(.13, .17, .8, 10).rotateX(Math.PI / 2).translate(-1.02, -.36, .42), new THREE.CylinderGeometry(.13, .17, .8, 10).rotateX(Math.PI / 2).translate(1.02, -.36, .42)]),
      head: merge([new THREE.SphereGeometry(.44, 20, 14).translate(0, .5, .05), new THREE.CylinderGeometry(.2, .3, .3, 12).translate(0, .16, 0)]),
      eye: merge([new THREE.CapsuleGeometry(.105, .3, 4, 10).rotateZ(Math.PI / 2).translate(0, .52, .42)]),
      trim: merge([new THREE.TorusGeometry(.93, .035, 6, 40).rotateX(Math.PI / 2).translate(0, -.22, 0), new THREE.CylinderGeometry(.1, .1, .03, 12).rotateX(Math.PI / 2).translate(-1.02, -.36, .84), new THREE.CylinderGeometry(.1, .1, .03, 12).rotateX(Math.PI / 2).translate(1.02, -.36, .84)]),
      spike: merge([0, 1, 2, 3, 4, 5].map(i => new THREE.ConeGeometry(.2, .9, 5).translate(0, 1.05, 0).rotateZ(i / 6 * Math.PI * 2))),
      plate: merge([0, 1, 2, 3, 4, 5].map(i => new THREE.BoxGeometry(.72, .5, .09).translate(0, 0, 1.55).rotateY(i / 6 * Math.PI * 2))),
    };
    this.laser = {};
    for (const s of ['right', 'left']) {
      const beam = new THREE.Mesh(this.geo.bolt, new THREE.MeshBasicMaterial({ color: 0x5fe0ff, transparent: true, opacity: .34, blending: THREE.AdditiveBlending, depthWrite: false }));
      const ret = new THREE.Sprite(new THREE.SpriteMaterial({ map: reticleTexture(), color: 0x9ff2ff, transparent: true, depthTest: false, depthWrite: false }));
      beam.frustumCulled = false; ret.renderOrder = 20; beam.visible = ret.visible = false; this.root.add(beam, ret);
      this.laser[s] = { beam, ret, spin: 0 };
    }
    const debris = this.debris = new THREE.InstancedMesh(new THREE.TetrahedronGeometry(.042), new THREE.MeshStandardMaterial({ color: 0x8a97b3, roughness: .35, metalness: .7 }), 70);
    debris.frustumCulled = false; debris.count = 70; this.root.add(debris);
    this.shards = Array.from({ length: 70 }, () => ({ p: new THREE.Vector3(0, -50, 0), v: new THREE.Vector3(), r: new THREE.Euler(), w: new THREE.Vector3(), t: 0 })); this.shard = 0;
    const bricks = this.bricks = new THREE.InstancedMesh(new THREE.BoxGeometry(.13, .058, .068), new THREE.MeshStandardMaterial({ color: 0xa9573c, roughness: .95 }), 64); bricks.frustumCulled = false; bricks.castShadow = true; this.root.add(bricks);
    this.brickList = Array.from({ length: 64 }, () => ({ p: new THREE.Vector3(0, -50, 0), v: new THREE.Vector3(), r: new THREE.Euler(), w: new THREE.Vector3(), t: 0, k: 1 })); this.brick = 0;
    this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._s = new THREE.Vector3(); this._a = new THREE.Vector3(); this._b = new THREE.Vector3(); this._ray = new THREE.Ray();
    this.#hud();
    // Compila os materiais agora para o primeiro inimigo não travar a imagem.
    const warm = this.#model('scout'); this.root.add(warm.group); sys.renderer.compile(sys.scene, sys.camera); this.root.remove(warm.group);
  }
  #hud() {
    this.hud = document.getElementById('arena-hud');
    const d = (c, ...k) => h('div', { class: c }, ...k);
    this.el = { bar: h('i'), hp: h('span'), kills: h('span'), wave: d('ah-wave'), score: d('ah-score'), combo: d('ah-combo'), ammo: d('ah-ammo'), buffs: d('bl'), hurt: d('ah-hurt'), banner: d('ah-banner') };
    this.el.barBox = d('ah-bar', this.el.bar);
    const ammo = h('button', { class: 'br', 'aria-label': 'Recarregar', on: { pointerdown: e => { e.stopPropagation(); this.reload(); } } }, this.el.ammo);
    this.nums = Array.from({ length: 16 }, () => { const e = d('ah-dmg'); e.style.opacity = 0; return { e, t: 0, x: 0, y: 0 }; }); this.num = 0;
    this.arrows = Array.from({ length: 8 }, () => { const e = d('ah-arrow'); e.style.opacity = 0; return e; });
    this.hud.replaceChildren(this.el.hurt, ...this.arrows, ...this.nums.map(n => n.e), d('tl', this.el.barBox, d('ah-label', this.el.hp, this.el.kills)), d('tc', this.el.wave),
      d('tr', d('', this.el.score, this.el.combo), iconButton('pause', 'Pausar', () => this.pause())), ammo, this.el.buffs, this.el.banner);
    this.hud.hidden = true;
  }
  #paint() {
    const e = this.el, g = this.guns, hands = this.sys.hands.hands.filter(x => x.visible);
    e.bar.style.width = this.hp + '%'; e.barBox.classList.toggle('low', this.hp <= 30); e.hp.textContent = `ESCUDO ${Math.ceil(this.hp)}`; e.kills.textContent = `${this.kills} abates`;
    e.wave.textContent = this.wave ? `ONDA ${this.wave}  •  ${this.enemies.length + this.queue.length} restantes` : '';
    e.score.textContent = this.score.toLocaleString('pt-BR');
    e.combo.textContent = this.combo > 1 ? `x${this.mult} COMBO ${this.combo}` : ''; e.combo.style.opacity = clamp(this.comboT, 0, 1);
    const show = hands.length === 2 ? [g.left, g.right] : [hands[0] ? g[hands[0].side] : g.right];
    e.ammo.innerHTML = show.map(x => (x.reload > 0 ? '--' : x.ammo)).join(' <small>|</small> ') + ` <small>/ ${MAG}</small>`;
    e.ammo.classList.toggle('low', show.some(x => x.ammo <= 6));
    const active = Object.entries(this.buffs).filter(([, t]) => t > 0), key = active.map(([k, t]) => k + Math.ceil(t)).join();
    if (key !== this.buffKey) { this.buffKey = key; e.buffs.replaceChildren(...active.map(([k, t]) => h('div', { class: 'ah-buff', text: `${POWERS[k].label} ${Math.ceil(t)}s` }))); }
  }
  get mult() { return Math.min(5, 1 + Math.floor(this.combo / 4)); }
  banner(text, sub = '') { const b = this.el.banner; b.textContent = text; if (sub) b.append(h('small', { text: sub })); b.classList.remove('go'); void b.offsetWidth; b.classList.add('go'); }
  #number(world, text, cls = '') {
    const s = this.sys.project(world); if (!s.front) return;
    const n = this.nums[this.num++ % this.nums.length];
    const q = this.sys.toHud(s.x, s.y); n.t = 1; n.x = q.x + rand(-14, 14); n.y = q.y - 20; n.e.textContent = text; n.e.className = 'ah-dmg ' + cls; n.big = cls === 'head';
  }

  /* ---- entrada ---- */
  handEvents(hand, events) { for (const ev of events) if (ev === 'reload' && this.state === 'playing') this.reload(hand.side); }
  reload(side) {
    if (this.state !== 'playing') return;
    const vis = this.sys.hands.hands.filter(x => x.visible).map(x => x.side), list = side ? [side] : vis.length ? vis : ['right'];
    for (const s of list) this.guns[s].startReload(this.sys.sound);
  }
  hover() { return null; }
  down(p) { if (this.state === 'playing' && p.source === 'touch') { this.touch = p; this.touchT = 1; } return true; }
  move() { /* a mira lê this.touch a cada quadro */ }
  up(p) { if (this.touch === p) { this.aimAt = { x: p.x, y: p.y, t: .7 }; this.touch = null; } }
  mouse(x, y) { this.aimAt = { x, y, t: 1e9 }; }

  /* ---- inimigos ---- */
  #model(type) {
    const k = KINDS[type], g = this.geo, group = new THREE.Group(), body = new THREE.MeshStandardMaterial({ color: type === 'boss' ? 0x2a1622 : 0x2b3448, roughness: .34, metalness: .75, emissive: k.color, emissiveIntensity: 0 });
    const glow = new THREE.MeshBasicMaterial({ color: k.color }), eye = new THREE.MeshBasicMaterial({ color: 0xffffff }), add = (geo, m) => { const o = new THREE.Mesh(geo, m); group.add(o); return o; };
    add(g.hull, body).castShadow = true; add(g.head, body).castShadow = true; add(g.trim, glow); const e = add(g.eye, eye);
    let spin = null;
    if (type === 'striker') spin = add(g.spike, body);
    if (type === 'tank' || type === 'boss') spin = add(g.plate, new THREE.MeshStandardMaterial({ color: k.color, roughness: .2, metalness: .3, transparent: true, opacity: .5, emissive: k.color, emissiveIntensity: .5 }));
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: k.color, blending: THREE.AdditiveBlending, transparent: true, opacity: .34, depthWrite: false })); halo.scale.setScalar(4); group.add(halo);
    return { group, body, glow, eye: e, spin };
  }
  #spawn(type, near) {
    const k = KINDS[type], mr = this.sys.state.mode === 'mr', w = this.wave;
    const eye = this.sys.camera.position, { space } = this.sys, spread = clamp(.42 + w * .11, .42, 1.75), from = near ? Math.atan2(eye.x - near.pos.x, eye.z - near.pos.z) : this.front || 0;
    // Com a sala escaneada, procura uma direção com espaço; o portal se abre na própria parede.
    let best = null;
    for (let i = 0; i < 9; i++) {
      const yaw = from + (near ? rand(-.5, .5) : rand(-1, 1) * (type === 'boss' ? .1 : spread) * (1 + i * .12)), pitch = rand(-.06, .3), want = (mr ? rand(3.3, 4.4) : rand(5, 7.5)) + (type === 'boss' ? 1.6 : 0);
      const dir = this.#at(yaw, pitch, 1, new THREE.Vector3()).sub(eye), hit = space.wall({ origin: eye, direction: dir }, 9), wall = hit ? hit.d : space.raycast({ origin: eye, direction: dir }, 9), dist = Math.min(want, wall - k.r - .3);
      if (!best || dist > best.dist) best = { dir, wall, dist, n: hit?.n }; if (dist > want * .72) break;
    }
    const dist = Math.max(.9, best.dist), home = eye.clone().addScaledVector(best.dir, dist); home.y = clamp(home.y, .5 + k.r, (space.room?.ceilingY || 9) - .25 - k.r);
    const gate = best.wall < 9 ? eye.clone().addScaledVector(best.dir, best.wall - .05) : home, normal = best.wall < 9 ? best.n || space.volume.normal(gate.x, gate.y, gate.z, new THREE.Vector3()) : null;
    const m = this.#model(type), hp = k.hp * (1 + (w - 1) * .06);
    m.group.position.copy(gate); m.group.scale.setScalar(.001); m.group.visible = false; this.root.add(m.group);
    this.enemies.push({ type, k, ...m, hp, max: hp, home, born: 0, delay: .55, t: rand(0, 9), fire: rand(1.4, 3), burst: 0, burstT: 0, flash: 0, speed: rand(.8, 1.2), pos: m.group.position, sees: true, look: 0, dead: false });
    // Na sala de verdade, o robô arromba a parede; no mundo virtual, abre um portal.
    if (mr) this.#breach(gate, k.color, k.r, normal); else { this.#portal(gate, k.color, k.r, normal); this.sys.sound.play('portal', { pan: this.#pan(gate) }); }
  }
  /** Sem parede entre os dois pontos? */
  #clear(a, b) { const d = this._c ??= new THREE.Vector3(); d.copy(b).sub(a); const l = d.length(); return this.sys.space.raycast({ origin: a, direction: d.divideScalar(l || 1) }, l) > l - .3; }
  /** Afasta da parede quem chegou perto demais dela. */
  #keepOut(p, dt) { const { space } = this.sys, v = space.inside(p); if (v < .95) p.addScaledVector(space.volume.normal(p.x, p.y, p.z, this._n ??= new THREE.Vector3()), (1 - v) * dt * 3); }
  #at(yaw, pitch, dist, out) { const c = Math.cos(pitch), e = this.sys.camera.position; return out.set(e.x - Math.sin(yaw) * c * dist, e.y + Math.sin(pitch) * dist, e.z - Math.cos(yaw) * c * dist); }
  #pan(v) { const s = this.sys.project(v); return clamp(s.cx / 3, -1, 1); }
  #portal(pos, color, r, normal) {
    const m = new THREE.Mesh(this.geo.quad, new THREE.ShaderMaterial({
      uniforms: { uT: { value: 0 }, uC: { value: new THREE.Color(color) } }, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      fragmentShader: /* glsl */`varying vec2 vUv; uniform float uT; uniform vec3 uC; void main(){
        vec2 p = (vUv - .5) * 2.; float d = length(p), a = atan(p.y, p.x), open = smoothstep(0., .22, uT) * smoothstep(1., .72, uT);
        float R = .74 * open + .001, wob = sin(a * 5. + uT * 26.) * .025 + sin(a * 9. - uT * 34.) * .015;
        float hole = smoothstep(R + .02, R - .05, d + wob), rim = smoothstep(.11, .0, abs(d + wob - R)), halo = smoothstep(R + .30, R, d) * (1. - hole);
        float sw = .5 + .5 * sin(a * 3. + d * 16. - uT * 30.);
        vec3 c = mix(uC * .16 + uC * sw * .45 * d, uC * 1.3 + .25, rim); c = mix(c, uC, halo);
        gl_FragColor = vec4(c, max(max(hole * .93, rim), halo * .55) * step(.01, open)); }`,
    }));
    m.position.copy(pos); if (normal) { m.position.addScaledVector(normal, .06); m.lookAt(this._a.copy(m.position).add(normal)); } else m.lookAt(this.sys.camera.position); m.scale.setScalar(r * 7); m.renderOrder = -1; this.root.add(m); this.portals.push({ m, t: 0 });
  }
  /** Buraco na parede: racha, estoura, mostra a espessura e o espaço do outro lado, e depois se fecha. Sem parede, é um rasgo no ar. */
  #breach(pos, color, r, normal) {
    const m = new THREE.Mesh(this.geo.quad, new THREE.ShaderMaterial({
      uniforms: { uO: { value: 0 }, uK: { value: 0 }, uG: { value: 1 }, uW: { value: normal ? .15 : .02 }, uS: { value: new THREE.Vector2(rand(0, 40), rand(0, 40)) }, uC: { value: new THREE.Color(color) }, uTime: { value: 0 } }, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: 'varying vec3 vP, vC, vW; void main(){ vP = position * 2.; vC = (inverse(modelMatrix) * vec4(cameraPosition, 1.)).xyz * 2.; vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz - cameraPosition; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: /* glsl */`varying vec3 vP, vC, vW; uniform float uO, uK, uG, uW, uTime; uniform vec2 uS; uniform vec3 uC;
        float h(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
        float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
        float h3(vec3 p) { p = fract(p * .3183 + .1); p *= 17.; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
        float R(vec2 p) { vec2 d = normalize(p + 1e-5); return uO * (.40 + .34 * n(d * 2.4 + uS) + .20 * n(d * 7. + uS)); }
        void main() {
          vec2 p = vP.xy; float r = length(p), e = R(p) - r; vec3 v = normalize(vP - vC), D = normalize(vW), c = vec3(0.); float a = 0.;
          if (e > 0.) {
            float deep = -1.; vec2 q = p; for (int i = 1; i <= 7; i++) { float z = uW * float(i) / 7.; q = p + v.xy / max(.08, abs(v.z)) * z; if (R(q) < length(q)) { deep = z / uW; break; } }
            if (deep >= 0.) { vec2 b = vec2(atan(q.y, q.x) * 5., deep * 2.); float k = h(floor(b * vec2(1., 1.) + vec2(floor(b.y) * .5, 0.))); c = mix(vec3(.42, .20, .14), vec3(.62, .34, .24), k) * (.55 + .5 * n(q * 24.)); c = mix(c, vec3(.55, .52, .48), smoothstep(.42, .5, abs(fract(b.y) - .5))); c *= 1. - deep * .55; c += uC * deep * .55; }
            else { vec3 g = D * 70.; float s = h3(floor(g)); c = vec3(.010, .012, .035) + smoothstep(.4, .0, length(fract(g) - .5)) * step(.975, s) * (.5 + .8 * fract(s * 91.)); g = D * 34.; s = h3(floor(g)); c += smoothstep(.3, .0, length(fract(g) - .5)) * step(.985, s) * vec3(.8, .9, 1.);
              float w = n(D.xy * 5. + D.z * 3. + uTime * .05); c += uC * pow(w, 2.5) * .55 + vec3(.20, .08, .34) * n(D.yz * 4. + 9.) * .5; float sw = pow(max(0., 1. - r / max(uO * .5, .01)), 2.); c += uC * sw * .5 * uG; }
            c += (uC + .35) * smoothstep(.05, .0, e) * (.25 + uG); a = 1.;
          } else {
            float A = atan(p.y, p.x), cr = 0.; for (int i = 0; i < 9; i++) { float f = float(i), t = f / 9. * 6.2832 + h(vec2(f, uS.x)) * .5, L = (.45 + .55 * h(vec2(f, uS.y))) * uK; float d = A - t - (n(vec2(r * 7., f * 3. + uS.x)) - .5) * .55; d = atan(sin(d), cos(d)); cr = max(cr, smoothstep(.013, .003, abs(d) * r) * smoothstep(L, L * .75, r)); }
            float dust = smoothstep(.20, 0., -e) * step(.01, uO); c = mix(vec3(.05, .035, .03), uC * 1.4, uG * .75); a = max(cr * .92, dust * .38); c = mix(c, uC, dust * (1. - cr) * uG);
          }
          gl_FragColor = vec4(c, a * smoothstep(1., .9, r)); }`,
    }));
    m.position.copy(pos); if (normal) { m.position.addScaledVector(normal, .045); m.lookAt(this._a.copy(m.position).add(normal)); } else m.lookAt(this.sys.camera.position); m.scale.setScalar(clamp(r * 6.2, 1.1, 3.2)); m.renderOrder = -1; this.root.add(m);
    this.holes.push({ m, t: 0, end: rand(7, 9), n: normal ? normal.clone() : m.getWorldDirection(new THREE.Vector3()), r, solid: !!normal, open: false }); const open = this.holes.filter(o => o.t < o.end); if (open.length > 5) open[0].end = open[0].t;
    this.sys.sound.play('hit', { pan: this.#pan(pos) });
  }
  #burstWall(o) {
    const at = o.m.position, R = o.m.scale.x * .26, side = this._a.set(o.n.z, 0, -o.n.x).normalize(), pan = this.#pan(at); this.sys.sound.play('crumble', { pan }); this.shake = Math.min(1.4, this.shake + .55); this.fx.burst(at, o.m.material.uniforms.uC.value, 26, 2.2, 50, .6, o.n);
    if (!o.solid) return;
    for (let i = 0; i < 16; i++) { const b = this.brickList[this.brick++ % this.brickList.length], a = rand(0, 6.28), q = Math.sqrt(Math.random()) * R; b.p.copy(at).addScaledVector(side, Math.cos(a) * q); b.p.y += Math.sin(a) * q; b.v.copy(o.n).multiplyScalar(rand(.9, 3.4)).addScaledVector(side, Math.cos(a) * rand(.2, 1.3)); b.v.y += rand(-.2, 1.7); b.w.set(rand(-9, 9), rand(-9, 9), rand(-9, 9)); b.r.set(rand(0, 6), rand(0, 6), rand(0, 6)); b.k = rand(.45, 1.25); b.t = rand(3, 5); }
    for (let i = 0; i < 5; i++) { const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0xa79a8e, transparent: true, opacity: 0, depthWrite: false })); s.position.copy(at).addScaledVector(side, rand(-R, R)); s.position.y += rand(-R, R); this.root.add(s); this.dusts.push({ m: s, t: 0, v: o.n.clone().multiplyScalar(rand(.25, .7)).setY(rand(-.1, .25)), s: rand(.7, 1.3) }); }
  }
  #holes(dt) {
    for (const o of this.holes) {
      o.t += dt; const U = o.m.material.uniforms, k = clamp((o.t - .26) / .22, 0, 1), shut = clamp((o.t - o.end) / .7, 0, 1); if (k > 0 && !o.open) { o.open = true; this.#burstWall(o); }
      U.uK.value = clamp(o.t / .24, 0, 1) * (1 - shut); U.uO.value = (1 - (1 - k) ** 3) * (1 + Math.sin(k * Math.PI) * .12) * (1 - shut * shut); U.uG.value = .18 + Math.exp(-Math.max(0, o.t - .3) * 1.5) + shut * .8; U.uTime.value += dt;
    }
    for (const d of this.dusts) { d.t += dt / 1.7; d.m.position.addScaledVector(d.v, dt * (1 - d.t * .7)); d.m.scale.setScalar(d.s * (.35 + d.t * .9)); d.m.material.opacity = Math.sin(Math.min(1, d.t) * Math.PI) * .30; }
    this.brickList.forEach((b, i) => {
      if (b.t > 0) { b.t -= dt; if (!b.rest) { b.v.y -= 9.8 * dt; b.p.addScaledVector(b.v, dt); b.r.x += b.w.x * dt; b.r.y += b.w.y * dt; b.r.z += b.w.z * dt; if (b.p.y < .03 && b.v.y < 0) { b.p.y = .03; b.v.y *= -.28; b.v.x *= .55; b.v.z *= .55; b.w.multiplyScalar(.45); if (b.w.length() < .8) { b.rest = true; b.r.set(0, b.r.y, 0); } } } } else b.rest = false;
      this._m.compose(b.p, this._q.setFromEuler(b.r), this._s.setScalar(b.t > 0 ? (b.k || 1) * Math.min(1, b.t * 2.5) : 0)); this.bricks.setMatrixAt(i, this._m);
    }); this.bricks.instanceMatrix.needsUpdate = true;
  }
  #nextWave() {
    const w = ++this.wave, q = [], add = (t, n) => { for (let i = 0; i < n; i++) q.push(t); };
    if (w % 5 === 0) { q.push('boss'); add('striker', 2 + w / 5); }
    else { add('scout', 3 + Math.floor(w * .8)); add('striker', Math.max(0, w - 1)); add('tank', Math.floor(w / 3)); }
    const first = q.shift(); q.sort(() => Math.random() - .5); this.queue = [first, ...q]; this.spawnT = .6;
    if (w > 1) this.hp = Math.min(100, this.hp + 25);
    this.banner(w % 5 === 0 ? 'Sentinela' : `Onda ${w}`, w % 5 === 0 ? 'Mire na cabeça' : w === 1 ? (this.sys.space.room ? 'Eles vão arrombar as suas paredes' : 'Eles vêm da sua frente') : 'Escudo recuperado');
    this.sys.sound.play('wave'); this.sys.sound.setMusicLevel(Math.min(5, w));
  }
  #enemy(e, dt) {
    if (e.delay > 0) { e.delay -= dt; if (e.delay <= 0) e.group.visible = true; else return; }
    e.born = Math.min(1, e.born + dt * 2.6); e.t += dt;
    const ease = 1 - Math.pow(1 - e.born, 3); e.group.scale.setScalar(e.k.r * ease);
    const eye = this.sys.camera.position, lv = LEVELS[this.level], t = e.t * e.speed;
    if (e.type === 'striker') {
      const d = e.pos.distanceTo(eye), to = this._a.copy(eye).sub(e.pos).normalize(), v = (e.t < .9 ? .25 : 1.25 + this.wave * .07) * (d < 1.8 ? 1.5 : 1);
      if (e.t >= .9 && !e.cry) { e.cry = true; this.sys.sound.play('charge', { pan: this.#pan(e.pos) }); }
      e.pos.addScaledVector(to, v * dt); e.pos.x += Math.cos(t * 3.1) * dt * .7; e.pos.y += Math.sin(t * 4.3) * dt * .5; this.#keepOut(e.pos, dt);
      if (d < .6) { this.#hurt(14); this.#boom(e.pos, HOT, 1); this.#remove(e); return; }
    } else {
      // Cada um tem o seu lugar na sala. Se a pessoa está por perto, avança ou recua; se foi embora, fica lá.
      const to = this._a.copy(eye).sub(e.home), d = to.length(); to.y = 0; to.normalize();
      if ((e.look -= dt) <= 0) { e.look = .2; e.sees = this.#clear(e.pos, eye); }
      if (e.sees && d < 6) e.home.addScaledVector(to, clamp((d - e.k.near) * .12, -.9, .35) * dt);
      this.#keepOut(e.home, dt);
      const amp = Math.min(1, d * .28), side = Math.sin(t * .62) * (e.type === 'boss' ? .8 : 1) * amp; this._b.copy(e.home); this._b.x += -to.z * side; this._b.z += to.x * side; this._b.y += Math.sin(t * 1.15) * .07 * Math.min(4, d);
      e.pos.lerp(this._b, 1 - Math.exp(-2.4 * dt)); this.#keepOut(e.pos, dt); if (e.pos.y < e.k.r + .15) e.pos.y = e.k.r + .15;
      if (!e.sees) { e.fire = Math.max(e.fire, .5); e.burst = 0; }
      e.fire -= dt;
      if (e.fire <= 0 && e.born >= 1) {
        e.burst = { scout: 1, tank: 3, boss: 6 }[e.type]; e.burstT = 0;
        e.fire = rand(2.4, 4) * lv.rate * (e.type === 'boss' ? .75 : 1) * Math.max(.6, 1 - this.wave * .03);
        if (e.type === 'boss' && this.enemies.length < 5 && Math.random() < .5) this.#spawn('scout', e);
      }
      if (e.burst > 0 && (e.burstT -= dt) <= 0) { e.burst--; e.burstT = .19; this.#shootAtPlayer(e); }
    }
    e.group.lookAt(eye);
    if (e.spin) e.type === 'striker' ? e.spin.rotation.z += dt * 7 : e.spin.rotation.y += dt * 1.1;
    e.flash = Math.max(0, e.flash - dt * 7); e.body.emissiveIntensity = e.flash * 1.6;
    e.eye.material.color.setHex(e.fire < .45 && e.type !== 'striker' ? 0xff4a4a : 0xffffff);
  }
  #shootAtPlayer(e) {
    if (this.bullets.length > 36) return;
    const m = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0xff5a48, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false })); m.scale.setScalar(.34);
    const core = new THREE.Mesh(this.geo.sphere, new THREE.MeshBasicMaterial({ color: 0xffe3d6 })); core.scale.setScalar(.075); m.add(core);
    m.position.copy(e.pos); this.root.add(m);
    const target = this._b.copy(this.sys.camera.position); if (e.type !== 'scout') target.add(this._a.set(rand(-.25, .25), rand(-.15, .15), rand(-.25, .25)));
    this.bullets.push({ m, v: target.sub(e.pos).normalize().multiplyScalar(2.5 + this.wave * .09).clone(), t: 0, dmg: e.type === 'scout' ? 8 : 6 });
    this.sys.sound.play('enemyShot', { pan: this.#pan(e.pos) });
  }
  #hurt(d) {
    if (this.state !== 'playing') return;
    this.hp = Math.max(0, this.hp - d * LEVELS[this.level].dmg); this.hurt = 1; this.shake = Math.min(1.4, this.shake + .8); this.combo = 0; this.comboT = 0;
    this.sys.sound.play('hurt'); if (this.hp <= 0) this.#over();
  }
  #remove(e) { e.dead = true; this.root.remove(e.group); e.group.traverse(o => o.material?.dispose()); }

  /* ---- tiro ---- */
  /** Superfície real na linha do tiro: sala escaneada ou, sem ela, o chão. */
  #surface(ray, max = 11) {
    const wall = this.sys.space.raycast(ray, max), floor = ray.direction.y < -.05 ? -ray.origin.y / ray.direction.y : Infinity;
    return Math.min(wall, floor);
  }
  /** Marca quente onde o tiro bateu. */
  #scorch(at, ray) {
    const v = this.sys.space.volume, n = this._n ??= new THREE.Vector3(); if (at.y < .06 || !v) n.set(0, 1, 0); else v.normal(at.x, at.y, at.z, n); if (n.dot(ray.direction) > 0) n.negate();
    const old = this.marks.length > 22 ? this.marks.shift() : null, m = old?.m || new THREE.Mesh(this.geo.quad, new THREE.MeshBasicMaterial({ map: glowTexture(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    m.position.copy(at).addScaledVector(n, .035); m.lookAt(this._c2 = (this._c2 ??= new THREE.Vector3()).copy(m.position).add(n)); m.scale.setScalar(.2); this.root.add(m); this.marks.push({ m, t: 0 });
    this.fx.burst(m.position, CYAN, 8, 1.4, 32, .35, n.multiplyScalar(.5));
  }
  #target(ray, assist) {
    let best = null; const wall = this.wall = this.#surface(ray, 14);
    const test = (c, r, kind, ref) => {
      const a = this._a.copy(c).sub(ray.origin), t = a.dot(ray.direction); if (t < .15 || t - r > wall) return;
      const off = Math.sqrt(Math.max(0, a.lengthSq() - t * t)); if (off > r + t * assist) return;
      const score = t + (off / r) * .4; if (!best || score < best.score) best = { kind, ref, t, off, score };
    };
    for (const e of this.enemies) if (e.born > .25) test(e.pos, e.k.r * 1.15, 'enemy', e);
    for (const b of this.bullets) test(b.m.position, .15, 'bullet', b);
    for (const d of this.drops) test(d.m.position, .2, 'drop', d);
    if (best) {
      best.point = ray.at(best.t, new THREE.Vector3());
      if (best.kind === 'enemy') {
        const e = best.ref, head = this._b.set(0, .52, .3).applyQuaternion(e.group.quaternion).multiplyScalar(e.k.r).add(e.pos);
        best.head = ray.distanceToPoint(head) < e.k.r * .42 + best.t * assist * .35;
      }
    }
    return best;
  }
  #fire(gun, ray, hit) {
    const snd = this.sys.sound;
    if (gun.reload > 0) return;
    if (gun.ammo <= 0) { snd.play('empty'); gun.cool = .3; if (++gun.dry >= 2) { gun.dry = 0; gun.startReload(snd); } else this.banner('Recarregue'); return; }
    const over = this.buffs.over > 0;
    gun.ammo--; gun.dry = 0; gun.cool = FIRE_GAP; gun.recoil = 1; this.shots++; this.shake = Math.min(1.4, this.shake + .16);
    gun.flash.material.opacity = 1; gun.flash.material.rotation = rand(0, 6); gun.flash.scale.setScalar(rand(.13, .19));
    gun.muzzle.getWorldPosition(this._s);
    snd.play(over ? 'shotHeavy' : 'shot', { pan: gun.root.position.x * 1.5 });
    const wall = this.wall, end = hit ? hit.point : ray.at(Math.min(wall, 11), new THREE.Vector3()); if (!hit && wall < 11) this.#scorch(end, ray);
    this.light.position.copy(this._s); this.light.color.copy(over ? HOT : CYAN); this.light.intensity = 5;
    this.#bolt(this._s, end, over ? HOT : CYAN);
    if (hit) { this.hits++; this.#impact(hit, over ? 2 : 1); }
  }
  #bolt(from, to, color) {
    const old = this.bolts.length > 18 ? this.bolts.shift() : null;
    const m = old?.m || new THREE.Mesh(this.geo.bolt, new THREE.MeshBasicMaterial({ transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    m.material.color.copy(color).lerp(new THREE.Color(1, 1, 1), .35); m.visible = true; m.frustumCulled = false; m.lookAt(to); this.root.add(m);
    const len = from.distanceTo(to);
    this.bolts.push({ m, a: from.clone(), b: to.clone(), len, t: 0, dur: Math.max(.05, len / 62) });
  }
  #impact(hit, power) {
    const snd = this.sys.sound, pan = this.#pan(hit.point);
    if (hit.kind === 'bullet') { this.fx.burst(hit.point, HOT, 14, 1.8, 40, .4); this.#dropBullet(hit.ref); this.#points(25, hit.point); snd.play('hit', { pan }); return; }
    if (hit.kind === 'drop') { this.#collect(hit.ref); return; }
    const e = hit.ref, armored = !hit.head && (e.type === 'tank' || e.type === 'boss'), dmg = (hit.head ? 125 : armored ? 32 : 50) * power;
    e.hp -= dmg; e.flash = 1;
    e.pos.addScaledVector(this._a.copy(e.pos).sub(this.sys.camera.position).normalize(), e.type === 'boss' ? .01 : .07);
    this.fx.burst(hit.point, hit.head ? GOLD : armored ? new THREE.Color(e.k.color) : CYAN, hit.head ? 22 : 11, hit.head ? 2.7 : 1.8, 36, .45);
    if (hit.head) { this.heads++; snd.play('headshot', { pan }); } else snd.play(armored ? 'shield' : 'hit', { pan });
    if (e.hp <= 0) this.#kill(e, hit.head);
    else { const p = this.#score(hit.head ? 50 : 10); this.#number(hit.point, hit.head ? `HEADSHOT! +${p}` : `+${p}`, hit.head ? 'head' : ''); }
  }
  #score(n) { const p = Math.round(n * this.mult); this.score += p; return p; }
  #points(n, at) { this.#number(at, `+${this.#score(n)}`); }
  #kill(e, head) {
    this.combo++; this.comboT = 3.4; this.maxCombo = Math.max(this.maxCombo, this.combo); this.kills++;
    const p = this.#score(e.k.score + (head ? 50 : 0)); this.#number(e.pos, head ? `HEADSHOT! +${p}` : `+${p}`, head ? 'head' : '');
    this.#boom(e.pos, new THREE.Color(e.k.color), e.type === 'boss' ? 3 : e.type === 'tank' ? 1.7 : 1);
    if (e.type === 'boss') { this.banner('Sentinela destruída'); this.#drop(e.pos, 'heal'); } else if (Math.random() < .13) this.#drop(e.pos);
    this.#remove(e);
  }
  #boom(at, color, k) {
    this.fx.burst(at, color, 26 * k, 3.1 * k, 54, .75); this.fx.burst(at, HOT, 16 * k, 2 * k, 70, .55); this.fx.burst(at, GOLD, 9, 4.4, 24, .9);
    for (let i = 0; i < 9 * k; i++) { const s = this.shards[this.shard++ % this.shards.length]; s.p.copy(at); s.v.set(rand(-1, 1), rand(-.3, 1.2), rand(-1, 1)).multiplyScalar(2.3 * k); s.w.set(rand(-9, 9), rand(-9, 9), rand(-9, 9)); s.t = rand(.7, 1.3); }
    const ring = new THREE.Mesh(this.geo.quad, new THREE.ShaderMaterial({ uniforms: { uT: { value: 0 }, uC: { value: color.clone() } }, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      fragmentShader: 'varying vec2 vUv; uniform float uT; uniform vec3 uC; void main(){ float d = length(vUv - .5) * 2., R = 1. - pow(1. - uT, 3.); float a = smoothstep(.16, 0., abs(d - R * .86)) + smoothstep(R, 0., d) * .35 * (1. - uT); gl_FragColor = vec4(mix(uC, vec3(1.), .35), a * (1. - uT)); }' }));
    ring.position.copy(at); ring.lookAt(this.sys.camera.position); ring.scale.setScalar(1.9 * k); this.root.add(ring); this.rings.push({ m: ring, t: 0 });
    this.light.position.copy(at); this.light.color.copy(HOT); this.light.intensity = 9 * k; this.shake = Math.min(1.4, this.shake + .3 * k);
    this.sys.sound.play('explosion', { pan: this.#pan(at), big: k > 1.5 });
  }
  #drop(at, type = ['heal', 'over', 'slow', 'nova'][Math.floor(Math.random() * 4)]) {
    const m = new THREE.Mesh(this.geo.gem, new THREE.MeshStandardMaterial({ color: POWERS[type].color, emissive: POWERS[type].color, emissiveIntensity: .8, roughness: .2 })), s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: POWERS[type].color, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false }));
    s.scale.setScalar(.62); m.add(s); m.position.copy(at); this.root.add(m); this.drops.push({ m, type, t: 9, y: at.y });
  }
  #collect(d) {
    d.t = 0; const p = POWERS[d.type]; this.fx.burst(d.m.position, p.color, 34, 2.6, 46, .7); this.sys.sound.play('power'); this.banner(p.label);
    if (d.type === 'heal') this.hp = Math.min(100, this.hp + 35);
    else if (d.type === 'over') this.buffs.over = 8;
    else if (d.type === 'slow') this.buffs.slow = 6;
    else { for (const b of [...this.bullets]) this.#dropBullet(b); for (const e of [...this.enemies]) if (e.born >= 1) { e.hp -= 260; e.flash = 1; if (e.hp <= 0) this.#kill(e, false); } }
  }
  #dropBullet(b) { this.root.remove(b.m); b.m.material.dispose(); b.m.children[0].material.dispose(); this.bullets = this.bullets.filter(x => x !== b); }
  #clearWorld() {
    for (const e of this.enemies) this.#remove(e); this.enemies = [];
    for (const b of [...this.bullets]) this.#dropBullet(b);
    for (const b of this.brickList) b.t = 0;
    for (const l of ['drops', 'portals', 'bolts', 'rings', 'marks', 'holes', 'dusts']) { for (const o of this[l]) { this.root.remove(o.m); o.m.material.dispose(); } this[l] = []; }
  }

  /* ---- quadro ---- */
  #guns(dt) {
    const { hands, view, gyro, camera } = this.sys, playing = this.state === 'playing';
    const seen = hands.hands.filter(x => x.visible);
    if (this.touch) this.touchT = 1; else this.touchT = Math.max(0, (this.touchT || 0) - dt);
    if (this.aimAt && !this.touch && (this.aimAt.t -= dt) <= 0) this.aimAt = null;
    // Sem sensor de movimento, mirar perto da borda gira a visão.
    if (playing && !gyro.active) { const a = this.touch || this.aimAt; if (a) { const k = (a.x - view.W / 2) / view.W; if (Math.abs(k) > .36) gyro.addLook(-Math.sign(k) * (Math.abs(k) - .36) * 9 * dt, 0); } }
    for (const side of ['right', 'left']) {
      const gun = this.guns[side], L = this.laser[side], hand = hands[side], useHand = hand.visible && !this.touch;
      const active = playing && (useHand || (side === 'right' && !seen.length) || (side === 'right' && !!this.touch));
      gun.root.visible = active; L.beam.visible = L.ret.visible = active;
      gun.animate(dt);
      if (!active) { gun.wasDown = false; continue; }
      const aim = useHand ? hand.cursor : this.touch || this.aimAt || { x: view.W / 2, y: view.H / 2 };
      const ray = this.sys.rayFrom(aim.x, aim.y, this._ray), hit = this.#target(ray, useHand ? .021 : .013), dist = hit ? hit.t : clamp(this.wall - .03, .4, 7);

      // Posição e giro: palma da mão, ou um suporte fixo no canto da visão.
      const up = this._b.set(0, 1, 0), goal = this._a;
      if (useHand) {
        const c = hand.cam; goal.set((c[0] + c[15] + c[51]) / 3, (c[1] + c[16] + c[52]) / 3, (c[2] + c[17] + c[53]) / 3);
        const hx = c[15] - c[51], hy = c[16] - c[52], n = Math.hypot(hx, hy) || 1, w = hand.gun ? .85 : .3;    // na pose de arminha, segue o giro do punho
        up.set(hx / n * w, Math.max(.15, 1 - w + hy / n * w), 0).normalize();
      } else goal.set(view.portrait ? .075 : .15, view.portrait ? -.17 : -.125, -.42);
      gun.pos.lerp(goal, 1 - Math.exp(-22 * dt));
      const tx = (aim.x - view.W / 2) / view.f * dist, ty = -(aim.y - view.H / 2) / view.f * dist;
      const zAxis = this._s.set(gun.pos.x - tx, gun.pos.y + .09 - ty, gun.pos.z + dist).normalize(), xAxis = new THREE.Vector3().crossVectors(up, zAxis).normalize(), yAxis = new THREE.Vector3().crossVectors(zAxis, xAxis);
      this._q.setFromRotationMatrix(this._m.makeBasis(xAxis, yAxis, zAxis)); gun.root.quaternion.slerp(this._q, 1 - Math.exp(-24 * dt));
      gun.root.position.set(0, .062, -.03).applyQuaternion(gun.root.quaternion).add(gun.pos);
      gun.root.updateWorldMatrix(true, true);

      const down = useHand ? hand.trigger : !!this.touch; gun.heldFor = down ? gun.heldFor + dt : 0;
      if (down && gun.cool <= 0 && (!gun.wasDown || gun.heldFor > .24)) { this.#fire(gun, ray, hit); gun.wasDown = true; }
      if (!down) gun.wasDown = false;

      gun.muzzle.getWorldPosition(this._a); ray.at(dist, this._b);
      L.beam.position.copy(this._a).lerp(this._b, .5); L.beam.lookAt(this._b); L.beam.scale.set(.0022, .0022, this._a.distanceTo(this._b));
      const enemy = hit?.kind === 'enemy', col = enemy ? (hit.head ? 0xffd66b : 0xff5a5a) : 0x9ff2ff;
      L.beam.material.color.setHex(col); L.ret.material.color.setHex(col); L.ret.position.copy(this._b);
      L.spin += dt * (enemy ? 3 : .6); L.ret.material.rotation = L.spin;
      L.ret.scale.setScalar(dist / view.f * (enemy ? 48 : 62) * (1 + gun.recoil * .5));
    }
    camera.updateMatrixWorld();
  }

  #update(dt) {
    const sys = this.sys, playing = this.state === 'playing';
    if (this.state === 'paused') { this.#guns(0); return; }
    this.#guns(dt);
    if (playing) {
      const slow = this.buffs.slow > 0 ? .35 : 1, wdt = dt * slow;
      for (const k in this.buffs) this.buffs[k] = Math.max(0, this.buffs[k] - dt);
      if (this.comboT > 0 && (this.comboT -= dt) <= 0) this.combo = 0;
      this.enemies = this.enemies.filter(e => !e.dead);
      if (!this.enemies.length && !this.queue.length) { this.breakT -= dt; if (this.breakT <= 0) { this.#nextWave(); this.breakT = 2.3; } }
      else if (this.queue.length && this.enemies.length < 3 + Math.min(5, this.wave / 2) && (this.spawnT -= wdt) <= 0) { this.#spawn(this.queue.shift()); this.spawnT = Math.max(.65, 1.7 - this.wave * .1); }
      for (const e of this.enemies) if (!e.dead) this.#enemy(e, wdt);
      for (const b of [...this.bullets]) {
        b.t += wdt; b.m.position.addScaledVector(b.v, wdt); b.m.material.rotation += dt * 5;
        const d = b.m.position.distanceTo(sys.camera.position);
        b.m.scale.setScalar(.34 * Math.min(1, Math.sqrt(d / 1.6)));          // de perto, cresce sem tapar a visão
        if (d < .32) { this.#hurt(b.dmg); this.#dropBullet(b); } else if (b.t > .25 && (b.m.position.y < .03 || sys.space.inside(b.m.position) < 0)) { this.fx.burst(b.m.position, HOT, 9, 1.2, 34, .35); this.#dropBullet(b); } else if (b.t > 7) this.#dropBullet(b);
      }
      for (const d of this.drops) { d.t -= dt; d.m.rotation.y += dt * 2.4; d.m.position.y = d.y + Math.sin(d.t * 2.5) * .06; }
    }
    for (const [list, dur] of [[this.portals, 1.25], [this.rings, .5]]) for (const o of list) { o.t += dt / dur; o.m.material.uniforms.uT.value = Math.min(1, o.t); }
    const sweep = (l, dead) => { const gone = this[l].filter(dead); if (!gone.length) return; for (const o of gone) { this.root.remove(o.m); o.m.material.dispose(); } this[l] = this[l].filter(o => !dead(o)); };
    this.#holes(dt); sweep('holes', o => o.t >= o.end + .7); sweep('dusts', o => o.t >= 1);
    for (const o of this.marks) { o.t += dt / 2.6; o.m.material.color.copy(CYAN).lerp(HOT, Math.min(1, o.t * 3)).multiplyScalar(Math.max(0, 1 - o.t)); }
    sweep('marks', o => o.t >= 1); sweep('portals', o => o.t >= 1); sweep('rings', o => o.t >= 1); sweep('drops', o => o.t <= 0);
    for (const b of this.bolts) {
      b.t += dt; const k = Math.min(1, b.t / b.dur), len = Math.min(.85, b.len);
      b.m.position.copy(b.a).lerp(b.b, k); b.m.scale.set(.011, .011, len * (1 - k * .5)); b.m.lookAt(b.b); b.m.material.opacity = 1 - k * .35;
    }
    sweep('bolts', o => o.t >= o.dur);
    this.fx.u.uPx.value = sys.view.f * sys.renderer.getPixelRatio() / 620; this.fx.update(dt);
    this.shards.forEach((s, i) => {
      if (s.t > 0) { s.t -= dt; s.v.y -= 9.8 * dt; s.p.addScaledVector(s.v, dt); if (s.p.y < .03 && s.v.y < 0) { s.p.y = .03; s.v.y *= -.38; s.v.x *= .7; s.v.z *= .7; s.w.multiplyScalar(.6); } s.r.x += s.w.x * dt; s.r.y += s.w.y * dt; }
      this._m.compose(s.p, this._q.setFromEuler(s.r), this._s.setScalar(s.t > 0 ? Math.min(1, s.t * 3) : 0)); this.debris.setMatrixAt(i, this._m);
    });
    this.debris.instanceMatrix.needsUpdate = true;
    this.light.intensity *= Math.exp(-13 * dt);

    // Tremor: entra depois do giroscópio, então não acumula.
    this.shake *= Math.exp(-6.5 * dt) || 0;
    if (this.shake > .01) { const a = this.shake * .011, t = performance.now() * .05; sys.camera.quaternion.multiply(this._q.setFromEuler(new THREE.Euler(Math.sin(t * 1.7) * a, Math.cos(t * 1.3) * a, Math.sin(t * 2.1) * a * .7))); sys.camera.updateMatrixWorld(); }

    this.hurt = Math.max(0, (this.hurt || 0) - dt * 1.7); this.el.hurt.style.opacity = this.hurt * .85;
    for (const n of this.nums) if (n.t > 0) { n.t -= dt * 1.25; n.y -= dt * 62; const k = 1 - n.t, s = (k < .12 ? .5 + k * 5.5 : 1.1) * (n.big ? 1.05 : 1); n.e.style.transform = `translate(${n.x}px, ${n.y}px) translate(-50%, -50%) scale(${s})`; n.e.style.opacity = clamp(n.t * 2.4, 0, 1); }
    this.#arrows();
    if ((this.paintT = (this.paintT || 0) - dt) <= 0) { this.paintT = .08; if (this.state !== 'menu' && this.state !== 'wait') this.#paint(); }
  }
  #arrows() {
    const { W, H } = this.sys.hudSize, V = this.sys.view; let i = 0;
    if (this.state === 'playing') for (const e of this.enemies) {
      if (i >= this.arrows.length || e.delay > 0) continue;
      const s = this.sys.project(e.pos); if (s.front && s.x > -10 && s.x < V.W + 10 && s.y > -10 && s.y < V.H + 10) continue;
      const a = Math.atan2(-s.cy, s.cx), el = this.arrows[i++], c = Math.cos(a), n = Math.sin(a), k = Math.min((W / 2 - 34) / Math.abs(c || 1e-6), (H / 2 - 34) / Math.abs(n || 1e-6));
      el.style.transform = `translate(${W / 2 + c * k}px, ${H / 2 + n * k}px) rotate(${a}rad)`; el.style.opacity = .9;
    }
    for (; i < this.arrows.length; i++) this.arrows[i].style.opacity = 0;
  }
}

/* ================================================================== 10. registro */

/** Tudo o que aparece na Dock e na biblioteca. */
/** Estes só são baixados quando alguém os abre. */
const LATER = {
  saber: () => import('./saber.js').then(m => m.Saber), hoops: () => import('./hoops.js').then(m => m.Hoops), pet: () => import('./pet.js').then(m => m.Pet),
  gallery: () => import('./decor.js').then(m => m.Gallery), notes: () => import('./decor.js').then(m => m.Notes), voice: () => import('./voice.js').then(m => m.Voice),
  themes: () => import('./skins.js').then(m => m.Themes), store: () => import('./store.js').then(m => m.Store),
  ninja: () => import('./fun-ninja.js').then(m => m.Ninja), invasion: () => import('./fun-invasion.js').then(m => m.Invasion), boxing: () => import('./fun-boxing.js').then(m => m.Boxing), bowling: () => import('./fun-bowling.js').then(m => m.Bowling),
  darts: () => import('./fun-darts.js').then(m => m.Darts), golf: () => import('./fun-golf.js').then(m => m.Golf), drums: () => import('./fun-music.js').then(m => m.Drums), piano: () => import('./fun-music.js').then(m => m.Piano),
  clay: () => import('./fun-clay.js').then(m => m.Clay), blocks: () => import('./fun-blocks.js').then(m => m.Blocks), planets: () => import('./fun-planets.js').then(m => m.Planets), aquarium: () => import('./fun-aquarium.js').then(m => m.Aquarium),
  breathe: () => import('./fun-breathe.js').then(m => m.Breathe), measure: () => import('./fun-measure.js').then(m => m.Measure),
};

/** Biblioteca: todos os apps, por assunto. */
class Library {
  constructor(sys) { this.sys = sys; }
  open() {
    const { sys } = this;
    if (sys.wm.get('library')) return sys.wm.open({ id: 'library' });
    const tile = a => { const ic = h('span', { class: `app-ic ${a.color}`, html: art(a) }); return h('button', { class: 'lib-app', 'aria-label': a.title, on: { click: () => { const el = ic; sys.launch(a.id, el); if (!['worlds', 'settings', 'widgets', 'voice', 'store', 'themes'].includes(a.id)) setTimeout(() => sys.wm.get('library')?.close(), 60); } } }, ic, h('span', {}, h('b', { text: a.title }), h('small', { text: a.note }))); };
    sys.wm.open({
      id: 'library', title: 'Todos os apps', size: p => (p ? { w: 580, h: 820 } : { w: 900, h: 560 }),
      content: h('div', { class: 'panel grow', style: { display: 'flex', 'flex-direction': 'column' } }, h('div', { class: 'win-head' }, h('h2', { text: 'Todos os apps' }), h('button', { class: 'pill', html: icon('store'), on: { click: () => sys.launch('store') } }, 'Loja')),
        this.list = h('div', { class: 'scroll lib', style: { flex: 1 } })),
    });
    this.tile = tile; this.paint();
  }
  /** Só mostra o que está instalado. */
  paint() {
    if (!this.sys.wm.get('library')) return; let i = 0; const mine = CATALOG.filter(a => this.sys.apps.has(a.id));
    this.list.replaceChildren(...GROUPS.filter(g => mine.some(a => a.group === g)).flatMap(g => [h('h3', { text: g }), h('div', { class: 'lib-grid' }, mine.filter(a => a.group === g).map(a => { const t = this.tile(a); t.style.setProperty('--i', Math.min(i++, 14)); return t; }))]));
  }
}

export function createApps(sys) {
  const apps = { scan: new RoomScan(sys), questub: new Questub(sys), arena: new Arena(sys), browser: new Browser(sys), sandbox: new Sandbox(sys), draw: new AirDraw(sys), widgets: new Widgets(sys), settings: new Settings(sys), library: new Library(sys), worlds: new WorldsApp(sys) };
  const info = Object.fromEntries([...CATALOG, { id: 'library', title: 'Todos os apps', icon: 'apps', color: 'g-slate' }].map(a => [a.id, a])), waiting = new Set();
  const mine = new Set(store.get('apps.mine', STARTERS)), has = id => !info[id]?.store || mine.has(id); let recent = store.get('apps.recent', ['arena', 'saber', 'hoops', 'pet']);
  const on = ids => ids.map(id => info[id]);
  /** Devolve o app, baixando o código dele na primeira vez. */
  const load = async id => {
    if (apps[id] || !LATER[id]) return apps[id];
    const App = await LATER[id](); return apps[id] ??= new App(sys);
  };
  return Object.assign(apps, {
    info, load,
    has,
    setInstalled(id, yes) { yes ? mine.add(id) : mine.delete(id); store.set('apps.mine', [...mine]); apps.library.paint(); sys.dock.fill(); sys.dock.refresh(); },
    dock: () => [...on(['questub', 'browser', ...[...new Set([...recent, ...STARTERS])].filter(has).slice(0, 3), 'store', 'library']), { id: 'mode', title: 'Passthrough/VR', icon: 'vr', color: 'g-slate', action: () => sys.toggleMode() }],
    launch: async id => {
      if (!has(id)) { const S = await load('store'); return S.open(id); }                // ainda não instalado: abre a página dele na Loja
      if (info[id]?.store && recent.slice(0, 3).indexOf(id) < 0) { recent = [id, ...recent.filter(x => x !== id)].slice(0, 8); store.set('apps.recent', recent); setTimeout(() => { sys.dock.fill(); sys.dock.refresh(); }, 1000); }
      if (apps[id]?.open) return apps[id].open();
      if (!LATER[id] || waiting.has(id)) return;
      waiting.add(id);
      try { return (await load(id)).open(); }
      catch (e) { console.error('[app]', id, e); sys.toast('Não abriu', 'Verifique a internet e tente de novo.', 'warn'); }
      finally { waiting.delete(id); }
    },
    /** Traz de volta os quadros e as notas que a pessoa deixou à vista. */
    restore: () => { if (store.get('decor.has', false) && store.get('decor.keep', true)) load('gallery').then(a => a.restore()).catch(e => console.info('[decor]', e)); },
    onMode: mode => apps.settings.mode?.setValue(mode),
    onRecenter: () => {},
    onRoom: room => { apps.sandbox.onRoom(room); for (const id of ['pet', 'hoops', 'gallery', 'notes', 'darts', 'bowling', 'golf', 'invasion', 'blocks', 'aquarium', 'measure']) apps[id]?.onRoom?.(room); },
  });
}
