import { ChangeDetectionStrategy, Component, Injector, OnInit, computed, effect, inject, input, runInInjectionContext, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { SENSITIVE } from '../../../core/session/permission-keys';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn, GridState } from '../../../shared/data-grid/data-grid.types';
import { listSource, type ListSource } from '../../../shared/data-grid/list-source';
import { displayNumber } from '../../../shared/document/lifecycle';
import { MkButton } from '../../../shared/ui/button';
import { Badge, LIFECYCLE_TONES, StatusChip, type BadgeTone } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { SkeletonList } from '../../../shared/ui/skeleton';
import { SALES_MODULE } from '../sales.access';
import { SalesNames } from '../shared/sales-names';

export type SalesListKind = 'quotation' | 'order' | 'delivery' | 'invoice' | 'return' | 'creditNote' | 'priceList' | 'discount' | 'rep';

/** One list of the module: its list key, where its rows open, the permission resource, and the New button (none for copied documents). */
export interface SalesListConfig {
  list: string;
  path: string;
  resource: string;
  kind: SalesListKind;
  titleKey: string;
  newKey: string | null;
}

interface SalesRow {
  id: string;
  number?: string | null;
  draftReference?: string;
  status?: string;
  customerId?: string | null;
  salesRepId?: string | null;
  branchId?: string | null;
  warehouseId?: string | null;
  itemId?: string | null;
  accepted?: boolean | null;
  creditStatus?: string;
  eInvoiceStatus?: string | null;
  inWarehouse?: boolean;
  toInspection?: boolean;
  isActive?: boolean;
  isDefault?: boolean;
  nameAr?: string;
  nameEn?: string;
}

const DOCUMENTS: readonly SalesListKind[] = ['quotation', 'order', 'delivery', 'invoice', 'return', 'creditNote'];
const CREDIT_TONES: Record<string, BadgeTone> = { Ok: 'success', ApprovalRequired: 'warning', Overridden: 'attention', NotChecked: 'neutral' };
const EINVOICE_TONES: Record<string, BadgeTone> = { NotRequired: 'neutral', Pending: 'warning', Submitted: 'info', Accepted: 'success', Rejected: 'danger', Cancelled: 'neutral' };

/**
 * A list of the module on the list engine (P4): quotations, orders, deliveries, invoices, returns, credit notes, price lists, discount
 * rules and reps. Search, filters, saved filters, group-by, custom fields, Excel and PDF are the engine's; the documents open newest first.
 * Ids show as names (customers, reps, warehouses, branches, items), statuses and states as chips; cost and margin columns come only for
 * those who may see them (the server leaves them out of the list and its exports otherwise).
 */
@Component({
  selector: 'mk-sales-list-page',
  imports: [RouterLink, TranslatePipe, Page, DataGrid, GridCell, MkButton, StatusChip, Badge, Icon, SkeletonList],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="config().titleKey | t" width="wide">
      <ng-container mkActions>
        @switch (config().kind) {
          @case ('delivery') {
            <a mkButton="filled" routerLink="/sales/deliveries/pending"><mk-icon name="truck" />{{ 'sales.pending.title' | t }}</a>
          }
          @case ('invoice') {
            @if (canCreate()) {
              <a mkButton="outlined" routerLink="/sales/invoices/new" [queryParams]="{ direct: 1 }"><mk-icon name="shop" />{{ 'sales.invoices.newDirect' | t }}</a>
            }
          }
          @case ('priceList') {
            <a mkButton="outlined" routerLink="/sales/item-prices"><mk-icon name="tag" />{{ 'sales.itemPrices.title' | t }}</a>
            <a mkButton="text" routerLink="/sales/price-check"><mk-icon name="calculator" />{{ 'sales.priceCheck.title' | t }}</a>
          }
          @case ('discount') {
            <a mkButton="text" routerLink="/sales/price-check"><mk-icon name="calculator" />{{ 'sales.priceCheck.title' | t }}</a>
          }
        }
        @if (config().newKey && canCreate()) {
          <a mkButton="filled" [routerLink]="config().path + '/new'"><mk-icon name="plus" />{{ config().newKey! | t }}</a>
        }
      </ng-container>
      @if (list(); as source) {
        <mk-data-grid
          [gridId]="config().list"
          [source]="source"
          [initialState]="startState()"
          [emptyTitle]="'sales.lists.emptyTitle' | t"
          [emptyMessage]="'sales.lists.empty.' + config().kind | t"
          [emptyActionLabel]="config().newKey && canCreate() ? (config().newKey! | t) : null"
          (emptyAction)="create()"
          (rowClick)="open($event)"
        >
          <ng-template mkCell="status" let-row>
            <mk-status-chip [tone]="tones[$any(row).status] ?? 'outline'">{{ 'document.status.' + $any(row).status | t }}</mk-status-chip>
          </ng-template>
          <ng-template mkCell="accepted" let-row>
            @if ($any(row).accepted === true) {
              <mk-badge tone="success"><mk-icon name="check" [size]="12" />{{ 'sales.quotations.accepted' | t }}</mk-badge>
            } @else if ($any(row).accepted === false) {
              <mk-badge tone="danger"><mk-icon name="times" [size]="12" />{{ 'sales.quotations.rejected' | t }}</mk-badge>
            }
          </ng-template>
          <ng-template mkCell="creditStatus" let-row>
            @if ($any(row).creditStatus && $any(row).creditStatus !== 'NotChecked') {
              <mk-badge [tone]="creditTones[$any(row).creditStatus] ?? 'neutral'">{{ 'sales.credit.status.' + $any(row).creditStatus | t }}</mk-badge>
            }
          </ng-template>
          <ng-template mkCell="eInvoiceStatus" let-row>
            @if ($any(row).eInvoiceStatus; as s) {
              <mk-badge [tone]="einvoiceTones[s] ?? 'neutral'">{{ 'sales.einvoice.status.' + s | t }}</mk-badge>
            }
          </ng-template>
          <ng-template mkCell="inWarehouse" let-row>
            @if ($any(row).inWarehouse) {
              <mk-badge tone="warning"><mk-icon name="warehouse" [size]="12" />{{ 'sales.lists.inWarehouse' | t }}</mk-badge>
            }
          </ng-template>
          <ng-template mkCell="isActive" let-row>
            <mk-badge [tone]="$any(row).isActive ? 'success' : 'neutral'">{{ ($any(row).isActive ? 'common.active' : 'common.inactive') | t }}</mk-badge>
          </ng-template>
        </mk-data-grid>
      } @else {
        <mk-skeleton-list [count]="6" />
      }
    </mk-page>
  `,
})
export class SalesListPage implements OnInit {
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);
  private readonly session = inject(SessionService);
  private readonly names = inject(SalesNames);

  readonly config = input.required<SalesListConfig>();
  protected readonly tones = LIFECYCLE_TONES;
  protected readonly creditTones = CREDIT_TONES;
  protected readonly einvoiceTones = EINVOICE_TONES;
  protected readonly list = signal<ListSource<SalesRow> | null>(null);
  protected readonly canCreate = computed(() => this.session.can(`${this.config().resource}.create`, SALES_MODULE));
  private readonly isDocument = computed(() => DOCUMENTS.includes(this.config().kind));
  /** Documents open newest first (unless the user's default saved filter says otherwise). */
  protected readonly startState = computed<Partial<GridState> | null>(() => (this.isDocument() ? { sortField: 'documentDate', sortOrder: -1 } : null));

  constructor() {
    // The names of the rows on screen (customers, items; reps and warehouses are read once).
    effect(() => {
      const rows = this.list()?.rows() ?? [];
      untracked(() => {
        void this.names.loadPartners(rows.map((r) => r.customerId));
        void this.names.loadItems(rows.map((r) => r.itemId));
      });
    });
  }

  ngOnInit(): void {
    void this.names.loadReps();
    void this.names.loadWarehouses();
    const columns: Record<string, Partial<GridColumn<SalesRow>>> = {
      number: { value: (r) => (r.number || r.draftReference ? displayNumber({ number: r.number ?? null, draftReference: r.draftReference ?? '' }) : ''), ltr: true, width: '160px', mobile: 'title' },
      status: { type: 'custom', width: '150px', mobile: 'status' },
      documentDate: { width: '120px', mobile: 'meta' },
      customerId: { value: (r) => this.names.customer(r.customerId), mobile: 'subtitle' },
      salesRepId: { value: (r) => this.names.rep(r.salesRepId) },
      branchId: { value: (r) => this.names.branch(r.branchId) },
      warehouseId: { value: (r) => this.names.warehouse(r.warehouseId) },
      itemId: { value: (r) => this.names.itemName(r.itemId) },
      accepted: { type: 'custom', width: '130px' },
      creditStatus: { type: 'custom', width: '150px' },
      eInvoiceStatus: { type: 'custom', width: '150px' },
      inWarehouse: { type: 'custom', width: '130px' },
      isActive: { type: 'custom', width: '110px' },
      total: { width: '130px' },
      currencyCode: { width: '90px', ltr: true },
      code: { ltr: true, width: '130px', mobile: 'title' },
      nameAr: { mobile: 'subtitle' },
      costTotalBase: { sensitive: SENSITIVE.viewCost },
      totalCostBase: { sensitive: SENSITIVE.viewCost },
      marginBase: { sensitive: SENSITIVE.viewMargin },
    };
    const source = runInInjectionContext(this.injector, () => listSource<SalesRow>(this.config().list, { columns }));
    if (this.isDocument()) source.onState({ search: '', filters: {}, sortField: 'documentDate', sortOrder: -1, groupBy: null, page: 1, pageSize: 25 });
    this.list.set(source);
    void source.load();
  }

  protected open(row: SalesRow): void {
    void this.router.navigate([this.config().path, row.id]);
  }

  protected create(): void {
    void this.router.navigateByUrl(this.config().path + '/new');
  }
}
