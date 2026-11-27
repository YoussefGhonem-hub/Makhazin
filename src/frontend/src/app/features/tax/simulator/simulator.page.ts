import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormArray, FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { TaxApi } from '../../../core/api/api-tax';
import type { EInvoiceReadinessResult, TaxCategoryDto, TaxDocumentRequest, TaxLineResult, TaxResolutionStep, TaxSide } from '../../../core/api/api-tax.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { currencyDecimals } from '../../../core/i18n/format';
import { I18n } from '../../../core/i18n/i18n.service';
import { AmountPipe, NumberPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { DocumentTotals, totalsFromTaxResult } from '../../../shared/document/document-totals';
import { LineEditor } from '../../../shared/lines/line-editor';
import type { LineColumn } from '../../../shared/lines/line-editor.types';
import { taxPreview } from '../../../shared/lines/tax-preview';
import { CurrencyPicker, PartnerPicker } from '../../../shared/pickers';
import { printBlob } from '../../../shared/report/report-page';
import { MkButton } from '../../../shared/ui/button';
import { todayIso } from '../../../shared/ui/calendar';
import { MkCheckbox } from '../../../shared/ui/checkbox';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { Field } from '../../../shared/ui/form/field';
import { FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkNumberInput } from '../../../shared/ui/number-input';
import type { SelectOption } from '../../../shared/ui/options';
import { Page } from '../../../shared/ui/page';
import { MkRadioGroup } from '../../../shared/ui/radio';
import { MkSelect } from '../../../shared/ui/select';
import { CompanyScope, CompanySelect } from '../../accounting/common/company-scope';
import { TAX, TAX_MODULE } from '../tax.access';

type SimLine = FormGroup<{
  description: FormControl<string>;
  quantity: FormControl<number | null>;
  unitPrice: FormControl<number | null>;
  discountPercent: FormControl<number | null>;
  taxCategoryId: FormControl<string | null>;
  taxCodeIds: FormControl<string[]>;
}>;

export function simLine(values: Partial<ReturnType<SimLine['getRawValue']>> = {}): SimLine {
  return new FormGroup({
    description: new FormControl(values.description ?? '', { nonNullable: true }),
    quantity: new FormControl<number | null>(values.quantity ?? 1, [Validators.min(0)]),
    unitPrice: new FormControl<number | null>(values.unitPrice ?? null, [Validators.min(0)]),
    discountPercent: new FormControl<number | null>(values.discountPercent ?? null, [Validators.min(0), Validators.max(100)]),
    taxCategoryId: new FormControl<string | null>(values.taxCategoryId ?? null),
    taxCodeIds: new FormControl<string[]>(values.taxCodeIds ?? [], { nonNullable: true }),
  });
}

/** The engine's request for what the simulator holds; null without a company or a priced line. */
export function simulationRequest(
  companyId: string | null,
  v: { date: string; branchId: string | null; direction: TaxSide; partnerId: string | null; currencyCode: string | null; pricesIncludeTax: boolean; discountPercent: number | null; extraDiscount: number | null; applyWithholding: boolean },
  lines: readonly ReturnType<SimLine['getRawValue']>[],
): TaxDocumentRequest | null {
  const priced = lines.filter((l) => (l.unitPrice ?? 0) > 0 && (l.quantity ?? 0) > 0);
  if (!companyId || !priced.length) return null;
  return {
    companyId,
    branchId: v.branchId,
    date: v.date,
    direction: v.direction,
    partnerId: v.partnerId,
    currencyCode: v.currencyCode,
    pricesIncludeTax: v.pricesIncludeTax,
    documentDiscount: v.discountPercent ? { percent: v.discountPercent } : null,
    extraDiscount: v.extraDiscount ?? 0,
    applyWithholding: v.applyWithholding,
    useCompanyDefaultCategory: true,
    checkOverridePermission: false,
    lines: priced.map((l, i) => ({
      key: String(i + 1),
      quantity: l.quantity ?? 1,
      unitPrice: l.unitPrice ?? 0,
      discountPercent: l.discountPercent,
      taxCategoryId: l.taxCategoryId,
      taxCodeIds: l.taxCodeIds.length ? l.taxCodeIds : null,
    })),
  };
}

/**
 * The tax simulator (P8, ADR 0009 §3): a document typed here is calculated by the engine exactly as a
 * posting would — the authority's rounding, table tax in the VAT base, withholding, tax-inclusive
 * prices — with where each line's taxes came from, the e-invoice fields it would miss, and the
 * country's tax invoice printed from it. Nothing is saved.
 */
@Component({
  selector: 'mk-tax-simulator-page',
  imports: [ReactiveFormsModule, TranslatePipe, AmountPipe, NumberPipe, CanDirective, CompanySelect, CurrencyPicker, DocumentTotals, PartnerPicker, LineEditor, Field, FormSection, Icon, MkButton, MkCheckbox, MkDatePicker, MkNumberInput, MkRadioGroup, MkSelect, Page],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './simulator.page.html',
  styleUrl: './simulator.page.scss',
})
export class SimulatorPage {
  private readonly api = inject(TaxApi);
  private readonly session = inject(SessionService);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  protected readonly i18n = inject(I18n);
  protected readonly scope = inject(CompanyScope);
  private readonly fb = inject(FormBuilder);

  protected readonly perm = perm;
  protected readonly R = TAX;
  protected readonly M = TAX_MODULE;

  protected readonly form = this.fb.nonNullable.group({
    date: [todayIso(), Validators.required],
    branchId: [null as string | null],
    direction: ['Output' as TaxSide],
    partnerId: [null as string | null],
    currencyCode: [null as string | null],
    pricesIncludeTax: [false],
    discountPercent: [null as number | null],
    extraDiscount: [null as number | null],
    applyWithholding: [true],
    lines: new FormArray<SimLine>([simLine({ description: this.i18n.t('tax.simulator.sampleLine'), quantity: 2, unitPrice: 1000 })]),
  });
  private readonly tick = signal(0);
  private readonly categories = signal<TaxCategoryDto[]>([]);
  protected readonly readiness = signal<EInvoiceReadinessResult | null>(null);
  protected readonly busy = signal<'readiness' | 'print' | null>(null);

  private readonly value = computed(() => {
    this.tick();
    return this.form.getRawValue();
  });
  protected readonly currency = computed(() => this.value().currencyCode || this.scope.baseCurrency());
  protected readonly request = computed(() => {
    const v = this.value();
    return simulationRequest(this.scope.companyId(), { ...v, branchId: v.branchId ?? this.scope.branches()[0]?.id ?? null }, v.lines);
  });
  protected readonly taxes = taxPreview(this.request);
  protected readonly totals = computed(() => {
    const result = this.taxes.result();
    return result ? totalsFromTaxResult(result, this.i18n) : null;
  });

  protected readonly branchOptions = computed<SelectOption<string | null>[]>(() => this.scope.branches().map((b) => ({ value: b.id, label: this.i18n.name(b), hint: b.code })));
  protected readonly directionOptions = computed(() => [
    { value: 'Output' as const, label: this.i18n.t('tax.direction.Output') },
    { value: 'Input' as const, label: this.i18n.t('tax.direction.Input') },
  ]);
  protected readonly categoryOptions = computed<SelectOption<string | null>[]>(() => [{ value: null, label: this.i18n.t('tax.simulator.defaultCategory') }, ...this.categories().filter((c) => c.isActive).map((c) => ({ value: c.id, label: c.code, hint: this.i18n.name(c) }))]);
  protected readonly columns = computed<LineColumn<SimLine>[]>(() => {
    const decimals = currencyDecimals(this.currency());
    return [
      { field: 'description', headerKey: 'lines.description', kind: 'text', mobile: 'main' },
      { field: 'quantity', headerKey: 'lines.quantity', kind: 'quantity', width: '96px', min: 0 },
      { field: 'unitPrice', headerKey: 'lines.unitPrice', kind: 'money', width: '120px', min: 0, decimals: Math.max(decimals, 2) },
      { field: 'discountPercent', headerKey: 'lines.discountPercent', kind: 'percent', width: '90px', min: 0, max: 100, suffix: '%' },
      { field: 'taxCategoryId', headerKey: 'tax.simulator.category', kind: 'select', width: '170px', options: this.categoryOptions() },
      { field: 'taxCodeIds', headerKey: 'tax.simulator.codes', kind: 'tax', width: '170px' },
    ];
  });
  protected readonly lineContext = computed(() => ({ companyId: this.scope.companyId(), currency: this.currency(), date: this.value().date, country: this.scope.country() }), {
    equal: (a, b) => a.companyId === b.companyId && a.currency === b.currency && a.date === b.date && a.country === b.country,
  });
  protected readonly newLine = () => simLine();

  constructor() {
    this.form.events.subscribe(() => {
      this.tick.update((n) => n + 1);
      this.readiness.set(null);
    });
    effect(() => {
      this.scope.companyId();
      untracked(() => {
        this.form.controls.branchId.setValue(this.scope.branches()[0]?.id ?? null);
        if (this.session.can(perm(TAX.categories, 'view'), TAX_MODULE)) void this.api.categories().then((c) => this.categories.set(c), () => undefined);
      });
    });
  }

  protected lineOf(index: number): TaxLineResult | null {
    return this.taxes.result()?.lines?.[index] ?? null;
  }

  protected stepText(step: TaxResolutionStep): string {
    return this.i18n.t(`tax.resolution.${step.source}`, { codes: step.codes.join(' + ') || '—', treatment: step.treatment ? this.i18n.t(`tax.treatment.${step.treatment}`) : '' });
  }

  /** The e-invoice fields this document would miss (the lines carry the taxes the engine resolved). */
  protected async checkReadiness(): Promise<void> {
    const request = this.request();
    const result = this.taxes.result();
    if (!request || !request.branchId || !result) return;
    this.busy.set('readiness');
    try {
      this.readiness.set(
        await this.api.readiness({
          companyId: request.companyId,
          branchId: request.branchId,
          kind: request.partnerId ? 'Invoice' : 'SimplifiedInvoice',
          partnerId: request.partnerId,
          totalBase: result.total ?? 0,
          lines: (result.lines ?? []).map((l, i) => ({
            description: this.value().lines[i]?.description || null,
            quantity: l.quantity ?? 1,
            unitPrice: l.unitPrice ?? 0,
            taxCodeIds: (l.taxes ?? []).map((t) => t.code.id).filter((id): id is string => !!id),
          })),
        }),
      );
    } catch (error) {
      this.notify.error(error);
    } finally {
      this.busy.set(null);
    }
  }

  /** The country's tax invoice for this document, as a PDF to print. */
  protected async print(): Promise<void> {
    const request = this.request();
    if (!request?.branchId) return;
    this.busy.set('print');
    try {
      const v = this.value();
      const lines = v.lines.filter((l) => (l.unitPrice ?? 0) > 0 && (l.quantity ?? 0) > 0);
      const file = await this.api.invoicePreview({
        companyId: request.companyId,
        branchId: request.branchId,
        date: request.date,
        partnerId: request.partnerId,
        pricesIncludeTax: request.pricesIncludeTax ?? false,
        currencyCode: request.currencyCode,
        kind: request.partnerId ? 'Invoice' : 'SimplifiedInvoice',
        number: 'PREVIEW-0001',
        lines: lines.map((l) => ({ description: l.description || '—', quantity: l.quantity ?? 1, unitPrice: l.unitPrice ?? 0, discountPercent: l.discountPercent, taxCategoryId: l.taxCategoryId, taxCodeIds: l.taxCodeIds.length ? l.taxCodeIds : null })),
      });
      printBlob(file.blob);
    } catch (error) {
      this.notify.error(error);
    } finally {
      this.busy.set(null);
    }
  }

  protected describe(error: unknown): string {
    return this.errors.describe(error);
  }
}
