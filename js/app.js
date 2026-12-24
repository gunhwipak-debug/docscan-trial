(function () {
  'use strict';

  const video = document.getElementById('video');
  const overlay = document.getElementById('overlay');
  const overlayCtx = overlay.getContext('2d');
  const flashEl = document.getElementById('flash');
  const hintBanner = document.getElementById('hintBanner');
  const diagOverlay = document.getElementById('diagOverlay');
  const toastEl = document.getElementById('toast');
  const cvStatus = document.getElementById('cvStatus');
  const countBadge = document.getElementById('countBadge');
  const resPill = document.getElementById('resPill');
  const clearBtn = document.getElementById('clearBtn');
  const thumbStrip = document.getElementById('thumbStrip');
  const stageEl = document.querySelector('.stage');
  const shutterBtn = document.getElementById('shutterBtn');
  const continuousBtn = document.getElementById('continuousBtn');
  const autoBtn = document.getElementById('autoBtn');
  const hqBtn = document.getElementById('hqBtn');
  const ocrBtn = document.getElementById('ocrBtn');
  const splitBookBtn = document.getElementById('splitBookBtn');
  const importBtn = document.getElementById('importBtn');
  const fileInput = document.getElementById('fileInput');
  const saveBtn = document.getElementById('saveBtn');
  const cameraFallback = document.getElementById('cameraFallback');
  const fallbackReason = document.getElementById('fallbackReason');
  const retryCameraBtn = document.getElementById('retryCameraBtn');
  const fallbackFileBtn = document.getElementById('fallbackFileBtn');

  const readyShareBar = document.getElementById('readyShareBar');
  const readyShareText = document.getElementById('readyShareText');
  const readyShareBtn = document.getElementById('readyShareBtn');
  const readyShareCloseBtn = document.getElementById('readyShareCloseBtn');

  const editorModal = document.getElementById('editorModal');
  const editorTitle = document.getElementById('editorTitle');
  const editorNotice = document.getElementById('editorNotice');
  const editorHint = document.getElementById('editorHint');
  const editorCanvas = document.getElementById('editorCanvas');
  const editorCtx = editorCanvas.getContext('2d');
  const editorCancelBtn = document.getElementById('editorCancelBtn');
  const editorConfirmBtn = document.getElementById('editorConfirmBtn');
  const editorRotateBtn = document.getElementById('editorRotateBtn');
  const editorReorderGroup = document.getElementById('editorReorderGroup');
  const editorMoveLeftBtn = document.getElementById('editorMoveLeftBtn');
  const editorMoveRightBtn = document.getElementById('editorMoveRightBtn');
  const editorDeleteBtn = document.getElementById('editorDeleteBtn');

  const workCanvas = document.createElement('canvas');
  const workCtx = workCanvas.getContext('2d', { willReadFrequently: true });

  const state = {
    cvReady: false,
    cameraReady: false,
    filterMode: 'document', // original | document | color | bw
    exportFormat: 'pdf',    // pdf | jpg
    highQuality: false,
    ocrEnabled: false,
    continuous: true,
    autoCapture: true,
    splitBook: false,
    capturing: false,
    saving: false,
    lastSharpness: 0,
    lastAddedIds: new Set(),
    pages: [],              // [{ id, blob, rawBlob, corners, rotation, mode, order, thumbUrl, width, height }]
    pendingShareFiles: null,
    tracker: new window.DocScanEngine.CornerTracker({
      stableThresholdRatio: 0.015,
      stableFramesRequired: 7,
      missLimit: 6,
      switchConfirmFrames: 3,
    }),
    // v10 ML 결과 전용 추적기 (기기 속도와 상관없이 시간 기준으로 잠근다)
    mlTracker: new window.DocScanEngine.TimedCornerTracker(),
    lastClipped: 0,
    lastMlProb: 0,
    targetCorners: null,
    displayCorners: null,
    trackerState: 'searching', // searching | tracking | locked
    uiPhase: 'searching',      // 화면에 보이는 단계 (깜빡임 방지를 위해 trackerState보다 늦게 바뀐다)
    isLocked: false,
    stableRatio: 0,
    // 편집 모달 상태 (신규 촬영 확인 또는 기존 페이지 재수정 겸용)
    editPageId: null,       // null이면 신규 촬영, 숫자면 기존 페이지 id
    editHasRaw: true,       // 원본 프레임 유무 (false면 모서리 드래그 잠금 + 안내 표시)
    editRawCanvas: null,    // 회전 적용 전 원본 캔버스 (또는 보정본)
    editSourceCanvas: null, // 현재 editRotation이 적용된 표시/처리용 캔버스
    editCorners: null,      // editSourceCanvas 좌표계 4꼭짓점
    editRotation: 0,        // 0 | 90 | 180 | 270
    editFilterMode: 'document',
    editDragIndex: -1,
    editDragPointer: null,  // { px, py } 확대 돋보기 위치 계산용
    editTransform: { scale: 1, offX: 0, offY: 0 },
    editBusy: false,
  };

  // ===== 시험판: 촬영 뒤 백그라운드 보정 =====
  const trialBadge = document.getElementById('trialBadge');
  const refiner = window.createDocScanRefiner({
    getPage: (id) => state.pages.find((p) => p.id === id),
    replacePage: (record) => {
      const idx = state.pages.findIndex((p) => p.id === record.id);
      if (idx >= 0) state.pages[idx] = record;
    },
    whenCvReady: async () => {
      for (let i = 0; i < 600 && !state.cvReady; i += 1) await new Promise((r) => setTimeout(r, 100));
      if (!state.cvReady) throw new Error('OpenCV 준비 실패');
      // cv 객체는 then 을 가져서 async 함수가 돌려주면 끝나지 않는다. 준비만 알린다.
    },
    blobToCanvas,
    render: (canvas, corners, mode) => processScan(canvas, corners, mode, false),
    editingId: () => (editorModal.classList.contains('show') ? state.editPageId : null),
    swapThumb: (oldUrl, blob) => {
      if (oldUrl) URL.revokeObjectURL(oldUrl);
      return URL.createObjectURL(blob);
    },
    changed: () => updateSaveUi(false),
    toast: (msg) => showToast(msg),
  });


  let toastTimer = null;
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2200);
  }

  function setBusyButton(btn, busy, busyLabel, idleLabel) {
    if (!btn) return;
    btn.disabled = busy;
    if (busy) {
      btn.innerHTML = `<span class="spinner" aria-hidden="true"></span>${busyLabel}`;
    } else if (idleLabel !== undefined) {
      btn.textContent = idleLabel;
    }
  }

  function formatDateStamp() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}${m}${day}`;
  }

  function formatTimeStamp() {
    const d = new Date();
    return (
      String(d.getHours()).padStart(2, '0') +
      String(d.getMinutes()).padStart(2, '0') +
      String(d.getSeconds()).padStart(2, '0')
    );
  }

  // 소리 없는 시각 셔터 피드백 (iOS Safari는 navigator.vibrate 미지원이므로 시각 효과 중심)
  function triggerSilentFeedback() {
    flashEl.classList.add('active');
    requestAnimationFrame(() => {
      setTimeout(() => flashEl.classList.remove('active'), 65);
    });
  }

  function pulseCountBadge() {
    if (!countBadge) return;
    countBadge.classList.remove('badge-pop');
    void countBadge.offsetWidth;
    countBadge.classList.add('badge-pop');
  }

  function updateSaveUi(animateCount) {
    const count = state.pages.length;
    if (countBadge) {
      countBadge.style.display = count > 0 ? '' : 'none';
      countBadge.textContent = `${count}장`;
      if (animateCount && count > 0) pulseCountBadge();
    }
    if (!state.saving) {
      saveBtn.disabled = count === 0;
      const pending = refiner.pending();
      saveBtn.textContent = count > 0 ? `저장 (${count})${pending ? ` · 보정 ${pending}` : ''}` : '저장';
    }
    trialBadge.textContent = refiner.off ? '시험판 · 보정 꺼짐' : '시험판';
    clearBtn.style.display = count > 0 ? '' : 'none';
    renderThumbStrip();
  }

  function renderThumbStrip() {
    if (stageEl) stageEl.classList.toggle('has-thumbs', state.pages.length > 0);
    if (state.pages.length === 0) {
      thumbStrip.style.display = 'none';
      thumbStrip.innerHTML = '';
      return;
    }
    thumbStrip.style.display = 'flex';
    thumbStrip.innerHTML = '';
    state.pages.forEach((p, idx) => {
      const item = document.createElement('div');
      item.className = 'thumb-item' + (state.lastAddedIds.has(p.id) ? ' thumb-new' : '');
      item.setAttribute('role', 'button');
      item.setAttribute('tabindex', '0');
      item.setAttribute('aria-label', `${idx + 1}쪽 편집`);
      item.dataset.pageId = String(p.id);

      const img = document.createElement('img');
      img.src = p.thumbUrl;
      img.alt = `페이지 ${idx + 1}`;
      item.appendChild(img);

      const num = document.createElement('span');
      num.className = 'thumb-num';
      num.textContent = String(idx + 1);
      item.appendChild(num);

      if (p.refine === 'pending' && !refiner.off) {
        const mark = document.createElement('span');
        mark.className = 'refine-mark';
        mark.innerHTML = '<i></i><b>보정 중</b>';
        item.appendChild(mark);
      }

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'thumb-del';
      del.setAttribute('aria-label', `${idx + 1}쪽 삭제`);
      del.textContent = '×';
      del.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        await removePageById(p.id);
        retakeAllowed = true;
        showToast('삭제됨');
      });
      item.appendChild(del);

      item.addEventListener('click', () => {
        openPageEditor(p.id);
      });

      thumbStrip.appendChild(item);
    });
    if (state.lastAddedIds.size > 0) {
      thumbStrip.scrollLeft = thumbStrip.scrollWidth;
      state.lastAddedIds.clear();
    }
  }

  async function removePageById(id) {
    const target = state.pages.find((x) => x.id === id);
    await window.DocScanStore.deletePage(id);
    if (target && target.thumbUrl) URL.revokeObjectURL(target.thumbUrl);
    state.pages = state.pages.filter((x) => x.id !== id);
    updateSaveUi(false);
  }

  async function restoreStoredPages() {
    try {
      const items = await window.DocScanStore.listPages();
      state.pages = items.map((it) => ({
        ...it,
        thumbUrl: URL.createObjectURL(it.blob),
      }));
      updateSaveUi(false);
    } catch (_) {}
  }

  function blobToCanvas(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        c.getContext('2d').drawImage(img, 0, 0);
        URL.revokeObjectURL(url);
        resolve(c);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('이미지를 불러오지 못했습니다.'));
      };
      img.src = url;
    });
  }

  function rotateCanvas(srcCanvas, deg) {
    const r = ((deg % 360) + 360) % 360;
    if (r === 0) {
      const copy = document.createElement('canvas');
      copy.width = srcCanvas.width;
      copy.height = srcCanvas.height;
      copy.getContext('2d').drawImage(srcCanvas, 0, 0);
      return copy;
    }
    const out = document.createElement('canvas');
    const swap = r === 90 || r === 270;
    out.width = swap ? srcCanvas.height : srcCanvas.width;
    out.height = swap ? srcCanvas.width : srcCanvas.height;
    const ctx = out.getContext('2d');
    ctx.translate(out.width / 2, out.height / 2);
    ctx.rotate((r * Math.PI) / 180);
    ctx.drawImage(srcCanvas, -srcCanvas.width / 2, -srcCanvas.height / 2);
    return out;
  }

  function rotateCorners90CW(corners, srcW, srcH) {
    // (x, y) -> (srcH - 1 - y, x)
    const rotated = corners.map((p) => ({
      x: Math.max(0, Math.min(srcH - 1, srcH - 1 - p.y)),
      y: Math.max(0, Math.min(srcW - 1, p.x)),
    }));
    return window.DocScanEngine.orderCorners(rotated) || rotated;
  }

  function defaultCornersForCanvas(c, padRatio) {
    const padX = Math.round(c.width * (padRatio || 0));
    const padY = Math.round(c.height * (padRatio || 0));
    return [
      { x: padX, y: padY },
      { x: c.width - 1 - padX, y: padY },
      { x: c.width - 1 - padX, y: c.height - 1 - padY },
      { x: padX, y: c.height - 1 - padY },
    ];
  }

  const QUALITY = {
    high: { maxOutputDim: 3600, jpegQuality: 0.94, rawQuality: 0.92 },
    standard: { maxOutputDim: 3000, jpegQuality: 0.82, rawQuality: 0.80 },
  };

  function makeCanvas(w, h) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    return canvas;
  }

  async function processScan(source, corners, mode, keepRaw, splitBook = false) {
    const profile = state.highQuality ? QUALITY.high : QUALITY.standard;
    const options = { ...profile, rawQuality: keepRaw ? profile.rawQuality : null, splitBook };
    if (ml.ready && typeof createImageBitmap === 'function') {
      try {
        return await renderInWorker(source, corners, mode, options);
      } catch (_) {
        // OffscreenCanvas JPEG 등의 기능이 제한되면 로컬 렌더러를 사용한다.
      }
    }
    return window.DocScanEngine.renderScan(state.cvReady ? cv : null, source, corners, mode, options, makeCanvas);
  }

  // refine=true: 사람이 모서리를 확인하지 않은 장(자동·셔터·불러오기)만 뒤에서 다시 분석한다.
  async function addScannedCanvas(sourceCanvas, corners, filterMode, refine = false) {
    const useCorners =
      corners && corners.length === 4
        ? corners.map((p) => ({ x: p.x, y: p.y }))
        : defaultCornersForCanvas(sourceCanvas, 0);
    const { rawBlob, pages: entries } = await processScan(sourceCanvas, useCorners, filterMode, true, state.splitBook);

    let nextOrder = state.pages.reduce((m, p) => Math.max(m, typeof p.order === 'number' ? p.order : p.id), 0) + 1;
    const needsRefine = refine && !refiner.off && entries.length === 1 && Boolean(corners && corners.length === 4);
    for (const ent of entries) {
      const saved = await window.DocScanStore.addPage(ent.blob, {
        rawBlob,
        corners: useCorners,
        rotation: 0,
        width: ent.width,
        height: ent.height,
        mode: filterMode,
        order: nextOrder,
        refine: needsRefine ? 'pending' : null,
      });
      nextOrder += 1;
      state.lastAddedIds.add(saved.id);
      state.pages.push({
        ...saved,
        thumbUrl: URL.createObjectURL(ent.blob),
      });
    }
    updateSaveUi(true);
    if (needsRefine) {
      refiner.add(state.pages[state.pages.length - 1].id);
      updateSaveUi(false);
    }
    showToast(entries.length === 2 ? '양면 2장 추가됨' : `${entries.length}장 추가됨 (총 ${state.pages.length}장)`);
  }

  function getContainBox(containerW, containerH, contentW, contentH) {
    if (!contentW || !contentH) {
      return { scale: 1, offX: 0, offY: 0, drawW: containerW, drawH: containerH };
    }
    const scale = Math.min(containerW / contentW, containerH / contentH);
    const drawW = contentW * scale;
    const drawH = contentH * scale;
    const offX = (containerW - drawW) / 2;
    const offY = (containerH - drawH) / 2;
    return { scale, offX, offY, drawW, drawH };
  }

  /**
   * object-fit: cover 배치 계산. 화면 좌표 = off + 영상 좌표 * scale.
   * src*: 화면에 실제로 보이는 영상 영역(영상 px). 인식은 이 영역만 쓴다.
   */
  function getCoverBox(containerW, containerH, contentW, contentH) {
    if (!contentW || !contentH || !containerW || !containerH) {
      return { scale: 1, offX: 0, offY: 0, drawW: containerW, drawH: containerH, srcX: 0, srcY: 0, srcW: contentW || 0, srcH: contentH || 0 };
    }
    const scale = Math.max(containerW / contentW, containerH / contentH);
    const drawW = contentW * scale;
    const drawH = contentH * scale;
    const offX = (containerW - drawW) / 2;
    const offY = (containerH - drawH) / 2;
    const srcW = Math.min(contentW, containerW / scale);
    const srcH = Math.min(contentH, containerH / scale);
    const srcX = (contentW - srcW) / 2;
    const srcY = (contentH - srcH) / 2;
    return { scale, offX, offY, drawW, drawH, srcX, srcY, srcW, srcH };
  }

  function getVisibleVideoRegion() {
    const rect = overlay.getBoundingClientRect();
    return getCoverBox(rect.width, rect.height, video.videoWidth, video.videoHeight);
  }

  function drawOverlay(corners, isLocked, stableRatio) {
    const rect = overlay.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.round(rect.width * dpr);
    const targetH = Math.round(rect.height * dpr);
    if (overlay.width !== targetW || overlay.height !== targetH) {
      overlay.width = targetW;
      overlay.height = targetH;
    }

    overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    overlayCtx.clearRect(0, 0, rect.width, rect.height);

    if (state.splitBook) {
      overlayCtx.save();
      overlayCtx.setLineDash([8, 6]);
      overlayCtx.strokeStyle = 'rgba(250, 204, 21, 0.85)';
      overlayCtx.lineWidth = 2;
      overlayCtx.beginPath();
      overlayCtx.moveTo(rect.width / 2, 16);
      overlayCtx.lineTo(rect.width / 2, rect.height - 16);
      overlayCtx.stroke();
      overlayCtx.restore();
    }

    if (!corners || corners.length !== 4 || !video.videoWidth) return;

    const box = getCoverBox(rect.width, rect.height, video.videoWidth, video.videoHeight);
    const pts = corners.map((p) => ({
      x: box.offX + p.x * box.scale,
      y: box.offY + p.y * box.scale,
    }));

    const strokeColor = isLocked ? '#22c55e' : '#38bdf8';
    const fillColor = isLocked ? 'rgba(34, 197, 94, 0.20)' : 'rgba(56, 189, 248, 0.12)';

    overlayCtx.beginPath();
    overlayCtx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < 4; i += 1) overlayCtx.lineTo(pts[i].x, pts[i].y);
    overlayCtx.closePath();

    overlayCtx.fillStyle = fillColor;
    overlayCtx.fill();

    overlayCtx.lineWidth = isLocked ? 3.5 : 2.5;
    overlayCtx.strokeStyle = strokeColor;
    overlayCtx.stroke();

    for (const p of pts) {
      overlayCtx.beginPath();
      overlayCtx.arc(p.x, p.y, isLocked ? 6.5 : 5.5, 0, Math.PI * 2);
      overlayCtx.fillStyle = strokeColor;
      overlayCtx.fill();
      overlayCtx.lineWidth = 2;
      overlayCtx.strokeStyle = '#fff';
      overlayCtx.stroke();
    }

    if (state.autoCapture && stableRatio > 0.15) {
      const cx = (pts[0].x + pts[2].x) / 2;
      const cy = (pts[0].y + pts[2].y) / 2;
      overlayCtx.beginPath();
      overlayCtx.arc(cx, cy, 22, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, stableRatio));
      overlayCtx.lineWidth = 4;
      overlayCtx.strokeStyle = strokeColor;
      overlayCtx.stroke();
    }
  }

  let renderRafId = null;
  let lastRenderTs = 0;

  function stopOverlayRenderLoop() {
    if (renderRafId !== null) {
      cancelAnimationFrame(renderRafId);
      renderRafId = null;
    }
    lastRenderTs = 0;
  }

  function startOverlayRenderLoop() {
    if (renderRafId !== null) return;
    const step = (ts) => {
      renderRafId = requestAnimationFrame(step);
      if (!state.cameraReady || editorModal.classList.contains('show')) return;

      const dt = lastRenderTs ? Math.min(0.05, Math.max(0.004, (ts - lastRenderTs) / 1000)) : 0.016;
      lastRenderTs = ts;

      if (!state.targetCorners) {
        state.displayCorners = null;
      } else if (!state.displayCorners) {
        state.displayCorners = state.targetCorners.map((p) => ({ x: p.x, y: p.y }));
      } else {
        const speed = state.isLocked ? 14 : 20;
        const factor = 1 - Math.exp(-dt * speed);
        for (let i = 0; i < 4; i += 1) {
          const dx = state.targetCorners[i].x - state.displayCorners[i].x;
          const dy = state.targetCorners[i].y - state.displayCorners[i].y;
          if (Math.hypot(dx, dy) < 0.8) {
            state.displayCorners[i].x = state.targetCorners[i].x;
            state.displayCorners[i].y = state.targetCorners[i].y;
          } else {
            state.displayCorners[i].x += dx * factor;
            state.displayCorners[i].y += dy * factor;
          }
        }
      }

      drawOverlay(state.displayCorners, state.isLocked, state.stableRatio);
    };
    renderRafId = requestAnimationFrame(step);
  }

  function setHintState(mode, text) {
    hintWant = null;
    if (hintBanner.textContent !== text) hintBanner.textContent = text;
    hintBanner.classList.toggle('tracking', mode === 'tracking');
    hintBanner.classList.toggle('locked', mode === 'locked');
    const phase = mode === 'locked' || mode === 'tracking' ? mode : 'searching';
    if (state.uiPhase !== phase) {
      state.uiPhase = phase;
      updateEngineStatus();
    }
  }

  // 검출 결과로 바뀌는 문구는 같은 요청이 일정 시간 이어질 때만 바꾼다 (문구 깜빡임 방지).
  // 잠금으로 올라갈 때는 바로, 다른 단계로 올라갈 때는 0.25초, 문서가 사라져 searching이 확정되면 0.15초,
  // 그 밖의 하강·문구 변경은 0.55초 기다린다.
  const HINT_RANK = { searching: 0, tracking: 1, locked: 2 };
  let hintWant = null;
  function requestHint(mode, text, now) {
    if (hintBanner.textContent === text && state.uiPhase === mode) {
      hintWant = null;
      return;
    }
    if (!hintWant || hintWant.text !== text || hintWant.mode !== mode) hintWant = { mode, text, since: now };
    const up = HINT_RANK[mode] > HINT_RANK[state.uiPhase];
    const wait = up
      ? (mode === 'locked' ? 0 : 250)
      : (mode === 'searching' && state.trackerState === 'searching' ? 150 : 550);
    if (now - hintWant.since >= wait) setHintState(mode, text);
  }

  // ===== ML 코너 검출 워커 =====
  const ml = {
    worker: null,
    ready: false,
    refinerReady: false,
    canTransferVideoFrame: typeof VideoFrame === 'function',
    failed: false,
    busy: false,
    reqId: 0,
    pending: null, // { id, region }
    sentAt: 0,
    timeouts: 0,
    lastMs: 0,
    loadMs: 0,
  };

  function updateEngineStatus() {
    const phaseLabel =
      state.uiPhase === 'locked'
        ? '잠금됨'
        : state.uiPhase === 'tracking'
          ? '추적 중'
          : '준비됨';
    const isTracking = state.uiPhase === 'tracking';
    if (ml.ready) {
      cvStatus.textContent = `${phaseLabel} · T3 ML`;
      cvStatus.classList.toggle('tracking-pill', isTracking);
      cvStatus.classList.toggle('ok', !isTracking);
    } else if (!ml.failed && ml.worker) {
      cvStatus.textContent = state.cvReady ? '모델 받는 중 · T3' : '로딩...';
      cvStatus.classList.remove('ok', 'tracking-pill');
    } else if (state.cvReady) {
      cvStatus.textContent = `${phaseLabel} · T3 기본`;
      cvStatus.classList.toggle('tracking-pill', isTracking);
      cvStatus.classList.toggle('ok', !isTracking);
    }
    updateDiagOverlay();
  }

  let diagEnabled = false;
  let diagTapTimes = [];
  const detectStepTimes = [];
  let lastPostMs = 0;

  function recordDetectTick() {
    const now = performance.now();
    detectStepTimes.push(now);
    while (detectStepTimes.length > 12) detectStepTimes.shift();
  }

  function getDetectFps() {
    if (detectStepTimes.length < 2) return 0;
    const span = detectStepTimes[detectStepTimes.length - 1] - detectStepTimes[0];
    return span > 0 ? ((detectStepTimes.length - 1) * 1000) / span : 0;
  }

  function updateDiagOverlay() {
    if (!diagOverlay || !diagEnabled) return;
    const mode = ml.ready
      ? 'ML'
      : ml.failed
        ? `기본(${window.__docscanMlError || 'err'})`
        : '로딩';
    const msTxt = ml.ready
      ? `${Math.round(ml.lastMs)}+${Math.round(lastPostMs)}ms`
      : '-';
    const pTxt = ml.ready ? `P=${(state.lastMlProb || 0).toFixed(2)}` : '';
    const sVal = typeof state.lastPaperScore === 'number' ? state.lastPaperScore.toFixed(2) : '-';
    const gateTxt = ml.ready
      ? state.lastLowContrast
        ? `S=${sVal}(LC)`
        : state.lastGateReason
          ? `${state.lastGateReason}(${sVal})`
          : `S=${sVal}`
      : state.trackerState;
    const resTxt = video.videoWidth ? `${video.videoWidth}×${video.videoHeight}` : '-';
    const fpsTxt = `${getDetectFps().toFixed(1)}fps`;
    const tr = activeTracker();
    const lockTxt = state.isLocked ? '잠금' : `${tr.stableCount}/${tr.stableFramesRequired}`;
    diagOverlay.textContent = [mode, msTxt, pTxt, gateTxt, fpsTxt, resTxt, lockTxt].filter(Boolean).join(' · ');
  }

  function toggleDiagOverlay(force) {
    diagEnabled = typeof force === 'boolean' ? force : !diagEnabled;
    if (diagOverlay) {
      diagOverlay.style.display = diagEnabled ? 'block' : 'none';
    }
    if (diagEnabled) updateDiagOverlay();
    showToast(diagEnabled ? '진단 표시 켜짐' : '진단 표시 꺼짐');
    return diagEnabled;
  }

  if (cvStatus) {
    cvStatus.style.cursor = 'pointer';
    cvStatus.addEventListener('click', () => {
      const now = performance.now();
      diagTapTimes = diagTapTimes.filter((t) => now - t < 1200);
      diagTapTimes.push(now);
      if (diagTapTimes.length >= 3) {
        diagTapTimes = [];
        toggleDiagOverlay();
      }
    });
  }

  const pendingRenders = new Map();

  async function renderInWorker(source, corners, mode, options) {
    const bitmap = await createImageBitmap(source);
    return new Promise((resolve, reject) => {
      const id = ++ml.reqId;
      const timer = setTimeout(() => {
        pendingRenders.delete(id);
        reject(new Error('보정 워커 응답 시간 초과'));
      }, 15000);
      pendingRenders.set(id, { resolve, reject, timer });
      try {
        ml.worker.postMessage({ type: 'render', id, bitmap, corners, mode, options }, [bitmap]);
      } catch (err) {
        bitmap.close();
        clearTimeout(timer);
        pendingRenders.delete(id);
        reject(err);
      }
    });
  }

  /**
   * 저장할 프레임에서 모서리를 다시 찾는다. 화면의 테두리는 0.1~0.3초 전 위치라 손이 움직이면 어긋난다.
   * 못 찾거나 화면의 테두리와 크게 다르면 null (화면의 테두리를 그대로 쓴다).
   */
  async function detectOnCapture(canvas, corners) {
    if (!ml.ready || !ml.worker) return null;
    const region = getVisibleVideoRegion();
    const scale = Math.min(1, 640 / Math.max(region.srcW, region.srcH));
    const w = Math.max(1, Math.round(region.srcW * scale));
    const h = Math.max(1, Math.round(region.srcH * scale));
    const probe = makeCanvas(w, h);
    const ctx = probe.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(canvas, region.srcX, region.srcY, region.srcW, region.srcH, 0, 0, w, h);
    const pixels = ctx.getImageData(0, 0, w, h).data.buffer;
    const id = ++ml.reqId;
    try {
      const { local, gate } = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingRenders.delete(id);
          reject(new Error('모서리 재확인 시간 초과'));
        }, 1500);
        pendingRenders.set(id, { resolve, reject, timer });
        ml.worker.postMessage({ type: 'infer', id, w, h, frame: { srcW: region.srcW, srcH: region.srcH, scale }, pixels }, [pixels]);
      });
      if (!local || gate.clippedCorners) return null;
      const found = local.map((p) => ({ x: p.x + region.srcX, y: p.y + region.srcY }));
      return window.DocScanEngine.quadIoU(found, corners) >= 0.8 ? found : null;
    } catch (_) {
      return null;
    }
  }

  function markMlFailed(reason) {
    if (ml.failed) return;
    ml.failed = true;
    ml.ready = false;
    ml.refinerReady = false;
    ml.busy = false;
    ml.pending = null;
    if (ml.worker) {
      try { ml.worker.terminate(); } catch (_) {}
    }
    ml.worker = null;
    for (const pending of pendingRenders.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason || '워커 오류'));
    }
    pendingRenders.clear();
    window.__docscanMlError = reason || 'unknown';
    updateEngineStatus();
  }

  function initMlDetector() {
    if (typeof Worker === 'undefined') {
      markMlFailed('Worker 미지원');
      return;
    }
    try {
      ml.worker = new Worker('./js/scan-worker.js');
    } catch (err) {
      markMlFailed(err && err.message);
      return;
    }
    // 첫 실행은 내려받기만 8초를 넘길 수 있다. 그동안은 기본 방식으로 찾고, 모델이 준비되면 바꾼다.
    const loadTimeout = setTimeout(() => {
      if (!ml.ready) markMlFailed('모델 준비 시간 초과');
    }, 120000);
    ml.worker.onerror = (ev) => {
      clearTimeout(loadTimeout);
      markMlFailed((ev && ev.message) || '워커 오류');
    };
    ml.worker.onmessageerror = () => {
      clearTimeout(loadTimeout);
      markMlFailed('워커 메시지 오류');
    };
    ml.worker.onmessage = (ev) => {
      const msg = ev.data || {};
      if (msg.type === 'ready') {
        clearTimeout(loadTimeout);
        ml.ready = true;
        ml.loadMs = msg.ms;
        ml.timeouts = 0;
        try { localStorage.setItem('docscan-trial-ml-ready', '1'); } catch (_) {}
        updateEngineStatus();
        if (state.cameraReady && state.trackerState === 'searching') {
          setHintState('searching', '문서를 비추면 잠금 후 자동으로 무음 촬영합니다');
        }
      } else if (msg.type === 'rendered' || msg.type === 'render-error') {
        const pending = pendingRenders.get(msg.id);
        if (!pending) return;
        pendingRenders.delete(msg.id);
        clearTimeout(pending.timer);
        if (msg.type === 'rendered') pending.resolve(msg.result);
        else pending.reject(new Error(msg.message));
      } else if (msg.type === 'refiner') {
        ml.refinerReady = msg.ready;
      } else if (msg.type === 'video-frame-error') {
        ml.canTransferVideoFrame = false;
        if (ml.pending?.id === msg.id) {
          ml.busy = false;
          ml.pending = null;
        }
      } else if (msg.type === 'result' && pendingRenders.has(msg.id)) {
        const pending = pendingRenders.get(msg.id);
        pendingRenders.delete(msg.id);
        clearTimeout(pending.timer);
        pending.resolve(msg);
      } else if (msg.type === 'result') {
        if (!ml.pending || ml.pending.id !== msg.id) return;
        const pendingInfo = ml.pending;
        ml.pending = null;
        ml.busy = false;
        ml.timeouts = 0;
        ml.lastMs = msg.ms;
        lastPostMs = msg.postMs;
        handleMlResult(msg, pendingInfo);
      } else if (msg.type === 'error' && pendingRenders.has(msg.id)) {
        const pending = pendingRenders.get(msg.id);
        pendingRenders.delete(msg.id);
        clearTimeout(pending.timer);
        pending.reject(new Error(msg.message));
      } else if (msg.type === 'error') {
        clearTimeout(loadTimeout);
        if (!ml.ready) markMlFailed(msg.message);
        else if (ml.pending?.id === msg.id) {
          ml.busy = false;
          ml.pending = null;
        }
      }
    };
    ml.worker.postMessage({ type: 'init' });
    updateEngineStatus();
  }

  function activeTracker() {
    return ml.ready ? state.mlTracker : state.tracker;
  }

  function resetTrackers() {
    state.tracker.reset();
    state.mlTracker.reset();
  }

  // 선명도 점수: 화면에 보이는 영역을 480px로 줄여 문서 내부만 측정
  function measureSharpness(region, fullCorners) {
    if (!state.cvReady || typeof cv === 'undefined') return 0;
    const maxDim = 480;
    const scale = Math.min(1, maxDim / Math.max(region.srcW, region.srcH));
    const w = Math.max(1, Math.round(region.srcW * scale));
    const h = Math.max(1, Math.round(region.srcH * scale));
    if (workCanvas.width !== w || workCanvas.height !== h) {
      workCanvas.width = w;
      workCanvas.height = h;
    }
    workCtx.drawImage(video, region.srcX, region.srcY, region.srcW, region.srcH, 0, 0, w, h);
    const m = cv.imread(workCanvas);
    try {
      const local = fullCorners.map((p) => ({ x: (p.x - region.srcX) * scale, y: (p.y - region.srcY) * scale }));
      return window.DocScanEngine.computeSharpnessScore(cv, m, local);
    } finally {
      m.delete();
    }
  }

  const pageCanvas = document.createElement('canvas');
  const pageCtx = pageCanvas.getContext('2d', { willReadFrequently: true });
  let capturedPage = null;
  let prevPageSig = null;
  let settleAnchorSig = null;
  let pageSettledSince = null;
  let stillSlips = 0;
  let lostSince = null;
  let sawPageFlip = false;
  // 장을 지운 뒤에는 종이를 한 번 치웠다가 놓으면 같은 장도 다시 자동 촬영한다.
  let retakeAllowed = false;
  let comparedAt = 0;
  // "새 장" 판정이 0.3초 간격으로 두 번 이어져야 찍는다. 옮기는 도중의 한 번 판정으로 중복 촬영하지 않는다.
  let differentVotes = 0;
  // 촬영을 앞둔 동안의 선명도 기록 [{ t, v }]
  let focusLog = [];

  /** 초점이 맞는 중(선명도가 오르는 중)이거나 방금보다 흐려졌으면 조금 기다린다. 0.6초가 지나면 그냥 찍는다. */
  function isFocusSettled(value, now) {
    focusLog.push({ t: now, v: value });
    if (now - focusLog[0].t >= 600) return true;
    if (focusLog.length < 2) return false;
    return value <= focusLog[focusLog.length - 2].v * 1.3 && value >= Math.max(...focusLog.map((f) => f.v)) * 0.5;
  }

  function resetPageWaitState(clearCaptured) {
    if (clearCaptured) {
      capturedPage = null;
      sawPageFlip = false;
      retakeAllowed = false;
    }
    prevPageSig = null;
    comparedAt = 0;
    differentVotes = 0;
    settleAnchorSig = null;
    pageSettledSince = null;
    stillSlips = 0;
    focusLog = [];
  }

  function snapPage(source) {
    const srcW = source.videoWidth || source.width;
    const srcH = source.videoHeight || source.height;
    const scale = Math.min(1, 960 / Math.max(srcW, srcH));
    const w = Math.max(1, Math.round(srcW * scale));
    const h = Math.max(1, Math.round(srcH * scale));
    if (pageCanvas.width !== w || pageCanvas.height !== h) {
      pageCanvas.width = w;
      pageCanvas.height = h;
    }
    pageCtx.imageSmoothingQuality = 'high';
    pageCtx.drawImage(source, 0, 0, w, h);
    return scale;
  }

  // source가 null이면 snapPage로 남겨 둔 화면(모델이 본 화면)을 쓴다.
  function fingerprintPage(source, corners) {
    const scale = source ? snapPage(source) : Math.min(1, 960 / Math.max(video.videoWidth, video.videoHeight));
    const { width: w, height: h } = pageCanvas;
    const rgba = pageCtx.getImageData(0, 0, w, h).data;
    const local = corners.map((p) => ({ x: p.x * scale, y: p.y * scale }));
    const signature = window.DocScanEngine.fingerprintPixels(rgba, w, h, local);
    signature.corners = corners;
    return signature;
  }

  /**
   * 검출 결과(영상 전체 좌표) 공통 처리: 추적·잠금·안내 문구·자동 촬영.
   * info.clippedCorners: 화면 가장자리에 붙은 모서리 수, info.reason: 게이트 거부 이유
   */
  function applyDetection(tracker, fullCorners, region, info) {
    const now = performance.now();
    if (retakeAllowed && !fullCorners && !state.capturing) resetPageWaitState(true);
    const tracked = tracker.update(fullCorners, video.videoWidth, video.videoHeight, now);
    const clipped = fullCorners ? info.clippedCorners || 0 : 0;
    const isLocked = Boolean(tracked.isLocked && !clipped && info.reason !== 'clipped');
    // 한 번만 잡힌 사각형은 보여 주지 않는다 (엉뚱한 사각형 깜빡임 방지)
    const show = info.reason !== 'clipped' && tracked.corners && (isLocked || tracker.seenCount >= 2);

    const nextTrackerState = show ? (isLocked ? 'locked' : 'tracking') : 'searching';
    state.targetCorners = show ? tracked.corners.map((p) => ({ x: p.x, y: p.y })) : null;
    state.isLocked = Boolean(show && isLocked);
    state.stableRatio = show ? tracked.stableRatio : 0;
    state.trackerState = nextTrackerState;
    state.lastClipped = clipped;

    // 검출이 한두 번 빠진 것은 넘김이 아니다. 0.25초 넘게 놓쳤을 때만 넘김으로 보고 정지 시간을 다시 센다.
    if (isLocked && fullCorners) lostSince = null;
    else {
      lostSince ??= now;
      if (now - lostSince >= 250) {
        if (capturedPage) sawPageFlip = true;
        resetPageWaitState(false);
      }
    }
    if (!show) {
      shutterBtn.classList.remove('ready');
      if (info.reason === 'clipped') {
        requestHint('searching', '문서가 화면 밖으로 나갔어요 · 조금 멀리서 비춰 주세요', now);
      } else {
        requestHint(
          'searching',
          state.splitBook ? '책 양면 중앙을 노란 선에 맞춰 비춰 주세요' : '문서를 찾는 중 · 네 모서리가 보이게 비춰 주세요',
          now
        );
      }
      return;
    }

    shutterBtn.classList.add('ready');
    if (clipped > 0 || info.reason === 'clipped') {
      requestHint('tracking', '문서가 화면 밖으로 나갔어요 · 조금 멀리서 비춰 주세요', now);
      return;
    }

    let isSharpEnough = true;
    const checkFocus = () => {
      try {
        state.lastSharpness = measureSharpness(region, fullCorners || tracked.corners);
      } catch (_) {
        state.lastSharpness = 0;
      }
      isSharpEnough = isFocusSettled(state.lastSharpness, now) && state.lastSharpness >= 18;
    };

    let signature = null;
    if (state.autoCapture) {
      if (isLocked && fullCorners && !state.capturing) {
        // 따라오는 테두리(tracked)는 손떨림보다 늦다. 모델이 본 화면과 그 화면의 모서리로 비교해야 종이가 멈춘 것을 안다.
        signature = fingerprintPage(info.snapped ? null : video, fullCorners);
        const prevMotion = prevPageSig
          ? window.DocScanEngine.measurePageMotion(prevPageSig, signature)
          : { still: false, slight: false, bigBlocks: 0 };
        const anchorMotion = settleAnchorSig
          ? window.DocScanEngine.measurePageMotion(settleAnchorSig, signature)
          : { still: true, slight: true };
        if (
          capturedPage &&
          (prevMotion.bigBlocks >= 14 || window.DocScanEngine.measurePageMotion(capturedPage, signature).bigBlocks >= 18)
        ) {
          sawPageFlip = true;
        }
        if (prevMotion.still && anchorMotion.still) {
          stillSlips = 0;
          if (pageSettledSince === null) {
            pageSettledSince = now;
            settleAnchorSig = signature;
          }
        } else if (pageSettledSince !== null && stillSlips === 0 && prevMotion.slight && anchorMotion.slight) {
          // 약한 어긋남 한 번으로 정지 시간을 처음부터 다시 세지 않는다.
          stillSlips = 1;
        } else {
          stillSlips = 0;
          pageSettledSince = null;
          settleAnchorSig = signature;
        }
        prevPageSig = signature;
      }
      if (capturedPage) {
        const settled = signature && pageSettledSince !== null && now - pageSettledSince >= 450;
        // 내용 비교는 무거우므로 0.3초에 한 번만 한다.
        if (settled && now - comparedAt >= 300) {
          comparedAt = now;
          const different = window.DocScanEngine.isDifferentPage(capturedPage, signature, Math.hypot(region.srcW, region.srcH), {
            afterFlip: sawPageFlip,
          });
          differentVotes = different ? differentVotes + 1 : 0;
          if (!different) focusLog = [];
        }
        if (differentVotes >= 1) checkFocus();
        // 0.45초 정지를 이미 확인했으므로 새 장이면 바로 찍는다. 더 기다리면 손떨림에 정지가 풀려 놓친다.
        if (!(settled && differentVotes >= 2)) {
          requestHint(isLocked ? 'locked' : 'tracking', '새 페이지를 기다리는 중', now);
          return;
        }
      } else if (isLocked) {
        if (pageSettledSince !== null) checkFocus();
        if (pageSettledSince === null || now - pageSettledSince < 300) {
          requestHint('locked', '잠금됨 · 잠시 고정하면 자동 촬영', now);
          return;
        }
      }
    }

    if (isLocked) {
      if (state.autoCapture && isSharpEnough && fullCorners && state.cvReady && !state.capturing) {
        setHintState('locked', '잠금됨 · 자동 무음 촬영!');
        captureFromVideo(signature || fingerprintPage(video, tracked.corners));
        return;
      }
      requestHint(
        'locked',
        state.autoCapture
          ? isSharpEnough
            ? '잠금됨 · 자동 무음 촬영!'
            : '잠금됨 · 초점 맞추는 중...'
          : '잠금됨 · 버튼을 눌러 무음 촬영',
        now
      );
    } else {
      requestHint(
        'tracking',
        state.autoCapture ? '테두리 맞추는 중 · 잠시 고정하면 잠금' : '문서 인식됨 · 버튼을 눌러 무음 촬영',
        now
      );
    }
  }

  const paperCanvas = document.createElement('canvas');
  const paperCtx = paperCanvas.getContext('2d', { willReadFrequently: true });
  function handleMlResult(msg, pendingInfo) {
    if (!state.cameraReady || state.capturing || editorModal.classList.contains('show')) return;
    const { region } = pendingInfo;
    recordDetectTick();
    const { gate, paper, local, prob } = msg;
    state.lastPaperScore = paper?.score;
    state.lastLowContrast = Boolean(paper?.lowContrast);
    state.lastMlProb = prob;
    state.lastGateReason = gate.reason;
    const fullCorners = local ? local.map((p) => ({ x: p.x + region.srcX, y: p.y + region.srcY })) : null;
    applyDetection(state.mlTracker, fullCorners, region, { ...gate, snapped: pendingInfo.snapped });
    updateDiagOverlay();
  }

  function runMlStep(region) {
    const now = performance.now();
    if (ml.busy) {
      if (ml.sentAt && now - ml.sentAt > 2500) {
        ml.busy = false;
        ml.pending = null;
        ml.timeouts += 1;
        if (ml.timeouts >= 2) {
          markMlFailed('추론 응답 지연');
          return;
        }
      } else {
        return;
      }
    }
    const scale = Math.min(1, 640 / Math.max(region.srcW, region.srcH));
    const w = Math.max(1, Math.round(region.srcW * scale));
    const h = Math.max(1, Math.round(region.srcH * scale));
    const id = ++ml.reqId;
    ml.busy = true;
    ml.sentAt = now;
    const snapped = state.autoCapture && (state.isLocked || state.stableRatio >= 0.5);
    if (snapped) snapPage(video);
    ml.pending = { id, region: { ...region }, snapped };
    const msg = { type: 'infer', id, w, h, frame: { srcW: region.srcW, srcH: region.srcH, scale } };
    if (ml.canTransferVideoFrame) {
      let videoFrame;
      try {
        videoFrame = new VideoFrame(video, { timestamp: Math.round(now * 1000) });
        ml.worker.postMessage({ ...msg, videoFrame, region }, [videoFrame]);
        return;
      } catch (_) {
        videoFrame?.close();
        ml.canTransferVideoFrame = false;
      }
    }
    if (paperCanvas.width !== w || paperCanvas.height !== h) {
      paperCanvas.width = w;
      paperCanvas.height = h;
    }
    paperCtx.drawImage(video, region.srcX, region.srcY, region.srcW, region.srcH, 0, 0, w, h);
    const pixels = paperCtx.getImageData(0, 0, w, h).data.buffer;
    ml.worker.postMessage({ ...msg, pixels }, [pixels]);
  }

  function runClassicStep(region) {
    const maxDim = 480;
    const scale = Math.min(1, maxDim / Math.max(region.srcW, region.srcH));
    const w = Math.max(1, Math.round(region.srcW * scale));
    const h = Math.max(1, Math.round(region.srcH * scale));
    if (workCanvas.width !== w || workCanvas.height !== h) {
      workCanvas.width = w;
      workCanvas.height = h;
    }
    workCtx.drawImage(video, region.srcX, region.srcY, region.srcW, region.srcH, 0, 0, w, h);
    let srcMat = null;
    try {
      srcMat = cv.imread(workCanvas);
      const prevSmall = state.tracker.current
        ? state.tracker.current.map((p) => ({ x: (p.x - region.srcX) * scale, y: (p.y - region.srcY) * scale }))
        : null;
      const res = window.DocScanEngine.detectCornersFromMat(cv, srcMat, {
        detectMaxDim: maxDim,
        prevCorners: prevSmall,
      });
      const fullCorners = res.corners
        ? res.corners.map((p) => ({ x: p.x / scale + region.srcX, y: p.y / scale + region.srcY }))
        : null;
      let clippedCorners = 0;
      if (res.corners) {
        const mx = w * 0.015;
        const my = h * 0.015;
        for (const p of res.corners) {
          if (p.x <= mx || p.y <= my || p.x >= w - 1 - mx || p.y >= h - 1 - my) clippedCorners += 1;
        }
      }
      applyDetection(state.tracker, fullCorners, region, { clippedCorners, reason: null });
      recordDetectTick();
      updateDiagOverlay();
    } finally {
      if (srcMat) srcMat.delete();
    }
  }

  let detectTimer = null;
  function startDetectionLoop() {
    if (detectTimer) clearInterval(detectTimer);
    startOverlayRenderLoop();
    // 검출은 한 번에 하나만 요청하고 미리보기 렌더링과 별도로 최대 10Hz로 실행한다.
    detectTimer = setInterval(() => {
      if (!state.cameraReady || state.capturing || editorModal.classList.contains('show')) return;
      if (video.readyState < 2 || !video.videoWidth) return;
      const region = getVisibleVideoRegion();
      if (!region.srcW || !region.srcH) return;
      try {
        if (ml.ready) runMlStep(region);
        else if (state.cvReady && !state._classicTick) {
          // ML 모델을 받는 중이거나 실패했을 때만 고전 방식으로 폴백한다.
          // 고전 방식은 두 번에 한 번 실행한다.
          state._classicTick = true;
          runClassicStep(region);
        } else {
          state._classicTick = false;
        }
      } catch (_) {
        ml.busy = false;
      }
    }, 100);
  }

  const burstProbeCanvas = document.createElement('canvas');
  const burstProbeCtx = burstProbeCanvas.getContext('2d', { willReadFrequently: true });

  async function captureSharpestFrame(corners, sampleCount, intervalMs) {
    const count = sampleCount || 4;
    const gap = intervalMs || 55;
    let bestCanvas = null;
    let bestScore = -1;

    for (let i = 0; i < count; i += 1) {
      if (i > 0) await new Promise((r) => setTimeout(r, gap));
      if (!video.videoWidth || !video.videoHeight) continue;
      const w = video.videoWidth;
      const h = video.videoHeight;
      let score = 0;
      if (state.cvReady && typeof cv !== 'undefined') {
        const sc = Math.min(1, 640 / Math.max(w, h));
        const sw = Math.max(1, Math.round(w * sc));
        const sh = Math.max(1, Math.round(h * sc));
        if (burstProbeCanvas.width !== sw || burstProbeCanvas.height !== sh) {
          burstProbeCanvas.width = sw;
          burstProbeCanvas.height = sh;
        }
        burstProbeCtx.drawImage(video, 0, 0, sw, sh);
        const m = cv.imread(burstProbeCanvas);
        try {
          const scaledCorners = corners ? corners.map((p) => ({ x: p.x * sc, y: p.y * sc })) : null;
          score = window.DocScanEngine.computeSharpnessScore(cv, m, scaledCorners);
        } finally {
          m.delete();
        }
      }
      if (!bestCanvas || score > bestScore) {
        if (!bestCanvas) bestCanvas = makeCanvas(w, h);
        if (bestCanvas.width !== w || bestCanvas.height !== h) {
          bestCanvas.width = w;
          bestCanvas.height = h;
        }
        bestCanvas.getContext('2d').drawImage(video, 0, 0);
        bestScore = score;
      }
    }
    return { canvas: bestCanvas, score: bestScore };
  }

  async function captureFromVideo(signature = null) {
    if (!state.cameraReady || !video.videoWidth || state.capturing) return;
    state.capturing = true;
    shutterBtn.disabled = true;
    try {
      const tr = activeTracker();
      let corners = tr.current && state.targetCorners ? tr.current.map((p) => ({ x: p.x, y: p.y })) : null;

      const picked = await captureSharpestFrame(corners, 4, 55);
      const fullCanvas = picked.canvas;
      if (!fullCanvas) return;

      triggerSilentFeedback();
      if (corners) corners = (await detectOnCapture(fullCanvas, corners)) || corners;

      if (!corners && state.cvReady) {
        const scale = Math.min(1, 640 / Math.max(fullCanvas.width, fullCanvas.height));
        const w = Math.max(1, Math.round(fullCanvas.width * scale));
        const h = Math.max(1, Math.round(fullCanvas.height * scale));
        burstProbeCanvas.width = w;
        burstProbeCanvas.height = h;
        burstProbeCtx.drawImage(fullCanvas, 0, 0, w, h);
        const m = cv.imread(burstProbeCanvas);
        try {
          const result = window.DocScanEngine.detectCornersFromMat(cv, m, {
            detectMaxDim: 640,
            jscanifyClass: window.jscanify,
          });
          corners = result.corners?.map((p) => ({
            x: p.x * fullCanvas.width / w,
            y: p.y * fullCanvas.height / h,
          })) ?? null;
        } finally {
          m.delete();
        }
      }

      // 실제로 저장된 최고 선명 프레임에서 페이지 지문을 뽑아 다음 페이지와 비교한다.
      if (corners && !state.lastClipped) {
        try { signature = fingerprintPage(fullCanvas, corners); } catch (_) {}
      }
      // 저장한 장의 지도는 지금 만들어 원본 화면 복사본을 놓아 준다.
      if (signature) void signature.ink;

      if (state.continuous) {
        await addScannedCanvas(fullCanvas, corners, state.filterMode, true);
        fullCanvas.width = 0;
        fullCanvas.height = 0;
      } else {
        openNewCaptureEditor(fullCanvas, corners);
      }
      if (signature) {
        capturedPage = signature;
        sawPageFlip = false;
        resetPageWaitState(false);
        if (state.autoCapture && state.continuous && state.isLocked) {
          setHintState('locked', '새 페이지를 기다리는 중');
        }
      }
    } catch (err) {
      showToast(`촬영 오류: ${err.message}`);
    } finally {
      state.capturing = false;
      shutterBtn.disabled = false;
    }
  }

  // ===== iOS 공유 시트 (Web Share API) -> 파일에 저장 -> iCloud Drive =====
  function downloadFilesFallback(files) {
    for (const f of files) {
      const url = URL.createObjectURL(f);
      const a = document.createElement('a');
      a.href = url;
      a.download = f.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    }
  }

  async function shareFilesToIcloud(files) {
    if (navigator.share && (!navigator.canShare || navigator.canShare({ files }))) {
      try {
        await navigator.share({
          title: 'docscan 스캔 저장',
          files,
        });
        state.pendingShareFiles = null;
        readyShareBar.style.display = 'none';
        showToast('저장됨 · 다음 문서는 [비우기]로 정리하세요');
        return { shared: true, method: 'web-share' };
      } catch (err) {
        if (err && err.name === 'AbortError') {
          showToast('저장 취소됨');
          return { shared: false, method: 'cancelled' };
        }
        if (err && err.name === 'NotAllowedError') {
          state.pendingShareFiles = files;
          readyShareText.textContent = `${files[0].name} 준비 완료 — 아래 버튼을 눌러 iCloud에 저장하세요`;
          readyShareBar.style.display = 'flex';
          return { shared: false, method: 'needs-gesture' };
        }
        throw err;
      }
    }

    downloadFilesFallback(files);
    showToast(`저장됨 (${files.length}개 파일)`);
    return { shared: true, method: 'download' };
  }

  async function handleSaveClick() {
    if (state.pages.length === 0 || state.saving) return;
    const pending = refiner.pending();
    if (pending && !window.confirm(`보정 중인 장이 ${pending}장 있습니다.\n지금 저장하면 그 장은 보정 전 모서리로 저장됩니다.\n\n[확인] 지금 저장   [취소] 기다리기`)) {
      showToast('[보정 중] 표시가 없어지면 저장을 눌러 주세요');
      return;
    }
    state.saving = true;
    readyShareBar.style.display = 'none';

    const stamp = formatDateStamp();
    const timeTag = formatTimeStamp();

    try {
      let filesToShare = [];

      if (state.exportFormat === 'jpg') {
        setBusyButton(saveBtn, true, '준비 중…');
        filesToShare = state.pages.map((p, idx) => {
          const num = String(idx + 1).padStart(3, '0');
          return new File([p.blob], `스캔_${stamp}_${timeTag}_${num}.jpg`, { type: 'image/jpeg' });
        });
        if (filesToShare.length > 20) {
          showToast('JPG가 20장을 넘습니다. 많은 페이지는 PDF 형식을 권장합니다.');
        }
      } else {
        const blobs = state.pages.map((p) => p.blob);
        let pdfBlob;
        if (state.ocrEnabled) {
          setBusyButton(saveBtn, true, 'OCR 중…');
          try {
            pdfBlob = await window.DocScanBrowserOcr.buildSearchablePdfBlob(blobs, (msg) => {
              hintBanner.textContent = msg;
              saveBtn.lastChild.textContent = msg.includes('%') ? `OCR ${msg.split('· ')[1]}` : 'OCR 중…';
            });
          } catch (err) {
            // 글자 인식이 안 돼도 스캔은 저장할 수 있어야 한다.
            showToast(`글자 인식 실패 · 일반 PDF로 저장합니다 (${err.message})`);
            pdfBlob = await window.DocScanPdfBuilder.buildPdfBlobFromJpegBlobs(blobs);
          }
        } else {
          setBusyButton(saveBtn, true, 'PDF 중…');
          pdfBlob = await window.DocScanPdfBuilder.buildPdfBlobFromJpegBlobs(blobs);
        }
        const pdfName = `스캔_${stamp}_${timeTag}.pdf`;
        filesToShare = [new File([pdfBlob], pdfName, { type: 'application/pdf' })];
      }

      await shareFilesToIcloud(filesToShare);
    } catch (err) {
      showToast(`저장 오류: ${err.message}`);
    } finally {
      state.saving = false;
      updateSaveUi(false);
    }
  }

  // ===== 영역 재수정 / 회전 / 보정 / 순서변경 / 삭제 모달 =====
  function syncEditorFilterButtons() {
    document.querySelectorAll('[data-editor-filter]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.editorFilter === state.editFilterMode);
    });
  }

  function updateEditorHeaderForExisting() {
    const idx = state.pages.findIndex((p) => p.id === state.editPageId);
    if (idx < 0) return;
    editorTitle.textContent = `${idx + 1} / ${state.pages.length}쪽 편집`;
    editorReorderGroup.style.display = state.pages.length > 1 ? 'inline-flex' : 'none';
    editorMoveLeftBtn.disabled = idx === 0;
    editorMoveRightBtn.disabled = idx === state.pages.length - 1;
  }

  function openNewCaptureEditor(sourceCanvas, detectedCorners) {
    state.editPageId = null;
    state.editHasRaw = true;
    state.editRawCanvas = sourceCanvas;
    state.editRotation = 0;
    state.editSourceCanvas = sourceCanvas;
    state.editFilterMode = state.filterMode;
    state.editCorners =
      detectedCorners && detectedCorners.length === 4
        ? detectedCorners.map((p) => ({ x: p.x, y: p.y }))
        : defaultCornersForCanvas(sourceCanvas, 0.08);
    state.editDragIndex = -1;
    state.editDragPointer = null;

    editorTitle.textContent = '영역 확인';
    editorCancelBtn.textContent = '다시 촬영';
    editorConfirmBtn.textContent = '페이지 추가';
    editorNotice.style.display = 'none';
    editorReorderGroup.style.display = 'none';
    editorDeleteBtn.style.display = 'none';
    editorHint.textContent = '초록색 모서리를 드래그하면 돋보기로 확대되어 정확히 맞출 수 있습니다.';
    syncEditorFilterButtons();
    editorModal.classList.add('show');
    requestAnimationFrame(renderEditor);
  }

  async function openPageEditor(pageId) {
    const page = state.pages.find((p) => p.id === pageId);
    if (!page) return;
    try {
      const hasRaw = Boolean(page.rawBlob);
      const baseCanvas = await blobToCanvas(hasRaw ? page.rawBlob : page.blob);
      const rot = page.rotation || 0;
      // 저장된 corners는 이미 저장 시점의 회전된 캔버스 좌표계이므로, 회전된 캔버스를 바로 준비
      const displayCanvas = hasRaw ? rotateCanvas(baseCanvas, rot) : baseCanvas;

      state.editPageId = page.id;
      state.editHasRaw = hasRaw;
      state.editRawCanvas = baseCanvas;
      state.editRotation = hasRaw ? rot : 0;
      state.editSourceCanvas = displayCanvas;
      state.editFilterMode = page.mode || state.filterMode;
      state.editCorners =
        hasRaw && page.corners && page.corners.length === 4
          ? page.corners.map((p) => ({ x: p.x, y: p.y }))
          : defaultCornersForCanvas(displayCanvas, 0);
      state.editDragIndex = -1;
      state.editDragPointer = null;

      editorCancelBtn.textContent = '취소';
      editorConfirmBtn.textContent = '적용';
      editorDeleteBtn.style.display = '';
      updateEditorHeaderForExisting();

      if (!hasRaw) {
        editorNotice.style.display = 'block';
        editorNotice.textContent =
          '이전 버전에서 촬영된 페이지라 원본이 없어 자르기 영역 수정은 불가합니다(회전·보정 변경·순서·삭제는 가능).';
        editorHint.textContent = '새로 촬영한 페이지부터는 네 모서리를 자유롭게 다시 맞출 수 있습니다.';
      } else {
        editorNotice.style.display = 'none';
        editorHint.textContent = '초록색 모서리를 드래그하면 돋보기로 확대되어 정확히 맞출 수 있습니다.';
      }

      syncEditorFilterButtons();
      editorModal.classList.add('show');
      requestAnimationFrame(renderEditor);
    } catch (err) {
      showToast(`편집 열기 실패: ${err.message}`);
    }
  }

  function closeEditorModal() {
    editorModal.classList.remove('show');
    state.editPageId = null;
    state.editRawCanvas = null;
    state.editSourceCanvas = null;
    state.editDragIndex = -1;
    state.editDragPointer = null;
  }

  function drawMagnifierLoupe(rect) {
    if (state.editDragIndex < 0 || !state.editSourceCanvas || !state.editCorners) return;
    const corner = state.editCorners[state.editDragIndex];
    const src = state.editSourceCanvas;
    const ptr = state.editDragPointer || { px: rect.width / 2, py: rect.height / 2 };

    const radius = 50;
    const margin = 16;
    // 손가락이 왼쪽에 있으면 오른쪽 위, 오른쪽에 있으면 왼쪽 위에 돋보기 배치
    const lx = ptr.px < rect.width * 0.5 ? rect.width - radius - margin : radius + margin;
    const ly = radius + margin;

    const zoom = 2.4;
    const sampleRadius = (radius / state.editTransform.scale) / zoom;

    editorCtx.save();
    editorCtx.beginPath();
    editorCtx.arc(lx, ly, radius, 0, Math.PI * 2);
    editorCtx.closePath();
    editorCtx.fillStyle = '#000';
    editorCtx.fill();
    editorCtx.clip();

    const sx = corner.x - sampleRadius;
    const sy = corner.y - sampleRadius;
    const sw = sampleRadius * 2;
    const sh = sampleRadius * 2;
    editorCtx.drawImage(src, sx, sy, sw, sh, lx - radius, ly - radius, radius * 2, radius * 2);

    // 십자 조준선
    editorCtx.strokeStyle = '#22c55e';
    editorCtx.lineWidth = 1.5;
    editorCtx.beginPath();
    editorCtx.moveTo(lx - 14, ly);
    editorCtx.lineTo(lx + 14, ly);
    editorCtx.moveTo(lx, ly - 14);
    editorCtx.lineTo(lx, ly + 14);
    editorCtx.stroke();
    editorCtx.restore();

    // 돋보기 외곽 테두리
    editorCtx.save();
    editorCtx.beginPath();
    editorCtx.arc(lx, ly, radius, 0, Math.PI * 2);
    editorCtx.lineWidth = 3;
    editorCtx.strokeStyle = '#ffffff';
    editorCtx.stroke();
    editorCtx.beginPath();
    editorCtx.arc(lx, ly, radius + 2, 0, Math.PI * 2);
    editorCtx.lineWidth = 1.5;
    editorCtx.strokeStyle = '#22c55e';
    editorCtx.stroke();
    editorCtx.restore();
  }

  function renderEditor() {
    if (!state.editSourceCanvas) return;
    const rect = editorCanvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = window.devicePixelRatio || 1;
    editorCanvas.width = Math.round(rect.width * dpr);
    editorCanvas.height = Math.round(rect.height * dpr);
    editorCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    editorCtx.clearRect(0, 0, rect.width, rect.height);

    const src = state.editSourceCanvas;
    const box = getContainBox(rect.width, rect.height, src.width, src.height);
    state.editTransform = box;
    editorCtx.drawImage(src, box.offX, box.offY, box.drawW, box.drawH);

    if (state.editHasRaw && state.editCorners && state.editCorners.length === 4) {
      const pts = state.editCorners.map((p) => ({
        x: box.offX + p.x * box.scale,
        y: box.offY + p.y * box.scale,
      }));

      editorCtx.beginPath();
      editorCtx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < 4; i += 1) editorCtx.lineTo(pts[i].x, pts[i].y);
      editorCtx.closePath();
      editorCtx.fillStyle = 'rgba(34, 197, 94, 0.16)';
      editorCtx.fill();
      editorCtx.lineWidth = 2.5;
      editorCtx.strokeStyle = '#22c55e';
      editorCtx.stroke();

      pts.forEach((p, idx) => {
        const active = idx === state.editDragIndex;
        editorCtx.beginPath();
        editorCtx.arc(p.x, p.y, active ? 19 : 15, 0, Math.PI * 2);
        editorCtx.fillStyle = active ? 'rgba(34, 197, 94, 0.95)' : 'rgba(34, 197, 94, 0.8)';
        editorCtx.fill();
        editorCtx.lineWidth = 3;
        editorCtx.strokeStyle = '#fff';
        editorCtx.stroke();
      });

      drawMagnifierLoupe(rect);
    }
  }

  function pointerToImageCoords(e) {
    const rect = editorCanvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const { scale, offX, offY } = state.editTransform;
    const src = state.editSourceCanvas;
    return {
      px,
      py,
      ix: Math.max(0, Math.min(src.width - 1, (px - offX) / scale)),
      iy: Math.max(0, Math.min(src.height - 1, (py - offY) / scale)),
    };
  }

  editorCanvas.addEventListener('pointerdown', (e) => {
    if (!state.editHasRaw || !state.editCorners) return;
    const { px, py } = pointerToImageCoords(e);
    const { scale, offX, offY } = state.editTransform;
    let bestIdx = -1;
    let bestDist = 48;
    state.editCorners.forEach((c, i) => {
      const cx = offX + c.x * scale;
      const cy = offY + c.y * scale;
      const d = Math.hypot(px - cx, py - cy);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    });
    if (bestIdx >= 0) {
      state.editDragIndex = bestIdx;
      state.editDragPointer = { px, py };
      editorCanvas.setPointerCapture(e.pointerId);
      renderEditor();
    }
  });

  editorCanvas.addEventListener('pointermove', (e) => {
    if (state.editDragIndex < 0) return;
    const { px, py, ix, iy } = pointerToImageCoords(e);
    state.editCorners[state.editDragIndex] = { x: ix, y: iy };
    state.editDragPointer = { px, py };
    renderEditor();
  });

  editorCanvas.addEventListener('pointerup', () => {
    if (state.editDragIndex >= 0) {
      state.editDragIndex = -1;
      state.editDragPointer = null;
      renderEditor();
    }
  });

  editorRotateBtn.addEventListener('click', () => {
    if (!state.editSourceCanvas || state.editBusy) return;
    const oldW = state.editSourceCanvas.width;
    const oldH = state.editSourceCanvas.height;
    state.editRotation = (state.editRotation + 90) % 360;
    state.editSourceCanvas = rotateCanvas(state.editSourceCanvas, 90);
    if (state.editHasRaw && state.editCorners && state.editCorners.length === 4) {
      state.editCorners = rotateCorners90CW(state.editCorners, oldW, oldH);
    } else {
      state.editCorners = defaultCornersForCanvas(state.editSourceCanvas, 0);
    }
    renderEditor();
    showToast('90° 회전됨');
  });

  async function moveEditingPage(delta) {
    if (state.editPageId === null || state.editBusy) return;
    const idx = state.pages.findIndex((p) => p.id === state.editPageId);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= state.pages.length) return;

    const a = state.pages[idx];
    const b = state.pages[nextIdx];
    const oa = typeof a.order === 'number' ? a.order : a.id;
    const ob = typeof b.order === 'number' ? b.order : b.id;
    a.order = ob;
    b.order = oa;
    state.pages[idx] = b;
    state.pages[nextIdx] = a;

    await window.DocScanStore.updatePage(a);
    await window.DocScanStore.updatePage(b);
    updateEditorHeaderForExisting();
    renderThumbStrip();
    showToast(`순서 변경됨 (${nextIdx + 1}쪽)`);
  }

  editorMoveLeftBtn.addEventListener('click', () => moveEditingPage(-1));
  editorMoveRightBtn.addEventListener('click', () => moveEditingPage(1));

  editorDeleteBtn.addEventListener('click', async () => {
    if (state.editPageId === null || state.editBusy) return;
    const id = state.editPageId;
    closeEditorModal();
    await removePageById(id);
    retakeAllowed = true;
    showToast('삭제됨');
  });

  editorCancelBtn.addEventListener('click', () => {
    if (state.editBusy) return;
    // 새 촬영 확인 창의 "다시 촬영"은 같은 장을 다시 찍게 한다.
    if (state.editPageId === null) resetPageWaitState(true);
    closeEditorModal();
  });

  async function applyEditor() {
    if (!state.editSourceCanvas || state.editBusy) return;
    state.editBusy = true;
    const isExisting = state.editPageId !== null;
    setBusyButton(editorConfirmBtn, true, isExisting ? '적용 중…' : '보정 중…');
    try {
      const src = state.editSourceCanvas;
      const corners = state.editHasRaw ? state.editCorners : defaultCornersForCanvas(src, 0);
      const mode = state.editFilterMode;

      if (!isExisting) {
        closeEditorModal();
        await addScannedCanvas(src, corners, mode);
        return;
      }

      const page = state.pages.find((p) => p.id === state.editPageId);
      if (!page) {
        closeEditorModal();
        return;
      }

      // 사람이 손댄 장은 보정이 덮어쓰지 않는다(첫 await 전에 표시).
      page.userEdited = true;
      const { pages: [single] } = await processScan(src, corners, mode, false);
      const updatedRecord = {
        ...page,
        userEdited: true,
        refine: null,
        blob: single.blob,
        width: single.width,
        height: single.height,
        corners: state.editHasRaw ? corners.map((p) => ({ x: p.x, y: p.y })) : page.corners,
        rotation: state.editHasRaw ? state.editRotation : 0,
        mode,
      };
      await window.DocScanStore.updatePage(updatedRecord);

      if (page.thumbUrl) URL.revokeObjectURL(page.thumbUrl);
      const newThumbUrl = URL.createObjectURL(single.blob);
      const idx = state.pages.findIndex((p) => p.id === page.id);
      if (idx >= 0) {
        state.pages[idx] = { ...updatedRecord, thumbUrl: newThumbUrl };
      }
      state.lastAddedIds.add(page.id);
      closeEditorModal();
      updateSaveUi(false);
      showToast('수정 적용됨');
    } catch (err) {
      showToast(`적용 오류: ${err.message}`);
    } finally {
      state.editBusy = false;
      setBusyButton(editorConfirmBtn, false, '', isExisting ? '적용' : '페이지 추가');
    }
  }

  editorConfirmBtn.addEventListener('click', applyEditor);

  // ===== 카메라 초기화 (iOS Safari + 홈 화면 PWA 대응) =====
  let activeStream = null;

  function stopCamera() {
    if (detectTimer) {
      clearInterval(detectTimer);
      detectTimer = null;
    }
    stopOverlayRenderLoop();
    ml.busy = false;
    ml.pending = null;
    state.targetCorners = null;
    state.displayCorners = null;
    state.isLocked = false;
    state.trackerState = 'searching';
    state.uiPhase = 'searching';
    hintWant = null;
    updateEngineStatus();
    resetPageWaitState(true);
    resetTrackers();
    if (activeStream) {
      activeStream.getTracks().forEach((t) => {
        try { t.stop(); } catch (_) {}
      });
      activeStream = null;
    }
    video.srcObject = null;
    state.cameraReady = false;
  }

  function updateResPill() {
    if (!resPill) return;
    if (video.videoWidth && video.videoHeight) {
      resPill.textContent = `${video.videoWidth}×${video.videoHeight}`;
    } else {
      resPill.textContent = '온디바이스';
    }
  }

  async function attachStream(stream) {
    stopCamera();
    cameraFallback.classList.remove('show');
    activeStream = stream;
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.srcObject = stream;
    await video.play();
    state.cameraReady = true;
    updateResPill();
    try {
      const track = stream.getVideoTracks && stream.getVideoTracks()[0];
      if (track && track.getCapabilities && track.applyConstraints) {
        const caps = track.getCapabilities();
        if (caps.focusMode && caps.focusMode.includes('continuous')) {
          await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
        }
      }
    } catch (_) {}
    hintBanner.textContent = state.cvReady
      ? '문서를 비추면 자동으로 무음 촬영합니다'
      : '문서 인식 엔진을 불러오는 중...';
    startDetectionLoop();
  }

  async function startCamera() {
    cameraFallback.classList.remove('show');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      fallbackReason.textContent =
        'HTTPS 주소에서 Safari로 열어야 무음 카메라를 사용할 수 있습니다. 아래 [사진 불러오기]도 쓸 수 있습니다.';
      cameraFallback.classList.add('show');
      return;
    }
    const profiles = [
      { facingMode: { ideal: 'environment' }, width: { ideal: 4032 }, height: { ideal: 3024 } },
      { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } },
      { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1920 } },
      { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } },
      { facingMode: { ideal: 'environment' } },
    ];
    let lastErr = null;
    for (const videoConstraint of profiles) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: videoConstraint,
        });
        await attachStream(stream);
        return;
      } catch (err) {
        lastErr = err;
        if (err && (err.name === 'NotAllowedError' || err.name === 'NotFoundError')) break;
      }
    }
    const isStandalone = Boolean(window.navigator.standalone);
    const msg = lastErr ? lastErr.message : '알 수 없는 오류';
    fallbackReason.textContent = isStandalone
      ? `홈 화면 앱에서 카메라를 열지 못했습니다(${msg}). Safari 탭에서 열어 보거나 [카메라 다시 열기]를 눌러 주세요.`
      : `카메라 권한 오류(${msg}). Safari 카메라 권한을 허용하거나 [사진 불러오기]를 사용해 주세요.`;
    cameraFallback.classList.add('show');
  }

  video.addEventListener('loadedmetadata', updateResPill);
  video.addEventListener('resize', updateResPill);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopCamera();
    } else if (!editorModal.classList.contains('show')) {
      startCamera();
    }
  });

  function waitForOpenCV() {
    let hookInstalled = false;
    function markReady() {
      if (state.cvReady) return;
      state.cvReady = true;
      updateEngineStatus();
      if (state.cameraReady) {
        setHintState(
          'searching',
          state.autoCapture
            ? '문서를 비추면 잠금 후 자동으로 무음 촬영합니다'
            : '문서 네 모서리가 보이게 비춰 주세요'
        );
      }
    }

    const check = () => {
      if (state.cvReady) return;
      if (typeof cv !== 'undefined') {
        if (cv.Mat) {
          markReady();
          return;
        }
        if (!hookInstalled) {
          hookInstalled = true;
          const prev = cv.onRuntimeInitialized;
          cv.onRuntimeInitialized = () => {
            if (typeof prev === 'function') prev();
            markReady();
          };
        }
      }
      setTimeout(check, 150);
    };
    check();
  }

  // ===== UI 이벤트 (모든 버튼 즉시 피드백) =====
  const MODE_LABELS = { original: '원본', document: '문서', color: '컬러', bw: '흑백' };

  document.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filterMode = btn.dataset.filter;
      document.querySelectorAll('[data-filter]').forEach((b) =>
        b.classList.toggle('active', b === btn)
      );
      showToast(`${MODE_LABELS[state.filterMode] || state.filterMode} 모드`);
    });
  });

  document.querySelectorAll('[data-editor-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.editFilterMode = btn.dataset.editorFilter;
      syncEditorFilterButtons();
      showToast(`${MODE_LABELS[state.editFilterMode] || state.editFilterMode} 적용 예정`);
    });
  });

  document.querySelectorAll('[data-format]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.exportFormat = btn.dataset.format;
      document.querySelectorAll('[data-format]').forEach((b) =>
        b.classList.toggle('active', b === btn)
      );
      ocrBtn.disabled = state.exportFormat !== 'pdf';
      if (state.exportFormat !== 'pdf' && state.ocrEnabled) {
        state.ocrEnabled = false;
        ocrBtn.classList.remove('active');
        ocrBtn.textContent = 'OCR OFF';
      }
      showToast(state.exportFormat === 'pdf' ? 'PDF 형식으로 저장' : 'JPG 이미지로 저장');
    });
  });

  continuousBtn.addEventListener('click', () => {
    state.continuous = !state.continuous;
    continuousBtn.classList.toggle('active', state.continuous);
    continuousBtn.textContent = state.continuous ? '연속 ON' : '확인 후 추가';
    showToast(state.continuous ? '연속 촬영 켜짐' : '촬영마다 영역 확인');
  });

  autoBtn.addEventListener('click', () => {
    state.autoCapture = !state.autoCapture;
    autoBtn.classList.toggle('active', state.autoCapture);
    autoBtn.textContent = state.autoCapture ? '자동 ON' : '자동 OFF';
    resetTrackers();
    state.targetCorners = null;
    state.displayCorners = null;
    state.isLocked = false;
    state.trackerState = 'searching';
    resetPageWaitState(false);
    setHintState(
      'searching',
      state.autoCapture ? '문서를 찾는 중 · 네 모서리가 보이게 비춰 주세요' : '문서를 비춘 뒤 버튼을 눌러 무음 촬영하세요'
    );
    updateEngineStatus();
    showToast(state.autoCapture ? '자동 촬영 켜짐' : '수동 버튼 촬영');
  });

  if (hqBtn) {
    hqBtn.addEventListener('click', () => {
      state.highQuality = !state.highQuality;
      hqBtn.classList.toggle('active', state.highQuality);
      hqBtn.textContent = state.highQuality ? '고화질' : '표준';
      showToast(state.highQuality ? '고화질 (최대 3600px · JPEG 94%)' : '표준 (용량 절약)');
    });
  }

  ocrBtn.addEventListener('click', () => {
    if (state.exportFormat !== 'pdf') return;
    state.ocrEnabled = !state.ocrEnabled;
    ocrBtn.classList.toggle('active', state.ocrEnabled);
    ocrBtn.textContent = state.ocrEnabled ? 'OCR ON' : 'OCR OFF';
    showToast(state.ocrEnabled ? '저장 시 한국어·영어 OCR 포함' : 'OCR 꺼짐');
  });

  splitBookBtn.addEventListener('click', () => {
    state.splitBook = !state.splitBook;
    splitBookBtn.classList.toggle('active', state.splitBook);
    splitBookBtn.textContent = state.splitBook ? '양면 ON' : '양면 OFF';
    showToast(state.splitBook ? '책 양면 2쪽 자동 분할 켜짐' : '단면 촬영');
  });

  clearBtn.addEventListener('click', async () => {
    await window.DocScanStore.clearPages();
    for (const p of state.pages) URL.revokeObjectURL(p.thumbUrl);
    state.pages = [];
    state.pendingShareFiles = null;
    readyShareBar.style.display = 'none';
    resetPageWaitState(true);
    updateSaveUi(false);
    showToast('모두 비움');
  });

  shutterBtn.addEventListener('click', () => captureFromVideo());
  saveBtn.addEventListener('click', handleSaveClick);
  retryCameraBtn.addEventListener('click', startCamera);
  readyShareBtn.addEventListener('click', async () => {
    if (!state.pendingShareFiles) return;
    await shareFilesToIcloud(state.pendingShareFiles);
  });
  readyShareCloseBtn.addEventListener('click', () => {
    readyShareBar.style.display = 'none';
  });

  importBtn.addEventListener('click', () => fileInput.click());
  fallbackFileBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const files = Array.from(fileInput.files || []);
    fileInput.value = '';
    for (const file of files) {
      await new Promise((resolve) => {
        const img = new Image();
        img.onload = async () => {
          const c = document.createElement('canvas');
          c.width = img.naturalWidth;
          c.height = img.naturalHeight;
          c.getContext('2d').drawImage(img, 0, 0);
          URL.revokeObjectURL(img.src);

          let corners = null;
          if (state.cvReady) {
            const m = cv.imread(c);
            try {
              corners = window.DocScanEngine.detectCornersFromMat(cv, m, {
                detectMaxDim: 640,
                jscanifyClass: window.jscanify,
              }).corners;
            } finally {
              m.delete();
            }
          }
          if (state.continuous || files.length > 1) {
            await addScannedCanvas(c, corners, state.filterMode, true);
          } else {
            openNewCaptureEditor(c, corners);
          }
          resolve();
        };
        img.onerror = () => resolve();
        img.src = URL.createObjectURL(file);
      });
    }
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  window.__docscanTest = {
    refineState: () => ({ off: refiner.off, pending: refiner.pending(), pages: state.pages.map((p) => ({ refine: p.refine || null, userEdited: Boolean(p.userEdited), corners: p.corners, prevCorners: p.prevCorners || null })) }),
    attachStream,
    captureFromVideo,
    captureSharpestFrame,
    openPageEditor,
    applyEditor,
    toggleDiagOverlay,
    setEditorCorners: (corners) => {
      state.editCorners = corners.map((p) => ({ x: p.x, y: p.y }));
      state.editDragIndex = 0;
      state.editDragPointer = { px: 90, py: 180 };
      renderEditor();
    },
    getState: () => ({
      cvReady: state.cvReady,
      cameraReady: state.cameraReady,
      pagesCount: state.pages.length,
      pages: state.pages.map((p) => ({
        id: p.id,
        width: p.width,
        height: p.height,
        size: p.blob ? p.blob.size : 0,
        rawSize: p.rawBlob ? p.rawBlob.size : 0,
        hasRaw: Boolean(p.rawBlob),
        rotation: p.rotation || 0,
        mode: p.mode,
      })),
      exportFormat: state.exportFormat,
      filterMode: state.filterMode,
      highQuality: state.highQuality,
      videoWidth: video.videoWidth,
      videoHeight: video.videoHeight,
      trackerState: state.trackerState,
      isLocked: state.isLocked,
      stableCount: activeTracker().stableCount,
      mlReady: ml.ready,
      mlRefinerReady: ml.refinerReady,
      mlFailed: ml.failed,
      mlLoadMs: ml.loadMs,
      mlLastMs: ml.lastMs,
      mlPostMs: lastPostMs,
      usesVideoFrame: ml.canTransferVideoFrame,
      mlLastProb: state.lastMlProb,
      lastClipped: state.lastClipped,
      lastPaperScore: state.lastPaperScore,
      lastLowContrast: Boolean(state.lastLowContrast),
      lastGateReason: state.lastGateReason,
      diagEnabled,
      diagText: diagOverlay ? diagOverlay.textContent : '',
      detectFps: Number(getDetectFps().toFixed(2)),
      targetCorners: state.targetCorners,
      visibleRegion: getVisibleVideoRegion(),
      editorOpen: editorModal.classList.contains('show'),
      editPageId: state.editPageId,
      editHasRaw: state.editHasRaw,
      editRotation: state.editRotation,
    }),
  };

  restoreStoredPages().then(() => {
    // 지난번에 끝내지 못한 장을 이어서 분석한다.
    for (const p of state.pages) if (p.refine === 'pending') refiner.add(p.id);
    updateSaveUi(false);
  });
  trialBadge.addEventListener('click', () => {
    if (!refiner.off) {
      showToast('시험판: 촬영 뒤 모서리를 한 번 더 보정합니다. 원래 앱과 보관함이 다릅니다');
      return;
    }
    refiner.retry();
    updateSaveUi(false);
    showToast('보정을 다시 켰습니다. 다음 촬영부터 적용합니다');
  });
  // 저장 공간이 부족할 때 브라우저가 스캔한 장을 먼저 지우지 않게 요청한다.
  navigator.storage?.persist?.().catch(() => {});
  waitForOpenCV();
  initMlDetector();
  if (!ml.failed) {
    let cachedBefore = false;
    try { cachedBefore = localStorage.getItem('docscan-trial-ml-ready') === '1'; } catch (_) {}
    if (!cachedBefore) showToast('첫 실행은 인식 모델(약 3MB)을 내려받느라 몇 초 걸려요');
  }
  startCamera();
})();
