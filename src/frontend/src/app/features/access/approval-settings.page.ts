import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { AccessApi } from '../../core/api/api-access';
import type { ApprovalSettingsDto } from '../../core/api/api-access.types';
import { TranslatePipe } from '../../core/i18n/pipes';
import { SessionService } from '../../core/session/session.service';
import { SettingsPage, settingsForm } from '../../shared/forms/settings-form';
import type { HasUnsavedChanges } from '../../shared/forms/unsaved-changes';
import { Field } from '../../shared/ui/form/field';
import { FormSection } from '../../shared/ui/form/form-layout';
import { Icon } from '../../shared/ui/icon/icon';
import { MkNumberInput } from '../../shared/ui/number-input';
import { MkSwitch } from '../../shared/ui/switch';

/**
 * Settings → Approval settings (ADR 0012 §8): the creator rule — above a set amount (base currency),
 * neither the creator nor the requester of a document approves it, for every document type — and how
 * the approval limits on roles and delegations fit with the approval rules.
 */
@Component({
  selector: 'mk-approval-settings-page',
  imports: [ReactiveFormsModule, RouterLink, TranslatePipe, SettingsPage, FormSection, Field, MkNumberInput, MkSwitch, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-settings-page [settings]="settings" [title]="'access.approvalSettings.title' | t" [subtitle]="'access.approvalSettings.hint' | t">
      <form [formGroup]="form" (ngSubmit)="settings.save()" novalidate class="form">
        <mk-form-section [title]="'access.approvalSettings.creator' | t" [description]="'access.approvalSettings.creatorHint' | t" [columns]="1">
          <mk-switch inputId="creator-on" formControlName="creatorRule" [label]="'access.approvalSettings.creatorOn' | t" />
          @if (creatorOn()) {
            <mk-field for="creator-limit" [label]="'access.approvalSettings.creatorLimit' | t" [hint]="'access.approvalSettings.creatorLimitHint' | t" [control]="form.controls.creatorApprovalLimit" required>
              <mk-number-input inputId="creator-limit" formControlName="creatorApprovalLimit" [min]="0" [fractionDigits]="2" />
            </mk-field>
          }
        </mk-form-section>
      </form>
      <mk-form-section [title]="'access.approvalSettings.limitsTitle' | t" [columns]="1">
        <p class="text">{{ 'access.approvalSettings.limitsText' | t }}</p>
        <p class="text mk-muted">{{ 'access.approvalSettings.unmatched' | t }}</p>
        <div class="links">
          @if (session.can('identity.roles.view')) {
            <a routerLink="/settings/roles" class="link"><mk-icon name="shield" [size]="16" />{{ 'access.approvalSettings.rolesLink' | t }}</a>
          }
          <a routerLink="/settings/delegations" class="link"><mk-icon name="calendar-clock" [size]="16" />{{ 'access.approvalSettings.delegationsLink' | t }}</a>
          <a routerLink="/settings/approval-rules" class="link"><mk-icon name="workflow" [size]="16" />{{ 'nav.approvalRules' | t }}</a>
        </div>
      </mk-form-section>
    </mk-settings-page>
  `,
  styles: `
    .form { display: grid; gap: 16px; }
    .text { margin: 0; font: var(--mk-body-m); }
    .links { display: flex; flex-wrap: wrap; gap: 8px 20px; }
    .link { display: inline-flex; align-items: center; gap: 6px; color: var(--mk-primary); font: var(--mk-label-l); text-decoration: none; }
    .link:hover { text-decoration: underline; }
  `,
})
export class ApprovalSettingsPage implements HasUnsavedChanges {
  private readonly api = inject(AccessApi);
  protected readonly session = inject(SessionService);
  private readonly fb = inject(FormBuilder).nonNullable;

  protected readonly form = this.fb.group({
    creatorRule: [false],
    creatorApprovalLimit: this.fb.control<number | null>(null, [Validators.min(0)]),
  });

  /** The form value as a signal: the OnPush view follows the switch, also when a load resets the form. */
  protected readonly creatorOn = toSignal(this.form.controls.creatorRule.valueChanges, { initialValue: false });

  protected readonly settings = settingsForm<ApprovalSettingsDto>(this.form, {
    load: () => this.api.approvalSettings(),
    apply: (s) => this.form.reset({ creatorRule: s.creatorApprovalLimit !== null, creatorApprovalLimit: s.creatorApprovalLimit }),
    save: () => {
      const v = this.form.getRawValue();
      return this.api.saveApprovalSettings({ creatorApprovalLimit: v.creatorRule ? (v.creatorApprovalLimit ?? 0) : null });
    },
    canEdit: () => this.session.can('core.approvalRules.edit', 'core'),
  });

  constructor() {
    // The amount is needed only while the rule is on.
    this.form.controls.creatorRule.valueChanges.subscribe((on) => {
      const limit = this.form.controls.creatorApprovalLimit;
      limit.setValidators(on ? [Validators.required, Validators.min(0)] : [Validators.min(0)]);
      limit.updateValueAndValidity({ emitEvent: false });
    });
  }

  hasUnsavedChanges = () => this.settings.hasUnsavedChanges();
}
