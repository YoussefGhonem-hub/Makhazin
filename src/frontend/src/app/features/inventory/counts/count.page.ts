import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { InventoryApi } from '../../../core/api/api-inventory';
import type { CountScope, CountVarianceDto, CountVarianceLineDto, CountView, MasterDto, SaveCountRequest } from '../../../core/api/api-inventory.types';
import { DatePipe, MoneyPipe, QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SENSITIVE } from '../../../core/session/permission-keys';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { ExportRequest, GridColumn } from '../../../shared/data-grid/data-grid.types';
import { saveBlob } from '../../../shared/data-grid/saved-filters';
import { ApprovalHistory } from '../../../shared/document/approval-history';
import { CustomFields } from '../../../shared/document/custom-fields';
import { DocumentActions } from '../../../shared/document/document-actions';
import { DocumentLinks } from '../../../shared/document/document-links';
import { DocumentPage } from '../../../shared/document/document-page';
import { ItemPicker, WarehousePicker } from '../../../shared/pickers';
import { SensitiveDirective } from '../../../shared/security/sensitive';
import { MkButton } from '../../../shared/ui/button';
import { todayIso } from '../../../shared/ui/calendar';
import { MkChip } from '../../../shared/ui/chip';
import { Badge, StatusChip } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import type { MenuItem } from '../../../shared/ui/menu';
import { SaveBar } from '../../../shared/ui/save-bar';
import { MkSelect } from '../../../shared/ui/select';
import { Skeleton } from '../../../shared/ui/skeleton';
import { MkProgressBar } from '../../../shared/ui/spinner';
import { StateSwitcher, StateTemplate } from '../../../shared/ui/state-switcher';
import { MkSwitch } from '../../../shared/ui/switch';
import { MK_TABS } from '../../../shared/ui/tabs';
import { INVENTORY, INVENTORY_MODULE } from '../inventory.access';
import { InvDocAside, InvDocBanner, InvPostings } from '../shared/doc-parts';
import { ImportDialog } from '../shared/import-dialog';
import { InvDocument, InvDocumentInfo } from '../shared/inv-document';
import { InvNames } from '../shared/inv-names';
import { CountRow, countActions, countProgress, countRows, showsBook } from './count-lines';

/**
 * A stock count (P10, SPEC §5.5): plan it (the whole warehouse, or groups, categories, locations or items; blind or not), freeze the book
 * quantity, count on the counting screen, close to get the differences, then approve and post the adjustment. A blind count never shows
 * its counters a book quantity: the server does not send it, and this page shows only what it got.
 */
@Component({
  selector: 'mk-inv-count-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslatePipe,
    DatePipe,
    QuantityPipe,
    MoneyPipe,
    DocumentPage,
    DocumentActions,
    DocumentLinks,
    ApprovalHistory,
    CustomFields,
    DataGrid,
    GridCell,
    ItemPicker,
    WarehousePicker,
    SensitiveDirective,
    InvDocBanner,
    InvDocAside,
    InvPostings,
    ImportDialog,
    EnterNext,
    FormSection,
    Field,
    MkInput,
    MkSelect,
    MkSwitch,
    MkDatePicker,
    MkButton,
    MkChip,
    MkProgressBar,
    MK_TABS,
    Badge,
    StatusChip,
    Icon,
    SaveBar,
    Skeleton,
    StateSwitcher,
    StateTemplate,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-state-switcher [state]="state()" [errorMessage]="loadError()" (retry)="load()">
      <ng-template mkState="loading">
        <div class="skeleton" aria-hidden="true">
          <mk-skeleton width="220px" height="28px" />
          <mk-skeleton height="160px" radius="18px" />
          <mk-skeleton height="220px" radius="18px" />
        </div>
      </ng-template>
      <ng-template mkState="content">
        <mk-document-page [number]="number()" [status]="status()">
          <ng-container mkDocActions>
            @if (doc(); as d) {
              @if (can('start')) {
                <button type="button" mkButton="filled" [loading]="busy() === 'start'" [disabled]="!!busy() || changes() > 0" (click)="start()"><mk-icon name="snowflake" />{{ 'inventory.counts.start' | t }}</button>
              }
              @if (can('count')) {
                <a mkButton="filled" [routerLink]="['/inventory/counts', d.id, 'count']"><mk-icon name="scan-barcode" />{{ 'inventory.counts.goCount' | t }}</a>
              }
              @if (can('close')) {
                <button type="button" mkButton="tonal" [loading]="busy() === 'close'" [disabled]="!!busy()" (click)="close()"><mk-icon name="check" />{{ 'inventory.counts.close' | t }}</button>
              }
              @if (can('import')) {
                <button type="button" mkButton="outlined" (click)="importing.set(true)"><mk-icon name="file-up" />{{ 'inventory.counts.import' | t }}</button>
              }
              @if (can('reopen')) {
                <button type="button" mkButton="outlined" [loading]="busy() === 'reopen'" [disabled]="!!busy()" (click)="reopen()"><mk-icon name="rotate-ccw" />{{ 'inventory.counts.reopen' | t }}</button>
              }
              <mk-document-actions
                [typeKey]="info.type"
                [documentId]="d.id"
                [status]="d.status"
                [number]="number()"
                [resource]="info.resource"
                [module]="module"
                [supportsApproval]="d.stage === 'Counted'"
                [supportsPosting]="d.stage === 'Counted'"
                [supportsCancellation]="typeInfo()?.supportsCancellation ?? true"
                [canDecide]="canDecide()"
                [beforeAction]="saveFirst"
                (changed)="afterLifecycle()"
                (deleted)="leave()"
                (activity)="aside()?.reload()"
              />
            }
          </ng-container>

          <ng-container mkSmartButtons>
            @if (doc(); as d) {
              <mk-status-chip [tone]="d.stage === 'Planned' ? 'outline' : d.stage === 'Counting' ? 'tertiary' : 'secondary'">{{ 'inventory.counts.stages.' + d.stage | t }}</mk-status-chip>
              @if (d.isBlind) {
                <mk-badge><mk-icon name="eye-slash" [size]="14" />{{ 'inventory.counts.blind' | t }}</mk-badge>
              }
              @if (d.snapshotAt) {
                <span class="muted">{{ 'inventory.counts.frozenAt' | t }} {{ d.snapshotAt | mkDate: 'datetime' }}</span>
              }
            }
            <mk-document-links [groups]="links()" />
          </ng-container>

          <form mkDocHeader class="header-form" [formGroup]="form" mkEnterNext (ngSubmit)="save()" novalidate>
            <mk-inv-doc-banner [conflict]="conflict()" (reload)="load()" />
            <mk-form-section [title]="'inventory.counts.plan' | t" [description]="'inventory.counts.hint' | t">
              <mk-field for="documentDate" [label]="'inventory.fields.date' | t" [control]="form.controls.documentDate" required>
                <mk-date-picker inputId="documentDate" formControlName="documentDate" [readonly]="!editable()" [clearable]="false" />
              </mk-field>
              <mk-field for="warehouseId" [label]="'inventory.fields.warehouse' | t" [control]="form.controls.warehouseId" required>
                <mk-warehouse-picker inputId="warehouseId" formControlName="warehouseId" [readonly]="!editable()" (picked)="onWarehouse()" />
              </mk-field>
              <mk-field for="scope" [label]="'inventory.counts.scope' | t" [control]="form.controls.scope">
                <mk-select inputId="scope" formControlName="scope" [options]="scopeOptions()" />
              </mk-field>
              @switch (scope()) {
                @case ('ItemGroup') {
                  <mk-field for="scopeIds" [label]="'inventory.counts.scopeGroups' | t" [control]="form.controls.scopeIds" required>
                    <mk-select inputId="scopeIds" formControlName="scopeIds" multiple filter [options]="masterOptions('groups')" />
                  </mk-field>
                }
                @case ('Category') {
                  <mk-field for="scopeIds" [label]="'inventory.counts.scopeCategories' | t" [hint]="'inventory.counts.scopeCategoriesHint' | t" [control]="form.controls.scopeIds" required>
                    <mk-select inputId="scopeIds" formControlName="scopeIds" multiple filter [options]="masterOptions('categories')" />
                  </mk-field>
                }
                @case ('Location') {
                  <mk-field for="scopeIds" [label]="'inventory.counts.scopeLocations' | t" [control]="form.controls.scopeIds" required>
                    <mk-select inputId="scopeIds" formControlName="scopeIds" multiple filter [options]="locationOptions()" />
                  </mk-field>
                }
                @case ('Items') {
                  <mk-field for="scopeItem" class="wide" [label]="'inventory.counts.scopeItems' | t" [control]="form.controls.scopeIds" required>
                    @if (editable()) {
                      <mk-item-picker inputId="scopeItem" [value]="pickedItem()" scanButton (picked)="addScopeItem($event)" />
                    }
                    <div class="chips">
                      @for (id of scopeIds(); track id) {
                        <mk-chip [removable]="editable()" [removeLabel]="'inventory.counts.removeItem' | t: { item: names.itemCode(id) }" (removed)="removeScopeItem(id)"><bdi dir="ltr">{{ names.itemCode(id) }}</bdi> {{ names.itemName(id) }}</mk-chip>
                      }
                    </div>
                  </mk-field>
                }
              }
              <mk-field for="description" [label]="'inventory.fields.description' | t" [control]="form.controls.description">
                <input mkInput id="description" formControlName="description" [readonly]="!editable()" dir="auto" />
              </mk-field>
              <div class="switches wide">
                <mk-switch formControlName="isBlind" [label]="'inventory.counts.blindLabel' | t" />
                <mk-switch formControlName="uncountedAsZero" [label]="'inventory.counts.uncountedLabel' | t" />
              </div>
            </mk-form-section>
          </form>

          <div mkDocLines class="lines">
            @if (doc(); as d) {
              @if (d.stage === 'Planned') {
                <p class="note"><mk-icon name="info-circle" [size]="18" />{{ 'inventory.counts.startHint' | t }}</p>
              } @else {
                <div class="progress">
                  <span>{{ 'inventory.counts.progress' | t: { counted: progress().counted, total: progress().total } }}</span>
                  <mk-progress-bar [value]="progress().percent" [max]="100" [label]="'inventory.counts.progress' | t: { counted: progress().counted, total: progress().total }" />
                </div>
                <mk-tabs [value]="tab()" (valueChange)="tab.set($any($event))">
                  <mk-tab-list [ariaLabel]="'inventory.counts.sections' | t">
                    <mk-tab value="lines">{{ 'inventory.counts.lines' | t }}</mk-tab>
                    @if (can('variance')) {
                      <mk-tab value="variance">{{ 'inventory.counts.variance' | t }}</mk-tab>
                    }
                  </mk-tab-list>
                  <mk-tab-panel value="lines">
                    <mk-data-grid gridId="inv.count.lines" [rows]="rows()" [columns]="lineColumns()" [clickable]="false" [rowActions]="canRecount() ? lineActions : null" [emptyTitle]="'inventory.counts.noLines' | t" stickyFirstColumn>
                      <ng-template mkCell="state" let-row>
                        @if ($any(row).counted !== null && $any(row).counted !== undefined) {
                          <mk-badge tone="success">{{ 'inventory.counts.counted' | t }}</mk-badge>
                        } @else {
                          <mk-badge>{{ 'inventory.counts.notCounted' | t }}</mk-badge>
                        }
                      </ng-template>
                    </mk-data-grid>
                  </mk-tab-panel>
                  @if (can('variance')) {
                    <mk-tab-panel value="variance">
                      @if (variance(); as v) {
                        <dl class="sums">
                          <div><dt>{{ 'inventory.counts.shortage' | t }}</dt><dd><bdi dir="ltr" class="mk-num bad">{{ v.shortageQuantity | mkQty }}</bdi></dd></div>
                          <div><dt>{{ 'inventory.counts.surplus' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ v.surplusQuantity | mkQty }}</bdi></dd></div>
                          <ng-container *mkSensitive="SENSITIVE.viewCost; of: v; field: 'shortageValue'">
                            <div><dt>{{ 'inventory.counts.shortageValue' | t }}</dt><dd><bdi dir="ltr" class="mk-num bad">{{ v.shortageValue | mkMoney: currency() }}</bdi></dd></div>
                            <div><dt>{{ 'inventory.counts.surplusValue' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ v.surplusValue | mkMoney: currency() }}</bdi></dd></div>
                          </ng-container>
                        </dl>
                      }
                      <mk-data-grid
                        gridId="inv.count.variance"
                        dataKey="lineId"
                        [rows]="varianceRows()"
                        [columns]="varianceColumns()"
                        [loading]="varianceLoading()"
                        [error]="varianceError()"
                        [clickable]="false"
                        [exporter]="session.can('inv.counts.export', module) ? exportVariance : null"
                        [rowActions]="canRecount() ? varianceActions : null"
                        [emptyTitle]="'inventory.counts.noVariance' | t"
                        totals
                        stickyFirstColumn
                        (retry)="loadVariance()"
                      >
                        <mk-switch mkGridActions [value]="allLines()" (valueChange)="allLines.set($event)" [label]="'inventory.counts.allLines' | t" />
                        <ng-template mkCell="serials" let-row>
                          @for (s of $any(row).missingSerials; track s) {
                            <mk-badge tone="danger"><bdi dir="ltr">− {{ s }}</bdi></mk-badge>
                          }
                          @for (s of $any(row).extraSerials; track s) {
                            <mk-badge tone="success"><bdi dir="ltr">+ {{ s }}</bdi></mk-badge>
                          }
                        </ng-template>
                      </mk-data-grid>
                    </mk-tab-panel>
                  }
                </mk-tabs>
              }
            }
          </div>

          <div mkDocBelow class="below">
            @if (doc(); as d) {
              <mk-inv-postings [entries]="d.stockEntries ?? []" [ledger]="d.ledgerEntries ?? []" [currency]="currency()" />
            }
            @if (approvals().length) {
              <mk-approval-history [requests]="approvals()" [currency]="currency()" />
            }
            <mk-custom-fields #fields [entityType]="info.type" [entityId]="doc()?.id ?? null" [readonly]="!editable()" />
          </div>

          <mk-inv-doc-aside mkChatter #side [entityType]="info.type" [entityId]="doc()?.id ?? null" [readonly]="status() === 'Cancelled'" />
        </mk-document-page>

        <mk-save-bar
          [visible]="barVisible()"
          [dirty]="changes()"
          [status]="saveStatus()"
          [error]="saveError()"
          [failures]="failures()"
          [label]="isNew() ? (info.newKey | t) : null"
          [saveLabel]="isNew() ? ('common.create' | t) : null"
          (save)="save()"
          (discard)="discard()"
        />
        @if (doc(); as d) {
          <mk-inv-import-dialog [(visible)]="importing" importKey="inv.countLines" [fixed]="{ countId: d.id }" />
        }
      </ng-template>
    </mk-state-switcher>
  `,
  styles: `
    :host { display: block; }
    .skeleton { display: grid; gap: 16px; padding: 24px; }
    .header-form, .lines, .below { display: grid; gap: 16px; min-inline-size: 0; }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .switches { display: grid; gap: 10px; }
    .muted { color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .note { display: flex; align-items: center; gap: 8px; margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .progress { display: grid; gap: 6px; font: var(--mk-label-l); }
    .sums { display: flex; flex-wrap: wrap; gap: 8px 24px; margin: 0 0 12px; }
    .sums div { display: grid; gap: 2px; }
    dt { font: var(--mk-label-m); color: var(--mk-on-surface-variant); }
    dd { margin: 0; font: var(--mk-title-m); font-weight: 600; }
    .bad { color: var(--mk-error); }
  `,
})
export class CountPage extends InvDocument<CountView> {
  private readonly api = inject(InventoryApi);
  private readonly branches = inject(BranchContext);
  private readonly confirm = inject(ConfirmService);
  protected readonly names = inject(InvNames);
  protected readonly aside = viewChild<InvDocAside>('side');
  private readonly fields = viewChild<CustomFields>('fields');

  protected readonly info: InvDocumentInfo = { type: 'inv.count', resource: INVENTORY.counts, path: '/inventory/counts', newKey: 'inventory.counts.newTitle' };
  protected readonly module = INVENTORY_MODULE;
  protected readonly SENSITIVE = SENSITIVE;

  protected readonly form = inject(FormBuilder).nonNullable.group({
    documentDate: [todayIso(), Validators.required],
    warehouseId: [null as string | null, Validators.required],
    scope: ['Full' as CountScope],
    scopeIds: [[] as string[]],
    isBlind: [true],
    uncountedAsZero: [true],
    description: ['', Validators.maxLength(500)],
  });

  protected readonly scope = signal<CountScope>('Full');
  protected readonly scopeIds = signal<string[]>([]);
  protected readonly pickedItem = signal<string | null>(null);
  private readonly warehouseId = signal<string | null>(null);
  private readonly groups = signal<MasterDto[]>([]);
  private readonly categories = signal<MasterDto[]>([]);
  protected readonly busy = signal<'start' | 'close' | 'reopen' | null>(null);
  protected readonly importing = signal(false);
  protected readonly tab = signal<'lines' | 'variance'>('lines');
  protected readonly variance = signal<CountVarianceDto | null>(null);
  protected readonly varianceLoading = signal(false);
  protected readonly varianceError = signal<string | null>(null);
  protected readonly allLines = signal(false);

  /** The plan can change only before the count starts. */
  protected override readonly editable = computed(() => this.status() === 'Draft' && (this.doc()?.stage ?? 'Planned') === 'Planned' && this.session.can(`inv.counts.${this.isNew() ? 'create' : 'edit'}`, INVENTORY_MODULE));
  protected readonly currency = computed(() => this.branches.companies().find((c) => c.id === this.doc()?.companyId)?.baseCurrency ?? this.branches.company()?.baseCurrency ?? 'EGP');
  protected readonly scopeOptions = computed(() => (['Full', 'ItemGroup', 'Category', 'Location', 'Items'] as const).map((value) => ({ value, label: this.i18n.t(`inventory.counts.scopes.${value}`) })));
  protected readonly locationOptions = computed(() =>
    (this.names.warehouse(this.warehouseId())?.locations ?? [])
      .filter((l) => ['Default', 'Bin', 'Damaged', 'SalesRepCustody'].includes(l.kind))
      .map((l) => ({ value: l.id, label: this.i18n.name(l), hint: l.code })),
  );
  protected readonly progress = computed(() => countProgress(this.doc()?.lines ?? []));
  private readonly available = computed(() => {
    const d = this.doc();
    return d ? countActions(d, (action) => this.session.can(`inv.counts.${action}`, INVENTORY_MODULE)) : [];
  });
  protected readonly canRecount = computed(() => this.status() === 'Draft' && this.doc()?.stage !== 'Planned' && this.session.can('inv.counts.edit', INVENTORY_MODULE));

  protected readonly rows = computed<CountRow[]>(() =>
    countRows(this.doc()?.lines ?? [], {
      itemCode: (id) => this.names.itemCode(id),
      itemName: (id) => this.names.itemName(id),
      unitName: (id) => this.names.unitName(id, null),
      tracking: (id) => this.names.item(id)?.tracking ?? 'None',
      locationCode: (id) => this.names.locationCode(id),
    }),
  );
  protected readonly lineColumns = computed<GridColumn<CountRow>[]>(() => {
    const d = this.doc();
    const book = !!d && showsBook(d);
    const closed = d?.stage === 'Counted';
    const columns: GridColumn<CountRow>[] = [
      { field: 'itemCode', headerKey: 'inventory.fields.itemCode', ltr: true, sortable: true, filter: 'text', groupable: true, mobile: 'meta', width: '140px' },
      { field: 'itemName', headerKey: 'inventory.fields.item', sortable: true, filter: 'text', mobile: 'title' },
      { field: 'locationCode', headerKey: 'inventory.fields.location', ltr: true, sortable: true, filter: 'text', groupable: true, mobile: 'subtitle', width: '120px' },
      { field: 'batchNumber', headerKey: 'inventory.fields.batch', ltr: true, sortable: true, filter: 'text', mobile: 'meta', width: '130px' },
    ];
    if (book) columns.push({ field: 'bookQuantity', headerKey: 'inventory.counts.book', type: 'number', sortable: true, width: '110px', mobile: 'meta' });
    columns.push({ field: 'counted', headerKey: 'inventory.counts.countedQuantity', type: 'number', sortable: true, width: '110px', mobile: 'meta' });
    if (book && closed) {
      columns.push({ field: 'expectedQuantity', headerKey: 'inventory.counts.expected', type: 'number', sortable: true, width: '110px' });
      columns.push({ field: 'varianceQuantity', headerKey: 'inventory.counts.difference', type: 'number', sortable: true, width: '110px', mobile: 'meta' });
      columns.push({ field: 'varianceValue', headerKey: 'inventory.counts.differenceValue', type: 'money', currency: this.currency(), sensitive: SENSITIVE.viewCost, sortable: true, width: '130px' });
    }
    columns.push({ field: 'round', headerKey: 'inventory.counts.round', type: 'number', sortable: true, width: '90px' });
    columns.push({ field: 'state', headerKey: 'common.status', type: 'custom', groupable: true, value: (r) => this.i18n.t(r.counted === null || r.counted === undefined ? 'inventory.counts.notCounted' : 'inventory.counts.counted'), width: '130px', mobile: 'status' });
    return columns;
  });
  protected readonly varianceRows = computed(() => (this.variance()?.lines ?? []).filter((l) => this.allLines() || l.varianceQuantity !== 0 || l.missingSerials.length > 0 || l.extraSerials.length > 0));
  protected readonly varianceColumns = computed<GridColumn<CountVarianceLineDto>[]>(() => [
    { field: 'itemCode', headerKey: 'inventory.fields.itemCode', ltr: true, sortable: true, filter: 'text', groupable: true, mobile: 'meta', width: '130px' },
    { field: 'itemNameAr', headerKey: 'inventory.fields.item', value: (l) => this.names.itemName(l.itemId) || l.itemNameAr, sortable: true, filter: 'text', mobile: 'title' },
    { field: 'locationCode', headerKey: 'inventory.fields.location', ltr: true, sortable: true, groupable: true, filter: 'text', mobile: 'subtitle', width: '110px' },
    { field: 'batchNumber', headerKey: 'inventory.fields.batch', ltr: true, sortable: true, filter: 'text', width: '120px' },
    { field: 'bookQuantity', headerKey: 'inventory.counts.book', type: 'number', sortable: true, width: '100px' },
    { field: 'movementsSinceSnapshot', headerKey: 'inventory.counts.movedSince', type: 'number', sortable: true, width: '110px' },
    { field: 'expectedQuantity', headerKey: 'inventory.counts.expected', type: 'number', sortable: true, width: '100px', mobile: 'meta' },
    { field: 'countedQuantity', headerKey: 'inventory.counts.countedQuantity', type: 'number', sortable: true, width: '100px', mobile: 'meta' },
    { field: 'varianceQuantity', headerKey: 'inventory.counts.difference', type: 'number', sortable: true, width: '100px', mobile: 'status' },
    { field: 'varianceValue', headerKey: 'inventory.counts.differenceValue', type: 'money', currency: this.currency(), sensitive: SENSITIVE.viewCost, sortable: true, width: '130px' },
    { field: 'serials', headerKey: 'inventory.counts.serialDifferences', type: 'custom', sortable: false, value: (l) => [...l.missingSerials.map((s) => `- ${s}`), ...l.extraSerials.map((s) => `+ ${s}`)].join(' ') },
  ]);

  constructor() {
    super();
    void this.names.loadWarehouses();
    const controls = this.form.controls;
    controls.warehouseId.valueChanges.subscribe((id) => this.warehouseId.set(id));
    controls.scopeIds.valueChanges.subscribe((ids) => this.scopeIds.set(ids));
    controls.scope.valueChanges.subscribe((scope) => {
      if (scope === this.scope()) return;
      this.scope.set(scope);
      controls.scopeIds.setValidators(scope === 'Full' ? [] : [Validators.required]);
      controls.scopeIds.setValue([]);
      void this.loadMasters(scope);
    });
    this.init();
    effect(() => {
      const list = this.names.warehouses().filter((w) => w.isActive && w.branchId === this.branches.branch()?.id);
      untracked(() => {
        if (this.isNew() && !controls.warehouseId.value && list.length === 1) {
          controls.warehouseId.setValue(list[0].id);
          this.settled();
        }
      });
    });
    effect(() => {
      if (this.tab() === 'variance' && this.can('variance')) untracked(() => void this.loadVariance());
    });
  }

  protected customFields() {
    return this.fields();
  }

  protected chatter() {
    return this.aside();
  }

  protected fetch(id: string) {
    return this.api.count(id);
  }

  protected startNew(): void {
    const mine = this.names.warehouses().filter((w) => w.isActive && w.branchId === this.branches.branch()?.id);
    this.form.reset({ documentDate: todayIso(), warehouseId: mine.length === 1 ? mine[0].id : null, scope: 'Full', scopeIds: [], isBlind: true, uncountedAsZero: true, description: '' });
  }

  protected async show(doc: CountView): Promise<void> {
    const items = [...doc.lines.map((l) => l.itemId), ...(doc.scope === 'Items' ? doc.scopeIds : [])];
    await Promise.all([this.names.loadItems(items), this.names.loadWarehouses(), this.loadMasters(doc.scope)]);
    this.scope.set(doc.scope);
    this.form.reset({ documentDate: doc.documentDate, warehouseId: doc.warehouseId, scope: doc.scope, scopeIds: doc.scopeIds, isBlind: doc.isBlind, uncountedAsZero: doc.uncountedAsZero, description: doc.description ?? '' });
    if (doc.stage !== 'Counted') {
      this.variance.set(null);
      this.tab.set('lines');
    }
  }

  protected store(current: CountView | null) {
    const v = this.form.getRawValue();
    const body: SaveCountRequest = {
      documentDate: v.documentDate,
      warehouseId: v.warehouseId ?? '',
      scope: v.scope,
      scopeIds: v.scope === 'Full' ? null : v.scopeIds,
      isBlind: v.isBlind,
      uncountedAsZero: v.uncountedAsZero,
      description: v.description.trim() || null,
      rowVersion: current?.rowVersion ?? null,
    };
    return current ? this.api.updateCount(current.id, body) : this.api.createCount(body);
  }

  // ---- The scope -----------------------------------------------------------------------------

  private async loadMasters(scope: CountScope): Promise<void> {
    if (!this.session.can('inv.categories.view', INVENTORY_MODULE)) return;
    if (scope === 'ItemGroup' && !this.groups().length) this.groups.set(await this.api.masters('groups').catch(() => []));
    if (scope === 'Category' && !this.categories().length) this.categories.set(await this.api.masters('categories').catch(() => []));
  }

  protected masterOptions(kind: 'groups' | 'categories') {
    return (kind === 'groups' ? this.groups() : this.categories()).map((m) => ({ value: m.id, label: this.i18n.name(m), hint: m.code }));
  }

  protected onWarehouse(): void {
    if (this.scope() === 'Location') this.form.controls.scopeIds.setValue([]);
  }

  protected addScopeItem(item: { id: string } | null): void {
    if (!item) return;
    void this.names.loadItems([item.id]).then(() => {
      const ids = this.form.controls.scopeIds;
      if (!ids.value.includes(item.id)) ids.setValue([...ids.value, item.id]);
      ids.markAsDirty();
    });
    this.pickedItem.set(item.id);
    setTimeout(() => this.pickedItem.set(null));
  }

  protected removeScopeItem(id: string): void {
    const ids = this.form.controls.scopeIds;
    ids.setValue(ids.value.filter((x) => x !== id));
  }

  // ---- Stages --------------------------------------------------------------------------------

  protected can(action: 'start' | 'count' | 'close' | 'reopen' | 'import' | 'variance'): boolean {
    return this.available().includes(action);
  }

  private async stage(action: 'start' | 'close' | 'reopen', run: (id: string) => Promise<CountView>): Promise<void> {
    const id = this.doc()?.id;
    if (!id) return;
    this.busy.set(action);
    try {
      await this.apply(await run(id));
      this.notify.success(`inventory.counts.done.${action}`, { number: this.number() });
      await this.aside()?.reload();
    } catch (failure) {
      this.notify.error(failure);
      await this.load();
    } finally {
      this.busy.set(null);
    }
  }

  protected async start(): Promise<void> {
    if (!(await this.confirm.ask({ titleKey: 'inventory.counts.startTitle', messageKey: 'inventory.counts.startMessage', acceptKey: 'inventory.counts.start' }))) return;
    await this.stage('start', (id) => this.api.startCount(id));
  }

  protected async close(): Promise<void> {
    const left = this.progress().left;
    const messageKey = left === 0 ? 'inventory.counts.closeAll' : this.doc()?.uncountedAsZero ? 'inventory.counts.closeZero' : 'inventory.counts.closeSkip';
    if (!(await this.confirm.ask({ titleKey: 'inventory.counts.closeTitle', messageKey, params: { count: left }, acceptKey: 'inventory.counts.close', danger: left > 0 && !!this.doc()?.uncountedAsZero }))) return;
    await this.stage('close', (id) => this.api.closeCount(id));
  }

  protected async reopen(): Promise<void> {
    await this.stage('reopen', (id) => this.api.reopenCount(id));
  }

  // ---- Lines and differences -----------------------------------------------------------------

  protected readonly lineActions = (row: CountRow): MenuItem[] => [{ label: this.i18n.t('inventory.counts.recount'), icon: 'rotate-ccw', command: () => void this.recount(row.id, row.itemCode) }];
  protected readonly varianceActions = (row: CountVarianceLineDto): MenuItem[] => [{ label: this.i18n.t('inventory.counts.recount'), icon: 'rotate-ccw', command: () => void this.recount(row.lineId, row.itemCode) }];

  protected async recount(lineId: string, item: string): Promise<void> {
    const id = this.doc()?.id;
    if (!id || !(await this.confirm.ask({ titleKey: 'inventory.counts.recountTitle', messageKey: 'inventory.counts.recountMessage', params: { item }, acceptKey: 'inventory.counts.recount' }))) return;
    try {
      await this.api.recountLine(id, lineId);
      this.notify.success('inventory.counts.recountDone', { item });
      this.tab.set('lines');
      await this.load();
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  protected async loadVariance(): Promise<void> {
    const id = this.doc()?.id;
    if (!id) return;
    this.varianceLoading.set(true);
    this.varianceError.set(null);
    try {
      const variance = await this.api.countVariance(id);
      await this.names.loadItems(variance.lines.map((l) => l.itemId));
      this.variance.set(variance);
    } catch (failure) {
      this.varianceError.set(this.errors.describe(failure));
    } finally {
      this.varianceLoading.set(false);
    }
  }

  protected readonly exportVariance = (request: ExportRequest<CountVarianceLineDto>): void => void this.download(request.format);

  private async download(format: 'xlsx' | 'pdf'): Promise<void> {
    const id = this.doc()?.id;
    if (!id) return;
    try {
      const file = await this.api.exportVariance(id, format, this.i18n.locale());
      saveBlob(file.blob, file.fileName ?? `${this.number()}.${format}`);
    } catch (failure) {
      this.notify.error(failure);
    }
  }
}
