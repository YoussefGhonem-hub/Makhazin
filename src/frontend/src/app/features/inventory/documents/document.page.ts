import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { FormArray, FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { InventoryApi } from '../../../core/api/api-inventory';
import type { InventoryDocumentDto, SaveDocumentRequest } from '../../../core/api/api-inventory.types';
import { currencyDecimals } from '../../../core/i18n/format';
import { QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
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
import { SensitiveDirective, SensitiveFields } from '../../../shared/security/sensitive';
import { MkButton } from '../../../shared/ui/button';
import { todayIso } from '../../../shared/ui/calendar';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkRadioGroup } from '../../../shared/ui/radio';
import { SaveBar } from '../../../shared/ui/save-bar';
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
import { TrackingValue, toBase } from '../shared/tracking';
import { DocLineForm, DocumentKind, docColumns, docLineForm, docLinesBody, docTrackingProblem, firstTrackingProblem, isBlankDocLine, lineCost, lineFromDto, trackingOf } from './document-lines';

const INFO: Record<DocumentKind, InvDocumentInfo> = {
  openings: { type: 'inv.opening', resource: INVENTORY.opening, path: '/inventory/openings', newKey: 'inventory.openings.newTitle' },
  scraps: { type: 'inv.scrap', resource: INVENTORY.scrap, path: '/inventory/scraps', newKey: 'inventory.scraps.newTitle' },
  'internal-issues': { type: 'inv.internalIssue', resource: INVENTORY.internalIssue, path: '/inventory/internal-issues', newKey: 'inventory.issues.newTitle' },
};

/**
 * The manual stock documents (P9, SPEC §5.3) on one page: opening stock (with its cost), scrap and damage (a write-off, or a move to the
 * Damaged location) and internal issue or samples (to a cost center). Lines carry their batch, dates and serials; items come in by search,
 * by typing a code, or by scanning into the box above the lines (a QR label brings its batch or serial).
 */
@Component({
  selector: 'mk-inv-document-page',
  imports: [
    ReactiveFormsModule,
    TranslatePipe,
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
    EnterNext,
    FormSection,
    Field,
    MkInput,
    MkRadioGroup,
    MkDatePicker,
    MkButton,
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
            <mk-document-links [groups]="links()" />
          </ng-container>

          <form mkDocHeader class="header-form" [formGroup]="form" mkEnterNext (ngSubmit)="save()" novalidate>
            <mk-inv-doc-banner [conflict]="conflict()" [reason]="doc()?.cancellationReason ?? null" (reload)="load()" />
            <mk-form-section [title]="'inventory.document.header' | t" [description]="hint() | t">
              <mk-field for="documentDate" [label]="'inventory.fields.date' | t" [control]="form.controls.documentDate" required>
                <mk-date-picker inputId="documentDate" formControlName="documentDate" [readonly]="!editable()" [clearable]="false" />
              </mk-field>
              <mk-field for="warehouseId" [label]="'inventory.fields.warehouse' | t" [control]="form.controls.warehouseId" required>
                <mk-warehouse-picker inputId="warehouseId" formControlName="warehouseId" [readonly]="!editable()" (picked)="onWarehouse($event?.id ?? null)" />
              </mk-field>
              @switch (kind()) {
                @case ('scraps') {
                  <mk-field for="scrapMode" [label]="'inventory.scraps.mode' | t" [hint]="(form.controls.scrapMode.value === 'MoveToDamaged' ? 'inventory.scraps.moveHint' : 'inventory.scraps.writeOffHint') | t">
                    <mk-radio-group inputId="scrapMode" formControlName="scrapMode" appearance="segmented" [options]="scrapModes()" [ariaLabel]="'inventory.scraps.mode' | t" />
                  </mk-field>
                  <mk-field for="reason" [label]="'inventory.fields.reason' | t" [control]="form.controls.reason" required>
                    <input mkInput id="reason" formControlName="reason" [readonly]="!editable()" dir="auto" />
                  </mk-field>
                }
                @case ('internal-issues') {
                  <mk-field for="issueKind" [label]="'inventory.issues.kind' | t">
                    <mk-radio-group inputId="issueKind" formControlName="issueKind" appearance="segmented" [options]="issueKinds()" [ariaLabel]="'inventory.issues.kind' | t" />
                  </mk-field>
                  <mk-field for="costCenterId" [label]="'lines.costCenter' | t" [hint]="editable() ? ('inventory.issues.costCenterHint' | t) : null" [control]="form.controls.costCenterId">
                    <mk-dimension-picker inputId="costCenterId" formControlName="costCenterId" kind="CostCenter" [companyId]="companyId()" [readonly]="!editable()" />
                  </mk-field>
                  <mk-field for="projectId" [label]="'inventory.fields.project' | t" [control]="form.controls.projectId">
                    <mk-dimension-picker inputId="projectId" formControlName="projectId" kind="Project" [companyId]="companyId()" [readonly]="!editable()" />
                  </mk-field>
                  <mk-field for="expenseAccountId" [label]="'inventory.fields.expenseAccount' | t" [hint]="editable() ? ('inventory.issues.accountHint' | t) : null" [control]="form.controls.expenseAccountId">
                    <mk-account-picker inputId="expenseAccountId" formControlName="expenseAccountId" noControl [companyId]="companyId()" [readonly]="!editable()" />
                  </mk-field>
                  <mk-field for="recipientName" [label]="'inventory.issues.recipient' | t" [control]="form.controls.recipientName">
                    <input mkInput id="recipientName" formControlName="recipientName" [readonly]="!editable()" dir="auto" />
                  </mk-field>
                }
              }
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
              <mk-inv-scan-box inputId="doc-scan" [label]="'inventory.scan.addLine' | t" [feedback]="feedback()" [busy]="scanning()" (scanned)="onScan($event)" />
            }
            <mk-line-editor
              [lines]="form.controls.lines"
              [columns]="columns()"
              [newLine]="newLine"
              [context]="{ companyId: companyId(), currency: currency(), date: form.controls.documentDate.value }"
              [onItem]="fillItem"
              [serverErrors]="lineErrors()"
              [readonly]="!editable()"
              [records]="doc()?.lines ?? null"
              [isBlank]="isBlank"
            >
              <ng-template mkLineCell="locationId" let-line let-readonly="readonly">
                <mk-location-picker [formControl]="$any(line).controls.locationId" [warehouseId]="form.controls.warehouseId.value" [companyId]="companyId()" [kinds]="locationKinds()" [readonly]="readonly" />
              </ng-template>
              <ng-template mkLineCell="tracking" let-line let-index="index">
                <mk-inv-tracking-cell
                  [item]="names.item($any(line).controls.itemId.value)"
                  [value]="trackingOf($any(line))"
                  [baseQuantity]="baseQuantity($any(line))"
                  [problem]="$any(line).touched || $any(line).dirty ? problemOf($any(line)) : null"
                  [index]="index"
                  [date]="form.controls.documentDate.value"
                  [readonly]="!editable()"
                  (opened)="openTracking($any(line))"
                />
              </ng-template>
            </mk-line-editor>
          </div>

          <ng-container *mkSensitive="SENSITIVE.viewCost; of: doc(); field: 'totalCost'">
            @if (costTotal() !== null) {
              <mk-document-totals mkDocTotals [currency]="currency()" [subtotal]="costTotal()!" [total]="costTotal()!" />
            }
          </ng-container>

          <div mkDocBelow class="below">
            @if (kind() === 'scraps' && editable()) {
              <p class="note"><mk-icon name="info-circle" [size]="18" />{{ 'inventory.scraps.approvalHint' | t }}</p>
            }
            @if (doc(); as d) {
              @if (!editable() && !showsCost()) {
                <p class="note"><mk-icon name="boxes" [size]="18" />{{ 'inventory.document.totalQuantity' | t }} <bdi dir="ltr" class="mk-num">{{ d.totalQuantity | mkQty }}</bdi></p>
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
          [direction]="kind() === 'openings' ? 'in' : 'out'"
          [warehouseId]="form.controls.warehouseId.value"
          [locationId]="trackedLine()?.controls?.locationId?.value ?? null"
          [baseQuantity]="trackedLine() ? baseQuantity(trackedLine()!) : 0"
          [date]="form.controls.documentDate.value"
          [value]="trackedLine() ? trackingOf(trackedLine()!) : noTracking"
          [allowExpired]="kind() === 'scraps'"
          (saved)="applyTracking($event)"
        />
        @if (doc(); as d) {
          <mk-inv-label-dialog [(visible)]="labelling" [sourceType]="info.type" [sourceId]="d.id" [number]="number()" [branchId]="d.branchId" />
        }
      </ng-template>
    </mk-state-switcher>
  `,
  styles: `
    :host { display: block; }
    .skeleton { display: grid; gap: 16px; padding: 24px; }
    .header-form, .lines, .below { display: grid; gap: 16px; min-inline-size: 0; }
    .note { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
  `,
})
export class InventoryDocumentPage extends InvDocument<InventoryDocumentDto> {
  private readonly api = inject(InventoryApi);
  private readonly branches = inject(BranchContext);
  private readonly sensitive = inject(SensitiveFields);
  protected readonly names = inject(InvNames);
  protected readonly aside = viewChild<InvDocAside>('side');
  private readonly fields = viewChild<CustomFields>('fields');

  /** The route's document kind (`openings`, `scraps`, `internal-issues`). */
  readonly kind = input.required<DocumentKind>();
  protected get info(): InvDocumentInfo {
    return INFO[this.kind()];
  }

  protected readonly module = INVENTORY_MODULE;
  protected readonly SENSITIVE = SENSITIVE;
  protected readonly noTracking: TrackingValue = { batchNumber: null, productionDate: null, expiryDate: null, serialNumbers: [] };
  protected readonly trackingOf = trackingOf;
  protected readonly isBlank = isBlankDocLine;
  protected readonly newLine = () => docLineForm();

  protected readonly form = inject(FormBuilder).nonNullable.group({
    documentDate: [todayIso(), Validators.required],
    warehouseId: [null as string | null, Validators.required],
    scrapMode: ['WriteOff' as 'WriteOff' | 'MoveToDamaged'],
    reason: ['', Validators.maxLength(500)],
    issueKind: ['InternalUse' as 'InternalUse' | 'Samples'],
    costCenterId: [null as string | null],
    projectId: [null as string | null],
    expenseAccountId: [null as string | null],
    recipientName: ['', Validators.maxLength(200)],
    reference: ['', Validators.maxLength(100)],
    description: ['', Validators.maxLength(500)],
    notes: ['', Validators.maxLength(2000)],
    lines: new FormArray<DocLineForm>([docLineForm()]),
  });

  protected readonly warehouseId = signal<string | null>(null);
  protected readonly tracking = signal(false);
  protected readonly trackedLine = signal<DocLineForm | null>(null);
  protected readonly labelling = signal(false);
  protected readonly scanning = signal(false);
  protected readonly feedback = signal<ScanFeedback | null>(null);
  private readonly availability = signal<ReadonlyMap<string, number>>(new Map());
  private scans = 0;
  private readonly asked = new Set<string>();

  protected readonly warehouse = computed(() => this.names.warehouse(this.warehouseId()));
  protected readonly companyId = computed(() => this.doc()?.companyId ?? this.warehouse()?.companyId ?? this.branches.company()?.id ?? null);
  protected readonly currency = computed(() => this.doc()?.currencyCode ?? this.branches.companies().find((c) => c.id === this.companyId())?.baseCurrency ?? 'EGP');
  protected readonly showsCost = computed(() => this.sensitive.shown(SENSITIVE.viewCost, 'totalCost', this.doc()));
  protected readonly locationKinds = computed(() => (this.kind() === 'openings' ? (['Default', 'Bin', 'SalesRepCustody'] as const) : (['Default', 'Bin', 'Damaged', 'SalesRepCustody'] as const)));
  protected readonly canLabel = computed(() => this.kind() === 'openings' && this.status() === 'Posted' && this.session.can('inv.labels.print', INVENTORY_MODULE));
  protected readonly hint = computed(() => `inventory.${this.kind() === 'internal-issues' ? 'issues' : this.kind()}.hint`);

  private readonly lineCosts = computed(() => new Map((this.doc()?.lines ?? []).map((l) => [l.id, l.costAmount ?? null])));
  protected readonly columns = computed(() =>
    docColumns({
      kind: this.kind(),
      bins: this.warehouse()?.usesBins ?? false,
      editable: this.editable(),
      decimals: currencyDecimals(this.currency()),
      itemOf: (id) => this.names.item(id),
      available: (id) => (id ? (this.availability().get(id) ?? null) : null),
      costOf: (id) => (id ? (this.lineCosts().get(id) ?? null) : null),
    }),
  );
  /** The document's cost: the opening being typed, else what the posting took. */
  protected readonly costTotal = computed<number | null>(() => {
    this.tick();
    if (!this.showsCost()) return null;
    if (this.kind() === 'openings' && this.editable()) {
      const decimals = currencyDecimals(this.currency());
      return this.form.controls.lines.controls.reduce((sum, l) => sum + lineCost(l, decimals), 0);
    }
    return this.status() === 'Draft' ? null : (this.doc()?.totalCost ?? null);
  });

  protected readonly scrapModes = computed(() => (['WriteOff', 'MoveToDamaged'] as const).map((value) => ({ value, label: this.i18n.t(`inventory.scraps.modes.${value}`) })));
  protected readonly issueKinds = computed(() => (['InternalUse', 'Samples'] as const).map((value) => ({ value, label: this.i18n.t(`inventory.issues.kinds.${value}`) })));

  constructor() {
    super();
    void this.names.loadWarehouses();
    this.form.controls.warehouseId.valueChanges.subscribe((id) => this.warehouseId.set(id));
    this.init();
    // A new document starts in the branch's warehouse, when it has only one.
    effect(() => {
      const list = this.names.warehouses().filter((w) => w.isActive && w.branchId === this.branches.branch()?.id);
      untracked(() => {
        if (this.isNew() && !this.form.controls.warehouseId.value && list.length === 1) {
          this.form.controls.warehouseId.setValue(list[0].id);
          this.settled();
        }
      });
    });
    // What is available of the items issued (a draft only).
    effect(() => {
      this.tick();
      const warehouse = this.warehouseId();
      if (!warehouse || !this.editable() || this.kind() === 'openings') return;
      untracked(() => void this.loadAvailability(warehouse));
    });
  }

  protected customFields() {
    return this.fields();
  }

  protected chatter() {
    return this.aside();
  }

  protected fetch(id: string) {
    return this.api.document(this.kind(), id);
  }

  protected startNew(): void {
    const mine = this.names.warehouses().filter((w) => w.isActive && w.branchId === this.branches.branch()?.id);
    this.form.setControl('lines', new FormArray<DocLineForm>([docLineForm()]));
    this.form.reset({ documentDate: todayIso(), warehouseId: mine.length === 1 ? mine[0].id : null, scrapMode: 'WriteOff', issueKind: 'InternalUse', lines: [{}] });
  }

  protected async show(doc: InventoryDocumentDto): Promise<void> {
    await Promise.all([this.names.loadItems(doc.lines.map((l) => l.itemId)), this.names.loadWarehouses()]);
    this.form.setControl('lines', new FormArray<DocLineForm>(doc.lines.map(lineFromDto)));
    const lines = this.form.controls.lines.getRawValue();
    this.form.reset({
      documentDate: doc.documentDate,
      warehouseId: doc.warehouseId,
      scrapMode: doc.scrapMode ?? 'WriteOff',
      reason: doc.reason ?? '',
      issueKind: doc.issueKind ?? 'InternalUse',
      costCenterId: doc.costCenterId,
      projectId: doc.projectId,
      expenseAccountId: doc.expenseAccountId,
      recipientName: doc.recipientName ?? '',
      reference: doc.reference ?? '',
      description: doc.description ?? '',
      notes: doc.notes ?? '',
      lines,
    });
  }

  protected override check(): string | null {
    const lines = this.form.controls.lines.controls;
    if (lines.every(isBlankDocLine)) return this.i18n.t('inventory.document.needLines');
    const at = firstTrackingProblem(lines, this.kind(), (id) => this.names.item(id));
    if (at >= 0) {
      const problem = docTrackingProblem(lines[at], this.kind(), this.names.item(lines[at].controls.itemId.value));
      return this.i18n.t('inventory.document.lineProblem', { n: at + 1, problem: this.i18n.t(`inventory.tracking.problems.${problem}`) });
    }
    if (this.kind() === 'scraps' && !this.form.controls.reason.value.trim()) {
      this.form.controls.reason.setErrors({ required: true });
      return this.i18n.t('errors.VALIDATION_FAILED');
    }
    if (this.kind() === 'internal-issues' && !this.form.controls.costCenterId.value && lines.some((l) => !isBlankDocLine(l) && !l.controls.costCenterId.value)) {
      this.form.controls.costCenterId.setErrors({ required: true });
      return this.i18n.t('inventory.issues.needCostCenter');
    }
    return null;
  }

  protected store(current: InventoryDocumentDto | null) {
    // Blank lines never block a save: they are dropped, so they are not validated either.
    const body = this.body(current);
    return current ? this.api.updateDocument(this.kind(), current.id, body) : this.api.createDocument(this.kind(), body);
  }

  protected override async save(): Promise<boolean> {
    const lines = this.form.controls.lines;
    if (lines.length > 1) {
      for (let i = lines.length - 1; i >= 0; i--) if (isBlankDocLine(lines.at(i)) && lines.length > 1) lines.removeAt(i);
    }
    return super.save();
  }

  private body(current: InventoryDocumentDto | null): SaveDocumentRequest {
    const v = this.form.getRawValue();
    const scrap = this.kind() === 'scraps';
    const issue = this.kind() === 'internal-issues';
    return {
      documentDate: v.documentDate,
      warehouseId: v.warehouseId ?? '',
      lines: docLinesBody(this.form.controls.lines.controls, this.kind(), this.sensitive.can(SENSITIVE.viewCost)),
      description: v.description.trim() || null,
      reference: v.reference.trim() || null,
      notes: v.notes.trim() || null,
      reason: scrap ? v.reason.trim() || null : null,
      scrapMode: scrap ? v.scrapMode : null,
      issueKind: issue ? v.issueKind : null,
      costCenterId: issue ? v.costCenterId : null,
      expenseAccountId: issue ? v.expenseAccountId : null,
      projectId: issue ? v.projectId : null,
      recipientName: issue ? v.recipientName.trim() || null : null,
      rowVersion: current?.rowVersion ?? null,
    };
  }

  // ---- Lines ---------------------------------------------------------------------------------

  protected onWarehouse(id: string | null): void {
    // A location belongs to its warehouse.
    if (!id) return;
    for (const line of this.form.controls.lines.controls) line.controls.locationId.setValue(null);
    this.availability.set(new Map());
    this.asked.clear();
  }

  protected readonly fillItem = ({ line, item, scan }: LineItemEvent<DocLineForm>): void => {
    this.names.remember(item);
    line.patchValue({ unitId: scan?.unitId ?? item.baseUnitId, quantity: scan?.quantity ?? line.controls.quantity.value ?? 1, batchNumber: null, productionDate: null, expiryDate: null, serialNumbers: [] });
  };

  protected baseQuantity(line: DocLineForm): number {
    const v = line.getRawValue();
    return toBase(this.names.item(v.itemId), v.unitId, v.quantity);
  }

  protected problemOf(line: DocLineForm) {
    return docTrackingProblem(line, this.kind(), this.names.item(line.controls.itemId.value));
  }

  protected openTracking(line: DocLineForm): void {
    this.trackedLine.set(line);
    this.tracking.set(true);
  }

  protected applyTracking(value: TrackingValue): void {
    const line = this.trackedLine();
    if (!line) return;
    line.patchValue(value);
    if (value.serialNumbers.length && this.names.item(line.controls.itemId.value)?.tracking === 'Serial' && !line.controls.quantity.value) {
      line.controls.quantity.setValue(value.serialNumbers.length);
    }
    line.markAsDirty();
  }

  /** A code scanned above the lines: the line of its item takes it, or a new one. */
  protected async onScan(code: string): Promise<void> {
    this.scanning.set(true);
    try {
      const scan = await this.api.scan(code, null, this.form.controls.warehouseId.value);
      await this.names.loadItems([scan.itemId]);
      const lines = this.form.controls.lines;
      const at = scanTarget(lines.controls.map((l) => l.getRawValue()), scan);
      const values = applyScan(at >= 0 ? lines.at(at).getRawValue() : null, scan);
      if (at >= 0) {
        const line = lines.at(at);
        line.patchValue({ ...values, serialNumbers: [...values.serialNumbers], expiryDate: values.expiryDate ?? line.controls.expiryDate.value, productionDate: values.productionDate ?? line.controls.productionDate.value });
        line.markAsDirty();
      } else {
        const line = docLineForm({ ...values, serialNumbers: [...values.serialNumbers] });
        line.markAsDirty();
        const blank = lines.controls.findIndex(isBlankDocLine);
        if (blank >= 0) lines.setControl(blank, line);
        else lines.push(line);
      }
      lines.markAsDirty();
      this.feedback.set({ tone: 'success', id: ++this.scans, text: this.i18n.t('inventory.scan.added', { item: `${scan.itemCode} · ${this.i18n.name({ nameAr: scan.itemNameAr, nameEn: scan.itemNameEn })}`, quantity: values.quantity ?? 0 }) });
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
    // Marked at once, so the same item is not asked twice while it loads.
    for (const id of ids) this.asked.add(`${warehouse}:${id}`);
    const found = await Promise.all(ids.map((id) => this.api.availability(id, warehouse).then((a) => [id, a.availableNow ?? a.onHand - a.reserved] as const, () => null)));
    if (warehouse === this.warehouseId()) this.availability.update((map) => new Map([...map, ...found.filter((f) => f !== null)]));
  }
}
