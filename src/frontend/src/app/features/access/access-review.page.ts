import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { AccessApi } from '../../core/api/api-access';
import type { AccessReviewDto, AccessReviewUserDto } from '../../core/api/api-access.types';
import { RolesApi } from '../../core/api/api';
import type { PermissionCatalogDto } from '../../core/api/api-types';
import { ErrorMessages } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, NamePipe, NumberPipe, TranslatePipe } from '../../core/i18n/pipes';
import { CanDirective } from '../../core/session/can.directive';
import { SessionService } from '../../core/session/session.service';
import { PreferencesService } from '../../core/theme/preferences.service';
import { DataGrid, GridCell } from '../../shared/data-grid/data-grid';
import type { GridColumn } from '../../shared/data-grid/data-grid.types';
import { saveBlob } from '../../shared/data-grid/saved-filters';
import { MkButton } from '../../shared/ui/button';
import { Badge } from '../../shared/ui/chips';
import { MkDialog } from '../../shared/ui/dialog';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import { Page } from '../../shared/ui/page';
import { MkSelect } from '../../shared/ui/select';
import { MkSwitch } from '../../shared/ui/switch';
import { reviewFilter, type ReviewFilters } from './review-filter';
import { limitValue, userLimitPairs } from './limit-text';
import { joinNames, moduleLabel, permissionLabel, permissionModule, permissionOptions } from './permission-labels';

/** A review row: the member with what the grid sorts and searches on. */
interface ReviewRow extends AccessReviewUserDto {
  id: string;
  roleNames: string;
  scopeText: string;
  limitsText: string;
  conflictCount: number;
  sensitiveCount: number;
  deniedCount: number;
}

/**
 * Settings → Access review (ADR 0012 §10): who has what — every member's roles (in force or not),
 * effective permissions, denies, scope, sensitive permissions, effective limits, the device
 * restriction, two-step sign-in and duty conflicts — filterable by module, permission, role and person,
 * exportable to Excel and PDF, with links to each person's effective access and audit trail.
 */
@Component({
  selector: 'mk-access-review-page',
  imports: [RouterLink, TranslatePipe, NamePipe, NumberPipe, DatePipe, CanDirective, Page, DataGrid, GridCell, Badge, Icon, MkButton, MkDialog, Field, MkSelect, MkSwitch],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'access.review.title' | t" [subtitle]="'access.review.hint' | t" width="wide">
      <span mkActions class="export" *mkCan="'identity.accessReview.export'">
        <button type="button" mkButton="outlined" [disabled]="exporting() !== null || !review()" (click)="export('xlsx')">
          <mk-icon name="file-excel" [size]="18" />{{ 'access.common.exportXlsx' | t }}
        </button>
        <button type="button" mkButton="outlined" [disabled]="exporting() !== null || !review()" (click)="export('pdf')">
          <mk-icon name="file-pdf" [size]="18" />{{ 'access.common.exportPdf' | t }}
        </button>
      </span>

      @if (review(); as r) {
        <div class="summary" role="status" data-testid="review-summary">
          <span class="stat">{{ 'access.review.summary.members' | t: { count: r.users.length } }}</span>
          <span class="stat">{{ 'access.review.summary.owners' | t: { count: owners() } }}</span>
          <span class="stat" [class.warn]="withConflicts() > 0">{{ 'access.review.summary.conflicts' | t: { count: withConflicts() } }}</span>
          <span class="stat" [class.warn]="withoutTwoFactor() > 0">{{ 'access.review.summary.noTwoFactor' | t: { count: withoutTwoFactor() } }}</span>
          <span class="generated mk-muted">{{ 'access.common.generatedAt' | t: { time: (r.generatedAt | mkDate: 'datetime') } }}</span>
        </div>
      }

      <div class="filters mk-panel" role="search" [attr.aria-label]="'access.review.filters' | t">
        <mk-field for="review-module" [label]="'access.review.module' | t">
          <mk-select inputId="review-module" [options]="moduleOptions()" [value]="filters().module" (valueChange)="patch({ module: $any($event) })" clearable [placeholder]="'access.review.anyModule' | t" />
        </mk-field>
        <mk-field for="review-permission" [label]="'access.review.permission' | t">
          <mk-select inputId="review-permission" [options]="permissionChoices()" [value]="filters().permission" (valueChange)="patch({ permission: $any($event) })" filter clearable [placeholder]="'access.review.anyPermission' | t" />
        </mk-field>
        <mk-field for="review-role" [label]="'access.review.role' | t">
          <mk-select inputId="review-role" [options]="roleOptions()" [value]="filters().role" (valueChange)="patch({ role: $any($event) })" filter clearable [placeholder]="'access.review.anyRole' | t" />
        </mk-field>
        <mk-field for="review-user" [label]="'access.review.user' | t">
          <mk-select inputId="review-user" [options]="userOptions()" [value]="filters().user" (valueChange)="patch({ user: $any($event) })" filter clearable [placeholder]="'audit.anyone' | t" />
        </mk-field>
        <div class="switches">
          <mk-switch [value]="filters().conflicts" (valueChange)="patch({ conflicts: $event })" [label]="'access.review.onlyConflicts' | t" />
          <mk-switch [value]="filters().sensitive" (valueChange)="patch({ sensitive: $event })" [label]="'access.review.onlySensitive' | t" />
          <mk-switch [value]="filters().denies" (valueChange)="patch({ denies: $event })" [label]="'access.review.onlyDenies' | t" />
          <mk-switch [value]="filters().activeOnly" (valueChange)="patch({ activeOnly: $event })" [label]="'access.review.onlyActive' | t" />
        </div>
      </div>

      <mk-data-grid
        gridId="access.review"
        [rows]="rows()"
        [columns]="columns"
        [loading]="loading()"
        [error]="error()"
        [emptyTitle]="'access.review.empty' | t"
        [emptyActionLabel]="filtered() ? ('access.common.clearFilters' | t) : null"
        (emptyAction)="clear()"
        (retry)="load()"
        (rowClick)="open($event)"
      >
        <ng-template mkCell="displayName" let-row>
          <span class="person">
            <span class="person-text">
              <span dir="auto" class="person-name">{{ row.displayName }}</span>
              <bdi dir="ltr" class="mk-body-s mk-muted">{{ row.email }}</bdi>
            </span>
            @if (row.isOwner) {
              <mk-badge tone="info">{{ 'access.review.owner' | t }}</mk-badge>
            }
            @if (row.kind !== 'Member') {
              <mk-badge tone="warning">{{ 'access.review.external' | t }}</mk-badge>
            }
            @if (!row.isActive) {
              <mk-badge>{{ 'access.review.disabled' | t }}</mk-badge>
            }
          </span>
        </ng-template>
        <ng-template mkCell="roleNames" let-row>
          <span class="roles">
            @for (role of row.roles; track role.id) {
              <span class="role" [class.off]="!role.inForce" dir="auto" [attr.title]="role.inForce ? null : ('access.review.roleOff' | t)">{{ role | mkName }}</span>
            }
          </span>
        </ng-template>
        <ng-template mkCell="conflictCount" let-row>
          @if (row.conflicts.length) {
            <mk-badge tone="warning"><mk-icon name="shield-alert" [size]="12" />{{ conflictNames(row) }}</mk-badge>
          } @else {
            <span class="mk-muted">{{ 'access.review.noConflicts' | t }}</span>
          }
        </ng-template>
        <ng-template mkCell="twoFactorEnabled" let-row>
          @if (row.twoFactorEnabled) {
            <mk-icon name="lock" [size]="16" class="ok" [attr.aria-label]="'common.yes' | t" role="img" />
          } @else {
            <span class="no">{{ 'common.no' | t }}</span>
          }
        </ng-template>
        <ng-template mkCell="requiresTrustedDevice" let-row>
          @if (row.requiresTrustedDevice) {
            <mk-icon name="laptop" [size]="16" [attr.aria-label]="'access.review.deviceRequired' | t" role="img" />
          } @else {
            <span class="mk-muted">—</span>
          }
        </ng-template>
      </mk-data-grid>

      <p class="mk-body-s mk-muted signoff" role="note">{{ 'access.review.signOffMissing' | t }}</p>
    </mk-page>

    <mk-dialog [(visible)]="detailOpen" kind="drawer" [header]="selected()?.displayName ?? ('access.review.details' | t)" width="38rem">
      @if (selected(); as u) {
        <div class="detail" data-testid="review-detail">
          <dl class="mk-key-values">
            <dt>{{ 'access.review.roles' | t }}</dt>
            <dd>
              <span class="roles">
                @for (role of u.roles; track role.id) {
                  <a class="role" [class.off]="!role.inForce" [routerLink]="['/settings/roles', role.id]" dir="auto">{{ role | mkName }}</a>
                }
              </span>
            </dd>
            <dt>{{ 'access.review.scope' | t }}</dt>
            <dd>{{ scopeText(u) }}</dd>
            <dt>{{ 'access.review.limits' | t }}</dt>
            <dd>{{ limitsText(u) }}</dd>
            <dt>{{ 'access.review.sensitive' | t }}</dt>
            <dd>{{ sensitiveText(u) }}</dd>
            <dt>{{ 'access.review.device' | t }}</dt>
            <dd>{{ (u.requiresTrustedDevice ? 'access.effective.deviceRequired' : 'access.effective.deviceFree') | t }}</dd>
            <dt>{{ 'access.review.twoFactor' | t }}</dt>
            <dd>{{ (u.twoFactorEnabled ? 'common.yes' : 'common.no') | t }}</dd>
          </dl>

          @if (u.conflicts.length) {
            <section class="conflicts">
              <h3>{{ 'access.review.conflicts' | t }}</h3>
              <ul>
                @for (c of u.conflicts; track c.ruleId) {
                  <li><span dir="auto">{{ c | mkName }}</span> — {{ label(c.permissionA) }} × {{ label(c.permissionB) }}</li>
                }
              </ul>
            </section>
          }

          @if (u.denied.length) {
            <section>
              <h3>{{ 'access.review.denies' | t }} · <bdi class="mk-num">{{ u.denied.length | mkNumber }}</bdi></h3>
              <ul class="perms denied">
                @for (key of u.denied; track key) {
                  <li>{{ label(key) }}</li>
                }
              </ul>
            </section>
          }

          <section>
            <h3>{{ 'access.review.permissionsOf' | t }} · <bdi class="mk-num">{{ u.permissionCount | mkNumber }}</bdi></h3>
            @for (group of permissionGroups(u); track group.module) {
              <h4>{{ group.label }}</h4>
              <ul class="perms">
                @for (key of group.keys; track key) {
                  <li>{{ label(key) }}</li>
                }
              </ul>
            }
          </section>

          <div class="links">
            <a [routerLink]="['/settings/users', u.userId, 'access']" mkButton="tonal" size="sm"><mk-icon name="shield-check" [size]="16" />{{ 'access.effective.open' | t }}</a>
            @if (session.can('core.audit.view')) {
              <a routerLink="/settings/audit" [queryParams]="{ entityId: u.userId }" mkButton="text" size="sm"><mk-icon name="history" [size]="16" />{{ 'access.effective.changesLink' | t }}</a>
              <a routerLink="/settings/audit" [queryParams]="{ userId: u.userId }" mkButton="text" size="sm">{{ 'access.effective.actionsLink' | t }}</a>
            }
          </div>
        </div>
      }
    </mk-dialog>
  `,
  styles: `
    .export { display: inline-flex; gap: 8px; flex-wrap: wrap; }
    .summary { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-block-end: 12px; }
    .stat { padding: 4px 12px; border-radius: 999px; background: var(--mk-surface-container); font: var(--mk-label-l); }
    .stat.warn { background: var(--mk-attention); color: var(--mk-on-attention); }
    .generated { margin-inline-start: auto; font: var(--mk-body-s); }
    .filters { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(200px, 100%), 1fr)); padding: 12px; margin-block-end: 12px; }
    .switches { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 8px 20px; }
    .person { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .person-text { display: grid; }
    .person-name { font-weight: 500; }
    .roles { display: inline-flex; flex-wrap: wrap; gap: 4px; }
    .role { padding: 2px 8px; border-radius: 999px; background: var(--mk-secondary-container); color: var(--mk-on-secondary-container); font: var(--mk-label-m); text-decoration: none; }
    .role.off { background: var(--mk-surface-container); color: var(--mk-on-surface-variant); text-decoration: line-through; }
    .ok { color: var(--mk-on-surface-variant); }
    .no { color: var(--mk-error); font: var(--mk-label-m); }
    .signoff { margin-block-start: 12px; }
    .detail { display: grid; gap: 16px; }
    .detail h3 { margin: 0 0 6px; font: var(--mk-title-s); }
    .detail h4 { margin: 8px 0 4px; font: var(--mk-label-l); color: var(--mk-on-surface-variant); }
    .perms { margin: 0; padding-inline-start: 18px; font: var(--mk-body-m); columns: 2 220px; }
    .perms.denied li { color: var(--mk-error); }
    .conflicts { padding: 10px 12px; border-radius: 12px; background: var(--mk-attention); color: var(--mk-on-attention); }
    .conflicts ul { margin: 0; padding-inline-start: 18px; }
    .links { display: flex; flex-wrap: wrap; gap: 8px; }
  `,
})
export class AccessReviewPage implements OnInit {
  private readonly api = inject(AccessApi);
  private readonly rolesApi = inject(RolesApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly i18n = inject(I18n);
  private readonly prefs = inject(PreferencesService);
  private readonly route = inject(ActivatedRoute);
  protected readonly session = inject(SessionService);

  protected readonly review = signal<AccessReviewDto | null>(null);
  protected readonly catalog = signal<PermissionCatalogDto | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly exporting = signal<'xlsx' | 'pdf' | null>(null);
  protected readonly filters = signal<ReviewFilters>({ module: null, permission: null, role: null, user: null, conflicts: false, sensitive: false, denies: false, activeOnly: false });
  protected readonly detailOpen = signal(false);
  protected readonly selected = signal<AccessReviewUserDto | null>(null);

  protected readonly filtered = computed(() => {
    const f = this.filters();
    return !!(f.module || f.permission || f.role || f.user || f.conflicts || f.sensitive || f.denies || f.activeOnly);
  });

  protected readonly owners = computed(() => this.review()?.users.filter((u) => u.isOwner).length ?? 0);
  protected readonly withConflicts = computed(() => this.review()?.users.filter((u) => u.conflicts.length > 0).length ?? 0);
  protected readonly withoutTwoFactor = computed(() => this.review()?.users.filter((u) => u.isActive && !u.twoFactorEnabled).length ?? 0);

  protected readonly moduleOptions = computed(() => {
    const catalog = this.catalog();
    const modules = catalog ? [...new Set(catalog.resources.map((r) => r.moduleKey))] : [...new Set(this.session.modules())];
    return modules.map((m) => ({ value: m, label: moduleLabel(this.i18n, m) }));
  });

  protected readonly permissionChoices = computed(() => {
    const module = this.filters().module;
    const catalog = this.catalog();
    if (catalog) return permissionOptions(this.i18n, catalog).filter((o) => !module || permissionModule(catalog, o.value) === module);
    const keys = [...new Set(this.review()?.users.flatMap((u) => u.permissions) ?? [])].sort();
    return keys.map((k) => ({ value: k, label: k }));
  });

  protected readonly roleOptions = computed(() => {
    const roles = new Map<string, { value: string; label: string }>();
    for (const user of this.review()?.users ?? []) for (const role of user.roles) roles.set(role.id, { value: role.id, label: this.i18n.name(role) });
    return [...roles.values()].sort((a, b) => a.label.localeCompare(b.label));
  });

  protected readonly userOptions = computed(() => (this.review()?.users ?? []).map((u) => ({ value: u.userId, label: u.displayName, hint: u.email })));

  protected readonly rows = computed<ReviewRow[]>(() => {
    const review = this.review();
    if (!review) return [];
    const matches = reviewFilter(this.filters(), (key) => permissionModule(this.catalog(), key));
    return review.users.filter(matches).map((u) => ({
      ...u,
      id: u.userId,
      roleNames: joinNames(this.i18n, u.roles.map((r) => this.i18n.name(r))),
      scopeText: this.scopeText(u),
      limitsText: this.boundedLimits(u),
      conflictCount: u.conflicts.length,
      sensitiveCount: u.sensitivePermissions.length,
      deniedCount: u.denied.length,
    }));
  });

  protected readonly columns: GridColumn<ReviewRow>[] = [
    { field: 'displayName', headerKey: 'access.review.member', mobile: 'title', frozen: true },
    { field: 'roleNames', headerKey: 'access.review.roles', mobile: 'subtitle', sortable: false, width: '220px' },
    { field: 'scopeText', headerKey: 'access.review.scope', mobile: 'meta', width: '150px' },
    { field: 'permissionCount', headerKey: 'access.review.permissions', type: 'number', width: '120px', mobile: 'none' },
    { field: 'sensitiveCount', headerKey: 'access.review.sensitive', type: 'number', width: '110px', mobile: 'none' },
    { field: 'deniedCount', headerKey: 'access.review.denies', type: 'number', width: '100px', mobile: 'none' },
    { field: 'limitsText', headerKey: 'access.review.limits', mobile: 'none', sortable: false, width: '200px' },
    { field: 'requiresTrustedDevice', headerKey: 'access.review.device', width: '100px', mobile: 'none', align: 'center' },
    { field: 'twoFactorEnabled', headerKey: 'access.review.twoFactor', width: '110px', mobile: 'none', align: 'center' },
    { field: 'conflictCount', headerKey: 'access.review.conflicts', mobile: 'status', width: '220px' },
  ];

  async ngOnInit(): Promise<void> {
    const params = this.route.snapshot.queryParamMap;
    this.patch({
      role: params.get('role'),
      user: params.get('user'),
      module: params.get('module'),
      permission: params.get('permission'),
      conflicts: params.get('conflicts') === '1',
    });
    await this.load();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const [review, catalog] = await Promise.all([
        this.api.review(),
        this.session.can('identity.roles.view') ? this.rolesApi.catalog().catch(() => null) : Promise.resolve(null),
      ]);
      this.catalog.set(catalog);
      this.review.set(review);
      const user = this.filters().user;
      if (user && review.users.some((u) => u.userId === user) && this.route.snapshot.queryParamMap.get('user')) {
        this.open(review.users.find((u) => u.userId === user)!);
      }
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.loading.set(false);
    }
  }

  protected patch(change: Partial<ReviewFilters>): void {
    this.filters.update((f) => ({ ...f, ...change }));
  }

  protected clear(): void {
    this.filters.set({ module: null, permission: null, role: null, user: null, conflicts: false, sensitive: false, denies: false, activeOnly: false });
  }

  protected open(user: AccessReviewUserDto): void {
    this.selected.set(user);
    this.detailOpen.set(true);
  }

  protected label(key: string): string {
    return permissionLabel(this.i18n, this.catalog(), key);
  }

  protected conflictNames(user: AccessReviewUserDto): string {
    return joinNames(this.i18n, user.conflicts.map((c) => this.i18n.name(c)));
  }

  protected scopeText(user: AccessReviewUserDto): string {
    const parts = [user.scope.allBranches ? this.i18n.t('access.review.allBranches') : user.scopeBranches.join(', ')];
    if (user.scope.ownCustomersOnly) parts.push(this.i18n.t('access.review.ownCustomers'));
    return parts.join(' · ');
  }

  protected limitsText(user: AccessReviewUserDto): string {
    return userLimitPairs(user.limits)
      .map(([kind, amount]) => this.i18n.t(`access.limits.short.${kind}`, { value: limitValue(this.i18n, kind, amount, this.prefs.digitStyle()) }))
      .join(' · ');
  }

  /** The limits that bind (an unlimited one is left out), for the grid; "Unlimited" when none does. */
  protected boundedLimits(user: AccessReviewUserDto): string {
    const bound = userLimitPairs(user.limits).filter(([, amount]) => amount !== null);
    if (!bound.length) return this.i18n.t('access.common.unlimited');
    return bound.map(([kind, amount]) => this.i18n.t(`access.limits.short.${kind}`, { value: limitValue(this.i18n, kind, amount, this.prefs.digitStyle()) })).join(' · ');
  }

  protected sensitiveText(user: AccessReviewUserDto): string {
    return user.sensitivePermissions.length ? joinNames(this.i18n, user.sensitivePermissions.map((k) => this.label(k))) : this.i18n.t('access.effective.noSensitive');
  }

  /** The member's permissions grouped by module (catalog order), for the detail drawer. */
  protected permissionGroups(user: AccessReviewUserDto): { module: string; label: string; keys: string[] }[] {
    const groups = new Map<string, string[]>();
    for (const key of user.permissions) {
      const module = permissionModule(this.catalog(), key) ?? key.split('.')[0];
      if (!groups.has(module)) groups.set(module, []);
      groups.get(module)!.push(key);
    }
    return [...groups.entries()].map(([module, keys]) => ({ module, label: moduleLabel(this.i18n, module), keys }));
  }

  protected async export(format: 'xlsx' | 'pdf'): Promise<void> {
    this.exporting.set(format);
    try {
      const file = await this.api.exportReview(format, this.i18n.locale());
      saveBlob(file.blob, file.fileName ?? `access-review.${format}`);
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.exporting.set(null);
    }
  }
}
