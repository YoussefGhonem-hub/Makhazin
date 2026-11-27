import { ChangeDetectionStrategy, Component, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { InventoryApi } from '../../../core/api/api-inventory';
import type { ItemDto } from '../../../core/api/api-inventory.types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { MkButton } from '../../../shared/ui/button';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';

/** The code a variant gets when none is typed: the template's code and its values (what the server makes too). Pure. */
export function variantCode(templateCode: string, values: readonly (string | null | undefined)[]): string {
  return [templateCode, ...values.map((v) => v?.trim()).filter((v): v is string => !!v)].join('-').slice(0, 50);
}

/** A variant of a template item: a size, a colour or a pack size, with its own code, barcode, stock and cost. */
@Component({
  selector: 'mk-inv-variant-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, MkDialog, MkDialogFooter, MkButton, MkInput, Field, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="'inventory.items.addVariant' | t" width="32rem">
      <form id="mk-inv-variant" class="form" [formGroup]="form" (ngSubmit)="create()" novalidate>
        <p class="hint">{{ 'inventory.items.variantHint' | t }}</p>
        <div class="three">
          <mk-field for="v-size" [label]="'inventory.items.size' | t" [control]="form.controls.size"><input mkInput id="v-size" formControlName="size" dir="auto" /></mk-field>
          <mk-field for="v-color" [label]="'inventory.items.color' | t" [control]="form.controls.color"><input mkInput id="v-color" formControlName="color" dir="auto" /></mk-field>
          <mk-field for="v-pack" [label]="'inventory.items.packSize' | t" [control]="form.controls.packSize"><input mkInput id="v-pack" formControlName="packSize" dir="auto" /></mk-field>
        </div>
        <mk-field for="v-code" [label]="'inventory.fields.code' | t" [hint]="'inventory.items.variantCodeHint' | t: { code: suggested() }" [control]="form.controls.code">
          <input mkInput id="v-code" formControlName="code" dir="ltr" autocomplete="off" />
        </mk-field>
        <mk-field for="v-barcode" [label]="'inventory.fields.barcode' | t" [hint]="'inventory.items.variantBarcodeHint' | t" [control]="form.controls.barcode">
          <input mkInput id="v-barcode" formControlName="barcode" dir="ltr" autocomplete="off" />
        </mk-field>
        @if (error()) {
          <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ error() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="mk-inv-variant" mkButton="filled" [loading]="saving()">{{ 'common.create' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .three { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(130px, 100%), 1fr)); }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .problem { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class VariantDialog {
  private readonly api = inject(InventoryApi);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);

  readonly visible = model(false);
  readonly template = input.required<ItemDto>();
  readonly created = output<ItemDto>();

  protected readonly form = inject(FormBuilder).nonNullable.group({
    size: ['', Validators.maxLength(50)],
    color: ['', Validators.maxLength(50)],
    packSize: ['', Validators.maxLength(50)],
    code: ['', Validators.maxLength(50)],
    barcode: ['', Validators.maxLength(60)],
  });
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly suggested = signal('');

  constructor() {
    this.form.valueChanges.subscribe(() => {
      const v = this.form.getRawValue();
      this.suggested.set(variantCode(this.template().code, [v.size, v.color, v.packSize]));
    });
    effect(() => {
      if (this.visible()) untracked(() => {
        this.form.reset();
        this.error.set(null);
        this.suggested.set(this.template().code);
      });
    });
  }

  protected async create(): Promise<void> {
    const v = this.form.getRawValue();
    if (![v.size, v.color, v.packSize].some((x) => x.trim())) {
      this.error.set(this.i18n.t('inventory.items.variantNeedsValue'));
      return;
    }
    this.saving.set(true);
    this.error.set(null);
    try {
      const variant = await this.api.createVariant(this.template().id, {
        size: v.size.trim() || null,
        color: v.color.trim() || null,
        packSize: v.packSize.trim() || null,
        code: v.code.trim() || null,
        barcodes: v.barcode.trim() ? [{ barcode: v.barcode.trim(), isPrimary: true }] : null,
      });
      this.notify.success('inventory.items.variantCreated', { code: variant.code });
      this.visible.set(false);
      this.created.emit(variant);
    } catch (failure) {
      if (!applyServerErrors(this.form, failure)) this.error.set(this.errors.describe(failure));
    } finally {
      this.saving.set(false);
    }
  }
}
