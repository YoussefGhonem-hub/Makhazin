import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { InventoryApi } from '../../../core/api/api-inventory';
import type { LabelTemplateDto } from '../../../core/api/api-inventory.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { printBlob } from '../../../shared/report/report-page';
import { MkButton } from '../../../shared/ui/button';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { MkSelect } from '../../../shared/ui/select';

/**
 * Labels of what a document brought in (a receipt, an opening, a transfer, a warehouse receipt): as many as the quantity received, one per
 * serial. It asks for the template, the first free slot of a sheet already used, and prints the PDF.
 */
@Component({
  selector: 'mk-inv-label-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, MkDialog, MkDialogFooter, MkButton, MkSelect, MkNumberInput, Field, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="'inventory.labels.printOf' | t: { number: number() }" width="28rem">
      <form id="mk-inv-labels" class="form" [formGroup]="form" (ngSubmit)="print()" novalidate>
        <p class="hint">{{ 'inventory.labels.bySourceHint' | t }}</p>
        <mk-field for="lbl-template" [label]="'inventory.labels.template' | t" [control]="form.controls.templateId" required>
          <mk-select inputId="lbl-template" formControlName="templateId" [options]="templateOptions()" />
        </mk-field>
        @if (perPage() > 1) {
          <mk-field for="lbl-skip" [label]="'inventory.labels.skip' | t" [hint]="'inventory.labels.skipHint' | t" [control]="form.controls.skip">
            <mk-number-input inputId="lbl-skip" formControlName="skip" [min]="0" [max]="perPage() - 1" showButtons />
          </mk-field>
        }
        @if (error()) {
          <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ error() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="mk-inv-labels" mkButton="filled" [loading]="printing()" [disabled]="!templates().length"><mk-icon name="print" />{{ 'inventory.labels.print' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .problem { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class LabelDialog {
  private readonly api = inject(InventoryApi);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly context = inject(BranchContext);

  readonly visible = model(false);
  readonly sourceType = input.required<string>();
  readonly sourceId = input.required<string>();
  readonly number = input('');
  readonly branchId = input<string | null>(null);

  protected readonly templates = signal<LabelTemplateDto[]>([]);
  protected readonly printing = signal(false);
  protected readonly error = signal<string | null>(null);
  private readonly chosen = signal<string | null>(null);
  protected readonly form = inject(FormBuilder).nonNullable.group({ templateId: ['', Validators.required], skip: [0 as number | null] });

  protected readonly templateOptions = computed(() => this.templates().map((t) => ({ value: t.id, label: this.i18n.name(t), hint: t.code })));
  protected readonly perPage = computed(() => this.templates().find((t) => t.id === this.chosen())?.perPage ?? 1);

  constructor() {
    this.form.controls.templateId.valueChanges.subscribe((id) => this.chosen.set(id));
    effect(() => {
      if (this.visible()) untracked(() => void this.load());
    });
  }

  private async load(): Promise<void> {
    this.error.set(null);
    try {
      const list = (await this.api.labelTemplates()).filter((t) => t.isActive);
      this.templates.set(list);
      this.form.reset({ templateId: (list.find((t) => t.isDefault) ?? list[0])?.id ?? '', skip: 0 });
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    }
  }

  protected async print(): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    this.printing.set(true);
    this.error.set(null);
    try {
      const file = await this.api.printLabelsOf({
        sourceType: this.sourceType(),
        sourceId: this.sourceId(),
        templateId: v.templateId,
        branchId: this.branchId() ?? this.context.branch()?.id ?? null,
        skip: this.perPage() > 1 ? (v.skip ?? 0) : 0,
        language: this.i18n.locale(),
      });
      printBlob(file.blob);
      this.visible.set(false);
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.printing.set(false);
    }
  }
}
