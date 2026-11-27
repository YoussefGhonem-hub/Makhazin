import type { AccessReviewUserDto } from '../../core/api/api-access.types';
import { IDLE_WARNING_SECONDS, idlePhase } from './idle-sign-out';
import { reviewFilter, type ReviewFilters } from './review-filter';

const none: ReviewFilters = { module: null, permission: null, role: null, user: null, conflicts: false, sensitive: false, denies: false, activeOnly: false };

function user(overrides: Partial<AccessReviewUserDto>): AccessReviewUserDto {
  return {
    userId: 'u',
    displayName: 'Someone',
    email: 'someone@example.com',
    isActive: true,
    isOwner: false,
    kind: 'Member',
    twoFactorEnabled: true,
    roles: [],
    scope: { allBranches: true, branchIds: [], ownCustomersOnly: false },
    scopeBranches: [],
    permissionCount: 0,
    permissions: [],
    denied: [],
    sensitivePermissions: [],
    limits: { maxDiscountPercent: null, approvalLimit: null, cashPayoutLimit: null },
    requiresTrustedDevice: false,
    conflicts: [],
    ...overrides,
  };
}

const sara = user({
  userId: 'sara',
  roles: [{ id: 'accountant', key: 'accountant', nameAr: 'محاسب', nameEn: 'Accountant', inForce: true, isExternal: false }],
  permissions: ['gl.journals.view', 'tr.payments.post', 'sensitive.viewCost'],
  sensitivePermissions: ['sensitive.viewCost'],
  conflicts: [{ ruleId: 'c1', nameAr: 'أمر شراء وسداد', nameEn: 'PO and pay', permissionA: 'pu.orders.create', permissionB: 'tr.payments.post' }],
});
const omar = user({
  userId: 'omar',
  isActive: false,
  roles: [{ id: 'rep', key: 'sales-rep', nameAr: 'مندوب', nameEn: 'Sales Rep', inForce: true, isExternal: false }],
  permissions: ['sa.invoices.view'],
  denied: ['sa.invoices.post'],
});
const moduleOf = (key: string) => ({ gl: 'accounting', tr: 'treasury', sa: 'sales', sensitive: 'identity' })[key.split('.')[0]] ?? null;

describe('access review filters (by module, permission, role and person)', () => {
  const run = (filters: Partial<ReviewFilters>) => [sara, omar].filter(reviewFilter({ ...none, ...filters }, moduleOf)).map((u) => u.userId);

  it('keeps everyone without filters', () => {
    expect(run({})).toEqual(['sara', 'omar']);
  });

  it('filters by module, permission, role and person', () => {
    expect(run({ module: 'treasury' })).toEqual(['sara']);
    expect(run({ module: 'sales' })).toEqual(['omar']);
    expect(run({ permission: 'sa.invoices.view' })).toEqual(['omar']);
    expect(run({ role: 'accountant' })).toEqual(['sara']);
    expect(run({ user: 'omar' })).toEqual(['omar']);
  });

  it('finds conflicts, sensitive permissions, denies and active members', () => {
    expect(run({ conflicts: true })).toEqual(['sara']);
    expect(run({ sensitive: true })).toEqual(['sara']);
    expect(run({ denies: true })).toEqual(['omar']);
    expect(run({ activeOnly: true })).toEqual(['sara']);
  });
});

describe('idle sign-out timer', () => {
  const minute = 60_000;

  it('stays active until a minute before the period, then warns, then expires', () => {
    const start = 1_000_000;
    expect(idlePhase(start, start + 3 * minute, 5)).toMatchObject({ phase: 'active', msToNext: minute });
    expect(idlePhase(start, start + 4 * minute + 30_000, 5)).toMatchObject({ phase: 'warning', msLeft: 30_000 });
    expect(idlePhase(start, start + 5 * minute, 5)).toMatchObject({ phase: 'expired', msLeft: 0 });
    expect(IDLE_WARNING_SECONDS).toBe(60);
  });

  it('treats activity in the future (another tab, clock skew) as now', () => {
    expect(idlePhase(2_000_000, 1_000_000, 5)).toMatchObject({ phase: 'active', msLeft: 5 * minute });
  });
});
