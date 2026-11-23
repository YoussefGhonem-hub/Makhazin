import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormArray, FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import type { CustomFieldInfo, CustomFieldType, CustomizableEntityDto, SaveCustomFieldRequest } from '../../../core/api/api-types';
import { CustomFieldsApi } from '../../../core/api/api-workspace';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { NamePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { MkButton, MkIconButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import type { MenuItem } from '../../../shared/ui/menu';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { Page } from '../../../shared/ui/page';
import { MkSelect } from '../../../shared/ui/select';
import { MkSwitch } from '../../../shared/ui/switch';
import { MK_TABS } from '../../../shared/ui/tabs';
import { loadable } from '../../../shared/util/loadable';

const TYPES: readonly CustomFieldType[] = ['Text', 'Number', 'Date', 'Select', 'Boolean'];
/** The server's rule for keys (Workspace/Api: SaveCustomFieldRequestValidator). */
export const FIELD_KEY = /^[a-z][a-zA-Z0-9_]{0,39}$/;

type OptionGroup = FormGroup<{ value: FormControl<string>; labelAr: FormControl<string>; labelEn: FormControl<string> }>;

/** A key from an English label: "PO number" → "poNumber". */
export function keyFromLabel(label: string): string {
  const words = label
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9 ]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const key = words.map((w, i) => (i === 0 ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1).toLowerCase())).join('');
  const clean = key.replace(/^[^a-z]+/, '');
  return clean.slice(0, 40);
}

/**
 * Settings → Custom fields (P4): extra fields the tenant adds to companies, branches and documents.
 * A field's key and type are fixed once created (values are stored under them); labels, list
 * options and where it shows can change. Removing a field hides it and keeps the stored values.
 */
@Component({
  selector: 'mk-custom-fields-page',
  imports: [
    ReactiveFormsModule,
    TranslatePipe,
    NamePipe,
    CanDirective,
    Page,
    DataGrid,
    GridCell,
    Badge,
    Icon,
    MkButton,
    MkIconButton,
    MkDialog,
    MkDialogFooter,
    Field,
    MkInput,
    MkNumberInput,
    MkSelect,
    MkSwitch,
    MK_TABS,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'nav.customFields' | t" [subtitle]="'fields.hint' | t">
      <button mkActions *mkCan="'workspace.customFields.create'" type="button" mkButton="filled" [disabled]="!entity()" (click)="openNew()">
        <mk-icon name="plus" [size]="18" />{{ 'fields.new' | t }}
      </button>
      @if (entities.value(); as list) {
        <mk-tabs [value]="entity() ?? ''" (valueChange)="selectEntity($event)">
          <mk-tab-list [ariaLabel]="'fields.entities' | t">
            @for (e of list; track e.entityType) {
              <mk-tab [value]="e.entityType">{{ e | mkName }}</mk-tab>
            }
          </mk-tab-list>
        </mk-tabs>
      }
      <mk-data-grid
        [gridId]="'custom-fields-' + (entity() ?? '')"
        [rows]="fields.value() ?? []"
        [columns]="columns()"
        [loading]="fields.loading() || entities.loading()"
        [error]="fields.error() ?? entities.error()"
        [emptyTitle]="'fields.empty' | t"
        [emptyMessage]="'fields.emptyHint' | t"
        [savedFilters]="null"
        [rowActions]="canEdit() ? rowActions : null"
        (retry)="reload()"
        (rowClick)="edit($event)"
      >
        <ng-template mkCell="key" let-row>
          <code dir="ltr" class="key">{{ $any(row).key }}</code>
        </ng-template>
        <ng-template mkCell="flags" let-row>
          <span class="flags">
            @if ($any(row).isRequired) {
              <mk-badge tone="warning">{{ 'fields.required' | t }}</mk-badge>
            }
            @if ($any(row).showInList) {
              <mk-badge>{{ 'fields.inList' | t }}</mk-badge>
            }
            @if ($any(row).showInPrint) {
              <mk-badge>{{ 'fields.inPrint' | t }}</mk-badge>
            }
            @if ($any(row).showInFilters) {
              <mk-badge>{{ 'fields.inFilters' | t }}</mk-badge>
            }
          </span>
        </ng-template>
      </mk-data-grid>
    </mk-page>

    <mk-dialog [(visible)]="editing" [header]="(current() ? 'fields.edit' : 'fields.new') | t" width="40rem" [dismissable]="!saving()">
      <form id="field-form" class="field-form" [formGroup]="form" (ngSubmit)="save()" novalidate>
        <div class="two">
          <mk-field for="labelAr" [label]="'fields.labelAr' | t" [control]="form.controls.labelAr" required>
            <input mkInput id="labelAr" formControlName="labelAr" dir="rtl" lang="ar" />
          </mk-field>
          <mk-field for="labelEn" [label]="'fields.labelEn' | t" [control]="form.controls.labelEn" required>
            <input mkInput id="labelEn" formControlName="labelEn" dir="ltr" lang="en" (blur)="suggestKey()" />
          </mk-field>
        </div>
        <div class="two">
          <mk-field for="key" [label]="'fields.key' | t" [hint]="(current() ? 'fields.keyFixed' : 'fields.keyHint') | t" [control]="form.controls.key" patternKey="validation.INVALID_KEY" required>
            <input mkInput id="key" formControlName="key" dir="ltr" autocomplete="off" spellcheck="false" />
          </mk-field>
          <mk-field for="type" [label]="'fields.type' | t" [hint]="current() ? ('fields.keyFixed' | t) : null">
            <mk-select inputId="type" formControlName="type" [options]="typeOptions()" />
          </mk-field>
        </div>
        @if (form.controls.type.value === 'Select') {
          <fieldset class="options" formArrayName="options">
            <legend>{{ 'fields.options' | t }}</legend>
            @for (option of options.controls; track option; let i = $index) {
              <div class="option" [formGroupName]="i">
                <mk-field [for]="'opt-value-' + i" [label]="'fields.optionValue' | t" [control]="option.controls.value">
                  <input mkInput [id]="'opt-value-' + i" formControlName="value" dir="ltr" />
                </mk-field>
                <mk-field [for]="'opt-ar-' + i" [label]="'fields.labelAr' | t" [control]="option.controls.labelAr">
                  <input mkInput [id]="'opt-ar-' + i" formControlName="labelAr" dir="rtl" lang="ar" />
                </mk-field>
                <mk-field [for]="'opt-en-' + i" [label]="'fields.labelEn' | t" [control]="option.controls.labelEn">
                  <input mkInput [id]="'opt-en-' + i" formControlName="labelEn" dir="ltr" lang="en" />
                </mk-field>
                <button type="button" mkIconButton class="remove" [label]="'fields.removeOption' | t" [disabled]="form.disabled" (click)="removeOption(i)"><mk-icon name="trash" /></button>
              </div>
            }
            @if (optionsError()) {
              <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ 'validation.OPTIONS_REQUIRED' | t }}</p>
            }
            @if (!form.disabled) {
              <button type="button" mkButton="text" size="sm" (click)="addOption()"><mk-icon name="plus" [size]="16" />{{ 'fields.addOption' | t }}</button>
            }
          </fieldset>
        }
        <div class="flags-edit">
          <mk-switch formControlName="isRequired" [label]="'fields.isRequired' | t" />
          <mk-switch formControlName="showInList" [label]="'fields.showInList' | t" />
          <mk-switch formControlName="showInPrint" [label]="'fields.showInPrint' | t" />
          <mk-switch formControlName="showInFilters" [label]="'fields.showInFilters' | t" />
        </div>
        <mk-field for="sortOrder" [label]="'fields.sortOrder' | t">
          <mk-number-input inputId="sortOrder" formControlName="sortOrder" [min]="0" [max]="999" showButtons />
        </mk-field>
        @if (saveError()) {
          <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ saveError() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="editing.set(false)">{{ 'common.cancel' | t }}</button>
        @if (canSave()) {
          <button type="submit" form="field-form" mkButton="filled" [loading]="saving()">{{ (current() ? 'common.save' : 'common.create') | t }}</button>
        }
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    mk-tabs { margin-block-end: 12px; }
    .key { font-family: ui-monospace, Consolas, monospace; font-size: 0.92em; color: var(--mk-on-surface-variant); }
    .flags { display: inline-flex; flex-wrap: wrap; gap: 4px; }
    /* Kept inside the screen: the dialog itself does not limit its height yet (UI kit, see report). */
    .field-form { display: grid; gap: 14px; max-block-size: calc(100dvh - 210px); overflow-y: auto; padding: 2px; margin: -2px; }
    .two { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(200px, 100%), 1fr)); }
    .options { display: grid; gap: 10px; margin: 0; padding: 12px; border: 1px solid var(--mk-outline-variant); border-radius: var(--mk-card-radius); }
    .options legend { padding-inline: 4px; font: var(--mk-label-l); }
    .option { display: grid; gap: 8px; grid-template-columns: minmax(0, 0.8fr) minmax(0, 1fr) minmax(0, 1fr) auto; align-items: end; }
    @media (max-width: 599px) { .option { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); } }
    .flags-edit { display: grid; gap: 10px; grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr)); }
    .problem { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class CustomFieldsPage implements OnInit {
  private readonly api = inject(CustomFieldsApi);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly session = inject(SessionService);
  private readonly fb = inject(FormBuilder).nonNullable;

  protected readonly entities = loadable<CustomizableEntityDto[]>(() => this.api.entities());
  protected readonly entity = signal<string | null>(null);
  protected readonly fields = loadable<CustomFieldInfo[]>(() => (this.entity() ? this.api.fields(this.entity()!) : Promise.resolve([])));

  protected readonly editing = signal(false);
  protected readonly current = signal<CustomFieldInfo | null>(null);
  protected readonly saving = signal(false);
  protected readonly saveError = signal<string | null>(null);
  protected readonly optionsError = signal(false);

  protected readonly canEdit = computed(() => this.session.can('workspace.customFields.edit'));
  protected readonly canSave = computed(() => this.session.can(this.current() ? 'workspace.customFields.edit' : 'workspace.customFields.create'));

  protected readonly form = this.fb.group({
    key: ['', [Validators.required, Validators.pattern(FIELD_KEY)]],
    labelAr: ['', [Validators.required, Validators.maxLength(100)]],
    labelEn: ['', [Validators.required, Validators.maxLength(100)]],
    type: this.fb.control<CustomFieldType>('Text'),
    options: this.fb.array<OptionGroup>([]),
    isRequired: [false],
    showInList: [true],
    showInPrint: [false],
    showInFilters: [false],
    sortOrder: this.fb.control<number | null>(0),
  });

  protected get options(): FormArray<OptionGroup> {
    return this.form.controls.options;
  }

  protected readonly typeOptions = computed(() => TYPES.map((t) => ({ value: t, label: this.i18n.t(`fields.types.${t}`) })));

  protected readonly columns = computed<GridColumn<CustomFieldInfo>[]>(() => [
    { field: 'label', headerKey: 'fields.label', value: (f) => (this.i18n.locale() === 'ar' ? f.labelAr : f.labelEn), mobile: 'title' },
    { field: 'key', headerKey: 'fields.key', mobile: 'meta', width: '180px' },
    { field: 'type', headerKey: 'fields.type', value: (f) => this.i18n.t(`fields.types.${f.type}`), mobile: 'subtitle', width: '140px', groupable: true },
    { field: 'flags', headerKey: 'fields.where', sortable: false, mobile: 'meta' },
    { field: 'sortOrder', headerKey: 'fields.sortOrder', type: 'number', width: '100px', mobile: 'none' },
  ]);

  protected readonly rowActions = (field: CustomFieldInfo): MenuItem[] => [
    { label: this.i18n.t('common.edit'), icon: 'pencil', command: () => this.edit(field) },
    { label: this.i18n.t('fields.deactivate'), icon: 'ban', danger: true, command: () => void this.deactivate(field) },
  ];

  async ngOnInit(): Promise<void> {
    await this.entities.load();
    const first = this.entities.value()?.[0]?.entityType ?? null;
    this.entity.set(first);
    await this.fields.load();
  }

  protected reload(): void {
    if (this.entities.error()) void this.ngOnInit();
    else void this.fields.load();
  }

  protected selectEntity(entityType: string): void {
    if (entityType === this.entity()) return;
    this.entity.set(entityType);
    void this.fields.load();
  }

  private optionGroup(value = '', labelAr = '', labelEn = ''): OptionGroup {
    return this.fb.group({
      value: this.fb.control(value, [Validators.required, Validators.maxLength(50)]),
      labelAr: this.fb.control(labelAr, [Validators.required, Validators.maxLength(100)]),
      labelEn: this.fb.control(labelEn, [Validators.required, Validators.maxLength(100)]),
    });
  }

  protected openNew(): void {
    this.current.set(null);
    this.options.clear();
    this.form.reset({ key: '', labelAr: '', labelEn: '', type: 'Text', isRequired: false, showInList: true, showInPrint: false, showInFilters: false, sortOrder: (this.fields.value()?.length ?? 0) * 10 });
    this.form.enable();
    this.saveError.set(null);
    this.optionsError.set(false);
    this.editing.set(true);
  }

  protected edit(field: CustomFieldInfo): void {
    this.current.set(field);
    this.options.clear();
    for (const o of field.options) this.options.push(this.optionGroup(o.value, o.labelAr, o.labelEn));
    this.form.reset({
      key: field.key,
      labelAr: field.labelAr,
      labelEn: field.labelEn,
      type: field.type,
      options: field.options,
      isRequired: field.isRequired,
      showInList: field.showInList,
      showInPrint: field.showInPrint,
      showInFilters: field.showInFilters,
      sortOrder: field.sortOrder,
    });
    this.form.enable();
    // The key and type are fixed once created (server: CANNOT_CHANGE).
    this.form.controls.key.disable();
    this.form.controls.type.disable();
    if (!this.canSave()) this.form.disable();
    this.saveError.set(null);
    this.optionsError.set(false);
    this.editing.set(true);
  }

  /** Proposes a key from the English label while the key is still empty. */
  protected suggestKey(): void {
    const key = this.form.controls.key;
    if (this.current() || key.value) return;
    const suggestion = keyFromLabel(this.form.controls.labelEn.value);
    if (suggestion) key.setValue(suggestion);
  }

  protected addOption(): void {
    this.options.push(this.optionGroup());
    this.optionsError.set(false);
  }

  protected removeOption(index: number): void {
    this.options.removeAt(index);
    this.options.markAsDirty();
  }

  protected async save(): Promise<void> {
    this.saveError.set(null);
    const v = this.form.getRawValue();
    const select = v.type === 'Select';
    this.optionsError.set(select && v.options.length === 0);
    // Options only count for lists; hidden option rows must not block other types.
    const invalid = Object.entries(this.form.controls).some(([name, control]) => (name === 'options' ? select && control.invalid : control.enabled && control.invalid));
    if (invalid || this.optionsError()) {
      this.form.markAllAsTouched();
      return;
    }
    const entity = this.entity();
    if (!entity) return;
    const body: SaveCustomFieldRequest = {
      entityType: entity,
      key: v.key.trim(),
      labelAr: v.labelAr.trim(),
      labelEn: v.labelEn.trim(),
      type: v.type,
      options: select ? v.options.map((o) => ({ value: o.value.trim(), labelAr: o.labelAr.trim(), labelEn: o.labelEn.trim() })) : null,
      isRequired: v.isRequired,
      showInList: v.showInList,
      showInPrint: v.showInPrint,
      showInFilters: v.showInFilters,
      sortOrder: v.sortOrder ?? 0,
    };
    this.saving.set(true);
    try {
      const current = this.current();
      if (current) await this.api.update(current.id, body);
      else await this.api.create(body);
      this.notify.success(current ? 'fields.saved' : 'fields.created');
      this.editing.set(false);
      await this.fields.load();
    } catch (error) {
      if (!applyServerErrors(this.form, error)) this.saveError.set(this.errors.describe(error));
    } finally {
      this.saving.set(false);
    }
  }

  protected async deactivate(field: CustomFieldInfo): Promise<void> {
    const label = this.i18n.locale() === 'ar' ? field.labelAr : field.labelEn;
    const ok = await this.confirm.ask({ titleKey: 'fields.deactivateTitle', messageKey: 'fields.deactivateMessage', params: { name: label }, acceptKey: 'fields.deactivate', danger: true });
    if (!ok) return;
    try {
      await this.api.deactivate(field.id);
      this.notify.success('fields.deactivated');
      await this.fields.load();
    } catch (error) {
      this.notify.error(error);
    }
  }
}
