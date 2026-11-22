import { Injectable, computed, inject, signal } from '@angular/core';
import { I18n } from '../i18n/i18n.service';
import { SessionService } from '../session/session.service';
import { OrganizationApi, RolesApi, UsersApi } from './api';
import { DocumentsApi } from './api-documents';
import type { BranchDto, CompanyDto, DocumentTypeDto, RoleDto, UserLookup } from './api-types';

export interface Option<T = string> {
  value: T;
  label: string;
  hint?: string;
}

/**
 * Reference data the settings screens pick from (document types, companies, branches, roles,
 * people), loaded once per visit and shared by the screens. Each list stays empty when the user may
 * not read it, so a screen still opens.
 */
@Injectable({ providedIn: 'root' })
export class SettingsLookups {
  private readonly documents = inject(DocumentsApi);
  private readonly organization = inject(OrganizationApi);
  private readonly rolesApi = inject(RolesApi);
  private readonly usersApi = inject(UsersApi);
  private readonly session = inject(SessionService);
  private readonly i18n = inject(I18n);

  readonly documentTypes = signal<DocumentTypeDto[]>([]);
  readonly companies = signal<CompanyDto[]>([]);
  readonly branches = signal<BranchDto[]>([]);
  readonly roles = signal<RoleDto[]>([]);
  readonly users = signal<UserLookup[]>([]);
  private loaded: Promise<void> | null = null;
  private tenant: string | null = null;

  readonly documentTypeOptions = computed<Option[]>(() => this.documentTypes().map((t) => ({ value: t.key, label: this.i18n.name(t) })));
  readonly companyOptions = computed<Option[]>(() => this.companies().map((c) => ({ value: c.id, label: this.i18n.name(c), hint: c.code })));
  readonly roleOptions = computed<Option[]>(() => this.roles().map((r) => ({ value: r.id, label: this.i18n.name(r) })));
  readonly userOptions = computed<Option[]>(() => this.users().map((u) => ({ value: u.id, label: u.displayName, hint: u.email })));

  branchOptions(companyId: string | null): Option[] {
    return this.branches()
      .filter((b) => !companyId || b.companyId === companyId)
      .map((b) => ({ value: b.id, label: this.i18n.name(b), hint: b.code }));
  }

  documentType(key: string): DocumentTypeDto | undefined {
    return this.documentTypes().find((t) => t.key === key);
  }

  companyName(id: string | null): string {
    const company = id ? this.companies().find((c) => c.id === id) : null;
    return company ? this.i18n.name(company) : '';
  }

  branchName(id: string | null): string {
    const branch = id ? this.branches().find((b) => b.id === id) : null;
    return branch ? this.i18n.name(branch) : '';
  }

  /**
   * Loads everything once per tenant; later calls reuse it (`force` reloads). A list that failed
   * to load (or a load before the session knew the tenant) is not kept, so the next screen retries.
   */
  load(force = false): Promise<void> {
    const tenant = this.session.tenant()?.id ?? null;
    if (!force && this.loaded && tenant === this.tenant) return this.loaded;
    this.tenant = tenant;
    const can = (permission: string) => this.session.can(permission);
    let failed = !tenant;
    const keep =
      <T>(target: { set(value: T[]): void }) =>
      (promise: Promise<T[]>) =>
        promise.then(
          (value) => target.set(value),
          () => {
            failed = true;
            target.set([]);
          },
        );
    const loading = Promise.all([
      keep(this.documentTypes)(this.documents.types()),
      keep(this.companies)(can('org.companies.view') ? this.organization.companies() : Promise.resolve([])),
      keep(this.branches)(can('org.branches.view') ? this.organization.branches() : Promise.resolve([])),
      keep(this.roles)(can('identity.roles.view') ? this.rolesApi.list() : Promise.resolve([])),
      keep(this.users)(this.usersApi.lookup()),
    ]).then(() => {
      if (failed && this.loaded === loading) this.loaded = null;
    });
    this.loaded = loading;
    return loading;
  }
}
