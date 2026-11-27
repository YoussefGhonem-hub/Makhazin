import type { components } from '../../src/app/core/api/schema';
import type { MockRequest, ModuleMock } from './index';
import { LOOKUP_ITEMS } from './lookups';
import { allActions, fail, ok } from './respond';

/**
 * Inventory (P9–P10): the module's fixtures for the e2e tests, typed with the generated schema (openapi/v1.json). Owned by the
 * inventory screens. It answers only the module's own endpoints (`/api/inventory/…`, `/api/lists/inv.*`, and the shared document
 * endpoints for `inv.*` types); the pickers' reference data stays in lookups.ts (items i1–i6, warehouses w1–w2). Two items of its own,
 * a batch-tracked milk (i7) and a serial-tracked phone (i8), are reached through these endpoints only, so no other module's picker
 * changes. Tests turn the module on with `prepare({ signedIn: true, modules: ['inventory'] })`.
 */
type S = components['schemas'];
const ROW = 'AAAAAAAAC1E=';

/** What the inventory endpoints received, for the tests to check (cleared per test). */
export const inventoryRequests: MockRequest[] = [];

// ---- Items ---------------------------------------------------------------------------------------

const PCS = { unitId: 'u-pcs', code: 'PCS', nameAr: 'قطعة', nameEn: 'Piece', factor: 1, isBase: true };
const CTN12 = { unitId: 'u-ctn12', code: 'CTN12', nameAr: 'كرتونة (12)', nameEn: 'Carton (12)', factor: 12, isBase: false };

/** An item of this module's own, with every field of the API's answer. */
function itemDto(over: Partial<S['ItemDto']> & Pick<S['ItemDto'], 'id' | 'code' | 'nameAr' | 'nameEn'>): S['ItemDto'] {
  return {
    type: 'Stockable',
    tracking: 'None',
    hasExpiry: false,
    expiryAlertDays: null,
    categoryId: null,
    groupId: null,
    brandId: null,
    baseUnitId: 'u-pcs',
    purchaseUnitId: null,
    salesUnitId: null,
    units: [PCS],
    barcodes: [],
    taxCategoryId: null,
    taxCodeType: null,
    taxItemCode: null,
    hsCode: null,
    countryOfOrigin: null,
    weight: null,
    volume: null,
    isWeighed: false,
    scaleCode: null,
    isActive: true,
    purchaseBlocked: false,
    salesBlocked: false,
    isTemplate: false,
    templateId: null,
    size: null,
    color: null,
    packSize: null,
    hasImage: false,
    description: null,
    notes: null,
    issuePolicy: null,
    onHand: 0,
    hasMovements: true,
    costs: null,
    rowVersion: ROW,
    ...over,
  };
}

export const MILK = itemDto({
  id: 'i7',
  code: 'MLK-1',
  nameAr: 'لبن كامل الدسم 1 لتر',
  nameEn: 'Full-cream milk 1 L',
  tracking: 'Batch',
  hasExpiry: true,
  expiryAlertDays: 10,
  categoryId: 'cat-dairy',
  groupId: 'grp-food',
  brandId: 'brd-juhayna',
  purchaseUnitId: 'u-ctn12',
  salesUnitId: 'u-pcs',
  units: [PCS, CTN12],
  barcodes: [
    { barcode: '6221031490019', unitId: 'u-pcs', isPrimary: true },
    { barcode: '6221031490026', unitId: 'u-ctn12', isPrimary: false },
  ],
  countryOfOrigin: 'EG',
  weight: 1.05,
  issuePolicy: 'Fefo',
  onHand: 186,
  costs: [{ companyId: 'c1', method: 'Average', quantity: 186, value: 5208, unitCost: 28 }],
});

export const PHONE = itemDto({
  id: 'i8',
  code: 'PHN-A15',
  nameAr: 'هاتف سامسونج جالاكسي A15',
  nameEn: 'Samsung Galaxy A15',
  tracking: 'Serial',
  categoryId: 'cat-mobile',
  groupId: 'grp-elec',
  barcodes: [{ barcode: '8806095300122', unitId: null, isPrimary: true }],
  onHand: 14,
  costs: [{ companyId: 'c1', method: 'Average', quantity: 14, value: 92400, unitCost: 6600 }],
});

const ITEMS = [...LOOKUP_ITEMS, MILK, PHONE];

/** An item as `POST /api/inventory/items/by-ids` answers it. */
function info(item: (typeof ITEMS)[number]): S['ItemInfo'] {
  return {
    id: item.id,
    code: item.code,
    nameAr: item.nameAr,
    nameEn: item.nameEn,
    type: item.type as S['ItemType'],
    tracking: item.tracking as S['ItemTracking'],
    hasExpiry: item.hasExpiry,
    expiryAlertDays: item.expiryAlertDays,
    categoryId: item.categoryId,
    groupId: item.groupId,
    brandId: item.brandId,
    baseUnitId: item.baseUnitId,
    purchaseUnitId: item.purchaseUnitId,
    salesUnitId: item.salesUnitId,
    taxCategoryId: null,
    taxCode: null,
    hsCode: null,
    countryOfOrigin: item.countryOfOrigin,
    weight: item.weight,
    volume: null,
    isWeighed: item.isWeighed,
    scaleCode: item.scaleCode,
    isActive: item.isActive,
    purchaseBlocked: item.purchaseBlocked,
    salesBlocked: item.salesBlocked,
    isTemplate: false,
    templateId: null,
    size: null,
    color: null,
    packSize: null,
    units: item.units.map((u) => ({ ...u, decimals: u.unitId === 'u-kg' ? 3 : 0, isWeight: u.unitId === 'u-kg' })),
    barcodes: item.barcodes,
    updatedAt: '2026-11-20T08:00:00Z',
  };
}

const masters = (kind: 'categories' | 'groups' | 'brands'): S['MasterDto'][] => {
  const row = (id: string, code: string, nameAr: string, nameEn: string, parentId: string | null = null): S['MasterDto'] => ({ id, code, nameAr, nameEn, isActive: true, parentId, level: parentId ? 2 : 1, costingMethod: null, rowVersion: ROW });
  if (kind === 'categories') return [row('cat-food', 'FOOD', 'مواد غذائية', 'Food'), row('cat-dairy', 'DAIRY', 'ألبان', 'Dairy', 'cat-food'), row('cat-mobile', 'MOB', 'هواتف محمولة', 'Mobile phones')];
  if (kind === 'groups') return [row('grp-food', 'G-FOOD', 'سلع غذائية', 'Groceries'), row('grp-elec', 'G-ELEC', 'إلكترونيات', 'Electronics')];
  return [row('brd-juhayna', 'JUH', 'جهينة', 'Juhayna')];
};

// ---- Lists ---------------------------------------------------------------------------------------

type Field = S['ListFieldDto'];
const field = (key: string, labelAr: string, labelEn: string, type: Field['type'], extra: Partial<Field> = {}): Field => ({
  key,
  labelAr,
  labelEn,
  type,
  filterable: true,
  sortable: true,
  groupable: false,
  searchable: type === 'Text',
  hidden: false,
  options: null,
  isCustom: false,
  ...extra,
});
const options = (...pairs: [string, string, string][]): S['ListOption'][] => pairs.map(([value, labelAr, labelEn]) => ({ value, labelAr, labelEn }));
const hidden = { hidden: true };
const statuses = options(['Draft', 'مسودة', 'Draft'], ['PendingApproval', 'بانتظار الاعتماد', 'Pending approval'], ['Approved', 'معتمد', 'Approved'], ['Posted', 'مرحَّل', 'Posted'], ['Cancelled', 'ملغى', 'Cancelled']);

const definition = (key: string, defaultSort: string, fields: Field[], customFieldEntityType: string | null = null): S['ListDefinitionDto'] => ({ key, customFieldEntityType, defaultSort, canExport: true, fields });

interface ListFixture {
  definition: S['ListDefinitionDto'];
  rows: Record<string, unknown>[];
}

const itemRow = (item: (typeof ITEMS)[number], categoryName: string | null, groupName: string | null) => ({
  id: item.id,
  code: item.code,
  nameAr: item.nameAr,
  nameEn: item.nameEn,
  type: item.type,
  tracking: item.tracking,
  categoryName,
  groupName,
  unitCode: item.units[0].code,
  barcode: item.barcodes.find((b) => b.isPrimary)?.barcode ?? null,
  onHand: item.onHand,
  isActive: item.isActive,
});

export const INVENTORY_LISTS: Record<string, ListFixture> = {
  'inv.items': {
    definition: definition(
      'inv.items',
      'code',
      [
        field('code', 'الكود', 'Code', 'Text'),
        field('nameAr', 'الاسم بالعربي', 'Arabic name', 'Text'),
        field('nameEn', 'الاسم بالإنجليزي', 'English name', 'Text'),
        field('type', 'النوع', 'Type', 'Enum', { groupable: true, options: options(['Stockable', 'مخزني', 'Stockable'], ['Service', 'خدمة', 'Service'], ['Consumable', 'مستهلك', 'Consumable']) }),
        field('tracking', 'التتبع', 'Tracking', 'Enum', { groupable: true, options: options(['None', 'بدون', 'None'], ['Batch', 'تشغيلة', 'Batch'], ['Serial', 'رقم مسلسل', 'Serial']) }),
        field('categoryName', 'التصنيف', 'Category', 'Text', { groupable: true }),
        field('groupName', 'المجموعة', 'Group', 'Text', { groupable: true }),
        field('unitCode', 'الوحدة', 'Unit', 'Text', { groupable: true }),
        field('barcode', 'الباركود', 'Barcode', 'Text'),
        field('onHand', 'الرصيد', 'On hand', 'Number', { filterable: false }),
        field('isActive', 'نشط', 'Active', 'Boolean', { groupable: true }),
      ],
      'inv.item',
    ),
    rows: [
      itemRow(LOOKUP_ITEMS[0], 'مواد غذائية', 'سلع غذائية'),
      itemRow(LOOKUP_ITEMS[1], 'مواد غذائية', 'سلع غذائية'),
      itemRow(LOOKUP_ITEMS[2], 'مواد غذائية', 'سلع غذائية'),
      itemRow(LOOKUP_ITEMS[3], 'ألبان', 'سلع غذائية'),
      itemRow(MILK, 'ألبان', 'سلع غذائية'),
      itemRow(PHONE, 'هواتف محمولة', 'إلكترونيات'),
      itemRow(LOOKUP_ITEMS[5], null, null),
    ],
  },
  'inv.flows': {
    definition: definition('inv.flows', 'scheduledDate', [
      field('number', 'الرقم', 'Number', 'Text'),
      field('direction', 'النوع', 'Kind', 'Enum', { groupable: true, options: options(['Inbound', 'استلام', 'Receipt'], ['Outbound', 'تسليم', 'Delivery']) }),
      field('status', 'الحالة', 'Status', 'Enum', { groupable: true, options: options(['Open', 'مفتوحة', 'Open'], ['InProgress', 'جارية', 'In progress'], ['Done', 'منتهية', 'Done'], ['Cancelled', 'ملغاة', 'Cancelled']) }),
      field('warehouseId', 'المخزن', 'Warehouse', 'Id', hidden),
      field('warehouseCode', 'المخزن', 'Warehouse', 'Text', { groupable: true }),
      field('sourceNumber', 'رقم المستند', 'Document no.', 'Text'),
      field('scheduledDate', 'الموعد', 'Scheduled', 'Date'),
      field('lineCount', 'عدد الأسطر', 'Lines', 'Number'),
    ]),
    rows: [
      { id: 'f1', number: 'WR-000012', direction: 'Inbound', status: 'Open', warehouseId: 'w1', warehouseCode: 'WH-CAI', sourceNumber: 'GRN-000044', scheduledDate: '2026-11-22', lineCount: 3 },
      { id: 'f2', number: 'WR-000013', direction: 'Inbound', status: 'InProgress', warehouseId: 'w1', warehouseCode: 'WH-CAI', sourceNumber: 'GRN-000045', scheduledDate: '2026-11-22', lineCount: 1 },
      { id: 'f3', number: 'WR-000014', direction: 'Inbound', status: 'Open', warehouseId: 'w2', warehouseCode: 'WH-ALX', sourceNumber: 'GRN-000046', scheduledDate: '2026-11-23', lineCount: 2 },
      { id: 'f4', number: 'WS-000031', direction: 'Outbound', status: 'Open', warehouseId: 'w1', warehouseCode: 'WH-CAI', sourceNumber: 'SO-000210', scheduledDate: '2026-11-22', lineCount: 4 },
      { id: 'f5', number: 'WS-000030', direction: 'Outbound', status: 'Done', warehouseId: 'w1', warehouseCode: 'WH-CAI', sourceNumber: 'SO-000208', scheduledDate: '2026-11-21', lineCount: 2 },
    ],
  },
  'inv.transfers': {
    definition: definition('inv.transfers', 'documentDate', [
      field('number', 'الرقم', 'Number', 'Text'),
      field('status', 'الحالة', 'Status', 'Enum', { groupable: true, options: statuses }),
      field('documentDate', 'التاريخ', 'Date', 'Date', { groupable: true }),
      field('fromWarehouseCode', 'من مخزن', 'From', 'Text', { groupable: true }),
      field('toWarehouseCode', 'إلى مخزن', 'To', 'Text', { groupable: true }),
      field('useInTransit', 'عبر بضاعة في الطريق', 'Through in transit', 'Boolean', { groupable: true }),
      field('closed', 'اكتمل الاستلام', 'Received', 'Boolean', { groupable: true }),
      field('totalQuantity', 'الكمية', 'Quantity', 'Number'),
    ]),
    rows: [
      { id: 't1', number: 'TRF-000031', draftReference: 'D-TRF-31', status: 'Posted', documentDate: '2026-11-21', fromWarehouseCode: 'WH-CAI', toWarehouseCode: 'WH-ALX', useInTransit: true, closed: false, totalQuantity: 60 },
      { id: 't2', number: 'TRF-000030', draftReference: 'D-TRF-30', status: 'Posted', documentDate: '2026-11-19', fromWarehouseCode: 'WH-CAI', toWarehouseCode: 'WH-ALX', useInTransit: true, closed: true, totalQuantity: 24 },
    ],
  },
  'inv.counts': {
    definition: definition('inv.counts', 'documentDate', [
      field('number', 'الرقم', 'Number', 'Text'),
      field('status', 'الحالة', 'Status', 'Enum', { groupable: true, options: statuses }),
      field('stage', 'المرحلة', 'Stage', 'Enum', { groupable: true, options: options(['Planned', 'مخطط', 'Planned'], ['Counting', 'جارٍ العدّ', 'Counting'], ['Counted', 'انتهى العدّ', 'Counted']) }),
      field('documentDate', 'التاريخ', 'Date', 'Date', { groupable: true }),
      field('warehouseCode', 'المخزن', 'Warehouse', 'Text', { groupable: true }),
      field('isBlind', 'جرد أعمى', 'Blind', 'Boolean', { groupable: true }),
      field('lineCount', 'عدد الأسطر', 'Lines', 'Number'),
    ]),
    rows: [{ id: 'c1', number: null, draftReference: 'D-CNT-7', status: 'Draft', stage: 'Counting', documentDate: '2026-11-22', warehouseCode: 'WH-CAI', isBlind: true, lineCount: 4 }],
  },
  'inv.replenishment': {
    definition: definition('inv.replenishment', 'itemCode', [
      field('warehouseId', 'المخزن', 'Warehouse', 'Id', hidden),
      field('warehouseCode', 'المخزن', 'Warehouse', 'Text', { groupable: true }),
      field('itemCode', 'كود الصنف', 'Item code', 'Text'),
      field('itemName', 'الصنف', 'Item', 'Text'),
      field('available', 'المتاح', 'Available', 'Number'),
      field('suggestedQuantity', 'المقترح', 'Suggested', 'Number'),
      field('status', 'الحالة', 'Status', 'Enum', { groupable: true, options: options(['Open', 'مفتوح', 'Open'], ['Converted', 'تم التحويل', 'Converted'], ['Dismissed', 'مستبعد', 'Dismissed']) }),
    ]),
    rows: [
      { id: 's1', warehouseId: 'w2', warehouseCode: 'WH-ALX', itemCode: 'OIL-15', itemName: 'زيت عباد الشمس 1.5 لتر', available: 6, suggestedQuantity: 48, status: 'Open' },
      { id: 's2', warehouseId: 'w1', warehouseCode: 'WH-CAI', itemCode: 'MLK-1', itemName: 'لبن كامل الدسم 1 لتر', available: 30, suggestedQuantity: 120, status: 'Open' },
    ],
  },
  'inv.stock': {
    definition: definition('inv.stock', 'itemCode', [
      field('warehouseId', 'المخزن', 'Warehouse', 'Id', hidden),
      field('warehouseCode', 'المخزن', 'Warehouse', 'Text', { groupable: true }),
      field('locationCode', 'الموقع', 'Location', 'Text', { groupable: true }),
      field('itemCode', 'كود الصنف', 'Item code', 'Text'),
      field('itemName', 'الصنف', 'Item', 'Text'),
      field('batchNumber', 'التشغيلة', 'Batch', 'Text'),
      field('quantity', 'الكمية', 'Quantity', 'Number'),
      field('unitCode', 'الوحدة', 'Unit', 'Text'),
      field('isNegative', 'رصيد سالب', 'Negative', 'Boolean', hidden),
    ]),
    rows: [
      { id: 'sb1', warehouseId: 'w1', warehouseCode: 'WH-CAI', locationCode: 'A-01', itemId: 'i1', itemCode: 'RICE-5', itemName: 'أرز مصري 5 كجم', itemNameEn: 'Egyptian rice 5 kg', batchNumber: null, quantity: 240, unitCode: 'PCS', isNegative: false },
      { id: 'sb2', warehouseId: 'w1', warehouseCode: 'WH-CAI', locationCode: 'A-01', itemId: 'i7', itemCode: 'MLK-1', itemName: 'لبن كامل الدسم 1 لتر', itemNameEn: 'Full-cream milk 1 L', batchNumber: 'B2611', quantity: 150, unitCode: 'PCS', isNegative: false },
      { id: 'sb3', warehouseId: 'w2', warehouseCode: 'WH-ALX', locationCode: 'MAIN', itemId: 'i3', itemCode: 'SUG-1', itemName: 'سكر أبيض 1 كجم', itemNameEn: 'White sugar 1 kg', batchNumber: null, quantity: -12, unitCode: 'PCS', isNegative: true },
    ],
  },
  'inv.openings': {
    definition: definition('inv.openings', 'documentDate', [
      field('number', 'الرقم', 'Number', 'Text'),
      field('status', 'الحالة', 'Status', 'Enum', { groupable: true, options: statuses }),
      field('documentDate', 'التاريخ', 'Date', 'Date', { groupable: true }),
      field('warehouseCode', 'المخزن', 'Warehouse', 'Text', { groupable: true }),
      field('totalQuantity', 'الكمية', 'Quantity', 'Number'),
    ]),
    rows: [{ id: 'o1', number: null, draftReference: 'D-OPN-3', status: 'Draft', documentDate: '2026-11-22', warehouseCode: 'WH-CAI', totalQuantity: 302 }],
  },
};

/** Rows matching the list request: `eq` and `in` filters, the search, one page. */
function query(key: string, body: Record<string, unknown> | null): S['ListResult'] {
  const list = INVENTORY_LISTS[key];
  const filters = (body?.['filters'] as S['ListFilter'][] | null | undefined) ?? [];
  const search = String(body?.['search'] ?? '').trim().toLowerCase();
  const rows = list.rows.filter(
    (row) =>
      filters.every((f) => (f.op === 'eq' ? row[f.field] === f.value : f.op === 'in' && Array.isArray(f.value) ? (f.value as unknown[]).includes(row[f.field]) : true)) &&
      (!search || Object.values(row).some((v) => typeof v === 'string' && v.toLowerCase().includes(search))),
  );
  const page = Number(body?.['page'] ?? 1);
  const pageSize = Number(body?.['pageSize'] ?? 25);
  return { items: rows.slice((page - 1) * pageSize, page * pageSize) as Record<string, never>[], total: rows.length, page, pageSize, groups: null };
}

// ---- Documents -----------------------------------------------------------------------------------

/** The inventory document types, for the screens' names and links (`page.route('**' + '/api/document-types')` in the spec). */
export const INVENTORY_DOCUMENT_TYPES: S['DocumentTypeDto'][] = [
  { key: 'inv.opening', moduleKey: 'inventory', nameAr: 'رصيد أول المدة', nameEn: 'Opening stock', permissionResource: 'inv.opening', defaultPrefix: 'OPN', route: '/inventory/openings/{id}', supportsApproval: false, supportsPosting: true, supportsCancellation: true },
  { key: 'inv.scrap', moduleKey: 'inventory', nameAr: 'إذن إهلاك', nameEn: 'Scrap', permissionResource: 'inv.scrap', defaultPrefix: 'SCR', route: '/inventory/scraps/{id}', supportsApproval: true, supportsPosting: true, supportsCancellation: true },
  { key: 'inv.transfer', moduleKey: 'inventory', nameAr: 'تحويل مخزني', nameEn: 'Stock transfer', permissionResource: 'inv.transfers', defaultPrefix: 'TRF', route: '/inventory/transfers/{id}', supportsApproval: true, supportsPosting: true, supportsCancellation: true },
  { key: 'inv.count', moduleKey: 'inventory', nameAr: 'جلسة جرد', nameEn: 'Stock count', permissionResource: 'inv.counts', defaultPrefix: 'CNT', route: '/inventory/counts/{id}', supportsApproval: true, supportsPosting: true, supportsCancellation: true },
];

const docLine = (id: string, lineNo: number, itemId: string, unitId: string, quantity: number, factor: number, unitCost: number, extra: Partial<S['DocumentLineDto']> = {}): S['DocumentLineDto'] => ({
  id,
  lineNo,
  itemId,
  locationId: 'l1',
  unitId,
  quantity,
  baseQuantity: quantity * factor,
  batchNumber: null,
  productionDate: null,
  expiryDate: null,
  serialNumbers: [],
  unitCost,
  costAmount: Math.round(quantity * unitCost * 100) / 100,
  costCenterId: null,
  expenseAccountId: null,
  description: null,
  ...extra,
});

export const OPENING: S['DocumentDto'] = {
  id: 'o1',
  typeKey: 'inv.opening',
  number: null,
  draftReference: 'D-OPN-3',
  status: 'Draft',
  documentDate: '2026-11-22',
  companyId: 'c1',
  branchId: 'b1',
  warehouseId: 'w1',
  currencyCode: 'EGP',
  description: 'أرصدة افتتاح المخزن الرئيسي',
  reference: 'INV-2026',
  notes: null,
  scrapMode: null,
  reason: null,
  issueKind: null,
  costCenterId: null,
  expenseAccountId: null,
  projectId: null,
  recipientName: null,
  totalQuantity: 302,
  totalCost: 10046,
  reversalOfId: null,
  reversedById: null,
  cancellationReason: null,
  lines: [
    docLine('ol1', 1, 'i1', 'u-pcs', 120, 1, 24.5),
    docLine('ol2', 2, 'i2', 'u-ctn12', 5, 12, 61),
    docLine('ol3', 3, 'i7', 'u-pcs', 120, 1, 28, { batchNumber: 'B2611', productionDate: '2026-11-10', expiryDate: '2026-12-10' }),
  ],
  stockEntries: [],
  ledgerEntries: [],
  rowVersion: ROW,
};

// ---- A count in progress -------------------------------------------------------------------------

const countLine = (id: string, lineNo: number, locationId: string, itemId: string, counted: number | null, bookQuantity: number, extra: Partial<S['CountLineDto']> = {}): S['CountLineDto'] => ({
  id,
  lineNo,
  locationId,
  itemId,
  batchNumber: null,
  expiryDate: null,
  round: 1,
  inSnapshot: true,
  bookQuantity,
  bookSerials: [],
  counted,
  countedSerials: [],
  expectedQuantity: null,
  varianceQuantity: null,
  varianceValue: null,
  ...extra,
});

export const COUNT: S['CountDto'] = {
  id: 'c1',
  number: null,
  draftReference: 'D-CNT-7',
  status: 'Draft',
  stage: 'Counting',
  documentDate: '2026-11-22',
  companyId: 'c1',
  branchId: 'b1',
  warehouseId: 'w1',
  scope: 'Location',
  scopeIds: ['l1'],
  isBlind: false,
  uncountedAsZero: false,
  snapshotAt: '2026-11-22T07:00:00Z',
  closedAt: null,
  description: 'جرد الممر أ',
  lineCount: 4,
  countedLines: 1,
  shortageQuantity: 0,
  surplusQuantity: 0,
  shortageValue: 0,
  surplusValue: 0,
  reversalOfId: null,
  reversedById: null,
  lines: [
    countLine('cl1', 1, 'l1', 'i1', 238, 240),
    countLine('cl2', 2, 'l1', 'i2', null, 96),
    countLine('cl3', 3, 'l1', 'i7', null, 150, { batchNumber: 'B2611', expiryDate: '2026-12-10' }),
    countLine('cl4', 4, 'l1', 'i3', null, 500),
  ],
  stockEntries: [],
  ledgerEntries: [],
  rowVersion: ROW,
};

// ---- Reports -------------------------------------------------------------------------------------

export const VALUATION: S['ValuationReport'] = {
  companyId: 'c1',
  asOf: '2026-11-22',
  baseCurrency: 'EGP',
  groupBy: 'Item',
  rows: [
    { key: 'i1', code: 'RICE-5', nameAr: 'أرز مصري 5 كجم', nameEn: 'Egyptian rice 5 kg', quantity: 240, value: 5880, unitCost: 24.5 },
    { key: 'i2', code: 'OIL-15', nameAr: 'زيت عباد الشمس 1.5 لتر', nameEn: 'Sunflower oil 1.5 L', quantity: 96, value: 5856, unitCost: 61 },
    { key: 'i3', code: 'SUG-1', nameAr: 'سكر أبيض 1 كجم', nameEn: 'White sugar 1 kg', quantity: 500, value: 9750, unitCost: 19.5 },
    { key: 'i7', code: 'MLK-1', nameAr: 'لبن كامل الدسم 1 لتر', nameEn: 'Full-cream milk 1 L', quantity: 186, value: 5208, unitCost: 28 },
    { key: 'i8', code: 'PHN-A15', nameAr: 'هاتف سامسونج جالاكسي A15', nameEn: 'Samsung Galaxy A15', quantity: 14, value: 92400, unitCost: 6600 },
  ],
  totalQuantity: 1036,
  totalValue: 119094,
  reconciliation: {
    accounts: [{ accountId: 'a1104', accountCode: '1104', accountNameAr: 'المخزون', accountNameEn: 'Inventory', valuation: 119094, ledger: 119094, difference: 0 }],
    valuation: 119094,
    ledger: 119094,
    difference: 0,
    isReconciled: true,
  },
};

// ---- The handler ---------------------------------------------------------------------------------

const scanned = (item: (typeof ITEMS)[number], code: string): S['ScanDto'] => ({
  itemId: item.id,
  itemCode: item.code,
  itemNameAr: item.nameAr,
  itemNameEn: item.nameEn,
  tracking: item.tracking as S['ItemTracking'],
  unitId: item.baseUnitId,
  unitCode: item.units[0].code,
  code,
  match: 'Barcode',
  quantity: 1,
  baseQuantity: null,
  price: null,
  batchNumber: null,
  expiryDate: null,
  productionDate: null,
  serialNumber: null,
  gs1: null,
});

const byBarcode = (code: string) => ITEMS.find((i) => i.code === code || i.barcodes.some((b) => b.barcode === code)) ?? null;

export const inventoryMock: ModuleMock = {
  module: 'inventory',
  permissions: [
    ...allActions('inv.items', 'inv.categories', 'inv.units', 'inv.warehouses', 'inv.opening', 'inv.scrap', 'inv.internalIssue', 'inv.stock', 'inv.setup', 'inv.reports', 'inv.flows', 'inv.transfers', 'inv.transferRequests', 'inv.counts', 'inv.replenishment', 'inv.labels'),
    'sensitive.viewCost',
    'sensitive.sellNegativeStock',
  ],
  async handler(route, request) {
    const { method, path, url, body } = request;
    const list = /^\/api\/lists\/(inv\.[\w.]+?)(\/query|\/saved-filters)?$/.exec(path);
    if (list && INVENTORY_LISTS[list[1]]) {
      if (method === 'GET' && !list[2]) return ok(route, INVENTORY_LISTS[list[1]].definition);
      if (method === 'GET' && list[2] === '/saved-filters') return ok(route, []);
      if (method === 'POST' && list[2] === '/query') return ok(route, query(list[1], body));
    }
    // The shared document endpoints, for this module's own document types only.
    const shared = /^\/api\/(?:documents|timeline|attachments)\/(inv\.\w+)\//.exec(path);
    if (shared && method === 'GET') return ok(route, []);
    if (!path.startsWith('/api/inventory/')) return false;
    if (method !== 'GET') inventoryRequests.push(request);

    switch (`${method} ${path}`) {
      case 'GET /api/inventory/items/i7':
        return ok(route, MILK);
      case 'GET /api/inventory/items/i8':
        return ok(route, PHONE);
      case 'POST /api/inventory/items/by-ids': {
        const ids = (body?.['ids'] as string[] | undefined) ?? [];
        return ok(route, ITEMS.filter((i) => ids.includes(i.id)).map(info));
      }
      case 'GET /api/inventory/categories':
        return ok(route, masters('categories'));
      case 'GET /api/inventory/groups':
        return ok(route, masters('groups'));
      case 'GET /api/inventory/brands':
        return ok(route, masters('brands'));
      case 'GET /api/inventory/qr-payload':
        return ok(route, { payload: `MKZ:1;I:${url.searchParams.get('itemId')};U:u-pcs`, version: '1' } satisfies S['QrPayloadDto']);
      case 'GET /api/inventory/transfer-warehouses':
        return ok(route, []);
      case 'GET /api/inventory/availability': {
        const itemId = url.searchParams.get('itemId') ?? '';
        const onHand = ITEMS.find((i) => i.id === itemId)?.onHand ?? 0;
        return ok(route, { itemId, warehouseId: url.searchParams.get('warehouseId') ?? 'w1', onHand, reserved: 0, incoming: 0, available: onHand, availableNow: onHand } satisfies S['StockAvailability']);
      }
      case 'POST /api/inventory/scan': {
        const code = String(body?.['code'] ?? '');
        const found = byBarcode(code);
        return found ? ok(route, scanned(found, code)) : fail(route, 404, 'INV_SCAN_NOT_FOUND');
      }
      case 'GET /api/inventory/openings/o1':
        return ok(route, OPENING);
      case 'PUT /api/inventory/openings/o1': {
        const lines = (body?.['lines'] as S['SaveDocumentLine'][] | undefined) ?? [];
        return ok(route, { ...OPENING, description: (body?.['description'] as string | null) ?? null, rowVersion: 'AAAAAAAAC1I=', lines: OPENING.lines.slice(0, lines.length) } satisfies S['DocumentDto']);
      }
      case 'GET /api/inventory/counts/c1':
        return ok(route, COUNT);
      case 'POST /api/inventory/counts/c1/scan': {
        const code = String(body?.['code'] ?? '');
        const found = byBarcode(code);
        const line = COUNT.lines.find((l) => l.itemId === found?.id);
        if (!found || !line) return fail(route, 404, 'INV_SCAN_NOT_IN_TASK', { details: { item: found?.code ?? code } });
        const counted = (line.counted ?? 0) + Number(body?.['quantity'] ?? 1);
        const sheet: S['CountSheetLineDto'] = { id: line.id, lineNo: line.lineNo, locationId: line.locationId, itemId: line.itemId, batchNumber: line.batchNumber, expiryDate: line.expiryDate, round: line.round, inSnapshot: true, counted, countedSerials: [] };
        return ok(route, { line: sheet, match: 'Barcode', itemCode: found.code, quantity: 1, batchNumber: null, serialNumber: null } satisfies S['CountScanDto']);
      }
      case 'GET /api/inventory/reports/valuation':
        return ok(route, VALUATION);
    }
    return false;
  },
};
