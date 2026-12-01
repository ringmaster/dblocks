// Converts many XL blocks at once, each in its own worker thread (see regrid-worker.js).

import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';

const workerUrl = new URL('./regrid-worker.js', import.meta.url);

// Converts one block in a new worker. Resolves to the worker's message. A
// worker that crashes, for example when a very large block runs out of
// WebAssembly memory, resolves to { ok: false, crashed: true, reason }.
export function convertInWorker(job) {
  return new Promise((resolve) => {
    let answered = false;
    const worker = new Worker(workerUrl, { workerData: { sourcePath: job.sourcePath, outputPath: job.outputPath } });
    worker.once('message', (message) => {
      answered = true;
      resolve(message);
    });
    worker.once('error', (error) => {
      answered = true;
      resolve({ ok: false, crashed: true, reason: `the conversion failed: ${error.message}` });
    });
    worker.once('exit', (code) => {
      if (!answered) resolve({ ok: false, crashed: true, reason: `the conversion stopped with exit code ${code}` });
    });
  });
}

// Runs `jobs` ({ sourcePath, outputPath, ... }) with up to `workers` at a time.
// Calls onDone(job, result, doneCount) as each one finishes.
// Resolves to the results, in the same order as `jobs`.
export async function convertBlocks(jobs, { workers = Math.max(1, Math.floor(availableParallelism() / 2)), onDone = () => {} } = {}) {
  const results = new Array(jobs.length);
  let next = 0;
  let done = 0;
  async function runNext() {
    while (next < jobs.length) {
      const index = next++;
      results[index] = await convertInWorker(jobs[index]);
      done++;
      onDone(jobs[index], results[index], done);
    }
  }
  await Promise.all(Array.from({ length: Math.min(workers, jobs.length) }, runNext));
  return results;
}
