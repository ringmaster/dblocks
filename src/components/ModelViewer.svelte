<script>
  // A dialog with an interactive 3D view of one model and its details.
  // The STL is fetched here (so a progress bar can be shown) and then handed
  // to Online 3D Viewer as a File.
  //
  // "Colorize" colors the block from its picture in a Web Worker (see
  // lib/colorize.js). The colored versions are PLY files that the same viewer
  // shows; the reader switches between plain, full color and filaments, and the
  // standard and classic grid versions keep their colors.
  import { onMount, untrack } from 'svelte';
  import { fileNameOf, formatBytes, formatSize, isClassicGrid, libraryUrl, modelCode } from '../lib/catalog.js';
  import { colorizeJob, startColorize } from '../lib/colorize.js';
  import { formatTimeLeft, secondsLeft } from '../lib/colorizeProgress.js';
  import { createViewer } from '../lib/viewer.js';

  // `versions` lists every version of this block (see versionsOf). `onversion`
  // receives the id of the version the reader picks.
  let { model, set, versions, queued, position, total, onclose, ontoggle, onstep, onversion } = $props();

  let viewerElement = $state(null);
  let status = $state('loading'); // 'loading' | 'ready' | 'error'
  let progress = $state(0);
  // True while the local server makes a classic grid block it has not made before.
  let caching = $state(false);
  // How long the server may take to answer before the page says it is making the file.
  const CACHING_DELAY_MS = 400;
  let errorText = $state('');
  let showPicture = $state(false);
  let view = null; // from createViewer
  let loadController = null;
  let viewerReady = $state(false);
  // The block shown last, so switching between its versions and colors keeps the camera.
  let shownBaseId = null;

  // The coloring of this block: { baseId, status: 'running' | 'done' | 'error',
  // fraction, label, startedAt, triangles, hasClassic, result, error }, or null. Raw state,
  // because the result holds large ArrayBuffers.
  let coloring = $state.raw(null);
  let colorJob = null; // from startColorize
  let colorMode = $state('full'); // 'plain' | 'full' | 'filaments', once colored
  let now = $state(Date.now());
  let savingThreeMf = $state(false);
  const COLOR_MODES = [
    { mode: 'plain', label: 'Plain' },
    { mode: 'full', label: 'Full color' },
    { mode: 'filaments', label: 'Filaments' }
  ];

  const standardVersion = $derived(versions[0] ?? model);
  const classicVersion = $derived(versions.find((version) => isClassicGrid(version)) ?? null);
  const canColorize = $derived(Boolean(standardVersion.picture));
  // The colored version that matches the version on screen: 'standard', 'classic', or null for another version.
  const coloredKey = $derived(model.id === standardVersion.id ? 'standard' : isClassicGrid(model) ? 'classic' : null);
  const colored = $derived(coloring?.status === 'done' && coloring.baseId === model.baseId && colorMode !== 'plain' && coloredKey !== null);

  onMount(() => {
    let closed = false;
    document.body.classList.add('no-scroll');

    createViewer(viewerElement, {
      onLoaded: () => (status = 'ready'),
      onFailed: () => {
        status = 'error';
        errorText = 'The viewer could not read this STL file.';
      }
    }).then((created) => {
      if (closed) return created.destroy();
      view = created;
      viewerReady = true;
    });

    const ticker = setInterval(() => (now = Date.now()), 1000);

    return () => {
      closed = true;
      clearInterval(ticker);
      colorJob?.close();
      loadController?.abort();
      view?.destroy();
      document.body.classList.remove('no-scroll');
    };
  });

  // Another block ends the coloring of this one.
  $effect(() => {
    const baseId = model.baseId;
    untrack(() => {
      if (coloring && coloring.baseId !== baseId) stopColoring();
    });
  });

  // Loads the STL, or shows the colored version, whenever the model or the colors change.
  $effect(() => {
    if (!viewerReady) return;
    if (colored) showColored(model, coloredKey, colorMode);
    else load(model);
  });

  // True when the next model is a version of the block on screen, so the camera stays.
  function sameBlock(current) {
    const same = shownBaseId === current.baseId;
    shownBaseId = current.baseId;
    return same;
  }

  function showColored(current, key, mode) {
    loadController?.abort();
    const buffer = coloring.result.versions[key]?.[mode === 'full' ? 'fullColor' : 'filaments'];
    if (!buffer) return load(current);
    status = 'drawing';
    errorText = '';
    view.show([buffer], `${modelCode(current)} ${mode}.ply`, { keepCamera: sameBlock(current) });
  }

  function colorize() {
    stopColoring();
    const baseId = model.baseId;
    const job = colorizeJob(standardVersion, classicVersion);
    const started = startColorize(job, ({ fraction, label }) => {
      if (colorJob === started) coloring = { ...coloring, fraction, label };
    });
    colorJob = started;
    coloring = { baseId, status: 'running', fraction: 0, label: 'Starting', startedAt: Date.now(), triangles: standardVersion.triangles, hasClassic: Boolean(classicVersion) };
    started.result.then(
      (result) => {
        if (colorJob !== started) return;
        colorMode = 'full';
        coloring = { ...coloring, status: 'done', fraction: 1, result };
      },
      (error) => {
        if (colorJob !== started || error.name === 'AbortError') return;
        coloring = { ...coloring, status: 'error', error: error.message };
      }
    );
  }

  function stopColoring() {
    colorJob?.close();
    colorJob = null;
    coloring = null;
  }

  async function saveThreeMf() {
    savingThreeMf = true;
    try {
      const blob = await colorJob.threeMf(coloredKey);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `${modelCode(model)} ${model.name}${coloredKey === 'classic' ? ' (classic grid)' : ''} filaments.3mf`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    } catch (error) {
      if (error.name !== 'AbortError') coloring = { ...coloring, error: `The 3MF file was not made (${error.message}).` };
    } finally {
      savingThreeMf = false;
    }
  }

  async function load(current) {
    loadController?.abort();
    const controller = new AbortController();
    loadController = controller;
    status = 'loading';
    progress = 0;
    errorText = '';
    caching = false;
    const cachingTimer = isClassicGrid(current) ? setTimeout(() => (caching = true), CACHING_DELAY_MS) : null;
    try {
      const response = await fetch(libraryUrl(current.file), { signal: controller.signal });
      clearTimeout(cachingTimer);
      caching = false;
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const reader = response.body.getReader();
      const chunks = [];
      let received = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.byteLength;
        progress = current.bytes ? received / current.bytes : 0;
      }
      if (controller.signal.aborted) return;
      view.show(chunks, fileNameOf(current), { keepCamera: sameBlock(current) });
    } catch (error) {
      clearTimeout(cachingTimer);
      caching = false;
      if (error.name === 'AbortError') return;
      status = 'error';
      errorText = `The STL file could not be downloaded (${error.message}).`;
    }
  }

  function onkeydown(event) {
    if (event.key === 'Escape') onclose();
    else if (event.key === 'ArrowRight' && event.target.tagName !== 'INPUT') onstep(1);
    else if (event.key === 'ArrowLeft' && event.target.tagName !== 'INPUT') onstep(-1);
  }

  const code = $derived(modelCode(model));
</script>

<svelte:window {onkeydown} />

<div class="overlay" role="presentation" onclick={(event) => event.target === event.currentTarget && onclose()}>
  <div class="viewer-dialog" role="dialog" aria-modal="true" aria-labelledby="viewer-title">
    <div class="viewer-stage">
      <div class="viewer-canvas" bind:this={viewerElement}></div>
      {#if status === 'drawing'}
        <div class="viewer-status"><p>Drawing the colored model…</p></div>
      {:else if status === 'loading'}
        <div class="viewer-status">
          {#if caching}
            <p>Please wait, caching rendered classic base...</p>
          {:else}
            <p>Loading {formatBytes(model.bytes)}…</p>
          {/if}
          <div class="progress"><span style:width="{Math.round(progress * 100)}%"></span></div>
        </div>
      {:else if status === 'error'}
        <div class="viewer-status error"><p>{errorText}</p></div>
      {/if}
      {#if showPicture && model.picture}
        <img class="viewer-picture" src={libraryUrl(model.picture)} alt={`Painted ${model.name} from the set PDF`} />
      {/if}
      <p class="viewer-help">Drag to rotate · Scroll to zoom · Right-drag to pan</p>
      {#if total > 1 && position >= 0}
        <button class="nav prev" type="button" onclick={() => onstep(-1)} aria-label="Previous model">‹</button>
        <button class="nav next" type="button" onclick={() => onstep(1)} aria-label="Next model">›</button>
      {/if}
    </div>

    <aside class="viewer-info">
      <button class="close" type="button" onclick={onclose} aria-label="Close viewer">×</button>
      <div class="card-meta">
        <span class="set-tag" data-set={model.set}>{code || set?.name}</span>
        {#if model.scale === 'xl'}<span class="pill">XL</span>{/if}
        {#if position >= 0}<span class="muted small">{position + 1} of {total}</span>{/if}
      </div>
      <h2 id="viewer-title">{model.name}</h2>
      {#if model.variant}<p class="variant">{model.variant}</p>{/if}
      <p class="muted">{set?.name}{model.section ? ` · ${model.section}` : ''}</p>

      {#if versions.length > 1}
        <div class="segmented versions" role="group" aria-label="Version">
          {#each versions as version (version.id)}
            <button type="button" class:active={version.id === model.id} aria-pressed={version.id === model.id} onclick={() => onversion(version.id)}>
              {version.id === version.baseId ? 'Standard' : version.variant}
            </button>
          {/each}
        </div>
      {/if}

      {#if canColorize}
        <section class="colorize" aria-label="Colors">
          {#if coloring?.status === 'running'}
            <p class="small">{coloring.label}…</p>
            <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(coloring.fraction * 100)}>
              <span style:width="{Math.round(coloring.fraction * 100)}%"></span>
            </div>
            <p class="muted small colorize-time">
              {formatTimeLeft(secondsLeft(now - coloring.startedAt, coloring.fraction, coloring.triangles, coloring.hasClassic))}
              <button class="link small" type="button" onclick={stopColoring}>Cancel</button>
            </p>
          {:else if coloring?.status === 'done' && coloring.baseId === model.baseId}
            {#if coloredKey}
              <div class="segmented" role="group" aria-label="Colors">
                {#each COLOR_MODES as option (option.mode)}
                  <button type="button" class:active={colorMode === option.mode} aria-pressed={colorMode === option.mode} onclick={() => (colorMode = option.mode)}>
                    {option.label}
                  </button>
                {/each}
              </div>
              <ul class="filament-list">
                {#each coloring.result.filaments as filament, slot (filament.name)}
                  <li><span class="swatch" style:background={filament.hex}></span>{slot + 1}. {filament.name} <span class="muted">{Math.round(filament.share * 100)}%</span></li>
                {/each}
              </ul>
              <button class="button ghost small" type="button" onclick={saveThreeMf} disabled={savingThreeMf}>
                {savingThreeMf ? 'Making the 3MF…' : 'Download painted 3MF'}
              </button>
              <p class="muted small">
                Fit to the picture {(coloring.result.fit * 100).toFixed(1)}% · {coloring.result.scheme ? 'filaments from the set scheme' : 'filaments for this model alone'}
              </p>
              {#if coloring.error}<p class="error small">{coloring.error}</p>{/if}
            {:else}
              <p class="muted small">The colors are for the standard and classic grid versions.</p>
            {/if}
          {:else}
            <button class="button ghost" type="button" onclick={colorize} title="Color this block from its picture in the set PDF">Colorize</button>
            {#if coloring?.status === 'error'}<p class="error small">The block was not colored: {coloring.error}</p>{/if}
          {/if}
        </section>
      {/if}

      {#if model.picture}
        <button class="info-picture" type="button" onclick={() => (showPicture = !showPicture)} title="Show the painted picture over the 3D view">
          <img src={libraryUrl(model.picture)} alt="" />
          <span>{showPicture ? 'Hide painted picture' : 'Show painted picture'}</span>
        </button>
      {/if}

      <dl class="facts">
        <dt>Size</dt><dd>{formatSize(model.size)}</dd>
        <dt>Footprint</dt><dd>{model.footprint ?? '--'} squares</dd>
        <dt>Height</dt><dd class="capitalize">{model.height ?? '--'}</dd>
        <dt>Lock slot</dt><dd>{model.noLock ? 'None (NL)' : 'Standard'}</dd>
        <dt>Triangles</dt><dd>{model.triangles.toLocaleString()}</dd>
        <dt>File</dt><dd class="file-name">{fileNameOf(model)} · {formatBytes(model.bytes)}</dd>
      </dl>

      {#if model.tags.length}
        <ul class="tag-list">
          {#each model.tags as tag (tag)}<li>{tag}</li>{/each}
        </ul>
      {/if}

      <div class="viewer-actions">
        <a class="button" href={libraryUrl(model.file)} download={fileNameOf(model)}>Download STL</a>
        <button class="button ghost" class:queued type="button" onclick={ontoggle} aria-pressed={queued}>
          {queued ? 'Remove from queue' : 'Add to queue'}
        </button>
      </div>
      {#if set?.pdf}
        <a class="link small" href={libraryUrl(set.pdf)} target="_blank" rel="noopener">Open the set PDF</a>
      {/if}
    </aside>
  </div>
</div>
