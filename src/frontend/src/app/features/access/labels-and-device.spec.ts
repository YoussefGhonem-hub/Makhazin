import { HttpRequest, type HttpEvent, type HttpHandlerFn } from '@angular/common/http';
import { of } from 'rxjs';
import type { PermissionCatalogDto } from '../../core/api/api-types';
import type { I18n } from '../../core/i18n/i18n.service';
import { limitValue, roleLimitsText } from './limit-text';
import { joinNames, permissionLabel, permissionOptions } from './permission-labels';
import { TRUSTED_DEVICE_KEY, deviceKeyInterceptor, readTrustedBrowser } from './trusted-browser';

const messages: Record<string, string> = {
  'roles.actions.post': 'Post',
  'roles.actions.view': 'View',
  'roles.sensitive': 'Sensitive permissions',
  'access.common.unlimited': 'Unlimited',
  'access.limits.none': 'No limits set',
  'access.limits.short.discount': 'Discount {value}',
  'access.limits.short.approval': 'Approval {value}',
  'access.limits.short.cashPayout': 'Cash payout {value}',
};

/** Just enough of I18n for the label helpers (English). */
const i18n = {
  locale: () => 'en',
  has: (key: string) => key in messages,
  t: (key: string, params: Record<string, unknown> = {}) => (messages[key] ?? key).replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? '')),
  name: (record: { nameEn?: string | null } | null | undefined) => record?.nameEn ?? '',
} as unknown as I18n;

const catalog: PermissionCatalogDto = {
  resources: [{ key: 'sa.invoices', moduleKey: 'sales', groupAr: 'المبيعات', groupEn: 'Sales', nameAr: 'فواتير المبيعات', nameEn: 'Sales invoices', actions: ['View', 'Post'], ownerOnly: false }],
  sensitive: [{ key: 'sensitive.viewMargin', moduleKey: 'identity', nameAr: 'رؤية هامش الربح', nameEn: 'View margin', readOnly: true, ownerOnly: false }],
};

describe('permission and limit labels', () => {
  it('names a permission by its screen and action, a sensitive permission by its own name, and keeps unknown keys', () => {
    expect(permissionLabel(i18n, catalog, 'sa.invoices.post')).toBe('Sales invoices · Post');
    expect(permissionLabel(i18n, catalog, 'sensitive.viewMargin')).toBe('View margin');
    expect(permissionLabel(i18n, catalog, 'pu.orders.create')).toBe('pu.orders.create');
    expect(permissionLabel(i18n, null, 'sa.invoices.post')).toBe('sa.invoices.post');
  });

  it('offers every permission grouped by the catalog groups, sensitive ones last', () => {
    expect(permissionOptions(i18n, catalog).map((o) => [o.value, o.group])).toEqual([
      ['sa.invoices.view', 'Sales'],
      ['sa.invoices.post', 'Sales'],
      ['sensitive.viewMargin', 'Sensitive permissions'],
    ]);
  });

  it('writes limits in the base currency, percentages for discounts, and "Unlimited" for a null amount', () => {
    expect(limitValue(i18n, 'discount', 7.5, 'Western')).toBe('7.5%');
    expect(limitValue(i18n, 'approval', 250000, 'Western')).toBe('250,000');
    expect(limitValue(i18n, 'cashPayout', null, 'Western')).toBe('Unlimited');
    expect(roleLimitsText(i18n, [{ kind: 'approval', amount: 10000 }, { kind: 'discount', amount: 5 }], 'Western')).toBe('Discount 5% · Approval 10,000');
    expect(roleLimitsText(i18n, [], 'Western')).toBe('No limits set');
    expect(joinNames(i18n, ['A', 'B'])).toBe('A, B');
  });
});

describe('this browser as a trusted device', () => {
  afterEach(() => localStorage.removeItem(TRUSTED_DEVICE_KEY));

  function sent(url: string): HttpRequest<unknown> {
    let seen: HttpRequest<unknown> | null = null;
    const next: HttpHandlerFn = (request) => {
      seen = request;
      return of({} as HttpEvent<unknown>);
    };
    deviceKeyInterceptor(new HttpRequest('POST', url, {}), next).subscribe();
    return seen!;
  }

  it('sends the device key with sign-in, refresh and tenant switch only', () => {
    localStorage.setItem(TRUSTED_DEVICE_KEY, JSON.stringify({ deviceId: 'd1', name: 'Cashier 1', tenantId: 't1', key: 'secret-key' }));
    expect(readTrustedBrowser()?.name).toBe('Cashier 1');
    expect(sent('/api/auth/login').headers.get('X-Device-Key')).toBe('secret-key');
    expect(sent('/api/auth/refresh').headers.get('X-Device-Key')).toBe('secret-key');
    expect(sent('/api/auth/switch-tenant').headers.get('X-Device-Key')).toBe('secret-key');
    expect(sent('/api/sales/invoices').headers.has('X-Device-Key')).toBe(false);
  });

  it('sends nothing when this browser is not a device (or the stored record is broken)', () => {
    expect(sent('/api/auth/login').headers.has('X-Device-Key')).toBe(false);
    localStorage.setItem(TRUSTED_DEVICE_KEY, '{broken');
    expect(readTrustedBrowser()).toBeNull();
    expect(sent('/api/auth/login').headers.has('X-Device-Key')).toBe(false);
  });
});
