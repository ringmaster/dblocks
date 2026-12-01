// Chooses the blocks that the merge dialog's list offers.
// No DOM or Svelte code here, so it can be tested on its own.

// Only standard-scale blocks with a 1x1 footprint can be merged.
export function isMergeable(model) {
  return model.footprint === '1x1' && model.scale === 'standard';
}

// The blocks in the download queue that can be merged, once each, in queue order.
// `queueIds` are version ids, so an alternate version such as an HG2 block is offered as that version.
// `versionsById` maps every version id to its version (see indexVersions in catalog.js).
// Returns { blocks, skipped }: the mergeable versions, and how many queued items cannot be merged.
// A queued id that is no longer in the catalog is neither offered nor counted.
export function queuedBlocks(queueIds, versionsById) {
  const blocks = [];
  const seen = new Set();
  let skipped = 0;
  for (const id of queueIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const version = versionsById.get(id);
    if (!version) continue;
    if (isMergeable(version)) blocks.push(version);
    else skipped++;
  }
  return { blocks, skipped };
}

// The list the dialog opens with: the queue when it holds a block that can be merged, or else every block.
export function defaultSource(queueBlocks) {
  return queueBlocks.length > 0 ? 'queue' : 'all';
}
