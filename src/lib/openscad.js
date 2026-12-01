// Runs OpenSCAD scripts in a Web Worker (see openscad.worker.js).
// The worker, and the 13 MB OpenSCAD build inside it, load on the first render.

let worker = null;
let nextRequestId = 1;
const pending = new Map();

function startWorker() {
  worker = new Worker(new URL('./openscad.worker.js', import.meta.url), { type: 'module' });
  worker.addEventListener('message', (event) => {
    const { type, requestId } = event.data;
    const request = pending.get(requestId);
    if (!request) return;
    if (type === 'phase') {
      request.onPhase(event.data.label);
    } else {
      pending.delete(requestId);
      if (type === 'done') request.resolve({ stl: new Uint8Array(event.data.stl), log: event.data.log });
      else request.reject(Object.assign(new Error(event.data.message), { log: event.data.log }));
    }
  });
  // A worker that fails to load cannot answer, so every waiting render fails.
  worker.addEventListener('error', (event) => {
    for (const request of pending.values()) request.reject(new Error(event.message || 'OpenSCAD could not start'));
    pending.clear();
    worker = null;
  });
}

// Renders `source` with the extra OpenSCAD arguments `args`, such as
// ["-D", "Width=4"]. Calls onPhase(label) as the work moves on.
// Resolves to { stl, log }: the STL bytes and the OpenSCAD output. Rejects
// with an Error whose `log` holds the OpenSCAD output.
export function renderScad(source, args, onPhase = () => {}) {
  if (!worker) startWorker();
  const requestId = nextRequestId++;
  return new Promise((resolve, reject) => {
    pending.set(requestId, { resolve, reject, onPhase });
    worker.postMessage({ requestId, source, args });
  });
}
