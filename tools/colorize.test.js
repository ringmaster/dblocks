import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { cameraAxes, fitCamera, iou, maskBox, meshCenter, projectVertices, rasterize, shrinkMask } from './colorize-camera.js';
import { assignFilaments, choosePalette, colorOuterSides, evenHiddenPlanes, outerSides, fillHidden, hexToRgb, labDistance, labHistogram, rgbToLab, sampleColors, seenHistogram, smoothLabels, vertexColors } from './colorize-color.js';
import { closestPointOnTriangle, readStl, surfaceMatches, triangleNeighbors, triangleNormals } from './colorize-mesh.js';
import { crc32, paintColor, paintedThreeMf, plyFile, zipFile } from './colorize-files.js';
import { renderColored, sheet } from './colorize-output.js';
import { clusterMaterials, colorWithoutScheme, colorWithScheme, findFilament, keptFilaments, labToRgb, materialFilaments, rgbToHex } from './colorize-scheme.js';
import { loadScheme } from './colorize-model.js';
import { dropSmallParts, paperMask, pictureLayer, pictureOnWhite, shrinkEdges } from './colorize-picture.js';

// A binary STL from triangles given as [[x, y, z], [x, y, z], [x, y, z]].
function stl(triangles) {
  const buffer = Buffer.alloc(84 + triangles.length * 50);
  buffer.writeUInt32LE(triangles.length, 80);
  triangles.forEach((corners, t) => corners.forEach((corner, c) => corner.forEach((value, axis) => buffer.writeFloatLE(value, 84 + t * 50 + 12 + c * 12 + axis * 4))));
  return buffer;
}

// A closed box from (0, 0, 0) to (w, d, h), with outward-facing triangles.
function boxMesh(w = 10, d = 10, h = 10) {
  const p = (x, y, z) => [x * w, y * d, z * h];
  const quads = [
    [p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0)], // bottom
    [p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)], // top
    [p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)], // front (y = 0)
    [p(1, 1, 0), p(0, 1, 0), p(0, 1, 1), p(1, 1, 1)], // back
    [p(0, 1, 0), p(0, 0, 0), p(0, 0, 1), p(0, 1, 1)], // left
    [p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)] // right
  ];
  return readStl(stl(quads.flatMap(([a, b, c, e]) => [[a, b, c], [a, c, e]])));
}

// A box like boxMesh, with each face split into n x n squares, so that its
// vertices are dense, as in a real model.
function denseBoxMesh(w, d, h, n) {
  const triangles = [];
  const faces = [
    (u, v) => [u * w, v * d, 0], (u, v) => [v * w, u * d, h],
    (u, v) => [v * w, 0, u * h], (u, v) => [u * w, d, v * h],
    (u, v) => [0, u * d, v * h], (u, v) => [w, v * d, u * h]
  ];
  for (const at of faces) {
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const [a, b, c, e] = [at(i / n, j / n), at((i + 1) / n, j / n), at((i + 1) / n, (j + 1) / n), at(i / n, (j + 1) / n)];
        triangles.push([a, b, c], [a, c, e]);
      }
    }
  }
  return readStl(stl(triangles));
}

const pixelOf = (image, x, y) => [...image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 3)];

describe('colorize-mesh', () => {
  it('reads a binary STL and joins vertices with the same position', () => {
    const mesh = boxMesh();
    expect(mesh.vertices.length / 3).toBe(8);
    expect(mesh.indices.length / 3).toBe(12);
  });

  it('refuses a short or truncated STL', () => {
    expect(() => readStl(Buffer.alloc(10))).toThrow(/too short/);
    const truncated = Buffer.alloc(84);
    truncated.writeUInt32LE(5, 80);
    expect(() => readStl(truncated)).toThrow(/cut short/);
  });

  it('gives each triangle its outward normal and area, and its edge neighbors', () => {
    const mesh = boxMesh();
    const { normals, areas } = triangleNormals(mesh);
    expect([...normals.subarray(0, 3)].map(Math.round)).toEqual([0, 0, -1]);
    expect([...normals.subarray(6, 9)].map(Math.round)).toEqual([0, 0, 1]);
    expect(areas[0]).toBeCloseTo(50);
    const neighbors = triangleNeighbors(mesh);
    expect(neighbors.every((list) => list.length === 3)).toBe(true);
    expect(neighbors[0]).toContain(1);
  });
});

describe('colorize-camera', () => {
  it('has right, up and toward axes that are perpendicular and form a right-handed view', () => {
    const { right, up, toward } = cameraAxes({ yaw: 0.7, pitch: 0.4 });
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    expect(dot(right, up)).toBeCloseTo(0);
    expect(dot(right, toward)).toBeCloseTo(0);
    expect(dot(up, toward)).toBeCloseTo(0);
    const cross = [right[1] * up[2] - right[2] * up[1], right[2] * up[0] - right[0] * up[2], right[0] * up[1] - right[1] * up[0]];
    cross.forEach((value, i) => expect(value).toBeCloseTo(toward[i]));
  });

  it('projects the middle of the mesh to (cx, cy) and up in the model to up in the picture', () => {
    const mesh = boxMesh();
    const center = meshCenter(mesh);
    expect(center).toEqual([5, 5, 5]);
    const p = projectVertices({ vertices: Float32Array.from([5, 5, 5, 5, 5, 10]) }, { yaw: 0, pitch: 0, roll: 0, scale: 2, cx: 50, cy: 40, k: 0 }, center);
    expect([...p.subarray(0, 2)]).toEqual([50, 40]);
    expect(p[4]).toBeCloseTo(30);
  });

  it('draws the nearest triangle at each pixel', () => {
    const mesh = boxMesh();
    const { normals } = triangleNormals(mesh);
    const { ids } = rasterize(mesh, { yaw: 0, pitch: 0, roll: 0, scale: 2, cx: 20, cy: 20, k: 0 }, 40, 40, meshCenter(mesh));
    expect(ids[0]).toBe(-1);
    // Seen level from the front (y = 0), the middle pixel shows a front triangle.
    const t = ids[20 * 40 + 20];
    expect(Math.round(normals[t * 3 + 1])).toBe(-1);
  });

  it('measures masks', () => {
    expect(iou(Uint8Array.from([1, 1, 0, 0]), Int32Array.from([3, -1, 2, -1]))).toBeCloseTo(1 / 3);
    expect(iou(Uint8Array.from([0]), Uint8Array.from([0]))).toBe(0);
    expect(maskBox(Uint8Array.from([0, 0, 0, 0, 1, 1, 0, 1, 0]), 3)).toEqual({ left: 1, top: 1, right: 3, bottom: 3 });
    expect(shrinkMask(Uint8Array.from([1, 1, 0, 0, 1, 0, 0, 0]), 4, 2, 2)).toEqual({ mask: Uint8Array.from([1, 0]), width: 2, height: 1 });
  });

  it('finds the camera of a picture of a box', () => {
    const mesh = denseBoxMesh(30, 20, 12, 40);
    const truth = { yaw: (320 * Math.PI) / 180, pitch: (35 * Math.PI) / 180, roll: 0, scale: 4, cx: 100, cy: 90, k: 0 };
    const { ids } = rasterize(mesh, truth, 200, 180, meshCenter(mesh));
    const mask = Uint8Array.from(ids, (id) => (id >= 0 ? 1 : 0));
    const fractions = [];
    const { score } = fitCamera(mesh, mask, 200, 180, { onProgress: (fraction) => fractions.push(fraction) });
    // Progress rises from above 0 to 1 and never goes back.
    expect(fractions[0]).toBeGreaterThan(0);
    expect(fractions.at(-1)).toBeCloseTo(1);
    expect(fractions.every((fraction, i) => i === 0 || fraction >= fractions[i - 1])).toBe(true);
    expect(score).toBeGreaterThan(0.97);
  });
});

describe('colorize-color', () => {
  it('converts sRGB to CIELAB', () => {
    expect(rgbToLab([255, 255, 255]).map((value) => Math.round(value) + 0)).toEqual([100, 0, 0]);
    expect(rgbToLab([0, 0, 0]).map((value) => Math.round(value) + 0)).toEqual([0, 0, 0]);
    const red = rgbToLab([255, 0, 0]);
    expect(red[0]).toBeCloseTo(53.2, 0);
    expect(red[1]).toBeCloseTo(80.1, 0);
    expect(hexToRgb('#61C680')).toEqual([97, 198, 128]);
  });

  it('counts lightness less when asked', () => {
    expect(labDistance([50, 0, 0], [70, 0, 0])).toBe(20);
    expect(labDistance([50, 0, 0], [70, 0, 0], 0.5)).toBe(10);
  });

  it('samples the picture under each seen triangle and skips masked and grazing pixels', () => {
    const mesh = boxMesh();
    const { normals } = triangleNormals(mesh);
    const camera = { yaw: 0, pitch: 0, roll: 0, scale: 2, cx: 20, cy: 20, k: 0 };
    const center = meshCenter(mesh);
    const raster = rasterize(mesh, camera, 40, 40, center);
    const picture = { width: 40, height: 40, data: Buffer.alloc(40 * 40 * 4, 0) };
    for (let i = 0; i < 1600; i++) picture.data.set([200, 100, 50, 255], i * 4);
    const alpha = new Uint8Array(1600).fill(255);
    const { colors, seen } = sampleColors(mesh, camera, center, raster, picture, alpha, normals);
    const front = [...seen.keys()].filter((t) => seen[t]);
    expect(front.length).toBe(2);
    front.forEach((t) => expect([...colors.subarray(t * 3, t * 3 + 3)]).toEqual([200, 100, 50]));
    const none = sampleColors(mesh, camera, center, raster, picture, new Uint8Array(1600), normals);
    expect(none.seen.every((value) => value === 0)).toBe(true);
  });

  it('fills hidden triangles from the nearest seen one, and uses the fallback without a path', () => {
    const colors = new Float32Array(12);
    colors.set([10, 20, 30], 0);
    const filled = fillHidden(colors, Uint8Array.from([1, 0, 0, 0]), [[1], [0, 2], [1], []], [1, 2, 3]);
    expect([...filled]).toEqual([10, 20, 30, 10, 20, 30, 10, 20, 30, 1, 2, 3]);
  });

  it('evens a large hidden flat area, and leaves small or seen ones', () => {
    const colors = Float32Array.from([0, 0, 0, 100, 100, 100, 50, 50, 50, 9, 9, 9]);
    const normals = Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 1, 0, 0]);
    const neighbors = [[1, 3], [0, 2], [1], [0]];
    const evened = evenHiddenPlanes(colors, Uint8Array.from([0, 0, 1, 0]), neighbors, normals, Float32Array.from([30, 10, 5, 5]));
    expect(evened).toBe(1);
    expect([...colors]).toEqual([25, 25, 25, 25, 25, 25, 50, 50, 50, 9, 9, 9]);
  });

  it('averages triangle colors into vertex colors by area', () => {
    const mesh = { vertices: new Float32Array(12), indices: Uint32Array.from([0, 1, 2, 1, 2, 3]) };
    const out = vertexColors(mesh, Float32Array.from([0, 0, 0, 90, 90, 90]), Float32Array.from([1, 2]));
    expect([...out]).toEqual([0, 0, 0, 60, 60, 60, 60, 60, 60, 90, 90, 90]);
  });

  it('chooses the filaments that cover the colors, and assigns and smooths them', () => {
    const palette = [{ name: 'Red', hex: '#FF0000' }, { name: 'Green', hex: '#00FF00' }, { name: 'Blue', hex: '#0000FF' }];
    const colors = Float32Array.from([250, 10, 10, 240, 0, 0, 0, 0, 240, 10, 10, 250]);
    const areas = Float32Array.from([1, 1, 1, 1]);
    const chosen = choosePalette(labHistogram(colors, areas), palette, 2);
    expect(chosen.map((filament) => filament.name).sort()).toEqual(['Blue', 'Red']);
    const labels = assignFilaments(colors, chosen);
    expect(labels[0]).toBe(labels[1]);
    expect(labels[2]).toBe(labels[3]);
    expect(labels[0]).not.toBe(labels[2]);
    // A lone triangle among others of one filament takes theirs.
    expect([...smoothLabels(Uint8Array.from([0, 1, 0, 0]), [[1], [0, 2, 3], [1], [1]], areas, 1, 2)]).toEqual([0, 0, 0, 0]);
  });

  it('builds the palette bins from seen, lit triangles only', () => {
    const colors = Float32Array.from([200, 200, 200, 10, 10, 10, 100, 0, 0]);
    const bins = seenHistogram(colors, Uint8Array.from([1, 1, 0]), Float32Array.from([1, 1, 1]));
    expect(bins.length).toBe(1);
    expect(bins[0].lab[0]).toBeGreaterThan(80);
  });
});

describe('colorize-output', () => {
  it('encodes whole-triangle paint as Bambu Studio and Orca store it', () => {
    expect([1, 2, 3, 4, 5, 17].map(paintColor)).toEqual(['4', '8', '0C', '1C', '2C', 'EC']);
    expect(() => paintColor(0)).toThrow();
    expect(() => paintColor(18)).toThrow();
  });

  it('computes the CRC-32 that zip files store', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array(0))).toBe(0);
  });

  it('writes a zip whose entries inflate back to their data', async () => {
    const data = Buffer.from('hello hello hello');
    const zip = Buffer.from(await zipFile([{ name: 'a/b.txt', data }]));
    expect(zip.readUInt32LE(14)).toBe(crc32(data));
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
    const nameLength = zip.readUInt16LE(26);
    const size = zip.readUInt32LE(18);
    expect(zip.subarray(30, 30 + nameLength).toString()).toBe('a/b.txt');
    expect(inflateRawSync(zip.subarray(30 + nameLength, 30 + nameLength + size))).toEqual(data);
    expect(zip.readUInt32LE(zip.length - 22)).toBe(0x06054b50);
  });

  it('writes a 3MF with each triangle painted and the filaments in the description', async () => {
    const mesh = boxMesh();
    const labels = new Uint8Array(12).fill(0);
    labels[3] = 3;
    const zip = Buffer.from(await paintedThreeMf(mesh, labels, [{ name: 'A', hex: '#111111' }, { name: 'B', hex: '#222222' }, { name: 'C', hex: '#333333' }, { name: 'D & E', hex: '#444444' }], 'Box <1>'));
    const offsets = [];
    for (let i = 0; i < zip.length - 4; i++) if (zip.readUInt32LE(i) === 0x04034b50) offsets.push(i);
    const last = offsets.at(-1);
    const nameLength = zip.readUInt16LE(last + 26);
    const model = inflateRawSync(zip.subarray(last + 30 + nameLength, last + 30 + nameLength + zip.readUInt32LE(last + 18))).toString();
    expect(model.match(/paint_color="4"/g).length).toBe(11);
    expect(model.match(/paint_color="1C"/g).length).toBe(1);
    expect(model).toContain('Filament 4: D &amp; E #444444');
    expect(model).toContain('Box &lt;1&gt;');
  });

  it('writes binary PLY files with vertex or face colors', () => {
    const mesh = boxMesh();
    const withVertices = Buffer.from(plyFile(mesh, { vertexColors: new Uint8Array(24) }));
    expect(plyFile(mesh, { vertexColors: new Uint8Array(24) })).toBeInstanceOf(Uint8Array);
    expect(withVertices.toString('latin1')).toContain('element vertex 8\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red');
    const header = withVertices.indexOf('end_header\n') + 11;
    expect(withVertices.length - header).toBe(8 * 15 + 12 * 13);
    const withFaces = Buffer.from(plyFile(mesh, { faceColors: new Uint8Array(36) }));
    // The first vertex, after the header, is the box's corner at the origin.
    expect(withFaces.readFloatLE(withFaces.indexOf('end_header\n') + 11)).toBe(0);
    // Turned to Y-up, a vertex at (1, 2, 3) is written as (1, 3, -2).
    const point = { vertices: Float32Array.from([1, 2, 3, 0, 0, 0, 0, 0, 0]), indices: Uint32Array.from([0, 1, 2]) };
    const turned = Buffer.from(plyFile(point, { faceColors: new Uint8Array(3), yUp: true }));
    const start = turned.indexOf('end_header\n') + 11;
    expect([0, 4, 8].map((step) => turned.readFloatLE(start + step))).toEqual([1, 3, -2]);
    expect(withFaces.toString('latin1')).toContain('property list uchar int vertex_indices\nproperty uchar red');
    expect(withFaces.length - (withFaces.indexOf('end_header\n') + 11)).toBe(8 * 12 + 12 * 16);
  });

  it('renders colored triangles on white and puts images in a sheet', () => {
    const mesh = boxMesh();
    const { normals } = triangleNormals(mesh);
    const colors = new Float32Array(36).fill(200);
    const image = renderColored(mesh, { yaw: 0, pitch: 0, roll: 0, scale: 2, cx: 20, cy: 20, k: 0 }, meshCenter(mesh), 40, 40, colors, normals);
    expect(pixelOf(image, 0, 0)).toEqual([255, 255, 255]);
    expect(pixelOf(image, 20, 20)[0]).toBeLessThan(255);
    const jpegBytes = sheet([[image, image], [null, image]]);
    expect(jpegBytes.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  });
});

describe('pictureLayer', () => {
  it('finds the masked layer under the middle of the crop', () => {
    const page = { layers: [{ image: 'bg', rect: [0, 0, 1, 1] }, { image: 'a', rect: [0, 0, 0.5, 0.5], mask: {} }, { image: 'b', rect: [0.5, 0.5, 0.5, 0.5], mask: {} }] };
    expect(pictureLayer(page, [0.55, 0.6, 0.3, 0.3]).image).toBe('b');
    expect(pictureLayer(page, [0.45, 0.45, 0.1, 0.1]).image).toBe('a');
    expect(pictureLayer({ image: 'x' }, [0, 0, 1, 1])).toBeNull();
  });
});

describe('outer sides', () => {
  it('marks the faces on the sides and bottom of the bounding box, not the top', () => {
    const mesh = boxMesh();
    const { normals } = triangleNormals(mesh);
    const outer = outerSides(mesh, normals);
    // Triangles 2 and 3 are the top.
    expect([...outer]).toEqual([1, 1, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1]);
  });

  it('gives hidden outer faces the average color of the seen ones, by area', () => {
    const colors = Float32Array.from([100, 0, 0, 0, 0, 100, 0, 0, 0, 7, 7, 7]);
    const seen = Uint8Array.from([1, 1, 0, 0]);
    const color = colorOuterSides(colors, seen, Uint8Array.from([1, 1, 1, 0]), Float32Array.from([3, 1, 1, 1]));
    expect(color).toEqual([75, 0, 25]);
    expect([...colors.subarray(6, 12)]).toEqual([75, 0, 25, 7, 7, 7]);
    expect([...seen]).toEqual([1, 1, 1, 0]);
    expect(colorOuterSides(colors, Uint8Array.from([0, 0, 0, 1]), Uint8Array.from([1, 0, 0, 0]), Float32Array.from([1, 1, 1, 1]))).toBeNull();
  });
});

describe('surface matching', () => {
  it('finds the nearest point on a triangle in each region', () => {
    const [a, b, c] = [[0, 0, 0], [10, 0, 0], [0, 10, 0]];
    expect(closestPointOnTriangle([2, 2, 5], a, b, c)).toEqual([2, 2, 0]);
    expect(closestPointOnTriangle([-3, -3, 0], a, b, c)).toEqual(a);
    expect(closestPointOnTriangle([13, -1, 0], a, b, c)).toEqual(b);
    expect(closestPointOnTriangle([-1, 13, 0], a, b, c)).toEqual(c);
    expect(closestPointOnTriangle([5, -2, 0], a, b, c)).toEqual([5, 0, 0]);
    expect(closestPointOnTriangle([-2, 5, 0], a, b, c)).toEqual([0, 5, 0]);
    expect(closestPointOnTriangle([8, 8, 0], a, b, c)).toEqual([5, 5, 0]);
  });

  it('matches triangles on the same surface, after the offset, and gives -1 to new faces', () => {
    const from = boxMesh();
    // The same box moved down by 2, plus a triangle in the middle that is not on its surface.
    const to = readStl(stl([[[1, 1, -2], [9, 1, -2], [9, 9, -2]], [[1, 1, 8], [9, 1, 8], [9, 9, 8]], [[5, 5, 3], [6, 5, 3], [5, 6, 3]]]));
    const matches = surfaceMatches(from, to, { offset: [0, 0, 2] });
    const { normals } = triangleNormals(from);
    expect(normals[matches[0] * 3 + 2]).toBeCloseTo(-1);
    expect(normals[matches[1] * 3 + 2]).toBeCloseTo(1);
    expect(matches[2]).toBe(-1);
  });
});

describe('colorize-picture', () => {
  // A 20 x 20 picture of light paper with a dark square at (5..14, 5..14), a paper-colored
  // highlight inside it, and a dark speck at (1, 1).
  function photo() {
    const data = Buffer.alloc(20 * 20 * 4);
    for (let i = 0; i < 400; i++) data.set([236, 232, 223, 255], i * 4);
    for (let y = 5; y < 15; y++) for (let x = 5; x < 15; x++) data.set([60, 60, 65], (y * 20 + x) * 4);
    data.set([236, 232, 223], (9 * 20 + 9) * 4);
    data.set([30, 30, 30], (1 * 20 + 1) * 4);
    return { width: 20, height: 20, data };
  }

  it('masks everything that is not paper connected to the border, without small specks', () => {
    const mask = paperMask(photo(), { minPart: 0.01 });
    expect(mask[0]).toBe(0);
    expect(mask[5 * 20 + 5]).toBe(255);
    expect(mask[9 * 20 + 9]).toBe(255); // the highlight inside the model
    expect(mask[1 * 20 + 1]).toBe(0); // the speck
    expect(mask.reduce((sum, value) => sum + (value ? 1 : 0), 0)).toBe(100);
  });

  it('drops small parts and shrinks edges', () => {
    const mask = Uint8Array.from([255, 0, 0, 0, 0, 255, 255, 255, 0, 255, 255, 255, 0, 255, 255, 255]);
    expect([...dropSmallParts(Uint8Array.from(mask), 4, 4, 2)]).toEqual([0, 0, 0, 0, 0, 255, 255, 255, 0, 255, 255, 255, 0, 255, 255, 255]);
    const shrunk = shrinkEdges(mask, 4, 4, 1);
    expect(shrunk[2 * 4 + 2]).toBe(255);
    expect(shrunk[1 * 4 + 1]).toBe(0);
  });

  it('puts the picture on white through its mask', () => {
    const picture = { width: 2, height: 1, data: Buffer.from([0, 0, 0, 255, 100, 100, 100, 255]) };
    const out = pictureOnWhite(picture, Uint8Array.from([0, 255]));
    expect([...out.data]).toEqual([255, 255, 255, 255, 100, 100, 100, 255]);
  });
});

describe('colorize-scheme', () => {
  const palette = [
    { brand: 'B', line: 'PLA Basic', name: 'Red', hex: '#FF0000' },
    { brand: 'B', line: 'PLA Basic', name: 'Green', hex: '#00FF00' },
    { brand: 'B', line: 'PLA Basic', name: 'Blue', hex: '#0000FF' },
    { brand: 'B', line: 'PLA Matte', name: 'Gray', hex: '#808080' }
  ].map((filament) => ({ ...filament, lab: rgbToLab(hexToRgb(filament.hex)) }));
  const bin = (rgb, weight) => ({ lab: rgbToLab(rgb), weight });

  it('turns CIELAB back into sRGB and hex', () => {
    for (const rgb of [[255, 255, 255], [0, 0, 0], [62, 193, 147], [200, 30, 90]]) expect(labToRgb(rgbToLab(rgb))).toEqual(rgb);
    expect(rgbToHex([62, 193, 147])).toBe('#3EC193');
  });

  it('finds filaments by line and name, or by name', () => {
    expect(findFilament(palette, 'PLA Matte Gray').hex).toBe('#808080');
    expect(findFilament(palette, 'Blue').hex).toBe('#0000FF');
    expect(() => findFilament(palette, 'Plaid')).toThrow(/No filament named Plaid/);
  });

  it('groups the colors of a set into materials, counting each model the same', () => {
    // One model is mostly red and much larger; the other is all blue.
    const materials = clusterMaterials([[bin([250, 0, 0], 900), bin([240, 10, 10], 100)], [bin([0, 0, 250], 5)]], 2, 0.5);
    expect(materials.length).toBe(2);
    expect(materials[0].share).toBeCloseTo(0.5);
    expect(materials.map((material) => labToRgb(material.lab)[2] > 200).sort()).toEqual([false, true]);
    expect(clusterMaterials([], 3, 0.5)).toEqual([]);
  });

  it('gives each material its nearest filament, and lets a rule choose another', () => {
    const materials = [{ lab: rgbToLab([20, 230, 40]), share: 0.6 }, { lab: rgbToLab([120, 120, 120]), share: 0.4 }];
    const plain = materialFilaments(materials, [], palette, 0.3);
    expect(plain.map((material) => material.filament)).toEqual(['PLA Basic Green', 'PLA Matte Gray']);
    const ruled = materialFilaments(materials, [{ near: "#14E628", filament: "Blue" }], palette, 0.3);
    expect(ruled[0]).toMatchObject({ filament: 'PLA Basic Blue', hex: '#0000FF', rule: true });
    expect(ruled[1].rule).toBe(false);
    const both = materialFilaments(materials, [{ near: ['#14E628', '#787878'], filament: 'Red' }], palette, 0.3);
    expect(both.map((material) => material.filament)).toEqual(['PLA Basic Red', 'PLA Basic Red']);
  });

  it('keeps the filaments that leave the least color error, not the most area', () => {
    const materials = [
      { lab: rgbToLab([110, 80, 50]), filament: 'Brown' },
      { lab: rgbToLab([100, 75, 50]), filament: 'Dark Brown' },
      { lab: rgbToLab([60, 190, 150]), filament: 'Turquoise' }
    ];
    // The two browns are nearly the same; the water is small but unlike anything else.
    expect(keptFilaments(materials, [50, 40, 10], ['Brown', 'Dark Brown', 'Turquoise'], 2, 0.3).sort()).toEqual(['Brown', 'Turquoise']);
    expect(keptFilaments(materials, [50, 40, 10], ['Brown', 'Turquoise'], 3, 0.3)).toEqual(['Brown', 'Turquoise']);
  });

  it('colors a model with the scheme, keeping the filaments with the most area', () => {
    const scheme = { materials: [
      { lab: rgbToLab([250, 0, 0]), filament: 'PLA Basic Red' },
      { lab: rgbToLab([0, 250, 0]), filament: 'PLA Basic Green' },
      { lab: rgbToLab([0, 0, 250]), filament: 'PLA Basic Blue' }
    ] };
    // Red covers the most, then green; one small blue triangle.
    const colors = Float32Array.from([250, 0, 0, 240, 0, 0, 0, 250, 0, 0, 0, 240]);
    const areas = Float32Array.from([5, 5, 3, 1]);
    const neighbors = [[], [], [], []];
    const coloring = colorWithScheme({ colors, areas, neighbors, outerColor: [0, 200, 0] }, scheme, palette, 2, 0.3);
    expect(coloring.filaments.map((filament) => filament.name)).toEqual(['Red', 'Green']);
    expect([...coloring.labels.subarray(0, 3)]).toEqual([0, 0, 1]);
    expect(coloring.cutLabel).toBe(1);
    // The blue triangle takes the nearest kept material.
    expect(coloring.labels[3]).toBeLessThan(2);
    // With room for three, blue is still left out when it covers too little.
    const three = colorWithScheme({ colors, areas, neighbors, outerColor: [0, 200, 0] }, scheme, palette, 3, 0.3, 0.1);
    expect(three.filaments.map((filament) => filament.name)).toEqual(['Red', 'Green']);
    expect(colorWithScheme({ colors, areas, neighbors, outerColor: [0, 200, 0] }, scheme, palette, 3, 0.3, 0.05).filaments.length).toBe(3);
  });

  it('colors a model without a scheme from its own colors', () => {
    const colors = Float32Array.from([250, 0, 0, 0, 0, 250]);
    const areas = Float32Array.from([1, 1]);
    const coloring = colorWithoutScheme({ colors, areas, neighbors: [[], []], outerColor: [240, 0, 0], bins: labHistogram(colors, areas) }, palette, 2, 0.3);
    expect(coloring.filaments.map((filament) => filament.name).sort()).toEqual(['Blue', 'Red']);
    expect(coloring.filaments[coloring.cutLabel].name).toBe('Red');
  });

  it('reads a scheme file, or gives null', () => {
    expect(loadScheme({ slug: 'none' }, '/nonexistent')).toBeNull();
  });
});
