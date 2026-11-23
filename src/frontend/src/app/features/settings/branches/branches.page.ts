import { ChangeDetectionStrategy, Component, Injector, OnInit, inject, runInInjectionContext, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { OrganizationApi } from '../../../core/api/api';
import type { CompanyDto } from '../../../core/api/api-types';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { ListSource, listSource } from '../../../shared/data-grid/list-source';
import { Badge } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { SkeletonList } from '../../../shared/ui/skeleton';

/** A row of the `org.branches` list. */
interface BranchRow {
  id: string;
  companyId: string;
  code: string;
  nameAr: string;
  nameEn: string;
  city: string | null;
  region: string | null;
  phone: string | null;
  isActive: boolean;
}

/**
 * Settings → Branches (P1), on the list engine (P4). With more than one company the company is a
 * column you can filter and group by (the list engine filters on the company id).
 */
@Component({
  selector: 'mk-branches-page',
  imports: [RouterLink, TranslatePipe, Page, DataGrid, GridCell, Badge, Icon, CanDirective, SkeletonList],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'nav.branches' | t" [subtitle]="'org.branchesHint' | t">
      <a mkActions *mkCan="'org.branches.create'" class="mk-btn mk-btn--filled" routerLink="/settings/branches/new">
        <mk-icon name="plus" [size]="18" />{{ 'org.branch.new' | t }}
      </a>
      @if (list(); as source) {
        <mk-data-grid
          gridId="branches"
          [source]="source"
          [emptyTitle]="'org.noBranches' | t"
          [emptyActionLabel]="session.can('org.branches.create') ? ('org.branch.new' | t) : null"
          (emptyAction)="create()"
          (rowClick)="open($event)"
        >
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
      } @else {
        <mk-skeleton-list [count]="6" />
      }
    </mk-page>
  `,
  styles: `.name { font-weight: 500; }`,
})
export class BranchesPage implements OnInit {
  private readonly api = inject(OrganizationApi);
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly injector = inject(Injector);
  protected readonly session = inject(SessionService);

  protected readonly list = signal<ListSource<BranchRow> | null>(null);

  async ngOnInit(): Promise<void> {
    // The company column needs the companies (names and the filter's choices) first.
    const companies = this.session.can('org.companies.view') ? await this.api.companies().catch(() => [] as CompanyDto[]) : [];
    const columns: Record<string, Partial<GridColumn<BranchRow>>> = {
      code: { ltr: true, width: '120px', mobile: 'meta' },
      nameAr: { mobile: 'title' },
      nameEn: { mobile: 'subtitle' },
      city: { mobile: 'subtitle' },
      phone: { ltr: true },
      isActive: { width: '120px', mobile: 'status' },
    };
    if (companies.length > 1) {
      columns['companyId'] = {
        hidden: false,
        filter: 'select',
        groupable: true,
        mobile: 'meta',
        value: (b) => this.i18n.name(companies.find((c) => c.id === b.companyId)),
        options: companies.map((c) => ({ value: c.id, label: this.i18n.name(c) })),
      };
    }
    const source = runInInjectionContext(this.injector, () => listSource<BranchRow>('org.branches', { columns }));
    this.list.set(source);
    void source.load();
  }

  protected create(): void {
    void this.router.navigate(['/settings/branches/new']);
  }

  protected open(branch: BranchRow): void {
    void this.router.navigate(['/settings/branches', branch.id]);
  }
}
