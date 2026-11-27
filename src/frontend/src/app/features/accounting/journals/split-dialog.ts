import { ChangeDetectionStrategy, Component, computed, effect, input, model, output, signal, untracked } from '@angular/core';
import type { CostCenterShare } from '../../../core/api/api-accounting.types';
import { NumberPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { DimensionPicker } from '../../../shared/pickers';
import { MkButton, MkIconButton } from '../../../shared/ui/button';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { remainingPercent, splitProblem, splitTotal } from './journal-lines';

interface Share {
  costCenterId: string | null;
  percent: number | null;
}

/**
 * Splits one journal line over several cost centers by percentage (SPEC §8.1); the shares must add up
 * to 100 %. Saving hands the shares back; "no split" clears them.
 */
@Component({
  selector: 'mk-split-dialog',
  imports: [TranslatePipe, NumberPipe, DimensionPicker, MkButton, MkIconButton, MkDialog, MkDialogFooter, MkNumberInput, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="'accounting.split.title' | t" width="34rem">
      <form id="cost-center-split" class="split" (submit)="$event.preventDefault(); apply()">
        <p class="text">{{ 'accounting.split.text' | t }}</p>
        @for (share of shares(); track $index; let i = $index) {
          <div class="share">
            <mk-dimension-picker kind="CostCenter" [companyId]="companyId()" [value]="share.costCenterId" (valueChange)="set(i, { costCenterId: $event })" [ariaLabel]="('lines.costCenter' | t) + ' ' + (i + 1)" />
            <mk-number-input [value]="share.percent" (valueChange)="set(i, { percent: $event })" [fractionDigits]="4" [min]="0" [max]="100" suffix="%" [ariaLabel]="('accounting.split.percent' | t) + ' ' + (i + 1)" />
            <button type="button" mkIconButton [label]="'accounting.split.remove' | t" (click)="remove(i)"><mk-icon name="trash" /></button>
          </div>
        }
        <div class="foot">
          <button type="button" mkButton="text" size="sm" (click)="add()"><mk-icon name="plus" />{{ 'accounting.split.add' | t }}</button>
          <span class="total" [class.off]="problem() === 'total'" role="status">
            {{ 'accounting.split.total' | t }} <bdi dir="ltr" class="mk-num">{{ total() | mkNumber: { maximumFractionDigits: 4 } }}%</bdi>
          </span>
        </div>
        @if (tried() && problem(); as p) {
          <p class="error" role="alert">{{ 'accounting.split.problem.' + p | t }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        @if (value().length) {
          <button type="button" mkButton="danger-text" (click)="clear()">{{ 'accounting.split.clear' | t }}</button>
        }
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="cost-center-split" mkButton="filled">{{ 'accounting.split.apply' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .split { display: grid; gap: 10px; }
    .text { margin: 0; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
    .share { display: grid; grid-template-columns: minmax(0, 1fr) 120px auto; align-items: center; gap: 8px; }
    .foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    .total { font: var(--mk-title-s); color: var(--mk-primary); }
    .total.off { color: var(--mk-error); }
    .error { margin: 0; font: var(--mk-body-s); color: var(--mk-error); }
  `,
})
export class SplitDialog {
  readonly visible = model(false);
  readonly value = input<readonly CostCenterShare[]>([]);
  readonly companyId = input<string | null>(null);
  readonly changed = output<CostCenterShare[]>();

  protected readonly shares = signal<Share[]>([]);
  protected readonly tried = signal(false);
  protected readonly total = computed(() => splitTotal(this.shares().map((s) => ({ costCenterId: s.costCenterId ?? '', percent: s.percent ?? 0 }))));
  protected readonly problem = computed(() => splitProblem(this.shares()));

  constructor() {
    effect(() => {
      if (!this.visible()) return;
      untracked(() => {
        this.tried.set(false);
        const value = this.value();
        this.shares.set(value.length ? value.map((s) => ({ ...s })) : [{ costCenterId: null, percent: 50 }, { costCenterId: null, percent: 50 }]);
      });
    });
  }

  protected set(index: number, change: Partial<Share>): void {
    this.shares.update((list) => list.map((s, i) => (i === index ? { ...s, ...change } : s)));
  }

  protected add(): void {
    this.shares.update((list) => [...list, { costCenterId: null, percent: remainingPercent(list) || null }]);
  }

  protected remove(index: number): void {
    this.shares.update((list) => list.filter((_, i) => i !== index));
  }

  protected clear(): void {
    this.changed.emit([]);
    this.visible.set(false);
  }

  protected apply(): void {
    this.tried.set(true);
    if (this.problem()) return;
    this.changed.emit(this.shares().map((s) => ({ costCenterId: s.costCenterId!, percent: s.percent! })));
    this.visible.set(false);
  }
}
