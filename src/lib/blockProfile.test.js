import { describe, expect, it } from 'vitest';
import { BASE_SKIRT_MID_Z } from './blockDimensions.js';
import { cellsFromPlugWidth, measureBlock, sliceExtents } from './blockProfile.js';
import { plainBox, syntheticBlock } from './mergeFixtures.js';

describe('sliceExtents', () => {
  it('returns null above the mesh', async () => {
    expect(sliceExtents(await syntheticBlock(), 100)).toBeNull();
  });
  it('returns the plug outline near the bottom', async () => {
    const e = sliceExtents(await syntheticBlock(), 3);
    expect(e.maxX - e.minX).toBeCloseTo(35 - 2 * 4.56, 2);
  });
});

describe('cellsFromPlugWidth', () => {
  it.each([
    [25.88, 1],
    [24, 1],
    [60.9, 2],
    [95.8, 3]
  ])('plug width %s mm is %s cells', (width, cells) => {
    expect(cellsFromPlugWidth(width)).toBe(cells);
  });
});

describe('measureBlock', () => {
  it('finds the skirt middle of a ground-style block at the base value', async () => {
    const m = measureBlock(await syntheticBlock());
    expect(m.skirtMidZ).toBeCloseTo(BASE_SKIRT_MID_Z, 2);
    expect([m.cellsX, m.cellsY]).toEqual([1, 1]);
  });
  it('finds the skirt of a wall-style block 6.75 mm higher', async () => {
    const m = measureBlock(await syntheticBlock({ plugExtension: 6.75 }));
    expect(m.skirtMidZ).toBeCloseTo(BASE_SKIRT_MID_Z + 6.75, 2);
  });
  it('finds the plug centre of a block that is not at the origin', async () => {
    const m = measureBlock(await syntheticBlock({ offset: [10, -4] }));
    expect(m.centerX).toBeCloseTo(10, 3);
    expect(m.centerY).toBeCloseTo(-4, 3);
  });
  it('ignores decoration above the skirt when finding the centre', async () => {
    const m = measureBlock(await syntheticBlock({ markerOnPlusX: true }));
    expect(m.centerX).toBeCloseTo(0, 3);
  });
  it('counts the cells of a 2x2 block', async () => {
    const m = measureBlock(await syntheticBlock({ cells: 2 }));
    expect([m.cellsX, m.cellsY]).toEqual([2, 2]);
  });
  it('rejects a block with no plug', async () => {
    expect(() => measureBlock(plainBoxSync)).toThrow(/No plug/);
  });
  it('rejects an empty mesh', () => {
    expect(() => measureBlock(new Float32Array())).toThrow(/No plug/);
  });
});

const plainBoxSync = await plainBox();
