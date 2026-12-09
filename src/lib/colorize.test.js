import { describe, expect, it } from 'vitest';
import { colorizeJob } from './colorize.js';

describe('colorizeJob', () => {
  const standard = { set: 'MJ', number: '177', name: 'Tall Water Angle', file: 'sets/mj/stl/MJ-177 Tall Water Angle.stl', bytes: 100, triangles: 2, picture: 'sets/mj/images/177.jpg' };

  it('gives the worker full URLs, since a worker resolves relative ones against its own script', () => {
    const job = colorizeJob(standard, { ...standard, file: 'sets/mj/stl-classic/MJ-177 (classic grid).stl', bytes: 120 }, 4, 'http://nas.local/dblocks/catalog.html#view=x');
    expect(job.stlUrl).toBe('http://nas.local/dblocks/library/sets/mj/stl/MJ-177%20Tall%20Water%20Angle.stl');
    expect(job.pictureUrl).toBe('http://nas.local/dblocks/library/sets/mj/images/177.jpg');
    expect(job.classicUrl).toBe('http://nas.local/dblocks/library/sets/mj/stl-classic/MJ-177%20(classic%20grid).stl');
    expect(job).toMatchObject({ title: 'MJ-177 Tall Water Angle', setCode: 'MJ', stlBytes: 100, classicBytes: 120, maxFilaments: 4 });
  });

  it('has no classic URL for a block without a classic grid version', () => {
    const job = colorizeJob(standard, null, 4, 'http://nas.local/catalog.html');
    expect(job.classicUrl).toBeNull();
    expect(job.classicBytes).toBe(0);
  });
});
