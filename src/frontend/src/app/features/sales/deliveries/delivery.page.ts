import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { FormArray, FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { DocumentsApi } from '../../../core/api/api-documents';
import { isApiError } from '../../../core/api/api-error';
import { SalesApi } from '../../../core/api/api-sales';
import type { DeliveryDto, SalesDocumentDto } from '../../../core/api/api-sales.types';
import type { LinkGroupDto } from '../../../core/api/api-types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { roundTo } from '../../../core/i18n/format';
import { I18n } from '../../../core/i18n/i18n.service';
import { DatePipe, MoneyPipe, QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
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
import { Lookups } from '../../../shared/lookups/lookups';
import { LocationPicker } from '../../../shared/pickers/pickers';
import { Scanner } from '../../../shared/pickers/scanner';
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
import { dirtyCounter } from '../../../shared/util/loadable';
import { SALES_LINKS, SALES_MODULE, SALES_TYPES } from '../sales.access';
import { SalesJournal } from '../shared/sales-journal';
import { SalesNames } from '../shared/sales-names';
import { applyScan, type ScanFeedback } from './scan-lines';

type DeliveryLineForm = FormGroup<{
  id: FormControl<string | null>;
  orderLineId: FormControl<string>;
  itemId: FormControl<string>;
  unitId: FormControl<string | null>;
  quantity: FormControl<number | null>;
  batchNumber: FormControl<string>;
  serials: FormControl<string>;
  locationId: FormControl<string | null>;
}>;

/**
 * A delivery note (`/sales/deliveries/:id`, ADR 0014 §8): copied from a released order, it carries no prices (the storekeeper's document).
 * A draft takes the quantities to ship — typed, or scanned with a barcode reader anywhere on the page (`[mkScanner]`), never above what
 * remains of the order line — and optionally a batch (left empty, posting picks FEFO: the earliest expiry first, expired batches refused),
 * serials and a location. A one-step warehouse posts it at once; a 2–3 step one hands it to the warehouse (pick FEFO → pack → ship), whose
 * flow posts it with what really shipped. Posted, it shows the lots that left with their expiry and — for those who may see it — their cost,
 * prints as the delivery note, and is invoiced from here.
 */
@Component({
  selector: 'mk-sales-delivery-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslatePipe,
    QuantityPipe,
    MoneyPipe,
    DatePipe,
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
    MkButton,
    Badge,
    Icon,
    LocationPicker,
    Scanner,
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
          <mk-document-page [number]="number()" [status]="d.status" [approval]="false" (mkScanner)="scan($event)">
            <ng-container mkDocActions>
              @if (canStartFlow()) {
                <button type="button" mkButton="filled" [loading]="busy() === 'flow'" (click)="startFlow()"><mk-icon name="warehouse" />{{ 'sales.delivery.toWarehouse' | t }}</button>
              }
              @if (canInvoice()) {
                <button type="button" mkButton="tonal" [loading]="busy() === 'invoice'" (click)="invoice()"><mk-icon name="receipt" />{{ 'sales.delivery.invoice' | t }}</button>
              }
              <mk-document-actions
                [typeKey]="type"
                [documentId]="d.id"
                [status]="d.status"
                [number]="number()"
                resource="sa.deliveries"
                [module]="MODULE"
                [supportsApproval]="false"
                [supportsPosting]="d.flowSteps <= 1"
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
              @if (d.flowSteps > 1) {
                <mk-badge tone="info"><mk-icon name="warehouse" [size]="14" />{{ 'sales.delivery.steps' | t: { count: d.flowSteps } }}</mk-badge>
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
                  <mk-icon name="warehouse" [size]="18" /><span>{{ 'sales.delivery.inWarehouse' | t }}</span>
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
                <div class="fact"><span class="label">{{ 'sales.doc.warehouse' | t }}</span><span>{{ names.warehouse(d.warehouseId) }}</span></div>
                <mk-field for="shippingAddress" [label]="'sales.delivery.address' | t" [control]="form.controls.shippingAddress">
                  <input mkInput id="shippingAddress" formControlName="shippingAddress" [readonly]="!editable()" dir="auto" />
                </mk-field>
                <mk-field for="carrier" [label]="'sales.delivery.carrier' | t" [control]="form.controls.carrier">
                  <input mkInput id="carrier" formControlName="carrier" [readonly]="!editable()" dir="auto" />
                </mk-field>
                <mk-field for="notes" class="wide" [label]="'sales.doc.notes' | t" [control]="form.controls.notes">
                  <textarea mkInput autosize id="notes" formControlName="notes" rows="2" [readonly]="!editable()" dir="auto"></textarea>
                </mk-field>
              </mk-form-section>
            </form>

            <section mkDocLines class="lines mk-panel" [attr.aria-label]="'sales.lines.title' | t">
              <header class="lines-head">
                <h2>{{ 'sales.lines.title' | t }}</h2>
                @if (editable()) {
                  <span class="scan-hint"><mk-icon name="scan-barcode" [size]="16" />{{ 'sales.delivery.scanHint' | t }}</span>
                }
              </header>
              @if (feedback(); as f) {
                <p class="feedback" [class.error]="f.tone === 'error'" role="status" aria-live="polite">{{ f.text }}</p>
              }
              <div class="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">#</th>
                      <th scope="col">{{ 'lines.item' | t }}</th>
                      <th scope="col" class="num">{{ 'sales.copy.remaining' | t }}</th>
                      <th scope="col" class="num">{{ 'lines.quantity' | t }}</th>
                      <th scope="col">{{ 'lines.unit' | t }}</th>
                      <th scope="col">{{ 'sales.delivery.batch' | t }}</th>
                      <th scope="col">{{ 'sales.delivery.serials' | t }}</th>
                      <th scope="col">{{ 'sales.delivery.location' | t }}</th>
                      @if (costed().length) {
                        <th scope="col" class="num" *mkSensitive="SENSITIVE.viewCost; of: costed(); field: 'costBase'">{{ 'sales.lines.cost' | t }}</th>
                      }
                    </tr>
                  </thead>
                  <tbody>
                    @for (row of form.controls.lines.controls; track row.controls.orderLineId.value; let i = $index) {
                      <tr [formGroup]="row" [class.scanned]="flash() === i">
                        <td class="no"><bdi dir="ltr">{{ i + 1 }}</bdi></td>
                        <td class="item">{{ names.itemName(row.controls.itemId.value, d.lines[i]?.description ?? null) }}</td>
                        <td class="num">
                          @let left = remaining(row.controls.orderLineId.value);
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
                            <input mkInput formControlName="batchNumber" [placeholder]="'sales.delivery.fefo' | t" [attr.aria-label]="('sales.delivery.batch' | t) + ' ' + (i + 1)" dir="ltr" />
                          } @else {
                            @for (lot of d.lines[i]?.lots ?? []; track $index) {
                              <span class="lot">
                                <bdi dir="ltr">{{ lot.batchNumber ?? '—' }}</bdi>
                                @if (lot.expiryDate) {
                                  <span class="expiry">{{ 'sales.delivery.expires' | t: { date: (lot.expiryDate | mkDate) } }}</span>
                                }
                                · <bdi dir="ltr">{{ lot.baseQuantity | mkQty }}</bdi>
                              </span>
                            } @empty {
                              <bdi dir="ltr">{{ row.controls.batchNumber.value || '—' }}</bdi>
                            }
                          }
                        </td>
                        <td class="text">
                          @if (editable()) {
                            <input mkInput formControlName="serials" [attr.aria-label]="('sales.delivery.serials' | t) + ' ' + (i + 1)" dir="ltr" />
                          } @else {
                            <bdi dir="ltr">{{ row.controls.serials.value || '—' }}</bdi>
                          }
                        </td>
                        <td class="location">
                          <mk-location-picker formControlName="locationId" [warehouseId]="d.warehouseId" [readonly]="!editable()" [ariaLabel]="('sales.delivery.location' | t) + ' ' + (i + 1)" clearable />
                        </td>
                        @if (costed().length) {
                          <td class="num" *mkSensitive="SENSITIVE.viewCost; of: costed(); field: 'costBase'"><bdi dir="ltr" class="mk-num">{{ d.lines[i]?.costBase ?? 0 | mkMoney: baseCurrency() }}</bdi></td>
                        }
                      </tr>
                    }
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row" colspan="3">{{ 'sales.delivery.totalQuantity' | t }}</th>
                      <td class="num"><bdi dir="ltr">{{ totalQuantity() | mkQty }}</bdi></td>
                      <td colspan="4"></td>
                      @if (costed().length) {
                        <td class="num" *mkSensitive="SENSITIVE.viewCost; of: costed(); field: 'costBase'"><bdi dir="ltr" class="mk-num">{{ d.totalCostBase ?? 0 | mkMoney: baseCurrency() }}</bdi></td>
                      }
                    </tr>
                  </tfoot>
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
  styleUrl: './deliveries.scss',
})
export class DeliveryPage {
  private readonly api = inject(SalesApi);
  private readonly documents = inject(DocumentsApi);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly lookups = inject(Lookups);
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
  protected readonly type = SALES_TYPES.delivery;
  protected readonly flowUrl = SALES_LINKS.flow;
  protected readonly doc = signal<DeliveryDto | null>(null);
  private readonly order = signal<SalesDocumentDto | null>(null);
  protected readonly links = signal<LinkGroupDto[]>([]);
  protected readonly loadError = signal<string | null>(null);
  protected readonly conflict = signal(false);
  protected readonly saveStatus = signal<SubmitStatus>('idle');
  protected readonly saveError = signal<string | null>(null);
  protected readonly failures = signal(0);
  protected readonly busy = signal<'flow' | 'invoice' | null>(null);
  protected readonly feedback = signal<ScanFeedback | null>(null);
  protected readonly flash = signal<number | null>(null);
  protected readonly linesDirty = signal(false);
  private readonly tick = signal(0);

  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.doc() ? 'content' : 'loading'));
  protected readonly number = computed(() => (this.doc() ? displayNumber(this.doc()!) : ''));
  /** The lines with a cost: a posted document's (a draft has none yet, so no column, never a zero). */
  protected readonly costed = computed(() => (this.doc() && this.doc()!.status !== 'Draft' ? this.doc()!.lines.filter((l) => l.costBase !== null && l.costBase !== undefined) : []));
  protected readonly editable = computed(() => this.doc()?.status === 'Draft' && !this.doc()?.flowId && this.session.can('sa.deliveries.edit', SALES_MODULE));
  protected readonly baseCurrency = computed(() => this.branches.companies().find((c) => c.id === this.doc()?.companyId)?.baseCurrency ?? this.branches.company()?.baseCurrency ?? 'EGP');
  protected readonly canStartFlow = computed(() => {
    const d = this.doc();
    return !!d && d.status === 'Draft' && d.flowSteps > 1 && !d.flowId && this.session.can('sa.deliveries.edit', SALES_MODULE);
  });
  protected readonly canSeeFlow = computed(() => this.session.can(SALES_LINKS.flowsView));
  protected readonly canInvoice = computed(() => this.doc()?.status === 'Posted' && !this.doc()?.reversalOfId && this.session.can('sa.invoices.create', SALES_MODULE));
  protected readonly totalQuantity = computed(() => {
    this.tick();
    return roundTo(this.form.controls.lines.controls.reduce((sum, l) => sum + (l.controls.quantity.value ?? 0), 0), 6);
  });

  protected readonly form = inject(FormBuilder).nonNullable.group({
    documentDate: ['', Validators.required],
    shippingAddress: [''],
    carrier: [''],
    notes: [''],
    lines: new FormArray<DeliveryLineForm>([]),
  });
  protected readonly dirty = dirtyCounter(this.form);

  constructor() {
    void this.names.loadWarehouses();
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
      const [doc, links] = await Promise.all([this.api.delivery(id), this.documents.links(this.type, id).catch(() => [] as LinkGroupDto[])]);
      this.apply(doc);
      this.links.set(links);
      void this.names.loadPartners([doc.customerId]);
      // The order's progress tells what remains per line (a storekeeper without the orders permission works without the hint).
      if (doc.status === 'Draft' && this.session.can('sa.orders.view', SALES_MODULE)) {
        void this.api.document('order', doc.orderId).then((o) => this.order.set(o)).catch(() => this.order.set(null));
      }
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  private apply(doc: DeliveryDto): void {
    this.doc.set(doc);
    void this.names.loadItems(doc.lines.map((l) => l.itemId));
    this.form.reset({ documentDate: doc.documentDate, shippingAddress: doc.shippingAddress ?? '', carrier: doc.carrier ?? '', notes: doc.notes ?? '' }, { emitEvent: false });
    const lines = new FormArray<DeliveryLineForm>(
      doc.lines.map(
        (l) =>
          new FormGroup({
            id: new FormControl<string | null>(l.id),
            orderLineId: new FormControl(l.orderLineId, { nonNullable: true }),
            itemId: new FormControl(l.itemId, { nonNullable: true }),
            unitId: new FormControl<string | null>(l.unitId),
            quantity: new FormControl<number | null>(l.quantity, [Validators.required, Validators.min(0)]),
            batchNumber: new FormControl(l.batchNumber ?? '', { nonNullable: true }),
            serials: new FormControl(l.serialNumbers.join(', '), { nonNullable: true }),
            locationId: new FormControl<string | null>(l.locationId),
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

  /** What may still go to the customer on an order line, in its unit (posted deliveries only: the server checks drafts again). */
  protected remaining(orderLineId: string): number | null {
    const line = this.order()?.lines.find((l) => l.id === orderLineId);
    if (!line?.progress) return null;
    const factor = line.quantity > 0 ? line.baseQuantity / line.quantity : 1;
    return roundTo(line.progress.remainingToDeliver / factor, 6);
  }

  /** A barcode read anywhere on the page: the line of that item takes one more of its unit (a scale label: its weight). */
  protected async scan(code: string): Promise<void> {
    if (!this.editable()) return;
    const found = await this.lookups.itemByCode(code).catch(() => null);
    const rows = this.form.controls.lines.controls.map((r) => r.getRawValue());
    const result = applyScan(rows, found ? { itemId: found.item.id, unitId: found.unit.unitId, quantity: found.baseQuantity ?? null } : null, (id) => this.remaining(id));
    if (result.index === null) {
      this.feedback.set({ tone: 'error', text: this.i18n.t(found ? 'sales.delivery.scanNotOnOrder' : 'sales.delivery.scanUnknown', { code }) });
      return;
    }
    const row = this.form.controls.lines.at(result.index);
    row.controls.quantity.setValue(result.quantity);
    row.markAsDirty();
    this.linesDirty.set(true);
    this.flash.set(result.index);
    setTimeout(() => this.flash.set(null), 900);
    this.feedback.set({
      tone: result.capped ? 'error' : 'success',
      text: this.i18n.t(result.capped ? 'sales.delivery.scanCapped' : 'sales.delivery.scanned', { item: this.names.itemName(row.controls.itemId.value), quantity: result.quantity }),
    });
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
      const saved = await this.api.updateDelivery(d.id, {
        documentDate: v.documentDate,
        shippingAddress: v.shippingAddress.trim() || null,
        carrier: v.carrier.trim() || null,
        notes: v.notes.trim() || null,
        rowVersion: d.rowVersion,
        lines: v.lines
          .filter((l) => (l.quantity ?? 0) > 0)
          .map((l) => ({
            id: l.id,
            orderLineId: l.orderLineId,
            quantity: l.quantity ?? 0,
            batchNumber: l.batchNumber.trim() || null,
            serialNumbers: l.serials.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean),
            locationId: l.locationId,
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
    this.busy.set('flow');
    try {
      const flow = await this.api.startDeliveryFlow(d.id);
      this.notify.success('sales.delivery.sentToWarehouse', { number: flow.number });
      await this.load();
      await this.chatter()?.reload();
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.busy.set(null);
    }
  }

  protected async invoice(): Promise<void> {
    const d = this.doc();
    if (!d) return;
    this.busy.set('invoice');
    try {
      const made = await this.api.invoiceFromDeliveries({ documentDate: d.documentDate, deliveryIds: [d.id] });
      this.notify.success('sales.copy.created', { number: made.draftReference });
      await this.router.navigate(['/sales/invoices', made.id]);
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.busy.set(null);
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
    void this.router.navigateByUrl('/sales/deliveries');
  }
}
