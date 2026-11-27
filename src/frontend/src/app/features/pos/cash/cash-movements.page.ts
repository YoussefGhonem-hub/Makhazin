import { ChangeDetectionStrategy, Component, computed, effect, inject, input, untracked } from '@angular/core';
import { Router } from '@angular/router';
import type { ListFilter } from '../../../core/api/api-types';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { POS_MODULE } from '../pos.access';
import { eq, posList } from '../shared/pos-list';
import { PosNames } from '../shared/pos-names';
import { PosFlags } from '../shared/pos-parts';
import { flagList } from '../shared/pos-rules';

interface CashMovementRow {
  id: string;
  number: string;
  shiftId: string;
  branchId: string;
  cashierId: string;
  direction: 'In' | 'Out';
  reasonId: string;
  amount: number;
  date: string;
  madeAt: string;
  posted: boolean;
  flags: string | null;
  notes: string | null;
}

/**
 * Cash in and out at the tills (P13, ADR 0015 §4) on the list engine, newest first: the number, shift, cashier, direction, reason, amount
 * and whether it is posted yet (per-shift mode posts them at the close). Made at the till only; a cashier sees their own. `?shiftId=` keeps
 * one shift's.
 */
@Component({
  selector: 'mk-pos-cash-movements-page',
  imports: [TranslatePipe, Page, DataGrid, GridCell, MkButton, Badge, Icon, PosFlags],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'pos.cashMovements.title' | t" [subtitle]="'pos.cashMovements.hint' | t">
      @if (shiftId()) {
        <div class="scope" role="status">
          <mk-icon name="filter" [size]="16" /><span>{{ 'pos.cashMovements.scopeShift' | t }}</span>
          <button type="button" mkButton="text" size="sm" (click)="clearScope()">{{ 'pos.lists.showAll' | t }}</button>
        </div>
      }
      <mk-data-grid gridId="pos.cashMovements" [source]="list" [clickable]="canShifts" [emptyTitle]="'pos.cashMovements.empty' | t" [emptyMessage]="'pos.cashMovements.emptyHint' | t" (rowClick)="openShift($event)">
        <ng-template mkCell="direction" let-row>
          <mk-badge [tone]="$any(row).direction === 'In' ? 'success' : 'warning'">
            <mk-icon [name]="$any(row).direction === 'In' ? 'arrow-down' : 'arrow-up'" [size]="13" />{{ 'pos.direction.' + $any(row).direction | t }}
          </mk-badge>
        </ng-template>
        <ng-template mkCell="posted" let-row>
          <mk-badge [tone]="$any(row).posted ? 'success' : 'neutral'">{{ ($any(row).posted ? 'pos.cashMovements.posted' : 'pos.cashMovements.held') | t }}</mk-badge>
        </ng-template>
        <ng-template mkCell="flags" let-row><mk-pos-flags [flags]="flags($any(row).flags)" /></ng-template>
      </mk-data-grid>
    </mk-page>
  `,
  styles: `
    .scope { display: flex; align-items: center; gap: 8px; margin-block-end: 12px; padding: 6px 6px 6px 12px; border-radius: var(--mk-field-radius); background: var(--mk-secondary-container); color: var(--mk-on-secondary-container); font: var(--mk-body-m); }
    .scope span { flex: 1; }
  `,
})
export class CashMovementsPage {
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly names = inject(PosNames);
  private readonly branches = inject(BranchContext);
  protected readonly canShifts = inject(SessionService).can('pos.shifts.view', POS_MODULE);

  readonly shiftId = input<string | null>(null);

  private readonly currency = computed(() => this.branches.company()?.baseCurrency ?? 'EGP');
  private readonly fixed = computed<ListFilter[]>(() => (this.shiftId() ? [eq('shiftId', this.shiftId())] : []));

  protected readonly list = posList<CashMovementRow>('pos.cashMovements', {
    sort: { field: 'madeAt', desc: true },
    fixed: this.fixed,
    columns: {
      number: { ltr: true, width: '160px', mobile: 'title' },
      shiftId: { hidden: true },
      branchId: { value: (r) => this.names.branchName(r.branchId) || '—', hidden: true },
      cashierId: { value: (r) => this.names.userName(r.cashierId) || '—' },
      direction: { type: 'custom', width: '120px', mobile: 'meta', options: (['In', 'Out'] as const).map((d) => ({ value: d, label: this.i18n.t(`pos.direction.${d}`) })) },
      reasonId: { value: (r) => this.names.reasonName(r.reasonId) || '—', mobile: 'subtitle' },
      amount: { currency: this.currency(), width: '130px', mobile: 'status' },
      date: { hidden: true },
      madeAt: { width: '170px' },
      posted: { type: 'custom', width: '120px' },
      flags: { type: 'custom', width: '200px' },
    },
  });

  constructor() {
    void this.names.loadReasons();
    effect(() => {
      this.fixed();
      untracked(() => (this.list.definition() ? void this.list.refilter() : void this.list.load()));
    });
    effect(() => {
      const rows = this.list.rows();
      untracked(() => void this.names.loadUsers(rows.map((r) => r.cashierId)));
    });
  }

  protected flags(value: string | null): string[] {
    return flagList(value);
  }

  protected clearScope(): void {
    void this.router.navigate(['/pos/cash-movements']);
  }

  protected openShift(row: CashMovementRow): void {
    if (this.canShifts) void this.router.navigate(['/pos/shifts', row.shiftId]);
  }
}
