import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { VatReturnBox, VatReturnReport } from '../../../core/api/api-tax.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { AmountPipe, DigitsPipe, MoneyPipe, NumberPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { ReportPage } from '../../../shared/report/report-page';
import { Badge } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { TicketCard } from '../../../shared/ui/ticket-card';

/** The not-supported notes the server lists, by country (its own text is English only). */
export const NOT_SUPPORTED: Record<string, readonly string[]> = {
  SA: ['reverseCharge', 'corrections', 'carriedForward', 'government'],
  EG: ['previousCredit', 'adjustments', 'supplyKind'],
};

/** A box's label: its key, unless the key is a technical path (Egypt's boxes have names only). */
export function boxNumber(box: Pick<VatReturnBox, 'key'>): string {
  return /^\d+$/.test(box.key) ? box.key : '';
}

/**
 * The VAT return (P8, ADR 0009 §5), a draft for the accountant: the country's boxes from the tax
 * register, the totals per code, and the reconciliation of the register with every tax account of the
 * period — the two must agree before it is filed.
 */
@Component({
  selector: 'mk-vat-return-page',
  imports: [RouterLink, TranslatePipe, AmountPipe, DigitsPipe, MoneyPipe, NumberPipe, GridCell, ReportPage, Badge, Icon, TicketCard],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-report-page
      gridId="tax.reports.vatReturn"
      url="/api/tax/reports/vat-return"
      [title]="'tax.vat.title' | t"
      [columns]="columns()"
      [filters]="['period', 'company', 'branch']"
      [rowsOf]="rowsOf"
      initialPeriod="lastMonth"
      [pageSize]="100"
      (loaded)="report.set($any($event))"
    >
      <div mkReportSummary class="summary">
        @if (report(); as r) {
          <p class="draft"><mk-icon name="info-circle" [size]="18" />{{ 'tax.vat.draft' | t }}</p>
          <div class="top">
            <mk-ticket-card pine>
              <p class="h-label">{{ (r.netTax < 0 ? 'tax.vat.credit' : 'tax.vat.due') | t }}</p>
              <p class="h-value"><bdi dir="ltr" class="mk-num">{{ abs(r.netTax) | mkMoney: r.baseCurrency }}</bdi></p>
              <dl mkStub class="h-stub">
                <div><dt>{{ 'tax.vat.output' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ r.outputTax | mkMoney: r.baseCurrency }}</bdi></dd></div>
                <div><dt>{{ 'tax.vat.input' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ r.inputTax | mkMoney: r.baseCurrency }}</bdi></dd></div>
              </dl>
            </mk-ticket-card>

            <section class="card recon" [class.off]="!r.isReconciled">
              <h2>
                <mk-icon [name]="r.isReconciled ? 'check-circle' : 'exclamation-triangle'" [size]="20" />
                {{ (r.isReconciled ? 'tax.vat.reconciled' : 'tax.vat.notReconciled') | t }}
              </h2>
              <p class="hint">{{ 'tax.vat.reconHint' | t }}</p>
              <div class="scroll" tabindex="0" role="region" [attr.aria-label]="'tax.vat.reconciliation' | t">
                <table>
                  <thead>
                    <tr><th scope="col">{{ 'tax.vat.account' | t }}</th><th scope="col" class="num">{{ 'tax.vat.register' | t }}</th><th scope="col" class="num">{{ 'tax.vat.ledger' | t }}</th><th scope="col" class="num">{{ 'tax.vat.difference' | t }}</th></tr>
                  </thead>
                  <tbody>
                    @for (row of r.reconciliation; track row.accountId) {
                      <tr [class.off]="row.difference !== 0">
                        <td>
                          @if (canLedger()) {
                            <a [routerLink]="'/accounting/reports/general-ledger'" [queryParams]="{ accountId: row.accountId, companyId: r.companyId, from: r.from, to: r.to, branchId: r.branchId }"><bdi dir="ltr" class="code">{{ row.accountCode | mkDigits }}</bdi> {{ name(row) }}</a>
                          } @else {
                            <bdi dir="ltr" class="code">{{ row.accountCode | mkDigits }}</bdi> {{ name(row) }}
                          }
                        </td>
                        <td class="num"><bdi dir="ltr" class="mk-num">{{ row.register | mkAmount: r.baseCurrency }}</bdi></td>
                        <td class="num"><bdi dir="ltr" class="mk-num">{{ row.ledger | mkAmount: r.baseCurrency }}</bdi></td>
                        <td class="num"><bdi dir="ltr" class="mk-num">{{ row.difference | mkAmount: r.baseCurrency }}</bdi></td>
                      </tr>
                    } @empty {
                      <tr><td colspan="4" class="hint">{{ 'tax.vat.noAccounts' | t }}</td></tr>
                    }
                  </tbody>
                </table>
              </div>
            </section>
          </div>

          @if (r.codes.length) {
            <section class="card">
              <h2>{{ 'tax.vat.byCode' | t }}</h2>
              <div class="scroll" tabindex="0" role="region" [attr.aria-label]="'tax.vat.byCode' | t">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">{{ 'tax.codes.code' | t }}</th>
                      <th scope="col">{{ 'tax.vat.side' | t }}</th>
                      <th scope="col" class="num">{{ 'tax.codes.rate' | t }}</th>
                      <th scope="col" class="num">{{ 'tax.vat.base' | t }}</th>
                      <th scope="col" class="num">{{ 'tax.vat.tax' | t }}</th>
                      <th scope="col" class="num">{{ 'tax.vat.documents' | t }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (c of r.codes; track c.taxCodeId + c.direction + c.rate) {
                      <tr>
                        <td><bdi dir="ltr">{{ c.code }}</bdi> {{ name(c) }}</td>
                        <td>{{ 'tax.direction.' + c.direction | t }}</td>
                        <td class="num"><bdi dir="ltr">{{ c.rate | mkNumber: { maximumFractionDigits: 4 } }}%</bdi></td>
                        <td class="num"><bdi dir="ltr" class="mk-num">{{ c.baseAmount | mkAmount: r.baseCurrency }}</bdi></td>
                        <td class="num"><bdi dir="ltr" class="mk-num">{{ c.taxAmount | mkAmount: r.baseCurrency }}</bdi></td>
                        <td class="num"><bdi dir="ltr">{{ c.count | mkNumber }}</bdi></td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            </section>
          }

          @if (r.notSupported.length) {
            <section class="card notes">
              <h2>{{ 'tax.vat.notSupported' | t }}</h2>
              <ul>
                @for (key of notes(); track key) {
                  <li>{{ 'tax.vat.notes.' + key | t }}</li>
                }
              </ul>
            </section>
          }
          <h2 class="boxes">{{ 'tax.vat.boxes' | t }}</h2>
        }
      </div>
      <ng-template mkCell="label" let-row>
        <span [class.total]="isTotal($any(row))">
          @if (boxNumber($any(row)); as n) {
            <bdi dir="ltr" class="code">{{ n | mkDigits }}</bdi>
          }
          {{ name($any(row)) }}
        </span>
        @if (!$any(row).supported) {
          <mk-badge tone="warning">{{ 'tax.vat.byHand' | t }}</mk-badge>
        }
      </ng-template>
      <ng-template mkCell="amount" let-row>@if ($any(row).amount) {<bdi dir="ltr" class="mk-num" [class.total]="isTotal($any(row))">{{ $any(row).amount | mkAmount: currency() }}</bdi>}</ng-template>
      <ng-template mkCell="tax" let-row><bdi dir="ltr" class="mk-num" [class.total]="isTotal($any(row))">{{ $any(row).tax | mkAmount: currency() }}</bdi></ng-template>
    </mk-report-page>
  `,
  styles: `
    .summary { display: grid; gap: 16px; }
    .draft { display: flex; align-items: center; gap: 8px; margin: 0; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
    .top { display: grid; gap: 16px; grid-template-columns: minmax(0, 1fr); align-items: start; }
    @media (min-width: 1100px) { .top { grid-template-columns: minmax(280px, 380px) minmax(0, 1fr); } }
    .h-label { margin: 0; font: var(--mk-body-m); opacity: 0.85; }
    .h-value { margin: 4px 0 0; font: var(--mk-headline-s); }
    .h-stub { display: flex; flex-wrap: wrap; gap: 8px 28px; margin: 0; }
    dt { font: var(--mk-label-m); opacity: 0.85; }
    dd { margin: 2px 0 0; font: var(--mk-title-s); }
    .card { display: grid; gap: 8px; min-inline-size: 0; padding: 16px 20px; border: 1px solid var(--mk-outline-variant); border-radius: var(--mk-card-radius); background: var(--mk-card); }
    .card h2, .boxes { display: flex; align-items: center; gap: 8px; margin: 0; font: var(--mk-title-s); }
    .recon h2 { color: var(--mk-primary); }
    .recon.off h2 { color: var(--mk-error); }
    .hint { margin: 0; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .scroll { overflow-x: auto; }
    table { inline-size: 100%; min-inline-size: 520px; border-collapse: collapse; font: var(--mk-body-m); }
    th { padding: 6px 8px; text-align: start; background: var(--mk-panel); color: var(--mk-on-surface-variant); font: var(--mk-label-m); }
    td { padding: 6px 8px; border-block-end: 1px solid var(--mk-outline-variant); }
    tr.off td { color: var(--mk-error); }
    td a { color: inherit; }
    .num { text-align: end; white-space: nowrap; }
    .code { color: var(--mk-on-surface-variant); margin-inline-end: 6px; }
    .total { font-weight: 600; }
    .notes ul { margin: 0; padding-inline-start: 18px; font: var(--mk-body-m); }
  `,
})
export class VatReturnPage {
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);

  protected readonly report = signal<VatReturnReport | null>(null);
  protected readonly currency = computed(() => this.report()?.baseCurrency ?? 'EGP');
  protected readonly canLedger = computed(() => this.session.can('gl.reports.view', 'accounting'));
  protected readonly notes = computed(() => NOT_SUPPORTED[this.report()?.country ?? 'EG'] ?? []);
  protected readonly boxNumber = boxNumber;
  protected readonly rowsOf = (data: unknown) => (data as VatReturnReport).boxes.map((b) => ({ ...b, id: b.key }));

  protected readonly columns = computed<GridColumn<VatReturnBox & { id: string }>[]>(() => [
    { field: 'section', headerKey: 'tax.vat.section', value: (b) => this.i18n.t(`tax.vat.sections.${b.section}`), groupable: true, hidden: true },
    { field: 'label', headerKey: 'tax.vat.box', type: 'custom', sortable: false, value: (b) => `${b.key} ${this.name(b)}`, mobile: 'title' },
    { field: 'amount', headerKey: 'tax.vat.base', type: 'custom', align: 'end', sortable: false, width: '170px', value: (b) => b.amount, mobile: 'meta' },
    { field: 'tax', headerKey: 'tax.vat.tax', type: 'custom', align: 'end', sortable: false, width: '170px', value: (b) => b.tax, mobile: 'meta' },
    { field: 'count', headerKey: 'tax.vat.documents', align: 'end', ltr: true, sortable: false, width: '120px', value: (b) => (b.count ? String(b.count) : ''), mobile: 'none' },
  ]);

  protected name(row: { nameAr: string; nameEn: string }): string {
    return this.i18n.name(row);
  }

  protected abs(value: number): number {
    return Math.abs(value);
  }

  protected isTotal(box: VatReturnBox): boolean {
    return box.section === 'summary' || /(^|\.)total$|^(6|12|13|16)$/.test(box.key);
  }
}
