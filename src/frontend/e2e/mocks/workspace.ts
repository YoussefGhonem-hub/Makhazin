import type { Route } from '@playwright/test';
import type { MockHandler, MockRequest } from './index';

/**
 * Fixtures for the workspace screens (P4): the list engine (companies, branches, users),
 * notifications, search, the recycle bin, imports and the approvals count in the menu.
 */
function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, contentType: status >= 400 ? 'application/problem+json' : 'application/json', body: JSON.stringify(body) });
}

function problem(route: Route, status: number, code: string, details: Record<string, unknown> = {}) {
  return json(route, { status, title: code, code, details }, status);
}

const field = (key: string, labelAr: string, labelEn: string, type: string, extra: Record<string, unknown> = {}) => ({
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

const yesNo = { options: null };

export const LISTS: Record<string, { definition: unknown; rows: Record<string, unknown>[] }> = {
  'identity.users': {
    definition: {
      key: 'identity.users',
      customFieldEntityType: null,
      defaultSort: 'displayName',
      canExport: true,
      fields: [
        field('displayName', 'الاسم', 'Name', 'Text'),
        field('email', 'البريد الإلكتروني', 'Email', 'Text'),
        field('phone', 'الموبايل', 'Mobile', 'Text'),
        field('isOwner', 'المالك', 'Owner', 'Boolean', yesNo),
        field('isActive', 'نشط', 'Active', 'Boolean', { groupable: true }),
        field('kind', 'النوع', 'Kind', 'Enum', {
          groupable: true,
          options: [
            { value: 'Member', labelAr: 'مستخدم', labelEn: 'Member' },
            { value: 'ExternalAccountant', labelAr: 'محاسب خارجي', labelEn: 'External accountant' },
          ],
        }),
        field('joinedAt', 'تاريخ الانضمام', 'Joined', 'DateTime'),
      ],
    },
    rows: [
      { id: '0193a000-0000-7000-8000-0000000000a1', displayName: 'Youssef Ghonem', email: 'owner@alnoor.example', phone: '+201001234567', isOwner: true, isActive: true, kind: 'Member', joinedAt: '2026-11-01T08:00:00Z' },
      { id: 'u2', displayName: 'سارة أحمد', email: 'sara@alnoor.example', phone: null, isOwner: false, isActive: true, kind: 'Member', joinedAt: '2026-11-03T08:00:00Z' },
      { id: 'u3', displayName: 'Omar Khaled', email: 'omar@alnoor.example', phone: null, isOwner: false, isActive: true, kind: 'Member', joinedAt: '2026-11-05T08:00:00Z' },
      { id: 'u4', displayName: 'محمود علي', email: 'mahmoud@alnoor.example', phone: null, isOwner: false, isActive: true, kind: 'Member', joinedAt: '2026-11-07T08:00:00Z' },
      { id: 'u5', displayName: 'Nour Hassan', email: 'nour@alnoor.example', phone: null, isOwner: false, isActive: false, kind: 'Member', joinedAt: '2026-11-08T08:00:00Z' },
      { id: 'u6', displayName: 'Mona Fathy', email: 'mona@audit.example', phone: null, isOwner: false, isActive: true, kind: 'ExternalAccountant', joinedAt: '2026-11-10T08:00:00Z' },
    ],
  },
  'org.companies': {
    definition: {
      key: 'org.companies',
      customFieldEntityType: 'org.company',
      defaultSort: 'code',
      canExport: true,
      fields: [
        field('code', 'الكود', 'Code', 'Text'),
        field('nameAr', 'الاسم بالعربية', 'Arabic name', 'Text'),
        field('nameEn', 'الاسم بالإنجليزية', 'English name', 'Text'),
        field('taxNumber', 'الرقم الضريبي', 'Tax number', 'Text'),
        field('country', 'الدولة', 'Country', 'Enum', { groupable: true, options: [{ value: 'EG', labelAr: 'مصر', labelEn: 'Egypt' }, { value: 'SA', labelAr: 'السعودية', labelEn: 'Saudi Arabia' }] }),
        field('baseCurrency', 'العملة', 'Currency', 'Text', { groupable: true }),
        field('isActive', 'نشطة', 'Active', 'Boolean', { groupable: true }),
      ],
    },
    rows: [
      { id: 'c1', code: 'ALNOOR', nameAr: 'شركة النور للتجارة', nameEn: 'Al Noor Trading', taxNumber: '312-456-789', country: 'EG', baseCurrency: 'EGP', isActive: true },
      { id: 'c2', code: 'NOOR-KSA', nameAr: 'النور السعودية', nameEn: 'Al Noor KSA', taxNumber: '300123456700003', country: 'SA', baseCurrency: 'SAR', isActive: true },
    ],
  },
  'org.branches': {
    definition: {
      key: 'org.branches',
      customFieldEntityType: 'org.branch',
      defaultSort: 'code',
      canExport: true,
      fields: [
        field('companyId', 'الشركة', 'Company', 'Id', { hidden: true, groupable: true }),
        field('code', 'الكود', 'Code', 'Text'),
        field('nameAr', 'الاسم بالعربية', 'Arabic name', 'Text'),
        field('nameEn', 'الاسم بالإنجليزية', 'English name', 'Text'),
        field('city', 'المدينة', 'City', 'Text', { groupable: true }),
        field('phone', 'الهاتف', 'Phone', 'Text'),
        field('isActive', 'نشط', 'Active', 'Boolean', { groupable: true }),
      ],
    },
    rows: [
      { id: 'b1', companyId: 'c1', code: 'CAI-01', nameAr: 'الفرع الرئيسي', nameEn: 'Main branch', city: 'القاهرة', phone: '0225551234', isActive: true },
      { id: 'b2', companyId: 'c1', code: 'ALX-01', nameAr: 'فرع الإسكندرية', nameEn: 'Alexandria', city: 'الإسكندرية', phone: null, isActive: true },
      { id: 'b3', companyId: 'c2', code: 'RUH-01', nameAr: 'فرع الرياض', nameEn: 'Riyadh', city: 'الرياض', phone: null, isActive: true },
    ],
  },
};

/** The list engine's query, on the fixed rows: search, eq/contains filters, sort, paging. */
function query(key: string, body: Record<string, unknown> | null) {
  const list = LISTS[key];
  let rows = [...list.rows];
  const search = String(body?.['search'] ?? '').toLowerCase();
  if (search) rows = rows.filter((r) => Object.values(r).some((v) => typeof v === 'string' && v.toLowerCase().includes(search)));
  for (const f of (body?.['filters'] as { field: string; op: string; value: unknown }[] | undefined) ?? []) {
    rows = rows.filter((r) => (f.op === 'contains' ? String(r[f.field] ?? '').toLowerCase().includes(String(f.value).toLowerCase()) : r[f.field] === f.value));
  }
  const sort = (body?.['sort'] as { field: string; desc: boolean }[] | undefined)?.[0];
  if (sort) rows.sort((a, b) => (sort.desc ? -1 : 1) * String(a[sort.field] ?? '').localeCompare(String(b[sort.field] ?? '')));
  const page = Number(body?.['page'] ?? 1);
  const size = Number(body?.['pageSize'] ?? 25);
  return { items: rows.slice((page - 1) * size, page * size), total: rows.length, page, pageSize: size, groups: null };
}

export const NOTIFICATIONS = [
  { id: 'n1', alertKey: 'core.approval.requested', params: { document: 'SR-2026-000014', typeAr: 'طلب عينة', typeEn: 'Sample request', amount: '12500', rule: 'Over 10,000' }, link: '/samples/requests/r14', entityType: 'samples.request', entityId: 'r14', createdAt: '2026-11-22T07:20:00Z', readAt: null },
  { id: 'n2', alertKey: 'core.mention', params: { by: 'سارة أحمد', text: 'راجع الكميات قبل الترحيل من فضلك' }, link: '/samples/requests/r12', entityType: 'samples.request', entityId: 'r12', createdAt: '2026-11-22T06:05:00Z', readAt: null },
  { id: 'n3', alertKey: 'workspace.share.responded', params: { decision: 'accepted', by: 'Delta Foods', typeAr: 'طلب عينة', typeEn: 'Sample request' }, link: '/samples/requests/r09', entityType: 'samples.request', entityId: 'r09', createdAt: '2026-11-21T15:40:00Z', readAt: '2026-11-21T16:00:00Z' },
  { id: 'n4', alertKey: 'core.approval.decided', params: { document: 'SR-2026-000011', typeAr: 'طلب عينة', typeEn: 'Sample request', decision: 'rejected', comment: 'السعر أعلى من المتفق عليه' }, link: '/samples/requests/r11', entityType: 'samples.request', entityId: 'r11', createdAt: '2026-11-20T11:00:00Z', readAt: '2026-11-20T12:00:00Z' },
];

export const IMPORT_DEFINITION = {
  key: 'org.branches',
  moduleKey: 'organization',
  nameAr: 'الفروع',
  nameEn: 'Branches',
  columns: [
    { key: 'companyCode', labelAr: 'كود الشركة', labelEn: 'Company code', type: 'Text', required: true, example: 'ALNOOR', aliases: ['company'], maxLength: 20 },
    { key: 'code', labelAr: 'كود الفرع', labelEn: 'Branch code', type: 'Text', required: true, example: 'ALX', aliases: null, maxLength: 20 },
    { key: 'nameAr', labelAr: 'الاسم بالعربية', labelEn: 'Arabic name', type: 'Text', required: true, example: 'فرع الإسكندرية', aliases: null, maxLength: 200 },
    { key: 'nameEn', labelAr: 'الاسم بالإنجليزية', labelEn: 'English name', type: 'Text', required: true, example: 'Alexandria branch', aliases: null, maxLength: 200 },
    { key: 'city', labelAr: 'المدينة', labelEn: 'City', type: 'Text', required: false, example: 'Alexandria', aliases: null, maxLength: 100 },
    { key: 'phone', labelAr: 'الهاتف', labelEn: 'Phone', type: 'Text', required: false, example: '+2031234567', aliases: null, maxLength: 30 },
  ],
};

const job = (status: string, extra: Record<string, unknown> = {}) => ({
  id: 'job-1',
  definitionKey: 'org.branches',
  fileName: 'branches.xlsx',
  status,
  headers: ['Company', 'Code', 'Arabic name', 'English name', 'City', 'Phone'],
  mapping: { companyCode: 'Company', code: 'Code', nameAr: 'Arabic name', nameEn: 'English name', city: 'City' },
  totalRows: 0,
  errorRows: 0,
  importedRows: 0,
  createdAt: '2026-11-22T07:00:00Z',
  completedAt: null,
  ...extra,
});

const VALIDATION = {
  job: job('Validated', { totalRows: 4, errorRows: 2 }),
  errors: [
    { rowNumber: 2, column: 'companyCode', code: 'UNKNOWN_COMPANY' },
    { rowNumber: 4, column: 'nameEn', code: 'REQUIRED' },
    { rowNumber: 4, column: 'code', code: 'DUPLICATE_CODE' },
  ],
  preview: [
    { companyCode: 'NOPE', code: 'ALX-02', nameAr: 'فرع سموحة', nameEn: 'Smouha', city: 'الإسكندرية', phone: null },
    { companyCode: 'ALNOOR', code: 'GIZ-01', nameAr: 'فرع الجيزة', nameEn: 'Giza', city: 'الجيزة', phone: '0233334444' },
    { companyCode: 'ALNOOR', code: 'CAI-01', nameAr: 'فرع مدينة نصر', nameEn: null, city: 'القاهرة', phone: null },
    { companyCode: 'ALNOOR', code: 'TNT-01', nameAr: 'فرع طنطا', nameEn: 'Tanta', city: 'طنطا', phone: null },
  ],
};

export const RECYCLED = [
  { entityType: 'samples.request', typeNameAr: 'طلب عينة', typeNameEn: 'Sample request', id: 'd1', title: 'SR-D000007 · Delta Foods', deletedAt: '2026-11-21T10:00:00Z', deletedBy: 'u2', deletedByName: 'سارة أحمد', purgeAt: '2026-12-21T10:00:00Z' },
  { entityType: 'org.branch', typeNameAr: 'فرع', typeNameEn: 'Branch', id: 'd2', title: 'TNT-01 · فرع طنطا', deletedAt: '2026-11-20T09:00:00Z', deletedBy: null, deletedByName: 'Youssef Ghonem', purgeAt: '2026-12-20T09:00:00Z' },
];

export const workspaceMock: MockHandler = async (route: Route, { method, path, url, body }: MockRequest) => {
  const list = path.match(/^\/api\/lists\/([\w.]+)(\/query|\/saved-filters)?$/);
  if (list && LISTS[list[1]]) {
    if (method === 'GET' && !list[2]) return json(route, LISTS[list[1]].definition).then(() => true);
    if (method === 'POST' && list[2] === '/query') return json(route, query(list[1], body)).then(() => true);
    if (method === 'GET' && list[2] === '/saved-filters') return json(route, []).then(() => true);
  }
  switch (`${method} ${path}`) {
    case 'GET /api/notifications':
      await json(route, { items: url.searchParams.get('unreadOnly') === 'true' ? NOTIFICATIONS.filter((n) => !n.readAt) : NOTIFICATIONS, unread: 2 });
      return true;
    case 'POST /api/notifications/read-all':
      await route.fulfill({ status: 204 });
      return true;
    case 'GET /api/approvals/inbox':
      await json(route, [
        { requestId: 'a1', documentTypeKey: 'samples.request', typeNameAr: 'طلب عينة', typeNameEn: 'Sample request', route: '/samples/requests/{id}', documentId: 'r14', documentReference: 'SR-2026-000014', amount: 12500, ruleNameAr: 'أكثر من 10٬000', ruleNameEn: 'Over 10,000', step: 1, stepCount: 2, requestedBy: 'u2', requestedByName: 'سارة أحمد', requestedAt: '2026-11-22T07:20:00Z', waitingSince: '2026-11-22T07:20:00Z' },
      ]);
      return true;
    case 'GET /api/search':
      await json(route, [
        { key: 'org', groupAr: 'الفروع', groupEn: 'Branches', hits: [{ id: 'b2', title: 'فرع الإسكندرية / Alexandria', subtitle: 'ALX-01', route: '/settings/branches/b2' }] },
        { key: 'identity', groupAr: 'المستخدمون', groupEn: 'Users', hits: [{ id: 'u2', title: 'سارة أحمد', subtitle: 'sara@alnoor.example', route: '/settings/users/u2' }] },
      ]);
      return true;
    case 'GET /api/recycle-bin':
      await json(route, RECYCLED);
      return true;
    case 'GET /api/imports':
      await json(route, [IMPORT_DEFINITION]);
      return true;
    case 'POST /api/imports/org.branches/upload':
      await json(route, job('Uploaded'));
      return true;
    case 'PUT /api/imports/jobs/job-1/mapping':
      await json(route, job('Uploaded', { mapping: body ?? {} }));
      return true;
    case 'POST /api/imports/jobs/job-1/validate':
      await json(route, VALIDATION);
      return true;
    case 'POST /api/imports/jobs/job-1/commit':
      await problem(route, 409, 'IMPORT_HAS_ERRORS', { errorRows: 2 });
      return true;
    case 'GET /api/imports/jobs/job-1':
      await json(route, job('Uploaded'));
      return true;
  }
  if (method === 'POST' && /^\/api\/notifications\/[\w-]+\/read$/.test(path)) {
    await route.fulfill({ status: 204 });
    return true;
  }
  const recycled = path.match(/^\/api\/recycle-bin\/([\w.]+)\/([\w-]+)(\/restore)?$/);
  if (recycled) {
    await route.fulfill({ status: 204 });
    return true;
  }
  return false;
};
