/*!
 * 시험판 전용: 촬영한 장을 뒤에서 하나씩 다시 분석해 모서리를 바로잡는 대기열.
 * - 사람이 고친 장(userEdited)은 건드리지 않는다. 원본(rawBlob)과 이전 모서리(prevCorners)를 남긴다.
 * - 모델을 못 열거나 앱이 분석 중에 죽으면 보정을 끄고 원래 방식으로 동작한다.
 */
(function (global) {
  'use strict';

  const RUNNING_KEY = 'docscan-trial-refine-running';
  const OFF_KEY = 'docscan-trial-refine-off';
  const IDLE_CLOSE_MS = 20000; // 일이 없으면 워커를 닫아 메모리를 돌려준다
  const RUN_TIMEOUT_MS = 120000;

  const flag = {
    get(key) { try { return localStorage.getItem(key) === '1'; } catch (_) { return false; } },
    set(key, on) {
      try {
        if (on) localStorage.setItem(key, '1');
        else localStorage.removeItem(key);
      } catch (_) {}
    },
  };

  global.createDocScanRefiner = function createDocScanRefiner(app) {
    // 지난번에 분석 도중 화면이 죽었으면(메모리 부족 추정) 끈 상태로 시작한다.
    if (flag.get(RUNNING_KEY)) {
      flag.set(RUNNING_KEY, false);
      flag.set(OFF_KEY, true);
    }
    let off = flag.get(OFF_KEY);
    let worker = null;
    let ready = null;
    let waiting = null;
    let running = false;
    let idleTimer = null;
    let requestId = 0;
    const queue = [];

    // 사용자가 정상적으로 앱을 닫거나 가릴 때는 죽은 것으로 세지 않는다.
    global.addEventListener('pagehide', () => flag.set(RUNNING_KEY, false));
    document.addEventListener('visibilitychange', () => {
      flag.set(RUNNING_KEY, document.visibilityState === 'visible' && running);
    });

    function closeWorker() {
      if (worker) worker.terminate();
      worker = null;
      ready = null;
      waiting = null;
    }

    // 워커에 보내고 응답 하나를 기다린다.
    function ask(message, transfer) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('보정 응답 시간 초과')), RUN_TIMEOUT_MS);
        waiting = {
          resolve: (data) => { clearTimeout(timer); resolve(data); },
          reject: (err) => { clearTimeout(timer); reject(err); },
        };
        worker.postMessage(message, transfer || []);
      });
    }

    function openWorker() {
      if (ready) return ready;
      worker = new Worker('./js/refine-worker.mjs', { type: 'module' });
      worker.onmessage = ({ data }) => {
        if (!waiting) return;
        const current = waiting;
        waiting = null;
        if (data.type === 'error') current.reject(new Error(data.message));
        else current.resolve(data);
      };
      worker.onerror = () => {
        if (waiting) waiting.reject(new Error('보정 워커 오류'));
      };
      ready = ask({ type: 'init' });
      return ready;
    }

    async function settle(page, refine, extra) {
      if (!app.getPage(page.id)) return;
      const record = { ...app.getPage(page.id), ...extra, refine };
      app.replacePage(record);
      await global.DocScanStore.updatePage(record);
      // 저장하는 사이에 지워진 장은 되살리지 않는다.
      if (!app.getPage(page.id)) await global.DocScanStore.deletePage(page.id);
    }

    function stillUntouched(id, before) {
      const page = app.getPage(id);
      return page && !page.userEdited && page.refine === 'pending' && page.mode === before.mode
        && JSON.stringify(page.corners) === JSON.stringify(before.corners) ? page : null;
    }

    async function refineOne(id) {
      const page = app.getPage(id);
      if (!page || page.refine !== 'pending') return;
      if (page.userEdited || page.rotation || !page.rawBlob || !page.corners) {
        await settle(page, 'skipped');
        return;
      }
      await app.whenCvReady();
      await openWorker();
      const canvas = await app.blobToCanvas(page.rawBlob);
      const scale = Math.min(1, 1024 / Math.max(canvas.width, canvas.height));
      const small = document.createElement('canvas');
      small.width = Math.round(canvas.width * scale);
      small.height = Math.round(canvas.height * scale);
      const ctx = small.getContext('2d', { willReadFrequently: true });
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(canvas, 0, 0, small.width, small.height);
      const { width, height } = small;
      const pixels = ctx.getImageData(0, 0, width, height).data.buffer;
      const corners = page.corners.map((p) => ({ x: p.x * scale, y: p.y * scale }));
      const result = await ask({ type: 'run', id: ++requestId, pixels, width, height, corners }, [pixels]);

      const engine = global.DocScanEngine;
      const candidate = engine.pickRefineQuad(global.cv, result.masks, result.scores, width, height, corners);
      const next = engine.refineCorners(corners, candidate, Math.hypot(width, height));
      let rendered = null;
      const full = next && next.map((p) => ({
        x: Math.max(0, Math.min(canvas.width - 1, p.x / scale)),
        y: Math.max(0, Math.min(canvas.height - 1, p.y / scale)),
      }));
      if (full && stillUntouched(id, page)) rendered = (await app.render(canvas, full, page.mode)).pages[0];
      canvas.width = canvas.height = 0;
      // 편집 창에서 보고 있는 장은 닫을 때까지 바꾸지 않는다.
      while (app.editingId() === id) await new Promise((r) => setTimeout(r, 300));
      const latest = stillUntouched(id, page);
      if (!latest) return;
      if (!rendered) {
        await settle(latest, 'unchanged');
        return;
      }
      await settle(latest, 'done', {
        blob: rendered.blob,
        width: rendered.width,
        height: rendered.height,
        corners: full,
        prevCorners: latest.corners,
        thumbUrl: app.swapThumb(latest.thumbUrl, rendered.blob),
      });
    }

    async function pump() {
      if (running || off) return;
      running = true;
      clearTimeout(idleTimer);
      flag.set(RUNNING_KEY, true);
      try {
        while (queue.length && !off) {
          const id = queue[0];
          await refineOne(id);
          queue.shift();
          app.changed();
        }
      } catch (_) {
        // 모델을 못 열거나 메모리가 부족한 경우: 이번 실행에서는 끄고 원래 결과를 그대로 쓴다.
        disable();
        app.toast('보정을 할 수 없어 끕니다. 원래 방식으로 저장합니다');
      } finally {
        running = false;
        flag.set(RUNNING_KEY, false);
        idleTimer = setTimeout(closeWorker, IDLE_CLOSE_MS);
        app.changed();
      }
    }

    function disable() {
      off = true;
      closeWorker();
      for (const id of queue.splice(0)) {
        const page = app.getPage(id);
        if (page && page.refine === 'pending') void settle(page, 'skipped').then(app.changed);
      }
    }

    return {
      get off() { return off; },
      add(id) {
        if (off) return;
        queue.push(id);
        void pump();
      },
      /** 보정을 기다리는 장 수 */
      pending() {
        return off ? 0 : queue.filter((id) => app.getPage(id)?.refine === 'pending').length;
      },
      retry() {
        off = false;
        flag.set(OFF_KEY, false);
      },
    };
  };
})(window);
