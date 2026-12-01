import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { attachAlternates, footprintFor, heightFor, isAlternateSet, matchPictures, nameWords, parseFileName, purposesFor, slugify, stlStats, tagsFor } from './catalog-lib.js';
import { classicGridAlternate, classicGridPath, fileMapFor, findSetPdfs, parseArgs, resolveDuplicates } from './build-library.js';

// Builds a binary STL: 80-byte header, triangle count, 50 bytes per triangle.
function binaryStl(triangles, header = 'binary') {
  const buffer = Buffer.alloc(84 + triangles.length * 50);
  buffer.write(header, 0, 'latin1');
  buffer.writeUInt32LE(triangles.length, 80);
  triangles.forEach((vertices, index) => {
    const offset = 84 + index * 50 + 12;
    vertices.flat().forEach((value, i) => buffer.writeFloatLE(value, offset + i * 4));
  });
  return buffer;
}

describe('parseFileName', () => {
  it('reads a numbered no-lock file', () => {
    expect(parseFileName('MT1-012-NL-Path Angle.stl')).toEqual({ set: 'MT1', number: '012', noLock: true, name: 'Path Angle' });
  });

  it('reads a numbered file without NL', () => {
    expect(parseFileName('MH-010-Medium Ruins 1.stl')).toEqual({ set: 'MH', number: '010', noLock: false, name: 'Medium Ruins 1' });
  });

  it('reads a set file without a number', () => {
    expect(parseFileName('LC-Level Grid 3X6.stl')).toEqual({ set: 'LC', number: null, noLock: false, name: 'Level Grid 3X6' });
  });

  it('puts files without a known set code in the basics group', () => {
    expect(parseFileName('Grid 4x4.stl')).toEqual({ set: 'BASE', number: null, noLock: false, name: 'Grid 4x4' });
    expect(parseFileName('ZZ-001-Thing.stl').set).toBe('BASE');
  });

  it('uses the override table for known odd names', () => {
    expect(parseFileName('Torture Bed fixed.stl')).toEqual({ set: 'UD', number: '061', noLock: false, name: 'Torture Bed (fixed)' });
    expect(parseFileName('HG2-146 NL-Mausoleum Roof.stl')).toEqual({ set: 'HG2', number: '146', noLock: true, name: 'Mausoleum Roof' });
  });

  it('reads the new set codes, including codes that end in a digit', () => {
    expect(parseFileName('DE1-011-NL-Lava Angle.stl')).toEqual({ set: 'DE1', number: '011', noLock: true, name: 'Lava Angle' });
    expect(parseFileName('PS-003-NL-Hull Angle Right.stl').set).toBe('PS');
    expect(parseFileName('HG2-035-NL-Obelisk.stl').set).toBe('HG2');
  });
});

describe('stlStats', () => {
  it('measures a binary STL', () => {
    const stl = binaryStl([
      [[0, 0, 0], [35, 0, 0], [0, 35, 0]],
      [[0, 0, 0], [0, 0, 49.6], [35, 35, 10]]
    ]);
    expect(stlStats(stl)).toEqual({ triangles: 2, size: [35, 35, 49.6] });
  });

  it('treats a binary STL whose header starts with "solid" as binary', () => {
    const stl = binaryStl([[[0, 0, 0], [10, 0, 0], [0, 20, 5]]], 'solid exported');
    expect(stlStats(stl)).toEqual({ triangles: 1, size: [10, 20, 5] });
  });

  it('measures an ASCII STL', () => {
    const text = `solid test
facet normal 0 0 1
outer loop
vertex 0 0 0
vertex 2.5 0 0
vertex 0 4 1e1
endloop
endfacet
endsolid test`;
    expect(stlStats(Buffer.from(text))).toEqual({ triangles: 1, size: [2.5, 4, 10] });
  });

  it('returns zero size for an empty file', () => {
    expect(stlStats(Buffer.from('solid empty\nendsolid empty'))).toEqual({ triangles: 0, size: [0, 0, 0] });
    expect(stlStats(Buffer.alloc(0))).toEqual({ triangles: 0, size: [0, 0, 0] });
  });
});

describe('purposesFor', () => {
  it('finds every matching purpose', () => {
    expect(purposesFor('Tall Window With Glass')).toEqual(['opening']);
    expect(purposesFor('Water Bones 1')).toEqual(['water', 'remains']);
  });

  it('uses the PDF section as well as the name', () => {
    expect(purposesFor('Throne', 'Grounds')).toEqual(['floor', 'furniture']);
  });

  it('marks every basics file as a base', () => {
    expect(purposesFor('Grid 4x4', '', 'BASE')).toEqual(['base']);
    expect(purposesFor('Stair Support', '', 'BASE')).toEqual(['elevation', 'base']);
  });

  it('falls back to "other"', () => {
    expect(purposesFor('Mysterious Thing')).toEqual(['other']);
  });
});

describe('tagsFor and nameWords', () => {
  it('keeps hyphenated shapes whole', () => {
    expect(nameWords('Prison Cell U-Shaped')).toEqual(['prison', 'cell', 'u-shaped']);
  });

  it('drops numbers, filler words and duplicates', () => {
    expect(tagsFor('Wall with the Wall 2 v2')).toEqual(['wall']);
  });
});

describe('heightFor', () => {
  it('classes heights by measured millimetres', () => {
    expect(heightFor(16.3)).toBe('flat');
    expect(heightFor(30)).toBe('flat');
    expect(heightFor(41.8)).toBe('low');
    expect(heightFor(49.6)).toBe('medium');
    expect(heightFor(88.9)).toBe('tall');
    expect(heightFor(200)).toBe('towering');
  });

  it('returns null when the height is unknown', () => {
    expect(heightFor(0)).toBeNull();
  });
});

describe('footprintFor', () => {
  it('counts 35 mm squares, smaller side first', () => {
    expect(footprintFor(35, 35.1)).toBe('1x1');
    expect(footprintFor(105.3, 104.7)).toBe('3x3');
    expect(footprintFor(210, 105)).toBe('3x6');
    expect(footprintFor(108.5, 108.5)).toBe('3x3');
  });

  it('never returns less than one square', () => {
    expect(footprintFor(5, 5)).toBe('1x1');
  });

  it('returns null without a size', () => {
    expect(footprintFor(0, 35)).toBeNull();
  });
});

describe('matchPictures', () => {
  const pictures = [
    { set: 'CD', number: '072', caption: 'Medium Big Stairs Angle', file: 'a.jpg' },
    { set: 'CD', number: '072', caption: 'Tall Wall', file: 'b.jpg' },
    { set: 'ET', number: '001', caption: 'Ground', file: 'c.jpg' }
  ];

  it('pairs by set and number', () => {
    const result = matchPictures([{ key: 'k', set: 'ET', number: '001', name: 'Ground' }], pictures);
    expect(result.get('k')).toBe('c.jpg');
  });

  it('uses caption words when a number repeats', () => {
    const result = matchPictures(
      [
        { key: 'wall', set: 'CD', number: '072', name: 'Tall Wall' },
        { key: 'stairs', set: 'CD', number: '072', name: 'Medium Big Stairs Angle' }
      ],
      pictures
    );
    expect(result.get('wall')).toBe('b.jpg');
    expect(result.get('stairs')).toBe('a.jpg');
  });

  it('leaves models without a number or picture unmatched', () => {
    const result = matchPictures(
      [
        { key: 'grid', set: 'LC', number: null, name: 'Level Grid 3X3' },
        { key: 'missing', set: 'ET', number: '999', name: 'Nothing' }
      ],
      pictures
    );
    expect(result.size).toBe(0);
  });

  it('falls back to the one unused picture in the set whose caption is the model name', () => {
    const misnumbered = [
      { set: 'HG2', number: '035', caption: 'Obelisk', file: '035.jpg' },
      { set: 'HG2', number: '035', caption: 'Tomb 4', file: '035-2.jpg' },
      { set: 'HG', number: '038', caption: 'Tomb 4', file: 'hg-038.jpg' },
      { set: 'HG2', number: '050', caption: 'Twin', file: 'a.jpg' },
      { set: 'HG2', number: '051', caption: 'Twin', file: 'b.jpg' },
      { set: 'RR', number: '167', caption: 'Advanced Ramparts Angle', file: 'rr-167.jpg' }
    ];
    const result = matchPictures(
      [
        { key: 'obelisk', set: 'HG2', number: '035', name: 'Obelisk' },
        { key: 'tomb', set: 'HG2', number: '038', name: 'Tomb 4' },
        { key: 'twin', set: 'HG2', number: '060', name: 'Twin' },
        { key: 'tomb-5', set: 'HG2', number: '039', name: 'Tomb 5' },
        { key: 'rr-165', set: 'RR', number: '165', name: 'Advanced Ramparts Angle' },
        { key: 'rr-167', set: 'RR', number: '167', name: 'Advanced Ramparts Angle Ladder Down' }
      ],
      misnumbered
    );
    expect(result.get('obelisk')).toBe('035.jpg');
    expect(result.get('tomb')).toBe('035-2.jpg');
    expect(result.has('twin')).toBe(false);
    expect(result.has('tomb-5')).toBe(false);
    // A picture another model got by number is not reused by name.
    expect(result.get('rr-167')).toBe('rr-167.jpg');
    expect(result.has('rr-165')).toBe(false);
  });
});

describe('resolveDuplicates', () => {
  it('keeps one copy of identical files', () => {
    const files = resolveDuplicates([
      { fileName: 'Key.stl', hash: 'h1', mtimeMs: 1 },
      { fileName: 'Key.stl', hash: 'h1', mtimeMs: 2 }
    ]);
    expect(files).toHaveLength(1);
    expect(files[0].libraryName).toBe('Key.stl');
    expect(files[0].variant).toBeNull();
  });

  it('keeps the newest name and renames older, different files', () => {
    const files = resolveDuplicates([
      { fileName: 'CD-154-NL-Dwarf Statue.stl', hash: 'old', mtimeMs: 1 },
      { fileName: 'CD-154-NL-Dwarf Statue.stl', hash: 'new', mtimeMs: 3 },
      { fileName: 'CD-154-NL-Dwarf Statue.stl', hash: 'oldest', mtimeMs: 0 }
    ]);
    const byHash = Object.fromEntries(files.map((file) => [file.hash, file]));
    expect(byHash.new.libraryName).toBe('CD-154-NL-Dwarf Statue.stl');
    expect(byHash.old.libraryName).toBe('CD-154-NL-Dwarf Statue (older version).stl');
    expect(byHash.oldest.libraryName).toBe('CD-154-NL-Dwarf Statue (older version 2).stl');
    expect(byHash.old.variant).toBe('older version');
  });

  it('keeps the regular set copy when an alternate set file is identical', () => {
    const files = resolveDuplicates([
      { fileName: 'HG2-001-NL-Ground 1.stl', hash: 'same', mtimeMs: 5 },
      { fileName: 'HG-001-NL-Ground 1.stl', hash: 'same', mtimeMs: 1 },
      { fileName: 'HG2-035-NL-Obelisk.stl', hash: 'alt', mtimeMs: 5 }
    ]);
    expect(files.map((file) => file.fileName)).toEqual(['HG-001-NL-Ground 1.stl', 'HG2-035-NL-Obelisk.stl']);
  });
});

describe('isAlternateSet', () => {
  it('knows HG2 is an alternate set and HG is not', () => {
    expect(isAlternateSet('HG2')).toBe(true);
    expect(isAlternateSet('HG')).toBe(false);
    expect(isAlternateSet('BASE')).toBe(false);
  });
});

describe('attachAlternates', () => {
  const entry = (overrides) => ({ id: 'x', set: 'HG', number: '035', variant: null, alternates: [], ...overrides });
  const alternate = (overrides) => ({ id: 'alt', set: 'HG2', of: 'HG', label: 'Non-denominational', number: '035', ...overrides });

  it('attaches an alternate to the block with the same set and number', () => {
    const obelisk = entry({ id: 'hg-035' });
    const other = entry({ id: 'hg-036', number: '036' });
    const unmatched = attachAlternates([obelisk, other], [alternate({ id: 'hg2-035' })]);
    expect(unmatched).toEqual([]);
    expect(obelisk.alternates.map((item) => item.id)).toEqual(['hg2-035']);
    expect(other.alternates).toEqual([]);
  });

  it('prefers the current block over an older version with the same number', () => {
    const older = entry({ id: 'older', variant: 'older version' });
    const current = entry({ id: 'current' });
    attachAlternates([older, current], [alternate()]);
    expect(current.alternates).toHaveLength(1);
    expect(older.alternates).toHaveLength(0);
  });

  it('ignores blocks in other sets with the same number', () => {
    const otherSet = entry({ set: 'CS' });
    const unmatched = attachAlternates([otherSet], [alternate()]);
    expect(otherSet.alternates).toEqual([]);
    expect(unmatched.map((item) => item.id)).toEqual(['alt']);
  });

  it('returns alternates that have no number or no block', () => {
    const unmatched = attachAlternates([entry()], [alternate({ id: 'no-number', number: null }), alternate({ id: 'no-block', number: '999' })]);
    expect(unmatched.map((item) => item.id)).toEqual(['no-number', 'no-block']);
  });
});

describe('slugify', () => {
  it('makes a URL-safe id', () => {
    expect(slugify('Ramparts & Ruins')).toBe('ramparts-ruins');
    expect(slugify('  CD-154 Dwarf (older version) ')).toBe('cd-154-dwarf-older-version');
  });
});

describe('classic grid versions', () => {
  const entry = {
    id: 'cd-013-well-bucket',
    set: 'CD',
    number: '013',
    name: 'Well Bucket',
    variant: null,
    scale: 'xl',
    file: 'sets/cd-colossal-dungeon/stl/CD-013-NL-Well Bucket.stl',
    bytes: 1000,
    triangles: 20,
    size: [105, 105, 49],
    height: 'tall',
    picture: 'sets/cd-colossal-dungeon/images/013.jpg',
    alternates: []
  };

  it('keeps the converted file next to the set folder', () => {
    expect(classicGridPath({ libraryName: 'CD-013-NL-Well Bucket.stl' }, { slug: 'cd-colossal-dungeon' })).toBe(
      'sets/cd-colossal-dungeon/stl-classic/CD-013-NL-Well Bucket (classic grid).stl'
    );
  });

  it('makes an alternate that keeps the block code, name and picture', () => {
    const result = { file: 'sets/cd-colossal-dungeon/stl-classic/w.stl', bytes: 900, triangles: 30, size: [105, 105, 8] };
    const alternate = classicGridAlternate(entry, result);
    expect(alternate).toMatchObject({
      id: 'cd-013-well-bucket-classic-grid',
      set: 'CLASSIC',
      codeSet: 'CD',
      of: 'XL',
      label: 'Classic grid',
      number: '013',
      name: 'Well Bucket',
      picture: entry.picture,
      file: result.file,
      bytes: 900,
      triangles: 30,
      size: [105, 105, 8],
      height: heightFor(8)
    });
    expect(alternate).not.toHaveProperty('alternates');
  });
});

describe('parseArgs', () => {
  const withFolder = (test) => {
    const root = mkdtempSync(join(tmpdir(), 'dblocks-args-'));
    mkdirSync(join(root, 'stls'));
    try {
      test(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  const config = (root, settings = {}) => ({ found: true, path: join(root, 'dblocks.config.json'), stlFolder: null, libraryFolder: join(root, 'library'), ...settings });

  it('uses the folders from the command line', () =>
    withFolder((root) => {
      const args = parseArgs(['--source', join(root, 'stls'), '--library', '/srv/library', '--pictures', '--dry-run'], config(root));
      expect(args).toEqual({ source: join(root, 'stls'), library: '/srv/library', copy: false, pictures: true, dryRun: true });
    }));

  it('falls back to stlFolder and libraryFolder from the config', () =>
    withFolder((root) => {
      const args = parseArgs([], config(root, { stlFolder: join(root, 'stls') }));
      expect(args).toEqual({ source: join(root, 'stls'), library: join(root, 'library'), copy: false, pictures: false, dryRun: false });
    }));

  it('copies when the config says organize, and --copy or --no-copy wins', () =>
    withFolder((root) => {
      const organized = config(root, { stlFolder: join(root, 'stls'), organize: true });
      expect(parseArgs([], organized).copy).toBe(true);
      expect(parseArgs(['--no-copy'], organized).copy).toBe(false);
      expect(parseArgs(['--copy'], config(root, { stlFolder: join(root, 'stls') })).copy).toBe(true);
    }));

  it('refuses a source folder that does not exist', () =>
    withFolder((root) => {
      expect(() => parseArgs(['--source', join(root, 'missing')], config(root))).toThrow(/not a folder/);
      expect(() => parseArgs([], config(root, { stlFolder: join(root, 'missing') }))).toThrow(/not a folder/);
    }));

  it('asks for stlFolder when there is no --source and the config has none', () =>
    withFolder((root) => {
      expect(() => parseArgs([], config(root))).toThrow(/Set "stlFolder"/);
    }));
});

describe('findSetPdfs', () => {
  const sets = [
    { code: 'AA', pdf: 'ToBuild/AA-PDF.pdf' },
    { code: 'BB', pdf: 'BB PDF.pdf' },
    { code: 'CC', pdf: 'CC.pdf' },
    { code: 'DD', pdf: null }
  ];

  it('prefers the path in sets.js, falls back to the same file name anywhere, and skips sets without a PDF', () => {
    const found = findSetPdfs(sets, '/src', ['/src/Other/AA-PDF.pdf', '/src/ToBuild/AA-PDF.pdf', '/src/Sets/BB/BB PDF.pdf']);
    expect([...found]).toEqual([
      ['AA', '/src/ToBuild/AA-PDF.pdf'],
      ['BB', '/src/Sets/BB/BB PDF.pdf']
    ]);
  });
});

describe('fileMapFor', () => {
  it('maps library paths of STL files and PDFs to paths relative to the source folder', () => {
    const source = join('/', 'downloads', 'stls');
    const map = fileMapFor(
      source,
      [{ libraryPath: 'sets/mt1/stl/MT1-012-NL-Path Angle.stl', path: join(source, '01-Grounds', 'MT1-012-NL-Path Angle.stl') }],
      [{ libraryPath: 'sets/mt1/MT1-PDF V2.pdf', path: join(source, 'MT1-PDF V2.pdf') }]
    );
    expect(map).toEqual({
      source,
      files: { 'sets/mt1/stl/MT1-012-NL-Path Angle.stl': '01-Grounds/MT1-012-NL-Path Angle.stl', 'sets/mt1/MT1-PDF V2.pdf': 'MT1-PDF V2.pdf' }
    });
  });
});
