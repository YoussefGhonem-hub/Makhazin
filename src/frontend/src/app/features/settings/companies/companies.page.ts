import { ChangeDetectionStrategy, Component, OnInit, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import { listSource } from '../../../shared/data-grid/list-source';
import { Badge } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';

/** A row of the `org.companies` list (the list engine's fields, plus the id). */
interface CompanyRow {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  taxNumber: string | null;
  country: string;
  baseCurrency: string;
  isActive: boolean;
}

/**
 * Settings → Companies (P1): each company has its own legal identity, currency and branches.
 * On the list engine (P4): search, filters, sort and grouping run on the server; saved filters can
 * be shared; export is the server's Excel or PDF of what is on screen.
 */
@Component({
  selector: 'mk-companies-page',
  imports: [RouterLink, TranslatePipe, Page, DataGrid, GridCell, Badge, Icon, CanDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'nav.companies' | t" [subtitle]="'org.companiesHint' | t">
      <a mkActions *mkCan="'org.companies.create'" class="mk-btn mk-btn--filled" routerLink="/settings/companies/new">
        <mk-icon name="plus" [size]="18" />{{ 'org.company.new' | t }}
      </a>
      <mk-data-grid gridId="companies" [source]="list" [emptyTitle]="'org.noCompanies' | t" (rowClick)="open($event)">
        <ng-template mkCell="nameAr" let-row>
          <span dir="auto" class="name">{{ $any(row).nameAr }}</span>
        </ng-template>
        <ng-template mkCell="nameEn" let-row>
          <span dir="auto" class="name">{{ $any(row).nameEn }}</span>
        </ng-template>
        <ng-template mkCell="isActive" let-row>
          <mk-badge [tone]="$any(row).isActive ? 'success' : 'neutral'">{{ ($any(row).isActive ? 'common.active' : 'common.inactive') | t }}</mk-badge>
        </ng-template>
      </mk-data-grid>
    </mk-page>
  `,
  styles: `.name { font-weight: 500; }`,
})
export class CompaniesPage implements OnInit {
  private readonly router = inject(Router);

  protected readonly list = listSource<CompanyRow>('org.companies', {
    columns: {
      code: { ltr: true, width: '120px', mobile: 'meta' },
      nameAr: { mobile: 'title' },
      nameEn: { mobile: 'subtitle' },
      country: { mobile: 'meta' },
      baseCurrency: { ltr: true, width: '120px', mobile: 'meta' },
      taxNumber: { ltr: true },
      isActive: { width: '120px', mobile: 'status' },
    },
  });

  ngOnInit(): void {
    void this.list.load();
  }

  protected open(company: CompanyRow): void {
    void this.router.navigate(['/settings/companies', company.id]);
  }
}
