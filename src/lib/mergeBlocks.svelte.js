// Loads the blocks placed in the merge dialog: the STL from the library, its
// measured base, and a top-down picture for the grid.
// Each block is read once while the dialog is open.

import { SvelteMap } from 'svelte/reactivity';
import { measureBlock } from './blockProfile.js';
import { libraryUrl } from './catalog.js';
import { parseStl } from './stl.js';
import { createTopViewRenderer } from './topView.js';

// Returns:
//   loaded     SvelteMap of model id -> { triangles, measurement, topUrl }
//   errors     SvelteMap of model id -> message, for blocks that cannot be merged
//   load(model)  starts loading a catalog model; calling it again for the same id does nothing
//   destroy()  frees the pictures and the renderer
export function createBlockLoader() {
  const loaded = new SvelteMap();
  const errors = new SvelteMap();
  const started = new Set();
  let renderer = null;
  // Pictures are drawn one at a time, because they share one renderer.
  let drawing = Promise.resolve();

  async function read(model) {
    const response = await fetch(libraryUrl(model.file));
    if (!response.ok) throw new Error(`${model.name}: the STL could not be downloaded (HTTP ${response.status}).`);
    const triangles = parseStl(await response.arrayBuffer());
    let measurement;
    try {
      measurement = measureBlock(triangles);
    } catch (error) {
      throw new Error(`${model.name}: ${error.message}`);
    }
    if (measurement.cellsX !== 1 || measurement.cellsY !== 1) {
      throw new Error(`${model.name}: only 1x1 blocks can be merged; this block covers ${measurement.cellsX}x${measurement.cellsY} squares.`);
    }
    const picture = (drawing = drawing.then(() => {
      renderer ??= createTopViewRenderer();
      return renderer.render(triangles);
    }));
    const topUrl = URL.createObjectURL(await picture);
    return { triangles, measurement, topUrl };
  }

  function load(model) {
    if (started.has(model.id)) return;
    started.add(model.id);
    read(model).then(
      (block) => loaded.set(model.id, block),
      (error) => errors.set(model.id, error.message)
    );
  }

  function destroy() {
    for (const block of loaded.values()) URL.revokeObjectURL(block.topUrl);
    renderer?.dispose();
  }

  return { loaded, errors, load, destroy };
}
