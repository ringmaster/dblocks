// Prototype: colors one model's mesh from its picture. Uses no Node modules, so
// colorize.js (Node) and the catalog page (a Web Worker) both run it.
//
// The steps, and the share of the time each takes for a typical model, are in
// STEPS; onProgress(fraction) reports progress through them from 0 to 1.

import { fitCamera, rasterize } from './colorize-camera.js';
import { colorOuterSides, evenHiddenPlanes, fillHidden, outerSides, sampleColors, seenHistogram } from './colorize-color.js';
import { surfaceMatches, triangleNeighbors, triangleNormals } from './colorize-mesh.js';
import { shrinkEdges } from './colorize-picture.js';

// How much lightness counts when matching colors, against hue and saturation.
// The pictures are lit and shaded, so one material shows in many lightnesses;
// a low weight keeps them together.
export const LIGHTNESS_WEIGHT = 0.3;

// The steps of analyzeMesh, with the share of its time each takes, measured on
// Maxi Jungle and Ultimate Dungeon models.
export const STEPS = [
  { key: 'camera', label: 'Matching the model to its picture', share: 0.8 },
  { key: 'shape', label: 'Measuring the surface', share: 0.08 },
  { key: 'colors', label: 'Reading colors from the picture', share: 0.04 },
  { key: 'hidden', label: 'Coloring the hidden sides', share: 0.08 }
];

// Calls onProgress(fraction of all STEPS) as `key` goes from 0 to 1.
function stepReporter(onProgress) {
  return (key, fraction) => {
    let before = 0;
    for (const step of STEPS) {
      if (step.key === key) return onProgress(before + step.share * Math.min(1, Math.max(0, fraction)));
      before += step.share;
    }
  };
}

// Finds the camera and the colors of one model.
// 1. Finds the camera by matching the model's outline to the mask (colorize-camera.js).
// 2. Gives each triangle the camera sees the color under it in the picture.
// 3. Gives hidden triangles on the outer sides and bottom the color of the seen
//    outer sides, since a block's base and wall backs are one material, and other
//    hidden triangles the color of the nearest seen one.
// `picture` is RGBA { width, height, data }; `mask` is one byte per pixel, 255 on the model.
// Returns { camera, center, score, normals, areas, neighbors, colors, inPicture,
// seenSurface, outerColor, bins }: colors is 3 floats per triangle, inPicture 1
// for each triangle the picture shows, and bins the seen colors (seenHistogram).
export function analyzeMesh(mesh, picture, mask, { log = () => {}, onProgress = () => {} } = {}) {
  const report = stepReporter(onProgress);
  const outline = Uint8Array.from(mask, (a) => (a > 128 ? 1 : 0));
  const { camera, score, center } = fitCamera(mesh, outline, picture.width, picture.height, { log, onProgress: (fraction) => report('camera', fraction) });
  const { normals, areas } = triangleNormals(mesh);
  report('shape', 0.5);
  const neighbors = triangleNeighbors(mesh);
  report('shape', 1);
  const raster = rasterize(mesh, camera, picture.width, picture.height, center);
  const { colors, seen } = sampleColors(mesh, camera, center, raster, picture, shrinkEdges(mask, picture.width, picture.height, 2), normals);
  report('colors', 1);
  const inPicture = Uint8Array.from(seen);
  const totalArea = areas.reduce((sum, area) => sum + area, 0);
  const seenSurface = areas.reduce((sum, area, t) => sum + (seen[t] ? area : 0), 0) / totalArea;
  const outerColor = colorOuterSides(colors, seen, outerSides(mesh, normals), areas) ?? [128, 128, 128];
  fillHidden(colors, seen, neighbors);
  report('hidden', 0.6);
  evenHiddenPlanes(colors, seen, neighbors, normals, areas);
  report('hidden', 1);
  return { camera, center, score, normals, areas, neighbors, colors, inPicture, seenSurface, outerColor, bins: seenHistogram(colors, inPicture, areas) };
}

// The colors of the classic grid version of an XL block (`classic`, a mesh as
// convertToClassicGrid in regrid.js makes it, with its bottom at z = 0): each
// triangle that lies on the block's surface takes that triangle's color and
// label; the faces of the cut channels take `outerColor` and `cutLabel`.
// Returns { colors, labels, cut } with cut the number of cut faces.
// Calls onProgress(fraction) as it goes.
export function classicColoring(mesh, colors, labels, outerColor, cutLabel, classic, onProgress = () => {}) {
  let bottom = Infinity;
  for (let i = 2; i < mesh.vertices.length; i += 3) bottom = Math.min(bottom, mesh.vertices[i]);
  const matches = surfaceMatches(mesh, classic, { offset: [0, 0, bottom], onProgress });
  const count = classic.indices.length / 3;
  const classicColors = new Float32Array(count * 3);
  const classicLabels = new Uint8Array(count);
  let cut = 0;
  for (let t = 0; t < count; t++) {
    const match = matches[t];
    if (match >= 0) {
      classicColors.set(colors.subarray(match * 3, match * 3 + 3), t * 3);
      classicLabels[t] = labels[match];
    } else {
      classicColors.set(outerColor, t * 3);
      classicLabels[t] = cutLabel;
      cut++;
    }
  }
  return { colors: classicColors, labels: classicLabels, cut };
}
