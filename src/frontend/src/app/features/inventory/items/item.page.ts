import { ChangeDetectionStrategy, Component, DestroyRef, Injector, OnInit, computed, effect, inject, input, runInInjectionContext, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ApiError } from '../../../core/api/api-error';
import { InventoryApi } from '../../../core/api/api-inventory';
import type { BatchInfo, ItemDto, MasterDto, SerialInfo, StockBalanceInfo, TaxCategoryDto } from '../../../core/api/api-inventory.types';
import type { ListResult } from '../../../core/api/api-types';
import { ListsApi } from '../../../core/api/api-workspace';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { DatePipe, MoneyPipe, QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SENSITIVE } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { CustomFields } from '../../../shared/document/custom-fields';
import { Lookups } from '../../../shared/lookups/lookups';
import { SensitiveDirective } from '../../../shared/security/sensitive';
import { MkButton } from '../../../shared/ui/button';
import { todayIso } from '../../../shared/ui/calendar';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { Icon } from '../../../shared/ui/icon/icon';
import { MenuItem, MkMenuButton } from '../../../shared/ui/menu';
import { Page } from '../../../shared/ui/page';
import { QrCode } from '../../../shared/ui/qr-code';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../../shared/ui/state-switcher';
import { MK_TABS } from '../../../shared/ui/tabs';
import { INVENTORY_MODULE } from '../inventory.access';
import { InvDocAside } from '../shared/doc-parts';
import { InvList, eq, invList } from '../shared/inv-list';
import { InvNames } from '../shared/inv-names';
import { MovementRow, MovementLink, movementColumns } from '../stock/movement-columns';
import { expiryState } from '../shared/tracking';
import { saveBodyOf } from './item-body';
import { ItemVendors } from './item-vendors';
import { VariantDialog } from './variant-dialog';

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const MAX_IMAGE = 2 * 1024 * 1024;

interface AvailabilityRow {
  id: string;
  warehouseId: string;
  warehouseCode: string;
  onHand: number;
  reserved: number;
  incoming: number;
  available: number;
  otherLocations: number;
  unitCode: string;
}

interface CommitmentRow {
  id: string;
  sourceType: string;
  sourceId: string;
}

type ItemTab = 'overview' | 'stock' | 'tracking' | 'movements' | 'commitments' | 'vendors' | 'variants' | 'activity';

/**
 * An item's page (P9): the figures at a glance, then its data, the stock by warehouse, location and batch with what is reserved and
 * expected, its batches or serials, its movements, the open commitments, its approved vendors, its variants, and its timeline. Costs show
 * only with the cost permission.
 */
@Component({
  selector: 'mk-inv-item-page',
  imports: [
    RouterLink,
    TranslatePipe,
    QuantityPipe,
    MoneyPipe,
    DatePipe,
    SensitiveDirective,
    Page,
    DataGrid,
    GridCell,
    CustomFields,
    MkButton,
    MkMenuButton,
    QrCode,
    MK_TABS,
    Badge,
    Icon,
    Skeleton,
    StateSwitcher,
    StateTemplate,
    InvDocAside,
    MovementLink,
    ItemVendors,
    VariantDialog,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="title()" width="wide">
      <ng-container mkActions>
        @if (item(); as i) {
          @if (canEdit()) {
            <a mkButton="filled" [routerLink]="['/inventory/items', i.id, 'edit']"><mk-icon name="pencil" />{{ 'common.edit' | t }}</a>
          }
          @if (menu().length) {
            <mk-menu-button [items]="menu()" [label]="'document.actions.more' | t" />
          }
        }
      </ng-container>
      <mk-state-switcher [state]="state()" [errorMessage]="loadError()" (retry)="load()">
        <ng-template mkState="loading">
          <div class="skeleton" aria-hidden="true"><mk-skeleton height="120px" radius="18px" /><mk-skeleton height="260px" radius="18px" /></div>
        </ng-template>
        <ng-template mkState="content">
          @if (item(); as i) {
            <section class="head">
              <div class="picture">
                @if (imageUrl()) {
                  <img [src]="imageUrl()" [alt]="title()" />
                } @else {
                  <mk-icon name="box" [size]="40" />
                }
                @if (canEdit()) {
                  <label class="upload">
                    <mk-icon name="camera" [size]="16" /><span class="mk-visually-hidden">{{ 'inventory.items.changeImage' | t }}</span>
                    <input type="file" class="mk-visually-hidden" accept="image/png,image/jpeg,image/webp" (change)="uploadImage($event)" />
                  </label>
                }
              </div>
              <div class="names">
                <p class="code"><bdi dir="ltr">{{ i.code }}</bdi></p>
                <p class="other" dir="auto">{{ otherName() }}</p>
                <div class="badges">
                  <mk-badge [tone]="i.isActive ? 'success' : 'neutral'">{{ (i.isActive ? 'common.active' : 'common.inactive') | t }}</mk-badge>
                  <mk-badge>{{ 'inventory.items.types.' + i.type | t }}</mk-badge>
                  @if (i.tracking !== 'None') {
                    <mk-badge tone="info">{{ 'inventory.items.trackings.' + i.tracking | t }}</mk-badge>
                  }
                  @if (i.isTemplate) {
                    <mk-badge tone="info">{{ 'inventory.items.template' | t }}</mk-badge>
                  }
                  @if (i.purchaseBlocked) {
                    <mk-badge tone="warning">{{ 'inventory.items.purchaseBlocked' | t }}</mk-badge>
                  }
                  @if (i.salesBlocked) {
                    <mk-badge tone="warning">{{ 'inventory.items.salesBlocked' | t }}</mk-badge>
                  }
                  @if (i.templateId) {
                    <a class="link" [routerLink]="['/inventory/items', i.templateId]">{{ 'inventory.items.variantOf' | t }}</a>
                  }
                </div>
              </div>
              @if (i.type === 'Stockable' && !i.isTemplate) {
                <dl class="tiles">
                  <div><dt>{{ 'inventory.fields.onHand' | t }}</dt><dd><bdi dir="ltr" class="mk-num" [class.bad]="i.onHand < 0">{{ i.onHand | mkQty }}</bdi> <span class="unit">{{ baseUnit() }}</span></dd></div>
                  @if (totals(); as t) {
                    <div><dt>{{ 'inventory.fields.reserved' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ t.reserved | mkQty }}</bdi></dd></div>
                    <div><dt>{{ 'inventory.fields.incoming' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ t.incoming | mkQty }}</bdi></dd></div>
                    <div><dt>{{ 'inventory.fields.available' | t }}</dt><dd><bdi dir="ltr" class="mk-num" [class.bad]="t.available < 0">{{ t.available | mkQty }}</bdi></dd></div>
                  }
                  <ng-container *mkSensitive="SENSITIVE.viewCost; of: i; field: 'costs'">
                    @for (cost of i.costs ?? []; track cost.companyId) {
                      <div>
                        <dt>{{ 'inventory.items.averageCost' | t }}@if ((i.costs ?? []).length > 1) { · {{ companyName(cost.companyId) }} }</dt>
                        <dd><bdi dir="ltr" class="mk-num">{{ cost.unitCost | mkMoney: currencyOf(cost.companyId) }}</bdi> <span class="unit">{{ 'inventory.settings.methods.' + cost.method | t }}</span></dd>
                      </div>
                      <div><dt>{{ 'inventory.items.stockValue' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ cost.value | mkMoney: currencyOf(cost.companyId) }}</bdi></dd></div>
                    }
                  </ng-container>
                </dl>
              }
            </section>

            <mk-tabs [value]="tab()" (valueChange)="tab.set($any($event))">
              <mk-tab-list [ariaLabel]="title()">
                @for (key of tabs(); track key) {
                  <mk-tab [value]="key">{{ 'inventory.items.tabs.' + (key === 'tracking' ? i.tracking : key) | t }}</mk-tab>
                }
              </mk-tab-list>

              <mk-tab-panel value="overview">
                <div class="columns">
                  <section class="panel">
                    <h2>{{ 'inventory.items.identity' | t }}</h2>
                    <dl class="facts">
                      @for (f of facts(); track f.key) {
                        <div><dt>{{ f.key | t }}</dt><dd dir="auto">{{ f.value }}</dd></div>
                      }
                    </dl>
                    @if (i.description) {
                      <p class="text" dir="auto">{{ i.description }}</p>
                    }
                    @if (i.notes) {
                      <p class="text muted" dir="auto">{{ i.notes }}</p>
                    }
                  </section>
                  <section class="panel">
                    <h2>{{ 'inventory.items.unitsTitle' | t }}</h2>
                    <ul class="list">
                      @for (u of i.units; track u.unitId) {
                        <li>
                          <span>{{ nameOf(u) }}</span>
                          @if (!u.isBase) {
                            <span class="muted"><bdi dir="ltr">1 = {{ u.factor | mkQty }}</bdi> {{ baseUnit() }}</span>
                          }
                          @if (u.unitId === i.purchaseUnitId) {
                            <mk-badge>{{ 'inventory.items.purchaseUnit' | t }}</mk-badge>
                          }
                          @if (u.unitId === i.salesUnitId) {
                            <mk-badge>{{ 'inventory.items.salesUnit' | t }}</mk-badge>
                          }
                        </li>
                      }
                    </ul>
                    <h2>{{ 'inventory.items.barcodesTitle' | t }}</h2>
                    <ul class="list">
                      @for (b of i.barcodes; track b.barcode) {
                        <li>
                          <mk-icon name="barcode" [size]="18" /><bdi dir="ltr" class="strong">{{ b.barcode }}</bdi>
                          @if (b.unitId) {
                            <span class="muted">{{ unitName(b.unitId) }}</span>
                          }
                          @if (b.isPrimary) {
                            <mk-badge tone="info">{{ 'inventory.items.mainBarcode' | t }}</mk-badge>
                          }
                        </li>
                      } @empty {
                        <li class="muted">{{ 'inventory.items.noBarcodes' | t }}</li>
                      }
                    </ul>
                    @if (canEdit() && !i.isTemplate && !i.barcodes.length) {
                      <button type="button" mkButton="outlined" size="sm" (click)="generateBarcode()"><mk-icon name="barcode" [size]="16" />{{ 'inventory.items.generateBarcode' | t }}</button>
                    }
                    @if (qr(); as payload) {
                      <div class="qr"><mk-qr-code [value]="payload" [label]="'inventory.items.qr' | t" /><bdi dir="ltr" class="muted">{{ payload }}</bdi></div>
                    }
                  </section>
                </div>
                <mk-custom-fields entityType="inv.item" [entityId]="i.id" [readonly]="!canEdit()" [standalone]="true" />
              </mk-tab-panel>

              <mk-tab-panel value="stock">
                <div class="stack">
                  <mk-data-grid gridId="inv.item.availability" [rows]="availability()" [columns]="availabilityColumns" [clickable]="false" [loading]="stockLoading()" [error]="stockError()" [emptyTitle]="'inventory.stock.noStock' | t" [savedFilters]="null" totals (retry)="loadStock()" />
                  <mk-data-grid gridId="inv.item.stock" [rows]="stockRows()" [columns]="stockColumns()" [clickable]="false" [loading]="stockLoading()" [error]="stockError()" [emptyTitle]="'inventory.stock.noStock' | t" [savedFilters]="null" totals (retry)="loadStock()">
                    <ng-template mkCell="expiryDate" let-row>
                      @if ($any(row).expiryDate) {
                        <span [class.bad]="expired($any(row).expiryDate)">{{ $any(row).expiryDate | mkDate }}</span>
                      }
                    </ng-template>
                  </mk-data-grid>
                </div>
              </mk-tab-panel>

              <mk-tab-panel value="tracking">
                @if (i.tracking === 'Batch') {
                  <mk-data-grid gridId="inv.item.batches" [rows]="batches()" [columns]="batchColumns" [loading]="trackingLoading()" [emptyTitle]="'inventory.stock.noBatches' | t" [savedFilters]="null" (rowClick)="openBatch($event)">
                    <ng-template mkCell="expiryDate" let-row>
                      @if ($any(row).expiryDate) {
                        <span [class.bad]="expired($any(row).expiryDate)">{{ $any(row).expiryDate | mkDate }}</span>
                      }
                    </ng-template>
                  </mk-data-grid>
                } @else {
                  <mk-data-grid gridId="inv.item.serials" [rows]="serials()" [columns]="serialColumns()" [loading]="trackingLoading()" [emptyTitle]="'inventory.stock.noSerials' | t" [savedFilters]="null" (rowClick)="openSerial($event)" />
                }
              </mk-tab-panel>

              <mk-tab-panel value="movements">
                @if (movements(); as source) {
                  <mk-data-grid gridId="inv.item.movements" [source]="source" [clickable]="false" [emptyTitle]="'inventory.stock.noMovements' | t">
                    <ng-template mkCell="sourceNumber" let-row><mk-inv-movement-link [row]="$any(row)" /></ng-template>
                    <ng-template mkCell="quantity" let-row><bdi dir="ltr" class="mk-num" [class.bad]="$any(row).quantity < 0">{{ $any(row).quantity | mkQty }}</bdi></ng-template>
                  </mk-data-grid>
                }
              </mk-tab-panel>

              <mk-tab-panel value="commitments">
                @if (commitments(); as source) {
                  <mk-data-grid gridId="inv.item.commitments" [source]="source" [clickable]="false" [emptyTitle]="'inventory.commitments.empty' | t">
                    <ng-template mkCell="sourceNumber" let-row><mk-inv-movement-link [row]="$any(row)" /></ng-template>
                  </mk-data-grid>
                }
              </mk-tab-panel>

              <mk-tab-panel value="vendors">
                <mk-inv-item-vendors [itemId]="i.id" [readonly]="!canEdit()" />
              </mk-tab-panel>

              <mk-tab-panel value="variants">
                <div class="stack">
                  @if (canCreate()) {
                    <button type="button" mkButton="tonal" class="start" (click)="addingVariant.set(true)"><mk-icon name="plus" />{{ 'inventory.items.addVariant' | t }}</button>
                  }
                  <mk-data-grid gridId="inv.item.variants" [rows]="variants()" [columns]="variantColumns" [loading]="variantsLoading()" [emptyTitle]="'inventory.items.noVariants' | t" [emptyMessage]="'inventory.items.noVariantsHint' | t" [savedFilters]="null" (rowClick)="openItem($event)" />
                </div>
              </mk-tab-panel>

              <mk-tab-panel value="activity">
                <div class="activity"><mk-inv-doc-aside entityType="inv.item" [entityId]="i.id" [readonly]="!canEdit()" /></div>
              </mk-tab-panel>
            </mk-tabs>
            @if (i.isTemplate) {
              <mk-inv-variant-dialog [(visible)]="addingVariant" [template]="i" (created)="afterVariant($event)" />
            }
          }
        </ng-template>
      </mk-state-switcher>
    </mk-page>
  `,
  styles: `
    .skeleton, .stack { display: grid; gap: 16px; }
    .head { display: flex; flex-wrap: wrap; align-items: start; gap: 16px 24px; margin-block-end: 16px; }
    .picture { position: relative; display: grid; place-items: center; inline-size: 112px; block-size: 112px; border-radius: var(--mk-card-radius); background: var(--mk-surface-container); color: var(--mk-on-surface-variant); overflow: hidden; }
    .picture img { inline-size: 100%; block-size: 100%; object-fit: cover; }
    .upload { position: absolute; inset-block-end: 6px; inset-inline-end: 6px; display: grid; place-items: center; inline-size: 32px; block-size: 32px; border-radius: 50%; background: var(--mk-primary); color: var(--mk-on-primary); cursor: pointer; }
    .upload:focus-within { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    .names { display: grid; gap: 4px; flex: 1 1 240px; min-inline-size: 0; }
    .code { margin: 0; font: var(--mk-title-m); font-weight: 600; }
    .other { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-l); }
    .badges { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
    .link { color: var(--mk-primary); }
    .tiles { display: flex; flex-wrap: wrap; gap: 10px; margin: 0; }
    .tiles > div { display: grid; gap: 2px; min-inline-size: 110px; padding: 10px 14px; border-radius: var(--mk-field-radius); background: var(--mk-panel); }
    dt { font: var(--mk-label-m); color: var(--mk-on-surface-variant); }
    dd { margin: 0; font: var(--mk-title-m); font-weight: 600; }
    .unit { margin-inline-start: 4px; font: var(--mk-body-s); font-weight: 400; color: var(--mk-on-surface-variant); }
    .bad { color: var(--mk-error); }
    .columns { display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(min(320px, 100%), 1fr)); margin-block-end: 16px; }
    .panel { display: grid; gap: 12px; align-content: start; padding: 16px 20px; border-radius: var(--mk-card-radius); background: var(--mk-card); }
    :host-context([data-density='desktop']) .panel { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    h2 { margin: 0; font: var(--mk-title-m); font-weight: 600; }
    .facts { display: grid; gap: 10px; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); margin: 0; }
    .facts dd { font: var(--mk-body-l); font-weight: 400; }
    .text { margin: 0; font: var(--mk-body-m); white-space: pre-line; }
    .muted { color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .list { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }
    .list li { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .strong { font-weight: 600; }
    .qr { display: grid; gap: 6px; justify-items: start; }
    .start { justify-self: start; }
    .activity { max-inline-size: 720px; }
  `,
})
export class ItemPage implements OnInit {
  private readonly api = inject(InventoryApi);
  private readonly lists = inject(ListsApi);
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly lookups = inject(Lookups);
  private readonly injector = inject(Injector);
  private readonly names = inject(InvNames);

  readonly id = input.required<string>();
  protected readonly SENSITIVE = SENSITIVE;

  protected readonly item = signal<ItemDto | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly imageUrl = signal<string | null>(null);
  protected readonly qr = signal<string | null>(null);
  protected readonly tab = signal<ItemTab>('overview');
  protected readonly availability = signal<AvailabilityRow[]>([]);
  protected readonly stock = signal<StockBalanceInfo[]>([]);
  protected readonly stockLoading = signal(false);
  protected readonly stockError = signal<string | null>(null);
  protected readonly batches = signal<BatchInfo[]>([]);
  protected readonly serials = signal<SerialInfo[]>([]);
  protected readonly trackingLoading = signal(false);
  protected readonly variants = signal<ItemDto[]>([]);
  protected readonly variantsLoading = signal(false);
  protected readonly addingVariant = signal(false);
  protected readonly movements = signal<InvList<MovementRow> | null>(null);
  protected readonly commitments = signal<InvList<CommitmentRow> | null>(null);
  private readonly masters = signal<{ categories: MasterDto[]; groups: MasterDto[]; brands: MasterDto[]; tax: TaxCategoryDto[] }>({ categories: [], groups: [], brands: [], tax: [] });
  private loadedTabs = new Set<string>();

  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.item() ? 'content' : 'loading'));
  protected readonly title = computed(() => {
    const i = this.item();
    return i ? this.i18n.name(i) : '';
  });
  protected readonly otherName = computed(() => {
    const i = this.item();
    return i ? (this.i18n.locale() === 'ar' ? i.nameEn : i.nameAr) : '';
  });
  protected readonly canEdit = computed(() => this.session.can('inv.items.edit', INVENTORY_MODULE));
  protected readonly canCreate = computed(() => this.session.can('inv.items.create', INVENTORY_MODULE));
  private readonly canStock = computed(() => this.session.can('inv.stock.view', INVENTORY_MODULE));
  protected readonly baseUnit = computed(() => {
    const unit = this.item()?.units.find((u) => u.isBase);
    return unit ? this.i18n.name(unit) : '';
  });
  protected readonly totals = computed(() => {
    const rows = this.availability();
    if (!rows.length) return null;
    const sum = (pick: (r: AvailabilityRow) => number) => rows.reduce((total, r) => total + pick(r), 0);
    return { reserved: sum((r) => r.reserved), incoming: sum((r) => r.incoming), available: sum((r) => r.available) };
  });
  protected readonly tabs = computed<ItemTab[]>(() => {
    const i = this.item();
    if (!i) return ['overview'];
    const tabs: ItemTab[] = ['overview'];
    const stocked = i.type === 'Stockable' && !i.isTemplate;
    if (stocked && this.canStock()) {
      tabs.push('stock');
      if (i.tracking !== 'None') tabs.push('tracking');
      tabs.push('movements', 'commitments');
    }
    if (i.isTemplate) tabs.push('variants');
    if (!i.isTemplate) tabs.push('vendors');
    tabs.push('activity');
    return tabs;
  });
  protected readonly facts = computed(() => {
    const i = this.item();
    if (!i) return [];
    const m = this.masters();
    const name = (list: readonly { id: string; nameAr: string; nameEn: string }[], id: string | null) => this.i18n.name(list.find((x) => x.id === id));
    const region = new Intl.DisplayNames([this.i18n.locale()], { type: 'region' });
    const rows: { key: string; value: string | null }[] = [
      { key: 'inventory.fields.category', value: name(m.categories, i.categoryId) },
      { key: 'inventory.fields.group', value: name(m.groups, i.groupId) },
      { key: 'inventory.fields.brand', value: name(m.brands, i.brandId) },
      { key: 'inventory.items.size', value: i.size },
      { key: 'inventory.items.color', value: i.color },
      { key: 'inventory.items.packSize', value: i.packSize },
      { key: 'inventory.items.alertDays', value: i.hasExpiry ? (i.expiryAlertDays === null ? this.i18n.t('inventory.items.companyDays') : this.i18n.t('inventory.items.days', { count: i.expiryAlertDays })) : null },
      { key: 'inventory.items.issuePolicy', value: i.tracking !== 'None' ? this.i18n.t(`inventory.policies.${i.issuePolicy ?? 'default'}`) : null },
      { key: 'inventory.items.taxCategory', value: name(m.tax, i.taxCategoryId) },
      { key: 'inventory.items.itemCode', value: i.taxItemCode ? `${i.taxCodeType}: ${i.taxItemCode}` : null },
      { key: 'inventory.items.hsCode', value: i.hsCode },
      { key: 'inventory.items.origin', value: i.countryOfOrigin ? (region.of(i.countryOfOrigin) ?? i.countryOfOrigin) : null },
      { key: 'inventory.items.weight', value: i.weight === null ? null : String(i.weight) },
      { key: 'inventory.items.volume', value: i.volume === null ? null : String(i.volume) },
      { key: 'inventory.items.scaleCode', value: i.isWeighed ? (i.scaleCode ?? '—') : null },
    ];
    return rows.filter((r): r is { key: string; value: string } => !!r.value);
  });

  protected readonly availabilityColumns: GridColumn<AvailabilityRow>[] = [
    { field: 'warehouseCode', headerKey: 'inventory.fields.warehouse', value: (r) => this.names.warehouseName(r.warehouseId) || r.warehouseCode, mobile: 'title', sortable: true },
    { field: 'onHand', headerKey: 'inventory.fields.onHand', type: 'number', mobile: 'meta', sortable: true },
    { field: 'reserved', headerKey: 'inventory.fields.reserved', type: 'number', sortable: true },
    { field: 'incoming', headerKey: 'inventory.fields.incoming', type: 'number', sortable: true },
    { field: 'available', headerKey: 'inventory.fields.available', type: 'number', mobile: 'status', sortable: true },
    { field: 'otherLocations', headerKey: 'inventory.fields.otherLocations', type: 'number', sortable: true },
  ];
  protected readonly stockRows = computed(() => this.stock().map((b, i) => ({ ...b, id: String(i), warehouse: this.names.warehouseName(b.warehouseId), location: this.names.locationCode(b.locationId), kind: this.i18n.t(`pickers.locationKind.${b.locationKind}`) })));
  protected readonly stockColumns = computed<GridColumn<ReturnType<typeof this.stockRows>[number]>[]>(() => [
    { field: 'warehouse', headerKey: 'inventory.fields.warehouse', groupable: true, sortable: true, mobile: 'subtitle' },
    { field: 'location', headerKey: 'inventory.fields.location', ltr: true, groupable: true, sortable: true, mobile: 'title' },
    { field: 'kind', headerKey: 'inventory.fields.locationKind', groupable: true, sortable: true, mobile: 'meta' },
    ...(this.item()?.tracking === 'Batch'
      ? ([
          { field: 'batchNumber', headerKey: 'inventory.fields.batch', ltr: true, groupable: true, sortable: true, mobile: 'meta' },
          { field: 'expiryDate', headerKey: 'inventory.fields.expiry', type: 'date', sortable: true, mobile: 'meta' },
        ] as GridColumn<ReturnType<typeof this.stockRows>[number]>[])
      : []),
    { field: 'quantity', headerKey: 'inventory.fields.quantity', type: 'number', sortable: true, mobile: 'status' },
  ]);
  protected readonly batchColumns: GridColumn<BatchInfo>[] = [
    { field: 'number', headerKey: 'inventory.fields.batch', ltr: true, sortable: true, filter: 'text', mobile: 'title' },
    { field: 'productionDate', headerKey: 'inventory.tracking.production', type: 'date', sortable: true },
    { field: 'expiryDate', headerKey: 'inventory.fields.expiry', type: 'date', sortable: true, mobile: 'subtitle' },
    { field: 'vendorBatchNumber', headerKey: 'inventory.batches.vendorNumber', ltr: true, sortable: true },
    { field: 'onHand', headerKey: 'inventory.fields.onHand', type: 'number', sortable: true, mobile: 'status' },
  ];
  protected readonly serialColumns = computed<GridColumn<SerialInfo>[]>(() => [
    { field: 'number', headerKey: 'inventory.fields.serial', ltr: true, sortable: true, filter: 'text', mobile: 'title' },
    { field: 'status', headerKey: 'common.status', value: (s) => this.i18n.t(`inventory.stock.serialStatus.${s.status}`), groupable: true, sortable: true, mobile: 'status' },
    { field: 'warehouseId', headerKey: 'inventory.fields.warehouse', value: (s) => this.names.warehouseName(s.warehouseId), groupable: true, sortable: true, mobile: 'subtitle' },
    { field: 'locationId', headerKey: 'inventory.fields.location', value: (s) => this.names.locationCode(s.locationId), ltr: true },
    { field: 'receivedOn', headerKey: 'inventory.stock.receivedOn', type: 'date', sortable: true },
  ]);
  protected readonly variantColumns: GridColumn<ItemDto>[] = [
    { field: 'code', headerKey: 'inventory.fields.code', ltr: true, sortable: true, mobile: 'meta' },
    { field: 'nameAr', headerKey: 'inventory.fields.item', value: (i) => this.i18n.name(i), sortable: true, mobile: 'title' },
    { field: 'size', headerKey: 'inventory.items.size', sortable: true, groupable: true, mobile: 'subtitle' },
    { field: 'color', headerKey: 'inventory.items.color', sortable: true, groupable: true },
    { field: 'packSize', headerKey: 'inventory.items.packSize', sortable: true, groupable: true },
    { field: 'onHand', headerKey: 'inventory.fields.onHand', type: 'number', sortable: true, mobile: 'status' },
  ];

  protected readonly menu = computed<MenuItem[]>(() => {
    const i = this.item();
    if (!i) return [];
    const t = (key: string) => this.i18n.t(key);
    const items: MenuItem[] = [];
    if (this.canCreate()) items.push({ label: t('inventory.items.duplicate'), icon: 'copy', command: () => void this.router.navigate(['/inventory/items/new'], { queryParams: { from: i.id } }) });
    if (!i.isTemplate && this.session.can('inv.labels.print', INVENTORY_MODULE)) items.push({ label: t('inventory.labels.print'), icon: 'tags', command: () => void this.router.navigate(['/inventory/labels'], { queryParams: { items: i.id } }) });
    if (!i.isTemplate && i.type === 'Stockable' && this.session.can('inv.reports.view', INVENTORY_MODULE)) items.push({ label: t('inventory.reports.itemCard.title'), icon: 'scroll-text', command: () => void this.router.navigate(['/inventory/reports/item-card'], { queryParams: { itemId: i.id } }) });
    if (this.canEdit()) {
      items.push({ separator: true });
      items.push({ label: t(i.isActive ? 'inventory.items.deactivate' : 'inventory.items.activate'), icon: i.isActive ? 'ban' : 'check-circle', danger: i.isActive, command: () => void this.toggle() });
      if (!i.hasMovements) items.push({ label: t('common.delete'), icon: 'trash', danger: true, command: () => void this.remove() });
    }
    return items;
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => this.releaseImage());
    effect(() => {
      const tab = this.tab();
      if (this.item()) untracked(() => this.openTab(tab));
    });
  }

  ngOnInit(): void {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    try {
      const [item] = await Promise.all([this.api.item(this.id()), this.names.loadWarehouses()]);
      this.loadedTabs = new Set();
      this.item.set(item);
      if (!this.tabs().includes(this.tab())) this.tab.set('overview');
      void this.loadMasters(item);
      if (item.hasImage) void this.loadImage(item.id);
      if (!item.isTemplate) void this.api.qrPayload(item.id).then((q) => this.qr.set(q.payload), () => this.qr.set(null));
      if (item.type === 'Stockable' && !item.isTemplate && this.canStock()) void this.loadStock();
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  private async loadMasters(item: ItemDto): Promise<void> {
    const none = <T>() => [] as T[];
    const can = this.session.can('inv.categories.view', INVENTORY_MODULE);
    const [categories, groups, brands, tax] = await Promise.all([
      item.categoryId && can ? this.api.masters('categories').catch(() => none<MasterDto>()) : none<MasterDto>(),
      item.groupId && can ? this.api.masters('groups').catch(() => none<MasterDto>()) : none<MasterDto>(),
      item.brandId && can ? this.api.masters('brands').catch(() => none<MasterDto>()) : none<MasterDto>(),
      item.taxCategoryId ? this.api.taxCategories().catch(() => none<TaxCategoryDto>()) : none<TaxCategoryDto>(),
    ]);
    this.masters.set({ categories, groups, brands, tax });
  }

  private openTab(tab: ItemTab): void {
    if (this.loadedTabs.has(tab)) return;
    this.loadedTabs.add(tab);
    const id = this.id();
    switch (tab) {
      case 'tracking':
        void this.loadTracking();
        break;
      case 'movements': {
        const list = runInInjectionContext(this.injector, () =>
          invList<MovementRow>('inv.movements', { fixed: signal([eq('itemId', id)]), sort: { field: 'entryNumber', desc: true }, columns: { ...movementColumns<MovementRow>(), itemCode: { hidden: true }, itemName: { hidden: true } } }),
        );
        this.movements.set(list);
        void list.load();
        break;
      }
      case 'commitments': {
        const list = runInInjectionContext(this.injector, () =>
          invList<CommitmentRow>('inv.commitments', { fixed: signal([eq('itemId', id), eq('status', 'Open')]), sort: { field: 'date' }, columns: { itemCode: { hidden: true }, itemName: { hidden: true }, sourceNumber: { type: 'custom', mobile: 'title' }, warehouseCode: { ltr: true, mobile: 'subtitle' }, quantity: { mobile: 'status' } } }),
        );
        this.commitments.set(list);
        void list.load();
        break;
      }
      case 'variants':
        void this.loadVariants();
        break;
    }
  }

  protected async loadStock(): Promise<void> {
    this.stockLoading.set(true);
    this.stockError.set(null);
    try {
      const [stock, availability] = await Promise.all([
        this.api.itemStock(this.id()),
        this.lists.query('inv.availability', { page: 1, pageSize: 200, includeCustomFields: false, filters: [eq('itemId', this.id())] }) as Promise<ListResult>,
      ]);
      this.stock.set(stock);
      this.availability.set(availability.items as unknown as AvailabilityRow[]);
    } catch (failure) {
      this.stockError.set(this.errors.describe(failure));
    } finally {
      this.stockLoading.set(false);
    }
  }

  private async loadTracking(): Promise<void> {
    this.trackingLoading.set(true);
    try {
      if (this.item()?.tracking === 'Batch') this.batches.set(await this.api.itemBatches(this.id()));
      else this.serials.set(await this.api.itemSerials(this.id(), null, false));
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.trackingLoading.set(false);
    }
  }

  private async loadVariants(): Promise<void> {
    this.variantsLoading.set(true);
    try {
      this.variants.set(await this.api.variants(this.id()));
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.variantsLoading.set(false);
    }
  }

  // ---- Reading -------------------------------------------------------------------------------

  protected nameOf(record: { nameAr: string; nameEn: string }): string {
    return this.i18n.name(record);
  }

  protected unitName(unitId: string): string {
    const unit = this.item()?.units.find((u) => u.unitId === unitId);
    return unit ? this.i18n.name(unit) : '';
  }

  protected companyName(id: string): string {
    return this.i18n.name(this.branches.companies().find((c) => c.id === id));
  }

  protected currencyOf(companyId: string): string {
    return this.branches.companies().find((c) => c.id === companyId)?.baseCurrency ?? 'EGP';
  }

  protected expired(date: string): boolean {
    return expiryState(date, todayIso()) === 'expired';
  }

  protected openBatch(batch: BatchInfo): void {
    void this.router.navigate(['/inventory/batches', batch.id]);
  }

  protected openSerial(serial: SerialInfo): void {
    void this.router.navigate(['/inventory/serials', serial.id]);
  }

  protected openItem(item: ItemDto): void {
    void this.router.navigate(['/inventory/items', item.id]).then(() => this.load());
  }

  // ---- Actions -------------------------------------------------------------------------------

  private releaseImage(): void {
    const url = this.imageUrl();
    if (url) URL.revokeObjectURL(url);
  }

  private async loadImage(id: string): Promise<void> {
    try {
      const blob = await this.api.itemImage(id);
      this.releaseImage();
      this.imageUrl.set(URL.createObjectURL(blob));
    } catch {
      this.imageUrl.set(null);
    }
  }

  protected async uploadImage(event: Event): Promise<void> {
    const box = event.target as HTMLInputElement;
    const file = box.files?.[0];
    box.value = '';
    if (!file) return;
    if (!IMAGE_TYPES.includes(file.type) || file.size > MAX_IMAGE) {
      this.notify.error(new ApiError(400, 'INVALID_IMAGE'));
      return;
    }
    try {
      await this.api.uploadItemImage(this.id(), file);
      await this.loadImage(this.id());
      this.notify.success('inventory.items.imageSaved');
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  protected async generateBarcode(): Promise<void> {
    try {
      await this.api.generateBarcodes([this.id()], false);
      this.lookups.invalidate('items');
      this.notify.success('inventory.items.barcodesMade', { count: 1 });
      await this.load();
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  private async toggle(): Promise<void> {
    const i = this.item();
    if (!i) return;
    if (i.isActive && !(await this.confirm.ask({ titleKey: 'inventory.items.deactivateTitle', messageKey: 'inventory.items.deactivateMessage', params: { code: i.code }, acceptKey: 'inventory.items.deactivate', danger: true }))) return;
    try {
      const saved = await this.api.updateItem(i.id, { ...saveBodyOf(i), isActive: !i.isActive });
      this.lookups.invalidate('items');
      this.item.set(saved);
      this.notify.success(saved.isActive ? 'inventory.items.activated' : 'inventory.items.deactivated', { code: i.code });
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  private async remove(): Promise<void> {
    const i = this.item();
    if (!i || !(await this.confirm.ask({ titleKey: 'inventory.items.deleteTitle', messageKey: 'inventory.items.deleteMessage', params: { code: i.code }, acceptKey: 'common.delete', danger: true }))) return;
    try {
      await this.api.deleteItem(i.id);
      this.lookups.invalidate('items');
      this.notify.success('inventory.items.deleted', { code: i.code });
      await this.router.navigateByUrl('/inventory/items');
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  protected afterVariant(variant: ItemDto): void {
    this.lookups.invalidate('items');
    this.variants.update((list) => [...list, variant]);
  }
}
