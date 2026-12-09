// Prototype: the color side of coloring a model from its PDF picture (see colorize.js).
//
// Colors are [r, g, b] with 0 to 255 per channel (sRGB), or [L, a, b] in CIELAB
// where named so. Per-triangle colors are a Float32Array of 3 values per triangle.

import { cameraAxes, projectVertices } from './colorize-camera.js';

// sRGB [0..255] to CIELAB (D65 white).
export function rgbToLab([r, g, b]) {
  const linear = (value) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [lr, lg, lb] = [linear(r), linear(g), linear(b)];
  const x = (0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047;
  const y = 0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb;
  const z = (0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / 1.08883;
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const [fx, fy, fz] = [f(x), f(y), f(z)];
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

// The distance between two CIELAB colors. `lightness` below 1 counts differences
// in lightness less, so a shaded and a lit part of one material stay close.
export function labDistance(a, b, lightness = 1) {
  return Math.hypot((a[0] - b[0]) * lightness, a[1] - b[1], a[2] - b[2]);
}

export function hexToRgb(hex) {
  const value = hex.replace('#', '');
  return [0, 2, 4].map((offset) => parseInt(value.slice(offset, offset + 2), 16));
}

// Samples the picture for each triangle the camera sees.
// - A triangle that covers pixel centers gets the average color of those pixels.
// - A triangle too small to cover a pixel center gets the pixel under its middle,
//   when that pixel shows it or a triangle at the same depth.
// Pixels where the picture's mask is below `minAlpha` are skipped, and so are
// triangles seen at a grazing angle (`minFacing`, the cosine to the camera).
// Returns { colors, seen }: colors per triangle, and 1 for each triangle that got one.
export function sampleColors(mesh, camera, center, raster, picture, alpha, normals, { minAlpha = 250, minFacing = 0.15, depthTolerance = 0.3 } = {}) {
  const count = mesh.indices.length / 3;
  const sums = new Float64Array(count * 4);
  const { width, height } = picture;
  const { toward } = cameraAxes(camera);
  const facing = (t) => normals[t * 3] * toward[0] + normals[t * 3 + 1] * toward[1] + normals[t * 3 + 2] * toward[2];
  const add = (t, pixel) => {
    sums[t * 4] += picture.data[pixel * 4];
    sums[t * 4 + 1] += picture.data[pixel * 4 + 1];
    sums[t * 4 + 2] += picture.data[pixel * 4 + 2];
    sums[t * 4 + 3] += 1;
  };
  for (let pixel = 0; pixel < raster.ids.length; pixel++) {
    const t = raster.ids[pixel];
    if (t >= 0 && alpha[pixel] >= minAlpha && facing(t) >= minFacing) add(t, pixel);
  }
  const projected = projectVertices(mesh, camera, center);
  for (let t = 0; t < count; t++) {
    if (sums[t * 4 + 3] > 0 || facing(t) < minFacing) continue;
    const corners = [0, 1, 2].map((corner) => mesh.indices[t * 3 + corner] * 3);
    const x = Math.floor(corners.reduce((sum, i) => sum + projected[i], 0) / 3);
    const y = Math.floor(corners.reduce((sum, i) => sum + projected[i + 1], 0) / 3);
    const depth = corners.reduce((sum, i) => sum + projected[i + 2], 0) / 3;
    if (x < 0 || y < 0 || x >= width || y >= height) continue;
    const pixel = y * width + x;
    if (alpha[pixel] >= minAlpha && raster.depth[pixel] <= depth + depthTolerance) add(t, pixel);
  }
  const colors = new Float32Array(count * 3);
  const seen = new Uint8Array(count);
  for (let t = 0; t < count; t++) {
    const n = sums[t * 4 + 3];
    if (n === 0) continue;
    seen[t] = 1;
    colors.set([sums[t * 4] / n, sums[t * 4 + 1] / n, sums[t * 4 + 2] / n], t * 3);
  }
  return { colors, seen };
}

// Gives each triangle the picture did not show the color of the nearest seen
// triangle, counting steps across shared edges. Triangles with no path to a seen
// triangle get `fallback`. Changes `colors` and returns it.
export function fillHidden(colors, seen, neighbors, fallback = [128, 128, 128]) {
  const count = seen.length;
  const done = Uint8Array.from(seen);
  let frontier = [];
  for (let t = 0; t < count; t++) if (done[t]) frontier.push(t);
  while (frontier.length > 0) {
    const next = [];
    for (const t of frontier) {
      for (const n of neighbors[t]) {
        if (done[n]) continue;
        done[n] = 1;
        colors.set(colors.subarray(t * 3, t * 3 + 3), n * 3);
        next.push(n);
      }
    }
    frontier = next;
  }
  for (let t = 0; t < count; t++) if (!done[t]) colors.set(fallback, t * 3);
  return colors;
}

// The color of each vertex: the area-weighted average of its triangles' colors.
export function vertexColors(mesh, colors, areas) {
  const vertexCount = mesh.vertices.length / 3;
  const sums = new Float64Array(vertexCount * 4);
  for (let t = 0; t < mesh.indices.length / 3; t++) {
    const weight = areas[t] || 1e-9;
    for (let corner = 0; corner < 3; corner++) {
      const v = mesh.indices[t * 3 + corner];
      for (let c = 0; c < 3; c++) sums[v * 4 + c] += colors[t * 3 + c] * weight;
      sums[v * 4 + 3] += weight;
    }
  }
  const out = new Uint8Array(vertexCount * 3);
  for (let v = 0; v < vertexCount; v++) {
    for (let c = 0; c < 3; c++) out[v * 3 + c] = Math.round(sums[v * 4 + c] / (sums[v * 4 + 3] || 1));
  }
  return out;
}

// Groups triangle colors into CIELAB bins of `size` units, weighted by area.
// Returns [{ lab, weight }], so the palette search works on a few thousand bins.
export function labHistogram(colors, areas, size = 4) {
  const bins = new Map();
  for (let t = 0; t < areas.length; t++) {
    const lab = rgbToLab([colors[t * 3], colors[t * 3 + 1], colors[t * 3 + 2]]);
    const key = lab.map((value) => Math.round(value / size)).join(',');
    const bin = bins.get(key) ?? { sum: [0, 0, 0], weight: 0 };
    for (let c = 0; c < 3; c++) bin.sum[c] += lab[c] * areas[t];
    bin.weight += areas[t];
    bins.set(key, bin);
  }
  return [...bins.values()].filter((bin) => bin.weight > 0).map((bin) => ({ lab: bin.sum.map((value) => value / bin.weight), weight: bin.weight }));
}

// The total weighted distance from each bin to its nearest chosen color.
function cost(bins, chosen, lightness) {
  let total = 0;
  for (const bin of bins) {
    let best = Infinity;
    for (const color of chosen) best = Math.min(best, labDistance(bin.lab, color.lab, lightness));
    total += best * bin.weight;
  }
  return total;
}

// Chooses `count` filaments from `palette` ([{ name, hex }]) that best cover the
// colors in `bins`. Starts with the filaments added one at a time, each the one
// that lowers the cost most, then swaps one filament at a time while that lowers it.
// Returns the chosen filaments, each with its `lab`.
export function choosePalette(bins, palette, count = 4, lightness = 0.5) {
  const options = palette.map((filament) => ({ ...filament, lab: rgbToLab(hexToRgb(filament.hex)) }));
  const chosen = [];
  while (chosen.length < count) {
    let best = null;
    for (const option of options) {
      if (chosen.includes(option)) continue;
      const total = cost(bins, [...chosen, option], lightness);
      if (!best || total < best.total) best = { option, total };
    }
    chosen.push(best.option);
  }
  let current = cost(bins, chosen, lightness);
  for (let improved = true; improved;) {
    improved = false;
    for (let slot = 0; slot < count; slot++) {
      for (const option of options) {
        if (chosen.includes(option)) continue;
        const trial = chosen.with(slot, option);
        const total = cost(bins, trial, lightness);
        if (total < current - 1e-6) {
          chosen[slot] = option;
          current = total;
          improved = true;
        }
      }
    }
  }
  return chosen;
}

// For each triangle, the index of the nearest chosen filament.
export function assignFilaments(colors, chosen, lightness = 0.5) {
  const count = colors.length / 3;
  const labels = new Uint8Array(count);
  for (let t = 0; t < count; t++) {
    const lab = rgbToLab([colors[t * 3], colors[t * 3 + 1], colors[t * 3 + 2]]);
    let best = 0;
    for (let i = 1; i < chosen.length; i++) {
      if (labDistance(lab, chosen[i].lab, lightness) < labDistance(lab, chosen[best].lab, lightness)) best = i;
    }
    labels[t] = best;
  }
  return labels;
}

// Removes specks: each round, a triangle takes the filament that covers the
// most area among itself and its neighbors. Returns new labels.
export function smoothLabels(labels, neighbors, areas, rounds = 3, filamentCount = 4) {
  let current = labels;
  for (let round = 0; round < rounds; round++) {
    const next = new Uint8Array(current.length);
    const votes = new Float64Array(filamentCount);
    for (let t = 0; t < current.length; t++) {
      votes.fill(0);
      votes[current[t]] += areas[t];
      for (const n of neighbors[t]) votes[current[n]] += areas[n];
      let best = current[t];
      for (let i = 0; i < filamentCount; i++) if (votes[i] > votes[best]) best = i;
      next[t] = best;
    }
    current = next;
  }
  return current;
}

// Evens out large hidden flat areas, such as the back of a wall. fillHidden
// gives each hidden triangle the color that reached it first, which leaves
// streaks across a flat face made of long thin triangles. This groups the
// hidden triangles into flat areas (connected triangles whose normals are
// within `maxAngle` degrees of the area's first triangle), and gives each area
// of at least `minArea` square millimeters the area-weighted average of its colors.
// Changes `colors` and returns the number of areas evened.
export function evenHiddenPlanes(colors, seen, neighbors, normals, areas, { maxAngle = 10, minArea = 20 } = {}) {
  const count = seen.length;
  const region = new Int32Array(count).fill(-1);
  const minCos = Math.cos((maxAngle * Math.PI) / 180);
  let evened = 0;
  for (let start = 0; start < count; start++) {
    if (seen[start] || region[start] >= 0) continue;
    const members = [start];
    region[start] = start;
    const n0 = [normals[start * 3], normals[start * 3 + 1], normals[start * 3 + 2]];
    for (let i = 0; i < members.length; i++) {
      for (const n of neighbors[members[i]]) {
        if (seen[n] || region[n] >= 0) continue;
        if (normals[n * 3] * n0[0] + normals[n * 3 + 1] * n0[1] + normals[n * 3 + 2] * n0[2] < minCos) continue;
        region[n] = start;
        members.push(n);
      }
    }
    const total = members.reduce((sum, t) => sum + areas[t], 0);
    if (total < minArea) continue;
    const mean = [0, 1, 2].map((c) => members.reduce((sum, t) => sum + colors[t * 3 + c] * areas[t], 0) / total);
    for (const t of members) colors.set(mean, t * 3);
    evened++;
  }
  return evened;
}

// The bins for choosing filaments: only the triangles the picture shows, and
// without deep shadows (lightness below `minLightness`), which are lighting
// rather than the color of a material.
export function seenHistogram(colors, seen, areas, { minLightness = 20, size = 4 } = {}) {
  const weights = Float32Array.from(areas, (area, t) => (seen[t] && rgbToLab([colors[t * 3], colors[t * 3 + 1], colors[t * 3 + 2]])[0] >= minLightness ? area : 0));
  return labHistogram(colors, weights, size);
}

// Marks the triangles on the outside of the model's bounding box: those that lie
// within `tolerance` mm of one of its four sides or its bottom and face outward.
// On a block these are the sides of the base, the backs of the walls and the
// underside, which are all one material.
export function outerSides(mesh, normals, { tolerance = 0.5, facing = 0.9 } = {}) {
  const v = mesh.vertices;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < v.length; i += 3) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], v[i + axis]);
      max[axis] = Math.max(max[axis], v[i + axis]);
    }
  }
  const count = mesh.indices.length / 3;
  const outer = new Uint8Array(count);
  const planes = [[0, min[0], -1], [0, max[0], 1], [1, min[1], -1], [1, max[1], 1], [2, min[2], -1]];
  for (let t = 0; t < count; t++) {
    const corners = [0, 1, 2].map((corner) => mesh.indices[t * 3 + corner] * 3);
    for (const [axis, at, sign] of planes) {
      if (normals[t * 3 + axis] * sign < facing) continue;
      if (corners.every((i) => Math.abs(v[i + axis] - at) <= tolerance)) {
        outer[t] = 1;
        break;
      }
    }
  }
  return outer;
}

// Gives the hidden outer-side triangles the area-weighted average color of the
// seen ones, and marks them as seen, so that filling spreads from them too.
// Returns that color, or null when the picture shows no outer side.
export function colorOuterSides(colors, seen, outer, areas) {
  const sum = [0, 0, 0];
  let weight = 0;
  for (let t = 0; t < seen.length; t++) {
    if (!outer[t] || !seen[t]) continue;
    for (let c = 0; c < 3; c++) sum[c] += colors[t * 3 + c] * areas[t];
    weight += areas[t];
  }
  if (weight === 0) return null;
  const color = sum.map((value) => value / weight);
  for (let t = 0; t < seen.length; t++) {
    if (outer[t] && !seen[t]) {
      colors.set(color, t * 3);
      seen[t] = 1;
    }
  }
  return color;
}
