/*!
 * DocCornerNet LEAN 추론 공용 모듈 (Web Worker · Node 평가 스크립트 공용)
 * 모델: scanic-ml 0.2.0 doccornernet_lean.ort (MIT), 런타임: onnxruntime-web 1.23.2 (MIT)
 * 입력: 224x224 RGBA 픽셀 (화면에 보이는 영역을 정사각형으로 늘려 그린 것)
 * 출력: coords[8] (0~1 정규화, TL,TR,BR,BL), prob = P(문서 있음)
 */
export const MODEL_SIZE = 224;
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

export function rgbaToTensorData(rgba) {
  const n = MODEL_SIZE * MODEL_SIZE;
  const out = new Float32Array(n * 3);
  for (let i = 0, p = 0, o = 0; i < n; i += 1, p += 4, o += 3) {
    out[o] = (rgba[p] / 255 - MEAN[0]) / STD[0];
    out[o + 1] = (rgba[p + 1] / 255 - MEAN[1]) / STD[1];
    out[o + 2] = (rgba[p + 2] / 255 - MEAN[2]) / STD[2];
  }
  return out;
}

export async function createDetector(ort, modelBytes, wasmPaths) {
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  if (wasmPaths) ort.env.wasm.wasmPaths = wasmPaths;
  const session = await ort.InferenceSession.create(modelBytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  const inputName = session.inputNames[0];

  async function infer(rgba) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const data = rgbaToTensorData(rgba);
    const tensor = new ort.Tensor('float32', data, [1, MODEL_SIZE, MODEL_SIZE, 3]);
    const results = await session.run({ [inputName]: tensor });
    let coords = null;
    let logit = null;
    for (const name of session.outputNames) {
      const d = results[name].data;
      if (d.length === 8) coords = Array.from(d);
      else if (d.length === 1) logit = d[0];
    }
    const prob = logit === null ? 1 : 1 / (1 + Math.exp(-logit));
    const ms = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
    return { coords, prob, ms };
  }

  return { infer };
}
