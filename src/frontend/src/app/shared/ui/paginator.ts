import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { I18n } from '../../core/i18n/i18n.service';
import { DigitsPipe, TranslatePipe } from '../../core/i18n/pipes';
import { MkIconButton } from './button';
import { Icon } from './icon/icon';
import { MkSelect } from './select';
import type { SelectOption } from './options';

export interface PageChange {
  /** 1-based. */
  page: number;
  pageSize: number;
}

/**
 * Page navigation for long lists: "1–25 of 120", rows per page, previous / next and (on wide
 * screens) page numbers. A `<nav>` with a label; the current page has `aria-current="page"`.
 *
 * ```html
 * <mk-paginator [page]="page()" [pageSize]="25" [total]="total()" (pageChange)="load($event)" />
 * ```
 */
@Component({
  selector: 'mk-paginator',
  imports: [MkIconButton, Icon, MkSelect, TranslatePipe, DigitsPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav class="bar" [attr.aria-label]="'ui.pagination' | t">
      <span class="range" aria-live="polite">{{ 'ui.pageRange' | t: { from: from(), to: to(), total: total() } }}</span>
      @if (pageSizes().length > 1) {
        <span class="size">
          <span class="size-label" aria-hidden="true">{{ 'ui.rowsPerPage' | t }}</span>
          <mk-select class="size-select" [options]="sizeOptions()" [value]="pageSize()" (valueChange)="setSize($any($event))" [ariaLabel]="'ui.rowsPerPage' | t" />
        </span>
      }
      <span class="pages">
        <button type="button" mkIconButton [label]="'ui.firstPage' | t" [disabled]="page() <= 1" (click)="go(1)">
          <mk-icon name="chevrons-left" />
        </button>
        <button type="button" mkIconButton [label]="'ui.previousPage' | t" [disabled]="page() <= 1" (click)="go(page() - 1)">
          <mk-icon name="chevron-left" />
        </button>
        @for (number of numbers(); track $index) {
          @if (number === 0) {
            <span class="gap" aria-hidden="true">…</span>
          } @else {
            <button
              type="button"
              class="number"
              [class.current]="number === page()"
              [attr.aria-current]="number === page() ? 'page' : null"
              [attr.aria-label]="'ui.pageN' | t: { n: number }"
              (click)="go(number)"
            >
              {{ number | mkDigits }}
            </button>
          }
        }
        <button type="button" mkIconButton [label]="'ui.nextPage' | t" [disabled]="page() >= pageCount()" (click)="go(page() + 1)">
          <mk-icon name="chevron-right" />
        </button>
        <button type="button" mkIconButton [label]="'ui.lastPage' | t" [disabled]="page() >= pageCount()" (click)="go(pageCount())">
          <mk-icon name="chevrons-right" />
        </button>
      </span>
    </nav>
  `,
  styles: `
    :host { display: block; }
    .bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; padding-block: 8px; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
    .size { display: inline-flex; align-items: center; gap: 8px; }
    .size-select { inline-size: 92px; }
    .pages { display: inline-flex; align-items: center; gap: 2px; margin-inline-start: auto; }
    .number {
      min-inline-size: 36px;
      block-size: 36px;
      padding-inline: 6px;
      border: 0;
      border-radius: 999px;
      background: transparent;
      color: var(--mk-on-surface);
      font: var(--mk-label-l);
      cursor: pointer;
    }
    .number:hover { background: color-mix(in srgb, var(--mk-on-surface) 8%, transparent); }
    .number:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 1px; }
    .number.current { background: var(--mk-secondary-container); color: var(--mk-on-secondary-container); }
    .gap { padding-inline: 4px; }
    @media (max-width: 599px) {
      .number, .gap, .size-label { display: none; }
    }
    :host-context([data-density='desktop']) .number { min-inline-size: 32px; block-size: 32px; border-radius: 6px; }
  `,
})
export class MkPaginator {
  private readonly i18n = inject(I18n);

  readonly page = input(1);
  readonly pageSize = input(25);
  readonly total = input(0);
  readonly pageSizes = input<readonly number[]>([10, 25, 50, 100]);
  readonly pageChange = output<PageChange>();

  protected readonly pageCount = computed(() => Math.max(1, Math.ceil(this.total() / this.pageSize())));
  protected readonly from = computed(() => (this.total() === 0 ? 0 : (this.page() - 1) * this.pageSize() + 1));
  protected readonly to = computed(() => Math.min(this.total(), this.page() * this.pageSize()));
  protected readonly sizeOptions = computed<SelectOption<number>[]>(() =>
    this.pageSizes().map((size) => ({ value: size, label: this.i18n.t('ui.count', { n: size }) })),
  );

  /** Page numbers around the current one; 0 stands for a gap. */
  protected readonly numbers = computed(() => {
    const count = this.pageCount();
    const current = this.page();
    if (count <= 7) return Array.from({ length: count }, (_, i) => i + 1);
    const set = new Set([1, count, current - 1, current, current + 1].filter((n) => n >= 1 && n <= count));
    const sorted = [...set].sort((a, b) => a - b);
    const result: number[] = [];
    sorted.forEach((n, i) => {
      if (i > 0 && n - sorted[i - 1] > 1) result.push(0);
      result.push(n);
    });
    return result;
  });

  protected go(page: number): void {
    const next = Math.min(Math.max(1, page), this.pageCount());
    if (next !== this.page()) this.pageChange.emit({ page: next, pageSize: this.pageSize() });
  }

  protected setSize(size: number): void {
    if (size && size !== this.pageSize()) this.pageChange.emit({ page: 1, pageSize: size });
  }
}
