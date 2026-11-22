import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { WorkspaceApi } from '../api/api-workspace';
import { SessionService } from '../session/session.service';
import { PreferencesService } from '../theme/preferences.service';
import { I18n } from './i18n.service';
import { TerminologyLoader, toOverrides, toTerms } from './terminology';

describe('terminology (tenant wording over the bundled messages)', () => {
  let i18n: I18n;
  let prefs: PreferencesService;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({});
    i18n = TestBed.inject(I18n);
    prefs = TestBed.inject(PreferencesService);
    i18n.register('ar', { nav: { customers: 'العملاء', users: 'المستخدمون' }, hello: 'مرحبًا يا {name}' });
    i18n.register('en', { nav: { customers: 'Customers', users: 'Users' }, hello: 'Hello {name}' });
  });

  it('turns the API terms into overrides, dropping empty texts', () => {
    expect(
      toOverrides({
        'nav.customers': { valueAr: ' الزبائن ', valueEn: 'Clients', source: 'tenant' },
        'nav.users': { valueAr: '  ', valueEn: null },
        'nav.partial': { valueAr: null, valueEn: 'Team' },
      }),
    ).toEqual({ 'nav.customers': { ar: 'الزبائن', en: 'Clients' }, 'nav.partial': { ar: null, en: 'Team' } });
    expect(toOverrides(null)).toEqual({});
  });

  it('builds the save body with only the keys that have text', () => {
    expect(toTerms({ 'nav.customers': { ar: 'الزبائن', en: '' }, 'nav.users': { ar: ' ', en: null } })).toEqual({
      'nav.customers': { valueAr: 'الزبائن', valueEn: null },
    });
  });

  it('uses an override per language and falls back to the bundled message', () => {
    i18n.setOverrides(toOverrides({ 'nav.customers': { valueAr: 'الزبائن', valueEn: null } }));
    prefs.setLocale('ar');
    expect(i18n.t('nav.customers')).toBe('الزبائن');
    prefs.setLocale('en');
    expect(i18n.t('nav.customers')).toBe('Customers');
    expect(i18n.t('nav.users')).toBe('Users');
  });

  it('keeps placeholders working in overridden messages, and lists bundled keys', () => {
    i18n.setOverrides({ hello: { en: 'Welcome back, {name}' } });
    prefs.setLocale('en');
    expect(i18n.t('hello', { name: 'Sara' })).toBe('Welcome back, Sara');
    expect(i18n.bundled('en', 'hello')).toBe('Hello {name}');
    expect(i18n.messageKeys('en')).toEqual(['hello', 'nav.customers', 'nav.users']);
    i18n.setOverrides({});
    expect(i18n.t('hello', { name: 'Sara' })).toBe('Hello Sara');
  });

  it('has() sees a key that exists only as an override', () => {
    prefs.setLocale('en');
    expect(i18n.has('nav.vendors')).toBe(false);
    i18n.setOverrides({ 'nav.vendors': { en: 'Vendors' } });
    expect(i18n.has('nav.vendors')).toBe(true);
  });

  it('loads the overrides for the signed-in tenant and clears them on sign-out', async () => {
    const signedIn = signal(true);
    const tenant = signal<{ id: string } | null>({ id: 't1' });
    const terminology = vi.fn().mockResolvedValue({ 'nav.customers': { valueAr: null, valueEn: 'Clients' } });
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: SessionService, useValue: { signedIn, tenant } },
        { provide: WorkspaceApi, useValue: { terminology } },
      ],
    });
    const fresh = TestBed.inject(I18n);
    TestBed.inject(PreferencesService).setLocale('en');
    fresh.register('en', { nav: { customers: 'Customers' } });
    TestBed.inject(TerminologyLoader).start();
    TestBed.tick();
    await vi.waitFor(() => expect(fresh.t('nav.customers')).toBe('Clients'));
    expect(terminology).toHaveBeenCalledTimes(1);

    signedIn.set(false);
    TestBed.tick();
    await vi.waitFor(() => expect(fresh.t('nav.customers')).toBe('Customers'));
  });
});
