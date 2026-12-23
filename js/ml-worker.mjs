import * as ort from '../lib/ort/ort.wasm.min.mjs';
import { createDetector, MODEL_SIZE } from './ml-infer.mjs';
import { createDocAligner, ALIGNER_SIZE } from './docaligner.mjs';

let detector;
let refiner;
let inputCanvas;
let leanCanvas;
let alignerCanvas;

async function warmRefiner(base) {
  try {
    const [fullOrt, response] = await Promise.all([
      import('../lib/ort/ort.wasm.min.mjs?docaligner'),
      fetch(new URL('models/docaligner_lcnet100_fp32.onnx', base)),
    ]);
    if (!response.ok) return;
    refiner = await createDocAligner(fullOrt, new Uint8Array(await response.arrayBuffer()), new URL('lib/ort-extra/', base).href);
    self.postMessage({ type: 'refiner', ready: true });
  } catch (_) {
    // 보조 모델 준비가 실패하면 LEAN 결과로 검출을 계속한다.
  }
}

function modelPixels(canvas) {
  const size = canvas.width;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(inputCanvas, 0, 0, size, size);
  return ctx.getImageData(0, 0, size, size).data;
}

async function inferFrame(msg) {
  const { cv, DocScanEngine } = self;
  const { w, h } = msg;
  if (inputCanvas.width !== w || inputCanvas.height !== h) {
    inputCanvas.width = w;
    inputCanvas.height = h;
  }
  const ctx = inputCanvas.getContext('2d', { willReadFrequently: true });
  let image;
  if (msg.videoFrame) {
    try {
      const { srcX, srcY, srcW, srcH } = msg.region;
      const sx = w / srcW;
      const sy = h / srcH;
      // WebKit은 VideoFrame의 소스 사각형을 무시할 수 있다. 캔버스 경계로 잘라낸다.
      ctx.drawImage(msg.videoFrame, -srcX * sx, -srcY * sy,
        msg.videoFrame.displayWidth * sx, msg.videoFrame.displayHeight * sy);
      image = ctx.getImageData(0, 0, w, h);
    } catch (_) {
      self.postMessage({ type: 'video-frame-error', id: msg.id });
      return;
    } finally {
      msg.videoFrame.close();
    }
  } else {
    image = new ImageData(new Uint8ClampedArray(msg.pixels), w, h);
    ctx.putImageData(image, 0, 0);
  }
  const primary = await detector.infer(modelPixels(leanCanvas));
  let heatmap = null;
  let ms = primary.ms;
  if (refiner && primary.prob >= 0.70) {
    try {
      const result = await refiner.infer(modelPixels(alignerCanvas));
      heatmap = result.heatmap;
      ms += result.ms;
    } catch (_) {
      refiner = null;
      self.postMessage({ type: 'refiner', ready: false });
    }
  }
  const start = performance.now();
  const mat = cv.matFromImageData(image);
  try {
    const { local, gate, paper } = DocScanEngine.finishMlFrame(cv, mat, primary.coords, primary.prob, heatmap, msg.frame);
    self.postMessage({ type: 'result', id: msg.id, local, gate, paper, prob: primary.prob, ms, postMs: performance.now() - start });
  } finally {
    mat.delete();
  }
}

async function renderPage(msg) {
  const source = new OffscreenCanvas(msg.bitmap.width, msg.bitmap.height);
  try {
    try {
      source.getContext('2d', { willReadFrequently: true }).drawImage(msg.bitmap, 0, 0);
    } finally {
      msg.bitmap.close();
    }
    const result = await self.DocScanEngine.renderScan(self.cv, source, msg.corners, msg.mode, msg.options,
      (w, h) => new OffscreenCanvas(w, h));
    self.postMessage({ type: 'rendered', id: msg.id, result });
  } finally {
    source.width = source.height = 0;
  }
}

export async function handleMessage(msg) {
  if (msg.type === 'init') {
    const t0 = performance.now();
    inputCanvas = new OffscreenCanvas(1, 1);
    leanCanvas = new OffscreenCanvas(MODEL_SIZE, MODEL_SIZE);
    alignerCanvas = new OffscreenCanvas(ALIGNER_SIZE, ALIGNER_SIZE);
    const base = new URL('../', import.meta.url);
    const response = await fetch(new URL('models/doccornernet_lean.ort', base));
    if (!response.ok) throw new Error(`모델 내려받기 실패 (${response.status})`);
    detector = await createDetector(ort, new Uint8Array(await response.arrayBuffer()), new URL('lib/ort/', base).href);
    await detector.infer(new Uint8Array(MODEL_SIZE * MODEL_SIZE * 4));
    self.postMessage({ type: 'ready', ms: performance.now() - t0 });
    void warmRefiner(base);
  } else if (msg.type === 'infer') {
    await inferFrame(msg);
  } else if (msg.type === 'render') {
    await renderPage(msg);
  }
}
