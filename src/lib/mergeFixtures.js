// Synthetic blocks for tests. They copy the measured base profile, so tests do not need the real STL files.

import Module from 'manifold-3d';
import { BASE_PROFILE, CELL_SIZE } from './blockDimensions.js';
import { rectangularLoft, toTriangleSoup } from './mergeGeometry.js';

let wasmPromise = null;

/** Loads manifold-3d once per test run. */
export function loadWasm() {
  wasmPromise ??= Module().then((wasm) => {
    wasm.setup();
    return wasm;
  });
  return wasmPromise;
}

/** Builds a block with the plug-and-skirt bottom and a flat top. */
export async function syntheticBlock(options = {}) {
  const { cells = 1, plugExtension = 0, topZ = 19.6, markerOnPlusX = false, offset = [0, 0] } = options;
  const wasm = await loadWasm();
  const half = (cells * CELL_SIZE) / 2;
  // Profile rings above the plug top are raised by plugExtension, like on wall blocks.
  const rings = BASE_PROFILE.map((p, i) => ({ z: i >= 2 ? p.z + plugExtension : p.z, inset: p.inset }));
  rings.push({ z: topZ + plugExtension, inset: 0 });
  let solid = rectangularLoft(wasm, cells, cells, rings);
  if (markerOnPlusX) {
    const post = wasm.Manifold.cube([5, 5, 10], false).translate([half - 5, -2.5, topZ + plugExtension - 0.5]);
    const withPost = solid.add(post);
    solid.delete();
    post.delete();
    solid = withPost;
  }
  const moved = solid.translate([offset[0], offset[1], 0]);
  solid.delete();
  const soup = toTriangleSoup(moved);
  moved.delete();
  return soup;
}

/** A closed box with no plug or skirt. measureBlock must reject it. */
export async function plainBox() {
  const wasm = await loadWasm();
  const box = wasm.Manifold.cube([CELL_SIZE, CELL_SIZE, 20], false).translate([-CELL_SIZE / 2, -CELL_SIZE / 2, 0]);
  const soup = toTriangleSoup(box);
  box.delete();
  return soup;
}
