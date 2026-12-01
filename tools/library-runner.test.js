import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { builderArgs, createLibraryRunner, LOG_LINES } from './library-runner.js';

// The fake child process has the parts of a ChildProcess the runner uses:
// `stdout` and `stderr` streams, and the 'exit' (code) and 'error' (Error) events.
function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  return child;
}

const settings = { stlFolder: '/stls', libraryFolder: '/library' };
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('createLibraryRunner', () => {
  it('starts with no build', () => {
    expect(createLibraryRunner({ spawn: vi.fn() }).state).toMatchObject({ status: 'idle', log: [], error: null });
  });

  it('runs a build, keeps its output lines, and reports success', async () => {
    const child = fakeChild();
    const spawn = vi.fn(() => child);
    const runner = createLibraryRunner({ spawn });
    const finished = vi.fn();
    runner.onFinish(finished);

    expect(runner.start(settings)).toBe(true);
    expect(spawn).toHaveBeenCalledWith(settings);
    expect(runner.running).toBe(true);

    child.stdout.write('Measuring STL files\n  measured 100');
    child.stdout.write(' of 200\n');
    child.stderr.write('  skipped CD-002: reason\n');
    await flush();
    child.emit('exit', 0);

    expect(runner.state).toMatchObject({ status: 'done', error: null, log: ['Measuring STL files', '  measured 100 of 200', '  skipped CD-002: reason'] });
    expect(runner.state.finishedAt).not.toBeNull();
    expect(finished).toHaveBeenCalledWith('done');
  });

  it('keeps a last line that has no line break', async () => {
    const child = fakeChild();
    const runner = createLibraryRunner({ spawn: () => child });
    runner.start(settings);
    child.stderr.write('Error: no such file');
    await flush();
    child.emit('exit', 1);
    expect(runner.state.log).toEqual(['Error: no such file']);
    expect(runner.state).toMatchObject({ status: 'failed', error: expect.stringMatching(/exit code 1/) });
  });

  it('refuses a second build while one runs, and allows one after', async () => {
    const children = [fakeChild(), fakeChild()];
    const spawn = vi.fn(() => children[spawn.mock.calls.length - 1]);
    const runner = createLibraryRunner({ spawn });
    runner.start(settings);
    expect(runner.start(settings)).toBe(false);
    expect(spawn).toHaveBeenCalledTimes(1);
    children[0].emit('exit', 0);
    expect(runner.start(settings)).toBe(true);
    expect(runner.state.log).toEqual([]);
  });

  it('reports a build that cannot start', () => {
    const child = fakeChild();
    const runner = createLibraryRunner({ spawn: () => child });
    runner.start(settings);
    child.emit('error', new Error('spawn ENOENT'));
    expect(runner.state).toMatchObject({ status: 'failed', error: expect.stringMatching(/could not start: spawn ENOENT/) });
  });

  it('reports a spawn that throws', () => {
    const runner = createLibraryRunner({
      spawn: () => {
        throw new Error('no memory');
      }
    });
    expect(runner.start(settings)).toBe(true);
    expect(runner.state).toMatchObject({ status: 'failed', error: expect.stringMatching(/no memory/) });
  });

  it(`keeps only the last ${LOG_LINES} lines`, async () => {
    const child = fakeChild();
    const runner = createLibraryRunner({ spawn: () => child });
    runner.start(settings);
    child.stdout.write(Array.from({ length: LOG_LINES + 5 }, (_, index) => `line ${index}`).join('\n') + '\n');
    await flush();
    expect(runner.state.log).toHaveLength(LOG_LINES);
    expect(runner.state.log[0]).toBe('line 5');
  });

  it('gives a copy of the state', () => {
    const runner = createLibraryRunner({ spawn: () => fakeChild() });
    runner.state.log.push('changed');
    runner.state.status = 'changed';
    expect(runner.state).toMatchObject({ status: 'idle', log: [] });
  });
});

describe('builderArgs', () => {
  it('passes --copy only when organize is on', () => {
    expect(builderArgs({ stlFolder: '/stls', organize: true, libraryFolder: '/library' })).toEqual(['--source', '/stls', '--library', '/library', '--copy']);
    expect(builderArgs({ stlFolder: '/stls', organize: false, libraryFolder: '/library' })).toEqual(['--source', '/stls', '--library', '/library', '--no-copy']);
  });
});
