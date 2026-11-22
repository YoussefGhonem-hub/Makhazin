import type { DocumentStatus } from '../../core/api/api-types';
import { DocumentAction, LifecycleContext, availableActions, displayNumber, documentRoute, idempotencyKey } from './lifecycle';

function ctx(status: DocumentStatus, overrides: Partial<LifecycleContext> = {}, denied: string[] = []): LifecycleContext {
  return {
    status,
    supportsApproval: true,
    supportsPosting: true,
    supportsCancellation: true,
    canDecide: false,
    can: (action) => !denied.includes(action),
    ...overrides,
  };
}

describe('document lifecycle actions (ADR 0003)', () => {
  const cases: [DocumentStatus, Partial<LifecycleContext>, DocumentAction[]][] = [
    ['Draft', {}, ['save', 'submit', 'post', 'delete', 'print']],
    ['PendingApproval', {}, ['cancel', 'print']],
    ['PendingApproval', { canDecide: true }, ['approve', 'reject', 'cancel', 'print']],
    ['Approved', {}, ['post', 'cancel', 'print']],
    ['Posted', {}, ['cancel', 'print']],
    ['Cancelled', {}, ['print']],
  ];

  for (const [status, overrides, expected] of cases) {
    it(`offers ${expected.join(', ')} for ${status}${overrides.canDecide ? ' to the approver' : ''}`, () => {
      expect(availableActions(ctx(status, overrides))).toEqual(expected);
    });
  }

  it('hides what the type does not support', () => {
    expect(availableActions(ctx('Draft', { supportsApproval: false }))).toEqual(['save', 'post', 'delete', 'print']);
    expect(availableActions(ctx('Posted', { supportsCancellation: false }))).toEqual(['print']);
    expect(availableActions(ctx('Approved', { supportsPosting: false }))).toEqual(['cancel', 'print']);
  });

  it('follows the permissions of the type', () => {
    expect(availableActions(ctx('Draft', {}, ['edit']))).toEqual(['post', 'print']);
    expect(availableActions(ctx('Draft', {}, ['post', 'print']))).toEqual(['save', 'submit', 'delete']);
    expect(availableActions(ctx('Posted', {}, ['cancel']))).toEqual(['print']);
  });

  it('makes a new idempotency key for every click', () => {
    const keys = new Set(Array.from({ length: 20 }, () => idempotencyKey()));
    expect(keys.size).toBe(20);
  });

  it('shows the final number once posted, else the draft reference', () => {
    expect(displayNumber({ number: null, draftReference: 'SR-D000002' })).toBe('SR-D000002');
    expect(displayNumber({ number: 'SR-2026-00002', draftReference: 'SR-D000002' })).toBe('SR-2026-00002');
  });

  it('fills the id into a type route', () => {
    expect(documentRoute('/samples/requests/{id}', 'abc')).toBe('/samples/requests/abc');
  });
});
