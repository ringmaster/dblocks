// Makes missing library files when the page asks for them, and the rest when
// the server has nothing else to do.
//
// A library built without copies lists its pictures and classic grid blocks in
// the catalog before the files exist (see build-library.js). The build writes
// .cache/on-demand.json in the library, which says how to make each one:
//
//   pictures  { "<library path of a picture>": { pdfPath, positionsPath, page } }
//             The picture is cut from the set PDF with the stored picture
//             positions. All pictures on the same page are cut together.
//   classic   { "<library path of a classic grid block>": "<source STL path>" }
//             The XL block is converted for the classic grid (see regrid.js).
//
// Only paths listed in that file are made. Each job runs in its own worker
// thread, so the server stays responsive. Page requests go before idle work.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { convertInWorker } from './regrid-pool.js';

export const ON_DEMAND_FILE = join('.cache', 'on-demand.json');

const pictureWorkerUrl = new URL('./picture-worker.js', import.meta.url);

// Cuts the pictures of one page in a worker. Resolves to { ok, count } or { ok: false, reason }.
function cutPageInWorker(workerData) {
  return new Promise((resolve) => {
    const worker = new Worker(pictureWorkerUrl, { workerData });
    worker.once('message', resolve);
    worker.once('error', (error) => resolve({ ok: false, reason: error.message }));
    worker.once('exit', (code) => resolve({ ok: false, reason: `the worker stopped with exit code ${code}` }));
  });
}

// Runs async tasks, up to `concurrency` at a time. A task is known by its key,
// so asking for the same key again returns the same promise.
// Urgent tasks run before others. Idle (non-urgent) tasks leave one slot free
// for urgent ones when `concurrency` is more than 1.
// A task resolves to its result; a task that throws resolves to { ok: false, reason }.
export function createWorkQueue(concurrency) {
  const jobs = new Map();
  const waiting = [];
  let running = 0;

  function pick() {
    const urgent = waiting.findIndex((key) => jobs.get(key).urgent);
    if (urgent >= 0) return urgent;
    const idleSlots = concurrency > 1 ? concurrency - 1 : 1;
    return waiting.length > 0 && running < idleSlots ? 0 : -1;
  }

  function pump() {
    while (running < concurrency) {
      const index = pick();
      if (index < 0) return;
      const [key] = waiting.splice(index, 1);
      const job = jobs.get(key);
      running++;
      Promise.resolve()
        .then(job.task)
        .catch((error) => ({ ok: false, reason: error.message }))
        .then((result) => {
          running--;
          jobs.delete(key);
          job.resolve(result);
          pump();
        });
    }
  }

  return {
    run(key, task, { urgent = false } = {}) {
      let job = jobs.get(key);
      if (!job) {
        job = { task, urgent };
        job.promise = new Promise((resolve) => (job.resolve = resolve));
        jobs.set(key, job);
        waiting.push(key);
      } else if (urgent) {
        job.urgent = true;
      }
      pump();
      return job.promise;
    },

    // The number of tasks waiting or running.
    get size() {
      return jobs.size;
    }
  };
}

// `cutPage(workerData)` and `convert({ sourcePath, outputPath })` make the
// files and resolve to { ok, ... }. Tests pass fakes.
export function createOnDemand({
  concurrency = Math.max(1, Math.floor(availableParallelism() / 2)),
  cutPage = cutPageInWorker,
  convert = convertInWorker
} = {}) {
  const queue = createWorkQueue(concurrency);
  const plans = new Map();
  // Jobs that failed are not tried again by the idle fill until the plan changes.
  const failed = new Set();

  // Reads on-demand.json, again only when it changes.
  function planFor(library) {
    const path = join(library, ON_DEMAND_FILE);
    let stat;
    try {
      stat = statSync(path);
    } catch {
      return null;
    }
    const known = plans.get(library);
    if (known && known.mtimeMs === stat.mtimeMs && known.size === stat.size) return known.plan;
    let plan = null;
    try {
      plan = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      // A broken plan makes nothing.
    }
    plans.set(library, { mtimeMs: stat.mtimeMs, size: stat.size, plan });
    failed.clear();
    return plan;
  }

  // The job that makes `libraryPath`, or null when the plan does not list it.
  function jobFor(library, plan, libraryPath) {
    const picture = Object.hasOwn(plan.pictures ?? {}, libraryPath) ? plan.pictures[libraryPath] : null;
    if (picture) {
      const { pdfPath, positionsPath, page } = picture;
      return {
        key: `picture\0${library}\0${pdfPath}\0${page}`,
        task: () => cutPage({ pdfPath, positionsPath, page, outDir: dirname(join(library, libraryPath)) })
      };
    }
    const sourcePath = Object.hasOwn(plan.classic ?? {}, libraryPath) ? plan.classic[libraryPath] : null;
    if (sourcePath) {
      return {
        key: `classic\0${library}\0${libraryPath}`,
        task: () => convert({ sourcePath, outputPath: join(library, libraryPath) })
      };
    }
    return null;
  }

  return {
    // Makes `libraryPath` in `library` if it is missing and the plan lists it.
    // Resolves to true when the file exists afterward.
    async make(library, libraryPath) {
      const target = join(library, libraryPath);
      if (existsSync(target)) return true;
      const plan = planFor(library);
      const job = plan && jobFor(library, plan, libraryPath);
      if (!job) return false;
      await queue.run(job.key, job.task, { urgent: true });
      return existsSync(target);
    },

    // Queues every missing file in the plan as idle work. Returns how many jobs were queued.
    fill(library) {
      const plan = planFor(library);
      if (!plan) return 0;
      let queued = 0;
      const seen = new Set();
      for (const libraryPath of [...Object.keys(plan.pictures ?? {}), ...Object.keys(plan.classic ?? {})]) {
        const job = jobFor(library, plan, libraryPath);
        if (!job || seen.has(job.key) || failed.has(job.key) || existsSync(join(library, libraryPath))) continue;
        seen.add(job.key);
        queued++;
        queue.run(job.key, job.task).then((result) => {
          if (!result?.ok) failed.add(job.key);
        });
      }
      return queued;
    },

    get busy() {
      return queue.size > 0;
    }
  };
}
