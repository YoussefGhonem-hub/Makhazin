import { DestroyRef, Directive, inject, input, output } from '@angular/core';

/** A barcode scanner types each character within this many milliseconds of the previous one. */
const GAP_MS = 35;
const MIN_LENGTH = 4;

/**
 * Tells a scanner burst from typing: keystrokes no more than {@link GAP_MS} apart, at least
 * {@link MIN_LENGTH} of them, ended by Enter. Pure, for screens and tests.
 */
export class ScanBuffer {
  private text = '';
  private last = 0;

  /** Feeds one keydown; returns the scanned code when this key (Enter) ends a burst. */
  key(key: string, at: number): string | null {
    const fast = at - this.last <= GAP_MS;
    this.last = at;
    if (key === 'Enter') {
      const code = fast && this.text.length >= MIN_LENGTH ? this.text : null;
      this.text = '';
      return code;
    }
    if (key.length !== 1) {
      this.text = '';
      return null;
    }
    this.text = fast ? this.text + key : key;
    return null;
  }
}

/**
 * Listens for a hardware barcode scanner anywhere on the page (a count, a receipt, the till) and
 * emits the code: `<section (mkScanner)="onScan($event)">`. Scans while the focus is in a text field
 * belong to that field (the item picker handles its own), unless `scanEverywhere` is set.
 */
@Directive({ selector: '[mkScanner]' })
export class Scanner {
  /** Also takes scans typed into other text fields (the till, where the barcode box is the only one). */
  readonly scanEverywhere = input(false);
  readonly mkScanner = output<string>();

  constructor() {
    const buffer = new ScanBuffer();
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const inField = !!target?.closest?.('input, textarea, [contenteditable="true"]');
      if (inField && !this.scanEverywhere()) return;
      const code = buffer.key(event.key, performance.now());
      if (code) {
        event.preventDefault();
        this.mkScanner.emit(code);
      }
    };
    document.addEventListener('keydown', onKey, true);
    inject(DestroyRef).onDestroy(() => document.removeEventListener('keydown', onKey, true));
  }
}
