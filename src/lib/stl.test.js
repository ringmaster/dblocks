import { describe, expect, it } from 'vitest';
import { bounds, parseStl, writeBinaryStl } from './stl.js';

const oneTriangle = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);

describe('parseStl', () => {
  it('reads back a binary file written by writeBinaryStl', () => {
    const buffer = writeBinaryStl(oneTriangle);
    expect(buffer.byteLength).toBe(84 + 50);
    expect(Array.from(parseStl(buffer))).toEqual(Array.from(oneTriangle));
  });
  it('writes a facet normal that follows the corner order', () => {
    const view = new DataView(writeBinaryStl(oneTriangle));
    expect([view.getFloat32(84, true), view.getFloat32(88, true), view.getFloat32(92, true)]).toEqual([0, 0, 1]);
  });
  it('reads a binary file whose header starts with "solid"', () => {
    const buffer = writeBinaryStl(oneTriangle, 'solid but binary');
    expect(Array.from(parseStl(buffer))).toEqual(Array.from(oneTriangle));
  });
  it('reads an ASCII file', () => {
    const text = `solid t
facet normal 0 0 1
 outer loop
  vertex 0 0 0
  vertex 1 0 0
  vertex 0 1 0
 endloop
endfacet
endsolid t`;
    expect(Array.from(parseStl(new TextEncoder().encode(text).buffer))).toEqual(Array.from(oneTriangle));
  });
  it('rejects data that is neither binary nor ASCII STL', () => {
    expect(() =>
      parseStl(new TextEncoder().encode('hello world, not a mesh at all, padding padding padding padding padding padding').buffer)
    ).toThrow(/Not an STL/);
  });
  it('rejects an ASCII file with an incomplete triangle', () => {
    const text = 'solid t\n vertex 0 0 0\n vertex 1 0 0\nendsolid t';
    expect(() => parseStl(new TextEncoder().encode(text).buffer)).toThrow(/invalid vertex/);
  });
  it('rejects an ASCII file with a non-numeric coordinate', () => {
    const text = 'solid t\n vertex 0 0 0\n vertex 1 0 0\n vertex 0 x 0\nendsolid t';
    expect(() => parseStl(new TextEncoder().encode(text).buffer)).toThrow(/invalid vertex/);
  });
});

describe('bounds', () => {
  it('returns the min and max corner', () => {
    expect(bounds(new Float32Array([-1, 2, 3, 4, -5, 6, 0, 0, -7]))).toEqual({ min: [-1, -5, -7], max: [4, 2, 6] });
  });
});
