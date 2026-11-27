import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { FormArray, FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { DocumentsApi } from '../../../core/api/api-documents';
import { isApiError } from '../../../core/api/api-error';
import { SalesApi } from '../../../core/api/api-sales';
import type { SalesDocumentDto, SalesReturnDto } from '../../../core/api/api-sales.types';
import type { LinkGroupDto } from '../../../core/api/api-types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { roundTo } from '../../../core/i18n/format';
import { I18n } from '../../../core/i18n/i18n.service';
import { MoneyPipe, QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { PageService } from '../../../core/layout/page.service';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SENSITIVE } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { Attachments } from '../../../shared/document/attachments';
import { Chatter } from '../../../shared/document/chatter';
import { CustomFields } from '../../../shared/document/custom-fields';
import { DocumentActions } from '../../../shared/document/document-actions';
import { DocumentLinks } from '../../../shared/document/document-links';
import { DocumentPage } from '../../../shared/document/document-page';
import { displayNumber } from '../../../shared/document/lifecycle';
import { WarehousePicker } from '../../../shared/pickers/pickers';
import { SensitiveDirective } from '../../../shared/security/sensitive';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { Field } from '../../../shared/ui/form/field';
import { FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { SaveBar } from '../../../shared/ui/save-bar';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, type ViewState } from '../../../shared/ui/state-switcher';
import type { SubmitStatus } from '../../../shared/ui/submit-button';
import { MkSwitch } from '../../../shared/ui/switch';
import { dirtyCounter } from '../../../shared/util/loadable';
import { SALES_LINKS, SALES_MODULE, SALES_TYPES } from '../sales.access';
import { SalesJournal } from '../shared/sales-journal';
import { SalesNames } from '../shared/sales-names';

type ReturnLineForm = FormGroup<{
  id: FormControl<string | null>;
  invoiceLineId: FormControl<string>;
  itemId: FormControl<string>;
  unitId: FormControl<string | null>;
  quantity: FormControl<number | null>;
  batchNumber: FormControl<string>;
  serials: FormControl<string>;
}>;

/**
 * A sales return (`/sales/returns/:id`, ADR 0014 §10): copied from a posted invoice, never more than invoiced − returned of a line. Goods come
 * back at the cost they left at. Straight back to stock, posting it receives them at once; through inspection (the option on the draft,
 * the company's default), they go to the warehouse's inspection flow — receive → quality (accepted or rejected; rejects to Damaged) → put
 * away — whose completion posts the return. Posting makes the credit note draft at the invoice's net prices.
 */
@Component({
  selector: 'mk-sales-return-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslatePipe,
    QuantityPipe,
    MoneyPipe,
    DocumentPage,
    DocumentActions,
    DocumentLinks,
    Attachments,
    Chatter,
    CustomFields,
    FormSection,
    Field,
    MkInput,
    MkNumberInput,
    MkDatePicker,
    MkSwitch,
    MkButton,
    Badge,
    Icon,
    WarehousePicker,
    SensitiveDirective,
    SalesJournal,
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
        @if (doc(); as d) {
          <mk-document-page [number]="number()" [status]="d.status" [approval]="false">
            <ng-container mkDocActions>
              @if (canStartFlow()) {
                <button type="button" mkButton="filled" [loading]="busy()" (click)="startFlow()"><mk-icon name="clipboard-check" />{{ 'sales.returns.toInspectionFlow' | t }}</button>
              }
              <mk-document-actions
                [typeKey]="type"
                [documentId]="d.id"
                [status]="d.status"
                [number]="number()"
                resource="sa.returns"
                [module]="MODULE"
                [supportsApproval]="false"
                [supportsPosting]="!value().toInspection"
                [supportsCancellation]="true"
                [beforeAction]="saveFirst"
                (changed)="afterLifecycle()"
                (deleted)="leave()"
                (activity)="chatter()?.reload()"
              />
            </ng-container>

            <ng-container mkSmartButtons>
              @if (d.reversalOfId) {
                <span class="note"><mk-icon name="undo" [size]="16" />{{ 'sales.doc.isReversal' | t }}</span>
              }
              @if (d.toInspection) {
                <mk-badge tone="info"><mk-icon name="clipboard-check" [size]="14" />{{ 'sales.returns.throughInspection' | t }}</mk-badge>
              }
              @if (d.creditNoteId) {
                <a class="smart" [routerLink]="['/sales/credit-notes', d.creditNoteId]"><mk-icon name="receipt-text" [size]="16" />{{ 'sales.returns.creditNote' | t }}</a>
              }
              <mk-document-links [groups]="links()" />
            </ng-container>

            <form mkDocHeader class="header-form" [formGroup]="form" (ngSubmit)="save()" novalidate>
              @if (conflict()) {
                <div class="banner" role="alert">
                  <mk-icon name="exclamation-triangle" [size]="18" /><span>{{ 'errors.CONCURRENCY_CONFLICT' | t }}</span>
                  <button type="button" mkButton="text" size="sm" (click)="load()">{{ 'common.reload' | t }}</button>
                </div>
              }
              @if (d.flowId && d.status === 'Draft') {
                <div class="banner info" role="status">
                  <mk-icon name="warehouse" [size]="18" /><span>{{ 'sales.returns.inInspection' | t }}</span>
                  @if (canSeeFlow()) {
                    <a mkButton="text" size="sm" [routerLink]="[flowUrl, d.flowId]">{{ 'sales.delivery.openFlow' | t }}</a>
                  }
                </div>
              }
              <mk-form-section [title]="'sales.doc.header' | t">
                <mk-field for="documentDate" [label]="'sales.doc.date' | t" [control]="form.controls.documentDate" required>
                  <mk-date-picker inputId="documentDate" formControlName="documentDate" [readonly]="!editable()" [clearable]="false" />
                </mk-field>
                <div class="fact"><span class="label">{{ 'sales.doc.customer' | t }}</span><span>{{ names.customer(d.customerId) }}</span></div>
                <mk-field for="warehouseId" [label]="'sales.doc.warehouse' | t" [control]="form.controls.warehouseId">
                  <mk-warehouse-picker inputId="warehouseId" formControlName="warehouseId" [companyId]="d.companyId" [branchId]="d.branchId" [readonly]="!editable()" />
                </mk-field>
                <mk-field for="reason" [label]="'sales.returns.reason' | t" [control]="form.controls.reason">
                  <input mkInput id="reason" formControlName="reason" [readonly]="!editable()" dir="auto" />
                </mk-field>
                <div class="wide inspection">
                  <mk-switch formControlName="toInspection" [label]="'sales.returns.toInspection' | t" />
                  <p class="hint">{{ 'sales.returns.inspectionHint' | t }}</p>
                </div>
                <mk-field for="notes" class="wide" [label]="'sales.doc.notes' | t" [control]="form.controls.notes">
                  <textarea mkInput autosize id="notes" formControlName="notes" rows="2" [readonly]="!editable()" dir="auto"></textarea>
                </mk-field>
              </mk-form-section>
            </form>

            <section mkDocLines class="lines mk-panel" [attr.aria-label]="'sales.lines.title' | t">
              <header class="lines-head"><h2>{{ 'sales.lines.title' | t }}</h2></header>
              <div class="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">#</th>
                      <th scope="col">{{ 'lines.item' | t }}</th>
                      <th scope="col" class="num">{{ 'sales.returns.returnable' | t }}</th>
                      <th scope="col" class="num">{{ 'lines.quantity' | t }}</th>
                      <th scope="col">{{ 'lines.unit' | t }}</th>
                      <th scope="col">{{ 'sales.delivery.batch' | t }}</th>
                      <th scope="col">{{ 'sales.delivery.serials' | t }}</th>
                      @if (d.status === 'Posted' && d.toInspection) {
                        <th scope="col" class="num">{{ 'sales.returns.rejected' | t }}</th>
                      }
                      @if (costed().length) {
                        <th scope="col" class="num" *mkSensitive="SENSITIVE.viewCost; of: costed(); field: 'costBase'">{{ 'sales.lines.cost' | t }}</th>
                      }
                    </tr>
                  </thead>
                  <tbody>
                    @for (row of form.controls.lines.controls; track row.controls.invoiceLineId.value; let i = $index) {
                      <tr [formGroup]="row">
                        <td class="no"><bdi dir="ltr">{{ i + 1 }}</bdi></td>
                        <td class="item">{{ names.itemName(row.controls.itemId.value, d.lines[i]?.description ?? null) }}</td>
                        <td class="num">
                          @let left = returnable(row.controls.invoiceLineId.value);
                          @if (left !== null) {
                            <bdi dir="ltr">{{ left | mkQty }}</bdi>
                          } @else {
                            —
                          }
                        </td>
                        <td class="num qty">
                          @if (editable()) {
                            <mk-number-input formControlName="quantity" [min]="0" [fractionDigits]="6" [ariaLabel]="('lines.quantity' | t) + ' ' + (i + 1)" />
                          } @else {
                            <bdi dir="ltr">{{ row.controls.quantity.value | mkQty }}</bdi>
                          }
                        </td>
                        <td>{{ names.unitCode(row.controls.itemId.value, row.controls.unitId.value) }}</td>
                        <td class="text">
                          @if (editable()) {
                            <input mkInput formControlName="batchNumber" [attr.aria-label]="('sales.delivery.batch' | t) + ' ' + (i + 1)" dir="ltr" />
                          } @else {
                            <bdi dir="ltr">{{ row.controls.batchNumber.value || '—' }}</bdi>
                          }
                        </td>
                        <td class="text">
                          @if (editable()) {
                            <input mkInput formControlName="serials" [attr.aria-label]="('sales.delivery.serials' | t) + ' ' + (i + 1)" dir="ltr" />
                          } @else {
                            <bdi dir="ltr">{{ row.controls.serials.value || '—' }}</bdi>
                          }
                        </td>
                        @if (d.status === 'Posted' && d.toInspection) {
                          <td class="num"><bdi dir="ltr">{{ d.lines[i]?.rejectedBaseQuantity ?? 0 | mkQty }}</bdi></td>
                        }
                        @if (costed().length) {
                          <td class="num" *mkSensitive="SENSITIVE.viewCost; of: costed(); field: 'costBase'"><bdi dir="ltr" class="mk-num">{{ d.lines[i]?.costBase ?? 0 | mkMoney: baseCurrency() }}</bdi></td>
                        }
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            </section>

            <div mkDocBelow class="below">
              <mk-sales-journal [typeKey]="type" [documentId]="d.id" [status]="d.status" [currency]="baseCurrency()" />
              <mk-custom-fields #customFields [entityType]="type" [entityId]="d.id" [readonly]="!editable()" />
            </div>

            <div mkChatter class="aside">
              <mk-attachments [entityType]="type" [entityId]="d.id" [readonly]="d.status === 'Cancelled'" (changed)="chatter()?.reload()" />
              <mk-chatter #timeline [entityType]="type" [entityId]="d.id" />
            </div>
          </mk-document-page>

          <mk-save-bar
            [visible]="editable() && (dirty.count() > 0 || linesDirty() || saveStatus() !== 'idle')"
            [dirty]="dirty.count() + (linesDirty() ? 1 : 0)"
            [status]="saveStatus()"
            [error]="saveError()"
            [failures]="failures()"
            (save)="save()"
            (discard)="discard()"
          />
        }
      </ng-template>
    </mk-state-switcher>
  `,
  styleUrl: '../deliveries/deliveries.scss',
  styles: `
    .inspection { display: grid; gap: 4px; }
    .hint { margin: 0; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .smart { display: inline-flex; align-items: center; gap: 6px; min-block-size: 32px; padding: 4px 12px; border-radius: 999px; border: 1px solid var(--mk-outline-variant); color: var(--mk-on-surface); font: var(--mk-label-l); text-decoration: none; }
    .smart:hover { background: var(--mk-hover-layer); }
  `,
})
export class ReturnPage {
  private readonly api = inject(SalesApi);
  private readonly documents = inject(DocumentsApi);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  protected readonly names = inject(SalesNames);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly router = inject(Router);
  private readonly page = inject(PageService);
  protected readonly chatter = viewChild<Chatter>('timeline');
  private readonly customFields = viewChild<CustomFields>('customFields');

  readonly id = input<string | null>(null);

  protected readonly MODULE = SALES_MODULE;
  protected readonly SENSITIVE = SENSITIVE;
  protected readonly type = SALES_TYPES.return;
  protected readonly flowUrl = SALES_LINKS.flow;
  protected readonly doc = signal<SalesReturnDto | null>(null);
  private readonly invoice = signal<SalesDocumentDto | null>(null);
  protected readonly links = signal<LinkGroupDto[]>([]);
  protected readonly loadError = signal<string | null>(null);
  protected readonly conflict = signal(false);
  protected readonly saveStatus = signal<SubmitStatus>('idle');
  protected readonly saveError = signal<string | null>(null);
  protected readonly failures = signal(0);
  protected readonly busy = signal(false);
  protected readonly linesDirty = signal(false);
  private readonly tick = signal(0);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    documentDate: ['', Validators.required],
    warehouseId: new FormControl<string | null>(null),
    toInspection: [false],
    reason: ['', Validators.maxLength(500)],
    notes: [''],
    lines: new FormArray<ReturnLineForm>([]),
  });
  protected readonly dirty = dirtyCounter(this.form);

  protected readonly value = computed(() => {
    this.tick();
    return this.form.getRawValue();
  });
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.doc() ? 'content' : 'loading'));
  protected readonly number = computed(() => (this.doc() ? displayNumber(this.doc()!) : ''));
  /** The lines with a cost: a posted document's (a draft has none yet, so no column, never a zero). */
  protected readonly costed = computed(() => (this.doc() && this.doc()!.status !== 'Draft' ? this.doc()!.lines.filter((l) => l.costBase !== null && l.costBase !== undefined) : []));
  protected readonly editable = computed(() => this.doc()?.status === 'Draft' && !this.doc()?.flowId && this.session.can('sa.returns.edit', SALES_MODULE));
  protected readonly baseCurrency = computed(() => this.branches.companies().find((c) => c.id === this.doc()?.companyId)?.baseCurrency ?? this.branches.company()?.baseCurrency ?? 'EGP');
  protected readonly canStartFlow = computed(() => {
    const d = this.doc();
    return !!d && d.status === 'Draft' && !d.flowId && this.value().toInspection && this.session.can('sa.returns.edit', SALES_MODULE);
  });
  protected readonly canSeeFlow = computed(() => this.session.can(SALES_LINKS.flowsView));

  constructor() {
    effect(() => {
      const id = this.id();
      if (id) untracked(() => void this.load());
    });
    effect(() => {
      const number = this.number();
      if (number) untracked(() => this.page.setTitle(number));
    });
    this.form.valueChanges.subscribe(() => this.tick.update((n) => n + 1));
  }

  protected async load(): Promise<void> {
    const id = this.id();
    if (!id) return;
    this.loadError.set(null);
    this.conflict.set(false);
    try {
      const [doc, links] = await Promise.all([this.api.salesReturn(id), this.documents.links(this.type, id).catch(() => [] as LinkGroupDto[])]);
      this.apply(doc);
      this.links.set(links);
      void this.names.loadPartners([doc.customerId]);
      if (doc.status === 'Draft' && this.session.can('sa.invoices.view', SALES_MODULE)) {
        void this.api.document('invoice', doc.invoiceId).then((i) => this.invoice.set(i)).catch(() => this.invoice.set(null));
      }
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  private apply(doc: SalesReturnDto): void {
    this.doc.set(doc);
    void this.names.loadItems(doc.lines.map((l) => l.itemId));
    this.form.reset({ documentDate: doc.documentDate, warehouseId: doc.warehouseId, toInspection: doc.toInspection, reason: doc.reason ?? '', notes: doc.notes ?? '' }, { emitEvent: false });
    const lines = new FormArray<ReturnLineForm>(
      doc.lines.map(
        (l) =>
          new FormGroup({
            id: new FormControl<string | null>(l.id),
            invoiceLineId: new FormControl(l.invoiceLineId, { nonNullable: true }),
            itemId: new FormControl(l.itemId, { nonNullable: true }),
            unitId: new FormControl<string | null>(l.unitId),
            quantity: new FormControl<number | null>(l.quantity, [Validators.required, Validators.min(0)]),
            batchNumber: new FormControl(l.batchNumber ?? '', { nonNullable: true }),
            serials: new FormControl(l.serialNumbers.join(', '), { nonNullable: true }),
          }),
      ),
    );
    this.form.setControl('lines', lines, { emitEvent: false });
    lines.events.subscribe(() => this.linesDirty.set(lines.dirty));
    if (this.editable()) this.form.enable({ emitEvent: false });
    else this.form.disable({ emitEvent: false });
    this.dirty.markPristine();
    this.linesDirty.set(false);
    this.tick.update((n) => n + 1);
  }

  /** What may still come back of an invoice line, in its unit (posted returns only: the server checks again). */
  protected returnable(invoiceLineId: string): number | null {
    const line = this.invoice()?.lines.find((l) => l.id === invoiceLineId);
    if (!line) return null;
    const factor = line.quantity > 0 ? line.baseQuantity / line.quantity : 1;
    return roundTo(Math.max(0, line.baseQuantity - (line.returns?.returned ?? 0)) / factor, 6);
  }

  protected async save(): Promise<boolean> {
    const d = this.doc();
    if (!d || !this.editable()) return true;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.failures.update((n) => n + 1);
      this.saveError.set(this.i18n.t('errors.VALIDATION_FAILED'));
      return false;
    }
    const v = this.form.getRawValue();
    this.saveStatus.set('loading');
    this.saveError.set(null);
    this.conflict.set(false);
    try {
      const saved = await this.api.updateReturn(d.id, {
        documentDate: v.documentDate,
        warehouseId: v.warehouseId,
        toInspection: v.toInspection,
        reason: v.reason.trim() || null,
        notes: v.notes.trim() || null,
        rowVersion: d.rowVersion,
        lines: v.lines
          .filter((l) => (l.quantity ?? 0) > 0)
          .map((l) => ({
            id: l.id,
            invoiceLineId: l.invoiceLineId,
            quantity: l.quantity ?? 0,
            batchNumber: l.batchNumber.trim() || null,
            serialNumbers: l.serials.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean),
          })),
      });
      await this.customFields()?.save(saved.id);
      this.apply(saved);
      this.saveStatus.set('success');
      setTimeout(() => this.saveStatus.set('idle'), 1200);
      this.notify.success('sales.doc.saved');
      return true;
    } catch (failure) {
      this.saveStatus.set('idle');
      this.failures.update((n) => n + 1);
      if (isApiError(failure, 'CONCURRENCY_CONFLICT')) {
        this.conflict.set(true);
        return false;
      }
      if (applyServerErrors(this.form, failure)) this.saveError.set(this.i18n.t('errors.VALIDATION_FAILED'));
      else this.saveError.set(this.errors.describe(failure));
      return false;
    }
  }

  protected readonly saveFirst = async (): Promise<boolean> => {
    if (!this.editable() || (this.dirty.count() === 0 && !this.linesDirty())) return true;
    return this.save();
  };

  protected async startFlow(): Promise<void> {
    const d = this.doc();
    if (!d || !(await this.saveFirst())) return;
    this.busy.set(true);
    try {
      const flow = await this.api.startReturnFlow(d.id);
      this.notify.success('sales.returns.sentToInspection', { number: flow.number });
      await this.load();
      await this.chatter()?.reload();
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.busy.set(false);
    }
  }

  protected discard(): void {
    const d = this.doc();
    if (d) this.apply(d);
  }

  hasUnsavedChanges(): boolean {
    return this.editable() && (this.dirty.count() > 0 || this.linesDirty());
  }

  protected async afterLifecycle(): Promise<void> {
    await this.load();
    await this.chatter()?.reload();
  }

  protected leave(): void {
    void this.router.navigateByUrl('/sales/returns');
  }
}
