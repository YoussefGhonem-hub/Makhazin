import { FormControl, FormGroup, Validators } from '@angular/forms';
import type { InventoryTransferDto, ReceiveTransferRequest, SaveStockTransferRequest, SaveTransferRequestBody, TransferLineDto } from '../../../core/api/api-inventory.types';
import type { LineColumn } from '../../../shared/lines/line-editor.types';
import { TrackedItem, TrackingValue, fromBase, round6, toBase, trackingProblem } from '../shared/tracking';

/** A transfer or transfer-request line as the editor holds it. */
export type TransferLineForm = FormGroup<{
  id: FormControl<string | null>;
  itemId: FormControl<string | null>;
  unitId: FormControl<string | null>;
  quantity: FormControl<number | null>;
  fromLocationId: FormControl<string | null>;
  toLocationId: FormControl<string | null>;
  batchNumber: FormControl<string | null>;
  expiryDate: FormControl<string | null>;
  serialNumbers: FormControl<string[]>;
  description: FormControl<string>;
}>;
export type TransferLineValues = ReturnType<TransferLineForm['getRawValue']>;

export function transferLineForm(values: Partial<TransferLineValues> = {}): TransferLineForm {
  return new FormGroup({
    id: new FormControl<string | null>(values.id ?? null),
    itemId: new FormControl<string | null>(values.itemId ?? null, [Validators.required]),
    unitId: new FormControl<string | null>(values.unitId ?? null),
    quantity: new FormControl<number | null>(values.quantity ?? null, [Validators.required, Validators.min(0.000001)]),
    fromLocationId: new FormControl<string | null>(values.fromLocationId ?? null),
    toLocationId: new FormControl<string | null>(values.toLocationId ?? null),
    batchNumber: new FormControl<string | null>(values.batchNumber ?? null),
    expiryDate: new FormControl<string | null>(values.expiryDate ?? null),
    serialNumbers: new FormControl<string[]>([...(values.serialNumbers ?? [])], { nonNullable: true }),
    description: new FormControl(values.description ?? '', { nonNullable: true, validators: [Validators.maxLength(300)] }),
  });
}

export function isBlankTransferLine(line: TransferLineForm): boolean {
  const v = line.getRawValue();
  return !v.itemId && !v.quantity && !v.description;
}

export function transferTracking(line: TransferLineForm): TrackingValue {
  const v = line.getRawValue();
  return { batchNumber: v.batchNumber, productionDate: null, expiryDate: v.expiryDate, serialNumbers: v.serialNumbers };
}

/** A transfer may leave the batch and the serials to the issue rule; serials that are given must match the quantity. */
export function transferProblem(line: TransferLineForm, item: TrackedItem | null) {
  const v = line.getRawValue();
  return trackingProblem(item, transferTracking(line), toBase(item, v.unitId, v.quantity), { direction: 'out', batchOptional: true, serialsOptional: true });
}

export function transferBodyLines(lines: readonly TransferLineForm[]): SaveStockTransferRequest['lines'] {
  return lines
    .filter((l) => !isBlankTransferLine(l))
    .map((l) => {
      const v = l.getRawValue();
      return {
        id: v.id,
        itemId: v.itemId ?? '',
        quantity: v.quantity ?? 0,
        unitId: v.unitId,
        fromLocationId: v.fromLocationId,
        toLocationId: v.toLocationId,
        batchNumber: v.batchNumber,
        serialNumbers: v.serialNumbers.length ? v.serialNumbers : null,
        description: v.description.trim() || null,
      };
    });
}

export function requestBodyLines(lines: readonly TransferLineForm[]): SaveTransferRequestBody['lines'] {
  return lines
    .filter((l) => !isBlankTransferLine(l))
    .map((l) => {
      const v = l.getRawValue();
      return { id: v.id, itemId: v.itemId ?? '', quantity: v.quantity ?? 0, unitId: v.unitId, description: v.description.trim() || null };
    });
}

export interface TransferColumnContext {
  editable: boolean;
  fromBins: boolean;
  toBins: boolean;
  /** Posted through In Transit: what arrived, what is still on the way. */
  transit: boolean;
  itemOf: (id: string | null) => TrackedItem | null;
  available: (itemId: string | null) => number | null;
  dtoOf: (id: string | null) => TransferLineDto | null;
}

export function transferColumns(c: TransferColumnContext): LineColumn<TransferLineForm>[] {
  const untracked = (line: TransferLineForm) => (c.itemOf(line.controls.itemId.value)?.tracking ?? 'None') === 'None';
  const inUnit = (line: TransferLineForm, pick: (dto: TransferLineDto) => number) => {
    const dto = c.dtoOf(line.controls.id.value);
    return dto ? fromBase(c.itemOf(dto.itemId), dto.unitId, pick(dto)) : null;
  };
  const columns: LineColumn<TransferLineForm>[] = [
    { field: 'itemId', headerKey: 'lines.item', kind: 'item', width: '230px', mobile: 'main' },
    { field: 'unitId', headerKey: 'lines.unit', kind: 'unit', width: '110px' },
    { field: 'quantity', headerKey: 'lines.quantity', kind: 'quantity', width: '100px', min: 0, total: true },
  ];
  if (c.editable) columns.push({ field: 'available', headerKey: 'inventory.fields.available', kind: 'computed', format: 'quantity', width: '100px', value: (line) => c.available(line.controls.itemId.value) });
  columns.push({ field: 'tracking', headerKey: 'inventory.fields.tracking', kind: 'custom', width: '160px', readonly: untracked });
  if (c.fromBins) columns.push({ field: 'fromLocationId', headerKey: 'inventory.transfers.fromBin', kind: 'custom', width: '140px' });
  if (c.toBins) columns.push({ field: 'toLocationId', headerKey: 'inventory.transfers.toBin', kind: 'custom', width: '140px' });
  if (c.transit) {
    columns.push({ field: 'received', headerKey: 'inventory.transfers.received', kind: 'computed', format: 'quantity', width: '100px', value: (line) => inUnit(line, (d) => d.received) });
    columns.push({ field: 'inTransit', headerKey: 'inventory.transfers.inTransit', kind: 'computed', format: 'quantity', width: '100px', value: (line) => inUnit(line, (d) => d.inTransit) });
    columns.push({ field: 'short', headerKey: 'inventory.transfers.short', kind: 'computed', format: 'quantity', width: '90px', value: (line) => inUnit(line, (d) => d.short) });
  }
  columns.push({ field: 'description', headerKey: 'lines.description', kind: 'text', width: '180px' });
  return columns;
}

// ---- Receiving -------------------------------------------------------------------------------

/** One line being received: what is on the way (in the line's unit) and what is counted now. */
export interface ReceiveRow {
  line: TransferLineDto;
  inTransit: number;
  quantity: number | null;
  serials: string[];
  /** The serials of the line on the way. */
  waitingSerials: string[];
  batches: string[];
  toLocationId: string | null;
}

/** The lines with something on the way; everything is proposed unless `empty` (counting by scanning). */
export function receiveRows(transfer: InventoryTransferDto, itemOf: (id: string | null) => TrackedItem | null, empty = false): ReceiveRow[] {
  return transfer.lines
    .filter((l) => l.inTransit > 0)
    .map((line) => {
      const positions = transfer.inTransit.filter((p) => p.lineId === line.id);
      const serials = positions.map((p) => p.serialNumber).filter((s): s is string => !!s);
      const inTransit = fromBase(itemOf(line.itemId), line.unitId, line.inTransit);
      return {
        line,
        inTransit,
        quantity: empty ? 0 : inTransit,
        serials: empty ? [] : serials,
        waitingSerials: serials,
        batches: [...new Set(positions.map((p) => p.batchNumber).filter((b): b is string => !!b))],
        toLocationId: line.toLocationId,
      };
    });
}

/** What a scan adds to a row: never more than is on the way; a serial once. */
export function receiveScan(row: ReceiveRow, quantity: number, serial: string | null): ReceiveRow {
  if (serial) {
    if (row.serials.includes(serial) || !row.waitingSerials.includes(serial)) return row;
    const serials = [...row.serials, serial];
    return { ...row, serials, quantity: serials.length };
  }
  return { ...row, quantity: Math.min(row.inTransit, round6((row.quantity ?? 0) + quantity)) };
}

export function receiveBody(rows: readonly ReceiveRow[], date: string, close: boolean, notes: string): ReceiveTransferRequest {
  return {
    date,
    close,
    notes: notes.trim() || null,
    lines: rows
      .filter((r) => (r.quantity ?? 0) > 0)
      .map((r) => ({ lineId: r.line.id, quantity: r.quantity ?? 0, serialNumbers: r.waitingSerials.length ? r.serials : null, toLocationId: r.toLocationId })),
  };
}

/** Whether a transfer between two warehouses goes through In Transit when nobody chose (two branches, or a distant warehouse). */
export function automaticTransit(from: { branchId: string; transitTransfers: boolean } | null | undefined, to: { branchId: string; transitTransfers: boolean } | null | undefined): boolean {
  return !!from && !!to && (from.branchId !== to.branchId || from.transitTransfers || to.transitTransfers);
}
