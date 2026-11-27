import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { InventoryApi } from '../../../core/api/api-inventory';
import type { BarcodeSettingsDto, ScaleFormat, ScaleParseDto } from '../../../core/api/api-inventory.types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { NumberPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { SettingsPage, settingsForm } from '../../../shared/forms/settings-form';
import { Lookups } from '../../../shared/lookups/lookups';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import type { MenuItem } from '../../../shared/ui/menu';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { MkRadioGroup } from '../../../shared/ui/radio';
import { MkSwitch } from '../../../shared/ui/switch';
import { loadable } from '../../../shared/util/loadable';
import { INVENTORY_MODULE } from '../inventory.access';

/** An in-store prefix the server accepts: GS1 restricted circulation (02, 04, 20–29), two or three digits. Pure. */
export function isInStorePrefix(prefix: string): boolean {
  return /^\d{2,3}$/.test(prefix) && (prefix.startsWith('02') || prefix.startsWith('04') || prefix[0] === '2');
}

/** The parts of a scale label must add up to its length. Pure. */
export function scaleLengthOk(f: { prefix: string; itemCodeLength: number | null; valueLength: number | null; hasCheckDigit: boolean; totalLength: number | null }): boolean {
  return f.prefix.length + (f.itemCodeLength ?? 0) + (f.valueLength ?? 0) + (f.hasCheckDigit ? 1 : 0) === (f.totalLength ?? 0);
}

/** A sample label of a format: the prefix, an item code, a value and a check digit, so the user sees the parts. Pure. */
export function scaleSample(f: { prefix: string; itemCodeLength: number | null; valueLength: number | null; hasCheckDigit: boolean }): string {
  return `${f.prefix}${'I'.repeat(f.itemCodeLength ?? 0)}${'V'.repeat(f.valueLength ?? 0)}${f.hasCheckDigit ? 'C' : ''}`;
}

/**
 * Barcodes (P10, SPEC §5.8–§5.9): the in-store prefix new items' EAN-13 codes start with (and whether they get one on creation), filling the
 * items that have none, and the scale-label formats of each scale brand — prefix, item-code length, an embedded weight or price — with a
 * box to try a label.
 */
@Component({
  selector: 'mk-inv-barcodes-page',
  imports: [ReactiveFormsModule, TranslatePipe, NumberPipe, CanDirective, SettingsPage, FormSection, Field, EnterNext, DataGrid, GridCell, MkDialog, MkDialogFooter, MkButton, MkInput, MkNumberInput, MkRadioGroup, MkSwitch, Badge, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-settings-page [settings]="settings" [title]="'inventory.barcodes.title' | t" [subtitle]="'inventory.barcodes.hint' | t">
      <form [formGroup]="form" mkEnterNext (ngSubmit)="settings.save()" novalidate>
        <mk-form-section [title]="'inventory.barcodes.inStore' | t" [description]="'inventory.barcodes.inStoreHint' | t">
          <mk-field for="bc-prefix" [label]="'inventory.barcodes.prefix' | t" [hint]="'inventory.barcodes.prefixHint' | t" [control]="form.controls.inStorePrefix" patternKey="inventory.validation.PREFIX" required>
            <input mkInput id="bc-prefix" formControlName="inStorePrefix" dir="ltr" inputmode="numeric" maxlength="3" />
          </mk-field>
          <mk-switch formControlName="autoGenerate" [label]="'inventory.barcodes.auto' | t" />
          <div class="wide row" *mkCan="'inv.items.edit'; module: module">
            <button type="button" mkButton="outlined" [loading]="generating()" (click)="generate()"><mk-icon name="barcode" />{{ 'inventory.barcodes.fill' | t }}</button>
            <mk-switch [value]="includeUnits()" (valueChange)="includeUnits.set($event)" [label]="'inventory.barcodes.includeUnits' | t" />
          </div>
        </mk-form-section>
      </form>

      <section class="panel" aria-labelledby="bc-scales">
        <div class="head">
          <h2 id="bc-scales">{{ 'inventory.barcodes.scales' | t }}</h2>
          @if (canCreate()) {
            <button type="button" mkButton="tonal" size="sm" (click)="openFormat(null)"><mk-icon name="plus" />{{ 'inventory.barcodes.newFormat' | t }}</button>
          }
        </div>
        <p class="hint">{{ 'inventory.barcodes.scalesHint' | t }}</p>
        <mk-data-grid gridId="inv.scaleFormats" [rows]="formats.value() ?? []" [columns]="formatColumns()" [loading]="formats.loading()" [error]="formats.error()" [savedFilters]="null" [rowActions]="canEdit() ? formatActions : null" [clickable]="canEdit()" [emptyTitle]="'inventory.barcodes.noFormats' | t" (retry)="formats.load()" (rowClick)="openFormat($event)">
          <ng-template mkCell="isActive" let-row>
            <mk-badge [tone]="$any(row).isActive ? 'success' : 'neutral'">{{ ($any(row).isActive ? 'common.active' : 'common.inactive') | t }}</mk-badge>
          </ng-template>
        </mk-data-grid>
        <form class="try" (submit)="$event.preventDefault(); tryLabel()">
          <mk-field for="bc-try" class="grow" [label]="'inventory.barcodes.try' | t" [hint]="'inventory.barcodes.tryHint' | t">
            <input mkInput id="bc-try" [value]="sample()" (input)="sample.set($any($event.target).value)" dir="ltr" inputmode="numeric" />
          </mk-field>
          <button type="submit" mkButton="outlined" [loading]="trying()" [disabled]="!sample().trim()">{{ 'inventory.barcodes.read' | t }}</button>
        </form>
        @if (reading(); as r) {
          <p class="result" role="status">
            <mk-icon name="check-circle" [size]="16" />
            {{ 'inventory.barcodes.readAs' | t: { format: r.reading.formatCode, code: r.reading.itemCode } }}
            <bdi dir="ltr" class="mk-num">{{ r.reading.value | mkNumber: { maximumFractionDigits: 3 } }}</bdi>
            {{ (r.reading.valueKind === 'Weight' ? 'inventory.barcodes.weight' : 'inventory.barcodes.price') | t }}
            @if (!r.itemId) {
              <mk-badge tone="warning">{{ 'inventory.barcodes.noItem' | t }}</mk-badge>
            }
          </p>
        }
        @if (tryError()) {
          <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ tryError() }}</p>
        }
      </section>
    </mk-settings-page>

    <mk-dialog [(visible)]="editing" [header]="(current() ? 'inventory.barcodes.editFormat' : 'inventory.barcodes.newFormat') | t" width="36rem">
      <form id="mk-inv-scale" class="form" [formGroup]="formatForm" (ngSubmit)="saveFormat()" novalidate>
        <div class="two">
          <mk-field for="sf-code" [label]="'inventory.fields.code' | t" [control]="formatForm.controls.code" required><input mkInput id="sf-code" formControlName="code" dir="ltr" /></mk-field>
          <mk-field for="sf-ar" [label]="'inventory.fields.nameAr' | t" [control]="formatForm.controls.nameAr" required><input mkInput id="sf-ar" formControlName="nameAr" dir="rtl" lang="ar" /></mk-field>
          <mk-field for="sf-en" [label]="'inventory.fields.nameEn' | t" [control]="formatForm.controls.nameEn"><input mkInput id="sf-en" formControlName="nameEn" dir="ltr" lang="en" /></mk-field>
          <mk-field for="sf-prefix" [label]="'inventory.barcodes.scalePrefix' | t" [control]="formatForm.controls.prefix" required><input mkInput id="sf-prefix" formControlName="prefix" dir="ltr" inputmode="numeric" maxlength="3" /></mk-field>
          <mk-field for="sf-item" [label]="'inventory.barcodes.itemLength' | t" [control]="formatForm.controls.itemCodeLength"><mk-number-input inputId="sf-item" formControlName="itemCodeLength" [min]="1" [max]="8" showButtons /></mk-field>
          <mk-field for="sf-kind" [label]="'inventory.barcodes.valueKind' | t">
            <mk-radio-group inputId="sf-kind" formControlName="valueKind" appearance="segmented" [options]="valueKinds()" [ariaLabel]="'inventory.barcodes.valueKind' | t" />
          </mk-field>
          <mk-field for="sf-len" [label]="'inventory.barcodes.valueLength' | t" [control]="formatForm.controls.valueLength"><mk-number-input inputId="sf-len" formControlName="valueLength" [min]="3" [max]="7" showButtons /></mk-field>
          <mk-field for="sf-dec" [label]="'inventory.barcodes.valueDecimals' | t" [control]="formatForm.controls.valueDecimals"><mk-number-input inputId="sf-dec" formControlName="valueDecimals" [min]="0" [max]="6" showButtons /></mk-field>
          @if (formatForm.controls.valueKind.value === 'Weight') {
            <mk-field for="sf-unit" [label]="'inventory.barcodes.weightUnit' | t" [control]="formatForm.controls.weightUnitCode"><input mkInput id="sf-unit" formControlName="weightUnitCode" dir="ltr" /></mk-field>
          }
          <mk-field for="sf-total" [label]="'inventory.barcodes.totalLength' | t" [control]="formatForm.controls.totalLength"><mk-number-input inputId="sf-total" formControlName="totalLength" [min]="8" [max]="14" showButtons /></mk-field>
          <mk-switch formControlName="hasCheckDigit" [label]="'inventory.barcodes.checkDigit' | t" />
          <mk-switch formControlName="isActive" [label]="'common.active' | t" />
        </div>
        <p class="sample" [class.bad]="!lengthOk()"><bdi dir="ltr">{{ preview() }}</bdi> · {{ (lengthOk() ? 'inventory.barcodes.lengthOk' : 'inventory.barcodes.lengthBad') | t }}</p>
        @if (formatError()) {
          <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ formatError() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="editing.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="mk-inv-scale" mkButton="filled" [loading]="saving()">{{ 'common.save' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .row { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
    .panel { display: grid; gap: 12px; padding: 16px 20px; border-radius: var(--mk-card-radius); background: var(--mk-card); min-inline-size: 0; }
    :host-context([data-density='desktop']) .panel { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    .head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    h2 { margin: 0; font: var(--mk-title-m); font-weight: 600; }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .try { display: flex; flex-wrap: wrap; align-items: end; gap: 10px; }
    .try .grow { flex: 1 1 240px; }
    .result { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 0; font: var(--mk-body-m); }
    .form { display: grid; gap: 14px; }
    .two { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(180px, 100%), 1fr)); }
    .sample { margin: 0; font: var(--mk-body-m); color: var(--mk-on-surface-variant); letter-spacing: 0.08em; }
    .sample.bad { color: var(--mk-error); }
    .problem { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class BarcodesPage {
  private readonly api = inject(InventoryApi);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly session = inject(SessionService);
  private readonly lookups = inject(Lookups);

  protected readonly module = INVENTORY_MODULE;
  protected readonly formats = loadable(() => this.api.scaleFormats());
  protected readonly generating = signal(false);
  protected readonly includeUnits = signal(false);
  protected readonly sample = signal('');
  protected readonly trying = signal(false);
  protected readonly reading = signal<ScaleParseDto | null>(null);
  protected readonly tryError = signal<string | null>(null);
  protected readonly editing = signal(false);
  protected readonly current = signal<ScaleFormat | null>(null);
  protected readonly saving = signal(false);
  protected readonly formatError = signal<string | null>(null);
  private readonly tick = signal(0);

  protected readonly canCreate = computed(() => this.session.can('inv.setup.create', INVENTORY_MODULE));
  protected readonly canEdit = computed(() => this.session.can('inv.setup.edit', INVENTORY_MODULE));

  protected readonly form = inject(FormBuilder).nonNullable.group({ inStorePrefix: ['04', [Validators.required, Validators.pattern(/^(0[24]\d?|2\d{1,2})$/)]], autoGenerate: [true] });
  protected readonly settings = settingsForm<BarcodeSettingsDto>(this.form, {
    load: () => this.api.barcodeSettings(),
    apply: (s) => this.form.reset(s),
    save: () => this.api.saveBarcodeSettings(this.form.getRawValue()),
    canEdit: () => this.canEdit(),
  });
  hasUnsavedChanges = () => this.settings.hasUnsavedChanges();

  protected readonly formatForm = inject(FormBuilder).nonNullable.group({
    code: ['', [Validators.required, Validators.maxLength(30)]],
    nameAr: ['', [Validators.required, Validators.maxLength(200)]],
    nameEn: ['', Validators.maxLength(200)],
    prefix: ['2', [Validators.required, Validators.pattern(/^\d{1,3}$/)]],
    itemCodeLength: [5 as number | null],
    valueKind: ['Weight' as 'Weight' | 'Price'],
    valueLength: [5 as number | null],
    valueDecimals: [3 as number | null],
    hasCheckDigit: [true],
    totalLength: [13 as number | null],
    weightUnitCode: ['KG', Validators.maxLength(20)],
    isActive: [true],
  });
  protected readonly valueKinds = computed(() => (['Weight', 'Price'] as const).map((value) => ({ value, label: this.i18n.t(`inventory.barcodes.kinds.${value}`) })));
  protected readonly preview = computed(() => {
    this.tick();
    return scaleSample(this.formatForm.getRawValue());
  });
  protected readonly lengthOk = computed(() => {
    this.tick();
    return scaleLengthOk(this.formatForm.getRawValue());
  });
  protected readonly formatColumns = computed<GridColumn<ScaleFormat>[]>(() => [
    { field: 'code', headerKey: 'inventory.fields.code', ltr: true, sortable: true, mobile: 'meta', width: '120px' },
    { field: 'nameAr', headerKey: 'inventory.fields.name', value: (f) => this.i18n.name(f), sortable: true, mobile: 'title' },
    { field: 'prefix', headerKey: 'inventory.barcodes.scalePrefix', ltr: true, width: '90px' },
    { field: 'layout', headerKey: 'inventory.barcodes.layout', value: (f) => scaleSample(f), ltr: true, mobile: 'subtitle' },
    { field: 'valueKind', headerKey: 'inventory.barcodes.valueKind', value: (f) => this.i18n.t(`inventory.barcodes.kinds.${f.valueKind}`), groupable: true },
    { field: 'isActive', headerKey: 'common.status', type: 'custom', mobile: 'status', width: '110px' },
  ]);

  constructor() {
    this.formatForm.valueChanges.subscribe(() => this.tick.update((n) => n + 1));
    void this.formats.load();
  }

  protected async generate(): Promise<void> {
    if (!(await this.confirm.ask({ titleKey: 'inventory.barcodes.fillTitle', messageKey: 'inventory.barcodes.fillMessage', acceptKey: 'inventory.barcodes.fill' }))) return;
    this.generating.set(true);
    try {
      const made = await this.api.generateBarcodes(null, this.includeUnits());
      this.lookups.invalidate('items');
      this.notify.success('inventory.items.barcodesMade', { count: made.length });
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.generating.set(false);
    }
  }

  protected async tryLabel(): Promise<void> {
    this.trying.set(true);
    this.reading.set(null);
    this.tryError.set(null);
    try {
      this.reading.set(await this.api.parseScaleBarcode(this.sample().trim()));
    } catch (failure) {
      this.tryError.set(this.errors.describe(failure));
    } finally {
      this.trying.set(false);
    }
  }

  protected readonly formatActions = (f: ScaleFormat): MenuItem[] => [
    { label: this.i18n.t('common.edit'), icon: 'pencil', command: () => this.openFormat(f) },
    { label: this.i18n.t('common.delete'), icon: 'trash', danger: true, command: () => void this.removeFormat(f) },
  ];

  protected openFormat(f: ScaleFormat | null): void {
    this.current.set(f);
    this.formatError.set(null);
    this.formatForm.reset(
      f
        ? { code: f.code, nameAr: f.nameAr, nameEn: f.nameEn, prefix: f.prefix, itemCodeLength: f.itemCodeLength, valueKind: f.valueKind, valueLength: f.valueLength, valueDecimals: f.valueDecimals, hasCheckDigit: f.hasCheckDigit, totalLength: f.totalLength ?? 13, weightUnitCode: f.weightUnitCode ?? 'KG', isActive: f.isActive ?? true }
        : undefined,
    );
    if (f ? !this.canEdit() : !this.canCreate()) this.formatForm.disable();
    else this.formatForm.enable();
    this.editing.set(true);
  }

  protected async saveFormat(): Promise<void> {
    if (this.formatForm.invalid || !this.lengthOk()) {
      this.formatForm.markAllAsTouched();
      if (!this.lengthOk()) this.formatError.set(this.i18n.t('inventory.barcodes.lengthBad'));
      return;
    }
    const v = this.formatForm.getRawValue();
    const body = { ...v, nameEn: v.nameEn.trim() || null, itemCodeLength: v.itemCodeLength ?? 5, valueLength: v.valueLength ?? 5, valueDecimals: v.valueDecimals ?? 0, totalLength: v.totalLength ?? 13 };
    this.saving.set(true);
    this.formatError.set(null);
    try {
      const current = this.current();
      if (current) await this.api.updateScaleFormat(current.id, body);
      else await this.api.createScaleFormat(body);
      this.editing.set(false);
      this.notify.success('inventory.barcodes.formatSaved');
      await this.formats.load();
    } catch (failure) {
      if (!applyServerErrors(this.formatForm, failure)) this.formatError.set(this.errors.describe(failure));
    } finally {
      this.saving.set(false);
    }
  }

  private async removeFormat(f: ScaleFormat): Promise<void> {
    if (!(await this.confirm.ask({ titleKey: 'inventory.barcodes.deleteTitle', messageKey: 'inventory.barcodes.deleteMessage', params: { code: f.code }, acceptKey: 'common.delete', danger: true }))) return;
    try {
      await this.api.deleteScaleFormat(f.id);
      await this.formats.load();
    } catch (failure) {
      this.notify.error(failure);
    }
  }
}
