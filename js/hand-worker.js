/**
 * hand-worker.js: roda o MediaPipe fora da thread principal, para a detecção
 * não roubar quadros da interface. Worker clássico: o carregador WASM do
 * MediaPipe usa importScripts(), que não existe em workers de módulo.
 */
let landmarker = null;

self.onmessage = async ({ data }) => {
  if (data.type === 'init') {
    try {
      // Safari < 17 não tem WebGL em OffscreenCanvas; avisa para usar a thread principal.
      if (typeof OffscreenCanvas === 'undefined' || !new OffscreenCanvas(1, 1).getContext('webgl2')) {
        throw new Error('OffscreenCanvas sem WebGL2');
      }
      const { FilesetResolver, HandLandmarker } = await import(data.lib + '/vision_bundle.mjs');
      const files = await FilesetResolver.forVisionTasks(data.lib + '/wasm');
      const create = delegate => HandLandmarker.createFromOptions(files, {
        ...data.options,
        baseOptions: { modelAssetBuffer: new Uint8Array(data.model.slice(0)), delegate },
      });
      let delegate, last;
      for (delegate of data.delegates) {
        try { landmarker = await create(delegate); break; } catch (err) { last = err; }
      }
      if (!landmarker) throw last;
      self.postMessage({ type: 'ready', delegate });
    } catch (err) {
      self.postMessage({ type: 'failed', message: String(err?.message || err) });
    }
    return;
  }

  if (data.type === 'hands') { try { await landmarker?.setOptions({ numHands: data.n }); } catch { /* segue com o número anterior */ } return; }

  if (data.type === 'frame') {
    const t0 = performance.now();
    try {
      const r = landmarker.detectForVideo(data.bitmap, data.time);
      self.postMessage({
        type: 'result', time: data.time, ms: performance.now() - t0,
        result: { landmarks: r.landmarks, worldLandmarks: r.worldLandmarks, handedness: r.handedness || r.handednesses },
      });
    } catch (err) {
      self.postMessage({ type: 'error', message: String(err?.message || err) });
    } finally {
      data.bitmap.close?.();
    }
  }
};
