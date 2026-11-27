import type { SaveApprovalRuleRequest } from '../../../core/api/api-types';
import { RuleDraft, StepDraft, emptyStep, escalationKindOf, fromDto, ruleProblems, toRequest } from './rule-draft';

function step(overrides: Partial<StepDraft> = {}): StepDraft {
  return { ...emptyStep(), approverRoleId: 'r1', ...overrides };
}

function draft(overrides: Partial<RuleDraft> = {}): RuleDraft {
  return {
    documentTypeKey: 'samples.request',
    nameAr: 'المبالغ الكبيرة',
    nameEn: 'Large amounts',
    priority: 0,
    isActive: true,
    companyId: null,
    branchId: null,
    allowSelfApproval: false,
    conditions: [{ fact: 'amount', operator: 'GreaterOrEqual', value: 5000 }],
    steps: [step()],
    ...overrides,
  };
}

describe('approval rule editor validation (the server codes of SaveApprovalRuleRequestValidator)', () => {
  it('accepts a complete rule', () => {
    expect(ruleProblems(draft())).toEqual([]);
  });

  it('needs names, a document type and at least one step', () => {
    const problems = ruleProblems(draft({ nameAr: ' ', nameEn: '', documentTypeKey: '', steps: [] }));
    expect(problems).toEqual([
      { path: 'documentTypeKey', code: 'REQUIRED' },
      { path: 'nameAr', code: 'REQUIRED' },
      { path: 'nameEn', code: 'REQUIRED' },
      { path: 'steps', code: 'STEPS_REQUIRED' },
    ]);
  });

  it('needs the approver of the chosen kind on every step', () => {
    const steps = [step({ kind: 'user' }), step({ kind: 'role', approverRoleId: 'r2' })];
    expect(ruleProblems(draft({ steps }))).toEqual([{ path: 'steps.0.approver', code: 'APPROVER_REQUIRED' }]);
  });

  it('checks escalation hours (1–720, whole) and the person or role escalated to', () => {
    const steps = [
      step({ escalateAfterHours: 0, escalateKind: 'user', escalateToUserId: 'u1' }),
      step({ escalateAfterHours: 721, escalateKind: 'user', escalateToUserId: 'u1' }),
      step({ escalateAfterHours: 24, escalateKind: 'user', escalateToUserId: null }),
      step({ escalateAfterHours: 24, escalateKind: 'role', escalateToRoleId: null }),
      step({ escalateAfterHours: 24, escalateKind: 'role', escalateToRoleId: 'gm' }),
      step({ escalateAfterHours: 2.5, escalateKind: 'owner' }),
    ];
    expect(ruleProblems(draft({ steps }))).toEqual([
      { path: 'steps.0.escalateAfterHours', code: 'INVALID_ESCALATION' },
      { path: 'steps.1.escalateAfterHours', code: 'INVALID_ESCALATION' },
      { path: 'steps.2.escalateToUserId', code: 'REQUIRED' },
      { path: 'steps.3.escalateToRoleId', code: 'REQUIRED' },
      { path: 'steps.5.escalateAfterHours', code: 'INVALID_ESCALATION' },
    ]);
  });

  it('lets an overdue step go to an account owner with nobody named (the server falls back to the owner)', () => {
    expect(ruleProblems(draft({ steps: [step({ escalateAfterHours: 24, escalateKind: 'owner' })] }))).toEqual([]);
  });

  it('needs complete conditions', () => {
    const conditions = [
      { fact: '', operator: 'Equal' as const, value: 1 },
      { fact: 'amount', operator: 'LessThan' as const, value: null },
    ];
    expect(ruleProblems(draft({ conditions }))).toEqual([
      { path: 'conditions.0.fact', code: 'INVALID_CONDITION' },
      { path: 'conditions.1.value', code: 'REQUIRED' },
    ]);
  });

  it('numbers the steps in their order and sends only the chosen approver and escalation target', () => {
    const request = toRequest(
      draft({
        priority: null,
        steps: [
          step({ kind: 'user', approverUserId: 'u1', approverRoleId: 'r-stale', escalateToUserId: 'u-stale', escalateToRoleId: 'r-stale' }),
          step({ kind: 'role', approverUserId: 'u-stale', escalateAfterHours: 48, escalateKind: 'user', escalateToUserId: 'u2', escalateToRoleId: 'r-stale' }),
          step({ escalateAfterHours: 24, escalateKind: 'role', escalateToUserId: 'u-stale', escalateToRoleId: 'gm' }),
          step({ escalateAfterHours: 12, escalateKind: 'owner', escalateToUserId: 'u-stale', escalateToRoleId: 'r-stale' }),
        ],
      }),
      'AAAA',
    );
    expect(request.priority).toBe(0);
    expect(request.rowVersion).toBe('AAAA');
    expect(request.steps).toEqual([
      { order: 1, approverUserId: 'u1', approverRoleId: null, escalateAfterHours: null, escalateToUserId: null, escalateToRoleId: null },
      { order: 2, approverUserId: null, approverRoleId: 'r1', escalateAfterHours: 48, escalateToUserId: 'u2', escalateToRoleId: null },
      { order: 3, approverUserId: null, approverRoleId: 'r1', escalateAfterHours: 24, escalateToUserId: null, escalateToRoleId: 'gm' },
      { order: 4, approverUserId: null, approverRoleId: 'r1', escalateAfterHours: 12, escalateToUserId: null, escalateToRoleId: null },
    ]);
  });

  it('reads a saved rule back in step order with the approver and escalation kinds', () => {
    const saved: SaveApprovalRuleRequest = {
      ...toRequest(draft(), null),
      steps: [
        { order: 2, approverUserId: null, approverRoleId: 'r1', escalateAfterHours: 24, escalateToUserId: null, escalateToRoleId: 'gm' },
        { order: 1, approverUserId: 'u1', approverRoleId: null, escalateAfterHours: 8, escalateToUserId: 'u2' },
      ],
    };
    const back = fromDto(saved);
    expect(back.steps.map((s) => s.kind)).toEqual(['user', 'role']);
    expect(back.steps.map((s) => s.escalateKind)).toEqual(['user', 'role']);
    expect(back.steps[0].escalateAfterHours).toBe(8);
    expect(back.steps[1].escalateToRoleId).toBe('gm');
  });

  it('names the escalation target the way the server resolves it: the person, else the role, else an owner', () => {
    expect(escalationKindOf({ escalateToUserId: 'u1', escalateToRoleId: 'gm' })).toBe('user');
    expect(escalationKindOf({ escalateToUserId: null, escalateToRoleId: 'gm' })).toBe('role');
    expect(escalationKindOf({ escalateToUserId: null, escalateToRoleId: null })).toBe('owner');
  });
});
