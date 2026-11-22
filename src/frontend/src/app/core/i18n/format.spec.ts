import { TestBed } from '@angular/core/testing';
import { PreferencesService } from '../theme/preferences.service';
import { formatDate, formatMoney, formatNumber, toDigits, toWesternDigits } from './format';
import { I18n } from './i18n.service';

describe('digit formatting (SPEC §14: Western or Arabic-Indic digits, per user)', () => {
  it('keeps Western digits as they are', () => {
    expect(toDigits('BR-0129', 'Western')).toBe('BR-0129');
  });

  it('writes Arabic-Indic digits and leaves other characters alone', () => {
    expect(toDigits('BR-0129 / 2026', 'ArabicIndic')).toBe('BR-٠١٢٩ / ٢٠٢٦');
  });

  it('reads Arabic-Indic and Persian digits back as Western', () => {
    expect(toWesternDigits('١٢٣٤٥٦')).toBe('123456');
    expect(toWesternDigits('۱۲۳')).toBe('123');
  });

  it('formats numbers in the chosen digits, Arabic or English', () => {
    expect(formatNumber(1250.5, 'en', 'Western', { minimumFractionDigits: 2 })).toBe('1,250.50');
    expect(formatNumber(1250.5, 'ar', 'Western', { minimumFractionDigits: 2 })).toMatch(/^1,250\.50$/);
    const arabic = formatNumber(1250.5, 'ar', 'ArabicIndic', { minimumFractionDigits: 2 });
    expect(arabic).toMatch(/[١٢٥٠]/);
    expect(arabic).not.toMatch(/[0-9]/);
  });

  it('returns nothing for missing numbers', () => {
    expect(formatNumber(null, 'en', 'Western')).toBe('');
    expect(formatNumber(Number.NaN, 'en', 'Western')).toBe('');
  });

  it('writes amounts as DESIGN §4.3 asks: «1,250.00 ج.م» and "EGP 1,250.00"', () => {
    expect(formatMoney(1250, 'EGP', 'ar', 'Western')).toBe('1,250.00 ج.م');
    expect(formatMoney(1250, 'SAR', 'en', 'Western')).toBe('SAR 1,250.00');
    expect(formatMoney(1250, 'SAR', 'ar', 'ArabicIndic')).toMatch(/^[٠-٩٬٫]+ ر\.س$/);
  });

  it('writes Gregorian dates in the chosen digits', () => {
    const date = '2026-11-22T10:00:00Z';
    expect(formatDate(date, 'en', 'Western')).toContain('2026');
    expect(formatDate(date, 'ar', 'ArabicIndic')).toContain('٢٠٢٦');
    expect(formatDate(date, 'ar', 'Western')).toContain('2026');
  });
});

describe('I18n', () => {
  let i18n: I18n;
  let prefs: PreferencesService;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({});
    i18n = TestBed.inject(I18n);
    prefs = TestBed.inject(PreferencesService);
    i18n.register('ar', {
      hello: 'مرحبًا يا {name}',
      rule: 'على الأقل 10 أحرف',
      items: { zero: 'لا عناصر', one: 'عنصر واحد', two: 'عنصران', few: '{count} عناصر', many: '{count} عنصرًا', other: '{count} عنصر' },
      only: { ar: 'عربي فقط' },
    });
    i18n.register('en', {
      hello: 'Hello {name}',
      rule: 'At least 10 characters',
      items: { one: '{count} item', other: '{count} items' },
      only: { ar: 'Arabic only', en: 'English only' },
    });
  });

  it('switches language without a reload', () => {
    prefs.setLocale('ar');
    expect(i18n.t('hello', { name: 'سارة' })).toBe('مرحبًا يا سارة');
    prefs.setLocale('en');
    expect(i18n.t('hello', { name: 'Sara' })).toBe('Hello Sara');
  });

  it('picks the plural form with the language rules', () => {
    prefs.setLocale('ar');
    expect(i18n.t('items', { count: 2 })).toBe('عنصران');
    expect(i18n.t('items', { count: 5 })).toBe('5 عناصر');
    prefs.setLocale('en');
    expect(i18n.t('items', { count: 1 })).toBe('1 item');
    expect(i18n.t('items', { count: 3 })).toBe('3 items');
  });

  it('writes the digits of messages and numeric parameters in the user style', () => {
    prefs.setLocale('ar');
    prefs.setDigitStyle('ArabicIndic');
    expect(i18n.t('rule')).toBe('على الأقل ١٠ أحرف');
    expect(i18n.t('items', { count: 5 })).toBe('٥ عناصر');
    // String parameters (emails, codes) stay as typed.
    expect(i18n.t('hello', { name: 'user1' })).toBe('مرحبًا يا user1');
  });

  it('falls back to the other language, then to the key', () => {
    prefs.setLocale('ar');
    expect(i18n.t('only.en')).toBe('English only');
    expect(i18n.t('missing.key')).toBe('missing.key');
  });

  it('reads bilingual names in the current language', () => {
    prefs.setLocale('ar');
    expect(i18n.name({ nameAr: 'الفرع الرئيسي', nameEn: 'Main branch' })).toBe('الفرع الرئيسي');
    prefs.setLocale('en');
    expect(i18n.name({ nameAr: 'الفرع الرئيسي', nameEn: 'Main branch' })).toBe('Main branch');
    expect(i18n.name({ nameAr: 'فقط عربي', nameEn: '' })).toBe('فقط عربي');
  });
});
