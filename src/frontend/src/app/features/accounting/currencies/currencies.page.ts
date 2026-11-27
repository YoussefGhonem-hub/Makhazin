import { ChangeDetectionStrategy, Component, OnInit, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { AccountingApi } from '../../../core/api/api-accounting';
import type { CurrencyDto, RateDto } from '../../../core/api/api-accounting.types';
import { ApiError } from '../../../core/api/api-error';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { DatePipe, NamePipe, RatePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { listSource } from '../../../shared/data-grid/list-source';
import { Lookups } from '../../../shared/lookups/lookups';
import { CurrencyPicker } from '../../../shared/pickers';
import { MkButton } from '../../../shared/ui/button';
import { todayIso } from '../../../shared/ui/calendar';
import { Badge } from '../../../shared/ui/chips';
import { ConfirmService } from '../../../shared/ui/confirm';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { EmptyState } from '../../../shared/ui/empty-state';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import type { MenuItem } from '../../../shared/ui/menu';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { Page } from '../../../shared/ui/page';
import { MkSwitch } from '../../../shared/ui/switch';
import { MK_TABS } from '../../../shared/ui/tabs';
import { loadable } from '../../../shared/util/loadable';
import { ACCOUNTING, ACCOUNTING_MODULE } from '../accounting.access';
import { CompanyScope, CompanySelect } from '../common/company-scope';
import { exportRows } from '../common/grid-file';

interface RateRow {
  id: string;
  companyId: string;
  currencyCode: string;
  date: string;
  rate: number;
}

/** A currency's line in the day's rates: the last known rate, and the one being typed. */
interface DayRate {
  currency: CurrencyDto;
  last: RateDto | null;
  value: number | null;
  error: string | null;
}

/**
 * Currencies and daily exchange rates (P5, SPEC §8.5): the currencies in use with their decimals, the
 * day's rates typed in one go for every currency, and all the rates on the list engine (filters,
 * export, Excel import).
 */
@Component({
  selector: 'mk-currencies-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslatePipe,
    DatePipe,
    NamePipe,
    RatePipe,
    CanDirective,
    CompanySelect,
    CurrencyPicker,
    DataGrid,
    GridCell,
    Badge,
    EmptyState,
    Field,
    Icon,
    MkButton,
    MkDatePicker,
    MkDialog,
    MkDialogFooter,
    MkInput,
    MkNumberInput,
    MkSwitch,
    MK_TABS,
    Page,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'accounting.currencies.title' | t" [subtitle]="'accounting.currencies.hint' | t" width="wide">
      <ng-container mkActions>
        <mk-company-select />
        <a *mkCan="perm(R.periods, 'view'); module: M" mkButton="outlined" routerLink="/accounting/fx-revaluations"><mk-icon name="trending-up" />{{ 'accounting.fx.title' | t }}</a>
      </ng-container>
      <mk-tabs [(value)]="tab">
        <mk-tab-list [ariaLabel]="'accounting.currencies.title' | t">
          <mk-tab value="rates">{{ 'accounting.currencies.rates' | t }}</mk-tab>
          <mk-tab value="currencies">{{ 'accounting.currencies.currencies' | t }}</mk-tab>
        </mk-tab-list>

        <mk-tab-panel value="rates">
          @if (canCreate() && day().length) {
            <section class="day">
              <header>
                <h2>{{ 'accounting.currencies.dayTitle' | t }}</h2>
                <p>{{ 'accounting.currencies.dayHint' | t: { base: scope.baseCurrency() } }}</p>
              </header>
              <form class="grid" (submit)="$event.preventDefault(); saveDay()">
                <mk-field class="date" for="rate-date" [label]="'accounting.currencies.date' | t">
                  <mk-date-picker inputId="rate-date" [value]="date()" (valueChange)="setDate($event)" [clearable]="false" />
                </mk-field>
                @for (line of day(); track line.currency.code; let i = $index) {
                  <mk-field [for]="'rate-' + line.currency.code" [label]="line.currency.code + ' · ' + (line.currency | mkName)" [hint]="line.last ? ('accounting.currencies.lastRate' | t: { rate: (line.last.rate | mkRate), date: (line.last.date | mkDate) }) : ('accounting.currencies.noRate' | t)">
                    <mk-number-input [inputId]="'rate-' + line.currency.code" [value]="line.value" (valueChange)="setRate(i, $event)" [fractionDigits]="8" [min]="0" [useGrouping]="false" [placeholder]="line.last ? (line.last.rate | mkRate) : ''" />
                    @if (line.error) {
                      <span class="line-error" role="alert">{{ line.error }}</span>
                    }
                  </mk-field>
                }
                <div class="save"><button type="submit" mkButton="filled" [loading]="busy()" [disabled]="!typed()">{{ 'accounting.currencies.saveRates' | t: { count: typed() } }}</button></div>
              </form>
            </section>
          } @else if (canCreate() && currencies.value() && !day().length) {
            <mk-empty-state [compact]="true" [title]="'accounting.currencies.oneCurrency' | t" [message]="'accounting.currencies.oneCurrencyText' | t" />
          }

          <mk-data-grid gridId="gl.rates" [source]="list" [clickable]="false" [rowActions]="canEdit() ? rateActions : null" [emptyTitle]="'accounting.currencies.emptyTitle' | t" [emptyMessage]="'accounting.currencies.emptyText' | t">
            <ng-container mkGridActions>
              <a *mkCan="perm(R.currencies, 'create'); module: M" mkButton="outlined" size="sm" routerLink="/imports/gl.rates"><mk-icon name="file-up" />{{ 'accounting.common.import' | t }}</a>
              <button *mkCan="perm(R.currencies, 'create'); module: M" type="button" mkButton="tonal" size="sm" (click)="startRate()"><mk-icon name="plus" />{{ 'accounting.currencies.newRate' | t }}</button>
            </ng-container>
            <ng-template mkCell="rate" let-row><bdi dir="ltr" class="mk-num">{{ $any(row).rate | mkRate }}</bdi></ng-template>
          </mk-data-grid>
        </mk-tab-panel>

        <mk-tab-panel value="currencies">
          <mk-data-grid
            gridId="gl.currencies"
            dataKey="code"
            [rows]="currencies.value() ?? []"
            [columns]="columns"
            [loading]="currencies.loading()"
            [error]="currencies.error()"
            [clickable]="canEdit()"
            [exporter]="exporter"
            (retry)="currencies.load()"
            (rowClick)="edit($event)"
          >
            <button mkGridActions *mkCan="perm(R.currencies, 'create'); module: M" type="button" mkButton="tonal" size="sm" (click)="edit(null)"><mk-icon name="plus" />{{ 'accounting.currencies.new' | t }}</button>
            <ng-template mkCell="isActive" let-row>
              <mk-badge [tone]="$any(row).isActive ? 'success' : 'neutral'">{{ ($any(row).isActive ? 'common.active' : 'common.inactive') | t }}</mk-badge>
            </ng-template>
          </mk-data-grid>
        </mk-tab-panel>
      </mk-tabs>
    </mk-page>

    <mk-dialog [(visible)]="editing" [header]="(current() ? 'accounting.currencies.editTitle' : 'accounting.currencies.new') | t" width="32rem">
      <form id="currency-form" class="dialog" [formGroup]="form" (ngSubmit)="save()" novalidate>
        <mk-field for="cur-code" [label]="'accounting.currencies.code' | t" [hint]="'accounting.currencies.codeHint' | t" [control]="form.controls.code" patternKey="accounting.validation.CURRENCY_CODE" required><input mkInput id="cur-code" formControlName="code" dir="ltr" maxlength="3" autocapitalize="characters" autocomplete="off" /></mk-field>
        <mk-field for="cur-ar" [label]="'org.nameAr' | t" [control]="form.controls.nameAr" required><input mkInput id="cur-ar" formControlName="nameAr" dir="rtl" lang="ar" /></mk-field>
        <mk-field for="cur-en" [label]="'org.nameEn' | t" [control]="form.controls.nameEn" required><input mkInput id="cur-en" formControlName="nameEn" dir="ltr" lang="en" /></mk-field>
        <mk-field for="cur-symbol" [label]="'accounting.currencies.symbol' | t" [control]="form.controls.symbol"><input mkInput id="cur-symbol" formControlName="symbol" dir="auto" /></mk-field>
        <mk-field for="cur-decimals" [label]="'accounting.currencies.decimals' | t" [hint]="'accounting.currencies.decimalsHint' | t" [control]="form.controls.decimals" required><mk-number-input inputId="cur-decimals" formControlName="decimals" [min]="0" [max]="4" showButtons /></mk-field>
        <mk-field for="cur-active" [label]="'common.status' | t"><label class="mk-check-row"><mk-switch inputId="cur-active" formControlName="isActive" />{{ (form.controls.isActive.value ? 'common.active' : 'common.inactive') | t }}</label></mk-field>
        @if (dialogError(); as message) {
          <p class="error" role="alert">{{ message }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="editing.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="currency-form" mkButton="filled" [loading]="busy()">{{ 'common.save' | t }}</button>
      </ng-container>
    </mk-dialog>

    <mk-dialog [(visible)]="rating" [header]="'accounting.currencies.newRate' | t" width="28rem">
      <form id="rate-form" class="dialog" [formGroup]="rateForm" (ngSubmit)="saveRate()" novalidate>
        <mk-field for="r-currency" [label]="'accounting.journals.currency' | t" [control]="rateForm.controls.currencyCode" required><mk-currency-picker inputId="r-currency" formControlName="currencyCode" /></mk-field>
        <mk-field for="r-date" [label]="'accounting.currencies.date' | t" [control]="rateForm.controls.date" required><mk-date-picker inputId="r-date" formControlName="date" [clearable]="false" /></mk-field>
        <mk-field for="r-rate" [label]="'accounting.journals.rate' | t" [hint]="'accounting.currencies.rateHint' | t: { base: scope.baseCurrency() }" [control]="rateForm.controls.rate" required><mk-number-input inputId="r-rate" formControlName="rate" [fractionDigits]="8" [min]="0" [useGrouping]="false" /></mk-field>
        @if (dialogError(); as message) {
          <p class="error" role="alert">{{ message }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="rating.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="rate-form" mkButton="filled" [loading]="busy()">{{ 'common.save' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    mk-tab-panel { padding-block-start: 16px; }
    .day { margin-block-end: 20px; padding: 20px; border: 1px solid var(--mk-outline-variant); border-radius: var(--mk-card-radius); background: var(--mk-card); }
    .day header { margin-block-end: 14px; }
    h2 { margin: 0; font: var(--mk-title-m); }
    .day p { margin: 4px 0 0; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
    .grid { display: grid; gap: 14px 20px; align-items: start; grid-template-columns: repeat(auto-fill, minmax(min(220px, 100%), 1fr)); }
    .save { grid-column: 1 / -1; display: flex; justify-content: flex-end; }
    .line-error, .error { font: var(--mk-body-s); color: var(--mk-error); }
    .error { margin: 0; }
    .dialog { display: grid; gap: 14px; }
  `,
})
export class CurrenciesPage implements OnInit {
  private readonly api = inject(AccountingApi);
  private readonly lookups = inject(Lookups);
  private readonly session = inject(SessionService);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly i18n = inject(I18n);
  private readonly fb = inject(FormBuilder);
  protected readonly scope = inject(CompanyScope);

  protected readonly perm = perm;
  protected readonly R = ACCOUNTING;
  protected readonly M = ACCOUNTING_MODULE;
  protected readonly canCreate = computed(() => this.session.can(perm(ACCOUNTING.currencies, 'create'), ACCOUNTING_MODULE));
  protected readonly canEdit = computed(() => this.session.can(perm(ACCOUNTING.currencies, 'edit'), ACCOUNTING_MODULE));

  protected readonly tab = signal('rates');
  protected readonly busy = signal(false);
  protected readonly dialogError = signal<string | null>(null);
  protected readonly date = signal<string | null>(todayIso());
  protected readonly day = signal<DayRate[]>([]);
  protected readonly typed = computed(() => this.day().filter((d) => d.value && d.value > 0).length);

  protected readonly currencies = loadable(() => this.api.currencies());
  protected readonly list = listSource<RateRow>('gl.rates', {
    columns: {
      date: { width: '140px', mobile: 'title' },
      currencyCode: { ltr: true, width: '120px', mobile: 'subtitle' },
      rate: { type: 'custom', align: 'end', mobile: 'meta' },
      companyId: { value: (r) => this.i18n.name(this.scope.companies().find((c) => c.id === r.companyId)), hidden: false },
    },
  });

  protected readonly columns: GridColumn<CurrencyDto>[] = [
    { field: 'code', headerKey: 'accounting.currencies.code', ltr: true, width: '110px', mobile: 'meta' },
    { field: 'nameAr', headerKey: 'org.nameAr', mobile: 'title' },
    { field: 'nameEn', headerKey: 'org.nameEn', mobile: 'subtitle' },
    { field: 'symbol', headerKey: 'accounting.currencies.symbol', width: '100px' },
    { field: 'decimals', headerKey: 'accounting.currencies.decimals', type: 'number', width: '130px', groupable: true },
    { field: 'isActive', headerKey: 'common.status', type: 'custom', width: '120px', value: (c) => c.isActive, mobile: 'status' },
  ];
  protected readonly exporter = exportRows<CurrencyDto>('currencies', 'accounting.currencies.currencies');

  protected readonly editing = signal(false);
  protected readonly current = signal<CurrencyDto | null>(null);
  protected readonly form = this.fb.nonNullable.group({
    code: ['', [Validators.required, Validators.pattern(/^[A-Za-z]{3}$/)]],
    nameAr: ['', [Validators.required, Validators.maxLength(100)]],
    nameEn: ['', [Validators.required, Validators.maxLength(100)]],
    symbol: ['', Validators.maxLength(10)],
    decimals: [2 as number | null, [Validators.required, Validators.min(0), Validators.max(4)]],
    isActive: [true],
  });

  protected readonly rating = signal(false);
  protected readonly rateForm = this.fb.group({
    currencyCode: this.fb.control<string | null>(null, Validators.required),
    date: this.fb.control<string | null>(todayIso(), Validators.required),
    rate: this.fb.control<number | null>(null, [Validators.required, Validators.min(0.00000001)]),
  });

  constructor() {
    effect(() => {
      const companyId = this.scope.companyId();
      const currencies = this.currencies.value();
      untracked(() => {
        if (companyId && currencies) void this.loadDay(companyId, currencies);
      });
    });
  }

  ngOnInit(): void {
    void this.currencies.load();
    void this.list.load();
  }

  // ---- The day's rates -------------------------------------------------------------------------

  private async loadDay(companyId: string, currencies: CurrencyDto[]): Promise<void> {
    const foreign = currencies.filter((c) => c.isActive && c.code !== this.scope.baseCurrency());
    this.day.set(foreign.map((currency) => ({ currency, last: null, value: null, error: null })));
    try {
      const rates = await this.api.rates(companyId, null, null, this.date());
      if (this.scope.companyId() !== companyId) return;
      // Newest first: the first row of a currency is its rate on the date.
      this.day.update((list) => list.map((d) => ({ ...d, last: rates.find((r) => r.currencyCode === d.currency.code) ?? null })));
    } catch {
      // Without the last rates the fields still take new ones.
    }
  }

  protected setDate(date: string | null): void {
    this.date.set(date);
    const companyId = this.scope.companyId();
    const currencies = this.currencies.value();
    if (companyId && currencies) void this.loadDay(companyId, currencies);
  }

  protected setRate(index: number, value: number | null): void {
    this.day.update((list) => list.map((d, i) => (i === index ? { ...d, value, error: null } : d)));
  }

  protected async saveDay(): Promise<void> {
    const companyId = this.scope.companyId();
    const date = this.date();
    if (!companyId || !date || !this.typed() || this.busy()) return;
    this.busy.set(true);
    let saved = 0;
    for (const line of this.day()) {
      if (!line.value || line.value <= 0) continue;
      try {
        const last = await this.api.saveRate({ companyId, currencyCode: line.currency.code, date, rate: line.value });
        saved++;
        this.patchDay(line.currency.code, { last, value: null, error: null });
      } catch (error) {
        this.patchDay(line.currency.code, { error: this.errors.describe(error) });
      }
    }
    this.busy.set(false);
    if (saved) {
      this.lookups.invalidate('rates');
      this.notify.success('accounting.currencies.ratesSaved', { count: saved });
      void this.list.reload();
    }
  }

  private patchDay(code: string, change: Partial<DayRate>): void {
    this.day.update((list) => list.map((d) => (d.currency.code === code ? { ...d, ...change } : d)));
  }

  // ---- One rate --------------------------------------------------------------------------------

  protected readonly rateActions = (row: RateRow): MenuItem[] => [
    { label: this.i18n.t('common.edit'), icon: 'pencil', command: () => this.startRate(row) },
    { label: this.i18n.t('common.delete'), icon: 'trash', danger: true, command: () => void this.removeRate(row) },
  ];

  protected startRate(row: RateRow | null = null): void {
    this.dialogError.set(null);
    this.rateForm.reset({ currencyCode: row?.currencyCode ?? null, date: row?.date ?? todayIso(), rate: row?.rate ?? null });
    this.rating.set(true);
  }

  protected async saveRate(): Promise<void> {
    const companyId = this.scope.companyId();
    const v = this.rateForm.getRawValue();
    if (this.rateForm.invalid || !companyId || !v.currencyCode || !v.date || !v.rate) {
      this.rateForm.markAllAsTouched();
      return;
    }
    this.busy.set(true);
    this.dialogError.set(null);
    try {
      await this.api.saveRate({ companyId, currencyCode: v.currencyCode, date: v.date, rate: v.rate });
      this.lookups.invalidate('rates');
      this.rating.set(false);
      this.notify.success('accounting.currencies.ratesSaved', { count: 1 });
      void this.list.reload();
      const currencies = this.currencies.value();
      if (currencies) void this.loadDay(companyId, currencies);
    } catch (error) {
      if (!applyServerErrors(this.rateForm, ApiError.from(error))) this.dialogError.set(this.errors.describe(error));
    } finally {
      this.busy.set(false);
    }
  }

  private async removeRate(row: RateRow): Promise<void> {
    const ok = await this.confirm.ask({ titleKey: 'accounting.currencies.deleteRateTitle', messageKey: 'accounting.currencies.deleteRateText', params: { currency: row.currencyCode }, acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.deleteRate(row.id);
      this.lookups.invalidate('rates');
      this.notify.success('accounting.currencies.rateDeleted');
      void this.list.reload();
    } catch (error) {
      this.notify.error(error);
    }
  }

  // ---- Currencies ------------------------------------------------------------------------------

  protected edit(currency: CurrencyDto | null): void {
    this.current.set(currency);
    this.dialogError.set(null);
    this.form.reset({ code: currency?.code ?? '', nameAr: currency?.nameAr ?? '', nameEn: currency?.nameEn ?? '', symbol: currency?.symbol ?? '', decimals: currency?.decimals ?? 2, isActive: currency?.isActive ?? true });
    this.form.controls.code[currency ? 'disable' : 'enable']();
    this.editing.set(true);
  }

  protected async save(): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    const body = { code: v.code.trim().toUpperCase(), nameAr: v.nameAr.trim(), nameEn: v.nameEn.trim(), symbol: v.symbol.trim() || v.code.trim().toUpperCase(), decimals: v.decimals ?? 2, isActive: v.isActive };
    this.busy.set(true);
    this.dialogError.set(null);
    try {
      const current = this.current();
      if (current) await this.api.updateCurrency(current.code, body);
      else await this.api.createCurrency(body);
      this.lookups.invalidate('currencies');
      this.editing.set(false);
      this.notify.success('accounting.currencies.saved', { code: body.code });
      await this.currencies.load();
    } catch (error) {
      const failure = ApiError.from(error);
      if (failure.code === 'DUPLICATE_CODE') this.form.controls.code.setErrors({ server: 'DUPLICATE_CODE' });
      else if (failure.code === 'GL_ACCOUNT_HAS_ENTRIES') this.dialogError.set(this.i18n.t('accounting.currencies.decimalsFixed'));
      else if (!applyServerErrors(this.form, failure)) this.dialogError.set(this.errors.describe(failure));
    } finally {
      this.busy.set(false);
    }
  }
}
