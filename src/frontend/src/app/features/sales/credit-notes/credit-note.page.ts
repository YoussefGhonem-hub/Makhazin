import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { FormArray, FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { DocumentsApi } from '../../../core/api/api-documents';
import { isApiError } from '../../../core/api/api-error';
import { SalesApi } from '../../../core/api/api-sales';
import type { CreditNoteDto, CreditNoteLineKind, SalesDocumentDto, SaveCreditNoteBody } from '../../../core/api/api-sales.types';
import type { ApprovalRequestDto, LinkGroupDto } from '../../../core/api/api-types';
import { ErrorMessages, applyServerErrors, serverErrorPaths } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { currencyDecimals, roundTo } from '../../../core/i18n/format';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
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
import { DocumentTotals, type TaxTotal } from '../../../shared/document/document-totals';
import { DocumentTypes } from '../../../shared/document/document-types';
import { displayNumber } from '../../../shared/document/lifecycle';
import { LineEditor } from '../../../shared/lines/line-editor';
import type { LineColumn } from '../../../shared/lines/line-editor.types';
import { MkButton } from '../../../shared/ui/button';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { Field } from '../../../shared/ui/form/field';
import { FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { SaveBar } from '../../../shared/ui/save-bar';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, type ViewState } from '../../../shared/ui/state-switcher';
import type { SubmitStatus } from '../../../shared/ui/submit-button';
import { dirtyCounter } from '../../../shared/util/loadable';
import { EInvoiceChip } from '../documents/doc-panels';
import { SALES_MODULE, SALES_TYPES } from '../sales.access';
import { SalesJournal } from '../shared/sales-journal';
import { SalesNames } from '../shared/sales-names';
import { todayIso } from '../shared/sales-rules';

type NoteLineForm = FormGroup<{
  id: FormControl<string | null>;
  kind: FormControl<CreditNoteLineKind>;
  invoiceLineId: FormControl<string | null>;
  itemId: FormControl<string | null>;
  description: FormControl<string>;
  quantity: FormControl<number | null>;
  unitPrice: FormControl<number | null>;
  taxCodeIds: FormControl<string[]>;
}>;

function noteLine(l: Partial<ReturnType<NoteLineForm['getRawValue']>> = {}): NoteLineForm {
  return new FormGroup({
    id: new FormControl<string | null>(l.id ?? null),
    kind: new FormControl<CreditNoteLineKind>(l.kind ?? 'PriceAdjustment', { nonNullable: true }),
    invoiceLineId: new FormControl<string | null>(l.invoiceLineId ?? null),
    itemId: new FormControl<string | null>(l.itemId ?? null),
    description: new FormControl(l.description ?? '', { nonNullable: true, validators: [Validators.maxLength(300)] }),
    quantity: new FormControl<number | null>(l.quantity ?? null, [Validators.min(0)]),
    unitPrice: new FormControl<number | null>(l.unitPrice ?? null, [Validators.min(0)]),
    taxCodeIds: new FormControl<string[]>(l.taxCodeIds ?? [], { nonNullable: true }),
  });
}

const blankNote = (l: NoteLineForm) => !l.controls.invoiceLineId.value && !l.controls.description.value.trim() && !l.controls.unitPrice.value;

/**
 * A credit note (`/sales/credit-notes/new?invoice=` and `/:id`, ADR 0014 §10): made by a posted return (its lines at the invoice's net
 * prices, read-only), or typed against an invoice for a price adjustment — per invoice line, an amount per unit off — or a free amount.
 * Approved and posted like any sales document: Sales returns or discounts and the Output VAT taken back, against the customer, applied to
 * the invoice (never above what remains of it); its own e-invoice state.
 */
@Component({
  selector: 'mk-sales-credit-note-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslatePipe,
    DocumentPage,
    DocumentActions,
    DocumentLinks,
    DocumentTotals,
    ApprovalHistory,
    Attachments,
    Chatter,
    CustomFields,
    LineEditor,
    SalesJournal,
    EInvoiceChip,
    FormSection,
    Field,
    MkInput,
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
        <mk-document-page [number]="number()" [status]="status()" [approval]="typeInfo()?.supportsApproval ?? true">
          <ng-container mkDocActions>
            @if (doc(); as d) {
              <mk-document-actions
                [typeKey]="type"
                [documentId]="d.id"
                [status]="d.status"
                [number]="number()"
                resource="sa.creditNotes"
                [module]="MODULE"
                [supportsApproval]="typeInfo()?.supportsApproval ?? true"
                [supportsPosting]="true"
                [supportsCancellation]="true"
                [canDecide]="canDecide()"
                [beforeAction]="saveFirst"
                (changed)="afterLifecycle()"
                (deleted)="leave()"
                (activity)="chatter()?.reload()"
              />
            }
          </ng-container>
          <ng-container mkSmartButtons>
            @if (invoiceId(); as inv) {
              <a class="smart" [routerLink]="['/sales/invoices', inv]"><mk-icon name="receipt" [size]="16" />{{ 'sales.creditNotes.invoice' | t }}</a>
            }
            @if (doc()?.returnId; as ret) {
              <a class="smart" [routerLink]="['/sales/returns', ret]"><mk-icon name="rotate-ccw" [size]="16" />{{ 'sales.creditNotes.return' | t }}</a>
            }
            @if (doc()?.status === 'Posted') {
              <mk-einvoice-chip [status]="doc()?.eInvoiceStatus" />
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
            <mk-form-section [title]="'sales.doc.header' | t">
              <mk-field for="documentDate" [label]="'sales.doc.date' | t" [control]="form.controls.documentDate" required>
                <mk-date-picker inputId="documentDate" formControlName="documentDate" [readonly]="!editable()" [clearable]="false" />
              </mk-field>
              <div class="fact"><span class="label">{{ 'sales.doc.customer' | t }}</span><span>{{ names.customer(value().customerId) }}</span></div>
              <div class="fact"><span class="label">{{ 'sales.doc.currency' | t }}</span><bdi dir="ltr">{{ currency() }}</bdi></div>
              <mk-field for="reason" class="wide" [label]="'sales.creditNotes.reason' | t" [control]="form.controls.reason">
                <input mkInput id="reason" formControlName="reason" [readonly]="!editable()" dir="auto" />
              </mk-field>
              <mk-field for="notes" class="wide" [label]="'sales.doc.notes' | t" [control]="form.controls.notes">
                <textarea mkInput autosize id="notes" formControlName="notes" rows="2" [readonly]="!editable()" dir="auto"></textarea>
              </mk-field>
            </mk-form-section>
            @if (editable() && fromInvoice()) {
              <p class="hint"><mk-icon name="info-circle" [size]="16" />{{ 'sales.creditNotes.adjustHint' | t }}</p>
            }
          </form>

          <mk-line-editor
            mkDocLines
            [lines]="form.controls.lines"
            [columns]="columns()"
            [newLine]="newLine"
            [context]="{ companyId: doc()?.companyId ?? null, currency: currency(), date: value().documentDate }"
            [readonly]="!editable()"
            [records]="doc()?.lines ?? null"
            [isBlank]="blank"
            [serverErrors]="lineErrors()"
            titleKey="sales.lines.title"
          />

          <mk-document-totals mkDocTotals [currency]="currency()" [subtotal]="totals().subtotal" [taxes]="totals().taxes" [total]="totals().total" />

          <div mkDocBelow class="below">
            @if (doc(); as d) {
              <mk-sales-journal [typeKey]="type" [documentId]="d.id" [status]="d.status" [currency]="baseCurrency()" />
            }
            @if (approvals().length) {
              <mk-approval-history [requests]="approvals()" [currency]="currency()" />
            }
            <mk-custom-fields #customFields [entityType]="type" [entityId]="doc()?.id ?? null" [readonly]="!editable()" />
          </div>

          <div mkChatter class="aside">
            @if (doc(); as d) {
              <mk-attachments [entityType]="type" [entityId]="d.id" [readonly]="d.status === 'Cancelled'" (changed)="chatter()?.reload()" />
              <mk-chatter #timeline [entityType]="type" [entityId]="d.id" />
            } @else {
              <p class="aside-hint">{{ 'sales.doc.saveFirst' | t }}</p>
            }
          </div>
        </mk-document-page>

        <mk-save-bar
          [visible]="editable() && (isNew() || dirty.count() > 0 || linesDirty() || saveStatus() !== 'idle')"
          [dirty]="dirty.count() + (linesDirty() ? 1 : 0)"
          [status]="saveStatus()"
          [error]="saveError()"
          [failures]="failures()"
          [label]="isNew() ? ('sales.creditNotes.new' | t) : null"
          [saveLabel]="isNew() ? ('common.create' | t) : null"
          (save)="save()"
          (discard)="discard()"
        />
      </ng-template>
    </mk-state-switcher>
  `,
  styleUrl: '../deliveries/deliveries.scss',
  styles: `
    .hint { display: flex; align-items: center; gap: 8px; margin: 0; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
    .aside-hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .smart { display: inline-flex; align-items: center; gap: 6px; min-block-size: 32px; padding: 4px 12px; border-radius: 999px; border: 1px solid var(--mk-outline-variant); color: var(--mk-on-surface); font: var(--mk-label-l); text-decoration: none; }
    .smart:hover { background: var(--mk-hover-layer); }
  `,
})
export class CreditNotePage {
  private readonly api = inject(SalesApi);
  private readonly documents = inject(DocumentsApi);
  private readonly types = inject(DocumentTypes);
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
  /** `?invoice=<id>`: a price adjustment of that invoice. */
  readonly invoice = input<string | null>(null);

  protected readonly MODULE = SALES_MODULE;
  protected readonly type = SALES_TYPES.creditNote;
  protected readonly doc = signal<CreditNoteDto | null>(null);
  private readonly source = signal<SalesDocumentDto | null>(null);
  protected readonly approvals = signal<ApprovalRequestDto[]>([]);
  protected readonly links = signal<LinkGroupDto[]>([]);
  protected readonly loadError = signal<string | null>(null);
  protected readonly conflict = signal(false);
  protected readonly saveStatus = signal<SubmitStatus>('idle');
  protected readonly saveError = signal<string | null>(null);
  protected readonly failures = signal(0);
  protected readonly lineErrors = signal<Record<string, string>>({});
  protected readonly linesDirty = signal(false);
  private readonly tick = signal(0);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    documentDate: [todayIso(), Validators.required],
    branchId: [''],
    customerId: new FormControl<string | null>(null),
    invoiceId: new FormControl<string | null>(null),
    currencyCode: new FormControl<string | null>(null),
    exchangeRate: new FormControl<number | null>(null),
    reason: ['', Validators.maxLength(500)],
    notes: [''],
    lines: new FormArray<NoteLineForm>([]),
  });
  protected readonly dirty = dirtyCounter(this.form);
  protected readonly newLine = () => noteLine();
  protected readonly blank = blankNote;

  protected readonly value = computed(() => {
    this.tick();
    return this.form.getRawValue();
  });
  protected readonly isNew = computed(() => !this.id() || this.id() === 'new');
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : (this.isNew() && (this.source() || !this.invoice())) || this.doc() ? 'content' : 'loading'));
  protected readonly status = computed(() => this.doc()?.status ?? 'Draft');
  protected readonly editable = computed(() => this.status() === 'Draft' && this.session.can(`sa.creditNotes.${this.isNew() ? 'create' : 'edit'}`, SALES_MODULE));
  protected readonly number = computed(() => (this.doc() ? displayNumber(this.doc()!) : this.i18n.t('sales.creditNotes.new')));
  protected readonly typeInfo = computed(() => this.types.info(this.type));
  protected readonly canDecide = computed(() => this.approvals().some((a) => a.status === 'Pending' && a.canDecide));
  protected readonly invoiceId = computed(() => this.value().invoiceId ?? this.doc()?.invoiceId ?? null);
  protected readonly fromInvoice = computed(() => !!this.invoiceId());
  protected readonly currency = computed(() => this.value().currencyCode ?? this.doc()?.currencyCode ?? this.branches.company()?.baseCurrency ?? 'EGP');
  protected readonly baseCurrency = computed(() => this.branches.companies().find((x) => x.id === this.doc()?.companyId)?.baseCurrency ?? this.branches.company()?.baseCurrency ?? 'EGP');
  private readonly decimals = computed(() => currencyDecimals(this.currency()));

  protected readonly columns = computed<LineColumn<NoteLineForm>[]>(() => {
    const decimals = this.decimals();
    const fixed = (line: NoteLineForm) => line.controls.kind.value === 'Return';
    return [
      { field: 'description', headerKey: 'lines.description', kind: 'text', mobile: 'main', readonly: (l) => fixed(l) || !!l.controls.invoiceLineId.value },
      { field: 'kind', headerKey: 'sales.creditNotes.kind', kind: 'computed', width: '130px', value: (l) => this.i18n.t(`sales.creditNotes.kinds.${l.controls.kind.value}`) },
      { field: 'quantity', headerKey: 'lines.quantity', kind: 'quantity', width: '100px', min: 0, readonly: fixed },
      { field: 'unitPrice', headerKey: 'sales.creditNotes.unitAmount', kind: 'money', width: '130px', min: 0, readonly: fixed },
      { field: 'taxCodeIds', headerKey: 'lines.tax', kind: 'tax', width: '130px', readonly: (l) => fixed(l) || !!l.controls.invoiceLineId.value },
      { field: 'net', headerKey: 'lines.net', kind: 'computed', format: 'money', width: '120px', total: true, value: (l) => roundTo((l.controls.quantity.value ?? 0) * (l.controls.unitPrice.value ?? 0), decimals) },
    ];
  });

  protected readonly totals = computed(() => {
    const d = this.doc();
    if (d && this.dirty.count() === 0 && !this.linesDirty()) {
      const taxes: TaxTotal[] = d.taxTotal ? [{ code: '', label: this.i18n.t('sales.doc.taxes'), amount: d.taxTotal }] : [];
      if (d.withholdingTotal) taxes.push({ code: '', label: this.i18n.t('sales.doc.withholding'), amount: d.withholdingTotal, withholding: true });
      return { subtotal: d.netTotal, taxes, total: d.total };
    }
    this.tick();
    const net = roundTo(this.form.controls.lines.controls.reduce((s, l) => s + (l.controls.quantity.value ?? 0) * (l.controls.unitPrice.value ?? 0), 0), this.decimals());
    return { subtotal: net, taxes: [] as TaxTotal[], total: net };
  });

  constructor() {
    void this.types.load().catch(() => undefined);
    effect(() => {
      const id = this.id();
      const invoice = this.invoice();
      untracked(() => {
        if (!id || id === 'new') void this.startNew(invoice);
        else void this.load();
      });
    });
    effect(() => {
      const number = this.number();
      untracked(() => this.page.setTitle(number));
    });
    this.form.valueChanges.subscribe(() => this.tick.update((n) => n + 1));
  }

  /** A new note: against an invoice, one price-adjustment line per invoice line (zero until typed). */
  private async startNew(invoiceId: string | null): Promise<void> {
    this.doc.set(null);
    this.loadError.set(null);
    this.form.reset({ documentDate: todayIso(), branchId: this.branches.branch()?.id ?? '', customerId: null, invoiceId: null, currencyCode: null, exchangeRate: null, reason: '', notes: '' });
    this.setLines([noteLine()]);
    if (!invoiceId) {
      this.dirty.markPristine();
      return;
    }
    try {
      const inv = await this.api.document('invoice', invoiceId);
      await this.names.loadItems(inv.lines.map((l) => l.itemId));
      this.source.set(inv);
      void this.names.loadPartners([inv.customerId]);
      this.form.patchValue({ branchId: inv.branchId, customerId: inv.customerId, invoiceId: inv.id, currencyCode: inv.currencyCode, exchangeRate: inv.exchangeRate, reason: '' });
      const lines = inv.lines
        .filter((l) => !l.isFree)
        .map((l) => noteLine({ kind: 'PriceAdjustment', invoiceLineId: l.id, itemId: l.itemId, description: `${l.lineNo} · ${l.description ?? this.names.itemName(l.itemId)}`, quantity: l.quantity, unitPrice: null, taxCodeIds: l.taxCodeIds ?? [] }));
      this.setLines([...lines, noteLine()]);
      this.dirty.markPristine();
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  protected async load(): Promise<void> {
    const id = this.id();
    if (!id || id === 'new') return this.startNew(this.invoice());
    this.loadError.set(null);
    this.conflict.set(false);
    try {
      const [doc, approvals, links] = await Promise.all([
        this.api.creditNote(id),
        this.documents.approvals(this.type, id).catch(() => [] as ApprovalRequestDto[]),
        this.documents.links(this.type, id).catch(() => [] as LinkGroupDto[]),
      ]);
      this.apply(doc);
      this.approvals.set(approvals);
      this.links.set(links);
      void this.names.loadPartners([doc.customerId]);
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  private apply(doc: CreditNoteDto): void {
    this.doc.set(doc);
    this.form.reset(
      { documentDate: doc.documentDate, branchId: doc.branchId, customerId: doc.customerId, invoiceId: doc.invoiceId, currencyCode: doc.currencyCode, exchangeRate: doc.exchangeRate, reason: doc.reason ?? '', notes: doc.notes ?? '' },
      { emitEvent: false },
    );
    const lines = doc.lines.map((l) => noteLine({ id: l.id, kind: l.kind, invoiceLineId: l.invoiceLineId, itemId: l.itemId, description: l.description ?? '', quantity: l.quantity, unitPrice: l.unitPrice, taxCodeIds: l.taxCodeIds ?? [] }));
    if (doc.status === 'Draft') lines.push(noteLine());
    this.setLines(lines);
    if (doc.status === 'Draft' && this.session.can('sa.creditNotes.edit', SALES_MODULE)) this.form.enable({ emitEvent: false });
    else this.form.disable({ emitEvent: false });
    this.dirty.markPristine();
    this.linesDirty.set(false);
    this.lineErrors.set({});
    this.tick.update((n) => n + 1);
  }

  private setLines(lines: NoteLineForm[]): void {
    const array = new FormArray<NoteLineForm>(lines);
    this.form.setControl('lines', array, { emitEvent: false });
    array.events.subscribe(() => this.linesDirty.set(array.dirty));
  }

  private body(): SaveCreditNoteBody {
    const v = this.form.getRawValue();
    return {
      documentDate: v.documentDate,
      branchId: v.branchId,
      customerId: v.customerId,
      invoiceId: v.invoiceId,
      currencyCode: v.currencyCode,
      exchangeRate: v.exchangeRate,
      reason: v.reason.trim() || null,
      notes: v.notes.trim() || null,
      rowVersion: this.doc()?.rowVersion ?? null,
      refunds: this.doc()?.refunds?.map((r) => ({ treasuryAccountId: r.treasuryAccountId, amount: r.amount, method: r.method, reference: r.reference })) ?? null,
      lines: this.form.controls.lines.controls
        .filter((l) => !blankNote(l) && (l.controls.kind.value === 'Return' || (l.controls.unitPrice.value ?? 0) > 0))
        .map((line) => {
          const l = line.getRawValue();
          return {
            id: l.id,
            kind: l.kind,
            invoiceLineId: l.invoiceLineId,
            itemId: l.itemId,
            description: l.invoiceLineId ? null : l.description.trim() || null,
            quantity: l.quantity ?? 0,
            unitPrice: l.unitPrice ?? 0,
            taxCodeIds: l.invoiceLineId || !l.taxCodeIds.length ? null : l.taxCodeIds,
          };
        }),
    };
  }

  protected async save(): Promise<boolean> {
    if (!this.editable()) return true;
    const fieldsOk = this.customFields()?.validate() ?? true;
    const body = this.body();
    if (this.form.invalid || !fieldsOk) {
      this.form.markAllAsTouched();
      this.failures.update((n) => n + 1);
      this.saveError.set(this.i18n.t('errors.VALIDATION_FAILED'));
      return false;
    }
    if (!body.lines.length) {
      this.failures.update((n) => n + 1);
      this.saveError.set(this.i18n.t('sales.creditNotes.needAmount'));
      return false;
    }
    this.saveStatus.set('loading');
    this.saveError.set(null);
    this.conflict.set(false);
    try {
      const current = this.doc();
      const saved = current ? await this.api.updateCreditNote(current.id, body) : await this.api.createCreditNote(body);
      await this.customFields()?.save(saved.id);
      this.saveStatus.set('success');
      setTimeout(() => this.saveStatus.set('idle'), 1200);
      if (!current) {
        this.notify.success('sales.doc.created', { number: displayNumber(saved) });
        await this.router.navigate(['/sales/credit-notes', saved.id], { replaceUrl: true });
      } else {
        this.apply(saved);
        this.notify.success('sales.doc.saved');
      }
      return true;
    } catch (failure) {
      this.saveStatus.set('idle');
      this.failures.update((n) => n + 1);
      if (isApiError(failure, 'CONCURRENCY_CONFLICT')) {
        this.conflict.set(true);
        return false;
      }
      this.lineErrors.set(serverErrorPaths(failure));
      if (applyServerErrors(this.form, failure)) this.saveError.set(this.i18n.t('errors.VALIDATION_FAILED'));
      else this.saveError.set(this.errors.describe(failure));
      return false;
    }
  }

  protected readonly saveFirst = async (): Promise<boolean> => {
    if (!this.editable() || (this.dirty.count() === 0 && !this.linesDirty())) return true;
    return this.save();
  };

  protected discard(): void {
    const d = this.doc();
    if (d) this.apply(d);
    else void this.startNew(this.invoice());
  }

  hasUnsavedChanges(): boolean {
    return this.editable() && (this.dirty.count() > 0 || this.linesDirty());
  }

  protected async afterLifecycle(): Promise<void> {
    await this.load();
    await this.chatter()?.reload();
  }

  protected leave(): void {
    void this.router.navigateByUrl('/sales/credit-notes');
  }
}
