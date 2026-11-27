import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { AmountPipe, DatePipe, TranslatePipe } from '../../../../core/i18n/pipes';
import { MkButton } from '../../../../shared/ui/button';
import { Badge } from '../../../../shared/ui/chips';
import { MkDialog, MkDialogFooter } from '../../../../shared/ui/dialog';
import { EmptyState } from '../../../../shared/ui/empty-state';
import { Icon } from '../../../../shared/ui/icon/icon';
import { MkInput } from '../../../../shared/ui/input';
import { Pressable } from '../../../../shared/ui/pressable';
import { TillQueue } from '../data/till-queue';
import { TillReceipts } from '../state/till-receipts';
import { TillUi } from '../state/till-ui';
import type { TillReceiptRecord } from './receipt-record';
import { TillReceiptView } from './receipt-view';
import { TillPrinter } from './till-printer';

/** The receipt just paid (or picked to reprint): Print (Enter) and New sale (Esc). */
@Component({
  selector: 'mk-till-receipt-dialog',
  imports: [MkDialog, MkDialogFooter, MkButton, Icon, TranslatePipe, TillReceiptView],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [visible]="ui.dialog() === 'receipt'" [header]="'pos.till.receipt.dialog' | t" width="26rem" (closed)="ui.close('receipt')">
      @if (record(); as r) {
        <p class="state" role="status" data-testid="till-receipt-state">
          <mk-icon [name]="state() === 'sent' ? 'check-circle' : 'cloud-off'" [size]="18" />
          {{ (state() === 'sent' ? 'pos.till.receipt.sent' : 'pos.till.receipt.queued') | t }}
        </p>
        <div class="paper"><mk-till-receipt [record]="r" /></div>
      }
      <ng-container mkDialogFooter>
        <button mkButton="text" type="button" (click)="ui.close('receipt')">{{ 'pos.till.receipt.newSale' | t }}</button>
        <button mkButton="filled" type="button" data-testid="till-print" (click)="print()"><mk-icon name="print" [size]="18" />{{ 'pos.till.receipt.print' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .state { display: flex; align-items: center; gap: 6px; margin: 0 0 8px; font: var(--mk-label-l); color: var(--mk-on-surface-variant); }
    .paper { border: 1px solid var(--mk-outline-variant); border-radius: 12px; overflow: hidden; }
  `,
})
export class TillReceiptDialog {
  protected readonly ui = inject(TillUi);
  private readonly printer = inject(TillPrinter);
  private readonly queue = inject(TillQueue);
  private readonly receipts = inject(TillReceipts);

  protected readonly record = computed(() => {
    const shown = this.ui.receipt();
    return shown ? (this.receipts.get(shown.id) ?? shown) : null;
  });
  protected readonly state = computed(() => {
    const r = this.record();
    return r ? (this.queue.items().find((q) => q.clientId === r.id)?.state ?? (r.server ? 'sent' : 'pending')) : 'pending';
  });

  protected print(): void {
    const r = this.record();
    if (r) this.printer.print({ kind: 'receipt', record: r });
  }
}

/** The till's own receipts, newest first (this device's, kept 90 days): find one by number and reprint it. */
@Component({
  selector: 'mk-till-receipts-dialog',
  imports: [MkDialog, MkInput, Badge, Pressable, EmptyState, TranslatePipe, AmountPipe, DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [visible]="ui.dialog() === 'receipts'" kind="drawer" width="30rem" [header]="'pos.till.receipts.title' | t" (closed)="ui.close('receipts')">
      <input mkInput id="till-receipts-find" dir="ltr" [placeholder]="'pos.till.receipts.find' | t" [value]="query()" (input)="query.set($any($event.target).value)" />
      @if (list().length === 0) {
        <mk-empty-state [compact]="true" [title]="'pos.till.receipts.empty' | t" [message]="'pos.till.receipts.emptyHint' | t" />
      }
      <ul class="list">
        @for (r of list(); track r.id) {
          <li class="row" mkPressable (pressed)="ui.showReceipt(r)">
            <span class="num"><bdi dir="ltr">{{ r.number }}</bdi></span>
            <mk-badge [tone]="r.kind === 'Return' ? 'warning' : 'neutral'">{{ 'pos.receiptKind.' + r.kind | t }}</mk-badge>
            <span class="time"><bdi dir="ltr">{{ r.createdAt | mkDate: 'datetime' }}</bdi></span>
            <bdi dir="ltr" class="total">{{ r.totals.total | mkAmount: r.currency }}</bdi>
          </li>
        }
      </ul>
    </mk-dialog>
  `,
  styles: `
    .list { list-style: none; margin: 12px 0 0; padding: 0; display: grid; gap: 6px; }
    .row { display: grid; grid-template-columns: 1fr auto; gap: 2px 8px; padding: 10px 12px; min-block-size: 48px; border-radius: var(--mk-card-radius); background: var(--mk-surface-container-low); border: 1px solid var(--mk-outline-variant); cursor: pointer; }
    .num { font: var(--mk-title-s); }
    .time { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .total { font: var(--mk-title-s); text-align: end; font-variant-numeric: tabular-nums; }
  `,
})
export class TillReceiptsDialog {
  protected readonly ui = inject(TillUi);
  private readonly receipts = inject(TillReceipts);
  protected readonly query = signal('');
  protected readonly list = computed<TillReceiptRecord[]>(() => {
    const q = this.query().trim().toUpperCase();
    const all = this.receipts.all();
    return (q ? all.filter((r) => r.number.toUpperCase().includes(q)) : all).slice(0, 60);
  });
}
