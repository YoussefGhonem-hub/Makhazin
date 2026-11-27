import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AccessApi } from '../../core/api/api-access';
import type { ConflictRuleDto } from '../../core/api/api-access.types';
import { RolesApi, UsersApi } from '../../core/api/api';
import type { MemberDto, PermissionCatalogDto, RoleDto } from '../../core/api/api-types';
import { ErrorMessages } from '../../core/errors/error-messages';
import { I18n } from '../../core/i18n/i18n.service';
import { NamePipe, TranslatePipe } from '../../core/i18n/pipes';
import { SessionService } from '../../core/session/session.service';
import { PreferencesService } from '../../core/theme/preferences.service';
import { DataGrid, GridCell } from '../../shared/data-grid/data-grid';
import type { GridColumn } from '../../shared/data-grid/data-grid.types';
import { Badge } from '../../shared/ui/chips';
import { Icon } from '../../shared/ui/icon/icon';
import { Page } from '../../shared/ui/page';
import { MkRadioGroup } from '../../shared/ui/radio';
import { MkSelect } from '../../shared/ui/select';
import { Skeleton } from '../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../shared/ui/state-switcher';
import { brokenRules, effectiveAccess, effectiveLimits, inForce, splitPermission, type EffectiveAccess, type LimitSource, type PermissionSource } from './access-rules';
import { limitValue } from './limit-text';
import { actionLabel, joinNames, moduleLabel, permissionLabel, permissionModule } from './permission-labels';

type Show = 'granted' | 'denied' | 'all';

/** One permission row of the table. */
interface PermissionRow {
  id: string;
  key: string;
  screen: string;
  action: string;
  module: string;
  state: 'granted' | 'denied' | 'none';
  why: string;
  source: PermissionSource;
}

/**
 * A member's effective access (ADR 0012 §2, §6, §9, §12): what they can do and why — each permission
 * with the roles that allow or deny it (an explicit deny wins; an account owner holds everything) —
 * their limits with the role each comes from, sensitive permissions, duty conflicts and the device
 * restriction. Computed with the same rules as the server (features/access/access-rules.ts).
 */
@Component({
  selector: 'mk-effective-access-page',
  imports: [RouterLink, TranslatePipe, NamePipe, Page, DataGrid, GridCell, Badge, Icon, MkRadioGroup, MkSelect, Skeleton, StateSwitcher, StateTemplate],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'access.effective.title' | t" [subtitle]="member() ? ('access.effective.hint' | t: { name: member()!.displayName }) : null" width="wide">
      <mk-state-switcher [state]="state()" [errorMessage]="loadError()" (retry)="load()">
        <ng-template mkState="loading">
          <div class="stack"><mk-skeleton height="160px" radius="18px" /><mk-skeleton height="360px" radius="18px" /></div>
        </ng-template>
        <ng-template mkState="content">
          @if (member(); as m) {
            <div class="stack">
              @if (!canReadRoles()) {
                <p class="note" role="note"><mk-icon name="info-circle" [size]="18" />{{ 'access.effective.noRoleAccess' | t }}</p>
              }
              @if (access(); as a) {
                @if (a.owner) {
                  <p class="owner-note" role="note"><mk-icon name="verified" [size]="18" />{{ 'access.effective.owner' | t }}</p>
                }
                <section class="summary mk-card mk-enter-item" style="--mk-i: 0" data-testid="effective-summary">
                  <div class="block">
                    <h2 class="block-title">{{ 'access.effective.roles' | t }}</h2>
                    @if (a.rolesInForce.length || a.rolesOff.length) {
                      <div class="chips">
                        @for (role of a.rolesInForce; track role.id) {
                          <a class="role-chip" [routerLink]="['/settings/roles', role.id]" dir="auto">{{ role | mkName }}</a>
                        }
                        @for (role of a.rolesOff; track role.id) {
                          <span class="role-chip off" dir="auto" [attr.title]="'access.roles.inForceOff' | t">{{ role | mkName }} · {{ 'access.effective.rolesOff' | t }}</span>
                        }
                      </div>
                    } @else {
                      <p class="mk-muted">{{ 'access.effective.noRoles' | t }}</p>
                    }
                    <p class="counts">
                      <span>{{ 'access.effective.granted' | t: { count: a.granted.size } }}</span>
                      @if (a.denied.size) {
                        <span class="denied-count">{{ 'access.effective.deniedCount' | t: { count: a.denied.size } }}</span>
                      }
                    </p>
                  </div>
                  <div class="block">
                    <h2 class="block-title">{{ 'access.effective.limits' | t }}</h2>
                    <dl class="limits">
                      @for (limit of limits(); track limit.kind) {
                        <dt>{{ 'access.limits.kinds.' + limit.kind | t }}</dt>
                        <dd>
                          <bdi class="mk-num">{{ limitText(limit) }}</bdi>
                          <span class="mk-body-s mk-muted">{{ limitWhy(limit) }}</span>
                        </dd>
                      }
                    </dl>
                  </div>
                  <div class="block">
                    <h2 class="block-title">{{ 'access.effective.sensitive' | t }}</h2>
                    @if (sensitive().length) {
                      <ul class="plain">
                        @for (item of sensitive(); track item) {
                          <li dir="auto">{{ item }}</li>
                        }
                      </ul>
                    } @else {
                      <p class="mk-muted">{{ 'access.effective.noSensitive' | t }}</p>
                    }
                    <h2 class="block-title">{{ 'access.effective.device' | t }}</h2>
                    <p><mk-icon [name]="deviceRequired() ? 'laptop' : 'globe'" [size]="16" /> {{ (deviceRequired() ? 'access.effective.deviceRequired' : 'access.effective.deviceFree') | t }}</p>
                  </div>
                  <div class="block">
                    <h2 class="block-title">{{ 'access.effective.conflicts' | t }}</h2>
                    @if (conflicts().length) {
                      <ul class="plain conflicts" data-testid="effective-conflicts">
                        @for (rule of conflicts(); track rule.id) {
                          <li>
                            <mk-icon name="shield-alert" [size]="16" />
                            <span><span dir="auto">{{ rule | mkName }}</span><br /><span class="mk-body-s">{{ label(rule.permissionA) }} × {{ label(rule.permissionB) }}</span></span>
                          </li>
                        }
                      </ul>
                    } @else {
                      <p class="mk-muted">{{ 'access.effective.noConflicts' | t }}</p>
                    }
                    <div class="links">
                      @if (session.can('core.audit.view')) {
                        <a routerLink="/settings/audit" [queryParams]="{ entityId: m.userId }" class="link">{{ 'access.effective.changesLink' | t }}</a>
                        <a routerLink="/settings/audit" [queryParams]="{ userId: m.userId }" class="link">{{ 'access.effective.actionsLink' | t }}</a>
                      }
                      @if (session.can('identity.accessReview.view')) {
                        <a routerLink="/settings/access-review" [queryParams]="{ user: m.userId }" class="link">{{ 'access.effective.reviewLink' | t }}</a>
                      }
                    </div>
                  </div>
                </section>

                <mk-data-grid
                  class="mk-enter-item"
                  style="--mk-i: 1"
                  gridId="access.effective"
                  [rows]="rows()"
                  [columns]="columns"
                  [clickable]="false"
                  [savedFilters]="null"
                  [emptyTitle]="'access.effective.empty' | t"
                  [initialState]="{ groupBy: 'module' }"
                >
                  <div mkGridActions class="grid-actions">
                    <mk-radio-group appearance="segmented" inputId="effective-show" [value]="show()" (valueChange)="show.set($any($event))" [options]="showOptions()" [ariaLabel]="'access.effective.show' | t" />
                    <mk-select class="module-filter" inputId="effective-module" [options]="moduleOptions()" [value]="module()" (valueChange)="module.set($any($event))" [ariaLabel]="'access.effective.filterModule' | t" />
                  </div>
                  <ng-template mkCell="state" let-row>
                    @switch (row.state) {
                      @case ('granted') {
                        <mk-badge tone="success"><mk-icon name="check" [size]="12" />{{ 'common.yes' | t }}</mk-badge>
                      }
                      @case ('denied') {
                        <mk-badge tone="danger"><mk-icon name="ban" [size]="12" />{{ 'access.effective.showDenied' | t }}</mk-badge>
                      }
                      @default {
                        <span class="mk-muted">{{ 'common.no' | t }}</span>
                      }
                    }
                  </ng-template>
                </mk-data-grid>
              }
            </div>
          }
        </ng-template>
      </mk-state-switcher>
    </mk-page>
  `,
  styles: `
    .stack { display: grid; gap: 16px; grid-template-columns: minmax(0, 1fr); }
    .note, .owner-note { display: flex; align-items: center; gap: 8px; margin: 0; padding: 10px 14px; border-radius: var(--mk-card-radius); font: var(--mk-body-m); }
    .note { background: var(--mk-surface-container); color: var(--mk-on-surface-variant); }
    .owner-note { background: var(--mk-info); color: var(--mk-on-info); }
    .summary { display: grid; gap: 20px; padding: 20px; grid-template-columns: repeat(auto-fit, minmax(min(240px, 100%), 1fr)); }
    .block { display: grid; gap: 8px; align-content: start; }
    .block p { margin: 0; }
    .block-title { margin: 0; font: var(--mk-title-s); color: var(--mk-on-surface-variant); }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .role-chip { display: inline-flex; align-items: center; min-block-size: 32px; padding: 4px 12px; border-radius: 999px; background: var(--mk-secondary-container); color: var(--mk-on-secondary-container); font: var(--mk-label-l); text-decoration: none; }
    .role-chip.off { background: var(--mk-surface-container); color: var(--mk-on-surface-variant); }
    .counts { display: flex; gap: 10px; flex-wrap: wrap; font: var(--mk-label-l); }
    .denied-count { color: var(--mk-error); }
    .limits { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 6px 12px; margin: 0; }
    .limits dt { font: var(--mk-label-l); color: var(--mk-on-surface-variant); }
    .limits dd { margin: 0; display: grid; }
    .plain { margin: 0; padding: 0; list-style: none; display: grid; gap: 4px; }
    .conflicts li { display: flex; gap: 8px; align-items: flex-start; color: var(--mk-on-attention); background: var(--mk-attention); border-radius: 10px; padding: 8px 10px; }
    .links { display: flex; flex-wrap: wrap; gap: 6px 14px; margin-block-start: 4px; }
    .link { color: var(--mk-primary); font: var(--mk-label-l); text-decoration: underline; text-underline-offset: 3px; }
    .grid-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .module-filter { min-inline-size: 180px; }
  `,
})
export class EffectiveAccessPage implements OnInit {
  private readonly users = inject(UsersApi);
  private readonly rolesApi = inject(RolesApi);
  private readonly api = inject(AccessApi);
  private readonly errors = inject(ErrorMessages);
  private readonly i18n = inject(I18n);
  private readonly prefs = inject(PreferencesService);
  protected readonly session = inject(SessionService);

  readonly id = input.required<string>();

  protected readonly member = signal<MemberDto | null>(null);
  protected readonly roles = signal<RoleDto[]>([]);
  protected readonly catalog = signal<PermissionCatalogDto | null>(null);
  protected readonly rules = signal<ConflictRuleDto[]>([]);
  protected readonly loadError = signal<string | null>(null);
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.member() ? 'content' : 'loading'));
  protected readonly canReadRoles = computed(() => this.session.can('identity.roles.view'));
  protected readonly show = signal<Show>('granted');
  protected readonly module = signal<string | null>(null);

  private readonly memberRoles = computed(() => {
    const ids = new Set(this.member()?.roleIds ?? []);
    return this.roles().filter((r) => ids.has(r.id));
  });

  protected readonly access = computed<EffectiveAccess | null>(() => {
    const catalog = this.catalog();
    const member = this.member();
    if (!catalog || !member) return null;
    return effectiveAccess(catalog, this.memberRoles(), this.session.modules(), member.isOwner);
  });

  protected readonly limits = computed<LimitSource[]>(() => effectiveLimits(this.memberRoles(), this.session.modules(), this.member()?.isOwner ?? false));

  protected readonly conflicts = computed(() => {
    const access = this.access();
    if (!access || access.owner) return [];
    return brokenRules(this.rules(), access.granted);
  });

  protected readonly sensitive = computed(() => {
    const access = this.access();
    const catalog = this.catalog();
    if (!access || !catalog) return [];
    return catalog.sensitive.filter((s) => access.granted.has(s.key)).map((s) => this.i18n.name(s));
  });

  protected readonly deviceRequired = computed(() => {
    const member = this.member();
    if (!member || member.isOwner) return false;
    if (member.requiresTrustedDevice !== null && member.requiresTrustedDevice !== undefined) return member.requiresTrustedDevice;
    return this.memberRoles().some((r) => r.requiresTrustedDevice && inForce(r, this.session.modules()));
  });

  protected readonly showOptions = computed(() => [
    { value: 'granted' as const, label: this.i18n.t('access.effective.showGranted') },
    { value: 'denied' as const, label: this.i18n.t('access.effective.showDenied') },
    { value: 'all' as const, label: this.i18n.t('access.effective.showAll') },
  ]);

  protected readonly moduleOptions = computed(() => {
    const modules = [...new Set(this.catalog()?.resources.map((r) => r.moduleKey) ?? [])];
    return [{ value: null, label: this.i18n.t('access.effective.allModules') }, ...modules.map((m) => ({ value: m, label: moduleLabel(this.i18n, m) }))];
  });

  private readonly allRows = computed<PermissionRow[]>(() => {
    const access = this.access();
    const catalog = this.catalog();
    if (!access || !catalog) return [];
    const rows: PermissionRow[] = [];
    for (const source of access.sources.values()) {
      const state = source.granted ? 'granted' : source.deniedBy.length ? 'denied' : 'none';
      const { resource, action } = splitPermission(source.key);
      const screen = catalog.resources.find((r) => r.key === resource);
      const sensitive = catalog.sensitive.find((s) => s.key === source.key);
      const module = permissionModule(catalog, source.key) ?? '';
      rows.push({
        id: source.key,
        key: source.key,
        screen: sensitive ? this.i18n.name(sensitive) : screen ? this.i18n.name(screen) : resource,
        action: sensitive ? this.i18n.t('roles.sensitive') : actionLabel(this.i18n, action),
        module,
        state,
        why: this.why(source),
        source,
      });
    }
    return rows;
  });

  protected readonly rows = computed(() => {
    const show = this.show();
    const module = this.module();
    return this.allRows().filter((r) => (show === 'all' || r.state === show) && (!module || r.module === module));
  });

  protected readonly columns: GridColumn<PermissionRow>[] = [
    { field: 'screen', headerKey: 'access.effective.screen', mobile: 'title', filter: 'text' },
    { field: 'action', headerKey: 'roles.permissions', mobile: 'subtitle', width: '160px' },
    { field: 'module', headerKey: 'access.review.module', value: (r) => moduleLabel(this.i18n, r.module), mobile: 'none', groupable: true, width: '180px' },
    { field: 'state', headerKey: 'common.status', mobile: 'status', width: '130px', value: (r) => r.state },
    { field: 'why', headerKey: 'access.effective.why', mobile: 'meta', sortable: false },
  ];

  async ngOnInit(): Promise<void> {
    await this.load();
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    try {
      const canRoles = this.canReadRoles();
      const [member, roles, catalog, rules] = await Promise.all([
        this.users.member(this.id()),
        canRoles ? this.rolesApi.list() : Promise.resolve([] as RoleDto[]),
        canRoles ? this.rolesApi.catalog() : Promise.resolve(null),
        canRoles ? this.api.conflictRules().catch(() => [] as ConflictRuleDto[]) : Promise.resolve([] as ConflictRuleDto[]),
      ]);
      this.roles.set(roles);
      this.catalog.set(catalog);
      this.rules.set(rules);
      this.member.set(member);
    } catch (error) {
      this.loadError.set(this.errors.describe(error));
    }
  }

  protected label(key: string): string {
    return permissionLabel(this.i18n, this.catalog(), key);
  }

  private why(source: PermissionSource): string {
    if (source.viaOwnership) return this.i18n.t('access.effective.viaOwnership');
    const names = (roles: RoleDto[]) => joinNames(this.i18n, roles.map((r) => this.i18n.name(r)));
    if (source.deniedBy.length) return this.i18n.t('access.effective.deniedBy', { roles: names(source.deniedBy) });
    if (source.ownerOnly) return this.i18n.t('access.effective.ownerOnly');
    if (source.allowedBy.length) return this.i18n.t('access.effective.allowedBy', { roles: names(source.allowedBy) });
    return this.i18n.t('access.effective.notGranted');
  }

  protected limitText(limit: LimitSource): string {
    return limitValue(this.i18n, limit.kind, limit.amount, this.prefs.digitStyle());
  }

  protected limitWhy(limit: LimitSource): string {
    switch (limit.reason) {
      case 'owner':
        return this.i18n.t('access.effective.limitOwner');
      case 'grantsAll':
        return this.i18n.t('access.effective.limitGrantsAll', { role: this.i18n.name(limit.role) });
      case 'role':
        return this.i18n.t('access.effective.limitFrom', { role: this.i18n.name(limit.role) });
      default:
        return this.i18n.t('access.effective.limitNone');
    }
  }
}
