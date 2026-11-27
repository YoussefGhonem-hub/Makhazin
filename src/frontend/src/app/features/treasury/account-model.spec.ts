import type { TreasuryAccountDto } from '../../core/api/api-treasury.types';
import { accountForm, accountRequest, accountUserForm, duplicateUsers, fillAccountForm } from './account-model';

const bank: TreasuryAccountDto = {
  id: 'b1',
  kind: 'BankAccount',
  code: 'BNK-01',
  nameAr: 'البنك الأهلي - جاري',
  nameEn: 'National Bank - Current',
  companyId: 'c1',
  branchId: 'br1',
  currencyCode: 'EGP',
  glAccountId: 'gl1',
  glAccountCode: '1121',
  allowNegativeBalance: false,
  isActive: true,
  bankName: 'البنك الأهلي المصري',
  bankBranch: 'مصر الجديدة',
  accountNumber: '1234567890',
  iban: 'EG380019000500000000263180002',
  swiftCode: 'NBEGEGCX',
  notes: null,
  users: [{ userId: 'u1', canReceive: true, canPay: true, paymentLimit: 50000, isCustodian: true }],
  canReceive: true,
  canPay: true,
  paymentLimit: 50000,
  balance: 125000,
  balanceBase: 125000,
  rowVersion: 'AAAA',
};

describe('treasury account form', () => {
  it('round-trips an account and its users', () => {
    const form = accountForm();
    fillAccountForm(form, bank);
    const body = accountRequest(form, bank.rowVersion);
    expect(body).toEqual(expect.objectContaining({ kind: 'BankAccount', code: 'BNK-01', bankName: 'البنك الأهلي المصري', iban: 'EG380019000500000000263180002', rowVersion: 'AAAA' }));
    expect(body.users).toEqual([{ userId: 'u1', canReceive: true, canPay: true, paymentLimit: 50000, isCustodian: true }]);
  });

  it('sends no bank details for a cash box, and no limit for who cannot pay', () => {
    const form = accountForm();
    fillAccountForm(form, bank);
    form.controls.kind.setValue('CashBox');
    form.controls.users.at(0).controls.canPay.setValue(false);
    const body = accountRequest(form, null);
    expect(body.bankName).toBeNull();
    expect(body.iban).toBeNull();
    expect(body.users?.[0].paymentLimit).toBeNull();
  });

  it('cleans the IBAN and SWIFT code', () => {
    const form = accountForm();
    fillAccountForm(form, { ...bank, iban: 'eg38 0019 0005 0000 0000 2631 8000 2', swiftCode: 'nbeg egcx' });
    expect(form.controls.iban.valid).toBe(true);
    const body = accountRequest(form, null);
    expect(body.iban).toBe('EG380019000500000000263180002');
    expect(body.swiftCode).toBe('NBEGEGCX');
    form.controls.swiftCode.setValue('12');
    expect(form.controls.swiftCode.valid).toBe(false);
  });

  it('finds a user given twice', () => {
    expect(duplicateUsers([{ userId: 'a' }, { userId: 'b' }, { userId: 'a' }, { userId: null }])).toEqual([2]);
    expect(accountUserForm().controls.canReceive.value).toBe(true);
  });
});
