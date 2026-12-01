import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildLibrary, findSourceStls, planClassicGrid, storedClassicResults, storedMeasurement } from './build-library.js';
import { ON_DEMAND_FILE } from './on-demand.js';
import { METHOD_VERSION } from './regrid.js';

// An ASCII STL of one triangle that spans `x` by `y` by `z` mm.
function stl(x, y, z) {
  return `solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex ${x} 0 0\nvertex 0 ${y} ${z}\nendloop\nendfacet\nendsolid t\n`;
}

const sha1 = (text) => createHash('sha1').update(text).digest('hex');

let root;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dblocks-build-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('storedMeasurement', () => {
  const known = { bytes: 100, mtimeMs: 5, hash: 'abc', triangles: 2, size: [1, 2, 3] };
  const stored = { files: { 'A.stl': [known, { ...known, bytes: 200, hash: 'def' }], 'B.stl': [known, { ...known, hash: 'other' }] } };

  it('uses the one stored file with the same name and size', () => {
    expect(storedMeasurement(stored, 'A.stl', { size: 100, mtimeMs: 5 })).toEqual({ bytes: 100, mtimeMs: 5, hash: 'abc', triangles: 2, size: [1, 2, 3] });
  });

  it('marks the measurement unverified when the modified time differs', () => {
    expect(storedMeasurement(stored, 'A.stl', { size: 100, mtimeMs: 9 })).toMatchObject({ hash: 'abc', mtimeMs: 9, unverified: true });
  });

  it('looks up a file that an organized library renamed under its original name', () => {
    expect(storedMeasurement(stored, 'A (older version).stl', { size: 200, mtimeMs: 5 })).toMatchObject({ hash: 'def' });
    expect(storedMeasurement(stored, 'A (older version 2).stl', { size: 100, mtimeMs: 5 })).toMatchObject({ hash: 'abc' });
    expect(storedMeasurement(stored, 'A (older version).stl', { size: 300, mtimeMs: 5 })).toBeNull();
  });

  it('returns null for a size that is not stored, a name that is not stored, or two stored files with the same size', () => {
    expect(storedMeasurement(stored, 'A.stl', { size: 300, mtimeMs: 5 })).toBeNull();
    expect(storedMeasurement(stored, 'C.stl', { size: 100, mtimeMs: 5 })).toBeNull();
    expect(storedMeasurement(stored, '__proto__', { size: 100, mtimeMs: 5 })).toBeNull();
    expect(storedMeasurement(stored, 'B.stl', { size: 100, mtimeMs: 5 })).toBeNull();
    expect(storedMeasurement(null, 'A.stl', { size: 100, mtimeMs: 5 })).toBeNull();
  });
});

describe('findSourceStls', () => {
  it('leaves out the classic grid blocks that the build makes', () => {
    mkdirSync(join(root, 'sets', 'cd', 'stl-classic'), { recursive: true });
    mkdirSync(join(root, 'sets', 'cd', 'stl'), { recursive: true });
    writeFileSync(join(root, 'sets', 'cd', 'stl', 'CD-001-NL-Ground.stl'), 'solid');
    writeFileSync(join(root, 'sets', 'cd', 'stl-classic', 'CD-001-NL-Ground (classic grid).stl'), 'solid');
    writeFileSync(join(root, 'sets', 'cd', 'stl', 'CD-002-NL-Wall (Classic Grid).STL'), 'solid');
    writeFileSync(join(root, 'notes.txt'), 'text');
    expect(findSourceStls(root)).toEqual([join(root, 'sets', 'cd', 'stl', 'CD-001-NL-Ground.stl')]);
  });
});

describe('storedClassicResults', () => {
  const classic = { ok: true, bytes: 9, triangles: 1, size: [105, 105, 18], across: 3, deep: 3 };
  const stored = { classicMethod: METHOD_VERSION, files: { 'CD-001.stl': [{ hash: 'h1', classic }, { hash: 'h2' }] } };

  it('maps source hashes to results made with the current method', () => {
    expect(storedClassicResults(stored)).toEqual(new Map([['h1', classic]]));
  });

  it('ignores results made with another method', () => {
    expect(storedClassicResults({ ...stored, classicMethod: METHOD_VERSION - 1 }).size).toBe(0);
    expect(storedClassicResults(null).size).toBe(0);
  });
});

describe('planClassicGrid', () => {
  const xl = (name, hash) => ({ hash, path: `/stls/${name}`, libraryName: name, libraryPath: `sets/cd-colossal-dungeon/stl/${name}`, parsed: { set: 'CD' } });
  const standard = { hash: 'mt', path: '/stls/MT1-001-Ground.stl', libraryName: 'MT1-001-Ground.stl', libraryPath: 'sets/mt1/stl/MT1-001-Ground.stl', parsed: { set: 'MT1' } };
  const okResult = { ok: true, bytes: 9, triangles: 1, size: [105, 105, 18], across: 3, deep: 3 };
  const outputOf = (name) => `sets/cd-colossal-dungeon/stl-classic/${name.replace('.stl', ' (classic grid).stl')}`;

  it('lists stored results without files and converts unknown blocks', () => {
    const files = [xl('CD-001-A.stl', 'known'), xl('CD-002-B.stl', 'failed'), xl('CD-003-C.stl', 'new'), standard];
    const storedResults = new Map([['known', okResult], ['failed', { ok: false, reason: 'too thin' }]]);
    const { results, jobs } = planClassicGrid(files, root, { storedResults });
    expect(results.get(files[0].libraryPath)).toEqual({ ...okResult, file: outputOf('CD-001-A.stl') });
    expect(results.get(files[1].libraryPath)).toEqual({ ok: false, reason: 'too thin', file: outputOf('CD-002-B.stl') });
    expect(results.has(standard.libraryPath)).toBe(false);
    expect(jobs.map((job) => job.file.libraryName)).toEqual(['CD-003-C.stl']);
    expect(jobs[0]).toMatchObject({ sourcePath: '/stls/CD-003-C.stl', outputPath: join(root, outputOf('CD-003-C.stl')) });
  });

  it('with copy, converts a known block whose file is missing', () => {
    const files = [xl('CD-001-A.stl', 'known'), xl('CD-002-B.stl', 'failed')];
    const storedResults = new Map([['known', okResult], ['failed', { ok: false, reason: 'too thin' }]]);
    const { results, jobs } = planClassicGrid(files, root, { copy: true, storedResults });
    expect(results.size).toBe(2);
    expect(jobs.map((job) => job.file.libraryName)).toEqual(['CD-001-A.stl']);

    mkdirSync(join(root, 'sets/cd-colossal-dungeon/stl-classic'), { recursive: true });
    writeFileSync(join(root, outputOf('CD-001-A.stl')), 'solid');
    expect(planClassicGrid(files, root, { copy: true, storedResults }).jobs).toEqual([]);
  });

  it('prefers the library cache when its hash and method match', () => {
    const file = xl('CD-001-A.stl', 'h');
    const cached = { hash: 'h', method: METHOD_VERSION, ok: false, reason: 'cached reason' };
    expect(planClassicGrid([file], root, { cache: { [file.libraryPath]: cached }, storedResults: new Map([['h', okResult]]) }).results.get(file.libraryPath)).toMatchObject({ ok: false, reason: 'cached reason' });
    const stale = { ...cached, hash: 'old' };
    expect(planClassicGrid([file], root, { cache: { [file.libraryPath]: stale } }).jobs).toHaveLength(1);
  });
});

describe('buildLibrary with stored measurements', () => {
  it('lists only the files the source folder has, uses stored measurements first, and fixes one that differs', async () => {
    const source = join(root, 'stls');
    const library = join(root, 'library');
    mkdirSync(join(source, 'Medieval Town'), { recursive: true });
    const ground = stl(35, 35, 10);
    const wall = stl(35, 10, 50);
    writeFileSync(join(source, 'Medieval Town', 'MT1-001-Ground.stl'), ground);
    writeFileSync(join(source, 'Medieval Town', 'MT1-002-Wall.stl'), wall);
    const groundStat = statSync(join(source, 'Medieval Town', 'MT1-001-Ground.stl'));

    // The stored ground has the same name and size but another hash and other measurements,
    // as a seller's changed file with the same triangle count would. The wall has no stored
    // measurement. MT1-003 and the CD block are in the stored data but not in the source folder.
    const stored = {
      classicMethod: METHOD_VERSION,
      files: {
        'MT1-001-Ground.stl': [{ bytes: groundStat.size, mtimeMs: 1, hash: 'stored-hash', triangles: 1, size: [70, 70, 99] }],
        'MT1-003-Door.stl': [{ bytes: 10, mtimeMs: 1, hash: 'door', triangles: 1, size: [35, 35, 50] }],
        'CD-001-NL-Ground.stl': [{ bytes: 10, mtimeMs: 1, hash: 'cd', triangles: 1, size: [105, 105, 18], classic: { ok: true, bytes: 1, triangles: 1, size: [105, 105, 18], across: 3, deep: 3 } }]
      }
    };

    const lines = [];
    vi.spyOn(console, 'log').mockImplementation((line) => lines.push(line));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await buildLibrary({ source, library, stored, positionsDir: join(root, 'no-positions') });

    expect(lines).toContain('  read 1 files that have no stored measurement');
    expect(lines).toContain('  MT1-001-Ground.stl differs from its stored measurement');
    // The catalog is written from the stored measurement, then again after the check.
    expect(lines.filter((line) => line?.startsWith?.('Wrote catalog.json'))).toHaveLength(2);

    const catalog = JSON.parse(readFileSync(join(library, 'catalog.json'), 'utf8'));
    expect(catalog.models.map((model) => model.name).sort()).toEqual(['Ground', 'Wall']);
    expect(catalog.sets.map((set) => set.code)).toEqual(['MT1']);
    expect(catalog.alternateSets).toEqual([]);
    // After the check, the ground has its real measurements.
    expect(catalog.models.find((model) => model.name === 'Ground').size).toEqual([35, 35, 10]);

    const cache = JSON.parse(readFileSync(join(library, '.cache', 'measurements.json'), 'utf8'));
    expect(Object.values(cache).every((entry) => !entry.unverified)).toBe(true);
    expect(cache[join('Medieval Town', 'MT1-001-Ground.stl')].hash).toBe(sha1(ground));

    expect(JSON.parse(readFileSync(join(library, ON_DEMAND_FILE), 'utf8'))).toEqual({ pictures: {}, classic: {} });
  });

  it('writes the catalog once when every stored measurement is verified by its modified time', async () => {
    const source = join(root, 'stls');
    const library = join(root, 'library');
    mkdirSync(source);
    writeFileSync(join(source, 'MT1-001-Ground.stl'), stl(35, 35, 10));
    const stat = statSync(join(source, 'MT1-001-Ground.stl'));
    const stored = { classicMethod: METHOD_VERSION, files: { 'MT1-001-Ground.stl': [{ bytes: stat.size, mtimeMs: stat.mtimeMs, hash: 'h', triangles: 1, size: [70, 35, 20] }] } };
    const lines = [];
    vi.spyOn(console, 'log').mockImplementation((line) => lines.push(line));
    await buildLibrary({ source, library, stored, positionsDir: join(root, 'no-positions') });
    expect(lines.filter((line) => line?.startsWith?.('Wrote catalog.json'))).toHaveLength(1);
    expect(lines.some((line) => /read \d+ files/.test(line ?? ''))).toBe(false);
    // The stored measurement is used as is.
    expect(JSON.parse(readFileSync(join(library, 'catalog.json'), 'utf8')).models[0]).toMatchObject({ size: [70, 35, 20], footprint: '1x2' });
  });
});
