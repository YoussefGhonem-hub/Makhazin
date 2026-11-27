import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import type { CountItem, PosCashDirection } from '../../../../core/api/api-pos.types';
import { ErrorMessages } from '../../../../core/errors/error-messages';
import { AmountPipe, TranslatePipe } from '../../../../core/i18n/pipes';
import { MkButton } from '../../../../shared/ui/button';
import { MkDialog, MkDialogFooter } from '../../../../shared/ui/dialog';
import { Icon } from '../../../../shared/ui/icon/icon';
import { MkInput } from '../../../../shared/ui/input';
import { MkNumberInput } from '../../../../shared/ui/number-input';
import { cashVariance } from '../engine/pos-rules';
import { TillOverride } from '../override/till-override';
import { cashOutNeedsOverride } from '../sale/cart';
import { resultReason } from '../status/queue-panel';
import { TillContext } from '../state/till-context';
import { TillReceipts } from '../state/till-receipts';
import { TillShift } from '../state/till-shift';
import { TillUi } from '../state/till-ui';
import { countTotal, denominationKey, denominationsFor } from './denominations';
import { expectedOf, localTotals } from './shift-record';

type Direction = Exclude<PosCashDirection, null>;

/**
 * Cash in or out of the drawer (ADR 0015 §4): a reason of that direction (the settings' cash reasons), an amount above zero, notes; a cash
 * out above the cashier's payout limit needs a supervisor (§6).
 */
@Component({
  selector: 'mk-till-cash-dialog',
  imports: [MkDialog, MkDialogFooter, MkButton, MkInput, MkNumberInput, Icon, TranslatePipe, AmountPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [visible]="ui.dialog() === 'cash'" [header]="'pos.till.cash.title' | t" width="30rem" [dismissable]="!busy()" (closed)="ui.close('cash')">
      <div class="seg" role="radiogroup" [attr.aria-label]="'pos.till.cash.direction' | t">
        @for (d of directions; track d) {
          <button type="button" class="opt" role="radio" [attr.aria-checked]="direction() === d" [class.is-on]="direction() === d" (click)="setDirection(d)">
            <mk-icon [name]="d === 'In' ? 'arrow-down-to-line' : 'arrow-up-from-line'" [size]="18" />{{ 'pos.direction.' + d | t }}
          </button>
        }
      </div>
      <p class="label">{{ 'pos.till.cash.reason' | t }}</p>
      @if (reasons().length === 0) {
        <p class="hint">{{ 'pos.till.cash.noReasons' | t }}</p>
      } @else {
        <div class="reasons" role="radiogroup" [attr.aria-label]="'pos.till.cash.reason' | t">
          @for (r of reasons(); track r.id) {
            <button type="button" class="opt" role="radio" [attr.aria-checked]="reason() === r.id" [class.is-on]="reason() === r.id" (click)="reason.set(r.id)">
              <span dir="auto">{{ ctx.name(r) }}</span>
            </button>
          }
        </div>
      }
      <label class="mk-field" for="till-cash-amount">
        <span class="mk-field__label">{{ 'pos.till.cash.amount' | t }}</span>
        <mk-number-input inputId="till-cash-amount" [(value)]="amount" [min]="0" [fractionDigits]="ctx.decimals()" [suffix]="ctx.currency()" />
        @if (needsSupervisor()) {
          <span class="mk-field__hint">{{ 'pos.till.cash.aboveLimit' | t: { limit: (ctx.cashier()?.cashPayoutLimit ?? 0 | mkAmount: ctx.currency()) } }}</span>
        }
      </label>
      <label class="mk-field">
        <span class="mk-field__label">{{ 'pos.till.cash.notes' | t }}</span>
        <input mkInput id="till-cash-notes" dir="auto" maxlength="500" [value]="notes()" (input)="notes.set($any($event.target).value)" />
      </label>
      @if (error()) {
        <p class="error" role="alert">{{ error() }}</p>
      }
      <ng-container mkDialogFooter>
        <button mkButton="text" type="button" (click)="ui.close('cash')">{{ 'common.cancel' | t }}</button>
        <button mkButton="filled" type="button" [loading]="busy()" [disabled]="!valid()" (click)="save()">{{ 'pos.till.cash.save' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .seg, .reasons { display: grid; gap: 8px; grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr)); margin-block-end: 12px; }
    .opt {
      display: flex; align-items: center; gap: 8px; min-block-size: 48px; padding: 8px 12px; border-radius: var(--mk-card-radius); cursor: pointer;
      border: 1px solid var(--mk-outline-variant); background: var(--mk-surface-container-low); color: var(--mk-on-surface); font: var(--mk-label-l);
      transition: transform var(--mk-fast) var(--mk-ease-spring);
    }
    .opt:active { transform: scale(0.97); }
    .opt:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    @media (prefers-reduced-motion: reduce) { .opt:active { transform: none; opacity: 0.8; } }
    .opt.is-on { border-color: var(--mk-primary); background: var(--mk-primary-container); color: var(--mk-on-primary-container); }
    .label { margin: 0 0 6px; font: var(--mk-label-l); color: var(--mk-on-surface-variant); }
    .hint { margin: 0 0 12px; color: var(--mk-on-surface-variant); }
    .error { color: var(--mk-error); margin: 8px 0 0; }
  `,
})
export class TillCashDialog {
  protected readonly ui = inject(TillUi);
  protected readonly ctx = inject(TillContext);
  private readonly shift = inject(TillShift);
  private readonly override = inject(TillOverride);
  private readonly errors = inject(ErrorMessages);

  protected readonly directions: Direction[] = ['In', 'Out'];
  protected readonly direction = signal<Direction>('Out');
  protected readonly reason = signal<string | null>(null);
  protected readonly amount = signal<number | null>(null);
  protected readonly notes = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly reasons = computed(() =>
    (this.ctx.config()?.cashReasons ?? []).filter((r) => r.isActive && (r.direction === null || r.direction === this.direction())),
  );
  protected readonly needsSupervisor = computed(() => this.direction() === 'Out' && cashOutNeedsOverride(this.ctx.cashier(), this.amount() ?? 0));
  protected readonly valid = computed(() => (this.amount() ?? 0) > 0 && !!this.reasons().find((r) => r.id === this.reason()) && !this.busy());

  constructor() {
    effect(() => {
      if (this.ui.dialog() !== 'cash') return;
      untracked(() => {
        this.amount.set(null);
        this.notes.set('');
        this.error.set(null);
        this.reason.set(this.reasons().length === 1 ? this.reasons()[0].id : null);
      });
    });
  }

  protected setDirection(d: Direction): void {
    this.direction.set(d);
    if (!this.reasons().some((r) => r.id === this.reason())) this.reason.set(this.reasons().length === 1 ? this.reasons()[0].id : null);
  }

  protected async save(): Promise<void> {
    const amount = this.amount() ?? 0;
    const reasonId = this.reason();
    if (!this.valid() || !reasonId) return;
    let grant = null;
    if (this.needsSupervisor()) {
      grant = await this.override.request('cashOut', amount);
      if (!grant) return;
    }
    this.busy.set(true);
    this.error.set(null);
    try {
      const outcome = await this.shift.cashMovement({ direction: this.direction(), reasonId, amount, notes: this.notes().trim() || null, override: grant });
      if (outcome.ok) this.ui.close('cash');
      else this.error.set(resultReason(this.errors, outcome.result));
    } catch (error) {
      this.error.set(this.errors.describe(error));
    } finally {
      this.busy.set(false);
    }
  }
}

/**
 * Closing the shift (ADR 0015 §4): the cash counted by denomination (or typed as one amount), the other tenders optional (a tender not
 * counted is taken as expected), the expected cash and the variance from the till's own figures, notes; then the Z report.
 */
@Component({
  selector: 'mk-till-close-dialog',
  imports: [MkDialog, MkDialogFooter, MkButton, MkInput, MkNumberInput, Icon, TranslatePipe, AmountPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let cur = ctx.currency();
    <mk-dialog [visible]="ui.dialog() === 'close'" [header]="'pos.till.close.title' | t" width="38rem" [dismissable]="!busy()" (closed)="ui.close('close')">
      @if (cashKey()) {
        <div class="cash-head">
          <h3>{{ 'pos.till.close.cash' | t }}</h3>
          <button mkButton="text" size="sm" type="button" (click)="byTotal.set(!byTotal())">
            {{ (byTotal() ? 'pos.till.close.byNotes' : 'pos.till.close.byTotal') | t }}
          </button>
        </div>
        @if (byTotal()) {
          <label class="mk-field" for="till-count-total">
            <span class="mk-field__label">{{ 'pos.till.close.counted' | t }}</span>
            <mk-number-input inputId="till-count-total" [(value)]="typedCash" [min]="0" [fractionDigits]="ctx.decimals()" [suffix]="cur" />
          </label>
        } @else {
          <div class="notes" data-testid="till-denominations">
            @for (d of denominations(); track d.value) {
              <label class="den" [for]="'till-den-' + d.value">
                <span class="value"><mk-icon [name]="d.kind === 'note' ? 'banknote' : 'coins'" [size]="16" /><bdi dir="ltr">{{ d.value | mkAmount: cur }}</bdi></span>
                <mk-number-input
                  [inputId]="'till-den-' + d.value"
                  [value]="pieces()[key(d)] ?? null"
                  (valueChange)="setPieces(d, $event)"
                  [min]="0"
                  showButtons
                  [ariaLabel]="'pos.till.close.pieces' | t: { value: d.value }"
                />
              </label>
            }
          </div>
        }
        <dl class="sum">
          <div><dt>{{ 'pos.till.close.expected' | t }}</dt><dd><bdi dir="ltr">{{ expectedCash() | mkAmount: cur }}</bdi></dd></div>
          <div><dt>{{ 'pos.till.close.counted' | t }}</dt><dd data-testid="till-counted"><bdi dir="ltr">{{ countedCash() | mkAmount: cur }}</bdi></dd></div>
          <div class="variance" [class.short]="variance() < 0" [class.over]="variance() > 0">
            <dt>{{ (variance() < 0 ? 'pos.till.close.short' : variance() > 0 ? 'pos.till.close.over' : 'pos.till.close.balanced') | t }}</dt>
            <dd><bdi dir="ltr">{{ variance() | mkAmount: cur }}</bdi></dd>
          </div>
        </dl>
      }
      @if (others().length) {
        <h3>{{ 'pos.till.close.others' | t }}</h3>
        @for (m of others(); track m.key) {
          <label class="mk-field other" [for]="'till-count-' + m.key">
            <span class="mk-field__label" dir="auto">{{ ctx.name(m) }} · {{ 'pos.till.close.expected' | t }} <bdi dir="ltr">{{ expected(m.key) | mkAmount: cur }}</bdi></span>
            <mk-number-input [inputId]="'till-count-' + m.key" [value]="otherCounts()[m.key] ?? null" (valueChange)="setOther(m.key, $event)" [min]="0" [fractionDigits]="ctx.decimals()" [placeholder]="'pos.till.close.notCounted' | t" />
          </label>
        }
      }
      <label class="mk-field">
        <span class="mk-field__label">{{ 'pos.till.close.notes' | t }}</span>
        <input mkInput id="till-close-notes" dir="auto" maxlength="500" [value]="notes()" (input)="notes.set($any($event.target).value)" />
      </label>
      @if (error()) {
        <p class="error" role="alert">{{ error() }}</p>
      }
      <ng-container mkDialogFooter>
        <button mkButton="text" type="button" (click)="ui.close('close')">{{ 'common.cancel' | t }}</button>
        <button mkButton="filled" type="button" data-testid="till-close-confirm" [loading]="busy()" (click)="close()">
          <mk-icon name="door-closed" [size]="18" />{{ 'pos.till.close.confirm' | t }}
        </button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    h3 { margin: 8px 0; font: var(--mk-title-s); }
    .cash-head { display: flex; align-items: center; justify-content: space-between; }
    .notes { display: grid; grid-template-columns: repeat(auto-fill, minmax(10.5rem, 1fr)); gap: 8px 12px; }
    .den { display: grid; gap: 4px; }
    .value { display: inline-flex; align-items: center; gap: 6px; font: var(--mk-label-l); color: var(--mk-on-surface-variant); }
    .sum { margin: 12px 0; display: grid; gap: 4px; padding: 12px; border-radius: 12px; background: var(--mk-surface-container); }
    .sum > div { display: flex; justify-content: space-between; }
    dd { margin: 0; font-variant-numeric: tabular-nums; }
    .variance { font: var(--mk-title-s); }
    .short dd { color: var(--mk-error); }
    .over dd { color: var(--mk-tertiary); }
    .other { margin-block-end: 8px; }
    .error { color: var(--mk-error); margin: 8px 0 0; }
  `,
})
export class TillCloseDialog {
  protected readonly ui = inject(TillUi);
  protected readonly ctx = inject(TillContext);
  private readonly shift = inject(TillShift);
  private readonly receipts = inject(TillReceipts);
  private readonly errors = inject(ErrorMessages);

  protected readonly byTotal = signal(false);
  protected readonly typedCash = signal<number | null>(null);
  protected readonly pieces = signal<Record<string, number | null>>({});
  protected readonly otherCounts = signal<Record<string, number | null>>({});
  protected readonly notes = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly denominations = computed(() => denominationsFor(this.ctx.currency()));
  protected readonly cashKey = computed(() => this.ctx.cashMethod()?.key ?? null);
  protected readonly others = computed(() => this.ctx.methods().filter((m) => m.kind !== 'Cash'));
  private readonly totals = computed(() => {
    const s = this.shift.current();
    return s ? localTotals(s, this.receipts.forShift(s.id), this.ctx.methods()) : null;
  });
  protected readonly expectedCash = computed(() => (this.cashKey() && this.totals() ? expectedOf(this.totals()!, this.cashKey()!) : 0));
  protected readonly countedCash = computed(() => (this.byTotal() ? (this.typedCash() ?? 0) : countTotal(this.pieces(), this.denominations())));
  protected readonly variance = computed(() => cashVariance(this.countedCash(), this.expectedCash()));

  constructor() {
    effect(() => {
      if (this.ui.dialog() !== 'close') return;
      untracked(() => {
        this.pieces.set({});
        this.otherCounts.set({});
        this.typedCash.set(null);
        this.notes.set('');
        this.error.set(null);
      });
    });
  }

  protected key = denominationKey;

  protected expected(methodKey: string): number {
    const totals = this.totals();
    return totals ? expectedOf(totals, methodKey) : 0;
  }

  protected setPieces(d: { value: number }, count: number | null): void {
    this.pieces.update((p) => ({ ...p, [denominationKey({ value: d.value, kind: 'note' })]: count }));
  }

  protected setOther(key: string, value: number | null): void {
    this.otherCounts.update((c) => ({ ...c, [key]: value }));
  }

  protected async close(): Promise<void> {
    if (this.busy()) return;
    const counts: CountItem[] = [];
    const cash = this.cashKey();
    if (cash) counts.push({ methodKey: cash, counted: this.countedCash() });
    for (const [methodKey, counted] of Object.entries(this.otherCounts())) {
      if (counted != null && counted >= 0) counts.push({ methodKey, counted });
    }
    this.busy.set(true);
    this.error.set(null);
    try {
      const outcome = await this.shift.close(counts, this.notes().trim() || null);
      if (outcome.ok) this.ui.close('close');
      else this.error.set(resultReason(this.errors, outcome.result));
    } catch (error) {
      this.error.set(this.errors.describe(error));
    } finally {
      this.busy.set(false);
    }
  }
}
