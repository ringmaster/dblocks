import { svelte } from '@sveltejs/vite-plugin-svelte';
import { createReadStream, statSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { defineConfig } from 'vite';
import { loadConfig } from './tools/config.js';
import { createLibraryResolver } from './tools/library-files.js';

// The page is served next to the library/ folder. Relative asset URLs keep it
// working from any folder.
//
// The build goes to build/, not dist/, because tools/deploy.js can copy it into
// a site's dist/ folder, which also holds the model library.
//
// `npm run dev` and `npm start` serve /library from libraryFolder in
// dblocks.config.json. Set DBLOCKS_LIBRARY to use a different folder.
// The folder is read for each request, because the setup form can change it.
function libraryDir() {
  if (process.env.DBLOCKS_LIBRARY) return resolve(process.env.DBLOCKS_LIBRARY);
  try {
    return loadConfig().libraryFolder;
  } catch {
    return resolve('library');
  }
}

const CONTENT_TYPES = { '.json': 'application/json', '.jpg': 'image/jpeg', '.pdf': 'application/pdf', '.stl': 'model/stl' };

function serveLibrary() {
  return {
    name: 'serve-library',
    configureServer(server) {
      server.middlewares.use('/library', libraryMiddleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use('/library', libraryMiddleware);
    }
  };
}

const resolveLibraryFile = createLibraryResolver();

// Serves one file from the library, or passes the request on. A library built
// without copies serves its STL files and PDFs from the source folder.
function libraryMiddleware(request, response, next) {
  try {
    const path = resolveLibraryFile(libraryDir(), decodeURIComponent(request.url.split('?')[0]).replace(/^\/+/, ''));
    if (!path) return next();
    const stat = statSync(path);
    if (!stat.isFile()) return next();
    response.setHeader('Content-Type', CONTENT_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream');
    response.setHeader('Content-Length', stat.size);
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
