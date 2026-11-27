import type { PartnerDto } from '../../core/api/api-partners.types';
import { activeRequest, addressForm, bankForm, countryName, daysOverdue, fillPartnerForm, idDigits, isDue, keepOneDefault, owedAmount, partnerForm, saveRequest, validCommercialRegistration, validNationalId, validTaxNumber } from './partner-model';

const partner: PartnerDto = {
  id: 'p1',
  code: 'C-0001',
  nameAr: 'أسواق النور',
  nameEn: 'Al Noor Markets',
  type: 'Business',
  isCustomer: true,
  isVendor: true,
  roles: [
    { role: 'Customer', paymentTermId: 't30' },
    { role: 'Vendor', paymentTermId: null },
  ],
  country: 'EG',
  taxNumber: '312555001',
  nationalId: null,
  commercialRegistration: '55123',
  region: 'القاهرة',
  currencyCode: 'EGP',
  partnerGroupId: 'g1',
  paymentTermId: 't15',
  email: 'info@alnoor.example',
  phone: null,
  mobile: '01012345678',
  website: null,
  notes: null,
  isActive: true,
  addresses: [{ id: 'ad1', kind: 'Billing', street: 'شارع التحرير', buildingNumber: '12', district: null, city: 'الدقي', governorate: 'الجيزة', postalCode: null, additionalNumber: null, country: 'EG', isDefault: true }],
  contacts: [{ id: 'c1', name: 'منى', jobTitle: 'محاسبة', phone: null, mobile: null, email: null, isPrimary: true }],
  bankAccounts: [{ id: 'b1', bankName: 'البنك الأهلي', accountName: null, accountNumber: '123', iban: null, swiftCode: null, currencyCode: 'EGP', isDefault: true }],
  createdAt: '2026-11-01T08:00:00Z',
  rowVersion: 'AAA=',
  warnings: [],
};

describe('tax ids', () => {
  it('read Arabic digits and drop separators', () => {
    expect(idDigits('١٢٣-٤٥٦ ٧٨٩')).toBe('123456789');
    expect(idDigits('۱۲۳/۴۵۶')).toBe('123456');
    expect(idDigits(null)).toBe('');
  });

  it('check Egyptian and Saudi tax numbers, and leave foreign ones alone', () => {
    expect(validTaxNumber('312-555-001', 'EG', 'Business')).toBe(true);
    expect(validTaxNumber('12345', 'EG', 'Business')).toBe(false);
    expect(validTaxNumber('300123456700003', 'SA', 'Business')).toBe(true);
    expect(validTaxNumber('300000000000001', 'SA', 'Business')).toBe(false);
    expect(validTaxNumber('12345', 'EG', 'Foreign')).toBe(true);
    expect(validTaxNumber('AB-1', 'DE', 'Business')).toBe(true);
    expect(validTaxNumber('', 'EG', 'Business')).toBe(true);
  });

  it('check the birth date inside an Egyptian national id', () => {
    expect(validNationalId('29001011234567', 'EG', 'Person')).toBe(true);
    expect(validNationalId('29002301234567', 'EG', 'Person')).toBe(false);
    expect(validNationalId('49001011234567', 'EG', 'Person')).toBe(false);
    expect(validNationalId('30002291234567', 'EG', 'Person')).toBe(true);
    expect(validNationalId('1234567890', 'SA', 'Person')).toBe(true);
    expect(validNationalId('3234567890', 'SA', 'Person')).toBe(false);
  });

  it('check commercial registrations per country', () => {
    expect(validCommercialRegistration('55123', 'EG', 'Business')).toBe(true);
    expect(validCommercialRegistration('55A', 'EG', 'Business')).toBe(false);
    expect(validCommercialRegistration('1010123456', 'SA', 'Business')).toBe(true);
    expect(validCommercialRegistration('10101', 'SA', 'Business')).toBe(false);
  });
});

describe('partner form', () => {
  it('needs at least one role and a valid tax number for the country chosen', () => {
    const form = partnerForm();
    form.patchValue({ nameAr: 'شركة', roles: { isCustomer: false, isVendor: false } });
    expect(form.controls.roles.errors).toEqual({ BP_ROLE_REQUIRED: true });
    form.patchValue({ roles: { isVendor: true }, taxNumber: '12345' });
    expect(form.controls.taxNumber.errors).toEqual({ BP_INVALID_TAX_NUMBER: true });
    form.patchValue({ type: 'Foreign' });
    form.controls.taxNumber.updateValueAndValidity();
    expect(form.valid).toBe(true);
  });

  it('round-trips a saved partner with its rows and role terms', () => {
    const form = partnerForm();
    fillPartnerForm(form, partner);
    const request = saveRequest(form, partner.rowVersion);
    expect(request.roles).toEqual([
      { role: 'Customer', paymentTermId: 't30' },
      { role: 'Vendor', paymentTermId: null },
    ]);
    expect(request.addresses?.[0]).toMatchObject({ id: 'ad1', street: 'شارع التحرير', isDefault: true });
    expect(request.contacts?.[0]).toMatchObject({ id: 'c1', name: 'منى', isPrimary: true });
    expect(request.bankAccounts?.[0]).toMatchObject({ id: 'b1', bankName: 'البنك الأهلي', currencyCode: 'EGP' });
    expect(request.rowVersion).toBe('AAA=');
    expect(request.notes).toBeNull();
  });

  it('asks for the next code when it is left empty and drops the terms of a role that is off', () => {
    const form = partnerForm();
    fillPartnerForm(form, partner);
    form.patchValue({ code: '  ', roles: { isCustomer: false } });
    const request = saveRequest(form, null);
    expect(request.code).toBeNull();
    expect(request.roles).toEqual([{ role: 'Vendor', paymentTermId: null }]);
  });

  it('switches a partner off without touching anything else', () => {
    const request = activeRequest(partner, false);
    expect(request.isActive).toBe(false);
    expect(request.nameAr).toBe(partner.nameAr);
    expect(request.addresses).toHaveLength(1);
    expect(request.rowVersion).toBe(partner.rowVersion);
  });

  it('keeps one default row', () => {
    const form = partnerForm();
    form.controls.addresses.push(addressForm({}, 'EG', true));
    form.controls.addresses.push(addressForm({}, 'EG', true));
    keepOneDefault(form.controls.addresses, 1, 'isDefault');
    expect(form.controls.addresses.getRawValue().map((a) => a.isDefault)).toEqual([false, true]);
    expect(bankForm().controls.bankName.hasError('required')).toBe(true);
  });
});

describe('ledger helpers', () => {
  it('shows what is owed as a positive amount on both ledgers', () => {
    expect(owedAmount('Customer', 100)).toBe(100);
    expect(owedAmount('Vendor', -250)).toBe(250);
    expect(Object.is(owedAmount('Vendor', 0), 0)).toBe(true);
    expect(isDue('Vendor', { remaining: -1 })).toBe(true);
    expect(isDue('Customer', { remaining: -1 })).toBe(false);
  });

  it('counts the days past a due date', () => {
    expect(daysOverdue('2026-11-01', '2026-11-22')).toBe(21);
    expect(daysOverdue('2026-12-01', '2026-11-22')).toBe(0);
  });

  it('names countries in the language', () => {
    expect(countryName('EG', 'en')).toBe('Egypt');
    expect(countryName('EG', 'ar')).toBe('مصر');
  });
});
