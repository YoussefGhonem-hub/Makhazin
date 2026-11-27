import { AbstractControl, FormArray, FormControl, FormGroup, ValidationErrors, Validators } from '@angular/forms';
import type {
  AddressKind,
  PartnerAddressDto,
  PartnerBankAccountDto,
  PartnerContactDto,
  PartnerDto,
  PartnerItemInfo,
  PartnerRole,
  PartnerType,
  SavePartnerRequest,
} from '../../core/api/api-partners.types';

/** The countries a partner can be in, shown by name in the user's language (`Intl.DisplayNames`). */
export const COUNTRY_CODES = [
  'EG', 'SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'JO', 'LB', 'IQ', 'SY', 'PS', 'YE', 'LY', 'SD', 'TN', 'DZ', 'MA', 'TR', 'CN', 'IN', 'JP', 'KR', 'TW', 'VN', 'ID', 'MY', 'TH', 'BD', 'PK',
  'US', 'CA', 'MX', 'BR', 'GB', 'IE', 'DE', 'FR', 'IT', 'ES', 'PT', 'NL', 'BE', 'CH', 'AT', 'SE', 'NO', 'DK', 'FI', 'PL', 'CZ', 'RO', 'GR', 'CY', 'RU', 'UA', 'ZA', 'KE', 'ET', 'NG', 'AU',
] as const;

/** A country's name in the user's language; the code itself when the browser does not know it. */
export function countryName(code: string, locale: 'ar' | 'en'): string {
  try {
    return new Intl.DisplayNames([locale === 'ar' ? 'ar-EG' : 'en'], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

// ---- Tax numbers (the same checks as the server's, so a typo shows before saving) ----------------

/** Digits only: Arabic-Indic digits become 0-9; spaces, dashes, dots and slashes go. Letters stay (and fail the check). */
export function idDigits(value: string | null | undefined): string {
  return (value ?? '')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\s\-./_]/g, '');
}

/** Egypt: 9 digits. Saudi Arabia: 15 digits, starting and ending with 3. Other countries and foreign partners are not checked. */
export function validTaxNumber(value: string, country: string, type: PartnerType): boolean {
  const digits = idDigits(value);
  if (!digits || type === 'Foreign') return true;
  if (country === 'EG') return /^\d{9}$/.test(digits);
  if (country === 'SA') return /^3\d{13}3$/.test(digits);
  return true;
}

/** Egypt: 14 digits with a century digit and a real birth date. Saudi Arabia: 10 digits starting with 1 (citizen) or 2 (resident). */
export function validNationalId(value: string, country: string, type: PartnerType): boolean {
  const digits = idDigits(value);
  if (!digits || type === 'Foreign') return true;
  if (country === 'SA') return /^[12]\d{9}$/.test(digits);
  if (country !== 'EG') return true;
  const parts = /^([23])(\d{2})(\d{2})(\d{2})\d{7}$/.exec(digits);
  if (!parts) return false;
  const year = (parts[1] === '2' ? 1900 : 2000) + Number(parts[2]);
  const month = Number(parts[3]);
  const day = Number(parts[4]);
  return month >= 1 && month <= 12 && day >= 1 && day <= new Date(year, month, 0).getDate();
}

/** Egypt: up to 20 digits. Saudi Arabia: exactly 10. */
export function validCommercialRegistration(value: string, country: string, type: PartnerType): boolean {
  const digits = idDigits(value);
  if (!digits || type === 'Foreign') return true;
  if (country === 'EG') return /^\d{1,20}$/.test(digits);
  if (country === 'SA') return /^\d{10}$/.test(digits);
  return true;
}

// ---- The form -------------------------------------------------------------------------------------

export type AddressForm = FormGroup<{
  id: FormControl<string | null>;
  kind: FormControl<AddressKind>;
  street: FormControl<string>;
  buildingNumber: FormControl<string>;
  district: FormControl<string>;
  city: FormControl<string>;
  governorate: FormControl<string>;
  postalCode: FormControl<string>;
  additionalNumber: FormControl<string>;
  country: FormControl<string>;
  isDefault: FormControl<boolean>;
}>;

export type ContactForm = FormGroup<{
  id: FormControl<string | null>;
  name: FormControl<string>;
  jobTitle: FormControl<string>;
  phone: FormControl<string>;
  mobile: FormControl<string>;
  email: FormControl<string>;
  isPrimary: FormControl<boolean>;
}>;

export type BankForm = FormGroup<{
  id: FormControl<string | null>;
  bankName: FormControl<string>;
  accountName: FormControl<string>;
  accountNumber: FormControl<string>;
  iban: FormControl<string>;
  swiftCode: FormControl<string>;
  currencyCode: FormControl<string | null>;
  isDefault: FormControl<boolean>;
}>;

const text = (value: string | null | undefined, max: number, ...more: ((c: AbstractControl) => ValidationErrors | null)[]) =>
  new FormControl(value ?? '', { nonNullable: true, validators: [Validators.maxLength(max), ...more] });

export function addressForm(a: Partial<PartnerAddressDto> = {}, country = 'EG', isDefault = false): AddressForm {
  return new FormGroup({
    id: new FormControl<string | null>(a.id ?? null),
    kind: new FormControl<AddressKind>(a.kind ?? 'Billing', { nonNullable: true }),
    street: text(a.street, 300),
    buildingNumber: text(a.buildingNumber, 20),
    district: text(a.district, 100),
    city: text(a.city, 100),
    governorate: text(a.governorate, 100),
    postalCode: text(a.postalCode, 20),
    additionalNumber: text(a.additionalNumber, 20),
    country: new FormControl(a.country ?? country, { nonNullable: true }),
    isDefault: new FormControl(a.isDefault ?? isDefault, { nonNullable: true }),
  });
}

export function contactForm(c: Partial<PartnerContactDto> = {}, isPrimary = false): ContactForm {
  return new FormGroup({
    id: new FormControl<string | null>(c.id ?? null),
    name: text(c.name, 200, Validators.required),
    jobTitle: text(c.jobTitle, 100),
    phone: text(c.phone, 30),
    mobile: text(c.mobile, 30),
    email: text(c.email, 200, Validators.email),
    isPrimary: new FormControl(c.isPrimary ?? isPrimary, { nonNullable: true }),
  });
}

export function bankForm(b: Partial<PartnerBankAccountDto> = {}, isDefault = false): BankForm {
  return new FormGroup({
    id: new FormControl<string | null>(b.id ?? null),
    bankName: text(b.bankName, 200, Validators.required),
    accountName: text(b.accountName, 200),
    accountNumber: text(b.accountNumber, 50),
    iban: text(b.iban, 40),
    swiftCode: text(b.swiftCode, 11),
    currencyCode: new FormControl<string | null>(b.currencyCode ?? null),
    isDefault: new FormControl(b.isDefault ?? isDefault, { nonNullable: true }),
  });
}

/** At least one of customer and vendor. */
export function roleRequired(group: AbstractControl): ValidationErrors | null {
  const v = group.value as { isCustomer?: boolean; isVendor?: boolean };
  return v.isCustomer || v.isVendor ? null : { BP_ROLE_REQUIRED: true };
}

/** The tax ids against the partner's country and type; each error sits on its own control. */
export function taxIdValidator(check: (value: string, country: string, type: PartnerType) => boolean, code: string) {
  return (control: AbstractControl): ValidationErrors | null => {
    const parent = control.parent as FormGroup | null;
    if (!parent) return null;
    const country = String(parent.get('country')?.value ?? '');
    const type = (parent.get('type')?.value ?? 'Business') as PartnerType;
    return check(String(control.value ?? ''), country, type) ? null : { [code]: true };
  };
}

export function partnerForm() {
  return new FormGroup({
    code: text('', 30, Validators.pattern(/^[0-9A-Za-z._\-/]+$/)),
    type: new FormControl<PartnerType>('Business', { nonNullable: true }),
    nameAr: text('', 200, Validators.required),
    nameEn: text('', 200),
    isActive: new FormControl(true, { nonNullable: true }),
    roles: new FormGroup(
      { isCustomer: new FormControl(true, { nonNullable: true }), isVendor: new FormControl(false, { nonNullable: true }) },
      { validators: roleRequired },
    ),
    country: new FormControl('EG', { nonNullable: true, validators: [Validators.required] }),
    taxNumber: text('', 30, taxIdValidator(validTaxNumber, 'BP_INVALID_TAX_NUMBER')),
    nationalId: text('', 30, taxIdValidator(validNationalId, 'BP_INVALID_NATIONAL_ID')),
    commercialRegistration: text('', 30, taxIdValidator(validCommercialRegistration, 'BP_INVALID_COMMERCIAL_REGISTRATION')),
    region: text('', 100),
    currencyCode: new FormControl<string | null>(null),
    partnerGroupId: new FormControl<string | null>(null),
    paymentTermId: new FormControl<string | null>(null),
    customerTermId: new FormControl<string | null>(null),
    vendorTermId: new FormControl<string | null>(null),
    email: text('', 200, Validators.email),
    phone: text('', 30),
    mobile: text('', 30),
    website: text('', 200),
    notes: text('', 2000),
    addresses: new FormArray<AddressForm>([]),
    contacts: new FormArray<ContactForm>([]),
    bankAccounts: new FormArray<BankForm>([]),
  });
}

export type PartnerForm = ReturnType<typeof partnerForm>;

/** Fills the form from a saved partner (the lists are replaced, so their ids stay with their rows). */
export function fillPartnerForm(form: PartnerForm, p: PartnerDto): void {
  const term = (role: PartnerRole) => p.roles.find((r) => r.role === role)?.paymentTermId ?? null;
  form.controls.addresses.clear({ emitEvent: false });
  form.controls.contacts.clear({ emitEvent: false });
  form.controls.bankAccounts.clear({ emitEvent: false });
  for (const a of p.addresses) form.controls.addresses.push(addressForm(a), { emitEvent: false });
  for (const c of p.contacts) form.controls.contacts.push(contactForm(c), { emitEvent: false });
  for (const b of p.bankAccounts) form.controls.bankAccounts.push(bankForm(b), { emitEvent: false });
  form.patchValue({
    code: p.code,
    type: p.type,
    nameAr: p.nameAr,
    nameEn: p.nameEn,
    isActive: p.isActive,
    roles: { isCustomer: p.isCustomer, isVendor: p.isVendor },
    country: p.country,
    taxNumber: p.taxNumber ?? '',
    nationalId: p.nationalId ?? '',
    commercialRegistration: p.commercialRegistration ?? '',
    region: p.region ?? '',
    currencyCode: p.currencyCode ?? null,
    partnerGroupId: p.partnerGroupId ?? null,
    paymentTermId: p.paymentTermId ?? null,
    customerTermId: term('Customer'),
    vendorTermId: term('Vendor'),
    email: p.email ?? '',
    phone: p.phone ?? '',
    mobile: p.mobile ?? '',
    website: p.website ?? '',
    notes: p.notes ?? '',
  });
}

const clean = (value: string) => value.trim() || null;

/** The request of a save. A blank code asks the server for the next number; a role off drops its own terms. */
export function saveRequest(form: PartnerForm, rowVersion: string | null): SavePartnerRequest {
  const v = form.getRawValue();
  return {
    code: clean(v.code),
    nameAr: v.nameAr.trim(),
    nameEn: clean(v.nameEn),
    type: v.type,
    roles: [
      ...(v.roles.isCustomer ? [{ role: 'Customer' as const, paymentTermId: v.customerTermId }] : []),
      ...(v.roles.isVendor ? [{ role: 'Vendor' as const, paymentTermId: v.vendorTermId }] : []),
    ],
    country: v.country,
    taxNumber: clean(v.taxNumber),
    nationalId: clean(v.nationalId),
    commercialRegistration: clean(v.commercialRegistration),
    region: clean(v.region),
    currencyCode: v.currencyCode,
    partnerGroupId: v.partnerGroupId,
    paymentTermId: v.paymentTermId,
    email: clean(v.email),
    phone: clean(v.phone),
    mobile: clean(v.mobile),
    website: clean(v.website),
    notes: clean(v.notes),
    isActive: v.isActive,
    addresses: v.addresses.map((a) => ({
      id: a.id,
      kind: a.kind,
      street: clean(a.street),
      buildingNumber: clean(a.buildingNumber),
      district: clean(a.district),
      city: clean(a.city),
      governorate: clean(a.governorate),
      postalCode: clean(a.postalCode),
      additionalNumber: clean(a.additionalNumber),
      country: a.country,
      isDefault: a.isDefault,
    })),
    contacts: v.contacts.map((c) => ({ id: c.id, name: c.name.trim(), jobTitle: clean(c.jobTitle), phone: clean(c.phone), mobile: clean(c.mobile), email: clean(c.email), isPrimary: c.isPrimary })),
    bankAccounts: v.bankAccounts.map((b) => ({
      id: b.id,
      bankName: b.bankName.trim(),
      accountName: clean(b.accountName),
      accountNumber: clean(b.accountNumber),
      iban: clean(b.iban),
      swiftCode: clean(b.swiftCode),
      currencyCode: b.currencyCode,
      isDefault: b.isDefault,
    })),
    rowVersion,
  };
}

/** The request that only switches a partner on or off: everything else as it is. */
export function activeRequest(p: PartnerDto, isActive: boolean): SavePartnerRequest {
  const form = partnerForm();
  fillPartnerForm(form, p);
  return { ...saveRequest(form, p.rowVersion), isActive };
}

/** One default address (or bank account, or primary contact) at most: choosing one clears the others. */
export function keepOneDefault(array: FormArray<FormGroup>, index: number, field: 'isDefault' | 'isPrimary'): void {
  array.controls.forEach((row, i) => {
    if (i !== index) row.get(field)?.setValue(false);
  });
}

// ---- The ledger -----------------------------------------------------------------------------------

/** What a customer owes us, or what we owe a vendor, as a positive amount (the ledger is debit-positive). */
export function owedAmount(role: PartnerRole, amount: number): number {
  const value = role === 'Customer' ? amount : -amount;
  return value === 0 ? 0 : value;
}

/** Days past the due date (0 when not due yet). Dates are date-only (`yyyy-MM-dd`). */
export function daysOverdue(dueDate: string, today: string): number {
  const days = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${dueDate}T00:00:00Z`)) / 86_400_000);
  return Math.max(0, days);
}

/** Whether an open item is something still to be paid (an invoice, a bill), not money already given. */
export function isDue(role: PartnerRole, item: Pick<PartnerItemInfo, 'remaining'>): boolean {
  return owedAmount(role, item.remaining) > 0;
}
