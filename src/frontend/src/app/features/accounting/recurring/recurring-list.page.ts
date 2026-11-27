import { ChangeDetectionStrategy, Component, OnInit, computed, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { AccountingApi } from '../../../core/api/api-accounting';
import type { RecurringEntryDto } from '../../../core/api/api-accounting.types';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { DatePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { Icon } from '../../../shared/ui/icon/icon';
import type { MenuItem } from '../../../shared/ui/menu';
import { Page } from '../../../shared/ui/page';
import { loadable } from '../../../shared/util/loadable';
import { ACCOUNTING, ACCOUNTING_MODULE } from '../accounting.access';
import { exportRows } from '../common/grid-file';

/**
 * Recurring entries (P5, for example monthly rent): a job makes a journal on each due date. The list
 * shows the next run, how many were made, and why one failed.
 */
@Component({
  selector: 'mk-recurring-list-page',
  imports: [RouterLink, TranslatePipe, DatePipe, CanDirective, DataGrid, GridCell, MkButton, Badge, Icon, Page],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'accounting.recurring.title' | t" [subtitle]="'accounting.recurring.hint' | t" width="wide">
      <a mkActions *mkCan="perm(R.journals, 'create'); module: M" mkButton="filled" routerLink="/accounting/recurring/new"><mk-icon name="plus" />{{ 'accounting.recurring.new' | t }}</a>
      <mk-data-grid
        gridId="gl.recurring"
        [rows]="entries.value() ?? []"
        [columns]="columns()"
        [loading]="entries.loading()"
        [error]="entries.error()"
        [rowActions]="canEdit() ? actions : null"
        [exporter]="exporter"
        [emptyTitle]="'accounting.recurring.emptyTitle' | t"
        [emptyMessage]="'accounting.recurring.emptyMessage' | t"
        [emptyActionLabel]="canCreate() ? ('accounting.recurring.new' | t) : null"
        (emptyAction)="create()"
        (retry)="entries.load()"
        (rowClick)="open($event)"
      >
        <ng-template mkCell="state" let-row>
          @if ($any(row).lastError) {
            <mk-badge tone="danger">{{ 'accounting.recurring.failed' | t }}</mk-badge>
          } @else if (!$any(row).isActive) {
            <mk-badge>{{ 'common.inactive' | t }}</mk-badge>
          } @else if (!$any(row).nextRunDate) {
            <mk-badge>{{ 'accounting.recurring.ended' | t }}</mk-badge>
          } @else {
            <mk-badge tone="success">{{ 'common.active' | t }}</mk-badge>
          }
        </ng-template>
        <ng-template mkCell="nextRunDate" let-row>{{ $any(row).nextRunDate ? ($any(row).nextRunDate | mkDate) : '—' }}</ng-template>
      </mk-data-grid>
    </mk-page>
  `,
})
export class RecurringListPage implements OnInit {
  private readonly api = inject(AccountingApi);
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);

  protected readonly perm = perm;
  protected readonly R = ACCOUNTING;
  protected readonly M = ACCOUNTING_MODULE;
  protected readonly canCreate = computed(() => this.session.can(perm(ACCOUNTING.journals, 'create'), ACCOUNTING_MODULE));
  protected readonly canEdit = computed(() => this.session.can(perm(ACCOUNTING.journals, 'edit'), ACCOUNTING_MODULE));
  protected readonly entries = loadable(() => this.api.recurringEntries());
  protected readonly exporter = exportRows<RecurringEntryDto>('gl.recurring', 'accounting.recurring.title');

  protected readonly columns = computed<GridColumn<RecurringEntryDto>[]>(() => [
    { field: 'name', headerKey: 'accounting.recurring.name', value: (r) => this.i18n.name(r), filter: 'text', mobile: 'title' },
    { field: 'frequency', headerKey: 'accounting.recurring.frequency', value: (r) => this.i18n.t(`accounting.frequency.${r.frequency}`), groupable: true, mobile: 'subtitle' },
    { field: 'amount', headerKey: 'accounting.recurring.amount', type: 'money', value: (r) => r.lines.reduce((sum, l) => sum + l.debit, 0), mobile: 'meta' },
    { field: 'currencyCode', headerKey: 'accounting.journals.currency', ltr: true, groupable: true, width: '90px' },
    { field: 'nextRunDate', headerKey: 'accounting.recurring.nextRun', type: 'date', mobile: 'meta' },
    { field: 'lastRunDate', headerKey: 'accounting.recurring.lastRun', type: 'date' },
    { field: 'runCount', headerKey: 'accounting.recurring.runs', type: 'number', width: '100px' },
    { field: 'autoPost', headerKey: 'accounting.recurring.autoPost', type: 'boolean', groupable: true, hidden: true },
    { field: 'state', headerKey: 'common.status', type: 'custom', sortable: false, width: '130px', mobile: 'status' },
  ]);

  ngOnInit(): void {
    void this.entries.load();
  }

  protected readonly actions = (row: RecurringEntryDto): MenuItem[] => [
    { label: this.i18n.t('common.edit'), icon: 'pencil', command: () => this.open(row) },
    { separator: true },
    { label: this.i18n.t('common.delete'), icon: 'trash', danger: true, command: () => void this.remove(row) },
  ];

  protected open(row: RecurringEntryDto): void {
    void this.router.navigate(['/accounting/recurring', row.id]);
  }

  protected create(): void {
    void this.router.navigateByUrl('/accounting/recurring/new');
  }

  private async remove(row: RecurringEntryDto): Promise<void> {
    const ok = await this.confirm.ask({ titleKey: 'accounting.recurring.deleteTitle', messageKey: 'accounting.recurring.deleteText', params: { name: this.i18n.name(row) }, acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.deleteRecurringEntry(row.id);
      this.notify.success('accounting.recurring.deleted', { name: this.i18n.name(row) });
      await this.entries.load();
    } catch (error) {
      this.notify.error(error);
    }
  }
}
