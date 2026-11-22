import type { Route } from '@playwright/test';
import type { MockHandler } from './index';

/** Fixtures for the settings screens (P3/P4): number series, approval rules, print templates, custom fields, terminology, audit, notification preferences. */

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) }).then(() => true);

/** What the settings screens sent, for the tests to check (one test at a time per worker). */
export const settingsRequests: { method: string; path: string; body: unknown }[] = [];

export const documentTypes = [
  { key: 'samples.fulfilment', moduleKey: 'samples', nameAr: 'تنفيذ تجريبي', nameEn: 'Sample fulfilment', permissionResource: 'samples.fulfilments', defaultPrefix: 'SF', route: '/samples/fulfilments/{id}', supportsApproval: false, supportsPosting: true, supportsCancellation: true },
  { key: 'samples.request', moduleKey: 'samples', nameAr: 'طلب تجريبي', nameEn: 'Sample request', permissionResource: 'samples.requests', defaultPrefix: 'SR', route: '/samples/requests/{id}', supportsApproval: true, supportsPosting: true, supportsCancellation: true },
];

const lookupUsers = [
  { id: '0193a000-0000-7000-8000-0000000000a1', displayName: 'Youssef Ghonem', email: 'owner@alnoor.example' },
  { id: 'u2', displayName: 'سارة أحمد', email: 'sara@alnoor.example' },
  { id: 'u3', displayName: 'Omar Khaled', email: 'omar@alnoor.example' },
];

const series = [
  { id: 's1', documentTypeKey: 'samples.request', nameAr: 'طلب تجريبي', nameEn: 'Sample request', companyId: null, branchId: null, deviceCode: null, pattern: '{PREFIX}-{YYYY}-{SEQ}', prefix: 'SR', padding: 5, resetYearly: true, isActive: true, nextNumber: 'SR-2026-00128', rowVersion: 'AAAAAAAAB9o=' },
  { id: 's2', documentTypeKey: 'samples.fulfilment', nameAr: 'تنفيذ تجريبي', nameEn: 'Sample fulfilment', companyId: null, branchId: null, deviceCode: null, pattern: '{PREFIX}-{YYYY}-{SEQ}', prefix: 'SF', padding: 5, resetYearly: true, isActive: true, nextNumber: 'SF-2026-00031', rowVersion: 'AAAAAAAAB9k=' },
];

const rules = [
  {
    id: 'ar1',
    documentTypeKey: 'samples.request',
    nameAr: 'المبالغ الكبيرة',
    nameEn: 'Large amounts',
    priority: 0,
    isActive: true,
    companyId: null,
    branchId: null,
    allowSelfApproval: false,
    conditions: [{ fact: 'amount', operator: 'GreaterOrEqual', value: 10000 }],
    steps: [
      { order: 1, approverUserId: null, approverRoleId: 'r2', escalateAfterHours: 24, escalateToUserId: 'u3' },
      { order: 2, approverUserId: '0193a000-0000-7000-8000-0000000000a1', approverRoleId: null, escalateAfterHours: null, escalateToUserId: null },
    ],
    rowVersion: 'AAAAAAAACBA=',
  },
];

const audit = [
  {
    id: 1042,
    occurredAt: '2026-11-22T07:41:00Z',
    userId: 'u2',
    userName: 'سارة أحمد',
    action: 'Updated',
    entityType: 'PrintTemplate',
    entityId: '6e448ffd-b484-4d0f-156d-08df48aad452',
    changes: JSON.stringify({ Name: { old: 'A4', new: 'A4 — with bank details' }, IsDefault: { old: false, new: true }, UpdatedAt: { old: null, new: '2026-11-22T07:41:00Z' } }),
    summary: null,
    ipAddress: '41.65.12.8',
    deviceId: null,
  },
  {
    id: 1041,
    occurredAt: '2026-11-22T07:12:00Z',
    userId: '0193a000-0000-7000-8000-0000000000a1',
    userName: 'Youssef Ghonem',
    action: 'Created',
    entityType: 'NumberSeries',
    entityId: 's1',
    changes: JSON.stringify({ Pattern: { new: '{PREFIX}-{YYYY}-{SEQ}' }, Prefix: { new: 'SR' }, Padding: { new: 5 } }),
    summary: null,
    ipAddress: '41.65.12.8',
    deviceId: null,
  },
  {
    id: 1040,
    occurredAt: '2026-11-21T15:03:00Z',
    userId: 'u3',
    userName: 'Omar Khaled',
    action: 'Deleted',
    entityType: 'CustomFieldDefinition',
    entityId: 'f9',
    changes: JSON.stringify({ Key: { old: 'oldCode', new: null } }),
    summary: null,
    ipAddress: null,
    deviceId: null,
  },
];

export const settingsMock: MockHandler = async (route, { method, path, url, body }) => {
  const record = () => settingsRequests.push({ method, path, body });
  switch (`${method} ${path}`) {
    case 'GET /api/document-types':
      return json(route, documentTypes);
    case 'GET /api/users/lookup':
      return json(route, lookupUsers);
    case 'GET /api/terminology':
      return json(route, {});
    case 'GET /api/number-series':
      return json(route, series);
    case 'POST /api/number-series':
      record();
      return json(route, { ...(body as object), id: 's9', nextNumber: null, rowVersion: 'AAAAAAAAC00=' });
    case 'GET /api/approval-rules':
      return json(route, url.searchParams.get('documentType') ? rules.filter((r) => r.documentTypeKey === url.searchParams.get('documentType')) : rules);
    case 'POST /api/approval-rules':
      record();
      return json(route, { ...(body as object), id: 'ar9', rowVersion: 'AAAAAAAACC0=' });
    case 'GET /api/audit':
      return json(route, { items: audit, total: audit.length, page: 1, pageSize: Number(url.searchParams.get('pageSize') ?? 50) });
    case 'GET /api/notifications/preferences':
      return json(route, [
        { alertKey: 'core.approval.requested', moduleKey: 'core', nameAr: 'مستند ينتظر اعتمادك', nameEn: 'A document is waiting for your approval', inApp: true, email: true },
        { alertKey: 'core.mention', moduleKey: 'core', nameAr: 'تمت الإشارة إليك', nameEn: 'You were mentioned', inApp: true, email: false },
      ]);
    case 'PUT /api/notifications/preferences':
      record();
      return route.fulfill({ status: 204 }).then(() => true);
  }
  const seriesUpdate = path.match(/^\/api\/number-series\/(\w+)$/);
  if (method === 'PUT' && seriesUpdate) {
    record();
    const current = series.find((s) => s.id === seriesUpdate[1]);
    return json(route, { ...current, ...(body as object), nextNumber: null, rowVersion: 'AAAAAAAAC01=' });
  }
  const rule = path.match(/^\/api\/approval-rules\/(\w+)$/);
  if (rule && method === 'GET') {
    const found = rules.find((r) => r.id === rule[1]);
    return found ? json(route, found) : json(route, { status: 404, code: 'NOT_FOUND' }, 404);
  }
  if (rule && method === 'PUT') {
    record();
    return json(route, { ...rules[0], ...(body as object), rowVersion: 'AAAAAAAACC1=' });
  }
  return false;
};
