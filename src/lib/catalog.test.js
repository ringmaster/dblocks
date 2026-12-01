import { describe, expect, it } from 'vitest';
import {
  compareFootprints,
  displayedVersion,
  emptyFilters,
  facetCounts,
  filterModels,
  filtersFromHash,
  filtersToHash,
  formatBytes,
  indexModels,
  isClassicGrid,
  indexVersions,
  libraryUrl,
  modelCode,
  versionsOf
} from './catalog.js';

const sets = [
  { code: 'MT1', name: 'Medieval Town Part I' },
  { code: 'CD', name: 'Colossal Dungeon' },
  { code: 'BASE', name: 'Bases & Grids' }
];

function model(overrides) {
  return {
    id: 'x',
    set: 'MT1',
    number: '001',
    name: 'Thing',
    variant: null,
    noLock: true,
    scale: 'standard',
    section: null,
    file: 'sets/x/stl/x.stl',
    bytes: 100,
    triangles: 10,
    size: [35, 35, 20],
    height: 'flat',
    footprint: '1x1',
    purposes: ['floor'],
    tags: [],
    picture: null,
    ...overrides
  };
}

const models = [
  model({ id: 'door', name: 'Small Door Angle', number: '137', purposes: ['opening', 'wall'], height: 'tall', tags: ['small', 'door', 'angle'] }),
  model({ id: 'path', name: 'Path Angle', number: '012', purposes: ['floor', 'wall'], tags: ['path', 'angle'] }),
  model({ id: 'xl-wall', set: 'CD', name: 'Tall Wall', number: '072', scale: 'xl', footprint: '3x3', height: 'tall', purposes: ['wall'], section: 'High Walls', noLock: false }),
  model({ id: 'grid', set: 'BASE', number: null, name: 'Grid 4x4', footprint: '4x4', purposes: ['base'], noLock: false })
];
const indexed = indexModels(models, sets);
const ids = (list) => list.map((item) => item.id);

describe('filterModels', () => {
  it('returns everything with empty filters', () => {
    expect(ids(filterModels(indexed, emptyFilters()))).toEqual(['door', 'path', 'xl-wall', 'grid']);
  });

  it('needs every search word to match', () => {
    expect(ids(filterModels(indexed, { ...emptyFilters(), text: 'angle door' }))).toEqual(['door']);
    expect(ids(filterModels(indexed, { ...emptyFilters(), text: 'ANGLE' }))).toEqual(['door', 'path']);
  });

  it('searches codes, set names and PDF sections', () => {
    expect(ids(filterModels(indexed, { ...emptyFilters(), text: 'mt1-012' }))).toEqual(['path']);
    expect(ids(filterModels(indexed, { ...emptyFilters(), text: 'colossal' }))).toEqual(['xl-wall']);
    expect(ids(filterModels(indexed, { ...emptyFilters(), text: 'high walls' }))).toEqual(['xl-wall']);
  });

  it('filters by set, purpose, height and footprint', () => {
    expect(ids(filterModels(indexed, { ...emptyFilters(), sets: new Set(['CD']) }))).toEqual(['xl-wall']);
    expect(ids(filterModels(indexed, { ...emptyFilters(), purposes: new Set(['opening', 'base']) }))).toEqual(['door', 'grid']);
    expect(ids(filterModels(indexed, { ...emptyFilters(), heights: new Set(['tall']) }))).toEqual(['door', 'xl-wall']);
    expect(ids(filterModels(indexed, { ...emptyFilters(), footprints: new Set(['4x4']) }))).toEqual(['grid']);
  });

  it('filters by scale and lock slot', () => {
    expect(ids(filterModels(indexed, { ...emptyFilters(), scale: 'xl' }))).toEqual(['xl-wall']);
    expect(ids(filterModels(indexed, { ...emptyFilters(), lock: 'nolock' }))).toEqual(['door', 'path']);
    expect(ids(filterModels(indexed, { ...emptyFilters(), lock: 'lock' }))).toEqual(['xl-wall', 'grid']);
  });

  it('combines filters', () => {
    const filters = { ...emptyFilters(), text: 'wall', heights: new Set(['tall']), scale: 'standard' };
    expect(ids(filterModels(indexed, filters))).toEqual(['door']);
  });
});

describe('facetCounts', () => {
  it('counts each option while ignoring its own group', () => {
    const filters = { ...emptyFilters(), sets: new Set(['CD']), heights: new Set(['tall']) };
    const setCounts = facetCounts(indexed, filters, 'sets', (item) => [item.set]);
    // The set filter is ignored for set counts, but the height filter still applies.
    expect(Object.fromEntries(setCounts)).toEqual({ MT1: 1, CD: 1 });
  });

  it('skips missing values', () => {
    const counts = facetCounts(indexModels([model({ footprint: null })], sets), emptyFilters(), 'footprints', (item) => [item.footprint]);
    expect(counts.size).toBe(0);
  });
});

describe('URL hash', () => {
  it('round-trips the filters and the open model', () => {
    const filters = {
      ...emptyFilters(),
      text: 'tall door',
      sets: new Set(['MT1', 'CD']),
      purposes: new Set(['opening']),
      heights: new Set(['tall']),
      footprints: new Set(['1x1']),
      scale: 'xl',
      lock: 'nolock',
      versions: new Set(['HG2'])
    };
    const restored = filtersFromHash(filtersToHash(filters, 'door'));
    expect(restored.viewing).toBe('door');
    expect(restored.filters).toEqual(filters);
  });

  it('is empty for empty filters', () => {
    expect(filtersToHash(emptyFilters(), null)).toBe('');
    expect(filtersFromHash('').filters).toEqual(emptyFilters());
  });

  it('ignores unknown scale and lock values', () => {
    const { filters } = filtersFromHash('#scale=huge&lock=maybe');
    expect(filters.scale).toBe('any');
    expect(filters.lock).toBe('any');
  });
});

describe('formatting helpers', () => {
  it('formats byte counts', () => {
    expect(formatBytes(500)).toBe('500 B');
    expect(formatBytes(20884)).toBe('20 KB');
    expect(formatBytes(15955384)).toBe('15.2 MB');
    expect(formatBytes(3 * 1024 ** 3)).toBe('3.00 GB');
  });

  it('sorts footprints by area', () => {
    expect(['3x3', '1x2', '3x6', '1x1', '2x2'].sort(compareFootprints)).toEqual(['1x1', '1x2', '2x2', '3x3', '3x6']);
  });

  it('builds the printed model code', () => {
    expect(modelCode(models[0])).toBe('MT1-137');
    expect(modelCode(models[3])).toBe('');
    expect(modelCode(model({ set: 'LC', number: null }))).toBe('LC');
  });

  it('encodes each part of a library path', () => {
    expect(libraryUrl('sets/ud/stl/UD-001-NL-Wall #1.stl')).toBe('./library/sets/ud/stl/UD-001-NL-Wall%20%231.stl');
  });
});

describe('versions', () => {
  const alternate = {
    id: 'hg2-035-obelisk',
    set: 'HG2',
    of: 'HG',
    label: 'Non-denominational',
    number: '035',
    name: 'Obelisk',
    file: 'sets/hg2/stl/HG2-035-NL-Obelisk.stl',
    bytes: 200,
    picture: 'sets/hg2/images/035.jpg'
  };
  const obelisk = model({ id: 'hg-035-obelisk', set: 'HG', number: '035', name: 'Obelisk', alternates: [alternate] });
  const plain = model({ id: 'plain', alternates: [] });

  it('lists the standard block first, then each alternate with its own file', () => {
    const [standard, other] = versionsOf(obelisk);
    expect(standard).toMatchObject({ id: 'hg-035-obelisk', baseId: 'hg-035-obelisk', versionSet: 'HG', versionCount: 2, file: 'sets/x/stl/x.stl' });
    expect(other).toMatchObject({
      id: 'hg2-035-obelisk',
      baseId: 'hg-035-obelisk',
      set: 'HG',
      versionSet: 'HG2',
      variant: 'Non-denominational',
      versionCount: 2,
      file: alternate.file,
      bytes: 200,
      picture: alternate.picture,
      alternates: []
    });
  });

  it('treats a model without alternates as one version', () => {
    expect(versionsOf(plain)).toHaveLength(1);
    expect(versionsOf(model({ id: 'old' }))[0].versionCount).toBe(1);
  });

  it('indexes every version by id', () => {
    const byId = indexVersions([obelisk, plain]);
    expect([...byId.keys()]).toEqual(['hg-035-obelisk', 'hg2-035-obelisk', 'plain']);
  });

  it('shows the alternate only when its set is preferred', () => {
    expect(displayedVersion(obelisk, new Set()).id).toBe('hg-035-obelisk');
    expect(displayedVersion(obelisk, new Set(['HG2'])).id).toBe('hg2-035-obelisk');
    expect(displayedVersion(obelisk, new Set(['XX'])).id).toBe('hg-035-obelisk');
    expect(displayedVersion(plain, new Set(['HG2'])).id).toBe('plain');
  });

  it('prints the code of the alternate file', () => {
    const [standard, other] = versionsOf(obelisk);
    expect(modelCode(standard)).toBe('HG-035');
    expect(modelCode(other)).toBe('HG2-035');
  });

  it('prints the XL block code on its classic grid version', () => {
    const well = model({ id: 'cd-013-well-bucket', set: 'CD', number: '013', name: 'Well Bucket', scale: 'xl' });
    well.alternates = [{ ...well, id: 'cd-013-well-bucket-classic-grid', set: 'CLASSIC', codeSet: 'CD', of: 'XL', label: 'Classic grid', file: 'sets/cd/stl-classic/w.stl' }];
    const [standard, classic] = versionsOf(well);
    expect(modelCode(classic)).toBe('CD-013');
    expect(classic).toMatchObject({ set: 'CD', versionSet: 'CLASSIC', variant: 'Classic grid', file: 'sets/cd/stl-classic/w.stl' });
    expect(displayedVersion(well, new Set(['CLASSIC'])).id).toBe('cd-013-well-bucket-classic-grid');
    expect(modelCode(standard)).toBe('CD-013');
  });

  it('finds a block by its alternate code and label', () => {
    const list = indexModels([obelisk, plain], [{ code: 'HG', name: 'The Haunted Graveyard' }]);
    expect(ids(filterModels(list, { ...emptyFilters(), text: 'HG2-035' }))).toEqual(['hg-035-obelisk']);
    expect(ids(filterModels(list, { ...emptyFilters(), text: 'non-denominational' }))).toEqual(['hg-035-obelisk']);
  });
});

describe('isClassicGrid', () => {
  it('is true only for the classic grid version of an XL block', () => {
    expect(isClassicGrid({ set: 'CD', versionSet: 'CLASSIC' })).toBe(true);
    expect(isClassicGrid({ set: 'CLASSIC' })).toBe(true);
    expect(isClassicGrid({ set: 'CD', versionSet: 'CD' })).toBe(false);
    expect(isClassicGrid({ set: 'HG', versionSet: 'HG2' })).toBe(false);
  });
});
