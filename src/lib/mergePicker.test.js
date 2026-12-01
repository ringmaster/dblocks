import { describe, expect, it } from 'vitest';
import { indexVersions } from './catalog.js';
import { defaultSource, isMergeable, queuedBlocks } from './mergePicker.js';

const block = (id, footprint = '1x1', scale = 'standard', extra = {}) => ({
  id,
  set: 'HG',
  number: '001',
  name: id,
  footprint,
  scale,
  file: `sets/hg/stl/${id}.stl`,
  size: [35, 35, 20],
  tags: [],
  purposes: [],
  alternates: [],
  ...extra
});

const models = [
  block('hg-001', '1x1', 'standard', {
    alternates: [{ id: 'hg2-001', set: 'HG2', number: '001', label: 'Non-denominational', file: 'sets/hg2/stl/hg2-001.stl' }]
  }),
  block('hg-002'),
  block('cd-001', '3x3', 'xl'),
  block('hg-090', '1x2')
];
const versionsById = indexVersions(models);

describe('isMergeable', () => {
  it('accepts standard 1x1 blocks only', () => {
    expect(isMergeable(block('a'))).toBe(true);
    expect(isMergeable(block('b', '1x2'))).toBe(false);
    expect(isMergeable(block('c', '1x1', 'xl'))).toBe(false);
  });
});

describe('queuedBlocks', () => {
  it('offers each mergeable queued block once, in queue order', () => {
    const { blocks, skipped } = queuedBlocks(['hg-002', 'hg-001', 'hg-002'], versionsById);
    expect(blocks.map((b) => b.id)).toEqual(['hg-002', 'hg-001']);
    expect(skipped).toBe(0);
  });

  it('offers an alternate version as that version, with its own file', () => {
    const { blocks } = queuedBlocks(['hg2-001'], versionsById);
    expect(blocks.map((b) => [b.id, b.versionSet, b.file])).toEqual([['hg2-001', 'HG2', 'sets/hg2/stl/hg2-001.stl']]);
  });

  it('counts queued items that cannot be merged', () => {
    const { blocks, skipped } = queuedBlocks(['cd-001', 'hg-090', 'hg-001'], versionsById);
    expect(blocks.map((b) => b.id)).toEqual(['hg-001']);
    expect(skipped).toBe(2);
  });

  it('ignores ids that are no longer in the catalog', () => {
    expect(queuedBlocks(['gone'], versionsById)).toEqual({ blocks: [], skipped: 0 });
  });
});

describe('defaultSource', () => {
  it('opens on the queue when it holds a mergeable block, and on every block otherwise', () => {
    expect(defaultSource([block('a')])).toBe('queue');
    expect(defaultSource([])).toBe('all');
  });
});
