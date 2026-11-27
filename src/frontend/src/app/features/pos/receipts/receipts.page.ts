import { ChangeDetectionStrategy, Component, computed, effect, inject, input, untracked } from '@angular/core';
import { Router } from '@angular/router';
import type { EInvoiceStatus, PosReceiptKind } from '../../../core/api/api-pos.types';
import type { ListFilter } from '../../../core/api/api-types';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { eq, posList } from '../shared/pos-list';
import { PosNames } from '../shared/pos-names';
import { PosEInvoiceStatus, PosFlags } from '../shared/pos-parts';
import { flagList } from '../shared/pos-rules';

interface ReceiptRow {
  id: string;
  kind: PosReceiptKind;
  number: string;
  date: string;
  madeAt: string;
  shiftId: string;
  terminalId: string;
  branchId: string;
  cashierId: string;
  customerId: string | null;
  customerMobile: string | null;
  total: number;
  tax: number;
  paid: number;
  offline: boolean;
  flags: string | null;
  eInvoiceStatus: EInvoiceStatus;
}

const KINDS: readonly PosReceiptKind[] = ['Sale', 'Return'];
const E_INVOICE: readonly EInvoiceStatus[] = ['NotRequired', 'Pending', 'Submitted', 'Accepted', 'Rejected', 'Cancelled'];

/**
 * POS sales and returns (P13, ADR 0015 §6) on the list engine, newest first: the number, kind, time, terminal, cashier, customer mobile,
 * totals, whether it was made offline, its sync flags and its e-receipt status. Without `sensitive.posAllShifts` the API answers the
 * user's own receipts only. `?shiftId=` keeps one shift's.
 */
@Component({
  selector: 'mk-pos-receipts-page',
  imports: [TranslatePipe, Page, DataGrid, GridCell, MkButton, Badge, Icon, PosFlags, PosEInvoiceStatus],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'pos.receipts.title' | t" [subtitle]="'pos.receipts.hint' | t">
      @if (shiftId()) {
        <div class="scope" role="status">
          <mk-icon name="filter" [size]="16" /><span>{{ 'pos.receipts.scopeShift' | t }}</span>
          <button type="button" mkButton="text" size="sm" (click)="clearScope()">{{ 'pos.lists.showAll' | t }}</button>
        </div>
      }
      <mk-data-grid gridId="pos.receipts" [source]="list" [emptyTitle]="'pos.receipts.empty' | t" [emptyMessage]="'pos.receipts.emptyHint' | t" (rowClick)="open($event)">
        <ng-template mkCell="kind" let-row>
          <mk-badge [tone]="$any(row).kind === 'Return' ? 'warning' : 'neutral'">
            <mk-icon [name]="$any(row).kind === 'Return' ? 'undo' : 'receipt'" [size]="13" />{{ 'pos.receiptKind.' + $any(row).kind | t }}
          </mk-badge>
        </ng-template>
        <ng-template mkCell="flags" let-row><mk-pos-flags [flags]="flags($any(row).flags)" /></ng-template>
        <ng-template mkCell="eInvoiceStatus" let-row><mk-pos-einvoice [status]="$any(row).eInvoiceStatus" /></ng-template>
      </mk-data-grid>
    </mk-page>
  `,
  styles: `
    .scope { display: flex; align-items: center; gap: 8px; margin-block-end: 12px; padding: 6px 6px 6px 12px; border-radius: var(--mk-field-radius); background: var(--mk-secondary-container); color: var(--mk-on-secondary-container); font: var(--mk-body-m); }
    .scope span { flex: 1; }
  `,
})
export class ReceiptsPage {
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly names = inject(PosNames);
  private readonly branches = inject(BranchContext);

  /** Query parameter: one shift's receipts. */
  readonly shiftId = input<string | null>(null);

  private readonly currency = computed(() => this.branches.company()?.baseCurrency ?? 'EGP');
  private readonly fixed = computed<ListFilter[]>(() => (this.shiftId() ? [eq('shiftId', this.shiftId())] : []));

  protected readonly list = posList<ReceiptRow>('pos.receipts', {
    sort: { field: 'madeAt', desc: true },
    fixed: this.fixed,
    columns: {
      number: { ltr: true, width: '170px', mobile: 'title' },
      kind: { type: 'custom', width: '120px', mobile: 'meta', options: KINDS.map((k) => ({ value: k, label: this.i18n.t(`pos.receiptKind.${k}`) })) },
      date: { hidden: true },
      madeAt: { width: '170px', mobile: 'subtitle' },
      shiftId: { hidden: true },
      terminalId: { value: (r) => this.names.terminalName(r.terminalId) || '—' },
      branchId: { value: (r) => this.names.branchName(r.branchId) || '—', hidden: true },
      cashierId: { value: (r) => this.names.userName(r.cashierId) || '—' },
      customerMobile: { ltr: true, width: '140px' },
      total: { currency: this.currency(), width: '130px', mobile: 'status' },
      tax: { currency: this.currency() },
      paid: { currency: this.currency(), width: '130px' },
      offline: { width: '100px' },
      flags: { type: 'custom', width: '220px' },
      eInvoiceStatus: { type: 'custom', width: '150px', options: E_INVOICE.map((s) => ({ value: s, label: this.i18n.t(`pos.eInvoiceStatus.${s}`) })) },
    },
  });

  constructor() {
    void this.names.loadTerminals();
    effect(() => {
      this.fixed();
      untracked(() => (this.list.definition() ? void this.list.refilter() : void this.list.load()));
    });
    effect(() => {
      const rows = this.list.rows();
      untracked(() => void this.names.loadUsers(rows.map((r) => r.cashierId)));
    });
  }

  protected flags(value: string | null): string[] {
    return flagList(value);
  }

  protected clearScope(): void {
    void this.router.navigate(['/pos/receipts']);
  }

  protected open(row: ReceiptRow): void {
    void this.router.navigate(['/pos/receipts', row.id]);
  }
}
