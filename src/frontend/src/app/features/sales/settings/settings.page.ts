import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { SalesApi } from '../../../core/api/api-sales';
import type { CreditControlMode, ExceptionAction, ReservationPolicy, SalesSettings } from '../../../core/api/api-sales.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SessionService } from '../../../core/session/session.service';
import { SettingsPage, settingsForm } from '../../../shared/forms/settings-form';
import { ConfirmService } from '../../../shared/ui/confirm';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import type { IconName } from '../../../shared/ui/icon/icons.generated';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { MkRadioGroup, type RadioOption } from '../../../shared/ui/radio';
import { MkSelect } from '../../../shared/ui/select';
import { MkSwitch } from '../../../shared/ui/switch';
import { SALES_LINKS, SALES_MODULE } from '../sales.access';

interface SetupLink {
  url: string;
  icon: IconName;
  key: string;
  permission: string;
  module: string | null;
}

const LINKS: SetupLink[] = [
  { url: '/sales/price-lists', icon: 'tags', key: 'priceLists', permission: 'sa.priceLists.view', module: SALES_MODULE },
  { url: '/sales/discounts', icon: 'badge-percent', key: 'discounts', permission: 'sa.discounts.view', module: SALES_MODULE },
  { url: '/sales/reps', icon: 'user-check', key: 'reps', permission: 'sa.reps.view', module: SALES_MODULE },
  { url: '/sales/customers', icon: 'contact', key: 'customers', permission: 'sa.setup.view', module: SALES_MODULE },
  { url: SALES_LINKS.approvalRules, icon: 'workflow', key: 'approvals', permission: SALES_LINKS.approvalRulesView, module: 'core' },
  { url: SALES_LINKS.numbering, icon: 'hash', key: 'numbering', permission: SALES_LINKS.numberingView, module: 'core' },
];

/**
 * The sales settings of a company (`/sales/settings`, ADR 0014 §2): what a credit excess does by default (refuse or send for approval; each
 * customer may differ) and the days overdue allowed; what a discount above the role's limit and a price below the minimum do; reservations
 * of a released order; invoicing goods before they leave; prices with tax; gross sales with separate discounts; the quotation validity and
 * its reminder; the delivery grace before the late alert; returns through inspection. Numbering and the seeded approval rules are the
 * core's: linked below.
 */
@Component({
  selector: 'mk-sales-settings-page',
  imports: [ReactiveFormsModule, RouterLink, TranslatePipe, SettingsPage, FormSection, Field, EnterNext, MkNumberInput, MkRadioGroup, MkSelect, MkSwitch, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-settings-page [settings]="settings" [title]="'sales.settings.title' | t" [subtitle]="'sales.settings.hint' | t">
      <ng-container mkSettingsActions>
        @if (companyOptions().length > 1) {
          <mk-select class="company" inputId="settings-company" [options]="companyOptions()" [value]="companyId()" (valueChange)="setCompany($any($event))" [ariaLabel]="'report.company' | t" />
        }
      </ng-container>
      <form [formGroup]="form" mkEnterNext (ngSubmit)="settings.save()" novalidate>
        <mk-form-section [title]="'sales.settings.credit' | t" [description]="'sales.settings.creditHint' | t">
          <mk-field class="wide" for="s-credit" [label]="'sales.settings.creditControl' | t">
            <mk-radio-group inputId="s-credit" formControlName="creditControl" appearance="segmented" [options]="creditModes()" [ariaLabel]="'sales.settings.creditControl' | t" />
          </mk-field>
          <p class="hint wide">{{ 'sales.settings.creditModes.' + form.controls.creditControl.value + 'Hint' | t }}</p>
          <mk-field for="s-days" [label]="'sales.settings.maxDays' | t" [hint]="'sales.settings.maxDaysHint' | t" [control]="form.controls.defaultMaxOverdueDays">
            <mk-number-input inputId="s-days" formControlName="defaultMaxOverdueDays" [min]="0" [max]="3650" />
          </mk-field>
        </mk-form-section>

        <mk-form-section [title]="'sales.settings.prices' | t" [description]="'sales.settings.pricesHint' | t">
          <mk-field class="wide" for="s-min" [label]="'sales.settings.belowMinimum' | t">
            <mk-radio-group inputId="s-min" formControlName="belowMinimumAction" appearance="segmented" [options]="actions()" [ariaLabel]="'sales.settings.belowMinimum' | t" />
          </mk-field>
          <p class="hint wide">{{ 'sales.settings.belowMinimumHint.' + form.controls.belowMinimumAction.value | t }}</p>
          <mk-field class="wide" for="s-discount" [label]="'sales.settings.discountLimit' | t">
            <mk-radio-group inputId="s-discount" formControlName="discountLimitAction" appearance="segmented" [options]="actions()" [ariaLabel]="'sales.settings.discountLimit' | t" />
          </mk-field>
          <p class="hint wide">{{ 'sales.settings.discountLimitHint.' + form.controls.discountLimitAction.value | t }}</p>
          <mk-switch class="wide" formControlName="pricesIncludeTax" [label]="'sales.settings.pricesIncludeTax' | t" />
          <mk-switch class="wide" formControlName="postDiscountsSeparately" [label]="'sales.settings.postDiscounts' | t" />
          <p class="hint wide">{{ 'sales.settings.postDiscountsHint' | t }}</p>
        </mk-form-section>

        <mk-form-section [title]="'sales.settings.orders' | t">
          <mk-field class="wide" for="s-reserve" [label]="'sales.settings.reservation' | t">
            <mk-radio-group inputId="s-reserve" formControlName="reservation" appearance="segmented" [options]="reservations()" [ariaLabel]="'sales.settings.reservation' | t" />
          </mk-field>
          <p class="hint wide">{{ 'sales.settings.reservations.' + form.controls.reservation.value + 'Hint' | t }}</p>
          <mk-switch class="wide" formControlName="invoiceBeforeDelivery" [label]="'sales.settings.invoiceBeforeDelivery' | t" />
          <mk-field for="s-grace" [label]="'sales.settings.grace' | t" [hint]="'sales.settings.graceHint' | t" [control]="form.controls.lateDeliveryGraceDays">
            <mk-number-input inputId="s-grace" formControlName="lateDeliveryGraceDays" [min]="0" [max]="365" />
          </mk-field>
        </mk-form-section>

        <mk-form-section [title]="'sales.settings.quotations' | t">
          <mk-field for="s-validity" [label]="'sales.settings.validity' | t" [control]="form.controls.quotationValidityDays">
            <mk-number-input inputId="s-validity" formControlName="quotationValidityDays" [min]="0" [max]="3650" />
          </mk-field>
          <mk-field for="s-alert" [label]="'sales.settings.expiryAlert' | t" [hint]="'sales.settings.expiryAlertHint' | t" [control]="form.controls.quotationExpiryAlertDays">
            <mk-number-input inputId="s-alert" formControlName="quotationExpiryAlertDays" [min]="0" [max]="365" />
          </mk-field>
        </mk-form-section>

        <mk-form-section [title]="'sales.settings.returns' | t">
          <mk-switch class="wide" formControlName="returnsToInspection" [label]="'sales.settings.returnsToInspection' | t" />
          <p class="hint wide">{{ 'sales.returns.inspectionHint' | t }}</p>
        </mk-form-section>
      </form>

      <section class="links" [attr.aria-label]="'sales.settings.more' | t">
        @for (link of links(); track link.key) {
          <a class="tile" [routerLink]="link.url">
            <mk-icon [name]="link.icon" [size]="22" />
            <span class="tile-text"><span class="tile-title">{{ 'sales.settings.links.' + link.key | t }}</span><span class="tile-hint">{{ 'sales.settings.linkHints.' + link.key | t }}</span></span>
            <mk-icon name="chevron-left" [size]="18" class="go" />
          </a>
        }
      </section>
    </mk-settings-page>
  `,
  styles: `
    .company { min-inline-size: 200px; }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
    .links { display: grid; gap: 10px; grid-template-columns: repeat(auto-fill, minmax(min(260px, 100%), 1fr)); }
    .tile { display: flex; align-items: center; gap: 14px; padding: 14px 16px; border-radius: var(--mk-card-radius); background: var(--mk-card); color: var(--mk-on-surface); text-decoration: none; }
    :host-context([data-density='desktop']) .tile { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    .tile:hover { background: var(--mk-state-hover); }
    .tile:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    .tile mk-icon:first-child { color: var(--mk-primary); }
    .tile-text { display: grid; flex: 1; gap: 2px; min-inline-size: 0; }
    .tile-title { font: var(--mk-title-s); }
    .tile-hint { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    :host-context([dir='ltr']) .go { transform: scaleX(-1); }
  `,
})
export class SalesSettingsPage {
  private readonly api = inject(SalesApi);
  private readonly i18n = inject(I18n);
  private readonly confirm = inject(ConfirmService);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);

  protected readonly companyId = signal<string | null>(null);
  protected readonly companyOptions = computed(() => this.branches.companies().map((c) => ({ value: c.id, label: this.i18n.name(c), hint: c.code })));
  protected readonly links = computed(() => LINKS.filter((l) => this.session.can(l.permission, l.module)));
  protected readonly creditModes = computed<RadioOption<CreditControlMode>[]>(() => {
    this.i18n.locale();
    return (['Block', 'Approval', 'None'] as CreditControlMode[]).map((value) => ({ value, label: this.i18n.t(`sales.settings.creditModes.${value}`) }));
  });
  protected readonly actions = computed<RadioOption<ExceptionAction>[]>(() => {
    this.i18n.locale();
    return (['Refuse', 'Approval'] as ExceptionAction[]).map((value) => ({ value, label: this.i18n.t(`sales.settings.actions.${value}`) }));
  });
  protected readonly reservations = computed<RadioOption<ReservationPolicy>[]>(() => {
    this.i18n.locale();
    return (['Strict', 'Partial', 'None'] as ReservationPolicy[]).map((value) => ({ value, label: this.i18n.t(`sales.settings.reservations.${value}`) }));
  });

  protected readonly form = inject(FormBuilder).nonNullable.group({
    creditControl: ['Block' as CreditControlMode],
    defaultMaxOverdueDays: [null as number | null, [Validators.min(0), Validators.max(3650)]],
    discountLimitAction: ['Refuse' as ExceptionAction],
    belowMinimumAction: ['Refuse' as ExceptionAction],
    invoiceBeforeDelivery: [false],
    reservation: ['Strict' as ReservationPolicy],
    postDiscountsSeparately: [false],
    pricesIncludeTax: [false],
    quotationValidityDays: [14 as number | null, [Validators.required, Validators.min(0), Validators.max(3650)]],
    quotationExpiryAlertDays: [3 as number | null, [Validators.required, Validators.min(0), Validators.max(365)]],
    lateDeliveryGraceDays: [0 as number | null, [Validators.required, Validators.min(0), Validators.max(365)]],
    returnsToInspection: [false],
  });

  private company(): string {
    return this.companyId() ?? this.branches.company()?.id ?? '';
  }

  protected readonly settings = settingsForm<SalesSettings>(this.form, {
    load: () => this.api.settings(this.company()),
    apply: (s) =>
      this.form.reset({
        creditControl: s.creditControl ?? 'Block',
        defaultMaxOverdueDays: s.defaultMaxOverdueDays ?? null,
        discountLimitAction: s.discountLimitAction ?? 'Refuse',
        belowMinimumAction: s.belowMinimumAction ?? 'Refuse',
        invoiceBeforeDelivery: s.invoiceBeforeDelivery ?? false,
        reservation: s.reservation ?? 'Strict',
        postDiscountsSeparately: s.postDiscountsSeparately ?? false,
        pricesIncludeTax: s.pricesIncludeTax ?? false,
        quotationValidityDays: s.quotationValidityDays ?? 14,
        quotationExpiryAlertDays: s.quotationExpiryAlertDays ?? 3,
        lateDeliveryGraceDays: s.lateDeliveryGraceDays ?? 0,
        returnsToInspection: s.returnsToInspection ?? false,
      }),
    save: () => {
      const v = this.form.getRawValue();
      return this.api.saveSettings(this.company(), {
        ...v,
        quotationValidityDays: v.quotationValidityDays ?? 14,
        quotationExpiryAlertDays: v.quotationExpiryAlertDays ?? 3,
        lateDeliveryGraceDays: v.lateDeliveryGraceDays ?? 0,
      });
    },
    canEdit: () => this.session.can('sa.setup.edit', SALES_MODULE),
  });
  hasUnsavedChanges = () => this.settings.hasUnsavedChanges();

  protected async setCompany(id: string): Promise<void> {
    if (this.settings.hasUnsavedChanges() && !(await this.confirm.ask({ titleKey: 'unsaved.title', messageKey: 'unsaved.message', acceptKey: 'unsaved.leave', danger: true }))) return;
    this.companyId.set(id);
    await this.settings.load();
  }
}
