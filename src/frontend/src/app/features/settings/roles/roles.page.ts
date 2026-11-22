import { ChangeDetectionStrategy, Component, OnInit, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { RolesApi } from '../../../core/api/api';
import type { RoleDto } from '../../../core/api/api-types';
import { I18n } from '../../../core/i18n/i18n.service';
import { NamePipe, NumberPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { Badge } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { loadable } from '../../../shared/util/loadable';

/** Settings → Roles and permissions (P2): the predefined roles and the tenant's own. */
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
            @if (row.grantsAll) {
              <mk-badge tone="info">{{ 'roles.allPermissions' | t }}</mk-badge>
            } @else if (row.isSystem) {
              <mk-badge>{{ 'roles.system' | t }}</mk-badge>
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
          @if (row.grantsAll) {
            <span class="mk-muted">{{ 'roles.everything' | t }}</span>
          } @else {
            <bdi dir="ltr" class="mk-num">{{ row.permissions.length | mkNumber }}</bdi>
          }
        </ng-template>
      </mk-data-grid>
    </mk-page>
  `,
  styles: `.role { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; } .role-name { font-weight: 500; }`,
})
export class RolesPage implements OnInit {
  private readonly api = inject(RolesApi);
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);

  protected readonly roles = loadable(() => this.api.list());

  protected readonly columns: GridColumn<RoleDto>[] = [
    { field: 'name', headerKey: 'roles.name', value: (r) => this.i18n.name(r), mobile: 'title', filter: 'text' },
    { field: 'description', headerKey: 'roles.description', value: (r) => (this.i18n.locale() === 'ar' ? r.descriptionAr : r.descriptionEn) ?? '', mobile: 'subtitle' },
    { field: 'permissions', headerKey: 'roles.permissionCount', value: (r) => r.permissions.length, type: 'number', width: '140px', mobile: 'none' },
    { field: 'memberCount', headerKey: 'roles.members', type: 'number', width: '120px', mobile: 'meta' },
    { field: 'requiresTwoFactor', headerKey: 'roles.requiresTwoFactorShort', width: '140px', mobile: 'meta' },
  ];

  ngOnInit(): void {
    void this.roles.load();
  }

  protected open(role: RoleDto): void {
    void this.router.navigate(['/settings/roles', role.id]);
  }
}
