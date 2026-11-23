import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { FormBuilder, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { PlatformApi } from '../../core/api/api';
import type { ModuleDto, PlanDto, SavePlanRequest } from '../../core/api/api-types';
import { ErrorMessages, applyServerErrors } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { NamePipe, TranslatePipe } from '../../core/i18n/pipes';
import { Badge } from '../../shared/ui/chips';
import { Field } from '../../shared/ui/form/field';
import { EnterNext, FormLayout, FormSection } from '../../shared/ui/form/form-layout';
import { Page } from '../../shared/ui/page';
import { SaveBar } from '../../shared/ui/save-bar';
import { Skeleton } from '../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../shared/ui/state-switcher';
import { SubmitStatus } from '../../shared/ui/submit-button';
import { dirtyCounter } from '../../shared/util/loadable';
import { MkInput } from '../../shared/ui/input';
import { MkCheckbox } from '../../shared/ui/checkbox';
import { MkNumberInput } from '../../shared/ui/number-input';
import { MkSwitch } from '../../shared/ui/switch';

/** Create or change a plan: limits, trial, visibility and the business modules it includes. */
@Component({
  selector: 'mk-plan-editor-page',
  imports: [
    FormsModule,
    ReactiveFormsModule,
    MkCheckbox,
    MkNumberInput,
    MkInput,
    MkSwitch,
    TranslatePipe,
    NamePipe,
    Page,
    FormLayout,
    FormSection,
    Field,
    EnterNext,
    SaveBar,
    Skeleton,
    StateSwitcher,
    StateTemplate,
    Badge,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="isNew() ? ('platform.plans.new' | t) : (plan() | mkName)" [subtitle]="plan()?.key ?? null">
      <mk-state-switcher [state]="state()" [errorMessage]="loadError()" (retry)="load()">
        <ng-template mkState="loading">
          <div class="form-skeleton"><mk-skeleton height="260px" radius="18px" /><mk-skeleton height="160px" radius="18px" /></div>
        </ng-template>
        <ng-template mkState="content">
          <form [formGroup]="form" (ngSubmit)="save()" mkEnterNext novalidate>
            <mk-form-layout>
              <mk-form-section [title]="'platform.plans.details' | t">
                <mk-field for="key" [label]="'platform.plans.key' | t" [hint]="'platform.plans.keyHint' | t" [control]="form.controls.key" patternKey="validation.INVALID_PLAN_KEY" required>
                  <input mkInput id="key" formControlName="key" dir="ltr" autocapitalize="off" />
                </mk-field>
                <mk-field for="sortOrder" [label]="'platform.plans.order' | t" [control]="form.controls.sortOrder" required>
                  <mk-number-input inputId="sortOrder" formControlName="sortOrder" [useGrouping]="false" />
                </mk-field>
                <mk-field for="nameAr" [label]="'org.nameAr' | t" [control]="form.controls.nameAr" required>
                  <input mkInput id="nameAr" formControlName="nameAr" dir="rtl" lang="ar" />
                </mk-field>
                <mk-field for="nameEn" [label]="'org.nameEn' | t" [control]="form.controls.nameEn" required>
                  <input mkInput id="nameEn" formControlName="nameEn" dir="ltr" lang="en" />
                </mk-field>
                <mk-field for="descriptionAr" [label]="'roles.descriptionAr' | t" [control]="form.controls.descriptionAr">
                  <textarea mkInput id="descriptionAr" formControlName="descriptionAr" rows="2" dir="rtl" lang="ar"></textarea>
                </mk-field>
                <mk-field for="descriptionEn" [label]="'roles.descriptionEn' | t" [control]="form.controls.descriptionEn">
                  <textarea mkInput id="descriptionEn" formControlName="descriptionEn" rows="2" dir="ltr" lang="en"></textarea>
                </mk-field>
              </mk-form-section>

              <mk-form-section [title]="'platform.plans.limits' | t">
                <mk-field for="maxUsers" [label]="'platform.plans.maxUsers' | t" [control]="form.controls.maxUsers" required>
                  <mk-number-input inputId="maxUsers" formControlName="maxUsers" [min]="1" [max]="10000" />
                </mk-field>
                <mk-field for="trialDays" [label]="'platform.plans.trialDays' | t" [control]="form.controls.trialDays" required>
                  <mk-number-input inputId="trialDays" formControlName="trialDays" [min]="0" [max]="365" />
                </mk-field>
                <mk-field for="maxAttachmentMb" [label]="'platform.plans.maxAttachment' | t" [control]="form.controls.maxAttachmentMb" required>
                  <mk-number-input inputId="maxAttachmentMb" formControlName="maxAttachmentMb" [min]="1" [max]="500" />
                </mk-field>
                <mk-field for="storageQuotaMb" [label]="'platform.plans.storage' | t" [control]="form.controls.storageQuotaMb" required>
                  <mk-number-input inputId="storageQuotaMb" formControlName="storageQuotaMb" [min]="10" [max]="10000000" />
                </mk-field>
                <label class="mk-check-row"><mk-switch inputId="isActive" formControlName="isActive" />{{ 'common.active' | t }}</label>
                <label class="mk-check-row"><mk-switch inputId="isPublic" formControlName="isPublic" />{{ 'platform.plans.publicHint' | t }}</label>
              </mk-form-section>

              <mk-form-section [title]="'platform.plans.modules' | t" [description]="'platform.plans.modulesHint' | t">
                @for (m of modules(); track m.key) {
                  <label class="mk-check-row">
                    <mk-checkbox
                      [inputId]="'m-' + m.key"
                      [value]="m.isSystem || selected().has(m.key)"
                      [disabled]="m.isSystem"
                      (valueChange)="toggleModule(m.key, $event)"
                    />
                    <span dir="auto">{{ m | mkName }}</span>
                    @if (m.isSystem) {
                      <mk-badge>{{ 'platform.plans.always' | t }}</mk-badge>
                    }
                  </label>
                }
              </mk-form-section>
            </mk-form-layout>
            <mk-save-bar
              [visible]="isNew() || changes() > 0 || status() !== 'idle'"
              [dirty]="changes()"
              [status]="status()"
              [error]="saveError()"
              [failures]="failures()"
              [label]="isNew() ? ('platform.plans.newLabel' | t) : null"
              [saveLabel]="isNew() ? ('common.create' | t) : null"
              (save)="save()"
              (discard)="discard()"
            />
          </form>
        </ng-template>
      </mk-state-switcher>
    </mk-page>
  `,
  styleUrl: '../settings/settings-forms.scss',
})
export class PlanEditorPage implements OnInit {
  private readonly api = inject(PlatformApi);
  private readonly router = inject(Router);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);

  readonly id = input<string | null>(null);

  protected readonly isNew = computed(() => !this.id() || this.id() === 'new');
  protected readonly plan = signal<PlanDto | null>(null);
  protected readonly modules = signal<ModuleDto[]>([]);
  protected readonly loadError = signal<string | null>(null);
  protected readonly loaded = signal(false);
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.loaded() ? 'content' : 'loading'));

  protected readonly form = inject(FormBuilder).nonNullable.group({
    key: ['', [Validators.required, Validators.pattern(/^[a-z0-9-]{2,50}$/)]],
    nameAr: ['', [Validators.required, Validators.maxLength(100)]],
    nameEn: ['', [Validators.required, Validators.maxLength(100)]],
    descriptionAr: [''],
    descriptionEn: [''],
    maxUsers: [5, [Validators.required, Validators.min(1), Validators.max(10000)]],
    maxAttachmentMb: [10, [Validators.required, Validators.min(1), Validators.max(500)]],
    storageQuotaMb: [1024, [Validators.required, Validators.min(10), Validators.max(10_000_000)]],
    trialDays: [14, [Validators.required, Validators.min(0), Validators.max(365)]],
    isPublic: [true],
    isActive: [true],
    sortOrder: [0, [Validators.required]],
  });
  protected readonly dirty = dirtyCounter(this.form);
  protected readonly selected = signal<Set<string>>(new Set());
  private savedModules = new Set<string>();
  protected readonly moduleChanges = computed(() => {
    const now = this.selected();
    return [...now].filter((k) => !this.savedModules.has(k)).length + [...this.savedModules].filter((k) => !now.has(k)).length;
  });
  protected readonly changes = computed(() => this.dirty.count() + this.moduleChanges());
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly failures = signal(0);
  protected readonly saveError = signal<string | null>(null);

  async ngOnInit(): Promise<void> {
    await this.load();
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    try {
      const [modules, plan] = await Promise.all([this.api.modules(), this.isNew() ? Promise.resolve(null) : this.api.plan(this.id()!)]);
      this.modules.set(modules);
      if (plan) {
        this.apply(plan);
      } else {
        this.dirty.markPristine();
      }
      this.loaded.set(true);
    } catch (error) {
      this.loadError.set(this.errors.describe(error));
    }
  }

  private apply(plan: PlanDto): void {
    this.plan.set(plan);
    this.form.reset({
      key: plan.key,
      nameAr: plan.nameAr,
      nameEn: plan.nameEn,
      descriptionAr: plan.descriptionAr ?? '',
      descriptionEn: plan.descriptionEn ?? '',
      maxUsers: plan.maxUsers,
      maxAttachmentMb: plan.maxAttachmentMb,
      storageQuotaMb: plan.storageQuotaMb,
      trialDays: plan.trialDays,
      isPublic: plan.isPublic,
      isActive: plan.isActive,
      sortOrder: plan.sortOrder,
    });
    this.savedModules = new Set(plan.modules);
    this.selected.set(new Set(plan.modules));
    this.dirty.markPristine();
  }

  protected toggleModule(key: string, on: boolean): void {
    this.selected.update((set) => {
      const next = new Set(set);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  protected discard(): void {
    const plan = this.plan();
    if (plan) this.apply(plan);
    else void this.router.navigateByUrl('/platform/plans');
  }

  protected async save(): Promise<void> {
    this.saveError.set(null);
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.failures.update((n) => n + 1);
      return;
    }
    const v = this.form.getRawValue();
    const business = new Set(this.modules().filter((m) => !m.isSystem).map((m) => m.key));
    const body: SavePlanRequest = {
      ...v,
      key: v.key.trim(),
      nameAr: v.nameAr.trim(),
      nameEn: v.nameEn.trim(),
      descriptionAr: v.descriptionAr.trim() || null,
      descriptionEn: v.descriptionEn.trim() || null,
      modules: [...this.selected()].filter((k) => business.has(k)),
    };
    this.status.set('loading');
    try {
      const saved = this.isNew() ? await this.api.createPlan(body) : await this.api.updatePlan(this.id()!, body);
      this.status.set('success');
      this.apply(saved);
      setTimeout(() => this.status.set('idle'), 900);
      if (this.isNew()) {
        this.notify.success('platform.plans.created');
        await this.router.navigate(['/platform/plans', saved.id], { replaceUrl: true });
      }
    } catch (error) {
      this.status.set('idle');
      this.failures.update((n) => n + 1);
      if (!applyServerErrors(this.form, error)) this.saveError.set(this.errors.describe(error));
    }
  }
}
