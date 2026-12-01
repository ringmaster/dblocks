// Downloads several STL files as one zip file, built in the browser.
//
// client-zip streams the files into the zip without compressing them, so
// memory use stays low when the browser can write straight to disk
// (showSaveFilePicker, available in Chromium browsers). Other browsers build
// the zip in memory as a Blob and then save it with a normal download link.

import { downloadZip } from 'client-zip';

// Picks where to write the zip. Returns a writable stream, or null when the
// browser must use the in-memory fallback. Throws an AbortError if the
// person cancels the save dialog.
async function openSaveTarget(suggestedName) {
  if (typeof window.showSaveFilePicker !== 'function') return null;
  const handle = await window.showSaveFilePicker({
    suggestedName,
    types: [{ description: 'Zip archive', accept: { 'application/zip': ['.zip'] } }]
  });
  return handle.createWritable();
}

// Fetches each file in turn and reports progress as bytes arrive.
// `items` is a list of { url, name, bytes }.
async function* fetchedFiles(items, onProgress, signal) {
  const totalBytes = items.reduce((sum, item) => sum + item.bytes, 0);
  let doneBytes = 0;
  for (const [index, item] of items.entries()) {
    const response = await fetch(item.url, { signal });
    if (!response.ok) throw new Error(`Could not download ${item.name} (HTTP ${response.status})`);
    const counter = new TransformStream({
      transform(chunk, controller) {
        doneBytes += chunk.byteLength;
        onProgress({ fileIndex: index, fileCount: items.length, doneBytes, totalBytes, currentName: item.name });
        controller.enqueue(chunk);
      }
    });
    yield { name: item.name, input: response.body.pipeThrough(counter), size: item.bytes };
  }
}

function saveBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// Builds and saves the zip. Resolves to 'saved' or 'cancelled'.
// Rejects with an Error when a file cannot be downloaded.
export async function downloadAsZip(items, zipName, onProgress, signal) {
  let target;
  try {
    target = await openSaveTarget(zipName);
  } catch (error) {
    if (error.name === 'AbortError') return 'cancelled';
    throw error;
  }

  const zip = downloadZip(fetchedFiles(items, onProgress, signal));
  if (target) {
    try {
      await zip.body.pipeTo(target, { signal });
    } catch (error) {
      if (error.name === 'AbortError') return 'cancelled';
      throw error;
    }
    return 'saved';
  }

  const blob = await zip.blob();
  saveBlob(blob, zipName);
  return 'saved';
}

// True when the browser can stream the zip to disk instead of holding it in memory.
export function canStreamToDisk() {
  return typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function';
}
