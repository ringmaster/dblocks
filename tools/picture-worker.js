// Worker thread for the on-demand maker (on-demand.js). It cuts every picture
// on one page of a set PDF from the stored picture positions, and exits.
//
// Input (workerData):  { pdfPath, positionsPath, page, outDir }
// Output (message):    { ok: true, count } or { ok: false, reason }

import { readFileSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { cutPage, findJpegImages } from './pdf-pictures.js';

const { pdfPath, positionsPath, page, outDir } = workerData;
try {
  const positions = JSON.parse(readFileSync(positionsPath, 'utf8'));
  const images = new Map(findJpegImages(readFileSync(pdfPath)).map((image) => [image.sha256, image.bytes]));
  parentPort.postMessage({ ok: true, count: cutPage(positions, images, page, outDir) });
} catch (error) {
  parentPort.postMessage({ ok: false, reason: error.message });
}
