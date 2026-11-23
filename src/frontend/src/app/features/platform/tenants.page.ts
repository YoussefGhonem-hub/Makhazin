import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { PlatformApi, TenantQuery } from '../../core/api/api';
import type { PagedTenants, TenantListItemDto, TenantStatus } from '../../core/api/api-types';
import { ErrorMessages } from '../../core/errors/error-messages';
import { I18n } from '../../core/i18n/i18n.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { DataGrid, GridCell } from '../../shared/data-grid/data-grid';
import type { GridColumn, GridState } from '../../shared/data-grid/data-grid.types';
import { Badge } from '../../shared/ui/chips';
import { Page } from '../../shared/ui/page';
import { SUBSCRIPTION_TONES, TENANT_TONES } from '../../shared/ui/status-tones';
import { MkSelect } from '../../shared/ui/select';

const STATUSES: TenantStatus[] = ['Provisioning', 'Active', 'Suspended', 'Failed', 'Closed'];

/** Platform → Tenants: every account, searchable and filterable by status, paged on the server. */
@Component({
  selector: 'mk-tenants-page',
  imports: [FormsModule, MkSelect, TranslatePipe, Page, DataGrid, GridCell, Badge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'nav.tenants' | t" [subtitle]="'platform.tenantsHint' | t">
      <mk-data-grid
        gridId="platform-tenants"
        [rows]="page()?.items ?? []"
        [columns]="columns"
        [loading]="loading()"
        [error]="error()"
        [serverSide]="true"
        [totalRecords]="page()?.total ?? 0"
        [pageSize]="25"
        [savedFilters]="null"
        [emptyTitle]="'platform.noTenants' | t"
        (stateChange)="onState($event)"
        (retry)="load()"
        (rowClick)="open($event)"
      >
        <mk-select mkGridActions class="status-filter" [options]="statusOptions()" [value]="status()" (valueChange)="setStatus($any($event))" [ariaLabel]="'common.status' | t" />
        <ng-template mkCell="status" let-row>
          <mk-badge [tone]="tenantTone(row)">{{ 'tenantStatus.' + $any(row).status | t }}</mk-badge>
        </ng-template>
        <ng-template mkCell="subscriptionStatus" let-row>
          <mk-badge [tone]="subscriptionTone(row)">{{ 'subscriptionStatus.' + $any(row).subscriptionStatus | t }}</mk-badge>
        </ng-template>
      </mk-data-grid>
    </mk-page>
  `,
  styles: `.status-filter { min-inline-size: 180px; }`,
})
export class TenantsPage implements OnInit {
  private readonly api = inject(PlatformApi);
  private readonly router = inject(Router);
  private readonly errors = inject(ErrorMessages);
  private readonly i18n = inject(I18n);

  protected tenantTone(row: TenantListItemDto) {
    return TENANT_TONES[row.status];
  }

  protected subscriptionTone(row: TenantListItemDto) {
    return SUBSCRIPTION_TONES[row.subscriptionStatus];
  }

  protected readonly page = signal<PagedTenants | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly status = signal<TenantStatus | null>(null);
  private query: TenantQuery = { page: 1, pageSize: 25 };
  private searchTimer: ReturnType<typeof setTimeout> | undefined;

  protected readonly statusOptions = computed(() => [
    { value: null, label: this.i18n.t('grid.all') },
    ...STATUSES.map((s) => ({ value: s, label: this.i18n.t(`tenantStatus.${s}`) })),
  ]);

  protected readonly columns: GridColumn<TenantListItemDto>[] = [
    { field: 'name', headerKey: 'platform.tenantName', mobile: 'title', sortable: false },
    { field: 'slug', headerKey: 'platform.slug', ltr: true, mobile: 'subtitle', sortable: false },
    { field: 'country', headerKey: 'org.country', options: [{ value: 'EG', labelKey: 'countries.EG' }, { value: 'SA', labelKey: 'countries.SA' }], width: '120px', mobile: 'meta', sortable: false },
    { field: 'planKey', headerKey: 'platform.plan', ltr: true, width: '140px', mobile: 'meta', sortable: false },
    { field: 'subscriptionStatus', headerKey: 'platform.subscription', width: '150px', mobile: 'none', sortable: false },
    { field: 'createdAt', headerKey: 'platform.created', type: 'date', width: '140px', mobile: 'meta', sortable: false },
    { field: 'status', headerKey: 'common.status', width: '140px', mobile: 'status', sortable: false },
  ];

  ngOnInit(): void {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      this.page.set(await this.api.tenants({ ...this.query, status: this.status() }));
    } catch (error) {
      this.error.set(this.errors.describe(error));
    } finally {
      this.loading.set(false);
    }
  }

  protected onState(state: GridState): void {
    const searchChanged = (this.query.q ?? '') !== state.search;
    this.query = { q: state.search || undefined, page: state.page, pageSize: state.pageSize };
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => void this.load(), searchChanged ? 300 : 0);
  }

  protected setStatus(status: TenantStatus | null): void {
    this.status.set(status);
    this.query = { ...this.query, page: 1 };
    void this.load();
  }

  protected open(tenant: TenantListItemDto): void {
    void this.router.navigate(['/platform/tenants', tenant.id]);
  }
}
