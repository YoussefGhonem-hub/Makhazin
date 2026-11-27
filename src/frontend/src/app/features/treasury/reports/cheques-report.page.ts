import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import type { ChequeReport, ChequeReportRow } from '../../../core/api/api-treasury.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { MoneyPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { GridCell } from '../../../shared/data-grid/data-grid';
import { ReportPage } from '../../../shared/report/report-page';
import { StatusChip } from '../../../shared/ui/chips';
import { Field } from '../../../shared/ui/form/field';
import type { SelectOption } from '../../../shared/ui/options';
import { MkSelect } from '../../../shared/ui/select';
import { CHEQUE_TONES } from '../cheque-model';
import { TREASURY_MODULE } from '../treasury.access';

const BUCKETS = ['overdue', '0-7', '8-30', '31-90', '90+'] as const;

/**
 * Cheques received and issued at a date (ADR 0008): every cheque with its status and days to due, the totals per
 * status, and the open ones by when they fall due (overdue, this week, this month, the quarter, later).
 */
@Component({
  selector: 'mk-cheques-report-page',
  imports: [TranslatePipe, MoneyPipe, ReportPage, GridCell, Field, MkSelect, StatusChip],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-report-page
      gridId="tr.chequesReport"
      url="/api/treasury/reports/cheques"
      [title]="'treasury.reports.cheques' | t"
      [columns]="columns()"
      [filters]="['asOf', 'company']"
      [params]="params()"
      [exportable]="canExport()"
      [printable]="canExport()"
      clickable
      (loaded)="report.set($any($event))"
      (rowClick)="open($event)"
    >
      <mk-field mkReportFilter for="cr-direction" [label]="'treasury.chequeReport.direction' | t">
        <mk-select inputId="cr-direction" [options]="directions()" [value]="direction()" (valueChange)="direction.set($any($event))" />
      </mk-field>
      <mk-field mkReportFilter for="cr-status" [label]="'common.status' | t">
        <mk-select inputId="cr-status" [options]="statuses()" [value]="status()" (valueChange)="status.set($any($event))" />
      </mk-field>
      <div mkReportSummary class="summary">
        @if (report(); as r) {
          @for (side of sides(); track side) {
            <section class="side" [attr.aria-label]="'treasury.chequeReport.' + side | t">
              <h2>{{ 'treasury.chequeReport.' + side | t }}</h2>
              <ul class="buckets">
                @for (b of buckets; track b) {
                  <li [class.overdue]="b === 'overdue'">
                    <span class="name">{{ 'treasury.chequeReport.buckets.' + b | t }}</span>
                    <bdi dir="ltr" class="mk-num">{{ bucket(r, side, b).amountBase | mkMoney: r.baseCurrency }}</bdi>
                    <span class="count">{{ 'treasury.chequeReport.count' | t: { count: bucket(r, side, b).count } }}</span>
                  </li>
                }
              </ul>
            </section>
          }
        }
      </div>
      <ng-template mkCell="status" let-row>
        <mk-status-chip [tone]="tones[$any(row).status] ?? 'outline'">{{ 'treasury.cheques.status.' + $any(row).status | t }}</mk-status-chip>
      </ng-template>
    </mk-report-page>
  `,
  styles: `
    .summary { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(360px, 100%), 1fr)); }
    .side { padding: 14px 16px; border-radius: var(--mk-card-radius); background: var(--mk-card); }
    :host-context([data-density='desktop']) .side { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    h2 { margin: 0 0 8px; font: var(--mk-title-s); }
    .buckets { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; }
    .buckets li { display: flex; align-items: center; gap: 10px; font: var(--mk-body-m); }
    .buckets .name { flex: 1; }
    .buckets .count { inline-size: 84px; color: var(--mk-on-surface-variant); font: var(--mk-body-s); text-align: end; }
    .buckets .overdue { color: var(--mk-error); }
  `,
})
export class ChequesReportPage {
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);
  private readonly i18n = inject(I18n);

  /** Query parameter: `Receipt` (received) or `Payment` (issued). */
  readonly side = input<string | null>(null);

  protected readonly tones = CHEQUE_TONES;
  protected readonly buckets = BUCKETS;
  protected readonly report = signal<ChequeReport | null>(null);
  protected readonly direction = signal<string | null>(null);
  protected readonly status = signal<string | null>(null);
  protected readonly canExport = computed(() => this.session.can('tr.reports.export', TREASURY_MODULE));
  protected readonly params = computed(() => ({ direction: this.direction() ?? this.sideValue(), status: this.status() }));
  protected readonly sides = computed(() => {
    const d = this.params().direction;
    return d === 'Receipt' ? (['Receipt'] as const) : d === 'Payment' ? (['Payment'] as const) : (['Receipt', 'Payment'] as const);
  });
  protected readonly directions = computed<SelectOption<string | null>[]>(() => [
    { value: null, label: this.i18n.t('treasury.chequeReport.both') },
    { value: 'Receipt', label: this.i18n.t('treasury.chequeReport.Receipt') },
    { value: 'Payment', label: this.i18n.t('treasury.chequeReport.Payment') },
  ]);
  protected readonly statuses = computed<SelectOption<string | null>[]>(() => {
    const d = this.params().direction;
    const incoming = ['InSafe', 'Deposited', 'Collected', 'Bounced'];
    const outgoing = ['Issued', 'Cleared', 'Cancelled'];
    const list = d === 'Receipt' ? incoming : d === 'Payment' ? outgoing : [...incoming, ...outgoing];
    return [{ value: null, label: this.i18n.t('treasury.chequeReport.anyStatus') }, ...list.map((value) => ({ value, label: this.i18n.t(`treasury.cheques.status.${value}`) }))];
  });

  protected readonly columns = computed<GridColumn<ChequeReportRow>[]>(() => {
    const base = this.report()?.baseCurrency;
    return [
      { field: 'direction', headerKey: 'treasury.chequeReport.direction', groupable: true, value: (r) => this.i18n.t(`treasury.chequeReport.${r.direction}`), width: '120px' },
      { field: 'number', headerKey: 'treasury.cheques.number', ltr: true, width: '120px', mobile: 'title' },
      { field: 'dueDate', headerKey: 'treasury.cheques.dueDate', type: 'date', width: '120px', mobile: 'meta' },
      { field: 'daysToDue', headerKey: 'treasury.chequeReport.daysToDue', type: 'number', width: '110px' },
      { field: 'party', headerKey: 'treasury.chequeReport.party', mobile: 'subtitle' },
      { field: 'partnerName', headerKey: 'treasury.chequeReport.partner', hidden: true },
      { field: 'bankName', headerKey: 'treasury.cheques.bank', groupable: true, hidden: true },
      { field: 'accountCode', headerKey: 'treasury.chequeReport.account', ltr: true, groupable: true },
      { field: 'status', headerKey: 'common.status', type: 'custom', groupable: true, mobile: 'status', width: '140px' },
      { field: 'amount', headerKey: 'treasury.voucher.amount', type: 'money' },
      { field: 'currencyCode', headerKey: 'treasury.voucher.currency', ltr: true, width: '90px', groupable: true },
      { field: 'amountBase', headerKey: 'treasury.chequeReport.amountBase', type: 'money', currency: base, mobile: 'meta' },
      { field: 'sourceNumber', headerKey: 'treasury.cheques.voucher', ltr: true, hidden: true },
    ];
  });

  private sideValue(): string | null {
    const side = this.side();
    return side === 'Receipt' || side === 'Payment' ? side : null;
  }

  protected bucket(report: ChequeReport, direction: 'Receipt' | 'Payment', bucket: string): { count: number; amountBase: number } {
    return report.byDue.find((b) => b.direction === direction && b.bucket === bucket) ?? { count: 0, amountBase: 0 };
  }

  protected open(row: ChequeReportRow): void {
    void this.router.navigate(['/treasury/cheques', row.direction === 'Receipt' ? 'incoming' : 'outgoing', row.id]);
  }
}
