/**
 * stage.js: põe elementos HTML no espaço 3D.
 *
 * O caminho comum (CSS3DRenderer) usa uma matriz para a câmera e outra para cada painel. O Safari decide o
 * que está visível aplicando uma matriz por vez e descartando a profundidade entre elas: conclui que a janela
 * está fora da tela, não carrega as miniaturas e segura vídeos mudos (tela preta).
 * Aqui cada painel recebe uma única matriz, já com a perspectiva, e essa conta sai exata.
 *
 * No modo VR Box (eyes), o original vai para o olho esquerdo e um gêmeo dele (twin.js) para o direito.
 */
import * as THREE from 'three';
import { fit } from './lens.js';
import { Twin } from './twin.js';

export class StageObject extends THREE.Object3D {
  constructor(el) {
    super(); this.element = el; this.css = ''; this.z = 0; this.rank = 0; this.hiddenBehind = false;
    Object.assign(el.style, { position: 'absolute', left: '0', top: '0', transformOrigin: '0 0', pointerEvents: 'auto', userSelect: 'none', webkitUserSelect: 'none' });
    el.setAttribute('draggable', 'false');
    this.addEventListener('removed', () => el.remove());
  }
}

const DEPTH = .01;                                                // profundidade quase plana: painéis não se cortam
const _m = new THREE.Matrix4(), _c = new THREE.Matrix4(), _view = new THREE.Matrix4(), _lens = new THREE.Matrix4();

export class Stage {
  constructor(root) { this.root = root; root.style.overflow = 'hidden'; this.order = ''; this.twins = new Map(); }
  setSize(W, H) { this.W = W; this.H = H; }

  render(scene, camera, f, eyes = null) {
    const { W, H } = this, live = []; scene.updateMatrixWorld(); camera.updateMatrixWorld();
    // Câmera → pixels da tela: x' = W/2 + f·x/−z, y' = H/2 − f·y/−z, w = −z.
    _view.set(f, 0, -W / 2, 0, 0, -f, -H / 2, 0, 0, 0, DEPTH * f, DEPTH * f, 0, 0, -1, 0).multiply(camera.matrixWorldInverse);
    for (const o of scene.children) {
      const el = o.element; if (!el) continue;
      // live: o que está dentro não pode ser recarregado nem parar. Fica na página, só que invisível.
      if (!o.visible) { if (o.shownAs !== 'none') { if (o.live) { el.style.visibility = 'hidden'; if (el.parentNode !== this.root) this.root.append(el); } else el.style.display = 'none'; o.shownAs = 'none'; if (o.twin) o.twin.el.style.display = 'none'; } continue; }
      if (o.shownAs !== '') { el.style.display = ''; o.shownAs = ''; if (o.live) o.hiddenBehind = null; if (o.twin) o.twin.el.style.display = ''; }
      if (el.parentNode !== this.root) this.root.append(el);
      live.push(o);
    }
    for (const o of live) { o.w = o.element.offsetWidth; o.h = o.element.offsetHeight; }      // lê tudo antes de escrever
    if (eyes) { this.#pair(live, eyes); this.#sort(live, camera); return; }
    for (const o of live) {
      const { w, h, element: el } = o; if (!w) continue;
      _m.multiplyMatrices(_view, o.matrixWorld).multiply(_c.set(1, 0, 0, -w / 2, 0, -1, 0, h / 2, 0, 0, 1, 0, 0, 0, 0, 1));
      const e = _m.elements, d = e[3] * w / 2 + e[7] * h / 2 + e[15];     // distância do centro à câmera
      const behind = d < .02; if (behind !== o.hiddenBehind) { o.hiddenBehind = behind; el.style.visibility = behind ? 'hidden' : ''; }
      if (behind) continue;
      o.z = o.position.distanceTo(camera.position);
      let css = 'matrix3d('; for (let i = 0; i < 16; i++) css += (i ? ',' : '') + +(e[i] / d).toPrecision(8);
      if (css !== o.css) { o.css = css; el.style.transform = css + ')'; }
    }
    this.#sort(live);
  }
  /** Quem está mais perto fica na frente; no empate, a janela em uso. A mira segue esta mesma ordem. */
  #sort(live, camera) {
    if (camera) for (const o of live) o.z = o.position.distanceTo(camera.position);
    const top = o => o.z - (o.element.classList.contains('focus') ? .03 : 0) - (o.front || 0) * 99;      // front: folhas, sempre na frente
    live.sort((a, b) => top(b) - top(a) || a.id - b.id); const key = live.map(o => o.id).join();
    if (key !== this.order) { this.order = key; live.forEach((o, i) => { o.rank = i + 1; o.element.style.zIndex = o.rank; if (o.twin) o.twin.el.style.zIndex = o.rank; }); }
  }

  /** Um painel em cada olho. eyes: [{ inv, cx, root, curve }], esquerdo e direito; cx: centro da lente, em pixels da metade. */
  #pair(live, eyes) {
    const { H } = this, now = performance.now();
    for (const o of live) {
      if (!o.twin) { o.twin = new Twin(o.element, { frames: this.frames }); this.twins.set(o, o.twin); eyes[1].root.append(o.twin.el); o.fits = [new Float64Array(6), new Float64Array(6)]; o.css2 = ''; o.behind2 = null; o.twin.el.style.visibility = o.twin.el.style.display = ''; this.order = ''; }
      o.twin.sync(now);
    }
    for (const [o, t] of this.twins) if (!o.parent) { t.close(); o.twin = null; this.twins.delete(o); }
    eyes.forEach((E, n) => {
      const { cx, f, curve } = E, cy = H / 2; _view.set(f, 0, -cx, 0, 0, -f, -cy, 0, 0, 0, DEPTH * f, DEPTH * f, 0, 0, -1, 0).multiply(E.inv);
      for (const o of live) {
        const { w, h } = o; if (!w) continue; const el = n ? o.twin.el : o.element;
        _m.multiplyMatrices(_view, o.matrixWorld).multiply(_c.set(1, 0, 0, -w / 2, 0, -1, 0, h / 2, 0, 0, 1, 0, 0, 0, 0, 1));
        const e = _m.elements, d = e[3] * w / 2 + e[7] * h / 2 + e[15], behind = d < .02, key = n ? 'behind2' : 'hiddenBehind';
        if (behind !== o[key]) { o[key] = behind; el.style.visibility = behind ? 'hidden' : ''; } if (behind) continue;
        const M = fit((u, v) => { const x = u * w, y = v * h, q = e[3] * x + e[7] * y + e[15]; return q < .02 ? null : [((e[0] * x + e[4] * y + e[12]) / q - cx) / f, ((e[1] * x + e[5] * y + e[13]) / q - cy) / f]; }, curve, o.fits[n]);
        _lens.set(M[0], M[1], 0, cx - M[0] * cx - M[1] * cy + f * M[4], M[2], M[3], 0, cy - M[2] * cx - M[3] * cy + f * M[5], 0, 0, 1, 0, 0, 0, 0, 1); _m.premultiply(_lens);
        let css = 'matrix3d('; for (let i = 0; i < 16; i++) css += (i ? ',' : '') + +(e[i] / d).toPrecision(8);
        const k = n ? 'css2' : 'css'; if (css !== o[k]) { o[k] = css; el.style.transform = css + ')'; }
      }
    });
  }
  /** Saiu do VR Box: os gêmeos somem e cada painel volta a ser um só. */
  single() { for (const [o, t] of this.twins) { t.close(); o.twin = null; o.css = ''; } this.twins.clear(); }
}
