import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { FormBuilder, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { AccessApi } from '../../../core/api/api-access';
import type { DutyConflictDto } from '../../../core/api/api-access.types';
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
import { MkRadioGroup } from '../../../shared/ui/radio';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../../shared/ui/state-switcher';
import { SubmitButton, SubmitStatus } from '../../../shared/ui/submit-button';
import { MkSelect } from '../../../shared/ui/select';
import { MkCheckbox } from '../../../shared/ui/checkbox';
import { MkSwitch } from '../../../shared/ui/switch';
import { inForce } from '../../access/access-rules';
import { moduleLabel } from '../../access/permission-labels';

type DeviceChoice = 'follow' | 'required' | 'never';

/**
 * One member (P2, ADR 0012 §2–§3, §9, §12): their roles (several add up; package roles count only
 * while their module is on; only an owner gives the Account Owner role), the duty conflicts the roles
 * raise together, their data scope, the trusted-device restriction, access on or off, and links to
 * their effective access and their audit trail.
 */
@Component({
  selector: 'mk-member-page',
  imports: [
    FormsModule,
    ReactiveFormsModule,
    RouterLink,
    MkCheckbox,
    MkSelect,
    MkSwitch,
    MkRadioGroup,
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
  private readonly access = inject(AccessApi);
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
  /** Only an account owner gives or takes the Account Owner role, or changes an owner's roles. */
  protected readonly canManageOwners = computed(() => this.session.isOwner());

  protected readonly selectedRoles = signal<Set<string>>(new Set());
  protected readonly rolesStatus = signal<SubmitStatus>('idle');
  protected readonly warnings = signal<DutyConflictDto[]>([]);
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

  protected readonly device = signal<DeviceChoice>('follow');
  protected readonly deviceStatus = signal<SubmitStatus>('idle');
  protected readonly deviceDirty = computed(() => this.device() !== choiceOf(this.member()?.requiresTrustedDevice));
  protected readonly deviceOptions = computed(() => [
    { value: 'follow' as const, label: this.i18n.t('access.member.deviceFollow') },
    { value: 'required' as const, label: this.i18n.t('access.member.deviceRequired') },
    { value: 'never' as const, label: this.i18n.t('access.member.deviceNever') },
  ]);
  /** Whether the member is held to trusted devices now: their own setting, else any of their roles in force; never an owner. */
  protected readonly deviceNow = computed(() => {
    const member = this.member();
    if (!member || member.isOwner) return false;
    const choice = this.device();
    if (choice !== 'follow') return choice === 'required';
    const modules = this.session.modules();
    return this.roles().some((r) => this.selectedRoles().has(r.id) && r.requiresTrustedDevice && inForce(r, modules));
  });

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
    this.device.set(choiceOf(member.requiresTrustedDevice));
    this.scope.reset({ allBranches: member.scope.allBranches, branchIds: member.scope.branchIds, ownCustomersOnly: member.scope.ownCustomersOnly });
    if (!this.canEdit()) this.scope.disable();
  }

  protected moduleName(key: string | null | undefined): string {
    return moduleLabel(this.i18n, key);
  }

  protected roleInForce(role: RoleDto): boolean {
    return inForce(role, this.session.modules());
  }

  /** A role this user may not tick: the Account Owner role (or any role of an owner) for someone who is not an owner. */
  protected roleLocked(role: RoleDto): boolean {
    if (!this.canEdit()) return true;
    const member = this.member();
    if (!this.canManageOwners() && (role.isAccountOwner || member?.isOwner)) return true;
    return false;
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
      this.member.set({ ...member, roleIds: result.roleIds ?? roleIds });
      this.selectedRoles.set(new Set(result.roleIds ?? roleIds));
      // Segregation of duties (SPEC §4.1): conflicting roles are allowed, recorded and shown.
      this.warnings.set(result.warnings ?? []);
      if (result.warnings?.length) this.notify.info('access.roles.savedWithWarnings', { count: result.warnings.length });
      else this.notify.success('users.rolesSaved');
      if (this.isSelf()) void this.session.reload();
      setTimeout(() => this.rolesStatus.set('idle'), 900);
    } catch (error) {
      this.rolesStatus.set('idle');
      this.notify.error(error);
    }
  }

  protected async saveDevice(): Promise<void> {
    const member = this.member();
    if (!member) return;
    this.deviceStatus.set('loading');
    try {
      const choice = this.device();
      const saved = await this.access.setDeviceRestriction(member.userId, choice === 'follow' ? null : choice === 'required');
      this.member.set({ ...member, requiresTrustedDevice: saved.requiresTrustedDevice ?? null });
      this.deviceStatus.set('success');
      this.notify.success('access.member.deviceSaved');
      setTimeout(() => this.deviceStatus.set('idle'), 900);
    } catch (error) {
      this.deviceStatus.set('idle');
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

function choiceOf(required: boolean | null | undefined): DeviceChoice {
  return required === true ? 'required' : required === false ? 'never' : 'follow';
}
