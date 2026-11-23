import { ChangeDetectionStrategy, Component, OnInit, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { PlatformApi } from '../../core/api/api';
import type { PlanDto } from '../../core/api/api-types';
import { I18n } from '../../core/i18n/i18n.service';
import { NamePipe, TranslatePipe } from '../../core/i18n/pipes';
import { DataGrid, GridCell } from '../../shared/data-grid/data-grid';
import type { GridColumn } from '../../shared/data-grid/data-grid.types';
import { Badge } from '../../shared/ui/chips';
import { Icon } from '../../shared/ui/icon/icon';
import { Page } from '../../shared/ui/page';
import { loadable } from '../../shared/util/loadable';

/** Platform → Plans: modules, user limits and trial length of each plan. */
@Component({
  selector: 'mk-plans-page',
  imports: [RouterLink, TranslatePipe, NamePipe, Page, DataGrid, GridCell, Badge, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'nav.plans' | t" [subtitle]="'platform.plans.hint' | t">
      <a mkActions class="mk-btn mk-btn--filled" routerLink="/platform/plans/new"><mk-icon name="plus" [size]="18" />{{ 'platform.plans.new' | t }}</a>
      <mk-data-grid
        gridId="platform-plans"
        [rows]="plans.value() ?? []"
        [columns]="columns"
        [loading]="plans.loading()"
        [error]="plans.error()"
        [savedFilters]="null"
        [emptyTitle]="'platform.plans.empty' | t"
        (retry)="plans.load()"
        (rowClick)="open($event)"
      >
        <ng-template mkCell="name" let-row>
          <span dir="auto" class="name">{{ row | mkName }}</span>
        </ng-template>
        <ng-template mkCell="flags" let-row>
          <span class="flags">
            <mk-badge [tone]="row.isActive ? 'success' : 'neutral'">{{ (row.isActive ? 'common.active' : 'common.inactive') | t }}</mk-badge>
            @if (row.isPublic) {
              <mk-badge tone="info">{{ 'platform.plans.public' | t }}</mk-badge>
            }
          </span>
        </ng-template>
      </mk-data-grid>
    </mk-page>
  `,
  styles: `.name { font-weight: 500; } .flags { display: inline-flex; gap: 6px; flex-wrap: wrap; }`,
})
export class PlansPage implements OnInit {
  private readonly api = inject(PlatformApi);
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);

  protected readonly plans = loadable(() => this.api.plans());

  protected readonly columns: GridColumn<PlanDto>[] = [
    { field: 'sortOrder', headerKey: 'platform.plans.order', type: 'number', width: '90px', mobile: 'none' },
    { field: 'key', headerKey: 'platform.plans.key', ltr: true, width: '160px', mobile: 'meta' },
    { field: 'name', headerKey: 'org.name', value: (p) => this.i18n.name(p), mobile: 'title' },
    { field: 'maxUsers', headerKey: 'platform.plans.maxUsers', type: 'number', width: '120px', mobile: 'meta' },
    { field: 'trialDays', headerKey: 'platform.plans.trialDays', type: 'number', width: '120px', mobile: 'meta' },
    { field: 'modules', headerKey: 'platform.plans.modules', value: (p) => p.modules.length, type: 'number', width: '120px', mobile: 'none' },
    { field: 'flags', headerKey: 'common.status', sortable: false, width: '200px', mobile: 'status' },
  ];

  ngOnInit(): void {
    void this.plans.load();
  }

  protected open(plan: PlanDto): void {
    void this.router.navigate(['/platform/plans', plan.id]);
  }
}
