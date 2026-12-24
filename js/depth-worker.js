/**
 * depth-worker.js: transforma fotos da câmera em profundidade (Depth Anything V2 Small, licença
 * Apache 2.0) e funde tudo no mapa 3D da sala (room-map.js). Nada sai do aparelho: só o modelo é baixado.
 *
 * Usa a GPU (WebGPU, iOS 26 ou mais novo). Sem ela, roda na CPU com imagem menor, mais devagar.
 */
import { RoomMap } from './room-map.js';

const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
const MODEL = 'https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/4472b7362082ad9968fee890ca0f1e5aca36b93d/onnx/';
const MEAN = [.485, .456, .406], STD = [.229, .224, .225];

let ort, session, ep = '', size = [448, 252], fine = false, room = null, ctx = null, lastMesh = 0, meshMs = 0, dirty = 0, queue = Promise.resolve();

/** Baixa com progresso e guarda no cache do navegador: da segunda vez abre na hora. */
async function download(url, onProgress) {
  let cache = null; try { cache = await caches.open('hz-models'); const hit = await cache.match(url); if (hit) { onProgress(1); return await hit.arrayBuffer(); } } catch { /* sem cache */ }
  const res = await fetch(url); if (!res.ok) throw new Error('modelo ' + res.status);
  const total = +res.headers.get('content-length') || 20e6, reader = res.body.getReader(), parts = []; let n = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); n += value.length; onProgress(Math.min(.99, n / total)); }
  const all = new Uint8Array(n); let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
  try { await cache?.put(url, new Response(all.slice(0), { headers: { 'content-type': 'application/octet-stream' } })); } catch { /* sem espaço */ }
  return all.buffer;
}

async function init({ gpu = true, fine: f = false }) {
  fine = f;
  const progress = k => postMessage({ type: 'progress', k }); let last;
  const plans = [];
  if (gpu && navigator.gpu) { const a = await navigator.gpu.requestAdapter().catch(() => null); if (a) plans.push(['webgpu', a.features.has('shader-f16') ? 'model_q4f16.onnx' : 'model_q4.onnx', fine ? [616, 350] : [448, 252]]); }
  plans.push(['wasm', 'model_q4.onnx', fine ? [308, 168] : [252, 140]]);
  for (const [name, file, dims] of plans) {
    try {
      const [mod, buf] = await Promise.all([import(ORT + (name === 'webgpu' ? 'ort.webgpu.bundle.min.mjs' : 'ort.wasm.bundle.min.mjs')), download(MODEL + file, progress)]);
      ort = mod; ort.env.wasm.wasmPaths = ORT; ort.env.wasm.numThreads = 1; ort.env.logLevel = 'error';
      postMessage({ type: 'preparing' });
      session = await ort.InferenceSession.create(buf, { executionProviders: [name] });
      ep = name; size = dims;
      // Prova real: alguns aparelhos aceitam a GPU e devolvem lixo.
      const x = new Float32Array(3 * dims[0] * dims[1]); for (let i = 0; i < x.length; i++) x[i] = Math.sin(i * .013) * (1 + (i / dims[0] | 0) / dims[1]);
      const t0 = performance.now(), D = await run(x, ...dims); let lo = 1e9, hi = -1e9; for (let i = 0; i < D.length; i += 13) { lo = Math.min(lo, D[i]); hi = Math.max(hi, D[i]); }
      if (!(hi > lo) || !Number.isFinite(hi - lo)) throw new Error('saída inválida');
      postMessage({ type: 'ready', ep, size, warm: Math.round(performance.now() - t0) }); return;
    } catch (e) { last = e; console.info('[profundidade]', name, String(e?.message || e).slice(0, 200)); try { await session?.release(); } catch { /* já solto */ } session = null; }
  }
  postMessage({ type: 'failed', message: String(last?.message || last) });
}

async function run(x, w, h) {
  const t = new ort.Tensor('float32', x, [1, 3, h, w]), out = await session.run({ [session.inputNames[0]]: t }), o = out[session.outputNames[0]], d = await o.getData();
  const copy = Float32Array.from(d); o.dispose?.(); t.dispose?.(); return copy;
}

async function depth(m) {
  const t0 = performance.now(), tall = m.h > m.w, W = tall ? size[1] : size[0], H = tall ? size[0] : size[1];
  if (!ctx || ctx.canvas.width !== W || ctx.canvas.height !== H) ctx = new OffscreenCanvas(W, H).getContext('2d', { willReadFrequently: true });
  ctx.drawImage(m.bitmap, 0, 0, W, H); m.bitmap.close?.();
  const d = ctx.getImageData(0, 0, W, H).data, n = W * H, x = new Float32Array(3 * n);
  for (let c = 0; c < 3; c++) for (let i = 0; i < n; i++) x[c * n + i] = (d[i * 4 + c] / 255 - MEAN[c]) / STD[c];
  const D = await run(x, W, H); if (!room) return;
  const kx = W / m.w, ky = H / m.h, cam = { R: m.R, p: m.p, f: m.f * (kx + ky) / 2, cx: (W - 1) / 2, cy: (H - 1) / 2 };
  const an = Float32Array.from(m.anchors); for (let i = 0; i < an.length; i += 4) { an[i] = (an[i] + .5) * kx - .5; an[i + 1] = (an[i + 1] + .5) * ky - .5; }
  const q = room.add(D, W, H, cam, an, Math.random, m.loose, m.tag), ok = !!q?.ok; if (ok) dirty++;
  // A distância certa volta ao rastreador: nos pontos dele e numa grade para os pontos que ainda vão nascer.
  let fix = null; if (ok && m.probe) {
    const n2 = m.probe.length / 2, rho = new Float32Array(n2), gw = tall ? 18 : 32, gh = tall ? 32 : 18, g = new Float32Array(gw * gh);
    for (let i = 0; i < n2; i++) rho[i] = room.look((m.probe[i * 2] + .5) * kx - .5, (m.probe[i * 2 + 1] + .5) * ky - .5, true);
    for (let y = 0, i = 0; y < gh; y++) for (let x = 0; x < gw; x++, i++) g[i] = room.look((x + .5) / gw * W - .5, (y + .5) / gh * H - .5, false);
    fix = { tag: m.tag, rho, grid: { g, gw, gh }, sure: q.floor > .09 || (q.nM > 20 && q.model > .5) ? 1 : .5 };
  }
  postMessage({ type: 'step', ok, q, fix, ms: Math.round(performance.now() - t0), R: m.R });
  // As fotos voltaram ao começo: encaixa a volta agora, e a câmera acompanha a correção.
  if (ok && room.looped) {
    postMessage({ type: 'closing', on: true }); for (const _ of room.close(9)); lastMesh = 0; dirty = 1;
    postMessage({ type: 'closing', on: false, fixes: room.fixes });
  }
  if (dirty && performance.now() - lastMesh > Math.max(fine ? 1300 : 700, meshMs * 5)) { dirty = 0; const t1 = performance.now(), s = build(false); lastMesh = performance.now(); meshMs = lastMesh - t1; if (s) postMessage({ type: 'mesh', ...s }, [s.pos.buffer, s.nor.buffer, s.age.buffer, s.idx.buffer, s.cls.buffer, s.sure.buffer]); }
}

function build(final) {
  const m = room?.mesh(final ? .3 : .2); if (!m || m.pos.length < 90) return null;
  room.planes(m); room.snap(m); const weak = room.weak(m), solids = final ? room.solids(m) : null, slim = room.thin(m);
  delete slim.bad; delete slim.flat; return { ...slim, ...weak, solids, fine, voxel: room.s, tri: slim.idx.length / 3, walls: room.walls, ceilingY: room.ceilingY, yaw: room.yaw || 0, tick: room.tick };
}

onmessage = ({ data: m }) => {
  if (m.type === 'init') queue = queue.then(() => init(m));
  else if (m.type === 'begin') queue = queue.then(() => { room = new RoomMap({ center: m.center, quality: fine ? 'fine' : 'normal' }); dirty = 0; lastMesh = 0; });
  else if (m.type === 'depth') queue = queue.then(() => (room && session ? depth(m) : m.bitmap.close?.())).catch(e => postMessage({ type: 'step', ok: false, error: String(e?.message || e) }));
  else if (m.type === 'finish') queue = queue.then(() => {
    // Segunda passada: reencaixa cada foto na sala já montada e funde tudo de novo.
    const start = performance.now(); let shown = 0; for (const k of room.polish()) { const now = performance.now(); if (now - shown > 120) { shown = now; postMessage({ type: 'polish', k, left: (now - start) / k * (1 - k) }); } }
    const s = build(true); if (!s) { postMessage({ type: 'room', room: null }); return; }
    const furniture = room.furniture, volume = room.pack(), shots = room.shots.length, fixes = room.fixes;
    postMessage({ type: 'room', fixes, room: { ...s, furniture, volume, shots } }); room = null;
  });
};
