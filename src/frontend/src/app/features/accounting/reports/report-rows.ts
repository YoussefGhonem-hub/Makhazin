import type { GeneralLedgerDto, JournalReportDto, StatementDto, StatementLine, TrialBalanceDto, TrialBalanceRow } from '../../../core/api/api-accounting.types';
import { roundTo } from '../../../core/i18n/format';

// ---- Trial balance -------------------------------------------------------------------------------

/** `leaves`: the postable accounts; 1–3: the accounts of that level (and postable ones above it); `tree`: groups and accounts together. */
export type TrialBalanceDetail = 'leaves' | '1' | '2' | '3' | 'tree';

export type TrialBalanceView = TrialBalanceRow & { id: string; indent: number };

/**
 * The rows a detail shows. Group rows carry the sum of their accounts, so a detail is always a cut
 * through the tree (each amount once, and the totals row is the trial balance's total), except `tree`,
 * which shows every level and sums nothing.
 */
export function trialBalanceRows(report: TrialBalanceDto, detail: TrialBalanceDetail): TrialBalanceView[] {
  const row = (r: TrialBalanceRow, indent = 0): TrialBalanceView => ({ ...r, id: r.accountId, indent });
  if (detail === 'tree') return report.rows.map((r) => row(r, r.level - 1));
  if (detail === 'leaves') return report.rows.filter((r) => !r.isGroup).map((r) => row(r));
  const level = Number(detail);
  return report.rows.filter((r) => r.level === level || (!r.isGroup && r.level < level)).map((r) => row(r));
}

/** The level to ask the server for (it answers every account down to it). */
export function trialBalanceLevel(detail: TrialBalanceDetail): number | null {
  return detail === 'leaves' || detail === 'tree' ? null : Number(detail);
}

// ---- Account statement (general ledger) ------------------------------------------------------------

export interface LedgerRow {
  id: string;
  kind: 'opening' | 'line' | 'closing';
  accountId: string;
  account: string;
  entryId: string | null;
  entryNumber: number | null;
  date: string | null;
  sourceType: string | null;
  sourceId: string | null;
  sourceNumber: string | null;
  entryKind: string | null;
  description: string | null;
  branchId: string | null;
  costCenterId: string | null;
  currencyCode: string | null;
  /** In the line's currency, debit positive. */
  amount: number | null;
  debit: number | null;
  credit: number | null;
  balance: number;
}

/** A ledger as rows: each account's opening balance, its lines with the running balance, its closing balance. */
export function ledgerRows(report: GeneralLedgerDto, name: (a: { nameAr: string; nameEn: string }) => string): LedgerRow[] {
  const rows: LedgerRow[] = [];
  const empty = { entryId: null, entryNumber: null, sourceType: null, sourceId: null, sourceNumber: null, entryKind: null, description: null, branchId: null, costCenterId: null, currencyCode: null, amount: null, debit: null, credit: null };
  for (const account of report.accounts) {
    const label = `${account.code} · ${name(account)}`;
    const base = { accountId: account.accountId, account: label };
    rows.push({ ...base, ...empty, id: `${account.accountId}:opening`, kind: 'opening', date: report.from, balance: account.openingBalance });
    account.lines.forEach((l, i) =>
      rows.push({
        ...base,
        id: `${account.accountId}:${i}`,
        kind: 'line',
        entryId: l.entryId,
        entryNumber: l.entryNumber,
        date: l.date,
        sourceType: l.sourceType,
        sourceId: l.sourceId,
        sourceNumber: l.sourceNumber,
        entryKind: l.kind,
        description: l.description,
        branchId: l.branchId,
        costCenterId: l.costCenterId,
        currencyCode: l.currencyCode,
        amount: roundTo(l.debit - l.credit, 6),
        debit: l.debitBase || null,
        credit: l.creditBase || null,
        balance: l.balance,
      }),
    );
    rows.push({ ...base, ...empty, id: `${account.accountId}:closing`, kind: 'closing', date: report.to, balance: account.closingBalance });
  }
  return rows;
}

// ---- Journal ---------------------------------------------------------------------------------------

export interface JournalReportRow {
  id: string;
  entryId: string;
  entry: string;
  entryNumber: number;
  date: string;
  kind: string;
  sourceType: string;
  sourceId: string;
  sourceNumber: string | null;
  accountId: string;
  accountCode: string;
  account: string;
  description: string | null;
  branchId: string;
  debit: number | null;
  credit: number | null;
}

export function journalRows(report: JournalReportDto, name: (a: { nameAr: string; nameEn: string }) => string): JournalReportRow[] {
  return report.entries.flatMap((e) =>
    e.lines.map((l) => ({
      id: `${e.entryId}:${l.lineNo}`,
      entryId: e.entryId,
      entry: `${e.entryNumber} · ${e.date}`,
      entryNumber: e.entryNumber,
      date: e.date,
      kind: e.kind,
      sourceType: e.sourceType,
      sourceId: e.sourceId,
      sourceNumber: e.sourceNumber,
      accountId: l.accountId,
      accountCode: l.accountCode,
      account: name({ nameAr: l.accountNameAr, nameEn: l.accountNameEn }),
      description: l.description ?? e.description,
      branchId: l.branchId,
      debit: l.debitBase || null,
      credit: l.creditBase || null,
    })),
  );
}

// ---- Statements --------------------------------------------------------------------------------------

export interface StatementRow extends StatementLine {
  id: string;
  /** `section`: a heading; `account`: a line that opens its statement; `total`: the sum of a section; `result`: a figure of the statement. */
  kind: 'section' | 'account' | 'total' | 'result';
  indent: number;
  /** The change in percent; null when there is nothing to compare with. */
  percent: number | null;
}

export function changePercent(amount: number, compare: number | null | undefined): number | null {
  if (compare === null || compare === undefined || compare === 0) return null;
  return roundTo(((amount - compare) / Math.abs(compare)) * 100, 1);
}

/** A statement's lines as rows; `hideEmpty` leaves out the sections nothing was booked in. */
export function statementRows(report: StatementDto, hideEmpty = true): StatementRow[] {
  const isHeading = (l: StatementLine) => !l.isTotal && !l.accountId && l.level === 1 && report.lines.some((t) => t.key === `${l.key}.total` || t.key.startsWith(`${l.key}.`));
  const rows: StatementRow[] = [];
  for (const line of report.lines) {
    const kind: StatementRow['kind'] = line.accountId ? 'account' : line.isTotal ? (line.level === 0 ? 'result' : 'total') : isHeading(line) ? 'section' : line.level >= 2 ? 'account' : 'result';
    rows.push({ ...line, id: line.key, kind, indent: kind === 'account' ? 1 : 0, percent: kind === 'section' ? null : changePercent(line.amount, line.compare) });
  }
  if (!hideEmpty) return rows;
  return rows.filter((row) => {
    const section = row.kind === 'section' ? row.key : row.kind === 'total' && row.key.endsWith('.total') ? row.key.slice(0, -'.total'.length) : null;
    if (!section) return true;
    return rows.some((r) => r.kind === 'account' && r.key.startsWith(`${section}.`)) || rows.some((r) => r.kind === 'account' && !r.accountId && section === 'equity');
  });
}
