import { DestroyRef, Signal, inject, signal } from '@angular/core';

/**
 * A signal that follows a CSS media query live (`(pointer: fine)`, `(prefers-color-scheme: dark)`…).
 * Without `matchMedia` (tests, server) it stays at `fallback`.
 */
export function mediaSignal(query: string, fallback = false): Signal<boolean> {
  const list = typeof globalThis.matchMedia === 'function' ? globalThis.matchMedia(query) : null;
  const value = signal(list ? list.matches : fallback);
  if (list) {
    const listener = (event: MediaQueryListEvent) => value.set(event.matches);
    list.addEventListener?.('change', listener);
    try {
      inject(DestroyRef).onDestroy(() => list.removeEventListener?.('change', listener));
    } catch {
      // Created outside an injection context: lives as long as the page.
    }
  }
  return value.asReadonly();
}
