import type { ConditionDto, ConditionOperator, RuleStepDto, SaveApprovalRuleRequest } from '../../../core/api/api-types';

/** The facts a condition can test (the document types report them when asking for approval). */
export const RULE_FACTS = ['amount', 'discountPercent'] as const;

export const CONDITION_OPERATORS: readonly ConditionOperator[] = ['GreaterThan', 'GreaterOrEqual', 'LessThan', 'LessOrEqual', 'Equal', 'NotEqual'];

export interface StepDraft {
  kind: 'user' | 'role';
  approverUserId: string | null;
  approverRoleId: string | null;
  escalateAfterHours: number | null;
  escalateToUserId: string | null;
}

export interface ConditionDraft {
  fact: string;
  operator: ConditionOperator;
  value: number | null;
}

export interface RuleDraft {
  documentTypeKey: string;
  nameAr: string;
  nameEn: string;
  priority: number | null;
  isActive: boolean;
  companyId: string | null;
  branchId: string | null;
  allowSelfApproval: boolean;
  conditions: ConditionDraft[];
  steps: StepDraft[];
}

export interface RuleProblem {
  /** `nameAr`, `steps`, `steps.1.approver`, `conditions.0.value` … */
  path: string;
  /** A validation code (the server's where it has one). */
  code: string;
}

/**
 * What stops a rule from being saved, with the server's codes (core/Api/CoreSettingsControllers.cs):
 * names, at least one step (STEPS_REQUIRED), an approver per step (APPROVER_REQUIRED), escalation
 * between 1 and 720 hours with someone to escalate to (INVALID_ESCALATION), and complete conditions
 * (INVALID_CONDITION).
 */
export function ruleProblems(draft: RuleDraft): RuleProblem[] {
  const problems: RuleProblem[] = [];
  if (!draft.documentTypeKey) problems.push({ path: 'documentTypeKey', code: 'REQUIRED' });
  if (!draft.nameAr.trim()) problems.push({ path: 'nameAr', code: 'REQUIRED' });
  if (!draft.nameEn.trim()) problems.push({ path: 'nameEn', code: 'REQUIRED' });
  if (draft.steps.length === 0) problems.push({ path: 'steps', code: 'STEPS_REQUIRED' });
  draft.steps.forEach((step, i) => {
    const approver = step.kind === 'user' ? step.approverUserId : step.approverRoleId;
    if (!approver) problems.push({ path: `steps.${i}.approver`, code: 'APPROVER_REQUIRED' });
    const hours = step.escalateAfterHours;
    if (hours !== null && (hours < 1 || hours > 720 || !Number.isInteger(hours))) problems.push({ path: `steps.${i}.escalateAfterHours`, code: 'INVALID_ESCALATION' });
    if (hours !== null && !step.escalateToUserId) problems.push({ path: `steps.${i}.escalateToUserId`, code: 'REQUIRED' });
  });
  draft.conditions.forEach((condition, i) => {
    if (!condition.fact.trim() || condition.fact.length > 50) problems.push({ path: `conditions.${i}.fact`, code: 'INVALID_CONDITION' });
    if (condition.value === null || !Number.isFinite(condition.value)) problems.push({ path: `conditions.${i}.value`, code: 'REQUIRED' });
  });
  return problems;
}

/** The request body for a valid draft (steps numbered in their order). */
export function toRequest(draft: RuleDraft, rowVersion: string | null): SaveApprovalRuleRequest {
  return {
    documentTypeKey: draft.documentTypeKey,
    nameAr: draft.nameAr.trim(),
    nameEn: draft.nameEn.trim(),
    priority: draft.priority ?? 0,
    isActive: draft.isActive,
    companyId: draft.companyId,
    branchId: draft.branchId,
    allowSelfApproval: draft.allowSelfApproval,
    conditions: draft.conditions.map<ConditionDto>((c) => ({ fact: c.fact.trim(), operator: c.operator, value: c.value ?? 0 })),
    steps: draft.steps.map<RuleStepDto>((s, i) => ({
      order: i + 1,
      approverUserId: s.kind === 'user' ? s.approverUserId : null,
      approverRoleId: s.kind === 'role' ? s.approverRoleId : null,
      escalateAfterHours: s.escalateAfterHours,
      escalateToUserId: s.escalateAfterHours !== null ? s.escalateToUserId : null,
    })),
    rowVersion,
  };
}

/** A saved rule as an editable draft. */
export function fromDto(rule: SaveApprovalRuleRequest): RuleDraft {
  return {
    documentTypeKey: rule.documentTypeKey,
    nameAr: rule.nameAr,
    nameEn: rule.nameEn,
    priority: rule.priority,
    isActive: rule.isActive,
    companyId: rule.companyId,
    branchId: rule.branchId,
    allowSelfApproval: rule.allowSelfApproval,
    conditions: rule.conditions.map((c) => ({ fact: c.fact, operator: c.operator, value: c.value })),
    steps: [...rule.steps]
      .sort((a, b) => a.order - b.order)
      .map((s) => ({
        kind: s.approverRoleId && !s.approverUserId ? 'role' : 'user',
        approverUserId: s.approverUserId,
        approverRoleId: s.approverRoleId,
        escalateAfterHours: s.escalateAfterHours,
        escalateToUserId: s.escalateToUserId,
      })),
  };
}

export function emptyStep(): StepDraft {
  return { kind: 'role', approverUserId: null, approverRoleId: null, escalateAfterHours: null, escalateToUserId: null };
}
