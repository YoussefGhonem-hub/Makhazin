import type { FlowInfo, FlowLineInfo } from '../../../core/api/api-inventory.types';
import type { TrackedItem } from '../shared/tracking';
import { flowFilters } from './flows.page';
import { anotherBatch, currentStep, flowType, rowProblem, scanRows, stepFrom, stepLines, stepRows, stepStates, waitingFor } from './flow-steps';

const piece: TrackedItem = {
  id: 'i1',
  code: 'OIL-5',
  nameAr: 'زيت 5 لتر',
  nameEn: 'Oil 5 l',
  tracking: 'Batch',
  hasExpiry: true,
  baseUnitId: 'pc',
  units: [
    { unitId: 'pc', code: 'PC', nameAr: 'قطعة', nameEn: 'Piece', factor: 1, isBase: true },
    { unitId: 'ctn', code: 'CTN', nameAr: 'كرتونة', nameEn: 'Carton', factor: 4, isBase: false },
  ],
};
const itemOf = () => piece;

const line = (over: Partial<FlowLineInfo> = {}): FlowLineInfo => ({
  id: 'fl1',
  lineNo: 1,
  sourceLineKey: 'k1',
  itemId: 'i1',
  unitId: 'ctn',
  quantity: 10,
  baseQuantity: 40,
  batchNumber: null,
  expiryDate: null,
  serialNumbers: [],
  received: 0,
  accepted: 0,
  rejected: 0,
  stored: 0,
  picked: 0,
  packed: 0,
  shipped: 0,
  isClosed: false,
  positions: [],
  ...over,
});
const flow = (over: Partial<FlowInfo> = {}): FlowInfo => ({
  id: 'f1',
  number: 'WR-000012',
  direction: 'Inbound',
  status: 'Open',
  companyId: 'co1',
  branchId: 'br1',
  warehouseId: 'w1',
  steps: 3,
  stepList: ['Receive', 'Inspect', 'PutAway'],
  sourceType: 'pu.receipt',
  sourceId: 's1',
  sourceNumber: 'GRN-000044',
  partnerId: 'p1',
  scheduledDate: '2026-11-27',
  description: null,
  lines: [line()],
  createdAt: '2026-11-27T08:00:00Z',
  completedAt: null,
  ...over,
});

describe('warehouse flow steps', () => {
  it('names the document type of a receipt and a delivery', () => {
    expect(flowType({ direction: 'Inbound' })).toBe('inv.whReceipt');
    expect(flowType({ direction: 'Outbound' })).toBe('inv.whShipment');
  });

  it('knows where each step takes goods from inside the warehouse', () => {
    expect(stepFrom({ direction: 'Inbound', steps: 3 }, 'Receive')).toBeNull();
    expect(stepFrom({ direction: 'Inbound', steps: 3 }, 'Inspect')).toBe('Receiving');
    expect(stepFrom({ direction: 'Inbound', steps: 3 }, 'PutAway')).toBe('Quality');
    expect(stepFrom({ direction: 'Inbound', steps: 2 }, 'PutAway')).toBe('Receiving');
    expect(stepFrom({ direction: 'Outbound', steps: 3 }, 'Ship')).toBe('Output');
    expect(stepFrom({ direction: 'Outbound', steps: 1 }, 'Ship')).toBeNull();
  });

  it('works out what waits for a step, in base units', () => {
    const f = flow();
    expect(waitingFor(f, line({ received: 12 }), 'Receive')).toBe(28);
    expect(waitingFor(f, line({ received: 12, isClosed: true }), 'Receive')).toBe(0);
    const received = line({ received: 12, positions: [{ locationId: 'rcv', locationKind: 'Receiving', batchNumber: 'B1', expiryDate: '2027-03-31', serialNumber: null, baseQuantity: 12 }] });
    expect(waitingFor(f, received, 'Inspect')).toBe(12);
    expect(waitingFor(f, received, 'PutAway')).toBe(0);
  });

  it('opens a flow on the last step with goods inside, and marks the steps done', () => {
    const inside = flow({ lines: [line({ received: 40, positions: [{ locationId: 'rcv', locationKind: 'Receiving', batchNumber: 'B1', expiryDate: null, serialNumber: null, baseQuantity: 40 }] })] });
    expect(currentStep(flow())).toBe('Receive');
    expect(currentStep(inside)).toBe('Inspect');
    expect(stepStates(inside)).toEqual([
      { step: 'Receive', done: true, waits: false },
      { step: 'Inspect', done: false, waits: true },
      { step: 'PutAway', done: false, waits: false },
    ]);
  });

  it('proposes everything waiting in the line unit, one card per batch inside the warehouse', () => {
    const rows = stepRows(flow(), 'Receive', itemOf);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: 'fl1', waiting: 10, quantity: 10, fixedBatch: false });
    expect(stepRows(flow(), 'Receive', itemOf, true)[0].quantity).toBe(0);
    const inside = flow({
      lines: [
        line({
          received: 40,
          positions: [
            { locationId: 'rcv', locationKind: 'Receiving', batchNumber: 'B1', expiryDate: '2027-01-31', serialNumber: null, baseQuantity: 24 },
            { locationId: 'rcv', locationKind: 'Receiving', batchNumber: 'B2', expiryDate: '2027-02-28', serialNumber: null, baseQuantity: 16 },
          ],
        }),
      ],
    });
    expect(stepRows(inside, 'Inspect', itemOf).map((r) => [r.key, r.waiting, r.batchNumber, r.rejected])).toEqual([
      ['fl1:B1', 6, 'B1', 0],
      ['fl1:B2', 4, 'B2', 0],
    ]);
  });

  it('adds a scan to its card, takes its batch, and opens another card for another batch on a receipt', () => {
    const rows = stepRows(flow(), 'Receive', itemOf, true);
    const limit = (r: { waiting: number }) => r.waiting;
    const first = scanRows(rows, { lineId: 'fl1', quantity: 1, batchNumber: 'b1', expiryDate: '2027-01-31', serialNumber: null }, limit);
    expect(first[0]).toMatchObject({ quantity: 1, batchNumber: 'B1', expiryDate: '2027-01-31' });
    const second = scanRows(first, { lineId: 'fl1', quantity: 1, batchNumber: 'B2', expiryDate: '2027-02-28', serialNumber: null }, limit);
    expect(second.map((r) => [r.batchNumber, r.quantity])).toEqual([
      ['B1', 1],
      ['B2', 1],
    ]);
    expect(scanRows(second, { lineId: 'other', quantity: 1, batchNumber: null, expiryDate: null, serialNumber: null }, limit)).toBe(second);
    expect(anotherBatch(rows, 'fl1').map((r) => r.key)).toEqual(['fl1', 'fl1#2']);
  });

  it('asks a received batch item for its batch and expiry, and sends only what moves', () => {
    const rows = stepRows(flow(), 'Receive', itemOf);
    expect(rowProblem(rows[0], 'Receive', piece)).toBe('batch');
    const ready = { ...rows[0], batchNumber: 'B1', expiryDate: '2027-01-31' };
    expect(rowProblem(ready, 'Receive', piece)).toBeNull();
    expect(rowProblem({ ...rows[0], quantity: 0 }, 'Receive', piece)).toBeNull();
    expect(stepLines([ready, { ...rows[0], key: 'x', quantity: 0 }], 'Receive')).toEqual([
      { lineId: 'fl1', quantity: 10, rejectedQuantity: 0, batchNumber: 'B1', productionDate: null, expiryDate: '2027-01-31', serialNumbers: null, rejectedSerials: null, locationId: null },
    ]);
  });

  it("asks the server for each tab of the storekeeper's queue", () => {
    expect(flowFilters('receipts', null)).toEqual([
      { field: 'direction', op: 'eq', value: 'Inbound' },
      { field: 'status', op: 'in', value: ['Open', 'InProgress'] },
    ]);
    expect(flowFilters('done', 'w1')).toEqual([
      { field: 'status', op: 'in', value: ['Done', 'Cancelled'] },
      { field: 'warehouseId', op: 'eq', value: 'w1' },
    ]);
  });
});
