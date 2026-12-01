<script>
  // The download queue. "Download zip" builds one zip of every queued STL.
  import { fileNameOf, formatBytes, libraryUrl, modelCode } from '../lib/catalog.js';
  import { canStreamToDisk, downloadAsZip } from '../lib/zip.js';

  let { models, setsByCode, onclose, onremove, onclear, onview } = $props();

  // Above this size, browsers that build the zip in memory may run out of memory.
  const MEMORY_WARNING_BYTES = 1.5 * 1024 * 1024 * 1024;

  let phase = $state('idle'); // 'idle' | 'working' | 'done' | 'error'
  let progress = $state(null);
  let message = $state('');
  let controller = null;

  const totalBytes = $derived(models.reduce((sum, model) => sum + model.bytes, 0));
  const streams = canStreamToDisk();

  // Two models can share a file name across sets, so each set gets its own folder in the zip.
  function zipItems() {
    return models.map((model) => ({
      url: libraryUrl(model.file),
      name: `${setsByCode.get(model.set)?.name ?? model.set}/${fileNameOf(model)}`,
      bytes: model.bytes
    }));
  }

  async function checkout() {
    controller = new AbortController();
    phase = 'working';
    message = '';
    progress = { fileIndex: 0, fileCount: models.length, doneBytes: 0, totalBytes, currentName: '' };
    const stamp = new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD in local time
    try {
      const result = await downloadAsZip(zipItems(), `dungeon-blocks-${stamp}.zip`, (update) => (progress = update), controller.signal);
      phase = result === 'saved' ? 'done' : 'idle';
      message = result === 'saved' ? `Saved ${models.length} files.` : '';
    } catch (error) {
      phase = 'error';
      message = error.message;
    }
  }

  function cancel() {
    controller?.abort();
    phase = 'idle';
  }

  function onkeydown(event) {
    if (event.key === 'Escape' && phase !== 'working') onclose();
  }
</script>

<svelte:window {onkeydown} />

<div class="overlay" role="presentation" onclick={(event) => event.target === event.currentTarget && phase !== 'working' && onclose()}>
  <div class="cart" role="dialog" aria-modal="true" aria-labelledby="cart-title">
    <header class="cart-head">
      <h2 id="cart-title">Download queue</h2>
      <button class="close" type="button" onclick={onclose} aria-label="Close download queue" disabled={phase === 'working'}>×</button>
    </header>

    {#if models.length === 0}
      <p class="muted cart-empty">The queue is empty. Use “Add to queue” on any model.</p>
    {:else}
      <ul class="cart-list">
        {#each models as model (model.id)}
          <li>
            <button class="cart-thumb" type="button" onclick={() => onview(model.id)} aria-label={`View ${model.name}`}>
              {#if model.picture}<img src={libraryUrl(model.picture)} alt="" loading="lazy" />{/if}
            </button>
            <div class="cart-item-text">
              <strong>{model.name}</strong>
              <span class="muted small">{modelCode(model) || setsByCode.get(model.set)?.name} · {formatBytes(model.bytes)}</span>
            </div>
            <button class="remove" type="button" onclick={() => onremove(model.id)} aria-label={`Remove ${model.name}`} disabled={phase === 'working'}>×</button>
          </li>
        {/each}
      </ul>

      <footer class="cart-foot">
        <p class="cart-total">
          <span>{models.length} {models.length === 1 ? 'file' : 'files'}</span>
          <strong>{formatBytes(totalBytes)}</strong>
        </p>

        {#if phase === 'working' && progress}
          <div class="progress"><span style:width="{Math.round((progress.doneBytes / Math.max(1, progress.totalBytes)) * 100)}%"></span></div>
          <p class="muted small">
            File {progress.fileIndex + 1} of {progress.fileCount} · {formatBytes(progress.doneBytes)} of {formatBytes(progress.totalBytes)}
          </p>
          <button class="button ghost" type="button" onclick={cancel}>Cancel</button>
        {:else}
          {#if !streams && totalBytes > MEMORY_WARNING_BYTES}
            <p class="warning small">This browser builds the zip in memory. For a download this large, use Chrome or Edge, or download in smaller batches.</p>
          {/if}
          {#if message}<p class:error={phase === 'error'} class="small">{message}</p>{/if}
          <button class="button wide" type="button" onclick={checkout}>Download zip</button>
          <button class="link small" type="button" onclick={onclear}>Empty the queue</button>
        {/if}
      </footer>
    {/if}
  </div>
</div>
