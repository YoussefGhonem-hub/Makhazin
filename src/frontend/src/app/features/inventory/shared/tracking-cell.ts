import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, booleanAttribute, computed, input, output } from '@angular/core';
import { DatePipe, NumberPipe, QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { todayIso } from '../../../shared/ui/calendar';
import { Icon } from '../../../shared/ui/icon/icon';
import { TrackedItem, TrackingProblem, TrackingValue, expiryState } from './tracking';

/**
 * A line's batch or serials in the line editor: what is entered, and what is still missing. It is a button that opens the tracking dialog
 * (Enter or a click); the line editor reaches it with Tab and the arrows like any cell.
 */
@Component({
  selector: 'mk-inv-tracking-cell',
  imports: [NgTemplateOutlet, TranslatePipe, DatePipe, NumberPipe, QuantityPipe, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (!item() || item()!.tracking === 'None') {
      <span class="none">—</span>
    } @else if (readonly()) {
      <span class="text"><ng-container [ngTemplateOutlet]="body" /></span>
    } @else {
      <button
        type="button"
        class="cell"
        role="combobox"
        aria-haspopup="dialog"
        aria-expanded="false"
        aria-controls="mk-inv-tracking"
        [attr.aria-label]="'inventory.tracking.open' | t: { n: index() + 1 }"
        [class.missing]="problem() !== null"
        (click)="opened.emit()"
      >
        <ng-container [ngTemplateOutlet]="body" />
      </button>
    }
    <ng-template #body>
      @if (item()!.tracking === 'Batch') {
        @if (value().batchNumber; as batch) {
          <bdi dir="ltr" class="main">{{ batch }}</bdi>
          @if (value().expiryDate; as expiry) {
            <span class="sub" [class.bad]="state() === 'expired'">{{ expiry | mkDate }}</span>
          }
        } @else {
          <span class="ask"><mk-icon name="layers" [size]="14" />{{ (optional() ? 'inventory.tracking.byRule' : 'inventory.tracking.chooseBatch') | t }}</span>
        }
      } @else {
        @if (value().serialNumbers.length) {
          <bdi dir="ltr" class="main">{{ value().serialNumbers.length | mkNumber }} / {{ baseQuantity() | mkQty }}</bdi>
          <bdi dir="ltr" class="sub">{{ value().serialNumbers[0] }}{{ value().serialNumbers.length > 1 ? '…' : '' }}</bdi>
        } @else {
          <span class="ask"><mk-icon name="hash" [size]="14" />{{ (optional() ? 'inventory.tracking.byRule' : 'inventory.tracking.enterSerials') | t }}</span>
        }
      }
    </ng-template>
  `,
  styles: `
    :host { display: block; min-inline-size: 0; }
    .none { padding-inline: 8px; color: var(--mk-on-surface-variant); }
    .text { display: flex; flex-direction: column; padding-inline: 8px; }
    .cell { display: flex; flex-direction: column; justify-content: center; inline-size: 100%; min-block-size: 36px; padding: 2px 10px; border: 1px solid transparent; border-radius: var(--mk-field-radius); background: transparent; color: var(--mk-on-surface); font: var(--mk-body-m); text-align: start; cursor: pointer; }
    .cell:hover { background: var(--mk-state-hover); }
    .cell:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: -2px; }
    .cell.missing { border-color: var(--mk-error); }
    .main { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .sub { font: var(--mk-body-s); color: var(--mk-on-surface-variant); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .sub.bad { color: var(--mk-error); }
    .ask { display: inline-flex; align-items: center; gap: 6px; color: var(--mk-on-surface-variant); }
    .missing .ask { color: var(--mk-error); }
  `,
})
export class TrackingCell {
  readonly item = input<TrackedItem | null>(null);
  readonly value = input.required<TrackingValue>();
  readonly baseQuantity = input(0);
  readonly problem = input<TrackingProblem | null>(null);
  readonly index = input(0);
  readonly date = input<string | null>(null);
  readonly readonly = input(false, { transform: booleanAttribute });
  /** The server picks when nothing is entered. */
  readonly optional = input(false, { transform: booleanAttribute });
  readonly opened = output<void>();

  protected readonly state = computed(() => expiryState(this.value().expiryDate, this.date() ?? todayIso()));
}
