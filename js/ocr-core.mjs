/*!
 * 온디바이스 한국어·영어 OCR (PP-OCRv5 mobile, Apache-2.0, PaddlePaddle)
 * 글줄 검출(DB) → 글줄 펴기 → 글자 인식(CTC) → 띄어쓰기 복원 → 읽기 순서.
 * OpenCV 없이 순수 JS로 계산한다. 브라우저 워커와 Node 시험이 같은 코드를 쓴다.
 */
const DET_LONG_SIDE = 1280;
const DET_THRESH = 0.3;
const DET_BOX_THRESH = 0.6;
const DET_UNCLIP = 1.5;
const REC_HEIGHT = 48;
const REC_MAX_WIDTH = 2400;
const REC_MIN_SCORE = 0.5;

/** 축소는 면적 평균, 확대는 이중선형으로 BGR 실수 텐서를 만든다. */
function detInput(img) {
  const { data, width: w, height: h } = img;
  const scale = Math.min(1, DET_LONG_SIDE / Math.max(w, h));
  const dw = Math.max(32, Math.round((w * scale) / 32) * 32);
  const dh = Math.max(32, Math.round((h * scale) / 32) * 32);
  const n = dw * dh;
  const out = new Float32Array(n * 3);
  const mean = [0.485, 0.456, 0.406];
  const std = [0.229, 0.224, 0.225];
  for (let y = 0; y < dh; y += 1) {
    const y0 = Math.min(h - 1, Math.floor((y * h) / dh));
    const y1 = Math.max(y0 + 1, Math.min(h, Math.floor(((y + 1) * h) / dh)));
    for (let x = 0; x < dw; x += 1) {
      const x0 = Math.min(w - 1, Math.floor((x * w) / dw));
      const x1 = Math.max(x0 + 1, Math.min(w, Math.floor(((x + 1) * w) / dw)));
      let r = 0; let g = 0; let b = 0;
      for (let yy = y0; yy < y1; yy += 1) {
        for (let xx = x0, p = (yy * w + x0) * 4; xx < x1; xx += 1, p += 4) {
          r += data[p]; g += data[p + 1]; b += data[p + 2];
        }
      }
      const k = 255 * (y1 - y0) * (x1 - x0);
      const i = y * dw + x;
      out[i] = (b / k - mean[0]) / std[0];
      out[n + i] = (g / k - mean[1]) / std[1];
      out[2 * n + i] = (r / k - mean[2]) / std[2];
    }
  }
  return { tensor: out, dw, dh };
}

function convexHull(pts) {
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list) => {
    const s = [];
    for (const p of list) {
      while (s.length >= 2 && cross(s[s.length - 2], s[s.length - 1], p) <= 0) s.pop();
      s.push(p);
    }
    s.pop();
    return s;
  };
  return half(pts).concat(half(pts.slice().reverse()));
}

/** 가장 작은 회전 사각형: 중심, 가로 방향 단위벡터, 너비, 높이 */
function minAreaRect(hull) {
  let best = null;
  for (let i = 0; i < hull.length; i += 1) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-6) continue;
    const ux = (b[0] - a[0]) / len;
    const uy = (b[1] - a[1]) / len;
    let u0 = Infinity; let u1 = -Infinity; let v0 = Infinity; let v1 = -Infinity;
    for (const [x, y] of hull) {
      const u = x * ux + y * uy;
      const v = -x * uy + y * ux;
      if (u < u0) u0 = u;
      if (u > u1) u1 = u;
      if (v < v0) v0 = v;
      if (v > v1) v1 = v;
    }
    const area = (u1 - u0) * (v1 - v0);
    if (!best || area < best.area) best = { area, ux, uy, u0, u1, v0, v1 };
  }
  if (!best) return null;
  let { ux, uy, u0, u1, v0, v1 } = best;
  // 가로축을 화면 오른쪽(±45°)으로 맞춘다.
  for (let i = 0; i < 4 && !(ux > 0 && Math.abs(ux) >= Math.abs(uy) - 1e-9); i += 1) {
    [ux, uy] = [-uy, ux];
    [u0, u1, v0, v1] = [v0, v1, -u1, -u0];
  }
  const cu = (u0 + u1) / 2;
  const cv = (v0 + v1) / 2;
  return { cx: cu * ux - cv * uy, cy: cu * uy + cv * ux, ux, uy, w: u1 - u0, h: v1 - v0 };
}

/** 확률 지도 → 글줄 상자(원본 좌표) */
export function decodeBoxes(prob, dw, dh, srcW, srcH) {
  const n = dw * dh;
  const seen = new Uint8Array(n);
  const stack = new Int32Array(n);
  const sx = srcW / dw;
  const sy = srcH / dh;
  const boxes = [];
  for (let s = 0; s < n; s += 1) {
    if (seen[s] || prob[s] <= DET_THRESH) continue;
    let top = 0;
    let sum = 0;
    let count = 0;
    const edge = [];
    stack[top++] = s;
    seen[s] = 1;
    while (top) {
      const i = stack[--top];
      const x = i % dw;
      const y = (i - x) / dw;
      sum += prob[i];
      count += 1;
      let border = x === 0 || y === 0 || x === dw - 1 || y === dh - 1;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= dw || yy >= dh) continue;
          const j = yy * dw + xx;
          if (prob[j] <= DET_THRESH) { border = true; continue; }
          if (!seen[j]) { seen[j] = 1; stack[top++] = j; }
        }
      }
      if (border) edge.push([x + 0.5, y + 0.5]);
    }
    if (count < 12 || sum / count < DET_BOX_THRESH) continue;
    const rect = minAreaRect(convexHull(edge));
    if (!rect) continue;
    const w = rect.w + 1;
    const h = rect.h + 1;
    if (Math.min(w, h) < 3) continue;
    const grow = (w * h * DET_UNCLIP) / (2 * (w + h));
    boxes.push({
      cx: rect.cx * sx, cy: rect.cy * sy, ux: rect.ux, uy: rect.uy,
      w: (w + 2 * grow) * sx, h: (h + 2 * grow) * sy,
    });
  }
  return boxes;
}

/** 기울어진 글줄을 높이 48px 가로 글줄로 편다. 크게 줄일 때는 여러 점을 평균해 획이 끊기지 않게 한다. */
function cropLine(img, box) {
  const { data, width: W, height: H } = img;
  const cw = Math.max(16, Math.min(REC_MAX_WIDTH, Math.round((box.w / box.h) * REC_HEIGHT)));
  const stepX = box.w / cw;
  const stepY = box.h / REC_HEIGHT;
  const sub = Math.max(1, Math.min(4, Math.round(Math.max(stepX, stepY))));
  const n = cw * REC_HEIGHT;
  const tensor = new Float32Array(n * 3);
  const lum = new Float32Array(n);
  const norm = 1 / (sub * sub * 127.5);
  for (let y = 0; y < REC_HEIGHT; y += 1) {
    for (let x = 0; x < cw; x += 1) {
      let r = 0; let g = 0; let b = 0;
      for (let k = 0; k < sub * sub; k += 1) {
        const u = (x + ((k % sub) + 0.5) / sub) * stepX - box.w / 2;
        const v = (y + (Math.floor(k / sub) + 0.5) / sub) * stepY - box.h / 2;
        const px = Math.max(0, Math.min(W - 1.001, box.cx + u * box.ux - v * box.uy - 0.5));
        const py = Math.max(0, Math.min(H - 1.001, box.cy + u * box.uy + v * box.ux - 0.5));
        const x0 = px | 0;
        const y0 = py | 0;
        const fx = px - x0;
        const fy = py - y0;
        const p = (y0 * W + x0) * 4;
        const q = p + W * 4;
        const a = (1 - fx) * (1 - fy);
        const c = fx * (1 - fy);
        const d = (1 - fx) * fy;
        const e = fx * fy;
        r += data[p] * a + data[p + 4] * c + data[q] * d + data[q + 4] * e;
        g += data[p + 1] * a + data[p + 5] * c + data[q + 1] * d + data[q + 5] * e;
        b += data[p + 2] * a + data[p + 6] * c + data[q + 2] * d + data[q + 6] * e;
      }
      const i = y * cw + x;
      tensor[i] = b * norm - 1;
      tensor[n + i] = g * norm - 1;
      tensor[2 * n + i] = r * norm - 1;
      lum[i] = (r * 0.3 + g * 0.59 + b * 0.11) * norm * 127.5;
    }
  }
  return { tensor, lum, cw };
}

/** 글자 사이 빈 칸 너비를 재기 위해 열마다 잉크가 있는지 표시한다. */
function inkColumns(lum, cw) {
  const sorted = Float32Array.from(lum).sort();
  const dark = sorted[Math.floor(sorted.length * 0.02)];
  const paper = sorted[Math.floor(sorted.length * 0.7)];
  const limit = paper - (paper - dark) * 0.35;
  const ink = new Uint8Array(cw);
  for (let x = 0; x < cw; x += 1) {
    let c = 0;
    for (let y = 5; y < REC_HEIGHT - 5; y += 1) if (lum[y * cw + x] < limit) c += 1;
    ink[x] = c >= 1 ? 1 : 0;
  }
  return ink;
}

const isHangul = (c) => c >= '가' && c <= '힣';
const isWordChar = (c) => /[0-9A-Za-z가-힣]/.test(c);

/** CTC 결과를 글자와 가로 위치로 풀고, 모델이 빠뜨린 띄어쓰기를 되살린다. */
export function decodeLine(logits, steps, classes, chars, lum, cw) {
  const found = [];
  const spaceIdx = classes - 1;
  let last = 0;
  let spaceP = 0;
  let sum = 0;
  for (let t = 0; t < steps; t += 1) {
    const off = t * classes;
    let best = 0;
    let bp = logits[off];
    for (let c = 1; c < classes; c += 1) if (logits[off + c] > bp) { bp = logits[off + c]; best = c; }
    spaceP = Math.max(spaceP, logits[off + spaceIdx]);
    if (best === 0) { last = 0; continue; }
    if (best === last) { const f = found[found.length - 1]; if (f && best !== spaceIdx) f.t1 = t; continue; }
    last = best;
    if (best === spaceIdx) continue;
    found.push({ c: chars[best], p: bp, t0: t, t1: t, spaceP });
    sum += bp;
    spaceP = 0;
  }
  if (!found.length) return null;
  const step = cw / steps;
  const ink = inkColumns(lum, cw);
  // 앞 글자 중심과 다음 글자 중심 사이에서 가장 긴 빈 칸
  for (let i = 1; i < found.length; i += 1) {
    const a = Math.round(((found[i - 1].t0 + found[i - 1].t1 + 1) / 2) * step);
    const b = Math.min(cw, Math.round(((found[i].t0 + found[i].t1 + 1) / 2) * step));
    let run = 0;
    let max = 0;
    let end = b;
    for (let x = a; x < b; x += 1) {
      run = ink[x] ? 0 : run + 1;
      if (run > max) { max = run; end = x + 1; }
    }
    found[i].gap = max;
    found[i].cut = max ? end - max / 2 : (a + b) / 2;
  }
  const gaps = found.slice(1).filter((f) => f.spaceP < 0.3).map((f) => f.gap).sort((a, b) => a - b);
  const typical = gaps.length ? gaps[Math.floor(gaps.length * 0.4)] : 0;
  const words = [];
  let cur = null;
  found.forEach((f, i) => {
    let space = i === 0;
    if (i > 0) {
      const prev = found[i - 1].c;
      const wide = f.gap >= Math.max(typical + 5, typical * 1.9, 8);
      const veryWide = f.gap >= Math.max(typical + 14, 20);
      const hangulPair = isHangul(prev) || isHangul(f.c);
      const numeric = /[0-9]/.test(prev) && /[.,:%]/.test(f.c) || /[.,:]/.test(prev) && /[0-9]/.test(f.c);
      space = f.spaceP >= 0.3 || veryWide ||
        (wide && !numeric && (hangulPair || isWordChar(prev) || isWordChar(f.c)) && (f.spaceP >= 0.02 || f.gap >= typical + 8));
    }
    if (space) {
      if (cur) cur.x1 = i ? f.cut : cur.x1;
      cur = { text: '', x0: i ? f.cut : 0, x1: cw };
      words.push(cur);
    }
    cur.text += f.c;
  });
  return { text: words.map((w) => w.text).join(' '), score: sum / found.length, words: words.map((w) => ({ text: w.text, x0: w.x0 / cw, x1: w.x1 / cw })) };
}

/** 같은 높이의 상자를 한 줄로 묶고 위→아래, 왼쪽→오른쪽으로 정렬한다. */
function rowsOf(items) {
  const rows = [];
  for (const it of items.slice().sort((a, b) => a.cy - b.cy)) {
    const row = rows.find((r) => Math.abs(r.cy - it.cy) < Math.min(r.h, it.h) * 0.45);
    if (row) {
      row.items.push(it);
      row.cy += (it.cy - row.cy) / row.items.length;
    } else rows.push({ cy: it.cy, h: it.h, items: [it] });
  }
  rows.sort((a, b) => a.cy - b.cy);
  for (const r of rows) r.items.sort((a, b) => a.cx - b.cx);
  return rows;
}

/**
 * 2단 편집이면 단을 나눠 읽는다. 표를 단으로 착각하지 않도록,
 * 가운데 세로 여백이 있고 양쪽 글줄이 모두 길고 많을 때만 나눈다.
 */
export function orderLines(items, pageW) {
  const halfOf = (it) => (it.cx < pageW / 2 ? 0 : 1);
  const crossing = items.filter((it) => it.cx - it.w / 2 < pageW * 0.48 && it.cx + it.w / 2 > pageW * 0.52);
  const sides = [[], []];
  for (const it of items) if (!crossing.includes(it)) sides[halfOf(it)].push(it);
  const long = (s) => s.filter((it) => it.w > pageW * 0.3).length;
  const twoCol = sides.every((s) => s.length >= 6 && long(s) >= s.length * 0.6) && crossing.length <= items.length * 0.2;
  if (!twoCol) return rowsOf(items);
  const breaks = crossing.slice().sort((a, b) => a.cy - b.cy);
  const out = [];
  let from = -Infinity;
  for (const stop of [...breaks, null]) {
    const to = stop ? stop.cy : Infinity;
    for (const s of sides) out.push(...rowsOf(s.filter((it) => it.cy > from && it.cy <= to)));
    if (stop) out.push(...rowsOf([stop]));
    from = to;
  }
  return out;
}

/**
 * @param ort onnxruntime-web 모듈
 * @returns recognize(img, onProgress) → { text, lines: [{ text, score, box, words }] }
 */
export async function createOcr(ort, { det, rec, dict }, sessionOptions) {
  const options = { executionProviders: ['wasm'], graphOptimizationLevel: 'all', ...sessionOptions };
  const detSession = await ort.InferenceSession.create(det, options);
  const recSession = await ort.InferenceSession.create(rec, options);
  // CTC 0번은 빈칸(blank), 마지막은 띄어쓰기
  const chars = ['', ...dict, ' '];
  return {
    async recognize(img, onProgress) {
      const { tensor, dw, dh } = detInput(img);
      const detOut = await detSession.run({ [detSession.inputNames[0]]: new ort.Tensor('float32', tensor, [1, 3, dh, dw]) });
      const boxes = decodeBoxes(detOut[detSession.outputNames[0]].data, dw, dh, img.width, img.height);
      const items = [];
      for (let i = 0; i < boxes.length; i += 1) {
        const box = boxes[i];
        const line = cropLine(img, box);
        const recOut = await recSession.run({ [recSession.inputNames[0]]: new ort.Tensor('float32', line.tensor, [1, 3, REC_HEIGHT, line.cw]) });
        const out = recOut[recSession.outputNames[0]];
        const [, steps, classes] = out.dims;
        if (classes !== chars.length) throw new Error(`OCR 글자표가 모델과 다릅니다 (${chars.length}/${classes})`);
        const decoded = decodeLine(out.data, steps, classes, chars, line.lum, line.cw);
        if (decoded && decoded.score >= REC_MIN_SCORE) items.push({ ...box, ...decoded });
        if (onProgress) onProgress((i + 1) / boxes.length);
      }
      const rows = orderLines(items, img.width);
      return {
        text: rows.map((r) => r.items.map((it) => it.text).join(' ')).join('\n'),
        lines: rows.flatMap((r) => r.items),
      };
    },
  };
}
