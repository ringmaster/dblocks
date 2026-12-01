// The cart uses Svelte runes, so this test imports the compiled .svelte.js module.
// localStorage is replaced with an in-memory stand-in.
//
// Mocked localStorage contract:
//   getItem(key) -> string or null
//   setItem(key, value) -> stores the string; may throw (blocked storage)
import { beforeEach, describe, expect, it } from 'vitest';
import { createCart } from './cart.svelte.js';

let store;

beforeEach(() => {
  store = new Map();
  globalThis.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value))
  };
});

describe('createCart', () => {
  it('adds, toggles and removes ids without duplicates', () => {
    const cart = createCart();
    cart.add('a');
    cart.add('a');
    cart.toggle('b');
    expect(cart.ids).toEqual(['a', 'b']);
    cart.toggle('a');
    expect(cart.ids).toEqual(['b']);
    expect(cart.has('b')).toBe(true);
    expect(cart.count).toBe(1);
  });

  it('adds many ids and keeps the order', () => {
    const cart = createCart();
    cart.add('b');
    cart.addMany(['a', 'b', 'c']);
    expect(cart.ids).toEqual(['b', 'a', 'c']);
  });

  it('saves to and loads from localStorage', () => {
    createCart().addMany(['x', 'y']);
    expect(createCart().ids).toEqual(['x', 'y']);
  });

  it('drops ids that are no longer in the catalog', () => {
    const cart = createCart();
    cart.addMany(['keep', 'gone']);
    cart.keepOnly(['keep', 'other']);
    expect(cart.ids).toEqual(['keep']);
  });

  it('starts empty when saved data is broken', () => {
    store.set('dblocks-cart-v1', '{not json');
    expect(createCart().ids).toEqual([]);
    store.set('dblocks-cart-v1', '{"a":1}');
    expect(createCart().ids).toEqual([]);
  });

  it('still works when storage is blocked', () => {
    globalThis.localStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      }
    };
    const cart = createCart();
    cart.add('a');
    expect(cart.ids).toEqual(['a']);
    cart.clear();
    expect(cart.ids).toEqual([]);
  });
});
