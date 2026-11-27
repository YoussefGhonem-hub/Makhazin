import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { TreasuryApi } from '../../../core/api/api-treasury';
import type { TreasurySettingsDto } from '../../../core/api/api-treasury.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { CanDirective } from '../../../core/session/can.directive';
import { SessionService } from '../../../core/session/session.service';
import { HasUnsavedChanges } from '../../../shared/forms/unsaved-changes';
import { SettingsPage, settingsForm } from '../../../shared/forms/settings-form';
import { MkButton } from '../../../shared/ui/button';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkNumberInput } from '../../../shared/ui/number-input';
import type { SelectOption } from '../../../shared/ui/options';
import { MkSelect } from '../../../shared/ui/select';
import { TREASURY_MODULE } from '../treasury.access';

/**
 * The treasury's settings, per company: how many days ahead the due-cheques alert warns, and how many days apart a
 * bank line and a book line may be for the reconciliation to suggest them together. Expense categories and opening
 * balances are a link away.
 */
@Component({
  selector: 'mk-treasury-settings-page',
  imports: [ReactiveFormsModule, RouterLink, TranslatePipe, CanDirective, SettingsPage, FormSection, Field, EnterNext, MkNumberInput, MkSelect, MkButton, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-settings-page [settings]="settings" [title]="'treasury.settings.title' | t" [subtitle]="'treasury.settings.hint' | t">
      <a *mkCan="'tr.setup.view'; module: MODULE" mkSettingsActions mkButton="outlined" routerLink="/treasury/settings/expense-categories"><mk-icon name="tags" />{{ 'treasury.categories.title' | t }}</a>
      @if (companyOptions().length > 1) {
        <mk-form-section [title]="'treasury.settings.company' | t">
          <mk-field for="ts-company" [label]="'report.company' | t">
            <mk-select inputId="ts-company" [options]="companyOptions()" [value]="companyId()" (valueChange)="setCompany($any($event))" />
          </mk-field>
        </mk-form-section>
      }
      <form [formGroup]="form" mkEnterNext (ngSubmit)="settings.save()" novalidate>
        <mk-form-section [title]="'treasury.settings.cheques' | t">
          <mk-field for="ts-due" [label]="'treasury.settings.chequeDueAlertDays' | t" [hint]="'treasury.settings.chequeDueAlertDaysHint' | t" [control]="form.controls.chequeDueAlertDays" required>
            <mk-number-input inputId="ts-due" formControlName="chequeDueAlertDays" [min]="0" [max]="90" [fractionDigits]="0" [suffix]="'treasury.settings.days' | t" />
          </mk-field>
        </mk-form-section>
        <mk-form-section [title]="'treasury.settings.reconciliation' | t">
          <mk-field for="ts-window" [label]="'treasury.settings.matchDateWindowDays' | t" [hint]="'treasury.settings.matchDateWindowDaysHint' | t" [control]="form.controls.matchDateWindowDays" required>
            <mk-number-input inputId="ts-window" formControlName="matchDateWindowDays" [min]="0" [max]="31" [fractionDigits]="0" [suffix]="'treasury.settings.days' | t" />
          </mk-field>
        </mk-form-section>
      </form>
      @if (canOpening()) {
        <mk-form-section [title]="'treasury.settings.opening' | t" [description]="'treasury.settings.openingHint' | t" [columns]="1">
          <a mkButton="outlined" routerLink="/imports/tr.openingBalances"><mk-icon name="file-up" />{{ 'treasury.accounts.openingBalances' | t }}</a>
        </mk-form-section>
      }
    </mk-settings-page>
  `,
})
export class TreasurySettingsPage implements HasUnsavedChanges {
  private readonly api = inject(TreasuryApi);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly i18n = inject(I18n);

  protected readonly MODULE = TREASURY_MODULE;
  private readonly chosen = signal<string | null>(null);
  protected readonly companyId = computed(() => this.chosen() ?? this.branches.company()?.id ?? null);
  protected readonly companyOptions = computed<SelectOption<string>[]>(() => this.branches.companies().map((c) => ({ value: c.id, label: this.i18n.name(c), hint: c.code })));
  protected readonly canOpening = computed(() => this.session.can('tr.accounts.create', TREASURY_MODULE) && this.session.hasModule('workspace'));

  protected readonly form = new FormGroup({
    chequeDueAlertDays: new FormControl(3, { nonNullable: true, validators: [Validators.required, Validators.min(0), Validators.max(90)] }),
    matchDateWindowDays: new FormControl(3, { nonNullable: true, validators: [Validators.required, Validators.min(0), Validators.max(31)] }),
  });

  protected readonly settings = settingsForm<TreasurySettingsDto>(this.form, {
    load: () => {
      const companyId = this.companyId();
      if (!companyId) return Promise.reject(new Error('no company'));
      return this.api.settings(companyId);
    },
    apply: (s) => this.form.reset({ chequeDueAlertDays: s.chequeDueAlertDays, matchDateWindowDays: s.matchDateWindowDays }),
    save: () => this.api.saveSettings({ companyId: this.companyId()!, ...this.form.getRawValue() }),
    canEdit: () => this.session.can('tr.setup.edit', TREASURY_MODULE),
    savedKey: 'treasury.settings.saved',
  });

  hasUnsavedChanges(): boolean {
    return this.settings.hasUnsavedChanges();
  }

  protected setCompany(id: string | null): void {
    if (!id || id === this.companyId()) return;
    this.chosen.set(id);
    void this.settings.load();
  }
}
