// Saves the data in tools/stored/ that lets a library build skip the slow steps.
//
//   tools/stored/measurements.json     each STL file's size, hash and classic grid result
//   tools/stored/pictures/<set>.json   where each picture is on each page of a set PDF
//
// Usage (macOS only, because the picture positions need macOS text recognition):
//   npm run stored-data -- [--source <STL folder>] [--library <library folder>]
//
// --source and --library default to stlFolder and libraryFolder in dblocks.config.json.
// The library's caches are used where they match, so only new or changed files are read
// and only new or changed XL blocks are converted. Nothing in the library is changed.
// Run this after a set is added to sets.js or the seller changes a file, then commit tools/stored/.
//
// measurements.json is { classicMethod, files }, where files maps each STL file
// name to a list of { bytes, mtimeMs, hash, triangles, size, classic? }, one per
// different file with that name. `classic` is the classic grid result of an XL
// block, made with conversion method `classicMethod` (see regrid.js).
// No model data is stored, only measurements.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { findFiles, findSetPdfs, findSourceStls, STORED_MEASUREMENTS } from './build-library.js';
import { parseFileName, setForCode, stlStats } from './catalog-lib.js';
import { checkStlFolder, loadConfig } from './config.js';
import { picturesFromPositions, POSITIONS_DIR, sha256 } from './pdf-pictures.js';
import { pageLayers, readPdf } from './pdf-reader.js';
import { convertBlocks } from './regrid-pool.js';
import { METHOD_VERSION } from './regrid.js';
import { ALTERNATE_SETS, SETS } from './sets.js';

const toolsDir = dirname(fileURLToPath(import.meta.url));

// The stored positions file for one set, from the Swift tool's positions.json.
// A page with pictures but without a single JPEG image gets the layers it draws,
// when pdf-reader.js can list them, so its pictures can be cut without rendering.
// The page size in pixels is kept only for those pages, because only they need it.
export function positionsFile(set, pdfPath, swiftPositions) {
  const pdf = readFileSync(pdfPath);
  const withPictures = new Set(swiftPositions.pictures.map((picture) => picture.page));
  let reader = null;
  const pages = swiftPositions.pages.map(({ page, image, width, height }) => {
    // The keys are in alphabetical order, as the Swift tool writes them.
    if (image || !withPictures.has(page) || !width || !height) return { image, page };
    reader ??= readPdf(pdf);
    const layers = pageLayers(reader, page);
    return layers ? { height, image, layers, page, width } : { image, page };
  });
  return {
    set: set.code,
    pdf: { name: basename(pdfPath), bytes: pdf.length, sha256: sha256(pdf) },
    pages,
    pictures: swiftPositions.pictures
  };
}

// The measurements file from { fileName, bytes, mtimeMs, hash, triangles, size, classic? } records.
// Copies of the same file in different folders are stored once.
export function measurementsFile(records) {
  const files = {};
  for (const record of [...records].sort((a, b) => a.fileName.localeCompare(b.fileName) || a.bytes - b.bytes)) {
    // Only these fields are stored. A record's `path` names a folder on this computer, so it is left out.
    const { fileName, bytes, mtimeMs, hash, triangles, size, classic } = record;
    const entry = { bytes, mtimeMs, hash, triangles, size, ...(classic ? { classic } : {}) };
    files[fileName] ??= [];
    if (!files[fileName].some((known) => known.hash === entry.hash)) files[fileName].push(entry);
  }
  return { classicMethod: METHOD_VERSION, files };
}

function readJson(path) {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
}

// Measures every STL, using the library's measurement cache where it matches and was checked.
function measure(source, library) {
  const cache = readJson(join(library, '.cache', 'measurements.json'));
  const records = [];
  let read = 0;
  for (const path of findSourceStls(source)) {
    const stat = statSync(path);
    let entry = cache[relative(source, path)];
    if (!entry || entry.unverified || entry.bytes !== stat.size || entry.mtimeMs !== stat.mtimeMs) {
      const buffer = readFileSync(path);
      entry = { bytes: stat.size, mtimeMs: stat.mtimeMs, hash: createHash('sha1').update(buffer).digest('hex'), ...stlStats(buffer) };
      read++;
      if (read % 100 === 0) console.log(`  read ${read} files`);
    }
    const { bytes, mtimeMs, hash, triangles, size } = entry;
    records.push({ path, fileName: basename(path), bytes, mtimeMs, hash, triangles, size });
  }
  console.log(`  ${records.length} files, ${read} read`);
  return records;
}

// Adds the classic grid result to each XL block, from the library's cache or a new conversion.
async function addClassicResults(records, library, work) {
  const byHash = new Map();
  for (const entry of Object.values(readJson(join(library, '.cache', 'classic-grid.json')))) {
    if (entry.method === METHOD_VERSION) byHash.set(entry.hash, entry);
  }
  const xl = records.filter((record) => setForCode(parseFileName(record.fileName).set).scale === 'xl');
  const jobs = xl
    .filter((record) => !byHash.has(record.hash))
    .map((record, index) => ({ record, sourcePath: record.path, outputPath: join(work, 'classic', `${index}.stl`) }));
  if (jobs.length > 0) {
    console.log(`Converting ${jobs.length} XL blocks for the classic grid`);
    await convertBlocks(jobs, {
      onDone: (job, result, done) => {
        if (!result.crashed) byHash.set(job.record.hash, result);
        if (done % 25 === 0 || done === jobs.length) console.log(`  converted ${done} of ${jobs.length}`);
      }
    });
  }
  for (const record of xl) {
    const result = byHash.get(record.hash);
    if (!result) continue;
    record.classic = result.ok
      ? { ok: true, bytes: result.bytes, triangles: result.triangles, size: result.size, across: result.across, deep: result.deep }
      : { ok: false, reason: result.reason };
  }
}

// Runs the Swift tool with --positions on every set PDF, and saves each set's positions
// after checking that they cut the same number of pictures.
function savePictures(source, work) {
  const sets = [...SETS, ...ALTERNATE_SETS];
  const pdfFor = findSetPdfs(sets, source, findFiles(source, /\.pdf$/i));
  const found = sets.filter((set) => pdfFor.has(set.code));
  const pairs = found.map((set) => `${set.slug}=${pdfFor.get(set.code)}`);
  execFileSync('swift', [join(toolsDir, 'extract-pdf-thumbs.swift'), '--positions', join(work, 'pictures'), ...pairs], { stdio: 'inherit' });
  mkdirSync(POSITIONS_DIR, { recursive: true });
  for (const set of found) {
    const swiftPositions = JSON.parse(readFileSync(join(work, 'pictures', set.slug, 'positions.json'), 'utf8'));
    const file = positionsFile(set, pdfFor.get(set.code), swiftPositions);
    const check = picturesFromPositions(file, pdfFor.get(set.code), join(work, 'check', set.slug));
    if (!check.ok) {
      console.warn(`${set.code}: not saved, because ${check.reason}`);
      continue;
    }
    const path = join(POSITIONS_DIR, `${set.slug}.json`);
    writeFileSync(path, JSON.stringify(file, null, 1) + '\n');
    console.log(`${set.code}: ${check.count} picture positions saved (${Math.round(statSync(path).size / 1024)} KB)`);
  }
  const missing = sets.filter((set) => set.pdf && !pdfFor.has(set.code));
  if (missing.length > 0) console.warn(`No PDF found for ${missing.map((set) => set.code).join(', ')}`);
}

async function main(argv) {
  if (process.platform !== 'darwin') throw new Error('Saving the stored data needs macOS, because the picture positions use macOS text recognition.');
  const config = loadConfig();
  const valueOf = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : null);
  let source = valueOf('--source');
  if (!source) {
    checkStlFolder(config);
    source = config.stlFolder;
  }
  const library = valueOf('--library') ?? config.libraryFolder;
  const work = mkdtempSync(join(tmpdir(), 'dblocks-stored-'));
  try {
    console.log('Measuring STL files');
    const records = measure(source, library);
    await addClassicResults(records, library, work);
    mkdirSync(dirname(STORED_MEASUREMENTS), { recursive: true });
    writeFileSync(STORED_MEASUREMENTS, JSON.stringify(measurementsFile(records)) + '\n');
    console.log(`Saved ${relative(process.cwd(), STORED_MEASUREMENTS)} (${Math.round(statSync(STORED_MEASUREMENTS).size / 1024)} KB)`);
    console.log('Finding picture positions');
    savePictures(source, work);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
