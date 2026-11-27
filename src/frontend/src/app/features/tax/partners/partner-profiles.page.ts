import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiError } from '../../../core/api/api-error';
import { TaxApi } from '../../../core/api/api-tax';
import type { PartnerTaxProfileDto, PartnerTaxProfileRow, TaxTreatment } from '../../../core/api/api-tax.types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn } from '../../../shared/data-grid/data-grid.types';
import { PartnerPicker, TaxCodePicker } from '../../../shared/pickers';
import { MkButton } from '../../../shared/ui/button';
import { Badge } from '../../../shared/ui/chips';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import type { SelectOption } from '../../../shared/ui/options';
import { Page } from '../../../shared/ui/page';
import { MkSelect } from '../../../shared/ui/select';
import { loadable } from '../../../shared/util/loadable';
import { exportRows } from '../../accounting/common/grid-file';
import { TAX, TAX_MODULE } from '../tax.access';

const TREATMENTS: readonly TaxTreatment[] = ['Standard', 'Exempt', 'ZeroRated', 'Export', 'OutOfScope'];

/** Whether a profile changes anything (a partner reset to the items' taxes is not listed). */
export function hasOverride(p: Pick<PartnerTaxProfileRow, 'salesTreatment' | 'purchaseTreatment' | 'salesTaxCodeId' | 'purchaseTaxCodeId' | 'purchaseWithholdingCodeId' | 'salesWithholdingCodeId'>): boolean {
  return p.salesTreatment !== 'Standard' || p.purchaseTreatment !== 'Standard' || !!(p.salesTaxCodeId || p.purchaseTaxCodeId || p.purchaseWithholdingCodeId || p.salesWithholdingCodeId);
}

/**
 * Partner tax profiles (P8, ADR 0009 §2): customers and vendors whose documents do not simply take the
 * items' taxes — exempt, zero-rated, export, out of scope, a code of their own — and the withholding
 * deducted from a vendor (Form 41) or that a customer deducts. `?partner=` opens one.
 */
@Component({
  selector: 'mk-partner-profiles-page',
  imports: [ReactiveFormsModule, RouterLink, TranslatePipe, CanDirective, DataGrid, GridCell, PartnerPicker, TaxCodePicker, Badge, Field, Icon, MkButton, MkDialog, MkDialogFooter, MkInput, MkSelect, Page],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'tax.partners.title' | t" [subtitle]="'tax.partners.hint' | t" width="wide">
      <button mkActions *mkCan="perm(R.setup, 'edit'); module: M" type="button" mkButton="filled" (click)="edit(null)"><mk-icon name="plus" />{{ 'tax.partners.new' | t }}</button>
      <mk-data-grid
        gridId="tax.partnerProfiles"
        dataKey="partnerId"
        [rows]="rows()"
        [columns]="columns()"
        [loading]="profiles.loading()"
        [error]="profiles.error()"
        [clickable]="true"
        [exporter]="exporter"
        [emptyTitle]="'tax.partners.emptyTitle' | t"
        [emptyMessage]="'tax.partners.emptyText' | t"
        [emptyActionLabel]="canEdit() ? ('tax.partners.new' | t) : null"
        (emptyAction)="edit(null)"
        (retry)="profiles.load()"
        (rowClick)="edit($event)"
      >
        <ng-template mkCell="salesTreatment" let-row>
          @if ($any(row).salesTreatment !== 'Standard') {<mk-badge tone="info">{{ 'tax.treatment.' + $any(row).salesTreatment | t }}</mk-badge>}
          @if ($any(row).salesTaxCode) {<bdi dir="ltr">{{ $any(row).salesTaxCode }}</bdi>}
        </ng-template>
        <ng-template mkCell="purchaseTreatment" let-row>
          @if ($any(row).purchaseTreatment !== 'Standard') {<mk-badge tone="info">{{ 'tax.treatment.' + $any(row).purchaseTreatment | t }}</mk-badge>}
          @if ($any(row).purchaseTaxCode) {<bdi dir="ltr">{{ $any(row).purchaseTaxCode }}</bdi>}
        </ng-template>
      </mk-data-grid>
    </mk-page>

    <mk-dialog [visible]="editing()" (visibleChange)="!$event && editing.set(false)" kind="drawer" [header]="(partnerId() ? 'tax.partners.editTitle' : 'tax.partners.new') | t" width="32rem">
      <form id="partner-profile" class="dialog" [formGroup]="form" (ngSubmit)="save()" novalidate>
        <mk-field for="pp-partner" [label]="'tax.partners.partner' | t" required>
          <mk-partner-picker inputId="pp-partner" [value]="partnerId()" (valueChange)="pick($event)" [readonly]="!!current()?.rowVersion && !!partnerId()" />
        </mk-field>
        @if (loadingProfile()) {
          <p class="hint">{{ 'common.loading' | t }}</p>
        }
        @if (partnerId() && !loadingProfile()) {
          <h3>{{ 'tax.partners.sales' | t }}</h3>
          <mk-field for="pp-st" [label]="'tax.partners.treatment' | t" [hint]="'tax.partners.treatmentHint' | t" [control]="form.controls.salesTreatment"><mk-select inputId="pp-st" formControlName="salesTreatment" [options]="treatmentOptions()" /></mk-field>
          <mk-field for="pp-sc" [label]="'tax.partners.ownCode' | t" [hint]="'tax.partners.ownCodeHint' | t" [control]="form.controls.salesTaxCodeId"><mk-tax-code-picker inputId="pp-sc" formControlName="salesTaxCodeId" [kinds]="overrideKinds" /></mk-field>
          <mk-field for="pp-sw" [label]="'tax.partners.salesWithholding' | t" [hint]="'tax.partners.salesWithholdingHint' | t" [control]="form.controls.salesWithholdingCodeId"><mk-tax-code-picker inputId="pp-sw" formControlName="salesWithholdingCodeId" [kinds]="withholding" /></mk-field>
          <h3>{{ 'tax.partners.purchases' | t }}</h3>
          <mk-field for="pp-pt" [label]="'tax.partners.treatment' | t" [control]="form.controls.purchaseTreatment"><mk-select inputId="pp-pt" formControlName="purchaseTreatment" [options]="treatmentOptions()" /></mk-field>
          <mk-field for="pp-pc" [label]="'tax.partners.ownCode' | t" [control]="form.controls.purchaseTaxCodeId"><mk-tax-code-picker inputId="pp-pc" formControlName="purchaseTaxCodeId" [kinds]="overrideKinds" /></mk-field>
          <mk-field for="pp-pw" [label]="'tax.partners.purchaseWithholding' | t" [hint]="'tax.partners.purchaseWithholdingHint' | t" [control]="form.controls.purchaseWithholdingCodeId"><mk-tax-code-picker inputId="pp-pw" formControlName="purchaseWithholdingCodeId" [kinds]="withholding" /></mk-field>
          <mk-field for="pp-notes" [label]="'tax.common.notes' | t" [control]="form.controls.notes"><textarea mkInput autosize id="pp-notes" formControlName="notes" rows="2" dir="auto"></textarea></mk-field>
          <a class="link" [routerLink]="['/partners', partnerId()]">{{ 'tax.partners.identity' | t }}</a>
        }
        @if (dialogError(); as message) {
          <p class="error" role="alert">{{ message }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        @if (current() && hasOverride(current()!) && canEdit()) {
          <button type="button" mkButton="danger-text" [disabled]="busy()" (click)="reset()">{{ 'tax.partners.reset' | t }}</button>
        }
        <button type="button" mkButton="text" (click)="editing.set(false)">{{ 'common.cancel' | t }}</button>
        @if (canEdit()) {
          <button type="submit" form="partner-profile" mkButton="filled" [loading]="busy()" [disabled]="!partnerId()">{{ 'common.save' | t }}</button>
        }
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .dialog { display: grid; gap: 14px; }
    h3 { margin: 6px 0 0; font: var(--mk-title-s); }
    .hint { margin: 0; color: var(--mk-on-surface-variant); }
    .error { margin: 0; color: var(--mk-error); }
    .link { color: var(--mk-primary); font: var(--mk-body-m); }
  `,
})
export class PartnerProfilesPage implements OnInit {
  private readonly api = inject(TaxApi);
  private readonly session = inject(SessionService);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly i18n = inject(I18n);
  private readonly fb = inject(FormBuilder);

  /** `?partner=`: the partner to open. */
  readonly partner = input<string | null>(null);

  protected readonly perm = perm;
  protected readonly R = TAX;
  protected readonly M = TAX_MODULE;
  protected readonly hasOverride = hasOverride;
  protected readonly overrideKinds = ['Vat', 'ZeroRated', 'Exempt', 'OutOfScope', 'TableTax', 'Other'] as const;
  protected readonly withholding = ['Withholding'] as const;
  protected readonly canEdit = computed(() => this.session.can(perm(TAX.setup, 'edit'), TAX_MODULE));

  protected readonly profiles = loadable(() => this.api.partnerProfiles());
  protected readonly rows = computed(() => (this.profiles.value() ?? []).filter(hasOverride));
  protected readonly exporter = exportRows<PartnerTaxProfileRow>('partner-tax-profiles', 'tax.partners.title');
  protected readonly columns = computed<GridColumn<PartnerTaxProfileRow>[]>(() => [
    { field: 'partnerCode', headerKey: 'tax.partners.code', ltr: true, width: '120px', mobile: 'meta' },
    { field: 'partner', headerKey: 'tax.partners.partner', value: (r) => (this.i18n.locale() === 'ar' ? r.partnerNameAr : r.partnerNameEn), filter: 'text', mobile: 'title' },
    { field: 'taxNumber', headerKey: 'tax.partners.taxNumber', ltr: true },
    { field: 'salesTreatment', headerKey: 'tax.partners.sales', type: 'custom', value: (r) => this.i18n.t(`tax.treatment.${r.salesTreatment}`), groupable: true, mobile: 'subtitle' },
    { field: 'salesWithholdingCode', headerKey: 'tax.partners.salesWithholding', ltr: true },
    { field: 'purchaseTreatment', headerKey: 'tax.partners.purchases', type: 'custom', value: (r) => this.i18n.t(`tax.treatment.${r.purchaseTreatment}`), groupable: true },
    { field: 'purchaseWithholdingCode', headerKey: 'tax.partners.purchaseWithholding', ltr: true, groupable: true, mobile: 'meta' },
  ]);

  protected readonly editing = signal(false);
  protected readonly partnerId = signal<string | null>(null);
  protected readonly current = signal<PartnerTaxProfileDto | null>(null);
  protected readonly loadingProfile = signal(false);
  protected readonly busy = signal(false);
  protected readonly dialogError = signal<string | null>(null);
  protected readonly form = this.fb.nonNullable.group({
    salesTreatment: ['Standard' as TaxTreatment],
    salesTaxCodeId: [null as string | null],
    purchaseTreatment: ['Standard' as TaxTreatment],
    purchaseTaxCodeId: [null as string | null],
    purchaseWithholdingCodeId: [null as string | null],
    salesWithholdingCodeId: [null as string | null],
    notes: [''],
  });
  protected readonly treatmentOptions = computed<SelectOption<TaxTreatment>[]>(() => TREATMENTS.map((t) => ({ value: t, label: this.i18n.t(`tax.treatment.${t}`) })));

  ngOnInit(): void {
    void this.profiles.load();
    const partner = this.partner();
    if (partner) {
      this.editing.set(true);
      void this.pick(partner);
    }
  }

  protected edit(row: PartnerTaxProfileRow | null): void {
    this.dialogError.set(null);
    this.current.set(null);
    this.partnerId.set(null);
    this.form.reset();
    if (!this.canEdit()) this.form.disable();
    this.editing.set(true);
    if (row) void this.pick(row.partnerId);
  }

  protected async pick(partnerId: string | null): Promise<void> {
    this.partnerId.set(partnerId);
    this.current.set(null);
    if (!partnerId) return;
    this.loadingProfile.set(true);
    try {
      const p = await this.api.partnerProfile(partnerId);
      if (this.partnerId() !== partnerId) return;
      this.current.set(p);
      this.form.reset({
        salesTreatment: p.salesTreatment,
        salesTaxCodeId: p.salesTaxCodeId,
        purchaseTreatment: p.purchaseTreatment,
        purchaseTaxCodeId: p.purchaseTaxCodeId,
        purchaseWithholdingCodeId: p.purchaseWithholdingCodeId,
        salesWithholdingCodeId: p.salesWithholdingCodeId,
        notes: p.notes ?? '',
      });
      if (!this.canEdit()) this.form.disable();
    } catch (error) {
      this.dialogError.set(this.errors.describe(error));
    } finally {
      this.loadingProfile.set(false);
    }
  }

  protected async save(): Promise<void> {
    const partnerId = this.partnerId();
    if (!partnerId || this.busy()) return;
    const v = this.form.getRawValue();
    await this.put(partnerId, { ...v, notes: v.notes.trim() || null, rowVersion: this.current()?.rowVersion ?? null }, 'tax.partners.saved');
  }

  /** Back to the items' own taxes. */
  protected async reset(): Promise<void> {
    const partnerId = this.partnerId();
    if (!partnerId) return;
    await this.put(partnerId, { salesTreatment: 'Standard', purchaseTreatment: 'Standard', notes: null, rowVersion: this.current()?.rowVersion ?? null }, 'tax.partners.resetDone');
  }

  private async put(partnerId: string, body: Parameters<TaxApi['savePartnerProfile']>[1], doneKey: string): Promise<void> {
    this.busy.set(true);
    this.dialogError.set(null);
    try {
      await this.api.savePartnerProfile(partnerId, body);
      this.editing.set(false);
      this.notify.success(doneKey);
      await this.profiles.load();
    } catch (error) {
      if (!applyServerErrors(this.form, ApiError.from(error))) this.dialogError.set(this.errors.describe(error));
    } finally {
      this.busy.set(false);
    }
  }
}
