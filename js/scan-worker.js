// OpenCV.js의 UMD 빌드는 클래식 워커에서만 importScripts로 읽을 수 있다.
importScripts('../lib/opencv.js', './scanner-engine.js');

const cvReady = self.cv.Mat
  ? Promise.resolve()
  : new Promise((resolve) => { self.cv.onRuntimeInitialized = () => resolve(); });
const workerModule = import('./ml-worker.mjs');

self.onmessage = async ({ data }) => {
  try {
    const [worker] = await Promise.all([workerModule, cvReady]);
    await worker.handleMessage(data || {});
  } catch (err) {
    self.postMessage({
      type: data?.type === 'render' ? 'render-error' : 'error',
      id: data?.id,
      message: String(err?.message || err),
    });
  }
};
