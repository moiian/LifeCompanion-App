import { createHash, randomUUID } from 'node:crypto';
import { constants, lstatSync, realpathSync } from 'node:fs';
import { mkdir, open, rename, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { decodePng, encodePng, resizePng } from '../png.mjs';

export const CIRCLE_MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_BASE64 = Math.ceil(CIRCLE_MAX_IMAGE_BYTES / 3) * 4;
export const CIRCLE_MAX_UPLOAD_BODY = MAX_BASE64 + 1024;
const PNG = Buffer.from([137,80,78,71,13,10,26,10]);
const ALLOWED = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const ID = /^[a-f0-9]{64}$/;
const hash = data => createHash('sha256').update(data).digest('hex');
const validId = id => typeof id === 'string' && ID.test(id) && id.length === 64;
const dimensionsValid = (width, height) => Number.isSafeInteger(width) && Number.isSafeInteger(height)
  && width >= 1 && height >= 1 && width <= 8192 && height <= 8192 && width * height <= 16_000_000;
const validBytes = n => Number.isSafeInteger(n) && n > 0 && n <= CIRCLE_MAX_IMAGE_BYTES;
const absent = error => ['ENOENT','ELOOP','ENOTDIR','EACCES'].includes(error.code);
const fail = (status, code) => { throw Object.assign(new Error(code), { status, code }); };

function imageMime(data) {
  if (data.length >= 33 && data.subarray(0,8).equals(PNG) && data.toString('ascii',12,16) === 'IHDR') return 'image/png';
  if (data.length > 4 && data[0] === 255 && data[1] === 216 && data[2] === 255) return 'image/jpeg';
  if (data.length >= 13 && ['GIF87a','GIF89a'].includes(data.toString('ascii',0,6))) return 'image/gif';
  if (data.length >= 20 && data.toString('ascii',0,4) === 'RIFF' && data.toString('ascii',8,12) === 'WEBP'
      && data.readUInt32LE(4) + 8 === data.length && ['VP8 ','VP8L','VP8X'].includes(data.toString('ascii',12,16))) return 'image/webp';
  return '';
}

function inputImage(body) {
  const {mime, base64} = body ?? {};
  if (!ALLOWED.has(mime)) fail(415, 'CIRCLE_IMAGE_TYPE');
  if (typeof base64 !== 'string' || !base64.length) fail(422, 'CIRCLE_IMAGE_ENCODING');
  if (base64.length > MAX_BASE64) fail(413, 'CIRCLE_IMAGE_TOO_LARGE');
  if (base64.length % 4 || /[^a-zA-Z0-9+/=]/.test(base64)) fail(422, 'CIRCLE_IMAGE_ENCODING');
  const data = Buffer.from(base64, 'base64');
  if (!data.length || data.toString('base64') !== base64) fail(422, 'CIRCLE_IMAGE_ENCODING');
  if (!validBytes(data.length)) fail(413, 'CIRCLE_IMAGE_TOO_LARGE');
  if (imageMime(data) !== mime) fail(415, 'CIRCLE_IMAGE_TYPE');
  if (mime === 'image/png' && !dimensionsValid(data.readUInt32BE(16), data.readUInt32BE(20)))
    fail(413, 'CIRCLE_IMAGE_TOO_LARGE');
  return {data, mediaType:mime};
}

function pngMeta(data, id) {
  if (!validBytes(data.length) || imageMime(data) !== 'image/png') return null;
  const width = data.readUInt32BE(16), height = data.readUInt32BE(20);
  return dimensionsValid(width,height) ? {id,mime:'image/png',width,height,bytes:data.length,missing:false} : null;
}

function validMetadata(value) {
  const {id,mime,width,height,bytes} = value ?? {};
  return validId(id) && mime === 'image/png' && dimensionsValid(width,height) && validBytes(bytes)
    ? {id,mime,width,height,bytes} : null;
}

function sameMetadata(a, b) {
  return a && b && a.id === b.id && a.mime === b.mime && a.bytes === b.bytes && a.width === b.width && a.height === b.height;
}

/** The HTTP handler authenticates before touching this scope. Circle content
 * has its own filesystem namespace: guessing a private IM attachment's hash
 * does not grant access. Normalization uses the existing Mobile codec/budgets,
 * strips non-pixel metadata, and stores PNGs only.
 */
export function createCircleMedia({home, attachments}) {
  if (typeof home !== 'string' || !home) throw new TypeError('Circle media requires the configured DSH home');
  const base = resolve(home), folder = join(base,'circle-media');

  function checkedRoot() {
    const canonical = realpathSync(base), entry = lstatSync(folder);
    const resolved = realpathSync(folder);
    if (!entry.isDirectory() || resolved !== join(canonical, 'circle-media')) fail(500, 'CIRCLE_MEDIA_STORAGE');
    return resolved;
  }
  const plainFile = stat => stat.isFile() && stat.nlink === 1 && validBytes(stat.size);
  const withMissing = new Set(['CIRCLE_MEDIA_STORAGE']);

  function describe(value) {
    const meta = validMetadata(value);
    if (!meta) return null;
    try {
      const info = lstatSync(join(checkedRoot(), meta.id + '.png'));
      return {...meta,missing:!plainFile(info) || info.size !== meta.bytes};
    } catch (error) {
      if (!absent(error) && !withMissing.has(error.code)) throw error;
      return {...meta,missing:true};
    }
  }

  async function read(id, signal) {
    if (!validId(id)) return null;
    signal?.throwIfAborted();
    let handle;
    try {
      const root = checkedRoot();
      handle = await open(join(root,id + '.png'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const stat = await handle.stat();
      if (!plainFile(stat)) return null;
      const data = Buffer.alloc(stat.size);
      for (let offset = 0; offset < data.length;) {
        signal?.throwIfAborted();
        const {bytesRead} = await handle.read(data, offset, data.length - offset, offset);
        if (!bytesRead) return null;
        offset += bytesRead;
      }
      const extra = await handle.read(Buffer.alloc(1),0,1,data.length);
      if (extra.bytesRead || hash(data) !== id) return null;
      const meta = pngMeta(data,id);
      return meta && {...meta,data};
    } catch (error) {
      if (absent(error) || withMissing.has(error.code)) return null;
      throw error;
    } finally { await handle?.close(); }
  }

  async function upload(body, signal) {
    signal?.throwIfAborted();
    const input = inputImage(body);
    if (!attachments?.prepareImage || !attachments.compression?.run) fail(503, 'CIRCLE_IMAGE_CODEC_UNAVAILABLE');
    let data;
    try {
      const prepared = await attachments.compression.run(() => attachments.prepareImage(input));
      data = prepared.data;
    } catch (error) {
      if (['IMAGE_TOO_LARGE','IMAGE_TOO_MANY_PIXELS','IMAGE_DIMENSION_TOO_LARGE'].includes(error?.code)) fail(413, 'CIRCLE_IMAGE_TOO_LARGE');
      if (error?.code === 'ATTACHMENT_WRITE_FAILED') fail(503, 'CIRCLE_IMAGE_CODEC_UNAVAILABLE');
      fail(422, 'CIRCLE_IMAGE_INVALID');
    }
    signal?.throwIfAborted();
    if (!Buffer.isBuffer(data)) fail(422, 'CIRCLE_IMAGE_INVALID');
    const id = hash(data), meta = pngMeta(data,id);
    if (!meta) fail(422, 'CIRCLE_IMAGE_INVALID');
    await mkdir(folder, { mode:0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
    const root = checkedRoot();
    if (await read(id,signal)) return meta;
    const temp = join(root, randomUUID() + '.tmp');
    const handle = await open(temp, 'wx', 0o600);
    try {
      try { await handle.writeFile(data); await handle.sync(); }
      finally { await handle.close(); }
      signal?.throwIfAborted();
      await rename(temp, join(root,id + '.png')); // same content has the same name; no hard links
      const parent = await open(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try { await parent.sync(); } finally { await parent.close(); }
      return meta;
    } finally {
      await unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
  }

  async function resolveImages(ids = [], signal) {
    if (!Array.isArray(ids) || ids.length > 9 || ids.some(id => !validId(id)) || new Set(ids).size !== ids.length)
      fail(422, 'CIRCLE_IMAGE_REFS');
    const result = [];
    for (const id of ids) {
      const item = await read(id,signal);
      if (!item) fail(422, 'CIRCLE_IMAGE_MISSING');
      const {data:_bytes, ...meta} = item;
      result.push(meta);
    }
    return result;
  }

  async function imageForModel(value, signal) {
    const meta = validMetadata(value);
    if (!meta || typeof attachments?.commitImage !== 'function') return null;
    const item = await read(meta.id,signal);
    if (!sameMetadata(item,meta)) return null;
    let image;
    try { image = decodePng(item.data); }
    catch { return null; }
    const ratio = Math.min(1, 768 / Math.max(image.width,image.height));
    image = resizePng(image,image.width * ratio,image.height * ratio);
    let data = encodePng(image);
    while (data.length > 512 * 1024) {
      signal?.throwIfAborted();
      image = resizePng(image,image.width * 0.75,image.height * 0.75);
      data = encodePng(image);
    }
    const ref = {attachmentId:'sha256:' + hash(data),mediaType:'image/png',bytes:data.length,width:image.width,height:image.height};
    signal?.throwIfAborted();
    // A bounded normalized variant, not the original upload, is registered in
    // the DSH attachment backend for the existing request-time image budget.
    const attachment = await attachments.commitImage({ref,data});
    signal?.throwIfAborted();
    return {type:'image',attachment};
  }

  return {upload,read,describe,resolveImages,imageForModel};
}
