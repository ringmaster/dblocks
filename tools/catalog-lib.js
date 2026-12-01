// Pure functions that turn source files into catalog entries.
// build-library.js does the file system work and calls these.

import { ALTERNATE_SETS, BASICS, FILE_OVERRIDES, SETS } from './sets.js';

const SET_BY_CODE = new Map([...SETS, ...ALTERNATE_SETS].map((set) => [set.code, set]));

// Parses an STL file name into its set, number, lock style and display name.
//
//   "MT1-012-NL-Path Angle.stl"   -> { set: "MT1", number: "012", noLock: true,  name: "Path Angle" }
//   "MH-010-Medium Ruins 1.stl"   -> { set: "MH",  number: "010", noLock: false, name: "Medium Ruins 1" }
//   "LC-Level Grid 3X6.stl"       -> { set: "LC",  number: null,  noLock: false, name: "Level Grid 3X6" }
//   "Grid 4x4.stl"                -> { set: "BASE", number: null, noLock: false, name: "Grid 4x4" }
//
// "NL" in a file name marks the "no lock" version of a block, which has no
// slot for the locking key that joins blocks together.
export function parseFileName(fileName) {
  const override = FILE_OVERRIDES[fileName];
  if (override) {
    return { set: override.set, number: override.number, noLock: override.noLock, name: override.name };
  }

  const stem = fileName.replace(/\.stl$/i, '');
  const numbered = stem.match(/^([A-Z]+\d?)-(\d{3})-(NL-)?(.+)$/);
  if (numbered && SET_BY_CODE.has(numbered[1])) {
    return { set: numbered[1], number: numbered[2], noLock: Boolean(numbered[3]), name: numbered[4].trim() };
  }

  const unnumbered = stem.match(/^([A-Z]+\d?)-(.+)$/);
  if (unnumbered && SET_BY_CODE.has(unnumbered[1])) {
    return { set: unnumbered[1], number: null, noLock: false, name: unnumbered[2].trim() };
  }

  return { set: BASICS.code, number: null, noLock: false, name: stem };
}

export function setForCode(code) {
  return SET_BY_CODE.get(code) ?? BASICS;
}

// True when the set code belongs to an alternate set, such as HG2.
export function isAlternateSet(code) {
  return ALTERNATE_SETS.some((set) => set.code === code);
}

// Reads an STL file (binary or ASCII) and returns its triangle count and its
// bounding box size in millimetres, rounded to 0.1 mm.
export function stlStats(buffer) {
  const box = { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
  const addPoint = (x, y, z) => {
    if (x < box.minX) box.minX = x;
    if (y < box.minY) box.minY = y;
    if (z < box.minZ) box.minZ = z;
    if (x > box.maxX) box.maxX = x;
    if (y > box.maxY) box.maxY = y;
    if (z > box.maxZ) box.maxZ = z;
  };

  let triangles = 0;
  if (isBinaryStl(buffer)) {
    triangles = buffer.readUInt32LE(80);
    for (let i = 0; i < triangles; i++) {
      // Each triangle record is 50 bytes: a 12-byte normal, three 12-byte vertices, 2 spare bytes.
      const offset = 84 + i * 50 + 12;
      for (let v = 0; v < 3; v++) {
        const p = offset + v * 12;
        addPoint(buffer.readFloatLE(p), buffer.readFloatLE(p + 4), buffer.readFloatLE(p + 8));
      }
    }
  } else {
    const text = buffer.toString('latin1');
    const vertex = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g;
    let match;
    let vertices = 0;
    while ((match = vertex.exec(text)) !== null) {
      addPoint(Number(match[1]), Number(match[2]), Number(match[3]));
      vertices++;
    }
    triangles = Math.floor(vertices / 3);
  }

  if (triangles === 0) {
    return { triangles: 0, size: [0, 0, 0] };
  }
  const round = (value) => Math.round(value * 10) / 10;
  return {
    triangles,
    size: [round(box.maxX - box.minX), round(box.maxY - box.minY), round(box.maxZ - box.minZ)]
  };
}

// A binary STL is an 80-byte header, a 4-byte triangle count, then 50 bytes
// per triangle. Some binary files start with "solid" in the header, so the
// length check decides, not the first word.
function isBinaryStl(buffer) {
  if (buffer.length < 84) return false;
  const triangles = buffer.readUInt32LE(80);
  return buffer.length === 84 + triangles * 50;
}

// Purposes describe what a block is used for when building a map.
// A block gets every purpose whose words appear in its name or section.
// Order matters only for display.
export const PURPOSES = [
  { id: 'floor', label: 'Floors & ground', words: ['ground', 'pavement', 'path', 'sidewalk', 'road', 'dirt', 'sand', 'floor', 'tile', 'grounds', 'grass', 'manhole', 'plank', 'crater'] },
  { id: 'wall', label: 'Walls', words: ['wall', 'walls', 'angle', 'corner', 'corridor', 'end', 'diagonal', 'rampart', 'buttress', 'u-shaped', 't-shaped'] },
  { id: 'opening', label: 'Doors, windows & arches', words: ['door', 'doors', 'window', 'arch', 'gate', 'portcullis', 'drawbridge', 'opened', 'closed', 'entrance'] },
  { id: 'elevation', label: 'Stairs, levels & bridges', words: ['stairs', 'stair', 'ladder', 'level', 'levels', 'bridge', 'balcony', 'ramp', 'scaffolding', 'platform', 'railway', 'up', 'down'] },
  { id: 'roof', label: 'Roofs & shelters', words: ['roof', 'roofed', 'shelter', 'gazebo', 'pyramid', 'chimney'] },
  { id: 'water', label: 'Water', words: ['water', 'river', 'fountain', 'well', 'sink', 'lily', 'lake', 'waterfall'] },
  { id: 'light', label: 'Light & fire', words: ['torch', 'light', 'lit', 'unlit', 'brazier', 'fire', 'chandelier', 'candle', 'candles', 'lantern', 'fireplace', 'extinguished', 'lamp'] },
  { id: 'furniture', label: 'Furniture & props', words: ['barrel', 'barrels', 'crate', 'crates', 'table', 'chair', 'bed', 'wardrobe', 'library', 'librairy', 'shelf', 'shelves', 'bar', 'coffin', 'sarcophagus', 'throne', 'telescope', 'market', 'wagon', 'cart', 'screen', 'box', 'bench', 'anvil', 'cauldron', 'potions', 'food', 'breads', 'spices', 'altar', 'cage', 'cell', 'prison', 'torture', 'crane', 'sign', 'bucket', 'desk', 'stool', 'stools', 'chairs', 'bath', 'bookstand', 'books', 'pottery', 'buffet', 'autel', 'grindstone', 'forge', 'hay', 'tunnel'] },
  { id: 'siege', label: 'Siege & weapons', words: ['crossbow', 'catapult', 'ballista', 'target', 'weapons', 'gallows', 'ramparts', 'arrows', 'balls', 'ball'] },
  { id: 'nature', label: 'Nature', words: ['tree', 'trees', 'mushroom', 'mushrooms', 'rock', 'rocks', 'flower', 'flowers', 'plant', 'plants', 'leaves', 'bush', 'trunk', 'poplar', 'crystal', 'crystals', 'cave', 'snake', 'boar', 'grass', 'pine', 'pines', 'cactus', 'dolmens', 'crater'] },
  { id: 'treasure', label: 'Treasure & traps', words: ['treasure', 'trap', 'gold', 'chest', 'spikes', 'spike', 'hole', 'lever'] },
  { id: 'remains', label: 'Bones & remains', words: ['bones', 'bone', 'skull', 'skulls', 'skeleton', 'mummy', 'tentacles', 'monster'] },
  { id: 'ruins', label: 'Ruins & damage', words: ['ruin', 'ruins', 'ruined', 'broken', 'damaged', 'collapsed', 'rubble'] },
  { id: 'decor', label: 'Statues & decoration', words: ['statue', 'column', 'obelisk', 'sphinx', 'anubis', 'symbols', 'glyph', 'shield', 'banner', 'flag', 'scepter', 'horus', 'pharaoh', 'eye', 'pattern', 'magic', 'idol', 'pillar', 'dwarven', 'dwarf', 'carved', 'stones', 'dolmens'] },
  { id: 'base', label: 'Bases, grids & keys', words: ['grid', 'grids', 'border', 'key', 'adaptor', 'lock', 'support', 'base', 'plainbaselow'] }
];

// Splits a name into lowercase words. Hyphenated shapes such as "U-Shaped" stay whole.
export function nameWords(text) {
  return text
    .toLowerCase()
    .split(/[^a-z0-9-]+/)
    .map((word) => word.replace(/^-+|-+$/g, ''))
    .filter(Boolean);
}

// Returns the purpose ids for a block, in PURPOSES order. Every block gets at least one.
export function purposesFor(name, section = '', set = '') {
  const words = new Set([...nameWords(name), ...nameWords(section)]);
  const found = PURPOSES.filter((purpose) => purpose.words.some((word) => words.has(word))).map((purpose) => purpose.id);
  if (set === BASICS.code && !found.includes('base')) found.push('base');
  return found.length > 0 ? found : ['other'];
}

const TAG_STOP_WORDS = new Set(['nl', 'the', 'of', 'with', 'and', 'a', 'v2', 'x', 'fixed']);

// Tags are the distinct words of the name, without numbers and filler words.
export function tagsFor(name) {
  return [...new Set(nameWords(name))].filter((word) => !TAG_STOP_WORDS.has(word) && !/^\d+$/.test(word) && word.length > 1);
}

// Height classes for the "size" filter, measured from the STL, so a block
// is classed correctly even when its name does not say "Tall" or "Low".
// Measured reference heights: ground tiles 16-25 mm, standard walls 49.6 mm,
// XL low walls 41.8 mm, XL medium walls 66.7 mm, tall walls 88.9-91.8 mm.
export const HEIGHTS = [
  { id: 'flat', label: 'Flat', maxMm: 30 },
  { id: 'low', label: 'Low', maxMm: 45 },
  { id: 'medium', label: 'Medium', maxMm: 75 },
  { id: 'tall', label: 'Tall', maxMm: 110 },
  { id: 'towering', label: 'Extra tall', maxMm: Infinity }
];

export function heightFor(heightMm) {
  if (!heightMm) return null;
  return HEIGHTS.find((height) => heightMm <= height.maxMm).id;
}

// One grid square is 35 mm. A standard block covers 1x1 and an XL block covers 3x3.
export const SQUARE_MM = 35;

// Footprint in grid squares, smaller side first, for example "2x3".
// A side within 25% of a whole square rounds down to it, so 105.3 mm is 3 squares.
export function footprintFor(widthMm, depthMm) {
  if (!widthMm || !depthMm) return null;
  const squares = (mm) => Math.max(1, Math.round(mm / SQUARE_MM - 0.25));
  const [a, b] = [squares(widthMm), squares(depthMm)].sort((x, y) => x - y);
  return `${a}x${b}`;
}

// Picks the PDF picture for each model.
//
// `models` is a list of { key, set, number, name }.
// `pictures` is a list of { set, number, caption, file } from the PDF extractor.
// Returns a Map from model key to picture file.
//
// Models and pictures are paired by set and number. When several pictures
// share a number, the one whose caption shares the most words with the model
// name wins, so "Tall Wall" and "Medium Big Stairs Angle" (both CD-072) each
// get their own picture.
//
// A model whose number has no picture gets the one unused picture in its set
// whose caption is exactly its name. A picture is used when another model got
// it by number. The HG2 PDF prints the wrong numbers under Tomb 4, 5 and 6,
// and this finds their pictures.
export function matchPictures(models, pictures) {
  const bySetNumber = new Map();
  for (const picture of pictures) {
    const key = `${picture.set}-${picture.number}`;
    if (!bySetNumber.has(key)) bySetNumber.set(key, []);
    bySetNumber.get(key).push(picture);
  }

  const result = new Map();
  const withoutPicture = [];
  for (const model of models) {
    if (!model.number) continue;
    const candidates = bySetNumber.get(`${model.set}-${model.number}`) ?? [];
    if (candidates.length === 0) {
      withoutPicture.push(model);
      continue;
    }
    const modelWords = new Set(nameWords(model.name));
    let best = candidates[0];
    let bestScore = -1;
    for (const candidate of candidates) {
      const score = nameWords(candidate.caption).filter((word) => modelWords.has(word)).length;
      if (score > bestScore) {
        best = candidate;
        bestScore = score;
      }
    }
    result.set(model.key, best.file);
  }

  const used = new Set(result.values());
  for (const model of withoutPicture) {
    const sameName = pictures.filter((picture) => picture.set === model.set && !used.has(picture.file) && sameWords(picture.caption, model.name));
    if (sameName.length === 1) result.set(model.key, sameName[0].file);
  }
  return result;
}

// True when two names have the same words in the same order, ignoring case and punctuation.
function sameWords(a, b) {
  return nameWords(a).join(' ') === nameWords(b).join(' ');
}

// Makes a folder-safe, URL-safe id from text: "Ramparts & Ruins" -> "ramparts-ruins".
export function slugify(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// Attaches alternate versions to the blocks they replace.
//
// `entries` are the catalog entries of the regular sets. Each must have an
// `alternates` array, which this function fills in place.
// `alternates` are catalog entries from an alternate set. Each has `of`, the
// code of the set it replaces blocks in, and `label`, the version name.
//
// An alternate goes to the entry in the `of` set with the same number. When
// several entries share that number, the one that is not an older version wins.
// Returns the alternates that found no block, so the caller can list them on
// their own.
export function attachAlternates(entries, alternates) {
  const byKey = new Map();
  for (const entry of entries) {
    if (!entry.number) continue;
    const key = `${entry.set}-${entry.number}`;
    const current = byKey.get(key);
    if (!current || (current.variant && !entry.variant)) byKey.set(key, entry);
  }

  const unmatched = [];
  for (const alternate of alternates) {
    const target = alternate.number ? byKey.get(`${alternate.of}-${alternate.number}`) : null;
    if (target) target.alternates.push(alternate);
    else unmatched.push(alternate);
  }
  return unmatched;
}
