/**
 * 폰 내부 IndexedDB 스캔 보관함 (보정본 + 재편집용 원본 프레임 JPEG 0.92 보관)
 * - WebKit/iOS Safari에서 IndexedDB에 Blob을 직접 넣을 때 발생할 수 있는
 *   "Error preparing Blob/File data to be stored in object store" 오류를 막기 위해
 *   ArrayBuffer로 변환해 저장하고 읽을 때 Blob으로 복원한다(기존 Blob 레코드도 호환).
 * - 사생활 보호 모드 등 IndexedDB 자체가 제한된 환경에서는 메모리 보관함으로 자동 폴백한다.
 */
(function (global) {
  'use strict';

  const DB_NAME = 'docscan-trial-scans'; // 원래 앱과 다른 보관함
  const STORE_NAME = 'pages';
  const DB_VERSION = 1;
  let memNextId = 1;
  const memStore = new Map();

  function openDb() {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB 미지원'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id', autoIncrement: true });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function toBytesPayload(blob) {
    if (!blob) return null;
    const bytes = await blob.arrayBuffer();
    return { bytes, type: blob.type || 'image/jpeg' };
  }

  function hydrateRecord(raw) {
    if (!raw) return raw;
    const blob =
      raw.blob instanceof Blob
        ? raw.blob
        : raw.blobData && raw.blobData.bytes
          ? new Blob([raw.blobData.bytes], { type: raw.blobData.type || 'image/jpeg' })
          : null;
    const rawBlob =
      raw.rawBlob instanceof Blob
        ? raw.rawBlob
        : raw.rawBlobData && raw.rawBlobData.bytes
          ? new Blob([raw.rawBlobData.bytes], { type: raw.rawBlobData.type || 'image/jpeg' })
          : null;
    return {
      id: raw.id,
      blob,
      rawBlob,
      corners: raw.corners || null,
      rotation: raw.rotation || 0,
      width: raw.width || 0,
      height: raw.height || 0,
      mode: raw.mode || 'document',
      order: raw.order,
      createdAt: raw.createdAt,
      userEdited: Boolean(raw.userEdited),
      prevCorners: raw.prevCorners || null,
      refine: raw.refine || null,
    };
  }

  async function addPage(blob, meta) {
    const now = Date.now();
    const rawInput = (meta && meta.rawBlob) || null;
    try {
      const [blobData, rawBlobData, db] = await Promise.all([
        toBytesPayload(blob),
        toBytesPayload(rawInput),
        openDb(),
      ]);
      const stored = await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const dbItem = {
          blobData,
          rawBlobData,
          corners: (meta && meta.corners) || null,
          rotation: (meta && meta.rotation) || 0,
          width: (meta && meta.width) || 0,
          height: (meta && meta.height) || 0,
          mode: (meta && meta.mode) || 'document',
          order: meta && typeof meta.order === 'number' ? meta.order : now,
          createdAt: now,
          refine: (meta && meta.refine) || null,
        };
        const req = tx.objectStore(STORE_NAME).add(dbItem);
        req.onsuccess = () => resolve({ ...dbItem, id: req.result });
        req.onerror = () => reject(req.error);
      });
      return {
        id: stored.id,
        blob,
        rawBlob: rawInput,
        corners: stored.corners,
        rotation: stored.rotation,
        width: stored.width,
        height: stored.height,
        mode: stored.mode,
        order: stored.order,
        createdAt: stored.createdAt,
        refine: stored.refine,
      };
    } catch (_) {
      const id = memNextId++;
      const fallback = {
        id,
        blob,
        rawBlob: rawInput,
        corners: (meta && meta.corners) || null,
        rotation: (meta && meta.rotation) || 0,
        width: (meta && meta.width) || 0,
        height: (meta && meta.height) || 0,
        mode: (meta && meta.mode) || 'document',
        order: meta && typeof meta.order === 'number' ? meta.order : now,
        createdAt: now,
        refine: (meta && meta.refine) || null,
      };
      memStore.set(id, fallback);
      return fallback;
    }
  }

  async function updatePage(record) {
    const cleanOut = {
      id: record.id,
      blob: record.blob,
      rawBlob: record.rawBlob || null,
      corners: record.corners || null,
      rotation: record.rotation || 0,
      width: record.width || 0,
      height: record.height || 0,
      mode: record.mode || 'document',
      order: typeof record.order === 'number' ? record.order : record.id,
      createdAt: record.createdAt || Date.now(),
      userEdited: Boolean(record.userEdited),
      prevCorners: record.prevCorners || null,
      refine: record.refine || null,
    };
    if (memStore.has(record.id)) {
      memStore.set(record.id, cleanOut);
      return cleanOut;
    }
    try {
      const [blobData, rawBlobData, db] = await Promise.all([
        toBytesPayload(cleanOut.blob),
        toBytesPayload(cleanOut.rawBlob),
        openDb(),
      ]);
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const req = tx.objectStore(STORE_NAME).put({
          id: cleanOut.id,
          blobData,
          rawBlobData,
          corners: cleanOut.corners,
          rotation: cleanOut.rotation,
          width: cleanOut.width,
          height: cleanOut.height,
          mode: cleanOut.mode,
          order: cleanOut.order,
          createdAt: cleanOut.createdAt,
          userEdited: cleanOut.userEdited,
          prevCorners: cleanOut.prevCorners,
          refine: cleanOut.refine,
        });
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    } catch (_) {
      memStore.set(record.id, cleanOut);
    }
    return cleanOut;
  }

  async function listPages() {
    try {
      const db = await openDb();
      const rows = await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
      const arr = rows.map(hydrateRecord).filter((it) => it && it.blob);
      for (const m of memStore.values()) arr.push(m);
      arr.sort((a, b) => {
        const oa = typeof a.order === 'number' ? a.order : a.id;
        const ob = typeof b.order === 'number' ? b.order : b.id;
        return oa - ob || a.id - b.id;
      });
      return arr;
    } catch (_) {
      return [...memStore.values()].sort((a, b) => (a.order || a.id) - (b.order || b.id));
    }
  }

  async function deletePage(id) {
    memStore.delete(id);
    try {
      const db = await openDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const req = tx.objectStore(STORE_NAME).delete(id);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    } catch (_) {}
  }

  async function clearPages() {
    memStore.clear();
    try {
      const db = await openDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const req = tx.objectStore(STORE_NAME).clear();
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    } catch (_) {}
  }

  global.DocScanStore = {
    addPage,
    updatePage,
    listPages,
    deletePage,
    clearPages,
  };
})(window);
