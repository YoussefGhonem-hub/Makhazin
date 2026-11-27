import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { FormArray, FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { InventoryApi } from '../../../core/api/api-inventory';
import type { TransferRequestDto, TransferRequestLineDto } from '../../../core/api/api-inventory.types';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SENSITIVE } from '../../../core/session/permission-keys';
import { ApprovalHistory } from '../../../shared/document/approval-history';
import { CustomFields } from '../../../shared/document/custom-fields';
import { DocumentActions } from '../../../shared/document/document-actions';
import { DocumentLinks } from '../../../shared/document/document-links';
import { DocumentPage } from '../../../shared/document/document-page';
import { DocumentTotals } from '../../../shared/document/document-totals';
import { LineEditor } from '../../../shared/lines/line-editor';
import type { LineColumn, LineItemEvent } from '../../../shared/lines/line-editor.types';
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
import { InvDocAside, InvDocBanner } from '../shared/doc-parts';
import { InvDocument, InvDocumentInfo } from '../shared/inv-document';
import { InvNames } from '../shared/inv-names';
import { ScanBox, ScanFeedback } from '../shared/scan-box';
import { applyScan, scanTarget } from '../shared/scan-lines';
import { fromBase } from '../shared/tracking';
import { CreateTransferDialog } from './create-transfer-dialog';
import { TransferLineForm, isBlankTransferLine, requestBodyLines, transferLineForm } from './transfer-lines';

/**
 * A transfer request (P10, SPEC §5.3): the warehouse that needs the goods asks another for them, through the approval rules. Posting
 * releases it (no stock moves); the supplying warehouse then makes one or more transfers from it, never more than is left of a line.
 */
@Component({
  selector: 'mk-inv-transfer-request-page',
  imports: [
    ReactiveFormsModule,
    TranslatePipe,
    DocumentPage,
    DocumentActions,
    DocumentLinks,
    DocumentTotals,
    ApprovalHistory,
    CustomFields,
    LineEditor,
    MK_PICKERS,
    SensitiveDirective,
    InvDocBanner,
    InvDocAside,
    ScanBox,
    CreateTransferDialog,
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
              @if (canTransfer()) {
                <button type="button" mkButton="filled" (click)="transferring.set(true)"><mk-icon name="truck" />{{ 'inventory.requests.makeTransfer' | t }}</button>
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
            @if (doc()?.origin === 'Replenishment') {
              <mk-badge tone="info">{{ 'inventory.requests.fromReplenishment' | t }}</mk-badge>
            }
            <mk-document-links [groups]="links()" />
          </ng-container>

          <form mkDocHeader class="header-form" [formGroup]="form" mkEnterNext (ngSubmit)="save()" novalidate>
            <mk-inv-doc-banner [conflict]="conflict()" (reload)="load()" />
            <mk-form-section [title]="'inventory.document.header' | t" [description]="'inventory.requests.hint' | t">
              <mk-field for="documentDate" [label]="'inventory.fields.date' | t" [control]="form.controls.documentDate" required>
                <mk-date-picker inputId="documentDate" formControlName="documentDate" [readonly]="!editable()" [clearable]="false" />
              </mk-field>
              <mk-field for="toWarehouseId" [label]="'inventory.requests.needs' | t" [control]="form.controls.toWarehouseId" required>
                @if (editable()) {
                  <mk-warehouse-picker inputId="toWarehouseId" formControlName="toWarehouseId" />
                } @else {
                  <span id="toWarehouseId" class="text">{{ names.warehouseName(form.controls.toWarehouseId.value) || '—' }}</span>
                }
              </mk-field>
              <mk-field for="fromWarehouseId" [label]="'inventory.requests.supplies' | t" [control]="form.controls.fromWarehouseId" required>
                @if (editable()) {
                  <mk-select inputId="fromWarehouseId" formControlName="fromWarehouseId" [options]="fromOptions()" filter [placeholder]="'pickers.warehouse.placeholder' | t" />
                } @else {
                  <span id="fromWarehouseId" class="text">{{ names.warehouseName(form.controls.fromWarehouseId.value) || '—' }}</span>
                }
              </mk-field>
              <mk-field for="neededBy" [label]="'inventory.requests.neededBy' | t" [control]="form.controls.neededBy">
                <mk-date-picker inputId="neededBy" formControlName="neededBy" [readonly]="!editable()" />
              </mk-field>
              <mk-field for="reason" [label]="'inventory.fields.reason' | t" [control]="form.controls.reason">
                <input mkInput id="reason" formControlName="reason" [readonly]="!editable()" dir="auto" />
              </mk-field>
              <mk-field for="reference" [label]="'inventory.fields.reference' | t" [control]="form.controls.reference">
                <input mkInput id="reference" formControlName="reference" [readonly]="!editable()" dir="auto" />
              </mk-field>
              <mk-field for="notes" class="wide" [label]="'inventory.fields.notes' | t" [control]="form.controls.notes">
                <textarea mkInput autosize id="notes" formControlName="notes" rows="2" [readonly]="!editable()" dir="auto"></textarea>
              </mk-field>
            </mk-form-section>
          </form>

          <div mkDocLines class="lines">
            @if (editable()) {
              <mk-inv-scan-box inputId="request-scan" [label]="'inventory.scan.addLine' | t" [feedback]="feedback()" [busy]="scanning()" (scanned)="onScan($event)" />
            }
            <mk-line-editor
              [lines]="form.controls.lines"
              [columns]="columns()"
              [newLine]="newLine"
              [context]="{ date: form.controls.documentDate.value }"
              [onItem]="fillItem"
              [serverErrors]="lineErrors()"
              [readonly]="!editable()"
              [isBlank]="isBlank"
            />
          </div>

          <ng-container *mkSensitive="SENSITIVE.viewCost; of: doc(); field: 'estimatedCost'">
            @if (doc(); as d) {
              @if (d.estimatedCost !== null && d.estimatedCost !== undefined) {
                <mk-document-totals mkDocTotals [currency]="currency()" [subtotal]="d.estimatedCost" [total]="d.estimatedCost" />
              }
            }
          </ng-container>

          <div mkDocBelow class="below">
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
          <mk-inv-create-transfer-dialog [(visible)]="transferring" [request]="d" (created)="openTransfer($event)" />
        }
      </ng-template>
    </mk-state-switcher>
  `,
  styles: `
    :host { display: block; }
    .skeleton { display: grid; gap: 16px; padding: 24px; }
    .header-form, .lines, .below { display: grid; gap: 16px; min-inline-size: 0; }
    .text { display: block; padding-block: 8px; font: var(--mk-body-l); }
  `,
})
export class TransferRequestPage extends InvDocument<TransferRequestDto> {
  private readonly api = inject(InventoryApi);
  private readonly branches = inject(BranchContext);
  protected readonly names = inject(InvNames);
  protected readonly aside = viewChild<InvDocAside>('side');
  private readonly fields = viewChild<CustomFields>('fields');

  protected readonly info: InvDocumentInfo = { type: 'inv.transferRequest', resource: INVENTORY.transferRequests, path: '/inventory/transfer-requests', newKey: 'inventory.requests.newTitle' };
  protected readonly module = INVENTORY_MODULE;
  protected readonly SENSITIVE = SENSITIVE;
  protected readonly isBlank = isBlankTransferLine;
  protected readonly newLine = () => transferLineForm();

  protected readonly form = inject(FormBuilder).nonNullable.group({
    documentDate: [todayIso(), Validators.required],
    toWarehouseId: [null as string | null, Validators.required],
    fromWarehouseId: [null as string | null, Validators.required],
    neededBy: [null as string | null],
    reason: ['', Validators.maxLength(500)],
    reference: ['', Validators.maxLength(100)],
    notes: ['', Validators.maxLength(2000)],
    lines: new FormArray<TransferLineForm>([transferLineForm()]),
  });
  protected readonly transferring = signal(false);
  protected readonly scanning = signal(false);
  protected readonly feedback = signal<ScanFeedback | null>(null);
  private readonly toId = signal<string | null>(null);
  private scans = 0;

  private readonly to = computed(() => this.names.warehouse(this.toId()));
  protected readonly currency = computed(() => this.branches.companies().find((c) => c.id === this.doc()?.companyId)?.baseCurrency ?? this.branches.company()?.baseCurrency ?? 'EGP');
  protected readonly fromOptions = computed(() =>
    this.names
      .transferWarehouses()
      .filter((w) => w.id !== this.toId() && (!this.to() || w.companyId === this.to()!.companyId))
      .map((w) => ({ value: w.id, label: this.i18n.name(w), hint: w.code })),
  );
  /** The supplying warehouse's people make the transfer, while something is left of the request. */
  protected readonly canTransfer = computed(() => {
    const d = this.doc();
    return !!d && d.status === 'Posted' && this.session.can('inv.transfers.create', INVENTORY_MODULE) && !!this.names.warehouse(d.fromWarehouseId) && d.lines.some((l) => l.remaining > 0);
  });

  private readonly dtoById = computed(() => new Map((this.doc()?.lines ?? []).map((l) => [l.id, l])));
  protected readonly columns = computed<LineColumn<TransferLineForm>[]>(() => {
    const inUnit = (line: TransferLineForm, pick: (dto: TransferRequestLineDto) => number) => {
      const dto = this.dtoById().get(line.controls.id.value ?? '');
      return dto ? fromBase(this.names.item(dto.itemId), dto.unitId, pick(dto)) : null;
    };
    const columns: LineColumn<TransferLineForm>[] = [
      { field: 'itemId', headerKey: 'lines.item', kind: 'item', width: '260px', mobile: 'main' },
      { field: 'unitId', headerKey: 'lines.unit', kind: 'unit', width: '120px' },
      { field: 'quantity', headerKey: 'lines.quantity', kind: 'quantity', width: '110px', min: 0, total: true },
    ];
    if (this.status() === 'Posted') {
      columns.push({ field: 'transferred', headerKey: 'inventory.requests.transferred', kind: 'computed', format: 'quantity', width: '110px', value: (l) => inUnit(l, (d) => d.transferred) });
      columns.push({ field: 'remaining', headerKey: 'inventory.requests.remaining', kind: 'computed', format: 'quantity', width: '110px', value: (l) => inUnit(l, (d) => d.remaining) });
    }
    columns.push({ field: 'description', headerKey: 'lines.description', kind: 'text' });
    return columns;
  });

  constructor() {
    super();
    void this.names.loadWarehouses();
    void this.names.loadTransferWarehouses();
    this.form.controls.toWarehouseId.valueChanges.subscribe((id) => this.toId.set(id));
    this.init();
    effect(() => {
      const list = this.names.warehouses().filter((w) => w.isActive && w.branchId === this.branches.branch()?.id);
      untracked(() => {
        if (this.isNew() && !this.form.controls.toWarehouseId.value && list.length === 1) {
          this.form.controls.toWarehouseId.setValue(list[0].id);
          this.settled();
        }
      });
    });
  }

  protected customFields() {
    return this.fields();
  }

  protected chatter() {
    return this.aside();
  }

  protected fetch(id: string) {
    return this.api.transferRequest(id);
  }

  protected startNew(): void {
    const mine = this.names.warehouses().filter((w) => w.isActive && w.branchId === this.branches.branch()?.id);
    this.form.setControl('lines', new FormArray<TransferLineForm>([transferLineForm()]));
    this.form.reset({ documentDate: todayIso(), toWarehouseId: mine.length === 1 ? mine[0].id : null, fromWarehouseId: null, neededBy: null, lines: [{}] });
  }

  protected async show(doc: TransferRequestDto): Promise<void> {
    await Promise.all([this.names.loadItems(doc.lines.map((l) => l.itemId)), this.names.loadWarehouses(), this.names.loadTransferWarehouses()]);
    this.form.setControl('lines', new FormArray<TransferLineForm>(doc.lines.map((l) => transferLineForm({ id: l.id, itemId: l.itemId, unitId: l.unitId, quantity: l.quantity, description: l.description ?? '' }))));
    const lines = this.form.controls.lines.getRawValue();
    this.form.reset({
      documentDate: doc.documentDate,
      toWarehouseId: doc.toWarehouseId,
      fromWarehouseId: doc.fromWarehouseId,
      neededBy: doc.neededBy,
      reason: doc.reason ?? '',
      reference: doc.reference ?? '',
      notes: doc.notes ?? '',
      lines,
    });
  }

  protected override check(): string | null {
    return this.form.controls.lines.controls.every(isBlankTransferLine) ? this.i18n.t('inventory.document.needLines') : null;
  }

  protected override async save(): Promise<boolean> {
    const lines = this.form.controls.lines;
    for (let i = lines.length - 1; i >= 0; i--) if (lines.length > 1 && isBlankTransferLine(lines.at(i))) lines.removeAt(i);
    return super.save();
  }

  protected store(current: TransferRequestDto | null) {
    const v = this.form.getRawValue();
    const body = {
      documentDate: v.documentDate,
      fromWarehouseId: v.fromWarehouseId ?? '',
      toWarehouseId: v.toWarehouseId ?? '',
      neededBy: v.neededBy,
      reason: v.reason.trim() || null,
      description: current?.description ?? null,
      reference: v.reference.trim() || null,
      notes: v.notes.trim() || null,
      lines: requestBodyLines(this.form.controls.lines.controls),
      rowVersion: current?.rowVersion ?? null,
    };
    return current ? this.api.updateTransferRequest(current.id, body) : this.api.createTransferRequest(body);
  }

  protected readonly fillItem = ({ line, item, scan }: LineItemEvent<TransferLineForm>): void => {
    this.names.remember(item);
    line.patchValue({ unitId: scan?.unitId ?? item.baseUnitId, quantity: scan?.quantity ?? line.controls.quantity.value ?? 1 });
  };

  protected async onScan(code: string): Promise<void> {
    this.scanning.set(true);
    try {
      const scan = await this.api.scan(code);
      await this.names.loadItems([scan.itemId]);
      // A request names items, never batches or serials.
      const plain = { ...scan, batchNumber: null, serialNumber: null };
      const lines = this.form.controls.lines;
      const at = scanTarget(lines.controls.map((l) => l.getRawValue()), plain);
      const { itemId, unitId, quantity } = applyScan(at >= 0 ? lines.at(at).getRawValue() : null, plain);
      if (at >= 0) lines.at(at).patchValue({ quantity });
      else {
        const blank = lines.controls.findIndex(isBlankTransferLine);
        const line = transferLineForm({ itemId, unitId, quantity });
        if (blank >= 0) lines.setControl(blank, line);
        else lines.push(line);
      }
      lines.markAsDirty();
      this.feedback.set({ tone: 'success', id: ++this.scans, text: this.i18n.t('inventory.scan.added', { item: `${scan.itemCode} · ${this.i18n.name({ nameAr: scan.itemNameAr, nameEn: scan.itemNameEn })}`, quantity: quantity ?? 0 }) });
    } catch (failure) {
      this.feedback.set({ tone: 'error', id: ++this.scans, text: this.errors.describe(failure) });
    } finally {
      this.scanning.set(false);
    }
  }

  protected openTransfer(id: string): void {
    void this.router.navigate(['/inventory/transfers', id]);
  }
}
