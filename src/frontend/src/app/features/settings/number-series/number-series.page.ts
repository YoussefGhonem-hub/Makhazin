import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ApiError } from '../../../core/api/api-error';
import { NumberSeriesApi } from '../../../core/api/api-documents';
import { SettingsLookups } from '../../../core/api/api-settings';
import type { NumberSeriesDto, SaveNumberSeriesRequest } from '../../../core/api/api-types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { DigitsPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { Page } from '../../../shared/ui/page';
import { MkSelect } from '../../../shared/ui/select';
import { MkSwitch } from '../../../shared/ui/switch';
import { loadable } from '../../../shared/util/loadable';
import { NUMBER_TOKENS, patternProblems, previewNumber } from './number-preview';

/**
 * Settings → Number series (P3): how posted documents are numbered, per document type and, when
 * needed, per company, branch or POS device. The pattern's tokens are inserted with chips and the
 * next number is previewed as you type (the server keeps the counter; numbers already given out
 * never change).
 */
@Component({
  selector: 'mk-number-series-page',
  imports: [
    ReactiveFormsModule,
    TranslatePipe,
    DigitsPipe,
    CanDirective,
    Page,
    DataGrid,
    GridCell,
    Badge,
    Icon,
    MkButton,
    MkDialog,
    MkDialogFooter,
    Field,
    MkInput,
    MkNumberInput,
    MkSelect,
    MkSwitch,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'nav.numberSeries' | t" [subtitle]="'series.hint' | t">
      <button mkActions *mkCan="'core.numberSeries.create'" type="button" mkButton="filled" (click)="openNew()">
        <mk-icon name="plus" [size]="18" />{{ 'series.new' | t }}
      </button>
      <mk-data-grid
        gridId="number-series"
        [rows]="series.value() ?? []"
        [columns]="columns()"
        [loading]="series.loading()"
        [error]="series.error()"
        [emptyTitle]="'series.empty' | t"
        [savedFilters]="null"
        (retry)="series.load()"
        (rowClick)="edit($event)"
      >
        <ng-template mkCell="pattern" let-row>
          <code class="pattern" dir="ltr">{{ $any(row).pattern }}</code>
        </ng-template>
        <ng-template mkCell="nextNumber" let-row>
          <bdi dir="ltr" class="mk-num next">{{ $any(row).nextNumber ?? '—' | mkDigits }}</bdi>
        </ng-template>
        <ng-template mkCell="isActive" let-row>
          @if ($any(row).isActive) {
            <mk-badge tone="success">{{ 'common.active' | t }}</mk-badge>
          } @else {
            <mk-badge>{{ 'common.inactive' | t }}</mk-badge>
          }
        </ng-template>
      </mk-data-grid>
    </mk-page>

    <mk-dialog [(visible)]="editing" [header]="(current() ? 'series.edit' : 'series.new') | t" width="40rem" [dismissable]="status() !== 'saving'">
      <form id="series-form" class="series-form" [formGroup]="form" (ngSubmit)="save()" novalidate>
        <mk-field for="documentTypeKey" [label]="'series.documentType' | t" [control]="form.controls.documentTypeKey" required>
          <mk-select inputId="documentTypeKey" formControlName="documentTypeKey" [options]="lookups.documentTypeOptions()" />
        </mk-field>
        <div class="two">
          <mk-field for="nameAr" [label]="'org.nameAr' | t" [control]="form.controls.nameAr" required>
            <input mkInput id="nameAr" formControlName="nameAr" dir="rtl" lang="ar" />
          </mk-field>
          <mk-field for="nameEn" [label]="'org.nameEn' | t" [control]="form.controls.nameEn" required>
            <input mkInput id="nameEn" formControlName="nameEn" dir="ltr" lang="en" />
          </mk-field>
        </div>
        <div class="two">
          <mk-field for="companyId" [label]="'series.company' | t" [hint]="'series.scopeHint' | t">
            <mk-select inputId="companyId" formControlName="companyId" [options]="companyOptions()" />
          </mk-field>
          <mk-field for="branchId" [label]="'series.branch' | t">
            <mk-select inputId="branchId" formControlName="branchId" [options]="branchOptions()" />
          </mk-field>
        </div>
        <div class="three">
          <mk-field for="prefix" [label]="'series.prefix' | t" [control]="form.controls.prefix" patternKey="validation.INVALID_CODE">
            <input mkInput id="prefix" formControlName="prefix" dir="ltr" autocomplete="off" />
          </mk-field>
          <mk-field for="padding" [label]="'series.padding' | t" [control]="form.controls.padding" required>
            <mk-number-input inputId="padding" formControlName="padding" [min]="1" [max]="12" showButtons />
          </mk-field>
          <mk-field for="deviceCode" [label]="'series.device' | t" [hint]="'series.deviceHint' | t" [control]="form.controls.deviceCode" patternKey="validation.INVALID_CODE">
            <input mkInput id="deviceCode" formControlName="deviceCode" dir="ltr" autocomplete="off" />
          </mk-field>
        </div>
        <mk-field for="pattern" [label]="'series.pattern' | t" [control]="form.controls.pattern" required>
          <input mkInput id="pattern" #patternInput formControlName="pattern" dir="ltr" autocomplete="off" spellcheck="false" />
        </mk-field>
        <div class="tokens" role="group" [attr.aria-label]="'series.tokens' | t">
          @for (token of tokens; track token) {
            <button type="button" class="token" [disabled]="form.disabled" (click)="insert(token, patternInput)" [attr.aria-label]="('series.insert' | t) + ' ' + ('series.token.' + tokenName(token) | t)">
              <code dir="ltr">{{ token }}</code>
              <span>{{ 'series.token.' + tokenName(token) | t }}</span>
            </button>
          }
        </div>
        @for (problem of problems(); track $index) {
          <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ problemText(problem) }}</p>
        }
        <div class="preview" aria-live="polite">
          <span class="preview-label">{{ 'series.preview' | t }}</span>
          <bdi dir="ltr" class="preview-value" data-testid="series-preview">{{ preview() | mkDigits }}</bdi>
          <span class="preview-hint">{{ 'series.previewHint' | t }}</span>
        </div>
        <div class="switches">
          <mk-switch formControlName="resetYearly" [label]="'series.resetYearly' | t" />
          <mk-switch formControlName="isActive" [label]="'common.active' | t" />
        </div>
        @if (saveError()) {
          <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ saveError() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="editing.set(false)">{{ 'common.cancel' | t }}</button>
        @if (canSave()) {
          <button type="submit" form="series-form" mkButton="filled" [loading]="status() === 'saving'">{{ (current() ? 'common.save' : 'common.create') | t }}</button>
        }
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .pattern { font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace; font-size: 0.92em; color: var(--mk-on-surface-variant); }
    .next { font-weight: 600; }
    /* Kept inside the screen: the dialog itself does not limit its height yet (UI kit, see report). */
    .series-form { display: grid; gap: 14px; max-block-size: calc(100dvh - 210px); overflow-y: auto; padding: 2px; margin: -2px; }
    .two, .three { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(160px, 100%), 1fr)); }
    .tokens { display: flex; flex-wrap: wrap; gap: 6px; margin-block-start: -6px; }
    .token {
      display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border: 1px solid var(--mk-outline-variant);
      border-radius: 999px; background: var(--mk-surface-container); color: var(--mk-on-surface); font: var(--mk-label-m); cursor: pointer;
    }
    .token:hover:not(:disabled) { border-color: var(--mk-primary); }
    .token:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 1px; }
    .token code { font-family: ui-monospace, Consolas, monospace; color: var(--mk-primary); }
    .preview { display: grid; gap: 2px; padding: 12px 16px; border-radius: var(--mk-card-radius); background: var(--mk-primary-container); color: var(--mk-on-primary-container); }
    .preview-label { font: var(--mk-label-m); }
    .preview-value { font: var(--mk-headline-s); font-variant-numeric: tabular-nums; justify-self: start; }
    .preview-hint { font: var(--mk-body-s); opacity: 0.85; }
    .switches { display: flex; flex-wrap: wrap; gap: 12px 24px; }
    .problem { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
  `,
})
export class NumberSeriesPage implements OnInit {
  private readonly api = inject(NumberSeriesApi);
  protected readonly lookups = inject(SettingsLookups);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly session = inject(SessionService);

  protected readonly series = loadable(() => this.api.list());
  protected readonly tokens = NUMBER_TOKENS;
  protected readonly editing = signal(false);
  protected readonly current = signal<NumberSeriesDto | null>(null);
  protected readonly status = signal<'idle' | 'saving'>('idle');
  protected readonly saveError = signal<string | null>(null);

  protected readonly form = inject(FormBuilder).group({
    documentTypeKey: ['', [Validators.required]],
    nameAr: ['', [Validators.required, Validators.maxLength(100)]],
    nameEn: ['', [Validators.required, Validators.maxLength(100)]],
    companyId: [null as string | null],
    branchId: [null as string | null],
    deviceCode: ['', [Validators.maxLength(20), Validators.pattern(/^[A-Za-z0-9_-]*$/)]],
    prefix: ['', [Validators.maxLength(20), Validators.pattern(/^[A-Za-z0-9_-]*$/)]],
    pattern: ['{PREFIX}-{YYYY}-{SEQ}', [Validators.required, Validators.maxLength(100)]],
    padding: [5 as number | null, [Validators.required, Validators.min(1), Validators.max(12)]],
    resetYearly: [true],
    isActive: [true],
  });
  private readonly value = toSignal(this.form.valueChanges, { initialValue: this.form.getRawValue() });

  protected readonly canSave = computed(() => this.session.can(this.current() ? 'core.numberSeries.edit' : 'core.numberSeries.create'));
  protected readonly companyOptions = computed(() => [{ value: null, label: this.i18n.t('series.allCompanies') }, ...this.lookups.companyOptions()]);
  protected readonly branchOptions = computed(() => [
    { value: null, label: this.i18n.t('series.allBranches') },
    ...this.lookups.branchOptions(this.value().companyId ?? null),
  ]);

  protected readonly problems = computed(() => patternProblems(this.value().pattern ?? ''));
  /** The next number for the chosen scope, as if the first document of today were posted. */
  protected readonly preview = computed(() => {
    const v = this.value();
    const company = this.lookups.companies().find((c) => c.id === v.companyId) ?? this.lookups.companies()[0];
    const branch = this.lookups.branches().find((b) => b.id === v.branchId) ?? this.lookups.branches().find((b) => b.companyId === company?.id);
    return previewNumber(v.pattern ?? '', {
      prefix: v.prefix ?? '',
      padding: v.padding ?? 1,
      date: new Date(),
      sequence: 1,
      companyCode: company?.code,
      branchCode: branch?.code,
      deviceCode: v.deviceCode,
    });
  });

  protected readonly columns = computed<GridColumn<NumberSeriesDto>[]>(() => [
    { field: 'documentTypeKey', headerKey: 'series.documentType', value: (s) => this.i18n.name(this.lookups.documentType(s.documentTypeKey)) || s.documentTypeKey, mobile: 'subtitle', groupable: true },
    { field: 'name', headerKey: 'series.name', value: (s) => this.i18n.name(s), mobile: 'title' },
    {
      field: 'scope',
      headerKey: 'series.scope',
      value: (s) => [this.lookups.companyName(s.companyId), this.lookups.branchName(s.branchId), s.deviceCode].filter(Boolean).join(' · ') || this.i18n.t('series.everywhere'),
      mobile: 'meta',
    },
    { field: 'pattern', headerKey: 'series.pattern', mobile: 'none' },
    { field: 'nextNumber', headerKey: 'series.next', mobile: 'meta', sortable: false },
    { field: 'isActive', headerKey: 'common.status', mobile: 'status', width: '120px' },
  ]);

  constructor() {
    // A branch belongs to one company: changing the company clears a branch of another one.
    this.form.controls.companyId.valueChanges.pipe(takeUntilDestroyed()).subscribe((companyId) => {
      const branchId = this.form.controls.branchId.value;
      const branch = this.lookups.branches().find((b) => b.id === branchId);
      if (branch && companyId && branch.companyId !== companyId) this.form.controls.branchId.setValue(null);
    });
  }

  async ngOnInit(): Promise<void> {
    await Promise.all([this.lookups.load(), this.series.load()]);
  }

  protected tokenName(token: string): string {
    return token.slice(1, -1).toLowerCase();
  }

  protected problemText(problem: { code: string; token?: string }): string {
    return problem.code === 'UNKNOWN_TOKEN' ? this.i18n.t('series.unknownToken', { token: problem.token }) : this.i18n.t('validation.PATTERN_NEEDS_SEQ');
  }

  protected openNew(): void {
    this.current.set(null);
    const type = this.lookups.documentTypes()[0];
    this.form.reset({
      documentTypeKey: type?.key ?? '',
      nameAr: type?.nameAr ?? '',
      nameEn: type?.nameEn ?? '',
      companyId: null,
      branchId: null,
      deviceCode: '',
      prefix: type?.defaultPrefix ?? '',
      pattern: '{PREFIX}-{YYYY}-{SEQ}',
      padding: 5,
      resetYearly: true,
      isActive: true,
    });
    this.form.enable();
    this.saveError.set(null);
    this.editing.set(true);
  }

  protected edit(series: NumberSeriesDto): void {
    this.current.set(series);
    this.form.reset({
      documentTypeKey: series.documentTypeKey,
      nameAr: series.nameAr,
      nameEn: series.nameEn,
      companyId: series.companyId,
      branchId: series.branchId,
      deviceCode: series.deviceCode ?? '',
      prefix: series.prefix,
      pattern: series.pattern,
      padding: series.padding,
      resetYearly: series.resetYearly,
      isActive: series.isActive,
    });
    this.form.enable();
    // The document type of an existing series cannot change (server: CANNOT_CHANGE).
    this.form.controls.documentTypeKey.disable();
    if (!this.canSave()) this.form.disable();
    this.saveError.set(null);
    this.editing.set(true);
  }

  protected insert(token: string, input: HTMLInputElement): void {
    const control = this.form.controls.pattern;
    const text = control.value ?? '';
    const start = input.selectionStart ?? text.length;
    const end = input.selectionEnd ?? text.length;
    control.setValue(text.slice(0, start) + token + text.slice(end));
    control.markAsDirty();
    queueMicrotask(() => {
      input.focus();
      input.setSelectionRange(start + token.length, start + token.length);
    });
  }

  protected async save(): Promise<void> {
    this.saveError.set(null);
    if (this.form.invalid || this.problems().length) {
      this.form.markAllAsTouched();
      if (this.problems().length) this.form.controls.pattern.setErrors({ server: this.problems()[0].code === 'PATTERN_NEEDS_SEQ' ? 'PATTERN_NEEDS_SEQ' : 'INVALID' });
      return;
    }
    const v = this.form.getRawValue();
    const body: SaveNumberSeriesRequest = {
      documentTypeKey: v.documentTypeKey ?? '',
      nameAr: (v.nameAr ?? '').trim(),
      nameEn: (v.nameEn ?? '').trim(),
      companyId: v.companyId ?? null,
      branchId: v.branchId ?? null,
      deviceCode: v.deviceCode?.trim() || null,
      pattern: (v.pattern ?? '').trim(),
      prefix: (v.prefix ?? '').trim(),
      padding: v.padding ?? 5,
      resetYearly: !!v.resetYearly,
      isActive: !!v.isActive,
      rowVersion: this.current()?.rowVersion ?? null,
    };
    this.status.set('saving');
    try {
      const current = this.current();
      if (current) await this.api.update(current.id, body);
      else await this.api.create(body);
      this.notify.success(current ? 'series.saved' : 'series.created');
      this.editing.set(false);
      await this.series.load();
    } catch (error) {
      if (!applyServerErrors(this.form, error) || ApiError.from(error).code === 'CONCURRENCY_CONFLICT') this.saveError.set(this.errors.describe(error));
    } finally {
      this.status.set('idle');
    }
  }
}
