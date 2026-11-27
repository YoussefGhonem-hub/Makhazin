import { ChangeDetectionStrategy, Component, OnInit, WritableSignal, computed, inject, signal } from '@angular/core';
import { FormBuilder, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { AccessApi } from '../../core/api/api-access';
import type { CreatedStaffDto, PlatformStaffDto } from '../../core/api/api-access.types';
import { ErrorMessages, applyServerErrors } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, TranslatePipe } from '../../core/i18n/pipes';
import { SessionService } from '../../core/session/session.service';
import { DataGrid, GridCell } from '../../shared/data-grid/data-grid';
import type { GridColumn } from '../../shared/data-grid/data-grid.types';
import { MkButton } from '../../shared/ui/button';
import { MkCheckbox } from '../../shared/ui/checkbox';
import { Badge } from '../../shared/ui/chips';
import { MkDialog } from '../../shared/ui/dialog';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import { MkInput } from '../../shared/ui/input';
import { Page } from '../../shared/ui/page';
import { SubmitButton, SubmitStatus } from '../../shared/ui/submit-button';
import { joinNames } from './permission-labels';

/** The platform roles (`PlatformRoles.All`), in console order. */
export const PLATFORM_ROLES = ['admin', 'support', 'billing', 'partners'] as const;

interface StaffRow extends PlatformStaffDto {
  roleNames: string;
  self: boolean;
}

/**
 * Platform console → Staff (ADR 0012 §13, P1): Makhazin's own accounts and their platform roles
 * (administrator, support, finance and billing, partner manager). A new account gets a one-time
 * password and sets up two-step sign-in at its first sign-in; changing roles signs it out everywhere.
 * Platform administrators only (`/api/platform/staff`).
 */
@Component({
  selector: 'mk-platform-staff-page',
  imports: [FormsModule, ReactiveFormsModule, TranslatePipe, DatePipe, Page, DataGrid, GridCell, Badge, Icon, MkButton, MkCheckbox, MkDialog, Field, MkInput, SubmitButton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'access.staff.title' | t" [subtitle]="'access.staff.hint' | t">
      <button mkActions type="button" mkButton="filled" (click)="openNew()"><mk-icon name="user-plus" [size]="18" />{{ 'access.staff.new' | t }}</button>
      <mk-data-grid
        gridId="access.platformStaff"
        [rows]="rows()"
        [columns]="columns"
        [loading]="loading()"
        [error]="error()"
        [savedFilters]="null"
        [emptyTitle]="'access.staff.empty' | t"
        [emptyActionLabel]="'access.staff.new' | t"
        (emptyAction)="openNew()"
        (retry)="load()"
        (rowClick)="openRoles($event)"
      >
        <ng-template mkCell="displayName" let-row>
          <span class="person">
            <span dir="auto" class="person-name">{{ row.displayName }}</span>
            @if (row.self) {
              <mk-badge tone="info">{{ 'access.staff.self' | t }}</mk-badge>
            }
            @if (!row.isActive) {
              <mk-badge>{{ 'access.staff.disabled' | t }}</mk-badge>
            }
          </span>
        </ng-template>
        <ng-template mkCell="roleNames" let-row>
          <span class="roles">
            @for (role of row.roles; track role) {
              <span class="role">{{ roleLabel(role) }}</span>
            } @empty {
              <span class="mk-muted">—</span>
            }
          </span>
        </ng-template>
        <ng-template mkCell="twoFactorEnabled" let-row>
          @if (row.twoFactorEnabled) {
            <mk-badge tone="success"><mk-icon name="lock" [size]="12" />{{ 'access.staff.twoFactorOn' | t }}</mk-badge>
          } @else {
            <mk-badge tone="warning">{{ 'access.staff.twoFactorPending' | t }}</mk-badge>
          }
        </ng-template>
        <ng-template mkCell="lastLoginAt" let-row>
          @if (row.lastLoginAt) {
            <bdi class="mk-num">{{ row.lastLoginAt | mkDate: 'datetime' }}</bdi>
          } @else {
            <span class="mk-muted">{{ 'access.common.never' | t }}</span>
          }
        </ng-template>
      </mk-data-grid>
    </mk-page>

    <mk-dialog [(visible)]="creating" [header]="(created() ? 'access.staff.passwordTitle' : 'access.staff.createTitle') | t" width="34rem">
      @if (created(); as c) {
        <div class="secret" data-testid="staff-password">
          <p class="mk-body-m">{{ 'access.staff.passwordHint' | t: { name: c.staff.displayName } }}</p>
          <code dir="ltr" class="secret-value">{{ c.temporaryPassword }}</code>
          <button type="button" mkButton="tonal" (click)="copy(c.temporaryPassword)"><mk-icon name="copy" [size]="16" />{{ 'common.copy' | t }}</button>
        </div>
      } @else {
        <form [formGroup]="form" (ngSubmit)="create()" class="form" novalidate>
          <p class="mk-body-m mk-muted">{{ 'access.staff.createHint' | t }}</p>
          <mk-field for="staff-email" [label]="'access.staff.email' | t" [control]="form.controls.email" required>
            <input mkInput id="staff-email" type="email" formControlName="email" dir="ltr" autocomplete="off" />
          </mk-field>
          <mk-field for="staff-name" [label]="'access.staff.name' | t" [control]="form.controls.displayName" required>
            <input mkInput id="staff-name" formControlName="displayName" dir="auto" autocomplete="off" />
          </mk-field>
          <fieldset class="role-list">
            <legend class="mk-label-l">{{ 'access.staff.roles' | t }}</legend>
            @for (role of roles; track role) {
              <label class="mk-check-row role-row">
                <mk-checkbox [inputId]="'new-' + role" [value]="newRoles().has(role)" (valueChange)="toggle(newRoles, role, $event)" />
                <span class="role-text">
                  <span>{{ roleLabel(role) }}</span>
                  <span class="mk-body-s mk-muted">{{ 'access.staff.kindHelp.' + role | t }}</span>
                </span>
              </label>
            }
            @if (rolesError()) {
              <p class="form-error" role="alert">{{ 'validation.REQUIRED' | t }}</p>
            }
          </fieldset>
          @if (saveError()) {
            <p class="form-error" role="alert"><mk-icon name="exclamation-circle" [size]="18" />{{ saveError() }}</p>
          }
        </form>
      }
      <ng-container mkDialogFooter>
        @if (created()) {
          <button type="button" mkButton="filled" (click)="creating.set(false)">{{ 'common.done' | t }}</button>
        } @else {
          <button type="button" mkButton="text" (click)="creating.set(false)">{{ 'common.cancel' | t }}</button>
          <mk-submit-button type="button" [status]="status()" (pressed)="create()">{{ 'access.staff.create' | t }}</mk-submit-button>
        }
      </ng-container>
    </mk-dialog>

    <mk-dialog [(visible)]="editing" [header]="'access.staff.editRolesTitle' | t: { name: current()?.displayName ?? '' }" width="34rem">
      <div class="form">
        <p class="mk-body-m mk-muted">{{ 'access.staff.editRolesHint' | t }}</p>
        <fieldset class="role-list">
          <legend class="mk-label-l">{{ 'access.staff.roles' | t }}</legend>
          @for (role of roles; track role) {
            <label class="mk-check-row role-row">
              <mk-checkbox [inputId]="'edit-' + role" [value]="editRoles().has(role)" (valueChange)="toggle(editRoles, role, $event)" />
              <span class="role-text">
                <span>{{ roleLabel(role) }}</span>
                <span class="mk-body-s mk-muted">{{ 'access.staff.kindHelp.' + role | t }}</span>
              </span>
            </label>
          }
        </fieldset>
        @if (editRoles().size === 0) {
          <p class="warn" role="alert"><mk-icon name="exclamation-triangle" [size]="16" />{{ 'access.staff.noRolesWarning' | t }}</p>
        }
      </div>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="editing.set(false)">{{ 'common.cancel' | t }}</button>
        <mk-submit-button type="button" [status]="editStatus()" [disabled]="!editDirty()" (pressed)="saveRoles()">{{ 'common.save' | t }}</mk-submit-button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .person { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .person-name { font-weight: 500; }
    .roles { display: inline-flex; flex-wrap: wrap; gap: 4px; }
    .role { padding: 2px 8px; border-radius: 999px; background: var(--mk-secondary-container); color: var(--mk-on-secondary-container); font: var(--mk-label-m); }
    .form, .secret { display: grid; gap: 12px; }
    .form p, .secret p { margin: 0; }
    .role-list { display: grid; gap: 4px; margin: 0; padding: 0; border: 0; }
    .role-row { align-items: flex-start; }
    .role-text { display: grid; }
    .secret-value { display: block; padding: 12px; border-radius: 10px; background: var(--mk-surface-container); font-family: ui-monospace, Consolas, monospace; font-size: 1.1em; overflow-wrap: anywhere; user-select: all; }
    .warn { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-radius: 10px; background: var(--mk-attention); color: var(--mk-on-attention); font: var(--mk-body-m); }
    .form-error { display: flex; align-items: center; gap: 8px; color: var(--mk-error); font: var(--mk-body-m); }
  `,
})
export class PlatformStaffPage implements OnInit {
  private readonly api = inject(AccessApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);
  private readonly fb = inject(FormBuilder).nonNullable;

  protected readonly roles = PLATFORM_ROLES;
  protected readonly staff = signal<PlatformStaffDto[]>([]);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly creating = signal(false);
  protected readonly created = signal<CreatedStaffDto | null>(null);
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly saveError = signal<string | null>(null);
  protected readonly rolesError = signal(false);
  protected readonly newRoles = signal<Set<string>>(new Set());
  protected readonly form = this.fb.group({
    email: ['', [Validators.required, Validators.email, Validators.maxLength(256)]],
    displayName: ['', [Validators.required, Validators.maxLength(120)]],
  });

  protected readonly editing = signal(false);
  protected readonly current = signal<PlatformStaffDto | null>(null);
  protected readonly editRoles = signal<Set<string>>(new Set());
  protected readonly editStatus = signal<SubmitStatus>('idle');
  protected readonly editDirty = computed(() => {
    const before = new Set(this.current()?.roles ?? []);
    const after = this.editRoles();
    return before.size !== after.size || [...after].some((r) => !before.has(r));
  });

  protected readonly rows = computed<StaffRow[]>(() => {
    const me = this.session.user()?.id;
    return this.staff().map((s) => ({ ...s, roleNames: joinNames(this.i18n, s.roles.map((r) => this.roleLabel(r))), self: s.id === me }));
  });

  protected readonly columns: GridColumn<StaffRow>[] = [
    { field: 'displayName', headerKey: 'access.staff.name', mobile: 'title', filter: 'text' },
    { field: 'email', headerKey: 'access.staff.email', ltr: true, mobile: 'subtitle' },
    { field: 'roleNames', headerKey: 'access.staff.roles', mobile: 'meta' },
    { field: 'twoFactorEnabled', headerKey: 'access.staff.twoFactor', width: '150px', mobile: 'status' },
    { field: 'lastLoginAt', headerKey: 'access.staff.lastLogin', width: '200px', mobile: 'none' },
  ];

  async ngOnInit(): Promise<void> {
    await this.load();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      this.staff.set(await this.api.staff());
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.loading.set(false);
    }
  }

  protected roleLabel(role: string): string {
    const key = `access.staff.kinds.${role}`;
    return this.i18n.has(key) ? this.i18n.t(key) : role;
  }

  protected toggle(target: WritableSignal<Set<string>>, role: string, on: boolean): void {
    target.update((set) => {
      const next = new Set(set);
      if (on) next.add(role);
      else next.delete(role);
      return next;
    });
    if (target === this.newRoles && on) this.rolesError.set(false);
  }

  protected openNew(): void {
    this.created.set(null);
    this.form.reset({ email: '', displayName: '' });
    this.newRoles.set(new Set(['support']));
    this.rolesError.set(false);
    this.saveError.set(null);
    this.status.set('idle');
    this.creating.set(true);
  }

  protected async create(): Promise<void> {
    this.saveError.set(null);
    const noRoles = this.newRoles().size === 0;
    this.rolesError.set(noRoles);
    if (this.form.invalid || noRoles) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    this.status.set('loading');
    try {
      const created = await this.api.createStaff({ email: v.email.trim(), displayName: v.displayName.trim(), roles: [...this.newRoles()] });
      this.staff.update((list) => [...list, created.staff].sort((a, b) => a.displayName.localeCompare(b.displayName)));
      this.created.set(created);
      this.status.set('idle');
      this.notify.success('access.staff.created');
    } catch (failure) {
      this.status.set('idle');
      if (!applyServerErrors(this.form, failure)) this.saveError.set(this.errors.describe(failure));
    }
  }

  protected openRoles(row: PlatformStaffDto): void {
    this.current.set(row);
    this.editRoles.set(new Set(row.roles));
    this.editStatus.set('idle');
    this.editing.set(true);
  }

  protected async saveRoles(): Promise<void> {
    const current = this.current();
    if (!current) return;
    this.editStatus.set('loading');
    try {
      const saved = await this.api.setStaffRoles(current.id, [...this.editRoles()]);
      this.staff.update((list) => list.map((s) => (s.id === saved.id ? saved : s)));
      this.editStatus.set('success');
      this.editing.set(false);
      this.notify.success('access.staff.rolesSaved');
    } catch (failure) {
      this.editStatus.set('idle');
      this.notify.error(failure);
    }
  }

  protected async copy(value: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
      this.notify.success('common.copied');
    } catch {
      this.notify.info('common.copyFailed');
    }
  }
}
