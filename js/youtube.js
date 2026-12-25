/**
 * youtube.js: conversa com o YouTube: busca e rankings (com economia de cota), listas paginadas, vídeos do modo demo e os players.
 */
import { h } from './window-manager.js';
import { store, decode } from './base.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

const DAILY_QUOTA = 10000;
// Só os campos usados: a resposta completa traz descrições e etiquetas de cada vídeo, dezenas de vezes maior.
const VIDEO_FIELDS = 'nextPageToken,items(id,snippet(title,channelTitle,channelId,categoryId,publishedAt,liveBroadcastContent),contentDetails(duration,projection),statistics/viewCount)';
const SNAP = 'qt.snap:', SNAP_MS = 864e5;
const COST = { videos: 1, channels: 1, playlistItems: 1, commentThreads: 1, search: 100 };
const FEED_PREFIX = 'qt.feed:';

export class ApiError extends Error {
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
export class YouTubeAPI {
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
  /** Descrição, curtidas e comentários de um vídeo: 1 unidade, guardada enquanto a página viver. */
  async about(id) {
    const had = (this.abouts ??= new Map()).get(id); if (had) return had;
    const r = await this.call('videos', { part: 'snippet,statistics', id, hl: 'pt_BR', fields: 'items(snippet/description,statistics(likeCount,commentCount))' }), it = r.items?.[0] || {}, n = v => (v == null ? null : +v);
    const o = { text: it.snippet?.description || '', likes: n(it.statistics?.likeCount), talk: n(it.statistics?.commentCount) }; this.abouts.set(id, o); return o;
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
export class Feed {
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
export const DEMO = [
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

export const CATEGORIES = [
  { id: 'all', label: 'Todos', popular: '' },
  { id: 'games', label: 'Jogos', popular: '20', q: 'jogos gameplay' },
  { id: 'music', label: 'Música', popular: '10', q: 'música' },
  { id: 'tech', label: 'Tecnologia', popular: '28', q: 'tecnologia' },
  { id: 'live', label: 'Ao Vivo', search: { q: 'ao vivo', eventType: 'live', order: 'viewCount' }, demo: v => v.live },
  { id: 'vr', label: 'VR 360°', search: { q: 'vr 360 video', order: 'relevance' }, demo: v => v.vr },
];

export function parseVideoId(s) {
  s = s.trim();
  if (/^[\w-]{11}$/.test(s) && /[\d_A-Z-]/.test(s)) return s;
  const m = /(?:youtu\.be\/|[?&]v=|\/(?:embed|shorts|live|v)\/)([\w-]{11})/.exec(s);
  return m ? m[1] : null;
}

/* ---- player ---- */
let ytReady;
export const loadYT = () => ytReady ??= new Promise((ok, fail) => {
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
export class SecondPlayer {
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
