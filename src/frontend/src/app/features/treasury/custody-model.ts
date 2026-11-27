import { FormControl, FormGroup, Validators } from '@angular/forms';
import type { CustodyLineDto, SaveCustodyLine } from '../../core/api/api-treasury.types';
import { roundTo } from '../../core/i18n/format';

/** An expense of a custody settlement: a category (which gives the account) or an account, with the supplier's receipt. */
export type CustodyLineForm = FormGroup<{
  id: FormControl<string | null>;
  expenseCategoryId: FormControl<string | null>;
  accountId: FormControl<string | null>;
  description: FormControl<string>;
  supplierName: FormControl<string>;
  invoiceNumber: FormControl<string>;
  costCenterId: FormControl<string | null>;
  taxCodeId: FormControl<string | null>;
  amount: FormControl<number | null>;
  includesTax: FormControl<boolean>;
  taxAmount: FormControl<number | null>;
}>;

export type CustodyLineValues = ReturnType<CustodyLineForm['getRawValue']>;

export function custodyLineForm(values: Partial<CustodyLineValues> = {}): CustodyLineForm {
  return new FormGroup({
    id: new FormControl<string | null>(values.id ?? null),
    expenseCategoryId: new FormControl<string | null>(values.expenseCategoryId ?? null),
    accountId: new FormControl<string | null>(values.accountId ?? null),
    description: new FormControl(values.description ?? '', { nonNullable: true, validators: [Validators.maxLength(300)] }),
    supplierName: new FormControl(values.supplierName ?? '', { nonNullable: true, validators: [Validators.maxLength(200)] }),
    invoiceNumber: new FormControl(values.invoiceNumber ?? '', { nonNullable: true, validators: [Validators.maxLength(60)] }),
    costCenterId: new FormControl<string | null>(values.costCenterId ?? null),
    taxCodeId: new FormControl<string | null>(values.taxCodeId ?? null),
    amount: new FormControl<number | null>(values.amount ?? null, [Validators.min(0)]),
    includesTax: new FormControl(values.includesTax ?? false, { nonNullable: true }),
    taxAmount: new FormControl<number | null>(values.taxAmount ?? null, [Validators.min(0)]),
  });
}

/** A saved line: the amount is before tax, the tax the one saved (given or worked out). */
export function custodyLineFromDto(dto: CustodyLineDto): CustodyLineValues {
  return {
    id: dto.id,
    expenseCategoryId: dto.expenseCategoryId,
    // A category's account is the category's: the line shows the category only.
    accountId: dto.expenseCategoryId ? null : dto.accountId,
    description: dto.description ?? '',
    supplierName: dto.supplierName ?? '',
    invoiceNumber: dto.invoiceNumber ?? '',
    costCenterId: dto.costCenterId,
    taxCodeId: dto.taxCodeId ?? null,
    amount: dto.amount,
    includesTax: false,
    taxAmount: dto.taxCodeId ? dto.taxAmount : null,
  };
}

export function saveCustodyLine(v: CustodyLineValues): SaveCustodyLine {
  return {
    amount: v.amount ?? 0,
    expenseCategoryId: v.expenseCategoryId,
    accountId: v.expenseCategoryId ? null : v.accountId,
    costCenterId: v.costCenterId,
    description: v.description.trim() || null,
    supplierName: v.supplierName.trim() || null,
    invoiceNumber: v.invoiceNumber.trim() || null,
    taxCodeId: v.taxCodeId,
    taxAmount: v.taxCodeId ? v.taxAmount : null,
    amountIncludesTax: !!v.taxCodeId && v.includesTax,
  };
}

export function blankCustodyLine(v: Pick<CustodyLineValues, 'expenseCategoryId' | 'accountId' | 'amount'>): boolean {
  return !v.expenseCategoryId && !v.accountId && !v.amount;
}

export interface CustodyOutcome {
  /** What comes off the custody: the expenses plus cash given back, less what the employee is paid. */
  credit: number;
  /** Left open with the employee after the settlement. */
  remaining: number;
  /** Why the server would refuse it (the key under `treasury.custody.problems`), or null. */
  problem: 'nothing' | 'both' | 'exceeded' | 'reimburseCloses' | null;
}

/**
 * The settlement's effect on an open custody, as the server works it out (ADR 0008, CustodyMath.Settle): cash is either
 * given back or paid out, never both; the settlement takes something off and never more than is open; paying the
 * employee is only for expenses above the custody and closes it exactly.
 */
export function settleCustody(open: number, expenses: number, returned: number, reimbursed: number, decimals: number): CustodyOutcome {
  const credit = roundTo(expenses + returned - reimbursed, decimals);
  const remaining = roundTo(open - credit, decimals);
  let problem: CustodyOutcome['problem'] = null;
  if (returned > 0 && reimbursed > 0) problem = 'both';
  else if (credit <= 0) problem = 'nothing';
  else if (credit > open) problem = 'exceeded';
  else if (reimbursed > 0 && credit !== roundTo(open, decimals)) problem = 'reimburseCloses';
  return { credit, remaining, problem };
}

/** Closing a custody: the unused cash comes back, or the employee is paid what they spent above it. */
export function closeCustody(open: number, expenses: number, decimals: number): { returned: number; reimbursed: number } {
  return expenses <= open ? { returned: roundTo(open - expenses, decimals), reimbursed: 0 } : { returned: 0, reimbursed: roundTo(expenses - open, decimals) };
}
