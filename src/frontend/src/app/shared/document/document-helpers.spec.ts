import { HttpErrorResponse } from '@angular/common/http';
import { FormControl } from '@angular/forms';
import type { CustomFieldInfo, ShareLinkDto } from '../../core/api/api-types';
import { publicErrorCode } from '../../features/public/public-error';
import { fileSize } from './attachments';
import { initialValue, outgoingValues } from './custom-fields';
import { emailListValidator, splitEmails } from './email-dialog';
import { shareState, shareUrl } from './share-dialog';

function field(key: string, type: CustomFieldInfo['type']): CustomFieldInfo {
  return { id: key, entityType: 'samples.request', key, labelAr: key, labelEn: key, type, options: [], isRequired: false, showInList: false, showInPrint: false, showInFilters: false, sortOrder: 0 };
}

function link(overrides: Partial<ShareLinkDto>): ShareLinkDto {
  return {
    id: 'l1',
    entityType: 'samples.request',
    entityId: 'd1',
    purpose: 'View',
    expiresAt: '2099-01-01T00:00:00Z',
    createdAt: '2026-11-22T10:00:00Z',
    revokedAt: null,
    viewCount: 0,
    response: null,
    respondedAt: null,
    responderName: null,
    responseComment: null,
    url: 'http://localhost:4200/s/abc.def',
    ...overrides,
  };
}

describe('document helpers', () => {
  it('reads email lists and checks every address', () => {
    expect(splitEmails(' a@x.com, b@y.com;c@z.com  ')).toEqual(['a@x.com', 'b@y.com', 'c@z.com']);
    expect(emailListValidator(new FormControl('a@x.com, b@y.com'))).toBeNull();
    expect(emailListValidator(new FormControl(''))).toBeNull();
    expect(emailListValidator(new FormControl('a@x.com, nope'))).toEqual({ INVALID_EMAIL: true });
  });

  it('tells where a share link stands', () => {
    const now = Date.parse('2026-11-25T00:00:00Z');
    expect(shareState(link({}), now)).toBe('active');
    expect(shareState(link({ expiresAt: '2026-11-24T00:00:00Z' }), now)).toBe('expired');
    expect(shareState(link({ revokedAt: '2026-11-23T00:00:00Z' }), now)).toBe('revoked');
    expect(shareState(link({ response: 'Accepted' }), now)).toBe('accepted');
    expect(shareState(link({ response: 'Rejected' }), now)).toBe('rejected');
  });

  it('points share links at the site the app runs on', () => {
    expect(shareUrl(link({}), 'https://app.makhazin.example')).toBe('https://app.makhazin.example/s/abc.def');
    expect(shareUrl(link({ url: null }), 'https://x')).toBeNull();
  });

  it('turns stored custom field values into control values and back', () => {
    expect(initialValue(field('n', 'Number'), 12.5)).toBe(12.5);
    expect(initialValue(field('n', 'Number'), null)).toBeNull();
    expect(initialValue(field('b', 'Boolean'), 'true')).toBe(true);
    expect(initialValue(field('b', 'Boolean'), undefined)).toBe(false);
    expect(initialValue(field('d', 'Date'), '2026-12-01')).toBe('2026-12-01');
    expect(outgoingValues([field('t', 'Text'), field('n', 'Number'), field('b', 'Boolean')], { t: '  ', n: 3, b: false })).toEqual({ t: null, n: 3, b: false });
  });

  it('writes file sizes in the user’s digits', () => {
    expect(fileSize(69, 'en', 'Western')).toBe('69 B');
    expect(fileSize(12_700, 'en', 'Western')).toBe('12.4 KB');
    expect(fileSize(3 * 1024 * 1024, 'ar', 'ArabicIndic')).toBe('٣ م.ب');
  });

  it('reads public link failures, also from file downloads without a body', () => {
    const body = (code: string, status: number) => new HttpErrorResponse({ status, error: { code, status, title: code } });
    expect(publicErrorCode(body('ALREADY_RESPONDED', 409))).toBe('ALREADY_RESPONDED');
    expect(publicErrorCode(new HttpErrorResponse({ status: 410, error: new Blob() }))).toBe('LINK_EXPIRED');
    expect(publicErrorCode(new HttpErrorResponse({ status: 404, error: new Blob() }))).toBe('LINK_NOT_FOUND');
  });
});
