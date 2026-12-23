/*!
 * Pure-JS browser JPEG-to-PDF 1.4 generator (zero dependencies, 100% on-device).
 * Embeds each JPEG directly as a /DCTDecode XObject stream.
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

  function buildPdfFromJpegBytes(jpegUint8Arrays) {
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

    function startObj(id) {
      offsets[id] = byteLength;
      pushStr(`${id} 0 obj\n`);
    }
    function endObj() {
      pushStr('\nendobj\n');
    }

    startObj(1);
    pushStr('<< /Type /Catalog /Pages 2 0 R >>');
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
          `/Resources << /XObject << /Im${i} ${imageObjId} 0 R >> >> /Contents ${contentObjId} 0 R >>`
      );
      endObj();

      const drawCmd = `q\n${pageW.toFixed(2)} 0 0 ${pageH.toFixed(2)} 0 0 cm\n/Im${i} Do\nQ\n`;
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

    const xrefOffset = byteLength;
    const totalObjs = 2 + images.length * 3;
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

  async function buildPdfBlobFromJpegBlobs(blobs) {
    const arrays = await Promise.all(
      blobs.map(async (b) => new Uint8Array(await b.arrayBuffer()))
    );
    const pdfBytes = buildPdfFromJpegBytes(arrays);
    return new Blob([pdfBytes], { type: 'application/pdf' });
  }

  global.DocScanPdfBuilder = {
    parseJpegInfo,
    buildPdfFromJpegBytes,
    buildPdfBlobFromJpegBlobs,
  };
})(window);
