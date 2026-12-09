// Prototype: colors one model from its picture in the set PDF.
//
// Usage:
//   node tools/colorize.js <SET> <number> [--out <folder>] [--filaments <count>]
//   node tools/colorize.js UD 044 --out ~/Downloads/UD-044-colors
//
// Steps:
//   1. Reads the model's STL file from stlFolder in dblocks.config.json, and its
//      picture from the set PDF, using the stored picture positions. A page
//      drawn from layers (see pdf-reader.js) gives the picture's own mask; on a
//      page that is one photo, the mask is everything that is not paper.
//   2. Finds the camera of the picture by matching the model's outline to the
//      mask (colorize-camera.js).
//   3. Gives each triangle the camera sees the color under it in the picture.
//      Hidden triangles on the outer sides and bottom take the color of the seen
//      outer sides, since a block's base and wall backs are one material. Other
//      hidden triangles take the color of the nearest seen one (colorize-color.js).
//   4. Chooses filaments from colorize-filaments.json and paints each triangle
//      with the nearest one.
//   5. For an XL set, converts the block for the classic grid (regrid.js) and
//      gives each triangle of the result the colors of the block's surface it
//      lies on; the faces of the cut channels take the outer-side color.
//
// Writes to the output folder:
//   <code> full color.ply       a color per vertex, as a painting reference
//   <code> filaments.ply        a filament color per triangle, for a viewer
//   <code> filaments.3mf        each triangle painted with its filament, for Snapmaker Orca;
//                               add filaments 2 to 4 in the colors colorize.json lists
//   <code> classic ...          the same three files for the classic grid version (XL sets)
//   <code> preview.jpg          row 1: the picture, then both versions from the picture's camera;
//                               row 2: both versions from behind;
//                               row 3 (XL sets): from below, the block, then the classic version in both
//   <code> colorize.json        the camera, how well it fits, and the filaments

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import jpeg from 'jpeg-js';
import { findFiles, findSetPdfs, findSourceStls } from './build-library.js';
import { parseFileName } from './catalog-lib.js';
import { fitCamera, meshCenter, rasterize } from './colorize-camera.js';
import {
  assignFilaments, choosePalette, colorOuterSides, evenHiddenPlanes, fillHidden, hexToRgb, outerSides,
  sampleColors, seenHistogram, smoothLabels, vertexColors
} from './colorize-color.js';
import { readStl, surfaceMatches, triangleNeighbors, triangleNormals } from './colorize-mesh.js';
import { paintedThreeMf, plyFile, renderColored, sheet } from './colorize-output.js';
import { paperMask, pictureLayer, pictureOnWhite, shrinkEdges } from './colorize-picture.js';
import { loadConfig } from './config.js';
import { cropPicture, findImages, loadPositions, shrink } from './pdf-pictures.js';
import { convertToClassicGrid } from './regrid.js';
import { SETS } from './sets.js';

const toolsDir = new URL('.', import.meta.url).pathname;

// How much lightness counts when matching a color to a filament, against hue and
// saturation. The pictures are lit and shaded, so one material shows in many
// lightnesses; a low weight keeps them on one filament.
const LIGHTNESS_WEIGHT = 0.3;

function decodeJpeg(bytes) {
  const image = jpeg.decode(bytes, { useTArray: true, maxMemoryUsageInMB: 1024 });
  image.data = Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength);
  return image;
}

// The model's set, STL path, picture { width, height, data } and mask (one byte per pixel).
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
  const page = positions.pages.find((entry) => entry.page === record.page);
  const images = new Map(findImages(readFileSync(pdfPath)).map((image) => [image.sha256, image.bytes]));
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

// The classic grid version of an XL block with the block's colors: each triangle
// that lies on the block's surface takes that triangle's color and filament;
// the faces of the cut channels take `cutColor` and its nearest filament.
// Returns null, with the reason logged, when the block does not convert.
async function classicVersion(stlBuffer, mesh, colors, labels, chosen, cutColor, log) {
  const converted = await convertToClassicGrid(stlBuffer);
  if (!converted.ok) {
    log(`no classic grid version: ${converted.reason}`);
    return null;
  }
  const classic = readStl(converted.buffer);
  // convertToClassicGrid moves the block's bottom to z = 0.
  let bottom = Infinity;
  for (let i = 2; i < mesh.vertices.length; i += 3) bottom = Math.min(bottom, mesh.vertices[i]);
  const matches = surfaceMatches(mesh, classic, { offset: [0, 0, bottom] });
  const count = classic.indices.length / 3;
  const classicColors = new Float32Array(count * 3);
  const classicLabels = new Uint8Array(count);
  const cutLabel = assignFilaments(Float32Array.from(cutColor), chosen, LIGHTNESS_WEIGHT)[0];
  let cut = 0;
  for (let t = 0; t < count; t++) {
    const match = matches[t];
    if (match >= 0) {
      classicColors.set(colors.subarray(match * 3, match * 3 + 3), t * 3);
      classicLabels[t] = labels[match];
    } else {
      classicColors.set(cutColor, t * 3);
      classicLabels[t] = cutLabel;
      cut++;
    }
  }
  log(`classic grid version: ${count} triangles, ${cut} on the cut channels`);
  return { mesh: classic, colors: classicColors, labels: classicLabels };
}

export async function colorize({ setCode, number, out, filamentCount = 4, source, log = console.log }) {
  const { set, stl, picture, mask, caption } = loadInputs(setCode, number, source);
  const code = `${setCode}-${number}`;
  log(`${code} ${caption}: ${stl}`);
  const stlBuffer = readFileSync(stl);
  const mesh = readStl(stlBuffer);
  const count = mesh.indices.length / 3;
  log(`${count} triangles; finding the camera in a ${picture.width} x ${picture.height} picture`);
  const outline = Uint8Array.from(mask, (a) => (a > 128 ? 1 : 0));
  const { camera, score, center } = fitCamera(mesh, outline, picture.width, picture.height, { log });
  log(`camera fits the outline with intersection over union ${score.toFixed(4)}`);

  const { normals, areas } = triangleNormals(mesh);
  const neighbors = triangleNeighbors(mesh);
  const raster = rasterize(mesh, camera, picture.width, picture.height, center);
  const sampleMask = shrinkEdges(mask, picture.width, picture.height, 2);
  const { colors, seen } = sampleColors(mesh, camera, center, raster, picture, sampleMask, normals);
  const inPicture = Uint8Array.from(seen);
  const seenArea = areas.reduce((sum, area, t) => sum + (seen[t] ? area : 0), 0);
  const totalArea = areas.reduce((sum, area) => sum + area, 0);
  log(`the picture shows ${Math.round((100 * seenArea) / totalArea)}% of the surface`);
  const outerColor = colorOuterSides(colors, seen, outerSides(mesh, normals), areas) ?? [128, 128, 128];
  log(`outer sides: ${outerColor.map(Math.round).join(', ')}`);
  fillHidden(colors, seen, neighbors);
  log(`evened ${evenHiddenPlanes(colors, seen, neighbors, normals, areas)} hidden flat areas`);

  const palette = JSON.parse(readFileSync(join(toolsDir, 'colorize-filaments.json'), 'utf8')).filaments;
  const chosen = choosePalette(seenHistogram(colors, inPicture, areas), palette, filamentCount, LIGHTNESS_WEIGHT);
  const labels = smoothLabels(assignFilaments(colors, chosen, LIGHTNESS_WEIGHT), neighbors, areas, 5, filamentCount);
  const share = chosen.map((_, i) => areas.reduce((sum, area, t) => sum + (labels[t] === i ? area : 0), 0) / totalArea);
  chosen.forEach((filament, i) => log(`filament ${i + 1}: ${filament.brand} ${filament.line} ${filament.name} ${filament.hex}, ${Math.round(share[i] * 100)}% of the surface`));
  const filamentNames = chosen.map((filament) => ({ name: `${filament.brand} ${filament.line} ${filament.name}`, hex: filament.hex }));
  const filamentColorsOf = (triangleLabels) => {
    const out = new Float32Array(triangleLabels.length * 3);
    triangleLabels.forEach((label, t) => out.set(hexToRgb(chosen[label].hex), t * 3));
    return out;
  };

  const versions = [{ prefix: code, mesh, colors, labels, areas, normals }];
  const classic = set.scale === 'xl' ? await classicVersion(stlBuffer, mesh, colors, labels, chosen, outerColor, log) : null;
  if (classic) versions.push({ prefix: `${code} classic`, ...classic, ...triangleNormals(classic.mesh) });

  mkdirSync(out, { recursive: true });
  for (const version of versions) {
    writeFileSync(join(out, `${version.prefix} full color.ply`), plyFile(version.mesh, { vertexColors: vertexColors(version.mesh, version.colors, version.areas) }));
    writeFileSync(join(out, `${version.prefix} filaments.ply`), plyFile(version.mesh, { faceColors: Uint8Array.from(filamentColorsOf(version.labels)) }));
    writeFileSync(join(out, `${version.prefix} filaments.3mf`), paintedThreeMf(version.mesh, version.labels, filamentNames, `${version.prefix} ${caption}`));
  }

  // Previews at most 540 pixels on the longest side.
  const original = shrink(pictureOnWhite(picture, mask), 540);
  const factor = original.width / picture.width;
  const small = { ...camera, scale: camera.scale * factor, cx: camera.cx * factor, cy: camera.cy * factor };
  const behind = { ...small, yaw: small.yaw + Math.PI };
  const below = { ...small, pitch: -small.pitch };
  const draw = (version, view, perTriangle, viewCenter = center) => renderColored(version.mesh, view, viewCenter, original.width, original.height, perTriangle, version.normals);
  const [block] = versions;
  const rows = [
    [original, draw(block, small, colors), draw(block, small, filamentColorsOf(labels))],
    [null, draw(block, behind, colors), draw(block, behind, filamentColorsOf(labels))]
  ];
  if (classic) {
    const classicVersionEntry = versions[1];
    const classicCenter = meshCenter(classic.mesh);
    rows.push([draw(block, below, colors), draw(classicVersionEntry, below, classic.colors, classicCenter), draw(classicVersionEntry, below, filamentColorsOf(classic.labels), classicCenter)]);
  }
  writeFileSync(join(out, `${code} preview.jpg`), sheet(rows));
  writeFileSync(join(out, `${code} colorize.json`), JSON.stringify({
    model: `${code} ${caption}`,
    stl,
    camera: { ...camera, yawDegrees: (camera.yaw * 180) / Math.PI, pitchDegrees: (camera.pitch * 180) / Math.PI },
    outlineFit: score,
    seenSurface: seenArea / totalArea,
    outerSideColor: outerColor.map(Math.round),
    classicGridVersion: Boolean(classic),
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
