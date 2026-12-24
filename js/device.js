/**
 * device.js: em que aparelho o Orbiva está rodando, e o que só existe em cada um.
 *
 *   iPhone            Safari ou app na Tela de Início
 *   Android           Chrome e parentes: tela cheia de verdade e tela travada de lado
 *   app do Android    o APK (pasta android/): esta mesma página, com uma ponte para o que o navegador embutido não faz
 *
 * A ponte é uma porta de mensagens que o app entrega só à página principal. Os sites abertos dentro do Orbiva não a enxergam.
 */
const ua = navigator.userAgent;
export const IOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
export const ANDROID = /Android/.test(ua);
export const APP = ANDROID && /OrbivaApp\/\d/.test(ua);

/* ---- ponte com o app ---- */
let port = null; const queue = [], heard = {};
export const on = (ev, fn) => { heard[ev] = fn; };
export function send(cmd, data) { const m = JSON.stringify({ cmd, ...data }); if (port) port.postMessage(m); else if (APP) queue.push(m); }
if (APP) addEventListener('message', e => {
  if (port || e.source || e.data !== 'orbiva' || !e.ports[0]) return;               // só o próprio app manda mensagem sem janela de origem
  port = e.ports[0]; port.onmessage = m => { let d; try { d = JSON.parse(m.data); } catch { return; } heard[d.ev]?.(d); };
  for (const m of queue.splice(0)) port.postMessage(m);
});

/* ---- tela ---- */
const full = () => !!document.fullscreenElement;
/** Precisa rodar dentro de um toque. No iPhone não existe; no app a tela já é cheia. */
export function goFull() { if (!ANDROID || APP || full() || !document.documentElement.requestFullscreen) return Promise.resolve(full()); return document.documentElement.requestFullscreen({ navigationUI: 'hide' }).then(() => true, () => false); }
/** Trava a tela de lado (ou solta). Responde se conseguiu: sem isso, vale a rotação automática do aparelho. */
export async function landscape(on) {
  if (APP) { send('landscape', { on }); return on; }
  if (!ANDROID) return false;
  if (!on) { try { screen.orientation?.unlock?.(); } catch { /* não estava travada */ } return false; }
  await goFull(); try { await screen.orientation.lock('landscape'); return true; } catch { return false; }
}
/** Um tique curto no dedo que segura o celular. */
export const buzz = ms => { if (ANDROID) navigator.vibrate?.(ms); };

/* ---- fala ---- */
/** O navegador embutido não reconhece fala. No app, quem ouve é o Android, com a mesma interface que o resto do código já usa. */
if (APP) {
  let live = null;
  window.SpeechRecognition = class {
    lang = 'pt-BR';
    start() { if (live) live.abort(); live = this; send('listen', { lang: this.lang }); }
    stop() { if (live === this) send('listen-stop'); }
    abort() { if (live !== this) return; live = null; send('listen-cancel'); this.onend?.(); }
  };
  on('speech', d => {
    const r = live; if (!r) return;
    if (d.type === 'start') r.onstart?.();
    else if (d.type === 'partial' || d.type === 'final') { if (d.text?.length) r.onresult?.({ results: [Object.assign(d.text.map(transcript => ({ transcript })), { isFinal: d.type === 'final' })] }); }
    else if (d.type === 'error') r.onerror?.({ error: d.error });
    if (d.type === 'final' || d.type === 'error') { if (live === r) live = null; r.onend?.(); }
  });
}

/* ---- textos que mudam de aparelho para aparelho ---- */
export const TIPS = {
  camera: APP ? 'Permita a câmera em Configurações › Apps › Orbiva › Permissões e abra de novo.' : IOS ? 'Permita a câmera em Ajustes › Apps › Safari › Câmera e recarregue.' : 'Toque no ícone ao lado do endereço, abra Permissões, permita a câmera e recarregue.',
  old: IOS ? 'É preciso WebGL 2 e Safari 16.4 ou mais novo. Atualize o iOS e tente de novo.' : APP ? 'Atualize o Android System WebView e o Chrome na Play Store e tente de novo.' : 'É preciso WebGL 2. Atualize o navegador e tente de novo.',
  rotate: IOS ? 'Destrave a rotação na Central de Controle' : ANDROID ? 'Ao começar, a tela trava deitada sozinha' : 'Destrave a rotação da tela',
  stuck: IOS ? 'Se a tela não girar, destrave a rotação na Central de Controle.' : 'Se a tela não girar, ligue a rotação automática do celular.',
  leave: ANDROID ? 'Para sair, use o Voltar do celular.' : 'Para sair, deixe o celular em pé.',
  noSpeech: IOS ? 'Este navegador não reconhece fala. No iPhone, use o Safari e ligue o Ditado em Ajustes, Geral, Teclado.' : 'Este navegador não reconhece fala. No Android, use o Chrome ou o app do Orbiva.',
  speechOff: IOS ? 'O ditado está desligado. No iPhone: Ajustes, Geral, Teclado, Ativar Ditado.' : ANDROID ? 'O reconhecimento de fala está desligado. Instale ou atualize o app Google na Play Store.' : 'O reconhecimento de fala está desligado neste navegador.',
};
