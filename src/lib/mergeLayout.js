// The layout of a merged piece: a grid of cells, each empty or holding one 1x1 block.
// All functions return a new layout and leave the input unchanged.
//
// A layout looks like:
//   { cols, rows, cells }
// `cells` is row-major. Row 0 is the top row (the far edge in the top-view grid).
// Each cell is null or a placement:
//   { id, rotation }
// `id` is the catalog model id, and `rotation` is 0 to 3 quarter turns clockwise, seen from above.

import { CELL_SIZE } from './blockDimensions.js';

export const MIN_SIZE = 1;
export const MAX_SIZE = 8;

export function createLayout(cols, rows) {
  assertSize(cols, rows);
  return { cols, rows, cells: Array.from({ length: cols * rows }, () => null) };
}

/** Changes the size. Blocks inside the new size keep their cells; blocks outside it are dropped. */
export function resizeLayout(layout, cols, rows) {
  assertSize(cols, rows);
  const next = createLayout(cols, rows);
  for (let row = 0; row < Math.min(rows, layout.rows); row++) {
    for (let col = 0; col < Math.min(cols, layout.cols); col++) {
      next.cells[row * cols + col] = layout.cells[row * layout.cols + col];
    }
  }
  return next;
}

export function getCell(layout, col, row) {
  return layout.cells[cellIndex(layout, col, row)];
}

export function placeBlock(layout, col, row, id, rotation = 0) {
  return withCell(layout, col, row, { id, rotation });
}

export function clearCell(layout, col, row) {
  return withCell(layout, col, row, null);
}

/** Turns the block in a cell one quarter turn clockwise. An empty cell stays empty. */
export function rotateCell(layout, col, row) {
  const current = getCell(layout, col, row);
  if (!current) return layout;
  return withCell(layout, col, row, { ...current, rotation: (current.rotation + 1) % 4 });
}

/**
 * Centre of a cell in model coordinates, in millimetres.
 * The piece is centred on the origin. +X is to the right and +Y is toward row 0.
 */
export function cellCenter(layout, col, row) {
  cellIndex(layout, col, row);
  return [(col - (layout.cols - 1) / 2) * CELL_SIZE, ((layout.rows - 1) / 2 - row) * CELL_SIZE];
}

/** Rotation in degrees about +Z for a placement. Clockwise from above is a negative angle. */
export function rotationDegrees(rotation) {
  return rotation === 0 ? 0 : -90 * rotation;
}

/** True when the value has the shape of a Layout. Used to check data loaded from storage. */
export function isLayout(value) {
  if (typeof value !== 'object' || value === null) return false;
  const v = value;
  if (!Number.isInteger(v.cols) || !Number.isInteger(v.rows) || !Array.isArray(v.cells)) return false;
  if (v.cols < MIN_SIZE || v.cols > MAX_SIZE || v.rows < MIN_SIZE || v.rows > MAX_SIZE) return false;
  if (v.cells.length !== v.cols * v.rows) return false;
  return v.cells.every((c) => c === null || (typeof c === 'object' && typeof c.id === 'string' && [0, 1, 2, 3].includes(c.rotation)));
}

function withCell(layout, col, row, value) {
  const cells = layout.cells.slice();
  cells[cellIndex(layout, col, row)] = value;
  return { ...layout, cells };
}

function cellIndex(layout, col, row) {
  if (!Number.isInteger(col) || !Number.isInteger(row) || col < 0 || row < 0 || col >= layout.cols || row >= layout.rows) {
    throw new RangeError(`Cell (${col}, ${row}) is outside a ${layout.cols}x${layout.rows} layout.`);
  }
  return row * layout.cols + col;
}

function assertSize(cols, rows) {
  for (const n of [cols, rows]) {
    if (!Number.isInteger(n) || n < MIN_SIZE || n > MAX_SIZE) {
      throw new RangeError(`Layout size must be a whole number from ${MIN_SIZE} to ${MAX_SIZE}; got ${n}.`);
    }
  }
}

/** The occupied squares, as [col, row], in row order. */
export function occupiedSquares(layout) {
  const squares = [];
  layout.cells.forEach((cell, index) => {
    if (cell) squares.push([index % layout.cols, Math.floor(index / layout.cols)]);
  });
  return squares;
}

/** True when every square holds a block. */
export function isFull(layout) {
  return layout.cells.every(Boolean);
}

/**
 * How many separate parts the placed blocks make.
 * Blocks join only along a shared side; blocks that touch at a corner or not at all are separate parts.
 */
export function countParts(layout) {
  const remaining = new Set(occupiedSquares(layout).map(([col, row]) => `${col},${row}`));
  let parts = 0;
  for (const start of [...remaining]) {
    if (!remaining.has(start)) continue;
    parts++;
    const stack = [start];
    remaining.delete(start);
    while (stack.length > 0) {
      const [col, row] = stack.pop().split(',').map(Number);
      for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const key = `${col + dc},${row + dr}`;
        if (remaining.has(key)) {
          remaining.delete(key);
          stack.push(key);
        }
      }
    }
  }
  return parts;
}
