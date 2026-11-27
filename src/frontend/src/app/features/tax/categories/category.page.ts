import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { FormArray, FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { ApiError } from '../../../core/api/api-error';
import { TaxApi } from '../../../core/api/api-tax';
import type { TaxCategoryDto, TaxCodeDto, TaxSide } from '../../../core/api/api-tax.types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { NamePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { CustomFields } from '../../../shared/document/custom-fields';
import { warnBeforeUnload } from '../../../shared/forms/unsaved-changes';
import { MkButton, MkIconButton } from '../../../shared/ui/button';
import { todayIso } from '../../../shared/ui/calendar';
import { ConfirmService } from '../../../shared/ui/confirm';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormLayout, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import type { SelectOption } from '../../../shared/ui/options';
import { Page } from '../../../shared/ui/page';
import { SaveBar } from '../../../shared/ui/save-bar';
import { MkSelect } from '../../../shared/ui/select';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../../shared/ui/state-switcher';
import type { SubmitStatus } from '../../../shared/ui/submit-button';
import { MkSwitch } from '../../../shared/ui/switch';
import { dirtyCounter } from '../../../shared/util/loadable';
import { TAX, TAX_ENTITIES, TAX_MODULE } from '../tax.access';
import { categoryProblem, periodOn, rateText } from '../tax-rules';

type CodeLine = FormGroup<{ taxCodeId: FormControl<string | null>; direction: FormControl<TaxSide | null> }>;

const line = (taxCodeId: string | null = null, direction: TaxSide | null = null): CodeLine =>
  new FormGroup({ taxCodeId: new FormControl<string | null>(taxCodeId, Validators.required), direction: new FormControl<TaxSide | null>(direction) });

/**
 * A tax category (P8, ADR 0009 §2): the codes an item of the category is taxed with, per country, on
 * sales and purchases or on one side only (exempt on purchases, standard on sales). One VAT treatment
 * per country and side; withholding never belongs to an item.
 */
@Component({
  selector: 'mk-tax-category-page',
  imports: [ReactiveFormsModule, TranslatePipe, NamePipe, CanDirective, CustomFields, EnterNext, Field, FormLayout, FormSection, Icon, MkButton, MkIconButton, MkInput, MkSelect, MkSwitch, Page, SaveBar, Skeleton, StateSwitcher, StateTemplate],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="isNew() ? ('tax.categories.new' | t) : (category() | mkName)" [subtitle]="category()?.code ?? null">
      @if (category()) {
        <button mkActions *mkCan="perm(R.categories, 'edit'); module: M" type="button" mkButton="danger-text" (click)="remove()"><mk-icon name="trash" />{{ 'common.delete' | t }}</button>
      }
      <mk-state-switcher [state]="state()" [errorMessage]="loadError()" (retry)="load()">
        <ng-template mkState="loading"><mk-skeleton height="320px" radius="18px" /></ng-template>
        <ng-template mkState="content">
          <form [formGroup]="form" (ngSubmit)="save()" mkEnterNext novalidate>
            <mk-form-layout>
              @if (conflict()) {
                <div class="banner" role="alert">
                  <mk-icon name="exclamation-triangle" [size]="18" /><span>{{ 'errors.CONCURRENCY_CONFLICT' | t }}</span>
                  <button type="button" mkButton="text" size="sm" (click)="load()">{{ 'common.reload' | t }}</button>
                </div>
              }
              <mk-form-section [title]="'tax.categories.identity' | t">
                <mk-field for="code" [label]="'tax.codes.code' | t" [control]="form.controls.code" patternKey="validation.INVALID_CODE" required><input mkInput id="code" formControlName="code" dir="ltr" autocapitalize="characters" /></mk-field>
                <mk-field for="isActive" [label]="'common.status' | t"><label class="mk-check-row"><mk-switch inputId="isActive" formControlName="isActive" />{{ (form.controls.isActive.value ? 'common.active' : 'common.inactive') | t }}</label></mk-field>
                <mk-field for="nameAr" [label]="'org.nameAr' | t" [control]="form.controls.nameAr" required><input mkInput id="nameAr" formControlName="nameAr" dir="rtl" lang="ar" /></mk-field>
                <mk-field for="nameEn" [label]="'org.nameEn' | t" [control]="form.controls.nameEn"><input mkInput id="nameEn" formControlName="nameEn" dir="ltr" lang="en" /></mk-field>
                <mk-field class="wide" for="notes" [label]="'tax.common.notes' | t" [control]="form.controls.notes"><textarea mkInput autosize id="notes" formControlName="notes" rows="2" dir="auto"></textarea></mk-field>
              </mk-form-section>

              <mk-form-section [title]="'tax.categories.codes' | t" [description]="'tax.categories.codesHint' | t" [columns]="1">
                <ul class="codes" formArrayName="codes">
                  @for (row of form.controls.codes.controls; track row; let i = $index) {
                    <li [formGroupName]="i">
                      <mk-select [inputId]="'cat-code-' + i" formControlName="taxCodeId" filter [options]="codeOptions()" [placeholder]="'tax.categories.pickCode' | t" [ariaLabel]="('tax.codes.code' | t) + ' ' + (i + 1)" />
                      <mk-select [inputId]="'cat-dir-' + i" formControlName="direction" [options]="directionOptions()" [ariaLabel]="('tax.categories.side' | t) + ' ' + (i + 1)" />
                      @if (canEdit()) {
                        <button type="button" mkIconButton [label]="'tax.categories.removeCode' | t" (click)="removeLine(i)"><mk-icon name="trash" /></button>
                      }
                    </li>
                  } @empty {
                    <li class="none">{{ 'tax.categories.noCodes' | t }}</li>
                  }
                </ul>
                @if (canEdit()) {
                  <div><button type="button" mkButton="tonal" size="sm" (click)="addLine()"><mk-icon name="plus" />{{ 'tax.categories.addCode' | t }}</button></div>
                }
                @if (problem(); as p) {
                  <p class="error" role="alert"><mk-icon name="exclamation-triangle" [size]="16" />{{ 'tax.categories.problem.' + p | t }}</p>
                }
              </mk-form-section>

              <mk-custom-fields #customFields [entityType]="entityType" [entityId]="category()?.id ?? null" [readonly]="!canEdit()" />
            </mk-form-layout>
            <mk-save-bar
              [visible]="canEdit() && (isNew() || dirty.count() > 0 || status() !== 'idle')"
              [dirty]="dirty.count()"
              [status]="status()"
              [error]="saveError()"
              [failures]="failures()"
              [saveLabel]="isNew() ? ('common.create' | t) : null"
              (save)="save()"
              (discard)="discard()"
            />
          </form>
        </ng-template>
      </mk-state-switcher>
    </mk-page>
  `,
  styles: `
    .banner { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-radius: var(--mk-field-radius); background: var(--mk-danger); color: var(--mk-on-danger); }
    .banner span { flex: 1; }
    .codes { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }
    .codes li { display: grid; grid-template-columns: minmax(0, 2fr) minmax(140px, 1fr) auto; align-items: center; gap: 8px; }
    .codes .none { display: block; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
    .error { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-m); }
  `,
})
export class TaxCategoryPage {
  private readonly api = inject(TaxApi);
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly i18n = inject(I18n);
  private readonly customFields = viewChild<CustomFields>('customFields');

  readonly id = input<string | null>(null);

  protected readonly perm = perm;
  protected readonly R = TAX;
  protected readonly M = TAX_MODULE;
  protected readonly entityType = TAX_ENTITIES.category;

  protected readonly category = signal<TaxCategoryDto | null>(null);
  private readonly codes = signal<TaxCodeDto[]>([]);
  private readonly ready = signal(false);
  protected readonly loadError = signal<string | null>(null);
  protected readonly conflict = signal(false);
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly saveError = signal<string | null>(null);
  protected readonly failures = signal(0);
  private leaving = false;
  private readonly tick = signal(0);

  protected readonly isNew = computed(() => !this.id() || this.id() === 'new');
  protected readonly canEdit = computed(() => this.session.can(perm(TAX.categories, this.isNew() ? 'create' : 'edit'), TAX_MODULE));
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.ready() ? 'content' : 'loading'));

  private readonly fb = inject(FormBuilder);
  protected readonly form = this.fb.nonNullable.group({
    code: ['', [Validators.required, Validators.maxLength(30), Validators.pattern(/^[A-Za-z0-9_.-]+$/)]],
    nameAr: ['', [Validators.required, Validators.maxLength(200)]],
    nameEn: ['', Validators.maxLength(200)],
    isActive: [true],
    notes: ['', Validators.maxLength(1000)],
    codes: new FormArray<CodeLine>([]),
  });
  protected readonly dirty = dirtyCounter(this.form);

  protected readonly problem = computed(() => {
    this.tick();
    return categoryProblem(this.form.controls.codes.getRawValue(), this.codes());
  });
  protected readonly codeOptions = computed<SelectOption<string>[]>(() =>
    this.codes()
      .filter((c) => c.kind !== 'Withholding' && (c.isActive || this.form.controls.codes.getRawValue().some((l) => l.taxCodeId === c.id)))
      .map((c) => ({ value: c.id, label: `${c.code} · ${this.i18n.name(c)}`, hint: rateText(c, periodOn(c.rates, todayIso())?.rate), group: this.i18n.t(`countries.${c.country}`) })),
  );
  protected readonly directionOptions = computed<SelectOption<TaxSide | null>[]>(() => [
    { value: null, label: this.i18n.t('tax.categories.bothSides') },
    { value: 'Output', label: this.i18n.t('tax.direction.Output') },
    { value: 'Input', label: this.i18n.t('tax.direction.Input') },
  ]);

  constructor() {
    warnBeforeUnload(() => this.hasUnsavedChanges());
    this.form.valueChanges.subscribe(() => this.tick.update((n) => n + 1));
    effect(() => {
      this.id();
      untracked(() => void this.load());
    });
  }

  hasUnsavedChanges = (): boolean => !this.leaving && this.canEdit() && this.dirty.count() > 0;

  protected async load(): Promise<void> {
    this.loadError.set(null);
    this.conflict.set(false);
    try {
      const [codes, category] = await Promise.all([this.api.codes(null, null, true), this.isNew() ? Promise.resolve(null) : this.api.category(this.id()!)]);
      this.codes.set(codes);
      this.apply(category);
      this.ready.set(true);
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  private apply(c: TaxCategoryDto | null): void {
    this.category.set(c);
    this.form.reset({ code: c?.code ?? '', nameAr: c?.nameAr ?? '', nameEn: c?.nameEn ?? '', isActive: c?.isActive ?? true, notes: c?.notes ?? '' });
    this.form.setControl('codes', new FormArray<CodeLine>((c?.codes ?? []).map((x) => line(x.taxCodeId, x.direction ?? null))));
    if (this.canEdit()) this.form.enable();
    else this.form.disable();
    this.dirty.markPristine();
  }

  protected addLine(): void {
    this.form.controls.codes.push(line());
    this.form.markAsDirty();
  }

  protected removeLine(index: number): void {
    this.form.controls.codes.removeAt(index);
    this.form.markAsDirty();
  }

  protected discard(): void {
    const c = this.category();
    if (c || !this.isNew()) this.apply(c);
    else void this.router.navigateByUrl('/tax/categories');
    this.saveError.set(null);
  }

  protected async save(): Promise<void> {
    this.saveError.set(null);
    const fieldsOk = this.customFields()?.validate() ?? true;
    if (this.form.invalid || this.problem() || !fieldsOk) {
      this.form.markAllAsTouched();
      this.failures.update((n) => n + 1);
      this.saveError.set(this.problem() ? this.i18n.t(`tax.categories.problem.${this.problem()}`) : this.i18n.t('errors.VALIDATION_FAILED'));
      return;
    }
    const v = this.form.getRawValue();
    const body = {
      code: v.code.trim().toUpperCase(),
      nameAr: v.nameAr.trim(),
      nameEn: v.nameEn.trim() || null,
      isActive: v.isActive,
      notes: v.notes.trim() || null,
      codes: v.codes.map((c) => ({ taxCodeId: c.taxCodeId!, direction: c.direction })),
      rowVersion: this.category()?.rowVersion ?? null,
    };
    this.status.set('loading');
    this.conflict.set(false);
    try {
      const current = this.category();
      const saved = current ? await this.api.updateCategory(current.id, body) : await this.api.createCategory(body);
      await (this.customFields()?.save(saved.id) ?? Promise.resolve(true));
      this.status.set('success');
      setTimeout(() => this.status.set('idle'), 1000);
      this.notify.success('tax.categories.saved', { code: saved.code });
      if (current) this.apply(saved);
      else {
        this.leaving = true;
        await this.router.navigate(['/tax/categories', saved.id], { replaceUrl: true });
      }
    } catch (error) {
      this.status.set('idle');
      this.failures.update((n) => n + 1);
      const failure = ApiError.from(error);
      if (failure.code === 'CONCURRENCY_CONFLICT') this.conflict.set(true);
      if (failure.code === 'DUPLICATE_CODE') this.form.controls.code.setErrors({ server: 'DUPLICATE_CODE' });
      if (!applyServerErrors(this.form, failure) || failure.code !== 'VALIDATION_FAILED') this.saveError.set(this.errors.describe(failure));
      else this.saveError.set(this.i18n.t('errors.VALIDATION_FAILED'));
    }
  }

  protected async remove(): Promise<void> {
    const c = this.category();
    if (!c) return;
    const ok = await this.confirm.ask({ titleKey: 'tax.categories.deleteTitle', messageKey: 'tax.categories.deleteText', params: { code: c.code }, acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.deleteCategory(c.id);
      this.leaving = true;
      this.notify.success('tax.categories.deleted', { code: c.code });
      await this.router.navigateByUrl('/tax/categories');
    } catch (error) {
      this.notify.error(error);
    }
  }
}
