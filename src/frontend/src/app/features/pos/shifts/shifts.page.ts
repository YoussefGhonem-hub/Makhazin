import { ChangeDetectionStrategy, Component, computed, effect, inject, input, untracked } from '@angular/core';
import { Router } from '@angular/router';
import type { ListFilter } from '../../../core/api/api-types';
import type { PosShiftStatus } from '../../../core/api/api-pos.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { AmountPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { anyOf, eq, posList } from '../shared/pos-list';
import { PosNames } from '../shared/pos-names';
import { PosShiftStatusChip } from '../shared/pos-parts';
import { varianceTone } from '../shared/pos-rules';

interface ShiftRow {
  id: string;
  number: string;
  terminalId: string;
  deviceId: string;
  companyId: string;
  branchId: string;
  cashierId: string;
  status: PosShiftStatus;
  glMode: string;
  openedAt: string;
  closedAt: string | null;
  openingFloat: number;
  cashVariance: number;
  openedOffline: boolean;
  forced: boolean;
}

const STATUSES: readonly PosShiftStatus[] = ['Open', 'Closing', 'Closed'];

/**
 * The shifts (P13, ADR 0015 §4) on the list engine, newest first: the terminal, cashier, status, float and the cash variance of the count.
 * A cashier without `sensitive.posAllShifts` gets their own only (the API's scope). `?open=true` keeps the open and closing ones (the home's
 * card), `?terminalId=` one terminal's.
 */
@Component({
  selector: 'mk-pos-shifts-page',
  imports: [TranslatePipe, AmountPipe, Page, DataGrid, GridCell, MkButton, Badge, Icon, PosShiftStatusChip],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'pos.shifts.title' | t" [subtitle]="'pos.shifts.hint' | t">
      @if (scopeLabel()) {
        <div class="scope" role="status">
          <mk-icon name="filter" [size]="16" /><span>{{ scopeLabel() }}</span>
          <button type="button" mkButton="text" size="sm" (click)="clearScope()">{{ 'pos.lists.showAll' | t }}</button>
        </div>
      }
      <mk-data-grid gridId="pos.shifts" [source]="list" [emptyTitle]="'pos.shifts.empty' | t" [emptyMessage]="'pos.shifts.emptyHint' | t" (rowClick)="openShift($event)">
        <ng-template mkCell="status" let-row>
          <span class="status">
            <mk-pos-shift-status [status]="$any(row).status" />
            @if ($any(row).forced) {
              <mk-badge tone="warning">{{ 'pos.shifts.forced' | t }}</mk-badge>
            }
          </span>
        </ng-template>
        <ng-template mkCell="cashVariance" let-row>
          @if ($any(row).status === 'Closed') {
            <bdi dir="ltr" class="mk-num" [attr.data-tone]="tone($any(row).cashVariance)">{{ $any(row).cashVariance | mkAmount: currency() }}</bdi>
          } @else {
            <span class="muted">—</span>
          }
        </ng-template>
      </mk-data-grid>
    </mk-page>
  `,
  styles: `
    .scope { display: flex; align-items: center; gap: 8px; margin-block-end: 12px; padding: 6px 6px 6px 12px; border-radius: var(--mk-field-radius); background: var(--mk-secondary-container); color: var(--mk-on-secondary-container); font: var(--mk-body-m); }
    .scope span { flex: 1; }
    .status { display: inline-flex; flex-wrap: wrap; gap: 6px; }
    .muted { color: var(--mk-on-surface-variant); }
    [data-tone='danger'] { color: var(--mk-error); font-weight: 600; }
    [data-tone='warning'] { color: var(--mk-tertiary); font-weight: 600; }
  `,
})
export class ShiftsPage {
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly names = inject(PosNames);
  private readonly branches = inject(BranchContext);

  /** Query parameters. */
  readonly open = input<string | null>(null);
  readonly terminalId = input<string | null>(null);

  protected readonly currency = computed(() => this.branches.company()?.baseCurrency ?? 'EGP');
  private readonly fixed = computed<ListFilter[]>(() => [
    ...(this.open() === 'true' ? [anyOf('status', ['Open', 'Closing'])] : []),
    ...(this.terminalId() ? [eq('terminalId', this.terminalId())] : []),
  ]);
  protected readonly scopeLabel = computed(() => {
    const parts: string[] = [];
    if (this.open() === 'true') parts.push(this.i18n.t('pos.shifts.scopeOpen'));
    if (this.terminalId()) parts.push(this.i18n.t('pos.lists.scopeTerminal', { terminal: this.names.terminalName(this.terminalId()) || '…' }));
    return parts.join(' · ');
  });

  protected readonly list = posList<ShiftRow>('pos.shifts', {
    sort: { field: 'openedAt', desc: true },
    fixed: this.fixed,
    columns: {
      number: { ltr: true, width: '160px', mobile: 'title' },
      terminalId: { value: (r) => this.names.terminalName(r.terminalId) || '—', mobile: 'subtitle' },
      deviceId: { value: (r) => this.names.device(r.deviceId)?.code ?? '—' },
      branchId: { value: (r) => this.names.branchName(r.branchId) || '—' },
      cashierId: { value: (r) => this.names.userName(r.cashierId) || '—', mobile: 'meta' },
      status: { type: 'custom', width: '170px', mobile: 'status', options: STATUSES.map((s) => ({ value: s, label: this.i18n.t(`pos.shiftStatus.${s}`) })) },
      openedAt: { width: '170px' },
      closedAt: { width: '170px' },
      openingFloat: { currency: this.currency(), width: '130px' },
      cashVariance: { type: 'custom', align: 'end', width: '130px' },
    },
  });

  constructor() {
    void this.names.loadTerminals();
    effect(() => {
      this.fixed();
      untracked(() => (this.list.definition() ? void this.list.refilter() : void this.list.load()));
    });
    effect(() => {
      const rows = this.list.rows();
      untracked(() => void this.names.loadUsers(rows.map((r) => r.cashierId)));
    });
  }

  protected tone(variance: number): string {
    return varianceTone(variance);
  }

  protected clearScope(): void {
    void this.router.navigate(['/pos/shifts']);
  }

  protected openShift(row: ShiftRow): void {
    void this.router.navigate(['/pos/shifts', row.id]);
  }
}
