// Prototype: worker thread for `node tools/colorize.js scheme` (see colorize.js).
// It handles one model and exits, so the memory of the large meshes is freed.
//
// Input (workerData):
//   { mode: 'analyze', setCode, number, source, cacheDir }
//     Finds the model's camera and colors (analyzeModel) and saves them in the
//     cache folder: <code>.json with the camera, fit and color bins, and
//     <code>.rgb with the color of each triangle, 3 bytes per triangle.
//   { mode: 'thumbnail', setCode, number, source, cacheDir, scheme, maxFilaments, size, outPath }
//     Colors the cached model with the scheme and writes a JPEG thumbnail.
// Output (message): { ok: true, ...details } or { ok: false, reason }

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import jpeg from 'jpeg-js';
import { triangleNeighbors, readStl, triangleNormals } from './colorize-mesh.js';
import { analyzeModel, LIGHTNESS_WEIGHT, stlPath, thumbnail } from './colorize-model.js';
import { colorWithScheme, filamentName, loadPalette } from './colorize-scheme.js';

function analyze({ setCode, number, source, cacheDir }) {
  const analysis = analyzeModel({ setCode, number, source });
  const { code, caption, camera, center, score, seenSurface, outerColor, bins, picture, colors } = analysis;
  writeFileSync(join(cacheDir, `${code}.rgb`), Uint8Array.from(colors, (value) => Math.round(value)));
  writeFileSync(join(cacheDir, `${code}.json`), JSON.stringify({ code, caption, fit: score, seenSurface, outerColor, camera, center, picture: { width: picture.width, height: picture.height }, bins }));
  return { code, fit: score };
}

function drawThumbnail({ setCode, number, source, cacheDir, scheme, maxFilaments, size, outPath }) {
  const code = `${setCode}-${number}`;
  const cached = JSON.parse(readFileSync(join(cacheDir, `${code}.json`), 'utf8'));
  const mesh = readStl(readFileSync(stlPath(setCode, number, source)));
  const { normals, areas } = triangleNormals(mesh);
  const colors = Float32Array.from(readFileSync(join(cacheDir, `${code}.rgb`)));
  const coloring = colorWithScheme({ colors, areas, neighbors: triangleNeighbors(mesh), outerColor: cached.outerColor }, scheme, loadPalette(), maxFilaments, LIGHTNESS_WEIGHT);
  const analysis = { mesh, normals, camera: cached.camera, center: cached.center, picture: cached.picture };
  const image = thumbnail(analysis, coloring.labels, coloring.filaments, size);
  writeFileSync(outPath, Buffer.from(jpeg.encode(image, 85).data));
  const total = areas.reduce((sum, area) => sum + area, 0);
  const share = coloring.filaments.map((_, slot) => areas.reduce((sum, area, t) => sum + (coloring.labels[t] === slot ? area : 0), 0) / total);
  return { code, filaments: coloring.filaments.map((filament, slot) => ({ name: filamentName(filament), hex: filament.hex, share: share[slot] })) };
}

try {
  const result = workerData.mode === 'analyze' ? analyze(workerData) : drawThumbnail(workerData);
  parentPort.postMessage({ ok: true, ...result });
} catch (error) {
  parentPort.postMessage({ ok: false, reason: error.message });
}
