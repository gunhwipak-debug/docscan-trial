/**
 * 선택형 온디바이스 한국어+영어 OCR 검색 가능 PDF 생성기 (PP-OCRv5 mobile)
 * - 사용자가 [OCR ON]을 켰을 때만 워커와 모델(약 18MB, 처음 한 번)을 불러온다.
 * - 모든 OCR 계산은 폰 브라우저 안(WASM)에서만 실행되며 사진은 밖으로 보내지 않는다.
 * - 저장한 사진(JPEG)은 다시 압축하지 않고, 보이지 않는 글자층만 얹는다.
 */
(function (global) {
  'use strict';

  // 이 시간 동안 워커가 아무 소식도 없으면 멈춘 것으로 본다. 첫 내려받기는 느린 망을 고려한다.
  const LOAD_TIMEOUT_MS = 180000;
  const STEP_TIMEOUT_MS = 60000;
  const cache = new WeakMap(); // 같은 장을 다시 저장할 때 재사용

  function openWorker() {
    const worker = new Worker('./js/ocr-worker.mjs', { type: 'module' });
    const call = (message, transfer, doneType, timeoutMs, onProgress) =>
      new Promise((resolve, reject) => {
        let timer;
        const finish = (fn, value) => {
          clearTimeout(timer);
          worker.onmessage = null;
          worker.onerror = null;
          fn(value);
        };
        const arm = () => {
          clearTimeout(timer);
          timer = setTimeout(() => finish(reject, new Error('OCR 응답 시간 초과')), timeoutMs);
        };
        worker.onerror = (e) => finish(reject, new Error(e.message || 'OCR 워커 오류'));
        worker.onmessage = ({ data }) => {
          if (data.type === 'progress') {
            arm();
            if (onProgress) onProgress(data.ratio);
          } else if (data.type === 'error') finish(reject, new Error(data.message));
          else if (data.type === doneType) finish(resolve, data);
        };
        arm();
        worker.postMessage(message, transfer);
      });
    return {
      init: () => call({ type: 'init' }, [], 'ready', LOAD_TIMEOUT_MS),
      run: (img, onProgress) =>
        call({ type: 'run', pixels: img.data.buffer, width: img.width, height: img.height }, [img.data.buffer], 'result', STEP_TIMEOUT_MS, onProgress),
      close: () => worker.terminate(),
    };
  }

  function decode(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0);
        URL.revokeObjectURL(url);
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
        canvas.width = canvas.height = 0;
        resolve(pixels);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('이미지를 불러오지 못했습니다.'));
      };
      img.src = url;
    });
  }

  async function recognizePages(blobs, onProgress) {
    const say = onProgress || (() => {});
    if (blobs.some((b) => !cache.has(b))) {
      say('글자 인식 모델 준비 중 (처음 한 번 약 18MB)...');
      const worker = openWorker();
      try {
        await worker.init();
        for (let i = 0; i < blobs.length; i += 1) {
          if (cache.has(blobs[i])) continue;
          const label = (ratio) => say(`글자 인식 중 ${i + 1}/${blobs.length}쪽 · ${Math.round(ratio * 100)}%`);
          label(0);
          cache.set(blobs[i], await worker.run(await decode(blobs[i]), label));
        }
      } finally {
        // 아이폰 메모리를 돌려주기 위해 저장할 때마다 닫는다. 모델 파일은 캐시에 남는다.
        worker.close();
      }
    }
    return blobs.map((b) => cache.get(b));
  }

  async function buildSearchablePdfBlob(blobs, onProgress) {
    const results = await recognizePages(blobs, onProgress);
    return global.DocScanPdfBuilder.buildPdfBlobFromJpegBlobs(blobs, results.map((r) => r.lines));
  }

  global.DocScanBrowserOcr = {
    buildSearchablePdfBlob,
  };
})(window);
