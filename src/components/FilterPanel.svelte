<script>
  // The filter sidebar. It never changes `filters` in place; it calls
  // `onchange` with a new filters object.
  let { catalog, filters, counts, footprints, onchange, onclear } = $props();

  function toggle(group, value) {
    const next = new Set(filters[group]);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    onchange({ ...filters, [group]: next });
  }

  // Shows an alternate set's versions in place of the standard blocks, or stops doing so.
  function chooseVersion(code, useAlternate) {
    const next = new Set(filters.versions);
    if (useAlternate) next.add(code);
    else next.delete(code);
    onchange({ ...filters, versions: next });
  }

  const setNames = $derived(new Map(catalog.sets.map((set) => [set.code, set.name])));

  function choose(group, value) {
    onchange({ ...filters, [group]: filters[group] === value ? 'any' : value });
  }

  const hasFilters = $derived(
    filters.sets.size + filters.purposes.size + filters.heights.size + filters.footprints.size > 0 || filters.scale !== 'any' || filters.lock !== 'any'
  );
</script>

<div class="filters">
  <div class="filters-head">
    <h2>Filters</h2>
    {#if hasFilters}
      <button class="link" type="button" onclick={onclear}>Clear all</button>
    {/if}
  </div>

  <section>
    <h3>Set</h3>
    <ul class="option-list">
      {#each catalog.sets as set (set.code)}
        {@const count = counts.sets.get(set.code) ?? 0}
        <li>
          <label class="option" class:dim={count === 0 && !filters.sets.has(set.code)}>
            <input type="checkbox" checked={filters.sets.has(set.code)} onchange={() => toggle('sets', set.code)} />
            <span class="set-dot" data-set={set.code}></span>
            <span class="option-label">{set.name}</span>
            <span class="count">{count}</span>
          </label>
        </li>
      {/each}
    </ul>
  </section>

  {#each catalog.alternateSets ?? [] as alternate (alternate.code)}
    <section>
      <h3>{setNames.get(alternate.of) ?? alternate.of} version <span class="hint">{alternate.count} blocks differ</span></h3>
      <div class="segmented">
        <button type="button" class:active={!filters.versions.has(alternate.code)} onclick={() => chooseVersion(alternate.code, false)}>Standard</button>
        <button type="button" class:active={filters.versions.has(alternate.code)} onclick={() => chooseVersion(alternate.code, true)}>{alternate.label}</button>
      </div>
    </section>
  {/each}

  <section>
    <h3>Purpose</h3>
    <div class="chips">
      {#each catalog.purposes as purpose (purpose.id)}
        {@const count = counts.purposes.get(purpose.id) ?? 0}
        <button
          type="button"
          class="chip"
          class:active={filters.purposes.has(purpose.id)}
          class:dim={count === 0 && !filters.purposes.has(purpose.id)}
          aria-pressed={filters.purposes.has(purpose.id)}
          onclick={() => toggle('purposes', purpose.id)}
        >
          {purpose.label}<span class="chip-count">{count}</span>
        </button>
      {/each}
    </div>
  </section>

  <section>
    <h3>Height</h3>
    <div class="chips">
      {#each catalog.heights as height (height.id)}
        {@const count = counts.heights.get(height.id) ?? 0}
        <button
          type="button"
          class="chip"
          class:active={filters.heights.has(height.id)}
          class:dim={count === 0 && !filters.heights.has(height.id)}
          aria-pressed={filters.heights.has(height.id)}
          title={height.maxMm ? `Up to ${height.maxMm} mm tall` : 'Over 110 mm tall'}
          onclick={() => toggle('heights', height.id)}
        >
          {height.label}<span class="chip-count">{count}</span>
        </button>
      {/each}
    </div>
  </section>

  <section>
    <h3>Footprint <span class="hint">in 35 mm squares</span></h3>
    <div class="chips">
      {#each footprints as footprint (footprint)}
        {@const count = counts.footprints.get(footprint) ?? 0}
        <button
          type="button"
          class="chip"
          class:active={filters.footprints.has(footprint)}
          class:dim={count === 0 && !filters.footprints.has(footprint)}
          aria-pressed={filters.footprints.has(footprint)}
          onclick={() => toggle('footprints', footprint)}
        >
          {footprint}<span class="chip-count">{count}</span>
        </button>
      {/each}
    </div>
  </section>

  <section>
    <h3>Scale</h3>
    <div class="segmented">
      <button type="button" class:active={filters.scale === 'standard'} onclick={() => choose('scale', 'standard')}>
        Standard <span class="chip-count">{counts.scale.get('standard') ?? 0}</span>
      </button>
      <button type="button" class:active={filters.scale === 'xl'} onclick={() => choose('scale', 'xl')}>
        XL <span class="chip-count">{counts.scale.get('xl') ?? 0}</span>
      </button>
    </div>
  </section>

  <section>
    <h3>Lock slot</h3>
    <div class="segmented">
      <button type="button" class:active={filters.lock === 'nolock'} onclick={() => choose('lock', 'nolock')} title="“NL” files have no slot for the locking key">
        No lock <span class="chip-count">{counts.lock.get('nolock') ?? 0}</span>
      </button>
      <button type="button" class:active={filters.lock === 'lock'} onclick={() => choose('lock', 'lock')}>
        Other <span class="chip-count">{counts.lock.get('lock') ?? 0}</span>
      </button>
    </div>
  </section>
</div>
