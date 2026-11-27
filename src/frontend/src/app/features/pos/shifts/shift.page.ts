import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PosApi } from '../../../core/api/api-pos';
import type { ShiftDto, ShiftReportDto } from '../../../core/api/api-pos.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { AmountPipe, DatePipe, NamePipe, NumberPipe, QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { PageService } from '../../../core/layout/page.service';
import { CanDirective } from '../../../core/session/can.directive';
import { SessionService } from '../../../core/session/session.service';
import { saveBlob } from '../../../shared/data-grid/saved-filters';
import { printBlob } from '../../../shared/report/report-page';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import type { MenuItem } from '../../../shared/ui/menu';
import { MkMenuButton } from '../../../shared/ui/menu';
import { Page } from '../../../shared/ui/page';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../../shared/ui/state-switcher';
import { TicketCard } from '../../../shared/ui/ticket-card';
import { POS_MODULE } from '../pos.access';
import { PosNames } from '../shared/pos-names';
import { PosFlags, PosShiftStatusChip } from '../shared/pos-parts';
import { varianceTone } from '../shared/pos-rules';
import { POS_STYLES } from '../shared/pos-styles';
import { PosJournalEntries } from '../shared/pos-journal';
import { ForceCloseDialog } from './force-close-dialog';

/**
 * A shift and its X / Z report (P13, ADR 0015 §4): X while it is open (live), Z once closed. The counts per tender (float, sales, refunds,
 * cash in and out, expected, counted, variance), the sales and returns, each tax code, voided lines and receipts, supervisor overrides, the
 * flags, the top items; the 80 mm print and the Excel / PDF export; and, for `pos.shifts` Approve, the forced close of a shift that cannot
 * finish (a till that never sent everything it declared).
 */
@Component({
  selector: 'mk-pos-shift-page',
  imports: [
    RouterLink,
    TranslatePipe,
    AmountPipe,
    DatePipe,
    NamePipe,
    NumberPipe,
    QuantityPipe,
    CanDirective,
    Page,
    MkButton,
    MkMenuButton,
    Badge,
    Icon,
    Skeleton,
    StateSwitcher,
    StateTemplate,
    TicketCard,
    PosShiftStatusChip,
    PosFlags,
    ForceCloseDialog,
    PosJournalEntries,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="title()" width="wide">
      @if (report(); as r) {
        <button *mkCan="'pos.shifts.print'; module: module" mkActions type="button" mkButton="outlined" [loading]="printing()" (click)="print()"><mk-icon name="print" />{{ 'pos.shifts.print' | t }}</button>
        @if (canExport()) {
          <mk-menu-button mkActions [items]="exportItems()" [text]="'pos.shifts.export' | t" icon="download" variant="outlined" [label]="'pos.shifts.export' | t" />
        }
        @if (canForce() && r.status !== 'Closed') {
          <button mkActions type="button" mkButton="danger" (click)="forcing.set(true)"><mk-icon name="lock" />{{ 'pos.shifts.forceClose' | t }}</button>
        }
      }
      <mk-state-switcher [state]="state()" [errorMessage]="error()" (retry)="load()">
        <ng-template mkState="loading"><mk-skeleton height="420px" radius="18px" /></ng-template>
        <ng-template mkState="content">
          @if (report(); as r) {
            @let t = r.totals;
            @let cur = r.currencyCode;
            <div class="stack">
              <div class="chips">
                <mk-pos-shift-status [status]="r.status" />
                <mk-badge [tone]="r.kind === 'Z' ? 'success' : 'info'">{{ 'pos.shifts.report' + r.kind | t }}</mk-badge>
                <mk-badge tone="neutral">{{ 'pos.glMode.' + r.glMode | t }}</mk-badge>
                @if (r.forced) {
                  <mk-badge tone="warning"><mk-icon name="lock" [size]="13" />{{ 'pos.shifts.forced' | t }}</mk-badge>
                }
                @if (shift()?.openedOffline) {
                  <mk-badge tone="neutral"><mk-icon name="wifi-off" [size]="13" />{{ 'pos.shifts.openedOffline' | t }}</mk-badge>
                }
              </div>

              @if (r.status === 'Closing') {
                <div class="banner warning" role="status">
                  <mk-icon name="hourglass" [size]="18" />
                  <div>
                    <strong>{{ 'pos.shifts.closingTitle' | t: { count: r.missingItems.length } }}</strong>
                    <p class="hint-on">{{ 'pos.shifts.closingHint' | t }}</p>
                  </div>
                </div>
              } @else if (r.status === 'Open') {
                <div class="banner info" role="status"><mk-icon name="info-circle" [size]="18" /><span>{{ 'pos.shifts.liveHint' | t }}</span></div>
              }

              <div class="top">
                <mk-ticket-card pine class="hero">
                  <div class="hero-body">
                    <span class="hero-label">{{ 'pos.shifts.netTotal' | t }}</span>
                    <bdi dir="ltr" class="mk-num hero-value">{{ t.netTotal | mkAmount: cur }}</bdi>
                    <span class="hero-sub">
                      {{ 'pos.shifts.salesCount' | t: { count: t.sales } }} · {{ 'pos.shifts.returnsCount' | t: { count: t.returns } }}
                    </span>
                  </div>
                  <div mkStub class="hero-stub">
                    <div><span>{{ 'pos.shifts.cashExpected' | t }}</span><bdi dir="ltr" class="mk-num">{{ cash()?.expected ?? 0 | mkAmount: cur }}</bdi></div>
                    <div><span>{{ 'pos.shifts.cashCounted' | t }}</span><bdi dir="ltr" class="mk-num">{{ cash()?.counted === null || cash()?.counted === undefined ? '—' : (cash()!.counted! | mkAmount: cur) }}</bdi></div>
                    <div><span>{{ 'pos.shifts.variance' | t }}</span><bdi dir="ltr" class="mk-num" [attr.data-tone]="tone(t.cashVariance)">{{ t.cashVariance === null || t.cashVariance === undefined ? '—' : (t.cashVariance | mkAmount: cur) }}</bdi></div>
                  </div>
                </mk-ticket-card>

                <section class="card" aria-labelledby="s-facts">
                  <h2 id="s-facts"><mk-icon name="clock" [size]="18" />{{ 'pos.shifts.shift' | t }}</h2>
                  <dl class="facts">
                    <div><dt>{{ 'pos.fields.terminal' | t }}</dt><dd>
                      @if (canTerminals) {
                        <a class="link" [routerLink]="['/pos/terminals', r.terminalId]"><bdi dir="ltr">{{ r.terminalCode }}</bdi> · {{ terminalName(r) }}</a>
                      } @else {
                        <bdi dir="ltr">{{ r.terminalCode }}</bdi> · {{ terminalName(r) }}
                      }
                    </dd></div>
                    <div><dt>{{ 'pos.fields.device' | t }}</dt><dd>
                      @if (canTerminals) {
                        <a class="link" [routerLink]="['/pos/devices', r.deviceId]"><bdi dir="ltr">{{ r.deviceCode }}</bdi></a>
                      } @else {
                        <bdi dir="ltr">{{ r.deviceCode }}</bdi>
                      }
                    </dd></div>
                    <div><dt>{{ 'pos.fields.cashier' | t }}</dt><dd>{{ r.cashierName || '—' }}</dd></div>
                    <div><dt>{{ 'pos.fields.branch' | t }}</dt><dd>{{ names.branchName(r.branchId) || '—' }}</dd></div>
                    <div><dt>{{ 'pos.shifts.openedAt' | t }}</dt><dd>{{ r.openedAt | mkDate: 'datetime' }}</dd></div>
                    <div><dt>{{ 'pos.shifts.closedAt' | t }}</dt><dd>{{ (r.closedAt | mkDate: 'datetime') || '—' }}</dd></div>
                    @if (r.finalizedAt && r.finalizedAt !== r.closedAt) {
                      <div><dt>{{ 'pos.shifts.finalizedAt' | t }}</dt><dd>{{ r.finalizedAt | mkDate: 'datetime' }}</dd></div>
                    }
                    <div><dt>{{ 'pos.shifts.openingFloat' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ r.openingFloat | mkAmount: cur }}</bdi></dd></div>
                    @if (shift()?.closedBy && r.forced) {
                      <div><dt>{{ 'pos.shifts.closedBy' | t }}</dt><dd>{{ names.userName(shift()!.closedBy) || '—' }}</dd></div>
                    }
                  </dl>
                  @if (shift()?.notes || shift()?.closeNotes) {
                    <dl class="facts">
                      @if (shift()?.notes) {
                        <div><dt>{{ 'pos.shifts.notes' | t }}</dt><dd>{{ shift()!.notes }}</dd></div>
                      }
                      @if (shift()?.closeNotes) {
                        <div><dt>{{ 'pos.shifts.closeNotes' | t }}</dt><dd>{{ shift()!.closeNotes }}</dd></div>
                      }
                    </dl>
                  }
                  <div class="row">
                    <a *mkCan="'pos.sales.view'; module: module" mkButton="tonal" size="sm" routerLink="/pos/receipts" [queryParams]="{ shiftId: r.shiftId }"><mk-icon name="receipt" />{{ 'pos.shifts.receipts' | t }}</a>
                    <a *mkCan="'pos.cashMovements.view'; module: module" mkButton="text" size="sm" routerLink="/pos/cash-movements" [queryParams]="{ shiftId: r.shiftId }"><mk-icon name="hand-coins" />{{ 'pos.shifts.cashMovements' | t }}</a>
                  </div>
                </section>
              </div>

              <section class="card" aria-labelledby="s-tenders">
                <h2 id="s-tenders"><mk-icon name="wallet" [size]="18" />{{ 'pos.shifts.tenders' | t }}</h2>
                <div class="table-wrap">
                  <table class="table">
                    <thead>
                      <tr>
                        <th scope="col">{{ 'pos.shifts.tender' | t }}</th>
                        <th scope="col" class="num">{{ 'pos.shifts.float' | t }}</th>
                        <th scope="col" class="num">{{ 'pos.shifts.sales' | t }}</th>
                        <th scope="col" class="num">{{ 'pos.shifts.refunds' | t }}</th>
                        <th scope="col" class="num">{{ 'pos.shifts.cashIn' | t }}</th>
                        <th scope="col" class="num">{{ 'pos.shifts.cashOut' | t }}</th>
                        <th scope="col" class="num">{{ 'pos.shifts.expected' | t }}</th>
                        <th scope="col" class="num">{{ 'pos.shifts.counted' | t }}</th>
                        <th scope="col" class="num">{{ 'pos.shifts.variance' | t }}</th>
                      </tr>
                    </thead>
                    <tbody>
                      @for (m of t.methods; track m.methodKey) {
                        <tr>
                          <th scope="row">{{ m | mkName }} <span class="sub">{{ 'pos.paymentKind.' + m.kind | t }}</span></th>
                          <td class="num"><bdi dir="ltr" class="mk-num">{{ m.float | mkAmount: cur }}</bdi></td>
                          <td class="num"><bdi dir="ltr" class="mk-num">{{ m.sales | mkAmount: cur }}</bdi></td>
                          <td class="num"><bdi dir="ltr" class="mk-num">{{ m.refunds | mkAmount: cur }}</bdi></td>
                          <td class="num"><bdi dir="ltr" class="mk-num">{{ m.cashIn | mkAmount: cur }}</bdi></td>
                          <td class="num"><bdi dir="ltr" class="mk-num">{{ m.cashOut | mkAmount: cur }}</bdi></td>
                          <td class="num"><bdi dir="ltr" class="mk-num">{{ m.expected | mkAmount: cur }}</bdi></td>
                          <td class="num"><bdi dir="ltr" class="mk-num">{{ m.counted === null ? '—' : (m.counted | mkAmount: cur) }}</bdi></td>
                          <td class="num"><bdi dir="ltr" class="mk-num" [attr.data-tone]="tone(m.variance)">{{ m.variance === null ? '—' : (m.variance | mkAmount: cur) }}</bdi></td>
                        </tr>
                      } @empty {
                        <tr><td colspan="9" class="muted">{{ 'pos.shifts.noTenders' | t }}</td></tr>
                      }
                    </tbody>
                  </table>
                </div>
              </section>

              <div class="cards">
                <section class="card" aria-labelledby="s-sales">
                  <h2 id="s-sales"><mk-icon name="receipt" [size]="18" />{{ 'pos.shifts.salesAndReturns' | t }}</h2>
                  <table class="table">
                    <tbody>
                      <tr><th scope="row">{{ 'pos.shifts.grossSales' | t }}</th><td class="num"><bdi dir="ltr" class="mk-num">{{ t.grossSales | mkAmount: cur }}</bdi></td></tr>
                      <tr><th scope="row">{{ 'pos.shifts.discounts' | t }}</th><td class="num"><bdi dir="ltr" class="mk-num">{{ t.discounts | mkAmount: cur }}</bdi></td></tr>
                      <tr><th scope="row">{{ 'pos.shifts.manualDiscounts' | t }}</th><td class="num"><bdi dir="ltr" class="mk-num">{{ t.manualDiscounts | mkAmount: cur }}</bdi></td></tr>
                      <tr><th scope="row">{{ 'pos.shifts.netSales' | t }}</th><td class="num"><bdi dir="ltr" class="mk-num">{{ t.netSales | mkAmount: cur }}</bdi></td></tr>
                      <tr><th scope="row">{{ 'pos.shifts.salesTax' | t }}</th><td class="num"><bdi dir="ltr" class="mk-num">{{ t.salesTax | mkAmount: cur }}</bdi></td></tr>
                      <tr><th scope="row">{{ 'pos.shifts.salesTotal' | t }}</th><td class="num strong"><bdi dir="ltr" class="mk-num">{{ t.salesTotal | mkAmount: cur }}</bdi></td></tr>
                      <tr><th scope="row">{{ 'pos.shifts.returnsNet' | t }}</th><td class="num"><bdi dir="ltr" class="mk-num">{{ t.returnsNet | mkAmount: cur }}</bdi></td></tr>
                      <tr><th scope="row">{{ 'pos.shifts.returnsTax' | t }}</th><td class="num"><bdi dir="ltr" class="mk-num">{{ t.returnsTax | mkAmount: cur }}</bdi></td></tr>
                      <tr><th scope="row">{{ 'pos.shifts.returnsTotal' | t }}</th><td class="num"><bdi dir="ltr" class="mk-num">{{ t.returnsTotal | mkAmount: cur }}</bdi></td></tr>
                    </tbody>
                    <tfoot>
                      <tr><td>{{ 'pos.shifts.netTotal' | t }}</td><td class="num"><bdi dir="ltr" class="mk-num">{{ t.netTotal | mkAmount: cur }}</bdi></td></tr>
                    </tfoot>
                  </table>
                </section>

                <section class="card" aria-labelledby="s-cash">
                  <h2 id="s-cash"><mk-icon name="hand-coins" [size]="18" />{{ 'pos.shifts.controls' | t }}</h2>
                  <table class="table">
                    <tbody>
                      <tr><th scope="row">{{ 'pos.shifts.cashIn' | t }}</th><td class="num"><bdi dir="ltr" class="mk-num">{{ t.cashIn | mkAmount: cur }}</bdi></td></tr>
                      <tr><th scope="row">{{ 'pos.shifts.cashOut' | t }}</th><td class="num"><bdi dir="ltr" class="mk-num">{{ t.cashOut | mkAmount: cur }}</bdi></td></tr>
                      <tr>
                        <th scope="row">{{ 'pos.shifts.voidedLines' | t }}</th>
                        <td class="num"><bdi dir="ltr" class="mk-num">{{ t.voidedLines | mkNumber }} · {{ t.voidedLinesAmount | mkAmount: cur }}</bdi></td>
                      </tr>
                      <tr>
                        <th scope="row">{{ 'pos.shifts.voidedReceipts' | t }}</th>
                        <td class="num"><bdi dir="ltr" class="mk-num">{{ t.voidedReceipts | mkNumber }} · {{ t.voidedReceiptsAmount | mkAmount: cur }}</bdi></td>
                      </tr>
                      <tr><th scope="row">{{ 'pos.shifts.overrides' | t }}</th><td class="num"><bdi dir="ltr" class="mk-num">{{ t.overrides | mkNumber }}</bdi></td></tr>
                    </tbody>
                  </table>
                  <h3>{{ 'pos.shifts.flags' | t }}</h3>
                  <mk-pos-flags [flags]="t.flags" [empty]="'pos.shifts.noFlags' | t" [label]="'pos.shifts.flags' | t" />
                  @if (r.flags.length) {
                    <mk-pos-flags [flags]="r.flags" [label]="'pos.shifts.shiftFlags' | t" />
                  }
                </section>
              </div>

              <div class="cards">
                <section class="card" aria-labelledby="s-taxes">
                  <h2 id="s-taxes"><mk-icon name="badge-percent" [size]="18" />{{ 'pos.shifts.taxes' | t }}</h2>
                  <div class="table-wrap">
                    <table class="table">
                      <thead>
                        <tr>
                          <th scope="col">{{ 'pos.shifts.taxCode' | t }}</th>
                          <th scope="col" class="num">{{ 'pos.shifts.salesBase' | t }}</th>
                          <th scope="col" class="num">{{ 'pos.shifts.salesTax' | t }}</th>
                          <th scope="col" class="num">{{ 'pos.shifts.returnsTax' | t }}</th>
                          <th scope="col" class="num">{{ 'pos.shifts.netTax' | t }}</th>
                        </tr>
                      </thead>
                      <tbody>
                        @for (x of t.taxes; track x.code) {
                          <tr>
                            <th scope="row"><bdi dir="ltr">{{ x.code }}</bdi> <span class="sub"><bdi dir="ltr" class="mk-num">{{ x.rate | mkNumber }}%</bdi></span></th>
                            <td class="num"><bdi dir="ltr" class="mk-num">{{ x.salesBase | mkAmount: cur }}</bdi></td>
                            <td class="num"><bdi dir="ltr" class="mk-num">{{ x.salesTax | mkAmount: cur }}</bdi></td>
                            <td class="num"><bdi dir="ltr" class="mk-num">{{ x.returnsTax | mkAmount: cur }}</bdi></td>
                            <td class="num"><bdi dir="ltr" class="mk-num">{{ x.netTax ?? x.salesTax - x.returnsTax | mkAmount: cur }}</bdi></td>
                          </tr>
                        } @empty {
                          <tr><td colspan="5" class="muted">{{ 'pos.shifts.noTaxes' | t }}</td></tr>
                        }
                      </tbody>
                    </table>
                  </div>
                </section>

                <section class="card" aria-labelledby="s-items">
                  <h2 id="s-items"><mk-icon name="trending-up" [size]="18" />{{ 'pos.shifts.topItems' | t }}</h2>
                  <div class="table-wrap">
                    <table class="table">
                      <thead>
                        <tr>
                          <th scope="col">{{ 'pos.fields.item' | t }}</th>
                          <th scope="col" class="num">{{ 'pos.fields.quantity' | t }}</th>
                          <th scope="col" class="num">{{ 'pos.shifts.netAmount' | t }}</th>
                        </tr>
                      </thead>
                      <tbody>
                        @for (i of r.topItems; track i.itemId) {
                          <tr>
                            <th scope="row">{{ i | mkName }} <span class="sub"><bdi dir="ltr">{{ i.code }}</bdi></span></th>
                            <td class="num"><bdi dir="ltr" class="mk-num">{{ i.quantity | mkQty }}</bdi></td>
                            <td class="num"><bdi dir="ltr" class="mk-num">{{ i.netAmount | mkAmount: cur }}</bdi></td>
                          </tr>
                        } @empty {
                          <tr><td colspan="3" class="muted">{{ 'pos.shifts.noItems' | t }}</td></tr>
                        }
                      </tbody>
                    </table>
                  </div>
                </section>
              </div>

              <mk-pos-journal-entries sourceType="pos.shift" [sourceId]="r.shiftId" [currency]="r.currencyCode" />
            </div>
          }
        </ng-template>
      </mk-state-switcher>
    </mk-page>

    @if (report(); as r) {
      <mk-pos-force-close-dialog [(visible)]="forcing" [shiftId]="r.shiftId" [number]="r.number" [currency]="r.currencyCode" [methods]="r.totals.methods" [missing]="r.missingItems.length" (closed)="load()" />
    }
  `,
  styles: [
    POS_STYLES,
    `
      .top { display: grid; gap: 16px; grid-template-columns: minmax(min(300px, 100%), 360px) minmax(0, 1fr); align-items: start; }
      @media (max-width: 860px) { .top { grid-template-columns: minmax(0, 1fr); } }
      .hero-body { display: grid; gap: 4px; }
      .hero-label { font: var(--mk-label-l); opacity: 0.85; }
      .hero-value { font: var(--mk-display-s); font-weight: 600; }
      .hero-sub { font: var(--mk-body-m); opacity: 0.85; }
      .hero-stub { display: grid; gap: 6px; }
      .hero-stub div { display: flex; justify-content: space-between; gap: 12px; font: var(--mk-body-m); }
      .hero-stub bdi { font-weight: 600; }
      .hint-on { margin: 2px 0 0; font: var(--mk-body-s); }
      .strong { font-weight: 600; }
      [data-tone='danger'] { color: var(--mk-error); font-weight: 600; }
      [data-tone='warning'] { color: var(--mk-tertiary); font-weight: 600; }
      .hero [data-tone='danger'], .hero [data-tone='warning'] { color: inherit; text-decoration: underline; text-decoration-thickness: 2px; }
      .table th[scope='row'] { font: var(--mk-body-m); color: var(--mk-on-surface); white-space: normal; }
    `,
  ],
})
export class ShiftPage implements OnInit {
  private readonly api = inject(PosApi);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly session = inject(SessionService);
  private readonly page = inject(PageService);
  protected readonly names = inject(PosNames);
  protected readonly module = POS_MODULE;

  readonly id = input.required<string>();
  protected readonly shift = signal<ShiftDto | null>(null);
  protected readonly report = signal<ShiftReportDto | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly printing = signal(false);
  protected readonly forcing = signal(false);

  protected readonly canTerminals = this.session.can('pos.terminals.view', POS_MODULE);
  protected readonly canExport = computed(() => this.session.can('pos.reports.export', POS_MODULE));
  protected readonly canForce = computed(() => this.session.can('pos.shifts.approve', POS_MODULE));
  protected readonly state = computed<ViewState>(() => (this.error() && !this.report() ? 'error' : this.report() ? 'content' : 'loading'));
  protected readonly title = computed(() => {
    const r = this.report();
    return r ? this.i18n.t('pos.shifts.titleOf', { number: r.number }) : this.i18n.t('pos.shifts.shift');
  });
  /** The cash tender's line (the till's drawer). */
  protected readonly cash = computed(() => this.report()?.totals.methods.find((m) => m.kind === 'Cash') ?? null);
  protected readonly exportItems = computed<MenuItem[]>(() => [
    { label: this.i18n.t('pos.shifts.exportXlsx'), icon: 'file-excel', command: () => void this.export('xlsx') },
    { label: this.i18n.t('pos.shifts.exportPdf'), icon: 'file-pdf', command: () => void this.export('pdf') },
  ]);

  ngOnInit(): void {
    void this.load();
    void this.names.loadTerminals();
  }

  protected async load(): Promise<void> {
    this.error.set(null);
    try {
      const [shift, report] = await Promise.all([this.api.shift(this.id()), this.api.shiftReport(this.id())]);
      this.shift.set(shift);
      this.report.set(report);
      this.page.setTitle(this.i18n.t('pos.shifts.titleOf', { number: report.number }));
      this.names.rememberUser(report.cashierId, report.cashierName);
      void this.names.loadUsers([shift.closedBy]);
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    }
  }

  protected terminalName(r: ShiftReportDto): string {
    return this.i18n.name({ nameAr: r.terminalNameAr, nameEn: r.terminalNameEn });
  }

  protected tone(variance: number | null | undefined): string {
    return varianceTone(variance);
  }

  protected async print(): Promise<void> {
    this.printing.set(true);
    try {
      const file = await this.api.printShiftReport(this.id());
      printBlob(file.blob);
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.printing.set(false);
    }
  }

  private async export(format: 'xlsx' | 'pdf'): Promise<void> {
    try {
      const file = await this.api.exportShiftReport(this.id(), format, this.i18n.locale());
      saveBlob(file.blob, file.fileName ?? `${this.report()?.number ?? 'shift'}.${format}`);
    } catch (failure) {
      this.notify.error(failure);
    }
  }
}
