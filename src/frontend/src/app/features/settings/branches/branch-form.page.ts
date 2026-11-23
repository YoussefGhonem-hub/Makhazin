import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { OrganizationApi } from '../../../core/api/api';
import { ApiError } from '../../../core/api/api-error';
import type { BranchDto, CompanyDto, SaveBranchRequest } from '../../../core/api/api-types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { NamePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { CanDirective } from '../../../core/session/can.directive';
import { SessionService } from '../../../core/session/session.service';
import { ConfirmService } from '../../../shared/ui/confirm';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormLayout, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { Page } from '../../../shared/ui/page';
import { SaveBar } from '../../../shared/ui/save-bar';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../../shared/ui/state-switcher';
import { SubmitStatus } from '../../../shared/ui/submit-button';
import { dirtyCounter } from '../../../shared/util/loadable';
import { MkInput } from '../../../shared/ui/input';
import { MkSelect } from '../../../shared/ui/select';
import { MkSwitch } from '../../../shared/ui/switch';
import { CustomFields } from '../../../shared/document/custom-fields';

/** A branch (P1): code, names, address, and the tax registration and activity code e-invoicing uses later. */
@Component({
  selector: 'mk-branch-form-page',
  imports: [
    ReactiveFormsModule,
    MkInput,
    MkSelect,
    MkSwitch,
    TranslatePipe,
    NamePipe,
    Page,
    FormLayout,
    FormSection,
    Field,
    EnterNext,
    SaveBar,
    Icon,
    Skeleton,
    StateSwitcher,
    StateTemplate,
    CanDirective,
    CustomFields,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="isNew() ? ('org.branch.new' | t) : (branch() | mkName)" [subtitle]="branch()?.code ?? null">
      @if (!isNew() && branch()) {
        <button mkActions *mkCan="'org.branches.edit'" type="button" class="mk-btn mk-btn--danger-text" (click)="remove()">
          <mk-icon name="trash" [size]="18" />{{ 'common.delete' | t }}
        </button>
      }
      <mk-state-switcher [state]="state()" [errorMessage]="loadError()" (retry)="load()">
        <ng-template mkState="loading">
          <div class="form-skeleton"><mk-skeleton height="220px" radius="18px" /><mk-skeleton height="160px" radius="18px" /></div>
        </ng-template>
        <ng-template mkState="content">
          <form [formGroup]="form" (ngSubmit)="save()" mkEnterNext novalidate>
            <mk-form-layout>
              @if (conflict()) {
                <div class="conflict" role="alert">
                  <mk-icon name="exclamation-triangle" [size]="18" />
                  <span>{{ 'errors.CONCURRENCY_CONFLICT' | t }}</span>
                  <button type="button" class="mk-btn mk-btn--text mk-btn--sm" (click)="load()">{{ 'common.reload' | t }}</button>
                </div>
              }
              <mk-form-section [title]="'org.branch.identity' | t">
                <mk-field for="companyId" [label]="'org.company.label' | t" [control]="form.controls.companyId" required>
                  <mk-select inputId="companyId" formControlName="companyId" [options]="companyOptions()" [placeholder]="'org.company.pick' | t" />
                </mk-field>
                <mk-field for="code" [label]="'org.code' | t" [hint]="'org.codeHint' | t" [control]="form.controls.code" patternKey="validation.INVALID_CODE" required>
                  <input mkInput id="code" formControlName="code" dir="ltr" />
                </mk-field>
                <mk-field for="nameAr" [label]="'org.nameAr' | t" [control]="form.controls.nameAr" required>
                  <input mkInput id="nameAr" formControlName="nameAr" dir="rtl" lang="ar" />
                </mk-field>
                <mk-field for="nameEn" [label]="'org.nameEn' | t" [control]="form.controls.nameEn" required>
                  <input mkInput id="nameEn" formControlName="nameEn" dir="ltr" lang="en" />
                </mk-field>
                <mk-field for="isActive" [label]="'common.status' | t">
                  <label class="mk-check-row">
                    <mk-switch inputId="isActive" formControlName="isActive" />
                    {{ (form.controls.isActive.value ? 'common.active' : 'common.inactive') | t }}
                  </label>
                </mk-field>
              </mk-form-section>

              <mk-form-section [title]="'org.address' | t">
                <mk-field class="wide" for="address" [label]="'org.street' | t" [control]="form.controls.address">
                  <textarea mkInput id="address" formControlName="address" rows="2" dir="auto"></textarea>
                </mk-field>
                <mk-field for="city" [label]="'org.city' | t" [control]="form.controls.city">
                  <input mkInput id="city" formControlName="city" dir="auto" />
                </mk-field>
                <mk-field for="region" [label]="'org.region' | t" [control]="form.controls.region">
                  <input mkInput id="region" formControlName="region" dir="auto" />
                </mk-field>
                <mk-field for="postalCode" [label]="'org.postalCode' | t" [control]="form.controls.postalCode">
                  <input mkInput id="postalCode" formControlName="postalCode" dir="ltr" />
                </mk-field>
                <mk-field for="phone" [label]="'org.phone' | t" [control]="form.controls.phone">
                  <input mkInput id="phone" type="tel" formControlName="phone" dir="ltr" />
                </mk-field>
              </mk-form-section>

              <mk-form-section [title]="'org.branch.tax' | t" [description]="'org.branch.taxHint' | t">
                <mk-field for="taxRegistrationNumber" [label]="'org.taxRegistration' | t" [control]="form.controls.taxRegistrationNumber">
                  <input mkInput id="taxRegistrationNumber" formControlName="taxRegistrationNumber" dir="ltr" />
                </mk-field>
                <mk-field for="activityCode" [label]="'org.activityCode' | t" [control]="form.controls.activityCode">
                  <input mkInput id="activityCode" formControlName="activityCode" dir="ltr" />
                </mk-field>
              </mk-form-section>

              @if (branch(); as b) {
                <mk-custom-fields entityType="org.branch" [entityId]="b.id" [standalone]="true" [readonly]="!canEdit()" />
              }
            </mk-form-layout>
            <mk-save-bar
              [visible]="canEdit() && (isNew() || dirty.count() > 0 || status() !== 'idle')"
              [dirty]="dirty.count()"
              [status]="status()"
              [error]="saveError()"
              [failures]="failures()"
              [label]="isNew() ? ('org.branch.newLabel' | t) : null"
              [saveLabel]="isNew() ? ('common.create' | t) : null"
              (save)="save()"
              (discard)="discard()"
            />
          </form>
        </ng-template>
      </mk-state-switcher>
    </mk-page>
  `,
  styleUrl: '../settings-forms.scss',
})
export class BranchFormPage implements OnInit {
  private readonly api = inject(OrganizationApi);
  private readonly router = inject(Router);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);
  private readonly branchContext = inject(BranchContext);

  readonly id = input<string | null>(null);
  readonly company = input<string | null>(null);

  protected readonly isNew = computed(() => !this.id() || this.id() === 'new');
  protected readonly canEdit = computed(() => this.session.can(this.isNew() ? 'org.branches.create' : 'org.branches.edit'));
  protected readonly branch = signal<BranchDto | null>(null);
  protected readonly companies = signal<CompanyDto[]>([]);
  protected readonly loadError = signal<string | null>(null);
  protected readonly conflict = signal(false);
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.isNew() || this.branch() ? 'content' : 'loading'));

  protected readonly companyOptions = computed(() => this.companies().map((c) => ({ value: c.id, label: this.i18n.name(c) })));

  protected readonly form = inject(FormBuilder).nonNullable.group({
    companyId: ['', [Validators.required]],
    code: ['', [Validators.required, Validators.maxLength(20), Validators.pattern(/^[A-Za-z0-9_-]+$/)]],
    nameAr: ['', [Validators.required, Validators.maxLength(200)]],
    nameEn: ['', [Validators.required, Validators.maxLength(200)]],
    address: ['', [Validators.maxLength(500)]],
    city: ['', [Validators.maxLength(100)]],
    region: ['', [Validators.maxLength(100)]],
    postalCode: ['', [Validators.maxLength(20)]],
    phone: ['', [Validators.maxLength(30)]],
    taxRegistrationNumber: ['', [Validators.maxLength(30)]],
    activityCode: ['', [Validators.maxLength(20)]],
    isActive: [true],
  });
  protected readonly dirty = dirtyCounter(this.form);
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly failures = signal(0);
  protected readonly saveError = signal<string | null>(null);

  async ngOnInit(): Promise<void> {
    if (!this.canEdit()) this.form.disable();
    const companies = this.session.can('org.companies.view') ? await this.api.companies().catch(() => []) : [];
    this.companies.set(companies);
    if (this.isNew()) {
      const preset = this.company() ?? (companies.length === 1 ? companies[0].id : '');
      this.form.controls.companyId.setValue(preset);
      this.dirty.markPristine();
    } else {
      await this.load();
    }
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    this.conflict.set(false);
    try {
      this.apply(await this.api.branch(this.id()!));
    } catch (error) {
      this.loadError.set(this.errors.describe(error));
    }
  }

  private apply(b: BranchDto): void {
    this.branch.set(b);
    if (!this.companies().some((c) => c.id === b.companyId)) {
      // Without org.companies.view the list is empty: still show the branch's own company.
      this.companies.update((list) => [...list, { id: b.companyId, nameAr: '—', nameEn: '—' } as CompanyDto]);
    }
    this.form.reset({
      companyId: b.companyId,
      code: b.code,
      nameAr: b.nameAr,
      nameEn: b.nameEn,
      address: b.address ?? '',
      city: b.city ?? '',
      region: b.region ?? '',
      postalCode: b.postalCode ?? '',
      phone: b.phone ?? '',
      taxRegistrationNumber: b.taxRegistrationNumber ?? '',
      activityCode: b.activityCode ?? '',
      isActive: b.isActive,
    });
    this.dirty.markPristine();
  }

  protected discard(): void {
    const b = this.branch();
    if (b) this.apply(b);
    else void this.router.navigateByUrl('/settings/branches');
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
    const text = (s: string) => s.trim() || null;
    const body: SaveBranchRequest = {
      companyId: v.companyId,
      code: v.code.trim(),
      nameAr: v.nameAr.trim(),
      nameEn: v.nameEn.trim(),
      address: text(v.address),
      city: text(v.city),
      region: text(v.region),
      postalCode: text(v.postalCode),
      phone: text(v.phone),
      taxRegistrationNumber: text(v.taxRegistrationNumber),
      activityCode: text(v.activityCode),
      isActive: v.isActive,
      rowVersion: this.branch()?.rowVersion ?? null,
    };
    this.status.set('loading');
    try {
      const saved = this.isNew() ? await this.api.createBranch(body) : await this.api.updateBranch(this.id()!, body);
      this.status.set('success');
      this.apply(saved);
      this.branchContext.refresh();
      setTimeout(() => this.status.set('idle'), 900);
      if (this.isNew()) {
        this.notify.success('org.branch.created');
        await this.router.navigate(['/settings/branches', saved.id], { replaceUrl: true });
      }
    } catch (error) {
      this.status.set('idle');
      this.failures.update((n) => n + 1);
      if (ApiError.from(error).code === 'CONCURRENCY_CONFLICT') this.conflict.set(true);
      if (!applyServerErrors(this.form, error)) this.saveError.set(this.errors.describe(error));
    }
  }

  protected async remove(): Promise<void> {
    const b = this.branch();
    if (!b) return;
    const ok = await this.confirm.ask({ titleKey: 'org.branch.deleteTitle', messageKey: 'org.branch.deleteMessage', params: { name: this.i18n.name(b) }, acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.deleteBranch(b.id);
      this.notify.success('org.branch.deleted');
      this.branchContext.refresh();
      await this.router.navigateByUrl('/settings/branches');
    } catch (error) {
      this.notify.error(error);
    }
  }
}
