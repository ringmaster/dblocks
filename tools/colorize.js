// Prototype: colors models from their pictures in the set PDFs, for painting
// and for printing in a few filaments.
//
// Make a set's filament scheme (see colorize-scheme.js):
//   node tools/colorize.js scheme <SET> [--materials 12] [--filaments 4] [--workers 12] [--fresh] [--out <folder>]
// 1. Finds the camera and colors of every model of the set that has an STL file
//    and a picture, in worker threads (colorize-worker.js). The results are kept
//    in <folder>/cache, and reused unless --fresh is given.
// 2. Groups the colors of all the pictures into materials, gives each a filament,
//    applies the rules in the scheme file, and writes the scheme file
//    tools/colorize-schemes/<set slug>.json. Models whose outline fits their
//    picture less than MIN_FIT are left out.
// 3. Writes <folder>/set.html: every model in its filaments, with the materials.
// <folder> is colorize-out/<SET> unless --out is given.
//
// Color one model:
//   node tools/colorize.js <SET> <number> [--out <folder>] [--filaments 4]
// Uses the set's scheme when there is one; otherwise chooses the filaments that
// best fit the model's own picture. Writes, to colorize-out/<SET>-<number> unless --out is given:
//   <code> full color.ply       a color per vertex, as a painting reference
//   <code> filaments.ply        a filament color per triangle, for a viewer
//   <code> filaments.3mf        each triangle painted with its filament, for Snapmaker Orca;
//                               add filaments 2 to 4 in the colors colorize.json lists
//   <code> classic ...          the same three files for the classic grid version (XL sets)
//   <code> preview.jpg          row 1: the picture, then both versions from the picture's camera;
//                               row 2: both versions from behind;
//                               row 3 (XL sets): from below, the block, then the classic version in both
//   <code> colorize.json        the camera, how well it fits, and the filaments

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism, homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { analyzeModel, LIGHTNESS_WEIGHT, loadPalette, loadScheme, modelNumbers, SCHEMES_DIR, setFor, writeModel } from './colorize-model.js';
import { clusterMaterials, colorWithoutScheme, colorWithScheme, materialFilaments } from './colorize-scheme.js';
import { loadConfig } from './config.js';

// Models whose outline matches their picture less than this are left out of a scheme.
export const MIN_FIT = 0.9;

const workerUrl = new URL('./colorize-worker.js', import.meta.url);

function inWorker(workerData) {
  return new Promise((resolvePromise) => {
    let answered = false;
    const worker = new Worker(workerUrl, { workerData });
    worker.once('message', (message) => {
      answered = true;
      resolvePromise(message);
    });
    worker.once('error', (error) => {
      answered = true;
      resolvePromise({ ok: false, reason: error.message });
    });
    worker.once('exit', (code) => {
      if (!answered) resolvePromise({ ok: false, reason: `the worker stopped with exit code ${code}` });
    });
  });
}

// Runs each job in its own worker, `workers` at a time. Resolves to the results in order.
async function runJobs(jobs, workers, onDone) {
  const results = new Array(jobs.length);
  let next = 0;
  let done = 0;
  const runNext = async () => {
    while (next < jobs.length) {
      const index = next++;
      results[index] = await inWorker(jobs[index]);
      onDone(jobs[index], results[index], ++done);
    }
  };
  await Promise.all(Array.from({ length: Math.min(workers, jobs.length) }, runNext));
  return results;
}

const html = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function setPage(scheme, cards) {
  const swatch = (hex) => `<span class="swatch" style="background:${hex}"></span>`;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${html(scheme.set)} filament scheme</title>
<style>
body { font: 14px system-ui, sans-serif; margin: 24px; color: #222; }
.swatch { display: inline-block; width: 14px; height: 14px; border: 1px solid #0003; vertical-align: middle; margin-right: 4px; }
table { border-collapse: collapse; margin-bottom: 24px; } td, th { padding: 3px 10px; text-align: left; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 14px; }
.card img { width: 100%; background: #fff; } .card { font-size: 12px; } .card b { font-size: 13px; }
</style></head><body>
<h1>${html(scheme.set)} filament scheme</h1>
<p>${scheme.models.length} models; ${scheme.skipped.length} left out.</p>
<table><tr><th>Material in the pictures</th><th>Filament</th><th>Share</th><th></th></tr>
${scheme.materials.map((material) => `<tr><td>${swatch(material.color)}${material.color}</td><td>${swatch(material.hex)}${html(material.filament)}</td><td>${(material.share * 100).toFixed(1)}%</td><td>${material.rule ? 'rule' : ''}</td></tr>`).join('\n')}
</table>
<div class="grid">
${cards.map((card) => `<div class="card"><img src="${html(card.image)}" alt=""><br><b>${html(card.code)}</b> ${html(card.caption)} (fit ${card.fit.toFixed(3)})<br>${card.filaments.map((filament) => `${swatch(filament.hex)}${html(filament.name)} ${Math.round(filament.share * 100)}%`).join('<br>')}</div>`).join('\n')}
</div>
${scheme.skipped.length ? `<h2>Left out</h2><ul>${scheme.skipped.map((item) => `<li>${html(item.code)}: ${html(item.reason)}</li>`).join('')}</ul>` : ''}
</body></html>
`;
}

export async function makeScheme({ setCode, source, out, materialCount = 12, maxFilaments = 4, workers, fresh = false, log = console.log }) {
  const set = setFor(setCode);
  const cacheDir = join(out, 'cache');
  const thumbsDir = join(out, 'thumbnails');
  mkdirSync(cacheDir, { recursive: true });
  mkdirSync(thumbsDir, { recursive: true });
  const numbers = modelNumbers(setCode, source);
  const toAnalyze = numbers.filter((number) => fresh || !existsSync(join(cacheDir, `${setCode}-${number}.json`)));
  log(`${setCode}: ${numbers.length} models with an STL file and a picture; analyzing ${toAnalyze.length}`);
  const failures = new Map();
  await runJobs(toAnalyze.map((number) => ({ mode: 'analyze', setCode, number, source, cacheDir })), workers, (job, result, done) => {
    if (!result.ok) failures.set(`${setCode}-${job.number}`, result.reason);
    log(`  ${done}/${toAnalyze.length} ${setCode}-${job.number}: ${result.ok ? `fit ${result.fit.toFixed(3)}` : result.reason}`);
  });

  const models = [];
  const skipped = [];
  for (const number of numbers) {
    const code = `${setCode}-${number}`;
    const path = join(cacheDir, `${code}.json`);
    if (!existsSync(path)) {
      skipped.push({ code, reason: failures.get(code) ?? 'not analyzed' });
      continue;
    }
    const cached = JSON.parse(readFileSync(path, 'utf8'));
    if (cached.fit < MIN_FIT) skipped.push({ code, reason: `the outline fits the picture only ${cached.fit.toFixed(3)}` });
    else models.push({ number, ...cached });
  }

  const palette = loadPalette();
  const rules = loadScheme(set)?.rules ?? [];
  const materials = materialFilaments(clusterMaterials(models.map((model) => model.bins), materialCount, LIGHTNESS_WEIGHT), rules, palette, LIGHTNESS_WEIGHT);
  const scheme = { set: setCode, rules, materials, models: models.map((model) => ({ code: model.code, fit: Math.round(model.fit * 10000) / 10000 })), skipped };
  mkdirSync(SCHEMES_DIR, { recursive: true });
  const schemePath = join(SCHEMES_DIR, `${set.slug}.json`);
  writeFileSync(schemePath, JSON.stringify(scheme, null, 1) + '\n');
  log(`wrote ${schemePath}`);
  materials.forEach((material) => log(`  ${material.color} -> ${material.filament} ${material.hex}, ${(material.share * 100).toFixed(1)}%${material.rule ? ' (rule)' : ''}`));

  const cards = [];
  await runJobs(models.map((model) => ({ mode: 'thumbnail', setCode, number: model.number, source, cacheDir, scheme, maxFilaments, size: 260, outPath: join(thumbsDir, `${model.code}.jpg`) })), workers, (job, result, done) => {
    const model = models.find((candidate) => candidate.number === job.number);
    if (result.ok) cards.push({ code: model.code, caption: model.caption, fit: model.fit, image: `thumbnails/${model.code}.jpg`, filaments: result.filaments });
    else log(`  thumbnail ${model.code}: ${result.reason}`);
    if (done % 20 === 0 || done === models.length) log(`  thumbnails ${done}/${models.length}`);
  });
  cards.sort((a, b) => a.code.localeCompare(b.code));
  writeFileSync(join(out, 'set.html'), setPage(scheme, cards));
  log(`wrote ${join(out, 'set.html')}`);
}

export async function colorize({ setCode, number, out, filamentCount = 4, source, log = console.log }) {
  const analysis = analyzeModel({ setCode, number, source, log: (line) => { if (!line.startsWith('refined')) log(line); } });
  log(`${analysis.code} ${analysis.caption}: ${analysis.stl}`);
  log(`camera fits the outline with intersection over union ${analysis.score.toFixed(4)}; the picture shows ${Math.round(analysis.seenSurface * 100)}% of the surface`);
  const palette = loadPalette();
  const scheme = loadScheme(analysis.set);
  log(scheme ? `using the ${setCode} scheme` : `no ${setCode} scheme; choosing filaments for this model alone`);
  const coloring = scheme
    ? colorWithScheme(analysis, scheme, palette, filamentCount, LIGHTNESS_WEIGHT)
    : colorWithoutScheme(analysis, palette, filamentCount, LIGHTNESS_WEIGHT);
  await writeModel(analysis, coloring, out, log);
}

async function main(argv) {
  const option = (name) => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const words = argv.filter((arg, i) => !arg.startsWith('--') && !(argv[i - 1]?.startsWith('--') && argv[i - 1] !== '--fresh'));
  const config = loadConfig();
  const outOption = option('--out')?.replace(/^~(?=\/)/, homedir());
  if (words[0] === 'scheme' && words[1]) {
    await makeScheme({
      setCode: words[1],
      source: config.stlFolder,
      out: resolve(outOption ?? join('colorize-out', words[1])),
      materialCount: Number(option('--materials') ?? 12),
      maxFilaments: Number(option('--filaments') ?? 4),
      workers: Number(option('--workers') ?? Math.max(1, availableParallelism() - 4)),
      fresh: argv.includes('--fresh')
    });
    return;
  }
  const [setCode, number] = words;
  if (!setCode || !/^\d{3}$/.test(number ?? '')) {
    console.error('Usage: node tools/colorize.js <SET> <number> [--out <folder>] [--filaments <count>]\n       node tools/colorize.js scheme <SET> [--materials 12] [--filaments 4] [--workers <n>] [--fresh] [--out <folder>]');
    process.exit(1);
  }
  await colorize({ setCode, number, out: resolve(outOption ?? join('colorize-out', `${setCode}-${number}`)), filamentCount: Number(option('--filaments') ?? 4), source: config.stlFolder });
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
