import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { CanDirective } from '../../../core/session/can.directive';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { INVENTORY_MODULE } from '../inventory.access';
import { invList } from '../shared/inv-list';

interface WarehouseRow {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  companyId: string;
  branchId: string;
  usesBins: boolean;
  isActive: boolean;
}

/** The warehouses of the user's branches (P9, SPEC §5.2), on the list engine. */
@Component({
  selector: 'mk-inv-warehouses-page',
  imports: [RouterLink, TranslatePipe, CanDirective, Page, DataGrid, GridCell, MkButton, Badge, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'inventory.warehouses.title' | t" [subtitle]="'inventory.warehouses.hint' | t">
      <a *mkCan="'inv.warehouses.create'; module: module" mkActions mkButton="filled" routerLink="/inventory/settings/warehouses/new"><mk-icon name="plus" />{{ 'inventory.warehouses.new' | t }}</a>
      <mk-data-grid
        gridId="inv.warehouses"
        [source]="list"
        [emptyTitle]="'inventory.warehouses.empty' | t"
        [emptyActionLabel]="session.can('inv.warehouses.create', module) ? ('inventory.warehouses.new' | t) : null"
        (emptyAction)="router.navigateByUrl('/inventory/settings/warehouses/new')"
        (rowClick)="open($event)"
      >
        <ng-template mkCell="isActive" let-row>
          <mk-badge [tone]="$any(row).isActive ? 'success' : 'neutral'">{{ ($any(row).isActive ? 'common.active' : 'common.inactive') | t }}</mk-badge>
        </ng-template>
      </mk-data-grid>
    </mk-page>
  `,
})
export class WarehousesPage {
  protected readonly router = inject(Router);
  protected readonly session = inject(SessionService);
  private readonly i18n = inject(I18n);
  private readonly branches = inject(BranchContext);
  protected readonly module = INVENTORY_MODULE;

  protected readonly list = invList<WarehouseRow>('inv.warehouses', {
    columns: {
      code: { ltr: true, width: '130px', mobile: 'meta' },
      nameAr: { mobile: 'title' },
      nameEn: { mobile: 'subtitle' },
      branchId: { value: (r) => this.i18n.name(this.branches.branches().find((b) => b.id === r.branchId)) },
      companyId: { value: (r) => this.i18n.name(this.branches.companies().find((c) => c.id === r.companyId)) },
      isActive: { type: 'custom', width: '110px', mobile: 'status' },
    },
  });

  constructor() {
    void this.list.load();
  }

  protected open(row: WarehouseRow): void {
    void this.router.navigate(['/inventory/settings/warehouses', row.id]);
  }
}
