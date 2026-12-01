<script>
  import { onMount } from 'svelte';
  import CartPanel from './components/CartPanel.svelte';
  import FilterPanel from './components/FilterPanel.svelte';
  import GeneratorDialog from './components/GeneratorDialog.svelte';
  import MergeDialog from './components/MergeDialog.svelte';
  import ModelCard from './components/ModelCard.svelte';
  import ModelViewer from './components/ModelViewer.svelte';
  import SetupPanel from './components/SetupPanel.svelte';
  import { createCart } from './lib/cart.svelte.js';
  import { GENERATORS } from './lib/generators.js';
  import { fetchStatus } from './lib/localApi.js';
  import {
    compareFootprints,
    displayedVersion,
    emptyFilters,
    facetCounts,
    filterModels,
    filtersFromHash,
    filtersToHash,
    indexModels,
    indexVersions,
    isClassicGrid,
    LIBRARY_URL,
    libraryUrl,
    versionsOf
  } from './lib/catalog.js';

  // How many cards to add each time the reader scrolls near the end of the grid.
  const PAGE_SIZE = 96;
  // How often to ask the local server about a library build that is running.
  const POLL_MS = 1500;

  let catalog = $state(null);
  let loadError = $state('');
  // The local server's status under `npm start`, or null for a static copy of the page (see localApi.js).
  let local = $state(null);
  let settingsOpen = $state(false);
  let filters = $state(emptyFilters());
  let viewingId = $state(null);
  let cartOpen = $state(false);
  // The generator whose dialog is open (see generators.js), or null.
  let generatorOpen = $state(null);
  // Values the generator dialog opens with, such as the size of a merged piece.
  let generatorValues = $state({});
  let mergeOpen = $state(false);
  let filtersOpen = $state(false);
  let visibleCount = $state(PAGE_SIZE);
  let sentinel = $state(null);

  const cart = createCart();

  const indexed = $derived(catalog ? indexModels(catalog.models, catalog.sets) : []);
  // Each result is the version of the block chosen in the "Version" filter section.
  const results = $derived(filterModels(indexed, filters).map((model) => displayedVersion(model, filters.versions)));
  // Every version of every block, by id. The queue and the viewer can hold any version.
  const versionsById = $derived(indexVersions(catalog?.models ?? []));
  const modelsById = $derived(new Map((catalog?.models ?? []).map((model) => [model.id, model])));
  const setsByCode = $derived(new Map((catalog?.sets ?? []).map((set) => [set.code, set])));
  const viewing = $derived(viewingId ? versionsById.get(viewingId) ?? null : null);
  const viewingVersions = $derived(viewing ? versionsOf(modelsById.get(viewing.baseId)) : []);
  // An alternate version links to its own set's PDF, such as the HG2 PDF.
  const viewingSet = $derived.by(() => {
    if (!viewing) return null;
    const set = setsByCode.get(viewing.set);
    const alternateSet = (catalog?.alternateSets ?? []).find((alternate) => alternate.code === viewing.versionSet);
    return alternateSet ? { ...set, pdf: alternateSet.pdf ?? set?.pdf } : set;
  });
  const viewingPosition = $derived(viewing ? results.findIndex((model) => model.baseId === viewing.baseId) : -1);
  const cartModels = $derived(cart.ids.map((id) => versionsById.get(id)).filter(Boolean));

  const counts = $derived({
    sets: facetCounts(indexed, filters, 'sets', (model) => [model.set]),
    purposes: facetCounts(indexed, filters, 'purposes', (model) => model.purposes),
    heights: facetCounts(indexed, filters, 'heights', (model) => [model.height]),
    footprints: facetCounts(indexed, filters, 'footprints', (model) => [model.footprint]),
    scale: facetCounts(indexed, filters, 'scale', (model) => [model.scale]),
    lock: facetCounts(indexed, filters, 'lock', (model) => [model.noLock ? 'nolock' : 'lock'])
  });

  const footprints = $derived([...new Set((catalog?.models ?? []).map((model) => model.footprint).filter(Boolean))].sort(compareFootprints));

  const activeFilterCount = $derived(
    filters.sets.size + filters.purposes.size + filters.heights.size + filters.footprints.size + (filters.scale !== 'any' ? 1 : 0) + (filters.lock !== 'any' ? 1 : 0)
  );

  // The setup form shows until the local server has settings and a library.
  const showSetup = $derived(!!local && (settingsOpen || !local.configured || !local.hasCatalog));
  const building = $derived(local?.build.status === 'running');

  onMount(() => {
    applyHash();
    window.addEventListener('hashchange', applyHash);
    (async () => {
      local = await fetchStatus();
      if (!local || local.hasCatalog) await loadCatalog();
    })();
    return () => window.removeEventListener('hashchange', applyHash);
  });

  async function loadCatalog() {
    try {
      const response = await fetch(`${LIBRARY_URL}catalog.json`, { cache: 'no-cache' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      catalog = await response.json();
      loadError = '';
      cart.keepOnly([...indexVersions(catalog.models).keys()]);
    } catch (error) {
      loadError = `The catalog could not be loaded (${error.message}).`;
    }
  }

  // While a library build runs, asks for its progress. The build writes the
  // catalog several times, so each new catalog is loaded as it appears.
  // When the build finishes, the settings close.
  $effect(() => {
    if (!building) return;
    let timer;
    let stopped = false;
    let loadedTime = local?.catalogTime ?? null;
    const poll = async () => {
      const next = await fetchStatus();
      if (stopped) return;
      if (next) {
        local = next;
        if (next.hasCatalog && next.catalogTime !== loadedTime) {
          loadedTime = next.catalogTime;
          await loadCatalog();
        }
        if (next.build.status === 'done' && next.hasCatalog) {
          settingsOpen = false;
          return;
        }
      }
      if (next?.build.status === 'running' || !next) timer = setTimeout(poll, POLL_MS);
    };
    timer = setTimeout(poll, POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  });

  // The local server makes a classic grid block the first time someone asks for
  // it. A HEAD request for each queued one starts that early, so the zip does
  // not wait for each conversion in turn.
  const prepared = new Set();
  $effect(() => {
    if (!local) return;
    for (const model of cartModels) {
      if (!isClassicGrid(model) || prepared.has(model.file)) continue;
      prepared.add(model.file);
      fetch(libraryUrl(model.file), { method: 'HEAD' }).catch(() => prepared.delete(model.file));
    }
  });

  // Keeps the URL in step with the search, so it can be bookmarked or shared.
  let lastHash = '';
  function applyHash() {
    if (location.hash === lastHash) return;
    lastHash = location.hash;
    const state = filtersFromHash(location.hash);
    filters = state.filters;
    viewingId = state.viewing;
  }

  $effect(() => {
    const hash = filtersToHash(filters, viewingId);
    if (hash !== lastHash) {
      lastHash = hash;
      history.replaceState(null, '', hash || location.pathname + location.search);
    }
  });

  // Start again at the top of the list whenever the filters change.
  $effect(() => {
    filters;
    visibleCount = PAGE_SIZE;
  });

  // Shows more cards when the end of the grid scrolls into view.
  $effect(() => {
    if (!sentinel) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) visibleCount += PAGE_SIZE;
      },
      { rootMargin: '800px' }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  });

  function updateFilters(next) {
    filters = next;
  }

  // Clearing the filters keeps the search text and the chosen versions.
  function clearFilters() {
    filters = { ...emptyFilters(), text: filters.text, versions: filters.versions };
  }

  function openGenerator(generator, values = {}) {
    generatorValues = values;
    generatorOpen = generator;
  }

  function stepViewing(offset) {
    const index = viewingPosition;
    if (index === -1) return;
    const next = results[(index + offset + results.length) % results.length];
    viewingId = next.id;
  }
</script>

<div class="app">
  <header class="topbar">
    <div class="brand">
      <span class="brand-mark" aria-hidden="true"></span>
      <div>
        <h1>Dungeon Blocks</h1>
        <p class="brand-sub">Model catalog</p>
      </div>
    </div>

    <label class="search">
      <span class="visually-hidden">Search models</span>
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></svg>
      <input
        type="search"
        placeholder="Search by name, set, code or tag, such as “tall door” or “MT1-012”"
        value={filters.text}
        oninput={(event) => (filters = { ...filters, text: event.currentTarget.value })}
      />
    </label>

    <div class="topbar-actions">
      <button class="button ghost grid-button" type="button" onclick={() => openGenerator(GENERATORS[0])} aria-label="Make a grid">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v16H4zM9.33 4v16M14.67 4v16M4 9.33h16M4 14.67h16" /></svg>
        <span>Make a grid</span>
      </button>
      <button class="button ghost grid-button" type="button" onclick={() => (mergeOpen = true)} disabled={!catalog} aria-label="Merge blocks">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 14h16v6H4zM6 14V8h5v6M13 14V5h5v9" /></svg>
        <span>Merge blocks</span>
      </button>
      {#if local && !showSetup}
        <button class="button ghost" type="button" onclick={() => (settingsOpen = true)}>Settings</button>
      {/if}
      <button class="button ghost filters-toggle" type="button" onclick={() => (filtersOpen = !filtersOpen)}>
        Filters{activeFilterCount ? ` (${activeFilterCount})` : ''}
      </button>
      <button class="button cart-button" type="button" onclick={() => (cartOpen = true)} aria-label="Open download queue">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m0 0-4.5-4.5M12 15l4.5-4.5M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" /></svg>
        <span>Queue</span>
        <span class="badge" class:empty={cart.count === 0}>{cart.count}</span>
      </button>
    </div>
  </header>

  {#if showSetup}
    <main class="setup-page">
      <SetupPanel status={local} onsaved={(status) => (local = status)} onclose={catalog && !building ? () => (settingsOpen = false) : null} />
    </main>
  {:else if loadError}
    <p class="notice error">{loadError}</p>
  {:else if !catalog}
    <p class="notice">Loading catalog…</p>
  {:else}
    <div class="layout">
      <aside class="sidebar" class:open={filtersOpen}>
        <FilterPanel {catalog} {filters} {counts} {footprints} onchange={updateFilters} onclear={clearFilters} />
      </aside>

      <main class="results">
        {#if building}
          <p class="library-update" aria-live="polite">Updating the library: {local.build.log.at(-1) ?? 'starting'}</p>
        {:else if local?.build.status === 'failed'}
          <p class="library-update error" role="alert">
            The library update failed. <button class="link" type="button" onclick={() => (settingsOpen = true)}>Show the details</button>
          </p>
        {/if}
        <div class="results-bar">
          <p>
            <strong>{results.length.toLocaleString()}</strong>
            {results.length === 1 ? 'model' : 'models'}
            {#if results.length !== catalog.models.length}<span class="muted">of {catalog.models.length.toLocaleString()}</span>{/if}
          </p>
          {#if results.length > 0}
            <button class="button ghost small" type="button" onclick={() => cart.addMany(results.map((model) => model.id))}>
              Queue all {results.length.toLocaleString()}
            </button>
          {/if}
        </div>

        {#if results.length === 0}
          <div class="empty-state">
            <p>No models match this search.</p>
            <button class="button ghost" type="button" onclick={() => (filters = { ...emptyFilters(), versions: filters.versions })}>Clear search and filters</button>
          </div>
        {:else}
          <ul class="grid">
            {#each results.slice(0, visibleCount) as model (model.id)}
              <li>
                <ModelCard
                  {model}
                  set={setsByCode.get(model.set)}
                  queued={cart.has(model.id)}
                  onview={() => (viewingId = model.id)}
                  ontoggle={() => cart.toggle(model.id)}
                />
              </li>
            {/each}
          </ul>
          {#if visibleCount < results.length}
            <div class="sentinel" bind:this={sentinel}>Loading more…</div>
          {/if}
        {/if}
      </main>
    </div>
  {/if}
</div>

{#if viewing}
  <ModelViewer
    model={viewing}
    set={viewingSet}
    versions={viewingVersions}
    queued={cart.has(viewing.id)}
    position={viewingPosition}
    total={results.length}
    onversion={(id) => (viewingId = id)}
    onclose={() => (viewingId = null)}
    ontoggle={() => cart.toggle(viewing.id)}
    onstep={stepViewing}
  />
{/if}

{#if mergeOpen && catalog}
  <!-- The grid maker can open on top of the merge dialog; the merge dialog then ignores keys. -->
  <MergeDialog
    {catalog}
    queueIds={cart.ids}
    covered={!!generatorOpen}
    onclose={() => (mergeOpen = false)}
    onmakegrid={(values) => openGenerator(GENERATORS[0], values)}
  />
{/if}

{#if generatorOpen}
  <GeneratorDialog generator={generatorOpen} initialValues={generatorValues} onclose={() => (generatorOpen = null)} />
{/if}

{#if cartOpen}
  <CartPanel
    models={cartModels}
    {setsByCode}
    onclose={() => (cartOpen = false)}
    onremove={(id) => cart.remove(id)}
    onclear={() => cart.clear()}
    onview={(id) => {
      cartOpen = false;
      viewingId = id;
    }}
  />
{/if}
