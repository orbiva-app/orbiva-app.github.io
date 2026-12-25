/**
 * aim.js: descobre qual botão está sob um ponto da tela.
 *
 * O Safari erra o alvo em painéis 3D: arredonda posições em cada nível da cena. Aqui a conta é feita
 * por nós, com a mesma câmera que desenha a mira: o raio atravessa o plano de cada painel (inclusive as
 * abas inclinadas) e o ponto resultante é comparado com o leiaute dos botões, em pixels do próprio painel.
 */
import * as THREE from 'three';

export const TAPPABLE = 'button, a[href], a[data-tap], [data-tap], input, label, [data-drag]';
const PLATE = '.panel, .dock-seg, .vk-seg, .win-bar, .qt-bar, .theater .qt-pop, .theater .qt-end, .theater .qt-resume';          // partes de um painel que têm inclinação ou escala própria
const COVER = '.qt-pop, .qt-err, [data-cover], .corner .qt-player';                // cobrem o que está embaixo
const SOLID = '.panel, .qt-bar, .dock-seg, .vk-seg, .card-body';
const ALL = [TAPPABLE, PLATE, COVER, 'iframe', '.scroll', '.scroll-x'].join(', ');
const FLAT = '#toasts, #native-sheet, #home-btn, #arena-hud button, #scan-hud button';
const FRESH_MS = 140;

const clipping = new WeakMap(), maps = new WeakMap();
const clips = e => { if (e.classList.contains('qt-main')) return !e.closest('.theater');      // no cinema, os botões passam da borda da tela
  let v = clipping.get(e); if (v === undefined) { const s = getComputedStyle(e); clipping.set(e, v = s.overflowX !== 'visible' || s.overflowY !== 'visible'); } return v; };

/** Leiaute de um painel: retângulo de cada parte tocável, relativo à sua placa. */
function measure(root) {
  const old = maps.get(root), now = performance.now();
  if (old && now - old.t < FRESH_MS) return old;
  if (!old) root.addEventListener('scroll', () => { const m = maps.get(root); if (m) m.t = 0; }, { capture: true, passive: true });
  const memo = new Map([[root, { x: 0, y: 0, lx: 0, ly: 0, sx: 0, sy: 0, w: root.offsetWidth, h: root.offsetHeight, clip: null, plate: root, cover: null }]]);
  const get = e => {
    if (memo.has(e)) return memo.get(e);
    const par = e.parentElement, up = par && get(par), P = e.offsetParent, q = P && get(P); let m = null;
    if (up && q) {
      const lx = q.lx + P.clientLeft + e.offsetLeft, ly = q.ly + P.clientTop + e.offsetTop, sx = up.sx + (par === root ? 0 : par.scrollLeft), sy = up.sy + (par === root ? 0 : par.scrollTop);
      let clip = up.clip;
      if (par !== root && clips(par)) { const a = up.x, b = up.y, c = a + up.w, d = b + up.h; clip = clip ? [Math.max(clip[0], a), Math.max(clip[1], b), Math.min(clip[2], c), Math.min(clip[3], d)] : [a, b, c, d]; }
      m = { lx, ly, sx, sy, x: lx - sx, y: ly - sy, w: e.offsetWidth, h: e.offsetHeight, clip, plate: e.matches(PLATE) ? e : up.plate, cover: e.matches(COVER) ? e : up.cover };
    }
    memo.set(e, m); return m;
  };
  const plates = new Map(), items = [];
  const plate = e => {
    if (plates.has(e)) return plates.get(e);
    const b = get(e), out = { el: e, x: b.x, y: b.y, inv: null };
    if (e !== root) {
      const s = getComputedStyle(e);
      if (s.transform !== 'none') {
        const [ox, oy] = s.transformOrigin.split(' ').map(parseFloat), M = new THREE.Matrix4().fromArray(new DOMMatrixReadOnly(s.transform).toFloat64Array());
        out.inv = new THREE.Matrix4().makeTranslation(b.x + ox, b.y + oy, 0).multiply(M).multiply(new THREE.Matrix4().makeTranslation(-ox, -oy, 0)).invert();
        out.fwd = out.inv.clone().invert();
      }
    }
    plates.set(e, out); return out;
  };
  for (const e of root.querySelectorAll(ALL)) {
    const b = get(e); if (!b || !b.w || !b.h || e.closest('[aria-hidden=true], [inert]') || e.disabled) continue;
    const pl = plate(b.plate), c = b.clip; let x0 = b.x, y0 = b.y, x1 = b.x + b.w, y1 = b.y + b.h;
    if (c) { x0 = Math.max(x0, c[0]); y0 = Math.max(y0, c[1]); x1 = Math.min(x1, c[2]); y1 = Math.min(y1, c[3]); }
    if (x1 - x0 < 4 || y1 - y0 < 4) continue;                    // rolado para fora da vista
    items.push({ el: e, pl, x0: x0 - pl.x, y0: y0 - pl.y, x1: x1 - pl.x, y1: y1 - pl.y, tap: e.matches(TAPPABLE), drag: e.matches('[data-drag]'), frame: e.tagName === 'IFRAME', solid: e.matches(SOLID), cover: b.cover, isCover: e === b.cover });
  }
  const map = { t: now, root, w: root.offsetWidth, h: root.offsetHeight, plates: [...plates.values()], items };
  maps.set(root, map); return map;
}
export const forget = root => { const m = maps.get(root); if (m) m.t = 0; };

const _o = new THREE.Vector3(), _d = new THREE.Vector3(), _p = new THREE.Vector3(), _q = new THREE.Vector3(), _inv = new THREE.Matrix4();

/** Testa um painel. reach e stick em pixels da tela. */
function probe(sys, panel, x, y, reach, stick, keep) {
  const map = measure(panel.el); if (!map.w) return null;
  const { object } = panel, { W, H, f } = sys.view, ray = sys.rayFrom(x, y);
  object.updateMatrix(); _inv.copy(object.matrix).invert();
  _o.copy(ray.origin).applyMatrix4(_inv); _d.copy(ray.origin).add(ray.direction).applyMatrix4(_inv).sub(_o);
  // Do espaço do three (centro, Y para cima) para o do CSS (canto, Y para baixo).
  _o.set(_o.x + map.w / 2, map.h / 2 - _o.y, _o.z); _d.set(_d.x, -_d.y, _d.z);
  const cos = f / Math.hypot(f, x - W / 2, y - H / 2);
  for (const pl of map.plates) {
    let o = _o, d = _d;
    if (pl.inv) { o = _p.copy(_o).applyMatrix4(pl.inv); d = _q.copy(_o).add(_d).applyMatrix4(pl.inv).sub(o); }
    const t = Math.abs(d.z) < 1e-9 ? -1 : -o.z / d.z; pl.t = t; if (t <= 0) continue;
    pl.u = o.x + d.x * t - (pl.inv ? 0 : pl.x); pl.v = o.y + d.y * t - (pl.inv ? 0 : pl.y);
    pl.k = t * cos / (f * object.scale.x);                       // pixels do painel por pixel da tela
  }
  const gapOf = i => Math.hypot(Math.max(i.x0 - i.pl.u, 0, i.pl.u - i.x1), Math.max(i.y0 - i.pl.v, 0, i.pl.v - i.y1)) / i.pl.k;
  const live = map.items.filter(i => i.pl.t > 0);
  const cover = live.find(i => i.isCover && gapOf(i) === 0)?.el || null;
  let best = null, score = Infinity, area = null, areaS = Infinity, solid = false;
  for (const i of live) {
    if (cover && i.cover !== cover) continue;
    const g = gapOf(i), size = Math.sqrt((i.x1 - i.x0) * (i.y1 - i.y0));
    if (!g) { if (i.solid) solid = true; if (!i.tap && size < areaS) { areaS = size; area = i; } }
    if (!i.tap) continue;
    // Dentro de vários, vale o menor; fora de todos, o mais próximo. O já destacado resiste a tremores.
    const kept = i.el === keep && g > 0 && g <= stick, lim = i.drag ? Math.min(reach, 14) : reach; if (g > lim && !kept) continue;
    const s = kept ? -1e7 : g ? g + (i.drag ? 12 : 0) : size - 1e6;
    if (s < score) { score = s; best = { item: i, gap: g }; }
  }
  if (area?.item?.frame || area?.frame) { if (best?.gap) best = null; }
  return { panel, map, best, area: area?.el || null, solid: solid || !!cover };
}

/** Ponto da tela mais próximo da mira que já fica dentro do botão, para a mira encostar nele. */
function anchorOf(sys, r) {
  const { item: i } = r.best, w = i.x1 - i.x0, hh = i.y1 - i.y0, mx = Math.min(w * .3, 16 * i.pl.k), my = Math.min(hh * .3, 16 * i.pl.k);
  const u = Math.min(i.x1 - mx, Math.max(i.x0 + mx, i.pl.u)), v = Math.min(i.y1 - my, Math.max(i.y0 + my, i.pl.v));
  _p.set(u + (i.pl.fwd ? 0 : i.pl.x), v + (i.pl.fwd ? 0 : i.pl.y), 0); if (i.pl.fwd) _p.applyMatrix4(i.pl.fwd);
  _p.set(_p.x - r.map.w / 2, r.map.h / 2 - _p.y, _p.z).applyMatrix4(r.panel.object.matrix);
  const s = sys.project(_p); return s.front ? { x: s.x, y: s.y } : null;
}

/** Botão 2D mais próximo, para avisos e placares presos à tela. */
function nearFlat(box, x, y, reach) {
  let best = null, bg = reach;
  for (const b of box.querySelectorAll(TAPPABLE)) { const r = b.getBoundingClientRect(); if (!r.width || b.disabled) continue; const g = Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom)); if (g < bg) { bg = g; best = { b, r }; } }
  if (!best) return null;
  const { b, r } = best, mx = Math.min(r.width * .3, 16), my = Math.min(r.height * .3, 16);
  return { tap: b, snap: { x: Math.min(r.right - mx, Math.max(r.left + mx, x)), y: Math.min(r.bottom - my, Math.max(r.top + my, y)) } };
}

/**
 * O que está sob (x, y): { el, tap, snap }.
 * el: onde procurar rolagem; tap: botão; snap: onde desenhar a mira. Tudo nulo no espaço vazio.
 */
export function pickAt(sys, x, y, { reach = 0, stick = 0, keep = null, touch = false } = {}) {
  const q = sys.toScreen(x, y), box = sys.box?.on; let top = touch ? null : document.elementFromPoint(q.x, q.y); if (box) top = document.elementsFromPoint(q.x, q.y).find(e => sys.box.board.contains(e)) || null; const flat = top?.closest?.(FLAT);
  if (flat) {
    const tap = top.closest(TAPPABLE); if (tap) return { el: top, tap, snap: null };
    const n = nearFlat(flat, q.x, q.y, reach); if (n) return { el: n.tap, tap: n.tap, snap: box ? null : n.snap };
    if (flat.id !== 'toasts') return { el: top, tap: null, snap: null };       // um aviso não impede de mirar na janela atrás dele
  }
  // Folha aberta: só ela responde (e o teclado, se ela pediu um texto). O resto espera.
  const card = sys.cards.top; if (card) {
    const kb = sys.keyboard.panel, r = [kb.shown && probe(sys, kb, x, y, reach, stick, keep), probe(sys, card.panel, x, y, reach, stick, keep)].find(q => q && (q.best || q.solid));
    return r?.best ? { el: r.best.item.el, tap: r.best.item.el, snap: anchorOf(sys, r) } : { el: r?.area || card.el, tap: null, snap: null };
  }
  if (sys.state.game) return { el: null, tap: null, snap: null };
  if (sys.worldApp) reach = Math.min(reach, 12);                 // com objetos 3D em volta, só o alvo direto
  const found = [];
  for (const p of [sys.dock.panel, sys.keyboard.panel, ...sys.wm.visible.map(w => w.panel)]) {
    if (!p.shown || !p.object.visible) continue;
    const r = probe(sys, p, x, y, reach, stick, keep); if (r && (r.best || r.area || r.solid)) found.push(r);
  }
  found.sort((a, b) => b.panel.object.rank - a.panel.object.rank);
  const ok = r => ({ el: r.best.item.el, tap: r.best.item.el, snap: anchorOf(sys, r) });
  for (const r of found) {
    if (r.best && (!r.best.gap || r.best.item.el === keep || r.solid)) return ok(r);
    if (r.solid || r.area) return { el: r.area || r.panel.el, tap: null, snap: null };
  }
  const near = found.filter(r => r.best).sort((a, b) => a.best.gap - b.best.gap)[0]; if (near) return ok(near);
  const home = touch ? null : nearFlat(document.getElementById('hud'), q.x, q.y, reach);
  return home ? { el: home.tap, tap: home.tap, snap: box ? null : home.snap } : { el: null, tap: null, snap: null };
}
