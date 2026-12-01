// Runs the library build in a child process and keeps its progress for the page.
//
// The build reads and writes files synchronously for minutes at a time, so it
// runs in its own process (tools/build-library.js) and the web server stays
// responsive. Only one build runs at a time.

import { fork } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const builderPath = join(dirname(fileURLToPath(import.meta.url)), 'build-library.js');

// How many output lines the page can see.
export const LOG_LINES = 200;

// The command line for tools/build-library.js.
export function builderArgs({ stlFolder, organize, libraryFolder }) {
  return ['--source', stlFolder, '--library', libraryFolder, organize ? '--copy' : '--no-copy'];
}

// Starts tools/build-library.js. Returns a ChildProcess with stdout and stderr streams.
function forkBuilder(settings) {
  return fork(builderPath, builderArgs(settings), { silent: true });
}

// `spawn` starts a build for { stlFolder, organize, libraryFolder } and returns an
// EventEmitter with `stdout` and `stderr` streams that emits 'exit' (code) and
// 'error' (Error). Tests pass a fake one.
export function createLibraryRunner({ spawn = forkBuilder } = {}) {
  const state = { status: 'idle', log: [], error: null, startedAt: null, finishedAt: null };
  const listeners = new Set();

  function addOutput(text, partial) {
    const lines = (partial.text + text).split(/\r?\n/);
    partial.text = lines.pop();
    for (const line of lines) if (line.trim()) state.log.push(line);
    if (state.log.length > LOG_LINES) state.log.splice(0, state.log.length - LOG_LINES);
  }

  function finish(status, error) {
    if (state.status !== 'running') return;
    state.status = status;
    state.error = error;
    state.finishedAt = new Date().toISOString();
    for (const listener of listeners) listener(status);
  }

  return {
    // A copy of the state, so callers cannot change it.
    get state() {
      return { ...state, log: [...state.log] };
    },

    get running() {
      return state.status === 'running';
    },

    // Calls `listener(status)` when a build ends with 'done' or 'failed'.
    onFinish(listener) {
      listeners.add(listener);
    },

    // Starts a build. Returns false, and starts nothing, while a build is running.
    start(settings) {
      if (state.status === 'running') return false;
      Object.assign(state, { status: 'running', log: [], error: null, startedAt: new Date().toISOString(), finishedAt: null });
      let child;
      try {
        child = spawn(settings);
      } catch (error) {
        finish('failed', `The library build could not start: ${error.message}`);
        return true;
      }
      const out = { text: '' };
      const err = { text: '' };
      child.stdout?.setEncoding?.('utf8');
      child.stderr?.setEncoding?.('utf8');
      child.stdout?.on('data', (text) => addOutput(text, out));
      child.stderr?.on('data', (text) => addOutput(text, err));
      child.on('error', (error) => finish('failed', `The library build could not start: ${error.message}`));
      child.on('exit', (code) => {
        addOutput('\n', out);
        addOutput('\n', err);
        if (code === 0) finish('done', null);
        else finish('failed', `The library build stopped with exit code ${code}. The last lines of its output say why.`);
      });
      return true;
    }
  };
}
