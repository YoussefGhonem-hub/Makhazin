import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormArray, FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import type { AllocationMethod, ChargeKind, LandedCostChargeDto, LandedCostDto, LandedCostPreviewLine, ReceiptDto, SaveLandedCostBody } from '../../../core/api/api-purchasing.types';
import { currencyDecimals, roundTo } from '../../../core/i18n/format';
import { AmountPipe, NumberPipe, QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SENSITIVE } from '../../../core/session/permission-keys';
import { DocumentTotals } from '../../../shared/document/document-totals';
import { displayNumber } from '../../../shared/document/lifecycle';
import { LineCell, LineEditor } from '../../../shared/lines/line-editor';
import type { LineColumn } from '../../../shared/lines/line-editor.types';
import { taxPreview } from '../../../shared/lines/tax-preview';
import { CurrencyPicker, ExchangeRateField, PartnerPicker } from '../../../shared/pickers';
import { SensitiveDirective } from '../../../shared/security/sensitive';
import { MkIconButton } from '../../../shared/ui/button';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkNumberInput } from '../../../shared/ui/number-input';
import type { SelectOption } from '../../../shared/ui/options';
import { MkRadioGroup, RadioOption } from '../../../shared/ui/radio';
import { MkSelect } from '../../../shared/ui/select';
import { PU_TYPES } from '../purchasing.access';
import { docSearch } from '../shared/doc-search';
import { PuDocShell, PuDocumentPage, todayIso } from '../shared/pu-document';
import { FixedColumn, PuFixedLines } from '../shared/pu-fixed-lines';
import { PuJournal } from '../shared/pu-journal';
import { purchaseTaxRequest, purchaseTotals } from '../shared/pu-taxes';
import { allocate } from './allocation';

export type ChargeForm = FormGroup<{
  id: FormControl<string | null>;
  kind: FormControl<ChargeKind>;
  description: FormControl<string>;
  quantity: FormControl<number | null>;
  unitPrice: FormControl<number | null>;
  taxCodeIds: FormControl<string[]>;
  taxCategoryId: FormControl<string | null>;
  noWithholding: FormControl<boolean>;
}>;

function chargeForm(c: Partial<LandedCostChargeDto> = {}): ChargeForm {
  return new FormGroup({
    id: new FormControl<string | null>(c.id ?? null),
    kind: new FormControl<ChargeKind>(c.kind ?? 'Freight', { nonNullable: true }),
    description: new FormControl(c.description ?? '', { nonNullable: true, validators: [Validators.maxLength(300)] }),
    // A charge is one amount: quantity 1 × the amount, so the tax engine and the totals read it as a line.
    quantity: new FormControl<number | null>(1),
    unitPrice: new FormControl<number | null>(c.amount ?? null, [Validators.min(0)]),
    taxCodeIds: new FormControl<string[]>(c.taxCodeIds ?? [], { nonNullable: true }),
    taxCategoryId: new FormControl<string | null>(c.taxCategoryId ?? null),
    noWithholding: new FormControl(c.noWithholding ?? false, { nonNullable: true }),
  });
}

export type TargetForm = FormGroup<{
  receiptId: FormControl<string>;
  receiptLineId: FormControl<string>;
  itemId: FormControl<string | null>;
  quantity: FormControl<number>;
  valueBase: FormControl<number | null>;
  weight: FormControl<number>;
  volume: FormControl<number>;
  manualAmount: FormControl<number | null>;
}>;

function targetForm(t: { receiptId: string; receiptLineId: string; itemId: string | null; baseQuantity: number; valueBase?: number | null; weight: number; volume: number; manualAmount?: number | null }): TargetForm {
  return new FormGroup({
    receiptId: new FormControl(t.receiptId, { nonNullable: true }),
    receiptLineId: new FormControl(t.receiptLineId, { nonNullable: true }),
    itemId: new FormControl<string | null>(t.itemId),
    quantity: new FormControl(t.baseQuantity, { nonNullable: true }),
    valueBase: new FormControl<number | null>(t.valueBase ?? null),
    weight: new FormControl(t.weight, { nonNullable: true }),
    volume: new FormControl(t.volume, { nonNullable: true }),
    manualAmount: new FormControl<number | null>(t.manualAmount ?? null, [Validators.min(0)]),
  });
}

const blankCharge = (c: ChargeForm) => !c.controls.description.value.trim() && !c.controls.unitPrice.value;

/**
 * A landed cost (ADR 0013 §7, `/purchasing/landed-costs/:id`): a freight, customs or insurance
 * bill of a vendor with its taxes, spread over chosen receipt lines by value, quantity, weight,
 * volume or manual amounts. The page shows the allocation per line as it is typed; once saved the
 * server's preview shows each line's unit cost before and after. Posting raises the cost of the
 * stock still held and sends the part on what was already sold to the cost of sales.
 */
@Component({
  selector: 'mk-pu-landed-cost-page',
  imports: [
    ReactiveFormsModule,
    TranslatePipe,
    AmountPipe,
    NumberPipe,
    QuantityPipe,
    SensitiveDirective,
    PuDocShell,
    PuFixedLines,
    PuJournal,
    LineEditor,
    LineCell,
    DocumentTotals,
    FormSection,
    EnterNext,
    Field,
    MkInput,
    MkNumberInput,
    MkSelect,
    MkDatePicker,
    MkRadioGroup,
    MkIconButton,
    Icon,
    PartnerPicker,
    CurrencyPicker,
    ExchangeRateField,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-pu-doc-shell [page]="this">
      <ng-container puBanners>
        @if (editable()) {
          <p class="help"><mk-icon name="info-circle" [size]="16" />{{ 'purchasing.landedCost.help' | t }}</p>
        }
      </ng-container>

      <form puHeader mkEnterNext [formGroup]="form" (ngSubmit)="save()" novalidate>
        <mk-form-section [title]="'purchasing.landedCost.header' | t">
          <mk-field for="lc-vendor" [label]="'purchasing.landedCost.vendor' | t" [control]="form.controls.vendorId" required>
            <mk-partner-picker inputId="lc-vendor" formControlName="vendorId" role="Vendor" [readonly]="!editable()" />
          </mk-field>
          <mk-field for="lc-invoice" [label]="'purchasing.fields.vendorInvoiceNumber' | t" [control]="form.controls.vendorInvoiceNumber" required>
            <input mkInput id="lc-invoice" formControlName="vendorInvoiceNumber" [readonly]="!editable()" dir="ltr" autocomplete="off" />
          </mk-field>
          <mk-field for="lc-invoice-date" [label]="'purchasing.fields.vendorInvoiceDate' | t" [control]="form.controls.vendorInvoiceDate" required>
            <mk-date-picker inputId="lc-invoice-date" formControlName="vendorInvoiceDate" [readonly]="!editable()" [clearable]="false" />
          </mk-field>
          <mk-field for="lc-date" [label]="'purchasing.fields.postingDate' | t" [control]="form.controls.documentDate" required>
            <mk-date-picker inputId="lc-date" formControlName="documentDate" [readonly]="!editable()" [clearable]="false" />
          </mk-field>
          <mk-field for="lc-branch" [label]="'purchasing.fields.branch' | t" [control]="form.controls.branchId" required>
            <mk-select inputId="lc-branch" formControlName="branchId" [options]="branchOptions()" />
          </mk-field>
          <mk-field for="lc-currency" [label]="'purchasing.fields.currency' | t" [control]="form.controls.currencyCode">
            <mk-currency-picker inputId="lc-currency" formControlName="currencyCode" [readonly]="!editable()" />
          </mk-field>
          <mk-field for="lc-rate" [label]="'purchasing.fields.exchangeRate' | t" [control]="form.controls.exchangeRate">
            <mk-exchange-rate inputId="lc-rate" formControlName="exchangeRate" [currency]="currency()" [date]="form.controls.documentDate.value" [companyId]="companyId()" [baseCurrency]="baseCurrency()" [readonly]="!editable()" [keep]="!isNew()" />
          </mk-field>
          <mk-field for="lc-reference" [label]="'purchasing.fields.reference' | t" [control]="form.controls.reference">
            <input mkInput id="lc-reference" formControlName="reference" [readonly]="!editable()" dir="auto" />
          </mk-field>
          <mk-field for="lc-method" class="wide" [label]="'purchasing.landedCost.method' | t" [hint]="'purchasing.landedCost.methodHint' | t">
            <mk-radio-group inputId="lc-method" formControlName="method" appearance="segmented" [options]="methodOptions()" [ariaLabel]="'purchasing.landedCost.method' | t" />
          </mk-field>
          <mk-field for="lc-description" class="wide" [label]="'purchasing.fields.description' | t" [control]="form.controls.description">
            <input mkInput id="lc-description" formControlName="description" [readonly]="!editable()" dir="auto" />
          </mk-field>
        </mk-form-section>
      </form>

      <div puLines class="stack">
        <mk-line-editor
          titleKey="purchasing.landedCost.charges"
          [lines]="form.controls.charges"
          [columns]="chargeColumns()"
          [newLine]="newCharge"
          [isBlank]="isBlankCharge"
          [context]="lineContext()"
          arrayPath="charges"
          [serverErrors]="serverErrors()"
          [records]="doc()?.charges ?? null"
          [readonly]="!editable()"
        />

        <mk-pu-fixed-lines
          titleKey="purchasing.landedCost.targets"
          arrayPath="targets"
          [lines]="form.controls.targets"
          [columns]="targetColumns()"
          [currency]="baseCurrency()"
          [serverErrors]="serverErrors()"
          [records]="doc()?.targets ?? null"
          [readonly]="!editable()"
        >
          <ng-template mkLineCell="manualAmount" let-line let-index="index" let-readonly="readonly">
            @if (readonly || form.controls.method.value !== 'Manual') {
              <bdi dir="ltr" class="mk-num">{{ line.controls.manualAmount.value === null ? '—' : (line.controls.manualAmount.value | mkAmount: currency()) }}</bdi>
            } @else {
              <mk-number-input [formControl]="line.controls.manualAmount" [min]="0" [fractionDigits]="decimals()" [ariaLabel]="('purchasing.landedCost.manual' | t) + ' ' + (index + 1)" />
            }
          </ng-template>
          <ng-template mkLineCell="remove" let-index="index" let-readonly="readonly">
            @if (!readonly) {
              <button type="button" mkIconButton [label]="'purchasing.landedCost.removeTarget' | t: { n: index + 1 }" (click)="removeTarget(index)"><mk-icon name="trash" /></button>
            }
          </ng-template>
        </mk-pu-fixed-lines>

        @if (editable()) {
          <div class="add mk-panel">
            <mk-field for="lc-add-receipt" [label]="'purchasing.landedCost.addReceipt' | t" [hint]="'purchasing.landedCost.addReceiptHint' | t">
              <mk-select inputId="lc-add-receipt" [search]="searchReceipts" [(value)]="addPick" (valueChange)="addReceipt($any($event))" [placeholder]="'purchasing.returnDialog.pickReceipt' | t" />
            </mk-field>
          </div>
        }
        @if (problem(); as p) {
          <p class="warning" role="status"><mk-icon name="exclamation-triangle" [size]="16" />{{ 'purchasing.landedCost.problem.' + p | t }}</p>
        }
      </div>

      <div puTotals>
        <mk-document-totals
          *mkSensitive="keys.viewPurchasePrice; of: doc(); field: 'payable'"
          [currency]="currency()"
          [baseCurrency]="baseCurrency()"
          [exchangeRate]="form.controls.exchangeRate.value"
          [subtotal]="totals().subtotal"
          [discount]="0"
          [taxes]="totals().taxes"
          [total]="totals().total"
        />
      </div>

      <div puBelow class="below">
        @if (preview().length) {
          <section class="preview mk-panel" aria-labelledby="lc-preview-title">
            <h2 id="lc-preview-title"><mk-icon name="scale" [size]="18" />{{ 'purchasing.landedCost.preview' | t }}</h2>
            <p class="help">{{ 'purchasing.landedCost.previewHelp' | t }}</p>
            <div class="table-wrap">
              <table class="table">
                <thead>
                  <tr>
                    <th scope="col">{{ 'lines.item' | t }}</th>
                    <th scope="col" class="num">{{ 'lines.quantity' | t }}</th>
                    <th scope="col" class="num">{{ 'purchasing.landedCost.value' | t }}</th>
                    <th scope="col" class="num">{{ 'purchasing.landedCost.allocated' | t }}</th>
                    <th scope="col" class="num">{{ 'purchasing.landedCost.costBefore' | t }}</th>
                    <th scope="col" class="num">{{ 'purchasing.landedCost.costAfter' | t }}</th>
                    <th scope="col" class="num">{{ 'purchasing.landedCost.percent' | t }}</th>
                  </tr>
                </thead>
                <tbody>
                  @for (p of preview(); track p.receiptLineId) {
                    <tr>
                      <td dir="auto">{{ names.item(p.itemId) }}</td>
                      <td class="num"><bdi dir="ltr" class="mk-num">{{ p.baseQuantity | mkQty }}</bdi></td>
                      <td class="num"><bdi dir="ltr" class="mk-num">{{ p.valueBase | mkAmount: baseCurrency() }}</bdi></td>
                      <td class="num"><bdi dir="ltr" class="mk-num">{{ p.allocatedBase | mkAmount: baseCurrency() }}</bdi></td>
                      <td class="num"><bdi dir="ltr" class="mk-num">{{ p.unitCostBefore | mkNumber: { maximumFractionDigits: 4 } }}</bdi></td>
                      <td class="num"><bdi dir="ltr" class="mk-num strong">{{ p.unitCostAfter | mkNumber: { maximumFractionDigits: 4 } }}</bdi></td>
                      <td class="num"><bdi dir="ltr" class="mk-num">{{ p.percentOfValue | mkNumber: { maximumFractionDigits: 2 } }}%</bdi></td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          </section>
        }
        <mk-pu-journal [entries]="doc()?.ledgerEntries ?? []" [currency]="baseCurrency()" />
      </div>
    </mk-pu-doc-shell>
  `,
  styles: `
    :host { display: block; }
    .stack, .below { display: grid; gap: 16px; }
    .help { display: flex; align-items: center; gap: 8px; margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
    .add { padding: 12px 16px; border-radius: var(--mk-card-radius); }
    .add mk-field { display: block; max-inline-size: 420px; }
    .warning { display: flex; align-items: center; gap: 8px; margin: 0; color: var(--mk-error); font: var(--mk-body-m); }
    .preview { display: grid; gap: 10px; padding: 16px; border-radius: var(--mk-card-radius); }
    h2 { display: flex; align-items: center; gap: 8px; margin: 0; font: var(--mk-title-m); }
    .table-wrap { overflow-x: auto; }
    .table { inline-size: 100%; min-inline-size: 680px; border-collapse: collapse; font: var(--mk-body-m); }
    th { padding: 6px 8px; font: var(--mk-label-m); color: var(--mk-on-surface-variant); text-align: start; border-block-end: 1px solid var(--mk-outline-variant); white-space: nowrap; }
    td { padding: 6px 8px; border-block-end: 1px solid var(--mk-outline-variant); }
    .num { text-align: end; }
    .strong { font-weight: 700; }
  `,
})
export class LandedCostPage extends PuDocumentPage<LandedCostDto, SaveLandedCostBody> {
  readonly type = PU_TYPES.landedCost;
  protected readonly keys = SENSITIVE;
  private readonly route = inject(ActivatedRoute);

  protected readonly searchReceipts = docSearch('pu.receipts');
  protected readonly preview = signal<LandedCostPreviewLine[]>([]);
  protected readonly addPick = signal<string | null>(null);
  private readonly receiptNumbers = signal<ReadonlyMap<string, string>>(new Map());

  protected readonly form = inject(FormBuilder).nonNullable.group({
    vendorId: [null as string | null, Validators.required],
    vendorInvoiceNumber: ['', [Validators.required, Validators.maxLength(60)]],
    vendorInvoiceDate: [todayIso(), Validators.required],
    documentDate: [todayIso(), Validators.required],
    branchId: ['', Validators.required],
    currencyCode: [null as string | null],
    exchangeRate: [null as number | null],
    method: ['Value' as AllocationMethod],
    reference: ['', Validators.maxLength(100)],
    description: ['', Validators.maxLength(500)],
    notes: ['', Validators.maxLength(2000)],
    charges: new FormArray<ChargeForm>([chargeForm()]),
    targets: new FormArray<TargetForm>([]),
  });

  protected readonly companyId = computed(() => this.doc()?.companyId ?? this.context.company()?.id ?? null);
  protected readonly currency = computed(() => {
    this.tick();
    return this.form.controls.currencyCode.value ?? this.baseCurrency();
  });
  protected readonly decimals = computed(() => currencyDecimals(this.currency()));
  protected readonly branchOptions = computed<SelectOption<string>[]>(() => this.context.activeBranches().map((b) => ({ value: b.id, label: this.i18n.name(b), icon: 'map-marker' })));
  protected readonly lineContext = computed(() => {
    this.tick();
    return { companyId: this.companyId(), branchId: this.form.controls.branchId.value, currency: this.currency(), date: this.form.controls.documentDate.value, country: this.company()?.country ?? null };
  });
  protected readonly methodOptions = computed<RadioOption<AllocationMethod>[]>(() => {
    this.i18n.locale();
    return (['Value', 'Quantity', 'Weight', 'Volume', 'Manual'] as AllocationMethod[]).map((m) => ({ value: m, label: this.i18n.t(`purchasing.landedCost.methods.${m}`), disabled: !this.editable() }));
  });
  protected readonly kindOptions = computed<SelectOption<ChargeKind>[]>(() => {
    this.i18n.locale();
    return (['Freight', 'Customs', 'Insurance', 'Other'] as ChargeKind[]).map((k) => ({ value: k, label: this.i18n.t(`purchasing.landedCost.kinds.${k}`) }));
  });

  /** The charges' net (before tax) in the document's currency and in the base currency. */
  private readonly net = computed(() => {
    this.tick();
    return roundTo(this.form.controls.charges.getRawValue().reduce((s, c) => s + (c.unitPrice ?? 0), 0), this.decimals());
  });
  /** The allocation as posting will make it, in base currency (manual amounts are in the document's currency). */
  protected readonly allocation = computed(() => {
    this.tick();
    const method = this.form.controls.method.value;
    const rate = this.currency() === this.baseCurrency() ? 1 : (this.form.controls.exchangeRate.value ?? 0);
    const targets = this.form.controls.targets.getRawValue().map((t) => ({ value: t.valueBase, quantity: t.quantity, weight: t.weight, volume: t.volume, manual: t.manualAmount }));
    const amount = method === 'Manual' ? this.net() : roundTo(this.net() * rate, currencyDecimals(this.baseCurrency()));
    const result = allocate(amount, targets, method, method === 'Manual' ? this.decimals() : currencyDecimals(this.baseCurrency()));
    return method === 'Manual' ? { ...result, shares: result.shares.map((s) => roundTo(s * rate, currencyDecimals(this.baseCurrency()))) } : result;
  });
  protected readonly problem = computed(() => (this.editable() && this.net() > 0 ? this.allocation().problem : null));

  protected readonly taxes = taxPreview(
    computed(() => {
      this.tick();
      if (!this.prices()) return null;
      const v = this.form.getRawValue();
      return purchaseTaxRequest({ companyId: this.companyId(), branchId: v.branchId, date: v.documentDate, currencyCode: this.currency(), vendorId: v.vendorId }, v.charges);
    }),
  );
  protected readonly totals = computed(() => {
    this.tick();
    const doc = this.doc();
    return purchaseTotals(
      this.taxes.result(),
      this.form.getRawValue().charges,
      this.dirtyCount() > 0 || !doc ? null : doc,
      { tax: this.i18n.t('purchasing.totals.tax'), withholding: this.i18n.t('purchasing.totals.withholding') },
      this.i18n,
      this.decimals(),
    );
  });

  protected readonly chargeColumns = computed<LineColumn<ChargeForm>[]>(() => [
    { field: 'kind', headerKey: 'purchasing.landedCost.kind', kind: 'select', width: '150px', options: this.kindOptions(), mobile: 'main' },
    { field: 'description', headerKey: 'lines.description', kind: 'text' },
    { field: 'unitPrice', headerKey: 'purchasing.landedCost.amount', kind: 'money', width: '140px', min: 0, total: true, sensitive: SENSITIVE.viewPurchasePrice },
    { field: 'taxCodeIds', headerKey: 'lines.tax', kind: 'tax', width: '140px' },
  ]);

  protected readonly targetColumns = computed<FixedColumn<TargetForm>[]>(() => {
    const shares = this.allocation().shares;
    const saved = this.dirtyCount() === 0 ? this.doc()?.targets : null;
    return [
      { field: 'receiptId', headerKey: 'purchasing.types.receipt', kind: 'computed', width: '150px', value: (l) => this.receiptNumbers().get(l.controls.receiptId.value) ?? '' },
      { field: 'itemId', headerKey: 'lines.item', kind: 'item' },
      { field: 'quantity', headerKey: 'purchasing.landedCost.baseQuantity', kind: 'quantity', width: '110px', readonly: true, total: true },
      { field: 'valueBase', headerKey: 'purchasing.landedCost.value', kind: 'computed', format: 'money', width: '130px', total: true, sensitive: SENSITIVE.viewCost, value: (l) => l.controls.valueBase.value },
      { field: 'weight', headerKey: 'purchasing.landedCost.weight', kind: 'computed', format: 'quantity', width: '100px', value: (l) => l.controls.weight.value },
      { field: 'volume', headerKey: 'purchasing.landedCost.volume', kind: 'computed', format: 'quantity', width: '100px', value: (l) => l.controls.volume.value },
      { field: 'manualAmount', headerKey: 'purchasing.landedCost.manual', kind: 'custom', width: '140px' },
      {
        field: 'allocatedBase',
        headerKey: 'purchasing.landedCost.allocated',
        kind: 'computed',
        format: 'money',
        width: '130px',
        total: true,
        sensitive: SENSITIVE.viewCost,
        value: (l, i) => (saved ? (saved.find((t) => t.receiptLineId === l.controls.receiptLineId.value)?.allocatedBase ?? null) : (shares[i] ?? null)),
      },
      { field: 'remove', headerKey: 'common.actions', kind: 'custom', width: '64px' },
    ];
  });

  protected readonly newCharge = () => chargeForm();
  protected readonly isBlankCharge = blankCharge;

  constructor() {
    super();
    this.init(this.form);
    effect(() => {
      const doc = this.doc();
      untracked(() => {
        if (!doc) {
          this.preview.set([]);
          return;
        }
        void this.loadPreview(doc);
        void this.loadNumbers(doc.targets.map((t) => t.receiptId));
      });
    });
  }

  private async loadPreview(doc: LandedCostDto): Promise<void> {
    if (!this.session.can(SENSITIVE.viewCost) || doc.targets.length === 0) {
      this.preview.set([]);
      return;
    }
    try {
      this.preview.set(await this.api.landedCostPreview(doc.id));
    } catch {
      this.preview.set([]);
    }
  }

  private async loadNumbers(ids: string[]): Promise<void> {
    const missing = [...new Set(ids)].filter((id) => !this.receiptNumbers().has(id));
    const found = await Promise.all(missing.map((id) => this.api.receipt(id).catch(() => null)));
    this.receiptNumbers.update((m) => {
      const next = new Map(m);
      for (const r of found) if (r) next.set(r.id, displayNumber(r));
      return next;
    });
  }

  /** Adds the stock lines of a posted receipt as targets (each line once). */
  protected async addReceipt(id: string | null): Promise<void> {
    if (!id) return;
    try {
      const receipt = await this.api.receipt(id);
      await Promise.all(receipt.lines.filter((l) => l.itemId).map((l) => this.names.loadItem(l.itemId!)));
      this.addLines(receipt);
      this.addPick.set(null);
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  private addLines(receipt: ReceiptDto): void {
    this.receiptNumbers.update((m) => new Map(m).set(receipt.id, displayNumber(receipt)));
    const have = new Set(this.form.controls.targets.getRawValue().map((t) => t.receiptLineId));
    let added = 0;
    for (const line of receipt.lines) {
      if (!line.isStock || !line.itemId || have.has(line.id)) continue;
      const item = this.names.itemRecord(line.itemId);
      this.form.controls.targets.push(
        targetForm({
          receiptId: receipt.id,
          receiptLineId: line.id,
          itemId: line.itemId,
          baseQuantity: line.baseQuantity,
          valueBase: line.valueBase ?? null,
          weight: roundTo(line.baseQuantity * (item?.weight ?? 0), 6),
          volume: roundTo(line.baseQuantity * (item?.volume ?? 0), 6),
        }),
      );
      added++;
    }
    this.form.controls.targets.markAsDirty();
    if (!added) this.toast(this.i18n.t('purchasing.landedCost.nothingToAdd'), 'info');
  }

  protected removeTarget(index: number): void {
    this.form.controls.targets.removeAt(index);
    this.form.controls.targets.markAsDirty();
  }

  protected fetch(id: string) {
    return this.api.landedCost(id);
  }

  protected create(body: SaveLandedCostBody) {
    return this.api.createLandedCost(body);
  }

  protected update(id: string, body: SaveLandedCostBody) {
    return this.api.updateLandedCost(id, body);
  }

  protected startNew(): void {
    this.form.reset({
      vendorId: null,
      vendorInvoiceNumber: '',
      vendorInvoiceDate: todayIso(),
      documentDate: todayIso(),
      branchId: this.context.branch()?.id ?? '',
      currencyCode: this.baseCurrency(),
      exchangeRate: null,
      method: 'Value',
      reference: '',
      description: '',
      notes: '',
    });
    this.form.setControl('charges', new FormArray<ChargeForm>([chargeForm()]));
    this.form.setControl('targets', new FormArray<TargetForm>([]));
    const receipt = this.route.snapshot.queryParamMap.get('receipt');
    if (receipt) void this.addReceipt(receipt);
  }

  protected apply(doc: LandedCostDto): void {
    this.form.reset({
      vendorId: doc.vendorId,
      vendorInvoiceNumber: doc.vendorInvoiceNumber,
      vendorInvoiceDate: doc.vendorInvoiceDate,
      documentDate: doc.documentDate,
      branchId: doc.branchId,
      currencyCode: doc.currencyCode,
      exchangeRate: doc.exchangeRate,
      method: doc.method,
      reference: doc.reference ?? '',
      description: doc.description ?? '',
      notes: doc.notes ?? '',
    });
    this.form.setControl('charges', new FormArray<ChargeForm>(doc.charges.map((c) => chargeForm(c))));
    this.form.setControl('targets', new FormArray<TargetForm>(doc.targets.map((t) => targetForm(t))));
    for (const t of doc.targets) this.names.itemRecord(t.itemId);
  }

  protected override check(): string | null {
    if (!this.form.controls.charges.controls.some((c) => !blankCharge(c))) return this.i18n.t('purchasing.landedCost.needCharges');
    if (this.form.controls.targets.length === 0) return this.i18n.t('purchasing.landedCost.problem.targets');
    return null;
  }

  protected body(): SaveLandedCostBody {
    const v = this.form.getRawValue();
    return {
      documentDate: v.documentDate,
      vendorId: v.vendorId!,
      branchId: v.branchId,
      vendorInvoiceNumber: v.vendorInvoiceNumber.trim(),
      vendorInvoiceDate: v.vendorInvoiceDate,
      method: v.method,
      currencyCode: v.currencyCode,
      exchangeRate: v.exchangeRate,
      description: v.description.trim() || null,
      reference: v.reference.trim() || null,
      notes: v.notes.trim() || null,
      charges: this.form.controls.charges.controls
        .filter((c) => !blankCharge(c))
        .map((c) => {
          const x = c.getRawValue();
          return { id: x.id, kind: x.kind, description: x.description.trim() || this.i18n.t(`purchasing.landedCost.kinds.${x.kind}`), amount: x.unitPrice ?? 0, taxCategoryId: x.taxCategoryId, taxCodeIds: x.taxCodeIds.length ? x.taxCodeIds : null, noWithholding: x.noWithholding };
        }),
      targets: v.targets.map((t) => ({ receiptLineId: t.receiptLineId, manualAmount: v.method === 'Manual' ? t.manualAmount : null })),
      rowVersion: this.doc()?.rowVersion ?? null,
    };
  }
}
