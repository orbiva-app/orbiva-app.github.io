/**
 * gyroscope.js: olhar ao redor em 360° com os sensores do iPhone.
 *
 * orientação final = giro do mundo (recentrar + arraste) × sensor suavizado
 * Sem sensor (computador ou permissão negada), arrastar a tela gira a câmera.
 */
import { Euler, MathUtils, Quaternion, Vector3 } from 'three';

const DEG = Math.PI / 180;
const Y_AXIS = new Vector3(0, 1, 0);
const Z_AXIS = new Vector3(0, 0, 1);
/** A câmera traseira aponta para -Z do aparelho, não para o topo dele. */
const BACK_CAMERA = new Quaternion(-Math.SQRT1_2, 0, 0, Math.SQRT1_2);

const wrapPi = a => Math.atan2(Math.sin(a), Math.cos(a));

export class GyroscopeController {
  constructor(camera) {
    this.camera = camera;
    this.active = false;        // o sensor já entregou dados
    this.smoothing = .5;        // 0 = resposta direta, 1 = bem suave
    this.yaw = 0; this.pitch = 0; this.roll = 0;

    this.raw = new Quaternion();
    this.smooth = new Quaternion();
    this.primed = false;
    this.worldYaw = 0;          // rotação aplicada ao mundo
    this.worldYawGoal = 0;
    this.drift = 0;             // correção de rumo aprendida com a câmera (space.js)
    this.ahead = 0;             // no óculos: quantos ms adiantar o giro, para a imagem não chegar atrasada ao olho
    this.sync = null;           // instante a mostrar, em ms: o do quadro de vídeo na tela
    this.ring = Array.from({ length: 96 }, () => ({ t: -1, q: new Quaternion() })); this.head = 0;
    this.free = { yaw: 0, pitch: 0, vYaw: 0, vPitch: 0 };

    this._e = new Euler(); this._q = new Quaternion(); this._v = new Vector3();
    this._onOrient = e => this.#onOrientation(e);
  }

  /** Tem que ser chamado de forma síncrona dentro do clique (exigência do iOS 13+). */
  static async requestPermission() {
    const DOE = window.DeviceOrientationEvent;
    if (!DOE) return 'unsupported';
    if (typeof DOE.requestPermission !== 'function') return 'granted';
    try { return await DOE.requestPermission(); } catch { return 'denied'; }
  }

  start() { window.addEventListener('deviceorientation', this._onOrient, true); }

  static screenAngle() {
    return (screen.orientation?.angle ?? window.orientation ?? 0) * DEG;
  }

  #onOrientation(e) {
    if (e.alpha == null || e.beta == null || e.gamma == null) return;   // navegador sem sensor real
    this._e.set(e.beta * DEG, e.alpha * DEG, -e.gamma * DEG, 'YXZ');
    this.raw.setFromEuler(this._e)
      .multiply(BACK_CAMERA)
      .multiply(this._q.setFromAxisAngle(Z_AXIS, -GyroscopeController.screenAngle()));
    const s = this.ring[this.head = (this.head + 1) % this.ring.length], n = performance.now();
    s.t = Math.abs(n - e.timeStamp) < 120 ? e.timeStamp : n; s.q.copy(this.raw);
    if (!this.primed) {
      this.primed = true; this.active = true;
      this.smooth.copy(this.raw);
      this.worldYaw = this.worldYawGoal = -this.#yawOf(this.raw);
      this.onfirst?.();
    }
  }

  /** Orientação do sensor em um instante passado, interpolada. null se não houver registro. */
  at(t, out) {
    const { ring, head } = this, n = ring.length; let b = ring[head]; if (b.t < 0) return null;
    if (t >= b.t) return out.copy(b.q);
    for (let i = 1; i < n; i++) { const a = ring[(head - i + n) % n]; if (a.t < 0 || a.t > b.t) return null; if (a.t <= t) return out.slerpQuaternions(a.q, b.q, (t - a.t) / Math.max(1e-3, b.t - a.t)); b = a; }
    return null;
  }

  /** Para onde a cabeça estará daqui a `ahead` ms, pelo giro dos últimos 45 ms. Parada, não adivinha nada: só tremeria. */
  #guess() {
    const g = this._g ??= new Quaternion(), d = this._d ??= new Quaternion(), s = this.ring[this.head]; if (s.t < 0 || performance.now() - s.t > 120 || !this.at(s.t - 45, g)) return this.raw;
    d.copy(this.raw).multiply(g.invert()); if (d.w < 0) d.set(-d.x, -d.y, -d.z, -d.w); const w = 2 * Math.acos(Math.min(1, d.w)) / .045, k = this.ahead / 45 * MathUtils.smoothstep(w, .1, .7);
    return g.identity().slerp(d, k).multiply(this.raw);
  }

  #yawOf(q) {
    // Perto da vertical, o vetor "frente" perde o rumo; o "cima" da tela ainda o tem.
    this._v.set(0, 0, -1).applyQuaternion(q);
    if (Math.abs(this._v.y) > .94) {
      const s = this._v.y > 0 ? -1 : 1;
      this._v.set(0, s, 0).applyQuaternion(q);
    }
    return Math.atan2(-this._v.x, -this._v.z);
  }

  /** Arraste na tela, em radianos. Com sensor, só o giro horizontal faz sentido. */
  addLook(dYaw, dPitch) {
    if (this.active) { this.worldYaw += dYaw; this.worldYawGoal = this.worldYaw; return; }
    this.free.yaw += dYaw;
    this.free.pitch = MathUtils.clamp(this.free.pitch + dPitch, -1.45, 1.45);
    this.free.vYaw = dYaw; this.free.vPitch = dPitch;
  }

  /** Faz a direção atual do olhar virar a frente do mundo. */
  recenter() {
    if (this.active) this.worldYawGoal = this.worldYaw + wrapPi(-this.#yawOf(this.smooth) - this.worldYaw);
    else { this.free.yaw = 0; this.free.vYaw = 0; }
  }

  update(dt) {
    const cam = this.camera;
    if (this.active) {
      // Corte adaptativo: parado filtra o tremor, em movimento segue sem atraso.
      const to = this.ahead ? this.#guess() : this.raw, speed = this.smooth.angleTo(to) / Math.max(dt, .001);
      const cutoff = MathUtils.lerp(14, 2.2, this.smoothing) + speed * MathUtils.lerp(14, 5, this.smoothing);
      // Com o passthrough medido, vale a pose exata do quadro na tela; senão, a mais nova, suavizada.
      if (this.sync && this.at(this.sync, this._q)) this.smooth.slerp(this._q, 1 - Math.exp(-dt * 90));
      else this.smooth.slerp(to, 1 - Math.exp(-2 * Math.PI * cutoff * dt * .5));
      this.worldYaw += (this.worldYawGoal - this.worldYaw) * (1 - Math.exp(-11 * dt));
      cam.quaternion.setFromAxisAngle(Y_AXIS, this.worldYaw + this.drift).multiply(this.smooth);
    } else {
      cam.quaternion.setFromEuler(this._e.set(this.free.pitch, this.free.yaw, 0, 'YXZ'));
    }
    this._v.set(0, 0, -1).applyQuaternion(cam.quaternion);
    this.pitch = Math.asin(MathUtils.clamp(this._v.y, -1, 1));
    this.yaw = this.#yawOf(cam.quaternion);
    this._v.set(1, 0, 0).applyQuaternion(cam.quaternion);
    this.roll = Math.asin(MathUtils.clamp(this._v.y, -1, 1));
  }
}

export { wrapPi };
