// Converts XL blocks so they also fit the classic Dungeon Blocks grid.
//
// An XL block has one large, shallow base plug under its whole footprint. The
// classic grid has a bar on every 35 mm cell edge. The conversion cuts a
// channel for each bar out of the block's underside, and keeps all other
// material. So anything that stood on the build plate before still does, and
// the block still fits the XL grid.
//
// Each channel is the classic grid's bar profile, widened by CLEARANCE on each
// side. The block rests on the bar tops with its bottom SEAT mm above the
// grid's bottom, the same as a classic ground tile.
//
// convertToClassicGrid() checks every result and returns a reason instead of
// a file when the block does not convert cleanly.

import Module from 'manifold-3d/manifold';

export const SQUARE = 35; // mm; one grid cell
export const OUTLINE_AT = 11.5; // mm above the block's bottom; the cross-section here is the base outline
export const SEAT = 6.5; // mm; a classic ground tile's bottom sits this far above the grid's bottom
export const CLEARANCE = 0.4; // mm of extra room on each side of a bar
export const WHOLE_SQUARE_TOLERANCE = 0.5; // mm; how far the base outline may be from a whole number of squares
export const SLIVER_VOLUME = 1; // mm³; loose parts smaller than this are dropped
export const ISLAND_STEP = 0.1; // mm between the layers that the support check slices
export const PLATE_LAYER = 0.3; // mm; the support check treats everything up to here as printed on the plate
export const PLUG_AT = 3; // mm above the block's bottom; the cross-section here is the plug that fits the XL grid
export const PLUG_INSET = 9.13; // mm; the plug is this much smaller than the squares it fills (25.87 mm for one square)
export const PLUG_TOLERANCE = 1; // mm; how far the plug may be from that size
export const REST_CHECK = 0.05; // mm; the bars are raised this much to find where the block rests on them
export const MIN_REST_VOLUME = 0.5; // mm³; less contact than this means the block does not rest on the bars

// Increase this when the conversion changes, so the library build converts every block again.
export const METHOD_VERSION = 3;

// The cross-section of one inner bar of "Grid 3X3", centred on the bar:
// 8 mm wide, vertical to 11.754 mm, then sloped at 45° to a 4 mm flat top at 13.754 mm.
// Points are [across the bar, height], counter-clockwise.
export const BAR_PROFILE = [
  [-4, 0],
  [4, 0],
  [4, 11.754],
  [2, 13.754],
  [-2, 13.754],
  [-4, 11.754]
];

let manifoldModule = null;

// Loads the manifold-3d WebAssembly module once.
export async function loadManifold() {
  if (!manifoldModule) {
    manifoldModule = await Module();
    manifoldModule.setup();
  }
  return manifoldModule;
}

// Reads a binary STL into a closed solid. Throws when the file is not binary
// or the triangles do not form a closed solid.
export function solidFromStl(wasm, buffer) {
  const count = buffer.length >= 84 ? buffer.readUInt32LE(80) : -1;
  if (count < 0 || 84 + count * 50 !== buffer.length) throw new Error('the file is not a binary STL');

  // STL repeats each corner in every triangle that uses it. Corners with the
  // same position become one vertex, so the triangles share edges.
  const vertexIndex = new Map();
  const positions = [];
  const triangleVertices = new Uint32Array(count * 3);
  for (let t = 0; t < count; t++) {
    for (let v = 0; v < 3; v++) {
      const offset = 84 + t * 50 + 12 + v * 12;
      const x = buffer.readFloatLE(offset);
      const y = buffer.readFloatLE(offset + 4);
      const z = buffer.readFloatLE(offset + 8);
      const key = `${x},${y},${z}`;
      let index = vertexIndex.get(key);
      if (index === undefined) {
        index = positions.length / 3;
        vertexIndex.set(key, index);
        positions.push(x, y, z);
      }
      triangleVertices[t * 3 + v] = index;
    }
  }

  const mesh = new wasm.Mesh({ numProp: 3, vertProperties: new Float32Array(positions), triVerts: triangleVertices });
  mesh.merge();
  // manifold-3d either throws or returns a solid with an error status.
  let solid;
  try {
    solid = new wasm.Manifold(mesh);
  } catch (error) {
    throw new Error(`the triangles do not form a closed solid (${error.message})`);
  }
  const status = solid.status();
  if (status !== 'NoError' && status !== 0) throw new Error(`the triangles do not form a closed solid (${status})`);
  return solid;
}

// Writes a solid as a binary STL.
export function stlFromSolid(solid) {
  const mesh = solid.getMesh();
  const points = mesh.vertProperties;
  const stride = mesh.numProp;
  const corners = mesh.triVerts;
  const count = corners.length / 3;
  const buffer = Buffer.alloc(84 + count * 50);
  buffer.write('Dungeon Blocks classic grid conversion', 0, 'latin1');
  buffer.writeUInt32LE(count, 80);
  for (let t = 0; t < count; t++) {
    const offset = 84 + t * 50;
    const [a, b, c] = [corners[t * 3] * stride, corners[t * 3 + 1] * stride, corners[t * 3 + 2] * stride];
    const u = [points[b] - points[a], points[b + 1] - points[a + 1], points[b + 2] - points[a + 2]];
    const v = [points[c] - points[a], points[c + 1] - points[a + 1], points[c + 2] - points[a + 2]];
    const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const length = Math.hypot(...normal) || 1;
    normal.forEach((value, i) => buffer.writeFloatLE(value / length, offset + i * 4));
    [a, b, c].forEach((corner, k) => {
      for (let d = 0; d < 3; d++) buffer.writeFloatLE(points[corner + d], offset + 12 + k * 12 + d * 4);
    });
  }
  return buffer;
}

// Finds the places that a slicer would need supports from the build plate:
// parts of a layer that do not touch the layer below. Overhangs and bridges
// that hang from material already printed are not islands. Everything up to
// PLATE_LAYER is printed on the plate, because some blocks have specks a
// little below their flat bottom.
// Returns [{ z, area, at: [x, y], box: { min: [x, y], max: [x, y] } }].
export function findIslands(solid, top, step = ISLAND_STEP) {
  const found = [];
  let below = null;
  for (let z = step; z <= top + 1e-9; z += step) {
    const layer = solid.slice(z);
    if (z <= PLATE_LAYER + 1e-9) {
      below = layer;
      continue;
    }
    for (const part of layer.decompose()) {
      // An island starts as a point, so even a tiny part counts.
      if (part.area() < 1e-6) continue;
      if (part.intersect(below).area() < 1e-4) {
        const box = part.bounds();
        found.push({
          z: Number(z.toFixed(2)),
          area: Number(part.area().toFixed(4)),
          at: [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2].map((value) => Number(value.toFixed(1))),
          box: { min: box.min, max: box.max }
        });
      }
    }
    below = layer;
  }
  return found;
}

// Returns true when `island` lies inside one of the `known` islands, at about
// the same height, so it was already in the original block. The cut can split
// one original island into several smaller ones.
export function isKnownIsland(island, known) {
  const margin = 1; // mm
  return known.some(
    (other) =>
      Math.abs(other.z - island.z) <= 0.3 &&
      island.box.min[0] >= other.box.min[0] - margin &&
      island.box.min[1] >= other.box.min[1] - margin &&
      island.box.max[0] <= other.box.max[0] + margin &&
      island.box.max[1] <= other.box.max[1] + margin
  );
}

// The grid under a block: where its cells are.
// Returns { across, deep, x0, y0 } or { reason }.
//
// The base outline at OUTLINE_AT gives the grid for most blocks. Some blocks
// have a broken edge, or texture that sticks out, so the outline is not whole
// squares. For those, the plug that fits the XL grid gives the grid. The plug
// is a clean rectangle PLUG_INSET smaller than the squares it fills, and its
// centre is the centre of the grid.
export function gridUnder(solid) {
  const outline = solid.slice(OUTLINE_AT);
  if (outline.area() <= 0) return { reason: `the block has no base at ${OUTLINE_AT} mm` };
  const box = outline.bounds();
  const width = box.max[0] - box.min[0];
  const depth = box.max[1] - box.min[1];
  const fromOutline = gridFromBox(box, 0, WHOLE_SQUARE_TOLERANCE);
  if (fromOutline) return fromOutline;

  const plug = solid.slice(PLUG_AT);
  const fromPlug = plug.area() > 0 ? gridFromBox(plug.bounds(), PLUG_INSET, PLUG_TOLERANCE) : null;
  if (fromPlug) return fromPlug;

  return { reason: `the base is ${width.toFixed(1)} × ${depth.toFixed(1)} mm, not a whole number of ${SQUARE} mm squares` };
}

// The grid centred on `box`, when the box plus `inset` is within `tolerance`
// of whole squares on both sides. Otherwise null.
function gridFromBox(box, inset, tolerance) {
  const width = box.max[0] - box.min[0] + inset;
  const depth = box.max[1] - box.min[1] + inset;
  const across = Math.round(width / SQUARE);
  const deep = Math.round(depth / SQUARE);
  const whole = (size, squares) => squares > 0 && Math.abs(size - squares * SQUARE) <= tolerance;
  if (!whole(width, across) || !whole(depth, deep)) return null;
  const centreX = (box.min[0] + box.max[0]) / 2;
  const centreY = (box.min[1] + box.max[1]) / 2;
  return { across, deep, x0: centreX - (across * SQUARE) / 2, y0: centreY - (deep * SQUARE) / 2 };
}

// The bars on every cell edge of the grid, including the outer edges, in
// block coordinates. With `clearance` > 0 the bars are widened by that much
// on each side and moved down by the same amount, so their tops stay at the
// grid top. Where two bars cross, `flatCrossings` adds a square with a flat
// ceiling at the bar top (see convertToClassicGrid).
function gridBars(wasm, grid, clearance, flatCrossings) {
  const { CrossSection, Manifold } = wasm;
  let profile = new CrossSection([BAR_PROFILE]);
  if (clearance > 0) profile = profile.offset(clearance, 'Miter').translate([0, -clearance]);
  const box = profile.bounds();
  const barWidth = box.max[0] - box.min[0];
  const barTop = box.max[1];

  const { across, deep, x0, y0 } = grid;
  const centreX = x0 + (across * SQUARE) / 2;
  const centreY = y0 + (deep * SQUARE) / 2;
  // Bars run one square past the block on each end, so they cut cleanly through its edges.
  const bar = (length) => profile.extrude(length).rotate([90, 0, 0]).translate([0, length / 2, -SEAT]);

  const parts = [];
  for (let i = 0; i <= across; i++) parts.push(bar((deep + 2) * SQUARE).translate([x0 + i * SQUARE, centreY, 0]));
  for (let j = 0; j <= deep; j++) parts.push(bar((across + 2) * SQUARE).rotate([0, 0, 90]).translate([centreX, y0 + j * SQUARE, 0]));
  if (flatCrossings) {
    // From 1 mm below the bars' bottom up to the bar top.
    const height = barTop + 1;
    for (let i = 0; i <= across; i++) {
      for (let j = 0; j <= deep; j++) {
        parts.push(Manifold.cube([barWidth, barWidth, height], true).translate([x0 + i * SQUARE, y0 + j * SQUARE, height / 2 - 1 - SEAT]));
      }
    }
  }
  return Manifold.union(parts);
}

// Converts one XL block. `buffer` is the block's binary STL.
//
// Returns { ok: true, buffer, across, deep, volumeRemoved } when the block
// converts cleanly, or { ok: false, reason } when it does not:
//   - the file is not a closed, binary STL
//   - the base outline is not a whole number of 35 mm squares
//   - the cut removes more than half of the block (a sign of a wrong outline)
//   - the result does not seat on the classic grid at SEAT
//   - the result does not rest on the bars, such as a column that would drop into a cell
//   - the result has places that need supports where the original had none
export async function convertToClassicGrid(buffer) {
  const wasm = await loadManifold();
  let original;
  try {
    original = solidFromStl(wasm, buffer);
  } catch (error) {
    return { ok: false, reason: error.message };
  }
  const bottom = original.boundingBox().min[2];
  const block = original.translate([0, 0, -bottom]);

  const grid = gridUnder(block);
  if (grid.reason) return { ok: false, reason: grid.reason };

  // Where two bars cross, their sloped sides meet in a crease that points down.
  // Next to a hole, that crease can start in mid-air and need a support, so
  // each crossing is cut as a square with a flat ceiling, which prints as a short bridge.
  const cutter = gridBars(wasm, grid, CLEARANCE, true);
  let result = block.subtract(cutter);
  const volume = block.volume();
  if (result.volume() < volume / 2) return { ok: false, reason: 'the cut removed more than half of the block' };

  // Cutting next to a hole can leave loose slivers.
  const parts = result.decompose();
  const kept = parts.filter((part) => part.volume() >= SLIVER_VOLUME);
  if (kept.length === 0) return { ok: false, reason: 'nothing is left after the cut' };
  if (kept.length !== parts.length) result = wasm.Manifold.compose(kept);

  // The block must rest on the bar tops with no overlap.
  const overlap = result.intersect(gridBars(wasm, grid, 0, false)).volume();
  if (overlap > 0.01) return { ok: false, reason: `the block overlaps the classic grid by ${overlap.toFixed(2)} mm³` };

  // Check the layers up to 2 mm above the bar tops, which covers everything the cut changed.
  const top = BAR_PROFILE[3][1] - SEAT + 2;
  const before = findIslands(block, top);
  const added = findIslands(result, top).filter((island) => !isKnownIsland(island, before));
  if (added.length > 0) {
    const first = added[0];
    return {
      ok: false,
      reason: `the cut leaves ${added.length} place${added.length === 1 ? '' : 's'} that need supports, the first at (${first.at.join(', ')}) and ${first.z} mm up`
    };
  }

  // The block must also touch the bar tops. Raising the bars a little shows where it rests.
  const contact = result.intersect(gridBars(wasm, grid, 0, false).translate([0, 0, REST_CHECK])).volume();
  if (contact < MIN_REST_VOLUME) return { ok: false, reason: 'the block does not rest on the classic grid bars' };

  return { ok: true, buffer: stlFromSolid(result), across: grid.across, deep: grid.deep, volumeRemoved: volume - result.volume() };
}
