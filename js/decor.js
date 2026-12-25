/**
 * decor.js: Galeria (fotos em quadros) e Notas adesivas, presas nas paredes de verdade.
 *
 * Fotos e textos ficam só neste aparelho (IndexedDB). A posição é guardada em metros no sistema da sala
 * escaneada; quando a sala é reconhecida no dia seguinte, tudo volta para o mesmo lugar. Sem sala, a posição
 * é relativa à direção em que a pessoa começou.
 */
import * as THREE from 'three';
import { h, icon, iconButton, toggle } from './window-manager.js';
import { art } from './app-icons.js';
import { textField } from './virtual-keyboard.js';
import { store, openSheet } from './apps.js';

const { clamp } = THREE.MathUtils, UP = THREE.Object3D.DEFAULT_UP;
const PAPER = { amarelo: '#ffe27a', rosa: '#ffb0c8', azul: '#a9dcff', verde: '#b9f2b0', lilas: '#d9c2ff' };
const FRAMES = { madeira: 0x8a5a36, preto: 0x17191f, branco: 0xf2f3f6, dourado: 0xc99a3f };

/** Banco próprio, separado do da sala. */
const db = {
  open() { return this.p ??= new Promise((ok, no) => { const q = indexedDB.open('horizonos-media', 1); q.onupgradeneeded = () => q.result.createObjectStore('items', { keyPath: 'id' }); q.onsuccess = () => ok(q.result); q.onerror = () => { this.p = null; no(q.error); }; }); },
  async run(mode, fn) { const d = await this.open(); return new Promise((ok, no) => { const t = d.transaction('items', mode), q = fn(t.objectStore('items')); t.oncomplete = () => ok(q.result); t.onerror = t.onabort = () => no(t.error); }); },
  all() { return this.run('readonly', s => s.getAll()); }, put(v) { return this.run('readwrite', s => s.put(v)); }, del(id) { return this.run('readwrite', s => s.delete(id)); },
};

/** Tudo o que está pendurado. Um só para a galeria e para as notas. */
class Wall {
  constructor(sys) { this.sys = sys; this.items = []; this.group = new THREE.Group(); sys.scene.add(this.group); this.users = new Set(); this.held = null; this.sel = null; this.ready = this.#load(); this.tick = dt => this.update(dt); }
  async #load() { let list = []; try { list = await db.all(); } catch (e) { console.info('[decor]', e); } for (const d of list) this.#make(d); }
  /** who: janela ou 'keep' (sempre à vista). */
  async use(who, on) {
    if (on === this.users.has(who)) return; on ? this.users.add(who) : this.users.delete(who); const { sys } = this;
    if (on && this.users.size === 1) { sys.updaters.add(this.tick); sys.space.acquire('decor'); await this.ready; await sys.space.settled(); this.place(); }
    if (!this.users.size) { sys.updaters.delete(this.tick); sys.space.release('decor'); } this.group.visible = this.users.size > 0;
  }
  /** Qual sala escaneada está valendo agora (0: nenhuma). */
  #room() { const { space } = this.sys; return (space.room && space.stored?.at) || 0; }
  place() {
    const at = this.#room(); let lost = 0;
    for (const i of this.items) { const d = i.data, same = !d.room || d.room === at; i.m.position.fromArray(d.p); i.m.quaternion.fromArray(d.q); i.m.visible = true; if (!same) lost++; }
    if (lost && this.users.size && !this.told) { this.told = true; this.sys.hint('A sala não é a mesma de antes: alguns itens podem estar em outro lugar. Pince para arrumar.', 6000); }
  }
  save(i) { Object.assign(i.data, { p: i.m.position.toArray(), q: i.m.quaternion.toArray(), room: this.#room() }); store.set('decor.has', true); return db.put(i.data).catch(e => { console.info('[decor]', e); this.sys.toast('Não foi possível guardar', 'O navegador está sem espaço ou em aba privada.', 'warn'); }); }
  /** Lugar à frente de quem olha: parede, se houver, ou no ar. */
  spot(ray, w, hh, dist = 1.6) {
    const { space, camera } = this.sys, d = space.raycast(ray, 7), hit = space.wall(ray, 7), p = new THREE.Vector3(), n = new THREE.Vector3(), wall = !!hit;
    if (wall) { n.copy(hit.n); ray.at(hit.d, p).addScaledVector(n, .035); }
    if (!wall) { ray.at(Math.min(dist, d - .1), p); n.copy(camera.position).sub(p); n.y = 0; n.normalize(); } p.y = Math.max(p.y, hh / 2 + .03);
    return { p, q: new THREE.Quaternion().setFromAxisAngle(UP, Math.atan2(n.x, n.z)), wall };
  }
  async add(data) {
    await this.ready; const i = this.#make({ id: Date.now() + '-' + Math.random().toString(36).slice(2, 7), ...data }), { view } = this.sys, s = this.spot(this.sys.rayFrom(view.W / 2, view.H * .46, new THREE.Ray()).clone(), i.data.w, i.data.h, 1.5);
    // Ao lado do que já está ali: direita, esquerda, mais à direita…
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(s.q), hits = p => this.items.some(o => o !== i && o.m.visible && o.m.position.distanceTo(p) < (o.data.w + i.data.w) / 2 + .05); for (let n = 0; n < 24; n++) { i.m.position.copy(s.p).addScaledVector(right, (n % 2 ? 1 : -1) * Math.ceil(n / 2) * .16); if (!hits(i.m.position)) break; } i.m.quaternion.copy(s.q); i.pop = 0; i.m.visible = true; await this.save(i); this.select(i); this.sys.sound.play('snap'); return i;
  }
  #make(data) {
    const m = new THREE.Group(), i = { data, m, pop: 1, lift: 0 }; m.userData.item = i; m.visible = false; this.group.add(m); this.items.push(i);
    i.glow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({ uniforms: { uA: { value: 0 }, uS: { value: new THREE.Vector2(1, 1) } }, transparent: true, depthWrite: false, vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }', fragmentShader: 'varying vec2 vUv; uniform float uA; uniform vec2 uS; void main(){ vec2 q = abs(vUv - .5) * uS - uS * .5 + .05; float d = length(max(q, 0.)); gl_FragColor = vec4(.55, .82, 1., smoothstep(.05, .0, d) * uA); }' })); i.glow.position.z = -.004; m.add(i.glow);
    data.kind === 'photo' ? this.#photo(i) : this.#note(i); return i;
  }
  #size(i) { const d = i.data; i.body.scale.set(d.w, d.h, 1); i.glow.scale.set(d.w + .14, d.h + .14, 1); i.glow.material.uniforms.uS.value.set(d.w + .14, d.h + .14); if (i.frame) { i.frame.geometry.dispose(); i.frame.geometry = frameGeo(d.w, d.h); } }
  #photo(i) {
    const d = i.data; i.frame = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ color: FRAMES[d.frame] ?? FRAMES.madeira, roughness: .45, metalness: d.frame === 'dourado' ? .7 : .05 })); i.frame.castShadow = true;
    i.body = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: 0x20242c })); i.body.position.z = .012; i.m.add(i.frame, i.body); this.#size(i);
    createImageBitmap(d.blob, { imageOrientation: 'flipY' }).then(b => { const t = i.tex = new THREE.Texture(b); t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; t.needsUpdate = true; i.body.material.map = t; i.body.material.color.set(0xffffff); i.body.material.needsUpdate = true; }).catch(e => console.info('[foto]', e));
  }
  #note(i) { i.body = new THREE.Mesh(curled(), new THREE.MeshBasicMaterial({ transparent: true, side: THREE.DoubleSide })); i.m.add(i.body); this.#size(i); this.write(i); }
  write(i) {
    const S = 512, c = i.cv ??= Object.assign(document.createElement('canvas'), { width: S, height: S }), g = c.getContext('2d'), d = i.data; g.clearRect(0, 0, S, S); g.fillStyle = PAPER[d.color] || PAPER.amarelo; g.fillRect(0, 0, S, S); const sh = g.createLinearGradient(0, 0, 0, S); sh.addColorStop(0, 'rgba(0,0,0,.13)'); sh.addColorStop(.12, 'rgba(0,0,0,0)'); sh.addColorStop(.8, 'rgba(255,255,255,.12)'); sh.addColorStop(1, 'rgba(0,0,0,.08)'); g.fillStyle = sh; g.fillRect(0, 0, S, S);
    g.fillStyle = '#26252b'; g.textAlign = 'center'; g.textBaseline = 'middle'; const text = d.text || 'Nota vazia'; let lines, fs = 92;
    for (; fs > 26; fs -= 5) { g.font = `600 ${fs}px "Bradley Hand", "Segoe Print", "Marker Felt", "Comic Sans MS", cursive`; lines = []; let wide = false; for (const par of text.split('\n')) { let l = ''; for (const w of par.split(/\s+/)) { const n = l ? l + ' ' + w : w; if (g.measureText(w).width > S - 70) wide = true; if (g.measureText(n).width > S - 70 && l) { lines.push(l); l = w; } else l = n; } lines.push(l); } if (!wide && lines.length * fs * 1.14 < S - 80) break; }
    lines.forEach((l, n) => g.fillText(l, S / 2, S / 2 + 10 + (n - (lines.length - 1) / 2) * fs * 1.14, S - 40)); if (d.done) { g.fillStyle = 'rgba(255,255,255,.38)'; g.fillRect(0, 0, S, S); g.strokeStyle = '#2b8a4a'; g.lineCap = 'round'; g.lineWidth = 9; lines.forEach((l, n) => { const w = Math.min(S - 40, g.measureText(l).width) / 2 + 12, y = S / 2 + 12 + (n - (lines.length - 1) / 2) * fs * 1.14; g.beginPath(); g.moveTo(S / 2 - w, y + 4); g.quadraticCurveTo(S / 2, y - 7, S / 2 + w, y - 2); g.stroke(); }); g.lineWidth = 20; g.beginPath(); g.moveTo(S - 112, S - 82); g.lineTo(S - 84, S - 54); g.lineTo(S - 36, S - 118); g.stroke(); } if (!i.tex) { i.tex = new THREE.CanvasTexture(c); i.tex.colorSpace = THREE.SRGBColorSpace; i.tex.anisotropy = 4; i.body.material.map = i.tex; } i.tex.needsUpdate = true;
  }
  resize(i, k) { const d = i.data, w = clamp(d.w * k, .14, 2.6); d.h *= w / d.w; d.w = w; this.#size(i); this.save(i); }
  frame(i, f) { i.data.frame = f; i.frame.material.color.set(FRAMES[f]); i.frame.material.metalness = f === 'dourado' ? .7 : .05; this.save(i); }
  remove(i) { this.items = this.items.filter(x => x !== i); this.group.remove(i.m); i.m.traverse(o => { o.geometry?.dispose(); o.material?.dispose?.(); }); i.tex?.dispose(); db.del(i.data.id).catch(() => {}); store.set('decor.has', this.items.length > 0); if (this.sel === i) this.select(null); }
  select(i) { this.sel = i; for (const f of this.watch || []) f(i); }

  /* ---- mão ---- */
  #pick(ray) { const rc = this._rc ??= new THREE.Raycaster(); rc.ray.copy(ray); const hit = rc.intersectObjects(this.items.map(i => i.body), false)[0]; return hit && hit.distance < this.sys.space.raycast(ray, 9) + .25 ? { i: hit.object.parent.userData.item, d: hit.distance, at: hit.point } : null; }
  hover(p) { const hit = this.#pick(p.ray); if (p.hand) p.hand.hot = !!hit; this.over = hit?.i; return hit?.d; }
  down(p) { const hit = this.#pick(p.ray); if (!hit) return false; const { i } = hit; this.held = { p, i, x: p.x, y: p.y, moved: false, dist: hit.d }; this.select(i); this.sys.sound.play('grab'); return true; }
  move(p) {
    const g = this.held; if (g?.p !== p) return; if (!g.moved && Math.hypot(p.x - g.x, p.y - g.y) < 16) return; g.moved = true; const s = this.spot(p.ray, g.i.data.w, g.i.data.h, g.dist); if (p.hand) p.hand.hitDist = s.p.distanceTo(p.ray.origin);
    if (s.wall !== g.wall) { g.wall = s.wall; if (s.wall) this.sys.sound.play('snap'); } g.goal = s;
  }
  up(p) { const g = this.held; if (g?.p !== p) return; this.held = null; if (g.moved) { if (g.goal) { g.i.m.position.copy(g.goal.p); g.i.m.quaternion.copy(g.goal.q); } this.save(g.i); } this.sys.sound.play('release'); }
  update(dt) {
    if (this.held?.goal) { const k = 1 - Math.exp(-16 * dt); this.held.i.m.position.lerp(this.held.goal.p, k); this.held.i.m.quaternion.slerp(this.held.goal.q, k); }
    for (const i of this.items) { if (i.pop < 1) { i.pop = Math.min(1, i.pop + dt * 2.6); const k = 1 - (1 - i.pop) ** 3; i.m.scale.setScalar(Math.max(.001, k + Math.sin(k * Math.PI) * .10)); } const on = this.sys.worldApp === this && (i === this.sel || i === this.over); i.lift += ((on ? (i === this.sel ? .95 : .5) : 0) - i.lift) * Math.min(1, dt * 12); i.glow.material.uniforms.uA.value = i.lift; i.glow.visible = i.lift > .01; }
  }
}
const wallOf = sys => sys.decor ??= new Wall(sys);
/** Moldura: quatro ripas chanfradas. */
function frameGeo(w, hh) { const t = clamp(Math.min(w, hh) * .06, .014, .05), s = new THREE.Shape([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => new THREE.Vector2(x * (w / 2 + t), y * (hh / 2 + t)))); s.holes.push(new THREE.Path([[-1, -1], [-1, 1], [1, 1], [1, -1]].map(([x, y]) => new THREE.Vector2(x * (w / 2 - .001), y * (hh / 2 - .001))))); return new THREE.ExtrudeGeometry(s, { depth: .022, bevelEnabled: true, bevelSize: .004, bevelThickness: .005, bevelSegments: 2 }); }
/** Papel com a ponta de baixo levantada. */
function curled() { const g = new THREE.PlaneGeometry(1, 1, 8, 12), p = g.attributes.position; for (let i = 0; i < p.count; i++) { const k = .5 - p.getY(i); p.setZ(i, .004 + k ** 3 * .035 + (p.getX(i) > .2 ? (p.getX(i) - .2) * k ** 4 * .08 : 0)); } return g; }

/** Parte comum das duas janelas. */
class DecorApp {
  constructor(sys, id, title) { Object.assign(this, { sys, id, title }); }
  open() {
    const { sys } = this; this.wall = wallOf(sys); if (sys.wm.get(this.id)) { sys.worldApp = this.wall; return sys.wm.open({ id: this.id }); }
    this.wall.use(this.id, true); this.picked = h('div', { class: 'tool-row' }); this.watch = i => this.#paint(i); (this.wall.watch ??= new Set()).add(this.watch);
    const keep = toggle(store.get('decor.keep', true), 'Deixar sempre à vista', v => { store.set('decor.keep', v); });
    sys.wm.open({
      id: this.id, title: this.title, anchor: 'top', resizable: false, size: p => (p ? { w: 580, h: this.id === 'notes' ? 400 : 330 } : { w: 980, h: this.id === 'notes' ? 292 : 224 }),
      content: h('div', { class: 'panel grow' }, h('div', { class: 'win-head' }, h('h2', { text: this.title }), h('span', { class: 'tool-row', text: 'Sempre à vista' }), keep), h('div', { class: 'tool' }, this.body(), this.picked)),
      onClose: () => { this.wall.watch.delete(this.watch); if (sys.worldApp === this.wall && !['gallery', 'notes'].some(x => x !== this.id && sys.wm.get(x))) sys.worldApp = null; if (store.get('decor.keep', true) && this.wall.items.length) this.wall.use('keep', true); else this.wall.use('keep', false); this.wall.use(this.id, false); this.wall.select(null); },
      onMinimize: () => { if (sys.worldApp === this.wall) sys.worldApp = null; }, onRestore: () => { sys.worldApp = this.wall; },
    });
    sys.worldApp = this.wall; this.#paint(this.wall.sel);
  }
  /** Volta com o que ficou pendurado, sem abrir janela. */
  async restore() { this.wall = wallOf(this.sys); await this.wall.ready; if (this.wall.items.length) this.wall.use('keep', true); }
  onRoom() { this.wall?.users.size && this.wall.place(); }
  #paint(i) {
    if (i && (i.data.kind === 'photo') !== (this.id === 'gallery')) i = null; const b = (ic, text, fn, c = '') => h('button', { class: 'btn ' + c, html: icon(ic), 'aria-label': text, on: { click: fn } }, text);
    this.picked.replaceChildren(...(i ? [b('minus', 'Menor', () => this.wall.resize(i, 1 / 1.2)), b('plus', 'Maior', () => this.wall.resize(i, 1.2)), ...this.extra(i), b('trash', 'Apagar', () => { this.wall.remove(i); this.sys.sound.play('close'); }, 'danger')] : [h('span', { class: 'tool-tip', text: this.empty })])); this.onPick?.(i);
  }
}

export class Gallery extends DecorApp {
  constructor(sys) { super(sys, 'gallery', 'Galeria'); this.empty = 'Pince um quadro para mover. Perto da parede ele se prende sozinho.'; }
  body() { return h('div', { class: 'tool-row' }, h('button', { class: 'btn primary', html: icon('photo'), on: { click: () => this.choose() } }, 'Adicionar fotos')); }
  extra(i) { return Object.entries(FRAMES).map(([k, c]) => h('button', { class: 'pet-dot' + (i.data.frame === k ? ' on' : ''), 'aria-label': 'Moldura ' + k, style: { background: '#' + c.toString(16).padStart(6, '0') }, on: { click: e => { this.wall.frame(i, k); for (const x of e.currentTarget.parentNode.querySelectorAll('.pet-dot')) x.classList.toggle('on', x === e.currentTarget); } } })); }
  /** Fotografar funciona só com a mão. Já o álbum do celular, por regra dele, só abre com um toque de verdade na tela. */
  choose() {
    if (this.sys.box.on) return this.#snap();
    this.sheet?.close(); const input = h('input', { type: 'file', accept: 'image/*', multiple: true, class: 'file-in', on: { change: () => { const f = [...input.files].slice(0, 12); this.sheet?.close(); this.sheet = null; this.#add(f); } } });
    this.sheet = openSheet(h('div', { class: 'sheet-card', role: 'dialog', 'aria-label': 'Adicionar fotos' }, h('header', {}, h('span', { class: 'app-ic g-violet', html: art('gallery') }), h('h2', { text: 'Adicionar fotos' }), iconButton('close', 'Fechar', () => { this.sheet?.close(); this.sheet = null; })),
      h('p', { text: 'Tire uma foto do que está na sua frente ou use as que já estão no celular. Elas ficam só neste aparelho.' }),
      h('button', { class: 'btn primary big', html: icon('camera'), on: { click: () => { this.sheet?.close(); this.sheet = null; this.#snap(); } } }, 'Fotografar agora'),
      h('label', { class: 'btn big file-btn', data: { touchOnly: 'O celular só abre o seu álbum com um toque de verdade na tela.' } }, 'Escolher do álbum', input)));
  }
  /** No VR Box ninguém alcança as fotos do iPhone. Em vez delas, a câmera fotografa o que a pessoa está vendo. */
  async #snap() {
    const { sys } = this, v = sys.video; if (!sys.state.camera || !v.videoWidth) return sys.toast('Sem câmera', 'Adicione as fotos antes de entrar no VR Box.', 'camera'); if (this.snapping) return; this.snapping = true;
    for (const n of [3, 2, 1]) { sys.hint(`Olhe para o que vai virar quadro: ${n}`, 1300); sys.sound.play('tick'); await new Promise(r => setTimeout(r, 1000)); }
    const k = sys.camCrop, w = v.videoWidth * k, hh = v.videoHeight * k, c = Object.assign(document.createElement('canvas'), { width: Math.round(w), height: Math.round(hh) }); c.getContext('2d').drawImage(v, (v.videoWidth - w) / 2, (v.videoHeight - hh) / 2, w, hh, 0, 0, c.width, c.height);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', .9)); this.snapping = false; sys.sound.play('snap'); if (blob) this.#add([blob]);
  }
  async #add(files) {
    let n = 0, bad = 0; for (const f of files) {
      try {
        const src = await createImageBitmap(f, { imageOrientation: 'from-image' }), k = Math.min(1, 1280 / Math.max(src.width, src.height)), c = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(src.width * k)), height: Math.max(1, Math.round(src.height * k)) }); c.getContext('2d').drawImage(src, 0, 0, c.width, c.height); src.close();
        const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', .86)), a = c.width / c.height, L = .62; await this.wall.add({ kind: 'photo', blob, w: a > 1 ? L : L * a, h: a > 1 ? L / a : L, frame: Object.keys(FRAMES)[(this.wall.items.length) % 4] }); n++;
      } catch (e) { console.info('[foto]', e); bad++; }
    }
    if (n) this.sys.toast(n > 1 ? `${n} quadros pendurados` : 'Quadro pendurado', 'Pince para mover para outra parede.', 'photo'); if (bad) this.sys.toast('Uma foto não abriu', 'O formato não é aceito pelo navegador.', 'warn');
  }
}

export class Notes extends DecorApp {
  constructor(sys) { super(sys, 'notes', 'Notas'); this.color = 'amarelo'; this.empty = 'Pince uma nota para mover ou editar.'; }
  body() {
    this.field = textField(this.sys, { placeholder: 'Escreva o lembrete', iconName: 'note', label: 'Texto da nota', onSubmit: v => this.commit(v) }); Object.assign(this.field.el.style, { flex: '1', minWidth: '210px' });
    this.dots = h('div', { class: 'pet-dots' }, Object.entries(PAPER).map(([k, c]) => h('button', { class: 'pet-dot' + (k === this.color ? ' on' : ''), 'aria-label': 'Papel ' + k, data: { k }, style: { background: c }, on: { click: () => { this.color = k; this.#dots(); const i = this.edit; if (i) { i.data.color = k; this.wall.write(i); this.wall.save(i); } } } })));
    return h('div', { class: 'tool-row' }, this.field.el, this.dots, this.go = h('button', { class: 'btn primary', html: icon('plus'), on: { click: () => this.commit(this.field.value.trim()) } }, 'Colar'));
  }
  #dots() { for (const x of this.dots.children) x.classList.toggle('on', x.dataset.k === this.color); }
  extra(i) { return [h('button', { class: 'btn', html: icon(i.data.done ? 'undo' : 'check'), on: { click: () => { i.data.done = !i.data.done; this.wall.write(i); this.wall.save(i); this.wall.select(i); this.sys.sound.play(i.data.done ? 'install' : 'snap'); } } }, i.data.done ? 'Reabrir' : 'Feito')]; }
  onPick(i) { this.edit = i; if (!this.field) return; if (i) { this.field.set(i.data.text); this.color = i.data.color; this.#dots(); } this.go.lastChild.textContent = i ? 'Salvar' : 'Colar'; }
  /** Salva a nota escolhida ou cola uma nova. */
  async commit(text) {
    if (!text) return this.sys.hint('Escreva alguma coisa primeiro.', 2200); const i = this.edit; if (i) { i.data.text = text; this.wall.write(i); await this.wall.save(i); this.sys.sound.play('snap'); this.wall.select(null); this.field.set(''); return; }
    await this.create(text);
  }
  async create(text) { this.wall ??= wallOf(this.sys); await this.wall.add({ kind: 'note', text, color: this.color, w: .26, h: .26 }); this.wall.select(null); this.field?.set(''); }
}
