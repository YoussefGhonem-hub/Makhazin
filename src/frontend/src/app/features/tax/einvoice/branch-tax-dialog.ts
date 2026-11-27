import { ChangeDetectionStrategy, Component, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { OrganizationApi } from '../../../core/api/api';
import { ApiError } from '../../../core/api/api-error';
import type { BranchDto, SaveBranchRequest } from '../../../core/api/api-types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { MkButton } from '../../../shared/ui/button';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { MkInput } from '../../../shared/ui/input';
import { Skeleton } from '../../../shared/ui/skeleton';

/** The whole save body of a branch with its tax fields changed (the branch's other fields kept as they are). */
export function branchBody(b: BranchDto, tax: Partial<Pick<SaveBranchRequest, 'taxRegistrationNumber' | 'activityCode' | 'taxBranchCode' | 'region' | 'city' | 'district' | 'address' | 'buildingNumber' | 'postalCode'>>): SaveBranchRequest {
  return {
    companyId: b.companyId,
    code: b.code,
    nameAr: b.nameAr,
    nameEn: b.nameEn,
    address: b.address,
    city: b.city,
    region: b.region,
    postalCode: b.postalCode,
    phone: b.phone,
    taxRegistrationNumber: b.taxRegistrationNumber,
    activityCode: b.activityCode,
    isActive: b.isActive,
    rowVersion: b.rowVersion,
    buildingNumber: b.buildingNumber ?? null,
    district: b.district ?? null,
    taxBranchCode: b.taxBranchCode ?? null,
    ...tax,
  };
}

/**
 * A branch's e-invoicing data in one place (P1 fields, ETA and ZATCA seller): its tax registration,
 * activity code, the authority's branch code and the structured address. Saves the branch with its
 * other fields unchanged; needs `org.branches.edit`.
 */
@Component({
  selector: 'mk-branch-tax-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, Field, MkButton, MkDialog, MkDialogFooter, MkInput, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" kind="drawer" [header]="'tax.branch.title' | t: { name: name() }" width="32rem">
      @if (branch()) {
        <form id="branch-tax" class="form" [formGroup]="form" (ngSubmit)="save()" novalidate>
          <p class="hint">{{ 'tax.branch.hint' | t }}</p>
          <mk-field for="bt-rin" [label]="'org.taxRegistration' | t" [hint]="'tax.branch.rinHint' | t" [control]="form.controls.taxRegistrationNumber"><input mkInput id="bt-rin" formControlName="taxRegistrationNumber" dir="ltr" inputmode="numeric" /></mk-field>
          <mk-field for="bt-activity" [label]="'org.activityCode' | t" [hint]="'tax.branch.activityHint' | t" [control]="form.controls.activityCode"><input mkInput id="bt-activity" formControlName="activityCode" dir="ltr" /></mk-field>
          <mk-field for="bt-code" [label]="'tax.branch.branchCode' | t" [hint]="'tax.branch.branchCodeHint' | t" [control]="form.controls.taxBranchCode"><input mkInput id="bt-code" formControlName="taxBranchCode" dir="ltr" /></mk-field>
          <mk-field for="bt-region" [label]="'tax.branch.governorate' | t" [control]="form.controls.region"><input mkInput id="bt-region" formControlName="region" dir="auto" /></mk-field>
          <mk-field for="bt-city" [label]="'org.city' | t" [control]="form.controls.city"><input mkInput id="bt-city" formControlName="city" dir="auto" /></mk-field>
          <mk-field for="bt-district" [label]="'tax.branch.district' | t" [control]="form.controls.district"><input mkInput id="bt-district" formControlName="district" dir="auto" /></mk-field>
          <mk-field for="bt-street" [label]="'org.street' | t" [control]="form.controls.address"><input mkInput id="bt-street" formControlName="address" dir="auto" /></mk-field>
          <mk-field for="bt-building" [label]="'tax.branch.building' | t" [control]="form.controls.buildingNumber"><input mkInput id="bt-building" formControlName="buildingNumber" dir="ltr" /></mk-field>
          <mk-field for="bt-postal" [label]="'org.postalCode' | t" [control]="form.controls.postalCode"><input mkInput id="bt-postal" formControlName="postalCode" dir="ltr" /></mk-field>
          @if (error(); as message) {
            <p class="error" role="alert">{{ message }}</p>
          }
        </form>
      } @else if (error(); as message) {
        <p class="error" role="alert">{{ message }}</p>
      } @else {
        <mk-skeleton height="360px" radius="12px" />
      }
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="branch-tax" mkButton="filled" [loading]="busy()" [disabled]="!branch()">{{ 'common.save' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; }
    .hint { margin: 0; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
    .error { margin: 0; color: var(--mk-error); }
  `,
})
export class BranchTaxDialog {
  private readonly api = inject(OrganizationApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly i18n = inject(I18n);
  private readonly context = inject(BranchContext);

  readonly visible = model(false);
  readonly branchId = input<string | null>(null);
  readonly saved = output<BranchDto>();

  protected readonly branch = signal<BranchDto | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly name = signal('');
  protected readonly form = inject(FormBuilder).nonNullable.group({
    taxRegistrationNumber: ['', Validators.maxLength(30)],
    activityCode: ['', Validators.maxLength(20)],
    taxBranchCode: ['', Validators.maxLength(20)],
    region: ['', Validators.maxLength(100)],
    city: ['', Validators.maxLength(100)],
    district: ['', Validators.maxLength(100)],
    address: ['', Validators.maxLength(500)],
    buildingNumber: ['', Validators.maxLength(20)],
    postalCode: ['', Validators.maxLength(20)],
  });

  constructor() {
    effect(() => {
      const open = this.visible();
      const id = this.branchId();
      untracked(() => {
        if (open && id) void this.load(id);
      });
    });
  }

  private async load(id: string): Promise<void> {
    this.branch.set(null);
    this.error.set(null);
    try {
      const b = await this.api.branch(id);
      this.branch.set(b);
      this.name.set(this.i18n.name(b));
      this.form.reset({
        taxRegistrationNumber: b.taxRegistrationNumber ?? '',
        activityCode: b.activityCode ?? '',
        taxBranchCode: b.taxBranchCode ?? '',
        region: b.region ?? '',
        city: b.city ?? '',
        district: b.district ?? '',
        address: b.address ?? '',
        buildingNumber: b.buildingNumber ?? '',
        postalCode: b.postalCode ?? '',
      });
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    }
  }

  protected async save(): Promise<void> {
    const b = this.branch();
    if (!b || this.form.invalid || this.busy()) return;
    const v = this.form.getRawValue();
    const text = (s: string) => s.trim() || null;
    this.busy.set(true);
    this.error.set(null);
    try {
      const saved = await this.api.updateBranch(
        b.id,
        branchBody(b, {
          taxRegistrationNumber: text(v.taxRegistrationNumber),
          activityCode: text(v.activityCode),
          taxBranchCode: v.taxBranchCode.trim(),
          region: text(v.region),
          city: text(v.city),
          district: v.district.trim(),
          address: text(v.address),
          // The server keeps these three when they are null: an empty text clears them.
          buildingNumber: v.buildingNumber.trim(),
          postalCode: text(v.postalCode),
        }),
      );
      this.context.refresh();
      this.notify.success('tax.branch.saved', { name: this.i18n.name(saved) });
      this.visible.set(false);
      this.saved.emit(saved);
    } catch (failure) {
      if (!applyServerErrors(this.form, ApiError.from(failure))) this.error.set(this.errors.describe(failure));
    } finally {
      this.busy.set(false);
    }
  }
}
