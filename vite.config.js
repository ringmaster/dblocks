import { svelte } from '@sveltejs/vite-plugin-svelte';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { defineConfig } from 'vite';
import { loadConfig } from './tools/config.js';
import { createLibraryResolver } from './tools/library-files.js';
import { createOnDemand } from './tools/on-demand.js';

// The page is served next to the library/ folder. Relative asset URLs keep it
// working from any folder.
//
// The build goes to build/, not dist/, because tools/deploy.js can copy it into
// a site's dist/ folder, which also holds the model library.
//
// `npm run dev` and `npm start` serve /library from libraryFolder in
// dblocks.config.json. Set DBLOCKS_LIBRARY to use a different folder.
// The folder is read for each request, because the setup form can change it.
//
// Pictures and classic grid blocks that are not in the library yet are made
// when the page asks for them, and the rest when the server is idle (see
// tools/on-demand.js). A HEAD request makes the file too, without sending it.
function libraryDir() {
  if (process.env.DBLOCKS_LIBRARY) return resolve(process.env.DBLOCKS_LIBRARY);
  try {
    return loadConfig().libraryFolder;
  } catch {
    return resolve('library');
  }
}

const CONTENT_TYPES = { '.json': 'application/json', '.jpg': 'image/jpeg', '.pdf': 'application/pdf', '.stl': 'model/stl' };

// How often the server looks for missing files to make while it is idle.
const FILL_MS = 15000;

// Created when a server starts, so loading this file for the tests starts nothing.
let onDemand = null;

function startOnDemand() {
  if (onDemand) return;
  onDemand = createOnDemand();
  const fill = () => {
    if (!onDemand.busy) onDemand.fill(libraryDir());
  };
  setTimeout(fill, 2000).unref();
  setInterval(fill, FILL_MS).unref();
}

function serveLibrary() {
  return {
    name: 'serve-library',
    configureServer(server) {
      startOnDemand();
      server.middlewares.use('/library', libraryMiddleware);
    },
    configurePreviewServer(server) {
      startOnDemand();
      server.middlewares.use('/library', libraryMiddleware);
    }
  };
}

const resolveLibraryFile = createLibraryResolver();

// Serves one file from the library, or passes the request on. A library built
// without copies serves its STL files and PDFs from the source folder.
async function libraryMiddleware(request, response, next) {
  try {
    const library = libraryDir();
    const libraryPath = decodeURIComponent(request.url.split('?')[0]).replace(/^\/+/, '');
    const path = resolveLibraryFile(library, libraryPath);
    if (!path) return next();
    if (!existsSync(path) && !(await onDemand?.make(library, libraryPath))) return next();
    const stat = statSync(path);
    if (!stat.isFile()) return next();
    response.setHeader('Content-Type', CONTENT_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream');
    response.setHeader('Content-Length', stat.size);
    if (request.method === 'HEAD') return response.end();
    createReadStream(path).pipe(response);
  } catch {
    next();
  }
}

export default defineConfig({
  base: './',
  plugins: [svelte(), serveLibrary()],
  build: {
    outDir: 'build',
    emptyOutDir: true,
    // online-3d-viewer bundles three.js, which is legitimately large.
    chunkSizeWarningLimit: 1500
  },
  test: {
    environment: 'node'
  }
});
