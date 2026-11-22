import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { OrganizationApi } from '../api/api';
import type { BranchDto, CompanyDto } from '../api/api-types';
import { I18n } from '../i18n/i18n.service';
import { readLocal, StorageKeys, writeLocal } from '../storage';
import { SessionService } from './session.service';

/**
 * The company and branch the user is working in (documents carry a branch, rule R6). The choice is
 * kept per tenant on the device. The side menu shows "company · branch"; the page header shows the
 * branch picker when the user can reach more than one branch.
 */
@Injectable({ providedIn: 'root' })
export class BranchContext {
  private readonly session = inject(SessionService);
  private readonly api = inject(OrganizationApi);
  private readonly i18n = inject(I18n);

  readonly companies = signal<CompanyDto[]>([]);
  readonly branches = signal<BranchDto[]>([]);
  private readonly selectedId = signal<string | null>(null);

  readonly branch = computed(() => {
    const list = this.branches().filter((b) => b.isActive);
    return list.find((b) => b.id === this.selectedId()) ?? list[0] ?? null;
  });
  readonly company = computed(() => {
    const branch = this.branch();
    const companies = this.companies();
    return (branch ? companies.find((c) => c.id === branch.companyId) : null) ?? companies[0] ?? null;
  });
  readonly activeBranches = computed(() => this.branches().filter((b) => b.isActive));
  readonly canPick = computed(() => this.activeBranches().length > 1);

  /** "company · branch", or the tenant's name when the user cannot see the organisation. */
  readonly subtitle = computed(() => {
    const company = this.company();
    const branch = this.branch();
    const parts = [company ? this.i18n.name(company) : this.session.tenant()?.name, branch ? this.i18n.name(branch) : null];
    return parts.filter(Boolean).join(' · ');
  });

  constructor() {
    effect(() => {
      const tenant = this.session.tenant();
      const canBranches = this.session.can('org.branches.view');
      const canCompanies = this.session.can('org.companies.view');
      untracked(() => this.load(tenant?.id ?? null, canCompanies, canBranches));
    });
  }

  select(branchId: string): void {
    const tenant = this.session.tenant();
    this.selectedId.set(branchId);
    if (tenant) {
      writeLocal(`${StorageKeys.branch}.${tenant.id}`, branchId);
    }
  }

  /** Re-reads companies and branches after they change in Settings. */
  refresh(): void {
    const tenant = this.session.tenant();
    void this.load(tenant?.id ?? null, this.session.can('org.companies.view'), this.session.can('org.branches.view'));
  }

  private async load(tenantId: string | null, canCompanies: boolean, canBranches: boolean): Promise<void> {
    if (!tenantId) {
      this.companies.set([]);
      this.branches.set([]);
      return;
    }
    this.selectedId.set(readLocal(`${StorageKeys.branch}.${tenantId}`));
    const [companies, branches] = await Promise.all([
      canCompanies ? this.api.companies().catch(() => []) : Promise.resolve([]),
      canBranches ? this.api.branches().catch(() => []) : Promise.resolve([]),
    ]);
    this.companies.set(companies);
    this.branches.set(branches);
  }
}
