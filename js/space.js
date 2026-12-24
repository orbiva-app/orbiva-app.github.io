/**
 * space.js: posição do iPhone na sala, em metros, e a sala escaneada.
 *
 *   câmera + giroscópio → track-worker.js → camera.position (o mundo fica parado e a pessoa anda nele)
 *   sala escaneada      → oclusão, sombras, obstáculos e aviso de parede na sala virtual
 *
 * Só fica ligado enquanto algum app 3D precisa. Com o passthrough, tudo é desenhado na pose do quadro
 * de vídeo que está na tela, e não na mais nova: assim os objetos não escorregam sobre a imagem.
 */
import * as THREE from 'three';
import { Volume } from './room-map.js';
import { FrameClock } from './hand-tracking.js';

const D2R = Math.PI / 180, LONG = 320;
const { clamp } = THREE.MathUtils;
const memo = { get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* bloqueado */ } } };

/** Guarda a sala entre visitas. */
const disk = {
  open: () => new Promise((ok, no) => { const r = indexedDB.open('horizonos', 1); r.onupgradeneeded = () => r.result.createObjectStore('room'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }),
  async run(mode, fn) { const db = await this.open(); try { return await new Promise((ok, no) => { const t = db.transaction('room', mode), q = fn(t.objectStore('room')); t.oncomplete = () => ok(q.result); t.onerror = t.onabort = () => no(t.error); }); } finally { db.close(); } },
  save(v) { return this.run('readwrite', s => s.put(v, 'last')); },
  load() { return this.run('readonly', s => s.get('last')); },
  clear() { return this.run('readwrite', s => s.delete('last')); },
};

export class RoomSpace {
  constructor(sys) {
    this.sys = sys; this.users = new Set(); this.on = false; this.worker = null;
    this.state = 'off';                      // off · init · ok · search · lost
    this.anchored = false;                   // o mundo está preso à sala: recentrar não pode girá-lo
    this.p = new THREE.Vector3(); this.v = new THREE.Vector3(); this.poseT = 0; this.fixT = 0;
    this.yawFix = 0; this.clock = new FrameClock(); this.lag = memo.get('hz.lag', 0); this.busy = false; this.shown = 0; this.seq = 0;
    this.info = { ms: 0, hz: 0, inliers: 0, tried: 0, firm: 0, lens: null };
    this.room = null; this.volume = null; this.stored = null; this.wait = [];
    this.group = new THREE.Group(); sys.scene.add(this.group);
    this._q = new THREE.Quaternion(); this._a = new THREE.Quaternion(); this._b = new THREE.Quaternion(); this._v = new THREE.Vector3(); this._m = new THREE.Matrix4();
    this.#floor();
    this.ready = disk.load().then(r => { this.stored = r?.v === 1 ? r : null; }).catch(() => {});
  }
  get height() { return this.sys.settings.eyeHeight; }
  /** Precisa dos dois sensores: sem eles, tudo funciona como antes, com a pessoa parada. */
  get possible() { return this.sys.state.camera && this.sys.gyro.active && typeof Worker !== 'undefined' && !!window.createImageBitmap; }
  /** Mundos em que a pessoa está sentada: a vista fica presa a um ponto, mesmo que o rastreador ande. */
  get seated() { const e = this.sys.env; return !!e?.seat && e.group.visible; }
  get tracking() { return this.on && this.state === 'ok'; }

  /* ---- ligar e desligar ---- */
  /** Um app pede a posição real. fresh: começa um mapa novo (escaneamento). */
  acquire(id, { fresh = false } = {}) {
    this.users.add(id);
    if (!this.possible) return false;
    if (fresh) this.#discard();
    if (this.on) return true;
    const { gyro } = this.sys;
    this.on = true; this.fixT = performance.now(); this.p.copy(this.sys.camera.position); this.v.set(0, 0, 0);
    if (this.worker) { this.gap = true; this.state = 'search'; }              // pausa curta: o mapa continua na memória
    else {
      gyro.worldYaw = gyro.worldYawGoal; this.yaw0 = gyro.worldYaw; this.yawFix = 0;
      const saved = !fresh && this.stored, { w, h, f } = this.#dims(), at = [this.sys.camera.position.x, this.sys.camera.position.z];
      this.worker = new Worker(new URL('./track-worker.js', import.meta.url), { type: 'module' });
      this.worker.onmessage = e => this.#message(e.data);
      this.worker.onerror = e => { console.warn('[espaço]', e.message); this.#fail(); };
      this.worker.postMessage({ type: 'start', w, h, f, height: this.height, at, saved: saved?.map });
      this.state = saved ? 'search' : 'init'; this.recall = saved ? performance.now() : 0; this.busy = false;
      if (saved) this.setRoom(saved.room, { quiet: true });
    }
    this.anchored = true; this.#watch();
    return true;
  }
  release(id) {
    this.users.delete(id); if (this.users.size || !this.on) return;
    this.on = false; this.state = 'off'; this.sys.gyro.sync = null; this.#settle(false);
    if (!this.room || this.recall) this.#discard();
  }
  #fail() { this.#discard(); this.state = 'off'; this.on = false; this.#settle(false); }
  #discard() {
    this.worker?.terminate(); this.worker = null; this.on = false; this.anchored = false; this.busy = false; this.gap = false; this.recall = 0; this.want = null;
    this.setRoom(null); this.sys.gyro.sync = null; this.sys.turnPanels(-this.sys.gyro.drift); this.sys.gyro.drift = this.yawFix = 0; this.poseT = 0;
    this.sys.camera.position.set(0, this.height, 0);
  }
  /** Resolve quando a posição estiver valendo (ou quando desistir de reconhecer a sala). */
  settled() { return !this.on || this.state === 'ok' ? Promise.resolve(this.on) : Promise.race([new Promise(r => this.wait.push(r)), new Promise(r => setTimeout(r, this.recall ? 17000 : 2500, false))]); }
  /** Avisa dois quadros depois: só então a direção nova do mundo já chegou à câmera. */
  #settle(ok) { const list = this.wait.splice(0); if (list.length) requestAnimationFrame(() => requestAnimationFrame(() => list.forEach(r => r(ok)))); }

  /* ---- quadros da câmera ---- */
  #dims() {
    const v = this.sys.video, vw = v.videoWidth || 1280, vh = v.videoHeight || 720, k = LONG / Math.max(vw, vh);
    return { w: Math.round(vw * k / 2) * 2, h: Math.round(vh * k / 2) * 2, f: LONG / 2 / Math.tan(this.sys.settings.cameraFov * D2R / 2) };
  }
  #watch() {
    const v = this.sys.video; if (!v.requestVideoFrameCallback) { this.poll = true; return; }
    if (this.watching) return; this.watching = true;
    v.requestVideoFrameCallback((now, md) => { this.watching = false; if (!this.on) return; this.#watch(); this.#frame(now, md); });
  }
  #frame(now, md) {
    const { sys } = this, { gyro } = sys;
    // Quando a luz deste quadro entrou na câmera. Sem essa informação, um atraso típico; o resto é aprendido.
    const cap = this.clock.at(now, md);
    this.shown = cap;
    if (sys.state.mode === 'mr' && !sys.box.on) gyro.sync = cap - this.lag * 1000;                 // no VR Box é a imagem que gira para acompanhar a cabeça
    if (this.busy) { if (now - this.sent > 4000) this.busy = false; else return; }
    if (now - this.sent < (sys.level ? 24 : 40)) return;
    const ts = cap - this.lag * 1000, q = gyro.at(ts, this._q); if (!q) return;
    const a = gyro.at(ts - 20, this._a), b = gyro.at(ts + 20, this._b);
    (this._yq ??= new THREE.Quaternion()).setFromAxisAngle(UP, this.yaw0); q.premultiply(this._yq);
    const e = this._m.makeRotationFromQuaternion(q).elements, R = [e[0], e[4], e[8], e[1], e[5], e[9], e[2], e[6], e[10]];
    let omega = [0, 0, 0];
    if (a && b) { const d = b.clone().multiply(a.clone().invert()); if (d.w < 0) d.set(-d.x, -d.y, -d.z, -d.w); const k = 2 / .04; this._v.set(d.x * k, d.y * k, d.z * k).applyQuaternion(this._yq); omega = this._v.toArray(); }
    this.omega = Math.hypot(...omega);
    const { w, h } = this.#dims(), msg = { type: 'frame', w, h, R, t: cap / 1000, omega, seq: ++this.seq, gap: this.gap, cloud: this.cloudOn && this.seq % 5 === 0 };
    msg.mask = sys.hands.hands.filter(x => x.visible && x.area).map(x => x.area.map((v, i) => (.5 + (v - .5) / sys.camCrop) * (i % 2 ? h : w)));
    this.gap = false; this.busy = true; this.sent = now;
    const v = sys.video, W = this.want;
    if (W && !W.id && this.state === 'ok' && this.omega < W.still) { W.id = msg.anchors = this.seq; W.w = w; W.h = h; W.shot = this.#grab(v, W.size[w > h ? 0 : 1], W.size[w > h ? 1 : 0]); W.shot.catch(() => {}); }
    if (this.mainGray) { msg.gray = this.#gray(v, w, h); this.worker.postMessage(msg, [msg.gray.buffer]); return; }
    const to = this.worker;
    // Quadro direto da câmera, se o navegador der; senão, uma cópia reduzida.
    if (!this.noFrame && sys.camCrop === 1 && typeof VideoFrame !== 'undefined') { try { msg.frame = new VideoFrame(v, { timestamp: Math.round(cap * 1000) }); to.postMessage(msg, [msg.frame]); return; } catch { this.noFrame = true; msg.frame = undefined; } }
    this.#grab(v, w, h).then(bitmap => { msg.bitmap = bitmap; to.postMessage(msg, [bitmap]); }).catch(() => { this.busy = false; });
  }
  /** Com a câmera ampla do VR Box, o rastreador recebe só o meio da imagem, o mesmo recorte que a câmera normal veria: a sala salva continua valendo. */
  #cut(v) { const k = this.sys.camCrop; if (k === 1) return []; const w = v.videoWidth * k, h = v.videoHeight * k; return [Math.round((v.videoWidth - w) / 2), Math.round((v.videoHeight - h) / 2), Math.round(w), Math.round(h)]; }
  #grab(v, w, h) { const cut = this.#cut(v); return createImageBitmap(v, ...cut, { resizeWidth: w, resizeHeight: h, resizeQuality: 'medium' }).catch(() => createImageBitmap(v, ...cut)); }
  #gray(v, w, h) {
    const c = this._cv ??= document.createElement('canvas'); if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(v, ...this.#cut(v), 0, 0, w, h); const d = g.getImageData(0, 0, w, h).data, o = new Uint8Array(w * h);
    for (let i = 0, j = 0; i < o.length; i++, j += 4) o[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8; return o;
  }
  /** Pede uma foto com a pose exata e os pontos firmes daquele instante, para a IA de profundidade. */
  /** A volta fechou: o mapa do rastreador recebe a mesma correção da sala. */
  warp(fixes) { this.worker?.postMessage({ type: 'warp', fixes }); }
  /** Distâncias que a IA mediu numa foto: voltam ao rastreador para a escala não escorregar. */
  measure(fix) { this.worker?.postMessage({ type: 'measure', ...fix }); }
  snapshot(size, still, cb) { this.want = { size, still, cb, id: 0 }; }

  /* ---- posições que chegam ---- */
  #message(m) {
    if (m.type === 'nocanvas') { this.mainGray = true; this.busy = false; return; }
    if (m.type === 'noframe') { console.info('[espaço] cópia direta indisponível:', m.message); this.noFrame = true; this.busy = false; return; }
    if (m.type === 'error') { console.warn('[espaço]', m.message); this.busy = false; return; }
    if (m.type === 'saved') { this.onsaved?.(m.map); return; }
    if (m.type !== 'pose') return;
    this.busy = false; const now = performance.now(), I = this.info, ok = m.state === 'ok' && (!m.lost || m.bridge);
    I.ms += (m.ms - I.ms) * .1; I.read = (I.read || 0) + (m.read - (I.read || 0)) * .1; I.inliers = m.inliers; I.tried = m.tried; I.kfs = m.kfs; if (this._lastPose) I.hz += (1000 / Math.max(1, now - this._lastPose) - I.hz) * .1; this._lastPose = now;
    if (m.firm != null) { I.firm = m.firm; I.floor = m.firmFloor; I.lens = m.lens; }
    if (m.lag) { this.lag = clamp(this.lag + m.lag, -.12, .15); memo.set('hz.lag', +this.lag.toFixed(4)); }
    if (m.cloud) this.oncloud?.(m.cloud);
    if (m.id && this.want?.id === m.id) {
      const W = this.want; this.want = null;
      W.shot.then(bitmap => (m.anchors ? W.cb({ bitmap, w: W.w, h: W.h, R: m.R, p: m.p, f: m.f, anchors: m.anchors, probe: m.probe, tag: m.id, loose: m.bridge }) : (bitmap.close?.(), W.cb(null))), () => W.cb(null));
    }
    if (ok) {
      const t = m.t * 1000, dt = (t - this.poseT) / 1000, jump = this._v.fromArray(m.p).distanceTo(this.p) > .35 || Math.abs(wrap(m.yaw - this.yawFix)) > .12;
      if (dt > .004 && dt < .4 && !jump) this.v.lerp(this._v.clone().sub(this.p).divideScalar(dt).clampLength(0, 3), 1 - Math.exp(-dt * 10)); else this.v.set(0, 0, 0);
      this.p.fromArray(m.p); this.poseT = t; this.fixT = now;
      if (jump) { this.#turn(wrap(m.yaw - this.yawFix)); this.sys.camera.position.copy(this.p); }
      this.yawFix = m.yaw;
      if (this.state !== 'ok') { const first = this.state === 'init' || this.recall; this.state = 'ok'; if (this.recall) { this.recall = 0; this.#showRoom(true); this.sys.toast('Sala reconhecida', 'O escaneamento salvo está valendo.', 'scan'); } if (first) this.#settle(true); this.#settle(true); }
    } else if (now - this.fixT > 700 && this.state !== 'init') {
      if (this.state === 'ok') this.state = 'search';
      if (now - this.fixT > 2500 && !this.recall && this.state !== 'lost') { this.state = 'lost'; this.onlost?.(); if (!this.onlost && now - (this._warned || 0) > 15000) { this._warned = now; this.sys.hint('Perdi a posição. Aponte a câmera para onde você já esteve.', 4500); } }
      // Não é a sala salva (ou mudou demais): segue com um mapa novo, sem apagar o salvo.
      if (this.recall && now - this.recall > 14000) this.#forget('Não reconheci este lugar', 'Escaneie a sala de novo para os objetos respeitarem as paredes.');
      // Sem sala escaneada, vale mais recomeçar aqui do que ficar perdido.
      else if (!this.recall && !this.room && now - this.fixT > 6000 && !this.users.has('scan')) this.#restart();
    }
  }
  #forget(title, text) { this.stored = null; this.sys.toast(title, text, 'scan'); this.setRoom(null); this.#restart(); }
  #restart() {
    const { w, h, f } = this.#dims(), c = this.sys.camera.position;
    this.recall = 0; this.state = 'init'; this.fixT = performance.now(); this.busy = false; this.p.copy(c); this.v.set(0, 0, 0);
    this.sys.gyro.worldYaw = this.sys.gyro.worldYawGoal = this.yaw0 = this.yaw0 + this.yawFix; this.yawFix = 0; this.sys.gyro.drift = 0;
    this.worker.postMessage({ type: 'start', w, h, f, height: this.height, at: [c.x, c.z] });
  }
  /** O rumo do mundo mudou de uma vez: janelas e Dock acompanham a pessoa. */
  #turn(d) { if (Math.abs(d) < 1e-4) return; this.sys.gyro.drift += d; this.sys.turnPanels(d); }

  /* ---- quadro da tela ---- */
  update(dt) {
    const { gyro, camera, video } = this.sys;
    if (this.on) {
      if (this.poll && video.currentTime !== this._ct) { this._ct = video.currentTime; this.#frame(performance.now(), null); }
      const now = performance.now(), mr = this.sys.state.mode === 'mr' && !this.sys.box.on;
      if (gyro.sync && (!mr || now - this.shown > 260)) gyro.sync = null;                 // a câmera engasgou: volta ao sensor direto
      if (this.poseT && this.state !== 'init') {
        const ahead = clamp((mr ? this.shown : now - 8) - this.poseT, 0, 110) / 1000, goal = this._v.copy(this.p).addScaledVector(this.v, now - this.fixT < 300 ? ahead : 0);
        camera.position.lerp(goal, 1 - Math.exp(-dt * (13 + this.v.length() * 26)));
      }
      const d = wrap(this.yawFix - gyro.drift); gyro.drift += d * (1 - Math.exp(-dt * 3));
    } else if (!this.anchored && Math.abs(camera.position.y - this.height) > .001) camera.position.y += (this.height - camera.position.y) * (1 - Math.exp(-dt * 8));
    // Sentada (cama no oceano), a pessoa não sai do lugar. Ao voltar, a vista retoma a posição real.
    const seat = this.seated; if (seat) camera.position.set(0, this.height, 0); else if (this.sat && !this.on) camera.position.set(this.anchored ? this.p.x : 0, this.anchored ? this.p.y : this.height, this.anchored ? this.p.z : 0); this.sat = seat;
    if (this.occluder) this.occluder.visible = this.showRoom && !this.ghost && this.sys.state.mode === 'mr';
    if (this.guard) this.#guard(dt);
    this.shadow.visible = this.shadows > 0; if (this.shadow.visible) this.#light();
  }

  /* ---- sala ---- */
  /** Sala pronta (do escaneamento ou do disco), ou null para remover. */
  setRoom(room, { quiet = false } = {}) {
    for (const m of [this.occluder, this.catcher, this.guard]) if (m) { m.removeFromParent(); m.material.dispose(); }
    this.geo?.dispose(); this.occluder = this.catcher = this.guard = this.geo = null; this.volume = null; this.room = room || null; this.showRoom = false;
    if (room) {
      this.volume = new Volume(room.volume);
      const g = this.geo = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(room.pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(room.nor, 3)); g.setIndex(new THREE.BufferAttribute(room.idx, 1));
      // Recua a sala alguns centímetros na profundidade: o erro da medida não pode morder o que está apoiado nela.
      const back = m => { m.onBeforeCompile = s => { s.vertexShader = s.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n{ float d = length(mvPosition.xyz); vec4 far = projectionMatrix * vec4(mvPosition.xyz * (1. + (.035 + d * .012) / d), 1.); gl_Position = far; }'); }; return m; };
      this.occluder = new THREE.Mesh(g, back(new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide }))); this.occluder.renderOrder = -30;
      this.catcher = new THREE.Mesh(g, new THREE.ShadowMaterial({ opacity: .34, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })); this.catcher.receiveShadow = true; this.catcher.renderOrder = -28;
      this.guard = new THREE.Mesh(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: { uEye: { value: new THREE.Vector3() }, uK: { value: 0 }, uYaw: { value: new THREE.Vector2(Math.cos(room.yaw), Math.sin(room.yaw)) } },
        vertexShader: 'varying vec3 vW, vN; void main(){ vW = position; vN = normal; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
        fragmentShader: GRID + 'uniform vec3 uEye; uniform float uK; void main(){ if (vN.y > .6 && vW.y < .12) discard; float d = distance(vW.xz, uEye.xz), n = smoothstep(1.15, .45, d); gl_FragColor = vec4(mix(vec3(.25,.75,1.), vec3(1.,.25,.3), smoothstep(.75, .4, d)) * (grid(vW, vN, .2) * .9 + .1), n * uK); }' }));
      this.guard.renderOrder = 6; this.guard.visible = false;
      this.group.add(this.occluder, this.catcher, this.guard); this.#showRoom(!quiet);
    }
    if (!room) this.sys.apps?.onRoom?.(null);
  }
  #showRoom(on) { this.showRoom = on; if (this.catcher) this.catcher.visible = on && this.shadows > 0; if (on) this.sys.apps?.onRoom?.(this.room); }
  /** Na sala virtual, uma grade avisa quando a parede de verdade está perto. */
  #guard(dt) {
    const g = this.guard, eye = this.sys.camera.position, c = this.seated ? this.p : eye, near = this.showRoom && this.tracking && this.sys.state.mode === 'vr';
    if ((this._gt = (this._gt || 0) - dt) <= 0) {
      this._gt = .12; let d = 9; if (near) for (let a = 0; a < 6.28; a += .393) for (const y of [-.25, -.8]) d = Math.min(d, this.volume.raycast({ x: c.x, y: c.y + y, z: c.z }, { x: Math.sin(a), y: 0, z: Math.cos(a) }, 1.4));
      this.wallNear = d;
    }
    const k = near && this.wallNear < 1.1 ? 1 : 0, u = g.material.uniforms; u.uK.value += (k - u.uK.value) * (1 - Math.exp(-dt * 7)); g.visible = u.uK.value > .01; u.uEye.value.copy(c); g.position.copy(eye).sub(c);
  }
  /** Distância até a sala de verdade na direção do raio. Infinity se nada foi escaneado ali. */
  raycast(ray, max = 12) { return this.volume && this.showRoom ? this.volume.raycast(ray.origin, ray.direction, max) : Infinity; }
  /** Parede na direção do raio: { d, n }. Onde o escaneamento não chegou (perto do teto), vale a parede logo abaixo. */
  wall(ray, max = 9) {
    const { origin: o, direction: r } = ray, n = new THREE.Vector3(), side = (x, y, z) => { this.volume.normal(x, y, z, n); if (Math.abs(n.y) > .5) return false; n.y = 0; n.normalize(); if (n.x * r.x + n.z * r.z > 0) n.negate(); return n.lengthSq() > .5; };
    let d = this.raycast(ray, max); if (d < max) return side(o.x + r.x * d, o.y + r.y * d, o.z + r.z * d) ? { d, n } : null;
    const k = Math.hypot(r.x, r.z); if (!this.volume || !this.showRoom || k < .4) return null;
    for (const y of [1.5, 1.1, .8]) { d = this.raycast({ origin: { x: o.x, y, z: o.z }, direction: { x: r.x / k, y: 0, z: r.z / k } }, max); if (d < max && side(o.x + r.x / k * d, y, o.z + r.z / k * d) && o.y + r.y / k * d < (this.room?.ceilingY || 3) && o.y + r.y / k * d > y - .3) return { d: d / k, n }; }
    return null;
  }
  inside(p) { return this.volume && this.showRoom ? this.volume.sdf(p.x, p.y, p.z) : 1; }

  /* ---- sombras no chão de verdade ---- */
  #floor() {
    this.shadows = 0;
    this.shadow = new THREE.Mesh(new THREE.PlaneGeometry(9, 9).rotateX(-Math.PI / 2), new THREE.ShadowMaterial({ opacity: .36, depthWrite: false }));
    this.shadow.position.y = .003; this.shadow.receiveShadow = true; this.shadow.renderOrder = -29; this.shadow.visible = false; this.group.add(this.shadow);
  }
  /** Apps que apoiam coisas no chão ligam as sombras. */
  castShadows(on) {
    this.shadows = Math.max(0, this.shadows + (on ? 1 : -1)); const { renderer, keyLight: L, level } = this.sys, use = this.shadows > 0;
    if (use && !renderer.shadowMap.enabled) { renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap; this.sys.scene.traverse(o => { if (o.material) o.material.needsUpdate = true; }); }
    L.castShadow = use; const c = L.shadow.camera; L.shadow.mapSize.setScalar(level ? 1024 : 512); c.left = c.bottom = -4; c.right = c.top = 4; c.near = .5; c.far = 14; c.updateProjectionMatrix(); L.shadow.bias = -.0006; L.shadow.normalBias = .012; L.shadow.radius = 3;
    if (!L.target.parent) this.sys.scene.add(L.target);
    if (this.catcher) this.catcher.visible = use && this.showRoom;
  }
  #light() {
    const { camera, keyLight: L, gyro } = this.sys, x = camera.position.x - Math.sin(gyro.yaw) * 1.6, z = camera.position.z - Math.cos(gyro.yaw) * 1.6;
    const g = .25, X = Math.round(x / g) * g, Z = Math.round(z / g) * g;                    // anda em passos para a borda da sombra não tremer
    L.target.position.set(X, 0, Z); L.position.set(X + 1.3, 6, Z + 1); this.shadow.position.set(X, .003, Z);
  }

  /* ---- guardar ---- */
  /** Salva a sala junto com o mapa de pontos, para reconhecê-la na próxima visita. */
  store() {
    if (!this.room || !this.worker) return Promise.resolve(false);
    return new Promise(res => {
      const t = setTimeout(() => res(false), 9000);
      this.onsaved = map => { clearTimeout(t); this.onsaved = null; const v = { v: 1, at: Date.now(), map, room: this.room }; disk.save(v).then(() => { this.stored = v; res(true); }, e => { console.info('[espaço] não salvou:', e); res(false); }); };
      this.worker.postMessage({ type: 'save' });
    });
  }
  erase() { this.stored = null; this.setRoom(null); return disk.clear().catch(() => {}); }
}

const UP = new THREE.Vector3(0, 1, 0);
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
/** Grade em metros sobre qualquer superfície, alinhada às paredes. */
export const GRID = /* glsl */`
  varying vec3 vW, vN; uniform vec2 uYaw;
  float line1(float v, float s) { float a = abs(fract(v / s - .5) - .5) * s, w = max(fwidth(v), 1e-4); return 1. - smoothstep(.0015 + w * .4, .0035 + w * 1.4, a); }
  float grid(vec3 p, vec3 n, float s) {
    vec3 q = vec3(uYaw.x * p.x - uYaw.y * p.z, p.y, uYaw.y * p.x + uYaw.x * p.z), m = abs(vec3(uYaw.x * n.x - uYaw.y * n.z, n.y, uYaw.y * n.x + uYaw.x * n.z));
    vec2 u = m.y > m.x && m.y > m.z ? q.xz : m.x > m.z ? q.zy : q.xy;
    return max(line1(u.x, s), line1(u.y, s));
  }
`;
