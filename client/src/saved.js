// Saved buildings live in this browser's localStorage as a list of building IDs.
// There are no user accounts, so saves are per-browser.
import { useSyncExternalStore } from 'react';

const KEY = 'housinglens:saved-buildings';
const listeners = new Set();

function read() {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((v) => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

let snapshot = read();

function write(ids) {
  snapshot = ids;
  localStorage.setItem(KEY, JSON.stringify(ids));
  listeners.forEach((listener) => listener());
}

window.addEventListener('storage', (event) => {
  if (event.key === KEY) {
    snapshot = read();
    listeners.forEach((listener) => listener());
  }
});

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSaved() {
  const ids = useSyncExternalStore(subscribe, () => snapshot);
  return {
    ids,
    isSaved: (id) => ids.includes(String(id)),
    toggle: (id) => {
      const key = String(id);
      write(ids.includes(key) ? ids.filter((v) => v !== key) : [...ids, key]);
    },
    remove: (id) => write(ids.filter((v) => v !== String(id))),
  };
}
