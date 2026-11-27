import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PosApi } from '../../../core/api/api-pos';
import type { PosLedgerEntryDto } from '../../../core/api/api-pos.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { AmountPipe, DatePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SENSITIVE } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { Icon } from '../../../shared/ui/icon/icon';
import { Skeleton } from '../../../shared/ui/skeleton';
import { POS_STYLES } from './pos-styles';

/** Who may read posted entries (`GET /api/accounting/entries`) and open one (`/accounting/entries/:id`, the accounting module's page). */
export const GL_REPORTS_VIEW = 'gl.reports.view';
const ACCOUNTING_MODULE = 'accounting';

/**
 * The posted journal entries of a POS source, each number a link to the accounting module's entry page: a shift (`pos.shift`: its
 * variance and, per shift, its sales summary), a receipt's sales document (`sa.posSale`, `sa.creditNote`). Shown only to holders of
 * `gl.reports.view` with accounting on (the API answers nobody else). `costSensitive`: the source's entries carry the cost of the goods
 * (a receipt's outbound flow posts COGS per receipt, ADR 0015 §8), so they also need `sensitive.viewCost` — an entry's total would be
 * the cost.
 */
@Component({
  selector: 'mk-pos-journal-entries',
  imports: [RouterLink, TranslatePipe, AmountPipe, DatePipe, Icon, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (shown()) {
      <section class="card" aria-labelledby="pos-journal-title">
        <h2 id="pos-journal-title"><mk-icon name="book-open" [size]="18" />{{ 'pos.journal.title' | t }}</h2>
        @if (loading()) {
          <mk-skeleton height="72px" radius="12px" />
        } @else if (error()) {
          <p class="hint" role="alert">{{ error() }} <button type="button" class="retry" (click)="load()">{{ 'pos.journal.retry' | t }}</button></p>
        } @else if (entries().length === 0) {
          <p class="hint">{{ 'pos.journal.none' | t }}</p>
        } @else {
          <div class="table-wrap">
            <table class="table">
              <thead>
                <tr>
                  <th scope="col">{{ 'pos.journal.number' | t }}</th>
                  <th scope="col">{{ 'pos.journal.date' | t }}</th>
                  <th scope="col">{{ 'pos.journal.step' | t }}</th>
                  <th scope="col" class="num">{{ 'pos.journal.total' | t }}</th>
                </tr>
              </thead>
              <tbody>
                @for (e of entries(); track e.id) {
                  <tr>
                    <td>
                      @if (canOpen()) {
                        <a class="link" [routerLink]="['/accounting/entries', e.id]"><bdi dir="ltr">{{ e.entryNumber }}</bdi></a>
                      } @else {
                        <bdi dir="ltr">{{ e.entryNumber }}</bdi>
                      }
                      @if (e.description) {
                        <span class="sub">{{ e.description }}</span>
                      }
                    </td>
                    <td>{{ e.date | mkDate }}</td>
                    <td><bdi dir="ltr" class="mono">{{ e.step }}</bdi></td>
                    <td class="num"><bdi dir="ltr">{{ e.totalDebitBase | mkAmount: currency() }}</bdi></td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      </section>
    }
  `,
  styles: [POS_STYLES, `.retry { border: 0; background: none; padding: 0; color: var(--mk-primary); font: inherit; cursor: pointer; text-decoration: underline; }`],
})
export class PosJournalEntries {
  private readonly api = inject(PosApi);
  private readonly session = inject(SessionService);
  private readonly errors = inject(ErrorMessages);

  readonly sourceType = input.required<string>();
  readonly sourceId = input.required<string | null | undefined>();
  readonly currency = input<string | null | undefined>(null);
  /** The entries may carry the cost of the goods: also needs `sensitive.viewCost`. */
  readonly costSensitive = input(false);

  /** The entry page is the accounting module's, behind the same permission as the list. */
  protected readonly canOpen = computed(() => this.session.can(GL_REPORTS_VIEW, ACCOUNTING_MODULE));
  protected readonly shown = computed(
    () => !!this.sourceId() && this.canOpen() && (!this.costSensitive() || this.session.can(SENSITIVE.viewCost)),
  );
  protected readonly entries = signal<PosLedgerEntryDto[]>([]);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  private sequence = 0;

  constructor() {
    effect(() => {
      const show = this.shown();
      this.sourceType();
      this.sourceId();
      if (show) untracked(() => void this.load());
    });
  }

  protected async load(): Promise<void> {
    const id = this.sourceId();
    if (!id || !this.shown()) return;
    const run = ++this.sequence;
    this.loading.set(true);
    this.error.set(null);
    try {
      const entries = await this.api.journalEntries(this.sourceType(), id);
      if (run === this.sequence) this.entries.set(entries);
    } catch (error) {
      if (run === this.sequence) this.error.set(this.errors.describe(error));
    } finally {
      if (run === this.sequence) this.loading.set(false);
    }
  }
}
