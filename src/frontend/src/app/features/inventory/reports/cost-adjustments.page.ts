import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import { Badge } from '../../../shared/ui/chips';
import { Page } from '../../../shared/ui/page';
import { invList } from '../shared/inv-list';
import { MovementLink, itemNameColumn } from '../stock/movement-columns';

interface AdjustmentRow {
  id: string;
  type: string;
  itemName: string;
  itemNameEn: string;
  movementSourceType: string;
  movementSourceId: string;
  movementSourceNumber: string | null;
  sourceType: string;
  sourceId: string;
  sourceNumber: string | null;
  costAmount: number;
}

/**
 * The cost adjustments (ADR 0010 §4): late costs from bills and freight, the replay's corrections of back-dated postings and resolved
 * negative stock, and rounding — each with the movement it corrects and the document that caused it. A cost view: the route needs the
 * cost permission, and the server refuses it without one.
 */
@Component({
  selector: 'mk-inv-cost-adjustments-page',
  imports: [TranslatePipe, Page, DataGrid, GridCell, Badge, MovementLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'inventory.reports.costAdjustments.title' | t" [subtitle]="'inventory.reports.costAdjustments.hint' | t" width="wide">
      <mk-data-grid gridId="inv.costAdjustments" [source]="list" [clickable]="false" [emptyTitle]="'inventory.reports.costAdjustments.empty' | t">
        <ng-template mkCell="type" let-row>
          <mk-badge [tone]="$any(row).type === 'LateCost' ? 'info' : $any(row).type === 'Rounding' ? 'neutral' : 'warning'">{{ 'inventory.costTypes.' + $any(row).type | t }}</mk-badge>
        </ng-template>
        <ng-template mkCell="movementSourceNumber" let-row><mk-inv-movement-link [row]="{ sourceType: $any(row).movementSourceType, sourceId: $any(row).movementSourceId, sourceNumber: $any(row).movementSourceNumber }" /></ng-template>
        <ng-template mkCell="sourceNumber" let-row><mk-inv-movement-link [row]="$any(row)" /></ng-template>
      </mk-data-grid>
    </mk-page>
  `,
})
export class CostAdjustmentsPage {
  private readonly i18n = inject(I18n);
  private readonly branches = inject(BranchContext);
  protected readonly list = invList<AdjustmentRow>('inv.costAdjustments', {
    sort: { field: 'postingDate', desc: true },
    columns: {
      postingDate: { mobile: 'meta', width: '120px' },
      type: { type: 'custom', mobile: 'status', width: '140px' },
      warehouseCode: { ltr: true, width: '110px' },
      itemCode: { ltr: true, width: '130px', mobile: 'meta' },
      itemName: itemNameColumn<AdjustmentRow>(this.i18n),
      movementSourceNumber: { type: 'custom' },
      sourceNumber: { type: 'custom', mobile: 'subtitle' },
      costAmount: { currency: this.branches.company()?.baseCurrency ?? 'EGP', width: '130px' },
    },
  });

  constructor() {
    void this.list.load();
  }
}
