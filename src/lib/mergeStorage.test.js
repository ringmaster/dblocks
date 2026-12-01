// localStorage is replaced with an in-memory stand-in.
//
// Mocked localStorage contract:
//   getItem(key) -> string or null
//   setItem(key, value) stores the string; the "blocked" stand-in throws instead
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLayout, placeBlock } from './mergeLayout.js';
import { loadMergeState, saveMergeState } from './mergeStorage.js';

let store;

beforeEach(() => {
  store = new Map();
  globalThis.localStorage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, String(value))
  };
});

afterEach(() => {
  delete globalThis.localStorage;
});

describe('merge state storage', () => {
  it('gives an empty 3x3 layout with 1x1 plugs when nothing is saved', () => {
    expect(loadMergeState()).toEqual({ layout: createLayout(3, 3), baseStyle: 'cells' });
  });

  it('saves and loads the layout and the base style', () => {
    const layout = placeBlock(createLayout(3, 4), 1, 2, 'hg-001-ground-1', 3);
    saveMergeState(layout, 'xl');
    expect(loadMergeState()).toEqual({ layout, baseStyle: 'xl' });
  });

  it('ignores damaged data', () => {
    store.set('dblocks-merge-v1', '{not json');
    expect(loadMergeState().layout).toEqual(createLayout(3, 3));
    store.set('dblocks-merge-v1', JSON.stringify({ layout: { cols: 2, rows: 2, cells: [] }, baseStyle: 'xl' }));
    expect(loadMergeState().layout).toEqual(createLayout(3, 3));
  });

  it('uses 1x1 plugs when the saved base style is unknown', () => {
    store.set('dblocks-merge-v1', JSON.stringify({ layout: createLayout(1, 1), baseStyle: 'round' }));
    expect(loadMergeState().baseStyle).toBe('cells');
  });

  it('keeps working when storage is blocked', () => {
    globalThis.localStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      }
    };
    expect(() => saveMergeState(createLayout(1, 1), 'cells')).not.toThrow();
    expect(loadMergeState().baseStyle).toBe('cells');
  });
});
