// Runs a merge in a Web Worker (see merge.worker.js).
// The worker, and the manifold-3d build inside it, load on the first merge.
// There is no retry: a failed merge rejects with the worker's message, and the
// person changes the layout and builds again.

let worker = null;
let nextRequestId = 1;
const pending = new Map();

function startWorker() {
  worker = new Worker(new URL('./merge.worker.js', import.meta.url), { type: 'module' });
  worker.addEventListener('message', (event) => {
    const { type, requestId } = event.data;
    const request = pending.get(requestId);
    if (!request) return;
    if (type === 'phase') {
      request.onPhase(event.data.label);
    } else {
      pending.delete(requestId);
      if (type === 'done') request.resolve({ pieceStl: event.data.pieceStl, gridStl: event.data.gridStl });
      else request.reject(new Error(event.data.message));
    }
  });
  // A worker that crashes cannot answer, so every waiting merge fails and the next merge starts a new worker.
  worker.addEventListener('error', (event) => {
    for (const request of pending.values()) request.reject(new Error(event.message || 'The merge stopped.'));
    pending.clear();
    worker.terminate();
    worker = null;
  });
}

// Merges the blocks of `layout`.
//   meshes      Map of model id -> Float32Array triangle soup, for every placed block
//   baseStyle   'cells' (a 1x1 plug under each cell) or 'xl' (one plug under the whole piece)
//   onPhase     called with a short label as the work moves on
// Resolves to { pieceStl, gridStl }: ArrayBuffers of binary STL files.
// gridStl is null unless baseStyle is 'xl' and every square holds a block.
export function runMerge(layout, meshes, baseStyle, onPhase = () => {}) {
  if (!worker) startWorker();
  const requestId = nextRequestId++;
  // Svelte state proxies cannot be posted to a worker, so the layout is copied as plain data.
  const plainLayout = {
    cols: layout.cols,
    rows: layout.rows,
    cells: layout.cells.map((cell) => (cell ? { id: cell.id, rotation: cell.rotation } : null))
  };
  // The meshes are copied, because the page keeps its own for later merges.
  const meshList = [...meshes].map(([id, triangles]) => [id, triangles.slice().buffer]);
  return new Promise((resolve, reject) => {
    pending.set(requestId, { resolve, reject, onPhase });
    worker.postMessage({ requestId, layout: plainLayout, baseStyle, meshes: meshList });
  });
}
