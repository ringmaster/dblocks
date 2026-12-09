// Prototype: colors one model from its picture in the set PDF (see colorize.js
// for the commands). This module reads the model, finds its colors, and writes
// the output files. colorize-scheme.js chooses its filaments.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { inflateSync } from 'node:zlib';
import jpeg from 'jpeg-js';
import { findFiles, findSetPdfs, findSourceStls } from './build-library.js';
import { parseFileName } from './catalog-lib.js';
import { meshCenter } from './colorize-camera.js';
import { analyzeMesh, classicColoring } from './colorize-core.js';
import { hexToRgb, vertexColors } from './colorize-color.js';
import { readStl, triangleNormals } from './colorize-mesh.js';
import { paintedThreeMf, plyFile } from './colorize-files.js';
import { renderColored, sheet } from './colorize-output.js';
import { paperMask, pictureLayer, pictureOnWhite } from './colorize-picture.js';
import { cropPicture, findImages, loadPositions, shrink } from './pdf-pictures.js';
import { convertToClassicGrid } from './regrid.js';
import { withLab } from './colorize-scheme.js';
import { SETS } from './sets.js';

const toolsDir = new URL('.', import.meta.url).pathname;
export const SCHEMES_DIR = join(toolsDir, 'colorize-schemes');

// The filaments of colorize-filaments.json, each with its CIELAB color.
export function loadPalette() {
  return withLab(JSON.parse(readFileSync(join(toolsDir, 'colorize-filaments.json'), 'utf8')).filaments);
}

// Reads a set's scheme file (see colorize-scheme.js), or returns null when there is none.
export function loadScheme(set, dir = SCHEMES_DIR) {
  const path = join(dir, `${set.slug}.json`);
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
}

export { LIGHTNESS_WEIGHT } from './colorize-core.js';

function decodeJpeg(bytes) {
  const image = jpeg.decode(bytes, { useTArray: true, maxMemoryUsageInMB: 1024 });
  image.data = Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength);
  return image;
}

export function setFor(setCode) {
  const set = SETS.find((candidate) => candidate.code === setCode);
  if (!set) throw new Error(`Unknown set ${setCode}.`);
  return set;
}

// The numbers of a set's models that have both an STL file and a stored picture.
export function modelNumbers(setCode, source) {
  const set = setFor(setCode);
  const pictured = new Set(loadPositions(set)?.pictures.map((picture) => picture.number) ?? []);
  const numbers = new Set();
  for (const path of findSourceStls(source)) {
    const parsed = parseFileName(basename(path));
    if (parsed?.set === setCode && pictured.has(parsed.number)) numbers.add(parsed.number);
  }
  return [...numbers].sort();
}

// The path of a model's STL file in the STL folder.
export function stlPath(setCode, number, source) {
  const stl = findSourceStls(source).find((path) => {
    const parsed = parseFileName(basename(path));
    return parsed?.set === setCode && parsed.number === number;
  });
  if (!stl) throw new Error(`No STL file for ${setCode}-${number} in ${source}.`);
  return stl;
}

// The model's STL path, its picture { width, height, data }, the picture's mask
// (one byte per pixel) and caption. A page drawn from layers (see pdf-reader.js)
// gives the picture's own mask; on a page that is one photo, the mask is
// everything that is not paper.
export function loadInputs(setCode, number, source, images = null) {
  const set = setFor(setCode);
  const stl = stlPath(setCode, number, source);
  const pdfPath = findSetPdfs([set], source, findFiles(source, /\.pdf$/i)).get(setCode);
  const positions = loadPositions(set);
  const record = positions?.pictures.find((picture) => picture.number === number);
  if (!pdfPath || !record) throw new Error(`No PDF or stored picture for ${setCode}-${number}.`);
  const page = positions.pages.find((entry) => entry.page === record.page);
  images ??= new Map(findImages(readFileSync(pdfPath)).map((image) => [image.sha256, image.bytes]));
  const layer = pictureLayer(page, record.crop);
  if (layer) {
    const picture = decodeJpeg(images.get(layer.image));
    const mask = inflateSync(images.get(layer.mask.image));
    if (picture.width !== layer.mask.width || picture.height !== layer.mask.height) throw new Error('The picture and its mask differ in size.');
    return { set, stl, picture, mask, caption: record.caption };
  }
  if (!page?.image || !images.has(page.image)) throw new Error(`The page of ${setCode}-${number} is not in the PDF as one image.`);
  const picture = cropPicture(decodeJpeg(images.get(page.image)), record);
  return { set, stl, picture, mask: paperMask(picture), caption: record.caption };
}

// Finds the camera and the colors of one model (analyzeMesh in colorize-core.js).
// Returns everything the output and the filament choice need.
export function analyzeModel({ setCode, number, source, images = null, log = () => {}, onProgress = () => {} }) {
  const { set, stl, picture, mask, caption } = loadInputs(setCode, number, source, images);
  const stlBuffer = readFileSync(stl);
  const mesh = readStl(stlBuffer);
  return { set, code: `${setCode}-${number}`, caption, stl, stlBuffer, picture, mask, mesh, ...analyzeMesh(mesh, picture, mask, { log, onProgress }) };
}

// The classic grid version of an XL block with the block's colors: each triangle
// that lies on the block's surface takes that triangle's color and filament; the
// faces of the cut channels take the outer-side color and its filament.
// Returns null, with the reason logged, when the block does not convert.
export async function classicVersion(analysis, labels, cutLabel, log = () => {}) {
  const converted = await convertToClassicGrid(analysis.stlBuffer);
  if (!converted.ok) {
    log(`no classic grid version: ${converted.reason}`);
    return null;
  }
  const classic = readStl(converted.buffer);
  const { colors, labels: classicLabels, cut } = classicColoring(analysis.mesh, analysis.colors, labels, analysis.outerColor, cutLabel, classic);
  const count = classicLabels.length;
  log(`classic grid version: ${count} triangles, ${cut} on the cut channels`);
  return { mesh: classic, colors, labels: classicLabels, ...triangleNormals(classic) };
}

// The filament color of each triangle, from its label and the filaments [{ hex }].
export function filamentColors(labels, filaments) {
  const out = new Float32Array(labels.length * 3);
  labels.forEach((label, t) => out.set(hexToRgb(filaments[label].hex), t * 3));
  return out;
}

// Draws the model in its filaments from the picture's camera, at most `size` pixels on a side.
export function thumbnail(analysis, labels, filaments, size) {
  const factor = size / Math.max(analysis.picture.width, analysis.picture.height);
  const width = Math.max(1, Math.floor(analysis.picture.width * factor));
  const height = Math.max(1, Math.floor(analysis.picture.height * factor));
  const { camera } = analysis;
  const view = { ...camera, scale: camera.scale * factor, cx: camera.cx * factor, cy: camera.cy * factor };
  return renderColored(analysis.mesh, view, analysis.center, width, height, filamentColors(labels, filaments), analysis.normals);
}

// Writes the output files of one model (see colorize.js). `coloring` is
// { labels, filaments, cutLabel }, as colorize-scheme.js makes it: filaments is
// [{ brand, line, name, code, hex }] in slot order, labels[t] is the slot of
// triangle t from 0, and cutLabel is the slot for the faces the classic grid cuts.
export async function writeModel(analysis, coloring, out, log = () => {}) {
  const { code, caption, mesh, colors, areas, normals, center, camera, picture, mask } = analysis;
  const { labels, filaments, cutLabel } = coloring;
  const totalArea = areas.reduce((sum, area) => sum + area, 0);
  const share = filaments.map((_, i) => areas.reduce((sum, area, t) => sum + (labels[t] === i ? area : 0), 0) / totalArea);
  filaments.forEach((filament, i) => log(`filament ${i + 1}: ${filament.brand} ${filament.line} ${filament.name} ${filament.hex}, ${Math.round(share[i] * 100)}% of the surface`));
  const named = filaments.map((filament) => ({ name: `${filament.brand} ${filament.line} ${filament.name}`, hex: filament.hex }));

  const versions = [{ prefix: code, mesh, colors, labels, areas, normals }];
  const classic = analysis.set.scale === 'xl' ? await classicVersion(analysis, labels, cutLabel, log) : null;
  if (classic) versions.push({ prefix: `${code} classic`, ...classic });

  mkdirSync(out, { recursive: true });
  for (const version of versions) {
    writeFileSync(join(out, `${version.prefix} full color.ply`), plyFile(version.mesh, { vertexColors: vertexColors(version.mesh, version.colors, version.areas) }));
    writeFileSync(join(out, `${version.prefix} filaments.ply`), plyFile(version.mesh, { faceColors: Uint8Array.from(filamentColors(version.labels, filaments)) }));
    writeFileSync(join(out, `${version.prefix} filaments.3mf`), await paintedThreeMf(version.mesh, version.labels, named, `${version.prefix} ${caption}`));
  }

  // Previews at most 540 pixels on the longest side.
  const original = shrink(pictureOnWhite(picture, mask), 540);
  const factor = original.width / picture.width;
  const small = { ...camera, scale: camera.scale * factor, cx: camera.cx * factor, cy: camera.cy * factor };
  const behind = { ...small, yaw: small.yaw + Math.PI };
  const below = { ...small, pitch: -small.pitch };
  const draw = (version, view, perTriangle, viewCenter = center) => renderColored(version.mesh, view, viewCenter, original.width, original.height, perTriangle, version.normals);
  const block = versions[0];
  const rows = [
    [original, draw(block, small, colors), draw(block, small, filamentColors(labels, filaments))],
    [null, draw(block, behind, colors), draw(block, behind, filamentColors(labels, filaments))]
  ];
  if (classic) {
    const classicCenter = meshCenter(classic.mesh);
    rows.push([draw(block, below, colors), draw(classic, below, classic.colors, classicCenter), draw(classic, below, filamentColors(classic.labels, filaments), classicCenter)]);
  }
  writeFileSync(join(out, `${code} preview.jpg`), sheet(rows));
  writeFileSync(join(out, `${code} colorize.json`), JSON.stringify({
    model: `${code} ${caption}`,
    stl: analysis.stl,
    camera: { ...camera, yawDegrees: (camera.yaw * 180) / Math.PI, pitchDegrees: (camera.pitch * 180) / Math.PI },
    outlineFit: analysis.score,
    seenSurface: analysis.seenSurface,
    outerSideColor: analysis.outerColor.map(Math.round),
    classicGridVersion: Boolean(classic),
    filaments: filaments.map(({ brand, line, name, code: colorCode, hex }, i) => ({ slot: i + 1, brand, line, name, code: colorCode, hex, surface: share[i] }))
  }, null, 2) + '\n');
  log(`wrote ${out}`);
}
