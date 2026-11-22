import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { ApiError } from '../../core/api/api-error';
import { CustomFieldsApi } from '../../core/api/api-workspace';
import type { CustomFieldInfo } from '../../core/api/api-types';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { MkButton } from '../ui/button';
import { MkDatePicker } from '../ui/date-picker';
import { Field } from '../ui/form/field';
import { FormSection } from '../ui/form/form-layout';
import { MkInput } from '../ui/input';
import { MkNumberInput } from '../ui/number-input';
import type { SelectOption } from '../ui/options';
import { MkSelect } from '../ui/select';
import { MkSwitch } from '../ui/switch';

/** The value a field's control starts with, from what the server stored. */
export function initialValue(field: CustomFieldInfo, stored: unknown): unknown {
  switch (field.type) {
    case 'Boolean':
      return stored === true || stored === 'true';
    case 'Number': {
      if (stored === null || stored === undefined || stored === '') return null;
      const n = Number(stored);
      return Number.isFinite(n) ? n : null;
    }
    default:
      return stored === null || stored === undefined ? null : String(stored);
  }
}

/** What is sent: empty text becomes null; a date stays `yyyy-MM-dd`. */
export function outgoingValues(fields: CustomFieldInfo[], raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    const value = raw[field.key];
    out[field.key] = typeof value === 'string' ? value.trim() || null : (value ?? null);
  }
  return out;
}

/**
 * The tenant's own fields of a record (Settings → Custom fields): text, number, date, yes/no and
 * a choice from a list, required ones marked. Hidden when the record type has none.
 * - `standalone` (company, branch): its own card with a Save button;
 * - embedded (documents): the page calls `save(id)` after it saved the record.
 * Server errors (`customFields.<key>`: REQUIRED, INVALID_VALUE …) show on the field.
 */
@Component({
  selector: 'mk-custom-fields',
  imports: [ReactiveFormsModule, TranslatePipe, Field, FormSection, MkButton, MkInput, MkNumberInput, MkDatePicker, MkSwitch, MkSelect],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (fields().length) {
      <mk-form-section [title]="'customFields.title' | t" [description]="standalone() ? ('customFields.hint' | t) : null">
        <!-- Not a <form>: the section sits inside the record's own form (company, branch). -->
        <div class="contents" [formGroup]="form">
          @for (field of fields(); track field.id) {
            <mk-field [for]="id(field)" [label]="label(field)" [control]="form.controls[field.key]" [required]="field.isRequired">
              @switch (field.type) {
                @case ('Number') {
                  <mk-number-input [inputId]="id(field)" [formControlName]="field.key" [fractionDigits]="4" [readonly]="readonly()" />
                }
                @case ('Date') {
                  <mk-date-picker [inputId]="id(field)" [formControlName]="field.key" [readonly]="readonly()" />
                }
                @case ('Boolean') {
                  <mk-switch [inputId]="id(field)" [formControlName]="field.key" />
                }
                @case ('Select') {
                  <mk-select [inputId]="id(field)" [formControlName]="field.key" [options]="options(field)" [clearable]="!field.isRequired" />
                }
                @default {
                  <input mkInput [id]="id(field)" [formControlName]="field.key" [readonly]="readonly()" dir="auto" />
                }
              }
            </mk-field>
          }
          @if (standalone() && !readonly()) {
            <div class="actions wide">
              <button type="button" mkButton="filled" size="sm" [loading]="saving()" [disabled]="!dirty()" (click)="saveStandalone()">{{ 'customFields.save' | t }}</button>
            </div>
          }
        </div>
      </mk-form-section>
    }
  `,
  styles: `
    :host { display: block; }
    :host:empty { display: none; }
    .contents { display: contents; }
    .actions { display: flex; justify-content: flex-end; grid-column: 1 / -1; }
  `,
})
export class CustomFields {
  private readonly api = inject(CustomFieldsApi);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);

  readonly entityType = input.required<string>();
  /** The record; null while it is being created (values are saved with `save(id)` after). */
  readonly entityId = input<string | null>(null);
  readonly standalone = input(false);
  readonly readonly = input(false);
  readonly saved = output<void>();

  protected readonly fields = signal<CustomFieldInfo[]>([]);
  protected form = new FormGroup<Record<string, FormControl<unknown>>>({});
  protected readonly saving = signal(false);
  private readonly version = signal(0);
  protected readonly dirty = computed(() => {
    this.version();
    return this.form.dirty;
  });

  constructor() {
    effect(() => {
      const type = this.entityType();
      const id = this.entityId();
      untracked(() => void this.load(type, id));
    });
  }

  private async load(type: string, id: string | null): Promise<void> {
    try {
      const [fields, values] = await Promise.all([this.api.fields(type), id ? this.api.values(type, id) : Promise.resolve({} as Record<string, unknown>)]);
      const sorted = [...fields].sort((a, b) => a.sortOrder - b.sortOrder);
      const group = new FormGroup<Record<string, FormControl<unknown>>>({});
      for (const field of sorted) {
        group.addControl(field.key, new FormControl<unknown>(initialValue(field, values[field.key]), field.isRequired ? [Validators.required] : []));
      }
      if (this.readonly()) group.disable();
      group.valueChanges.subscribe(() => this.version.update((v) => v + 1));
      this.form = group;
      this.fields.set(sorted);
    } catch {
      // Custom fields are extra; a failure here must not break the page.
      this.fields.set([]);
    }
  }

  protected id(field: CustomFieldInfo): string {
    return `cf-${field.key}`;
  }

  protected label(field: CustomFieldInfo): string {
    return this.i18n.locale() === 'ar' ? field.labelAr : field.labelEn;
  }

  protected options(field: CustomFieldInfo): SelectOption<string>[] {
    return field.options.map((o) => ({ value: o.value, label: this.i18n.locale() === 'ar' ? o.labelAr : o.labelEn }));
  }

  /** True when the record type has fields to fill. */
  hasFields(): boolean {
    return this.fields().length > 0;
  }

  /** Checks the required fields; marks them touched so the errors show. */
  validate(): boolean {
    if (this.form.valid) return true;
    this.form.markAllAsTouched();
    this.version.update((v) => v + 1);
    return false;
  }

  /** Saves the values for the record (`id` once it exists). Resolves false with the errors shown. */
  async save(id = this.entityId()): Promise<boolean> {
    if (!id || !this.fields().length || this.readonly()) return true;
    if (!this.validate()) return false;
    try {
      await this.api.saveValues(this.entityType(), id, outgoingValues(this.fields(), this.form.getRawValue()));
      this.form.markAsPristine();
      this.version.update((v) => v + 1);
      return true;
    } catch (failure) {
      const error = ApiError.from(failure);
      let shown = false;
      for (const [path, codes] of Object.entries(error.fieldErrors)) {
        const key = path.replace(/^customFields\./i, '');
        const control = this.form.controls[key];
        if (control && codes.length) {
          control.setErrors({ server: codes[0] });
          control.markAsTouched();
          shown = true;
        }
      }
      if (!shown) this.notify.error(failure);
      this.version.update((v) => v + 1);
      return false;
    }
  }

  protected async saveStandalone(): Promise<void> {
    this.saving.set(true);
    try {
      if (await this.save()) {
        this.notify.success('customFields.saved');
        this.saved.emit();
      }
    } finally {
      this.saving.set(false);
    }
  }
}
