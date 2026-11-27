import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { OrganizationApi, RolesApi, UsersApi } from '../../../core/api/api';
import type { BranchDto, InvitationDto, RoleDto } from '../../../core/api/api-types';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { NumberPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { listSource } from '../../../shared/data-grid/list-source';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { loadable } from '../../../shared/util/loadable';
import { InviteDialog } from './invite-dialog';
import { MK_TABS } from '../../../shared/ui/tabs';

type UsersTab = 'members' | 'invitations';

/** A row of the `identity.users` list (the list engine's fields; `id` is the user id). */
interface MemberRow {
  id: string;
  displayName: string;
  email: string;
  phone: string | null;
  isOwner: boolean;
  isActive: boolean;
  kind: string;
  joinedAt: string;
}

/**
 * Settings → Users (P2): members (on the list engine, P4: server search, filters, saved filters and
 * export), pending invitations, and invite.
 */
@Component({
  selector: 'mk-users-page',
  imports: [MK_TABS, TranslatePipe, NumberPipe, Page, DataGrid, GridCell, Badge, Icon, CanDirective, InviteDialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './users.page.html',
  styleUrl: './users.page.scss',
})
export class UsersPage implements OnInit {
  private readonly users = inject(UsersApi);
  private readonly rolesApi = inject(RolesApi);
  private readonly org = inject(OrganizationApi);
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  protected readonly session = inject(SessionService);

  readonly tab = input<UsersTab | null>(null);
  protected readonly current = signal<UsersTab>('members');

  protected readonly list = listSource<MemberRow>('identity.users', {
    columns: {
      displayName: { mobile: 'title' },
      email: { ltr: true, mobile: 'subtitle' },
      phone: { ltr: true, mobile: 'meta' },
      isOwner: { hidden: true },
      kind: { mobile: 'meta' },
      joinedAt: { width: '200px', mobile: 'none' },
      isActive: { width: '130px', mobile: 'status' },
    },
  });
  protected readonly invitations = loadable(() => this.users.invitations());
  protected readonly roles = signal<RoleDto[]>([]);
  protected readonly branches = signal<BranchDto[]>([]);
  protected readonly inviting = signal(false);

  protected readonly roleNames = computed(() => new Map(this.roles().map((r) => [r.id, this.i18n.name(r)])));

  protected readonly invitationColumns: GridColumn<InvitationDto>[] = [
    { field: 'email', headerKey: 'auth.email', ltr: true, mobile: 'title' },
    { field: 'displayName', headerKey: 'users.name', mobile: 'subtitle' },
    { field: 'roles', headerKey: 'users.roles', sortable: false, value: (i) => i.roleIds.map((id) => this.roleNames().get(id) ?? '').filter(Boolean).join('، '), mobile: 'meta' },
    { field: 'invitedByName', headerKey: 'users.invitedBy', mobile: 'meta' },
    { field: 'expiresAt', headerKey: 'users.expires', type: 'datetime', width: '180px', mobile: 'meta' },
    { field: 'actions', headerKey: 'common.actions', sortable: false, align: 'end', width: '200px', mobile: 'status' },
  ];

  constructor() {
    queueMicrotask(() => {
      const tab = this.tab();
      if (tab === 'members' || tab === 'invitations') this.current.set(tab);
    });
  }

  ngOnInit(): void {
    void this.list.load();
    void this.invitations.load();
    if (this.session.can('identity.roles.view')) {
      void this.rolesApi.list().then((r) => this.roles.set(r)).catch(() => undefined);
    }
    if (this.session.can('org.branches.view')) {
      void this.org.branches().then((b) => this.branches.set(b)).catch(() => undefined);
    }
  }

  protected select(tab: UsersTab): void {
    this.current.set(tab);
    void this.router.navigate([], { queryParams: { tab }, replaceUrl: true });
  }

  protected open(member: MemberRow): void {
    void this.router.navigate(['/settings/users', member.id]);
  }

  protected onInvited(invitation: InvitationDto): void {
    this.invitations.update((list) => [invitation, ...list.filter((i) => i.id !== invitation.id)]);
    this.notify.success('users.invite.sent', { email: invitation.email });
    // Segregation of duties (ADR 0012 §9): the invited roles may break a rule together; allowed, and said.
    for (const conflict of invitation.warnings ?? []) {
      this.notify.info('users.dutyConflict', { rule: this.i18n.name(conflict) });
    }
    this.select('invitations');
  }

  protected async resend(invitation: InvitationDto): Promise<void> {
    try {
      await this.users.resendInvitation(invitation.id);
      this.notify.success('users.invite.resent', { email: invitation.email });
      void this.invitations.load();
    } catch (error) {
      this.notify.error(error);
    }
  }

  protected async revoke(invitation: InvitationDto): Promise<void> {
    const ok = await this.confirm.ask({ titleKey: 'users.invite.revokeTitle', messageKey: 'users.invite.revokeMessage', params: { email: invitation.email }, acceptKey: 'users.invite.revoke', danger: true });
    if (!ok) return;
    try {
      await this.users.revokeInvitation(invitation.id);
      this.invitations.update((list) => list.filter((i) => i.id !== invitation.id));
      this.notify.success('users.invite.revoked');
    } catch (error) {
      this.notify.error(error);
    }
  }
}
