import { beforeAll, describe, expect, it } from 'vitest';
import { BASE_BLOCK_OVERLAP, BASE_TOP_Z, GRID_HEIGHT } from './blockDimensions.js';
import { buildBase, buildGrid, buildPiece, removeSlivers, toManifold, toTriangleSoup } from './mergeGeometry.js';
import { createLayout, placeBlock } from './mergeLayout.js';
import { sliceExtents } from './blockProfile.js';
import { loadWasm, syntheticBlock } from './mergeFixtures.js';

let wasm;

let ground;

let wall;

let marked;

let big;

beforeAll(async () => {
  wasm = await loadWasm();
  ground = await syntheticBlock();
  // A wall-style block has a longer plug. Its top is at the same height as the ground block's once aligned.
  wall = await syntheticBlock({ plugExtension: 6.75 });
  marked = await syntheticBlock({ markerOnPlusX: true });
  big = await syntheticBlock({ cells: 2 });
});

describe('toManifold', () => {
  it('builds a closed solid from a closed triangle soup', () => {
    const solid = toManifold(wasm, ground, 'ground');
    expect(solid.volume()).toBeGreaterThan(0);
    solid.delete();
  });
  it('rejects an open mesh and names the block', () => {
    const open = ground.slice(0, ground.length - 9); // one triangle missing
    expect(() => toManifold(wasm, open, 'HG/open.stl')).toThrow(/HG\/open\.stl: the mesh is not a closed solid/);
  });
});

describe('buildBase', () => {
  it('covers the full piece at the top and has a single plug at the bottom', () => {
    const base = buildBase(wasm, 3, 4, 'xl');
    const box = base.boundingBox();
    expect(box.max[0] - box.min[0]).toBeCloseTo(105, 3);
    expect(box.max[1] - box.min[1]).toBeCloseTo(140, 3);
    expect(box.min[2]).toBeCloseTo(0, 6);
    expect(box.max[2]).toBeCloseTo(BASE_TOP_Z + BASE_BLOCK_OVERLAP, 6);
    const plug = base.slice(3).bounds();
    expect(plug.max[0] - plug.min[0]).toBeCloseTo(105 - 2 * 4.56, 3);
    base.delete();
  });
});

describe('buildGrid', () => {
  it('is a frame with one opening sized for the piece base', () => {
    const grid = buildGrid(wasm, 3, 4, 'xl');
    const box = grid.boundingBox();
    expect([box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]].map((v) => +v.toFixed(3))).toEqual([105, 140, GRID_HEIGHT]);
    expect(grid.genus()).toBe(1); // one opening through the frame
    // The 3x3 version matches "XL Grid Without Lock.stl": a 105 mm frame with a 97 mm opening,
    // and a chamfer that widens the opening by 1 mm per side for each mm of height.
    const xl = buildGrid(wasm, 3, 3, 'xl');
    expect(xl.slice(5).area()).toBeCloseTo(105 ** 2 - 97 ** 2, 2);
    expect(xl.slice(13.5).area()).toBeCloseTo(105 ** 2 - 100.5 ** 2, 2);
    grid.delete();
    xl.delete();
  });
});

describe('buildPiece', () => {
  it('refuses a layout with no blocks', () => {
    expect(() => buildPiece(wasm, createLayout(2, 3), new Map(), 'cells')).toThrow('Place at least one block.');
  });
  it('puts ground and wall blocks at the same level, as one solid', () => {
    let layout = createLayout(2, 1);
    layout = placeBlock(layout, 0, 0, 'ground.stl');
    layout = placeBlock(layout, 1, 0, 'wall.stl');
    const piece = buildPiece(
      wasm,
      layout,
      new Map([
        ['ground.stl', ground],
        ['wall.stl', wall]
      ]),
      'xl'
    );
    expect(piece.status()).toBe('NoError');
    expect(piece.decompose()).toHaveLength(1);
    const box = piece.boundingBox();
    expect(box.max[0] - box.min[0]).toBeCloseTo(70, 3);
    expect(box.max[2]).toBeCloseTo(19.6, 3);
    // Both halves reach the same top height.
    const soup = toTriangleSoup(piece);
    const left = sliceExtents(soup, 19.5);
    expect(left.minX).toBeCloseTo(-35, 3);
    expect(left.maxX).toBeCloseTo(35, 3);
    // Below the base top there is only the shared base: one plug, not two.
    const plugSlice = piece.slice(3).toPolygons();
    expect(plugSlice).toHaveLength(1);
    piece.delete();
  });
  it('turns a block clockwise from above for each quarter turn', () => {
    const markerCentre = (rotation) => {
      const layout = placeBlock(createLayout(1, 1), 0, 0, 'marked.stl', rotation);
      const piece = buildPiece(wasm, layout, new Map([['marked.stl', marked]]), 'xl');
      const top = piece.slice(25).bounds(); // only the marker post reaches this height
      piece.delete();
      return [Math.round((top.min[0] + top.max[0]) / 2), Math.round((top.min[1] + top.max[1]) / 2)];
    };
    expect(markerCentre(0)).toEqual([15, 0]);
    expect(markerCentre(1)).toEqual([0, -15]); // +X edge turns to the near (-Y) edge
    expect(markerCentre(2)).toEqual([-15, 0]);
    expect(markerCentre(3)).toEqual([0, 15]);
  });
  it('places a block in the right cell', () => {
    const layout = placeBlock(createLayout(3, 4), 2, 0, 'marked.stl');
    const piece = buildPiece(wasm, layout, new Map([['marked.stl', marked]]), 'xl');
    const top = piece.slice(25).bounds();
    expect((top.min[0] + top.max[0]) / 2).toBeCloseTo(35 + 15, 3);
    expect((top.min[1] + top.max[1]) / 2).toBeCloseTo(52.5, 3);
    piece.delete();
  });
  it('rejects a block that covers more than one cell', () => {
    const layout = placeBlock(createLayout(2, 2), 0, 0, 'big.stl');
    expect(() => buildPiece(wasm, layout, new Map([['big.stl', big]]), 'xl')).toThrow(/big\.stl: only 1x1 blocks.*2x2/);
  });
  it('rejects a placement whose mesh was not loaded', () => {
    const layout = placeBlock(createLayout(1, 1), 0, 0, 'missing.stl');
    expect(() => buildPiece(wasm, layout, new Map(), 'xl')).toThrow(/missing\.stl: the mesh was not loaded/);
  });
});

describe('empty squares', () => {
  // An L of three squares: the top-right square of a 2x2 piece is empty.
  const lShape = [[0, 0], [0, 1], [1, 1]];
  const inset = 4.56;

  it('get no base with 1x1 plugs', () => {
    const base = buildBase(wasm, 2, 2, 'cells', lShape);
    expect(base.slice(3).toPolygons()).toHaveLength(3);
    expect(base.slice(BASE_TOP_Z).area()).toBeCloseTo(3 * 35 * 35, 1);
    // Nothing stands in the empty square.
    expect(base.slice(BASE_TOP_Z).bounds().max[0]).toBeCloseTo(35, 3);
    const emptySquare = wasm.Manifold.cube([35, 35, 30]).translate([0, 0, -1]);
    const overlap = base.intersect(emptySquare);
    expect(overlap.volume()).toBeCloseTo(0, 3);
    for (const m of [base, emptySquare, overlap]) m.delete();
  });

  it('get no base with an XL plug, whose outline follows the occupied squares', () => {
    const base = buildBase(wasm, 2, 2, 'xl', lShape);
    expect(base.decompose()).toHaveLength(1);
    // The plug is the L shrunk by the plug inset: a 2x2 square shrunk by the inset, less the empty square grown by it.
    expect(base.slice(3).area()).toBeCloseTo((70 - 2 * inset) ** 2 - 35 * 35, 1);
    expect(base.slice(BASE_TOP_Z).area()).toBeCloseTo(3 * 35 * 35, 1);
    base.delete();
  });

  it('gives the same XL base as before for a full rectangle', () => {
    const base = buildBase(wasm, 3, 2, 'xl');
    expect(base.slice(3).area()).toBeCloseTo((105 - 2 * inset) * (70 - 2 * inset), 1);
    base.delete();
  });

  it('leave a gap in the piece that a separate block fits', () => {
    let layout = createLayout(3, 1);
    layout = placeBlock(layout, 0, 0, 'ground.stl');
    layout = placeBlock(layout, 2, 0, 'ground.stl');
    const piece = buildPiece(wasm, layout, new Map([['ground.stl', ground]]), 'cells');
    // Two blocks with an empty square between them are two parts.
    expect(piece.decompose()).toHaveLength(2);
    const middle = wasm.Manifold.cube([35, 35, 40], true).translate([0, 0, 15]);
    const overlap = piece.intersect(middle);
    expect(overlap.volume()).toBeCloseTo(0, 3);
    for (const m of [piece, middle, overlap]) m.delete();
  });

  it('refuses a base with no squares', () => {
    expect(() => buildBase(wasm, 2, 2, 'cells', [])).toThrow('at least one square');
  });
});

describe('1x1 plug base style', () => {
  it('puts one standard plug under each cell, joined above the skirts', () => {
    const base = buildBase(wasm, 3, 4, 'cells');
    expect(base.decompose()).toHaveLength(1);
    const plugs = base.slice(3);
    expect(plugs.toPolygons()).toHaveLength(12);
    expect(plugs.area()).toBeCloseTo(12 * (35 - 2 * 4.56) ** 2, 1);
    // Above the skirts the base is one full-size slab.
    expect(base.slice(BASE_TOP_Z).area()).toBeCloseTo(105 * 140, 1);
    const box = base.boundingBox();
    expect(box.max[2]).toBeCloseTo(BASE_TOP_Z + BASE_BLOCK_OVERLAP, 6);
    base.delete();
  });
  it('has the same bottom outline as a single block under every cell', async () => {
    const base = buildBase(wasm, 2, 1, 'cells');
    const single = await syntheticBlock();
    for (const z of [0.5, 3, 6, 9]) {
      const b = base.slice(z).bounds();
      const half = sliceExtents(single, z);
      // Left cell is centred at x = -17.5, so its outline starts at -17.5 + (single block's minX).
      expect(b.min[0]).toBeCloseTo(-17.5 + half.minX, 2);
    }
    base.delete();
  });
  it('makes a grid with one opening per cell, like "Grid 3X3.stl"', () => {
    const grid = buildGrid(wasm, 3, 3, 'cells');
    expect(grid.genus()).toBe(9);
    // 27 mm openings below the chamfer.
    expect(grid.slice(5).area()).toBeCloseTo(105 ** 2 - 9 * 27 ** 2, 2);
    grid.delete();
  });
  it('builds a piece whose underside has one plug per cell, as one solid', () => {
    let layout = createLayout(2, 2);
    layout = placeBlock(layout, 0, 0, 'ground.stl');
    layout = placeBlock(layout, 1, 0, 'wall.stl');
    layout = placeBlock(layout, 0, 1, 'wall.stl');
    layout = placeBlock(layout, 1, 1, 'ground.stl');
    const piece = buildPiece(
      wasm,
      layout,
      new Map([
        ['ground.stl', ground],
        ['wall.stl', wall]
      ]),
      'cells'
    );
    expect(piece.decompose()).toHaveLength(1);
    expect(piece.slice(3).toPolygons()).toHaveLength(4);
    piece.delete();
  });
});

describe('removeSlivers', () => {
  it('drops parts with almost no volume and keeps real parts', () => {
    const a = wasm.Manifold.cube([10, 10, 10]);
    const sliver = wasm.Manifold.cube([1, 1, 0.0001]).translate([20, 0, 0]);
    const b = wasm.Manifold.cube([2, 2, 2]).translate([40, 0, 0]);
    const all = wasm.Manifold.compose([a, sliver, b]);
    const cleaned = removeSlivers(wasm, all);
    expect(cleaned.decompose()).toHaveLength(2);
    expect(cleaned.volume()).toBeCloseTo(1008, 3);
    for (const m of [a, sliver, b, all, cleaned]) m.delete();
  });
});
