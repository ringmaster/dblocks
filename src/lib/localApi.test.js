import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchStatus, saveSettings } from './localApi.js';

// `fetch` is mocked. The contract used here:
//   fetch(url, options) resolves to { ok, status, headers.get(name), json() }
//   or rejects when the server cannot be reached.
// GET ./api/status answers JSON. POST ./api/settings answers JSON with
// { message, errors } on failure, or the new status on success.

function respond({ ok = true, status = 200, type = 'application/json', body = {} } = {}) {
  return {
    ok,
    status,
    headers: { get: (name) => (name.toLowerCase() === 'content-type' ? type : null) },
    json: () => (body instanceof Error ? Promise.reject(body) : Promise.resolve(body))
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchStatus', () => {
  it('returns the status from the API', async () => {
    const fetch = vi.fn(async () => respond({ body: { configured: true } }));
    vi.stubGlobal('fetch', fetch);
    expect(await fetchStatus()).toEqual({ configured: true });
    expect(fetch).toHaveBeenCalledWith('./api/status', { cache: 'no-store' });
  });

  it('returns null without an API: a 404, the page HTML, or no answer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => respond({ ok: false, status: 404 })));
    expect(await fetchStatus()).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => respond({ type: 'text/html' })));
    expect(await fetchStatus()).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    expect(await fetchStatus()).toBeNull();
  });
});

describe('saveSettings', () => {
  it('posts the settings as JSON and returns the new status', async () => {
    const fetch = vi.fn(async () => respond({ body: { configured: true } }));
    vi.stubGlobal('fetch', fetch);
    expect(await saveSettings({ stlFolder: '/stls', libraryFolder: 'library' })).toEqual({ ok: true, status: { configured: true } });
    expect(fetch).toHaveBeenCalledWith('./api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"stlFolder":"/stls","libraryFolder":"library"}'
    });
  });

  it('returns the problems with each setting', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => respond({ ok: false, status: 422, body: { message: 'Some settings need a change.', errors: { stlFolder: 'This folder does not exist.' } } })));
    expect(await saveSettings({})).toEqual({ ok: false, message: 'Some settings need a change.', errors: { stlFolder: 'This folder does not exist.' } });
  });

  it('gives a message when the answer has no JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => respond({ ok: false, status: 500, body: new SyntaxError('bad') })));
    expect(await saveSettings({})).toEqual({ ok: false, message: 'The settings were not saved (HTTP 500).', errors: {} });
  });

  it('says when the server cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    const result = await saveSettings({});
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/npm start/);
  });
});
