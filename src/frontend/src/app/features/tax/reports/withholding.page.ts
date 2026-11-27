import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import type { TaxSide, WithholdingReport, WithholdingRow } from '../../../core/api/api-tax.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { MoneyPipe, TranslatePipe } from '../../../core/i18n/pipes';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { ReportPage } from '../../../shared/report/report-page';
import { Field } from '../../../shared/ui/form/field';
import type { SelectOption } from '../../../shared/ui/options';
import { MkSelect } from '../../../shared/ui/select';

/**
 * Withholding tax (P8, SPEC §10.5) by party and transaction type: what the company deducted from its
 * vendors (Egypt, Form 41) and what its customers deducted from it, from the tax register.
 */
@Component({
  selector: 'mk-withholding-page',
  imports: [TranslatePipe, MoneyPipe, ReportPage, Field, MkSelect],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-report-page
      gridId="tax.reports.withholding"
      url="/api/tax/reports/withholding"
      [title]="'tax.withholding.title' | t"
      [columns]="columns()"
      [filters]="['period', 'company', 'branch']"
      [params]="{ direction: direction() }"
      [rowsOf]="rowsOf"
      initialPeriod="lastMonth"
      (loaded)="report.set($any($event))"
    >
      <mk-field mkReportFilter for="wht-direction" [label]="'tax.withholding.kind' | t">
        <mk-select inputId="wht-direction" [options]="directionOptions()" [value]="direction()" (valueChange)="direction.set($any($event))" />
      </mk-field>
      <div mkReportSummary class="sums">
        @if (report(); as r) {
          <div><span>{{ 'tax.withholding.deducted' | t }}</span><bdi dir="ltr" class="mk-num">{{ r.deducted | mkMoney: r.baseCurrency }}</bdi></div>
          <div><span>{{ 'tax.withholding.suffered' | t }}</span><bdi dir="ltr" class="mk-num">{{ r.suffered | mkMoney: r.baseCurrency }}</bdi></div>
          <p class="hint">{{ 'tax.withholding.hint' | t }}</p>
        }
      </div>
    </mk-report-page>
  `,
  styles: `
    .sums { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 32px; padding: 14px 18px; border: 1px solid var(--mk-outline-variant); border-radius: var(--mk-card-radius); background: var(--mk-card); }
    .sums div { display: grid; gap: 2px; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .sums bdi { font: var(--mk-title-m); color: var(--mk-on-surface); }
    .hint { flex: 1 1 260px; margin: 0; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
  `,
})
export class WithholdingPage {
  private readonly i18n = inject(I18n);

  protected readonly direction = signal<TaxSide | null>('Input');
  protected readonly report = signal<WithholdingReport | null>(null);
  protected readonly rowsOf = (data: unknown) => (data as WithholdingReport).rows.map((r, i) => ({ ...r, id: String(i) }));
  protected readonly directionOptions = computed<SelectOption<TaxSide | null>[]>(() => [
    { value: 'Input', label: this.i18n.t('tax.withholding.fromVendors') },
    { value: 'Output', label: this.i18n.t('tax.withholding.byCustomers') },
    { value: null, label: this.i18n.t('tax.withholding.both') },
  ]);
  protected readonly columns = computed<GridColumn<WithholdingRow & { id: string }>[]>(() => {
    const currency = this.report()?.baseCurrency ?? 'EGP';
    return [
      { field: 'direction', headerKey: 'tax.withholding.kind', value: (r) => this.i18n.t(r.direction === 'Input' ? 'tax.withholding.fromVendors' : 'tax.withholding.byCustomers'), groupable: true, hidden: this.direction() !== null },
      { field: 'partyName', headerKey: 'tax.withholding.party', groupable: true, mobile: 'title' },
      { field: 'partyTaxNumber', headerKey: 'tax.partners.taxNumber', ltr: true, mobile: 'meta' },
      { field: 'code', headerKey: 'tax.codes.code', ltr: true, groupable: true, width: '130px' },
      { field: 'name', headerKey: 'tax.withholding.type', value: (r) => this.i18n.name(r), groupable: true, mobile: 'subtitle' },
      { field: 'rate', headerKey: 'tax.codes.rate', align: 'end', ltr: true, width: '90px', value: (r) => `${r.rate}%` },
      { field: 'baseAmount', headerKey: 'tax.vat.base', type: 'money', currency, width: '150px' },
      { field: 'taxAmount', headerKey: 'tax.withholding.amount', type: 'money', currency, width: '150px', mobile: 'meta' },
      { field: 'count', headerKey: 'tax.vat.documents', type: 'number', width: '110px' },
    ];
  });
}
