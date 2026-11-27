import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injectable,
  Injector,
  ViewEncapsulation,
  afterNextRender,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import type { ShiftTotals } from '../../../../core/api/api-pos.types';
import { TillShiftReportView } from '../shift/shift-report';
import type { TillShiftRecord } from '../shift/shift-record';
import type { TillReceiptRecord } from './receipt-record';
import { TillReceiptView } from './receipt-view';

/** What the till prints on its 80 mm roll: a receipt, or a shift's X/Z report. */
export type TillPrintJob =
  | { kind: 'receipt'; record: TillReceiptRecord }
  | { kind: 'report'; shift: TillShiftRecord; totals: ShiftTotals; final: boolean };

/** Prints with the browser (`window.print()`), the roll's page size and nothing but the job on the page. */
@Injectable({ providedIn: 'root' })
export class TillPrinter {
  readonly job = signal<TillPrintJob | null>(null);
  /** How many jobs were sent to the printer (the tests read it). */
  readonly printed = signal(0);

  print(job: TillPrintJob): void {
    this.job.set(job);
  }

  done(): void {
    this.job.set(null);
    this.printed.update((n) => n + 1);
  }
}

/**
 * The print layer: moved to the end of `<body>` so the print stylesheet can hide everything else (`@page { size: 80mm auto; margin: 0 }`),
 * it renders the job, calls `window.print()` once it is on the page and clears it after.
 */
@Component({
  selector: 'mk-till-print-host',
  imports: [TillReceiptView, TillShiftReportView],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  host: { class: 'mk-till-print-root', 'aria-hidden': 'true' },
  template: `
    @switch (job()?.kind) {
      @case ('receipt') {
        <mk-till-receipt [record]="$any(job()).record" />
      }
      @case ('report') {
        <mk-till-shift-report [shift]="$any(job()).shift" [totals]="$any(job()).totals" [final]="$any(job()).final" />
      }
    }
  `,
  styles: `
    .mk-till-print-root { display: none; }
    @media print {
      @page { size: 80mm auto; margin: 0; }
      body > :not(.mk-till-print-root) { display: none !important; }
      body { background: none !important; }
      .mk-till-print-root { display: block !important; inline-size: 80mm; }
      .mk-till-print-root .mk-till-receipt,
      .mk-till-print-root .mk-till-shift-report { max-inline-size: none; padding: 2mm 3mm; background: none; color: var(--mk-ink); }
      .mk-till-print-root * { color: var(--mk-ink) !important; }
    }
  `,
})
export class TillPrintHost {
  private readonly printer = inject(TillPrinter);
  private readonly injector = inject(Injector);
  protected readonly job = this.printer.job;

  constructor() {
    const element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    document.body.appendChild(element);
    const after = () => untracked(() => this.printer.job() && this.printer.done());
    globalThis.addEventListener?.('afterprint', after);
    inject(DestroyRef).onDestroy(() => {
      globalThis.removeEventListener?.('afterprint', after);
      element.remove();
    });
    effect(() => {
      if (!this.job()) return;
      afterNextRender(
        () => {
          try {
            globalThis.print?.();
          } finally {
            // Browsers that print synchronously have fired `afterprint` already; the others clear it then.
            if (this.printer.job()) setTimeout(() => this.printer.job() && this.printer.done(), 1000);
          }
        },
        { injector: this.injector },
      );
    });
  }
}
