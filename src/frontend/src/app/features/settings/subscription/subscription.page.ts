import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { SubscriptionApi } from '../../../core/api/api';
import type { SubscriptionDto, SupportGrantDto } from '../../../core/api/api-types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { DatePipe, NumberPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { SessionService } from '../../../core/session/session.service';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { Field } from '../../../shared/ui/form/field';
import { FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { Skeleton } from '../../../shared/ui/skeleton';
import { SUBSCRIPTION_TONES } from '../../../shared/ui/status-tones';
import { StateSwitcher, StateTemplate } from '../../../shared/ui/state-switcher';
import { SubmitButton, SubmitStatus } from '../../../shared/ui/submit-button';
import { TicketCard } from '../../../shared/ui/ticket-card';
import { loadable } from '../../../shared/util/loadable';
import { MkInput } from '../../../shared/ui/input';
import { MkSelect } from '../../../shared/ui/select';
import { MkSwitch } from '../../../shared/ui/switch';

/**
 * Settings → Subscription (P1): the plan, its status and limits, the modules switched on, and —
 * for the owner only — consent for Makhazin support to enter the account for a limited time.
 */
@Component({
  selector: 'mk-subscription-page',
  imports: [ReactiveFormsModule, MkInput, MkSelect, MkSwitch, TranslatePipe, DatePipe, NumberPipe, Page, TicketCard, Badge, Icon, Skeleton, StateSwitcher, StateTemplate, FormSection, Field, SubmitButton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './subscription.page.html',
  styleUrl: './subscription.page.scss',
})
export class SubscriptionPage implements OnInit {
  private readonly api = inject(SubscriptionApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  protected readonly i18n = inject(I18n);
  protected readonly session = inject(SessionService);

  protected readonly subscription = loadable(() => this.api.subscription(), () => false);
  protected readonly grants = signal<SupportGrantDto[] | null>(null);
  protected readonly grantsError = signal<string | null>(null);
  protected readonly tones = SUBSCRIPTION_TONES;

  protected readonly planName = computed(() => {
    const s = this.subscription.value();
    return s ? (this.i18n.locale() === 'ar' ? s.planNameAr : s.planNameEn) : '';
  });
  protected readonly usage = computed(() => {
    const s = this.subscription.value();
    return s ? Math.min(100, Math.round((s.usersUsed / Math.max(1, s.maxUsers)) * 100)) : 0;
  });
  protected readonly seats = computed(() => {
    const s = this.subscription.value();
    return s ? Array.from({ length: Math.min(s.maxUsers, 12) }, (_, i) => i < s.usersUsed) : [];
  });
  protected readonly activeGrant = computed(() => this.grants()?.find((g) => g.isActive) ?? null);

  protected readonly hours = computed(() =>
    [1, 4, 8, 24, 72, 168].map((h) => ({ value: h, label: this.i18n.t('subscription.support.hours', { count: h }) })),
  );
  protected readonly grantForm = inject(FormBuilder).nonNullable.group({
    hours: [24, [Validators.required, Validators.min(1), Validators.max(168)]],
    reason: ['', [Validators.maxLength(500)]],
    allowChanges: [false],
  });
  protected readonly grantStatus = signal<SubmitStatus>('idle');

  ngOnInit(): void {
    void this.subscription.load();
    if (this.session.isOwner()) void this.loadGrants();
  }

  protected moduleName(key: string): string {
    const k = `modules.${key}`;
    return this.i18n.has(k) ? this.i18n.t(k) : key;
  }

  protected isAddOn(s: SubscriptionDto, key: string): boolean {
    return s.addOnModules.includes(key) && !s.planModules.includes(key);
  }

  protected async loadGrants(): Promise<void> {
    this.grantsError.set(null);
    try {
      this.grants.set(await this.api.supportGrants());
    } catch (error) {
      this.grantsError.set(this.errors.describe(error));
    }
  }

  protected async grant(): Promise<void> {
    if (this.grantForm.invalid) {
      this.grantForm.markAllAsTouched();
      return;
    }
    const v = this.grantForm.getRawValue();
    this.grantStatus.set('loading');
    try {
      const grant = await this.api.grantSupport({ hours: Number(v.hours), reason: v.reason.trim() || null, allowChanges: v.allowChanges });
      this.grantStatus.set('success');
      this.grants.update((list) => [grant, ...(list ?? [])]);
      this.notify.success('subscription.support.granted');
      setTimeout(() => {
        this.grantStatus.set('idle');
        this.grantForm.reset({ hours: 24, reason: '', allowChanges: false });
      }, 900);
    } catch (error) {
      this.grantStatus.set('idle');
      this.notify.error(error);
    }
  }

  protected async revoke(grant: SupportGrantDto): Promise<void> {
    const ok = await this.confirm.ask({ titleKey: 'subscription.support.revokeTitle', messageKey: 'subscription.support.revokeMessage', acceptKey: 'subscription.support.revoke', danger: true });
    if (!ok) return;
    try {
      await this.api.revokeSupport(grant.id);
      this.notify.success('subscription.support.revoked');
      await this.loadGrants();
    } catch (error) {
      this.notify.error(error);
    }
  }
}
