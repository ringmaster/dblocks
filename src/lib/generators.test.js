// Runs the real Grid.scad through openscad-wasm in Node, the same build the
// page runs in its worker. No network is used.
import { createOpenSCAD } from 'openscad-wasm';
import { describe, expect, it } from 'vitest';
import { GENERATORS } from './generators.js';
import { defineArguments, echoMessages, parseParameters } from './scad.js';

const grid = GENERATORS.find((generator) => generator.id === 'grid');

// The bounding box of an ASCII STL, as [[minX, minY, minZ], [maxX, maxY, maxZ]].
function bounds(text) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const match of text.matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) {
    [1, 2, 3].forEach((group, axis) => {
      min[axis] = Math.min(min[axis], Number(match[group]));
      max[axis] = Math.max(max[axis], Number(match[group]));
    });
  }
  return [min, max];
}

// Resolves to { stl, log }: the ASCII STL text and the OpenSCAD output.
async function render(source, args) {
  const log = [];
  const openscad = await createOpenSCAD({ noInitialRun: true, print: (text) => log.push(text), printErr: (text) => log.push(text) });
  const instance = openscad.getInstance();
  instance.FS.writeFile('/input.scad', source);
  expect(instance.callMain(['/input.scad', ...args, '-o', '/output.stl'])).toBe(0);
  return { stl: new TextDecoder().decode(instance.FS.readFile('/output.stl')), log: log.join('\n') };
}

const gridArguments = (values) => defineArguments(parseParameters(grid.source), { ...defaults(), ...values });
const defaults = () => Object.fromEntries(parseParameters(grid.source).map((parameter) => [parameter.name, parameter.value]));

// Counts the triangles of an ASCII STL that lie inside the box min..max.
function trianglesInside(text, min, max) {
  let count = 0;
  for (const facet of text.split('endfacet')) {
    const points = [...facet.matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)].map((match) => [1, 2, 3].map((group) => Number(match[group])));
    if (points.length === 3 && points.every((point) => point.every((value, axis) => value >= min[axis] && value <= max[axis]))) count++;
  }
  return count;
}

describe('grid generator', () => {
  it('reads the parameters from Grid.scad, without the hidden ones', () => {
    expect(parseParameters(grid.source).map(({ name, type, value, group }) => [name, type, value, group])).toEqual([
      ['Width', 'number', 4, null],
      ['Height', 'number', 3, null],
      ['Magnets', 'boolean', true, null],
      ['BallDiameter', 'number', 3, 'Magnet holes'],
      ['BallClearance', 'number', 0.3, 'Magnet holes'],
      ['LipSqueeze', 'number', 0.3, 'Magnet holes']
    ]);
  });

  it('shows the magnet hole settings only when magnets are on', () => {
    expect(grid.groups['Magnet holes'].showWhen({ Magnets: true })).toBe(true);
    expect(grid.groups['Magnet holes'].showWhen({ Magnets: false })).toBe(false);
  });

  it('names the file and gives the size across, then deep', () => {
    expect(grid.fileName({ Width: 5, Height: 2, Magnets: false })).toBe('Grid 5x2.stl');
    expect(grid.fileName({ Width: 5, Height: 2, Magnets: true })).toBe('Grid 5x2 magnets.stl');
    expect(grid.size({ Width: 5, Height: 2 })).toEqual([175, 70]);
  });

  it('makes a grid of the chosen size with OpenSCAD', async () => {
    const { stl, log } = await render(grid.source, gridArguments({ Width: 2, Height: 1, Magnets: false }));
    const [min, max] = bounds(stl);
    expect(max[0] - min[0]).toBeCloseTo(70, 3);
    expect(max[1] - min[1]).toBeCloseTo(35, 3);
    expect(max[2] - min[2]).toBeCloseTo(13.754, 2);
    expect(echoMessages(log)).toEqual([]);
    // No pocket where the middle bar meets the front edge.
    expect(trianglesInside(stl, [33, 0.4, -0.4], [37, 4.4, 4.7])).toBe(0);
  });

  it('adds magnet pockets with a push-in hole up to the bar top', async () => {
    const { stl, log } = await render(grid.source, gridArguments({ Width: 2, Height: 1 }));
    const [min, max] = bounds(stl);
    // The outside size does not change.
    expect(max[0] - min[0]).toBeCloseTo(70, 3);
    expect(max[1] - min[1]).toBeCloseTo(35, 3);
    expect(echoMessages(log)).toEqual(['After printing, push a ball down each hole in the bar tops until it snaps past the lip.']);
    // A pocket where the middle bar meets the front edge, behind a 0.5 mm skin.
    expect(trianglesInside(stl, [33, 0.4, -0.4], [37, 4.4, 4.7])).toBeGreaterThan(0);
    // The hole above it reaches the bar top.
    expect(trianglesInside(stl, [33, 0.4, 12], [37, 4.4, 13.4])).toBeGreaterThan(0);
  });

  it('puts pockets in the corners, so a grid one square wide has them on its short ends', async () => {
    const { stl } = await render(grid.source, gridArguments({ Width: 1, Height: 4 }));
    // Both front corners, 0.5 mm in from both outer faces.
    expect(trianglesInside(stl, [0.4, 0.4, -0.4], [4.4, 4.4, 4.7])).toBeGreaterThan(0);
    expect(trianglesInside(stl, [30.6, 0.4, -0.4], [34.6, 4.4, 4.7])).toBeGreaterThan(0);
    // No pocket in the middle of the front edge.
    expect(trianglesInside(stl, [15, 0.4, -0.4], [20, 4.4, 4.7])).toBe(0);
  });


  it('offers the magnet pusher only when magnets are on, named for the ball size', () => {
    const [pusher] = grid.tools;
    expect(pusher.showWhen({ Magnets: true })).toBe(true);
    expect(pusher.showWhen({ Magnets: false })).toBe(false);
    expect(pusher.fileName({ BallDiameter: 3.5 })).toBe('Magnet pusher 3.5 mm.stl');
  });

  it('makes the pusher with the grid ball size, so the plunger fits the holes', async () => {
    const [pusher] = grid.tools;
    const values = { ...defaults(), BallDiameter: 3.5 };
    const { stl } = await render(pusher.source, defineArguments(parseParameters(pusher.source), values));
    // Above the neck (the handle is 8 mm and the neck 3 mm), the plunger is as wide as the ball.
    const points = [...stl.matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)].map((match) => match.slice(1).map(Number)).filter((point) => point[2] > 11.5);
    for (const axis of [0, 1]) {
      const across = Math.max(...points.map((point) => point[axis])) - Math.min(...points.map((point) => point[axis]));
      expect(across).toBeCloseTo(3.5, 1);
    }
  });
});
