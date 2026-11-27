import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { FormBuilder, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { AccessApi } from '../../../core/api/api-access';
import { RolesApi } from '../../../core/api/api';
import { ApiError } from '../../../core/api/api-error';
import type { PermissionCatalogDto, RoleDto, SaveRoleRequest, SensitivePermissionDto } from '../../../core/api/api-types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { NamePipe, NumberPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { HasUnsavedChanges, warnBeforeUnload } from '../../../shared/forms/unsaved-changes';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { MkDialog } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { FormLayout, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkMenuButton, type MenuItem } from '../../../shared/ui/menu';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { Page } from '../../../shared/ui/page';
import { MkRadioGroup } from '../../../shared/ui/radio';
import { SaveBar } from '../../../shared/ui/save-bar';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../../shared/ui/state-switcher';
import { SubmitButton, SubmitStatus } from '../../../shared/ui/submit-button';
import { MkSwitch } from '../../../shared/ui/switch';
import { dirtyCounter } from '../../../shared/util/loadable';
import { LIMIT_KINDS, LimitSetting, catalogKeys, limitProblem, limitRows, limitSetting, ownerOnlyKeys } from '../../access/access-rules';
import { moduleLabel, sensitiveHelpKey } from '../../access/permission-labels';
import { setChanges } from './matrix-rules';
import { PermissionMatrix } from './permission-matrix';

type LimitMode = LimitSetting['mode'];

/**
 * The role editor (P2, ADR 0012 §1–§6, §11, §12): names, 2FA and the trusted-device requirement, the
 * role's limits (discount %, approval and cash payout in the base currency: not set, unlimited or an
 * amount), the permission matrix with explicit denies, and the sensitive permissions with what each
 * one hides or allows. Predefined roles can be reset to today's defaults; any role can be copied into
 * a new custom role. The Account Owner holds everything (owner-only permissions included, denies never
 * apply); the General Manager holds everything but the owner-only permissions (its denies apply).
 */
@Component({
  selector: 'mk-role-editor-page',
  imports: [
    FormsModule,
    ReactiveFormsModule,
    RouterLink,
    MkInput,
    MkNumberInput,
    MkSwitch,
    MkRadioGroup,
    MkButton,
    MkMenuButton,
    MkDialog,
    TranslatePipe,
    NamePipe,
    NumberPipe,
    Page,
    FormLayout,
    FormSection,
    Field,
    SaveBar,
    SubmitButton,
    Badge,
    Icon,
    Skeleton,
    StateSwitcher,
    StateTemplate,
    PermissionMatrix,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './role-editor.page.html',
  styleUrl: './role-editor.page.scss',
})
export class RoleEditorPage implements OnInit, HasUnsavedChanges {
  private readonly api = inject(RolesApi);
  private readonly access = inject(AccessApi);
  private readonly router = inject(Router);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  protected readonly i18n = inject(I18n);
  protected readonly session = inject(SessionService);
  private readonly fb = inject(FormBuilder).nonNullable;

  readonly id = input<string | null>(null);

  protected readonly isNew = computed(() => !this.id() || this.id() === 'new');
  protected readonly role = signal<RoleDto | null>(null);
  protected readonly catalog = signal<PermissionCatalogDto | null>(null);
  protected readonly defaults = signal<ReadonlySet<string> | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly conflict = signal(false);
  protected readonly state = computed<ViewState>(() =>
    this.loadError() ? 'error' : this.catalog() && (this.isNew() || this.role()) ? 'content' : 'loading',
  );
  protected readonly isOwnerRole = computed(() => this.role()?.isAccountOwner ?? false);
  protected readonly grantsAll = computed(() => (this.role()?.grantsAll ?? false) || this.isOwnerRole());
  protected readonly canEdit = computed(() => this.session.can(this.isNew() ? 'identity.roles.create' : 'identity.roles.edit'));
  protected readonly readOnlyMatrix = computed(() => this.grantsAll() || !this.canEdit());
  /** Denies never reach the Account Owner; anyone else's role may carry them. */
  protected readonly denyReadOnly = computed(() => this.isOwnerRole() || !this.canEdit());

  protected readonly form = this.fb.group({
    nameAr: ['', [Validators.required, Validators.maxLength(100)]],
    nameEn: ['', [Validators.required, Validators.maxLength(100)]],
    descriptionAr: [''],
    descriptionEn: [''],
    requiresTwoFactor: [false],
    requiresTrustedDevice: [false],
    discountMode: this.fb.control<LimitMode>('unset'),
    discountAmount: this.fb.control<number | null>(null),
    approvalMode: this.fb.control<LimitMode>('unset'),
    approvalAmount: this.fb.control<number | null>(null),
    cashPayoutMode: this.fb.control<LimitMode>('unset'),
    cashPayoutAmount: this.fb.control<number | null>(null),
  });
  protected readonly dirty = dirtyCounter(this.form);
  protected readonly permissions = signal<Set<string>>(new Set());
  protected readonly denies = signal<Set<string>>(new Set());
  private savedPermissions = new Set<string>();
  private savedDenies = new Set<string>();
  protected readonly matrixChanges = computed(() => setChanges(this.savedPermissions, this.permissions()) + setChanges(this.savedDenies, this.denies()));
  protected readonly changes = computed(() => this.dirty.count() + this.matrixChanges());
  protected readonly mode = signal<'allow' | 'deny'>('allow');

  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly failures = signal(0);
  protected readonly saveError = signal<string | null>(null);

  /** Copy into a new custom role. */
  protected readonly copying = signal(false);
  protected readonly copyStatus = signal<SubmitStatus>('idle');
  protected readonly copyError = signal<string | null>(null);
  protected readonly copyForm = this.fb.group({
    nameAr: ['', [Validators.required, Validators.maxLength(100)]],
    nameEn: ['', [Validators.required, Validators.maxLength(100)]],
  });

  /** Everything in the catalog, for the read-only matrix of a role that holds everything. */
  private readonly allKeys = computed(() => {
    const catalog = this.catalog();
    if (!catalog) return new Set<string>();
    const ownerOnly = ownerOnlyKeys(catalog);
    return new Set(catalogKeys(catalog).filter((k) => this.isOwnerRole() || !ownerOnly.has(k)));
  });
  protected readonly shown = computed(() => (this.grantsAll() ? this.allKeys() : this.permissions()));
  protected readonly grantedCount = computed(() => [...this.shown()].filter((k) => this.isOwnerRole() || !this.denies().has(k)).length);
  protected readonly limitKinds = computed(() => (this.catalog()?.limitKinds?.length ? this.catalog()!.limitKinds! : [...LIMIT_KINDS]).filter((k) => (LIMIT_KINDS as readonly string[]).includes(k)));

  /** The sensitive permissions split into "what they can see" (read-only ones) and "what they may override". */
  protected readonly sensitiveGroups = computed(() => {
    const list = this.catalog()?.sensitive ?? [];
    return [
      { key: 'see', titleKey: 'access.roles.sensitiveSee', hintKey: 'access.roles.sensitiveSeeHint', items: list.filter((s) => s.readOnly) },
      { key: 'override', titleKey: 'access.roles.sensitiveOverride', hintKey: 'access.roles.sensitiveOverrideHint', items: list.filter((s) => !s.readOnly) },
    ].filter((g) => g.items.length > 0);
  });

  /** Today's defaults the role does not hold (removed earlier, or held back by a deny). */
  protected readonly missingDefaults = computed(() => {
    const defaults = this.defaults();
    if (!defaults || this.grantsAll()) return 0;
    const allows = this.permissions();
    return [...defaults].filter((k) => !allows.has(k)).length;
  });
  protected readonly extraGrants = computed(() => {
    const defaults = this.defaults();
    if (!defaults || this.grantsAll()) return 0;
    return [...this.permissions()].filter((k) => !defaults.has(k)).length;
  });

  protected readonly modeOptions = computed(() => [
    { value: 'allow' as const, label: this.i18n.t('access.roles.modeAllow'), icon: 'check' as const },
    { value: 'deny' as const, label: this.i18n.t('access.roles.modeDeny'), icon: 'ban' as const },
  ]);
  protected readonly limitModeOptions = computed(() => [
    { value: 'unset' as const, label: this.i18n.t('access.limits.unset') },
    { value: 'unlimited' as const, label: this.i18n.t('access.limits.unlimited') },
    { value: 'amount' as const, label: this.i18n.t('access.limits.upTo') },
  ]);

  protected readonly menu = computed<MenuItem[]>(() => {
    const role = this.role();
    if (!role) return [];
    const items: MenuItem[] = [];
    if (this.session.can('identity.roles.create')) items.push({ label: this.i18n.t('access.roles.copy'), icon: 'copy', command: () => this.openCopy() });
    if (role.isSystem && role.key && !role.grantsAll && !role.isAccountOwner && this.canEdit()) {
      items.push({ label: this.i18n.t('access.roles.resetDefaults'), icon: 'restore', command: () => void this.resetDefaults() });
    }
    if (this.session.can('identity.accessReview.view')) {
      items.push({ label: this.i18n.t('access.roles.whoHolds'), icon: 'shield-check', command: () => void this.router.navigate(['/settings/access-review'], { queryParams: { role: role.id } }) });
    }
    if (!role.isSystem && this.canEdit()) {
      items.push({ separator: true }, { label: this.i18n.t('common.delete'), icon: 'trash', danger: true, command: () => void this.remove() });
    }
    return items;
  });

  constructor() {
    warnBeforeUnload(() => this.hasUnsavedChanges());
  }

  hasUnsavedChanges(): boolean {
    return this.canEdit() && this.status() !== 'success' && this.changes() > 0;
  }

  async ngOnInit(): Promise<void> {
    await this.load();
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    this.conflict.set(false);
    try {
      const [catalog, role] = await Promise.all([this.api.catalog(), this.isNew() ? Promise.resolve(null) : this.api.role(this.id()!)]);
      this.catalog.set(catalog);
      if (role) this.apply(role);
      else this.dirty.markPristine();
      if (!this.canEdit()) this.form.disable({ emitEvent: false });
      if (role) void this.loadDefaults(role);
    } catch (error) {
      this.loadError.set(this.errors.describe(error));
    }
  }

  /** Today's default grants of a predefined role (the dots in the matrix); unknown for other roles. */
  private async loadDefaults(role: RoleDto): Promise<void> {
    if (!role.isSystem || !role.key || role.grantsAll || role.isAccountOwner) {
      this.defaults.set(null);
      return;
    }
    try {
      const defaults = await this.access.roleDefaults(role.id);
      this.defaults.set(defaults.isPredefined ? new Set(defaults.permissions) : null);
    } catch {
      this.defaults.set(null);
    }
  }

  private apply(role: RoleDto): void {
    this.role.set(role);
    const limit = (kind: string) => limitSetting(role.limits ?? (role.maxDiscountPercent !== null && kind === 'discount' ? [{ kind, amount: role.maxDiscountPercent }] : []), kind);
    const discount = limit('discount');
    const approval = limit('approval');
    const cash = limit('cashPayout');
    this.form.reset({
      nameAr: role.nameAr,
      nameEn: role.nameEn,
      descriptionAr: role.descriptionAr ?? '',
      descriptionEn: role.descriptionEn ?? '',
      requiresTwoFactor: role.requiresTwoFactor,
      requiresTrustedDevice: role.requiresTrustedDevice ?? false,
      discountMode: discount.mode,
      discountAmount: discount.mode === 'amount' ? discount.amount : null,
      approvalMode: approval.mode,
      approvalAmount: approval.mode === 'amount' ? approval.amount : null,
      cashPayoutMode: cash.mode,
      cashPayoutAmount: cash.mode === 'amount' ? cash.amount : null,
    });
    if (role.grantsAll || role.isAccountOwner) this.form.controls.requiresTwoFactor.disable({ emitEvent: false });
    this.savedPermissions = new Set(role.permissions);
    this.savedDenies = new Set(role.denies ?? []);
    this.permissions.set(new Set(role.permissions));
    this.denies.set(new Set(role.denies ?? []));
    this.dirty.markPristine();
  }

  protected limitMode(kind: string): LimitMode {
    return (this.form.get(`${kind}Mode`)?.value ?? 'unset') as LimitMode;
  }

  protected limitAmountControl(kind: string) {
    return this.form.get(`${kind}Amount`)!;
  }

  protected setPermissions(next: Set<string>): void {
    this.permissions.set(next);
  }

  protected setDenies(next: Set<string>): void {
    this.denies.set(next);
  }

  protected toggleSensitive(item: SensitivePermissionDto, on: boolean): void {
    const next = new Set(this.permissions());
    if (on) next.add(item.key);
    else next.delete(item.key);
    this.permissions.set(next);
  }

  protected toggleSensitiveDeny(item: SensitivePermissionDto): void {
    const denies = new Set(this.denies());
    if (denies.has(item.key)) {
      denies.delete(item.key);
    } else {
      denies.add(item.key);
      if (this.permissions().has(item.key)) {
        const allows = new Set(this.permissions());
        allows.delete(item.key);
        this.permissions.set(allows);
      }
    }
    this.denies.set(denies);
  }

  protected sensitiveHelp(item: SensitivePermissionDto): string | null {
    const key = sensitiveHelpKey(item.key);
    return this.i18n.has(key) ? this.i18n.t(key) : null;
  }

  protected moduleName(key: string | null | undefined): string {
    return moduleLabel(this.i18n, key);
  }

  protected discard(): void {
    const role = this.role();
    if (role) this.apply(role);
    else void this.router.navigateByUrl('/settings/roles');
    this.saveError.set(null);
  }

  /** Puts the limit problems on their amount fields; true when there are none. */
  private checkLimits(): boolean {
    let ok = true;
    for (const kind of this.limitKinds()) {
      const mode = this.limitMode(kind);
      const control = this.limitAmountControl(kind);
      const problem = limitProblem(kind, { mode, amount: control.value } as LimitSetting);
      if (problem) {
        control.setErrors({ server: problem });
        control.markAsTouched();
        ok = false;
      }
    }
    return ok;
  }

  private request(): SaveRoleRequest {
    const v = this.form.getRawValue();
    const settings: Record<string, LimitSetting> = {};
    for (const kind of this.limitKinds()) {
      const mode = this.limitMode(kind);
      settings[kind] = mode === 'amount' ? { mode, amount: this.limitAmountControl(kind).value } : ({ mode } as LimitSetting);
    }
    const limits = limitRows(settings);
    const discount = limits.find((l) => l.kind === 'discount');
    return {
      nameAr: v.nameAr.trim(),
      nameEn: v.nameEn.trim(),
      descriptionAr: v.descriptionAr.trim() || null,
      descriptionEn: v.descriptionEn.trim() || null,
      requiresTwoFactor: this.grantsAll() ? true : v.requiresTwoFactor,
      requiresTrustedDevice: v.requiresTrustedDevice,
      maxDiscountPercent: discount?.amount ?? null,
      permissions: this.grantsAll() ? [] : [...this.permissions()].sort(),
      denies: this.isOwnerRole() ? [] : [...this.denies()].sort(),
      limits,
      rowVersion: this.role()?.rowVersion ?? null,
    };
  }

  protected async save(): Promise<void> {
    this.saveError.set(null);
    const limitsOk = this.checkLimits();
    if (this.form.invalid || !limitsOk) {
      this.form.markAllAsTouched();
      this.failures.update((n) => n + 1);
      this.saveError.set(this.i18n.t('errors.VALIDATION_FAILED'));
      return;
    }
    this.status.set('loading');
    this.conflict.set(false);
    try {
      const body = this.request();
      const saved = this.isNew() ? await this.api.create(body) : await this.api.update(this.id()!, body);
      this.status.set('success');
      this.apply(saved);
      void this.session.reload();
      setTimeout(() => this.status.set('idle'), 900);
      if (saved.warnings?.length) this.notify.info('access.roles.savedWithWarnings', { count: saved.warnings.length });
      if (this.isNew()) {
        this.notify.success('roles.created');
        await this.router.navigate(['/settings/roles', saved.id], { replaceUrl: true });
      }
    } catch (error) {
      this.status.set('idle');
      this.failures.update((n) => n + 1);
      if (ApiError.from(error).code === 'CONCURRENCY_CONFLICT') this.conflict.set(true);
      if (!applyServerErrors(this.form, error)) this.saveError.set(this.errors.describe(error));
    }
  }

  protected async resetDefaults(): Promise<void> {
    const role = this.role();
    if (!role) return;
    const ok = await this.confirm.ask({ titleKey: 'access.roles.resetTitle', messageKey: 'access.roles.resetMessage', params: { name: this.i18n.name(role) }, acceptKey: 'access.roles.resetDefaults', danger: true });
    if (!ok) return;
    try {
      const saved = await this.access.resetRoleDefaults(role.id);
      this.apply(saved);
      void this.loadDefaults(saved);
      void this.session.reload();
      this.notify.success('access.roles.resetDone');
    } catch (error) {
      this.notify.error(error);
    }
  }

  protected openCopy(): void {
    const role = this.role();
    if (!role) return;
    this.copyForm.reset({
      nameAr: this.i18n.t('access.roles.copyNameAr', { name: role.nameAr }),
      nameEn: this.i18n.t('access.roles.copyNameEn', { name: role.nameEn }),
    });
    this.copyError.set(null);
    this.copyStatus.set('idle');
    this.copying.set(true);
  }

  protected async copy(): Promise<void> {
    const role = this.role();
    if (!role) return;
    if (this.copyForm.invalid) {
      this.copyForm.markAllAsTouched();
      return;
    }
    this.copyStatus.set('loading');
    this.copyError.set(null);
    try {
      const v = this.copyForm.getRawValue();
      const copy = await this.access.copyRole(role.id, { nameAr: v.nameAr.trim(), nameEn: v.nameEn.trim() });
      this.copyStatus.set('success');
      this.copying.set(false);
      this.notify.success('access.roles.copied', { name: this.i18n.name(copy) });
      await this.router.navigate(['/settings/roles', copy.id]);
    } catch (error) {
      this.copyStatus.set('idle');
      if (!applyServerErrors(this.copyForm, error)) this.copyError.set(this.errors.describe(error));
    }
  }

  protected async remove(): Promise<void> {
    const role = this.role();
    if (!role) return;
    const ok = await this.confirm.ask({ titleKey: 'roles.deleteTitle', messageKey: 'roles.deleteMessage', params: { name: this.i18n.name(role) }, acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.remove(role.id);
      this.notify.success('roles.deleted');
      this.status.set('success');
      await this.router.navigateByUrl('/settings/roles');
    } catch (error) {
      this.notify.error(error);
    }
  }
}
