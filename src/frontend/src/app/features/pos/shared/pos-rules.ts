/**
 * The rules the POS back-office screens compute themselves (P13, ADR 0015): the terminal code and its tenders (§2: exactly one active cash
 * method, on the terminal's cash box; a card on a bank account), the 24-hour e-receipt deadline levels (§14.6: 12 h, 20 h, past 24 h), how a
 * device is doing from what it last reported (§3, §14.5), the e-receipt issue codes in words (§14.4), the device number formats (§3) and the
 * supervisor PIN (§6). Pure functions: the screens and the unit tests call them the same way.
 */
import type { CountItem, EReceiptState, PaymentMethodBody, PosDeviceDto, PosPaymentKind } from '../../../core/api/api-pos.types';

// ------------------------------------------------------------------------------------------------
// Terminals and their tenders (§2)
// ------------------------------------------------------------------------------------------------

/** A terminal code: upper-case Latin letters and digits, at most 10 (`DeviceNumbering.IsValidTerminalCode`). */
export const TERMINAL_CODE = /^[A-Z0-9]{1,10}$/;

/** A tender key as the till sends it: lower-case letters, digits, `-` and `_`, at most 30. */
export const METHOD_KEY = /^[a-z0-9_-]{1,30}$/;

export function terminalCode(text: string | null | undefined): string {
  return (text ?? '').trim().toUpperCase();
}

export function isTerminalCode(text: string | null | undefined): boolean {
  return TERMINAL_CODE.test(terminalCode(text));
}

export function methodKey(text: string | null | undefined): string {
  return (text ?? '').trim().toLowerCase();
}

/** One tender row of the terminal form. */
export interface MethodDraft {
  key: string;
  kind: PosPaymentKind;
  nameAr: string;
  nameEn: string;
  treasuryAccountId: string | null;
  isActive: boolean;
}

export type MethodProblemCode = 'keyInvalid' | 'keyDuplicate' | 'nameRequired' | 'accountRequired' | 'cardOnBank' | 'oneCash';

/** A problem of the tenders: on one row and field, or (`index` null) on the list as a whole. */
export interface MethodProblem {
  index: number | null;
  field: 'key' | 'nameAr' | 'treasuryAccountId' | null;
  code: MethodProblemCode;
}

/**
 * What is wrong with a terminal's tenders, as the server checks them (`PosSetupService.ApplyTerminalAsync`): each key valid and used once,
 * an Arabic name, an account (a cash method always lands on the cash box, so it needs none of its own; a card method on a bank account, when
 * `kindOf` knows the account), and exactly one active cash method.
 */
export function methodProblems(methods: readonly MethodDraft[], kindOf: (accountId: string) => string | null = () => null): MethodProblem[] {
  const problems: MethodProblem[] = [];
  const seen = new Set<string>();
  methods.forEach((m, index) => {
    const key = methodKey(m.key);
    if (!METHOD_KEY.test(key)) problems.push({ index, field: 'key', code: 'keyInvalid' });
    else if (seen.has(key)) problems.push({ index, field: 'key', code: 'keyDuplicate' });
    seen.add(key);
    if (!m.nameAr.trim()) problems.push({ index, field: 'nameAr', code: 'nameRequired' });
    if (m.kind !== 'Cash') {
      if (!m.treasuryAccountId) problems.push({ index, field: 'treasuryAccountId', code: 'accountRequired' });
      else if (m.kind === 'Card' && kindOf(m.treasuryAccountId) !== null && kindOf(m.treasuryAccountId) !== 'BankAccount') {
        problems.push({ index, field: 'treasuryAccountId', code: 'cardOnBank' });
      }
    }
  });
  if (methods.filter((m) => m.kind === 'Cash' && m.isActive).length !== 1) problems.push({ index: null, field: null, code: 'oneCash' });
  return problems;
}

/** The tenders as the API takes them: cash on the terminal's cash box, the order as listed (10, 20, …), keys and names trimmed. */
export function methodBodies(methods: readonly MethodDraft[], cashBoxId: string): PaymentMethodBody[] {
  return methods.map((m, i) => ({
    key: methodKey(m.key),
    kind: m.kind,
    nameAr: m.nameAr.trim(),
    nameEn: m.nameEn.trim() || null,
    treasuryAccountId: m.kind === 'Cash' ? cashBoxId : (m.treasuryAccountId ?? ''),
    sortOrder: (i + 1) * 10,
    isActive: m.isActive,
  }));
}

/** A new terminal's tenders: cash into its box. */
export function defaultMethods(): MethodDraft[] {
  return [{ key: 'cash', kind: 'Cash', nameAr: 'نقدي', nameEn: 'Cash', treasuryAccountId: null, isActive: true }];
}

/** A key for a new tender of a kind that the list does not use yet (`card`, `card-2`, …). */
export function nextMethodKey(methods: readonly { key: string }[], kind: PosPaymentKind): string {
  const base = kind === 'Card' ? 'card' : kind === 'Cash' ? 'cash' : 'other';
  const used = new Set(methods.map((m) => methodKey(m.key)));
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

// ------------------------------------------------------------------------------------------------
// The 24-hour e-receipt deadline (§14.1, §14.6)
// ------------------------------------------------------------------------------------------------

const HOUR = 3_600_000;
export const SUBMIT_HOURS = 24;

/** How old the oldest receipt is, as the alerts count it: 0 (in time), 12, 20 or 24 (past its deadline). */
export type DeadlineLevel = 0 | 12 | 20 | 24;

export interface Deadline {
  /** Hours left before the deadline (negative once past it). */
  hoursLeft: number;
  level: DeadlineLevel;
}

/** The level of a deadline at `now`: 12 h or less left is 12, 4 h or less 20, past it 24 (the alert levels by age). */
export function deadlineOf(submitBy: string | Date, now: number): Deadline {
  const hoursLeft = (new Date(submitBy).getTime() - now) / HOUR;
  const age = SUBMIT_HOURS - hoursLeft;
  return { hoursLeft, level: age >= 24 ? 24 : age >= 20 ? 20 : age >= 12 ? 12 : 0 };
}

/** The deadline of a receipt issued at `issuedAt` (issued + 24 h). */
export function deadlineFromIssue(issuedAt: string | Date, now: number): Deadline {
  return deadlineOf(new Date(new Date(issuedAt).getTime() + SUBMIT_HOURS * HOUR), now);
}

/** Only receipts still waiting for the ETA run against their 24 hours; a late one is past it. */
export function eReceiptDeadline(e: { state: EReceiptState; submitBy: string }, now: number): Deadline | null {
  if (e.state === 'Pending') return deadlineOf(e.submitBy, now);
  if (e.state === 'Late') return { ...deadlineOf(e.submitBy, now), level: 24 };
  return null;
}

/** A Pending e-receipt with 12 hours or less before its deadline (the home's "near the deadline"). */
export function isNearDeadline(e: { state: EReceiptState; submitBy: string }, now: number): boolean {
  return e.state === 'Pending' && deadlineOf(e.submitBy, now).hoursLeft <= 12;
}

/** The badge tone of a level. */
export function levelTone(level: DeadlineLevel): 'neutral' | 'attention' | 'warning' | 'danger' {
  return level === 24 ? 'danger' : level === 20 ? 'warning' : level === 12 ? 'attention' : 'neutral';
}

// ------------------------------------------------------------------------------------------------
// Devices (§3, §14.5)
// ------------------------------------------------------------------------------------------------

/** A selling device that has not called for this long is "silent" (it heartbeats every few minutes while it runs). */
export const SILENT_MINUTES = 15;

export type DeviceHealth = 'revoked' | 'online' | 'silent' | 'idle' | 'never';

type DeviceContact = Pick<PosDeviceDto, 'revokedAt' | 'lastSeenAt' | 'lastSyncAt' | 'heartbeatAt' | 'hasOpenShift'>;

/** The device's last call: its last request, sync or heartbeat, whichever is latest. */
export function lastContact(d: Pick<PosDeviceDto, 'lastSeenAt' | 'lastSyncAt' | 'heartbeatAt'>): string | null {
  const times = [d.lastSeenAt, d.lastSyncAt, d.heartbeatAt].filter((t): t is string => !!t);
  if (!times.length) return null;
  return times.reduce((a, b) => (new Date(b).getTime() > new Date(a).getTime() ? b : a));
}

/**
 * How a device is doing: revoked; online (called within 15 minutes); silent (a shift open on it and no call for 15 minutes: it is offline
 * or switched off, and may be selling); idle (no shift open, not heard from lately); never (registered, never called).
 */
export function deviceHealth(d: DeviceContact, now: number): DeviceHealth {
  if (d.revokedAt) return 'revoked';
  const last = lastContact(d);
  if (!last) return d.hasOpenShift ? 'silent' : 'never';
  if (now - new Date(last).getTime() <= SILENT_MINUTES * 60_000) return 'online';
  return d.hasOpenShift ? 'silent' : 'idle';
}

/** The tone of a health. */
export function healthTone(health: DeviceHealth): 'success' | 'warning' | 'neutral' | 'danger' {
  return health === 'online' ? 'success' : health === 'silent' ? 'warning' : health === 'revoked' ? 'danger' : 'neutral';
}

/** Minutes since a moment (rounded down, never negative). */
export function minutesSince(at: string | null | undefined, now: number): number | null {
  return at ? Math.max(0, Math.floor((now - new Date(at).getTime()) / 60_000)) : null;
}

/** A device number from its series' format (`T01-02-{seq:000000}` → `T01-02-000124`). */
export function formatSeries(format: string, sequence: number): string {
  return format.replace(/\{seq:(0+)\}/, (_, zeros: string) => String(sequence).padStart(zeros.length, '0'));
}

// ------------------------------------------------------------------------------------------------
// E-receipt issues (§14.4)
// ------------------------------------------------------------------------------------------------

/** The plain issue codes the server records, each with its own sentence. */
export const KNOWN_ISSUES = [
  'missing',
  'uuidMismatch',
  'chainBroken',
  'serialMismatch',
  'numberMismatch',
  'rinMismatch',
  'branchMismatch',
  'typeMismatch',
  'referenceMismatch',
  'uuidDuplicate',
  'clockAhead',
  'qrMismatch',
] as const;

/** Issues that are notes only: they never make an e-receipt need a correction. */
const NOTES = new Set<string>(['clockAhead', 'qrMismatch']);

export type ParsedIssue =
  | { kind: 'known'; code: (typeof KNOWN_ISSUES)[number]; note: boolean }
  | { kind: 'json'; code: string; note: false }
  | { kind: 'field'; path: string; code: string; note: false }
  | { kind: 'totals'; field: string; line: number | null; part: string; note: false }
  | { kind: 'unknown'; code: string; note: false };

/** Reads an issue code: `uuidMismatch`, `json:TAX_ETA_NUMBER_FORMAT`, `field:seller.rin:TAX_ETA_REQUIRED`, `totals:itemData[1].total`, … */
export function parseIssue(code: string): ParsedIssue {
  if ((KNOWN_ISSUES as readonly string[]).includes(code)) return { kind: 'known', code: code as (typeof KNOWN_ISSUES)[number], note: NOTES.has(code) };
  if (code.startsWith('json:')) return { kind: 'json', code: code.slice(5), note: false };
  if (code.startsWith('field:')) {
    const rest = code.slice(6);
    const at = rest.lastIndexOf(':');
    return at > 0 ? { kind: 'field', path: rest.slice(0, at), code: rest.slice(at + 1), note: false } : { kind: 'field', path: rest, code: '', note: false };
  }
  if (code.startsWith('totals:')) {
    const field = code.slice(7);
    const line = /^itemData\[(\d+)\]\.(\w+)$/.exec(field);
    if (line) return { kind: 'totals', field, line: Number(line[1]) + 1, part: line[2], note: false };
    const tax = /^taxTotals\[(\w+)\]$/.exec(field);
    if (tax) return { kind: 'totals', field, line: null, part: `taxTotals:${tax[1]}`, note: false };
    return { kind: 'totals', field, line: null, part: field, note: false };
  }
  return { kind: 'unknown', code, note: false };
}

export type Translate = (key: string, params?: Record<string, string | number>) => string;

/**
 * An issue in words (`pos.eReceipts.issues.*`): a known code has its sentence; a JSON or field problem names the ETA check that failed
 * (`pos.eReceipts.codes.TAX_ETA_*` when worded, else the code); a totals difference names the total, the tax type or the line and figure.
 */
export function issueText(code: string, t: Translate, has: (key: string) => boolean): string {
  const issue = parseIssue(code);
  const check = (c: string) => (c && has(`pos.eReceipts.codes.${c}`) ? t(`pos.eReceipts.codes.${c}`) : c);
  switch (issue.kind) {
    case 'known':
      return t(`pos.eReceipts.issues.${issue.code}`);
    case 'json':
      return t('pos.eReceipts.issues.json', { problem: check(issue.code) });
    case 'field':
      return t('pos.eReceipts.issues.field', { field: issue.path, problem: check(issue.code) || t('pos.eReceipts.issues.invalidValue') });
    case 'totals': {
      if (issue.line !== null) {
        const part = has(`pos.eReceipts.totals.${issue.part}`) ? t(`pos.eReceipts.totals.${issue.part}`) : issue.part;
        return t('pos.eReceipts.issues.lineTotals', { line: issue.line, part });
      }
      if (issue.part.startsWith('taxTotals:')) return t('pos.eReceipts.issues.taxTotals', { type: issue.part.slice(10) });
      if (issue.part === 'itemData') return t('pos.eReceipts.issues.lineCount');
      const part = has(`pos.eReceipts.totals.${issue.part}`) ? t(`pos.eReceipts.totals.${issue.part}`) : issue.part;
      return t('pos.eReceipts.issues.totals', { part });
    }
    default:
      return t('pos.eReceipts.issues.unknown', { code: issue.code });
  }
}

/** The flags of a list row (`negativeStock,offline`) as a list. */
export function flagList(flags: string | null | undefined): string[] {
  return (flags ?? '').split(',').map((f) => f.trim()).filter(Boolean);
}

// ------------------------------------------------------------------------------------------------
// Shifts (§4)
// ------------------------------------------------------------------------------------------------

/** The counts a supervisor typed for a forced close: only the tenders given a number (≥ 0); the others count as expected. */
export function forcedCounts(entered: Readonly<Record<string, number | null | undefined>>): CountItem[] {
  return Object.entries(entered)
    .filter((e): e is [string, number] => typeof e[1] === 'number' && Number.isFinite(e[1]) && e[1] >= 0)
    .map(([methodKey, counted]) => ({ methodKey, counted }));
}

/** A variance: short (counted below expected), over, or none. */
export function varianceTone(variance: number | null | undefined): 'danger' | 'warning' | 'success' | 'neutral' {
  if (variance === null || variance === undefined) return 'neutral';
  const rounded = Math.round(variance * 100) / 100;
  return rounded < 0 ? 'danger' : rounded > 0 ? 'warning' : 'success';
}

// ------------------------------------------------------------------------------------------------
// The supervisor PIN (§6)
// ------------------------------------------------------------------------------------------------

/** Arabic-Indic and Persian digits as ASCII digits (a PIN typed on an Arabic keyboard). */
export function asciiDigits(text: string): string {
  return text.replace(/[٠-٩۰-۹]/g, (d) => String((d.charCodeAt(0) & 0xf) % 10));
}

/** What is wrong with a new PIN and its repeat: not 4–8 digits, or the two differ. Null when it is good. */
export function pinProblem(pin: string, repeat: string): 'format' | 'mismatch' | null {
  const a = asciiDigits(pin.trim());
  if (!/^\d{4,8}$/.test(a)) return 'format';
  return a === asciiDigits(repeat.trim()) ? null : 'mismatch';
}

// ------------------------------------------------------------------------------------------------
// The module's home: what needs a look now (§4, §14.5, §14.6)
// ------------------------------------------------------------------------------------------------

/** The company's default shift alert (ADR 0015 §1) when the settings cannot be read. */
export const DEFAULT_SHIFT_ALERT_HOURS = 12;

/** Whole hours a shift has been open (never negative). */
export function hoursOpen(openedAt: string, now: number): number {
  return Math.max(0, Math.floor((now - new Date(openedAt).getTime()) / HOUR));
}

/** A shift open for the company's alert hours or longer (the `pos.shiftOpenTooLong` alert's rule). */
export function isOpenTooLong(openedAt: string, alertHours: number, now: number): boolean {
  return now - new Date(openedAt).getTime() >= Math.max(1, alertHours) * HOUR;
}

/** One device on the home: its terminal, how it is doing, and its queue. */
export interface DeviceWatch {
  id: string;
  code: string;
  name: string;
  terminalId: string;
  terminalCode: string;
  health: DeviceHealth;
  lastContact: string | null;
  pending: number;
  oldestPendingIssuedAt: string | null;
  /** The level of the oldest unsynced receipt's 24-hour deadline (0 with none). */
  level: DeadlineLevel;
}

interface WatchedTerminal {
  id: string;
  code: string;
  devices: readonly PosDeviceDto[];
}

/**
 * The devices to look at: `offline` — selling devices (a shift open on them) not heard from for 15 minutes, longest silent first;
 * `unsynced` — devices whose till reported receipts not synced yet (a revoked one too: it may still drain its queue), oldest first.
 */
export function devicesToWatch(terminals: readonly WatchedTerminal[], now: number): { offline: DeviceWatch[]; unsynced: DeviceWatch[] } {
  const all = terminals.flatMap((t) =>
    t.devices.map<DeviceWatch>((d) => ({
      id: d.id,
      code: d.code,
      name: d.name,
      terminalId: t.id,
      terminalCode: t.code,
      health: deviceHealth(d, now),
      lastContact: lastContact(d),
      pending: d.pendingReceipts ?? 0,
      oldestPendingIssuedAt: d.oldestPendingIssuedAt ?? null,
      level: d.pendingReceipts > 0 && d.oldestPendingIssuedAt ? deadlineFromIssue(d.oldestPendingIssuedAt, now).level : 0,
    })),
  );
  const time = (at: string | null) => (at ? new Date(at).getTime() : 0);
  return {
    offline: all.filter((d) => d.health === 'silent').sort((a, b) => time(a.lastContact) - time(b.lastContact)),
    unsynced: all
      .filter((d) => d.pending > 0)
      .sort((a, b) => time(a.oldestPendingIssuedAt) - time(b.oldestPendingIssuedAt) || b.pending - a.pending),
  };
}

/**
 * The e-receipts to look at (D11): Pending ones with 12 hours or less before their deadline (or past it, P44 has not sent them), the nearest
 * first; how many arrived late; how many need a correction.
 */
export function eReceiptsToWatch(
  pending: readonly { state: EReceiptState; submitBy: string }[],
  late: readonly unknown[],
  correction: readonly unknown[],
  now: number,
): { near: number; late: number; correction: number; nearest: string | null } {
  const near = pending.filter((e) => isNearDeadline(e, now)).sort((a, b) => new Date(a.submitBy).getTime() - new Date(b.submitBy).getTime());
  return { near: near.length, late: late.length, correction: correction.length, nearest: near[0]?.submitBy ?? null };
}
