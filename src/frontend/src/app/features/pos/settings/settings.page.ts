import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { filter, firstValueFrom } from 'rxjs';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { PosApi } from '../../../core/api/api-pos';
import type { PosGlMode, PosSettingsDto, SavePosSettingsRequest } from '../../../core/api/api-pos.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { CanDirective } from '../../../core/session/can.directive';
import { SessionService } from '../../../core/session/session.service';
import { SettingsPage, settingsForm } from '../../../shared/forms/settings-form';
import { ConfirmService } from '../../../shared/ui/confirm';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import type { IconName } from '../../../shared/ui/icon/icons.generated';
import { MkInput } from '../../../shared/ui/input';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { MkRadioGroup } from '../../../shared/ui/radio';
import { MkSelect } from '../../../shared/ui/select';
import { MkSwitch } from '../../../shared/ui/switch';
import { POS_MODULE, POS_SENSITIVE } from '../pos.access';

interface SetupLink {
  key: string;
  url: string;
  icon: IconName;
  permission: string;
}

/** The module's other setup screens, each behind its own permission. */
export const POS_SETUP_LINKS: readonly SetupLink[] = [
  { key: 'cashReasons', url: '/pos/settings/cash-reasons', icon: 'arrow-left-right', permission: 'pos.setup.view' },
  { key: 'terminals', url: '/pos/terminals', icon: 'monitor-smartphone', permission: 'pos.terminals.view' },
  { key: 'pin', url: '/pos/settings/pin', icon: 'key', permission: POS_SENSITIVE.override },
];

const GL_MODES: readonly PosGlMode[] = ['PerReceipt', 'PerShift'];
const TEXT_MAX = 500;

/** The form's values as the API takes them (texts trimmed, empty ones as null; the defaults for an emptied number). Pure. */
export function settingsBody(v: {
  glMode: PosGlMode;
  allowOffline: boolean;
  shiftAlertHours: number | null;
  varianceAlertAmount: number | null;
  customerCacheLimit: number | null;
  receiptHeaderAr: string;
  receiptHeaderEn: string;
  receiptFooterAr: string;
  receiptFooterEn: string;
}): SavePosSettingsRequest {
  const text = (s: string) => s.trim() || null;
  return {
    glMode: v.glMode,
    allowOffline: v.allowOffline,
    shiftAlertHours: v.shiftAlertHours ?? 12,
    varianceAlertAmount: v.varianceAlertAmount ?? 0,
    customerCacheLimit: v.customerCacheLimit ?? 0,
    receiptHeaderAr: text(v.receiptHeaderAr),
    receiptHeaderEn: text(v.receiptHeaderEn),
    receiptFooterAr: text(v.receiptFooterAr),
    receiptFooterEn: text(v.receiptFooterEn),
  };
}

/**
 * The POS settings of a company (P13, ADR 0015 §1): whether sales post their own journal entry per receipt or one summary per shift and
 * day at the close (§8), whether the tills may sell offline, after how many hours an open shift is reported, the cash variance at a close
 * that alerts the supervisors, how many customers a till keeps offline, and the receipt's header and footer in Arabic and English. Below,
 * the cash reasons, the terminals and the supervisor's own PIN.
 */
@Component({
  selector: 'mk-pos-settings-page',
  imports: [ReactiveFormsModule, RouterLink, TranslatePipe, CanDirective, SettingsPage, FormSection, Field, EnterNext, MkInput, MkNumberInput, MkRadioGroup, MkSelect, MkSwitch, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-settings-page [settings]="settings" [title]="'pos.settings.title' | t" [subtitle]="'pos.settings.hint' | t">
      <ng-container mkSettingsActions>
        @if (companyOptions().length > 1) {
          <mk-select class="company" inputId="pos-settings-company" [options]="companyOptions()" [value]="company()" (valueChange)="setCompany($any($event))" [ariaLabel]="'report.company' | t" />
        }
      </ng-container>
      <form [formGroup]="form" mkEnterNext (ngSubmit)="settings.save()" novalidate>
        <mk-form-section [title]="'pos.settings.posting' | t" [description]="'pos.settings.postingHint' | t">
          <mk-field class="wide" for="ps-gl" [label]="'pos.settings.glMode' | t">
            <mk-radio-group inputId="ps-gl" formControlName="glMode" appearance="segmented" [options]="glModes()" [ariaLabel]="'pos.settings.glMode' | t" />
          </mk-field>
          <p class="hint wide">{{ 'pos.settings.glModeHint.' + glMode() | t }}</p>
        </mk-form-section>

        <mk-form-section [title]="'pos.settings.offline' | t">
          <mk-switch class="wide" inputId="ps-offline" formControlName="allowOffline" [label]="'pos.settings.allowOffline' | t" />
          <p class="hint wide">{{ (allowOffline() ? 'pos.settings.allowOfflineOn' : 'pos.settings.allowOfflineOff') | t }}</p>
          <mk-field for="ps-customers" [label]="'pos.settings.customerCacheLimit' | t" [hint]="'pos.settings.customerCacheLimitHint' | t" [control]="form.controls.customerCacheLimit">
            <mk-number-input inputId="ps-customers" formControlName="customerCacheLimit" [min]="0" [max]="20000" [step]="500" [suffix]="'pos.settings.customersUnit' | t" />
          </mk-field>
        </mk-form-section>

        <mk-form-section [title]="'pos.settings.alerts' | t" [description]="'pos.settings.alertsHint' | t">
          <mk-field for="ps-hours" [label]="'pos.settings.shiftAlertHours' | t" [hint]="'pos.settings.shiftAlertHoursHint' | t" [control]="form.controls.shiftAlertHours" required>
            <mk-number-input inputId="ps-hours" formControlName="shiftAlertHours" [min]="1" [max]="168" showButtons [suffix]="'pos.settings.hoursUnit' | t" />
          </mk-field>
          <mk-field for="ps-variance" [label]="'pos.settings.varianceAlertAmount' | t" [hint]="'pos.settings.varianceAlertAmountHint' | t: { currency: currency() }" [control]="form.controls.varianceAlertAmount" required>
            <mk-number-input inputId="ps-variance" formControlName="varianceAlertAmount" [min]="0" [fractionDigits]="2" [suffix]="currency()" />
          </mk-field>
        </mk-form-section>

        <mk-form-section [title]="'pos.settings.receipt' | t" [description]="'pos.settings.receiptHint' | t">
          <mk-field for="ps-header-ar" [label]="'pos.settings.headerAr' | t" [control]="form.controls.receiptHeaderAr">
            <textarea mkInput autosize id="ps-header-ar" dir="rtl" formControlName="receiptHeaderAr" rows="2" [attr.maxlength]="textMax"></textarea>
          </mk-field>
          <mk-field for="ps-header-en" [label]="'pos.settings.headerEn' | t" [control]="form.controls.receiptHeaderEn">
            <textarea mkInput autosize id="ps-header-en" dir="ltr" formControlName="receiptHeaderEn" rows="2" [attr.maxlength]="textMax"></textarea>
          </mk-field>
          <mk-field for="ps-footer-ar" [label]="'pos.settings.footerAr' | t" [control]="form.controls.receiptFooterAr">
            <textarea mkInput autosize id="ps-footer-ar" dir="rtl" formControlName="receiptFooterAr" rows="2" [attr.maxlength]="textMax"></textarea>
          </mk-field>
          <mk-field for="ps-footer-en" [label]="'pos.settings.footerEn' | t" [control]="form.controls.receiptFooterEn">
            <textarea mkInput autosize id="ps-footer-en" dir="ltr" formControlName="receiptFooterEn" rows="2" [attr.maxlength]="textMax"></textarea>
          </mk-field>
          <figure class="preview wide" [attr.aria-label]="'pos.settings.preview' | t">
            <figcaption>{{ 'pos.settings.preview' | t }}</figcaption>
            <div class="paper">
              @if (texts().headerAr) {
                <p dir="rtl">{{ texts().headerAr }}</p>
              }
              @if (texts().headerEn) {
                <p dir="ltr">{{ texts().headerEn }}</p>
              }
              <p class="lines" aria-hidden="true">{{ 'pos.settings.previewLines' | t }}</p>
              @if (texts().footerAr) {
                <p dir="rtl">{{ texts().footerAr }}</p>
              }
              @if (texts().footerEn) {
                <p dir="ltr">{{ texts().footerEn }}</p>
              }
            </div>
          </figure>
        </mk-form-section>
      </form>

      <section class="links" [attr.aria-label]="'pos.settings.more' | t">
        @for (link of links; track link.key) {
          <a *mkCan="link.permission; module: module" class="tile" [routerLink]="link.url">
            <mk-icon [name]="link.icon" [size]="22" />
            <span class="tile-text"><span class="tile-title">{{ 'pos.settings.links.' + link.key | t }}</span><span class="tile-hint">{{ 'pos.settings.linkHints.' + link.key | t }}</span></span>
            <mk-icon name="chevron-left" [size]="18" class="go" />
          </a>
        }
      </section>
    </mk-settings-page>
  `,
  styles: `
    .company { min-inline-size: 200px; }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
    .preview { display: grid; justify-items: center; gap: 8px; margin: 0; }
    .preview figcaption { justify-self: start; font: var(--mk-label-m); color: var(--mk-on-surface-variant); }
    .paper { display: grid; gap: 6px; inline-size: min(300px, 100%); padding: 14px 16px; border-radius: 4px; background: var(--mk-surface-container-lowest, var(--mk-card)); color: var(--mk-on-surface); border: 1px dashed var(--mk-outline); text-align: center; font: var(--mk-body-s); }
    .paper p { margin: 0; white-space: pre-line; overflow-wrap: anywhere; }
    .paper .lines { color: var(--mk-on-surface-variant); border-block: 1px dashed var(--mk-outline-variant); padding-block: 8px; }
    .links { display: grid; gap: 10px; grid-template-columns: repeat(auto-fill, minmax(min(260px, 100%), 1fr)); }
    .tile { display: flex; align-items: center; gap: 14px; padding: 14px 16px; border-radius: var(--mk-card-radius); background: var(--mk-card); color: var(--mk-on-surface); text-decoration: none; }
    :host-context([data-density='desktop']) .tile { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    .tile:hover { background: var(--mk-state-hover); }
    .tile:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; }
    .tile > mk-icon:first-child { color: var(--mk-primary); }
    .tile-text { display: grid; flex: 1; gap: 2px; min-inline-size: 0; }
    .tile-title { font: var(--mk-title-s); }
    .tile-hint { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    :host-context([dir='ltr']) .go { transform: scaleX(-1); }
  `,
})
export class PosSettingsPage {
  private readonly api = inject(PosApi);
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly confirm = inject(ConfirmService);

  protected readonly module = POS_MODULE;
  protected readonly links = POS_SETUP_LINKS;
  protected readonly textMax = TEXT_MAX;
  protected readonly companyId = signal<string | null>(null);
  protected readonly company = computed(() => this.companyId() ?? this.branches.company()?.id ?? null);
  protected readonly companyOptions = computed(() => this.branches.companies().map((c) => ({ value: c.id, label: this.i18n.name(c), hint: c.code })));
  protected readonly currency = computed(() => this.branches.companies().find((c) => c.id === this.company())?.baseCurrency ?? this.branches.company()?.baseCurrency ?? 'EGP');
  private readonly companyReady = toObservable(this.company).pipe(filter((id): id is string => !!id));
  protected readonly glModes = computed(() => GL_MODES.map((value) => ({ value, label: this.i18n.t(`pos.glMode.${value}`) })));

  protected readonly form = inject(FormBuilder).nonNullable.group({
    glMode: ['PerReceipt' as PosGlMode],
    allowOffline: [true],
    shiftAlertHours: [12 as number | null, [Validators.required, Validators.min(1), Validators.max(168)]],
    varianceAlertAmount: [50 as number | null, [Validators.required, Validators.min(0)]],
    customerCacheLimit: [5000 as number | null, [Validators.min(0), Validators.max(20000)]],
    receiptHeaderAr: ['', Validators.maxLength(TEXT_MAX)],
    receiptHeaderEn: ['', Validators.maxLength(TEXT_MAX)],
    receiptFooterAr: ['', Validators.maxLength(TEXT_MAX)],
    receiptFooterEn: ['', Validators.maxLength(TEXT_MAX)],
  });

  private readonly values = toSignal(this.form.valueChanges, { initialValue: this.form.getRawValue() });
  protected readonly glMode = computed(() => this.values().glMode ?? 'PerReceipt');
  protected readonly allowOffline = computed(() => this.values().allowOffline ?? true);
  protected readonly texts = computed(() => {
    const v = this.values();
    return { headerAr: v.receiptHeaderAr?.trim(), headerEn: v.receiptHeaderEn?.trim(), footerAr: v.receiptFooterAr?.trim(), footerEn: v.receiptFooterEn?.trim() };
  });

  protected readonly settings = settingsForm<PosSettingsDto>(this.form, {
    // The company of the session's branch once the branch context has loaded (a deep link may come first), or the one picked.
    load: async () => this.api.settings(await firstValueFrom(this.companyReady)),
    apply: (s) =>
      this.form.reset({
        glMode: s.glMode,
        allowOffline: s.allowOffline,
        shiftAlertHours: s.shiftAlertHours,
        varianceAlertAmount: s.varianceAlertAmount,
        customerCacheLimit: s.customerCacheLimit,
        receiptHeaderAr: s.receiptHeaderAr ?? '',
        receiptHeaderEn: s.receiptHeaderEn ?? '',
        receiptFooterAr: s.receiptFooterAr ?? '',
        receiptFooterEn: s.receiptFooterEn ?? '',
      }),
    save: () => this.api.saveSettings(this.company() ?? '', settingsBody(this.form.getRawValue())),
    canEdit: () => this.session.can('pos.setup.edit', POS_MODULE),
  });

  hasUnsavedChanges = () => this.settings.hasUnsavedChanges();

  protected async setCompany(id: string): Promise<void> {
    if (id === this.company()) return;
    if (this.settings.hasUnsavedChanges() && !(await this.confirm.ask({ titleKey: 'unsaved.title', messageKey: 'unsaved.message', acceptKey: 'unsaved.leave', danger: true }))) return;
    this.companyId.set(id);
    await this.settings.load();
  }
}
