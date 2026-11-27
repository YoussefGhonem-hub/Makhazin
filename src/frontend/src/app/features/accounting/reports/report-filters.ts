import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, signal, untracked } from '@angular/core';
import { AccountingApi } from '../../../core/api/api-accounting';
import type { FiscalYearDto, ReportComparison } from '../../../core/api/api-accounting.types';
import type { ReportParams } from '../../../core/api/api-reports';
import type { CompanyDto } from '../../../core/api/api-types';
import { formatDate } from '../../../core/i18n/format';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { PreferencesService } from '../../../core/theme/preferences.service';
import { DimensionPicker } from '../../../shared/pickers';
import { DateRange, parseIsoDate, toIsoDate, todayIso } from '../../../shared/ui/calendar';
import { MkDatePicker, MkDateRangePicker } from '../../../shared/ui/date-picker';
import { Field } from '../../../shared/ui/form/field';
import type { SelectOption } from '../../../shared/ui/options';
import { MkSelect } from '../../../shared/ui/select';
import { ACCOUNTING, ACCOUNTING_MODULE } from '../accounting.access';
import { CompanyScope } from '../common/company-scope';
import { fiscalYearRange } from '../periods/fiscal';

/** The filters of the financial reports. */
export interface LedgerFilters {
  from: string | null;
  to: string | null;
  branchId: string | null;
  costCenterId: string | null;
  compare: ReportComparison;
}

/** The first day of the fiscal year `date` falls in, from the company's start month. */
export function fiscalStart(company: Pick<CompanyDto, 'fiscalYearStartMonth'> | null, date: string): string {
  const d = parseIsoDate(date)!;
  const month = (company?.fiscalYearStartMonth ?? 1) - 1;
  const year = d.getMonth() >= month ? d.getFullYear() : d.getFullYear() - 1;
  return toIsoDate(new Date(year, month, 1));
}

/** The default period: the fiscal year to date; or what the link that opened the report says. */
export function startFilters(company: CompanyDto | null, link: { from?: string | null; to?: string | null; branchId?: string | null; costCenterId?: string | null } = {}): LedgerFilters {
  const to = link.to || todayIso();
  return { from: link.from || fiscalStart(company, to), to, branchId: link.branchId || null, costCenterId: link.costCenterId || null, compare: 'None' };
}

export function ledgerParams(filters: LedgerFilters, companyId: string | null): ReportParams {
  return { companyId, from: filters.from, to: filters.to, branchId: filters.branchId, costCenterId: filters.costCenterId, compare: filters.compare === 'None' ? null : filters.compare };
}

export type LedgerFilterField = 'company' | 'period' | 'asOf' | 'branch' | 'costCenter' | 'compare';

/**
 * The filter fields of the financial reports inside `<mk-report-page>`: company, fiscal period (a
 * preset that sets the dates), dates, branch, cost center and the comparison period.
 */
@Component({
  selector: 'mk-ledger-filters',
  imports: [TranslatePipe, DimensionPicker, Field, MkDatePicker, MkDateRangePicker, MkSelect],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (has('company') && companyOptions().length > 1) {
      <mk-field for="lf-company" [label]="'report.company' | t"><mk-select inputId="lf-company" [options]="companyOptions()" [value]="scope.companyId()" (valueChange)="scope.select($any($event))" /></mk-field>
    }
    @if (presetOptions().length > 1) {
      <mk-field for="lf-preset" [label]="'accounting.reports.fiscalPeriod' | t"><mk-select inputId="lf-preset" [options]="presetOptions()" [value]="preset()" (valueChange)="choosePreset($any($event))" /></mk-field>
    }
    @if (has('period')) {
      <mk-field for="lf-period" [label]="'report.period' | t"><mk-date-range-picker inputId="lf-period" [value]="range()" (valueChange)="setRange($event)" /></mk-field>
    }
    @if (has('asOf')) {
      <mk-field for="lf-asof" [label]="'report.asOf' | t"><mk-date-picker inputId="lf-asof" [value]="value().to" (valueChange)="setAsOf($event)" [clearable]="false" /></mk-field>
    }
    @if (has('branch') && branchOptions().length > 2) {
      <mk-field for="lf-branch" [label]="'report.branch' | t"><mk-select inputId="lf-branch" [options]="branchOptions()" [value]="value().branchId" (valueChange)="patch({ branchId: $any($event) })" /></mk-field>
    }
    @if (has('costCenter') && canDimensions()) {
      <mk-field for="lf-center" [label]="'lines.costCenter' | t"><mk-dimension-picker inputId="lf-center" kind="CostCenter" clearable [companyId]="scope.companyId()" [placeholder]="'accounting.reports.allCenters' | t" [value]="value().costCenterId" (valueChange)="patch({ costCenterId: $event })" /></mk-field>
    }
    @if (has('compare')) {
      <mk-field for="lf-compare" [label]="'accounting.reports.compare' | t"><mk-select inputId="lf-compare" [options]="compareOptions()" [value]="value().compare" (valueChange)="patch({ compare: $any($event) })" /></mk-field>
    }
  `,
  styles: `
    :host { display: contents; }
    mk-field { flex: 1 1 200px; max-inline-size: 320px; }
  `,
})
export class LedgerFilterFields {
  private readonly api = inject(AccountingApi);
  private readonly session = inject(SessionService);
  private readonly i18n = inject(I18n);
  private readonly prefs = inject(PreferencesService);
  protected readonly scope = inject(CompanyScope);

  readonly value = model.required<LedgerFilters>();
  readonly fields = input<readonly LedgerFilterField[]>(['company', 'period', 'branch', 'costCenter']);

  private readonly years = signal<FiscalYearDto[]>([]);
  protected readonly preset = signal<string>('custom');

  protected readonly canDimensions = computed(() => this.session.can(perm(ACCOUNTING.dimensions, 'view'), ACCOUNTING_MODULE));
  protected readonly range = computed<DateRange | null>(() => ({ from: this.value().from, to: this.value().to }));
  protected readonly companyOptions = computed<SelectOption<string>[]>(() => this.scope.companies().map((c) => ({ value: c.id, label: this.i18n.name(c), hint: c.code })));
  protected readonly branchOptions = computed<SelectOption<string | null>[]>(() => [{ value: null, label: this.i18n.t('report.allBranches') }, ...this.scope.branches().map((b) => ({ value: b.id, label: this.i18n.name(b), hint: b.code }))]);
  protected readonly compareOptions = computed<SelectOption<ReportComparison>[]>(() => [
    { value: 'None', label: this.i18n.t('accounting.reports.compareNone') },
    { value: 'PreviousPeriod', label: this.i18n.t('accounting.reports.comparePeriod') },
    { value: 'PreviousYear', label: this.i18n.t('accounting.reports.compareYear') },
  ]);
  protected readonly presetOptions = computed<SelectOption<string>[]>(() => {
    if (!this.years().length) return [];
    const options: SelectOption<string>[] = [{ value: 'custom', label: this.i18n.t('accounting.reports.customPeriod') }];
    for (const year of [...this.years()].reverse()) {
      options.push({ value: `y:${year.id}`, label: this.i18n.t('accounting.reports.fiscalYear', { name: year.name }), group: year.name });
      for (const p of year.periods) options.push({ value: `p:${p.id}`, label: formatDate(p.startDate, this.prefs.locale(), this.prefs.digitStyle(), 'month'), group: year.name });
    }
    return options;
  });

  constructor() {
    effect(() => {
      const companyId = this.scope.companyId();
      untracked(() => {
        this.years.set([]);
        this.preset.set('custom');
        if (companyId && this.session.can(perm(ACCOUNTING.periods, 'view'), ACCOUNTING_MODULE)) {
          void this.api.fiscalYears(companyId).then((list) => this.years.set(list), () => undefined);
        }
      });
    });
  }

  protected has(field: LedgerFilterField): boolean {
    return this.fields().includes(field);
  }

  protected patch(change: Partial<LedgerFilters>): void {
    this.value.update((v) => ({ ...v, ...change }));
  }

  protected setRange(range: DateRange | null): void {
    this.preset.set('custom');
    if (range?.from || range?.to) this.patch({ from: range.from, to: range.to });
    else this.patch(fiscalYearRange(this.years(), todayIso()));
  }

  protected setAsOf(date: string | null): void {
    this.preset.set('custom');
    if (date) this.patch({ to: date, from: fiscalStart(this.scope.company(), date) });
  }

  protected choosePreset(preset: string): void {
    this.preset.set(preset);
    const [kind, id] = preset.split(':');
    const year = this.years().find((y) => (kind === 'y' ? y.id === id : y.periods.some((p) => p.id === id)));
    const span = kind === 'y' ? year : year?.periods.find((p) => p.id === id);
    if (span) this.patch({ from: span.startDate, to: span.endDate });
  }
}
