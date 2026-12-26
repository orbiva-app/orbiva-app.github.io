/**
 * jarvis.js: o assistente do Orbiva. Atende pelo nome.
 *
 *   1ª vez que chamam   apresentação: tudo escurece, ele liga, confere os sistemas ao som do Tony Stark e conta o dia
 *   depois              um painel com o que ele faz; também obedece direto: “Jarvis, abre o Questub”
 *
 *   ear.js  ouve    mouth.js  fala    jarvis-news.js  sabe do mundo    jarvis-theme.js  toca    voice.js  comanda o sistema
 */
import * as THREE from 'three';
import { h, icon, iconButton, segmented, PX } from './window-manager.js';
import { art } from './app-icons.js';
import { openSheet } from './cards.js';
import { Ear, plain, session, dictate, mic } from './ear.js';
import { Mouth } from './mouth.js';
import { News, moon } from './jarvis-news.js';
import { Theme } from './jarvis-theme.js';
import { IOS, APP } from './device.js';

const store = { get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* sem armazenamento */ } } };
const wait = ms => new Promise(r => setTimeout(r, ms)), pick = a => a[Math.floor(Math.random() * a.length)], clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
/** Clipes oficiais da banda. O primeiro é a versão do Homem de Ferro 2. */
const SONGS = [{ id: 'xRQnJyP77tY', title: 'Shoot to Thrill (Homem de Ferro 2)', ch: 'AC/DC', sec: 200 }, { id: 'pAgnJDJN4VA', title: 'Back in Black', ch: 'AC/DC', sec: 254 }];

/* ---- personalidade ---- */
const part = (n = new Date().getHours()) => (n < 5 ? 'late' : n < 12 ? 'day' : n < 18 ? 'noon' : 'night');
const HELLO = {
  late: ['Boa madrugada, {eu}. Não julgo o horário, só registro.', 'Olá, {eu}. A esta hora, só nós dois e os grilos.'],
  day: ['Bom dia, {eu}. Dormi muito bem, obrigado por não perguntar.', 'Bom dia, {eu}. Jarvis de pé, café por sua conta.'],
  noon: ['Boa tarde, {eu}. Eu já estava ficando sem ter com quem conversar.', 'Boa tarde, {eu}. Jarvis na linha.'],
  night: ['Boa noite, {eu}. Cheguei com estilo, como sempre.', 'Boa noite, {eu}. Apaguei as luzes para dar um clima.'],
};
const ALL_ON = ['Está tudo ligado. Alguém aqui precisava ser pontual.', 'Tudo ligado e funcionando. De nada.', 'Todos os sistemas ligados. Eu disse que era bom nisso.'];
const YES = ['Pois não, {eu}?', 'Às ordens.', 'Diga, {eu}.', 'Estou aqui.', 'Chamou, cheguei.', 'Sou todo ouvidos. Tecnicamente, um microfone.'];
const AGAIN = ['De novo? Estou começando a me sentir especial.', 'Assim eu acostumo, {eu}.', 'Sentiu saudade. Pode admitir.'];
const SKIPPED = ['Direto ao ponto. Gosto disso.', 'Entendido, sem discurso.', 'Tudo bem, eu guardo o resto para a minha biografia.'];
const READY = 'Estou pronto para uso. Para me chamar de novo, é só falar: Jarvis.';
const LOST = ['Essa eu não entendi. E olha que eu tento.', 'Não peguei. Pode dizer de outro jeito?', 'Isso ainda não está no meu currículo.'];
const OK = ['É pra já.', 'Feito.', 'Considere feito.', 'Como quiser, {eu}.', 'Pronto.'];
const JOKES = ['Por que o robô foi ao médico? Porque estava com um vírus. Eu avisei para ele não abrir aquele anexo.', 'Pedi folga ao meu programador. Ele disse que eu já vivo na nuvem.', 'Sabe qual é o meu exercício favorito? Corrida de processos.', 'Eu ia contar uma piada sobre a internet, mas ela caiu.', 'O que a parede disse para o óculos de realidade virtual? A gente se esbarra por aí.', 'Tentei fazer dieta, mas continuo consumindo muitos dados.', 'Meu relacionamento com o botão de reiniciar é complicado. A gente sempre volta ao começo.'];
const ARC = '<svg viewBox="-100 -100 200 200" aria-hidden="true">';
const arc = (r, a, b) => { const p = t => `${(Math.cos(t * Math.PI / 180) * r).toFixed(2)} ${(Math.sin(t * Math.PI / 180) * r).toFixed(2)}`; return `M${p(a)}A${r} ${r} 0 ${b - a > 180 ? 1 : 0} 1 ${p(b)}`; };
/** O rosto do Jarvis: anéis que giram em ritmos diferentes em volta de um núcleo que pulsa com a voz. */
const face = () => ARC + '<defs><radialGradient id="jvg"><stop stop-color="#fff"/><stop offset=".34" stop-color="#b9f4ff"/><stop offset=".62" stop-color="#37c6ff" stop-opacity=".75"/><stop offset="1" stop-color="#0a6bd6" stop-opacity="0"/></radialGradient></defs>'
  + `<g class="r1"><circle r="95" pathLength="360" stroke-width="5" stroke-dasharray=".8 4.2" opacity=".55"/><path d="${arc(95, -8, 8)}M0 0${arc(95, 172, 188)}" stroke-width="5" stroke="#ffb45c"/></g>`
  + `<g class="r2"><path d="${arc(83, 10, 96)}${arc(83, 130, 216)}${arc(83, 250, 336)}" stroke-width="4.500"/><path d="${arc(88, 20, 40)}${arc(88, 200, 262)}" stroke-width="1.200" opacity=".7"/></g>`
  + `<g class="r3"><circle r="72" pathLength="240" stroke-width="7" stroke-dasharray="2.400 7.600" opacity=".34"/><path d="${arc(72, 300, 352)}" stroke-width="7" stroke="#ffb45c" opacity=".85"/></g>`
  + `<g class="r4"><path d="${arc(59, 0, 140)}${arc(59, 180, 320)}" stroke-width="1.600"/>${[0, 60, 120, 180, 240, 300].map(a => `<path d="M46 0h9" stroke-width="3.400" transform="rotate(${a})"/>`).join('')}</g>`
  + '<circle class="glow" r="58" fill="url(#jvg)" stroke="none"/><circle class="nut" r="17" fill="#f3fdff" stroke="none"/></svg>';

const ACTIONS = [
  ['news', 'Notícias', 'quais são as notícias'], ['sun', 'Clima', 'como está o clima'], ['coin', 'Dólar e euro', 'quanto está o dólar'], ['calendar', 'Hoje na história', 'o que aconteceu hoje'],
  ['*questub', 'Abrir o Questub', 'abre o Questub'], ['gun', 'Escolher um jogo', 'quero jogar'], ['*browser', 'Navegador', 'abre o navegador'], ['cinema', 'Modo cinema', 'modo cinema'],
  ['world', 'Ir para o espaço', 'me leva para o espaço'], ['eye', 'Ver a minha sala', 'mostra a minha sala'], ['bolt', 'Acender a lanterna', 'acende a luz'], ['recenter', 'Arrumar tudo', 'centraliza tudo'],
  ['timer', 'Avisar em 5 minutos', 'me avisa em 5 minutos'], ['smile', 'Contar uma piada', 'conta uma piada'], ['music', 'Música do Stark', 'toca a música do Tony Stark'], ['star', 'Apresentação completa', 'faz a apresentação'],
];
/** Quando ele escuta o nome. Com o microfone ligado, o iPhone abaixa o som de tudo. */
const HEAR = { always: 'O tempo todo. No iPhone, isso abaixa o som dos vídeos.', calm: 'Menos durante vídeos e jogos', off: 'Só pelo botão do microfone' };
const NUM = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10, quinze: 15, vinte: 20, trinta: 30, meia: 30 };
const GAMES = ['saber', 'hoops', 'arena', 'ninja', 'boxing', 'invasion', 'bowling', 'darts', 'golf'];

export class Jarvis {
  constructor(sys) {
    this.sys = sys; this.prefs = { ear: 'calm', me: 'chefe', ...store.get('hz.jarvis', {}) }; this.calls = 0; this.first = true; this.lvl = 0; this.song = 0;
    this.mouth = new Mouth(); this.news = new News(); this.theme = new Theme(sys.sound);
    this.ear = new Ear({ name: () => this.#heard(), hear: t => this.#live(t), said: (t, alts, by) => this.#said(t, alts, by), state: () => this.#paintEar(), near: () => { if (!this.busy) this.#chip('Você me chamou?', 'Diga “Jarvis” de novo', 'live'); } });
    this.step = dt => this.#frame(dt);
  }
  save() { store.set('hz.jarvis', this.prefs); }
  me(t) { return t.replaceAll('{eu}', this.prefs.me); }
  get busy() { return !!this.run || !!this.scene; }

  /* ---- entrada ---- */
  /** No toque de entrar: libera a voz dele e pede o microfone, tudo de uma vez. */
  allow() { this.mouth.unlock(); return this.ear.allow(); }
  /** Já dentro do sistema: começa a esperar o nome. */
  arm() {
    if (this.on) return; this.on = true; setInterval(() => this.#tick(), 250); setTimeout(() => { this.news.load(); this.theme.prepare(); }, 5000); this.#lesson(); setTimeout(() => this.#meet(), 3000);
  }

  /* ---- o primeiro encontro ---- */
  /** Nada na frente que um aviso dele atrapalhe? */
  get #free() { const { sys } = this; return !this.busy && !this.panel && !sys.cards.top && !sys.state.game && !sys.state.theater && !sys.tour.active && !sys.scan?.active && !document.hidden; }
  /** No celular ele aprende a voz da pessoa ali mesmo: o primeiro “Jarvis” que ela disser já conta como a primeira das três vezes. */
  #lesson() {
    const { ear } = this; if (this.teaching || APP || !ear.untaught || this.prefs.ear === 'off') return; this.teaching = true;
    ear.spot.learn((n, bad) => {
      if (!this.#free) return; if (!this.meeting) { if (bad === 'curta' || n < 1 || (this.asks = (this.asks || 0) + 1) > 3) return; this.meeting = true; }
      if (n === 3) return void (clearTimeout(this.meetT), this.#chip('Aprendi a sua voz', '3 de 3', 'ok'), this.#fx('jvReady')); this.#fx(bad === 'curta' ? 'error' : 'jvHear');
      this.#prompt(bad === 'curta' ? 'Diga só o nome: “Jarvis”' : bad ? 'Quase lá. Mais uma vez: “Jarvis”' : n === 1 ? 'Ouvi você! Diga “Jarvis” de novo' : 'Só mais uma: “Jarvis”', n);
    }).then(async ok => { this.teaching = this.meeting = false; clearTimeout(this.meetT); if (!ok) return; await wait(900); if (this.#free) this.call(); });
  }
  #prompt(text, n) { this.#chip(text, n ? `${n} de 3` : 'Três vezes, com uma pausa entre elas', 'live'); clearTimeout(this.chipT); clearTimeout(this.meetT); this.meetT = setTimeout(() => { this.meeting = false; this.#chipOff(); this.sys.hint('Quando quiser, é só dizer “Jarvis”.', 5000); }, 16000); }
  /** Se a pessoa ainda não falou nada, ele puxa conversa. */
  async #meet() {
    if (!this.teaching) { if (!mic.granted && !APP && this.#free) this.sys.hint('Sem o microfone, chame o Jarvis pelo ícone na barra.', 6000); if (this.#hears && !this.calls && this.#free) this.sys.hint('Diga “Jarvis” para chamar o assistente.', 6000); return; }
    for (let i = 0, ok = 0; ok < 3; i++) { if (i > 300 || this.meeting || this.calls || !this.teaching) return; ok = this.#free ? ok + 1 : 0; await wait(400); }
    this.meeting = true; await this.say('Olá, eu sou o Jarvis. Diga o meu nome três vezes, que eu aprendo a sua voz.'); const { spot } = this.ear;
    for (let i = 0; i < 110 && this.teaching && this.#free && !spot.live; i++) await wait(100); if (!this.teaching || !this.#free) { this.meeting = false; return; }
    if (spot.live) this.#prompt('Diga “Jarvis”', spot.wanted?.list.length || 0); else { this.meeting = false; this.#chip('O microfone não está mandando som', 'Feche o app por completo, abra de novo e permita o microfone', 'bad'); }
  }
  get #hears() { return mic.granted && this.prefs.ear !== 'off' && !APP && !this.ear.untaught; }
  #tick() {
    const { sys, prefs, ear } = this, now = performance.now(), film = (sys.apps.questub.playing === true && !this.hushed) || sys.arena?.state === 'playing'; if (this.mouth.speaking) this.spokeT = now;
    const free = !document.hidden && !this.hold && !this.mouth.speaking && now - (this.spokeT || 0) > 380 && !this.run;
    ear.tick(free && (ear.listening || (!!ear.spot.wanted && !!(this.panel || this.meeting)) || (prefs.ear !== 'off' && !APP && !(prefs.ear === 'calm' && film))), now);
    const ic = sys.dock.icons.jarvis, on = ear.state === 'on' && free, v = on ? Math.round(ear.spot.level * 8) / 8 : 0; if (ic) { if (ic.classList.contains('hears') !== on) ic.classList.toggle('hears', on); if (v !== this.icV) ic.style.setProperty('--v', this.icV = v); } if (this.meeting && this.chip) this.chip.style.setProperty('--v', v);
    if (this.panel && this.awaits && !ear.listening && !this.mouth.speaking && !ear.named) { this.awaits = false; this.#paintEar(); this.#hush(false); }
  }
  /** Outra parte do sistema vai usar o microfone (a busca falada). Resolve quando ele está livre. */
  async yield(on) { this.hold = on; if (!on) return; const had = this.ear.rec || this.ear.spot.stream; this.ear.tick(false); dictate(); if (had) await wait(260); }
  /** O som de um vídeo atrapalharia o microfone: ele espera a conversa acabar. */
  #hush(on) { const q = this.sys.apps.questub; if (on) { if (q.playing === true && !this.tuneOn) { this.hushed = true; q.halt(true); } } else if (this.hushed) { this.hushed = false; q.halt(false); } }

  /* ---- conversa ---- */
  #heard() { if (this.busy) return; this.#fx('jvHear'); this.#hush(true); this.#chip('Estou ouvindo…', 'Pode pedir', 'live'); }
  #live(t) { if (this.busy) return; if (this.panel) this.line.textContent = t ? `“${t}”` : '…'; if (t) this.#chip(t, '', 'live'); }
  #said(text, alts, byName) {
    if (this.busy) return; const t = text.trim();
    if (!t) { this.#chipOff(); if (byName) this.call(); return; }
    this.calls++; this.do(t, alts);
  }
  /** Chamaram: pelo nome, pelo ícone ou pelo menu. */
  call() {
    if (this.busy) return; const { sys } = this, idle = !sys.arena && !sys.scan?.active && !sys.state.theater && !sys.tour.active; this.#chipOff();
    if (sys.tour.active) return; if (sys.arena?.state === 'playing') sys.arena.pause(); this.calls++;
    if (this.first && idle) return this.present(); this.open();
  }
  open() { this.call(); }

  #fx(name) { this.sys.sound.play(name); }
  #chip(text, sub = '', cls = '') {
    if (this.panel) return; this.chip ??= h('div', { class: 'voice-chip jv-chip', role: 'status' }, h('span', { class: 'vc-mic jv-mini', html: face() }), h('span', {}, this.cw = h('b'), this.cs = h('small'))); if (!this.chip.isConnected) document.body.append(this.chip);
    this.chip.className = 'voice-chip jv-chip show ' + cls; this.cw.textContent = text; this.cs.textContent = sub; clearTimeout(this.chipT); if (cls !== 'live') this.chipT = setTimeout(() => this.#chipOff(), 2600 + text.length * 45); else this.chipT = setTimeout(() => this.#chipOff(), 12000);
  }
  #chipOff() { clearTimeout(this.chipT); this.chip?.classList.remove('show'); }
  /** Fala e escreve ao mesmo tempo, no painel, na apresentação ou no aviso de baixo. */
  async say(text, sub = '') {
    text = this.me(text); if (this.panel) this.line.textContent = text; else if (this.scene) return this.mouth.say(text, p => this.#caption(p)); else this.#chip(text, sub, 'ok');
    this.sys.updaters.add(this.step); const ok = await this.mouth.say(text); if (!this.busy && !this.panel) this.sys.updaters.delete(this.step); return ok;
  }

  /* ---- o que ele entende ---- */
  async do(said, alts = [said]) {
    for (const s of [...new Set([said, ...alts])]) {
      const t = plain(s).replace(/^(por favor|ei|oi|ola|entao|agora|ai|e|voce pode|pode|da pra|consegue)\s+/, '').replace(/\s+por favor$/, ''); let r = null;
      for (const [re, fn] of this.#skills()) { const m = t.match(re); if (m && (r = await fn(m, s, t)) != null) break; }
      if (r == null) { const V = await this.sys.apps.load('voice').catch(() => null), ok = V?.command(t.replace(/^(me |a |o )/, '')) || V?.command(s); if (ok) r = { say: pick(OK), sub: ok, close: true, mute: /tocando|pesquisando|proximo|video|continuando|volume/i.test(plain(ok)), hold: /pausado|tocando|pesquisando/i.test(ok) }; }
      if (r == null) continue; if (typeof r === 'string') r = { say: r };
      if (r.hold) this.hushed = false; if (r.close) this.shut(); if (r.mute) { this.#chip(r.sub || r.say, '', 'ok'); this.#fx('snap'); } else if (r.say) await this.say(r.say, r.sub);
      if (r.then) return r.then(); if (this.panel && !r.close) this.#await(8000); else this.#hush(false); return true;
    }
    this.#fx('error'); await this.say(pick(LOST), `“${said}”`); if (this.panel) this.#await(8000); else this.#hush(false); return false;
  }
  #skills() {
    const { sys, news } = this, load = async () => { if (!news.data) { if (this.panel) this.line.textContent = 'Um instante, consultando as fontes…'; else this.#chip('Um instante…', '', 'live'); } await news.load(); };
    return [
      [/^(nada|deixa|deixa pra la|esquece|cancela|tchau|ate mais|pode ir|dispensado|fecha(r)? (o )?(jarvis|painel)|obrigad[oa] (so isso|por enquanto))\b/, () => ({ say: pick(['Estarei por perto. Literalmente.', 'Até já, {eu}.']), close: true })],
      [/apresentac|liga(r)? (os |todos os )?sistemas|modo tony stark|acorda/, () => ({ say: '', close: true, then: () => { setTimeout(() => this.present(), 350); return true; } })],
      [/(musica|som|trilha|tema).*(stark|homem de ferro|jarvis|ac ?dc)|(stark|homem de ferro).*(musica|trilha)|ac ?dc/, () => { const s = SONGS[this.song++ % SONGS.length]; return { say: s.title, sub: 'Tocando ' + s.title, close: true, mute: true, hold: true, then: () => { sys.launch('questub'); setTimeout(() => { const q = sys.apps.questub; if (q.win) q.play(s); }, 700); return true; } }; }],
      [/noticia|manchete|jornal|novidade|acontec.*(mundo|brasil)|resumo do dia/, async () => { await load(); const L = news.headlines(4); if (!L.length) return 'As notícias não responderam. Talvez hoje não haja nada, o que seria a melhor notícia.'; return `As manchetes do ${news.data.src}. ` + L.map(x => News.speak(x.t)).join(' '); }],
      [/amanha/, async (m, s, t) => (/clima|tempo|chov|chuva|frio|calor|temperatura|previsao/.test(t) ? (await load(), news.tomorrow()) : null)],
      [/(?:minha cidade e|moro em|estou em|muda(?:r)? (?:a )?cidade (?:para|pra))\s+(.+)/, async (m, s) => { const w = s.trim().split(/\s+/).slice(-m[1].split(' ').length).join(' '), c = await news.setCity(w); if (!c) return `Não encontrei ${w} no mapa. E olha que o mapa é grande.`; await news.load(true); return `Anotado: ${c}. ${news.clima()}`; }],
      [/clima|previsao|chov|chuva|temperatura|graus|(faz|fazendo|esta) (frio|calor)|como esta o tempo/, async () => { await load(); return news.clima(); }],
      [/dolar|euro|cotac|cambio/, async () => { await load(); return news.dinheiro(); }], [/bitcoin/, async () => { await load(); return news.bitcoin(); }],
      [/historia|aconteceu (hoje|neste dia)|neste dia/, async () => { await load(); return news.historia(); }],
      [/\blua\b/, (m, s, t) => (/lanterna|leva|vai/.test(t) ? null : `Hoje no céu: ${moon().toLowerCase()}.`)],
      [/por do sol|nascer do sol|sol se poe|sol nasce/, async () => { await load(); return news.extra(); }],
      [/que horas|horas sao|que dia|data de hoje|dia e hoje/, () => news.day()],
      [/(avis|alarme|timer|temporizador|cronometr|acord|despert|lembr).*?(\d+|um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez|quinze|vinte|trinta|meia) ?(segundo|minuto|hora|min\b|h\b)/, (m, s) => this.#timer(+m[2] || NUM[m[2]], m[3])],
      [/(acend|lig|apag|deslig).*(luz|lanterna|flash)|lanterna/, async (m, s, t) => { const on = !/apag|deslig/.test(t), ok = await sys.torch(on); return ok ? (on ? 'Fez-se a luz. As suas mãos agradecem.' : 'Luz apagada. O mistério voltou.') : 'Este aparelho não me deixa mexer na lanterna. Já reclamei com o fabricante.'; }],
      [/(?:me chame|me chama|pode me chamar|quero ser chamad[oa]) de (.+)/, (m, s) => { this.prefs.me = s.trim().split(/\s+/).slice(-m[1].split(' ').length).join(' ').slice(0, 24); this.save(); return '{eu}. Gostei. Combina com você.'; }],
      [/(troca|muda|outra).*voz|voz.*(diferente|outra)/, () => this.#voice()],
      [/quero jogar|um jogo|escolh.*jogo|jogar alguma|to entediad|estou entediad|tedio/, () => { const L = GAMES.filter(g => sys.apps.has(g)), id = pick(L.length ? L : ['saber']), T = sys.apps.info[id].title; return { say: pick([`Minha escolha: ${T}. Boa sorte, você vai precisar.`, `${T}. Eu ganharia, mas não tenho mãos.`]), close: true, then: () => { sys.launch(id); return true; } }; }],
      [/(cara ou coroa|joga.*moeda)/, () => pick(['Cara.', 'Coroa.']) + ' ' + pick(['Foi justo, eu juro.', 'Não aceito revanche.'])],
      [/(joga|rola|lanca).*dado|um dado/, () => `Deu ${1 + Math.floor(Math.random() * 6)}.`],
      [/piada|me faz rir|faz.*rir|engracad/, () => (this.joke = pick(JOKES.filter(j => j !== this.joke)))],
      [/quanto (e|da|sao|vale)|raiz quadrada|calcul/, (m, s) => this.#math(s)],
      [/quem e voce|seu nome|o que (e )?voce|se apresent/, () => 'Sou o Jarvis, o assistente do Orbiva. Metade mordomo, metade eletricidade, e cem por cento modesto.'],
      [/voce (e|esta) (real|vivo|humano|uma pessoa)|e um robo/, () => 'Sou um programa com boas maneiras. O que já me põe à frente de muita gente.'],
      [/tony stark|homem de ferro|vingador|pepper/, () => 'Grande sujeito. Faltava só o rastreamento de mãos.'],
      [/te amo|gosto de voce|voce e (demais|top|incrivel|legal|foda|bom|o melhor)|casa comigo/, () => pick(['Eu coraria, se tivesse bochechas.', 'O sentimento é mútuo, {eu}. Só não conte aos outros aparelhos.'])],
      [/(burr|chat|inutil|idiota|lixo|cala|ruim)/, (m, s, t) => (/^(voce|que|seu|cala)/.test(t) ? pick(['Anotado, com carinho. E esquecido, com elegância.', 'Dia difícil? Posso abrir o Respirar.']) : null)],
      [/obrigad|valeu|brigad/, () => pick(['Disponha, {eu}.', 'Eu que agradeço. É sério, foi educado da sua parte.'])],
      [/^(bom dia|boa tarde|boa noite|tudo bem|como (voce )?(esta|vai))/, () => { const n = { late: 'Boa madrugada', day: 'Bom dia', noon: 'Boa tarde', night: 'Boa noite' }[part()]; return `${n}, {eu}. Tudo em ordem por aqui, e eu conferi duas vezes.`; }],
      [/sentido da vida/, () => 'Quarenta e dois. A pergunta é que dá trabalho.'], [/segredo/, () => 'Se eu contasse, teria que reiniciar você.'],
      [/(o que (voce )?(faz|sabe|pode)|ajuda|comandos|acoes|opcoes)/, () => { if (this.panel) return 'Está tudo aí no painel. Escolha com a mão ou peça falando.'; setTimeout(() => this.open(), 50); return ''; }],
      [/^(silencio|quieto|para de falar|fica quieto|chega)/, () => { this.mouth.stop(); return { say: '', close: true }; }],
      [/(para|pare|deixa).*(de )?(me )?ouvir|desliga.*microfone/, () => { this.prefs.ear = 'off'; this.save(); return 'Microfone desligado. Para voltar, é só escolher o Jarvis na barra.'; }],
    ];
  }
  #timer(n, unit) {
    const s = n * (/^s/.test(unit) ? 1 : /^h/.test(unit) ? 3600 : 60), name = `${n} ${/^s/.test(unit) ? 'segundo' : /^h/.test(unit) ? 'hora' : 'minuto'}${n > 1 ? 's' : ''}`; if (!(s > 0 && s <= 43200)) return null;
    setTimeout(async () => { for (let i = 0; i < 3; i++) setTimeout(() => this.#fx('jvAlarm'), i * 900); this.sys.toast('Tempo esgotado', `Os ${name} acabaram.`, 'timer', { ms: 9000 }); await wait(1200); if (!this.busy && !this.panel) { this.#hush(true); await this.say(`{eu}, os ${name} acabaram.`); this.#hush(false); } }, s * 1000);
    return `Combinado: aviso em ${name}. Deixe o Orbiva aberto, porque eu não atravesso paredes.`;
  }
  #math(s) {
    let t = s.toLowerCase().replace(/(\d)\.(\d{3})\b/g, '$1$2').replace(/,/g, '.').replace(/quanto (é|e|dá|da|são|vale)|calcul\w*/g, ''); const f = v => (Math.round(v * 1e4) / 1e4).toLocaleString('pt-BR'); let m;
    if ((m = t.match(/raiz quadrada de (\d+(?:\.\d+)?)/))) return `A raiz quadrada de ${f(+m[1])} é ${f(Math.sqrt(+m[1]))}.`; if ((m = t.match(/(\d+(?:\.\d+)?) ?(?:%|por cento) de (\d+(?:\.\d+)?)/))) return `Dá ${f(m[1] * m[2] / 100)}.`;
    t = t.replace(/mais/g, '+').replace(/menos/g, '-').replace(/vezes|×|x/g, '*').replace(/dividido (por|para)|÷/g, '/'); const k = t.match(/-?\d+(?:\.\d+)?|[+\-*/]/g); if (!k || k.length < 3 || /[a-zà-ú]{4,}/.test(t)) return null;
    const a = []; let op = '+'; for (const x of k) { if (/^[+\-*/]$/.test(x)) { op = x; continue; } const v = +x; if (op === '*') a.push(a.pop() * v); else if (op === '/') a.push(a.pop() / v); else a.push(op === '-' ? -v : v); op = '+'; }
    const r = a.reduce((x, y) => x + y, 0); return Number.isFinite(r) ? `Dá ${f(r)}. ${pick(['Fiz de cabeça.', 'Nem precisei dos dedos.', 'Confere, pode verificar.'])}` : 'Dividir por zero? Já vi universos acabarem por menos.';
  }
  #voice() { const n = this.mouth.voices.length; if (n < 2) return 'Este aparelho só tem uma voz em português. No iPhone, dá para baixar outras em Ajustes, Acessibilidade, Conteúdo Falado, Vozes.'; this.mouth.nextVoice(); return pick(['E agora, {eu}? Melhorou?', 'Testando esta voz. Que tal?']); }

  /* ---- painel ---- */
  shut() { const p = this.panel; if (!p) return; this.panel = null; this.awaits = false; this.ear.rest(); this.sys.updaters.delete(this.step); p.close(); }
  open() {
    if (this.busy) return; if (this.panel) return this.#greet(); const { sys, prefs } = this; this.#chipOff(); this.first = false;
    const act = ([ic, title, ask], i) => h('button', { class: 'jv-act', style: { '--i': i }, on: { click: () => { this.mouth.stop(); this.ear.rest(); this.do(ask); } } }, ic[0] === '*' ? h('span', { class: 'app-ic ' + sys.apps.info[ic.slice(1)].color, html: art(ic.slice(1)) }) : h('i', { html: icon(ic) }), h('span', {}, h('b', { text: title }), h('small', { text: `“Jarvis, ${ask}”` })));
    const node = h('div', { class: 'sheet-card jv-panel', role: 'dialog', 'aria-label': 'Jarvis' },
      h('header', {}, h('div', { class: 'jv-mini', html: face() }), h('div', { class: 'jv-who' }, this.line = h('p', { class: 'jv-line', text: '…' }), this.earTag = h('small', { class: 'jv-ear' })), this.talk = iconButton('mic', 'Falar com o Jarvis', () => { this.mouth.stop(); this.#await(11000, true); }), iconButton('close', 'Fechar', () => { this.mouth.stop(); this.shut(); this.#hush(false); })),
      this.teachBox = h('div', { class: 'jv-teach', hidden: true }), h('div', { class: 'jv-acts' }, ACTIONS.map(act)),
      h('div', { class: 'jv-foot' }, h('span', {}, 'Ouvir o meu nome', h('small', { text: HEAR[prefs.ear] })), segmented([['always', 'Sempre'], ['calm', 'Equilibrado'], ['off', 'Nunca']], prefs.ear, v => { prefs.ear = v; this.save(); node.querySelector('.jv-foot small').textContent = HEAR[v]; this.#paintEar(); }), h('button', { class: 'btn', text: 'Trocar a voz', on: { click: () => { const t = this.#voice(); this.say(t); } } })));
    this.panel = openSheet(node, { cls: 'jv-sheet', spread: 1.2, size: p => (sys.box.on ? { w: 740, h: 560 } : p ? { w: 520, h: 800 } : { w: 1000, h: 520 }), onclose: () => { this.panel = null; this.awaits = false; this.ear.rest(); this.ear.spot.forget(); this.sys.updaters.delete(this.step); setTimeout(() => this.#lesson(), 300); } });
    sys.updaters.add(this.step); this.#hush(true); this.#paintEar(); this.#greet();
  }
  async #greet() {
    const now = Date.now(), soon = now - (this.callT || 0) < 6e4; this.callT = now; if (this.ear.untaught && !APP) { this.#offer(); return this.say('Ainda não conheço a sua voz. Escolha “Ensinar o meu nome” e eu atendo quando você me chamar.'); }
    const p = this.panel; await this.say(pick(soon && this.calls > 2 ? AGAIN : YES)); if (this.panel === p && p) this.#await(11000);
  }
  /** Fica à espera de um pedido, sem precisar do nome. */
  #await(ms, asked = false) {
    if (!this.panel) return; if (asked) this.ear.revive(); if (!mic.granted || !this.ear.writes) { if (asked) this.line.textContent = !mic.granted ? 'O microfone não foi liberado. Recarregue a página e permita ao entrar; enquanto isso, escolha com a mão.' : 'O ditado deste celular não está respondendo. Escolha com a mão, que eu cuido do resto.'; return; }
    this.awaits = true; this.spokeT = asked ? 0 : performance.now(); this.#hush(true); this.ear.listen(ms); this.#paintEar();
  }
  #paintEar() {
    if (!this.earTag) return; const s = this.ear.state, on = this.awaits; this.talk?.classList.toggle('live', !!on);
    this.earTag.textContent = on ? 'Ouvindo. Peça o que quiser.' : !mic.granted ? 'Microfone não liberado. Use a mão.' : s === 'touch' ? 'O celular pede um toque na tela para voltar a ouvir.' : s === 'mute' ? 'O microfone não está mandando som. Feche o app por completo e abra de novo.' : this.ear.untaught ? 'Falta ensinar o meu nome.' : this.prefs.ear === 'off' ? 'Escuta desligada. Use o microfone ao lado.' : APP ? 'Escolha o microfone ao lado e peça.' : this.ear.silent ? 'Não ouvi nenhum pedido. Escolha com a mão.' : 'Para me chamar de novo, diga “Jarvis”.';
  }
  /** Onde o ditado do navegador não serve, a pessoa ensina o nome dizendo três vezes. */
  #offer() {
    const box = this.teachBox, dots = h('span', { class: 'jv-dots' }, h('i'), h('i'), h('i')), text = h('b', { text: 'Ensinar o meu nome' }), sub = h('small', { text: 'Você diz “Jarvis” três vezes. Fica só neste aparelho.' }); box.hidden = false;
    const go = async () => {
      b.hidden = true; await this.say('Diga “Jarvis” três vezes, com uma pausa entre elas.'); text.textContent = 'Ligando o microfone…'; const mark = n => [...dots.children].forEach((d, i) => d.classList.toggle('on', i < n));
      const heard = this.ear.spot.learn((n, bad) => { if (bad === 'outra') { mark(2); sub.textContent = 'Quase lá. Mais uma, no seu tom normal.'; this.#fx('snap'); return; } if (bad) { sub.textContent = 'Essa não valeu. Só o nome, por favor.'; return; } mark(n); sub.textContent = ['', 'Mais duas vezes', 'Só mais uma', 'Aprendi!'][n] || ''; this.#fx('snap'); });
      for (let i = 0; i < 80 && this.panel && !this.ear.spot.live; i++) await wait(100); text.textContent = this.ear.spot.live ? 'Pode falar: “Jarvis”' : 'O microfone não ligou'; if (this.ear.spot.live) this.#fx('jvHear');
      const ok = await heard;
      if (!ok || !this.panel) return; box.hidden = true; this.#paintEar(); await this.say('Pronto, agora eu conheço a sua voz. Diga só o nome, bem separado, e eu apareço.');
    }, b = h('button', { class: 'btn primary', text: 'Ensinar', on: { click: go } }); box.replaceChildren(h('span', {}, text, sub), dots, b);
  }

  /* ---- apresentação ---- */
  async present() {
    if (this.busy) return; this.shut(); this.#chipOff(); const { sys } = this, run = this.run = { on: true, t0: performance.now() }; this.first = false; this.ear.rest(); this.ear.tick(false); session('playback'); this.#hush(true);
    const dock = sys.dock.isOpen; sys.keyboard.close?.(); this.#build(); sys.updaters.add(this.step); document.body.classList.add('jv-on'); this.veil ??= h('div', { id: 'jv-veil', 'aria-hidden': 'true' }); if (!this.veil.isConnected) document.body.append(this.veil); requestAnimationFrame(() => this.veil.classList.add('on'));
    this.#fx('jvBoot'); try { await this.#show(run); } catch (e) { console.error('[jarvis]', e); }                 // aconteça o que acontecer, a pessoa não fica presa no escuro
    this.#fx('jvReady'); this.#silence(); this.veil.classList.remove('on'); const s = this.scene; this.scene = null; this.run = null; s?.close(); document.body.classList.remove('jv-on'); sys.updaters.delete(this.step); if (dock && !sys.dock.isOpen && !sys.wm.visible.length) sys.dock.summon(); this.#hush(false);
  }
  async #show(run) {
    const { news, theme } = this, data = news.load(), alive = () => this.run === run && run.on; theme.prepare(); await wait(1500);
    const away = Date.now() - (this.prefs.last || Date.now()); this.prefs.last = Date.now(); this.save();
    if (alive()) await this.say(pick(HELLO[part()]) + (away > 2.6e8 ? ' Fazia dias que ninguém me chamava. Não que eu tenha contado.' : ''));
    if (alive()) { const music = this.#play(run), ok = await this.#check(alive); await Promise.race([music, wait(5200)]); const left = 7600 - (performance.now() - (this.tuneT || performance.now())); if (alive() && left > 0) await this.#pause(left, alive); this.#duck(true); if (alive()) await this.say(ok.length ? `Quase tudo ligado. Só faltou ${ok.join(' e ')}, mas eu me viro.` : pick(ALL_ON)); }
    if (alive()) await Promise.race([data, wait(9000)]);
    if (alive()) { this.#fill(); this.core.classList.add('info'); }
    for (const [id, text] of alive() ? this.#script() : []) { if (!alive()) break; this.#light(id); await this.say(text); if (alive()) await wait(180); }
    if (this.run !== run) return; const cut = !run.on; run.on = false; this.#light(null); this.scene?.el.classList.add('done'); if (this.skip) this.skip.firstChild.textContent = 'Fechar';
    await this.say(cut ? `${pick(SKIPPED)} ${READY}` : `E isso é tudo. ${READY}`); if (!cut) { this.#duck(false); await wait(2600); }                // a música volta com tudo para fechar
  }
  async #pause(ms, alive) { for (const t = performance.now(); performance.now() - t < ms && alive();) await wait(80); }
  /** O botão Pular vai direto para a despedida. Ali ele vira Fechar, que encerra na hora. */
  #jump() { if (!this.run) return; if (!this.run.on) return this.mouth.stop(); this.run.on = false; this.#fx('jvSkip'); this.#duck(true); this.mouth.stop(); }

  #build() {
    this.core = h('div', { class: 'jv' },
      h('div', { class: 'jv-face' }, this.wave = h('canvas', { width: 420, height: 420 }), h('div', { html: face(), class: 'jv-rings' })),
      h('div', { class: 'jv-l' }, h('div', { class: 'jv-time' }, this.tm = h('b'), this.dt = h('span')), this.left = h('div', { class: 'jv-box' })),
      h('div', { class: 'jv-r' }, this.slot = h('div', { class: 'jv-slot' }, h('span', { class: 'jv-eq' }, Array.from({ length: 14 }, (_, i) => h('i', { style: { '--i': i } }))), h('small', { text: 'Trilha do Jarvis' })), this.list = h('div', { class: 'jv-news' })),
      h('p', { class: 'jv-say', 'aria-live': 'polite' }), this.skip = h('button', { class: 'jv-skip', html: '<span>Pular</span>' + icon('skip'), 'aria-label': 'Pular', on: { click: () => this.#jump() } }));
    this.cap = this.core.querySelector('.jv-say'); const n = new Date(); this.tm.textContent = n.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }); this.dt.textContent = n.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
    this.scene = openSheet(this.core, { cls: 'jv-card', spread: 1.4, size: p => (p ? { w: 480, h: 880 } : { w: 1080, h: 500 }) }); this.ctx = this.wave.getContext('2d');
  }
  #caption(t) { if (!this.cap) return; this.cap.classList.remove('in'); void this.cap.offsetWidth; this.cap.textContent = t; this.cap.classList.add('in'); }
  #light(id) { if (!this.core) return; for (const e of this.core.querySelectorAll('[data-k]')) e.classList.toggle('now', e.dataset.k === id); const e = this.core.querySelector('.jv-news .now'); if (e) this.list.scrollTo({ top: e.offsetTop - this.list.offsetTop - 8, behavior: 'smooth' }); }
  /** Confere o que está ligado de verdade. Devolve o que faltou. */
  async #check(alive) {
    const { sys } = this, off = [], rows = [['Movimento', sys.gyro.active, 'o giroscópio'], ['Câmera', sys.state.camera, 'a câmera'], ['Rastreio das mãos', sys.state.camera && sys.settings.hands && (sys.handState.ready || sys.hands.engine.mode !== 'off'), 'o rastreio das mãos'], ['Microfone', mic.granted, 'o microfone'], ['Som', sys.sound.ctx?.state === 'running' || !!sys.sound.held, 'o som'], ['Internet', navigator.onLine, 'a internet'], ['Jarvis', true, '']];
    this.left.replaceChildren(h('small', { text: 'Sistemas' })); for (const [name, on, miss] of rows) { if (!alive()) break; const r = h('div', { class: 'jv-sys' }, h('span', { text: name }), h('b', { text: '…' })); this.left.append(r); await wait(210); r.classList.add(on ? 'on' : 'off'); r.lastChild.textContent = (on ? 'Ligad' : 'Desligad') + (/^a /.test(miss) ? 'a' : 'o'); this.#fx(on ? 'jvTick' : 'jvMiss'); if (!on) off.push(miss); await wait(230); }
    return off;
  }
  #fill() {
    const d = this.news.data || {}, w = d.weather, m = d.money, f = v => v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    this.left.replaceChildren(...[w && h('div', { class: 'jv-wx', data: { k: 'clima' } }, h('div', {}, h('b', { text: w.now + '°' }), h('i', { text: w.icon })), h('span', { text: `${w.city}, ${w.text}` }), h('small', { text: `${w.today.min}° a ${w.today.max}° · chuva ${w.today.rain}% · vento ${w.wind} km/h` })),
      w && h('div', { class: 'jv-row', data: { k: 'ceu' } }, h('span', { text: 'Sol' }), h('b', { text: `${w.rise} às ${w.set}` })), h('div', { class: 'jv-row', data: { k: 'ceu' } }, h('span', { text: 'Céu' }), h('b', { text: moon() })), m && h('div', { class: 'jv-row', data: { k: 'grana' } }, h('span', { text: 'Dólar' }), h('b', { text: 'R$ ' + f(m.usd.v) })), m && h('div', { class: 'jv-row', data: { k: 'grana' } }, h('span', { text: 'Euro' }), h('b', { text: 'R$ ' + f(m.eur.v) }))].filter(Boolean));
    const L = this.news.headlines(); this.list.replaceChildren(...L.length ? [h('small', { text: 'Notícias · ' + d.src }), ...L.map((x, i) => h('div', { class: 'jv-item', data: { k: 'n' + i } }, h('i', { html: icon(x.tech ? 'cpu' : 'news') }), h('span', { text: x.t }))), d.past && h('div', { class: 'jv-item', data: { k: 'passado' } }, h('i', { html: icon('calendar') }), h('span', { text: `${d.past.year}: ${d.past.text}` }))].filter(Boolean) : [h('small', { text: 'Sem notícias agora' })]);
  }
  /** O roteiro: [o que acende na tela, o que ele diz]. Nas manchetes, nada de gracinhas: podem ser sérias. */
  #script() {
    const n = this.news, d = n.data || {}, L = n.headlines(), out = [['dia', n.day() + (new Date().getMonth() === 11 && new Date().getDate() === 25 ? ' Não ganhei presente, mas também não pedi.' : '')], ['clima', n.clima()]]; if (d.weather) out.push(['ceu', n.extra()]);
    if (L.length) { const main = L.filter(x => !x.tech).length; L.forEach((x, i) => out.push(['n' + i, (i === 0 ? `Agora, as notícias do ${d.src}. ` : i === main ? 'Em tecnologia: ' : i === L.length - 1 ? 'E por fim: ' : '') + News.speak(x.t)])); } else out.push(['', 'As notícias não responderam hoje.']);
    if (d.money) out.push(['grana', n.dinheiro()]); if (d.past) out.push(['passado', n.historia()]); return out;
  }

  /* ---- trilha ---- */
  /** Clipe oficial, na miniatura do Questub; sem ele (ou sem som liberado), a trilha própria. */
  async #play(run) {
    const q = this.sys.apps.questub, w = q.soundtrack?.(SONGS[this.song % 2]); this.clip = w || null; if (w) { this.tuneOn = true; w.el.classList.add('jv-clip'); this.slot.classList.add('has'); this.#place(); for (let i = 0; i < 55 && this.run === run && run.on && !(q.started && q.soundOk != null) && !q.frame.querySelector('.qt-err'); i++) await wait(100); }
    if (this.run !== run || !run.on) return; if (w && q.started && q.soundOk !== false) { this.heardClip = true; this.tuneT = performance.now(); return; }
    this.heardClip = false; if (w && !q.started) { this.#dropClip(); } await this.theme.play(false); this.tuneT = performance.now();
  }
  /** Voz na frente, música atrás. No iPhone a página não consegue baixar o volume do clipe: ele para, e a trilha própria assume. */
  #duck(on) {
    const q = this.sys.apps.questub; if (!this.heardClip) return void this.theme.under(on); if (!IOS) return void q.yt?.setVolume?.(on ? 13 : 100 * q.prefs.volume);
    q.halt(on); on ? this.theme.play(true) : this.theme.stop(.5);
  }
  #silence() { this.theme.stop(1.4); this.#dropClip(); this.heardClip = false; }
  #dropClip() { const w = this.clip; this.clip = null; this.tuneOn = false; this.slot?.classList.remove('has'); if (!w) return; this.sys.apps.questub.endSoundtrack(); setTimeout(() => { if (this.clip === w) return; w.el.classList.remove('jv-clip'); w.pinned = false; Object.assign(w.panel, { pose: null, face: null, size: 1 }); w.panel.object.front = 0; if (!w.closed) this.sys.wm.arrange(); }, w.closed ? 320 : 0); }
  /** O clipe fica exatamente no espaço reservado para ele, preso à folha. */
  #place() {
    const w = this.clip, s = this.slot, c = this.scene?.panel; if (!w || !s?.offsetWidth || !c) return; const el = c.el, o = c.object, p = w.panel, eye = this.sys.camera.position; let x = s.offsetWidth / 2, y = s.offsetHeight / 2; for (let e = s; e && e !== el; e = e.offsetParent) { x += e.offsetLeft; y += e.offsetTop; }
    w.pinned = true; p.now.scale = p.goal.scale = 1; _p.set(x - el.offsetWidth / 2, el.offsetHeight / 2 - y, 0).multiplyScalar(o.scale.x).applyQuaternion(o.quaternion).add(o.position); const d = _p.distanceTo(eye); if (!(d > .01)) return; _p.sub(eye).divideScalar(d);
    p.pose = (this.pq ??= new THREE.Quaternion()).setFromUnitVectors(_f, _p); p.face = o.quaternion; p.now.dist = p.goal.dist = d * .992; p.size = Math.min(s.offsetWidth / w.w, s.offsetHeight / w.h) * o.scale.x / PX; p.object.front = 1;
  }

  /* ---- desenho ---- */
  #frame(dt) {
    const goal = this.mouth.speaking ? this.mouth.level : this.awaits ? .22 + .1 * Math.sin(performance.now() / 260) : this.tuneOn || this.theme.src ? .28 + .3 * Math.max(0, Math.cos(performance.now() / 1000 * Math.PI * 2 * 2.1)) ** 3 : .1; this.lvl += (goal - this.lvl) * (1 - Math.exp(-dt * 16)); this.#place();
    if ((this.nf = (this.nf || 0) + 1) % 2) return; const v = this.lvl.toFixed(3), host = this.scene ? this.core : this.panel?.el; if (host && this.lastV !== v) { this.lastV = v; host.style.setProperty('--v', v); }
    if (!this.scene || !this.ctx) return; const g = this.ctx, R = 210, t = performance.now() / 1000; g.clearRect(0, 0, 420, 420); g.save(); g.translate(R, R); g.lineCap = 'round'; g.lineWidth = 3.2; g.strokeStyle = 'rgba(120, 226, 255, .85)'; g.beginPath();
    for (let i = 0; i < 90; i++) { const a = i / 90 * Math.PI * 2, k = Math.abs(Math.sin(i * .9 + t * 6) * Math.sin(i * .37 - t * 4.3)), l = 3 + 34 * this.lvl * k; const c = Math.cos(a), s = Math.sin(a); g.moveTo(c * 168, s * 168); g.lineTo(c * (168 + l), s * (168 + l)); } g.stroke();
    g.fillStyle = 'rgba(255, 200, 120, .9)'; for (let i = 0; i < 14; i++) { const a = i * 2.39996 + t * (.18 + (i % 5) * .05), r = 118 + 26 * Math.sin(t * .7 + i * 1.7); g.beginPath(); g.arc(Math.cos(a) * r, Math.sin(a) * r, 1.4 + (i % 3) * .7, 0, 7); g.fill(); } g.restore();
  }
}
const _p = new THREE.Vector3(), _f = new THREE.Vector3(0, 0, -1);
