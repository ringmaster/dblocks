// Search and filter logic for the catalog page. No DOM or Svelte code here,
// so it can be tested on its own.
//
// A model comes from library/catalog.json and looks like:
//   { id, set, number, name, variant, noLock, scale, section, file, bytes,
//     triangles, size: [x, y, z], height, footprint, purposes: [], tags: [], picture,
//     alternates: [] }
//
// `alternates` holds other versions of the same block from an alternate set,
// such as the non-denominational Haunted Graveyard (HG2). Each alternate has the
// same fields as a model, plus `of` (the set it replaces blocks in) and `label`.
// The classic grid versions of XL blocks are alternates too: their `set` is
// "CLASSIC", `of` is "XL", and `codeSet` is the XL block's own set.

export const LIBRARY_URL = './library/';

// The set code of the classic grid versions of XL blocks.
export const CLASSIC_GRID_SET = 'CLASSIC';

// True for the classic grid version of an XL block, which the local server may
// have to make the first time it is asked for.
export function isClassicGrid(model) {
  return (model.versionSet ?? model.set) === CLASSIC_GRID_SET;
}

// The filter state. Empty sets mean "no restriction".
export function emptyFilters() {
  return {
    text: '',
    sets: new Set(),
    purposes: new Set(),
    heights: new Set(),
    footprints: new Set(),
    scale: 'any', // 'any' | 'standard' | 'xl'
    lock: 'any', // 'any' | 'lock' | 'nolock'
    // The alternate set codes, such as "HG2", whose versions to show in place of
    // the standard blocks. This chooses a version; it does not hide any model.
    versions: new Set()
  };
}

// Builds the lowercase text that the search box matches against.
export function searchText(model, setName) {
  return [
    model.name,
    model.set,
    model.number ? `${model.set}-${model.number}` : '',
    model.number ?? '',
    setName ?? '',
    model.section ?? '',
    model.variant ?? '',
    model.footprint ?? '',
    model.height ?? '',
    ...model.tags,
    ...model.purposes,
    ...(model.alternates ?? []).flatMap((alternate) => [alternate.set, alternate.number ? `${alternate.set}-${alternate.number}` : '', alternate.label])
  ]
    .join(' ')
    .toLowerCase();
}

// Every word typed in the search box must appear somewhere in the model's search text.
export function matchesText(haystack, text) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return words.every((word) => haystack.includes(word));
}

// Returns true when `model` passes every filter.
// `ignore` names one filter group to skip, which facetCounts uses to count
// what each option in that group would show.
export function matchesFilters(model, haystack, filters, ignore = null) {
  if (ignore !== 'text' && filters.text && !matchesText(haystack, filters.text)) return false;
  if (ignore !== 'sets' && filters.sets.size > 0 && !filters.sets.has(model.set)) return false;
  if (ignore !== 'purposes' && filters.purposes.size > 0 && !model.purposes.some((id) => filters.purposes.has(id))) return false;
  if (ignore !== 'heights' && filters.heights.size > 0 && !filters.heights.has(model.height)) return false;
  if (ignore !== 'footprints' && filters.footprints.size > 0 && !filters.footprints.has(model.footprint)) return false;
  if (ignore !== 'scale' && filters.scale !== 'any' && model.scale !== filters.scale) return false;
  if (ignore !== 'lock' && filters.lock === 'nolock' && !model.noLock) return false;
  if (ignore !== 'lock' && filters.lock === 'lock' && model.noLock) return false;
  return true;
}

// Prepares models for fast filtering: each gets its search text once.
export function indexModels(models, sets) {
  const setNames = new Map(sets.map((set) => [set.code, set.name]));
  return models.map((model) => ({ model, haystack: searchText(model, setNames.get(model.set)) }));
}

export function filterModels(indexed, filters) {
  return indexed.filter(({ model, haystack }) => matchesFilters(model, haystack, filters)).map(({ model }) => model);
}

// For one filter group, counts how many models each option would show,
// given all the other active filters. `valuesOf` returns the option ids of a model.
export function facetCounts(indexed, filters, group, valuesOf) {
  const counts = new Map();
  for (const { model, haystack } of indexed) {
    if (!matchesFilters(model, haystack, filters, group)) continue;
    for (const value of valuesOf(model)) {
      if (value == null) continue;
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
  }
  return counts;
}

// Returns every version of a model: the standard block first, then its alternates.
// Each version is a full model that the card, viewer and queue can use as is:
//   baseId        the id of the standard block, shared by all its versions
//   versionSet    the set code the file comes from, such as "HG" or "HG2"
//   versionCount  how many versions the block has
// An alternate keeps the standard block's set, so it is listed and zipped with it,
// and its `variant` is the version label.
export function versionsOf(model) {
  const alternates = model.alternates ?? [];
  const versionCount = alternates.length + 1;
  const standard = { ...model, baseId: model.id, versionSet: model.set, versionCount };
  return [
    standard,
    ...alternates.map((alternate) => ({
      ...model,
      ...alternate,
      set: model.set,
      variant: alternate.label,
      alternates: [],
      baseId: model.id,
      versionSet: alternate.set,
      versionCount
    }))
  ];
}

// Maps every version id, standard and alternate, to its version.
export function indexVersions(models) {
  const byId = new Map();
  for (const model of models) {
    for (const version of versionsOf(model)) byId.set(version.id, version);
  }
  return byId;
}

// The version to show for a model: the first alternate whose set is in
// `preferredSets`, or else the standard block.
export function displayedVersion(model, preferredSets) {
  const versions = versionsOf(model);
  return versions.find((version) => preferredSets.has(version.versionSet) && version.id !== model.id) ?? versions[0];
}

// Sorts footprints such as "1x1", "1x2", "3x3", "3x6" by area, then by shape.
export function compareFootprints(a, b) {
  const [a1, a2] = a.split('x').map(Number);
  const [b1, b2] = b.split('x').map(Number);
  return a1 * a2 - b1 * b2 || a1 - b1;
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function formatSize(size) {
  return size.map((mm) => Math.round(mm)).join(' × ') + ' mm';
}

// The code printed on the block, for example "MT1-012". Unnumbered files have none.
// An alternate version shows the code of its own file, such as "HG2-035".
// A classic grid version has `codeSet`, and shows its XL block's code, such as "CD-013".
export function modelCode(model) {
  const set = model.codeSet ?? model.versionSet ?? model.set;
  return model.number ? `${set}-${model.number}` : set === 'BASE' ? '' : set;
}

// URLs in the library contain spaces and other characters, so each path part is encoded.
export function libraryUrl(path) {
  return LIBRARY_URL + path.split('/').map(encodeURIComponent).join('/');
}

export function fileNameOf(model) {
  return model.file.split('/').pop();
}

// Serializes the filters into a URL hash, so a search can be bookmarked or shared.
export function filtersToHash(filters, viewing) {
  const params = new URLSearchParams();
  if (filters.text) params.set('q', filters.text);
  if (filters.sets.size) params.set('set', [...filters.sets].join(','));
  if (filters.purposes.size) params.set('use', [...filters.purposes].join(','));
  if (filters.heights.size) params.set('height', [...filters.heights].join(','));
  if (filters.footprints.size) params.set('foot', [...filters.footprints].join(','));
  if (filters.scale !== 'any') params.set('scale', filters.scale);
  if (filters.lock !== 'any') params.set('lock', filters.lock);
  if (filters.versions.size) params.set('version', [...filters.versions].join(','));
  if (viewing) params.set('view', viewing);
  const text = params.toString();
  return text ? `#${text}` : '';
}

export function filtersFromHash(hash) {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const list = (key) => new Set((params.get(key) ?? '').split(',').filter(Boolean));
  const filters = emptyFilters();
  filters.text = params.get('q') ?? '';
  filters.sets = list('set');
  filters.purposes = list('use');
  filters.heights = list('height');
  filters.footprints = list('foot');
  filters.scale = ['standard', 'xl'].includes(params.get('scale')) ? params.get('scale') : 'any';
  filters.lock = ['lock', 'nolock'].includes(params.get('lock')) ? params.get('lock') : 'any';
  filters.versions = list('version');
  return { filters, viewing: params.get('view') };
}
