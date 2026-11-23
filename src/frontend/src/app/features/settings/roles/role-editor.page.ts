import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { FormBuilder, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { RolesApi } from '../../../core/api/api';
import type { PermissionCatalogDto, RoleDto, SaveRoleRequest } from '../../../core/api/api-types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { NamePipe, NumberPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { ConfirmService } from '../../../shared/ui/confirm';
import { Field } from '../../../shared/ui/form/field';
import { FormLayout, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { SaveBar } from '../../../shared/ui/save-bar';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../../shared/ui/state-switcher';
import { SubmitStatus } from '../../../shared/ui/submit-button';
import { dirtyCounter } from '../../../shared/util/loadable';
import { PermissionMatrix } from './permission-matrix';
import { MkInput } from '../../../shared/ui/input';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { MkSwitch } from '../../../shared/ui/switch';

/**
 * The role editor (P2): names, 2FA requirement, the discount limit, the permission matrix and the
 * sensitive permissions. The General Manager role holds every permission, including later modules,
 * and always requires 2FA; predefined roles cannot be deleted.
 */
@Component({
  selector: 'mk-role-editor-page',
  imports: [
    FormsModule,
    ReactiveFormsModule,
    MkInput,
    MkNumberInput,
    MkSwitch,
    TranslatePipe,
    NamePipe,
    NumberPipe,
    Page,
    FormLayout,
    FormSection,
    Field,
    SaveBar,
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
export class RoleEditorPage implements OnInit {
  private readonly api = inject(RolesApi);
  private readonly router = inject(Router);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);

  readonly id = input<string | null>(null);

  protected readonly isNew = computed(() => !this.id() || this.id() === 'new');
  protected readonly role = signal<RoleDto | null>(null);
  protected readonly catalog = signal<PermissionCatalogDto | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly state = computed<ViewState>(() =>
    this.loadError() ? 'error' : this.catalog() && (this.isNew() || this.role()) ? 'content' : 'loading',
  );
  protected readonly grantsAll = computed(() => this.role()?.grantsAll ?? false);
  protected readonly canEdit = computed(() => this.session.can(this.isNew() ? 'identity.roles.create' : 'identity.roles.edit'));
  protected readonly readOnlyMatrix = computed(() => this.grantsAll() || !this.canEdit());

  protected readonly form = inject(FormBuilder).nonNullable.group({
    nameAr: ['', [Validators.required, Validators.maxLength(100)]],
    nameEn: ['', [Validators.required, Validators.maxLength(100)]],
    descriptionAr: [''],
    descriptionEn: [''],
    requiresTwoFactor: [false],
    maxDiscountPercent: [null as number | null, [Validators.min(0), Validators.max(100)]],
  });
  protected readonly dirty = dirtyCounter(this.form);
  protected readonly permissions = signal<Set<string>>(new Set());
  private savedPermissions = new Set<string>();
  protected readonly permissionChanges = signal(0);
  protected readonly changes = computed(() => this.dirty.count() + this.permissionChanges());

  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly failures = signal(0);
  protected readonly saveError = signal<string | null>(null);

  /** Everything in the catalog, for the General Manager's read-only matrix. */
  protected readonly allKeys = computed(() => {
    const catalog = this.catalog();
    if (!catalog) return new Set<string>();
    return new Set([...catalog.resources.flatMap((r) => r.actions.map((a) => `${r.key}.${a.toLowerCase()}`)), ...catalog.sensitive.map((s) => s.key)]);
  });
  protected readonly shown = computed(() => (this.grantsAll() ? this.allKeys() : this.permissions()));
  protected readonly grantedCount = computed(() => this.shown().size);

  async ngOnInit(): Promise<void> {
    if (!this.canEdit()) this.form.disable();
    await this.load();
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    try {
      const [catalog, role] = await Promise.all([this.api.catalog(), this.isNew() ? Promise.resolve(null) : this.api.role(this.id()!)]);
      this.catalog.set(catalog);
      if (role) this.apply(role);
      else this.dirty.markPristine();
    } catch (error) {
      this.loadError.set(this.errors.describe(error));
    }
  }

  private apply(role: RoleDto): void {
    this.role.set(role);
    this.form.reset({
      nameAr: role.nameAr,
      nameEn: role.nameEn,
      descriptionAr: role.descriptionAr ?? '',
      descriptionEn: role.descriptionEn ?? '',
      requiresTwoFactor: role.requiresTwoFactor,
      maxDiscountPercent: role.maxDiscountPercent ?? null,
    });
    if (role.grantsAll) this.form.controls.requiresTwoFactor.disable();
    this.savedPermissions = new Set(role.permissions);
    this.permissions.set(new Set(role.permissions));
    this.permissionChanges.set(0);
    this.dirty.markPristine();
  }

  protected setPermissions(next: Set<string>): void {
    this.permissions.set(next);
    const changed = [...next].filter((k) => !this.savedPermissions.has(k)).length + [...this.savedPermissions].filter((k) => !next.has(k)).length;
    this.permissionChanges.set(changed);
  }

  protected toggleSensitive(key: string, on: boolean): void {
    const next = new Set(this.permissions());
    if (on) next.add(key);
    else next.delete(key);
    this.setPermissions(next);
  }

  protected discard(): void {
    const role = this.role();
    if (role) this.apply(role);
    else void this.router.navigateByUrl('/settings/roles');
    this.saveError.set(null);
  }

  protected async save(): Promise<void> {
    this.saveError.set(null);
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.failures.update((n) => n + 1);
      return;
    }
    const v = this.form.getRawValue();
    const body: SaveRoleRequest = {
      nameAr: v.nameAr.trim(),
      nameEn: v.nameEn.trim(),
      descriptionAr: v.descriptionAr.trim() || null,
      descriptionEn: v.descriptionEn.trim() || null,
      requiresTwoFactor: this.grantsAll() ? true : v.requiresTwoFactor,
      maxDiscountPercent: v.maxDiscountPercent ?? null,
      permissions: this.grantsAll() ? [] : [...this.permissions()],
      rowVersion: this.role()?.rowVersion ?? null,
    };
    this.status.set('loading');
    try {
      const saved = this.isNew() ? await this.api.create(body) : await this.api.update(this.id()!, body);
      this.status.set('success');
      this.apply(saved);
      void this.session.reload();
      setTimeout(() => this.status.set('idle'), 900);
      if (this.isNew()) {
        this.notify.success('roles.created');
        await this.router.navigate(['/settings/roles', saved.id], { replaceUrl: true });
      }
    } catch (error) {
      this.status.set('idle');
      this.failures.update((n) => n + 1);
      if (!applyServerErrors(this.form, error)) this.saveError.set(this.errors.describe(error));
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
      await this.router.navigateByUrl('/settings/roles');
    } catch (error) {
      this.notify.error(error);
    }
  }
}
