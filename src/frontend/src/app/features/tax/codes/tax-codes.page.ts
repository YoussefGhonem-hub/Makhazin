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

interface TaxCodeRow {
  id: string;
  country: string;
  code: string;
  nameAr: string;
  nameEn: string;
  kind: string;
  currentRate: number | null;
  isActive: boolean;
}

/** The tax codes of every country (P8) on the list engine: today's rate, authority codes, group-by, export, import. */
@Component({
  selector: 'mk-tax-codes-page',
  imports: [RouterLink, TranslatePipe, CanDirective, DataGrid, GridCell, MkButton, Badge, Icon, Page],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'tax.codes.title' | t" [subtitle]="'tax.codes.hint' | t" width="wide">
      <ng-container mkActions>
        <a *mkCan="perm(R.codes, 'create'); module: M" mkButton="outlined" routerLink="/imports/tax.codes"><mk-icon name="file-up" />{{ 'tax.common.import' | t }}</a>
        <a *mkCan="perm(R.codes, 'create'); module: M" mkButton="filled" routerLink="/tax/codes/new"><mk-icon name="plus" />{{ 'tax.codes.new' | t }}</a>
      </ng-container>
      <mk-data-grid
        gridId="tax.codes"
        [source]="list"
        [emptyTitle]="'tax.codes.emptyTitle' | t"
        [emptyActionLabel]="canCreate() ? ('tax.codes.new' | t) : null"
        (emptyAction)="create()"
        (rowClick)="open($event.id)"
      >
        <ng-template mkCell="currentRate" let-row>
          @if ($any(row).currentRate !== null) {
            <bdi dir="ltr" class="mk-num">{{ $any(row).currentRate }}{{ $any(row).kind === 'TableTax' || $any(row).kind === 'Other' ? '' : '%' }}</bdi>
          } @else {
            <mk-badge tone="warning">{{ 'tax.codes.noRateToday' | t }}</mk-badge>
          }
        </ng-template>
        <ng-template mkCell="isActive" let-row>
          <mk-badge [tone]="$any(row).isActive ? 'success' : 'neutral'">{{ ($any(row).isActive ? 'common.active' : 'common.inactive') | t }}</mk-badge>
        </ng-template>
      </mk-data-grid>
    </mk-page>
  `,
})
export class TaxCodesPage {
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);

  protected readonly perm = perm;
  protected readonly R = TAX;
  protected readonly M = TAX_MODULE;
  protected readonly canCreate = computed(() => this.session.can(perm(TAX.codes, 'create'), TAX_MODULE));
  protected readonly list = listSource<TaxCodeRow>('tax.codes', {
    columns: {
      country: { width: '90px', mobile: 'meta' },
      code: { ltr: true, width: '140px', mobile: 'title' },
      nameAr: { mobile: 'subtitle' },
      currentRate: { type: 'custom', align: 'end', width: '120px', mobile: 'meta' },
      authorityTaxType: { ltr: true, width: '110px' },
      authoritySubtype: { ltr: true, width: '110px' },
      isActive: { type: 'custom', width: '110px', mobile: 'status' },
    },
  });

  constructor() {
    void this.list.load();
  }

  protected open(id: string): void {
    void this.router.navigate(['/tax/codes', id]);
  }

  protected create(): void {
    void this.router.navigateByUrl('/tax/codes/new');
  }
}
