import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { FormArray, FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { InventoryApi } from '../../../core/api/api-inventory';
import type { InventoryTransferDto } from '../../../core/api/api-inventory.types';
import { DatePipe, NumberPipe, QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SENSITIVE } from '../../../core/session/permission-keys';
import { ApprovalHistory } from '../../../shared/document/approval-history';
import { CustomFields } from '../../../shared/document/custom-fields';
import { DocumentActions } from '../../../shared/document/document-actions';
import { DocumentLinks } from '../../../shared/document/document-links';
import { DocumentPage } from '../../../shared/document/document-page';
import { DocumentTotals } from '../../../shared/document/document-totals';
import { LineCell, LineEditor } from '../../../shared/lines/line-editor';
import type { LineItemEvent } from '../../../shared/lines/line-editor.types';
import { MK_PICKERS } from '../../../shared/pickers';
import { SensitiveDirective } from '../../../shared/security/sensitive';
import { MkButton } from '../../../shared/ui/button';
import { todayIso } from '../../../shared/ui/calendar';
import { Badge } from '../../../shared/ui/chips';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { SaveBar } from '../../../shared/ui/save-bar';
import { MkSelect } from '../../../shared/ui/select';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate } from '../../../shared/ui/state-switcher';
import { INVENTORY, INVENTORY_MODULE } from '../inventory.access';
import { InvDocAside, InvDocBanner, InvPostings } from '../shared/doc-parts';
import { InvDocument, InvDocumentInfo } from '../shared/inv-document';
import { InvNames } from '../shared/inv-names';
import { LabelDialog } from '../shared/label-dialog';
import { ScanBox, ScanFeedback } from '../shared/scan-box';
import { applyScan, scanTarget } from '../shared/scan-lines';
import { TrackingCell } from '../shared/tracking-cell';
import { TrackingDialog } from '../shared/tracking-dialog';
import { NO_TRACKING, TrackingValue, toBase } from '../shared/tracking';
import { ReceiveDialog } from './receive-dialog';
import { TransferLineForm, automaticTransit, isBlankTransferLine, transferBodyLines, transferColumns, transferLineForm, transferProblem, transferTracking } from './transfer-lines';

type TransitChoice = 'auto' | 'direct' | 'transit';

/**
 * A transfer between two warehouses (P10, SPEC §5.3): the shipping warehouse's document. Posting ships it — straight into the destination,
 * or through In Transit when the warehouses are in two branches or one of them is distant — and the destination receives it in one or more
 * receipts. Batches and serials may be left to the issue rule.
 */
@Component({
  selector: 'mk-inv-transfer-page',
  imports: [
    ReactiveFormsModule,
    TranslatePipe,
    DatePipe,
    NumberPipe,
    QuantityPipe,
    DocumentPage,
    DocumentActions,
    DocumentLinks,
    DocumentTotals,
    ApprovalHistory,
    CustomFields,
    LineEditor,
    LineCell,
    MK_PICKERS,
    SensitiveDirective,
    InvDocBanner,
    InvDocAside,
    InvPostings,
    LabelDialog,
    ScanBox,
    TrackingCell,
    TrackingDialog,
    ReceiveDialog,
    EnterNext,
    FormSection,
    Field,
    MkInput,
    MkSelect,
    MkDatePicker,
    MkButton,
    Badge,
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
              @if (canReceive()) {
                <button type="button" mkButton="filled" (click)="receiving.set(true)"><mk-icon name="package-check" />{{ 'inventory.transfers.receive' | t }}</button>
              }
              @if (canLabel()) {
                <button type="button" mkButton="outlined" (click)="labelling.set(true)"><mk-icon name="tags" />{{ 'inventory.labels.print' | t }}</button>
              }
              <mk-document-actions
                [typeKey]="info.type"
                [documentId]="d.id"
                [status]="d.status"
                [number]="number()"
                [resource]="info.resource"
                [module]="module"
                [supportsApproval]="typeInfo()?.supportsApproval ?? true"
                [supportsPosting]="typeInfo()?.supportsPosting ?? true"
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
              @if (d.status === 'Posted' && d.useInTransit) {
                <mk-badge [tone]="d.closed ? 'success' : 'warning'">{{ (d.closed ? 'inventory.transfers.arrived' : 'inventory.transfers.onTheWay') | t }}</mk-badge>
              }
            }
            <mk-document-links [groups]="links()" />
          </ng-container>

          <form mkDocHeader class="header-form" [formGroup]="form" mkEnterNext (ngSubmit)="save()" novalidate>
            <mk-inv-doc-banner [conflict]="conflict()" (reload)="load()" />
            <mk-form-section [title]="'inventory.document.header' | t" [description]="'inventory.transfers.hint' | t">
              <mk-field for="documentDate" [label]="'inventory.fields.date' | t" [control]="form.controls.documentDate" required>
                <mk-date-picker inputId="documentDate" formControlName="documentDate" [readonly]="!editable()" [clearable]="false" />
              </mk-field>
              <mk-field for="fromWarehouseId" [label]="'inventory.transfers.from' | t" [control]="form.controls.fromWarehouseId" required>
                @if (editable()) {
                  <mk-warehouse-picker inputId="fromWarehouseId" formControlName="fromWarehouseId" (picked)="onFrom()" />
                } @else {
                  <span id="fromWarehouseId" class="text">{{ names.warehouseName(form.controls.fromWarehouseId.value) || '—' }}</span>
                }
              </mk-field>
              <mk-field for="toWarehouseId" [label]="'inventory.transfers.to' | t" [control]="form.controls.toWarehouseId" required>
                @if (editable()) {
                  <mk-select inputId="toWarehouseId" formControlName="toWarehouseId" [options]="toOptions()" filter [placeholder]="'pickers.warehouse.placeholder' | t" />
                } @else {
                  <span id="toWarehouseId" class="text">{{ names.warehouseName(form.controls.toWarehouseId.value) || '—' }}</span>
                }
              </mk-field>
              <mk-field for="transit" [label]="'inventory.transfers.way' | t" [hint]="editable() && transit() === 'auto' ? ((automatic() ? 'inventory.transfers.autoTransit' : 'inventory.transfers.autoDirect') | t) : null">
                <mk-select inputId="transit" formControlName="transit" [options]="ways()" />
              </mk-field>
              <mk-field for="reference" [label]="'inventory.fields.reference' | t" [control]="form.controls.reference">
                <input mkInput id="reference" formControlName="reference" [readonly]="!editable()" dir="auto" />
              </mk-field>
              <mk-field for="description" [label]="'inventory.fields.description' | t" [control]="form.controls.description">
                <input mkInput id="description" formControlName="description" [readonly]="!editable()" dir="auto" />
              </mk-field>
              <mk-field for="notes" class="wide" [label]="'inventory.fields.notes' | t" [control]="form.controls.notes">
                <textarea mkInput autosize id="notes" formControlName="notes" rows="2" [readonly]="!editable()" dir="auto"></textarea>
              </mk-field>
            </mk-form-section>
          </form>

          <div mkDocLines class="lines">
            @if (editable()) {
              <mk-inv-scan-box inputId="transfer-scan" [label]="'inventory.scan.addLine' | t" [feedback]="feedback()" [busy]="scanning()" (scanned)="onScan($event)" />
            }
            <mk-line-editor
              [lines]="form.controls.lines"
              [columns]="columns()"
              [newLine]="newLine"
              [context]="{ companyId: from()?.companyId ?? null, currency: currency(), date: form.controls.documentDate.value }"
              [onItem]="fillItem"
              [serverErrors]="lineErrors()"
              [readonly]="!editable()"
              [records]="doc()?.lines ?? null"
              [isBlank]="isBlank"
            >
              <ng-template mkLineCell="fromLocationId" let-line let-readonly="readonly">
                <mk-location-picker [formControl]="$any(line).controls.fromLocationId" [warehouseId]="fromId()" [kinds]="['Default', 'Bin']" [readonly]="readonly" />
              </ng-template>
              <ng-template mkLineCell="toLocationId" let-line let-readonly="readonly">
                <mk-location-picker [formControl]="$any(line).controls.toLocationId" [warehouseId]="toId()" [kinds]="['Default', 'Bin']" [readonly]="readonly" />
              </ng-template>
              <ng-template mkLineCell="tracking" let-line let-index="index">
                <mk-inv-tracking-cell
                  [item]="names.item($any(line).controls.itemId.value)"
                  [value]="trackingOf($any(line))"
                  [baseQuantity]="baseQuantity($any(line))"
                  [problem]="problemOf($any(line))"
                  [index]="index"
                  [readonly]="!editable()"
                  optional
                  (opened)="openTracking($any(line))"
                />
              </ng-template>
            </mk-line-editor>
          </div>

          <ng-container *mkSensitive="SENSITIVE.viewCost; of: doc(); field: 'totalCost'">
            @if (doc(); as d) {
              @if (d.totalCost !== null && d.totalCost !== undefined) {
                <mk-document-totals mkDocTotals [currency]="currency()" [subtotal]="d.totalCost" [total]="d.totalCost" />
              }
            }
          </ng-container>

          <div mkDocBelow class="below">
            @if (doc(); as d) {
              @if (d.receipts.length) {
                <section class="panel" aria-labelledby="inv-receipts">
                  <h2 id="inv-receipts"><mk-icon name="package-check" [size]="18" />{{ 'inventory.transfers.receipts' | t }}</h2>
                  <ul class="receipts">
                    @for (r of d.receipts; track r.id) {
                      <li>
                        <bdi dir="ltr" class="seq">{{ r.sequence | mkNumber }}</bdi>
                        <span>{{ r.date | mkDate }}</span>
                        <span>{{ 'inventory.transfers.receivedQuantity' | t }} <bdi dir="ltr" class="mk-num">{{ receivedOf(r) | mkQty }}</bdi></span>
                        @if (shortOf(r) > 0) {
                          <mk-badge tone="danger">{{ 'inventory.transfers.shortQuantity' | t: { quantity: shortOf(r) } }} · {{ 'inventory.settings.shortage.' + (r.shortageMode ?? 'WriteOff') | t }}</mk-badge>
                        }
                        @if (r.notes) {
                          <span class="muted" dir="auto">{{ r.notes }}</span>
                        }
                      </li>
                    }
                  </ul>
                </section>
              }
              <mk-inv-postings [entries]="d.stockEntries" [ledger]="d.ledgerEntries" [currency]="currency()" />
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

        <mk-inv-tracking-dialog
          [(visible)]="tracking"
          [item]="names.item(trackedLine()?.controls?.itemId?.value)"
          direction="out"
          [warehouseId]="fromId()"
          [locationId]="trackedLine()?.controls?.fromLocationId?.value ?? null"
          [baseQuantity]="trackedLine() ? baseQuantity(trackedLine()!) : 0"
          [date]="form.controls.documentDate.value"
          [value]="trackedLine() ? trackingOf(trackedLine()!) : noTracking"
          batchOptional
          serialsOptional
          (saved)="applyTracking($event)"
        />
        @if (doc(); as d) {
          <mk-inv-receive-dialog [(visible)]="receiving" [transfer]="d" (received)="afterReceipt()" />
          <mk-inv-label-dialog [(visible)]="labelling" [sourceType]="info.type" [sourceId]="d.id" [number]="number()" [branchId]="d.toBranchId" />
        }
      </ng-template>
    </mk-state-switcher>
  `,
  styles: `
    :host { display: block; }
    .skeleton { display: grid; gap: 16px; padding: 24px; }
    .header-form, .lines, .below { display: grid; gap: 16px; min-inline-size: 0; }
    .text { display: block; padding-block: 8px; font: var(--mk-body-l); }
    .panel { padding: 16px; border-radius: var(--mk-card-radius); background: var(--mk-card); min-inline-size: 0; }
    :host-context([data-density='desktop']) .panel { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    h2 { display: flex; align-items: center; gap: 8px; margin: 0 0 10px; font: var(--mk-title-m); font-weight: 600; }
    .receipts { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; }
    .receipts li { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding: 6px 0; border-block-end: 1px solid var(--mk-outline-variant); font: var(--mk-body-m); }
    .seq { font-weight: 700; }
    .muted { color: var(--mk-on-surface-variant); }
  `,
})
export class TransferPage extends InvDocument<InventoryTransferDto> {
  private readonly api = inject(InventoryApi);
  private readonly branches = inject(BranchContext);
  protected readonly names = inject(InvNames);
  protected readonly aside = viewChild<InvDocAside>('side');
  private readonly fields = viewChild<CustomFields>('fields');

  protected readonly info: InvDocumentInfo = { type: 'inv.transfer', resource: INVENTORY.transfers, path: '/inventory/transfers', newKey: 'inventory.transfers.newTitle' };
  protected readonly module = INVENTORY_MODULE;
  protected readonly SENSITIVE = SENSITIVE;
  protected readonly noTracking = NO_TRACKING;
  protected readonly trackingOf = transferTracking;
  protected readonly isBlank = isBlankTransferLine;
  protected readonly newLine = () => transferLineForm();

  protected readonly form = inject(FormBuilder).nonNullable.group({
    documentDate: [todayIso(), Validators.required],
    fromWarehouseId: [null as string | null, Validators.required],
    toWarehouseId: [null as string | null, Validators.required],
    transit: ['auto' as TransitChoice],
    reference: ['', Validators.maxLength(100)],
    description: ['', Validators.maxLength(500)],
    notes: ['', Validators.maxLength(2000)],
    lines: new FormArray<TransferLineForm>([transferLineForm()]),
  });

  protected readonly fromId = signal<string | null>(null);
  protected readonly toId = signal<string | null>(null);
  protected readonly transit = signal<TransitChoice>('auto');
  protected readonly tracking = signal(false);
  protected readonly trackedLine = signal<TransferLineForm | null>(null);
  protected readonly receiving = signal(false);
  protected readonly labelling = signal(false);
  protected readonly scanning = signal(false);
  protected readonly feedback = signal<ScanFeedback | null>(null);
  private readonly availability = signal<ReadonlyMap<string, number>>(new Map());
  private readonly asked = new Set<string>();
  private scans = 0;

  protected readonly from = computed(() => this.names.warehouse(this.fromId()));
  private readonly to = computed(() => this.names.transferWarehouses().find((w) => w.id === this.toId()) ?? this.names.warehouse(this.toId()));
  protected readonly automatic = computed(() => automaticTransit(this.from(), this.to()));
  protected readonly currency = computed(() => this.branches.companies().find((c) => c.id === (this.doc()?.companyId ?? this.from()?.companyId))?.baseCurrency ?? this.branches.company()?.baseCurrency ?? 'EGP');
  protected readonly toOptions = computed(() =>
    this.names
      .transferWarehouses()
      .filter((w) => w.id !== this.fromId() && (!this.from() || w.companyId === this.from()!.companyId))
      .map((w) => ({ value: w.id, label: this.i18n.name(w), hint: w.code })),
  );
  protected readonly ways = computed(() => (['auto', 'direct', 'transit'] as const).map((value) => ({ value, label: this.i18n.t(`inventory.transfers.ways.${value}`) })));
  protected readonly canReceive = computed(() => {
    const d = this.doc();
    return !!d && d.status === 'Posted' && d.useInTransit && !d.closed && this.session.can('inv.transfers.post', INVENTORY_MODULE) && !!this.names.warehouse(d.toWarehouseId);
  });
  protected readonly canLabel = computed(() => this.status() === 'Posted' && this.session.can('inv.labels.print', INVENTORY_MODULE) && (this.doc()?.lines.some((l) => l.received > 0) ?? false));

  private readonly dtoById = computed(() => new Map((this.doc()?.lines ?? []).map((l) => [l.id, l])));
  protected readonly columns = computed(() => {
    const d = this.doc();
    return transferColumns({
      editable: this.editable(),
      fromBins: this.from()?.usesBins ?? false,
      toBins: this.names.warehouse(this.toId())?.usesBins ?? false,
      transit: d?.status === 'Posted' && d.useInTransit,
      itemOf: (id) => this.names.item(id),
      available: (id) => (id ? (this.availability().get(id) ?? null) : null),
      dtoOf: (id) => (id ? (this.dtoById().get(id) ?? null) : null),
    });
  });

  constructor() {
    super();
    void this.names.loadWarehouses();
    void this.names.loadTransferWarehouses();
    this.form.controls.fromWarehouseId.valueChanges.subscribe((id) => this.fromId.set(id));
    this.form.controls.toWarehouseId.valueChanges.subscribe((id) => this.toId.set(id));
    this.form.controls.transit.valueChanges.subscribe((v) => this.transit.set(v));
    this.init();
    effect(() => {
      const list = this.names.warehouses().filter((w) => w.isActive && w.branchId === this.branches.branch()?.id);
      untracked(() => {
        if (this.isNew() && !this.form.controls.fromWarehouseId.value && list.length === 1) {
          this.form.controls.fromWarehouseId.setValue(list[0].id);
          this.settled();
        }
      });
    });
    effect(() => {
      this.tick();
      const warehouse = this.fromId();
      if (warehouse && this.editable()) untracked(() => void this.loadAvailability(warehouse));
    });
  }

  protected customFields() {
    return this.fields();
  }

  protected chatter() {
    return this.aside();
  }

  protected fetch(id: string) {
    return this.api.transfer(id);
  }

  protected startNew(): void {
    const mine = this.names.warehouses().filter((w) => w.isActive && w.branchId === this.branches.branch()?.id);
    this.form.setControl('lines', new FormArray<TransferLineForm>([transferLineForm()]));
    this.form.reset({ documentDate: todayIso(), fromWarehouseId: mine.length === 1 ? mine[0].id : null, toWarehouseId: null, transit: 'auto', lines: [{}] });
  }

  protected async show(doc: InventoryTransferDto): Promise<void> {
    await Promise.all([this.names.loadItems(doc.lines.map((l) => l.itemId)), this.names.loadWarehouses(), this.names.loadTransferWarehouses()]);
    this.form.setControl('lines', new FormArray<TransferLineForm>(doc.lines.map((l) => transferLineForm({ ...l, description: l.description ?? '' }))));
    const lines = this.form.controls.lines.getRawValue();
    this.form.reset({
      documentDate: doc.documentDate,
      fromWarehouseId: doc.fromWarehouseId,
      toWarehouseId: doc.toWarehouseId,
      transit: doc.useInTransit ? 'transit' : 'direct',
      reference: doc.reference ?? '',
      description: doc.description ?? '',
      notes: doc.notes ?? '',
      lines,
    });
  }

  protected override check(): string | null {
    const lines = this.form.controls.lines.controls;
    if (lines.every(isBlankTransferLine)) return this.i18n.t('inventory.document.needLines');
    const at = lines.findIndex((l) => !isBlankTransferLine(l) && this.problemOf(l) !== null);
    return at >= 0 ? this.i18n.t('inventory.document.lineProblem', { n: at + 1, problem: this.i18n.t(`inventory.tracking.problems.${this.problemOf(lines[at])}`) }) : null;
  }

  protected override async save(): Promise<boolean> {
    const lines = this.form.controls.lines;
    for (let i = lines.length - 1; i >= 0; i--) if (lines.length > 1 && isBlankTransferLine(lines.at(i))) lines.removeAt(i);
    return super.save();
  }

  protected store(current: InventoryTransferDto | null) {
    const v = this.form.getRawValue();
    const body = {
      documentDate: v.documentDate,
      fromWarehouseId: v.fromWarehouseId ?? '',
      toWarehouseId: v.toWarehouseId ?? '',
      useInTransit: v.transit === 'auto' ? null : v.transit === 'transit',
      reference: v.reference.trim() || null,
      description: v.description.trim() || null,
      notes: v.notes.trim() || null,
      lines: transferBodyLines(this.form.controls.lines.controls),
      rowVersion: current?.rowVersion ?? null,
    };
    return current ? this.api.updateTransfer(current.id, body) : this.api.createTransfer(body);
  }

  // ---- Lines ---------------------------------------------------------------------------------

  protected onFrom(): void {
    for (const line of this.form.controls.lines.controls) line.patchValue({ fromLocationId: null, batchNumber: null, serialNumbers: [] });
    this.availability.set(new Map());
    this.asked.clear();
  }

  protected readonly fillItem = ({ line, item, scan }: LineItemEvent<TransferLineForm>): void => {
    this.names.remember(item);
    line.patchValue({ unitId: scan?.unitId ?? item.baseUnitId, quantity: scan?.quantity ?? line.controls.quantity.value ?? 1, batchNumber: null, expiryDate: null, serialNumbers: [] });
  };

  protected baseQuantity(line: TransferLineForm): number {
    const v = line.getRawValue();
    return toBase(this.names.item(v.itemId), v.unitId, v.quantity);
  }

  protected problemOf(line: TransferLineForm) {
    return transferProblem(line, this.names.item(line.controls.itemId.value));
  }

  protected openTracking(line: TransferLineForm): void {
    this.trackedLine.set(line);
    this.tracking.set(true);
  }

  protected applyTracking(value: TrackingValue): void {
    const line = this.trackedLine();
    line?.patchValue({ batchNumber: value.batchNumber, expiryDate: value.expiryDate, serialNumbers: value.serialNumbers });
    line?.markAsDirty();
  }

  protected async onScan(code: string): Promise<void> {
    this.scanning.set(true);
    try {
      const scan = await this.api.scan(code, null, this.fromId());
      await this.names.loadItems([scan.itemId]);
      const lines = this.form.controls.lines;
      const at = scanTarget(lines.controls.map((l) => l.getRawValue()), scan);
      const { itemId, unitId, quantity, batchNumber, serialNumbers, expiryDate } = applyScan(at >= 0 ? lines.at(at).getRawValue() : null, scan);
      const values = { itemId, unitId, quantity, batchNumber, expiryDate, serialNumbers: [...serialNumbers] };
      if (at >= 0) {
        lines.at(at).patchValue(values);
      } else {
        const blank = lines.controls.findIndex(isBlankTransferLine);
        if (blank >= 0) lines.setControl(blank, transferLineForm(values));
        else lines.push(transferLineForm(values));
      }
      lines.markAsDirty();
      this.feedback.set({ tone: 'success', id: ++this.scans, text: this.i18n.t('inventory.scan.added', { item: `${scan.itemCode} · ${this.i18n.name({ nameAr: scan.itemNameAr, nameEn: scan.itemNameEn })}`, quantity: quantity ?? 0 }) });
    } catch (failure) {
      this.feedback.set({ tone: 'error', id: ++this.scans, text: this.errors.describe(failure) });
    } finally {
      this.scanning.set(false);
    }
  }

  private async loadAvailability(warehouse: string): Promise<void> {
    if (!this.session.can('inv.stock.view', INVENTORY_MODULE)) return;
    const ids = [...new Set(this.form.controls.lines.controls.map((l) => l.controls.itemId.value))].filter((id): id is string => !!id && !this.asked.has(`${warehouse}:${id}`));
    if (!ids.length) return;
    for (const id of ids) this.asked.add(`${warehouse}:${id}`);
    const found = await Promise.all(ids.map((id) => this.api.availability(id, warehouse).then((a) => [id, a.availableNow ?? a.onHand - a.reserved] as const, () => null)));
    if (warehouse === this.fromId()) this.availability.update((map) => new Map([...map, ...found.filter((f) => f !== null)]));
  }

  // ---- Receipts ------------------------------------------------------------------------------

  protected receivedOf(receipt: InventoryTransferDto['receipts'][number]): number {
    return receipt.lines.reduce((sum, l) => sum + l.baseQuantity, 0);
  }

  protected shortOf(receipt: InventoryTransferDto['receipts'][number]): number {
    return receipt.lines.reduce((sum, l) => sum + l.shortBaseQuantity, 0);
  }

  protected async afterReceipt(): Promise<void> {
    await this.load();
    await this.aside()?.reload();
  }
}
