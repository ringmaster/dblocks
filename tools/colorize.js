// Prototype: colors one model from its picture in the set PDF.
//
// Usage:
//   node tools/colorize.js <SET> <number> [--out <folder>] [--filaments <count>]
//   node tools/colorize.js MJ 177 --out ~/Downloads/MJ-177-colors
//
// Steps:
//   1. Reads the model's STL file from stlFolder in dblocks.config.json, and its
//      picture and transparency mask from the set PDF, using the stored picture
//      positions. Only pages drawn from layers (see pdf-reader.js) have a mask,
//      so this works only for sets such as Maxi Jungle.
//   2. Finds the camera of the picture by matching the model's outline to the
//      mask (colorize-camera.js).
//   3. Gives each triangle the camera sees the color under it in the picture, and
//      each hidden triangle the color of the nearest seen one (colorize-color.js).
//   4. Chooses filaments from colorize-filaments.json and paints each triangle
//      with the nearest one.
//
// Writes to the output folder:
//   <code> full color.ply       a color per vertex, as a painting reference
//   <code> filaments.ply        a filament color per triangle, for a viewer
//   <code> filaments.3mf        each triangle painted with its filament, for Snapmaker Orca;
//                               add filaments 2 to 4 in the colors colorize.json lists
//   <code> preview.jpg          the picture, then both versions from the picture's
//                               camera; below, both versions from behind
//   <code> colorize.json        the camera, how well it fits, and the filaments

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import jpeg from 'jpeg-js';
import { findFiles, findSetPdfs, findSourceStls } from './build-library.js';
import { parseFileName } from './catalog-lib.js';
import { fitCamera, rasterize } from './colorize-camera.js';
import { assignFilaments, choosePalette, evenHiddenPlanes, fillHidden, hexToRgb, sampleColors, seenHistogram, smoothLabels, vertexColors } from './colorize-color.js';
import { triangleNeighbors, readStl, triangleNormals } from './colorize-mesh.js';
import { paintedThreeMf, plyFile, renderColored, sheet } from './colorize-output.js';
import { loadConfig } from './config.js';
import { findImages, loadPositions, shrink } from './pdf-pictures.js';
import { SETS } from './sets.js';

const toolsDir = new URL('.', import.meta.url).pathname;

// How much lightness counts when matching a color to a filament, against hue and
// saturation. The pictures are lit and shaded, so one material shows in many
// lightnesses; a low weight keeps them on one filament.
const LIGHTNESS_WEIGHT = 0.3;

// The layer of a stored page that holds a picture: the masked layer whose rect
// contains the middle of the picture's crop.
export function pictureLayer(page, crop) {
  const x = crop[0] + crop[2] / 2;
  const y = crop[1] + crop[3] / 2;
  return page.layers?.find((layer) => layer.mask && x >= layer.rect[0] && x <= layer.rect[0] + layer.rect[2] && y >= layer.rect[1] && y <= layer.rect[1] + layer.rect[3]) ?? null;
}

// The model's STL path, picture { width, height, data } and mask alpha (one byte per pixel).
function loadInputs(setCode, number, source) {
  const set = SETS.find((candidate) => candidate.code === setCode);
  if (!set) throw new Error(`Unknown set ${setCode}.`);
  const stl = findSourceStls(source).find((path) => {
    const parsed = parseFileName(basename(path));
    return parsed?.set === setCode && parsed.number === number;
  });
  if (!stl) throw new Error(`No STL file for ${setCode}-${number} in ${source}.`);
  const pdfPath = findSetPdfs([set], source, findFiles(source, /\.pdf$/i)).get(setCode);
  const positions = loadPositions(set);
  const record = positions?.pictures.find((picture) => picture.number === number);
  if (!pdfPath || !record) throw new Error(`No PDF or stored picture for ${setCode}-${number}.`);
  const layer = pictureLayer(positions.pages.find((page) => page.page === record.page), record.crop);
  if (!layer) throw new Error(`The picture of ${setCode}-${number} has no transparency mask. Only pages drawn from layers have one.`);
  const images = new Map(findImages(readFileSync(pdfPath)).map((image) => [image.sha256, image.bytes]));
  const picture = jpeg.decode(images.get(layer.image), { useTArray: true });
  picture.data = Buffer.from(picture.data.buffer, picture.data.byteOffset, picture.data.byteLength);
  const alpha = inflateSync(images.get(layer.mask.image));
  if (picture.width !== layer.mask.width || picture.height !== layer.mask.height) throw new Error('The picture and its mask differ in size.');
  return { stl, picture, alpha, caption: record.caption };
}

// The picture on white, using its mask.
function pictureOnWhite(picture, alpha) {
  const data = Buffer.alloc(picture.data.length, 255);
  for (let pixel = 0; pixel < alpha.length; pixel++) {
    const a = alpha[pixel] / 255;
    for (let c = 0; c < 3; c++) data[pixel * 4 + c] = Math.round(picture.data[pixel * 4 + c] * a + 255 * (1 - a));
  }
  return { width: picture.width, height: picture.height, data };
}

export async function colorize({ setCode, number, out, filamentCount = 4, source, log = console.log }) {
  const { stl, picture, alpha, caption } = loadInputs(setCode, number, source);
  const code = `${setCode}-${number}`;
  log(`${code} ${caption}: ${stl}`);
  const mesh = readStl(readFileSync(stl));
  const count = mesh.indices.length / 3;
  log(`${count} triangles; finding the camera`);
  const mask = Uint8Array.from(alpha, (a) => (a > 128 ? 1 : 0));
  const { camera, score, center } = fitCamera(mesh, mask, picture.width, picture.height, { log });
  log(`camera fits the outline with intersection over union ${score.toFixed(4)}`);

  const { normals, areas } = triangleNormals(mesh);
  const neighbors = triangleNeighbors(mesh);
  const raster = rasterize(mesh, camera, picture.width, picture.height, center);
  const { colors, seen } = sampleColors(mesh, camera, center, raster, picture, alpha, normals);
  const seenCount = seen.reduce((sum, value) => sum + value, 0);
  const seenArea = areas.reduce((sum, area, t) => sum + (seen[t] ? area : 0), 0);
  const totalArea = areas.reduce((sum, area) => sum + area, 0);
  log(`the picture shows ${seenCount} triangles, ${Math.round((100 * seenArea) / totalArea)}% of the surface; filling the rest`);
  fillHidden(colors, seen, neighbors);
  log(`evened ${evenHiddenPlanes(colors, seen, neighbors, normals, areas)} hidden flat areas`);

  const palette = JSON.parse(readFileSync(join(toolsDir, 'colorize-filaments.json'), 'utf8')).filaments;
  const chosen = choosePalette(seenHistogram(colors, seen, areas), palette, filamentCount, LIGHTNESS_WEIGHT);
  const labels = smoothLabels(assignFilaments(colors, chosen, LIGHTNESS_WEIGHT), neighbors, areas, 5, filamentCount);
  const filamentColors = new Float32Array(count * 3);
  const faceBytes = new Uint8Array(count * 3);
  for (let t = 0; t < count; t++) {
    const rgb = hexToRgb(chosen[labels[t]].hex);
    filamentColors.set(rgb, t * 3);
    faceBytes.set(rgb, t * 3);
  }
  const share = chosen.map((_, i) => areas.reduce((sum, area, t) => sum + (labels[t] === i ? area : 0), 0) / totalArea);
  chosen.forEach((filament, i) => log(`filament ${i + 1}: ${filament.brand} ${filament.line} ${filament.name} ${filament.hex}, ${Math.round(share[i] * 100)}% of the surface`));

  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, `${code} full color.ply`), plyFile(mesh, { vertexColors: vertexColors(mesh, colors, areas) }));
  writeFileSync(join(out, `${code} filaments.ply`), plyFile(mesh, { faceColors: faceBytes }));
  writeFileSync(join(out, `${code} filaments.3mf`), paintedThreeMf(mesh, labels, chosen.map((filament) => ({ name: `${filament.brand} ${filament.line} ${filament.name}`, hex: filament.hex })), `${code} ${caption}`));

  // Previews at most 540 pixels on the longest side.
  const original = shrink(pictureOnWhite(picture, alpha), 540);
  const factor = original.width / picture.width;
  const small = { ...camera, scale: camera.scale * factor, cx: camera.cx * factor, cy: camera.cy * factor };
  const behind = { ...small, yaw: small.yaw + Math.PI };
  const draw = (view, perTriangle) => renderColored(mesh, view, center, original.width, original.height, perTriangle, normals);
  writeFileSync(join(out, `${code} preview.jpg`), sheet([
    [original, draw(small, colors), draw(small, filamentColors)],
    [null, draw(behind, colors), draw(behind, filamentColors)]
  ]));
  writeFileSync(join(out, `${code} colorize.json`), JSON.stringify({
    model: `${code} ${caption}`,
    stl,
    camera: { ...camera, yawDegrees: (camera.yaw * 180) / Math.PI, pitchDegrees: (camera.pitch * 180) / Math.PI },
    outlineFit: score,
    seenTriangles: seenCount,
    seenSurface: seenArea / totalArea,
    filaments: chosen.map(({ brand, line, name, code: colorCode, hex }, i) => ({ slot: i + 1, brand, line, name, code: colorCode, hex, surface: share[i] }))
  }, null, 2) + '\n');
  log(`wrote ${out}`);
}

async function main(argv) {
  const [setCode, number] = argv.filter((arg, i) => !arg.startsWith('--') && !argv[i - 1]?.startsWith('--'));
  const option = (name) => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  if (!setCode || !/^\d{3}$/.test(number ?? '')) {
    console.error('Usage: node tools/colorize.js <SET> <number> [--out <folder>] [--filaments <count>]');
    process.exit(1);
  }
  const config = loadConfig();
  const out = resolve((option('--out') ?? join('colorize-out', `${setCode}-${number}`)).replace(/^~(?=\/)/, homedir()));
  await colorize({ setCode, number, out, filamentCount: Number(option('--filaments') ?? 4), source: config.stlFolder });
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
