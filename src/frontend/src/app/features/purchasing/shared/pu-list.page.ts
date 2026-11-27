import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { listSource } from '../../../shared/data-grid/list-source';
import { displayNumber } from '../../../shared/document/lifecycle';
import { MkButton } from '../../../shared/ui/button';
import { Badge, LIFECYCLE_TONES, StatusChip } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { MenuItem, MkMenuButton } from '../../../shared/ui/menu';
import { Page } from '../../../shared/ui/page';
import { BillFromDialog } from '../bills/bill-from-dialog';
import { ReceiveDialog } from '../orders/receive-dialog';
import { PU_TYPES, PURCHASING_MODULE, PuTypeName } from '../purchasing.access';
import { ReturnDialog } from '../receipts/return-dialog';
import { PuNames } from './pu-names';

interface PuListRow {
  id: string;
  number: string | null;
  draftReference: string;
  status: string;
  [field: string]: unknown;
}

/** How a list makes a new document: a blank form, or Copy From a source document. */
type Creation = 'form' | 'receive' | 'bill' | 'return';

const CREATION: Record<PuTypeName, Creation> = {
  request: 'form',
  rfq: 'form',
  order: 'form',
  receipt: 'receive',
  bill: 'bill',
  return: 'return',
  debitNote: 'form',
  landedCost: 'form',
};

/**
 * Every purchasing document list on the server list engine (`pu.requests`, `pu.orders`…; route
 * data `puType`): search, filters, saved filters, group-by and Excel / PDF export from the engine
 * (the server drops the purchase-price columns for users who may not see them), with the vendor,
 * warehouse and branch names, the status chip, the match and hold of bills, and New. A receipt or
 * a return is always copied from its order or receipt, so New opens that choice.
 */
@Component({
  selector: 'mk-pu-list-page',
  imports: [TranslatePipe, DataGrid, GridCell, MkButton, MkMenuButton, StatusChip, Badge, Icon, Page, ReceiveDialog, BillFromDialog, ReturnDialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'purchasing.lists.' + name + '.title' | t" [subtitle]="'purchasing.lists.' + name + '.hint' | t" width="wide">
      @if (canCreate()) {
        <ng-container mkActions>
        @if (creation === 'bill') {
          <mk-menu-button variant="filled" icon="plus" [text]="'purchasing.lists.' + name + '.new' | t" [label]="'purchasing.lists.' + name + '.new' | t" [items]="billItems()" />
        } @else {
          <button type="button" mkButton="filled" (click)="create()"><mk-icon name="plus" />{{ 'purchasing.lists.' + name + '.new' | t }}</button>
        }
        </ng-container>
      }
      <mk-data-grid
        [gridId]="type.list"
        [source]="list"
        [emptyTitle]="'purchasing.lists.' + name + '.emptyTitle' | t"
        [emptyMessage]="'purchasing.lists.' + name + '.emptyMessage' | t"
        [emptyActionLabel]="canCreate() && creation !== 'bill' ? ('purchasing.lists.' + name + '.new' | t) : null"
        (emptyAction)="create()"
        (rowClick)="open($event)"
      >
        <ng-template mkCell="status" let-row>
          <mk-status-chip [tone]="tones[$any(row).status] ?? 'outline'">{{ 'document.status.' + $any(row).status | t }}</mk-status-chip>
        </ng-template>
        <ng-template mkCell="matchStatus" let-row>
          @if ($any(row).matchStatus === 'Exceptions') {
            <mk-badge tone="warning">{{ 'purchasing.match.status.Exceptions' | t }}</mk-badge>
          } @else if ($any(row).matchStatus === 'Matched') {
            <mk-badge tone="success">{{ 'purchasing.match.status.Matched' | t }}</mk-badge>
          }
        </ng-template>
        <ng-template mkCell="onHold" let-row>
          @if ($any(row).onHold) {
            <mk-badge tone="danger"><mk-icon name="pause-circle" [size]="14" />{{ 'purchasing.hold.onHold' | t }}</mk-badge>
          }
        </ng-template>
        <ng-template mkCell="origin" let-row>
          @if ($any(row).origin === 'Replenishment') {
            <mk-badge tone="info"><mk-icon name="refresh" [size]="14" />{{ 'purchasing.request.origin.Replenishment' | t }}</mk-badge>
          } @else {
            <span>{{ 'purchasing.request.origin.' + $any(row).origin | t }}</span>
          }
        </ng-template>
        <ng-template mkCell="inWarehouse" let-row>
          @if ($any(row).inWarehouse) {
            <mk-badge tone="attention"><mk-icon name="warehouse" [size]="14" />{{ 'purchasing.receipt.inWarehouse' | t }}</mk-badge>
          }
        </ng-template>
      </mk-data-grid>
    </mk-page>

    @if (creation === 'receive') {
      <mk-pu-receive-dialog [(visible)]="choosing" (created)="openCreated('receipt', $event)" />
    }
    @if (creation === 'return') {
      <mk-pu-return-dialog [(visible)]="choosing" (created)="openCreated('return', $event)" />
    }
    @if (creation === 'bill') {
      <mk-pu-bill-from-dialog [(visible)]="billing" [mode]="billMode()" (created)="openCreated('bill', $event)" />
    }
  `,
})
export class PuListPage {
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);
  private readonly names = inject(PuNames);

  protected readonly name = inject(ActivatedRoute).snapshot.data['puType'] as PuTypeName;
  protected readonly type = PU_TYPES[this.name];
  protected readonly creation = CREATION[this.name];
  protected readonly tones = LIFECYCLE_TONES;
  protected readonly choosing = signal(false);
  protected readonly billing = signal(false);
  protected readonly billMode = signal<'receipts' | 'order'>('receipts');

  protected readonly list = listSource<PuListRow>(this.type.list, { columns: columnOverrides(this.names) });

  protected readonly canCreate = computed(() => this.session.can(perm(this.type.resource, 'create'), PURCHASING_MODULE));

  protected readonly billItems = computed<MenuItem[]>(() => {
    this.i18n.locale();
    return [
      { label: this.i18n.t('purchasing.bill.fromReceipts'), icon: 'package-check', command: () => this.chooseBill('receipts') },
      { label: this.i18n.t('purchasing.bill.fromOrder'), icon: 'file-text', command: () => this.chooseBill('order') },
      { separator: true },
      { label: this.i18n.t('purchasing.bill.expenseBill'), icon: 'receipt', command: () => void this.router.navigateByUrl(`${this.type.route}/new`) },
    ];
  });

  constructor() {
    void this.list.load();
  }

  protected create(): void {
    if (this.creation === 'form') void this.router.navigateByUrl(`${this.type.route}/new`);
    else if (this.creation === 'bill') this.chooseBill('receipts');
    else this.choosing.set(true);
  }

  private chooseBill(mode: 'receipts' | 'order'): void {
    this.billMode.set(mode);
    this.billing.set(true);
  }

  protected open(row: PuListRow): void {
    void this.router.navigate([this.type.route, row.id]);
  }

  protected openCreated(type: PuTypeName, id: string): void {
    void this.router.navigate([PU_TYPES[type].route, id]);
  }
}

/** The list columns the module adjusts: names for ids, chips, the phone card roles. */
export function columnOverrides(names: PuNames): Record<string, Partial<GridColumn<PuListRow>>> {
  const id = (field: string) => (r: PuListRow) => r[field] as string | null;
  return {
    number: { value: (r) => displayNumber(r), ltr: true, mobile: 'title' },
    status: { type: 'custom', mobile: 'status' },
    vendorId: { value: (r) => names.partner(id('vendorId')(r)), mobile: 'subtitle' },
    partnerId: { value: (r) => names.partner(id('partnerId')(r)), mobile: 'subtitle' },
    itemId: { value: (r) => names.item(id('itemId')(r)), mobile: 'title' },
    warehouseId: { value: (r) => names.warehouse(id('warehouseId')(r), r['companyId'] as string) },
    branchId: { value: (r) => names.branch(id('branchId')(r)) },
    documentDate: { mobile: 'meta' },
    matchStatus: { type: 'custom' },
    onHold: { type: 'custom' },
    origin: { type: 'custom' },
    inWarehouse: { type: 'custom' },
    vendorInvoiceNumber: { ltr: true },
  };
}
