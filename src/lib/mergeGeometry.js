// Solid geometry for the merged piece and its grid, built with the manifold-3d library.
// This module is the only place that calls manifold-3d.
//
// Contract:
// - Input meshes are triangle soups from stl.js. Each block mesh must be closed (watertight).
// - Functions throw an Error with the block id in the message when a mesh cannot be used.
// - There is no retry. Every function is deterministic for the same input.

import {
  BASE_BLOCK_OVERLAP,
  BASE_PROFILE,
  BASE_SKIRT_MID_Z,
  BASE_TOP_Z,
  CELL_SIZE,
  GRID_CHAMFER_START_Z,
  GRID_CHAMFER_TOP_INSET,
  GRID_HEIGHT,
  GRID_OPENING_INSET
} from './blockDimensions.js';
import { cellCenter, createLayout, occupiedSquares, rotationDegrees } from './mergeLayout.js';
import { measureBlock } from './blockProfile.js';

/** Converts a triangle soup to a solid. Corners at the same position become one shared vertex. */
export function toManifold(wasm, triangles, label) {
  const indexByPosition = new Map();
  const positions = [];
  const triVerts = new Uint32Array(triangles.length / 3);
  for (let corner = 0; corner < triVerts.length; corner++) {
    const x = triangles[corner * 3],
      y = triangles[corner * 3 + 1],
      z = triangles[corner * 3 + 2];
    const key = `${x},${y},${z}`;
    let index = indexByPosition.get(key);
    if (index === undefined) {
      index = positions.length / 3;
      indexByPosition.set(key, index);
      positions.push(x, y, z);
    }
    triVerts[corner] = index;
  }
  const mesh = new wasm.Mesh({ numProp: 3, vertProperties: new Float32Array(positions), triVerts });
  mesh.merge();
  let solid;
  try {
    solid = new wasm.Manifold(mesh);
  } catch (error) {
    // The constructor throws when the mesh has holes or edges shared by more than two triangles.
    throw new Error(`${label}: the mesh is not a closed solid (${String(error)}).`);
  }
  const status = solid.status();
  if (status !== 'NoError') {
    solid.delete();
    throw new Error(`${label}: the mesh is not a closed solid (${status}).`);
  }
  return solid;
}

/** Converts a solid back to a triangle soup. */
export function toTriangleSoup(solid) {
  const mesh = solid.getMesh();
  const { numProp, vertProperties, triVerts } = mesh;
  const out = new Float32Array(triVerts.length * 3);
  for (let corner = 0; corner < triVerts.length; corner++) {
    const v = triVerts[corner] * numProp;
    out[corner * 3] = vertProperties[v];
    out[corner * 3 + 1] = vertProperties[v + 1];
    out[corner * 3 + 2] = vertProperties[v + 2];
  }
  return out;
}

/** Corner points of a centred rectangle at height z, shrunk by inset on every side. */
function rectangleRing(cols, rows, z, inset) {
  const hx = (cols * CELL_SIZE) / 2 - inset;
  const hy = (rows * CELL_SIZE) / 2 - inset;
  return [
    [-hx, -hy, z],
    [hx, -hy, z],
    [hx, hy, z],
    [-hx, hy, z]
  ];
}

/**
 * A solid whose outline at each ring height is a centred rectangle, shrunk by the ring inset.
 * Between two rings the sides are straight.
 * Each pair of rings makes one convex slab; the slabs are joined with a union.
 * One hull of all rings would be wrong, because the outline can step inward, as it does where a plug meets a skirt.
 */
export function rectangularLoft(wasm, cols, rows, rings) {
  const slabs = [];
  for (let i = 0; i + 1 < rings.length; i++) {
    const a = rings[i],
      b = rings[i + 1];
    if (b.z <= a.z) throw new Error(`Profile heights must increase: ${a.z} then ${b.z}.`);
    slabs.push(wasm.Manifold.hull([...rectangleRing(cols, rows, a.z, a.inset), ...rectangleRing(cols, rows, b.z, b.inset)]));
  }
  const solid = wasm.Manifold.union(slabs);
  for (const slab of slabs) slab.delete();
  return solid;
}

/** Joins solids with a union and frees the inputs. */
function unionAndFree(wasm, solids) {
  const result = wasm.Manifold.union(solids);
  for (const s of solids) s.delete();
  return result;
}

/** Height the 1x1 plugs reach above the full-width point, so they overlap the shared top slab and the union joins them. */
const CELL_PLUG_OVERLAP = 0.2;

/** Every square of a cols x rows piece, as [col, row]. */
export function allSquares(cols, rows) {
  const squares = [];
  for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) squares.push([col, row]);
  return squares;
}

/** A loft of `w` x `h` squares whose top-left square is (col, row), moved to its place in a cols x rows piece. */
function placedLoft(wasm, cols, rows, col, row, w, h, rings) {
  const layout = createLayout(cols, rows);
  const [x0, y0] = cellCenter(layout, col, row);
  const [x1, y1] = cellCenter(layout, col + w - 1, row + h - 1);
  const loft = rectangularLoft(wasm, w, h, rings);
  const moved = loft.translate([(x0 + x1) / 2, (y0 + y1) / 2, 0]);
  loft.delete();
  return moved;
}

/**
 * The base under the occupied squares of a cols x rows piece, from z = 0 up into the blocks.
 * `squares` lists the occupied squares as [col, row]. An empty square gets no base,
 * so a separate 1x1 block can stand in it on the grid.
 */
export function buildBase(wasm, cols, rows, style, squares = allSquares(cols, rows)) {
  if (squares.length === 0) throw new Error('A base needs at least one square.');
  const top = { z: BASE_TOP_Z + BASE_BLOCK_OVERLAP, inset: 0 };
  const occupied = new Set(squares.map(([col, row]) => `${col},${row}`));
  const has = (col, row) => occupied.has(`${col},${row}`);

  if (style === 'xl') {
    // One plug and skirt that follow the outline of the occupied squares.
    // The outline at each height is the occupied area shrunk by the profile inset.
    // For an area made of squares, that equals the union of the shrunk 1x1, 2x1, 1x2 and 2x2
    // rectangles that fit inside it, because the inset (at most 5.5 mm) is less than half a square.
    const rings = [...BASE_PROFILE, top];
    const lofts = [];
    for (const [col, row] of squares) {
      lofts.push(placedLoft(wasm, cols, rows, col, row, 1, 1, rings));
      if (has(col + 1, row)) lofts.push(placedLoft(wasm, cols, rows, col, row, 2, 1, rings));
      if (has(col, row + 1)) lofts.push(placedLoft(wasm, cols, rows, col, row, 1, 2, rings));
      if (has(col + 1, row) && has(col, row + 1) && has(col + 1, row + 1)) lofts.push(placedLoft(wasm, cols, rows, col, row, 2, 2, rings));
    }
    return unionAndFree(wasm, lofts);
  }

  // One plug and skirt per occupied square, up to the full-width height, then one slab over the occupied squares.
  // Between squares, the skirts leave the same V-grooves as separate blocks on a grid.
  const fullWidthZ = BASE_PROFILE[BASE_PROFILE.length - 1].z;
  const cellRings = [...BASE_PROFILE, { z: fullWidthZ + CELL_PLUG_OVERLAP, inset: 0 }];
  const parts = squares.map(([col, row]) => placedLoft(wasm, cols, rows, col, row, 1, 1, cellRings));
  // The slab outline is one polygon made from the occupied squares, so neighbouring squares share no faces.
  const layout = createLayout(cols, rows);
  const outline = wasm.CrossSection.union(
    squares.map(([col, row]) => wasm.CrossSection.square([CELL_SIZE, CELL_SIZE], true).translate(cellCenter(layout, col, row)))
  );
  const slab = outline.extrude(top.z - fullWidthZ);
  parts.push(slab.translate([0, 0, fullWidthZ]));
  slab.delete();
  outline.delete();
  return unionAndFree(wasm, parts);
}

/** The opening profile of the grids: vertical, then a chamfer at the top edge. It extends 1 mm past both faces. */
function gridOpeningRings() {
  const chamferInsetPerMm = (GRID_OPENING_INSET - GRID_CHAMFER_TOP_INSET) / (GRID_HEIGHT - GRID_CHAMFER_START_Z);
  return [
    { z: -1, inset: GRID_OPENING_INSET },
    { z: GRID_CHAMFER_START_Z, inset: GRID_OPENING_INSET },
    { z: GRID_HEIGHT, inset: GRID_CHAMFER_TOP_INSET },
    { z: GRID_HEIGHT + 1, inset: GRID_CHAMFER_TOP_INSET - chamferInsetPerMm }
  ];
}

/**
 * A grid frame that fits a cols x rows piece.
 * "cells" makes one opening per cell, like "Grid 3X3.stl". "xl" makes one opening, like "XL Grid Without Lock.stl".
 */
export function buildGrid(wasm, cols, rows, style) {
  const frame = wasm.Manifold.cube([cols * CELL_SIZE, rows * CELL_SIZE, GRID_HEIGHT], true).translate([0, 0, GRID_HEIGHT / 2]);
  let opening;
  if (style === 'xl') {
    opening = rectangularLoft(wasm, cols, rows, gridOpeningRings());
  } else {
    opening = unionAndFree(
      wasm,
      allSquares(cols, rows).map(([col, row]) => placedLoft(wasm, cols, rows, col, row, 1, 1, gridOpeningRings()))
    );
  }
  const grid = frame.subtract(opening);
  frame.delete();
  opening.delete();
  return grid;
}

/**
 * Moves one block mesh into its place in the piece, as a solid without its own plug and skirt.
 * 1. Move the plug centre to the origin.
 * 2. Raise or lower the block so the middle of its skirt matches the shared base.
 * 3. Cut away everything below the top of the shared base.
 * 4. Turn it, then move it to its cell.
 */
export function placeBlockSolid(wasm, triangles, label, rotationDeg, center) {
  const m = measureBlock(triangles);
  if (m.cellsX !== 1 || m.cellsY !== 1) {
    throw new Error(`${label}: only 1x1 blocks can be merged; this block covers ${m.cellsX}x${m.cellsY} cells.`);
  }
  const raw = toManifold(wasm, triangles, label);
  const aligned = raw.translate([-m.centerX, -m.centerY, BASE_SKIRT_MID_Z - m.skirtMidZ]);
  const top = aligned.trimByPlane([0, 0, 1], BASE_TOP_Z);
  const placed = top.rotate([0, 0, rotationDeg]).translate([center[0], center[1], 0]);
  raw.delete();
  aligned.delete();
  top.delete();
  return placed;
}

/**
 * Builds the merged piece for a layout. Only occupied squares get a base, so an empty square stays open.
 * baseStyle chooses a 1x1 plug per square or one XL plug that follows the outline.
 * meshes maps a catalog model id to its triangle soup.
 * onProgress receives a short message before each step.
 */
export function buildPiece(wasm, layout, meshes, baseStyle, onProgress = () => {}) {
  const squares = occupiedSquares(layout);
  if (squares.length === 0) throw new Error('Place at least one block.');
  const total = squares.length;
  let done = 0;
  const parts = [buildBase(wasm, layout.cols, layout.rows, baseStyle, squares)];
  try {
    for (let row = 0; row < layout.rows; row++) {
      for (let col = 0; col < layout.cols; col++) {
        const placement = layout.cells[row * layout.cols + col];
        if (!placement) continue;
        const triangles = meshes.get(placement.id);
        if (!triangles) throw new Error(`${placement.id}: the mesh was not loaded.`);
        onProgress(`Cutting block ${++done} of ${total}`);
        parts.push(placeBlockSolid(wasm, triangles, placement.id, rotationDegrees(placement.rotation), cellCenter(layout, col, row)));
      }
    }
    onProgress('Joining the blocks and the base, the longest step');
    const merged = wasm.Manifold.union(parts);
    const cleaned = removeSlivers(wasm, merged);
    merged.delete();
    return cleaned;
  } finally {
    for (const p of parts) p.delete();
  }
}

/** Parts smaller than this are slivers, not model detail. */
const MIN_PART_VOLUME = 1; // mm^3

/**
 * Removes zero-volume slivers. The union leaves them where faces of neighbouring blocks touch exactly.
 * Measured on a 3x4 piece: 1 real part and 138 slivers with a volume of 0.
 */
export function removeSlivers(wasm, solid) {
  const parts = solid.decompose();
  const kept = parts.filter((p) => p.volume() >= MIN_PART_VOLUME);
  const result = wasm.Manifold.compose(kept);
  for (const p of parts) p.delete();
  return result;
}
