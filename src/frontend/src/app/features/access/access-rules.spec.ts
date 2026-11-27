import type { ConflictRuleDto } from '../../core/api/api-access.types';
import type { PermissionCatalogDto, RoleDto } from '../../core/api/api-types';
import { asUserLimits, brokenRules, catalogKeys, effectiveAccess, effectiveLimits, limitProblem, limitRows, limitSetting, ownerOnlyKeys, roleHolds, splitPermission } from './access-rules';

const catalog: PermissionCatalogDto = {
  resources: [
    { key: 'sa.invoices', moduleKey: 'sales', groupAr: 'المبيعات', groupEn: 'Sales', nameAr: 'فواتير المبيعات', nameEn: 'Sales invoices', actions: ['View', 'Create', 'Post'], ownerOnly: false },
    { key: 'tr.payments', moduleKey: 'treasury', groupAr: 'الخزينة', groupEn: 'Treasury', nameAr: 'سندات الصرف', nameEn: 'Payments', actions: ['View', 'Post'], ownerOnly: false },
    { key: 'platform.subscription', moduleKey: 'platform', groupAr: 'الإعدادات', groupEn: 'Settings', nameAr: 'الاشتراك', nameEn: 'Subscription', actions: ['View', 'Edit'], ownerOnly: true },
  ],
  sensitive: [
    { key: 'sensitive.viewCost', moduleKey: 'identity', nameAr: 'رؤية التكلفة', nameEn: 'View cost', readOnly: true, ownerOnly: false },
    { key: 'sensitive.editPrice', moduleKey: 'identity', nameAr: 'تعديل السعر', nameEn: 'Edit price', readOnly: false, ownerOnly: false },
  ],
  limitKinds: ['discount', 'approval', 'cashPayout'],
};

function role(overrides: Partial<RoleDto>): RoleDto {
  return {
    id: 'r',
    key: null,
    nameAr: 'دور',
    nameEn: 'Role',
    descriptionAr: null,
    descriptionEn: null,
    isSystem: false,
    grantsAll: false,
    requiresTwoFactor: false,
    maxDiscountPercent: null,
    permissions: [],
    memberCount: 0,
    rowVersion: 'AA==',
    denies: [],
    limits: [],
    isAccountOwner: false,
    moduleKey: null,
    isExternal: false,
    requiresTrustedDevice: false,
    warnings: [],
    ...overrides,
  };
}

const modules = new Set(['sales', 'treasury', 'platform', 'identity']);
const rep = role({ id: 'rep', nameEn: 'Sales Rep', permissions: ['sa.invoices.view', 'sa.invoices.create'], limits: [{ kind: 'discount', amount: 5 }] });
const cashier = role({ id: 'cashier', nameEn: 'Cashier', permissions: ['sa.invoices.view', 'sa.invoices.post'], denies: ['sa.invoices.create'], limits: [{ kind: 'discount', amount: 2 }] });
const treasurer = role({ id: 'treasurer', nameEn: 'Treasurer', permissions: ['tr.payments.view', 'tr.payments.post'], limits: [{ kind: 'cashPayout', amount: 5000 }, { kind: 'approval', amount: null }] });
const manager = role({ id: 'gm', key: 'general-manager', nameEn: 'General Manager', grantsAll: true, denies: ['tr.payments.post'] });
const owner = role({ id: 'owner', key: 'account-owner', nameEn: 'Account Owner', grantsAll: true, isAccountOwner: true });
const installments = role({ id: 'collector', nameEn: 'Installment collector', moduleKey: 'installments', permissions: ['tr.payments.view'] });

describe('the permission keys of the catalog', () => {
  it('lists every screen action in lower case, then the sensitive permissions', () => {
    expect(catalogKeys(catalog)).toEqual([
      'sa.invoices.view',
      'sa.invoices.create',
      'sa.invoices.post',
      'tr.payments.view',
      'tr.payments.post',
      'platform.subscription.view',
      'platform.subscription.edit',
      'sensitive.viewCost',
      'sensitive.editPrice',
    ]);
    expect([...ownerOnlyKeys(catalog)]).toEqual(['platform.subscription.view', 'platform.subscription.edit']);
    expect(splitPermission('sa.invoices.post')).toEqual({ resource: 'sa.invoices', action: 'post' });
  });
});

describe('effective access (AccessRules.Effective)', () => {
  it('adds up the allows of several roles, and an explicit deny on any role wins', () => {
    const access = effectiveAccess(catalog, [rep, cashier], modules);
    expect([...access.granted].sort()).toEqual(['sa.invoices.post', 'sa.invoices.view']);
    expect([...access.denied]).toEqual(['sa.invoices.create']);
    const create = access.sources.get('sa.invoices.create')!;
    expect(create.granted).toBe(false);
    expect(create.allowedBy.map((r) => r.id)).toEqual(['rep']);
    expect(create.deniedBy.map((r) => r.id)).toEqual(['cashier']);
    expect(access.sources.get('sa.invoices.view')!.allowedBy.map((r) => r.id)).toEqual(['rep', 'cashier']);
  });

  it('gives a "grants all" role everything but the owner-only permissions, and its denies still apply', () => {
    const access = effectiveAccess(catalog, [manager], modules);
    expect(access.granted.has('sa.invoices.post')).toBe(true);
    expect(access.granted.has('sensitive.viewCost')).toBe(true);
    expect(access.granted.has('platform.subscription.view')).toBe(false);
    expect(access.sources.get('platform.subscription.view')!.ownerOnly).toBe(true);
    expect(access.granted.has('tr.payments.post')).toBe(false);
    expect(access.sources.get('tr.payments.post')!.deniedBy.map((r) => r.id)).toEqual(['gm']);
  });

  it('gives an account owner everything, owner-only permissions included, whatever the other roles deny', () => {
    const viaRole = effectiveAccess(catalog, [owner, cashier], modules);
    expect(viaRole.owner).toBe(true);
    expect(viaRole.granted.size).toBe(catalogKeys(catalog).length);
    expect(viaRole.denied.size).toBe(0);
    expect(viaRole.sources.get('sa.invoices.create')!.viaOwnership).toBe(true);
    // The member's own flag counts as well.
    expect(effectiveAccess(catalog, [cashier], modules, true).granted.has('platform.subscription.edit')).toBe(true);
  });

  it('counts a package role only while its module is on', () => {
    const off = effectiveAccess(catalog, [installments], modules);
    expect(off.granted.size).toBe(0);
    expect(off.rolesOff.map((r) => r.id)).toEqual(['collector']);
    const on = effectiveAccess(catalog, [installments], new Set([...modules, 'installments']));
    expect([...on.granted]).toEqual(['tr.payments.view']);
  });

  it('never lets a role other than the Account Owner hold an owner-only permission', () => {
    const sneaky = role({ id: 'x', permissions: ['platform.subscription.view'] });
    expect(effectiveAccess(catalog, [sneaky], modules).granted.has('platform.subscription.view')).toBe(false);
  });
});

describe('role limits (ADR 0012 §6)', () => {
  it('reads a role row as not set, unlimited or an amount', () => {
    expect(limitSetting(treasurer.limits, 'discount')).toEqual({ mode: 'unset' });
    expect(limitSetting(treasurer.limits, 'approval')).toEqual({ mode: 'unlimited' });
    expect(limitSetting(treasurer.limits, 'cashPayout')).toEqual({ mode: 'amount', amount: 5000 });
  });

  it('sends no row for a limit left unset and a null amount for unlimited', () => {
    expect(limitRows({ discount: { mode: 'amount', amount: 7.5 }, approval: { mode: 'unlimited' }, cashPayout: { mode: 'unset' } })).toEqual([
      { kind: 'discount', amount: 7.5 },
      { kind: 'approval', amount: null },
    ]);
  });

  it('checks the amounts: required, not negative, a discount at most 100%', () => {
    expect(limitProblem('discount', { mode: 'amount', amount: null })).toBe('REQUIRED');
    expect(limitProblem('discount', { mode: 'amount', amount: 101 })).toBe('OUT_OF_RANGE');
    expect(limitProblem('approval', { mode: 'amount', amount: -1 })).toBe('OUT_OF_RANGE');
    expect(limitProblem('approval', { mode: 'amount', amount: 250000 })).toBeNull();
    expect(limitProblem('cashPayout', { mode: 'unlimited' })).toBeNull();
  });

  it('applies the most permissive limit among the roles that set one, with its source', () => {
    const limits = effectiveLimits([rep, cashier, treasurer], modules);
    expect(limits.find((l) => l.kind === 'discount')).toMatchObject({ amount: 5, reason: 'role', role: { id: 'rep' } });
    expect(limits.find((l) => l.kind === 'approval')).toMatchObject({ amount: null, reason: 'role', role: { id: 'treasurer' } });
    expect(limits.find((l) => l.kind === 'cashPayout')).toMatchObject({ amount: 5000, reason: 'role' });
    expect(asUserLimits(limits)).toEqual({ maxDiscountPercent: 5, approvalLimit: null, cashPayoutLimit: 5000 });
  });

  it('leaves a limit no role sets unlimited, and owners and "grants all" roles unlimited', () => {
    expect(effectiveLimits([rep], modules).find((l) => l.kind === 'approval')).toMatchObject({ amount: null, reason: 'none' });
    expect(effectiveLimits([rep, manager], modules).every((l) => l.amount === null && l.reason === 'grantsAll')).toBe(true);
    expect(effectiveLimits([rep], modules, true).every((l) => l.reason === 'owner')).toBe(true);
  });
});

describe('segregation of duties (ADR 0012 §9)', () => {
  const rules: ConflictRuleDto[] = [
    { id: 'c1', key: null, permissionA: 'sa.invoices.create', permissionB: 'tr.payments.post', nameAr: 'فاتورة وسداد', nameEn: 'Invoice and pay', isActive: true, isSystem: false, isDormant: false, unknownPermissions: [] },
    { id: 'c2', key: 'po-vs-pay', permissionA: 'pu.orders.create', permissionB: 'tr.payments.post', nameAr: 'أمر شراء وسداد', nameEn: 'PO and pay', isActive: true, isSystem: true, isDormant: true, unknownPermissions: ['pu.orders.create'] },
    { id: 'c3', key: null, permissionA: 'sa.invoices.view', permissionB: 'tr.payments.view', nameAr: 'موقوفة', nameEn: 'Off', isActive: false, isSystem: false, isDormant: false, unknownPermissions: [] },
  ];

  it('flags the active rules whose two permissions are both held; dormant and inactive rules never fire', () => {
    const held = new Set(['sa.invoices.create', 'tr.payments.post', 'sa.invoices.view', 'tr.payments.view', 'pu.orders.create']);
    expect(brokenRules(rules, held).map((r) => r.id)).toEqual(['c1']);
    expect(brokenRules(rules, new Set(['sa.invoices.create']))).toEqual([]);
  });

  it('checks a role by its own grants: its allows (everything for "grants all") minus its denies', () => {
    expect([...roleHolds(cashier, catalog)].sort()).toEqual(['sa.invoices.post', 'sa.invoices.view']);
    const gm = roleHolds(manager, catalog);
    expect(gm.has('tr.payments.post')).toBe(false);
    expect(gm.has('platform.subscription.view')).toBe(false);
    expect(roleHolds(owner, catalog).has('platform.subscription.view')).toBe(true);
  });
});
