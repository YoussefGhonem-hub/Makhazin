import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { SalesApi } from '../../../core/api/api-sales';
import type { SalesJournalEntryDto } from '../../../core/api/api-sales.types';
import type { DocumentStatus } from '../../../core/api/api-types';
import { DatePipe, DigitsPipe, MoneyPipe, NamePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SENSITIVE } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { Icon } from '../../../shared/ui/icon/icon';

/** Reads the general ledger's reports (P5): the entries a document made. */
export const JOURNAL_VIEW = 'gl.reports.view';
export const ACCOUNTING_MODULE = 'accounting';

/**
 * Who sees a sales document's journal (pure): those who read the ledger and may see costs — a delivery's, a return's or a direct invoice's
 * entry is its cost of goods, so a user without the cost permission sees no journal at all (never an entry with its amounts blanked).
 */
export function seesJournal(can: (permission: string) => boolean): boolean {
  return can(JOURNAL_VIEW) && can(SENSITIVE.viewCost);
}

/**
 * The journal entries of a posted sales document (P5, `GET /api/accounting/entries?sourceType&sourceId`): each entry's number, date, step
 * and total, its lines (account, debit, credit) in base currency. An entry's number opens the entry in Accounting
 * (`/accounting/entries/<id>`, with its lines and the way back here) for those who may open it, and is plain text otherwise.
 */
@Component({
  selector: 'mk-sales-journal',
  imports: [RouterLink, TranslatePipe, MoneyPipe, DatePipe, DigitsPipe, NamePipe, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (visible() && entries().length) {
      <section class="journal mk-panel" [attr.aria-label]="'sales.journal.title' | t">
        <h2><mk-icon name="book-open" [size]="18" />{{ 'sales.journal.title' | t }}</h2>
        @for (entry of entries(); track entry.id) {
          <article class="entry">
            <header>
              @if (canOpen()) {
                <a class="number" [routerLink]="['/accounting/entries', entry.id]"><bdi dir="ltr">#{{ entry.entryNumber | mkDigits }}</bdi></a>
              } @else {
                <span class="number"><bdi dir="ltr">#{{ entry.entryNumber | mkDigits }}</bdi></span>
              }
              <span class="meta"><bdi>{{ entry.date | mkDate }}</bdi>@if (entry.reversalOfEntryId) { · {{ 'sales.journal.reversal' | t }} }</span>
              <bdi dir="ltr" class="total mk-num">{{ entry.totalDebitBase | mkMoney: currency() }}</bdi>
            </header>
            <table>
              <thead>
                <tr>
                  <th scope="col">{{ 'sales.journal.account' | t }}</th>
                  <th scope="col" class="num">{{ 'sales.journal.debit' | t }}</th>
                  <th scope="col" class="num">{{ 'sales.journal.credit' | t }}</th>
                </tr>
              </thead>
              <tbody>
                @for (line of entry.lines; track line.lineNo) {
                  <tr>
                    <td><bdi dir="ltr" class="code">{{ line.accountCode }}</bdi> {{ { nameAr: line.accountNameAr, nameEn: line.accountNameEn } | mkName }}</td>
                    <td class="num">
                      @if (line.debitBase) {
                        <bdi dir="ltr" class="mk-num">{{ line.debitBase | mkMoney: currency() }}</bdi>
                      }
                    </td>
                    <td class="num">
                      @if (line.creditBase) {
                        <bdi dir="ltr" class="mk-num">{{ line.creditBase | mkMoney: currency() }}</bdi>
                      }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </article>
        }
      </section>
    }
  `,
  styles: `
    .journal { display: grid; gap: 12px; padding: 16px; border-radius: var(--mk-panel-radius, var(--mk-card-radius)); }
    h2 { display: flex; align-items: center; gap: 8px; margin: 0; font: var(--mk-title-m); }
    .entry { display: grid; gap: 6px; }
    .entry header { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
    .number { font: var(--mk-title-s); color: var(--mk-on-surface); }
    a.number { color: var(--mk-primary); }
    .meta { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .total { margin-inline-start: auto; font: var(--mk-title-s); }
    table { inline-size: 100%; border-collapse: collapse; font: var(--mk-body-m); }
    th { text-align: start; font: var(--mk-label-m); color: var(--mk-on-surface-variant); padding: 4px 6px; border-block-end: 1px solid var(--mk-outline-variant); }
    td { padding: 4px 6px; border-block-end: 1px solid var(--mk-outline-variant); }
    .num { text-align: end; white-space: nowrap; inline-size: 140px; }
    .code { color: var(--mk-on-surface-variant); }
  `,
})
export class SalesJournal {
  private readonly api = inject(SalesApi);
  private readonly session = inject(SessionService);

  readonly typeKey = input.required<string>();
  readonly documentId = input.required<string>();
  readonly status = input.required<DocumentStatus>();
  /** The company's base currency (the entries' amounts). */
  readonly currency = input('EGP');

  protected readonly entries = signal<SalesJournalEntryDto[]>([]);
  protected readonly visible = computed(() => seesJournal((p) => this.session.can(p)));
  /** The entry page is the accounting module's: a link only when it is on and the user may read the ledger. */
  protected readonly canOpen = computed(() => this.session.can(JOURNAL_VIEW, ACCOUNTING_MODULE));

  constructor() {
    effect(() => {
      const type = this.typeKey();
      const id = this.documentId();
      const posted = this.status() === 'Posted' || this.status() === 'Cancelled';
      const visible = this.visible();
      untracked(() => {
        if (!posted || !visible) {
          this.entries.set([]);
          return;
        }
        // The ledger is another module's: when it cannot be read, the document simply shows no journal.
        void this.api.journal(type, id).then((list) => this.entries.set(list), () => this.entries.set([]));
      });
    });
  }
}
