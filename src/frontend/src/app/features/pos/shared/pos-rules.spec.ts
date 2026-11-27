import {
  asciiDigits,
  deadlineFromIssue,
  deadlineOf,
  defaultMethods,
  deviceHealth,
  devicesToWatch,
  eReceiptsToWatch,
  hoursOpen,
  isOpenTooLong,
  eReceiptDeadline,
  forcedCounts,
  formatSeries,
  isNearDeadline,
  isTerminalCode,
  issueText,
  lastContact,
  levelTone,
  methodBodies,
  methodProblems,
  nextMethodKey,
  parseIssue,
  pinProblem,
  terminalCode,
  varianceTone,
  type MethodDraft,
} from './pos-rules';
import type { PosDeviceDto } from '../../../core/api/api-pos.types';

const NOW = new Date('2026-11-22T07:30:00Z').getTime();
const hoursFromNow = (h: number) => new Date(NOW + h * 3_600_000).toISOString();
const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

const cash = (over: Partial<MethodDraft> = {}): MethodDraft => ({ key: 'cash', kind: 'Cash', nameAr: 'نقدي', nameEn: 'Cash', treasuryAccountId: null, isActive: true, ...over });
const card = (over: Partial<MethodDraft> = {}): MethodDraft => ({ key: 'card', kind: 'Card', nameAr: 'بطاقة', nameEn: 'Card', treasuryAccountId: 't2', isActive: true, ...over });

describe('terminal codes', () => {
  it('takes upper-case letters and digits, at most ten', () => {
    expect(terminalCode(' t01 ')).toBe('T01');
    expect(isTerminalCode('t01')).toBe(true);
    expect(isTerminalCode('MAIN2026AB')).toBe(true);
    expect(isTerminalCode('MAIN2026ABC')).toBe(false);
    expect(isTerminalCode('T-01')).toBe(false);
    expect(isTerminalCode('')).toBe(false);
    expect(isTerminalCode('ت01')).toBe(false);
  });
});

describe('terminal tenders', () => {
  it('accepts one active cash method and a card on a bank', () => {
    const kinds: Record<string, string> = { t1: 'CashBox', t2: 'BankAccount' };
    expect(methodProblems([cash(), card()], (id) => kinds[id] ?? null)).toEqual([]);
  });

  it('wants exactly one active cash method', () => {
    expect(methodProblems([card()])).toEqual([{ index: null, field: null, code: 'oneCash' }]);
    expect(methodProblems([cash(), cash({ key: 'cash-2' })])).toEqual([{ index: null, field: null, code: 'oneCash' }]);
    // A second cash method that is inactive is fine (an old drawer kept for the receipts that name it).
    expect(methodProblems([cash(), cash({ key: 'cash-old', isActive: false })])).toEqual([]);
    // The only cash method inactive: the till would have no cash.
    expect(methodProblems([cash({ isActive: false }), card()])).toEqual([{ index: null, field: null, code: 'oneCash' }]);
  });

  it('checks keys, names and accounts per row', () => {
    const problems = methodProblems([cash(), card({ key: 'Card 1' }), card({ key: 'CARD', nameAr: ' ' }), card({ key: 'card', treasuryAccountId: null })]);
    expect(problems).toEqual([
      { index: 1, field: 'key', code: 'keyInvalid' },
      { index: 2, field: 'nameAr', code: 'nameRequired' },
      { index: 3, field: 'key', code: 'keyDuplicate' },
      { index: 3, field: 'treasuryAccountId', code: 'accountRequired' },
    ]);
  });

  it('puts a card on a bank account, when the account is known', () => {
    const kinds: Record<string, string> = { t1: 'CashBox', t2: 'BankAccount' };
    expect(methodProblems([cash(), card({ treasuryAccountId: 't1' })], (id) => kinds[id] ?? null)).toEqual([{ index: 1, field: 'treasuryAccountId', code: 'cardOnBank' }]);
    // Not known yet (the list is loading): the server checks it.
    expect(methodProblems([cash(), card({ treasuryAccountId: 'tx' })], (id) => kinds[id] ?? null)).toEqual([]);
    // Other tenders may land on any account.
    expect(methodProblems([cash(), card({ key: 'wallet', kind: 'Other', treasuryAccountId: 't1' })], (id) => kinds[id] ?? null)).toEqual([]);
  });

  it('sends cash to the cash box and keeps the order', () => {
    expect(methodBodies([card({ key: ' Card ', nameEn: ' ' }), cash({ treasuryAccountId: 'ignored' })], 't1')).toEqual([
      { key: 'card', kind: 'Card', nameAr: 'بطاقة', nameEn: null, treasuryAccountId: 't2', sortOrder: 10, isActive: true },
      { key: 'cash', kind: 'Cash', nameAr: 'نقدي', nameEn: 'Cash', treasuryAccountId: 't1', sortOrder: 20, isActive: true },
    ]);
  });

  it('starts with cash and names new tenders', () => {
    expect(defaultMethods()).toEqual([cash()]);
    expect(nextMethodKey([cash()], 'Card')).toBe('card');
    expect(nextMethodKey([cash(), card()], 'Card')).toBe('card-2');
    expect(nextMethodKey([cash(), card(), card({ key: 'card-2' })], 'Card')).toBe('card-3');
    expect(nextMethodKey([cash()], 'Other')).toBe('other');
  });
});

describe('the 24-hour e-receipt deadline', () => {
  it('rises at 12 h, 20 h and past 24 h of age', () => {
    expect(deadlineOf(hoursFromNow(13), NOW)).toEqual({ hoursLeft: 13, level: 0 });
    expect(deadlineOf(hoursFromNow(12), NOW).level).toBe(12);
    expect(deadlineOf(hoursFromNow(4.5), NOW).level).toBe(12);
    expect(deadlineOf(hoursFromNow(4), NOW).level).toBe(20);
    expect(deadlineOf(hoursFromNow(0.1), NOW).level).toBe(20);
    expect(deadlineOf(hoursFromNow(0), NOW).level).toBe(24);
    expect(deadlineOf(hoursFromNow(-3), NOW)).toEqual({ hoursLeft: -3, level: 24 });
  });

  it('counts from the issue time for a device queue', () => {
    expect(deadlineFromIssue(hoursFromNow(-21), NOW)).toEqual({ hoursLeft: 3, level: 20 });
    expect(deadlineFromIssue(hoursFromNow(-2), NOW).level).toBe(0);
  });

  it('applies to receipts still waiting only', () => {
    expect(eReceiptDeadline({ state: 'Pending', submitBy: hoursFromNow(10) }, NOW)?.level).toBe(12);
    expect(eReceiptDeadline({ state: 'Late', submitBy: hoursFromNow(5) }, NOW)?.level).toBe(24);
    expect(eReceiptDeadline({ state: 'Valid', submitBy: hoursFromNow(-30) }, NOW)).toBeNull();
    expect(eReceiptDeadline({ state: 'NeedsCorrection', submitBy: hoursFromNow(1) }, NOW)).toBeNull();
    expect(isNearDeadline({ state: 'Pending', submitBy: hoursFromNow(11.9) }, NOW)).toBe(true);
    expect(isNearDeadline({ state: 'Pending', submitBy: hoursFromNow(12.5) }, NOW)).toBe(false);
    expect(isNearDeadline({ state: 'Submitted', submitBy: hoursFromNow(2) }, NOW)).toBe(false);
    expect([0, 12, 20, 24].map((l) => levelTone(l as 0))).toEqual(['neutral', 'attention', 'warning', 'danger']);
  });
});

describe('device health', () => {
  const device = { revokedAt: null, lastSeenAt: null, lastSyncAt: null, heartbeatAt: null, hasOpenShift: false };

  it('takes the latest call of any kind', () => {
    expect(lastContact({ lastSeenAt: minutesAgo(40), lastSyncAt: minutesAgo(5), heartbeatAt: minutesAgo(9) })).toBe(minutesAgo(5));
    expect(lastContact({ lastSeenAt: null, lastSyncAt: null, heartbeatAt: null })).toBeNull();
  });

  it('is silent when a selling device stops calling', () => {
    expect(deviceHealth({ ...device, heartbeatAt: minutesAgo(3), hasOpenShift: true }, NOW)).toBe('online');
    expect(deviceHealth({ ...device, heartbeatAt: minutesAgo(16), hasOpenShift: true }, NOW)).toBe('silent');
    expect(deviceHealth({ ...device, heartbeatAt: minutesAgo(16) }, NOW)).toBe('idle');
    expect(deviceHealth(device, NOW)).toBe('never');
    expect(deviceHealth({ ...device, hasOpenShift: true }, NOW)).toBe('silent');
    expect(deviceHealth({ ...device, revokedAt: minutesAgo(60), heartbeatAt: minutesAgo(1) }, NOW)).toBe('revoked');
  });

  it('writes the series numbers', () => {
    expect(formatSeries('T01-02-{seq:000000}', 124)).toBe('T01-02-000124');
    expect(formatSeries('T01-02-S{seq:0000}', 8)).toBe('T01-02-S0008');
    expect(formatSeries('T01-02-C{seq:0000}', 12345)).toBe('T01-02-C12345');
  });
});

describe('e-receipt issues', () => {
  const words: Record<string, string> = {
    'pos.eReceipts.issues.uuidMismatch': 'UUID is not the hash',
    'pos.eReceipts.issues.json': 'Bad JSON: {problem}',
    'pos.eReceipts.issues.field': '{field}: {problem}',
    'pos.eReceipts.issues.invalidValue': 'invalid',
    'pos.eReceipts.issues.lineTotals': 'Line {line}: {part}',
    'pos.eReceipts.issues.taxTotals': 'Tax {type}',
    'pos.eReceipts.issues.lineCount': 'Line count',
    'pos.eReceipts.issues.totals': 'Total: {part}',
    'pos.eReceipts.issues.unknown': 'Other: {code}',
    'pos.eReceipts.codes.TAX_ETA_REQUIRED': 'missing',
    'pos.eReceipts.totals.total': 'line total',
    'pos.eReceipts.totals.netAmount': 'net amount',
  };
  const t = (key: string, params: Record<string, string | number> = {}) => (words[key] ?? key).replace(/\{(\w+)\}/g, (_, n: string) => String(params[n] ?? ''));
  const has = (key: string) => key in words;

  it('reads every form of code', () => {
    expect(parseIssue('chainBroken')).toEqual({ kind: 'known', code: 'chainBroken', note: false });
    expect(parseIssue('clockAhead')).toEqual({ kind: 'known', code: 'clockAhead', note: true });
    expect(parseIssue('json:TAX_ETA_NUMBER_FORMAT')).toEqual({ kind: 'json', code: 'TAX_ETA_NUMBER_FORMAT', note: false });
    expect(parseIssue('field:seller.branchAddress.street:TAX_ETA_REQUIRED')).toEqual({ kind: 'field', path: 'seller.branchAddress.street', code: 'TAX_ETA_REQUIRED', note: false });
    expect(parseIssue('totals:itemData[1].total')).toEqual({ kind: 'totals', field: 'itemData[1].total', line: 2, part: 'total', note: false });
    expect(parseIssue('totals:taxTotals[T1]')).toMatchObject({ kind: 'totals', line: null, part: 'taxTotals:T1' });
    expect(parseIssue('somethingNew')).toEqual({ kind: 'unknown', code: 'somethingNew', note: false });
  });

  it('words them', () => {
    expect(issueText('uuidMismatch', t, has)).toBe('UUID is not the hash');
    expect(issueText('json:TAX_ETA_NESTED_ARRAY', t, has)).toBe('Bad JSON: TAX_ETA_NESTED_ARRAY');
    expect(issueText('field:buyer.id:TAX_ETA_REQUIRED', t, has)).toBe('buyer.id: missing');
    expect(issueText('field:buyer.id', t, has)).toBe('buyer.id: invalid');
    expect(issueText('totals:itemData[0].total', t, has)).toBe('Line 1: line total');
    expect(issueText('totals:itemData[3].quantity', t, has)).toBe('Line 4: quantity');
    expect(issueText('totals:taxTotals[T1]', t, has)).toBe('Tax T1');
    expect(issueText('totals:itemData', t, has)).toBe('Line count');
    expect(issueText('totals:netAmount', t, has)).toBe('Total: net amount');
    expect(issueText('later', t, has)).toBe('Other: later');
  });
});

describe('shift close and the PIN', () => {
  it('sends only the tenders counted', () => {
    expect(forcedCounts({ cash: 672.5, card: null, other: undefined, wallet: 0, bad: -1, nan: Number.NaN })).toEqual([
      { methodKey: 'cash', counted: 672.5 },
      { methodKey: 'wallet', counted: 0 },
    ]);
  });

  it('tones a variance', () => {
    expect(varianceTone(-12.5)).toBe('danger');
    expect(varianceTone(3)).toBe('warning');
    expect(varianceTone(0.001)).toBe('success');
    expect(varianceTone(null)).toBe('neutral');
  });

  it('wants 4–8 digits, twice', () => {
    expect(pinProblem('2468', '2468')).toBeNull();
    expect(pinProblem('٢٤٦٨', '2468')).toBeNull();
    expect(asciiDigits('۱۲۳۴')).toBe('1234');
    expect(pinProblem('246', '246')).toBe('format');
    expect(pinProblem('123456789', '123456789')).toBe('format');
    expect(pinProblem('12a4', '12a4')).toBe('format');
    expect(pinProblem('2468', '2486')).toBe('mismatch');
  });
});

describe('the home', () => {
  it('counts the hours a shift is open and marks the ones past the alert', () => {
    expect(hoursOpen(minutesAgo(5 * 60 + 59), NOW)).toBe(5);
    expect(hoursOpen(hoursFromNow(1), NOW)).toBe(0);
    expect(isOpenTooLong(minutesAgo(12 * 60), 12, NOW)).toBe(true);
    expect(isOpenTooLong(minutesAgo(12 * 60 - 1), 12, NOW)).toBe(false);
    expect(isOpenTooLong(minutesAgo(61), 0, NOW)).toBe(true);
  });

  const device = (over: Partial<PosDeviceDto>): PosDeviceDto =>
    ({
      id: 'd',
      terminalId: 't1',
      code: 'T01-01',
      name: 'Till',
      revokedAt: null,
      lastSeenAt: null,
      lastSyncAt: null,
      heartbeatAt: null,
      hasOpenShift: false,
      pendingReceipts: 0,
      oldestPendingIssuedAt: null,
      ...over,
    }) as PosDeviceDto;

  it('lists the selling devices that went silent and the ones with unsynced receipts', () => {
    const terminals = [
      {
        id: 't1',
        code: 'T01',
        isActive: true,
        devices: [
          device({ id: 'a', code: 'T01-01', heartbeatAt: minutesAgo(3), hasOpenShift: true }),
          device({ id: 'b', code: 'T01-02', heartbeatAt: minutesAgo(40), hasOpenShift: true, pendingReceipts: 7, oldestPendingIssuedAt: minutesAgo(21 * 60) }),
          device({ id: 'c', code: 'T01-03', lastSeenAt: minutesAgo(90), hasOpenShift: true }),
          device({ id: 'd', code: 'T01-04', lastSeenAt: minutesAgo(600) }),
        ],
      },
      { id: 't2', code: 'T02', isActive: true, devices: [device({ id: 'e', code: 'T02-01', revokedAt: minutesAgo(10), pendingReceipts: 2, oldestPendingIssuedAt: minutesAgo(30) })] },
    ];
    const { offline, unsynced } = devicesToWatch(terminals, NOW);
    expect(offline.map((d) => d.id)).toEqual(['c', 'b']);
    expect(unsynced.map((d) => [d.id, d.pending, d.level])).toEqual([
      ['b', 7, 20],
      ['e', 2, 0],
    ]);
    expect(unsynced[1].health).toBe('revoked');
  });

  it('counts the e-receipts near their deadline, late and to correct', () => {
    const pending = [
      { state: 'Pending' as const, submitBy: hoursFromNow(20) },
      { state: 'Pending' as const, submitBy: hoursFromNow(6) },
      { state: 'Pending' as const, submitBy: hoursFromNow(-1) },
    ];
    expect(eReceiptsToWatch(pending, [{}, {}], [{}], NOW)).toEqual({ near: 2, late: 2, correction: 1, nearest: hoursFromNow(-1) });
    expect(eReceiptsToWatch([], [], [], NOW)).toEqual({ near: 0, late: 0, correction: 0, nearest: null });
  });
});
