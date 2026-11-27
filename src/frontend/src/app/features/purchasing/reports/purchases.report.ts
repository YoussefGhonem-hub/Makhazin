import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import type { PurchasesReport, PurchasesRow } from '../../../core/api/api-purchasing.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { AmountPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SENSITIVE } from '../../../core/session/permission-keys';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { ReportPage } from '../../../shared/report/report-page';
import { SensitiveDirective } from '../../../shared/security/sensitive';
import { Field } from '../../../shared/ui/form/field';
import { MkRadioGroup, RadioOption } from '../../../shared/ui/radio';

/**
 * Purchases by vendor or by item (SPEC §6 reports, `/purchasing/reports/purchases`): over a period,
 * the quantity, net and tax in the base currency and the number of bills of each vendor or item;
 * the amounts for users who may see purchase prices. A vendor opens its rating page.
 */
@Component({
  selector: 'mk-pu-purchases-report',
  imports: [ReactiveFormsModule, TranslatePipe, AmountPipe, SensitiveDirective, ReportPage, Field, MkRadioGroup],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-report-page
      gridId="pu.reports.purchases"
      url="/api/purchasing/reports/purchases"
      [title]="'purchasing.reports.purchases.title' | t"
      [columns]="columns()"
      [filters]="['period', 'company']"
      [params]="{ groupBy: groupBy() }"
      [clickable]="groupBy() === 'vendor'"
      (loaded)="data.set($any($event))"
      (rowClick)="open($any($event))"
    >
      <mk-field mkReportFilter for="pr-group" [label]="'purchasing.reports.purchases.groupBy' | t">
        <mk-radio-group inputId="pr-group" appearance="segmented" [options]="groupOptions()" [formControl]="group" [ariaLabel]="'purchasing.reports.purchases.groupBy' | t" />
      </mk-field>
      @if (data(); as d) {
        <p mkReportSummary class="summary" *mkSensitive="keys.viewPurchasePrice; of: d; field: 'totalBase'">
          {{ 'purchasing.reports.purchases.total' | t }} <bdi dir="ltr" class="mk-num">{{ d.totalBase | mkAmount: d.baseCurrency }} {{ d.baseCurrency }}</bdi>
        </p>
      }
    </mk-report-page>
  `,
  styles: `
    .summary { margin: 0; font: var(--mk-title-s); }
  `,
})
export class PurchasesReportPage {
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  protected readonly keys = SENSITIVE;

  protected readonly group = new FormControl<'vendor' | 'item'>('vendor', { nonNullable: true });
  protected readonly groupBy = signal<'vendor' | 'item'>('vendor');
  protected readonly data = signal<PurchasesReport | null>(null);
  protected readonly groupOptions = computed<RadioOption<'vendor' | 'item'>[]>(() => {
    this.i18n.locale();
    return [
      { value: 'vendor', label: this.i18n.t('purchasing.reports.purchases.byVendor') },
      { value: 'item', label: this.i18n.t('purchasing.reports.purchases.byItem') },
    ];
  });

  protected readonly columns = computed<GridColumn<PurchasesRow>[]>(() => {
    const base = this.data()?.baseCurrency ?? undefined;
    return [
      { field: 'code', headerKey: 'purchasing.reports.code', ltr: true, mobile: 'meta' },
      { field: 'name', headerKey: this.groupBy() === 'vendor' ? 'purchasing.fields.vendor' : 'lines.item', mobile: 'title' },
      { field: 'quantity', headerKey: 'lines.quantity', type: 'number' },
      { field: 'netBase', headerKey: 'purchasing.reports.netBase', type: 'money', currency: base, sensitive: SENSITIVE.viewPurchasePrice, mobile: 'subtitle' },
      { field: 'taxBase', headerKey: 'purchasing.reports.taxBase', type: 'money', currency: base, sensitive: SENSITIVE.viewPurchasePrice },
      { field: 'documents', headerKey: 'purchasing.reports.documents', type: 'number' },
    ];
  });

  constructor() {
    this.group.valueChanges.subscribe((g) => this.groupBy.set(g));
  }

  protected open(row: PurchasesRow): void {
    if (this.groupBy() === 'vendor') void this.router.navigate(['/purchasing/vendors', row.key]);
  }
}
