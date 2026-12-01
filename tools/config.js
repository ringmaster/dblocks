// Reads dblocks.config.json from the project folder.
//
// The file is not in git. The setup form in the page writes it (see local-api.js),
// or you can copy dblocks.config.example.json and edit it.
// Every setting has a default except stlFolder, which only the commands that
// build the library need. A relative folder is relative to the project folder.
//
//   stlFolder      the folder that holds the downloaded STL files and PDFs; only read
//   organize       true to copy the STL files and PDFs into the library folder (default: false);
//                  false serves them from stlFolder through a file map
//   libraryFolder  where the library is built and served from (default: library)
//   host           the address that `npm start` serves on (default: 127.0.0.1)
//   port           the port that `npm start` serves on (default: 8080)
//   deployFolder   the site folder that `npm run deploy` copies the page to (optional)

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const projectDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const CONFIG_NAME = 'dblocks.config.json';

const DEFAULTS = { stlFolder: null, organize: false, libraryFolder: 'library', host: '127.0.0.1', port: 8080, deployFolder: null };

// Returns the settings with defaults filled in and folders made absolute.
// A missing file gives the defaults. A file that is not valid JSON, or has a
// setting of the wrong type, throws an Error that names the problem.
export function loadConfig(path = join(projectDir, CONFIG_NAME)) {
  let settings = {};
  if (existsSync(path)) {
    try {
      settings = JSON.parse(readFileSync(path, 'utf8'));
    } catch (error) {
      throw new Error(`${path} is not valid JSON: ${error.message}`);
    }
    if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) {
      throw new Error(`${path} must hold one JSON object, such as {"stlFolder": "..."}.`);
    }
  }

  const config = { ...DEFAULTS, ...settings, found: existsSync(path), path };
  for (const key of ['stlFolder', 'libraryFolder', 'host', 'deployFolder']) {
    if (config[key] !== null && (typeof config[key] !== 'string' || config[key] === '')) {
      throw new Error(`In ${path}, "${key}" must be text.`);
    }
  }
  if (typeof config.organize !== 'boolean') {
    throw new Error(`In ${path}, "organize" must be true or false.`);
  }
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    throw new Error(`In ${path}, "port" must be a whole number from 1 to 65535.`);
  }

  const base = dirname(path);
  for (const key of ['stlFolder', 'libraryFolder', 'deployFolder']) {
    if (config[key] !== null) config[key] = resolve(base, config[key]);
  }
  return config;
}

// Throws an Error that says what to do when stlFolder is not set or is not a folder.
export function checkStlFolder(config) {
  if (!config.found) {
    throw new Error(`No ${CONFIG_NAME} found. Copy dblocks.config.example.json to ${CONFIG_NAME} and set "stlFolder" to the folder that holds your STL files.`);
  }
  if (!config.stlFolder) {
    throw new Error(`Set "stlFolder" in ${config.path} to the folder that holds your STL files.`);
  }
  if (!existsSync(config.stlFolder) || !statSync(config.stlFolder).isDirectory()) {
    throw new Error(`The STL folder in ${config.path} is not a folder: ${config.stlFolder}`);
  }
}

// An example of a full path to the STL folder on this kind of computer, for the setup form.
export function pathExample(platform = process.platform) {
  if (platform === 'win32') return 'C:\\Users\\you\\Downloads\\Dungeon Blocks';
  if (platform === 'darwin') return '/Users/you/Downloads/Dungeon Blocks';
  return '/home/you/Downloads/Dungeon Blocks';
}

// Checks the settings that the setup form sends: { stlFolder, organize, libraryFolder }.
// Without `organize`, the library folder is always "library" in the project
// folder, because it then holds only the catalog, the pictures and the
// converted XL blocks. With `organize`, the library folder must be given.
// Spaces and quotes around a folder are removed, because Windows Explorer's
// "Copy as path" adds quotes. `~` at the start of a folder means the home folder. A relative library folder
// is relative to the project folder; the STL folder must be a full path.
// Returns { values, errors }: values holds absolute folders, and errors maps
// each bad setting to a message. The values are usable only when errors is empty.
export function validateSettings(input, { home = homedir(), base = projectDir, platform = process.platform } = {}) {
  const errors = {};
  const expand = (text) => (text === '~' ? home : /^~[\\/]/.test(text) ? join(home, text.slice(2)) : text);
  const text = (value) => (typeof value === 'string' ? value.trim().replace(/^(["'])(.*)\1$/, '$2').trim() : '');

  let stlFolder = expand(text(input?.stlFolder));
  if (!stlFolder) errors.stlFolder = 'Enter the folder that holds your STL files.';
  else if (!isAbsolute(stlFolder)) errors.stlFolder = `Enter the full path, such as ${pathExample(platform)}.`;
  else if (!isFolder(stlFolder)) errors.stlFolder = 'This folder does not exist.';
  else if (!containsStl(stlFolder)) errors.stlFolder = 'This folder and its subfolders have no STL files.';

  const organize = input?.organize === true;
  const libraryText = organize ? expand(text(input?.libraryFolder)) : DEFAULTS.libraryFolder;
  const libraryFolder = libraryText ? resolve(base, libraryText) : null;
  if (!libraryFolder) {
    errors.libraryFolder = 'Enter the folder for the organized copies.';
  } else if (!errors.stlFolder && (isInside(libraryFolder, stlFolder) || isInside(stlFolder, libraryFolder))) {
    errors.libraryFolder = 'The library folder cannot be inside the STL folder, or hold it.';
  } else if (existsSync(libraryFolder) && !isFolder(libraryFolder)) {
    errors.libraryFolder = 'This is a file, not a folder.';
  } else if (isFolder(libraryFolder) && !isLibraryOrEmpty(libraryFolder)) {
    errors.libraryFolder = 'This folder holds other files. Choose an empty folder, a new one, or an existing library.';
  }

  if (errors.stlFolder) stlFolder = null;
  return { values: { stlFolder, organize, libraryFolder }, errors };
}

// Writes the settings into the config file and keeps its other settings.
// A config file that is not valid JSON is replaced.
export function saveSettings(values, path = join(projectDir, CONFIG_NAME)) {
  let current = {};
  try {
    current = JSON.parse(readFileSync(path, 'utf8'));
    if (current === null || typeof current !== 'object' || Array.isArray(current)) current = {};
  } catch {
    current = {};
  }
  const { stlFolder, organize, libraryFolder } = values;
  writeFileSync(path, JSON.stringify({ ...current, stlFolder, organize, libraryFolder }, null, 2) + '\n');
}

function isFolder(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

// True when `path` is `folder` or is somewhere inside it.
function isInside(path, folder) {
  const fromFolder = relative(folder, path);
  return fromFolder === '' || (!fromFolder.startsWith('..') && !isAbsolute(fromFolder));
}

// Stops at the first STL file, so a large folder is not read in full.
function containsStl(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  if (entries.some((entry) => entry.isFile() && /\.stl$/i.test(entry.name))) return true;
  return entries.some((entry) => entry.isDirectory() && containsStl(join(dir, entry.name)));
}

// The library builder writes into this folder, so it must not hold anything else.
function isLibraryOrEmpty(dir) {
  const names = readdirSync(dir).filter((name) => name !== '.DS_Store');
  return names.length === 0 || names.includes('catalog.json') || names.includes('.cache');
}
