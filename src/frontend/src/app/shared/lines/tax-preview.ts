import { DestroyRef, Signal, effect, inject, signal, untracked } from '@angular/core';
import { TaxApi } from '../../core/api/api-tax';
import type { TaxDocumentRequest, TaxDocumentResult } from '../../core/api/api-tax.types';
import { ErrorMessages } from '../../core/errors/error-messages';

export interface TaxPreview {
  /** The server's taxes and totals for the lines as they are now (null before the first answer). */
  readonly result: Signal<TaxDocumentResult | null>;
  readonly loading: Signal<boolean>;
  readonly error: Signal<string | null>;
}

/**
 * Live taxes while a document is edited: the request (lines, partner, date, prices with or without
 * tax) goes to `POST /api/tax/calculate` once typing pauses, so the totals panel shows exactly what
 * posting will (the authority's rounding, table tax in the VAT base, withholding — ADR 0009). The
 * request signal returning null (no company yet, no lines) clears the result. Call in an injection
 * context (a component field).
 *
 * ```ts
 * protected readonly taxes = taxPreview(computed(() => this.taxRequest()));
 * // <mk-document-totals … [taxes]="totalsFromTaxResult(taxes.result()!, i18n).taxes" />
 * ```
 */
export function taxPreview(request: Signal<TaxDocumentRequest | null>, debounceMs = 400): TaxPreview {
  const api = inject(TaxApi);
  const errors = inject(ErrorMessages);
  const result = signal<TaxDocumentResult | null>(null);
  const loading = signal(false);
  const error = signal<string | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sequence = 0;
  let alive = true;
  inject(DestroyRef).onDestroy(() => {
    alive = false;
    clearTimeout(timer);
  });

  effect(() => {
    const body = request();
    untracked(() => {
      clearTimeout(timer);
      const id = ++sequence;
      if (!body || body.lines.length === 0) {
        result.set(null);
        loading.set(false);
        return;
      }
      loading.set(true);
      timer = setTimeout(async () => {
        try {
          const answer = await api.calculate(body);
          if (alive && id === sequence) {
            result.set(answer);
            error.set(null);
          }
        } catch (failure) {
          if (alive && id === sequence) error.set(errors.describe(failure));
        } finally {
          if (alive && id === sequence) loading.set(false);
        }
      }, debounceMs);
    });
  });

  return { result: result.asReadonly(), loading: loading.asReadonly(), error: error.asReadonly() };
}
