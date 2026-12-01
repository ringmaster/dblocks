import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { convertBlocks } from './regrid-pool.js';
import { BAR_PROFILE, convertToClassicGrid, findIslands, gridUnder, isKnownIsland, loadManifold, SEAT, solidFromStl, SQUARE, stlFromSolid } from './regrid.js';

let wasm;
beforeAll(async () => {
  wasm = await loadManifold();
});

// A box with its lowest corner at `at`.
function box(size, at = [0, 0, 0]) {
  return wasm.Manifold.cube(size).translate(at);
}

// A simple XL-style block: a base `across` × `deep` squares and 18 mm tall,
// centred on the origin.
function block(across, deep, height = 18) {
  return box([across * SQUARE, deep * SQUARE, height], [(-across * SQUARE) / 2, (-deep * SQUARE) / 2, 0]);
}

// An XL-style plug for one square: 25.87 mm across and 5 mm tall, centred on the origin.
function plug() {
  return box([25.87, 25.87, 5], [-12.935, -12.935, 0]);
}

// A one-square block with a 25.87 mm plug and a top that is 5 mm short at the front.
function brokenBlock() {
  return plug().add(box([35, 30, 13], [-17.5, -12.5, 5]));
}

describe('STL reading and writing', () => {
  it('reads back the solid it writes', () => {
    const solid = solidFromStl(wasm, stlFromSolid(block(2, 1)));
    expect(solid.volume()).toBeCloseTo(70 * 35 * 18, 3);
  });

  it('rejects a file that is not a binary STL', () => {
    expect(() => solidFromStl(wasm, Buffer.from('solid ascii\nendsolid\n'))).toThrow('not a binary STL');
  });

  it('rejects triangles that do not close', () => {
    const buffer = stlFromSolid(block(1, 1));
    // Drop the last triangle, which leaves a hole in the surface.
    const open = Buffer.from(buffer.subarray(0, buffer.length - 50));
    open.writeUInt32LE(buffer.readUInt32LE(80) - 1, 80);
    expect(() => solidFromStl(wasm, open)).toThrow('closed solid');
  });
});

describe('gridUnder', () => {
  it('counts the squares under the base outline', () => {
    expect(gridUnder(block(3, 2))).toEqual({ across: 3, deep: 2, x0: -52.5, y0: -35 });
  });

  it('accepts a base within the tolerance of whole squares', () => {
    expect(gridUnder(box([70.4, 35, 18])).across).toBe(2);
  });

  it('rejects a base that is not whole squares', () => {
    expect(gridUnder(box([80, 35, 18])).reason).toBe('the base is 80.0 × 35.0 mm, not a whole number of 35 mm squares');
  });

  it('uses the plug when the outline is not whole squares', () => {
    // A one-square plug, under a top with a broken front edge (35 × 30 mm), like CD-157.
    expect(gridUnder(brokenBlock())).toEqual({ across: 1, deep: 1, x0: -17.5, y0: -17.5 });
  });

  it('rejects a block with no base at the outline height', () => {
    expect(gridUnder(box([70, 70, 10])).reason).toBe('the block has no base at 11.5 mm');
  });
});

describe('findIslands', () => {
  it('finds a part that starts in mid-air', () => {
    const floating = box([10, 10, 5]).add(box([4, 4, 3], [20, 0, 2]));
    const found = findIslands(floating, 4);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ z: 2, at: [22, 2] });
  });

  it('does not count an overhang that hangs from printed material', () => {
    const overhang = box([10, 10, 3]).add(box([20, 10, 2], [0, 0, 3]));
    expect(findIslands(overhang, 4)).toEqual([]);
  });

  it('treats specks below the flat bottom as printed on the plate', () => {
    const speck = box([1, 1, 0.1], [4, 4, 0]);
    const raised = box([10, 10, 5], [0, 0, 0.1]).add(speck);
    expect(findIslands(raised, 4)).toEqual([]);
  });

  it('matches an island that lies inside a known one', () => {
    const known = [{ z: 4.9, area: 100, at: [0, 0], box: { min: [-5, -5], max: [5, 5] } }];
    const inside = { z: 5, area: 4, at: [3, 3], box: { min: [2, 2], max: [4, 4] } };
    expect(isKnownIsland(inside, known)).toBe(true);
    expect(isKnownIsland({ ...inside, box: { min: [2, 2], max: [8, 4] } }, known)).toBe(false);
    expect(isKnownIsland({ ...inside, z: 6 }, known)).toBe(false);
  });
});

describe('convertToClassicGrid', () => {
  it('cuts a channel for each bar and keeps the rest', async () => {
    const result = await convertToClassicGrid(stlFromSolid(block(2, 2)));
    expect(result).toMatchObject({ ok: true, across: 2, deep: 2 });

    const converted = solidFromStl(wasm, result.buffer);
    // The middle of each cell still reaches the plate.
    const bottom = converted.slice(0.5);
    for (const [x, y] of [[-17.5, -17.5], [17.5, -17.5], [-17.5, 17.5], [17.5, 17.5]]) {
      expect(bottom.intersect(new wasm.CrossSection([[[x - 1, y - 1], [x + 1, y - 1], [x + 1, y + 1], [x - 1, y + 1]]])).area()).toBeCloseTo(4, 3);
    }
    // The middle bar line has no material up to the bar top.
    const barTop = BAR_PROFILE[3][1] - SEAT;
    const middle = new wasm.CrossSection([[[-0.5, -10], [0.5, -10], [0.5, 10], [-0.5, 10]]]);
    expect(converted.slice(barTop - 0.1).intersect(middle).area()).toBe(0);
    expect(converted.slice(barTop + 0.1).intersect(middle).area()).toBeCloseTo(20, 3);
    // The block keeps its height.
    expect(converted.boundingBox().max[2]).toBeCloseTo(18, 3);
  });

  it('skips a block whose base is not whole squares', async () => {
    const result = await convertToClassicGrid(stlFromSolid(box([80, 35, 18])));
    expect(result).toEqual({ ok: false, reason: 'the base is 80.0 × 35.0 mm, not a whole number of 35 mm squares' });
  });

  it('converts a block with a broken edge, placed by its plug', async () => {
    expect(await convertToClassicGrid(stlFromSolid(brokenBlock()))).toMatchObject({ ok: true, across: 1, deep: 1 });
  });

  it('skips a column that would drop into a cell', async () => {
    // The plug fills one square, but the column above it is too narrow to reach the bars.
    const column = plug().add(box([25.87, 25.87, 30], [-12.935, -12.935, 5]));
    expect(await convertToClassicGrid(stlFromSolid(column))).toEqual({ ok: false, reason: 'the block does not rest on the classic grid bars' });
  });

  it('skips a file that is not an STL', async () => {
    expect(await convertToClassicGrid(Buffer.from('not an stl'))).toEqual({ ok: false, reason: 'the file is not a binary STL' });
  });

  it('skips a block where the cut would leave a part in mid-air', async () => {
    // A slab held up by a thin post that stands on a bar line. The cut removes
    // the post's foot, so what is left of the post starts in mid-air.
    const slab = box([70, 70, 8], [-35, -35, 10]);
    const post = box([2, 2, 10], [-1, -18.5, 0]);
    const result = await convertToClassicGrid(stlFromSolid(slab.add(post)));
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/^the cut leaves 1 place that need supports, the first at \(0, -17\.5\)/);
  });
});

describe('convertBlocks', () => {
  let dir;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'regrid-'));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('converts each block in a worker and writes the good ones', async () => {
    writeFileSync(join(dir, 'good.stl'), stlFromSolid(block(1, 2)));
    writeFileSync(join(dir, 'bad.stl'), stlFromSolid(box([50, 35, 18])));
    const jobs = ['good', 'bad'].map((name) => ({ sourcePath: join(dir, `${name}.stl`), outputPath: join(dir, 'out', `${name}.stl`) }));
    const finished = [];
    const results = await convertBlocks(jobs, { workers: 2, onDone: (job, result, done) => finished.push(done) });

    expect(finished.sort()).toEqual([1, 2]);
    expect(results[0]).toMatchObject({ ok: true, across: 1, deep: 2, bytes: readFileSync(jobs[0].outputPath).length });
    expect(results[0].size[2]).toBeCloseTo(18, 3);
    expect(results[1]).toEqual({ ok: false, reason: 'the base is 50.0 × 35.0 mm, not a whole number of 35 mm squares' });
  });

  it('reports a missing source file as a crash', async () => {
    const [result] = await convertBlocks([{ sourcePath: join(dir, 'missing.stl'), outputPath: join(dir, 'out', 'missing.stl') }]);
    expect(result).toMatchObject({ ok: false, crashed: true });
    expect(result.reason).toMatch(/ENOENT/);
  });
});
