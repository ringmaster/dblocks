// Cuts the model pictures out of a set PDF from stored picture positions, on any system.
//
// Finding the pictures needs macOS Vision (tools/extract-pdf-thumbs.swift).
// That tool can also save where it found each picture. The positions are kept
// in tools/stored/pictures/<set slug>.json, one file per set, for the exact PDF
// they were made from. When a set PDF has the same SHA-256, this module crops the
// same pictures without Vision and without rendering the PDF:
//
//   1. Most set PDFs store each page as one JPEG image that fills the page,
//      as is in the PDF (a DCTDecode image stream). findImages finds those
//      streams by scanning the file, and identifies each one by its SHA-256.
//   2. The page's JPEG is decoded with jpeg-js. A page that is drawn from
//      several images instead (see pdf-reader.js) is drawn again from its
//      stored layers by drawLayers.
//   3. Each picture is cropped, the text boxes in it are covered with paper
//      color, and it is shrunk and saved as JPEG, as the Swift tool does.
//
// The stored positions file is { set, pdf: { name, bytes, sha256 }, pages, pictures }.
// `pages` and `pictures` are described in tools/extract-pdf-thumbs.swift.
// A page without a single image can also have `layers`, the images it draws,
// as pageLayers in pdf-reader.js lists them. `width` and `height` are then the
// page size in pixels that the crops were measured on.
// The positions hold no picture data; they are fractions of the page size.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import jpeg from 'jpeg-js';
import { imageStreams, readPdf } from './pdf-reader.js';

export const POSITIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), 'stored', 'pictures');

// The same sizes as tools/extract-pdf-thumbs.swift.
export const THUMB_MAX_SIDE = 480;
export const THUMB_QUALITY = 82;

export function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

// The path of a set's stored picture positions file.
export function positionsPath(set, dir = POSITIONS_DIR) {
  return join(dir, `${set.slug}.json`);
}

// Reads the stored picture positions for a set, or returns null when there are none.
export function loadPositions(set, dir = POSITIONS_DIR) {
  const path = positionsPath(set, dir);
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
}

// Writes a file under a temporary name, then renames it, so a server never
// sends a half-written file.
export function writeFileAtomic(path, data) {
  const temporary = `${path}.${process.pid}.part`;
  writeFileSync(temporary, data);
  renameSync(temporary, path);
}

// Returns each image stream in a PDF as { sha256, bytes }, where `bytes` is
// the stream as stored: a JPEG file for a page or layer image, or the
// compressed bytes of a soft mask. See pdf-reader.js for how streams are found.
export function findImages(pdf) {
  return imageStreams(readPdf(pdf)).map(({ sha256, bytes }) => ({ sha256, bytes }));
}

// Fractions of the page [x, y, width, height] to whole pixels, rounded outward,
// as CGRect.integral does, and kept on the page.
export function pixelRect([x, y, width, height], page) {
  const left = Math.max(0, Math.floor(x * page.width));
  const top = Math.max(0, Math.floor(y * page.height));
  const right = Math.min(page.width, Math.ceil((x + width) * page.width));
  const bottom = Math.min(page.height, Math.ceil((y + height) * page.height));
  return { left, top, right: Math.max(left, right), bottom: Math.max(top, bottom) };
}

// Cuts `picture.crop` out of the page and covers each `picture.hide` box with
// the color of its sample point on the page. Images are { width, height, data }
// with 4 bytes (RGBA) per pixel, as jpeg-js decodes them.
export function cropPicture(page, picture) {
  const { left, top, right, bottom } = pixelRect(picture.crop, page);
  const width = right - left;
  const height = bottom - top;
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    page.data.copy(data, y * width * 4, ((top + y) * page.width + left) * 4, ((top + y) * page.width + right) * 4);
  }
  for (const { box, sample } of picture.hide ?? []) {
    const sx = Math.min(page.width - 1, Math.max(0, Math.floor(sample[0] * page.width)));
    const sy = Math.min(page.height - 1, Math.max(0, Math.floor(sample[1] * page.height)));
    const color = page.data.subarray((sy * page.width + sx) * 4, (sy * page.width + sx) * 4 + 4);
    const fill = pixelRect(box, page);
    for (let y = Math.max(fill.top, top); y < Math.min(fill.bottom, bottom); y++) {
      for (let x = Math.max(fill.left, left); x < Math.min(fill.right, right); x++) {
        color.copy(data, ((y - top) * width + (x - left)) * 4);
      }
    }
  }
  return { width, height, data };
}

// Shrinks an image so its longest side is at most `maxSide`. Each new pixel is
// the average of the pixels it covers. Smaller images are returned unchanged.
export function shrink(image, maxSide = THUMB_MAX_SIDE) {
  const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
  if (scale === 1) return image;
  const width = Math.max(1, Math.floor(image.width * scale));
  const height = Math.max(1, Math.floor(image.height * scale));
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor((y * image.height) / height);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * image.height) / height));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor((x * image.width) / width);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * image.width) / width));
      const sum = [0, 0, 0, 0];
      for (let sy = y0; sy < y1; sy++) {
        for (let sx = x0; sx < x1; sx++) {
          const offset = (sy * image.width + sx) * 4;
          for (let c = 0; c < 4; c++) sum[c] += image.data[offset + c];
        }
      }
      const count = (y1 - y0) * (x1 - x0);
      for (let c = 0; c < 4; c++) data[(y * width + x) * 4 + c] = Math.round(sum[c] / count);
    }
  }
  return { width, height, data };
}

// The thumbs.json records of the positions: { caption, file, number, page, section }.
export function pictureRecords(positions) {
  return positions.pictures.map(({ caption, file, number, page, section }) => ({ caption, file, number, page, section }));
}

// The SHA-256 of each image a stored page needs, or null when it has none.
export function imagesOfPage(entry) {
  if (entry?.image) return [entry.image];
  if (entry?.layers) return entry.layers.flatMap((layer) => (layer.mask ? [layer.image, layer.mask.image] : [layer.image]));
  return null;
}

function decodeJpeg(bytes) {
  const image = jpeg.decode(bytes, { useTArray: true, maxMemoryUsageInMB: 1024 });
  image.data = Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength);
  return image;
}

// Draws a stored page from its layers on white, as the page is rendered for
// text recognition. Each layer is scaled to its rect by taking the nearest
// pixel, and blended with its soft mask. `images` maps SHA-256 to the bytes
// that findImages returns. Text and vector drawings are not drawn.
export function drawLayers(entry, images) {
  const { width, height } = entry;
  const page = { width, height, data: Buffer.alloc(width * height * 4, 255) };
  for (const layer of entry.layers) {
    const picture = decodeJpeg(images.get(layer.image));
    const mask = layer.mask ? inflateSync(images.get(layer.mask.image)) : null;
    if (mask && mask.length < layer.mask.width * layer.mask.height) throw new Error('A soft mask is shorter than its size.');
    const [x, y, w, h] = [layer.rect[0] * width, layer.rect[1] * height, layer.rect[2] * width, layer.rect[3] * height];
    for (let py = Math.max(0, Math.floor(y)); py < Math.min(height, Math.ceil(y + h)); py++) {
      let v = (py + 0.5 - y) / h;
      if (v < 0 || v >= 1) continue;
      if (layer.flipY) v = 1 - v;
      const sy = Math.min(picture.height - 1, Math.floor(v * picture.height));
      const my = mask ? Math.min(layer.mask.height - 1, Math.floor(v * layer.mask.height)) : 0;
      for (let px = Math.max(0, Math.floor(x)); px < Math.min(width, Math.ceil(x + w)); px++) {
        let u = (px + 0.5 - x) / w;
        if (u < 0 || u >= 1) continue;
        if (layer.flipX) u = 1 - u;
        const sx = Math.min(picture.width - 1, Math.floor(u * picture.width));
        const alpha = mask ? mask[my * layer.mask.width + Math.min(layer.mask.width - 1, Math.floor(u * layer.mask.width))] / 255 : 1;
        if (alpha === 0) continue;
        const from = (sy * picture.width + sx) * 4;
        const to = (py * width + px) * 4;
        for (let c = 0; c < 3; c++) page.data[to + c] = Math.round(picture.data[from + c] * alpha + page.data[to + c] * (1 - alpha));
      }
    }
  }
  return page;
}

// Checks that `pdf` (the file's bytes) is the PDF the positions were made from,
// and that it holds the image of every page with a picture.
// Returns { ok: true, images } with the images by SHA-256, or { ok: false, reason }.
export function checkPdf(positions, pdf) {
  if (!positions) return { ok: false, reason: 'no stored picture positions' };
  if (sha256(pdf) !== positions.pdf.sha256) return { ok: false, reason: 'the PDF is not the one the stored picture positions were made from' };
  const images = new Map(findImages(pdf).map((image) => [image.sha256, image.bytes]));
  const entryFor = new Map(positions.pages.map((entry) => [entry.page, entry]));
  const pages = [...new Set(positions.pictures.map((picture) => picture.page))];
  const missing = pages.filter((page) => {
    const hashes = imagesOfPage(entryFor.get(page));
    return !hashes || hashes.some((hash) => !images.has(hash));
  });
  if (missing.length > 0) return { ok: false, reason: `the PDF has no stored image for page ${missing.join(', ')}` };
  return { ok: true, images };
}

// Cuts every picture on one page into `outDir`. `images` maps SHA-256 to JPEG
// bytes, as findImages finds them. Returns the number of pictures written,
// or throws when the page image is missing.
export function cutPage(positions, images, pageNumber, outDir) {
  const entry = positions.pages.find((page) => page.page === pageNumber);
  const hashes = imagesOfPage(entry);
  if (!hashes || hashes.some((hash) => !images.has(hash))) throw new Error(`The PDF has no stored image for page ${pageNumber}.`);
  const page = entry.image ? decodeJpeg(images.get(entry.image)) : drawLayers(entry, images);
  mkdirSync(outDir, { recursive: true });
  const pictures = positions.pictures.filter((picture) => picture.page === pageNumber);
  for (const picture of pictures) {
    writeFileAtomic(join(outDir, picture.file), jpeg.encode(shrink(cropPicture(page, picture)), THUMB_QUALITY).data);
  }
  return pictures.length;
}

// Cuts every picture of one set PDF into `outDir` and writes thumbs.json, in
// the same format as tools/extract-pdf-thumbs.swift.
// Returns { ok: true, count } or, when nothing was written, { ok: false, reason }.
export function picturesFromPositions(positions, pdfPath, outDir) {
  if (!positions) return { ok: false, reason: 'no stored picture positions' };
  const check = checkPdf(positions, readFileSync(pdfPath));
  if (!check.ok) return check;
  for (const pageNumber of new Set(positions.pictures.map((picture) => picture.page))) cutPage(positions, check.images, pageNumber, outDir);
  const records = pictureRecords(positions);
  writeFileAtomic(join(outDir, 'thumbs.json'), JSON.stringify(records, null, 2));
  return { ok: true, count: records.length };
}
