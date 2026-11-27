import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormArray, FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import type { BillDto, DebitNoteDto, DebitNoteLineDto, DebitNoteLineKind, SaveDebitNoteBody } from '../../../core/api/api-purchasing.types';
import { currencyDecimals } from '../../../core/i18n/format';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { SENSITIVE } from '../../../core/session/permission-keys';
import { DocumentTotals } from '../../../shared/document/document-totals';
import { displayNumber } from '../../../shared/document/lifecycle';
import { LineCell, LineEditor } from '../../../shared/lines/line-editor';
import type { LineColumn } from '../../../shared/lines/line-editor.types';
import { itemLineAmounts } from '../../../shared/lines/line-math';
import { taxPreview } from '../../../shared/lines/tax-preview';
import { CurrencyPicker, ExchangeRateField, PartnerPicker } from '../../../shared/pickers';
import { SensitiveDirective } from '../../../shared/security/sensitive';
import { Badge } from '../../../shared/ui/chips';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import type { SelectOption } from '../../../shared/ui/options';
import { MkSelect } from '../../../shared/ui/select';
import { PU_TYPES } from '../purchasing.access';
import { docOption, docSearch } from '../shared/doc-search';
import { PuDocShell, PuDocumentPage, todayIso } from '../shared/pu-document';
import { PuJournal } from '../shared/pu-journal';
import { purchaseTaxRequest, purchaseTotals } from '../shared/pu-taxes';
import { linesFromExceptions } from './debit-note-lines';

export type NoteLineForm = FormGroup<{
  id: FormControl<string | null>;
  kind: FormControl<DebitNoteLineKind>;
  billLineId: FormControl<string | null>;
  accountId: FormControl<string | null>;
  description: FormControl<string>;
  quantity: FormControl<number | null>;
  unitPrice: FormControl<number | null>;
  taxCodeIds: FormControl<string[]>;
  costCenterId: FormControl<string | null>;
}>;

function noteLineForm(l: Partial<DebitNoteLineDto> & { taxCodeIds?: string[] | null } = {}, kind: DebitNoteLineKind = 'Account'): NoteLineForm {
  return new FormGroup({
    id: new FormControl<string | null>(l.id ?? null),
    kind: new FormControl<DebitNoteLineKind>(l.kind ?? kind, { nonNullable: true }),
    billLineId: new FormControl<string | null>(l.billLineId ?? null),
    accountId: new FormControl<string | null>(l.accountId ?? null),
    description: new FormControl(l.description ?? '', { nonNullable: true, validators: [Validators.maxLength(300)] }),
    quantity: new FormControl<number | null>(l.quantity ?? 1, [Validators.min(0)]),
    unitPrice: new FormControl<number | null>(l.unitPrice ?? null, [Validators.min(0)]),
    taxCodeIds: new FormControl<string[]>(l.taxCodeIds ?? [], { nonNullable: true }),
    costCenterId: new FormControl<string | null>(null),
  });
}

const blank = (l: NoteLineForm) => {
  const v = l.getRawValue();
  return !v.billLineId && !v.accountId && !v.description.trim() && !v.unitPrice;
};

/**
 * A vendor debit note (ADR 0013 §8, `/purchasing/debit-notes/:id`): the vendor's credit for goods
 * returned after billing (made by the return), a price difference on a bill line, or an amount on
 * an account (a rebate), with the input VAT reversed. Against a bill it settles with it, may not
 * exceed it, and resolves the bill's payment hold. From a held bill its lines are suggested from
 * the match exceptions.
 */
@Component({
  selector: 'mk-pu-debit-note-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslatePipe,
    SensitiveDirective,
    PuDocShell,
    PuJournal,
    LineEditor,
    LineCell,
    DocumentTotals,
    FormSection,
    EnterNext,
    Field,
    MkInput,
    MkSelect,
    MkDatePicker,
    Badge,
    Icon,
    PartnerPicker,
    CurrencyPicker,
    ExchangeRateField,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-pu-doc-shell [page]="this">
      <ng-container puSmart>
        @if (doc()?.billId; as billId) {
          <a class="chip" [routerLink]="[billRoute, billId]"><mk-icon name="receipt" [size]="16" />{{ 'purchasing.types.bill' | t }}</a>
        }
        @if (doc()?.returnId; as returnId) {
          <a class="chip" [routerLink]="[returnRoute, returnId]"><mk-icon name="package-minus" [size]="16" />{{ 'purchasing.types.return' | t }}</a>
        }
      </ng-container>
      <ng-container puBanners>
        @if (editable()) {
          <p class="help"><mk-icon name="info-circle" [size]="16" />{{ 'purchasing.debitNote.help' | t }}</p>
        }
      </ng-container>

      <form puHeader mkEnterNext [formGroup]="form" (ngSubmit)="save()" novalidate>
        <mk-form-section [title]="'purchasing.debitNote.header' | t">
          <mk-field for="dn-vendor" [label]="'purchasing.fields.vendor' | t" [control]="form.controls.vendorId" required>
            <mk-partner-picker inputId="dn-vendor" formControlName="vendorId" role="Vendor" [readonly]="!editable() || !!form.controls.billId.value" />
          </mk-field>
          <mk-field for="dn-bill" [label]="'purchasing.types.bill' | t" [control]="form.controls.billId" [hint]="'purchasing.debitNote.billHint' | t">
            <mk-select inputId="dn-bill" formControlName="billId" [search]="searchBills" [selected]="billOption()" clearable [placeholder]="'purchasing.debitNote.pickBill' | t" />
          </mk-field>
          <mk-field for="dn-date" [label]="'purchasing.fields.date' | t" [control]="form.controls.documentDate" required>
            <mk-date-picker inputId="dn-date" formControlName="documentDate" [readonly]="!editable()" [clearable]="false" />
          </mk-field>
          <mk-field for="dn-branch" [label]="'purchasing.fields.branch' | t" [control]="form.controls.branchId" required>
            <mk-select inputId="dn-branch" formControlName="branchId" [options]="branchOptions()" />
          </mk-field>
          <mk-field for="dn-currency" [label]="'purchasing.fields.currency' | t" [control]="form.controls.currencyCode">
            <mk-currency-picker inputId="dn-currency" formControlName="currencyCode" [readonly]="!editable() || !!form.controls.billId.value" />
          </mk-field>
          <mk-field for="dn-rate" [label]="'purchasing.fields.exchangeRate' | t" [control]="form.controls.exchangeRate">
            <mk-exchange-rate inputId="dn-rate" formControlName="exchangeRate" [currency]="currency()" [date]="form.controls.documentDate.value" [companyId]="companyId()" [baseCurrency]="baseCurrency()" [readonly]="!editable()" [keep]="!isNew()" />
          </mk-field>
          <mk-field for="dn-vendor-ref" [label]="'purchasing.debitNote.vendorReference' | t" [control]="form.controls.vendorReference">
            <input mkInput id="dn-vendor-ref" formControlName="vendorReference" [readonly]="!editable()" dir="auto" />
          </mk-field>
          <mk-field for="dn-reference" [label]="'purchasing.fields.reference' | t" [control]="form.controls.reference">
            <input mkInput id="dn-reference" formControlName="reference" [readonly]="!editable()" dir="auto" />
          </mk-field>
          <mk-field for="dn-reason" class="wide" [label]="'purchasing.fields.reason' | t" [control]="form.controls.reason">
            <input mkInput id="dn-reason" formControlName="reason" [readonly]="!editable()" dir="auto" />
          </mk-field>
          <mk-field for="dn-notes" class="wide" [label]="'purchasing.fields.notes' | t" [control]="form.controls.notes">
            <textarea mkInput autosize id="dn-notes" formControlName="notes" rows="2" [readonly]="!editable()" dir="auto"></textarea>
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
        [serverErrors]="serverErrors()"
        [records]="doc()?.lines ?? null"
        [readonly]="!editable()"
      >
        <ng-template mkLineCell="billLineId" let-line let-index="index" let-readonly="readonly">
          @if (line.controls.kind.value === 'PriceDifference') {
            @if (readonly) {
              <span>{{ billLineLabel(line.controls.billLineId.value) }}</span>
            } @else {
              <mk-select [formControl]="line.controls.billLineId" [options]="billLineOptions()" [ariaLabel]="('purchasing.debitNote.billLine' | t) + ' ' + (index + 1)" />
            }
          } @else if (line.controls.kind.value === 'Return') {
            <mk-badge tone="info">{{ 'purchasing.debitNote.kind.Return' | t }}</mk-badge>
          }
        </ng-template>
      </mk-line-editor>

      <div puTotals>
        <mk-document-totals
          *mkSensitive="keys.viewPurchasePrice; of: doc(); field: 'payable'"
          [currency]="currency()"
          [baseCurrency]="baseCurrency()"
          [exchangeRate]="form.controls.exchangeRate.value"
          [subtotal]="totals().subtotal"
          [discount]="totals().discount"
          [taxes]="totals().taxes"
          [total]="totals().total"
        />
      </div>

      <mk-pu-journal puBelow [entries]="doc()?.ledgerEntries ?? []" [currency]="baseCurrency()" />
    </mk-pu-doc-shell>
  `,
  styles: `
    :host { display: block; }
    .help { display: flex; align-items: center; gap: 8px; margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
    .chip { display: inline-flex; align-items: center; gap: 6px; min-block-size: 32px; padding: 4px 12px; border-radius: 999px; border: 1px solid var(--mk-outline-variant); color: var(--mk-on-surface); font: var(--mk-label-l); text-decoration: none; }
    .chip:hover { background: var(--mk-hover-layer); }
    .chip:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
  `,
})
export class DebitNotePage extends PuDocumentPage<DebitNoteDto, SaveDebitNoteBody> {
  readonly type = PU_TYPES.debitNote;
  protected readonly keys = SENSITIVE;
  protected readonly billRoute = PU_TYPES.bill.route;
  protected readonly returnRoute = PU_TYPES.return.route;
  private readonly route = inject(ActivatedRoute);

  protected readonly bill = signal<BillDto | null>(null);
  protected readonly searchBills = docSearch('pu.bills', {
    filters: () => (this.form.controls.vendorId.value ? [{ field: 'vendorId', op: 'eq', value: this.form.controls.vendorId.value }] : []),
  });

  protected readonly form = inject(FormBuilder).nonNullable.group({
    vendorId: [null as string | null, Validators.required],
    billId: [null as string | null],
    documentDate: [todayIso(), Validators.required],
    branchId: ['', Validators.required],
    currencyCode: [null as string | null],
    exchangeRate: [null as number | null],
    vendorReference: ['', Validators.maxLength(100)],
    reason: ['', Validators.maxLength(500)],
    reference: ['', Validators.maxLength(100)],
    notes: ['', Validators.maxLength(2000)],
    lines: new FormArray<NoteLineForm>([noteLineForm()]),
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
  protected readonly billOption = computed<SelectOption<string>[]>(() => {
    const b = this.bill();
    return b ? [docOption(b, this.names.partner(b.vendorId))] : [];
  });
  protected readonly billLineOptions = computed<SelectOption<string>[]>(() =>
    (this.bill()?.lines ?? []).map((l) => ({ value: l.id, label: `${l.lineNo}. ${l.itemId ? this.names.item(l.itemId) : (l.description ?? '')}` })),
  );
  protected readonly kindOptions = computed<SelectOption<DebitNoteLineKind>[]>(() => {
    this.i18n.locale();
    return [
      { value: 'PriceDifference', label: this.i18n.t('purchasing.debitNote.kind.PriceDifference') },
      { value: 'Account', label: this.i18n.t('purchasing.debitNote.kind.Account') },
      { value: 'Return', label: this.i18n.t('purchasing.debitNote.kind.Return'), disabled: true },
    ];
  });

  protected readonly taxes = taxPreview(
    computed(() => {
      this.tick();
      if (!this.prices()) return null;
      const v = this.form.getRawValue();
      return purchaseTaxRequest({ companyId: this.companyId(), branchId: v.branchId, date: v.documentDate, currencyCode: this.currency(), vendorId: v.vendorId }, v.lines.map((l) => ({ ...l, noWithholding: true })));
    }),
  );
  protected readonly totals = computed(() => {
    this.tick();
    const doc = this.doc();
    return purchaseTotals(
      this.taxes.result(),
      this.form.getRawValue().lines,
      this.dirtyCount() > 0 || !doc ? null : doc,
      { tax: this.i18n.t('purchasing.totals.tax'), withholding: this.i18n.t('purchasing.totals.withholding') },
      this.i18n,
      currencyDecimals(this.currency()),
    );
  });

  protected readonly columns = computed<LineColumn<NoteLineForm>[]>(() => {
    const decimals = currencyDecimals(this.currency());
    const fixed = (l: NoteLineForm) => l.controls.kind.value === 'Return';
    return [
      { field: 'kind', headerKey: 'purchasing.debitNote.lineKind', kind: 'select', width: '160px', options: this.kindOptions(), readonly: fixed, mobile: 'main' },
      { field: 'billLineId', headerKey: 'purchasing.debitNote.billLine', kind: 'custom', width: '200px', readonly: fixed },
      { field: 'accountId', headerKey: 'lines.account', kind: 'account', width: '200px', readonly: (l) => l.controls.kind.value !== 'Account' },
      { field: 'description', headerKey: 'lines.description', kind: 'text' },
      { field: 'quantity', headerKey: 'lines.quantity', kind: 'quantity', width: '96px', min: 0, readonly: fixed },
      { field: 'unitPrice', headerKey: 'purchasing.debitNote.amount', kind: 'money', width: '120px', min: 0, sensitive: SENSITIVE.viewPurchasePrice, readonly: fixed },
      { field: 'taxCodeIds', headerKey: 'lines.tax', kind: 'tax', width: '128px', readonly: fixed },
      { field: 'netAmount', headerKey: 'lines.net', kind: 'computed', format: 'money', width: '120px', total: true, sensitive: SENSITIVE.viewPurchasePrice, value: (l) => itemLineAmounts(l.getRawValue(), decimals).net },
    ];
  });

  protected readonly newLine = () => noteLineForm({}, this.form.controls.billId.value ? 'PriceDifference' : 'Account');
  protected readonly isBlank = blank;

  constructor() {
    super();
    this.init(this.form);
    // The bill the note is against: its lines to pick, its vendor and currency.
    this.form.controls.billId.valueChanges.subscribe((id) => void this.loadBill(id, this.isNew() && this.editable()));
    effect(() => {
      const doc = this.doc();
      untracked(() => {
        if (doc?.billId) void this.loadBill(doc.billId, false);
      });
    });
  }

  private async loadBill(id: string | null, suggest: boolean): Promise<void> {
    if (!id) {
      this.bill.set(null);
      return;
    }
    if (this.bill()?.id === id) return;
    try {
      const bill = await this.api.bill(id);
      this.bill.set(bill);
      if (this.editable() && this.isNew()) {
        this.form.patchValue({ vendorId: bill.vendorId, currencyCode: bill.currencyCode, exchangeRate: bill.exchangeRate, branchId: bill.branchId });
        if (suggest) this.suggest(bill);
      }
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  /** From a held bill: the lines that resolve its exceptions. */
  private suggest(bill: BillDto): void {
    const lines = linesFromExceptions(bill, currencyDecimals(bill.currencyCode));
    if (!lines.length) return;
    this.form.setControl('lines', new FormArray<NoteLineForm>(lines.map((l) => noteLineForm(l, 'PriceDifference'))));
    this.form.controls.reason.setValue(this.i18n.t('purchasing.debitNote.resolveReason', { number: displayNumber(bill) }));
  }

  protected billLineLabel(id: string | null): string {
    return this.billLineOptions().find((o) => o.value === id)?.label ?? '';
  }

  protected fetch(id: string) {
    return this.api.debitNote(id);
  }

  protected create(body: SaveDebitNoteBody) {
    return this.api.createDebitNote(body);
  }

  protected update(id: string, body: SaveDebitNoteBody) {
    return this.api.updateDebitNote(id, body);
  }

  protected startNew(): void {
    this.bill.set(null);
    this.form.reset(
      {
        vendorId: null,
        billId: null,
        documentDate: todayIso(),
        branchId: this.context.branch()?.id ?? '',
        currencyCode: this.baseCurrency(),
        exchangeRate: null,
        vendorReference: '',
        reason: '',
        reference: '',
        notes: '',
      },
      { emitEvent: false },
    );
    this.form.setControl('lines', new FormArray<NoteLineForm>([noteLineForm()]));
    const bill = this.route.snapshot.queryParamMap.get('bill');
    if (bill) {
      this.form.controls.billId.setValue(bill, { emitEvent: false });
      void this.loadBill(bill, true);
    }
  }

  protected apply(doc: DebitNoteDto): void {
    this.form.reset(
      {
        vendorId: doc.vendorId,
        billId: doc.billId,
        documentDate: doc.documentDate,
        branchId: doc.branchId,
        currencyCode: doc.currencyCode,
        exchangeRate: doc.exchangeRate,
        vendorReference: doc.vendorReference ?? '',
        reason: doc.reason ?? '',
        reference: doc.reference ?? '',
        notes: doc.notes ?? '',
      },
      { emitEvent: false },
    );
    this.form.setControl('lines', new FormArray<NoteLineForm>(doc.lines.map((l) => noteLineForm(l))));
  }

  protected override check(): string | null {
    return this.form.controls.lines.controls.some((l) => !blank(l)) ? null : this.i18n.t('purchasing.doc.needLines');
  }

  protected body(): SaveDebitNoteBody {
    const v = this.form.getRawValue();
    return {
      documentDate: v.documentDate,
      vendorId: v.vendorId!,
      branchId: v.branchId,
      billId: v.billId,
      currencyCode: v.currencyCode,
      exchangeRate: v.exchangeRate,
      vendorReference: v.vendorReference.trim() || null,
      reason: v.reason.trim() || null,
      reference: v.reference.trim() || null,
      notes: v.notes.trim() || null,
      lines: this.form.controls.lines.controls
        .filter((l) => !blank(l))
        .map((l) => {
          const x = l.getRawValue();
          return {
            id: x.id,
            kind: x.kind,
            billLineId: x.kind === 'PriceDifference' ? x.billLineId : null,
            accountId: x.kind === 'Account' ? x.accountId : null,
            description: x.description.trim() || null,
            quantity: x.quantity ?? 0,
            unitPrice: x.unitPrice ?? 0,
            taxCodeIds: x.taxCodeIds.length ? x.taxCodeIds : null,
            noWithholding: true,
            costCenterId: x.costCenterId,
          };
        }),
      rowVersion: this.doc()?.rowVersion ?? null,
    };
  }
}
