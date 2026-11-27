import { FormControl, FormGroup, Validators } from '@angular/forms';
import type { InventoryDocumentLineDto, SaveDocumentLine } from '../../../core/api/api-inventory.types';
import { roundTo } from '../../../core/i18n/format';
import { SENSITIVE } from '../../../core/session/permission-keys';
import type { LineColumn } from '../../../shared/lines/line-editor.types';
import { TrackedItem, TrackingValue, toBase, trackingProblem } from '../shared/tracking';

export type DocumentKind = 'openings' | 'scraps' | 'internal-issues';

/** A line of an opening stock, a scrap or an internal issue, as the editor holds it. */
export type DocLineForm = FormGroup<{
  id: FormControl<string | null>;
  itemId: FormControl<string | null>;
  unitId: FormControl<string | null>;
  quantity: FormControl<number | null>;
  locationId: FormControl<string | null>;
  batchNumber: FormControl<string | null>;
  productionDate: FormControl<string | null>;
  expiryDate: FormControl<string | null>;
  serialNumbers: FormControl<string[]>;
  unitCost: FormControl<number | null>;
  costCenterId: FormControl<string | null>;
  expenseAccountId: FormControl<string | null>;
  description: FormControl<string>;
}>;
export type DocLineValues = ReturnType<DocLineForm['getRawValue']>;

export function docLineForm(values: Partial<DocLineValues> = {}): DocLineForm {
  return new FormGroup({
    id: new FormControl<string | null>(values.id ?? null),
    itemId: new FormControl<string | null>(values.itemId ?? null, [Validators.required]),
    unitId: new FormControl<string | null>(values.unitId ?? null),
    quantity: new FormControl<number | null>(values.quantity ?? null, [Validators.required, Validators.min(0.000001)]),
    locationId: new FormControl<string | null>(values.locationId ?? null),
    batchNumber: new FormControl<string | null>(values.batchNumber ?? null),
    productionDate: new FormControl<string | null>(values.productionDate ?? null),
    expiryDate: new FormControl<string | null>(values.expiryDate ?? null),
    serialNumbers: new FormControl<string[]>([...(values.serialNumbers ?? [])], { nonNullable: true }),
    unitCost: new FormControl<number | null>(values.unitCost ?? null, [Validators.min(0)]),
    costCenterId: new FormControl<string | null>(values.costCenterId ?? null),
    expenseAccountId: new FormControl<string | null>(values.expenseAccountId ?? null),
    description: new FormControl(values.description ?? '', { nonNullable: true, validators: [Validators.maxLength(300)] }),
  });
}

export function lineFromDto(dto: InventoryDocumentLineDto): DocLineForm {
  return docLineForm({ ...dto, description: dto.description ?? '', unitCost: dto.unitCost ?? null });
}

export function trackingOf(line: DocLineForm): TrackingValue {
  const v = line.getRawValue();
  return { batchNumber: v.batchNumber, productionDate: v.productionDate, expiryDate: v.expiryDate, serialNumbers: v.serialNumbers };
}

/** A line nobody typed in. */
export function isBlankDocLine(line: DocLineForm): boolean {
  const v = line.getRawValue();
  return !v.itemId && !v.quantity && !v.batchNumber && !v.serialNumbers.length && !v.unitCost && !v.description;
}

/** The lines to save: blank ones dropped, the cost only for users who see it (the server keeps the stored one otherwise). */
export function docLinesBody(lines: readonly DocLineForm[], kind: DocumentKind, withCost: boolean): SaveDocumentLine[] {
  return lines
    .filter((l) => !isBlankDocLine(l))
    .map((l) => {
      const v = l.getRawValue();
      return {
        id: v.id,
        itemId: v.itemId ?? '',
        quantity: v.quantity ?? 0,
        unitId: v.unitId,
        locationId: v.locationId,
        batchNumber: v.batchNumber,
        productionDate: v.productionDate,
        expiryDate: v.expiryDate,
        serialNumbers: v.serialNumbers.length ? v.serialNumbers : null,
        unitCost: kind === 'openings' && withCost ? v.unitCost : null,
        costCenterId: kind === 'internal-issues' ? v.costCenterId : null,
        expenseAccountId: kind === 'internal-issues' ? v.expenseAccountId : null,
        description: v.description.trim() || null,
      };
    });
}

/** The opening value of a line (quantity × unit cost) at the currency's decimals. */
export function lineCost(line: DocLineForm, decimals: number): number {
  const v = line.getRawValue();
  return roundTo((v.quantity ?? 0) * (v.unitCost ?? 0), decimals);
}

/** The first line whose batch or serials are incomplete (its index), or -1. */
export function firstTrackingProblem(lines: readonly DocLineForm[], kind: DocumentKind, itemOf: (id: string | null) => TrackedItem | null): number {
  return lines.findIndex((l) => !isBlankDocLine(l) && docTrackingProblem(l, kind, itemOf(l.controls.itemId.value)) !== null);
}

export function docTrackingProblem(line: DocLineForm, kind: DocumentKind, item: TrackedItem | null) {
  const v = line.getRawValue();
  return trackingProblem(item, trackingOf(line), toBase(item, v.unitId, v.quantity), { direction: kind === 'openings' ? 'in' : 'out' });
}

export interface DocColumnContext {
  kind: DocumentKind;
  /** The warehouse has bins: a location per line. */
  bins: boolean;
  /** Only a draft shows what is available; a posted document shows what each line cost. */
  editable: boolean;
  decimals: number;
  itemOf: (id: string | null) => TrackedItem | null;
  /** The quantity available in the warehouse (base units), once read. */
  available: (itemId: string | null) => number | null;
  /** The cost each posted line took, by line id. */
  costOf: (lineId: string | null) => number | null;
}

/** The line columns of one kind of document. */
export function docColumns(c: DocColumnContext): LineColumn<DocLineForm>[] {
  const untracked = (line: DocLineForm) => (c.itemOf(line.controls.itemId.value)?.tracking ?? 'None') === 'None';
  const columns: LineColumn<DocLineForm>[] = [
    { field: 'itemId', headerKey: 'lines.item', kind: 'item', width: '230px', mobile: 'main' },
    { field: 'unitId', headerKey: 'lines.unit', kind: 'unit', width: '110px' },
    { field: 'quantity', headerKey: 'lines.quantity', kind: 'quantity', width: '100px', min: 0, total: true },
  ];
  if (c.editable && c.kind !== 'openings') {
    columns.push({ field: 'available', headerKey: 'inventory.fields.available', kind: 'computed', format: 'quantity', width: '100px', value: (line) => c.available(line.controls.itemId.value) });
  }
  if (c.bins) columns.push({ field: 'locationId', headerKey: 'inventory.fields.location', kind: 'custom', width: '150px' });
  columns.push({ field: 'tracking', headerKey: 'inventory.fields.tracking', kind: 'custom', width: '160px', readonly: untracked });
  if (c.kind === 'openings') {
    columns.push({ field: 'unitCost', headerKey: 'inventory.fields.unitCost', kind: 'money', width: '120px', min: 0, decimals: 4, sensitive: SENSITIVE.viewCost });
    columns.push({ field: 'costAmount', headerKey: 'inventory.fields.cost', kind: 'computed', format: 'money', width: '120px', total: true, sensitive: SENSITIVE.viewCost, value: (line) => lineCost(line, c.decimals) });
  } else if (!c.editable) {
    columns.push({ field: 'costAmount', headerKey: 'inventory.fields.cost', kind: 'computed', format: 'money', width: '120px', total: true, sensitive: SENSITIVE.viewCost, value: (line) => c.costOf(line.controls.id.value) });
  }
  if (c.kind === 'internal-issues') {
    columns.push({ field: 'costCenterId', headerKey: 'lines.costCenter', kind: 'costCenter', width: '160px' });
    columns.push({ field: 'expenseAccountId', headerKey: 'inventory.fields.expenseAccount', kind: 'account', width: '190px', noControl: true });
  }
  columns.push({ field: 'description', headerKey: 'lines.description', kind: 'text', width: '180px' });
  return columns;
}
