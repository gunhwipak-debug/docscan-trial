/*!
 * 시험판: 촬영 뒤 MobileSAM으로 종이 영역을 다시 찾는 워커. 사진은 기기 밖으로 보내지 않는다.
 * 입력: 긴 변 1024 이하의 RGBA 픽셀과 현재 모서리 → 출력: 후보 마스크 4장과 점수.
 */
import * as ort from '../lib/ort/ort.wasm.min.mjs?refine';

let encoder;
let decoder;

async function load() {
  const base = new URL('../', import.meta.url);
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.wasm.wasmPaths = new URL('lib/ort-extra/', base).href;
  const create = async (name) => {
    const response = await fetch(new URL(`models/${name}`, base));
    if (!response.ok) throw new Error(`모델 내려받기 실패 (${response.status})`);
    return ort.InferenceSession.create(new Uint8Array(await response.arrayBuffer()), {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    });
  };
  encoder = await create('mobile_sam_image_encoder.onnx');
  decoder = await create('sam_mask_decoder_multi.onnx');
}

async function run({ pixels, width, height, corners }) {
  const rgba = new Uint8ClampedArray(pixels);
  const rgb = new Float32Array(width * height * 3);
  for (let i = 0, o = 0; o < rgb.length; i += 4, o += 3) {
    rgb[o] = rgba[i];
    rgb[o + 1] = rgba[i + 1];
    rgb[o + 2] = rgba[i + 2];
  }
  const { image_embeddings: embeddings } = await encoder.run({
    input_image: new ort.Tensor('float32', rgb, [height, width, 3]),
  });
  // 현재 사각형을 위치 힌트로 준다: 중심점 1개 + 둘러싼 상자(라벨 2, 3)
  const xs = corners.map((p) => p.x);
  const ys = corners.map((p) => p.y);
  const center = [xs.reduce((a, b) => a + b, 0) / 4, ys.reduce((a, b) => a + b, 0) / 4];
  const coords = new Float32Array([...center, Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
  const out = await decoder.run({
    image_embeddings: embeddings,
    point_coords: new ort.Tensor('float32', coords, [1, 3, 2]),
    point_labels: new ort.Tensor('float32', new Float32Array([1, 2, 3]), [1, 3]),
    mask_input: new ort.Tensor('float32', new Float32Array(256 * 256), [1, 1, 256, 256]),
    has_mask_input: new ort.Tensor('float32', new Float32Array([0]), [1]),
    orig_im_size: new ort.Tensor('float32', new Float32Array([height, width]), [2]),
  });
  const count = out.masks.dims[1];
  const masks = [];
  for (let k = 0; k < count; k += 1) {
    const logits = out.masks.data.subarray(k * width * height, (k + 1) * width * height);
    const bin = new Uint8Array(width * height);
    for (let i = 0; i < bin.length; i += 1) bin[i] = logits[i] > 0 ? 255 : 0;
    masks.push(bin);
  }
  return { masks, scores: Array.from(out.iou_predictions.data.subarray(0, count)) };
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'init') {
      await load();
      self.postMessage({ type: 'ready' });
    } else if (data.type === 'run') {
      const { masks, scores } = await run(data);
      self.postMessage({ type: 'result', id: data.id, masks, scores }, masks.map((m) => m.buffer));
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: data?.id, message: String(err?.message || err) });
  }
};
