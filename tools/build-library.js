// Builds the organized model library and its catalog from the unsorted download folder.
//
// Usage:
//   node tools/build-library.js [--source "<download folder>"] [--library "<library folder>"] [--copy | --no-copy] [--pictures] [--dry-run]
//
// --source and --library default to stlFolder and libraryFolder in dblocks.config.json.
// --copy and --no-copy default to "organize" in dblocks.config.json, which defaults to false.
// The source folder is only read. Nothing in it is changed, moved or deleted.
//
// With --copy, the STL files and set PDFs are copied into the library, so any
// static web server can serve it. With --no-copy, the library gets files.json
// instead, which maps each library path to its file in the source folder; only
// the `npm start` and `npm run dev` servers can read it (see library-files.js).
//
// Result inside --library:
//   catalog.json                      everything the web page needs to list and search models
//   files.json                        without --copy: library paths of STL files and PDFs, mapped to the source folder
//   sets/<set slug>/stl/*.stl         with --copy: the set's STL files
//   sets/<set slug>/images/*.jpg      one picture per model, cut from the set's PDF
//   sets/<set slug>/<set PDF>.pdf     with --copy: a copy of the set's "All blocks" PDF
//   sets/<alternate slug>/...         the same, for alternate sets such as HG2
//   sets/<set slug>/stl-classic/*.stl XL blocks converted for the classic grid (see regrid.js)
//   sets/basics/stl/*.stl             grids, borders, keys and adaptors
//   .cache/measurements.json          STL sizes and hashes, so later runs skip unchanged files
//   .cache/classic-grid.json          conversion results, so later runs skip unchanged blocks
//   .cache/on-demand.json             the pictures and classic grid blocks the server can make (see on-demand.js)
//
// The catalog is written first, then again after each slow step (see buildLibrary).
// Measurements, picture positions and classic grid results stored in
// tools/stored/ let the first catalog appear without reading the STL files.
//
// Pictures are listed from a set's thumbs.json when it has one. Pass --pictures
// to make them again for every set. A set PDF that matches its stored picture
// positions is cut on any system (see pdf-pictures.js): during the build with
// --copy, otherwise by the server when the page asks (see on-demand.js). Any
// other set PDF needs macOS and Swift. Without them, its models get a drawn box.
// Pass --dry-run to write the catalog and pictures without copying STL or PDF files
// or converting XL blocks. Conversions from earlier runs are still listed.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  attachAlternates,
  footprintFor,
  heightFor,
  HEIGHTS,
  isAlternateSet,
  matchPictures,
  parseFileName,
  PURPOSES,
  purposesFor,
  setForCode,
  slugify,
  stlStats,
  tagsFor
} from './catalog-lib.js';
import { checkStlFolder, loadConfig } from './config.js';
import { FILE_MAP_NAME } from './library-files.js';
import { checkPdf, loadPositions, pictureRecords, picturesFromPositions, positionsPath, writeFileAtomic } from './pdf-pictures.js';
import { ON_DEMAND_FILE } from './on-demand.js';
import { convertBlocks } from './regrid-pool.js';
import { METHOD_VERSION } from './regrid.js';
import { ALTERNATE_SETS, BASICS, CLASSIC_GRID, SETS } from './sets.js';

const toolsDir = dirname(fileURLToPath(import.meta.url));
export const STORED_MEASUREMENTS = join(toolsDir, 'stored', 'measurements.json');

// Reads the command line. --source and --library fall back to the config file.
// Throws an Error that says what to do when the source folder is not usable.
export function parseArgs(argv, config = loadConfig()) {
  const args = { pictures: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--source') args.source = argv[++i];
    else if (argv[i] === '--copy') args.copy = true;
    else if (argv[i] === '--no-copy') args.copy = false;
    else if (argv[i] === '--library') args.library = argv[++i];
    else if (argv[i] === '--pictures') args.pictures = true;
    else if (argv[i] === '--dry-run') args.dryRun = true;
  }
  if (args.source) {
    if (!existsSync(args.source) || !statSync(args.source).isDirectory()) throw new Error(`The source folder is not a folder: ${args.source}`);
  } else {
    checkStlFolder(config);
    args.source = config.stlFolder;
  }
  args.library ??= config.libraryFolder;
  args.copy ??= config.organize === true;
  return args;
}

// Lists every file in `dir` and its subfolders whose name matches `pattern`.
export function findFiles(dir, pattern) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...findFiles(path, pattern));
    else if (entry.isFile() && pattern.test(entry.name)) found.push(path);
  }
  return found;
}

// Lists the STL files in the source folder. Files that the build itself makes,
// such as "<name> (classic grid).stl", are left out, so a library folder can
// be used as the source folder.
export function findSourceStls(source) {
  const made = `${CLASSIC_GRID.suffix}.stl`.toLowerCase();
  return findFiles(source, /\.stl$/i).filter((path) => !basename(path).toLowerCase().endsWith(made));
}

// Finds each set's PDF among `pdfPaths`. The path in sets.js is tried first;
// otherwise any PDF with the same file name counts, so the download folder
// can be laid out in any way. Returns a map from set code to PDF path.
export function findSetPdfs(sets, source, pdfPaths) {
  const found = new Map();
  for (const set of sets) {
    if (!set.pdf) continue;
    const exact = join(source, set.pdf);
    const path = pdfPaths.includes(exact) ? exact : pdfPaths.find((candidate) => basename(candidate) === basename(set.pdf));
    if (path) found.set(set.code, path);
  }
  return found;
}

// Reads the stored measurements (see write-stored-data.js), or returns null.
export function loadStoredMeasurements(path = STORED_MEASUREMENTS) {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
}

// The stored measurement for a file, when exactly one stored file has the same
// name and size. Returns a cache entry, marked `unverified` unless the
// modified time also matches. Returns null otherwise.
// A file that an organized library renamed, such as "<name> (older version).stl",
// is looked up under its original name.
export function storedMeasurement(stored, fileName, stat) {
  const storedFiles = stored?.files ?? {};
  const originalName = fileName.replace(/ \(older version(?: \d+)?\)(\.stl)$/i, '$1');
  const name = Object.hasOwn(storedFiles, fileName) ? fileName : originalName;
  const candidates = (Object.hasOwn(storedFiles, name) ? storedFiles[name] : []).filter((candidate) => candidate.bytes === stat.size);
  if (candidates.length !== 1) return null;
  const [known] = candidates;
  const entry = { bytes: stat.size, mtimeMs: stat.mtimeMs, hash: known.hash, triangles: known.triangles, size: known.size };
  if (known.mtimeMs !== stat.mtimeMs) entry.unverified = true;
  return entry;
}

// Reads an STL and returns its cache entry.
function measureFile(path, stat) {
  const buffer = readFileSync(path);
  return { bytes: stat.size, mtimeMs: stat.mtimeMs, hash: createHash('sha1').update(buffer).digest('hex'), ...stlStats(buffer) };
}

// Gets every STL's hash, triangle count and size. Results are cached by path,
// file size and modified time. A file that matches a stored measurement is not
// read; verifyMeasurements checks it later.
function measureAll(source, files, cachePath, stored) {
  const cache = existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, 'utf8')) : {};
  const measured = [];
  let read = 0;
  console.log(`  found ${files.length} STL files`);
  for (const [index, path] of files.entries()) {
    if ((index + 1) % 250 === 0) console.log(`  looked up ${index + 1} of ${files.length}`);
    const stat = statSync(path);
    const key = relative(source, path);
    let entry = cache[key];
    if (!entry || entry.bytes !== stat.size || entry.mtimeMs !== stat.mtimeMs) {
      entry = storedMeasurement(stored, basename(path), stat);
      if (!entry) {
        entry = measureFile(path, stat);
        read++;
        if (read % 25 === 0) console.log(`  read ${read} files that have no stored measurement`);
      }
      cache[key] = entry;
    }
    measured.push({ path, relativePath: key, fileName: basename(path), ...entry });
  }
  mkdirSync(dirname(cachePath), { recursive: true });
  writeFileSync(cachePath, JSON.stringify(cache));
  if (read > 0) console.log(`  read ${read} files that have no stored measurement`);
  return measured;
}

// Reads each file whose measurement came from the stored measurements without
// a check, and fixes the cache when the file differs.
// Returns the number of files that differed.
function verifyMeasurements(source, cachePath) {
  const cache = JSON.parse(readFileSync(cachePath, 'utf8'));
  const keys = Object.keys(cache).filter((key) => cache[key].unverified);
  if (keys.length === 0) return 0;
  console.log(`Checking ${keys.length} files against the stored measurements`);
  let differed = 0;
  for (const [index, key] of keys.entries()) {
    const path = join(source, key);
    if (!existsSync(path)) {
      delete cache[key];
      continue;
    }
    const entry = measureFile(path, statSync(path));
    if (entry.hash !== cache[key].hash) {
      differed++;
      console.log(`  ${basename(path)} differs from its stored measurement`);
    }
    cache[key] = entry;
    if ((index + 1) % 100 === 0) {
      console.log(`  checked ${index + 1} of ${keys.length}`);
      writeFileSync(cachePath, JSON.stringify(cache));
    }
  }
  writeFileSync(cachePath, JSON.stringify(cache));
  console.log(`  ${differed} files differed`);
  return differed;
}

// Drops byte-identical copies, and renames older copies that share a file
// name with a newer, different file. Returns one entry per distinct model.
//
// When a regular set file and an alternate set file are byte-identical, the
// regular set keeps it. So an HG2 block that matches its HG block is dropped,
// and only the HG2 blocks that differ become alternates.
export function resolveDuplicates(measured) {
  const alternateLast = (file) => (isAlternateSet(parseFileName(file.fileName).set) ? 1 : 0);
  const ordered = [...measured].sort((a, b) => alternateLast(a) - alternateLast(b));
  const byHash = new Map();
  for (const file of ordered) {
    if (!byHash.has(file.hash)) byHash.set(file.hash, file);
  }
  const unique = [...byHash.values()];

  const byName = new Map();
  for (const file of unique) {
    if (!byName.has(file.fileName)) byName.set(file.fileName, []);
    byName.get(file.fileName).push(file);
  }
  for (const group of byName.values()) {
    group.sort((a, b) => b.mtimeMs - a.mtimeMs);
    group.forEach((file, index) => {
      file.libraryName = file.fileName;
      file.variant = null;
      if (index > 0) {
        const suffix = index === 1 ? 'older version' : `older version ${index}`;
        file.libraryName = file.fileName.replace(/\.stl$/i, ` (${suffix}).stl`);
        file.variant = suffix;
      }
    });
  }
  return unique;
}

// The file map that a library without copies uses: { source, files }, where
// files maps each library path to its path relative to the source folder.
// `files` holds { libraryPath, path } and `pdfs` holds { libraryPath, path },
// with `path` absolute. Paths in the map always use forward slashes.
export function fileMapFor(source, files, pdfs) {
  const map = {};
  for (const { libraryPath, path } of [...files, ...pdfs]) map[libraryPath] = relative(source, path).split(sep).join('/');
  return { source, files: map };
}

function copyIfChanged(from, to) {
  if (existsSync(to) && statSync(to).size === statSync(from).size) return false;
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
  return true;
}

// The picture extractor uses macOS Vision, so it runs only on macOS with Swift installed.
function canExtractPictures() {
  if (process.platform !== 'darwin') return false;
  try {
    execFileSync('swift', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

// Lists the pictures of each set that has a PDF, without cutting any.
//
// - A set whose images folder has a thumbs.json keeps those pictures, unless `force`.
// - A set whose PDF matches its stored picture positions (tools/stored/pictures/)
//   lists the pictures from the positions. With `copy`, they are cut later in
//   the build; otherwise the server cuts each one when the page asks for it
//   (see on-demand.js).
// - Any other set needs the Swift picture extractor, which needs macOS.
//
// Returns { pictures, toCut, onDemand, needVision }:
//   pictures   { set, number, caption, section, file } with file relative to the library
//   toCut      the sets to cut from their positions
//   onDemand   { "<library path>": { pdfPath, positionsPath, page } } for on-demand.json
//   needVision the sets for the Swift picture extractor
export function listPictures(pdfFor, library, { force = false, positionsDir } = {}) {
  const result = { pictures: [], toCut: [], onDemand: {}, needVision: [] };
  for (const set of [...SETS, ...ALTERNATE_SETS].filter((candidate) => pdfFor.has(candidate.code))) {
    const imagesDir = join(library, 'sets', set.slug, 'images');
    const listPath = join(imagesDir, 'thumbs.json');
    let records = null;
    if (!force && existsSync(listPath)) {
      records = JSON.parse(readFileSync(listPath, 'utf8'));
    } else {
      const positions = loadPositions(set, positionsDir);
      const check = checkPdf(positions, readFileSync(pdfFor.get(set.code)));
      if (check.ok) {
        if (force) rmSync(imagesDir, { recursive: true, force: true });
        records = pictureRecords(positions);
        result.toCut.push(set);
        for (const record of records) {
          result.onDemand[`sets/${set.slug}/images/${record.file}`] = { pdfPath: pdfFor.get(set.code), positionsPath: positionsPath(set, positionsDir), page: record.page };
        }
      } else {
        console.log(`  ${set.code}: ${check.reason}`);
        result.needVision.push(set);
      }
    }
    for (const record of records ?? []) result.pictures.push({ ...record, set: set.code, file: `sets/${set.slug}/images/${record.file}` });
  }
  return result;
}

// Runs the Swift picture extractor for `sets`, when this system can.
// Returns true when it ran.
function runVision(sets, pdfFor, library) {
  if (!canExtractPictures()) {
    console.warn(`  finding the pictures for ${sets.map((set) => set.code).join(', ')} needs macOS with Swift (xcode-select --install); their models get a drawn box`);
    return false;
  }
  const pairs = sets.map((set) => `${set.slug}/images=${pdfFor.get(set.code)}`);
  console.log(`  finding pictures with text recognition for ${sets.map((set) => set.code).join(', ')}`);
  try {
    execFileSync('swift', [join(toolsDir, 'extract-pdf-thumbs.swift'), join(library, 'sets'), ...pairs], { stdio: 'inherit' });
    return true;
  } catch (error) {
    console.warn(`  picture extraction failed (exit status ${error.status ?? error.code}); models without a picture get a drawn box`);
    return false;
  }
}

// Where the library keeps a set's PDF: in the set folder, under the PDF's own file name.
function libraryPdfPath(set) {
  return `sets/${set.slug}/${basename(set.pdf)}`;
}

function sectionLabel(section) {
  if (!section) return null;
  return section.toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
}

// Where the library keeps the classic grid version of an XL block.
export function classicGridPath(file, set) {
  return `sets/${set.slug}/${CLASSIC_GRID.folder}/${file.libraryName.replace(/\.stl$/i, `${CLASSIC_GRID.suffix}.stl`)}`;
}

// The stored classic grid results by source file hash, when they were made with
// the current conversion method. Each is { ok: true, bytes, triangles, size,
// across, deep } or { ok: false, reason }.
export function storedClassicResults(stored) {
  const results = new Map();
  if (stored?.classicMethod !== METHOD_VERSION) return results;
  for (const entries of Object.values(stored.files)) {
    for (const entry of entries) if (entry.classic) results.set(entry.hash, entry.classic);
  }
  return results;
}

// Finds the classic grid result of each XL block, from an earlier run or the
// stored results, and lists the blocks that still need converting.
// Without `copy`, a block whose result is known need not have its file yet;
// the server converts it when the page asks for it (see on-demand.js).
// With `copy`, every converted file must be in the library, so a missing one is converted.
// Returns { results, jobs }: results maps a block's library path to
// { ok: true, file, bytes, triangles, size } or { ok: false, reason }.
export function planClassicGrid(files, library, { copy = false, storedResults = new Map(), cache = {} } = {}) {
  const results = new Map();
  const jobs = [];
  for (const file of files.filter((candidate) => setForCode(candidate.parsed.set).scale === 'xl')) {
    const outputFile = classicGridPath(file, setForCode(file.parsed.set));
    const cached = cache[file.libraryPath];
    const known = cached?.hash === file.hash && cached.method === METHOD_VERSION ? cached : storedResults.has(file.hash) ? { ...storedResults.get(file.hash), file: outputFile } : null;
    const needsFile = known?.ok && copy && !existsSync(join(library, outputFile));
    if (known) results.set(file.libraryPath, { ...known, file: outputFile });
    if (!known || needsFile) jobs.push({ file, outputFile, sourcePath: file.path, outputPath: join(library, outputFile) });
  }
  return { results, jobs };
}

function classicCachePath(library) {
  return join(library, '.cache', 'classic-grid.json');
}

function readClassicCache(library) {
  const path = classicCachePath(library);
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
}

// Converts the blocks in `jobs` (from planClassicGrid) and saves the results in the cache.
async function runConversions(jobs, library) {
  const cachePath = classicCachePath(library);
  const cache = readClassicCache(library);
  console.log(`Converting ${jobs.length} XL blocks for the classic grid`);
  const started = Date.now();
  await convertBlocks(jobs, {
    onDone: (job, result, done) => {
      // A crash may not happen again, for example when fewer blocks convert at once, so it is not saved.
      if (!result.crashed) cache[job.file.libraryPath] = { hash: job.file.hash, method: METHOD_VERSION, ...(result.ok ? { ...result, file: job.outputFile } : result) };
      if (!result.ok) console.warn(`  skipped ${job.file.libraryName}: ${result.reason}`);
      if (done % 25 === 0 || done === jobs.length) {
        console.log(`  converted ${done} of ${jobs.length} in ${Math.round((Date.now() - started) / 1000)} s`);
        // Saved as it goes, so an interrupted run keeps its finished blocks.
        mkdirSync(dirname(cachePath), { recursive: true });
        writeFileSync(cachePath, JSON.stringify(cache));
      }
    }
  });
}

// The classic grid version of a catalog entry, in the form of an alternate.
// It keeps the block's name, picture and tags. `codeSet` keeps the code on
// the card as the block's own code, such as "CD-013".
export function classicGridAlternate(entry, result) {
  const { alternates, ...block } = entry;
  return {
    ...block,
    id: `${entry.id}-classic-grid`,
    set: CLASSIC_GRID.code,
    codeSet: entry.set,
    of: CLASSIC_GRID.of,
    label: CLASSIC_GRID.label,
    file: result.file,
    bytes: result.bytes,
    triangles: result.triangles,
    size: result.size,
    height: heightFor(result.size[2])
  };
}

function measurementsPath(library) {
  return join(library, '.cache', 'measurements.json');
}

// Builds or updates the library in `library` from the STL files and PDFs in `source`.
// With `copy`, the STL files and PDFs are copied into the library; otherwise the
// library gets a file map that points at them in `source`.
//
// The catalog is written as soon as the files are listed, so the page can show
// it, and written again after each slow step that changes it:
//   1. Converting XL blocks whose classic grid result is not known yet.
//   2. Finding pictures with text recognition, for PDFs without stored positions.
//   3. With `copy`, cutting the pictures from the stored positions.
//   4. Reading the files whose measurements came from the stored measurements,
//      and fixing the catalog when one differs.
// Without `copy`, the server makes the missing pictures and classic grid blocks
// when the page asks for them (see on-demand.js).
export async function buildLibrary({ source, library, copy = false, pictures: forcePictures = false, dryRun = false, stored = loadStoredMeasurements(), positionsDir }) {
  mkdirSync(library, { recursive: true });
  const options = { source, library, copy, dryRun, stored, positionsDir, forcePictures: false };
  let work = await writeCatalog({ ...options, forcePictures });

  const convert = async () => {
    if (work.classicJobs.length === 0) return;
    if (dryRun) {
      console.log(`  dry run: ${work.classicJobs.length} XL blocks not converted`);
      return;
    }
    await runConversions(work.classicJobs, library);
    work = await writeCatalog(options);
  };

  await convert();
  if (work.needVision.length > 0 && runVision(work.needVision, work.pdfFor, library)) work = await writeCatalog(options);
  if (copy && !dryRun && work.toCut.length > 0) {
    console.log('Cutting pictures from the stored picture positions');
    for (const set of work.toCut) {
      const result = picturesFromPositions(loadPositions(set, positionsDir), work.pdfFor.get(set.code), join(library, 'sets', set.slug, 'images'));
      console.log(`  ${set.code}: ${result.ok ? `${result.count} pictures` : result.reason}`);
    }
    work = await writeCatalog(options);
  }
  if (verifyMeasurements(source, measurementsPath(library)) > 0) {
    work = await writeCatalog(options);
    await convert();
  }
  work.report();
}

// Writes catalog.json and on-demand.json from what is known now.
// Returns the slow work that is left: { toCut, needVision, classicJobs, pdfFor, report }.
async function writeCatalog({ source, library, copy, dryRun, stored, positionsDir, forcePictures }) {
  console.log('Measuring STL files');
  const measured = measureAll(source, findSourceStls(source), measurementsPath(library), stored);
  const files = resolveDuplicates(measured);
  console.log(`  ${measured.length} files, ${files.length} distinct models`);

  console.log(copy ? 'Copying STL files' : 'Listing STL files');
  let copied = 0;
  for (const file of files) {
    file.parsed = parseFileName(file.fileName);
    const set = setForCode(file.parsed.set);
    file.libraryPath = `sets/${set.slug}/stl/${file.libraryName}`;
    if (copy && !dryRun && copyIfChanged(file.path, join(library, file.libraryPath))) {
      copied++;
      if (copied % 50 === 0) console.log(`  copied ${copied}`);
    }
  }
  if (copy) console.log(`  copied ${copied} new or changed files`);

  console.log(copy ? 'Copying PDFs' : 'Listing PDFs');
  const pdfFor = findSetPdfs([...SETS, ...ALTERNATE_SETS], source, findFiles(source, /\.pdf$/i));
  const pdfs = [...SETS, ...ALTERNATE_SETS].filter((set) => pdfFor.has(set.code)).map((set) => ({ libraryPath: libraryPdfPath(set), path: pdfFor.get(set.code) }));
  for (const pdf of pdfs) {
    if (copy && !dryRun) copyIfChanged(pdf.path, join(library, pdf.libraryPath));
  }
  console.log(`  found ${pdfFor.size} set PDFs`);

  // A library without copies serves the files from the source folder through the map.
  // A library with copies must not keep an old map, which would win over the copies.
  const mapPath = join(library, FILE_MAP_NAME);
  if (copy) rmSync(mapPath, { force: true });
  else writeFileAtomic(mapPath, JSON.stringify(fileMapFor(source, files, pdfs)));
  const hasPdf = (set) => (copy ? existsSync(join(library, libraryPdfPath(set))) : pdfFor.has(set.code));

  console.log('Listing pictures');
  const listed = listPictures(pdfFor, library, { force: forcePictures, positionsDir });
  const pictures = listed.pictures;
  const models = files.map((file) => ({
    key: file.libraryPath,
    set: file.parsed.set,
    number: file.parsed.number,
    name: file.parsed.name
  }));
  const pictureFor = matchPictures(models, pictures);
  const sectionFor = new Map(pictures.map((picture) => [picture.file, sectionLabel(picture.section)]));

  const usedIds = new Set();
  const entryFor = (file) => {
    const { set: setCode, number, noLock, name } = file.parsed;
    const picture = pictureFor.get(file.libraryPath) ?? null;
    const section = picture ? sectionFor.get(picture) : null;
    let id = slugify(`${setCode}-${number ?? ''}-${name}${file.variant ? `-${file.variant}` : ''}`);
    while (usedIds.has(id)) id += '-x';
    usedIds.add(id);
    const scale = setForCode(setCode).scale === 'xl' || /\bXL\b/.test(name) ? 'xl' : 'standard';
    return {
      id,
      set: setCode,
      number,
      name,
      variant: file.variant,
      noLock,
      scale,
      section,
      file: file.libraryPath,
      bytes: file.bytes,
      triangles: file.triangles,
      size: file.size,
      height: heightFor(file.size[2]),
      footprint: footprintFor(file.size[0], file.size[1]),
      purposes: purposesFor(name, section ?? '', setCode),
      tags: tagsFor(name),
      picture
    };
  };

  const entries = files.filter((file) => !isAlternateSet(file.parsed.set)).map((file) => ({ ...entryFor(file), alternates: [] }));
  const alternates = files
    .filter((file) => isAlternateSet(file.parsed.set))
    .map((file) => {
      const alternateSet = setForCode(file.parsed.set);
      return { ...entryFor(file), of: alternateSet.of, label: alternateSet.label };
    });
  // An alternate without a matching block is listed on its own, in the set it belongs to.
  for (const alternate of attachAlternates(entries, alternates)) {
    console.warn(`  ${alternate.file} has no block to replace, so it is listed on its own`);
    const { of, label, ...entry } = alternate;
    entries.push({ ...entry, set: of, variant: label, alternates: [] });
  }

  const { results: classicResults, jobs: classicJobs } = planClassicGrid(files, library, { copy, storedResults: storedClassicResults(stored), cache: readClassicCache(library) });
  const classicAlternates = [];
  const classicSources = {};
  for (const entry of entries) {
    const result = classicResults.get(entry.file);
    if (!result?.ok) continue;
    const alternate = classicGridAlternate(entry, result);
    entry.alternates.push(alternate);
    classicAlternates.push(alternate);
    classicSources[alternate.file] = files.find((file) => file.libraryPath === entry.file).path;
  }

  // Sets appear in the order of SETS, with the basics last.
  const setOrder = new Map([...SETS, BASICS].map((set, index) => [set.code, index]));
  entries.sort((a, b) => setOrder.get(a.set) - setOrder.get(b.set) || (a.number ?? '999').localeCompare(b.number ?? '999') || a.name.localeCompare(b.name));

  const allSets = [...SETS, BASICS];
  const catalog = {
    generated: new Date().toISOString(),
    sets: allSets
      .map((set) => ({
        code: set.code,
        name: set.name,
        slug: set.slug,
        scale: set.scale,
        pdf: set.pdf && hasPdf(set) ? libraryPdfPath(set) : null,
        count: entries.filter((entry) => entry.set === set.code).length
      }))
      .filter((set) => set.count > 0),
    alternateSets: ALTERNATE_SETS.map((set) => ({
      code: set.code,
      of: set.of,
      label: set.label,
      name: set.name,
      pdf: set.pdf && hasPdf(set) ? libraryPdfPath(set) : null,
      count: alternates.filter((alternate) => alternate.set === set.code).length
    }))
      .concat({
        code: CLASSIC_GRID.code,
        of: CLASSIC_GRID.of,
        label: CLASSIC_GRID.label,
        name: CLASSIC_GRID.name,
        pdf: null,
        count: classicAlternates.length
      })
      .filter((set) => set.count > 0),
    purposes: [...PURPOSES.map(({ id, label }) => ({ id, label })), { id: 'other', label: 'Other' }].filter((purpose) =>
      entries.some((entry) => entry.purposes.includes(purpose.id))
    ),
    heights: HEIGHTS.map(({ id, label, maxMm }) => ({ id, label, maxMm: Number.isFinite(maxMm) ? maxMm : null })),
    models: entries
  };
  writeFileAtomic(join(library, 'catalog.json'), JSON.stringify(catalog));

  // How the server makes the pictures and classic grid blocks that are not in the library yet.
  // Only the pictures of models in the catalog are listed.
  const used = new Set([...entries, ...alternates].map((entry) => entry.picture).filter(Boolean));
  const onDemandPictures = Object.fromEntries(Object.entries(listed.onDemand).filter(([path]) => used.has(path)));
  mkdirSync(join(library, '.cache'), { recursive: true });
  writeFileAtomic(join(library, ON_DEMAND_FILE), JSON.stringify({ pictures: onDemandPictures, classic: classicSources }));
  console.log(`Wrote catalog.json: ${entries.length} models`);

  return { toCut: listed.toCut, needVision: listed.needVision, classicJobs, pdfFor, report: () => report(entries, alternates, classicAlternates, catalog) };
}

// Prints how many models each set has, and how many have no picture.
function report(entries, alternates, classicAlternates, catalog) {
  const withPicture = entries.filter((entry) => entry.picture).length;
  console.log(`The catalog has ${entries.length} models, ${withPicture} with pictures`);
  for (const set of catalog.sets) {
    const missing = entries.filter((entry) => entry.set === set.code && !entry.picture).length;
    console.log(`  ${set.code.padEnd(4)} ${String(set.count).padStart(4)} models, ${missing} without a picture`);
  }
  for (const set of ALTERNATE_SETS) {
    const own = alternates.filter((alternate) => alternate.set === set.code);
    const missing = own.filter((alternate) => !alternate.picture).length;
    console.log(`  ${set.code.padEnd(4)} ${String(own.length).padStart(4)} alternates of ${set.of}, ${missing} without a picture`);
  }
  console.log(`  ${classicAlternates.length} classic grid versions of XL blocks`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
  await buildLibrary(args);
}
