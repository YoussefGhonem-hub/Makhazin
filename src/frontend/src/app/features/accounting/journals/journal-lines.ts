import { FormControl, FormGroup, Validators } from '@angular/forms';
import type { CostCenterShare, JournalLineDto, RecurringLineDto, SaveJournalLine, SaveRecurringEntryRequest } from '../../../core/api/api-accounting.types';
import { roundTo } from '../../../core/i18n/format';
import type { LineColumn } from '../../../shared/lines/line-editor.types';

/**
 * A line of a manual journal or a recurring entry as the editor holds it. Null branch, currency and
 * rate take the entry's.
 */
export type JournalLineForm = FormGroup<{
  id: FormControl<string | null>;
  accountId: FormControl<string | null>;
  description: FormControl<string>;
  debit: FormControl<number | null>;
  credit: FormControl<number | null>;
  branchId: FormControl<string | null>;
  currencyCode: FormControl<string | null>;
  exchangeRate: FormControl<number | null>;
  costCenterId: FormControl<string | null>;
  costCenterSplit: FormControl<CostCenterShare[]>;
  projectId: FormControl<string | null>;
  salesRepId: FormControl<string | null>;
}>;

export type JournalLineValues = ReturnType<JournalLineForm['getRawValue']>;

export function journalLineForm(values: Partial<JournalLineValues> = {}): JournalLineForm {
  const line: JournalLineForm = new FormGroup({
    id: new FormControl<string | null>(values.id ?? null),
    accountId: new FormControl<string | null>(values.accountId ?? null),
    description: new FormControl(values.description ?? '', { nonNullable: true, validators: [Validators.maxLength(300)] }),
    debit: new FormControl<number | null>(values.debit ?? null, [Validators.min(0)]),
    credit: new FormControl<number | null>(values.credit ?? null, [Validators.min(0)]),
    branchId: new FormControl<string | null>(values.branchId ?? null),
    currencyCode: new FormControl<string | null>(values.currencyCode ?? null),
    exchangeRate: new FormControl<number | null>(values.exchangeRate ?? null),
    costCenterId: new FormControl<string | null>(values.costCenterId ?? null),
    costCenterSplit: new FormControl<CostCenterShare[]>(values.costCenterSplit ?? [], { nonNullable: true }),
    projectId: new FormControl<string | null>(values.projectId ?? null),
    salesRepId: new FormControl<string | null>(values.salesRepId ?? null),
  });
  // A debit and a credit on one line make no sense: typing one clears the other.
  line.controls.debit.valueChanges.subscribe((v) => {
    if (v && line.controls.credit.value) line.controls.credit.setValue(null, { emitEvent: false });
  });
  line.controls.credit.valueChanges.subscribe((v) => {
    if (v && line.controls.debit.value) line.controls.debit.setValue(null, { emitEvent: false });
  });
  return line;
}

/** Nothing typed on it: not saved, and no new line after it. */
export function isBlankJournalLine(line: Pick<JournalLineForm, 'getRawValue'>): boolean {
  const v = line.getRawValue();
  return !v.accountId && !v.debit && !v.credit && !v.description.trim();
}

/** What is missing on a filled line before it can be saved (the server checks the rest). */
export function lineProblem(v: Pick<JournalLineValues, 'accountId' | 'debit' | 'credit'>): 'account' | 'amount' | null {
  if (!v.accountId) return 'account';
  if (!(v.debit ?? 0) === !(v.credit ?? 0)) return 'amount';
  return null;
}

export interface JournalCurrency {
  /** The entry's currency and rate. */
  currency: string;
  rate: number | null;
  baseCurrency: string;
  baseDecimals: number;
}

/** The currency and the rate a line is in: its own, else the entry's. */
export function lineRate(v: Pick<JournalLineValues, 'currencyCode' | 'exchangeRate'>, entry: JournalCurrency): { currency: string; rate: number } {
  const currency = v.currencyCode || entry.currency;
  if (currency === entry.baseCurrency) return { currency, rate: 1 };
  if (v.exchangeRate) return { currency, rate: v.exchangeRate };
  return { currency, rate: currency === entry.currency ? (entry.rate ?? 0) : 0 };
}

export interface JournalTotals {
  /** In the entry's currency, when every line is in it. */
  debit: number;
  credit: number;
  debitBase: number;
  creditBase: number;
  /** debit − credit, in the entry's currency (one currency) or in the base one (several). */
  difference: number;
  balanced: boolean;
  /** More than one currency on the lines. */
  mixed: boolean;
  lines: number;
}

/**
 * The balance of an entry the way the posting engine checks it: in the transaction currency when every
 * line shares one, and in the base currency. With one currency, what is left of the base rounding (at
 * most a minor unit per line) goes to a line, so it does not unbalance the entry.
 */
export function journalTotals(lines: readonly Pick<JournalLineValues, 'debit' | 'credit' | 'currencyCode' | 'exchangeRate'>[], entry: JournalCurrency, decimals = 2): JournalTotals {
  let debit = 0;
  let credit = 0;
  let debitBase = 0;
  let creditBase = 0;
  let count = 0;
  const currencies = new Set<string>();
  for (const line of lines) {
    const d = line.debit ?? 0;
    const c = line.credit ?? 0;
    if (!d && !c) continue;
    count++;
    const { currency, rate } = lineRate(line, entry);
    currencies.add(currency);
    debit += d;
    credit += c;
    debitBase += roundTo(d * rate, entry.baseDecimals);
    creditBase += roundTo(c * rate, entry.baseDecimals);
  }
  const mixed = currencies.size > 1;
  debit = roundTo(debit, decimals);
  credit = roundTo(credit, decimals);
  debitBase = roundTo(debitBase, entry.baseDecimals);
  creditBase = roundTo(creditBase, entry.baseDecimals);
  const difference = mixed ? roundTo(debitBase - creditBase, entry.baseDecimals) : roundTo(debit - credit, decimals);
  // Lines of one currency at different rates must balance in base too, apart from the rounding of each line.
  const rounding = roundTo(count * 10 ** -entry.baseDecimals, entry.baseDecimals);
  const baseBalances = Math.abs(roundTo(debitBase - creditBase, entry.baseDecimals)) <= (mixed ? 0 : rounding);
  return { debit, credit, debitBase, creditBase, difference, balanced: difference === 0 && baseBalances && debit + credit > 0 && count > 1, mixed, lines: count };
}

/** A base amount of a line, for the base columns of a several-currency entry. */
export function lineBase(v: Pick<JournalLineValues, 'debit' | 'credit' | 'currencyCode' | 'exchangeRate'>, side: 'debit' | 'credit', entry: JournalCurrency): number {
  return roundTo((v[side] ?? 0) * lineRate(v, entry).rate, entry.baseDecimals);
}

/** The sum of a cost-center split; a split is valid at exactly 100 %. */
export function splitTotal(shares: readonly CostCenterShare[]): number {
  return roundTo(
    shares.reduce((sum, s) => sum + (s.percent || 0), 0),
    4,
  );
}

export function splitProblem(shares: readonly (CostCenterShare | { costCenterId: string | null; percent: number | null })[]): 'empty' | 'total' | 'duplicate' | 'share' | null {
  if (shares.length === 0) return 'empty';
  if (shares.some((s) => !s.costCenterId || !s.percent || s.percent <= 0)) return 'share';
  if (new Set(shares.map((s) => s.costCenterId)).size !== shares.length) return 'duplicate';
  return splitTotal(shares as CostCenterShare[]) === 100 ? null : 'total';
}

/** Fills the last share with what is left of 100 %. */
export function remainingPercent(shares: readonly { percent: number | null }[]): number {
  return Math.max(0, roundTo(100 - shares.reduce((sum, s) => sum + (s.percent ?? 0), 0), 4));
}

/** Which optional columns a journal shows. */
export interface JournalColumns {
  branch: boolean;
  currency: boolean;
  project: boolean;
  salesRep: boolean;
}

export const NO_COLUMNS: JournalColumns = { branch: false, currency: false, project: false, salesRep: false };

/** The columns an entry needs because its lines use them. */
export function columnsOf(lines: readonly JournalLineDto[], header: { branchId: string; currencyCode: string; exchangeRate: number }): JournalColumns {
  return {
    branch: lines.some((l) => l.branchId !== header.branchId),
    currency: lines.some((l) => l.currencyCode !== header.currencyCode || l.exchangeRate !== header.exchangeRate),
    project: lines.some((l) => !!l.projectId),
    salesRep: lines.some((l) => !!l.salesRepId),
  };
}

export interface JournalColumnOptions extends JournalColumns {
  /** Several currencies on the lines: the base amounts balance instead of the entered ones. */
  mixed: boolean;
  entry: () => JournalCurrency;
  branchOptions: readonly { value: string; label: string }[];
  /** A recurring entry has one currency and no splits. */
  recurring?: boolean;
}

export function journalColumns(options: JournalColumnOptions): LineColumn<JournalLineForm>[] {
  const columns: LineColumn<JournalLineForm>[] = [
    { field: 'accountId', headerKey: 'lines.account', kind: 'account', width: '260px', noControl: true, mobile: 'main' },
    { field: 'description', headerKey: 'lines.description', kind: 'text' },
  ];
  if (options.currency) {
    columns.push({ field: 'currencyCode', headerKey: 'accounting.journals.currency', kind: 'custom', width: '112px' });
    columns.push({ field: 'exchangeRate', headerKey: 'accounting.journals.rate', kind: 'custom', width: '120px' });
  }
  columns.push({ field: 'debit', headerKey: 'lines.debit', kind: 'money', width: '136px', min: 0, ...(options.mixed ? {} : { total: true, balance: 'debit' as const }) });
  columns.push({ field: 'credit', headerKey: 'lines.credit', kind: 'money', width: '136px', min: 0, ...(options.mixed ? {} : { total: true, balance: 'credit' as const }) });
  if (options.mixed) {
    columns.push({ field: 'debitBase', headerKey: 'accounting.journals.debitBase', kind: 'computed', format: 'money', width: '136px', total: true, balance: 'debit', value: (l) => lineBase(l.getRawValue(), 'debit', options.entry()) });
    columns.push({ field: 'creditBase', headerKey: 'accounting.journals.creditBase', kind: 'computed', format: 'money', width: '136px', total: true, balance: 'credit', value: (l) => lineBase(l.getRawValue(), 'credit', options.entry()) });
  }
  if (options.branch) columns.push({ field: 'branchId', headerKey: 'accounting.journals.branch', kind: 'select', width: '160px', options: options.branchOptions });
  columns.push(options.recurring ? { field: 'costCenterId', headerKey: 'lines.costCenter', kind: 'costCenter', width: '180px' } : { field: 'costCenterId', headerKey: 'lines.costCenter', kind: 'custom', width: '210px' });
  if (options.project) columns.push({ field: 'projectId', headerKey: 'accounting.journals.project', kind: 'custom', width: '180px' });
  if (options.salesRep) columns.push({ field: 'salesRepId', headerKey: 'accounting.journals.salesRep', kind: 'custom', width: '180px' });
  return columns;
}

/** The editor's values of a saved line: what equals the entry's stays empty (it follows the entry). */
export function fromJournalLine(l: JournalLineDto, header: { branchId: string; currencyCode: string; exchangeRate: number }): Partial<JournalLineValues> {
  const own = l.currencyCode !== header.currencyCode;
  return {
    id: l.id,
    accountId: l.accountId,
    description: l.description ?? '',
    debit: l.debit || null,
    credit: l.credit || null,
    branchId: l.branchId === header.branchId ? null : l.branchId,
    currencyCode: own ? l.currencyCode : null,
    exchangeRate: own || l.exchangeRate !== header.exchangeRate ? l.exchangeRate : null,
    costCenterId: l.costCenterId,
    costCenterSplit: l.costCenterSplit ?? [],
    projectId: l.projectId,
    salesRepId: l.salesRepId,
  };
}

export function toJournalLine(v: JournalLineValues): SaveJournalLine {
  return {
    accountId: v.accountId ?? '',
    branchId: v.branchId || null,
    description: v.description.trim() || null,
    debit: v.debit ?? 0,
    credit: v.credit ?? 0,
    currencyCode: v.currencyCode || null,
    exchangeRate: v.exchangeRate || null,
    costCenterId: v.costCenterSplit.length ? null : v.costCenterId,
    projectId: v.projectId,
    salesRepId: v.salesRepId,
    costCenterSplit: v.costCenterSplit.length ? v.costCenterSplit : null,
  };
}

export function fromRecurringLine(l: RecurringLineDto): Partial<JournalLineValues> {
  return { id: l.id, accountId: l.accountId, description: l.description ?? '', debit: l.debit || null, credit: l.credit || null, branchId: l.branchId, costCenterId: l.costCenterId, projectId: l.projectId, salesRepId: l.salesRepId };
}

export function toRecurringLine(v: JournalLineValues): SaveRecurringEntryRequest['lines'][number] {
  return {
    accountId: v.accountId ?? '',
    branchId: v.branchId || null,
    description: v.description.trim() || null,
    debit: v.debit ?? 0,
    credit: v.credit ?? 0,
    costCenterId: v.costCenterId,
    projectId: v.projectId,
    salesRepId: v.salesRepId,
  };
}

/**
 * Where the posting engine's line errors (`details.line`, from 1) go: the form path of that line and
 * the message code, next to FluentValidation's own paths.
 */
export function engineLineError(code: string, details: Record<string, unknown>): Record<string, string> {
  const line = details['line'];
  return typeof line === 'number' && line > 0 ? { [`lines.${line - 1}`]: code } : {};
}
