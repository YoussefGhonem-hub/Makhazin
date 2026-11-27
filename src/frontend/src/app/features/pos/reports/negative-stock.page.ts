import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { NegativeStockItem, NegativeStockReportDto, NegativeStockRow } from '../../../core/api/api-pos.types';
import type { WarehouseDto } from '../../../core/api/api-inventory.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { NumberPipe, QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { Lookups } from '../../../shared/lookups/lookups';
import { ItemPicker } from '../../../shared/pickers';
import { ReportPage } from '../../../shared/report/report-page';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkSelect } from '../../../shared/ui/select';
import { MkSwitch } from '../../../shared/ui/switch';
import { POS_MODULE } from '../pos.access';
import { PosNames } from '../shared/pos-names';
import { POS_STYLES } from '../shared/pos-styles';

/** A report row with an id for the grid and the item's name in both languages for its column. */
export type NegativeStockGridRow = NegativeStockRow & { id: string };

/** The rows of the answer with an id each (a receipt can take one item below zero on several lines). Pure. */
export function negativeStockRows(report: NegativeStockReportDto | null | undefined): NegativeStockGridRow[] {
  return (report?.rows ?? []).map((r, i) => ({ ...r, id: `${r.receiptId}:${r.itemId}:${i}` }));
}

/** The summary's totals: receipts (each counted once), the quantity short, the items still below zero now. Pure. */
export function negativeStockTotals(report: NegativeStockReportDto | null | undefined): { receipts: number; short: number; stillNegative: number } {
  const rows = report?.rows ?? [];
  const items = report?.items ?? [];
  return {
    receipts: new Set(rows.map((r) => r.receiptId)).size,
    short: items.reduce((sum, i) => sum + i.shortQuantity, 0),
    stillNegative: items.filter((i) => i.onHandNow < 0).length,
  };
}

/**
 * The negative-stock report after the sync (P13, ADR 0015 §9; SPEC §3): every receipt made offline (or, with the switch off, online too)
 * that took an item below zero in its terminal's warehouse once it synced — with its terminal, device, shift and receipt, the quantity, the
 * stock after it and the quantity short — and, per item and warehouse, the receipts, the total short and the stock now. Excel and PDF from
 * `/export` with the same filters. The cost of those lines is resolved by inventory when the stock arrives; no cost is shown here.
 */
@Component({
  selector: 'mk-pos-negative-stock-page',
  imports: [RouterLink, TranslatePipe, NumberPipe, QuantityPipe, ReportPage, GridCell, Field, MkSelect, MkSwitch, ItemPicker, MkButton, Badge, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-report-page
      gridId="pos.reports.negativeStock"
      url="/api/pos/reports/negative-stock"
      [title]="'pos.reports.negativeStock.title' | t"
      [columns]="columns()"
      [filters]="['period', 'company']"
      [params]="params()"
      [rowsOf]="rows"
      [exportable]="canExport"
      [printable]="canExport"
      (loaded)="loaded($any($event))"
    >
      <mk-field mkReportFilter for="ns-terminal" [label]="'pos.fields.terminal' | t">
        <mk-select inputId="ns-terminal" [options]="terminalOptions()" [value]="terminalId()" (valueChange)="terminalId.set($any($event))" filter />
      </mk-field>
      @if (canPickItems) {
        <mk-field mkReportFilter for="ns-item" [label]="'pos.fields.item' | t">
          <mk-item-picker inputId="ns-item" [value]="itemId()" (valueChange)="itemId.set($event)" />
        </mk-field>
      }
      <div mkReportFilter class="switch">
        <mk-switch inputId="ns-offline" [value]="offlineOnly()" (valueChange)="offlineOnly.set($event)" [label]="'pos.reports.negativeStock.offlineOnly' | t" />
      </div>

      <section mkReportSummary class="summary" aria-labelledby="ns-summary">
        <p class="hint">{{ 'pos.reports.negativeStock.hint' | t }}</p>
        @if (report(); as r) {
          @if (r.items.length) {
            <div class="card">
              <div class="card-head">
                <h2 id="ns-summary"><mk-icon name="trending-down" [size]="18" />{{ 'pos.reports.negativeStock.byItem' | t }}</h2>
                <div class="chips">
                  <mk-badge tone="neutral">{{ 'pos.reports.negativeStock.receiptsCount' | t: { count: totals().receipts } }}</mk-badge>
                  @if (totals().stillNegative) {
                    <mk-badge tone="danger"><mk-icon name="exclamation-triangle" [size]="13" />{{ 'pos.reports.negativeStock.stillNegative' | t: { count: totals().stillNegative } }}</mk-badge>
                  } @else {
                    <mk-badge tone="success"><mk-icon name="check" [size]="13" />{{ 'pos.reports.negativeStock.allCovered' | t }}</mk-badge>
                  }
                </div>
              </div>
              <div class="table-wrap">
                <table class="table">
                  <thead>
                    <tr>
                      <th scope="col">{{ 'pos.fields.item' | t }}</th>
                      <th scope="col">{{ 'pos.fields.warehouse' | t }}</th>
                      <th scope="col" class="num">{{ 'pos.reports.negativeStock.receipts' | t }}</th>
                      <th scope="col" class="num">{{ 'pos.reports.negativeStock.shortQuantity' | t }}</th>
                      <th scope="col" class="num">{{ 'pos.reports.negativeStock.onHandNow' | t }}</th>
                      <th scope="col"><span class="mk-visually-hidden">{{ 'pos.reports.negativeStock.filterItem' | t }}</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (i of r.items; track i.itemId + i.warehouseId) {
                      <tr>
                        <th scope="row"><bdi dir="ltr" class="mono">{{ i.itemCode }}</bdi> · {{ itemName(i) }}</th>
                        <td>{{ warehouseName(i.warehouseId) }}</td>
                        <td class="num"><bdi dir="ltr" class="mk-num">{{ i.receipts | mkNumber }}</bdi></td>
                        <td class="num short"><bdi dir="ltr" class="mk-num">{{ i.shortQuantity | mkQty }}</bdi></td>
                        <td class="num" [class.short]="i.onHandNow < 0"><bdi dir="ltr" class="mk-num">{{ i.onHandNow | mkQty }}</bdi></td>
                        <td class="num">
                          @if (canPickItems && itemId() !== i.itemId) {
                            <button type="button" mkButton="text" size="sm" (click)="itemId.set(i.itemId)">{{ 'pos.reports.negativeStock.filterItem' | t }}</button>
                          }
                        </td>
                      </tr>
                    }
                  </tbody>
                  <tfoot>
                    <tr>
                      <td colspan="3">{{ 'pos.reports.negativeStock.total' | t }}</td>
                      <td class="num short"><bdi dir="ltr" class="mk-num">{{ totals().short | mkQty }}</bdi></td>
                      <td colspan="2"></td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          }
        }
      </section>

      <ng-template mkCell="deviceCode" let-row>
        @if (canDevices) {
          <a class="link" [routerLink]="['/pos/devices', $any(row).deviceId]"><bdi dir="ltr">{{ $any(row).deviceCode || '—' }}</bdi></a>
        } @else {
          <bdi dir="ltr">{{ $any(row).deviceCode || '—' }}</bdi>
        }
      </ng-template>
      <ng-template mkCell="shiftNumber" let-row>
        @if (canShifts) {
          <a class="link" [routerLink]="['/pos/shifts', $any(row).shiftId]"><bdi dir="ltr">{{ $any(row).shiftNumber || '—' }}</bdi></a>
        } @else {
          <bdi dir="ltr">{{ $any(row).shiftNumber || '—' }}</bdi>
        }
      </ng-template>
      <ng-template mkCell="receiptNumber" let-row>
        @if (canReceipts) {
          <a class="link" [routerLink]="['/pos/receipts', $any(row).receiptId]"><bdi dir="ltr">{{ $any(row).receiptNumber }}</bdi></a>
        } @else {
          <bdi dir="ltr">{{ $any(row).receiptNumber }}</bdi>
        }
      </ng-template>
      <ng-template mkCell="onHandAfter" let-row>
        <bdi dir="ltr" class="mk-num" [class.short]="$any(row).onHandAfter < 0">{{ $any(row).onHandAfter | mkQty }}</bdi>
      </ng-template>
      <ng-template mkCell="offline" let-row>
        @if ($any(row).offline) {
          <mk-badge tone="neutral"><mk-icon name="wifi-off" [size]="13" />{{ 'pos.flags.offline' | t }}</mk-badge>
        } @else {
          <span class="muted">{{ 'pos.reports.negativeStock.online' | t }}</span>
        }
      </ng-template>
    </mk-report-page>
  `,
  styles: [
    POS_STYLES,
    `
      .switch { display: flex; align-items: center; align-self: center; min-block-size: 40px; }
      .summary { display: grid; gap: 12px; min-inline-size: 0; }
    `,
  ],
})
export class NegativeStockPage {
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);
  private readonly lookups = inject(Lookups);
  private readonly names = inject(PosNames);

  protected readonly canExport = this.session.can('pos.reports.export', POS_MODULE);
  protected readonly canReceipts = this.session.can('pos.sales.view', POS_MODULE);
  protected readonly canShifts = this.session.can('pos.shifts.view', POS_MODULE);
  protected readonly canDevices = this.session.can('pos.terminals.view', POS_MODULE);
  /** The item filter searches the inventory's items. */
  protected readonly canPickItems = this.session.can('inv.items.view', 'inventory');

  protected readonly terminalId = signal<string | null>(null);
  protected readonly itemId = signal<string | null>(null);
  protected readonly offlineOnly = signal(true);
  protected readonly report = signal<NegativeStockReportDto | null>(null);
  private readonly warehouses = signal<readonly WarehouseDto[]>([]);

  protected readonly params = computed(() => ({ terminalId: this.terminalId(), itemId: this.itemId(), offlineOnly: this.offlineOnly() }));
  protected readonly rows = (data: NegativeStockReportDto) => negativeStockRows(data);
  protected readonly totals = computed(() => negativeStockTotals(this.report()));
  protected readonly terminalOptions = computed(() => [
    { value: null as string | null, label: this.i18n.t('pos.reports.negativeStock.allTerminals') },
    ...this.names.terminals().map((t) => ({ value: t.id as string | null, label: `${t.code} · ${this.i18n.name(t)}` })),
  ]);

  protected readonly columns = computed<GridColumn<NegativeStockGridRow>[]>(() => [
    { field: 'date', headerKey: 'pos.reports.negativeStock.date', type: 'date', sortable: true, filter: 'date', mobile: 'meta', width: '130px' },
    { field: 'itemCode', headerKey: 'pos.reports.negativeStock.itemCode', ltr: true, sortable: true, filter: 'text', groupable: true, hidden: true, width: '130px' },
    { field: 'itemNameAr', headerKey: 'pos.fields.item', value: (r) => `${r.itemCode} · ${this.itemName(r)}`, sortable: true, filter: 'text', groupable: true, mobile: 'title', width: '240px' },
    { field: 'terminalCode', headerKey: 'pos.fields.terminal', ltr: true, sortable: true, filter: 'text', groupable: true, hidden: true, width: '110px' },
    { field: 'deviceCode', headerKey: 'pos.fields.device', type: 'custom', value: (r) => r.deviceCode ?? '', ltr: true, sortable: true, groupable: true, width: '120px' },
    { field: 'shiftNumber', headerKey: 'pos.fields.shift', type: 'custom', value: (r) => r.shiftNumber ?? '', ltr: true, sortable: true, groupable: true, width: '150px' },
    { field: 'receiptNumber', headerKey: 'pos.reports.negativeStock.receipt', type: 'custom', value: (r) => r.receiptNumber, ltr: true, sortable: true, filter: 'text', mobile: 'subtitle', width: '170px' },
    { field: 'quantity', headerKey: 'pos.fields.quantity', type: 'number', sortable: true, width: '100px' },
    { field: 'onHandAfter', headerKey: 'pos.reports.negativeStock.onHandAfter', type: 'custom', value: (r) => r.onHandAfter, sortable: true, align: 'end', width: '120px' },
    { field: 'shortQuantity', headerKey: 'pos.reports.negativeStock.shortQuantity', type: 'number', sortable: true, mobile: 'status', width: '110px' },
    { field: 'offline', headerKey: 'pos.reports.negativeStock.madeOffline', type: 'custom', value: (r) => r.offline, groupable: true, width: '120px' },
    { field: 'madeAt', headerKey: 'pos.reports.negativeStock.madeAt', type: 'datetime', sortable: true, hidden: true, width: '170px' },
    { field: 'syncedAt', headerKey: 'pos.reports.negativeStock.syncedAt', type: 'datetime', sortable: true, hidden: true, width: '170px' },
  ]);

  constructor() {
    void this.names.loadTerminals();
    // The summary names its warehouses (a user without the warehouse list sees their ids' rows unnamed).
    effect(() => {
      const company = this.report()?.companyId ?? null;
      untracked(() => {
        if (!company) return;
        this.lookups
          .warehouses(company)
          .then((list) => this.warehouses.set(list))
          .catch(() => this.warehouses.set([]));
      });
    });
  }

  protected loaded(data: NegativeStockReportDto): void {
    this.report.set(data);
  }

  protected itemName(r: Pick<NegativeStockItem, 'itemNameAr' | 'itemNameEn'>): string {
    return this.i18n.name({ nameAr: r.itemNameAr, nameEn: r.itemNameEn });
  }

  protected warehouseName(id: string): string {
    const w = this.warehouses().find((x) => x.id === id);
    return w ? `${w.code} · ${this.i18n.name(w)}` : '—';
  }
}
