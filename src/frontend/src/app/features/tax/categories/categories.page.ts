import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import { listSource } from '../../../shared/data-grid/list-source';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { TAX, TAX_MODULE } from '../tax.access';

interface CategoryRow {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  codeCount: number;
  isActive: boolean;
}

/** Tax categories (P8): what an item is taxed with by default, per country and direction. */
@Component({
  selector: 'mk-tax-categories-page',
  imports: [RouterLink, TranslatePipe, CanDirective, DataGrid, GridCell, MkButton, Badge, Icon, Page],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'tax.categories.title' | t" [subtitle]="'tax.categories.hint' | t" width="wide">
      <a mkActions *mkCan="perm(R.categories, 'create'); module: M" mkButton="filled" routerLink="/tax/categories/new"><mk-icon name="plus" />{{ 'tax.categories.new' | t }}</a>
      <mk-data-grid
        gridId="tax.categories"
        [source]="list"
        [emptyTitle]="'tax.categories.emptyTitle' | t"
        [emptyActionLabel]="canCreate() ? ('tax.categories.new' | t) : null"
        (emptyAction)="create()"
        (rowClick)="open($event.id)"
      >
        <ng-template mkCell="isActive" let-row>
          <mk-badge [tone]="$any(row).isActive ? 'success' : 'neutral'">{{ ($any(row).isActive ? 'common.active' : 'common.inactive') | t }}</mk-badge>
        </ng-template>
      </mk-data-grid>
    </mk-page>
  `,
})
export class TaxCategoriesPage {
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);

  protected readonly perm = perm;
  protected readonly R = TAX;
  protected readonly M = TAX_MODULE;
  protected readonly canCreate = computed(() => this.session.can(perm(TAX.categories, 'create'), TAX_MODULE));
  protected readonly list = listSource<CategoryRow>('tax.categories', {
    columns: {
      code: { ltr: true, width: '160px', mobile: 'title' },
      nameAr: { mobile: 'subtitle' },
      codeCount: { width: '120px', mobile: 'meta' },
      isActive: { type: 'custom', width: '110px', mobile: 'status' },
    },
  });

  constructor() {
    void this.list.load();
  }

  protected open(id: string): void {
    void this.router.navigate(['/tax/categories', id]);
  }

  protected create(): void {
    void this.router.navigateByUrl('/tax/categories/new');
  }
}
