import type { InventoryTransferDto, TransferLineDto } from '../../../core/api/api-inventory.types';
import type { TrackedItem } from '../shared/tracking';
import { proposedLines } from './create-transfer-dialog';
import { automaticTransit, receiveBody, receiveRows, receiveScan } from './transfer-lines';

const phone: TrackedItem = {
  id: 'i2',
  code: 'PHN-A15',
  nameAr: 'هاتف A15',
  nameEn: 'Phone A15',
  tracking: 'Serial',
  hasExpiry: false,
  baseUnitId: 'pc',
  units: [{ unitId: 'pc', code: 'PC', nameAr: 'قطعة', nameEn: 'Piece', factor: 1, isBase: true }],
};

const transferLine = (over: Partial<TransferLineDto> = {}): TransferLineDto => ({
  id: 'tl1',
  lineNo: 1,
  itemId: 'i2',
  unitId: 'pc',
  quantity: 3,
  baseQuantity: 3,
  fromLocationId: null,
  toLocationId: null,
  batchNumber: null,
  serialNumbers: ['SN-1', 'SN-2', 'SN-3'],
  requestLineId: null,
  description: null,
  received: 1,
  short: 0,
  inTransit: 2,
  ...over,
});

const transfer: InventoryTransferDto = {
  id: 't1',
  number: 'TRF-000031',
  draftReference: 'D-TRF-31',
  status: 'Posted',
  documentDate: '2026-11-25',
  companyId: 'co1',
  branchId: 'br1',
  toBranchId: 'br2',
  fromWarehouseId: 'w1',
  toWarehouseId: 'w2',
  useInTransit: true,
  transferRequestId: null,
  description: null,
  reference: null,
  notes: null,
  totalQuantity: 3,
  totalCost: null,
  closed: false,
  reversalOfId: null,
  reversedById: null,
  lines: [transferLine(), transferLine({ id: 'tl2', lineNo: 2, inTransit: 0, received: 3, serialNumbers: [] })],
  receipts: [],
  inTransit: [
    { lineId: 'tl1', batchNumber: null, serialNumber: 'SN-2', quantity: 1 },
    { lineId: 'tl1', batchNumber: null, serialNumber: 'SN-3', quantity: 1 },
  ],
  stockEntries: [],
  ledgerEntries: [],
  rowVersion: 'AAAAAAAAC1E=',
};

describe('receiving a transfer', () => {
  it('proposes the lines still on the way with their serials, or nothing when counting by scanning', () => {
    const rows = receiveRows(transfer, () => phone);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ inTransit: 2, quantity: 2, serials: ['SN-2', 'SN-3'], waitingSerials: ['SN-2', 'SN-3'] });
    expect(receiveRows(transfer, () => phone, true)[0]).toMatchObject({ quantity: 0, serials: [] });
  });

  it('takes a scanned serial once and only when it is on the way, and never more than is on the way', () => {
    const [row] = receiveRows(transfer, () => phone, true);
    const one = receiveScan(row, 1, 'SN-3');
    expect(one).toMatchObject({ serials: ['SN-3'], quantity: 1 });
    expect(receiveScan(one, 1, 'SN-3')).toBe(one);
    expect(receiveScan(one, 1, 'SN-9')).toBe(one);
    const counted = { ...row, waitingSerials: [] };
    expect(receiveScan(receiveScan(receiveScan(counted, 1, null), 1, null), 1, null).quantity).toBe(2);
  });

  it('sends only what was received, with the serials of serial lines and trimmed notes', () => {
    const [row] = receiveRows(transfer, () => phone);
    expect(receiveBody([row, { ...row, line: transferLine({ id: 'tl3' }), quantity: 0 }], '2026-11-27', true, '  كرتونة تالفة ')).toEqual({
      date: '2026-11-27',
      close: true,
      notes: 'كرتونة تالفة',
      lines: [{ lineId: 'tl1', quantity: 2, serialNumbers: ['SN-2', 'SN-3'], toLocationId: null }],
    });
    expect(receiveBody([], '2026-11-27', false, '   ').notes).toBeNull();
  });

  it('goes through goods in transit between branches, or when either warehouse asks for it', () => {
    expect(automaticTransit({ branchId: 'b1', transitTransfers: false }, { branchId: 'b2', transitTransfers: false })).toBe(true);
    expect(automaticTransit({ branchId: 'b1', transitTransfers: false }, { branchId: 'b1', transitTransfers: false })).toBe(false);
    expect(automaticTransit({ branchId: 'b1', transitTransfers: true }, { branchId: 'b1', transitTransfers: false })).toBe(true);
    expect(automaticTransit(null, { branchId: 'b1', transitTransfers: true })).toBe(false);
  });

  it('copies from a request no more than is left of each line', () => {
    const line = (id: string) => ({ requestLineId: id, itemId: 'i2', unitId: 'pc', quantity: 10, transferred: 4, remaining: 6 });
    expect(
      proposedLines([
        { line: line('r1'), left: 6, quantity: 6 },
        { line: line('r2'), left: 6, quantity: 9 },
        { line: line('r3'), left: 6, quantity: 0 },
        { line: line('r4'), left: 6, quantity: null },
      ]),
    ).toEqual([
      { requestLineId: 'r1', quantity: 6 },
      { requestLineId: 'r2', quantity: 6 },
    ]);
  });
});
