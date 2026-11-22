import type { SaveApprovalRuleRequest } from '../../../core/api/api-types';
import { RuleDraft, emptyStep, fromDto, ruleProblems, toRequest } from './rule-draft';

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
    steps: [{ kind: 'role', approverUserId: null, approverRoleId: 'r1', escalateAfterHours: null, escalateToUserId: null }],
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
    const steps = [
      { ...emptyStep(), kind: 'user' as const, approverRoleId: 'r1' },
      { ...emptyStep(), kind: 'role' as const, approverRoleId: 'r2' },
    ];
    expect(ruleProblems(draft({ steps }))).toEqual([{ path: 'steps.0.approver', code: 'APPROVER_REQUIRED' }]);
  });

  it('checks escalation hours (1–720, whole) and who to escalate to', () => {
    const steps = [
      { ...emptyStep(), approverRoleId: 'r1', escalateAfterHours: 0, escalateToUserId: 'u1' },
      { ...emptyStep(), approverRoleId: 'r1', escalateAfterHours: 721, escalateToUserId: 'u1' },
      { ...emptyStep(), approverRoleId: 'r1', escalateAfterHours: 24, escalateToUserId: null },
      { ...emptyStep(), approverRoleId: 'r1', escalateAfterHours: 24, escalateToUserId: 'u1' },
    ];
    expect(ruleProblems(draft({ steps }))).toEqual([
      { path: 'steps.0.escalateAfterHours', code: 'INVALID_ESCALATION' },
      { path: 'steps.1.escalateAfterHours', code: 'INVALID_ESCALATION' },
      { path: 'steps.2.escalateToUserId', code: 'REQUIRED' },
    ]);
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

  it('numbers the steps in their order and sends only the chosen approver', () => {
    const request = toRequest(
      draft({
        priority: null,
        steps: [
          { kind: 'user', approverUserId: 'u1', approverRoleId: 'r-stale', escalateAfterHours: null, escalateToUserId: 'u-stale' },
          { kind: 'role', approverUserId: 'u-stale', approverRoleId: 'r1', escalateAfterHours: 48, escalateToUserId: 'u2' },
        ],
      }),
      'AAAA',
    );
    expect(request.priority).toBe(0);
    expect(request.rowVersion).toBe('AAAA');
    expect(request.steps).toEqual([
      { order: 1, approverUserId: 'u1', approverRoleId: null, escalateAfterHours: null, escalateToUserId: null },
      { order: 2, approverUserId: null, approverRoleId: 'r1', escalateAfterHours: 48, escalateToUserId: 'u2' },
    ]);
  });

  it('reads a saved rule back in step order with the approver kind', () => {
    const saved: SaveApprovalRuleRequest = {
      ...toRequest(draft(), null),
      steps: [
        { order: 2, approverUserId: null, approverRoleId: 'r1', escalateAfterHours: null, escalateToUserId: null },
        { order: 1, approverUserId: 'u1', approverRoleId: null, escalateAfterHours: 8, escalateToUserId: 'u2' },
      ],
    };
    const back = fromDto(saved);
    expect(back.steps.map((s) => s.kind)).toEqual(['user', 'role']);
    expect(back.steps[0].escalateAfterHours).toBe(8);
  });
});
