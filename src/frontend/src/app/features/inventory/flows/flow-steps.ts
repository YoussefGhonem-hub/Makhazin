import type { FlowInfo, FlowLineInfo, FlowScanDto, FlowStep, FlowStepLine, LocationKind } from '../../../core/api/api-inventory.types';
import { TrackedItem, TrackingProblem, fromBase, normalizeNumber, round6, toBase, trackingProblem } from '../shared/tracking';

/** The document type of a flow, for its timeline, custom fields and labels. */
export function flowType(flow: Pick<FlowInfo, 'direction'>): string {
  return flow.direction === 'Inbound' ? 'inv.whReceipt' : 'inv.whShipment';
}

/** Where a step takes goods from inside the warehouse; null when it takes them from outside (receive) or from the shelves (pick, one-step ship). */
export function stepFrom(flow: Pick<FlowInfo, 'direction' | 'steps'>, step: FlowStep): LocationKind | null {
  switch (step) {
    case 'Inspect':
      return 'Receiving';
    case 'PutAway':
      return flow.steps === 2 ? 'Receiving' : 'Quality';
    case 'Pack':
      return 'Packing';
    case 'Ship':
      return flow.steps === 1 ? null : 'Output';
    default:
      return null;
  }
}

/** What of a line waits for a step, in base units (the server's rule). */
export function waitingFor(flow: Pick<FlowInfo, 'direction' | 'steps'>, line: FlowLineInfo, step: FlowStep): number {
  const from = stepFrom(flow, step);
  if (from) return round6(line.positions.filter((p) => p.locationKind === from).reduce((sum, p) => sum + p.baseQuantity, 0));
  if (line.isClosed) return 0;
  const done = step === 'Receive' ? line.received : step === 'Pick' ? line.picked : line.shipped;
  return Math.max(round6(line.baseQuantity - done), 0);
}

/** Whether anything waits for a step. */
export function stepWaits(flow: FlowInfo, step: FlowStep): boolean {
  return flow.lines.some((l) => waitingFor(flow, l, step) > 0);
}

/** The step to open a flow on: the last one with goods waiting inside the warehouse, else the first with something to do. */
export function currentStep(flow: FlowInfo): FlowStep {
  const waiting = flow.stepList.filter((s) => stepWaits(flow, s));
  return waiting.filter((s) => stepFrom(flow, s) !== null).at(-1) ?? waiting[0] ?? flow.stepList[0];
}

export interface StepState {
  step: FlowStep;
  /** Everything expected went through it and nothing waits. */
  done: boolean;
  waits: boolean;
}

/** Each step of a flow: done, waiting, or not reached yet. */
export function stepStates(flow: FlowInfo): StepState[] {
  let before = true;
  return flow.stepList.map((step) => {
    const waits = stepWaits(flow, step);
    const reached = flow.lines.some((l) => progressOf(l, step) > 0);
    const done = !waits && reached && before;
    before = before && done;
    return { step, done, waits };
  });
}

function progressOf(line: FlowLineInfo, step: FlowStep): number {
  switch (step) {
    case 'Receive':
      return line.received;
    case 'Inspect':
      return line.accepted + line.rejected;
    case 'PutAway':
      return line.stored;
    case 'Pick':
      return line.picked;
    case 'Pack':
      return line.packed;
    default:
      return line.shipped;
  }
}

/** One card of the step screen: a line (or one of its batches) with what waits and what is done now, in the line's unit. */
export interface StepRow {
  key: string;
  lineId: string;
  itemId: string;
  unitId: string;
  waiting: number;
  quantity: number | null;
  rejected: number | null;
  batchNumber: string | null;
  productionDate: string | null;
  expiryDate: string | null;
  /** The batch is known already (a later step): it is not typed again. */
  fixedBatch: boolean;
  serials: string[];
  rejectedSerials: string[];
  /** The serials waiting (a later step), to choose from. */
  waitingSerials: string[];
  locationId: string | null;
}

/** The cards of a step. Everything waiting is proposed, or nothing (`empty`: counting by scanning). */
export function stepRows(flow: FlowInfo, step: FlowStep, itemOf: (id: string) => TrackedItem | null, empty = false): StepRow[] {
  const from = stepFrom(flow, step);
  const rows: StepRow[] = [];
  for (const line of flow.lines) {
    const item = itemOf(line.itemId);
    const base = { lineId: line.id, itemId: line.itemId, unitId: line.unitId, rejected: step === 'Inspect' ? 0 : null, rejectedSerials: [] as string[], productionDate: null, locationId: null };
    if (!from) {
      const waiting = waitingFor(flow, line, step);
      if (waiting <= 0) continue;
      const inUnit = fromBase(item, line.unitId, waiting);
      rows.push({ ...base, key: line.id, waiting: inUnit, quantity: empty ? 0 : inUnit, batchNumber: line.batchNumber, expiryDate: line.expiryDate, fixedBatch: !!line.batchNumber, serials: empty ? [] : [...line.serialNumbers], waitingSerials: [...line.serialNumbers] });
      continue;
    }
    const groups = new Map<string, { quantity: number; batch: string | null; expiry: string | null; serials: string[] }>();
    for (const p of line.positions.filter((x) => x.locationKind === from && x.baseQuantity > 0)) {
      const key = p.batchNumber ?? '';
      const group = groups.get(key) ?? { quantity: 0, batch: p.batchNumber, expiry: p.expiryDate, serials: [] };
      group.quantity = round6(group.quantity + p.baseQuantity);
      if (p.serialNumber) group.serials.push(p.serialNumber);
      groups.set(key, group);
    }
    for (const [key, group] of groups) {
      const inUnit = fromBase(item, line.unitId, group.quantity);
      rows.push({ ...base, key: `${line.id}:${key}`, waiting: inUnit, quantity: empty ? 0 : inUnit, batchNumber: group.batch, expiryDate: group.expiry, fixedBatch: true, serials: empty ? [] : [...group.serials], waitingSerials: group.serials });
    }
  }
  return rows;
}

/** Another batch of the same line (a receipt or a pick split over batches). */
export function anotherBatch(rows: readonly StepRow[], key: string): StepRow[] {
  const at = rows.findIndex((r) => r.key === key);
  if (at < 0) return [...rows];
  const source = rows[at];
  const copy: StepRow = { ...source, key: `${source.lineId}#${rows.filter((r) => r.lineId === source.lineId).length + 1}`, quantity: 0, batchNumber: null, expiryDate: null, productionDate: null, serials: [], rejectedSerials: [], rejected: source.rejected === null ? null : 0, fixedBatch: false };
  return [...rows.slice(0, at + 1), copy, ...rows.slice(at + 1)];
}

/**
 * What a scan adds: to the card of its line and batch (a card still without a batch takes it; another batch of the line gets a card of its
 * own on a receipt or a pick). A serial is taken once. Returns the same list when the scan changes nothing.
 */
export function scanRows(rows: readonly StepRow[], scan: Pick<FlowScanDto, 'lineId' | 'quantity' | 'batchNumber' | 'expiryDate' | 'serialNumber'>, limit: (row: StepRow) => number | null): StepRow[] {
  const batch = normalizeNumber(scan.batchNumber);
  const serial = normalizeNumber(scan.serialNumber);
  const mine = rows.filter((r) => r.lineId === scan.lineId);
  if (!mine.length) return rows as StepRow[];
  let target = batch ? (mine.find((r) => normalizeNumber(r.batchNumber) === batch) ?? mine.find((r) => !r.batchNumber)) : (mine.find((r) => (limit(r) ?? Infinity) > (r.quantity ?? 0)) ?? mine[0]);
  let list = rows as StepRow[];
  if (!target) {
    if (mine[0].fixedBatch && mine[0].key.includes(':')) return list;
    list = anotherBatch(rows, mine[mine.length - 1].key);
    target = list.find((r) => !rows.some((old) => old.key === r.key))!;
  }
  if (serial) {
    if (target.serials.includes(serial)) return list === rows ? (rows as StepRow[]) : list;
    const serials = [...target.serials, serial];
    return list.map((r) => (r.key === target!.key ? { ...r, serials, quantity: serials.length } : r));
  }
  const max = limit(target);
  const quantity = round6((target.quantity ?? 0) + (scan.quantity > 0 ? scan.quantity : 1));
  const next = max !== null ? Math.min(quantity, max) : quantity;
  if (next === target.quantity && (!batch || target.batchNumber)) return rows as StepRow[];
  return list.map((r) => (r.key === target!.key ? { ...r, quantity: next, batchNumber: r.batchNumber ?? batch, expiryDate: r.expiryDate ?? scan.expiryDate ?? null } : r));
}

/** What a card still needs before the step can run (only cards that move something). */
export function rowProblem(row: StepRow, step: FlowStep, item: TrackedItem | null): TrackingProblem | null {
  if (!(row.quantity ?? 0) && !(row.rejected ?? 0)) return null;
  const value = { batchNumber: row.batchNumber, productionDate: row.productionDate, expiryDate: row.expiryDate, serialNumbers: row.serials };
  if (step === 'Receive') return trackingProblem(item, value, toBase(item, row.unitId, row.quantity), { direction: 'in', knownBatches: row.fixedBatch && row.batchNumber ? [row.batchNumber] : [] });
  return trackingProblem(item, value, toBase(item, row.unitId, row.quantity), { direction: 'out', batchOptional: true, serialsOptional: true });
}

/** The lines of a step's request: only what moves. */
export function stepLines(rows: readonly StepRow[], step: FlowStep): FlowStepLine[] {
  return rows
    .filter((r) => (r.quantity ?? 0) > 0 || (r.rejected ?? 0) > 0)
    .map((r) => ({
      lineId: r.lineId,
      quantity: r.quantity ?? 0,
      rejectedQuantity: step === 'Inspect' ? (r.rejected ?? 0) : 0,
      batchNumber: r.batchNumber,
      productionDate: step === 'Receive' ? r.productionDate : null,
      expiryDate: step === 'Receive' ? r.expiryDate : null,
      serialNumbers: r.serials.length ? r.serials : null,
      rejectedSerials: step === 'Inspect' && r.rejectedSerials.length ? r.rejectedSerials : null,
      locationId: r.locationId,
    }));
}
