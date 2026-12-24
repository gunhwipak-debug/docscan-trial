/*!
 * DocScanEngine - OpenCV.js + jscanify 기반 문서 테두리 탐지·원근 보정·화질 보정 엔진
 * 브라우저(window.DocScanEngine)와 Node.js(module.exports) 공용
 */
(function (global, factory) {
  if (typeof exports === 'object' && typeof module !== 'undefined') {
    module.exports = factory();
  } else {
    global.DocScanEngine = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function dist(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  /**
   * 4개 꼭짓점을 [topLeft, topRight, bottomRight, bottomLeft] 순서로 정렬한다.
   */
  function orderCorners(pts) {
    if (!pts || pts.length !== 4) return null;
    const sortedBySum = [...pts].sort((a, b) => (a.x + a.y) - (b.x + b.y));
    const topLeft = sortedBySum[0];
    const bottomRight = sortedBySum[3];
    const rest = [sortedBySum[1], sortedBySum[2]].sort((a, b) => (a.y - a.x) - (b.y - b.x));
    const topRight = rest[0];
    const bottomLeft = rest[1];
    return [topLeft, topRight, bottomRight, bottomLeft];
  }

  /**
   * 사각형 넓이 (신발끈 공식)
   */
  function quadArea(q) {
    let sum = 0;
    for (let i = 0; i < 4; i += 1) {
      const a = q[i];
      const b = q[(i + 1) % 4];
      sum += a.x * b.y - b.x * a.y;
    }
    return Math.abs(sum) / 2;
  }

  function polyArea(pts) {
    if (!pts || pts.length < 3) return 0;
    let sum = 0;
    for (let i = 0; i < pts.length; i += 1) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      sum += a.x * b.y - b.x * a.y;
    }
    return Math.abs(sum) / 2;
  }

  /**
   * 두 볼록 사각형([TL, TR, BR, BL], 화면 좌표계 시계방향)의 교집합/합집합 비율(IoU)을 계산한다.
   */
  function quadIoU(q1, q2) {
    if (!q1 || !q2 || q1.length !== 4 || q2.length !== 4) return 0;
    const a1 = quadArea(q1);
    const a2 = quadArea(q2);
    if (a1 <= 1 || a2 <= 1) return 0;

    let output = q1.map((p) => ({ x: p.x, y: p.y }));
    for (let e = 0; e < 4; e += 1) {
      const cp1 = q2[e];
      const cp2 = q2[(e + 1) % 4];
      const ex = cp2.x - cp1.x;
      const ey = cp2.y - cp1.y;
      const input = output;
      output = [];
      if (input.length === 0) break;

      const inside = (p) => ex * (p.y - cp1.y) - ey * (p.x - cp1.x) >= 0;
      const intersect = (s, end) => {
        const dx = end.x - s.x;
        const dy = end.y - s.y;
        const denom = ex * dy - ey * dx;
        if (Math.abs(denom) < 1e-9) return { x: s.x, y: s.y };
        const t = (ex * (cp1.y - s.y) - ey * (cp1.x - s.x)) / denom;
        return { x: s.x + t * dx, y: s.y + t * dy };
      };

      let s = input[input.length - 1];
      let sIn = inside(s);
      for (let i = 0; i < input.length; i += 1) {
        const end = input[i];
        const eIn = inside(end);
        if (eIn) {
          if (!sIn) output.push(intersect(s, end));
          output.push(end);
        } else if (sIn) {
          output.push(intersect(s, end));
        }
        s = end;
        sIn = eIn;
      }
    }

    const inter = polyArea(output);
    const union = a1 + a2 - inter;
    return union > 0 ? inter / union : 0;
  }

  /**
   * 4개 모서리 내각과 기본 기하 조건이 문서로 타당한지 검사한다.
   */
  function isValidQuad(q, imgW, imgH) {
    if (!q || q.length !== 4) return false;
    const area = quadArea(q);
    const frameArea = imgW * imgH;
    if (area < frameArea * 0.08 || area > frameArea * 0.96) return false;

    for (let i = 0; i < 4; i += 1) {
      const prev = q[(i + 3) % 4];
      const curr = q[i];
      const next = q[(i + 1) % 4];
      const v1x = prev.x - curr.x;
      const v1y = prev.y - curr.y;
      const v2x = next.x - curr.x;
      const v2y = next.y - curr.y;
      const len1 = Math.hypot(v1x, v1y);
      const len2 = Math.hypot(v2x, v2y);
      if (len1 < 20 || len2 < 20) return false;
      const cos = (v1x * v2x + v1y * v2y) / (len1 * len2);
      const angle = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
      if (angle < 40 || angle > 140) return false;
    }

    const wTop = dist(q[0], q[1]);
    const wBot = dist(q[3], q[2]);
    const hLeft = dist(q[0], q[3]);
    const hRight = dist(q[1], q[2]);
    const topBotRatio = Math.min(wTop, wBot) / Math.max(wTop, wBot);
    const leftRightRatio = Math.min(hLeft, hRight) / Math.max(hLeft, hRight);
    if (topBotRatio < 0.45 || leftRightRatio < 0.45) return false;

    const avgW = (wTop + wBot) * 0.5;
    const avgH = (hLeft + hRight) * 0.5;
    const aspect = Math.max(avgW, avgH) / Math.max(1, Math.min(avgW, avgH));
    if (aspect > 2.8) return false;

    return true;
  }

  /**
   * 2D 점 집합(가중치 포함)에 직교 최소제곱 직선(nx*x + ny*y + c = 0, |n|=1)을 적합한다.
   */
  function fitWeightedLine(weightedPts) {
    let wSum = 0;
    let mx = 0;
    let my = 0;
    for (const p of weightedPts) {
      wSum += p.w;
      mx += p.x * p.w;
      my += p.y * p.w;
    }
    if (wSum <= 0) return null;
    mx /= wSum;
    my /= wSum;

    let cxx = 0;
    let cyy = 0;
    let cxy = 0;
    for (const p of weightedPts) {
      const dx = p.x - mx;
      const dy = p.y - my;
      cxx += dx * dx * p.w;
      cyy += dy * dy * p.w;
      cxy += dx * dy * p.w;
    }
    // 주방향(직선 방향) 각도 theta -> 법선은 (-sin, cos)
    const theta = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
    const nx = -Math.sin(theta);
    const ny = Math.cos(theta);
    const c = -(nx * mx + ny * my);
    return { nx, ny, c };
  }

  function intersectLines(l1, l2) {
    const det = l1.nx * l2.ny - l1.ny * l2.nx;
    if (Math.abs(det) < 0.18) return null;
    const x = (l1.ny * l2.c - l2.ny * l1.c) / det;
    const y = (l2.nx * l1.c - l1.nx * l2.c) / det;
    return { x, y };
  }

  /**
   * 윤곽선에 빛 반사 꼬리나 겹친 용지 단차가 붙어 approxPolyDP가 깨질 때,
   * 실제 윤곽선 픽셀들을 4개 면으로 분류하고 2단계 이상치 제거 직선 적합(IRLS)으로
   * 원래 종이의 정확한 4변과 4꼭짓점을 복원한다.
   */
  function fitQuadFromContourLines(cv, contour, imgW, imgH) {
    const peri = cv.arcLength(contour, true);
    if (peri < 80) return null;

    // 1) CHAIN_APPROX_SIMPLE 윤곽선 세그먼트를 균일 간격(약 2px)으로 리샘플링
    //    (직선 변이 2점으로 압축되어 작은 돌출부/노치에 가중치가 밀리는 현상 방지)
    const rawCount = contour.rows;
    if (rawCount < 4) return null;
    const cPts = [];
    const stepPx = Math.max(2, peri / 360);
    for (let i = 0; i < rawCount; i += 1) {
      const x1 = contour.data32S[i * 2];
      const y1 = contour.data32S[i * 2 + 1];
      const ni = (i + 1) % rawCount;
      const x2 = contour.data32S[ni * 2];
      const y2 = contour.data32S[ni * 2 + 1];
      const segLen = Math.hypot(x2 - x1, y2 - y1);
      const steps = Math.max(1, Math.round(segLen / stepPx));
      for (let s = 0; s < steps; s += 1) {
        const t = s / steps;
        cPts.push({ x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t });
      }
    }
    if (cPts.length < 24) return null;

    let cx = 0;
    let cy = 0;
    for (const p of cPts) {
      cx += p.x;
      cy += p.y;
    }
    cx /= cPts.length;
    cy /= cPts.length;

    // 2) 주축(u, v) 계산
    let cxx = 0;
    let cyy = 0;
    let cxy = 0;
    for (const p of cPts) {
      const dx = p.x - cx;
      const dy = p.y - cy;
      cxx += dx * dx;
      cyy += dy * dy;
      cxy += dx * dy;
    }
    const theta = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
    const axisUx = Math.cos(theta);
    const axisUy = Math.sin(theta);
    const axisVx = -axisUy;
    const axisVy = axisUx;

    // 3) 각 윤곽선 점의 국소 접선 방향과 중심 대비 위치로 4개 면 버킷(+v, -v, +u, -u) 분류
    const buckets = [[], [], [], []];
    const n = cPts.length;
    const span = Math.max(2, Math.min(5, Math.floor(n / 40)));
    for (let i = 0; i < n; i += 1) {
      const prev = cPts[(i - span + n) % n];
      const next = cPts[(i + span) % n];
      const tx = next.x - prev.x;
      const ty = next.y - prev.y;
      const tLen = Math.hypot(tx, ty);
      if (tLen < 2) continue;
      const dux = tx / tLen;
      const duy = ty / tLen;
      const dotU = Math.abs(dux * axisUx + duy * axisUy);
      const dotV = Math.abs(dux * axisVx + duy * axisVy);
      const p = cPts[i];
      const relX = p.x - cx;
      const relY = p.y - cy;
      if (dotU >= 0.82 && dotU >= dotV) {
        const projV = relX * axisVx + relY * axisVy;
        buckets[projV >= 0 ? 0 : 1].push({ x: p.x, y: p.y, proj: projV });
      } else if (dotV >= 0.82) {
        const projU = relX * axisUx + relY * axisUy;
        buckets[projU >= 0 ? 2 : 3].push({ x: p.x, y: p.y, proj: projU });
      }
    }
    if (buckets.some((b) => b.length < 6)) return null;

    // 4) 각 버킷에서 중앙값(median) 투영 거리 근처의 인라이어만 골라 2단계 직선 적합 (빛반사 꼬리/노치 완전 제거)
    const lines = [];
    for (let bIdx = 0; bIdx < 4; bIdx += 1) {
      const bucket = buckets[bIdx];
      const projs = bucket.map((p) => p.proj).sort((a, b) => a - b);
      // 바깥쪽 돌출부(꼬리)를 피하기 위해 상위 55~75% 대신 중앙값(50%) 사용
      const medProj = projs[Math.floor(projs.length * 0.5)];
      const band1 = bucket
        .filter((p) => Math.abs(p.proj - medProj) <= 10)
        .map((p) => ({ x: p.x, y: p.y, w: 1 }));
      if (band1.length < 5) return null;

      let line = fitWeightedLine(band1);
      if (!line) return null;

      // 2차 정밀 적합: 직선으로부터 2.5px 이내 픽셀만 유지
      const band2 = bucket
        .filter((p) => Math.abs(line.nx * p.x + line.ny * p.y + line.c) <= 2.5)
        .map((p) => ({ x: p.x, y: p.y, w: 1 }));
      if (band2.length >= 5) {
        line = fitWeightedLine(band2) || line;
      }
      lines.push(line);
    }

    // 4개 교점: (+v ∩ -u), (+v ∩ +u), (-v ∩ +u), (-v ∩ -u)
    const rawPts = [
      intersectLines(lines[0], lines[3]),
      intersectLines(lines[0], lines[2]),
      intersectLines(lines[1], lines[2]),
      intersectLines(lines[1], lines[3]),
    ];
    if (rawPts.some((p) => !p)) return null;

    const marginX = imgW * 0.04;
    const marginY = imgH * 0.04;
    for (const p of rawPts) {
      if (p.x < -marginX || p.x > imgW - 1 + marginX || p.y < -marginY || p.y > imgH - 1 + marginY) {
        return null;
      }
    }
    const clamped = rawPts.map((p) => ({
      x: Math.max(0, Math.min(imgW - 1, p.x)),
      y: Math.max(0, Math.min(imgH - 1, p.y)),
    }));
    const ordered = orderCorners(clamped);
    if (!isValidQuad(ordered, imgW, imgH)) return null;
    return ordered;
  }

  /**
   * 이진 마스크에서 유효한 문서 사각형 후보 목록을 추출한다 (approxPolyDP + 4직선 교점 복원).
   */
  function extractQuadCandidatesFromBinary(cv, binaryMat, imgW, imgH, methodTag, outList) {
    const contours = new cv.MatVector();
    const hierarchy = new cv.Mat();
    const frameArea = imgW * imgH;

    try {
      // v5: RETR_LIST로 바깥 윤곽선 안쪽 경계(겹친 용지 위 맨 위 문서, 인접 종이와 닿은 문서)도 후보로 만든다.
      cv.findContours(binaryMat, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
      const items = [];
      for (let i = 0; i < contours.size(); i += 1) {
        const c = contours.get(i);
        const area = cv.contourArea(c);
        c.delete();
        if (area >= frameArea * 0.08 && area <= frameArea * 0.96) {
          items.push({ idx: i, area });
        }
      }
      items.sort((a, b) => b.area - a.area);

      const maxCheck = Math.min(items.length, 8);
      for (let k = 0; k < maxCheck; k += 1) {
        const contour = contours.get(items[k].idx);
        const peri = cv.arcLength(contour, true);
        let foundApprox = false;

        try {
          for (const epsFactor of [0.02, 0.03, 0.04, 0.015]) {
            const approx = new cv.Mat();
            try {
              cv.approxPolyDP(contour, approx, epsFactor * peri, true);
              if (approx.rows === 4 && cv.isContourConvex(approx)) {
                const pts = [];
                for (let r = 0; r < 4; r += 1) {
                  pts.push({
                    x: approx.data32S[r * 2],
                    y: approx.data32S[r * 2 + 1],
                  });
                }
                const ordered = orderCorners(pts);
                if (isValidQuad(ordered, imgW, imgH)) {
                  outList.push({ corners: ordered, method: methodTag });
                  foundApprox = true;
                  break;
                }
              }
            } finally {
              approx.delete();
            }
          }

          // 빛 반사 꼬리·겹친 용지 단차에 강한 4직선 교점 후보도 함께 생성
          const lineQuad = fitQuadFromContourLines(cv, contour, imgW, imgH);
          if (lineQuad) {
            outList.push({ corners: lineQuad, method: foundApprox ? `${methodTag}-line` : `${methodTag}-fit` });
          }
        } finally {
          contour.delete();
        }
      }
    } finally {
      contours.delete();
      hierarchy.delete();
    }
  }

  /**
   * 후보 사각형의 품질 점수 계산:
   * - 화면 가장자리 접촉(책상 전체·잘린 모니터) 감점/거부
   * - 4변 수직 방향 경계 대비(실제 테두리 존재 여부)
   * - 내부 종이 특성(밝기·낮은 채도) vs 외부 배경 분리도
   * - 형태 타당성(내각·대변 비율·적정 면적)
   * - 직전 프레임 추적 사각형과의 연속성(IoU 보너스)
   */
  function scoreCandidateQuad(quad, ctx) {
    const { w, h, grayData, whiteData, rgbData, channels, prevCorners } = ctx;
    const areaRatio = quadArea(quad) / (w * h);
    if (areaRatio < 0.085 || areaRatio > 0.91) return -1;

    // 1) 화면 가장자리 접촉 검사 (네 모서리가 모두 보이는 문서 우선, 책상·잘린 화면 거부)
    const edgeMargin = Math.max(3, Math.round(Math.min(w, h) * 0.014));
    const onLeft = (p) => p.x <= edgeMargin;
    const onRight = (p) => p.x >= w - 1 - edgeMargin;
    const onTop = (p) => p.y <= edgeMargin;
    const onBot = (p) => p.y >= h - 1 - edgeMargin;

    let clippedCorners = 0;
    for (const p of quad) {
      if (onLeft(p) || onRight(p) || onTop(p) || onBot(p)) clippedCorners += 1;
    }
    let clippedEdges = 0;
    for (let i = 0; i < 4; i += 1) {
      const a = quad[i];
      const b = quad[(i + 1) % 4];
      if (
        (onLeft(a) && onLeft(b)) ||
        (onRight(a) && onRight(b)) ||
        (onTop(a) && onTop(b)) ||
        (onBot(a) && onBot(b))
      ) {
        clippedEdges += 1;
      }
    }
    if (clippedCorners >= 3 || clippedEdges >= 2) return -1;

    // 2) 내각·대변 비율 점수
    let maxAngleDev = 0;
    for (let i = 0; i < 4; i += 1) {
      const prev = quad[(i + 3) % 4];
      const curr = quad[i];
      const next = quad[(i + 1) % 4];
      const v1x = prev.x - curr.x;
      const v1y = prev.y - curr.y;
      const v2x = next.x - curr.x;
      const v2y = next.y - curr.y;
      const len1 = Math.hypot(v1x, v1y);
      const len2 = Math.hypot(v2x, v2y);
      const cos = (v1x * v2x + v1y * v2y) / Math.max(1e-6, len1 * len2);
      const angle = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
      const dev = Math.abs(angle - 90);
      if (dev > maxAngleDev) maxAngleDev = dev;
    }
    if (maxAngleDev > 48) return -1;

    const wTop = dist(quad[0], quad[1]);
    const wBot = dist(quad[3], quad[2]);
    const hLeft = dist(quad[0], quad[3]);
    const hRight = dist(quad[1], quad[2]);
    const topBotRatio = Math.min(wTop, wBot) / Math.max(wTop, wBot);
    const leftRightRatio = Math.min(hLeft, hRight) / Math.max(hLeft, hRight);

    // 3) 4변 경계 대비 + 정밀 밀착도(±3px) + 외부 배경 샘플링
    let supportedSides = 0;
    let totalSupportRatio = 0;
    let totalTightRatio = 0;
    let outGraySum = 0;
    let outWhiteSum = 0;
    let outCount = 0;
    const tightInOff = 3;
    const tightOutOff = 4;
    const wideInOff = 6;
    const wideOutOff = 9;
    const samplesPerSide = 12;

    for (let s = 0; s < 4; s += 1) {
      const a = quad[s];
      const b = quad[(s + 1) % 4];
      const ex = b.x - a.x;
      const ey = b.y - a.y;
      const len = Math.hypot(ex, ey);
      if (len < 10) continue;
      // 시계방향 [TL, TR, BR, BL]에서 내부 법선=(-ey, ex)/len, 외부 법선=(ey, -ex)/len
      const inNx = -ey / len;
      const inNy = ex / len;
      const outNx = -inNx;
      const outNy = -inNy;

      let validPts = 0;
      let edgeHits = 0;
      let tightHits = 0;
      for (let k = 0; k < samplesPerSide; k += 1) {
        const t = 0.1 + (0.8 * k) / (samplesPerSide - 1);
        const px = a.x + ex * t;
        const py = a.y + ey * t;
        const ix = Math.round(px + inNx * wideInOff);
        const iy = Math.round(py + inNy * wideInOff);
        const ox = Math.round(px + outNx * wideOutOff);
        const oy = Math.round(py + outNy * wideOutOff);
        if (ix < 0 || ix >= w || iy < 0 || iy >= h || ox < 0 || ox >= w || oy < 0 || oy >= h) {
          continue;
        }
        validPts += 1;
        const iIdx = iy * w + ix;
        const oIdx = oy * w + ox;
        const gIn = grayData[iIdx];
        const gOut = grayData[oIdx];
        const wIn = whiteData ? whiteData[iIdx] : gIn;
        const wOut = whiteData ? whiteData[oIdx] : gOut;
        outGraySum += gOut;
        outWhiteSum += wOut;
        outCount += 1;
        if (Math.abs(gIn - gOut) >= 15 || wIn - wOut >= 15) {
          edgeHits += 1;
        }

        // 실제 테두리 바로 양옆(안쪽 3px vs 바깥쪽 4px)의 급격한 경계 확인
        const tix = Math.max(0, Math.min(w - 1, Math.round(px + inNx * tightInOff)));
        const tiy = Math.max(0, Math.min(h - 1, Math.round(py + inNy * tightInOff)));
        const tox = Math.max(0, Math.min(w - 1, Math.round(px + outNx * tightOutOff)));
        const toy = Math.max(0, Math.min(h - 1, Math.round(py + outNy * tightOutOff)));
        const tiIdx = tiy * w + tix;
        const toIdx = toy * w + tox;
        const tgIn = grayData[tiIdx];
        const tgOut = grayData[toIdx];
        const twIn = whiteData ? whiteData[tiIdx] : tgIn;
        const twOut = whiteData ? whiteData[toIdx] : tgOut;
        if (Math.abs(tgIn - tgOut) >= 14 || twIn - twOut >= 14) {
          tightHits += 1;
        }
      }
      const ratio = validPts >= 4 ? edgeHits / validPts : 0;
      const tRatio = validPts >= 4 ? tightHits / validPts : 0;
      totalSupportRatio += ratio;
      totalTightRatio += tRatio;
      if (validPts >= 4 && ratio >= 0.45 && tRatio >= 0.35) supportedSides += 1;
    }

    if (supportedSides < 3 || outCount < 12) return -1;

    // 4) 내부 5x5 그리드 샘플링 (종이 밝기·채도·배경 분리도)
    const [tl, tr, br, bl] = quad;
    let inGraySum = 0;
    let inWhiteSum = 0;
    let inChromaSum = 0;
    let inCount = 0;
    for (let gy = 0; gy < 5; gy += 1) {
      const v = 0.15 + gy * 0.175;
      for (let gx = 0; gx < 5; gx += 1) {
        const u = 0.15 + gx * 0.175;
        const topX = tl.x + (tr.x - tl.x) * u;
        const topY = tl.y + (tr.y - tl.y) * u;
        const botX = bl.x + (br.x - bl.x) * u;
        const botY = bl.y + (br.y - bl.y) * u;
        const sx = Math.max(0, Math.min(w - 1, Math.round(topX + (botX - topX) * v)));
        const sy = Math.max(0, Math.min(h - 1, Math.round(topY + (botY - topY) * v)));
        const idx = sy * w + sx;
        inGraySum += grayData[idx];
        inWhiteSum += whiteData ? whiteData[idx] : grayData[idx];
        if (rgbData && channels >= 3) {
          const p = idx * channels;
          const r = rgbData[p];
          const g = rgbData[p + 1];
          const b = rgbData[p + 2];
          const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
          const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
          inChromaSum += mx - mn;
        }
        inCount += 1;
      }
    }

    const inMeanGray = inGraySum / inCount;
    const inMeanWhite = inWhiteSum / inCount;
    const inMeanChroma = inChromaSum / inCount;
    const outMeanGray = outGraySum / outCount;
    const outMeanWhite = outWhiteSum / outCount;

    const whiteGain = inMeanWhite - outMeanWhite;
    const grayGain = inMeanGray - outMeanGray;

    // 나무 책상 등 어둡고 채도가 높은 영역을 종이로 오인하는 경우 차단
    if (channels >= 3 && inMeanGray < 145 && inMeanChroma > 30 && whiteGain < 20) return -1;
    if (inMeanGray < 95 && Math.abs(grayGain) < 25) return -1;
    // 외부보다 어두운 그림자/빈 영역 거부 (흰 책상 위 흰 종이는 contrast ~0 가능하므로 -12 여유)
    if (whiteGain < -12 && grayGain < -12) return -1;

    const edgeScore = totalSupportRatio / 4;
    const tightEdgeScore = totalTightRatio / 4;
    const contrastScore = Math.max(0, Math.min(1.15, Math.max(whiteGain, grayGain * 0.85) / 85));
    const whitenessScore = Math.max(0, Math.min(1.0, (inMeanWhite - 55) / 135));
    const angleQuality = Math.max(0, 1 - Math.max(0, maxAngleDev - 12) / 42);
    const symQuality = 0.5 * (topBotRatio + leftRightRatio);
    const shapeScore = 0.6 * angleQuality + 0.4 * symQuality;

    let areaAdjust = 0.08;
    if (areaRatio > 0.72) {
      areaAdjust = 0.08 - (areaRatio - 0.72) * 2.2;
    } else if (areaRatio < 0.16) {
      areaAdjust = 0.08 - (0.16 - areaRatio) * 1.8;
    }

    let borderPenalty = 0;
    if (clippedCorners === 1) borderPenalty -= 0.12;
    else if (clippedCorners === 2) borderPenalty -= 0.28;
    if (clippedEdges === 1) borderPenalty -= 0.22;

    let priorBonus = 0;
    if (prevCorners) {
      const iou = quadIoU(quad, prevCorners);
      if (iou > 0.70) {
        priorBonus = 0.22 * ((iou - 0.70) / 0.30);
      }
    }

    const totalScore =
      edgeScore * 0.22 +
      tightEdgeScore * 0.24 +
      contrastScore * 0.24 +
      whitenessScore * 0.14 +
      shapeScore * 0.16 +
      areaAdjust +
      borderPenalty +
      priorBonus;

    return totalScore;
  }

  /**
   * OpenCV cv.Mat에서 문서 4꼭짓점을 탐지한다.
   * 종이 색 사전 정보(밝기+저채도 whiteness) + 회색조 다중 임계 + Canny + 4직선 교점 후보를
   * 종합 점수화해 책상·빛반사·잘린 화면 오탐을 억제하고, options.prevCorners가 있으면 추적 연속성을 반영한다.
   * 반환값: { corners: [TL, TR, BR, BL], method, score, elapsedMs } 또는 { corners: null, ... }
   */
  /**
   * v5 앙상블 검증: ML 사각형(srcMat 좌표)을 고전 점수기(종이 밝기·저채도·4변 경계 대비)로 다시 채점한다.
   * 모니터 화면처럼 ML이 문서로 착각한 사각형을 거르는 데 쓴다. 반환: 점수 (-1 = 거부)
   */
  function scoreQuadOnMat(cv, srcMat, quad, options) {
    const opts = options || {};
    const maxDim = opts.maxDim || 320;
    const origW = srcMat.cols;
    const origH = srcMat.rows;
    const scale = Math.min(1, maxDim / Math.max(origW, origH));
    const w = Math.max(1, Math.round(origW * scale));
    const h = Math.max(1, Math.round(origH * scale));
    const small = new cv.Mat();
    const gray = new cv.Mat();
    try {
      if (scale < 1) cv.resize(srcMat, small, new cv.Size(w, h), 0, 0, cv.INTER_AREA);
      else srcMat.copyTo(small);
      const channels = small.channels();
      if (channels === 4) cv.cvtColor(small, gray, cv.COLOR_RGBA2GRAY);
      else if (channels === 3) cv.cvtColor(small, gray, cv.COLOR_RGB2GRAY);
      else small.copyTo(gray);
      let whiteData = null;
      if (channels >= 3) {
        const sData = small.data;
        whiteData = new Uint8Array(w * h);
        for (let i = 0, p = 0; i < w * h; i += 1, p += channels) {
          const r = sData[p];
          const g = sData[p + 1];
          const b = sData[p + 2];
          const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
          const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
          const v = mn - (mx - mn) * 0.55;
          whiteData[i] = v > 0 ? (v > 255 ? 255 : v | 0) : 0;
        }
      }
      const q = quad.map((p) => ({ x: p.x * scale, y: p.y * scale }));
      return scoreCandidateQuad(q, {
        w,
        h,
        grayData: gray.data,
        whiteData,
        rgbData: channels >= 3 ? small.data : null,
        channels,
        prevCorners: null,
      });
    } finally {
      small.delete();
      gray.delete();
    }
  }

  // v7 저대비·복합 배경 예외: 흰 책상·겹친 흰 용지(실내 조명 150~220, 인쇄면보다 책상이 더 밝은 경우 포함)와
  // 책상 모서리 밖 어두운 바닥 돌출(1~2변 고대비 + 2변 이상 밝은 무채색 배경)을 허용하되,
  // 마주보는 모니터 베젤·툴바 띠, 다면 밀착 검은 베젤, 유색/녹색 화면 오탐은 차단한다.
  function scoreMlPaperOnMat(cv, srcMat, quad, prob, clippedCorners) {
    const score = scoreQuadOnMat(cv, srcMat, quad);
    if (score >= ML_PAPER_MIN || prob < 0.95 || clippedCorners > 0) {
      return { score, lowContrast: false };
    }

    const maxDim = 320;
    const origW = srcMat.cols;
    const origH = srcMat.rows;
    const scale = Math.min(1, maxDim / Math.max(origW, origH));
    const w = Math.max(1, Math.round(origW * scale));
    const h = Math.max(1, Math.round(origH * scale));
    const small = new cv.Mat();
    try {
      if (scale < 1) cv.resize(srcMat, small, new cv.Size(w, h), 0, 0, cv.INTER_AREA);
      else srcMat.copyTo(small);
      const ch = small.channels();
      const d = small.data;
      const q = quad.map((p) => ({ x: p.x * scale, y: p.y * scale }));

      const wTop = dist(q[0], q[1]);
      const wBot = dist(q[3], q[2]);
      const hLeft = dist(q[0], q[3]);
      const hRight = dist(q[1], q[2]);
      const whRatio = ((wTop + wBot) * 0.5) / Math.max(1, (hLeft + hRight) * 0.5);

      const [tl, tr, br, bl] = q;
      const lums = [];
      const chrs = [];
      for (let gy = 0; gy < 5; gy += 1) {
        const v = 0.14 + gy * 0.18;
        for (let gx = 0; gx < 5; gx += 1) {
          const u = 0.14 + gx * 0.18;
          const sx = Math.max(0, Math.min(w - 1, Math.round((tl.x * (1 - u) + tr.x * u) * (1 - v) + (bl.x * (1 - u) + br.x * u) * v)));
          const sy = Math.max(0, Math.min(h - 1, Math.round((tl.y * (1 - u) + tr.y * u) * (1 - v) + (bl.y * (1 - u) + br.y * u) * v)));
          const p = (sy * w + sx) * ch;
          const r = d[p];
          const g = ch >= 3 ? d[p + 1] : r;
          const b = ch >= 3 ? d[p + 2] : r;
          lums.push(0.299 * r + 0.587 * g + 0.114 * b);
          chrs.push(Math.max(r, g, b) - Math.min(r, g, b));
        }
      }
      lums.sort((a, b) => a - b);
      chrs.sort((a, b) => a - b);
      if (lums[18] < 155 || chrs[12] > 18) {
        return { score, lowContrast: false };
      }

      const center = q.reduce((a, b) => ({ x: a.x + b.x / 4, y: a.y + b.y / 4 }), { x: 0, y: 0 });
      const inset = Math.max(5, Math.min(w, h) * 0.055);
      const immediateBezelMax = Math.max(5, Math.min(w, h) * 0.035);
      const wideBezelMax = Math.max(20, Math.max(w, h) * 0.24);

      let whiteSides = 0;
      let validSides = 0;
      let immediateDarkSides = 0;
      const wideDarkBand = [false, false, false, false];

      for (let s = 0; s < 4; s += 1) {
        const a = q[s];
        const b = q[(s + 1) % 4];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy);
        if (len < 10) return { score, lowContrast: false };
        const dir = dx * (center.y - a.y) - dy * (center.x - a.x) > 0 ? 1 : -1;
        const nx = (-dy / len) * dir;
        const ny = (dx / len) * dir;

        let validOut = 0;
        let lightNeutralPairs = 0;
        let contrastPairs = 0;
        for (let j = 1; j <= 9; j += 1) {
          const x = a.x + dx * (j / 10);
          const y = a.y + dy * (j / 10);
          let bestInLum = -1;
          let bestInChr = 999;
          for (const fIn of [0.45, 0.95]) {
            const ix = Math.round(x + nx * inset * fIn);
            const iy = Math.round(y + ny * inset * fIn);
            if (ix >= 0 && ix < w && iy >= 0 && iy < h) {
              const pi = (iy * w + ix) * ch;
              const r = d[pi];
              const g = ch >= 3 ? d[pi + 1] : r;
              const blc = ch >= 3 ? d[pi + 2] : r;
              const lum = 0.299 * r + 0.587 * g + 0.114 * blc;
              if (lum > bestInLum) {
                bestInLum = lum;
                bestInChr = Math.max(r, g, blc) - Math.min(r, g, blc);
              }
            }
          }
          const ox = Math.round(x - nx * inset);
          const oy = Math.round(y - ny * inset);
          if (ox >= 0 && ox < w && oy >= 0 && oy < h && bestInLum >= 0) {
            validOut += 1;
            const po = (oy * w + ox) * ch;
            const r = d[po];
            const g = ch >= 3 ? d[po + 1] : r;
            const blc = ch >= 3 ? d[po + 2] : r;
            const outLum = 0.299 * r + 0.587 * g + 0.114 * blc;
            const outChr = Math.max(r, g, blc) - Math.min(r, g, blc);
            if (bestInLum - outLum >= 16) contrastPairs += 1;
            if (
              bestInLum >= 148 &&
              outLum >= 145 &&
              bestInChr <= 28 &&
              outChr <= 30 &&
              bestInLum - outLum >= -36 &&
              bestInLum - outLum <= 32
            ) {
              lightNeutralPairs += 1;
            }
          }
        }

        let immDark = false;
        for (const frac of [0.5, 1.0]) {
          const distOut = immediateBezelMax * frac;
          let vb = 0;
          let db = 0;
          for (let j = 1; j <= 9; j += 1) {
            const bx = Math.round(a.x + dx * (j / 10) - nx * distOut);
            const by = Math.round(a.y + dy * (j / 10) - ny * distOut);
            if (bx >= 0 && bx < w && by >= 0 && by < h) {
              vb += 1;
              const pb = (by * w + bx) * ch;
              const mx = ch >= 3 ? Math.max(d[pb], d[pb + 1], d[pb + 2]) : d[pb];
              if (mx < 115) db += 1;
            }
          }
          if (vb >= 6 && db / vb >= 0.65) {
            immDark = true;
            break;
          }
        }
        if (immDark) immediateDarkSides += 1;

        for (let step = 1; step <= 12; step += 1) {
          const distOut = (step / 12) * wideBezelMax;
          let vb = 0;
          let db = 0;
          for (let j = 1; j <= 9; j += 1) {
            const bx = Math.round(a.x + dx * (j / 10) - nx * distOut);
            const by = Math.round(a.y + dy * (j / 10) - ny * distOut);
            if (bx >= 0 && bx < w && by >= 0 && by < h) {
              vb += 1;
              const pb = (by * w + bx) * ch;
              const mx = ch >= 3 ? Math.max(d[pb], d[pb + 1], d[pb + 2]) : d[pb];
              if (mx < 95) db += 1;
            }
          }
          if (vb >= 6 && db / vb >= 0.65) {
            wideDarkBand[s] = true;
            break;
          }
        }

        if (validOut >= 6 && lightNeutralPairs >= 6 && !immDark) {
          whiteSides += 1;
          validSides += 1;
        } else if (validOut >= 6 && lightNeutralPairs + contrastPairs >= 7) {
          validSides += 1;
        }
      }

      const oppositeWideDark = (wideDarkBand[0] && wideDarkBand[2]) || (wideDarkBand[1] && wideDarkBand[3]);
      if (oppositeWideDark || immediateDarkSides >= 2 || (w < h && whRatio >= 0.92 && score < 0)) {
        return { score, lowContrast: false };
      }
      return { score, lowContrast: whiteSides >= 2 && validSides >= 3 };
    } finally {
      small.delete();
    }
  }

  /**
   * v7 겹친 서류 묶음 맨 위 문서 보정:
   * 종이 게이트를 통과한 저대비·겹친 묶음 사각형에서 상단 모서리가 뒤쪽 돌출 용지나 흰 책상 경계로
   * 들뜬 경우에만 640px Canny 직선 및 내부 흰 여백 조건으로 맨 위 흰 문서의 상·좌변을 맞춘다.
   */
  function refineMlTopSheet(cv, srcMat, rawCorners) {
    if (!rawCorners || rawCorners.length !== 4) return rawCorners;
    // 단일 용지(대칭 사각형)는 상·하·좌·우 비대칭이 없으므로 그대로 유지해 문서 상단 배너 잘림을 막는다.
    const wTopRaw = dist(rawCorners[0], rawCorners[1]);
    const wBotRaw = dist(rawCorners[3], rawCorners[2]);
    const hLeftRaw = dist(rawCorners[0], rawCorners[3]);
    const hRightRaw = dist(rawCorners[1], rawCorners[2]);
    const topAng = Math.atan2(rawCorners[1].y - rawCorners[0].y, rawCorners[1].x - rawCorners[0].x);
    const botAng = Math.atan2(rawCorners[2].y - rawCorners[3].y, rawCorners[2].x - rawCorners[3].x);
    const rawAngTB = Math.abs(Math.atan2(Math.sin(topAng - botAng), Math.cos(topAng - botAng)));
    if (
      wTopRaw <= wBotRaw * 1.045 &&
      Math.abs(hLeftRaw - hRightRaw) <= Math.max(hLeftRaw, hRightRaw) * 0.048 &&
      rawAngTB < 0.048
    ) {
      return rawCorners;
    }

    const maxDim = 640;
    const origW = srcMat.cols;
    const origH = srcMat.rows;
    const scale = Math.min(1, maxDim / Math.max(origW, origH));
    const w = Math.max(1, Math.round(origW * scale));
    const h = Math.max(1, Math.round(origH * scale));

    const small = new cv.Mat();
    const gray = new cv.Mat();
    const edges = new cv.Mat();
    const dilated = new cv.Mat();
    const k3 = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));

    try {
      if (scale < 1) cv.resize(srcMat, small, new cv.Size(w, h), 0, 0, cv.INTER_AREA);
      else srcMat.copyTo(small);
      const ch = small.channels();
      if (ch === 4) cv.cvtColor(small, gray, cv.COLOR_RGBA2GRAY);
      else if (ch === 3) cv.cvtColor(small, gray, cv.COLOR_RGB2GRAY);
      else small.copyTo(gray);

      cv.Canny(gray, edges, 20, 60);
      cv.dilate(edges, dilated, k3);

      const g = gray.data;
      const e = dilated.data;
      const rgb = small.data;
      const q = rawCorners.map((p) => ({ x: p.x * scale, y: p.y * scale }));
      const center = q.reduce((a, b) => ({ x: a.x + b.x / 4, y: a.y + b.y / 4 }), { x: 0, y: 0 });

      const makeLine = (a, b) => {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy);
        const dir = dx * (center.y - a.y) - dy * (center.x - a.x) > 0 ? 1 : -1;
        const inNx = (-dy / len) * dir;
        const inNy = (dx / len) * dir;
        return { a, b, inNx, inNy, c: -(inNx * a.x + inNy * a.y), len };
      };

      const measureLine = (A, B, inNx, inNy, t0, t1, N, dIn1, dIn2) => {
        const dx = B.x - A.x;
        const dy = B.y - A.y;
        if (Math.hypot(dx, dy) < 40) return { canny: 0, cleanIn: 0, cleanOut: 0, blackInk: 1 };
        let valid = 0;
        let hits = 0;
        let clean = 0;
        let cleanOutCnt = 0;
        let ink = 0;
        for (let k = 0; k < N; k += 1) {
          const t = t0 + ((t1 - t0) * k) / Math.max(1, N - 1);
          const px = A.x + dx * t;
          const py = A.y + dy * t;
          const ix = Math.round(px);
          const iy = Math.round(py);
          const inAx = Math.round(px + inNx * dIn1);
          const inAy = Math.round(py + inNy * dIn1);
          const inBx = Math.round(px + inNx * dIn2);
          const inBy = Math.round(py + inNy * dIn2);
          const outX = Math.round(px - inNx * 4.5);
          const outY = Math.round(py - inNy * 4.5);
          if (
            ix < 1 || ix >= w - 1 || iy < 1 || iy >= h - 1 ||
            inBx < 1 || inBx >= w - 1 || inBy < 1 || inBy >= h - 1 ||
            outX < 1 || outX >= w - 1 || outY < 1 || outY >= h - 1
          ) continue;
          valid += 1;
          if (e[iy * w + ix] > 0) hits += 1;
          const g0 = g[iy * w + ix];
          const gA = g[inAy * w + inAx];
          const gB = g[inBy * w + inBx];
          const gOut = g[outY * w + outX];
          let chrOk = true;
          if (ch >= 3) {
            const pA = (inAy * w + inAx) * ch;
            const chrA = Math.max(rgb[pA], rgb[pA + 1], rgb[pA + 2]) - Math.min(rgb[pA], rgb[pA + 1], rgb[pA + 2]);
            if (chrA > 16) chrOk = false;
          }
          if (chrOk && gA >= 150 && gB >= 150 && Math.abs(gA - gB) <= 12) clean += 1;
          if (gOut >= 135) cleanOutCnt += 1;
          if ((gOut >= 165 && gA >= 165 && g0 < 135) || (gOut >= 170 && gOut - gB >= 18)) ink += 1;
        }
        if (valid < Math.floor(N * 0.65)) return { canny: 0, cleanIn: 0, cleanOut: 0, blackInk: 1 };
        return { canny: hits / valid, cleanIn: clean / valid, cleanOut: cleanOutCnt / valid, blackInk: ink / valid };
      };

      const lines = [
        makeLine(q[0], q[1]),
        makeLine(q[1], q[2]),
        makeLine(q[2], q[3]),
        makeLine(q[3], q[0]),
      ];

      const rawTopSt = measureLine(q[0], q[1], lines[0].inNx, lines[0].inNy, 0.15, 0.85, 26, 5, 8);
      const angTB = Math.acos(Math.max(-1, Math.min(1, -(lines[0].inNx * lines[2].inNx + lines[0].inNy * lines[2].inNy))));
      if (rawTopSt.canny >= 0.68 && rawTopSt.cleanIn >= 0.78 && angTB < 0.045) {
        return rawCorners;
      }

      const intersect = (L1, L2) => {
        const det = L1.inNx * L2.inNy - L1.inNy * L2.inNx;
        if (Math.abs(det) < 0.18) return null;
        return {
          x: (L1.inNy * L2.c - L2.inNy * L1.c) / det,
          y: (L2.inNx * L1.c - L1.inNx * L2.c) / det,
        };
      };

      const newLines = lines.map((L) => ({ ...L }));
      let topMovedFrac = 0;

      const refAng = Math.atan2(-lines[2].inNy, -lines[2].inNx);
      const rNx = Math.cos(refAng);
      const rNy = Math.sin(refAng);
      const projStart = Math.min(q[0].x * rNx + q[0].y * rNy, q[1].x * rNx + q[1].y * rNy);
      const projBot = ((q[2].x + q[3].x) * 0.5) * rNx + ((q[2].y + q[3].y) * 0.5) * rNy;
      const span = projBot - projStart;
      if (span >= 100) {
        const cDot = center.x * rNx + center.y * rNy;
        let bestTop = null;
        let bestP = projStart;
        for (let pVal = projStart + 4; pVal <= projStart + span * 0.44; pVal += 1.5) {
          let bestAtP = null;
          for (const dDeg of [-2.5, -1.2, 0, 1.2, 2.5]) {
            const ang = refAng + (dDeg * Math.PI) / 180;
            const nx = Math.cos(ang);
            const ny = Math.sin(ang);
            const px0 = center.x + rNx * (pVal - cDot);
            const py0 = center.y + rNy * (pVal - cDot);
            const cand = { inNx: nx, inNy: ny, c: -(nx * px0 + ny * py0) };
            const pA = intersect(newLines[3], cand);
            const pB = intersect(cand, newLines[1]);
            if (!pA || !pB) continue;
            const st = measureLine(pA, pB, nx, ny, 0.28, 0.94, 28, 5, 8);
            const rightTouch = measureLine(pA, pB, nx, ny, 0.84, 0.98, 8, 4, 7);
            if (st.canny >= 0.68 && rightTouch.canny >= 0.50 && st.cleanIn >= 0.75 && st.cleanOut >= 0.70 && st.blackInk <= 0.16) {
              const sc = st.canny + rightTouch.canny * 0.3 + st.cleanIn * 0.2;
              if (!bestAtP || sc > bestAtP.sc) bestAtP = { inNx: nx, inNy: ny, c: cand.c, a: pA, b: pB, sc };
            }
          }
          if (bestAtP) {
            bestTop = bestAtP;
            bestP = pVal;
            for (const dDeg of [-2.5, -1.2, 0, 1.2, 2.5]) {
              const ang = refAng + (dDeg * Math.PI) / 180;
              const nx = Math.cos(ang);
              const ny = Math.sin(ang);
              const px0 = center.x + rNx * (pVal + 1.5 - cDot);
              const py0 = center.y + rNy * (pVal + 1.5 - cDot);
              const cand = { inNx: nx, inNy: ny, c: -(nx * px0 + ny * py0) };
              const pA = intersect(newLines[3], cand);
              const pB = intersect(cand, newLines[1]);
              if (!pA || !pB) continue;
              const st = measureLine(pA, pB, nx, ny, 0.28, 0.94, 28, 5, 8);
              const rightTouch = measureLine(pA, pB, nx, ny, 0.84, 0.98, 8, 4, 7);
              const sc = st.canny + rightTouch.canny * 0.3 + st.cleanIn * 0.2;
              if (st.canny >= 0.68 && rightTouch.canny >= 0.50 && st.cleanIn >= 0.75 && st.cleanOut >= 0.70 && st.blackInk <= 0.16 && sc > bestTop.sc) {
                bestTop = { inNx: nx, inNy: ny, c: cand.c, a: pA, b: pB, sc };
                bestP = pVal + 1.5;
              }
            }
            break;
          }
        }
        if (bestTop) {
          newLines[0] = bestTop;
          topMovedFrac = (bestP - projStart) / span;
        }
      }

      if (topMovedFrac < 0.015) return rawCorners;

      const curTL = intersect(newLines[3], newLines[0]);
      const curTR = intersect(newLines[0], newLines[1]);
      const curBR = intersect(newLines[1], newLines[2]);
      const curBL = intersect(newLines[2], newLines[3]);
      if (curTL && curTR && curBR && curBL) {
        const topDx = curTR.x - curTL.x;
        const topDy = curTR.y - curTL.y;
        const botDx = curBR.x - curBL.x;
        const botDy = curBR.y - curBL.y;

        let bestLeft = null;
        for (let u = 0.05; u <= 0.23; u += 0.01) {
          let bestAtU = null;
          const vCandidates = [0, 0.015, Math.max(0, u - 0.08), Math.max(0, u - 0.05), Math.max(0, u - 0.02), u];
          for (const v of vCandidates) {
            const candTL = { x: curTL.x + topDx * u, y: curTL.y + topDy * u };
            const candBL = { x: curBL.x + botDx * v, y: curBL.y + botDy * v };
            const candL = makeLine(candBL, candTL);
            const cosOpp = -(candL.inNx * newLines[1].inNx + candL.inNy * newLines[1].inNy);
            if (cosOpp < Math.cos((8.5 * Math.PI) / 180)) continue;
            const st = measureLine(candBL, candTL, candL.inNx, candL.inNy, 0.06, 0.94, 30, 2.5, 4.5);
            const topCorner = measureLine(candBL, candTL, candL.inNx, candL.inNy, 0.75, 0.96, 8, 2.5, 4.5);
            if (st.canny >= 0.58 && topCorner.canny >= 0.50 && st.cleanIn >= 0.65 && st.blackInk <= 0.16) {
              const sc = st.canny + topCorner.canny * 0.2 + st.cleanIn * 0.18;
              if (!bestAtU || sc > bestAtU.sc) bestAtU = { ...candL, sc };
            }
          }
          if (bestAtU) {
            bestLeft = bestAtU;
            const u2 = u + 0.01;
            const vCand2 = [0, 0.015, Math.max(0, u2 - 0.08), Math.max(0, u2 - 0.05), Math.max(0, u2 - 0.02), u2];
            for (const v of vCand2) {
              const candTL = { x: curTL.x + topDx * u2, y: curTL.y + topDy * u2 };
              const candBL = { x: curBL.x + botDx * v, y: curBL.y + botDy * v };
              const candL = makeLine(candBL, candTL);
              const cosOpp = -(candL.inNx * newLines[1].inNx + candL.inNy * newLines[1].inNy);
              if (cosOpp < Math.cos((8.5 * Math.PI) / 180)) continue;
              const st = measureLine(candBL, candTL, candL.inNx, candL.inNy, 0.06, 0.94, 30, 2.5, 4.5);
              const topCorner = measureLine(candBL, candTL, candL.inNx, candL.inNy, 0.75, 0.96, 8, 2.5, 4.5);
              const sc = st.canny + topCorner.canny * 0.2 + st.cleanIn * 0.18;
              if (st.canny >= 0.58 && topCorner.canny >= 0.50 && st.cleanIn >= 0.65 && st.blackInk <= 0.16 && sc > bestLeft.sc) {
                bestLeft = { ...candL, sc };
              }
            }
            break;
          }
        }
        if (bestLeft) {
          newLines[3] = bestLeft;
        }
      }

      const rq = [
        intersect(newLines[3], newLines[0]),
        intersect(newLines[0], newLines[1]),
        intersect(newLines[1], newLines[2]),
        intersect(newLines[2], newLines[3]),
      ];
      if (rq.some((p) => !p || p.x < -4 || p.x > w + 4 || p.y < -4 || p.y > h + 4)) return rawCorners;

      return rq.map((p) => ({
        x: Math.max(0, Math.min(origW - 1, p.x / scale)),
        y: Math.max(0, Math.min(origH - 1, p.y / scale)),
      }));
    } finally {
      small.delete();
      gray.delete();
      edges.delete();
      dilated.delete();
      k3.delete();
    }
  }

  function detectCornersFromMat(cv, srcMat, options) {
    const opts = options || {};
    const maxDim = opts.detectMaxDim || 480;
    const minScore = opts.minScore ?? 0.62;
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();

    const origW = srcMat.cols;
    const origH = srcMat.rows;
    const scale = Math.min(1, maxDim / Math.max(origW, origH));
    const smallW = Math.max(1, Math.round(origW * scale));
    const smallH = Math.max(1, Math.round(origH * scale));

    const prevCornersSmall =
      opts.prevCorners && opts.prevCorners.length === 4
        ? opts.prevCorners.map((p) => ({ x: p.x * scale, y: p.y * scale }))
        : null;

    const small = new cv.Mat();
    const gray = new cv.Mat();
    const closed = new cv.Mat();
    const blurred = new cv.Mat();
    // v5: 7x7x2 닫힘은 좁은 틈을 메워 인접 종이를 병합했다. 3x3x1로 줄인다.
    const kernelClose = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));
    const kernelOpenMed = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(13, 13));
    const kernelOpenSm = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(9, 9));
    const kernelDilate = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));

    let whiteMat = null;
    let whiteClosed = null;
    let whiteBlurred = null;

    try {
      if (scale < 1) {
        cv.resize(srcMat, small, new cv.Size(smallW, smallH), 0, 0, cv.INTER_AREA);
      } else {
        srcMat.copyTo(small);
      }

      const channels = small.channels();
      if (channels === 4) {
        cv.cvtColor(small, gray, cv.COLOR_RGBA2GRAY);
      } else if (channels === 3) {
        cv.cvtColor(small, gray, cv.COLOR_RGB2GRAY);
      } else {
        small.copyTo(gray);
      }

      const candidates = [];

      // 1) 종이 색 사전 정보(Whiteness = min(R,G,B) - 0.55 * chroma): 나무 책상·따뜻한 조명 반사 분리
      if (channels >= 3) {
        whiteMat = new cv.Mat(smallH, smallW, cv.CV_8UC1);
        const sData = small.data;
        const wData = whiteMat.data;
        const totalPx = smallW * smallH;
        for (let i = 0, p = 0; i < totalPx; i += 1, p += channels) {
          const r = sData[p];
          const g = sData[p + 1];
          const b = sData[p + 2];
          const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
          const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
          const v = mn - (mx - mn) * 0.55;
          wData[i] = v > 0 ? (v > 255 ? 255 : v | 0) : 0;
        }

        whiteClosed = new cv.Mat();
        whiteBlurred = new cv.Mat();
        cv.morphologyEx(whiteMat, whiteClosed, cv.MORPH_CLOSE, kernelClose, new cv.Point(-1, -1), 1);
        cv.GaussianBlur(whiteClosed, whiteBlurred, new cv.Size(5, 5), 0);

        const wOtsu = new cv.Mat();
        const wOpen = new cv.Mat();
        try {
          const wThresh = cv.threshold(whiteBlurred, wOtsu, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
          // 모폴로지 열림으로 빛 반사 꼬리(얇은 돌출부) 제거
          cv.morphologyEx(wOtsu, wOpen, cv.MORPH_OPEN, kernelOpenMed);
          extractQuadCandidatesFromBinary(cv, wOpen, smallW, smallH, 'white-otsu', candidates);

          // 어두운 배경이 Otsu 임계값을 낮춘 경우 대비: 상향 임계 후보 추가
          const hiThresh = Math.min(220, Math.round(wThresh + 22));
          if (hiThresh > wThresh + 5 && hiThresh < 235) {
            cv.threshold(whiteBlurred, wOtsu, hiThresh, 255, cv.THRESH_BINARY);
            cv.morphologyEx(wOtsu, wOpen, cv.MORPH_OPEN, kernelOpenSm);
            extractQuadCandidatesFromBinary(cv, wOpen, smallW, smallH, 'white-hi', candidates);
          }
        } finally {
          wOtsu.delete();
          wOpen.delete();
        }
      }

      // 2) 회색조 Otsu + 열림 (유색 용지·어두운 배경 대응)
      cv.morphologyEx(gray, closed, cv.MORPH_CLOSE, kernelClose, new cv.Point(-1, -1), 1);
      cv.GaussianBlur(closed, blurred, new cv.Size(5, 5), 0);

      const gOtsu = new cv.Mat();
      const gOpen = new cv.Mat();
      try {
        const gThresh = cv.threshold(blurred, gOtsu, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
        cv.morphologyEx(gOtsu, gOpen, cv.MORPH_OPEN, kernelOpenSm);
        extractQuadCandidatesFromBinary(cv, gOpen, smallW, smallH, 'otsu', candidates);

        const gHi = Math.min(228, Math.round(gThresh + 24));
        if (gHi > gThresh + 5 && gHi < 235) {
          cv.threshold(blurred, gOtsu, gHi, 255, cv.THRESH_BINARY);
          cv.morphologyEx(gOtsu, gOpen, cv.MORPH_OPEN, kernelOpenSm);
          extractQuadCandidatesFromBinary(cv, gOpen, smallW, smallH, 'otsu-hi', candidates);
        }
      } finally {
        gOtsu.delete();
        gOpen.delete();
      }

      // 3) Canny 엣지 + 팽창 (밝은 책상 위 흰 종이 대응)
      const edges = new cv.Mat();
      const dilated = new cv.Mat();
      try {
        cv.Canny(blurred, edges, 45, 140);
        cv.dilate(edges, dilated, kernelDilate, new cv.Point(-1, -1), 2);
        extractQuadCandidatesFromBinary(cv, dilated, smallW, smallH, 'canny', candidates);
      } finally {
        edges.delete();
        dilated.delete();
      }

      // 4) 모든 후보를 종합 점수화해 최고 후보 선택 (중복 후보 제거)
      const scoreCtx = {
        w: smallW,
        h: smallH,
        grayData: gray.data,
        whiteData: whiteMat ? whiteMat.data : null,
        rgbData: channels >= 3 ? small.data : null,
        channels,
        prevCorners: prevCornersSmall,
      };

      let bestQuad = null;
      let bestMethod = null;
      let bestScore = minScore;
      const seen = [];

      for (const cand of candidates) {
        let dup = false;
        for (const s of seen) {
          let maxD = 0;
          for (let i = 0; i < 4; i += 1) {
            const d = dist(cand.corners[i], s[i]);
            if (d > maxD) maxD = d;
          }
          if (maxD < 4) {
            dup = true;
            break;
          }
        }
        if (dup) continue;
        seen.push(cand.corners);

        const sc = scoreCandidateQuad(cand.corners, scoreCtx);
        if (sc > bestScore) {
          bestScore = sc;
          bestQuad = cand.corners;
          bestMethod = cand.method;
        }
      }

      const elapsedMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
      if (!bestQuad) return { corners: null, method: null, score: 0, elapsedMs };

      const inv = 1 / scale;
      const fullCorners = bestQuad.map((p) => ({
        x: Math.max(0, Math.min(origW - 1, p.x * inv)),
        y: Math.max(0, Math.min(origH - 1, p.y * inv)),
      }));
      return { corners: fullCorners, method: bestMethod, score: Number(bestScore.toFixed(3)), elapsedMs };
    } finally {
      small.delete();
      gray.delete();
      closed.delete();
      blurred.delete();
      kernelClose.delete();
      kernelOpenMed.delete();
      kernelOpenSm.delete();
      kernelDilate.delete();
      if (whiteMat) whiteMat.delete();
      if (whiteClosed) whiteClosed.delete();
      if (whiteBlurred) whiteBlurred.delete();
    }
  }

  // 휴대폰 기본 카메라(환산 24~26mm)의 초점거리 / 사진 긴 변. 사각형만으로 구하면 정면 촬영에서 값이 튄다.
  const PHONE_FOCAL = 0.72;
  const A4_RATIO = 297 / 210;

  /**
   * 원근으로 찌그러진 네 모서리에서 종이의 실제 세로/가로 비율을 구한다 (Zhang & He, "Whiteboard It!" 2002).
   * A4에 가까우면 A4로 맞춘다. 사진 전체를 쓰거나 결과가 미덥지 않으면 null (변 길이 비율을 그대로 쓴다).
   */
  function estimatePaperRatio(ordered, imgW, imgH) {
    const [tl, tr, br, bl] = ordered;
    const naive = Math.max(dist(tl, bl), dist(tr, br)) / Math.max(dist(tl, tr), dist(bl, br));
    if (quadArea(ordered) >= imgW * imgH * 0.985) return null;
    const f = PHONE_FOCAL * Math.max(imgW, imgH);
    const ray = (p) => [(p.x - imgW / 2) / f, (p.y - imgH / 2) / f, 1];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const [m1, m2, m4, m3] = [ray(tl), ray(tr), ray(br), ray(bl)];
    const k2 = dot(cross(m1, m4), m3) / dot(cross(m2, m4), m3);
    const k3 = dot(cross(m1, m4), m2) / dot(cross(m3, m4), m2);
    const across = m2.map((v, i) => k2 * v - m1[i]);
    const down = m3.map((v, i) => k3 * v - m1[i]);
    const ratio = Math.sqrt(dot(down, down) / dot(across, across));
    if (!Number.isFinite(ratio) || Math.abs(Math.log(ratio / naive)) > 0.35) return null;
    for (const paper of [A4_RATIO, 1 / A4_RATIO]) if (Math.abs(ratio / paper - 1) < 0.035) return paper;
    return ratio;
  }

  /**
   * 4꼭짓점으로 원근 보정(호모그래피)을 수행하고 새 cv.Mat(RGBA)을 반환한다.
   * 호출자가 반환된 Mat을 .delete() 해야 한다.
   */
  function warpFromMat(cv, srcMat, corners, options) {
    const opts = options || {};
    const maxOutputDim = opts.maxOutputDim || 3600;
    const ordered = orderCorners(corners);
    if (!ordered) {
      throw new Error('유효한 4개 꼭짓점이 필요합니다.');
    }

    const [tl, tr, br, bl] = ordered;
    const widthTop = dist(tl, tr);
    const widthBottom = dist(bl, br);
    const heightLeft = dist(tl, bl);
    const heightRight = dist(tr, br);

    let outW = Math.max(100, Math.round(Math.max(widthTop, widthBottom)));
    let outH = Math.max(100, Math.round(Math.max(heightLeft, heightRight)));

    // 기울여 찍으면 변의 길이만으로는 종이가 납작하거나 길쭉해진다. 실제 비율로 되돌리되 해상도는 줄이지 않는다.
    const ratio = estimatePaperRatio(ordered, srcMat.cols, srcMat.rows);
    if (ratio) {
      outH = Math.round(Math.max(outH, outW * ratio));
      outW = Math.round(outH / ratio);
    }

    const maxSide = Math.max(outW, outH);
    if (maxSide > maxOutputDim) {
      const shrink = maxOutputDim / maxSide;
      outW = Math.round(outW * shrink);
      outH = Math.round(outH * shrink);
    }

    const srcTri = cv.matFromArray(4, 1, cv.CV_32FC2, [
      tl.x, tl.y,
      tr.x, tr.y,
      br.x, br.y,
      bl.x, bl.y,
    ]);
    const dstTri = cv.matFromArray(4, 1, cv.CV_32FC2, [
      0, 0,
      outW - 1, 0,
      outW - 1, outH - 1,
      0, outH - 1,
    ]);
    const M = cv.getPerspectiveTransform(srcTri, dstTri);
    const dst = new cv.Mat();

    try {
      // INTER_CUBIC: 작은 글자 획 번짐을 최소화하는 고화질 보간
      cv.warpPerspective(
        srcMat,
        dst,
        M,
        new cv.Size(outW, outH),
        cv.INTER_CUBIC,
        cv.BORDER_REPLICATE,
        new cv.Scalar()
      );
      return dst;
    } finally {
      srcTri.delete();
      dstTri.delete();
      M.delete();
    }
  }

  /**
   * 프레임 선명도 점수 (라플라시안 분산, 높을수록 초점이 잘 맞고 흔들림이 적음).
   * corners가 주어지면 문서 내부 영역 위주로 계산한다.
   */
  function computeSharpnessScore(cv, srcMat, corners) {
    const origW = srcMat.cols;
    const origH = srcMat.rows;
    let rx = Math.round(origW * 0.15);
    let ry = Math.round(origH * 0.15);
    let rw = Math.round(origW * 0.70);
    let rh = Math.round(origH * 0.70);

    if (corners && corners.length === 4) {
      const xs = corners.map((p) => p.x);
      const ys = corners.map((p) => p.y);
      const minX = Math.max(0, Math.floor(Math.min(...xs)));
      const maxX = Math.min(origW - 1, Math.ceil(Math.max(...xs)));
      const minY = Math.max(0, Math.floor(Math.min(...ys)));
      const maxY = Math.min(origH - 1, Math.ceil(Math.max(...ys)));
      const bw = maxX - minX;
      const bh = maxY - minY;
      if (bw >= 60 && bh >= 60) {
        // 테두리 여백 10% 안쪽만 측정해 배경 책상 질감의 영향을 줄임
        rx = minX + Math.round(bw * 0.1);
        ry = minY + Math.round(bh * 0.1);
        rw = Math.max(32, Math.round(bw * 0.8));
        rh = Math.max(32, Math.round(bh * 0.8));
      }
    }

    const roi = srcMat.roi(new cv.Rect(rx, ry, Math.min(rw, origW - rx), Math.min(rh, origH - ry)));
    const small = new cv.Mat();
    const gray = new cv.Mat();
    const lap = new cv.Mat();
    const mean = new cv.Mat();
    const stddev = new cv.Mat();

    try {
      // 고정 기준 폭(640px)으로 리사이즈해 해상도에 무관하게 일관된 선명도 비교
      const targetMax = 640;
      const sc = Math.min(1, targetMax / Math.max(roi.cols, roi.rows));
      if (sc < 1) {
        cv.resize(
          roi,
          small,
          new cv.Size(Math.max(16, Math.round(roi.cols * sc)), Math.max(16, Math.round(roi.rows * sc))),
          0,
          0,
          cv.INTER_AREA
        );
      } else {
        roi.copyTo(small);
      }

      if (small.channels() === 4) cv.cvtColor(small, gray, cv.COLOR_RGBA2GRAY);
      else if (small.channels() === 3) cv.cvtColor(small, gray, cv.COLOR_RGB2GRAY);
      else small.copyTo(gray);

      cv.Laplacian(gray, lap, cv.CV_64F);
      cv.meanStdDev(lap, mean, stddev);
      const sd = stddev.data64F[0];
      return sd * sd;
    } finally {
      roi.delete();
      small.delete();
      gray.delete();
      lap.delete();
      mean.delete();
      stddev.delete();
    }
  }

  /**
   * 약한 언샤프 마스크(Unsharp Mask): 작은 글자 획을 또렷하게 하되 테두리 거칠어짐(halo)을 억제한다.
   */
  function applyUnsharpMask(cv, rgbMat, amount, sigma) {
    const a = amount ?? 0.45;
    const s = sigma ?? 1.05;
    const blurred = new cv.Mat();
    const sharpened = new cv.Mat();
    try {
      cv.GaussianBlur(rgbMat, blurred, new cv.Size(0, 0), s, s, cv.BORDER_REPLICATE);
      cv.addWeighted(rgbMat, 1.0 + a, blurred, -a, 0, sharpened);
      return sharpened;
    } finally {
      blurred.delete();
    }
  }

  /** 종이 바탕의 잡음 크기: 밝은 점에서 이웃 점과의 차이(중앙값)로 잰다. 글자 획은 밝기 조건으로 빠진다. */
  function paperNoise(rgbMat) {
    const { data, cols, rows } = rgbMat;
    const hist = new Uint32Array(256);
    let count = 0;
    const step = Math.max(1, Math.floor(rows / 400));
    for (let y = 0; y < rows; y += step) {
      for (let x = 0; x < cols - 2; x += 3) {
        const p = (y * cols + x) * 3 + 1;
        if (data[p] < 200 || data[p + 6] < 200) continue;
        hist[Math.abs(data[p] - data[p + 6])] += 1;
        count += 1;
      }
    }
    let seen = 0;
    for (let v = 0; v < 256; v += 1) {
      seen += hist[v];
      if (seen * 2 >= count) return v;
    }
    return 0;
  }

  /**
   * 조명 균일화 + 대비 보정 + 약한 선명화 (original | document | color | bw)
   * 입력 Mat을 보정한 새 RGBA Mat을 반환한다. 호출자가 반환된 Mat을 .delete() 해야 한다.
   */
  function enhanceMat(cv, srcMat, mode) {
    const m = mode || 'document';
    const out = new cv.Mat();

    // 'original' 모드: 필터·명암 보정 없이 원근 자르기 결과 그대로 반환 (사진 느낌 그대로)
    if (m === 'original') {
      if (srcMat.channels() === 4) {
        srcMat.copyTo(out);
      } else if (srcMat.channels() === 3) {
        cv.cvtColor(srcMat, out, cv.COLOR_RGB2RGBA);
      } else {
        cv.cvtColor(srcMat, out, cv.COLOR_GRAY2RGBA);
      }
      return out;
    }

    if (m === 'color') {
      // 자연스러운 색감 유지 + 가벼운 대비 + 약한 언샤프 마스크
      const rgb = new cv.Mat();
      let sharp = null;
      try {
        if (srcMat.channels() === 4) {
          cv.cvtColor(srcMat, rgb, cv.COLOR_RGBA2RGB);
        } else {
          srcMat.copyTo(rgb);
        }
        rgb.convertTo(rgb, -1, 1.05, 2);
        sharp = applyUnsharpMask(cv, rgb, 0.35, 1.0);
        cv.cvtColor(sharp, out, cv.COLOR_RGB2RGBA);
        return out;
      } finally {
        rgb.delete();
        if (sharp) sharp.delete();
      }
    }

    // document / bw 공통: 배경 조명 추정으로 그림자 완화
    const rgb = new cv.Mat();
    const gray = new cv.Mat();
    const bgSmall = new cv.Mat();
    const bgFull = new cv.Mat();
    const norm = new cv.Mat();

    try {
      if (srcMat.channels() === 4) {
        cv.cvtColor(srcMat, rgb, cv.COLOR_RGBA2RGB);
      } else if (srcMat.channels() === 3) {
        srcMat.copyTo(rgb);
      } else {
        cv.cvtColor(srcMat, rgb, cv.COLOR_GRAY2RGB);
      }

      const bgScale = Math.min(1, 180 / Math.max(rgb.cols, rgb.rows));
      const bwW = Math.max(8, Math.round(rgb.cols * bgScale));
      const bwH = Math.max(8, Math.round(rgb.rows * bgScale));
      const kSize = new cv.Size(21, 21);
      const kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, kSize);

      try {
        if (m === 'bw') {
          cv.cvtColor(rgb, gray, cv.COLOR_RGB2GRAY);
          cv.resize(gray, bgSmall, new cv.Size(bwW, bwH), 0, 0, cv.INTER_AREA);
          cv.morphologyEx(bgSmall, bgSmall, cv.MORPH_CLOSE, kernel);
          cv.GaussianBlur(bgSmall, bgSmall, new cv.Size(13, 13), 0);
          cv.resize(bgSmall, bgFull, new cv.Size(gray.cols, gray.rows), 0, 0, cv.INTER_LINEAR);

          cv.divide(gray, bgFull, norm, 255, cv.CV_8U);
          const bin = new cv.Mat();
          try {
            cv.adaptiveThreshold(
              norm,
              bin,
              255,
              cv.ADAPTIVE_THRESH_GAUSSIAN_C,
              cv.THRESH_BINARY,
              21,
              11
            );
            cv.cvtColor(bin, out, cv.COLOR_GRAY2RGBA);
          } finally {
            bin.delete();
          }
          return out;
        }

        // 'document' 모드: 종이는 희게, 그림자는 지우고, 글자·연필·도장 색은 남긴다.
        // 1) 채널별 배경(종이+그림자) 밝기로 나눈다. 큰 검은 상자나 사진이 하얗게 날아가지 않게 배경에 하한을 둔다.
        // 2) 잡음을 잰 뒤, 잡음이 많을 때만 약하게 고르고 선명화한다.
        // 3) 종이 잡음 높이만큼만 흰색으로 올린다. 흐린 연필 글씨는 그 아래에 남는다.
        const channels = new cv.MatVector();
        const cleaned = new cv.MatVector();
        const merged = new cv.Mat();
        let sharp = null;
        try {
          cv.split(rgb, channels);
          for (let c = 0; c < 3; c += 1) {
            const ch = channels.get(c);
            const chSmall = new cv.Mat();
            const chBg = new cv.Mat();
            const chNorm = new cv.Mat();
            try {
              cv.resize(ch, chSmall, new cv.Size(bwW, bwH), 0, 0, cv.INTER_AREA);
              cv.morphologyEx(chSmall, chSmall, cv.MORPH_CLOSE, kernel);
              cv.GaussianBlur(chSmall, chSmall, new cv.Size(9, 9), 0);
              const bright = Uint8Array.from(chSmall.data).sort()[Math.floor(chSmall.data.length * 0.9)];
              const floor = Math.round(bright * 0.3);
              for (let i = 0; i < chSmall.data.length; i += 1) if (chSmall.data[i] < floor) chSmall.data[i] = floor;
              cv.resize(chSmall, chBg, new cv.Size(ch.cols, ch.rows), 0, 0, cv.INTER_LINEAR);
              cv.divide(ch, chBg, chNorm, 255, cv.CV_8U);
              cleaned.push_back(chNorm);
            } finally {
              ch.delete();
              chSmall.delete();
              chBg.delete();
              chNorm.delete();
            }
          }
          cv.merge(cleaned, merged);
          const noise = paperNoise(merged);
          if (noise > 4) cv.GaussianBlur(merged, merged, new cv.Size(0, 0), Math.min(1.1, 0.45 + noise * 0.05), 0, cv.BORDER_REPLICATE);
          sharp = applyUnsharpMask(cv, merged, 0.6, 1.2);
          const white = 248 - Math.min(16, noise * 1.6);
          const black = 28;
          // 거듭제곱 곡선: 바탕은 희게 두고 흐린 연필·회색 글씨는 원본보다 진하게 한다. (이 OpenCV 빌드에는 LUT가 없다)
          const curve = new Uint8Array(256);
          for (let v = black + 1; v < 256; v += 1) curve[v] = Math.round(255 * Math.min(1, (v - black) / (white - black)) ** 1.6);
          const px = sharp.data;
          for (let i = 0; i < px.length; i += 1) px[i] = curve[px[i]];
          cv.cvtColor(sharp, out, cv.COLOR_RGB2RGBA);
        } finally {
          channels.delete();
          cleaned.delete();
          merged.delete();
          if (sharp) sharp.delete();
        }
        return out;
      } finally {
        kernel.delete();
      }
    } finally {
      rgb.delete();
      gray.delete();
      bgSmall.delete();
      bgFull.delete();
      norm.delete();
    }
  }

  /**
   * 실시간 카메라 프레임 간 모서리 추적기:
   * - 속도 적응 지수 이동 평균(EMA) + 미세 떨림 불감대(deadzone)
   * - 큰 변화(IoU 급감 / 점프)는 N프레임 연속 확인 후 전환 (히스테리시스, 1프레임 오탐 차단)
   * - 안정 시 'locked' 상태로 테두리 고정 (잠금 상태에서만 자동 촬영)
   * - 일시적 검출 실패 시 missLimit 프레임 동안 직전 좌표 유지 (깜빡임 방지)
   */
  class CornerTracker {
    constructor(options) {
      const opts = options || {};
      this.alphaSlow = opts.alphaSlow ?? 0.16;
      this.alphaMed = opts.alphaMed ?? 0.28;
      this.alphaFast = opts.alphaFast ?? 0.58;
      this.deadzoneRatio = opts.deadzoneRatio ?? 0.0055;
      this.lockDeadzoneRatio = opts.lockDeadzoneRatio ?? 0.013;
      this.lockBreakRatio = opts.lockBreakRatio ?? 0.028;
      this.lockBreakFrames = opts.lockBreakFrames ?? 2;
      this.jumpThresholdRatio = opts.jumpThresholdRatio ?? 0.11;
      this.jumpIouThreshold = opts.jumpIouThreshold ?? 0.72;
      this.switchConfirmFrames = opts.switchConfirmFrames ?? 3;
      this.stableThresholdRatio = opts.stableThresholdRatio ?? 0.015;
      this.stableFramesRequired = opts.stableFramesRequired ?? 7;
      this.missLimit = opts.missLimit ?? 6;
      this.reset();
    }

    reset() {
      this.current = null;
      this.stableCount = 0;
      this.seenCount = 0;
      this.missCount = 0;
      this.locked = false;
      this.lockBreakCount = 0;
      this.pendingCandidate = null;
      this.pendingCount = 0;
    }

    _cloneQuad(q) {
      return q ? q.map((p) => ({ x: p.x, y: p.y })) : null;
    }

    _quadDiffStats(a, b) {
      let maxShift = 0;
      let sumShift = 0;
      for (let i = 0; i < 4; i += 1) {
        const s = dist(a[i], b[i]);
        if (s > maxShift) maxShift = s;
        sumShift += s;
      }
      return { maxShift, meanShift: sumShift / 4 };
    }

    update(detectedCorners, frameW, frameH) {
      if (!detectedCorners || detectedCorners.length !== 4) {
        this.missCount += 1;
        this.pendingCandidate = null;
        this.pendingCount = 0;
        const effectiveMissLimit = this.seenCount <= 1 ? 1 : this.missLimit;
        if (this.missCount >= 3) {
          this.locked = false;
          this.stableCount = Math.max(0, this.stableCount - 2);
        }
        if (this.missCount >= effectiveMissLimit) {
          this.current = null;
          this.stableCount = 0;
          this.seenCount = 0;
          this.locked = false;
          this.lockBreakCount = 0;
        }
        return {
          corners: this.current,
          detected: false,
          stableCount: this.stableCount,
          isStable: this.locked,
          isLocked: this.locked,
          state: this.current ? (this.locked ? 'locked' : 'tracking') : 'searching',
          stableRatio: Math.min(1, this.stableCount / this.stableFramesRequired),
        };
      }

      this.missCount = 0;
      this.seenCount += 1;
      const diag = Math.max(1, Math.hypot(frameW, frameH));

      if (!this.current) {
        this.current = this._cloneQuad(detectedCorners);
        this.stableCount = 1;
        this.locked = false;
        this.lockBreakCount = 0;
        this.pendingCandidate = null;
        this.pendingCount = 0;
      } else {
        const { maxShift, meanShift } = this._quadDiffStats(this.current, detectedCorners);
        const shiftRatio = maxShift / diag;
        const meanRatio = meanShift / diag;
        const iou = quadIoU(this.current, detectedCorners);

        const isLargeJump = shiftRatio > this.jumpThresholdRatio || iou < this.jumpIouThreshold;
        if (isLargeJump) {
          // 히스테리시스: 큰 변화는 switchConfirmFrames 연속 확인 시에만 전환 (단발성 오탐 차단)
          if (this.pendingCandidate) {
            const pDiff = this._quadDiffStats(this.pendingCandidate, detectedCorners);
            if (pDiff.maxShift <= diag * 0.08) {
              this.pendingCount += 1;
              // 새 후보 평균화
              for (let i = 0; i < 4; i += 1) {
                this.pendingCandidate[i] = {
                  x: this.pendingCandidate[i].x * 0.5 + detectedCorners[i].x * 0.5,
                  y: this.pendingCandidate[i].y * 0.5 + detectedCorners[i].y * 0.5,
                };
              }
            } else {
              this.pendingCandidate = this._cloneQuad(detectedCorners);
              this.pendingCount = 1;
            }
          } else {
            this.pendingCandidate = this._cloneQuad(detectedCorners);
            this.pendingCount = 1;
          }

          if (this.pendingCount >= this.switchConfirmFrames) {
            this.current = this._cloneQuad(this.pendingCandidate);
            this.pendingCandidate = null;
            this.pendingCount = 0;
            this.locked = false;
            this.lockBreakCount = 0;
            this.stableCount = 1;
          } else {
            // 전환 확정 전에는 직전 사각형을 유지하되 잠금 안정도는 보수적으로 처리
            this.lockBreakCount += 1;
            if (this.lockBreakCount >= this.switchConfirmFrames) {
              this.locked = false;
              this.stableCount = 0;
            }
          }
        } else {
          this.pendingCandidate = null;
          this.pendingCount = 0;

          if (this.locked) {
            // 잠금 상태: 미세 흔들림은 완전 고정, 확실한 이동이 연속 발생하면 잠금 해제
            if (shiftRatio < this.lockDeadzoneRatio && meanRatio < this.lockDeadzoneRatio * 0.72) {
              this.lockBreakCount = 0;
              // 아주 느린 미세 드리프트 보정(눈에 띄지 않는 수준)
              if (meanRatio > this.deadzoneRatio) {
                const tinyAlpha = 0.04;
                for (let i = 0; i < 4; i += 1) {
                  this.current[i] = {
                    x: this.current[i].x * (1 - tinyAlpha) + detectedCorners[i].x * tinyAlpha,
                    y: this.current[i].y * (1 - tinyAlpha) + detectedCorners[i].y * tinyAlpha,
                  };
                }
              }
              this.stableCount = Math.min(this.stableFramesRequired + 4, this.stableCount + 1);
            } else if (shiftRatio >= this.lockBreakRatio || iou < 0.86) {
              this.lockBreakCount += 1;
              if (this.lockBreakCount >= this.lockBreakFrames) {
                this.locked = false;
                this.lockBreakCount = 0;
                this.stableCount = 0;
                for (let i = 0; i < 4; i += 1) {
                  this.current[i] = {
                    x: this.current[i].x * (1 - this.alphaFast) + detectedCorners[i].x * this.alphaFast,
                    y: this.current[i].y * (1 - this.alphaFast) + detectedCorners[i].y * this.alphaFast,
                  };
                }
              }
            } else {
              // 중간 미세 변화: 잠금은 유지하되 천천히 따라감
              this.lockBreakCount = 0;
              const gentle = 0.08;
              for (let i = 0; i < 4; i += 1) {
                this.current[i] = {
                  x: this.current[i].x * (1 - gentle) + detectedCorners[i].x * gentle,
                  y: this.current[i].y * (1 - gentle) + detectedCorners[i].y * gentle,
                };
              }
            }
          } else {
            // 추적(tracking) 상태: 속도 적응 EMA + 불감대
            if (shiftRatio < this.deadzoneRatio && meanRatio < this.deadzoneRatio * 0.75) {
              // 불감대 내부: 아주 약한 보정으로 떨림 차단
              const dzAlpha = 0.05;
              for (let i = 0; i < 4; i += 1) {
                this.current[i] = {
                  x: this.current[i].x * (1 - dzAlpha) + detectedCorners[i].x * dzAlpha,
                  y: this.current[i].y * (1 - dzAlpha) + detectedCorners[i].y * dzAlpha,
                };
              }
            } else {
              let alpha = this.alphaSlow;
              if (shiftRatio > 0.032) alpha = this.alphaFast;
              else if (shiftRatio > 0.014) alpha = this.alphaMed;
              for (let i = 0; i < 4; i += 1) {
                this.current[i] = {
                  x: this.current[i].x * (1 - alpha) + detectedCorners[i].x * alpha,
                  y: this.current[i].y * (1 - alpha) + detectedCorners[i].y * alpha,
                };
              }
            }

            if (shiftRatio < this.stableThresholdRatio && meanRatio < this.stableThresholdRatio * 0.7) {
              this.stableCount += 1;
              if (this.stableCount >= this.stableFramesRequired) {
                this.locked = true;
                this.lockBreakCount = 0;
              }
            } else if (shiftRatio < this.stableThresholdRatio * 1.8) {
              this.stableCount = Math.max(0, this.stableCount - 1);
            } else {
              this.stableCount = 0;
            }
          }
        }
      }

      return {
        corners: this.current,
        detected: true,
        stableCount: this.stableCount,
        isStable: this.locked,
        isLocked: this.locked,
        state: this.locked ? 'locked' : 'tracking',
        stableRatio: Math.min(1, this.stableCount / this.stableFramesRequired),
      };
    }
  }

  /**
   * v10 시간 기준 추적기 (ML 검출용).
   * 검출 주기(기기 속도)에 상관없이 같은 시간 안에 잠기도록 프레임 수 대신 ms로 판정한다.
   * - 잠금: 최근 stableMs 동안의 검출이 모두 stableSpread 안에 모이면 잠금
   * - 잠금 해제: stableMs 동안 lockBreak를 넘는 이동이 lockBreakMs 넘게 이어질 때만 해제 (깜빡임 방지)
   * - 테두리는 잠금 중에도 문서를 따라간다 (손 떨림에 테두리가 종이에서 벗어나지 않게)
   * now(ms)를 주지 않으면 호출 1회를 100ms로 본다 (Node 재생 시험용).
   */
  class TimedCornerTracker {
    constructor(options) {
      const opts = options || {};
      this.stableMs = opts.stableMs ?? 350;
      this.stableSpread = opts.stableSpread ?? 0.02;
      this.lockBreak = opts.lockBreak ?? 0.04;
      this.lockBreakMs = opts.lockBreakMs ?? 350;
      this.missHoldMs = opts.missHoldMs ?? 700;
      this.tauFast = opts.tauFast ?? 70;
      this.tauSlow = opts.tauSlow ?? 260;
      this.quietRatio = opts.quietRatio ?? 0.006;
      this.hopRatio = opts.hopRatio ?? 0.03;
      this.jumpThresholdRatio = opts.jumpThresholdRatio ?? 0.11;
      this.jumpIouThreshold = opts.jumpIouThreshold ?? 0.72;
      this.switchMs = opts.switchMs ?? 220;
      this.stableFramesRequired = 5; // 진단 표시용 눈금
      this._virtualT = 0;
      this.reset();
    }

    reset() {
      this.current = null;
      this.history = [];
      this.stableCount = 0;
      this.seenCount = 0;
      this.locked = false;
      this.missSince = null;
      this.breakSince = null;
      this.pending = null;
      this.hopSince = null;
      this.lastT = null;
    }

    _shift(a, b) {
      let m = 0;
      for (let i = 0; i < 4; i += 1) m = Math.max(m, dist(a[i], b[i]));
      return m;
    }

    _result(detected, ratio) {
      this.stableCount = Math.round(ratio * this.stableFramesRequired);
      return {
        corners: this.current,
        detected,
        stableCount: this.stableCount,
        isStable: this.locked,
        isLocked: this.locked,
        state: this.current ? (this.locked ? 'locked' : 'tracking') : 'searching',
        stableRatio: ratio,
      };
    }

    update(detectedCorners, frameW, frameH, now) {
      const t = typeof now === 'number' ? now : (this._virtualT += 100);
      if (!detectedCorners || detectedCorners.length !== 4) {
        this.pending = null;
        if (!this.current) return this._result(false, 0);
        this.missSince ??= t;
        const gone = t - this.missSince;
        if (this.seenCount <= 1 || gone >= this.missHoldMs) {
          this.reset();
          return this._result(false, 0);
        }
        if (gone >= this.missHoldMs * 0.6) {
          this.locked = false;
          this.history = [];
        }
        return this._result(false, this.locked ? 1 : 0);
      }

      this.missSince = null;
      this.seenCount += 1;
      const diag = Math.max(1, Math.hypot(frameW, frameH));
      const det = detectedCorners.map((p) => ({ x: p.x, y: p.y }));

      if (!this.current) {
        this.current = det;
        this.history = [{ t, q: det }];
        this.lastT = t;
        return this._result(true, 0);
      }

      const dev = this._shift(this.current, det) / diag;
      if (dev > this.jumpThresholdRatio || quadIoU(this.current, det) < this.jumpIouThreshold) {
        // 전혀 다른 사각형: switchMs 동안 같은 자리에 계속 나올 때만 갈아탄다 (단발 오검출 차단)
        if (this.pending && this._shift(this.pending.q, det) <= diag * 0.08) {
          this.pending.q = det;
          this.pending.n += 1;
          if (this.pending.n >= 2 && t - this.pending.since >= this.switchMs) {
            this.current = det;
            this.history = [{ t, q: det }];
            this.locked = false;
            this.breakSince = null;
            this.pending = null;
            this.lastT = t;
          }
        } else {
          this.pending = { q: det, since: t, n: 1 };
        }
        return this._result(true, this.locked ? 1 : 0);
      }
      this.pending = null;

      const dt = Math.max(1, Math.min(400, t - (this.lastT ?? t - 100)));
      this.lastT = t;
      // 중간 크기 튐(겹친 종이에서 후보가 번갈아 나오는 경우)은 switchMs 동안 이어질 때만 빠르게 따라간다.
      if (dev > this.hopRatio) this.hopSince ??= t;
      else this.hopSince = null;
      const calm = dev < this.quietRatio || (this.hopSince !== null && t - this.hopSince < this.switchMs);
      const alpha = 1 - Math.exp(-dt / (calm ? this.tauSlow : this.tauFast));
      for (let i = 0; i < 4; i += 1) {
        this.current[i] = {
          x: this.current[i].x + (det[i].x - this.current[i].x) * alpha,
          y: this.current[i].y + (det[i].y - this.current[i].y) * alpha,
        };
      }

      // 최신 검출에서 거꾸로 가며 stableSpread 안에 머문 시간을 잰다.
      this.history.push({ t, q: det });
      while (this.history.length > 40 || t - this.history[0].t > 1500) this.history.shift();
      let stableSince = t;
      let samples = 1;
      for (let i = this.history.length - 2; i >= 0; i -= 1) {
        if (this._shift(this.history[i].q, det) > diag * this.stableSpread) break;
        stableSince = this.history[i].t;
        samples += 1;
      }
      const ratio = samples >= 3 ? Math.min(1, (t - stableSince) / this.stableMs) : Math.min(0.6, (t - stableSince) / this.stableMs);

      if (this.locked) {
        // 테두리가 문서를 따라가므로 dev가 아니라 최근 stableMs 동안 움직인 거리로 해제를 판정한다.
        let moved = 0;
        for (let i = this.history.length - 2; i >= 0 && t - this.history[i].t <= this.stableMs; i -= 1) {
          moved = Math.max(moved, this._shift(this.history[i].q, det));
        }
        if (moved > diag * this.lockBreak) {
          this.breakSince ??= t;
          if (t - this.breakSince >= this.lockBreakMs) {
            this.locked = false;
            this.breakSince = null;
          }
        } else {
          this.breakSince = null;
        }
      } else if (ratio >= 1) {
        this.locked = true;
        this.breakSince = null;
      }
      return this._result(true, this.locked ? 1 : ratio);
    }
  }

  /**
   * v5 ML 코너 검출 결과 검증 게이트.
   * corners: 입력 영역(w×h) 좌표의 [TL, TR, BR, BL], prob: P(문서 있음).
   * 반환: { ok, reason, clippedCorners } — reason: 'low_prob' | 'shape' | 'area' | 'clipped' | null
   * - 'clipped': 2개 이상 모서리가 화면 가장자리에 붙음 (모니터·화면 밖으로 나간 문서)
   * - ok=true여도 clippedCorners=1이면 문서 일부가 화면 밖일 수 있다(자동 촬영 보류용).
   */
  function analyzeMlQuad(corners, w, h, prob, options) {
    const opts = options || {};
    const minProb = opts.minProb ?? 0.7;
    const edgeRatio = opts.edgeRatio ?? 0.015;
    if (!corners || corners.length !== 4) return { ok: false, reason: 'shape', clippedCorners: 0 };
    if (!(prob >= minProb)) return { ok: false, reason: 'low_prob', clippedCorners: 0 };

    const mx = Math.max(2, w * edgeRatio);
    const my = Math.max(2, h * edgeRatio);
    const onL = (p) => p.x <= mx;
    const onR = (p) => p.x >= w - 1 - mx;
    const onT = (p) => p.y <= my;
    const onB = (p) => p.y >= h - 1 - my;
    let clippedCorners = 0;
    for (const p of corners) if (onL(p) || onR(p) || onT(p) || onB(p)) clippedCorners += 1;

    // 볼록성: 네 꼭짓점에서 외적 부호가 같아야 한다.
    let sign = 0;
    for (let i = 0; i < 4; i += 1) {
      const a = corners[i];
      const b = corners[(i + 1) % 4];
      const c = corners[(i + 2) % 4];
      const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
      const s = cross > 0 ? 1 : cross < 0 ? -1 : 0;
      if (s === 0) return { ok: false, reason: 'shape', clippedCorners };
      if (sign === 0) sign = s;
      else if (s !== sign) return { ok: false, reason: 'shape', clippedCorners };
    }
    for (let i = 0; i < 4; i += 1) {
      const prev = corners[(i + 3) % 4];
      const curr = corners[i];
      const next = corners[(i + 1) % 4];
      const v1x = prev.x - curr.x;
      const v1y = prev.y - curr.y;
      const v2x = next.x - curr.x;
      const v2y = next.y - curr.y;
      const l1 = Math.hypot(v1x, v1y);
      const l2 = Math.hypot(v2x, v2y);
      if (l1 < 8 || l2 < 8) return { ok: false, reason: 'shape', clippedCorners };
      const cos = (v1x * v2x + v1y * v2y) / (l1 * l2);
      const ang = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
      if (ang < 50 || ang > 130) return { ok: false, reason: 'shape', clippedCorners };
    }
    const wTop = dist(corners[0], corners[1]);
    const wBot = dist(corners[3], corners[2]);
    const hL = dist(corners[0], corners[3]);
    const hR = dist(corners[1], corners[2]);
    if (Math.min(wTop, wBot) / Math.max(wTop, wBot) < 0.5) return { ok: false, reason: 'shape', clippedCorners };
    if (Math.min(hL, hR) / Math.max(hL, hR) < 0.5) return { ok: false, reason: 'shape', clippedCorners };
    const avgW = (wTop + wBot) / 2;
    const avgH = (hL + hR) / 2;
    if (Math.max(avgW, avgH) / Math.max(1, Math.min(avgW, avgH)) > 2.8) {
      return { ok: false, reason: 'shape', clippedCorners };
    }

    const areaRatio = quadArea(corners) / (w * h);
    if (areaRatio < 0.1 || areaRatio > 0.92) return { ok: false, reason: 'area', clippedCorners };
    if (clippedCorners >= 2) return { ok: false, reason: 'clipped', clippedCorners };
    return { ok: true, reason: null, clippedCorners };
  }

  // DocAligner 공식 구현과 같이 0.30 이상인 가장 큰 윤곽의 무게중심을 사용한다.
  function decodeDocAlignerHeatmap(cv, heatmap, w, h) {
    const size = 128;
    const area = size * size;
    const raw = new cv.Mat(size, size, cv.CV_32FC1);
    const resized = new cv.Mat();
    const mask = new cv.Mat(h, w, cv.CV_8UC1);
    try {
      const corners = [];
      for (let i = 0; i < 4; i += 1) {
        raw.data32F.set(heatmap.subarray(i * area, (i + 1) * area));
        cv.resize(raw, resized, new cv.Size(w, h), 0, 0, cv.INTER_LINEAR);
        const values = resized.data32F;
        const pixels = mask.data;
        for (let j = 0; j < values.length; j += 1) pixels[j] = values[j] >= 0.30 ? 255 : 0;
        const contours = new cv.MatVector();
        const hierarchy = new cv.Mat();
        let bestArea = 0;
        let bestPoint = null;
        try {
          cv.findContours(mask, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
          for (let j = 0; j < contours.size(); j += 1) {
            const contour = contours.get(j);
            try {
              const moments = cv.moments(contour, false);
              if (moments.m00 > bestArea) {
                bestArea = moments.m00;
                bestPoint = { x: moments.m10 / bestArea, y: moments.m01 / bestArea };
              }
            } finally {
              contour.delete();
            }
          }
        } finally {
          contours.delete();
          hierarchy.delete();
        }
        if (!bestPoint) return null;
        corners.push(bestPoint);
      }
      return corners;
    } finally {
      raw.delete();
      resized.delete();
      mask.delete();
    }
  }

  function combineMlQuads(primary, secondary, w, h, lowContrast) {
    if (quadIoU(primary, secondary) < 0.85) return primary;
    // 대비가 뚜렷한 장면에서는 작은 후보 차이로 검증된 윤곽을 움직이지 않는다.
    const maxShift = Math.max(...primary.map((p, i) => dist(p, secondary[i])));
    if (!lowContrast && maxShift < Math.hypot(w, h) * 0.02) return primary;
    return primary.map((p, i) => ({
      x: (p.x + secondary[i].x) / 2,
      y: (p.y + secondary[i].y) / 2,
    }));
  }

  function validateMlOnFrame(cv, mat, local, prob, frame) {
    const { srcW, srcH, scale } = frame;
    const gate = analyzeMlQuad(local, srcW, srcH, prob);
    if (!gate.ok) return { local: null, gate, paper: null };
    const scaled = local.map((p) => ({ x: p.x * scale, y: p.y * scale }));
    const paper = scoreMlPaperOnMat(cv, mat, scaled, prob, gate.clippedCorners);
    if (paper.score < ML_PAPER_MIN && !paper.lowContrast) {
      return { local: null, gate: { ...gate, ok: false, reason: gate.clippedCorners ? 'clipped' : 'not_paper' }, paper };
    }
    if (paper.lowContrast || paper.score < 0.80) {
      const refined = refineMlTopSheet(cv, mat, scaled).map((p) => ({ x: p.x / scale, y: p.y / scale }));
      if (analyzeMlQuad(refined, srcW, srcH, prob).ok) local = refined;
    }
    return { local, gate, paper };
  }

  function finishMlFrame(cv, mat, coords, prob, heatmap, frame) {
    const { srcW, srcH, scale } = frame;
    const local = coords?.length === 8
      ? [0, 1, 2, 3].map((i) => ({ x: coords[i * 2] * srcW, y: coords[i * 2 + 1] * srcH }))
      : null;
    const primary = validateMlOnFrame(cv, mat, local, prob, frame);
    if (!heatmap) return primary;
    try {
      // 종이 점수는 밝은 책상 위 흰 종이를 자주 버린다. 그때 보조 모델도 같은 문서를 찾으면 보조 모델 모서리를 쓴다.
      if (!primary.local) {
        if (primary.gate.reason !== 'not_paper' || prob < 0.9) return primary;
        const found = decodeDocAlignerHeatmap(cv, heatmap, mat.cols, mat.rows);
        if (!found) return primary;
        const candidate = found.map((p) => ({ x: p.x / scale, y: p.y / scale }));
        const gate = analyzeMlQuad(candidate, srcW, srcH, prob);
        if (!gate.ok || quadIoU(local, candidate) < 0.6) return primary;
        return { ...primary, local: candidate, gate };
      }
      const corners = decodeDocAlignerHeatmap(cv, heatmap, mat.cols, mat.rows);
      if (!corners) return primary;
      const candidate = corners.map((p) => ({ x: p.x / scale, y: p.y / scale }));
      const secondary = validateMlOnFrame(cv, mat, candidate, 1, frame);
      if (!secondary.local) return primary;
      const blended = combineMlQuads(primary.local, secondary.local, srcW, srcH, primary.paper.lowContrast);
      if (blended === primary.local) return primary;
      const gate = analyzeMlQuad(blended, srcW, srcH, prob);
      if (gate.ok) return { ...primary, local: blended, gate };
    } catch (_) {
      // 보조 모델 후처리를 못해도 검증된 주 모델 결과는 유지한다.
    }
    return primary;
  }

  // ===== 시험판: 촬영 뒤 분할 모델 결과로 모서리를 안쪽으로만 바로잡는다 =====
  const REFINE_MIN_MOVE = 0.008; // 화면 대각선 대비. 이보다 작은 차이는 그대로 둔다
  const REFINE_MAX_MOVE = 0.03; // 이보다 크게 다르면 확신하지 않는다
  const REFINE_MAX_ANGLE = 5; // 도

  // 마스크(0/255)의 가장 큰 영역을 네 직선으로 맞춰 사각형을 만든다.
  function quadFromMask(cv, mask, width, height) {
    const src = new cv.Mat(height, width, cv.CV_8UC1);
    src.data.set(mask);
    const contours = new cv.MatVector();
    const hierarchy = new cv.Mat();
    const hull = new cv.Mat();
    const approx = new cv.Mat();
    try {
      cv.findContours(src, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_NONE);
      let best = -1;
      let bestArea = 0;
      for (let i = 0; i < contours.size(); i += 1) {
        const contour = contours.get(i);
        const area = cv.contourArea(contour);
        contour.delete();
        if (area > bestArea) {
          bestArea = area;
          best = i;
        }
      }
      if (best < 0) return null;
      const contour = contours.get(best);
      const points = [];
      for (let i = 0; i < contour.rows; i += 1) points.push({ x: contour.data32S[i * 2], y: contour.data32S[i * 2 + 1] });
      cv.convexHull(contour, hull);
      contour.delete();
      const perimeter = cv.arcLength(hull, true);
      let four = null;
      for (let e = 0.005; e <= 0.1 && !four; e += 0.0025) {
        cv.approxPolyDP(hull, approx, e * perimeter, true);
        if (approx.rows === 4) {
          four = [0, 1, 2, 3].map((i) => ({ x: approx.data32S[i * 2], y: approx.data32S[i * 2 + 1] }));
        } else if (approx.rows < 4) break;
      }
      const rough = four && orderCorners(four);
      if (!rough) return null;
      const lines = rough.map((a, i) => fitEdgeLine(points, a, rough[(i + 1) % 4]));
      const corners = lines.map((line, i) => intersectDirected(lines[(i + 3) % 4], line));
      return corners.some((p) => !p) ? null : corners;
    } finally {
      src.delete();
      contours.delete();
      hierarchy.delete();
      hull.delete();
      approx.delete();
    }
  }

  // a→b 변 근처의 윤곽점에 직선을 맞춘다(멀리 벗어난 점은 가중치를 낮춘다).
  function fitEdgeLine(points, a, b) {
    const len = Math.max(1, dist(a, b));
    let dx = (b.x - a.x) / len;
    let dy = (b.y - a.y) / len;
    const near = points.filter((p) => {
      const t = (p.x - a.x) * dx + (p.y - a.y) * dy;
      const n = Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx);
      return t > 0.08 * len && t < 0.92 * len && n < 0.04 * len + 3;
    });
    if (near.length < 10) return { x: a.x, y: a.y, dx, dy };
    let cx = 0;
    let cy = 0;
    let weights = near.map(() => 1);
    for (let pass = 0; pass < 4; pass += 1) {
      let sum = 0;
      cx = 0;
      cy = 0;
      near.forEach((p, i) => {
        sum += weights[i];
        cx += p.x * weights[i];
        cy += p.y * weights[i];
      });
      cx /= sum;
      cy /= sum;
      let sxx = 0;
      let syy = 0;
      let sxy = 0;
      near.forEach((p, i) => {
        sxx += weights[i] * (p.x - cx) ** 2;
        syy += weights[i] * (p.y - cy) ** 2;
        sxy += weights[i] * (p.x - cx) * (p.y - cy);
      });
      const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
      dx = Math.cos(angle);
      dy = Math.sin(angle);
      weights = near.map((p) => 1 / Math.max(1, Math.abs((p.x - cx) * dy - (p.y - cy) * dx) / 1.3));
    }
    if (dx * (b.x - a.x) + dy * (b.y - a.y) < 0) {
      dx = -dx;
      dy = -dy;
    }
    return { x: cx, y: cy, dx, dy };
  }

  function intersectDirected(l1, l2) {
    const den = l1.dx * l2.dy - l1.dy * l2.dx;
    if (Math.abs(den) < 1e-6) return null;
    const t = ((l2.x - l1.x) * l2.dy - (l2.y - l1.y) * l2.dx) / den;
    return { x: l1.x + t * l1.dx, y: l1.y + t * l1.dy };
  }

  // 후보 마스크 중 현재 사각형과 넓이가 비슷하고 점수가 가장 높은 것을 고른다.
  function pickRefineQuad(cv, masks, scores, width, height, current) {
    const base = quadArea(current);
    let best = null;
    masks.forEach((mask, i) => {
      const quad = quadFromMask(cv, mask, width, height);
      if (!quad) return;
      const ratio = quadArea(quad) / base;
      if (ratio < 0.6 || ratio > 1.35) return;
      if (!best || scores[i] > best.score) best = { quad, score: scores[i] };
    });
    return best && best.quad;
  }

  /**
   * 변마다 분할 결과가 "안쪽으로" 0.8~3% 들어가고 각도가 5도 이내일 때만 바꾼다.
   * 반환: 새 모서리, 바꿀 변이 없으면 null.
   */
  function refineCorners(current, candidate, diagonal) {
    if (!current || !candidate) return null;
    const center = current.reduce((s, p) => ({ x: s.x + p.x / 4, y: s.y + p.y / 4 }), { x: 0, y: 0 });
    const line = (q, i) => {
      const a = q[i];
      const b = q[(i + 1) % 4];
      const len = Math.max(1, dist(a, b));
      return { x: a.x, y: a.y, dx: (b.x - a.x) / len, dy: (b.y - a.y) / len, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
    };
    let changed = 0;
    const lines = [0, 1, 2, 3].map((i) => {
      const old = line(current, i);
      const next = line(candidate, i);
      let nx = old.dy;
      let ny = -old.dx;
      if (nx * (center.x - old.mx) + ny * (center.y - old.my) > 0) {
        nx = -nx;
        ny = -ny;
      }
      const move = ((next.mx - old.mx) * nx + (next.my - old.my) * ny) / diagonal; // 바깥이 +
      const turn = Math.abs(Math.atan2(old.dx * next.dy - old.dy * next.dx, old.dx * next.dx + old.dy * next.dy)) * 180 / Math.PI;
      if (move < -REFINE_MIN_MOVE && move > -REFINE_MAX_MOVE && turn <= REFINE_MAX_ANGLE) {
        changed += 1;
        return next;
      }
      return old;
    });
    if (!changed) return null;
    const corners = lines.map((l, i) => intersectDirected(lines[(i + 3) % 4], l));
    return corners.some((p) => !p) ? null : corners;
  }

  function jpegFromCanvas(canvas, quality) {
    if (typeof canvas.convertToBlob === 'function') return canvas.convertToBlob({ type: 'image/jpeg', quality });
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('JPEG 변환 실패'));
      }, 'image/jpeg', quality);
    });
  }

  async function renderScan(cv, source, corners, mode, options, makeCanvas) {
    const { maxOutputDim, jpegQuality, rawQuality, splitBook } = options;
    let output = source;
    if (cv) {
      const pixels = source.getContext('2d').getImageData(0, 0, source.width, source.height);
      const src = cv.matFromImageData(pixels);
      let warped;
      let enhanced;
      try {
        warped = warpFromMat(cv, src, corners, { maxOutputDim });
        enhanced = enhanceMat(cv, warped, mode);
        output = makeCanvas(enhanced.cols, enhanced.rows);
        const data = new ImageData(new Uint8ClampedArray(enhanced.data), enhanced.cols, enhanced.rows);
        output.getContext('2d').putImageData(data, 0, 0);
      } finally {
        src.delete();
        if (warped) warped.delete();
        if (enhanced) enhanced.delete();
      }
    } else if (Math.max(source.width, source.height) > maxOutputDim) {
      const scale = maxOutputDim / Math.max(source.width, source.height);
      output = makeCanvas(Math.round(source.width * scale), Math.round(source.height * scale));
      output.getContext('2d').drawImage(source, 0, 0, output.width, output.height);
    }
    const encodePage = async (canvas) => ({
      blob: await jpegFromCanvas(canvas, jpegQuality), width: canvas.width, height: canvas.height,
    });
    const sources = [output];
    if (splitBook) {
      const w = output.width;
      const h = output.height;
      const mid = Math.floor(w / 2);
      const trim = Math.max(2, Math.round(w * 0.005));
      const rightX = Math.max(0, Math.min(w - 100, mid + trim));
      sources.splice(0, 1, ...[[0, Math.max(100, mid - trim)], [rightX, w - rightX]].map(([x, width]) => {
        const page = makeCanvas(width, h);
        page.getContext('2d').drawImage(output, x, 0, width, h, 0, 0, width, h);
        return page;
      }));
    }
    try {
      const rawBlob = rawQuality ? await jpegFromCanvas(source, rawQuality) : null;
      return { rawBlob, pages: await Promise.all(sources.map(encodePage)) };
    } finally {
      for (const canvas of new Set([output, ...sources])) {
        if (canvas !== source) canvas.width = canvas.height = 0;
      }
    }
  }

  // v11 연속 자동 촬영용 페이지 지문·정지·전환 판정 (64×64 고역 통과 상관 + 8×8 블록 움직임)
  const PAGE_SIG_SIZE = 64;
  const PAGE_BLOCK_GRID = 8;
  const COLOR_MOVE_MAX = 40; // 64×64칸 가운데 이만큼 넘게 움직이면 손이 지나가는 것으로 본다

  function boxBlurSeparable(src, size, radius) {
    const tmp = new Float32Array(size * size);
    const out = new Float32Array(size * size);
    for (let y = 0; y < size; y += 1) {
      const row = y * size;
      for (let x = 0; x < size; x += 1) {
        const x0 = x - radius < 0 ? 0 : x - radius;
        const x1 = x + radius >= size ? size - 1 : x + radius;
        let sum = 0;
        for (let k = x0; k <= x1; k += 1) sum += src[row + k];
        tmp[row + x] = sum / (x1 - x0 + 1);
      }
    }
    for (let x = 0; x < size; x += 1) {
      for (let y = 0; y < size; y += 1) {
        const y0 = y - radius < 0 ? 0 : y - radius;
        const y1 = y + radius >= size ? size - 1 : y + radius;
        let sum = 0;
        for (let k = y0; k <= y1; k += 1) sum += tmp[k * size + x];
        out[y * size + x] = sum / (y1 - y0 + 1);
      }
    }
    return out;
  }

  function buildPageSignature(lum, size, corners) {
    const n = size || PAGE_SIG_SIZE;
    const blurred = boxBlurSeparable(lum, n, 3);
    const hp = new Float32Array(n * n);
    for (let i = 0; i < hp.length; i += 1) hp[i] = lum[i] - blurred[i];

    let normSq = 0;
    for (let y = 2; y < n - 2; y += 1) {
      const row = y * n;
      for (let x = 2; x < n - 2; x += 1) {
        const v = hp[row + x];
        normSq += v * v;
      }
    }

    return {
      size: n,
      corners: corners ? corners.map((p) => ({ x: p.x, y: p.y })) : null,
      lum,
      blurred,
      hp,
      hpNorm: Math.sqrt(normSq),
    };
  }

  // v12 페이지 내용 비교: 문서를 320×448로 펴서 글자·선·표시의 위치를 작은 칸마다 비교한다.
  const INK_W = 480;
  const INK_H = 672;
  const INK_BLOCK = 32;
  const PAGE_MIN_CHANGED = 6;
  const LAYOUT_DIFFERENT = 0.3; // 실제 영상: 같은 장 0.40 이상, 다른 장 0.12 이하
  const LINE_RUN = 60;
  const CORR = 0.65;

  // 단위 사각형 (u,v) → 사각형 q(TL,TR,BR,BL) 원근 변환
  function unitToQuad(q) {
    const [p0, p1, p2, p3] = q;
    const sx = p0.x - p1.x + p2.x - p3.x;
    const sy = p0.y - p1.y + p2.y - p3.y;
    const dx1 = p1.x - p2.x;
    const dx2 = p3.x - p2.x;
    const dy1 = p1.y - p2.y;
    const dy2 = p3.y - p2.y;
    const den = dx1 * dy2 - dx2 * dy1 || 1e-9;
    const g = (sx * dy2 - dx2 * sy) / den;
    const h = (dx1 * sy - sx * dy1) / den;
    const a = p1.x - p0.x + g * p1.x;
    const b = p3.x - p0.x + h * p3.x;
    const d = p1.y - p0.y + g * p1.y;
    const e = p3.y - p0.y + h * p3.y;
    return (u, v) => {
      const z = g * u + h * v + 1;
      return { x: (a * u + b * v + p0.x) / z, y: (d * u + e * v + p0.y) / z };
    };
  }

  function sampleLum(rgba, w, h, x, y) {
    const sx = Math.max(0, Math.min(w - 1, x));
    const sy = Math.max(0, Math.min(h - 1, y));
    const x0 = sx | 0;
    const y0 = sy | 0;
    const x1 = x0 < w - 1 ? x0 + 1 : x0;
    const y1 = y0 < h - 1 ? y0 + 1 : y0;
    const fx = sx - x0;
    const fy = sy - y0;
    const at = (px, py) => {
      const i = (py * w + px) * 4;
      return 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
    };
    return (at(x0, y0) * (1 - fx) + at(x1, y0) * fx) * (1 - fy) + (at(x0, y1) * (1 - fx) + at(x1, y1) * fx) * fy;
  }

  // 주변 평균보다 뚜렷하게 어두운 점(글자·선·표시). 그림자와 조명 변화는 평균과 함께 빠진다.
  function buildInkMap(lum) {
    const sum = new Float64Array((INK_W + 1) * (INK_H + 1));
    for (let y = 0; y < INK_H; y += 1) {
      let row = 0;
      for (let x = 0; x < INK_W; x += 1) {
        row += lum[y * INK_W + x];
        sum[(y + 1) * (INK_W + 1) + x + 1] = sum[y * (INK_W + 1) + x + 1] + row;
      }
    }
    const r = 12;
    const ink = new Uint8Array(INK_W * INK_H);
    const tone = new Int16Array(INK_W * INK_H); // 주변 평균 대비 밝기 (획 모양 비교용)
    for (let y = 0; y < INK_H; y += 1) {
      const y0 = Math.max(0, y - r);
      const y1 = Math.min(INK_H, y + r + 1);
      for (let x = 0; x < INK_W; x += 1) {
        const x0 = Math.max(0, x - r);
        const x1 = Math.min(INK_W, x + r + 1);
        const mean = (sum[y1 * (INK_W + 1) + x1] - sum[y0 * (INK_W + 1) + x1]
          - sum[y1 * (INK_W + 1) + x0] + sum[y0 * (INK_W + 1) + x0]) / ((x1 - x0) * (y1 - y0));
        const v = lum[y * INK_W + x];
        tone[y * INK_W + x] = Math.round(v - mean);
        if (v >= mean - Math.max(14, mean * 0.09)) continue;
        // 획의 진한 가운데만 남긴다. 흐린 번짐까지 넣으면 글자가 뭉쳐 다른 숫자도 겹친다.
        let low = v;
        let high = v;
        for (let yy = Math.max(0, y - 3); yy <= Math.min(INK_H - 1, y + 3); yy += 1) {
          for (let xx = Math.max(0, x - 3); xx <= Math.min(INK_W - 1, x + 3); xx += 1) {
            const n = lum[yy * INK_W + xx];
            if (n < low) low = n;
            if (n > high) high = n;
          }
        }
        if (v <= low + (high - low) * 0.4) ink[y * INK_W + x] = 1;
      }
    }
    // 긴 직선(표 틀)은 뺀다. 남겨 두면 숫자 몇 개만 다른 장이 같은 장처럼 보인다.
    const line = new Uint8Array(INK_W * INK_H);
    const markRuns = (count, length, index) => {
      for (let i = 0; i < count; i += 1) {
        let start = 0;
        for (let j = 0; j <= length; j += 1) {
          // 선이 1px 비껴 가도 이어진 것으로 본다.
          if (j < length && (ink[index(i, j)] || (i > 0 && ink[index(i - 1, j)]) || (i < count - 1 && ink[index(i + 1, j)]))) continue;
          if (j - start >= LINE_RUN) for (let k = start; k < j; k += 1) line[index(i, k)] = 1;
          start = j + 1;
        }
      }
    };
    markRuns(INK_H, INK_W, (y, x) => y * INK_W + x);
    markRuns(INK_W, INK_H, (x, y) => y * INK_W + x);
    for (let i = 0; i < ink.length; i += 1) if (line[i]) ink[i] = 0;
    const near = new Uint8Array(INK_W * INK_H);
    for (let y = 1; y < INK_H - 1; y += 1) {
      for (let x = 1; x < INK_W - 1; x += 1) {
        if (!ink[y * INK_W + x]) continue;
        for (let dy = -1; dy <= 1; dy += 1) near.fill(1, (y + dy) * INK_W + x - 1, (y + dy) * INK_W + x + 2);
      }
    }
    // 획 위치의 1px 안팎 어긋남을 견디도록 밝기 모양은 3×3 평균으로 비교한다.
    const soft = new Int16Array(INK_W * INK_H);
    for (let y = 1; y < INK_H - 1; y += 1) {
      for (let x = 1; x < INK_W - 1; x += 1) {
        const i = y * INK_W + x;
        soft[i] = Math.round((tone[i - INK_W - 1] + tone[i - INK_W] + tone[i - INK_W + 1] + tone[i - 1] + tone[i]
          + tone[i + 1] + tone[i + INK_W - 1] + tone[i + INK_W] + tone[i + INK_W + 1]) / 9);
      }
    }
    return { ink, near, tone: soft };
  }

  // 두 장의 잉크 지도를 칸마다 가장 잘 맞는 위치(±12px)에서 비교한다. 모서리 오차는 칸별 이동으로 흡수한다.
  function comparePageInk(a, b) {
    const R = 12;
    let changed = 0;
    let inked = 0;
    for (let by = R; by + INK_BLOCK <= INK_H - R; by += INK_BLOCK) {
      for (let bx = R; bx + INK_BLOCK <= INK_W - R; bx += INK_BLOCK) {
        const mismatch = (dx, dy) => {
          let miss = 0;
          let total = 0;
          for (let y = by; y < by + INK_BLOCK; y += 1) {
            const rowA = y * INK_W;
            const rowB = (y + dy) * INK_W + dx;
            for (let x = bx; x < bx + INK_BLOCK; x += 1) {
              if (a.ink[rowA + x]) {
                total += 1;
                if (!b.near[rowB + x]) miss += 1;
              }
              if (b.ink[rowB + x]) {
                total += 1;
                if (!a.near[rowA + x]) miss += 1;
              }
            }
          }
          return { total, miss, ratio: total ? miss / total : 0, dx, dy };
        };
        let best = mismatch(0, 0);
        if (best.ratio > 0.04) {
          for (let dy = -R; dy <= R; dy += 2) {
            for (let dx = -R; dx <= R; dx += 2) {
              const m = mismatch(dx, dy);
              if (m.ratio < best.ratio) best = m;
            }
          }
          const { dx: cx, dy: cy } = best;
          for (let dy = Math.max(-R, cy - 1); dy <= Math.min(R, cy + 1); dy += 1) {
            for (let dx = Math.max(-R, cx - 1); dx <= Math.min(R, cx + 1); dx += 1) {
              const m = mismatch(dx, dy);
              if (m.ratio < best.ratio) best = m;
            }
          }
        }
        if (best.total < 24) continue;
        inked += 1;
        // 작은 숫자는 획 위치가 거의 겹치므로 밝기 모양의 상관도 함께 본다.
        const shape = (dx, dy) => {
          let n = 0;
          let sa = 0;
          let sb = 0;
          let saa = 0;
          let sbb = 0;
          let sab = 0;
          for (let y = by; y < by + INK_BLOCK; y += 1) {
            const rowA = y * INK_W;
            const rowB = (y + dy) * INK_W + dx;
            for (let x = bx; x < bx + INK_BLOCK; x += 1) {
              if (!a.near[rowA + x] && !b.near[rowB + x]) continue;
              const va = a.tone[rowA + x];
              const vb = b.tone[rowB + x];
              n += 1;
              sa += va;
              sb += vb;
              saa += va * va;
              sbb += vb * vb;
              sab += va * vb;
            }
          }
          const den = Math.sqrt((saa - (sa * sa) / n) * (sbb - (sb * sb) / n));
          return den > 0 ? (sab - (sa * sb) / n) / den : 0;
        };
        let corr = -1;
        for (let dy = Math.max(-R, best.dy - 1); dy <= Math.min(R, best.dy + 1); dy += 1) {
          for (let dx = Math.max(-R, best.dx - 1); dx <= Math.min(R, best.dx + 1); dx += 1) {
            corr = Math.max(corr, shape(dx, dy));
          }
        }
        if (corr < CORR) changed += 1;
      }
    }
    return { changed, inked };
  }

  // 화면 픽셀과 문서 네 모서리에서 페이지 지문을 만든다. 앱과 시험이 같은 함수를 쓴다.
  /** 종이 색을 기준으로 색이 있는 칸(손, 소매, 색 인쇄)을 표시한다. 회색 그림자와 검은 글자는 빠진다. */
  function buildColorMask(rgba, w, h, corners) {
    const n = PAGE_SIG_SIZE;
    const map = unitToQuad(corners);
    const rgb = new Uint8Array(n * n * 3);
    const hist = [0, 1, 2].map(() => new Uint16Array(256));
    for (let y = 0; y < n; y += 1) {
      for (let x = 0; x < n; x += 1) {
        const q = map(0.02 + (0.96 * x) / (n - 1), 0.02 + (0.96 * y) / (n - 1));
        const px = Math.max(1, Math.min(w - 2, Math.round(q.x)));
        const py = Math.max(1, Math.min(h - 2, Math.round(q.y)));
        for (let c = 0; c < 3; c += 1) {
          // 5점 평균으로 압축 잡음을 줄인다
          const i = (py * w + px) * 4 + c;
          const v = (rgba[i] + rgba[i - 4] + rgba[i + 4] + rgba[i - w * 4] + rgba[i + w * 4]) / 5;
          rgb[(y * n + x) * 3 + c] = v;
          hist[c][v | 0] += 1;
        }
      }
    }
    const paper = hist.map((bins) => {
      let left = n * n * 0.25;
      let v = 255;
      while (v > 1 && (left -= bins[v]) > 0) v -= 1;
      return v;
    });
    const mask = new Uint8Array(n * n);
    for (let i = 0; i < n * n; i += 1) {
      const a = rgb[i * 3] / paper[0];
      const b = rgb[i * 3 + 1] / paper[1];
      const c = rgb[i * 3 + 2] / paper[2];
      if (Math.max(a, b, c) - Math.min(a, b, c) > 0.2) mask[i] = 1;
    }
    return mask;
  }

  /** 색이 있는 영역 가운데 자리를 옮긴 칸 수. 1칸(약 1.5%) 어긋남은 모서리 오차로 보고 뺀다. */
  function movedColorCells(a, b) {
    if (!a.color || !b.color) return 0;
    const n = PAGE_SIG_SIZE;
    const missing = (from, to) => {
      let count = 0;
      for (let y = 1; y < n - 1; y += 1) {
        for (let x = 1; x < n - 1; x += 1) {
          const i = y * n + x;
          if (!from[i]) continue;
          if (!(to[i] || to[i - 1] || to[i + 1] || to[i - n] || to[i + n]
            || to[i - n - 1] || to[i - n + 1] || to[i + n - 1] || to[i + n + 1])) count += 1;
        }
      }
      return count;
    };
    return missing(a.color, b.color) + missing(b.color, a.color);
  }

  function fingerprintPixels(rgba, w, h, corners) {
    const [tl, tr, br, bl] = corners;
    const n = PAGE_SIG_SIZE;
    const lum = new Float32Array(n * n);
    // 칸마다 5×5점을 평균한다. 한 점만 뽑으면 줄이 촘촘한 양식에서 모서리가 조금만 흔들려도 글줄과 여백이 뒤바뀐다.
    const sub = 5;
    const m = n * sub;
    for (let y = 0; y < m; y += 1) {
      const v = 0.07 + (0.86 * ((y + 0.5) / sub - 0.5)) / (n - 1);
      const lx = tl.x * (1 - v) + bl.x * v;
      const ly = tl.y * (1 - v) + bl.y * v;
      const rx = tr.x * (1 - v) + br.x * v;
      const ry = tr.y * (1 - v) + br.y * v;
      const row = ((y / sub) | 0) * n;
      for (let x = 0; x < m; x += 1) {
        const u = 0.07 + (0.86 * ((x + 0.5) / sub - 0.5)) / (n - 1);
        const px = Math.max(0, Math.min(w - 1, Math.round(lx + (rx - lx) * u)));
        const py = Math.max(0, Math.min(h - 1, Math.round(ly + (ry - ly) * u)));
        const i = (py * w + px) * 4;
        lum[row + ((x / sub) | 0)] += 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
      }
    }
    for (let i = 0; i < lum.length; i += 1) lum[i] /= sub * sub;
    const signature = buildPageSignature(lum, n, corners);
    signature.color = buildColorMask(rgba, w, h, corners);
    // 내용 비교용 지도는 비교할 때 처음 한 번만 만든다(매 화면 계산하지 않는다).
    let ink = null;
    Object.defineProperty(signature, 'ink', {
      enumerable: true,
      get() {
        if (ink) return ink;
        const map = unitToQuad(corners);
        const fine = new Float32Array(INK_W * INK_H);
        for (let y = 0; y < INK_H; y += 1) {
          const v = 0.03 + (0.94 * y) / (INK_H - 1);
          for (let x = 0; x < INK_W; x += 1) {
            const p = map(0.03 + (0.94 * x) / (INK_W - 1), v);
            fine[y * INK_W + x] = sampleLum(rgba, w, h, p.x, p.y);
          }
        }
        ink = buildInkMap(fine);
        rgba = null;
        return ink;
      },
    });
    return signature;
  }

  function measurePageMotion(previous, current) {
    if (!previous || !current || !previous.blurred || !current.blurred) {
      return { mean: Infinity, bigBlocks: PAGE_BLOCK_GRID * PAGE_BLOCK_GRID, still: false, slight: false };
    }
    const n = current.size || PAGE_SIG_SIZE;
    const step = Math.max(4, Math.floor(n / PAGE_BLOCK_GRID));
    const half = step >> 1;
    const count = PAGE_BLOCK_GRID * PAGE_BLOCK_GRID;
    const a = previous.blurred;
    const b = current.blurred;
    // 전체 밝기 변화(자동 노출)는 빼고 비교한다.
    const shift = new Float32Array(count);
    for (let k = 0; k < count; k += 1) {
      const i = ((k / PAGE_BLOCK_GRID) | 0) * step * n + half * n + (k % PAGE_BLOCK_GRID) * step + half;
      shift[k] = b[i] - a[i];
    }
    const gain = shift.sort()[count >> 1];
    // 칸마다 상대 화면의 주변 ±1px(약 1.6%) 밝기 범위에 들면 같은 것으로 본다. 모서리 좌표가 조금 흔들려도
    // 그림·표처럼 대비가 큰 문서를 움직임으로 보지 않고, 손이나 넘김처럼 밝기가 범위를 벗어나는 변화만 센다.
    const outside = (from, to, i, offset) => {
      let lo = Infinity;
      let hi = -Infinity;
      for (let dy = -n; dy <= n; dy += n) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const v = to[i + dy + dx];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      const v = from[i] + offset;
      return Math.max(0, lo - v, v - hi);
    };
    let sum = 0;
    let bigBlocks = 0;
    for (let k = 0; k < count; k += 1) {
      const i = ((k / PAGE_BLOCK_GRID) | 0) * step * n + half * n + (k % PAGE_BLOCK_GRID) * step + half;
      const d = Math.max(outside(a, b, i, gain), outside(b, a, i, -gain));
      sum += d;
      if (d >= 9) bigBlocks += 1;
    }
    const mean = sum / count;
    const moved = movedColorCells(previous, current);
    const handMoving = moved > COLOR_MOVE_MAX;
    return {
      mean,
      bigBlocks,
      moved,
      still: mean <= 3.5 && bigBlocks <= 5 && !handMoving,
      // 순간적인 흐림이나 모서리 흔들림 정도의 약한 어긋남. 손이나 넘김은 변화가 더 크다.
      slight: mean <= 7 && bigBlocks <= 16 && !handMoving,
    };
  }

  function isPageStill(previous, current) {
    return measurePageMotion(previous, current).still;
  }

  /** 4배 줄인 두 문서의 전체 모양이 얼마나 같은지 (-1~1). 초점이 풀려도 같은 장이면 높게 나온다. */
  function layoutCorrelation(a, b) {
    const f = 4;
    const w = INK_W / f;
    const h = INK_H / f;
    const shrink = (tone) => {
      const out = new Float32Array(w * h);
      for (let y = 0; y < INK_H; y += 1) {
        for (let x = 0; x < INK_W; x += 1) out[((y / f) | 0) * w + ((x / f) | 0)] += tone[y * INK_W + x];
      }
      return out;
    };
    const p = shrink(a.tone);
    const q = shrink(b.tone);
    const R = 3;
    let best = -1;
    for (let dy = -R; dy <= R; dy += 1) {
      for (let dx = -R; dx <= R; dx += 1) {
        let pp = 0;
        let qq = 0;
        let pq = 0;
        for (let y = R; y < h - R; y += 1) {
          for (let x = R; x < w - R; x += 1) {
            const u = p[y * w + x];
            const v = q[(y + dy) * w + x + dx];
            pp += u * u;
            qq += v * v;
            pq += u * v;
          }
        }
        best = Math.max(best, pq / Math.sqrt(pp * qq + 1e-9));
      }
    }
    return best;
  }

  /** 같은 자리 획의 세기 비 b/a (칸별 중앙값). 1보다 많이 작으면 b가, 많이 크면 a가 흐리다. */
  function strokeRatio(a, b) {
    const energy = (tone, bx, by) => {
      let e = 0;
      for (let y = by; y < by + INK_BLOCK; y += 1) {
        for (let i = y * INK_W + bx; i < y * INK_W + bx + INK_BLOCK; i += 1) {
          e += (tone[i + 1] - tone[i]) ** 2 + (tone[i + INK_W] - tone[i]) ** 2;
        }
      }
      return e;
    };
    const ratios = [];
    for (let by = INK_BLOCK / 2; by + INK_BLOCK < INK_H; by += INK_BLOCK) {
      for (let bx = INK_BLOCK / 2; bx + INK_BLOCK < INK_W; bx += INK_BLOCK) {
        const ea = energy(a.tone, bx, by);
        const eb = energy(b.tone, bx, by);
        if (Math.max(ea, eb) > INK_BLOCK * INK_BLOCK * 8) ratios.push(eb / Math.max(ea, 1));
      }
    }
    ratios.sort((x, y) => x - y);
    return ratios.length ? ratios[ratios.length >> 1] : 1;
  }

  function isDifferentPage(previous, current, diagonal, options) {
    if (!previous || !current) return true;
    const afterFlip = Boolean(options && options.afterFlip);
    // v12: 화면 속 위치·크기가 달라진 것만으로는 새 장으로 보지 않고 내용으로만 정한다.
    if (previous.ink && current.ink) {
      const { changed, inked } = comparePageInk(previous.ink, current.ink);
      if (changed < PAGE_MIN_CHANGED) return false;
      // 전체 모양이 전혀 다르면 초점과 상관없이 새 장이다.
      if (layoutCorrelation(previous.ink, current.ink) < LAYOUT_DIFFERENT) return true;
      // 모양이 비슷한데 한쪽만 흐리면 같은 장도 글자가 달라 보인다. 초점이 맞을 때까지 판정하지 않는다.
      const ratio = strokeRatio(previous.ink, current.ink);
      if (ratio < 0.6 || ratio > 1.8) return false;
      // 넘김이 없었으면 손가락·그림자 같은 부분 가림을 새 장으로 보지 않도록 더 많은 칸을 요구한다.
      if (afterFlip) return changed >= Math.max(PAGE_MIN_CHANGED, Math.ceil(inked * 0.05));
      return changed >= Math.max(PAGE_MIN_CHANGED * 2, Math.ceil(inked * 0.4));
    }
    const n = current.size || PAGE_SIG_SIZE;

    const hpA = previous.hp;
    const hpB = current.hp;
    const normA = previous.hpNorm;
    let bestCorr = -1;
    let bestDy = 0;
    let bestDx = 0;

    if (normA >= 90 && current.hpNorm >= 90) {
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          let dot = 0;
          let normBSq = 0;
          for (let y = 2; y < n - 2; y += 1) {
            const rowA = y * n;
            const rowB = (y + dy) * n + dx;
            for (let x = 2; x < n - 2; x += 1) {
              const a = hpA[rowA + x];
              const b = hpB[rowB + x];
              dot += a * b;
              normBSq += b * b;
            }
          }
          const corr = dot / (normA * Math.sqrt(normBSq) + 1e-6);
          if (corr > bestCorr) {
            bestCorr = corr;
            bestDy = dy;
            bestDx = dx;
          }
        }
      }
      if (bestCorr < 0.23) return true;
      if (afterFlip) {
        if (bestCorr < 0.35) return true;
        // 물리적 페이지 넘김 뒤 같은 인쇄 양식·표 틀(높은 전역 상관)에서 기입 내용만 바뀐 경우를 감지한다.
        let changed = 0;
        const inner = (n - 6) * (n - 6);
        for (let y = 3; y < n - 3; y += 1) {
          const rowA = y * n;
          for (let x = 3; x < n - 3; x += 1) {
            const a = hpA[rowA + x];
            const b0 = hpB[(y + bestDy) * n + (x + bestDx)];
            if (Math.abs(a) < 12 && Math.abs(b0) < 12) continue;
            let minD = 999;
            for (let oy = -1; oy <= 1; oy += 1) {
              const rowB = (y + bestDy + oy) * n + (x + bestDx);
              for (let ox = -1; ox <= 1; ox += 1) {
                const d = Math.abs(hpB[rowB + ox] - a);
                if (d < minD) minD = d;
              }
            }
            if (minD >= 24) changed += 1;
          }
        }
        if (changed / inner >= 0.04) return true;
      }
      return false;
    }

    // 글자·선이 거의 없는 백지·단색 간지 대비: 한쪽만 인쇄물인 경우 또는 면 밝기 분포 변화 확인
    if (Math.max(normA, current.hpNorm) >= 150 && Math.min(normA, current.hpNorm) < 90) return true;
    const inner = (n - 4) * (n - 4);
    const diffs = new Float32Array(inner);
    let idx = 0;
    for (let y = 2; y < n - 2; y += 1) {
      const rowA = y * n;
      const rowB = (y + bestDy) * n + bestDx;
      for (let x = 2; x < n - 2; x += 1) {
        diffs[idx] = current.lum[rowB + x] - previous.lum[rowA + x];
        idx += 1;
      }
    }
    const sorted = diffs.slice().sort();
    const median = sorted[inner >> 1];
    if (Math.abs(median) >= 32) return true;
    let changed = 0;
    for (let i = 0; i < inner; i += 1) {
      if (Math.abs(diffs[i] - median) >= 16) changed += 1;
    }
    return changed / inner >= 0.18;
  }

  // v5 ML 결과용 추적기 설정 (10~15Hz 검출 기준, 정지 후 약 0.5초 안에 잠금)
  const ML_TRACKER_OPTIONS = {
    stableThresholdRatio: 0.012,
    stableFramesRequired: 5,
    missLimit: 4,
    switchConfirmFrames: 2,
  };

  // v5 앙상블 기준: ML 사각형의 고전 종이 점수가 이보다 낮으면 버린다 (모니터 화면 차단)
  const ML_PAPER_MIN = 0.75;

  return {
    ML_TRACKER_OPTIONS,
    ML_PAPER_MIN,
    PAGE_SIG_SIZE,
    buildPageSignature,
    fingerprintPixels,
    comparePageInk,
    measurePageMotion,
    isPageStill,
    isDifferentPage,
    analyzeMlQuad,
    decodeDocAlignerHeatmap,
    combineMlQuads,
    finishMlFrame,
    quadFromMask,
    pickRefineQuad,
    refineCorners,
    renderScan,
    scoreQuadOnMat,
    scoreMlPaperOnMat,
    refineMlTopSheet,
    orderCorners,
    quadArea,
    quadIoU,
    isValidQuad,
    detectCornersFromMat,
    warpFromMat,
    computeSharpnessScore,
    applyUnsharpMask,
    enhanceMat,
    CornerTracker,
    TimedCornerTracker,
  };
});
