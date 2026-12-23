/*!
 * DocAligner LCNet100 FP32 (Apache-2.0)
 * https://github.com/DocsaidLab/DocAligner/releases/tag/1.1.1
 * BGR NCHW [0,1] 입력 및 네 모서리 히트맵
 */
export const ALIGNER_SIZE = 256;

export async function createDocAligner(ort, modelBytes, wasmPaths) {
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.wasm.wasmPaths = wasmPaths;
  const session = await ort.InferenceSession.create(modelBytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  const inputName = session.inputNames[0];
  const n = ALIGNER_SIZE * ALIGNER_SIZE;
  return {
    async infer(rgba) {
      const t0 = performance.now();
      const input = new Float32Array(n * 3);
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        input[i] = rgba[p + 2] / 255;
        input[n + i] = rgba[p + 1] / 255;
        input[n * 2 + i] = rgba[p] / 255;
      }
      const { heatmap } = await session.run({
        [inputName]: new ort.Tensor('float32', input, [1, 3, ALIGNER_SIZE, ALIGNER_SIZE]),
      });
      if (heatmap.type !== 'float32' || heatmap.dims.join(',') !== '1,4,128,128') {
        throw new Error('DocAligner 히트맵 크기가 올바르지 않습니다.');
      }
      return { heatmap: heatmap.data, ms: performance.now() - t0 };
    },
  };
}
