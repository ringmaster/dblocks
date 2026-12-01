// The setup API that `npm start` adds to the local server.
//
//   GET  /api/status    the settings, whether a library exists, and the build progress
//   POST /api/settings  checks { stlFolder, organize, libraryFolder }, writes them to the
//                       config file, and starts a library build
//
// The API exists only under `npm start`. A static copy of the page gets a 404
// for /api/status and then loads the library directly.
//
// POST /api/settings tells the server which folders to read and write, so it
// only accepts a request that:
//   - comes from this computer (a loopback address), even when the server is open to the network
//   - has an Origin header that matches the server, so other web sites cannot send it
//   - is JSON, which a cross-site form cannot send without a CORS preflight

import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_NAME, loadConfig, pathExample, projectDir, saveSettings, validateSettings } from './config.js';

const MAX_BODY_BYTES = 16 * 1024;
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function catalogTime(libraryFolder) {
  try {
    return statSync(join(libraryFolder, 'catalog.json')).mtimeMs;
  } catch {
    return null;
  }
}

// Reads the config file and checks it. Returns the status that GET /api/status sends.
export function readStatus(configPath, runner) {
  let config;
  try {
    config = loadConfig(configPath);
  } catch (error) {
    return { configured: false, problem: error.message, settings: { stlFolder: '', organize: false, libraryFolder: '' }, hasCatalog: false, pathExample: pathExample(), build: runner.state };
  }
  const settings = { stlFolder: config.stlFolder ?? '', organize: config.organize, libraryFolder: config.libraryFolder };
  let problem = null;
  if (config.found && config.stlFolder) {
    const { errors } = validateSettings(settings);
    problem = errors.stlFolder ?? errors.libraryFolder ?? null;
  }
  return {
    configured: config.found && !!config.stlFolder && !problem,
    problem,
    settings,
    hasCatalog: existsSync(join(config.libraryFolder, 'catalog.json')),
    // Changes each time the build writes the catalog, so the page knows to load it again.
    catalogTime: catalogTime(config.libraryFolder),
    pathExample: pathExample(),
    build: runner.state
  };
}

function send(response, status, body) {
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json');
  response.setHeader('Cache-Control', 'no-store');
  response.end(JSON.stringify(body));
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('too large'));
        request.destroy();
      } else chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

// Returns the reason to refuse a POST, or null to accept it.
export function refusalFor(request) {
  if (!LOOPBACK.has(request.socket?.remoteAddress)) return [403, 'Settings can only be changed from the computer that runs the catalog.'];
  const origin = request.headers.origin;
  if (!origin || origin !== `http://${request.headers.host}`) return [403, 'This request did not come from the catalog page.'];
  if (!/^application\/json\b/i.test(request.headers['content-type'] ?? '')) return [415, 'Send the settings as JSON.'];
  return null;
}

// Returns a connect middleware for the /api routes. The paths it sees have /api removed.
export function createApiHandler({ configPath = join(projectDir, CONFIG_NAME), runner }) {
  return async (request, response, next) => {
    const path = request.url.split('?')[0];

    if (path === '/status') {
      if (request.method !== 'GET') return send(response, 405, { message: 'Use GET.' });
      return send(response, 200, readStatus(configPath, runner));
    }

    if (path === '/settings') {
      if (request.method !== 'POST') return send(response, 405, { message: 'Use POST.' });
      const refusal = refusalFor(request);
      if (refusal) return send(response, refusal[0], { message: refusal[1] });
      if (runner.running) return send(response, 409, { message: 'The library is being built. Wait for it to finish, then save again.' });

      let input;
      try {
        input = JSON.parse(await readBody(request));
      } catch {
        return send(response, 400, { message: 'The settings were not valid JSON.' });
      }
      const { values, errors } = validateSettings(input);
      if (Object.keys(errors).length > 0) return send(response, 422, { message: 'Some settings need a change.', errors });

      try {
        saveSettings(values, configPath);
      } catch (error) {
        return send(response, 500, { message: `The settings could not be saved: ${error.message}` });
      }
      runner.start(values);
      return send(response, 200, readStatus(configPath, runner));
    }

    next();
  };
}

// A Vite plugin that adds the API to the preview server that `npm start` runs.
export function localApi(options) {
  const handler = createApiHandler(options);
  return {
    name: 'dblocks-local-api',
    configurePreviewServer(server) {
      server.middlewares.use('/api', handler);
    }
  };
}
