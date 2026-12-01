// Finds the file on disk for a path inside the library, such as
// "sets/mt1-medieval-town-1/stl/MT1-012-NL-Path Angle.stl".
//
// A library built without copies (see build-library.js) has files.json, which
// maps the library paths of STL files and PDFs to files in the source folder:
//   { "source": "<absolute source folder>", "files": { "<library path>": "<path relative to source>" } }
// Every other path, such as a picture or a classic grid STL, is a file in the library folder.

import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

export const FILE_MAP_NAME = 'files.json';

// True when `path` is inside `folder`, and not the folder itself.
function isInside(path, folder) {
  const fromFolder = relative(folder, path);
  return fromFolder !== '' && !fromFolder.startsWith('..') && !isAbsolute(fromFolder);
}

// Returns resolveLibraryFile(libraryDir, libraryPath), which gives the absolute
// file to serve, or null when the path is outside the library or the source
// folder. The file map is read again only when it changes on disk.
export function createLibraryResolver() {
  let cached = { key: null, map: null };

  function loadMap(libraryDir) {
    const mapPath = resolve(libraryDir, FILE_MAP_NAME);
    let stat;
    try {
      stat = statSync(mapPath);
    } catch {
      return null;
    }
    const key = `${mapPath}|${stat.mtimeMs}|${stat.size}`;
    if (cached.key !== key) {
      let map = null;
      try {
        map = JSON.parse(readFileSync(mapPath, 'utf8'));
        if (typeof map?.source !== 'string' || typeof map.files !== 'object' || map.files === null) map = null;
      } catch {
        map = null;
      }
      cached = { key, map };
    }
    return cached.map;
  }

  return function resolveLibraryFile(libraryDir, libraryPath) {
    const map = loadMap(libraryDir);
    if (map && Object.hasOwn(map.files, libraryPath) && typeof map.files[libraryPath] === 'string') {
      const file = resolve(map.source, map.files[libraryPath]);
      return isInside(file, map.source) ? file : null;
    }
    const file = resolve(libraryDir, libraryPath);
    // The map and the caches name folders on this computer, so they are not served.
    if (!isInside(file, libraryDir) || file === resolve(libraryDir, FILE_MAP_NAME) || isInside(file, resolve(libraryDir, '.cache'))) return null;
    return file;
  };
}
