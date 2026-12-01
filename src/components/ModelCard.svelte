<script>
  import { fileNameOf, formatBytes, libraryUrl, modelCode } from '../lib/catalog.js';
  import Placeholder from './Placeholder.svelte';

  let { model, set, queued, onview, ontoggle } = $props();
  const code = $derived(modelCode(model));
  // The picture that has finished loading, so a card that gets a new model shows the box again.
  let loadedPicture = $state(null);
  const pictureLoaded = $derived(!!model.picture && loadedPicture === model.picture);
</script>

<article class="card" class:queued>
  <button class="card-picture" type="button" onclick={onview} aria-label={`View ${model.name} in 3D`}>
    <!-- The drawn box shows until the picture loads. The local server may cut the picture when it is first asked for. -->
    {#if !pictureLoaded}
      <Placeholder {model} />
    {/if}
    {#if model.picture}
      <img
        class:loading={!pictureLoaded}
        src={libraryUrl(model.picture)}
        alt=""
        loading="lazy"
        decoding="async"
        onload={() => (loadedPicture = model.picture)}
      />
    {/if}
    <span class="view-hint">View in 3D</span>
  </button>

  <div class="card-body">
    <div class="card-meta">
      <span class="set-tag" data-set={model.set} title={set?.name}>{code || set?.name}</span>
      {#if model.scale === 'xl'}<span class="pill">XL</span>{/if}
      {#if model.footprint}<span class="pill">{model.footprint}</span>{/if}
      {#if model.versionCount > 1}<span class="pill" title="Open the viewer to choose a version">{model.versionCount} versions</span>{/if}
    </div>
    <h3 class="card-title" title={model.name}>{model.name}</h3>
    {#if model.variant}<p class="variant">{model.variant}</p>{/if}
    <p class="card-sub">{Math.round(model.size[2])} mm tall · {formatBytes(model.bytes)}</p>
  </div>

  <div class="card-actions">
    <a class="icon-button" href={libraryUrl(model.file)} download={fileNameOf(model)} title="Download STL" aria-label={`Download ${model.name} STL`}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m0 0-4.5-4.5M12 15l4.5-4.5M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" /></svg>
    </a>
    <button class="queue-button" class:queued type="button" onclick={ontoggle} aria-pressed={queued}>
      {queued ? 'Queued ✓' : 'Add to queue'}
    </button>
  </div>
</article>
