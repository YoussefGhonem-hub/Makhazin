import type { Page, Route } from '@playwright/test';
import type { MockHandler } from './index';

/**
 * Fixtures for the document screens (P3): sample requests and fulfilments with their lifecycle,
 * approvals, links, the chatter, attachments, custom fields, the approvals inbox and the public
 * share link. The lifecycle keeps its state per page, so each test starts from the same draft.
 */
function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, contentType: status >= 400 ? 'application/problem+json' : 'application/json', body: JSON.stringify(body) });
}

function problem(route: Route, status: number, code: string, extra: Record<string, unknown> = {}) {
  return json(route, { status, title: code, code, ...extra }, status);
}

const OWNER = '0193a000-0000-7000-8000-0000000000a1';
const TYPES = [
  { key: 'samples.request', moduleKey: 'samples', nameAr: 'طلب عينات', nameEn: 'Sample request', permissionResource: 'samples.requests', defaultPrefix: 'SR', route: '/samples/requests/{id}', supportsApproval: true, supportsPosting: true, supportsCancellation: true },
  { key: 'samples.fulfilment', moduleKey: 'samples', nameAr: 'صرف عينات', nameEn: 'Sample fulfilment', permissionResource: 'samples.fulfilments', defaultPrefix: 'SF', route: '/samples/fulfilments/{id}', supportsApproval: false, supportsPosting: true, supportsCancellation: true },
];

const line = (id: string, description: string, quantity: number, unitPrice: number, discountPercent: number, unitCost: number) => ({
  id,
  description,
  quantity,
  unitPrice,
  discountPercent,
  unitCost,
  lineTotal: Math.round(quantity * unitPrice * (1 - discountPercent / 100) * 100) / 100,
});

function request(id: string, overrides: Record<string, unknown> = {}) {
  const lines = [line(`${id}-l1`, 'أرز مصري 5 كجم', 40, 32.5, 0, 24), line(`${id}-l2`, 'Sunflower oil 1.5 L', 24, 89, 5, 61), line(`${id}-l3`, 'سكر أبيض 1 كجم', 60, 27.75, 10, 19.5)];
  return {
    id,
    typeKey: 'samples.request',
    number: null as string | null,
    draftReference: 'SR-D000014',
    status: 'Draft',
    documentDate: '2026-11-22',
    companyId: 'c1',
    branchId: 'b1',
    currencyCode: 'EGP',
    partnerName: 'أسواق النور',
    reference: 'PO-7781',
    notes: 'التسليم يوم الخميس صباحًا',
    totalAmount: lines.reduce((sum, l) => sum + l.lineTotal, 0),
    reversalOfId: null as string | null,
    reversedById: null as string | null,
    cancellationReason: null as string | null,
    lines,
    rowVersion: 'AAAAAAAAB9E=',
    ...overrides,
  };
}

const POSTED = request('r2', { number: 'SR-2026-00128', draftReference: 'SR-D000011', status: 'Posted', partnerName: 'Delta Foods', reference: 'PO-5520' });

const postedApprovals = [
  {
    id: 'ap2',
    documentTypeKey: 'samples.request',
    documentId: 'r2',
    documentReference: 'SR-D000011',
    amount: POSTED.totalAmount,
    ruleNameAr: 'موافقة المدير فوق 3,000',
    ruleNameEn: 'Manager approval above 3,000',
    status: 'Approved',
    currentStep: 2,
    requestedBy: OWNER,
    requestedByName: 'Youssef Ghonem',
    requestedAt: '2026-11-21T08:10:00Z',
    completedAt: '2026-11-21T11:40:00Z',
    canDecide: false,
    steps: [
      { order: 1, status: 'Approved', approverUserId: 'u2', approverUserName: 'سارة أحمد', approverRoleId: null, assignedUserId: null, assignedUserName: null, activatedAt: '2026-11-21T08:10:00Z', decidedBy: 'u2', decidedByName: 'سارة أحمد', decidedAt: '2026-11-21T09:05:00Z', comment: 'الأسعار مطابقة لقائمة نوفمبر', channel: 'web' },
      { order: 2, status: 'Approved', approverUserId: 'u4', approverUserName: 'محمود علي', approverRoleId: null, assignedUserId: null, assignedUserName: null, activatedAt: '2026-11-21T09:05:00Z', decidedBy: 'u4', decidedByName: 'محمود علي', decidedAt: '2026-11-21T11:40:00Z', comment: null, channel: 'email' },
    ],
  },
];

const postedLinks = [
  {
    typeKey: 'samples.fulfilment',
    nameAr: 'صرف عينات',
    nameEn: 'Sample fulfilments',
    route: '/samples/fulfilments/{id}',
    direction: 'outgoing',
    count: 2,
    items: [
      { id: 'f1', number: 'SF-2026-00031', draftReference: 'SF-D000040', status: 'Posted', documentDate: '2026-11-21', amount: null, kind: 'CopiedFrom' },
      { id: 'f2', number: null, draftReference: 'SF-D000041', status: 'Draft', documentDate: '2026-11-22', amount: null, kind: 'CopiedFrom' },
    ],
  },
];

const activity = (id: string, kind: string, body: string | null, data: unknown, at: string, by: string | null = 'Youssef Ghonem', canEdit = false) => ({
  id,
  kind,
  body,
  data: data === null ? null : JSON.stringify(data),
  mentions: [],
  createdBy: by ? OWNER : null,
  createdByName: by,
  createdAt: at,
  editedAt: null,
  canEdit,
});

const postedTimeline = [
  activity('t7', 'System', 'share:accepted', { linkId: 'l1', by: 'Mona (Delta Foods)', comment: 'Quantities confirmed' }, '2026-11-22T07:10:00Z', null),
  activity('t6', 'Comment', '@سارة أحمد please prepare the oil cartons first', null, '2026-11-22T06:45:00Z', 'Youssef Ghonem', true),
  activity('t5', 'Attachment', 'signed-order.pdf', { attachmentId: 'a1', action: 'added' }, '2026-11-21T12:00:00Z'),
  activity('t4', 'StatusChange', 'status:Posted', { from: 'Approved', to: 'Posted', number: 'SR-2026-00128', reason: null }, '2026-11-21T11:45:00Z'),
  activity('t3', 'Approval', null, { decision: 'approved', step: 2, of: 2, channel: 'email' }, '2026-11-21T11:40:00Z', 'محمود علي'),
  activity('t2', 'Approval', 'الأسعار مطابقة لقائمة نوفمبر', { decision: 'approved', step: 1, of: 2, channel: 'web' }, '2026-11-21T09:05:00Z', 'سارة أحمد'),
];

const attachments = [{ id: 'a1', fileName: 'signed-order.pdf', contentType: 'application/pdf', sizeBytes: 184_320, uploadedBy: OWNER, uploadedByName: 'Youssef Ghonem', uploadedAt: '2026-11-21T12:00:00Z' }];

const customFields = [
  { id: 'cf1', entityType: 'samples.request', key: 'route', labelAr: 'خط السير', labelEn: 'Route', type: 'Text', options: [], isRequired: false, showInList: true, showInPrint: true, showInFilters: true, sortOrder: 1 },
  {
    id: 'cf2',
    entityType: 'samples.request',
    key: 'priority',
    labelAr: 'الأولوية',
    labelEn: 'Priority',
    type: 'Select',
    options: [
      { value: 'high', labelAr: 'عالية', labelEn: 'High' },
      { value: 'low', labelAr: 'منخفضة', labelEn: 'Low' },
    ],
    isRequired: false,
    showInList: true,
    showInPrint: true,
    showInFilters: true,
    sortOrder: 2,
  },
];

const inbox = [
  { requestId: 'q1', documentTypeKey: 'samples.request', typeNameAr: 'طلب عينات', typeNameEn: 'Sample request', route: '/samples/requests/{id}', documentId: 'r1', documentReference: 'SR-D000014', amount: 4560, ruleNameAr: 'موافقة المدير فوق 3,000', ruleNameEn: 'Manager approval above 3,000', step: 1, stepCount: 2, requestedBy: 'u3', requestedByName: 'Omar Khaled', requestedAt: '2026-11-21T14:20:00Z', waitingSince: '2026-11-21T14:20:00Z' },
  { requestId: 'q2', documentTypeKey: 'samples.request', typeNameAr: 'طلب عينات', typeNameEn: 'Sample request', route: '/samples/requests/{id}', documentId: 'r3', documentReference: 'SR-D000015', amount: 12890.5, ruleNameAr: 'العملاء الجدد', ruleNameEn: 'New customers', step: 2, stepCount: 2, requestedBy: 'u5', requestedByName: 'Nour Hassan', requestedAt: '2026-11-22T06:00:00Z', waitingSince: '2026-11-22T07:00:00Z' },
  { requestId: 'q3', documentTypeKey: 'samples.request', typeNameAr: 'طلب عينات', typeNameEn: 'Sample request', route: '/samples/requests/{id}', documentId: 'r4', documentReference: 'SR-D000016', amount: 980, ruleNameAr: 'كل الطلبات', ruleNameEn: 'Every request', step: 1, stepCount: 1, requestedBy: 'u2', requestedByName: 'سارة أحمد', requestedAt: '2026-11-22T07:15:00Z', waitingSince: '2026-11-22T07:15:00Z' },
];

const listField = (key: string, labelAr: string, labelEn: string, type: string, extra: Record<string, unknown> = {}) => ({
  key,
  labelAr,
  labelEn,
  type,
  filterable: true,
  sortable: true,
  groupable: type === 'Enum',
  searchable: type === 'Text',
  hidden: false,
  options: null,
  isCustom: false,
  ...extra,
});

const statusOptions = ['Draft', 'PendingApproval', 'Approved', 'Posted', 'Cancelled'].map((value) => ({ value, labelAr: value, labelEn: value }));
const listDefinition = {
  key: 'samples.requests',
  customFieldEntityType: 'samples.request',
  defaultSort: 'documentDate',
  canExport: true,
  fields: [
    listField('number', 'الرقم', 'Number', 'Text'),
    listField('status', 'الحالة', 'Status', 'Enum', { options: statusOptions }),
    listField('documentDate', 'التاريخ', 'Date', 'Date'),
    listField('branchId', 'الفرع', 'Branch', 'Id', { hidden: true, filterable: false }),
    listField('partnerName', 'العميل', 'Customer', 'Text'),
    listField('totalAmount', 'الإجمالي', 'Total', 'Money'),
  ],
};
const listRows = [
  { id: 'r2', number: 'SR-2026-00128', draftReference: 'SR-D000011', status: 'Posted', documentDate: '2026-11-21', branchId: 'b1', partnerName: 'Delta Foods', totalAmount: POSTED.totalAmount },
  { id: 'r1', number: null, draftReference: 'SR-D000014', status: 'Draft', documentDate: '2026-11-22', branchId: 'b1', partnerName: 'أسواق النور', totalAmount: POSTED.totalAmount },
  { id: 'r3', number: null, draftReference: 'SR-D000015', status: 'PendingApproval', documentDate: '2026-11-22', branchId: 'b2', partnerName: 'مكتب السلام', totalAmount: 12890.5 },
  { id: 'r5', number: 'SR-2026-00127', draftReference: 'SR-D000010', status: 'Cancelled', documentDate: '2026-11-20', branchId: 'b1', partnerName: 'Nile Supplies', totalAmount: 2210 },
];

interface ShareState {
  response: 'Accepted' | 'Rejected' | null;
  respondedAt: string | null;
}

interface State {
  draft: ReturnType<typeof request>;
  approval: Record<string, unknown> | null;
  share: ShareState;
}

const states = new WeakMap<Page, State>();
function state(route: Route): State {
  const page = route.request().frame().page();
  let current = states.get(page);
  if (!current) {
    current = { draft: request('r1'), approval: null, share: { response: null, respondedAt: null } };
    states.set(page, current);
  }
  return current;
}

function lifecycle(id: string, status: string, displayNumber: string, extra: Record<string, unknown> = {}) {
  return { id, typeKey: 'samples.request', status, displayNumber, approvalRequestId: null, reversalId: null, ...extra };
}

export const documentsMock: MockHandler = async (route, { method, path, url, body }) => {
  const key = `${method} ${path}`;
  switch (key) {
    case 'GET /api/document-types':
      return json(route, TYPES).then(() => true);
    case 'GET /api/lists/samples.requests':
      return json(route, listDefinition).then(() => true);
    case 'GET /api/lists/samples.requests/saved-filters':
      return json(route, []).then(() => true);
    case 'POST /api/lists/samples.requests/query':
      return json(route, { items: listRows, total: listRows.length, page: 1, pageSize: 25, groups: null }).then(() => true);
    case 'GET /api/approvals/inbox':
      return json(route, inbox).then(() => true);
    case 'GET /api/custom-fields':
      return json(route, url.searchParams.get('entityType') === 'samples.request' ? customFields : []).then(() => true);
    case 'GET /api/users/lookup':
      return json(route, [{ id: 'u2', displayName: 'سارة أحمد', email: 'sara@alnoor.example' }]).then(() => true);
    case 'GET /api/print-templates':
      return json(route, []).then(() => true);
  }

  if (method === 'GET' && path.startsWith('/api/custom-fields/values/')) {
    return json(route, path.endsWith('/r2') ? { route: 'شرق القاهرة', priority: 'high' } : {}).then(() => true);
  }
  if (method === 'GET' && path === '/api/samples/requests/r2') return json(route, POSTED).then(() => true);
  if (method === 'GET' && path === '/api/samples/requests/r1') return json(route, state(route).draft).then(() => true);
  if (path.startsWith('/api/documents/samples.request/r2/')) {
    if (path.endsWith('/approvals')) return json(route, postedApprovals).then(() => true);
    if (path.endsWith('/links')) return json(route, postedLinks).then(() => true);
  }
  if (path.startsWith('/api/timeline/samples.request/')) {
    if (method === 'GET') return json(route, path.endsWith('/r2') ? postedTimeline : []).then(() => true);
    if (method === 'POST') {
      return json(route, activity('t-new', 'Comment', String(body?.['body'] ?? ''), null, '2026-11-22T07:30:00Z', 'Youssef Ghonem', true)).then(() => true);
    }
  }
  if (method === 'GET' && path.startsWith('/api/attachments/samples.request/')) {
    return json(route, path.endsWith('/r2') ? attachments : []).then(() => true);
  }

  // The draft r1 through its lifecycle.
  const step = path.match(/^\/api\/documents\/samples\.request\/r1\/(\w+)$/);
  if (step) {
    const s = state(route);
    const draft = s.draft;
    switch (`${method} ${step[1]}`) {
      case 'GET approvals':
        return json(route, s.approval ? [s.approval] : []).then(() => true);
      case 'GET links':
        return json(
          route,
          draft.reversedById
            ? [{ typeKey: 'samples.request', nameAr: 'طلب عينات', nameEn: 'Sample request', route: '/samples/requests/{id}', direction: 'outgoing', count: 1, items: [{ id: 'r9', number: 'SR-2026-00130', draftReference: 'SR-D000019', status: 'Posted', documentDate: '2026-11-22', amount: -draft.totalAmount, kind: 'Reversal' }] }]
            : [],
        ).then(() => true);
      case 'POST submit':
        if (draft.status !== 'Draft') return problem(route, 409, 'INVALID_TRANSITION').then(() => true);
        draft.status = 'PendingApproval';
        s.approval = { ...postedApprovals[0], id: 'q1', documentId: 'r1', documentReference: draft.draftReference, status: 'Pending', currentStep: 1, completedAt: null, canDecide: true, steps: [{ ...postedApprovals[0].steps[0], status: 'Pending', decidedBy: null, decidedByName: null, decidedAt: null, comment: null, channel: null, approverUserName: 'Youssef Ghonem' }] };
        return json(route, lifecycle('r1', 'PendingApproval', draft.draftReference, { approvalRequestId: 'q1' })).then(() => true);
      case 'POST approve':
        if (draft.status !== 'PendingApproval') return problem(route, 409, 'INVALID_TRANSITION').then(() => true);
        draft.status = 'Approved';
        s.approval = { ...s.approval, status: 'Approved', canDecide: false };
        return json(route, lifecycle('r1', 'Approved', draft.draftReference)).then(() => true);
      case 'POST post':
        if (!route.request().headers()['idempotency-key']) return problem(route, 400, 'IDEMPOTENCY_KEY_REQUIRED').then(() => true);
        if (draft.status !== 'Approved' && draft.status !== 'Draft') return problem(route, 409, 'INVALID_TRANSITION').then(() => true);
        draft.status = 'Posted';
        draft.number = 'SR-2026-00129';
        return json(route, lifecycle('r1', 'Posted', 'SR-2026-00129')).then(() => true);
      case 'POST cancel':
        if (!String(body?.['reason'] ?? '').trim()) return json(route, { status: 400, title: 'VALIDATION_FAILED', code: 'VALIDATION_FAILED', errors: { reason: ['REASON_REQUIRED'] } }, 400).then(() => true);
        draft.status = 'Cancelled';
        draft.cancellationReason = String(body?.['reason']);
        draft.reversedById = 'r9';
        return json(route, lifecycle('r1', 'Cancelled', 'SR-2026-00129', { reversalId: 'r9' })).then(() => true);
    }
  }

  // The public share link.
  if (path === '/api/public/share/tok-approval') {
    const s = state(route).share;
    return json(route, {
      tenantName: 'Al Noor Trading',
      typeNameAr: 'طلب عينات',
      typeNameEn: 'Sample request',
      number: 'SR-2026-00128',
      documentDate: '2026-11-21',
      amount: POSTED.totalAmount,
      status: 'Posted',
      purpose: 'Approval',
      expiresAt: '2026-11-29T09:00:00Z',
      response: s.response,
      respondedAt: s.respondedAt,
    }).then(() => true);
  }
  if (method === 'POST' && path === '/api/public/share/tok-approval/respond') {
    const s = state(route).share;
    if (s.response) return problem(route, 409, 'ALREADY_RESPONDED').then(() => true);
    if (!String(body?.['name'] ?? '').trim()) return problem(route, 400, 'VALIDATION_FAILED').then(() => true);
    s.response = body?.['accept'] ? 'Accepted' : 'Rejected';
    s.respondedAt = '2026-11-22T07:30:00Z';
    return route.fulfill({ status: 204 }).then(() => true);
  }
  if (path === '/api/public/share/tok-expired') return problem(route, 410, 'LINK_EXPIRED').then(() => true);

  return false;
};
