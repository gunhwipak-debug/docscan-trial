/**
 * 선택형 온디바이스 한국어+영어 OCR 검색 가능 PDF 생성기
 * - 사용자가 [OCR ON]을 켰을 때만 같은 정적 호스트의 tesseract.js + pdf-lib + tessdata를 지연 로드한다.
 * - 모든 OCR 계산은 폰 브라우저 내부(WASM)에서만 실행되며 사진은 외부로 전송되지 않는다.
 */
(function (global) {
  'use strict';

  let scriptsLoaded = false;
  let workerPromise = null;

  function loadScriptOnce(src) {
    return new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[data-lazy-src="${src}"]`);
      if (existing) {
        if (existing.dataset.loaded === '1') return resolve();
        existing.addEventListener('load', () => resolve(), { once: true });
        existing.addEventListener('error', () => reject(new Error(`스크립트 로드 실패: ${src}`)), { once: true });
        return;
      }
      const s = document.createElement('script');
      s.src = src;
      s.dataset.lazySrc = src;
      s.onload = () => {
        s.dataset.loaded = '1';
        resolve();
      };
      s.onerror = () => reject(new Error(`스크립트 로드 실패: ${src}`));
      document.head.appendChild(s);
    });
  }

  function resolveBaseUrl() {
    return new URL('./', window.location.href).href;
  }

  async function ensureOcrReady(onProgress) {
    if (!scriptsLoaded) {
      if (onProgress) onProgress('OCR 엔진 불러오는 중...');
      await loadScriptOnce('./lib/tesseract.min.js');
      await loadScriptOnce('./lib/pdf-lib.min.js');
      scriptsLoaded = true;
    }
    if (!workerPromise) {
      if (onProgress) onProgress('한국어·영어 OCR 모델 준비 중 (최초 1회)...');
      const base = resolveBaseUrl();
      workerPromise = global.Tesseract.createWorker(['kor', 'eng'], 1, {
        workerPath: `${base}lib/worker.min.js`,
        corePath: `${base}lib`,
        langPath: `${base}tessdata`,
        gzip: true,
        logger: () => {},
      }).catch((err) => {
        workerPromise = null;
        throw err;
      });
    }
    return workerPromise;
  }

  async function buildSearchablePdfBlob(blobs, onProgress) {
    const worker = await ensureOcrReady(onProgress);
    const { PDFDocument } = global.PDFLib;
    const mergedDoc = await PDFDocument.create();
    mergedDoc.setTitle('docscan');
    mergedDoc.setCreator('docscan (on-device Tesseract OCR)');

    for (let i = 0; i < blobs.length; i += 1) {
      if (onProgress) onProgress(`온디바이스 OCR 처리 중 (${i + 1}/${blobs.length}쪽)...`);
      const { data } = await worker.recognize(
        blobs[i],
        { pdfTitle: 'docscan' },
        { text: true, pdf: true }
      );
      const singlePdfBytes = Uint8Array.from(data.pdf);
      const singleDoc = await PDFDocument.load(singlePdfBytes);
      const copied = await mergedDoc.copyPages(singleDoc, singleDoc.getPageIndices());
      for (const page of copied) {
        mergedDoc.addPage(page);
      }
    }

    const bytes = await mergedDoc.save();
    return new Blob([bytes], { type: 'application/pdf' });
  }

  global.DocScanBrowserOcr = {
    buildSearchablePdfBlob,
  };
})(window);
