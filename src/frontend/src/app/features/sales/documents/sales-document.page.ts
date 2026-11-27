import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { FormArray, FormBuilder, FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { DocumentsApi } from '../../../core/api/api-documents';
import { ApiError, isApiError } from '../../../core/api/api-error';
import { SalesApi, type CopiedDraft, type SalesDocumentKind } from '../../../core/api/api-sales';
import type { CustomerCreditDto, EInvoiceDto, SalesDocumentDto, SalesSettings, SaveSalesBody } from '../../../core/api/api-sales.types';
import type { TaxDocumentRequest } from '../../../core/api/api-tax.types';
import type { ApprovalRequestDto, LinkGroupDto } from '../../../core/api/api-types';
import { ErrorMessages, applyServerErrors, serverErrorPaths } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { currencyDecimals, roundTo } from '../../../core/i18n/format';
import { I18n } from '../../../core/i18n/i18n.service';
import { DatePipe, MoneyPipe, NumberPipe, RatePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { PageService } from '../../../core/layout/page.service';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SessionService } from '../../../core/session/session.service';
import { ApprovalHistory } from '../../../shared/document/approval-history';
import { Attachments } from '../../../shared/document/attachments';
import { Chatter } from '../../../shared/document/chatter';
import { CustomFields } from '../../../shared/document/custom-fields';
import { DocumentActions } from '../../../shared/document/document-actions';
import { DocumentLinks } from '../../../shared/document/document-links';
import { DocumentPage } from '../../../shared/document/document-page';
import { DocumentTotals, totalsFromTaxResult, type TaxTotal } from '../../../shared/document/document-totals';
import { DocumentTypes } from '../../../shared/document/document-types';
import { displayNumber } from '../../../shared/document/lifecycle';
import type { LineChange, LineItemEvent } from '../../../shared/lines/line-editor.types';
import { taxPreview } from '../../../shared/lines/tax-preview';
import { CurrencyPicker, ExchangeRateField } from '../../../shared/pickers/money-pickers';
import { PartnerPicker, SalesRepPicker, WarehousePicker } from '../../../shared/pickers/pickers';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkNumberInput } from '../../../shared/ui/number-input';
import type { SelectOption } from '../../../shared/ui/options';
import { SaveBar } from '../../../shared/ui/save-bar';
import { MkSelect } from '../../../shared/ui/select';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, type ViewState } from '../../../shared/ui/state-switcher';
import type { SubmitStatus } from '../../../shared/ui/submit-button';
import { MkSwitch } from '../../../shared/ui/switch';
import { Lookups } from '../../../shared/lookups/lookups';
import { dirtyCounter } from '../../../shared/util/loadable';
import { SALES_MODULE, SALES_SENSITIVE, SALES_TYPES } from '../sales.access';
import { SalesCopyDialog, type CopyField, type CopyResult, type CopySourceLine } from '../shared/copy-dialog';
import { SalesJournal } from '../shared/sales-journal';
import { SalesNames } from '../shared/sales-names';
import { SalesLines, isBlankSalesLine, salesLineColumns, salesLineForm, salesRecordColumns, type SalesLineForm } from '../shared/sales-lines';
import { addDays, collectLink, creditTone, documentExceptions, orderDeliveryState, pricedLineAmounts, quotationState, todayIso } from '../shared/sales-rules';
import { CloseOrderDialog, QuotationResponseDialog, type ClosableLine } from './doc-dialogs';
import { EInvoiceChip, InvoiceSettlement, QuotationAnswer, SalesCreditPanel, SalesExceptions } from './doc-panels';
import { SalesPayments, paymentForm, type PaymentForm } from './payments-editor';

type CopyTarget = 'order' | 'delivery' | 'invoice' | 'return';

const RESOURCES: Record<SalesDocumentKind, string> = { quotation: 'sa.quotations', order: 'sa.orders', invoice: 'sa.invoices' };
const TYPES: Record<SalesDocumentKind, string> = { quotation: SALES_TYPES.quotation, order: SALES_TYPES.order, invoice: SALES_TYPES.invoice };
const LISTS: Record<SalesDocumentKind, string> = { quotation: '/sales/quotations', order: '/sales/orders', invoice: '/sales/invoices' };
const QUOTATION_TONES = { draft: 'neutral', open: 'info', expiring: 'warning', expired: 'danger', accepted: 'success', rejected: 'danger', superseded: 'neutral' } as const;
const DELIVERY_TONES = { none: 'neutral', partial: 'warning', full: 'success', closed: 'neutral' } as const;

/**
 * A quotation, sales order or sales invoice (`/sales/quotations|orders|invoices/new` and `/:id`, ADR 0014) on the shared document page:
 * - the header (customer, rep, price list, currency and rate, warehouse, validity / delivery / due date, document discount), the customer's
 *   sales profile filling the rep and price list, and on orders and invoices the customer's credit position against its limits;
 * - the lines priced by the server's resolver as they are typed (price list, quantity breaks, rule discounts, free goods, minimum price),
 *   a typed price kept as manual; live taxes from the tax engine; a direct invoice's payments taken on the spot;
 * - the lifecycle (submit → approval → post) with the exceptions explained (credit, below minimum, discount above the role's limit) and
 *   the approval waiting on them; a refused credit check stops Submit with its figures;
 * - after release: the quotation's link and the customer's answer, revisions and Copy From into an order; the order's reservations and
 *   delivery progress, deliveries, invoices and closing the rest; the invoice's paid, credited and remaining amounts with Collect (the
 *   treasury's receipt voucher prefilled), its e-invoice state, returns and credit notes.
 */
@Component({
  selector: 'mk-sales-document-page',
  imports: [
    ReactiveFormsModule,
    TranslatePipe,
    MoneyPipe,
    DatePipe,
    NumberPipe,
    RatePipe,
    DocumentPage,
    DocumentActions,
    DocumentLinks,
    DocumentTotals,
    ApprovalHistory,
    Attachments,
    Chatter,
    CustomFields,
    SalesLines,
    SalesJournal,
    SalesPayments,
    SalesExceptions,
    SalesCreditPanel,
    QuotationAnswer,
    EInvoiceChip,
    InvoiceSettlement,
    SalesCopyDialog,
    QuotationResponseDialog,
    CloseOrderDialog,
    FormSection,
    Field,
    MkInput,
    MkSelect,
    MkSwitch,
    MkNumberInput,
    MkDatePicker,
    MkButton,
    MkDialog,
    MkDialogFooter,
    Badge,
    Icon,
    PartnerPicker,
    SalesRepPicker,
    WarehousePicker,
    CurrencyPicker,
    ExchangeRateField,
    SaveBar,
    Skeleton,
    StateSwitcher,
    StateTemplate,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './sales-document.page.html',
  styleUrl: './sales-document.page.scss',
})
export class SalesDocumentPage {
  private readonly api = inject(SalesApi);
  private readonly documents = inject(DocumentsApi);
  private readonly types = inject(DocumentTypes);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  protected readonly names = inject(SalesNames);
  private readonly lookups = inject(Lookups);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly router = inject(Router);
  private readonly page = inject(PageService);
  protected readonly chatter = viewChild<Chatter>('timeline');
  private readonly customFields = viewChild<CustomFields>('customFields');

  /** The route's `:id` (`new` for a new document). */
  readonly id = input<string | null>(null);
  /** From the route: which of the three documents. */
  readonly kind = input<SalesDocumentKind>('invoice');
  /** `?direct=1`: a direct invoice (sale and delivery in one step). */
  readonly direct = input<string | null>(null);
  /** `?customer=<id>`: a new document for this customer. */
  readonly customer = input<string | null>(null);

  protected readonly MODULE = SALES_MODULE;
  protected readonly doc = signal<SalesDocumentDto | null>(null);
  protected readonly approvals = signal<ApprovalRequestDto[]>([]);
  protected readonly links = signal<LinkGroupDto[]>([]);
  protected readonly settings = signal<SalesSettings | null>(null);
  protected readonly credit = signal<CustomerCreditDto | null>(null);
  protected readonly einvoice = signal<EInvoiceDto | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly conflict = signal(false);
  protected readonly saveStatus = signal<SubmitStatus>('idle');
  protected readonly saveError = signal<string | null>(null);
  protected readonly failures = signal(0);
  protected readonly lineErrors = signal<Record<string, string>>({});
  protected readonly copying = signal<CopyTarget | null>(null);
  protected readonly answering = signal(false);
  protected readonly closing = signal(false);
  protected readonly blocked = signal<CustomerCreditDto | null>(null);
  protected readonly busy = signal<'revise' | 'reopen' | null>(null);
  protected readonly linesDirty = signal(false);

  protected readonly typeKey = computed(() => TYPES[this.kind()]);
  protected readonly resource = computed(() => RESOURCES[this.kind()]);
  protected readonly isNew = computed(() => !this.id() || this.id() === 'new');
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.isNew() || this.doc() ? 'content' : 'loading'));
  protected readonly status = computed(() => this.doc()?.status ?? 'Draft');
  protected readonly editable = computed(() => this.status() === 'Draft' && this.session.can(`${this.resource()}.${this.isNew() ? 'create' : 'edit'}`, SALES_MODULE));
  protected readonly number = computed(() => {
    const d = this.doc();
    return d ? displayNumber(d) : this.i18n.t(`sales.${this.kind()}New`);
  });
  protected readonly typeInfo = computed(() => this.types.info(this.typeKey()));
  protected readonly canDecide = computed(() => this.approvals().some((a) => a.status === 'Pending' && a.canDecide));
  protected readonly isDirect = computed(() => this.kind() === 'invoice' && (this.doc() ? this.doc()!.kind === 'Direct' : this.direct() === '1' || this.direct() === 'true'));

  protected readonly form = inject(FormBuilder).nonNullable.group({
    documentDate: [todayIso(), Validators.required],
    branchId: ['', Validators.required],
    customerId: new FormControl<string | null>(null),
    salesRepId: new FormControl<string | null>(null),
    priceListId: new FormControl<string | null>(null),
    currencyCode: new FormControl<string | null>(null),
    exchangeRate: new FormControl<number | null>(null),
    warehouseId: new FormControl<string | null>(null),
    pricesIncludeTax: [false],
    documentDiscountPercent: new FormControl<number | null>(null, [Validators.min(0), Validators.max(100)]),
    validUntil: new FormControl<string | null>(null),
    expectedDate: new FormControl<string | null>(null),
    dueDate: new FormControl<string | null>(null),
    customerReference: ['', Validators.maxLength(100)],
    buyerName: ['', Validators.maxLength(200)],
    buyerTaxNumber: ['', Validators.maxLength(30)],
    notes: [''],
    lines: new FormArray<SalesLineForm>([salesLineForm()]),
    payments: new FormArray<PaymentForm>([]),
  });
  protected readonly dirty = dirtyCounter(this.form);
  /** Bumped on every change of the form, so the totals, the credit and the taxes follow. */
  private readonly tick = signal(0);
  private pricing = false;
  private readonly repricing = new Map<SalesLineForm, ReturnType<typeof setTimeout>>();

  // ---- Derived -------------------------------------------------------------------------------

  protected readonly value = computed(() => {
    this.tick();
    return this.form.getRawValue();
  });
  protected readonly branchId = computed(() => this.value().branchId || null);
  protected readonly companyId = computed(() => this.branches.branches().find((b) => b.id === this.branchId())?.companyId ?? this.doc()?.companyId ?? this.branches.company()?.id ?? null);
  protected readonly company = computed(() => this.branches.companies().find((c) => c.id === this.companyId()) ?? this.branches.company());
  protected readonly baseCurrency = computed(() => this.company()?.baseCurrency ?? 'EGP');
  protected readonly currency = computed(() => this.value().currencyCode || this.doc()?.currencyCode || this.baseCurrency());
  protected readonly decimals = computed(() => currencyDecimals(this.currency()));
  protected readonly walkIn = computed(() => this.isDirect() && !this.value().customerId);
  protected readonly lineContext = computed(() => ({ companyId: this.companyId(), branchId: this.branchId(), country: this.company()?.country ?? null, currency: this.currency(), date: this.value().documentDate }));
  protected readonly columns = computed(() => {
    const kind = this.kind();
    const records = () => this.doc()?.lines ?? [];
    // A posted document whose lines all name an item needs no description column: the item cell names it.
    const description = this.editable() || records().some((l) => !l.itemId);
    const base = salesLineColumns({ warehouse: (kind === 'order' || this.isDirect()) && this.editable(), decimals: this.decimals(), description, readonly: !this.editable() });
    const posted = this.status() === 'Posted' || this.status() === 'Cancelled';
    if (kind === 'order' && posted) {
      // The delivery progress right after the quantity it measures.
      const at = base.findIndex((c) => c.field === 'quantity') + 1;
      return [...base.slice(0, at), ...salesRecordColumns('order', records), ...base.slice(at)];
    }
    if (kind === 'invoice' && posted) return [...base, ...salesRecordColumns('invoice', records)];
    return base;
  });
  protected readonly priceListOptions = computed<SelectOption<string>[]>(() => {
    this.i18n.locale();
    return this.names
      .priceLists()
      .filter((l) => l.isActive || l.id === this.value().priceListId)
      .map((l) => ({ value: l.id, label: `${l.code} · ${this.i18n.name(l)}`, hint: l.currencyCode, icon: 'tags' }));
  });
  protected readonly branchOptions = computed<SelectOption<string>[]>(() => this.branches.activeBranches().map((b) => ({ value: b.id, label: this.i18n.name(b), icon: 'map-marker' })));

  /** The client's figures while typing (the server's replace them once saved). */
  protected readonly liveTotals = computed(() => {
    const v = this.value();
    const decimals = this.decimals();
    let gross = 0;
    let net = 0;
    for (const line of v.lines) {
      const a = pricedLineAmounts(line, decimals);
      gross += a.gross;
      net += a.net;
    }
    const documentDiscount = roundTo(net * ((v.documentDiscountPercent ?? 0) / 100), decimals);
    return { gross: roundTo(gross, decimals), discount: roundTo(gross - net + documentDiscount, decimals), net: roundTo(net - documentDiscount, decimals) };
  });
  private readonly taxRequest = computed<TaxDocumentRequest | null>(() => {
    const v = this.value();
    const companyId = this.companyId();
    if (!this.editable() || !companyId || (!this.isNew() && this.dirty.count() === 0 && !this.linesDirty())) return null;
    const lines = v.lines
      .map((l, index) => ({ l, index }))
      .filter(({ l }) => (l.itemId || l.description.trim()) && (l.quantity ?? 0) > 0 && l.unitPrice !== null && !l.isFree);
    return {
      companyId,
      branchId: v.branchId || null,
      date: v.documentDate,
      direction: 'Output',
      currencyCode: this.currency(),
      partnerId: v.customerId,
      pricesIncludeTax: v.pricesIncludeTax,
      useCompanyDefaultCategory: true,
      documentDiscount: v.documentDiscountPercent ? { percent: v.documentDiscountPercent } : null,
      lines: lines.map(({ l, index }) => {
        const amounts = pricedLineAmounts(l, 5);
        return {
          key: String(index),
          quantity: l.quantity ?? 0,
          unitPrice: l.unitPrice ?? 0,
          discountAmount: amounts.discount > 0 ? amounts.discount : null,
          taxCategoryId: this.names.item(l.itemId)?.taxCategoryId ?? null,
          taxCodeIds: l.taxCodeIds.length ? l.taxCodeIds : null,
        };
      }),
    };
  });
  protected readonly taxes = taxPreview(this.taxRequest);

  /** The totals panel: the live preview while editing, the saved document's figures otherwise. */
  protected readonly totals = computed(() => {
    const d = this.doc();
    const preview = this.taxes.result();
    if (this.taxRequest() && preview) {
      const t = totalsFromTaxResult(preview, this.i18n);
      return { subtotal: t.subtotal, discount: t.discount, taxes: t.taxes, total: t.total, live: true };
    }
    if (d && (!this.editable() || (this.dirty.count() === 0 && !this.linesDirty()))) {
      const taxes: TaxTotal[] = [];
      if (d.taxTotal) taxes.push({ code: '', label: this.i18n.t('sales.doc.taxes'), amount: d.taxTotal });
      if (d.withholdingTotal) taxes.push({ code: '', label: this.i18n.t('sales.doc.withholding'), amount: d.withholdingTotal, withholding: true });
      return { subtotal: d.grossTotal, discount: d.discountTotal, taxes, total: d.total, live: false };
    }
    const live = this.liveTotals();
    return { subtotal: live.gross, discount: live.discount, taxes: [] as TaxTotal[], total: live.net, live: true };
  });

  protected readonly exceptions = computed(() => (this.doc() ? documentExceptions(this.doc()!) : []));
  protected readonly quotationState = computed(() => (this.doc() && this.kind() === 'quotation' ? quotationState(this.doc()!, todayIso(), this.settings()?.quotationExpiryAlertDays ?? 3) : null));
  protected readonly quotationTone = computed(() => QUOTATION_TONES[this.quotationState() ?? 'draft']);
  protected readonly deliveryState = computed(() => (this.kind() === 'order' && this.status() === 'Posted' ? orderDeliveryState(this.doc()?.lines ?? []) : null));
  protected readonly deliveryTone = computed(() => DELIVERY_TONES[this.deliveryState() ?? 'none']);
  protected readonly creditTone = computed(() => creditTone(this.doc()?.creditStatus));
  /** Orders and invoices not made from an order are credit-checked (quotations never are). */
  protected readonly creditChecked = computed(() => this.kind() !== 'quotation' && !this.doc()?.orderId && !!this.value().customerId);
  protected readonly collect = computed(() => {
    const d = this.doc();
    return d && this.kind() === 'invoice' && this.session.can('tr.receipts.create') ? collectLink(d) : null;
  });

  // ---- Follow-up actions ---------------------------------------------------------------------

  private can(permission: string): boolean {
    return this.session.can(permission, SALES_MODULE);
  }
  protected readonly canOrder = computed(() => {
    const s = this.quotationState();
    return this.kind() === 'quotation' && this.status() === 'Posted' && (s === 'open' || s === 'expiring' || s === 'accepted') && this.can('sa.orders.create');
  });
  protected readonly canAnswer = computed(() => this.kind() === 'quotation' && this.status() === 'Posted' && !this.doc()?.response && this.can('sa.quotations.edit'));
  protected readonly canRevise = computed(() => this.kind() === 'quotation' && this.status() === 'Posted' && this.can('sa.quotations.edit'));
  protected readonly deliverable = computed(() => (this.doc()?.lines ?? []).filter((l) => l.isStock && (l.progress?.remainingToDeliver ?? 0) > 0));
  protected readonly invoiceable = computed(() => (this.doc()?.lines ?? []).filter((l) => !l.isFree && (l.progress?.remainingToInvoice ?? 0) > 0));
  protected readonly canDeliver = computed(() => this.kind() === 'order' && this.status() === 'Posted' && this.deliverable().length > 0 && this.can('sa.deliveries.create'));
  protected readonly canInvoiceOrder = computed(() => this.kind() === 'order' && this.status() === 'Posted' && this.invoiceable().length > 0 && this.can('sa.invoices.create'));
  protected readonly canClose = computed(() => this.kind() === 'order' && this.status() === 'Posted' && !!this.doc()?.isOpen && this.can('sa.orders.edit'));
  protected readonly canReopen = computed(() => this.kind() === 'order' && this.status() === 'Approved' && this.can('sa.orders.edit'));
  protected readonly returnable = computed(() => (this.doc()?.lines ?? []).filter((l) => l.isStock && !l.isFree && l.quantity - (l.returns?.returned ?? 0) / factor(l) > 0));
  protected readonly canReturn = computed(() => this.kind() === 'invoice' && this.status() === 'Posted' && this.returnable().length > 0 && this.can('sa.returns.create'));
  protected readonly canCredit = computed(() => this.kind() === 'invoice' && this.status() === 'Posted' && !!this.doc()?.customerId && this.can('sa.creditNotes.create'));
  protected readonly closable = computed<ClosableLine[]>(() =>
    (this.doc()?.lines ?? []).filter((l) => (l.progress?.remainingToDeliver ?? 0) > 0 || (!l.isStock && (l.progress?.remainingToInvoice ?? 0) > 0)).map((l) => this.closableLine(l)),
  );

  protected readonly copy = computed(() => {
    const target = this.copying();
    const d = this.doc();
    if (!target || !d) return null;
    const line = (l: SalesDocumentDto['lines'][number], remainingBase: number): CopySourceLine => ({
      lineId: l.id,
      lineNo: l.lineNo,
      label: this.names.itemName(l.itemId, l.description),
      unit: this.names.unitCode(l.itemId, l.unitId),
      remaining: roundTo(remainingBase / factor(l), 6),
    });
    const configs: Record<CopyTarget, { titleKey: string; actionKey: string; hintKey: string | null; fields: CopyField[]; lines: CopySourceLine[]; defaults: Partial<CopyResult> }> = {
      order: {
        titleKey: 'sales.copy.toOrder',
        actionKey: 'sales.copy.createOrder',
        hintKey: 'sales.copy.toOrderHint',
        fields: ['warehouse', 'expectedDate'],
        lines: d.lines.filter((l) => !l.isFree).map((l) => line(l, l.baseQuantity)),
        defaults: { warehouseId: d.warehouseId },
      },
      delivery: {
        titleKey: 'sales.copy.toDelivery',
        actionKey: 'sales.copy.createDelivery',
        hintKey: 'sales.copy.toDeliveryHint',
        fields: ['warehouse', 'shipping'],
        lines: this.deliverable().map((l) => line(l, l.progress!.remainingToDeliver)),
        defaults: { warehouseId: d.warehouseId ?? this.deliverable()[0]?.warehouseId ?? null },
      },
      invoice: {
        titleKey: 'sales.copy.toInvoice',
        actionKey: 'sales.copy.createInvoice',
        hintKey: this.settings()?.invoiceBeforeDelivery ? null : 'sales.copy.toInvoiceHint',
        fields: ['dueDate'],
        lines: this.invoiceable().map((l) => line(l, l.progress!.remainingToInvoice)),
        defaults: {},
      },
      return: {
        titleKey: 'sales.copy.toReturn',
        actionKey: 'sales.copy.createReturn',
        hintKey: 'sales.copy.toReturnHint',
        fields: ['warehouse', 'inspection', 'reason'],
        lines: this.returnable().map((l) => line(l, l.baseQuantity - (l.returns?.returned ?? 0))),
        defaults: { warehouseId: d.warehouseId, toInspection: this.settings()?.returnsToInspection ?? false },
      },
    };
    const c = configs[target];
    return { ...c, title: this.i18n.t(c.titleKey), action: this.i18n.t(c.actionKey), hint: c.hintKey ? this.i18n.t(c.hintKey) : null };
  });

  protected readonly runCopy = async (r: CopyResult): Promise<void> => {
    const d = this.doc()!;
    const target = this.copying();
    let made: CopiedDraft;
    let path: string;
    switch (target) {
      case 'order':
        made = await this.api.orderFromQuotation(d.id, { documentDate: r.documentDate, warehouseId: r.warehouseId, expectedDate: r.expectedDate, lines: r.lines });
        path = '/sales/orders';
        break;
      case 'delivery':
        made = await this.api.deliveryFromOrder(d.id, { documentDate: r.documentDate, warehouseId: r.warehouseId, lines: r.lines, shippingAddress: r.shippingAddress, carrier: r.carrier });
        path = '/sales/deliveries';
        break;
      case 'invoice':
        made = await this.api.invoiceFromOrder(d.id, { documentDate: r.documentDate, dueDate: r.dueDate, lines: r.lines });
        path = '/sales/invoices';
        break;
      case 'return':
        made = await this.api.returnFromInvoice(d.id, { documentDate: r.documentDate, warehouseId: r.warehouseId, toInspection: r.toInspection, reason: r.reason, lines: r.lines });
        path = '/sales/returns';
        break;
      default:
        return;
    }
    this.notify.success('sales.copy.created', { number: made.draftReference });
    await this.router.navigate([path, made.id]);
  };

  constructor() {
    void this.types.load().catch(() => undefined);
    void this.names.loadPriceLists();
    void this.names.loadReps();
    void this.names.loadWarehouses();
    effect(() => {
      const id = this.id();
      this.kind();
      untracked(() => {
        if (!id || id === 'new') this.startNew();
        else void this.load();
      });
    });
    // The company's sales settings: validity days, prices with tax, what happens to exceptions.
    effect(() => {
      const companyId = this.companyId();
      if (!companyId || !this.session.can('sa.setup.view', SALES_MODULE)) return;
      untracked(() => void this.api.settings(companyId).then((s) => this.applySettings(s)).catch(() => undefined));
    });
    // A new document starts in the branch the user works in.
    effect(() => {
      const branch = this.branches.branch();
      if (branch && untracked(() => this.isNew() && !this.form.controls.branchId.value)) {
        untracked(() => {
          this.form.controls.branchId.setValue(branch.id);
          this.dirty.markPristine();
        });
      }
    });
    effect(() => {
      const number = this.number();
      untracked(() => this.page.setTitle(number));
    });
    this.form.valueChanges.subscribe(() => this.tick.update((n) => n + 1));
    // The customer's sales profile fills the rep and the price list; their credit follows.
    this.form.controls.customerId.valueChanges.subscribe((id) => {
      if (this.form.enabled) void this.customerChanged(id);
    });
  }

  // ---- Loading -------------------------------------------------------------------------------

  private startNew(): void {
    this.doc.set(null);
    this.approvals.set([]);
    this.links.set([]);
    this.credit.set(null);
    this.einvoice.set(null);
    const today = todayIso();
    const days = this.settings()?.quotationValidityDays ?? 14;
    this.form.reset({
      documentDate: today,
      branchId: this.branches.branch()?.id ?? '',
      customerId: null,
      salesRepId: null,
      priceListId: null,
      currencyCode: this.baseCurrency(),
      exchangeRate: null,
      warehouseId: null,
      pricesIncludeTax: this.settings()?.pricesIncludeTax ?? false,
      documentDiscountPercent: null,
      validUntil: this.kind() === 'quotation' ? addDays(today, days) : null,
      expectedDate: null,
      dueDate: null,
      customerReference: '',
      buyerName: '',
      buyerTaxNumber: '',
      notes: '',
    });
    this.setLines([salesLineForm()]);
    this.form.setControl('payments', new FormArray<PaymentForm>([]));
    this.form.enable();
    this.dirty.markPristine();
    this.linesDirty.set(false);
    const customer = this.customer();
    if (customer) this.form.controls.customerId.setValue(customer);
  }

  protected async load(): Promise<void> {
    const id = this.id();
    if (!id || id === 'new') return;
    this.loadError.set(null);
    this.conflict.set(false);
    try {
      const [doc, approvals, links] = await Promise.all([
        this.api.document(this.kind(), id),
        this.documents.approvals(this.typeKey(), id).catch(() => [] as ApprovalRequestDto[]),
        this.documents.links(this.typeKey(), id).catch(() => [] as LinkGroupDto[]),
      ]);
      this.apply(doc);
      this.approvals.set(approvals);
      this.links.set(links);
      void this.loadCredit();
      if (doc.typeKey !== SALES_TYPES.quotation && doc.status === 'Posted' && this.kind() === 'invoice') {
        void this.api.einvoice(doc.id).then((e) => this.einvoice.set(e)).catch(() => this.einvoice.set(null));
      }
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  private apply(doc: SalesDocumentDto): void {
    this.doc.set(doc);
    void this.names.loadItems(doc.lines.map((l) => l.itemId));
    void this.names.loadPartners([doc.customerId]);
    this.form.reset({
      documentDate: doc.documentDate,
      branchId: doc.branchId,
      customerId: doc.customerId,
      salesRepId: doc.salesRepId,
      priceListId: doc.priceListId,
      currencyCode: doc.currencyCode,
      exchangeRate: doc.exchangeRate,
      warehouseId: doc.warehouseId,
      pricesIncludeTax: doc.pricesIncludeTax,
      documentDiscountPercent: doc.documentDiscountPercent,
      validUntil: doc.validUntil ?? null,
      expectedDate: doc.expectedDate ?? null,
      dueDate: doc.dueDate ?? null,
      customerReference: doc.customerReference ?? '',
      buyerName: doc.buyerName ?? '',
      buyerTaxNumber: doc.buyerTaxNumber ?? '',
      notes: doc.notes ?? '',
    }, { emitEvent: false });
    const lines = doc.lines.map((l) => salesLineForm(l));
    if (doc.status === 'Draft') lines.push(salesLineForm());
    this.setLines(lines);
    this.form.setControl('payments', new FormArray<PaymentForm>((doc.payments ?? []).map((p) => paymentForm(p))));
    if (doc.status === 'Draft' && this.session.can(`${this.resource()}.edit`, SALES_MODULE)) this.form.enable({ emitEvent: false });
    else this.form.disable({ emitEvent: false });
    this.dirty.markPristine();
    this.linesDirty.set(false);
    this.lineErrors.set({});
    this.tick.update((n) => n + 1);
  }

  private setLines(lines: SalesLineForm[]): void {
    const array = new FormArray<SalesLineForm>(lines);
    this.form.setControl('lines', array, { emitEvent: false });
    array.events.subscribe(() => this.linesDirty.set(array.dirty));
  }

  private applySettings(s: SalesSettings): void {
    this.settings.set(s);
    if (this.isNew() && this.dirty.count() === 0) {
      const today = this.form.controls.documentDate.value;
      this.form.patchValue(
        {
          pricesIncludeTax: s.pricesIncludeTax ?? false,
          validUntil: this.kind() === 'quotation' ? addDays(today, s.quotationValidityDays ?? 14) : null,
        },
        { emitEvent: false },
      );
      this.dirty.markPristine();
      this.tick.update((n) => n + 1);
    }
  }

  private async customerChanged(id: string | null): Promise<void> {
    this.credit.set(null);
    if (!id) return;
    void this.names.loadPartners([id]);
    // A new document follows the customer's currency until a line is priced.
    const partner = await this.lookups.partner(id).catch(() => null);
    if (partner?.currencyCode && this.isNew() && !this.form.controls.lines.controls.some((l) => !isBlankSalesLine(l)) && this.form.controls.customerId.value === id) {
      this.form.controls.currencyCode.setValue(partner.currencyCode);
    }
    if (this.session.can('sa.setup.view', SALES_MODULE)) {
      try {
        const profile = await this.api.customerProfile(id);
        if (this.form.controls.customerId.value !== id) return;
        if (profile.salesRepId && !this.form.controls.salesRepId.value) this.form.controls.salesRepId.setValue(profile.salesRepId);
        if (profile.priceListId && !this.form.controls.priceListId.value) this.form.controls.priceListId.setValue(profile.priceListId);
      } catch {
        // The profile is a convenience: without it the server's defaults apply.
      }
    }
    await this.loadCredit();
  }

  /** The customer's credit for this document's amount (base currency). */
  private async loadCredit(): Promise<void> {
    const customerId = this.form.controls.customerId.value;
    const companyId = this.companyId();
    if (!this.creditChecked() || !customerId || !companyId || !this.session.can('sa.orders.view', SALES_MODULE)) {
      this.credit.set(null);
      return;
    }
    const d = this.doc();
    const posted = d && d.status !== 'Draft';
    // A released order already counts among the open orders: only a draft adds its amount.
    const rate = this.form.controls.exchangeRate.value ?? d?.exchangeRate ?? 1;
    const paid = this.form.controls.payments.controls.reduce((sum, p) => sum + (p.controls.amount.value ?? 0), 0);
    const amount = posted ? 0 : roundTo(((d && this.dirty.count() === 0 && !this.linesDirty() ? d.total : this.totals().total) - paid) * rate, 2);
    try {
      this.credit.set(await this.api.customerCredit(customerId, companyId, Math.max(0, amount)));
    } catch {
      this.credit.set(null);
    }
  }

  // ---- Lines ---------------------------------------------------------------------------------

  /** A line took an item: its unit, description, stock flag, and the price the resolver gives it. */
  protected readonly fillItem = async ({ line, item, scan }: LineItemEvent<SalesLineForm>): Promise<void> => {
    this.names.rememberItem(item);
    this.pricing = true;
    line.patchValue({
      unitId: scan?.unitId ?? item.salesUnitId ?? item.baseUnitId,
      quantity: scan?.quantity ?? line.controls.quantity.value ?? 1,
      isStock: item.type === 'Stockable',
      priceEdited: false,
      unitPrice: null,
    });
    this.pricing = false;
    await this.price(line);
  };

  protected cellChanged(change: LineChange<SalesLineForm>): void {
    if (this.pricing) return;
    const line = change.line;
    if (change.field === 'unitPrice') {
      // A price typed by hand is kept (it needs sensitive.editPrice when it differs from the list); clearing it gives it back to the list.
      line.controls.priceEdited.setValue(change.value !== null && change.value !== undefined);
      if (change.value === null || change.value === undefined) this.schedulePrice(line);
    } else if ((change.field === 'quantity' || change.field === 'unitId') && line.controls.itemId.value) {
      this.schedulePrice(line);
    }
  }

  private schedulePrice(line: SalesLineForm): void {
    clearTimeout(this.repricing.get(line));
    this.repricing.set(line, setTimeout(() => void this.price(line), 300));
  }

  /** The server's price resolution for one line (`GET /api/sales/pricing/resolve`); the server prices it again on save. */
  private async price(line: SalesLineForm): Promise<void> {
    const v = line.getRawValue();
    const h = this.form.getRawValue();
    const companyId = this.companyId();
    if (!v.itemId || v.isFree || !companyId || !this.session.can('sa.priceLists.view', SALES_MODULE)) return;
    try {
      const r = await this.api.resolvePrice({
        companyId,
        itemId: v.itemId,
        date: h.documentDate,
        quantity: v.quantity ?? 1,
        unitId: v.unitId,
        currency: this.currency(),
        customerId: h.customerId,
        priceListId: h.priceListId,
        exchangeRate: h.exchangeRate,
      });
      if (line.controls.itemId.value !== v.itemId) return;
      this.pricing = true;
      line.patchValue({
        listPrice: r.listPrice,
        minimumPrice: r.minimumPrice,
        ruleDiscountPercent: r.ruleDiscountPercent,
        ruleDiscountAmount: r.ruleDiscountAmount,
        discountRuleIds: r.discountRuleIds,
        priceSource: r.source,
        ...(line.controls.priceEdited.value ? {} : { unitPrice: r.listPrice }),
      });
      this.pricing = false;
    } catch {
      this.pricing = false;
      // Not priced here: the server resolves the price when the document is saved.
    }
  }

  // ---- Saving --------------------------------------------------------------------------------

  private body(): SaveSalesBody {
    const v = this.form.getRawValue();
    const kind = this.kind();
    const lines = this.form.controls.lines.controls.filter((l) => !isBlankSalesLine(l) && !l.controls.isFree.value);
    return {
      documentDate: v.documentDate,
      branchId: v.branchId,
      customerId: v.customerId,
      salesRepId: v.salesRepId,
      priceListId: v.priceListId,
      currencyCode: v.currencyCode,
      exchangeRate: v.currencyCode && v.currencyCode !== this.baseCurrency() ? v.exchangeRate : null,
      warehouseId: v.warehouseId,
      pricesIncludeTax: v.pricesIncludeTax,
      documentDiscountPercent: v.documentDiscountPercent || null,
      validUntil: kind === 'quotation' ? v.validUntil : null,
      expectedDate: kind === 'order' ? v.expectedDate : null,
      dueDate: kind === 'invoice' ? v.dueDate : null,
      customerReference: v.customerReference.trim() || null,
      notes: v.notes.trim() || null,
      buyerName: this.walkIn() ? v.buyerName.trim() || null : null,
      buyerTaxNumber: this.walkIn() ? v.buyerTaxNumber.trim() || null : null,
      direct: this.isDirect(),
      payments: this.isDirect()
        ? v.payments.filter((p) => p.treasuryAccountId && (p.amount ?? 0) > 0).map((p) => ({ treasuryAccountId: p.treasuryAccountId!, amount: p.amount!, method: p.method, reference: p.reference.trim() || null }))
        : null,
      rowVersion: this.doc()?.rowVersion ?? null,
      lines: lines.map((line) => {
        const l = line.getRawValue();
        return {
          id: l.id,
          itemId: l.itemId,
          description: l.description.trim() || null,
          unitId: l.unitId,
          quantity: l.quantity ?? 0,
          // An item's price the user did not type is the server's to resolve (a typed one needs sensitive.editPrice).
          unitPrice: !l.itemId || l.priceEdited ? l.unitPrice : null,
          discountPercent: l.discountPercent || null,
          taxCodeIds: l.taxCodeIds.length ? l.taxCodeIds : null,
          warehouseId: l.warehouseId,
          isFree: false,
        };
      }),
    };
  }

  /** Saves; resolves true when everything (with the custom fields) is stored. */
  protected async save(): Promise<boolean> {
    if (!this.editable()) return true;
    const fieldsOk = this.customFields()?.validate() ?? true;
    if (this.form.invalid || !fieldsOk) {
      this.form.markAllAsTouched();
      this.failures.update((n) => n + 1);
      this.saveError.set(this.i18n.t('errors.VALIDATION_FAILED'));
      return false;
    }
    if (!this.form.controls.lines.controls.some((l) => !isBlankSalesLine(l))) {
      this.saveError.set(this.i18n.t('sales.doc.needLines'));
      this.failures.update((n) => n + 1);
      return false;
    }
    this.saveStatus.set('loading');
    this.saveError.set(null);
    this.conflict.set(false);
    this.lineErrors.set({});
    try {
      const current = this.doc();
      const saved = current ? await this.api.updateDocument(this.kind(), current.id, this.body()) : await this.api.createDocument(this.kind(), this.body());
      const fields = await (this.customFields()?.save(saved.id) ?? Promise.resolve(true));
      this.saveStatus.set('success');
      setTimeout(() => this.saveStatus.set('idle'), 1200);
      if (!current) {
        this.notify.success('sales.doc.created', { number: displayNumber(saved) });
        await this.router.navigate([LISTS[this.kind()], saved.id], { replaceUrl: true });
      } else {
        this.apply(saved);
        void this.loadCredit();
        if (fields) this.notify.success('sales.doc.saved');
      }
      return fields;
    } catch (failure) {
      this.saveStatus.set('idle');
      this.failures.update((n) => n + 1);
      if (isApiError(failure, 'CONCURRENCY_CONFLICT')) {
        this.conflict.set(true);
        return false;
      }
      this.lineErrors.set(serverErrorPaths(failure));
      if (applyServerErrors(this.form, failure)) this.saveError.set(this.i18n.t('errors.VALIDATION_FAILED'));
      else this.saveError.set(this.describeSave(failure));
      return false;
    }
  }

  /** A refused save in words: below the minimum or a discount above the role's limit say what to do. */
  private describeSave(failure: unknown): string {
    const error = ApiError.from(failure);
    if (error.code === 'PERMISSION_DENIED' && error.details['permission'] === SALES_SENSITIVE.editPrice) return this.i18n.t('sales.doc.needEditPrice');
    return this.errors.describe(failure);
  }

  /** Submit and Post save pending edits first; a credit limit that blocks stops them here with its figures. */
  protected readonly beforeAction = async (): Promise<boolean> => {
    if (this.editable() && (this.dirty.count() > 0 || this.linesDirty() || this.isNew()) && !(await this.save())) return false;
    if (!this.creditChecked() || this.session.can(SALES_SENSITIVE.exceedCreditLimit)) return true;
    await this.loadCredit();
    const c = this.credit();
    if (c && c.policy.mode === 'Block' && (c.check.exceedsAmount || c.check.exceedsDays)) {
      this.blocked.set(c);
      return false;
    }
    return true;
  };

  protected discard(): void {
    const doc = this.doc();
    if (doc) this.apply(doc);
    else this.startNew();
  }

  hasUnsavedChanges(): boolean {
    return this.editable() && (this.dirty.count() > 0 || this.linesDirty());
  }

  protected async afterLifecycle(): Promise<void> {
    await this.load();
    await this.chatter()?.reload();
  }

  protected leave(): void {
    void this.router.navigateByUrl(LISTS[this.kind()]);
  }

  // ---- Follow-ups ----------------------------------------------------------------------------

  protected async revise(): Promise<void> {
    const d = this.doc();
    if (!d) return;
    this.busy.set('revise');
    try {
      const revision = await this.api.reviseQuotation(d.id);
      this.notify.success('sales.quotations.revised', { number: displayNumber(revision) });
      await this.router.navigate(['/sales/quotations', revision.id]);
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.busy.set(null);
    }
  }

  protected async reopen(): Promise<void> {
    const d = this.doc();
    if (!d) return;
    this.busy.set('reopen');
    try {
      this.apply(await this.api.reopenOrder(d.id));
      this.notify.success('sales.orders.reopened');
      await this.chatter()?.reload();
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.busy.set(null);
    }
  }

  protected answered(doc: SalesDocumentDto): void {
    this.apply(doc);
    this.notify.success('sales.quotations.answerSaved');
    void this.chatter()?.reload();
  }

  protected closed(doc: SalesDocumentDto): void {
    this.apply(doc);
    this.notify.success('sales.orders.closedDone');
    void this.chatter()?.reload();
  }

  protected creditNote(): void {
    void this.router.navigate(['/sales/credit-notes/new'], { queryParams: { invoice: this.doc()?.id } });
  }

  private closableLine(l: SalesDocumentDto['lines'][number]): ClosableLine {
    return { id: l.id, lineNo: l.lineNo, label: this.names.itemName(l.itemId, l.description) };
  }
}

/** A line's unit factor: base quantity per unit of the line. */
function factor(l: { quantity: number; baseQuantity: number }): number {
  return l.quantity > 0 && l.baseQuantity > 0 ? l.baseQuantity / l.quantity : 1;
}
