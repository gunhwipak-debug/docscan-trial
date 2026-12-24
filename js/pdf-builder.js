/*!
 * Pure-JS browser JPEG-to-PDF 1.4 generator (zero dependencies, 100% on-device).
 * Embeds each JPEG directly as a /DCTDecode XObject stream.
 * OCR 결과가 있으면 사진 위에 보이지 않는 글자층을 얹는다(검색·복사용, 사진은 다시 압축하지 않음).
 */
(function (global) {
  'use strict';

  function parseJpegInfo(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
      throw new Error('유효한 JPEG 이미지가 아닙니다.');
    }
    let offset = 2;
    while (offset + 4 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
      if (offset >= bytes.length) break;
      const marker = bytes[offset];
      offset += 1;

      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        continue;
      }
      if (offset + 2 > bytes.length) break;
      const segLen = (bytes[offset] << 8) | bytes[offset + 1];
      if (segLen < 2 || offset + segLen > bytes.length) break;

      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && segLen >= 8) {
        const precision = bytes[offset + 2];
        const height = (bytes[offset + 3] << 8) | bytes[offset + 4];
        const width = (bytes[offset + 5] << 8) | bytes[offset + 6];
        const components = bytes[offset + 7];
        return { width, height, precision, components };
      }
      offset += segLen;
    }
    throw new Error('JPEG 크기 헤더(SOF)를 찾을 수 없습니다.');
  }

  function strToLatin1Bytes(str) {
    const out = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i += 1) {
      out[i] = str.charCodeAt(i) & 0xff;
    }
    return out;
  }

  // 모양이 없는 글꼴 (Tesseract pdf.ttf, Apache-2.0). 모든 글자를 빈 글리프 1번으로 그린다.
  const BLANK_FONT = 'AAEAAAAKAIAAAwAgT1MvMlbeyJQAAAEoAAAAYGNtYXAACgA0AAABkAAAAB5nbHlmFSJBJAAAAbgAAAAYaGVhZAt48WUAAACsAAAANmhoZWEMAgQCAAAA5AAAACRobXR4BAAAAAAAAYgAAAAIbG9jYQAMAAAAAAGwAAAABm1heHAABAAFAAABCAAAACBuYW1l8usW2gAAAdAAAABLcG9zdAABAAEAAAIcAAAAIAABAAAAAQAAsJRxEF8PPPUEBwgAAAAAAM+a/G4AAAAA1MOn8gAAAAAEAAgAAAAAEAACAAAAAAAAAAEAAAgA//8AAAQAAAAAAAQAAAEAAAAAAAAAAAAAAAAAAAACAAEAAAACAAQAAQAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAwAAAZAABQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAUAAQABAAAAAAAAAAAAAAAAAAAAAAAAAAAAR09PRwBAAAAAAAAB//8AAAABAAGAAAAAAAAAAAAAAAAAAAABAAAAAAAABAAAAAAAAAIAAQAAAAAAFAADAAAAAAAUAAYACgAAAAAAAAAAAAAAAAAMAAAAAQAAAAAEAAgAAAMAADEhESEEAPwACAAAAAADACoAAAADAAAABQAWAAAAAQAAAAAABQALABYAAwABBAkABQAWAAAAVgBlAHIAcwBpAG8AbgAgADEALgAwVmVyc2lvbiAxLjAAAAEAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAA=';
  // 0~65535 → 글리프 1 (131072바이트를 Flate로 압축한 값)
  const BLANK_GID_MAP = 'eNrtwgEJAAAAAqD6fzpoh2gaAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgBsA/wAQ';
  const TO_UNICODE =
    '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n' +
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n' +
    '/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n' +
    '1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n' +
    '1 beginbfrange\n<0000> <FFFF> <0000>\nendbfrange\n' +
    'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n';

  function utf16Hex(text) {
    let out = '';
    for (let i = 0; i < text.length; i += 1) out += text.charCodeAt(i).toString(16).padStart(4, '0');
    return out;
  }

  /** 글줄 상자(사진 픽셀)를 PDF 좌표의 투명 글자(Tr 3)로 바꾼다. 낱말마다 폭을 맞춰 선택 영역이 글자와 겹치게 한다. */
  function textLayerCommands(lines, scale, pageH) {
    const n = (v) => Number(v.toFixed(3));
    const out = [];
    for (const { cx, cy, ux, uy, w, h, words } of lines) {
      const size = h * scale * 0.72;
      if (!(size > 0)) continue;
      words.forEach((word, i) => {
        const text = i < words.length - 1 ? `${word.text} ` : word.text;
        const width = (word.x1 - word.x0) * w * scale;
        if (!text || !(width > 0)) return;
        const u = (word.x0 - 0.5) * w;
        const v = h * 0.26;
        const x = (cx + u * ux - v * uy) * scale;
        const y = pageH - (cy + u * uy + v * ux) * scale;
        out.push(
          `/F0 ${n(size)} Tf ${n((width * 100) / (text.length * 0.5 * size))} Tz ` +
            `${n(ux)} ${n(-uy)} ${n(uy)} ${n(ux)} ${n(x)} ${n(y)} Tm <${utf16Hex(text)}> Tj`
        );
      });
    }
    return out.length ? `BT\n3 Tr\n${out.join('\n')}\nET\n` : '';
  }

  /** @param textLayers 장마다 OCR 글줄 배열(없으면 사진만 넣는다) */
  function buildPdfFromJpegBytes(jpegUint8Arrays, textLayers) {
    if (!Array.isArray(jpegUint8Arrays) || jpegUint8Arrays.length === 0) {
      throw new Error('PDF로 묶을 이미지가 없습니다.');
    }

    const images = jpegUint8Arrays.map((bytes) => ({
      bytes,
      info: parseJpegInfo(bytes),
    }));

    const chunks = [];
    const offsets = [0];
    let byteLength = 0;

    function pushBytes(b) {
      chunks.push(b);
      byteLength += b.length;
    }
    function pushStr(s) {
      pushBytes(strToLatin1Bytes(s));
    }

    pushStr('%PDF-1.4\n%\xff\xff\xff\xff\n');

    const pageIds = images.map((_, i) => 3 + i * 3);
    const fontId = textLayers ? 3 + images.length * 3 : 0;

    function startObj(id) {
      offsets[id] = byteLength;
      pushStr(`${id} 0 obj\n`);
    }
    function endObj() {
      pushStr('\nendobj\n');
    }

    startObj(1);
    pushStr(`<< /Type /Catalog /Pages 2 0 R${fontId ? ' /Lang (ko-KR)' : ''} >>`);
    endObj();

    startObj(2);
    pushStr(`<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] >>`);
    endObj();

    images.forEach(({ bytes, info }, i) => {
      const pageObjId = 3 + i * 3;
      const contentObjId = 4 + i * 3;
      const imageObjId = 5 + i * 3;

      const isLandscape = info.width > info.height;
      const pageW = isLandscape ? 841.89 : 595.28;
      const pageH = Number(((pageW * info.height) / info.width).toFixed(2));

      const colorSpace =
        info.components === 1
          ? '/DeviceGray'
          : info.components === 4
            ? '/DeviceCMYK'
            : '/DeviceRGB';

      startObj(pageObjId);
      pushStr(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)}] ` +
          `/Resources << /XObject << /Im${i} ${imageObjId} 0 R >>${fontId ? ` /Font << /F0 ${fontId} 0 R >>` : ''} >> /Contents ${contentObjId} 0 R >>`
      );
      endObj();

      const drawCmd = `q\n${pageW.toFixed(2)} 0 0 ${pageH.toFixed(2)} 0 0 cm\n/Im${i} Do\nQ\n` +
        (fontId ? textLayerCommands(textLayers[i] || [], pageW / info.width, pageH) : '');
      startObj(contentObjId);
      pushStr(`<< /Length ${drawCmd.length} >>\nstream\n${drawCmd}endstream`);
      endObj();

      startObj(imageObjId);
      pushStr(
        `<< /Type /XObject /Subtype /Image /Width ${info.width} /Height ${info.height} ` +
          `/ColorSpace ${colorSpace} /BitsPerComponent ${info.precision || 8} ` +
          `/Filter /DCTDecode /Length ${bytes.length} >>\nstream\n`
      );
      pushBytes(bytes);
      pushStr('\nendstream');
      endObj();
    });

    if (fontId) {
      const pushStream = (id, dict, bytes) => {
        startObj(id);
        pushStr(`<< ${dict}/Length ${bytes.length} >>\nstream\n`);
        pushBytes(bytes);
        pushStr('\nendstream');
        endObj();
      };
      startObj(fontId);
      pushStr(
        `<< /Type /Font /Subtype /Type0 /BaseFont /GlyphLessFont /Encoding /Identity-H ` +
          `/DescendantFonts [${fontId + 1} 0 R] /ToUnicode ${fontId + 4} 0 R >>`
      );
      endObj();
      startObj(fontId + 1);
      pushStr(
        `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /GlyphLessFont /DW 500 ` +
          `/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> ` +
          `/CIDToGIDMap ${fontId + 3} 0 R /FontDescriptor ${fontId + 2} 0 R >>`
      );
      endObj();
      startObj(fontId + 2);
      pushStr(
        `<< /Type /FontDescriptor /FontName /GlyphLessFont /Flags 5 /FontBBox [0 0 500 1000] /ItalicAngle 0 ` +
          `/Ascent 1000 /Descent -1 /CapHeight 1000 /StemV 80 /FontFile2 ${fontId + 5} 0 R >>`
      );
      endObj();
      pushStream(fontId + 3, '/Filter /FlateDecode ', strToLatin1Bytes(atob(BLANK_GID_MAP)));
      pushStream(fontId + 4, '', strToLatin1Bytes(TO_UNICODE));
      const font = strToLatin1Bytes(atob(BLANK_FONT));
      pushStream(fontId + 5, `/Length1 ${font.length} `, font);
    }

    const xrefOffset = byteLength;
    const totalObjs = 2 + images.length * 3 + (fontId ? 6 : 0);
    pushStr(`xref\n0 ${totalObjs + 1}\n`);
    pushStr('0000000000 65535 f \n');
    for (let id = 1; id <= totalObjs; id += 1) {
      pushStr(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
    }
    pushStr(`trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

    const merged = new Uint8Array(byteLength);
    let pos = 0;
    for (const c of chunks) {
      merged.set(c, pos);
      pos += c.length;
    }
    return merged;
  }

  async function buildPdfBlobFromJpegBlobs(blobs, textLayers) {
    const arrays = await Promise.all(
      blobs.map(async (b) => new Uint8Array(await b.arrayBuffer()))
    );
    const pdfBytes = buildPdfFromJpegBytes(arrays, textLayers);
    return new Blob([pdfBytes], { type: 'application/pdf' });
  }

  global.DocScanPdfBuilder = {
    parseJpegInfo,
    buildPdfFromJpegBytes,
    buildPdfBlobFromJpegBlobs,
  };
})(window);
