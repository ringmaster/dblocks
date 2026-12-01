import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLibraryResolver, FILE_MAP_NAME } from './library-files.js';

let root;
let library;
let source;
let resolveFile;

const writeMap = (map) => writeFileSync(join(library, FILE_MAP_NAME), typeof map === 'string' ? map : JSON.stringify(map));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dblocks-files-'));
  library = join(root, 'library');
  source = join(root, 'stls');
  mkdirSync(library);
  mkdirSync(source);
  resolveFile = createLibraryResolver();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('createLibraryResolver security', () => {
  it('refuses paths that leave the library folder', () => {
    for (const path of ['../secret.txt', '../../etc/passwd', '/etc/passwd', '']) {
      expect(resolveFile(library, path)).toBeNull();
    }
  });

  it('refuses map entries that leave the source folder', () => {
    writeMap({ source, files: { 'a.stl': '../outside.stl', 'b.stl': '/etc/passwd', 'c.stl': '' } });
    expect(resolveFile(library, 'a.stl')).toBeNull();
    expect(resolveFile(library, 'b.stl')).toBeNull();
    expect(resolveFile(library, 'c.stl')).toBeNull();
  });

  it('does not serve the file map itself', () => {
    writeMap({ source, files: {} });
    expect(resolveFile(library, FILE_MAP_NAME)).toBeNull();
  });

  it('does not serve the caches, which name folders on this computer', () => {
    for (const path of ['.cache/on-demand.json', '.cache/measurements.json', '.cache/../.cache/classic-grid.json']) {
      expect(resolveFile(library, path)).toBeNull();
    }
  });

  it('ignores inherited keys such as constructor', () => {
    writeMap({ source, files: {} });
    expect(resolveFile(library, 'constructor')).toBe(join(library, 'constructor'));
    expect(resolveFile(library, '__proto__')).toBe(join(library, '__proto__'));
  });
});

describe('createLibraryResolver', () => {
  it('serves library files when there is no map', () => {
    expect(resolveFile(library, 'sets/mt1/images/012.jpg')).toBe(join(library, 'sets', 'mt1', 'images', '012.jpg'));
  });

  it('serves mapped files from the source folder, and other files from the library', () => {
    writeMap({ source, files: { 'sets/mt1/stl/MT1-012.stl': '01-Grounds/MT1-012.stl' } });
    expect(resolveFile(library, 'sets/mt1/stl/MT1-012.stl')).toBe(join(source, '01-Grounds', 'MT1-012.stl'));
    expect(resolveFile(library, 'catalog.json')).toBe(join(library, 'catalog.json'));
  });

  it('falls back to the library folder when the map is not valid', () => {
    for (const map of ['{', JSON.stringify({ files: {} }), JSON.stringify({ source, files: null })]) {
      writeMap(map);
      resolveFile = createLibraryResolver();
      expect(resolveFile(library, 'x.stl')).toBe(join(library, 'x.stl'));
    }
  });

  it('reads the map again after it changes', () => {
    writeMap({ source, files: { 'x.stl': 'old.stl' } });
    expect(resolveFile(library, 'x.stl')).toBe(join(source, 'old.stl'));
    writeMap({ source, files: { 'x.stl': 'newer-name.stl' } });
    const later = new Date(Date.now() + 5000);
    utimesSync(join(library, FILE_MAP_NAME), later, later);
    expect(resolveFile(library, 'x.stl')).toBe(join(source, 'newer-name.stl'));
  });
});
