<script>
  // A dialog that makes a model from an OpenSCAD script (see generators.js).
  // It shows one field per script parameter, renders the script in the
  // browser after each change, shows the result in 3D and offers the STL.
  import { onDestroy, onMount } from 'svelte';
  import { formatBytes } from '../lib/catalog.js';
  import { renderScad } from '../lib/openscad.js';
  import { clampValue, defineArguments, echoMessages, parseParameters } from '../lib/scad.js';
  import { createViewer } from '../lib/viewer.js';

  // `initialValues` optionally sets some parameters when the dialog opens, such as
  // { Width: 3, Height: 4 } from the merge dialog. Values outside a range are moved inside it.
  let { generator, initialValues = {}, onclose } = $props();

  // The dialog is opened for one generator, so its parameters are read once.
  // svelte-ignore state_referenced_locally
  const parameters = parseParameters(generator.source);
  // The script's parameter groups, in order. Each shows as a closed section.
  const groups = [...new Set(parameters.map((parameter) => parameter.group).filter((group) => group != null))];
  let values = $state(
    Object.fromEntries(
      parameters.map((parameter) => [
        parameter.name,
        // svelte-ignore state_referenced_locally
        Object.hasOwn(initialValues, parameter.name) ? clampValue(parameter, initialValues[parameter.name]) : parameter.value
      ])
    )
  );
  let viewerElement = $state(null);
  let status = $state('loading'); // 'loading' | 'ready' | 'error'
  let phase = $state('Loading OpenSCAD');
  let errorText = $state('');
  let result = $state(null); // { url, fileName, bytes, messages } of the latest STL
  let toolFiles = $state([]); // [{ label, url, fileName }] of the latest tools
  let view = null;
  let latestRender = 0;

  const size = $derived(generator.size?.(values));

  onMount(() => {
    let closed = false;
    document.body.classList.add('no-scroll');

    createViewer(viewerElement, {
      onLoaded: () => (status = 'ready'),
      onFailed: () => {
        status = 'error';
        errorText = 'The viewer could not read the STL that OpenSCAD made.';
      }
    }).then((created) => {
      if (closed) return created.destroy();
      view = created;
      render();
    });

    return () => {
      closed = true;
      view?.destroy();
      document.body.classList.remove('no-scroll');
    };
  });

  onDestroy(() => {
    if (result) URL.revokeObjectURL(result.url);
    clearToolFiles();
  });

  function clearToolFiles() {
    for (const file of toolFiles) URL.revokeObjectURL(file.url);
    toolFiles = [];
  }

  // Renders the script with the current values. A render that finishes after
  // a newer one has started is ignored.
  async function render() {
    const renderId = ++latestRender;
    const fileName = generator.fileName(values);
    status = 'loading';
    errorText = '';
    clearToolFiles();
    try {
      const { stl, log } = await renderScad(generator.source, defineArguments(parameters, values), (label) => {
        if (renderId === latestRender) phase = label;
      });
      if (renderId !== latestRender) return;
      if (result) URL.revokeObjectURL(result.url);
      result = { url: URL.createObjectURL(new Blob([stl], { type: 'model/stl' })), fileName, bytes: stl.byteLength, messages: echoMessages(log) };
      view.show([stl], fileName);
    } catch (error) {
      if (renderId !== latestRender) return;
      status = 'error';
      errorText = `OpenSCAD could not make the model: ${error.message}`;
      return;
    }
    await renderTools(renderId);
  }

  // Renders the generator's tools for the current values (see generators.js).
  // A tool that fails gets no link; the main model is still offered.
  async function renderTools(renderId) {
    const tools = (generator.tools ?? []).filter((tool) => tool.showWhen?.(values) ?? true);
    for (const tool of tools) {
      try {
        const { stl } = await renderScad(tool.source, defineArguments(parseParameters(tool.source), values));
        if (renderId !== latestRender) return;
        const url = URL.createObjectURL(new Blob([stl], { type: 'model/stl' }));
        toolFiles = [...toolFiles, { label: tool.label, url, fileName: tool.fileName(values) }];
      } catch (error) {
        console.warn(`OpenSCAD could not make ${tool.fileName(values)}: ${error.message}`);
      }
    }
  }

  // Keeps each value inside the script's range, then renders again.
  // `input` is the field's text, or true/false for a checkbox.
  function change(parameter, input) {
    values = { ...values, [parameter.name]: clampValue(parameter, input) };
    if (view) render();
  }

  function onkeydown(event) {
    if (event.key === 'Escape') onclose();
  }
</script>

<svelte:window {onkeydown} />

<div class="overlay" role="presentation" onclick={(event) => event.target === event.currentTarget && onclose()}>
  <div class="viewer-dialog" role="dialog" aria-modal="true" aria-labelledby="generator-title">
    <div class="viewer-stage">
      <div class="viewer-canvas" bind:this={viewerElement}></div>
      {#if status === 'loading'}
        <div class="viewer-status"><p>{phase}…</p></div>
      {:else if status === 'error'}
        <div class="viewer-status error"><p>{errorText}</p></div>
      {/if}
      <p class="viewer-help">Drag to rotate · Scroll to zoom · Right-drag to pan</p>
    </div>

    <aside class="viewer-info">
      <button class="close" type="button" onclick={onclose} aria-label="Close">×</button>
      <h2 id="generator-title">{generator.title}</h2>
      <p class="muted">{generator.summary}</p>

      {#snippet field(parameter)}
        {#if parameter.type === 'boolean'}
          <label class="generator-check">
            <input type="checkbox" checked={values[parameter.name]} onchange={(event) => change(parameter, event.currentTarget.checked)} />
            <span>{generator.labels?.[parameter.name] ?? parameter.description ?? parameter.name}</span>
          </label>
        {:else}
          <label class="generator-field">
            <span>
              {generator.labels?.[parameter.name] ?? parameter.description ?? parameter.name}
              {#if parameter.min != null && parameter.max != null}<span class="hint">{parameter.min} to {parameter.max}</span>{/if}
            </span>
            <input
              type="number"
              inputmode="decimal"
              min={parameter.min}
              max={parameter.max}
              step={parameter.step ?? 'any'}
              value={values[parameter.name]}
              onchange={(event) => {
                change(parameter, event.currentTarget.value);
                event.currentTarget.value = values[parameter.name];
              }}
            />
          </label>
        {/if}
      {/snippet}

      <form class="generator-fields" onsubmit={(event) => event.preventDefault()}>
        {#each parameters.filter((parameter) => parameter.group == null) as parameter (parameter.name)}
          {@render field(parameter)}
        {/each}
        {#each groups as group (group)}
          {#if generator.groups?.[group]?.showWhen?.(values) ?? true}
            <details class="generator-group">
              <summary>{group}</summary>
              <div class="generator-fields">
                {#each parameters.filter((parameter) => parameter.group === group) as parameter (parameter.name)}
                  {@render field(parameter)}
                {/each}
              </div>
            </details>
          {/if}
        {/each}
      </form>

      <dl class="facts">
        {#if size}<dt>Size</dt><dd>{size.map((mm) => Math.round(mm)).join(' × ')} mm</dd>{/if}
        {#if result}<dt>File</dt><dd class="file-name">{result.fileName} · {formatBytes(result.bytes)}</dd>{/if}
      </dl>

      {#if result && status === 'ready' && (result.messages.length > 0 || toolFiles.length > 0)}
        <div class="generator-message">
          {#each result.messages as message (message)}<p>{message}</p>{/each}
          {#each toolFiles as file (file.url)}<a href={file.url} download={file.fileName}>{file.label}</a>{/each}
        </div>
      {/if}

      <div class="viewer-actions">
        {#if result && status === 'ready'}
          <a class="button" href={result.url} download={result.fileName}>Download STL</a>
        {:else}
          <button class="button" type="button" disabled>Download STL</button>
        {/if}
      </div>
      <p class="muted small">The model is made in your browser. The first one takes a few seconds while OpenSCAD loads.</p>
    </aside>
  </div>
</div>
