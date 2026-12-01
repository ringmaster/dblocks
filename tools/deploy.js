// Copies the built page (build/) into the dev site folder that Caddy serves.
//
// Usage:
//   node tools/deploy.js [--site <dist folder>]
//
// The default site folder is deployFolder in dblocks.config.json.
//
// The site folder also holds the model library and hand-placed files,
// including a hand-made index.html. This script never touches those. It only
// changes what the page build owns:
//   catalog.html   replaced with the built page
//   assets/        replaced; old hashed files from earlier builds are removed

import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';

const projectDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const buildDir = join(projectDir, 'build');
export const PAGE_NAME = 'catalog.html';

// Returns the --site folder, or deployFolder from the config file.
export function siteDirFromArgs(argv, config) {
  const index = argv.indexOf('--site');
  if (index >= 0 && argv[index + 1]) return argv[index + 1];
  if (config.deployFolder) return config.deployFolder;
  throw new Error('No site folder. Pass --site <folder>, or set "deployFolder" in dblocks.config.json.');
}

// Copies `buildDir` into `siteDir`. Returns a list of messages.
// Throws an Error, and changes nothing, when it cannot deploy.
export function deploy(buildDir, siteDir) {
  if (!existsSync(join(buildDir, 'index.html'))) {
    throw new Error('No build found. Run "npm run build" first.');
  }
  if (!existsSync(siteDir)) {
    throw new Error(`Site folder not found: ${siteDir}. If it is on a network share, is the share mounted?`);
  }

  // Copy the new assets first, then switch the page, then remove the old
  // assets, so a visitor never loads a page whose assets are missing.
  const siteAssets = join(siteDir, 'assets');
  mkdirSync(siteAssets, { recursive: true });
  const newAssets = new Set(readdirSync(join(buildDir, 'assets')));
  cpSync(join(buildDir, 'assets'), siteAssets, { recursive: true });
  copyFileSync(join(buildDir, 'index.html'), join(siteDir, PAGE_NAME));
  for (const name of readdirSync(siteAssets)) {
    if (!newAssets.has(name)) rmSync(join(siteAssets, name), { recursive: true });
  }
  return [`Deployed ${PAGE_NAME} and assets/ to ${siteDir}`];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    for (const message of deploy(buildDir, siteDirFromArgs(process.argv.slice(2), loadConfig()))) console.log(message);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
