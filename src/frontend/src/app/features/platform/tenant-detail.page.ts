import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { PlatformApi } from '../../core/api/api';
import type { ModuleDto, PlanDto, SubscriptionStatus, TenantDetailDto } from '../../core/api/api-types';
import { ErrorMessages, applyServerErrors } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, NumberPipe, TranslatePipe } from '../../core/i18n/pipes';
import { SupportSession } from '../../core/session/support-session.service';
import { Badge } from '../../shared/ui/chips';
import { ConfirmService } from '../../shared/ui/confirm';
import { Field } from '../../shared/ui/form/field';
import { FormSection } from '../../shared/ui/form/form-layout';
import { Icon } from '../../shared/ui/icon/icon';
import { Page } from '../../shared/ui/page';
import { SaveBar } from '../../shared/ui/save-bar';
import { Skeleton } from '../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../shared/ui/state-switcher';
import { SUBSCRIPTION_TONES, TENANT_TONES } from '../../shared/ui/status-tones';
import { SubmitButton, SubmitStatus } from '../../shared/ui/submit-button';
import { dirtyCounter } from '../../shared/util/loadable';
import { MkInput } from '../../shared/ui/input';
import { MkDialog } from '../../shared/ui/dialog';
import { MkSelect } from '../../shared/ui/select';
import { MkNumberInput } from '../../shared/ui/number-input';

const SUBSCRIPTION_STATUSES: SubscriptionStatus[] = ['Trial', 'Active', 'PastDue', 'Suspended', 'Cancelled'];

const toDateInput = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : '');
const fromDateInput = (value: string) => (value ? `${value}T00:00:00Z` : null);

/**
 * Platform → one tenant: its state, the subscription (plan, status, dates, user limit, add-ons —
 * manual activation until P49), suspend / reactivate, retry provisioning, and entering as support
 * when the owner has consented.
 */
@Component({
  selector: 'mk-tenant-detail-page',
  imports: [
    ReactiveFormsModule,
    MkDialog,
    MkNumberInput,
    MkInput,
    MkSelect,
    TranslatePipe,
    DatePipe,
    NumberPipe,
    Page,
    Badge,
    Icon,
    Field,
    FormSection,
    SaveBar,
    Skeleton,
    StateSwitcher,
    StateTemplate,
    SubmitButton,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './tenant-detail.page.html',
  styleUrl: './platform.scss',
})
export class TenantDetailPage implements OnInit {
  private readonly api = inject(PlatformApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly support = inject(SupportSession);
  private readonly i18n = inject(I18n);
  private readonly fb = inject(FormBuilder).nonNullable;

  readonly id = input.required<string>();

  protected readonly tenantTones = TENANT_TONES;
  protected readonly subscriptionTones = SUBSCRIPTION_TONES;
  protected readonly tenant = signal<TenantDetailDto | null>(null);
  protected readonly plans = signal<PlanDto[]>([]);
  protected readonly modules = signal<ModuleDto[]>([]);
  protected readonly loadError = signal<string | null>(null);
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.tenant() ? 'content' : 'loading'));
  protected readonly busy = signal<string | null>(null);

  protected readonly form = this.fb.group({
    planKey: ['', [Validators.required]],
    status: ['Trial' as SubscriptionStatus, [Validators.required]],
    trialEndsAt: [''],
    currentPeriodEnd: [''],
    userLimitOverride: [null as number | null, [Validators.min(1)]],
    addOnModules: [[] as string[]],
    notes: [''],
  });
  protected readonly dirty = dirtyCounter(this.form);
  protected readonly saveStatus = signal<SubmitStatus>('idle');
  protected readonly saveError = signal<string | null>(null);
  protected readonly failures = signal(0);

  protected readonly suspending = signal(false);
  protected readonly suspendForm = this.fb.group({ reason: ['', [Validators.required, Validators.maxLength(500)]] });
  protected readonly suspendStatus = signal<SubmitStatus>('idle');

  protected readonly planOptions = computed(() => this.plans().map((p) => ({ value: p.key, label: `${this.i18n.name(p)} (${p.key})` })));
  protected readonly statusOptions = computed(() => SUBSCRIPTION_STATUSES.map((s) => ({ value: s, label: this.i18n.t(`subscriptionStatus.${s}`) })));
  protected readonly moduleOptions = computed(() => this.modules().filter((m) => !m.isSystem).map((m) => ({ value: m.key, label: this.i18n.name(m) })));

  ngOnInit(): void {
    void this.load();
    void this.api.plans().then((p) => this.plans.set(p)).catch(() => undefined);
    void this.api.modules().then((m) => this.modules.set(m)).catch(() => undefined);
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    try {
      this.apply(await this.api.tenant(this.id()));
    } catch (error) {
      this.loadError.set(this.errors.describe(error));
    }
  }

  private apply(tenant: TenantDetailDto): void {
    this.tenant.set(tenant);
    const s = tenant.subscription;
    this.form.reset({
      planKey: s.planKey,
      status: s.status,
      trialEndsAt: toDateInput(s.trialEndsAt),
      currentPeriodEnd: toDateInput(s.currentPeriodEnd),
      userLimitOverride: s.userLimitOverride ?? null,
      addOnModules: [...s.addOnModules],
      notes: s.notes ?? '',
    });
    this.dirty.markPristine();
  }

  protected discard(): void {
    const tenant = this.tenant();
    if (tenant) this.apply(tenant);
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
    this.saveStatus.set('loading');
    try {
      await this.api.updateSubscription(this.id(), {
        planKey: v.planKey,
        status: v.status,
        trialEndsAt: fromDateInput(v.trialEndsAt),
        currentPeriodEnd: fromDateInput(v.currentPeriodEnd),
        userLimitOverride: v.userLimitOverride ?? null,
        addOnModules: v.addOnModules,
        notes: v.notes.trim() || null,
      });
      this.saveStatus.set('success');
      await this.load();
      setTimeout(() => this.saveStatus.set('idle'), 900);
    } catch (error) {
      this.saveStatus.set('idle');
      this.failures.update((n) => n + 1);
      if (!applyServerErrors(this.form, error)) this.saveError.set(this.errors.describe(error));
    }
  }

  protected async suspend(): Promise<void> {
    if (this.suspendForm.invalid) {
      this.suspendForm.markAllAsTouched();
      return;
    }
    this.suspendStatus.set('loading');
    try {
      await this.api.suspend(this.id(), this.suspendForm.getRawValue().reason.trim());
      this.suspendStatus.set('success');
      this.notify.success('platform.suspended');
      await this.load();
      setTimeout(() => {
        this.suspending.set(false);
        this.suspendStatus.set('idle');
        this.suspendForm.reset();
      }, 500);
    } catch (error) {
      this.suspendStatus.set('idle');
      this.notify.error(error);
    }
  }

  protected async reactivate(): Promise<void> {
    if (!(await this.confirm.ask({ titleKey: 'platform.reactivateTitle', messageKey: 'platform.reactivateMessage', acceptKey: 'platform.reactivate' }))) return;
    await this.run('reactivate', () => this.api.reactivate(this.id()), 'platform.reactivated');
  }

  protected async retry(): Promise<void> {
    await this.run('retry', () => this.api.retryProvisioning(this.id()), 'platform.provisioned');
  }

  protected async enterAsSupport(): Promise<void> {
    const tenant = this.tenant();
    if (!tenant) return;
    const ok = await this.confirm.ask({ titleKey: 'platform.supportTitle', messageKey: 'platform.supportMessage', params: { tenant: tenant.name }, acceptKey: 'platform.enterSupport' });
    if (!ok) return;
    this.busy.set('support');
    try {
      await this.support.enter(tenant.id);
    } catch (error) {
      this.notify.error(error);
    } finally {
      this.busy.set(null);
    }
  }

  private async run(key: string, action: () => Promise<void>, successKey: string): Promise<void> {
    this.busy.set(key);
    try {
      await action();
      this.notify.success(successKey);
      await this.load();
    } catch (error) {
      this.notify.error(error);
    } finally {
      this.busy.set(null);
    }
  }
}
