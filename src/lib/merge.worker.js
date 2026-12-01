// Merges 1x1 blocks into one piece with manifold-3d, in a background thread.
// See mergeGeometry.js for the steps.
//
// Message in:   { requestId, layout, baseStyle, meshes }
//               meshes is [[model id, ArrayBuffer of a triangle soup], ...] for every placed block
// Messages out: { type: 'phase', requestId, label }
//               { type: 'done', requestId, pieceStl: ArrayBuffer, gridStl: ArrayBuffer | null }
//               { type: 'error', requestId, message }
// gridStl is only made for the "xl" base style with every square filled; a block cannot stand in an
// empty square on the XL grid. The classic grid comes from the grid maker.

import Module from 'manifold-3d';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { buildGrid, buildPiece, toTriangleSoup } from './mergeGeometry.js';
import { isFull } from './mergeLayout.js';
import { writeBinaryStl } from './stl.js';

let wasmPromise = null;

function loadWasm() {
  if (!wasmPromise) {
    wasmPromise = Module({ locateFile: () => wasmUrl })
      .then((wasm) => {
        wasm.setup();
        return wasm;
      })
      .catch((error) => {
        wasmPromise = null;
        throw error;
      });
  }
  return wasmPromise;
}

self.addEventListener('message', async (event) => {
  const { requestId, layout, baseStyle, meshes } = event.data;
  const phase = (label) => self.postMessage({ type: 'phase', requestId, label });
  try {
    phase('Loading the geometry library');
    const wasm = await loadWasm();
    const meshMap = new Map(meshes.map(([id, buffer]) => [id, new Float32Array(buffer)]));
    const piece = buildPiece(wasm, layout, meshMap, baseStyle, phase);
    const pieceTriangles = toTriangleSoup(piece);
    piece.delete();

    let gridStl = null;
    if (baseStyle === 'xl' && isFull(layout)) {
      phase('Making the XL grid');
      const grid = buildGrid(wasm, layout.cols, layout.rows, 'xl');
      gridStl = writeBinaryStl(toTriangleSoup(grid), `XL grid ${layout.cols}x${layout.rows}`);
      grid.delete();
    }

    phase('Writing the STL file');
    const pieceStl = writeBinaryStl(pieceTriangles, `Merged ${layout.cols}x${layout.rows}`);
    self.postMessage({ type: 'done', requestId, pieceStl, gridStl }, gridStl ? [pieceStl, gridStl] : [pieceStl]);
  } catch (error) {
    self.postMessage({ type: 'error', requestId, message: error instanceof Error ? error.message : String(error) });
  }
});
