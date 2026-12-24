/*! OCR 워커: 모델을 읽고 한 장씩 글자를 찾는다. 사진은 기기 밖으로 보내지 않는다. */
import * as ort from '../lib/ort/ort.wasm.min.mjs?ocr';
import { createOcr } from './ocr-core.mjs';

const base = new URL('../', import.meta.url);

async function load(name) {
  const response = await fetch(new URL(`models/${name}`, base));
  if (!response.ok) throw new Error(`OCR 모델 내려받기 실패 (${response.status})`);
  return response;
}

let ocr;
self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'init') {
      ort.env.logLevel = 'error';
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.proxy = false;
      ort.env.wasm.wasmPaths = new URL('lib/ort-extra/', base).href;
      const [det, rec, dict] = await Promise.all([
        load('ppocrv5_mobile_det.onnx').then((r) => r.arrayBuffer()),
        load('ppocrv5_korean_mobile_rec.onnx').then((r) => r.arrayBuffer()),
        load('ppocrv5_korean_dict.txt').then((r) => r.text()),
      ]);
      ocr = await createOcr(ort, { det: new Uint8Array(det), rec: new Uint8Array(rec), dict: dict.split('\n') });
      self.postMessage({ type: 'ready' });
    } else if (data.type === 'run') {
      const img = { data: new Uint8ClampedArray(data.pixels), width: data.width, height: data.height };
      const { text, lines } = await ocr.recognize(img, (ratio) => self.postMessage({ type: 'progress', ratio }));
      self.postMessage({ type: 'result', text, lines });
    }
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err?.message || err) });
  }
};
