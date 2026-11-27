import { FormArray, FormControl, FormGroup, Validators } from '@angular/forms';
import type { AccountUserDto, SaveTreasuryAccountRequest, TreasuryAccountDto, TreasuryAccountKind } from '../../core/api/api-treasury.types';

/** A user's access to a cash box or bank: receiving into it, paying from it (up to a limit), keeping it as custodian. */
export type AccountUserForm = FormGroup<{
  userId: FormControl<string | null>;
  canReceive: FormControl<boolean>;
  canPay: FormControl<boolean>;
  paymentLimit: FormControl<number | null>;
  isCustodian: FormControl<boolean>;
}>;

export function accountUserForm(values: Partial<AccountUserDto> = {}): AccountUserForm {
  return new FormGroup({
    userId: new FormControl<string | null>(values.userId ?? null, [Validators.required]),
    canReceive: new FormControl(values.canReceive ?? true, { nonNullable: true }),
    canPay: new FormControl(values.canPay ?? false, { nonNullable: true }),
    paymentLimit: new FormControl<number | null>(values.paymentLimit ?? null, [Validators.min(0)]),
    isCustodian: new FormControl(values.isCustodian ?? false, { nonNullable: true }),
  });
}

export function accountForm() {
  return new FormGroup({
    kind: new FormControl<TreasuryAccountKind>('CashBox', { nonNullable: true }),
    code: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(20)] }),
    nameAr: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.maxLength(200)] }),
    nameEn: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(200)] }),
    branchId: new FormControl<string | null>(null, [Validators.required]),
    currencyCode: new FormControl<string | null>(null),
    glAccountId: new FormControl<string | null>(null, [Validators.required]),
    allowNegativeBalance: new FormControl(false, { nonNullable: true }),
    isActive: new FormControl(true, { nonNullable: true }),
    bankName: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(200)] }),
    bankBranch: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(200)] }),
    accountNumber: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(50)] }),
    iban: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(42), Validators.pattern(/^\s*[A-Za-z]{2}\d{2}[A-Za-z0-9 ]{8,40}\s*$|^$/)] }),
    swiftCode: new FormControl('', { nonNullable: true, validators: [Validators.pattern(/^\s*[A-Za-z]{6}[A-Za-z0-9]{2}([A-Za-z0-9]{3})?\s*$|^$/)] }),
    notes: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(2000)] }),
    users: new FormArray<AccountUserForm>([]),
  });
}

export type AccountForm = ReturnType<typeof accountForm>;

export function fillAccountForm(form: AccountForm, a: TreasuryAccountDto): void {
  form.controls.users.clear({ emitEvent: false });
  for (const u of a.users) form.controls.users.push(accountUserForm(u), { emitEvent: false });
  form.reset({
    kind: a.kind,
    code: a.code,
    nameAr: a.nameAr,
    nameEn: a.nameEn,
    branchId: a.branchId,
    currencyCode: a.currencyCode,
    glAccountId: a.glAccountId,
    allowNegativeBalance: a.allowNegativeBalance,
    isActive: a.isActive,
    bankName: a.bankName ?? '',
    bankBranch: a.bankBranch ?? '',
    accountNumber: a.accountNumber ?? '',
    iban: a.iban ?? '',
    swiftCode: a.swiftCode ?? '',
    notes: a.notes ?? '',
    users: a.users.map((u) => ({ userId: u.userId, canReceive: u.canReceive, canPay: u.canPay, paymentLimit: u.paymentLimit ?? null, isCustodian: u.isCustodian })),
  });
}

/** An IBAN and a SWIFT code travel without spaces and in capitals; a cash box has no bank details. */
export function accountRequest(form: AccountForm, rowVersion: string | null): SaveTreasuryAccountRequest {
  const v = form.getRawValue();
  const bank = v.kind === 'BankAccount';
  const text = (s: string) => s.trim() || null;
  return {
    kind: v.kind,
    code: text(v.code),
    nameAr: v.nameAr.trim(),
    nameEn: text(v.nameEn),
    branchId: v.branchId ?? '',
    currencyCode: v.currencyCode,
    glAccountId: v.glAccountId ?? '',
    allowNegativeBalance: v.allowNegativeBalance,
    isActive: v.isActive,
    bankName: bank ? text(v.bankName) : null,
    bankBranch: bank ? text(v.bankBranch) : null,
    accountNumber: bank ? text(v.accountNumber) : null,
    iban: bank ? text(v.iban.replace(/\s+/g, '').toUpperCase()) : null,
    swiftCode: bank ? text(v.swiftCode.replace(/\s+/g, '').toUpperCase()) : null,
    notes: text(v.notes),
    users: v.users
      .filter((u) => !!u.userId)
      .map((u) => ({ userId: u.userId!, canReceive: u.canReceive, canPay: u.canPay, paymentLimit: u.canPay ? u.paymentLimit : null, isCustodian: u.isCustodian })),
    rowVersion,
  };
}

/** The same user twice in the access list (the server refuses it as DUPLICATE_USER). */
export function duplicateUsers(users: readonly { userId: string | null }[]): number[] {
  const seen = new Map<string, number>();
  const twice: number[] = [];
  users.forEach((u, i) => {
    if (!u.userId) return;
    if (seen.has(u.userId)) twice.push(i);
    else seen.set(u.userId, i);
  });
  return twice;
}
