import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { AccountingApi } from '../../../core/api/api-accounting';
import type { AccountDto, RevaluationDto, RevaluationLineDto, RevaluationRunDto } from '../../../core/api/api-accounting.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { AmountPipe, MoneyPipe, RatePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { CanDirective } from '../../../core/session/can.directive';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { Lookups } from '../../../shared/lookups/lookups';
import { MkButton } from '../../../shared/ui/button';
import { todayIso } from '../../../shared/ui/calendar';
import { Badge, StatusChip } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { EmptyState } from '../../../shared/ui/empty-state';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import type { MenuItem } from '../../../shared/ui/menu';
import { Page } from '../../../shared/ui/page';
import { ACCOUNTING, ACCOUNTING_MODULE } from '../accounting.access';
import { CompanyScope, CompanySelect, companyData } from '../common/company-scope';
import { exportRows } from '../common/grid-file';
import { lastMonthEnd } from '../periods/fiscal';

/**
 * FX revaluation (P5, SPEC §8.5): foreign-currency accounts and open items at a date's closing rates.
 * Preview shows each balance, its rate and the difference; running it posts the unrealized gain and
 * loss. A run can be cancelled; its ledger entries open from the list.
 */
@Component({
  selector: 'mk-revaluations-page',
  imports: [RouterLink, TranslatePipe, AmountPipe, MoneyPipe, RatePipe, CanDirective, CompanySelect, DataGrid, GridCell, Badge, EmptyState, Field, Icon, MkButton, MkDatePicker, Page, StatusChip],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'accounting.fx.title' | t" [subtitle]="'accounting.fx.hint' | t" width="wide">
      <ng-container mkActions>
        <mk-company-select />
        <a *mkCan="perm(R.currencies, 'view'); module: M" mkButton="outlined" routerLink="/accounting/currencies"><mk-icon name="coins" />{{ 'accounting.currencies.title' | t }}</a>
      </ng-container>

      <section class="new">
        <form class="form" (submit)="$event.preventDefault(); previewRun()">
          <mk-field for="fx-date" [label]="'accounting.fx.date' | t" [hint]="'accounting.fx.dateHint' | t">
            <mk-date-picker inputId="fx-date" [value]="date()" (valueChange)="setDate($event)" [clearable]="false" [max]="today" />
          </mk-field>
          <button type="submit" mkButton="tonal" [loading]="busy() === 'preview'"><mk-icon name="eye" />{{ 'accounting.fx.preview' | t }}</button>
        </form>
        @if (error(); as message) {
          <p class="error" role="alert"><mk-icon name="exclamation-triangle" [size]="16" />{{ message }}</p>
        }
        @if (result(); as r) {
          @if (r.lines.length) {
            <div class="sums">
              <div class="sum"><span>{{ 'accounting.fx.gain' | t }}</span><bdi dir="ltr" class="mk-num gain">{{ r.totalGain | mkMoney: scope.baseCurrency() }}</bdi></div>
              <div class="sum"><span>{{ 'accounting.fx.loss' | t }}</span><bdi dir="ltr" class="mk-num loss">{{ r.totalLoss | mkMoney: scope.baseCurrency() }}</bdi></div>
              <div class="sum"><span>{{ 'accounting.fx.net' | t }}</span><bdi dir="ltr" class="mk-num">{{ r.totalGain - r.totalLoss | mkMoney: scope.baseCurrency() }}</bdi></div>
              <span class="spacer"></span>
              @if (r.runId) {
                <mk-badge tone="success">{{ 'accounting.fx.posted' | t }}</mk-badge>
              } @else {
                <button *mkCan="perm(R.periods, 'edit'); module: M" type="button" mkButton="filled" [loading]="busy() === 'run'" (click)="run()"><mk-icon name="stamp" />{{ 'accounting.fx.run' | t }}</button>
              }
            </div>
            <mk-data-grid gridId="gl.fxPreview" [rows]="lines()" [columns]="lineColumns()" dataKey="key" [clickable]="false" [savedFilters]="null" [exporter]="lineExporter" totals>
              <ng-template mkCell="rate" let-row><bdi dir="ltr" class="mk-num">{{ $any(row).rate | mkRate }}</bdi></ng-template>
              <ng-template mkCell="amount" let-row><bdi dir="ltr" class="mk-num">{{ $any(row).amount | mkAmount: $any(row).currencyCode }} {{ $any(row).currencyCode }}</bdi></ng-template>
            </mk-data-grid>
            <p class="help">{{ 'accounting.fx.help' | t }}</p>
          } @else {
            <mk-empty-state [compact]="true" [title]="'accounting.fx.nothingTitle' | t" [message]="'accounting.fx.nothingText' | t" />
          }
        }
      </section>

      <h2>{{ 'accounting.fx.runs' | t }}</h2>
      <mk-data-grid
        gridId="gl.fxRuns"
        [rows]="runs.value() ?? []"
        [columns]="runColumns()"
        [loading]="runs.loading()"
        [error]="runs.error()"
        [clickable]="canReport()"
        [rowActions]="canRun() ? runActions : null"
        [exporter]="runExporter"
        [emptyTitle]="'accounting.fx.emptyTitle' | t"
        [emptyMessage]="'accounting.fx.emptyText' | t"
        (retry)="runs.load()"
        (rowClick)="openRun($event)"
      >
        <ng-template mkCell="status" let-row>
          <mk-status-chip [tone]="$any(row).status === 'Posted' ? 'primary' : 'error'">{{ 'document.status.' + $any(row).status | t }}</mk-status-chip>
        </ng-template>
      </mk-data-grid>
    </mk-page>
  `,
  styles: `
    .new { display: grid; gap: 14px; min-inline-size: 0; padding: 20px; border: 1px solid var(--mk-outline-variant); border-radius: var(--mk-card-radius); background: var(--mk-card); }
    .form { display: flex; flex-wrap: wrap; align-items: start; gap: 16px; }
    .form mk-field { inline-size: 280px; max-inline-size: 100%; }
    .form button { margin-block-start: 24px; }
    .sums { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 28px; }
    .sum { display: grid; gap: 2px; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .sum bdi { font: var(--mk-title-l); color: var(--mk-on-surface); }
    .sum .gain { color: var(--mk-primary); }
    .sum .loss { color: var(--mk-error); }
    .spacer { flex: 1; }
    h2 { margin-block: 24px 12px; font: var(--mk-title-m); }
    .error { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-m); }
    .help { margin: 0; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
  `,
})
export class RevaluationsPage {
  private readonly api = inject(AccountingApi);
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly i18n = inject(I18n);
  private readonly branches = inject(BranchContext);
  private readonly lookups = inject(Lookups);
  protected readonly scope = inject(CompanyScope);

  protected readonly perm = perm;
  protected readonly R = ACCOUNTING;
  protected readonly M = ACCOUNTING_MODULE;
  protected readonly today = todayIso();

  protected readonly canRun = computed(() => this.session.can(perm(ACCOUNTING.periods, 'edit'), ACCOUNTING_MODULE));
  protected readonly canReport = computed(() => this.session.can(perm(ACCOUNTING.reports, 'view'), ACCOUNTING_MODULE));
  protected readonly date = signal<string | null>(lastMonthEnd(this.today));
  protected readonly result = signal<RevaluationDto | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal<'preview' | 'run' | null>(null);
  private readonly accounts = signal<Map<string, AccountDto>>(new Map());

  protected readonly runs = companyData(async (companyId) => {
    void this.lookups.accounts(companyId).then((list) => this.accounts.set(new Map(list.map((a) => [a.id, a]))), () => undefined);
    this.result.set(null);
    return this.api.revaluations(companyId);
  });
  protected readonly lines = computed(() => (this.result()?.lines ?? []).map((l, i) => ({ ...l, key: String(i) })));

  protected readonly lineExporter = exportRows<RevaluationLineDto & { key: string }>('fx-revaluation', 'accounting.fx.title');
  protected readonly runExporter = exportRows<RevaluationRunDto>('fx-runs', 'accounting.fx.runs');

  protected readonly lineColumns = computed<GridColumn<RevaluationLineDto & { key: string }>[]>(() => [
    { field: 'accountCode', headerKey: 'lines.account', value: (l) => `${l.accountCode} ${this.i18n.name(this.accounts().get(l.accountId))}`.trim(), mobile: 'title' },
    { field: 'branchId', headerKey: 'accounting.journals.branch', value: (l) => this.branchName(l.branchId), groupable: true },
    { field: 'source', headerKey: 'accounting.fx.source', value: (l) => this.i18n.t(`accounting.fx.sources.${l.source}`), groupable: true, mobile: 'subtitle' },
    { field: 'amount', headerKey: 'accounting.fx.amount', type: 'custom', align: 'end', value: (l) => l.amount },
    { field: 'carryingBase', headerKey: 'accounting.fx.carrying', type: 'money', currency: this.scope.baseCurrency() },
    { field: 'rate', headerKey: 'accounting.fx.rate', type: 'custom', align: 'end', value: (l) => l.rate },
    { field: 'revaluedBase', headerKey: 'accounting.fx.revalued', type: 'money', currency: this.scope.baseCurrency() },
    { field: 'difference', headerKey: 'lines.difference', type: 'money', currency: this.scope.baseCurrency(), mobile: 'meta' },
  ]);
  protected readonly runColumns = computed<GridColumn<RevaluationRunDto>[]>(() => [
    { field: 'asOfDate', headerKey: 'accounting.fx.date', type: 'date', mobile: 'title' },
    { field: 'totalGain', headerKey: 'accounting.fx.gain', type: 'money', currency: this.scope.baseCurrency(), mobile: 'meta' },
    { field: 'totalLoss', headerKey: 'accounting.fx.loss', type: 'money', currency: this.scope.baseCurrency(), mobile: 'meta' },
    { field: 'lineCount', headerKey: 'accounting.fx.lineCount', type: 'number', width: '110px' },
    { field: 'createdAt', headerKey: 'accounting.fx.createdAt', type: 'datetime', hidden: true },
    { field: 'status', headerKey: 'common.status', type: 'custom', width: '130px', mobile: 'status' },
  ]);

  protected readonly runActions = (run: RevaluationRunDto): MenuItem[] => [
    ...(this.canReport() ? [{ label: this.i18n.t('accounting.fx.entries'), icon: 'book-open' as const, command: () => this.openRun(run) }] : []),
    ...(run.status === 'Posted' ? [{ label: this.i18n.t('accounting.fx.cancel'), icon: 'undo' as const, danger: true, command: () => void this.cancel(run) }] : []),
  ];

  private branchName(id: string): string {
    const branch = this.branches.branches().find((b) => b.id === id);
    return branch ? this.i18n.name(branch) : '';
  }

  protected setDate(date: string | null): void {
    this.date.set(date);
    this.result.set(null);
    this.error.set(null);
  }

  protected async previewRun(): Promise<void> {
    await this.do('preview', (companyId, date) => this.api.previewRevaluation(companyId, date));
  }

  protected async run(): Promise<void> {
    const ok = await this.confirm.ask({ titleKey: 'accounting.fx.runTitle', messageKey: 'accounting.fx.runText', acceptKey: 'accounting.fx.run' });
    if (!ok) return;
    if (await this.do('run', (companyId, date) => this.api.revalue(companyId, date))) {
      const result = this.result();
      this.notify.success('accounting.fx.done');
      await this.runs.load();
      this.result.set(result);
    }
  }

  private async do(kind: 'preview' | 'run', call: (companyId: string, date: string) => Promise<RevaluationDto>): Promise<boolean> {
    const companyId = this.scope.companyId();
    const date = this.date();
    if (!companyId || !date || this.busy()) return false;
    this.busy.set(kind);
    this.error.set(null);
    try {
      this.result.set(await call(companyId, date));
      return true;
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
      return false;
    } finally {
      this.busy.set(null);
    }
  }

  protected openRun(run: RevaluationRunDto): void {
    void this.router.navigate(['/accounting/entries/source', 'gl.fxRevaluation', run.id]);
  }

  private async cancel(run: RevaluationRunDto): Promise<void> {
    const ok = await this.confirm.ask({ titleKey: 'accounting.fx.cancelTitle', messageKey: 'accounting.fx.cancelText', acceptKey: 'accounting.fx.cancel', danger: true });
    if (!ok) return;
    try {
      await this.api.cancelRevaluation(run.id);
      this.notify.success('accounting.fx.cancelled');
      await this.runs.load();
    } catch (error) {
      this.notify.error(error);
    }
  }
}
