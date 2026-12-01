<script>
  // A dialog that merges 1x1 blocks from the catalog into one printable piece.
  // The reader picks blocks, places and turns them on a grid, and builds the
  // piece in the browser (see merge.js). The piece gets either a 1x1 plug under
  // each square, for the classic grid, or one plug under the whole piece, for the XL grid.
  import { onDestroy, onMount } from 'svelte';
  import { formatBytes, indexModels, indexVersions, libraryUrl, matchesText, modelCode } from '../lib/catalog.js';
  import { runMerge } from '../lib/merge.js';
  import { createBlockLoader } from '../lib/mergeBlocks.svelte.js';
  import {
    clearCell,
    countParts,
    createLayout,
    getCell,
    isFull,
    MAX_SIZE,
    MIN_SIZE,
    placeBlock,
    resizeLayout,
    rotateCell
  } from '../lib/mergeLayout.js';
  import { defaultSource, isMergeable, queuedBlocks } from '../lib/mergePicker.js';
  import { loadMergeState, saveMergeState } from '../lib/mergeStorage.js';
  import { createViewer } from '../lib/viewer.js';
  import Placeholder from './Placeholder.svelte';

  // `queueIds` are the ids in the download queue; the list can show only those blocks.
  // `covered` is true while another dialog is open on top, such as the grid maker.
  let { catalog, queueIds = [], covered = false, onclose, onmakegrid } = $props();

  // How many blocks the picker lists before the reader narrows the search.
  const PICKER_LIMIT = 120;
  const SQUARE_MM = 35;

  const saved = loadMergeState();
  let layout = $state.raw(saved.layout);
  let baseStyle = $state(saved.baseStyle);
  let brushId = $state(null);
  let selected = $state(null); // { col, row } or null
  let search = $state('');
  let setCode = $state('');
  let building = $state(false);
  let phase = $state('');
  let buildError = $state('');
  // Raw state: `result.layout` must stay the same object as `layout` for the comparison in `current`.
  let result = $state.raw(null); // { layout, baseStyle, url, fileName, bytes, gridUrl, gridFileName }
  let viewerElement = $state(null);
  let viewerStatus = $state('empty'); // 'empty' | 'loading' | 'ready' | 'error'
  let view = null;

  const blocks = createBlockLoader();

  // Every version of every block, by id, so a queued alternate such as an HG2 block can be placed.
  const modelsById = $derived(indexVersions(catalog.models));
  const allBlocks = $derived(catalog.models.filter(isMergeable));
  const queue = $derived(queuedBlocks(queueIds, modelsById));
  // Which blocks the list shows: 'queue' or 'all'. It opens on the queue when the queue holds a block that can be merged.
  // svelte-ignore state_referenced_locally
  let source = $state(defaultSource(queue.blocks));
  const candidates = $derived(source === 'queue' ? queue.blocks : allBlocks);
  const indexed = $derived(indexModels(candidates, catalog.sets));
  const setCodes = $derived([...new Set(candidates.map((model) => model.set))]);
  const matches = $derived(
    indexed.filter(({ model, haystack }) => (!setCode || model.set === setCode) && matchesText(haystack, search)).map(({ model }) => model)
  );
  const brush = $derived(brushId ? modelsById.get(brushId) : null);
  const placedIds = $derived([...new Set(layout.cells.filter(Boolean).map((cell) => cell.id))]);
  const placedErrors = $derived(placedIds.filter((id) => blocks.errors.has(id)).map((id) => blocks.errors.get(id)));
  const missingIds = $derived(placedIds.filter((id) => !modelsById.has(id)));
  const waiting = $derived(placedIds.filter((id) => modelsById.has(id) && !blocks.loaded.has(id) && !blocks.errors.has(id)).length);
  const parts = $derived(countParts(layout));
  const full = $derived(isFull(layout));
  const canBuild = $derived(!building && placedIds.length > 0 && waiting === 0 && placedErrors.length === 0 && missingIds.length === 0);
  // The result is only offered while the layout and base style are the ones it was built from.
  const current = $derived(result && result.layout === layout && result.baseStyle === baseStyle ? result : null);

  // saveMergeState only writes to localStorage.
  $effect(() => saveMergeState(layout, baseStyle));

  // Load every placed block, including a layout saved from an earlier visit.
  $effect(() => {
    for (const id of placedIds) {
      const model = modelsById.get(id);
      if (model) blocks.load(model);
    }
  });

  onMount(() => {
    let closed = false;
    document.body.classList.add('no-scroll');
    createViewer(viewerElement, {
      onLoaded: () => (viewerStatus = 'ready'),
      onFailed: () => (viewerStatus = 'error')
    }).then((created) => {
      if (closed) return created.destroy();
      view = created;
    });
    return () => {
      closed = true;
      view?.destroy();
      document.body.classList.remove('no-scroll');
    };
  });

  onDestroy(() => {
    revokeResult();
    blocks.destroy();
  });

  function revokeResult() {
    if (!result) return;
    URL.revokeObjectURL(result.url);
    if (result.gridUrl) URL.revokeObjectURL(result.gridUrl);
  }

  function setLayout(next) {
    layout = next;
    buildError = '';
  }

  function clickCell(col, row) {
    selected = { col, row };
    if (brushId) setLayout(placeBlock(layout, col, row, brushId, getCell(layout, col, row)?.rotation ?? 0));
  }

  // Changes one side of the grid and returns the value used, after it is kept inside the limits.
  function resize(axis, input) {
    const value = Math.min(MAX_SIZE, Math.max(MIN_SIZE, Math.round(Number(input)) || MIN_SIZE));
    const cols = axis === 'cols' ? value : layout.cols;
    const rows = axis === 'rows' ? value : layout.rows;
    setLayout(resizeLayout(layout, cols, rows));
    if (selected && (selected.col >= cols || selected.row >= rows)) selected = null;
    return value;
  }

  function turnSelected() {
    if (selected) setLayout(rotateCell(layout, selected.col, selected.row));
  }

  function clearSelected() {
    if (selected) setLayout(clearCell(layout, selected.col, selected.row));
  }

  function fillEmpty() {
    if (!brushId) return;
    let next = layout;
    for (let row = 0; row < layout.rows; row++) {
      for (let col = 0; col < layout.cols; col++) {
        if (!getCell(next, col, row)) next = placeBlock(next, col, row, brushId);
      }
    }
    setLayout(next);
  }

  function clearAll() {
    setLayout(createLayout(layout.cols, layout.rows));
    selected = null;
  }

  async function build() {
    const builtLayout = layout;
    const builtStyle = baseStyle;
    building = true;
    buildError = '';
    phase = 'Starting';
    try {
      const meshes = new Map(placedIds.map((id) => [id, blocks.loaded.get(id).triangles]));
      const { pieceStl, gridStl } = await runMerge(builtLayout, meshes, builtStyle, (label) => (phase = label));
      const size = `${builtLayout.cols}x${builtLayout.rows}`;
      revokeResult();
      result = {
        layout: builtLayout,
        baseStyle: builtStyle,
        url: URL.createObjectURL(new Blob([pieceStl], { type: 'model/stl' })),
        fileName: `Merged ${size} ${builtStyle === 'cells' ? '1x1 plugs' : 'XL plug'}.stl`,
        bytes: pieceStl.byteLength,
        gridUrl: gridStl ? URL.createObjectURL(new Blob([gridStl], { type: 'model/stl' })) : null,
        gridFileName: `XL grid ${size}.stl`
      };
      viewerStatus = 'loading';
      view?.show([pieceStl], result.fileName);
    } catch (error) {
      buildError = error.message;
    } finally {
      building = false;
    }
  }

  function onkeydown(event) {
    if (covered) return;
    if (event.key === 'Escape') return onclose();
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;
    if (!selected) return;
    if (event.key === 'r' || event.key === 'R') {
      turnSelected();
      event.preventDefault();
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      clearSelected();
      event.preventDefault();
    }
  }

  function cellLabel(placement, col, row) {
    const where = `Square ${col + 1} across, ${row + 1} deep`;
    if (!placement) return `${where}: empty`;
    const model = modelsById.get(placement.id);
    return `${where}: ${model ? `${modelCode(model)} ${model.name}` : placement.id}, turned ${placement.rotation * 90} degrees`;
  }
</script>

<svelte:window {onkeydown} />

<div class="overlay" role="presentation" onclick={(event) => event.target === event.currentTarget && onclose()}>
  <div class="merge-dialog" role="dialog" aria-modal="true" aria-labelledby="merge-title">
    <section class="merge-picker" aria-label="1x1 blocks">
      <h3>1x1 blocks</h3>
      <div class="merge-source" role="radiogroup" aria-label="Blocks to list">
        <label class={{ chosen: source === 'queue', disabled: queue.blocks.length === 0 }}>
          <input type="radio" name="merge-source" value="queue" bind:group={source} disabled={queue.blocks.length === 0} onchange={() => (setCode = '')} />
          Queue ({queue.blocks.length})
        </label>
        <label class={{ chosen: source === 'all' }}>
          <input type="radio" name="merge-source" value="all" bind:group={source} onchange={() => (setCode = '')} />
          All
        </label>
      </div>
      {#if source === 'queue' && queue.skipped > 0}
        <p class="muted small">{queue.skipped} queued {queue.skipped === 1 ? 'item is' : 'items are'} not a 1x1 block and cannot be merged.</p>
      {:else if queue.blocks.length === 0}
        <p class="muted small">Add 1x1 blocks to the queue to list only those here.</p>
      {/if}
      <input class="merge-search" type="search" placeholder="Search name or code" bind:value={search} aria-label="Search 1x1 blocks" />
      <select class="merge-select" bind:value={setCode} aria-label="Set">
        <option value="">All sets</option>
        {#each setCodes as code (code)}
          <option value={code}>{catalog.sets.find((set) => set.code === code)?.name ?? code}</option>
        {/each}
      </select>
      <p class="muted small">
        {matches.length > PICKER_LIMIT ? `First ${PICKER_LIMIT} of ${matches.length}. Search to narrow the list.` : `${matches.length} blocks`}
      </p>
      <ul class="merge-picks">
        {#each matches.slice(0, PICKER_LIMIT) as model (model.id)}
          <li>
            <button
              type="button"
              class={['merge-pick', { chosen: brushId === model.id }]}
              aria-pressed={brushId === model.id}
              onclick={() => (brushId = brushId === model.id ? null : model.id)}
            >
              {#if model.picture}
                <img src={libraryUrl(model.picture)} alt="" loading="lazy" decoding="async" />
              {:else}
                <Placeholder {model} />
              {/if}
              <span class="set-tag" data-set={model.set}>{modelCode(model)}</span>
              <span class="merge-pick-name">{model.name}</span>
            </button>
          </li>
        {/each}
      </ul>
    </section>

    <section class="merge-editor">
      <button class="close" type="button" onclick={onclose} aria-label="Close">×</button>
      <h2 id="merge-title">Merge blocks</h2>
      <p class="muted">Place 1x1 blocks on a grid and join them into one piece to print.</p>

      <div class="merge-size">
        <label class="generator-field">
          <span>Squares across <span class="hint">{MIN_SIZE} to {MAX_SIZE}</span></span>
          <input
            type="number"
            min={MIN_SIZE}
            max={MAX_SIZE}
            value={layout.cols}
            onchange={(event) => (event.currentTarget.value = resize('cols', event.currentTarget.value))}
          />
        </label>
        <label class="generator-field">
          <span>Squares deep <span class="hint">{MIN_SIZE} to {MAX_SIZE}</span></span>
          <input
            type="number"
            min={MIN_SIZE}
            max={MAX_SIZE}
            value={layout.rows}
            onchange={(event) => (event.currentTarget.value = resize('rows', event.currentTarget.value))}
          />
        </label>
      </div>

      <p class="small muted">
        {#if brush}
          Click a square to place <strong>{modelCode(brush)} {brush.name}</strong>.
        {:else}
          Choose a block in the list, then click a square to place it.
        {/if}
        Select a placed block and press R to turn it, or Delete to remove it.
      </p>

      <div class="merge-grid" style:--cols={layout.cols}>
        {#each layout.cells as placement, index (index)}
          {@const col = index % layout.cols}
          {@const row = Math.floor(index / layout.cols)}
          {@const block = placement ? blocks.loaded.get(placement.id) : null}
          {@const isSelected = selected?.col === col && selected?.row === row}
          <button
            type="button"
            class={['merge-cell', { selected: isSelected, empty: !placement, failed: placement && blocks.errors.has(placement.id) }]}
            aria-label={cellLabel(placement, col, row)}
            aria-pressed={isSelected}
            onclick={() => clickCell(col, row)}
          >
            {#if block}
              <img src={block.topUrl} alt="" style:transform={`rotate(${placement.rotation * 90}deg)`} />
            {:else if placement}
              <span class="merge-cell-wait">{blocks.errors.has(placement.id) ? '!' : '…'}</span>
            {/if}
            {#if placement}
              <span class="merge-cell-code">{modelsById.has(placement.id) ? modelCode(modelsById.get(placement.id)) : '?'}</span>
            {/if}
          </button>
        {/each}
      </div>
      <p class="merge-edge muted small">Front edge</p>

      <div class="merge-actions">
        <button class="button ghost small" type="button" onclick={turnSelected} disabled={!selected || !getCell(layout, selected.col, selected.row)}>
          Turn 90° (R)
        </button>
        <button class="button ghost small" type="button" onclick={clearSelected} disabled={!selected || !getCell(layout, selected.col, selected.row)}>
          Remove
        </button>
        <button class="button ghost small" type="button" onclick={fillEmpty} disabled={!brushId}>Fill empty squares</button>
        <button class="button ghost small" type="button" onclick={clearAll} disabled={placedIds.length === 0}>Clear all</button>
      </div>

      <fieldset class="merge-base">
        <legend>Base</legend>
        <label class="generator-check">
          <input type="radio" name="merge-base" value="cells" bind:group={baseStyle} />
          <span>A 1x1 plug under each square, for the classic grid</span>
        </label>
        <label class="generator-check">
          <input type="radio" name="merge-base" value="xl" bind:group={baseStyle} />
          <span>One plug under the whole piece, for the XL grid</span>
        </label>
      </fieldset>

      {#if placedIds.length > 0 && !full}
        <p class="muted small">
          Empty squares get no base, so a separate 1x1 block can stand in them on the classic grid.
          {#if baseStyle === 'xl'}On the XL grid nothing holds a block in an empty square, so no XL grid is offered.{/if}
        </p>
      {/if}
      {#if parts > 1}
        <p class="muted small">The blocks make {parts} separate parts, because some touch only at a corner or not at all. Each part prints on its own.</p>
      {/if}
      {#each placedErrors as message (message)}
        <p class="merge-error error">{message}</p>
      {/each}
      {#if missingIds.length > 0}
        <p class="merge-error error">These blocks are no longer in the catalog: {missingIds.join(', ')}</p>
      {/if}
      {#if buildError}
        <p class="merge-error error" role="alert">{buildError}</p>
      {/if}
    </section>

    <section class="merge-result">
      <div class="viewer-stage merge-stage">
        <div class="viewer-canvas" bind:this={viewerElement}></div>
        {#if building}
          <div class="viewer-status"><p>{phase}…</p></div>
        {:else if !current}
          <div class="viewer-status"><p>Build the piece to see it here.</p></div>
        {:else if viewerStatus === 'loading'}
          <div class="viewer-status"><p>Showing the piece…</p></div>
        {:else if viewerStatus === 'error'}
          <div class="viewer-status error"><p>The viewer could not show the piece. The download still works.</p></div>
        {/if}
      </div>
      <div class="merge-result-info">
        <button class={['button wide', { ghost: current }]} type="button" onclick={build} disabled={!canBuild}>
          {#if building}Building…{:else if waiting > 0}Loading {waiting} {waiting === 1 ? 'block' : 'blocks'}…{:else}Build the piece{/if}
        </button>
        {#if current}
          <dl class="facts">
            <dt>Size</dt>
            <dd>{current.layout.cols * SQUARE_MM} × {current.layout.rows * SQUARE_MM} mm</dd>
            <dt>File</dt>
            <dd class="file-name">{current.fileName} · {formatBytes(current.bytes)}</dd>
          </dl>
          <a class="button wide" href={current.url} download={current.fileName}>Download the piece</a>
          {#if current.baseStyle === 'cells'}
            <button class="button ghost wide" type="button" onclick={() => onmakegrid({ Width: current.layout.cols, Height: current.layout.rows })}>
              Make a matching grid
            </button>
          {:else if current.gridUrl}
            <a class="button ghost wide" href={current.gridUrl} download={current.gridFileName}>Download a matching XL grid</a>
          {/if}
        {/if}
        <p class="muted small">The piece is made in your browser. A 3x4 piece takes about 20 seconds and is over 100 MB.</p>
      </div>
    </section>
  </div>
</div>
