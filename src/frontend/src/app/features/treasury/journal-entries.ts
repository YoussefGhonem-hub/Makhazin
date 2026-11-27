import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { PartnerItemInfo } from '../../core/api/api-partners.types';
import type { LedgerEntryInfo } from '../../core/api/api-treasury.types';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, DigitsPipe, MoneyPipe, TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { SessionService } from '../../core/session/session.service';
import { Icon } from '../../shared/ui/icon/icon';

/**
 * What a posted treasury document wrote: its journal entries (one per step: the voucher, a cheque's deposit, a
 * transfer's arrival, a reversal) and the customer or vendor items it opened, with a way to the partner's ledger.
 */
@Component({
  selector: 'mk-journal-entries',
  imports: [RouterLink, TranslatePipe, DatePipe, DigitsPipe, MoneyPipe, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card" aria-labelledby="journal-title">
      <h2 id="journal-title">{{ 'treasury.journal.title' | t }}</h2>
      <ul>
        @for (e of entries(); track e.entryId) {
          <li>
            <mk-icon [name]="e.reversalOfEntryId ? 'undo' : 'book-open'" [size]="16" />
            @if (canEntries()) {
              <a [routerLink]="['/accounting/entries', e.entryId]">{{ 'treasury.journal.entry' | t: { number: (e.entryNumber | mkDigits) } }}</a>
            } @else {
              <span>{{ 'treasury.journal.entry' | t: { number: (e.entryNumber | mkDigits) } }}</span>
            }
            @if (e.step) {
              <span class="muted">{{ step(e.step) }}</span>
            }
            <span class="muted">{{ e.date | mkDate }}</span>
            <bdi dir="ltr" class="mk-num amount">{{ e.totalDebitBase | mkMoney: base() }}</bdi>
          </li>
        }
      </ul>
      @if (items().length) {
        <h3>{{ 'treasury.journal.items' | t }}</h3>
        <ul>
          @for (i of items(); track i.id) {
            <li>
              <mk-icon name="contact" [size]="16" />
              <span>{{ 'treasury.journal.kinds.' + i.kind | t }}</span>
              @if (canPartners()) {
                <a [routerLink]="['/partners', i.partnerId]" [queryParams]="{ tab: 'ledger' }">{{ 'treasury.journal.ledger' | t }}</a>
              }
              <span class="muted">{{ (i.isOpen ? 'treasury.journal.open' : 'treasury.journal.closed') | t }}</span>
              <bdi dir="ltr" class="mk-num amount">{{ abs(i.amount) | mkMoney: i.currencyCode }}</bdi>
            </li>
          }
        </ul>
      }
    </section>
  `,
  styles: `
    .card { display: grid; gap: 10px; padding: 18px 20px; border-radius: var(--mk-card-radius); background: var(--mk-card); }
    :host-context([data-density='desktop']) .card { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    h2 { margin: 0; font: var(--mk-title-m); font-weight: 600; }
    h3 { margin: 6px 0 0; font: var(--mk-title-s); }
    ul { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; }
    li { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; font: var(--mk-body-m); }
    .muted { color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
    .amount { margin-inline-start: auto; }
    a { color: var(--mk-primary); }
  `,
})
export class JournalEntries {
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);

  readonly entries = input<readonly LedgerEntryInfo[]>([]);
  readonly items = input<readonly PartnerItemInfo[]>([]);
  readonly currency = input('EGP');

  protected readonly base = computed(() => this.branches.company()?.baseCurrency ?? this.currency());
  protected readonly canPartners = computed(() => this.session.can('bp.ledger.view', 'partners'));
  /** The accounting module's entry page: the lines, and a way back to the source. */
  protected readonly canEntries = computed(() => this.session.can('gl.reports.view', 'accounting'));

  protected step(step: string): string {
    const key = `treasury.journal.steps.${step}`;
    return this.i18n.has(key) ? this.i18n.t(key) : step;
  }

  protected abs(value: number): number {
    return Math.abs(value);
  }
}
