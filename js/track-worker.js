/**
 * track-worker.js: roda o rastreador de posição (vslam.js) fora da thread principal.
 *
 * Entra: { type: 'frame', bitmap | gray, w, h, R, t, omega, mask, anchors }
 * Sai:   { type: 'pose', t, state, p, R, yaw, … } e, a pedido, os pontos firmes daquele quadro.
 */
import { Tracker, yawOf, mul, expSO3 } from './vslam.js';

let tr = null, ctx = null, gray = null, lastLag = 0;

function toGray(bitmap, w, h) {
  if (!ctx || ctx.canvas.width !== w || ctx.canvas.height !== h) ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0, w, h); bitmap.close?.();
  const d = ctx.getImageData(0, 0, w, h).data; if (gray?.length !== w * h) gray = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < gray.length; i++, j += 4) gray[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
  return gray;
}

/**
 * Lê a luminância direto da memória do vídeo, sem passar pela GPU (que pode estar ocupada com a IA
 * de profundidade), e reduz fazendo a média de cada bloco. Lança erro se o formato não servir.
 */
async function lumaOf(frame, w, h) {
  try {
    const f = frame.format, W = frame.codedWidth, H = frame.codedHeight, planar = /^(I420|NV12|I422|I444)/.test(f || ''), rgb = /^(RGB|BGR)/.test(f || '');
    if (!planar && !rgb) throw new Error('formato ' + f);
    const size = frame.allocationSize(); if (raw?.length !== size) raw = new Uint8Array(size);
    const [{ offset, stride }] = await frame.copyTo(raw), step = rgb ? 4 : 1, g = rgb ? 1 : 0, r = frame.visibleRect || { x: 0, y: 0, width: W, height: H };
    if (gray?.length !== w * h) gray = new Uint8Array(w * h);
    const kx = r.width / w, ky = r.height / h, nx = Math.max(1, Math.round(kx)), ny = Math.max(1, Math.round(ky)), sx = nx > 4 ? 2 : 1, sy = ny > 4 ? 2 : 1;
    for (let y = 0, o = 0; y < h; y++) { const y0 = r.y + Math.floor(y * ky); for (let x = 0; x < w; x++, o++) {
      const x0 = r.x + Math.floor(x * kx); let s = 0, n = 0;
      for (let j = 0; j < ny; j += sy) for (let i = 0, q = offset + (y0 + j) * stride + x0 * step + g; i < nx; i += sx, q += sx * step) { s += raw[q]; n++; }
      gray[o] = s / n;
    } }
    return gray;
  } finally { frame.close(); }
}
let raw = null, chain = Promise.resolve();

onmessage = e => { chain = chain.then(() => handle(e.data)).catch(err => postMessage({ type: 'error', message: String(err?.message || err) })); };
async function handle(m) {
  if (m.type === 'start') {
    try { if (!new OffscreenCanvas(2, 2).getContext('2d')) throw 0; } catch { postMessage({ type: 'nocanvas' }); }
    tr = m.saved ? Tracker.load(m.saved) : new Tracker({ w: m.w, h: m.h, f: m.f, height: m.height });
    if (m.saved) tr.f = m.f; else if (m.at) { tr.p[0] = m.at[0]; tr.p[2] = m.at[1]; }
    tr.sliced = true; lastLag = 0; todo.length = 0;
  }
  else if (!tr) return;
  else if (m.type === 'floor') { tr.floorMode = m.on; if (!m.on) tr.floorSeen = tr.bridge = true; }
  // Estas duas mexem no mapa inteiro: esperam o ajuste em andamento terminar.
  else if (m.type === 'measure' || m.type === 'warp') { todo.push(m); if (!tr.job) flush(); }
  else if (m.type === 'save') postMessage({ type: 'saved', map: tr.save() });
  else if (m.type === 'frame') {
    const t0 = performance.now();
    let img;
    if (m.frame) { try { img = await lumaOf(m.frame, m.w, m.h); } catch (e) { postMessage({ type: 'noframe', message: String(e?.message || e) }); return; } }
    else try { img = m.bitmap ? toGray(m.bitmap, m.w, m.h) : m.gray; } catch (e) { postMessage({ type: 'nocanvas', message: String(e) }); return; }
    const read = performance.now() - t0;
    if (m.w !== tr.w || m.h !== tr.h) tr.resize(m.w, m.h);
    if (m.gap && tr.state === 'ok') { tr.state = 'lost'; tr.lost = 20; }         // voltou de uma pausa: a posição antiga não vale
    tr.mask = m.mask || [];
    const r = tr.process(img, m.R, m.t, m.omega), found = r.state === 'ok' && !r.lost;
    let lag = 0;
    if (m.t - lastLag > 2 && tr.lagEstimate) { lag = tr.lagEstimate * .8; tr.lag.num = tr.lag.den = 0; lastLag = m.t; }
    // Correção do rumo: diferença entre o giro resolvido e o do sensor, em torno da vertical.
    const yaw = Math.atan2(r.corr[2] - r.corr[6], r.corr[0] + r.corr[8]);
    const out = { type: 'pose', t: m.t, seq: m.seq, state: r.state, lost: r.lost, p: Array.from(r.p), yaw, lag, ms: performance.now() - t0, read, inliers: tr.stats.inliers, tried: tr.stats.tried, kfs: tr.kfs.length };
    if (tr.frame % 6 === 0) { let n = 0, b = 0; for (const p of tr.points) if (p.mature) { n++; if (p.floor) b++; } out.firm = n; out.firmFloor = b; out.lens = tr.focalByDepth; }
    if (m.cloud) { const c = []; for (const p of tr.points) if (p.seen > tr.frame - 4) c.push(p.X[0], p.X[1], p.X[2], p.mature ? 1 : 0); out.cloud = Float32Array.from(c); }
    out.bridge = !!tr.bridge && r.state === 'ok' && r.lost > 0;
    if (m.anchors) { const see = found || out.bridge; out.anchors = see ? tr.anchors() : null; out.probe = see ? tr.probe(m.anchors) : null; out.R = Array.from(mul(expSO3(0, 0, 0), r.R)); out.f = tr.f; out.id = m.anchors; }
    postMessage(out); pump();
  }
}

/* O ajuste do mapa roda nos intervalos entre os quadros, em fatias curtas: um quadro novo nunca espera por ele. */
const todo = [], tick = new MessageChannel(); let due = false;
function flush() { for (const m of todo.splice(0)) if (m.type === 'warp') tr.reshape(m.fixes); else tr.measure(m.tag, m.rho, m.sure, m.grid); }
function pump() { if (!due && (tr.job || tr.owe)) { due = true; tick.port2.postMessage(0); } }
tick.port1.onmessage = () => { due = false; if (!tr) return; tr.work(6); if (!tr.job) flush(); pump(); };
