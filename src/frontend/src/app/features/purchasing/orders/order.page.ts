import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormArray, FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import type { OrderDto, OrderLineDto, SaveOrderBody } from '../../../core/api/api-purchasing.types';
import { currencyDecimals } from '../../../core/i18n/format';
import { DatePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { SENSITIVE } from '../../../core/session/permission-keys';
import { DocumentTotals } from '../../../shared/document/document-totals';
import { displayNumber } from '../../../shared/document/lifecycle';
import { LineCell, LineEditor } from '../../../shared/lines/line-editor';
import type { LineColumn, LineItemEvent } from '../../../shared/lines/line-editor.types';
import { itemLineAmounts } from '../../../shared/lines/line-math';
import { taxPreview } from '../../../shared/lines/tax-preview';
import { CurrencyPicker, ExchangeRateField, PartnerPicker, WarehousePicker } from '../../../shared/pickers';
import type { PartnerLookupItem } from '../../../core/api/api-partners.types';
import { SensitiveDirective } from '../../../shared/security/sensitive';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MenuItem, MkMenuButton } from '../../../shared/ui/menu';
import type { SelectOption } from '../../../shared/ui/options';
import { MkSelect } from '../../../shared/ui/select';
import { MkSwitch } from '../../../shared/ui/switch';
import { BillFromDialog, BillSource } from '../bills/bill-from-dialog';
import { PU_TYPES, PURCHASING_MODULE } from '../purchasing.access';
import { RequestCopyDialog } from '../requests/request-copy-dialog';
import { PuDocShell, PuDocumentPage, todayIso } from '../shared/pu-document';
import { purchaseTaxRequest, purchaseTotals } from '../shared/pu-taxes';
import { CloseOrderDialog, ConfirmOrderDialog } from './order-dialogs';
import { orderState } from './order-state';
import { ReceiveDialog } from './receive-dialog';
import { RfqPickDialog } from './rfq-pick-dialog';

export type OrderLineForm = FormGroup<{
  id: FormControl<string | null>;
  itemId: FormControl<string | null>;
  description: FormControl<string>;
  accountId: FormControl<string | null>;
  unitId: FormControl<string | null>;
  quantity: FormControl<number | null>;
  unitPrice: FormControl<number | null>;
  discountPercent: FormControl<number | null>;
  taxCodeIds: FormControl<string[]>;
  warehouseId: FormControl<string | null>;
  expectedDate: FormControl<string | null>;
  costCenterId: FormControl<string | null>;
  taxCategoryId: FormControl<string | null>;
  withholdingTaxCodeId: FormControl<string | null>;
  noWithholding: FormControl<boolean>;
  projectId: FormControl<string | null>;
}>;

export function orderLineForm(l: Partial<OrderLineDto> = {}): OrderLineForm {
  return new FormGroup({
    id: new FormControl<string | null>(l.id ?? null),
    itemId: new FormControl<string | null>(l.itemId ?? null),
    description: new FormControl(l.description ?? '', { nonNullable: true, validators: [Validators.maxLength(300)] }),
    accountId: new FormControl<string | null>(l.accountId ?? null),
    unitId: new FormControl<string | null>(l.unitId ?? null),
    quantity: new FormControl<number | null>(l.quantity ?? null, [Validators.min(0)]),
    unitPrice: new FormControl<number | null>(l.unitPrice ?? null, [Validators.min(0)]),
    discountPercent: new FormControl<number | null>(l.discountPercent ?? null, [Validators.min(0), Validators.max(100)]),
    taxCodeIds: new FormControl<string[]>(l.taxCodeIds ?? [], { nonNullable: true }),
    warehouseId: new FormControl<string | null>(l.warehouseId ?? null),
    expectedDate: new FormControl<string | null>(l.expectedDate ?? null),
    costCenterId: new FormControl<string | null>(l.costCenterId ?? null),
    taxCategoryId: new FormControl<string | null>(l.taxCategoryId ?? null),
    withholdingTaxCodeId: new FormControl<string | null>(l.withholdingTaxCodeId ?? null),
    noWithholding: new FormControl(l.noWithholding ?? false, { nonNullable: true }),
    projectId: new FormControl<string | null>(l.projectId ?? null),
  });
}

const blank = (line: OrderLineForm) => {
  const v = line.getRawValue();
  return !v.itemId && !v.accountId && !v.description.trim() && !v.quantity;
};

/**
 * A purchase order (SPEC §6 step 3, `/purchasing/orders/:id`): in the vendor's currency at the
 * day's rate, priced from the vendor's price list (else its last price), taxes from the tax
 * engine, stock, service or expense lines. Above the approval rule's threshold it goes to approval
 * (the rule compares the base amount). Released, it expects the goods in the stock; receipts and
 * bills are copied from it; the rest can be closed short; a change is a revision approved again.
 */
@Component({
  selector: 'mk-pu-order-page',
  imports: [
    ReactiveFormsModule,
    TranslatePipe,
    DatePipe,
    CanDirective,
    SensitiveDirective,
    PuDocShell,
    LineEditor,
    LineCell,
    DocumentTotals,
    FormSection,
    EnterNext,
    Field,
    MkInput,
    MkSelect,
    MkSwitch,
    MkDatePicker,
    MkButton,
    MkMenuButton,
    Badge,
    Icon,
    PartnerPicker,
    CurrencyPicker,
    ExchangeRateField,
    WarehousePicker,
    ReceiveDialog,
    BillFromDialog,
    CloseOrderDialog,
    ConfirmOrderDialog,
    RequestCopyDialog,
    RfqPickDialog,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-pu-doc-shell [page]="this">
      @if (isNew() && editable()) {
        <ng-container puActions>
          <button *mkCan="'pu.requests.view'; module: module" type="button" mkButton="tonal" (click)="copyRequest.set(true)"><mk-icon name="clipboard-list" />{{ 'purchasing.order.fromRequest' | t }}</button>
          <button *mkCan="'pu.rfqs.view'; module: module" type="button" mkButton="tonal" (click)="pickRfq.set(true)"><mk-icon name="git-compare" />{{ 'purchasing.order.fromRfq' | t }}</button>
        </ng-container>
      } @else if (open()) {
        <ng-container puActions>
          <button *mkCan="'pu.receipts.create'; module: module" type="button" mkButton="filled" (click)="receiving.set(true)"><mk-icon name="package-check" />{{ 'purchasing.order.receive' | t }}</button>
          <button *mkCan="'pu.bills.create'; module: module" type="button" mkButton="tonal" (click)="billing.set(true)"><mk-icon name="receipt" />{{ 'purchasing.order.bill' | t }}</button>
          @if (moreItems().length) {
            <mk-menu-button [items]="moreItems()" [text]="'purchasing.order.manage' | t" [label]="'purchasing.order.manage' | t" icon="sliders-h" />
          }
        </ng-container>
      } @else if (status() === 'Approved' && can('edit')) {
        <ng-container puActions>
          <button type="button" mkButton="outlined" (click)="reopen()"><mk-icon name="undo" />{{ 'purchasing.order.reopen' | t }}</button>
        </ng-container>
      }

      <ng-container puSmart>
        @switch (progressState()) {
          @case ('late') {
            <mk-badge tone="danger"><mk-icon name="clock" [size]="14" />{{ 'purchasing.order.state.late' | t }}</mk-badge>
          }
          @case ('open') {
            <mk-badge tone="info"><mk-icon name="hourglass" [size]="14" />{{ 'purchasing.order.state.open' | t }}</mk-badge>
          }
          @case ('complete') {
            <mk-badge tone="success"><mk-icon name="check-circle" [size]="14" />{{ 'purchasing.order.state.complete' | t }}</mk-badge>
          }
        }
        @if ((doc()?.revision ?? 0) > 1) {
          <mk-badge tone="attention">{{ 'purchasing.order.revision' | t: { revision: doc()!.revision } }}</mk-badge>
        }
      </ng-container>

      <ng-container puBanners>
        @if (editable() && approval()) {
          <p class="help"><mk-icon name="info-circle" [size]="16" />{{ 'purchasing.order.approvalHelp' | t }}</p>
        }
      </ng-container>

      <form puHeader mkEnterNext [formGroup]="form" (ngSubmit)="save()" novalidate>
        <mk-form-section [title]="'purchasing.order.header' | t">
          <mk-field for="po-vendor" [label]="'purchasing.fields.vendor' | t" [control]="form.controls.vendorId" required>
            <mk-partner-picker inputId="po-vendor" formControlName="vendorId" role="Vendor" [readonly]="!editable()" (picked)="onVendor($event)" />
          </mk-field>
          <mk-field for="po-date" [label]="'purchasing.fields.date' | t" [control]="form.controls.documentDate" required>
            <mk-date-picker inputId="po-date" formControlName="documentDate" [readonly]="!editable()" [clearable]="false" />
          </mk-field>
          <mk-field for="po-branch" [label]="'purchasing.fields.branch' | t" [control]="form.controls.branchId" required>
            <mk-select inputId="po-branch" formControlName="branchId" [options]="branchOptions()" />
          </mk-field>
          <mk-field for="po-warehouse" [label]="'purchasing.fields.warehouse' | t" [control]="form.controls.warehouseId" [hint]="'purchasing.order.warehouseHint' | t">
            <mk-warehouse-picker inputId="po-warehouse" formControlName="warehouseId" [companyId]="companyId()" [branchId]="form.controls.branchId.value" [readonly]="!editable()" clearable />
          </mk-field>
          <mk-field for="po-currency" [label]="'purchasing.fields.currency' | t" [control]="form.controls.currencyCode" [hint]="'purchasing.order.currencyHint' | t">
            <mk-currency-picker inputId="po-currency" formControlName="currencyCode" [readonly]="!editable()" />
          </mk-field>
          <mk-field for="po-rate" [label]="'purchasing.fields.exchangeRate' | t" [control]="form.controls.exchangeRate">
            <mk-exchange-rate inputId="po-rate" formControlName="exchangeRate" [currency]="currency()" [date]="form.controls.documentDate.value" [companyId]="companyId()" [baseCurrency]="baseCurrency()" [readonly]="!editable()" [keep]="!isNew()" />
          </mk-field>
          <mk-field for="po-expected" [label]="'purchasing.fields.expectedDate' | t" [control]="form.controls.expectedDate">
            <mk-date-picker inputId="po-expected" formControlName="expectedDate" [readonly]="!editable()" />
          </mk-field>
          <mk-field for="po-vendor-ref" [label]="'purchasing.fields.vendorReference' | t" [control]="form.controls.vendorReference">
            <input mkInput id="po-vendor-ref" formControlName="vendorReference" [readonly]="!editable()" dir="auto" />
          </mk-field>
          <mk-field for="po-reference" [label]="'purchasing.fields.reference' | t" [control]="form.controls.reference">
            <input mkInput id="po-reference" formControlName="reference" [readonly]="!editable()" dir="auto" />
          </mk-field>
          <mk-field for="po-incl" [label]="'purchasing.fields.pricesIncludeTax' | t">
            <mk-switch inputId="po-incl" formControlName="pricesIncludeTax" [label]="'purchasing.fields.pricesIncludeTaxHint' | t" />
          </mk-field>
          <mk-field for="po-description" class="wide" [label]="'purchasing.fields.description' | t" [control]="form.controls.description">
            <input mkInput id="po-description" formControlName="description" [readonly]="!editable()" dir="auto" />
          </mk-field>
          <mk-field for="po-notes" class="wide" [label]="'purchasing.fields.notes' | t" [control]="form.controls.notes">
            <textarea mkInput autosize id="po-notes" formControlName="notes" rows="2" [readonly]="!editable()" dir="auto"></textarea>
          </mk-field>
        </mk-form-section>
      </form>

      <mk-line-editor
        puLines
        [lines]="form.controls.lines"
        [columns]="columns()"
        [newLine]="newLine"
        [isBlank]="isBlank"
        [context]="lineContext()"
        [onItem]="fillItem"
        [serverErrors]="serverErrors()"
        [records]="doc()?.lines ?? null"
        [readonly]="!editable()"
      >
        <ng-template mkLineCell="expectedDate" let-line let-index="index" let-readonly="readonly">
          @if (readonly) {
            <span>{{ line.controls.expectedDate.value ? (line.controls.expectedDate.value | mkDate) : '—' }}</span>
          } @else {
            <mk-date-picker [formControl]="line.controls.expectedDate" [ariaLabel]="('purchasing.fields.expectedDate' | t) + ' ' + (index + 1)" />
          }
        </ng-template>
        <ng-template mkLineCell="late" let-line>
          @if (progress(line)?.isLate) {
            <mk-badge tone="danger">{{ 'purchasing.order.state.late' | t }}</mk-badge>
          } @else if (progress(line) && progress(line)!.remaining <= 0) {
            <mk-badge tone="success">{{ 'purchasing.order.state.complete' | t }}</mk-badge>
          }
        </ng-template>
      </mk-line-editor>

      <div puTotals>
        <mk-document-totals
          *mkSensitive="keys.viewPurchasePrice; of: doc(); field: 'total'"
          [currency]="currency()"
          [baseCurrency]="baseCurrency()"
          [exchangeRate]="form.controls.exchangeRate.value"
          [subtotal]="totals().subtotal"
          [discount]="totals().discount"
          [taxes]="totals().taxes"
          [total]="totals().total"
        />
      </div>

      @if (doc()?.confirmations?.length) {
        <section puBelow class="confirmations mk-panel">
          <h2>{{ 'purchasing.order.confirmations' | t }}</h2>
          <ul>
            @for (c of doc()!.confirmations; track $index) {
              <li>
                <mk-icon name="calendar-check" [size]="16" />
                {{ 'purchasing.order.confirmedFor' | t: { date: (c.confirmedDeliveryDate | mkDate) } }}
                @if (c.vendorReference) {
                  · <bdi dir="auto">{{ c.vendorReference }}</bdi>
                }
                @if (c.notes) {
                  · <span dir="auto">{{ c.notes }}</span>
                }
                <span class="source">{{ 'purchasing.order.confirmSource.' + c.source | t }}</span>
              </li>
            }
          </ul>
        </section>
      }
    </mk-pu-doc-shell>

    @if (doc(); as d) {
      <mk-pu-receive-dialog [(visible)]="receiving" [order]="d" (created)="openDocument(puTypes.receipt.route, $event)" />
      <mk-pu-bill-from-dialog [(visible)]="billing" mode="order" [source]="billSource()" (created)="openDocument(puTypes.bill.route, $event)" />
      <mk-pu-close-order-dialog [(visible)]="closing" [order]="d" (closed)="afterAction($event)" />
      <mk-pu-confirm-order-dialog [(visible)]="confirming" [order]="d" (saved)="afterAction($event)" />
    }
    <mk-pu-request-copy-dialog [(visible)]="copyRequest" target="order" (created)="openDocument(puTypes.order.route, $event)" />
    <mk-pu-rfq-pick-dialog [(visible)]="pickRfq" />
  `,
  styles: `
    :host { display: block; }
    .help { display: flex; align-items: center; gap: 8px; margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
    .confirmations { display: grid; gap: 8px; padding: 16px; border-radius: var(--mk-card-radius); }
    .confirmations h2 { margin: 0; font: var(--mk-title-m); }
    .confirmations ul { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; font: var(--mk-body-m); }
    .confirmations li { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
    .source { color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
  `,
})
export class OrderPage extends PuDocumentPage<OrderDto, SaveOrderBody> {
  readonly type = PU_TYPES.order;
  protected readonly puTypes = PU_TYPES;
  protected readonly module = PURCHASING_MODULE;
  protected readonly keys = SENSITIVE;
  private readonly confirm = inject(ConfirmService);

  protected readonly receiving = signal(false);
  protected readonly billing = signal(false);
  protected readonly closing = signal(false);
  protected readonly confirming = signal(false);
  protected readonly copyRequest = signal(false);
  protected readonly pickRfq = signal(false);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    vendorId: [null as string | null, Validators.required],
    documentDate: [todayIso(), Validators.required],
    branchId: ['', Validators.required],
    warehouseId: [null as string | null],
    currencyCode: [null as string | null],
    exchangeRate: [null as number | null],
    expectedDate: [null as string | null],
    vendorReference: ['', Validators.maxLength(100)],
    reference: ['', Validators.maxLength(100)],
    pricesIncludeTax: [false],
    description: ['', Validators.maxLength(500)],
    notes: ['', Validators.maxLength(2000)],
    lines: new FormArray<OrderLineForm>([orderLineForm()]),
  });

  protected readonly companyId = computed(() => this.doc()?.companyId ?? this.context.company()?.id ?? null);
  protected readonly currency = computed(() => {
    this.tick();
    return this.form.controls.currencyCode.value ?? this.baseCurrency();
  });
  protected readonly branchOptions = computed<SelectOption<string>[]>(() => this.context.activeBranches().map((b) => ({ value: b.id, label: this.i18n.name(b), icon: 'map-marker' })));
  protected readonly lineContext = computed(() => {
    this.tick();
    return { companyId: this.companyId(), branchId: this.form.controls.branchId.value, currency: this.currency(), date: this.form.controls.documentDate.value, country: this.company()?.country ?? null };
  });
  protected readonly open = computed(() => !!this.doc()?.isOpen && !this.doc()?.reversalOfId);
  protected readonly progressState = computed(() => orderState(this.doc()));

  protected readonly taxes = taxPreview(
    computed(() => {
      this.tick();
      if (!this.prices()) return null;
      const v = this.form.getRawValue();
      return purchaseTaxRequest(
        { companyId: this.companyId(), branchId: v.branchId, date: v.documentDate, currencyCode: this.currency(), vendorId: v.vendorId, pricesIncludeTax: v.pricesIncludeTax },
        v.lines,
      );
    }),
  );
  protected readonly totals = computed(() => {
    this.tick();
    const doc = this.doc();
    const fresh = this.dirtyCount() > 0 || !doc;
    return purchaseTotals(
      this.taxes.result(),
      this.form.getRawValue().lines,
      fresh ? null : doc,
      { tax: this.i18n.t('purchasing.totals.tax'), withholding: this.i18n.t('purchasing.totals.withholding') },
      this.i18n,
      currencyDecimals(this.currency()),
    );
  });

  protected readonly columns = computed<LineColumn<OrderLineForm>[]>(() => {
    const decimals = currencyDecimals(this.currency());
    const columns: LineColumn<OrderLineForm>[] = [
      { field: 'itemId', headerKey: 'lines.item', kind: 'item', width: '200px', purpose: 'purchase', mobile: 'main' },
      { field: 'description', headerKey: 'lines.description', kind: 'text' },
      ...(this.editable() || this.doc()?.lines.some((l) => l.accountId)
        ? [{ field: 'accountId', headerKey: 'purchasing.lines.expenseAccount', kind: 'account', width: '200px', readonly: (l: OrderLineForm) => !!l.controls.itemId.value } satisfies LineColumn<OrderLineForm>]
        : []),
      { field: 'unitId', headerKey: 'lines.unit', kind: 'unit', width: '112px' },
      { field: 'quantity', headerKey: 'lines.quantity', kind: 'quantity', width: '96px', min: 0, total: true },
      { field: 'unitPrice', headerKey: 'lines.unitPrice', kind: 'money', width: '120px', min: 0, sensitive: SENSITIVE.viewPurchasePrice },
      ...(this.editable() || this.doc()?.lines.some((l) => l.discountPercent)
        ? [{ field: 'discountPercent', headerKey: 'lines.discountPercent', kind: 'percent', width: '80px', min: 0, max: 100, suffix: '%' } satisfies LineColumn<OrderLineForm>]
        : []),
      { field: 'taxCodeIds', headerKey: 'lines.tax', kind: 'tax', width: '128px' },
      { field: 'warehouseId', headerKey: 'lines.warehouse', kind: 'warehouse', width: '160px' },
      { field: 'expectedDate', headerKey: 'purchasing.fields.expectedDate', kind: 'custom', width: '150px' },
      {
        field: 'netAmount',
        headerKey: 'lines.net',
        kind: 'computed',
        format: 'money',
        width: '120px',
        total: true,
        sensitive: SENSITIVE.viewPurchasePrice,
        value: (line) => itemLineAmounts(line.getRawValue(), decimals).net,
      },
    ];
    if (this.status() === 'Posted' || this.status() === 'Cancelled') {
      columns.push(
        { field: 'received', headerKey: 'purchasing.order.received', kind: 'computed', format: 'quantity', width: '96px', value: (l) => this.progress(l)?.received ?? null },
        { field: 'billed', headerKey: 'purchasing.order.billed', kind: 'computed', format: 'quantity', width: '96px', value: (l) => this.progress(l)?.billed ?? null },
        { field: 'remaining', headerKey: 'purchasing.order.remaining', kind: 'computed', format: 'quantity', width: '96px', value: (l) => this.progress(l)?.remaining ?? null },
        { field: 'late', headerKey: 'purchasing.order.lineState', kind: 'custom', width: '110px', readonly: true },
      );
    }
    return columns;
  });

  protected readonly moreItems = computed<MenuItem[]>(() => {
    this.i18n.locale();
    const items: MenuItem[] = [];
    if (this.can('edit')) {
      items.push({ label: this.i18n.t('purchasing.order.confirm.title'), icon: 'calendar-check', command: () => this.confirming.set(true) });
      items.push({ label: this.i18n.t('purchasing.order.revise'), icon: 'file-edit', command: () => void this.revise() });
      items.push({ separator: true });
      items.push({ label: this.i18n.t('purchasing.order.close.action'), icon: 'ban', danger: true, command: () => this.closing.set(true) });
    }
    return items;
  });

  protected readonly billSource = computed<BillSource | null>(() => {
    const d = this.doc();
    return d ? { mode: 'order', orderId: d.id, vendorId: d.vendorId, label: this.i18n.t('purchasing.billFrom.fromOrder', { number: displayNumber(d) }) } : null;
  });

  protected readonly newLine = () => orderLineForm({ warehouseId: this.form.controls.warehouseId.value, expectedDate: this.form.controls.expectedDate.value });
  protected readonly isBlank = blank;

  /** An item on a line: its purchase unit, its name and the vendor's price (price list, else last price). */
  protected readonly fillItem = async (event: LineItemEvent<OrderLineForm>) => {
    const c = event.line.controls;
    const item = event.item;
    c.unitId.setValue(event.scan?.unitId ?? item.purchaseUnitId ?? item.baseUnitId);
    if (event.scan?.quantity || !c.quantity.value) c.quantity.setValue(event.scan?.quantity ?? 1);
    if (!c.description.value) c.description.setValue(this.i18n.name(item));
    c.accountId.setValue(null);
    c.taxCategoryId.setValue(item.taxCategoryId ?? null);
    const vendorId = this.form.controls.vendorId.value;
    if (!this.prices() || !vendorId) return;
    try {
      const price = await this.api.price({ vendorId, itemId: item.id, currency: this.currency(), date: this.form.controls.documentDate.value, unitId: c.unitId.value, quantity: c.quantity.value ?? 1 });
      if (price) c.unitPrice.setValue(price.unitPrice);
    } catch {
      // No default price: the buyer types it.
    }
  };

  constructor() {
    super();
    this.init(this.form);
    // The vendor's currency for a new order.
    effect(() => {
      this.tick();
      untracked(() => {
        if (!this.form.controls.currencyCode.value && this.isNew()) this.form.controls.currencyCode.setValue(this.baseCurrency(), { emitEvent: false });
      });
    });
  }

  protected progress(line: OrderLineForm) {
    const id = line.controls.id.value;
    return id ? (this.doc()?.lines.find((l) => l.id === id)?.progress ?? null) : null;
  }

  protected onVendor(vendor: PartnerLookupItem | null): void {
    if (vendor?.currencyCode && this.editable()) this.form.controls.currencyCode.setValue(vendor.currencyCode);
  }

  protected fetch(id: string) {
    return this.api.order(id);
  }

  protected create(body: SaveOrderBody) {
    return this.api.createOrder(body);
  }

  protected update(id: string, body: SaveOrderBody) {
    return this.api.updateOrder(id, body);
  }

  protected startNew(): void {
    this.form.reset({
      vendorId: null,
      documentDate: todayIso(),
      branchId: this.context.branch()?.id ?? '',
      warehouseId: null,
      currencyCode: this.baseCurrency(),
      exchangeRate: null,
      expectedDate: null,
      vendorReference: '',
      reference: '',
      pricesIncludeTax: false,
      description: '',
      notes: '',
    });
    this.form.setControl('lines', new FormArray<OrderLineForm>([orderLineForm()]));
  }

  protected apply(doc: OrderDto): void {
    this.form.reset({
      vendorId: doc.vendorId,
      documentDate: doc.documentDate,
      branchId: doc.branchId,
      warehouseId: doc.warehouseId,
      currencyCode: doc.currencyCode,
      exchangeRate: doc.exchangeRate,
      expectedDate: doc.expectedDate,
      vendorReference: doc.vendorReference ?? '',
      reference: doc.reference ?? '',
      pricesIncludeTax: doc.pricesIncludeTax,
      description: doc.description ?? '',
      notes: doc.notes ?? '',
    });
    this.form.setControl('lines', new FormArray<OrderLineForm>(doc.lines.map((l) => orderLineForm(l))));
  }

  protected override check(): string | null {
    return this.form.controls.lines.controls.some((l) => !blank(l)) ? null : this.i18n.t('purchasing.doc.needLines');
  }

  protected body(): SaveOrderBody {
    const v = this.form.getRawValue();
    const prices = this.prices();
    const doc = this.doc();
    return {
      documentDate: v.documentDate,
      vendorId: v.vendorId!,
      branchId: v.branchId,
      currencyCode: v.currencyCode,
      exchangeRate: v.exchangeRate,
      warehouseId: v.warehouseId,
      paymentTermId: doc?.paymentTermId ?? null,
      expectedDate: v.expectedDate,
      vendorReference: v.vendorReference.trim() || null,
      pricesIncludeTax: v.pricesIncludeTax,
      description: v.description.trim() || null,
      reference: v.reference.trim() || null,
      notes: v.notes.trim() || null,
      // Without "view purchase price" no price is sent: the server prices the line (write rule, ADR 0013 §10).
      lines: this.form.controls.lines.controls
        .filter((l) => !blank(l))
        .map((l) => {
          const x = l.getRawValue();
          return {
            id: x.id,
            itemId: x.itemId,
            description: x.description.trim() || null,
            accountId: x.itemId ? null : x.accountId,
            unitId: x.unitId,
            quantity: x.quantity ?? 0,
            unitPrice: prices ? x.unitPrice : null,
            discountPercent: x.discountPercent,
            taxCategoryId: x.taxCategoryId,
            taxCodeIds: x.taxCodeIds.length ? x.taxCodeIds : null,
            withholdingTaxCodeId: x.withholdingTaxCodeId,
            noWithholding: x.noWithholding,
            warehouseId: x.warehouseId,
            expectedDate: x.expectedDate,
            costCenterId: x.costCenterId,
            projectId: x.projectId,
          };
        }),
      rowVersion: doc?.rowVersion ?? null,
    };
  }

  protected async afterAction(order: OrderDto): Promise<void> {
    this.show(order);
    await this.shell()?.chatter()?.reload();
  }

  protected async reopen(): Promise<void> {
    const doc = this.doc();
    if (!doc) return;
    const ok = await this.confirm.ask({ titleKey: 'purchasing.order.reopenTitle', messageKey: 'purchasing.order.reopenText', params: { number: this.number() }, acceptKey: 'purchasing.order.reopen' });
    if (!ok) return;
    try {
      await this.afterAction(await this.api.reopenOrder(doc.id));
      this.notify.success('purchasing.order.reopened');
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  protected async revise(): Promise<void> {
    const doc = this.doc();
    if (!doc) return;
    const ok = await this.confirm.ask({ titleKey: 'purchasing.order.reviseTitle', messageKey: 'purchasing.order.reviseText', params: { number: this.number() }, acceptKey: 'purchasing.order.revise' });
    if (!ok) return;
    try {
      const revision = await this.api.reviseOrder(doc.id);
      this.notify.success('purchasing.order.revised', { number: displayNumber(revision) });
      this.openDocument(PU_TYPES.order.route, revision.id);
    } catch (failure) {
      this.notify.error(failure);
    }
  }

}
