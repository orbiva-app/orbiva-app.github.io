/**
 * stage.js: põe elementos HTML no espaço 3D.
 *
 * O caminho comum (CSS3DRenderer) usa uma matriz para a câmera e outra para cada painel. O Safari decide o
 * que está visível aplicando uma matriz por vez e descartando a profundidade entre elas: conclui que a janela
 * está fora da tela, não carrega as miniaturas e segura vídeos mudos (tela preta).
 * Aqui cada painel recebe uma única matriz, já com a perspectiva, e essa conta sai exata.
 */
import * as THREE from 'three';

export class StageObject extends THREE.Object3D {
  constructor(el) {
    super(); this.element = el; this.css = ''; this.z = 0; this.rank = 0; this.hiddenBehind = false;
    Object.assign(el.style, { position: 'absolute', left: '0', top: '0', transformOrigin: '0 0', pointerEvents: 'auto', userSelect: 'none', webkitUserSelect: 'none' });
    el.setAttribute('draggable', 'false');
    this.addEventListener('removed', () => el.remove());
  }
}

const DEPTH = .01;                                                // profundidade quase plana: painéis não se cortam
const _m = new THREE.Matrix4(), _c = new THREE.Matrix4(), _view = new THREE.Matrix4();

export class Stage {
  constructor(root) { this.root = root; root.style.overflow = 'hidden'; this.order = ''; }
  setSize(W, H) { this.W = W; this.H = H; }

  render(scene, camera, f) {
    const { W, H } = this, live = []; scene.updateMatrixWorld(); camera.updateMatrixWorld();
    // Câmera → pixels da tela: x' = W/2 + f·x/−z, y' = H/2 − f·y/−z, w = −z.
    _view.set(f, 0, -W / 2, 0, 0, -f, -H / 2, 0, 0, 0, DEPTH * f, DEPTH * f, 0, 0, -1, 0).multiply(camera.matrixWorldInverse);
    for (const o of scene.children) {
      const el = o.element; if (!el) continue;
      if (!o.visible) { if (o.shownAs !== 'none') { el.style.display = 'none'; o.shownAs = 'none'; } continue; }
      if (o.shownAs !== '') { el.style.display = ''; o.shownAs = ''; }
      if (el.parentNode !== this.root) this.root.append(el);
      live.push(o);
    }
    for (const o of live) { o.w = o.element.offsetWidth; o.h = o.element.offsetHeight; }      // lê tudo antes de escrever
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
    // Quem está mais perto fica na frente; no empate, a janela em uso. A mira segue esta mesma ordem.
    const top = o => o.z - (o.element.classList.contains('focus') ? .03 : 0);
    live.sort((a, b) => top(b) - top(a) || a.id - b.id); const key = live.map(o => o.id).join();
    if (key !== this.order) { this.order = key; live.forEach((o, i) => { o.rank = i + 1; o.element.style.zIndex = o.rank; }); }
  }
}
