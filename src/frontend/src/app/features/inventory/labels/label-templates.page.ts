import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { ApiError } from '../../../core/api/api-error';
import { InventoryApi } from '../../../core/api/api-inventory';
import type { LabelTemplateDto, SaveLabelTemplateRequest } from '../../../core/api/api-inventory.types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { NumberPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { HasUnsavedChanges, warnBeforeUnload } from '../../../shared/forms/unsaved-changes';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormLayout, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import type { MenuItem } from '../../../shared/ui/menu';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { Page } from '../../../shared/ui/page';
import { MkRadioGroup } from '../../../shared/ui/radio';
import { SaveBar } from '../../../shared/ui/save-bar';
import { MkSelect } from '../../../shared/ui/select';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../../shared/ui/state-switcher';
import type { SubmitStatus } from '../../../shared/ui/submit-button';
import { MkSwitch } from '../../../shared/ui/switch';
import { dirtyCounter, loadable } from '../../../shared/util/loadable';
import { INVENTORY_MODULE } from '../inventory.access';

type Layout = Pick<SaveLabelTemplateRequest, 'media' | 'widthMm' | 'heightMm' | 'pageWidthMm' | 'pageHeightMm' | 'columns' | 'rows' | 'marginTopMm' | 'marginLeftMm' | 'gapXMm' | 'gapYMm' | 'fontSize'>;

/** Whether the labels, margins and gaps fit the page (the server's rule). Pure. */
export function layoutFits(t: Layout): boolean {
  const n = (v: number | undefined) => v ?? 0;
  if (n(t.widthMm) < 10 || n(t.widthMm) > 300 || n(t.heightMm) < 8 || n(t.heightMm) > 300 || n(t.fontSize) < 4 || n(t.fontSize) > 24) return false;
  if (t.media !== 'Sheet') return true;
  const columns = n(t.columns);
  const rows = n(t.rows);
  return (
    rows >= 1 && rows <= 40 && columns >= 1 && columns <= 10 &&
    n(t.marginLeftMm) + columns * n(t.widthMm) + (columns - 1) * n(t.gapXMm) <= n(t.pageWidthMm) + 1e-9 &&
    n(t.marginTopMm) + rows * n(t.heightMm) + (rows - 1) * n(t.gapYMm) <= n(t.pageHeightMm) + 1e-9
  );
}

/** The label templates (P10, SPEC §5.9): thermal rolls and label sheets, with what each label prints. */
@Component({
  selector: 'mk-inv-label-templates-page',
  imports: [RouterLink, TranslatePipe, CanDirective, Page, DataGrid, GridCell, MkButton, Badge, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'inventory.labels.templates' | t" [subtitle]="'inventory.labels.templatesHint' | t">
      <a *mkCan="'inv.labels.create'; module: module" mkActions mkButton="filled" routerLink="/inventory/settings/label-templates/new"><mk-icon name="plus" />{{ 'inventory.labels.newTemplate' | t }}</a>
      <mk-data-grid gridId="inv.labelTemplates" [rows]="templates.value() ?? []" [columns]="columns()" [loading]="templates.loading()" [error]="templates.error()" [rowActions]="canEdit() ? actions : null" [emptyTitle]="'inventory.labels.noTemplates' | t" (retry)="templates.load()" (rowClick)="open($event)">
        <ng-template mkCell="isDefault" let-row>
          @if ($any(row).isDefault) {
            <mk-badge tone="info">{{ 'inventory.labels.default' | t }}</mk-badge>
          }
          @if (!$any(row).isActive) {
            <mk-badge>{{ 'common.inactive' | t }}</mk-badge>
          }
        </ng-template>
      </mk-data-grid>
    </mk-page>
  `,
})
export class LabelTemplatesPage {
  private readonly api = inject(InventoryApi);
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly session = inject(SessionService);
  protected readonly module = INVENTORY_MODULE;
  protected readonly templates = loadable(() => this.api.labelTemplates());
  protected readonly canEdit = computed(() => this.session.can('inv.labels.edit', INVENTORY_MODULE));
  protected readonly columns = computed<GridColumn<LabelTemplateDto>[]>(() => [
    { field: 'code', headerKey: 'inventory.fields.code', ltr: true, sortable: true, mobile: 'meta', width: '130px' },
    { field: 'nameAr', headerKey: 'inventory.fields.name', value: (t) => this.i18n.name(t), sortable: true, filter: 'text', mobile: 'title' },
    { field: 'media', headerKey: 'inventory.labels.media', value: (t) => this.i18n.t(`inventory.labels.medias.${t.media}`), groupable: true, mobile: 'subtitle' },
    { field: 'size', headerKey: 'inventory.labels.size', value: (t) => `${t.widthMm} × ${t.heightMm} mm`, ltr: true },
    { field: 'perPage', headerKey: 'inventory.labels.perPage', type: 'number' },
    { field: 'codeKind', headerKey: 'inventory.labels.code', value: (t) => this.i18n.t(`inventory.labels.codes.${t.codeKind}`), groupable: true },
    { field: 'isDefault', headerKey: 'common.status', type: 'custom', mobile: 'status' },
  ]);

  constructor() {
    void this.templates.load();
  }

  protected open(t: LabelTemplateDto): void {
    void this.router.navigate(['/inventory/settings/label-templates', t.id]);
  }

  protected readonly actions = (t: LabelTemplateDto): MenuItem[] => [
    { label: this.i18n.t('common.edit'), icon: 'pencil', command: () => this.open(t) },
    { label: this.i18n.t('common.delete'), icon: 'trash', danger: true, command: () => void this.remove(t) },
  ];

  private async remove(t: LabelTemplateDto): Promise<void> {
    if (!(await this.confirm.ask({ titleKey: 'inventory.labels.deleteTitle', messageKey: 'inventory.labels.deleteMessage', params: { name: this.i18n.name(t) }, acceptKey: 'common.delete', danger: true }))) return;
    try {
      await this.api.deleteLabelTemplate(t.id);
      this.notify.success('inventory.labels.templateDeleted');
      await this.templates.load();
    } catch (failure) {
      this.notify.error(failure);
    }
  }
}

const FLAGS = ['showCodeText', 'showItemCode', 'showPrice', 'showBatch', 'showExpiry', 'showSerial', 'showVariant', 'showUnit', 'showBranch'] as const;

/** One label template: its size (a roll's label, or a sheet's grid), its code and what else it prints, with a sketch that follows. */
@Component({
  selector: 'mk-inv-label-template-page',
  imports: [ReactiveFormsModule, TranslatePipe, NumberPipe, Page, FormLayout, FormSection, Field, EnterNext, MkButton, MkInput, MkNumberInput, MkRadioGroup, MkSelect, MkSwitch, Icon, SaveBar, Skeleton, StateSwitcher, StateTemplate],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="title()" width="wide">
      <mk-state-switcher [state]="state()" [errorMessage]="loadError()" (retry)="load()">
        <ng-template mkState="loading"><mk-skeleton height="360px" radius="18px" /></ng-template>
        <ng-template mkState="content">
          <div class="layout">
            <form [formGroup]="form" mkEnterNext (ngSubmit)="save()" novalidate>
              <mk-form-layout>
                @if (conflict()) {
                  <div class="banner" role="alert"><mk-icon name="exclamation-triangle" [size]="18" /><span>{{ 'errors.CONCURRENCY_CONFLICT' | t }}</span><button type="button" mkButton="text" size="sm" (click)="load()">{{ 'common.reload' | t }}</button></div>
                }
                <mk-form-section [title]="'inventory.labels.general' | t">
                  <mk-field for="t-code" [label]="'inventory.fields.code' | t" [control]="form.controls.code" required><input mkInput id="t-code" formControlName="code" dir="ltr" /></mk-field>
                  <mk-field for="t-ar" [label]="'inventory.fields.nameAr' | t" [control]="form.controls.nameAr" required><input mkInput id="t-ar" formControlName="nameAr" dir="rtl" lang="ar" /></mk-field>
                  <mk-field for="t-en" [label]="'inventory.fields.nameEn' | t" [control]="form.controls.nameEn"><input mkInput id="t-en" formControlName="nameEn" dir="ltr" lang="en" /></mk-field>
                  <mk-field for="t-media" [label]="'inventory.labels.media' | t">
                    <mk-radio-group inputId="t-media" formControlName="media" appearance="segmented" [options]="medias()" [ariaLabel]="'inventory.labels.media' | t" />
                  </mk-field>
                  <mk-switch formControlName="isDefault" [label]="'inventory.labels.makeDefault' | t" />
                  <mk-switch formControlName="isActive" [label]="'common.active' | t" />
                </mk-form-section>
                <mk-form-section [title]="'inventory.labels.sizeTitle' | t" [description]="'inventory.labels.sizeHint' | t">
                  <mk-field for="t-w" [label]="'inventory.labels.width' | t" [control]="form.controls.widthMm"><mk-number-input inputId="t-w" formControlName="widthMm" [min]="10" [max]="300" [fractionDigits]="1" suffix="mm" /></mk-field>
                  <mk-field for="t-h" [label]="'inventory.labels.height' | t" [control]="form.controls.heightMm"><mk-number-input inputId="t-h" formControlName="heightMm" [min]="8" [max]="300" [fractionDigits]="1" suffix="mm" /></mk-field>
                  @if (form.controls.media.value === 'Sheet') {
                    <mk-field for="t-pw" [label]="'inventory.labels.pageWidth' | t" [control]="form.controls.pageWidthMm"><mk-number-input inputId="t-pw" formControlName="pageWidthMm" [min]="10" [fractionDigits]="1" suffix="mm" /></mk-field>
                    <mk-field for="t-ph" [label]="'inventory.labels.pageHeight' | t" [control]="form.controls.pageHeightMm"><mk-number-input inputId="t-ph" formControlName="pageHeightMm" [min]="10" [fractionDigits]="1" suffix="mm" /></mk-field>
                    <mk-field for="t-cols" [label]="'inventory.labels.columns' | t" [control]="form.controls.columns"><mk-number-input inputId="t-cols" formControlName="columns" [min]="1" [max]="10" showButtons /></mk-field>
                    <mk-field for="t-rows" [label]="'inventory.labels.rows' | t" [control]="form.controls.rows"><mk-number-input inputId="t-rows" formControlName="rows" [min]="1" [max]="40" showButtons /></mk-field>
                    <mk-field for="t-mt" [label]="'inventory.labels.marginTop' | t" [control]="form.controls.marginTopMm"><mk-number-input inputId="t-mt" formControlName="marginTopMm" [min]="0" [fractionDigits]="1" suffix="mm" /></mk-field>
                    <mk-field for="t-ml" [label]="'inventory.labels.marginSide' | t" [control]="form.controls.marginLeftMm"><mk-number-input inputId="t-ml" formControlName="marginLeftMm" [min]="0" [fractionDigits]="1" suffix="mm" /></mk-field>
                    <mk-field for="t-gx" [label]="'inventory.labels.gapX' | t" [control]="form.controls.gapXMm"><mk-number-input inputId="t-gx" formControlName="gapXMm" [min]="0" [fractionDigits]="1" suffix="mm" /></mk-field>
                    <mk-field for="t-gy" [label]="'inventory.labels.gapY' | t" [control]="form.controls.gapYMm"><mk-number-input inputId="t-gy" formControlName="gapYMm" [min]="0" [fractionDigits]="1" suffix="mm" /></mk-field>
                  }
                  @if (!fits()) {
                    <p class="problem wide" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ 'inventory.labels.doesNotFit' | t }}</p>
                  }
                </mk-form-section>
                <mk-form-section [title]="'inventory.labels.contentTitle' | t">
                  <mk-field for="t-name" [label]="'inventory.labels.nameMode' | t">
                    <mk-select inputId="t-name" formControlName="nameMode" [options]="nameModes()" />
                  </mk-field>
                  <mk-field for="t-codekind" [label]="'inventory.labels.code' | t" [hint]="'inventory.labels.codeHint.' + form.controls.codeKind.value | t">
                    <mk-select inputId="t-codekind" formControlName="codeKind" [options]="codeKinds()" />
                  </mk-field>
                  <mk-field for="t-font" [label]="'inventory.labels.fontSize' | t" [control]="form.controls.fontSize"><mk-number-input inputId="t-font" formControlName="fontSize" [min]="4" [max]="24" [fractionDigits]="1" suffix="pt" /></mk-field>
                  <div class="flags wide">
                    @for (flag of flags; track flag) {
                      <mk-switch [formControlName]="flag" [label]="'inventory.labels.flags.' + flag | t" />
                    }
                  </div>
                </mk-form-section>
              </mk-form-layout>
            </form>
            <section class="sketch" [attr.aria-label]="'inventory.labels.sketch' | t">
              <h2>{{ 'inventory.labels.sketch' | t }}</h2>
              <div class="label" [style.aspect-ratio]="ratio()" [style.font-size.px]="fontPx()">
                <span class="title">{{ sampleName() }}</span>
                @if (v().showVariant) {
                  <span class="small">{{ 'inventory.labels.sampleVariant' | t }}</span>
                }
                @if (v().codeKind !== 'None') {
                  <span class="code" [class.qr]="v().codeKind === 'Qr'" aria-hidden="true"></span>
                }
                @if (v().showCodeText && v().codeKind !== 'None') {
                  <bdi dir="ltr" class="small">6221234500011</bdi>
                }
                <span class="row">
                  @if (v().showItemCode) {
                    <bdi dir="ltr" class="small">RICE-5</bdi>
                  }
                  @if (v().showUnit) {
                    <span class="small">{{ 'inventory.labels.sampleUnit' | t }}</span>
                  }
                  @if (v().showPrice) {
                    <bdi dir="ltr" class="price">{{ 49.5 | mkNumber: { minimumFractionDigits: 2 } }}</bdi>
                  }
                </span>
                @if (v().showBatch || v().showExpiry || v().showSerial) {
                  <span class="row small">
                    @if (v().showBatch) {
                      <bdi dir="ltr">LOT-7</bdi>
                    }
                    @if (v().showExpiry) {
                      <bdi dir="ltr">2027-01-31</bdi>
                    }
                    @if (v().showSerial) {
                      <bdi dir="ltr">SN-0001</bdi>
                    }
                  </span>
                }
                @if (v().showBranch) {
                  <span class="small">{{ 'inventory.labels.sampleBranch' | t }}</span>
                }
              </div>
              <p class="meta">{{ 'inventory.labels.perPageText' | t: { count: perPage() } }}</p>
            </section>
          </div>
          <mk-save-bar [visible]="canEdit() && (isNew() || dirty.count() > 0 || status() !== 'idle')" [dirty]="dirty.count()" [status]="status()" [error]="saveError()" [failures]="failures()" [saveLabel]="isNew() ? ('common.create' | t) : null" (save)="save()" (discard)="discard()" />
        </ng-template>
      </mk-state-switcher>
    </mk-page>
  `,
  styles: `
    .layout { display: grid; gap: 16px; grid-template-columns: minmax(0, 1fr) 320px; align-items: start; }
    @media (max-width: 1023px) { .layout { grid-template-columns: minmax(0, 1fr); } }
    .banner { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-radius: var(--mk-field-radius); background: var(--mk-danger); color: var(--mk-on-danger); font: var(--mk-body-m); }
    .banner span { flex: 1; }
    .flags { display: grid; gap: 10px; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); }
    .problem { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
    .sketch { position: sticky; inset-block-start: 16px; display: grid; gap: 10px; padding: 16px; border-radius: var(--mk-card-radius); background: var(--mk-panel); }
    h2 { margin: 0; font: var(--mk-title-m); font-weight: 600; }
    .label { display: flex; flex-direction: column; justify-content: center; gap: 2px; inline-size: 100%; padding: 6%; box-sizing: border-box; border: 1px dashed var(--mk-outline); border-radius: 6px; background: var(--mk-surface-container-lowest); color: var(--mk-on-surface); overflow: hidden; }
    .title { font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .small { font-size: 0.8em; color: var(--mk-on-surface-variant); }
    .row { display: flex; flex-wrap: wrap; gap: 6px; align-items: baseline; }
    .price { font-weight: 700; margin-inline-start: auto; }
    .code { block-size: 28%; min-block-size: 12px; background: repeating-linear-gradient(90deg, var(--mk-on-surface) 0 2px, transparent 2px 4px, var(--mk-on-surface) 4px 5px, transparent 5px 8px); }
    .code.qr { inline-size: 32%; block-size: auto; aspect-ratio: 1; background: conic-gradient(var(--mk-on-surface) 25%, transparent 0 50%, var(--mk-on-surface) 0 75%, transparent 0) 0 0 / 25% 25%; }
    .meta { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
  `,
})
export class LabelTemplatePage implements OnInit, HasUnsavedChanges {
  private readonly api = inject(InventoryApi);
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly session = inject(SessionService);

  readonly id = input<string | null>(null);
  protected readonly flags = FLAGS;
  protected readonly template = signal<LabelTemplateDto | null>(null);
  protected readonly loaded = signal(false);
  protected readonly loadError = signal<string | null>(null);
  protected readonly conflict = signal(false);
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly saveError = signal<string | null>(null);
  protected readonly failures = signal(0);
  private readonly tick = signal(0);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    code: ['', [Validators.required, Validators.maxLength(30)]],
    nameAr: ['', [Validators.required, Validators.maxLength(200)]],
    nameEn: ['', Validators.maxLength(200)],
    media: ['Thermal' as 'Thermal' | 'Sheet'],
    widthMm: [50 as number | null],
    heightMm: [25 as number | null],
    pageWidthMm: [210 as number | null],
    pageHeightMm: [297 as number | null],
    columns: [3 as number | null],
    rows: [8 as number | null],
    marginTopMm: [10 as number | null],
    marginLeftMm: [5 as number | null],
    gapXMm: [2 as number | null],
    gapYMm: [0 as number | null],
    nameMode: ['Arabic' as 'Arabic' | 'English' | 'Both'],
    codeKind: ['Code128' as 'None' | 'Code128' | 'Ean13' | 'Qr'],
    fontSize: [7 as number | null],
    showCodeText: [true],
    showItemCode: [false],
    showPrice: [true],
    showBatch: [false],
    showExpiry: [false],
    showSerial: [false],
    showVariant: [true],
    showUnit: [false],
    showBranch: [false],
    isDefault: [false],
    isActive: [true],
  });
  protected readonly dirty = dirtyCounter(this.form);

  protected readonly isNew = computed(() => !this.id() || this.id() === 'new');
  protected readonly canEdit = computed(() => this.session.can(this.isNew() ? 'inv.labels.create' : 'inv.labels.edit', INVENTORY_MODULE));
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.loaded() ? 'content' : 'loading'));
  protected readonly title = computed(() => (this.template() ? this.i18n.name(this.template()) : this.i18n.t('inventory.labels.newTemplate')));
  protected readonly v = computed(() => {
    this.tick();
    return this.form.getRawValue();
  });
  private readonly layout = computed<Layout>(() => {
    const v = this.v();
    const n = (x: number | null) => x ?? 0;
    return { media: v.media, widthMm: n(v.widthMm), heightMm: n(v.heightMm), pageWidthMm: n(v.pageWidthMm), pageHeightMm: n(v.pageHeightMm), columns: n(v.columns), rows: n(v.rows), marginTopMm: n(v.marginTopMm), marginLeftMm: n(v.marginLeftMm), gapXMm: n(v.gapXMm), gapYMm: n(v.gapYMm), fontSize: n(v.fontSize) };
  });
  protected readonly fits = computed(() => layoutFits(this.layout()));
  protected readonly perPage = computed(() => (this.v().media === 'Sheet' ? Math.max(1, this.v().rows ?? 1) * Math.max(1, this.v().columns ?? 1) : 1));
  protected readonly ratio = computed(() => `${Math.max(this.v().widthMm ?? 50, 1)} / ${Math.max(this.v().heightMm ?? 25, 1)}`);
  /** A point on paper at the sketch's scale (the sketch is about 288px wide). */
  protected readonly fontPx = computed(() => Math.max(8, Math.min(28, ((this.v().fontSize ?? 7) * 0.3528 * 288) / Math.max(this.v().widthMm ?? 50, 10))));
  protected readonly sampleName = computed(() => {
    const mode = this.v().nameMode;
    const ar = 'أرز مصري 5 كجم';
    const en = 'Egyptian rice 5 kg';
    return mode === 'Arabic' ? ar : mode === 'English' ? en : `${ar} · ${en}`;
  });
  protected readonly medias = computed(() => (['Thermal', 'Sheet'] as const).map((value) => ({ value, label: this.i18n.t(`inventory.labels.medias.${value}`) })));
  protected readonly nameModes = computed(() => (['Arabic', 'English', 'Both'] as const).map((value) => ({ value, label: this.i18n.t(`inventory.labels.nameModes.${value}`) })));
  protected readonly codeKinds = computed(() => (['Code128', 'Ean13', 'Qr', 'None'] as const).map((value) => ({ value, label: this.i18n.t(`inventory.labels.codes.${value}`) })));

  constructor() {
    this.form.valueChanges.subscribe(() => this.tick.update((n) => n + 1));
    warnBeforeUnload(() => this.hasUnsavedChanges());
  }

  ngOnInit(): void {
    void this.load();
  }

  hasUnsavedChanges = (): boolean => this.canEdit() && this.dirty.count() > 0;

  protected async load(): Promise<void> {
    this.loadError.set(null);
    this.conflict.set(false);
    try {
      if (!this.isNew()) this.apply(await this.api.labelTemplate(this.id()!));
      if (!this.canEdit()) this.form.disable();
      this.dirty.markPristine();
      this.loaded.set(true);
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  private apply(t: LabelTemplateDto): void {
    this.template.set(t);
    this.form.reset({ ...t, nameEn: t.nameEn });
    this.dirty.markPristine();
  }

  protected discard(): void {
    const t = this.template();
    if (t) this.apply(t);
    else void this.router.navigateByUrl('/inventory/settings/label-templates');
  }

  protected async save(): Promise<void> {
    this.saveError.set(null);
    if (this.form.invalid || !this.fits()) {
      this.form.markAllAsTouched();
      this.failures.update((n) => n + 1);
      this.saveError.set(this.i18n.t(this.fits() ? 'errors.VALIDATION_FAILED' : 'inventory.labels.doesNotFit'));
      return;
    }
    const v = this.form.getRawValue();
    const n = (x: number | null, fallback: number) => x ?? fallback;
    const body: SaveLabelTemplateRequest = {
      ...v,
      code: v.code.trim(),
      nameAr: v.nameAr.trim(),
      nameEn: v.nameEn.trim() || null,
      widthMm: n(v.widthMm, 50),
      heightMm: n(v.heightMm, 25),
      pageWidthMm: n(v.pageWidthMm, 210),
      pageHeightMm: n(v.pageHeightMm, 297),
      columns: n(v.columns, 1),
      rows: n(v.rows, 1),
      marginTopMm: n(v.marginTopMm, 0),
      marginLeftMm: n(v.marginLeftMm, 0),
      gapXMm: n(v.gapXMm, 0),
      gapYMm: n(v.gapYMm, 0),
      fontSize: n(v.fontSize, 7),
      rowVersion: this.template()?.rowVersion ?? null,
    };
    this.status.set('loading');
    try {
      const saved = this.isNew() ? await this.api.createLabelTemplate(body) : await this.api.updateLabelTemplate(this.id()!, body);
      this.status.set('success');
      setTimeout(() => this.status.set('idle'), 1200);
      this.apply(saved);
      this.notify.success('inventory.labels.templateSaved');
      if (this.isNew()) await this.router.navigate(['/inventory/settings/label-templates', saved.id], { replaceUrl: true });
    } catch (failure) {
      this.status.set('idle');
      this.failures.update((x) => x + 1);
      if (ApiError.from(failure).code === 'CONCURRENCY_CONFLICT') this.conflict.set(true);
      if (!applyServerErrors(this.form, failure)) this.saveError.set(this.errors.describe(failure));
    }
  }
}
