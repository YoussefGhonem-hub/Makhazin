import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, signal, untracked } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { ApiError } from '../../../core/api/api-error';
import { InventoryApi } from '../../../core/api/api-inventory';
import { ImportsApi } from '../../../core/api/api-workspace';
import type { components } from '../../../core/api/schema';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { saveBlob } from '../../../shared/data-grid/saved-filters';
import { MkButton } from '../../../shared/ui/button';
import { todayIso } from '../../../shared/ui/calendar';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { MkFileDrop, RejectedFile } from '../../../shared/ui/file-drop';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { Skeleton } from '../../../shared/ui/skeleton';
import { MkSwitch } from '../../../shared/ui/switch';

type ImportDefinitionDto = components['schemas']['ImportDefinitionDto'];
type ImportParameter = components['schemas']['ImportParameter'];

/** The API reads Excel and CSV, up to 10 MB. */
const ACCEPT = '.xlsx,.csv';
const MAX_BYTES = 10 * 1024 * 1024;

/**
 * Starts an import that needs values next to its file (the opening date of opening stock, the count of count lines): asks for them, uploads
 * the file with them, and hands over to the import wizard (/imports) at its next step, matching the columns.
 */
@Component({
  selector: 'mk-inv-import-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, MkDialog, MkDialogFooter, MkButton, MkInput, MkDatePicker, MkSwitch, MkFileDrop, Field, Icon, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="title()" width="34rem" [dismissable]="!uploading()">
      @if (definition(); as d) {
        <form class="form" [formGroup]="form" (ngSubmit)="$event.preventDefault()">
          <p class="hint">{{ 'inventory.imports.hint' | t }}</p>
          <button type="button" mkButton="text" size="sm" class="template" (click)="template()"><mk-icon name="download" [size]="16" />{{ 'inventory.imports.template' | t }}</button>
          @for (p of shown(); track p.key) {
            @switch (p.type) {
              @case ('Boolean') {
                <mk-switch [formControlName]="p.key" [label]="label(p)" />
              }
              @case ('Date') {
                <mk-field [for]="'imp-' + p.key" [label]="label(p)" [control]="form.controls[p.key]" [required]="p.required">
                  <mk-date-picker [inputId]="'imp-' + p.key" [formControlName]="p.key" [clearable]="!p.required" />
                </mk-field>
              }
              @default {
                <mk-field [for]="'imp-' + p.key" [label]="label(p)" [control]="form.controls[p.key]" [required]="p.required">
                  <input mkInput [id]="'imp-' + p.key" [formControlName]="p.key" dir="auto" />
                </mk-field>
              }
            }
          }
          <mk-file-drop [accept]="accept" [maxSize]="maxBytes" [disabled]="uploading()" [label]="'inventory.imports.drop' | t" icon="file-up" (files)="upload($event)" (rejected)="onRejected($event)" />
          @if (problem()) {
            <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ problem() }}</p>
          }
        </form>
      } @else if (problem()) {
        <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ problem() }}</p>
      } @else {
        <mk-skeleton height="160px" radius="14px" />
      }
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" [disabled]="uploading()" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .template { justify-self: start; }
    .problem { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class ImportDialog {
  private readonly api = inject(InventoryApi);
  private readonly imports = inject(ImportsApi);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly router = inject(Router);

  readonly visible = model(false);
  readonly importKey = input.required<string>();
  /** Values the page gives itself (the count's id): not asked for. */
  readonly fixed = input<Record<string, string>>({});

  protected readonly accept = ACCEPT;
  protected readonly maxBytes = MAX_BYTES;
  protected readonly definition = signal<ImportDefinitionDto | null>(null);
  protected readonly problem = signal<string | null>(null);
  protected readonly uploading = signal(false);
  protected form = new FormGroup<Record<string, FormControl<unknown>>>({});

  protected readonly shown = computed(() => (this.definition()?.parameters ?? []).filter((p) => !(p.key in this.fixed())));
  protected readonly title = computed(() => this.i18n.t('inventory.imports.title', { name: this.i18n.name(this.definition()) }));

  constructor() {
    effect(() => {
      if (this.visible()) untracked(() => void this.load());
    });
  }

  private async load(): Promise<void> {
    this.problem.set(null);
    this.definition.set(null);
    try {
      const definition = (await this.imports.definitions()).find((d) => d.key === this.importKey()) ?? null;
      if (!definition) {
        this.problem.set(this.i18n.t('errors.PERMISSION_DENIED'));
        return;
      }
      const group = new FormGroup<Record<string, FormControl<unknown>>>({});
      for (const p of definition.parameters) {
        if (p.key in this.fixed()) continue;
        group.addControl(p.key, new FormControl<unknown>(p.type === 'Date' && p.required ? todayIso() : p.type === 'Boolean' ? false : null, p.required ? [Validators.required] : []));
      }
      this.form = group;
      this.definition.set(definition);
    } catch (failure) {
      this.problem.set(this.errors.describe(failure));
    }
  }

  protected label(p: ImportParameter): string {
    return this.i18n.locale() === 'ar' ? p.labelAr : p.labelEn;
  }

  protected async template(): Promise<void> {
    try {
      const file = await this.imports.template(this.importKey(), this.i18n.locale());
      saveBlob(file.blob, file.fileName ?? `${this.importKey()}.xlsx`);
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  protected onRejected(files: RejectedFile[]): void {
    if (files.length) this.problem.set(this.errors.describe(new ApiError(400, files[0].reason === 'size' ? 'FILE_TOO_LARGE' : 'FILE_TYPE_NOT_ALLOWED')));
  }

  protected async upload(files: File[]): Promise<void> {
    const file = files[0];
    if (!file) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.problem.set(this.i18n.t('errors.VALIDATION_FAILED'));
      return;
    }
    const values: Record<string, string> = { ...this.fixed() };
    for (const [key, value] of Object.entries(this.form.getRawValue())) if (value !== null && value !== undefined && value !== '') values[key] = String(value);
    this.uploading.set(true);
    this.problem.set(null);
    try {
      const job = await this.api.startImport(this.importKey(), file, values);
      this.visible.set(false);
      await this.router.navigate(['/imports', this.importKey()], { queryParams: { job: job.id } });
    } catch (failure) {
      this.problem.set(this.errors.describe(failure));
    } finally {
      this.uploading.set(false);
    }
  }
}
