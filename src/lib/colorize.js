// Colors a model from its picture in a Web Worker (see colorize.worker.js).
// Each job gets its own worker, so cancelling a job ends the worker and frees
// its memory at once. The worker stays until the job is closed, to make 3MF files.

import { libraryUrl, modelCode } from './catalog.js';

// The library URLs are relative to the page. A worker resolves a relative URL
// against its own script, so the job gets them in full.
const absolute = (path, base) => new URL(libraryUrl(path), base).href;

// The worker's job for a block. `standard` is the block's standard version and
// `classic` its classic grid version, or null. `base` is the page's URL.
export function colorizeJob(standard, classic, maxFilaments = 4, base = globalThis.location?.href) {
  return {
    title: `${modelCode(standard)} ${standard.name}`.trim(),
    setCode: standard.set,
    stlUrl: absolute(standard.file, base),
    stlBytes: standard.bytes,
    triangles: standard.triangles,
    pictureUrl: absolute(standard.picture, base),
    classicUrl: classic ? absolute(classic.file, base) : null,
    classicBytes: classic?.bytes ?? 0,
    maxFilaments
  };
}

// Starts a job. onProgress({ fraction, label }) runs as it goes.
// Returns { result, threeMf(version), close() }:
//   result      resolves to the worker's 'done' message (see colorize.worker.js)
//   threeMf     resolves to a Blob of the 3MF file of 'standard' or 'classic'
//   close       ends the worker; a job still running rejects with an AbortError
export function startColorize(job, onProgress) {
  const worker = new Worker(new URL('./colorize.worker.js', import.meta.url), { type: 'module' });
  let settle = null;
  let threeMfRequest = null;
  const result = new Promise((resolve, reject) => (settle = { resolve, reject }));
  const fail = (error) => {
    if (settle) settle.reject(error);
    else threeMfRequest?.reject(error);
    settle = null;
    threeMfRequest = null;
  };
  worker.addEventListener('message', (event) => {
    const message = event.data;
    if (message.type === 'progress') onProgress(message);
    else if (message.type === 'done') {
      settle.resolve(message);
      settle = null;
    } else if (message.type === '3mf') {
      threeMfRequest?.resolve(message.blob);
      threeMfRequest = null;
    } else if (message.type === 'error') fail(new Error(message.message));
  });
  worker.addEventListener('error', (event) => {
    fail(new Error(event.message || 'The coloring stopped.'));
    worker.terminate();
  });
  worker.postMessage({ type: 'start', job });
  return {
    result,
    threeMf(version) {
      return new Promise((resolve, reject) => {
        threeMfRequest = { resolve, reject };
        worker.postMessage({ type: '3mf', version });
      });
    },
    close() {
      worker.terminate();
      fail(new DOMException('The coloring was cancelled.', 'AbortError'));
    }
  };
}
