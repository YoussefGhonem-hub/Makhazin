import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormArray, FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { SalesApi } from '../../../core/api/api-sales';
import type { CommissionBasis, ItemGroupDto, RepDto, SaveRepRequest, TargetDto } from '../../../core/api/api-sales.types';
import { Notify } from '../../../core/errors/notify.service';
import { roundTo } from '../../../core/i18n/format';
import { I18n } from '../../../core/i18n/i18n.service';
import { MoneyPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SessionService } from '../../../core/session/session.service';
import { CustomFields } from '../../../shared/document/custom-fields';
import { UserPicker } from '../../../shared/pickers/pickers';
import { Lookups } from '../../../shared/lookups/lookups';
import { MkButton, MkIconButton } from '../../../shared/ui/button';
import { ConfirmService } from '../../../shared/ui/confirm';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormLayout, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkNumberInput } from '../../../shared/ui/number-input';
import type { SelectOption } from '../../../shared/ui/options';
import { Page } from '../../../shared/ui/page';
import { MkRadioGroup, type RadioOption } from '../../../shared/ui/radio';
import { SaveBar } from '../../../shared/ui/save-bar';
import { MkSelect } from '../../../shared/ui/select';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate } from '../../../shared/ui/state-switcher';
import { MkSwitch } from '../../../shared/ui/switch';
import { SALES_MODULE } from '../sales.access';
import { masterForm, type MasterForm } from '../shared/master-form';

type RateForm = FormGroup<{ itemGroupId: FormControl<string | null>; percent: FormControl<number | null> }>;

const rateForm = (itemGroupId: string | null = null, percent: number | null = null): RateForm =>
  new FormGroup({ itemGroupId: new FormControl<string | null>(itemGroupId, Validators.required), percent: new FormControl<number | null>(percent, [Validators.required, Validators.min(0), Validators.max(100)]) });

/**
 * A sales rep (`/sales/reps/new`, `/:id`, ADR 0014 §11): the user who is the rep (their own customers follow), the branch, the commission —
 * a percent of net sales (credit notes deducted) or of what is collected on their invoices, with rates per item group on the sales basis —
 * and the monthly targets per company in base currency, each month's achievement in the commissions report.
 */
@Component({
  selector: 'mk-sales-rep-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslatePipe,
    MoneyPipe,
    Page,
    FormLayout,
    FormSection,
    Field,
    EnterNext,
    MkInput,
    MkNumberInput,
    MkSelect,
    MkSwitch,
    MkRadioGroup,
    MkButton,
    MkIconButton,
    Icon,
    UserPicker,
    CustomFields,
    SaveBar,
    Skeleton,
    StateSwitcher,
    StateTemplate,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="title()" [subtitle]="record.value()?.code ?? null">
      @if (record.value(); as r) {
        <a mkActions mkButton="text" routerLink="/sales/reports/commissions" [queryParams]="{ rep: r.id }"><mk-icon name="target" />{{ 'sales.reps.achievement' | t }}</a>
      }
      @if (record.value() && canEdit()) {
        <button mkActions type="button" mkButton="danger-text" (click)="remove()"><mk-icon name="trash" />{{ 'common.delete' | t }}</button>
      }
      <mk-state-switcher [state]="record.state()" [errorMessage]="record.loadError()" (retry)="reload()">
        <ng-template mkState="loading">
          <div class="skeleton"><mk-skeleton height="220px" radius="18px" /><mk-skeleton height="200px" radius="18px" /></div>
        </ng-template>
        <ng-template mkState="content">
          <form class="stack" [formGroup]="form" (ngSubmit)="record.save()" mkEnterNext novalidate>
            <mk-form-layout>
              @if (record.conflict()) {
                <div class="banner" role="alert">
                  <mk-icon name="exclamation-triangle" [size]="18" /><span>{{ 'errors.CONCURRENCY_CONFLICT' | t }}</span>
                  <button type="button" mkButton="text" size="sm" (click)="reload()">{{ 'common.reload' | t }}</button>
                </div>
              }
              <mk-form-section [title]="'sales.reps.identity' | t">
                <mk-field for="code" [label]="'sales.masters.code' | t" [control]="form.controls.code" required>
                  <input mkInput id="code" formControlName="code" dir="ltr" autocapitalize="characters" />
                </mk-field>
                <mk-field for="isActive" [label]="'common.status' | t">
                  <mk-switch inputId="isActive" formControlName="isActive" [label]="(form.controls.isActive.value ? 'common.active' : 'common.inactive') | t" />
                </mk-field>
                <mk-field for="nameAr" [label]="'sales.masters.nameAr' | t" [control]="form.controls.nameAr" required>
                  <input mkInput id="nameAr" formControlName="nameAr" dir="rtl" lang="ar" />
                </mk-field>
                <mk-field for="nameEn" [label]="'sales.masters.nameEn' | t" [control]="form.controls.nameEn">
                  <input mkInput id="nameEn" formControlName="nameEn" dir="ltr" lang="en" />
                </mk-field>
                <mk-field for="userId" [label]="'sales.reps.user' | t" [hint]="'sales.reps.userHint' | t">
                  <mk-user-picker inputId="userId" formControlName="userId" clearable />
                </mk-field>
                <mk-field for="branchId" [label]="'sales.doc.branch' | t">
                  <mk-select inputId="branchId" formControlName="branchId" [options]="branchOptions()" clearable />
                </mk-field>
                <mk-field for="email" [label]="'sales.reps.email' | t" [control]="form.controls.email">
                  <input mkInput id="email" type="email" formControlName="email" dir="ltr" autocomplete="email" />
                </mk-field>
                <mk-field for="phone" [label]="'sales.reps.phone' | t" [control]="form.controls.phone">
                  <input mkInput id="phone" type="tel" formControlName="phone" dir="ltr" autocomplete="tel" />
                </mk-field>
              </mk-form-section>

              <mk-form-section [title]="'sales.reps.commission' | t" [description]="'sales.reps.commissionHint' | t">
                <mk-field class="wide" for="basis" [label]="'sales.reps.basisLabel' | t">
                  <mk-radio-group inputId="basis" formControlName="commissionBasis" appearance="segmented" [options]="bases()" [ariaLabel]="'sales.reps.basisLabel' | t" />
                </mk-field>
                <mk-field for="commissionPercent" [label]="'sales.reps.percent' | t" [control]="form.controls.commissionPercent" required>
                  <mk-number-input inputId="commissionPercent" formControlName="commissionPercent" [min]="0" [max]="100" [fractionDigits]="2" suffix="%" />
                </mk-field>
                @if (form.controls.commissionBasis.value === 'Sales') {
                  <div class="wide rates">
                    <div class="rates-head">
                      <span class="label">{{ 'sales.reps.rates' | t }}</span>
                      @if (canEdit()) {
                        <button type="button" mkButton="text" size="sm" (click)="addRate()"><mk-icon name="plus" />{{ 'sales.reps.addRate' | t }}</button>
                      }
                    </div>
                    @for (rate of form.controls.rates.controls; track $index; let i = $index) {
                      <div class="rate" [formGroup]="rate">
                        <mk-select formControlName="itemGroupId" [options]="groupOptions()" filter [ariaLabel]="'sales.discounts.itemGroup' | t" />
                        <mk-number-input formControlName="percent" [min]="0" [max]="100" [fractionDigits]="2" suffix="%" [ariaLabel]="'sales.reps.percent' | t" />
                        @if (canEdit()) {
                          <button type="button" mkIconButton [label]="'common.delete' | t" (click)="removeRate(i)"><mk-icon name="trash" /></button>
                        }
                      </div>
                    } @empty {
                      <p class="hint">{{ 'sales.reps.noRates' | t }}</p>
                    }
                  </div>
                }
              </mk-form-section>
            </mk-form-layout>
          </form>

          @if (record.value(); as r) {
            <section class="panel mk-panel targets" [attr.aria-label]="'sales.reps.targets' | t">
              <header class="targets-head">
                <h2>{{ 'sales.reps.targets' | t }}</h2>
                <mk-select inputId="target-year" [options]="years()" [value]="year()" (valueChange)="setYear($any($event))" [ariaLabel]="'sales.reps.year' | t" />
                @if (companyOptions().length > 1) {
                  <mk-select inputId="target-company" [options]="companyOptions()" [value]="targetCompany()" (valueChange)="targetCompany.set($any($event))" [ariaLabel]="'sales.priceLists.company' | t" />
                }
              </header>
              <p class="hint">{{ 'sales.reps.targetsHint' | t: { currency: baseCurrency() } }}</p>
              <div class="months">
                @for (m of months; track m) {
                  <mk-field [for]="'target-' + m" [label]="monthName(m)">
                    <mk-number-input [inputId]="'target-' + m" [formControl]="targets.at(m - 1)" [min]="0" [fractionDigits]="2" [readonly]="!canEdit()" />
                  </mk-field>
                }
              </div>
              <footer class="targets-foot">
                <span>{{ 'sales.reps.yearTotal' | t }} <bdi dir="ltr" class="mk-num">{{ yearTotal() | mkMoney: baseCurrency() }}</bdi></span>
                @if (canEdit()) {
                  <button type="button" mkButton="tonal" [loading]="savingTargets()" [disabled]="!targets.dirty" (click)="saveTargets(r)"><mk-icon name="save" />{{ 'sales.reps.saveTargets' | t }}</button>
                }
              </footer>
            </section>
            <mk-custom-fields entityType="sa.rep" [entityId]="r.id" [readonly]="!canEdit()" />
          }

          <mk-save-bar
            [visible]="canEdit() && (isNew() || record.dirty() > 0 || record.status() !== 'idle')"
            [dirty]="record.dirty()"
            [status]="record.status()"
            [error]="record.saveError()"
            [failures]="record.failures()"
            [label]="isNew() ? ('sales.reps.new' | t) : null"
            [saveLabel]="isNew() ? ('common.create' | t) : null"
            (save)="record.save()"
            (discard)="record.discard()"
          />
        </ng-template>
      </mk-state-switcher>
    </mk-page>
  `,
  styleUrl: '../pricing/pricing.scss',
  styles: `
    .rates { display: grid; gap: 8px; }
    .rates-head { display: flex; align-items: center; gap: 8px; }
    .rates-head .label { font: var(--mk-label-l); margin-inline-end: auto; }
    .rate { display: grid; grid-template-columns: minmax(180px, 2fr) minmax(110px, 1fr) auto; gap: 8px; align-items: center; }
    .targets { margin-block-start: 16px; }
    .targets-head { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
    .targets-head h2 { margin-inline-end: auto; }
    .months { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 12px; }
    .targets-foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; font: var(--mk-title-s); }
  `,
})
export class RepPage {
  private readonly api = inject(SalesApi);
  private readonly lookups = inject(Lookups);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly router = inject(Router);

  readonly id = input<string | null>(null);

  protected readonly months = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  protected readonly isNew = computed(() => !this.id() || this.id() === 'new');
  protected readonly canEdit = computed(() => this.session.can(this.isNew() ? 'sa.reps.create' : 'sa.reps.edit', SALES_MODULE));
  private readonly groups = signal<ItemGroupDto[]>([]);
  private readonly ratesDirty = signal(false);
  private readonly allTargets = signal<TargetDto[]>([]);
  protected readonly year = signal(new Date().getFullYear());
  protected readonly targetCompany = signal<string | null>(null);
  protected readonly savingTargets = signal(false);
  private readonly targetsTick = signal(0);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    code: ['', [Validators.required, Validators.maxLength(30)]],
    nameAr: ['', [Validators.required, Validators.maxLength(200)]],
    nameEn: ['', Validators.maxLength(200)],
    userId: new FormControl<string | null>(null),
    branchId: new FormControl<string | null>(null),
    email: ['', [Validators.email, Validators.maxLength(200)]],
    phone: ['', Validators.maxLength(30)],
    commissionBasis: ['Sales' as CommissionBasis],
    commissionPercent: new FormControl<number | null>(0, [Validators.required, Validators.min(0), Validators.max(100)]),
    isActive: [true],
    rates: new FormArray<RateForm>([]),
  });
  protected readonly targets = new FormArray(this.months.map(() => new FormControl<number | null>(null, Validators.min(0))));

  protected readonly bases = computed<RadioOption<CommissionBasis>[]>(() => {
    this.i18n.locale();
    return (['Sales', 'Collections'] as CommissionBasis[]).map((b) => ({ value: b, label: this.i18n.t(`sales.reps.basis.${b}`) }));
  });
  protected readonly branchOptions = computed<SelectOption<string>[]>(() => this.branches.activeBranches().map((b) => ({ value: b.id, label: this.i18n.name(b), icon: 'map-marker' })));
  protected readonly groupOptions = computed<SelectOption<string>[]>(() => this.groups().map((g) => ({ value: g.id, label: `${g.code} · ${this.i18n.name(g)}` })));
  protected readonly companyOptions = computed<SelectOption<string>[]>(() => this.branches.companies().map((c) => ({ value: c.id, label: this.i18n.name(c) })));
  protected readonly years = computed<SelectOption<number>[]>(() => {
    const now = new Date().getFullYear();
    return [now - 1, now, now + 1].map((y) => ({ value: y, label: String(y) }));
  });
  protected readonly baseCurrency = computed(() => this.branches.companies().find((c) => c.id === this.targetCompany())?.baseCurrency ?? this.branches.company()?.baseCurrency ?? 'EGP');
  protected readonly yearTotal = computed(() => {
    this.targetsTick();
    return roundTo(this.targets.controls.reduce((s, c) => s + (c.value ?? 0), 0), 2);
  });

  protected readonly record: MasterForm<RepDto> = masterForm<RepDto>(this.form, {
    load: () => this.api.rep(this.id()!),
    apply: (r) => this.apply(r),
    save: () => (this.record.value() ? this.api.updateRep(this.record.value()!.id, this.body()) : this.api.createRep(this.body())),
    created: (r) => void this.router.navigate(['/sales/reps', r.id], { replaceUrl: true }),
    extraDirty: this.ratesDirty,
  });
  protected readonly title = computed(() => (this.record.value() ? this.i18n.name(this.record.value()) : this.i18n.t('sales.reps.new')));

  constructor() {
    void this.api.itemGroups().then((g) => this.groups.set(g)).catch(() => undefined);
    effect(() => {
      const isNew = this.isNew();
      this.id();
      untracked(() => void this.record.load(isNew));
    });
    effect(() => {
      const company = this.branches.company()?.id ?? null;
      untracked(() => {
        if (!this.targetCompany()) this.targetCompany.set(company);
      });
    });
    // The months of the chosen year and company.
    effect(() => {
      const list = this.allTargets();
      const year = this.year();
      const company = this.targetCompany();
      untracked(() => {
        this.targets.reset(this.months.map((m) => list.find((t) => t.year === year && t.month === m && t.companyId === company)?.amount ?? null));
        this.targetsTick.update((n) => n + 1);
      });
    });
    this.targets.valueChanges.subscribe(() => this.targetsTick.update((n) => n + 1));
  }

  protected reload(): void {
    void this.record.load(this.isNew());
  }

  private apply(r: RepDto | null): void {
    this.form.reset({
      code: r?.code ?? '',
      nameAr: r?.nameAr ?? '',
      nameEn: r?.nameEn ?? '',
      userId: r?.userId ?? null,
      branchId: r?.branchId ?? null,
      email: r?.email ?? '',
      phone: r?.phone ?? '',
      commissionBasis: r?.commissionBasis ?? 'Sales',
      commissionPercent: r?.commissionPercent ?? 0,
      isActive: r?.isActive ?? true,
    });
    const rates = new FormArray<RateForm>((r?.rates ?? []).map((x) => rateForm(x.itemGroupId, x.percent)));
    this.form.setControl('rates', rates);
    rates.events.subscribe(() => this.ratesDirty.set(rates.dirty));
    this.ratesDirty.set(false);
    if (this.canEdit()) this.form.enable();
    else this.form.disable();
    if (r) void this.api.targets(r.id).then((t) => this.allTargets.set(t)).catch(() => this.allTargets.set([]));
    this.lookups.invalidate('reps');
  }

  private body(): SaveRepRequest {
    const v = this.form.getRawValue();
    return {
      code: v.code.trim(),
      nameAr: v.nameAr.trim(),
      nameEn: v.nameEn.trim() || null,
      userId: v.userId,
      branchId: v.branchId,
      email: v.email.trim() || null,
      phone: v.phone.trim() || null,
      commissionBasis: v.commissionBasis,
      commissionPercent: v.commissionPercent ?? 0,
      isActive: v.isActive,
      rates: v.commissionBasis === 'Sales' ? v.rates.filter((x) => x.itemGroupId && x.percent !== null).map((x) => ({ itemGroupId: x.itemGroupId!, percent: x.percent! })) : [],
      rowVersion: this.record.value()?.rowVersion ?? null,
    };
  }

  protected addRate(): void {
    this.form.controls.rates.push(rateForm());
    this.form.controls.rates.markAsDirty();
  }

  protected removeRate(index: number): void {
    this.form.controls.rates.removeAt(index);
    this.form.controls.rates.markAsDirty();
  }

  protected setYear(year: number): void {
    this.year.set(year);
  }

  protected monthName(month: number): string {
    return new Intl.DateTimeFormat(this.i18n.locale() === 'ar' ? 'ar-EG' : 'en-GB', { month: 'long' }).format(new Date(2000, month - 1, 1));
  }

  /** Saves the shown year's months (an empty or zero month is removed). */
  protected async saveTargets(rep: RepDto): Promise<void> {
    const companyId = this.targetCompany();
    if (!companyId || this.targets.invalid) return;
    this.savingTargets.set(true);
    try {
      const body = this.months.map((m, i) => ({ companyId, year: this.year(), month: m, amount: this.targets.at(i).value ?? 0 }));
      this.allTargets.set(await this.api.setTargets(rep.id, body));
      this.targets.markAsPristine();
      this.notify.success('sales.reps.targetsSaved');
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.savingTargets.set(false);
    }
  }

  protected async remove(): Promise<void> {
    const r = this.record.value();
    if (!r) return;
    const ok = await this.confirm.ask({ titleKey: 'sales.masters.deleteTitle', messageKey: 'sales.masters.deleteText', params: { name: this.i18n.name(r) }, acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.deleteRep(r.id);
      this.lookups.invalidate('reps');
      this.notify.success('sales.masters.deleted', { name: this.i18n.name(r) });
      await this.router.navigateByUrl('/sales/reps');
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  hasUnsavedChanges(): boolean {
    return this.canEdit() && (this.record.hasUnsavedChanges() || this.targets.dirty);
  }
}
