<script>
  import { untrack } from 'svelte';
  import { saveSettings } from '../lib/localApi.js';

  // status: what GET /api/status returned (see localApi.js).
  // onsaved(status): called with the new status after the server saved the settings.
  // onclose: shown as a "Back to the catalog" button when given.
  let { status, onsaved, onclose = null } = $props();

  // The form starts with the saved settings and is not reset when the status updates.
  let stlFolder = $state(untrack(() => status.settings.stlFolder));
  let libraryFolder = $state(untrack(() => status.settings.libraryFolder));
  let errors = $state({});
  let message = $state('');
  let saving = $state(false);

  const build = $derived(status.build);
  const running = $derived(build.status === 'running');

  async function submit(event) {
    event.preventDefault();
    saving = true;
    message = '';
    const result = await saveSettings({ stlFolder, libraryFolder });
    saving = false;
    errors = result.errors ?? {};
    if (result.ok) onsaved(result.status);
    else message = result.message;
  }
</script>

<section class="setup" aria-labelledby="setup-title">
  <h2 id="setup-title">Set up your catalog</h2>
  <p class="muted">
    Choose the folder with your downloaded Dungeon Blocks STL files and PDFs. The catalog only reads this folder.
    It copies the files into the library folder, cuts a picture of each block from the PDFs, and converts the XL blocks for the classic grid.
  </p>

  {#if status.problem}
    <p class="setup-message error" role="alert">{status.problem}</p>
  {/if}

  <form class="generator-fields" onsubmit={submit}>
    <label class="generator-field">
      <span>STL folder <span class="hint">the full path, such as {status.pathExample}</span></span>
      <input type="text" name="stlFolder" bind:value={stlFolder} disabled={running} aria-invalid={!!errors.stlFolder} spellcheck="false" autocomplete="off" />
      {#if errors.stlFolder}<span class="error">{errors.stlFolder}</span>{/if}
    </label>

    <label class="generator-field">
      <span>Library folder <span class="hint">needs about as much space as the STL folder</span></span>
      <input type="text" name="libraryFolder" bind:value={libraryFolder} disabled={running} aria-invalid={!!errors.libraryFolder} spellcheck="false" autocomplete="off" />
      {#if errors.libraryFolder}<span class="error">{errors.libraryFolder}</span>{/if}
    </label>

    {#if message}<p class="setup-message error" role="alert">{message}</p>{/if}

    <div class="setup-actions">
      <button class="button" type="submit" disabled={running || saving}>{saving ? 'Checking…' : 'Save and build the library'}</button>
      {#if onclose}<button class="button ghost" type="button" onclick={onclose}>Back to the catalog</button>{/if}
    </div>
  </form>

  {#if running || build.status === 'failed'}
    <div class="setup-build" aria-live="polite">
      {#if running}
        <h3>Building the library</h3>
        <p class="muted">The first build reads every STL file and can take a long time. Later builds only handle new or changed files.</p>
      {:else}
        <h3 class="error">The library build failed</h3>
        <p class="error">{build.error}</p>
      {/if}
      {#if build.log.length > 0}
        <pre class="setup-log">{build.log.slice(-12).join('\n')}</pre>
      {/if}
    </div>
  {/if}
</section>
