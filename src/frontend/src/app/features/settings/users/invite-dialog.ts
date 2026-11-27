import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, output, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { UsersApi } from '../../../core/api/api';
import type { BranchDto, InvitationDto, RoleDto } from '../../../core/api/api-types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { I18n } from '../../../core/i18n/i18n.service';
import { NamePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { Badge } from '../../../shared/ui/chips';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { Shake } from '../../../shared/ui/shake';
import { SubmitButton, SubmitStatus } from '../../../shared/ui/submit-button';
import { MkInput } from '../../../shared/ui/input';
import { MkDialog } from '../../../shared/ui/dialog';
import { MkSelect } from '../../../shared/ui/select';
import { MkCheckbox } from '../../../shared/ui/checkbox';
import { MkSwitch } from '../../../shared/ui/switch';

/**
 * Invite someone by email (`POST /api/users/invitations`) with their roles and data scope. The plan's
 * user limit (USER_LIMIT_REACHED) and existing members (ALREADY_MEMBER) are explained inline.
 */
@Component({
  selector: 'mk-invite-dialog',
  imports: [ReactiveFormsModule, MkDialog, MkInput, MkCheckbox, MkSelect, MkSwitch, TranslatePipe, NamePipe, Field, SubmitButton, Shake, Icon, Badge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [visible]="visible()" (visibleChange)="visible.set($event)" [header]="'users.invite.title' | t" width="34rem">
      <form [formGroup]="form" (ngSubmit)="submit()" class="invite" [mkShake]="failures()" novalidate>
        <mk-field for="invite-email" [label]="'auth.email' | t" [control]="form.controls.email" required>
          <input mkInput id="invite-email" type="email" formControlName="email" dir="ltr" autocomplete="off" />
        </mk-field>
        <mk-field for="invite-name" [label]="'users.invite.displayName' | t" [hint]="'users.invite.displayNameHint' | t" [control]="form.controls.displayName">
          <input mkInput id="invite-name" formControlName="displayName" dir="auto" autocomplete="off" />
        </mk-field>
        <fieldset class="roles">
          <legend class="mk-label-l">{{ 'users.roles' | t }}</legend>
          @for (role of roles(); track role.id) {
            <label class="mk-check-row">
              <mk-checkbox [inputId]="'role-' + role.id" [formControl]="$any(roleControl(role.id))" />
              <span dir="auto">{{ role | mkName }}</span>
              @if (role.isAccountOwner) {
                <span class="mk-body-s mk-muted">· {{ 'access.member.ownerRoleHint' | t }}</span>
              } @else if (role.grantsAll) {
                <span class="mk-body-s mk-muted">· {{ 'roles.allPermissions' | t }}</span>
              }
              @if (role.moduleKey) {
                <mk-badge tone="attention">{{ 'access.roles.packageShort' | t }}</mk-badge>
              }
              @if (role.isExternal) {
                <mk-badge tone="warning">{{ 'access.roles.externalShort' | t }}</mk-badge>
              }
            </label>
          }
        </fieldset>
        <fieldset class="scope">
          <legend class="mk-label-l">{{ 'users.scope.title' | t }}</legend>
          <label class="mk-check-row">
            <mk-switch inputId="invite-all-branches" formControlName="allBranches" />
            {{ 'users.scope.allBranches' | t }}
          </label>
          @if (!form.controls.allBranches.value) {
            <mk-field for="invite-branches" [label]="'nav.branches' | t" [control]="form.controls.branchIds" required>
              <mk-select multiple inputId="invite-branches" formControlName="branchIds" [options]="branchOptions()" [placeholder]="'users.scope.pickBranches' | t" />
            </mk-field>
          }
          <label class="mk-check-row">
            <mk-switch inputId="invite-own" formControlName="ownCustomersOnly" />
            {{ 'users.scope.ownCustomersOnly' | t }}
          </label>
        </fieldset>
        @if (error()) {
          <p class="form-error" role="alert"><mk-icon name="exclamation-circle" [size]="18" />{{ error() }}</p>
        }
        <div class="actions">
          <button type="button" class="mk-btn mk-btn--text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
          <mk-submit-button [status]="status()">{{ 'users.invite.send' | t }}</mk-submit-button>
        </div>
      </form>
    </mk-dialog>
  `,
  styles: `
    .invite { display: grid; gap: 16px; }
    fieldset { border: 0; margin: 0; padding: 0; display: grid; gap: 4px; }
    legend { margin-block-end: 4px; }
    .actions { display: flex; justify-content: flex-end; gap: 8px; }
    .form-error { display: flex; align-items: center; gap: 8px; color: var(--mk-error); font: var(--mk-body-m); }
  `,
})
export class InviteDialog {
  private readonly api = inject(UsersApi);
  private readonly errors = inject(ErrorMessages);
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);
  private readonly fb = inject(FormBuilder).nonNullable;

  readonly visible = model(false);
  readonly roles = input<RoleDto[]>([]);
  readonly branches = input<BranchDto[]>([]);
  readonly invited = output<InvitationDto>();

  protected readonly form = this.fb.group({
    email: ['', [Validators.required, Validators.email, Validators.maxLength(256)]],
    displayName: ['', [Validators.maxLength(120)]],
    roles: this.fb.group<Record<string, boolean>>({}),
    allBranches: [true],
    branchIds: [[] as string[]],
    ownCustomersOnly: [false],
  });
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly failures = signal(0);
  protected readonly error = signal<string | null>(null);
  protected readonly branchOptions = computed(() => this.branches().map((b) => ({ value: b.id, label: this.i18n.name(b) })));

  constructor() {
    effect(() => {
      const roles = this.roles();
      const group = this.form.controls.roles;
      for (const role of roles) {
        if (!group.contains(role.id)) {
          // Only an account owner gives the Account Owner role (OWNER_PROTECTED otherwise).
          group.addControl(role.id, this.fb.control({ value: false, disabled: role.isAccountOwner && !this.session.isOwner() }));
        }
      }
    });
    effect(() => {
      if (this.visible()) {
        this.form.reset({ email: '', displayName: '', allBranches: true, branchIds: [], ownCustomersOnly: false });
        this.error.set(null);
        this.status.set('idle');
      }
    });
    this.form.controls.allBranches.valueChanges.subscribe((all) => {
      const ids = this.form.controls.branchIds;
      ids.setValidators(all ? [] : [Validators.required]);
      ids.updateValueAndValidity({ emitEvent: false });
    });
  }

  protected roleControl(id: string) {
    return this.form.controls.roles.get(id);
  }

  protected async submit(): Promise<void> {
    this.error.set(null);
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.failures.update((n) => n + 1);
      return;
    }
    const v = this.form.getRawValue();
    this.status.set('loading');
    try {
      const invitation = await this.api.invite({
        email: v.email.trim(),
        displayName: v.displayName.trim() || null,
        roleIds: Object.entries(v.roles).filter(([, on]) => on).map(([id]) => id),
        allBranches: v.allBranches,
        branchIds: v.allBranches ? [] : v.branchIds,
        ownCustomersOnly: v.ownCustomersOnly,
      });
      this.status.set('success');
      this.invited.emit(invitation);
      setTimeout(() => this.visible.set(false), 500);
    } catch (error) {
      this.status.set('idle');
      this.failures.update((n) => n + 1);
      if (!applyServerErrors(this.form, error)) this.error.set(this.errors.describe(error));
    }
  }
}
