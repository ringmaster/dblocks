import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOnDemand, createWorkQueue, ON_DEMAND_FILE } from './on-demand.js';

// The fakes stand in for the worker threads:
//   cutPage({ pdfPath, positionsPath, page, outDir }) writes the pictures on that page and resolves to { ok, count }
//   convert({ sourcePath, outputPath }) writes the converted block and resolves to { ok, ... }
// Either resolves to { ok: false, reason } when it cannot make the file.

const flush = () => new Promise((resolve) => setImmediate(resolve));

// A task that waits until release() is called.
function heldTask(result = { ok: true }) {
  let release;
  const done = new Promise((resolve) => (release = () => resolve(result)));
  const task = vi.fn(() => done);
  return { task, release };
}

describe('createWorkQueue', () => {
  it('runs one task per key and gives every caller the same result', async () => {
    const queue = createWorkQueue(2);
    const { task, release } = heldTask({ ok: true, count: 3 });
    const first = queue.run('a', task);
    const second = queue.run('a', task, { urgent: true });
    release();
    expect(await first).toEqual({ ok: true, count: 3 });
    expect(await second).toEqual({ ok: true, count: 3 });
    expect(task).toHaveBeenCalledTimes(1);
    expect(queue.size).toBe(0);
  });

  it('runs urgent tasks before idle ones', async () => {
    const queue = createWorkQueue(1);
    const order = [];
    const blocker = heldTask();
    queue.run('blocker', blocker.task, { urgent: true });
    queue.run('idle', async () => order.push('idle'));
    queue.run('urgent', async () => order.push('urgent'), { urgent: true });
    blocker.release();
    await flush();
    await flush();
    expect(order).toEqual(['urgent', 'idle']);
  });

  it('moves an idle task forward when it becomes urgent', async () => {
    const queue = createWorkQueue(1);
    const order = [];
    const blocker = heldTask();
    queue.run('blocker', blocker.task, { urgent: true });
    queue.run('first idle', async () => order.push('first idle'));
    queue.run('second idle', async () => order.push('second idle'));
    queue.run('second idle', null, { urgent: true });
    blocker.release();
    await flush();
    await flush();
    expect(order).toEqual(['second idle', 'first idle']);
  });

  it('keeps one slot free for urgent tasks', async () => {
    const queue = createWorkQueue(2);
    const idle = [heldTask(), heldTask()];
    queue.run('idle 1', idle[0].task);
    queue.run('idle 2', idle[1].task);
    await flush();
    expect(idle[0].task).toHaveBeenCalled();
    expect(idle[1].task).not.toHaveBeenCalled();
    const urgent = vi.fn(async () => ({ ok: true }));
    await queue.run('urgent', urgent, { urgent: true });
    expect(urgent).toHaveBeenCalled();
    idle[0].release();
    await flush();
    expect(idle[1].task).toHaveBeenCalled();
  });

  it('turns a task that throws into a failure', async () => {
    const queue = createWorkQueue(1);
    expect(await queue.run('bad', async () => {
      throw new Error('broken');
    })).toEqual({ ok: false, reason: 'broken' });
  });
});

describe('createOnDemand', () => {
  let library;
  let cutPage;
  let convert;
  let onDemand;

  const picturePath = 'sets/ts/images/004.jpg';
  const siblingPath = 'sets/ts/images/005.jpg';
  const classicPath = 'sets/cd/stl-classic/CD-001 (classic grid).stl';

  function writePlan(plan) {
    mkdirSync(join(library, '.cache'), { recursive: true });
    writeFileSync(join(library, ON_DEMAND_FILE), JSON.stringify(plan));
  }

  beforeEach(() => {
    library = mkdtempSync(join(tmpdir(), 'dblocks-on-demand-'));
    cutPage = vi.fn(async ({ outDir, page }) => {
      mkdirSync(outDir, { recursive: true });
      if (page === 3) {
        writeFileSync(join(outDir, '004.jpg'), 'picture');
        writeFileSync(join(outDir, '005.jpg'), 'picture');
      }
      return { ok: true, count: 2 };
    });
    convert = vi.fn(async ({ outputPath }) => {
      mkdirSync(dirname(outputPath), { recursive: true });
      writeFileSync(outputPath, 'solid');
      return { ok: true };
    });
    onDemand = createOnDemand({ concurrency: 2, cutPage, convert });
    writePlan({
      pictures: {
        [picturePath]: { pdfPath: '/stls/TS.pdf', positionsPath: '/stored/ts.json', page: 3 },
        [siblingPath]: { pdfPath: '/stls/TS.pdf', positionsPath: '/stored/ts.json', page: 3 }
      },
      classic: { [classicPath]: '/stls/CD-001.stl' }
    });
  });

  afterEach(() => {
    rmSync(library, { recursive: true, force: true });
  });

  it('makes nothing for a path the plan does not list', async () => {
    for (const path of ['sets/ts/images/999.jpg', 'catalog.json', '__proto__', 'constructor', 'toString']) {
      expect(await onDemand.make(library, path)).toBe(false);
    }
    expect(cutPage).not.toHaveBeenCalled();
    expect(convert).not.toHaveBeenCalled();
  });

  it('makes nothing without a plan, or with a broken one', async () => {
    rmSync(join(library, ON_DEMAND_FILE));
    expect(await onDemand.make(library, picturePath)).toBe(false);
    writeFileSync(join(library, ON_DEMAND_FILE), '{');
    expect(await onDemand.make(library, picturePath)).toBe(false);
    expect(onDemand.fill(library)).toBe(0);
  });

  it('cuts a picture from its page, once for all the pictures on that page', async () => {
    const results = await Promise.all([onDemand.make(library, picturePath), onDemand.make(library, siblingPath)]);
    expect(results).toEqual([true, true]);
    expect(cutPage).toHaveBeenCalledTimes(1);
    expect(cutPage).toHaveBeenCalledWith({ pdfPath: '/stls/TS.pdf', positionsPath: '/stored/ts.json', page: 3, outDir: join(library, 'sets/ts/images') });
  });

  it('converts a classic grid block from its source file', async () => {
    expect(await onDemand.make(library, classicPath)).toBe(true);
    expect(convert).toHaveBeenCalledWith({ sourcePath: '/stls/CD-001.stl', outputPath: join(library, classicPath) });
  });

  it('does not make a file that exists', async () => {
    mkdirSync(join(library, 'sets/cd/stl-classic'), { recursive: true });
    writeFileSync(join(library, classicPath), 'solid');
    expect(await onDemand.make(library, classicPath)).toBe(true);
    expect(convert).not.toHaveBeenCalled();
  });

  it('reports a failed job as a missing file', async () => {
    convert.mockResolvedValueOnce({ ok: false, reason: 'the cut removes more than half the block' });
    expect(await onDemand.make(library, classicPath)).toBe(false);
  });

  it('fills in every missing file once, and does not retry failures until the plan changes', async () => {
    convert.mockResolvedValue({ ok: false, reason: 'crashed' });
    expect(onDemand.fill(library)).toBe(2);
    await flush();
    await flush();
    expect(cutPage).toHaveBeenCalledTimes(1);
    expect(convert).toHaveBeenCalledTimes(1);
    expect(existsSync(join(library, picturePath))).toBe(true);

    expect(onDemand.fill(library)).toBe(0);

    // A new plan clears the failures.
    writePlan({ pictures: {}, classic: { [classicPath]: '/stls/CD-001-new.stl' } });
    expect(onDemand.fill(library)).toBe(1);
  });
});
