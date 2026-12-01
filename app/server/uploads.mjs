import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

import { MAX_UPLOAD_BYTES, MAX_IMAGE_PIXELS, MAX_IMAGE_DIMENSION } from './config.mjs';
export { MAX_UPLOAD_BYTES };

const MIME_BY_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

export const ALLOWED_UPLOAD_MIME = Object.values(MIME_BY_EXT);
export const UPLOAD_NAME_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp|gif)$/i;

function startsWith(buffer, bytes, offset = 0) {
  if (!Buffer.isBuffer(buffer) || buffer.length < offset + bytes.length) return false;
  for (let index = 0; index < bytes.length; index += 1) {
    if (buffer[offset + index] !== bytes[index]) return false;
  }
  return true;
}

export function detectImageType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;

  if (startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { ext: 'png', mime: 'image/png' };
  }
  if (startsWith(buffer, [0xff, 0xd8, 0xff])) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }
  if (
    startsWith(buffer, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
    startsWith(buffer, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
  ) {
    return { ext: 'gif', mime: 'image/gif' };
  }
  if (startsWith(buffer, [0x52, 0x49, 0x46, 0x46]) && startsWith(buffer, [0x57, 0x45, 0x42, 0x50], 8)) {
    return { ext: 'webp', mime: 'image/webp' };
  }
  return null;
}

/* ---------- image dimensions (no decoder, header parsing only) ---------- */

function pngSize(buffer) {
  // IHDR is always the first chunk: width/height are big-endian at 16 and 20.
  if (buffer.length < 24 || buffer.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function jpegSize(buffer) {
  let offset = 2;
  while (offset + 9 < buffer.length) {
    if (buffer[offset] !== 0xff) { offset += 1; continue; }
    const marker = buffer[offset + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
    const length = buffer.readUInt16BE(offset + 2);
    if (length < 2) return null;
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (offset + 9 > buffer.length) return null;
      return { width: buffer.readUInt16BE(offset + 7), height: buffer.readUInt16BE(offset + 5) };
    }
    offset += 2 + length;
  }
  return null;
}

function gifSize(buffer) {
  if (buffer.length < 10) return null;
  return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
}

function webpSize(buffer) {
  const chunk = buffer.toString('ascii', 12, 16);
  if (chunk === 'VP8X') {
    return {
      width: buffer.readUIntLE(24, 3) + 1,
      height: buffer.readUIntLE(27, 3) + 1,
    };
  }
  if (chunk === 'VP8 ') {
    return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === 'VP8L') {
    const bits = buffer.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  return null;
}

function imageSize(buffer, ext) {
  if (ext === 'png') return pngSize(buffer);
  if (ext === 'jpg') return jpegSize(buffer);
  if (ext === 'gif') return gifSize(buffer);
  if (ext === 'webp') return webpSize(buffer);
  return null;
}

/* ---------- private metadata ---------- */

const JPEG_SOF = (marker) => marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

/** Drops APP1..APP15 and COM segments, which is where EXIF/XMP/GPS live. */
function stripJpegMetadata(buffer) {
  const out = [buffer.subarray(0, 2)];
  let offset = 2;
  let icc = null;
  while (offset + 1 < buffer.length) {
    if (buffer[offset] !== 0xff) break;
    const marker = buffer[offset + 1];
    if (marker === 0xda) {
      out.push(buffer.subarray(offset));
      break;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      out.push(buffer.subarray(offset, offset + 2));
      offset += 2;
      continue;
    }
    const length = buffer.readUInt16BE(offset + 2);
    const end = offset + 2 + length;
    if (length < 2 || end > buffer.length) break;
    const isAppPrivate = marker >= 0xe1 && marker <= 0xef;
    const isComment = marker === 0xfe;
    if (isAppPrivate && marker === 0xe2) icc = buffer.subarray(offset, end);
    if (!isAppPrivate && !isComment) out.push(buffer.subarray(offset, end));
    offset = end;
    if (JPEG_SOF(marker) === false && marker === 0xda) break;
  }
  if (icc && offset >= buffer.length) out.push(icc);
  return Buffer.concat(out);
}

function stripPngMetadata(buffer) {
  const sigEnd = 8;
  const chunks = [];
  let offset = sigEnd;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const end = offset + 12 + length;
    if (end > buffer.length) return buffer;
    const privateChunk = type === 'eXIf' || type === 'tEXt' || type === 'zTXt' || type === 'iTXt' || type === 'tIME';
    if (!privateChunk) chunks.push(buffer.subarray(offset, end));
    offset = end;
    if (type === 'IEND') break;
  }
  return Buffer.concat([buffer.subarray(0, sigEnd), ...chunks]);
}

function stripWebpMetadata(buffer) {
  const chunks = [];
  let offset = 12;
  const kept = [];
  while (offset + 8 <= buffer.length) {
    const type = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const end = offset + 8 + size + (size % 2);
    if (end > buffer.length) return buffer;
    if (type !== 'EXIF' && type !== 'XMP ') kept.push(buffer.subarray(offset, end));
    offset = end;
  }
  const body = Buffer.concat(kept);
  const header = Buffer.from(buffer.subarray(0, 12));
  header.writeUInt32LE(body.length + 4, 4);
  return Buffer.concat([header, Buffer.from('WEBP', 'ascii'), body]);
}

function stripGifMetadata(buffer) {
  // A comment extension (0x21 0xFE) is the only place GIF carries free text.
  const out = [buffer.subarray(0, 6)];
  let offset = 6;
  const flags = buffer[10] || 0;
  const gctSize = (flags & 0x80) ? 3 * Math.pow(2, (flags & 0x07) + 1) : 0;
  if (buffer.length > 13 + gctSize) offset = 13 + gctSize;
  out.push(buffer.subarray(6, offset));
  while (offset < buffer.length) {
    const block = buffer[offset];
    if (block === 0x21) {
      const label = buffer[offset + 1];
      if (label === 0xfe) {
        let cursor = offset + 2;
        while (cursor < buffer.length && buffer[cursor] !== 0) cursor += 1 + buffer[cursor];
        offset = Math.min(buffer.length, cursor + 1);
        continue;
      }
    }
    if (block === 0x3b) { out.push(buffer.subarray(offset)); break; }
    if (block === 0x2c) {
      const local = buffer[offset + 9] || 0;
      const lctSize = (local & 0x80) ? 3 * Math.pow(2, (local & 0x07) + 1) : 0;
      let cursor = offset + 10 + lctSize;
      if (cursor >= buffer.length) { out.push(buffer.subarray(offset)); break; }
      cursor += 1; // LZW minimum code size
      while (cursor < buffer.length && buffer[cursor] !== 0) cursor += 1 + buffer[cursor];
      cursor += 1;
      out.push(buffer.subarray(offset, Math.min(buffer.length, cursor)));
      offset = Math.min(buffer.length, cursor);
      continue;
    }
    out.push(buffer.subarray(offset));
    break;
  }
  return Buffer.concat(out);
}

export function stripPrivateMetadata(buffer, ext) {
  if (ext === 'jpg') return stripJpegMetadata(buffer);
  if (ext === 'png') return stripPngMetadata(buffer);
  if (ext === 'webp') return stripWebpMetadata(buffer);
  if (ext === 'gif') return stripGifMetadata(buffer);
  return buffer;
}

/** Reports whether a private metadata segment survives, header segments only. */
export function hasPrivateMetadata(buffer, ext) {
  if (ext === 'jpg') {
    // Entropy-coded scan data can contain any byte sequence, so only look at
    // the marker segments before SOS.
    let offset = 2;
    while (offset + 1 < buffer.length) {
      if (buffer[offset] !== 0xff) break;
      const marker = buffer[offset + 1];
      if (marker === 0xda) break;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
      const length = buffer.readUInt16BE(offset + 2);
      if (length < 2 || offset + 2 + length > buffer.length) break;
      const segment = buffer.subarray(offset, offset + 2 + length);
      if (marker >= 0xe1 && marker <= 0xef) return true;
      if (marker === 0xfe) return true;
      if (segment.includes(Buffer.from('Exif\0\0', 'latin1')) || segment.includes(Buffer.from('http://ns.adobe.com/xap', 'latin1'))) return true;
      offset += 2 + length;
    }
    return false;
  }
  if (ext === 'png') {
    return buffer.includes(Buffer.from('eXIf', 'ascii')) || buffer.includes(Buffer.from('iTXt', 'ascii'));
  }
  if (ext === 'webp') {
    return buffer.includes(Buffer.from('EXIF', 'ascii')) || buffer.includes(Buffer.from('XMP ', 'ascii'));
  }
  return false;
}

export async function saveUpload(uploadDir, buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    const error = new Error('الملف فارغ.');
    error.statusCode = 400;
    throw error;
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    const error = new Error('حجم الصورة يتجاوز 5MB.');
    error.statusCode = 413;
    throw error;
  }

  const detected = detectImageType(buffer);
  if (!detected) {
    const error = new Error('نوع الصورة غير مدعوم. استخدم PNG أو JPEG أو WebP أو GIF.');
    error.statusCode = 415;
    throw error;
  }

  const size = imageSize(buffer, detected.ext);
  if (!size || !Number.isInteger(size.width) || !Number.isInteger(size.height) || size.width < 1 || size.height < 1) {
    const error = new Error('تعذر قراءة أبعاد الصورة أو أن الصورة غير صالحة.');
    error.statusCode = 415;
    throw error;
  }
  if (size.width > MAX_IMAGE_DIMENSION || size.height > MAX_IMAGE_DIMENSION) {
    const error = new Error('أبعاد الصورة أكبر من الحد المسموح.');
    error.statusCode = 413;
    throw error;
  }
  if (size.width * size.height > MAX_IMAGE_PIXELS) {
    const error = new Error('عدد بكسلات الصورة يتجاوز الحد المسموح.');
    error.statusCode = 413;
    throw error;
  }

  const sanitized = stripPrivateMetadata(buffer, detected.ext);
  if (sanitized.length > MAX_UPLOAD_BYTES) {
    const error = new Error('حجم الصورة بعد المعالجة يتجاوز 5MB.');
    error.statusCode = 413;
    throw error;
  }

  const fileName = randomUUID() + '.' + detected.ext;
  const target = path.join(uploadDir, fileName);
  await writeFile(target, sanitized, { flag: 'wx' });
  return {
    fileName,
    url: '/uploads/' + fileName,
    mime: detected.mime,
    size: sanitized.length,
  };
}

export function mimeForUpload(fileName) {
  const ext = path.extname(fileName).slice(1).toLowerCase();
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

export function resolveUploadPath(uploadDir, fileName) {
  if (!UPLOAD_NAME_PATTERN.test(fileName)) return null;
  const target = path.resolve(uploadDir, fileName);
  const root = path.resolve(uploadDir) + path.sep;
  if (!target.startsWith(root)) return null;
  return target;
}
