import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import type { PartnerItemInfo } from '../../core/api/api-partners.types';
import { TreasuryApi } from '../../core/api/api-treasury';
import { ErrorMessages } from '../../core/errors/error-messages';
import { currencyDecimals } from '../../core/i18n/format';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, DigitsPipe, MoneyPipe, TranslatePipe } from '../../core/i18n/pipes';
import { MkButton } from '../../shared/ui/button';
import { todayIso } from '../../shared/ui/calendar';
import { MkCheckbox } from '../../shared/ui/checkbox';
import { Badge } from '../../shared/ui/chips';
import { MkDialog, MkDialogFooter } from '../../shared/ui/dialog';
import { Icon } from '../../shared/ui/icon/icon';
import { MkNumberInput } from '../../shared/ui/number-input';
import { MkRadioGroup } from '../../shared/ui/radio';
import { Skeleton } from '../../shared/ui/skeleton';
import { Counterpart, SettleMode, Settlement, VoucherLineValues, advanceAllowed, allocateOldest, allocationChoices, isPartner, openOf, splitAdvance, sumAmounts } from './voucher-model';

export interface AllocationRequest {
  path: 'receipts' | 'payments';
  companyId: string;
  currency: string;
  line: VoucherLineValues;
}

export interface AllocationResult {
  settlement: Settlement;
  /** The line's amount after the choice (the part that settles, when the rest becomes an advance). */
  amount: number;
  /** An advance line to add for the rest; 0 for none. */
  advance: number;
}

/**
 * How a customer or vendor line settles: the oldest open documents when the voucher posts, documents chosen here (each
 * in full or in part, with the rest left unmatched or recorded as an advance), an advance, or nothing yet. Documents on
 * payment hold show but cannot be chosen.
 */
@Component({
  selector: 'mk-allocation-dialog',
  imports: [TranslatePipe, DatePipe, DigitsPipe, MoneyPipe, MkDialog, MkDialogFooter, MkButton, MkCheckbox, MkNumberInput, MkRadioGroup, Badge, Icon, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="'treasury.allocate.title' | t" width="44rem">
      <div class="body">
        <mk-radio-group [options]="modes()" [value]="mode()" (valueChange)="setMode($any($event))" orientation="vertical" [ariaLabel]="'treasury.allocate.title' | t" />
        @if (mode() === 'manual') {
          @if (error(); as message) {
            <div class="failed" role="alert">
              <p>{{ message }}</p>
              <button type="button" mkButton="outlined" size="sm" (click)="load()">{{ 'common.retry' | t }}</button>
            </div>
          } @else if (items(); as list) {
            @if (list.length) {
              <div class="tools">
                <span class="muted">{{ 'treasury.allocate.openCount' | t: { count: list.length } }}</span>
                <button type="button" mkButton="tonal" size="sm" (click)="fillOldest()"><mk-icon name="sparkles" />{{ 'treasury.allocate.fillOldest' | t }}</button>
              </div>
              <ul>
                @for (item of list; track item.id) {
                  <li [class.held]="item.onHold" [class.chosen]="!!picks()[item.id]">
                    <mk-checkbox
                      [value]="!!picks()[item.id]"
                      [disabled]="!!item.onHold"
                      [ariaLabel]="'treasury.allocate.choose' | t: { number: item.sourceNumber ?? '' }"
                      (valueChange)="toggle(item, $event)"
                    />
                    <div class="what">
                      <bdi dir="ltr" class="doc">{{ item.sourceNumber ?? '—' | mkDigits }}</bdi>
                      <span class="muted">{{ 'treasury.allocate.due' | t: { date: (item.dueDate | mkDate) } }}</span>
                      @if (item.onHold) {
                        <mk-badge tone="danger">{{ 'treasury.allocate.onHold' | t }}</mk-badge>
                      } @else if (item.dueDate < today) {
                        <mk-badge tone="warning">{{ 'treasury.allocate.late' | t }}</mk-badge>
                      }
                    </div>
                    <div class="amounts">
                      <span class="muted">{{ 'treasury.allocate.open' | t }} <bdi dir="ltr" class="mk-num">{{ open(item) | mkMoney: currency() }}</bdi></span>
                      <mk-number-input
                        [value]="picks()[item.id] || null"
                        (valueChange)="set(item, $event)"
                        [min]="0"
                        [max]="open(item)"
                        [fractionDigits]="decimals()"
                        [minFractionDigits]="decimals()"
                        [disabled]="!!item.onHold"
                        [ariaLabel]="'treasury.allocate.amountOf' | t: { number: item.sourceNumber ?? '' }"
                      />
                    </div>
                  </li>
                }
              </ul>
              <dl class="sums">
                <div><dt>{{ 'treasury.allocate.lineAmount' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ amount() | mkMoney: currency() }}</bdi></dd></div>
                <div><dt>{{ 'treasury.allocate.allocated' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ allocated() | mkMoney: currency() }}</bdi></dd></div>
                <div [class.bad]="rest() < 0"><dt>{{ 'treasury.allocate.rest' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ rest() | mkMoney: currency() }}</bdi></dd></div>
              </dl>
              @if (rest() < 0) {
                <p class="error" role="alert">{{ 'treasury.allocate.tooMuch' | t }}</p>
              } @else if (rest() > 0 && canAdvance()) {
                <mk-checkbox [value]="restAsAdvance()" (valueChange)="restAsAdvance.set($event)" [label]="'treasury.allocate.restAsAdvance' | t" />
                @if (!restAsAdvance()) {
                  <p class="muted">{{ 'treasury.allocate.restOpen' | t }}</p>
                }
              } @else if (rest() > 0) {
                <p class="muted">{{ 'treasury.allocate.restOpen' | t }}</p>
              }
            } @else {
              <p class="muted">{{ 'treasury.allocate.nothingOpen' | t }}</p>
            }
          } @else {
            <mk-skeleton height="140px" radius="12px" />
          }
        } @else {
          <p class="muted">{{ 'treasury.allocate.help.' + mode() | t }}</p>
        }
      </div>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="button" mkButton="filled" [disabled]="!valid()" (click)="apply()">{{ 'common.done' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .body { display: grid; gap: 14px; }
    .tools { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    ul { display: grid; margin: 0; padding: 0; list-style: none; max-block-size: 45vh; overflow-y: auto; }
    li { display: grid; grid-template-columns: auto minmax(0, 1fr) minmax(130px, 170px); align-items: center; gap: 6px 12px; padding: 10px 6px; border-block-start: 1px solid var(--mk-outline-variant); }
    li.chosen { background: color-mix(in srgb, var(--mk-primary-container) 45%, transparent); }
    li.held { opacity: 0.75; }
    .what { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; }
    .doc { font: var(--mk-title-s); }
    .amounts { display: grid; gap: 4px; }
    .muted { margin: 0; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .sums { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 12px; margin: 0; padding: 12px 14px; border-radius: 12px; background: var(--mk-surface-container); }
    dt { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    dd { margin: 2px 0 0; font: var(--mk-title-s); }
    .bad dd, .error { color: var(--mk-error); }
    .error { margin: 0; font: var(--mk-body-s); }
    .failed { display: grid; justify-items: start; gap: 8px; color: var(--mk-error); font: var(--mk-body-m); }
    .failed p { margin: 0; }
    @media (max-width: 599px) {
      li { grid-template-columns: auto minmax(0, 1fr); }
      .amounts { grid-column: 2; }
    }
  `,
})
export class AllocationDialog {
  private readonly api = inject(TreasuryApi);
  private readonly errors = inject(ErrorMessages);
  private readonly i18n = inject(I18n);

  readonly visible = model(false);
  readonly request = input<AllocationRequest | null>(null);
  readonly chosen = output<AllocationResult>();

  protected readonly today = todayIso();
  protected readonly mode = signal<SettleMode>('oldest');
  protected readonly items = signal<PartnerItemInfo[] | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly picks = signal<Record<string, number>>({});
  protected readonly restAsAdvance = signal(true);

  protected readonly currency = computed(() => this.request()?.currency ?? 'EGP');
  protected readonly decimals = computed(() => currencyDecimals(this.currency()));
  protected readonly amount = computed(() => this.request()?.line.amount ?? 0);
  protected readonly allocated = computed(() => sumAmounts(Object.values(this.picks()).map((amount) => ({ amount })), this.decimals()));
  /** With no amount on the line yet, the allocations make it. */
  protected readonly rest = computed(() => (this.amount() > 0 ? sumAmounts([{ amount: this.amount() }, { amount: -this.allocated() }], this.decimals()) : 0));
  private readonly kind = computed<Counterpart>(() => this.request()?.line.kind ?? 'Customer');
  protected readonly canAdvance = computed(() => {
    const r = this.request();
    return !!r && advanceAllowed(r.path, this.kind());
  });
  protected readonly modes = computed(() => {
    const list: SettleMode[] = this.canAdvance() ? ['oldest', 'manual', 'advance', 'none'] : ['oldest', 'manual', 'none'];
    return list.map((value) => ({ value, label: this.i18n.t(`treasury.allocate.modes.${value}`) }));
  });
  protected readonly valid = computed(() => this.mode() !== 'manual' || (this.allocated() > 0 && this.rest() >= 0));

  constructor() {
    effect(() => {
      if (!this.visible()) return;
      const r = this.request();
      untracked(() => {
        if (!r) return;
        this.mode.set(r.line.settlement.mode);
        this.picks.set(Object.fromEntries(r.line.settlement.allocations.map((a) => [a.entryId, a.amount])));
        this.restAsAdvance.set(true);
        this.items.set(null);
        if (r.line.settlement.mode === 'manual') void this.load();
      });
    });
  }

  protected setMode(mode: SettleMode): void {
    this.mode.set(mode);
    if (mode === 'manual' && !this.items()) void this.load();
  }

  protected async load(): Promise<void> {
    const r = this.request();
    if (!r || !r.line.counterpartId || !isPartner(r.line.kind)) return;
    this.error.set(null);
    try {
      const items = await this.api.voucherOpenItems(r.path, r.companyId, r.line.counterpartId, r.line.kind, r.currency);
      this.items.set(items);
      // What was settled or held in the meantime drops out; amounts stay within what is open.
      this.picks.update((picks) => Object.fromEntries(items.filter((i) => picks[i.id] > 0 && !i.onHold).map((i) => [i.id, Math.min(picks[i.id], openOf(i))])));
      if (this.allocated() === 0 && this.amount() > 0) this.fillOldest();
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    }
  }

  protected open(item: PartnerItemInfo): number {
    return openOf(item);
  }

  protected fillOldest(): void {
    const items = this.items() ?? [];
    const total = this.amount() > 0 ? this.amount() : items.filter((i) => !i.onHold).reduce((sum, i) => sum + openOf(i), 0);
    this.picks.set(allocateOldest(items, total, this.decimals()));
  }

  protected toggle(item: PartnerItemInfo, chosen: boolean): void {
    const left = this.amount() > 0 ? Math.max(this.rest(), 0) : openOf(item);
    this.set(item, chosen ? (left > 0 ? Math.min(left, openOf(item)) : openOf(item)) : 0);
  }

  protected set(item: PartnerItemInfo, amount: number | null): void {
    const value = Math.min(Math.max(amount ?? 0, 0), openOf(item));
    this.picks.update((picks) => {
      const next = { ...picks };
      if (value > 0) next[item.id] = value;
      else delete next[item.id];
      return next;
    });
  }

  protected apply(): void {
    const r = this.request();
    if (!r || !this.valid()) return;
    const mode = this.mode();
    if (mode !== 'manual') {
      this.chosen.emit({ settlement: { mode, allocations: [] }, amount: this.amount(), advance: 0 });
    } else {
      const allocations = allocationChoices(this.items() ?? [], this.picks());
      const split = this.rest() > 0 && this.canAdvance() && this.restAsAdvance() ? splitAdvance(r.line, this.allocated(), this.decimals()) : { amount: this.amount() > 0 ? this.amount() : this.allocated(), advance: 0 };
      this.chosen.emit({ settlement: { mode: 'manual', allocations }, ...split });
    }
    this.visible.set(false);
  }
}
