import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BranchContext } from '../session/branch-context.service';
import { CalendarSettings, formatHijri, formatHijriSpan } from './hijri';

describe('Hijri dates (SPEC §14: Hijri display for Saudi companies)', () => {
  it('writes the Umm al-Qura date in Arabic and English', () => {
    expect(formatHijri('2026-11-22', 'ar', 'Western')).toBe('12 جمادى الآخرة 1448 هـ');
    expect(formatHijri('2026-11-22', 'en', 'Western')).toBe('Jumada II 12, 1448 AH');
  });

  it('uses the chosen digits', () => {
    expect(formatHijri('2026-11-22', 'ar', 'ArabicIndic')).toBe('١٢ جمادى الآخرة ١٤٤٨ هـ');
  });

  it('gives the day alone for calendar cells, and the month', () => {
    expect(formatHijri('2026-11-22', 'ar', 'Western', 'day')).toBe('12');
    expect(formatHijri('2026-11-22', 'en', 'Western', 'month')).toBe('Jumada II 1448 AH');
  });

  it('keeps the day of a date-only value in any time zone (read as local noon)', () => {
    expect(formatHijri('2026-11-21', 'en', 'Western', 'day')).toBe('11');
    expect(formatHijri(new Date(2026, 10, 22), 'en', 'Western', 'day')).toBe('12');
  });

  it('returns nothing for missing or bad values', () => {
    expect(formatHijri(null, 'ar', 'Western')).toBe('');
    expect(formatHijri('not a date', 'ar', 'Western')).toBe('');
  });

  it('names the Hijri months a Gregorian month spans', () => {
    const span = formatHijriSpan(new Date(2026, 10, 1), new Date(2026, 10, 30), 'ar', 'Western');
    expect(span).toBe('جمادى الأولى – جمادى الآخرة 1448 هـ');
    expect(formatHijriSpan(new Date(2026, 10, 22), new Date(2026, 10, 22), 'en', 'Western')).toBe('Jumada II 1448 AH');
  });

  it('is on for Saudi companies only', () => {
    const company = signal<{ country: string } | null>({ country: 'SA' });
    TestBed.configureTestingModule({ providers: [{ provide: BranchContext, useValue: { company } }] });
    const settings = TestBed.inject(CalendarSettings);
    expect(settings.hijri()).toBe(true);
    company.set({ country: 'EG' });
    expect(settings.hijri()).toBe(false);
    company.set(null);
    expect(settings.hijri()).toBe(false);
  });
});
