// Tests the zip download with fetch, the save dialog and the download link mocked.
//
// Mocked contracts:
//   fetch(url, { signal }) -> Response; status 200 with the file bytes, or 404
//   window.showSaveFilePicker(options) -> { createWritable() -> WritableStream }
//     rejects with a DOMException named "AbortError" when the person cancels
//   document.createElement('a') -> an object with href, download, click(), remove()
//   URL.createObjectURL(blob) -> string
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canStreamToDisk, downloadAsZip } from './zip.js';

const files = {
  '/a.stl': new Uint8Array([1, 2, 3]),
  '/b.stl': new Uint8Array([4, 5])
};

const items = [
  { url: '/a.stl', name: 'Set A/a.stl', bytes: 3 },
  { url: '/b.stl', name: 'Set B/b.stl', bytes: 2 }
];

// Reads the names stored in a zip's local file headers (signature 0x04034b50).
function zipEntryNames(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const names = [];
  for (let i = 0; i + 30 < bytes.length; i++) {
    if (view.getUint32(i, true) === 0x04034b50) {
      const nameLength = view.getUint16(i + 26, true);
      names.push(new TextDecoder().decode(bytes.slice(i + 30, i + 30 + nameLength)));
    }
  }
  return names;
}

let savedBlob;
let clicked;

beforeEach(() => {
  savedBlob = null;
  clicked = false;
  globalThis.fetch = vi.fn(async (url) => (files[url] ? new Response(files[url]) : new Response('missing', { status: 404 })));
  globalThis.window = {};
  globalThis.document = {
    body: { append: () => {} },
    createElement: () => ({ click: () => (clicked = true), remove: () => {} })
  };
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    savedBlob = blob;
    return 'blob:test';
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  delete globalThis.window;
  delete globalThis.document;
});

describe('downloadAsZip', () => {
  it('builds the zip in memory when the browser cannot stream to disk', async () => {
    const updates = [];
    const result = await downloadAsZip(items, 'test.zip', (update) => updates.push(update));
    expect(result).toBe('saved');
    expect(clicked).toBe(true);
    const bytes = new Uint8Array(await savedBlob.arrayBuffer());
    expect(zipEntryNames(bytes)).toEqual(['Set A/a.stl', 'Set B/b.stl']);
    expect(updates.at(-1)).toMatchObject({ doneBytes: 5, totalBytes: 5, fileIndex: 1, fileCount: 2 });
  });

  it('streams to the file the person picks', async () => {
    const chunks = [];
    window.showSaveFilePicker = vi.fn(async () => ({
      createWritable: async () => new WritableStream({ write: (chunk) => chunks.push(chunk) })
    }));
    expect(canStreamToDisk()).toBe(true);
    const result = await downloadAsZip(items, 'test.zip', () => {});
    expect(result).toBe('saved');
    expect(window.showSaveFilePicker).toHaveBeenCalledWith(expect.objectContaining({ suggestedName: 'test.zip' }));
    const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    expect(zipEntryNames(bytes)).toEqual(['Set A/a.stl', 'Set B/b.stl']);
    expect(savedBlob).toBeNull();
  });

  it('returns "cancelled" when the person closes the save dialog', async () => {
    window.showSaveFilePicker = vi.fn(async () => {
      throw new DOMException('cancelled', 'AbortError');
    });
    expect(await downloadAsZip(items, 'test.zip', () => {})).toBe('cancelled');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects with the file name when a download fails', async () => {
    const broken = [...items, { url: '/missing.stl', name: 'Set C/missing.stl', bytes: 1 }];
    await expect(downloadAsZip(broken, 'test.zip', () => {})).rejects.toThrow('Could not download Set C/missing.stl (HTTP 404)');
    expect(clicked).toBe(false);
  });

  it('reports that it cannot stream without a save dialog', () => {
    expect(canStreamToDisk()).toBe(false);
  });
});
