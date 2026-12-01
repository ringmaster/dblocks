import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiHandler, refusalFor } from './local-api.js';

// The handler works on a fake request and response.
// Request: a readable stream of the body, with `method`, `url`, `headers` and
// `socket.remoteAddress`, as Node's http.IncomingMessage has.
// Response: `statusCode`, `setHeader(name, value)` and `end(text)`, as Node's
// http.ServerResponse has. `end` resolves the promise that `call` returns.
//
// The runner is a fake with the shape of createLibraryRunner(): `state`,
// `running` and `start(settings)`.

let root;
let configPath;
let stlFolder;
let runner;
let handler;

const LOCAL = { remoteAddress: '127.0.0.1' };
const HOST = '127.0.0.1:8080';
const GOOD_HEADERS = { host: HOST, origin: `http://${HOST}`, 'content-type': 'application/json' };

function call({ method = 'GET', url = '/status', headers = { host: HOST }, socket = LOCAL, body = '' } = {}) {
  const request = Readable.from([Buffer.from(body)]);
  Object.assign(request, { method, url, headers, socket });
  return new Promise((resolve) => {
    const response = {
      statusCode: 200,
      headers: {},
      setHeader(name, value) {
        this.headers[name.toLowerCase()] = value;
      },
      end(text) {
        resolve({ status: this.statusCode, headers: this.headers, body: JSON.parse(text) });
      }
    };
    handler(request, response, () => resolve({ status: 'next' }));
  });
}

const postSettings = (settings, overrides = {}) =>
  call({ method: 'POST', url: '/settings', headers: GOOD_HEADERS, body: JSON.stringify(settings), ...overrides });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dblocks-api-'));
  configPath = join(root, 'dblocks.config.json');
  stlFolder = join(root, 'stls');
  mkdirSync(join(stlFolder, 'Grounds'), { recursive: true });
  writeFileSync(join(stlFolder, 'Grounds', 'MT1-001-Ground.stl'), 'solid');
  runner = { running: false, state: { status: 'idle', log: [] }, start: vi.fn(() => true) };
  handler = createApiHandler({ configPath, runner });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('POST /api/settings security', () => {
  it('refuses a request from another computer', async () => {
    const result = await postSettings({ stlFolder }, { socket: { remoteAddress: '192.168.1.20' } });
    expect(result.status).toBe(403);
    expect(runner.start).not.toHaveBeenCalled();
  });

  it('refuses a request without an Origin header, or from another site', async () => {
    for (const origin of [undefined, 'https://evil.example', `http://${HOST}.evil.example`, 'http://localhost:8080']) {
      const result = await postSettings({ stlFolder }, { headers: { ...GOOD_HEADERS, origin } });
      expect(result.status).toBe(403);
    }
    expect(runner.start).not.toHaveBeenCalled();
  });

  it('refuses a body that is not JSON by content type', async () => {
    const result = await postSettings({ stlFolder }, { headers: { ...GOOD_HEADERS, 'content-type': 'text/plain' } });
    expect(result.status).toBe(415);
    expect(runner.start).not.toHaveBeenCalled();
  });

  it('accepts IPv6 loopback', () => {
    expect(refusalFor({ socket: { remoteAddress: '::1' }, headers: GOOD_HEADERS })).toBeNull();
    expect(refusalFor({ socket: { remoteAddress: '::ffff:127.0.0.1' }, headers: GOOD_HEADERS })).toBeNull();
  });

  it('refuses a body larger than 16 KB', async () => {
    const result = await postSettings({ stlFolder, padding: 'x'.repeat(20000) });
    expect(result.status).toBe(400);
  });

  it('only accepts POST', async () => {
    expect((await call({ url: '/settings' })).status).toBe(405);
  });
});

describe('POST /api/settings', () => {
  it('refuses invalid JSON', async () => {
    const result = await call({ method: 'POST', url: '/settings', headers: GOOD_HEADERS, body: '{"stlFolder": ' });
    expect(result.status).toBe(400);
  });

  it('refuses while a build is running', async () => {
    runner.running = true;
    const result = await postSettings({ stlFolder });
    expect(result.status).toBe(409);
    expect(runner.start).not.toHaveBeenCalled();
  });

  it('returns the problems and writes nothing when a setting is bad', async () => {
    const result = await postSettings({ stlFolder: join(root, 'missing') });
    expect(result.status).toBe(422);
    expect(result.body.errors.stlFolder).toMatch(/does not exist/);
    expect(() => readFileSync(configPath)).toThrow();
    expect(runner.start).not.toHaveBeenCalled();
  });

  it('saves good settings, keeps the other settings, and starts a build', async () => {
    writeFileSync(configPath, JSON.stringify({ port: 9000, deployFolder: '/srv/site' }));
    const libraryFolder = join(root, 'library');
    const result = await postSettings({ stlFolder, organize: true, libraryFolder });
    expect(result.status).toBe(200);
    expect(JSON.parse(readFileSync(configPath, 'utf8'))).toEqual({ port: 9000, deployFolder: '/srv/site', stlFolder, organize: true, libraryFolder });
    expect(runner.start).toHaveBeenCalledWith({ stlFolder, organize: true, libraryFolder });
    expect(result.body).toMatchObject({ configured: true, problem: null, hasCatalog: false, settings: { stlFolder, organize: true, libraryFolder } });
  });
});

describe('GET /api/status', () => {
  it('reports no settings before the config file exists', async () => {
    const result = await call();
    expect(result.status).toBe(200);
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.body).toMatchObject({ configured: false, problem: null, hasCatalog: false, build: { status: 'idle' } });
  });

  it('reports a config file that is not valid JSON', async () => {
    writeFileSync(configPath, '{');
    const result = await call();
    expect(result.body.configured).toBe(false);
    expect(result.body.problem).toMatch(/not valid JSON/);
  });

  it('reports an STL folder that no longer exists', async () => {
    writeFileSync(configPath, JSON.stringify({ stlFolder: join(root, 'gone') }));
    const result = await call();
    expect(result.body).toMatchObject({ configured: false, problem: 'This folder does not exist.' });
  });

  it('reports a library that has a catalog', async () => {
    mkdirSync(join(root, 'library'));
    writeFileSync(join(root, 'library', 'catalog.json'), '{}');
    writeFileSync(configPath, JSON.stringify({ stlFolder, organize: true, libraryFolder: 'library' }));
    const result = await call();
    expect(result.body).toMatchObject({ configured: true, hasCatalog: true, settings: { stlFolder, organize: true, libraryFolder: join(root, 'library') } });
    expect(result.body.catalogTime).toBe(statSync(join(root, 'library', 'catalog.json')).mtimeMs);
  });

  it('reports no catalog time without a catalog', async () => {
    writeFileSync(configPath, JSON.stringify({ stlFolder }));
    expect((await call()).body.catalogTime).toBeNull();
  });

  it('only accepts GET', async () => {
    expect((await call({ method: 'POST', headers: GOOD_HEADERS })).status).toBe(405);
  });
});

it('passes other paths on', async () => {
  expect((await call({ url: '/other' })).status).toBe('next');
});
