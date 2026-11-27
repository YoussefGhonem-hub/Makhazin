import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { PuLedgerEntry } from '../../../core/api/api-purchasing.types';
import { AmountPipe, DatePipe, DigitsPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { Icon } from '../../../shared/ui/icon/icon';

/**
 * The journal entries a posted purchasing document made (rule R5: every posting has its entry):
 * number, date, step and total in the base currency. The server sends them only to users who may
 * see the document's values, so an empty list shows nothing.
 */
@Component({
  selector: 'mk-pu-journal',
  imports: [RouterLink, TranslatePipe, AmountPipe, DatePipe, DigitsPipe, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (entries().length) {
      <section class="journal mk-panel" [attr.aria-label]="'purchasing.journal.title' | t">
        <h2><mk-icon name="book-open" [size]="18" />{{ 'purchasing.journal.title' | t }}</h2>
        <ul>
          @for (e of entries(); track e.entryId) {
            <li>
              @if (canEntries()) {
                <a class="number" [routerLink]="['/accounting/entries', e.entryId]"><bdi dir="ltr">{{ e.entryNumber | mkDigits }}</bdi></a>
              } @else {
                <bdi dir="ltr" class="number">{{ e.entryNumber | mkDigits }}</bdi>
              }
              <span>{{ e.date | mkDate }}</span>
              <span class="step">{{ e.reversalOfEntryId ? ('purchasing.journal.reversal' | t) : '' }}</span>
              <bdi dir="ltr" class="mk-num amount">{{ e.totalDebitBase | mkAmount: currency() }}</bdi>
            </li>
          }
        </ul>
      </section>
    }
  `,
  styles: `
    .journal { display: grid; gap: 8px; padding: 16px; border-radius: var(--mk-card-radius); }
    h2 { display: flex; align-items: center; gap: 8px; margin: 0; font: var(--mk-title-m); }
    ul { display: grid; gap: 4px; margin: 0; padding: 0; list-style: none; }
    li { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 16px; font: var(--mk-body-m); }
    .number { color: var(--mk-primary); font-weight: 700; text-decoration: none; }
    a.number:hover { text-decoration: underline; }
    .step { flex: 1; color: var(--mk-on-surface-variant); }
  `,
})
export class PuJournal {
  private readonly session = inject(SessionService);
  /** The accounting module's entry page: the lines, and a way back to the source. */
  protected readonly canEntries = computed(() => this.session.can('gl.reports.view', 'accounting'));
  readonly entries = input<readonly PuLedgerEntry[]>([]);
  readonly currency = input('EGP');
}
