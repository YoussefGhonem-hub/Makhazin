import { ChangeDetectionStrategy, Component, OnInit, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { RolesApi } from '../../../core/api/api';
import type { RoleDto } from '../../../core/api/api-types';
import { I18n } from '../../../core/i18n/i18n.service';
import { NamePipe, NumberPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { SessionService } from '../../../core/session/session.service';
import { PreferencesService } from '../../../core/theme/preferences.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { Badge } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { loadable } from '../../../shared/util/loadable';
import { inForce } from '../../access/access-rules';
import { roleLimitsText } from '../../access/limit-text';
import { moduleLabel } from '../../access/permission-labels';

/**
 * Settings → Roles and permissions (P2, ADR 0012): the 12 predefined roles, the Account Owner, package
 * roles of the modules that are on, external roles, and the tenant's own; with their limits.
 */
@Component({
  selector: 'mk-roles-page',
  imports: [RouterLink, TranslatePipe, NamePipe, NumberPipe, Page, DataGrid, GridCell, Badge, Icon, CanDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'nav.roles' | t" [subtitle]="'roles.hint' | t">
      <a mkActions *mkCan="'identity.roles.create'" class="mk-btn mk-btn--filled" routerLink="/settings/roles/new">
        <mk-icon name="plus" [size]="18" />{{ 'roles.new' | t }}
      </a>
      <mk-data-grid
        gridId="roles"
        [rows]="roles.value() ?? []"
        [columns]="columns"
        [loading]="roles.loading()"
        [error]="roles.error()"
        [emptyTitle]="'roles.empty' | t"
        (retry)="roles.load()"
        (rowClick)="open($event)"
      >
        <ng-template mkCell="name" let-row>
          <span class="role">
            <span dir="auto" class="role-name">{{ row | mkName }}</span>
            @if (row.isAccountOwner) {
              <mk-badge tone="info">{{ 'access.roles.accountOwner' | t }}</mk-badge>
            } @else if (row.grantsAll) {
              <mk-badge tone="info">{{ 'roles.allPermissions' | t }}</mk-badge>
            } @else if (row.isSystem) {
              <mk-badge>{{ 'roles.system' | t }}</mk-badge>
            }
            @if (row.moduleKey) {
              <mk-badge tone="attention" [attr.title]="moduleName(row.moduleKey)">{{ 'access.roles.packageShort' | t }}</mk-badge>
            }
            @if (row.isExternal) {
              <mk-badge tone="warning">{{ 'access.roles.externalShort' | t }}</mk-badge>
            }
            @if (row.requiresTrustedDevice) {
              <mk-icon name="laptop" [size]="16" class="device" [attr.aria-label]="'access.roles.trustedDevice' | t" role="img" />
            }
          </span>
        </ng-template>
        <ng-template mkCell="requiresTwoFactor" let-row>
          @if (row.requiresTwoFactor) {
            <mk-badge tone="success"><mk-icon name="lock" [size]="12" />{{ 'common.yes' | t }}</mk-badge>
          } @else {
            <span class="mk-muted">{{ 'common.no' | t }}</span>
          }
        </ng-template>
        <ng-template mkCell="permissions" let-row>
          @if (row.grantsAll || row.isAccountOwner) {
            <span class="mk-muted">{{ 'roles.everything' | t }}</span>
          } @else {
            <bdi dir="ltr" class="mk-num">{{ row.permissions.length | mkNumber }}</bdi>
            @if (row.denies?.length) {
              <span class="denied">· {{ 'access.roles.deniedCount' | t: { count: row.denies.length } }}</span>
            }
          }
        </ng-template>
      </mk-data-grid>
    </mk-page>
  `,
  styles: `
    .role { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .role-name { font-weight: 500; }
    .device { color: var(--mk-on-surface-variant); }
    .denied { color: var(--mk-error); font: var(--mk-body-s); margin-inline-start: 4px; }
  `,
})
export class RolesPage implements OnInit {
  private readonly api = inject(RolesApi);
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly prefs = inject(PreferencesService);
  private readonly session = inject(SessionService);

  protected readonly roles = loadable(() => this.api.list());

  protected readonly columns: GridColumn<RoleDto>[] = [
    { field: 'name', headerKey: 'roles.name', value: (r) => this.i18n.name(r), mobile: 'title', filter: 'text' },
    { field: 'description', headerKey: 'roles.description', value: (r) => (this.i18n.locale() === 'ar' ? r.descriptionAr : r.descriptionEn) ?? '', mobile: 'subtitle' },
    { field: 'permissions', headerKey: 'roles.permissionCount', value: (r) => r.permissions.length, type: 'number', width: '160px', mobile: 'none' },
    {
      field: 'limits',
      headerKey: 'access.roles.limits',
      value: (r) => (r.grantsAll || r.isAccountOwner ? this.i18n.t('access.common.unlimited') : roleLimitsText(this.i18n, r.limits, this.prefs.digitStyle())),
      mobile: 'none',
      sortable: false,
      hidden: false,
    },
    { field: 'memberCount', headerKey: 'roles.members', type: 'number', width: '120px', mobile: 'meta' },
    { field: 'requiresTwoFactor', headerKey: 'roles.requiresTwoFactorShort', width: '140px', mobile: 'meta' },
  ];

  ngOnInit(): void {
    void this.roles.load();
  }

  protected moduleName(key: string): string {
    const name = moduleLabel(this.i18n, key);
    return inForce({ moduleKey: key }, this.session.modules()) ? name : `${name} — ${this.i18n.t('access.roles.inForceOff')}`;
  }

  protected open(role: RoleDto): void {
    void this.router.navigate(['/settings/roles', role.id]);
  }
}
