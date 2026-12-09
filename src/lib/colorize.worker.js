// Colors one model from its picture, in a background thread (see colorize.js).
// It uses the same code as `node tools/colorize.js` (tools/colorize-core.js and
// the modules it uses), with the files the library serves: the STL file, the
// cut picture, and for an XL block its classic grid version.
//
// The set's filament scheme comes from tools/colorize-schemes/, which is built
// into the page. A set without a scheme gets the filaments that best fit the
// model's own picture.
//
// Message in:   { type: 'start', job }
//               job: { title, setCode, stlUrl, stlBytes, triangles, pictureUrl,
//                      classicUrl, classicBytes, maxFilaments }
//               classicUrl is null for a block with no classic grid version.
//               { type: '3mf', version }  version is 'standard' or 'classic'
// Messages out: { type: 'progress', fraction, label }
//               { type: 'done', fit, scheme, filaments, versions }
//                 filaments: [{ name, hex, share }] in slot order
//                 versions: { standard, classic? }, each { fullColor, filaments }:
//                 ArrayBuffers of PLY files, Y-up for Online 3D Viewer
//               { type: '3mf', version, blob }
//               { type: 'error', message }

import { hexToRgb, vertexColors } from '../../tools/colorize-color.js';
import { analyzeMesh, classicColoring, LIGHTNESS_WEIGHT } from '../../tools/colorize-core.js';
import filamentFile from '../../tools/colorize-filaments.json';
import { paintedThreeMf, plyFile } from '../../tools/colorize-files.js';
import { readStl, triangleNormals } from '../../tools/colorize-mesh.js';
import { paperMask } from '../../tools/colorize-picture.js';
import { colorWithoutScheme, colorWithScheme, filamentName, withLab } from '../../tools/colorize-scheme.js';
import { planProgress, stepPlan } from './colorizeProgress.js';

const SCHEMES = Object.values(import.meta.glob('../../tools/colorize-schemes/*.json', { eager: true, import: 'default' }));
const PALETTE = withLab(filamentFile.filaments);

// What the 3MF downloads need, kept after a job is done.
let finished = null;

async function download(url, bytes, onFraction) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url.split('/').pop()} could not be downloaded (HTTP ${response.status}).`);
  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.byteLength;
    if (bytes) onFraction(received / bytes);
  }
  const out = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

// The picture as RGBA { width, height, data }.
async function decodePicture(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`The picture could not be downloaded (HTTP ${response.status}).`);
  const bitmap = await createImageBitmap(await response.blob());
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext('2d');
  context.drawImage(bitmap, 0, 0);
  return { width: bitmap.width, height: bitmap.height, data: context.getImageData(0, 0, bitmap.width, bitmap.height).data };
}

function filamentFaceColors(labels, filaments) {
  const rgb = filaments.map((filament) => hexToRgb(filament.hex));
  const out = new Uint8Array(labels.length * 3);
  labels.forEach((label, t) => out.set(rgb[label], t * 3));
  return out;
}

function plyFiles(mesh, colors, labels, filaments) {
  const { areas } = triangleNormals(mesh);
  return {
    fullColor: plyFile(mesh, { vertexColors: vertexColors(mesh, colors, areas), yUp: true }).buffer,
    filaments: plyFile(mesh, { faceColors: filamentFaceColors(labels, filaments), yUp: true }).buffer
  };
}

async function start(job) {
  const plan = stepPlan(Boolean(job.classicUrl));
  const report = (key, fraction) => postMessage({ type: 'progress', ...planProgress(plan, key, fraction) });
  report('download', 0);
  const [stl, picture] = await Promise.all([download(job.stlUrl, job.stlBytes, (fraction) => report('download', fraction)), decodePicture(job.pictureUrl)]);
  const mesh = readStl(stl);
  report('analyze', 0);
  const analysis = analyzeMesh(mesh, picture, paperMask(picture), { onProgress: (fraction) => report('analyze', fraction) });

  report('filaments', 0);
  const scheme = SCHEMES.find((candidate) => candidate.set === job.setCode && candidate.materials?.length) ?? null;
  const coloring = scheme
    ? colorWithScheme(analysis, scheme, PALETTE, job.maxFilaments, LIGHTNESS_WEIGHT)
    : colorWithoutScheme(analysis, PALETTE, job.maxFilaments, LIGHTNESS_WEIGHT);
  const { labels, filaments, cutLabel } = coloring;
  const named = filaments.map((filament) => ({ name: `${filament.brand} ${filamentName(filament)}`, hex: filament.hex }));
  const totalArea = analysis.areas.reduce((sum, area) => sum + area, 0);
  const share = filaments.map((_, slot) => analysis.areas.reduce((sum, area, t) => sum + (labels[t] === slot ? area : 0), 0) / totalArea);

  const kept = { standard: { mesh, labels } };
  let classic = null;
  if (job.classicUrl) {
    report('classic-download', 0);
    const classicMesh = readStl(await download(job.classicUrl, job.classicBytes, (fraction) => report('classic-download', fraction)));
    report('classic', 0);
    classic = { mesh: classicMesh, ...classicColoring(mesh, analysis.colors, labels, analysis.outerColor, cutLabel, classicMesh, (fraction) => report('classic', fraction)) };
    kept.classic = { mesh: classicMesh, labels: classic.labels };
  }

  report('files', 0);
  const versions = { standard: plyFiles(mesh, analysis.colors, labels, filaments) };
  report('files', classic ? 0.5 : 0.9);
  if (classic) versions.classic = plyFiles(classic.mesh, classic.colors, classic.labels, filaments);
  finished = { title: job.title, named, kept };
  const buffers = Object.values(versions).flatMap((version) => [version.fullColor, version.filaments]);
  postMessage({
    type: 'done',
    fit: analysis.score,
    scheme: Boolean(scheme),
    filaments: named.map((filament, slot) => ({ ...filament, share: share[slot] })),
    versions
  }, buffers);
}

async function threeMf(version) {
  const { mesh, labels } = finished.kept[version];
  const title = version === 'classic' ? `${finished.title} (classic grid)` : finished.title;
  const blob = new Blob([await paintedThreeMf(mesh, labels, finished.named, title)], { type: 'model/3mf' });
  postMessage({ type: '3mf', version, blob });
}

addEventListener('message', (event) => {
  const work = event.data.type === 'start' ? start(event.data.job) : threeMf(event.data.version);
  work.catch((error) => postMessage({ type: 'error', message: error.message }));
});
