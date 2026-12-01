// Tests the page side of the merge worker with a fake Worker.
//
// Mocked contract (the fake Worker):
//   new Worker(url, options)       records each instance
//   postMessage(request)           records { requestId, layout, baseStyle, meshes }
//   addEventListener(type, fn)     'message' gets { data: response }, 'error' gets { message }
//   terminate()                    marks the instance as stopped
// The test sends the worker's responses: 'phase', then 'done' or 'error', or an 'error' event for a crash.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLayout, placeBlock } from './mergeLayout.js';

class FakeWorker {
  static instances = [];

  constructor() {
    this.requests = [];
    this.terminated = false;
    this.listeners = { message: [], error: [] };
    FakeWorker.instances.push(this);
  }

  addEventListener(type, listener) {
    this.listeners[type].push(listener);
  }

  postMessage(request) {
    this.requests.push(request);
  }

  terminate() {
    this.terminated = true;
  }

  respond(data) {
    for (const listener of this.listeners.message) listener({ data });
  }

  crash(message) {
    for (const listener of this.listeners.error) listener({ message });
  }
}

let runMerge;

beforeEach(async () => {
  FakeWorker.instances = [];
  vi.stubGlobal('Worker', FakeWorker);
  // A fresh module for each test, so each test starts without a worker.
  vi.resetModules();
  ({ runMerge } = await import('./merge.js'));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const layout = placeBlock(createLayout(1, 1), 0, 0, 'hg-001-ground-1');
const meshes = new Map([['hg-001-ground-1', new Float32Array([1, 2, 3])]]);

describe('runMerge', () => {
  it('sends a plain copy of the layout, the base style and a copy of each mesh', () => {
    runMerge(layout, meshes, 'cells');
    const request = FakeWorker.instances[0].requests[0];
    expect(request.layout).toEqual(layout);
    expect(request.layout).not.toBe(layout);
    expect(request.baseStyle).toBe('cells');
    expect(Array.from(new Float32Array(request.meshes[0][1]))).toEqual([1, 2, 3]);
    expect(request.meshes[0][1]).not.toBe(meshes.get('hg-001-ground-1').buffer);
  });

  it('reports phases, then resolves with the STL files', async () => {
    const phases = [];
    const promise = runMerge(layout, meshes, 'xl', (label) => phases.push(label));
    const worker = FakeWorker.instances[0];
    const { requestId } = worker.requests[0];
    worker.respond({ type: 'phase', requestId, label: 'Cutting block 1 of 1' });
    const pieceStl = new ArrayBuffer(84);
    const gridStl = new ArrayBuffer(84);
    worker.respond({ type: 'done', requestId, pieceStl, gridStl });
    await expect(promise).resolves.toEqual({ pieceStl, gridStl });
    expect(phases).toEqual(['Cutting block 1 of 1']);
  });

  it('ignores responses for another request', async () => {
    const promise = runMerge(layout, meshes, 'cells');
    const worker = FakeWorker.instances[0];
    const { requestId } = worker.requests[0];
    worker.respond({ type: 'error', requestId: requestId + 100, message: 'not this one' });
    worker.respond({ type: 'done', requestId, pieceStl: new ArrayBuffer(84), gridStl: null });
    await expect(promise).resolves.toMatchObject({ gridStl: null });
  });

  it('rejects with the worker error message', async () => {
    const promise = runMerge(layout, meshes, 'cells');
    const worker = FakeWorker.instances[0];
    worker.respond({ type: 'error', requestId: worker.requests[0].requestId, message: 'hg-001-ground-1: the mesh is not a closed solid' });
    await expect(promise).rejects.toThrow('hg-001-ground-1: the mesh is not a closed solid');
  });

  it('rejects every waiting merge when the worker crashes, and starts a new worker next time', async () => {
    const promise = runMerge(layout, meshes, 'cells');
    const first = FakeWorker.instances[0];
    first.crash('out of memory');
    await expect(promise).rejects.toThrow('out of memory');
    expect(first.terminated).toBe(true);
    runMerge(layout, meshes, 'cells');
    expect(FakeWorker.instances).toHaveLength(2);
  });

  it('keeps one worker for merges that succeed', async () => {
    const promise = runMerge(layout, meshes, 'cells');
    const worker = FakeWorker.instances[0];
    worker.respond({ type: 'done', requestId: worker.requests[0].requestId, pieceStl: new ArrayBuffer(84), gridStl: null });
    await promise;
    runMerge(layout, meshes, 'cells');
    expect(FakeWorker.instances).toHaveLength(1);
    expect(worker.requests).toHaveLength(2);
  });
});
