import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { TaxApi } from '../../../core/api/api-tax';
import type { TaxAdapterDto, TaxCategoryDto, TaxSettingsDto } from '../../../core/api/api-tax.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { SettingsPage, settingsForm } from '../../../shared/forms/settings-form';
import { TaxCodePicker } from '../../../shared/pickers';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormSection } from '../../../shared/ui/form/form-layout';
import { MkNumberInput } from '../../../shared/ui/number-input';
import type { SelectOption } from '../../../shared/ui/options';
import { MkSelect } from '../../../shared/ui/select';
import { CompanyScope, CompanySelect } from '../../accounting/common/company-scope';
import { HubTile, HubTiles } from '../../accounting/common/tiles';
import { TAX, TAX_MODULE } from '../tax.access';

/**
 * The tax settings of a company (P8, `/tax/settings`): the category of items that name none, the codes a
 * partner's treatment resolves to (exempt, zero-rated, export, out of scope), the e-invoicing adapter
 * and the buyer-ID threshold; then the other tax setup screens.
 */
@Component({
  selector: 'mk-tax-settings-page',
  imports: [ReactiveFormsModule, TranslatePipe, CompanySelect, EnterNext, Field, FormSection, HubTiles, MkNumberInput, MkSelect, SettingsPage, TaxCodePicker],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-settings-page [settings]="settings" [title]="'tax.settings.title' | t" [subtitle]="'tax.settings.hint' | t">
      <mk-company-select mkSettingsActions />
      <form [formGroup]="form" mkEnterNext novalidate (submit)="$event.preventDefault()">
        <mk-form-section [title]="'tax.settings.defaults' | t" [description]="'tax.settings.defaultsHint' | t">
          <mk-field class="wide" for="ts-category" [label]="'tax.settings.defaultCategory' | t" [hint]="'tax.settings.defaultCategoryHint' | t" [control]="form.controls.defaultCategoryId">
            <mk-select inputId="ts-category" formControlName="defaultCategoryId" filter clearable [options]="categoryOptions()" />
          </mk-field>
        </mk-form-section>
        <mk-form-section [title]="'tax.settings.treatments' | t" [description]="'tax.settings.treatmentsHint' | t">
          <mk-field for="ts-exempt" [label]="'tax.treatment.Exempt' | t" [control]="form.controls.exemptCodeId"><mk-tax-code-picker inputId="ts-exempt" formControlName="exemptCodeId" [country]="country()" [kinds]="['Exempt']" /></mk-field>
          <mk-field for="ts-zero" [label]="'tax.treatment.ZeroRated' | t" [control]="form.controls.zeroRatedCodeId"><mk-tax-code-picker inputId="ts-zero" formControlName="zeroRatedCodeId" [country]="country()" [kinds]="['ZeroRated']" /></mk-field>
          <mk-field for="ts-export" [label]="'tax.treatment.Export' | t" [control]="form.controls.exportCodeId"><mk-tax-code-picker inputId="ts-export" formControlName="exportCodeId" [country]="country()" [kinds]="['ZeroRated']" /></mk-field>
          <mk-field for="ts-oos" [label]="'tax.treatment.OutOfScope' | t" [control]="form.controls.outOfScopeCodeId"><mk-tax-code-picker inputId="ts-oos" formControlName="outOfScopeCodeId" [country]="country()" [kinds]="['OutOfScope', 'Exempt']" /></mk-field>
        </mk-form-section>
        <mk-form-section [title]="'tax.settings.einvoicing' | t" [description]="'tax.settings.einvoicingHint' | t">
          <mk-field for="ts-adapter" [label]="'tax.settings.adapter' | t" [hint]="'tax.settings.adapterHint' | t" [control]="form.controls.eInvoicingAdapter" required>
            <mk-select inputId="ts-adapter" formControlName="eInvoicingAdapter" [options]="adapterOptions()" />
          </mk-field>
          @if (country() === 'EG') {
            <mk-field for="ts-threshold" [label]="'tax.settings.threshold' | t" [hint]="'tax.settings.thresholdHint' | t" [control]="form.controls.personIdThreshold">
              <mk-number-input inputId="ts-threshold" formControlName="personIdThreshold" [min]="0" [fractionDigits]="2" [suffix]="scope.baseCurrency()" />
            </mk-field>
          }
        </mk-form-section>
      </form>
      <h2 class="more">{{ 'tax.settings.more' | t }}</h2>
      <mk-hub-tiles [tiles]="tiles()" />
    </mk-settings-page>
  `,
  styles: `.more { margin-block: 8px 0; font: var(--mk-title-m); }`,
})
export class TaxSettingsPage {
  private readonly api = inject(TaxApi);
  private readonly session = inject(SessionService);
  private readonly i18n = inject(I18n);
  protected readonly scope = inject(CompanyScope);

  private readonly categories = signal<TaxCategoryDto[]>([]);
  private readonly adapters = signal<TaxAdapterDto[]>([]);
  protected readonly country = signal('EG');

  protected readonly form = inject(FormBuilder).nonNullable.group({
    defaultCategoryId: [null as string | null],
    exemptCodeId: [null as string | null],
    zeroRatedCodeId: [null as string | null],
    exportCodeId: [null as string | null],
    outOfScopeCodeId: [null as string | null],
    eInvoicingAdapter: ['manual', Validators.required],
    personIdThreshold: [25000 as number | null, Validators.min(0)],
  });

  protected readonly settings = settingsForm<TaxSettingsDto>(this.form, {
    load: async () => {
      const companyId = await this.scope.whenReady();
      const [settings, categories, adapters] = await Promise.all([
        this.api.settings(companyId),
        this.session.can(perm(TAX.categories, 'view'), TAX_MODULE) ? this.api.categories().catch(() => []) : Promise.resolve([]),
        this.api.adapters().catch(() => []),
      ]);
      this.categories.set(categories);
      this.adapters.set(adapters);
      return settings;
    },
    apply: (s) => {
      this.country.set(s.country);
      this.form.reset({
        defaultCategoryId: s.defaultCategoryId,
        exemptCodeId: s.exemptCodeId,
        zeroRatedCodeId: s.zeroRatedCodeId,
        exportCodeId: s.exportCodeId,
        outOfScopeCodeId: s.outOfScopeCodeId,
        eInvoicingAdapter: s.eInvoicingAdapter,
        personIdThreshold: s.personIdThreshold,
      });
    },
    save: (): Promise<TaxSettingsDto> => {
      const v = this.form.getRawValue();
      return this.api.saveSettings(this.settings.value()!.companyId, { ...v, personIdThreshold: v.personIdThreshold ?? 0, rowVersion: this.settings.value()?.rowVersion ?? null });
    },
    canEdit: () => this.session.can(perm(TAX.setup, 'edit'), TAX_MODULE),
    savedKey: 'tax.settings.saved',
  });
  hasUnsavedChanges = () => this.settings.hasUnsavedChanges();

  protected readonly categoryOptions = computed<SelectOption<string | null>[]>(() => this.categories().filter((c) => c.isActive || c.id === this.settings.value()?.defaultCategoryId).map((c) => ({ value: c.id, label: c.code, hint: this.i18n.name(c) })));
  protected readonly adapterOptions = computed<SelectOption<string>[]>(() =>
    this.adapters()
      .filter((a) => !a.country || a.country === this.country())
      .map((a) => ({ value: a.key, label: this.i18n.t(`tax.settings.adapters.${a.key === 'manual' ? 'manual' : 'other'}`, { key: a.key }), hint: a.submits ? this.i18n.t('tax.settings.submits') : this.i18n.t('tax.settings.nothingSent') })),
  );
  protected readonly tiles = computed<readonly HubTile[]>(() => {
    const setup = perm(TAX.setup, 'view');
    const tiles: HubTile[] = [];
    if (this.country() === 'EG') tiles.push({ icon: 'receipt', titleKey: 'tax.eReceipts.title', bodyKey: 'tax.settings.about.eReceipts', url: '/tax/settings/e-receipts', permission: setup, module: TAX_MODULE });
    tiles.push(
      { icon: 'file-check', titleKey: 'tax.readiness.title', bodyKey: 'tax.settings.about.readiness', url: '/tax/readiness', permission: setup, module: TAX_MODULE },
      { icon: 'users', titleKey: 'tax.partners.title', bodyKey: 'tax.settings.about.partners', url: '/tax/partner-profiles', permission: setup, module: TAX_MODULE },
      { icon: 'scale', titleKey: 'tax.units.title', bodyKey: 'tax.settings.about.units', url: '/tax/unit-codes', permission: setup, module: TAX_MODULE },
      { icon: 'barcode', titleKey: 'tax.items.title', bodyKey: 'tax.settings.about.items', url: '/tax/item-codes', permission: setup, module: TAX_MODULE },
      { icon: 'print', titleKey: 'nav.printTemplates', bodyKey: 'tax.settings.about.print', url: '/settings/print-templates', permission: 'workspace.printTemplates.view', module: 'workspace' },
    );
    return tiles;
  });

  constructor() {
    let first = true;
    effect(() => {
      this.scope.companyId();
      untracked(() => {
        if (!first) void this.settings.load();
        first = false;
      });
    });
  }
}
