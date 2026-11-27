import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ReportsApi } from '../../core/api/api-reports';
import { TreasuryApi } from '../../core/api/api-treasury';
import type { CustodianDto, CustodyReport } from '../../core/api/api-treasury.types';
import { ErrorMessages } from '../../core/errors/error-messages';
import { formatMoney } from '../../core/i18n/format';
import { I18n } from '../../core/i18n/i18n.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { CanDirective } from '../../core/session/can.directive';
import { SessionService } from '../../core/session/session.service';
import { PreferencesService } from '../../core/theme/preferences.service';
import { DataGrid, GridCell } from '../../shared/data-grid/data-grid';
import type { GridColumn } from '../../shared/data-grid/data-grid.types';
import { MkButton } from '../../shared/ui/button';
import { Badge } from '../../shared/ui/chips';
import { Icon } from '../../shared/ui/icon/icon';
import { Page } from '../../shared/ui/page';
import { CustodianDialog } from './custodian-dialog';
import { TREASURY_MODULE } from './treasury.access';

interface Row extends CustodianDto {
  open: string;
  daysOpen: number | null;
}

/**
 * Employees who hold custody: who they are, what each holds now (per currency, from the custody report for who may
 * see it) and for how long. A row opens the employee's custody; new ones are added here.
 */
@Component({
  selector: 'mk-custodians-page',
  imports: [TranslatePipe, RouterLink, CanDirective, Page, DataGrid, GridCell, MkButton, Badge, Icon, CustodianDialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'treasury.custodians.title' | t" [subtitle]="'treasury.custodians.hint' | t" width="wide">
      <a *mkCan="'tr.custody.view'; module: MODULE" mkActions mkButton="outlined" routerLink="/treasury/custody-settlements"><mk-icon name="receipt-text" />{{ 'treasury.lists.custodySettlements.title' | t }}</a>
      <button *mkCan="'tr.custody.create'; module: MODULE" mkActions type="button" mkButton="filled" (click)="add()"><mk-icon name="user-plus" />{{ 'treasury.custodians.new' | t }}</button>
      <mk-data-grid
        gridId="tr.custodians"
        [rows]="rows()"
        [columns]="columns()"
        [loading]="loading()"
        [error]="error()"
        [emptyTitle]="'treasury.custodians.empty' | t"
        [emptyMessage]="'treasury.custodians.emptyHint' | t"
        [emptyActionLabel]="canCreate() ? ('treasury.custodians.new' | t) : null"
        (emptyAction)="add()"
        (retry)="load()"
        (rowClick)="open($event)"
      >
        <ng-template mkCell="isActive" let-row>
          <mk-badge [tone]="$any(row).isActive ? 'success' : 'neutral'">{{ ($any(row).isActive ? 'common.active' : 'common.inactive') | t }}</mk-badge>
        </ng-template>
      </mk-data-grid>
    </mk-page>
    <mk-custodian-dialog [(visible)]="adding" [companyId]="companyId()" (saved)="created($event)" />
  `,
})
export class CustodiansPage {
  private readonly api = inject(TreasuryApi);
  private readonly reports = inject(ReportsApi);
  private readonly router = inject(Router);
  private readonly errors = inject(ErrorMessages);
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly prefs = inject(PreferencesService);

  protected readonly MODULE = TREASURY_MODULE;
  protected readonly companyId = computed(() => this.branches.company()?.id ?? null);
  protected readonly canCreate = computed(() => this.session.can('tr.custody.create', TREASURY_MODULE));
  private readonly canReport = computed(() => this.session.can('tr.reports.view', TREASURY_MODULE));
  private readonly people = signal<CustodianDto[]>([]);
  private readonly report = signal<CustodyReport | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly adding = signal(false);

  protected readonly rows = computed<Row[]>(() => {
    const report = this.report();
    return this.people().map((p) => {
      const held = (report?.rows ?? []).filter((r) => r.custodianId === p.id && r.balance !== 0);
      const open = held.map((r) => formatMoney(r.balance, r.currencyCode, this.prefs.locale(), this.prefs.digitStyle())).join(' · ');
      return { ...p, open, daysOpen: held.length ? Math.max(...held.map((r) => r.daysOpen)) : null };
    });
  });

  protected readonly columns = computed<GridColumn<Row>[]>(() => {
    const columns: GridColumn<Row>[] = [
      { field: 'code', headerKey: 'treasury.account.code', ltr: true, width: '110px', mobile: 'meta' },
      { field: 'name', headerKey: 'treasury.custodians.name', mobile: 'title', value: (r) => this.i18n.name(r) },
      { field: 'jobTitle', headerKey: 'treasury.custodians.jobTitle', mobile: 'subtitle' },
      { field: 'branchId', headerKey: 'treasury.documents.branch', groupable: true, value: (r) => (r.branchId ? this.i18n.name(this.branches.branches().find((b) => b.id === r.branchId)) : '') },
      { field: 'phone', headerKey: 'treasury.custodians.phone', ltr: true, hidden: true },
    ];
    if (this.canReport()) {
      columns.push({ field: 'open', headerKey: 'treasury.custodians.holds', align: 'end', ltr: true, mobile: 'meta', filter: false });
      columns.push({ field: 'daysOpen', headerKey: 'treasury.custodians.daysOpen', type: 'number', width: '120px' });
    }
    columns.push({ field: 'isActive', headerKey: 'common.status', type: 'custom', mobile: 'status', width: '110px' });
    return columns;
  });

  constructor() {
    effect(() => {
      this.companyId();
      untracked(() => void this.load());
    });
  }

  protected async load(): Promise<void> {
    const companyId = this.companyId();
    this.loading.set(true);
    this.error.set(null);
    try {
      const [people, report] = await Promise.all([
        this.api.custodians(companyId),
        this.canReport() && companyId ? this.reports.report<CustodyReport>('/api/treasury/reports/custody', { companyId }).catch(() => null) : Promise.resolve(null),
      ]);
      this.people.set(people);
      this.report.set(report);
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.loading.set(false);
    }
  }

  protected add(): void {
    this.adding.set(true);
  }

  protected created(person: CustodianDto): void {
    void this.router.navigate(['/treasury/custody', person.id]);
  }

  protected open(row: Row): void {
    void this.router.navigate(['/treasury/custody', row.id]);
  }
}
