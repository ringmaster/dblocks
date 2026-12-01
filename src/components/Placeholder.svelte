<script>
  // Shown when the set's PDF has no picture for a model, for example level grids.
  // Draws an isometric box with the model's footprint and relative height.
  let { model } = $props();

  const [across, deep] = $derived((model.footprint ?? '1x1').split('x').map(Number));
  const scale = $derived(36 / Math.max(across, deep, 1));
  const w = $derived(across * scale);
  const d = $derived(deep * scale);
  const h = $derived(Math.min(60, Math.max(6, (model.size[2] / 35) * 18)));
  // Isometric projection: x goes right-down, y goes left-down.
  const point = (x, y, z) => `${60 + (x - y) * 0.866},${70 + (x + y) * 0.5 - z}`;
</script>

<svg class="placeholder" viewBox="0 0 120 120" aria-hidden="true">
  <polygon class="side-left" points="{point(0, d, 0)} {point(w, d, 0)} {point(w, d, h)} {point(0, d, h)}" />
  <polygon class="side-right" points="{point(w, 0, 0)} {point(w, d, 0)} {point(w, d, h)} {point(w, 0, h)}" />
  <polygon class="top" points="{point(0, 0, h)} {point(w, 0, h)} {point(w, d, h)} {point(0, d, h)}" />
  <text x="60" y="112">{model.footprint ?? ''}</text>
</svg>
