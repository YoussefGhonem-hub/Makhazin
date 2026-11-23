import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { FormBuilder, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { OrganizationApi, RolesApi, UsersApi } from '../../../core/api/api';
import type { BranchDto, MemberDto, RoleDto } from '../../../core/api/api-types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { DatePipe, DigitsPipe, NamePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { Field } from '../../../shared/ui/form/field';
import { FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../../shared/ui/state-switcher';
import { SubmitButton, SubmitStatus } from '../../../shared/ui/submit-button';
import { MkSelect } from '../../../shared/ui/select';
import { MkCheckbox } from '../../../shared/ui/checkbox';
import { MkSwitch } from '../../../shared/ui/switch';

/** One member (P2): their roles, their data scope (branches, own customers only), and access on or off. */
@Component({
  selector: 'mk-member-page',
  imports: [
    FormsModule,
    ReactiveFormsModule,
    MkCheckbox,
    MkSelect,
    MkSwitch,
    TranslatePipe,
    DatePipe,
    DigitsPipe,
    NamePipe,
    Page,
    FormSection,
    Field,
    Badge,
    Icon,
    Skeleton,
    StateSwitcher,
    StateTemplate,
    SubmitButton,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './member.page.html',
  styleUrl: './member.page.scss',
})
export class MemberPage implements OnInit {
  private readonly users = inject(UsersApi);
  private readonly rolesApi = inject(RolesApi);
  private readonly org = inject(OrganizationApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly i18n = inject(I18n);
  protected readonly session = inject(SessionService);
  private readonly fb = inject(FormBuilder).nonNullable;

  readonly id = input.required<string>();

  protected readonly member = signal<MemberDto | null>(null);
  protected readonly roles = signal<RoleDto[]>([]);
  protected readonly branches = signal<BranchDto[]>([]);
  protected readonly loadError = signal<string | null>(null);
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.member() ? 'content' : 'loading'));
  protected readonly canEdit = computed(() => this.session.can('identity.users.edit'));
  protected readonly isSelf = computed(() => this.member()?.userId === this.session.user()?.id);

  protected readonly selectedRoles = signal<Set<string>>(new Set());
  protected readonly rolesStatus = signal<SubmitStatus>('idle');
  protected readonly rolesDirty = computed(() => {
    const member = this.member();
    if (!member) return false;
    const now = this.selectedRoles();
    return now.size !== member.roleIds.length || member.roleIds.some((id) => !now.has(id));
  });

  protected readonly scope = this.fb.group({
    allBranches: [true],
    branchIds: [[] as string[]],
    ownCustomersOnly: [false],
  });
  protected readonly scopeStatus = signal<SubmitStatus>('idle');
  protected readonly scopeError = signal<string | null>(null);
  protected readonly accessBusy = signal(false);

  protected readonly branchOptions = computed(() => this.branches().map((b) => ({ value: b.id, label: this.i18n.name(b) })));

  constructor() {
    this.scope.controls.allBranches.valueChanges.subscribe((all) => {
      const ids = this.scope.controls.branchIds;
      ids.setValidators(all ? [] : [Validators.required]);
      ids.updateValueAndValidity({ emitEvent: false });
    });
  }

  ngOnInit(): void {
    void this.load();
    if (this.session.can('identity.roles.view')) void this.rolesApi.list().then((r) => this.roles.set(r)).catch(() => undefined);
    if (this.session.can('org.branches.view')) void this.org.branches().then((b) => this.branches.set(b)).catch(() => undefined);
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    try {
      this.apply(await this.users.member(this.id()));
    } catch (error) {
      this.loadError.set(this.errors.describe(error));
    }
  }

  private apply(member: MemberDto): void {
    this.member.set(member);
    this.selectedRoles.set(new Set(member.roleIds));
    this.scope.reset({ allBranches: member.scope.allBranches, branchIds: member.scope.branchIds, ownCustomersOnly: member.scope.ownCustomersOnly });
    if (!this.canEdit()) this.scope.disable();
  }

  protected toggleRole(id: string, on: boolean): void {
    this.selectedRoles.update((set) => {
      const next = new Set(set);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  protected async saveRoles(): Promise<void> {
    const member = this.member();
    if (!member) return;
    this.rolesStatus.set('loading');
    try {
      const roleIds = [...this.selectedRoles()];
      const result = await this.users.setRoles(member.userId, roleIds);
      this.rolesStatus.set('success');
      this.member.set({ ...member, roleIds });
      this.notify.success('users.rolesSaved');
      // Segregation of duties (SPEC §4.1): conflicting roles are allowed, recorded and shown.
      for (const conflict of result.warnings) {
        this.notify.info('users.dutyConflict', { rule: this.i18n.name(conflict) });
      }
      if (this.isSelf()) void this.session.reload();
      setTimeout(() => this.rolesStatus.set('idle'), 900);
    } catch (error) {
      this.rolesStatus.set('idle');
      this.notify.error(error);
    }
  }

  protected async saveScope(): Promise<void> {
    const member = this.member();
    this.scopeError.set(null);
    if (!member) return;
    if (this.scope.invalid) {
      this.scope.markAllAsTouched();
      return;
    }
    const v = this.scope.getRawValue();
    const body = { allBranches: v.allBranches, branchIds: v.allBranches ? [] : v.branchIds, ownCustomersOnly: v.ownCustomersOnly };
    this.scopeStatus.set('loading');
    try {
      await this.users.setScope(member.userId, body);
      this.scopeStatus.set('success');
      this.member.set({ ...member, scope: body });
      this.scope.markAsPristine();
      this.notify.success('users.scopeSaved');
      setTimeout(() => this.scopeStatus.set('idle'), 900);
    } catch (error) {
      this.scopeStatus.set('idle');
      if (!applyServerErrors(this.scope, error)) this.scopeError.set(this.errors.describe(error));
    }
  }

  protected async toggleAccess(): Promise<void> {
    const member = this.member();
    if (!member) return;
    const disabling = member.isActive;
    const ok = await this.confirm.ask({
      titleKey: disabling ? 'users.disableTitle' : 'users.enableTitle',
      messageKey: disabling ? 'users.disableMessage' : 'users.enableMessage',
      params: { name: member.displayName },
      acceptKey: disabling ? 'users.disable' : 'users.enable',
      danger: disabling,
    });
    if (!ok) return;
    this.accessBusy.set(true);
    try {
      if (disabling) await this.users.disable(member.userId);
      else await this.users.enable(member.userId);
      this.member.set({ ...member, isActive: !disabling });
      this.notify.success(disabling ? 'users.disabledDone' : 'users.enabledDone');
    } catch (error) {
      this.notify.error(error);
    } finally {
      this.accessBusy.set(false);
    }
  }
}
