/**
 * voice.js: comando de voz em português, com o reconhecimento de fala do próprio navegador.
 * No iPhone o áudio é tratado pelo Ditado da Apple, e o primeiro uso precisa de um toque com o dedo.
 * No VR Box a permissão é pedida antes, no botão que entra (allow): lá dentro ninguém alcança o aviso do iPhone.
 */
import { h, icon, iconButton } from './window-manager.js';
import { art } from './app-icons.js';
import { openSheet } from './apps.js';
import { TIPS } from './device.js';

const plain = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w\s%]/g, ' ').replace(/\s+/g, ' ').trim();
/** Palavras que levam a cada app, das mais específicas para as mais gerais. */
const APPS = [['scan', /escane|escanear/], ['saber', /sabre|ritmo|saber/], ['hoops', /basquete|cesta/], ['arena', /tiro|arena|robo|atirar/], ['pet', /bichinho|mascote|\bpet\b/], ['gallery', /galeria|fotos?|quadros?/], ['notes', /notas?|lembretes?/], ['sandbox', /sandbox|sandebox|objetos|fisica/], ['draw', /desenh/], ['worlds', /mundos?|cenarios?/], ['widgets', /widgets?|relogio|clima|calendario/], ['settings', /configurac|ajustes/], ['browser', /navegador|internet|\bsite/], ['library', /biblioteca|aplicativos|\bapps?\b/], ['questub', /quest(ub|ube|iube)?|you ?tube|videos?/]];
const WORLDS = [['bed', /\bcama\b/, 'Cama no oceano'], ['space', /espaco|planeta|galaxia/, 'Espaço'], ['sea', /fundo do oceano|\bmar\b|praia/, 'Fundo do mar'], ['bed', /oceano|chuva/, 'Cama no oceano'], ['city', /cidade|noite na cidade|predios/, 'Cidade'], ['snow', /neve|montanha|frio/, 'Neve'], ['home', /lago|inicial|normal|original/, 'Lago']];
const EXAMPLES = ['Abrir Questub', 'Tocar música para relaxar', 'Modo cinema', 'Ir para o espaço', 'Ir para a cama no oceano', 'Criar nota comprar pão', 'Pausar'];


export class Voice {
  static granted = false;
  /** Precisa rodar dentro de um toque. Liga o microfone só para o iPhone pedir a permissão e desliga em seguida. */
  static allow() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition; if (!SR || Voice.granted) return;
    const r = new SR(); r.lang = 'pt-BR'; r.onstart = () => { Voice.granted = true; r.abort(); }; r.onerror = () => {}; try { r.start(); } catch { /* sem permissão */ }
  }
  constructor(sys) { this.sys = sys; this.SR = window.SpeechRecognition || window.webkitSpeechRecognition; }
  /** take: em vez de obedecer, entrega o que foi dito (a busca do Questub usa assim). */
  open(take = null) {
    this.take = typeof take === 'function' ? take : null;
    if (!this.SR) return this.#card('Sem comando de voz aqui', TIPS.noSpeech, false);
    if (this.sys.box.on && !Voice.granted) return this.#card('O microfone não foi liberado', 'Ligue “Usar comando de voz” na tela de entrada do VR Box.', false);
    if (this.rec) return this.stop(); this.#listen();
  }
  #chip(text, cls = '') {
    if (!this.chip) { this.words = h('b'); this.sub = h('small'); this.chip = h('div', { class: 'voice-chip', role: 'status' }, h('span', { class: 'vc-mic', html: icon('mic') }), h('span', {}, this.words, this.sub)); document.body.append(this.chip); }
    this.chip.className = 'voice-chip show ' + cls; this.words.textContent = text; clearTimeout(this.hideT);
  }
  #hide(ms = 0) { clearTimeout(this.hideT); this.hideT = setTimeout(() => this.chip?.classList.remove('show'), ms); }
  #listen() {
    const { sys } = this, rec = this.rec = new this.SR(); let last = '', done = false; rec.lang = 'pt-BR'; rec.interimResults = true; rec.maxAlternatives = 3; rec.continuous = false;
    const qt = sys.apps.questub; this.wasPlaying = qt.playing === true; if (this.wasPlaying) qt.yt?.pauseVideo?.();             // o som do vídeo confundiria o microfone
    const finish = alts => { if (done) return; done = true; this.#run(alts); };
    rec.onstart = () => { Voice.granted = true; sys.sound.play('open'); this.#chip('Estou ouvindo…', 'live'); this.sub.textContent = this.take ? 'Diga o que você quer ver' : `Diga, por exemplo: “${EXAMPLES[Math.floor(Math.random() * EXAMPLES.length)]}”`; };
    rec.onresult = e => { const r = e.results[e.results.length - 1]; last = r[0].transcript; this.#chip(last, 'live'); this.sub.textContent = ''; if (r.isFinal) finish([...r].map(a => a.transcript)); };
    rec.onerror = e => {
      done = true; this.#resume(); if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { this.#hide(); this.#card('Liberar o microfone', e.error === 'not-allowed' ? 'Só na primeira vez, o celular pede um toque de verdade na tela para liberar o microfone. O que você falar é transcrito pelo serviço de ditado do navegador.' : TIPS.speechOff, true); }
      else { this.#chip(e.error === 'no-speech' ? 'Não ouvi nada' : e.error === 'network' ? 'Sem internet para reconhecer a fala' : 'O microfone parou'); this.sub.textContent = 'Escolha Voz no menu para tentar de novo.'; this.#hide(2600); }
    };
    rec.onend = () => { if (this.rec === rec) this.rec = null; if (!done && last) finish([last]); else if (!done) { this.#resume(); this.#hide(300); } };
    try { rec.start(); this.#chip('Ligando o microfone…'); this.sub.textContent = ''; clearTimeout(this.limit); this.limit = setTimeout(() => this.rec === rec && rec.stop(), 9000); } catch (e) { console.info('[voz]', e); this.rec = null; this.#resume(); this.#hide(); this.#card('Liberar o microfone', 'Só na primeira vez, o navegador pede um toque de verdade na tela para ligar o microfone.', true); }
  }
  #resume() { if (this.wasPlaying) this.sys.apps.questub.yt?.playVideo?.(); this.wasPlaying = false; }
  stop() { this.rec?.stop(); }
  #card(title, text, talk) {
    if (this.sys.box.on) { this.#chip(talk ? 'O microfone não foi liberado' : title, 'bad'); this.sub.textContent = talk ? 'Ligue “Usar comando de voz” na tela de entrada do VR Box.' : text; this.#hide(5200); return; }
    this.sheet?.close(); const close = () => { this.sheet?.close(); this.sheet = null; };
    this.sheet = openSheet(h('div', { class: 'sheet-card', role: 'dialog', 'aria-label': title }, h('header', {}, h('span', { class: 'app-ic g-red', html: art('voice') }), h('h2', { text: title }), iconButton('close', 'Fechar', close)), h('p', { text }),
      talk ? h('button', { class: 'btn primary big', text: 'Falar agora', data: { touchOnly: 'Só o primeiro uso do microfone precisa disso. Depois, basta pinçar.' }, on: { click: () => { close(); this.#listen(); } } }) : h('button', { class: 'btn primary big', text: 'Entendi', on: { click: close } })));
  }

  /** Tenta cada transcrição até uma virar comando. */
  #run(alts) {
    if (this.take) { const q = alts[0].trim(); this.take(q); this.take = null; this.#chip(`Pesquisando “${q}”`, 'ok'); this.sub.textContent = ''; this.sys.sound.play('snap'); this.#hide(2000); this.#resume(); return; }
    for (const said of alts) { const ok = this.command(said); if (ok) { this.#chip(ok, 'ok'); this.sub.textContent = `“${said.trim()}”`; this.sys.sound.play('snap'); this.#hide(2200); this.wasPlaying = false; return; } }
    this.#resume(); this.#chip('Não entendi esse pedido', 'bad'); this.sub.textContent = `“${alts[0].trim()}”. Tente: ${EXAMPLES[Math.floor(Math.random() * EXAMPLES.length)]}`; this.#hide(4200);
  }
  /** Executa um pedido em texto. Devolve o que foi feito ou null. */
  command(said) {
    const { sys } = this, t = plain(said), qt = sys.apps.questub, game = sys.arena, resume = () => this.#resume(); let m;
    const app = s => APPS.find(([, re]) => re.test(s))?.[0], title = id => sys.apps.info[id]?.title || id;
    // Com jogo aberto, só pausa e saída fazem sentido.
    if (game) { if (/^(sair|fechar|parar)/.test(t)) { game.exit(); return 'Saindo do jogo'; } if (/paus|continu/.test(t)) { game.pause(); return 'Pronto'; } return null; }
    if ((m = t.match(/^(?:criar|crie|cria|nova|fazer|faz|anotar|anota|anote|lembrar|me lembra|lembrete|nota)\b(?: de| uma| um| ai)*(?: nota| lembrete)?(?: nova| novo)?(?: de| para| com| que| dizendo)* (.+)/)) && !app(t.replace(/notas?|lembretes?/g, '')) | /nota|lembr|anot/.test(t) && m) { if (/^(notas?|lembretes?)$/.test(m[1])) { resume(); sys.launch('notes'); return 'Abrindo Notas'; } const text = said.trim().split(/\s+/).slice(-m[1].split(' ').length).join(' '); resume(); sys.launch('notes'); sys.apps.load('notes').then(n => setTimeout(() => n.create(text[0].toUpperCase() + text.slice(1)), 700)); return 'Nota colada'; }
    if ((m = t.match(/^(?:pesquis\w+|procur\w+|busc\w+|toc\w+|toqu\w+|coloc\w+|colo\w+|bot\w+|assistir|ver|quero ver|quero ouvir|ouvir)\s+(?:(?:por|pelo|pela|o|a|um|uma|os|as|videos? d[aeo]|videos?)\s+(?=\S))*(.+)/)) && !/^((em |na |no )?(tela cheia|modo cinema)|minha sala|sala virtual|mundo real)/.test(m[1]) && !(app(m[1]) && m[1].split(' ').length < 2)) {
      const play = /^(toc|toqu|coloc|colo|bot|assist|ver|quero|ouvir)/.test(t); let q = m[1].replace(/\s+(no|na|em|do) (questub|youtube|you tube|quest ub)$/, ''); sys.launch('questub'); setTimeout(() => qt.ask(q, { play }), 500); return play ? `Tocando ${q}` : `Pesquisando ${q}`;
    }
    if (/\b(vr|v r|vi ar|ve erre) ?box\b|oculos|cardboard/.test(t)) { resume(); if (/sair|fechar|desligar|tirar/.test(t)) { sys.box.exit(true); return 'Saindo do VR Box'; } sys.box.open(); return 'Modo VR Box'; }
    if (/cinema|tela cheia/.test(t)) { if (/sair|fechar|tirar/.test(t)) { sys.setTheater(null); resume(); return 'Saindo do modo cinema'; } const w = sys.wm.get('questub'); if (!w || !qt.video) return 'Abra um vídeo primeiro'; resume(); sys.setTheater(w); return 'Modo cinema'; }
    if (/^(pausa|pausar|pause|parar|para|pare)\b/.test(t)) { qt.yt?.pauseVideo?.(); return 'Vídeo pausado'; }
    if (/^(continua|continuar|continue|play|da play|voltar a tocar|despausar)/.test(t)) { qt.yt?.playVideo?.(); return 'Continuando'; }
    if (/proximo|pular|pula|seguinte/.test(t)) { qt.next(); return 'Próximo vídeo'; }
    if (/volume|som|barulho/.test(t)) { const n = t.match(/(\d+)/), yt = qt.yt, cur = yt?.getVolume?.() ?? 60, v = n ? +n[1] : /aument|mais|alto|sob/.test(t) ? cur + 25 : /diminu|menos|baix|abaix/.test(t) ? cur - 25 : /mudo|tirar|sem/.test(t) ? 0 : cur; yt?.setVolume?.(Math.max(0, Math.min(100, v))); resume(); return `Volume em ${Math.max(0, Math.min(100, Math.round(v)))}%`; }
    for (const [id, re, name] of WORLDS) if (re.test(t) && /(ir|vai|vamos|muda|trocar|troca|leva|mundo|cenario|quero|abrir|abre|fundo)/.test(t)) { resume(); sys.setWorld(id); return `Indo para: ${name}`; }
    if (/passthrough|minha sala|camera|realidade|mundo real/.test(t) && !/escane/.test(t)) { resume(); sys.setMode('mr'); return 'Mostrando a sua sala'; }
    if (/sala virtual|realidade virtual|\bvr\b/.test(t)) { resume(); sys.setMode('vr'); return 'Sala virtual'; }
    if (/recentr|centraliz|ajeitar|arrumar/.test(t)) { resume(); sys.recenter(); return 'Tudo na sua frente'; }
    if (/^(fechar|fecha|feche|sair|tirar)/.test(t)) { if (/tudo|todas|todos/.test(t)) { for (const w of [...sys.wm.list]) w.close(); return 'Tudo fechado'; } const id = app(t), w = id ? sys.wm.get(id) : sys.wm.list.at(-1); if (!w) return 'Nada para fechar'; w.close(); if (id !== 'questub') resume(); return `Fechei ${title(id || w.id)}`; }
    const id = app(t); if (id && (/^(abr|inici|jog|quero|ir|vai|mostr|escane|desenh)/.test(t) || t.split(' ').length <= 3)) { if (id === 'questub' || id === 'browser') resume(); sys.launch(id); return `Abrindo ${title(id)}`; }
    return null;
  }
}
