// The download queue ("cart"). It holds model ids and remembers them in this
// browser's localStorage, so the queue survives a page reload.

const STORAGE_KEY = 'dblocks-cart-v1';

function loadIds() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(saved) ? saved.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function saveIds(ids) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // Storage can be blocked (private mode). The cart still works for this visit.
  }
}

export function createCart() {
  let ids = $state(loadIds());

  const change = (next) => {
    ids = next;
    saveIds(next);
  };

  return {
    get ids() {
      return ids;
    },
    get count() {
      return ids.length;
    },
    has(id) {
      return ids.includes(id);
    },
    add(id) {
      if (!ids.includes(id)) change([...ids, id]);
    },
    remove(id) {
      change(ids.filter((existing) => existing !== id));
    },
    toggle(id) {
      if (ids.includes(id)) this.remove(id);
      else this.add(id);
    },
    addMany(newIds) {
      change([...new Set([...ids, ...newIds])]);
    },
    // Drops ids that are no longer in the catalog, for example after a rebuild.
    keepOnly(validIds) {
      const valid = new Set(validIds);
      const kept = ids.filter((id) => valid.has(id));
      if (kept.length !== ids.length) change(kept);
    },
    clear() {
      change([]);
    }
  };
}
