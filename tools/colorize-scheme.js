// Prototype: one filament scheme for all the models of a set (see colorize.js).
//
// The colors that the pictures of a set show are grouped into materials: groups
// of similar colors, such as water, stone or leaves. Each material prints with
// one filament, so the same material has the same filament on every model.
// By default a material's filament is the one nearest its color. A rule in the
// set's scheme file can name another one, for a material whose nearest filament
// looks wrong, such as water that is nearest to a grass green.
//
// The scheme file is tools/colorize-schemes/<set slug>.json:
//   set        the set code
//   rules      [{ near, filament, note }]: the material nearest the color `near`
//              (a hex color, or a list of them for several materials) prints with `filament`, a name from
//              colorize-filaments.json such as "PLA Basic Turquoise" or "Turquoise".
//              Rules are written by hand and kept when the scheme is made again.
//   materials  [{ color, lab, filament, hex, share, rule }]: each material's color,
//              its filament, the share of the set's pictures it covers, and
//              whether a rule chose its filament
//   models     [{ code, fit }] the models used, and skipped [{ code, reason }]

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assignFilaments, choosePalette, hexToRgb, labDistance, rgbToLab, smoothLabels } from './colorize-color.js';

const toolsDir = new URL('.', import.meta.url).pathname;
export const SCHEMES_DIR = join(toolsDir, 'colorize-schemes');

// The filaments of colorize-filaments.json, each with its CIELAB color.
export function loadPalette() {
  return JSON.parse(readFileSync(join(toolsDir, 'colorize-filaments.json'), 'utf8')).filaments.map((filament) => ({ ...filament, lab: rgbToLab(hexToRgb(filament.hex)) }));
}

// The filament with this name: "<line> <name>", such as "PLA Basic Turquoise", or the name alone.
export function findFilament(palette, name) {
  const filament = palette.find((option) => `${option.line} ${option.name}` === name) ?? palette.find((option) => option.name === name);
  if (!filament) throw new Error(`No filament named ${name} in colorize-filaments.json.`);
  return filament;
}

export const filamentName = (filament) => `${filament.line} ${filament.name}`;

// CIELAB (D65) to sRGB [0..255], the inverse of rgbToLab.
export function labToRgb([l, a, b]) {
  const fy = (l + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
  const inverse = (t) => (t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) / (24389 / 27));
  const [x, y, z] = [inverse(fx) * 0.95047, inverse(fy), inverse(fz) * 1.08883];
  const linear = [
    3.2404542 * x - 1.5371385 * y - 0.4985314 * z,
    -0.969266 * x + 1.8760108 * y + 0.041556 * z,
    0.0556434 * x - 0.2040259 * y + 1.0572252 * z
  ];
  return linear.map((c) => {
    const v = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
    return Math.max(0, Math.min(255, Math.round(v * 255)));
  });
}

export const rgbToHex = (rgb) => `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('').toUpperCase()}`;

// Groups colors into `count` materials by weighted k-means in CIELAB, with
// lightness counted by `lightness`. `models` is a list of each model's color
// bins [{ lab, weight }]; each model counts the same in total, so large models
// do not decide the set's materials alone. The first center is the heaviest
// bin; each next one is the bin farthest from the centers so far, by weighted
// distance. Returns [{ lab, share }], largest share first.
export function clusterMaterials(models, count, lightness, rounds = 40) {
  const bins = models.flatMap((bins) => {
    const total = bins.reduce((sum, bin) => sum + bin.weight, 0) || 1;
    return bins.map((bin) => ({ lab: bin.lab, weight: bin.weight / total }));
  });
  if (bins.length === 0) return [];
  const sorted = [...bins].sort((a, b) => b.weight - a.weight);
  const centers = [sorted[0].lab];
  while (centers.length < Math.min(count, sorted.length)) {
    let best = null;
    for (const bin of sorted) {
      const distance = Math.min(...centers.map((center) => labDistance(bin.lab, center, lightness))) * Math.sqrt(bin.weight);
      if (!best || distance > best.distance) best = { bin, distance };
    }
    centers.push(best.bin.lab);
  }
  let weights = centers.map(() => 0);
  for (let round = 0; round < rounds; round++) {
    const sums = centers.map(() => [0, 0, 0, 0]);
    for (const bin of bins) {
      let nearest = 0;
      for (let i = 1; i < centers.length; i++) if (labDistance(bin.lab, centers[i], lightness) < labDistance(bin.lab, centers[nearest], lightness)) nearest = i;
      for (let c = 0; c < 3; c++) sums[nearest][c] += bin.lab[c] * bin.weight;
      sums[nearest][3] += bin.weight;
    }
    sums.forEach((sum, i) => {
      if (sum[3] > 0) centers[i] = [sum[0] / sum[3], sum[1] / sum[3], sum[2] / sum[3]];
    });
    weights = sums.map((sum) => sum[3]);
  }
  const total = weights.reduce((sum, weight) => sum + weight, 0) || 1;
  return centers.map((lab, i) => ({ lab, share: weights[i] / total })).filter((material) => material.share > 0).sort((a, b) => b.share - a.share);
}

// Gives each material its nearest filament, then applies the rules: each rule
// gives its filament to the material nearest its color. Returns the materials
// as they are stored in the scheme file.
export function materialFilaments(materials, rules, palette, lightness) {
  const result = materials.map((material) => {
    let nearest = palette[0];
    for (const option of palette) if (labDistance(material.lab, option.lab, lightness) < labDistance(material.lab, nearest.lab, lightness)) nearest = option;
    return { color: rgbToHex(labToRgb(material.lab)), lab: material.lab.map((value) => Math.round(value * 100) / 100), filament: filamentName(nearest), hex: nearest.hex, share: Math.round(material.share * 10000) / 10000, rule: false };
  });
  for (const rule of rules) {
    const filament = findFilament(palette, rule.filament);
    for (const near of [rule.near].flat()) {
      const target = rgbToLab(hexToRgb(near));
      let index = 0;
      for (let i = 1; i < result.length; i++) if (labDistance(target, result[i].lab, lightness) < labDistance(target, result[index].lab, lightness)) index = i;
      Object.assign(result[index], { filament: filamentName(filament), hex: filament.hex, rule: true });
    }
  }
  return result;
}

// Reads a set's scheme file, or returns null when there is none.
export function loadScheme(set, dir = SCHEMES_DIR) {
  const path = join(dir, `${set.slug}.json`);
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
}

// Chooses at most `count` of the `candidates` (filament names) for one model:
// the set whose materials are nearest, weighted by area, to the materials of
// the model. A material whose filament is not chosen counts its distance to the
// nearest material whose filament is. Tries every set, since a model uses few
// filaments.
export function keptFilaments(materials, materialArea, candidates, count, lightness) {
  if (candidates.length <= count) return candidates;
  let best = null;
  const pick = (start, kept) => {
    if (kept.length === count) {
      const keep = new Set(kept);
      let cost = 0;
      materials.forEach((material, i) => {
        if (!materialArea[i] || keep.has(material.filament)) return;
        let nearest = Infinity;
        for (const other of materials) if (keep.has(other.filament)) nearest = Math.min(nearest, labDistance(material.lab, other.lab, lightness));
        cost += materialArea[i] * nearest;
      });
      if (!best || cost < best.cost) best = { cost, kept: [...kept] };
      return;
    }
    for (let i = start; i < candidates.length; i++) pick(i + 1, [...kept, candidates[i]]);
  };
  pick(0, []);
  return best.kept;
}

// Colors one model's triangles with a set's scheme, in at most `maxFilaments` filaments.
// 1. Each triangle takes the material nearest its color.
// 2. Up to `maxFilaments` filaments are kept (keptFilaments), from those that
//    cover at least `minShare` of the surface, since a filament change for a
//    speck is not worth it. Each triangle of another filament takes the nearest
//    material whose filament is kept.
// 3. Specks are smoothed away (smoothLabels).
// Returns { labels, filaments, cutLabel }: the slot of each triangle, the kept
// filaments in slot order (most area first), and the slot of `outerColor`, for
// the faces the classic grid conversion cuts.
export function colorWithScheme({ colors, areas, neighbors, outerColor }, scheme, palette, maxFilaments, lightness, minShare = 0.01) {
  const materials = scheme.materials.map((material) => ({ ...material, filamentEntry: findFilament(palette, material.filament) }));
  const nearestMaterial = (lab, allowed) => {
    let best = -1;
    for (let i = 0; i < materials.length; i++) {
      if (allowed && !allowed.has(materials[i].filament)) continue;
      if (best < 0 || labDistance(lab, materials[i].lab, lightness) < labDistance(lab, materials[best].lab, lightness)) best = i;
    }
    return best;
  };
  const count = areas.length;
  const labs = new Array(count);
  const material = new Int32Array(count);
  const areaByFilament = new Map();
  for (let t = 0; t < count; t++) {
    labs[t] = rgbToLab([colors[t * 3], colors[t * 3 + 1], colors[t * 3 + 2]]);
    material[t] = nearestMaterial(labs[t]);
    const name = materials[material[t]].filament;
    areaByFilament.set(name, (areaByFilament.get(name) ?? 0) + areas[t]);
  }
  const totalArea = areas.reduce((sum, area) => sum + area, 0);
  const materialArea = materials.map(() => 0);
  for (let t = 0; t < count; t++) materialArea[material[t]] += areas[t];
  const candidates = [...areaByFilament.entries()].filter(([, area]) => area >= minShare * totalArea).sort((a, b) => b[1] - a[1]).map(([name]) => name);
  const chosen = keptFilaments(materials, materialArea, candidates.length ? candidates : [...areaByFilament.keys()], maxFilaments, lightness);
  const kept = [...chosen].sort((a, b) => areaByFilament.get(b) - areaByFilament.get(a));
  const keptSet = new Set(kept);
  const slotOf = new Map(kept.map((name, slot) => [name, slot]));
  const labels = new Uint8Array(count);
  for (let t = 0; t < count; t++) {
    const name = keptSet.has(materials[material[t]].filament) ? materials[material[t]].filament : materials[nearestMaterial(labs[t], keptSet)].filament;
    labels[t] = slotOf.get(name);
  }
  const filaments = kept.map((name) => findFilament(palette, name));
  const cutLabel = slotOf.get(materials[nearestMaterial(rgbToLab(outerColor), keptSet)].filament);
  return { labels: smoothLabels(labels, neighbors, areas, 5, kept.length), filaments, cutLabel };
}

// Colors one model without a scheme: chooses the filaments that best cover its
// own picture's colors (choosePalette). Returns the same as colorWithScheme.
export function colorWithoutScheme({ colors, areas, neighbors, outerColor, bins }, palette, maxFilaments, lightness) {
  const filaments = choosePalette(bins, palette, maxFilaments, lightness);
  const labels = smoothLabels(assignFilaments(colors, filaments, lightness), neighbors, areas, 5, filaments.length);
  return { labels, filaments, cutLabel: assignFilaments(Float32Array.from(outerColor), filaments, lightness)[0] };
}
