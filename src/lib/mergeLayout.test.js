import { describe, expect, it } from 'vitest';
import {
  cellCenter,
  clearCell,
  countParts,
  createLayout,
  getCell,
  isFull,
  isLayout,
  occupiedSquares,
  placeBlock,
  resizeLayout,
  rotateCell,
  rotationDegrees
} from './mergeLayout.js';

describe('createLayout', () => {
  it('makes an empty grid of the given size', () => {
    const layout = createLayout(3, 4);
    expect(layout.cells).toHaveLength(12);
    expect(layout.cells.every((c) => c === null)).toBe(true);
  });
  it.each([
    [0, 3],
    [3, 0],
    [9, 3],
    [3, 9],
    [2.5, 3]
  ])('rejects size %s x %s', (cols, rows) => {
    expect(() => createLayout(cols, rows)).toThrow(RangeError);
  });
});

describe('cell changes', () => {
  it('places, rotates, and clears a block without changing the input layout', () => {
    const empty = createLayout(2, 2);
    const placed = placeBlock(empty, 1, 0, 'HG/a.stl');
    expect(getCell(empty, 1, 0)).toBeNull();
    expect(getCell(placed, 1, 0)).toEqual({ id: 'HG/a.stl', rotation: 0 });
    const turned = rotateCell(placed, 1, 0);
    expect(getCell(turned, 1, 0)?.rotation).toBe(1);
    expect(getCell(placed, 1, 0)?.rotation).toBe(0);
    expect(getCell(clearCell(turned, 1, 0), 1, 0)).toBeNull();
  });
  it('wraps rotation from three quarter turns back to zero', () => {
    let layout = placeBlock(createLayout(1, 1), 0, 0, 'a.stl', 3);
    layout = rotateCell(layout, 0, 0);
    expect(getCell(layout, 0, 0)?.rotation).toBe(0);
  });
  it('leaves an empty cell unchanged when rotated', () => {
    const layout = createLayout(1, 1);
    expect(rotateCell(layout, 0, 0)).toBe(layout);
  });
  it.each([
    [-1, 0],
    [0, -1],
    [2, 0],
    [0, 2],
    [0.5, 0]
  ])('rejects cell (%s, %s) outside a 2x2 layout', (col, row) => {
    expect(() => placeBlock(createLayout(2, 2), col, row, 'a.stl')).toThrow(RangeError);
    expect(() => getCell(createLayout(2, 2), col, row)).toThrow(RangeError);
  });
});

describe('resizeLayout', () => {
  it('keeps blocks inside the new size and drops the rest', () => {
    let layout = createLayout(3, 3);
    layout = placeBlock(layout, 0, 0, 'keep.stl');
    layout = placeBlock(layout, 2, 2, 'drop.stl');
    const smaller = resizeLayout(layout, 2, 4);
    expect(smaller.cols).toBe(2);
    expect(smaller.rows).toBe(4);
    expect(getCell(smaller, 0, 0)?.id).toBe('keep.stl');
    expect(smaller.cells.filter(Boolean)).toHaveLength(1);
  });
  it('rejects a size outside the limits', () => {
    expect(() => resizeLayout(createLayout(2, 2), 0, 2)).toThrow(RangeError);
  });
});

describe('cellCenter', () => {
  it('centres the piece on the origin with row 0 at +Y', () => {
    const layout = createLayout(3, 4);
    expect(cellCenter(layout, 0, 0)).toEqual([-35, 52.5]);
    expect(cellCenter(layout, 2, 3)).toEqual([35, -52.5]);
    expect(cellCenter(createLayout(1, 1), 0, 0)).toEqual([0, 0]);
  });
  it('rejects a cell outside the layout', () => {
    expect(() => cellCenter(createLayout(1, 1), 1, 0)).toThrow(RangeError);
  });
});

describe('rotationDegrees', () => {
  it('turns clockwise from above, which is a negative angle about +Z', () => {
    expect([0, 1, 2, 3].map((r) => rotationDegrees(r))).toEqual([0, -90, -180, -270]);
  });
});

describe('isLayout', () => {
  it('accepts a valid layout', () => {
    expect(isLayout(placeBlock(createLayout(2, 1), 0, 0, 'a.stl', 2))).toBe(true);
  });
  it.each([
    ['null', null],
    ['a string', 'layout'],
    ['a size over the limit', { cols: 9, rows: 1, cells: new Array(9).fill(null) }],
    ['a wrong cell count', { cols: 2, rows: 2, cells: [null] }],
    ['a bad rotation', { cols: 1, rows: 1, cells: [{ id: 'a.stl', rotation: 4 }] }],
    ['a missing id', { cols: 1, rows: 1, cells: [{ rotation: 0 }] }]
  ])('rejects %s', (_label, value) => {
    expect(isLayout(value)).toBe(false);
  });
});

describe('occupied squares', () => {
  const place = (layout, squares) => squares.reduce((l, [col, row]) => placeBlock(l, col, row, 'a'), layout);

  it('lists the occupied squares in row order', () => {
    expect(occupiedSquares(place(createLayout(3, 2), [[2, 1], [0, 0]]))).toEqual([[0, 0], [2, 1]]);
  });

  it('knows when every square holds a block', () => {
    expect(isFull(place(createLayout(2, 1), [[0, 0], [1, 0]]))).toBe(true);
    expect(isFull(place(createLayout(2, 1), [[0, 0]]))).toBe(false);
  });

  it('counts blocks joined along a side as one part', () => {
    expect(countParts(place(createLayout(3, 3), [[0, 0], [0, 1], [1, 1], [2, 1]]))).toBe(1);
  });

  it('counts blocks that touch only at a corner, or not at all, as separate parts', () => {
    expect(countParts(place(createLayout(2, 2), [[0, 0], [1, 1]]))).toBe(2);
    expect(countParts(place(createLayout(3, 1), [[0, 0], [2, 0]]))).toBe(2);
    expect(countParts(createLayout(2, 2))).toBe(0);
  });
});
