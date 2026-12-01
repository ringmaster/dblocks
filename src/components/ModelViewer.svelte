<script>
  // A dialog with an interactive 3D view of one model and its details.
  // The STL is fetched here (so a progress bar can be shown) and then handed
  // to Online 3D Viewer as a File.
  import { onMount } from 'svelte';
  import { fileNameOf, formatBytes, formatSize, isClassicGrid, libraryUrl, modelCode } from '../lib/catalog.js';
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

    return () => {
      closed = true;
      loadController?.abort();
      view?.destroy();
      document.body.classList.remove('no-scroll');
    };
  });

  // Loads the STL whenever the model changes.
  $effect(() => {
    if (viewerReady) load(model);
  });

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
      view.show(chunks, fileNameOf(current));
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
      {#if status === 'loading'}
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
