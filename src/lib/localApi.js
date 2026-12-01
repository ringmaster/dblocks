// Talks to the setup API that `npm start` adds to the local server (tools/local-api.js).
//
// A static copy of the page, or `npm run dev`, has no API. There, /api/status
// gives a 404 or the page's own HTML, and fetchStatus returns null.

const STATUS_URL = './api/status';
const SETTINGS_URL = './api/settings';

// Returns the server status, or null when there is no setup API:
//   { configured, problem, settings: { stlFolder, libraryFolder }, hasCatalog, pathExample,
//     build: { status: 'idle' | 'running' | 'done' | 'failed', log, error, startedAt, finishedAt } }
export async function fetchStatus() {
  try {
    const response = await fetch(STATUS_URL, { cache: 'no-store' });
    if (!response.ok || !/application\/json/.test(response.headers.get('content-type') ?? '')) return null;
    return await response.json();
  } catch {
    return null;
  }
}

// Sends { stlFolder, libraryFolder }. Returns { ok: true, status } when the
// server saved them and started a build, or { ok: false, message, errors },
// where errors maps a setting to the problem with it.
export async function saveSettings(settings) {
  let response;
  try {
    response = await fetch(SETTINGS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings)
    });
  } catch (error) {
    return { ok: false, message: `The catalog server did not answer (${error.message}). Is npm start still running?`, errors: {} };
  }
  const body = await response.json().catch(() => ({}));
  if (response.ok) return { ok: true, status: body };
  return { ok: false, message: body.message ?? `The settings were not saved (HTTP ${response.status}).`, errors: body.errors ?? {} };
}
