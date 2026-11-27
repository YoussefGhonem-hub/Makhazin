import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { PartnersApi } from '../../../core/api/api-partners';
import type { CurrencyDto } from '../../../core/api/api-accounting.types';
import type { AgingGroupBy, AgingReport, AgingRow, PartnerGroupDto, PartnerRole } from '../../../core/api/api-partners.types';
import type { ReportParams } from '../../../core/api/api-reports';
import { I18n } from '../../../core/i18n/i18n.service';
import { MoneyPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { Lookups } from '../../../shared/lookups/lookups';
import { PartnerPicker } from '../../../shared/pickers';
import { ReportPage } from '../../../shared/report/report-page';
import { Field } from '../../../shared/ui/form/field';
import type { SelectOption } from '../../../shared/ui/options';
import { MkRadioGroup } from '../../../shared/ui/radio';
import { MkSelect } from '../../../shared/ui/select';
import { PARTNERS, PARTNERS_MODULE } from '../partners.access';

/** Aging rows carry a `key`; the grid tracks and selects by `id`. */
type Row = AgingRow & { id: string };

/**
 * Aging of receivables or payables by due date (SPEC §8.3: not due, 30, 60, 90 and over 90 days), per partner, group or
 * currency, in the base currency or in one currency. Unapplied advances sit in their own column. A partner row opens
 * the partner's ledger.
 */
@Component({
  selector: 'mk-aging-page',
  imports: [TranslatePipe, MoneyPipe, ReportPage, Field, MkRadioGroup, MkSelect, PartnerPicker],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-report-page
      gridId="partners.aging"
      url="/api/partners/reports/aging"
      [title]="(role() === 'Vendor' ? 'partners.reports.payable' : 'partners.reports.receivable') | t"
      [columns]="columns()"
      [filters]="['asOf', 'company', 'branch']"
      [paramNames]="{ asOf: 'AsOf', companyId: 'CompanyId', branchId: 'BranchId' }"
      [params]="params()"
      [rowsOf]="rowsOf"
      [exportable]="canExport()"
      [printable]="canExport()"
      [clickable]="groupBy() === 'Partner'"
      (loaded)="report.set($any($event))"
      (rowClick)="open($any($event))"
    >
      <mk-field mkReportFilter for="aging-role" [label]="'partners.page.ledger' | t">
        <mk-radio-group inputId="aging-role" appearance="segmented" [options]="roles()" [value]="ledger()" (valueChange)="setRole($any($event))" />
      </mk-field>
      <mk-field mkReportFilter for="aging-group" [label]="'partners.reports.groupBy' | t">
        <mk-select inputId="aging-group" [options]="groupings()" [value]="groupBy()" (valueChange)="groupBy.set($any($event))" />
      </mk-field>
      <mk-field mkReportFilter for="aging-currency" [label]="'partners.ledger.currency' | t" [hint]="'partners.reports.currencyHint' | t">
        <mk-select inputId="aging-currency" [options]="currencyOptions()" [value]="currency()" (valueChange)="currency.set($any($event))" />
      </mk-field>
      <mk-field mkReportFilter for="aging-partner" [label]="'partners.ledger.partner' | t">
        <mk-partner-picker inputId="aging-partner" [value]="partner()" (valueChange)="partner.set($event)" [role]="ledger()" clearable />
      </mk-field>
      @if (groups().length > 1) {
        <mk-field mkReportFilter for="aging-partner-group" [label]="'partners.fields.group' | t">
          <mk-select inputId="aging-partner-group" [options]="groupOptions()" [value]="partnerGroup()" (valueChange)="partnerGroup.set($any($event))" clearable />
        </mk-field>
      }
      @if (report(); as r) {
        <dl mkReportSummary class="summary">
          <div><dt>{{ 'partners.aging.total' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ r.totals.total | mkMoney: r.currency }}</bdi></dd></div>
          <div class="bad"><dt>{{ 'partners.page.overdue' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ overdue() | mkMoney: r.currency }}</bdi></dd></div>
          <div><dt>{{ 'partners.aging.advances' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ r.totals.advances | mkMoney: r.currency }}</bdi></dd></div>
          <div class="net"><dt>{{ 'partners.aging.net' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ r.totals.net | mkMoney: r.currency }}</bdi></dd></div>
        </dl>
      }
    </mk-report-page>
  `,
  styles: `
    .summary { display: grid; gap: 12px; margin: 0; grid-template-columns: repeat(auto-fit, minmax(min(160px, 100%), 1fr)); }
    .summary > div { padding: 12px 16px; border-radius: var(--mk-card-radius); background: var(--mk-surface-container); }
    .summary .net { background: var(--mk-secondary-container); color: var(--mk-on-secondary-container); }
    .bad dd { color: var(--mk-error); }
    dt { font: var(--mk-body-s); opacity: 0.85; }
    dd { margin: 4px 0 0; font: var(--mk-title-m); }
  `,
})
export class AgingPage implements OnInit {
  private readonly api = inject(PartnersApi);
  private readonly i18n = inject(I18n);
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);
  private readonly lookups = inject(Lookups);

  /** Query parameter: `Customer` (receivable) or `Vendor` (payable). */
  readonly role = input<string | null>(null);

  protected readonly ledger = computed<PartnerRole>(() => (this.role() === 'Vendor' ? 'Vendor' : 'Customer'));
  protected readonly groupBy = signal<AgingGroupBy>('Partner');
  protected readonly currency = signal<string | null>(null);
  protected readonly partner = signal<string | null>(null);
  protected readonly partnerGroup = signal<string | null>(null);
  protected readonly groups = signal<PartnerGroupDto[]>([]);
  private readonly currencies = signal<CurrencyDto[]>([]);
  protected readonly report = signal<AgingReport | null>(null);

  protected readonly canExport = computed(() => this.session.can(perm(PARTNERS.reports, 'export'), PARTNERS_MODULE));
  protected readonly roles = computed(() => (['Customer', 'Vendor'] as const).map((value) => ({ value, label: this.i18n.t(`partners.ledgers.${value}`) })));
  protected readonly groupings = computed<SelectOption<AgingGroupBy>[]>(() => (['Partner', 'Group', 'Currency'] as const).map((value) => ({ value, label: this.i18n.t(`partners.reports.by.${value}`) })));
  protected readonly groupOptions = computed<SelectOption<string>[]>(() => this.groups().map((g) => ({ value: g.id, label: this.i18n.name(g), hint: g.code })));
  /** Everything in the base currency, or the items of one currency in that currency. */
  protected readonly currencyOptions = computed<SelectOption<string | null>[]>(() => [
    { value: null, label: this.i18n.t('partners.reports.allCurrencies') },
    ...this.currencies()
      .filter((c) => c.isActive)
      .map((c) => ({ value: c.code, label: this.i18n.name(c), hint: c.code })),
  ]);
  protected readonly params = computed<ReportParams>(() => ({
    Role: this.ledger(),
    GroupBy: this.groupBy(),
    Currency: this.currency(),
    PartnerId: this.partner(),
    PartnerGroupId: this.partnerGroup(),
  }));
  protected readonly overdue = computed(() => {
    const t = this.report()?.totals;
    return t ? t.days0To30 + t.days31To60 + t.days61To90 + t.over90 : 0;
  });

  protected readonly rowsOf = (data: unknown): Row[] => ((data as AgingReport).rows ?? []).map((r) => ({ ...r, id: r.key }));

  protected readonly columns = computed<GridColumn<Row>[]>(() => {
    const currency = this.report()?.currency;
    const money = (field: keyof AgingRow & string, extra: Partial<GridColumn<Row>> = {}): GridColumn<Row> => ({ field, headerKey: `partners.aging.${field}`, type: 'money', currency, filter: 'number', ...extra });
    return [
      { field: 'code', headerKey: 'partners.fields.code', ltr: true, width: '120px', filter: 'text', mobile: 'meta' },
      { field: 'name', headerKey: 'partners.fields.name', value: (r) => this.name(r), filter: 'text', mobile: 'title' },
      money('notDue'),
      money('days0To30'),
      money('days31To60'),
      money('days61To90'),
      money('over90'),
      money('total', { mobile: 'meta' }),
      money('advances'),
      money('net', { mobile: 'subtitle' }),
    ];
  });

  ngOnInit(): void {
    void this.lookups.currencies().then((list) => this.currencies.set(list), () => undefined);
    if (this.session.can(perm(PARTNERS.setup, 'view'), PARTNERS_MODULE)) {
      void this.api.groups().then((list) => this.groups.set(list), () => undefined);
    }
  }

  /** Grouped rows have fixed names from the server; "no group" comes with both languages. */
  private name(row: AgingRow): string {
    return this.i18n.name(row);
  }

  protected setRole(role: PartnerRole): void {
    this.partner.set(null);
    void this.router.navigate([], { queryParams: { role }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  protected open(row: Row): void {
    if (row.partnerId) void this.router.navigate(['/partners', row.partnerId], { queryParams: { tab: 'ledger' } });
  }
}
