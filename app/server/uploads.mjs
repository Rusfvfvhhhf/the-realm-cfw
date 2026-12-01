import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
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
  if (startsWith(buffer, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || startsWith(buffer, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])) {
    return { ext: 'gif', mime: 'image/gif' };
  }
  if (
    startsWith(buffer, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(buffer, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return { ext: 'webp', mime: 'image/webp' };
  }
  return null;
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

  const fileName = randomUUID() + '.' + detected.ext;
  const target = path.join(uploadDir, fileName);
  await writeFile(target, buffer, { flag: 'wx' });
  return {
    fileName,
    url: '/uploads/' + fileName,
    mime: detected.mime,
    size: buffer.length,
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
