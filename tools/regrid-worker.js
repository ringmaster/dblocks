// Worker thread for convertBlocks() in regrid-pool.js. It converts one XL
// block, writes the result, and exits.
//
// Each block gets a new worker because manifold-3d keeps its solids in
// WebAssembly memory until they are deleted one by one. Ending the worker
// frees all of it at once.
//
// Input (workerData):  { sourcePath, outputPath }
// Output (message):    { ok: true, bytes, triangles, size, across, deep }
//                   or { ok: false, reason }

import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { stlStats } from './catalog-lib.js';
import { writeFileAtomic } from './pdf-pictures.js';
import { convertToClassicGrid } from './regrid.js';

const { sourcePath, outputPath } = workerData;
const result = await convertToClassicGrid(readFileSync(sourcePath));
if (result.ok) {
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileAtomic(outputPath, result.buffer);
  const { triangles, size } = stlStats(result.buffer);
  parentPort.postMessage({ ok: true, bytes: result.buffer.length, triangles, size, across: result.across, deep: result.deep });
} else {
  parentPort.postMessage({ ok: false, reason: result.reason });
}
