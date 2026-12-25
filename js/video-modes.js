/**
 * video-modes.js: os modos de vídeo do Questub, num lugar só para a janela e para o cinema mostrarem as mesmas opções.
 *
 *   lugar       onde o vídeo aparece: janela, só o vídeo, miniatura ou uma sala de cinema
 *   curvatura   o quanto a tela abraça quem assiste
 *   formato     recorta as faixas pretas de filmes, vídeos antigos e vídeos em pé
 *   imagem      cores do vídeo
 *   VideoLight  a cor que o vídeo joga em volta, lida das miniaturas públicas dele
 */
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const mix = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);

export const CURVES = [[0, 'Plana'], [.35, 'Suave'], [.7, 'Curva'], [1, 'Imersiva']];
export const SHAPES = [['auto', 'Original', 'Como o vídeo foi feito'], ['wide', 'Filme', 'Tira as faixas de cima e de baixo'], ['old', 'Antigo', 'Tira as faixas dos lados (4:3)'], ['tall', 'Em pé', 'Só o meio, para vídeos de celular']];
export const RATIO = { auto: 16 / 9, wide: 2.35, old: 4 / 3, tall: 9 / 16 };
export const LOOKS = [['natural', 'Natural'], ['vivid', 'Vivo'], ['film', 'Filme'], ['night', 'Noite'], ['mono', 'Preto e branco']];
/** seat: a sala tem lugar marcado, com a tela presa na parede. Nas outras, a tela flutua e vai para onde a pessoa quiser. */
export const ROOMS = [
  { id: 'hall', name: 'Sala de cinema', note: 'Poltronas, cortina e telão', seat: true },
  { id: 'drive', name: 'Drive-in', note: 'No carro, sob as estrelas', seat: true },
  { id: 'here', name: 'Aqui mesmo', note: 'A tela flutua onde você está' },
  { id: 'space', name: 'No espaço', note: 'Em órbita de um planeta' },
  { id: 'sea', name: 'Fundo do mar', note: 'Entre peixes e corais' },
  { id: 'city', name: 'Cidade à noite', note: 'No alto dos prédios' },
  { id: 'snow', name: 'Neve', note: 'Aurora e silêncio' },
];
export const PLACES = [
  { id: 'window', name: 'Janela' }, { id: 'clean', name: 'Só o vídeo' }, { id: 'hall', name: 'Sala de cinema' }, { id: 'drive', name: 'Drive-in' }, { id: 'here', name: 'Tela flutuante' },
  { id: 'ceiling', name: 'No teto' }, { id: 'space', name: 'No espaço' }, { id: 'sea', name: 'Fundo do mar' }, { id: 'city', name: 'Cidade' }, { id: 'snow', name: 'Neve' }, { id: 'mini', name: 'Miniatura' },
];

/* ---- desenhos ---- */
/** Contorno de uma tela curva vista de dentro, num quadro w × h. k: quanto o meio afunda. */
export const bent = (w, h, k, x = 0, y = 0) => `M${x} ${y}Q${x + w / 2} ${y + 2 * k} ${x + w} ${y}L${x + w} ${y + h}Q${x + w / 2} ${y + h - 2 * k} ${x} ${y + h}Z`;
const svg = (body, cls = '') => `<svg class="vm-art ${cls}" viewBox="0 0 120 68" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${body}</svg>`;
const seats = (y, n, r, c) => Array.from({ length: n }, (_, i) => `<rect x="${(i + .5) * 120 / n - r}" y="${y}" width="${r * 2}" height="${r * 2.4}" rx="${r * .5}" fill="${c}"/>`).join('');
const dots = (list, c = '#fff') => list.map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${c}"/>`).join('');
const screen = (x, y, w, h, extra = '') => `<rect class="vm-scr" x="${x}" y="${y}" width="${w}" height="${h}" rx="2" ${extra}/>`;
const STARS = dots([[10, 9, .8], [24, 20, .6], [40, 6, .7], [57, 12, .5], [78, 5, .8], [96, 14, .6], [110, 7, .9], [104, 30, .5], [14, 34, .5]]);
const PLACE_ART = {
  window: `<rect width="120" height="68" fill="#26304a"/><rect x="16" y="10" width="62" height="46" rx="6" fill="#141a28"/>${screen(20, 14, 54, 30)}<rect x="22" y="48" width="36" height="3" rx="1.500" fill="#6d7c9c"/><rect x="82" y="10" width="24" height="46" rx="6" fill="#141a28"/><path d="M86 17h16M86 27h16M86 37h16" stroke="#4c5a78" stroke-width="5" stroke-linecap="round"/>`,
  clean: `<rect width="120" height="68" fill="#1a2136"/>${screen(6, 5, 108, 58)}`,
  hall: `<rect width="120" height="68" fill="#17080c"/><path d="M0 0h16c-3 20-3 36 0 52H0zM120 0h-16c3 20 3 36 0 52h16z" fill="#a3172c"/>${screen(20, 7, 80, 38)}${seats(49, 9, 5, '#5c1220')}${seats(57, 7, 7, '#8c1b2f')}`,
  drive: `<rect width="120" height="68" fill="#0d1636"/>${STARS}<circle cx="102" cy="14" r="5" fill="#ffeccb"/>${screen(28, 12, 64, 32)}<path d="M36 44v8M84 44v8" stroke="#55607f" stroke-width="2.500"/><path d="M0 52h120v16H0z" fill="#16241d"/><path d="M12 60c1-6 4-8 10-8s10 2 12 8zM50 62c1-7 4-9 11-9s10 2 12 9zM90 60c1-6 4-8 10-8s9 2 11 8z" fill="#c23a4b"/>`,
  here: `<rect width="120" height="68" fill="#39445c"/><path d="M0 50l30-8h60l30 8v18H0z" fill="#2a3346"/><rect x="6" y="38" width="22" height="16" rx="3" fill="#4c5872"/>${screen(28, 9, 68, 38)}<ellipse cx="62" cy="55" rx="30" ry="3" fill="#8fb6ff" opacity=".3"/>`,
  ceiling: `<rect width="120" height="68" fill="#232c45"/><path class="vm-scr" d="M30 4h60l12 22H18z"/><path d="M14 60v-8h92v8M22 52v-6a4 4 0 014-4h16a4 4 0 014 4v6" stroke="#90a2c8" stroke-width="3" fill="none" stroke-linecap="round"/><circle cx="34" cy="38" r="4" fill="#90a2c8"/>`,
  space: `<rect width="120" height="68" fill="#070a1d"/>${STARS}<circle cx="92" cy="66" r="34" fill="#235a8f"/><path d="M62 50c14-14 38-18 56-8" stroke="#7fd0ff" stroke-width="2" fill="none"/>${screen(16, 12, 62, 34)}`,
  sea: `<rect width="120" height="68" fill="#0b5470"/><path d="M0 0h120v20C90 30 30 10 0 22z" fill="#1c86a0"/>${screen(28, 12, 64, 36)}<path d="M4 68c0-10 4-10 4-20M12 68c0-8-3-9-2-16M108 68c0-12 4-10 3-22M116 68c0-8-3-8-2-14" stroke="#ff9a6b" stroke-width="3" fill="none" stroke-linecap="round"/><path d="M8 34l8-4v8zM16 34c4-5 10-5 13 0-3 5-9 5-13 0z" fill="#ffd36b"/>`,
  city: `<rect width="120" height="68" fill="#1b1140"/><path d="M0 68V34h14v-8h12v20h10V20h12v48zM120 68V30h-14V16H94v24H84v28z" fill="#0f0a28"/><path d="M4 40h4M18 32h4M40 28h4M98 24h4M110 38h4M88 48h4" stroke="#ffd27a" stroke-width="2.500"/>${screen(28, 12, 64, 36)}`,
  snow: `<rect width="120" height="68" fill="#10254a"/><path d="M0 20c30-16 50 10 120-10v14C80 40 40 12 0 34z" fill="#49e0a6" opacity=".5"/>${screen(28, 12, 64, 36)}<path d="M0 58c30-10 60 4 120-6v16H0z" fill="#e8f2ff"/>${dots([[12, 44, 1.200], [22, 30, 1], [100, 48, 1.300], [110, 34, 1], [16, 12, 1]])}`,
  mini: `<rect width="120" height="68" fill="#26304a"/><path d="M12 18h44M12 30h60M12 42h36" stroke="#4c5a78" stroke-width="6" stroke-linecap="round"/>${screen(74, 8, 38, 22)}`,
};
export const placeArt = id => svg(PLACE_ART[id] || PLACE_ART.window);
export const curveArt = k => svg(`<rect width="120" height="68" fill="#1b2338"/><path class="vm-scr" d="${bent(92, 44, k * 9, 14, 12)}"/><path d="M60 62a4 4 0 100-.1" fill="#90a2c8"/>`);
export const shapeArt = id => { const h = 44, w = Math.min(100, h * RATIO[id]), hh = w / RATIO[id]; return svg(`<rect width="120" height="68" fill="#1b2338"/>${id === 'auto' ? '' : `<rect x="${60 - 39}" y="12" width="78" height="44" rx="2" fill="#0b0f1a"/>`}${screen(60 - w / 2, 34 - hh / 2, w, hh)}`); };

/* ---- luz do vídeo ---- */
/** Cor média de um lado do quadro, puxada para as partes vivas e clareada: é a luz que a tela joga na parede. */
function tint(d, x0, x1) {
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = 0; y < 9; y++) for (let x = x0; x < x1; x++) { const i = (y * 16 + x) * 4, hi = Math.max(d[i], d[i + 1], d[i + 2]), sat = hi - Math.min(d[i], d[i + 1], d[i + 2]), w = .15 + hi / 255 + sat / 128; r += d[i] * w; g += d[i + 1] * w; b += d[i + 2] * w; n += w; }
  const c = [r / n, g / n, b / n], top = Math.max(...c, 1), k = Math.min(3, Math.max(1, 190 / top)) * .75 + .25; return c.map(v => v * k);
}
export class VideoLight {
  constructor() { this.keys = []; this.l = [60, 70, 110]; this.r = [60, 70, 110]; this.t = 0; }
  /** Lê as cores em quatro momentos do vídeo: capa, 25%, 50% e 75%. */
  load(v) {
    if (!v || this.seen === v.id) return; this.seen = v.id; this.keys = [];
    [['mqdefault', 0], ...(v.live ? [] : [['mq1', .25], ['mq2', .5], ['mq3', .75]])].forEach(([name, at]) => {
      const img = new Image(); img.crossOrigin = 'anonymous';
      img.onload = () => {
        if (this.seen !== v.id) return;
        const c = document.createElement('canvas'); c.width = 16; c.height = 9; const g = c.getContext('2d', { willReadFrequently: true });
        try { g.drawImage(img, 0, 0, 16, 9); const d = g.getImageData(0, 0, 16, 9).data; this.keys.push({ at, l: tint(d, 0, 8), r: tint(d, 8, 16) }); this.keys.sort((a, b) => a.at - b.at); } catch { /* sem leitura: fica a cor neutra */ }
      };
      img.src = `https://i.ytimg.com/vi/${v.id}/${name}.jpg`;
    });
  }
  /** k: ponto do vídeo, de 0 a 1. Devolve a cor da esquerda e a da direita, pulsando de leve como a luz de uma TV. */
  at(dt, k, playing) {
    const K = this.keys; let l = [60, 72, 120], r = l; this.t += dt;
    if (K.length) { let i = K.length - 1; while (i > 0 && K[i].at > k) i--; const a = K[i], b = K[i + 1] || a, m = b === a ? 0 : clamp((k - a.at) / (b.at - a.at), 0, 1); l = mix(a.l, b.l, m); r = mix(a.r, b.r, m); }
    const { t } = this, w = (playing ? 1 : .55) * (.82 + .1 * Math.sin(t * 2.3) + .08 * Math.sin(t * 5.1 + 1.7)), e = 1 - Math.exp(-dt * 2.4);
    this.l = mix(this.l, l, e); this.r = mix(this.r, r, e); return [this.l.map(v => v * w), this.r.map(v => v * w)];
  }
}
