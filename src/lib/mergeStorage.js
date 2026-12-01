// Remembers the merge dialog's layout and base style in this browser's
// localStorage, so the work survives closing the dialog or reloading the page.

import { createLayout, isLayout } from './mergeLayout.js';

const STORAGE_KEY = 'dblocks-merge-v1';
const BASE_STYLES = ['cells', 'xl'];

// Returns { layout, baseStyle }. Missing or damaged data gives an empty 3x3 layout with 1x1 plugs.
export function loadMergeState() {
  const fallback = { layout: createLayout(3, 3), baseStyle: 'cells' };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (!saved || !isLayout(saved.layout)) return fallback;
    return { layout: saved.layout, baseStyle: BASE_STYLES.includes(saved.baseStyle) ? saved.baseStyle : 'cells' };
  } catch {
    return fallback;
  }
}

export function saveMergeState(layout, baseStyle) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ layout, baseStyle }));
  } catch {
    // Storage can be blocked (private mode). The dialog still works for this visit.
  }
}
