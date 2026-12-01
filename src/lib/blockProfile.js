// Measures the bottom of a block: where its plug is, how many cells it covers,
// and the height of the middle of its skirt.
// Ground blocks and wall blocks have the same skirt shape, but wall blocks start it higher.
// The merge step uses the skirt height to put all blocks at the same level.

import { CELL_SIZE, PLUG_INSET, SKIRT_MID_INSET } from './blockDimensions.js';
import { bounds } from './stl.js';

/** Height above the bottom where the plug side is vertical on every block type. */
const PLUG_SAMPLE_HEIGHT = 2.5;
// The skirt is found with a coarse scan upward, then refined by bisection.
const SCAN_STEP = 0.25;
const SCAN_LIMIT = 40;
const REFINE_STEPS = 12;

/** XY extents of the cross-section at height z, or null when the plane misses the mesh. */
export function sliceExtents(triangles, z) {
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity;
  for (let t = 0; t < triangles.length; t += 9) {
    for (let k = 0; k < 3; k++) {
      const a = t + k * 3;
      const c = t + ((k + 1) % 3) * 3;
      const za = triangles[a + 2],
        zc = triangles[c + 2];
      // Half-open test, so a vertex exactly on the plane counts once.
      if (za < z === zc < z) continue;
      const f = (z - za) / (zc - za);
      const x = triangles[a] + f * (triangles[c] - triangles[a]);
      const y = triangles[a + 1] + f * (triangles[c + 1] - triangles[a + 1]);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return minX === Infinity ? null : { minX, maxX, minY, maxY };
}

/** Counts cells from a plug width. The plug is narrower than the cells by PLUG_INSET on each side. */
export function cellsFromPlugWidth(width) {
  return Math.max(1, Math.round((width + 2 * PLUG_INSET) / CELL_SIZE));
}

/**
 * Measures a block mesh. Throws when the bottom does not have the plug-and-skirt shape.
 * Returns { zMin, centerX, centerY, cellsX, cellsY, skirtMidZ }:
 *   centerX, centerY  the plug centre; rotation and placement use this point
 *   cellsX, cellsY    the number of 35 mm cells the block covers on each axis
 *   skirtMidZ         the height at which the skirt outline is SKIRT_MID_INSET inside the cell edge
 */
export function measureBlock(triangles) {
  const zMin = bounds(triangles).min[2];
  const plug = sliceExtents(triangles, zMin + PLUG_SAMPLE_HEIGHT);
  if (!plug) throw new Error('No plug found at the bottom of the block.');
  const centerX = (plug.minX + plug.maxX) / 2;
  const centerY = (plug.minY + plug.maxY) / 2;
  const cellsX = cellsFromPlugWidth(plug.maxX - plug.minX);
  const cellsY = cellsFromPlugWidth(plug.maxY - plug.minY);
  const midWidthX = cellsX * CELL_SIZE - 2 * SKIRT_MID_INSET;
  const midWidthY = cellsY * CELL_SIZE - 2 * SKIRT_MID_INSET;
  const isPastMid = (z) => {
    const e = sliceExtents(triangles, z);
    return e !== null && e.maxX - e.minX >= midWidthX && e.maxY - e.minY >= midWidthY;
  };
  if (isPastMid(zMin + PLUG_SAMPLE_HEIGHT)) {
    throw new Error('No plug found: the bottom of the block is already as wide as its skirt.');
  }
  // Coarse scan upward, then bisect between the last narrow height and the first wide height.
  let narrow = zMin + PLUG_SAMPLE_HEIGHT;
  let wide = NaN;
  for (let z = narrow + SCAN_STEP; z <= zMin + SCAN_LIMIT; z += SCAN_STEP) {
    if (isPastMid(z)) {
      wide = z;
      break;
    }
    narrow = z;
  }
  if (Number.isNaN(wide)) {
    throw new Error(`No skirt found that widens to the ${cellsX}x${cellsY} cell width within ${SCAN_LIMIT} mm of the bottom.`);
  }
  for (let i = 0; i < REFINE_STEPS; i++) {
    const mid = (narrow + wide) / 2;
    if (isPastMid(mid)) wide = mid;
    else narrow = mid;
  }
  return { zMin, centerX, centerY, cellsX, cellsY, skirtMidZ: wide };
}
